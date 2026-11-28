import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';
import { streamTicketService, TICKET_TTL_MS } from '../modules/realtime/streamTicket.service.js';
import { streamRegistry } from '../modules/realtime/streamRegistry.js';
import { realtimeConfig } from '../modules/realtime/realtime.routes.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;

describe('S-1 stream ticket service (unit)', () => {
  test('a ticket works once', () => {
    const { ticket } = streamTicketService.issue('u1', 0);
    assert.deepEqual(streamTicketService.consume(ticket), { userId: 'u1', tokenVersion: 0 });
    assert.equal(streamTicketService.consume(ticket), null);
  });

  test('a ticket expires: valid at the limit, dead one millisecond later (and is still burned)', () => {
    const t0 = Date.now();
    const a = streamTicketService.issue('u1', 3, t0).ticket;
    assert.deepEqual(streamTicketService.consume(a, t0 + TICKET_TTL_MS), { userId: 'u1', tokenVersion: 3 });
    const b = streamTicketService.issue('u1', 3, t0).ticket;
    assert.equal(streamTicketService.consume(b, t0 + TICKET_TTL_MS + 1), null);
    assert.equal(streamTicketService.consume(b, t0), null);
  });

  test('garbage, empty and oversized tickets are rejected; tickets are random', () => {
    assert.equal(streamTicketService.consume(''), null);
    assert.equal(streamTicketService.consume('nope'), null);
    assert.equal(streamTicketService.consume('x'.repeat(5000)), null);
    const a = streamTicketService.issue('u1', 0).ticket;
    const b = streamTicketService.issue('u1', 0).ticket;
    assert.notEqual(a, b);
    assert.ok(a.length >= 43);
  });
});

