# Changelog

## Unreleased

### Added

- Assumptions about scaling, such as whether each variable counts the same, have an icon of their own, `scale`.
- Assumptions about cut-offs and limits, such as an error of at most 10%, have an icon of their own, `threshold`.
- The assumptions that all tasks of a question share can have icons too.
- The View menu has the panel "Agents and Answers".
- Claude Code, Codex and Pi no longer need Node.js: use `pip install "whybook-groundwork[claude]"`, `[codex]` or `[pi]`.

### Changed

- Subagents now start on all tasks of a question. In 0.1.0, when there were more than 10 tasks, they did the first 5 and waited for you to start the rest.
- To check a few findings first, set "Number of tasks to do first" to a number such as 5. The other tasks then start after 30 seconds, unless you pause them.
- The kernel of a task that has its own notebook now stays for 60 minutes without work. In 0.1.0, it shut down after one minute. "Minutes before an idle kernel of a task shuts down" changes this.
- When you open the notebook of a task, the variables of its subagent are now there. In 0.1.0, the kernel shut down when you opened it.
- The tiles of tasks now have icons, such as two checks for a finding that you checked. In 0.1.0, they had characters.
- A stuck task is now red, with an icon of its own. In 0.1.0, it was orange like a finding that needs a look.
- In the table of contents, a question with a stuck task now has a red dot. In 0.1.0, the dot was orange.
- The icon `rule` of an assumption is now called `regulation`. An assumption with the old name shows a bullet.

### Fixed

- In Jupyter Notebook 7, "Ask About This File" opened a notebook without a question.
- In Jupyter Notebook 7, a link to an answer in another notebook did not scroll to the answer.
- In Jupyter Notebook 7, "Use in all" did not change the answers of other notebooks.
- "Need a look" above the tiles also counted the tasks that are stuck. The new button "Stuck" shows these.
- The tooltips of the icons `filter`, `average` and `sample` were wrong for some assumptions, such as "What is left out" for rows that the answer keeps.

## 0.1.0

- First release on PyPI, for JupyterLab 4.6.7 or later and Jupyter AI 3.3 or later.
