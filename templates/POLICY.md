# Project Autopilot v3 — Lean Delivery & Visual Intelligence

**Goal:** Ship a real runnable product quickly, with clean code, security, correct acceptance criteria, traceable progress and minimal overhead. The npm engine lives inside `node_modules`, but original prompt, living specification, feature/bug registries, ADRs, reports, decisions and project state belong to their configured source or private state workspace.

## Effective workflow and legacy instructions

This file is the single source of truth for routine Autopilot orchestration, not a replacement for project requirements. In explicitly selected `documentation.mode: lean`, use the workflow below instead of inherited generic Autopilot routines that reread all documents, refresh derived views after every task, create a report per prompt, automatically recommend models or run every test. An explicit project-specific requirement (including a reporting cadence, acceptance criterion, test strategy, security rule or release gate) still applies. Missing or unknown modes retain their existing behavior. If an older instruction might be an intentional project requirement, reconcile that specific conflict with the owner rather than silently dropping it. Do not edit project-owned instructions or managed hashes to resolve ambiguity. `autopilot policy-audit --json` is an on-demand, read-only aid for reviewing known legacy patterns after an upgrade; do not run it for every task.

## Normal development (`continue`, `ادامه بده`)
1. Read the checkpoint, authoritative task record and applicable instructions. Retrieve the selected record and necessary prerequisite records from the Registry; do not load the entire Registry into model context merely to select one task. Do not reread full specifications, plans, bug lists, historical reports or evidence archives unless a required gate, scoped reference or unresolved discrepancy actually needs them. A context preview is metadata, not permission to skip mandatory instructions. Resume eligible active work first. Otherwise use the authoritative project selector, including existing custom priority and MVP rules. Reuse current scoped context and verification evidence while their inputs and requirements still match. Resolve recovery, stale evidence and context gaps before work.
2. Choose the smallest meaningful slice of the authorized task. Classify the risk from the actual change and implement the slice before recording outcomes. Reuse existing product and architecture decisions. Expand discovery or planning only when evidence is missing, stale or conflicting.
3. Use the appropriate checks below and honor all project-specific gates. Record actual results and identify mandatory or relevant checks left pending.
4. Update only canonical facts that materially changed. Apply lifecycle updates through the existing authorized workflow. Never infer a transition from a preview, task selection, implementation or test outcome.
5. Give one short chat summary of the change, relevant checks, real blockers and the next eligible task if available. Recommend models only on request or when project policy requires it. Reuse the current selection and qualify availability with evidence. Start another task only when authorized by the user or the established continuation workflow.

## Verification by risk

| Change risk | Default checks |
| --- | --- |
| Low: wording, formatting or behavior-preserving edits | Review the affected content, links or relevant lightweight static checks. Add a test only for a concrete regression risk. Use the documentation tier, including its privacy check, for documentation-only changes. |
| Medium: isolated behavior or UI changes | Reuse existing tests when they cover the changed behavior. Add or update a focused test only for a concrete uncovered acceptance criterion or regression risk. Do not create tests just because a task was selected. Run affected tests and applicable type, static or build checks. Use the application tier for isolated application changes. |
| High: authentication, authorization, security, privacy, financial behavior, migration, filesystem, concurrency, lifecycle or recovery | Test the actual boundary and run relevant integration and recovery checks. Run full verification for security, privacy, upgrade, rollback or unclear impact. Classify changes to instructions and examples by their consequences, including security and release procedures. |
| Formal PR, release and publication boundaries | Run the full required gate and all applicable security, privacy, integration and release checks. |

Use the strongest applicable risk or project floor. Keep existing security, privacy, data integrity, acceptance and integration requirements. Use `autopilot verification-plan` when the check scope needs review, or `verification-run` when inspecting or using the fixed executor. A preview never runs checks. The executor’s trust and consent gates remain mandatory. In explicit lean mode, missing focused scripts on a low/medium-risk incremental plan block that executor instead of automatically running the full suite. Use an existing approved focused check or explicitly choose full verification when justified; unexecuted checks are NOT_RUN, never PASS. Other modes and an explicit project-required full check retain the existing fallback. High-risk and formal gates are unchanged. Do not create a new test when existing valid evidence covers the same behavior. Do not run the fixed executor and the same manual checks redundantly. Repeat unchanged checks only for a concrete reason such as a required gate, changed inputs or an inconclusive result. Never invent or inflate test evidence.

## Milestones
At meaningful user-releasable milestones, schedule up to two tracked tasks: targeted debt cleanup only when concrete evidence warrants it, then required Release Verification (build, applicable E2E/integration, security/privacy, accessibility, performance). Never insert these after every small task. Do not invent task IDs or overwrite custom registry schema; use the existing registry/task allocator.

## Reporting
`visual report` is explicit on-demand only. `autopilot report` generates or updates static HTML pages with Design System, progress, evidence and traceable sources. Source content may be confidential; inspect generated reports before sharing. Leave canonical project files unchanged. Never publish sensitive docs or secrets to a CDN.

## Compatibility
Existing v2/v2.1/v2.2/v2.3/v2.4 custom policy and state remain. Project-specific rules take precedence over defaults. Always enforce required quality, privacy and security checks. Unknown schemas must be handled conservatively. Files carrying user edits are never silently overwritten.

## Documentation ownership and update triggers

Apply these triggers as defaults in all modes. Before writing a file, identify the changed authoritative fact and why that file owns it. If neither exists, do not open a derived report merely to refresh it. Always preserve explicit project rules, required reporting cadences and historical records. Read `documentation.mode` from the user-owned stateRoot config for additional recording requirements. Missing or unknown modes preserve existing project workflows. Never infer a mode from `profile`.

| Record | Material change that warrants an update |
| --- | --- |
| Feature Registry | Actual status, acceptance evidence or dependency changes. Preserve lifecycle history. |
| Bug Registry | An observed bug, status change or resolution. |
| Checkpoint | A real change to the active or next ID, phase or blocker. Reconcile discrepancies through the existing recovery workflow. |
| Specification, architecture, development plan and ADRs | Scoped change to requirements, design, scope, sequence, priority or dependencies. Preserve original intake and prior decisions. |
| Project Status and Incomplete Features | Meaningful milestone, project-state or outstanding-work change. Reference canonical records instead of repeating them. |
| NEXT_TASK | The authoritative selection changed and project policy requires this persisted derived view. |
| Prompt reports | Explicit project requirement or request, formal checkpoint, audit or release boundary. Reuse an existing report for that event. |
| User settings and managed integration | User configuration or guarded adoption/update. Never edit managed hashes by hand. |
| Manifest, backups and recovery journals | Existing authorized operations under their established safeguards. |

Inspection, selection, previews and repeated check results leave canonical records alone unless new authoritative facts must be recorded. Compare facts before saving. Skip timestamp-only and formatting-only rewrites. During routine development, use chat for the completion summary. Do not refresh PROJECT_STATUS, INCOMPLETE_FEATURES, DEVELOPMENT_PLAN, NEXT_TASK or historical evidence as a batch. Keep required report content in one location and reference authoritative evidence rather than copying it.

Lean mode records changed authoritative facts. Standard mode also refreshes materially changed progress at milestones. Comprehensive mode adds observed evidence and required milestone decisions with references. These modes preserve user annotations, managed-file ownership and any stricter project requirements.
