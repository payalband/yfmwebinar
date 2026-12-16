// SPDX-License-Identifier: AGPL-3.0-only
// The Embed API: a site showing the meeting in an iframe controls it with postMessage and hears what happens in it.
// This is its public API: other modules import from here, never from its other files.
export {
    embedJoined,
    embedLeft,
    embedMediaChanged,
    embedParticipantJoined,
    embedParticipantLeft,
    initEmbed,
} from './bridge.ts';
