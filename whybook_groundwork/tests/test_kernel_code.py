import collections
import copy
import functools
import re
import sys
import threading
import types

import pytest
from IPython.core.interactiveshell import InteractiveShell

from whybook_groundwork import kernel_code


@pytest.fixture
def ip():
    InteractiveShell.clear_instance()
    shell = InteractiveShell.instance()
    kernel_code.install(shell, "1")
    yield shell
    InteractiveShell.clear_instance()


@pytest.fixture
def tasks(ip):
    ip.groundwork_tasks.prepare("q/Chile")
    ip.groundwork_tasks.prepare("q/Peru")
    return ip.groundwork_tasks


@pytest.fixture
def pyplot(ip):
    matplotlib = pytest.importorskip("matplotlib")
    matplotlib.use("module://matplotlib_inline.backend_inline")
    pyplot = pytest.importorskip("matplotlib.pyplot")
    yield pyplot
    pyplot.close("all")


def at_the_same_time(*functions):
    threads = [threading.Thread(target=function) for function in functions]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    assert not any(thread.is_alive() for thread in threads)


def test_the_last_value_of_a_task_is_shown(tasks, capsys):
    tasks.run("q/Chile", "a = 2\na + 1")
    assert capsys.readouterr().out == "3\n"


def test_a_value_before_a_semicolon_is_not_shown(tasks, capsys):
    tasks.run("q/Chile", "a = 2\na + 1;")
    assert capsys.readouterr().out == ""


def test_a_task_reads_the_variables_of_the_notebook(ip, capsys):
    ip.user_ns["rate"] = 4
    ip.groundwork_tasks.prepare("q/Chile")
    ip.groundwork_tasks.run("q/Chile", "rate * 2")
    assert capsys.readouterr().out == "8\n"


def test_a_task_does_not_set_a_variable_of_the_notebook(ip, tasks):
    ip.user_ns["rate"] = 4
    tasks.run("q/Chile", "rate = 5")
    assert ip.user_ns["rate"] == 4


def test_a_function_of_the_notebook_reads_the_variables_of_the_task(ip, capsys):
    ip.run_cell("rate = 4\ndef double(times=2, *, plus=0):\n    return rate * times + plus")
    ip.groundwork_tasks.prepare("q/Chile")
    ip.groundwork_tasks.run("q/Chile", "rate = 5\ndouble(plus=1)")
    assert capsys.readouterr().out == "11\n"
    assert ip.user_ns["double"]() == 8


def test_two_tasks_use_the_same_name_at_the_same_time(tasks):
    barrier = threading.Barrier(2)
    tasks._variables["q/Chile"]["wait"] = barrier.wait
    tasks._variables["q/Peru"]["wait"] = barrier.wait
    code = "total = 0\nfor _ in range(200):\n    wait(5)\n    total += {step}\nassert total == {all}, total"
    done = []
    at_the_same_time(
        lambda: done.append(tasks.run("q/Chile", code.format(step=1, all=200))),
        lambda: done.append(tasks.run("q/Peru", code.format(step=10, all=2000))),
    )
    assert done == [True, True]


@pytest.mark.parametrize(
    "change",
    [
        "table['x'] = 1",
        "table['gdp'] = 0",
        "table.drop(columns='gdp', inplace=True)",
        "clean()",
    ],
)
def test_a_change_in_place_does_not_reach_a_table_of_the_notebook(ip, change):
    pandas = pytest.importorskip("pandas")
    table = pandas.DataFrame({"gdp": [1.0, 2.0]})
    ip.user_ns["table"] = table
    ip.run_cell("def clean():\n    table['gdp'] = 0")
    ip.groundwork_tasks.prepare("q/Chile")
    assert ip.groundwork_tasks.run("q/Chile", change)
    assert table.to_dict("list") == {"gdp": [1.0, 2.0]}


@pytest.mark.parametrize("kind", kernel_code.CONTAINERS)
def test_a_change_in_place_does_not_reach_a_container_of_the_notebook(ip, kind):
    value = collections.defaultdict(int, {1: 1}) if kind is collections.defaultdict else kind({1: 1})
    before = copy.copy(value)
    ip.user_ns["value"] = value
    ip.groundwork_tasks.prepare("q/Chile")
    assert ip.groundwork_tasks.run("q/Chile", "value.clear()")
    assert value == before


