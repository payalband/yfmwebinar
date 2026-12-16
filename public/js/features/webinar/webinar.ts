// SPDX-License-Identifier: AGPL-3.0-only
// Webinar mode: the host's switch (Room access dialog), the Webinar tag and what you can do as an attendee.
// The server decides who's an attendee (see ATTENDEE_ATTRIBUTE): attendees watch, chat and raise their hand; they
// have no tile and can't publish until a host brings them on stage (People panel, see setStage in host.ts).
import { ATTENDEE_ATTRIBUTE } from '../../../../shared/constants.ts';
import { isWebinarOn, parseRoomMeta } from '../../../../shared/room-meta.ts';
import { hostAction } from '../../infrastructure/api.ts';
import { els } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { setState, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { playSound } from '../sounds/index.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, guarded, isAttendee } from '../../common/utils.ts';
import type { ParticipantLike } from '../../common/utils.ts';
import { unpublishAll } from '../../infrastructure/livekit/index.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';

export const roomWebinar = (room: Room | null | undefined): boolean => isWebinarOn(parseRoomMeta(room?.metadata));

export function setWebinarOn(on: boolean): void {
    els.roomWebinar.hidden = !on;
    els.webinarToggle.checked = on;
    setState({ webinar: on });
}

// Attendees have no microphone, camera or screen share buttons (.is-attendee), and can't draw on shared screens
// or the whiteboard (those follow the moderation settings, see moderation.ts).
export function setAttendee(attendee: boolean): void {
    els.room.classList.toggle('is-attendee', attendee);
    setState({ attendee });
}

// A host brought you on stage or moved you back to the audience. Returns whether that happened.
export function onAttendeeAttributeChanged(changed: Record<string, string>, p: ParticipantLike): boolean {
    if (!(ATTENDEE_ATTRIBUTE in changed) || !p.isLocal) return false;
    const attendee = isAttendee(p);
    if (attendee === state.attendee) return false;
    setAttendee(attendee);
    if (attendee) {
        // LiveKit takes away the right to publish; the camera, microphone and screen capture are stopped here too.
        if (state.room) unpublishAll(state.room);
        toast(t('room:webinar.movedToAudience'), 'info', 6000);
    } else {
        toast(t('room:webinar.onStage'), 'info', 8000);
        void playSound('hand');
    }
    return true;
}

function setWebinar(enabled: boolean): Promise<void> {
    return guarded('webinar', async () => {
        els.webinarToggle.disabled = true;
        try {
            await hostAction(state.token, 'webinar', { enabled });
            // Remembered for the next meeting you start, like the waiting room.
            storage.setWebinar(enabled);
            setWebinarOn(enabled);
            toast(t(enabled ? 'people:webinar.on' : 'people:webinar.off'), 'info', 6000);
        } catch (err) {
            els.webinarToggle.checked = state.webinar;
            toast(errorMessage(err), 'error');
        } finally {
            els.webinarToggle.disabled = false;
        }
    });
}

export function resetWebinar(): void {
    setWebinarOn(false);
    setAttendee(false);
}

export function initWebinar(): void {
    els.webinarToggle.addEventListener('change', () => void setWebinar(els.webinarToggle.checked));
}
