// SPDX-License-Identifier: AGPL-3.0-only
// The lobby's network check: can this browser reach LiveKit, and how well. This is its public API: other modules import
// from here, never from its other files.
export { initNetworkCheck } from './network-check.ts';
