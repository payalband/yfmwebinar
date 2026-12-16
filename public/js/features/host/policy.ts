// SPDX-License-Identifier: AGPL-3.0-only
// What hosts and co-hosts may do, as plain functions of the roles involved (no DOM or app state, unit tested in
// Node). The server enforces the same rules; these decide what the app offers.
import { ROLES, isModerator } from '../../../../shared/constants.ts';

// How someone who is removed can come back (see rejoinAfterRemoval).
export type Rejoin = '' | 'waitingRoom' | 'open';

// What you're told when your own role changes: a people:roles.* key, shown for `ms`.
export interface OwnRoleChange {
    key: 'youHost' | 'youCohost' | 'youNoLongerCohost';
    ms: number;
}

// Co-hosts can't remove the host or each other.
export const canRemoveRole = (myRole: string, theirRole: string): boolean =>
    myRole === ROLES.HOST || (isModerator(myRole) && !isModerator(theirRole));

// Whether someone who is removed can come straight back: not while the room is locked (''), only by asking with
// the waiting room on ('waitingRoom'), or just by joining again ('open').
export const rejoinAfterRemoval = ({ locked, waitingRoom }: { locked: boolean; waitingRoom: boolean }): Rejoin =>
    locked ? '' : waitingRoom ? 'waitingRoom' : 'open';

// What you're told when your own role changes from `was` to `now`: { key (people:roles.*), ms }, or null.
export function ownRoleChange(was: string, now: string): OwnRoleChange | null {
    if (now === was) return null;
    if (now === ROLES.HOST) return { key: 'youHost', ms: 5000 };
    if (now === ROLES.COHOST) return { key: 'youCohost', ms: 6000 };
    if (was === ROLES.COHOST) return { key: 'youNoLongerCohost', ms: 5000 };
    return null;
}

// What everyone else is told when someone else becomes host or co-host (people:roles.*), or null.
export function otherRoleChange(now: string): 'nowHost' | 'nowCohost' | null {
    if (now === ROLES.HOST) return 'nowHost';
    if (now === ROLES.COHOST) return 'nowCohost';
    return null;
}
