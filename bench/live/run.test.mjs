import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const dir=await mkdtemp(path.join(os.tmpdir(),'blood-live-test-'));
const script=path.resolve('bench/live/run.mjs');
async function fake(name, source) { const p=path.join(dir,name); await writeFile(p,`#!/bin/sh\n${source}\n`); spawnSync('chmod',['+x',p]); return p; }
async function run(blood,chrome,extra=[]) { return spawnSync('node',[script,'--domains='+path.join(dir,'domains.txt'),'--out='+path.join(dir,'out.jsonl'),'--jobs=1','--timeout=1','--blood='+blood,'--chrome='+chrome,...extra],{encoding:'utf8'}); }
await writeFile(path.join(dir,'domains.txt'),'example.test\n');
const chrome=await fake('chrome',`[ "$1" = --version ] && exit 0; printf '<p>café 東京 привет</p>'`);
const timeoutBlood=await fake('timeout-blood',`[ "$1" = --version ] && exit 0; printf '{"content":"<p>café 東京 привет</p>","notes":["gave up waiting for the page to load"]}'`);
let r=await run(timeoutBlood,chrome); assert.equal(r.status,0,r.stderr); let row=JSON.parse((await readFile(path.join(dir,'out.jsonl'),'utf8')).trim()); assert.equal(row.results.find(x=>x.engine==='blood').ok,false); assert.equal(row.strict,false);
await rm(path.join(dir,'out.jsonl'));
const unicodeBlood=await fake('unicode-blood',`[ "$1" = --version ] && exit 0; printf '{"content":"<p>café 東京 привет</p>","notes":[]}'`);
r=await run(unicodeBlood,chrome); assert.equal(r.status,0,r.stderr); row=JSON.parse((await readFile(path.join(dir,'out.jsonl'),'utf8')).trim()); assert.ok(row.results.find(x=>x.engine==='blood').tokens>=2);
const cappedBlood=await fake('capped-blood',`[ "$1" = --version ] && exit 0; printf '{"content":"<p>'$(yes word | head -5001 | tr '\n' ' ')'</p>","notes":[]}'`);
r=await run(cappedBlood,chrome); assert.equal(r.status,0,r.stderr); row=JSON.parse((await readFile(path.join(dir,'out.jsonl'),'utf8')).trim()); assert.equal(row.results.find(x=>x.engine==='blood').tokens,3);
await rm(path.join(dir,'out.jsonl'));
const missing=path.join(dir,'missing'); r=await run(missing,chrome); assert.notEqual(r.status,0); assert.match(r.stderr,/cannot launch/);
const unzip=await fake('unzip',`exit 1`); const curl=await fake('curl',`exit 0`); const env={...process.env,PATH:`${dir}:${process.env.PATH}`}; r=spawnSync('node',[script,'--limit=1','--out='+path.join(dir,'zip.jsonl'),'--blood='+unicodeBlood,'--chrome='+chrome],{encoding:'utf8',env}); assert.notEqual(r.status,0); assert.match(r.stderr,/unzip:/);
await writeFile(path.join(dir,'out.jsonl'), JSON.stringify({schema:'live-v2',domain:'old.test'})+'\n'); r=await run(unicodeBlood,chrome); assert.notEqual(r.status,0); assert.match(r.stderr,/older schema/);
await rm(dir,{recursive:true,force:true}); console.log('live runner tests passed');
