import asyncio
import os
import re
import time
from pathlib import Path
from typing import Annotated, Any, Literal, get_args

from jupyter_server.serverapp import ServerApp
from jupyter_server.utils import ensure_async
from pydantic import AfterValidator, BaseModel, BeforeValidator, Field

from .chat import NOTES_KEY
from .tabs import TABS_KEY, OpenTabs

# jupyter-server-mcp reads these names through the entry point.
TOOLS = [
    "whybook_groundwork.tools:answer_in_notebook",
    "whybook_groundwork.tools:read_answers",
    "whybook_groundwork.tools:split_question",
    "whybook_groundwork.tools:next_task",
    "whybook_groundwork.tools:finish_task",
    "whybook_groundwork.tools:tell_others",
    "whybook_groundwork.tools:show_differences",
    "whybook_groundwork.tools:rate_findings",
    "whybook_groundwork.tools:dispute_answer",
    "whybook_groundwork.tools:try_code",
    "whybook_groundwork.tools:suggest_change",
]

# In seconds. Some agents give up on a tool after 60 s, and the code continues in the notebook.
MAX_WAIT = 45
WAIT_STEP = 5

# A page with many answers is slow to reply.
ACK_TIMEOUT = 15
# A task can wait 40 s for a free kernel before the page replies.
REPLY_TIMEOUT = 50
# How often to look for a page that the person reloads.
LOOK_STEP = 0.5

NO_SHELL = (
    "Never put it into a line with !, where a part of a name can run as a command: "
    "use subprocess.run(['wc', '-l', task])."
)

MAX_IMAGES = 3
MAX_IMAGE_BYTES = 1_500_000


def _at_most(limit: int) -> Any:
    """Takes a text that is a little too long, because a refused call costs the agent another one."""

    def check(text: str) -> str:
        if len(text) > 1.5 * limit:
            raise ValueError(f"Write at most {limit} characters, not {len(text)}")
        return text

    return AfterValidator(check)


def _limit(limit: int) -> dict[str, Any]:
    """The limit in the schema, which pydantic does not check."""
    return {"maxLength": limit}


class Edit(BaseModel):
    find: str = Field(min_length=1, description="Code that is in all cells together exactly once")
    replace: str = Field(
        min_length=1,
        description="The new code. It must be in the changed cells exactly once too, "
        "so that the person can go back: keep the variable name in both",
    )


class Cell(BaseModel):
    cell_type: Literal["code", "markdown"]
    source: str = Field(min_length=1)


class OtherOption(BaseModel):
    text: Annotated[str, _at_most(120)] = Field(
        min_length=1,
        json_schema_extra=_limit(120),
        description="The other assumption, in words like those of the first, in at most 120 characters. "
        "Leave out the result that it gives, because the person chooses by what is true for the data",
    )
    edits: list[Edit] = Field(
        [],
        description="The changes to the cells for this option. Leave them out when this option needs more than edits. "
        "Change the sentence and the labels of a chart too when they name the first option, such as the word median. "
        "Compute words that judge a number, such as better or worse, from the number",
    )


# The pictures of these names are in src/assumptionIcons.ts.
IconName = Literal[
    "time",
    "place",
    "people",
    "sample",
    "comparison",
    "trend",
    "missing",
    "duplicate",
    "outlier",
    "error",
    "source",
    "measurement",
    "match",
    "unit",
    "scale",
    "money",
    "average",
    "definition",
    "filter",
    "threshold",
    "cause",
    "model",
    "chance",
    "regulation",
]


def _known_icon(name: Any) -> Any:
    """An answer does not fail because of its icon."""
    return name if name in get_args(IconName) else None


AssumptionIcon = Annotated[
    IconName | None,
    BeforeValidator(_known_icon),
    Field(description="What it is about, shown as an icon. Leave it out when no name fits"),
]


class Assumption(BaseModel):
    text: Annotated[str, _at_most(160)] = Field(
        min_length=1,
        json_schema_extra=_limit(160),
        description="What has to be true for the answer to hold, as one short sentence that a colleague understands, "
        "of at most 160 characters. Name things in ordinary words, without the names of columns or variables. "
        "If your evidence shows that it is wrong, use the other option",
    )
    icon: AssumptionIcon = None
    evidence: str | None = Field(
        None,
        description="Short code that shows whether the data agree, when they can. "
        "It has a cell of its own above your cells, so it imports and reads what it needs. "
        "Its last line is a text, which the notebook shows without print(): the whole text of the assumption, a colon, "
        "a comparison that is true when the data agree, and the numbers with their total. "
        "For the text All waits are in minutes:\n"
        "import pandas as pd\n"
        "waits = pd.read_csv('visits.csv').wait\n"
        "low = (waits < 1).sum()\n"
        "f'All waits are in minutes: {low == 0} ({low} of {len(waits)} waits are below 1)'\n"
        "Leave out the comparison when the data cannot decide. "
        "Above the last line, display() can show a line for another option, a chart or a table. "
        "Give its variables names that the notebook does not use yet",
    )
    other_options: list[OtherOption] = Field([], description="The other options for this choice")


