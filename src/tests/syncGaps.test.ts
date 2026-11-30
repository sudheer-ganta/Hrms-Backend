process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gapRanges } from '../modules/sync/syncScheduler.js';

test('missing days fold into the fewest ranges, so only the gaps are fetched', () => {
  assert.deepEqual(gapRanges([]), []);
  assert.deepEqual(gapRanges(['2026-11-04']), [{ fromDate: '2026-11-04', toDate: '2026-11-04' }]);
  assert.deepEqual(
    gapRanges(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-09', '2026-11-30']),
    [{ fromDate: '2026-11-02', toDate: '2026-11-04' }, { fromDate: '2026-11-09', toDate: '2026-11-09' }, { fromDate: '2026-11-30', toDate: '2026-11-30' }],
  );
});
