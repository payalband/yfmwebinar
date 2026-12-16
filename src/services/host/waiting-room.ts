// SPDX-License-Identifier: AGPL-3.0-only
import { canShareScreen } from '../../../shared/room-meta.ts';
import type { IssueJoin } from '../livekit/tokens.ts';
import type { RoomAccess } from '../room-access.ts';
import type { RoomSettings } from '../room-settings.ts';
import type { IssueGuestJoin, WaitingRoom } from '../waiting-room.ts';

// Letting people in from the waiting room (`waitingRoom`, services/waiting-room.ts), and turning it on or off.
export function createWaitingRoomControls({
    waitingRoom,
    roomAccess,
    roomSettings,
    issueJoin,
}: {
    waitingRoom: WaitingRoom;
    roomAccess: Pick<RoomAccess, 'letIn'>;
    roomSettings: Pick<RoomSettings, 'getModeration' | 'getWebinar' | 'isE2ee' | 'setWaitingRoom'>;
    issueJoin: IssueJoin;
}) {
    // Issues the join response for a guest let in from the waiting room (roomAccess.letIn checks their name and
    // seat again). Webinar mode is checked now too, as a host may have turned it on or off meanwhile.
    const letIn =
        (room: string): IssueGuestJoin =>
        async (request) => {
            const identity = await roomAccess.letIn(room, request.name);
            const shareScreen = canShareScreen(await roomSettings.getModeration(room), '');
            const attendee = await roomSettings.getWebinar(room);
            return issueJoin({
                name: request.name,
                room,
                isHost: false,
                identity,
                locked: request.locked,
                shareScreen,
                attendee,
                e2ee: await roomSettings.isE2ee(room),
            });
        };

    const list = (room: string) => waitingRoom.list(room);

    // Turning the waiting room off lets everyone who is waiting in. Returns how many were let in.
    async function setEnabled(room: string, enabled: boolean): Promise<number> {
        await roomSettings.setWaitingRoom(room, enabled);
        return enabled ? 0 : waitingRoom.admitAll(room, letIn(room));
    }

    const admit = (room: string, id: string): Promise<void> => waitingRoom.admit(room, id, letIn(room));

    // Returns how many were let in.
    const admitAll = (room: string): Promise<number> => waitingRoom.admitAll(room, letIn(room));

    const deny = (room: string, id: string): Promise<void> => waitingRoom.deny(room, id);

    return { list, setEnabled, admit, admitAll, deny };
}

export type WaitingRoomControls = ReturnType<typeof createWaitingRoomControls>;
