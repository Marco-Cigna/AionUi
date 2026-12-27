# Windows fork updates

Use `scripts/update-app.ps1` for this fork. Build with the sibling AionCore checkout, Rust, Bun, and Node 24 or later with SQLite backup support. The scheduled task can also find portable `bun.exe` and `bunx.exe` under `%LOCALAPPDATA%\AionUi-updates\tools`.

## First upgrade

A desktop or Core that predates the Windows team check lock cannot reliably report whether it is safe to restart. Automatic staging waits for a guarded desktop and Core. For the first upgrade, finish all team checks, back up the profile, and run the manual updater from the AionUi checkout. The updater waits for you to quit the app, including the tray icon.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\update-app.ps1
```

Leave `AIONUI_BACKEND_BIN` unset for automatic updates. An override could run a different Core from the one tested. A running desktop records lock support in `installed.json` after checking the Core it resolves.

## What the updater checks

- The Windows x64 packaging script records SHA-256 hashes of the installer and its unpacked Core in `out\<installer>.pair.json`. Keep the unpacked folder for `-SkipBuild`. A missing or mismatched pair requires a rebuild.
- Before offering an update, the updater takes a read-only SQLite backup including committed WAL changes. It runs the candidate's offline `user list` command in a private temporary directory. This invokes real migrations without starting agents or the server. The probe checks SQLite integrity, migration history, conversations, messages and usage. Allow space for two temporary copies of the database. A missing profile uses a fresh schema only when no legacy database or stranded journal is present.
- The manual updater and the scheduled installer repeat the check after the desktop exits. They hold the files open against replacement and stop on any mismatch. For a blocked update, check `%TEMP%\aionui-update.log`, `%TEMP%\aionui-update-install.log` or `%LOCALAPPDATA%\AionUi-updates\check.log`.
- Core holds a shared read handle on `%LOCALAPPDATA%\AionUi-updates\team-checks.lock` while each check is queued, running or reporting. Update shutdown needs write access to the same file. Retry a deferred update after the checks finish. The file can remain on disk when idle. Windows releases handles on process exit.

Running an installer directly or using a standalone file replacement script bypasses the updater. The temporary copies are removed after testing. Keep a separate recovery backup before a schema change.

## Regression checks

```powershell
node --test scripts/forkUpdate/checkDatabase.test.cjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\forkUpdate\updateGuard.test.ps1
bunx vitest run tests/unit/process/services/forkUpdateGuard.test.ts tests/unit/process/services/forkUpdateState.test.ts tests/unit/bootstrap/quitCleanup.test.ts tests/unit/bootstrap/buildWithBuilder.test.ts
cargo test --manifest-path ../AionCore/Cargo.toml -p aionui-team --lib service::update_guard
```
