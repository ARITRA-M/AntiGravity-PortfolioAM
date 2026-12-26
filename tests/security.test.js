const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'test-security-pass-' + Date.now();

const app = require('../server');
const { commitAndPush, isEncryptedEnvelope } = require('../scripts/git-sync');

async function loadWorkerModule(relPath) {
  const fullPath = path.join(__dirname, '..', relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const dataUrl = 'data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64');
  const mod = await import(dataUrl);
  return mod.default;
}

async function testServerHardening() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Case-insensitive /data bypass blocked (critical on macOS)
    for (const p of ['/DATA/portfolio_summary.json', '/Data/ledger_transactions.json', '/%64ata/latest_equity.json']) {
      const r = await fetch(baseUrl + p);
      assert.strictEqual(r.status, 401, `${p} must require auth`);
    }

    // 2. Repo internals and .local files must NOT be served
    for (const p of ['/server.js', '/package.json', '/wrangler.json', '/_worker.js', '/scripts/git-sync.js', '/.git/config', '/cloudflare-worker/worker.js', '/.local/utpalaa-seed.json']) {
      const r = await fetch(baseUrl + p);
      assert.strictEqual(r.status, 404, `internal file ${p} must not be served`);
    }

    // 2b. Unauthenticated /api/utpalaa-seed and /data/utpalaa.json must be rejected
    for (const p of ['/api/utpalaa-seed', '/data/utpalaa.json']) {
      const r = await fetch(baseUrl + p);
      assert.strictEqual(r.status, 401, `${p} must require auth`);
    }

    // 3. Public frontend files still served with security headers
    const html = await fetch(baseUrl + '/index.html');
    assert.strictEqual(html.status, 200, '/index.html should be served');
    assert.strictEqual(html.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(html.headers.get('x-frame-options'), 'DENY');
    const utpHtml = await fetch(baseUrl + '/utpalaa.html');
    assert.strictEqual(utpHtml.status, 200, '/utpalaa.html should be served');
    const utpText = await utpHtml.text();
    assert.ok(utpText.includes('class="app-shell app-container" style="display:none;"'), '/utpalaa.html shell must default hidden before auth');
    const spa = await fetch(baseUrl + '/dashboard');
    assert.strictEqual(spa.status, 200, 'extensionless SPA route should return index.html');
    assert.ok((await spa.text()).includes('Portfolio Analytics'));

    // 4. Input validation on upstream proxy endpoints
    const loginResp = await fetch(baseUrl + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.DASHBOARD_PASSWORD }),
    });
    assert.strictEqual(loginResp.status, 200);
    const cookie = loginResp.headers.get('set-cookie');

    const badSymbol = await fetch(baseUrl + '/api/stock-quote/INFY%2F..%2Fadmin', {
      headers: { Cookie: cookie },
    });
    assert.strictEqual(badSymbol.status, 400, 'invalid symbol must return 400');

    const badScheme = await fetch(baseUrl + '/api/live-mf-nav/not-a-number', {
      headers: { Cookie: cookie },
    });
    assert.strictEqual(badScheme.status, 400, 'invalid scheme code must return 400');

    // 5. Plaintext commit payload rejected with 400 (including utpalaa)
    for (const body of [
      { portfolio_summary: { total_net_worth_lakhs: 10 } },
      { utpalaa: { property: { flatName: 'PLAINTEXT' } } },
    ]) {
      const badCommit = await fetch(baseUrl + '/api/commit-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(body),
      });
      assert.strictEqual(badCommit.status, 400, 'plaintext commit payload must be rejected');
    }

    // 6. Rate limiting after repeated failed logins
    for (let i = 0; i < 10; i++) {
      const r = await fetch(baseUrl + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong-password' }),
      });
      assert.strictEqual(r.status, 401);
    }
    const throttled = await fetch(baseUrl + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    assert.strictEqual(throttled.status, 429, 'repeated failed logins should trigger 429');

    console.log('  ✓ server.js hardening (case-insensitive /data, allowlist, headers, validation, rate limit)');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function testGitSyncRejectsPlaintext() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sec-sync-'));
  try {
    assert.strictEqual(isEncryptedEnvelope({ total: 1 }), false);
    assert.strictEqual(
      isEncryptedEnvelope({ __encrypted: true, v: 1, salt: 'abc', iv: 'def', ct: 'x'.repeat(32) }),
      true
    );
    assert.throws(
      () => commitAndPush(tmpDir, { ledger_transactions: [{ id: '1', amount: 100 }] }),
      /Refusing to write unencrypted payload/
    );
    assert.throws(
      () => commitAndPush(tmpDir, { utpalaa: { property: { flatName: 'secret' } } }),
      /Refusing to write unencrypted payload/
    );
    console.log('  ✓ git-sync.js rejects unencrypted payloads');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testWorkerHardening() {
  for (const relPath of ['_worker.js', 'cloudflare-worker/worker.js']) {
    const worker = await loadWorkerModule(relPath);
    const validEnv = {
      GITHUB_TOKEN: 'fake-token',
      GITHUB_REPO: 'owner/repo',
      SYNC_SECRET: 'super-secret-value-12345',
    };
    const encBlob = { __encrypted: true, v: 1, iter: 600000, salt: 'c2FsdA==', iv: 'aXY=', ct: 'Y2lwaGVydGV4dHdpdGh0YWc=' };

    // 1. Fails closed when SYNC_SECRET is missing on server even if GITHUB_TOKEN is set
    const rNoSecretCfg = await worker.fetch(
      new Request('https://worker.example/api/commit-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://aritra-m.github.io' },
        body: JSON.stringify({ portfolio_summary: encBlob }),
      }),
      { GITHUB_TOKEN: 'fake-token', GITHUB_REPO: 'owner/repo' }
    );
    assert.strictEqual(rNoSecretCfg.status, 403, `${relPath} must fail closed when SYNC_SECRET is unset`);

    // 2. Rejects missing/wrong X-Sync-Secret
    const rBadSecret = await worker.fetch(
      new Request('https://worker.example/api/commit-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://aritra-m.github.io',
          'X-Sync-Secret': 'wrong',
        },
        body: JSON.stringify({ portfolio_summary: encBlob }),
      }),
      validEnv
    );
    assert.strictEqual(rBadSecret.status, 401, `${relPath} must reject wrong X-Sync-Secret`);

    // 3. Rejects unencrypted commit payload even with valid secret
    const rPlaintext = await worker.fetch(
      new Request('https://worker.example/api/commit-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://aritra-m.github.io',
          'X-Sync-Secret': validEnv.SYNC_SECRET,
        },
        body: JSON.stringify({ portfolio_summary: { secret: 'plaintext' } }),
      }),
      validEnv
    );
    assert.strictEqual(rPlaintext.status, 400, `${relPath} must reject unencrypted payloads`);

    // 3b. Rejects unencrypted utpalaa payload even with valid secret
    const rPlainUtp = await worker.fetch(
      new Request('https://worker.example/api/commit-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://aritra-m.github.io',
          'X-Sync-Secret': validEnv.SYNC_SECRET,
        },
        body: JSON.stringify({ utpalaa: { property: { flatName: 'secret' } } }),
      }),
      validEnv
    );
    assert.strictEqual(rPlainUtp.status, 400, `${relPath} must reject unencrypted utpalaa payloads`);
    const rBadKey = await worker.fetch(
      new Request('https://worker.example/api/commit-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://aritra-m.github.io',
          'X-Sync-Secret': validEnv.SYNC_SECRET,
        },
        body: JSON.stringify({ '../../index.html': encBlob }),
      }),
      validEnv
    );
    assert.strictEqual(rBadKey.status, 400, `${relPath} must reject disallowed save keys`);

    // 5. Rejects unknown browser Origin
    const rBadOrigin = await worker.fetch(
      new Request('https://worker.example/api/commit-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          'X-Sync-Secret': validEnv.SYNC_SECRET,
        },
        body: JSON.stringify({ portfolio_summary: encBlob }),
      }),
      validEnv
    );
    assert.strictEqual(rBadOrigin.status, 403, `${relPath} must reject disallowed Origin`);

    // 6. Proxy rejects http:// and non-finance google paths
    const rHttp = await worker.fetch(
      new Request('https://worker.example/?url=' + encodeURIComponent('http://query1.finance.yahoo.com/v8/finance/chart/INFY.NS')),
      validEnv
    );
    assert.strictEqual(rHttp.status, 403, `${relPath} proxy must reject http://`);

    const rGoogleNonFinance = await worker.fetch(
      new Request('https://worker.example/?url=' + encodeURIComponent('https://www.google.com/search?q=test')),
      validEnv
    );
    assert.strictEqual(rGoogleNonFinance.status, 403, `${relPath} proxy must restrict google.com to /finance/`);

    // 7. Chat endpoint enforces SYNC_SECRET when configured
    const rChatUnauth = await worker.fetch(
      new Request('https://worker.example/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://aritra-m.github.io' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      }),
      validEnv
    );
    assert.strictEqual(rChatUnauth.status, 401, `${relPath} /api/chat must enforce SYNC_SECRET when set`);

    console.log(`  ✓ ${relPath} auth, encryption gate, origin check, and proxy restrictions`);
  }
}

