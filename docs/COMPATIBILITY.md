# Compatibility / Schema contract

## Supported engines

Node >=20; npm >=9 is recommended; CLI has no third-party runtime dependencies. The release CI matrix covers Ubuntu and Windows with Node.js 20, 22 and 24. See the release PR for results on its exact commit. macOS is a targeted platform, but is not in the current CI matrix; local macOS verification is recorded separately from CI coverage.

`report --open` uses macOS `open`, Windows `rundll32.exe` with the file protocol handler, or Linux `xdg-open`, with argument-based invocation and no shell. Linux requires a graphical display and the `xdg-open` utility. A successful launcher exit means the OS accepted the request; it does not prove the browser displayed the page. A failed launch leaves the generated report intact and prints its entry for manual opening.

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

Both commands show economical and higher-accuracy options for Codex and Claude. JSON retains the legacy `model` (provider hint) and `reason` alongside `assessment` and `tiers`. Keep the optional `model_catalog` object in the private project config. Set `targets` to an object mapping `Codex` and `Claude` to their actual environment names. For each entry in `models`, provide `provider`, `environment`, exact `id`, `capability` (`basic`, `balanced`, or `strong`), and supported `efforts` from least to most intensive (use only `default` if no effort override is configured). Record `cost: {level, source}` using `low`, `medium`, or `high` within that provider and environment, `availability: {kind, source}` with `account` or `documentation`, and `verifiedOn` as a UTC date (`YYYY-MM-DD`). Source labels should describe evidence without including credentials or account details. JSON includes these labels.

Documentation-only evidence is conditional. At 90 days evidence is stale and excluded. Without a suitable current entry the CLI reports `NO_SUITABLE_MODEL`. Update the catalog locally when provider access, pricing or model support changes. Recommendation performs no model or network calls and does not change models or replace quality gates.

### Update safety

`AGENTS.md` is special: only a marked v3 block is managed. Its original content remains, and edits outside the block do not cause update failure. `.autopilot/POLICY.md` is managed, and `.autopilot/config.json` is created once and user-owned thereafter. The v3 manifest records hashes and journal path for guarded rollback. Unrecognized or newer on-disk manifest schema is refused; automatic arbitrary future versions are not magically compatible.

### Version policy

Use SemVer: PATCH fixes without data format changes; MINOR new compatible tools/adapters; MAJOR breaking CLI or schema modifications with explicit migration functions, release notes, and tests. The initial 3.0.0-beta.1 is intentionally prerelease. Future schema migration work must be implemented and regression-tested before claiming support.

## Development efficiency analytics

`autopilot analytics [--json]` runs one ordinary context preview for the task selected by the existing project selection rules and prints only its measurement summary. Use the usual `--project` and `--state-dir`. Each call starts a new observation. `READY` means the context preview was ready for review, `EMPTY` means there were no Registry records, and `BLOCKED` means the preview could not establish readiness. It does not display task IDs, file paths or blocker text. Run `context-plan` separately to inspect a blocker.

`autopilot verification-run --measure` adds an `analytics` object to the existing result. Preview counts zero verification attempts and stays read-only. Execution still requires `--execute --trust-checkout` and preserves the existing check results, evidence, and stop behavior. Errors that prevent the executor from returning a result still use its usual error handling.

- **MEASURED.** File-read operations count successful whole-file reads at instrumented Registry, checkpoint, configuration and verifier manifest sites. Repeat reads count separately. Bytes are returned buffer lengths before decoding, including reads that later fail parsing. Metadata probes, planned files or bytes, failed reads, root resolution, other CLI reads and child-process I/O are excluded. Verification invocations count fixed-check spawn attempts including launch errors, excluding cleanup helpers and npm descendants. Existing check results describe outcomes including timeout and interruption. Elapsed milliseconds use a monotonic clock from operation entry to result, excluding root resolution and output formatting.
- **DERIVED.** Average bytes per read is observed bytes divided by successful observed read operations.
- **UNAVAILABLE.** A ratio with no successful reads or an overflowed counter is unavailable. Verification attempts are outside the context preview's observation window. Agent reads, tokens, total development time and savings have no measurement here. No comparable baseline is recorded.

Summaries exist only in memory and local command output. Keep that output private. Analytics writes no files and performs no telemetry transmission. As a result there are no analytics records to retain, recover or rewrite. Existing verification evidence is written only through the usual execution path and does not contain the new summary. Explicitly trusted npm scripts retain their existing ability to perform their own I/O.

## Project onboarding

`autopilot onboard` is the recommended first-run preview. It independently reports Autopilot management state (`UNINITIALIZED`, `LEGACY`, `MANAGED`, or `INVALID_OR_UNCERTAIN`) and development stage (`NEW_INTENT`, `DEVELOPMENT_UNDERWAY`, or `UNCERTAIN`). In an interactive terminal it displays evidence before asking for `new`, `adopt`, `inspect` or `cancel`. In CI, a noninteractive shell or with `--json`, use an explicit `--mode`. Without it the result is `MODE_REQUIRED` and stdin is not read. A recommendation never selects a mode.

Examples:

