defmodule VoiceUpWeb.EndpointTest do
  use ExUnit.Case

  import Plug.Test

  defp get(path), do: VoiceUpWeb.Endpoint.call(conn(:get, path), [])

  test "answers 404 to every plain HTTP request" do
    assert get("/").status == 404
    assert get("/api").status == 404
  end

  test "the phone stand-in page is off unless configured" do
    assert get("/phone-test").status == 404
  end

  test "serves the phone stand-in page when configured" do
    Application.put_env(:voiceup, :phone_test_page, true)
    on_exit(fn -> Application.delete_env(:voiceup, :phone_test_page) end)

    conn = get("/phone-test")
    assert conn.status == 200
    assert conn.resp_body =~ "VoiceUp phone stand-in"
  end
end
