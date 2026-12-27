import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';

const exe = process.argv[2];
if (!exe) throw new Error('usage: node verify-focus171-223.mjs /path/to/blood-browser');
const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p=s.address().port; s.close(() => resolve(p)); }); });
const child = spawn(exe, ['serve', '--cdp', '--port', String(port)], {stdio:['ignore','ignore','pipe']});
let stderr=''; child.stderr.on('data', b=>stderr+=b);
await new Promise((resolve,reject) => { const t=setTimeout(()=>reject(new Error('startup timeout: '+stderr)), 10000); child.stderr.on('data',()=>{if(/listening on/.test(stderr)){clearTimeout(t);resolve();}}); child.on('exit',c=>{clearTimeout(t);reject(new Error(`server exit ${c}: ${stderr}`));}); });
const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const p = await b.newPage();
const eq = (got,want,label) => { if (JSON.stringify(got)!==JSON.stringify(want)) throw new Error(`${label}: ${JSON.stringify(got)} !== ${JSON.stringify(want)}`); console.log(`PASS ${label}: ${JSON.stringify(got)}`); };
try {
  for (const [id,html,want] of [
    ['plain','<button id=plain>plain</button>',[true,false]],
    ['checkbox','<input id=checkbox type=checkbox>',[true,false]],
    ['refocus','<button id=refocus onclick="this.blur();this.focus()">refocus</button>',[true,false]],
    ['text','<input id=text type=text>',[true,true]],
  ]) { await p.setContent(html); await p.click('#'+id); eq(await p.evaluate(id=>{const e=document.getElementById(id);return [e.matches(':focus'),e.matches(':focus-visible')]},id),want,`#171 ${id}`); }
  await p.setContent('<button id=x>plain</button><button id=y>next</button>'); await p.click('#x'); await p.evaluate(()=>x.onkeydown=()=>y.focus()); await p.keyboard.press('A'); eq(await p.evaluate(()=>[document.activeElement===y,y.matches(':focus-visible')]),[true,true],'#171 keyboard handoff');
  await p.setContent('<input id=i value=12 onfocus="this.select()">'); await p.click('#i'); eq(await p.evaluate(()=>[i.selectionStart,i.selectionEnd]),[0,2],'#223 first click keeps focus-handler selection'); await p.locator('#i').pressSequentially('7'); eq(await p.evaluate(()=>i.value),'7','#223 selected text is replaced');
  await p.setContent('<input id=i value=abcdef onfocus="this.select()">'); await p.click('#i'); eq(await p.evaluate(()=>[i.selectionStart,i.selectionEnd]),[0,6],'#223 initial selection'); await p.click('#i',{position:{x:45,y:10}}); const after=await p.evaluate(()=>[i.selectionStart,i.selectionEnd]); if (!(after[0]===after[1] && after[0]>0)) throw new Error('#223 second click did not place caret: '+JSON.stringify(after)); console.log('PASS #223 subsequent click moves caret: '+JSON.stringify(after));
} finally { await p.close(); await b.close(); child.kill('SIGKILL'); }
