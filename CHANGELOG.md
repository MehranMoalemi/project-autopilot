# Changelog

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
