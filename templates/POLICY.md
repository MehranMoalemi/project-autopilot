# Project Autopilot v3 — Lean Delivery & Visual Intelligence

**Goal:** Ship a real runnable product quickly, with clean code, security, correct acceptance criteria, traceable progress and minimal overhead. The npm engine lives inside `node_modules`, but original prompt, living specification, feature/bug registries, ADRs, reports, decisions and project state belong to their configured source or private state workspace.

## Normal development (`continue`, `ادامه بده`)
1. Recover existing state and select the next eligible task; read **only that task's** metadata, scoped requirements and code. Do not reread all original prompts/reports/history.
2. Reuse existing product/UX direction and patterns. Choose one plausible direction and implement a working slice. No repeated design exploration, elaborate Design System or broad refactoring unless the task acceptance criteria or observed risk require it.
3. Run targeted verification for changed behavior; do **not** claim tests passed without evidence. Always preserve auth, privacy, security, data integrity and explicit acceptance/integration checks.
   Assess the consequences of the actual diff, including instructions and examples. A documentation edit that changes a security or release procedure requires the corresponding stronger checks. Use the highest applicable risk. For a preview use `autopilot verification-plan --risk TYPE` with the usual roots. Documentation requires relevant content/link validation and privacy checks. Application changes require affected tests and static checks. Migration, lifecycle and filesystem changes also require integration and recovery tests. Security, upgrade, rollback, privacy or unclear impact requires full verification and applicable security regressions.
   Run the full project gate at every PR, release and publication boundary. During incremental work repeat full verification when risk, changed inputs or stricter project policy requires it. Include any additional checks required by the project. Record actual results or NOT_RUN in the usual concise summary and honor existing stop conditions.
4. Update affected canonical records only. Summarize changed files, actual test results including NOT_RUN, blockers, and next task in a short report.
5. In **chat** state the selected Next Task ID/title and concise ECONOMICAL and HIGHER_ACCURACY suggestions for both tools. Use `autopilot recommend --task-id ...` for an already-selected task. Report missing model evidence without guessing.

## Milestones
At meaningful user-releasable milestones, schedule up to two tracked tasks: targeted debt cleanup only when concrete evidence warrants it, then required Release Verification (build, applicable E2E/integration, security/privacy, accessibility, performance). Never insert these after every small task. Do not invent task IDs or overwrite custom registry schema; use the existing registry/task allocator.

## Reporting
`visual report` is explicit on-demand only. `autopilot report` generates or updates static HTML pages with Design System, progress, evidence and traceable sources. Source content may be confidential; inspect generated reports before sharing. Leave canonical project files unchanged. Never publish sensitive docs or secrets to a CDN.

## Compatibility
Existing v2/v2.1/v2.2/v2.3/v2.4 custom policy and state remain. Project-specific rules take precedence over defaults. Always enforce required quality, privacy and security checks. Unknown schemas must be handled conservatively. Files carrying user edits are never silently overwritten.

## Documentation ownership and update triggers

Use `documentation.mode` in the user-owned stateRoot `.autopilot/config.json`. Missing or unrecognized mode preserves the project's existing workflow. Never infer a mode from `profile`. Explicit project rules (including MVP-first, report cadence and approval boundaries) always apply. Apply the following triggers only when a recognized documentation mode is selected.

| Authority or output | When to read or write |
| --- | --- |
| Registry and minimal checkpoint | Resume from active ID and its real registry status. On completion patch the affected record and evidence, then checkpoint active/next ID, phase or blocker only if changed. If interrupted between writes, reconcile from registry before resuming. |
| Original intake, specification, architecture, development plan, ADRs | Read scoped references. Preserve intake and historical decisions. Patch requirements, design or scope only on a material change; record a new decision when appropriate. |
| Progress summaries, incomplete lists, prompt reports, visual report | Derived views. Preserve user annotations. Refresh on explicit request or required project cadence. |
| User rules, settings and managed integration | Change on user configuration or guarded adoption/update. Never edit managed hashes by hand. |
| Installation manifest, backups and recovery journal | Written by lifecycle commands under their existing safeguards. |

In **lean** mode an ordinary task writes only changed authoritative information. If nothing changed, write nothing, including timestamps. On a specification-only correction edit just the relevant requirement unless task/checkpoint facts also changed. Use a short chat summary with actual checks and next action.
In **standard** mode use lean triggers and refresh the human progress summary at milestone boundaries.
In **comprehensive** mode record additional observed task evidence in the affected registry record when available and required milestone decision history, referencing canonical records rather than duplicating their contents.

Read the checkpoint, active record, applicable rules and scoped sources first. Expand context only when a dependency, changed source or recovery discrepancy requires it. Finish one coherent increment and honor existing stop conditions. Never shorten historical documents to meet a length target.
