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

    # A owns the checkpoint. B's search is in the saved View, but B
    # will no longer be in the session table when A restores it.
    assert evaluate("""
        document.body.innerHTML='<aside id="orphan"></aside>';
        var orphanRef=new WeakRef(document.body.firstChild);
        true
    """)
    sock.sendall(frame(2, dict(op="attach", sid="searcher"), 2))
    seq += 1
    sock.sendall(frame(1, dict(id=seq, method="DOM.performSearch", params=dict(query="#orphan")), 2))
    reply = read(sock, expected_session=2)
    assert reply["id"] == seq and reply["result"]["resultCount"] == 1, reply
    call("Blood.checkpoint")
    sock.sendall(frame(2, dict(op="detach"), 2))
    call("Blood.restore")
    assert evaluate("document.body.replaceChildren(); document.body.offsetWidth; true")
    call("Runtime.collectGarbage")
    assert evaluate("!orphanRef.deref()"), "restored a detached session's search"

    # Object-only HTML reads expose text, not a permanent node number.
    assert evaluate("var readRefs=[]; true")
    for _ in range(8):
        obj = call("Runtime.evaluate", expression="""
            (() => {
                const n=document.createElement('article');
                readRefs.push(new WeakRef(n));
                return n;
            })()
        """)["result"]["objectId"]
        assert call("DOM.getOuterHTML", objectId=obj)["outerHTML"] == "<article></article>"
        call("Runtime.releaseObject", objectId=obj)
    call("Runtime.collectGarbage")
    assert evaluate("readRefs.every(r=>!r.deref())")

    # A detached result must survive replacement until fetched. Only
    # the fetched slice is published; its sibling is free after discard.
    assert evaluate("""
        document.body.innerHTML='<aside>first</aside><aside>second</aside>';
        var resultRefs=Array.from(document.querySelectorAll('aside'), n=>new WeakRef(n));
        true
    """)
    search = call("DOM.performSearch", query="aside")["searchId"]
    assert evaluate("document.body.replaceChildren(); document.body.offsetWidth; true")
    call("Runtime.collectGarbage")
    assert evaluate("resultRefs.every(r=>!!r.deref())")
    published, = call("DOM.getSearchResults", searchId=search, fromIndex=0, toIndex=1)["nodeIds"]
    call("DOM.discardSearchResults", searchId=search)
    call("Runtime.collectGarbage")
    assert evaluate("!!resultRefs[0].deref() && !resultRefs[1].deref()")
    assert evaluate("for(let i=0;i<100;i++)document.createElement('i'); true")
    assert call("DOM.getOuterHTML", nodeId=published)["outerHTML"] == "<aside>first</aside>"

    # Discard and session teardown both release entirely unfetched searches.
    for detach in (False, True):
        assert evaluate("""
            document.body.innerHTML='<section id="temporary"></section>';
            var tempRef=new WeakRef(document.body.firstChild);
            true
        """)
        snapshot = call("DOM.performSearch", query="#temporary")
        assert snapshot["resultCount"] == 1
        assert evaluate("document.body.replaceChildren(); document.body.offsetWidth; true")
        if detach:
            sock.sendall(frame(2, dict(op="detach"), 1) + frame(2, dict(op="attach", sid="new"), 1))
        else:
            call("DOM.discardSearchResults", searchId=snapshot["searchId"])
        call("Runtime.collectGarbage")
        assert evaluate("!tempRef.deref()")

    # A cached array is an edge from the owner, not a permanent JS root.
    assert evaluate("""
        var ariaOwner=document.createElement('div'), ariaRefs;
        ariaOwner.ariaLabelledByElements=[ariaOwner];
        ariaRefs=[new WeakRef(ariaOwner),new WeakRef(ariaOwner.ariaLabelledByElements)];
        document.body.innerHTML='<section aria-labelledby=""></section>';
        ariaRefs.push(new WeakRef(document.body.firstChild),
                      new WeakRef(document.body.firstChild.ariaLabelledByElements));
        document.body.replaceChildren();
        document.body.offsetWidth;
        true
    """)
    call("Runtime.collectGarbage")
    assert evaluate("ariaOwner.ariaLabelledByElements===ariaRefs[1].deref() && !ariaRefs[2].deref() && !ariaRefs[3].deref()")
    assert evaluate("ariaOwner=null; true")
    call("Runtime.collectGarbage")
    assert evaluate("ariaRefs.every(r=>!r.deref())")

    # Detached assignment tables must not keep either endpoint alive.
    assert evaluate("""
        var slotRefs = [], heldSlot, heldNode;
        (() => {
            for (const mode of ['empty', 'clear', 'assigned', 'forward', 'reverse']) {
                const slot = document.createElement('slot'), node = document.createTextNode(mode);
                if (mode !== 'empty') slot.assign(node);
                if (mode === 'empty' || mode === 'clear') slot.assign();
                if (mode === 'forward') heldSlot = slot;
                if (mode === 'reverse') heldNode = node;
                slotRefs.push([new WeakRef(slot), new WeakRef(node)]);
            }
        })(); true
    """)
    for _ in range(2):
        call("Runtime.collectGarbage")
    alive = evaluate("slotRefs.map(pair => pair.map(ref => !!ref.deref()))")
    assert alive == [[False, False]] * 3 + [[True, True]] * 2, alive
    assert evaluate("heldSlot = heldNode = null; true")
    for _ in range(2):
        call("Runtime.collectGarbage")
    assert evaluate("slotRefs.every(pair => pair.every(ref => !ref.deref()))")

    # Detached descendants keep their owner document, not vice versa.
    # A CSSOM rule can still lead to a removed sheet.
    assert evaluate("""
        var weakDocs, weakStyles, keptChild, keptRule, styleLoads = 0;
        (() => {
            const docs = [new Document(), document.implementation.createHTMLDocument('gone'),
                new DOMParser().parseFromString('<p>gone</p>', 'text/html')];
            const doc = document.implementation.createHTMLDocument('saved');
            doc.saved = 42;
            const parent = doc.createElement('div');
            keptChild = parent.appendChild(doc.createElement('i'));
            weakDocs = [...docs, doc].map(x => new WeakRef(x));
            weakStyles = [false, true].map(keep => {
                const style = document.createElement('style');
                style.onload = () => styleLoads++;
                style.textContent = 'body { color: red }';
                document.head.append(style);
                if (keep) keptRule = style.sheet.cssRules[0];
                style.remove();
                return new WeakRef(style);
            });
        })();
        document.body.offsetWidth;
        true
    """)
    # Pending load events legitimately keep both owners until dispatch.
    for _ in range(100):
        if evaluate("styleLoads") == 2:
            break
    else:
        raise AssertionError("style loads did not finish")
    for _ in range(2):
        call("Runtime.collectGarbage")
    alive = evaluate("weakDocs.concat(weakStyles).map(ref => !!ref.deref())")
    assert alive == [False, False, False, True, False, True], alive
    assert evaluate("""
        for (let i=0; i<200; i++) document.createElement('span');
        keptChild.ownerDocument.saved === 42 && keptChild.ownerDocument.title === 'saved' &&
            keptRule.parentStyleSheet.cssRules[0] === keptRule
    """)
    assert evaluate("keptChild = keptRule = null; true")
    for _ in range(2):
        call("Runtime.collectGarbage")
    assert evaluate("weakDocs.concat(weakStyles).every(ref => !ref.deref())")

    # Query only the button. Neither its parent nor its text is returned
    # as a node, but both IDs escape. Split all three into separate trees
    # so the published button cannot keep either relative alive.
    assert evaluate("document.body.innerHTML='<main><button>Original</button></main>';true")
    root_id = call("Accessibility.getRootAXNode")["node"]["backendDOMNodeId"]
    button, = call("Accessibility.queryAXTree", nodeId=root_id, role="button")["nodes"]
    parent = button["parentId"]
    child, = button["childIds"]
    assert evaluate("""
        document.querySelector('button').replaceChildren();
        document.querySelector('button').remove();
        document.body.replaceChildren();
        document.body.offsetWidth;
        true
    """)
    call("Runtime.collectGarbage")
    call("Runtime.collectGarbage")
    assert evaluate("document.body.innerHTML='<section>Replacement</section>'.repeat(100);true")
    for ref, expected in [(parent, "<main></main>"), (child, "Original")]:
        assert not call("Accessibility.getChildAXNodes", id=ref)["nodes"]
        actual = call("DOM.getOuterHTML", backendNodeId=int(ref))["outerHTML"]
        assert actual == expected, (ref, actual)

    # A hidden container with a visible child takes the ignored-node
    # fallback. Use an objectId so no DOM traversal publishes its relatives.
    assert evaluate("""
        document.body.innerHTML = '<main><div style="visibility:hidden"><button style="visibility:visible">Old</button></div></main>';
        true
    """)
    remote = call("Runtime.evaluate", expression="document.querySelector('div')")["result"]["objectId"]
    item, = call("Accessibility.getPartialAXTree", objectId=remote, fetchRelatives=False)["nodes"]
    assert item["ignored"]
    child, = item["childIds"]
    call("Runtime.releaseObject", objectId=remote)
    assert evaluate("""
        document.querySelector('button').remove();
        document.querySelector('div').remove();
        document.body.replaceChildren();
        document.body.offsetWidth;
        true
    """)
    for _ in range(2):
        call("Runtime.collectGarbage")
    assert evaluate("document.body.innerHTML='<section>Replacement</section>'.repeat(100);true")
    for ref, expected in [(item["parentId"], "<main></main>"), (child, '<button style="visibility:visible">Old</button>')]:
        actual = call("DOM.getOuterHTML", backendNodeId=int(ref))["outerHTML"]
        assert actual == expected, (ref, actual)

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
    # Deep serialization can continue past DOM.getDocument's depth cap.
    # Detach the leaf from its published ancestors and drop its remote object.
    remote = call("Runtime.evaluate", expression="""
        (() => {
          const branch = document.createElement("section");
          let end = branch;
          for (let i = 0; i < 132; i++) end = end.appendChild(document.createElement("div"));
          end.id = "deep-leaf";
          document.body.append(branch);
          return branch;
        })()
    """, serializationOptions={"serialization": "deep",
                               "additionalParameters": {"maxNodeDepth": 132}})["result"]
    leaf = remote["deepSerializedValue"]["value"]
    for _ in range(132):
        leaf = leaf["children"][0]["value"]
    deep_id = leaf["backendNodeId"]
    if "objectId" in remote:
        call("Runtime.releaseObject", objectId=remote["objectId"])
    assert evaluate("document.getElementById('deep-leaf').remove();true")

    # The relationship names an element omitted from the AX tree itself.
    assert evaluate("""
        document.body.insertAdjacentHTML("beforeend",
          '<button aria-controls="excluded">Open</button><div aria-hidden="true" id="excluded">hidden</div>');
        true
    """)
    ax = call("Accessibility.getFullAXTree")["nodes"]
    related = [rel for item in ax for prop in item.get("properties", [])
               if prop["name"] == "controls" for rel in prop["value"]["relatedNodes"]
               if rel.get("idref") == "excluded"]
    assert len(related) == 1, related
    hidden_id = related[0]["backendDOMNodeId"]
    assert all(item.get("backendDOMNodeId") != hidden_id for item in ax)
    assert evaluate("document.getElementById('excluded').remove();document.body.offsetWidth;true")
    assert evaluate("""
        (() => {
          const f = document.body.appendChild(document.createElement('iframe'));
          const active = !!f.contentWindow;
          f.remove();
          return active;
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
    assert call("DOM.getOuterHTML", backendNodeId=deep_id)["outerHTML"] == '<div id="deep-leaf"></div>'
    assert call("DOM.getOuterHTML", backendNodeId=hidden_id)["outerHTML"] == (
        '<div aria-hidden="true" id="excluded">hidden</div>')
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
