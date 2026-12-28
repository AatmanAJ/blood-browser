import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import child from 'node:child_process';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const yaml = fs.readFileSync(path.join(root, '.github/workflows/publish.yml'), 'utf8');
const block = yaml.match(/- name: Verify every release artifact\n[\s\S]*?\n      - name: Publish/)[0];
const script = block.match(/run: \|\n([\s\S]*?)\n      - name:/)[1].replace(/^ {10}/gm, '');

function run(t, { missing = false, failSecond = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attestation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'release'));
  fs.mkdirSync(path.join(dir, 'npm'));
  if (!missing) fs.writeFileSync(path.join(dir, 'release', 'binary'), 'x');
  fs.writeFileSync(path.join(dir, 'npm', 'package.tgz'), 'x');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
count=$(cat "$COUNT" 2>/dev/null || echo 0); count=$((count + 1)); echo "$count" > "$COUNT"
echo "$@" >> "$LOG"
[ "$FAIL_SECOND" = 1 ] && [ "$count" = 2 ] && exit 1
exit 0
`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  const log = path.join(dir, 'log');
  const result = child.spawnSync('bash', ['-c', script], {
    cwd: dir,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: log,
      COUNT: path.join(dir, 'count'), FAIL_SECOND: failSecond ? '1' : '0',
      GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'sha' },
  });
  return { result, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('verifies each artifact separately and fails closed', (t) => {
  const success = run(t);
  assert.equal(success.result.status, 0);
  assert.match(success.log, /release\/binary/);
  assert.match(success.log, /npm\/package.tgz/);
  assert.equal(success.log.trim().split('\n').length, 2);
  const failed = run(t, { failSecond: true });
  assert.notEqual(failed.result.status, 0);
  assert.equal(failed.log.trim().split('\n').length, 2);
  assert.notEqual(run(t, { missing: true }).result.status, 0);
});

test('resume and Docker promotion verify before consuming or publishing', () => {
  const release = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
  const docker = fs.readFileSync(path.join(root, '.github/workflows/docker.yml'), 'utf8');
  const resumeVerify = release.indexOf('gh attestation verify');
  const resumeChecksum = release.indexOf('sha256sum -c SHA256SUMS');
  const staging = docker.indexOf('type=oci,dest=$RUNNER_TEMP/image,tar=false');
  const imageVerify = docker.indexOf('Verify image provenance');
  const promote = docker.indexOf('Promote verified immutable image');
  const downloadVerify = docker.indexOf('for file in SHA256SUMS blood-browser-linux-*.gz');
  const downloadChecksum = docker.indexOf("grep ' blood-browser-linux-' SHA256SUMS | sha256sum -c -");
  for (const index of [resumeVerify, resumeChecksum, staging, imageVerify, promote, downloadVerify, downloadChecksum]) assert.ok(index >= 0);
  assert.ok(resumeVerify < resumeChecksum);
  assert.match(release, /for file in release\/\*/);
  assert.ok(yaml.includes("id: attest-release\n        if: needs.plan.outputs.resume != 'true'"));
  assert.equal(docker.includes("--push"), false);
  assert.equal(docker.includes("staging-$GITHUB_RUN_ID"), false);
  assert.ok(staging < imageVerify);
  assert.ok(imageVerify < promote);
  assert.ok(downloadVerify < downloadChecksum);
});
