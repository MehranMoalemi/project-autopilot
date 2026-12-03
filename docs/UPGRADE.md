# Guarded npm upgrade

`autopilot upgrade [--dry-run] [--version <exact-version> | --channel stable|beta] [--project <path>] [--state-dir <path>] [--json]` supports only a direct, locally installed npm dependency. It rejects Yarn, pnpm, Bun, workspaces, linked or Git dependencies, missing npm lockfiles, downgrades and implicit channel switches. The default channel follows the installed package version. `--version` explicitly allows a channel switch. The target release must advertise `autopilotUpgradeProtocol: 1`, have registry integrity metadata, and support the running Node version.

For a Git checkout, supply `--state-dir` outside the repository so the lock, upgrade journal and managed backups stay private. Existing `update` and `rollback` behavior is unchanged.

Dry-run reads local files and registry metadata only. It creates no lock, journal or package changes, runs no lifecycle scripts and does not execute the target package. For a new target version, future managed-file changes are unknown until installation. The command pins the exact version in `package.json` and updates `package-lock.json`; it preserves the dependency section and uses `--ignore-scripts`.

The write path saves prior package manifest and lockfile bytes in `.autopilot/upgrade/current.json` under the state root with restricted permissions. It then installs the exact npm version, launches the newly installed CLI in a separate Node process for `update --dry-run`, `update`, and `doctor`, and records each stage. The parent owns a private operation lock; it signs a single update grant for the spawned PID and both roots, sends it over that child’s IPC channel, and holds the lock until the child exits. Direct concurrent update and rollback commands cannot acquire that lock. An abandoned lock requires inspection and is never removed automatically.

npm installation and managed-file migration are separate operations. There is no atomic rollback. If upgrade fails, inspect the private journal, current manifest, lockfile, and installed package. The journal stores exact prior manifest and lockfile bytes; compare hashes and resolve user edits before any repair. `autopilot rollback --dry-run` previews only the most recent managed-file rollback; `autopilot rollback` never changes the npm dependency. Reinstalling an earlier npm dependency is a separate, explicit action. Do not copy private journal or logs into Git, npm packages, issues, PRs or CI artifacts.

Automatic upgrade is disabled for this Project Autopilot source checkout, including when an external state root is supplied.
