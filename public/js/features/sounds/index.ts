// SPDX-License-Identifier: AGPL-3.0-only
// Notification chimes and the speaker test tone. This is its public API: other modules import from here, never from its
// other files.
export { getToneUrl, playSound, setSoundsEnabled, soundsEnabled } from './tone.ts';
