// SPDX-License-Identifier: AGPL-3.0-only
// Live captions from the captions agent: the CC button and the captions over the stage. This is its public API: other
// modules import from here, never from its other files.
export { initCaptions, resetCaptions, syncCaptions } from './captions.ts';
