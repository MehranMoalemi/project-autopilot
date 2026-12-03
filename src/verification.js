// Inputs describe the behavior affected by the diff. The caller supplies the
// strongest project requirement as a floor and adds any project-specific checks.
const riskTiers = new Map([
  ['documentation', 0], ['application', 1], ['migration', 2],
  ['lifecycle', 2], ['filesystem', 2], ['security', 3], ['upgrade', 3],
  ['rollback', 3], ['privacy', 3], ['full', 3],
]);

const plans = [
  ['documentation', ['validate affected documentation and references', 'privacy checks']],
  ['application', ['affected tests', 'relevant static checks']],
  ['integration', ['affected tests', 'relevant static checks', 'integration and recovery tests']],
  ['full', ['full project verification', 'applicable security and regression checks', 'privacy and package checks']],
];

export function verificationPlan(risk, boundary = 'incremental', minimumRisk) {
  const tier = boundary === 'incremental'
    ? Math.max(riskTiers.get(risk) ?? 3, minimumRisk === undefined ? 0 : riskTiers.get(minimumRisk) ?? 3)
    : 3;
  const [name, checks] = plans[tier];
  return {tier:name, checks, boundary, executed:false};
}
