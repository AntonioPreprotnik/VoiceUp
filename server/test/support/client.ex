defmodule VoiceUpWeb.TestClient do
  @moduledoc """
  Runs one channel member in its own process, so a test can tell what the PC
  and the phone each receive. Every message the member gets is forwarded to
  the test process as `{name, message}`.
  """

  import Phoenix.ChannelTest

  @endpoint VoiceUpWeb.Endpoint

  @doc "Connects and joins; returns `{pid, join_result}`."
  def start(name, role, pc_id) do
    parent = self()
    # connect/2 only works in the test process; the join runs in the member's.
    {:ok, socket} = connect(VoiceUpWeb.SignalSocket, %{"role" => role})

    pid =
      spawn_link(fn ->
        socket = %{socket | transport_pid: self()}
        result = join(socket, "pc:" <> pc_id, %{})
        send(parent, {:joined, self(), result})

        case result do
          {:ok, _reply, channel} -> loop(parent, name, channel)
          {:error, _reply} -> :ok
        end
      end)

    receive do
      {:joined, ^pid, result} -> {pid, result}
    after
      1_000 -> raise "join timed out"
    end
  end

  @doc "Pushes an event from this member; the reply arrives as `{name, {:reply, status, payload}}`."
  def push_from(pid, event, payload), do: send(pid, {:push, event, payload})

  defp loop(parent, name, channel) do
    receive do
      {:push, event, payload} ->
        ref = push(channel, event, payload)

        receive do
          %Phoenix.Socket.Reply{ref: ^ref, status: status, payload: reply} ->
            send(parent, {name, {:reply, status, reply}})
        after
          1_000 -> send(parent, {name, {:reply, :timeout, nil}})
        end

        loop(parent, name, channel)

      %Phoenix.Socket.Message{event: event, payload: payload} ->
        send(parent, {name, {:message, event, payload}})
        loop(parent, name, channel)

      other ->
        send(parent, {name, other})
        loop(parent, name, channel)
    end
  end
end
