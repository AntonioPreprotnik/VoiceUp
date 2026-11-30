defmodule VoiceUpWeb.Endpoint do
  use Phoenix.Endpoint, otp_app: :voiceup

  # The Android app sends no Origin header, so the origin check is off. Until
  # the deferred stories return (PLAN.md, 2026-11-30) this runs on the home
  # network only. Frames are capped well above the largest valid message.
  socket "/socket", VoiceUpWeb.SignalSocket,
    websocket: [check_origin: false, max_frame_size: 65_536],
    longpoll: false

  plug :not_found

  defp not_found(conn, _opts) do
    conn
    |> Plug.Conn.send_resp(404, "")
    |> Plug.Conn.halt()
  end
end
