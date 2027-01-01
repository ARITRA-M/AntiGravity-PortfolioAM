// Tests for Real Estate installment and Home Loan schedule tracking
// Run: node tests/re-loan-schedule.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const lsStorage = {};
const sandbox = {
  console,
  window: {},
  localStorage: {
    getItem: (k) => lsStorage[k] || null,
    setItem: (k, v) => { lsStorage[k] = String(v); },
    removeItem: (k) => { delete lsStorage[k]; }
  },
  document: {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  },
  Chart: function() { return { destroy: () => {} }; },
  breakupSummary: {
    dates: ['2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30'],
    net_worth: {
      'Real Estate (Property)': { values: [10.50, 36.48, 36.48, 130.64, 130.64, 130.64] },
      'Home Loan (Liability)': { values: [0.00, -25.74, -25.74, -116.90, -106.90, -106.90] }
    },
    new_investment: {
      'Real Estate (Property)': { values: [10.50, 0.24, 0.00, 0.90, 0.00, 0.00] },
      'Home Loan (Liability)': { values: [0.00, 0.00, 0.00, 2.10, 10.00, 0.00] }
    }
  },
  balances: [],
  transactions: []
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);

// Load ledger.js
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'ledger.js'), 'utf8'), sandbox);

// Extract and run _getDynamicHomeLoanSchedule logic
const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

// Helper to evaluate schedule inside sandbox
function evalSchedule(mockPropLakhs, mockLoanLakhs, customBalances) {
  sandbox.balances = customBalances || [];
  sandbox._liveOpaqueLakhs = (comp) => {
    if (comp === 'RE-PROP') return mockPropLakhs;
    if (comp === 'LOAN-HOME') return mockLoanLakhs;
    return 0;
  };
  return vm.runInContext(`(${appJs.match(/function _getDynamicHomeLoanSchedule\(\) \{[\s\S]*?\n\}/)[0]})()`, sandbox);
}

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.stack || e.message); process.exitCode = 1; }
}

test('September baseline matches historical snapshot values', () => {
  const sched = evalSchedule(130.64, -106.90, []);
  const sep = sched.find(r => r.period === 'Sep 2026');
  assert(sep, 'September row exists');
  assert.strictEqual(sep.propVal, 130.64);
  assert.strictEqual(sep.loanVal, 106.90);
  assert.strictEqual(sep.disbursedBank, 119.00);
  assert.strictEqual(sep.disbursedSelf, 11.64);
  assert.strictEqual(sep.repaymentSelf, 12.10);
  assert.strictEqual(sep.equity, 23.74);
});

test('Current period installment with bank disbursement updates Disbursed Bank and preserves Disbursed Self', () => {
  // Installment demand: Gross Property reaches 148.63 L (+17.99 L demand).
  // Loan Liability becomes -124.90 L (bank disbursed 18.00 L).
  // User tried to update loan balance to -124.90 L.
  const sched = evalSchedule(148.63, -124.90, [
    { component: 'RE-PROP', date: '2026-10-15', value: 14863000, contribution: 0 },
    { component: 'LOAN-HOME', date: '2026-10-15', value: -12490000, contribution: 0, interest: 64000 }
  ]);
  const curr = sched.find(r => r.period === 'Current');
  assert(curr, 'Current row exists');
  assert.strictEqual(curr.propVal, 148.63);
  assert.strictEqual(curr.loanVal, 124.90);
  // Total Disbursed Bank should be 119.00 + 18.00 = 137.00 L
  assert.strictEqual(curr.disbursedBank, 137.00);
  // Total Disbursed Self should remain ~11.63 L, NOT inflated to 29.63 L
  assert.strictEqual(Number(curr.disbursedSelf.toFixed(2)), 11.63);
  // Repayment Self should remain 12.10 L, NOT dropping to negative or 0
  assert.strictEqual(curr.repaymentSelf, 12.10);
  // Net Equity should be 148.63 - 124.90 = +23.73 L
  assert.strictEqual(Number(curr.equity.toFixed(2)), 23.73);
});

test('Negative LOAN-HOME contribution legacy workaround is sanitized and does not corrupt repayment', () => {
  // If user previously entered -1800000 contribution trying to force negative balance
  const sched = evalSchedule(148.63, -124.90, [
    { component: 'LOAN-HOME', date: '2026-10-15', value: -12490000, contribution: -1800000, interest: 64000 }
  ]);
  const curr = sched.find(r => r.period === 'Current');
  assert(curr, 'Current row exists');
  assert.strictEqual(curr.disbursedBank, 137.00);
  assert.strictEqual(curr.repaymentSelf, 12.10);
});

