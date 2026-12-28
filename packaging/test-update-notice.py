#!/usr/bin/env python3
"""Offline PTY smoke test for the daily update notice; standard library only."""
import os, pty, sys, tempfile, pathlib, select
if len(sys.argv) != 2: raise SystemExit('usage: test-update-notice.py BINARY')
bin = pathlib.Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as td:
 root=pathlib.Path(td); prefix=root/'prefix with spaces'; (prefix/'bin').mkdir(parents=True)
 dst=prefix/'bin'/'blood-browser'; dst.write_bytes(bin.read_bytes()); dst.chmod(0o755)
 (prefix/'.blood-browser-installer').write_text('test receipt\n')
 fake=root/'fake'; fake.mkdir(); (fake/'curl').write_text('#!/bin/sh\nprintf \'{"tag_name":"v0.1.2"}\'\n'); (fake/'curl').chmod(0o755)
 env=os.environ.copy(); env.update(PATH=str(fake)+':'+env['PATH'],XDG_CACHE_HOME=str(root/'cache'),HOME=str(root),TERM='xterm'); env.pop('CI',None)
 def run(answer):
  pid, fd=pty.fork()
  if pid == 0: os.execve(str(dst),[str(dst),'run'],env)
  data=b''
  while b'Update now?' not in data:
   if select.select([fd],[],[],5)[0]: data+=os.read(fd,8192)
   else: raise AssertionError('no prompt: '+repr(data))
  if answer is not None: os.write(fd,answer)
  while True:
   try:
    if select.select([fd],[],[],.2)[0]: data+=os.read(fd,8192)
    else: break
   except OSError: break
  os.waitpid(pid,0); os.close(fd); return data.decode(errors='replace')
 out=run(b'n\n'); assert 'Update available' in out, out
 # claim is intentionally consumed before lookup: next interactive call is silent
 pid,fd=pty.fork()
 if pid==0: os.execve(str(dst),[str(dst),'run'],env)
 data=b''
 try:
  while select.select([fd],[],[],.3)[0]: data+=os.read(fd,8192)
 except OSError: pass
 os.waitpid(pid,0); os.close(fd)
 assert b'Update available' not in data, data
print('ok: update notice PTY no/interval smoke')
