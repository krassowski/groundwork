import asyncio

import pytest
from fastmcp.tools import Tool
from jupyterlab_commands_toolkit import tools as toolkit
from pydantic import ValidationError

from whybook_groundwork import tools
from whybook_groundwork.chat import NOTES_KEY
from whybook_groundwork.tabs import TABS_KEY

DONE = {"status": "done", "answer_id": "a1", "notebook": "a.ipynb", "cells": [{"output": "1"}]}


class Browser:
    """The browser tabs, which reply to the commands in place of JupyterLab."""

    def __init__(self):
        self.closed = set()
        self.commands = []
        self.waits = [DONE]
        self.written = {}
        self.next_task = {
            "task": "Chile",
            "notebook": "checks/chile.ipynb",
            "instructions": "",
            "assumes": [],
        }
        self.page = {"findings": [], "left": 3, "after": "Chile", "notebook": "maps/a.ipynb"}
        self.split = {
            "question_id": "q1",
            "notebook": "maps/a.ipynb",
            "where": "notebooks",
            "folder": "checks",
            "findings": "checks/findings.csv",
            "tasks": 2,
        }

    async def reply(self, data, timeout, ack_timeout):
        command, args = data["name"], data["args"]
        tab = toolkit.target_client_id.get()
        if tab in self.closed:
            return {"success": False, "error": "gone", "error_code": "web_client_not_found"}
        self.commands.append((tab, command, args))
        if command == "groundwork:write":
            return {"success": True, "result": {"answer_id": "a1", "notebook": "a.ipynb", **self.written}}
        if command == "groundwork:read" and "findings_of" in args:
            return {"success": True, "result": self.page}
        if command == "groundwork:read":
            return {"success": True, "result": {"notebook": "a.ipynb", "answers": []}}
        if command == "groundwork:next-task":
            return {"success": True, "result": self.next_task}
        if command == "groundwork:split":
            return {"success": True, "result": self.split}
        return {"success": True, "result": self.waits.pop(0) if len(self.waits) > 1 else self.waits[0]}


@pytest.fixture
def browser(monkeypatch):
    browser = Browser()
    monkeypatch.setattr(toolkit, "emit_and_wait_for_result", browser.reply)
    return browser


@pytest.fixture
def tabs(jp_serverapp):
    return jp_serverapp.web_app.settings[TABS_KEY]


async def test_the_answer_goes_to_the_tab_with_the_notebook(browser, tabs):
    tabs.report("other", ["b.ipynb"], "b.ipynb", True)
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    await tools.answer_in_notebook("How many?", ["1"])
    assert {tab for tab, _, _ in browser.commands} == {"mine"}


async def test_the_answer_goes_to_the_next_tab_when_the_first_is_closed(browser, tabs):
    tabs.report("open", ["a.ipynb"], "a.ipynb", True)
    tabs.report("closed", ["a.ipynb"], "a.ipynb", True)
    browser.closed.add("closed")
    await tools.answer_in_notebook("How many?", ["1"])
    assert {tab for tab, _, _ in browser.commands} == {"open"}


async def test_an_agent_ends_its_turn_after_the_person_stopped_the_work(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.next_task = {"held": True, "halted": True}
    assert "The person stopped the work" in (await tools.next_task("q1"))["message"]


@pytest.mark.parametrize(
    "waiting, expected",
    [(0, "You are done. Other agents"), (1, "1 task waits for an agent."), (2, "2 tasks wait for an agent.")],
)
async def test_an_agent_reads_how_many_tasks_wait(browser, tabs, waiting, expected):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{"messages": [], "done": 1, "working": 1, "waiting": waiting}]
    reply = await tools.finish_task("q1", "Chile", "Yes", False)
    assert reply["message"].startswith(expected)


async def test_a_folder_that_does_not_exist_is_named(browser, tabs):
    with pytest.raises(ValueError, match="The folder new does not exist"):
        await tools.answer_in_notebook("How many?", ["1"], notebook="new/a.ipynb")


