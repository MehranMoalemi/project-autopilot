<!-- PROJECT_AUTOPILOT_NPM_V3_START -->
## Project Autopilot npm — managed agent integration

The project uses the `autopilot` CLI installed as a local development dependency. Canonical project data is in `docs/` and `.agent/state.json`; existing project rules, including MVP-first selection and required documentation, take precedence over defaults. Locate `.autopilot/POLICY.md` relative to the project state root that contains this bridge. Read it explicitly before following the Autopilot workflow and ask for review if it is missing. Never treat npm package installation as permission to replace historical docs or source code.

- `continue` and `ادامه بده` use the required normal-development workflow in POLICY.md. It governs the implementation slice, risk-based checks, material documentation updates and concise chat summary. Read project-specific rules and the existing documentation mode before acting. In explicit lean mode, POLICY.md replaces older generic Autopilot routine instructions; explicit project gates still apply. Review ambiguous legacy conflicts with the owner. Do not read or refresh unrelated reports or create new tests without a concrete uncovered risk.
- Resume eligible active work first. When a new task is needed, use the authoritative project selector or `npx --no-install autopilot next --json`. Use `recommend --task-id ID` for the already-selected task only when requested or required by project policy. Recommendations never invoke or switch providers.
- At a real releasable milestone, register an evidenced refactoring task only if necessary, followed by an applicable release quality-gate task. Required security/privacy/integration/release checks stay mandatory.
- `visual report` is an explicit on-demand instruction: run `npx --no-install autopilot report` and provide `docs/visual-report/index.html`. Never run it implicitly during ordinary development.
- For a future package update, install the new published npm version and run `npx --no-install autopilot update`. Do not guess supported schema changes; stop safely if a legacy layout is unrecognized.
<!-- PROJECT_AUTOPILOT_NPM_V3_END -->
