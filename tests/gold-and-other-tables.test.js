// Tests for Gold separation from Stock Analytics and Other Investments table UI parity
// Run: node tests/gold-and-other-tables.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function makeEl(initialVal = '') {
  return {
    value: initialVal,
    innerHTML: '',
    innerText: '',
    textContent: '',
    className: '',
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(...cs) { cs.forEach(c => this._set.delete(c)); },
      contains(c) { return this._set.has(c); },
    },
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    style: {},
  };
}

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.stack || e.message); process.exitCode = 1; }
}

test('Gold helpers exclude GOLDBEES and SGB tranches from Stock Analytics equity list', () => {
  const elements = {
    'stock-search': makeEl(''),
    'stock-sector-filter': makeEl('ALL'),
    'stocks-table-body': makeEl(),
    'gold-search': makeEl(''),
    'gold-type-filter': makeEl('ALL'),
    'gold-holdings-body': makeEl(),
    'gold-holdings-foot': makeEl(),
    'gold-total-badge': makeEl(),
    'gold-month-change': makeEl(),
    'gold-value-chart': null,
  };
  const headerMap = { '#stocks-table': [], '#gold-holdings-table': Array.from({ length: 11 }, () => makeEl()) };
  const sandbox = {
    console,
    latestEquity: [
      { instrument: 'INFY', sector: 'IT & Software Services', qty: 10, ltp: 1500, avg_cost: 1200, invested: 12000, cur_val: 15000, pnl: 3000, gain_pct: 25, priceAsOf: 1700000000000 },
      { instrument: 'GOLDBEES', sector: 'Gold', qty: 100, ltp: 100, avg_cost: 90, invested: 9000, cur_val: 10000, pnl: 1000, gain_pct: 11.11, priceAsOf: 1700000000000 },
      { instrument: 'SGBAUG28V', sector: 'Other Equities', qty: 5, ltp: 12000, avg_cost: 5000, invested: 25000, cur_val: 60000, pnl: 35000, gain_pct: 140, priceAsOf: 1700000000000 },
    ],
    historicalHoldings: { stocks: { INFY: { history: [] }, GOLDBEES: { history: [] }, SGBAUG28V: { history: [] } } },
    breakupSummary: { dates: ['2026-11-01', '2026-12-01'], net_worth: { 'Gold (Gold)': { values: [0.65, 0.70] } }, new_investment: { 'Gold (Gold)': { values: [0, 0] } } },
    portfolioSummary: { gold_lakhs: 0.70 },
    stockSortColumn: 6,
    stockSortAsc: false,
    escapeAttr: (s) => String(s ?? '').replace(/"/g, '&quot;'),
    escapeHtml: (s) => String(s ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    formatINR: (n) => `₹${Math.round(n).toLocaleString('en-IN')}`,
    formatLakhs: (l) => `₹${Number(l).toFixed(2)} L`,
    formatPriceAsOf: () => '18 Dec',
    holdingXIRR: () => 0.15,
    dividendYieldPct: () => null,
    hasLivePriceSource: (inst) => !inst.startsWith('SGB'),
    getStockHistoryKey: (inst) => ({ history: [{ date: '2026-12-01', qty: 1, invested: 100, cur_val: 110, ltp: 110 }] }),
    _collapseStockHistory: () => {},
    document: {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: (sel) => {
        if (sel.startsWith('#gold-holdings-table')) return headerMap['#gold-holdings-table'];
        return [];
      },
    },
  };
  vm.createContext(sandbox);
  const goldHelpers = appJs.slice(appJs.indexOf('const GOLD_SECTORS ='), appJs.indexOf('// Chart references'));
  const tableSortHelpers = appJs.slice(appJs.indexOf('const _tableCollator ='), appJs.indexOf('let _lastHomeLoanSchedule ='));
  const totalChartHelper = appJs.slice(appJs.indexOf('function _renderTotalMovementsChart('), appJs.indexOf('// ============ OTHER INVESTMENTS & REAL ESTATE TAB ============'));
  const stockFns = appJs.slice(appJs.indexOf('function renderStocksTable('), appJs.indexOf('// ==================== MUTUAL FUNDS TAB ===================='));
  const goldFns = appJs.slice(appJs.indexOf('let goldValueChart = null;'), appJs.indexOf('// ==================== X-RAY LOGIC ===================='));
  vm.runInContext([goldHelpers, tableSortHelpers, totalChartHelper, stockFns, goldFns].join('\n'), sandbox);

  assert.deepStrictEqual(sandbox.getNonGoldEquity().map(s => s.instrument), ['INFY']);
  assert.deepStrictEqual(sandbox.getGoldEquity().map(s => s.instrument), ['GOLDBEES', 'SGBAUG28V']);

  sandbox.filterStocksTable();
  assert(elements['stocks-table-body'].innerHTML.includes('INFY'));
  assert(!elements['stocks-table-body'].innerHTML.includes('GOLDBEES'), 'GOLDBEES must not render in Stock Holdings table');
  assert(!elements['stocks-table-body'].innerHTML.includes('SGBAUG28V'), 'SGB must not render in Stock Holdings table');

  sandbox.renderGoldSection();
  const goldHtml = elements['gold-holdings-body'].innerHTML;
  assert(goldHtml.includes('GOLDBEES') && goldHtml.includes('SGBAUG28V'), 'Both Gold ETF and SGB should render in Gold Holdings');
  assert(goldHtml.includes("openInstrumentDetailModal('GOLDBEES','stock')"), 'Gold rows should open 360° modal');
  assert(goldHtml.includes('+15.00%'), 'Gold rows should show XIRR matching Current Stock Holdings');
  assert(elements['gold-holdings-foot'].innerHTML.includes('Total'), 'Gold Holdings Total row pinned in tfoot');

  // Filter Gold table by Gold ETF only
  elements['gold-type-filter'].value = 'Gold ETF';
  sandbox.filterGoldTable();
  assert(elements['gold-holdings-body'].innerHTML.includes('GOLDBEES'));
  assert(!elements['gold-holdings-body'].innerHTML.includes('SGBAUG28V'));

  // Sort Gold table by Instrument ascending
  elements['gold-type-filter'].value = 'ALL';
  sandbox.sortGold(0);
  assert.strictEqual(headerMap['#gold-holdings-table'][0].attrs['aria-sort'], 'ascending');
  assert(elements['gold-holdings-body'].innerHTML.indexOf('GOLDBEES') < elements['gold-holdings-body'].innerHTML.indexOf('SGBAUG28V'));
});

test('Other Investments tables in index.html expose accessible sortable headers and Stock-style controls', () => {
  assert(indexHtml.includes('id="gold-search"'), 'Gold search input present');
  assert(indexHtml.includes('id="gold-type-filter"'), 'Gold type filter select present');
  assert(indexHtml.includes('id="fixed-income-foot"'), 'Fixed Income tfoot present');
  assert(indexHtml.includes('id="gold-holdings-foot"'), 'Gold Holdings tfoot present');
  assert(indexHtml.includes('onclick="sortHomeLoan(0)"'), 'Home Loan table sortable headers present');
  assert(indexHtml.includes('onclick="sortFixedIncome(7)"'), 'Fixed Income table XIRR sortable column present');
  assert(indexHtml.includes('onclick="sortGold(9)"'), 'Gold Holdings table XIRR sortable column present');

  // 4 clear sections: Real Estate, Gold, Debt, NPS — each with total chart followed by its table
  const reIdx = indexHtml.indexOf('id="home-loan-panel"');
  const goldIdx = indexHtml.indexOf('id="gold-section-panel"');
  const debtIdx = indexHtml.indexOf('id="debt-section-panel"');
  const npsIdx = indexHtml.indexOf('id="nps-section-panel"');
  assert(reIdx !== -1 && goldIdx > reIdx && debtIdx > goldIdx && npsIdx > debtIdx, '4 ordered sections present');
  assert(indexHtml.indexOf('id="home-loan-timeline-chart"') < indexHtml.indexOf('id="home-loan-table"'));
  assert(indexHtml.indexOf('id="gold-value-chart"') < indexHtml.indexOf('id="gold-holdings-table"'));
  assert(indexHtml.indexOf('id="debt-total-chart"') < indexHtml.indexOf('id="fixed-income-table"'));
  assert(indexHtml.indexOf('id="nps-vs-chart"') < indexHtml.indexOf('id="nps-summary"'));

  // Redundant individual component charts removed (covered by table row drill-down)
  assert(!indexHtml.includes('id="pf-growth-chart"'), 'Redundant PF chart removed');
  assert(!indexHtml.includes('id="ppf-growth-chart"'), 'Redundant PPF chart removed');
  assert(!indexHtml.includes('id="nps-growth-chart"'), 'Redundant NPS per-tier chart removed');
});

test('Fixed Income, NPS, Home Loan sorting and Component/Gold 360° modal render cleanly', () => {
  const modalEls = {
    'instrument-detail-modal': makeEl(),
    'instrument-modal-title': makeEl(),
    'instrument-modal-badge': makeEl(),
    'instrument-modal-sector': makeEl(),
    'instrument-hero-label': makeEl(),
    'instrument-modal-price': makeEl(),
    'instrument-modal-change': makeEl(),
    'instrument-modal-date': makeEl(),
    'instrument-modal-kpis': makeEl(),
    'instrument-chart-title': makeEl(),
    'instrument-th-dqty': makeEl(),
    'instrument-th-qty': makeEl(),
    'instrument-th-price': makeEl(),
    'instrument-th-dinv': makeEl(),
    'instrument-th-realized': makeEl(),
    'instrument-chart-price-label': makeEl(),
    'instrument-detail-canvas': null,
    'instrument-modal-tbody': makeEl(),
    'fixed-income-body': makeEl(),
    'fixed-income-foot': makeEl(),
    'fixed-income-month-change': makeEl(),
    'nps-summary-body': makeEl(),
    'nps-summary-foot': makeEl(),
    'nps-month-change-line': makeEl(),
    'home-loan-table-body': makeEl(),
  };
  const tableHeaders = {
    '#fixed-income-table': Array.from({ length: 8 }, () => makeEl()),
    '#nps-summary-table': Array.from({ length: 8 }, () => makeEl()),
    '#home-loan-table': Array.from({ length: 8 }, () => makeEl()),
  };
  const sandbox = {
    console,
    Chart: function() { return { destroy: () => {} }; },
    latestEquity: [
      { instrument: 'GOLDBEES', sector: 'Gold', qty: 10, ltp: 100, avg_cost: 90, invested: 900, cur_val: 1000 },
      { instrument: 'SGBAUG28V', sector: 'Gold', qty: 2, ltp: 12000, avg_cost: 5000, invested: 10000, cur_val: 24000 },
    ],
    latestMf: [],
    historicalHoldings: { stocks: { GOLDBEES: { history: [] }, SGBAUG28V: { history: [] } }, mfs: {} },
    balances: [{ id: 'b1', date: '2026-12-01', component: 'PF', value: 5000000, contribution: 50000, interest: 0 }],
    transactions: [],
    frozenBase: { eraStart: '2026-05-01', baseDate: '2026-12-01' },
    _ledgerEraStart: () => '2026-05-01',
    breakupSummary: {
      dates: ['2026-01-01', '2026-12-01'],
      net_worth: {
        'PF (Debt)': { values: [40, 50] },
        'PPF (Debt)': { values: [25, 30] },
        'Bonds (Debt)': { values: [1, 1.1] },
        'NPS E (Equity)': { values: [10, 13] },
      },
      new_investment: {
        'PF (Debt)': { values: [0, 5] },
        'PPF (Debt)': { values: [0, 1] },
        'Bonds (Debt)': { values: [0, 0] },
        'NPS E (Equity)': { values: [0, 1] },
      },
      returns: {
        'PF (Debt)': { values: [0, 5] },
        'NPS E (Equity)': { values: [0, 2] },
      },
    },
    computeXirr: () => 0.085,
    escapeAttr: (s) => String(s ?? '').replace(/"/g, '&quot;'),
    escapeHtml: (s) => String(s ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    formatINR: (n) => `₹${Math.round(n).toLocaleString('en-IN')}`,
    formatLakhs: (l) => `₹${Number(l).toFixed(2)} L`,
    formatDateString: (d) => d,
    formatModalDate: (d) => d,
    formatFullDate: (d) => d,
    getStockHistoryKey: () => ({ history: [{ date: '2026-12-01', qty: 10, invested: 900, cur_val: 1000, ltp: 100 }] }),
    _renderInlineTransactions: () => {},
    document: {
      body: { style: {} },
      getElementById: (id) => modalEls[id] || null,
      querySelectorAll: (sel) => {
        for (const [prefix, arr] of Object.entries(tableHeaders)) {
          if (sel.startsWith(prefix)) return arr;
        }
        return [];
      },
    },
  };
  vm.createContext(sandbox);
  const goldHelpers = appJs.slice(appJs.indexOf('const GOLD_SECTORS ='), appJs.indexOf('// Chart references'));
  const tableSortHelpers = appJs.slice(appJs.indexOf('const _tableCollator ='), appJs.indexOf('let _lastHomeLoanSchedule ='));
  const xirrHelper = appJs.slice(appJs.indexOf('function computeComponentSeriesXirr('), appJs.indexOf('function computeDebtXirr('));
  const homeLoanFns = appJs.slice(appJs.indexOf('let _lastHomeLoanSchedule ='), appJs.indexOf('function _renderTotalMovementsChart('));
  const fiRowsFns = appJs.slice(appJs.indexOf('let _fiRowsCache ='), appJs.indexOf('// ==================== NPS TAB ===================='));
  const npsRowsFns = appJs.slice(appJs.indexOf('let _npsRowsCache ='), appJs.indexOf('// ==================== STOCKS TAB ===================='));
  const modalFns = appJs.slice(appJs.indexOf('let _instrumentDetailChart = null;'), appJs.indexOf('function handleInstrumentModalBackdropClick('));
  vm.runInContext([goldHelpers, tableSortHelpers, xirrHelper, homeLoanFns, fiRowsFns, npsRowsFns, modalFns].join('\n'), sandbox);

  // Fixed Income sort & click handler
  vm.runInContext(`_fiRowsCache = [
    { name: 'PF (Debt)', nwKey: 'PF (Debt)', currentVal: 50, prevVal: 48, monthChange: 2, monthChangePct: 4.16, totalInvested: 45, totalReturns: 5, returnsPct: 11.1, monthNewInv: 0.5, xirr: 0.085 },
    { name: 'Bonds (Debt)', nwKey: 'Bonds (Debt)', currentVal: 1.1, prevVal: 1.1, monthChange: 0, monthChangePct: 0, totalInvested: 1, totalReturns: 0.1, returnsPct: 10, monthNewInv: 0, xirr: 0.07 },
  ];`, sandbox);
  sandbox.sortFixedIncome(0);
  assert(modalEls['fixed-income-body'].innerHTML.indexOf('Bonds (Debt)') < modalEls['fixed-income-body'].innerHTML.indexOf('PF (Debt)'));
  assert(modalEls['fixed-income-foot'].innerHTML.includes('Total'));
  assert(modalEls['fixed-income-body'].innerHTML.includes("openInstrumentDetailModal('PF (Debt)', 'component')"));

  // NPS sort & click handler
  vm.runInContext(`_npsRowsCache = [
    { name: 'NPS E (Equity)', nwKey: 'NPS E (Equity)', currentVal: 13, prevVal: 12, monthChange: 1, monthChangePct: 8.3, totalInvested: 11, totalReturns: 2, returnsPct: 18.2, monthNewInv: 0, xirr: 0.12 },
    { name: 'NPS C (Debt)', nwKey: 'NPS C (Debt)', currentVal: 2, prevVal: 1.9, monthChange: 0.1, monthChangePct: 5.2, totalInvested: 1.8, totalReturns: 0.2, returnsPct: 11.1, monthNewInv: 0, xirr: 0.08 },
  ];`, sandbox);
  sandbox.sortNpsSummary(1);
  assert(modalEls['nps-summary-foot'].innerHTML.includes('Total NPS'));

  // Home Loan sort
  sandbox.renderHomeLoanServicingTable([
    { period: 'Sep 2026', propVal: 130, disbursedBank: 100, disbursedSelf: 10, repaymentSelf: 0, loanVal: 100, equity: 30, interestPaid: 0.6 },
    { period: 'Oct 2026', propVal: 148, disbursedBank: 120, disbursedSelf: 12, repaymentSelf: 0, loanVal: 120, equity: 28, interestPaid: 0.7 },
  ]);
  sandbox.sortHomeLoan(1); // numeric column starts descending on first click, toggles ascending on second
  assert.strictEqual(tableHeaders['#home-loan-table'][1].attrs['aria-sort'], 'descending');
  sandbox.sortHomeLoan(1);
  assert.strictEqual(tableHeaders['#home-loan-table'][1].attrs['aria-sort'], 'ascending');

  // Component modal + Gold modal badges
  sandbox.openInstrumentDetailModal('PF (Debt)', 'component');
  assert.strictEqual(modalEls['instrument-modal-badge'].textContent, 'PF');
  assert(modalEls['instrument-modal-tbody'].innerHTML.includes('Contribution'));

  sandbox.openInstrumentDetailModal('GOLDBEES', 'stock');
  assert.strictEqual(modalEls['instrument-modal-badge'].textContent, 'GOLD ETF');
  assert.strictEqual(modalEls['instrument-modal-sector'].textContent, 'Gold');

  sandbox.openInstrumentDetailModal('SGBAUG28V', 'stock');
  assert.strictEqual(modalEls['instrument-modal-badge'].textContent, 'SGB');
});

console.log(`\n${passed} tests passed.`);