describe('S-1 realtime stream authentication (integration)', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  const getTicket = async (token: string): Promise<string> => {
    const r = await h.call('POST', '/realtime/ticket', { token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data.ticket;
  };

  /** Opens the stream; returns the HTTP status plus the first chunk of text when it is an event stream. */
  const openStream = async (query: string, headers: Record<string, string> = {}) => {
    const ctl = new AbortController();
    const res = await fetch(`${h.base}/realtime/stream${query}`, { headers, signal: ctl.signal });
    let first = '';
    if (res.status === 200) {
      const reader = res.body!.getReader();
      first = new TextDecoder().decode((await reader.read()).value);
    }
    ctl.abort();
    return { status: res.status, type: res.headers.get('content-type') ?? '', first };
  };

  test('the login JWT in ?token= is rejected on ordinary API routes (all roles)', async () => {
    for (const jwt of [h.tokens.superAdmin, h.tokens.founder, h.tokens.employee1]) {
      for (const path of ['/auth/me', '/employees', '/payroll/runs', '/settings']) {
        const res = await fetch(`${h.base}${path}?token=${encodeURIComponent(jwt)}`);
        assert.equal(res.status, 401, `${path} must not accept a JWT from the URL`);
      }
    }
  });

  test('the same JWT in the Authorization header still works (header auth unchanged)', async () => {
    assert.equal((await h.call('GET', '/auth/me', { token: h.tokens.employee1 })).status, 200);
    assert.equal((await h.call('GET', '/employees', { token: h.tokens.founder })).status, 200);
  });

  test('the login JWT is rejected by the stream in every URL form', async () => {
    const jwt = h.tokens.superAdmin;
    for (const q of [`?token=${jwt}`, `?ticket=${jwt}`, `?access_token=${jwt}`, '']) {
      const r = await openStream(q);
      assert.equal(r.status, 401, `stream must reject query "${q.slice(0, 12)}"`);
    }
  });

  test('a Bearer header alone no longer opens the stream (ticket required)', async () => {
    assert.equal((await openStream('', { Authorization: `Bearer ${h.tokens.superAdmin}` })).status, 401);
  });

  test('ticket issuing needs header authentication and never echoes the JWT', async () => {
    assert.equal((await h.call('POST', '/realtime/ticket')).status, 401);
    const viaQuery = await fetch(`${h.base}/realtime/ticket?token=${h.tokens.founder}`, { method: 'POST' });
    assert.equal(viaQuery.status, 401);

    const r = await h.call('POST', '/realtime/ticket', { token: h.tokens.employee1 });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.expiresInSeconds, TICKET_TTL_MS / 1000);
    assert.ok(!JSON.stringify(r.body).includes(h.tokens.employee1));
    assert.notEqual(r.body.data.ticket, h.tokens.employee1);
  });

  test('a valid ticket opens the event stream, exactly once', async () => {
    const ticket = await getTicket(h.tokens.employee1);
    const first = await openStream(`?ticket=${encodeURIComponent(ticket)}`);
    assert.equal(first.status, 200);
    assert.match(first.type, /text\/event-stream/);
    assert.match(first.first, /event: init/);
    const replay = await openStream(`?ticket=${encodeURIComponent(ticket)}`);
    assert.equal(replay.status, 401, 'a used ticket must not work again');
  });

  test('a ticket is useless on ordinary API routes', async () => {
    const ticket = await getTicket(h.tokens.superAdmin);
    for (const path of ['/auth/me', '/employees']) {
      assert.equal((await fetch(`${h.base}${path}?ticket=${ticket}`)).status, 401);
      assert.equal((await fetch(`${h.base}${path}`, { headers: { Authorization: `Bearer ${ticket}` } })).status, 401);
    }
  });

  test('a ticket does not survive logout / token revocation', async () => {
    const jwt = (await h.call('POST', '/auth/login', { body: { identifier: 'e2@test.local', password: 'Test-pass-12345' } })).body.data.token;
    const ticket = await getTicket(jwt);
    const out = await h.call('POST', '/auth/logout', { token: jwt });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal((await openStream(`?ticket=${ticket}`)).status, 401);
    assert.equal((await h.call('POST', '/realtime/ticket', { token: jwt })).status, 401, 'revoked JWT cannot mint tickets');
  });

  test('a ticket does not survive the account being deactivated', async () => {
    const jwt = (await h.call('POST', '/auth/login', { body: { identifier: 'e1@test.local', password: 'Test-pass-12345' } })).body.data.token;
    const ticket = await getTicket(jwt);
    await h.models.UserModel.updateOne({ email: 'e1@test.local' }, { status: 'inactive' });
    try {
      assert.equal((await openStream(`?ticket=${ticket}`)).status, 401);
    } finally {
      await h.models.UserModel.updateOne({ email: 'e1@test.local' }, { status: 'active' });
    }
  });

  test('a tampered or random ticket is rejected', async () => {
    const ticket = await getTicket(h.tokens.founder);
    assert.equal((await openStream(`?ticket=${ticket}x`)).status, 401);
    assert.equal((await openStream('?ticket=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status, 401);
    assert.equal((await openStream(`?ticket[]=${ticket}`)).status, 401);
  });

  // ---- open connections, concurrency, logging ----

  const openLive = async (ticket: string) => {
    const ctl = new AbortController();
    const res = await fetch(`${h.base}/realtime/stream?ticket=${encodeURIComponent(ticket)}`, { signal: ctl.signal });
    const reader = res.status === 200 ? res.body!.getReader() : null;
    if (reader) await reader.read(); // the init event
    return { status: res.status, reader, ctl };
  };
  /** Resolves true if the server ends the stream within `ms`, false if it is still open. */
  const endsWithin = async (reader: ReadableStreamDefaultReader<Uint8Array>, ms: number) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const r = await Promise.race([reader.read(), new Promise<'tick'>((ok) => setTimeout(() => ok('tick'), 50))]);
      if (r !== 'tick' && r.done) return true;
    }
    return false;
  };
  const loginJwt = async (id: string) =>
    (await h.call('POST', '/auth/login', { body: { identifier: id, password: 'Test-pass-12345' } })).body.data.token as string;

  test('concurrent attempts to use one ticket: exactly one succeeds', async () => {
    const ticket = await getTicket(h.tokens.founder);
    const results = await Promise.all(Array.from({ length: 25 }, () => openStream(`?ticket=${ticket}`)));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(results.filter((r) => r.status === 401).length, 24);
  });

  test('an open stream is closed immediately when the user logs out', async () => {
    const jwt = await loginJwt('e2@test.local');
    const live = await openLive(await getTicket(jwt));
    assert.equal(live.status, 200);
    assert.equal(streamRegistry.count() > 0, true);
    assert.equal((await h.call('POST', '/auth/logout', { token: jwt })).status, 200);
    assert.equal(await endsWithin(live.reader!, 2000), true, 'stream must end on logout (heartbeat is 20 s, so this is the immediate path)');
    live.ctl.abort();
  });

  test('an open stream is closed when the sessions of the user are revoked ("log out everywhere")', async () => {
    const jwt = await loginJwt('e2@test.local');
    const live = await openLive(await getTicket(jwt));
    const me = (await h.call('GET', '/auth/me', { token: jwt })).body.data;
    await h.services.authService.revokeSessions(me.id);
    assert.equal(await endsWithin(live.reader!, 2000), true);
    live.ctl.abort();
  });

  test('an open stream is closed when the account is deactivated or deleted behind the registry back (heartbeat re-check)', async () => {
    const before = realtimeConfig.heartbeatMs;
    realtimeConfig.heartbeatMs = 100;
    try {
      const jwt = await loginJwt('e2@test.local');
      const live = await openLive(await getTicket(jwt));
      await h.models.UserModel.updateOne({ email: 'e2@test.local' }, { status: 'inactive' }); // direct DB write: no registry call
      assert.equal(await endsWithin(live.reader!, 3000), true, 'heartbeat must notice the account is no longer active');
      live.ctl.abort();
    } finally {
      realtimeConfig.heartbeatMs = before;
      await h.models.UserModel.updateOne({ email: 'e2@test.local' }, { status: 'active' });
    }
  });

  test('a healthy stream stays open across heartbeats and is unregistered when the client disconnects', async () => {
    const before = realtimeConfig.heartbeatMs;
    realtimeConfig.heartbeatMs = 100;
    try {
      const live = await openLive(await getTicket(h.tokens.founder));
      assert.equal(await endsWithin(live.reader!, 600), false, 'must not be closed while the session is valid');
      const n = streamRegistry.count();
      live.ctl.abort();
      for (let i = 0; i < 40 && streamRegistry.count() >= n; i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(streamRegistry.count() < n, 'closed connection must leave the registry (no leak)');
    } finally {
      realtimeConfig.heartbeatMs = before;
    }
  });

  test('neither tickets nor JWTs appear in server logs', async () => {
    const lines: string[] = [];
    const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) console[k] = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    const jwt = h.tokens.superAdmin;
    const ticket = await getTicket(jwt);
    try {
      await openStream(`?ticket=${ticket}`);          // success
      await openStream(`?ticket=${ticket}`);          // replay (401)
      await openStream(`?token=${jwt}`);              // JWT in URL (401)
      await fetch(`${h.base}/employees?token=${jwt}`); // JWT in URL on a normal route (401)
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      Object.assign(console, orig);
    }
    assert.ok(lines.some((l) => l.includes('/realtime/stream')), 'sanity: requests were logged');
    const all = lines.join(String.fromCharCode(10));
    assert.ok(!all.includes(ticket), 'ticket leaked into logs');
    assert.ok(!all.includes(jwt), 'JWT leaked into logs');
  });
});
