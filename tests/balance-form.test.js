// Comprehensive tests for Balance Form: PPF withdrawal/edit, Home Loan prepay/EMI/disbursal/balance,
// same-day chaining, RE-PROP sync safety, NPS validation, and closeMonth aggregation.
// Run: node tests/balance-form.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const ledgerJs = fs.readFileSync(path.join(__dirname, '..', 'js', 'ledger.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractSlice(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  const e = src.indexOf(endMarker, s);
  if (s === -1 || e === -1) throw new Error(`Could not extract ${startMarker} .. ${endMarker}`);
  return src.slice(s, e);
}

function makeEl(id, initial = {}) {
  const classes = new Set();
  const attrs = {};
  return {
    id,
    value: initial.value ?? '',
    textContent: initial.textContent ?? '',
    innerHTML: initial.innerHTML ?? '',
    checked: !!initial.checked,
    readOnly: !!initial.readOnly,
    style: { display: initial.display ?? '' },
    dataset: {},
    focused: false,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
        else if (force) classes.add(c);
        else classes.delete(c);
      },
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] ?? null,
    focus() { this.focused = true; },
    reset() {
      // Simulate form.reset()
      if (resetTargets[id]) resetTargets[id]();
    },
    scrollIntoView() {},
  };
}

let resetTargets = {};

