import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {sha,ensureSafe} from './project.js';

export function browserCommand(entry,platform=process.platform){
  if(platform==='darwin')return ['open',[entry]];
  if(platform==='win32')return ['rundll32.exe',['url.dll,FileProtocolHandler',pathToFileURL(entry).href]];
  if(platform==='linux')return ['xdg-open',[entry]];
  throw new Error('Browser opening is unsupported on this platform');
}

export async function openReport(root,entry,{platform=process.platform,env=process.env,spawnProcess=spawn}={}){
  const relative=path.relative(root,entry);
  if(path.basename(entry)!=='index.html'||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Invalid report entry point');
  ensureSafe(root,relative);
  const manifest=JSON.parse(fs.readFileSync(ensureSafe(root,path.join(path.dirname(relative),'manifest.json')),'utf8'));
  if(manifest.generator!=='project-autopilot-docs-cli'||manifest.pages?.['index.html']!==sha(fs.readFileSync(entry)))throw new Error('Report entry ownership mismatch');
  if(platform==='linux'&&!env.DISPLAY&&!env.WAYLAND_DISPLAY)throw new Error('No graphical display available');
  const [command,args]=browserCommand(entry,platform);
  await new Promise((resolve,reject)=>{
    const child=spawnProcess(command,args,{shell:false,stdio:'ignore',env});
    const timer=setTimeout(()=>{child.kill();reject(new Error('Browser launcher timed out'));},10000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',(code,signal)=>{clearTimeout(timer);code===0?resolve():reject(new Error(`Browser launcher exited with ${signal||code}`));});
  });
  return 'Launcher accepted the report; visual display was not verified';
}
