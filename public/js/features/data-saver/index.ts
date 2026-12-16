// SPDX-License-Identifier: AGPL-3.0-only
// Data saver: lower quality or no video from others, your own video hidden from you, and a hint on a poor connection.
// This is its public API: other modules import from here, never from its other files.
export { applyDataSaver, applyDataSaverToRoom, initDataSaver, offerDataSaver, resetDataSaver } from './data-saver.ts';
