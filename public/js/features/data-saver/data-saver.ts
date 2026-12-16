// SPDX-License-Identifier: AGPL-3.0-only
// Data saver, for slow or metered connections: receive other people's cameras in low quality or not at all (screen
// shares always come), and hide your own video from yourself. Off by default, chosen in Settings and kept in this
// browser. When your connection gets poor while you still receive video, a hint offers to turn it off, once a meeting.
import { ConnectionQuality, cameraNotReceived, liveCamera, receiveCamera } from '../../infrastructure/livekit/index.ts';
import type { CameraReception, Participant, Room } from '../../infrastructure/livekit/index.ts';
import * as storage from '../../infrastructure/storage.ts';
import { child, els } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { remotePeople } from '../../common/utils.ts';
import { state } from '../../core/state.ts';
import { extendTiles, syncParticipant } from '../tiles/index.ts';
import type { Tile } from '../tiles/index.ts';

const HINT_MS = 15_000;

let reception = storage.getCameraReception();
let selfViewHidden = storage.getSelfViewHidden();
let hintOffered = false;
let hintTimer = 0;

const isReception = (value: string): value is CameraReception => value === 'high' || value === 'low' || value === 'off';

// Applies your choice to someone's camera: on joining, and whenever they publish or change one.
export function applyDataSaver(p: Participant): void {
    if (!p.isLocal) receiveCamera(p, reception);
}

export const applyDataSaverToRoom = (room: Room): void => remotePeople(room).forEach(applyDataSaver);

function setReception(value: CameraReception): void {
    reception = value;
    storage.setCameraReception(value);
    els.dataSaverVideo.value = value;
    hideHint();
    const room = state.room;
    if (!room) return;
    for (const p of remotePeople(room)) {
        applyDataSaver(p);
        syncParticipant(p);
    }
}

function setSelfViewHidden(hidden: boolean): void {
    selfViewHidden = hidden;
    storage.setSelfViewHidden(hidden);
    if (state.room) syncParticipant(state.room.localParticipant);
}

function hideHint(): void {
    clearTimeout(hintTimer);
    els.dataSaverHint.hidden = true;
}

// Your connection got poor: offer to turn off the video you receive, if there's any to turn off.
export function offerDataSaver(quality: ConnectionQuality, p: Participant): void {
    if (!p.isLocal || quality !== ConnectionQuality.Poor || hintOffered || reception === 'off') return;
    if (!remotePeople(state.room).some((person) => liveCamera(person))) return;
    hintOffered = true;
    els.dataSaverHint.hidden = false;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(hideHint, HINT_MS);
}

export function resetDataSaver(): void {
    hideHint();
    hintOffered = false;
}

// A camera tile shows a note over the avatar when it's your own video hidden from you, or a camera you don't receive.
function renderTile(tile: Tile, p: Participant): void {
    if (tile.type !== 'camera') return;
    const selfHidden = tile.local && selfViewHidden && Boolean(liveCamera(p));
    tile.el.classList.toggle('self-hidden', selfHidden);
    const note = child(tile.el, '.data-saver-note');
    const paused = !tile.local && cameraNotReceived(p);
    note.hidden = !selfHidden && !paused;
    if (!note.hidden) setI18n(note, selfHidden ? 'room:tile.selfViewHidden' : 'room:tile.videoPaused');
}

export function initDataSaver(): void {
    els.dataSaverVideo.value = reception;
    els.dataSaverSelfView.checked = selfViewHidden;
    els.dataSaverVideo.addEventListener('change', () => {
        if (isReception(els.dataSaverVideo.value)) setReception(els.dataSaverVideo.value);
    });
    els.dataSaverSelfView.addEventListener('change', () => setSelfViewHidden(els.dataSaverSelfView.checked));
    els.dataSaverHintApply.addEventListener('click', () => {
        setReception('off');
        toast(t('room:dataSaverHint.applied'), 'info', 6000);
    });
    els.dataSaverHintClose.addEventListener('click', hideHint);
    extendTiles('data saver', {
        onTileCreated: (tile) => {
            if (tile.type !== 'camera') return;
            const note = document.createElement('small');
            note.className = 'data-saver-note';
            note.hidden = true;
            child(tile.el, '.avatar').append(note);
        },
        onTileRendered: renderTile,
    });
}
