"""Notes in a chat of Jupyter AI on what became of each question from a notebook.

A page that opens later, or after a reload, finds them with the message of the question.
"""

import asyncio
import time
from dataclasses import replace
from typing import Any

NOTES_KEY = "whybook_groundwork_notes"

# The names that jupyter-ai-persona-manager gives to its event and to the headers of a tool call.
STATE_EVENT = "https://schema.jupyter.org/jupyter_ai_persona_manager/persona_state/v1"
CHAT_HEADER = "x-jupyter-chat-id"
AGENT_HEADER = "x-jupyterai-persona-id"

# In seconds. An agent can miss a stop that comes before it has started.
START_TIME = 1


class QuestionNotes:
    def __init__(self, settings: dict[str, Any]):
        self._settings = settings
        # The message that each agent works on, and when the agent started.
        self._started: dict[tuple[str, str], tuple[str, float]] = {}

    async def on_state(self, logger: Any, schema_id: str, data: dict[str, Any]) -> None:
        """Listens to the event of Jupyter AI, which gives an agent one message at a time."""
        key = data["chat_id"], data["persona_id"]
        agent = self._agent(*key)
        if agent is None or "processing" not in data:
            return
        message = agent.processing_message if data["processing"] else None
        if key in self._started:
            if message is not None and message.id == self._started[key][0]:
                # Jupyter AI repeats the state for each page that opens the chat.
                return
            self._note_end(agent, *self._started.pop(key))
        if message is None or _note_of(message) is None:
            return
        self._started[key] = message.id, time.time()
        current = agent.chat.get_message(message.id)
        if current is not None and current.deleted:
            await self._stop(agent, message)
        else:
            _write(agent.chat, message.id, state="working", at=self._started[key][1])

    async def _stop(self, agent: Any, message: Any) -> None:
        """The person cancelled the question while it waited, but Jupyter AI still gives it to the agent:

        https://github.com/jupyter-ai-contrib/jupyter-ai-persona-manager/issues/63
        """
        await asyncio.sleep(START_TIME)
        if agent.processing_message is message:
            await agent.cancel_response()

    def _note_end(self, agent: Any, message_id: str, started: float) -> None:
        messages = agent.chat.get_messages()
        replies = [each.id for each in messages if each.sender == agent.id and each.time >= started]
        _write(agent.chat, message_id, state="ended", replies=replies)

    def note_closed_page(self, headers: dict[str, str]) -> bool:
        """Call this when an agent needs a page and none is open. False when no question has this agent."""
        agent = self._agent(headers.get(CHAT_HEADER), headers.get(AGENT_HEADER))
        if agent is None or agent.processing_message is None:
            return False
        return _write(agent.chat, agent.processing_message.id, closed=True)

    def _agent(self, chat_id: str | None, agent_id: str | None) -> Any:
        manager = self._settings.get("jupyter-ai", {}).get("persona-managers", {}).get(chat_id)
        return manager.personas.get(agent_id) if manager else None


def _note_of(message: Any) -> dict[str, Any] | None:
    """The page adds the note with the ID of the question. Other messages of the chat have none."""
    note = (message.metadata or {}).get("groundwork")
    return note if isinstance(note, dict) else None


def _write(chat: Any, message_id: str, **changes: Any) -> bool:
    message = chat.get_message(message_id)
    note = message and _note_of(message)
    if note is None:
        return False
    metadata = {**message.metadata, "groundwork": {**note, **changes}}
    chat.update_message(replace(message, metadata=metadata))
    return True
