defmodule VoiceUpWeb.PcChannelTest do
  # Not async: channel members register in the shared VoiceUp.Rooms registry.
  use ExUnit.Case

  @moduletag :capture_log

  import Phoenix.ChannelTest

  alias VoiceUpWeb.TestClient

  @endpoint VoiceUpWeb.Endpoint
  @sid "s3ss10n_abc"

  defp pc_id, do: Base.url_encode64(:crypto.strong_rand_bytes(16), padding: false)

  defp start_pair do
    id = pc_id()
    {pc, {:ok, _, _}} = TestClient.start(:pc, "pc", id)
    {phone, {:ok, _, _}} = TestClient.start(:phone, "phone", id)
    {id, pc, phone}
  end

  describe "connect" do
    test "accepts the pc and phone roles" do
      assert {:ok, _} = connect(VoiceUpWeb.SignalSocket, %{"role" => "pc"})
      assert {:ok, _} = connect(VoiceUpWeb.SignalSocket, %{"role" => "phone"})
    end

    test "refuses an unknown or missing role" do
      assert :error = connect(VoiceUpWeb.SignalSocket, %{"role" => "server"})
      assert :error = connect(VoiceUpWeb.SignalSocket, %{})
    end
  end

  describe "join" do
    test "refuses a malformed PC id" do
      assert {_, {:error, %{reason: "bad_pc_id"}}} = TestClient.start(:pc, "pc", "nope")
    end

    test "refuses a second PC or a second phone in the same channel" do
      {id, _pc, _phone} = start_pair()
      assert {_, {:error, %{reason: "role_taken"}}} = TestClient.start(:pc2, "pc", id)
      assert {_, {:error, %{reason: "role_taken"}}} = TestClient.start(:phone2, "phone", id)
    end

    test "frees the role when a member leaves" do
      id = pc_id()
      {phone, {:ok, _, _}} = TestClient.start(:phone, "phone", id)
      ref = Process.monitor(phone)
      Process.unlink(phone)
      Process.exit(phone, :kill)
      assert_receive {:DOWN, ^ref, :process, ^phone, :killed}

      assert eventually(fn -> Registry.lookup(VoiceUp.Rooms, {id, "phone"}) == [] end)
      assert {_, {:ok, _, _}} = TestClient.start(:phone_again, "phone", id)
    end
  end

  describe "routing" do
    test "forwards each signaling event to the other member only" do
      {_id, pc, phone} = start_pair()

      messages = [
        {phone, :phone, :pc, "session:request", %{"session_id" => @sid}},
        {pc, :pc, :phone, "sdp:offer", %{"session_id" => @sid, "sdp" => "v=0\r\n"}},
        {phone, :phone, :pc, "sdp:answer", %{"session_id" => @sid, "sdp" => "v=0\r\n"}},
        {pc, :pc, :phone, "ice",
         %{
           "session_id" => @sid,
           "candidate" => "candidate:1",
           "sdp_mid" => "0",
           "sdp_m_line_index" => 0
         }}
      ]

      for {from, sender, receiver, event, payload} <- messages do
        TestClient.push_from(from, event, payload)
        assert_receive {^sender, {:reply, :ok, _}}
        assert_receive {^receiver, {:message, ^event, ^payload}}
        refute_receive {^sender, {:message, ^event, _}}, 50
      end
    end

    test "does not cross between channels of different PCs" do
      {_id1, pc1, _phone1} = start_pair()
      {_id2, _pc2, _phone2} = start_pair()

      TestClient.push_from(pc1, "sdp:offer", %{"session_id" => @sid, "sdp" => "v=0"})
      assert_receive {:pc, {:reply, :ok, _}}
      assert_receive {:phone, {:message, "sdp:offer", _}}
      refute_receive {:phone, {:message, "sdp:offer", _}}, 100
    end
  end

  describe "rejection" do
    test "replies with the reason and forwards nothing" do
      {_id, pc, _phone} = start_pair()

      cases = [
        {"input:click", %{"x" => 1}, "unknown_event"},
        {"sdp:offer", %{"sdp" => "v=0"}, "bad_shape"},
        {"sdp:offer", %{"session_id" => @sid, "sdp" => String.duplicate("a", 16_385)},
         "sdp_too_large"},
        {"ice",
         %{"session_id" => "x", "candidate" => nil, "sdp_mid" => nil, "sdp_m_line_index" => nil},
         "bad_session_id"}
      ]

      for {event, payload, reason} <- cases do
        TestClient.push_from(pc, event, payload)
        assert_receive {:pc, {:reply, :error, %{reason: ^reason}}}
      end

      refute_receive {:phone, {:message, _, _}}, 100
    end
  end

  defp eventually(check, tries \\ 50) do
    cond do
      check.() -> true
      tries == 0 -> false
      true -> Process.sleep(10) && eventually(check, tries - 1)
    end
  end
end
