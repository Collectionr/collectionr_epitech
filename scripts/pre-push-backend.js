#!/usr/bin/env node
'use strict';

// pre-push hook: lints and tests backend/ only when the push changes it.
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

function changesBackend(remote, localSha, remoteSha) {
  try {
    // New remote branch: compare with the point where it left dev.
    const base = NULL_SHA.test(remoteSha)
      ? git('merge-base', `refs/remotes/${remote}/${BASE_BRANCH}`, localSha)
      : remoteSha;
    return git('diff', '--name-only', base, localSha, '--', ':/backend') !== '';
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