class TasksAssumption(BaseModel):
    text: str = Field(
        min_length=1,
        description="What all tasks assume, as one short sentence. "
        "Name things in ordinary words, without the names of columns or variables",
    )
    icon: AssumptionIcon = None


def _as_object(given: Any) -> Any:
    """Some agents write an assumption as plain text."""
    return {"text": given} if isinstance(given, str) else given


AnyAssumption = Annotated[Assumption, BeforeValidator(_as_object)]
AnyTasksAssumption = Annotated[TasksAssumption, BeforeValidator(_as_object)]

QuestionOfTask = Annotated[
    str | None, Field(description="ID of the question of the task. A task_id does not need it")
]

TaskId = Annotated[
    str | None,
    Field(
        description="The task_id from next_task, when the cells of your task are in the notebook with the question"
    ),
]

NotebookPath = Annotated[
    str | None,
    Field(
        description="Path of the notebook, which is created when it does not exist. "
        "Give it whenever you know it. Without it, the notebook that the person looks at is used"
    ),
]


async def answer_in_notebook(
    question: Annotated[
        str,
        Field(
            min_length=1,
            description="The question, in the words of the person. For a task, the name of the task",
        ),
    ],
    cells: Annotated[
        list[str | Cell],
        Field(
            min_length=1,
            description="The cells of the answer, in order: code as text, and Markdown cells as objects. "
            "The code runs in the kernel of the notebook, with its variables. "
            "Give your variables names that the notebook does not use yet. "
            "Show the answer before anything else, as one sentence with numbers from variables, "
            "in Python with display(Markdown(f'...')) from IPython.display. Show no second sentence. "
            "Then show charts, and tables with display(table). Do not print text or tables. "
            "Beside a chart or a table, the code shows at most one short line that says what it is. "
            "Put a longer explanation, such as the method, into a Markdown cell after the code. "
            "Leave the results and their numbers out of it, "
            "because its text stays the same when the person picks another option. "
            "Put code that depends on an assumption on its own line",
        ),
    ],
    assumes: Annotated[
        list[AnyAssumption],
        Field(
            description="Up to 3 choices that would change the answer, the most important first, "
            "each as an object with its text, and with evidence when the data can show that it is wrong. "
            "A limit of the data that the reader has to know belongs here too, without other_options. "
            "For a task, leave out what the question assumes for all tasks",
            max_length=3,
        ),
    ] = [],  # noqa: B006
    builds_on: Annotated[
        list[str],
        Field(
            description="IDs of the answers whose results this one uses. "
            "For another notebook, write other.ipynb#ID"
        ),
    ] = [],  # noqa: B006
    replaces: Annotated[
        str | None,
        Field(
            description="ID of an answer to replace, such as one whose code failed. "
            "Keep what the person chose in it"
        ),
        BeforeValidator(lambda given: None if given == "None" else given),
    ] = None,
    task: TaskId = None,
    question_id: QuestionOfTask = None,
    run_above: Annotated[
        bool | None,
        Field(
            description="Whether to run the code cells above the answer first. "
            "By default, they run only when the kernel has just started"
        ),
    ] = None,
    notebook: NotebookPath = None,
) -> dict[str, Any]:
    """Answer a question about data in a notebook that is open in JupyterLab.

    Writes the question, what the answer assumes, and cells whose code runs. Returns their output and errors.
    All text is Markdown. Write names from the code in backticks, such as `rna`, and other words as in a paper:
    RNA, and *TP53* for a gene. Make at most a few words of a sentence bold, never the whole sentence.
    In cells, MathJax shows the text between two $ as a formula, such as $x^2$, so write money as 5 USD.
    """
    if task is None and replaces and "/" in replaces:
        task = replaces
    task = _named_task(question_id, task, notebook)
    is_new = None if task else await _create(notebook)
    request = {
        "question": question,
        "cells": [cell if isinstance(cell, str) else cell.model_dump() for cell in cells],
        "assumes": [each.model_dump(exclude_none=True) for each in assumes],
        "builds_on": [await _full_link(link) for link in builds_on],
        "agent": _agent_name(),
        "asked": _asked(),
        "replaces": None if replaces == task else replaces,
        "task": task,
        "question_id": question_id or _question_of(task),
        "run_above": run_above,
        "notebook": await _server_path(notebook),
        "is_new": is_new,
    }
    tab, written = await _in_one_tab("groundwork:write", _without_none(request))
    return await _finished(tab, written["notebook"], written["answer_id"], written.get("message"))


