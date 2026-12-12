# Changelog

## [3.0.0-beta.6]

### Fixed
- Detect stale managed policy templates even when installed version and manifest hashes agree; require a guarded update before generating a current agent profile.
- Clarify lean-mode precedence over inherited generic Autopilot routines while preserving explicit project requirements, minimal scoped context, existing tests and material-only documentation updates.
- Add an on-demand read-only `policy-audit` for known legacy instruction patterns. It reports relative paths and lines without editing user-owned rules.
- In explicit lean mode, missing focused scripts block low/medium-risk incremental verification instead of silently running a full suite. Mandatory high-risk, formal and project-defined gates remain intact.

## [3.0.0-beta.5]

### Fixed
- `resume-plan` recognizes `PARTIALLY_IMPLEMENTED` tasks selected by the existing project rules. Read-only continuation still requires verified prerequisites, no declared blockers, sufficient context, and consistent checkpoint and recovery evidence.
- Tracked changes, including package upgrades, still require `NEEDS_REVIEW` when the other continuation checks pass. Lifecycle transitions retain their existing authorization and human approval requirements.

## [3.0.0-beta.4]

### Added
- Read-only project onboarding and mode selection, private Master Prompt intake, and bounded discovery of existing projects.
- Traceable requirement mapping and evidence-based gap analysis that keep incomplete or conflicting findings visible.
- Human-reviewed project planning, guarded Registry apply and undo, and recovery-aware development continuation. Previewing a plan does not register or execute tasks.

### Security and compatibility
- Visual reports only read allowed documentation paths and selected Registry fields. Private planning, intake, lifecycle evidence, and checkpoint data stay out of report output. Unsafe linked inputs fail closed. Regenerate and review older HTML reports before sharing them.
- Help and version commands work from the source checkout without a state directory. Report output paths preserve the caller's spelling on Windows.
- Verification tests retry transient Windows fixture deletion failures within a fixed limit. Forced termination still reports descendant cleanup as unverified.

## [3.0.0-beta.3] - 2026-12-04

### Added
- Guarded `autopilot upgrade` for direct, local npm dependencies. It resolves an exact target version, checks channel and downgrade rules, and runs the installed target CLI in a separate process.
- Private upgrade recovery journal and a single-use IPC handoff under the shared operation lock.
- Explicit documentation modes with lean defaults for new installations, plus read-only `documentation-plan` previews. Existing installations retain their effective documentation behavior.
- Optional priority and MVP-aware task selection, with transitive MVP prerequisites and dependency diagnostics. Existing registries retain their ordering unless a selection mode is explicitly enabled.
- Optional `update --migrate-priorities` with a read-only preview and `UNCLASSIFIED` for missing fields. Unsupported registry shapes remain read-only.
- Read-only `verification-plan` for risk-aware check selection. The agent or reviewer classifies the change and applies stricter project rules.

### Changed
- Continuation guidance favors changed canonical records and a minimal recovery checkpoint. Project-specific MVP and documentation rules take precedence.
- `npm run verify` runs the full test suite once, then checks the npm file list without rerunning `prepack`. Normal packing and publication still run `prepack`.

### Recovery and compatibility
- npm installation and managed-file migration are separate steps. `autopilot rollback` restores only the latest managed-file operation when its expected hashes still match. Restoring an npm dependency requires a separate, explicit action.
- Upgrade supports direct local npm dependencies. Other package managers and npm workspaces are rejected. Dry-run cannot know all target managed-file changes before installation.
- Registry migration preserves supported array shapes and existing fields. Existing custom selectors remain authoritative where their policies are more specific.

## [3.0.0-beta.2] - 2026-12-02

### Changed
- Improved npm release automation with staged publishing.
- Updated GitHub Actions CI configuration.
- Temporarily removed macOS from the CI test matrix.

## 3.0.0-beta.1 — Unpublished preview

- Dependency-first Node CLI, avoiding per-version copied Python scripts.
- Safe init/adopt/update with hash-checked managed bridge, transaction journal, and guarded rollback.
- Legacy v2–v2.4 **non-destructive adoption**, preserving unknown canonical schema and data.
- Read-only status, next/recommend, doctor and incremental static visual report.
- Scoped release-milestone task planning with schema adapters and no forced code changes.
- Runtime policies for `continue`, `ادامه بده`, next-model handoff and explicit `visual report`.

**Known limitations:** automatic arbitrary future schema migrations are not guaranteed; supported migration steps must ship with the relevant npm version. Legacy selector policy remains authoritative if incompatible with generic adapter. No model is invoked by CLI. UI browser tests require a browser-equipped environment. No npm publish has occurred.