def test_a_task_cannot_change_an_array_of_the_notebook(ip, capsys):
    numpy = pytest.importorskip("numpy")
    ip.user_ns["waits"] = numpy.zeros(3)
    ip.groundwork_tasks.prepare("q/Chile")
    ip.groundwork_tasks.run("q/Chile", "waits[0] = 1")
    assert "read-only" in capsys.readouterr().out
    assert ip.user_ns["waits"][0] == 0


def test_a_task_starts_while_another_task_imports_a_library(ip, monkeypatch):
    monkeypatch.setitem(sys.modules, "pandas", types.ModuleType("pandas"))
    ip.groundwork_tasks.prepare("q/Chile")
    assert ip.groundwork_tasks.run("q/Chile", "a = 1")


def test_an_error_names_the_task_and_its_line(tasks, capsys):
    assert tasks.run("q/Chile", "a = 1\na.b") is False
    out = re.sub(r"\x1b\[[0-9;]*m", "", capsys.readouterr().out)
    assert "AttributeError" in out
    assert "Cell In[Chile], line 2" in out
    assert "kernel_code" not in out


def test_an_error_in_the_syntax_is_shown(tasks, capsys):
    tasks.run("q/Chile", "a = (")
    assert "SyntaxError" in capsys.readouterr().out


def test_an_error_leaves_the_variables_from_before_it(tasks, capsys):
    tasks.run("q/Chile", "a = 1\na.b")
    tasks.run("q/Chile", "a")
    assert capsys.readouterr().out.endswith("\n1\n")


@pytest.mark.parametrize("code", ["%%time\nrate = 5", "if True:\n    %time rate = 5"])
def test_a_command_that_sets_variables_of_the_notebook_is_refused(ip, tasks, capsys, code):
    tasks.run("q/Chile", code)
    assert "cannot use %time" in capsys.readouterr().out
    assert "rate" not in ip.user_ns


def test_isolated_code_keeps_no_changes(tasks, capsys):
    tasks.run("q/Chile", "waits = [1, 2]")
    tasks.run_isolated("q/Chile", "waits.append(3)\nextra = 1\nlen(waits)")
    tasks.run("q/Chile", "len(waits), 'extra' in globals()")
    assert capsys.readouterr().out == "3\n(2, False)\n"


def test_isolated_code_changes_what_a_function_of_the_task_reads(tasks, capsys):
    tasks.run("q/Chile", "rate = 4\ndef double():\n    return rate * 2")
    tasks.run_isolated("q/Chile", "rate = 5\ndouble()")
    tasks.run("q/Chile", "double()")
    assert capsys.readouterr().out == "10\n8\n"


def test_isolated_code_does_not_change_a_table_of_the_task(tasks, capsys):
    pytest.importorskip("pandas")
    tasks.run("q/Chile", "import pandas as pd\ntable = pd.DataFrame({'gdp': [1]})")
    tasks.run_isolated("q/Chile", "table['x'] = 1")
    tasks.run("q/Chile", "list(table)")
    assert capsys.readouterr().out == "['gdp']\n"


def test_isolated_code_sets_no_variables_of_the_notebook(ip):
    ip.user_ns["rate"] = 4
    ip.groundwork_tasks.run_isolated("", "rate = 5\nextra = 1")
    assert (ip.user_ns["rate"], "extra" in ip.user_ns) == (4, False)


def test_a_variable_that_other_code_sets_during_isolated_code_stays(ip):
    ip.user_ns["other_code"] = lambda: ip.user_ns.update(speed=1)
    ip.groundwork_tasks.run_isolated("", "other_code()\nspeed = 2")
    assert ip.user_ns["speed"] == 1


def test_two_names_of_one_list_stay_one_list_in_isolated_code(ip, capsys):
    ip.run_cell("waits = [1]\nsame = waits")
    ip.groundwork_tasks.run_isolated("", "waits.append(2)\nsame")
    assert capsys.readouterr().out == "[1, 2]\n"


def test_the_code_before_runs_once(tasks, capsys):
    tasks.prepare("q/Iran", before=["print('setup')"])
    tasks.prepare("q/Iran", before=["print('setup')"])
    assert capsys.readouterr().out == "setup\n"