test('Subsequent partial self and partial bank payment correctly splits equity and disbursements', () => {
  // Future milestone: Gross Property becomes 158.63 L (+10 L demand).
  // Bank disbursed 8 L (Loan becomes 132.90 L).
  // Self paid 2 L.
  const sched = evalSchedule(158.63, -132.90, [
    { component: 'RE-PROP', date: '2026-11-15', value: 15863000, contribution: 200000 },
    { component: 'LOAN-HOME', date: '2026-11-15', value: -13290000, contribution: 0, interest: 64000 }
  ]);
  const curr = sched.find(r => r.period === 'Current');
  assert(curr, 'Current row exists');
  assert.strictEqual(curr.disbursedBank, 145.00); // 137 + 8
  assert.strictEqual(Number(curr.disbursedSelf.toFixed(2)), 13.63); // 11.63 + 2
  assert.strictEqual(Number(curr.equity.toFixed(2)), 25.73); // 23.73 + 2
});

test('Indian numbering and currency formatting helpers format properly with Indian commas and Lakhs', () => {
  vm.runInContext(appJs.match(/function parseIndianNumber[\s\S]*?\n\}/)[0], sandbox);
  vm.runInContext(appJs.match(/function formatIndianNumber[\s\S]*?\n\}/)[0], sandbox);
  vm.runInContext(appJs.match(/function formatIndianCurrency[\s\S]*?\n\}/)[0], sandbox);

  // parseIndianNumber
  assert.strictEqual(sandbox.parseIndianNumber('18,16,712'), 1816712);
  assert.strictEqual(sandbox.parseIndianNumber('₹ 2,01,857'), 201857);
  assert.strictEqual(sandbox.parseIndianNumber('-75,00,000'), -7500000);
  assert.strictEqual(sandbox.parseIndianNumber(''), 0);
  assert.strictEqual(sandbox.parseIndianNumber(null), 0);
  assert.strictEqual(sandbox.parseIndianNumber(12345), 12345);

  // formatIndianNumber
  assert.strictEqual(sandbox.formatIndianNumber(1816712), '18,16,712');
  assert.strictEqual(sandbox.formatIndianNumber(201857), '2,01,857');
  assert.strictEqual(sandbox.formatIndianNumber(0), '0');

  // formatIndianCurrency
  assert.strictEqual(sandbox.formatIndianCurrency(1816712), '₹18.17 L (₹18,16,712)');
  assert.strictEqual(sandbox.formatIndianCurrency(201857), '₹2.02 L (₹2,01,857)');
  assert.strictEqual(sandbox.formatIndianCurrency(15082569), '₹150.83 L (₹1,50,82,569)');
  assert.strictEqual(sandbox.formatIndianCurrency(-7500000), '-₹75.00 L (-₹75,00,000)');

  // Auto-calculation of installment demand and gross property
  const prevValue = 13064000;
  const bank = sandbox.parseIndianNumber('18,16,712');
  const self = sandbox.parseIndianNumber('2,01,857');
  const demand = bank + self;
  const grossProperty = prevValue + demand;
  assert.strictEqual(demand, 2018569);
  assert.strictEqual(grossProperty, 15082569);
  assert.strictEqual(sandbox.formatIndianCurrency(demand), '₹20.19 L (₹20,18,569)');
  assert.strictEqual(sandbox.formatIndianCurrency(grossProperty), '₹150.83 L (₹1,50,82,569)');
});

