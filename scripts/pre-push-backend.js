#!/usr/bin/env node
'use strict';

// pre-push hook: lints and tests backend/ only when the pushed branch changes it.
// Git passes the remote name as first argument and one line per pushed ref on stdin:
// "<local ref> <local sha> <remote ref> <remote sha>".
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BACKEND_DIR = path.join(__dirname, '..', 'backend');
const BASE_BRANCH = 'dev';
const NULL_SHA = /^0+$/;

const git = (...args) =>
  execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();

const backendDiffers = (from, to) => git('diff', '--name-only', from, to, '--', ':/backend') !== '';

function changesBackend(remote, localSha, remoteSha) {
  try {
    // The branch's own changes: what it got from dev by merge or rebase does not count.
    const fork = git('merge-base', `refs/remotes/${remote}/${BASE_BRANCH}`, localSha);
    if (!backendDiffers(fork, localSha)) return false;
    // Branch already on the remote: this push must also change backend/ there.
    return NULL_SHA.test(remoteSha) || backendDiffers(remoteSha, localSha);
  } catch {
    // Unknown base (never fetched, no remote dev...): run the checks rather than skip them.
    return true;
  }
}

const remote = process.argv[2];
const needsChecks = fs
  .readFileSync(0, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => line.split(' '))
  .some(([, localSha, , remoteSha]) => !NULL_SHA.test(localSha) && changesBackend(remote, localSha, remoteSha));

if (!needsChecks) {
  console.log('pre-push: backend/ unchanged, backend lint and tests skipped.');
  process.exit(0);
}

try {
  execSync('npm run lint && npm run test:cov', { cwd: BACKEND_DIR, stdio: 'inherit' });
} catch (error) {
  process.exit(error.status ?? 1);
}
