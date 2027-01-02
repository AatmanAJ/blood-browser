"""Exercise detached-tree collection over the page CDP wire.

    python3 tests/cdp/detached-dom.py ./out/blood-browser
"""
import json
from pathlib import Path
import runpy
import socket
import subprocess
import sys

wire = runpy.run_path(str(Path(__file__).with_name("page-wire.py")))
frame, command, read = (wire[name] for name in ("frame", "command", "next_message"))


def retained_timer(browser):
    # The timer closure is the only path to this tree during the churn.
    script = """
        (async () => {
          const callback = new Promise(resolve => {
            const e = document.createElement("article");
            e.id = "later";
            e.className = "box";
            e.innerHTML = "<span data-name='old'>retained</span>";
            e.addEventListener("x", () => e.name = "fired");
            setTimeout(() => { e.dispatchEvent(new Event("x")); resolve(e); }, 0);
          });
          for (let i = 0; i < 200000; i++) {
            const e = document.createElement("div");
            e.className = "b";
            e.textContent = "gone";
            t.appendChild(e);
            e.remove();
          }
          const old = await callback;
          t.appendChild(old);
          return [old.id, old.className, old.firstChild.dataset.name, old.textContent,
                  old.name, old === document.getElementById("later")];
        })()
    """
    result = subprocess.check_output([browser, "eval", "--timeout", "20000", "--html",
                                      '<div id="t"></div>', "--script", script], timeout=40)
    assert json.loads(result) == ["later", "box", "old", "retained", "fired", True], result


def run(sock):
    sock.sendall(frame(2, dict(op="open", url="about:blank", id="A" * 32,
                               context="B" * 32, config={}, cookies=[], storage=[]))
                 + frame(2, dict(op="attach", sid="cc"), 1) + frame(2, dict(op="run")))
    seq = 0

    def call(method, **params):
        nonlocal seq
        seq += 1
        sock.sendall(command(seq, method, **params))
        while True:
            msg = read(sock)
            if msg.get("id") == seq:
                assert "exceptionDetails" not in msg["result"], msg
                return msg["result"]

    def evaluate(expression):
        return call("Runtime.evaluate", expression=expression, returnByValue=True)["result"]["value"]

    assert evaluate("""
        document.body.innerHTML = '<main></main><aside id="inspect">old</aside><p>selected</p>';
        var main = document.querySelector("main");
        var row = '<div data-x="1"><p><b>x</b></p></div>'.repeat(100);
        var kept, child, weak, range, iter, walker, record, style, root, contents;
        var clicks = 0, taskValue, finish, pending, observedValue;
        var wait = new Promise(resolve => finish = resolve);
        (() => {
          function make(id) {
            const e = document.createElement('section');
            e.innerHTML = '<b class="marker" data-v="old">hello</b><i>next</i>';
            e.id = id;
            e.firstChild.expando = id;
            return e;
          }
          kept = make("kept");
          child = kept.firstChild;
          weak = new WeakMap([[child, kept]]);
          kept.addEventListener('click', () => clicks++);
          main.append(kept);
          kept.style.width = "54px";
          if (kept.getBoundingClientRect().width !== 54) return false;
          kept.remove();
          range = document.createRange();
          range.selectNodeContents(make("range").firstChild);
          iter = document.createNodeIterator(make("iter"));
          iter.nextNode();
          walker = document.createTreeWalker(make("walker"));
          const observed = make("observed");
          const observer = new MutationObserver(() => {});
          observer.observe(observed, {childList:true});
          observed.lastChild.remove();
          record = observer.takeRecords()[0];
          observer.disconnect();
          const host = make("shadow");
          root = host.attachShadow({mode:"closed"});
          root.innerHTML = "<span>inside</span>";
          const template = document.createElement("template");
          template.innerHTML = "<em>template</em>";
          contents = template.content;
          style = make("styled").style;
          style.width = "43px";
          const deferred = make("promise");
          wait.then(() => { taskValue = deferred.firstChild.expando; });
          pending = make("listener");
          pending.addEventListener("check", () => {
            for (let j = 0; j < 50000; j++) document.createElement("span");
          });
          pending.addEventListener("check", e => { observedValue = e.target.firstChild.expando; });
          const p = document.querySelector("p");
          getSelection().selectAllChildren(p);
          return true;
        })()
    """)
    search = call("DOM.performSearch", query="#inspect")["searchId"]
    doc = call("DOM.getDocument", depth=1)["root"]["nodeId"]
    old = call("DOM.querySelector", nodeId=doc, selector="#inspect")["nodeId"]
    assert evaluate("document.querySelector('aside').remove(); true")
    # Leave only its protocol ID. The loop exceeds the page budget without
    # reuse, and attributes exclude the plain markup folding fast path.
    for batch in range(800):
        if batch in (0, 400):
            call("Runtime.collectGarbage")
        assert evaluate("for(let k=0;k<20;k++)main.innerHTML=row;main.childElementCount") == 100
    assert evaluate("for(let k=0;k<300000;k++)document.createElement('div'); true")
    call("Runtime.collectGarbage")
    assert call("DOM.getOuterHTML", backendNodeId=old)["outerHTML"] == '<aside id="inspect">old</aside>'
    assert call("DOM.getSearchResults", searchId=search, fromIndex=0, toIndex=1)["nodeIds"] == [old]
    assert evaluate("finish();pending.dispatchEvent(new Event('check'));true")
    checks = evaluate("""
        (() => {
          kept.click();
          main.replaceChildren(kept);
          kept.style.width = "71px";
          const answer = [
            taskValue === "promise", observedValue === "listener",
            kept.id === "kept", kept.firstChild === child,
            child.className === "marker", child.dataset.v === "old",
            child.textContent === "hello", weak.get(child) === kept, clicks === 1,
            document.getElementById("kept") === kept,
            range.startContainer.expando === "range", iter.nextNode().expando === "iter",
            walker.nextNode().expando === "walker",
            record.previousSibling.expando === "observed", record.removedNodes[0].textContent === "next",
            root.host.id === "shadow", root.firstChild.textContent === "inside",
            contents.firstChild.textContent === "template", style.width === "43px",
            getSelection().toString() === "selected",
            getComputedStyle(kept).width === "71px", kept.getBoundingClientRect().width === 71
          ];
          return answer;
        })()
    """)
    assert all(checks), checks


if __name__ == "__main__":
    retained_timer(sys.argv[1])
    front, page = socket.socketpair()
    with front, page:
        front.settimeout(40)
        proc = subprocess.Popen([sys.argv[1], "__cdp-pool-page"], stdin=page)
        page.close()
        try:
            run(front)
        finally:
            front.close()
            proc.kill()
            proc.wait()
    print("detached DOM: 800 CDP batches, uninserted elements and retained roots passed")
