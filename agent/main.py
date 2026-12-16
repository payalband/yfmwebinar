# SPDX-License-Identifier: AGPL-3.0-only
"""MiroTalk LK live captions: a LiveKit Agents worker that transcribes everyone's microphone in a meeting.

The app dispatches it to a room (by CAPTIONS_AGENT_NAME) when a host turns captions on. In the room it sets
its `captions` attribute, which is how browsers know captions are on, and sends every transcript as JSON
`{identity, id, text, final}` on the `mirotalk-lk.caption` data topic (see shared/constants.ts). Lines with
the same `id` are updates of one utterance until `final`. It leaves when the host turns captions off or
when everyone else has left.

Speech-to-text (STT_PROVIDER):
  whisper   any OpenAI-compatible /v1/audio/transcriptions endpoint: self-hosted Whisper (Speaches,
            whisper.cpp, LocalAI, vLLM...) or hosted Whisper (Groq, OpenAI whisper-1). Whisper isn't
            streaming: Silero VAD finds the utterances, the one being spoken is transcribed again every
            WHISPER_INTERIM_S seconds (shown as it grows) and once more when the speaker pauses.
  openai    OpenAI realtime transcription (gpt-4o-mini-transcribe), streaming.
  deepgram  Deepgram (nova-3), streaming.

Run `python main.py dev` locally or `python main.py start` in production.
"""

import asyncio
import collections
import json
import logging
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import AgentServer, APIConnectOptions, AutoSubscribe, JobContext, JobProcess, cli, stt, utils, vad
from livekit.plugins import silero

# Local development: the app's .env (one level up). Variables already set in the environment win.
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

# Must match CAPTIONS_ATTRIBUTE / CAPTION_TOPIC in shared/constants.ts.
CAPTIONS_ATTRIBUTE = "captions"
CAPTION_TOPIC = "mirotalk-lk.caption"
TEXT_MAX = 1000
RETRY_DELAY_S = 5.0
SAMPLE_RATE = 16000
# Whisper: someone talking without a pause still gets a finished line this often.
MAX_UTTERANCE_S = 8.0
# Audio kept from just before the VAD noticed speech, so the first word isn't cut off.
PREROLL_S = 0.5
# Whisper on a CPU can take seconds per request. One that times out keeps running on the server, so
# retrying it (the SDK retries 3 times by default) only piles more work on a server that is already busy.
WHISPER_CONN_OPTIONS = APIConnectOptions(max_retry=0)

PROVIDERS = ("whisper", "openai", "deepgram")
DEFAULT_MODELS = {
    "whisper": "Systran/faster-whisper-small",
    "openai": "gpt-4o-mini-transcribe",
    "deepgram": "nova-3",
}

logger = logging.getLogger("mirotalk-lk-captions")


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def env_number(name: str, default: float, *, minimum: float, maximum: float, integer: bool = False) -> float:
    """A number setting in [minimum, maximum]; anything else stops the worker with a message saying what to fix."""
    raw = env(name, str(default))
    try:
        value = int(raw) if integer else float(raw)
    except ValueError:
        value = None
    if value is None or not minimum <= value <= maximum:
        kind = "a whole number" if integer else "a number"
        raise SystemExit(f"{name} must be {kind} from {minimum:g} to {maximum:g} (got {raw!r})")
    return value


