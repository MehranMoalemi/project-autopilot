import fs from 'node:fs';
import path from 'node:path';
import {sha,ensureSafe} from './project.js';
import {isGitCheckout} from './roots.js';
import {acquireOperationLock} from './operation-lock.js';
import {findRegistry,metadata} from './registry.js';

const PAGES=['overview','specification','features','roadmap','releases','bugs','quality','architecture','decisions','history','sources'];
const LABELS={overview:'نمای کلی',specification:'نیازمندی‌ها',features:'Featureها',roadmap:'نقشه راه',releases:'انتشارها',bugs:'باگ‌ها',quality:'کیفیت و تست',architecture:'معماری',decisions:'ADRs',history:'گزارش‌ها',sources:'منابع'};
const esc=t=>String(t??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DOCUMENTS=['PROJECT_SPECIFICATION.md','DEVELOPMENT_PLAN.md','ARCHITECTURE.md'];
const COLLECTIONS=[
  ['docs',/^REPORT[_-]\d+\.md$/i],
  ['docs/progress/PROMPT_REPORTS',/^REPORT[_-]\d+\.md$/i],
  ['docs/decisions',/^ADR[_-]\d+\.md$/i],
  ['docs/adr',/^ADR[_-]\d+\.md$/i],
];
const MAX_INPUT_BYTES=1024*1024;
const MAX_TOTAL_BYTES=16*MAX_INPUT_BYTES;
const MAX_DIRECTORY_ENTRIES=2000;
const protect=t=>String(t).replace(/(?:sk-[a-zA-Z0-9_-]{12,}|Bearer\s+[a-z0-9._~+/-]{8,})/gi,'[REDACTED]').replace(/\b(api[_ -]?key|password|access[_ -]?token|secret)\b\s*[:=]\s*["']?[^\s"']+/gim,'$1=[REDACTED]');

function inputPath(root,relative,type) {
  const file=ensureSafe(root,relative);
  const stat=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(!stat)return null;
  if(!stat[type]() || fs.realpathSync.native(file)!==file) {
    throw new Error('Unsupported or noncanonical report input: '+relative);
  }
  return {file,stat};
}

function readInput(root,relative,budget,{optional=false,maxBytes=MAX_INPUT_BYTES}={}) {
  const input=inputPath(root,relative,'isFile');
  if(!input&&optional)return null;
  if(!input || input.stat.nlink!==1n)throw new Error('Missing or linked report input: '+relative);
  const flags=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0);
  const fd=fs.openSync(input.file,flags);
  try {
    const verify=()=>{
      const current=inputPath(root,relative,'isFile')?.stat;
      const opened=fs.fstatSync(fd,{bigint:true});
      if(!opened.isFile() || [current,opened].some(stat=>!stat || stat.nlink!==1n ||
        ['dev','ino','size','mtimeNs','ctimeNs'].some(key=>stat[key]!==input.stat[key]))) {
        throw new Error('Report input changed during read: '+relative);
      }
    };
    verify();
    const size=Number(input.stat.size);
    if(size>maxBytes || size>budget.remaining)throw new Error('Report input byte limit exceeded');
    const buffer=Buffer.alloc(size+1);
    let length=0;
    while(length<buffer.length) {
      const count=fs.readSync(fd,buffer,length,buffer.length-length,null);
      if(count===0)break;
      length+=count;
    }
    verify();
    if(length!==size)throw new Error('Report input changed during read: '+relative);
    budget.remaining-=size;
    return buffer.subarray(0,length);
  } finally {fs.closeSync(fd);}
}

function reportDocuments(root,budget) {
  const paths=DOCUMENTS.map(name=>'docs/'+name);
  for(const [relative,pattern] of COLLECTIONS) {
    const input=inputPath(root,relative,'isDirectory');
    if(!input)continue;
    const dir=fs.opendirSync(input.file);
    try {
      let count=0;
      for(let entry;(entry=dir.readSync())!==null;) {
        if(++count>MAX_DIRECTORY_ENTRIES)throw new Error('Report input directory limit exceeded');
        if(pattern.test(entry.name))paths.push(relative+'/'+entry.name);
      }
    } finally {dir.closeSync();}
  }
  return paths.sort().flatMap(relative=>{
    const bytes=readInput(root,relative,budget,{optional:true});
    return bytes?[{path:relative,bytes:bytes.length,hash:sha(bytes),content:protect(bytes.toString('utf8'))}]:[];
  });
}
function reportRoot(root) {
  if(!fs.lstatSync(root).isDirectory())throw new Error('Unsupported report root directory');
  return fs.realpathSync.native(root);
}
const panel=(title,body,sub='')=>`<section class="panel"><header><h2>${esc(title)}</h2><p>${esc(sub)}</p></header>${body}</section>`;
const card=(label,value,detail='')=>`<div class="metric glass"><span class="eyebrow">${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(detail)}</small></div>`;
const chart=(counts)=>{const total=Object.values(counts).reduce((a,b)=>a+b,0);if(!total)return '<p>داده‌ای برای نمودار وجود ندارد.</p>';return '<div class="chart">'+Object.entries(counts).map(([label,n],i)=>`<div class="chartrow"><span>${esc(label)} <b>${n}/${total}</b></span><div class="track" role="img" aria-label="${esc(label)}: ${n} of ${total}"><div class="fill fill${i%5}" style="width:${100*n/total}%"></div></div></div>`).join('')+'</div>';};
function doc(db,tail){return db.find(d=>d.path.endsWith(tail))?.content||'';}
const source=(x,include)=>`<details class="glass source"><summary>${esc(x.path)} <small>${(x.bytes/1024).toFixed(1)} KiB</small></summary><p class="mono">sha256: ${esc(x.hash)}</p>${include&&x.content?`<pre>${esc(x.content.slice(0,150000))}</pre>`:'<p>Preview omitted by default; inspect source locally.</p>'}</details>`;
function recordList(arr){if(!arr.length)return '<p>داده ثبت نشده یا Schema نامشخص است.</p>';return '<input class="filter" type="search" aria-label="جست‌وجو" placeholder="جست‌وجو در شناسه، عنوان، وضعیت…"><div class="cards">'+arr.map(metadata).map(r=>`<article class="glass item" data-search="${esc([r.id,r.title,r.status].join(' ').toLowerCase())}"><span class="eyebrow">${esc(r.id)}</span><span class="tag">${esc(r.status)}</span><h3>${esc(r.title)}</h3><details><summary>جزئیات</summary><p>${esc(r.description||'توضیح ثبت نشده')}</p><small>Priority: ${esc(r.priority)}</small></details></article>`).join('')+'</div>';
}
function outline(text){const matches=[...text.matchAll(/^#{1,4}\s+(.+)$/gm)].map(x=>x[1]).slice(0,100);return matches.length?'<div class="chips">'+matches.map(x=>`<span>${esc(x)}</span>`).join('')+'</div>':'<p>سرفصلی در منابع موجود نیست.</p>';}
function pageData(page,d){
  const features=d.features.records,bugs=d.bugs.records;
  const s=d.stat;const verified=s.byStatus.VERIFIED||0;
  if(page==='overview')return `<div class="metrics">${card('Featureهای ثبت‌شده',s.features,'مستند به Registry')}${card('VERIFIED',verified,'نیازمند Evidence واقعی')}${card('باگ‌ها',s.bugs,'وضعیت واقعی Registry')}${card('منابع',d.docs.length,'غیرحساس و قابل نمایه')}</div>`+panel('پیشرفت Featureها',chart(s.byStatus),'نسبت وضعیت‌های ثبت‌شده، نه درصد زمان باقی‌مانده')+panel('بخش‌های گزارش','<div class="links">'+PAGES.filter(p=>p!=='overview').map(p=>`<a class="glass" href="${p}.html">${esc(LABELS[p])} ↗</a>`).join('')+'</div>');
  if(page==='features')return panel('Featureها',recordList(features))+panel('توزیع وضعیت',chart(s.byStatus));
  if(page==='bugs')return panel('باگ‌ها',recordList(bugs));
  if(page==='specification')return panel('ساختار نیازمندی‌ها',outline(doc(d.docs,'PROJECT_SPECIFICATION.md')))+panel('Living Specification',`<details class="glass copy"><summary>مشاهده متن</summary><pre>${esc(doc(d.docs,'PROJECT_SPECIFICATION.md')||'موجود نیست')}</pre></details>`);
  if(page==='roadmap')return panel('فازها و برنامه',outline(doc(d.docs,'DEVELOPMENT_PLAN.md')))+panel('متن برنامه',`<details class="glass copy"><summary>نمایش متن کامل</summary><pre>${esc(doc(d.docs,'DEVELOPMENT_PLAN.md')||'موجود نیست')}</pre></details>`);
  if(page==='releases')return panel('Release Readiness','<div class="glass copy"><p>وضعیت انتشار فقط بر اساس Evidence مرتبط قابل تأیید است. اگر مدرکی نیست وضعیت UNKNOWN باقی می‌ماند.</p><p>Milestone: فقط اصلاح فنی مستند و سپس Quality Gate مناسب Release؛ نه اجرای تست سنگین پس از هر Feature کوچک.</p></div>')+panel('سرفصل Milestoneها',outline(doc(d.docs,'DEVELOPMENT_PLAN.md')));
  if(page==='architecture')return panel('اجزای معماری',outline(doc(d.docs,'ARCHITECTURE.md')))+panel('Architecture',`<details class="glass copy"><summary>نمایش سند</summary><pre>${esc(doc(d.docs,'ARCHITECTURE.md')||'موجود نیست')}</pre></details>`);
  if(page==='quality'){const test=d.docs.filter(x=>/REPORT[_-]\d+/.test(x.path)).flatMap(x=>x.content.split('\n').filter(y=>/\b(PASS|FAIL|NOT_RUN|test|build|E2E|lint|typecheck)\b|تست/i.test(y)).map(line=>({src:x.path,line:line.slice(0,700)}))).slice(-240);return panel('شواهد تست نقل‌شده',test.length?test.map(t=>`<details class="glass source"><summary>${esc(t.line.slice(0,110))}</summary><p>${esc(t.line)}</p><small>${esc(t.src)}</small></details>`).join(''):'<p>شواهد مشخصی در گزارش‌های موجود پیدا نشد؛ PASS فرض نشده است.</p>')+panel('Quality policy','<p>تست‌های معمولی Risk-Based هستند. Security/Privacy/Acceptance و Release Gates اجباری در موارد مربوط حذف نمی‌شوند.</p>');}
  if(page==='decisions')return panel('Architecture Decision Records',d.docs.filter(x=>/\/decisions\/|\/adr\//i.test(x.path)).map(x=>source(x,true)).join('')||'<p>ADR ثبت نشده است.</p>');
  if(page==='history')return panel('گزارش‌های قبلی',d.docs.filter(x=>/REPORT[_-]\d+/i.test(x.path)).map(x=>source(x,true)).join('')||'<p>گزارشی پیدا نشد.</p>');
  return panel('فهرست منابع',d.docs.map(x=>source(x,false)).join('')||'<p>مستندی وجود ندارد.</p>');
}
const CSS=`:root{--ink:#1f224a;--sub:#626b8a;--violet:#8050f3;--pink:#fd66a4;--mint:#0cc9a5;--blue:#36a8ff;--amber:#fcbf65;--bg:#f4f4ff;--glass:rgba(255,255,255,.66);font-family:Inter,ui-sans-serif,-apple-system,system-ui,Tahoma,sans-serif;color:var(--ink)}*{box-sizing:border-box}body{margin:0;direction:rtl;background:radial-gradient(ellipse at 4% 5%,#d1ebff,transparent 38%),radial-gradient(ellipse at 95% 4%,#e0c6ff,transparent 38%),radial-gradient(ellipse at 60% 88%,#ffe8d9,transparent 49%),var(--bg);line-height:1.75;min-height:100vh}a{text-decoration:none;color:inherit}a:focus-visible,summary:focus-visible,input:focus-visible{outline:3px solid #625cf5;outline-offset:3px}.shell{max-width:1530px;margin:auto;padding:20px;display:grid;grid-template-columns:235px minmax(0,1fr);gap:22px}.glass{background:var(--glass);border:1px solid rgba(255,255,255,.85);backdrop-filter:blur(20px) saturate(140%);-webkit-backdrop-filter:blur(20px) saturate(140%);box-shadow:0 15px 50px #5a5a9a16}.sidebar{border-radius:26px;padding:20px;align-self:start;position:sticky;top:20px}.brand{display:flex;align-items:center;gap:12px;padding:5px 0 18px;font-weight:900}.logo{width:42px;height:42px;border-radius:14px;background:linear-gradient(135deg,#5d4ce5,#ff6dba);display:grid;place-items:center;color:white;font-size:26px}nav{display:grid;gap:3px}nav a{padding:9px 13px;border-radius:13px;font-size:13px;font-weight:600}nav a:hover{background:#ffffff80}nav a.active{background:linear-gradient(100deg,#6253dd,#a05cf7);color:white}.main{min-width:0;padding:16px 5px 55px}.top{color:var(--sub);font-size:12px;margin:3px 4px 23px}.hero{background:linear-gradient(112deg,#6252db,#9562f2 54%,#ed78ad);padding:36px;border-radius:30px;color:white;box-shadow:0 20px 50px #7652d948;overflow:hidden}.hero h1{font-size:clamp(29px,4vw,47px);line-height:1.23;margin:14px 0}.hero p{margin:0;max-width:720px;color:#f9f4ff}.eyebrow{text-transform:uppercase;letter-spacing:1px;font-size:11px;font-weight:800;color:#846aaf}.hero .eyebrow{color:#f2dfff}.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:15px;margin-top:27px}.metric{border-radius:21px;padding:22px;display:grid;gap:4px}.metric strong{font-size:33px;color:#453070}.metric small{font-size:12px;color:var(--sub)}.panel{margin:32px 0}.panel header h2{margin:0;font-size:21px}.panel header p{font-size:12px;margin:3px 0 16px;color:var(--sub)}.chart,.copy{padding:23px;border-radius:20px}.chartrow{margin-bottom:17px}.chartrow span{display:flex;justify-content:space-between;font-size:13px;font-weight:700}.track{height:13px;background:#e8e7f5;border-radius:13px;overflow:hidden}.fill{height:100%;border-radius:13px;background:var(--mint)}.fill1{background:var(--violet)}.fill2{background:var(--amber)}.fill3{background:var(--pink)}.fill4{background:var(--blue)}.cards,.links{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px}.links a,.item{padding:18px;border-radius:19px}.item h3{margin:10px 0}.tag{float:left;background:#e3defb;border-radius:30px;padding:3px 9px;font-size:10px;font-weight:800}.filter{width:100%;padding:14px 17px;border-radius:15px;border:1px solid #c8c0eb;background:#ffffffc9;margin:0 0 15px;font:inherit}.source{border-radius:14px;padding:15px 20px;margin-bottom:8px;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:700}details[open] summary{margin-bottom:13px}.copy pre,.source pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:750px;overflow:auto;font-size:12px;font-family:inherit}.mono{font-family:monospace;font-size:11px;direction:ltr;unicode-bidi:isolate}.chips{display:flex;flex-wrap:wrap;gap:8px}.chips span{padding:7px 12px;background:#ffffffc8;border-radius:18px;font-size:12px}.muted{color:var(--sub)}footer{margin-top:42px;font-size:11px;color:var(--sub)}.hidden{display:none!important}@media(max-width:980px){.shell{grid-template-columns:185px 1fr}.metrics{grid-template-columns:repeat(2,1fr)}}@media(max-width:720px){.shell{display:block;padding:10px}.sidebar{position:static}.sidebar nav{display:grid;grid-template-columns:repeat(3,1fr)}.sidebar nav a{text-align:center}.hero{padding:25px}.main{padding:15px 0}.cards,.links{grid-template-columns:1fr}}@media(max-width:440px){.metrics{grid-template-columns:1fr}.sidebar nav{grid-template-columns:repeat(2,1fr)}}@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;
const JS=`(()=>{'use strict';for(const el of document.querySelectorAll('.filter'))el.addEventListener('input',()=>{const q=el.value.toLowerCase();for(const n of document.querySelectorAll('.item'))n.classList.toggle('hidden',!n.dataset.search.includes(q))});if(!matchMedia('(prefers-reduced-motion: reduce)').matches&&window.gsap){window.gsap.from('.metric,.panel',{opacity:0,y:18,stagger:.07,duration:.65,ease:'power2.out',clearProps:'all'})}})();`;
const DESIGN=`<div class="metrics">${card('Color','Vibrant','Violet • Mint • Coral')}${card('Surface','Liquid Glass','Blur • white border')}${card('Shape','26px','Soft geometry')}${card('Motion','GSAP','Optional enhancement')}</div>`+panel('Design Anatomy','<div class="cards"><div class="glass copy"><h3>Hierarchy</h3><p>Hero → overview metrics → visual summaries → expandable deep evidence.</p></div><div class="glass copy"><h3>Accessibility</h3><p>Keyboard focus, semantic details, readable contrast and reduced motion.</p></div><div class="glass copy"><h3>Materials</h3><p>White alpha .66 + backdrop blur 20px + saturation 140%. Preserve text legibility without backdrop filter support.</p></div><div class="glass copy"><h3>Animations</h3><p>GSAP only if local bundled vendor or opted-in CDN is available. Transitions remain functional without it.</p></div></div>')+panel('Tokens & Components','<div class="glass copy"><pre>--violet #8050f3 | --mint #0cc9a5 | --pink #fd66a4 | --blue #36a8ff | --amber #fcbf65\n--ink #1f224a | --sub #626b8a | --glass rgba(255,255,255,.66)\nSpacing scale: 4, 8, 12, 16, 24, 32, 48; grid 1530px / 235px sidebar\nTypography: system UI; h1 29–47px; cards 12–16px; focus ring 3px\nComponents: nav, hero, metrics, status chips, bar charts, search cards, expandable sources\nInformation anatomy: source-backed label, value, denominator, evidence, uncertainty.</pre></div>');
function htmlPage(label,slug,body,{gsap=false,design=false}={}){
  const pre=design?'../':'../';
  const nav=PAGES.map(p=>`<a href="${pre}pages/${p}.html" class="${slug===p?'active':''}">${esc(LABELS[p])}</a>`).join('');
  const addon=gsap?'<script defer src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js"></script>':'';
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(label)} · Project Atlas</title><link rel="stylesheet" href="../assets/report.css"></head><body><div class="shell"><aside class="sidebar glass"><a class="brand" href="../index.html"><span class="logo">✦</span><span>Project Atlas<br><small class="muted">Autopilot v3</small></span></a><nav aria-label="ناوبری">${nav}<a href="../design-system/index.html" class="${design?'active':''}">Design System</a></nav></aside><main class="main"><header class="top">Project Autopilot / ${esc(label)}</header><div class="hero"><span class="eyebrow">VISUAL INTELLIGENCE · v3</span><h1>${esc(label)}</h1><p>نمای شفاف پروژه، با جزئیات قابل باز شدن و داده‌های واقعی ثبت‌شده</p></div>${body}<footer>Project Atlas · Generated locally · Review for sensitive content before sharing.</footer></main></div>${addon}<script defer src="../assets/report.js"></script></body></html>`;
}
export function report(root,{gsapCdn=false,sourceRoot=root,output}={}){
  const implicitDefault=output===undefined;
  output??='docs/visual-report';
  root=path.resolve(root);
  const stateInputRoot=reportRoot(root),sourceInputRoot=reportRoot(path.resolve(sourceRoot));
  const base=ensureSafe(root,'docs');if(!fs.existsSync(base))throw new Error('docs/ folder missing');
  if(typeof output!=='string'||!output.trim()||path.isAbsolute(output)||path.win32.isAbsolute(output)||
     output.split(/[\\/]/).includes('..')||(process.platform!=='win32'&&output.includes('\\')))throw new Error('Report output must be a relative private directory');
  const out=ensureSafe(root,output);
  const relative=path.relative(root,out);
  const defaultOutput=path.join(base,'visual-report');
  if(!relative||relative.split(path.sep).some(part=>['.autopilot','.agent','node_modules'].includes(part))||out===base||base.startsWith(out+path.sep)||
     (out!==defaultOutput&&out.startsWith(defaultOutput+path.sep)))throw new Error('Report output overlaps protected state');
  const legacyDefault=implicitDefault&&sourceInputRoot===stateInputRoot&&out===defaultOutput;
  if(!legacyDefault&&(isGitCheckout(out)||isGitCheckout(root)))throw new Error('Report output must remain outside a Git checkout');
  const budget={remaining:MAX_TOTAL_BYTES};
  const docs=reportDocuments(stateInputRoot,budget);
  if(sourceInputRoot!==stateInputRoot)docs.push(...reportDocuments(sourceInputRoot,budget));
  const registryRead=file=>readInput(stateInputRoot,path.relative(stateInputRoot,file),budget);
  const features=findRegistry(stateInputRoot,'feature',registryRead),bugs=findRegistry(stateInputRoot,'bug',registryRead);
  const counts=new Map();
  for(const record of features.records){
    const {status}=metadata(record);
    counts.set(status,(counts.get(status)??0)+1);
  }
  const stat={features:features.records.length,bugs:bugs.records.length,byStatus:Object.fromEntries(counts)};
  const data={docs,features,bugs,stat};
  const outputs={'assets/report.css':CSS,'assets/report.js':JS,
    'index.html':'<!doctype html><html lang="fa"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=pages/overview.html"><title>Project Atlas</title></head><body><a href="pages/overview.html">Open report</a></body></html>',
    'data/summary.json':JSON.stringify({features:stat.features,bugs:stat.bugs,counts:stat.byStatus,sourceHashes:docs.map(d=>({path:d.path,hash:d.hash}))},null,2)};
  for(const p of PAGES) outputs[`pages/${p}.html`]=htmlPage(LABELS[p],p,pageData(p,data),{gsap:gsapCdn});
  outputs['design-system/index.html']=htmlPage('Design System','design-system',DESIGN,{gsap:gsapCdn,design:true});
  const unlock=acquireOperationLock(root,'report');
  let changed=0,unchanged=0;
  const manifest={generator:'project-autopilot-docs-cli',version:'3',sources:docs.map(x=>({path:x.path,hash:x.hash})),pages:Object.fromEntries(Object.entries(outputs).map(([k,v])=>[k,sha(v)]))};
  try {
    const stage=ensureSafe(root,relative+'.stage'),backup=ensureSafe(root,relative+'.backup');
    if(fs.existsSync(stage)||fs.existsSync(backup))throw new Error('Interrupted report generation: leave all copies intact. The .backup directory holds the previous report; validate its manifest hashes before restoring it to the output path when output is absent. If output exists, validate it before manually removing .backup. The .stage directory may be incomplete; never restore it without validating every manifest hash. Resolve these directories manually before retrying.');
    if(fs.existsSync(out)){
      const maxOwnedBytes=16*MAX_TOTAL_BYTES;
      const readOwned=file=>readInput(stateInputRoot,path.join(relative,file),{remaining:maxOwnedBytes},{maxBytes:maxOwnedBytes});
      const old=readOwned('manifest.json').toString('utf8');
      const owner=JSON.parse(old);
      if(owner.generator!==manifest.generator||!owner.pages||typeof owner.pages!=='object')throw new Error('Report output is not owned by Autopilot');
      const known=new Set([...Object.keys(owner.pages),'manifest.json']);
      const files=[];
      function collect(directory){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
        const file=path.join(directory,entry.name);ensureSafe(root,path.relative(root,file));
        if(entry.isSymbolicLink())throw new Error('Report output contains a symlink');
        if(entry.isDirectory()){
          const prefix=path.relative(out,file).split(path.sep).join('/')+'/';
          if(!Object.keys(owner.pages).some(name=>name.startsWith(prefix)))throw new Error('Report output contains unknown directories');
          collect(file);
        }else if(entry.isFile())files.push(path.relative(out,file).split(path.sep).join('/'));else throw new Error('Unsupported report output entry');
      }}
      collect(out);
      if(files.length!==known.size||files.some(file=>!known.has(file)||
        (file!=='manifest.json'&&!Object.hasOwn(outputs,file))))throw new Error('Report output contains unknown files');
      for(const [file,hash] of Object.entries(owner.pages))if(sha(readOwned(file))!==hash)throw new Error('Report output contains user-modified files');
      for(const [file,body] of Object.entries(outputs)){
        if(owner.pages[file]===sha(body))unchanged++;else changed++;
      }
      if(changed===0&&old===JSON.stringify(manifest,null,2)+'\n')return {entry:path.join(out,'index.html'),changed,unchanged,sources:docs.length,warning:'Review generated HTML for sensitive data before sharing; reported test results are not independently verified.'};
    }else changed=Object.keys(outputs).length;
    fs.mkdirSync(path.dirname(out),{recursive:true,mode:0o700});
    fs.mkdirSync(stage,{mode:0o700});
    for(const [file,body] of Object.entries(outputs)){
      const dest=ensureSafe(root,path.join(relative+'.stage',file));fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});fs.writeFileSync(dest,body,{mode:0o600});
    }
    fs.writeFileSync(path.join(stage,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
    if(fs.existsSync(out))fs.renameSync(out,backup);
    try {fs.renameSync(stage,out);}catch(error){if(fs.existsSync(backup))fs.renameSync(backup,out);throw error;}
    if(fs.existsSync(backup))fs.rmSync(backup,{recursive:true});
    return {entry:path.join(out,'index.html'),changed,unchanged,sources:docs.length,warning:'Review generated HTML for sensitive data before sharing; reported test results are not independently verified.'};
  }finally{unlock();}
}
