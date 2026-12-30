# Reference

This page has the details behind the [README](../README.md), for people who write programs for these notebooks, and for people who want to know exactly what runs where.

## Tools for agents

| Tool | What it does |
|--|--|
| `answer_in_notebook` | Writes a question, up to three assumptions, a cell that checks them and the cells of the answer, runs the cells, and returns their output, charts and errors |
| `read_answers` | Lists the answers in a notebook, open or closed, with what you changed since |
| `split_question` | Splits a question into tasks for subagents, as cells of the notebook or as a notebook for each |
| `next_task`, `finish_task` | Give a task to an agent, and keep what it found and whose messages it followed, or why it could not do the task |
| `tell_others` | Writes to the agents of the other tasks, and returns what they wrote. The agent can name the tasks whose message it follows or disagrees with |
| `show_differences` | Shows you where the agents of a question chose differently |
| `dispute_answer` | Disputes an answer of someone else, below the answer |
| `suggest_change` | Suggests other code for a cell, which you accept or reject |
| `try_code` | Runs code without writing it in the notebook. In Python and R, it works on copies of your variables |

All text of an agent can have `code`, **bold words** and *italics* in Markdown. The tools work in Python, R and other kernels. Subagents can work in the notebook with the question only with a Python kernel. While you type in the notebook, a new answer does not move the page.

## Comments in an answer

