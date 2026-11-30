defmodule VoiceUpWeb.PcChannel do
  @moduledoc """
  One Channel per PC, `pc:<pc_id>`. At most one PC and one phone join it. Each
  signaling message is validated by `VoiceUp.Signal` and forwarded only to the
  other member; nothing is stored, and logs carry event names, never payloads.
  """

  # Phoenix's own join/handle_in logs print payloads (SDP, ICE); ours carry names only.
  use Phoenix.Channel, log_join: false, log_handle_in: false

  require Logger

  alias VoiceUp.Signal

  @impl true
  def join("pc:" <> pc_id, _params, socket) do
    role = socket.assigns.role

    with :ok <- Signal.validate_pc_id(pc_id),
         {:ok, _owner} <- Registry.register(VoiceUp.Rooms, {pc_id, role}, nil) do
      Logger.info("joined role=#{role}")
      {:ok, assign(socket, :pc_id, pc_id)}
    else
      {:error, :bad_pc_id} ->
        Logger.warning("join refused: bad_pc_id")
        {:error, %{reason: "bad_pc_id"}}

      {:error, {:already_registered, _pid}} ->
        Logger.warning("join refused: role_taken role=#{role}")
        {:error, %{reason: "role_taken"}}
    end
  end

  @impl true
  def handle_in(event, payload, socket) do
    case Signal.validate(event, payload) do
      :ok ->
        broadcast_from!(socket, event, payload)
        {:reply, :ok, socket}

      {:error, reason} ->
        Logger.warning(
          "signal rejected event=#{inspect(event, printable_limit: 40)} reason=#{reason}"
        )

        {:reply, {:error, %{reason: Atom.to_string(reason)}}, socket}
    end
  end
end