test('Loan interest is excluded from New Investment in historical and live ledger calculations', () => {
  assert.strictEqual(sandbox.getHistoricalLoanHomeNewInv('2026-04-02'), 0);
  assert.strictEqual(sandbox.getHistoricalLoanHomeNewInv('2026-05-01'), 0);
  assert.strictEqual(sandbox.getHistoricalLoanHomeNewInv('2026-06-01'), 0);
  assert.strictEqual(sandbox.getHistoricalLoanHomeNewInv('2026-07-01'), 2.10);

  // Full breakupSummary rebuild excludes LOAN-HOME interest from Total Investment
  // Snapshot-date bucketing: 2026-08-05 and 2026-08-31 fall AFTER 2026-08-02, so they
  // enter the 2026-09-01 snapshot (not 2026-08-02).
  const dates = ['2026-05-01', '2026-06-01', '2026-07-01', '2026-08-31', '2026-12-01'];
  const mkSeries = (label, vals) => ({ label, values: vals.slice() });
  vm.runInContext(`
    frozenBase = { baseDate: '2026-05-01', eraStart: '2026-05-01', equity: [], mf: [] };
    transactions = [];
    balances = [
      { id: 'b1', date: '2026-08-05', component: 'LOAN-HOME', value: -10690000, contribution: 1000000, interest: 0 },
      { id: 'b2', date: '2026-08-31', component: 'LOAN-HOME', value: -10690000, contribution: 0, interest: 66490 },
      { id: 'b3', date: '2026-12-01', component: 'LOAN-HOME', value: -10690000, contribution: 0, interest: 76992 }
    ];
  `, sandbox);
  sandbox.latestEquity = [];
  sandbox.latestMf = [];
  sandbox.breakupSummary = {
    dates,
    net_worth: {
      'Stocks (Equity)': mkSeries('Stocks', [100, 100, 100, 100, 100]),
      'Mutual Funds (Equity)': mkSeries('Mutual Funds', [50, 50, 50, 50, 50]),
      'Gold (Gold)': mkSeries('Gold', [0, 0, 0, 0, 0]),
      'NPS E (Equity)': mkSeries('NPS E', [0, 0, 0, 0, 0]),
      'NPS C (Debt)': mkSeries('NPS C', [0, 0, 0, 0, 0]),
      'NPS G (Debt)': mkSeries('NPS G', [0, 0, 0, 0, 0]),
      'PF (Debt)': mkSeries('PF', [0, 0, 0, 0, 0]),
      'PPF (Debt)': mkSeries('PPF', [0, 0, 0, 0, 0]),
      'Bonds (Debt)': mkSeries('Bonds', [0, 0, 0, 0, 0]),
      'Cash (Liquid)': mkSeries('Cash', [0, 0, 0, 0, 0]),
      'Crypto (Alternate)': mkSeries('Crypto', [0, 0, 0, 0, 0]),
      'Real Estate (Property)': mkSeries('Real Estate', [36.48, 36.48, 130.64, 130.64, 130.64]),
      'Home Loan (Liability)': mkSeries('Home Loan', [-25.74, -25.74, -116.90, -106.90, -106.90]),
      'Total': mkSeries('Total', [160.74, 160.74, 163.74, 173.74, 173.74])
    },
    new_investment: {
      'Stocks (Equity)': mkSeries('Stocks', [0, 0, 0, 0, 0]),
      'Mutual Funds (Equity)': mkSeries('Mutual Funds', [0, 0, 0, 0, 0]),
      'Gold (Gold)': mkSeries('Gold', [0, 0, 0, 0, 0]),
      'NPS E (Equity)': mkSeries('NPS E', [0, 0, 0, 0, 0]),
      'NPS C (Debt)': mkSeries('NPS C', [0, 0, 0, 0, 0]),
      'NPS G (Debt)': mkSeries('NPS G', [0, 0, 0, 0, 0]),
      'PF (Debt)': mkSeries('PF', [0, 0, 0, 0, 0]),
      'PPF (Debt)': mkSeries('PPF', [0, 0, 0, 0, 0]),
      'Bonds (Debt)': mkSeries('Bonds', [0, 0, 0, 0, 0]),
      'Cash (Liquid)': mkSeries('Cash', [0, 0, 0, 0, 0]),
      'Crypto (Alternate)': mkSeries('Crypto', [0, 0, 0, 0, 0]),
      'Real Estate (Property)': mkSeries('Real Estate', [0.24, 0, 0.90, 0, 0]),
      'Home Loan (Liability)': mkSeries('Home Loan', [0, 0, 0, 0, 0]),
      'Total Investment': mkSeries('Total Investment', [0, 0, 0, 0, 0])
    },
    contribution: {},
    net_change: { 'Total Change': mkSeries('Total Change', [0, 0, 0, 0, 0]) },
    returns: { 'Total Growth': mkSeries('Total Growth', [0, 0, 0, 0, 0]) },
    net_cashflows: { 'Total Change': mkSeries('Total Change', [0, 0, 0, 0, 0]) },
    pct_returns: { 'Total Return %': mkSeries('Total Return %', [0, 0, 0, 0, 0]) },
    xirr: { 'Average': mkSeries('Average', [0, 0, 0, 0, 0]) }
  };

  sandbox.rebuildBreakupFromLedger();
  // Jun 2026: 0 principal (0.17 interest excluded)
  assert.strictEqual(sandbox.breakupSummary.new_investment['Home Loan (Liability)'].values[1], 0);
  // Jul 2026: 2.10 principal (0.73 interest excluded), +0.90 RE self = 3.00 total
  assert.strictEqual(sandbox.breakupSummary.new_investment['Home Loan (Liability)'].values[2], 2.1);
  assert.strictEqual(sandbox.breakupSummary.new_investment['Total Investment'].values[2], 3.0);
  // Aug 2026: 10.00 principal only (0.6649 interest excluded)
  assert.strictEqual(sandbox.breakupSummary.new_investment['Home Loan (Liability)'].values[3], 10);
  assert.strictEqual(sandbox.breakupSummary.new_investment['Total Investment'].values[3], 10);
  // Dec 2026: 0 principal (0.76992 interest excluded)
  assert.strictEqual(sandbox.breakupSummary.new_investment['Home Loan (Liability)'].values[4], 0);
  assert.strictEqual(sandbox.breakupSummary.new_investment['Total Investment'].values[4], 0);
  // getLoanInterestForCol still captures interest accurately for return/XIRR offset
  assert.strictEqual(Number(sandbox.getLoanInterestForCol(4, dates).toFixed(5)), 0.76992);
});

