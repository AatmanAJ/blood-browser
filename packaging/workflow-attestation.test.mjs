import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import child from 'node:child_process';
const root = new URL('..', import.meta.url).pathname;
const yml = fs.readFileSync(path.join(root, '.github/workflows/publish.yml'), 'utf8');
const block = yml.match(/- name: Verify every release artifact\n[\s\S]*?\n      - name: Publish/)[0];
const script = block.match(/run: \|\n([\s\S]*?)\n      - name:/)[1].replace(/^ {10}/gm, '');
function run({missing=false, fail=false}={}) { const d=fs.mkdtempSync(path.join(os.tmpdir(),'att-')); fs.mkdirSync(path.join(d,'release')); fs.mkdirSync(path.join(d,'npm')); if(!missing) fs.writeFileSync(path.join(d,'release','a'),'x'); fs.writeFileSync(path.join(d,'npm','b.tgz'),'x'); const bin=path.join(d,'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin,'gh'), `#!/bin/sh\necho "$@" >> "$LOG"\n${fail?'exit 1':'exit 0'}\n`); fs.chmodSync(path.join(bin,'gh'),0o755); const r=child.spawnSync('bash',['-c',script],{cwd:d,env:{...process.env,PATH:`${bin}:${process.env.PATH}`,LOG:path.join(d,'log'),GITHUB_REPOSITORY:'r',GITHUB_SHA:'s'}}); return {r, log:fs.existsSync(path.join(d,'log'))?fs.readFileSync(path.join(d,'log'),'utf8'):''}; }
test('verifies each artifact separately and fails closed',()=>{let x=run();assert.equal(x.r.status,0);assert.match(x.log,/release\/a/);assert.match(x.log,/npm\/b.tgz/);assert.equal(x.log.trim().split('\n').length,2);assert.notEqual(run({fail:true}).r.status,0);assert.notEqual(run({missing:true}).r.status,0);});