async def read_answers(
    notebook: Annotated[
        str | None,
        Field(description="Path of the notebook. Without it, the notebook that the person looks at is used"),
    ] = None,
    wait_for: Annotated[
        str | None,
        Field(
            description="ID of an answer that is still running, to wait for its result, "
            "or the task_id of a task, to see its output and charts"
        ),
    ] = None,
    findings_of: Annotated[
        str | None,
        Field(
            description="ID of a question that was split, to compare its findings with the output of their code. "
            "Each call gives some of them"
        ),
    ] = None,
    after: Annotated[
        str | None,
        Field(
            description="The last task that you have read, to get the findings after it. Needs findings_of"
        ),
    ] = None,
) -> dict[str, Any]:
    """Read the answers in a notebook, with what the person changed since and what other agents found."""
    path = await _server_path(notebook)
    if findings_of is not None:
        return await _findings(findings_of, after, path)
    tab, answers = await _in_one_tab("groundwork:read", _without_none({"notebook": path}))
    if wait_for is None:
        return answers
    return await _finished(tab, answers["notebook"], wait_for)


async def split_question(
    question: Annotated[str, Field(min_length=1, description="The question that all tasks answer together")],
    instructions: Annotated[
        str,
        Field(
            min_length=1,
            description="What to do in one task, for an agent that knows nothing else: what to compare, "
            "when a person has to look at it, and what to show. {task} becomes the name of the task",
        ),
    ],
    tasks: Annotated[
        list[str],
        Field(
            min_length=2, description="The names of the tasks as a person writes them, such as Peru or RNA"
        ),
    ],
    where: Annotated[
        Literal["cells", "notebooks"],
        Field(
            description="cells: each task is a few cells of this notebook. Use it for short work, "
            "such as one chart and one check for each task, on data that the notebook has. "
            "The tasks share its Python kernel, and each has its own variables. "
            "notebooks: each task has its own notebook and kernel. Use it for longer analyses, "
            "for more than 40 tasks, for code that runs for minutes, and for languages other than Python",
        ),
    ],
    folder: Annotated[
        str,
        Field(
            min_length=1,
            description="A new name, such as country-checks: for the folder of the notebooks, "
            "or for the table with the findings when the tasks are cells",
        ),
    ],
    setup: Annotated[
        str | None,
        Field(
            description="The first code of each task, such as imports and the data of the task. "
            "It runs automatically before the cells of the agent and before the code that the agent tries. "
            "The variable task has the name of the task, as text. "
            "In languages other than Python and R, write {task} in place of the name. "
            f"{NO_SHELL} "
            "With cells, it has the variables of this notebook and runs in its folder. "
            "Set only variables with new names, because the person can run the cells of the tasks in it too. "
            "With notebooks, it runs in a new kernel in the new folder, so a file next to this notebook is ../file.csv"
        ),
    ] = None,
    assumes: Annotated[
        list[AnyTasksAssumption],
        Field(
            description="What all tasks assume, so that their findings can be compared, "
            "each as an object with its text. next_task gives this list to each agent"
        ),
    ] = [],  # noqa: B006
    builds_on: Annotated[
        list[str],
        Field(
            description="IDs of the answers whose results or variables the tasks use. "
            "For another notebook, write other.ipynb#ID"
        ),
    ] = [],  # noqa: B006
    replaces: Annotated[
        str | None,
        Field(
            description="ID of a question to replace: the one of the person that this answers, "
            "or one that you split before and have to correct, while no agent has taken a task"
        ),
    ] = None,
    notebook: NotebookPath = None,
) -> dict[str, Any]:
    """Split a question into tasks for several subagents, which work in parallel.

    The person sees all tasks in one place, and which findings need a look. Start one subagent for each task,
    or fewer subagents that each take several.
    """
    is_new = await _create(notebook)
    request = {
        "question": question,
        "instructions": instructions,
        "tasks": tasks,
        "where": where,
        "folder": folder,
        "setup": setup,
        "assumes": [each.model_dump(exclude_none=True) for each in assumes],
        "builds_on": [await _full_link(link) for link in builds_on],
        "replaces": replaces,
        "agent": _agent_name(),
        "notebook": await _server_path(notebook),
        "is_new": is_new,
    }
    tab, split = await _in_one_tab("groundwork:split", _without_none(request))
    # Without a folder, the tasks are cells of this notebook.
    place = f"{os.path.dirname(split['notebook'])}/{split.get('folder', folder)}"
    folder_path = os.path.normpath(place.lstrip("/"))
    ServerApp.instance().web_app.settings[TABS_KEY].add_split(tab, split["question_id"], folder_path)
    each = f"Tell each to call next_task('{split['question_id']}') and to do what it says. "
    first = split.get("first_tasks")
    message = (
        f"Start subagents for the first {first} tasks. {each}"
        "The person looks at these findings before the other tasks start. End your turn when they are done."
        if first
        else f"Start the subagents. {each}"
        f"When all are done, read_answers gives you the findings, and {split['findings']} has them for your code, "
        "with the columns task, needs_look (true or false), level, finding, assumed_differently and decision. "
        "If findings need a look, compare them and set their levels with rate_findings. "
        f"Then answer the question itself with answer_in_notebook(builds_on=['{split['question_id']}'])."
    )
    return {**split, "message": message}


