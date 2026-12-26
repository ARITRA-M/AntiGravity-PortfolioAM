const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');

const ALLOWED_SAVE_KEYS = new Set([
  'portfolio_summary', 'breakup_summary', 'latest_equity', 'latest_mf', 'historical_holdings',
  'ledger_transactions', 'ledger_balances', 'ledger_frozen_base', 'utpalaa',
]);

function isEncryptedEnvelope(obj) {
  return !!(
    obj &&
    typeof obj === 'object' &&
    obj.__encrypted === true &&
    obj.v === 1 &&
    typeof obj.salt === 'string' && obj.salt.length > 0 &&
    typeof obj.iv === 'string' && obj.iv.length > 0 &&
    typeof obj.ct === 'string' && obj.ct.length > 20
  );
}

function isTransientGitNetworkError(err) {
  const msg = String((err && (err.stderr || err.message)) || '');
  return /could not resolve host|temporary failure in name resolution|failed to connect|connection timed out|operation timed out|connection reset|recv failure|http\/2 stream/i.test(msg);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function gitNetworkRetry(args, execOpts, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return execFileSync('git', args, execOpts);
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientGitNetworkError(err)) {
        sleepSync(attempt * 1000);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function hasRemoteRef(ref, execOpts) {
  try {
    execSync(`git show-ref --verify --quiet ${ref}`, execOpts);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pull latest cloud data from GitHub into the local working tree.
 * Mobile/Cloudflare Worker syncs always commit to `origin/main`, so when local
 * is checked out on a feature branch we also sync `origin/main` into the
 * current branch (fast-forward when possible, otherwise merging or checking
 * out `data/` from `origin/main`).
 */
function pullFromCloud(repoDir) {
  const execOpts = { cwd: repoDir, encoding: 'utf-8', timeout: 30000 };
  const branch = execSync('git rev-parse --abbrev-ref HEAD', execOpts).trim();
  const details = [];

  gitNetworkRetry(['fetch', 'origin'], execOpts);
  try { execSync('git checkout -- data/', execOpts); } catch (_) {}

  if (hasRemoteRef(`refs/remotes/origin/${branch}`, execOpts)) {
    const out = execSync(`git pull origin ${branch}`, execOpts).trim();
    details.push(`${branch}: ${out.split('\n').pop() || 'ok'}`);
  }

  if (branch !== 'main' && hasRemoteRef('refs/remotes/origin/main', execOpts)) {
    const ahead = Number(execSync('git rev-list --count HEAD..origin/main', execOpts).trim() || '0');
    if (ahead > 0) {
      try {
        execSync('git merge --ff-only origin/main', execOpts);
        details.push(`fast-forwarded ${ahead} commit(s) from origin/main`);
      } catch (_) {
        try {
          execSync('git merge --no-edit -X theirs origin/main', execOpts);
          details.push(`merged ${ahead} commit(s) from origin/main`);
        } catch (_mergeErr) {
          try { execSync('git merge --abort', execOpts); } catch (_) {}
          execSync('git checkout origin/main -- data/', execOpts);
          details.push('updated data/ from origin/main');
        }
      }
    }
    try { execSync('git fetch origin main:main', execOpts); } catch (_) {}
  }

  return {
    success: true,
    message: 'Successfully pulled latest changes',
    details: details.join(' | ') || 'Already up to date.',
  };
}

/**
 * Persist portfolio JSON payloads, bump cache versions, commit, and push
 * both the current branch and `main` (GitHub Pages deploy branch).
 */
function commitAndPush(repoDir, payload) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const commitMsg = `Update portfolio data ${todayStr}`;
  const results = [];

  const allowPlaintext = process.env.ALLOW_PLAINTEXT_DATA === '1';
  const dataDir = path.join(repoDir, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const filesToStage = [];
  let savedCount = 0;

  for (const [key, value] of Object.entries(payload || {})) {
    if (!ALLOWED_SAVE_KEYS.has(key)) continue;
    if (!allowPlaintext && !isEncryptedEnvelope(value)) {
      const err = new Error(`Refusing to write unencrypted payload for "${key}". Unlock the dashboard to encrypt data before committing.`);
      err.statusCode = 400;
      throw err;
    }
  }

  for (const [key, value] of Object.entries(payload || {})) {
    if (ALLOWED_SAVE_KEYS.has(key)) {
      const relPath = path.join('data', key + '.json');
      fs.writeFileSync(path.join(repoDir, relPath), JSON.stringify(value, null, 2), 'utf-8');
      filesToStage.push(relPath);
      savedCount++;
    }
  }
  results.push(`Saved ${savedCount} data files`);

  // Probe remote reachability before bumping sw.js or creating a local commit so
  // repeated clicks while GitHub is unreachable don't create duplicate commits.
  const probeOpts = {
    cwd: repoDir,
    encoding: 'utf-8',
    timeout: 8000,
    maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  };
  try {
    execFileSync('git', ['ls-remote', '--heads', 'origin'], probeOpts);
  } catch (probeErr) {
    const rawMsg = String((probeErr && (probeErr.stderr || probeErr.message)) || '');
    const isNetErr = probeErr?.code === 'ETIMEDOUT' || isTransientGitNetworkError(probeErr) || /ETIMEDOUT/i.test(rawMsg);
    if (isNetErr) {
      const err = new Error('GitHub is unreachable from this network (ETIMEDOUT). Encrypted data was saved locally — no duplicate commit created.');
      err.statusCode = 504;
      err.networkTimeout = true;
      err.savedLocally = true;
      throw err;
    }
  }

  const appJsPath = path.join(repoDir, 'app.js');
  const appContent = fs.readFileSync(appJsPath, 'utf-8');
  const appUpdated = appContent.replace(
    /const APP_VERSION\s*=\s*'[\d-]+'/,
    `const APP_VERSION = '${todayStr}'`
  );
  if (appUpdated !== appContent) {
    fs.writeFileSync(appJsPath, appUpdated, 'utf-8');
    filesToStage.push('app.js');
    results.push(`APP_VERSION → ${todayStr}`);
  }

  const swJsPath = path.join(repoDir, 'sw.js');
  const swContent = fs.readFileSync(swJsPath, 'utf-8');
  const verMatch = swContent.match(/portfolio-analytics-v(\d+)/);
  if (verMatch) {
    const newVer = parseInt(verMatch[1], 10) + 1;
    const swUpdated = swContent.replace(
      `portfolio-analytics-v${verMatch[1]}`,
      `portfolio-analytics-v${newVer}`
    );
    fs.writeFileSync(swJsPath, swUpdated, 'utf-8');
    filesToStage.push('sw.js');
    results.push(`CACHE_NAME → v${newVer}`);
  }

  const execOpts = { cwd: repoDir, encoding: 'utf-8', timeout: 45000, maxBuffer: 10 * 1024 * 1024 };
  if (filesToStage.length > 0) {
    execFileSync('git', ['add', '--', ...filesToStage], execOpts);
    results.push(`git add (${filesToStage.length} files)`);
  }

  const stagedFiles = execSync('git diff --cached --name-only', execOpts).trim();
  if (stagedFiles) {
    execFileSync('git', ['commit', '-m', commitMsg], execOpts);
    results.push(`git commit: "${commitMsg}"`);
  } else {
    results.push('git commit: working tree already clean (no new staged changes)');
  }

  const branch = execSync('git rev-parse --abbrev-ref HEAD', execOpts).trim();
  gitNetworkRetry(['fetch', 'origin'], execOpts);

  if (hasRemoteRef(`refs/remotes/origin/${branch}`, execOpts)) {
    try {
      gitNetworkRetry(['pull', '--rebase', 'origin', branch], execOpts);
      results.push(`git pull --rebase: synced with origin/${branch}`);
    } catch (pullErr) {
      console.warn('git pull --rebase note:', (pullErr.stderr || pullErr.message || '').toString().trim());
      try { execSync('git rebase --abort', execOpts); } catch (_) {}
    }
  }

  if (branch !== 'main' && hasRemoteRef('refs/remotes/origin/main', execOpts)) {
    const ahead = Number(execSync('git rev-list --count HEAD..origin/main', execOpts).trim() || '0');
    if (ahead > 0) {
      try {
        execSync('git merge --no-edit -X ours origin/main', execOpts);
        results.push(`merged origin/main (${ahead} commit(s)) keeping local commit`);
      } catch (mergeErr) {
        try { execSync('git merge --abort', execOpts); } catch (_) {}
        throw mergeErr;
      }
    }
  }

  const pushOutput = gitNetworkRetry(['push', 'origin', branch], execOpts).toString().trim();
  results.push(`git push: ${branch} (${pushOutput.split('\n').pop() || 'ok'})`);

  if (branch !== 'main') {
    try {
      gitNetworkRetry(['push', 'origin', `${branch}:main`], execOpts);
      results.push(`git push: ${branch} → main (Pages deploy)`);
    } catch (e) {
      results.push(`⚠️ could not fast-forward main: ${(e.stderr || e.message || '').split('\n').pop()}`);
      throw e;
    }
  }

  return results;
}

module.exports = { ALLOWED_SAVE_KEYS, isEncryptedEnvelope, pullFromCloud, commitAndPush };
