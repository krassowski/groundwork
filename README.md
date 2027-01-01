# Whybook Groundwork

[![Build](https://github.com/krassowski/groundwork/actions/workflows/build.yml/badge.svg)](https://github.com/krassowski/groundwork/actions/workflows/build.yml)
[![PyPI](https://img.shields.io/pypi/v/whybook-groundwork)](https://pypi.org/project/whybook-groundwork/)
[![Binder](https://mybinder.org/badge_logo.svg)](https://mybinder.org/v2/gh/krassowski/groundwork/main?urlpath=lab/tree/examples/congestion-charge/crashes.ipynb)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/krassowski/groundwork/blob/main/LICENSE)

Start your analysis in Jupyter with one AI agent or hundreds, then change what they assumed and see if the result holds.

You type a question in a notebook. An agent that you already use, such as Claude Code, Codex or OpenCode, writes the answer as cells, with its assumptions above the result. Pick another option for an assumption, and the code runs again without the agent. For a large question, the agent can start many subagents, and you check their findings in one place.

Whybook Groundwork is an extension of JupyterLab and Jupyter Notebook 7. Your agent connects to it through [Jupyter AI](https://github.com/jupyterlab/jupyter-ai) or from a terminal. You do not need [Whybook](https://github.com/openteams-ai/whybook) to use it.

![A person asks about the file crashes.csv, an agent answers in the notebook, and another option for an assumption changes the answer.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/ask-a-question.gif)

*Did New York's congestion charge make the toll zone safer? The answer depends on what you compare the zone with. Answer by Opus 5.6, on [the city's open data](https://data.cityofnewyork.us/Public-Safety/Motor-Vehicle-Collisions-Crashes/h9gi-nx95).*

## Install

```bash
pip install "whybook-groundwork[claude]"  # Claude Code
pip install "whybook-groundwork[codex]"   # Codex
pip install "whybook-groundwork[pi]"      # Pi
pip install "whybook-groundwork[chat]"    # OpenCode, Copilot, Goose and others
```

Requirements:

- Python 3.11 or later
- JupyterLab 4.6.7 or later (4.x), or Jupyter Notebook 7.6.6 or later (7.x)
- Jupyter AI 3.3 or later (3.x)
- A kernel, such as Python or R

Install the agent itself too, and sign in to it in a terminal. The [documentation of Jupyter AI](https://jupyter-ai.readthedocs.io/) lists all agents.

Then ask your first question:

1. Start JupyterLab or Jupyter Notebook, right-click a data file in the file browser, and choose "Ask About This File".
2. Type a question in the notebook that opens, and press <kbd>Shift</kbd>+<kbd>Enter</kbd>.

For [an agent in a terminal](#connect-an-agent-in-a-terminal), `pip install whybook-groundwork` is enough.

## Change what an answer assumes

![An answer assumes that the income data of Uzbekistan are wrong. The other option for this assumption changes the income loss from 26% to 61%.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/change-an-assumption.gif)

*Under very high emissions, warming costs 61% of income by 2099 with the data of [a study from 2024](https://www.nature.com/articles/s41586-024-07219-0), and 26% without Uzbekistan, whose data [were wrong](https://www.nature.com/articles/s41586-025-09320-4). The study was [retracted](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12711553/) in December 2025. Answer by Sonnet 5.6.*

- "Change" lists the other options. Pick one, and the code runs again. <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes it.
- When the data can prove an assumption wrong, a cell above the answer checks it. Its numbers are also beside the assumption, with an orange dot when the data disagree.

## Many agents on one question

Your agent can split a question into tasks, such as one for each country, and start a subagent for each. Every task has a tile:

![83 tiles, one for each country, fill in while subagents work. 15 of them turn orange. An agent then marks three of these as critical, and a click on Uzbekistan shows its finding and its chart.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/many-agents.gif)

*83 subagents (Haiku 5.5) compared the GDP data of the same study with the World Bank's, one country each. Another agent (Sonnet 5.6) then tested how much each of the 15 findings changes the result, and marked three as critical. The data of a marked country can still be right. The recording is sped up.*

- Each subagent uses your plan or credit. All tasks start by default, but you can check a few findings first. Two settings in Settings → Settings Editor → Whybook Groundwork control this:
  - "Number of tasks to do first" is not limited by default (value 0). With 5, a question with more than 10 tasks starts with 5 of them.
  - "Seconds before the other tasks start" is how long you have to pause the others after these findings. The default is 30. With 0, they wait until you start them.<br><img src="https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/first-tasks.png" width="560" alt="5 of 83 tasks are done. The line below says that the other 78 tasks start in 24 s, with the buttons Start now and Pause.">
- When all tasks are done, an agent marks the findings that change a result as critical, and those that change none as notes. Click a tile to see a finding with its code and chart, then agree with it, correct it, or have it done again.
- The menu above the tiles can ask one agent to check every finding against the output of its code.
- "Stop all agents" keeps the findings that are done. You can start the other tasks later.
- When a subagent is stuck, the reason is above the tiles, and you can let another one take its task.
- All findings are also in a table, so the next answer can use them.

Short tasks run in cells of your notebook, and longer ones get a notebook each. The agent chooses, unless you choose in the settings. You can run your own cells while the agents work.

A task can also be a whole analysis:

![Four tiles, one for each layer of data. A click opens the notebook of one subagent, and then one answer combines the four findings.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/longer-work.gif)

*Four subagents (Opus 5) each prepared one layer of data on 60 cancer cell lines, the NCI-60 panel: RNA, protein, DNA methylation and copy number. The answer combines them: the RNA level of one gene, SLFN11, explains 39% of the variation in the response to the drug topotecan, and the methylation and copy number of the gene add nothing to it.*

## When agents disagree

![Buttons name the four choices that 23 subagents made. The person asks for one choice in all countries, and the estimate that builds on them runs again.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/agents-disagree.gif)

*23 subagents (Haiku 5.5) repaired the GDP data of the same study, one country each, and chose four different rules for the same kind of fault. The recording is sped up and cut.*

- When subagents chose differently, you see each choice, and one click asks for the same one in all tasks.
- An agent can dispute the answer of another agent, and you resolve the dispute.
- An answer is marked as out of date when an answer that it builds on changes, even in another notebook.

## What agents tell each other

![A row for each subagent, and a line from each message to the subagents that used it. A click on an orange line shows both messages, and the person asks Germany to do its task again.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/agents-messages.gif)

*23 subagents (Haiku 5.5) wrote to each other about the faults that they found. A line goes from a message to a subagent that used it. An orange line goes to one that then chose differently. The recording is sped up and cut.*

- "Show the agents over time", above the tiles, opens the tab "Agents". You can open it while the subagents work, even before the first message.
- Click a line to compare what the two subagents did. You can ask one of them to do as the other did.
- When a message is wrong, say so, and the subagents that used it do their tasks again.
- Click the name of a subagent to write to it.
- Point at a subagent to stop or resume it. You can also stop all of them.

The robot icon in the left side bar opens a list of your questions, their agents, and the answers of all notebooks in the folder. In Jupyter Notebook, choose View → Agents and Answers.

## Ask from the notebook

- "Ask" in the toolbar of a notebook or of a cell adds a question about it.
- "Ask About This Cell", in the right-click menu of a cell, does the same.
- "Ask About This File", in the right-click menu of a data file, opens a notebook with the file loaded.
- "Ask about data" in the launcher of JupyterLab opens a new notebook with an empty question.

When the agent asks for permission, you can answer below the question. Keep JupyterLab open until the answer is there, because an agent cannot write it while JupyterLab is closed.

To follow up on an answer:

- Type your own assumption under "Change".
- Click "Edit the question" to replace the question.
- When the code fails, click "Ask Claude to correct it" (the button has the name of your agent).
- Right-click a message in the chat, and choose "Put in the Notebook".

An agent can also suggest a change to one of your cells. The cell changes only when you accept.

## Connect an agent in a terminal

Agents in Jupyter AI's chat need no setup. For an agent in a terminal, run one command, once for all your folders:

| Agent | Command |
|--|--|
| Claude Code | `claude mcp add --scope user --transport http jupyter http://localhost:3001/mcp` |
| Codex | `codex mcp add jupyter --url http://localhost:3001/mcp` |
| Gemini CLI | `gemini mcp add --scope user --transport http jupyter http://localhost:3001/mcp` |

Other agents can connect to the same address, as an MCP server over HTTP. If you run two JupyterLabs, use `python -m jupyter_server_mcp.proxy` as the command of the server: it picks the one whose folder the agent works in.

Then start JupyterLab, open a notebook, and ask your agent about it.

The [reference](https://github.com/krassowski/groundwork/blob/main/docs/reference.md) lists the tools that agents get, and what each one does.

## What is in the notebook

An answer is a Markdown cell with the question and the assumptions, and the cells below it: code, and Markdown cells for longer explanations. The other options are in HTML comments, so the notebook is readable without this extension:

```markdown
### How long do children wait?

<!-- answer visits-1 -->

**Assumes:**

- All waits are in minutes
  <!-- or: Waits below 1 are in hours
  - wait = visits["wait"]
  + wait = visits["wait"].where(visits["wait"] >= 1, visits["wait"] * 60)
  -->
```

A code cell checks each assumption that the data can decide:

```python
low = (visits["wait"] < 1).sum()
f"All waits are in minutes: {low == 0} ({low} of {len(visits)} waits are below 1)"
```

It shows:

```
'All waits are in minutes: False (101 of 400 waits are below 1)'
```

You can edit this text, or type an answer like this by hand. The [reference](https://github.com/krassowski/groundwork/blob/main/docs/reference.md) lists all comments and metadata.

## With Whybook

[Whybook](https://github.com/openteams-ai/whybook) shows these answers too, with the assumptions below the result. It marks the assumptions that the data or other agents contradict.

## Limits

- **In an ordinary kernel, an agent can change your data.** Its code runs in your kernel, like your own cells. We recommend [a sandboxed kernel](https://github.com/krassowski/groundwork/blob/main/docs/reference.md#a-sandboxed-kernel), made with [kernel-sandbox](https://github.com/jupyter-ai-contrib/kernel-sandbox), which can change files only in the folder of the notebook. Keep your data in another folder, and let the kernel read it but not change it. The sandbox does not cover the agent's own file and shell tools, so limit those in the settings of the agent.
- **Not every agent asks before it runs code.** Claude Code usually starts in auto mode, where another model checks its actions instead of you. To let it ask you, [set its default mode](https://code.claude.com/docs/en/permission-modes) to `"default"`. When an agent asks, "Show the code" shows all of it. OpenCode [does not ask](https://opencode.ai/docs/permissions) unless you change its settings.
- **Your data can leave your computer.** With Claude Code or Codex, your question, the code and its output go to the company that runs the model. OpenCode can use [a model on your computer](https://jupyter-ai.readthedocs.io/en/latest/users/index.html) instead.
- **An answer can miss an assumption.** The agent chooses them, and lists at most three.
- **Do not use it on a computer that you share with people you do not trust.** The tools listen on `localhost` without a password, so any account on that computer can run code in your kernels.
- **Tasks in your notebook share its kernel.** Each task starts with copies of your variables, but it can still change files, the settings of libraries and [some of your objects](https://github.com/krassowski/groundwork/blob/main/docs/reference.md#copies-of-variables).
- **Groundwork does not check code.** Read a notebook from someone else before you run it or let an agent work in it. Run code that you do not trust only in a sandboxed kernel.

The [reference](https://github.com/krassowski/groundwork/blob/main/docs/reference.md) has the details of copies, kernels and restarts.

## Settings

You can change the defaults in Settings → Settings Editor → Whybook Groundwork. For example, agents can ask you before they assume something, and you can set how many tasks run first and where subagents work.

What an agent may do without asking you is set in Jupyter AI and in the agent.

## Future directions for Jupyter

Currently, Groundwork implements a question as a Markdown cell and draws the tiles of its tasks inside it. This is a workaround. The natural place for a question to agents is a prompt cell, with the answer and the list of agents as its output:

![Mockup of a prompt cell with a question. Its output is a short answer and the tiles of 83 countries.](https://raw.githubusercontent.com/krassowski/groundwork/main/docs/images/prompt-cell-mockup.png)

*Mockup. JupyterLab does not have prompt cells yet.*

Only code cells have an output today, and "Run All Cells" sends their text to the kernel, so a question there ends in an error. Three changes in Jupyter would help:

- Extensions could add their own kinds of cells ([jupyterlab#1937](https://github.com/jupyterlab/jupyterlab/issues/1937)).
- "Run All Cells" could skip cells with the tag `skip-execution`, as nbclient does ([jupyterlab#12323](https://github.com/jupyterlab/jupyterlab/issues/12323)).
- The Jupyter server could run the cells, so that the output is saved even when JupyterLab is closed ([JEP 158](https://github.com/jupyter/enhancement-proposals/pull/158)).

## Development

[CONTRIBUTING.md](https://github.com/krassowski/groundwork/blob/main/.github/CONTRIBUTING.md) says how to set up a checkout, run the tests and propose a change.

## License

Apache-2.0. The icons of assumptions are [Material Icons](https://fonts.google.com/icons?icon.set=Material+Icons) by Google, under the same license, from [@mui/icons-material](https://www.npmjs.com/package/@mui/icons-material) (MIT).
