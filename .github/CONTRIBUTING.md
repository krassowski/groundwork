# Contributing to Whybook Groundwork

## Report a problem or propose a change

Please [open an issue](https://github.com/krassowski/groundwork/issues/new/choose) to report a bug or ask a question.

Pull requests are welcome. For anything bigger than a bug fix, please open an issue first.

## Report a security problem

Please report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Set up a checkout

The server extension and the tools for agents are in `whybook_groundwork/`, and the frontend extension is in `src/`. You need Python 3.11 or later and the latest LTS version of [Node.js](https://nodejs.org/en/download). From a clone of this repository:

```bash
pip install --editable ".[chat]" --group dev
jupyter-builder develop . --overwrite
jlpm build
pre-commit install
```

`jlpm` is the version of yarn that JupyterLab installs. Run `jlpm build` again after each change to the TypeScript source, or keep `jlpm watch` running beside `jupyter lab`. Then reload the page. After a change to the Python source, start JupyterLab again.

## Run the tests and the linters

- `pytest` from the root runs the Python tests.
- `jlpm test` runs the Jest tests.
- `jlpm lint:check` runs stylelint, prettier and ESLint on every file, as CI does. ESLint reads the types of the browser tests from `ui-tests/node_modules`, so run `jlpm install` in `ui-tests/` first.

To run the browser tests, which start their own JupyterLab:

```bash
cd ui-tests
jlpm install
jlpm playwright install chromium --only-shell
jlpm test
```

To run them in Jupyter Notebook, install `notebook` and set `UI_TEST_APP`:

```bash
UI_TEST_APP=notebook jlpm test
```

The pre-commit hook runs the linters on the files that you commit. If it fixes a file, stage that file and commit again.

## Before you open a pull request

- Tests must not call an AI model. In the browser tests, use `ui-tests/agent.py` to call the tools as an agent would.
- The tools for agents and their descriptions are in `whybook_groundwork/tools.py`. If you add a tool, list it in the [reference](../docs/reference.md).
- If you change the comments or the metadata that Groundwork writes in a notebook, update the [reference](../docs/reference.md). Notebooks from earlier releases must still work.
