process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { startHarness, mongodAvailable, Harness } from './helpers.js';

const SKIP = !mongodAvailable() && 'no local mongod binary (set MONGOMS_SYSTEM_BINARY)';

describe('activity log: who did what, from login to logout (real app + MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
    await h.models.UserModel.create({ email: 'hr2@test.local', passwordHash: await bcrypt.hash('Test-pass-12345', 4), name: 'Second HR', role: 'HR', status: 'active' });
  });
  after(async () => { await h?.stop(); });

  const signIn = async () => (await h.call('POST', '/auth/login', { body: { identifier: 'hr2@test.local', password: 'Test-pass-12345' } })).body.data.token as string;
  const sessionsOf = async () => (await h.call('GET', '/audit/sessions', { token: h.tokens.superAdmin })).body.data;

  test('one sign-in becomes one session with its changes counted, and the logout closes it', async () => {
    const token = await signIn();
    const edit = await h.call('PUT', '/employees/E001', { token, body: { name: 'Asha Audited' } });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal((await h.call('POST', '/auth/logout', { token, body: {} })).status, 200);

    const { rows } = await sessionsOf();
    const mine = rows.find((r: any) => r.actorEmail === 'hr2@test.local');
    assert.ok(mine, 'the sign-in shows up as a session');
    assert.equal(mine.updated, 1, 'the edit is counted in that session');
    assert.ok(mine.signedOutAt, 'the logout closed the session');
    assert.equal(mine.actorName, 'Second HR');

    // The rows of that session: the login, the edit with old and new value, the logout. All stamped with the same id.
    const log = (await h.call('GET', `/audit?session=${mine.sessionId}`, { token: h.tokens.superAdmin })).body.data;
    const actions = log.rows.map((r: any) => r.action).sort();
    assert.deepEqual(actions, ['LOGIN', 'LOGOUT', 'UPDATE']);
    const upd = log.rows.find((r: any) => r.action === 'UPDATE');
    assert.deepEqual(upd.changes.find((c: any) => c.field === 'name'), { field: 'name', oldValue: 'Asha One', newValue: 'Asha Audited' });
  });

  test('two separate sign-ins are two sessions, kept apart', async () => {
    const a = await signIn();
    await h.call('PUT', '/employees/E002', { token: a, body: { designation: 'Lead' } });
    const b = await signIn();
    await h.call('PUT', '/employees/E002', { token: b, body: { designation: 'Senior Lead' } });
    const { rows } = await sessionsOf();
    const mine = rows.filter((r: any) => r.actorEmail === 'hr2@test.local');
    assert.ok(mine.length >= 3, 'the earlier session plus these two');
    assert.ok(new Set(mine.map((r: any) => r.sessionId)).size === mine.length);
  });

  test('the plumbing collections never fill the trail', async () => {
    const token = await signIn();
    await h.call('POST', '/realtime/ticket', { token, body: {} });
    const log = (await h.call('GET', '/audit?entity=stream_tickets', { token: h.tokens.superAdmin })).body.data;
    assert.equal(log.total, 0);
  });

  test('only the Super Admin can read sessions', async () => {
    assert.equal((await h.call('GET', '/audit/sessions', { token: h.tokens.founder })).status, 403);
    assert.equal((await h.call('GET', '/audit/sessions', {})).status, 401);
  });
});

describe('manual attendance changes are listed, with who made them', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  test('an absent day marked On Duty shows in the list with the person, the day, the reason and who did it', async () => {
    const adj = await h.call('POST', '/attendance/adjust', { token: h.tokens.founder, body: { employeeCode: 'E001', businessDate: '2026-10-06', kind: 'ON_DUTY', reason: 'Client visit' } });
    assert.equal(adj.status, 200, JSON.stringify(adj.body));
    const list = await h.call('GET', '/attendance/adjustments', { token: h.tokens.founder });
    assert.equal(list.status, 200);
    const row = list.body.data.find((r: any) => r.employeeCode === 'E001' && r.businessDate === '2026-10-06');
    assert.ok(row);
    assert.equal(row.kind, 'ON_DUTY');
    assert.equal(row.reason, 'Client visit');
    assert.equal(row.status, 'ACTIVE');
    assert.equal(row.employeeName, 'Asha One');
    assert.ok(row.approvedBy);
    // The Activity Log names the record by person and day, not "undefined".
    const log = (await h.call('GET', '/audit?entity=attendance_adjustments', { token: h.tokens.superAdmin })).body.data;
    assert.match(log.rows[0].entityLabel, /E001 · 2026-10-06/);
  });

  test('employees cannot read the list', async () => {
    assert.equal((await h.call('GET', '/attendance/adjustments', { token: h.tokens.employee1 })).status, 403);
  });
});
