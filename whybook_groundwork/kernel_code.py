"""The code that the extension runs in a Python kernel.

It can import only IPython and the standard library, because the kernel does not need this package.
"""

import ast
import collections
import contextlib
import copy
import ctypes
import importlib
import re
import sys
import threading
import types

# In bytes. A larger table is not copied before code can change it.
MAX_COPIED_BYTES = 200_000_000
# The most values to search for tables.
MAX_COPIED_VALUES = 100_000

# Names in code that draws with matplotlib, or with a library that uses it.
CHART_NAMES = re.compile(r"plt|plot|matplotlib|seaborn|sns|figure|hist$|rcparams", re.IGNORECASE)

WORD = re.compile(r"[^\W\d]\w*")

# Magic commands that neither read nor set variables.
ALLOWED_MAGICS = {"matplotlib", "config", "load_ext", "pip", "conda"}


IMMUTABLE_TYPES = {bool, int, float, complex, str, bytes, type(None)}
DICTIONARY_TYPES = {dict, collections.OrderedDict, collections.defaultdict, collections.Counter}


class Copies:
    """Copies tables, arrays and containers, so that a change in place does not reach the original."""

    def __init__(self):
        # Each value with its copy, so that two names of one table get one copy.
        self._known = {}
        self._values_left = MAX_COPIED_VALUES

    def of(self, value):
        if type(value) in IMMUTABLE_TYPES:
            return value
        if id(value) not in self._known:
            try:
                return self._keep(value, self._copy(value))
            except Exception:  # noqa: BLE001
                # Without a copy, the code gets the object of the notebook.
                return self._keep(value, value)
        return self._known[id(value)][1]

    def _keep(self, value, own):
        self._known[id(value)] = value, own
        return own

    def _copy(self, value):
        pandas, numpy, polars = (sys.modules.get(name) for name in ("pandas", "numpy", "polars"))
        if pandas and isinstance(value, (pandas.DataFrame, pandas.Series)):
            return copy_of_table(pandas, value)
        if numpy and isinstance(value, numpy.ndarray):
            return value.copy() if value.nbytes < MAX_COPIED_BYTES else read_only(value)
        if polars and isinstance(value, polars.DataFrame):
            return value.clone()
        kind = type(value)
        if kind in (set, bytearray, collections.deque):
            return value.copy()
        if (kind is tuple or hasattr(kind, "_make")) and self._can_copy_values(value):
            return tuple(map(self.of, value)) if kind is tuple else kind._make(map(self.of, value))
        # A container can hold itself, so its copy is stored before it is filled.
        if kind is list:
            own = self._keep(value, value.copy())
            if self._can_copy_values(value):
                own[:] = map(self.of, value)
        elif kind in DICTIONARY_TYPES:
            own = self._keep(value, copy.copy(value))
            if self._can_copy_values(value):
                own.update({key: self.of(each) for key, each in value.items()})
        elif is_from_notebook(kind):
            own = self._keep(value, copy.copy(value))
            if own is not value and self._can_copy_values(vars(value)):
                vars(own).update({name: self.of(each) for name, each in vars(value).items()})
        else:
            own = value
        return own

    def _can_copy_values(self, value):
        self._values_left -= len(value)
        return self._values_left >= 0


def is_from_notebook(kind):
    """Whether objects of a class can be copied: the notebook defines the class, and it has no `__del__`."""
    return kind is types.SimpleNamespace or (kind.__module__ == "__main__" and not hasattr(kind, "__del__"))


def read_only(array):
    view = array.view()
    view.flags.writeable = False
    return view


# Where pandas keeps the values of a column that is not one array.
ARRAYS = ("_ndarray", "_data", "_mask")


