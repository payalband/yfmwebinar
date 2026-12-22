// SPDX-License-Identifier: AGPL-3.0-only
import { ROLES, isModerator } from '../../../../shared/constants.ts';
import { parseRoomMeta, spotlightOf } from '../../../../shared/room-meta.ts';
import { cameraOf, microphoneOf, screenShareOf } from '../../infrastructure/livekit/index.ts';
import type { ConnectionQuality, Participant, Track, TrackPublication } from '../../infrastructure/livekit/index.ts';
import type { Spotlight } from '../../../../shared/room-meta.ts';
import { isBackCamera } from '../media/index.ts';
import { child, cloneTemplate, els, setPressed } from '../../common/dom.ts';
import { localize, setI18n, t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { closeTileMenu, wireTileMenu } from './tile-menu.ts';
import { toast } from '../../common/ui/toast.ts';
import { setStageLayout } from '../../common/ui/stage-layout.ts';
import { renderAvatar } from '../../common/ui/avatar.ts';
import {
    colorFor,
    displayName,
    gridColumns,
    isAttendee,
    pickSpotlight,
    pictureOf,
    roleOf,
} from '../../common/utils.ts';
import { createLifecycle } from '../../core/lifecycle.ts';
import type { FeatureHooks } from '../../core/lifecycle.ts';

// Other features add to the tiles without this module knowing them (host buttons, drawing on screen shares, the
// raised hand): extendTiles(name, hooks) with any of these hooks, run in the order the features registered.
// `tile` is { el, video, identity, type, local }, `type` 'camera' or 'screen'.
//   onTileCreated(tile, p)              a tile was made, before it's placed
//   onTileRendered(tile, p)             its name, role and status were updated from `p`
//   onTileMediaChanged(tile, { microphone, camera })   a camera tile's microphone / camera went on or off
//   onTileRemoved(tile)                 it's about to leave the page
//   onTilesCleared()                    every tile is gone (leaving)
export type TileType = 'camera' | 'screen';

// A tile on the stage: someone's camera or screen share.
export interface Tile {
    el: HTMLElement;
    video: HTMLVideoElement;
    track: Track | null;
    identity: string;
    type: TileType;
    local: boolean;
    micOn: boolean;
    camOn: boolean;
}

export interface TileHooks {
    onTileCreated(tile: Tile, p: Participant): void;
    onTileRendered(tile: Tile, p: Participant): void;
    onTileMediaChanged(tile: Tile, media: { microphone: boolean; camera: boolean }): void;
    onTileRemoved(tile: Tile): void;
    onTilesCleared(): void;
}

const extensions = createLifecycle<TileHooks>();

export const extendTiles = (name: string, hooks: FeatureHooks<TileHooks>): (() => void) =>
    extensions.register({ name, ...hooks });

// key `${identity}:${type}`
const tiles = new Map<string, Tile>();
const tileKey = (identity: string, type: TileType): string => `${identity}:${type}`;

// Layout (local to this browser): 'grid' or 'speaker' (the last remote speaker big, everyone else in a strip).
let layout = storage.getLayout();
// The tile pinned to the spotlight, if any.
let pinnedKey: string | null = null;
// The tile a host put in the spotlight for everyone (room metadata, see spotlightOf), if any.
let roomSpotKey: string | null = null;
// The remote participant who spoke most recently, featured in speaker view.
let speakerIdentity: string | null = null;
// While the whiteboard is shown it takes the spotlight's place, and every tile is in the strip beside it.
let besideWhiteboard = false;

function toggleFullscreen(el: HTMLElement) {
    if (!document.fullscreenEnabled) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen().catch(() => {});
}

// The dot's colour shows the quality; its label says it (LiveKit's 'excellent' | 'good' | 'poor' | 'lost' | 'unknown').
function setQuality(el: HTMLElement, quality: ConnectionQuality | 'unknown' = 'unknown') {
    el.dataset.q = quality;
    const key = 'room:tile.qualityLevel';
    setI18n(el, `[title]${key};[aria-label]${key}`, { context: quality });
}

function createTile(p: Participant, type: TileType): Tile {
    const { identity } = p;
    const el = cloneTemplate(els.tileTemplate);
    localize(el);
    el.dataset.identity = identity;
    el.classList.toggle('screen', type === 'screen');
    el.classList.toggle('local', p.isLocal);
    child(el, '.avatar span').style.setProperty('--avatar-bg', colorFor(identity));
    child(el, '.fullscreen-btn').addEventListener('click', () => toggleFullscreen(el));
    child(el, '.pin-btn').addEventListener('click', () => togglePin(tileKey(identity, type)));
    wireTileMenu(el);
    // While drawing on a screen share, double-clicks are part of the drawing.
    el.addEventListener('dblclick', () => el.classList.contains('annotating') || toggleFullscreen(el));
    if (type === 'screen') child(el, '.quality').remove();
    else setQuality(child(el, '.quality'));

    // Placed in the grid or the spotlight by updateLayout().
    const tile: Tile = {
        el,
        video: child<HTMLVideoElement>(el, 'video'),
        track: null,
        identity,
        type,
        local: p.isLocal,
        micOn: false,
        camOn: false,
    };
    extensions.run('onTileCreated', tile, p);
    return tile;
}

function getTile(p: Participant, type: TileType): Tile {
    const key = tileKey(p.identity, type);
    let tile = tiles.get(key);
    if (!tile) {
        tile = createTile(p, type);
        tiles.set(key, tile);
    }
    const name = displayName(p);
    renderAvatar(child(tile.el, '.avatar span'), name, type === 'screen' ? '' : pictureOf(p));
    const context = p.isLocal ? (type === 'screen' ? 'youScreen' : 'you') : type === 'screen' ? 'screen' : '';
    setI18n(child(tile.el, '.tile-name'), 'room:tile.name', { name, context });
    // Screen readers announce whose tile they're in (it's a group).
    setI18n(tile.el, '[aria-label]room:tile.name', { name, context });
    const role = type === 'screen' ? '' : roleOf(p);
    const roleTag = child(tile.el, '.host-tag');
    roleTag.hidden = !isModerator(role);
    setI18n(roleTag, role === ROLES.HOST ? 'common:host' : 'common:cohost');
    roleTag.classList.toggle('cohost', role === ROLES.COHOST);
    extensions.run('onTileRendered', tile, p);
    return tile;
}

function setTileTrack(tile: Tile, track: Track | null) {
    if (tile.track === track) return;
    if (tile.track) tile.track.detach(tile.video);
    tile.track = track || null;
    if (track) track.attach(tile.video);
    tile.el.classList.toggle('has-video', Boolean(track));
}

function removeTile(key: string) {
    const tile = tiles.get(key);
    if (!tile) return;
    if (document.fullscreenElement === tile.el) document.exitFullscreen().catch(() => {});
    tile.track?.detach(tile.video);
    extensions.run('onTileRemoved', tile);
    tile.el.remove();
    tiles.delete(key);
    if (pinnedKey === key) pinnedKey = null;
}

// A track that's on and received. When you stop receiving one (data saver), its publication says so at once, but
// still holds the track while LiveKit reports it unsubscribed.
const activeTrack = (pub: TrackPublication | undefined): Track | null =>
    pub?.track && !pub.isMuted && pub.isSubscribed ? pub.track : null;

export function syncParticipant(p: Participant | null | undefined): void {
    if (!state.room || !p || p.isAgent) return;
    // Webinar attendees only watch; brought on stage, they get their tile.
    if (isAttendee(p)) {
        if (tiles.has(tileKey(p.identity, 'camera')) || tiles.has(tileKey(p.identity, 'screen'))) {
            removeParticipant(p.identity);
        }
        return;
    }
    const cam = cameraOf(p);
    const mic = microphoneOf(p);
    const screen = screenShareOf(p);

    const camTile = getTile(p, 'camera');
    const camTrack = activeTrack(cam);
    setTileTrack(camTile, camTrack);
    camTile.video.classList.toggle('back-camera', p.isLocal && isBackCamera(camTrack));
    const micLive = Boolean(mic && !mic.isMuted);
    camTile.micOn = micLive;
    camTile.camOn = Boolean(camTrack);
    child(camTile.el, '.mic-off').hidden = micLive;
    extensions.run('onTileMediaChanged', camTile, { microphone: micLive, camera: Boolean(camTrack) });

    const screenTrack = activeTrack(screen);
    if (screenTrack) setTileTrack(getTile(p, 'screen'), screenTrack);
    else removeTile(tileKey(p.identity, 'screen'));

    updateLayout();
}

export function removeParticipant(identity: string): void {
    removeTile(tileKey(identity, 'camera'));
    removeTile(tileKey(identity, 'screen'));
    if (speakerIdentity === identity) speakerIdentity = null;
    updateLayout();
}

// Moves only the tiles that are out of place, so playing videos aren't needlessly re-inserted.
function place(container: HTMLElement, elements: HTMLElement[]) {
    elements.forEach((el, i) => {
        if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
    });
}

function togglePin(key: string) {
    pinnedKey = pinnedKey === key ? null : key;
    updateLayout();
}

export interface StageSnapshot {
    fullscreen: string | null;
    featured: string[];
    side: string[];
}

function orderedTiles() {
    // Your own camera first, then everyone in the order they appeared.
    return [...tiles.entries()]
        .map(([key, tile]) => ({ key, ...tile }))
        .sort((a, b) => Number(b.local && b.type === 'camera') - Number(a.local && a.type === 'camera'));
}

// What is currently shown on the stage, so the in-browser recorder follows fullscreen, pins, spotlights and views.
export function getStageSnapshot(): StageSnapshot {
    const ordered = orderedTiles();
    const fsEl = document.fullscreenElement;
    let fullscreen: string | null = null;
    if (fsEl) {
        for (const [key, tile] of tiles) {
            if (tile.el === fsEl) {
                fullscreen = key;
                break;
            }
        }
    }
    const whiteboard = besideWhiteboard && els.stage.ownerDocument === document;
    const featured = whiteboard
        ? []
        : pickSpotlight(ordered, { pinned: pinnedKey, spotlight: roomSpotKey, layout, speaker: speakerIdentity });
    const featuredSet = new Set(featured);
    const side = ordered.filter((t) => !featuredSet.has(t.key)).map((t) => t.key);
    return { fullscreen, featured, side };
}

function updateLayout() {
    const ordered = orderedTiles();
    // Not in the picture-in-picture window, which has no whiteboard.
    const whiteboard = besideWhiteboard && els.stage.ownerDocument === document;
    const featured = new Set(
        whiteboard
            ? []
            : pickSpotlight(ordered, { pinned: pinnedKey, spotlight: roomSpotKey, layout, speaker: speakerIdentity }),
    );
    place(
        els.spotlight,
        ordered.filter((t) => featured.has(t.key)).map((t) => t.el),
    );
    place(
        els.grid,
        ordered.filter((t) => !featured.has(t.key)).map((t) => t.el),
    );
    tiles.forEach((tile, key) => {
        const pinned = key === pinnedKey;
        const pin = child(tile.el, '.pin-btn');
        tile.el.classList.toggle('pinned', pinned);
        pin.setAttribute('aria-pressed', String(pinned));
        const label = pinned ? 'room:tile.unpin' : 'room:tile.pin';
        setI18n(pin, `[title]${label};[aria-label]${label}`);
        const spotlit = key === roomSpotKey;
        const spot = child(tile.el, '.spotlight-btn');
        tile.el.classList.toggle('spotlit', spotlit);
        child(tile.el, '.spotlight-tag').hidden = !spotlit;
        spot.setAttribute('aria-pressed', String(spotlit));
        const spotLabel = spotlit ? 'room:tile.removeSpotlight' : 'room:tile.spotlight';
        setI18n(spot, `[title]${spotLabel};[aria-label]${spotLabel}`);
    });

    const n = els.grid.children.length;
    // The stage may be in the picture-in-picture window, which has its own size.
    const view = els.stage.ownerDocument.defaultView || window;
    const narrow = view.matchMedia('(max-width: 560px)').matches;
    const cols = gridColumns(n, narrow);
    els.grid.style.setProperty('--cols', String(cols));
    els.grid.style.setProperty('--rows', String(Math.max(1, Math.ceil(n / cols))));
    els.spotlight.style.setProperty('--cols', String(featured.size > 1 && !narrow ? 2 : 1));
    els.stage.classList.toggle('has-spotlight', featured.size > 0);
}

export function setWhiteboardShown(shown: boolean): void {
    if (besideWhiteboard === shown) return;
    besideWhiteboard = shown;
    updateLayout();
}

function updateLayoutButton() {
    const speaker = layout === 'speaker';
    setPressed(els.btnLayout, speaker, 'active');
    setI18n(els.btnLayout, `[data-tooltip]room:controls.${speaker ? 'switchToGrid' : 'switchToSpeaker'}`);
}

function toggleLayout() {
    layout = layout === 'speaker' ? 'grid' : 'speaker';
    storage.setLayout(layout);
    updateLayoutButton();
    updateLayout();
}

export function updateSpeakers(speakers: Participant[]): void {
    const ids = new Set(speakers.map((s) => s.identity));
    tiles.forEach((tile) => tile.el.classList.toggle('speaking', tile.type === 'camera' && ids.has(tile.identity)));
    const remote = speakers.find((s) => !s.isLocal);
    if (remote && remote.identity !== speakerIdentity) {
        speakerIdentity = remote.identity;
        updateLayout();
    }
}

export function setConnectionQuality(identity: string, quality: ConnectionQuality): void {
    const tile = tiles.get(tileKey(identity, 'camera'));
    if (tile) setQuality(child(tile.el, '.quality'), quality);
}

// The spotlight for everyone ({ identity, type }) while that tile is in the meeting, or null.
export function activeRoomSpotlight(): Spotlight | null {
    const tile = roomSpotKey && tiles.get(roomSpotKey);
    return tile ? { identity: tile.identity, type: tile.type } : null;
}

function announceSpotlight(spot: Spotlight | null) {
    if (!spot) {
        toast(t('room:spotlight.off'), 'info', 5000);
        return;
    }
    const p = state.room?.getParticipantByIdentity(spot.identity);
    if (!p) return;
    const screen = spot.type === 'screen';
    const context = p.isLocal ? (screen ? 'youScreen' : 'you') : screen ? 'screen' : '';
    toast(t('room:spotlight.on', { name: displayName(p), context }), 'info', 5000);
}

// Follows the spotlight for everyone in the room metadata, on joining and whenever it changes. A new spotlight
// replaces your own pin, so everyone sees it (you can pin something else afterwards). With `announce`, everyone
// is told about a change to a tile that's in the meeting.
export function syncRoomSpotlight({ announce = false } = {}): void {
    const spot = spotlightOf(parseRoomMeta(state.room?.metadata));
    const key = spot ? tileKey(spot.identity, spot.type) : null;
    if (key === roomSpotKey) return;
    const wasActive = Boolean(activeRoomSpotlight());
    roomSpotKey = key;
    if (key) pinnedKey = null;
    updateLayout();
    if (announce && (key ? tiles.has(key) : wasActive)) announceSpotlight(spot);
}

export function clearTiles(): void {
    closeTileMenu();
    tiles.forEach((tile) => tile.track?.detach(tile.video));
    tiles.clear();
    extensions.run('onTilesCleared');
    pinnedKey = null;
    roomSpotKey = null;
    speakerIdentity = null;
    els.spotlight.replaceChildren();
    els.grid.replaceChildren();
    els.stage.classList.remove('has-spotlight');
}

export function initTiles(): void {
    setStageLayout(updateLayout);
    els.btnLayout.addEventListener('click', toggleLayout);
    updateLayoutButton();
    let resizeRaf = 0;
    window.addEventListener('resize', () => {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(updateLayout);
    });
}