@dataclass(frozen=True)
class Settings:
    """The worker's configuration, read once from the environment (see .env.example)."""

    agent_name: str = "mirotalk-lk-captions"
    provider: str = "whisper"
    model: str = DEFAULT_MODELS["whisper"]
    # A language code such as "en" or "de", or "auto" to detect it (Deepgram: nova-3's "multi").
    language: str = "en"
    # Whisper: how often the utterance being spoken is transcribed again; 0 shows lines only once finished.
    whisper_interim_s: float = 2.0
    # Processes kept ready for new meetings; each runs one meeting.
    idle_processes: int = 1
    api_key: str = ""
    base_url: str = ""
    # The whisper service in docker-compose; WHISPER_URL is set where it runs elsewhere.
    whisper_url: str = "http://whisper:8000/v1"

    @property
    def auto_language(self) -> bool:
        return self.language.lower() == "auto"

    @classmethod
    def from_env(cls) -> "Settings":
        provider = env("STT_PROVIDER", cls.provider).lower()
        if provider not in PROVIDERS:
            raise SystemExit(f"STT_PROVIDER must be one of: {', '.join(PROVIDERS)} (got {provider!r})")
        return cls(
            agent_name=env("CAPTIONS_AGENT_NAME", cls.agent_name),
            provider=provider,
            model=env("STT_MODEL", DEFAULT_MODELS[provider]),
            language=env("STT_LANGUAGE", cls.language),
            whisper_interim_s=env_number(
                "WHISPER_INTERIM_S", cls.whisper_interim_s, minimum=0, maximum=MAX_UTTERANCE_S
            ),
            idle_processes=int(
                env_number("CAPTIONS_IDLE_PROCESSES", cls.idle_processes, minimum=0, maximum=64, integer=True)
            ),
            api_key=env("STT_API_KEY"),
            base_url=env("STT_BASE_URL"),
            whisper_url=env("WHISPER_URL", cls.whisper_url),
        )


def create_stt(settings: Settings) -> stt.STT:
    optional = {
        **({"api_key": settings.api_key} if settings.api_key else {}),
        **({"base_url": settings.base_url} if settings.base_url else {}),
    }

    if settings.provider == "deepgram":
        from livekit.plugins import deepgram

        return deepgram.STT(
            model=settings.model,
            language="multi" if settings.auto_language else settings.language,
            interim_results=True,
            punctuate=True,
            smart_format=True,
            **optional,
        )

    from livekit.plugins import openai

    language = {"detect_language": True} if settings.auto_language else {"language": settings.language}

    if settings.provider == "openai":
        return openai.STT(model=settings.model, use_realtime=True, **language, **optional)

    if settings.provider == "whisper":
        # Self-hosted servers usually ignore the API key, but the OpenAI client needs one.
        return openai.STT(
            model=settings.model,
            use_realtime=False,
            base_url=settings.base_url or settings.whisper_url,
            api_key=settings.api_key or "not-needed",
            **language,
        )

    raise ValueError(f"unknown speech-to-text provider {settings.provider!r}")


def is_agent(participant: rtc.Participant) -> bool:
    return participant.kind == rtc.ParticipantKind.PARTICIPANT_KIND_AGENT


def frame_seconds(frame: rtc.AudioFrame) -> float:
    return frame.samples_per_channel / frame.sample_rate


class Captions:
    """Sends one speaker's captions to the room."""

    def __init__(self, room: rtc.Room, identity: str):
        self.room = room
        self.identity = identity

    async def send(self, segment: str, text: str, final: bool) -> None:
        text = " ".join(text.split())[-TEXT_MAX:]
        if not text:
            return
        caption = {"identity": self.identity, "id": segment, "text": text, "final": final}
        try:
            await self.room.local_participant.publish_data(json.dumps(caption), reliable=True, topic=CAPTION_TOPIC)
        except Exception as err:  # the room is closing
            logger.debug("could not send a caption: %s", err)


async def stream_captions(engine: stt.STT, audio: rtc.AudioStream, captions: Captions) -> None:
    """Streaming providers send partial and final transcripts themselves. A failing service is retried."""
    stream: stt.SpeechStream | None = None

    async def pump() -> None:
        async for event in audio:
            if stream:
                stream.push_frame(event.frame)
        if stream:
            stream.end_input()

    async def forward(current: stt.SpeechStream) -> None:
        segment = utils.shortuuid()
        async for event in current:
            final = event.type == stt.SpeechEventType.FINAL_TRANSCRIPT
            if not (final or event.type == stt.SpeechEventType.INTERIM_TRANSCRIPT) or not event.alternatives:
                continue
            await captions.send(segment, event.alternatives[0].text, final)
            if final:
                segment = utils.shortuuid()

    pump_task = asyncio.create_task(pump())
    try:
        while not pump_task.done():
            stream = engine.stream()
            try:
                await forward(stream)
            except Exception as err:
                logger.warning("speech-to-text failed for %s, retrying: %s", captions.identity, err)
            finally:
                closing, stream = stream, None
                await closing.aclose()
            if not pump_task.done():
                await asyncio.sleep(RETRY_DELAY_S)
    finally:
        pump_task.cancel()