```sh
autopilot onboard --project ./app --mode inspect --json
autopilot onboard --project ./app --mode new --master-prompt "idea.md"
autopilot onboard --project ./app --state-dir ../private-state --mode adopt
```

By default the preview inspects the project directory for management state. Pass `--state-dir` to inspect a separate private root, including one that does not yet exist. Onboarding does not look up or save checkout mappings. A Master Prompt reference must be a nonempty regular Markdown or text file within one of the explicit roots. Relative references use the project root and native path separators. Onboarding checks metadata only. Use the separate intake command to read and archive the file.

### Brownfield discovery

```sh
autopilot discover --project ./checkout
autopilot discover --project ./checkout --subproject apps/web --state-dir /local/private-state --max-files 100 --json
```

Discovery scans one source root or an explicit forward-slash relative subproject. It works on dirty checkouts and performs no writes, installs, project script execution or uploads. The optional separate state root is checked for ownership and overlap and inspected only for known Autopilot marker metadata. Discovery never traverses its files or verifies the managed policy contents.

JSON schema 1 reports observed inventory paths, sizes and file categories, package declaration counts and known dependency/script names, framework signals, structure hints, management markers, budget usage, exclusion counts and coverage gaps. Source code, configuration, documentation and non-Node manifests are inventoried by metadata. For bounded `package.json` files, only derived counts and known names are emitted. Script bodies, dependency values and arbitrary manifest fields are omitted. Framework and workspace signals require review. A conflicting framework signal indicates a config filename without a matching declaration in a readable sibling manifest. It cannot establish that frameworks are incompatible or determine project architecture.

Default ceilings are 2,048 directory entries, 512 regular files, 256 KiB of actual manifest reads, 1,500 ms and six levels below the selected directory. Each manifest is limited to 64 KiB. Lower the first four limits with `--max-paths`, `--max-files`, `--max-bytes` and `--max-ms`. Time is checked between operations, including between manifest reads. Blocking filesystem calls and root resolution may overrun the deadline. A directory that exhausts the remaining entry budget is omitted as a unit so its filesystem enumeration order cannot affect the accepted inventory. Fixed exclusions cover hidden files, credential-like names, known private intake and state paths, common generated/vendor/cache directories, nested checkouts, links and special files. Discovery does not interpret arbitrary ignore files. Review relative filenames before sharing output.

`DISCOVERED` exits 0 for both `COMPLETE_WITHIN_SCOPE` and `PARTIAL`. Check `coverage` and `gaps` before drawing conclusions from missing entries. Invalid roots, scope, options or budgets exit 2 with a stable diagnostic. Discovery does not offer apply or report persistence.

### Requirements and feature mapping

```sh
autopilot map-requirements --project ./checkout --subproject apps/web --json
autopilot map-requirements --project ./checkout --state-dir /local/private-state --use-intake --json
autopilot map-requirements --project ./checkout --state-dir /local/private-state --from state:mapping.json --json
```

The first invocation proposes only `INFERRED` code/test observations from discovery. The second reads the F-011 original and checks it against its receipt. The third reads an explicitly designated mapping descriptor. Unprefixed descriptor paths resolve from the source root; `state:` requires an explicit split root. Descriptor and evidence paths are forward-slash relative paths. Specifications may live outside the selected subproject when explicitly designated. Implementation and test links must stay inside the F-012 discovery scope.

```json
{
  "specifications": [{"root": "source", "path": "docs/spec.md", "language": "en"}],
  "links": [],
  "dependencies": []
}
```

Use UTF-8 `.md`, `.markdown` or `.txt` with language `en`, `fa` or `en-fa`. Write one selected clause per line, for example `- [REQ-1] Store the order`. The preview preserves the root, document path, SHA-256, nearest heading line and clause line. Unlabelled lines are ambiguous excerpts. A descriptor can pin a specification with `sha256` to diagnose stale revisions. An unreadable or incomplete designated document stays in the report as such.

For a link, take the returned requirement `id`, add an explicit marker such as `// @requirement R-<id suffix>` in the relevant code or test, and supply `{ "requirement": "...", "specSha256": "...", "path": "src/example.js", "sha256": "...", "line": 1 }` in `links`. Both hashes and the exact marker must match. This establishes a traceable reference and leaves behavior and test validity for review. A proposed dependency uses `{ "requirement": "...", "requires": "..." }` with the two returned requirement IDs. A matching explicit Registry `source_refs` entry appears separately as a document reference.

JSON schema 1 reports documents, draft candidates, discovery coverage, rejected links/dependencies and Registry references. Candidate coverage is `MAPPED`, `UNMAPPED` or `UNCERTAIN`; owner review is always required. IDs are stable for unchanged paths and line positions, and hashes guard revisions. Duplicate normalized wording, reused labels with differing text and prefix overlap are structural signals; semantic contradiction and equivalence require review. Format/language declarations and script checks are conservative, with no automatic language identification. The parser does not interpret arbitrary Markdown or instructions embedded in inputs.

The preview accepts up to eight designated specifications plus the explicit intake archive, 128 candidates, 128 links and 128 dependency proposals. Reads are capped at 256 KiB per file and 1 MiB total, with discovery's own separate budgets. Output omits document text, source code, script bodies and absolute roots. It prints relative paths, which should be reviewed before sharing. A completed preview exits 0 even if coverage is partial; invalid input or roots exit 2. This command creates no draft files, executes no project code and never registers candidates.

