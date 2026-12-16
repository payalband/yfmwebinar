// SPDX-License-Identifier: AGPL-3.0-only
// The Embed API: a site showing the meeting in an iframe controls it with postMessage, and hears what happens in it
// (EmbedCommand / EmbedEvent in shared/api.ts). Only this site and those in EMBED_ALLOWED_ORIGINS may show the app in
// an iframe (CSP frame-ancestors), so the page around it is one of them: its commands are trusted like the user's own
// clicks, and events go to it with the target origin '*'. The iframe can't read its parent's origin, and that page
// can't change without taking the iframe with it.
import { disconnectRoom, isCameraOn, isMicrophoneOn, isScreenSharing } from '../../infrastructure/livekit/index.ts';
import type { Participant, Room } from '../../infrastructure/livekit/index.ts';
import type { JoinedMeeting } from '../../core/meeting-hooks.ts';
import { state } from '../../core/state.ts';
import { remotePeople } from '../../common/utils.ts';
import { setCameraOn, setMicrophoneOn } from '../controls/index.ts';
import { requestJoin } from '../lobby/index.ts';
import { embedParticipant, parseEmbedCommand } from './messages.ts';
import type { EmbedCommand, EmbedEvent } from '../../../../shared/api.ts';

const embedded = (): boolean => window.parent !== window;

// From `joined` to `left`: the site hears of each meeting once, and not of a join that failed.
let joined = false;
// The last media-changed sent, so the site only hears of changes (a screen share is two tracks, for instance).
let lastMedia = '';

function post(event: EmbedEvent): void {
    if (embedded()) window.parent.postMessage(event, '*');
}

// In the meeting, leaving it says `left` (embedLeft). Otherwise the answer comes at once, after stopping a join that
// is connecting.
async function leave(): Promise<void> {
    const inMeeting = joined;
    if (state.room) await disconnectRoom(state.room).catch(() => {});
    if (!inMeeting) post({ type: 'mirotalk:left' });
}

function run(command: EmbedCommand): void {
    switch (command.type) {
        case 'mirotalk:join':
            void requestJoin();
            break;
        case 'mirotalk:leave':
            void leave();
            break;
        case 'mirotalk:set-microphone':
            void setMicrophoneOn(command.on);
            break;
        case 'mirotalk:set-camera':
            void setCameraOn(command.on);
            break;
    }
}

export function initEmbed(): void {
    if (!embedded()) return;
    window.addEventListener('message', (e) => {
        if (e.source !== window.parent) return;
        const command = parseEmbedCommand(e.data);
        if (command) run(command);
    });
    post({ type: 'mirotalk:ready' });
}

export function embedJoined(room: Room, { room: roomName }: JoinedMeeting): void {
    joined = true;
    post({
        type: 'mirotalk:joined',
        room: roomName,
        ...embedParticipant(room.localParticipant),
        participants: remotePeople(room).map(embedParticipant),
    });
}

export function embedMediaChanged(room: Room | null): void {
    if (!joined) return;
    const media = { microphone: isMicrophoneOn(room), camera: isCameraOn(room), screen: isScreenSharing(room) };
    const key = JSON.stringify(media);
    if (key === lastMedia) return;
    lastMedia = key;
    post({ type: 'mirotalk:media-changed', ...media });
}

export function embedParticipantJoined(p: Participant): void {
    if (joined) post({ type: 'mirotalk:participant-joined', ...embedParticipant(p) });
}

export function embedParticipantLeft(p: Participant): void {
    if (joined) post({ type: 'mirotalk:participant-left', ...embedParticipant(p) });
}

export function embedLeft(): void {
    if (!joined) return;
    joined = false;
    lastMedia = '';
    post({ type: 'mirotalk:left' });
}
