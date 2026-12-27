"""The notebooks that each browser tab has open, so that an answer goes to one tab."""

import json
import time
from dataclasses import dataclass, field

from jupyter_server.auth.decorator import authorized
from jupyter_server.base.handlers import APIHandler
from tornado import web

TABS_KEY = "whybook_groundwork_tabs"

# In seconds. A tab reports every minute, but browsers slow down hidden tabs.
MAX_AGE = 300

# In seconds. JupyterLab can take this long to load again on a slow connection.
RELOAD_TIME = 30


@dataclass
class Tab:
    open: list[str]
    current: str | None
    reported_at: float
    focused_at: float = field(default=0)
    split: dict[str, str] = field(default_factory=dict)
    # The IDs of the questions and tasks that the person stopped on this page, and the notebooks of these tasks.
    # Another page does not know them.
    stopped: list[str] = field(default_factory=list)

    def has(self, notebook: str | None, question: str | None) -> bool:
        if question is not None and question in self.split:
            return True
        if notebook is None:
            return False
        return notebook in self.open or notebook.rpartition("/")[0] in self.split.values()

    def stopped_work_on(self, notebook: str | None, question: str | None, task: str | None) -> bool:
        folder = (notebook or "").rpartition("/")[0]
        return any(
            each in (question, task, notebook) or self.split.get(each, "") == folder != ""
            for each in self.stopped
        )


class OpenTabs:
    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._tabs: dict[str, Tab] = {}
        # When each page left.
        self._left: dict[str, float] = {}

    def report(
        self,
        client_id: str,
        open: list[str],
        current: str | None,
        focused: bool,
        split: dict[str, str] | None = None,
        stopped: list[str] | None = None,
    ) -> None:
        now = self._clock()
        before = self._tabs.get(client_id)
        # The first report comes from a page that the person has just opened.
        focused_at = now if focused or before is None else before.focused_at
        self._tabs[client_id] = Tab(open, current, now, focused_at, split or {}, stopped or [])
        self._left.pop(client_id, None)

    def add_split(self, client_id: str, question: str, folder: str) -> None:
        if client_id in self._tabs:
            self._tabs[client_id].split[question] = folder

    def forget(self, client_id: str) -> None:
        self._tabs.pop(client_id, None)
        self._left[client_id] = self._clock()

    def knows(self, client_id: str) -> bool:
        """False once the person has closed the page."""
        return client_id in self._tabs

    def has_left(self, client_id: str) -> bool:
        return client_id in self._left

    def is_open(self) -> bool:
        return bool(self._recent())

    def can_return(self) -> bool:
        """Whether a page left so recently that the person can have reloaded it."""
        return any(self._clock() - left < RELOAD_TIME for left in self._left.values())

    def stopped_work_on(
        self, client_id: str, notebook: str | None, question: str | None, task: str | None = None
    ) -> bool:
        tab = self._tabs.get(client_id)
        return tab is not None and tab.stopped_work_on(notebook, question, task)

    def ranked(self, notebook: str | None = None, question: str | None = None) -> list[str]:
        """The tabs that can take an answer, the best one first.

        A tab with the notebook or the question comes before the others, then the tab that the person used last.
        Without a notebook, the tab needs a current one.
        """
        tabs = self._recent()
        if notebook is None:
            tabs = {key: tab for key, tab in tabs.items() if tab.current}
        return sorted(
            tabs, key=lambda key: (tabs[key].has(notebook, question), tabs[key].focused_at), reverse=True
        )

    def _recent(self) -> dict[str, Tab]:
        oldest = self._clock() - MAX_AGE
        return {key: tab for key, tab in self._tabs.items() if tab.reported_at >= oldest}


class TabHandler(APIHandler):
    auth_resource = "contents"

    @web.authenticated
    @authorized
    def put(self, client_id: str) -> None:
        report = self.get_json_body()
        try:
            opened, current, focused = report["open"], report["current"], report["focused"]
        except (KeyError, TypeError) as error:
            raise web.HTTPError(400, "The report needs open, current and focused.") from error
        if not isinstance(opened, list) or not all(isinstance(path, str) for path in opened):
            raise web.HTTPError(400, "open is a list of paths.")
        if current is not None and not isinstance(current, str):
            raise web.HTTPError(400, "current is a path or null.")
        split = report.get("split", {})
        if not isinstance(split, dict) or not all(isinstance(folder, str) for folder in split.values()):
            raise web.HTTPError(400, "split gives the folder of each question.")
        stopped = report.get("stopped", [])
        if not isinstance(stopped, list) or not all(isinstance(each, str) for each in stopped):
            raise web.HTTPError(400, "stopped is a list of IDs and paths.")
        self.settings[TABS_KEY].report(client_id, opened, current, bool(focused), split, stopped)
        self.finish(json.dumps({}))

    @web.authenticated
    @authorized
    def delete(self, client_id: str) -> None:
        self.settings[TABS_KEY].forget(client_id)
        self.set_status(204)
        self.finish()
