"""An agent in a terminal, which calls one tool: python agent.py <tool> <arguments as JSON>"""

import asyncio
import json
import os
import sys

from fastmcp import Client


async def main(tool: str, arguments: str) -> None:
    port = os.environ.get("UI_TEST_MCP_PORT", "8878")
    async with Client(f"http://localhost:{port}/mcp") as client:
        result = await client.call_tool(tool, json.loads(arguments))
        print(result.content[0].text)


asyncio.run(main(*sys.argv[1:]))
