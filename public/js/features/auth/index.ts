// SPDX-License-Identifier: AGPL-3.0-only
// Host sign-in and sign-out in the lobby (password or single sign-on). This is its public API: other modules import
// from here, never from its other files.
export { auth, initAuth, onAuthChanged, onLeavingForSso } from './auth.ts';
