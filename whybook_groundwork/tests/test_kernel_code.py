import re
import threading

import pytest
from IPython.core.interactiveshell import InteractiveShell

from whybook_groundwork import kernel_code


@pytest.fixture
def ip():
    InteractiveShell.clear_instance()
    shell = InteractiveShell.instance()
    kernel_code.install(shell, "1")
    yield shell
    shell.groundwork_tasks.close()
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


def test_two_tasks_use_the_same_name_at_the_same_time(tasks, capsys):
    barrier = threading.Barrier(2)
    tasks._variables["q/Chile"].names["wait"] = barrier.wait
    tasks._variables["q/Peru"].names["wait"] = barrier.wait
    code = "total = 0\nfor _ in range(200):\n    wait(5)\n    total += {step}\nassert total == {all}, total\ntotal"
    at_the_same_time(
        lambda: tasks.run("q/Chile", code.format(step=1, all=200)),
        lambda: tasks.run("q/Peru", code.format(step=10, all=2000)),
    )
    assert sorted(capsys.readouterr().out.split()) == ["200", "2000"]


@pytest.mark.parametrize(
    "change",
    [
        "table['x'] = 1",
        "table.loc[0, 'gdp'] = 0",
        "tables['gdp'].loc[0, 'gdp'] = 0",
        "table.drop(columns='gdp', inplace=True)",
        "clean()",
    ],
)
def test_a_change_in_place_does_not_reach_a_table_of_the_notebook(ip, change):
    pandas = pytest.importorskip("pandas")
    table = pandas.DataFrame({"gdp": [1.0, 2.0]})
    ip.user_ns.update(table=table, tables={"gdp": table})
    ip.run_cell("def clean():\n    table['gdp'] = 0")
    ip.groundwork_tasks.prepare("q/Chile")
    assert ip.groundwork_tasks.run("q/Chile", change)
    assert table.to_dict("list") == {"gdp": [1.0, 2.0]}


def test_a_large_array_of_the_notebook_cannot_be_changed(monkeypatch):
    numpy = pytest.importorskip("numpy")
    monkeypatch.setattr(kernel_code, "MAX_COPIED_BYTES", 8)
    with pytest.raises(ValueError, match="read-only"):
        kernel_code.Copies().of(numpy.zeros(9))[0] = 1


@pytest.mark.parametrize(
    "change", ["table.loc[0, 'gdp'] = 0", "table.loc[0, 'on'] = table.on[1]", "table.index.name = 'place'"]
)
def test_a_large_table_does_not_change_when_pandas_does_not_copy_on_write(ip, monkeypatch, change):
    pandas = pytest.importorskip("pandas")
    monkeypatch.setattr(kernel_code, "MAX_COPIED_BYTES", 8)
    monkeypatch.setattr(kernel_code, "_copies_on_write", lambda _: False)
    days = pandas.to_datetime(["2020-01-01", "2021-01-01"])
    table = pandas.DataFrame({"gdp": [1.0, 2.0], "on": days})
    before = table.copy()
    ip.user_ns["table"] = table
    ip.groundwork_tasks.run_isolated_in_notebook(change)
    pandas.testing.assert_frame_equal(table, before)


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


def test_a_command_that_sets_variables_of_the_notebook_is_refused(ip, tasks, capsys):
    tasks.run("q/Chile", "%%time\nrate = 5")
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


def test_a_check_uses_the_variables_of_the_isolated_code_before_it(tasks, capsys):
    tasks.run_isolated("q/Chile", "low = 0.2", has_check=True)
    tasks.check("q/Chile", "low >= 1")
    assert capsys.readouterr().out == "False\n"


def test_isolated_code_sets_no_variables_of_the_notebook(ip):
    ip.user_ns["rate"] = 4
    ip.groundwork_tasks.run_isolated_in_notebook("rate = 5\nextra = 1")
    assert (ip.user_ns["rate"], "extra" in ip.user_ns) == (4, False)


def test_a_check_in_the_notebook_uses_the_variables_of_the_isolated_code_before_it(ip, capsys):
    ip.groundwork_tasks.run_isolated_in_notebook("low = 0.2", has_check=True)
    ip.groundwork_tasks.check_in_notebook("low >= 1")
    assert capsys.readouterr().out == "False\n"


def test_a_variable_that_other_code_sets_during_isolated_code_stays(ip):
    ip.user_ns["other_code"] = lambda: ip.user_ns.update(speed=1)
    ip.groundwork_tasks.run_isolated_in_notebook("other_code()\nspeed = 2")
    assert ip.user_ns["speed"] == 1