Mapping gaps and discovery gaps are reported separately. The separate `context-plan` command budgets mandatory Registry, policy and context resources. If they exceed its default 64 KiB limit, rerun that preview with a larger `--max-bytes` value, such as `262144`. This changes only the context preview budget. Mapping coverage still follows the mapping and discovery limits above.

### Evidence-based gap analysis

```sh
autopilot gap-analysis --project ./checkout --state-dir /local/private-state --from state:mapping.json --json
autopilot gap-analysis --project ./checkout --state-dir /local/private-state --from state:mapping.json --evidence results.json --json
```

Use the same scope and mapping options as `map-requirements`, including `--subproject` or `--use-intake` when applicable. First obtain `snapshot.sha256` from a preview. A separate, explicitly supplied evidence file resolves relative to the private state root and must describe an already-observed test run associated with that snapshot. For example, adapt this schema using the actual requirement, matching test reference, snapshot hashes, and observed outcome.

```json
{
  "schema": 1,
  "kind": "REQUIREMENT_TEST_RESULTS",
  "snapshotSha256": "<snapshot.sha256>",
  "results": [{
    "requirement": "<requirement ID>",
    "specSha256": "<specification SHA-256>",
    "path": "tests/orders.test.js",
    "line": 1,
    "sha256": "<test file SHA-256>",
    "executed": true,
    "status": "PASS",
    "exitCode": 0
  }]
}
```

The test path, line and hash must match an explicit F-013 test link; the recorded outcome must pertain to behavior exercised by that test. A positive result requires `PASS` and exit 0; a negative result uses `FAIL` and a nonzero exit code. `NOT_RUN`, a discovered test, a marker alone or an aggregate `verification-run` result lacks per-requirement attribution. Evidence is attributed to the supplied private record by its SHA-256 and entry index. The preview checks consistency and freshness of those assertions; it does not independently execute or authenticate the run.

JSON schema 1 includes the observed scope, fingerprint, document and discovery gaps, evidence provenance, rejected entries and findings. All findings require owner review.

| Finding | Meaning |
| --- | --- |
| `VERIFIED` | A declared clause has an explicitly linked source file and a matching executed test result that passed on the pinned observed snapshot. |
| `PARTIAL` | Linked evidence exists, with insufficient positive execution evidence or a recorded failure. |
| `NOT_FOUND` | No matching evidence for the declared clause was found in the completely inspected scope. This makes no claim about feature absence. |
| `UNKNOWN` | Scope or inputs were incomplete, stale, ambiguous, unsupported or insufficient for a conclusion. |
| `CONFLICT` | Conflicting clauses or attributable positive and negative results coexist. The output retains both references. |

The fingerprint includes the descriptor, clause versions and links, inventory metadata, and bounded content hashes for observed source, test, configuration and manifest files. Changes to those inputs invalidate older records. Discovery and mapping budgets still apply. The private results file is limited to 256 KiB and 128 results. Unpinned code/configuration or a partial discovery makes the snapshot incomplete. The fingerprint covers the inspected scope; excluded inputs, external dependencies and the runtime environment may also affect behavior and still require review. Relative paths may be sensitive. Output omits raw source and evidence prose, executes no repository scripts, and writes no reports, Registry, checkpoint or lifecycle records.

### Human-reviewed project plan

```sh
autopilot project-plan --project ./checkout --state-dir /local/private-state --mode new
autopilot project-plan --project ./checkout --state-dir /local/private-state --mode adopt --from state:mapping.json
autopilot project-plan --project ./checkout --state-dir /local/private-state --mode adopt --from state:mapping.json \
  --decisions decisions.json --approval approval.json --private-preview
```

`new` reads and checks the archived Master Prompt and its receipt without brownfield discovery. `adopt` uses the mapping and gap-analysis workflow and can take `--subproject`, `--evidence` or optional `--use-intake`. Both modes require a separate private state root, an existing Registry and a valid checkpoint. The command emits JSON, reads only, and performs zero registration, lifecycle changes or execution.

Review each returned `candidate` and keep decisions in a private JSON file relative to stateRoot. Use schema 1 and a `decisions` array. An accepted entry contains `candidate`, `action: "ACCEPT"`, `title`, `priority`, `mvp` and a nonempty `acceptanceCriteria` array. Choose a priority `P0`–`P3` and independently choose `REQUIRED`, `OPTIONAL` or `POST_MVP`. ACCEPT retains the suggested ID and dependency candidates. MODIFY supplies the same fields with `action: "MODIFY"`, a new or retained `id` and an explicit `dependencies` array of Registry or proposed task IDs. REJECT and DEFER contain just `candidate` and `action`. Omitting a candidate leaves it undecided. The preview orders eligible proposals by dependencies, then priority and ID, and reports collisions, unresolved dependencies and existing prerequisites that still block implementation.

Inspect the resolved actions and relevant evidence before approving. `--private-preview` includes the exact before/after Registry byte images as base64 for local diffing. These bytes contain the whole private Registry; keep the output private. The default view shows hashes and counts and omits task titles, acceptance text, approval identity and Registry bytes. Relative references remain visible. The checkpoint hash is bound to the preview, with no proposed change.

