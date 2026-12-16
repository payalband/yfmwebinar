# SPDX-License-Identifier: AGPL-3.0-only
"""Unit tests for the captions agent (main.py), with the LiveKit SDK stubbed out so they run without its packages.

Run from the repository root: python3 -m unittest discover -s agent
"""

import asyncio
import json
import os
import re
import sys
import types
import unittest
from pathlib import Path
from unittest import mock


def _install_stubs() -> types.ModuleType:
    livekit = types.ModuleType("livekit")
    livekit.rtc = mock.MagicMock()
    agents = types.ModuleType("livekit.agents")
    for name in (
        "APIConnectOptions",
        "AgentServer",
        "AutoSubscribe",
        "JobContext",
        "JobProcess",
        "cli",
        "stt",
        "utils",
        "vad",
    ):
        setattr(agents, name, mock.MagicMock())
    plugins = types.ModuleType("livekit.plugins")
    for name in ("silero", "openai", "deepgram"):
        setattr(plugins, name, mock.MagicMock())
    dotenv = types.ModuleType("dotenv")
    dotenv.load_dotenv = lambda *args, **kwargs: None
    sys.modules.update(
        {
            "livekit": livekit,
            "livekit.rtc": livekit.rtc,
            "livekit.agents": agents,
            "livekit.plugins": plugins,
            "dotenv": dotenv,
        }
    )
    return plugins


plugins = _install_stubs()
sys.path.insert(0, str(Path(__file__).resolve().parent))
import main  # noqa: E402

SHARED_CONSTANTS = Path(__file__).resolve().parent.parent / "shared" / "constants.ts"


def published(room) -> dict:
    payload = room.local_participant.publish_data.await_args
    return {"data": json.loads(payload.args[0]), **payload.kwargs}


class CaptionsTest(unittest.TestCase):
    def setUp(self):
        self.room = mock.MagicMock()
        self.room.local_participant.publish_data = mock.AsyncMock()
        self.captions = main.Captions(self.room, "alice-1234")

    def test_sends_one_line_of_text_on_the_caption_topic(self):
        asyncio.run(self.captions.send("seg1", "  hello \n  world  ", final=True))
        self.assertEqual(
            published(self.room),
            {
                "data": {"identity": "alice-1234", "id": "seg1", "text": "hello world", "final": True},
                "reliable": True,
                "topic": main.CAPTION_TOPIC,
            },
        )

    def test_keeps_the_end_of_long_lines_and_skips_empty_ones(self):
        asyncio.run(self.captions.send("seg1", "   ", final=False))
        self.room.local_participant.publish_data.assert_not_awaited()
        asyncio.run(self.captions.send("seg1", "a" * 10 + "b" * main.TEXT_MAX, final=False))
        self.assertEqual(published(self.room)["data"]["text"], "b" * main.TEXT_MAX)

    def test_a_room_that_is_closing_does_not_stop_captioning(self):
        self.room.local_participant.publish_data.side_effect = RuntimeError("closed")
        asyncio.run(self.captions.send("seg1", "hi", final=True))


class CreateSttTest(unittest.TestCase):
    def create(self, provider, language="en", **overrides):
        plugins.openai.reset_mock()
        plugins.deepgram.reset_mock()
        main.create_stt(
            main.Settings(provider=provider, model=main.DEFAULT_MODELS[provider], language=language, **overrides)
        )

    def test_whisper_uses_the_bundled_server_unless_another_is_set(self):
        self.create("whisper")
        kwargs = plugins.openai.STT.call_args.kwargs
        self.assertEqual(kwargs["base_url"], "http://whisper:8000/v1")
        self.assertEqual(kwargs["api_key"], "not-needed")
        self.assertFalse(kwargs["use_realtime"])
        self.assertEqual(kwargs["language"], "en")

        self.create("whisper", "auto", base_url="https://api.groq.com/openai/v1", api_key="gsk_1")
        kwargs = plugins.openai.STT.call_args.kwargs
        self.assertEqual(kwargs["base_url"], "https://api.groq.com/openai/v1")
        self.assertEqual(kwargs["api_key"], "gsk_1")
        self.assertTrue(kwargs["detect_language"])
        self.assertNotIn("language", kwargs)

    def test_openai_streams_with_the_api_key(self):
        self.create("openai", api_key="sk-1")
        kwargs = plugins.openai.STT.call_args.kwargs
        self.assertTrue(kwargs["use_realtime"])
        self.assertEqual(kwargs["api_key"], "sk-1")
        self.assertNotIn("base_url", kwargs)

    def test_deepgram_detects_the_language_with_multi(self):
        self.create("deepgram", "auto", api_key="dg-1")
        kwargs = plugins.deepgram.STT.call_args.kwargs
        self.assertEqual(kwargs["language"], "multi")
        self.assertEqual(kwargs["api_key"], "dg-1")
        plugins.openai.STT.assert_not_called()


