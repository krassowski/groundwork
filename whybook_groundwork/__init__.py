"""Answers of AI agents as notebook cells, with what each answer assumes."""

try:
    from ._version import __version__
except ImportError:
    # The build writes the version file.
    __version__ = "dev"

from .chat import NOTES_KEY, STATE_EVENT, QuestionNotes
from .tabs import TABS_KEY, OpenTabs, TabHandler


def _jupyter_labextension_paths():
    return [{"src": "labextension", "dest": "whybook-groundwork"}]


def _jupyter_server_extension_points():
    return [{"module": "whybook_groundwork"}]


def _load_jupyter_server_extension(serverapp):
    from jupyter_server.utils import url_path_join

    web_app = serverapp.web_app
    web_app.settings[TABS_KEY] = OpenTabs()
    web_app.settings[NOTES_KEY] = notes = QuestionNotes(web_app.settings)
    serverapp.event_logger.add_listener(schema_id=STATE_EVENT, listener=notes.on_state)
    pattern = url_path_join(web_app.settings["base_url"], "whybook-groundwork", "tabs", r"([\w-]+)")
    web_app.add_handlers(".*$", [(pattern, TabHandler)])