To record approval or rejection, keep a separate private JSON file containing `schema: 1`, `decision: "APPROVE"` or `"REJECT"`, `planSha256` from the reviewed preview and `by` identifying the actual reviewer. Retain private versions of the decision and approval files for audit. The CLI validates the supplied record, with no authentication of the person who authored it. Changes to an effective input, decisions, evidence, roots or Registry/checkpoint invalidate the digest. Revise the decision file, regenerate the preview and record a new decision as needed. Only an eligible, matching approval exposes a `batch` in explicit private output. Any application requires a separate workflow.

The plan is a bounded diagnostic over F-011/F-013/F-014 evidence. It preserves conflict references, treats unobserved behavior as unknown and does not assume missing evidence means absent functionality. Supply an inspectable scope and current evidence. File reads and record counts are capped, including 128 decision entries and 512 existing Registry records. Hashes describe the inspected snapshot; concurrent external filesystem changes and evidence authenticity require human review.

### Safe project apply and undo

1. Prepare the review with `project-plan --prepare-apply`, using the same mode, mapping and decision inputs as the regular preview. Review the exact Registry diff with `--private-preview` locally. Keep plan inputs, decisions, approvals and private exports under `docs/project-plans/` in the external state root.
2. Add `"purpose": "REGISTRY_BATCH"` to the private approval record, using the reviewed `planSha256`, `schema: 1`, `decision: "APPROVE"` and actual reviewer. `intake --bootstrap` authorizes only original intake. A bootstrap or preview approval cannot authorize this batch.
3. Dry-run with the reviewed digest and the same inputs. When the dry-run agrees with the review, remove only `--dry-run` to register the exact batch.

```sh
autopilot project-plan --mode adopt --prepare-apply --project ./checkout --state-dir /private/state \
  --from state:docs/project-plans/mapping.json --decisions docs/project-plans/decisions.json --private-preview

autopilot registry add --approved-plan --mode adopt --project ./checkout --state-dir /private/state \
  --from state:docs/project-plans/mapping.json --decisions docs/project-plans/decisions.json \
  --approval docs/project-plans/approval.json --expect-plan-sha256 "$reviewed_digest" --dry-run

autopilot registry undo --project ./checkout --state-dir /private/state --dry-run
```

Adopt requires one clean Git checkout. Untracked files, submodules, multiple linked worktrees, filter attributes on tracked files and special index flags are rejected. For `new`, use `--mode new --source-manifest docs/project-plans/source.json` in both commands. The private manifest format is `{"schema":1,"files":[{"path":"README.md","sha256":"<64 hex characters>"}]}`. An empty new root uses an empty array. The complete non-Git root may contain only the listed scaffold files (`README.md`, `LICENSE`, `LICENSE.md`, `.gitignore`), each at most 64 KiB. Real requirements come from the independently archived intake, which can originate outside that root.

The command recalculates the plan and checks the exact approval, accepted batch, source, Registry and checkpoint under the shared operation lock. Dry-run follows the same read-only validation without acquiring the lock, creating backup/journal files or printing private batch contents. The writer inserts into the existing array without re-encoding prior records or wrapper metadata. Guarded operations are limited to a Registry of 256 KiB after registration and one private state root. The checkpoint is verified and never written. Changing the Registry journal, including after undo, invalidates the prior guarded plan. Direct `registry add --from` remains available for independently reviewed private batches and cannot be combined with `--approved-plan`.

For recovery, inspect `registry undo --dry-run` first. Guarded undo requires the exact recorded Registry state and checkpoint with no reference to the added tasks. It restores the byte-exact prior Registry from the journal. A pending journal blocks cooperating writers. A process killed while holding a lock may leave that lock behind; inspect the private journal and lock ownership manually before recovery. Atomic replacement covers one file on the same filesystem. Journal, backup and Registry are separate files, and power loss or filesystem behavior can break durability across them. Concurrent edits outside Autopilot's lock, source snapshot limits, and the authenticity of the local approval still require care. Apply never starts work or marks a feature complete.

### Master Prompt intake

Use the state directory already initialized or adopted with Autopilot. Intake requires an explicit private split root outside the project and its Git worktrees.

```sh
autopilot intake --project ./my-project --state-dir /local/private-state --from master.md --json
autopilot intake --project ./my-project --state-dir /local/private-state --from master.md --bootstrap --json
```

Relative input paths resolve from `--project`. Intake accepts nonempty UTF-8 `.md`, `.markdown`, and `.txt` files up to 256 KiB and 200 extracted blocks. It rejects symlinks, parent traversal, binary control characters, malformed UTF-8 and likely credentials. Credential detection is heuristic. If blocked for secret review, inspect and sanitize the source locally before resubmitting it. Errors use a `BLOCKED` status and exit 2. Output includes hashes and line references and omits source prose and absolute private paths.

