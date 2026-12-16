// SPDX-License-Identifier: AGPL-3.0-only
// The link to the operator's own survey (FEEDBACK_URL). It carries only what the operator asks for, with "{room}" and
// "{rating}" in it, e.g. https://survey.example.com/s/abc?meeting={room}&stars={rating}.
export function surveyLink(url: string, { room, rating }: { room: string; rating: number | null }): string {
    return url.replace(/\{(room|rating)\}/g, (_, key: string) =>
        encodeURIComponent(key === 'room' ? room : (rating ?? '')),
    );
}
