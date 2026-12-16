// SPDX-License-Identifier: AGPL-3.0-only
// Everyone else's sound (microphones, screen share audio) plays through hidden <audio> elements in #audio-sink.
// Browsers may block it until the page is clicked: the "Start audio" button then shows.
import { isAudioTrack, startRoomAudio } from '../../infrastructure/livekit/index.ts';
import type { Room, Track } from '../../infrastructure/livekit/index.ts';
import { els } from '../../common/dom.ts';
import { state } from '../../core/state.ts';
import { fireAndForget } from '../../common/utils.ts';

// The <audio> each track plays in. LiveKit detaches a track before reporting it unsubscribed, so by then
// track.detach() no longer returns its element to remove.
const elements = new Map<Track, HTMLMediaElement>();

export function playRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    const el = track.attach();
    elements.get(track)?.remove();
    elements.set(track, el);
    els.audioSink.append(el);
}

export function stopRemoteAudio(track: Track): void {
    if (!isAudioTrack(track)) return;
    track.detach();
    elements.get(track)?.remove();
    elements.delete(track);
}

export function syncAudioPlayback(room: Room): void {
    els.startAudio.hidden = room.canPlaybackAudio;
}

export function clearRemoteAudio(): void {
    elements.clear();
    els.audioSink.replaceChildren();
}

export function initRoomAudio(): void {
    els.startAudio.addEventListener(
        'click',
        fireAndForget(async () => {
            try {
                if (state.room) await startRoomAudio(state.room);
            } finally {
                els.startAudio.hidden = state.room ? state.room.canPlaybackAudio : true;
            }
        }),
    );
}