Preview is read-only. After reviewing its references alongside the input, authorize a write separately with `--bootstrap`. Under the shared operation lock, intake publishes a new private directory at `docs/intake/MASTER_PROMPT/` containing the original bytes in `ORIGINAL_PROJECT_PROMPT.md`, the source filename and SHA-256 in `receipt.json`, and the private draft in `plan.json`. An identical archived original with a valid receipt is a no-op. A different original or an existing legacy `docs/intake/ORIGINAL_PROJECT_PROMPT.md` requires manual review. A process interruption before publication may leave a private staging directory and an operation lock. Inspect them locally before clearing either. The lock coordinates Autopilot writers, while filesystem changes by external processes remain outside its guarantees.

The planner uses headings, paragraphs and list boundaries to propose source-linked candidates for human review. Even extracted requirements are provisional. The draft gives acceptance prompts and questions for each candidate and leaves dependencies, priorities and MVP decisions open. Review the private draft and original together for semantic interpretation and concrete acceptance conditions. The operation runs locally without a model or project scripts. A separate review and explicitly authorized Registry batch are required to register tasks. Keep the entire intake directory private.

The source probe examines at most 256 directory entries and four directory levels below the source root. Its signals are nonempty source and test-like files, entry/scaffold-like filenames, possible project documents, and the presence of a Git marker. It skips common generated/vendor and hidden paths, does not traverse nested Git scopes or symlinks, and never reads source content or executes repository scripts. It reports incomplete evidence and uses `UNCERTAIN` when needed. A prompt combined with an otherwise empty inspected project can support `NEW_INTENT`. Source metadata cannot certify a business requirement or the absence of implementation outside the inspected scope. The management probe reads only recognized state files, capped at 256 KiB per file, and checks managed bridge/policy integrity. It leaves detailed diagnosis to `doctor` and `resume-plan`. Inspection is point-in-time and assumes no concurrent filesystem redirection.

Choosing a mode or cancelling does not change project state. Selecting `new` when there is developed-project evidence returns `MODE_CONFLICT`. Setup, prompt archiving, planning, adoption and Registry registration are outside this preview. Existing `init`, `adopt` and `update` behavior is unchanged, and npm installation never presents an onboarding prompt.

Interactive selections require Enter. EOF and Ctrl+C cancel. With `onboard` followed by its options, invalid argument syntax returns `INVALID_OPTION` and an unsupported mode returns `INVALID_MODE`; both exit with status 2. Documentation examples and conventional app routing scaffolds do not establish development on their own. When a scan reaches a limit, missing signals are not reported as evidence of absence.

## Agent profiles

Run `autopilot prompt --agent codex` or `autopilot prompt --agent claude` after `init` or `update` / `adopt`. Use the same roots for the profile and subsequent commands. Paste the output into the chosen session. The selection applies to one invocation. Both ordinary profile output and `--dry-run` are read-only and produce identical text. Plain `prompt` still prints the original intake template.

The state-root `.autopilot/POLICY.md` is the canonical Autopilot workflow. The existing managed block in state-root `AGENTS.md` points to it. Applicable user-owned project rules and scoped instructions still apply, including custom MVP selection. Profile output adapts the entry guidance for each provider and refers to the same workflow and CLI contracts. Optional model recommendations use the existing private catalog and retain its availability statuses.

Profiles are session text. They do not create or edit `AGENTS.md`, `CLAUDE.md` or project configuration. Existing init/update/adopt ownership checks and `update --dry-run` still govern writes to the managed bridge and policy. The profile checks both against the install manifest and the current CLI templates; it stops for review if ownership is missing, ambiguous, modified, or the installed templates are stale. `doctor` also detects stale managed templates even when the version and manifest hashes match. Preview `update --dry-run` before syncing. It does not interpret conflicts in user-authored text.

Use the existing `resume-plan` and `context-plan` results to assess readiness and read mandatory instructions in both roots. Use the existing verification and lifecycle commands for previews, trust consent and human approval. A profile does not detect installed agents, verify provider capability or execute commands.

## Lean policy upgrade and legacy review

After installing a new release, run `autopilot update --dry-run`, review the managed changes, apply `autopilot update`, then run `autopilot doctor`. A version match alone does not establish that the current policy is installed. Doctor compares ownership hashes and current templates; it does not certify agent compliance.

If a legacy project still over-reads documentation, rewrites reports or runs excessive tests, run `autopilot policy-audit --json` **once on demand** using the usual roots. It scans a fixed list of root instructions and known legacy recovery/delivery/test policy files, up to 128 KiB each, skipping quoted/fenced examples, linked/unsupported inputs and historical reports. It returns only relative resource names, line numbers, categories and tentative ownership labels, with a 100-finding cap and a 4,096-character per-line analysis limit. `REVIEW_REQUIRED` identifies patterns for human review, not proven conflicts. `INCOMPLETE` or `NO_KNOWN_PATTERNS` is not a semantic safety verdict. Scoped policies outside the fixed list, indirect references and arbitrary prose are not resolved. Review findings locally; the command never writes or runs project scripts. Do not publish private diagnostics without review.

For projects that explicitly select `documentation.mode: lean`, the current managed policy governs ordinary Autopilot orchestration in place of inherited generic routines. Preserve intentional project requirements, including MVP selection, acceptance evidence, weekly/milestone reporting, security, privacy, integration and release checks. If an older rule might be intentional, reconcile that line with the owner. Do not erase legacy blocks or edit managed hashes; `update` changes only managed content. No automatic modification of user-owned files, reports, Registry or lifecycle history is performed by the audit. Start a fresh agent session after updating. Live Codex/Claude behavior remains outside CLI enforcement.

