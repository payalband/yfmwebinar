// SPDX-License-Identifier: AGPL-3.0-only
// The stage's tiles are laid out again when the room they have changes: a side panel opening or closing, the
// picture-in-picture window resizing... Those features ask for it here, without knowing who lays the tiles out
// (tiles.ts sets that up on start). It runs right away, so what's measured next already sees the new layout.
let layOut: () => void = () => {};

export function setStageLayout(fn: () => void): void {
    layOut = fn;
}

export const requestLayout = (): void => layOut();
