# S8.1 spike: throwaway signaling server. Not production code.
#
# Run:   elixir spikes/S8.1/server.exs
# Then:  cloudflared tunnel --url http://127.0.0.1:4000   (free quick tunnel, no account)
# Open the printed https://*.trycloudflare.com URL on the PC and on the phone.
#
# Every room member's "signal" message is forwarded to the others in the room.
# "report" messages (connection results, no IP addresses) are appended to
# spikes/S8.1/results.jsonl, which is git-ignored.

Mix.install([
  {:phoenix, "1.8.16"},
  {:bandit, "1.14.1"},
  {:jason, "1.4.4"}
])

defmodule Spike.Channel do
  use Phoenix.Channel
  require Logger

  @results Path.join(__DIR__, "results.jsonl")

  def join("room:" <> room, _params, socket) when byte_size(room) in 4..32 do
    Logger.info("join room=#{room}")
    {:ok, socket}
  end

  def join(_topic, _params, _socket), do: {:error, %{reason: "bad room"}}

  def handle_in("signal", payload, socket) do
    broadcast_from!(socket, "signal", payload)
    {:noreply, socket}
  end

  def handle_in("report", payload, socket) when is_map(payload) do
    line =
      payload
      |> Map.put("at", DateTime.utc_now() |> DateTime.to_iso8601())
      |> Jason.encode!()

    File.write!(@results, line <> "\n", [:append])
    Logger.info("report " <> line)
    {:reply, :ok, socket}
  end
end

defmodule Spike.Socket do
  use Phoenix.Socket
  channel "room:*", Spike.Channel
  def connect(_params, socket, _info), do: {:ok, socket}
  def id(_socket), do: nil
end

defmodule Spike.Router do
  use Plug.Router
  plug :match
  plug :dispatch

  get "/" do
    conn
    |> put_resp_content_type("text/html")
    |> send_file(200, Path.join(__DIR__, "index.html"))
  end

  get "/phoenix.mjs" do
    conn
    |> put_resp_content_type("text/javascript")
    |> send_file(200, Application.app_dir(:phoenix, "priv/static/phoenix.mjs"))
  end

  match _ do
    send_resp(conn, 404, "")
  end
end

defmodule Spike.Endpoint do
  use Phoenix.Endpoint, otp_app: :spike
  # Origin is the random trycloudflare host, so the check is off. Spike only.
  socket "/socket", Spike.Socket, websocket: [check_origin: false], longpoll: false
  plug Spike.Router
end

Application.put_env(:spike, Spike.Endpoint,
  adapter: Bandit.PhoenixAdapter,
  http: [ip: {127, 0, 0, 1}, port: 4000],
  server: true,
  pubsub_server: Spike.PubSub,
  secret_key_base: :crypto.strong_rand_bytes(48) |> Base.encode64()
)

{:ok, _} =
  Supervisor.start_link([{Phoenix.PubSub, name: Spike.PubSub}, Spike.Endpoint],
    strategy: :one_for_one
  )

IO.puts("S8.1 spike server on http://127.0.0.1:4000")
Process.sleep(:infinity)