## Feature priority and MVP scope

Use the private config's `selection.mode` to opt into `priority` or `mvp-first`. Both respect an optional `selection.milestone` and `selection.allowedIds` list. Keep using the project's authoritative selector for custom policies. The default retains legacy ordering. In MVP mode a REQUIRED task brings its transitive prerequisites into scope. A POST_MVP or excluded prerequisite requires a project decision. Eligible active work takes precedence, then P0 through P3, then UNCLASSIFIED, with registry order breaking ties. Legacy CRITICAL, HIGH, MEDIUM and LOW rank like P0 through P3.

Preview with `autopilot update --migrate-priorities --dry-run`. Review the affected IDs and ambiguities before applying without `--dry-run`. Use the usual private state directory for Git projects. Missing priority and MVP fields receive UNCLASSIFIED. Maps remain read-only. The ordinary update journal retains the original registry bytes. Use `autopilot rollback --dry-run` before rolling back the latest operation. After interruption inspect the private operation journal and current hashes before removing a stale lock or restoring any bytes.

### Private task registration

`registry add --from <private-json-file> --dry-run` validates a nonempty JSON array; remove `--dry-run` to append. Each new record needs a unique string `id`, nonempty `title`, `status: NOT_STARTED`, `priority` (P0–P3 or UNCLASSIFIED), `mvp` (REQUIRED, OPTIONAL, POST_MVP or UNCLASSIFIED), and optional string-ID `dependencies`. Unknown metadata is preserved. Existing arrays and recognized array wrappers are supported; maps, ambiguous schemas and unknown versions remain read-only. Registry and input must be outside Git. Preview reports counts and relative changed paths without task contents.

Use `--expect-registry-sha256 HEX` and `--expect-checkpoint-sha256 HEX` to bind an addition to previously reviewed file bytes. Both options accept exactly 64 hexadecimal digits, case-insensitive, and can be supplied independently. Supply both when approval covers both files. The checkpoint guard requires an existing regular `.agent/state.json` without symlinks. Preview checks the supplied hashes without acquiring a lock or writing anything. Execution checks them again under the shared operation lock before writing a backup, journal or Registry. A stale hash aborts the addition. This protects the supplied baseline against cooperating writers. The input batch is not fingerprinted by these options. External editors or other noncooperating processes can still change files outside the shared lock. Neither option applies to undo.

The shared operation lock protects cooperating writers. A private `.autopilot/backups/registry-add.json` journal holds exact previous bytes and hashes before replacement. Pending operations block further additions. `registry undo --dry-run` previews recovery; `registry undo` restores only when current bytes match the recorded before/after state. User edits require manual reconciliation. Earlier journals remain archived; undo targets only the latest addition. Checkpoints and managed-file rollback are unchanged. Repeating an addition rejects duplicate IDs without rewriting. Atomic rename and file fsync protect ordinary process interruptions; sudden power loss and noncooperating filesystem writers remain platform/filesystem limitations. Keep input and backups private and never publish command output containing operational evidence.

### Task context preview

`autopilot context-plan [--task-id ID] [--max-files N] [--max-bytes N] [--json]` is read-only. Defaults are 12 planned files and 65,536 planned bytes; positive integer overrides are supported. Automatic selection uses existing project rules; explicit IDs are looked up without changing eligibility, active task or checkpoint. Custom authoritative selectors should supply their selected ID.

Required resources include the Registry (task definition, acceptance criteria and dependency records), existing checkpoint/config and discovered root/scoped AGENTS.md, CLAUDE.md and managed policy. Explicit `source_refs`, `adr_refs`, `architecture_refs` are required by default; `optional_refs` are optional. Strings resolve from sourceRoot. Structured references use `{ "root": "source"|"state", "path": "relative/file", "required": true|false }`. Private paths never fall back to sourceRoot. Each explicit reference adds existing `AGENTS.md` and `CLAUDE.md` from its owning root’s ancestor chain, from outer to inner directories on first discovery. Shared ancestors are checked once. These policies are mandatory even for optional references. The preview lists applicable policies and leaves precedence and interpretation to the Agent’s existing rules. Paths must use forward slashes; absolute paths, traversal, URLs and symlinks are refused. Expansion is capped at 128 resources/dependency records. Unsupported or conflicting evidence blocks readiness.

The preview reads authoritative selection JSON; referenced files and policies are inspected for size/path safety only. It prints no file contents. Budgets cover planned context, not module loading or discovery I/O. Mandatory overflow reports additional capacity rather than truncating policies. Optional references fill remaining capacity in stable declared order. `ready` means the preview is ready for Agent review, not that implementation context is semantically complete: the Agent must read mandatory instructions and follow additional required references, including environment/global instructions not discoverable from these roots. No cloud requests, bundles, caches, locks or journals are created. Sizes are point-in-time metadata; revalidate before consuming files if the checkout changes.

### Recovery and resume diagnostics

