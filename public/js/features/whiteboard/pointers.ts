// SPDX-License-Identifier: AGPL-3.0-only
// Everyone's pointer on the whiteboard (Excalidraw "collaborators"), from the `pointer` messages they send.
import { colorFor, displayName } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import type { PointerMessage } from './sync.ts';

// Someone's pointer, as Excalidraw draws it.
export interface BoardCollaborator {
    id: string;
    username: string;
    pointer: Pick<PointerMessage, 'x' | 'y' | 'tool'>;
    button: PointerMessage['button'];
    color: { background: string; stroke: string };
}

// What is used of Excalidraw's API.
export interface CollaboratorScene {
    updateScene(scene: { collaborators: Map<string, BoardCollaborator> }): void;
}

// Someone's pointer goes away when it hasn't moved for this long.
const POINTER_IDLE_MS = 5000;

// `api()` is Excalidraw's API once the board is ready, or null. `requestFrame` / `cancelFrame` can be replaced
// (tests).
export function createPointers(
    api: () => CollaboratorScene | null,
    {
        requestFrame = (cb) => requestAnimationFrame(cb),
        cancelFrame = (id) => cancelAnimationFrame(id),
    }: { requestFrame?: (cb: () => void) => number; cancelFrame?: (id: number) => void } = {},
) {
    const collaborators = new Map<string, { collaborator: BoardCollaborator; timer: ReturnType<typeof setTimeout> }>(); // by identity
    let frame = 0;

    // At most once per frame.
    function render(): void {
        if (frame) return;
        frame = requestFrame(() => {
            frame = 0;
            api()?.updateScene({
                collaborators: new Map([...collaborators].map(([id, { collaborator }]) => [id, collaborator])),
            });
        });
    }

    function remove(identity: string): void {
        const entry = collaborators.get(identity);
        if (!entry) return;
        clearTimeout(entry.timer);
        collaborators.delete(identity);
        render();
    }

    function move(participant: ParticipantLike, { x, y, tool, button }: Omit<PointerMessage, 'type'>): void {
        const { identity } = participant;
        clearTimeout(collaborators.get(identity)?.timer);
        const color = colorFor(identity);
        collaborators.set(identity, {
            collaborator: {
                id: identity,
                username: displayName(participant),
                pointer: { x, y, tool },
                button,
                color: { background: color, stroke: color },
            },
            timer: setTimeout(() => remove(identity), POINTER_IDLE_MS),
        });
        render();
    }

    // Leaving the meeting: nothing is drawn on a board that may be gone by the next frame.
    function clear(): void {
        collaborators.forEach(({ timer }) => clearTimeout(timer));
        collaborators.clear();
        cancelFrame(frame);
        frame = 0;
    }

    return { move, remove, clear };
}