QuestionId = Annotated[str, Field(min_length=1, description="ID of the question from split_question")]

Follows = Annotated[list[str], Field(description="Names of the tasks whose message you follow here")]
DisagreesWith = Annotated[
    list[str], Field(description="Names of the tasks whose rule does not fit your task")
]


async def next_task(
    question_id: QuestionId,
    task: Annotated[
        str | None,
        Field(
            description="Name of a task to take, such as one whose agent stopped. Without it, the next one"
        ),
    ] = None,
    notebook: Annotated[
        str | None, Field(description="Path of the notebook with the question, when it is not open")
    ] = None,
) -> dict[str, Any]:
    """Take one task of a question that was split, and get its instructions."""
    request = {
        "question_id": question_id,
        "task": task,
        "agent": _agent_name(),
        "notebook": await _server_path(notebook),
    }
    _, assignment = await _in_one_tab("groundwork:next-task", _without_none(request))
    if assignment is None:
        return {"message": "Other agents have taken all tasks. There is nothing more to do."}
    if "stuck" in assignment:
        return {"message": f"Other agents have taken all tasks. {_stuck_words(assignment['stuck'])}"}
    if assignment.get("halted"):
        return {"message": "The person stopped the work on this question. End your turn now."}
    if assignment.get("held"):
        return {
            "message": "The person looks at the first findings before the other tasks start. "
            "End your turn now. The person will ask you to go on."
        }
    if "task_id" in assignment:
        how = (
            f"Write your work with answer_in_notebook(task='{assignment['task_id']}'). "
            "The setup code runs before your cells. Your task has its own copy of the variables of the notebook, "
            "so other tasks can use the same names. Set only variables with names that the notebook does not use, "
            "because the person can run your cells in it too. "
            "Call it again with the same task to replace your answer. "
            "All tasks share the files, the working folder, the settings of libraries and objects such as models, "
            "so do not change them. "
            "They share NumPy's global random numbers too, so use np.random.default_rng(seed)."
        )
    else:
        how = (
            f"Write your work with answer_in_notebook(notebook='{assignment['notebook']}'). "
            "The setup code runs there before your cells."
        )
    if assignment.get("setup", "").startswith("task = "):
        how += f" The variable task has the name of your task. {NO_SHELL}"
    if assignment["assumes"]:
        how += " The assumptions hold for all tasks, so do not repeat them in your answer."
    if assignment.get("earlier_cells"):
        how += (
            " The person stopped an agent that worked on this task. "
            f"Read its cells for '{assignment['task']}' in {assignment['earlier_cells']}, and go on from them."
        )
    if "earlier_finding" in assignment:
        how += " This task is done again: put each check that your finding mentions into your cells, so that the person can see it."
    if assignment.pop("can_tell", False):
        how += (
            " When you find a fault that other tasks can have too, write to them with tell_others before you repair it, "
            "and read what they wrote."
        )
    own = assignment.pop("own_name", None)
    if own:
        how += f" Another agent had this task before, so name it '{own}' in tell_others too."
    named = f"'{own}'" if own else "..."
    finish = f"finish_task('{question_id}', task={named})"
    how += (
        f" Look at the output, and then call {finish} with what you found. "
        "If you cannot do the task, call it with stuck=true and the reason instead of ending your turn."
    )
    return {**assignment, "message": how}