async def test_the_answer_goes_to_the_tab_that_jupyter_ai_named(browser, tabs):
    tabs.report("chat", [], None, True)
    tabs.report("other", ["a.ipynb"], "a.ipynb", True)
    token = toolkit.target_client_id.set("chat")
    try:
        await tools.answer_in_notebook("How many?", ["1"])
    finally:
        toolkit.target_client_id.reset(token)
    assert {tab for tab, _, _ in browser.commands} == {"chat"}


async def test_the_answer_goes_to_the_new_tab_when_the_person_reloaded_the_page(browser, tabs):
    tabs.report("new", ["a.ipynb"], "a.ipynb", True)
    browser.closed.add("chat")
    token = toolkit.target_client_id.set("chat")
    try:
        await tools.answer_in_notebook("How many?", ["1"])
    finally:
        toolkit.target_client_id.reset(token)
    assert {tab for tab, _, _ in browser.commands} == {"new"}


async def test_a_page_that_the_person_left_is_not_tried_first(browser, tabs):
    tabs.report("chat", ["a.ipynb"], "a.ipynb", True)
    tabs.report("new", ["a.ipynb"], "a.ipynb", True)
    tabs.forget("chat")
    token = toolkit.target_client_id.set("chat")
    try:
        await tools.answer_in_notebook("How many?", ["1"])
    finally:
        toolkit.target_client_id.reset(token)
    assert {tab for tab, _, _ in browser.commands} == {"new"}


async def test_a_file_that_is_not_a_notebook_is_refused(tabs):
    with pytest.raises(ValueError, match="is not a notebook"):
        await tools.answer_in_notebook("How many?", ["1"], notebook="homes.csv")


async def test_the_agent_is_told_when_no_notebook_is_open(browser, tabs):
    tabs.report("launcher", [], None, True)
    with pytest.raises(RuntimeError, match="No notebook is open"):
        await tools.answer_in_notebook("How many?", ["1"])


async def test_the_answer_waits_for_a_page_that_the_person_reloads(browser, tabs, monkeypatch):
    monkeypatch.setattr(tools, "LOOK_STEP", 0.01)
    tabs.forget("old")
    asyncio.get_running_loop().call_later(0.05, tabs.report, "new", ["a.ipynb"], "a.ipynb", True)
    await tools.answer_in_notebook("How many?", ["1"])
    assert {tab for tab, _, _ in browser.commands} == {"new"}


async def test_an_agent_ends_its_turn_when_the_question_tells_that_no_page_is_open(
    browser, jp_serverapp, monkeypatch
):
    notes = jp_serverapp.web_app.settings[NOTES_KEY]
    monkeypatch.setattr(notes, "note_closed_page", lambda headers: True)
    with pytest.raises(RuntimeError, match="End your turn now"):
        await tools.answer_in_notebook("How many?", ["1"])


async def test_an_agent_outside_the_chat_asks_the_person_to_open_jupyterlab(browser, jp_serverapp):
    with pytest.raises(RuntimeError, match="Ask the person to open it"):
        await tools.answer_in_notebook("How many?", ["1"])


async def test_the_agent_is_told_how_to_correct_code_that_failed(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{**DONE, "status": "error"}]
    result = await tools.answer_in_notebook("How many?", ["1"])
    assert "replaces='a1'" in result["message"]


