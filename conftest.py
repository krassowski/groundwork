import pytest

pytest_plugins = ("pytest_jupyter.jupyter_server",)


@pytest.fixture
def jp_server_config(jp_server_config):
    return {
        "ServerApp": {
            "jpserver_extensions": {"whybook_groundwork": True},
            # The server then refuses a request without a token at every address.
            "allow_unauthenticated_access": False,
        }
    }
