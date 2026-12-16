// SPDX-License-Identifier: AGPL-3.0-only
// Picture-in-picture: the meeting in a floating window. This is its public API: other modules import from here, never
// from its other files.
export { closePip, disablePip, enablePip, initPip } from './pip.ts';
