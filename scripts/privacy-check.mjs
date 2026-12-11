import {execFileSync} from 'node:child_process';
import fs from 'node:fs';

const approvedPackageDocs = new Set(['docs/COMPATIBILITY.md','docs/PUBLISHING.md','docs/README_FA.md','docs/ROOT_OWNERSHIP.md','docs/UPGRADE.md']);
const sentinel=['PRIVATE','SELF','DOGFOODING','SENTINEL'].join('_');
const sensitiveContent = new RegExp(`(?:${sentinel}|(?:API_KEY|ACCESS_TOKEN|PASSWORD|SECRET)\\s*[:=]\\s*["']?[A-Za-z0-9_/-]{16,})`,'i');

const privatePath = name => /^(?:\.autopilot\/(?:POLICY\.md$|config\.json$|install\.json$|backups\/|upgrade\/|\.update\.lock(?:\.handoff)?$)|\.agent\/(?:state\.json$|recovery\/)|docs\/(?:visual-report\/|project-plans\/|FEATURE_REGISTRY\.json$|bugs\/BUG_REGISTRY\.json$|progress\/(?:PROJECT_STATUS\.md$|INCOMPLETE_FEATURES\.md$|PROMPT_REPORTS\/)|intake\/(?!\.gitkeep$)))/.test(name);

function gitPaths() {
  return execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
}

function packagePaths() {
  const command=process.env.npm_execpath ? process.execPath : 'npm';
  const args=[...(process.env.npm_execpath?[process.env.npm_execpath]:[]),'pack','--ignore-scripts','--dry-run','--json'];
  const output=execFileSync(command,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  return JSON.parse(output)[0].files.map(file=>file.path);
}

function stagedContent(name) {
  return execFileSync('git',['show',`:${name}`],{encoding:'utf8'});
}

try {
  const tracked=gitPaths();
  if (tracked.some(privatePath)) throw new Error('operational state is tracked in Git');
  const agents=tracked.includes('AGENTS.md') ? stagedContent('AGENTS.md') : '';
  if (agents.includes('PROJECT_AUTOPILOT_NPM_V3_START')) throw new Error('generated agent bridge is tracked in Git');
  if (tracked.filter(name=>!name.startsWith('tests/')).some(name=>sensitiveContent.test(stagedContent(name)))) {
    throw new Error('sensitive content pattern found in Git index');
  }
  const packed=packagePaths();
  if (packed.some(privatePath)) throw new Error('operational state would enter the npm package');
  if (packed.some(name=>name.startsWith('docs/')&&!approvedPackageDocs.has(name))) {
    throw new Error('unreviewed documentation would enter the npm package');
  }
  if (packed.some(name=>sensitiveContent.test(fs.readFileSync(name,'utf8')))) {
    throw new Error('sensitive content pattern found in npm package');
  }
  console.log('Privacy gate: Git index and npm package contents passed');
} catch (error) {
  const safeMessages=new Set([
    'operational state is tracked in Git','generated agent bridge is tracked in Git',
    'sensitive content pattern found in Git index','operational state would enter the npm package',
    'unreviewed documentation would enter the npm package','sensitive content pattern found in npm package',
  ]);
  console.error(`Privacy gate: ${safeMessages.has(error.message)?error.message:'scan failed; package and index could not be verified'}`);
  process.exitCode=1;
}