function createHarness(initialBalances = [], confirmFn = () => true) {
  const els = {};
  const ids = [
    'bal-form', 'bal-edit-id', 'bal-value', 'bal-action', 'bal-component', 'bal-date',
    'bal-std-action-toggle', 'bal-action-add', 'bal-action-withdraw',
    'bal-loan-action-toggle', 'bal-action-emi', 'bal-action-prepay', 'bal-action-disbursement', 'bal-action-balance',
    'bal-exit-all-wrap', 'bal-exit-all',
    'bal-prop-payments-row', 'bal-prop-bank-wrap', 'bal-prop-bank', 'bal-prop-bank-hint',
    'bal-prop-self-wrap', 'bal-prop-self', 'bal-prop-self-hint',
    'bal-loan-disb-row', 'bal-disbursement-wrap', 'bal-disbursement', 'bal-disbursement-hint',
    'bal-standard-row', 'bal-contrib-wrap', 'bal-contrib-label', 'bal-contribution', 'bal-contrib-hint',
    'bal-interest-wrap', 'bal-interest-label', 'bal-interest', 'bal-interest-hint',
    'bal-prop-demand-row', 'bal-milestone-display', 'bal-milestone',
    'bal-prev-wrap', 'bal-prev-value',
    'bal-value-computed-wrap', 'bal-value-computed-label', 'bal-value-display',
    'bal-value-input-wrap', 'bal-value-input-label', 'bal-value-input', 'bal-value-input-hint',
    'bal-re-loan-summary', 'bal-form-error', 'bal-note', 'bal-submit-btn', 'bal-cancel-btn',
  ];
  ids.forEach(id => { els[id] = makeEl(id); });
  els['bal-component'].value = 'NPS-E';
  els['bal-date'].value = '2026-12-21';
  els['bal-contribution'].value = '0';
  els['bal-interest'].value = '0';
  els['bal-disbursement'].value = '0';
  els['bal-prop-bank'].value = '0';
  els['bal-prop-self'].value = '0';
  els['bal-action'].value = 'add';
  els['bal-submit-btn'].textContent = 'Save Balance';

  resetTargets = {
    'bal-form': () => {
      els['bal-component'].value = 'NPS-E';
      els['bal-contribution'].value = '0';
      els['bal-interest'].value = '0';
      els['bal-disbursement'].value = '0';
      els['bal-prop-bank'].value = '0';
      els['bal-prop-self'].value = '0';
      els['bal-value-input'].value = '';
      els['bal-note'].value = '';
      els['bal-exit-all'].checked = false;
    },
  };

  const ls = {};
  const alerts = [];
  const confirms = [];
  const sandbox = {
    console,
    setTimeout: () => 0,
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
    alert: (m) => { alerts.push(m); },
    confirm: (m) => { confirms.push(m); return confirmFn(m); },
    switchTab: () => {},
    showButtonSuccess: () => {},
    refreshAfterLedgerChange: () => {
      sandbox.rebuildBreakupFromLedger();
    },
    isGoldHolding: () => false,
    buildPortfolioSummary: (b) => b,
    latestEquity: [],
    latestMf: [],
    breakupSummary: {
      dates: ['2026-05-01', '2026-08-01', '2026-12-01'],
      net_worth: {
        'Stocks (Equity)': { label: 'Stocks', values: [100, 100, 100] },
        'Mutual Funds (Equity)': { label: 'Mutual Funds', values: [50, 50, 50] },
        'Gold (Gold)': { label: 'Gold', values: [0, 0, 0] },
        'NPS E (Equity)': { label: 'NPS E', values: [10, 11, 12] },
        'NPS C (Debt)': { label: 'NPS C', values: [5, 5, 5] },
        'NPS G (Debt)': { label: 'NPS G', values: [5, 5, 5] },
        'PF (Debt)': { label: 'PF', values: [20, 21, 22] },
        'PPF (Debt)': { label: 'PPF', values: [25, 25, 25] }, // ₹25.00 L
        'Bonds (Debt)': { label: 'Bonds', values: [10, 10, 10] },
        'Cash (Liquid)': { label: 'Cash', values: [5, 5, 5] },
        'Crypto (Alternate)': { label: 'Crypto', values: [0, 0, 0] },
        'Real Estate (Property)': { label: 'Real Estate', values: [36.48, 130.64, 130.64] },
        'Home Loan (Liability)': { label: 'Home Loan', values: [-25.74, -106.90, -124.89339] },
        'Total': { label: 'Total', values: [240.74, 255.74, 237.74661] },
      },
      new_investment: {
        'Stocks (Equity)': { label: 'Stocks', values: [0, 0, 0] },
        'Mutual Funds (Equity)': { label: 'Mutual Funds', values: [0, 0, 0] },
        'Gold (Gold)': { label: 'Gold', values: [0, 0, 0] },
        'NPS E (Equity)': { label: 'NPS E', values: [0, 0, 0] },
        'NPS C (Debt)': { label: 'NPS C', values: [0, 0, 0] },
        'NPS G (Debt)': { label: 'NPS G', values: [0, 0, 0] },
        'PF (Debt)': { label: 'PF', values: [0, 0, 0] },
        'PPF (Debt)': { label: 'PPF', values: [0, 0, 0] },
        'Bonds (Debt)': { label: 'Bonds', values: [0, 0, 0] },
        'Cash (Liquid)': { label: 'Cash', values: [0, 0, 0] },
        'Crypto (Alternate)': { label: 'Crypto', values: [0, 0, 0] },
        'Real Estate (Property)': { label: 'Real Estate', values: [0.24, 0, 0] },
        'Home Loan (Liability)': { label: 'Home Loan', values: [0, 0, 0] },
        'Total Investment': { label: 'Total Investment', values: [0, 0, 0] },
      },
      contribution: {},
      net_change: { 'Total Change': { label: 'Total Change', values: [0, 0, 0] } },
      returns: { 'Total Growth': { label: 'Total Growth', values: [0, 0, 0] } },
      net_cashflows: { 'Total Change': { label: 'Total Change', values: [0, 0, 0] } },
      pct_returns: { 'Total Return %': { label: 'Total Return %', values: [0, 0, 0] } },
      xirr: { 'Average': { label: 'Average', values: [0, 0, 0] } },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(ledgerJs, sandbox);
  vm.runInContext(`
    frozenBase = { baseDate: '2026-05-01', eraStart: '2026-05-01', equity: [], mf: [] };
    transactions = [];
    balances = ${JSON.stringify(initialBalances)};
  `, sandbox);

  const formCode = extractSlice(appJs, '// Most recent known value for a component', '// Re-derive holdings from the ledger');
  const liveOpaqueCode = appJs.match(/function _liveOpaqueLakhs\(comp\) \{[\s\S]*?\n\}/)[0];
  const getLatestValCode = appJs.match(/function getLatestSectionValue\([\s\S]*?\n\}/)[0];
  const schedCode = appJs.match(/function _getDynamicHomeLoanSchedule\(\) \{[\s\S]*?\n\}/)[0];
  const liveCompCode = appJs.match(/function _computeLiveNetWorthComponents\(\) \{[\s\S]*?\n\}/)[0];

  vm.runInContext(getLatestValCode + '\n' + liveOpaqueCode + '\n' + liveCompCode + '\n' + schedCode + '\n' + formCode, sandbox);

  const fakeEvt = { preventDefault() {} };
  const submit = () => sandbox.handleBalSubmit(fakeEvt);
  const getBalances = () => vm.runInContext('balances', sandbox);

  return { sandbox, els, alerts, confirms, submit, getBalances };
}

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.stack || e.message); process.exitCode = 1; }
}

