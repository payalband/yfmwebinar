// SPDX-License-Identifier: AGPL-3.0-only
// The Embed API's messages (EmbedCommand / EmbedEvent in shared/api.ts): reading what a site sends, and describing
// people for what it's told. No DOM access (unit tested in Node).
import { displayName, fieldOf } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import type { EmbedCommand, EmbedParticipant } from '../../../../shared/api.ts';

// A site's message, or null if it isn't a command this version knows (or is missing what the command needs).
export function parseEmbedCommand(data: unknown): EmbedCommand | null {
    const type = fieldOf(data, 'type');
    const on = fieldOf(data, 'on');
    switch (type) {
        case 'mirotalk:join':
        case 'mirotalk:leave':
            return { type };
        case 'mirotalk:set-microphone':
        case 'mirotalk:set-camera':
            return typeof on === 'boolean' ? { type, on } : null;
        default:
            return null;
    }
}

export const embedParticipant = (p: ParticipantLike): EmbedParticipant => ({
    identity: p.identity,
    name: displayName(p),
});