async def finish_task(
    question_id: QuestionId,
    task: Annotated[str, Field(min_length=1, description="Name of the task or its task_id, from next_task")],
    finding: Annotated[
        str,
        Field(
            min_length=1,
            json_schema_extra=_limit(300),
            description="What you found, in one sentence with the numbers that show it, of at most 300 characters",
        ),
        _at_most(300),
    ],
    needs_look: Annotated[bool, Field(description="Whether a person has to look at this finding")],
    stuck: Annotated[
        bool, Field(description="Whether you cannot do the task. The finding is then the reason")
    ] = False,
    assumed_differently: Annotated[
        str | None,
        Field(
            description="What you assumed differently from what the question says for all tasks, and why. "
            "Leave it out when you assumed the same"
        ),
    ] = None,
    follows: Follows = [],  # noqa: B006
    disagrees_with: DisagreesWith = [],  # noqa: B006
    notebook: Annotated[
        str | None, Field(description="Path of the notebook with the question, when it is not open")
    ] = None,
) -> dict[str, Any]:
    """Give your finding for one task, after its cells have run and show it."""
    request = {
        "question_id": question_id,
        "task": task,
        "finding": finding,
        "needs_look": needs_look,
        "stuck": stuck or None,
        "assumed_differently": assumed_differently,
        "follows": follows,
        "disagrees_with": disagrees_with,
        "notebook": await _server_path(notebook),
    }
    _, progress = await _in_one_tab("groundwork:finish-task", _without_none(request))
    if stuck:
        message = "The person sees this in the notebook. End your turn now, and say why you are stuck."
        return {**progress, "message": message}
    stopped = progress.get("stopped", 0)
    left_stuck = progress.get("stuck", 0)
    if progress["messages"]:
        message = "Other agents wrote to you. If a message changes your finding, correct it and call finish_task again."
    elif progress["done"] and not progress["waiting"] and not progress["working"] and not left_stuck:
        message = (
            f"All {'other ' if stopped else ''}tasks are done. "
            "If the agents made different choices, show them to the person with show_differences. "
            f"{_rate_words(progress.get('unrated', 0))}"
            f"Then answer the question itself with answer_in_notebook(builds_on=['{question_id}'])"
            f"{', and say which tasks are missing' if stopped else ''}."
        )
    elif progress["waiting"]:
        waiting = "1 task waits" if progress["waiting"] == 1 else f"{progress['waiting']} tasks wait"
        message = f"{waiting} for an agent. Call next_task for another one if you were asked to do several."
    elif progress["working"]:
        message = "You are done. Other agents are still working on the last tasks."
    else:
        message = "You are done."
    if left_stuck:
        message = f"{message} {_stuck_words(left_stuck)}"
    if stopped:
        tasks = (
            "1 task, so do not wait for it" if stopped == 1 else f"{stopped} tasks, so do not wait for them"
        )
        message = f"The person stopped {tasks}. {message}"
    return {**progress, "message": message}


def _rate_words(count: int) -> str:
    if not count:
        return ""
    findings = "1 finding needs a look" if count == 1 else f"{count} findings need a look"
    return f"{findings}: compare all of them, and set their levels with rate_findings. "


def _stuck_words(count: int) -> str:
    """For an agent that would wait for the others, or call the question complete."""
    tasks = (
        "1 task is stuck, so do not wait for it"
        if count == 1
        else f"{count} tasks are stuck, so do not wait for them"
    )
    return f"{tasks} and do not call the question complete. The person has to help: read_answers has the reasons."


async def tell_others(
    question_id: QuestionId,
    task: Annotated[str, Field(min_length=1, description="Name of your task or its task_id, from next_task")],
    text: Annotated[
        str,
        Field(
            min_length=1,
            json_schema_extra=_limit(400),
            description="A rule that you use, a fault that other tasks can have too, or why someone is wrong, "
            "in at most 400 characters. Do not report your progress",
        ),
        _at_most(400),
    ],
    follows: Follows = [],  # noqa: B006
    disagrees_with: DisagreesWith = [],  # noqa: B006
    notebook: Annotated[
        str | None, Field(description="Path of the notebook with the question, when it is not open")
    ] = None,
) -> dict[str, Any]:
    """Write to the agents of the other tasks. Returns what they wrote since your last call."""
    request = {
        "question_id": question_id,
        "task": task,
        "text": text,
        "follows": follows,
        "disagrees_with": disagrees_with,
        "notebook": await _server_path(notebook),
    }
    _, reply = await _in_one_tab("groundwork:tell", _without_none(request))
    return reply


class TasksOption(BaseModel):
    text: str = Field(
        min_length=1, description="What these agents did, in a few words that a colleague understands"
    )
    tasks: list[str] = Field(min_length=1, description="The names of the tasks where they did it")


async def show_differences(
    question_id: QuestionId,
    choice: Annotated[
        str,
        Field(
            min_length=1,
            json_schema_extra=_limit(80),
            description="The choice that the agents made differently, in at most 80 characters, "
            "such as: how to scale the columns",
        ),
        _at_most(80),
    ],
    options: Annotated[
        list[TasksOption],
        Field(min_length=2, description="The options that the agents chose. Each task is in one of them"),
    ],
    notebook: Annotated[
        str | None, Field(description="Path of the notebook with the question, when it is not open")
    ] = None,
) -> dict[str, Any]:
    """Show the person where the agents of a question chose differently.

    The person can then ask for one option in all tasks. Read all findings first, with read_answers.
    Call it once for each choice. Another call with the same choice replaces its options.
    """
    request = {
        "question_id": question_id,
        "choice": choice,
        "options": [option.model_dump() for option in options],
        "notebook": await _server_path(notebook),
    }
    _, reply = await _in_one_tab("groundwork:show-differences", _without_none(request))
    return reply


