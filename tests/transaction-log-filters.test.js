// Tests for Transaction Log Type & Category filters and badge consistency
// Run: node tests/transaction-log-filters.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const styleCss = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');

function extractSlice(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  const e = src.indexOf(endMarker, s);
  if (s === -1 || e === -1) throw new Error(`Could not extract ${startMarker} .. ${endMarker}`);
  return src.slice(s, e);
}

function makeSelect(initialValue = 'ALL') {
  return {
    value: initialValue,
    _html: '',
    get innerHTML() { return this._html; },
    set innerHTML(html) {
      this._html = html;
      this.options = [...html.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map(m => ({
        value: m[1],
        label: m[2],
      }));
    },
    options: [],
  };
}

function createHarness() {
  const typeSel = makeSelect('ALL');
  const catSel = makeSelect('ALL');
  const tbody = { innerHTML: '' };

  const sandbox = {
    console,
    escapeAttr: (s) => String(s ?? '').replace(/"/g, '&quot;'),
    escapeHtml: (s) => String(s ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    formatFullDate: (d) => d,
    formatINR: (n) => `₹${Math.round(n).toLocaleString('en-IN')}`,
    _ledgerEraStart: () => '2026-05-01',
    getHistoricalLoanHomeInterest: () => 0,
    _isTxnFolded: (t, base) => !!(base && t.date <= base),
    frozenBase: { eraStart: '2026-05-01', baseDate: '2026-12-01' },
    historicalHoldings: {
      stocks: {
        RELIANCE: {
          sector: 'Energy & Mining',
          history: [
            { date: '2026-03-31', qty: 10, invested: 10000, ltp: 1000 },
            { date: '2026-04-30', qty: 15, invested: 16000, ltp: 1200 },
          ],
        },
        TCS: {
          sector: 'IT & Software Services',
          history: [
            { date: '2026-03-31', qty: 10, invested: 30000, ltp: 3000 },
            { date: '2026-04-30', qty: 5, invested: 15000, ltp: 3200 },
          ],
        },
      },
      mfs: {
        'Parag Parikh Flexi Cap Fund Direct - Growth': {
          history: [
            { date: '2026-03-31', qty: 100, invested: 5000, ltp: 50 },
            { date: '2026-04-30', qty: 150, invested: 8000, ltp: 60 },
          ],
        },
      },
    },
    breakupSummary: {
      dates: ['2026-04-30', '2026-12-01'],
      new_investment: {
        'PF (Debt)': { values: [0.5, 0] },
        'Real Estate (Property)': { values: [1.0, 0] },
        'Home Loan (Liability)': { values: [0, 0] },
      },
      returns: {
        'Stocks (Equity)': { values: [0, 5.0] },
        'Mutual Funds (Equity)': { values: [0, 2.0] },
        'Home Loan (Liability)': { values: [0, 0] },
      },
    },
    transactions: [
      { id: 't1', date: '2026-11-10', instrument: 'GOLDBEES', assetClass: 'stock', type: 'buy', qty: 10, price: 60, amount: 600 },
      { id: 't2', date: '2026-11-12', instrument: 'INFY', assetClass: 'stock', type: 'bonus', qty: 5, price: 0, amount: 0 },
      { id: 't3', date: '2026-11-14', instrument: 'HDFCBANK', assetClass: 'stock', type: 'split', qty: 10, price: 0, amount: 0 },
      { id: 't4', date: '2026-11-15', instrument: 'Nifty 50 Index Direct', assetClass: 'mf', type: 'sell', qty: 20, price: 100, amount: 2000 },
    ],
    balances: [
      { id: 'b1', date: '2026-12-01', component: 'PF', value: 500000, contribution: 50000, interest: 0 },
      { id: 'b2', date: '2026-12-01', component: 'NPS-E', value: 1300000, contribution: 0, interest: 0 },
      { id: 'b3', date: '2026-12-01', component: 'NPS-C', value: 200000, contribution: -10000, interest: 0 },
      { id: 'b4', date: '2026-12-01', component: 'LOAN-HOME', value: -12000000, contribution: 0, interest: 76992 },
    ],
    document: {
      getElementById: (id) => {
        if (id === 'trading-type-filter') return typeSel;
        if (id === 'trading-cat-filter') return catSel;
        if (id === 'trading-activity-body') return tbody;
        return null;
      },
    },
  };
  vm.createContext(sandbox);
  const goldHelpers = extractSlice(appJs, 'const GOLD_SECTORS =', '// Chart references');
  const code = extractSlice(appJs, 'let _tradingTypeFilter =', '// Re-render the MF table');
  vm.runInContext(goldHelpers + '\n' + code, sandbox);
  return { sandbox, typeSel, catSel, tbody };
}

function parseRows(html) {
  return [...html.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map(m => {
    const tr = m[0];
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g, '').trim());
    const typeClass = (tr.match(/class="trade-type ([^"]+)"/) || [])[1] || '';
    return { date: tds[0], instrument: tds[1], type: tds[2], category: tds[6], typeClass };
  });
}

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.stack || e.message); process.exitCode = 1; }
}

