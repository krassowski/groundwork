"""Server configuration for the browser tests.

!! Never use this configuration in production because it
opens the server to the world and provide access to JupyterLab
JavaScript objects through the global window variable.
"""

import os
from pathlib import Path
from tempfile import mkdtemp

from jupyterlab.galata import configure_jupyter_server

configure_jupyter_server(c)  # noqa: F821

# A port of its own, because 3001 is where a person's own server offers its tools to agents.
c.MCPExtensionApp.mcp_port = int(os.environ.get("UI_TEST_MCP_PORT", "8878"))  # noqa: F821

# The folder has kernels/bash.
folders = [str(Path(__file__).parent), os.environ.get("JUPYTER_PATH")]
os.environ["JUPYTER_PATH"] = os.pathsep.join(filter(None, folders))

c.LabApp.user_settings_dir = mkdtemp(prefix="galata-settings-")  # noqa: F821

# Jupyter Notebook takes the folders of the settings and of the workspaces from both apps.
c.JupyterNotebookApp.expose_app_in_browser = True  # noqa: F821
c.JupyterNotebookApp.user_settings_dir = c.LabApp.user_settings_dir  # noqa: F821
c.JupyterNotebookApp.workspaces_dir = c.LabApp.workspaces_dir  # noqa: F821
