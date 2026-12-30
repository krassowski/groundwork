# Changelog

## Unreleased

### Added

- Assumptions about scaling, such as whether each variable counts the same, have an icon of their own, `scale`.

### Changed

- Subagents now start on all tasks of a question. In 0.1.0, when there were more than 10 tasks, they did the first 5 and waited for you to start the rest.
- To check a few findings first, set "Number of tasks to do first" to a number such as 5. The other tasks then start after 30 seconds, unless you pause them.
- The icon `rule` of an assumption is now called `law`. An assumption with the old name shows a bullet.

## 0.1.0

- First release on PyPI, for JupyterLab 4.6.7 or later and Jupyter AI 3.3 or later.