function testNoLeakedFilesOrPassword() {
  const forbidden = [
    'decrypt.js',
    'scratch.js',
    'dump_bals.json',
    'dump_bals_latest.json',
    'dump_bs.json',
    'dump_txns.json',
    'scripts/_price_cache.json',
  ];
  const root = path.join(__dirname, '..');
  for (const rel of forbidden) {
    assert.strictEqual(fs.existsSync(path.join(root, rel)), false, `${rel} must be removed`);
  }

  // Verify xray_engine.js has no hardcoded password fallback
  const xray = fs.readFileSync(path.join(root, 'xray_engine.js'), 'utf8');
  assert.strictEqual(xray.includes('Portfolio2026'), false, 'xray_engine.js must not contain hardcoded password');

  // Verify auth.js properly escapes HTML entities
  const auth = fs.readFileSync(path.join(root, 'auth.js'), 'utf8');
  assert.ok(auth.includes('&lt;') && auth.includes('&gt;') && auth.includes('&amp;'), 'auth.js escapeAuthHtml must escape HTML entities');

  // Verify static.yml does not upload entire repo and includes utpalaa assets
  const staticYml = fs.readFileSync(path.join(root, '.github', 'workflows', 'static.yml'), 'utf8');
  assert.ok(staticYml.includes("path: '_site'"), 'static.yml must deploy staged _site directory');
  assert.ok(staticYml.includes('utpalaa.html') && staticYml.includes('css'), 'static.yml must stage utpalaa.html and css directory');
  assert.ok(staticYml.includes('__encrypted'), 'static.yml must verify data encryption before deploy');

  // Verify no plaintext sensitive flat/Drive/challan identifiers exist in public source files
  const sensitiveRe = /UTP020503|1z8ixPjqutWwjMf|1qTHevXGlDHMJEO|WBRERA\/P\/KOL\/2025\/002427|Nonadanga|Chowbhagha|BSA5765620|BSA6263530|BSA6297664|BTA2858273|100013118|20005078/;
  for (const rel of ['index.html', 'utpalaa.html', 'js/utpalaa-data.js', 'js/utpalaa-dashboard.js', 'app.js', 'server.js']) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.strictEqual(sensitiveRe.test(content), false, `${rel} must not contain plaintext personal/flat/Drive identifiers`);
  }

  // Verify package.json is private
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.private, true, 'package.json must be private: true');

  console.log('  ✓ leaked files removed, no hardcoded password, workflow & package.json hardened');
}

async function main() {
  console.log('\nTesting security hardening...');
  await testServerHardening();
  testGitSyncRejectsPlaintext();
  await testWorkerHardening();
  testNoLeakedFilesOrPassword();
  console.log('\nAll security tests passed!\n');
}

main().catch((err) => {
  console.error('Security test failed:', err);
  process.exit(1);
});
