defmodule VoiceUp.MixProject do
  use Mix.Project

  def project do
    [
      app: :voiceup,
      version: "0.1.0",
      elixir: "~> 1.20",
      elixirc_paths: elixirc_paths(Mix.env()),
      start_permanent: Mix.env() == :prod,
      aliases: aliases(),
      deps: deps()
    ]
  end

  def application do
    [
      mod: {VoiceUp.Application, []},
      extra_applications: [:logger]
    ]
  end

  def cli do
    [preferred_envs: [check: :test]]
  end

  defp elixirc_paths(:test), do: ["lib", "test/support"]
  defp elixirc_paths(_), do: ["lib"]

  # Exact versions (CLAUDE.md, dependency hygiene); mix.lock is committed.
  defp deps do
    [
      {:phoenix, "1.8.17"},
      {:bandit, "1.15.0"},
      {:jason, "1.4.4"},
      {:credo, "1.7.19", only: [:dev, :test], runtime: false}
    ]
  end

  defp aliases do
    [
      setup: ["deps.get"],
      check: ["format --check-formatted", "credo --strict", "test"]
    ]
  end
end
