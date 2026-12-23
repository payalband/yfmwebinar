// SPDX-License-Identifier: AGPL-3.0-only
// Everyone else's sound (microphones, screen share audio) plays through hidden <audio> elements in #audio-sink.
// Browsers may block it until the page is clicked: the "Start audio" button then shows.
// Also pauses meeting audio and mutes the mic when another call genuinely steals the OS microphone cleanly,
// without interfering with normal mobile audio routing or autoplay.
import {
    isAudioTrack,
    isMicrophoneOn,
    localMicrophoneTrack,
    setMicrophone,
    startRoomAudio,
} from '../../infrastructure/livekit/index.ts';
import type { Room, Track } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { state } from '../../core/state.ts';
import { fireAndForget } from '../../common/utils.ts';

// The <audio> each track plays in. LiveKit detaches a track before reporting it unsubscribed, so by then
// track.detach() no longer returns its element to remove.
const elements = new Map<Track, HTMLMediaElement>();
const watchedMics = new WeakSet<MediaStreamTrack>();

const CALL_MUTE_CONFIRM_MS = 1500;
const AUDIO_RETRY_MS = 1000;
let audioHeld = false;
let micHoldTimer: ReturnType<typeof setTimeout> | null = null;
let audioRetryTimer: ReturnType<typeof setTimeout> | null = null;
let keepAliveEl: HTMLAudioElement | null = null;
let keepAliveUrl: string | null = null;
let lastMediaTitle = '';

type AudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';

// Audio Session API (iOS Safari 16.4+) is not yet included in TypeScript's lib.dom definitions.
const audioSessionOf = (): { type: AudioSessionType } | undefined =>
    (navigator as Navigator & { audioSession?: { type: AudioSessionType } }).audioSession;

function setAudioSessionType(type: AudioSessionType): void {
    const session = audioSessionOf();
    if (!session || session.type === type) return;
    try {
        session.type = type;
    } catch {
        /* Audio Session API unavailable or restricted */
    }
}