`autopilot resume-plan [--task-id ID] [--max-files N] [--max-bytes N] [--expect-resume-sha256 HEX] [--json]` is read-only. It checks the checkpoint active task for continuation and otherwise uses the existing selector, including configured priority, scope and MVP rules. Results distinguish `SAFE_TO_RESUME`, `NO_ELIGIBLE_TASK`, `NEEDS_REVIEW`, `BLOCKED_RECOVERY` and `INSUFFICIENT_EVIDENCE`. Only `SAFE_TO_RESUME` sets `canContinue`.

- **Task selection.** The configured selector and checkpoint determine the candidate. Resume recognizes `NOT_STARTED`, `READY`, `IN_PROGRESS`, `PARTIALLY_IMPLEMENTED`, `TODO` and `OPEN` after existing case normalization. Completed, blocked and unknown statuses cannot resume. Direct prerequisites must be in a recognized completed status. The task's optional `blockers` field must be absent or an empty array.
- **Context readiness.** Mandatory files and instructions must fit the context budget. A ready context can still accompany an ineligible task, tracked Git changes or pending recovery.
- **Safe continuation.** `SAFE_TO_RESUME` requires the task, context, Git, checkpoint and recovery checks to agree. Tracked changes such as a package upgrade still yield `NEEDS_REVIEW` when the other checks pass.
- **Lifecycle authorization.** `PARTIALLY_IMPLEMENTED` is supported for read-only continuation of existing work. The official transition command keeps its own status table and approval requirements. A resume preview grants no permission to transition a task or execute verification.


When you say **continue** in an Agent chat, the Agent should use the same source and private state roots throughout:

1. Run `autopilot resume-plan --json` first. Use `autopilot next --json` when a separate selection is needed and no project selector takes precedence. Review pending recovery, context gaps, stale checkpoints or inconsistent bytes before development. Use the applicable existing undo or rollback preview for diagnosis. Preserve the current files and backups.
2. Use the existing context readiness result. Run `autopilot context-plan --task-id ID --json` if you need the file list or current evidence is stale. Read the mandatory instructions from both roots. Choose the appropriate existing Agent profile with `autopilot prompt --agent codex` or `--agent claude`. Increase the context preview budgets explicitly when mandatory resources do not fit. Use the same budgets when rechecking a resume digest.
3. Use `autopilot verification-plan` to review check scope, or `autopilot verification-run --task-id ID` to preview the fixed executor. Follow the managed policy for proportional checks, material record updates and a concise chat summary. Verification execution still requires the existing `--execute --trust-checkout` gates. Selection, accepting a suggestion in chat and all previews leave lifecycle state unchanged.

```sh
autopilot resume-plan --project ./checkout --state-dir /local/private-state --max-bytes 262144 --json
autopilot resume-plan --project ./checkout --state-dir /local/private-state --max-bytes 262144 \
  --expect-resume-sha256 "$previous_digest" --json
```

The resume digest covers the selected task, included context, inspected recovery records and current Git revision. Included resource bytes are hashed locally without displaying their contents. A mismatch requires review. Private approval or evidence files are covered when included in the task's context references. Use the original project-plan/registry dry-run to revalidate batch approvals and gap analysis to revalidate test evidence. The resume digest itself grants no approval.

Recovery validation checks backup hashes and current bytes using the latest journals. It follows recognized task and Registry archives when a later recorded operation may explain differing bytes. Backups and reads are bounded, with at most 128 directory entries inspected when following the journal chain, 512 reads, a 1 MiB per-file limit and an 8 MiB combined limit. External work during inspection, untracked files and arbitrary historical or custom recovery locations are outside that snapshot. Unsafe Git evidence or incomplete recovery requires review. Current DONE closeout requires a GitHub PR, passing CI evidence and human approval. Projects without GitHub or CI can use previews, but need those external records for the current closeout workflow. A detected GitHub remote does not establish CI availability.

Checks cover the current lock/receipt, latest registry-add journal, current upgrade journal, latest managed update and default report staging/backup markers. Invalid or inaccessible recovery metadata blocks. No recursive history scan or lock removal occurs. Custom report destinations, unreferenced historical journals, untracked Git files and submodules are outside this bounded check. Git runs with optional locks and fsmonitor disabled, a timeout and output limit. A clean tracked working tree does not establish that all work is safe or complete. Review private evidence and planned policies before proceeding. No reset, cleanup, checkpoint repair or rollback is automatic.

### Explicit task lifecycle

`task transition --id ID --to STATUS --evidence PRIVATE_JSON [--dry-run]` changes one private task. Supported transitions: NOT_STARTED/READY → IN_PROGRESS or DONE; IN_PROGRESS → BLOCKED or DONE; BLOCKED → IN_PROGRESS. No new status is introduced. Historical direct DONE records no invented intermediate execution. Ambiguous status aliases, maps, custom lifecycle policies and pending recovery are refused.

