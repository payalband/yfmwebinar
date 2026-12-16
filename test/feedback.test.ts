// SPDX-License-Identifier: AGPL-3.0-only
import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEEDBACK_COMMENT_MAX } from '../shared/constants.ts';
import { surveyLink } from '../public/js/features/feedback/survey-link.ts';
import { config, fakeRoomService, isRecord, withApp } from './helpers.ts';
import type { Config } from '../src/config/load.ts';

const feedbackConfig = (feedback: Partial<Config['feedback']> = {}): Config => ({
    ...config,
    feedback: { enabled: true, url: '', minSeconds: 60, ...feedback },
    metrics: { ...config.metrics, enabled: true, cacheMs: 0 },
});

const join = async (post: (path: string, body: unknown) => Promise<Response>, room: string) =>
    (await post('/api/token', { name: 'Alice', room })).json();

test('the join response says whether and how to ask for feedback', async () => {
    const url = 'https://survey.example.com/s/abc?meeting={room}';
    await withApp(feedbackConfig({ url, minSeconds: 30 }), { roomService: fakeRoomService() }, async (post) => {
        assert.deepEqual((await join(post, 'fb-join')).feedback, { minSeconds: 30, url });
    });
    await withApp(config, { roomService: fakeRoomService() }, async (post) => {
        const joined = await join(post, 'fb-off');
        assert.equal(joined.feedback, null);
        assert.equal((await post('/api/feedback', { rating: 5 }, joined.token)).status, 404);
    });
});

test('a rating needs the meeting token and 1-5 stars, and counts once per token in /metrics', async () => {
    await withApp(feedbackConfig(), { roomService: fakeRoomService() }, async (post, { base }) => {
        const { token } = await join(post, 'fb-rate');
        assert.equal((await post('/api/feedback', { rating: 5 })).status, 401);
        assert.equal((await post('/api/feedback', { rating: 5 }, 'not-a-jwt')).status, 401);
        for (const rating of [0, 6, 4.5, '5', null]) {
            assert.equal((await post('/api/feedback', { rating }, token)).status, 400, String(rating));
        }

        const res = await post('/api/feedback', { rating: 4, comment: '  Great call  ', duration: 600 }, token);
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        // Sending it again is answered the same, but doesn't count again.
        assert.equal((await post('/api/feedback', { rating: 1 }, token)).status, 200);

        const metrics = await (await fetch(`${base}/metrics`)).text();
        assert.match(metrics, /^mirotalk_meeting_rating_count 1$/m);
        assert.match(metrics, /^mirotalk_meeting_rating_sum 4$/m);
        assert.match(metrics, /^mirotalk_meeting_rating_bucket\{le="3"\} 0$/m);
        assert.match(metrics, /^mirotalk_meeting_rating_bucket\{le="4"\} 1$/m);
    });
});

test('feedback is sent as the meeting.feedback webhook: anonymous, the room from the token, the comment cut short', async () => {
    const received: unknown[] = [];
    const sink = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
            received.push(JSON.parse(body));
            res.end();
        });
    });
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', () => resolve()));
    const address = sink.address();
    assert(address && typeof address !== 'string');
    const webhooks = { urls: [`http://127.0.0.1:${address.port}/hook`], secret: '', events: ['meeting.feedback'] };
    try {
        await withApp({ ...feedbackConfig(), webhooks }, { roomService: fakeRoomService() }, async (post) => {
            const { token } = await join(post, 'fb-hook');
            const comment = ` ${'x'.repeat(FEEDBACK_COMMENT_MAX + 50)} `;
            assert.equal((await post('/api/feedback', { rating: 2, comment, duration: -5 }, token)).status, 200);
            while (!received.length) await new Promise((resolve) => setTimeout(resolve, 10));
        });
    } finally {
        await new Promise<void>((resolve) => sink.close(() => resolve()));
    }
    const [event] = received;
    assert(isRecord(event));
    assert.equal(event.event, 'meeting.feedback');
    assert.deepEqual(event.room, { name: 'fb-hook', sid: null });
    assert.deepEqual(event.feedback, { rating: 2, comment: 'x'.repeat(FEEDBACK_COMMENT_MAX), duration: null });
});

test('the survey link carries only what FEEDBACK_URL asks for', () => {
    const plain = 'https://survey.example.com/s/abc';
    assert.equal(surveyLink(plain, { room: 'team-sync', rating: 4 }), plain);
    assert.equal(
        surveyLink('https://survey.example.com/s/abc?meeting={room}&stars={rating}', { room: 'a b&c', rating: 4 }),
        'https://survey.example.com/s/abc?meeting=a%20b%26c&stars=4',
    );
    assert.equal(surveyLink('https://x.example/?r={rating}', { room: 'r', rating: null }), 'https://x.example/?r=');
});
