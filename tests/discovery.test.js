import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {discover,discoveryLimits} from '../src/discovery.js';
import {sha} from '../src/project.js';

const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-discovery-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project=path.join(base,'source');
  const state=path.join(base,'state');
  fs.mkdirSync(project);
  fs.mkdirSync(state,{mode:0o700});
  const put=(relative,content='fixture',root=project)=>{
    const file=path.join(root,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,content);
    return file;
  };
  const scan=options=>discover(project,state,options);
  const run=(...args)=>spawnSync(process.execPath,[cli,'discover','--project',project,'--state-dir',state,...args],
    {input:'ignored\n',encoding:'utf8',timeout:8000});
  const snapshot=()=>fs.readdirSync(base,{recursive:true}).sort().map(relative=>{
    const file=path.join(base,relative);
    const stat=fs.lstatSync(file);
    return [relative,stat.mode,stat.mtimeMs,stat.isFile()?sha(fs.readFileSync(file)):null];
  });
  return {project,state,put,scan,run,snapshot};
}

test('dirty Next.js project has reproducible inventory with empty state and no content disclosure',t=>{
  const f=fixture(t);
  const git=(...args)=>spawnSync('git',['-C',f.project,...args],{encoding:'utf8'});
  assert.equal(git('init','-q').status,0);
  f.put('package.json',JSON.stringify({
    dependencies:{next:'private-url-sentinel',react:'18',other:'private-value'},
    devDependencies:{typescript:'5'},scripts:{build:'node -e "throw new Error(42)"',test:'private-command-sentinel'},
  }));
  f.put('src/app/page.tsx','private-source-sentinel');
  f.put('src/app/page.test.tsx');
  f.put('next.config.mjs');
  f.put('docs/ARCHITECTURE.md');
  f.put('README.md');
  assert.match(git('status','--short').stdout,/\?\?/);
  const before=f.snapshot();
  const one=f.run('--json');
  assert.equal(one.status,0,one.stderr);
  assert.equal(one.stdout,f.run('--json').stdout);
  assert.equal(one.stderr,'');
  assert.doesNotMatch(one.stdout,/private-.*-sentinel|throw new Error/);
  assert.ok(!one.stdout.includes(f.project)&&!one.stdout.includes(f.state));
  const result=JSON.parse(one.stdout);
  assert.equal(result.coverage,'COMPLETE_WITHIN_SCOPE');
  assert.equal(result.management.state,'NO_MARKERS_OBSERVED');
  assert.deepEqual(result.packages[0].knownDependencies,['next','react','typescript']);
  assert.deepEqual(result.packages[0].knownScripts,['build','test']);
  assert.equal(result.packages[0].dependencyCount,4);
  assert.ok(result.frameworks.some(item=>item.framework==='Next.js'&&item.status==='INFERRED'));
  assert.ok(result.inventory.some(item=>item.kind==='test'&&item.language==='TypeScript'));
  assert.ok(result.inventory.some(item=>item.kind==='architecture'));
  assert.match(f.run().stdout,/Coverage: COMPLETE_WITHIN_SCOPE/);
  assert.deepEqual(f.snapshot(),before);
});

test('monorepo hints and an explicit subproject keep framework signals and state roots separate',t=>{
  const f=fixture(t);
  f.put('package.json','{"workspaces":["apps/*"]}');
  f.put('apps/web/package.json','{"dependencies":{"vue":"3"}}');
  f.put('apps/web/next.config.js');
  f.put('apps/api/pyproject.toml');
  f.put('apps/api/server.py');
  f.put('nested/.git');
  f.put('nested/package.json','{"dependencies":{"astro":"4"}}');
  f.put('.autopilot/install.json','private-manifest',f.state);
  f.put('.autopilot/POLICY.md','private-policy',f.state);
  f.put('docs/FEATURE_REGISTRY.json','private-registry',f.state);
  f.put('.agent/state.json','private-checkpoint',f.state);
  const before=f.snapshot();
  const all=f.scan();
  assert.equal(all.structure.status,'INFERRED');
  assert.equal(all.excluded.NESTED_CHECKOUT,1);
  assert.ok(all.inventory.some(item=>item.language==='Python'));
  assert.equal(all.management.state,'MANAGED_INDICATORS');
  const web=f.scan({subproject:'apps/web'});
  assert.equal(web.scope,'apps/web');
  assert.deepEqual(web.inventory.map(item=>item.path),['next.config.js','package.json']);
  assert.ok(web.frameworks.some(item=>item.status==='CONFLICTING'&&item.framework==='Next.js'));
  assert.ok(web.frameworks.some(item=>item.status==='INFERRED'&&item.framework==='Vue'));
  assert.deepEqual(f.scan({subproject:'nested'}),{code:'INVALID_SCOPE'});
  assert.deepEqual(f.snapshot(),before);
});

