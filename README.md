# Project Autopilot CLI

**Source version:** `3.0.0-beta.5`. Use `npm view project-autopilot-docs-cli dist-tags` to check the published beta.

A small, dependency-free public npm CLI that brings the Project Autopilot documentation and lean agent-development workflow to new and existing repositories. The CLI stays in `node_modules`; **canonical project documents remain in the project**.

The published npm package is `project-autopilot-docs-cli`. This package does not invoke Codex or Claude by itself.

Start with `autopilot onboard` to inspect a project and explicitly choose whether to start new, adopt existing work, or inspect only. Onboarding is a read-only preview. State setup still uses the existing technical commands below. See [onboarding modes and scan limits](docs/COMPATIBILITY.md#project-onboarding).

After setting up a managed private state directory, use `autopilot intake` to preview a Master Prompt and its draft plan. The separate `--bootstrap` flag authorizes archiving. See [Master Prompt intake](docs/COMPATIBILITY.md#master-prompt-intake).

Use `autopilot discover --project ./checkout --json` to inventory an existing project before adoption. See [Brownfield discovery](docs/COMPATIBILITY.md#brownfield-discovery) for scope and budgets.

Use `autopilot map-requirements` to review versioned specification clauses and traceable draft feature candidates. See [Requirements and feature mapping](docs/COMPATIBILITY.md#requirements-and-feature-mapping).

Use `autopilot gap-analysis` to review which mapped requirements have attributable verification evidence. See [Evidence-based gap analysis](docs/COMPATIBILITY.md#evidence-based-gap-analysis).

Use `autopilot project-plan` to preview an owner-reviewed Registry batch. See [Human-reviewed project plan](docs/COMPATIBILITY.md#human-reviewed-project-plan).

Use [Safe project apply and undo](docs/COMPATIBILITY.md#safe-project-apply-and-undo) to dry-run and register a separately approved batch in the private Registry.

## Quick start

```bash
# New project (also works in Python/Rust/Go repositories with a small npm dev-tool manifest)
mkdir my-product && cd my-product
npm init -y
npm install -D project-autopilot-docs-cli@beta
npx --no-install autopilot init
npx --no-install autopilot doctor
npx --no-install autopilot prompt   # copy/paste the first prompt + full project idea
```

Open your IDE's Codex/Claude session in the project root and send the supplied `templates/START_PROMPT_FA.md` followed by your entire `PROJECT IDEA`. The first project intake creates the actual requirements and feature IDs; the CLI template does not invent them.

```bash
# Existing Project Autopilot v2/v2.1/v2.2/v2.3/v2.4
npm install -D project-autopilot-docs-cli@beta
npx --no-install autopilot update --dry-run
npx --no-install autopilot update
npx --no-install autopilot doctor
npx --no-install autopilot prompt   # copy/paste the first prompt + full project idea
```

Use `@beta` to install the published prerelease. To pin `3.0.0-beta.5`, first confirm that it is available on npm.

For supported direct npm installations, preview and run a guarded upgrade:

```bash
autopilot upgrade --dry-run
autopilot upgrade
```

For a Git checkout, add `--state-dir <external-private-path>` to both commands. The installed version determines the default stable or beta channel. Use `--version <exact-version>` for an intentional channel or major change. See [guarded upgrade and recovery](docs/UPGRADE.md). npm installation and managed-file migration are separate operations; there is no atomic rollback.

### Running from a local beta.5 tarball

```bash
npm install --save-dev ./project-autopilot-docs-cli-3.0.0-beta.5.tgz
npx --no-install autopilot init   # fresh repo
# or: npx --no-install autopilot update --dry-run && npx --no-install autopilot update
```

## Commands

For a public source repository, keep operational data outside the checkout with
`autopilot update --project <checkout> --state-dir <private-directory>`.
Pass both options to commands that use project state. `help`, `--help` and
`version` work from the checkout root without resolving or creating state.
Without `--state-dir`, existing single-root behavior is preserved. See
[root and file ownership](docs/ROOT_OWNERSHIP.md) for the path contract.

| Command | Purpose | Writes? |
|---|---|---|
| `autopilot help` / `--help` / `version` | Print CLI usage or package version | No |
| `autopilot init` | New repo setup, safe agent bridge and starter docs | Yes; only missing files |
| `autopilot prompt` | Print first-project prompt to copy/paste | No |
| `autopilot update --dry-run` | Preview adoption/upgrades without filesystem changes | No |
| `autopilot upgrade --dry-run` | Resolve exact npm target and preview without local writes | No |
| `autopilot upgrade` | Install exact npm target, run target CLI update and doctor | Yes |
| `autopilot update` / `adopt` | Adopt old v2–v2.4 or sync v3 policy/bridge | Only managed files |
| `autopilot doctor` | Inspect installation integrity, current managed template freshness and recognized schema | No |
| `autopilot policy-audit --json` | On-demand, read-only review of known legacy workflow patterns | No |
| `autopilot status` | Registry/state summary | No |
| `autopilot next [--json]` | Next eligible task, with one cheap Codex/Claude suggestion | No |
| `autopilot recommend --task-id F-043` | Recommendation for **one** task already chosen by native selector | No |
| `autopilot milestone --milestone beta-1` | Preview milestone quality tasks (1–2) | No |
| `autopilot milestone --milestone beta-1 --apply` | Append supported-format milestone tasks | Yes; explicit only |
| `autopilot report` | Incremental standalone HTML report, Design System and local assets | Only `docs/visual-report` |
| `autopilot report --open` | Generate, then ask the OS to open the generated HTML entry | Same report destination; a failed launch leaves the report intact |
| `autopilot report --gsap-cdn` | Opt into GSAP-on-CDN for entrance animations | Only report folder; HTML loads CDN |
| `autopilot rollback --dry-run` | See last package-policy update rollback plan | No |
| `autopilot rollback` | Guarded rollback of last managed change | Yes; preserves user edits |

Use `--project <path>` to point to a different project and `--json` for machine-readable status/next/doctor. Analysis runs locally and requires no LLM subscription or API key. `upgrade` and its preview query the npm registry. `report --gsap-cdn` optionally loads a browser-side script from a CDN.

### Phase 8 onboarding and planning

| Command | Purpose |
|---|---|
| `autopilot onboard --mode inspect` | Preview management state and development stage |
| `autopilot intake --from FILE` | Preview prompt intake; use `--bootstrap` for an explicit private archive |
| `autopilot discover` | Inspect the selected checkout or subproject without running scripts |
| `autopilot map-requirements --use-intake` | Map archived requirements to traceable draft candidates |
| `autopilot gap-analysis --use-intake` | Compare requirements and available implementation evidence |
| `autopilot project-plan --mode new` | Preview a new-project plan; use `--mode adopt` for existing projects |
| `autopilot registry add --approved-plan --dry-run …` | Preview applying an exact, owner-approved Registry batch |
| `autopilot registry undo --dry-run` | Preview guarded undo |
| `autopilot resume-plan` | Inspect recovery, eligibility and evidence before continuing |

See [Phase 8 inputs, approval requirements and compatibility limits](docs/COMPATIBILITY.md#project-onboarding).

### Everyday workflow in agent chat

`autopilot analytics --json` measures one read-only context preview. Add `--measure` to `verification-run` for metrics from that invocation. See [measurement scope and privacy](docs/COMPATIBILITY.md#development-efficiency-analytics).

After `init` or `update` / `adopt`, use `autopilot prompt --agent codex` or `autopilot prompt --agent claude` for session guidance. Paste the output into the chosen agent session. With split roots, pass the usual `--project` and `--state-dir`. Plain `autopilot prompt` still prints the original project intake prompt. See [agent profile ownership and limits](docs/COMPATIBILITY.md#agent-profiles).

- `continue` or `ادامه بده`: exactly equivalent. Follow the managed policy for one authorized slice. Verify proportionally to risk, record only materially changed facts, and summarize the result and next eligible task in **chat**. Recommend models when requested or required by project policy.
- `visual report`: explicitly run `autopilot report`; add `--open` to request the default browser. If launching fails, open the printed entry path manually. This does not run during ordinary `continue`.
- Major releasable milestone: only evidence-backed refactoring (if justified), then release verification as one or two consecutive tracked tasks. Routine UI/product work should not be slowed by full E2E and elaborate design loops.

The runtime CLI **does not execute AI agents**, override model selection or run in the background. Codex/Claude must observe `AGENTS.md`, perform work within an active session and update the underlying project data.

## Compatibility and safety

- **Legacy adoption:** recognizes v2–v2.4 common `AGENTS.md`, `docs/PROJECT_SPECIFICATION.md`, Feature/Bug Registry and `.agent/state.json`. It **does not** blindly rewrite any of those historical sources, nor erase reports/ADRs or Git changes. The new v3 bridge is an explicitly marked section appended to `AGENTS.md`.
- **Read-only schema adapters:** support `features`/`tasks` arrays and common maps for status, next, model suggestion and HTML. Unknown schema yields warning/error, not guessed data. For write operations like milestone scheduling, only a supported list format with `F-NNN` IDs is accepted. An existing authoritative task selector should take precedence over a generic one.
- **Managed update checks:** stored hashes validate only the v3-managed AGENTS block and policy. Doctor also compares those hashes with the CLI’s current templates, even if versions match. Changes outside that section are preserved. User edits inside managed assets produce a conflict, not an overwrite. After an upgrade, run `autopilot policy-audit --json` once if legacy instructions appear to conflict; review project-owned lines rather than deleting them automatically. In explicitly configured `documentation.mode: lean`, the current routine policy replaces inherited generic Autopilot routines; explicit project requirements and gates remain binding.
- **Rollback:** `.autopilot/backups/<id>/operation.json` records prior file bytes and a before/after hash. Refuses rollback if managed outputs changed. Backups and manifest stay local; do not commit sensitive backups blindly.
- **No automatic unknown future schema rewrites:** every actual breaking schema change must ship a versioned migrator and tests in that release. A newer unsupported manifest schema fails closed.
- **Privacy:** `report` reads only documented source paths and projects selected Registry fields. Planning artifacts, intake, lifecycle evidence and checkpoints stay out of the report. Only share a report after reviewing the allowed documents and Registry descriptions. See [report input boundaries](docs/COMPATIBILITY.md#report-input-boundaries).
- **Security gates:** relevant auth/data/privacy checks and release tests remain mandatory. No invented PASS or RELEASE_READY statuses.

## Developer workflow

```bash
npm test
npm run check
npm pack --dry-run
npm pack
# Publish only after editing package metadata, reviewing files and configuring ownership:
# npm publish --access public --tag beta
```

See [docs/PUBLISHING.md](docs/PUBLISHING.md) and [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md). Source is MIT-licensed.
