// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { configureLogger, createLogger } from '../src/logger.ts';

const originalLog = console.log;
const originalError = console.error;

function capture() {
    const lines: [string, string][] = [];
    console.log = (line: string) => lines.push(['out', line]);
    console.error = (line: string) => lines.push(['err', line]);
    return lines;
}

afterEach(() => {
    console.log = originalLog;
    console.error = originalError;
    configureLogger({ level: 'silent' });
});

test('logger writes JSON lines with level, scope and fields', () => {
    configureLogger({ level: 'info', format: 'json' });
    const lines = capture();
    const log = createLogger('test');
    log.debug('hidden');
    log.info('hello', { room: 'demo' });
    log.error('boom', { error: new Error('bad') });

    assert.equal(lines.length, 2);
    const [stream, line] = lines[0];
    assert.equal(stream, 'out');
    const info = JSON.parse(line);
    assert.equal(info.level, 'info');
    assert.equal(info.scope, 'test');
    assert.equal(info.msg, 'hello');
    assert.equal(info.room, 'demo');
    assert.ok(info.time);

    assert.equal(lines[1][0], 'err');
    const error = JSON.parse(lines[1][1]);
    assert.equal(error.error.message, 'bad');
    assert.match(error.error.stack, /Error: bad/);
});

test('logger pretty format and silent level', () => {
    configureLogger({ level: 'warn', format: 'pretty' });
    const lines = capture();
    const log = createLogger('http');
    log.info('skipped');
    log.warn('GET /api/x', { status: 404, ms: 3 });
    assert.deepEqual(lines, [['err', 'WARN  [http] GET /api/x status=404 ms=3']]);

    configureLogger({ level: 'silent' });
    log.error('nothing');
    assert.equal(lines.length, 1);
});
