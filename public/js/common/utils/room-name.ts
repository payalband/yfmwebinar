// SPDX-License-Identifier: AGPL-3.0-only
// Meeting names: suggested ones for new meetings, and the meeting a typed name or a pasted invite link opens.
import { isValidRoomName } from '../../../../shared/constants.ts';

export function randomRoom(): string {
    const adjectives = ['bright', 'calm', 'swift', 'bold', 'quiet', 'happy', 'clever', 'sunny', 'brave', 'cosmic'];
    const nouns = ['falcon', 'river', 'maple', 'comet', 'harbor', 'meadow', 'otter', 'summit', 'canyon', 'lotus'];
    const rnd = new Uint32Array(3);
    crypto.getRandomValues(rnd);
    return `${adjectives[rnd[0] % adjectives.length]}-${nouns[rnd[1] % nouns.length]}-${(rnd[2] % 9000) + 1000}`;
}

// The lobby URL for a meeting name, or for an invite link to this site (`origin`), or null for anything else.
// A link keeps its fragment: an end-to-end encrypted meeting's key is there.
export function lobbyUrlFor(input: string, origin: string): string | null {
    const value = input.trim();
    if (isValidRoomName(value)) return `/?room=${value}`;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const room = url.searchParams.get('room');
    return url.origin === origin && isValidRoomName(room) ? `/?room=${room}${url.hash}` : null;
}
