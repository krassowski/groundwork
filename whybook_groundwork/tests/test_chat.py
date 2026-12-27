import asyncio
from dataclasses import dataclass
from types import SimpleNamespace

import pytest

from whybook_groundwork import chat as chat_module
from whybook_groundwork.chat import AGENT_HEADER, CHAT_HEADER, NOTES_KEY, STATE_EVENT

HEADERS = {CHAT_HEADER: "chat-1", AGENT_HEADER: "codex"}


@dataclass
class Message:
    id: str
    sender: str
    time: float
    metadata: dict | None = None
    deleted: bool = False


class Chat:
    """Has the methods of a chat of jupyterlab-chat that the notes use."""

    def __init__(self):
        self._messages = {}

    def add(self, sender, metadata=None, deleted=False):
        message = Message(f"m{len(self._messages)}", sender, chat_module.time.time(), metadata, deleted)
        self.update_message(message)
        return message

    def ask(self, question, **more):
        return self.add("ana", {"to_persona": "codex", "groundwork": {"question": question}}, **more)

    def note(self, message):
        return self.get_message(message.id).metadata["groundwork"]

    def get_message(self, message_id):
        return self._messages.get(message_id)

    def get_messages(self):
        return list(self._messages.values())

    def update_message(self, message):
        self._messages[message.id] = message


class Agent:
    """Reports what it works on, as an agent of jupyter-ai-persona-manager does."""

    id = "codex"

    def __init__(self, chat, event_logger):
        self.chat = chat
        self.processing_message = None
        self.is_stopped = False
        self._event_logger = event_logger

    async def work_on(self, message):
        self.processing_message = message
        data = {"chat_id": "chat-1", "persona_id": self.id, "processing": message is not None}
        self._event_logger.emit(schema_id=STATE_EVENT, data=data)
        # The event logger starts its listeners as tasks.
        await asyncio.sleep(0.01)

    async def cancel_response(self):
        self.is_stopped = True


@pytest.fixture
def chat():
    return Chat()


@pytest.fixture
def agent(jp_serverapp, chat):
    agent = Agent(chat, jp_serverapp.event_logger)
    jp_serverapp.event_logger.register_event_schema(
        {"$id": STATE_EVENT, "version": "1", "title": "State", "type": "object", "properties": {}}
    )
    manager = SimpleNamespace(personas={agent.id: agent})
    jp_serverapp.web_app.settings["jupyter-ai"] = {"persona-managers": {"chat-1": manager}}
    return agent


@pytest.fixture
def notes(jp_serverapp):
    return jp_serverapp.web_app.settings[NOTES_KEY]


async def test_a_question_tells_that_its_agent_works(chat, agent):
    question = chat.ask("q1")
    await agent.work_on(question)
    assert chat.note(question)["state"] == "working"


async def test_a_question_keeps_what_the_page_sent_with_it(chat, agent):
    question = chat.ask("q1")
    await agent.work_on(question)
    assert chat.get_message(question.id).metadata["to_persona"] == "codex"
    assert chat.note(question)["question"] == "q1"


async def test_a_question_has_the_replies_of_its_agent(chat, agent):
    first, second = chat.ask("q1"), chat.ask("q2")
    await agent.work_on(first)
    chat.add("codex")
    await agent.work_on(second)
    replies = [chat.add("codex").id, chat.add("codex").id]
    chat.add("claude")
    await agent.work_on(None)
    assert chat.note(second)["replies"] == replies


async def test_a_question_ends_when_its_agent_has_finished(chat, agent):
    question = chat.ask("q1")
    await agent.work_on(question)
    await agent.work_on(None)
    assert chat.note(question)["state"] == "ended"


async def test_a_page_that_opens_the_chat_does_not_start_a_question_again(chat, agent):
    question = chat.ask("q1")
    await agent.work_on(question)
    before = chat.note(question)
    await agent.work_on(question)
    assert chat.note(question) == before


async def test_a_message_that_the_person_typed_gets_no_note(chat, agent):
    message = chat.add("ana", {"to_persona": "codex"})
    await agent.work_on(message)
    await agent.work_on(None)
    assert chat.get_message(message.id).metadata == {"to_persona": "codex"}


async def test_the_agent_does_not_answer_a_question_that_the_person_cancelled(chat, agent, monkeypatch):
    monkeypatch.setattr(chat_module, "START_TIME", 0)
    await agent.work_on(chat.ask("q1", deleted=True))
    assert agent.is_stopped


async def test_a_question_tells_that_no_page_was_open(chat, agent, notes):
    question = chat.ask("q1")
    await agent.work_on(question)
    assert notes.note_closed_page(HEADERS)
    assert chat.note(question)["closed"]


async def test_a_closed_page_is_not_noted_for_an_agent_outside_the_chat(agent, notes):
    assert not notes.note_closed_page({})
