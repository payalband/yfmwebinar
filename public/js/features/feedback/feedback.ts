// SPDX-License-Identifier: AGPL-3.0-only
// Rating the meeting: once you leave it, a dialog asks how it was (1-5 stars and an optional comment), sent with
// the meeting's token, anonymously. Not after short visits (FeedbackSettings.minSeconds), and only once per meeting.
import { FEEDBACK_RATING_MAX } from '../../../../shared/constants.ts';
import type { FeedbackSettings } from '../../../../shared/api.ts';
import { sendFeedback } from '../../infrastructure/api.ts';
import { els, showError } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { openModal } from '../../common/ui/focus.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget, guarded } from '../../common/utils.ts';
import { state } from '../../core/state.ts';
import { surveyLink } from './survey-link.ts';

// The meeting you're in (or the one the dialog asks about, once you've left it).
interface Meeting {
    room: string;
    token: string;
    joinedAt: number;
    settings: FeedbackSettings;
}

let current: Meeting | null = null;
let asking: (Meeting & { duration: number }) | null = null;

const stars = (): HTMLInputElement[] => [...els.feedbackStars.querySelectorAll<HTMLInputElement>('input')];

function selectedRating(): number | null {
    const rating = Number(stars().find((input) => input.checked)?.value);
    return rating >= 1 && rating <= FEEDBACK_RATING_MAX ? rating : null;
}

function render() {
    const rating = selectedRating();
    for (const input of stars()) input.parentElement?.classList.toggle('on', Number(input.value) <= (rating ?? 0));
    els.feedbackRatingText.textContent = rating ? t(`room:feedback.ratings.${rating}`) : '';
    els.feedbackSend.disabled = !rating;
    const url = asking?.settings.url;
    els.feedbackSurvey.hidden = !url;
    if (url && asking) els.feedbackSurvey.href = surveyLink(url, { room: asking.room, rating });
}

// On joining: the token is kept, as it's what the rating is sent with after leaving.
export function startFeedback(room: string, settings: FeedbackSettings | null): void {
    current = settings ? { room, token: state.token, joinedAt: Date.now(), settings } : null;
}

// On leaving.
export function askFeedback(): void {
    const left = current;
    current = null;
    if (!left) return;
    const duration = Math.round((Date.now() - left.joinedAt) / 1000);
    if (duration < left.settings.minSeconds) return;
    asking = { ...left, duration };
    els.feedbackForm.reset();
    showError(els.feedbackError, '');
    render();
    openModal(els.feedbackDialog, { focus: stars()[0], returnFocus: els.joinBtn });
}

// Resolves once the dialog asking for a rating is closed (right away when it isn't open).
export function feedbackClosed(): Promise<void> {
    if (!els.feedbackDialog.open) return Promise.resolve();
    return new Promise((resolve) => els.feedbackDialog.addEventListener('close', () => resolve(), { once: true }));
}

function submit(): Promise<void> {
    return guarded('feedback', async () => {
        const meeting = asking;
        const rating = selectedRating();
        if (!meeting || !rating) return;
        els.feedbackSend.disabled = true;
        try {
            await sendFeedback(meeting.token, {
                rating,
                comment: els.feedbackComment.value.trim(),
                duration: meeting.duration,
            });
            if (asking === meeting) els.feedbackDialog.close();
            toast(t('room:feedback.thanks'));
        } catch (err) {
            showError(els.feedbackError, errorMessage(err));
        } finally {
            els.feedbackSend.disabled = !selectedRating();
        }
    });
}

// Going to the survey sends the rating too, if there is one, and closes the dialog (the survey opens in a new tab).
function openSurvey() {
    if (selectedRating()) return submit();
    els.feedbackDialog.close();
}

export function initFeedback(): void {
    els.feedbackStars.addEventListener('change', render);
    els.feedbackForm.addEventListener('submit', (e) => {
        e.preventDefault();
        void submit();
    });
    els.feedbackSurvey.addEventListener('click', fireAndForget(openSurvey));
    els.feedbackClose.addEventListener('click', () => els.feedbackDialog.close());
    els.feedbackDialog.addEventListener('close', () => {
        asking = null;
        els.feedbackForm.reset();
    });
}