test('Growth & Benchmark live overlay matches Periodic Performance CM* values', () => {
  const localToday = sandbox.localDateStr();
  const ym = localToday.slice(0, 7);
  const prevYmDate = '2026-11-01';
  const curMonthDate = ym + '-01';
  sandbox.breakupSummary = {
    dates: [prevYmDate, curMonthDate],
    net_worth: {
      'Stocks (Equity)': { label: 'Stocks', values: [100, 105] },
      'Mutual Funds (Equity)': { label: 'Mutual Funds', values: [50, 52] },
      'Total': { label: 'Total', values: [371.52, 389.63] }
    },
    new_investment: {
      'Stocks (Equity)': { label: 'Stocks', values: [1, 1] },
      'Mutual Funds (Equity)': { label: 'Mutual Funds', values: [1, 1.12] },
      'Total Investment': { label: 'Total Investment', values: [2.20, 2.12] }
    }
  };
  sandbox.portfolioSummary = { total_net_worth_lakhs: 390.37, cumulative_investment_history: [2.20, 4.32] };
  vm.runInContext(`
    transactions = [];
    balances = [{ id: 'li1', date: '${curMonthDate}', component: 'LOAN-HOME', value: -12489339, contribution: 0, interest: 76992 }];
  `, sandbox);

  const fnMatch = appJs.match(/function _getCurrentMonthLiveOverlay\(\) \{[\s\S]*?\n\}/);
  const ymMatch = appJs.match(/function _snapshotPeriodYM\([\s\S]*?\n\}/);
  const patchMatch = appJs.match(/function _patchCurrentBucketFromLedger[\s\S]*?\n\}/);
  const buildMatch = appJs.match(/function _buildPeriodBuckets[\s\S]*?\n\}/);
  const helperMatch = appJs.match(/function _computeLiveNetWorthComponents\(\) \{[\s\S]*?\n\}/);
  sandbox.latestEquity = [];
  sandbox.latestMf = [];
  sandbox._liveOpaqueLakhs = () => 0;
  sandbox.isGoldHolding = () => false;
  vm.runInContext(helperMatch[0], sandbox);
  vm.runInContext(ymMatch[0], sandbox);
  vm.runInContext(fnMatch[0], sandbox);
  vm.runInContext(patchMatch[0], sandbox);
  vm.runInContext(buildMatch[0], sandbox);

  const overlay = sandbox._getCurrentMonthLiveOverlay();
  const buckets = sandbox._buildPeriodBuckets('M');
  const cm = buckets[buckets.length - 1];
  assert.ok(overlay, 'current month live overlay should be active');
  assert.strictEqual(Number(overlay.closeNW.toFixed(2)), Number(cm.closeNW.toFixed(2)));
  assert.strictEqual(Number(overlay.deltaNW.toFixed(2)), Number(cm.deltaNW.toFixed(2)));
  assert.strictEqual(Number(overlay.newInv.toFixed(2)), Number(cm.newInv.toFixed(2)));
  assert.strictEqual(Number(overlay.mktRet.toFixed(2)), Number(cm.mktRet.toFixed(2)));
});

console.log(`\n${passed} re-loan-schedule tests passed`);

