import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;

describe('employee-to-machine links are saved in bulk during a sync (real MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  test('thousands of punches produce one entry per person, a second pass writes nothing, and existing links are never reassigned', async () => {
    const { identityService } = await import('../modules/employees/identity.service.js');
    const { EmployeeSourceMappingModel } = await import('../modules/employees/employeeSourceMapping.model.js');

    // 3000 punches from 30 people.
    const pairs = Array.from({ length: 3000 }, (_, i) => ({ vendorCode: `v${String(i % 30).padStart(3, '0')}`, employeeCode: `E9${String(i % 30).padStart(2, '0')}` }));
    const first = await identityService.ensureMappings('budigere', pairs);
    assert.equal(first, 30, 'one write per person, not per punch');
    assert.equal(await EmployeeSourceMappingModel.countDocuments({ sourceId: 'budigere' }), 30);

    const again = await identityService.ensureMappings('budigere', pairs);
    assert.equal(again, 0, 'people already known are skipped');
    assert.equal(await EmployeeSourceMappingModel.countDocuments({ sourceId: 'budigere' }), 30);

    // A link that already exists in the database keeps its employee (set-on-insert, same as before).
    await EmployeeSourceMappingModel.create({ sourceId: 'office', vendorEmployeeCode: 'V777', employeeCode: 'E100' });
    await identityService.ensureMappings('office', [{ vendorCode: 'v777', employeeCode: 'E200' }]);
    const kept = await EmployeeSourceMappingModel.findOne({ sourceId: 'office', vendorEmployeeCode: 'V777' }).lean();
    assert.equal((kept as any).employeeCode, 'E100');
  });
});