test('index.html exposes accessible action toggles for Withdraw and Home Loan Prepay', () => {
  assert(indexHtml.includes('id="bal-std-action-toggle"'), 'standard action toggle exists');
  assert(indexHtml.includes('id="bal-action-withdraw"'), 'explicit withdraw button exists');
  assert(indexHtml.includes('id="bal-loan-action-toggle"'), 'loan action toggle exists');
  assert(indexHtml.includes('id="bal-action-prepay"'), 'explicit loan prepay button exists');
  assert(indexHtml.includes('id="bal-form-error"'), 'inline form error region exists');
  assert(indexHtml.includes('inputmode="decimal"'), 'decimal inputmode used instead of strict numeric');
});

test('PPF withdrawal via explicit Withdraw action stores negative contribution and reduces value', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  els['bal-component'].value = 'PPF';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('withdraw');
  els['bal-contribution'].value = '12,70,000';
  sandbox.onBalContributionInput();

  assert.strictEqual(els['bal-action'].value, 'withdraw');
  assert.strictEqual(els['bal-value'].value, '1230000.00'); // 25L - 12.7L
  assert.strictEqual(els['bal-contrib-hint'].textContent, '-₹12.70 L (-₹12,70,000)');

  submit();
  const bs = getBalances();
  assert.strictEqual(bs.length, 1);
  assert.strictEqual(bs[0].component, 'PPF');
  assert.strictEqual(bs[0].contribution, -1270000);
  assert.strictEqual(bs[0].value, 1230000);
});

test('Pasting negative amount in Withdraw mode does NOT double-negate into a deposit', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  els['bal-component'].value = 'PPF';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('withdraw');
  els['bal-contribution'].value = '-12,70,000';
  sandbox.onBalContributionInput();
  submit();

  const b = getBalances()[0];
  assert.strictEqual(b.contribution, -1270000);
  assert.strictEqual(b.value, 1230000);
});

test('Editing a negative PPF contribution selects Withdraw mode and shows actual amount (not 0)', () => {
  const { sandbox, els, submit, getBalances } = createHarness([
    { id: 'ppf1', date: '2026-12-21', component: 'PPF', value: 1230000, contribution: -1270000, interest: 0, note: 'mistake' },
  ]);

  sandbox.editBal('ppf1');
  assert.strictEqual(els['bal-component'].value, 'PPF');
  assert.strictEqual(els['bal-action'].value, 'withdraw');
  assert.strictEqual(els['bal-contribution'].value, '12,70,000');
  assert.strictEqual(els['bal-value'].value, '1230000.00');
  assert.strictEqual(els['bal-submit-btn'].textContent, 'Update Balance');

  // Edit the amount to 10L and update
  els['bal-contribution'].value = '10,00,000';
  sandbox.onBalContributionInput();
  submit();

  const b = getBalances()[0];
  assert.strictEqual(b.contribution, -1000000);
  assert.strictEqual(b.value, 1500000);
});

test('Home Loan EMI mode immediately updates Outstanding Loan Principal when typing Principal Repaid', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  els['bal-component'].value = 'LOAN-HOME';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();

  // Before typing repayment, shows full previous loan (1,24,89,339)
  assert.strictEqual(els['bal-value'].value, '-12489339.00');
  assert.strictEqual(els['bal-value-input'].value, '1,24,89,339');

  // Type 12,70,000 into Principal Repaid — must update outstanding immediately!
  els['bal-contribution'].value = '12,70,000';
  els['bal-interest'].value = '75,000';
  sandbox.onBalContributionInput();

  assert.strictEqual(els['bal-value'].value, '-11219339.00');
  assert.strictEqual(els['bal-value-input'].value, '1,12,19,339');
  assert(els['bal-re-loan-summary'].innerHTML.includes('112.19 L'));

  submit();
  const b = getBalances()[0];
  assert.strictEqual(b.component, 'LOAN-HOME');
  assert.strictEqual(b.value, -11219339);
  assert.strictEqual(b.contribution, 1270000);
  assert.strictEqual(b.interest, 75000);
  assert.strictEqual(b.disbursement, 0);
});

