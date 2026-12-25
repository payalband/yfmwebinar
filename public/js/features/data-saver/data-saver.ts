// SPDX-License-Identifier: AGPL-3.0-only
// Data saver, for slow or metered connections: receive other people's cameras in best or low quality (never off, so
// cameras always stay visible even when the connection is slow), and hide your own video from yourself. Kept in this
// browser.
import { cameraNotReceived, liveCamera, receiveCamera } from '../../infrastructure/livekit/index.ts';
import type { CameraReception, ConnectionQuality, Participant, Room } from '../../infrastructure/livekit/index.ts';
import * as storage from '../../infrastructure/storage.ts';
import { child, els } from '../../common/dom.ts';
import { setI18n } from '../../common/i18n.ts';
import { remotePeople } from '../../common/utils.ts';
import { state } from '../../core/state.ts';
import { extendTiles, syncParticipant } from '../tiles/index.ts';
import type { Tile } from '../tiles/index.ts';

let reception = storage.getCameraReception();
let selfViewHidden = storage.getSelfViewHidden();

const isReception = (value: string): value is CameraReception => value === 'high' || value === 'low';

// Applies your choice to someone's camera: on joining, and whenever they publish or change one.
export function applyDataSaver(p: Participant): void {
    if (!p.isLocal) receiveCamera(p, reception);
}

export const applyDataSaverToRoom = (room: Room): void => remotePeople(room).forEach(applyDataSaver);

function setReception(value: CameraReception): void {
    reception = value === 'low' ? 'low' : 'high';
    storage.setCameraReception(reception);
    els.dataSaverVideo.value = reception;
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
    els.dataSaverHint.hidden = true;
}

// Keep remote cameras on even when the connection is slow: never prompt to turn off incoming video.
export function offerDataSaver(_quality: ConnectionQuality, _p: Participant): void {
    hideHint();
}

export function resetDataSaver(): void {
    hideHint();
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
    els.dataSaverHintApply.addEventListener('click', hideHint);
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