def copy_of_table(pandas, table):
    size = table.memory_usage()
    size = size.sum() if isinstance(table, pandas.DataFrame) else size
    if _copies_on_write(pandas):
        return table.copy(deep=False)
    if size < MAX_COPIED_BYTES:
        return table.copy()
    # The copy shares its values with the original, so they are made read-only.
    own = table.copy(deep=False)
    own.index = own.index.view()
    if isinstance(own, pandas.DataFrame):
        own.columns = own.columns.view()
    for block in own._mgr.blocks:
        block.values = block.values.view()
        # Dates, categories and numbers with gaps are arrays inside of another object.
        for array in (block.values, *(getattr(block.values, name, None) for name in ARRAYS)):
            if isinstance(array, sys.modules["numpy"].ndarray):
                array.flags.writeable = False
    return own


def _copies_on_write(pandas):
    if int(pandas.__version__.split(".")[0]) > 2:
        return True
    try:
        return pandas.get_option("mode.copy_on_write") is True
    except (AttributeError, KeyError):
        return False


def names_in(tree):
    """The names in some code, and the words in its texts, because %time and `eval` get code as a text."""
    nodes = list(ast.walk(tree))
    texts = [node.value for node in nodes if isinstance(node, ast.Constant) and isinstance(node.value, str)]
    words = (word for text in texts for word in WORD.findall(text))
    return {node.id for node in nodes if isinstance(node, ast.Name)}.union(words)


def names_of(code):
    """The names that a function reads, with those of the functions defined in it."""
    inner = (each for each in code.co_consts if isinstance(each, types.CodeType))
    return set(code.co_names).union(*map(names_of, inner))


def names_reached(tree, variables):
    """The names in some code, and in the functions that it calls."""
    reached, left = set(), names_in(tree)
    while left:
        name = left.pop()
        reached.add(name)
        value = variables.get(name)
        if type(value) is types.FunctionType:
            left |= names_of(value.__code__) - reached
    return reached


class SeparateFigures(collections.abc.MutableMapping):
    """The open figures of pyplot. A thread with `thread_state.figures` has its own."""

    def __init__(self, figures, thread_state):
        self.shared = figures
        self._thread_state = thread_state

    @property
    def _own(self):
        return getattr(self._thread_state, "figures", self.shared)

    def __getitem__(self, number):
        return self._own[number]

    def __setitem__(self, number, manager):
        self._own[number] = manager

    def __delitem__(self, number):
        del self._own[number]

    def __iter__(self):
        return iter(self._own)

    def __len__(self):
        return len(self._own)

    def values(self):
        return self._own.values()

    def move_to_end(self, number, last=True):
        self._own.move_to_end(number, last)


class SeparateShow:
    """The `show` of the inline backend. Its flags tell whether a cell drew something."""

    def __init__(self, show, thread_state):
        vars(self).update(show=show, thread_state=thread_state, drawing=threading.RLock())

    def __call__(self, close=None, block=None):
        # All threads share the parser of formulas.
        with self.drawing:
            return self.show(close, block)

    def _flags(self):
        # The function keeps the flags of the notebook as attributes.
        return getattr(self.thread_state, "flags", self.show)

    def __getattr__(self, name):
        return getattr(self._flags(), name)

    def __setattr__(self, name, value):
        setattr(self._flags(), name, value)


# The methods that read or change the settings of matplotlib without their checks.
SETTINGS = ("_get", "_set", "_update_raw", "_ensure_has_backend", "__delitem__", "__iter__", "__len__")


def separate_settings(settings, thread_state):
    """Let a thread with `thread_state.settings` use them instead of the settings of matplotlib."""
    plain = type(settings)

    def routed(name):
        method = getattr(plain, name)

        def route(self, *args):
            # A copy of the settings has the same class, and it must keep its own values.
            own = getattr(thread_state, "settings", None) if self is settings else None
            return method(self if own is None else own, *args)

        return route

    methods = {name: routed(name) for name in SETTINGS if hasattr(plain, name)}
    settings.__class__ = type(plain.__name__, (plain,), {**methods, "is_separate": True})


def with_variables(function, names):
    own = types.FunctionType(
        function.__code__, names, function.__name__, function.__defaults__, function.__closure__
    )
    own.__kwdefaults__ = function.__kwdefaults__
    own.__doc__ = function.__doc__
    own.__qualname__ = function.__qualname__
    # In Python 3.14, a function computes its annotations when they are read.
    name = "__annotate__" if hasattr(function, "__annotate__") else "__annotations__"
    setattr(own, name, getattr(function, name))
    vars(own).update(vars(function))
    return own


