#!/usr/bin/env python3
"""Offline PTY smoke test for daily update notices; standard library only."""
import os, pty, sys, tempfile, pathlib, select, hashlib
if len(sys.argv) != 2: raise SystemExit('usage: test-update-notice.py BINARY')
bin = pathlib.Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as td:
 root=pathlib.Path(td); fake=root/'fake'; fake.mkdir()
 # The fake lookup emits JSON. Installer download writes a private script that
 # installs a tiny replacement returning the exact real CLI version format.
 (fake/'curl').write_text('''#!/bin/sh
case "$*" in *releases/latest*) printf '{"tag_name":"v0.1.2"}' ;; *)
 out=; while test $# -gt 0; do test "$1" = -o && { out=$2; break; }; shift; done
 cat >"$out" <<'SH'
#!/bin/sh
p= r=; while test $# -gt 0; do case "$1" in --prefix) p=$2; shift;; --version) r=$2; shift;; esac; shift; done
test -n "$p" || exit 99; mkdir -p "$p/bin"; tmp="$p/bin/blood-browser.new"; cat >"$tmp" <<EOF
#!/bin/sh
echo "blood-browser ${r#v}"
EOF
chmod +x "$tmp"; mv -f "$tmp" "$p/bin/blood-browser"
SH
 chmod +x "$out";; esac
'''); (fake/'curl').chmod(0o755)
 def setup(name):
  prefix=root/name; (prefix/'bin').mkdir(parents=True); dst=prefix/'bin'/'blood-browser'; dst.write_bytes(bin.read_bytes()); dst.chmod(0o755); (prefix/'bin'/'.blood-browser-installer').write_text(hashlib.sha256(dst.read_bytes()).hexdigest()+'\n'); return prefix,dst
 def run(dst, cache, answer):
  env=os.environ.copy(); env.update(PATH=str(fake)+':'+env['PATH'],XDG_CACHE_HOME=str(cache),HOME=str(root),TERM='xterm'); env.pop('CI',None)
  pid,fd=pty.fork()
  if pid==0: os.execve(str(dst),[str(dst),'run'],env)
  data=b''
  while b'Update now?' not in data:
   if select.select([fd],[],[],5)[0]: data+=os.read(fd,8192)
   else: raise AssertionError('no prompt: '+repr(data))
  if answer is not None: os.write(fd,answer)
  else: os.write(fd,b'\x04')
  while True:
   try:
    if select.select([fd],[],[],.2)[0]: data+=os.read(fd,8192)
    else: break
   except OSError: break
  os.waitpid(pid,0); os.close(fd); return data.decode(errors='replace')
 p,d=setup('prefix with spaces'); out=run(d,root/'cache-enter',b'\n'); assert 'Updated to v0.1.2' in out,out; assert os.popen(f"'{d}' version").read().strip()=='blood-browser 0.1.2'
 p,d=setup('prefix eof'); out=run(d,root/'cache-eof',None); assert 'Updated to' not in out,out
print('ok: update notice PTY enter/eof smoke')
