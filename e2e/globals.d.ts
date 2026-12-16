// SPDX-License-Identifier: AGPL-3.0-only
// What the end-to-end tests add to the page (in page.evaluate / addInitScript). Only the tests' own code in the page
// uses these. (Document Picture-in-Picture is declared in types/browser.d.ts.)

interface Window {
    // CSP violations seen in the page (chat.spec).
    cspViolations: string[];
    // Every camera / microphone / screen track the page opened (leave-rejoin.spec).
    __tracks: MediaStreamTrack[];
    // The mailto: links the page opened (meeting.spec).
    __opened: string[];
    // How many times the page asked for the camera or microphone (meeting.spec).
    __mediaRequests: number;
    // Track reports requested by the Stats panel (stats.spec).
    __statsReads: number;
}