// Builds a tiny 1-second silent PCM WAV blob so mobile browsers (Android Chrome, iOS Safari) treat the
// minimized meeting tab as active background media even during pauses between speakers.
function createSilentWavUrl(): string {
    const sampleRate = 8000;
    const samples = sampleRate;
    const buffer = new ArrayBuffer(44 + samples);
    const view = new DataView(buffer);
    const write = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + samples, true);
    write(8, 'WAVE');
    write(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    write(36, 'data');
    view.setUint32(40, samples, true);
    // Unsigned 8-bit PCM silence is 128 (midpoint).
    new Uint8Array(buffer, 44).fill(128);
    return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

function startKeepAlive(): void {
    const room = state.room;
    if (!room || audioHeld) return;
    if (!keepAliveEl) {
        keepAliveUrl ??= createSilentWavUrl();
        const el = document.createElement('audio');
        el.src = keepAliveUrl;
        el.loop = true;
        el.preload = 'auto';
        el.setAttribute('playsinline', '');
        el.setAttribute('aria-hidden', 'true');
        el.addEventListener('pause', () => {
            if (audioHeld || !state.room || keepAliveEl !== el || !el.isConnected) return;
            void el.play().catch(() => scheduleAudioRetry());
        });
        keepAliveEl = el;
    }
    if (!keepAliveEl.isConnected) els.audioSink.append(keepAliveEl);
    if (keepAliveEl.paused) void keepAliveEl.play().catch(() => {});
    setAudioSessionType(isMicrophoneOn(room) ? 'play-and-record' : 'playback');
}

function stopKeepAlive({ destroy = false } = {}): void {
    if (keepAliveEl) {
        keepAliveEl.pause();
        if (destroy) {
            keepAliveEl.removeAttribute('src');
            keepAliveEl.load();
            keepAliveEl.remove();
            keepAliveEl = null;
        }
    }
    if (destroy && keepAliveUrl) {
        URL.revokeObjectURL(keepAliveUrl);
        keepAliveUrl = null;
    }
}

function clearMicHoldTimer(): void {
    if (!micHoldTimer) return;
    clearTimeout(micHoldTimer);
    micHoldTimer = null;
}

function clearAudioRetryTimer(): void {
    if (!audioRetryTimer) return;
    clearTimeout(audioRetryTimer);
    audioRetryTimer = null;
}

// Tells mobile OSes (Android Chrome, iOS Safari) that an active meeting audio session is running
// so the tab and its WebRTC audio output aren't suspended when switching to another app.
function updateMediaSession(playbackState: 'none' | 'paused' | 'playing'): void {
    const mediaSession = navigator.mediaSession;
    if (!mediaSession) return;
    try {
        if (playbackState === 'none') {
            mediaSession.playbackState = 'none';
            mediaSession.metadata = null;
            lastMediaTitle = '';
            return;
        }
        if (typeof MediaMetadata === 'function') {
            const title = els.roomName.textContent?.trim() || document.title;
            if (title !== lastMediaTitle || !mediaSession.metadata) {
                const artist =
                    document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content?.trim() || '';
                mediaSession.metadata = new MediaMetadata({ title, ...(artist ? { artist } : {}) });
                lastMediaTitle = title;
            }
        }
        mediaSession.playbackState = playbackState;
    } catch {
        /* Media Session API unavailable or restricted */
    }
}

function ensureRemoteAudioPlaying(): void {
    const room = state.room;
    if (!room || audioHeld) return;
    startKeepAlive();
    for (const el of elements.values()) {
        el.muted = false;
        if (el.paused && el.isConnected && el.srcObject && !el.ended) {
            void el.play().catch(() => {});
        }
    }
    if (!room.canPlaybackAudio) void startRoomAudio(room).catch(() => {});
    syncAudioPlayback(room);
}

function scheduleAudioRetry(): void {
    if (audioRetryTimer || audioHeld || !state.room) return;
    audioRetryTimer = setTimeout(() => {
        audioRetryTimer = null;
        ensureRemoteAudioPlaying();
    }, AUDIO_RETRY_MS);
}

function updateAudioButton(): void {
    const room = state.room;
    if (audioHeld && room) {
        setI18n(els.startAudio, 'room:resumeAudio');
        els.startAudio.hidden = false;
        return;
    }
    setI18n(els.startAudio, 'room:startAudio');
    els.startAudio.hidden = room ? room.canPlaybackAudio : true;
}

function pauseElements(paused: boolean): void {
    for (const el of elements.values()) {
        el.muted = paused;
        if (paused) el.pause();
        else void el.play().catch(() => {});
    }
}

// Holds incoming meeting audio and mutes outgoing mic so a phone/VoIP call and the meeting don't mix.
export function holdAudioForCall(): void {
    const room = state.room;
    if (!room || audioHeld) return;
    clearAudioRetryTimer();
    audioHeld = true;
    stopKeepAlive();
    pauseElements(true);
    updateMediaSession('paused');
    if (isMicrophoneOn(room)) {
        void setMicrophone(room, false).catch(() => {});
    }
    updateAudioButton();
    toast(t('room:callPausedAudio'), 'info', 6000);
}

export async function resumeMeetingAudio({ silent = false } = {}): Promise<void> {
    const room = state.room;
    if (!room) return;
    clearMicHoldTimer();
    clearAudioRetryTimer();
    audioHeld = false;
    startKeepAlive();
    pauseElements(false);
    updateMediaSession('playing');
    try {
        await startRoomAudio(room);
    } finally {
        updateAudioButton();
    }
    if (!silent) toast(t('room:callEndedAudio'), 'info', 3500);
}

export const isMeetingAudioHeld = (): boolean => audioHeld;

export function watchLocalMicForCall(room: Room | null | undefined): void {
    const mst = localMicrophoneTrack(room)?.mediaStreamTrack;
    if (!mst || watchedMics.has(mst)) return;
    watchedMics.add(mst);

    mst.addEventListener('mute', () => {
        // Mobile OSes routinely mute the browser mic when the tab is minimized; never kill meeting audio for that.
        if (state.room !== room || audioHeld || !isMicrophoneOn(room) || document.hidden) return;
        clearMicHoldTimer();
        // Wait briefly so normal Android/iOS audio-route switches don't trigger a false call hold.
        micHoldTimer = setTimeout(() => {
            micHoldTimer = null;
            if (state.room === room && !audioHeld && !document.hidden && isMicrophoneOn(room) && mst.muted) {
                holdAudioForCall();
            }
        }, CALL_MUTE_CONFIRM_MS);
    });

    mst.addEventListener('unmute', () => {
        clearMicHoldTimer();
        if (state.room === room && audioHeld) void resumeMeetingAudio();
    });

    mst.addEventListener('ended', () => {
        clearMicHoldTimer();
    });
}

export function playRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    const el = track.attach();
    el.autoplay = true;
    el.setAttribute('playsinline', '');
    if (audioHeld) {
        el.muted = true;
        el.pause();
    } else {
        el.muted = false;
    }
    // Recover immediately if the OS pauses an active meeting track when minimizing or losing audio focus,
    // before background timers get throttled.
    el.addEventListener('pause', () => {
        if (audioHeld || !state.room || !el.isConnected || !el.srcObject || el.ended) return;
        void el.play().catch(() => scheduleAudioRetry());
    });
    elements.get(track)?.remove();
    elements.set(track, el);
    els.audioSink.append(el);
    if (!audioHeld) void el.play().catch(() => {});
    if (state.room) syncAudioPlayback(state.room);
}

