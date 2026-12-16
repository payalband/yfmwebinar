// SPDX-License-Identifier: AGPL-3.0-only
// What hosts and co-hosts may do in the app (public/js/features/host/policy.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    canRemoveRole,
    otherRoleChange,
    ownRoleChange,
    rejoinAfterRemoval,
} from '../public/js/features/host/policy.ts';

test('hosts remove anyone; co-hosts only guests; guests nobody', () => {
    assert.equal(canRemoveRole('host', 'cohost'), true);
    assert.equal(canRemoveRole('cohost', ''), true);
    assert.equal(canRemoveRole('cohost', 'cohost'), false);
    assert.equal(canRemoveRole('cohost', 'host'), false);
    assert.equal(canRemoveRole('', ''), false);
});

test('someone removed can come back unless the room is locked, by asking with the waiting room on', () => {
    assert.equal(rejoinAfterRemoval({ locked: true, waitingRoom: true }), '');
    assert.equal(rejoinAfterRemoval({ locked: false, waitingRoom: true }), 'waitingRoom');
    assert.equal(rejoinAfterRemoval({ locked: false, waitingRoom: false }), 'open');
});

test('role changes are announced', () => {
    assert.deepEqual(ownRoleChange('', 'host'), { key: 'youHost', ms: 5000 });
    assert.deepEqual(ownRoleChange('', 'cohost'), { key: 'youCohost', ms: 6000 });
    assert.deepEqual(ownRoleChange('cohost', ''), { key: 'youNoLongerCohost', ms: 5000 });
    assert.equal(ownRoleChange('host', ''), null);
    assert.equal(ownRoleChange('host', 'host'), null);
    assert.equal(otherRoleChange('host'), 'nowHost');
    assert.equal(otherRoleChange('cohost'), 'nowCohost');
    assert.equal(otherRoleChange(''), null);
});