class Variables:
    """The variables of one task, which start as those of the notebook."""

    def __init__(self, main, notebook):
        """`notebook` has the variables that the functions of the notebook use."""
        self.module = types.ModuleType("__main__")
        self.names = vars(self.module)
        self.names.update(main)
        for name, value in main.items():
            if type(value) is types.FunctionType and value.__globals__ is notebook:
                self.names[name] = with_variables(value, self.names)
        # The names whose values are still objects of the notebook.
        self.shared = set(main)
        # Whether the code before the first cell of the task ran without an error.
        self.is_ready = True
        self.settings = None
        # An agent and the person can use these variables at the same time.
        self.lock = threading.RLock()

    def state(self):
        return dict(self.names), self.shared, self.settings

    def restore(self, state):
        """Undo the changes of some code, in the same dictionary, because the functions of the task use it."""
        names, self.shared, self.settings = state
        # Another thread can copy the variables now, so they are never empty.
        for name in set(self.names) - set(names):
            del self.names[name]
        self.names.update(names)

    def copy(self):
        own = Variables(dict(self.names), self.names)
        own.settings = self.settings and self.settings.copy()
        return own

    def give_copies(self, tree):
        """Replace the objects of the notebook that some code can reach with copies."""
        copies = Copies()
        names = names_reached(tree, self.names) & self.shared & set(self.names)
        self.names.update({name: copies.of(self.names[name]) for name in names})
        self.shared -= names


def only_in_main_thread(own, shared):
    return property(lambda _: own if threading.current_thread() is threading.main_thread() else shared)


@contextlib.contextmanager
def shell_with(ip, variables):
    """Let the main shell run code with other variables. Subshells still use those of the notebook."""
    plain = type(ip)
    own = {
        "__module__": plain.__module__,
        "user_module": only_in_main_thread(variables.module, ip.user_module),
        "user_ns": only_in_main_thread(variables.names, ip.user_ns),
    }
    ip.__class__ = type(plain.__name__, (plain,), own)
    try:
        yield
    finally:
        ip.__class__ = plain