Evidence JSON uses `schema: 1`, `taskId`, `from`, `to`, `registryHash` (SHA-256 of exact current Registry bytes), `provenance`, `verification: "human-reviewed"`, `verifiedOn` (within 30 days), and `approval: {approved: true, by: "reviewer"}`. DONE also requires full commit SHA, GitHub PR URL, `ci: {result: "PASS", source: "evidence reference"}`, and `acceptance: [{criterion: "exact registered criterion", result: "PASS", source: "evidence reference"}]` covering all registered criteria in order. These are explicitly approved human assertions, not CLI remote verification. No network verification is performed; stronger project lifecycle policies require a project-specific validator. Keep evidence private.

Starting sets an empty active checkpoint, refuses another active task, and preserves unrelated fields. DONE clears only matching active/next references; historical DONE leaves an unrelated checkpoint unchanged. Stale/conflicting active references require separate reconciliation. Only the selected JSON object is replaced; unrelated Registry bytes are retained. `.autopilot/backups/task-transition.json` contains exact before/after bytes and hashes for Registry and changed checkpoint. Journal-first, file fsync, shared locking, byte rechecks and atomic individual replacements support interruption recovery; this is not a two-file atomic transaction or a power-loss guarantee. Pending task journals block ordinary shared-lock writers. `task undo --dry-run` previews recovery; `task undo` accepts each current file only at its recorded before/after state and refuses user edits. Recovery evidence remains on failure. Earlier journals are archived privately. Checkpoints must already exist. Repeated transitions/evidence are rejected rather than fabricating history.

### Verification execution

`autopilot verification-run [--task-id ID] [--risk TYPE] [--minimum-risk TYPE] [--boundary incremental|integration|pr|release|publication] [--json]` previews the plan. Add `--execute --trust-checkout` to run it. Use execution with a trusted source checkout: npm runs the checkout's project scripts and their configured lifecycle hooks. Registry text, task IDs and policy settings are never used as shell commands or arguments to those scripts. An explicit task ID bypasses task selection, not the verification gates.

The fixed check IDs are `docs` (`check:docs`), `affected` (`test:affected`), `static` (`check`), `privacy` (`privacy:check`) and `full` (`verify`). All run via the npm CLI installed alongside the active Node executable, with the source root as working directory. Documentation and application plans use dedicated scripts where present. Missing focused scripts escalate to full verification in existing, standard and comprehensive modes. In explicitly configured lean mode, an incremental documentation or application plan with missing focused scripts returns `BLOCKED` and `NOT_RUN`, without launching any checks or creating evidence, unless the project explicitly requires full verification. Use approved focused checks or explicitly select full verification if justified; never treat a blocked executor as a passed gate. Integration, security, privacy, unknown risk and nonincremental boundaries require `verify`. Privacy is always checked explicitly. A project may raise the floor with `verification.minimumRisk` and add fixed IDs with `verification.requiredChecks` in private config. Missing required scripts block execution. Supply the actual risk of the change, or register a structured `verificationRisk` on the task. Free-text task notes are not used to lower the gate.

Checks stop on failure, interruption, timeout or excessive output. The overall execution deadline is 15 minutes. Each check has a wall-clock limit of 120–600 seconds and a combined stdout/stderr limit of 2 MiB. The result reports status, exit code and observed output size without retaining raw subprocess output. Execution requires an existing external private state root. Evidence goes under `.autopilot/backups/verification/`. A terminated executor may leave an incomplete record and the usual operation lock. Cancellation and forced stops request process-tree termination where supported and report descendant cleanup as unverified. Scripts have the permissions of the current user, so run only reviewed project code. The run does not update task status or checkpoint.


## Report input boundaries

`report` accepts the following source paths from the project and state roots. Each is relative to its root.

- `docs/PROJECT_SPECIFICATION.md`, `docs/DEVELOPMENT_PLAN.md` and `docs/ARCHITECTURE.md`.
- Numbered Markdown reports (`REPORT_001.md` or `REPORT-001.md`) directly in `docs/` or `docs/progress/PROMPT_REPORTS/`.
- Numbered Markdown ADRs (`ADR-001.md` or `ADR_001.md`) directly in `docs/decisions/` or `docs/adr/`.

The canonical feature and bug registries are read from the state root only. The report renders IDs, titles, status, priority, descriptions and counts. Review those fields and the allowed Markdown before sharing. Report manifests contain only allowed document paths and hashes, plus output hashes. The report omits checkpoint data, intake, project plans, private review decisions, lifecycle evidence and other operational files.

Symlinks, directory junctions, special files and hard-linked files at eligible input paths fail closed. Other directories are not traversed. Input is limited to 1 MiB per file, 16 MiB in aggregate and 2,000 entries per allowlisted directory. The report checks canonical paths and file identity around bounded descriptor reads. Portable Node.js filesystem APIs cannot make the whole scan an atomic snapshot against concurrent directory replacement. Generate reports from a trusted, stable checkout. Text and quoted HTML attributes are escaped. Common credential patterns receive best-effort redaction in admitted Markdown. The default HTML loads no remote script. `--gsap-cdn` makes an explicit browser-side CDN request.

`help`, `--help` and `version` work without a state directory. `upgrade`, including its preview, may contact the npm registry. CLI analysis uses local evidence.

The CI matrix exercises Ubuntu and Windows on Node 20, 22 and 24. Timeout tests use bounded retries for intermittent Windows fixture cleanup errors. Production verification continues to report descendant termination as unverified after forced interruption.
