const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');
const { pullFromCloud } = require('../scripts/git-sync');

function loadApiHelpers(extraGlobals = {}) {
  const apiSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'api.js'), 'utf-8');
  const sandbox = {
    console,
    Date,
    Math,
    Map,
    Set,
    URL,
    localStorage: { getItem: () => null, setItem: () => {} },
    window: { __staticMode: true },
    ...extraGlobals,
  };
  vm.createContext(sandbox);
  vm.runInContext(apiSrc, sandbox);
  return sandbox;
}

function testSymbolAliasAndStaleDetection() {
  const api = loadApiHelpers();

  assert.strictEqual(api.resolveYahooSymbol('ICICIPRULI'), 'ICICILIFE',
    'ICICIPRULI should map to replacement Yahoo ticker ICICILIFE');
  assert.strictEqual(api.resolveYahooSymbol('ICICIBANK'), 'ICICIBANK',
    'non-aliased symbols should pass through unchanged');

  const nowMs = Date.UTC(2026, 11, 1, 6, 15); // 01 Dec 2026 11:45 IST
  const freshAsOf = Date.UTC(2026, 11, 1, 6, 8); // 01 Dec 2026 11:38 IST
  const frozenOct22 = Date.UTC(2026, 9, 22, 9, 59); // 22 Oct 2026 15:29 IST
  const recentPrevDay = Date.UTC(2026, 10, 30, 10, 0); // 30 Nov 2026 15:30 IST

  const stockDetails = [
    { instrument: 'ICICIBANK', status: 'success', price: 1647.4, prevClose: 1685.1, asOf: freshAsOf, error: null },
    { instrument: 'ILLIQUIDETF', status: 'success', price: 100, prevClose: 99, asOf: recentPrevDay, error: null },
    { instrument: 'FROZEN', status: 'success', price: 431, prevClose: 468, asOf: frozenOct22, error: null },
  ];
  const mfDetails = [
    { scheme: 'Fresh Fund', status: 'success', nav: 50, prevNav: 49.5, navDate: '30-11-2026', error: null },
    { scheme: 'Frozen Fund', status: 'success', nav: 20, prevNav: 20, navDate: '15-10-2026', error: null },
  ];
  const equityByName = {
    ICICIBANK: { instrument: 'ICICIBANK', lastRefreshDate: '1 Dec 2026, 11:38' },
    ILLIQUIDETF: { instrument: 'ILLIQUIDETF', lastRefreshDate: '1 Dec 2026, 11:38' },
    FROZEN: { instrument: 'FROZEN', lastRefreshDate: '1 Dec 2026, 11:38' },
  };

  api.markStaleQuotes(stockDetails, mfDetails, equityByName, '1 Dec 2026, 11:38', nowMs);

  assert.strictEqual(stockDetails[0].status, 'success', 'fresh quote remains success');
  assert.strictEqual(stockDetails[1].status, 'success', '1-day-old quote remains success (within holiday tolerance)');
  assert.strictEqual(stockDetails[2].status, 'stale', '40-day-old HTTP-200 quote must be flagged stale');
  assert.ok(stockDetails[2].error.includes('22 Oct'), 'stale stock error should mention frozen date');
  assert.ok(equityByName.FROZEN.lastRefreshDate.endsWith('(stale)'), 'holding lastRefreshDate should be tagged stale');

  assert.strictEqual(mfDetails[0].status, 'success', 'fresh MF NAV remains success');
  assert.strictEqual(mfDetails[1].status, 'stale', '46-day-old MF NAV must be flagged stale');
  assert.ok(mfDetails[1].error.includes('15-10-2026'), 'stale MF error should mention frozen NAV date');

  console.log('  ✓ ICICIPRULI → ICICILIFE alias and stale-quote detection verified');
}

