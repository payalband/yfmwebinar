// SPDX-License-Identifier: AGPL-3.0-only
// The host's moderation settings and what they allow everyone else to do. This is its public API: other modules import
// from here, never from its other files.
export {
    initModeration,
    localEffectiveMedia,
    localMediaPerms,
    notifyPermsChanged,
    onModerationChanged,
    openModerationDialog,
    resetModeration,
    setModeration,
} from './moderation.ts';
export { requestMediaPermission } from './requests.ts';
