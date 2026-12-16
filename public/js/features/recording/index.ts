// SPDX-License-Identifier: AGPL-3.0-only
// Recording the meeting, with LiveKit Egress or in the browser, and the REC badge. This is its public API: other
// modules import from here, never from its other files.
export { initRecording, joinedRecording, resetRecording, setRecording, syncRecording } from './recording.ts';