@dataclass(frozen=True)
class Utterance:
    """Audio of one line to transcribe: `segment` identifies the line, `final` marks its finished version."""

    segment: str
    frames: list[rtc.AudioFrame]
    final: bool


class UtteranceSegmenter:
    """Splits one speaker's audio into utterances from the VAD's start and end of speech.

    While someone speaks, an interim utterance (everything said so far) is returned every `interim_s`; the
    finished one when they pause or after `max_s`. Audio from just before speech started is kept (`preroll_s`)
    so the first word isn't cut off. It does no I/O, so the timing rules can be tested on their own.
    """

    def __init__(
        self,
        *,
        interim_s: float,
        max_s: float = MAX_UTTERANCE_S,
        preroll_s: float = PREROLL_S,
        new_id: Callable[[], str] = utils.shortuuid,
    ):
        self.interim_s = interim_s
        self.max_s = max_s
        self.preroll_s = preroll_s
        self.new_id = new_id
        self.speaking = False
        self._preroll: collections.deque[rtc.AudioFrame] = collections.deque()
        self._preroll_duration = 0.0
        self._reset()

    def _reset(self) -> None:
        self._frames: list[rtc.AudioFrame] = []
        self._duration = 0.0
        self._last_interim = 0.0
        self._segment = self.new_id()

    def start_speech(self) -> None:
        if self.speaking:
            return
        self.speaking = True
        self._frames = list(self._preroll)
        self._duration = self._preroll_duration
        self._preroll.clear()
        self._preroll_duration = 0.0

    def end_speech(self) -> Utterance | None:
        if not self.speaking:
            return None
        self.speaking = False
        return self.finish()

    def push(self, frame: rtc.AudioFrame, *, can_interim: bool = True) -> Utterance | None:
        """Adds a frame; returns an utterance to transcribe when one is due. `can_interim` is False while an
        earlier request for this speaker is still running, so a slow server isn't flooded."""
        seconds = frame_seconds(frame)
        if not self.speaking:
            self._preroll.append(frame)
            self._preroll_duration += seconds
            while self._preroll and self._preroll_duration > self.preroll_s:
                self._preroll_duration -= frame_seconds(self._preroll.popleft())
            return None
        self._frames.append(frame)
        self._duration += seconds
        if self._duration >= self.max_s:
            return self.finish()
        if can_interim and self.interim_s > 0 and self._duration - self._last_interim >= self.interim_s:
            self._last_interim = self._duration
            return Utterance(self._segment, list(self._frames), final=False)
        return None

    def finish(self) -> Utterance | None:
        """Ends the current utterance (if anything was said) and starts a new one."""
        utterance = Utterance(self._segment, self._frames, final=True) if self._frames else None
        self._reset()
        return utterance


async def utterance_captions(
    engine: stt.STT, vad_model: vad.VAD, audio: rtc.AudioStream, captions: Captions, *, interim_s: float
) -> None:
    """Whisper: transcribes each utterance the VAD finds (see UtteranceSegmenter for when)."""
    vad_stream = vad_model.stream()
    segmenter = UtteranceSegmenter(interim_s=interim_s)
    finished: set[str] = set()
    running: set[asyncio.Task] = set()

    async def recognize(utterance: Utterance) -> None:
        try:
            event = await engine.recognize(utterance.frames, conn_options=WHISPER_CONN_OPTIONS)
        except Exception as err:
            if utterance.final:
                logger.warning("speech-to-text failed for %s: %s", captions.identity, err)
            return
        # A partial transcript that comes back after the finished one would replace it.
        if event.alternatives and (utterance.final or utterance.segment not in finished):
            await captions.send(utterance.segment, event.alternatives[0].text, utterance.final)

    def run(utterance: Utterance | None) -> None:
        if utterance is None:
            return
        if utterance.final:
            finished.add(utterance.segment)
        task = asyncio.create_task(recognize(utterance))
        running.add(task)
        task.add_done_callback(running.discard)

    async def read_vad() -> None:
        async for event in vad_stream:
            if event.type == vad.VADEventType.START_OF_SPEECH:
                segmenter.start_speech()
            elif event.type == vad.VADEventType.END_OF_SPEECH:
                run(segmenter.end_speech())

    vad_task = asyncio.create_task(read_vad())
    try:
        async for event in audio:
            vad_stream.push_frame(event.frame)
            run(segmenter.push(event.frame, can_interim=not running))
        run(segmenter.finish())
        await asyncio.gather(*running, return_exceptions=True)
    finally:
        vad_task.cancel()
        for task in list(running):
            task.cancel()
        await vad_stream.aclose()


