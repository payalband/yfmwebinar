// SPDX-License-Identifier: AGPL-3.0-only
// The meeting's duration and its time limit. This is its public API: other modules import from here, never from its
// other files.
export { endedByTimeLimit, startMeetingTimer, stopMeetingTimer, syncMeetingTimer } from './meeting-timer.ts';
