#!/usr/bin/env node
/** Resumable, concurrent matched load-event public-site comparison. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const wordChars=/[\p{L}\p{N}]/u;
const args=Object.fromEntries(process.argv.slice(2).map(s=>{const [k,v='true']=s.split('=');return[k.slice(2).replaceAll('-','_'),v]}));
const out=args.out||'out/live-1200-v2.jsonl', limit=+(args.limit||1200), jobs=+(args.jobs||8), timeout=+(args.timeout||12);
const blood=args.blood||`${process.env.HOME}/.local/bin/blood-browser`, chrome=args.chrome||'google-chrome';
fs.mkdirSync(path.dirname(out),{recursive:true});
const seen=new Set(fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x).domain) : []);
async function cmd(file,argv,ms,home){const start=Date.now();try{const {stdout,stderr}=await exec(file,argv,{timeout:ms,maxBuffer:64<<20,env:{...process.env,HOME:home}});return{ms:Date.now()-start,code:0,out:stdout,err:stderr.slice(0,240)};}catch(e){return{ms:Date.now()-start,code:e.code??null,out:e.stdout||'',err:(e.message||e.stderr||'').slice(0,240)};}}
function body(html){return html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&\w+;/g,' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function words(s){return new Set(s.split(' ').filter(x=>x.length>2 || (x.length>0 && wordChars.test(x))).slice(0,5000));}
function ready(result){return result.code===0&&!/\"notes\"\s*:\s*\[[^\]]*(?:page did not settle|timed out|no time left)/i.test(result.out);}
async function executable(file){const r=await cmd(file,['--version'],10000,process.env.HOME);if(r.code===null)throw Error(`cannot launch ${file}: ${r.err}`);}
function overlap(a,b){const A=words(a),B=words(b);let n=0;for(const x of A)if(B.has(x))n++;return A.size&&B.size?n/Math.min(A.size,B.size):0;}
async function one(engine,url){const home=fs.mkdtempSync(path.join(os.tmpdir(),'blood-live-'));try{const r=engine==='blood'?await cmd(blood,['html','--json','--wait-until','load','--timeout',String(timeout*1000),url],timeout*1000+7000,home):await cmd(chrome,['--headless=new','--no-first-run','--disable-background-networking','--disable-default-apps','--dump-dom',url],timeout*1000+7000,home);const payload=engine==='blood'&&r.code===0?JSON.parse(r.out):null, html=payload?.content||r.out, t=body(html),l=html.toLowerCase();return{engine,ms:r.ms,ok:ready(r),tokens:words(t).size,bytes:Buffer.byteLength(html),scripts:(html.match(/<script\b/gi)||[]).length,react:/__next|_next\/static|react(?:\.production|min\.js)|data-reactroot/i.test(l),next:/__next|_next\/static/i.test(l),challenge:/captcha|just a moment|access denied|verify you are human|unusual traffic/i.test(t),error:r.err,text:t};}finally{fs.rmSync(home,{recursive:true,force:true,maxRetries:5});}}
let domains=[];
if(args.domains) domains=fs.readFileSync(args.domains,'utf8').split(/\s+/).map(x=>x.trim()).filter(x=>/^[a-z0-9.-]+$/i.test(x));
else {const dir=fs.mkdtempSync('/tmp/tranco-live-'),zip=path.join(dir,'top.zip');try{let r=await cmd('curl',['-LfsS','--max-time','90','-o',zip,'https://tranco-list.eu/top-1m.csv.zip'],100000,dir);if(r.code!==0)throw Error('Tranco: '+r.err);let u=await cmd('unzip',['-p',zip],60000,dir);if(u.code!==0)throw Error('unzip: '+u.err);domains=u.out.split('\n').map(x=>(x.split(',')[1]||'').trim()).filter(Boolean);}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});}}
await executable(blood);
await executable(chrome);
const queue=[...new Set(domains.slice(0,limit))].filter(x=>!seen.has(x));
async function worker(){while(queue.length){const domain=queue.shift(),url=`https://${domain}/`,order=domain.charCodeAt(0)&1?['blood','chrome']:['chrome','blood'];const [a,b]=await Promise.all(order.map(x=>one(x,url))),r=Object.fromEntries([[a.engine,a],[b.engine,b]]),ov=overlap(a.text,b.text),ratio=Math.min(a.tokens,b.tokens)/Math.max(1,a.tokens,b.tokens),valid=r.blood.ok&&r.chrome.ok&&!a.challenge&&!b.challenge&&a.tokens>=8&&b.tokens>=8&&ov>=.35,strict=valid&&ov>=.7&&ratio>=.7;for(const x of [a,b])delete x.text;fs.appendFileSync(out,JSON.stringify({time:new Date().toISOString(),domain,valid,strict,overlap:+ov.toFixed(3),token_ratio:+ratio.toFixed(3),react:a.react||b.react,next:a.next||b.next,results:order.map(x=>r[x])})+'\n');console.log(domain,strict?'strict':valid?'valid':'invalid',`${r.blood.ms}/${r.chrome.ms}`);}}
await Promise.all(Array.from({length:jobs},worker));