async def transcribe(
    engine: stt.STT, vad_model: vad.VAD | None, track: rtc.Track, captions: Captions, settings: Settings
) -> None:
    """Captions one microphone track until it's unsubscribed."""
    audio = rtc.AudioStream(track, sample_rate=SAMPLE_RATE, num_channels=1)
    try:
        if engine.capabilities.streaming:
            await stream_captions(engine, audio, captions)
        else:
            await utterance_captions(engine, vad_model, audio, captions, interim_s=settings.whisper_interim_s)
    finally:
        await audio.aclose()


SETTINGS = Settings.from_env()


def prewarm(proc: JobProcess) -> None:
    # Whisper isn't streaming: the VAD finds where utterances start and end. A short pause ends a line.
    proc.userdata["vad"] = silero.VAD.load(min_silence_duration=0.4) if SETTINGS.provider == "whisper" else None


server = AgentServer(
    setup_fnc=prewarm,
    num_idle_processes=SETTINGS.idle_processes,
)


@server.rtc_session(agent_name=SETTINGS.agent_name)
async def entrypoint(ctx: JobContext) -> None:
    settings = SETTINGS
    engine = create_stt(settings)
    vad_model = ctx.proc.userdata.get("vad")
    tasks: dict[str, asyncio.Task] = {}

    def start(track: rtc.Track, publication: rtc.RemoteTrackPublication, participant: rtc.RemoteParticipant):
        if (
            track.kind != rtc.TrackKind.KIND_AUDIO
            or publication.source != rtc.TrackSource.SOURCE_MICROPHONE
            or is_agent(participant)
            or publication.sid in tasks
        ):
            return
        captions = Captions(ctx.room, participant.identity)
        task = asyncio.create_task(transcribe(engine, vad_model, track, captions, settings))
        tasks[publication.sid] = task

        def forget(done: asyncio.Task, sid: str = publication.sid) -> None:
            # The track may have been unsubscribed and subscribed again meanwhile, with a new task.
            if tasks.get(sid) is done:
                del tasks[sid]

        task.add_done_callback(forget)

    def stop(_track, publication: rtc.RemoteTrackPublication, _participant):
        task = tasks.pop(publication.sid, None)
        if task:
            task.cancel()

    def on_participant_disconnected(_participant: rtc.RemoteParticipant):
        if all(is_agent(p) for p in ctx.room.remote_participants.values()):
            ctx.shutdown("everyone left")

    async def cleanup():
        running = list(tasks.values())
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)
        await engine.aclose()

    ctx.room.on("track_subscribed", start)
    ctx.room.on("track_unsubscribed", stop)
    ctx.room.on("participant_disconnected", on_participant_disconnected)
    ctx.add_shutdown_callback(cleanup)

    await ctx.connect(auto_subscribe=AutoSubscribe.AUDIO_ONLY)
    for participant in ctx.room.remote_participants.values():
        for publication in participant.track_publications.values():
            if publication.track:
                start(publication.track, publication, participant)
    # Browsers show captions as on from here.
    await ctx.room.local_participant.set_attributes({CAPTIONS_ATTRIBUTE: settings.provider})
    logger.info(
        "captions on in %s (%s, %s, language %s)", ctx.room.name, settings.provider, settings.model, settings.language
    )


if __name__ == "__main__":
    cli.run_app(server)