test('excludes private, hidden, generated, credential-like and linked entries',t=>{
  const f=fixture(t);
  for (const name of ['.env','secret-note.md','docs/intake/MASTER_PROMPT/plan.json','docs/FEATURE_REGISTRY.json',
    'node_modules/pkg/package.json','vendor/demo/package.json','dist/package.json','src/runtime.generated.ts','coverage/index.html']) f.put(name);
  const outside=f.put('package.json','{"dependencies":{"next":"15"}}',f.state);
  try {fs.symlinkSync(outside,path.join(f.project,'package.json'),'file');}
  catch(error) {
    if(process.platform==='win32'&&['EPERM','EACCES'].includes(error.code)) t.diagnostic('File symlink privilege unavailable');
    else throw error;
  }
  fs.symlinkSync(f.state,path.join(f.project,'linked'),process.platform==='win32'?'junction':'dir');
  fs.linkSync(outside,path.join(f.project,'alias-package.json'));
  if(process.platform!=='win32') assert.equal(spawnSync('mkfifo',[path.join(f.project,'pipe')]).status,0);
  const result=f.scan();
  assert.ok(result.excluded.LINK>=1);
  assert.equal(result.excluded.SENSITIVE_NAME,2);
  assert.ok(result.excluded.GENERATED_VENDOR_OR_UNRELATED>=4);
  assert.equal(result.excluded.PRIVATE_STATE,2);
  assert.equal(result.usage.bytesRead,0);
  assert.ok(result.excluded.SPECIAL_OR_CHANGED>=1);
  assert.deepEqual(result.inventory,[]);
  for(const subproject of ['../state','linked','docs/intake','vendor','/absolute','a\\b']){
    assert.deepEqual(f.scan({subproject}),{code:'INVALID_SCOPE'});
  }
  assert.deepEqual(discover(f.project,path.join(f.project,'private')),{code:'INVALID_ROOTS'});
});

test('reports each budget and discards over-limit directory batches deterministically',t=>{
  const f=fixture(t);
  f.put('package.json','{"dependencies":{"next":"15"}}');
  f.put('api.js');
  f.put('z/deep/three/four/five/six/seven/hidden.js');
  const capped=overrides=>f.scan({limits:{...discoveryLimits,...overrides}});
  for (const [limits,gap] of [[{maxPaths:2},'PATH_LIMIT'],[{maxFiles:1},'FILE_LIMIT'],[{maxBytes:1},'BYTE_LIMIT'],[{},'DEPTH_LIMIT']]) {
    const result=capped(limits);
    assert.equal(result.coverage,'PARTIAL');
    assert.ok(result.gaps.includes(gap));
    assert.deepEqual(result,capped(limits));
  }
  assert.equal(capped({maxPaths:2}).usage.paths,2);
  let tick=0;
  const timed=f.scan({limits:{...discoveryLimits,maxMs:3},now:()=>tick++});
  assert.equal(timed.coverage,'PARTIAL');
  assert.ok(timed.gaps.includes('TIME_LIMIT'));
  f.put('package.json',' '.repeat(65537));
  assert.ok(capped({}).gaps.includes('MANIFEST_SIZE_LIMIT'));
});

test('an unreadable manifest yields a stable gap and empty projects remain unknown',t=>{
  const f=fixture(t);
  assert.equal(f.scan().frameworks[0].status,'UNKNOWN');
  const file=f.put('package.json','{}');
  const open=fs.openSync;
  fs.openSync=(target,...args)=>{
    if(target===file) throw Object.assign(new Error('private fixture path'),{code:'EACCES'});
    return open(target,...args);
  };
  try {
    const result=f.scan();
    assert.equal(result.coverage,'PARTIAL');
    assert.deepEqual(result.gaps,['MANIFEST_UNAVAILABLE']);
    assert.doesNotMatch(JSON.stringify(result),/private fixture path/);
  } finally {fs.openSync=open;}
  for (const [args,code] of [
    [['--max-files','0'],'INVALID_BUDGET'],[['--max-ms','1501'],'INVALID_BUDGET'],
    [['--apply'],'INVALID_OPTION'],[['--subproject','../state'],'INVALID_SCOPE'],
    [['--project','repeat'],'INVALID_OPTION'],
  ]) {
    const result=f.run('--json',...args);
    assert.equal(result.status,2,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),{code});
  }
});

test('content opens are limited to the selected scope manifest',t=>{
  const f=fixture(t);
  const manifest=f.put('apps/web/package.json','{}');
  f.put('apps/web/docs/design.md');
  f.put('apps/web/src/page.ts');
  f.put('apps/api/package.json','{"dependencies":{"express":"5"}}');
  f.put('.autopilot/POLICY.md','private policy',f.state);
  const opens=[];
  const open=fs.openSync;
  fs.openSync=(file,...args)=>{
    opens.push(file);
    return open(file,...args);
  };
  try {
    const result=f.scan({subproject:'apps/web'});
    assert.equal(result.usage.bytesRead,2);
    assert.deepEqual(opens,[manifest]);
  } finally {fs.openSync=open;}
});