class SettingsTest(unittest.TestCase):
    def load(self, **env):
        with mock.patch.dict(os.environ, env, clear=True):
            return main.Settings.from_env()

    def test_defaults_to_the_bundled_whisper_server(self):
        settings = self.load()
        self.assertEqual(settings.provider, "whisper")
        self.assertEqual(settings.model, main.DEFAULT_MODELS["whisper"])
        self.assertEqual(settings.whisper_url, "http://whisper:8000/v1")
        self.assertEqual(settings.idle_processes, 1)
        self.assertFalse(settings.auto_language)

    def test_the_model_defaults_to_the_one_for_the_chosen_provider(self):
        settings = self.load(STT_PROVIDER=" Deepgram ", STT_LANGUAGE="auto", WHISPER_URL="http://stt:9000/v1")
        self.assertEqual(settings.provider, "deepgram")
        self.assertEqual(settings.model, "nova-3")
        self.assertTrue(settings.auto_language)
        self.assertEqual(settings.whisper_url, "http://stt:9000/v1")

    def test_stops_on_an_unknown_provider(self):
        with self.assertRaises(SystemExit) as raised:
            self.load(STT_PROVIDER="azure")
        self.assertIn("'azure'", str(raised.exception))


def frame(seconds=0.1):
    return types.SimpleNamespace(samples_per_channel=int(seconds * 16000), sample_rate=16000)


class UtteranceSegmenterTest(unittest.TestCase):
    def segmenter(self, **options):
        ids = iter(f"seg{n}" for n in range(1, 100))
        return main.UtteranceSegmenter(new_id=lambda: next(ids), **options)

    def test_keeps_the_audio_from_just_before_speech_started(self):
        segmenter = self.segmenter(interim_s=0, preroll_s=0.25)
        before = [frame() for _ in range(5)]
        for f in before:
            self.assertIsNone(segmenter.push(f))
        segmenter.start_speech()
        spoken = frame()
        segmenter.push(spoken)
        utterance = segmenter.end_speech()
        self.assertEqual(utterance.segment, "seg1")
        self.assertTrue(utterance.final)
        self.assertEqual(utterance.frames, [*before[-2:], spoken])
        self.assertIsNone(segmenter.end_speech())

    def test_sends_the_line_so_far_every_interim_unless_a_request_is_running(self):
        segmenter = self.segmenter(interim_s=0.3, preroll_s=0)
        segmenter.start_speech()
        results = [segmenter.push(frame()) for _ in range(3)]
        self.assertEqual(results[:2], [None, None])
        self.assertEqual((results[2].segment, results[2].final, len(results[2].frames)), ("seg1", False, 3))
        for _ in range(3):
            self.assertIsNone(segmenter.push(frame(), can_interim=False))
        self.assertEqual(len(segmenter.push(frame()).frames), 7)

    def test_a_long_utterance_is_finished_and_a_new_line_starts(self):
        segmenter = self.segmenter(interim_s=0, max_s=0.5, preroll_s=0)
        segmenter.start_speech()
        results = [segmenter.push(frame()) for _ in range(6)]
        finished = [r for r in results if r]
        self.assertEqual([(r.segment, r.final, len(r.frames)) for r in finished], [("seg1", True, 5)])
        self.assertEqual(segmenter.end_speech().segment, "seg2")

    def test_nothing_is_sent_when_nothing_was_said(self):
        segmenter = self.segmenter(interim_s=0)
        segmenter.start_speech()
        self.assertIsNone(segmenter.end_speech())


class EnvNumberTest(unittest.TestCase):
    def read(self, value, **limits):
        with mock.patch.dict(os.environ, {"X_SETTING": value} if value is not None else {}, clear=True):
            return main.env_number("X_SETTING", 2, **limits)

    def test_reads_numbers_in_range_with_a_default(self):
        self.assertEqual(self.read(None, minimum=0, maximum=8), 2)
        self.assertEqual(self.read(" 0.5 ", minimum=0, maximum=8), 0.5)
        self.assertEqual(self.read("3", minimum=0, maximum=64, integer=True), 3)

    def test_stops_with_a_clear_message_on_bad_values(self):
        for value, limits in [
            ("abc", {}),
            ("-1", {}),
            ("9", {}),
            ("1.5", {"integer": True}),
        ]:
            with self.subTest(value=value), self.assertRaises(SystemExit) as raised:
                self.read(value, minimum=0, maximum=8, **limits)
            self.assertIn("X_SETTING must be", str(raised.exception))
            self.assertIn(repr(value), str(raised.exception))


class SharedConstantsTest(unittest.TestCase):
    """The browser finds captions by this attribute and topic (shared/constants.ts)."""

    def test_names_match_the_app(self):
        source = SHARED_CONSTANTS.read_text(encoding="utf-8")

        def constant(name):
            return re.search(rf"export const {name} = '([^']+)'", source).group(1)

        self.assertEqual(main.CAPTIONS_ATTRIBUTE, constant("CAPTIONS_ATTRIBUTE"))
        self.assertEqual(main.CAPTION_TOPIC, constant("CAPTION_TOPIC"))


if __name__ == "__main__":
    unittest.main()
