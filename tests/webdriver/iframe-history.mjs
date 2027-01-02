// node tests/webdriver/iframe-history.mjs out/blood-browser (Node 22+)
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

const inline = (origin, html) => origin + '/inline?' + new URLSearchParams({
  doc: '<!doctype html>\n<meta charset=utf-8>\n' + html, mime: 'text/html', charset: 'UTF-8'
});
let pending;
const server = createServer(async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  if (req.url === '/pending') { pending(); return; }
  if (req.url.startsWith('/slow?')) await delay(250);
  res.setHeader('content-type', 'text/html');
  res.end(new URL(req.url, near).searchParams.get('doc') ?? req.url);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const near = 'http://127.0.0.1:' + server.address().port;
const far = 'http://localhost:' + server.address().port;
const child = spawn(process.argv[2], ['--port=0'], {stdio: ['ignore', 'ignore', 'pipe']});
const guard = setTimeout(() => { child.kill(); process.exit(1); }, 60000);
let endpoint, session = '', socket, seq = 0;
async function classic(path, body = {}) {
  const reply = await fetch(endpoint + session + '/' + path, {
    method: 'POST', headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(4000),
    body: JSON.stringify(body)
  });
  const {value} = await reply.json();
  if (!reply.ok) throw Error(path + ': ' + JSON.stringify(value));
  return value;
}

const loads = new Map();
const aborted = new Map();
function send(method, params) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(method + ' timed out')), 4000);
    socket.onmessage = ({data}) => {
      const reply = JSON.parse(data);
      if (reply.method === 'browsingContext.load') loads.set(reply.params.context, reply.params.url);
      if (reply.method === 'browsingContext.navigationAborted') aborted.set(reply.params.context, reply.params.url);
      if (reply.id !== id) return;
      clearTimeout(timer);
      if (reply.error) reject(Error(reply.error));
      else resolve(reply.result);
    };
    socket.send(JSON.stringify({id, method, params}));
  });
}

