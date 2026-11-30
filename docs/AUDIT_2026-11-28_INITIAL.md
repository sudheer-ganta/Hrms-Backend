# HRMS initial audit — 2026-11-28

Scope of this pass: baseline checks plus targeted inspection. This is NOT the full audit. Anything not listed under "Verified" has not been checked in this pass.

## Verified (executed today)

| Check | Result |
|---|---|
| Backend `npm test` | 293 / 293 pass (real Express + in-memory MongoDB), 137 s |
| Backend `npm run typecheck` | pass |
| Frontend `npm test` | 48 / 48 pass |
| Frontend `npm run typecheck` | pass |

## Working-tree state (important)

Both local clones have uncommitted work on `main` (backend ~16 modified files plus new `audit/`, `otp.service.ts`, `paidDaysBreakup.ts`; frontend 6 modified plus `AuditLog.tsx`, `OtpPrompt.tsx`, `otpPrompt.ts`). The audit below is of the working tree, not GitHub `main`. Per your rules nothing will be committed to `main`; this work needs to go onto a branch first.

## Issue register (confirmed items only)

| ID | Sev | Finding | Evidence | Root cause | Proposed fix | Test required | Status |
|---|---|---|---|---|---|---|---|
| S-1 | High | Long-lived JWT sent in URL query for the realtime stream | `Hrms-Frontend-/src/services/dataSync.ts:101` (`/realtime/stream?token=`); `Hrms-Backend/src/middleware/auth.middleware.ts:17-19` accepts `req.query.token` on **every** route, not only the stream | `EventSource` cannot set headers | Issue a short-lived (~30 s), single-use, stream-only ticket via authenticated POST; accept `?ticket=` only on `/realtime/stream`; remove the generic `?token=` fallback | Query token rejected on a normal route; ticket works once; expired/reused ticket rejected | Open |
| P-1 | Medium | Cache invalidation is global: any change clears the entire API cache, including via cross-tab broadcast | `dataSync.ts` `notifyDataChanged` and BroadcastChannel handler both call `clearApiCache()`; cache TTL 10 min (`api.ts:72`) | One universal signal, no per-resource tags | Tag cached reads by domain (employees, attendance, leave, payroll, settings, users) and invalidate per the dependency map; keep payroll reads short-TTL or always revalidated | Unit test: employee write leaves attendance cache intact, clears employees + payroll | Open |
| C-1 | Medium | No CI in either repo | `.github` absent in both | Never set up | GitHub Actions: typecheck + tests (backend and frontend) on PR | Workflow runs green on a PR | Open |
| T-1 | Medium | No lint script, no component, e2e or responsive tests in frontend | `package.json` scripts | Not built | Add after S-1/P-1 | n/a | Open |
| G-1 | High (needs your action) | Employee PII was committed in git history (`data/attendance_store.json`, e.g. commits 17e0f2c, 24fe01d, a318e58). It is now ignored and untracked, but history still holds it | `git log --all -- data/attendance_store.json` | Earlier commits before `.gitignore` | History purge plan already in `docs/HISTORY_PURGE.md`; needs your approval, force-push and credential rotation | n/a | Awaiting approval |

Positive findings (already in place, spot-checked only): auth middleware checks the user against the database on every request; JWT lifetime is 12 h with HS256 pinned; login has a rate limiter module; the earlier hard-coded Super Admin password no longer appears in `src/` of either repo (git history and `dist/` were not re-checked).

## Carried over from the 2026-10-08 audit — NOT yet re-verified

Items C-4/C-5 (duplicate attendance rows, JSON-store corruption), C-6 (closed month when DB down), C-7 (half-day/PT deduction policy), H-1 (request state machine), H-2 (employee summary scope), H-3 (mass assignment on employee PUT), H-6 (timezone fork), H-7 (dashboard hard-coded numbers), H-8 (leave shown as Absent), H-9 (`/payroll/runs` visible to employees). Some were addressed by later commits and tests; each needs a fresh reproduction before it is called open or fixed.

## Not done yet

Performance measurements and slowest-endpoint ranking, MongoDB explain/index review, role-by-role authorization matrix, field-level encryption review, payroll Excel reconciliation, static-data sweep, viewport testing at the nine widths, end-to-end role workflows, dependency audit.

## Proposed order of work (one branch and PR each)

1. `fix/realtime-stream-ticket` — S-1 with security regression tests.
2. `ci/github-actions` — C-1.
3. `perf/baseline-and-indexes` — measure first, then change.
4. `feat/scoped-cache-invalidation` — P-1 with the dependency map.
5. Re-verify the carried-over items one by one.
