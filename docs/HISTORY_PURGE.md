# Purge leaked data from git history (prepared, NOT run)

Do this only after: (1) the Super Admin password is reset on production, (2) both repos are private.
Rewriting history changes every commit hash. Nothing below has been run.

## What is in history (checked in Hrms-Backend)
- `data/` files in 5 commits: attendance_store.json, employee_profiles(.migrated.bak).json,
  hrms_policy_settings(.migrated.bak).json, requests_store(.migrated.bak).json
- The old hard-coded Super Admin password, in commits 1365db4, a318e58, 17e0f2c (`auth.service.ts`)
- Branches: `main`, `feat/payroll-and-portal-updates` (the feature branch still carries the old code)
- The **frontend repo** (`Hrms-Frontend-`) also had the password pre-filled in `Login.tsx`. Repeat steps 2-5 there,
  without the `--path data/` part.

## 1. Install git-filter-repo (once)
```powershell
pip install git-filter-repo
```

## 2. Work on a fresh mirror clone (never your working folder)
```powershell
cd D:\
git clone --mirror https://github.com/sudheer-ganta/Hrms-Backend.git Hrms-Backend-purge.git
cd Hrms-Backend-purge.git
```

## 3. Create the replacement file `D:\replacements.txt`
One line, with the real old password on the left (copy it from your records; do not commit this file):
```
<OLD_PASSWORD>==>REMOVED
```

## 4. Rewrite history
```powershell
git filter-repo --path data/ --invert-paths --replace-text D:\replacements.txt
```

## 5. Check before pushing
```powershell
git log --all --oneline -S"<OLD_PASSWORD>" | Measure-Object   # expect 0
git log --all --name-only --pretty=format: -- data            # expect empty
```

## 6. Push (this is the irreversible step)
```powershell
git remote add origin https://github.com/sudheer-ganta/Hrms-Backend.git   # filter-repo removes it
git push --force --all
git push --force --tags
```

## 7. Afterwards
- Delete `D:\replacements.txt` and the `Hrms-Backend-purge.git` folder.
- Re-clone `D:\Hrms\Hrms-Backend` (or `git fetch` and `git reset --hard origin/main` after saving uncommitted work;
  you currently have uncommitted edits in `email.service.ts` and `requests.service.ts`, plus new
  `requestNotifier.ts` and its test: commit or copy them first).
- GitHub may keep old commits reachable by hash and in forks/caches for a while. Contact GitHub Support to run
  garbage collection on the repo, and treat anything that was ever public as already copied: the password reset and
  token/e-TimeOffice rotation are what actually protect you.
- Do not delete anything from MongoDB.
