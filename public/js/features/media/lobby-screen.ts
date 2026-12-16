// SPDX-License-Identifier: AGPL-3.0-only
import { SCREEN_SHARE_OPTIONS, screenShareFailed } from './screen-share.ts';
import { els, setPressed } from '../../common/dom.ts';
import { createScreenTracks } from '../../infrastructure/livekit/index.ts';
import type { LocalTrack } from '../../infrastructure/livekit/index.ts';
import { fireAndForget, guarded } from '../../common/utils.ts';

// The screen picked in the lobby ([video, audio?]), shared as soon as you join.
let screenTracks: LocalTrack[] = [];

function sync() {
    const sharing = screenTracks.length > 0;
    setPressed(els.previewScreen, sharing, 'active');
    els.previewScreenVideo.hidden = !sharing;
    els.lobbyPreview.classList.toggle('sharing', sharing);
}

// Hands the picked screen over (to publish it) without stopping it.
export function takeLobbyScreen(): LocalTrack[] {
    const tracks = screenTracks;
    screenTracks = [];
    tracks[0]?.detach(els.previewScreenVideo);
    sync();
    return tracks;
}

export function stopLobbyScreen(): void {
    takeLobbyScreen().forEach((track) => track.stop());
}

// The browser only opens its screen picker right in a click, not after the async steps of joining
// (token, waiting for the host), so the screen is picked here.
const toggleLobbyScreen = () =>
    guarded('lobby-screen', async () => {
        if (screenTracks.length) {
            stopLobbyScreen();
            return;
        }
        let tracks;
        try {
            tracks = await createScreenTracks(SCREEN_SHARE_OPTIONS);
        } catch (err) {
            screenShareFailed(err);
            return;
        }
        if (!els.room.hidden) {
            tracks.forEach((track) => track.stop());
            return;
        }
        const [video] = tracks;
        if (!video) return;
        video.mediaStreamTrack.contentHint = SCREEN_SHARE_OPTIONS.contentHint;
        // Stopped from the browser's own "Stop sharing" bar while still in the lobby.
        video.mediaStreamTrack.addEventListener('ended', () => {
            if (screenTracks.includes(video)) stopLobbyScreen();
        });
        screenTracks = tracks;
        video.attach(els.previewScreenVideo);
        sync();
    });

export function initLobbyScreen(): void {
    if (!navigator.mediaDevices?.getDisplayMedia) return;
    els.previewScreen.hidden = false;
    els.previewScreen.addEventListener('click', fireAndForget(toggleLobbyScreen));
}
