"""The code that the extension runs in a Python kernel.

It can import only IPython and the standard library, because the kernel does not need this package.
"""

import ast
import collections
import copy
import ctypes
import functools
import re
import sys
import threading
import types

from IPython.display import display

CONTAINERS = (
    list,
    dict,
    set,
    bytearray,
    collections.deque,
    collections.Counter,
    collections.OrderedDict,
    collections.defaultdict,
)

MAGIC = re.compile(r"get_ipython\(\)\.run_(?:cell|line)_magic\('(\w+)'")

# Magic commands that neither read nor set variables.
ALLOWED_MAGICS = {"matplotlib", "config", "load_ext", "pip", "conda"}


def is_from(library, names, value):
    """Whether a value has a class of a library, which another thread can be importing now."""
    classes = (getattr(sys.modules.get(library), name, None) for name in names)
    return isinstance(value, tuple(filter(None, classes)))


def copy_of(value):
    """A copy of a table or a container, without copies of what is in it."""
    if is_from("pandas", ["DataFrame", "Series"], value):
        return value.copy(deep=False)
    if is_from("numpy", ["ndarray"], value):
        # A copy for each task could fill the memory.
        view = value.view()
        view.flags.writeable = False
        return view
    if type(value) in CONTAINERS or is_from("polars", ["DataFrame", "Series"], value):
        return copy.copy(value)
    return value


def with_variables(function, variables):
    """The same function, but it reads and sets these variables."""
    own = types.FunctionType(
        function.__code__, variables, function.__name__, function.__defaults__, function.__closure__
    )
    own.__kwdefaults__ = function.__kwdefaults__
    vars(own).update(vars(function))
    return own


def copies_of(variables):
    """Variables for code whose changes must not reach the ones that it starts with."""
    before = dict(variables)
    # Two names of one table get one copy.
    copies = {id(value): copy_of(value) for value in before.values()}
    own = {name: copies[id(value)] for name, value in before.items()}
    for name, value in before.items():
        if type(value) is types.FunctionType and value.__globals__ is variables:
            own[name] = with_variables(value, own)
    return own


class FiguresOfThread(threading.local):
    """The open figures of pyplot. Without this class, all threads share them."""

    def __init__(self, figures):
        self.figures = figures

    def __get__(self, _, registry):
        return self.figures


def in_main_thread():
    return threading.current_thread() is threading.main_thread()


def one_at_a_time(function):
    lock = threading.RLock()

    @functools.wraps(function)
    def locked(*args, **options):
        with lock:
            return function(*args, **options)

    return locked


class Tasks:
    """Runs the code of each task of a question with its own variables, in the thread of a subshell."""

    def __init__(self, ip, version):
        self.ip = ip
        self.version = version
        self._variables = {}
        self._threads = {}
        self._lock = threading.Lock()
        self._trigger = ip.events.trigger
        ip.events.trigger = self._trigger_unless_in_task

    def _trigger_unless_in_task(self, event, *args, **options):
        """After the code of a task, IPython would show and close the charts of the notebook.

        Drop this once matplotlib-inline leaves the charts of other threads open:
        https://github.com/ipython/matplotlib-inline/issues/86
        """
        if in_main_thread() or not self.ip.get_parent()["content"].get("silent"):
            self._trigger(event, *args, **options)

    def prepare(self, key, fresh=False, before=()):
        """Give a task variables when it has none, and run its setup code."""
        if fresh or key not in self._variables:
            self._variables[key] = copies_of(self.ip.user_ns)
            if not all(self.run(key, code) for code in before):
                # The next call runs the setup code again.
                self.forget(key)

    def forget(self, key):
        self._variables.pop(key, None)

    def run(self, key, code):
        """Run the code of a cell as the kernel does, and show its last value or its error."""
        return self._run(key, code, self._variables[key])

    def run_isolated(self, key, code):
        """Run code whose changes nothing keeps. The key of the notebook is empty."""
        self._run(key, code, copies_of(self._variables.get(key, self.ip.user_ns)))

    def stop(self, key):
        """Interrupt the code of a task. A call to a library ends first."""
        with self._lock:
            # A second interrupt would stop the code that shows the first one.
            thread = self._threads.pop(key, None)
            if thread is not None:
                ctypes.pythonapi.PyThreadState_SetAsyncExc(
                    ctypes.c_ulong(thread), ctypes.py_object(KeyboardInterrupt)
                )

    def _run(self, key, code, variables):
        self._threads[key] = threading.get_ident()
        file = None
        try:
            text = self.ip.transform_cell(code)
            # The traceback names the task: "Cell In[Chile], line 2".
            name = key.partition("/")[2] or "code"
            file = self.ip.compile.cache(text, name, raw_code=f"{key}\n{code}")
            self._execute(text, file, variables)
        except BaseException as error:  # noqa: BLE001
            self._show_error(error, file)
            return False
        finally:
            with self._lock:
                self._threads.pop(key, None)
            # Python raises a pending interrupt at the next step of a loop, so this raises it here.
            for _ in range(3):
                pass
        return True

    def _execute(self, text, file, variables):
        refused = set(MAGIC.findall(text)) - ALLOWED_MAGICS
        if refused:
            raise RuntimeError(
                f"This code cannot use %{min(refused)}, because the command works with the variables "
                "of the notebook. Write it in Python."
            )
        steps = ast.parse(text, file).body
        shows_last = steps and isinstance(steps[-1], ast.Expr) and not text.rstrip().endswith(";")
        last = steps.pop() if shows_last else None
        figures = self._own_figures()
        try:
            exec(compile(ast.Module(steps, []), file, "exec"), variables)  # noqa: S102
            if last:
                value = eval(compile(ast.Expression(last.value), file, "eval"), variables)
                if value is not None:
                    display(value)
        finally:
            if figures and "inline" in sys.modules["matplotlib"].get_backend():
                sys.modules["matplotlib.pyplot"].show()

    def _own_figures(self):
        """The open figures of the thread of a task. IPython shows those of the main thread."""
        if in_main_thread():
            return None
        try:
            # The code can be the first to import matplotlib, so this cannot wait for it.
            from matplotlib._pylab_helpers import Gcf
            from matplotlib.mathtext import MathTextParser
        except ImportError:
            return None
        with self._lock:
            if isinstance(vars(Gcf)["figs"], dict):
                Gcf.figs = FiguresOfThread(Gcf.figs)
                # All threads share the parser of formulas, and it fails when two of them use it:
                # https://github.com/matplotlib/matplotlib/issues/32877
                MathTextParser.parse = one_at_a_time(MathTextParser.parse)
        vars(Gcf)["figs"].figures = collections.OrderedDict()
        return Gcf.figs

    def _show_error(self, error, file):
        steps = error.__traceback__
        while steps and steps.tb_frame.f_code.co_filename != file:
            steps = steps.tb_next
        with self._lock:
            # The formatter of tracebacks keeps its state in attributes, so threads take turns.
            self.ip.showtraceback((type(error), error, steps))


def install(ip, version):
    """Add the tasks to a kernel, or replace those of another version of this file."""
    known = getattr(ip, "groundwork_tasks", None)
    if known is None or known.version != version:
        ip.groundwork_tasks = Tasks(ip, version)
    return ip.groundwork_tasks