NESTED = """
from collections import namedtuple
from types import SimpleNamespace

class Clinic:
    def __init__(self):
        self.waits = [1]

    def clean(self):
        self.waits.clear()

waits = [1]
pairs = [[1], [2]]
both = (waits, pairs)
named = namedtuple("Named", "waits")(waits)
clinic = Clinic()
clinics = {"north": {"first": clinic}}
place = SimpleNamespace(waits=waits)
itself = [waits]
itself.append(itself)

def clean():
    clean_all()

def clean_all():
    [each.clear() for each in (waits,)]
"""


@pytest.mark.parametrize(
    "change",
    [
        "pairs[0].append(2)",
        "both[0].append(2)",
        "named.waits.append(2)",
        "clinic.waits.append(2)",
        "clinic.clean()",
        "clinics['north']['first'].waits.append(2)",
        "place.waits.append(2)",
        "itself[1][0].append(2)",
        "clean()",
        "globals()['waits'].append(2)",
        "%time waits.append(2)",
    ],
)
def test_isolated_code_does_not_change_the_objects_of_the_notebook(ip, capsys, change):
    ip.run_cell(NESTED)
    held = "waits, pairs, both, clinic.waits, place.waits"
    before = repr(ip.ev(held))
    ip.groundwork_tasks.run_isolated_in_notebook(f"{change}\nprint('ran')")
    assert (repr(ip.ev(held)), "ran" in capsys.readouterr().out) == (before, True)


def test_two_names_of_one_list_stay_one_list_in_isolated_code(ip, capsys):
    ip.run_cell("waits = [1]\nsame = waits")
    ip.groundwork_tasks.run_isolated_in_notebook("waits.append(2)\nsame")
    assert capsys.readouterr().out == "[1, 2]\n"


def test_an_object_with_a_del_method_is_not_copied(ip):
    ip.run_cell(
        "closed = []\nclass File:\n    def __del__(self, closed=closed):\n        closed.append(1)\nfile = File()"
    )
    ip.groundwork_tasks.run_isolated_in_notebook("file")
    assert ip.user_ns["closed"] == []


def test_the_code_before_runs_once(tasks, capsys):
    tasks.prepare("q/Iran", before=["print('setup')"])
    tasks.prepare("q/Iran", before=["print('setup')"])
    assert capsys.readouterr().out == "setup\n"


def test_the_code_before_runs_again_after_it_failed(tasks, capsys):
    tasks.prepare("q/Iran", before=["1 / 0"])
    tasks.prepare("q/Iran", before=["print('setup')"])
    assert capsys.readouterr().out.endswith("\nsetup\n")


def test_the_code_after_a_failed_setup_has_the_variables_from_before_the_error(tasks, capsys):
    tasks.prepare("q/Iran", before=["country = 'Iran'\ngdp"])
    capsys.readouterr()
    tasks.run("q/Iran", "country")
    assert capsys.readouterr().out == "'Iran'\n"


def test_a_cell_that_the_person_runs_belongs_to_its_task(ip, tasks):
    ip.user_ns["rate"] = 4
    tasks.use_for_next_cell("q/Chile", "rate = 5")
    ip.run_cell("rate = 5")
    assert ip.user_ns["rate"] == 4
    assert tasks._variables["q/Chile"].names["rate"] == 5


def test_code_in_a_subshell_uses_the_notebook_while_the_person_runs_a_cell_of_a_task(ip, tasks):
    def set_in_a_subshell():
        at_the_same_time(lambda: ip.user_ns.update(speed=1))

    tasks._variables["q/Chile"].names["other_code"] = set_in_a_subshell
    tasks.use_for_next_cell("q/Chile", "other_code()")
    ip.run_cell("other_code()")
    assert ip.user_ns["speed"] == 1


def test_the_next_cell_of_the_person_uses_the_notebook_again(ip, tasks):
    tasks.use_for_next_cell("q/Chile", "rate = 5")
    ip.run_cell("rate = 5")
    ip.run_cell("rate = 6")
    assert ip.user_ns["rate"] == 6


def test_a_cell_of_the_person_does_not_wait_for_the_agent_of_its_task(ip, tasks):
    started, end = threading.Event(), threading.Event()
    tasks._variables["q/Chile"].names.update(started=started, end=end)
    code = "rate = 5\nstarted.set()\nend.wait(20)\nassert rate == 5"
    done = []
    thread = threading.Thread(target=lambda: done.append(tasks.run("q/Chile", code)))
    thread.start()
    started.wait(5)
    tasks.use_for_next_cell("q/Chile", "rate = 6")
    ip.run_cell("rate = 6")
    end.set()
    thread.join(10)
    assert done == [True]


def test_the_notebook_is_restored_after_a_cell_of_the_person_fails(ip, tasks):
    tasks.use_for_next_cell("q/Chile", "rate.x")
    ip.run_cell("rate.x")
    ip.run_cell("rate = 6")
    assert ip.user_ns["rate"] == 6


