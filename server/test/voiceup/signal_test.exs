defmodule VoiceUp.SignalTest do
  use ExUnit.Case, async: true

  alias VoiceUp.Signal

  @sid "s3ss10n_abc"

  describe "validate_pc_id/1" do
    test "accepts 22 base64url characters" do
      assert Signal.validate_pc_id("AbCdEfGhIjKlMnOpQr-_01") == :ok
    end

    test "rejects wrong length, wrong alphabet and non-strings" do
      for id <- ["short", String.duplicate("a", 23), "AbCdEfGhIjKlMnOpQr+/01", nil, 42] do
        assert Signal.validate_pc_id(id) == {:error, :bad_pc_id}
      end
    end
  end

  describe "session:request" do
    test "accepts a session id" do
      assert Signal.validate("session:request", %{"session_id" => @sid}) == :ok
    end

    test "rejects a bad session id" do
      for sid <- ["short", String.duplicate("a", 65), "has space here", 123] do
        assert Signal.validate("session:request", %{"session_id" => sid}) ==
                 {:error, :bad_session_id}
      end
    end

    test "rejects extra or missing keys" do
      assert Signal.validate("session:request", %{"session_id" => @sid, "x" => 1}) ==
               {:error, :bad_shape}

      assert Signal.validate("session:request", %{}) == {:error, :bad_shape}
    end
  end

  describe "sdp:offer and sdp:answer" do
    test "accept an SDP up to 16 KB" do
      for event <- ["sdp:offer", "sdp:answer"] do
        assert Signal.validate(event, %{"session_id" => @sid, "sdp" => "v=0\r\n"}) == :ok

        assert Signal.validate(event, %{
                 "session_id" => @sid,
                 "sdp" => String.duplicate("a", 16_384)
               }) == :ok
      end
    end

    test "reject an SDP over 16 KB, empty or not a string" do
      big = String.duplicate("a", 16_385)

      assert Signal.validate("sdp:offer", %{"session_id" => @sid, "sdp" => big}) ==
               {:error, :sdp_too_large}

      assert Signal.validate("sdp:answer", %{"session_id" => @sid, "sdp" => ""}) ==
               {:error, :bad_sdp}

      assert Signal.validate("sdp:offer", %{"session_id" => @sid, "sdp" => %{}}) ==
               {:error, :bad_sdp}
    end

    test "reject a bad session id before looking at the SDP" do
      assert Signal.validate("sdp:offer", %{"session_id" => "x", "sdp" => "v=0"}) ==
               {:error, :bad_session_id}
    end
  end

  describe "ice" do
    defp ice(c, mid, i),
      do: %{"session_id" => @sid, "candidate" => c, "sdp_mid" => mid, "sdp_m_line_index" => i}

    test "accepts a candidate and the end-of-candidates marker" do
      assert Signal.validate(
               "ice",
               ice("candidate:1 1 udp 2122260223 1.2.3.4 5 typ host", "0", 0)
             ) ==
               :ok

      assert Signal.validate("ice", ice("candidate:1", nil, nil)) == :ok
      assert Signal.validate("ice", ice(nil, nil, nil)) == :ok
    end

    test "rejects oversized or mistyped fields" do
      for p <- [
            ice(String.duplicate("a", 1_025), "0", 0),
            ice("c", String.duplicate("m", 65), 0),
            ice("c", "0", -1),
            ice("c", "0", 64),
            ice("c", "0", "0"),
            ice(nil, "0", 0),
            ice(5, "0", 0)
          ] do
        assert Signal.validate("ice", p) == {:error, :bad_ice}
      end
    end
  end

  test "unknown events are rejected whatever the payload" do
    for event <- ["input:click", "voiceClip.begin", "", "SDP:OFFER"] do
      assert Signal.validate(event, %{"session_id" => @sid}) == {:error, :unknown_event}
    end
  end

  test "non-map payloads are rejected" do
    assert Signal.validate("ice", "candidate") == {:error, :bad_shape}
    assert Signal.validate("sdp:offer", [1, 2]) == {:error, :bad_shape}
  end
end
