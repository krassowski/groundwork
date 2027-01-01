# Changelog

## 0.3.1

### Added

- Right-click the tile of a task, or an agent in the "Agents" list or in the tab "Agents", to stop it, to resume it, or to let another agent take its task.
- Right-click a cell and choose "Ask About This Cell" to ask about it.

### Fixed

- The page no longer jumps after you open the finding of another task. Its height now changes smoothly.
- In the list of findings that need a look, a click on a finding below the open one no longer moves it out of view.
- After a click on "Ask", the new cell no longer looks like an empty Markdown cell for a moment.

## 0.3.0

### Added

- When all tasks are done, the agent marks the findings that change a result as critical, and those that change none as notes. A sentence above the tiles says what the critical findings change.

### Changed

- Answers from an agent now have an "AI" label. Hover over it to see the name of the agent.
- Each assumption that the data can check now has its own cell of code.

### Fixed

- In a window of at most 760 pixels, the folded code of an answer had a wide empty margin, and the number of an output had a line of its own.

## 0.2.0

### Added

- Assumptions about scaling, such as whether each variable counts the same, have an icon of their own, `scale`.
- Assumptions about cut-offs and limits, such as an error of at most 10%, have an icon of their own, `threshold`.
- The assumptions that all tasks of a question share can have icons too.
- The View menu has the panel "Agents and Answers".
- Claude Code, Codex and Pi no longer need Node.js: use `pip install "whybook-groundwork[claude]"`, `[codex]` or `[pi]`.

### Changed

- Subagents now start on all tasks of a question. In 0.1.0, when there were more than 10 tasks, they did the first 5 and waited for you to start the rest.
- To check a few findings first, set "Number of tasks to do first" to a number such as 5. The other tasks then start after 30 seconds, unless you pause them.
- The kernel of a task that has its own notebook now stays for 60 minutes without work. "Minutes before an idle kernel of a task shuts down" changes this.
- When you open the notebook of a task, the variables of its subagent are now there.
- The tiles of tasks now have icons, such as two checks for a finding that you checked.
- A stuck task is now red, with an icon of its own. In 0.1.0, it was orange like a finding that needs a look.
- In the table of contents, a question with a stuck task now has a red dot too.
- The icon `rule` of an assumption is now called `regulation`. An assumption with the old name shows a bullet.

### Fixed

- In Jupyter Notebook 7:
  - "Ask About This File" opened a notebook without a question,
  - a link to an answer in another notebook did not scroll to the answer,
  - "Use in all" did not change the answers of other notebooks.
- "Need a look" above the tiles also counted the tasks that are stuck. The new button "Stuck" shows these.
- The tooltips of the icons `filter`, `average` and `sample` were wrong for some assumptions, such as "What is left out" for rows that the answer keeps.

## 0.1.0

- First release on PyPI, for JupyterLab 4.6.7 or later and Jupyter AI 3.3 or later.