async function run(context, protocol, origin, scenario) {
  const bidi = protocol === 'BiDi';
  const content = scenario === 'nested' ? '<iframe src="/leaf"></iframe>' : '';
  const page = n => inline(origin, '<p>frame ' + n + '</p>' + content +
    (scenario === (n === 1 ? 'slow-back' : 'slow-forward') ?
      `<script>document.write('<img src="/slow?' + Math.random() + '">')</script>` : ''));
  const first = scenario === 'srcdoc' ? 'about:srcdoc' : page(1);
  const next = scenario === 'pending' ? origin + '/pending' : scenario === 'fragment' ? first + '#foo' : page(2);
  const sibling = scenario === 'two' ? origin + '/other' : 'about:blank';
  const attr = scenario === 'srcdoc' ? 'srcdoc="<p>inline</p>"' : 'src="' + first + '"';
  const url = inline(near, '<iframe id=a ' + attr + '></iframe>' +
    (scenario === 'two' ? '<iframe id=b src="' + sibling + '"></iframe>' :
      scenario === 'blank' ? '<iframe id=b></iframe>' : ''));
  const navigate = url => bidi ? send('browsingContext.navigate', {context, url, wait: 'complete'}) : classic('url', {url});
  const script = script => classic('execute/sync', {script, args: []});
  const execute = async expression => {
    if (!bidi) return script(expression);
    const answer = await send('script.evaluate', {target: {context}, expression, awaitPromise: false});
    assert.equal(answer.type, 'success');
  };
  const tree = async () => (await send('browsingContext.getTree', {root: context})).contexts[0];
  const wait = async (stage, top, ...urls) => {
    const expected = JSON.stringify(urls.sort());
    const end = Date.now() + 2000;
    do {
      const actual = await tree();
      const frames = actual.children.map(f => f.url).sort();
      if (actual.url === top && JSON.stringify(frames) === expected &&
          (scenario !== 'pending' || loads.get(frame) === first)) return;
      if (Date.now() > end) throw Error(stage + ' timeout waiting for frame ' + (scenario === 'pending' ? 'load' : 'URLs'));
      await delay(20);
    } while (true);
  };
  const travel = delta => send('browsingContext.traverseHistory', {context, delta});
  await navigate(url);
  const element = !bidi && await classic('element', {using: 'css selector', value: '#a'});
  const frame = (await tree()).children.find(f => f.url === first).context;
  // The old URL remains in getTree until the response commits. In the
  // pending case only an actual load event proves that Back took effect.
  const started = scenario === 'pending' && new Promise(resolve => { pending = resolve; });
  if (bidi) await execute('document.querySelector("iframe").src=' + JSON.stringify(next));
  else await classic('execute/sync', {script: 'arguments[0].src=arguments[1]', args: [element, next]});
  if (scenario === 'srcdoc') await execute('a.removeAttribute("srcdoc")');
  const extra = ['blank', 'two'].includes(scenario) ? [sibling] : [];
  if (scenario === 'pending') await started;
  else await wait('navigate', url, next, ...extra);
  if (scenario === 'insert') {
    await execute('var i=document.createElement("iframe"); i.src="' + origin + '/new"; document.body.prepend(i)');
    extra.push(origin + '/new');
  } else if (extra.length) {
    extra[0] = origin + '/new';
    await execute('b.src="' + extra[0] + '"');
  }
  if (extra.length) await wait('sibling', url, next, ...extra);
  if (scenario === 'mixed') await navigate(url + '#top');
  if (scenario === 'bounds') {
    await travel(0);
    await assert.rejects(travel(1), /no such history entry/);
    await assert.rejects(travel(-100), /no such history entry/);
    await wait('bounds', url, next);
  }
  for (const direction of scenario === 'pending' ? [-1] : [-1, 1]) {
    const back = direction < 0;
    const stage = back ? 'back' : 'forward';
    if (!bidi && scenario === 'selected') await classic('frame', {id: 0});
    loads.delete(frame);
    const start = performance.now();
    if (bidi) await travel(direction * (['two', 'mixed'].includes(scenario) ? 2 : 1));
    else await classic(stage);
    const elapsed = performance.now() - start;
    const top = scenario === 'mixed' && !back ? url + '#top' : url;
    const wanted = back ? first : next;
    await wait(stage, top, wanted, ...(back && scenario === 'two' ? [sibling] : extra));
    assert.equal((await tree()).children.find(f => f.url === wanted).context, frame);
    if (scenario === 'pending') assert.equal(aborted.get(frame), next);
    if (!bidi) {
      if (scenario === 'slow-' + stage) assert.ok(elapsed >= 240, stage + ' returned in ' + Math.round(elapsed) + ' ms');
      assert.equal(await script('return document.URL'), top);
      await classic('frame', {id: element});
      assert.deepEqual(await script('return [document.URL,document.readyState]'), [wanted, 'complete']);
      await classic('frame', {id: null});
    }
  }
}

try {
  for await (const chunk of child.stderr) {
    const match = /WebDriver listening on .*:(\d+)/.exec(chunk);
    if (match) { endpoint = 'http://127.0.0.1:' + match[1]; break; }
  }
  const info = await classic('session', {capabilities: {alwaysMatch: {webSocketUrl: true}}});
  session = '/session/' + info.sessionId;
  socket = new WebSocket(info.capabilities.webSocketUrl);
  await once(socket, 'open');
  await send('session.subscribe', {events: ['browsingContext.load', 'browsingContext.navigationAborted']});
  for (const protocol of ['Classic', 'BiDi']) {
    for (const origin of [near, far]) {
      const cases = ['simple', 'nested', 'fragment', 'blank', 'insert', 'pending',
        ...(protocol === 'Classic' ? ['selected', 'slow-back', 'slow-forward'] : ['two', 'mixed', 'bounds'])];
      if (origin === near) cases.push('srcdoc');
      for (const scenario of cases) {
        const name = [protocol, origin === near ? 'same' : 'cross', scenario].join(' ');
        const context = protocol === 'BiDi' ? (await send('browsingContext.create', {type: 'tab'})).context :
          (await send('browsingContext.getTree', {})).contexts[0].context;
        try { await run(context, protocol, origin, scenario); console.log('PASS', name); }
        catch (e) { console.error('FAIL', name, e.message); process.exitCode = 1; }
        finally { if (protocol === 'BiDi') await send('browsingContext.close', {context}); }
      }
    }
  }
} finally {
  socket?.close();
  child.kill();
  server.closeAllConnections();
  server.close();
  clearTimeout(guard);
}
