import Config

# Home-network setup (PLAN.md, 2026-11-30): listen on every interface so the
# phone on the same Wi-Fi can reach the PC. PORT defaults to 4000.
if config_env() != :test do
  config :voiceup, VoiceUpWeb.Endpoint,
    http: [ip: {0, 0, 0, 0}, port: String.to_integer(System.get_env("PORT", "4000"))],
    server: true,
    # Nothing is signed or stored, so a fresh key per start is enough.
    secret_key_base:
      System.get_env("SECRET_KEY_BASE") || Base.encode64(:crypto.strong_rand_bytes(48))
end