def test_a_stop_interrupts_the_code_of_a_task(tasks, capsys):
    started = threading.Event()
    tasks._variables["q/Chile"].names["started"] = started
    thread = threading.Thread(target=tasks.run, args=("q/Chile", "started.set()\nwhile True:\n    pass"))
    thread.start()
    started.wait(5)
    tasks.stop("q/Chile")
    thread.join(10)
    assert not thread.is_alive()
    assert "KeyboardInterrupt" in capsys.readouterr().out


def test_a_stop_of_one_task_leaves_the_others(tasks, capsys):
    started, end = threading.Event(), threading.Event()
    tasks._variables["q/Peru"].names.update(started=started, end=end)
    thread = threading.Thread(target=tasks.run, args=("q/Peru", "started.set()\nend.wait(5)"))
    thread.start()
    started.wait(5)
    tasks.stop("q/Chile")
    end.set()
    thread.join(10)
    assert capsys.readouterr().out == "True\n"


def test_two_tasks_that_draw_at_the_same_time_have_their_own_figures(tasks, pyplot, monkeypatch):
    drawn = []

    def show(close):
        manager = pyplot._pylab_helpers.Gcf.get_all_fig_managers()
        drawn.append([each.canvas.figure.axes[0].get_title() for each in manager])
        pyplot.close("all")

    from matplotlib_inline import backend_inline

    monkeypatch.setattr(
        backend_inline, "show", kernel_code.SeparateShow(show_with_flags(show), tasks._thread_state)
    )
    code = "import matplotlib.pyplot as plt\nplt.plot([1])\nplt.title('{}')"
    at_the_same_time(
        lambda: tasks.run("q/Chile", code.format("Chile")),
        lambda: tasks.run("q/Peru", code.format("Peru")),
    )
    assert sorted(drawn) == [["Chile"], ["Peru"]]


def show_with_flags(show):
    def flagged(close=None, block=None):
        show(close)

    flagged._draw_called, flagged._to_draw = False, []
    return flagged


def test_a_task_does_not_close_the_figure_of_the_notebook(tasks, pyplot):
    figure = pyplot.figure()
    at_the_same_time(
        lambda: tasks.run("q/Chile", "import matplotlib.pyplot as plt\nplt.plot([1])\nplt.close('all')")
    )
    assert pyplot.gcf() is figure


@pytest.mark.parametrize(
    "change", ["plt.rcParams['font.size'] = 31", "plt.style.use('ggplot')", "plt.rcdefaults()"]
)
def test_the_notebook_keeps_its_settings_of_matplotlib_while_a_task_changes_them(tasks, pyplot, change):
    started, end = threading.Event(), threading.Event()
    tasks._variables["q/Chile"].names.update(started=started, end=end)
    before = dict(pyplot.rcParams)
    code = f"import matplotlib.pyplot as plt\n{change}\nstarted.set()\nend.wait(5)"
    thread = threading.Thread(target=tasks.run, args=("q/Chile", code))
    thread.start()
    started.wait(5)
    during = dict(pyplot.rcParams)
    end.set()
    thread.join(10)
    assert (during, dict(pyplot.rcParams)) == (before, before)


def test_a_task_draws_with_the_settings_that_it_changed(tasks, pyplot, capsys):
    code = "import matplotlib.pyplot as plt\nplt.rcParams['font.size'] = 31\nplt.rcParams['font.size']"
    tasks.run("q/Chile", code)
    assert capsys.readouterr().out == "31.0\n"


def test_the_next_cell_of_a_task_draws_with_the_settings_of_the_first(tasks, pyplot, capsys):
    tasks.run("q/Chile", "import matplotlib.pyplot as plt\nplt.rcParams['font.size'] = 31")
    tasks.run("q/Chile", "plt.rcParams['font.size']")
    assert capsys.readouterr().out == "31.0\n"


def test_a_cell_that_the_person_runs_draws_with_the_settings_of_its_task(ip, tasks, pyplot, capsys):
    before = pyplot.rcParams["font.size"]
    tasks.run("q/Chile", "import matplotlib.pyplot as plt\nplt.rcParams['font.size'] = 31")
    code = "print(plt.rcParams['font.size'])"
    tasks.use_for_next_cell("q/Chile", code)
    ip.run_cell(code)
    assert capsys.readouterr().out == "31.0\n"
    assert pyplot.rcParams["font.size"] == before


def test_the_code_before_a_chart_does_not_wait_for_another_chart(tasks, capsys):
    with tasks._drawing:
        thread = threading.Thread(
            target=tasks.run, args=("q/Chile", "print('ready')\nimport matplotlib.pyplot as plt")
        )
        thread.start()
        thread.join(1)
        assert thread.is_alive()
        assert capsys.readouterr().out == "ready\n"
    thread.join(10)


def test_another_version_of_the_code_replaces_the_first(ip):
    first = ip.groundwork_tasks
    kernel_code.install(ip, "2")
    assert ip.groundwork_tasks is not first
