// SPDX-License-Identifier: AGPL-3.0-only
// Live streaming the meeting (YouTube, Twitch, Facebook, any RTMP server) and the LIVE badge. This is its public API:
// other modules import from here, never from its other files.
export { initLive, joinedLive, resetLive, syncLive } from './live.ts';
