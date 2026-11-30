defmodule VoiceUpWeb.SignalSocket do
  @moduledoc """
  WebSocket for the PC and the phone. Connect params: `role`, either `"pc"` or
  `"phone"`. Device-key authentication returns with S9.2-S9.4 (TECH_SPEC §9.2).
  """

  # Phoenix's connect log prints the params; ours carries the outcome only.
  use Phoenix.Socket, log: false

  require Logger

  channel "pc:*", VoiceUpWeb.PcChannel

  @roles ~w(pc phone)

  @impl true
  def connect(%{"role" => role}, socket, _connect_info) when role in @roles do
    {:ok, assign(socket, :role, role)}
  end

  def connect(_params, _socket, _connect_info) do
    Logger.warning("signal socket refused: bad_role")
    :error
  end

  @impl true
  def id(_socket), do: nil
end