async def rate_findings(
    question_id: QuestionId,
    critical: Annotated[
        list[str],
        Field(
            description="Tasks whose finding, if it is right, changes a result or a conclusion of this notebook. "
            "It can be none, and it can be all"
        ),
    ],
    look: Annotated[
        list[str],
        Field(
            description="Tasks whose finding changes a result only a little, "
            "or where you cannot tell whether it changes one"
        ),
    ],
    note: Annotated[
        list[str], Field(description="Tasks whose finding is good to know, and changes no result")
    ],
    why: Annotated[
        str,
        Field(
            min_length=1,
            json_schema_extra=_limit(300),
            description="One or two short sentences for the person, who sees them above the findings: "
            "what the critical findings change, with the numbers, and why the others do not, "
            "in at most 300 characters",
        ),
        _at_most(300),
    ],
    notebook: Annotated[
        str | None, Field(description="Path of the notebook with the question, when it is not open")
    ] = None,
) -> dict[str, Any]:
    """Set how much each finding that needs a look matters, after all tasks are done.

    Judge a finding by what it does to the results of this notebook. When the code can show that,
    compute the result without the task, or with its correction, in try_code. Each finding with
    needs_look=true gets one level. Another call replaces all levels.
    """
    request = {
        "question_id": question_id,
        "critical": critical,
        "look": look,
        "note": note,
        "why": why,
        "notebook": await _server_path(notebook),
    }
    _, reply = await _in_one_tab("groundwork:rate-findings", _without_none(request))
    return reply


async def dispute_answer(
    answer_id: Annotated[str, Field(min_length=1, description="ID of the answer or of the split question")],
    text: Annotated[
        str,
        Field(
            min_length=1,
            json_schema_extra=_limit(400),
            description="What is wrong, with the numbers that show it, and what has to change, in at most 400 characters",
        ),
        _at_most(400),
    ],
    notebook: Annotated[str | None, Field(description="Path of the notebook with the answer")] = None,
) -> dict[str, Any]:
    """Dispute an answer of someone else, instead of changing it. The person sees the dispute below the answer.

    Answers that build on a disputed answer are marked too, until the person resolves it.
    """
    request = {
        "answer_id": answer_id,
        "text": text,
        "agent": _agent_name(),
        "notebook": await _server_path(notebook),
    }
    _, reply = await _in_one_tab("groundwork:dispute", _without_none(request))
    return reply


async def try_code(
    code: Annotated[
        str | None, Field(description="Code for the kernel of the notebook, with its variables")
    ] = None,
    task: TaskId = None,
    question_id: QuestionOfTask = None,
    notebook: NotebookPath = None,
    wait_for: Annotated[
        str | None,
        Field(description="ID of code that is still running, to wait for its result. Leave out code then"),
    ] = None,
) -> dict[str, Any]:
    """Look at data without writing in the notebook. The variables that the code sets are deleted after it.

    In Python and R, it reads copies of the variables of the notebook, so you can add and replace columns and items.
    These are not copied, so do not change them: files, database connections, objects of classes such as models,
    what is inside a list or a dictionary, with pandas 2 the values in a table, as .loc and += do,
    and in R environments, R6 objects and tables of data.table. Other languages have no copies.
    It cannot use await outside of a function.
    In a new kernel, the code cells of the notebook run first. With task, it has the variables of the task too.
    Use answer_in_notebook for what the person should keep.
    """
    if (code is None) == (wait_for is None):
        raise ValueError("Give either code, or the ID of running code in wait_for.")
    task = _named_task(question_id, task, notebook)
    is_new = await _create(notebook) if code and not task else None
    request = {
        "code": code,
        "task": task,
        "question_id": question_id or _question_of(task),
        "wait_for": wait_for,
        "notebook": await _server_path(notebook),
        "is_new": is_new,
        "milliseconds": MAX_WAIT * 1000 - 5000,
    }
    _, reply = await _in_one_tab("groundwork:try", _without_none(request))
    if "running" in reply:
        running = reply["running"]
        return {"message": f"The code is still running. Call try_code with wait_for='{running}'."}
    return _with_images({"cells": [reply]})


async def suggest_change(
    cell_id: Annotated[
        str, Field(min_length=1, description="ID of the code cell, from the file of the notebook")
    ],
    code: Annotated[str, Field(min_length=1, description="The whole new code of the cell")],
    why: Annotated[
        str,
        Field(
            min_length=1,
            json_schema_extra=_limit(300),
            description="What the change does and why, in one sentence of at most 300 characters",
        ),
        _at_most(300),
    ],
    notebook: NotebookPath = None,
) -> dict[str, Any]:
    """Suggest other code for a cell of the person. They see the lines that differ, and accept or reject them.

    Use it instead of editing a cell that you did not write. For your own answer, use answer_in_notebook with replaces.
    """
    request = {
        "cell_id": cell_id,
        "code": code,
        "why": why,
        "agent": _agent_name(),
        "notebook": await _server_path(notebook),
    }
    _, reply = await _in_one_tab("groundwork:suggest", _without_none(request))
    return {
        **reply,
        "message": "The person decides. End your turn now. Later, read_answers shows whether they rejected the change.",
    }


