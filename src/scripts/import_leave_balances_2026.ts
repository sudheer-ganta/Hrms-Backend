/**
 * One-off: saves the remaining leave balance of each employee (from the leave sheets, Balance column, end of November 2026).
 * Leave taken from 1 Dec 2026 is deducted from it; on 1 Jan 2027 everyone gets 12 new days plus whatever is left.
 * Employee codes are matched to the system (some are stored as 0024, some as 123); rows with no code are matched by name.
 * Safe to run again: it overwrites the same rows.
 *
 *   npx tsx src/scripts/import_leave_balances_2026.ts            (report only, writes nothing)
 *   npx tsx src/scripts/import_leave_balances_2026.ts --write    (saves)
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ENV } from '../config/env.js';
import mongoose from 'mongoose';
import { LeaveOpeningModel } from '../modules/requests/leaveOpening.model.js';
import { EmployeeModel } from '../modules/employees/employeeMaster.model.js';

const FROM_DATE = '2026-12-01';
const YEAR = 2026;

// Sheet "Bhattarahalli" (code -> balance), entered from the screenshot.
const BHATTARAHALLI: Record<string, number> = {
  // Updated sheet (Balance column, end of November 2026, includes leave the admin marked in November).
  '23': 5, '26': 1, '47': 1, '55': 1, '61': 1, '62': 2, '66': 0, '69': 3, '88': 1, '110': 1,
  '113': 1, '114': 1, '117': 1, '118': 1, '121': 3, '122': 4, '123': 1.5, '124': 1, '126': 1, '128': 1,
  '130': 2, '131': 1, '132': 3, '134': 1, '135': 1, '136': 1, '137': 1, '138': 1,
  '129': 2, '125': 0, // not in the updated sheet: unchanged. 133 Ramesh is not in the system and had 0 anyway
  '0022': 2, // sheet code 4054 Musarap Husen ("joined to color myles") is code 0022 in the system
  '191': 5,  // sheet row "Md Muzair Ahmed" (no code) is code 191 in the system
};

type Row = { code: string; name: string; opening: number; taken: number; balance: number };

function readRows(): Row[] {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'leave_balances_2026.txt');
  const rows: Row[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const t = line.trim().split(/\s+/);
    const code = t.shift()!;
    const name: string[] = [];
    while (t.length && Number.isNaN(Number(t[0]))) name.push(t.shift()!);
    const nums = t.filter((x) => !Number.isNaN(Number(x))).map(Number);
    if (nums.length < 2) throw new Error(`Cannot read row: ${line}`);
    const [opening, ...rest] = nums;
    const balance = rest.pop()!;
    rows.push({ code, name: name.join(' '), opening, taken: rest.reduce((a, b) => a + b, 0), balance });
  }
  return rows;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

async function main() {
  const write = process.argv.includes('--write');
  await mongoose.connect(ENV.MONGODB_URI);
  const emps: any[] = await EmployeeModel.find({}).select('empCode name').lean();
  const byCode = new Map<string, any>(emps.map((e) => [String(e.empCode).toUpperCase(), e]));

  const resolved = new Map<string, number>(); // system code -> balance
  const problems: string[] = [];
  const note = (m: string) => problems.push(m);

  for (const [code, balance] of Object.entries(BHATTARAHALLI)) {
    const found = [code, code.padStart(4, '0')].find((c) => byCode.has(c));
    if (!found) { note(`Bhattarahalli code ${code}: not in the system`); continue; }
    resolved.set(found, balance);
  }

  for (const r of readRows()) {
    let emp: any;
    if (r.code === '-') {
      const hits = emps.filter((e) => norm(e.name ?? '') === norm(r.name));
      if (hits.length !== 1) { note(`"${r.name}" (no code): ${hits.length === 0 ? 'no employee with this name' : `${hits.length} employees share this name: ${hits.map((h) => h.empCode).join(', ')}`}`); continue; }
      emp = hits[0];
    } else {
      emp = [r.code, r.code.padStart(4, '0')].map((c) => byCode.get(c)).find(Boolean);
      if (!emp) { note(`${r.code} ${r.name}: code not in the system`); continue; }
      if (norm(emp.name ?? '') !== norm(r.name)) note(`${r.code}: sheet says "${r.name}", system has "${emp.name}" (saved under the system employee)`);
    }
    if (Math.abs(r.opening - r.taken - r.balance) > 0.001) note(`${emp.empCode} ${r.name}: opening ${r.opening} minus taken ${r.taken} is ${r.opening - r.taken}, but the sheet balance is ${r.balance} (sheet balance used)`);
    if (resolved.has(emp.empCode)) note(`${emp.empCode} ${r.name}: appears twice (last one used)`);
    resolved.set(emp.empCode, r.balance);
  }

  console.log(`${resolved.size} balances matched.`);
  if (problems.length) console.log(`\nPlease check (${problems.length}):\n- ${problems.join('\n- ')}`);

  if (!write) { console.log('\nReport only. Nothing saved. Add --write to save.'); await mongoose.disconnect(); return; }
  for (const [empCode, balance] of resolved) {
    await LeaveOpeningModel.updateOne({ empCode, year: YEAR }, { $set: { balance, fromDate: FROM_DATE } }, { upsert: true });
  }
  console.log(`\nSaved ${resolved.size} leave balances for ${YEAR} (leave taken from ${FROM_DATE} is deducted).`);
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