An answer is a Markdown cell with the question and the assumptions, and the cells below it: code, and Markdown cells for longer explanations. The README has [an example](../README.md#what-is-in-the-notebook). HTML comments in the Markdown hold the rest:

| Comment | What it holds |
|--|--|
| `answer` | The ID of the answer in this notebook, the agent that wrote it, and where the question was asked |
| `task` | The name of the task that the cells below it belong to, its question, and the agent that wrote it |
| `findings of` | Marks the cell with the findings of the tasks |
| `icon` | What the assumption is about, such as `time` or `missing`. An icon of it takes the place of the bullet in JupyterLab |
| `or` | Another option in words, and the lines of code that it takes out (`-`) and puts in (`+`) |
| `now` | Marks the option that you chose, with the lines of code that it changes |
| `was` | The words of the assumption as the agent wrote them, when you chose another option |
| `kept` | The line that contradicted the assumption when you clicked "Keep it anyway". The orange dot comes back when the data give another line |
| `tasks in` | The folder with a notebook for each task, and the names of the tasks |
| `tasks below, table` | The name of the table with the findings, and the names of the tasks, when they are cells of this notebook |
| `instructions` | What to do in every task of the question |
| `setup` | The code that runs first in every task |
| `dispute` | Marks the line where an agent disputes the answer, and whether the dispute is resolved |
| `from` | On a link, the answer that this answer builds on |

Tasks that are cells of the notebook are between their question and the cell with the findings. Each has a heading with its name, and its first cell is the code that sets up every task.

## The evidence

When the data can show that an assumption is wrong, the first code cell of the answer checks it. In a task, this cell comes after the setup. It is an ordinary code cell: you can change, move or delete it, and "Run All Cells" runs it. It prints one line for each assumption that it checks:

```
All waits are in minutes: False (101 of 400 waits are below 1)
```

- The line starts with the words of the assumption and a colon. Capitals and punctuation do not matter. In Python and R, Groundwork writes the code that prints the words, and the agent writes the code after it.
- `True` or `False` says whether the data agree. With `False`, you see an orange dot and "Keep it anyway" beside the assumption. The line has neither when the data cannot decide.
- The rest of the line is beside the assumption, when it has a number and at most 120 characters. A longer text, a table or a chart is only below the cell.
- When you choose another option, the line that starts with the words of that option counts.
- Any other cell of the answer can print such a line too.
- An error in this cell stops the answer, because the cells below it do not run.

## Metadata

The metadata of the cells holds what is not in the text: when code ran, questions that have no answer yet, and for a question that is split into tasks the findings, the messages and what you decided about them. The findings and the messages are also in the text of a cell.

| Key | What it holds |
|--|--|
| `groundwork` | For a question that has no answer yet, its ID and the cell that it is about. For a cell below it, the ID of its answer, a hash of the code or text as the agent wrote it, and `evidence` when the cell checks the assumptions |
| `groundwork:run` | For a code cell, a hash of the code that gave the output, a hash of the output, and when the code ran. `sent` is the code that a page sent to the kernel, until a page records that it finished |
| `groundwork:suggestion` | The code that an agent suggests for this cell, and why |
| `groundwork:cell_id` | The ID of this cell. When the cell itself has another ID, it is a copy |
| `groundwork:written` | Hashes of the text as the agent wrote it. They show whether you changed it |
| `groundwork:sent` | When you sent the question, which agent got it, and how its work ended when it gave no answer |
| `groundwork:words` | What the agent answered in the chat |
| `groundwork:undecided` | The assumptions that you choose before the code runs |
| `groundwork:code_stopped`, `groundwork:failed_cell` | Why the code did not run to its end, and the ID of the cell that failed |
| `groundwork:dismissed_questions` | The questions of Whybook that you dismissed |
| `groundwork:task:` and the name of the task | Its state, its agent, its finding, the tasks whose message it followed or disagreed with, and what you decided about it. It also has the times when its agent worked and read messages, those of the agents before it, when you stopped it, when and why its agent got stuck, and whether you asked for it again or let another agent take it. A task that no agent has taken has no key |
| `groundwork:dispute:` and an ID | A dispute about the finding of a task that has its own notebook, and the agent that wrote it |
| `groundwork:double_check` | The findings that an agent compared with the output of their code, those that it disputed, and its name once it has finished |
| `groundwork:message:` and an ID | A message to the agents of the tasks, when it was written, the task that it comes from, and the tasks whose message it follows or disagrees with. Your own messages have no task, can name the tasks that they go to, and keep a mark when you take them back |
| `groundwork:both_right:` and an ID | Two tasks whose different choices you find both right |
| `groundwork:differences` | What the agents of the tasks chose differently, and when an agent compared them |
| `groundwork:task_limit` | How many tasks agents do before the others start, after the countdown or when you start them. The setting "Number of tasks to do first" and "Stop" set it |
| `groundwork:tasks_stopped`, `groundwork:note` | That you stopped the work on the tasks, and what you wrote for the agents that start later |

In the chat of the notebook, the message of a question has `groundwork` in its metadata too: the ID of the question or the answer, your words, how many findings to double-check, and when the agent started and ended.

## Copies of variables

- In Python, the code that an agent tries and each task in your notebook start with copies of your tables, lists, dictionaries and sets. New variables, columns and items stay in the copies. NumPy arrays can only be read there, and code that changes one stops with an error.
- What is inside a list or a dictionary has no copy. Neither have objects of classes, such as a model, files and database connections. A method of a class, or a function with a decorator such as `@cache`, changes a table of your notebook that it finds by its name.
- With pandas 2, a copy shares its values with your table. `table["price"] = 1` changes only the copy, while `table["price"] += 1`, `table.loc[0, "price"] = 1` and `table.fillna(0, inplace=True)` change your table too. With pandas 3, all of them change only the copy.
- In R, environments, R6 objects and the tables of data.table have no copy. In other languages, no variable has one.

## Tasks in your notebook

![Ten tiles, one for each neighbourhood, fill in while subagents work. A click on Chelsea, and then on Murray Hill, shows the finding of the task and its cells.](images/agents-in-one-notebook.gif)

*Subagents (Haiku 5.5) compared the crashes in ten neighbourhoods before and after New York's congestion charge. The cells of a task are hidden until you click its tile.*

- Files, the working folder, the settings of libraries and NumPy's random numbers are the same for all tasks and for you.
- Tasks in your notebook run at the same time, but Python computes one step at a time. The agents do not wait for each other, while long computations are faster in notebooks. With ipykernel 6 or older, the tasks run one after another and between your cells.
- The button that interrupts the kernel stops the code of the tasks too, once the function of a library that runs at that moment ends.
- When you run a cell of a task yourself, it reads and sets the variables of your notebook, like any other cell. Start with the first cell of the task, which has its setup. "Run All Cells", and a program such as papermill, run the tasks in the same way, one after another. The buttons "Run again" and "Run their code again" give each task its own variables, as for its agent.

## Tasks in their own notebooks

- The kernel of a task that has its own notebook shuts down after 60 minutes without work. "Minutes before an idle kernel of a task shuts down" changes this. It shuts down earlier when you stop the subagent, or when another task needs its place. The next code of the subagent then runs in a new kernel, after the cells of the notebook.
- When you open the notebook of a task, it connects to this kernel, so you can use its variables. From then on, the kernel stays until you shut it down, as for your other notebooks.
- After a reload of the page, these kernels still shut down in time. When you close the page, they stay on the server, until you shut them down in "Running Terminals and Kernels".

## Restarts and older answers

- After a restart of the kernel, a new answer first runs the cells above it. When one of the answers above failed before, only its cells above the error run, unless the new answer builds on it. When a cell above fails, "Run only this answer" goes on without it.
- The mark for a cell above that ran later compares the numbers in the brackets beside the cells. A new kernel counts from 1 again, so after a restart the mark can be missing or wrong until all cells have run.
- When you choose another option in one answer, the answers that build on it do not run again on their own. A line below the answer counts them, and "Run them again" runs them.

## Messages and subagents

- A line from a message to a subagent shows only what the subagent wrote about the message. It names the tasks whose message it follows or disagrees with. A subagent that uses a message and does not name its task has no line.
- "Show only" hides the subagents that are done and have no line. A subagent that works, waits or is stopped keeps its row.
- A subagent reads what you write to it with its next `tell_others` or `finish_task`. The other subagents do not get it.
- With the setting "Number of tasks to do first", the other tasks start after a countdown only while the notebook stays open and Jupyter AI has its chat. Without these, or when one of the first tasks is stuck or stopped, they wait until you start them. A click in the tiles also pauses the countdown.
- A task is stuck when a tool refuses a call for a reason that its subagent cannot change, such as a notebook without a kernel, or when the subagent says that it cannot do the task. It is also stuck when its subagent ended without a finding. The mark goes away as soon as a call of its subagent works.
- The chat of Jupyter AI reports when the agent that you asked from the notebook has ended, and its subagents with it. Any other subagent counts as ended after 5 minutes without a call of a tool. A subagent whose code runs asks for the output about once a minute. A page that you have just opened waits a minute for a call.
- While subagents work, Groundwork saves the notebook with the question every 30 seconds, and again when the last one has ended.
- When you let another subagent take a task, the first one is told to end its turn. Once the other one has started, a finding or a message of the first one is refused. Cells that the first one still adds are kept, because Groundwork cannot tell the cells of the two apart.
- When you ask for a task again in the tab "Agents", a line names the answers that build on it. It leaves out the answers in closed notebooks.
- Jupyter Notebook shows the agents in a panel beside the notebook. A reload of the page closes this panel.<br><img src="images/notebook-7.png" width="800" alt="Jupyter Notebook 7 with a question that 23 subagents worked on. The panel on the right has a row for each subagent, and a line from each message to the subagents that used it.">
- In the left side bar, the list "Agents" starts with a row for each question that is split into tasks, in the notebooks that are open. Click the row to open the tab "Agents" of the question. The bar in the row has a part for the tasks in each state, and the rest of the bar waits for an agent. Questions with stuck agents come first, then those with agents at work.

![A list beside the notebook has the subagents at work, and those whose finding needs a look. A click on Ecuador shows its finding and its chart, and a click on Notebook opens its notebook. The tab Answers has three answers.](images/agents-list.gif)

*The list while subagents (Haiku 5.5) compare the GDP data of 83 countries with the World Bank's. A click on a name shows the finding, and "Notebook" opens the notebook of the task.*

## When the notebook has to be open

To write an answer, the notebook has to be open in JupyterLab in a browser, or the agent has to name its file while JupyterLab is open. When you reload or close the page, the agent waits up to 30 seconds for it.

In Jupyter Notebook, each notebook has a page of its own:

- Only a notebook that a page shows can have a question that is split into tasks.
- An agent can write an answer in a notebook that no page shows. Groundwork runs and saves it in the background, and does not open a page.
- "Use in all", in the list of answers, changes the notebooks that this page does not show in the same way. If another page shows one of them, reload that page.

## Notebooks that the server runs

With [jupyter-server-documents](https://github.com/jupyter-ai-contrib/jupyter-server-documents) or [jupyter-server-nbmodel](https://github.com/datalayer/jupyter-server-nbmodel), the Jupyter server runs the cells, writes their output into the notebook and saves it. Several pages can show the notebook at the same time. Groundwork works with jupyter-server-documents 0.3.3 and jupyter-server-nbmodel 0.2.9. It cannot read the notebooks of jupyter-server-nbmodel 0.3 and 1.0, so install `"jupyter-server-nbmodel<0.3"`.

With both packages:

- When you reload or close the page while the code of an answer runs, the cell that runs goes on, and its output is in the notebook when you come back. The cells below it have not run, because the page sends one cell after another. "Run again" runs them.
- The output of a task in your notebook goes through the page, so a reload loses it. A task that has its own notebook keeps it.
- Interrupt the kernel before you restart it. When you restart it while code runs, no cell of the notebook runs after that, until you choose "Close and Shut Down Notebook" in the File menu and open the notebook again.

With jupyter-server-documents:

- When two pages, or a page and a console, use one kernel, only the one that connected last gets its replies. The other page has no completions, the code of an answer does not run there, and the other console runs no code. To use that page or console again, reload the page or open the console again.
- After you give the notebook another kernel, reload the page. Without that, the first cells do not run.
- "Run All Cells" goes on after an error. The cells of an answer still stop at it.
- The kernel of a task that has its own notebook shuts down after the time in the settings, even when another page shows that notebook.

With jupyter-server-nbmodel, an answer from the last second before the server stops can be missing in the file.

## Notebooks from someone else

Groundwork does not run code when you open a notebook, and it does not check the code. Read a notebook that you did not write before you run its cells, choose another option, or let an agent work in it. Some of its code is not in the cells that you see:

- Cells can be folded, below a closed heading, or in a task whose cells are hidden.
- Other options and the setup of tasks are in comments of the question. Double-click the question to read all of them. "What each agent has to do" shows the setup.

## A sandboxed kernel

For notebooks and agents that you do not trust, use a kernel in a sandbox. [kernel-sandbox](https://github.com/jupyter-ai-contrib/kernel-sandbox) makes one on Linux, macOS and Windows 11 ([requirements](https://github.com/jupyter-ai-contrib/kernel-sandbox#requirements)):

```bash
pip install "whybook-groundwork[sandbox]"
python -m kernel_sandbox python3
```

Then choose "Python 3 (ipykernel, sandboxed)" as the kernel of your notebook. All code of the notebook runs in it: your cells, answers and tasks. The code can read and write files in the folder of the notebook. It cannot read your other files, use the Internet or install packages. On Linux, a file that it writes outside that folder can be lost without an error.

- The agent itself is not in the sandbox. Its own shell and file tools can reach all your files, so limit them in the settings of the agent.
- A notebook that an agent creates gets the default kernel. To make the sandboxed kernel the default, start JupyterLab with `jupyter lab --MultiKernelManager.default_kernel_name=python-sandboxed`.
- JavaScript in an output runs in the page of JupyterLab, outside the sandbox.
- On Windows, the code can reach servers on your own computer. These include the tools for agents, which run code in your other notebooks.

### Data for tasks that have their own notebooks

An agent can give each task a notebook in a new folder below yours, such as `country-checks/`. A sandboxed kernel there cannot read the files beside your notebook, so reading `../data.csv` fails. Allow the sandbox to read the folder of your data:

```bash
python -m kernel_sandbox python3 --read-only ~/my-analysis
```

- The tasks can then read your files, but they can change only the files in the folder of the tasks.
- Every notebook with this kernel can read `~/my-analysis`. To allow several folders, repeat `--read-only` in one command, because a new command replaces the earlier list.
- A symbolic link to the data needs this permission too, because the sandbox blocks the file that the link leads to.

Without this permission, choose "Always in the notebook with the question" for the setting "Where subagents work". The tasks then run in the kernel of your notebook, which can read and change its files.