async def _findings(question: str, after: str | None, notebook: str | None) -> dict[str, Any]:
    request = {"findings_of": question, "question_id": question, "after": after, "notebook": notebook}
    _, page = await _in_one_tab("groundwork:read", _without_none(request))
    left = page["left"]
    message = (
        f"{left} {'finding is' if left == 1 else 'findings are'} left. "
        f"Call read_answers with findings_of='{question}' and after='{page['after']}' for the next ones."
        if left
        else "No finding is left."
    )
    return {**page, "message": message}


async def _finished(tab: str, notebook: str, answer_id: str, note: str | None = None) -> dict[str, Any]:
    """Wait for the code of an answer. `note` goes after the other messages for the agent."""
    end = time.monotonic() + MAX_WAIT
    request = {"notebook": notebook, "answer_id": answer_id, "milliseconds": WAIT_STEP * 1000}
    while True:
        tab, result = await _wait_in(tab, request)
        if result["status"] != "running" or time.monotonic() >= end:
            break
    needs_cells_above = result.pop("needs_cells_above", False)
    message = result.pop("message", None)
    if result["status"] == "running":
        message = f"The code is still running. Call read_answers with notebook='{notebook}' and wait_for='{answer_id}'."
    elif result["status"] == "error":
        name = "task" if "/" in answer_id else "replaces"
        failed = f"The code failed. Correct it and call again with {name}='{answer_id}'."
        message = f"{message} {failed}" if message else failed
        if needs_cells_above:
            message += " The cells above did not run in this new kernel, because of run_above=false."
    elif result["status"] == "not run" and not message:
        name = "task" if "/" in answer_id else "replaces"
        message = (
            "The notebook has no output of this code, because the page was reloaded while it ran. "
            f"Call answer_in_notebook again with {name}='{answer_id}'."
        )
    if message or note:
        result["message"] = " ".join(each for each in (message, note) if each)
    return _with_images(result)


async def _wait_in(tab: str, request: dict[str, Any]) -> tuple[str, Any]:
    """Asks the page that wrote the answer, or the next one when the person has reloaded it."""
    tabs = ServerApp.instance().web_app.settings[TABS_KEY]
    if not tabs.has_left(tab):
        try:
            return tab, await _command(tab, "groundwork:wait", request, WAIT_STEP + ACK_TIMEOUT)
        except TabClosedError:
            tabs.forget(tab)
        except RuntimeError:
            if not tabs.has_left(tab):
                raise
    return await _in_one_tab("groundwork:wait", request)


def _with_images(result: dict[str, Any]) -> Any:
    images = [image for cell in result["cells"] for image in cell.pop("images", [])]
    images = [image for image in images if len(image) <= MAX_IMAGE_BYTES][:MAX_IMAGES]
    if not images:
        return result
    import json

    from fastmcp.tools.base import ToolResult
    from mcp.types import ImageContent, TextContent

    pictures = [ImageContent(type="image", data=image, mimeType="image/png") for image in images]
    return ToolResult(
        content=[TextContent(type="text", text=json.dumps(result, ensure_ascii=False)), *pictures],
        structured_content=result,
    )


async def _in_one_tab(command: str, args: dict[str, Any]) -> tuple[str, Any]:
    from fastmcp.server.dependencies import get_http_headers

    tabs = ServerApp.instance().web_app.settings[TABS_KEY]
    while True:
        for tab in _tabs_for(tabs, args.get("notebook"), args.get("question_id"), args.get("task")):
            try:
                return tab, await _command(tab, command, args)
            except TabClosedError:
                tabs.forget(tab)
        if tabs.is_open() or not tabs.can_return():
            break
        await asyncio.sleep(LOOK_STEP)
    if tabs.is_open():
        raise RuntimeError(
            "No notebook is open in JupyterLab. Ask the person to open one, or name one in notebook."
        )
    notes = ServerApp.instance().web_app.settings[NOTES_KEY]
    what_next = (
        "End your turn now. The person sees this below the question, and can ask again."
        if notes.note_closed_page(get_http_headers())
        else "Ask the person to open it."
    )
    raise RuntimeError(
        f"JupyterLab is not open in a browser, so this tool cannot reach the notebook. {what_next}"
    )


