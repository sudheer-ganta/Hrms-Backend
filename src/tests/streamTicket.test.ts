process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';
import { streamTicketService } from '../modules/realtime/streamTicket.service.js';

const SKIP = !mongodAvailable() && 'no local mongod binary (set MONGOMS_SYSTEM_BINARY)';

describe('live-update stream: a ticket, never the login token (real app + MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  test('the login token in the web address no longer signs anyone in', async () => {
    const r = await h.call('GET', `/attendance/stats?token=${h.tokens.founder}`, {});
    assert.equal(r.status, 401);
    const stream = await h.call('GET', `/realtime/stream?token=${h.tokens.founder}`, {});
    assert.equal(stream.status, 401);
  });

  test('asking for a ticket needs a signed-in user', async () => {
    assert.equal((await h.call('POST', '/realtime/ticket', { body: {} })).status, 401);
    const ok = await h.call('POST', '/realtime/ticket', { token: h.tokens.founder, body: {} });
    assert.equal(ok.status, 200);
    assert.match(ok.body.data.ticket, /^[0-9a-f]{64}$/);
    assert.equal(ok.body.data.expiresInSeconds, 30);
  });

  test('a ticket works once, and a made-up or empty one never works', async () => {
    const { ticket } = (await h.call('POST', '/realtime/ticket', { token: h.tokens.founder, body: {} })).body.data;
    const userId = await streamTicketService.redeem(ticket);
    assert.ok(userId, 'the first use is accepted');
    assert.equal(await streamTicketService.redeem(ticket), null, 'the second use is refused');
    assert.equal(await streamTicketService.redeem('a'.repeat(64)), null);
    assert.equal(await streamTicketService.redeem(''), null);
    const viaRoute = await h.call('GET', `/realtime/stream?ticket=${'b'.repeat(64)}`, {});
    assert.equal(viaRoute.status, 401);
  });
});
