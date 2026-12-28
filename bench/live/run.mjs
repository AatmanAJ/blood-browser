#!/usr/bin/env node
// Resumable, conservative public-site navigation comparison.
// Generates a Tranco-derived corpus when --domains is omitted. Results are JSONL.
import fs from 'node:fs'; import path from 'node:path'; import {spawnSync} from 'node:child_process';
const args=Object.fromEntries(process.argv.slice(2).map(x=>{let [k,v='true']=x.split('=');return[k.replace(/^--/,'').replaceAll('-','_'),v]}));
const out=args.out||'out/live-sites.jsonl', limit=+args.limit||1200, timeout=+args.timeout||20, blood=args.blood||process.env.BB_BIN||path.join(process.env.HOME,'.local/bin/blood-browser'), chrome=args.chrome||'google-chrome';
fs.mkdirSync(path.dirname(out),{recursive:true});
const done=new Set(fs.existsSync(out)?fs.readFileSync(out,'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x).domain):[]);
function shell(cmd,a,ms){let t=Date.now(),r=spawnSync(cmd,a,{encoding:'utf8',timeout:ms,maxBuffer:2e6});return {ms:Date.now()-t,status:r.status,signal:r.signal,stdout:r.stdout||'',stderr:r.stderr||'',error:r.error?.message};}
let domains=[];
if(args.domains) domains=fs.readFileSync(args.domains,'utf8').split(/\s+/).filter(x=>/^[a-z0-9.-]+$/i.test(x));
else { let u='https://tranco-list.eu/top-1m.csv.zip'; let z='/tmp/tranco.zip'; let r=shell('curl',['-LfsS','--max-time','60','-o',z,u],70000); if(r.status!==0) throw Error('Tranco download failed: '+r.stderr+r.error); let l=shell('unzip',['-p',z],30000).stdout; domains=l.split('\n').slice(0,limit*2).map(x=>x.split(',')[1]).map(x=>x.trim()).filter(Boolean); }
domains=[...new Set(domains)].filter(d=>!done.has(d)).slice(0,limit);
for(const domain of domains){let url='https://'+domain+'/', rows=[]; for(const [name,cmd,argv] of [['blood',blood,['html','--wait-until','load','--timeout',String(timeout*1000),url]],['chrome',chrome,['--headless=new','--no-first-run','--disable-background-networking','--disable-default-apps','--mute-audio','--dump-dom','--virtual-time-budget='+timeout*1000,url]]]){let r=shell(cmd,argv,(timeout+8)*1000), html=r.stdout, meaningful=r.status===0&&html.replace(/<[^>]*>/g,'').trim().length>=20; rows.push({name,ms:r.ms,ok:r.status===0&&!r.signal,meaningful,bytes:Buffer.byteLength(html),error:(r.error||r.stderr).slice(0,300)});}
 let row={time:new Date().toISOString(),domain,url,results:rows}; fs.appendFileSync(out,JSON.stringify(row)+'\n'); console.log(domain,...rows.map(x=>`${x.name}:${x.ok?'ok':'fail'}:${x.ms}ms:${x.bytes}`)); }
