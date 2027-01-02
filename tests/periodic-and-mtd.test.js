// Regression tests for Periodic Performance, Heatmap, Portfolio Changes summary,
// single-month Top Stock Movers, MAT 12M windowing, MF previous-NAV resolution,
// and Overview Daily/MTD consistency on the 1st trading day of a month.
// Run: node tests/periodic-and-mtd.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const ledgerJs = fs.readFileSync(path.join(__dirname, '..', 'js', 'ledger.js'), 'utf8');
const apiJs = fs.readFileSync(path.join(__dirname, '..', 'js', 'api.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`Could not find function ${name}`);
  // Walk past the balanced parameter list (...) before locating the body '{'
  // so default object params like `opts = {}` don't trip brace matching.
  let parenDepth = 0;
  let i = src.indexOf('(', start);
  for (; i < src.length; i++) {
    if (src[i] === '(') parenDepth++;
    else if (src[i] === ')') {
      parenDepth--;
      if (parenDepth === 0) break;
    }
  }
  const braceStart = src.indexOf('{', i);
  let depth = 0;
  for (let j = braceStart; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

function makeSandbox(extra = {}) {
  const els = {};
  const ls = {};
  const sandbox = {
    console,
    Math, Date, Number, String, Array, Object, Set, Map, JSON, RegExp, isNaN, isFinite, parseFloat,
    localStorage: {
      getItem: (k) => ls[k] ?? null,
      setItem: (k, v) => { ls[k] = String(v); },
      removeItem: (k) => { delete ls[k]; },
    },
    document: {
      getElementById: (id) => els[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    _els: els,
    _ls: ls,
    formatLakhs: (v) => '₹' + parseFloat(v).toFixed(2) + ' L',
    formatDateString: (d) => {
      const dt = new Date(d);
      return isNaN(dt) ? String(d) : dt.toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
    },
    escapeHtml: (v) => String(v ?? ''),
    escapeAttr: (v) => String(v ?? ''),
    isGoldHolding: () => false,
    syncAllSegThumbs: () => {},
    ...extra,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.stack || e.message); process.exitCode = 1; }
}

test('resolveMfPreviousNav uses real price snapshot store and never falls back to basePrice or avg_nav', () => {
  const sb = makeSandbox();
  vm.runInContext(
    extractFn(apiJs, 'loadAllPriceSnapshots') + '\n' +
    extractFn(apiJs, 'loadPriceSnapshot') + '\n' +
    extractFn(apiJs, 'istDateString') + '\n' +
    'const PRICE_SNAPSHOTS_KEY = "ag_portfolio_price_snapshots";\n' +
    extractFn(appJs, '_mfNavDateToIso') + '\n' +
    extractFn(appJs, 'resolveMfPreviousNav'),
    sb
  );

  // Fund with NO previousNav, NO snapshot, NO cache, but populated basePrice and avg_nav -> must return null
  const noPrev = sb.resolveMfPreviousNav({
    scheme: 'Test Fund Direct-Growth',
    price: 120,
    basePrice: 110,
    avg_nav: 80,
    navDate: '01-01-2027',
  });
  assert.strictEqual(noPrev, null, 'Must not fall back to basePrice or avg_nav');

  // Snapshot stored under ag_portfolio_price_snapshots with a prior navDate -> returns snap.nav
  sb._ls['ag_portfolio_price_snapshots'] = JSON.stringify({
    'Test Fund Direct-Growth': { nav: 118.5, prevNav: 117.2, navDate: '31-12-2026' },
  });
  const fromSnapDiffDate = sb.resolveMfPreviousNav({
    scheme: 'Test Fund Direct-Growth',
    price: 120,
    navDate: '01-01-2027',
  });
  assert.strictEqual(fromSnapDiffDate, 118.5, 'Should return prior day snapshot nav when navDate advanced');

  // Same navDate -> returns snap.prevNav
  const fromSnapSameDate = sb.resolveMfPreviousNav({
    scheme: 'Test Fund Direct-Growth',
    price: 118.5,
    navDate: '31-12-2026',
  });
  assert.strictEqual(fromSnapSameDate, 117.2, 'Should return snap.prevNav when navDate matches');
});

test('MTD calculation on 1st trading day aligns Stocks & MFs with Daily and keeps pending MFs at 0', () => {
  const sb = makeSandbox();
  vm.runInContext(
    extractFn(ledgerJs, 'localDateStr') + '\n' +
    extractFn(apiJs, 'istDateString') + '\n' +
    extractFn(appJs, '_mfNavDateToIso') + '\n' +
    extractFn(appJs, '_getMtdContext') + '\n' +
    extractFn(appJs, '_computeHoldingMtdGain') + '\n' +
    'var calendarMtdData = null;\n',
    sb
  );

  const monthStart = '2027-01-01';
  const ctx = {
    monthStartDate: new Date(2027, 0, 1),
    monthStartStr: monthStart,
    prevMonthEndStr: '2026-12-31',
    calMonth: '2027-01',
    calReady: false,
    isFirstTradingDay: true,
    hasLive: true,
    baseDate: '2026-12-26',
    baseIsMonthAligned: false,
  };

  // Stock traded on 2027-01-01 -> MTD === Daily (ltp - yesterdayClose)
  const stockJan1 = {
    instrument: 'INFY',
    qty: 10,
    ltp: 1515,
    yesterdayClose: 1500,
    basePrice: 1480,
    priceAsOf: new Date('2027-01-01T10:00:00Z').getTime(), // 15:30 IST on Jan 1
  };
  const sRes = sb._computeHoldingMtdGain(stockJan1, 'stock', ctx);
  assert.strictEqual(sRes.gain, 150);
  assert.strictEqual(sRes.baseVal, 15000);
  assert.strictEqual(sRes.pending, false);

  // MF still on 31-12-2026 NAV (evening Jan 1 NAV not posted yet) -> pending, gain 0 (NOT Dec move or basePrice delta!)
  const mfDec31 = {
    scheme: 'Axis Small Cap Fund Direct-Growth',
    qty: 100,
    price: 102,
    previousNav: 100,
    basePrice: 95,
    navDate: '31-12-2026',
    prevNavDate: '30-12-2026',
  };
  const mPending = sb._computeHoldingMtdGain(mfDec31, 'mf', ctx);
  assert.strictEqual(mPending.gain, 0);
  assert.strictEqual(mPending.baseVal, 10200);
  assert.strictEqual(mPending.pending, true);

  // Once MF posts 01-01-2027 NAV -> MTD === Daily (price - previousNav)
  sb.resolveMfPreviousNav = (f) => f.previousNav;
  const mfJan1 = {
    ...mfDec31,
    price: 103.5,
    previousNav: 102,
    navDate: '01-01-2027',
    prevNavDate: '31-12-2026',
  };
  const mLive = sb._computeHoldingMtdGain(mfJan1, 'mf', ctx);
  assert.strictEqual(mLive.gain, 150);
  assert.strictEqual(mLive.baseVal, 10200);
  assert.strictEqual(mLive.pending, false);
});

test('renderMonthlySummary matches Periodic Performance LM for single-month selection (Dec 2026)', () => {
  const sb = makeSandbox();
  sb._els['monthly-summary-cards'] = { innerHTML: '' };
  vm.runInContext(
    extractFn(ledgerJs, 'localDateStr') + '\n' +
    extractFn(appJs, '_fmtSignedLakhs') + '\n' +
    extractFn(appJs, '_getMonthlySeriesWithLiveOverlay') + '\n' +
    extractFn(appJs, 'renderMonthlySummary') + '\n' +
    `var breakupSummary = {
      dates: ['2026-10-01', '2026-11-01', '2026-12-01'],
      net_worth: { Total: { values: [377.96, 371.52, 389.94] } },
      new_investment: { 'Total Investment': { values: [2.00, 2.00, 2.43] } }
    };
    var _getCurrentMonthLiveOverlay = () => null;`,
    sb
  );

  // Select Dec 2026 ONLY (startIndex = 2, endIndex = 2)
  sb.renderMonthlySummary(1, 2, 2);
  const html = sb._els['monthly-summary-cards'].innerHTML;
  assert(html.includes('+₹18.42 L'), `Expected NW Change +₹18.42 L, got:\n${html}`);
  assert(html.includes('+4.96%'), 'Expected NW Change % +4.96%');
  assert(html.includes('+₹2.43 L'), 'Expected New Investments +₹2.43 L');
  assert(html.includes('+₹15.99 L'), 'Expected Market Returns +₹15.99 L');
  assert(html.includes('+4.30%'), 'Expected Market Returns % +4.30%');
  assert(html.includes('₹389.94 L'), 'Expected Current Net Worth ₹389.94 L');
  assert(!html.includes('₹-'), 'Must use proper minus sign (−₹), never ₹-');

  // All Time (startIndex = 0, endIndex = 2) must NOT double-count index 0 newInvestment
  sb.renderMonthlySummary(3, 0, 2);
  const allHtml = sb._els['monthly-summary-cards'].innerHTML;
  // Opening = 377.96, Closing = 389.94 -> Change = +11.98 L, New Inv = 2.00 + 2.43 = +4.43 L, Return = +7.55 L
  assert(allHtml.includes('+₹11.98 L'), 'All-time NW change should be +11.98 L');
  assert(allHtml.includes('+₹4.43 L'), 'All-time New Inv should exclude index 0 (4.43 L, not 6.43 L)');
  assert(allHtml.includes('+₹7.55 L'), 'All-time Market Return should be +7.55 L');
});

test('buildHeatmapData defaults to Market Return %, supports NW Change % toggle, and flags only current month as Live', () => {
  const sb = makeSandbox();
  vm.runInContext(
    extractFn(ledgerJs, 'localDateStr') + '\n' +
    extractFn(appJs, '_fmtSignedLakhs') + '\n' +
    extractFn(appJs, '_getMonthlySeriesWithLiveOverlay') + '\n' +
    extractFn(appJs, '_snapshotPeriodYM') + '\n' +
    extractFn(appJs, 'buildHeatmapData') + '\n' +
    `var _heatmapMetric = 'mkt';
     var heatmapMonthData = [];
     var breakupSummary = {
       dates: ['2026-10-01', '2026-11-01', '2026-12-01'],
       net_worth: { Total: { values: [377.96, 371.52, 389.94] } },
       new_investment: { 'Total Investment': { values: [2.00, 2.00, 2.43] } }
     };
     var _getCurrentMonthLiveOverlay = () => null;`,
    sb
  );

  sb.buildHeatmapData();
  const decSnap = sb.heatmapMonthData[2];
  assert.strictEqual(decSnap.isLive, false, 'Past month must not be marked Live');
  assert(!decSnap.label.includes('Live'), 'Past month label must not say Live');
  // 2026-11-01 → 2026-12-01 spans November 2026, so its midpoint label is Nov 2026
  assert.strictEqual(decSnap.label, 'Nov 2026', 'Month-open snapshot 2026-11-01→2026-12-01 should label Nov 2026');
  assert.strictEqual(decSnap.snapshotDate, '2026-12-01');
  assert(Math.abs(decSnap.mktRetPct - ((18.42 - 2.43) / 371.52) * 100) < 0.01, 'Market Return % should be ~4.30%');
  assert(Math.abs(decSnap.nwChangePct - (18.42 / 371.52) * 100) < 0.01, 'NW Change % should be ~4.96%');
  assert.strictEqual(decSnap.change, decSnap.mktRetPct, 'Default metric should be Market Return %');

  sb._heatmapMetric = 'nw';
  sb.buildHeatmapData();
  assert.strictEqual(sb.heatmapMonthData[2].change, sb.heatmapMonthData[2].nwChangePct, 'NW metric should match nwChangePct');
});

test('rebuildBreakupFromLedger buckets transactions into (prevDate, dates[i]] for month-open snapshots', () => {
  const sb = makeSandbox({
    isGoldHolding: (h) => String(h.instrument || '').startsWith('SGB') || h.instrument === 'GOLDBEES',
    buildPortfolioSummary: (b) => b,
    latestEquity: [{ instrument: 'GOLDBEES' }],
    latestMf: [],
  });
  vm.runInContext(
    ledgerJs + '\n' +
    `frozenBase = { baseDate: '2026-12-01', eraStart: '2026-05-01', equity: [{ instrument: 'GOLDBEES' }], mf: [] };
     transactions = [
       { id: 't1', date: '2026-10-05', assetClass: 'stock', instrument: 'GOLDBEES', type: 'buy', qty: 427, price: 121, amount: 51676, folded: true },
       { id: 't2', date: '2026-12-07', assetClass: 'stock', instrument: 'GOLDBEES', type: 'buy', qty: 438, price: 102.8, amount: 45049, folded: false }
     ];
     balances = [];`,
    sb
  );
  const mk = (vals) => ({ label: '', values: vals.slice() });
  sb.breakupSummary = {
    dates: ['2026-05-01', '2026-10-01', '2026-11-01', '2026-12-01'],
    net_worth: {
      'Stocks (Equity)': { label: 'Stocks', values: [65, 66, 66, 73] },
      'Mutual Funds (Equity)': { label: 'Mutual Funds', values: [175, 177, 172, 179] },
      'Gold (Gold)': { label: 'Gold', values: [5.19, 5.67, 5.76, 5.78] },
      'NPS E (Equity)': { label: 'NPS E', values: [12, 12, 12, 13] },
      'NPS C (Debt)': { label: 'NPS C', values: [2, 2, 2, 2] },
      'NPS G (Debt)': { label: 'NPS G', values: [3, 3, 3, 3] },
      'PF (Debt)': { label: 'PF', values: [48, 50, 51, 51] },
      'PPF (Debt)': { label: 'PPF', values: [35, 35, 35, 35] },
      'Bonds (Debt)': { label: 'Bonds', values: [0.31, 0.31, 0.31, 0.31] },
      'Cash (Liquid)': { label: 'Cash', values: [0, 0, 0, 0] },
      'Crypto (Alternate)': { label: 'Crypto', values: [0, 0, 0, 0] },
      'Real Estate (Property)': { label: 'Real Estate', values: [36.48, 130.64, 130.64, 130.64] },
      'Home Loan (Liability)': { label: 'Home Loan', values: [-25.74, -106.90, -106.90, -106.90] },
      'Total': { label: 'Total', values: [356.24, 374.72, 370.81, 384.83] },
    },
    new_investment: {
      'Stocks (Equity)': { label: 'Stocks', values: [0, 0, 0, 0] },
      'Mutual Funds (Equity)': { label: 'Mutual Funds', values: [0, 0, 0, 0] },
      'Gold (Gold)': { label: 'Gold', values: [0, 0, 0, 0] },
      'NPS E (Equity)': { label: 'NPS E', values: [0, 0, 0, 0] },
      'NPS C (Debt)': { label: 'NPS C', values: [0, 0, 0, 0] },
      'NPS G (Debt)': { label: 'NPS G', values: [0, 0, 0, 0] },
      'PF (Debt)': { label: 'PF', values: [0, 0, 0, 0] },
      'PPF (Debt)': { label: 'PPF', values: [0, 0, 0, 0] },
      'Bonds (Debt)': { label: 'Bonds', values: [0, 0, 0, 0] },
      'Cash (Liquid)': { label: 'Cash', values: [0, 0, 0, 0] },
      'Crypto (Alternate)': { label: 'Crypto', values: [0, 0, 0, 0] },
      'Real Estate (Property)': { label: 'Real Estate', values: [0, 0, 0, 0] },
      'Home Loan (Liability)': { label: 'Home Loan', values: [0, 0, 0, 0] },
      'Total Investment': { label: 'Total Investment', values: [0, 0, 0, 0] },
    },
    contribution: {},
    net_change: { 'Total Change': mk([0, 0, 0, 0]) },
    returns: { 'Total Growth': mk([0, 0, 0, 0]), 'Gold (Gold)': { label: 'Gold', values: [0, 0, 0, 0] } },
    net_cashflows: { 'Total Change': mk([0, 0, 0, 0]) },
    pct_returns: { 'Total Return %': mk([0, 0, 0, 0]) },
    xirr: { 'Average': mk([0, 0, 0, 0]) },
  };
  sb.rebuildBreakupFromLedger();
  const gInv = sb.breakupSummary.new_investment['Gold (Gold)'].values;
  // 2026-10-05 belongs in 2026-11-01 (index 2), NOT 2026-10-01 (index 1)
  assert.strictEqual(gInv[1], 0, 'Oct 5 buy must NOT enter Oct 1 snapshot');
  assert.strictEqual(Number(gInv[2].toFixed(4)), 0.5168, 'Oct 5 buy must enter Nov 1 snapshot');
  // 2026-12-07 is after 2026-12-01, so it must stay unbucketed (live period), NOT in Dec 1 (index 3)
  assert.strictEqual(gInv[3], 0, 'Dec 7 buy must NOT enter Dec 1 snapshot');
});

test('MAT (12M) bucket spans exactly 12 months even with 1st-of-month date format', () => {
  const sb = makeSandbox();
  const dates = [];
  const nwVals = [];
  const invVals = [];
  for (let m = 0; m < 15; m++) {
    const yr = 2025 + Math.floor((m + 9) / 12);
    const mo = ((m + 9) % 12) + 1;
    dates.push(`${yr}-${String(mo).padStart(2, '0')}-01`);
    nwVals.push(100 + m * 10);
    invVals.push(2);
  }
  sb.breakupSummary = {
    dates,
    net_worth: { Total: { values: nwVals } },
    new_investment: { 'Total Investment': { values: invVals } },
  };
  vm.runInContext(
    extractFn(ledgerJs, 'localDateStr') + '\n' +
    extractFn(appJs, '_snapshotPeriodYM') + '\n' +
    extractFn(appJs, '_patchCurrentBucketFromLedger') + '\n' +
    extractFn(appJs, '_buildPeriodBuckets'),
    sb
  );
  const mat = sb._buildPeriodBuckets('MAT');
  const latest = mat[mat.length - 1];
  // Ending 2026-12-01 -> must open at 2025-12-01 (12 months), NOT 2025-11-01 (13 months)!
  assert.strictEqual(latest.closeDate, '2026-12-01');
  assert.strictEqual(latest.openDate, '2025-12-01');
});

test('Monthly, Quarterly, Half-Yearly, and Yearly buckets reconcile identically on month-open snapshots', () => {
  const sb = makeSandbox();
  // 2026-01-01 .. 2026-12-01 plus live 2027-01-02 (no Dec 31 close yet)
  const dates = [
    '2025-12-01',
    '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01',
    '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01',
  ];
  const nwVals  = [338, 340, 336, 334, 331, 358, 367, 369, 368, 387, 378, 374, 390];
  const invVals = [  1,   1,   1,   1,  12,   1,   1,   5,  -3,  11,   0.5, 2,   2.8];
  sb.breakupSummary = {
    dates,
    net_worth: { Total: { values: nwVals } },
    new_investment: { 'Total Investment': { values: invVals } },
  };
  sb.portfolioSummary = { total_net_worth_lakhs: 387.5 };
  vm.runInContext(
    extractFn(ledgerJs, 'localDateStr') + '\n' +
    extractFn(appJs, '_snapshotPeriodYM') + '\n' +
    extractFn(appJs, '_patchCurrentBucketFromLedger') + '\n' +
    extractFn(appJs, '_buildPeriodBuckets') + '\n' +
    `transactions = [{ date: '2026-12-10', type: 'buy', amount: 150000 }]; balances = [];`,
    sb
  );

  // Pin localDateStr() to 2027-01-02 (no arguments) for deterministic test behavior
  sb.localDateStr = (d) => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '2027-01-02';

  const M = sb._buildPeriodBuckets('M');
  const Q = sb._buildPeriodBuckets('Q');
  const H = sb._buildPeriodBuckets('H');
  const Y = sb._buildPeriodBuckets('Y');

  const byLbl = (arr, lbl) => arr.find(b => b.label === lbl);
  const sum = (arr, f) => arr.reduce((s, x) => s + x[f], 0);

  const q4 = byLbl(Q, '2026 Q4');
  const h2 = byLbl(H, '2026 H2');
  const h1 = byLbl(H, '2026 H1');
  const y26 = byLbl(Y, '2026');
  const dec = byLbl(M, '2026-12');
  assert.ok(dec && q4 && h2 && h1 && y26, 'All 2026 buckets must exist (including live Dec 2026)');
  assert.ok(!byLbl(H, '2027 H1'), 'Dec 2026 live must NOT create a bogus 2027 H1 bucket');
  assert.ok(!byLbl(Q, '2027 Q1'), 'Dec 2026 live must NOT create a bogus 2027 Q1 bucket');
  assert.ok(!byLbl(Y, '2027'), 'Dec 2026 live must NOT create a bogus 2027 bucket');

  const q4Months = ['2026-10', '2026-11', '2026-12'].map(k => byLbl(M, k));
  assert.strictEqual(Number(sum(q4Months, 'deltaNW').toFixed(4)), Number(q4.deltaNW.toFixed(4)));
  assert.strictEqual(Number(sum(q4Months, 'newInv').toFixed(4)), Number(q4.newInv.toFixed(4)));
  assert.strictEqual(Number(sum(q4Months, 'mktRet').toFixed(4)), Number(q4.mktRet.toFixed(4)));

  const h2Quarters = ['2026 Q3', '2026 Q4'].map(k => byLbl(Q, k));
  assert.strictEqual(Number(sum(h2Quarters, 'deltaNW').toFixed(4)), Number(h2.deltaNW.toFixed(4)));
  assert.strictEqual(Number(sum(h2Quarters, 'newInv').toFixed(4)), Number(h2.newInv.toFixed(4)));
  assert.strictEqual(Number(sum(h2Quarters, 'mktRet').toFixed(4)), Number(h2.mktRet.toFixed(4)));

  assert.strictEqual(Number((h1.deltaNW + h2.deltaNW).toFixed(4)), Number(y26.deltaNW.toFixed(4)));
  assert.strictEqual(Number((h1.newInv + h2.newInv).toFixed(4)), Number(y26.newInv.toFixed(4)));
  assert.strictEqual(Number((h1.mktRet + h2.mktRet).toFixed(4)), Number(y26.mktRet.toFixed(4)));
});

test('fullOnly excludes incomplete Q/H/Y/M periods while _buildPartialComparisons compares like-to-like k-month slices', () => {
  const sb = makeSandbox();
  // 2025-01-01 .. 2026-12-01 (last closed month is Nov 2026: Q4 has 2/3M, H2 has 5/6M, 2026 has 11/12M)
  const dates = [];
  const nwVals = [];
  const invVals = [];
  for (let m = 0; m < 24; m++) {
    const yr = 2025 + Math.floor(m / 12);
    const mo = (m % 12) + 1;
    dates.push(`${yr}-${String(mo).padStart(2, '0')}-01`);
    nwVals.push(200 + m * 5);
    invVals.push(2);
  }
  sb.breakupSummary = {
    dates,
    net_worth: { Total: { values: nwVals } },
    new_investment: { 'Total Investment': { values: invVals } },
  };
  sb.portfolioSummary = { total_net_worth_lakhs: 317 };
  sb.localDateStr = (d) => d
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : '2026-12-10';
  vm.runInContext(
    extractFn(appJs, '_snapshotPeriodYM') + '\n' +
    extractFn(appJs, '_patchCurrentBucketFromLedger') + '\n' +
    extractFn(appJs, '_buildPeriodBuckets') + '\n' +
    extractFn(appJs, '_buildCustomPeriodOptions') + '\n' +
    extractFn(appJs, '_computeCustomRangeBucket') + '\n' +
    extractFn(appJs, '_buildPartialComparisons') + '\n' +
    `transactions = []; balances = [];`,
    sb
  );

  // Full-only tabs must exclude incomplete 2026 Q4 (2/3M), 2026 H2 (5/6M), and 2026 (11/12M)
  const qFull = sb._buildPeriodBuckets('Q', { fullOnly: true });
  const hFull = sb._buildPeriodBuckets('H', { fullOnly: true });
  const yFull = sb._buildPeriodBuckets('Y', { fullOnly: true });
  assert.strictEqual(qFull[qFull.length - 1].label, '2026 Q3', 'Full Q must end at 2026 Q3');
  assert.strictEqual(hFull[hFull.length - 1].label, '2026 H1', 'Full H must end at 2026 H1');
  assert.strictEqual(yFull[yFull.length - 1].label, '2025', 'Full Y must end at 2025');

  // Partial section must contain live MTD + like-to-like 2M QTD, 5M HTD, 11M YTD!
  const partials = sb._buildPartialComparisons();
  const mtd = partials.find(c => c.kind === 'MTD');
  const qtdPrev = partials.find(c => c.kind === 'QTD' && c.bName === '2026 Q3 (2M)');
  const qtdLy = partials.find(c => c.kind === 'QTD' && c.bName === '2025 Q4 (2M)');
  const htdPrev = partials.find(c => c.kind === 'HTD' && c.bName === '2026 H1 (5M)');
  const ytdLy = partials.find(c => c.kind === 'YTD' && c.bName === '2025 (11M)');
  assert.ok(mtd && mtd.b === null, 'Live partial month shown standalone');
  assert.ok(qtdPrev && qtdPrev.a.monthCount === 2 && qtdPrev.b.monthCount === 2, 'QTD compares 2M vs 2M');
  assert.ok(qtdLy && qtdLy.a.monthCount === 2 && qtdLy.b.monthCount === 2, 'QTD compares 2M vs LY 2M');
  assert.ok(htdPrev && htdPrev.a.monthCount === 5 && htdPrev.b.monthCount === 5, 'HTD compares 5M vs 5M');
  assert.ok(ytdLy && ytdLy.a.monthCount === 11 && ytdLy.b.monthCount === 11, 'YTD compares 11M vs 11M');

  // Custom range bucket identity check
  const opts = sb._buildCustomPeriodOptions();
  const range = sb._computeCustomRangeBucket(opts, 0, 5);
  assert.strictEqual(range.monthCount, 6);
  assert.strictEqual(Number((range.deltaNW - range.newInv).toFixed(4)), Number(range.mktRet.toFixed(4)));
  assert.strictEqual(range.steps.length, 7); // Start + 6 monthly steps
  assert.strictEqual(range.steps[0].index, 100);
});

test('index.html exposes Heatmap metric toggle, Custom period tab, Partial section, and tickerOf preserves REIT -RR suffix', () => {
  assert(indexHtml.includes('id="heatmap-metric-mkt"'), 'Heatmap Market Return % toggle exists');
  assert(indexHtml.includes('id="heatmap-metric-nw"'), 'Heatmap NW Change % toggle exists');
  assert(indexHtml.includes('id="periodic-baseline-note"'), 'Periodic baseline note exists');
  assert(indexHtml.includes('data-gran="CUSTOM"'), 'Custom period tab exists');
  assert(indexHtml.includes('id="periodic-custom-controls"'), 'Custom period controls container exists');
  assert(indexHtml.includes('id="periodic-partial-section"'), 'Dedicated Partial section exists');
  assert(!appJs.includes(".replace(/-RR$/, '') + '.NS'"), 'Must not strip -RR suffix from NSE REIT tickers');
});

console.log(`\n${passed} periodic-and-mtd tests passed`);
