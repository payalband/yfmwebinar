// SPDX-License-Identifier: AGPL-3.0-only
// Webinar mode: attendees watch until a host brings them on stage. This is its public API: other modules import from
// here, never from its other files.
export {
    initWebinar,
    onAttendeeAttributeChanged,
    resetWebinar,
    roomWebinar,
    setAttendee,
    setWebinarOn,
} from './webinar.ts';