export function stopRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    track.detach();
    elements.get(track)?.remove();
    elements.delete(track);
}

export function syncAudioPlayback(room: Room): void {
    if (audioHeld) return;
    startKeepAlive();
    updateMediaSession('playing');
    els.startAudio.hidden = room.canPlaybackAudio;
}

export function clearRemoteAudio(): void {
    clearMicHoldTimer();
    clearAudioRetryTimer();
    audioHeld = false;
    stopKeepAlive({ destroy: true });
    elements.clear();
    els.audioSink.replaceChildren();
    setAudioSessionType('auto');
    updateMediaSession('none');
    setI18n(els.startAudio, 'room:startAudio');
    els.startAudio.hidden = true;
}

export function initRoomAudio(): void {
    try {
        navigator.mediaSession?.setActionHandler('play', () => {
            if (!state.room) return;
            if (audioHeld) void resumeMeetingAudio({ silent: true });
            else ensureRemoteAudioPlaying();
        });
    } catch {
        /* Media Session API unavailable or restricted */
    }
    document.addEventListener('visibilitychange', () => {
        if (!state.room) return;
        if (document.hidden) {
            clearMicHoldTimer();
            if (!audioHeld) ensureRemoteAudioPlaying();
            return;
        }
        if (audioHeld) void resumeMeetingAudio({ silent: true });
        else ensureRemoteAudioPlaying();
    });
    window.addEventListener('blur', () => {
        if (state.room && !audioHeld) ensureRemoteAudioPlaying();
    });
    window.addEventListener('focus', () => {
        if (state.room && !audioHeld) ensureRemoteAudioPlaying();
    });
    window.addEventListener('pageshow', () => {
        if (state.room && !audioHeld) ensureRemoteAudioPlaying();
    });
    els.startAudio.addEventListener(
        'click',
        fireAndForget(async () => {
            if (audioHeld) {
                await resumeMeetingAudio();
                return;
            }
            try {
                if (state.room) {
                    await startRoomAudio(state.room);
                    startKeepAlive();
                }
            } finally {
                updateAudioButton();
            }
        }),
    );
}
