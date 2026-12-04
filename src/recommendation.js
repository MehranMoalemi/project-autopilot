const providers = ['Codex', 'Claude'];
const capability = new Map([['basic', 1], ['balanced', 2], ['strong', 3]]);
const costs = new Map([['low', 1], ['medium', 2], ['high', 3]]);
const effortByProvider = {
  Codex: new Set(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  Claude: new Set(['default', 'low', 'medium', 'high', 'xhigh', 'max']),
};
const freshnessDays = 90;

function excerpt(value) {
  const items = Array.isArray(value) ? value.slice(0, 4) : [value];
  return items.filter(item => typeof item === 'string').map(item => item.slice(0, 240)).join(' ');
}

function assess(task) {
  const type = excerpt(task.type ?? task.category).replaceAll('_', ' ');
  const detail = [task.scope, task.description ?? task.summary, task.acceptance_criteria ?? task.acceptanceCriteria,
    task.testing_requirements ?? task.testRequirements].map(excerpt).join(' ');
  const evidence = [excerpt(task.title), type, detail, excerpt(task.risk)].join(' ');
  if (['HIGH', 'CRITICAL'].includes(String(task.risk).toUpperCase()) ||
      /\b(security|privacy|credentials?|authentication|authorization|access control|encryption|migration|schema change|backward compatibility|breaking change|architecture|cross-platform|integration tests?)\b|امنیت|حریم خصوصی|مهاجرت|معماری/i.test(evidence))
    return {complexity: 'HIGH', reason: 'Registered metadata indicates risk, architectural work or integration testing.'};
  if (/\b(unknown|unclear|tbd|to be determined)\b/i.test(detail))
    return {complexity: 'UNKNOWN', reason: 'The registered scope or requirements are uncertain.'};
  if (detail.trim() && /\b(docs?|documentation|typo|readme)\b/i.test(type+' '+excerpt(task.title)))
    return {complexity: 'LOW', reason: 'The task records a bounded documentation change.'};
  if (detail.trim() && /\b(feature|bugfix|implementation|implement|fix|bug|test)\b/i.test(type+' '+excerpt(task.title)))
    return {complexity: 'MODERATE', reason: 'The task records implementation or testing scope.'};
  return {complexity: 'UNKNOWN', reason: 'Task metadata is insufficient to estimate complexity.'};
}

function documented(entry, now) {
  if (!entry || !capability.has(entry.capability) || !costs.has(entry.cost?.level) ||
      typeof entry.cost.source !== 'string' || !entry.cost.source.trim() ||
      typeof entry.availability?.source !== 'string' || !entry.availability.source.trim() ||
      !['account', 'documentation'].includes(entry.availability.kind) ||
      typeof entry.id !== 'string' || !/^[\w][\w.:/@+-]{0,159}$/.test(entry.id) ||
      typeof entry.environment !== 'string' || !entry.environment.trim() ||
      !Array.isArray(entry.efforts) || !entry.efforts.length ||
      !entry.efforts.every(effort => effortByProvider[entry.provider].has(effort)) ||
      (entry.efforts.includes('default') && entry.efforts.length !== 1))
    return 'INCOMPLETE_EVIDENCE';
  const date = Date.parse(entry.verifiedOn);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.verifiedOn ?? '') || !Number.isFinite(date) ||
      new Date(date).toISOString().slice(0, 10) !== entry.verifiedOn || date > now)
    return 'INCOMPLETE_EVIDENCE';
  if (now - date >= freshnessDays * 86400000) return 'STALE_EVIDENCE';
  return entry.availability.kind === 'account' ? 'VERIFIED' : 'CONDITIONAL';
}

function match(catalog, provider, minimum, accuracy, now, economical) {
  const entries = Array.isArray(catalog?.models) ? catalog.models.filter(entry => entry?.provider === provider) : [];
  const environment = catalog?.targets?.[provider];
  const inEnvironment = entries.filter(entry => entry.environment === environment);
  const evaluated = inEnvironment.map(entry => ({entry, status: documented(entry, now)}));
  const usable = evaluated.filter(({entry, status}) =>
    ['VERIFIED', 'CONDITIONAL'].includes(status) && capability.get(entry.capability) >= minimum &&
    (!economical?.id || capability.get(entry.capability) > capability.get(economical.capability) ||
      (entry.id === economical.id && entry.efforts.at(-1) !== economical.effort)));
  const accuracyOrder = economical?.capability === 'basic' ? 1 : -1;
  usable.sort((a, b) => Number(b.status === 'VERIFIED') - Number(a.status === 'VERIFIED') ||
    (accuracy ? accuracyOrder * (capability.get(a.entry.capability) - capability.get(b.entry.capability)) : 0) ||
    costs.get(a.entry.cost.level) - costs.get(b.entry.cost.level));
  if (!usable.length) {
    const evidence = evaluated.some(item => item.status === 'STALE_EVIDENCE') ? 'STALE_EVIDENCE' :
      evaluated.some(item => item.status === 'INCOMPLETE_EVIDENCE') ? 'INCOMPLETE_EVIDENCE' : 'NO_MATCH';
    const missing = !Array.isArray(catalog?.models) ? 'NO_CATALOG' : !environment ? 'NO_TARGET_ENVIRONMENT' : null;
    return {status: 'NO_SUITABLE_MODEL', evidence: missing ?? evidence};
  }
  const {entry, status} = usable[0];
  return {status, id: entry.id, environment: entry.environment, capability: entry.capability,
    effort: accuracy ? entry.efforts.at(-1) : entry.efforts[0], verifiedOn: entry.verifiedOn,
    cost: {level: entry.cost.level, source: entry.cost.source},
    availability: {kind: entry.availability.kind, source: entry.availability.source}};
}

export function recommendTiers(task, catalog, now = Date.now()) {
  const assessment = assess(task);
  const minimum = assessment.complexity === 'LOW' ? 1 : assessment.complexity === 'MODERATE' ? 2 : 3;
  const tiers = {};
  for (const [tier, accuracy] of [['ECONOMICAL', false], ['HIGHER_ACCURACY', true]]) {
    tiers[tier] = Object.fromEntries(providers.map(provider =>
      [provider, match(catalog, provider, accuracy ? Math.max(2, minimum) : minimum, accuracy, now,
        accuracy ? tiers.ECONOMICAL[provider] : undefined)]));
  }
  return {assessment, tiers};
}
