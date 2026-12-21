// SPDX-License-Identifier: AGPL-3.0-only
// Where tiles go on the stage: grid columns, the spotlight and the visible part of a video. No DOM access.

// Columns of the video grid for `n` tiles; narrow screens (phones) get at most two.
// A tile, as the stage lays it out.
export interface TileSlot {
    key: string;
    type: 'camera' | 'screen';
    identity: string;
    local: boolean;
    micOn?: boolean;
    camOn?: boolean;
}

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export function gridColumns(n: number, narrow: boolean): number {
    if (narrow) return n <= 2 ? 1 : 2;
    return n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
}

// Where a video of videoW x videoH shows inside a box of boxW x boxH with `object-fit: contain`: { x, y, w, h }.
// Without the video's size yet, the whole box.
export function videoContentRect(boxW: number, boxH: number, videoW: number, videoH: number): Rect {
    if (!(videoW > 0 && videoH > 0 && boxW > 0 && boxH > 0)) return { x: 0, y: 0, w: boxW, h: boxH };
    const scale = Math.min(boxW / videoW, boxH / videoH);
    const w = videoW * scale;
    const h = videoH * scale;
    return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

// Which tiles go to the big spotlight area; the rest stay in the grid (or the strip next to the spotlight).
// Your own pin wins, then the tile a host put in the spotlight for everyone (`spotlight`), then screen shares,
// then whoever has both mic and camera on (preferring the active speaker, then remote participants),
// then (speaker view) the remote participant who spoke last.
// `tiles`: [{ key, type: 'camera' | 'screen', identity, local, micOn, camOn }] in display order.
export function pickSpotlight(
    tiles: readonly TileSlot[],
    {
        pinned = null,
        spotlight = null,
        layout = 'grid',
        speaker = null,
    }: { pinned?: string | null; spotlight?: string | null; layout?: string; speaker?: string | null } = {},
): string[] {
    for (const key of [pinned, spotlight]) {
        if (key && tiles.some((t) => t.key === key)) return [key];
    }
    const screens = tiles.filter((t) => t.type === 'screen');
    if (screens.length) return screens.map((t) => t.key);
    const activeAv = tiles.length > 1 ? tiles.filter((t) => t.type === 'camera' && t.micOn && t.camOn) : [];
    if (activeAv.length) {
        const picked = activeAv.find((t) => t.identity === speaker) || activeAv.find((t) => !t.local) || activeAv[0];
        return picked ? [picked.key] : [];
    }
    if (layout !== 'speaker') return [];
    const remotes = tiles.filter((t) => t.type === 'camera' && !t.local);
    const featured = remotes.find((t) => t.identity === speaker) || remotes[0];
    return featured ? [featured.key] : [];
}
