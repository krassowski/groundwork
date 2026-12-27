import json

import pytest
from tornado.httpclient import HTTPClientError

from whybook_groundwork.tabs import MAX_AGE, RELOAD_TIME, TABS_KEY, OpenTabs


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def tabs(clock):
    return OpenTabs(clock)


def test_a_tab_with_the_notebook_open_comes_first(tabs, clock):
    tabs.report("has-it", ["a.ipynb"], "a.ipynb", True)
    clock.now = 1
    tabs.report("used-later", ["b.ipynb"], "b.ipynb", True)
    assert tabs.ranked("a.ipynb") == ["has-it", "used-later"]


def test_the_tab_that_the_person_used_last_comes_first(tabs, clock):
    tabs.report("one", ["a.ipynb"], "a.ipynb", True)
    tabs.report("two", ["a.ipynb"], "a.ipynb", True)
    clock.now = 1
    tabs.report("one", ["a.ipynb"], "a.ipynb", True)
    clock.now = 2
    tabs.report("two", ["a.ipynb"], "a.ipynb", False)
    assert tabs.ranked() == ["one", "two"]


def test_a_tab_without_a_notebook_takes_only_a_named_one(tabs):
    tabs.report("launcher", [], None, True)
    assert (tabs.ranked(), tabs.ranked("a.ipynb")) == ([], ["launcher"])


def test_a_tab_that_stopped_reporting_is_left_out(tabs, clock):
    tabs.report("closed", ["a.ipynb"], "a.ipynb", True)
    clock.now = MAX_AGE + 1
    assert tabs.ranked() == []


def test_a_forgotten_tab_is_left_out(tabs):
    tabs.report("closed", ["a.ipynb"], "a.ipynb", True)
    tabs.forget("closed")
    assert tabs.ranked() == []


def test_a_page_can_return_for_some_time_after_it_left(tabs, clock):
    tabs.report("reloaded", ["a.ipynb"], "a.ipynb", True)
    tabs.forget("reloaded")
    before = tabs.can_return()
    clock.now = RELOAD_TIME
    assert (before, tabs.can_return()) == (True, False)


def test_a_page_that_reports_again_has_not_left(tabs):
    tabs.forget("slow")
    tabs.report("slow", ["a.ipynb"], "a.ipynb", True)
    assert not tabs.has_left("slow")


REPORT = {"open": ["a.ipynb"], "current": "a.ipynb", "focused": True}


async def test_a_report_reaches_the_tabs(jp_fetch, jp_web_app):
    await jp_fetch("whybook-groundwork", "tabs", "tab-1", method="PUT", body=json.dumps(REPORT))
    assert jp_web_app.settings[TABS_KEY].ranked("a.ipynb") == ["tab-1"]


@pytest.mark.parametrize(
    "report",
    [{"open": []}, {**REPORT, "open": "a.ipynb"}, {**REPORT, "current": 1}, {**REPORT, "stopped": "q1"}, []],
)
async def test_a_wrong_report_is_refused(jp_fetch, report):
    with pytest.raises(HTTPClientError) as error:
        await jp_fetch("whybook-groundwork", "tabs", "tab-1", method="PUT", body=json.dumps(report))
    assert error.value.code == 400


async def test_a_page_reports_the_questions_that_the_person_stopped(jp_fetch, jp_web_app):
    report = {**REPORT, "split": {"q1": "checks"}, "stopped": ["q1"]}
    await jp_fetch("whybook-groundwork", "tabs", "tab-1", method="PUT", body=json.dumps(report))
    assert jp_web_app.settings[TABS_KEY].stopped_work_on("tab-1", None, "q1")


async def test_a_report_needs_the_token(jp_fetch):
    with pytest.raises(HTTPClientError) as error:
        await jp_fetch(
            "whybook-groundwork",
            "tabs",
            "tab-1",
            method="PUT",
            body=json.dumps(REPORT),
            headers={"Authorization": ""},
        )
    assert error.value.code == 403


async def test_a_page_that_the_person_leaves_is_forgotten(jp_fetch, jp_serverapp):
    await jp_fetch("whybook-groundwork", "tabs", "one", method="PUT", body=json.dumps(REPORT))
    await jp_fetch("whybook-groundwork", "tabs", "one", method="DELETE")
    assert jp_serverapp.web_app.settings[TABS_KEY].ranked("a.ipynb") == []
