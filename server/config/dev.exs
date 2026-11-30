import Config

config :phoenix, :plug_init_mode, :runtime

# The phone stand-in page at /phone-test (S10.2). Never in prod or test.
config :voiceup, phone_test_page: true