def test_the_code_before_runs_again_after_it_failed(tasks, capsys):
    tasks.prepare("q/Iran", before=["1 / 0"])
    tasks.prepare("q/Iran", before=["print('setup')"])
    assert capsys.readouterr().out.endswith("\nsetup\n")


def test_a_stop_interrupts_the_code_of_a_task(tasks, capsys):
    started = threading.Event()
    tasks._variables["q/Chile"]["started"] = started
    thread = threading.Thread(target=tasks.run, args=("q/Chile", "started.set()\nwhile True:\n    pass"))
    thread.start()
    started.wait(5)
    tasks.stop("q/Chile")
    thread.join(10)
    assert not thread.is_alive()
    assert "KeyboardInterrupt" in capsys.readouterr().out


def test_a_stop_of_one_task_leaves_the_others(tasks, capsys):
    started, end = threading.Event(), threading.Event()
    tasks._variables["q/Peru"].update(started=started, end=end)
    thread = threading.Thread(target=tasks.run, args=("q/Peru", "started.set()\nend.wait(5)"))
    thread.start()
    started.wait(5)
    tasks.stop("q/Chile")
    end.set()
    thread.join(10)
    assert capsys.readouterr().out == "True\n"


def test_two_tasks_that_draw_at_the_same_time_have_their_own_figures(tasks, pyplot, capsys):
    barrier = threading.Barrier(2)
    tasks._variables["q/Chile"]["wait"] = barrier.wait
    tasks._variables["q/Peru"]["wait"] = barrier.wait
    code = "import matplotlib.pyplot as plt\nplt.figure(figsize=({}, 3))\nwait(20)\nplt.plot([1]);"
    at_the_same_time(
        lambda: tasks.run("q/Chile", code.format(4)),
        lambda: tasks.run("q/Peru", code.format(5)),
    )
    shown = re.findall(r"size (\d+)x300 with (\d) Axes", capsys.readouterr().out)
    assert sorted(shown) == [("400", "1"), ("500", "1")]


def test_a_chart_is_shown_when_the_code_after_it_fails(tasks, pyplot, capsys):
    code = "import matplotlib.pyplot as plt\nplt.figure(figsize=(4, 3))\n1 / 0"
    at_the_same_time(lambda: tasks.run("q/Chile", code))
    assert "Figure size 400x300" in capsys.readouterr().out


def test_a_task_that_only_saves_a_chart_gets_no_warning(tasks, pyplot, monkeypatch, recwarn):
    # matplotlib gives this warning only on a computer with a display.
    monkeypatch.setenv("DISPLAY", ":0")
    code = "import matplotlib.pyplot as plt\nplt.switch_backend('agg')\nplt.figure();"
    at_the_same_time(lambda: tasks.run("q/Chile", code))
    assert not [each for each in recwarn if "non-interactive" in str(each.message)]


FORMULAS = """
import matplotlib.pyplot as plt
figure = plt.figure()
for number in range(20):
    figure.text(0, 0, "$x_{%d}^{%s}$" % (number, task))
figure.get_tightbbox()
"""


def test_tasks_draw_formulas_at_the_same_time(ip, pyplot):
    done = []

    def draw(name):
        ip.groundwork_tasks.prepare(name, before=[f"task = '{name}'"])
        done.append(ip.groundwork_tasks.run(name, FORMULAS))

    at_the_same_time(*(functools.partial(draw, name) for name in "abcd"))
    assert done == [True] * 4


def test_a_task_does_not_close_the_figure_of_the_notebook(tasks, pyplot):
    figure = pyplot.figure()
    at_the_same_time(
        lambda: tasks.run("q/Chile", "import matplotlib.pyplot as plt\nplt.plot([1])\nplt.close('all')")
    )
    assert pyplot.gcf() is figure


@pytest.mark.parametrize(("silent", "calls"), [(True, 0), (False, 1)])
def test_only_the_requests_of_a_task_skip_the_callbacks_of_the_notebook(ip, silent, calls):
    ip.get_parent = lambda: {"content": {"silent": silent}}
    called = []
    ip.events.register("post_execute", lambda: called.append(1))
    at_the_same_time(lambda: ip.events.trigger("post_execute"))
    assert len(called) == calls


def test_another_version_of_the_code_replaces_the_first(ip):
    first = ip.groundwork_tasks
    kernel_code.install(ip, "2")
    assert ip.groundwork_tasks is not first
