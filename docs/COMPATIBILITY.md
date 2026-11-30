# Compatibility / Schema contract

## Supported engines

Node >=20; npm >=9 is recommended; CLI has no third-party runtime dependencies. macOS, Linux, Windows are targeted; direct pack/install tests were performed on the present Linux environment, not yet across every OS.

## Adoption strategy

| Repository | Install approach | Canonical data | Generic CLI |
|---|---|---|---|
| No docs | `init` | Creates empty starter docs only once | Ready for Master Prompt intake |
| v2/v2.1 | `update` | Never changes existing docs/state/IDs | Adapts recognized data |
| v2.2/v2.3 | `update` | Same | Existing lean policies remain; v3 bridge added |
| v2.4 | `update` | Same | Existing milestone/visual report Python scripts untouched |
| v3 managed | `update` | Unchanged | Policy/bridge synced only when hashes match |
| Later release | `update` using new package | Depends on explicit future migrators | Unknown manifest schemas refuse downgrade |

### Feature registry adapters

Read: JSON root array, `features[]`, `tasks[]`, `items[]`, `registry[]`; maps under such keys, or root record map. Writes: **only** recognized arrays whose record IDs are uniformly `F-[0-9]+`; no ID reset, no speculative custom schema edits. Other unknown schemas require a project-specific allocator or a tested adapter shipped in a future npm release.

### Status and selection

Next selection is a generic fallback. A project's existing authoritative selector controls dependencies, status transitions and scheduling; use `autopilot recommend --task-id` with its selected ID when necessary. The recommendation is a deterministic heuristic, not a model benchmark.

### Update safety

`AGENTS.md` is special: only a marked v3 block is managed. Its original content remains, and edits outside the block do not cause update failure. `.autopilot/POLICY.md` is managed, and `.autopilot/config.json` is created once and user-owned thereafter. The v3 manifest records hashes and journal path for guarded rollback. Unrecognized or newer on-disk manifest schema is refused; automatic arbitrary future versions are not magically compatible.

### Version policy

Use SemVer: PATCH fixes without data format changes; MINOR new compatible tools/adapters; MAJOR breaking CLI or schema modifications with explicit migration functions, release notes, and tests. The initial 3.0.0-beta.1 is intentionally prerelease. Future schema migration work must be implemented and regression-tested before claiming support.
