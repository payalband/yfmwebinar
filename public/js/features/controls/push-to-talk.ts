// SPDX-License-Identifier: AGPL-3.0-only
// Push-to-talk: while muted, holding Space unmutes the microphone and letting go mutes it again.
import { els, targetElement } from '../../common/dom.ts';
import { isMicrophoneOn } from '../../infrastructure/livekit/index.ts';
import { state } from '../../core/state.ts';

// Where Space already means something (typing, pressing a button, picking an option), it's left alone.
const SPACE_IN_USE =
    'input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), ' +
    '[role="button"], [role="checkbox"], [role="menuitem"], [role="option"], [role="radio"], [role="slider"], ' +
    '[role="switch"], [role="tab"], [role="textbox"]';

const isPlainSpace = (e: KeyboardEvent) => e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;

function spaceInUse(e: KeyboardEvent): boolean {
    const target = targetElement(e);
    return !!target && (!!target.closest(SPACE_IN_USE) || els.whiteboard.contains(target));
}

export function initPushToTalk(setMicrophoneOn: (on: boolean) => Promise<void> | undefined): void {
    // The unmute in progress or done while Space is held; null when push-to-talk isn't active.
    let unmuting: Promise<void> | null = null;

    const release = async () => {
        if (!unmuting) return;
        const pending = unmuting;
        unmuting = null;
        // A quick tap releases before the unmute finishes; muting waits for it, or it would be skipped.
        await pending;
        await setMicrophoneOn(false);
    };

    document.addEventListener('keydown', (e) => {
        if (!isPlainSpace(e)) return;
        if (unmuting) {
            // Held down: the key repeats, which mustn't scroll the page.
            e.preventDefault();
            return;
        }
        const room = state.room;
        if (e.repeat || !room || state.attendee || isMicrophoneOn(room) || spaceInUse(e)) return;
        e.preventDefault();
        unmuting = setMicrophoneOn(true) ?? Promise.resolve();
    });
    document.addEventListener('keyup', (e) => {
        if (e.code === 'Space') void release();
    });
    // Switching windows while holding Space never delivers its keyup.
    window.addEventListener('blur', () => void release());
}