def _tabs_for(tabs: OpenTabs, notebook: str | None, question: str | None, task: str | None) -> list[str]:
    """The tabs to try, the best one first."""
    from jupyterlab_commands_toolkit.tools import target_client_id

    ranked = tabs.ranked(notebook, question)
    # The tab from which the person sent the message to Jupyter AI. A reload changes its ID.
    chosen = target_client_id.get()
    if chosen is not None and (tabs.knows(chosen) or not (ranked or tabs.has_left(chosen))):
        ranked = [chosen, *(tab for tab in ranked if tab != chosen)]
    # Only the page with the click on "Stop" refuses the work. It does not know the number of an agent.
    task = re.sub(r"~\d+$", "", _task_id(question, task)) if task else None
    ranked.sort(key=lambda tab: not tabs.stopped_work_on(tab, notebook, question, task))
    return ranked


class TabClosedError(RuntimeError):
    """The browser tab did not receive the command, so another tab can take it."""


async def _command(tab: str, command: str, args: dict[str, Any], timeout: float = REPLY_TIMEOUT) -> Any:
    from jupyterlab_commands_toolkit.tools import emit_and_wait_for_result, target_client_id

    token = target_client_id.set(tab)
    try:
        reply = await emit_and_wait_for_result(
            {"name": command, "args": args}, timeout=timeout, ack_timeout=ACK_TIMEOUT
        )
    finally:
        target_client_id.reset(token)
    if reply.get("success"):
        return reply["result"]
    if reply.get("error_code") in ("web_client_not_found", "no_web_client"):
        raise TabClosedError(reply["error"])
    raise RuntimeError(reply.get("error") or "JupyterLab did not run the command.")


async def _create(notebook: str | None) -> bool | None:
    if notebook is None:
        return None
    if not notebook.endswith(".ipynb"):
        raise ValueError(f"{notebook} is not a notebook. Name a file that ends in .ipynb.")
    contents = ServerApp.instance().contents_manager
    path = _inside_root(notebook)
    if path is None or await ensure_async(contents.file_exists(path)):
        return None
    folder = Path(path).parent.as_posix()
    if folder != "." and not await ensure_async(contents.dir_exists(folder)):
        raise ValueError(
            f"The folder {folder} does not exist. Create it, or name a notebook in a folder that exists."
        )
    await ensure_async(contents.new({"type": "notebook"}, path))
    return True


def _inside_root(notebook: str) -> str | None:
    """The path from the root of the server, as JupyterLab names it. None outside of the root."""
    root = Path(ServerApp.instance().root_dir).expanduser()
    path = os.path.normpath(root / notebook)
    # An agent in a terminal uses the absolute path, which can go through a symbolic link.
    for base in (os.path.normpath(root), os.path.realpath(root)):
        if path.startswith(base + os.sep):
            return Path(path).relative_to(base).as_posix()
    return None


async def _server_path(notebook: str | None) -> str | None:
    if notebook is None:
        return None
    server = ServerApp.instance()
    path = _inside_root(notebook)
    if path is None or not await ensure_async(server.contents_manager.file_exists(path)):
        raise ValueError(
            f"There is no notebook {notebook} in the folder of the Jupyter server, {server.root_dir}."
        )
    return path


async def _full_link(link: str) -> str:
    """The link to an answer, with the path of its notebook from the root of the server."""
    named = re.fullmatch(r"(.+\.ipynb)#(.+)", link)
    return f"{await _server_path(named[1])}#{named[2]}" if named else link.removeprefix("#")


def _task_id(question_id: str | None, task: str | None) -> str | None:
    """The task_id, also from the ID of the question and the name of the task that finish_task takes."""
    if question_id is None:
        return task
    if task is None:
        raise ValueError("Give the name of your task or its task_id in task too.")
    return task if task.startswith(f"{question_id}/") else f"{question_id}/{task}"


def _named_task(question_id: str | None, task: str | None, notebook: str | None) -> str | None:
    """The page knows whether a notebook belongs to a task, so the task can be left out beside a notebook."""
    return None if task is None and notebook is not None else _task_id(question_id, task)


def _question_of(task: str | None) -> str | None:
    """The ID of the question of a task, or None for a name. The name of the task can have a slash too."""
    question, slash, name = (task or "").partition("/")
    return question if question and slash and name else None


def _agent_name() -> str | None:
    """The name that the agent gave when it connected, such as claude-code."""
    from fastmcp.server.dependencies import get_context

    try:
        params = get_context().session.client_params
    except (RuntimeError, AttributeError):
        return None
    info = getattr(params, "client_info", None) or getattr(params, "clientInfo", None)
    return info.name if info else None


def _asked() -> str:
    """Where the person asked. Jupyter AI names the tab for a message of its chat."""
    from jupyterlab_commands_toolkit.tools import target_client_id

    return "outside JupyterLab" if target_client_id.get() is None else "in the chat"


def _without_none(args: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in args.items() if value is not None}


__all__ = [
    "TOOLS",
    "answer_in_notebook",
    "dispute_answer",
    "finish_task",
    "next_task",
    "rate_findings",
    "read_answers",
    "show_differences",
    "split_question",
    "suggest_change",
    "tell_others",
    "try_code",
]