test('Home Loan Prepay mode reduces loan cleanly with 0 interest and keeps schedule Disbursed Bank intact', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  const beforeSched = sandbox._getDynamicHomeLoanSchedule();
  const beforeCurr = beforeSched[beforeSched.length - 1];

  els['bal-component'].value = 'LOAN-HOME';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('prepay');
  els['bal-contribution'].value = '12,70,000';
  sandbox.onBalContributionInput();
  assert.strictEqual(els['bal-value'].value, '-11219339.00');

  submit();
  const b = getBalances()[0];
  assert.strictEqual(b.value, -11219339);
  assert.strictEqual(b.contribution, 1270000);
  assert.strictEqual(b.interest, 0);
  assert.strictEqual(b.disbursement, 0);

  const afterSched = sandbox._getDynamicHomeLoanSchedule();
  const afterCurr = afterSched[afterSched.length - 1];
  assert.strictEqual(Number((afterCurr.loanVal - beforeCurr.loanVal).toFixed(2)), -12.7);
  assert.strictEqual(Number((afterCurr.repaymentSelf - beforeCurr.repaymentSelf).toFixed(2)), 12.7);
  assert.strictEqual(Number(afterCurr.disbursedBank.toFixed(2)), Number(beforeCurr.disbursedBank.toFixed(2)));
  assert.strictEqual(Number(afterCurr.equity.toFixed(2)), Number((beforeCurr.equity + 12.7).toFixed(2)));
});

test('PPF withdrawal editing uses pre-override opening snapshot instead of double-counting itself', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  sandbox.breakupSummary.dates[2] = '2026-12-31';
  els['bal-component'].value = 'PPF';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('withdraw');
  els['bal-contribution'].value = '12,70,000';
  sandbox.onBalContributionInput();
  submit();

  // After submit, breakupSummary.net_worth['PPF (Debt)'].values[2] was rebuilt to 12.30 L.
  assert.strictEqual(sandbox.breakupSummary.net_worth['PPF (Debt)'].values[2], 12.3);
  const b = getBalances()[0];

  // Editing the entry must recover the pre-override opening balance (25 L), NOT 12.30 L!
  sandbox.editBal(b.id);
  assert.strictEqual(els['bal-action'].value, 'withdraw');
  assert.strictEqual(els['bal-contribution'].value, '12,70,000');
  assert.strictEqual(els['bal-value'].value, '1230000.00');
  assert.strictEqual(els['bal-prev-value'].textContent, '₹25.00 L (₹25,00,000)');
});

test('PPF withdrawal of 12.7L + Home Loan prepayment of 12.7L produces zero phantom loss', () => {
  const { sandbox, els, submit } = createHarness();
  sandbox.breakupSummary.dates[2] = '2026-12-31';
  // PPF withdrawal
  els['bal-component'].value = 'PPF';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('withdraw');
  els['bal-contribution'].value = '12,70,000';
  sandbox.onBalContributionInput();
  submit();

  // Home Loan prepayment
  els['bal-component'].value = 'LOAN-HOME';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('prepay');
  els['bal-contribution'].value = '12,70,000';
  sandbox.onBalContributionInput();
  submit();

  const nw = sandbox.breakupSummary.net_worth;
  const ni = sandbox.breakupSummary.new_investment;
  const ret = sandbox.breakupSummary.returns;
  assert.strictEqual(nw['PPF (Debt)'].values[2], 12.3);
  assert.strictEqual(ni['PPF (Debt)'].values[2], -12.7);
  assert.strictEqual(ni['Home Loan (Liability)'].values[2], 12.7);
  assert.strictEqual(ni['Total Investment'].values[2], 0);
  // Total Growth vs Aug 2026: NPS E (+1) + PF (+1) = +2.00; the 12.7L PPF→Loan transfer cancels to 0 phantom loss
  assert.strictEqual(Number((nw['Total'].values[2] - nw['Total'].values[1]).toFixed(4)), 2);
  assert.strictEqual(Number(ret['Total Growth'].values[2].toFixed(4)), 2);
});

test('Editing an old corrupted Loan entry warns and recalculates Outstanding Principal cleanly', () => {
  const { sandbox, els, submit, getBalances } = createHarness([
    { id: 'bad1', date: '2026-12-21', component: 'LOAN-HOME', value: -12489339, contribution: 1270000, interest: 0, disbursement: 500000 },
  ]);

  sandbox.editBal('bad1');
  assert.strictEqual(els['bal-action'].value, 'emi');
  assert.strictEqual(els['bal-loan-disb-row'].dataset.showCombined, '1');
  // Expected = 12489339 + 500000 - 1270000 = 11719339
  assert.strictEqual(els['bal-value'].value, '-11719339.00');
  assert(els['bal-re-loan-summary'].classList.contains('warn'));
  assert(els['bal-re-loan-summary'].innerHTML.includes("didn't match expected"));

  // Switch to prepay (clears disbursement explicitly to 0!)
  sandbox.setBalAction('prepay');
  submit();
  const b = getBalances()[0];
  assert.strictEqual(b.disbursement, 0);
  assert.strictEqual(b.value, -11219339);
});

