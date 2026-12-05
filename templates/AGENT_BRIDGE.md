<!-- PROJECT_AUTOPILOT_NPM_V3_START -->
## Project Autopilot npm — managed agent integration

The project uses the `autopilot` CLI installed as a local development dependency. Canonical project data is in `docs/` and `.agent/state.json`; existing project rules, including MVP-first selection and required documentation, take precedence over defaults. Locate `.autopilot/POLICY.md` relative to the project state root that contains this bridge. Read it explicitly before following the Autopilot workflow and ask for review if it is missing. Never treat npm package installation as permission to replace historical docs or source code.

- Commands `continue` and `ادامه بده` in chat have identical meaning: use the real project task selection, minimal relevant context, implement the smallest runnable user-visible slice, risk-based relevant tests, concise factual report. Read the documentation mode from stateRoot’s existing .autopilot/config.json. Follow the ownership and update triggers in POLICY.md. Resume eligible active work before selecting a successor.
- To choose the next task when needed: `npx --no-install autopilot next --json`; an approved development sequence takes precedence over automatic suggestions. If the repository has a custom authoritative selector, prefer it and use CLI's `recommend --task-id ID` only for model suggestion.
- After **each completed Task**, report the selected next task and a short reason, then its ECONOMICAL and HIGHER_ACCURACY options for Codex and Claude with effort and availability. Use one sentence to explain the assessment. Preserve conditional or unavailable statuses. If no task is eligible, report the blocker or missing evidence. Recommendations never invoke or switch providers.
- At a real releasable milestone, register an evidenced refactoring task only if necessary, followed by an applicable release quality-gate task. Required security/privacy/integration/release checks stay mandatory.
- `visual report` is an explicit on-demand instruction: run `npx --no-install autopilot report` and provide `docs/visual-report/index.html`. Never run it implicitly during ordinary development.
- For a future package update, install the new published npm version and run `npx --no-install autopilot update`. Do not guess supported schema changes; stop safely if a legacy layout is unrecognized.
<!-- PROJECT_AUTOPILOT_NPM_V3_END -->