test('All rendered row types exist in index.html #trading-type-filter and have badge CSS', () => {
  const { sandbox, typeSel, tbody } = createHarness();
  sandbox.renderTradingActivityLog(0, 0, 1);
  const rows = parseRows(tbody.innerHTML);
  const rowTypes = new Set(rows.map(r => r.type));
  const dropdownTypes = new Set(typeSel.options.map(o => o.value).filter(v => v !== 'ALL'));

  for (const t of rowTypes) {
    assert(dropdownTypes.has(t), `Dynamic #trading-type-filter missing rendered type: ${t}`);
    assert(
      indexHtml.includes(`<option value="${t}">`),
      `index.html #trading-type-filter missing <option value="${t}">`
    );
  }

  const classes = new Set(rows.map(r => r.typeClass));
  for (const cls of classes) {
    assert(
      styleCss.includes(`.trade-type.${cls}`),
      `style.css missing badge rule for .trade-type.${cls}`
    );
  }
});

test('Rendered Category column badges match #trading-cat-filter options 1:1', () => {
  const { sandbox, catSel, tbody } = createHarness();
  sandbox.renderTradingActivityLog(0, 0, 1);
  const rows = parseRows(tbody.innerHTML);
  const rowCats = new Set(rows.map(r => r.category));
  const dropdownCats = new Set(catSel.options.map(o => o.value).filter(v => v !== 'ALL'));

  assert.deepStrictEqual([...rowCats].sort(), [...dropdownCats].sort());
  // Pre-ledger and ledger Stocks + Stocks Monthly Return share 'Stocks'; GOLDBEES uses 'Gold'
  const stockRows = rows.filter(r => ['RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'Stocks — Monthly Return'].includes(r.instrument));
  assert(stockRows.every(r => r.category === 'Stocks'), `Expected all non-gold stock rows to say Stocks, got: ${JSON.stringify(stockRows)}`);
  const goldRows = rows.filter(r => r.instrument === 'GOLDBEES');
  assert(goldRows.length > 0 && goldRows.every(r => r.category === 'Gold'), `Expected GOLDBEES to say Gold, got: ${JSON.stringify(goldRows)}`);
  // Pre-ledger, ledger MF trades, and MF Monthly Return all share 'Mutual Funds'
  const mfRows = rows.filter(r => r.instrument.includes('Parag Parikh') || r.instrument.includes('Nifty 50 Index') || r.instrument === 'Mutual Funds — Monthly Return');
  assert(mfRows.every(r => r.category === 'Mutual Funds'), `Expected all MF rows to say Mutual Funds, got: ${JSON.stringify(mfRows)}`);
  // Home Loan rows use 'Home Loan', not 'Real Estate'
  const loanRows = rows.filter(r => r.instrument.includes('LOAN HOME'));
  assert(loanRows.every(r => r.category === 'Home Loan'));
});

test('Type and Category filters work together and reset stale unavailable selections cleanly', () => {
  const { sandbox, typeSel, catSel, tbody } = createHarness();
  sandbox.renderTradingActivityLog(0, 0, 1);

  for (const typeOpt of ['BUY', 'SELL', 'BONUS', 'SPLIT', 'CONTRIBUTION', 'WITHDRAWAL', 'INTEREST', 'UPDATE', 'RETURN']) {
    typeSel.value = typeOpt;
    catSel.value = 'ALL';
    sandbox.setTradingFilter();
    const rows = parseRows(tbody.innerHTML);
    assert(rows.length >= 1, `Expected >= 1 row when filtering by type=${typeOpt}`);
    assert(rows.every(r => r.type === typeOpt), `Found mismatched row type for ${typeOpt}`);
  }

  for (const catOpt of ['Stocks', 'Mutual Funds', 'PF', 'NPS', 'Real Estate', 'Home Loan']) {
    typeSel.value = 'ALL';
    catSel.value = catOpt;
    sandbox.setTradingFilter();
    const rows = parseRows(tbody.innerHTML);
    assert(rows.length >= 1, `Expected >= 1 row when filtering by category=${catOpt}`);
    assert(rows.every(r => r.category === catOpt), `Expected every Category badge to equal ${catOpt}`);
  }

  // If a previously selected filter option disappears from trades, both DOM and state reset to ALL
  typeSel.value = 'SPLIT';
  sandbox.setTradingFilter();
  sandbox.transactions = sandbox.transactions.filter(t => t.type !== 'split');
  sandbox.renderTradingActivityLog(0, 0, 1);
  assert.strictEqual(typeSel.value, 'ALL');
  assert(parseRows(tbody.innerHTML).length > 0, 'Reset filter should render rows instead of stale empty state');
});

console.log(`\n${passed} tests passed.`);
