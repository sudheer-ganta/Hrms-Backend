import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;

// A real (tiny) JPEG header + padding is enough: the server checks the type, the magic bytes and the size.
const jpegUrl = (extra = 0) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), Buffer.alloc(200 + extra, 1)]).toString('base64')}`;
const pngUrl = () => `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(64, 2)]).toString('base64')}`;

describe('employee extras: profile picture stored in the database', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  const put = (token: string, empCode: string, photo: unknown) => h.call('PUT', `/employee-extras/${empCode}`, { token, body: { photo } });
  const putAvatar = (token: string, empCode: string, avatar: unknown) => h.call('PUT', `/employee-extras/${empCode}`, { token, body: { avatar } });

  test('nothing saved yet reads as no picture', async () => {
    const r = await h.call('GET', '/employee-extras/E001', { token: h.tokens.employee1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.photo, null);
  });

  test('an employee saves and reads back their own picture (png and jpeg both accepted)', async () => {
    const jpg = jpegUrl();
    let r = await put(h.tokens.employee1, 'E001', jpg);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await h.call('GET', '/employee-extras/E001', { token: h.tokens.employee1 });
    assert.equal(r.body.data.photo, jpg);
    r = await put(h.tokens.employee1, 'E001', pngUrl());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await h.models.AuditLogModel.countDocuments({ entity: 'employee_extras' }) > 0, true, 'the change is on the audit trail');
  });

  test('the audit trail says a picture changed but never stores the picture itself', async () => {
    const rows: any[] = await h.models.AuditLogModel.find({ entity: 'employee_extras' }).lean();
    const photoChanges = rows.flatMap((x) => x.changes).filter((c: any) => c.field === 'photo');
    assert.ok(photoChanges.length > 0);
    for (const c of photoChanges) {
      for (const v of [c.oldValue, c.newValue]) assert.ok(v === null || v === undefined || v === '(picture)', `unexpected audit value: ${String(v).slice(0, 40)}`);
    }
  });

  test('an employee cannot read or change someone else', async () => {
    assert.equal((await h.call('GET', '/employee-extras/E002', { token: h.tokens.employee1 })).status, 403);
    assert.equal((await put(h.tokens.employee1, 'E002', jpegUrl())).status, 403);
    const other = await h.call('GET', '/employee-extras/E002', { token: h.tokens.employee2 });
    assert.equal(other.body.data.photo, null, 'the other employee still has no picture');
  });

  test('an administrator can view and set any employee', async () => {
    const r = await put(h.tokens.founder, 'E002', jpegUrl(5));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok((await h.call('GET', '/employee-extras/E002', { token: h.tokens.superAdmin })).body.data.photo);
  });

  test('bad pictures are rejected: wrong type, fake image, too big, not a string', async () => {
    assert.equal((await put(h.tokens.employee1, 'E001', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).status, 400, 'svg is not allowed');
    assert.equal((await put(h.tokens.employee1, 'E001', 'data:image/jpeg;base64,' + Buffer.from('not an image at all').toString('base64'))).status, 400, 'bytes must really be a jpeg');
    assert.equal((await put(h.tokens.employee1, 'E001', jpegUrl(200_000))).status, 400, 'over the size limit');
    assert.equal((await put(h.tokens.employee1, 'E001', 12345)).status, 400);
    assert.equal((await put(h.tokens.employee1, 'E001', 'https://example.com/x.jpg')).status, 400, 'only embedded pictures, never a link');
    const still = await h.call('GET', '/employee-extras/E001', { token: h.tokens.employee1 });
    assert.ok(still.body.data.photo, 'a rejected upload does not wipe the existing picture');
  });

  test('removing the picture, and unknown employees and anonymous callers', async () => {
    assert.equal((await put(h.tokens.employee1, 'E001', null)).status, 200);
    assert.equal((await h.call('GET', '/employee-extras/E001', { token: h.tokens.employee1 })).body.data.photo, null);
    assert.equal((await h.call('GET', '/employee-extras/NOPE99', { token: h.tokens.founder })).status, 404);
    assert.equal((await h.call('GET', '/employee-extras/E001')).status, 401);
  });

  test('a built-in character is saved as an id; picking it replaces the photo and uploading a photo replaces it', async () => {
    assert.equal((await put(h.tokens.employee1, 'E001', jpegUrl())).status, 200);
    let r = await putAvatar(h.tokens.employee1, 'E001', 'fox');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.data.avatar, r.body.data.photo], ['fox', null]);
    r = await put(h.tokens.employee1, 'E001', jpegUrl(3));
    assert.equal(r.body.data.avatar, null);
    assert.ok(r.body.data.photo);
    assert.equal((await putAvatar(h.tokens.employee1, 'E001', '../etc')).status, 400, 'ids are plain words only');
    assert.equal((await h.call('PUT', '/employee-extras/E001', { token: h.tokens.employee1, body: {} })).status, 400, 'an empty update is refused');
    r = await putAvatar(h.tokens.employee1, 'E001', null);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.photo !== null, true, 'clearing only the avatar leaves a photo alone');
  });
});
