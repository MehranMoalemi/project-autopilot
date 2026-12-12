import {hasManagedPolicy, hasCurrentPolicy} from './project.js';

const providers = {
  codex: {
    name: 'Codex',
    entry: 'Open the source checkout in Codex and paste this guidance into the session. Review applicable source AGENTS.md instructions and explicitly read the state AGENTS.md bridge if the state root is separate.',
  },
  claude: {
    name: 'Claude',
    entry: 'Open the source checkout in Claude and paste this guidance into the session. Review applicable CLAUDE.md instructions alongside AGENTS.md. Explicitly read the state AGENTS.md bridge even if it is outside Claude’s instruction discovery.',
  },
};

export function agentProfile(agent, {stateRoot}) {
  if (!Object.hasOwn(providers, agent)) throw new Error('Agent profile requires --agent codex or --agent claude');
  if (!hasManagedPolicy(stateRoot)) {
    throw new Error('Agent profile needs human review: managed AGENTS.md or .autopilot/POLICY.md ownership is missing, invalid or ambiguous. Inspect the installation with autopilot doctor.');
  }
  if (!hasCurrentPolicy(stateRoot)) throw new Error('Agent profile needs human review: installed managed policy differs from this CLI. Preview autopilot update --dry-run and update before continuing.');
  const {name, entry} = providers[agent];
  return `# ${name} agent profile

${entry}

- Use the same source and state roots for all Autopilot commands. Read stateRoot’s .autopilot/POLICY.md through the managed AGENTS.md bridge. It supplies the shared Autopilot workflow. Preserve applicable user-owned instructions and project rules, including custom MVP selection. In explicit lean mode, the current shared policy supersedes older generic Autopilot routine instructions, not intentional project requirements. Ask for human review if that distinction is unclear or required policy is missing.
- For continuation, run autopilot resume-plan to recover the active task and assess blockers. Preserve the authoritative project selector when choosing new work; otherwise use autopilot next. Use the context readiness already reported by resume-plan. Run autopilot context-plan --task-id ID when you need the file list or changed inputs require a new preview. Read all mandatory instructions including scoped AGENTS.md and CLAUDE.md under both roots. Retrieve the selected task and needed dependencies, not entire historical reports or unrelated specifications. Do not refresh derived views or timestamps after inspection. Stop on unresolved recovery, missing evidence, policy conflicts or a blocked context budget and ask for review before changing state.
- Follow the managed risk policy. Use autopilot verification-plan when reviewing check scope or autopilot verification-run for a read-only executor preview. Reuse sufficient existing tests; add tests only for concrete uncovered behavior or risk. Do not run the executor and equivalent manual checks twice. In explicit lean mode missing focused scripts block the executor rather than trigger an automatic full-suite run. Treat preview results as NOT_RUN. Execution requires explicit --execute --trust-checkout and a trusted source checkout. npm scripts and hooks can run shell commands with the current user’s permissions. Honor stricter project policy and mandatory security/privacy checks. Record actual outcomes and stop on failed checks.
- Confirm authorization before implementing a selected task. Obtain explicit human approval for sensitive lifecycle transitions and recovery writes. Use the existing evidence and dry-run workflow. A profile grants no execution or write authority. Keep operational state, evidence and recovery data private and out of Git, npm packages and shared output.
- Model recommendations are optional. Only when requested or required by project policy, use autopilot recommend --task-id ID for the selected task. Otherwise omit recommendations. Preserve conditional or unavailable statuses. Report UNAVAILABLE when capability is known to be unavailable and report missing evidence when access is unknown. Use only confirmed capabilities in the current environment and ask the user before changing providers.
`;
}
