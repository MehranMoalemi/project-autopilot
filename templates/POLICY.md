# Project Autopilot v3 — Lean Delivery & Visual Intelligence

**Goal:** Ship a real runnable product quickly, with clean code, security, correct acceptance criteria, traceable progress and minimal overhead. The npm engine lives inside `node_modules`, but original prompt, living specification, feature/bug registries, ADRs, reports, decisions and project state remain in this repository.

## Normal development (`continue`, `ادامه بده`)
1. Recover existing state and select the next eligible task; read **only that task's** metadata, scoped requirements and code. Do not reread all original prompts/reports/history.
2. Reuse existing product/UX direction and patterns. Choose one plausible direction and implement a working slice. No repeated design exploration, elaborate Design System or broad refactoring unless the task acceptance criteria or observed risk require it.
3. Run targeted verification for changed behavior; do **not** claim tests passed without evidence. Always preserve auth, privacy, security, data integrity and explicit acceptance/integration checks.
4. Update affected canonical records only. Summarize changed files, actual test results including NOT_RUN, blockers, and next task in a short report.
5. In **chat** explicitly state Next Task ID/title plus cheap Codex-vs-Claude suggestion. Use deterministic `autopilot recommend --task-id ...` when useful; no model ranking API requests.

## Milestones
At meaningful user-releasable milestones, schedule up to two tracked tasks: targeted debt cleanup only when concrete evidence warrants it, then required Release Verification (build, applicable E2E/integration, security/privacy, accessibility, performance). Never insert these after every small task. Do not invent task IDs or overwrite custom registry schema; use the existing registry/task allocator.

## Reporting
`visual report` is explicit on-demand only. `autopilot report` generates or updates static HTML pages with Design System, progress, evidence and traceable sources. Source content may be confidential; inspect generated reports before sharing. Leave canonical project files unchanged. Never publish sensitive docs or secrets to a CDN.

## Compatibility
Existing v2/v2.1/v2.2/v2.3/v2.4 custom policy and state remain. The npm bridge only overrides redundant routine design/test ceremonies, not mandatory project quality or legal/privacy requirements. Unknown schemas must be handled conservatively. Files carrying user edits are never silently overwritten.