async def test_the_agent_is_told_that_no_page_shows_the_notebook(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.written = {"message": "No page shows it."}
    result = await tools.answer_in_notebook("How many?", ["1"])
    assert result["message"] == "No page shows it."


async def test_the_agent_is_told_that_the_cells_above_did_not_run(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{**DONE, "status": "error", "needs_cells_above": True}]
    result = await tools.answer_in_notebook("How many?", ["1"], run_above=False)
    assert "run_above=false" in result["message"]


async def test_a_chart_reaches_the_agent_as_an_image(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{**DONE, "cells": [{"output": "", "images": ["aGk="]}]}]
    result = await tools.answer_in_notebook("How many?", ["1"])
    assert [content.type for content in result.content] == ["text", "image"]


async def test_a_notebook_that_does_not_exist_is_created(browser, tabs, jp_root_dir):
    tabs.report("mine", [], None, True)
    await tools.answer_in_notebook("How many?", ["1"], notebook="new.ipynb")
    assert (jp_root_dir / "new.ipynb").exists()


async def test_a_new_notebook_starts_the_default_kernel(browser, tabs, jp_root_dir):
    tabs.report("mine", [], None, True)
    await tools.answer_in_notebook("How many?", ["1"], notebook="new.ipynb")
    # Without it, JupyterLab asks the person for a kernel, and the agent waits.
    assert browser.commands[0][2]["is_new"] is True


async def test_an_agent_that_ends_gets_the_messages_of_the_others(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    tabs.add_split("mine", "q1", "checks")
    browser.waits = [{"done": 1, "waiting": 1, "working": 0, "messages": ["Peru: check 2015"]}]
    reply = await tools.finish_task("q1", "Chile", "It agrees", False)
    assert "Other agents wrote to you" in reply["message"]


async def test_code_that_an_agent_tries_gives_its_output(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{"output": "3"}]
    assert await tools.try_code("1 + 2") == {"cells": [{"output": "3"}]}


@pytest.mark.parametrize("task", ["Chile", "q1/Chile"])
async def test_code_for_a_task_takes_the_arguments_of_finish_task(browser, tabs, task):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{"output": "3"}]
    await tools.try_code("1 + 2", question_id="q1", task=task)
    assert browser.commands[-1][2]["task"] == "q1/Chile"


async def test_code_for_a_question_has_to_name_its_task(browser, tabs):
    with pytest.raises(ValueError, match="Give the name of your task"):
        await tools.try_code("1 + 2", question_id="q1")


async def test_an_agent_can_wait_for_code_that_takes_long(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{"running": "t1"}, {"output": "3"}]
    first = await tools.try_code("slow()")
    assert "wait_for='t1'" in first["message"]
    assert await tools.try_code(wait_for="t1") == {"cells": [{"output": "3"}]}


async def test_a_task_goes_to_the_tab_that_has_the_question(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    tabs.report("other", ["b.ipynb"], "b.ipynb", True)
    tabs.add_split("mine", "q1", "checks")
    await tools.next_task("q1")
    assert [tab for tab, _, _ in browser.commands] == ["mine"]


@pytest.fixture
def stopped_page(tabs):
    split = {"q1": "checks"}
    tabs.report("stopped", ["a.ipynb"], "a.ipynb", True, split, ["q1"])
    tabs.report("used-later", ["a.ipynb"], "a.ipynb", True, split)
    return "stopped"


async def test_a_stopped_question_goes_to_the_page_where_the_person_stopped_it(browser, stopped_page):
    await tools.next_task("q1")
    assert [tab for tab, _, _ in browser.commands] == [stopped_page]


async def test_a_message_in_the_chat_of_another_page_does_not_undo_a_stop(browser, stopped_page):
    token = toolkit.target_client_id.set("used-later")
    try:
        await tools.next_task("q1")
    finally:
        toolkit.target_client_id.reset(token)
    assert [tab for tab, _, _ in browser.commands] == [stopped_page]


async def test_the_notebook_of_a_task_goes_to_the_page_that_stopped_its_question(
    browser, stopped_page, jp_root_dir
):
    (jp_root_dir / "checks").mkdir()
    await tools.answer_in_notebook("Does it agree?", ["1"], notebook="checks/chile.ipynb")
    assert {tab for tab, _, _ in browser.commands} == {stopped_page}


async def test_another_question_goes_to_the_page_that_the_person_used_last(browser, stopped_page):
    await tools.answer_in_notebook("How many?", ["1"], notebook="a.ipynb")
    assert {tab for tab, _, _ in browser.commands} == {"used-later"}


@pytest.mark.parametrize(("setup", "expected"), [('task = "Chile"\nprint(task)', True), ("x = 1", False)])
async def test_an_agent_reads_how_to_give_the_name_to_a_program(browser, tabs, setup, expected):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.next_task["setup"] = setup
    reply = await tools.next_task("q1")
    assert ("subprocess.run(['wc', '-l', task])" in reply["message"]) == expected


async def test_the_question_of_a_task_finds_the_tab_for_its_answer(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    tabs.report("other", ["b.ipynb"], "b.ipynb", True)
    tabs.add_split("mine", "q1", "checks")
    await tools.answer_in_notebook("Does it agree?", ["1"], task="q1/Chile")
    assert {tab for tab, _, _ in browser.commands} == {"mine"}


async def test_an_agent_can_correct_its_task_with_replaces(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    await tools.answer_in_notebook("Does it agree?", ["1"], replaces="q1/Chile")
    written = browser.commands[0][2]
    assert written["task"] == "q1/Chile"
    assert "replaces" not in written


async def test_the_name_of_a_task_alone_is_not_its_id(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    with pytest.raises(ValueError, match="task_id"):
        await tools.answer_in_notebook("Does it agree?", ["1"], task="Chile")


async def test_the_agent_is_told_how_to_correct_the_code_of_its_task(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{**DONE, "status": "error"}]
    message = await tools._finished("mine", "a.ipynb", "q1/Chile")
    assert "task='q1/Chile'" in message["message"]


async def test_the_agent_of_a_task_in_cells_gets_the_id_of_its_task(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.next_task = {"task": "Chile", "task_id": "q1/Chile", "instructions": "", "assumes": []}
    assert "task='q1/Chile'" in (await tools.next_task("q1"))["message"]


async def test_an_agent_does_not_repeat_what_all_tasks_assume(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.next_task["assumes"] = ["the years are the same"]
    assert "do not repeat them" in (await tools.next_task("q1"))["message"]


async def test_an_agent_that_does_a_task_again_shows_its_checks(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.next_task["earlier_finding"] = "It agrees."
    assert "put each check" in (await tools.next_task("q1"))["message"]


async def test_the_notebooks_of_the_tasks_belong_to_the_tab_of_the_question(browser, tabs):
    tabs.report("mine", ["maps/a.ipynb"], "maps/a.ipynb", True)
    await tools.split_question("Do they agree?", "Compare", ["Chile", "Peru"], "notebooks", "checks")
    tabs.report("other", ["b.ipynb"], "b.ipynb", True, {})
    assert tabs.ranked("maps/checks/chile.ipynb")[0] == "mine"


async def test_the_agent_is_told_where_the_table_with_the_findings_is(browser, tabs):
    tabs.report("mine", ["maps/a.ipynb"], "maps/a.ipynb", True)
    browser.split = {
        "question_id": "q1",
        "notebook": "maps/a.ipynb",
        "where": "cells",
        "findings": "checks.csv",
        "tasks": 2,
    }
    split = await tools.split_question("Do they agree?", "Compare", ["Chile", "Peru"], "cells", "checks")
    assert "checks.csv" in split["message"]


async def test_the_tasks_can_build_on_an_answer(browser, tabs):
    tabs.report("mine", ["maps/a.ipynb"], "maps/a.ipynb", True)
    await tools.split_question(
        "Do they agree?", "Compare", ["Chile", "Peru"], "cells", "checks", builds_on=["a1"]
    )
    assert browser.commands[-1][2]["builds_on"] == ["a1"]


async def test_the_agent_is_told_that_no_task_is_left(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    tabs.add_split("mine", "q1", "checks")
    browser.next_task = None
    assert "nothing more to do" in (await tools.next_task("q1"))["message"]


async def test_the_tool_waits_for_code_that_runs(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{**DONE, "status": "running"}, {**DONE, "status": "running"}, DONE]
    result = await tools.answer_in_notebook("How many?", ["1"])
    assert result["status"] == "done"


async def test_the_tool_waits_for_code_in_the_page_that_the_person_reloaded(browser, tabs):
    tabs.forget("old")
    tabs.report("new", ["a.ipynb"], "a.ipynb", True)
    await tools._finished("old", "a.ipynb", "a1")
    assert [tab for tab, _, _ in browser.commands] == ["new"]


async def test_the_tool_waits_for_code_in_another_page_when_the_first_is_gone(browser, tabs):
    tabs.report("open", ["a.ipynb"], "a.ipynb", True)
    tabs.report("gone", ["a.ipynb"], "a.ipynb", True)
    browser.closed.add("gone")
    await tools._finished("gone", "a.ipynb", "a1")
    assert [tab for tab, _, _ in browser.commands] == ["open"]


async def test_the_agent_is_told_how_to_wait_for_long_code(browser, tabs, monkeypatch):
    monkeypatch.setattr(tools, "MAX_WAIT", 0)
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    browser.waits = [{**DONE, "status": "running"}]
    result = await tools.answer_in_notebook("How many?", ["1"])
    assert "wait_for='a1'" in result["message"]


async def test_read_answers_waits_for_an_answer(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    assert (await tools.read_answers(wait_for="a1"))["status"] == "done"


async def test_an_absolute_path_is_read_from_the_root_of_the_server(jp_serverapp, jp_root_dir):
    (jp_root_dir / "a.ipynb").write_text("{}")
    assert await tools._server_path(str(jp_root_dir / "a.ipynb")) == "a.ipynb"


async def test_a_link_finds_a_notebook_with_a_number_sign_in_its_name(jp_serverapp, jp_root_dir):
    (jp_root_dir / "week #2.ipynb").write_text("{}")
    assert await tools._full_link("week #2.ipynb#a1") == "week #2.ipynb#a1"


async def test_a_link_can_name_a_task_with_a_number_sign():
    assert await tools._full_link("q1/Task #2") == "q1/Task #2"


@pytest.mark.parametrize("path", ["gone.ipynb", "../a.ipynb", "/etc/passwd"])
async def test_a_path_outside_the_folder_of_the_server_is_refused(jp_serverapp, path):
    with pytest.raises(ValueError, match="There is no notebook"):
        await tools._server_path(path)


def limits_in(schema, path=""):
    """The place, the limit and the description of each text with a maximum length."""
    if isinstance(schema, dict):
        if "maxLength" in schema:
            yield path, schema["maxLength"], schema.get("description", "")
        for key, value in schema.items():
            yield from limits_in(value, f"{path}/{key}")


@pytest.mark.parametrize("name", [name.partition(":")[2] for name in tools.TOOLS])
def test_the_description_of_a_text_tells_its_longest_length(name):
    schema = Tool.from_function(getattr(tools, name)).parameters
    silent = [path for path, limit, words in limits_in(schema) if f"at most {limit} characters" not in words]
    assert silent == []


async def test_the_ways_of_the_tasks_have_the_name_of_their_choice(browser, tabs):
    tabs.report("mine", ["a.ipynb"], "a.ipynb", True)
    options = [tools.TasksOption(text="mean", tasks=["a"]), tools.TasksOption(text="median", tasks=["b"])]
    await tools.show_differences("q1", "which average", options)
    assert browser.commands[0][2]["choice"] == "which average"


def test_an_edit_needs_a_text_to_find():
    with pytest.raises(ValidationError):
        tools.Edit(find="", replace="a")


async def test_findings_come_from_the_tab_that_has_the_question(browser, tabs):
    tabs.report("one", ["a.ipynb"], "a.ipynb", focused=True, split={"q1": "maps/checks"})
    tabs.report("two", ["b.ipynb"], "b.ipynb", focused=True)
    await tools.read_answers(findings_of="q1", after="Chile")
    tab, _, args = browser.commands[0]
    assert (tab, args["findings_of"], args["after"]) == ("one", "q1", "Chile")


async def test_an_agent_reads_how_to_get_the_next_findings(browser, tabs):
    tabs.report("one", ["a.ipynb"], "a.ipynb", focused=True)
    page = await tools.read_answers(findings_of="q1")
    assert page["message"] == (
        "3 findings are left. Call read_answers with findings_of='q1' and after='Chile' for the next ones."
    )


async def test_an_agent_reads_that_no_finding_is_left(browser, tabs):
    browser.page = {"findings": [], "left": 0, "notebook": "maps/a.ipynb"}
    tabs.report("one", ["a.ipynb"], "a.ipynb", focused=True)
    assert (await tools.read_answers(findings_of="q1"))["message"] == "No finding is left."
