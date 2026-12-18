// SPDX-License-Identifier: AGPL-3.0-only
// What hosts and co-hosts do: mute, turn off cameras, remove, roles, the spotlight for everyone and the lock. This is
// its public API: other modules import from here, never from its other files.
export {
    initHostUi,
    onRoleAttributeChanged,
    resetHost,
    roomLocked,
    roomModeration,
    roomWaitingRoom,
    setLocked,
    setRole,
} from './host.ts';
export { syncPermissionRequests } from './requests.ts';
