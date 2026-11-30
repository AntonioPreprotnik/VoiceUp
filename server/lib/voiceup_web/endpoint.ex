defmodule VoiceUpWeb.Endpoint do
  use Phoenix.Endpoint, otp_app: :voiceup

  # The Android app sends no Origin header, so the origin check is off. Until
  # the deferred stories return (PLAN.md, 2026-11-30) this runs on the home
  # network only. Frames are capped well above the largest valid message.
  socket "/socket", VoiceUpWeb.SignalSocket,
    websocket: [check_origin: false, max_frame_size: 65_536],
    longpoll: false

  plug :phone_test_page
  plug :not_found

  # Dev only (S10.2): a browser page that plays the phone until the Android app connects itself.
  defp phone_test_page(%Plug.Conn{method: "GET", path_info: ["phone-test"]} = conn, _opts) do
    if Application.get_env(:voiceup, :phone_test_page, false) do
      conn
      |> Plug.Conn.put_resp_content_type("text/html")
      |> Plug.Conn.send_file(200, Application.app_dir(:voiceup, "priv/dev/phone-test.html"))
      |> Plug.Conn.halt()
    else
      conn
    end
  end

  defp phone_test_page(conn, _opts), do: conn

  defp not_found(conn, _opts) do
    conn
    |> Plug.Conn.send_resp(404, "")
    |> Plug.Conn.halt()
  end
end
