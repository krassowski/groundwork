# Whybook Groundwork

Ask AI agents about your data in a notebook, and change what their answers assume. It is for people who analyse data in JupyterLab and want to check what an agent did.

Whybook Groundwork is a JupyterLab extension for an agent that you already have, such as Claude, Codex or OpenCode. The agent reaches your notebook through [Jupyter AI](https://github.com/jupyterlab/jupyter-ai) or from a terminal, and it needs its own login. Whybook Groundwork works on its own: [Whybook](https://github.com/openteams-ai/whybook) is not needed. Install it with `pip install "whybook-groundwork[chat]"`.

![A person opens the menu of the file crashes.csv, clicks "Ask About This File" and types "Did the congestion charge reduce crashes in the toll zone?". Claude answers in the notebook: no clear reduction, 2.5% fewer crashes than expected. It assumes that the zone would have changed like the rest of the city. The person looks at the evidence, a table of the boroughs, and chooses the other option, the rest of Manhattan. The code runs again, and the answer is a reduction, 6.3% fewer crashes.](screenshots/ask-a-question.gif)

*Did New York's congestion charge make the toll zone safer? The answer depends on what you compare the zone with. The table is from [the city's open data](https://data.cityofnewyork.us/Public-Safety/Motor-Vehicle-Collisions-Crashes/h9gi-nx95). Claude Opus 5.6 gave this answer to this question. Its 7 minutes of work take 4 seconds here, and the code runs again 2 times faster.*

## Install

```bash
pip install "whybook-groundwork[chat]"
```

It needs Python 3.11 or later, JupyterLab 4.6.7 or a later 4.x, and Jupyter AI 3.3 or a later 3.x. Every answer runs your own agent, so each question spends the plan or the credit of that agent. For a large question, your agent can start other agents, its subagents, and each of them spends it too.

Jupyter AI connects JupyterLab to an agent on your computer. Claude and Codex need a connector too, while OpenCode, Copilot and Goose do not. The connector for Claude needs [Node.js](https://nodejs.org/) 22 or later:

```bash
npm install -g @agentclientprotocol/claude-agent-acp
```

For Codex, it is `@agentclientprotocol/codex-acp`. The [documentation of Jupyter AI](https://jupyter-ai.readthedocs.io/) has the others.

Then ask your first question:

1. Start JupyterLab, and open the menu of a data file in the file browser.
2. Click "Ask About This File". A notebook opens with the data loaded.
3. Type a question, and press <kbd>Shift</kbd>+<kbd>Enter</kbd>.

The `[chat]` part installs Jupyter AI. You can leave it out when you use [an agent in a terminal](#connect-an-agent-in-a-terminal).

## Change what an answer assumes

![An answer in a notebook says that warming under very high emissions costs about 26% of income by 2099. It assumes that the income figures of Uzbekistan for the 1990s are wrong, so the country is left out. The person opens "Evidence": a bar chart where the income per person of Uzbekistan falls from about 8,000 to 600 dollars in 2000. Then the person opens "Change" and chooses "Uzbekistan's figures are right, so all 83 countries stay". One line of the code changes, the code runs again, and the answer says 61%.](screenshots/change-an-assumption.gif)

*The notebook repeats [the projection of Kotz, Levermann and Wenz](https://www.nature.com/articles/s41586-024-07219-0). Warming under very high emissions costs 61% of income by 2099 with their data of Uzbekistan, and 26% without. [Critics found](https://www.nature.com/articles/s41586-025-09320-4) the error in these data, and the paper was [retracted](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12711553/) in December 2025. Claude Sonnet 5.6 wrote this answer from the question and the notebook alone. Its 15 minutes of work are not shown, and the code runs again 8 times faster here.*

- An agent writes each answer as cells in your notebook, with what it assumes above the result.
- "Change" lists the other options and the code that they change. You pick one, and the code runs again without an agent. <kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Z</kbd> brings the first code back.
- "Evidence" shows the numbers or the chart that can show that an assumption is wrong.

## Many agents on one question

Your agent can split a question into tasks, such as one for each country, and start a subagent for each task. A subagent is an agent that does one task and reports its finding. Subagents work at the same time, and each task has a tile with its state:

![A question about 83 countries has a tile for each country. The tiles fill in while subagents work, and 15 of them turn orange, because they need a look. The person clicks on Uzbekistan and sees a chart where GDP per person falls by 91.5% in 2000 in the data of the paper, and grows by 2.5% in the data of the World Bank.](screenshots/many-agents.gif)

*83 subagents (Claude Haiku 5.5) compared the GDP per person behind the same paper with the World Bank's, one country each. An orange tile is a reason to look, and does not say that the data are wrong: the [retraction](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12711553/) names Uzbekistan alone. Their 6 minutes of work take 5 seconds here.*

- With more than 10 tasks, subagents do the first 5 and wait for you. You can tell them more before the others start. The recording is without this pause.
- Each finding has its code and its chart, in its own notebook or in cells of your notebook.
- The findings that need a look come first. You can agree with a finding, correct it, or have it done again. The next one that needs a look then opens, and <kbd>Tab</kbd> and <kbd>Enter</kbd> are enough to go on. The tiles that you have checked turn green, and "Not checked" then shows only the others. One filter is on at a time, and "Show all" brings back the tiles that it hides.
- A finding needs a look again when its code later gives a different result, or when an agent disputes it.
- The three dots above the tiles open two choices: one agent compares all findings with the output of their code and disputes those that do not match, or every subagent does its task again. The agent that compares them does not see charts.
- "Stop" interrupts the code of the subagents, cancels the code that waits for its turn, and keeps the findings that are done. A button starts the other tasks again when you want them.
- A table of all findings is saved next to the notebooks, so the next answer can use it. It has the opinion of the agent and your decision in two columns.

When the tasks are short, the subagents work in the notebook that you have open:

![A question about ten neighbourhoods in New York's toll zone has a tile for each neighbourhood. The tiles fill in while ten subagents work, and none of them turns orange. The person clicks on Chelsea and reads that crashes fell by 12%. The person scrolls down in the same notebook, to the cells of this subagent: a sentence and a table of the numbers. A click on Murray Hill shows the cells of another subagent there, where crashes fell by 16.5%.](screenshots/agents-in-one-notebook.gif)

*Did crashes go up anywhere in the toll zone after the congestion charge started? In none of these ten neighbourhoods did they go up by more than chance can explain. Claude Sonnet 5.6 split the question and chose cells instead of ten notebooks, and ten subagents (Claude Haiku 5.5) did one neighbourhood each. Their 2 minutes of work take 4.5 seconds here, and a wait of almost 2 minutes for the last one is cut. Their code runs again in the recording.*

- You can run your own cells while the agents work. Each task has its own variables, so two tasks can use the same names, and your tables stay as they are.
- You see the cells of the task that you click, and one link shows the cells of all tasks. GitHub shows all of them.
- The agent that splits the question chooses between cells and notebooks. You can choose instead, in the settings.

A few subagents can each do a longer task:

![A question about four layers of measurements of the same 60 cancer cell lines, what it assumes, and one tile for each layer. The person clicks the rna tile, reads what its agent found, and opens its notebook: that layer in one sentence, and a chart of the 60 cell lines on the first two components. Back in the question, the four tables arrive and the answer says how much the layers agree and what each of them adds: rna +0.23, methylation +0.09, protein -0.26 and copy number -0.23. The person chooses the other option for the first assumption, the cells run again, and the answer says rna +0.35, methylation +0.14 and the four layers together +0.29.](screenshots/longer-work.gif)

*Four agents (Claude Opus 5) prepared one layer each of the NCI-60 panel of the National Cancer Institute: RNA expression, protein, DNA methylation and copy number. A fifth agent (Claude Opus 5) split the question and wrote the answer. Only two layers help to tell which cell lines respond to the drug topotecan, on a cell line that the fit never saw: the activity of the genes adds +0.23 of its variance and the methylation that switches genes off +0.09, while protein and copy number stay below the average of the other lines. The notebooks, the findings and the numbers are theirs, and nothing here is sped up.*

- A task can be a whole analysis. This one reads its own table, prepares it, checks it and hands over 60 rows in an agreed order, in 9 cells.
- Subagents write to each other while they are working. One found that its later components follow the cut at 2,000 features, and two others then measured the same thing.
- The answer builds on the four tables, and it says what each layer adds on a cell line that the fit never saw.

## When agents disagree

![A question about the GDP data of 23 countries is done, and four buttons name the choices that the subagents made. The person picks "Subtract the common gap from each region" and asks for it in the other seven countries. Four of the seven subagents say why it does not fit their country. In a second notebook, the estimate is marked as older. It runs again and says 45% instead of 43%. Then the person chooses another option for the assumption with the orange dot, and it says 17%.](screenshots/agents-disagree.gif)

*23 subagents (Claude Haiku 5.5) repaired the GDP data behind the same estimate, and used four rules for the same kind of fault. The findings are theirs, and their second round of 5 minutes takes 4 seconds here. The estimate is by another agent (Claude Sonnet 5.6), and its code runs again 8 times faster.*

- Agents write to each other while they work, and you can read it and join in.
- When the agents made different choices, you see each choice, and one click asks for one of them in all tasks.
- An agent that finds a fault in the work of another one disputes it below the answer. You resolve the dispute.
- An answer is marked when it is older than an answer that it builds on, even when that one is in another notebook.
- An answer is marked when it builds on one with an assumption that the data contradict, until you keep that assumption.
- When you change an answer that the tasks of a question use, the question counts the tasks that ran before the change. "Run their code again" runs the code of these tasks again without agents, and the findings whose result changed then need a look. "Do them again" asks agents instead.

## All agents in one list

![A side bar lists the subagents that work now, those that are done and need a look, and those that wait, each with its time. A click on Ecuador shows what its subagent found, below the question. A click on "Notebook" opens the notebook of that subagent, with its code and its chart. Then the person goes back to the first notebook and opens "Answers": three answers of the folder, with what needs a look in each and which of them build on another one.](screenshots/agents-list.gif)

*The 83 subagents of the question about the GDP data (Claude Haiku 5.5), in the side bar. 40 seconds of their work take 5 seconds here, and the times in the list are the ones they took.*

The side bar lists every agent with its state, and the answers of all notebooks in the folder, with the answers that each one builds on.

## Ask from the notebook

With Jupyter AI, you can ask in the notebook, in the file browser and in the launcher:

- "Ask" in the toolbar of a notebook adds a question about the notebook, and the same icon in the toolbar of a cell adds one about that cell.
- "Ask About This File" is in the menu of a data file in the file browser. It opens the notebook with the name of the file, or a new one, and adds the code that reads the file.
- "Ask about data" in the launcher opens a new notebook with an empty question.

<kbd>Shift</kbd>+<kbd>Enter</kbd> or the Run button sends the question to the agent in the chat of the notebook. When the agent asks for permission, you can answer below the question. A question that you send while the agent works waits for its turn, even when you reload the page, and you can cancel it. An agent cannot write its answer while JupyterLab is closed. The question then tells you so when you open JupyterLab again, with "Ask again" beside it.

You can go back to the agent from every answer:

- The field under "Change" takes an assumption in your own words. It reads "Something else?", or "Not right?" when the agent gave no other option.
- "Edit the question" asks another question in place of this one.
- When the code of an answer fails, "Ask Claude to correct it" sends the code and its error. The button has the name of your agent.
- When someone disputes an answer, "Ask Claude to check it" sends every dispute that you have not resolved.
- An agent can suggest a change to one of your cells. You see the lines that differ, and the cell changes only when you accept.
- "Put in the Notebook", in the right-click menu of a message in the chat, adds the message of an agent to the notebook.

## Connect an agent in a terminal

The agents in Jupyter AI's chat have the tools without a command. Your own agent can use them too. Start JupyterLab, and agents find the tools at `http://localhost:3001/mcp`. These commands connect an agent once, for all your folders:

| Agent | Command |
|--|--|
| Claude Code | `claude mcp add --scope user --transport http jupyter http://localhost:3001/mcp` |
| Codex | `codex mcp add jupyter --url http://localhost:3001/mcp` |
| Gemini CLI | `gemini mcp add --scope user --transport http jupyter http://localhost:3001/mcp` |

Any other agent that connects to MCP servers over HTTP can use the same address. With two JupyterLabs, use `python -m jupyter_server_mcp.proxy` as the command of the server: it picks the JupyterLab whose folder the agent works in.

Open a notebook, load your data, and ask a question about it in the agent.

## What the agent gets

| Tool | What it does |
|--|--|
| `answer_in_notebook` | Writes a question, up to three assumptions and code cells, runs them, and returns their output, charts and errors |
| `read_answers` | Lists the answers in a notebook, open or closed, with what you changed since |
| `split_question` | Splits a question into tasks for subagents, as cells of the notebook or as a notebook for each |
| `next_task`, `finish_task` | Give a task to an agent, and keep what it found |
| `tell_others` | Writes to the agents of the other tasks, and returns what they wrote |
| `show_differences` | Shows you where the agents of a question chose differently |
| `dispute_answer` | Disputes an answer of someone else, below the answer |
| `suggest_change` | Suggests other code for a cell, which you accept or reject |
| `try_code` | Runs code without writing it in the notebook. In Python and R, it works on copies of your variables |

The tools work in Python, R and other kernels. Subagents can work in the notebook with the question only with a Python kernel. While you type in the notebook, a new answer does not move the page.

## What is in the notebook

An answer is a Markdown cell with the question and the assumptions, and the code cells below it. HTML comments in the Markdown hold the other options and the evidence that JupyterLab shows. GitHub and nbconvert hide comments, so the notebook reads the same there:

```markdown
### How long do children wait?

<!-- answer visits-1 -->

**Assumes:**

- the typical wait is the mean
  <!-- or: the typical wait is the median
  - wait.mean()
  + wait.median()
  -->
  <!-- evidence: is the longest wait in minutes
  wait.max()
  -->
```

<details>
<summary>All comments and what they hold</summary>

| Comment | What it holds |
|--|--|
| `answer` | The ID of the answer in this notebook, the agent that wrote it, and where the question was asked |
| `task` | The name of the task that the cells below it belong to, its question, and the agent that wrote it |
| `findings of` | Marks the cell with the findings of the tasks |
| `or` | Another option in words, and the lines of code that it takes out (`-`) and puts in (`+`) |
| `now` | Marks the option that you chose, with the lines of code that it changes |
| `was` | The words of the assumption as the agent wrote them, when you chose another option |
| `evidence` | Code that can show that the assumption is wrong |
| `holds when` | An expression that is false when the data contradict the assumption. You then see an orange dot and "Keep it anyway" |
| `fact` | What the evidence gave, in the parentheses after the assumption. `fact against` when the data contradict it, `fact unchecked` when the evidence failed, and `kept` when you keep the assumption |
| `tasks in` | The folder with a notebook for each task, and the names of the tasks |
| `tasks below, table` | The name of the table with the findings, and the names of the tasks, when they are cells of this notebook |
| `instructions` | What to do in every task of the question |
| `setup` | The code that runs first in every task |
| `dispute` | Marks the line where an agent disputes the answer, and whether the dispute is resolved |
| `from` | On a link, the answer that this answer builds on |

</details>

You can edit this text, move the lines, or type an answer like this by hand, without an agent. The metadata of the cells holds the rest: the output of the evidence, when code ran, questions that have no answer yet, and for a question that is split into tasks the findings, the messages and what you decided about them. The findings and the messages are also in the text of a cell.

<details>
<summary>All metadata and what it holds</summary>

| Key | What it holds |
|--|--|
| `groundwork` | For a question that has no answer yet, its ID and the cell that it is about. For a code cell, the ID of its answer and a hash of the code as the agent wrote it |
| `groundwork:run` | For a code cell, a hash of the code that gave the output, a hash of the output, and when the code ran. `sent` is the code that a page sent to the kernel, until a page sees its end, with `on_server` when the Jupyter server runs it |
| `groundwork:suggestion` | The code that an agent suggests for this cell, and why |
| `groundwork:cell_id` | The ID of this cell. When the cell itself has another ID, it is a copy |
| `groundwork:written` | Hashes of the text as the agent wrote it. They show whether you changed it |
| `groundwork:sent` | When you sent the question, which agent got it, and how its work ended when it gave no answer |
| `groundwork:words` | What the agent answered in the chat |
| `groundwork:undecided` | The assumptions that you choose before the code runs |
| `groundwork:evidence:` and a hash of the code | The output of the evidence |
| `groundwork:late_evidence` | Hashes of the evidence that runs after the answer, because it needs one of its variables |
| `groundwork:code_stopped`, `groundwork:failed_cell` | Why the code did not run to its end, and the ID of the cell that failed |
| `groundwork:dismissed_questions` | The questions of Whybook that you dismissed |
| `groundwork:task:` and the name of the task | Its state, its agent, its finding and what you decided about it. A task that no agent has taken has no key |
| `groundwork:dispute:` and an ID | A dispute about the finding of a task that has its own notebook, and the agent that wrote it |
| `groundwork:double_check` | The findings that an agent compared with the output of their code, those that it disputed, and its name once it has finished |
| `groundwork:message:` and an ID | A message to the agents of the tasks, when it was written, and the task that it comes from. Your own messages have no task |
| `groundwork:differences` | What the agents of the tasks chose differently |
| `groundwork:task_limit` | How many tasks agents can start. The others wait for you |
| `groundwork:tasks_stopped`, `groundwork:note` | That you stopped the work on the tasks, and what you wrote for the agents that start later |

In the chat of the notebook, the message of a question has `groundwork` in its metadata too: the ID of the question or the answer, your words, how many findings to double-check, and when the agent started and ended.

</details>

Tasks that are cells of the notebook are between their question and the cell with the findings. Each has a heading with its name, and its first cell is the code that sets up every task.

## With Whybook

Whybook Groundwork works on its own. When [Whybook](https://github.com/openteams-ai/whybook) is installed too, it shows each answer under its question, with the assumptions below the result, and shows where the data or other agents disagree with them. To run the cells of a task from Whybook, keep the notebook open too, because the notebook gives each task its own variables.

## Limits

- **An agent can still change your data.** The code of an answer runs in your kernel, like a cell that you run yourself. When the agent asks for permission first, as Claude does, "Show the code" has all of it. OpenCode [does not ask](https://opencode.ai/docs/permissions) unless you change its settings, and no agent asks again after "Always Allow".
- **With Claude or Codex, your question, the code and all that the code prints go to the company that runs the model.** For data that must not leave your computer, use an agent such as OpenCode with [a model that runs on it](https://jupyter-ai.readthedocs.io/en/latest/users/index.html).
- **The list holds only what the agent named.** An answer has at most three assumptions, and the agent chooses them. An assumption that it did not notice is not in the list.
- Do not use the tool server on a computer that you share with people you do not trust. It listens on `localhost` without a password, so any account on that computer can run code in your kernels through it.
- To write an answer, the notebook has to be open in JupyterLab in a browser, or the agent has to name its file while JupyterLab is open. When you reload or close the page, the agent waits up to 30 seconds for it. In Jupyter Notebook, only a notebook that a page shows can have a question that is split into tasks.
- **Tasks in your notebook share its kernel.** Files, the working folder, the settings of libraries and NumPy's random numbers are the same for all tasks and for you, except the settings of matplotlib. A task gets the same copies of your variables as code that an agent tries.

<details>
<summary>More about copies, kernels and restarts</summary>

- **Not everything has a copy when an agent tries code or collects evidence.** In Python, your tables, arrays, lists, dictionaries and the objects of your own classes have one. Files, database connections and the objects of libraries, such as a model, do not. A method of a class, or a function with a decorator such as `@cache`, still changes a table that it finds by its name. In R, environments, R6 objects and the tables of data.table have no copy. In other languages, no variable has one.
- An array above 200 MB is not copied, and neither is a table above 200 MB with pandas 2. Code that an agent tries reads them, and stops with an error when it changes them.
- Tasks in your notebook run at the same time, but Python computes one step at a time. The agents do not wait for each other, while long computations are faster in notebooks. With ipykernel 6 or older, the tasks run one after another and between your cells.
- The button that interrupts the kernel stops the code of the tasks too, once the function of a library that runs at that moment ends.
- "Run All Cells" gives each task its own variables. A program that runs the notebook without this extension, such as papermill, does not: when a task changes a table there, the cells below it get the changed table.
- After a restart of the kernel, a new answer first runs the cells above it. When one of the answers above failed before, only its cells above the error run, unless the new answer builds on it. When a cell above fails, "Run only this answer" goes on without it.
- The mark for a cell above that ran later compares the numbers in the brackets beside the cells. A new kernel counts from 1 again, so after a restart the mark can be missing or wrong until all cells have run.
- **Code from someone else can be hidden.** A notebook can hide code in folded cells, below closed headings, in the cells of tasks, and in comments with evidence, other options and the setup of tasks. When such code is new to this browser, Groundwork does not run it before the page has shown it. The same is true for all code of a new notebook until you have looked at its tab. When an answer is new to this browser, a line shows at the top, and agents cannot work on its tasks. "Trust Notebook" lets all of this code run, and "Run All Cells" runs every cell. This helps you to see the code, but it does not make a harmful notebook safe. Read a notebook from someone you do not know before you let an agent work in it.
- When you choose another option in one answer, the answers that build on it do not run again on their own. A line below the answer counts them, and "Run them again" runs them.

</details>

## Settings

You can change each default in Settings → Settings Editor → Whybook Groundwork:

| Setting | Default | Other choices |
|--|--|--|
| When an agent has to assume something | Go on and tell me | Ask me first, with or without the usual choice marked |
| Fold the code of an answer | On | Off |
| Show the answer in large text | On | Off |
| Scroll to a new answer | On | Show only a button, "New answer below" |
| Mark an answer when a cell above it ran later | Off | On: the answer has a line with "Run again", even when the cell above ran again without a change |
| Tasks of subagents | Tiles | A list, with the finding of each task |
| Where subagents work | The agent decides | Always in the notebook with the question, or always in a notebook for each task |
| Tasks that subagents do first | 5 | 0 to 100. With 0, all tasks start |
| Subagents can write to each other | On | Off: each subagent works on its own |
| Tasks that run code at the same time | 4 | 1 to 64 |
| Tell the agent what you changed | With your next message | Off |
| Mark questions that need you in the table of contents | On | Off |
| Show agents and answers in the side bar | On | Off |
| Show "Ask about data" in the launcher | On | Off |

Which agent answers, and what it may do without asking you, is set in Jupyter AI and in the agent.

## Future directions for Jupyter

Currently, Groundwork implements a question as a Markdown cell and draws the tiles of its tasks inside it. This is a workaround. The natural place for a question to agents is a prompt cell, with the answer and the list of agents as its output:

![Mockup of a notebook with a prompt cell below a code cell. The cell is marked "Ask" and has the question "Does the paper's GDP agree with the World Bank?". Its output is an answer of two lines and the tiles of 83 countries, of which 11 are orange, because they need a look.](screenshots/prompt-cell-mockup.png)

*Mockup of a prompt cell, which JupyterLab does not have yet. The question and the tiles are from the 83 subagents above, after a person checked four of the findings.*

As an output, the list could also open in a tab of its own, next to the notebook. The findings would not need a separate cell for people without this extension.

Only code cells have an output today. In our trial with a code cell, "Run All Cells" sent the question to the kernel as code: an error replaced the tiles, and the cells below did not run. Three changes in Jupyter would help:

- JupyterLab could let an extension add its own kind of cell, and decide what happens when you run it ([jupyterlab#1937](https://github.com/jupyterlab/jupyterlab/issues/1937)).
- "Run All Cells" could skip cells with the tag `skip-execution`, as nbclient does ([jupyterlab#12323](https://github.com/jupyterlab/jupyterlab/issues/12323)). This smaller change would already keep a question away from the kernel.
- The Jupyter server could run the cells of a notebook ([JEP 158](https://github.com/jupyter/enhancement-proposals/pull/158)). The output of an agent's code would then be in the notebook even when you closed JupyterLab while it ran.

## Development

```bash
pip install -e ".[dev,test]"
jlpm build
jlpm test
pytest
```

The browser tests are in `ui-tests/`:

```bash
cd ui-tests
jlpm install
jlpm playwright install chromium --only-shell
jlpm test
```

## License

Apache-2.0