class Tasks:
    """Runs the code of the tasks of a question, each with its own variables.

    Without this class, the threads of subshells share the variables of the notebook, pyplot and the
    settings of matplotlib.
    """

    def __init__(self, ip, version):
        self.ip = ip
        self.version = version
        self._variables = {}
        self._threads = {}
        self._stopping = threading.Lock()
        self._drawing = threading.RLock()
        self._thread_state = threading.local()
        # The variables of the last isolated code in the notebook, until its check has run.
        self._isolated = None
        self._next_person_cell = None
        self._running_person_cell = None
        ip.events.register("pre_run_cell", self._enter)
        ip.events.register("post_run_cell", self._leave)

    def close(self):
        self.ip.events.unregister("pre_run_cell", self._enter)
        self.ip.events.unregister("post_run_cell", self._leave)
        registry = sys.modules.get("matplotlib._pylab_helpers")
        if registry and isinstance(registry.Gcf.figs, SeparateFigures):
            registry.Gcf.figs = registry.Gcf.figs.shared
        inline = sys.modules.get("matplotlib_inline.backend_inline")
        if inline and isinstance(inline.show, SeparateShow):
            inline.show = inline.show.show
        settings = getattr(sys.modules.get("matplotlib"), "rcParams", None)
        if hasattr(settings, "is_separate"):
            settings.__class__ = type(settings).__base__

    def prepare(self, key, fresh=False, before=()):
        """Give a task variables when it has none, and run the code before its next code."""
        known = self._variables.get(key)
        if fresh or not known or not known.is_ready:
            variables = self._add(key)
            variables.is_ready = all(self.run(key, code) for code in before)

    def _add(self, key):
        self._variables[key] = self._new()
        return self._variables[key]

    def _new(self):
        return Variables(dict(self.ip.user_ns), self.ip.user_ns)

    def forget(self, key):
        self._variables.pop(key, None)

    def run(self, key, code):
        """Run the code of a cell as the kernel does, and show its last value or its error."""
        variables = self._variables[key]
        with variables.lock:
            return self._run(key, code, variables)

    def run_isolated(self, key, code, has_check=False):
        variables = self._variables[key]
        with variables.lock:
            before = variables.state()
            variables.shared = set(variables.names)
            variables.settings = variables.settings and variables.settings.copy()
            try:
                self._run(key, code, variables)
            finally:
                self._thread_state.isolated = variables.state() if has_check else None
                variables.restore(before)

    def check(self, key, code):
        """Run code with the variables that `run_isolated` left."""
        after, self._thread_state.isolated = self._thread_state.isolated, None
        variables = self._variables[key]
        with variables.lock:
            before = variables.state()
            variables.restore(after)
            try:
                self._run(key, code, variables)
            finally:
                variables.restore(before)

    def run_isolated_in_notebook(self, code, has_check=False):
        variables = self._new()
        self._run_steps("notebook/code", code, variables, is_task=False)
        self._isolated = variables if has_check else None

    def check_in_notebook(self, code):
        variables, self._isolated = self._isolated, None
        self._run_steps("notebook/check", code, variables, is_task=False)

    def stop(self, key=None):
        """Interrupt the code of a task, or of all tasks. A call to a library ends first."""
        with self._stopping:
            for each, thread in list(self._threads.items()):
                if key in (None, each):
                    # A second interrupt would stop the code that shows the first one.
                    del self._threads[each]
                    ctypes.pythonapi.PyThreadState_SetAsyncExc(
                        ctypes.c_ulong(thread), ctypes.py_object(KeyboardInterrupt)
                    )

    def use_for_next_cell(self, key, code):
        self._next_person_cell = (key, code)

    def _enter(self, info):
        if self._next_person_cell is None or info.raw_cell != self._next_person_cell[1]:
            return
        key, code = self._next_person_cell
        self._next_person_cell = None
        if threading.current_thread() is not threading.main_thread():
            return
        variables = self._variables.get(key) or self._add(key)
        if not variables.lock.acquire(blocking=False):
            # An agent uses these variables now, and the person does not wait for it.
            variables = variables.copy()
            variables.lock.acquire()
        try:
            tree = ast.parse(self.ip.transform_cell(code))
            variables.give_copies(tree)
            if draws_in(tree):
                self._use_settings(variables)
        except (SyntaxError, ImportError):
            pass
        self._running_person_cell = variables, shell_with(self.ip, variables)
        self._running_person_cell[1].__enter__()

    def _leave(self, result):
        if self._running_person_cell and threading.current_thread() is threading.main_thread():
            (variables, shell), self._running_person_cell = self._running_person_cell, None
            shell.__exit__(None, None, None)
            variables.lock.release()
            vars(self._thread_state).pop("settings", None)

    def _run(self, key, code, variables):
        is_main = threading.current_thread() is threading.main_thread()
        self._thread_state.figures = collections.OrderedDict()
        self._thread_state.flags = types.SimpleNamespace(_draw_called=False, _to_draw=[])
        self._threads[key] = threading.get_ident()
        try:
            return self._run_steps(key, code, variables)
        finally:
            with self._stopping:
                self._threads.pop(key, None)
            # Python raises a pending interrupt at the next step of a loop, so this raises it here.
            for _ in range(3):
                pass
            if is_main:
                del self._thread_state.figures, self._thread_state.flags

    def _run_steps(self, key, code, variables, is_task=True):
        ip, names = self.ip, variables.names
        file = ""
        try:
            text = ip.transform_cell(code)
            # The traceback names the task: "Cell In[Chile], line 2".
            file = ip.compile.cache(text, key.partition("/")[2], raw_code=f"{key}\n{code}")
            tree = ast.parse(text, filename=file)
        except (SyntaxError, ValueError, OverflowError):
            ip.showsyntaxerror(file)
            return False
        try:
            command = magic_in(tree)
            if command and is_task:
                raise RuntimeError(
                    f"The code of a task cannot use %{command}, because it works with the variables of the notebook. "
                    "Write it in Python."
                )
            variables.give_copies(tree)
            steps = tree.body
            last = None
            if steps and isinstance(steps[-1], ast.Expr) and not code.rstrip().endswith(";"):
                last = steps.pop()
            if not is_task:
                with shell_with(ip, variables) if command else contextlib.nullcontext():
                    self._execute(steps, names, file)
                    self._show(last, names, file)
                return True
            draws = next(
                (i for i, step in enumerate([*steps, *([last] if last else [])]) if draws_in(step)), None
            )
            self._execute(steps[:draws], names, file)
            if draws is None:
                self._show(last, names, file)
            else:
                self._draw(
                    variables,
                    lambda: (self._execute(steps[draws:], names, file), self._show(last, names, file)),
                )
        except BaseException as error:  # noqa: BLE001
            self._show_error(error, file)
            return False
        return True

    def _execute(self, steps, names, file):
        if steps:
            exec(compile(ast.Module(steps, []), file, "exec", dont_inherit=True), names)  # noqa: S102

    def _show(self, step, names, file):
        if step is not None:
            value = eval(compile(ast.Expression(step.value), file, "eval", dont_inherit=True), names)
            if value is not None:
                from IPython.display import display

                display(value)

    def _draw(self, variables, run):
        with self._drawing:
            try:
                backend = self._use_settings(variables)
            except ImportError:
                run()
                return
            try:
                run()
            finally:
                try:
                    if "inline" in backend and self._thread_state.figures:
                        sys.modules["matplotlib_inline.backend_inline"].show(True)
                finally:
                    del self._thread_state.settings

    def _use_settings(self, variables):
        """Use the settings of matplotlib of a task in this thread. Returns the name of the backend."""
        backend = str(importlib.import_module("matplotlib.pyplot").get_backend())
        if "inline" in backend:
            # Its first import changes the settings, and this change has to stay.
            importlib.import_module("matplotlib_inline.backend_inline")
        settings = sys.modules["matplotlib"].rcParams
        self._separate(settings)
        if variables.settings is None:
            variables.settings = settings.copy()
        self._thread_state.settings = variables.settings
        return backend

    def _separate(self, settings):
        """Replace the state that pyplot shares between threads with a state for each thread."""
        if not hasattr(settings, "is_separate"):
            separate_settings(settings, self._thread_state)
        registry = importlib.import_module("matplotlib._pylab_helpers").Gcf
        if not isinstance(registry.figs, SeparateFigures):
            registry.figs = SeparateFigures(registry.figs, self._thread_state)
        inline = sys.modules.get("matplotlib_inline.backend_inline")
        if inline and not isinstance(inline.show, SeparateShow):
            inline.show = SeparateShow(inline.show, self._thread_state)

    def _show_error(self, error, file):
        steps = error.__traceback__
        while steps and steps.tb_frame.f_code.co_filename != file:
            steps = steps.tb_next
        with self._stopping:
            # The formatter of tracebacks keeps its state in attributes, so threads take turns.
            self.ip.showtraceback((type(error), error, steps))


def draws_in(tree):
    for node in ast.walk(tree):
        words = [getattr(node, field, None) for field in ("id", "attr", "module", "name")]
        if any(isinstance(word, str) and CHART_NAMES.search(word) for word in words):
            return True
    return False


def magic_in(tree):
    """The first command that uses the variables of the shell, such as %%time."""
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
            continue
        kind = node.func.attr
        if kind in ("run_cell_magic", "run_line_magic") and isinstance(node.args[0], ast.Constant):
            name = node.args[0].value
            if kind == "run_cell_magic" or name not in ALLOWED_MAGICS:
                return name
    return None


def install(ip, version):
    """Add the tasks to a kernel, or replace those of another version of this file."""
    known = getattr(ip, "groundwork_tasks", None)
    if known is None or known.version != version:
        if known is not None:
            known.close()
        ip.groundwork_tasks = Tasks(ip, version)
    return ip.groundwork_tasks
