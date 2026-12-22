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
            return;
        }
        if (typeof MediaMetadata === 'function') {
            const title = els.roomName.textContent?.trim() || document.title;
            const artist =
                document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content?.trim() || '';
            mediaSession.metadata = new MediaMetadata({ title, ...(artist ? { artist } : {}) });
        }
        mediaSession.playbackState = playbackState;
    } catch {
        /* Media Session API unavailable or restricted */
    }
}

function ensureRemoteAudioPlaying(): void {
    const room = state.room;
    if (!room || audioHeld) return;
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
    // Recover if a mobile OS pauses an active meeting track after a notification or brief audio-focus loss.
    el.addEventListener('pause', () => {
        if (audioHeld || !state.room || !el.isConnected || !el.srcObject || el.ended) return;
        scheduleAudioRetry();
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
    updateMediaSession('playing');
    els.startAudio.hidden = room.canPlaybackAudio;
}

export function clearRemoteAudio(): void {
    clearMicHoldTimer();
    clearAudioRetryTimer();
    audioHeld = false;
    elements.clear();
    els.audioSink.replaceChildren();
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
            return;
        }
        if (audioHeld) void resumeMeetingAudio({ silent: true });
        else ensureRemoteAudioPlaying();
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
                if (state.room) await startRoomAudio(state.room);
            } finally {
                updateAudioButton();
            }
        }),
    );
}