test('Home Loan direct balance update does NOT silently mutate disbursement field', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  els['bal-component'].value = 'LOAN-HOME';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('balance');
  els['bal-value-input'].value = '1,30,00,000';
  sandbox.onBalValueDirectInput();

  assert.strictEqual(els['bal-disbursement'].value, '0');
  assert.strictEqual(els['bal-value'].value, '-13000000.00');
  submit();
  const b = getBalances()[0];
  assert.strictEqual(b.value, -13000000);
  assert.strictEqual(b.disbursement, 0);
  assert.strictEqual(b.contribution, 0);
});

test('Same-day priorBalanceValue chains entries accurately when adding and editing', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  // Entry 1: EMI 1L principal
  els['bal-component'].value = 'LOAN-HOME';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  els['bal-contribution'].value = '1,00,000';
  els['bal-interest'].value = '70,000';
  sandbox.onBalContributionInput();
  submit();

  // Entry 2: Same-day Prepayment 12.7L principal — MUST chain off Entry 1!
  els['bal-component'].value = 'LOAN-HOME';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  sandbox.setBalAction('prepay');
  els['bal-contribution'].value = '12,70,000';
  sandbox.onBalContributionInput();
  assert.strictEqual(els['bal-value'].value, '-11119339.00'); // 12489339 - 1L - 12.7L
  submit();

  const bs = getBalances();
  assert.strictEqual(bs.length, 2);
  assert.strictEqual(bs[1].value, -11119339);

  // Editing Entry 1 must NOT include Entry 2 as its prior
  sandbox.editBal(bs[0].id);
  assert.strictEqual(els['bal-value'].value, '-12389339.00');
});

test('RE-PROP bank disbursement on the same date does NOT overwrite a Home Loan prepayment', () => {
  const { sandbox, els, submit, getBalances } = createHarness([
    { id: 'prepay1', date: '2026-12-21', component: 'LOAN-HOME', value: -11219339, contribution: 1270000, interest: 0, disbursement: 0 },
  ]);

  els['bal-component'].value = 'RE-PROP';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  els['bal-prop-bank'].value = '10,00,000';
  els['bal-prop-self'].value = '2,00,000';
  sandbox.onBalPropBankInput();
  submit();

  const bs = getBalances();
  const prepay = bs.find(x => x.id === 'prepay1');
  const linkedLoan = bs.find(x => x.component === 'LOAN-HOME' && x.id !== 'prepay1');
  assert(prepay, 'original prepayment entry is preserved');
  assert.strictEqual(prepay.contribution, 1270000);
  assert(linkedLoan, 'new linked disbursement entry created instead of overwriting');
  assert.strictEqual(linkedLoan.disbursement, 1000000);
  assert.strictEqual(linkedLoan.value, -12219339); // 11219339 + 1000000
  assert(linkedLoan.linkedPropId, 'linkedPropId set');
});

test('NPS empty Current value is blocked with inline error instead of saving 0', () => {
  const { sandbox, els, submit, getBalances } = createHarness();
  els['bal-component'].value = 'NPS-E';
  els['bal-date'].value = '2026-12-21';
  sandbox.onBalComponentChange();
  els['bal-value-input'].value = '';
  submit();

  assert.strictEqual(getBalances().length, 0);
  assert.strictEqual(els['bal-form-error'].style.display, 'block');
  assert(els['bal-form-error'].textContent.includes('NPS statement'));
  assert.strictEqual(els['bal-value-input'].focused, true);
});

test('closeMonth sums multiple balance entries in the same period instead of taking only the latest', () => {
  const { sandbox } = createHarness([
    { id: 'l1', date: '2026-12-10', component: 'LOAN-HOME', value: -12389339, contribution: 100000, interest: 70000 },
    { id: 'l2', date: '2026-12-21', component: 'LOAN-HOME', value: -11119339, contribution: 1270000, interest: 0 },
  ]);
  const res = sandbox.closeMonth('2026-12-31');
  assert.strictEqual(Number(res.newInvestment.toFixed(2)), 13.7);
});

test('Paid-off Home Loan (0) stays 0 instead of falling back to -116.90', () => {
  const { sandbox } = createHarness([
    { id: 'payoff', date: '2026-12-21', component: 'LOAN-HOME', value: 0, contribution: 12489339, interest: 0 },
  ]);
  const live = sandbox._computeLiveNetWorthComponents();
  assert.strictEqual(live['Home Loan (Liability)'], 0);
  const sched = sandbox._getDynamicHomeLoanSchedule();
  assert.strictEqual(sched[sched.length - 1].loanVal, 0);
});

console.log(`\n${passed} balance-form tests passed`);
