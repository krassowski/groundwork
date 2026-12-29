# Security policy

Only the latest release receives security fixes.

## Report a vulnerability

Please do not open a public issue for a vulnerability. [Report it privately on GitHub](https://github.com/krassowski/groundwork/security/advisories/new) instead, and include:

- the versions of Whybook Groundwork, JupyterLab, Jupyter AI and Python
- the agent that you used
- the steps to reproduce the problem
- what an attacker could do with it

## Scope

This policy covers Whybook Groundwork itself: its JupyterLab extension, its server extension, the tools it gives to agents, and the code it runs in the kernel. For example, report a notebook that runs code as soon as you open it, or a suggestion from an agent that changes a cell before you accept it.

These are [known limits](../README.md#limits), so you do not need to report them:

- Other users of the same computer can call the tools, because Jupyter AI's tool server has no authentication ([jupyter-server-mcp#25](https://github.com/jupyter-ai-contrib/jupyter-server-mcp/issues/25)).
- An agent that you allow to run code can change your files and data.

Report vulnerabilities in JupyterLab, Jupyter Server, Jupyter AI or a kernel to [Project Jupyter](https://jupyter.org/security). Report vulnerabilities in an agent, such as Claude Code or Codex, to its developers.

## After a report

Once we confirm a vulnerability, we fix it in a new release and publish a GitHub security advisory. We credit you unless you prefer otherwise. Response times are best effort.
