defmodule VoiceUp.Signal do
  @moduledoc """
  Validation of signaling messages (PLAN.md S8.2, TECH_SPEC §9.2). Pure: no
  processes, no I/O. Every message must have exactly the expected keys, the
  expected types and sizes within the limits below.
  """

  @max_sdp_bytes 16_384
  @max_candidate_bytes 1_024
  @max_mid_bytes 64
  @max_m_line_index 63

  @pc_id ~r/\A[A-Za-z0-9_-]{22}\z/
  @session_id ~r/\A[A-Za-z0-9_-]{8,64}\z/

  @type reason ::
          :unknown_event | :bad_shape | :bad_session_id | :bad_sdp | :sdp_too_large | :bad_ice

  @doc "The events the server forwards."
  def events, do: ~w(session:request sdp:offer sdp:answer ice)

  @doc "A PC ID is 128 random bits in unpadded base64url: 22 characters."
  @spec validate_pc_id(term) :: :ok | {:error, :bad_pc_id}
  def validate_pc_id(id) when is_binary(id) do
    if Regex.match?(@pc_id, id), do: :ok, else: {:error, :bad_pc_id}
  end

  def validate_pc_id(_id), do: {:error, :bad_pc_id}

  @spec validate(String.t(), term) :: :ok | {:error, reason}
  def validate("session:request", %{"session_id" => sid} = p) when map_size(p) == 1,
    do: session_id(sid)

  def validate(event, %{"session_id" => sid, "sdp" => sdp} = p)
      when event in ["sdp:offer", "sdp:answer"] and map_size(p) == 2 do
    with :ok <- session_id(sid), do: sdp(sdp)
  end

  def validate(
        "ice",
        %{"session_id" => sid, "candidate" => c, "sdp_mid" => mid, "sdp_m_line_index" => i} = p
      )
      when map_size(p) == 4 do
    with :ok <- session_id(sid), do: ice(c, mid, i)
  end

  def validate(event, _payload) do
    if event in events(), do: {:error, :bad_shape}, else: {:error, :unknown_event}
  end

  defp session_id(sid) when is_binary(sid) do
    if Regex.match?(@session_id, sid), do: :ok, else: {:error, :bad_session_id}
  end

  defp session_id(_sid), do: {:error, :bad_session_id}

  defp sdp(sdp) when is_binary(sdp) and byte_size(sdp) > @max_sdp_bytes,
    do: {:error, :sdp_too_large}

  defp sdp(sdp) when is_binary(sdp) and byte_size(sdp) > 0, do: :ok
  defp sdp(_sdp), do: {:error, :bad_sdp}

  # A null candidate marks the end of candidates; then mid and index are null too.
  defp ice(nil, nil, nil), do: :ok

  defp ice(c, mid, i)
       when is_binary(c) and byte_size(c) <= @max_candidate_bytes and
              (is_nil(mid) or (is_binary(mid) and byte_size(mid) <= @max_mid_bytes)) and
              (is_nil(i) or (is_integer(i) and i >= 0 and i <= @max_m_line_index)),
       do: :ok

  defp ice(_c, _mid, _i), do: {:error, :bad_ice}
end