function testPullFromCloudOnFeatureBranch() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-git-sync-test-'));
  const remoteDir = path.join(tmp, 'remote.git');
  const localDir = path.join(tmp, 'local');
  const mobileDir = path.join(tmp, 'mobile');

  try {
    execSync(`git init --bare -b main "${remoteDir}"`, { stdio: 'ignore' });
    execSync(`git clone "${remoteDir}" "${localDir}"`, { stdio: 'ignore' });
    const run = (cwd, cmd) => execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf-8' });

    for (const dir of [localDir]) {
      run(dir, 'git config user.email "test@example.com"');
      run(dir, 'git config user.name "Test"');
    }

    fs.mkdirSync(path.join(localDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(localDir, 'data', 'ledger_transactions.json'), JSON.stringify([{ id: 't1' }]));
    run(localDir, 'git add -A && git commit -m "init" && git push -u origin main');

    // Local switches to a feature branch (just like feature/portfolio-assistant-chat)
    run(localDir, 'git checkout -b feature/test-branch');
    run(localDir, 'git push -u origin feature/test-branch');

    // Mobile Cloudflare Worker commits a new transaction directly to origin/main
    execSync(`git clone "${remoteDir}" "${mobileDir}"`, { stdio: 'ignore' });
    run(mobileDir, 'git config user.email "worker@example.com"');
    run(mobileDir, 'git config user.name "Worker"');
    fs.writeFileSync(path.join(mobileDir, 'data', 'ledger_transactions.json'), JSON.stringify([{ id: 't1' }, { id: 't2-mobile' }]));
    run(mobileDir, 'git add -A && git commit -m "Portfolio Sync via Cloudflare Worker" && git push origin main');

    // Local invokes pullFromCloud while still on feature/test-branch
    const res = pullFromCloud(localDir);
    assert.strictEqual(res.success, true);

    const synced = JSON.parse(fs.readFileSync(path.join(localDir, 'data', 'ledger_transactions.json'), 'utf-8'));
    assert.deepStrictEqual(synced, [{ id: 't1' }, { id: 't2-mobile' }],
      'pullFromCloud on feature branch must pull mobile commits from origin/main');

    // Also test diverged feature branch (local code commit ahead of origin/main + new mobile commit on origin/main)
    fs.writeFileSync(path.join(localDir, 'code.js'), 'console.log(1);\n');
    run(localDir, 'git add code.js && git commit -m "local feature work"');
    fs.writeFileSync(path.join(mobileDir, 'data', 'ledger_transactions.json'), JSON.stringify([{ id: 't1' }, { id: 't2-mobile' }, { id: 't3-mobile' }]));
    run(mobileDir, 'git add -A && git commit -m "Portfolio Sync via Cloudflare Worker 2" && git push origin main');

    pullFromCloud(localDir);
    const syncedDiverged = JSON.parse(fs.readFileSync(path.join(localDir, 'data', 'ledger_transactions.json'), 'utf-8'));
    assert.deepStrictEqual(syncedDiverged, [{ id: 't1' }, { id: 't2-mobile' }, { id: 't3-mobile' }],
      'pullFromCloud must merge origin/main data even when feature branch has local code commits');
    assert.ok(fs.existsSync(path.join(localDir, 'code.js')), 'local feature branch code must be preserved');

    console.log('  ✓ pullFromCloud syncs origin/main commits onto feature branches cleanly');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testMfDirectLatestAndSchemeResolution() {
  const api = loadApiHelpers({
    MF_SCHEME_CODES: {
      'HDFC Small Cap Fund Direct- Growth': 130503,
      'Axis Midcap Direct Plan-Growth': 120505,
      'Quant Mid Cap Fund Direct-Growth': 120841,
      'Excluded Scheme': null,
    },
  });

  const direct = api.buildDirectUrl('live-mf-nav', '130503');
  assert.strictEqual(direct.url, 'https://api.mfapi.in/mf/130503/latest',
    'live-mf-nav direct URL should use lightweight /latest endpoint');
  assert.strictEqual(direct.directCors, true);

  assert.strictEqual(api.resolveMfSchemeCode('HDFC Small Cap Fund Direct- Growth'), 130503);
  assert.strictEqual(api.resolveMfSchemeCode('HDFC Small Cap Fund Direct - Growth'), 130503,
    'normalized lookup should match despite spacing variations');
  assert.strictEqual(api.resolveMfSchemeCode('Excluded Scheme'), null,
    'explicit null exclusions must be preserved');

  for (const workerFile of ['_worker.js', path.join('cloudflare-worker', 'worker.js')]) {
    const src = fs.readFileSync(path.join(__dirname, '..', workerFile), 'utf-8');
    assert.ok(src.includes("'api.mfapi.in'"), `${workerFile} ALLOWED_HOSTS should allow api.mfapi.in`);
  }

  console.log('  ✓ MF /latest endpoint, normalized scheme resolution, and Worker allowlist verified');
}

testSymbolAliasAndStaleDetection();
testMfDirectLatestAndSchemeResolution();
testPullFromCloudOnFeatureBranch();
console.log('\nAll price-stale & cloud-sync tests passed!');
