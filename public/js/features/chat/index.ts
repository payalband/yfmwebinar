// SPDX-License-Identifier: AGPL-3.0-only
// The chat panel: messages to everyone or in private, files, emoji and Download chat. This is its public API: other
// modules import from here, never from its other files.
export {
    addPresenceEvent,
    canMessagePrivately,
    initChat,
    openPrivateChat,
    registerChat,
    resetChat,
    unregisterChat,
    updateChatRecipients,
} from './chat.ts';
