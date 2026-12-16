// SPDX-License-Identifier: AGPL-3.0-only
// Rating the meeting after leaving it. This is its public API: other modules import from here, never from its other
// files.
export { askFeedback, feedbackClosed, initFeedback, startFeedback } from './feedback.ts';
