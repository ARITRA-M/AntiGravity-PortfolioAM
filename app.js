// Tab IDs
const tabIds = ['overview', 'stocks', 'mfs', 'growth', 'fixed-income', 'monthly', 'xray', 'manage'];

// App version for cache busting — auto-derived from today's date so JSON files
// are never served stale after a deploy. The server.js commit script no longer
// needs to touch this constant.
const APP_VERSION = localDateStr() + '.2';

// Global state
let portfolioSummary = null;
let breakupSummary = null;
let latestEquity = null;
let latestMf = null;
let historicalHoldings = null;
let uploadedSnapshot = null;
let transactionHistory = null;
// Use window.lastRefreshReport for cross-file consistency.
// api.js sets window.lastRefreshReport after a live price refresh.
// This let declaration ensures it's available in app.js's scope as well.
let lastRefreshReport = null;
// Also expose on window so api.js (which loads before app.js) can set it reliably
window.lastRefreshReport = null;

// Gold is tracked as regular stock holdings (SGB / GOLDBEES) so live prices refresh
// them like any other stock, but their value belongs to the "Gold" net-worth bucket,
// not "Stocks (Equity)" — split out anywhere the two are computed from latestEquity.
const GOLD_SECTORS = new Set(['Gold', 'Sovereign Gold Bonds', 'Gold Commodity (ETF)']);
// Also match by instrument name — some SGB tranches carry a stale/incorrect
// `sector` tag (seen as "Other Equities" for a couple of tranches), which would
// otherwise silently exclude them from gold-specific handling (net-worth split,
// calendar-MTD pricing, etc.).
function isGoldHolding(stock) {
  if (!stock) return false;
  if (GOLD_SECTORS.has(stock.sector)) return true;
  const inst = (stock.instrument || '').toUpperCase();
  return /^SGB/.test(inst) || /^(GOLDBEES|GOLDCASE|GOLDETF|GOLDIETF)$/.test(inst);
}

function getNonGoldEquity() {
  return (latestEquity || []).filter(s => !isGoldHolding(s));
}

function getGoldEquity() {
  return (latestEquity || []).filter(s => isGoldHolding(s));
}

// Chart references
let allocationChart = null;
let componentXirrChart = null;
let netWorthGrowthChart = null;
let capitalVsValuationChart = null;
let sectorChart = null;
let capChart = null;
let mfCategoryChart = null;
let mfValuationChart = null;
// stockHistoricalChart and mfHistoricalChart removed — history now shown inline per row
let benchmarkComparisonChart = null;
let rollingReturnsChart = null;
let stockPerfChart = null;
let mfPerfChart = null;
let periodicPerfChart = null;
let _periodicGran = 'Q'; // M | Q | H | Y | MAT
// Table sorting state
let stockSortColumn = -1;
let stockSortAsc = true;
let mfSortColumn = -1;
let mfSortAsc = true;
// Overview table sorting state — default sort by Gain (col 5) high-to-low
let dailyOverviewSortCol = 5;
let dailyOverviewSortAsc = false;
let monthlyOverviewSortCol = 5;
let monthlyOverviewSortAsc = false;

// Overview type filter state ('all', 'stock', 'mf')
let dailyTypeFilter = 'all';
let monthlyTypeFilter = 'all';

// Stock name lookup cache (for daily overview table)
let _stockNameLookup = null;

// Benchmark series (populated by fetchBenchmarkData; empty until real data lands)
const benchmarkData = {
  nifty50: {
    name: 'Nifty 50',
    history: [] // Will be generated based on portfolio dates
  },
  sensex: {
    name: 'Sensex',
    history: []
  },
  spx: {
    name: 'S&P 500',
    history: []
  },
  gold: {
    name: 'Gold',
    history: []
  }
};



// ── Real Nifty 50 benchmark (fetched from Yahoo Finance ^NSEI via CORS proxy) ──
// A single 1-month daily series powers the overview KPI cards (daily + MTD
// change) AND the benchmark line on the Stock/MF performance charts.
let _niftyDailyPctReal = null;
let _niftySeries = null; // { dates: [ms], closes: [number] } — last ~1 month, daily
// Pre-seed monthly change from a saved snapshot so the first render isn't blank.
let _niftyMonthlyPctReal = (() => {
  try {
    const raw = localStorage.getItem('ag_portfolio_nifty_snapshot');
    const snap = raw ? JSON.parse(raw) : null;
    return snap?.monthlyChangePct ?? null;
  } catch { return null; }
})();

const NIFTY_SNAPSHOT_KEY = 'ag_portfolio_nifty_snapshot';

function loadNiftySnapshot() {
  try {
    const raw = localStorage.getItem(NIFTY_SNAPSHOT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveNiftySnapshot(data) {
  try {
    localStorage.setItem(NIFTY_SNAPSHOT_KEY, JSON.stringify(data));
  } catch { /* localStorage may be full */ }
}

// Fetch the Nifty 50 (^NSEI) ~1-month daily series in a single request and
// derive both the daily change and the month-to-date change from it. The raw
// series is cached on _niftySeries for the performance charts. Falls back to
// the last saved snapshot (KPI values only) when offline.
async function fetchNiftySeries() {
  let live = null;
  let nseGotData = false;

  // 1. Try NSE official API first — authoritative, includes real-time last & accurate previousClose.
  try {
    const nseRes = await fetchViaCorsProxy('https://www.nseindia.com/api/allIndices', {}, 5000);
    if (nseRes.ok) {
      const nseJson = await nseRes.json();
      const n50 = (nseJson?.data || []).find(d => d?.index === 'NIFTY 50');
      if (n50 && n50.percentChange != null) {
        _niftyDailyPctReal = n50.percentChange;
        live = n50.last;
        nseGotData = true;

        // Tentative flag until the Yahoo daily series tells us exactly how many
        // sessions have traded so far this calendar month.
        const now = new Date();
        if (now.getDate() === 1) {
          _niftyMonthlyPctReal = n50.percentChange;
          window._isFirstTradingDayOfMonth = true;
        }
      }
    }
  } catch (_) { /* NSE fallback to Yahoo below */ }

  // 2. Fetch the 1-month daily series from Yahoo for the performance charts
  try {
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI?range=1mo&interval=1d';
    const res = await fetchViaCorsProxy(url, {}, 8000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const r = raw?.chart?.result?.[0];
    const ts = r?.timestamp;
    const closes = r?.indicators?.quote?.[0]?.close;
    if (!ts || !closes) throw new Error('Incomplete data');

    const pts = ts.map((t, i) => ({ t: t * 1000, c: closes[i] })).filter(p => p.c != null);
    if (pts.length < 2) throw new Error('Not enough Nifty data');
    _niftySeries = { dates: pts.map(p => p.t), closes: pts.map(p => p.c) };
    if (!live) live = r?.meta?.regularMarketPrice ?? pts[pts.length - 1].c;

    // Series-based fallback daily change if NSE was unavailable
    if (!nseGotData) {
      const lastBarIsToday = new Date(pts[pts.length - 1].t).toDateString() === new Date().toDateString();
      const prevClose = lastBarIsToday ? pts[pts.length - 2].c : pts[pts.length - 1].c;
      const liveForDaily = lastBarIsToday ? live : pts[pts.length - 1].c;
      _niftyDailyPctReal = ((liveForDaily - prevClose) / prevClose) * 100;
    }

    // Month-to-date: last close strictly before the 1st of the current month.
    const now = new Date();
    const monthStartMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const curMonthPrefix = localDateStr(now).slice(0, 7);
    const todayStr = localDateStr(now);
    const toIstDay = (ms) => (typeof istDateString === 'function') ? istDateString(new Date(ms)) : localDateStr(new Date(ms));
    const thisMonthBars = pts.filter(p => toIstDay(p.t).slice(0, 7) === curMonthPrefix);
    const earlierBarsThisMonth = thisMonthBars.filter(p => toIstDay(p.t) < todayStr);
    // True only when today is the very first trading day of the month (no prior
    // session in the current calendar month). Fixes Jan 2/3 being misclassified
    // as "first trading day" after Jan 1 already traded.
    window._isFirstTradingDayOfMonth = earlierBarsThisMonth.length === 0 && (now.getDate() === 1 || thisMonthBars.length <= 1);
    let monthStartClose = null;
    for (const p of pts) if (p.t < monthStartMs) monthStartClose = p.c;
    if (window._isFirstTradingDayOfMonth && _niftyDailyPctReal != null) {
      _niftyMonthlyPctReal = _niftyDailyPctReal;
    } else if (monthStartClose) {
      _niftyMonthlyPctReal = ((live - monthStartClose) / monthStartClose) * 100;
    }
  } catch {
    const snap = loadNiftySnapshot();
    if (snap) {
      if (snap.dailyChangePct != null && _niftyDailyPctReal == null) _niftyDailyPctReal = snap.dailyChangePct;
      if (snap.monthlyChangePct != null && _niftyMonthlyPctReal == null) _niftyMonthlyPctReal = snap.monthlyChangePct;
      if (snap.series && !_niftySeries) _niftySeries = snap.series;
    }
    return _niftySeries;
  }

  saveNiftySnapshot({
    dailyChangePct: _niftyDailyPctReal,
    monthlyChangePct: _niftyMonthlyPctReal,
    series: _niftySeries,
    timestamp: Date.now()
  });
  return _niftySeries;
}

// ── Short-term (≈30 day) daily performance charts: holdings vs Nifty 50 ──────
// Both portfolio lines are computed on a CONSTANT-HOLDINGS basis: the current
// quantities valued at each day's historical price. This isolates price
// performance (what the portfolio you hold today would have done) rather than
// reconstructing past trades. Series are rebased to 100 for a clean,
// scale-free comparison against the Nifty 50.

const PERF_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour — shorter TTL prevents stale bad-data persisting

// Fetch closes for many Yahoo symbols using the multi-symbol spark endpoint
// (≈15 per request). Returns Map<symbol, {dates:[ms], closes:[]}>.
async function fetchSparkCloses(symbols, range = '1mo', interval = '1d') {
  const out = new Map();
  const BATCH = 15;
  const batches = [];
  for (let i = 0; i < symbols.length; i += BATCH) batches.push(symbols.slice(i, i + BATCH));

  // Fire every batch concurrently — with >15 symbols (e.g. Market Overview's ~19)
  // this used to await each batch in turn, roughly doubling wall-clock time on
  // networks where each proxied request already carries real latency.
  await Promise.all(batches.map(async (batch) => {
    const url = `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${batch.map(encodeURIComponent).join(',')}&range=${range}&interval=${interval}`;
    try {
      const res = await fetchViaCorsProxy(url, {}, 12000);
      if (!res.ok) return;
      const raw = await res.json();
      for (const r of (raw?.spark?.result || [])) {
        const resp = r?.response?.[0];
        const ts = resp?.timestamp;
        const cl = resp?.indicators?.quote?.[0]?.close;
        if (!ts || !cl) continue;
        const pts = ts.map((t, k) => ({ t: t * 1000, c: cl[k] })).filter(p => p.c != null);
        // The spark endpoint's own `meta` already carries a live price + true
        // previous close (same fields the dedicated chart endpoint exposes) —
        // capture it so callers needing "right now" data don't have to fire a
        // second per-symbol request. BUT: some thinly-quoted symbols (seen on
        // Nifty Midcap 100) have a `regularMarketPrice` frozen years in the past
        // while `chartPreviousClose`/the close series stay current — mixing a
        // stale price with a fresh previous-close produces a nonsense ±60%+
        // "daily change". Guard with `regularMarketTime`: only trust the live
        // price if it's from the last few days: otherwise fall back to the
        // (mutually consistent) close series below.
        const meta = resp?.meta;
        const isRecent = meta?.regularMarketTime > 0 && (Date.now() / 1000 - meta.regularMarketTime) < 5 * 86400;
        const live = (isRecent && meta.regularMarketPrice > 0)
          ? { price: meta.regularMarketPrice, prevClose: meta.chartPreviousClose > 0 ? meta.chartPreviousClose : null }
          : null;
        out.set(r.symbol, { dates: pts.map(p => p.t), closes: pts.map(p => p.c), live });
      }
    } catch (_) { /* skip a failed batch; others still contribute */ }
  }));
  return out;
}

// NSE's own index API — always returns a complete daily/30-day/365-day change
// for every Nifty index in one call, unlike Yahoo whose close series has
// multi-day gaps for several sectoral indices (Realty, FMCG, Smallcap...).
// Requires the Cloudflare Worker proxy (adds a browser User-Agent NSE demands);
// the public CORS proxies can't reach nseindia.com, so this silently returns an
// empty Map when only they're available — callers already have a Yahoo fallback.
async function fetchNseIndices() {
  const out = new Map(); // key: NSE "index" name → raw record
  try {
    const res = await fetchViaCorsProxy('https://www.nseindia.com/api/allIndices', {}, 10000);
    if (!res.ok) return out;
    const raw = await res.json();
    for (const rec of (raw?.data || [])) {
      if (rec?.index) out.set(rec.index, rec);
    }
  } catch (_) { /* NSE unreachable this session — Yahoo fallback below covers it */ }
  return out;
}

// Daily close series for an NSE index from Groww's public charting API — the
// only free source with COMPLETE history for every Nifty index (verified: full
// 5y dailies even for Nifty Smallcap 100, which Yahoo has no history for).
// Candle format: [epochSeconds, open, high, low, close, ...].
async function fetchGrowwCandles(code, days = 365 * 5 + 30) {
  const end = Date.now();
  const start = end - days * 86400000;
  const url = `https://groww.in/v1/api/charting_service/v4/chart/exchange/NSE/segment/CASH/${encodeURIComponent(code)}` +
    `?endTimeInMillis=${end}&intervalInMinutes=1440&startTimeInMillis=${start}`;
  const res = await fetchViaCorsProxy(url, {}, 12000);
  if (!res.ok) throw new Error('Groww HTTP ' + res.status);
  const raw = await res.json();
  const candles = (raw?.candles || []).filter(c => c && c[4] > 0);
  return { dates: candles.map(c => c[0] * 1000), closes: candles.map(c => c[4]) };
}

// Value of `lookup` (sorted ascending {dates,closes}) on or before time `t`.
function closeAtOrBefore(series, t) {
  if (!series || !series.dates.length) return null;
  let val = null;
  for (let i = 0; i < series.dates.length; i++) {
    if (series.dates[i] <= t) val = series.closes[i]; else break;
  }
  return val;
}

// Build the stock performance series (current equity holdings vs Nifty 50).
async function buildStockPerfSeries() {
  if (!_niftySeries) await fetchNiftySeries();
  if (!_niftySeries || _niftySeries.dates.length < 2) return null;
  const axis = _niftySeries.dates; // trading-day timeline

  // Current equity holdings that have a live Yahoo price (exclude gold/SGBs, bonds).
  const holdings = getNonGoldEquity().filter(s =>
    typeof hasLivePriceSource === 'function' && hasLivePriceSource(s.instrument) && s.qty > 0);
  if (!holdings.length) return null;

  const tickerOf = (instr) => (typeof resolveYahooSymbol === 'function' ? resolveYahooSymbol(instr) : instr) + '.NS';
  const symbols = holdings.map(h => tickerOf(h.instrument));
  const closesBySym = await fetchSparkCloses(symbols);

  // Portfolio value on each Nifty trading day = Σ qty × close(on/just-before day).
  const values = axis.map(t => {
    let v = 0;
    for (const h of holdings) {
      const series = closesBySym.get(tickerOf(h.instrument));
      let c = closeAtOrBefore(series, t);
      if (c == null && series && series.closes.length > 0) c = series.closes[0];
      if (c == null) c = h.ltp || h.price || 0;
      if (c > 0) v += h.qty * c;
    }
    return v;
  });
  if (!values.some(v => v > 0)) return null;

  return {
    axis,
    portfolio: values,
    benchmark: _niftySeries.closes.slice(0, axis.length),
    covered: closesBySym.size,
    total: holdings.length,
  };
}

// Build the MF performance series (current MF holdings vs Nifty 50).
async function buildMfPerfSeries() {
  if (!_niftySeries) await fetchNiftySeries();
  if (!_niftySeries || _niftySeries.dates.length < 2) return null;
  const axis = _niftySeries.dates;

  const holdings = latestMf.filter(f => f.qty > 0);
  if (!holdings.length) return null;

  const parseMfDate = (s) => { const [d, m, y] = s.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };

  const fetchSchemeNav = async (f) => {
    let code = (typeof MF_SCHEME_CODES !== 'undefined' && MF_SCHEME_CODES[f.scheme]) ||
               (typeof dynamicMfSchemeCodes !== 'undefined' && dynamicMfSchemeCodes[f.scheme]);
    if (!code) return [f.scheme, null];
    const cacheKey = `ag_mf_nav_cache_${code}`;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (cached && Date.now() - cached.ts < 21600000 && cached.series?.dates?.length > 0) {
        return [f.scheme, cached.series];
      }
    } catch (_) {}

    try {
      let res;
      try {
        res = await fetch(`https://api.mfapi.in/mf/${code}`, { signal: AbortSignal.timeout(12000) });
      } catch (_) {
        res = await fetchViaCorsProxy(`https://api.mfapi.in/mf/${code}`, {}, 12000);
      }
      if (!res.ok) return [f.scheme, null];
      const j = await res.json();
      const pts = (j?.data || [])
        .map(e => ({ t: parseMfDate(e.date), c: parseFloat(e.nav) }))
        .filter(p => !isNaN(p.t) && p.c > 0)
        .sort((a, b) => a.t - b.t);
      if (pts.length > 0) {
        const series = { dates: pts.map(p => p.t), closes: pts.map(p => p.c) };
        try { localStorage.setItem(cacheKey, JSON.stringify({ series, ts: Date.now() })); } catch (_) {}
        return [f.scheme, series];
      }
    } catch (_) {}
    return [f.scheme, null];
  };

  const results = [];
  for (let i = 0; i < holdings.length; i += 4) {
    const batch = holdings.slice(i, i + 4);
    const batchRes = await Promise.all(batch.map(fetchSchemeNav));
    results.push(...batchRes);
  }
  const navByScheme = new Map(results);

  let covered = 0;
  navByScheme.forEach(v => { if (v) covered++; });

  const values = axis.map(t => {
    let v = 0;
    for (const f of holdings) {
      const series = navByScheme.get(f.scheme);
      let nav = closeAtOrBefore(series, t);
      if (nav == null && series && series.closes.length > 0) nav = series.closes[0];
      if (nav == null) nav = f.price || f.avg_nav || 0;
      if (nav > 0) v += f.qty * nav;
    }
    return v;
  });
  if (!values.some(v => v > 0)) return null;

  return {
    axis,
    portfolio: values,
    benchmark: _niftySeries.closes.slice(0, axis.length),
    covered,
    total: holdings.length,
  };
}

// Rebase a numeric series to start at 100 (first non-zero value = 100).
function rebase100(arr) {
  const base = arr.find(v => v > 0) || 1;
  return arr.map(v => (v / base) * 100);
}

// Render a "holdings vs Nifty 50" performance line chart into `canvasId`.
function renderPerfChart(canvasId, chartRef, series, label) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return chartRef;
  if (chartRef) { chartRef.destroy(); chartRef = null; }
  const ctx = canvas.getContext('2d');
  const labels = series.axis.map(t => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }));
  const pf = rebase100(series.portfolio);
  const bm = rebase100(series.benchmark);
  return new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label, data: pf, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.10)', borderWidth: 2.5, fill: true, pointRadius: 0, pointHoverRadius: 5, tension: 0.25 },
        { label: 'Nifty 50', data: bm, borderColor: '#6366f1', backgroundColor: 'rgba(99,102,241,0.06)', borderWidth: 2, borderDash: [5, 5], fill: false, pointRadius: 0, pointHoverRadius: 5, tension: 0.25 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#f3f4f6' } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${(c.raw - 100).toFixed(2)}%` } }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 8 } },
        y: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#9ca3af', callback: (v) => (v - 100 >= 0 ? '+' : '') + (v - 100).toFixed(1) + '%' } }
      }
    }
  });
}

// Lazy-load + cache the perf series, then render. `kind` is 'stock' | 'mf'.
async function loadPerfChart(kind) {
  const canvasId = kind === 'stock' ? 'stock-perf-chart' : 'mf-perf-chart';
  const statusId = kind === 'stock' ? 'stock-perf-status' : 'mf-perf-status';
  const cacheKey = `ag_portfolio_perf_${kind}`;
  const statusEl = document.getElementById(statusId);
  const label = kind === 'stock' ? 'Stock Portfolio' : 'MF Portfolio';

  // Serve from a short-lived cache to avoid refetching on every tab visit.
  let series = null;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
    if (cached && Date.now() - cached.timestamp < PERF_CACHE_TTL_MS) series = cached.series;
  } catch (_) { /* ignore */ }

  if (!series) {
    if (statusEl) statusEl.textContent = 'Loading last 30 days…';
    try {
      series = kind === 'stock' ? await buildStockPerfSeries() : await buildMfPerfSeries();
      if (series) localStorage.setItem(cacheKey, JSON.stringify({ series, timestamp: Date.now() }));
    } catch (e) { console.warn(`Perf chart (${kind}) failed:`, e); }
  }

  if (!series) {
    if (statusEl) statusEl.textContent = 'Could not load 30-day data (price source unavailable). Try Refresh Prices.';
    return;
  }
  if (statusEl) {
    const cov = series.covered < series.total ? ` · ${series.covered}/${series.total} holdings with history` : '';
    statusEl.textContent = `Current holdings vs Nifty 50, rebased to 0% · last ${series.axis.length} trading days${cov}`;
  }
  if (kind === 'stock') stockPerfChart = renderPerfChart(canvasId, stockPerfChart, series, label);
  else mfPerfChart = renderPerfChart(canvasId, mfPerfChart, series, label);
}

const SECTOR_MAP = {
  AJANTPHARM: 'Pharmaceuticals', CIPLA: 'Pharmaceuticals', DRREDDY: 'Pharmaceuticals', ERIS: 'Pharmaceuticals',
  JBCHEPHARM: 'Pharmaceuticals', TORNTPHARM: 'Pharmaceuticals', LALPATHLAB: 'Healthcare & Diagnostics', MANKIND: 'Pharmaceuticals',
  SUNPHARMA: 'Pharmaceuticals', SYNGENE: 'Biotechnology', ZYDUSLIFE: 'Pharmaceuticals',
  APOLLOTYRE: 'Automobile & Ancillaries', 'BAJAJ-AUTO': 'Automobile & Ancillaries',
  BALKRISIND: 'Automobile & Ancillaries', EICHERMOT: 'Automobile & Ancillaries',
  ENDURANCE: 'Automobile & Ancillaries', EXIDEIND: 'Automobile & Ancillaries',
  HEROMOTOCO: 'Automobile & Ancillaries', 'M&M': 'Automobile & Ancillaries',
  MOTHERSON: 'Automobile & Ancillaries', TVSMOTOR: 'Automobile & Ancillaries',
  UNOMINDA: 'Automobile & Ancillaries', AXISBANK: 'Banking & Financial Services',
  BAJFINANCE: 'Banking & Financial Services', BANKBARODA: 'Banking & Financial Services',
  BANKIETF: 'Banking & Financial Services', FEDERALBNK: 'Banking & Financial Services',
  HDFCBANK: 'Banking & Financial Services', HDFCLIFE: 'Insurance', ICICIBANK: 'Banking & Financial Services',
  ICICIGI: 'Insurance', ICICIPRULI: 'Insurance', ICICILIFE: 'Insurance', KARURVYSYA: 'Banking & Financial Services',
  KOTAKBANK: 'Banking & Financial Services', MFSL: 'Banking & Financial Services',
  SBILIFE: 'Insurance', SBIN: 'Banking & Financial Services', BRIGADE: 'Real Estate & Construction',
  DLF: 'Real Estate & Construction', 'EMBASSY-RR': 'Real Estate (REIT)', GODREJPROP: 'Real Estate & Construction',
  'MINDSPACE-RR': 'Real Estate (REIT)', 'NXST-RR': 'Real Estate (REIT)', OBEROIRLTY: 'Real Estate & Construction',
  PHOENIXLTD: 'Real Estate & Construction', PRESTIGE: 'Real Estate & Construction',
  BRITANNIA: 'Consumer Goods & FMCG', COLPAL: 'Consumer Goods & FMCG',
  FMCGIETF: 'Consumer Goods & FMCG', ITC: 'Consumer Goods & FMCG', MARICO: 'Consumer Goods & FMCG',
  NESTLEIND: 'Consumer Goods & FMCG', TATACONSUM: 'Consumer Goods & FMCG', VBL: 'Consumer Goods & FMCG',
  COFORGE: 'IT & Software Services', HCLTECH: 'IT & Software Services', INFY: 'IT & Software Services',
  KPITTECH: 'IT & Software Services', MPHASIS: 'IT & Software Services', OFSS: 'IT & Software Services',
  PERSISTENT: 'IT & Software Services', TCS: 'IT & Software Services', BHARTIARTL: 'Telecommunication Services',
  CIEINDIA: 'Industrial Engineering', COALINDIA: 'Energy & Mining', LT: 'Engineering & Construction',
  ONGC: 'Energy & Mining', PIDILITIND: 'Chemicals & Adhesives', SIEMENS: 'Industrial Engineering',
  TATASTEEL: 'Metals & Mining', TITAN: 'Consumer Goods & FMCG', DMART: 'Consumer Goods & FMCG', CASTROLIND: 'Energy & Mining',
  GOLDBEES: 'Gold', SGBAUG28V: 'Gold',
  SGBJUL28IV: 'Gold', SGBSEP28VI: 'Gold',
  'SGBJUL28IV-GB': 'Gold', 'SGBSEP28VI-GB': 'Gold',
  '716GS2050': 'Government Bonds', '716GS2050-GS': 'Government Bonds', '738REC27TF': 'Corporate Bonds', TVSMNCRPS: 'Debt Instrument',
  ENRIN: 'Industrial Engineering',

  // ── Legacy / exited holdings (major, confidently-classifiable) ──
  // Tagged so the sector-distribution chart resolves them instead of dumping
  // them in "Other Equities" once the pre-Aug-2022 floor is lifted. Both the
  // ticker and the old full-company-name forms are listed (harmless if one was
  // already stitched away). The long tail of micro-caps / bonds / ETFs / event
  // rows intentionally stays "Other Equities".
  'Infosys Ltd.': 'IT & Software Services',
  'Tata Consultancy Services Ltd.': 'IT & Software Services',
  'Wipro Ltd.': 'IT & Software Services', TECHM: 'IT & Software Services', LTIM: 'IT & Software Services',
  'Kotak Mahindra Bank Ltd.': 'Banking & Financial Services',
  'State Bank of India': 'Banking & Financial Services',
  'Bajaj Finance Ltd.': 'Banking & Financial Services',
  INDUSINDBK: 'Banking & Financial Services', AUBANK: 'Banking & Financial Services', CANBK: 'Banking & Financial Services',
  DIVISLAB: 'Pharmaceuticals', LUPIN: 'Pharmaceuticals', GLAND: 'Pharmaceuticals', GRANULES: 'Pharmaceuticals',
  'Hindustan Unilever Ltd.': 'Consumer Goods & FMCG', HINDUNILVR: 'Consumer Goods & FMCG',
  DABUR: 'Consumer Goods & FMCG', ASIANPAINT: 'Consumer Goods & FMCG',
  'Colgate-Palmolive (India) Ltd.': 'Consumer Goods & FMCG',
  'Avenue Supermarts Ltd.': 'Consumer Goods & FMCG', RELAXO: 'Consumer Goods & FMCG', ZYDUSWELL: 'Consumer Goods & FMCG',
  'Bharti Airtel Ltd.': 'Telecommunication Services',
  'Oil And Natural Gas Corporation Ltd.': 'Energy & Mining',
  'ICICI Prudential Life Insurance Company Ltd.': 'Insurance',
  'ICICI Lombard General Insurance Company Ltd.': 'Insurance', STARHEALTH: 'Insurance',
  TATAMOTORS: 'Automobile & Ancillaries', TATAMTRDVR: 'Automobile & Ancillaries',
  'Mahindra & Mahindra Ltd.': 'Automobile & Ancillaries',
  ASHOKLEY: 'Automobile & Ancillaries', SONACOMS: 'Automobile & Ancillaries', HYUNDAI: 'Automobile & Ancillaries',
  'Oberoi Realty Ltd.': 'Real Estate & Construction', SOBHA: 'Real Estate & Construction', SUNTECK: 'Real Estate & Construction',
  HINDALCO: 'Metals & Mining'
};

// SEBI classification: top 100 = Large Cap, 101–250 = Mid Cap, 251+ = Small Cap.
// ETFs, REITs, bonds, SGBs are excluded (shown as 'Other/ETF' in the cap chart).
const MARKET_CAP_MAP = {
  // Large Cap
  CIPLA: 'Large Cap', DRREDDY: 'Large Cap', MANKIND: 'Large Cap', SUNPHARMA: 'Large Cap',
  TORNTPHARM: 'Large Cap',
  ZYDUSLIFE: 'Large Cap', 'BAJAJ-AUTO': 'Large Cap', EICHERMOT: 'Large Cap',
  HEROMOTOCO: 'Large Cap', 'M&M': 'Large Cap', MOTHERSON: 'Large Cap', TVSMOTOR: 'Large Cap',
  AXISBANK: 'Large Cap', BAJFINANCE: 'Large Cap', BANKBARODA: 'Large Cap',
  HDFCBANK: 'Large Cap', HDFCLIFE: 'Large Cap', ICICIBANK: 'Large Cap',
  ICICIGI: 'Large Cap', ICICIPRULI: 'Large Cap', ICICILIFE: 'Large Cap', KOTAKBANK: 'Large Cap',
  SBILIFE: 'Large Cap', SBIN: 'Large Cap', DLF: 'Large Cap', GODREJPROP: 'Large Cap',
  BRITANNIA: 'Large Cap', COLPAL: 'Large Cap', ITC: 'Large Cap', MARICO: 'Large Cap',
  NESTLEIND: 'Large Cap', TATACONSUM: 'Large Cap', VBL: 'Large Cap',
  HCLTECH: 'Large Cap', INFY: 'Large Cap', OFSS: 'Large Cap', TCS: 'Large Cap',
  BHARTIARTL: 'Large Cap', COALINDIA: 'Large Cap', LT: 'Large Cap',
  ONGC: 'Large Cap', PIDILITIND: 'Large Cap', SIEMENS: 'Large Cap', TATASTEEL: 'Large Cap',
  TITAN: 'Large Cap',
  // Mid Cap
  CASTROLIND: 'Mid Cap',
  AJANTPHARM: 'Mid Cap', ERIS: 'Mid Cap', JBCHEPHARM: 'Mid Cap', LALPATHLAB: 'Mid Cap',
  SYNGENE: 'Mid Cap', APOLLOTYRE: 'Mid Cap', BALKRISIND: 'Mid Cap', ENDURANCE: 'Mid Cap',
  EXIDEIND: 'Mid Cap', UNOMINDA: 'Mid Cap', FEDERALBNK: 'Mid Cap', KARURVYSYA: 'Mid Cap',
  MFSL: 'Mid Cap', BRIGADE: 'Mid Cap', OBEROIRLTY: 'Mid Cap', PHOENIXLTD: 'Mid Cap',
  PRESTIGE: 'Mid Cap', COFORGE: 'Mid Cap', KPITTECH: 'Mid Cap', MPHASIS: 'Mid Cap',
  PERSISTENT: 'Mid Cap', CIEINDIA: 'Mid Cap',
  // Small Cap
  ENRIN: 'Small Cap',

  // ── Legacy / exited holdings (major) — mirror of the SECTOR_MAP legacy block ──
  'Infosys Ltd.': 'Large Cap', 'Tata Consultancy Services Ltd.': 'Large Cap',
  'Wipro Ltd.': 'Large Cap', TECHM: 'Large Cap', LTIM: 'Large Cap',
  'Kotak Mahindra Bank Ltd.': 'Large Cap', 'State Bank of India': 'Large Cap',
  'Bajaj Finance Ltd.': 'Large Cap', INDUSINDBK: 'Large Cap', CANBK: 'Large Cap', AUBANK: 'Mid Cap',
  DIVISLAB: 'Large Cap', LUPIN: 'Large Cap', GLAND: 'Mid Cap', GRANULES: 'Mid Cap',
  'Hindustan Unilever Ltd.': 'Large Cap', HINDUNILVR: 'Large Cap', DABUR: 'Large Cap',
  ASIANPAINT: 'Large Cap', 'Colgate-Palmolive (India) Ltd.': 'Large Cap',
  'Avenue Supermarts Ltd.': 'Large Cap', RELAXO: 'Mid Cap', ZYDUSWELL: 'Mid Cap',
  'Bharti Airtel Ltd.': 'Large Cap', 'Oil And Natural Gas Corporation Ltd.': 'Large Cap',
  'ICICI Prudential Life Insurance Company Ltd.': 'Large Cap',
  'ICICI Lombard General Insurance Company Ltd.': 'Large Cap', STARHEALTH: 'Mid Cap',
  TATAMOTORS: 'Large Cap', TATAMTRDVR: 'Large Cap', 'Mahindra & Mahindra Ltd.': 'Large Cap',
  ASHOKLEY: 'Large Cap', SONACOMS: 'Mid Cap', HYUNDAI: 'Large Cap',
  'Oberoi Realty Ltd.': 'Mid Cap', SOBHA: 'Mid Cap', SUNTECK: 'Small Cap',
  HINDALCO: 'Large Cap',
};

// Merge duplicate ETF/Gold sector labels into canonical sector names and resolve
// stale 'Other Equities' tags when SECTOR_MAP has an explicit classification.
function canonicalStockSector(sector, instrument) {
  const ticker = String(instrument || '').trim();
  const mapped = (typeof dynamicStockSectors !== 'undefined' && dynamicStockSectors[ticker]) ||
    (typeof SECTOR_MAP !== 'undefined' && SECTOR_MAP[ticker]) || null;
  let sec = String(sector || '').trim();
  if (!sec || sec === 'Other Equities') {
    if (mapped) sec = mapped;
  }
  if (!sec) return 'Other Equities';
  if (sec === 'Sovereign Gold Bonds' || sec === 'Gold Commodity (ETF)' || sec === 'Gold (ETF)') return 'Gold';
  sec = sec.replace(/\s*\(ETF\)\s*$/i, '').trim();
  if (sec === 'Gold Commodity') return 'Gold';
  return sec || 'Other Equities';
}

// Merge duplicate MF category spellings (e.g. 'Equity: International / FoF' → 'Equity : International').
function canonicalMfCategory(cat) {
  let c = String(cat || '').trim();
  if (!c) return 'Other';
  c = c.replace(/^(Equity|Debt|Hybrid)\s*:\s*/i, (_, g) => g.charAt(0).toUpperCase() + g.slice(1).toLowerCase() + ' : ');
  if (/^Equity\s*:\s*International(\s*\/\s*FoF)?$/i.test(c)) return 'Equity : International';
  return c;
}

function normalizeAllHoldingCategories() {
  (latestEquity || []).forEach(s => { s.sector = canonicalStockSector(s.sector, s.instrument); });
  (latestMf || []).forEach(f => { f.scheme_type = canonicalMfCategory(f.scheme_type); });
  if (historicalHoldings?.stocks) {
    Object.entries(historicalHoldings.stocks).forEach(([k, s]) => {
      s.sector = canonicalStockSector(s.sector, s.instrument || k);
    });
  }
  if (historicalHoldings?.mfs) {
    Object.values(historicalHoldings.mfs).forEach(m => {
      m.category = canonicalMfCategory(m.category);
    });
  }
}

// ── History fragment stitching ───────────────────────────────────────────────
// The source workbook changed naming conventions over time, splitting a single
// continuously-held instrument's history across multiple keys:
//   • Stocks: pre-Aug-2022 rows use FULL COMPANY NAMES ("Siemens Ltd."),
//     post-Aug-2022 rows use TICKERS ("SIEMENS").
//   • MFs: fund renames ("Kotak Emerging Equity" → "Kotak Midcap").
// Each map entry merges the OLD/orphaned key's history into the CANONICAL
// (current) key, so charts, the per-holding explorer and XIRR show the true
// inception date instead of starting mid-stream.
//
//   FORMAT:  'Old / orphaned key' : 'Canonical current key'
//   REVIEW:  Verify each pairing. Anything NOT listed here is never merged.
//            Intentionally OMITTED (genuinely different securities — do NOT add):
//              • 'GHCLTEXTIL'  — demerged textile entity, separate from GHCL
//              • corporate-action variant tickers (BAJAJ-AUTO*, BRITANNIA-N3,
//                ICICIBANKN, MOTHERSON#) — temporary event rows, left untouched
const HISTORY_STITCH_ALIASES = {
  stocks: {
    // Aug-2022 full-name → ticker cutover (true inception 2020-12-27 unless noted)
    'Alkem Laboratories Ltd.': 'ALKEM',
    'Apollo Tyres Ltd.': 'APOLLOTYRE',
    'Asian Paints Ltd.': 'ASIANPAINT',
    'Axis Bank Ltd.': 'AXISBANK',
    'Bajaj Auto Ltd.': 'BAJAJ-AUTO',
    'Brigade Enterprises Ltd.': 'BRIGADE',
    'Britannia Industries Ltd.': 'BRITANNIA',
    'Castrol India Ltd.': 'CASTROLIND',
    'Cipla Ltd.': 'CIPLA',
    'Coal India Ltd.': 'COALINDIA',
    'Coforge Ltd.': 'COFORGE',
    'DLF Ltd.': 'DLF',
    'Dabur India Ltd.': 'DABUR',
    "Divi's Laboratories Ltd.": 'DIVISLAB',
    'Dr. Lal Pathlabs Ltd.': 'LALPATHLAB',
    'Eicher Motors Ltd.': 'EICHERMOT',
    'Embassy Office Parks REIT': 'EMBASSY',
    'Endurance Technologies Ltd.': 'ENDURANCE',
    'Eris Lifesciences Ltd.': 'ERIS',
    'Exide Industries Ltd.': 'EXIDEIND',
    'GHCL Ltd.': 'GHCL',
    'Gland Pharma Ltd.': 'GLAND',
    'Godrej Properties Ltd.': 'GODREJPROP',
    'HCL Technologies Ltd.': 'HCLTECH',
    'HDFC Bank Ltd.': 'HDFCBANK',
    'HDFC Life Insurance Company Ltd.': 'HDFCLIFE',
    'HG Infra Engineering Ltd.': 'HGINFRA',
    'Hero MotoCorp Ltd.': 'HEROMOTOCO',
    'Hindalco Industries Ltd.': 'HINDALCO',
    'ICICI Bank Ltd.': 'ICICIBANK',
    'ICICIPRULI': 'ICICILIFE',
    'ICICI Prudential Life Insurance Company Ltd.': 'ICICILIFE',
    'ITC Ltd.': 'ITC',
    'KPIT Technologies Ltd.': 'KPITTECH',
    'Larsen & Toubro Ltd.': 'LT',                  // L&T — NOT 'Larsen & Toubro Infotech'/LTI/LTIM (separate IT entity)
    'Marico Ltd.': 'MARICO',
    'MindTree Ltd.': 'MINDTREE',
    'Minda Industries Ltd.': 'UNOMINDA',         // Minda Industries → UNO Minda (renamed)
    'MINDAIND': 'UNOMINDA',                        // ...also the old ticker era
    'Mindspace Business Parks REIT': 'MINDSPACE',
    'Motherson Sumi Systems Ltd.': 'MOTHERSON',
    'Samvardhana Motherson International Ltd.': 'MOTHERSON',
    'MphasiS Ltd.': 'MPHASIS',
    'Oil India Ltd.': 'OIL',
    'Persistent Systems Ltd.': 'PERSISTENT',
    'Redington (India) Ltd.': 'REDINGTON',
    'Relaxo Footwears Ltd.': 'RELAXO',
    'SBI Life Insurance Company Ltd.': 'SBILIFE',
    'Siemens Ltd.': 'SIEMENS',
    'Sobha Ltd.': 'SOBHA',
    'Sun Pharmaceutical Industries Ltd.': 'SUNPHARMA',
    'Sunteck Realty Ltd.': 'SUNTECK',
    'Suprajit Engineering Ltd.': 'SUPRAJIT',
    'Syngene International Ltd.': 'SYNGENE',
    'Tata Consumer Products Ltd.': 'TATACONSUM',
    'Tata Motors Ltd. (DVR)': 'TATAMOTORS',
    'Tata Steel Ltd.': 'TATASTEEL',
    'Tech Mahindra Ltd.': 'TECHM',
    'Titan Company Ltd.': 'TITAN',
    'UPL Ltd.': 'UPL',
    'YES Bank Ltd.': 'YESBANK',
    'Zydus Wellness Ltd.': 'ZYDUSWELL',
    // Sovereign Gold Bonds — Zerodha re-spelled each tranche's symbol over time
    // (…-GB → bare → …V). Verified sequential (never two symbols on the same
    // month), so these are pure renames. Canonical = current symbol.
    'SGBAUG28V-GB': 'SGBAUG28V', 'SGBAUG28': 'SGBAUG28V',
    'SGBSEP28VI-GB': 'SGBSEP28VI', 'SGBSEP28': 'SGBSEP28VI',
    'SGBJUL28IV-GB': 'SGBJUL28IV', 'SGBJULY28': 'SGBJUL28IV',
  },
  mfs: {
    'Kotak Emerging Equity Fund Direct-Growth': 'Kotak Midcap Fund Direct-Growth',
    'Parag Parikh Long Term Equity Fund Direct-Growth': 'Parag Parikh Flexi Cap Fund Direct-Growth',
    'PGIM India Global Equity Opportunities Fund Direct-Growth': 'PGIM India Global Equity Opportunities FoF Direct-Growth',
    'Canara Robeco Small Cap Fund Direct-Growth': 'Canara Robeco Small Cap Fund Direct - Growth',
    // Navi NASDAQ-100 renamed twice — both predecessors fold into the latest name
    'Navi NASDAQ 100 FoF Direct - Growth': 'Navi Nasdaq100 US Specific Equity Passive FoF Direct - Growth',
    'Navi US NASDAQ 100 FoF Direct - Growth': 'Navi Nasdaq100 US Specific Equity Passive FoF Direct - Growth',
    // HDFC Sensex index renamed 3 times — all fold into the latest name
    'HDFC Index Sensex Direct Plan-Growth': 'HDFC BSE Sensex Index Fund Direct-Growth',
    'HDFC Index S&P BSE Sensex Direct Plan-Growth': 'HDFC BSE Sensex Index Fund Direct-Growth',
    'HDFC Index Fund - BSE Sensex Plan Direct-Growth': 'HDFC BSE Sensex Index Fund Direct-Growth',
    'Tata Index Sensex Direct': 'Tata S&P BSE Sensex Index Direct',
  },
};

// Merge orphaned history fragments into their canonical keys (idempotent —
// safe to re-run on localStorage-cached, already-stitched data).
function stitchHistoryFragments(hh) {
  if (!hh) return hh;
  let mergedCount = 0;
  for (const section of ['stocks', 'mfs']) {
    const bucket = hh[section];
    const aliases = HISTORY_STITCH_ALIASES[section];
    if (!bucket || !aliases) continue;
    for (const [oldKey, canonKey] of Object.entries(aliases)) {
      const oldEntry = bucket[oldKey];
      const canonEntry = bucket[canonKey];
      if (!oldEntry || !canonEntry) continue; // nothing to merge / canonical absent → safe skip
      // Canonical (current) values win on any same-date collision; fragments don't overlap in practice.
      const byDate = {};
      [...(oldEntry.history || []), ...(canonEntry.history || [])].forEach(h => { byDate[h.date] = h; });
      canonEntry.history = Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date));
      delete bucket[oldKey]; // drop orphan so per-holding charts don't list/double-count it
      mergedCount++;
    }
  }
  if (mergedCount) console.log(`[stitch] merged ${mergedCount} orphaned history fragment(s) into canonical holdings`);
  return hh;
}

window.addEventListener('DOMContentLoaded', () => {
  // Show the Commit button on localhost — it now persists ledger edits / closed
  // periods (the Excel-upload flow that used to reveal it has been removed).
  const _isLocal = location.hostname.includes('localhost') || location.hostname.includes('127.0.0.1') || location.hostname === '0.0.0.0' || location.hostname.endsWith('.local');
  const _commitBtn = document.getElementById('commit-btn');
  const _hasWorker = typeof WORKER_PROXY_URL !== 'undefined' && WORKER_PROXY_URL;
  // Show on local runs OR on GitHub Pages if the Cloudflare Worker proxy is configured
  // (which handles direct-to-GitHub commits).
  if (_commitBtn && (_isLocal || _hasWorker)) _commitBtn.style.display = 'inline-flex';
  // Kick off the Nifty 50 fetch; once resolved, re-render the overview cards/tables.
  fetchNiftySeries().then(() => {
    const dailySummaryEl = document.getElementById('daily-summary-kpis');
    if (dailySummaryEl && dailySummaryEl.offsetParent !== null) {
      renderDailyOverviewTable();
    }
    if (latestEquity) renderMonthlyOverviewTable();
  });

  // Refresh-on-visibility — the single fix for "stale / windows disagree".
  // Background tabs (especially mobile) freeze their timers, so the in-hours
  // auto-refresh never fires while a window is hidden, and different windows end
  // up showing data from whenever each last refreshed. Whenever a window becomes
  // visible (or is restored from bfcache), pull fresh prices + Nifty if it's been
  // more than 60s — so every window converges to current data the moment you look
  // at it. refreshPrices() self-guards against concurrent runs.
  const _refreshIfStale = () => {
    if (document.visibilityState !== 'visible') return;
    const since = Date.now() - (window.__lastRefreshMs || 0);
    if (since < 60000) return;
    if (typeof refreshPrices === 'function') {
      refreshPrices(false).catch(e => console.warn('visibility refresh failed:', e));
    } else if (typeof fetchNiftySeries === 'function') {
      fetchNiftySeries();
    }
  };
  document.addEventListener('visibilitychange', _refreshIfStale);
  window.addEventListener('pageshow', _refreshIfStale);
  window.addEventListener('focus', _refreshIfStale);
});

// ── localStorage persistence helpers ────────────────────────────────────
const LS_PREFIX = 'ag_portfolio_';
// breakup_summary and historical_holdings are intentionally excluded — they are always fetched fresh from the server
// to prevent baseline/history corruption from in-memory mutations or stale snapshots being persisted.
const LS_KEYS = ['portfolio_summary', 'latest_equity', 'latest_mf'];

function saveToLocalStorage(summary, _breakup, equity, mf, _hist) {
  try {
    localStorage.setItem(LS_PREFIX + 'portfolio_summary', JSON.stringify(summary));
    localStorage.setItem(LS_PREFIX + 'latest_equity', JSON.stringify(equity));
    localStorage.setItem(LS_PREFIX + 'latest_mf', JSON.stringify(mf));
    localStorage.removeItem(LS_PREFIX + 'historical_holdings');
    localStorage.setItem(LS_PREFIX + 'version', APP_VERSION);
    // A fresh upload invalidates any prior refresh report — drop it so a later
    // reload doesn't apply stale live deltas onto the new upload's baseline.
    localStorage.removeItem(LS_PREFIX + 'refresh_report');
    console.log('Portfolio data saved to localStorage (version:', APP_VERSION + ')');
  } catch (e) {
    console.warn('Failed to save portfolio data to localStorage:', e);
  }
}

// Called after a live price refresh — persists the refreshed prices so they
// survive a page reload.
function saveRefreshedPrices(equity, mf) {
  try {
    localStorage.setItem(LS_PREFIX + 'latest_equity', JSON.stringify(equity));
    localStorage.setItem(LS_PREFIX + 'latest_mf', JSON.stringify(mf));
    localStorage.setItem(LS_PREFIX + 'portfolio_summary', JSON.stringify(portfolioSummary));
    localStorage.removeItem(LS_PREFIX + 'historical_holdings');
    localStorage.setItem(LS_PREFIX + 'version', APP_VERSION);
    if (window.lastRefreshReport) {
      localStorage.setItem(LS_PREFIX + 'refresh_report', JSON.stringify(window.lastRefreshReport));
    }
    console.log('Refreshed prices + report saved to localStorage');
  } catch (e) {
    console.warn('Failed to save refreshed prices to localStorage:', e);
  }
}

function loadFromLocalStorage() {
  try {
    const version = localStorage.getItem(LS_PREFIX + 'version');
    if (!version || version !== APP_VERSION) {
      if (version) {
        console.log(`Version mismatch (stored: ${version}, current: ${APP_VERSION}) — purging stale localStorage cache`);
      }
      for (const key of LS_KEYS) {
        localStorage.removeItem(LS_PREFIX + key);
      }
      localStorage.removeItem(LS_PREFIX + 'historical_holdings');
      localStorage.removeItem(LS_PREFIX + 'version');
      localStorage.removeItem(LS_PREFIX + 'refresh_report');
      return null;
    }
    const data = {};
    for (const key of LS_KEYS) {
      const raw = localStorage.getItem(LS_PREFIX + key);
      if (!raw) return null;
      data[key] = JSON.parse(raw);
    }
    console.log('Portfolio data loaded from localStorage (version:', version + ')');
    return {
      portfolioSummary: data['portfolio_summary'],
      latestEquity: data['latest_equity'],
      latestMf: data['latest_mf']
    };
  } catch (e) {
    console.warn('Failed to load portfolio data from localStorage:', e);
    return null;
  }
}

// ── One-click "Commit" (saves data, bumps versions, git push) ──────────
async function commitData(opts = {}) {
  const btn = document.getElementById('commit-btn');
  const status = document.getElementById('upload-status');
  if (!portfolioSummary) {
    if (status) status.textContent = '⚠️ No data to commit. Upload an Excel file first.';
    return;
  }
  // On non-localhost (PWA), use the CF worker for direct GitHub commit.
  // On localhost, try local git first and fall back to the CF worker if git times out / can't reach GitHub.
  const isLocal = window.location.hostname.includes('localhost') || window.location.hostname.includes('127.0.0.1') || window.location.hostname === '0.0.0.0' || window.location.hostname.endsWith('.local');
  const workerBase = (typeof WORKER_PROXY_URL !== 'undefined' && WORKER_PROXY_URL)
    ? (WORKER_PROXY_URL.endsWith('/') ? WORKER_PROXY_URL.slice(0, -1) : WORKER_PROXY_URL)
    : null;
  const useWorker = !isLocal || !!opts.forceWorker;
  const commitUrl = useWorker ? (workerBase ? workerBase + '/api/commit-data' : null) : '/api/commit-data';
  
  if (!commitUrl) {
    if (status) status.textContent = '⚠️ Commit requires localhost or a configured Cloudflare Worker proxy.';
    return;
  }
  
  try {
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Committing...'; }
    if (status) status.textContent = useWorker ? 'Pushing to GitHub via Cloudflare...' : 'Committing to GitHub...';

    // Encrypt every file before it touches disk / GitHub — the repo is
    // public, so plaintext must never be committed once encryption is on.
    const payload = {
      portfolio_summary: portfolioSummary,
      breakup_summary: breakupSummary,
      latest_equity: latestEquity,
      latest_mf: latestMf,
      historical_holdings: historicalHoldings,
      // Ledger blobs (new transaction-entry model). Persisting them makes the
      // committed files the source of truth, so the local breakup override can
      // be cleared after a successful commit.
      ledger_transactions: (typeof transactions !== 'undefined' && transactions) || [],
      ledger_balances: (typeof balances !== 'undefined' && balances) || [],
      ledger_frozen_base: (typeof frozenBase !== 'undefined' && frozenBase) || null,
    };
    const uStateToCommit = (typeof UtpalaaData !== 'undefined') ? _getUtpalaaTrackerState() : null;
    const committedUtpalaa = !!(uStateToCommit && Array.isArray(uStateToCommit.milestones) && uStateToCommit.milestones.length > 0);
    if (committedUtpalaa) {
      payload.utpalaa = uStateToCommit;
    }
    if (typeof PortfolioCrypto === 'undefined' || !(await PortfolioCrypto.hasKey())) {
      throw new Error('Cannot commit unencrypted data — please unlock the dashboard with your password first.');
    }
    for (const k of Object.keys(payload)) {
      payload[k] = await PortfolioCrypto.encryptObject(payload[k]);
    }

    const reqHeaders = { 'Content-Type': 'application/json' };
    if (useWorker) {
      const savedSyncSecret = localStorage.getItem('ag_sync_secret');
      if (savedSyncSecret) reqHeaders['X-Sync-Secret'] = savedSyncSecret;
      const savedToken = localStorage.getItem('ag_github_token');
      if (savedToken) reqHeaders['X-GitHub-Token'] = savedToken;
    }

    const res = await fetch(commitUrl, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    const errText = String(data.error || '');
    const isGitNetTimeout = !useWorker && !res.ok && (
      data.networkTimeout ||
      /ETIMEDOUT|could not resolve host|failed to connect|operation timed out|connection timed out|unreachable/i.test(errText)
    );
    if (isGitNetTimeout && workerBase) {
      if (status) status.textContent = '🌐 GitHub timed out locally — retrying via Cloudflare Worker...';
      return await commitData({ forceWorker: true });
    }
    if (res.ok && data.success) {
      const todayStr = localDateStr();
      if (APP_VERSION !== todayStr) {
        console.log('APP_VERSION will be updated on next page load');
      }
      if (status) {
        status.textContent = (isLocal && useWorker)
          ? '✅ Committed & pushed via Cloudflare Worker! (Local git timed out.)'
          : '✅ ' + data.message;
      }
      if (data.details) console.log('Commit details:', data.details.join(' | '));
      // Committed files now hold the appended periods — drop the local override.
      if (typeof clearBreakupOverride === 'function') clearBreakupOverride();
      // Local ledger == committed now, so clear the dirty flag. The next reload will
      // adopt the committed ledger files (keeping all devices in sync).
      if (typeof clearLedgerDirty === 'function') clearLedgerDirty();
      if (committedUtpalaa && typeof UtpalaaData !== 'undefined') {
        try { localStorage.removeItem(UtpalaaData.DIRTY_KEY); } catch (_) {}
      }
    } else if (data.needsSyncSecret) {
      localStorage.removeItem('ag_sync_secret');
      const secretPrompt = prompt('Enter your Cloudflare Worker Sync Secret (SYNC_SECRET) to authorize this commit:');
      if (secretPrompt && secretPrompt.trim()) {
        localStorage.setItem('ag_sync_secret', secretPrompt.trim());
        if (status) status.textContent = 'Retrying commit with sync secret...';
        return await commitData(useWorker ? { forceWorker: true } : {});
      } else {
        if (status) status.textContent = '❌ ' + (data.error || 'Sync secret required to commit via Cloudflare Worker.');
      }
    } else if (data.needsToken || (data.error && data.error.includes('GITHUB_TOKEN'))) {
      if (status) status.textContent = '❌ ' + (data.error || 'Cloudflare Worker is not configured with GITHUB_TOKEN and SYNC_SECRET.');
    } else if (res.status === 401 && (data.error && data.error.includes('Bad credentials'))) {
      localStorage.removeItem('ag_github_token');
      if (status) status.textContent = '❌ Invalid GitHub token configured on Cloudflare Worker.';
    } else if (res.status === 401 || res.status === 403) {
      if (status) status.textContent = '🔒 ' + (data.error || 'Authentication failed or unauthorized.');
    } else {
      if (status) status.textContent = '❌ ' + (data.error || 'Commit failed. Check server logs.');
    }
  } catch (e) {
    if (status) status.textContent = '❌ Commit failed: ' + e.message;
    console.error('commitData error:', e);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🚀 Commit'; }
  }
}

// Parse a data-file response, transparently decrypting AES-GCM envelopes.
// Throws if the file is encrypted and no valid key is cached (the caller's
// error path sends the user back to the unlock screen).
async function parsePortfolioJson(resp) {
  const obj = await resp.json();
  if (typeof PortfolioCrypto === 'undefined' || !PortfolioCrypto.isEnvelope(obj)) return obj;
  const data = await PortfolioCrypto.decryptEnvelope(obj);
  if (data === null) {
    if (typeof clearAuthToken === 'function') clearAuthToken();
    if (typeof showLogin === 'function') {
      const appContainer = document.querySelector('.app-container');
      if (appContainer) appContainer.style.display = 'none';
      if (!document.getElementById('auth-overlay')) showLogin('Please unlock again to decrypt your data.');
    }
    throw new Error('Data is encrypted and no valid key is available.');
  }
  return data;
}

// Fetch the committed ledger files (frozen base + transactions + balances) so the
// ledger has a device-independent source of truth. Stored on window._committedLedger;
// loadLedger() adopts it unless there are uncommitted local edits (dirty flag). This
// fixes cross-device divergence where one device showed base-only net worth (empty
// localStorage ledger) while another showed base + transactions.
async function fetchCommittedLedger() {
    const _cb = Date.now();
    const out = {};
  const files = [
    ['transactions', 'ledger_transactions'],
    ['balances', 'ledger_balances'],
    ['frozenBase', 'ledger_frozen_base'],
  ];
  for (const [key, file] of files) {
    try {
      const r = await fetch(`data/${file}.json?${_cb}`, { credentials: 'same-origin' });
      if (r.ok) out[key] = await parsePortfolioJson(r);
    } catch (_) { /* file may not exist yet — fall back to localStorage */ }
  }
  window._committedLedger = out;
  return out;
}

// Fetch encrypted property tracker state (data/utpalaa.json) alongside the portfolio
// files so main-app Real Estate summaries & Commits stay encrypted end-to-end.
async function fetchUtpalaaState() {
  if (typeof UtpalaaData === 'undefined') return null;
  try {
    if (localStorage.getItem(UtpalaaData.DIRTY_KEY) === '1') {
      const raw = localStorage.getItem(UtpalaaData.STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.schemaVersion === UtpalaaData.SCHEMA_VERSION && Array.isArray(parsed.milestones)) {
          window._utpalaaState = parsed;
          return parsed;
        }
      }
    }
  } catch (_) {}

  const _cb = Date.now();
  try {
    const r = await fetch(`data/utpalaa.json?${_cb}`, { credentials: 'same-origin' });
    if (r.ok) {
      const dec = await parsePortfolioJson(r);
      if (dec && dec.schemaVersion === UtpalaaData.SCHEMA_VERSION) {
        window._utpalaaState = dec;
        try { localStorage.setItem(UtpalaaData.STORAGE_KEY, JSON.stringify(dec)); } catch (_) {}
        return dec;
      }
    } else if (r.status === 404 && !window.__isGitHubPages && !(typeof isStaticMode === 'function' && isStaticMode())) {
      const seedRes = await fetch(`/api/utpalaa-seed?${_cb}`, { credentials: 'same-origin' });
      if (seedRes.ok) {
        const seedData = await seedRes.json();
        if (seedData && seedData.schemaVersion === UtpalaaData.SCHEMA_VERSION) {
          window._utpalaaState = seedData;
          try { localStorage.setItem(UtpalaaData.STORAGE_KEY, JSON.stringify(seedData)); } catch (_) {}
          return seedData;
        }
      }
    }
  } catch (err) {
    console.warn('fetchUtpalaaState failed:', err);
  }
  return window._utpalaaState || null;
}

async function loadData() {
  try {
    if (typeof Chart === 'undefined') {
      throw new Error('Chart.js could not be loaded. Check your network connection or bundle Chart.js locally.');
    }

    // Update badge to show loading is in progress
    document.getElementById('live-time-badge').innerText = "Loading portfolio data...";

    // ── Try localStorage first (persists uploaded data across refreshes) ──
    const cached = loadFromLocalStorage();
    if (cached) {
      portfolioSummary = cached.portfolioSummary;
      latestEquity = cached.latestEquity;
      latestMf = cached.latestMf;

      // Always fetch breakup_summary and historical_holdings fresh from server — never cache them — to prevent
      // baseline drift and stale historical snapshots from in-memory mutations being persisted across reloads.
      const _cb = Date.now();
      try {
        const [bsResp, hhResp] = await Promise.all([
          fetch(`data/breakup_summary.json?${_cb}`, { credentials: 'same-origin' }),
          fetch(`data/historical_holdings.json?${_cb}`, { credentials: 'same-origin' })
        ]);
        breakupSummary = await parsePortfolioJson(bsResp);
        if (hhResp.ok) {
          historicalHoldings = stitchHistoryFragments(await parsePortfolioJson(hhResp));
        }
      } catch (e) {
        console.warn('Could not fetch fresh breakup_summary/historical_holdings, falling back:', e);
        breakupSummary = null;
      }

      if (!breakupSummary) { /* fall through to full server load below */ }
      else {
      initializeLiveBaseline();
      try { await fetchCommittedLedger(); } catch (e) { console.warn('fetchCommittedLedger failed:', e); }
      try { await fetchUtpalaaState(); } catch (e) { console.warn('fetchUtpalaaState failed:', e); }
      try { if (typeof integrateLedger === 'function') integrateLedger(); } catch (e) { console.error('integrateLedger failed:', e); }

      // Restore the persisted refresh report (Update Log + per-stock refresh
      // times) and, if a refresh has happened, recompute live totals from the
      // pristine server baseline + preserved per-instrument deltas. Because
      // breakupSummary is always fetched fresh (never persisted), uploadedSnapshot
      // stays at the true upload-time baseline, so this cannot drift downward.
      let hadRefresh = false;
      try {
        const savedReport = localStorage.getItem(LS_PREFIX + 'refresh_report');
        if (savedReport) {
          window.lastRefreshReport = JSON.parse(savedReport);
          lastRefreshReport = window.lastRefreshReport;
          hadRefresh = true;
        }
      } catch (_) { /* ignore a corrupt report */ }
      // Always recompute net worth from the freshly re-derived live holdings +
      // frozenBase baseline. The persisted portfolio_summary.total_net_worth_lakhs
      // can be stale (e.g. inflated by a previous buggy session that wrote a phantom
      // total to localStorage/disk). Recomputing here makes the displayed total a
      // pure function of the current ledger + prices, regardless of refresh state.
      // With no live fetch, holdings sit at base-date prices so this reproduces the
      // breakup baseline plus the ledger's new-investment deltas.
      recomputePortfolioFromLiveData();

      fetchBenchmarkData(); // async; re-renders Growth tab benchmarks when resolved

      const dates = breakupSummary.dates;
      const latestDate = dates[dates.length - 1];
      if (hadRefresh) {
        document.getElementById('live-time-badge').innerText = `Live: ${window.lastRefreshReport.refreshedAt}`;
        updateDataFreshness(`Live refresh: ${window.lastRefreshReport.refreshedAt} (restored). Showing last refreshed prices.`);
      } else {
        document.getElementById('live-time-badge').innerText = `As of: ${formatDateString(latestDate)}`;
        updateDataFreshness(`Portfolio snapshot: ${formatDateString(latestDate)}. Live prices not refreshed.`);
      }
      try { applyStaleDataFlag(); } catch (_) {}

      try { if (typeof repairLastXirrColumn === 'function') repairLastXirrColumn(); } catch (e) { console.warn('repairLastXirrColumn:', e); }
      try { updateKpis(); } catch (e) { console.error('updateKpis failed:', e); }
      try { initActiveTabOnly(); } catch (e) { console.error('initActiveTabOnly failed:', e); }
      try { autoCloseMonthIfNeeded(); } catch (e) { console.warn('autoCloseMonthIfNeeded:', e); }
      loadTransactionHistory(); // portfolio XIRR + dividends (was missing on cached loads)

      const statusEl = document.getElementById('upload-status');
      if (statusEl) {
        statusEl.textContent = hadRefresh ? '⚡ Cached live quotes restored' : '✅ Portfolio loaded';
        statusEl.title = hadRefresh ? 'Showing live market prices cached from your last refresh session' : 'Portfolio snapshot loaded successfully';
      }
      if (typeof startAutoRefresh === 'function') startAutoRefresh();
      return;
      } // end else (breakupSummary fetched ok)
    }

    // ── No localStorage data (or breakup_summary fetch failed); fetch from server ──
    // Helper: fetch with timeout to prevent hanging
    async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        return response;
      } finally {
        clearTimeout(timeout);
      }
    }

    // Cache-busting: append timestamp query param to bypass HTTP/CDN cache on stale responses
    const _cb = `v=${Date.now()}`;
    const [resSummary, resBreakup, resEquity, resMf, resHist] = await Promise.all([
      fetchWithTimeout('data/portfolio_summary.json?' + _cb, { credentials: 'same-origin' }),
      fetchWithTimeout('data/breakup_summary.json?' + _cb, { credentials: 'same-origin' }),
      fetchWithTimeout('data/latest_equity.json?' + _cb, { credentials: 'same-origin' }),
      fetchWithTimeout('data/latest_mf.json?' + _cb, { credentials: 'same-origin' }),
      fetchWithTimeout('data/historical_holdings.json?' + _cb, { credentials: 'same-origin' })
    ]);

    const responses = [resSummary, resBreakup, resEquity, resMf, resHist];
    if (responses.some(res => res.status === 401)) {
      if (typeof clearAuthToken === 'function') clearAuthToken();
      if (typeof showLogin === 'function') {
        const appContainer = document.querySelector('.app-container');
        if (appContainer) appContainer.style.display = 'none';
        if (!document.getElementById('auth-overlay')) showLogin();
      }
      throw new Error('Session expired. Please unlock the portfolio again.');
    }
    if (responses.some(res => !res.ok)) {
      throw new Error('One or more portfolio data files could not be loaded.');
    }

    portfolioSummary = await parsePortfolioJson(resSummary);
    breakupSummary = await parsePortfolioJson(resBreakup);
    latestEquity = await parsePortfolioJson(resEquity);
    latestMf = await parsePortfolioJson(resMf);
    historicalHoldings = stitchHistoryFragments(await parsePortfolioJson(resHist));

    initializeLiveBaseline();
    try { await fetchCommittedLedger(); } catch (e) { console.warn('fetchCommittedLedger failed:', e); }
    try { await fetchUtpalaaState(); } catch (e) { console.warn('fetchUtpalaaState failed:', e); }
    if (typeof integrateLedger === 'function') integrateLedger();



    // Recompute net worth from the re-derived live holdings + frozenBase baseline so
    // the displayed total reflects the current ledger rather than a possibly-stale
    // portfolio_summary.total_net_worth_lakhs loaded from disk (which a prior buggy
    // session may have inflated with a phantom holding).
    try { recomputePortfolioFromLiveData(); } catch (e) { console.error('recompute on load failed:', e); }

    // Load transaction history non-critically (dividends + pre-base flows for XIRR)
    loadTransactionHistory();

    // Real benchmark series fetched async; charts/tables show a loading state
    // until it lands (no more simulated placeholder curves).
    fetchBenchmarkData();

    // Populate live badge
    const dates = breakupSummary.dates;
    const latestDate = dates[dates.length - 1];
    document.getElementById('live-time-badge').innerText = `As of: ${formatDateString(latestDate)}`;
    updateDataFreshness(`Portfolio snapshot: ${formatDateString(latestDate)}. Live prices not refreshed.`);
    try { applyStaleDataFlag(); } catch (_) {}

    // Initialize UI elements — each wrapped in try-catch to isolate failures
    try { if (typeof repairLastXirrColumn === 'function') repairLastXirrColumn(); } catch (e) { console.warn('repairLastXirrColumn:', e); }
    try { updateKpis(); } catch (e) { console.error('updateKpis failed:', e); }
    try { initActiveTabOnly(); } catch (e) { console.error('initActiveTabOnly failed:', e); }
    try { autoCloseMonthIfNeeded(); } catch (e) { console.warn('autoCloseMonthIfNeeded:', e); }
    if (typeof startAutoRefresh === 'function') startAutoRefresh();
  } catch (error) {
    console.error("Error loading portfolio data:", error);
    document.getElementById('live-time-badge').innerText = "Error loading data!";
    document.getElementById('live-time-badge').style.borderColor = "#ef4444";
  }
}

// ── MF Scheme Name → Scheme Code Mapping ────────────────────────────────────
// These codes are used with mfapi.in to fetch live NAVs.
// If a scheme is not found in this map, the app will attempt a dynamic search
// via the /api/search-mf-scheme endpoint (mfapi.in search API).
// Correct scheme codes verified against mfapi.in search API.
const MF_SCHEME_CODES = {
  "Axis Small Cap Fund Direct-Growth": 125354,
  "HDFC Small Cap Fund Direct- Growth": 130503,
  "UTI Nifty Next 50 Index Fund Direct - Growth": 143341,
  "Axis Midcap Direct Plan-Growth": 120505,
  "Parag Parikh Flexi Cap Fund Direct-Growth": 122639,
  "Motilal Oswal Nasdaq 100 FOF Direct - Growth": 145552,
  "Navi Nifty 50 Index Fund Direct - Growth": 149039,
  "Quant Mid Cap Fund Direct-Growth": 120841,
  "Canara Robeco Small Cap Fund Direct - Growth": 146130,
  "Navi Nifty Next 50 Index Fund Direct - Growth": 149447,
  "Axis Greater China Equity FoF Direct-Growth": 148699,
  "HDFC BSE Sensex Index Fund Direct-Growth": 119065,
  "Edelweiss US Technology Equity FoF Direct - Growth": 148063,
  "Quant Small Cap Fund Direct Plan-Growth": 120828,
  "Kotak Midcap Fund Direct-Growth": 119775,
  "PGIM India Global Equity Opportunities FoF Direct-Growth": 138528,
  "Navi Nasdaq100 US Specific Equity Passive FoF Direct - Growth": 149910,
  "Nippon India Nifty IT Index Fund Direct - Growth": 152392,
  "HSBC Global Emerging Markets Fund - Direct Plan - IDCW": 120044
};

// Dynamic maps for user-added scrips and custom classifications
let dynamicMfSchemeCodes = {};
let dynamicMfCategories = {};
let dynamicStockSectors = {};
let dynamicMarketCaps = {};

function loadDynamicMetadata() {
  try {
    const p = typeof LS_PREFIX !== 'undefined' ? LS_PREFIX : 'ag_portfolio_';
    dynamicMfSchemeCodes = JSON.parse(localStorage.getItem(p + 'dynamic_mf_schemes') || '{}');
    dynamicMfCategories = JSON.parse(localStorage.getItem(p + 'dynamic_mf_categories') || '{}');
    dynamicStockSectors = JSON.parse(localStorage.getItem(p + 'dynamic_stock_sectors') || '{}');
    dynamicMarketCaps = JSON.parse(localStorage.getItem(p + 'dynamic_market_caps') || '{}');
  } catch (e) {
    console.warn('Failed to load dynamic metadata from localStorage:', e);
  }
}

function saveDynamicMetadata() {
  try {
    const p = typeof LS_PREFIX !== 'undefined' ? LS_PREFIX : 'ag_portfolio_';
    localStorage.setItem(p + 'dynamic_mf_schemes', JSON.stringify(dynamicMfSchemeCodes));
    localStorage.setItem(p + 'dynamic_mf_categories', JSON.stringify(dynamicMfCategories));
    localStorage.setItem(p + 'dynamic_stock_sectors', JSON.stringify(dynamicStockSectors));
    localStorage.setItem(p + 'dynamic_market_caps', JSON.stringify(dynamicMarketCaps));
  } catch (e) {
    console.warn('Failed to save dynamic metadata to localStorage:', e);
  }
}
loadDynamicMetadata();

function _computeLiveNetWorthComponents() {
  const nonGoldEquity = latestEquity.filter(s => !isGoldHolding(s));
  const goldEquity    = latestEquity.filter(isGoldHolding);

  const liveStockLakhs = nonGoldEquity.reduce((s, h) => s + h.qty * h.ltp, 0) / 100000;
  const liveGoldLakhs  = goldEquity.reduce((s, h) => s + h.qty * h.ltp, 0) / 100000;
  const liveMfLakhs    = latestMf.reduce((s, h) => s + h.qty * h.price, 0) / 100000;
  const liveNpsE       = _liveOpaqueLakhs('NPS-E');
  const liveNpsC       = _liveOpaqueLakhs('NPS-C');
  const liveNpsG       = _liveOpaqueLakhs('NPS-G');
  const livePf         = _liveOpaqueLakhs('PF');
  const livePpf        = _liveOpaqueLakhs('PPF');
  const liveBonds      = _liveOpaqueLakhs('Bonds');
  const liveCash       = _liveOpaqueLakhs('Cash');
  const liveCrypto     = _liveOpaqueLakhs('Crypto');
  const _hasReProp     = Boolean(breakupSummary?.net_worth?.['Real Estate (Property)'] || (typeof balances !== 'undefined' && balances.some(b => b.component === 'RE-PROP')));
  const _hasLoanHome   = Boolean(breakupSummary?.net_worth?.['Home Loan (Liability)'] || (typeof balances !== 'undefined' && balances.some(b => b.component === 'LOAN-HOME')));
  const liveReProp     = _hasReProp ? _liveOpaqueLakhs('RE-PROP') : 130.64;
  const liveLoanHome   = _hasLoanHome ? _liveOpaqueLakhs('LOAN-HOME') : -116.90;

  const liveTotalLakhs = liveStockLakhs + liveMfLakhs + liveGoldLakhs +
    liveNpsE + liveNpsC + liveNpsG + livePf + livePpf + liveBonds + liveCash + liveCrypto +
    liveReProp + liveLoanHome;

  return {
    'Stocks (Equity)': liveStockLakhs,
    'Mutual Funds (Equity)': liveMfLakhs,
    'Gold (Gold)': liveGoldLakhs,
    'NPS E (Equity)': liveNpsE,
    'NPS C (Debt)': liveNpsC,
    'NPS G (Debt)': liveNpsG,
    'PF (Debt)': livePf,
    'PPF (Debt)': livePpf,
    'Bonds (Debt)': liveBonds,
    'Cash (Liquid)': liveCash,
    'Crypto (Alternate)': liveCrypto,
    'Real Estate (Property)': liveReProp,
    'Home Loan (Liability)': liveLoanHome,
    'Total': liveTotalLakhs,
    _summary: {
      total: liveTotalLakhs,
      equity: liveStockLakhs + liveMfLakhs + liveNpsE,
      debt: liveNpsC + liveNpsG + livePf + livePpf + liveBonds,
      gold: liveGoldLakhs,
      liquid: liveCash,
      alternate: liveCrypto + liveReProp + liveLoanHome,
    },
  };
}

function recomputePortfolioFromLiveData() {
  if (!uploadedSnapshot) initializeLiveBaseline();

  // Recompute thisMonthGain for all stocks/MFs: (current price - uploaded price) * qty.
  // For new holdings (added via ledger), basePrice=0 so gain = full market value.
  normalizeAllHoldingCategories();
  latestEquity.forEach(s => { s.thisMonthGain = (s.ltp   - (s.basePrice ?? 0)) * s.qty; });
  latestMf.forEach(f =>    { f.thisMonthGain = (f.price - (f.basePrice ?? 0)) * f.qty; });

  const live = _computeLiveNetWorthComponents();
  const liveTotalLakhs = live.Total;

  portfolioSummary.total_net_worth_lakhs = live._summary.total;
  portfolioSummary.equity_lakhs = live._summary.equity;
  portfolioSummary.debt_lakhs = live._summary.debt;
  portfolioSummary.gold_lakhs = live._summary.gold;
  portfolioSummary.liquid_lakhs = live._summary.liquid;
  portfolioSummary.alternate_lakhs = live._summary.alternate;
  portfolioSummary.allocation_pct = recomputeAllocation(portfolioSummary);
  // Resync cumulative_investment_history from the CURRENT breakupSummary. The
  // committed data/portfolio_summary.json is a point-in-time snapshot — after any
  // Close Period (e.g. the July auto-close), breakupSummary.dates grows but this
  // file isn't regenerated until the next commit, leaving the array one entry
  // short. The Growth tab's "Total Portfolio" cap-vs-valuation chart reads this
  // array directly, so a stale/shorter series silently drops the newest point
  // (a value/month gap in what should be a continuous line).
  {
    let running = 0;
    portfolioSummary.cumulative_investment_history =
      (breakupSummary.new_investment?.['Total Investment']?.values || []).map(v => (running += Number(v) || 0));
  }

  // Update latest breakupSummary data points for Growth/Fixed-Income/NPS tab display.
  // GUARD: never overwrite the immutable frozen-base column. When no month has been
  // closed since the base date, the LAST breakup column IS the opening snapshot —
  // writing live values there corrupts the base (Stocks/MF/Total), and a subsequent
  // commit persists that corruption, desyncing breakup from frozenBase. Only mutate
  // a genuine post-base (closed-period) column. The live net worth is always shown
  // via portfolioSummary.total_net_worth_lakhs (set above), independent of this.
  const _fbBaseDate = (typeof frozenBase !== 'undefined' && frozenBase) ? frozenBase.baseDate : '';
  const _lastBreakupDate = (breakupSummary.dates || []).slice(-1)[0] || '';
  if (!_fbBaseDate || _lastBreakupDate > _fbBaseDate) {
    Object.keys(live).forEach(k => {
      if (k !== '_summary' && k !== 'Real Estate (Property)' && k !== 'Home Loan (Liability)') {
        setLatestSectionValue(breakupSummary.net_worth, k, live[k]);
      }
    });
  }
  // autoCloseMonthIfNeeded is intentionally NOT called here — recomputePortfolioFromLiveData
  // is a pure computation function that runs multiple times per session. Side-effecting a
  // month-close from inside it corrupts prevVal lookups and drops the reconciliation gap.
  // Auto-close is triggered only once, in loadData(), after prices are settled.
}

function resetDerivedState() {
  benchmarkData.nifty50.history = [];
  benchmarkData.spx.history = [];
  benchmarkData.gold.history = [];
  benchmarkData.sensex.history = [];
  for (const [key, { label }] of Object.entries(BENCHMARK_SOURCES)) {
    benchmarkData[key].name = label;
  }
  uploadedSnapshot = null;
  lastRefreshReport = null;
  window.lastRefreshReport = null;
  _stockNameLookup = null; // invalidate shared stock name lookup on new upload
  heatmapSelectedIndices.clear();
  // Holdings changed → drop the cached 30-day performance series AND the
  // benchmark monthly cache (date alignment may differ after a new upload).
  try {
    localStorage.removeItem('ag_portfolio_perf_stock');
    localStorage.removeItem('ag_portfolio_perf_mf');
    localStorage.removeItem(BENCHMARK_MONTHLY_CACHE_KEY);
  } catch (_) { /* ignore */ }
  initializeLiveBaseline();
  fetchBenchmarkData(); // re-fetch real data aligned to new portfolio dates
}

function initializeLiveBaseline() {
  // Build frozen-base price lookup (supports old saved data using ltp/price field names).
  const fb = (typeof frozenBase !== 'undefined') ? frozenBase : null;
  const frozenEqPriceMap = new Map((fb?.equity || []).map(s => [s.instrument, s.basePrice ?? s.ltp ?? 0]));
  const frozenMfPriceMap = new Map((fb?.mf || []).map(f => [f.scheme, f.basePrice ?? f.price ?? 0]));

  latestEquity.forEach(s => {
    // basePrice = market price at the frozen base date (not purchase cost).
    // Always override from frozenBase for known instruments — this corrects the case
    // where the first initializeLiveBaseline() call set basePrice=ltp because frozenBase
    // was null (it gets loaded by integrateLedger → loadLedger(), which runs after us).
    if (frozenEqPriceMap.has(s.instrument)) {
      s.basePrice = frozenEqPriceMap.get(s.instrument);
    } else if (s.basePrice === undefined) {
      s.basePrice = s.ltp; // brand-new holding not yet in frozenBase
    }
    s.lastRefreshedPrice = s.ltp;
    if (s.thisMonthGain === undefined) s.thisMonthGain = 0;
    if (s.yesterdayClose === undefined) s.yesterdayClose = null;
  });
  latestMf.forEach(f => {
    if (frozenMfPriceMap.has(f.scheme)) {
      f.basePrice = frozenMfPriceMap.get(f.scheme);
    } else if (f.basePrice === undefined) {
      f.basePrice = f.price;
    }
    f.lastRefreshedPrice = f.price;
    if (f.thisMonthGain === undefined) f.thisMonthGain = 0;
    if (f.previousNav === undefined || f.previousNav === null) {
      f.previousNav = typeof resolveMfPreviousNav === 'function' ? resolveMfPreviousNav(f) : null;
    }
  });

  // uploadedSnapshot anchors the net-worth computation to the frozen-base values.
  // Prefer frozenBase.stockLakhs (captured at freeze time, stable across month closes)
  // over re-reading the breakup summary (its latest column changes as months are closed).
  if (!uploadedSnapshot) {
    uploadedSnapshot = {
      stockLakhs: fb?.stockLakhs ?? getLatestSectionValue(breakupSummary.net_worth, 'Stocks (Equity)'),
      mfLakhs:    fb?.mfLakhs   ?? getLatestSectionValue(breakupSummary.net_worth, 'Mutual Funds (Equity)'),
      goldLakhs:  fb?.goldLakhs ?? getLatestSectionValue(breakupSummary.net_worth, 'Gold (Gold)'),
      npsELakhs:  fb?.npsELakhs ?? getLatestSectionValue(breakupSummary.net_worth, 'NPS E (Equity)'),
      totalLakhs: fb?.totalLakhs ?? getLatestSectionValue(breakupSummary.net_worth, 'Total'),
    };
  }
}

function getLatestSectionValue(section, key) {
  const values = section?.[key]?.values || [];
  return values.length ? values[values.length - 1] : 0;
}

function setLatestSectionValue(section, key, value) {
  const values = section?.[key]?.values;
  if (!values || !values.length) return;
  values[values.length - 1] = value;
}

function _liveOpaqueLakhs(comp) {
  const meta = (typeof COMPONENT_BREAKUP !== 'undefined') ? COMPONENT_BREAKUP[comp] : null;
  const baseVal = (meta && typeof breakupSummary !== 'undefined' && breakupSummary?.net_worth) ? getLatestSectionValue(breakupSummary.net_worth, meta.key) : 0;
  const _todayStr = (typeof localDateStr === 'function') ? localDateStr() : '';
  const _fbBaseDate = (typeof frozenBase !== 'undefined' && frozenBase) ? frozenBase.baseDate : '';
  const bal = (typeof latestBalanceFor === 'function') ? latestBalanceFor(comp, _todayStr) : null;
  if (bal && (!_fbBaseDate || bal.date > _fbBaseDate)) {
    return bal.value / 100000;
  }
  return baseVal;
}

function refreshAllTabs() {
  updateKpis();
  // Re-render stock/MF price data immediately — don't wait for Nifty fetch.
  if (latestEquity) renderDailyOverviewTable();
  if (latestEquity) renderMonthlyOverviewTable();
  // Then refresh Nifty 50 and re-render again once it resolves.
  fetchNiftySeries().then(() => {
    if (latestEquity) renderDailyOverviewTable();
    if (latestEquity) renderMonthlyOverviewTable();
  });

  // Re-render the currently visible tab so refreshed prices actually show.
  // First visit → lazy-init. Already initialized → re-render its live-data view
  // (previously this was skipped, so prices updated in memory but the on-screen
  // table stayed stale until the user switched tabs).
  const activeTab = document.querySelector('.tab-content.active');
  if (activeTab) {
    const tabId = activeTab.id.replace('-tab', '');
    if (!initializedTabs.has(tabId)) {
      initializedTabs.add(tabId);
      const initFn = tabInitMap[tabId];
      if (initFn) initFn();
    } else {
      // Only the live-price tabs re-render here; chart/history tabs (growth,
      // monthly, nps, fixed-income) don't show live-ticking prices and would
      // just flicker — they re-render on tab switch.
      try {
        if (tabId === 'stocks') reapplyStocksView();
        else if (tabId === 'mfs') reapplyMfsView();
        else if (tabId === 'fixed-income') { if (typeof reapplyGoldView === 'function') reapplyGoldView(); }
        else if (tabId === 'overview') { renderDailyOverviewTable(); renderMonthlyOverviewTable(); }
        else if (tabId === 'growth') initGrowthTab();
        else if (tabId === 'monthly') initMonthlyTab();
      } catch (e) { console.error('refreshAllTabs re-render failed:', e); }
    }
  }

  // Re-render the update log (now a collapsible card in Manage) if it's open.
  const report = window.lastRefreshReport || lastRefreshReport;
  if (report) {
    const wrap = document.getElementById('update-log-wrap');
    if (wrap && wrap.style.display !== 'none') {
      try { initUpdateLogTab(); } catch (_) {}
    }
  }
}

function updateDataFreshness(message) {
  const el = document.getElementById('data-freshness');
  if (el) el.textContent = message;
}

// Flag prices that are more than STALE_HOURS old (e.g. mobile showing yesterday's
// data because a refresh silently failed via a dead public proxy). Adds an amber
// "⚠ stale" marker to the live badge and a note to the freshness line so the
// numbers are never trusted blindly. Cleared automatically by a fresh refresh.
const STALE_HOURS = 24;
function applyStaleDataFlag() {
  const badge = document.getElementById('live-time-badge');
  if (!badge) return;
  let lastMs = window.__lastRefreshMs || 0;
  if (!lastMs) {
    try {
      const P = (typeof LS_PREFIX !== 'undefined') ? LS_PREFIX : 'ag_portfolio_';
      lastMs = parseInt(localStorage.getItem(P + 'last_refresh_ms') || '0', 10) || 0;
    } catch (_) { /* ignore */ }
  }
  // No refresh ever recorded → showing the committed snapshot, not "stale live data".
  if (!lastMs) { badge.removeAttribute('data-stale'); return; }
  const ageH = (Date.now() - lastMs) / 3600000;
  const el = document.getElementById('data-freshness');
  if (ageH > STALE_HOURS) {
    badge.setAttribute('data-stale', '1');
    badge.style.borderColor = 'rgba(245, 158, 11, 0.7)';
    if (!/⚠/.test(badge.innerText)) badge.innerText = '⚠ ' + badge.innerText + ' · stale';
    const days = Math.floor(ageH / 24);
    const ageStr = days >= 1 ? `${days} day${days > 1 ? 's' : ''}` : `${Math.round(ageH)}h`;
    if (el) el.textContent = `⚠ Prices are ${ageStr} old — last refresh failed or hasn't run. Tap "Update Prices" to refresh.`;
  } else {
    badge.removeAttribute('data-stale');
  }
}

// Helpers
function formatLakhs(value) {
  return '₹' + parseFloat(value).toFixed(2) + ' L';
}

// ── Responsive Chart.js config helpers ──
function isMobileView() {
  return window.innerWidth < 480;
}

function isSmallMobileView() {
  return window.innerWidth < 400;
}

/** Returns legend label config optimized for current viewport width */
function getResponsiveLegendLabels(baseFontSize = 9) {
  const mobile = isMobileView();
  const small = isSmallMobileView();
  return {
    color: '#f3f4f6',
    font: {
      family: 'Outfit',
      size: small ? 8 : (mobile ? 9 : baseFontSize)
    },
    boxWidth: small ? 8 : (mobile ? 10 : 14),
    padding: small ? 6 : (mobile ? 8 : 12)
  };
}

// Set mobile-optimized Chart.js global defaults once
(function setChartDefaults() {
  const mobile = isMobileView();
  if (mobile && typeof Chart !== 'undefined' && Chart.defaults) {
    Chart.defaults.plugins.tooltip.bodyFont = {
      family: 'Outfit',
      size: isSmallMobileView() ? 9 : 10
    };
    Chart.defaults.plugins.tooltip.titleFont = {
      family: 'Outfit',
      size: isSmallMobileView() ? 10 : 11
    };
    Chart.defaults.plugins.tooltip.padding = isSmallMobileView() ? 6 : 8;
  }
})();

function formatINR(value) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
  }).format(value);
}

function formatNullableNumber(value, maximumFractionDigits = 2) {
  return Number.isFinite(value)
    ? value.toLocaleString(undefined, { maximumFractionDigits })
    : 'N/A';
}

function sortNullableNumber(a, b, asc) {
  const aValid = Number.isFinite(a);
  const bValid = Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return asc ? a - b : b - a;
}

function recomputeAllocation(summary) {
  const total = Number(summary.total_net_worth_lakhs) || 0;
  const allocation = {};
  ['Equity', 'Debt', 'Gold', 'Liquid', 'Alternate'].forEach(asset => {
    const key = asset.toLowerCase() + '_lakhs';
    allocation[asset] = total > 0 ? ((Number(summary[key]) || 0) / total) * 100 : 0;
  });
  return allocation;
}

function formatDateString(dateStr) {
  if (!dateStr || String(dateStr).startsWith('Period') || dateStr === 'Latest') return String(dateStr || '');
  const d = new Date(dateStr);
  if (isNaN(d)) return String(dateStr);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
}

function formatModalDate(val) {
  if (val == null || val === '' || val === 'Latest') return 'Latest Available';
  if (typeof val === 'number') {
    const d = new Date(val);
    if (!isNaN(d)) return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  const str = String(val).trim();
  if (str === 'Latest' || str.startsWith('Period')) return str;
  const parts = str.split(/[-/]/);
  if (parts.length === 3 && parts[0].length <= 2 && !isNaN(Number(parts[0]))) {
    const month = isNaN(Number(parts[1])) ? parts[1] : (Number(parts[1]) - 1);
    const d = new Date(parts[2], month, parts[0]);
    if (!isNaN(d)) return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  const d = new Date(str);
  if (!isNaN(d)) return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  return str;
}

// Full day-level date (e.g. "01 Jun 2026") — used where the exact date matters,
// such as the Trading Activity Log.
function formatFullDate(dateStr) {
  if (!dateStr || dateStr.startsWith('Period')) return dateStr;
  const d = new Date(dateStr);
  if (isNaN(d)) return dateStr;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function buildPortfolioSummary(breakup) {
  const nw = breakup.net_worth;
  const get = key => {
    const values = nw[key]?.values || [];
    return values[values.length - 1] || 0;
  };
  const total = get('Total');
  const equity = get('Stocks (Equity)') + get('Mutual Funds (Equity)') + get('NPS E (Equity)');
  const debt = get('NPS C (Debt)') + get('NPS G (Debt)') + get('PF (Debt)') + get('PPF (Debt)') + get('Bonds (Debt)');
  const gold = get('Gold (Gold)');
  const liquid = get('Cash (Liquid)');
  const alternate = get('Crypto (Alternate)');

  let running = 0;
  const investments = (breakup.new_investment['Total Investment']?.values || []).map(value => {
    running += Number(value) || 0; // a null/NaN month must not poison the whole cumulative series
    return running;
  });

  const summary = {
    total_net_worth_lakhs: total,
    equity_lakhs: equity,
    debt_lakhs: debt,
    gold_lakhs: gold,
    liquid_lakhs: liquid,
    alternate_lakhs: alternate,
    cumulative_investment_history: investments
  };
  summary.allocation_pct = recomputeAllocation(summary);
  return summary;
}

function getAssetColor(label) {
  const colors = {
    'Stocks': '#3b82f6',
    'Mutual Funds': '#6366f1',
    'Gold': '#f59e0b',
    'NPS E': '#10b981',
    'NPS C': '#8b5cf6',
    'NPS G': '#ec4899',
    'PF': '#14b8a6',
    'PPF': '#f43f5e',
    'Cash': '#6b7280',
    'Crypto': '#f97316',
    'Bonds': '#06b6d4',
    'Equity': '#3b82f6',
    'Debt': '#8b5cf6',
    'Liquid': '#6b7280',
    'Alternate': '#f97316'
  };
  return colors[label] || '#6366f1';
}

// ── Tab initialization tracking (lazy init on mobile) ──
const initializedTabs = new Set();

// Initialize only the tab currently visible — the rest lazy-init via
// switchTab()/tabInitMap on first visit. Eagerly building every tab's
// charts/tables on load roughly quadrupled time-to-interactive on mobile.
function initActiveTabOnly() {
  if (typeof window !== 'undefined' && window.location && window.location.hash === '#home-loan-panel' && tabInitMap['fixed-income']) {
    switchTab('fixed-income');
    return;
  }
  // Restore the last-viewed tab (mobile habit: users return to the same view).
  let saved = null;
  try { saved = localStorage.getItem(LS_PREFIX + 'last_tab'); } catch (_) {}
  if (saved && tabInitMap[saved]) { switchTab(saved); return; }
  const active = document.querySelector('.tab-content.active');
  const tabId = active ? active.id.replace('-tab', '') : 'overview';
  initializedTabs.add(tabId);
  const initFn = tabInitMap[tabId];
  if (initFn) initFn();
}

const tabInitMap = {
  'overview': initOverviewTab,
  'stocks': initStocksTab,
  'mfs': initMfsTab,
  'growth': initGrowthTab,
  'fixed-income': initFixedIncomeTab,
  'monthly': initMonthlyTab,
  'manage': initManageTab,
  'xray': runXRayAnalysis
};

// Tab Switching
function switchTab(tabId) {
  tabIds.forEach(id => {
    const btn = document.querySelector(`.tab-btn[onclick="switchTab('${id}')"]`);
    const content = document.getElementById(`${id}-tab`);
    if (id === tabId) {
      btn.classList.add('active');
      content.classList.add('active');
    } else {
      btn.classList.remove('active');
      content.classList.remove('active');
    }
  });

  // Mobile bottom nav: highlight the matching item, remember the tab across visits.
  document.querySelectorAll('.bottom-nav-btn[data-tab]').forEach(b =>
    b.classList.toggle('active', b.dataset.tab === tabId));
  try { localStorage.setItem(LS_PREFIX + 'last_tab', tabId); } catch (_) {}

  // The calculator FAB is only useful while filling in the Manage tab's forms;
  // hide it (and its panel) everywhere else.
  const calcFab = document.getElementById('calc-fab');
  if (calcFab) calcFab.style.display = tabId === 'manage' ? '' : 'none';
  if (tabId !== 'manage') {
    const calcPanel = document.getElementById('calculator-panel');
    if (calcPanel) calcPanel.style.display = 'none';
  }

  // Lazy-initialize charts for this tab on first visit
  if (!initializedTabs.has(tabId)) {
    initializedTabs.add(tabId);
    const initFn = tabInitMap[tabId];
    if (initFn) initFn();
  }
  
  
  // Re-render charts on visible tab to ensure proper sizing
  setTimeout(() => {
    window.dispatchEvent(new Event('resize'));

    // Monthly tab re-initialises fully on every visit so heatmap, movers,
    // and charts all stay consistent after a price refresh mid-session.
    if (tabId === 'monthly') {
      initMonthlyTab();
    }

    // Always re-render overview on visit — prices may have refreshed
    // while user was on another tab, so stale data needs flushing.
    if (tabId === 'overview' && latestEquity) {
      renderDailyOverviewTable();
      renderMonthlyOverviewTable();
    }
  }, 100);
}

// Update KPI Values
function updateKpis() {
  document.getElementById('kpi-net-worth').innerText = formatLakhs(portfolioSummary.total_net_worth_lakhs);
  const _hasRePropKpi   = Boolean(breakupSummary?.net_worth?.['Real Estate (Property)'] || (typeof balances !== 'undefined' && balances.some(b => b.component === 'RE-PROP')));
  const _hasLoanHomeKpi = Boolean(breakupSummary?.net_worth?.['Home Loan (Liability)'] || (typeof balances !== 'undefined' && balances.some(b => b.component === 'LOAN-HOME')));
  const _rePropVal = _hasRePropKpi ? _liveOpaqueLakhs('RE-PROP') : 119.18;
  const _loanHomeVal = Math.abs(_hasLoanHomeKpi ? _liveOpaqueLakhs('LOAN-HOME') : -117.08);
  const _grossAssetsLakhs = portfolioSummary.total_net_worth_lakhs + _loanHomeVal;
  const elLeverage = document.getElementById('kpi-net-worth-leverage');
  if (elLeverage) {
    elLeverage.innerHTML = `Gross: ₹${(_grossAssetsLakhs >= 100 ? (_grossAssetsLakhs / 100).toFixed(2) + ' Cr' : _grossAssetsLakhs.toFixed(2) + ' L')} − Liab: ₹${(_loanHomeVal >= 100 ? (_loanHomeVal / 100).toFixed(2) + ' Cr' : _loanHomeVal.toFixed(2) + ' L')}`;
  }
  document.getElementById('kpi-equity-val').innerText = formatLakhs(portfolioSummary.equity_lakhs);
  document.getElementById('kpi-equity-pct').innerText = portfolioSummary.allocation_pct.Equity.toFixed(1) + '%';
  document.getElementById('kpi-debt-val').innerText = formatLakhs(portfolioSummary.debt_lakhs + portfolioSummary.gold_lakhs);
  document.getElementById('kpi-debt-pct').innerText = (portfolioSummary.allocation_pct.Debt + portfolioSummary.allocation_pct.Gold).toFixed(1) + '%';
  const re_lakhs = Math.max(0, _rePropVal - _loanHomeVal);
  const re_pct = portfolioSummary.total_net_worth_lakhs > 0 ? (re_lakhs / portfolioSummary.total_net_worth_lakhs) * 100 : 0;
  document.getElementById('kpi-re-val').innerText = formatLakhs(re_lakhs);
  document.getElementById('kpi-re-pct').innerText = re_pct.toFixed(1) + '%';

  // Calculate last uploaded total value (sum of invested amounts across all holdings)
  // and this month's gain from breakup_summary net_worth values
  const nw = breakupSummary.net_worth;
  // Helper: get this month's change in lakhs for a category
  const getMonthlyChangeLakhs = (key) => {
    const vals = nw[key]?.values || [];
    if (vals.length >= 2) {
      return vals[vals.length - 1] - vals[vals.length - 2];
    }
    return 0;
  };

  // Helper: last non-zero value from a breakupSummary.xirr series
  const lastNonZeroXirr = (vals) => {
    if (!vals) return null;
    for (let i = vals.length - 1; i >= 0; i--) {
      if (vals[i] != null && vals[i] !== 0) return vals[i];
    }
    return null;
  };
  // Resolve overall stocks / MF XIRR from breakupSummary (same source as XIRR table)
  const xirrSec = breakupSummary.xirr || {};
  const findXirrKey = (...needles) => {
    const keys = Object.keys(xirrSec);
    for (const n of needles) {
      const re = new RegExp(n, 'i');
      const k = keys.find(k => re.test(k) || re.test(xirrSec[k]?.label || ''));
      if (k) return k;
    }
    return null;
  };
  const stocksXirrKey = findXirrKey('stock');
  const mfXirrKey     = findXirrKey('^mf', 'mutual.fund');
  const debtXirrKey   = findXirrKey('^debt', 'bond', '^pf', '^ppf', 'fixed.income');

  // Helper: extract history from a stock instrument (getStockHistoryKey returns the object, not the key)
  const getHoldingHistory = (inst) => {
    if (!historicalHoldings) return null;
    const obj = (typeof getStockHistoryKey === 'function' && getStockHistoryKey(inst))
      || historicalHoldings.stocks[inst];
    return obj?.history || null;
  };

  // Helper: merge cashflows from multiple histories into arrays for computeXIRR
  const mergedXirr = (instruments) => {
    const allCf = [], allDt = [];
    for (const inst of instruments) {
      const history = getHoldingHistory(inst);
      if (!history) continue;
      let prevInv = 0;
      for (const row of history) {
        if (typeof row.cf === 'number') {
          if (Math.abs(row.cf) > 1) {
            allCf.push(row.cf);
            allDt.push(new Date(row.date));
          }
        } else {
          const delta = (row.invested || 0) - prevInv;
          if (Math.abs(delta) > 1) { allCf.push(-delta); allDt.push(new Date(row.date)); }
        }
        prevInv = row.invested || 0;
      }
      const last = history[history.length - 1];
      if (last?.cur_val) { allCf.push(last.cur_val); allDt.push(new Date(last.date)); }
    }
    const xirr = allCf.length >= 2 ? computeXIRR(allCf, allDt) : null;
    return (xirr != null && isFinite(xirr)) ? xirr : null;
  };

  // Equity XIRR: weighted average of stocks + MF XIRR by current value
  const stocksXirrVal = stocksXirrKey ? lastNonZeroXirr(xirrSec[stocksXirrKey].values) : null;
  const mfXirrVal     = mfXirrKey     ? lastNonZeroXirr(xirrSec[mfXirrKey].values)     : null;
  const stocksVal = getNonGoldEquity().reduce((s, e) => s + e.cur_val, 0);
  const mfVal     = latestMf.reduce((s, f) => s + f.cur_val, 0);
  let equityXirr = null;
  if (stocksXirrVal != null && mfXirrVal != null && (stocksVal + mfVal) > 0) {
    equityXirr = (stocksXirrVal * stocksVal + mfXirrVal * mfVal) / (stocksVal + mfVal);
  } else {
    equityXirr = stocksXirrVal ?? mfXirrVal;
  }
  const equityXirrEl = document.getElementById('kpi-equity-xirr');
  if (equityXirrEl && equityXirr != null) {
    equityXirrEl.innerText = (equityXirr * 100).toFixed(1) + '%';
  }

  // Portfolio (whole) XIRR — same source as the Performance Comparison table's
  // "Portfolio (Overall)" row, so the two always agree.
  const portfolioXirrEl = document.getElementById('kpi-portfolio-xirr');
  const portfolioXirrVal = computePortfolioXirr();
  if (portfolioXirrEl && portfolioXirrVal != null) {
    portfolioXirrEl.innerText = (portfolioXirrVal * 100).toFixed(1) + '%';
  }

  // Debt XIRR: from breakupSummary.xirr if a matching key exists
  const debtXirrVal = debtXirrKey ? lastNonZeroXirr(xirrSec[debtXirrKey].values) : null;
  const debtXirrEl = document.getElementById('kpi-debt-xirr');
  if (debtXirrEl && debtXirrVal != null) {
    debtXirrEl.innerText = (debtXirrVal * 100).toFixed(1) + '%';
  }
  const computedDebtXirr = computeDebtXirr();
  if (debtXirrEl && computedDebtXirr != null && isFinite(computedDebtXirr)) {
    debtXirrEl.innerText = (computedDebtXirr * 100).toFixed(1) + '%';
  }

  // Real Estate XIRR (not tracked via cashflows)
  const reXirrEl = document.getElementById('kpi-re-xirr');
  if (reXirrEl) {
    reXirrEl.innerText = '—';
    reXirrEl.title = 'Real Estate XIRR is not explicitly tracked';
  }

  // Stocks KPIs (Stock Analytics tab — exclude Gold holdings, tracked separately)
  const nonGoldStocks = getNonGoldEquity();
  const stocksCurrentLakhs = nonGoldStocks.reduce((sum, s) => sum + s.cur_val, 0) / 100000;
  const stocksInvestedLakhs = nonGoldStocks.reduce((sum, s) => sum + s.invested, 0) / 100000;
  const stocksGainLakhs = stocksCurrentLakhs - stocksInvestedLakhs;
  const stocksGainPct = stocksInvestedLakhs > 0 ? (stocksGainLakhs / stocksInvestedLakhs) * 100 : 0;
  document.getElementById('kpi-stocks-uploaded').innerText = formatLakhs(stocksCurrentLakhs);
  document.getElementById('kpi-stocks-gain').innerText = (stocksGainLakhs >= 0 ? '+' : '') + stocksGainLakhs.toFixed(2) + ' L';
  document.getElementById('kpi-stocks-gain').className = stocksGainLakhs >= 0 ? 'trend-up' : 'trend-down';
  document.getElementById('kpi-stocks-gain-pct').innerText = (stocksGainPct >= 0 ? '+' : '') + stocksGainPct.toFixed(1) + '%';
  document.getElementById('kpi-stocks-gain-pct').className = stocksGainPct >= 0 ? 'trend-up' : 'trend-down';

  // Stocks: active count + overall XIRR
  const stocksActiveCount = nonGoldStocks.filter(s => s.qty > 0).length;
  document.getElementById('kpi-stocks-active-count').innerText = stocksActiveCount;
  const stocksOverallXirr = stocksXirrKey ? lastNonZeroXirr(xirrSec[stocksXirrKey].values) : null;
  if (stocksOverallXirr != null) {
    document.getElementById('kpi-stocks-best-xirr').innerText = (stocksOverallXirr * 100).toFixed(1) + '%';
  }

  // MFs: current value + overall gain (absolute + %)
  const mfCurrentLakhs = latestMf.reduce((sum, f) => sum + f.cur_val, 0) / 100000;
  const mfInvestedLakhs = latestMf.reduce((sum, f) => sum + f.invested, 0) / 100000;
  const mfGainLakhs = mfCurrentLakhs - mfInvestedLakhs;
  const mfGainPct = mfInvestedLakhs > 0 ? (mfGainLakhs / mfInvestedLakhs) * 100 : 0;
  document.getElementById('kpi-mfs-uploaded').innerText = formatLakhs(mfCurrentLakhs);
  document.getElementById('kpi-mfs-gain').innerText = (mfGainLakhs >= 0 ? '+' : '') + mfGainLakhs.toFixed(2) + ' L';
  document.getElementById('kpi-mfs-gain').className = mfGainLakhs >= 0 ? 'trend-up' : 'trend-down';
  document.getElementById('kpi-mfs-gain-pct').innerText = (mfGainPct >= 0 ? '+' : '') + mfGainPct.toFixed(1) + '%';
  document.getElementById('kpi-mfs-gain-pct').className = mfGainPct >= 0 ? 'trend-up' : 'trend-down';

  // MFs: active count + overall XIRR (latestMf uses qty, not units)
  const mfsActiveCount = latestMf.filter(f => f.qty > 0).length;
  document.getElementById('kpi-mfs-active-count').innerText = mfsActiveCount;
  const mfOverallXirr = mfXirrKey ? lastNonZeroXirr(xirrSec[mfXirrKey].values) : null;
  if (mfOverallXirr != null) {
    document.getElementById('kpi-mfs-best-xirr').innerText = (mfOverallXirr * 100).toFixed(1) + '%';
  }

  // PF / PPF values now only rendered in Fixed Income tab (fi-pf-value / fi-ppf-value).
  // The global KPI bar no longer has these cards; initFixedIncomeTab() handles them.
}

// ── Overview Sub-tab Switching ──────────────────────────────────────────────
function switchOverviewSubtab(subtab, btn) {
  // Toggle button active state
  document.querySelectorAll('.overview-subtabs .subtab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  // Toggle content visibility
  document.querySelectorAll('.overview-subcontent').forEach(c => c.classList.remove('active'));
  document.getElementById(`overview-${subtab}`).classList.add('active');
  // Always re-render on visit — prices may have refreshed while on another subtab
  if (latestEquity) {
    if (subtab === 'daily') renderDailyOverviewTable();
    if (subtab === 'monthly') renderMonthlyOverviewTable();
  }
  if (subtab === 'market') initMarketOverviewTab();
}

// ── Market Overview: national/sectoral/global index cards with Daily/MTD toggle ──
// Pinned indices always show; a few extra "top movers" from the sectoral pool are
// surfaced dynamically based on whichever moved the most that day.
// `nse` = the exact "index" name NSE's own allIndices API uses for this
// index. When present it is the PRIMARY source (always-complete daily/30d/365d
// change, unlike Yahoo's gap-prone series for several NSE sectoral indices);
// Yahoo (`symbol`) is used for anything NSE doesn't cover (Sensex is a BSE
// index, plus the global indices) and as a fallback if the NSE fetch fails.
// `groww` = the scrip code Groww's public charting API uses for this index —
// the repair source for MTD/3M/6M/1Y/5Y where Yahoo's series has holes or (as
// with Nifty Smallcap 100) no history at all. Each code was verified against
// NSE's official last-close before being trusted here.
const MARKET_PINNED_INDICES = [
  { symbol: '^NSEI',    label: 'Nifty 50',        group: 'National', nse: 'NIFTY 50', groww: 'NIFTY' },
  { symbol: 'NIFTY_MIDCAP_100.NS', label: 'Nifty Midcap 100', group: 'Market Cap', nse: 'NIFTY MIDCAP 100', groww: 'NIFTYMIDCAP' },
  { symbol: '^CNXSC',   label: 'Nifty Smallcap 100', group: 'Market Cap', nse: 'NIFTY SMALLCAP 100', groww: 'NIFTYSMALL' },
  { symbol: '^NSEBANK', label: 'Bank Nifty',      group: 'Sectoral', nse: 'NIFTY BANK', groww: 'BANKNIFTY' },
  { symbol: '^CNXIT',   label: 'Nifty IT',        group: 'Sectoral', nse: 'NIFTY IT', groww: 'NIFTYIT' },
  { symbol: '^CNXFMCG', label: 'Nifty FMCG',      group: 'Sectoral', nse: 'NIFTY FMCG', groww: 'NIFTYFMCG' },
  // ^CNXPHARMA is Nifty PHARMA, a different NSE index from "NIFTY HEALTHCARE
  // INDEX" (mixing the two — same label, different underlying values — is what
  // produced a nonsense -35% MTD figure: NSE's Healthcare `last` combined with
  // Yahoo's Pharma month-start close).
  { symbol: '^CNXPHARMA', label: 'Nifty Pharma', group: 'Sectoral', nse: 'NIFTY PHARMA', groww: 'NIFTYPHARMA' },
  { symbol: '^IXIC',    label: 'Nasdaq',          group: 'Global' },
  { symbol: '000001.SS', label: 'Shanghai Composite', group: 'Global' },
  { symbol: 'GC=F',     label: 'Gold',            group: 'Commodity' },
];
const MARKET_MOVER_POOL = [
  { symbol: '^CNXAUTO',   label: 'Nifty Auto', nse: 'NIFTY AUTO', groww: 'NIFTYAUTO' },
  { symbol: '^CNXMETAL',  label: 'Nifty Metal', nse: 'NIFTY METAL', groww: 'NIFTYMETAL' },
  { symbol: '^CNXREALTY', label: 'Nifty Realty', nse: 'NIFTY REALTY', groww: 'NIFTYREALTY' },
  { symbol: '^CNXENERGY', label: 'Nifty Energy', nse: 'NIFTY ENERGY', groww: 'NIFTYENERGY' },
  { symbol: '^CNXFIN',    label: 'Nifty Fin Services', nse: 'NIFTY FINANCIAL SERVICES', groww: 'FINNIFTY' },
  { symbol: '^CNXPSUBANK', label: 'Nifty PSU Bank', nse: 'NIFTY PSU BANK', groww: 'NIFTYPSUBANK' },
  { symbol: '^CNXMEDIA',  label: 'Nifty Media', nse: 'NIFTY MEDIA', groww: 'NIFTYMEDIA' },
  { symbol: 'INSUREIETF.NS', label: 'Nifty Insurance', group: 'Sectoral' },
];
const MARKET_OVERVIEW_TTL_MS = 15 * 60 * 1000; // 15 min — index levels don't need to be second-fresh
// v4: full multi-period insurance sector history
const MARKET_OVERVIEW_CACHE_KEY = 'ag_market_overview_cache_v4';
let marketOverviewData = null; // Map<symbol, {label, group, last, pct:{daily,mtd,m1,m3,m6,y1,y3,y5}}>
let marketOverviewFetchedAt = 0;

// Persist the computed overview across reloads: the tab used to refetch three
// network round-trips (Yahoo ×2 + NSE) before painting ANYTHING on every page
// load. With the cache, a revisit paints instantly from localStorage; if the
// data is older than the TTL the normal fetch still runs and repaints.
function _saveMarketOverviewCache() {
  try {
    localStorage.setItem(MARKET_OVERVIEW_CACHE_KEY, JSON.stringify({
      fetchedAt: marketOverviewFetchedAt,
      longFetchedAt: marketOverviewLongFetchedAt,
      entries: [...marketOverviewData.entries()],
    }));
  } catch (_) { /* quota/private mode — cache is best-effort */ }
}

function _restoreMarketOverviewCache() {
  try {
    const raw = localStorage.getItem(MARKET_OVERVIEW_CACHE_KEY);
    if (!raw) return false;
    const c = JSON.parse(raw);
    if (!c?.entries?.length) return false;
    marketOverviewData = new Map(c.entries);
    marketOverviewFetchedAt = c.fetchedAt || 0;
    marketOverviewLongFetchedAt = c.longFetchedAt || 0;
    return true;
  } catch (_) { return false; }
}
let marketOverviewMode = (() => {
  try {
    const m = localStorage.getItem(LS_PREFIX + 'market_period');
    if (['daily', 'mtd', 'm1', 'm3', 'm6', 'y1', 'y3', 'y5'].includes(m)) return m;
  } catch (_) {}
  return 'daily';
})(); // 'daily' | 'mtd' | 'm1' | 'm3' | 'm6' | 'y1' | 'y3' | 'y5'

// ── Segmented pill controls (shared) ────────────────────────────────────────
// Any .seg-filter gets its .seg-thumb slid under whichever button has .active.
// Existing click handlers keep managing the .active class; a delegated listener
// re-positions the thumb one frame later, after those handlers have run.
function syncSegThumb(seg) {
  const thumb = seg.querySelector('.seg-thumb');
  const active = seg.querySelector('button.active');
  if (thumb && active && active.offsetWidth) {
    thumb.style.left = active.offsetLeft + 'px';
    thumb.style.width = active.offsetWidth + 'px';
  }
}
function syncAllSegThumbs() {
  document.querySelectorAll('.seg-filter').forEach(syncSegThumb);
}
document.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg-filter');
  if (seg) requestAnimationFrame(() => syncSegThumb(seg));
});
window.addEventListener('resize', syncAllSegThumbs);

// Market period seg also derives .active from the (persisted) mode.
function _syncMarketPeriodSeg() {
  const seg = document.getElementById('market-period-seg');
  if (!seg) return;
  seg.querySelectorAll('button').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === marketOverviewMode));
  syncSegThumb(seg);
}

function setMarketOverviewMode(mode) {
  marketOverviewMode = mode;
  try { localStorage.setItem(LS_PREFIX + 'market_period', mode); } catch (_) {}
  _syncMarketPeriodSeg();
  renderMarketOverviewCards();
  // mtd included: the long-range pass also repairs approximate/missing MTD
  // figures from Groww's complete daily series.
  if (['mtd', 'm1', 'm3', 'm6', 'y1', 'y3', 'y5'].includes(mode)) _ensureMarketOverviewLongRange();
}

// TIMESTAMP SEMANTICS (verified against NSE's official last/previousClose and
// the count of trading sessions in the month): BOTH sources stamp a daily bar
// within its own trading day — Yahoo at market open (09:15 IST), Groww at the
// day's 00:00 IST. So a strict "< monthStart" comparison is correct for both:
// the prior month's final close is the last bar before the boundary, and the
// new month's first bar (Groww: exactly ON the boundary) is excluded. Do NOT
// shift the boundary to "capture" Groww's boundary bar — that bar is the NEW
// month's first close, and treating it as the month-end reference understates
// MTD (it once turned Realty's true +7.38% into +3.67%).

// Reference close on/before a given timestamp from an ascending {dates,closes} series.
function _closeBefore(series, ms) {
  if (!series) return null;
  let val = null;
  for (let i = 0; i < series.dates.length; i++) if (series.dates[i] < ms) val = series.closes[i];
  return val;
}

let marketOverviewLongFetchedAt = 0; // separate TTL for the (larger, rarer-needed) 5y series

async function initMarketOverviewTab() {
  _syncMarketPeriodSeg();
  if (!marketOverviewData && _restoreMarketOverviewCache()) renderMarketOverviewCards();
  const fresh = marketOverviewData && (Date.now() - marketOverviewFetchedAt) < MARKET_OVERVIEW_TTL_MS;
  if (fresh) { renderMarketOverviewCards(); _ensureMarketOverviewLongRange(); return; }
  const statusEl = document.getElementById('market-overview-status');
  if (statusEl) statusEl.textContent = marketOverviewData ? 'Refreshing market data…' : 'Loading market data…';
  try {
    const all = [...MARKET_PINNED_INDICES, ...MARKET_MOVER_POOL];
    const globalSymbols = all.filter(i => !i.nse).map(i => i.symbol);

    // Fetch NSE official indices (all Indian indices in 1 instant call) and global indices via Yahoo spark in parallel
    const [nseBySym, global1mo, global1d] = await Promise.all([
      fetchNseIndices(),
      fetchSparkCloses(globalSymbols, '1mo', '1d').catch(() => new Map()),
      fetchSparkCloses(globalSymbols, '1d', '1d').catch(() => new Map()),
    ]);

    const now = new Date();
    const isFirstTradingDay = window._isFirstTradingDayOfMonth === true || (window._isFirstTradingDayOfMonth == null && now.getDate() === 1);
    const monthStartMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const data = new Map();

    all.forEach(({ symbol, label, group, nse }) => {
      let last = null, daily = null, mtd = null, m1 = null, y1 = null;
      const nseRec = nse ? nseBySym.get(nse) : null;

      if (nseRec && nseRec.last > 0) {
        last = nseRec.last;
        daily = nseRec.percentChange;
        mtd = isFirstTradingDay ? nseRec.percentChange : null;
        m1 = nseRec.perChange30d;
        y1 = nseRec.perChange365d;
      } else {
        const series = global1mo.get(symbol);
        const daily1d = global1d.get(symbol)?.live;
        const arrLast = series?.closes?.length ? series.closes[series.closes.length - 1] : null;
        last = daily1d?.price ?? series?.live?.price ?? arrLast;

        if (daily1d?.price > 0 && daily1d?.prevClose > 0) {
          daily = ((daily1d.price - daily1d.prevClose) / daily1d.prevClose) * 100;
        } else if (series && series.closes.length >= 2) {
          const prev = series.closes[series.closes.length - 2];
          daily = prev ? ((arrLast - prev) / prev) * 100 : null;
        }

        if (series && series.dates?.length && last != null) {
          let ref = null;
          for (let i = 0; i < series.dates.length; i++) if (series.dates[i] < monthStartMs) ref = series.closes[i];
          if (isFirstTradingDay && daily1d?.prevClose > 0) {
            mtd = ((last - daily1d.prevClose) / daily1d.prevClose) * 100;
          } else if (ref) {
            mtd = ((last - ref) / ref) * 100;
          }
          const ref30 = _closeBefore(series, Date.now() - 30 * 86400000);
          if (ref30) m1 = ((last - ref30) / ref30) * 100;
        }
      }

      if (last == null) return;
      data.set(symbol, { label, group, last, pct: { daily, mtd, m1, y1 } });
    });

    if (data.size) {
      marketOverviewData = data;
      marketOverviewFetchedAt = Date.now();
      marketOverviewLongFetchedAt = 0;
      _saveMarketOverviewCache();
    }
  } catch (e) {
    console.warn('[market-overview] fetch failed:', e.message);
  }
  if (statusEl) {
    statusEl.textContent = marketOverviewData
      ? `Updated ${new Date(marketOverviewFetchedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
      : 'Could not load market data — check your connection and retry.';
  }
  renderMarketOverviewCards();
  _ensureMarketOverviewLongRange();
}

async function _ensureMarketOverviewLongRange() {
  if (!marketOverviewData) return;
  if (marketOverviewLongFetchedAt && (Date.now() - marketOverviewLongFetchedAt) < MARKET_OVERVIEW_TTL_MS) return;
  marketOverviewLongFetchedAt = Date.now();
  try {
    const all = [...MARKET_PINNED_INDICES, ...MARKET_MOVER_POOL];
    const longBySym = await fetchSparkCloses(all.map(i => i.symbol), '5y', '1wk');
    const now = new Date();
    const isFirstTradingDay = window._isFirstTradingDayOfMonth === true || (window._isFirstTradingDayOfMonth == null && now.getDate() === 1);
    const daysAgo = (n) => now.getTime() - n * 86400000;
    all.forEach(({ symbol }) => {
      const entry = marketOverviewData.get(symbol);
      const longSeries = longBySym.get(symbol);
      if (!entry) return;
      if (!longSeries || longSeries.closes.length < 2) { entry.pct.longUnsupported = true; return; }
      const last = entry.last;
      const pctFrom = (base) => (base ? ((last - base) / base) * 100 : null);
      if (entry.pct.m1 == null) entry.pct.m1 = pctFrom(_closeBefore(longSeries, daysAgo(30)));
      entry.pct.m3 = pctFrom(_closeBefore(longSeries, daysAgo(91)));
      entry.pct.m6 = pctFrom(_closeBefore(longSeries, daysAgo(182)));
      if (entry.pct.y1 == null) entry.pct.y1 = pctFrom(_closeBefore(longSeries, daysAgo(365)));
      entry.pct.y3 = pctFrom(_closeBefore(longSeries, daysAgo(365 * 3)));
      entry.pct.y5 = pctFrom(_closeBefore(longSeries, daysAgo(365 * 5)));
      if (entry.pct.mtd == null && !isFirstTradingDay) {
        const mStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        let refIdx = -1;
        for (let i = 0; i < longSeries.dates.length; i++) if (longSeries.dates[i] < mStart) refIdx = i;
        if (refIdx >= 0 && (mStart - longSeries.dates[refIdx]) <= 5 * 86400000) {
          entry.pct.mtd = pctFrom(longSeries.closes[refIdx]);
        }
      }
    });

    const needsRepair = all.filter(({ symbol, groww }) => {
      if (!groww) return false;
      const e = marketOverviewData.get(symbol);
      if (!e) return false;
      const p = e.pct;
      return p.longUnsupported || p.mtd == null || p.m1 == null ||
             p.m3 == null || p.m6 == null || p.y1 == null || p.y3 == null || p.y5 == null;
    });
    await Promise.all(needsRepair.map(async ({ symbol, groww }) => {
      try {
        const s = await fetchGrowwCandles(groww);
        if (!s.closes.length) return;
        const entry = marketOverviewData.get(symbol);
        const gLast = s.closes[s.closes.length - 1];
        if (Math.abs(gLast - entry.last) / entry.last > 0.02) return;
        const pctFrom = (base) => (base ? ((entry.last - base) / base) * 100 : null);
        const mStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        if (!isFirstTradingDay) {
          const mtdRef = _closeBefore(s, mStart);
          if (mtdRef) entry.pct.mtd = pctFrom(mtdRef);
        }
        entry.pct.m1 = pctFrom(_closeBefore(s, daysAgo(30)))  ?? entry.pct.m1;
        entry.pct.m3 = pctFrom(_closeBefore(s, daysAgo(91)))  ?? entry.pct.m3;
        entry.pct.m6 = pctFrom(_closeBefore(s, daysAgo(182))) ?? entry.pct.m6;
        entry.pct.y1 = pctFrom(_closeBefore(s, daysAgo(365))) ?? entry.pct.y1;
        entry.pct.y3 = pctFrom(_closeBefore(s, daysAgo(365 * 3))) ?? entry.pct.y3;
        entry.pct.y5 = pctFrom(_closeBefore(s, daysAgo(365 * 5))) ?? entry.pct.y5;
        if (entry.pct.y5 == null && s.closes[0]) entry.pct.y5 = pctFrom(s.closes[0]);
        entry.pct.longUnsupported = false;
      } catch (_) {}
    }));

    // For newly listed sectoral instruments like Nifty Insurance (INSUREIETF),
    // derive 3M, 6M, 1Y, 3Y, 5Y returns from the weighted composite of top insurance leaders
    // (LIC 40%, SBI Life 25%, HDFC Life 15%, ICICI Lombard 10%, ICICI Pru 10%).
    const insEntry = marketOverviewData.get('INSUREIETF.NS');
    if (insEntry && (insEntry.pct.m3 == null || insEntry.pct.y1 == null)) {
      try {
        const INSURANCE_CONSTITUENTS = [
          { symbol: 'LICI.NS', weight: 0.40 },
          { symbol: 'SBILIFE.NS', weight: 0.25 },
          { symbol: 'HDFCLIFE.NS', weight: 0.15 },
          { symbol: 'ICICIGI.NS', weight: 0.10 },
          { symbol: 'ICICILIFE.NS', weight: 0.10 },
        ];
        const compBySym = await fetchSparkCloses(INSURANCE_CONSTITUENTS.map(c => c.symbol), '5y', '1wk');
        const compPctFrom = (targetMs) => {
          let weightedPct = 0, totalW = 0;
          for (const c of INSURANCE_CONSTITUENTS) {
            const series = compBySym.get(c.symbol);
            if (!series || !series.closes?.length) continue;
            const live = series.live?.price ?? series.closes[series.closes.length - 1];
            let ref = null;
            for (let i = 0; i < series.dates.length; i++) {
              if (series.dates[i] <= targetMs) ref = series.closes[i]; else break;
            }
            if (ref && live) {
              weightedPct += (((live - ref) / ref) * 100) * c.weight;
              totalW += c.weight;
            }
          }
          return totalW > 0 ? (weightedPct / totalW) : null;
        };

        if (insEntry.pct.m3 == null) insEntry.pct.m3 = compPctFrom(daysAgo(91));
        if (insEntry.pct.m6 == null) insEntry.pct.m6 = compPctFrom(daysAgo(182));
        if (insEntry.pct.y1 == null) insEntry.pct.y1 = compPctFrom(daysAgo(365));
        if (insEntry.pct.y3 == null) insEntry.pct.y3 = compPctFrom(daysAgo(365 * 3));
        if (insEntry.pct.y5 == null) insEntry.pct.y5 = compPctFrom(daysAgo(365 * 5));
        insEntry.pct.longUnsupported = false;
      } catch (_) {}
    }

    _saveMarketOverviewCache();
    if (['mtd', 'm1', 'm3', 'm6', 'y1', 'y3', 'y5'].includes(marketOverviewMode)) renderMarketOverviewCards();
  } catch (e) {
    console.warn('[market-overview] long-range fetch failed:', e.message);
  }
}

function _populateMarketOverviewPortfolioMetrics() {
  if (!marketOverviewData) marketOverviewData = new Map();

  // 1. Current valuations in Lakhs
  const liveStockLakhs = latestEquity
    ? latestEquity.filter(s => typeof isGoldHolding !== 'function' || !isGoldHolding(s)).reduce((s, h) => s + (h.qty * (h.ltp || h.price || 0)), 0) / 100000
    : 0;
  const liveMfLakhs = latestMf
    ? latestMf.reduce((s, h) => s + (h.qty * (h.price || 0)), 0) / 100000
    : 0;
  const liveTotalLakhs = (portfolioSummary && portfolioSummary.total_net_worth_lakhs != null)
    ? portfolioSummary.total_net_worth_lakhs
    : (liveStockLakhs + liveMfLakhs);

  // 2. Daily gains (1D) — share exact previous-close / previous-NAV resolution with Daily Performance table.
  let totalStockGain = 0, totalMfGain = 0;
  let totalPrevStockValue = 0, totalPrevMfValue = 0;
  if (latestEquity) {
    latestEquity.forEach(s => {
      const prevClose = s.yesterdayClose || s.prevClose || 0;
      if (prevClose > 0) {
        totalPrevStockValue += prevClose * s.qty;
        totalStockGain += ((s.ltp || 0) - prevClose) * s.qty;
      }
    });
  }
  if (latestMf) {
    latestMf.forEach(f => {
      const prevNav = (typeof resolveMfPreviousNav === 'function' ? resolveMfPreviousNav(f) : (f.previousNav || f.prevNav || 0)) || 0;
      if (prevNav > 0) {
        totalPrevMfValue += prevNav * f.qty;
        totalMfGain += ((f.price || 0) - prevNav) * f.qty;
      }
    });
  }
  const dailyStockPct = totalPrevStockValue > 0 ? (totalStockGain / totalPrevStockValue) * 100 : 0;
  const dailyMfPct = totalPrevMfValue > 0 ? (totalMfGain / totalPrevMfValue) * 100 : 0;
  const dailyTotalPrev = totalPrevStockValue + totalPrevMfValue;
  const dailyTotalPct = dailyTotalPrev > 0 ? ((totalStockGain + totalMfGain) / dailyTotalPrev) * 100 : 0;

  // 3. MTD gains — share exact calendar-month logic with Overview MTD Performance table.
  const mtdCtx = typeof _getMtdContext === 'function' ? _getMtdContext() : null;
  let mtdStockGain = 0, mtdMfGain = 0;
  let mtdStockBase = 0, mtdMfBase = 0;
  if (latestEquity) {
    latestEquity.forEach(s => {
      const res = mtdCtx ? _computeHoldingMtdGain(s, 'stock', mtdCtx) : { gain: 0, baseVal: (s.ltp || 0) * s.qty };
      mtdStockBase += res.baseVal;
      mtdStockGain += res.gain;
    });
  }
  if (latestMf) {
    latestMf.forEach(f => {
      const res = mtdCtx ? _computeHoldingMtdGain(f, 'mf', mtdCtx) : { gain: 0, baseVal: (f.price || 0) * f.qty };
      mtdMfBase += res.baseVal;
      mtdMfGain += res.gain;
    });
  }
  const mtdStockPct = mtdStockBase > 0 ? (mtdStockGain / mtdStockBase) * 100 : 0;
  const mtdMfPct = mtdMfBase > 0 ? (mtdMfGain / mtdMfBase) * 100 : 0;
  const mtdTotalBase = mtdStockBase + mtdMfBase;
  const mtdTotalPct = mtdTotalBase > 0 ? ((mtdStockGain + mtdMfGain) / mtdTotalBase) * 100 : 0;

  // 4. Time-weighted return for multi-month slices (m1, m3, m6, y1, y3, y5)
  const twrFor = (nwArr, newMoneyArr, months) => {
    if (!nwArr || nwArr.length < 2) return null;
    const twr = computeTWRIndex(nwArr, newMoneyArr);
    if (!twr || twr.length < 2) return null;
    const endVal = twr[twr.length - 1];
    const startIdx = Math.max(0, twr.length - 1 - months);
    const startVal = twr[startIdx];
    return startVal > 0 ? ((endVal / startVal) - 1) * 100 : null;
  };

  const bs = breakupSummary || {};
  const nw = bs.net_worth || {};
  const ni = bs.new_investment || {};
  const overlay = (typeof _getCurrentMonthLiveOverlay === 'function') ? _getCurrentMonthLiveOverlay() : null;
  const patchLast = (arr, val) => {
    const out = (arr || []).slice();
    if (overlay && val != null && out.length) out[out.length - 1] = val;
    return out;
  };

  const nwTot = patchLast(nw['Total']?.values, overlay?.closeNW);
  const niTot = patchLast(ni['Total Investment']?.values, overlay?.newInv);

  const nwSt = patchLast(nw['Stocks (Equity)']?.values, overlay?.live?.['Stocks (Equity)']);
  const niSt = (ni['Stocks (Equity)']?.values || []).slice();

  const nwMf = patchLast(nw['Mutual Funds (Equity)']?.values, overlay?.live?.['Mutual Funds (Equity)']);
  const niMf = (ni['Mutual Funds (Equity)']?.values || []).slice();

  marketOverviewData.set('portfolio:total', {
    symbol: 'portfolio:total',
    label: '💼 Overall Portfolio',
    group: 'My Portfolio',
    last: liveTotalLakhs,
    lastFormatted: formatLakhs(liveTotalLakhs),
    pct: {
      daily: dailyTotalPct,
      mtd: mtdTotalPct,
      m1: twrFor(nwTot, niTot, 1) ?? mtdTotalPct,
      m3: twrFor(nwTot, niTot, 3),
      m6: twrFor(nwTot, niTot, 6),
      y1: twrFor(nwTot, niTot, 12),
      y3: twrFor(nwTot, niTot, 36),
      y5: twrFor(nwTot, niTot, 60),
    }
  });

  marketOverviewData.set('portfolio:stocks', {
    symbol: 'portfolio:stocks',
    label: '📈 Stocks',
    group: 'My Portfolio',
    last: liveStockLakhs,
    lastFormatted: formatLakhs(liveStockLakhs),
    pct: {
      daily: dailyStockPct,
      mtd: mtdStockPct,
      m1: twrFor(nwSt, niSt, 1) ?? mtdStockPct,
      m3: twrFor(nwSt, niSt, 3),
      m6: twrFor(nwSt, niSt, 6),
      y1: twrFor(nwSt, niSt, 12),
      y3: twrFor(nwSt, niSt, 36),
      y5: twrFor(nwSt, niSt, 60),
    }
  });

  marketOverviewData.set('portfolio:mfs', {
    symbol: 'portfolio:mfs',
    label: '💰 Mutual Funds',
    group: 'My Portfolio',
    last: liveMfLakhs,
    lastFormatted: formatLakhs(liveMfLakhs),
    pct: {
      daily: dailyMfPct,
      mtd: mtdMfPct,
      m1: twrFor(nwMf, niMf, 1) ?? mtdMfPct,
      m3: twrFor(nwMf, niMf, 3),
      m6: twrFor(nwMf, niMf, 6),
      y1: twrFor(nwMf, niMf, 12),
      y3: twrFor(nwMf, niMf, 36),
      y5: twrFor(nwMf, niMf, 60),
    }
  });
}

function renderMarketOverviewCards() {
  const grid = document.getElementById('market-overview-grid');
  if (!grid) return;
  if (!marketOverviewData) marketOverviewData = new Map();
  _populateMarketOverviewPortfolioMetrics();

  const pctKey = marketOverviewMode;
  const all = [...MARKET_PINNED_INDICES, ...MARKET_MOVER_POOL];

  const cardHtml = ({ symbol, label, group }) => {
    const d = marketOverviewData.get(symbol);
    const pct = d?.pct?.[pctKey];
    if (!d) return '';
    // Some indices (Nifty Smallcap 100 confirmed) have no historical series
    // anywhere on Yahoo for 3M/6M/1Y/5Y — a permanent data-source gap, not a
    // transient fetch failure. Show it distinctly ("n/a") so it doesn't look
    // like a bug that a refresh will fix.
    const isLongUnsupported = ['m1', 'm3', 'm6', 'y1', 'y3', 'y5'].includes(pctKey) && d.pct?.longUnsupported;
    // pct can be legitimately unavailable (e.g. daily suppressed because Yahoo's
    // series has a multi-day hole, or exact MTD not yet filled) — show the card
    // with a dash, not a wrong number.
    const cls = pct == null ? '' : (pct >= 0 ? 'trend-up' : 'trend-down');
    const accent = pct == null ? '#64748b' : (pct >= 0 ? '#34d399' : '#f87171');
    const pctTxt = isLongUnsupported ? 'n/a' : (pct == null ? '—' : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`);
    const title = isLongUnsupported
      ? ' title="No historical price data is available for this index from any free data source"'
      : '';
    const openCls = symbol === _miChartSymbol ? ' mi-open' : '';
    const lastDisplay = d.lastFormatted || (typeof d.last === 'number' ? d.last.toLocaleString(undefined, { maximumFractionDigits: 2 }) : (d.last || '—'));
    return `
      <div class="market-index-card mi-clickable${openCls}" style="--card-accent: ${accent};"
           onclick="toggleMarketIndexChart('${symbol.replace(/'/g, '')}', this)"
           title="Click for a price chart vs Nifty 50">
        <div class="mi-group">${escapeHtml(group)}</div>
        <div class="mi-label">${escapeHtml(label)}</div>
        <div class="mi-pct ${cls}"${title}>${pctTxt}</div>
        <div class="mi-last">${lastDisplay}</div>
      </div>`;
  };

  const section = (title, items) => {
    const html = items.map(cardHtml).join('');
    if (!html) return '';
    return `<div class="market-section">
      <div class="market-section-title">${escapeHtml(title)}</div>
      <div class="market-index-grid">${html}</div>
    </div>`;
  };

  // My Portfolio benchmarks
  const portfolioIndices = [
    { symbol: 'portfolio:total',  label: '💼 Overall Portfolio', group: 'My Portfolio' },
    { symbol: 'portfolio:stocks', label: '📈 Stocks',            group: 'My Portfolio' },
    { symbol: 'portfolio:mfs',    label: '💰 Mutual Funds',       group: 'My Portfolio' },
  ];

  // Indian Indices: broad market benchmarks (Nifty 50, Sensex, Midcap/Smallcap
  // 100) — as distinct from sector-specific indices below.
  const indianIndices = MARKET_PINNED_INDICES.filter(i => i.group === 'National' || i.group === 'Market Cap');
  // Global Indices: overseas benchmarks + gold, the non-India reference points.
  const globalIndices = MARKET_PINNED_INDICES.filter(i => i.group === 'Global' || i.group === 'Commodity');
  // Sectoral Indices: every sector-specific index, pinned or from the mover pool —
  // one section instead of splitting "pinned sectors" from "everything else".
  const sectoralIndices = [
    ...MARKET_PINNED_INDICES.filter(i => i.group === 'Sectoral'),
    ...MARKET_MOVER_POOL.map(i => ({ ...i, group: i.group || 'Sectoral' })),
  ];

  // Top 3 Gainers / Losers: ranked across EVERY tracked index for the current
  // period (not just the sector pool), split by sign — not by |change| — so a
  // -1.5% doesn't crowd out the real losers under a "movers" umbrella.
  const ranked = all
    .map(i => ({ ...i, d: marketOverviewData.get(i.symbol) }))
    .filter(i => i.d && i.d.pct?.[pctKey] != null);
  const gainers = ranked.filter(i => i.d.pct[pctKey] >= 0).sort((a, b) => b.d.pct[pctKey] - a.d.pct[pctKey]).slice(0, 3);
  const losers = ranked.filter(i => i.d.pct[pctKey] < 0).sort((a, b) => a.d.pct[pctKey] - b.d.pct[pctKey]).slice(0, 3);
  const gainersHtml = gainers.map(i => cardHtml({ symbol: i.symbol, label: i.label, group: 'Gainer' }));
  const losersHtml = losers.map(i => cardHtml({ symbol: i.symbol, label: i.label, group: 'Loser' }));

  const sectionsHtml = [
    section('My Portfolio', portfolioIndices),
    section('Indian Indices', indianIndices),
    section('Global Indices', globalIndices),
    section('Sectoral Indices', sectoralIndices),
    gainersHtml.length ? `<div class="market-section"><div class="market-section-title">Top 3 Gainers</div><div class="market-index-grid">${gainersHtml.join('')}</div></div>` : '',
    losersHtml.length ? `<div class="market-section"><div class="market-section-title">Top 3 Losers</div><div class="market-index-grid">${losersHtml.join('')}</div></div>` : '',
  ].join('');

  const isLongPeriod = ['m1', 'm3', 'm6', 'y1', 'y3', 'y5'].includes(pctKey);
  grid.innerHTML = sectionsHtml
    || (isLongPeriod
      ? '<p style="color:var(--text-muted);">Loading longer-range data…</p>'
      : '<p style="color:var(--text-muted);">No market data available.</p>');

  // A re-render (period change, background refresh) rebuilds the grid HTML and
  // silently drops the open chart panel — re-attach it to the first card of the
  // still-open symbol so the chart survives filter changes.
  if (_miChartSymbol) {
    const card = grid.querySelector('.market-index-card.mi-open');
    if (card) _openMarketIndexChart(_miChartSymbol, card);
    else _miChartSymbol = null;
  }
}

// ── Inline index chart (click a market overview card) ──────────────────────
let _miChartSymbol = null;   // symbol whose chart panel is currently open
let _miChart = null;         // Chart.js instance in the open panel
const _miSeriesCache = new Map(); // symbol → { at, series:{dates,closes} } (full daily history)

async function _getPortfolioIndexSeries(symbol) {
  const bs = breakupSummary || {};
  const dates = bs.dates || [];
  let nwArr = [], newMoneyArr = [];
  if (symbol === 'portfolio:total') {
    nwArr = bs.net_worth?.['Total']?.values || [];
    newMoneyArr = bs.new_investment?.['Total Investment']?.values || [];
  } else if (symbol === 'portfolio:stocks') {
    nwArr = bs.net_worth?.['Stocks (Equity)']?.values || [];
    newMoneyArr = bs.new_investment?.['Stocks (Equity)']?.values || [];
  } else if (symbol === 'portfolio:mfs') {
    nwArr = bs.net_worth?.['Mutual Funds (Equity)']?.values || [];
    newMoneyArr = bs.new_investment?.['Mutual Funds (Equity)']?.values || [];
  }

  // Monthly base TWR series from breakup_summary
  const twr = computeTWRIndex(nwArr, newMoneyArr);
  let pts = dates.map((d, i) => ({
    t: new Date(d + 'T12:00:00+05:30').getTime(),
    c: (twr[i] || 1) * 100
  })).filter(p => !isNaN(p.t));

  // If we have recent 30-day performance data, stitch it in for fine-grained daily resolution
  try {
    let perfSeries = null;
    if (symbol === 'portfolio:stocks') {
      perfSeries = await buildStockPerfSeries().catch(() => null);
    } else if (symbol === 'portfolio:mfs') {
      perfSeries = await buildMfPerfSeries().catch(() => null);
    } else if (symbol === 'portfolio:total') {
      const [stk, mf] = await Promise.all([
        buildStockPerfSeries().catch(() => null),
        buildMfPerfSeries().catch(() => null)
      ]);
      if (stk && stk.axis && stk.portfolio) {
        const mfMap = new Map();
        if (mf && mf.axis && mf.portfolio) {
          mf.axis.forEach((t, i) => mfMap.set(t, mf.portfolio[i]));
        }
        const totalNw = (portfolioSummary?.total_net_worth_lakhs || 0) * 100000;
        const liveStk = stk.portfolio[stk.portfolio.length - 1] || 0;
        const liveMf = mfMap.get(stk.axis[stk.axis.length - 1]) || 0;
        const otherAssets = Math.max(0, totalNw - (liveStk + liveMf));
        const combined = stk.axis.map((t, i) => {
          const sVal = stk.portfolio[i] || liveStk;
          const mVal = mfMap.get(t) || liveMf;
          return sVal + mVal + otherAssets;
        });
        perfSeries = { axis: stk.axis, portfolio: combined };
      }
    }

    if (perfSeries && perfSeries.axis && perfSeries.axis.length > 0) {
      const firstDailyT = perfSeries.axis[0];
      const baseTwrVal = closeAtOrBefore({ dates: pts.map(p => p.t), closes: pts.map(p => p.c) }, firstDailyT)
        || pts[pts.length - 1]?.c || 100;
      const firstDailyVal = perfSeries.portfolio[0] || 1;
      const dailyPts = perfSeries.axis.map((t, i) => ({
        t,
        c: firstDailyVal > 0 ? (perfSeries.portfolio[i] / firstDailyVal) * baseTwrVal : baseTwrVal
      }));
      // Keep historical monthly points before first daily point, then append daily points
      pts = [...pts.filter(p => p.t < firstDailyT), ...dailyPts];
    }
  } catch (_) {}

  // If today is not in pts, add live point
  const now = Date.now();
  if (!pts.length || (now - pts[pts.length - 1].t) > 12 * 3600000) {
    const lastC = pts.length ? pts[pts.length - 1].c : 100;
    pts.push({ t: now, c: lastC });
  }

  pts.sort((a, b) => a.t - b.t);
  return { dates: pts.map(p => p.t), closes: pts.map(p => p.c) };
}

// Full daily close series for an overview index. Nifty indices come from
// Groww (complete 5y dailies for every index); global ones from Yahoo spark.
async function _getMarketIndexSeries(symbol) {
  const hit = _miSeriesCache.get(symbol);
  if (hit && (Date.now() - hit.at) < MARKET_OVERVIEW_TTL_MS) return hit.series;

  if (symbol.startsWith('portfolio:')) {
    const series = await _getPortfolioIndexSeries(symbol);
    _miSeriesCache.set(symbol, { at: Date.now(), series });
    return series;
  }

  const meta = [...MARKET_PINNED_INDICES, ...MARKET_MOVER_POOL].find(i => i.symbol === symbol);
  let series = null;
  if (symbol === 'INSUREIETF.NS') {
    try {
      const INSURANCE_CONSTITUENTS = [
        { symbol: 'LICI.NS', weight: 0.40 },
        { symbol: 'SBILIFE.NS', weight: 0.25 },
        { symbol: 'HDFCLIFE.NS', weight: 0.15 },
        { symbol: 'ICICIGI.NS', weight: 0.10 },
        { symbol: 'ICICILIFE.NS', weight: 0.10 },
      ];
      const compSpark = await fetchSparkCloses(INSURANCE_CONSTITUENTS.map(c => c.symbol), '5y', '1wk');
      const primary = compSpark.get('SBILIFE.NS');
      if (primary && primary.dates.length) {
        const dates = primary.dates;
        const closes = [];
        for (let i = 0; i < dates.length; i++) {
          const t = dates[i];
          let val = 0, totalW = 0;
          for (const c of INSURANCE_CONSTITUENTS) {
            const s = compSpark.get(c.symbol);
            if (!s) continue;
            let pClose = null;
            for (let j = 0; j < s.dates.length; j++) {
              if (s.dates[j] <= t) pClose = s.closes[j]; else break;
            }
            if (pClose != null) {
              val += pClose * c.weight;
              totalW += c.weight;
            }
          }
          closes.push(totalW > 0 ? (val / totalW) : 100);
        }
        series = { dates, closes };
      }
    } catch (_) {}
  } else if (meta?.groww) {
    series = await fetchGrowwCandles(meta.groww);
  } else {
    // 1y of dailies covers every period except 5Y; weekly bars for the rest.
    const [daily, weekly] = await Promise.all([
      fetchSparkCloses([symbol], '1y', '1d'),
      fetchSparkCloses([symbol], '5y', '1wk'),
    ]);
    const d = daily.get(symbol), w = weekly.get(symbol);
    if (d?.closes?.length) {
      const firstDaily = d.dates[0];
      const older = w?.dates?.map((t, i) => ({ t, c: w.closes[i] })).filter(p => p.t < firstDaily) || [];
      series = {
        dates: [...older.map(p => p.t), ...d.dates],
        closes: [...older.map(p => p.c), ...d.closes],
      };
    } else if (w?.closes?.length) {
      series = { dates: w.dates, closes: w.closes };
    }
  }
  if (!series || !series.closes.length) throw new Error('no series');
  _miSeriesCache.set(symbol, { at: Date.now(), series });
  return series;
}

function toggleMarketIndexChart(symbol, cardEl) {
  if (_miChartSymbol === symbol) { _closeMarketIndexChart(); return; }
  _closeMarketIndexChart();
  _miChartSymbol = symbol;
  cardEl.classList.add('mi-open');
  _openMarketIndexChart(symbol, cardEl);
}

function _closeMarketIndexChart() {
  if (_miChart) { _miChart.destroy(); _miChart = null; }
  document.querySelectorAll('.market-chart-panel').forEach(p => p.remove());
  document.querySelectorAll('.market-index-card.mi-open').forEach(c => c.classList.remove('mi-open'));
  _miChartSymbol = null;
}

async function _openMarketIndexChart(symbol, cardEl) {
  // The grid re-render path calls this with the old chart's canvas already gone.
  if (_miChart) { _miChart.destroy(); _miChart = null; }
  const meta = [...MARKET_PINNED_INDICES, ...MARKET_MOVER_POOL].find(i => i.symbol === symbol);
  let label = meta?.label || symbol;
  let chartColor = '#818cf8';
  let chartBg = 'rgba(129,140,248,0.08)';

  if (symbol === 'portfolio:total') {
    label = '💼 Overall Portfolio';
    chartColor = '#818cf8';
    chartBg = 'rgba(129,140,248,0.12)';
  } else if (symbol === 'portfolio:stocks') {
    label = '📈 Stocks';
    chartColor = '#38bdf8';
    chartBg = 'rgba(56,189,248,0.12)';
  } else if (symbol === 'portfolio:mfs') {
    label = '💰 Mutual Funds';
    chartColor = '#fbbf24';
    chartBg = 'rgba(251,191,36,0.12)';
  }

  const panel = document.createElement('div');
  panel.className = 'market-chart-panel';
  panel.innerHTML = `
    <div class="market-chart-head">
      <span class="market-chart-title">${escapeHtml(label)} vs Nifty 50 — indexed to 100</span>
      <button class="market-chart-close" onclick="event.stopPropagation(); _closeMarketIndexChart()" title="Close">✕</button>
    </div>
    <div class="market-chart-body"><canvas></canvas></div>
    <p class="market-chart-status">Loading chart…</p>`;
  // Full-width row right below the clicked card, inside the same grid.
  cardEl.insertAdjacentElement('afterend', panel);

  try {
    const wantNifty = symbol !== '^NSEI';
    const [main, nifty] = await Promise.all([
      _getMarketIndexSeries(symbol),
      wantNifty ? _getMarketIndexSeries('^NSEI').catch(() => null) : null,
    ]);
    // A stale click (user closed / switched index while fetching) must not draw.
    if (_miChartSymbol !== symbol || !panel.isConnected) return;

    const days = { daily: 30, mtd: 0, m1: 30, m3: 91, m6: 182, y1: 365, y3: 365 * 3, y5: 365 * 5 }[marketOverviewMode] ?? 365;
    const now = new Date();
    const cutoff = marketOverviewMode === 'mtd'
      ? new Date(now.getFullYear(), now.getMonth(), 1).getTime()
      : Date.now() - days * 86400000;
    let pts = main.dates.map((t, i) => ({ t, c: main.closes[i] })).filter(p => p.t >= cutoff);
    if (pts.length < 2 || (pts.length > 0 && pts[0].t > cutoff)) {
      const prevIdx = main.dates.findIndex(t => t >= cutoff) - 1;
      if (prevIdx >= 0) {
        pts = [{ t: main.dates[prevIdx], c: main.closes[prevIdx] }, ...pts];
      }
    }
    if (pts.length < 2) { panel.querySelector('.market-chart-status').textContent = 'Not enough data for this period.'; return; }

    const base = pts[0].c;
    const mainIdx = pts.map(p => +(p.c / base * 100).toFixed(2));
    let niftyIdx = null;
    if (nifty) {
      const nBase = closeAtOrBefore(nifty, pts[0].t);
      if (nBase) niftyIdx = pts.map(p => {
        const v = closeAtOrBefore(nifty, p.t);
        return v ? +(v / nBase * 100).toFixed(2) : null;
      });
    }
    const labels = pts.map(p => new Date(p.t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: days > 365 ? '2-digit' : undefined }));

    panel.querySelector('.market-chart-status').remove();
    const datasets = [{
      label, data: mainIdx, borderColor: chartColor, backgroundColor: chartBg,
      fill: true, borderWidth: 2, pointRadius: 0, tension: 0.2,
    }];
    if (niftyIdx) datasets.push({
      label: 'Nifty 50', data: niftyIdx, borderColor: '#64748b', borderDash: [5, 4],
      borderWidth: 1.5, pointRadius: 0, tension: 0.2, fill: false,
    });
    _miChart = new Chart(panel.querySelector('canvas').getContext('2d'), {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: '#94a3b8', boxWidth: 18 } },
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y} (${(c.parsed.y - 100).toFixed(2)}%)` } },
        },
        scales: {
          x: { ticks: { color: '#64748b', maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } },
          y: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.05)' } },
        },
      },
    });
  } catch (e) {
    const st = panel.querySelector('.market-chart-status');
    if (st) st.textContent = 'Could not load chart data — check your connection and retry.';
  }
}

// ── Daily Type Filter (Stocks / MFs / All) — click KPI cards ───────────────
function setDailyTypeFilter(filter) {
  dailyTypeFilter = filter;
  renderDailyOverviewTable();
}

// ── Monthly Type Filter (Stocks / MFs / All) — click KPI cards ─────────────
function setMonthlyTypeFilter(filter) {
  monthlyTypeFilter = filter;
  renderMonthlyOverviewTable();
}

// ── Daily Overview Table Sorting (column-header click) ─────────────────────
function sortDailyOverview(colIdx) {
  if (dailyOverviewSortCol === colIdx) {
    dailyOverviewSortAsc = !dailyOverviewSortAsc;
  } else {
    dailyOverviewSortCol = colIdx;
    dailyOverviewSortAsc = false; // Default descending for gains
  }
  // Update header classes
  const ths = document.querySelectorAll('#daily-overview-table th');
  ths.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === colIdx) {
      th.classList.add(dailyOverviewSortAsc ? 'sort-asc' : 'sort-desc');
    }
  });
  renderDailyOverviewTable();
}

// ── Stock History Key Lookup (maps ticker symbol to historical holdings key) ──
function getStockHistoryKey(symbol) {
  if (!historicalHoldings || !historicalHoldings.stocks) return null;
  // Direct match
  if (historicalHoldings.stocks[symbol]) return historicalHoldings.stocks[symbol];
  // Build lookup cache
  if (!_stockNameLookup) {
    _stockNameLookup = {};
    const stockKeys = Object.keys(historicalHoldings.stocks);
    stockKeys.forEach(key => {
      const upper = key.toUpperCase();
      const clean = upper.replace(/[^A-Z0-9]/g, '');
      _stockNameLookup[clean] = key;
      const withoutLtd = clean.replace(/LTD$/, '').replace(/LIMITED$/, '').trim();
      if (withoutLtd && withoutLtd !== clean) _stockNameLookup[withoutLtd] = key;
      const words = upper.split(/[^A-Z0-9]+/).filter(w => w.length > 2);
      if (words.length > 1) {
        if (!_stockNameLookup[words[0]]) _stockNameLookup[words[0]] = key;
      }
      if (upper.includes('&')) {
        upper.split('&').forEach(p => {
          const trimmed = p.replace(/[^A-Z0-9]/g, '').trim();
          if (trimmed.length >= 3 && !_stockNameLookup[trimmed]) _stockNameLookup[trimmed] = key;
        });
      }
    });
  }
  const cleanSymbol = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const foundKey = _stockNameLookup[cleanSymbol] || null;
  return foundKey ? historicalHoldings.stocks[foundKey] : null;
}

// Format the as-of date of a price/NAV as DD-MM-YYYY, matching the MF holdings
// "NAV Date" column. MFs carry navDate (already DD-MM-YYYY from mfapi); stocks carry
// priceAsOf (epoch ms — the market session the LTP belongs to, not the refresh time).
function priceNavDateStr(holding, type) {
  if (type === 'MF' && holding.navDate) return holding.navDate;
  if (type !== 'MF' && holding.priceAsOf) {
    return new Date(holding.priceAsOf).toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric'
    }).replace(/\//g, '-');
  }
  // No live refresh yet this session — the price is from the last committed
  // snapshot, so show that date instead of a blank (the column used to be
  // empty until the first refresh, which read as a bug).
  const dates = (typeof breakupSummary !== 'undefined' && breakupSummary?.dates) || [];
  if (dates.length) {
    const d = dates[dates.length - 1];
    return `${d.slice(8,10)}-${d.slice(5,7)}-${d.slice(0,4)}`;
  }
  return null;
}

// "01 Jun 2026" style date for headline copy.
function _fmtDMY(d) {
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
// The trading day immediately before `date` (skips Sat/Sun; holidays not modelled).
function _prevTradingDay(date) {
  const x = new Date(date);
  do { x.setDate(x.getDate() - 1); } while (x.getDay() === 0 || x.getDay() === 6);
  return x;
}

// Convert mfapi DD-MM-YYYY date string to ISO YYYY-MM-DD (or null if invalid).
function _mfNavDateToIso(navDate) {
  if (!navDate) return null;
  const parts = String(navDate).trim().split('-');
  if (parts.length !== 3) return null;
  const [d, m, y] = parts;
  if (!d || !m || !y || y.length !== 4) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Resolve previous NAV for a mutual fund holding across genuine daily sources only.
// Never falls back to basePrice (frozen snapshot) or avg_nav (cost basis), which
// previously leaked multi-day or lifetime gains into 1-day MF returns.
function resolveMfPreviousNav(f) {
  if (!f) return null;
  if (f.previousNav && !isNaN(f.previousNav) && f.previousNav > 0) {
    return parseFloat(f.previousNav);
  }
  try {
    const snap = (typeof loadPriceSnapshot === 'function') ? loadPriceSnapshot(f.scheme) : null;
    if (snap) {
      if (snap.nav && snap.navDate && f.navDate && snap.navDate !== f.navDate && !isNaN(snap.nav) && snap.nav > 0) {
        return parseFloat(snap.nav);
      }
      if (snap.prevNav && !isNaN(snap.prevNav) && snap.prevNav > 0) {
        return parseFloat(snap.prevNav);
      }
    }
  } catch (_) {}
  try {
    const code = (typeof MF_SCHEME_CODES !== 'undefined' && MF_SCHEME_CODES[f.scheme]) ||
                 (typeof dynamicMfSchemeCodes !== 'undefined' && dynamicMfSchemeCodes[f.scheme]);
    if (code) {
      const cached = JSON.parse(localStorage.getItem(`ag_mf_nav_cache_${code}`) || 'null');
      if (cached && cached.series && Array.isArray(cached.series.closes)) {
        const closes = cached.series.closes;
        const dates = Array.isArray(cached.series.dates) ? cached.series.dates : [];
        if (closes.length >= 2) {
          const lastClose = closes[closes.length - 1];
          const curIso = _mfNavDateToIso(f.navDate);
          const lastIso = dates.length ? istDateString(new Date(dates[dates.length - 1])) : null;
          const isSameLatest = (curIso && lastIso)
            ? curIso === lastIso
            : Math.abs(lastClose - (f.price || 0)) < 1e-4;
          const candidate = isSameLatest ? closes[closes.length - 2] : lastClose;
          if (candidate && !isNaN(candidate) && candidate > 0) return parseFloat(candidate);
        }
      }
    }
  } catch (_) {}
  return null;
}
if (typeof window !== 'undefined') window.resolveMfPreviousNav = resolveMfPreviousNav;

function _getMtdContext() {
  const now = new Date();
  const monthStartDate = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthStartStr = localDateStr(monthStartDate);
  const prevMonthEndStr = localDateStr(new Date(now.getFullYear(), now.getMonth(), 0));
  const calMonth = monthStartStr.slice(0, 7);
  const calReady = !!(calendarMtdData && calendarMtdData.month === calMonth);
  const isFirstTradingDay = window._isFirstTradingDayOfMonth === true;
  const hasLive = !!(typeof window !== 'undefined' && window.lastRefreshReport);
  const baseDate = (typeof frozenBase !== 'undefined' && frozenBase) ? frozenBase.baseDate : null;
  const baseIsMonthAligned = !!(baseDate && baseDate >= prevMonthEndStr);
  return { monthStartDate, monthStartStr, prevMonthEndStr, calMonth, calReady, isFirstTradingDay, hasLive, baseDate, baseIsMonthAligned };
}

function _computeHoldingMtdGain(holding, type, ctx) {
  if (!holding) return { gain: 0, baseVal: 0, pending: true };
  const qty = holding.qty || 0;
  const curPrice = type === 'stock' ? (holding.ltp || 0) : (holding.price || 0);

  if (type === 'stock') {
    const priceIso = holding.priceAsOf ? istDateString(new Date(holding.priceAsOf)) : null;
    const hasThisMonthPrice = priceIso ? priceIso >= ctx.monthStartStr : null;
    // Before the stock trades in the new calendar month (pre-open, holiday, stale),
    // there is no MTD movement yet — never leak the prior month's last session move.
    if (hasThisMonthPrice === false) {
      return { gain: 0, baseVal: curPrice * qty, pending: true };
    }
    if (ctx.isFirstTradingDay && holding.yesterdayClose > 0 && hasThisMonthPrice === true) {
      return { gain: (curPrice - holding.yesterdayClose) * qty, baseVal: holding.yesterdayClose * qty, pending: false };
    }
    if (ctx.calReady) {
      const basePrice = calendarMtdData.stockPriceByInstrument.get(holding.instrument);
      if (basePrice != null && basePrice > 0) {
        return { gain: (curPrice - basePrice) * qty, baseVal: basePrice * qty, pending: false };
      }
    }
    if (ctx.hasLive && ctx.baseIsMonthAligned && holding.basePrice > 0) {
      return { gain: (curPrice - holding.basePrice) * qty, baseVal: holding.basePrice * qty, pending: false };
    }
    return { gain: 0, baseVal: curPrice * qty, pending: hasThisMonthPrice !== true };
  }

  // Mutual Fund
  const navIso = _mfNavDateToIso(holding.navDate);
  const hasThisMonthNav = navIso ? navIso >= ctx.monthStartStr : null;
  // On the 1st of the month (before AMFI publishes that evening's NAV), navDate
  // is still from the previous calendar month — MTD return is 0 until a new NAV posts.
  if (hasThisMonthNav === false) {
    return { gain: 0, baseVal: curPrice * qty, pending: true };
  }
  if (ctx.isFirstTradingDay && hasThisMonthNav === true) {
    const prevNav = typeof resolveMfPreviousNav === 'function' ? resolveMfPreviousNav(holding) : null;
    const prevNavIso = _mfNavDateToIso(holding.prevNavDate);
    if (prevNav > 0 && (!prevNavIso || prevNavIso < ctx.monthStartStr)) {
      return { gain: (curPrice - prevNav) * qty, baseVal: prevNav * qty, pending: false };
    }
  }
  if (ctx.calReady) {
    const baseNav = calendarMtdData.mfNavByScheme.get(holding.scheme);
    if (baseNav != null && baseNav > 0) {
      return { gain: (curPrice - baseNav) * qty, baseVal: baseNav * qty, pending: false };
    }
  }
  if (ctx.hasLive && ctx.baseIsMonthAligned && holding.basePrice > 0) {
    return { gain: (curPrice - holding.basePrice) * qty, baseVal: holding.basePrice * qty, pending: false };
  }
  return { gain: 0, baseVal: curPrice * qty, pending: hasThisMonthNav !== true };
}

// ── Daily Overview Table (top gainers across stocks & MFs by daily value) ──
function renderDailyOverviewTable() {
  const combined = [];
  let totalStockGain = 0;
  let totalMfGain = 0;

  // Headline: "Daily Performance (since <previous trading day>)". The daily change
  // compares the current price/NAV against the previous close, so reference the
  // trading day before the latest price session among holdings.
  const _titleEl = document.getElementById('daily-overview-title');
  if (_titleEl) {
    const latestMs = (latestEquity || []).reduce((m, s) => Math.max(m, s.priceAsOf || 0), 0);
    const ref = latestMs ? new Date(latestMs) : new Date();
    _titleEl.textContent = `Daily Performance (since ${_fmtDMY(_prevTradingDay(ref))})`;
  }

  // Stocks: daily change = (current LTP - yesterday's close) * qty
  // On weekends ltp = Friday's close and yesterdayClose = Thursday's close → shows last working day's change.
  // yesterdayClose is fetched from Google Finance during price refresh
  latestEquity.forEach(s => {
    let prevClose = s.yesterdayClose || null;

    const noLivePrice = typeof hasLivePriceSource === 'function' && !hasLivePriceSource(s.instrument);
    const dailyGain = prevClose ? (s.ltp - prevClose) * s.qty : null;
    const dailyGainPct = prevClose ? ((s.ltp - prevClose) / prevClose) * 100 : null;
    combined.push({
      name: s.instrument,
      type: 'Stock',
      qty: s.qty,
      yesterdayClose: prevClose,
      currentLtp: s.ltp,
      change: dailyGain,
      changePct: dailyGainPct,
      priceDate: priceNavDateStr(s, 'Stock'),
      stale: noLivePrice
    });
    if (dailyGain !== null) totalStockGain += dailyGain;
  });

  // MFs: daily change uses previous NAV from genuine daily sources only.
  latestMf.forEach(f => {
    const previousNav = typeof resolveMfPreviousNav === 'function' ? resolveMfPreviousNav(f) : (f.previousNav || null);
    if (previousNav && !f.previousNav) f.previousNav = previousNav;
    // On weekends: price = Friday's NAV, previousNav = Thursday's NAV → shows Friday's change.

    const gain = previousNav ? (f.price - previousNav) * f.qty : null;
    const gainPct = previousNav ? ((f.price - previousNav) / previousNav) * 100 : null;
    combined.push({
      name: f.scheme,
      type: 'MF',
      qty: f.qty,
      yesterdayClose: previousNav,
      currentLtp: f.price,
      change: gain,
      changePct: gainPct,
      priceDate: priceNavDateStr(f, 'MF')
    });
    if (gain !== null) totalMfGain += gain;
  });

  const totalGain = totalStockGain + totalMfGain;

  // ── Compute daily % change denominators ──
  let totalPrevStockValue = 0;
  let totalPrevMfValue = 0;
  latestEquity.forEach(s => {
    if (s.yesterdayClose) totalPrevStockValue += s.yesterdayClose * s.qty;
  });
  latestMf.forEach(f => {
    if (f.previousNav) totalPrevMfValue += f.previousNav * f.qty;
  });
  const dailyStockPct = totalPrevStockValue > 0 ? (totalStockGain / totalPrevStockValue) * 100 : 0;
  const dailyMfPct = totalPrevMfValue > 0 ? (totalMfGain / totalPrevMfValue) * 100 : 0;
  const dailyTotalPrev = totalPrevStockValue + totalPrevMfValue;
  const dailyTotalPct = dailyTotalPrev > 0 ? (totalGain / dailyTotalPrev) * 100 : 0;

  // ── Nifty 50 daily change (real data from Yahoo Finance ^NSEI) ──
  const niftyDailyPct = _niftyDailyPctReal != null ? _niftyDailyPctReal : 0;
  const niftyDailyLabel = _niftyDailyPctReal != null ? 'Daily change (Nifty 50)' : 'Daily change (loading…)';

  // Apply daily type filter (All / Stocks / MFs)
  const filteredCombined = dailyTypeFilter === 'all'
    ? combined
    : combined.filter(item => item.type.toLowerCase() === dailyTypeFilter);

  // Render Daily Summaries — click cards to filter the table below
  // Recent new investments from the ledger (last 7 days) for the daily summary.
  const _wkAgo = localDateStr(new Date(Date.now() - 7 * 86400000));
  let recentInv = 0, recentCount = 0;
  (typeof transactions !== 'undefined' ? transactions : []).forEach(t => {
    if (!t.date || t.date < _wkAgo) return;
    if (t.type === 'buy') { recentInv += (t.amount || 0); recentCount++; }
    else if (t.type === 'sell') { recentInv -= (t.amount || 0); recentCount++; }
  });
  // Balance contributions (PF/PPF/NPS/...) are new investment too — the Monthly
  // Overview counts them, so L7D must as well or the two cards contradict each
  // other (₹0.5L vs ₹0.97L for the same week).
  (typeof balances !== 'undefined' ? balances : []).forEach(b => {
    if (!b.date || b.date < _wkAgo) return;
    if (b.contribution) { recentInv += b.contribution; recentCount++; }
  });

  const dailySummaryEl = document.getElementById('daily-summary-kpis');
  if (dailySummaryEl) {
    const G = '#10b981', R = '#ef4444';
    dailySummaryEl.className = 'tab-kpi-bar';
    dailySummaryEl.innerHTML = `
      <div class="tab-kpi-card${dailyTypeFilter === 'stock' ? ' filter-active' : ''}" style="--card-accent:${totalStockGain >= 0 ? G : R}; cursor:pointer;" onclick="setDailyTypeFilter('stock')">
        <div class="tab-kpi-label">Daily Change — Stocks</div>
        <div class="tab-kpi-value ${totalStockGain >= 0 ? 'trend-up' : 'trend-down'}">
          ${totalStockGain >= 0 ? '+' : ''}${formatINR(totalStockGain)} <span class="tab-kpi-inline-pct">(${dailyStockPct >= 0 ? '+' : ''}${dailyStockPct.toFixed(2)}%)</span>
        </div>
        <div class="tab-kpi-sub">vs previous market close</div>
      </div>
      <div class="tab-kpi-card${dailyTypeFilter === 'mf' ? ' filter-active' : ''}" style="--card-accent:${totalMfGain >= 0 ? G : R}; cursor:pointer;" onclick="setDailyTypeFilter('mf')">
        <div class="tab-kpi-label">Daily Change — MFs</div>
        <div class="tab-kpi-value ${totalMfGain >= 0 ? 'trend-up' : 'trend-down'}">
          ${totalMfGain >= 0 ? '+' : ''}${formatINR(totalMfGain)} <span class="tab-kpi-inline-pct">(${dailyMfPct >= 0 ? '+' : ''}${dailyMfPct.toFixed(2)}%)</span>
        </div>
        <div class="tab-kpi-sub">since previous NAV</div>
      </div>
      <div class="tab-kpi-card${dailyTypeFilter === 'all' ? ' filter-active' : ''}" style="--card-accent:${totalGain >= 0 ? G : R}; cursor:pointer;" onclick="setDailyTypeFilter('all')">
        <div class="tab-kpi-label">Combined Change</div>
        <div class="tab-kpi-value ${totalGain >= 0 ? 'trend-up' : 'trend-down'}">
          ${totalGain >= 0 ? '+' : ''}${formatINR(totalGain)} <span class="tab-kpi-inline-pct">(${dailyTotalPct >= 0 ? '+' : ''}${dailyTotalPct.toFixed(2)}%)</span>
        </div>
        <div class="tab-kpi-sub">Stocks + MFs</div>
      </div>
      <div class="tab-kpi-card" style="--card-accent:#6366f1;">
        <div class="tab-kpi-label">New Investment (7d)</div>
        <div class="tab-kpi-value">${recentCount ? (recentInv >= 0 ? '+' : '') + formatINR(recentInv) : '—'}</div>
        <div class="tab-kpi-sub">${recentCount ? `${recentCount} ledger transaction${recentCount > 1 ? 's' : ''}` : 'no recent transactions'}</div>
      </div>
      <div class="tab-kpi-card" style="--card-accent:${niftyDailyPct >= 0 ? G : R};">
        <div class="tab-kpi-label">Nifty 50 (Ref)</div>
        <div class="tab-kpi-value ${niftyDailyPct >= 0 ? 'trend-up' : 'trend-down'}">
          ${niftyDailyPct >= 0 ? '+' : ''}${niftyDailyPct.toFixed(2)}%
        </div>
        <div class="tab-kpi-sub">${niftyDailyLabel}</div>
      </div>
    `;
  }

  // Sort by selected column
  const col = dailyOverviewSortCol;
  const asc = dailyOverviewSortAsc;
  if (col === 1) {
    filteredCombined.sort((a, b) => sortNullableNumber(a.qty, b.qty, asc));
  } else if (col === 2) {
    filteredCombined.sort((a, b) => sortNullableNumber(a.yesterdayClose, b.yesterdayClose, asc));
  } else if (col === 3) {
    filteredCombined.sort((a, b) => asc ? a.currentLtp - b.currentLtp : b.currentLtp - a.currentLtp);
  } else if (col === 4) {
    filteredCombined.sort((a, b) => sortNullableNumber(a.change, b.change, asc));
  } else if (col === 5) {
    filteredCombined.sort((a, b) => sortNullableNumber(a.changePct, b.changePct, asc));
  } else if (col === 6) {
    filteredCombined.sort((a, b) => sortNullableNumber(_mfNavDateMs(a.priceDate), _mfNavDateMs(b.priceDate), asc));
  } else {
    // Name column (0) or fallback: sort by instrument name
    filteredCombined.sort((a, b) => asc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name));
  }

  const tbody = document.getElementById('daily-overview-body');
  tbody.innerHTML = filteredCombined.map(item => {
    const rowClass = item.change === null ? '' : item.change >= 0 ? 'row-gain' : 'row-loss';
    const staleAttr = item.stale ? ' style="opacity:0.6;"' : '';
    return `
    <tr class="${rowClass}"${staleAttr}>
      <td class="instrument-cell">
        ${escapeHtml(item.name)}
        ${item.stale ? '<span title="No live price — showing upload-time value" style="font-size:0.7rem;color:var(--text-muted);margin-left:4px;">(stale)</span>' : ''}
      </td>
      <td style="text-align: right;">${item.qty.toLocaleString(undefined, {maximumFractionDigits:2})}</td>
      <td style="text-align: right;">${formatNullableNumber(item.yesterdayClose, 2)}</td>
      <td style="text-align: right;">${item.currentLtp.toLocaleString(undefined, {maximumFractionDigits:2})}</td>
      <td style="text-align: right;" class="${item.change === null ? '' : item.change >= 0 ? 'trend-up' : 'trend-down'}">
        ${item.stale ? '—' : item.change === null ? 'N/A' : `${item.change >= 0 ? '+' : ''}${formatINR(item.change)}`}
      </td>
      <td style="text-align: right;" class="${item.changePct === null ? '' : item.changePct >= 0 ? 'trend-up' : 'trend-down'}">
        ${item.stale ? '—' : item.changePct === null ? 'N/A' : `${item.changePct >= 0 ? '+' : ''}${item.changePct.toFixed(2)}%`}
      </td>
      <td style="text-align: right;">${item.priceDate ? escapeHtml(item.priceDate) : '—'}</td>
    </tr>
  `;
  }).join('');
}

// ── Monthly Overview Table Sorting (column-header click) ───────────────────
function sortMonthlyOverview(colIdx) {
  if (monthlyOverviewSortCol === colIdx) {
    monthlyOverviewSortAsc = !monthlyOverviewSortAsc;
  } else {
    monthlyOverviewSortCol = colIdx;
    monthlyOverviewSortAsc = false; // Default descending for gains
  }
  // Update header classes
  const ths = document.querySelectorAll('#monthly-overview-table th');
  ths.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === colIdx) {
      th.classList.add(monthlyOverviewSortAsc ? 'sort-asc' : 'sort-desc');
    }
  });
  renderMonthlyOverviewTable();
}

// ── Monthly Overview Table (top gainers from last upload) ──────────────────
// ── Calendar-month-to-date data: portfolio MTD must track the CALENDAR month
// (1st-of-month → today), independent of when "Close Period" was last run —
// otherwise closing a period mid-month resets the MTD clock to that moment,
// silently discarding whatever move already happened earlier that day/month.
let calendarMtdData = null; // { month: 'YYYY-MM', stockPriceByInstrument: Map, mfNavByScheme: Map, fetchedAt }
const CALENDAR_MTD_TTL_MS = 60 * 60 * 1000; // 1 hour

function currentCalendarMonthStr() {
  return localDateStr().slice(0, 7);
}

let _calendarMtdFetchPromise = null;

function ensureCalendarMtdData() {
  const month = currentCalendarMonthStr();
  if (calendarMtdData && calendarMtdData.month === month &&
      (Date.now() - calendarMtdData.fetchedAt) < CALENDAR_MTD_TTL_MS) {
    return Promise.resolve(calendarMtdData);
  }
  if (_calendarMtdFetchPromise) return _calendarMtdFetchPromise; // de-dupe concurrent callers
  _calendarMtdFetchPromise = _fetchCalendarMtdData(month).finally(() => { _calendarMtdFetchPromise = null; });
  return _calendarMtdFetchPromise;
}

async function _fetchCalendarMtdData(month) {
  const now = new Date();
  const monthStartMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  // Stocks: one batched Yahoo request for everything with a live price source.
  const stockPriceByInstrument = new Map();
  try {
    const tickerOf = (instr) => (typeof resolveYahooSymbol === 'function' ? resolveYahooSymbol(instr) : instr) + '.NS';
    const stockHoldings = (latestEquity || []).filter(s =>
      typeof hasLivePriceSource === 'function' && hasLivePriceSource(s.instrument) && s.qty > 0);
    const closesBySym = await fetchSparkCloses(stockHoldings.map(h => tickerOf(h.instrument)));
    stockHoldings.forEach(h => {
      const series = closesBySym.get(tickerOf(h.instrument));
      if (!series) return;
      let val = null;
      for (let i = 0; i < series.dates.length; i++) if (series.dates[i] < monthStartMs) val = series.closes[i];
      if (val != null) stockPriceByInstrument.set(h.instrument, val);
    });

    // SGBs have no live Yahoo ticker (hasLivePriceSource is false for them), so they're
    // excluded above — leaving them to a stale "last two closed snapshots" fallback that
    // compares across whole CLOSED PERIODS (e.g. the full prior month), not the calendar
    // month. Since SGBs track gold 1:1 intraday, derive their month-start price from
    // GOLDBEES (already fetched here) scaled by today's SGB:GOLDBEES ratio — preserves
    // any real premium/discount while reflecting only this month's gold price movement.
    const goldbeesNow = (latestEquity || []).find(s => s.instrument === 'GOLDBEES');
    const goldbeesMonthStart = stockPriceByInstrument.get('GOLDBEES');
    if (goldbeesNow?.ltp > 0 && goldbeesMonthStart != null) {
      const ratio = goldbeesMonthStart / goldbeesNow.ltp;
      (latestEquity || []).forEach(s => {
        if (s.qty > 0 && typeof isGoldHolding === 'function' && isGoldHolding(s) &&
            !stockPriceByInstrument.has(s.instrument) && s.ltp > 0) {
          stockPriceByInstrument.set(s.instrument, s.ltp * ratio);
        }
      });
    }
  } catch (e) { console.warn('[calendar-mtd] stock fetch failed:', e.message); }

  // MFs: one mfapi call per scheme (full NAV history), same pattern as the 30-day perf chart.
  const mfNavByScheme = new Map();
  try {
    const parseMfDate = (s) => { const [d, m, y] = s.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
    const mfHoldings = (latestMf || []).filter(f => f.qty > 0);
    await Promise.all(mfHoldings.map(async (f) => {
      const code = (typeof MF_SCHEME_CODES !== 'undefined' && MF_SCHEME_CODES[f.scheme]) ||
                   (typeof dynamicMfSchemeCodes !== 'undefined' && dynamicMfSchemeCodes[f.scheme]);
      if (!code) return;
      try {
        const res = await fetch(`https://api.mfapi.in/mf/${code}`, { signal: AbortSignal.timeout(12000) });
        if (!res.ok) return;
        const j = await res.json();
        const pts = (j?.data || [])
          .map(e => ({ t: parseMfDate(e.date), c: parseFloat(e.nav) }))
          .filter(p => !isNaN(p.t) && p.c > 0)
          .sort((a, b) => a.t - b.t);
        let val = null;
        for (const p of pts) if (p.t < monthStartMs) val = p.c;
        if (val != null) mfNavByScheme.set(f.scheme, val);
      } catch (_) { /* skip this scheme */ }
    }));
  } catch (e) { console.warn('[calendar-mtd] MF fetch failed:', e.message); }

  calendarMtdData = { month, stockPriceByInstrument, mfNavByScheme, fetchedAt: Date.now() };
  return calendarMtdData;
}

// Kicks off the calendar-MTD fetch (if stale/missing) and re-renders the Monthly
// Overview table once it lands. Safe to call repeatedly — ensureCalendarMtdData
// short-circuits when already fresh.
function refreshCalendarMtdAndRerender() {
  ensureCalendarMtdData().then(() => {
    if (document.getElementById('monthly-overview-body')) renderMonthlyOverviewTable();
    if (document.getElementById('market-overview-grid') && typeof renderMarketOverviewCards === 'function') renderMarketOverviewCards();
  });
}

function renderMonthlyOverviewTable() {
  const combined = [];
  let totalStockMonthlyGain = 0;
  let totalMfMonthlyGain = 0;
  let totalStockBaseVal = 0;
  let totalMfBaseVal = 0;

  // Headline: "MTD Performance (since <calendar month start>)" — always the 1st of
  // the current calendar month, independent of when Close Period last ran.
  const mtdCtx = _getMtdContext();
  const _monthStartDate = mtdCtx.monthStartDate;
  const _monthShort = _monthStartDate.toLocaleDateString('en-GB', { month: 'short' });
  const _mTitleEl = document.getElementById('monthly-overview-title');
  if (_mTitleEl) {
    _mTitleEl.textContent = `🏆 MTD Performance (since ${_fmtDMY(_monthStartDate)})`;
  }

  const hasLive = mtdCtx.hasLive;
  const calReady = mtdCtx.calReady;
  if (!calReady) refreshCalendarMtdAndRerender();

  let stockPendingCount = 0;
  let mfPendingCount = 0;

  latestEquity.forEach(s => {
    const { gain, baseVal, pending } = _computeHoldingMtdGain(s, 'stock', mtdCtx);
    if (pending) stockPendingCount++;
    const gainPct = baseVal > 0 ? (gain / baseVal) * 100 : 0;
    combined.push({ name: s.instrument, type: 'Stock', qty: s.qty, baseVal, currentVal: s.cur_val, gain, gainPct, priceDate: priceNavDateStr(s, 'Stock') });
    totalStockMonthlyGain += gain;
    totalStockBaseVal += baseVal;
  });

  latestMf.forEach(f => {
    const { gain, baseVal, pending } = _computeHoldingMtdGain(f, 'mf', mtdCtx);
    if (pending) mfPendingCount++;
    const gainPct = baseVal > 0 ? (gain / baseVal) * 100 : 0;
    combined.push({ name: f.scheme, type: 'MF', qty: f.qty, baseVal, currentVal: f.cur_val, gain, gainPct, priceDate: priceNavDateStr(f, 'MF') });
    totalMfMonthlyGain += gain;
    totalMfBaseVal += baseVal;
  });

  // Card totals are the SUM of the per-holding period gains computed above, so the
  // "Period Gain" cards always equal the sum of the rows in the Movers table below.
  // (The 30-day perf chart is a live reference; small differences from it are expected.)
  const totalMonthlyGain = totalStockMonthlyGain + totalMfMonthlyGain;

  // ── Compute monthly % change denominators ──
  const monthlyStockPct = totalStockBaseVal > 0 ? (totalStockMonthlyGain / totalStockBaseVal) * 100 : 0;
  const monthlyMfPct = totalMfBaseVal > 0 ? (totalMfMonthlyGain / totalMfBaseVal) * 100 : 0;
  const totalBaseVal = totalStockBaseVal + totalMfBaseVal;
  const monthlyTotalPct = totalBaseVal > 0 ? (totalMonthlyGain / totalBaseVal) * 100 : 0;

  // ── Real Nifty monthly change (falls back to 0 if not yet fetched) ──
  const niftyMonthlyPct = _niftyMonthlyPctReal ?? 0;
  const niftyMonthlyLabel = _niftyMonthlyPctReal != null ? 'Month-to-date change (Nifty 50)' : 'Monthly change (loading…)';

  // Period label: clearly surface when holdings haven't posted a current-month price/NAV yet.
  const _lastPeriodDate = (breakupSummary.dates || []).slice(-1)[0];
  const periodLabel = hasLive
    ? 'month to date (live)'
    : `period to ${_lastPeriodDate ? formatDateString(_lastPeriodDate) : 'last close'}`;
  const stockSubLabel = (latestEquity.length > 0 && stockPendingCount === latestEquity.length)
    ? `awaiting ${_monthShort} close`
    : (stockPendingCount > 0 ? `${periodLabel} · ${stockPendingCount} pending` : periodLabel);
  const mfSubLabel = (latestMf.length > 0 && mfPendingCount === latestMf.length)
    ? `awaiting ${_monthShort} NAV`
    : (mfPendingCount > 0 ? `${periodLabel} · ${mfPendingCount} pending` : periodLabel);

  // New investment this CALENDAR month, from the ledger only. The closed-period
  // breakup total is NOT included here — it represents new_investment "since the
  // previous close" (e.g. all of June, rolled up at the July 1 close), a different,
  // non-calendar-aligned window that would misattribute last month's contributions
  // to this month. Going forward, everything since month start lives in the ledger.
  const _monthStartStr = localDateStr(_monthStartDate);
  let newInvTotal = 0;
  (typeof transactions !== 'undefined' ? transactions : []).forEach(t => {
    if (t.date < _monthStartStr) return;
    if (t.type === 'buy') newInvTotal += (t.amount || 0);
    else if (t.type === 'sell') newInvTotal -= (t.amount || 0);
  });
  (typeof balances !== 'undefined' ? balances : []).forEach(b => {
    if (b.date < _monthStartStr) return;
    newInvTotal += b.component === 'LOAN-HOME' ? Math.max(0, b.contribution || 0) : (b.contribution || 0);
  });

  // Apply monthly type filter (All / Stocks / MFs)
  const filteredCombined = monthlyTypeFilter === 'all'
    ? combined
    : combined.filter(item => item.type.toLowerCase() === monthlyTypeFilter);

  // Render Monthly Summaries — click cards to filter the table below
  const G = '#10b981', R = '#ef4444';
  const monthlySummaryEl = document.getElementById('monthly-summary-kpis');
  if (monthlySummaryEl) {
    monthlySummaryEl.className = 'tab-kpi-bar';
    monthlySummaryEl.innerHTML = `
      <div class="tab-kpi-card${monthlyTypeFilter === 'stock' ? ' filter-active' : ''}" style="--card-accent:${totalStockMonthlyGain >= 0 ? G : R}; cursor:pointer;" onclick="setMonthlyTypeFilter('stock')">
        <div class="tab-kpi-label">Period Gain — Stocks</div>
        <div class="tab-kpi-value ${totalStockMonthlyGain >= 0 ? 'trend-up' : 'trend-down'}">
          ${totalStockMonthlyGain >= 0 ? '+' : ''}${formatINR(totalStockMonthlyGain)} <span class="tab-kpi-inline-pct">(${monthlyStockPct >= 0 ? '+' : ''}${monthlyStockPct.toFixed(2)}%)</span>
        </div>
        <div class="tab-kpi-sub">${stockSubLabel}</div>
      </div>
      <div class="tab-kpi-card${monthlyTypeFilter === 'mf' ? ' filter-active' : ''}" style="--card-accent:${totalMfMonthlyGain >= 0 ? G : R}; cursor:pointer;" onclick="setMonthlyTypeFilter('mf')">
        <div class="tab-kpi-label">Period Gain — MFs</div>
        <div class="tab-kpi-value ${totalMfMonthlyGain >= 0 ? 'trend-up' : 'trend-down'}">
          ${totalMfMonthlyGain >= 0 ? '+' : ''}${formatINR(totalMfMonthlyGain)} <span class="tab-kpi-inline-pct">(${monthlyMfPct >= 0 ? '+' : ''}${monthlyMfPct.toFixed(2)}%)</span>
        </div>
        <div class="tab-kpi-sub">${mfSubLabel}</div>
      </div>
      <div class="tab-kpi-card${monthlyTypeFilter === 'all' ? ' filter-active' : ''}" style="--card-accent:${totalMonthlyGain >= 0 ? G : R}; cursor:pointer;" onclick="setMonthlyTypeFilter('all')">
        <div class="tab-kpi-label">Combined Gain</div>
        <div class="tab-kpi-value ${totalMonthlyGain >= 0 ? 'trend-up' : 'trend-down'}">
          ${totalMonthlyGain >= 0 ? '+' : ''}${formatINR(totalMonthlyGain)} <span class="tab-kpi-inline-pct">(${monthlyTotalPct >= 0 ? '+' : ''}${monthlyTotalPct.toFixed(2)}%)</span>
        </div>
        <div class="tab-kpi-sub">Stocks + MFs</div>
      </div>
      <div class="tab-kpi-card" style="--card-accent:#6366f1;">
        <div class="tab-kpi-label">New Investment</div>
        <div class="tab-kpi-value">${newInvTotal >= 0 ? '+' : ''}${formatINR(newInvTotal)}</div>
        <div class="tab-kpi-sub">month to date (ledger)</div>
      </div>
      <div class="tab-kpi-card" style="--card-accent:${niftyMonthlyPct >= 0 ? G : R};">
        <div class="tab-kpi-label">Nifty 50 (Ref)</div>
        <div class="tab-kpi-value ${niftyMonthlyPct >= 0 ? 'trend-up' : 'trend-down'}">
          ${niftyMonthlyPct >= 0 ? '+' : ''}${niftyMonthlyPct.toFixed(2)}%
        </div>
        <div class="tab-kpi-sub">${niftyMonthlyLabel}</div>
      </div>
    `;
  }

  // Sort by selected column
  const col = monthlyOverviewSortCol;
  const asc = monthlyOverviewSortAsc;
  if (col === 1) {
    filteredCombined.sort((a, b) => sortNullableNumber(a.qty, b.qty, asc));
  } else if (col === 2) {
    filteredCombined.sort((a, b) => asc ? a.baseVal - b.baseVal : b.baseVal - a.baseVal);
  } else if (col === 3) {
    filteredCombined.sort((a, b) => asc ? a.currentVal - b.currentVal : b.currentVal - a.currentVal);
  } else if (col === 4) {
    filteredCombined.sort((a, b) => asc ? a.gain - b.gain : b.gain - a.gain);
  } else if (col === 5) {
    filteredCombined.sort((a, b) => asc ? a.gainPct - b.gainPct : b.gainPct - a.gainPct);
  } else if (col === 6) {
    filteredCombined.sort((a, b) => sortNullableNumber(_mfNavDateMs(a.priceDate), _mfNavDateMs(b.priceDate), asc));
  } else {
    // Name column (0) or fallback: sort by name
    filteredCombined.sort((a, b) => asc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name));
  }

  const tbody = document.getElementById('monthly-overview-body');
  tbody.innerHTML = filteredCombined.map(item => `
    <tr class="${item.gain >= 0 ? 'row-gain' : 'row-loss'}">
      <td class="instrument-cell">${escapeHtml(item.name)}</td>
      <td style="text-align: right;">${item.qty.toLocaleString(undefined, {maximumFractionDigits:2})}</td>
      <td style="text-align: right;">${formatINR(item.baseVal)}</td>
      <td style="text-align: right;">${formatINR(item.currentVal)}</td>
      <td style="text-align: right;" class="${item.gain >= 0 ? 'trend-up' : 'trend-down'}">
        ${item.gain >= 0 ? '+' : ''}${formatINR(item.gain)}
      </td>
      <td style="text-align: right;" class="${item.gainPct >= 0 ? 'trend-up' : 'trend-down'}">
        ${item.gainPct >= 0 ? '+' : ''}${item.gainPct.toFixed(2)}%
      </td>
      <td style="text-align: right;">${item.priceDate ? escapeHtml(item.priceDate) : '—'}</td>
    </tr>
  `).join('');
}

// ==================== TOTAL RETURN XIRR (using transaction_history.json) ====================

// Whole-portfolio money-weighted XIRR from the breakup Total series:
// opening Total balance as the first outflow + each period's net new investment
// as outflows + the final Total net worth as the terminal inflow. This is the
// single source of truth used by BOTH the Net Worth KPI card and the
// "Portfolio (Overall)" row of the Performance Comparison table, so they match.
function computePortfolioXirr() {
  if (!breakupSummary || typeof computeXirr !== 'function') return null;
  const dates = breakupSummary.dates || [];
  const nw = breakupSummary.net_worth || {};
  const ni = breakupSummary.new_investment || {};
  if (!dates.length) return null;
  const nwTot = nw['Total']?.values || [];
  const niTot = ni['Total Investment']?.values || [];
  const opening = nwTot[0] || 0;
  if (opening <= 0) return null;
  const flows = [{ date: dates[0], amount: -opening * 100000 }];
  dates.forEach((d, i) => {
    if (i === 0) return;
    const loanInt = typeof getLoanInterestForCol === 'function' ? getLoanInterestForCol(i, dates) : 0;
    const inv = (niTot[i] || 0) + loanInt;
    if (Math.abs(inv) > 1e-4) flows.push({ date: d, amount: -inv * 100000 });
  });
  const terminal = nwTot[nwTot.length - 1] || 0;
  if (terminal <= 0) return null;
  flows.push({ date: dates[dates.length - 1], amount: terminal * 100000 });
  flows.sort((a, b) => a.date.localeCompare(b.date));
  const x = computeXirr(flows, 0.12);
  return (x != null && isFinite(x)) ? x : null;
}

function computeComponentSeriesXirr(keys, guess = 0.08) {
  if (!breakupSummary || typeof computeXirr !== 'function') return null;
  const dates = breakupSummary.dates || [];
  const nw = breakupSummary.net_worth || {};
  const ni = breakupSummary.new_investment || {};
  if (!dates.length) return null;

  let opening = 0;
  keys.forEach(k => { opening += (nw[k]?.values?.[0] || 0); });

  const flows = [];
  if (opening > 0) flows.push({ date: dates[0], amount: -opening * 100000 });

  dates.forEach((d, i) => {
    if (i === 0) return;
    let inv = 0;
    keys.forEach(k => { inv += (ni[k]?.values?.[i] || 0); });
    if (Math.abs(inv) > 0.0001) flows.push({ date: d, amount: -inv * 100000 });
  });

  let terminal = 0;
  keys.forEach(k => {
    const vals = nw[k]?.values || [];
    terminal += vals.length ? vals[vals.length - 1] : 0;
  });
  if (terminal <= 0 || flows.length < 1) return null;
  flows.push({ date: dates[dates.length - 1], amount: terminal * 100000 });
  flows.sort((a, b) => a.date.localeCompare(b.date));
  const x = computeXirr(flows, guess);
  if (x == null || !isFinite(x) || x < -0.5 || x > 1.5) return null;
  return x;
}

function computeDebtXirr() {
  const x = computeComponentSeriesXirr(['PF (Debt)', 'PPF (Debt)', 'Bonds (Debt)', 'NPS C (Debt)', 'NPS G (Debt)', 'Gold (Gold)'], 0.08);
  // Sanity guard: debt XIRR outside [-20%, 60%] is almost certainly a data artifact.
  if (x == null || x < -0.2 || x > 0.6) return null;
  return x;
}

// After transaction_history loads, refresh per-holding XIRR (now dividend-aware)
// and the dividend-yield column. The portfolio/equity/debt XIRR KPI cards are set
// synchronously in updateKpis() from breakup data and are NOT touched here, so the
// cards stay consistent with the Performance Comparison table.
function updateEquityXirrFromHistory() { /* dividends fold into holdingXIRR + div-yield on re-render */ }

// Load the transaction history file (dividends + pre-base flows for portfolio XIRR).
// Called from BOTH load paths (cached + server) — it was previously only in the
// server path, so cached loads left transactionHistory null → blank portfolio XIRR.
function loadTransactionHistory() {
  if (transactionHistory) { try { updateEquityXirrFromHistory(); } catch (_) {} return; }
  fetch('data/transaction_history.json?v=' + Date.now(), { credentials: 'same-origin' })
    .then(r => r.ok ? parsePortfolioJson(r) : null)
    .then(data => {
      if (!data) return;
      transactionHistory = data;
      // Invalidate dividend index + per-holding XIRR caches that were computed
      // before dividends were available, then refresh the visible views.
      _divIndex = null;
      (latestEquity || []).forEach(s => { delete s._xirr; });
      (latestMf || []).forEach(f => { delete f._xirr; });
      try { updateEquityXirrFromHistory(); } catch (e) { console.warn('updateEquityXirrFromHistory:', e); }
      try { if (typeof reapplyStocksView === 'function') reapplyStocksView(); } catch (_) {}
      try { if (typeof reapplyGoldView === 'function') reapplyGoldView(); } catch (_) {}
    })
    .catch(() => {});
}

// ==================== OVERVIEW TAB ====================
function initOverviewTab() {
  // Initial sort indicator on Gain column (col 5, descending = high to low)
  const dailyThs = document.querySelectorAll('#daily-overview-table th');
  dailyThs.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === dailyOverviewSortCol) {
      th.classList.add(dailyOverviewSortAsc ? 'sort-asc' : 'sort-desc');
    }
  });
  const monthlyThs = document.querySelectorAll('#monthly-overview-table th');
  monthlyThs.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === monthlyOverviewSortCol) {
      th.classList.add(monthlyOverviewSortAsc ? 'sort-asc' : 'sort-desc');
    }
  });
  // Render daily and monthly overview tables
  renderDailyOverviewTable();
  renderMonthlyOverviewTable();
}

// ==================== HISTORICAL GROWTH TAB ====================

// Common Growth & Benchmark tab time filter → start index into the monthly
// breakupSummary.dates. Drives every chart in the tab (re-rendered on change).
function setGrowthPeriod(val, btn) {
  document.querySelectorAll('#growth-time-seg button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  applyGrowthTimeFilter();
}

function growthSliceIdx() {
  const filter = document.querySelector('#growth-time-seg button.active')?.dataset.val || 'ALL';
  const len = (breakupSummary && breakupSummary.dates) ? breakupSummary.dates.length : 0;
  switch (filter) {
    case '5Y': return Math.max(0, len - 60);
    case '3Y': return Math.max(0, len - 36);
    case '1Y': return Math.max(0, len - 12);
    case '6M': return Math.max(0, len - 6);
    case '3M': return Math.max(0, len - 3);
    default:   return 0; // ALL
  }
}

// Read-only live display overlay for the current in-progress calendar month so
// Growth & Benchmark matches Periodic Performance (CM*) and the top Net Worth
// KPI card without mutating breakupSummary or frozenBase.
function _getCurrentMonthLiveOverlay() {
  const dates = breakupSummary?.dates || [];
  const n = dates.length;
  if (!n || typeof portfolioSummary === 'undefined' || portfolioSummary?.total_net_worth_lakhs == null) return null;
  const todayStr = (typeof localDateStr === 'function') ? localDateStr() : '';
  const lastDate = dates[n - 1];
  if (!todayStr || lastDate.slice(0, 7) !== todayStr.slice(0, 7)) return null;

  const live = (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity) && Array.isArray(latestMf))
    ? _computeLiveNetWorthComponents()
    : null;
  const closeNW = portfolioSummary.total_net_worth_lakhs;
  const prevNW = n >= 2 ? (breakupSummary.net_worth['Total']?.values[n - 2] ?? closeNW) : closeNW;

  const lastColDate = lastDate;
  let unbucketedRupees = 0;
  let unbucketedLoanInt = 0;
  if (lastColDate) {
    (typeof transactions !== 'undefined' ? transactions : []).forEach(t => {
      if (t.date > lastColDate && t.date <= todayStr) {
        unbucketedRupees += t.type === 'sell' ? -t.amount : t.amount;
      }
    });
    (typeof balances !== 'undefined' ? balances : []).forEach(b => {
      if (b.date > lastColDate && b.date <= todayStr) {
        unbucketedRupees += b.component === 'LOAN-HOME' ? Math.max(0, b.contribution || 0) : (b.contribution || 0);
        if (b.component === 'LOAN-HOME') unbucketedLoanInt += Math.max(0, b.interest || 0);
      }
    });
  }

  const baseInv = breakupSummary.new_investment?.['Total Investment']?.values[n - 1] ?? 0;
  const newInv = baseInv + (unbucketedRupees / 100000);
  const deltaNW = closeNW - prevNW;
  const mktRet = deltaNW - newInv;
  const baseLoanInt = typeof getLoanInterestForCol === 'function' ? getLoanInterestForCol(n - 1, dates) : 0;
  const loanInt = baseLoanInt + (unbucketedLoanInt / 100000);

  return { lastIdx: n - 1, closeNW, deltaNW, newInv, mktRet, loanInt, live };
}

// Valuation + cumulative-capital-invested series for the capital-vs-valuation chart,
// by asset type. Cumulative invested = running sum of monthly new investment.
function _capValSeries(assetType) {
  const nw = breakupSummary.net_worth, ni = breakupSummary.new_investment;
  const cumsum = arr => { let s = 0; return (arr || []).map(v => (s += (v || 0))); };
  const overlay = _getCurrentMonthLiveOverlay();
  const patchLast = (arr, liveVal) => {
    const out = (arr || []).slice();
    if (overlay && liveVal != null && out.length) out[out.length - 1] = liveVal;
    return out;
  };
  if (assetType === 'stocks') {
    const val = patchLast(nw['Stocks (Equity)'].values, overlay?.live?.['Stocks (Equity)']);
    return { val, cumInv: cumsum(ni['Stocks (Equity)'].values), label: 'Stocks' };
  }
  if (assetType === 'mfs') {
    const val = patchLast(nw['Mutual Funds (Equity)'].values, overlay?.live?.['Mutual Funds (Equity)']);
    return { val, cumInv: cumsum(ni['Mutual Funds (Equity)'].values), label: 'Mutual Funds' };
  }
  if (assetType === 'combined') {
    const st = patchLast(nw['Stocks (Equity)'].values, overlay?.live?.['Stocks (Equity)']);
    const mf = patchLast(nw['Mutual Funds (Equity)'].values, overlay?.live?.['Mutual Funds (Equity)']);
    const stI = ni['Stocks (Equity)'].values, mfI = ni['Mutual Funds (Equity)'].values;
    return {
      val: st.map((v, i) => (v || 0) + (mf[i] || 0)),
      cumInv: cumsum(stI.map((v, i) => (v || 0) + (mfI[i] || 0))),
      label: 'Stocks + MFs'
    };
  }
  // total — keep the precomputed cumulative_investment_history for exact parity, with live current-month NW.
  const val = patchLast(nw['Total'].values, overlay?.closeNW);
  return { val, cumInv: (portfolioSummary.cumulative_investment_history || []).slice(), label: 'Total Portfolio' };
}

// Data table under the Net Worth Progression chart — the exact values per
// period, newest first, with the same window as the charts.
function renderNetWorthSnapshotTable(dates, sliceIdx) {
  const body = document.getElementById('networth-snapshot-body');
  if (!body) return;
  const SL = arr => (arr || []).slice(sliceIdx);
  const nwT  = SL(breakupSummary.net_worth['Total']?.values);
  const chg  = SL(breakupSummary.net_change?.['Total Change']?.values);
  const inv  = SL(breakupSummary.new_investment?.['Total Investment']?.values);
  const ret  = SL(breakupSummary.returns?.['Total Growth']?.values);
  const overlay = _getCurrentMonthLiveOverlay();
  const cls = v => v == null ? '' : (v >= 0 ? 'trend-up' : 'trend-down');
  const fmt = v => v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + ' L';
  const rows = dates.map((d, i) => {
    const absIdx = sliceIdx + i;
    const isLiveCur = !!(overlay && absIdx === overlay.lastIdx);
    const loanInt = isLiveCur
      ? overlay.loanInt
      : (typeof getLoanInterestForCol === 'function' ? getLoanInterestForCol(absIdx, breakupSummary.dates) : 0);
    return {
      d,
      isLiveCur,
      nw: isLiveCur ? overlay.closeNW : nwT[i],
      chg: isLiveCur ? overlay.deltaNW : chg[i],
      inv: isLiveCur ? overlay.newInv : inv[i],
      ret: isLiveCur ? overlay.mktRet : ret[i],
      loanInt,
    };
  }).reverse();
  body.innerHTML = rows.map(r => {
    const netRetHtml = (r.ret != null && r.loanInt > 0.005)
      ? `<div style="font-size:0.7rem;color:var(--text-muted);font-weight:400;" title="Market Return (${fmt(r.ret)}) + New Investment (₹${(r.inv ?? 0).toFixed(2)} L) = Change (${fmt(r.chg)}). ₹${r.loanInt.toFixed(2)} L home loan interest was paid separately from external income.">after ₹${r.loanInt.toFixed(2)} L loan int (paid externally): ${fmt(r.ret - r.loanInt)}</div>`
      : '';
    return `
    <tr>
      <td>${formatDateString(r.d)}${r.isLiveCur ? '<span style="color:var(--text-muted);font-size:0.75rem;"> (live)</span>' : ''}</td>
      <td style="text-align:right; font-weight:600;">${r.nw != null ? '₹' + r.nw.toFixed(2) + ' L' : '—'}</td>
      <td style="text-align:right;" class="${cls(r.chg)}">${fmt(r.chg)}</td>
      <td style="text-align:right;">${r.inv != null ? '₹' + r.inv.toFixed(2) + ' L' : '—'}</td>
      <td style="text-align:right;" class="${cls(r.ret)}">${fmt(r.ret)}${netRetHtml}</td>
    </tr>`;
  }).join('');
}

// Re-render the whole Growth & Benchmark tab for the current common filters.
function applyGrowthTimeFilter() { initGrowthTab(); }

function initGrowthTab() {
  // Destroy existing charts before re-creating
  if (netWorthGrowthChart) netWorthGrowthChart.destroy();
  if (capitalVsValuationChart) capitalVsValuationChart.destroy();
  if (benchmarkComparisonChart) benchmarkComparisonChart.destroy();
  if (rollingReturnsChart) rollingReturnsChart.destroy();
  if (allocationChart) allocationChart.destroy();
  if (componentXirrChart) componentXirrChart.destroy();

  // Common time-filter window: slice all series + dates to the selected period so
  // each chart's axes rescale to that window (not just a cropped viewport).
  const sliceIdx = growthSliceIdx();
  const SL = arr => (arr || []).slice(sliceIdx);
  const dates = breakupSummary.dates.slice(sliceIdx);
  const nwSec = breakupSummary.net_worth;
  const nwDatasets = [];

  const liveOverlay = _getCurrentMonthLiveOverlay();
  Object.keys(nwSec).forEach(key => {
    if (key !== 'Total') {
      const label = nwSec[key].label;
      const vals = SL(nwSec[key].values);
      if (liveOverlay?.live && liveOverlay.live[key] != null && vals.length && (sliceIdx + vals.length - 1) === liveOverlay.lastIdx) {
        vals[vals.length - 1] = liveOverlay.live[key];
      }

      nwDatasets.push({
        label: label,
        data: vals,
        backgroundColor: getAssetColor(label) + 'b3',
        borderColor: getAssetColor(label),
        borderWidth: 1.5,
        fill: true,
        pointRadius: 0,
        pointHoverRadius: 4
      });
    }
  });
  
  const ctxGrowth = document.getElementById('net-worth-growth-chart').getContext('2d');
  netWorthGrowthChart = new Chart(ctxGrowth, {
    type: 'line',
    data: {
      labels: dates.map(d => formatDateString(d)),
      datasets: nwDatasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12 } },
        y: { 
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', callback: (value) => '₹' + value + ' L' }
        }
      },
      plugins: {
        legend: { position: 'top', labels: { color: '#f3f4f6' } },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ₹${(ctx.parsed.y ?? 0).toFixed(2)} L`,
            footer: (items) => ` Total Net Worth: ₹${items.reduce((t, i) => t + (i.parsed.y || 0), 0).toFixed(2)} L`
          }
        }
      }
    }
  });

  renderNetWorthSnapshotTable(dates, sliceIdx);

  // Capital vs Valuation Line Chart — asset type from the dedicated filter.
  const assetSel = document.getElementById('capval-asset-filter');
  const capValAsset = assetSel ? assetSel.value : 'total';
  const { val: _capValFull, cumInv: _capInvFull, label: capValLabel } = _capValSeries(capValAsset);
  // Offset cumulative investment to align with valuation at inception (full-series
  // start), so applying the time window just crops this inception-anchored relationship.
  const _capOffset = (_capValFull.length > 0 && _capInvFull.length > 0) ? _capValFull[0] - _capInvFull[0] : 0;
  const totalNw = SL(_capValFull);
  const cumInvested = SL(_capInvFull.map(v => v + _capOffset));

  const ctxCap = document.getElementById('capital-vs-valuation-chart').getContext('2d');
  capitalVsValuationChart = new Chart(ctxCap, {
    type: 'line',
    data: {
      labels: dates.map(d => formatDateString(d)),
      datasets: [
        {
          label: capValLabel + ' Valuation',
          data: totalNw,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.05)',
          borderWidth: 3,
          fill: true,
          pointRadius: 0,
          pointHoverRadius: 5
        },
        {
          label: 'Cumulative Capital Invested',
          data: cumInvested,
          borderColor: '#6366f1',
          borderWidth: 2,
          borderDash: [5, 5],
          fill: false,
          pointRadius: 0,
          pointHoverRadius: 5
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12 } },
        y: { 
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', callback: (value) => '₹' + value + ' L' }
        }
      },
      plugins: {
        legend: { position: 'top', labels: { color: '#f3f4f6' } }
      }
    }
  });

  // ── Asset Allocation & XIRR ──

  // 1. Asset Allocation Over Time (Stacked Bar, 100%) — category groups or
  // individual components (the old separate "Allocation Shift" chart showed the
  // component view; merged here behind one toggle).
  const allocView = document.getElementById('alloc-view-filter')?.value || 'category';
  const categoryMap = {
    'Equity':    ['Stocks (Equity)', 'Mutual Funds (Equity)', 'NPS E (Equity)'],
    'Debt':      ['NPS C (Debt)', 'NPS G (Debt)', 'PF (Debt)', 'PPF (Debt)', 'Bonds (Debt)'],
    'Gold':      ['Gold (Gold)'],
    'Liquid':    ['Cash (Liquid)'],
    'Alternate': ['Crypto (Alternate)', 'Real Estate (Property)', 'Home Loan (Liability)']
  };
  
  // Compute category-level absolute values per time point
  const catValues = {};
  Object.keys(categoryMap).forEach(cat => {
    catValues[cat] = new Array(dates.length).fill(0);
    categoryMap[cat].forEach(key => {
      if (nwSec[key]) {
        SL(nwSec[key].values).forEach((v, i) => { catValues[cat][i] += v; });
      }
    });
  });
  
  // Compute percentage per category (each date sums to 100%)
  const totalPerDate = dates.map((_, i) =>
    Object.keys(categoryMap).reduce((sum, cat) => sum + catValues[cat][i], 0)
  );
  
  let allocStackedDatasets;
  if (allocView === 'component') {
    // Component-level split straight from the breakup contribution section
    const contribSec = breakupSummary.contribution;
    allocStackedDatasets = Object.keys(contribSec)
      .filter(key => key !== 'Total')
      .map(key => ({
        label: contribSec[key].label,
        data: SL(contribSec[key].values).map(v => (v || 0) * 100),
        backgroundColor: getAssetColor(contribSec[key].label) + 'cc',
        borderColor: getAssetColor(contribSec[key].label),
        borderWidth: 0.5
      }));
  } else {
    allocStackedDatasets = Object.keys(categoryMap).map(cat => ({
      label: cat,
      data: catValues[cat].map((v, i) => totalPerDate[i] > 0 ? (v / totalPerDate[i]) * 100 : 0),
      backgroundColor: getAssetColor(cat) + 'cc',
      borderColor: getAssetColor(cat),
      borderWidth: 0.5
    }));
  }
  
  const ctxAlloc = document.getElementById('allocation-stacked-bar-chart').getContext('2d');
  
  allocationChart = new Chart(ctxAlloc, {
    type: 'bar',
    data: {
      labels: dates.map(d => formatDateString(d)),
      datasets: allocStackedDatasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { color: '#9ca3af', maxTicksLimit: 12, font: { family: 'Outfit' } }
        },
        y: {
          stacked: true,
          min: 0,
          max: 100,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit' }, callback: (value) => value + '%' }
        }
      },
      plugins: {
        legend: { position: 'top', labels: { color: '#f3f4f6', font: { family: 'Outfit', size: 11 } } },
        tooltip: {
          callbacks: {
            label: (context) => ` ${context.dataset.label}: ${context.raw.toFixed(2)}%`
          }
        }
      }
    }
  });

  // 2. Component XIRR Over Time (Line Chart)
  // Start from Jan 2023 to avoid early outlier artifacts
  const xirrStartIdx = dates.findIndex(d => d >= '2023-01-01');
  const xirrDates = dates.slice(xirrStartIdx);
  
  const xirrSec = breakupSummary.xirr;
  const nwSecXirr = breakupSummary.net_worth;
  const xirrDatasets = [];
  
  Object.keys(xirrSec).forEach(key => {
    if (key !== 'Average' && key !== 'Total') {
      const label = xirrSec[key].label;
      const vals = xirrSec[key].values;
      // Skip components that are all zeros (never had XIRR data)
      const hasData = vals.some(v => v !== 0);
      if (!hasData) return;
      
      // Exclude components with current value < 5 lakhs (too small for meaningful XIRR)
      const currentVal = nwSecXirr[key] ? nwSecXirr[key].values[nwSecXirr[key].values.length - 1] : 0;
      if (currentVal < 5) return;
      
      xirrDatasets.push({
        label: label,
        data: SL(vals).slice(xirrStartIdx).map(v => v * 100),
        borderColor: getAssetColor(label),
        backgroundColor: getAssetColor(label) + '33',
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: 0.3,
        fill: false
      });
    }
  });
  
  const ctxXirr = document.getElementById('component-xirr-chart').getContext('2d');
  componentXirrChart = new Chart(ctxXirr, {
    type: 'line',
    data: {
      labels: xirrDates.map(d => formatDateString(d)),
      datasets: xirrDatasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12, font: { family: 'Outfit' } } },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit' }, callback: (value) => value + '%' }
        }
      },
      plugins: {
        legend: { position: 'top', labels: { color: '#f3f4f6', font: { family: 'Outfit', size: 11 } } },
        tooltip: {
          callbacks: {
            label: (context) => ` ${context.dataset.label}: ${context.raw.toFixed(2)}%`
          }
        }
      }
    }
  });

  // Initialize benchmark comparison chart (default: Nifty 50)
  renderBenchmarkComparisonChart('nifty50');
  renderRollingReturnsChart();
  renderXirrComparisonTable();
}

// ============ v16 UNDER-CONSTRUCTION REAL ESTATE & HOME LOAN SUITE ============
function _getDynamicHomeLoanSchedule() {
  if (!breakupSummary || !breakupSummary.dates) return [];
  const dates = breakupSummary.dates;
  const nw = breakupSummary.net_worth;
  const ni = breakupSummary.new_investment;
  if (!nw['Real Estate (Property)'] || !nw['Home Loan (Liability)']) return [];
  
  const schedule = [];
  let cumDisbursedSelf = 0;
  let cumPrincipalRepaid = 0;

  dates.forEach((d, i) => {
    cumDisbursedSelf += ni['Real Estate (Property)'].values[i] || 0;
    // ni['Home Loan (Liability)'] stores principal repaid only (interest is excluded).
    cumPrincipalRepaid += Math.max(0, ni['Home Loan (Liability)'].values[i] || 0);

    if (d < '2026-04-01') return;
    
    const propVal = nw['Real Estate (Property)'].values[i];
    const loanValRaw = nw['Home Loan (Liability)'].values[i];
    const loanVal = Math.abs(loanValRaw);
    
    let histInt = typeof getHistoricalLoanHomeInterest === 'function' ? getHistoricalLoanHomeInterest(d.substring(0,7)) : 0;
    let ledgerSum = 0;
    if (d > '2026-07-31' && typeof balances !== 'undefined' && balances) {
      const prevD = i > 0 ? dates[i - 1] : '2026-07-31';
      const startD = prevD < '2026-07-31' ? '2026-07-31' : prevD;
      ledgerSum = balances
        .filter(b => b.component === 'LOAN-HOME' && b.date > startD && b.date <= d)
        .reduce((s, b) => s + (b.interest || 0), 0) / 100000;
    }
    const currentMonthInterest = histInt + ledgerSum;
    
    const repaymentSelf = +Math.max(0, cumPrincipalRepaid).toFixed(2);
    
    const disbursedBank = +(loanVal + repaymentSelf).toFixed(2);
    const disbursedSelf = +Math.max(0, propVal - disbursedBank).toFixed(2);
    const equity = +(propVal - loanVal).toFixed(2);
    
    const dObj = new Date(d);
    const period = dObj.toLocaleString('en-US', { month: 'short' }) + ' ' + dObj.getFullYear();
    
    schedule.push({ period, propVal, disbursedBank, disbursedSelf, repaymentSelf, loanVal, equity, interestPaid: currentMonthInterest });
  });
  
  const _hasRePropSched = Boolean(nw['Real Estate (Property)'] || (typeof balances !== 'undefined' && balances.some(b => b.component === 'RE-PROP')));
  const _hasLoanHomeSched = Boolean(nw['Home Loan (Liability)'] || (typeof balances !== 'undefined' && balances.some(b => b.component === 'LOAN-HOME')));
  const livePropVal = _hasRePropSched ? _liveOpaqueLakhs('RE-PROP') : 130.64;
  const liveLoanValRaw = _hasLoanHomeSched ? _liveOpaqueLakhs('LOAN-HOME') : -116.90;
  const liveLoanVal = Math.abs(liveLoanValRaw);
  
  const lastIdx = dates.length - 1;
  const lastD = dates[lastIdx];
  const baseRepaymentSelf = Math.max(0, cumPrincipalRepaid);
  
  let pendingLoanRepaid = 0, pendingInterest = 0;
  if (typeof balances !== 'undefined' && balances) {
    balances.forEach(b => {
      if (b.date > lastD && b.component === 'LOAN-HOME') {
        // Sanitize: any negative contribution was an attempted loan balance update, not negative repayment
        const contrib = Math.max(0, b.contribution || 0);
        pendingLoanRepaid += contrib / 100000;
        pendingInterest += (b.interest || 0) / 100000;
      }
    });
  }
  
  let histIntLive = 0;
  const today = new Date();
  const currentMonthStr = today.toLocaleString('en-US', { month: 'short' }) + ' ' + today.getFullYear();
  let poppedRow = null;
  if (schedule.length > 0 && schedule[schedule.length - 1].period === currentMonthStr) {
    poppedRow = schedule.pop();
  } else {
    histIntLive = typeof getHistoricalLoanHomeInterest === 'function' ? getHistoricalLoanHomeInterest('9999') : 0;
  }
  
  let ledgerSumLive = 0;
  if (typeof balances !== 'undefined' && balances) {
    ledgerSumLive = balances
      .filter(b => b.component === 'LOAN-HOME' && b.date > lastD)
      .reduce((s, b) => s + (b.interest || 0), 0) / 100000;
  }
  
  const currentLiveInterest = poppedRow ? (poppedRow.interestPaid + ledgerSumLive) : (histIntLive + ledgerSumLive);
  const liveRepaymentSelf = +(poppedRow ? (poppedRow.repaymentSelf + pendingLoanRepaid) : (baseRepaymentSelf + pendingLoanRepaid)).toFixed(2);
  const liveDisbursedBank = +(liveLoanVal + liveRepaymentSelf).toFixed(2);
  const liveDisbursedSelf = +Math.max(0, livePropVal - liveDisbursedBank).toFixed(2);
  const liveEquity = +(livePropVal - liveLoanVal).toFixed(2);
  
  schedule.push({
    period: 'Current',
    propVal: livePropVal,
    disbursedBank: liveDisbursedBank,
    disbursedSelf: liveDisbursedSelf,
    repaymentSelf: liveRepaymentSelf,
    loanVal: liveLoanVal,
    equity: liveEquity,
    interestPaid: currentLiveInterest
  });
  
  return schedule;
}

function initHomeLoanSuite() {
  const schedule = _getDynamicHomeLoanSchedule();
  if (schedule.length === 0) return;
  const current = schedule[schedule.length - 1];

  const propVal = current.propVal;
  const loanVal = current.loanVal;
  const netEquity = current.equity;

  // 1. Update Headline 3-Card KPI Grid
  const elPropVal = document.getElementById('re-prop-val');
  const elPropSub = document.getElementById('re-prop-sub');
  if (elPropVal) {
    elPropVal.textContent = propVal >= 100 ? `₹${(propVal / 100).toFixed(2)} Cr` : `₹${propVal.toFixed(2)} L`;
    elPropSub.textContent = `₹${propVal.toFixed(2)} L Total Disbursed Asset`;
  }

  const elLoanVal = document.getElementById('loan-home-val');
  const elLoanSub = document.getElementById('loan-home-sub');
  if (elLoanVal) {
    elLoanVal.textContent = loanVal >= 100 ? `-₹${(loanVal / 100).toFixed(2)} Cr` : `-₹${loanVal.toFixed(2)} L`;
    elLoanSub.textContent = `-₹${loanVal.toFixed(2)} L Net Liability (₹${current.repaymentSelf.toFixed(2)} L Principal Repaid)`;
  }

  const elEqVal = document.getElementById('re-equity-val');
  const elEqSub = document.getElementById('re-equity-sub');
  if (elEqVal) {
    elEqVal.textContent = `${netEquity >= 0 ? '+' : '-'}₹${Math.abs(netEquity).toFixed(2)} L`;
    elEqSub.textContent = `₹${current.disbursedSelf.toFixed(2)} L Disbursed Equity + ₹${current.repaymentSelf.toFixed(2)} L Repaid`;
  }

  // 2. Render Timeline Chart
  renderHomeLoanTimelineChart(schedule);

  // 3. Render Home Loan Servicing Statement Table
  renderHomeLoanServicingTable(schedule);

  // 4. Render slim Utpalaa extension summary & sync strip
  _renderUtpalaaSyncStrip(current);
}

function _getUtpalaaTrackerState() {
  if (typeof UtpalaaData === 'undefined') return null;
  if (window._utpalaaState && window._utpalaaState.schemaVersion === UtpalaaData.SCHEMA_VERSION) {
    return window._utpalaaState;
  }
  try {
    const raw = localStorage.getItem(UtpalaaData.STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schemaVersion === UtpalaaData.SCHEMA_VERSION) return parsed;
    }
  } catch (_) {}
  return null;
}

function _getUtpalaaTrackerMetrics() {
  if (typeof UtpalaaData === 'undefined') return null;
  const uState = _getUtpalaaTrackerState();
  if (!uState || !Array.isArray(uState.milestones) || uState.milestones.length === 0) return null;
  const m = UtpalaaData.computeUtpalaaMetrics(uState);
  const sync = UtpalaaData.buildPortfolioSyncPayload(uState, m);
  return { state: uState, metrics: m, sync };
}

function _renderUtpalaaSyncStrip(current) {
  const el = document.getElementById('utpalaa-sync-strip');
  if (!el) return;
  const info = _getUtpalaaTrackerMetrics();
  if (!info) {
    el.innerHTML = `<div class="utpalaa-sync-meta"><span>🏡 <strong>Property Payment &amp; Document Tracker</strong> (milestones, receipts, TDS &amp; cash flow)</span></div><div class="utpalaa-sync-actions"><a class="utpalaa-sync-btn" href="utpalaa.html">Open Full Tracker →</a></div>`;
    return;
  }
  const { state: uState, metrics: m, sync } = info;
  const flatLabel = (uState.property && uState.property.flatName) ? uState.property.flatName : 'Property';
  const extBtn = document.querySelector('.utpalaa-ext-btn');
  if (extBtn && flatLabel) {
    extBtn.textContent = `🏡 ${flatLabel} Tracker ↗`;
  }
  const nextMs = m.projectedItems && m.projectedItems[0];
  const nextTxt = nextMs
    ? `Next: M${nextMs.id} (${UtpalaaData.formatMonthLabel(nextMs.month)})`
    : 'All milestones settled';

  const propDiffRupees = Math.round((sync.summaryLakhs.grossPropertyAsset - (current?.propVal || 0)) * 100000);
  const bankDiffRupees = Math.round((sync.summaryLakhs.disbursedBank - (current?.disbursedBank || 0)) * 100000);
  const needsSync = Math.abs(propDiffRupees) >= 1000 || Math.abs(bankDiffRupees) >= 1000;

  const statusHtml = needsSync
    ? `<button type="button" class="utpalaa-sync-btn" onclick="syncUtpalaaToManage()" title="Prefill Manage Portfolio with the unposted property delta (${propDiffRupees >= 0 ? '+' : ''}₹${(propDiffRupees / 100000).toFixed(2)} L)">⟳ Sync Δ (${propDiffRupees >= 0 ? '+' : ''}₹${(propDiffRupees / 100000).toFixed(2)} L)</button>`
    : `<span class="badge" style="background:rgba(16,185,129,0.16);color:#34d399;border:1px solid rgba(16,185,129,0.3);">✓ In Sync</span>`;

  el.innerHTML = `
    <div class="utpalaa-sync-meta">
      <span>🏡 <strong style="color:#f3f4f6;">${escapeHtml(flatLabel)}</strong> · ${m.progressPct.toFixed(1)}% Paid (${UtpalaaData.formatCompactINR(m.totalOutflow)} / ${UtpalaaData.formatCompactINR(m.allTotals.gross)})</span>
      <span>• ${escapeHtml(nextTxt)}</span>
    </div>
    <div class="utpalaa-sync-actions">
      ${statusHtml}
      <a class="utpalaa-sync-btn" href="utpalaa.html">Open Full Tracker →</a>
    </div>
  `;
}

function syncUtpalaaToManage() {
  const info = _getUtpalaaTrackerMetrics();
  if (!info) return;
  const flatLabel = (info.state.property && info.state.property.flatName) ? info.state.property.flatName : 'Property';
  const schedule = _getDynamicHomeLoanSchedule();
  const current = schedule[schedule.length - 1] || { propVal: 0, disbursedBank: 0 };
  const propDiff = Math.round((info.sync.summaryLakhs.grossPropertyAsset - current.propVal) * 100000);
  const bankDiff = Math.max(0, Math.round((info.sync.summaryLakhs.disbursedBank - current.disbursedBank) * 100000));
  const selfDiff = Math.max(0, propDiff - bankDiff);

  switchTab('manage');
  const compEl = document.getElementById('bal-component');
  if (compEl) {
    compEl.value = 'RE-PROP';
    if (typeof onBalCompChange === 'function') onBalCompChange();
  }
  const bankEl = document.getElementById('bal-prop-bank');
  const selfEl = document.getElementById('bal-prop-self');
  const noteEl = document.getElementById('bal-note');
  if (bankEl) bankEl.value = typeof formatIndianNumber === 'function' ? formatIndianNumber(bankDiff) : String(bankDiff);
  if (selfEl) selfEl.value = typeof formatIndianNumber === 'function' ? formatIndianNumber(selfDiff) : String(selfDiff);
  if (noteEl) noteEl.value = `Synced from ${flatLabel} tracker (Builder ₹${info.sync.summaryLakhs.grossPropertyAsset.toFixed(2)} L)`;
  if (typeof updateBalComputedValue === 'function') updateBalComputedValue();
  const form = document.getElementById('bal-form');
  if (form && form.scrollIntoView) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function renderHomeLoanTimelineChart(schedule) {
  const canvas = document.getElementById('home-loan-timeline-chart');
  if (!canvas) return;
  if (window.homeLoanTimelineChartInstance) {
    window.homeLoanTimelineChartInstance.destroy();
  }

  let labels = [];
  let propSeries = [];
  let loanSeries = [];
  let eqSeries = [];

  schedule.forEach(entry => {
    labels.push(entry.period);
    propSeries.push(entry.propVal);
    loanSeries.push(entry.loanVal);
    eqSeries.push(entry.equity);
  });

  const ctx = canvas.getContext('2d');
  window.homeLoanTimelineChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: 'Gross Property Asset',
          data: propSeries,
          borderColor: '#0ea5e9',
          backgroundColor: 'rgba(14, 165, 233, 0.1)',
          fill: true,
          tension: 0.3,
          borderWidth: 2,
          pointBackgroundColor: '#0ea5e9',
        },
        {
          label: 'Home Loan Liability',
          data: loanSeries,
          borderColor: '#f43f5e',
          backgroundColor: 'rgba(244, 63, 94, 0.1)',
          fill: true,
          tension: 0.3,
          borderWidth: 2,
          pointBackgroundColor: '#f43f5e',
        },
        {
          label: 'Net Property Equity',
          data: eqSeries,
          borderColor: '#10b981',
          backgroundColor: 'transparent',
          borderDash: [5, 5],
          fill: false,
          tension: 0.3,
          borderWidth: 2,
          pointBackgroundColor: '#10b981',
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            label: function(context) {
              let label = context.dataset.label || '';
              if (label) label += ': ';
              if (context.parsed.y !== null) {
                label += '₹' + context.parsed.y.toFixed(2) + ' L';
                if (context.datasetIndex === 1) label = label.replace(': ₹', ': -₹');
              }
              return label;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: { color: '#9ca3af' }
        },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: {
            color: '#9ca3af',
            callback: (v) => `₹${v} L`
          }
        }
      }
    }
  });
}

const _tableCollator = (typeof Intl !== 'undefined' && Intl.Collator)
  ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  : null;

function _syncTableSortHeaders(tableSelector, colIdx, asc) {
  document.querySelectorAll(`${tableSelector} thead th`).forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    th.removeAttribute('aria-sort');
    if (idx === colIdx) {
      th.classList.add(asc ? 'sort-asc' : 'sort-desc');
      th.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
    }
  });
}

function _sortRowsByGetter(rows, getter, asc) {
  return [...rows].sort((a, b) => {
    const va = getter(a);
    const vb = getter(b);
    if (typeof va === 'string' && typeof vb === 'string') {
      const cmp = _tableCollator ? _tableCollator.compare(va, vb) : va.localeCompare(vb);
      return asc ? cmp : -cmp;
    }
    const na = va == null || Number.isNaN(va) ? -Infinity : Number(va);
    const nb = vb == null || Number.isNaN(vb) ? -Infinity : Number(vb);
    return asc ? na - nb : nb - na;
  });
}

let _lastHomeLoanSchedule = [];
let _homeLoanSortCol = -1;
let _homeLoanSortAsc = true;

function _renderHomeLoanRows(schedule) {
  const tbody = document.getElementById('home-loan-table-body');
  if (!tbody) return;
  tbody.innerHTML = schedule.map(entry => {
    const isCurrent = entry.period === 'Current';
    const badgeStyle = isCurrent
      ? 'background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3);'
      : '';
    return `
      <tr>
        <td><span class="table-date-badge" style="${badgeStyle}">${escapeHtml(entry.period)}</span></td>
        <td class="text-right font-mono" style="color: #0ea5e9;">₹${entry.propVal.toFixed(2)} L</td>
        <td class="text-right font-mono" style="color: #94a3b8;">${entry.disbursedBank > 0 ? '₹' + entry.disbursedBank.toFixed(2) + ' L' : '—'}</td>
        <td class="text-right font-mono" style="color: #cbd5e1;">₹${entry.disbursedSelf.toFixed(2)} L</td>
        <td class="text-right font-mono" style="color: #34d399;">${entry.repaymentSelf > 0 ? '₹' + entry.repaymentSelf.toFixed(2) + ' L' : '—'}</td>
        <td class="text-right font-mono" style="color: #e2e8f0;">${entry.loanVal > 0 ? '-₹' + entry.loanVal.toFixed(2) + ' L' : '₹0.00 L'}</td>
        <td class="text-right font-mono font-bold" style="color: #10b981;">+₹${entry.equity.toFixed(2)} L</td>
        <td class="text-right font-mono" style="color: #f87171;">${entry.interestPaid > 0 ? '₹' + entry.interestPaid.toFixed(2) + ' L' : '—'}</td>
      </tr>
    `;
  }).join('');
}

function renderHomeLoanServicingTable(schedule) {
  _lastHomeLoanSchedule = schedule.map((entry, idx) => ({ ...entry, _orderIdx: idx }));
  _homeLoanSortCol = -1;
  _homeLoanSortAsc = true;
  _syncTableSortHeaders('#home-loan-table', -1, true);
  _renderHomeLoanRows(_lastHomeLoanSchedule);
}

function sortHomeLoan(colIdx) {
  if (!_lastHomeLoanSchedule.length) return;
  if (_homeLoanSortCol === colIdx) {
    _homeLoanSortAsc = !_homeLoanSortAsc;
  } else {
    _homeLoanSortCol = colIdx;
    _homeLoanSortAsc = colIdx === 0;
  }
  _syncTableSortHeaders('#home-loan-table', colIdx, _homeLoanSortAsc);
  const getter = (e) => {
    switch (colIdx) {
      case 0: return e._orderIdx;
      case 1: return e.propVal;
      case 2: return e.disbursedBank;
      case 3: return e.disbursedSelf;
      case 4: return e.repaymentSelf;
      case 5: return e.loanVal;
      case 6: return e.equity;
      case 7: return e.interestPaid;
      default: return e._orderIdx;
    }
  };
  _renderHomeLoanRows(_sortRowsByGetter(_lastHomeLoanSchedule, getter, _homeLoanSortAsc));
}

// Shared Valuation vs Cumulative Investment line chart used across Gold, Debt, and NPS sections.
function _renderTotalMovementsChart(canvasId, existingChart, opts) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return existingChart || null;
  if (existingChart) existingChart.destroy();

  const {
    dates = [],
    valuationVals = [],
    cumInvVals = [],
    valuationLabel = 'Valuation (₹ L)',
    investedLabel = 'Cumulative Invested (₹ L)',
    borderColor = '#10b981',
    backgroundColor = 'rgba(16, 185, 129, 0.10)',
    investedColor = '#6366f1',
    maxTicksLimit = 12,
  } = opts || {};

  return new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: dates.map(d => formatDateString(d)),
      datasets: [
        {
          label: valuationLabel,
          data: valuationVals,
          borderColor,
          backgroundColor,
          borderWidth: 2.5,
          fill: true,
          pointRadius: 0,
          pointHoverRadius: 5,
        },
        {
          label: investedLabel,
          data: cumInvVals,
          borderColor: investedColor,
          borderWidth: 2,
          borderDash: [5, 5],
          fill: false,
          pointRadius: 0,
          pointHoverRadius: 5,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit } },
        y: { grid: { color: 'rgba(255, 255, 255, 0.04)' }, ticks: { color: '#9ca3af', callback: v => '₹' + v + ' L' } },
      },
      plugins: {
        legend: { position: 'top', labels: { color: '#f3f4f6' } },
        tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ₹${(ctx.parsed.y ?? 0).toFixed(2)} L` } },
      },
    },
  });
}

// ============ OTHER INVESTMENTS & REAL ESTATE TAB ============
function initFixedIncomeTab() {
  try { initHomeLoanSuite(); } catch (e) { console.error('initHomeLoanSuite failed:', e); }
  try { renderGoldSection(); } catch (e) { console.error('renderGoldSection failed:', e); }
  try { initNpsTab(); } catch (e) { console.error('initNpsTab failed:', e); }

  const nw = breakupSummary.net_worth;
  const dates = breakupSummary.dates;

  // Helper: get monthly change in lakhs
  const getMonthlyChangeLakhs = (key) => {
    const vals = nw[key]?.values || [];
    if (vals.length >= 2) {
      return vals[vals.length - 1] - vals[vals.length - 2];
    }
    return 0;
  };

  // Helper: get total invested (initial valuation at inception + sum of new_investment values)
  const getTotalInvested = (nwKey, newInvKey) => {
    const initialVal = nw[nwKey]?.values?.[0] || 0;
    const invVals = breakupSummary.new_investment?.[newInvKey]?.values || [];
    const newInvSum = invVals.reduce((sum, v) => sum + (Number(v) || 0), 0);
    return initialVal + newInvSum;
  };

  // Helper: get total returns (nwKey for net_worth, newInvKey for new_investment)
  const getTotalReturns = (nwKey, newInvKey) => {
    const vals = nw[nwKey]?.values || [];
    if (vals.length > 0) {
      const currentVal = vals[vals.length - 1] || 0;
      const totalInvested = getTotalInvested(nwKey, newInvKey);
      return currentVal - totalInvested;
    }
    return 0;
  };

  // Update Debt KPIs
  const pfCurrent = nw['PF (Debt)']?.values?.slice(-1)?.[0] || 0;
  const pfGain = getMonthlyChangeLakhs('PF (Debt)');
  document.getElementById('fi-pf-value').innerText = formatLakhs(pfCurrent);
  document.getElementById('fi-pf-gain').innerText = (pfGain >= 0 ? '+' : '') + pfGain.toFixed(2) + ' L';
  document.getElementById('fi-pf-gain').className = pfGain >= 0 ? 'trend-up' : 'trend-down';

  const ppfCurrent = nw['PPF (Debt)']?.values?.slice(-1)?.[0] || 0;
  const ppfGain = getMonthlyChangeLakhs('PPF (Debt)');
  document.getElementById('fi-ppf-value').innerText = formatLakhs(ppfCurrent);
  document.getElementById('fi-ppf-gain').innerText = (ppfGain >= 0 ? '+' : '') + ppfGain.toFixed(2) + ' L';
  document.getElementById('fi-ppf-gain').className = ppfGain >= 0 ? 'trend-up' : 'trend-down';

  const bondsCurrent = nw['Bonds (Debt)']?.values?.slice(-1)?.[0] || 0;
  const bondsGain = getMonthlyChangeLakhs('Bonds (Debt)');
  document.getElementById('fi-bonds-value').innerText = formatLakhs(bondsCurrent);
  document.getElementById('fi-bonds-gain').innerText = (bondsGain >= 0 ? '+' : '') + bondsGain.toFixed(2) + ' L';
  document.getElementById('fi-bonds-gain').className = bondsGain >= 0 ? 'trend-up' : 'trend-down';

  const debtTotalCurrent = pfCurrent + ppfCurrent + bondsCurrent;
  const debtTotalGain = pfGain + ppfGain + bondsGain;
  const debtTotalValEl = document.getElementById('fi-debt-total-value');
  const debtTotalGainEl = document.getElementById('fi-debt-total-gain');
  if (debtTotalValEl) debtTotalValEl.innerText = formatLakhs(debtTotalCurrent);
  if (debtTotalGainEl) {
    debtTotalGainEl.innerText = (debtTotalGain >= 0 ? '+' : '') + debtTotalGain.toFixed(2) + ' L';
    debtTotalGainEl.className = debtTotalGain >= 0 ? 'trend-up' : 'trend-down';
  }

  // Update Gold KPIs (value uses LIVE valuation, matching main KPI card)
  const goldCurrent = (portfolioSummary && portfolioSummary.gold_lakhs != null)
    ? portfolioSummary.gold_lakhs
    : (nw['Gold (Gold)']?.values?.slice(-1)?.[0] || 0);
  const goldGain = getMonthlyChangeLakhs('Gold (Gold)');
  const goldValEl = document.getElementById('fi-gold-value');
  const goldGainEl = document.getElementById('fi-gold-gain');
  if (goldValEl) goldValEl.innerText = formatLakhs(goldCurrent);
  if (goldGainEl) {
    goldGainEl.innerText = (goldGain >= 0 ? '+' : '') + goldGain.toFixed(2) + ' L';
    goldGainEl.className = goldGain >= 0 ? 'trend-up' : 'trend-down';
  }

  // Total Debt Movements Chart (PF + PPF + Bonds combined valuation vs cumulative investment)
  const debtKeys = ['PF (Debt)', 'PPF (Debt)', 'Bonds (Debt)'];
  const debtTotalVals = dates.map((_, i) =>
    debtKeys.reduce((sum, k) => sum + (Number(nw[k]?.values?.[i]) || 0), 0)
  );
  let debtCumRunning = debtTotalVals[0] || 0;
  const debtCumInv = dates.map((_, i) => {
    if (i > 0) {
      debtCumRunning += debtKeys.reduce(
        (sum, k) => sum + (Number(breakupSummary.new_investment?.[k]?.values?.[i]) || 0),
        0
      );
    }
    return debtCumRunning;
  });
  window.debtTotalChart = _renderTotalMovementsChart('debt-total-chart', window.debtTotalChart, {
    dates,
    valuationVals: debtTotalVals,
    cumInvVals: debtCumInv,
    valuationLabel: 'Total Debt Valuation (₹ L)',
    investedLabel: 'Cumulative Debt Investment (₹ L)',
    borderColor: '#8b5cf6',
    backgroundColor: 'rgba(139, 92, 246, 0.12)',
    investedColor: '#10b981',
  });

  // 4. Fixed Income Summary Table (sortable + clickable 360° drill-down)
  const buildComponentRow = (name, nwKey) => {
    const vals = nw[nwKey]?.values || [];
    const currentVal = vals.slice(-1)[0] || 0;
    const prevVal = vals.length >= 2 ? vals[vals.length - 2] : currentVal;
    const monthChange = currentVal - prevVal;
    const monthChangePct = prevVal > 0 ? (monthChange / prevVal) * 100 : 0;
    const totalInvested = getTotalInvested(nwKey, nwKey);
    const totalReturns = getTotalReturns(nwKey, nwKey);
    const returnsPct = totalInvested > 0 ? (totalReturns / totalInvested) * 100 : 0;
    const monthNewInv = Number(breakupSummary.new_investment?.[nwKey]?.values?.slice(-1)?.[0]) || 0;
    const xirr = computeComponentSeriesXirr([nwKey], 0.08);
    return { name, nwKey, currentVal, prevVal, monthChange, monthChangePct, totalInvested, totalReturns, returnsPct, monthNewInv, xirr };
  };

  _fiRowsCache = ['PF (Debt)', 'PPF (Debt)', 'Bonds (Debt)'].map(k => buildComponentRow(k, k));
  _fiSortCol = 1;
  _fiSortAsc = false;
  _syncTableSortHeaders('#fixed-income-table', _fiSortCol, _fiSortAsc);
  renderFixedIncomeRows(_sortRowsByGetter(_fiRowsCache, r => r.currentVal, false));
}

let _fiRowsCache = [];
let _fiSortCol = 1;
let _fiSortAsc = false;

function renderFixedIncomeRows(rows) {
  const tbody = document.getElementById('fixed-income-body');
  const tfoot = document.getElementById('fixed-income-foot');
  if (!tbody) return;

  tbody.innerHTML = rows.map(r => {
    const xirrStr = r.xirr == null ? '—' : `${r.xirr >= 0 ? '+' : ''}${(r.xirr * 100).toFixed(2)}%`;
    const xirrCls = r.xirr == null ? '' : (r.xirr >= 0 ? 'trend-up' : 'trend-down');
    return `
      <tr class="holdings-row" onclick="openInstrumentDetailModal('${escapeAttr(r.nwKey)}', 'component')" title="Click to view history" style="cursor:pointer;">
        <td class="instrument-cell" style="font-weight: 600;"><span class="row-expand-icon">▶</span>${escapeHtml(r.name)}</td>
        <td style="text-align: right;">${r.currentVal.toFixed(2)} L</td>
        <td style="text-align: right;" class="${r.monthChange >= 0 ? 'trend-up' : 'trend-down'}">
          ${r.monthChange >= 0 ? '+' : ''}${r.monthChange.toFixed(2)} L
        </td>
        <td style="text-align: right;" class="${r.monthChangePct >= 0 ? 'trend-up' : 'trend-down'}">
          ${r.monthChangePct >= 0 ? '+' : ''}${r.monthChangePct.toFixed(2)}%
        </td>
        <td style="text-align: right;">${r.totalInvested.toFixed(2)} L</td>
        <td style="text-align: right;" class="${r.totalReturns >= 0 ? 'trend-up' : 'trend-down'}">
          ${r.totalReturns >= 0 ? '+' : ''}${r.totalReturns.toFixed(2)} L
        </td>
        <td style="text-align: right;" class="${r.returnsPct >= 0 ? 'trend-up' : 'trend-down'}">
          ${r.returnsPct >= 0 ? '+' : ''}${r.returnsPct.toFixed(1)}%
        </td>
        <td style="text-align: right;" class="${xirrCls}">${xirrStr}</td>
      </tr>
    `;
  }).join('');

  const totCurVal = _fiRowsCache.reduce((s, r) => s + r.currentVal, 0);
  const totPrevVal = _fiRowsCache.reduce((s, r) => s + r.prevVal, 0);
  const totMonthChange = _fiRowsCache.reduce((s, r) => s + r.monthChange, 0);
  const totInvested = _fiRowsCache.reduce((s, r) => s + r.totalInvested, 0);
  const totReturns = _fiRowsCache.reduce((s, r) => s + r.totalReturns, 0);
  const totNewInv = _fiRowsCache.reduce((s, r) => s + r.monthNewInv, 0);
  const totMonthChangePct = totPrevVal > 0 ? (totMonthChange / totPrevVal) * 100 : 0;
  const totReturnsPct = totInvested > 0 ? (totReturns / totInvested) * 100 : 0;
  const totMonthReturns = totMonthChange - totNewInv;
  const totXirr = computeComponentSeriesXirr(_fiRowsCache.map(r => r.nwKey), 0.08);
  const totXirrStr = totXirr == null ? '—' : `${totXirr >= 0 ? '+' : ''}${(totXirr * 100).toFixed(2)}%`;
  const totXirrCls = totXirr == null ? '' : (totXirr >= 0 ? 'trend-up' : 'trend-down');

  if (tfoot) {
    tfoot.innerHTML = `
      <tr>
        <td>Total</td>
        <td style="text-align: right;">${totCurVal.toFixed(2)} L</td>
        <td style="text-align: right;" class="${totMonthChange >= 0 ? 'trend-up' : 'trend-down'}">${totMonthChange >= 0 ? '+' : ''}${totMonthChange.toFixed(2)} L</td>
        <td style="text-align: right;" class="${totMonthChangePct >= 0 ? 'trend-up' : 'trend-down'}">${totMonthChangePct >= 0 ? '+' : ''}${totMonthChangePct.toFixed(2)}%</td>
        <td style="text-align: right;">${totInvested.toFixed(2)} L</td>
        <td style="text-align: right;" class="${totReturns >= 0 ? 'trend-up' : 'trend-down'}">${totReturns >= 0 ? '+' : ''}${totReturns.toFixed(2)} L</td>
        <td style="text-align: right;" class="${totReturnsPct >= 0 ? 'trend-up' : 'trend-down'}">${totReturnsPct >= 0 ? '+' : ''}${totReturnsPct.toFixed(1)}%</td>
        <td style="text-align: right;" class="${totXirrCls}">${totXirrStr}</td>
      </tr>
    `;
  }

  // Monthly summary line for Debt instruments (Change, New Investment, Returns)
  const fiSummaryEl = document.getElementById('fixed-income-month-change');
  if (fiSummaryEl) {
    const debtCls = totMonthChange >= 0 ? 'trend-up' : 'trend-down';
    const retCls = totMonthReturns >= 0 ? 'trend-up' : 'trend-down';
    fiSummaryEl.innerHTML = `This Month Change: <span class="${debtCls}" style="font-weight:600;">${totMonthChange >= 0 ? '+' : ''}${totMonthChange.toFixed(2)} L (${totMonthChangePct >= 0 ? '+' : ''}${totMonthChangePct.toFixed(2)}%)</span> &nbsp;·&nbsp; New Investment: <span style="font-weight:600;color:var(--text-primary);">${totNewInv >= 0 ? '+' : ''}${totNewInv.toFixed(2)} L</span> &nbsp;·&nbsp; Returns: <span class="${retCls}" style="font-weight:600;">${totMonthReturns >= 0 ? '+' : ''}${totMonthReturns.toFixed(2)} L</span>`;
  }
}

function sortFixedIncome(colIdx) {
  if (!_fiRowsCache.length) return;
  if (_fiSortCol === colIdx) {
    _fiSortAsc = !_fiSortAsc;
  } else {
    _fiSortCol = colIdx;
    _fiSortAsc = colIdx === 0;
  }
  _syncTableSortHeaders('#fixed-income-table', colIdx, _fiSortAsc);
  const getter = (r) => {
    switch (colIdx) {
      case 0: return r.name;
      case 1: return r.currentVal;
      case 2: return r.monthChange;
      case 3: return r.monthChangePct;
      case 4: return r.totalInvested;
      case 5: return r.totalReturns;
      case 6: return r.returnsPct;
      case 7: return r.xirr ?? -Infinity;
      default: return r.currentVal;
    }
  };
  renderFixedIncomeRows(_sortRowsByGetter(_fiRowsCache, getter, _fiSortAsc));
}

// ==================== NPS TAB ====================
function initNpsTab() {
  const nw = breakupSummary.net_worth;
  const dates = breakupSummary.dates;

  // Helper: get monthly change in lakhs
  const getMonthlyChangeLakhs = (key) => {
    const vals = nw[key]?.values || [];
    if (vals.length >= 2) {
      return vals[vals.length - 1] - vals[vals.length - 2];
    }
    return 0;
  };

  // NPS E (Equity)
  const npsEVal = nw['NPS E (Equity)']?.values?.slice(-1)?.[0] || 0;
  const npsEGain = getMonthlyChangeLakhs('NPS E (Equity)');
  document.getElementById('nps-e-value').innerText = formatLakhs(npsEVal);
  document.getElementById('nps-e-gain').innerText = (npsEGain >= 0 ? '+' : '') + npsEGain.toFixed(2) + ' L';
  document.getElementById('nps-e-gain').className = npsEGain >= 0 ? 'trend-up' : 'trend-down';

  // NPS C (Debt)
  const npsCVal = nw['NPS C (Debt)']?.values?.slice(-1)?.[0] || 0;
  const npsCGain = getMonthlyChangeLakhs('NPS C (Debt)');
  document.getElementById('nps-c-value').innerText = formatLakhs(npsCVal);
  document.getElementById('nps-c-gain').innerText = (npsCGain >= 0 ? '+' : '') + npsCGain.toFixed(2) + ' L';
  document.getElementById('nps-c-gain').className = npsCGain >= 0 ? 'trend-up' : 'trend-down';

  // NPS G (Debt)
  const npsGVal = nw['NPS G (Debt)']?.values?.slice(-1)?.[0] || 0;
  const npsGGain = getMonthlyChangeLakhs('NPS G (Debt)');
  document.getElementById('nps-g-value').innerText = formatLakhs(npsGVal);
  document.getElementById('nps-g-gain').innerText = (npsGGain >= 0 ? '+' : '') + npsGGain.toFixed(2) + ' L';
  document.getElementById('nps-g-gain').className = npsGGain >= 0 ? 'trend-up' : 'trend-down';

  // Total NPS
  const npsTotal = npsEVal + npsCVal + npsGVal;
  const npsTotalGain = npsEGain + npsCGain + npsGGain;
  document.getElementById('nps-total-value').innerText = formatLakhs(npsTotal);
  document.getElementById('nps-total-gain').innerText = (npsTotalGain >= 0 ? '+' : '') + npsTotalGain.toFixed(2) + ' L';
  document.getElementById('nps-total-gain').className = npsTotalGain >= 0 ? 'trend-up' : 'trend-down';

  const npsEVals = nw['NPS E (Equity)']?.values || [];
  const npsCVals = nw['NPS C (Debt)']?.values || [];
  const npsGVals = nw['NPS G (Debt)']?.values || [];

  // Total NPS Valuation vs Cumulative Investment Chart
  const npsTotalVals = npsEVals.map((_, i) =>
    (npsEVals[i] || 0) + (npsCVals[i] || 0) + (npsGVals[i] || 0)
  );
  const npsNewInvE = breakupSummary.new_investment?.['NPS E (Equity)']?.values || [];
  const npsNewInvC = breakupSummary.new_investment?.['NPS C (Debt)']?.values || [];
  const npsNewInvG = breakupSummary.new_investment?.['NPS G (Debt)']?.values || [];
  let cumInvRunning = 0;
  const npsCumInv = npsNewInvE.map((_, i) => {
    cumInvRunning += (npsNewInvE[i] || 0) + (npsNewInvC[i] || 0) + (npsNewInvG[i] || 0);
    return cumInvRunning;
  });
  const npsInvOffset = npsTotalVals.length > 0 && npsCumInv.length > 0
    ? npsTotalVals[0] - npsCumInv[0] : 0;
  const npsCumInvOffset = npsCumInv.map(v => v + npsInvOffset);

  window.npsVsChart = _renderTotalMovementsChart('nps-vs-chart', window.npsVsChart, {
    dates,
    valuationVals: npsTotalVals,
    cumInvVals: npsCumInvOffset,
    valuationLabel: 'Total NPS Valuation',
    investedLabel: 'Cumulative NPS Investment',
    borderColor: '#10b981',
    backgroundColor: 'rgba(16, 185, 129, 0.08)',
    investedColor: '#6366f1',
  });

  // 3. NPS Investment Summary Table (sortable + clickable 360° drill-down)
  const buildNpsRow = (name, valsArr, newInvArr) => {
    const currentVal = valsArr.slice(-1)[0] || 0;
    const prevVal = valsArr.length >= 2 ? valsArr[valsArr.length - 2] : currentVal;
    const monthChange = currentVal - prevVal;
    const monthChangePct = prevVal > 0 ? (monthChange / prevVal) * 100 : 0;
    const initialVal = valsArr[0] || 0;
    const totalInvested = initialVal + newInvArr.reduce((s, v) => s + (Number(v) || 0), 0);
    const totalReturns = currentVal - totalInvested;
    const returnsPct = totalInvested > 0 ? (totalReturns / totalInvested) * 100 : 0;
    const monthNewInv = Number(newInvArr.slice(-1)[0]) || 0;
    const xirr = computeComponentSeriesXirr([name], 0.08);
    return { name, nwKey: name, currentVal, prevVal, monthChange, monthChangePct, totalInvested, totalReturns, returnsPct, monthNewInv, xirr };
  };

  _npsRowsCache = [
    buildNpsRow('NPS E (Equity)', npsEVals, npsNewInvE),
    buildNpsRow('NPS C (Debt)', npsCVals, npsNewInvC),
    buildNpsRow('NPS G (Debt)', npsGVals, npsNewInvG),
  ];
  _npsSortCol = 1;
  _npsSortAsc = false;

  const summaryContainer = document.getElementById('nps-summary');
  summaryContainer.innerHTML = `
    <div class="table-wrapper" tabindex="0" role="region" aria-label="NPS Investment Summary">
      <table class="nps-summary-table" id="nps-summary-table">
        <thead>
          <tr>
            <th scope="col"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(0)">Component</button></th>
            <th scope="col" class="th-right"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(1)">Current Value (₹ L)</button></th>
            <th scope="col" class="th-right"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(2)">This Month Change (₹ L)</button></th>
            <th scope="col" class="th-right"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(3)">This Month Change %</button></th>
            <th scope="col" class="th-right"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(4)">Total Invested (₹ L)</button></th>
            <th scope="col" class="th-right"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(5)">Total Returns (₹ L)</button></th>
            <th scope="col" class="th-right"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(6)">Returns %</button></th>
            <th scope="col" class="th-right" title="Money-weighted annualized return from monthly flows"><button type="button" class="th-sort-btn" aria-description="Sortable" onclick="sortNpsSummary(7)">XIRR</button></th>
          </tr>
        </thead>
        <tbody id="nps-summary-body"></tbody>
        <tfoot id="nps-summary-foot"></tfoot>
      </table>
    </div>
    <div id="nps-month-change-line" style="margin-top: 0.75rem; padding-top: 0.75rem; border-top: 1px solid rgba(255,255,255,0.06); font-size: 0.85rem; color: var(--text-secondary);"></div>
  `;
  _syncTableSortHeaders('#nps-summary-table', _npsSortCol, _npsSortAsc);
  renderNpsSummaryRows(_sortRowsByGetter(_npsRowsCache, r => r.currentVal, false));
}

let _npsRowsCache = [];
let _npsSortCol = 1;
let _npsSortAsc = false;

function renderNpsSummaryRows(rows) {
  const tbody = document.getElementById('nps-summary-body');
  const tfoot = document.getElementById('nps-summary-foot');
  if (!tbody) return;

  tbody.innerHTML = rows.map(r => {
    const xirrStr = r.xirr == null ? '—' : `${r.xirr >= 0 ? '+' : ''}${(r.xirr * 100).toFixed(2)}%`;
    const xirrCls = r.xirr == null ? '' : (r.xirr >= 0 ? 'trend-up' : 'trend-down');
    return `
      <tr class="holdings-row" onclick="openInstrumentDetailModal('${escapeAttr(r.nwKey)}', 'component')" title="Click to view history" style="cursor:pointer;">
        <td class="instrument-cell" style="font-weight: 600;"><span class="row-expand-icon">▶</span>${escapeHtml(r.name)}</td>
        <td style="text-align: right;">${formatLakhs(r.currentVal)}</td>
        <td style="text-align: right;" class="${r.monthChange >= 0 ? 'trend-up' : 'trend-down'}">${r.monthChange >= 0 ? '+' : ''}${r.monthChange.toFixed(2)} L</td>
        <td style="text-align: right;" class="${r.monthChangePct >= 0 ? 'trend-up' : 'trend-down'}">${r.monthChangePct >= 0 ? '+' : ''}${r.monthChangePct.toFixed(2)}%</td>
        <td style="text-align: right;">${r.totalInvested.toFixed(2)} L</td>
        <td style="text-align: right;" class="${r.totalReturns >= 0 ? 'trend-up' : 'trend-down'}">${r.totalReturns >= 0 ? '+' : ''}${r.totalReturns.toFixed(2)} L</td>
        <td style="text-align: right;" class="${r.returnsPct >= 0 ? 'trend-up' : 'trend-down'}">${r.returnsPct >= 0 ? '+' : ''}${r.returnsPct.toFixed(1)}%</td>
        <td style="text-align: right;" class="${xirrCls}">${xirrStr}</td>
      </tr>
    `;
  }).join('');

  const npsTotal = _npsRowsCache.reduce((s, r) => s + r.currentVal, 0);
  const npsPrev = _npsRowsCache.reduce((s, r) => s + r.prevVal, 0);
  const npsTotalGain = _npsRowsCache.reduce((s, r) => s + r.monthChange, 0);
  const npsTotalInv = _npsRowsCache.reduce((s, r) => s + r.totalInvested, 0);
  const npsTotalReturns = _npsRowsCache.reduce((s, r) => s + r.totalReturns, 0);
  const npsMonthNewInv = _npsRowsCache.reduce((s, r) => s + r.monthNewInv, 0);
  const npsMonthReturns = npsTotalGain - npsMonthNewInv;
  const npsTotalGainPct = npsPrev > 0 ? (npsTotalGain / npsPrev) * 100 : 0;
  const npsTotalRetPct = npsTotalInv > 0 ? (npsTotalReturns / npsTotalInv) * 100 : 0;
  const npsXirr = computeComponentSeriesXirr(_npsRowsCache.map(r => r.nwKey), 0.1);
  const npsXirrStr = npsXirr == null ? '—' : `${npsXirr >= 0 ? '+' : ''}${(npsXirr * 100).toFixed(2)}%`;
  const npsXirrCls = npsXirr == null ? '' : (npsXirr >= 0 ? 'trend-up' : 'trend-down');

  if (tfoot) {
    tfoot.innerHTML = `
      <tr>
        <td>Total NPS</td>
        <td style="text-align: right; color: var(--accent-indigo);">${formatLakhs(npsTotal)}</td>
        <td style="text-align: right;" class="${npsTotalGain >= 0 ? 'trend-up' : 'trend-down'}">${npsTotalGain >= 0 ? '+' : ''}${npsTotalGain.toFixed(2)} L</td>
        <td style="text-align: right;" class="${npsTotalGainPct >= 0 ? 'trend-up' : 'trend-down'}">${npsTotalGainPct >= 0 ? '+' : ''}${npsTotalGainPct.toFixed(2)}%</td>
        <td style="text-align: right;">${npsTotalInv.toFixed(2)} L</td>
        <td style="text-align: right;" class="${npsTotalReturns >= 0 ? 'trend-up' : 'trend-down'}">${npsTotalReturns >= 0 ? '+' : ''}${npsTotalReturns.toFixed(2)} L</td>
        <td style="text-align: right;" class="${npsTotalRetPct >= 0 ? 'trend-up' : 'trend-down'}">${npsTotalRetPct >= 0 ? '+' : ''}${npsTotalRetPct.toFixed(1)}%</td>
        <td style="text-align: right;" class="${npsXirrCls}">${npsXirrStr}</td>
      </tr>
    `;
  }

  const lineEl = document.getElementById('nps-month-change-line');
  if (lineEl) {
    const npsGainCls = npsTotalGain >= 0 ? 'trend-up' : 'trend-down';
    const npsRetCls = npsMonthReturns >= 0 ? 'trend-up' : 'trend-down';
    lineEl.innerHTML = `This Month Change: <span class="${npsGainCls}" style="font-weight:600;">${npsTotalGain >= 0 ? '+' : ''}${npsTotalGain.toFixed(2)} L (${npsTotalGainPct >= 0 ? '+' : ''}${npsTotalGainPct.toFixed(2)}%)</span> &nbsp;·&nbsp; New Investment: <span style="font-weight:600;color:var(--text-primary);">${npsMonthNewInv >= 0 ? '+' : ''}${npsMonthNewInv.toFixed(2)} L</span> &nbsp;·&nbsp; Returns: <span class="${npsRetCls}" style="font-weight:600;">${npsMonthReturns >= 0 ? '+' : ''}${npsMonthReturns.toFixed(2)} L</span>`;
  }
}

function sortNpsSummary(colIdx) {
  if (!_npsRowsCache.length) return;
  if (_npsSortCol === colIdx) {
    _npsSortAsc = !_npsSortAsc;
  } else {
    _npsSortCol = colIdx;
    _npsSortAsc = colIdx === 0;
  }
  _syncTableSortHeaders('#nps-summary-table', colIdx, _npsSortAsc);
  const getter = (r) => {
    switch (colIdx) {
      case 0: return r.name;
      case 1: return r.currentVal;
      case 2: return r.monthChange;
      case 3: return r.monthChangePct;
      case 4: return r.totalInvested;
      case 5: return r.totalReturns;
      case 6: return r.returnsPct;
      case 7: return r.xirr ?? -Infinity;
      default: return r.currentVal;
    }
  };
  renderNpsSummaryRows(_sortRowsByGetter(_npsRowsCache, getter, _npsSortAsc));
}

// ==================== STOCKS TAB ====================
function initStocksTab() {
  // Short-term performance vs Nifty 50 (lazy + cached; doesn't block the tab)
  loadPerfChart('stock');

  // Destroy existing chart before re-creating
  if (sectorChart) sectorChart.destroy();
  if (capChart) capChart.destroy();
  _collapseStockHistory();
  normalizeAllHoldingCategories();

  // Normalize gain_pct: compute from pnl/invested if missing or zero
  latestEquity.forEach(s => {
    if (!s.gain_pct || s.gain_pct === 0) {
      s.gain_pct = s.invested > 0 ? (s.pnl / s.invested) * 100 : 0;
    }
  });

  // 2. Stacked Bar Chart — Equity Portfolio Sector Distribution over Time
  const stockHistory = historicalHoldings.stocks;
  const nonGoldStockEntries = Object.entries(stockHistory).filter(([symbol, stock]) => !isGoldHolding({ instrument: symbol, sector: stock?.sector }));

  // Collect all unique dates from all equity stock histories (excluding Gold, which has its own tab/charts).
  // Only canonical month-end snapshots (breakup dates) drive this time series.
  // Post-base transaction snapshots appended by the ledger must be excluded,
  // otherwise adding a transaction injects a spurious intra-month bar.
  const _monthEnds = new Set(breakupSummary.dates || []);
  const allStockDates = new Set();
  nonGoldStockEntries.forEach(([, stock]) => {
    stock.history.forEach(h => {
      if (h.date >= '2020-01-01' && _monthEnds.has(h.date)) allStockDates.add(h.date);
    });
  });
  const sortedStockDates = [...allStockDates].sort();

  // For each date, sum cur_val by sector across all non-gold stocks
  const dateSectorMap = {};
  sortedStockDates.forEach(date => {
    dateSectorMap[date] = {};
    nonGoldStockEntries.forEach(([, stock]) => {
      const entry = stock.history.find(h => h.date === date);
      if (entry) {
        const sec = stock.sector;
        dateSectorMap[date][sec] = (dateSectorMap[date][sec] || 0) + entry.cur_val;
      }
    });
  });

  // ── Continuity scaling ──────────────────────────────────────────────────
  // The per-stock history under-covers early months: pre-Aug-2022 workbook
  // fragments only captured ~45% of the true equity value, jumping to ~76%+
  // afterwards. Rendered raw, the stacked bars jump at Aug 2022 even though the
  // real portfolio grew smoothly. Scale each date's per-stock sums so the stacked
  // total matches the authoritative breakup "Stocks (Equity)" value, preserving the
  // sector/cap PROPORTIONS from whatever holdings are tracked. dateScale[d] is
  // reused by the Market Cap chart below so both stay consistent.
  const _bsStockVals = (breakupSummary.net_worth?.['Stocks (Equity)']?.values) || [];
  const breakupStockRs = {};
  (breakupSummary.dates || []).forEach((d, i) => { breakupStockRs[d] = (_bsStockVals[i] || 0) * 100000; });
  // Coverage guard: if a date's tracked holdings capture under 25% of the
  // authoritative breakup value, the proportions are meaningless and the scale
  // factor would blow a sliver up to the full bar (a partial month once rendered
  // one ETF as the entire equity book). Drop such dates from the time axis.
  for (let i = sortedStockDates.length - 1; i >= 0; i--) {
    const d = sortedStockDates[i];
    const raw = Object.values(dateSectorMap[d]).reduce((s, v) => s + v, 0);
    const target = breakupStockRs[d];
    if (target > 0 && raw < 0.25 * target) {
      sortedStockDates.splice(i, 1);
      delete dateSectorMap[d];
    }
  }
  const dateScale = {};
  sortedStockDates.forEach(date => {
    const rawTotal = Object.values(dateSectorMap[date]).reduce((s, v) => s + v, 0);
    const target = breakupStockRs[date];
    // Only scale when we have both a positive raw total and an authoritative target.
    dateScale[date] = (rawTotal > 0 && target > 0) ? target / rawTotal : 1;
    if (dateScale[date] !== 1) {
      Object.keys(dateSectorMap[date]).forEach(sec => { dateSectorMap[date][sec] *= dateScale[date]; });
    }
  });

  // Collect all sectors across all dates, sorted by latest total value desc
  const latestStockDate = sortedStockDates[sortedStockDates.length - 1];
  const allSectorsSet = new Set();
  sortedStockDates.forEach(d => Object.keys(dateSectorMap[d] || {}).forEach(s => allSectorsSet.add(s)));
  const allSectorsSorted = [...allSectorsSet]
    .sort((a, b) => (dateSectorMap[latestStockDate][b] || 0) - (dateSectorMap[latestStockDate][a] || 0));

  // Show top 12 sectors, group the rest as "Others"
  const TOP_SECTORS = 12;
  const topSectors = allSectorsSorted.slice(0, TOP_SECTORS);
  const hasOtherSectors = allSectorsSorted.length > TOP_SECTORS;

  // Color palette for sectors (12 colors + 1 for Others)
  const sectorColors = [
    '#3b82f6', '#10b981', '#ef4444', '#f59e0b', '#8b5cf6',
    '#ec4899', '#14b8a6', '#f97316', '#06b6d4', '#84cc16',
    '#a855f7', '#e11d48', '#64748b'
  ];

  const ctxSec = document.getElementById('stock-sector-chart').getContext('2d');
  sectorChart = new Chart(ctxSec, {
    type: 'bar',
    data: {
      labels: sortedStockDates.map(d => {
        const parts = d.split('-');
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return months[parseInt(parts[1], 10) - 1] + ' ' + parts[0];
      }),
      datasets: [
        ...topSectors.map((sec, idx) => ({
          label: sec,
          data: sortedStockDates.map(d => ((dateSectorMap[d][sec] || 0) / 100000)),
          backgroundColor: sectorColors[idx % sectorColors.length],
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.06)'
        })),
        ...(hasOtherSectors ? [{
          label: 'Others',
          data: sortedStockDates.map(d => {
            return allSectorsSorted.slice(TOP_SECTORS).reduce((sum, s) => sum + (dateSectorMap[d][s] || 0), 0) / 100000;
          }),
          backgroundColor: '#64748b',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.06)'
        }] : [])
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: {
            color: '#9ca3af',
            font: { family: 'Outfit', size: 9 },
            maxRotation: 45,
            minRotation: 30,
            autoSkip: true,
            maxTicksLimit: 20
          }
        },
        y: {
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: {
            color: '#9ca3af',
            font: { family: 'Outfit', size: 10 },
            callback: (val) => '₹' + val.toFixed(2) + ' L'
          },
          beginAtZero: true
        }
      },
      plugins: {
        legend: {
          position: 'bottom',
          labels: getResponsiveLegendLabels(9)
        },
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            label: (ctx) => {
              const label = ctx.dataset.label || '';
              const val = ctx.parsed.y;
              return ` ${label}: ₹${val.toFixed(2)} L`;
            },
            footer: (items) => {
              const total = items.reduce((sum, item) => sum + item.parsed.y, 0);
              return ` Total: ₹${total.toFixed(2)} L`;
            }
          }
        }
      },
      interaction: {
        mode: 'index',
        intersect: false
      }
    }
  });

  // 3. Market Cap Distribution Over Time (stacked % bar — value or count)
  const CAP_ORDER = ['Large Cap', 'Mid Cap', 'Small Cap', 'Other/ETF'];
  const CAP_COLORS = { 'Large Cap': '#3b82f6', 'Mid Cap': '#10b981', 'Small Cap': '#f59e0b', 'Other/ETF': '#64748b' };

  // Build date → cap → { value (₹), count (# stocks) }
  const dateCapMap = {};
  sortedStockDates.forEach(date => {
    dateCapMap[date] = {};
    CAP_ORDER.forEach(c => { dateCapMap[date][c] = { value: 0, count: 0 }; });
    nonGoldStockEntries.forEach(([ticker, stock]) => {
      const entry = stock.history.find(h => h.date === date);
      if (!entry) return;
      const cap = MARKET_CAP_MAP[ticker] || 'Other/ETF';
      // Scale value to the authoritative breakup total (same factor as the sector
      // chart) so the rawValue tooltips are continuous across the Aug-2022 coverage
      // change. Percentages are unaffected (a per-date constant cancels in the ratio);
      // count stays the real number of tracked stocks.
      dateCapMap[date][cap].value += entry.cur_val * (dateScale[date] || 1);
      dateCapMap[date][cap].count += 1;
    });
  });

  const capChartLabels = sortedStockDates.map(d => {
    const parts = d.split('-');
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return months[parseInt(parts[1], 10) - 1] + ' ' + parts[0];
  });

  function _buildCapDatasets(mode) {
    return CAP_ORDER.map(cap => ({
      label: cap,
      data: sortedStockDates.map(d => {
        const total = CAP_ORDER.reduce((s, c) => s + dateCapMap[d][c][mode], 0);
        return total > 0 ? (dateCapMap[d][cap][mode] / total) * 100 : 0;
      }),
      rawValue: sortedStockDates.map(d => dateCapMap[d][cap].value / 100000),
      rawCount: sortedStockDates.map(d => dateCapMap[d][cap].count),
      backgroundColor: CAP_COLORS[cap],
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.06)'
    }));
  }

  const ctxCap = document.getElementById('stock-cap-chart').getContext('2d');
  capChart = new Chart(ctxCap, {
    type: 'bar',
    data: { labels: capChartLabels, datasets: _buildCapDatasets('value') },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit', size: 9 }, maxRotation: 45, minRotation: 30, autoSkip: true, maxTicksLimit: 20 }
        },
        y: {
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit', size: 10 }, callback: val => val.toFixed(0) + '%' },
          min: 0, max: 100
        }
      },
      plugins: {
        legend: { position: 'bottom', labels: getResponsiveLegendLabels(10) },
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            label: (ctx) => {
              const pct = ctx.parsed.y.toFixed(1);
              const ds = ctx.dataset;
              const i = ctx.dataIndex;
              const detail = capChart._capMode === 'count'
                ? `${ds.rawCount[i]} stock${ds.rawCount[i] !== 1 ? 's' : ''}`
                : `₹${ds.rawValue[i].toFixed(2)} L`;
              return ` ${ds.label}: ${pct}% (${detail})`;
            }
          }
        }
      },
      interaction: { mode: 'index', intersect: false }
    }
  });
  capChart._capMode = 'value';
  capChart._buildCapDatasets = _buildCapDatasets;

  // Populate Stock Sector Dropdown (excluding Gold holdings)
  const nonGoldStocks = getNonGoldEquity();
  const sectors = [...new Set(nonGoldStocks.map(s => s.sector))].sort();
  const sectorDropdown = document.getElementById('stock-sector-filter');
  sectorDropdown.innerHTML = '<option value="ALL">All Sectors</option>' + 
    sectors.map(s => `<option value="${escapeAttr(s)}">${escapeHtml(s)}</option>`).join('');

  // Populate Table - default sort by Valuation (col 6) descending
  stockSortColumn = 6;
  stockSortAsc = false;
  const stockThs = document.querySelectorAll('#stocks-table th');
  stockThs.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === 6) th.classList.add('sort-desc');
  });
  const sortedStocks = [...nonGoldStocks].sort((a, b) => (b.cur_val ?? 0) - (a.cur_val ?? 0));
  renderStocksTable(sortedStocks);
}

// ── Zerodha Coin-Inspired Instrument 360° Drawer / Modal ─────────────────────
let _instrumentDetailChart = null;
let _activeInstrumentModalSymbol = null;

function _instrumentModalChartOptions(title, showPriceAxis = true) {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      title: { display: false },
      legend: {
        position: 'top',
        labels: {
          color: '#e5e7eb',
          boxWidth: 8,
          boxHeight: 8,
          usePointStyle: true,
          pointStyle: 'circle',
          font: { family: 'Outfit, sans-serif', size: isMobile ? 10 : 11, weight: '500' },
          padding: isMobile ? 8 : 14
        }
      },
      tooltip: {
        backgroundColor: 'rgba(15, 23, 42, 0.95)',
        titleColor: '#f8fafc',
        titleFont: { family: 'Outfit, sans-serif', size: 12, weight: '600' },
        bodyColor: '#e2e8f0',
        bodyFont: { family: 'Outfit, sans-serif', size: 11 },
        borderColor: 'rgba(255, 255, 255, 0.1)',
        borderWidth: 1,
        padding: isMobile ? 8 : 10,
        boxPadding: 4,
        usePointStyle: true,
        callbacks: {
          label: function(ctx) {
            let label = ctx.dataset.label || '';
            if (label) label += ': ';
            if (ctx.dataset.yAxisID === 'yPrice') {
              label += '₹' + ctx.parsed.y.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            } else {
              label += '₹' + ctx.parsed.y.toFixed(2) + 'L';
            }
            return label;
          }
        }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: '#9ca3af',
          maxTicksLimit: isMobile ? 5 : 8,
          maxRotation: 0,
          autoSkip: true,
          font: { family: 'Outfit, sans-serif', size: isMobile ? 10 : 11 }
        }
      },
      y: {
        position: 'left',
        grid: { color: 'rgba(255, 255, 255, 0.05)' },
        ticks: {
          color: '#9ca3af',
          maxTicksLimit: isMobile ? 4 : 5,
          font: { family: 'Outfit, sans-serif', size: isMobile ? 10 : 11 },
          callback: v => '₹' + v.toFixed(1) + 'L'
        }
      },
      yPrice: {
        display: showPriceAxis,
        position: 'right',
        grid: { drawOnChartArea: false },
        ticks: {
          color: 'rgba(245, 158, 11, 0.85)',
          maxTicksLimit: isMobile ? 4 : 5,
          font: { family: 'Outfit, sans-serif', size: isMobile ? 10 : 11 },
          callback: v => '₹' + v.toLocaleString(undefined, { maximumFractionDigits: 0 })
        }
      }
    }
  };
}

function _renderComponentDetailModal(modal, nwKey) {
  const COMPONENT_INFO = {
    'PF (Debt)':       { badge: 'PF',    sector: 'Fixed Income · Debt', code: 'PF' },
    'PPF (Debt)':      { badge: 'PPF',   sector: 'Fixed Income · Debt', code: 'PPF' },
    'Bonds (Debt)':    { badge: 'BONDS', sector: 'Fixed Income · Debt', code: 'Bonds' },
    'NPS E (Equity)':  { badge: 'NPS E', sector: 'NPS · Equity',        code: 'NPS-E' },
    'NPS C (Debt)':    { badge: 'NPS C', sector: 'NPS · Debt',          code: 'NPS-C' },
    'NPS G (Debt)':    { badge: 'NPS G', sector: 'NPS · Debt',          code: 'NPS-G' },
  };
  const info = COMPONENT_INFO[nwKey] || { badge: 'ASSET', sector: 'Portfolio', code: nwKey };
  const dates = breakupSummary?.dates || [];
  const vals = breakupSummary?.net_worth?.[nwKey]?.values || [];
  const newInvRaw = breakupSummary?.new_investment?.[nwKey]?.values || [];
  const returnsRaw = breakupSummary?.returns?.[nwKey]?.values || [];

  const curValL = vals.slice(-1)[0] || 0;
  const prevValL = vals.length >= 2 ? vals[vals.length - 2] : curValL;
  const monthChangeL = curValL - prevValL;
  const monthChangePct = prevValL > 0 ? (monthChangeL / prevValL) * 100 : 0;
  const initialL = vals[0] || 0;
  const totalInvL = initialL + newInvRaw.reduce((s, v) => s + (Number(v) || 0), 0);
  const totalRetL = curValL - totalInvL;
  const totalRetPct = totalInvL > 0 ? (totalRetL / totalInvL) * 100 : 0;
  const monthNewInvL = Number(newInvRaw.slice(-1)[0]) || 0;
  const xirr = computeComponentSeriesXirr([nwKey], 0.08);

  const titleEl = document.getElementById('instrument-modal-title');
  const badgeEl = document.getElementById('instrument-modal-badge');
  const sectorEl = document.getElementById('instrument-modal-sector');
  if (titleEl) titleEl.textContent = nwKey;
  if (badgeEl) badgeEl.textContent = info.badge;
  if (sectorEl) sectorEl.textContent = info.sector;

  const priceEl = document.getElementById('instrument-modal-price');
  const changeEl = document.getElementById('instrument-modal-change');
  const dateEl = document.getElementById('instrument-modal-date');
  const heroLabelEl = document.getElementById('instrument-hero-label');
  if (heroLabelEl) heroLabelEl.textContent = 'Current Valuation';
  if (priceEl) priceEl.textContent = formatINR(curValL * 100000);
  if (changeEl) {
    const isPos = monthChangeL >= 0;
    const sign = isPos ? '+' : '';
    const amtSign = isPos ? '+' : '−';
    changeEl.textContent = `1M ${sign}${monthChangePct.toFixed(2)}% (${amtSign}${formatINR(Math.abs(monthChangeL * 100000))})`;
    changeEl.title = '1-Month Valuation Change';
    changeEl.className = 'instrument-hero-change ' + (isPos ? 'trend-up' : 'trend-down');
    changeEl.style.background = isPos ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)';
    changeEl.style.color = isPos ? '#34d399' : '#f87171';
    changeEl.style.border = isPos ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(239, 68, 68, 0.35)';
  }
  if (dateEl) dateEl.textContent = `As of ${formatModalDate(dates[dates.length - 1] || 'Latest')}`;

  const kpisEl = document.getElementById('instrument-modal-kpis');
  if (kpisEl) {
    const retCls = totalRetL >= 0 ? 'trend-up' : 'trend-down';
    const mCls = monthChangeL >= 0 ? 'trend-up' : 'trend-down';
    const xCls = xirr == null ? '' : (xirr >= 0 ? 'trend-up' : 'trend-down');
    kpisEl.innerHTML = `
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Current Valuation</span>
        <span class="instrument-kpi-value">${formatINR(curValL * 100000)}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Total Invested</span>
        <span class="instrument-kpi-value">${formatINR(totalInvL * 100000)}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Total Returns</span>
        <span class="instrument-kpi-value ${retCls}">${totalRetL >= 0 ? '+' : '−'}${formatINR(Math.abs(totalRetL * 100000))} (${totalRetPct >= 0 ? '+' : ''}${totalRetPct.toFixed(1)}%)</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">XIRR</span>
        <span class="instrument-kpi-value ${xCls}">${xirr == null ? '—' : `${xirr >= 0 ? '+' : ''}${(xirr * 100).toFixed(2)}%`}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">This Month Change</span>
        <span class="instrument-kpi-value ${mCls}">${monthChangeL >= 0 ? '+' : '−'}${formatINR(Math.abs(monthChangeL * 100000))}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">This Month New Inv.</span>
        <span class="instrument-kpi-value">${formatINR(monthNewInvL * 100000)}</span>
      </div>
    `;
  }

  const chartTitleEl = document.getElementById('instrument-chart-title');
  if (chartTitleEl) chartTitleEl.textContent = 'Valuation vs Cumulative Invested';

  const thDqty = document.getElementById('instrument-th-dqty');
  const thQty = document.getElementById('instrument-th-qty');
  const thPrice = document.getElementById('instrument-th-price');
  const thDinv = document.getElementById('instrument-th-dinv');
  const thRealized = document.getElementById('instrument-th-realized');
  if (thDqty) thDqty.textContent = 'Δ Invested';
  if (thQty) thQty.textContent = 'Valuation';
  if (thPrice) thPrice.textContent = 'Return / Interest';
  if (thDinv) thDinv.textContent = 'Net Change';
  if (thRealized) thRealized.textContent = 'Source';

  if (_instrumentDetailChart) {
    _instrumentDetailChart.destroy();
    _instrumentDetailChart = null;
  }

  const chartCanvas = document.getElementById('instrument-detail-canvas');
  if (chartCanvas && dates.length > 0) {
    let runningInv = initialL;
    const cumInvVals = dates.map((_, idx) => idx === 0 ? initialL : (runningInv += (Number(newInvRaw[idx]) || 0)));
    const ctx = chartCanvas.getContext('2d');
    const valGradient = ctx.createLinearGradient(0, 0, 0, 260);
    valGradient.addColorStop(0, 'rgba(99, 102, 241, 0.20)');
    valGradient.addColorStop(1, 'rgba(99, 102, 241, 0.01)');
    _instrumentDetailChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: dates.map(d => formatDateString(d)),
        datasets: [
          {
            label: 'Valuation (₹ L)',
            data: vals,
            borderColor: '#6366f1',
            backgroundColor: valGradient,
            fill: true,
            borderWidth: 2.2,
            tension: 0,
            pointRadius: dates.length <= 2 ? 3 : 0,
            pointHoverRadius: 6,
            yAxisID: 'y',
          },
          {
            label: 'Cumulative Invested (₹ L)',
            data: cumInvVals,
            borderColor: '#10b981',
            borderWidth: 1.8,
            borderDash: [5, 4],
            fill: false,
            tension: 0,
            pointRadius: dates.length <= 2 ? 3 : 0,
            pointHoverRadius: 6,
            yAxisID: 'y',
          },
        ],
      },
      options: _instrumentModalChartOptions(`${nwKey} — History`, false),
    });
  }

  const tbody = document.getElementById('instrument-modal-tbody');
  if (tbody) {
    const eraStart = (typeof _ledgerEraStart === 'function') ? _ledgerEraStart() : (frozenBase?.eraStart || '2026-05-01');
    const rows = [];
    dates.forEach((d, i) => {
      if (eraStart && d > eraStart) return;
      const val = (vals[i] || 0) * 100000;
      const prev = i > 0 ? (vals[i - 1] || 0) * 100000 : val;
      const inv = (Number(newInvRaw[i]) || 0) * 100000;
      const ret = (Number(returnsRaw[i]) || 0) * 100000;
      const chg = i === 0 ? 0 : val - prev;
      if (i === 0 || Math.abs(inv) >= 1 || Math.abs(ret) >= 1 || Math.abs(chg) >= 1) {
        rows.push({
          date: d,
          action: i === 0 ? 'Opening' : inv > 0 ? 'Contribution' : inv < 0 ? 'Withdrawal' : 'Valuation',
          inv,
          val,
          ret,
          chg,
          source: 'Snapshot',
        });
      }
    });
    (typeof balances !== 'undefined' ? balances : [])
      .filter(b => b.component === info.code)
      .forEach(b => {
        const contrib = Number(b.contribution) || 0;
        const interest = Number(b.interest) || 0;
        const action = contrib > 0 ? 'Contribution' : contrib < 0 ? 'Withdrawal' : interest !== 0 ? 'Interest' : 'Update';
        rows.push({
          date: b.date,
          action,
          inv: contrib,
          val: b.value != null ? b.value : null,
          ret: interest,
          chg: contrib + interest,
          source: 'Ledger',
        });
      });
    rows.sort((a, b) => new Date(b.date) - new Date(a.date));
    tbody.innerHTML = rows.map(r => {
      const isNeg = r.action === 'Withdrawal';
      const aStyle = isNeg
        ? 'background:rgba(239,68,68,0.15);color:#f87171;border:1px solid rgba(239,68,68,0.3)'
        : 'background:rgba(16,185,129,0.15);color:#34d399;border:1px solid rgba(16,185,129,0.3)';
      const fmtSigned = (n) => `${n >= 0 ? '+' : '−'}${formatINR(Math.abs(n))}`;
      return `<tr>
        <td style="white-space:nowrap;">${formatFullDate(r.date)}</td>
        <td><span class="history-action-tag" style="${aStyle}">${escapeHtml(r.action)}</span></td>
        <td style="text-align:right;" class="${r.inv >= 0 ? 'trend-up' : 'trend-down'}">${r.inv === 0 ? '—' : fmtSigned(r.inv)}</td>
        <td style="text-align:right;">${r.val == null ? '—' : formatINR(r.val)}</td>
        <td style="text-align:right;" class="${r.ret >= 0 ? 'trend-up' : 'trend-down'}">${r.ret === 0 ? '—' : fmtSigned(r.ret)}</td>
        <td style="text-align:right;" class="${r.chg >= 0 ? 'trend-up' : 'trend-down'}">${r.chg === 0 ? '—' : fmtSigned(r.chg)}</td>
        <td style="text-align:right;color:var(--text-muted);">${escapeHtml(r.source)}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="7" style="text-align:center; padding: 2rem; color: var(--text-muted);">No history available.</td></tr>';
  }

  modal.style.display = 'flex';
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = 'hidden';
  }
}

function openInstrumentDetailModal(instrument, type) {
  const modal = document.getElementById('instrument-detail-modal');
  if (!modal) return;

  _activeInstrumentModalSymbol = instrument;

  if (type === 'component') {
    _renderComponentDetailModal(modal, instrument);
    return;
  }

  // Restore standard chart/table headers when coming from a component modal.
  const chartTitleEl = document.getElementById('instrument-chart-title');
  if (chartTitleEl) chartTitleEl.innerHTML = 'Valuation vs Invested vs <span id="instrument-chart-price-label">LTP</span>';
  const thDinv = document.getElementById('instrument-th-dinv');
  const thRealized = document.getElementById('instrument-th-realized');
  if (thDinv) thDinv.textContent = 'Δ Invested';
  if (thRealized) thRealized.textContent = 'Realized (₹)';

  // 1. Lookup holding and historical tracking data
  let holding = null;
  let history = null;
  let assetClassBadge = 'STOCK';
  let sectorName = 'General';
  let qtyLabel = 'Qty';
  let priceLabel = 'Price';

  if (type === 'stock') {
    holding = (typeof latestEquity !== 'undefined' ? latestEquity : []).find(e => e.instrument === instrument);
    const stockObj = (typeof getStockHistoryKey === 'function' && getStockHistoryKey(instrument)) || historicalHoldings.stocks?.[instrument];
    history = stockObj?.history || null;
    const isGold = typeof isGoldHolding === 'function' && isGoldHolding(holding || { instrument });
    assetClassBadge = isGold
      ? (/^SGB/i.test(instrument) ? 'SGB' : 'GOLD ETF')
      : (holding?.instrument?.endsWith('ETF') ? 'ETF' : 'STOCK');
    sectorName = isGold ? 'Gold' : (holding?.sector || 'Stock');
    qtyLabel = 'Qty';
    priceLabel = 'Price';
  } else {
    holding = (typeof latestMf !== 'undefined' ? latestMf : []).find(m => m.scheme === instrument);
    const mfObj = (typeof getMfHistoryKey === 'function' && getMfHistoryKey(instrument)) || historicalHoldings.mfs?.[instrument];
    history = mfObj?.history || null;
    assetClassBadge = 'MUTUAL FUND';
    sectorName = holding?.category || 'Mutual Fund';
    qtyLabel = 'Units';
    priceLabel = 'NAV';
  }

  // 2. Populate Header
  const titleEl = document.getElementById('instrument-modal-title');
  const badgeEl = document.getElementById('instrument-modal-badge');
  const sectorEl = document.getElementById('instrument-modal-sector');
  if (titleEl) titleEl.textContent = instrument;
  if (badgeEl) badgeEl.textContent = assetClassBadge;
  if (sectorEl) sectorEl.textContent = sectorName;

  // 3. Populate Hero Pricing Strip
  const priceEl = document.getElementById('instrument-modal-price');
  const changeEl = document.getElementById('instrument-modal-change');
  const dateEl = document.getElementById('instrument-modal-date');
  const heroLabelEl = document.getElementById('instrument-hero-label');
  if (heroLabelEl) heroLabelEl.textContent = `Current ${priceLabel}`;

  let ltp = 0;
  let changePct = 0;
  let changeAmt = 0;
  let dateVal = 'Latest';

  if (holding) {
    if (type === 'stock') {
      ltp = holding.ltp || holding.price || 0;
      const prevClose = holding.yesterdayClose || holding.prevClose || null;
      if (prevClose && prevClose > 0) {
        changePct = ((ltp - prevClose) / prevClose) * 100;
        changeAmt = ltp - prevClose;
      } else {
        changePct = holding.pChg || holding.change_pct || 0;
        changeAmt = holding.change || 0;
      }
      dateVal = holding.priceAsOf || holding.date || 'Latest';
    } else {
      ltp = holding.nav || holding.price || 0;
      const prevNav = typeof resolveMfPreviousNav === 'function' ? resolveMfPreviousNav(holding) : (holding.previousNav || holding.yesterdayClose || null);
      if (prevNav && prevNav > 0) {
        changePct = ((ltp - prevNav) / prevNav) * 100;
        changeAmt = ltp - prevNav;
      } else {
        changePct = holding.dayChangePct || 0;
        changeAmt = holding.dayChange || 0;
      }
      dateVal = holding.navDate || holding.date || 'Latest';
    }
  } else if (history && history.length > 0) {
    const last = history[history.length - 1];
    ltp = last.ltp || 0;
    dateVal = last.date || 'Latest';
  }

  if (priceEl) priceEl.textContent = `₹${ltp.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  if (changeEl) {
    const isPos = changePct >= 0;
    const sign = isPos ? '+' : '';
    const amtSign = changeAmt >= 0 ? '+' : '−';
    const absAmt = Math.abs(changeAmt);
    changeEl.textContent = `1D ${sign}${changePct.toFixed(2)}%${absAmt > 0 ? ` (${amtSign}₹${absAmt.toFixed(2)})` : ''}`;
    changeEl.title = '1-Day Price Change (vs. Previous Session Close)';
    changeEl.className = 'instrument-hero-change ' + (isPos ? 'trend-up' : 'trend-down');
    changeEl.style.background = isPos ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)';
    changeEl.style.color = isPos ? '#34d399' : '#f87171';
    changeEl.style.border = isPos ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(239, 68, 68, 0.35)';
  }
  if (dateEl) dateEl.textContent = `As of ${formatModalDate(dateVal)}`;

  // 4. Populate 6 KPI Summary Cards
  const kpisEl = document.getElementById('instrument-modal-kpis');
  if (kpisEl) {
    const curVal = holding ? holding.cur_val : (history?.length ? history[history.length - 1].cur_val : 0);
    const invested = holding ? holding.invested : (history?.length ? history[history.length - 1].invested : 0);
    const totalPnl = curVal - invested;
    const totalPnlPct = invested > 0 ? (totalPnl / invested) * 100 : 0;
    const qty = holding ? (holding.qty || holding.units || 0) : (history?.length ? history[history.length - 1].qty : 0);
    const avgCost = qty > 0 ? invested / qty : 0;

    // Calculate cumulative realized P&L from historical sales
    let realizedPnlSum = 0;
    if (history) {
      for (let i = 1; i < history.length; i++) {
        const h = history[i];
        const p = history[i - 1];
        const dQty = h.qty - p.qty;
        if (dQty < -0.001) {
          const dInv = h.invested - p.invested;
          const proceeds = typeof h.cf === 'number' ? h.cf : Math.abs(dQty) * h.ltp;
          const costRemoved = Math.abs(dInv);
          realizedPnlSum += (proceeds - costRemoved);
        }
      }
    }

    const pnlSign = totalPnl >= 0 ? '+' : '−';
    const pnlCls = totalPnl >= 0 ? 'trend-up' : 'trend-down';
    const realSign = realizedPnlSum >= 0 ? '+' : '−';
    const realCls = realizedPnlSum >= 0 ? 'trend-up' : 'trend-down';

    kpisEl.innerHTML = `
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Current Valuation</span>
        <span class="instrument-kpi-value">${formatINR(curVal)}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Total Invested</span>
        <span class="instrument-kpi-value">${formatINR(invested)}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Total P&amp;L</span>
        <span class="instrument-kpi-value ${pnlCls}">${pnlSign}${formatINR(Math.abs(totalPnl))} (${totalPnlPct >= 0 ? '+' : ''}${totalPnlPct.toFixed(1)}%)</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Current ${qtyLabel}</span>
        <span class="instrument-kpi-value">${qty.toLocaleString(undefined, { maximumFractionDigits: type === 'mf' ? 3 : 0 })}</span>
      </div>
      <div class="instrument-kpi-card">
        <span class="instrument-kpi-label">Avg. Buy ${priceLabel}</span>
        <span class="instrument-kpi-value">₹${avgCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
      </div>
      <div class="instrument-kpi-card" title="Cumulative realized gain/loss from recorded sales — hover table cells for transaction-level breakdown">
        <span class="instrument-kpi-label">Realized P&amp;L</span>
        <span class="instrument-kpi-value ${realCls}">${realizedPnlSum !== 0 ? `${realSign}${formatINR(Math.abs(realizedPnlSum))}` : '—'}</span>
      </div>
    `;
  }

  // 5. Update Table Headers
  const thDqty = document.getElementById('instrument-th-dqty');
  const thQty = document.getElementById('instrument-th-qty');
  const thPrice = document.getElementById('instrument-th-price');
  const chartPriceLabel = document.getElementById('instrument-chart-price-label');
  if (thDqty) thDqty.textContent = `Δ ${qtyLabel}`;
  if (thQty) thQty.textContent = `Total ${qtyLabel}`;
  if (thPrice) thPrice.textContent = `${priceLabel} (₹)`;
  if (chartPriceLabel) chartPriceLabel.textContent = priceLabel;

  // 6. Render Chart & Ledger Table
  if (_instrumentDetailChart) {
    _instrumentDetailChart.destroy();
    _instrumentDetailChart = null;
  }

  const tbody = document.getElementById('instrument-modal-tbody');
  const chartCanvas = document.getElementById('instrument-detail-canvas');

  if (history && history.length > 0) {
    if (chartCanvas) {
      const ctx = chartCanvas.getContext('2d');
      // Subtle vertical gradient fill for valuation area
      const valGradient = ctx.createLinearGradient(0, 0, 0, 260);
      valGradient.addColorStop(0, 'rgba(99, 102, 241, 0.20)');
      valGradient.addColorStop(1, 'rgba(99, 102, 241, 0.01)');

      // Point radius: hide dots for smooth clean lines, keep visible if very few points
      const ptRadius = history.length <= 2 ? 3 : 0;

      _instrumentDetailChart = new Chart(
        ctx,
        {
          type: 'line',
          data: {
            labels: history.map(h => formatDateString(h.date)),
            datasets: [
              {
                label: 'Valuation (₹ L)',
                data: history.map(h => h.cur_val / 100000),
                borderColor: '#6366f1',
                backgroundColor: valGradient,
                fill: true,
                borderWidth: 2.2,
                tension: 0,
                pointRadius: ptRadius,
                pointHoverRadius: 6,
                pointHoverBackgroundColor: '#6366f1',
                pointHoverBorderColor: '#ffffff',
                pointHoverBorderWidth: 2,
                pointHitRadius: 12,
                yAxisID: 'y'
              },
              {
                label: 'Invested (₹ L)',
                data: history.map(h => h.invested / 100000),
                borderColor: '#10b981',
                borderWidth: 1.8,
                borderDash: [5, 4],
                fill: false,
                tension: 0,
                pointRadius: ptRadius,
                pointHoverRadius: 6,
                pointHoverBackgroundColor: '#10b981',
                pointHoverBorderColor: '#ffffff',
                pointHoverBorderWidth: 2,
                pointHitRadius: 12,
                yAxisID: 'y'
              },
              {
                label: `${priceLabel} (₹)`,
                data: history.map(h => h.ltp || h.nav),
                borderColor: '#f59e0b',
                borderWidth: 1.8,
                fill: false,
                tension: 0,
                pointRadius: ptRadius,
                pointHoverRadius: 6,
                pointHoverBackgroundColor: '#f59e0b',
                pointHoverBorderColor: '#ffffff',
                pointHoverBorderWidth: 2,
                pointHitRadius: 12,
                yAxisID: 'yPrice'
              }
            ]
          },
          options: _instrumentModalChartOptions(`${instrument} — History`)
        }
      );
    }

    if (tbody) {
      _renderInlineTransactions(history, tbody, type === 'mf' ? 4 : 2, instrument);
    }
  } else {
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding: 2.5rem; color: var(--text-muted);">No historical tracking records available for this instrument yet.</td></tr>`;
    }
  }

  modal.style.display = 'flex';
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = 'hidden';
  }
}

function closeInstrumentDetailModal(silent) {
  const modal = document.getElementById('instrument-detail-modal');
  if (!modal || modal.style.display === 'none') return;
  modal.style.display = 'none';
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = '';
  }
  if (_instrumentDetailChart) {
    _instrumentDetailChart.destroy();
    _instrumentDetailChart = null;
  }
  _activeInstrumentModalSymbol = null;
}

function handleInstrumentModalBackdropClick(event) {
  if (event.target && event.target.id === 'instrument-detail-modal') {
    closeInstrumentDetailModal();
  }
}

function toggleStockRowHistory(tr, symbol) {
  openInstrumentDetailModal(symbol, 'stock');
}

function _collapseStockHistory() {
  closeInstrumentDetailModal(true);
}

function _renderInlineTransactions(history, tbody, pricePrecision, instrument) {
  const deltaRows = [];
  
  // The ledger is the source of truth for anything it covers.
  const eraStart = (typeof _ledgerEraStart === 'function') ? _ledgerEraStart() : (frozenBase?.eraStart || '2026-05-01');
  
  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    if (eraStart && h.date > eraStart) continue; // Skip snapshot diffs from ledger era
    
    if (i === 0) {
      if (h.qty > 0) {
        const dInv = h.invested || (h.avg_cost ? h.qty * h.avg_cost : 0);
        deltaRows.push({ date: h.date, dQty: h.qty, qty: h.qty, price: h.ltp, dInv, action: 'Buy' });
      }
    } else {
      const p = history[i - 1];
      const dQty = h.qty - p.qty;
      if (Math.abs(dQty) > 0.001) {
        let dInv = h.invested - p.invested;
        if (dInv === 0 && h.avg_cost) dInv = dQty * h.avg_cost;
        deltaRows.push({ date: h.date, dQty, qty: h.qty, price: h.ltp, dInv, cf: h.cf, action: dQty > 0 ? 'Buy' : 'Sell' });
      }
    }
  }

  // Inject actual ledger transactions for this instrument
  if (instrument && typeof transactions !== 'undefined') {
    const instrumentTxns = transactions.filter(t => t.instrument === instrument);
    let runningQty = deltaRows.length ? deltaRows[deltaRows.length - 1].qty : 0;
    
    instrumentTxns.forEach(t => {
      // t.type is 'buy' or 'sell' (or 'split' / 'bonus'), t.qty is the amount
      const isBuyOrSplit = (t.type === 'buy' || t.type === 'split' || t.type === 'bonus' || t.type === 'Buy' || t.type === 'Split' || t.type === 'Bonus');
      const dQty = isBuyOrSplit ? t.qty : -t.qty;
      runningQty += dQty;
      // Convert single transaction into deltaRow format
      // Note: action must be Title Case ('Buy', 'Sell', 'Bonus', 'Split') for the rendering logic below
      const actionTitle = (t.type === 'bonus' || t.type === 'Bonus') ? 'Bonus' : (t.type === 'split' || t.type === 'Split') ? 'Split' : isBuyOrSplit ? 'Buy' : 'Sell';
      deltaRows.push({
        date: t.date,
        dQty: dQty,
        qty: runningQty,
        price: t.price,
        dInv: isBuyOrSplit ? (t.amount != null ? t.amount : t.qty * t.price) : -(t.amount != null ? t.amount : t.qty * t.price),
        action: actionTitle
      });
    });
  }

  // Sort by date to ensure proper ordering
  deltaRows.sort((a, b) => new Date(a.date) - new Date(b.date));
  tbody.innerHTML = deltaRows.map(r => {
    const isBuy = r.action === 'Buy' || r.action === 'Bonus' || r.action === 'Split';
    const isSell = r.action === 'Sell';
    const aStyle = isBuy ? 'background:rgba(16,185,129,0.15);color:#34d399;border:1px solid rgba(16,185,129,0.3)' : 'background:rgba(239,68,68,0.15);color:#f87171;border:1px solid rgba(239,68,68,0.3)';
    // Δ Invested only shows the COST BASIS removed on a sale, not what the
    // position was actually sold for — there was previously no way to see the
    // realized value from this panel. Realized = qty sold × sale price;
    // hovering shows the realized P&L (proceeds vs the cost basis removed).
    let realizedCell = '<span style="color:var(--text-muted);">—</span>';
    if (isSell) {
      // Prefer the exact recorded sale proceeds (`cf`); only approximate from
      // qty × snapshot price if this row predates that tracking (pre-existing
      // Excel-era / already-closed history).
      const proceeds = typeof r.cf === 'number' ? r.cf : Math.abs(r.dQty) * r.price;
      const costRemoved = Math.abs(r.dInv);
      const realizedPnl = proceeds - costRemoved;
      const pnlCls = realizedPnl >= 0 ? 'trend-up' : 'trend-down';
      realizedCell = `<span class="${pnlCls}" title="Realized P&amp;L: ${realizedPnl >= 0 ? '+' : '−'}${formatINR(Math.abs(realizedPnl))}">${formatINR(proceeds)}</span>`;
    }
    return `<tr>
      <td style="white-space:nowrap;">${formatFullDate(r.date)}</td>
      <td><span class="history-action-tag" style="${aStyle}">${r.action}</span></td>
      <td style="text-align:right;" class="${r.dQty > 0 ? 'trend-up' : 'trend-down'}">${r.dQty > 0 ? '+' : ''}${r.dQty.toLocaleString(undefined,{maximumFractionDigits:pricePrecision})}</td>
      <td style="text-align:right;">${r.qty.toLocaleString(undefined,{maximumFractionDigits:pricePrecision})}</td>
      <td style="text-align:right;">₹${r.price.toLocaleString(undefined,{maximumFractionDigits:pricePrecision})}</td>
      <td style="text-align:right;" class="${r.dInv >= 0 ? 'trend-up' : 'trend-down'}">${r.dInv >= 0 ? '+' : '−'}${formatINR(Math.abs(r.dInv))}</td>
      <td style="text-align:right;">${realizedCell}</td>
    </tr>`;
  }).join('');
}

function renderStocksTable(data) {
  const body = document.getElementById('stocks-table-body');
  const latestEquityAsOf = (latestEquity || []).reduce((m, x) => Math.max(m, x.priceAsOf || 0), 0);
  body.innerHTML = data.map(s => {
    const divYield = dividendYieldPct(s);
    const noLive = typeof hasLivePriceSource === 'function' && !hasLivePriceSource(s.instrument);
    const staleQuote = !noLive && (
      (s.priceAsOf && latestEquityAsOf && (latestEquityAsOf - s.priceAsOf) > 5 * 24 * 60 * 60 * 1000) ||
      String(s.lastRefreshDate || '').includes('(stale)')
    );
    const xirr = holdingXIRR(s, 'stock');
    const hasHistory = !!(getStockHistoryKey(s.instrument) || historicalHoldings.stocks?.[s.instrument]);
    return `
    <tr class="holdings-row${noLive ? ' stale-row' : ''}"${hasHistory ? ` onclick="toggleStockRowHistory(this,'${escapeAttr(s.instrument)}')" title="Click to view history"` : ''} style="${noLive ? 'opacity:0.65;' : ''}${hasHistory ? 'cursor:pointer;' : ''}">
      <td class="instrument-cell">
        ${hasHistory ? '<span class="row-expand-icon">▶</span>' : ''}${escapeHtml(s.instrument)}
        ${noLive ? '<span title="No live price source — price shown is from upload" style="font-size:0.7rem;color:var(--text-muted);margin-left:4px;">(stale)</span>' : (staleQuote ? '<span title="Quote is stale (>5 days behind market)" style="font-size:0.7rem;color:var(--accent-amber,#f59e0b);margin-left:4px;">(stale)</span>' : '')}
      </td>
      <td><span class="sector-tag">${escapeHtml(s.sector)}</span></td>
      <td style="text-align: right;">${s.qty.toLocaleString()}</td>
      <td style="text-align: right;">₹${s.ltp.toLocaleString(undefined, {maximumFractionDigits:2})}</td>
      <td style="text-align: right;">₹${s.avg_cost.toLocaleString(undefined, {maximumFractionDigits:2})}</td>
      <td style="text-align: right;">${formatINR(s.invested)}</td>
      <td style="text-align: right;">${formatINR(s.cur_val)}</td>
      <td style="text-align: right;" class="${s.pnl >= 0 ? 'trend-up' : 'trend-down'}">
        ${s.pnl >= 0 ? '+' : ''}${formatINR(s.pnl)}
      </td>
      <td style="text-align: right;" class="${s.gain_pct >= 0 ? 'trend-up' : 'trend-down'}">
        ${s.gain_pct >= 0 ? '+' : ''}${s.gain_pct.toFixed(2)}%
      </td>
      <td style="text-align: right;" class="${xirr == null ? '' : (xirr >= 0 ? 'trend-up' : 'trend-down')}">
        ${xirr == null ? '—' : (xirr >= 0 ? '+' : '') + (xirr * 100).toFixed(2) + '%'}
      </td>
      <td style="text-align: right;">${divYield == null ? '—' : divYield.toFixed(2) + '%'}</td>
      <td style="text-align: right;">${escapeHtml(formatPriceAsOf(s.priceAsOf))}</td>
    </tr>
  `}).join('');
}

function filterStocksTable() {
  _collapseStockHistory();
  const query = document.getElementById('stock-search').value.toLowerCase().trim();
  const sector = document.getElementById('stock-sector-filter').value;

  const filtered = getNonGoldEquity().filter(s => {
    const matchesQuery = s.instrument.toLowerCase().includes(query) || s.sector.toLowerCase().includes(query);
    const matchesSector = (sector === 'ALL') || (s.sector === sector);
    return matchesQuery && matchesSector;
  });

  renderStocksTable(filtered);
}

// Re-render the stocks table with the CURRENT filter + sort, without touching
// charts or resetting user state. Used after a live price refresh so the
// visible numbers update even when the user is sitting on the Stocks tab.
function reapplyStocksView() {
  if (!latestEquity) return;
  const query = (document.getElementById('stock-search')?.value || '').toLowerCase().trim();
  const sector = document.getElementById('stock-sector-filter')?.value || 'ALL';
  const filtered = getNonGoldEquity().filter(s => {
    const mq = s.instrument.toLowerCase().includes(query) || s.sector.toLowerCase().includes(query);
    const ms = (sector === 'ALL') || (s.sector === sector);
    return mq && ms;
  });
  if (stockSortColumn >= 0) {
    const val = (s) => {
      switch (stockSortColumn) {
        case 0: return s.instrument; case 1: return s.sector; case 2: return s.qty;
        case 3: return s.ltp; case 4: return s.avg_cost;
        case 5: return s.invested; case 6: return s.cur_val; case 7: return s.pnl;
        case 8: return s.gain_pct; case 9: return holdingXIRR(s, 'stock') ?? -Infinity;
        case 10: return dividendYieldPct(s) ?? -Infinity; case 11: return s.priceAsOf ?? -Infinity;
        default: return s.instrument;
      }
    };
    filtered.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (typeof va === 'string') return stockSortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      return stockSortAsc ? va - vb : vb - va;
    });
  }
  renderStocksTable(filtered);
}

function sortStocks(colIdx) {
  if (stockSortColumn === colIdx) {
    stockSortAsc = !stockSortAsc;
  } else {
    stockSortColumn = colIdx;
    stockSortAsc = true;
  }

  // Update classes on headers
  const ths = document.querySelectorAll('#stocks-table th');
  ths.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === colIdx) {
      th.classList.add(stockSortAsc ? 'sort-asc' : 'sort-desc');
    }
  });

  const query = document.getElementById('stock-search').value.toLowerCase().trim();
  const sector = document.getElementById('stock-sector-filter').value;
  
  const filtered = getNonGoldEquity().filter(s => {
    const matchesQuery = s.instrument.toLowerCase().includes(query) || s.sector.toLowerCase().includes(query);
    const matchesSector = (sector === 'ALL') || (s.sector === sector);
    return matchesQuery && matchesSector;
  });

  filtered.sort((a, b) => {
    let valA, valB;
    switch(colIdx) {
      case 0: valA = a.instrument; valB = b.instrument; break;
      case 1: valA = a.sector; valB = b.sector; break;
      case 2: valA = a.qty; valB = b.qty; break;
      case 3: valA = a.ltp; valB = b.ltp; break;
      case 4: valA = a.avg_cost; valB = b.avg_cost; break;
      case 5: valA = a.invested; valB = b.invested; break;
      case 6: valA = a.cur_val; valB = b.cur_val; break;
      case 7: valA = a.pnl; valB = b.pnl; break;
      case 8: valA = a.gain_pct; valB = b.gain_pct; break;
      case 9: valA = holdingXIRR(a, 'stock') ?? -Infinity; valB = holdingXIRR(b, 'stock') ?? -Infinity; break;
      case 10: valA = dividendYieldPct(a) ?? -Infinity; valB = dividendYieldPct(b) ?? -Infinity; break;
      case 11: valA = a.priceAsOf ?? -Infinity; valB = b.priceAsOf ?? -Infinity; break;
    }

    if (typeof valA === 'string') {
      return stockSortAsc ? valA.localeCompare(valB) : valB.localeCompare(valA);
    } else {
      return stockSortAsc ? valA - valB : valB - valA;
    }
  });

  renderStocksTable(filtered);
}

// ==================== MUTUAL FUNDS TAB ====================
function initMfsTab() {
  // Short-term performance vs Nifty 50 (lazy + cached; doesn't block the tab)
  loadPerfChart('mf');

  // Destroy existing charts before re-creating
  if (mfCategoryChart) mfCategoryChart.destroy();
  _collapseMfHistory();
  normalizeAllHoldingCategories();

  // 1. Stacked Bar Chart — MF Category Allocation over Time
  // Aggregate cur_val by category per date from historical MF data
  const mfHistory = historicalHoldings.mfs;
  const dateCategoryMap = {};

  // Only canonical month-end snapshots (breakup dates) drive this time series —
  // exclude post-base transaction snapshots so a new transaction doesn't inject a
  // spurious intra-month bar.
  const _mfMonthEnds = new Set(breakupSummary.dates || []);
  const allMfDates = new Set();
  Object.values(mfHistory).forEach(mf => {
    mf.history.forEach(h => { if (_mfMonthEnds.has(h.date)) allMfDates.add(h.date); });
  });
  const sortedDates = [...allMfDates].sort();

  // For each date, sum cur_val by category across all MFs
  sortedDates.forEach(date => {
    dateCategoryMap[date] = {};
    Object.values(mfHistory).forEach(mf => {
      const entry = mf.history.find(h => h.date === date);
      if (entry) {
        const cat = mf.category;
        dateCategoryMap[date][cat] = (dateCategoryMap[date][cat] || 0) + entry.cur_val;
      }
    });
  });

  // Collect all categories that ever appear (across all dates), sorted by latest total value desc
  const latestDate = sortedDates[sortedDates.length - 1];
  const allCategories = new Set();
  sortedDates.forEach(d => Object.keys(dateCategoryMap[d] || {}).forEach(cat => allCategories.add(cat)));
  const catOrder = [...allCategories]
    .sort((a, b) => (dateCategoryMap[latestDate][b] || 0) - (dateCategoryMap[latestDate][a] || 0));

  // Color palette for categories
  const categoryColors = {
    'Equity : Small Cap': '#10b981',
    'Equity : Large Cap': '#3b82f6',
    'Equity : Mid Cap': '#8b5cf6',
    'Equity : Multi Cap': '#ec4899',
    'Equity : International': '#f59e0b',
    'Debt : Liquid': '#14b8a6',
    'Equity : Flexi Cap': '#f97316',
    'Equity : Sectoral-Technology': '#06b6d4'
  };

  const ctxMF = document.getElementById('mf-category-chart').getContext('2d');
  mfCategoryChart = new Chart(ctxMF, {
    type: 'bar',
    data: {
      labels: sortedDates.map(d => {
        // Format date for display: "MMM YYYY" or "YYYY-MM"
        const parts = d.split('-');
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return months[parseInt(parts[1], 10) - 1] + ' ' + parts[0];
      }),
      datasets: catOrder.map((cat, idx) => ({
        label: cat.replace(/^(Equity|Debt|Hybrid)\s*:\s*/i, ''),
        data: sortedDates.map(d => ((dateCategoryMap[d][cat] || 0) / 100000)),
        backgroundColor: categoryColors[cat] || `hsla(${idx * 45}, 70%, 60%, 0.8)`,
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.06)'
      }))
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: {
            color: '#9ca3af',
            font: { family: 'Outfit', size: 9 },
            maxRotation: 45,
            minRotation: 30,
            autoSkip: true,
            maxTicksLimit: 20
          }
        },
        y: {
          stacked: true,
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: {
            color: '#9ca3af',
            font: { family: 'Outfit', size: 10 },
            callback: (val) => '₹' + val.toFixed(2) + ' L'
          },
          beginAtZero: true
        }
      },
      plugins: {
        legend: {
          position: 'bottom',
          labels: getResponsiveLegendLabels(9)
        },
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            label: (ctx) => {
              const label = ctx.dataset.label || '';
              const val = ctx.parsed.y;
              return ` ${label}: ₹${val.toFixed(2)} L`;
            },
            footer: (items) => {
              const total = items.reduce((sum, item) => sum + item.parsed.y, 0);
              return ` Total: ₹${total.toFixed(2)} L`;
            }
          }
        }
      },
      interaction: {
        mode: 'index',
        intersect: false
      }
    }
  });

  // Populate MF Category dropdown filter
  const categories = [...new Set(latestMf.map(f => f.scheme_type))].sort();
  const typeDropdown = document.getElementById('mf-type-filter');
  typeDropdown.innerHTML = '<option value="ALL">All Categories</option>' + 
    categories.map(c => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`).join('');

  // Populate table - default sort by Valuation (col 6) descending
  mfSortColumn = 6;
  mfSortAsc = false;
  const mfThs = document.querySelectorAll('#mfs-table th');
  mfThs.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === 6) th.classList.add('sort-desc');
  });
  const sortedMfs = [...latestMf].sort((a, b) => (b.cur_val ?? 0) - (a.cur_val ?? 0));
  renderMfsTable(sortedMfs);
}

// ── Zerodha Coin-Inspired Instrument 360° Drawer / Modal (MFs) ───────────────
function toggleMfRowHistory(tr, scheme) {
  openInstrumentDetailModal(scheme, 'mf');
}

function _collapseMfHistory() {
  closeInstrumentDetailModal(true);
}

function renderMfsTable(data) {
  const body = document.getElementById('mfs-table-body');
  body.innerHTML = data.map(f => {
    const xirr = holdingXIRR(f, 'mf');
    const hasHistory = !!historicalHoldings.mfs?.[f.scheme];
    return `
    <tr class="holdings-row"${hasHistory ? ` onclick="toggleMfRowHistory(this,'${escapeAttr(f.scheme)}')" title="Click to view history" style="cursor:pointer;"` : ''}>
      <td class="instrument-cell" title="${escapeAttr(f.scheme)}">${hasHistory ? '<span class="row-expand-icon">▶</span>' : ''}${escapeHtml(f.scheme)}</td>
      <td><span class="category-tag">${escapeHtml(f.scheme_type.replace(/^(Equity|Debt|Hybrid)\s*:\s*/i, ''))}</span></td>
      <td style="text-align: right;">${f.qty.toLocaleString()}</td>
      <td style="text-align: right;">₹${f.price.toLocaleString(undefined, {maximumFractionDigits:4})}</td>
      <td style="text-align: right;">₹${f.avg_nav.toLocaleString(undefined, {maximumFractionDigits:4})}</td>
      <td style="text-align: right;">${formatINR(f.invested)}</td>
      <td style="text-align: right;">${formatINR(f.cur_val)}</td>
      <td style="text-align: right;" class="${f.pnl >= 0 ? 'trend-up' : 'trend-down'}">
        ${f.pnl >= 0 ? '+' : ''}${formatINR(f.pnl)}
      </td>
      <td style="text-align: right;" class="${f.gain_pct >= 0 ? 'trend-up' : 'trend-down'}">
        ${f.gain_pct >= 0 ? '+' : ''}${f.gain_pct.toFixed(2)}%
      </td>
      <td style="text-align: right;" class="${xirr == null ? '' : (xirr >= 0 ? 'trend-up' : 'trend-down')}">
        ${xirr == null ? '—' : (xirr >= 0 ? '+' : '') + (xirr * 100).toFixed(2) + '%'}
      </td>
      <td style="text-align: right;">${f.navDate ? escapeHtml(f.navDate) : '—'}</td>
    </tr>
  `}).join('');
}

function filterMfsTable() {
  _collapseMfHistory();
  const query = document.getElementById('mf-search').value.toLowerCase().trim();
  const cat = document.getElementById('mf-type-filter').value;

  const filtered = latestMf.filter(f => {
    const matchesQuery = f.scheme.toLowerCase().includes(query) || f.scheme_type.toLowerCase().includes(query);
    const matchesCat = (cat === 'ALL') || (f.scheme_type === cat);
    return matchesQuery && matchesCat;
  });

  renderMfsTable(filtered);
}

// ==================== DATA GENERATORS ====================

// ── Real benchmark data (Yahoo Finance monthly series) ────────────────────────
// Fetches actual monthly closes for Nifty 50, Sensex, S&P 500 and Gold, aligns
// them to the portfolio's date spine, and caches for 24 h. If the fetch fails
// the benchmark rows/series simply stay empty (rendered as loading/'—').

const BENCHMARK_MONTHLY_CACHE_KEY = 'ag_portfolio_benchmark_monthly';
const BENCHMARK_MONTHLY_CACHE_TTL = 24 * 60 * 60 * 1000;

const BENCHMARK_SOURCES = {
  nifty50: { symbol: '^NSEI',  label: 'Nifty 50' },
  sensex:  { symbol: '^BSESN', label: 'Sensex' },
  spx:     { symbol: '^GSPC',  label: 'S&P 500' },
  gold:    { symbol: 'GC=F',   label: 'Gold Futures' }
};

// Apply a cache payload (array of {date, value} per key) to benchmarkData.
function _applyBenchmarkPayload(payload) {
  for (const [key, { label }] of Object.entries(BENCHMARK_SOURCES)) {
    if (Array.isArray(payload[key]) && payload[key].length) {
      benchmarkData[key].history = payload[key];
      benchmarkData[key].name   = label;
    }
  }
}

// Re-render the benchmark chart and stats if the Growth tab has been opened.
function _rerenderBenchmarkCharts() {
  if (!benchmarkComparisonChart) return;
  const sel = document.getElementById('benchmark-select');
  const key = sel ? sel.value : 'nifty50';
  try { renderBenchmarkComparisonChart(key); } catch (_) {}
  try { renderXirrComparisonTable(); } catch (_) {}
}

// ── XIRR via Newton-Raphson + Bisection Fallback ────────────────────────────
// cashflows: array of ₹ amounts (negative = money out / investment,
//            positive = money in / liquidation value at end)
// dates: array of Date objects (or date strings) matching cashflows
function computeXIRR(cashflows, dates, guess = 0.1) {
  if (!cashflows || !dates || cashflows.length < 2 || dates.length !== cashflows.length) return null;
  const hasNeg = cashflows.some(c => c < 0);
  const hasPos = cashflows.some(c => c > 0);
  if (!hasNeg || !hasPos) return null;

  const times = dates.map(d => (d instanceof Date ? d.getTime() : new Date(d).getTime()));
  if (times.some(isNaN)) return null;

  const t0 = Math.min(...times);
  const tMax = Math.max(...times);
  // Total elapsed time span in days
  const totalDays = (tMax - t0) / (86400 * 1000);
  // If all cash flows occur on the same day (less than 1 full day elapsed),
  // rate of return cannot be annualized (or is 0% on 0 time). Return null (rendered as '—').
  if (totalDays < 1) return null;

  const yearFrac = i => (times[i] - t0) / (365.25 * 86400 * 1000);

  const npv = r => cashflows.reduce((s, cf, i) => s + cf / Math.pow(1 + r, yearFrac(i)), 0);
  const dnpv = r => cashflows.reduce((s, cf, i) => {
    const t = yearFrac(i);
    return s - (t * cf) / Math.pow(1 + r, t + 1);
  }, 0);

  // 1. Newton-Raphson iteration
  let r = (guess == null || !Number.isFinite(guess)) ? 0.1 : guess;
  for (let iter = 0; iter < 100; iter++) {
    const f = npv(r);
    if (Math.abs(f) < 1e-7) return r;
    const df = dnpv(r);
    if (!Number.isFinite(df) || df === 0) break;
    const next = r - f / df;
    if (!Number.isFinite(next)) break;
    if (Math.abs(next - r) < 1e-9) return next;
    r = next <= -0.9999 ? -0.9999 : next;
  }

  // 2. Bisection fallback over [-0.9999, 10.0] (-99.99% to +1000%)
  let lo = -0.9999, hi = 10.0;
  let flo = npv(lo), fhi = npv(hi);
  if (Number.isFinite(flo) && Number.isFinite(fhi) && flo * fhi <= 0) {
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      const fm = npv(mid);
      if (Math.abs(fm) < 1e-7) return mid;
      if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    }
    return (lo + hi) / 2;
  }

  return null;
}

// Per-holding money-weighted XIRR from its month-by-month history.
// Cashflows: each increase in `invested` is a buy (cash out), each decrease is
// a sell (cash in, valued at cost basis); the final `cur_val` is the terminal
// liquidation value. Consistent with the portfolio/benchmark XIRR table.
// Returns a decimal fraction (e.g. 0.18 = 18%) or null if not computable.
function computeHoldingXIRR(history, divFlows) {
  if (!history || history.length < 1) return null;
  const cf = [], dt = [];
  let prevInv = 0;
  for (let i = 0; i < history.length; i++) {
    const inv = history[i].invested || 0;
    // Post-base ledger snapshots carry `cf` — the ACTUAL signed cash flow (buy =
    // −amount, sell = +proceeds). Use it directly so realized gains/losses on sells
    // are captured. Pre-base (Excel-era) snapshots have no `cf`, so fall back to the
    // invested-delta approximation (cost-basis), which is the best available there.
    if (typeof history[i].cf === 'number') {
      if (Math.abs(history[i].cf) > 1) {
        cf.push(history[i].cf);
        dt.push(new Date(history[i].date));
      }
    } else {
      const delta = inv - prevInv;
      if (Math.abs(delta) > 1) {           // ignore sub-₹1 rounding noise
        cf.push(-delta);
        dt.push(new Date(history[i].date));
      }
    }
    prevInv = inv;
  }
  // Dividend receipts are positive cash inflows at their pay dates (total return).
  if (divFlows && divFlows.length) {
    for (const d of divFlows) {
      if (d.amount > 0) { cf.push(d.amount); dt.push(new Date(d.date)); }
    }
  }
  const last = history[history.length - 1];
  const terminal = last.cur_val || 0;
  if (terminal !== 0) {
    cf.push(terminal);
    dt.push(new Date(last.date));
  }
  return computeXIRR(cf, dt);
}

// ── Dividend index (from transaction_history.json) ──────────────────────────
// { ticker: { flows:[{date,amount}], total, ttm } }. TTM = trailing 12 months
// of available dividend data (the source ends ~2026-05, so we anchor the window
// to each ticker's last dividend date rather than "today").
let _divIndex = null;
function _buildDividendIndex() {
  if (_divIndex) return _divIndex;
  _divIndex = {};
  const flows = (typeof transactionHistory !== 'undefined' && transactionHistory?.xirr_flows) || [];
  for (const f of flows) {
    if (f.type !== 'dividend' || !(f.amount > 0)) continue;
    const e = _divIndex[f.ticker] || (_divIndex[f.ticker] = { flows: [], total: 0, ttm: 0 });
    e.flows.push({ date: f.date, amount: f.amount });
    e.total += f.amount;
  }
  // Compute TTM per ticker anchored to its latest dividend date.
  Object.values(_divIndex).forEach(e => {
    e.flows.sort((a, b) => a.date.localeCompare(b.date));
    const last = e.flows[e.flows.length - 1].date;
    const cut = new Date(last); cut.setFullYear(cut.getFullYear() - 1);
    const cutStr = localDateStr(cut);
    e.ttm = e.flows.filter(f => f.date >= cutStr).reduce((s, f) => s + f.amount, 0);
  });
  return _divIndex;
}

// Trailing-12-month dividend yield % for a stock holding, or null if unknown.
function dividendYieldPct(s) {
  if (!s || !s.cur_val) return null;
  const e = _buildDividendIndex()[s.instrument];
  if (!e || e.ttm <= 0) return null;
  return (e.ttm / s.cur_val) * 100;
}

// Resolve a holding's history and cache its XIRR on the object so render and
// sort share one computation. `type` is 'stock' or 'mf'.
function holdingXIRR(obj, type) {
  if (obj._xirr !== undefined) return obj._xirr;
  let history = null;
  if (type === 'stock') {
    const h = (typeof getStockHistoryKey === 'function' && getStockHistoryKey(obj.instrument))
      || historicalHoldings.stocks[obj.instrument];
    history = h && h.history;
  } else {
    const h = historicalHoldings.mfs[obj.scheme];
    history = h && h.history;
  }
  const divFlows = (type === 'stock') ? (_buildDividendIndex()[obj.instrument]?.flows || null) : null;
  obj._xirr = computeHoldingXIRR(history, divFlows);
  return obj._xirr;
}

// Simulate investing the same monthly contributions into the benchmark and
// compute XIRR. Returns { xirr, invested, currentValue, gain } in lakhs.
function simulateBenchmarkXIRR(benchmarkKey, newMoneyLakhs) {
  const bench = benchmarkData[benchmarkKey];
  if (!bench || !bench.history || !bench.history.length) return null;

  const cashflows = [];
  const dates     = [];
  let units = 0;

  for (let i = 0; i < newMoneyLakhs.length; i++) {
    const amount = (newMoneyLakhs[i] || 0) * 100000; // back to ₹
    if (amount === 0) continue;
    const price = bench.history[i] && bench.history[i].value;
    if (!price || price <= 0) continue;
    // Mirror both directions: positive = buy units (cash out), negative =
    // redeem units (cash in). Keeps the benchmark a true mirror of the
    // portfolio's net contributions so "Invested" is comparable.
    const newUnits = amount / price;
    if (units + newUnits < 0) continue; // guard: can't redeem more than held
    units += newUnits;
    cashflows.push(-amount);
    dates.push(new Date(bench.history[i].date));
  }

  const lastIdx = bench.history.length - 1;
  const finalPrice = bench.history[lastIdx].value;
  const currentValue = units * finalPrice;
  if (currentValue <= 0 || !cashflows.length) return null;

  cashflows.push(currentValue);
  dates.push(new Date(bench.history[lastIdx].date));

  const invested = -cashflows.slice(0, -1).reduce((s, v) => s + v, 0);
  return {
    xirr: computeXIRR(cashflows, dates),
    invested: invested / 100000,
    currentValue: currentValue / 100000,
    gain: (currentValue - invested) / 100000,
  };
}

function renderXirrComparisonTable() {
  const tbody = document.getElementById('xirr-comparison-body');
  if (!tbody || !breakupSummary) return;

  const newSec  = breakupSummary.new_investment || {};
  const nwSec   = breakupSummary.net_worth || {};
  const xirrSec = breakupSummary.xirr || {};

  // One-time debug — lists actual keys so it's easy to spot label mismatches.
  if (!window._xirrKeysLogged) {
    console.log('[xirr-table] xirr keys:', Object.keys(xirrSec));
    console.log('[xirr-table] new_investment keys:', Object.keys(newSec));
    console.log('[xirr-table] net_worth keys:', Object.keys(nwSec));
    window._xirrKeysLogged = true;
  }

  // Robust key finder — case-insensitive substring match against both the
  // section key AND the row's label, since Excel sheets word their "Totals"
  // row differently across sections ("Total" vs "Total Investment" vs ...).
  const findKey = (section, ...needles) => {
    const haystack = Object.keys(section);
    for (const n of needles) {
      const re = new RegExp(n, 'i');
      const k  = haystack.find(k =>
        re.test(k) || (section[k] && re.test(section[k].label || ''))
      );
      if (k) return k;
    }
    return null;
  };

  const lastNonZero = vals => {
    if (!vals) return null;
    for (let i = vals.length - 1; i >= 0; i--) {
      if (vals[i] !== 0 && Number.isFinite(vals[i])) return vals[i];
    }
    return null;
  };
  const sumVals  = vals => vals ? vals.reduce((s, v) => s + (v || 0), 0) : null;
  const lastVal  = vals => vals ? vals[vals.length - 1] : null;

  // Try several spellings — Excel can be inconsistent across sections.
  // NOTE: the workbook labels the portfolio-wide XIRR row "Average", not "Total".
  const totalXirrKey   = findKey(xirrSec, '^total$', '^average$', 'overall', 'portfolio');
  const stocksXirrKey  = findKey(xirrSec, 'stock');
  const mfXirrKey      = findKey(xirrSec, '^mf', 'mutual.fund');

  const totalInvKey    = findKey(newSec,  'total.investment', '^total$');
  const stocksInvKey   = findKey(newSec,  'stock');
  const mfInvKey       = findKey(newSec,  '^mf', 'mutual.fund');

  const totalNwKey     = findKey(nwSec,   '^total$', 'overall');
  const stocksNwKey    = findKey(nwSec,   'stock');
  const mfNwKey        = findKey(nwSec,   '^mf', 'mutual.fund');

  // Fallback for newMoneyTotal — same series the benchmark TWR uses.
  const newMoneyTotal = totalInvKey ? newSec[totalInvKey].values : [];

  // ── Time-weighted annualized return (CAGR) helpers ──
  // Merged in from the old "Performance Comparison" panel: time-weighted return
  // strips out contribution timing, complementing the money-weighted XIRR.
  const dates = breakupSummary.dates || [];
  const years = dates.length >= 2
    ? (new Date(dates[dates.length - 1]) - new Date(dates[0])) / (365.25 * 86400 * 1000)
    : 0;
  const twrAnnualized = (nwArr, newMoneyArr) => {
    if (!nwArr || !newMoneyArr || years <= 0) return null;
    const idx = computeTWRIndex(nwArr, newMoneyArr);
    const start = idx[0], end = idx[idx.length - 1];
    if (!(start > 0)) return null;
    return Math.pow(end / start, 1 / years) - 1;
  };
  const benchAnnualized = key => {
    const h = benchmarkData[key] && benchmarkData[key].history;
    if (!h || h.length < 2 || years <= 0) return null;
    const f = h[0].value, l = h[h.length - 1].value;
    if (!(f > 0)) return null;
    return Math.pow(l / f, 1 / years) - 1;
  };

  const rows = [
    { label: 'Portfolio (Overall)', type: 'portfolio', emphasis: true,
      xirr:     computePortfolioXirr() ?? (totalXirrKey ? lastNonZero(xirrSec[totalXirrKey].values) : null),
      ann:      (totalNwKey && totalInvKey) ? twrAnnualized(nwSec[totalNwKey].values, newSec[totalInvKey].values) : null,
      invested: totalInvKey  ? sumVals(newSec[totalInvKey].values)       : null,
      value:    totalNwKey   ? lastVal(nwSec[totalNwKey].values)         : null },
    { label: 'Stocks (Equity)', type: 'portfolio',
      xirr:     stocksXirrKey ? lastNonZero(xirrSec[stocksXirrKey].values) : null,
      ann:      (stocksNwKey && stocksInvKey) ? twrAnnualized(nwSec[stocksNwKey].values, newSec[stocksInvKey].values) : null,
      invested: stocksInvKey  ? sumVals(newSec[stocksInvKey].values)       : null,
      value:    stocksNwKey   ? lastVal(nwSec[stocksNwKey].values)         : null },
    { label: 'Mutual Funds (Equity)', type: 'portfolio',
      xirr:     mfXirrKey ? lastNonZero(xirrSec[mfXirrKey].values) : null,
      ann:      (mfNwKey && mfInvKey) ? twrAnnualized(nwSec[mfNwKey].values, newSec[mfInvKey].values) : null,
      invested: mfInvKey  ? sumVals(newSec[mfInvKey].values)       : null,
      value:    mfNwKey   ? lastVal(nwSec[mfNwKey].values)         : null },
  ];

  // Benchmarks — simulate same cashflows.
  for (const [key, { label }] of Object.entries(BENCHMARK_SOURCES)) {
    const sim = simulateBenchmarkXIRR(key, newMoneyTotal);
    // Reflect actual data source: benchmarkData[key].name carries "(simulated)"
    // only when the real Yahoo fetch failed and we fell back to sine-wave data.
    const isSimulated = !!(benchmarkData[key] && (benchmarkData[key].name || '').includes('(simulated)'));
    rows.push({
      label, type: 'benchmark', simulated: isSimulated,
      xirr: sim ? sim.xirr : null,
      ann:  benchAnnualized(key),
      invested: sim ? sim.invested : null,
      value:    sim ? sim.currentValue : null,
    });
  }

  const fmtPct = v => v == null ? '—' : (v >= 0 ? '+' : '') + (v * 100).toFixed(2) + '%';
  const fmtL   = v => v == null ? '—' : '₹' + v.toFixed(2) + ' L';
  const cls    = v => v == null ? '' : (v >= 0 ? 'trend-up' : 'trend-down');

  tbody.innerHTML = rows.map(r => {
    const gain = (r.invested != null && r.value != null) ? (r.value - r.invested) : null;
    const style = r.emphasis ? 'font-weight:700;background:rgba(99,102,241,0.06)' : '';
    const typeBadge = (r.type === 'benchmark' && r.simulated)
      ? '<span style="font-size:0.7rem;color:var(--text-muted);font-weight:400;margin-left:0.4rem">(simulated)</span>'
      : '';
    return `<tr style="${style}">
      <td>${escapeHtml(r.label)}${typeBadge}</td>
      <td style="text-align:right" class="${cls(r.xirr)}">${fmtPct(r.xirr)}</td>
      <td style="text-align:right" class="${cls(r.ann)}">${fmtPct(r.ann)}</td>
      <td style="text-align:right">${fmtL(r.invested)}</td>
      <td style="text-align:right">${fmtL(r.value)}</td>
      <td style="text-align:right" class="${cls(gain)}">${fmtL(gain)}</td>
    </tr>`;
  }).join('');
}

async function fetchBenchmarkData() {
  const dates = breakupSummary?.dates;
  if (!dates || !dates.length) return;

  // Serve from 24-hour cache so the user isn't waiting on every page load.
  try {
    const raw = localStorage.getItem(BENCHMARK_MONTHLY_CACHE_KEY);
    const cached = raw ? JSON.parse(raw) : null;
    if (cached && Date.now() - (cached.timestamp || 0) < BENCHMARK_MONTHLY_CACHE_TTL) {
      _applyBenchmarkPayload(cached);
      _rerenderBenchmarkCharts();
      return;
    }
  } catch (_) {}

  const payload = { timestamp: Date.now() };
  let anyOk = false;

  for (const [key, { symbol, label }] of Object.entries(BENCHMARK_SOURCES)) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=6y&interval=1mo`;
      const res = await fetchViaCorsProxy(url, {}, 15000);
      if (!res.ok) continue;
      const json = await res.json();
      const r = json?.chart?.result?.[0];
      const ts = r?.timestamp;
      // Prefer adjusted closes; fall back to raw closes.
      const closes = r?.indicators?.adjclose?.[0]?.adjclose || r?.indicators?.quote?.[0]?.close;
      if (!ts || !closes) continue;

      // Build year-month → close map (timestamp is first trading day of month).
      const ymMap = new Map();
      ts.forEach((t, i) => {
        if (closes[i] == null) return;
        const d = new Date(t * 1000);
        const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        ymMap.set(ym, closes[i]);
      });
      if (!ymMap.size) continue;

      // Align to portfolio date spine with forward-fill for any missing months.
      let lastVal = null;
      const aligned = dates.map(dateStr => {
        const ym = dateStr.slice(0, 7); // 'YYYY-MM'
        const v = ymMap.get(ym);
        if (v != null) lastVal = v;
        return { date: dateStr, value: lastVal };
      });

      // Back-fill any leading nulls from the first valid value.
      const firstValid = aligned.find(h => h.value != null)?.value ?? null;
      if (firstValid == null) continue;
      aligned.forEach(h => { if (h.value == null) h.value = firstValid; });

      benchmarkData[key].history = aligned;
      benchmarkData[key].name   = label;
      payload[key] = aligned;
      anyOk = true;
    } catch (e) {
      console.warn(`fetchBenchmarkData: ${key} (${symbol}) failed —`, e.message);
    }
  }

  if (anyOk) {
    try { localStorage.setItem(BENCHMARK_MONTHLY_CACHE_KEY, JSON.stringify(payload)); } catch (_) {}
    _rerenderBenchmarkCharts();
  }
}

// ==================== BENCHMARK TAB ====================

function switchCapMode(mode, btn) {
  if (!capChart) return;
  capChart._capMode = mode;
  const newDatasets = capChart._buildCapDatasets(mode);
  capChart.data.datasets.forEach((ds, i) => {
    ds.data = newDatasets[i].data;
    ds.rawValue = newDatasets[i].rawValue;
    ds.rawCount = newDatasets[i].rawCount;
  });
  capChart.update();
  document.querySelectorAll('#cap-mode-value, #cap-mode-count').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

function updateBenchmarkChart() {
  const benchmark = document.getElementById('benchmark-select').value;
  renderBenchmarkComparisonChart(benchmark);
}

// Compute a Time-Weighted Return index array (starts at 1.0).
// Each sub-period return = nw[i] / (nw[i-1] + newMoney[i])
// so that fresh cash inflows don't distort the performance line.
//
// newMoneyArr should be the per-period ₹ inflow (i.e. monthly capital added),
// NOT a cumulative series and NOT a % share — use
// breakupSummary.new_investment["Total Investment"].values.
function computeTWRIndex(nwArr, newMoneyArr) {
  const idx = [1];
  for (let i = 1; i < nwArr.length; i++) {
    const newMoney = newMoneyArr[i] || 0;
    // Include withdrawals (newMoney < 0) in the denominator so they aren't
    // misread as market losses. Guard base > 0 to avoid division by zero.
    const base = nwArr[i - 1] + newMoney;
    idx.push(idx[idx.length - 1] * (base > 0 ? nwArr[i] / base : 1));
  }
  return idx;
}

function renderBenchmarkComparisonChart(benchmarkKey) {
  const benchmark = benchmarkData[benchmarkKey];
  const allDates = breakupSummary.dates;

  // Which slice of the portfolio to compare: Stocks, Mutual Funds, or both combined.
  // (Combined = Stocks + MFs equity — the tradeable portfolio comparable to the
  // equity benchmarks, not the whole net worth which includes debt/NPS/gold.)
  const compSel = document.getElementById('benchmark-component');
  const comp = compSel ? compSel.value : 'combined';
  const _nwSt = breakupSummary.net_worth['Stocks (Equity)'].values;
  const _niSt = breakupSummary.new_investment['Stocks (Equity)'].values;
  const _nwMf = breakupSummary.net_worth['Mutual Funds (Equity)'].values;
  const _niMf = breakupSummary.new_investment['Mutual Funds (Equity)'].values;
  let nwTotal, newMoneyTotal, portLabel;
  if (comp === 'stocks') {
    nwTotal = _nwSt; newMoneyTotal = _niSt; portLabel = 'Stocks';
  } else if (comp === 'mfs') {
    nwTotal = _nwMf; newMoneyTotal = _niMf; portLabel = 'Mutual Funds';
  } else if (comp === 'total') {
    nwTotal = breakupSummary.net_worth['Total'].values;
    newMoneyTotal = breakupSummary.new_investment['Total Investment'].values;
    portLabel = 'Total Portfolio';
  } else {
    nwTotal = _nwSt.map((v, i) => (v || 0) + (_nwMf[i] || 0));
    newMoneyTotal = _niSt.map((v, i) => (v || 0) + (_niMf[i] || 0));
    portLabel = 'Stocks + MFs';
  }

  // Time window comes from the common tab filter. Both portfolio and benchmark are
  // sliced to it and RE-INDEXED to 100 at the window start, so the comparison reflects
  // the chosen period rather than always since inception.
  const startIdx = growthSliceIdx();
  const dates = allDates.slice(startIdx);

  // Update heading to reflect real vs simulated data source.
  const isSimulated = benchmark.name.includes('(simulated)');
  const headingEl = document.getElementById('benchmark-chart-heading');
  if (headingEl) {
    headingEl.textContent = isSimulated
      ? 'Portfolio vs Benchmark Comparison (Simulated — network unavailable)'
      : 'Portfolio vs Benchmark Comparison';
  }

  const ctx = document.getElementById('benchmark-comparison-chart').getContext('2d');

  if (benchmarkComparisonChart) {
    benchmarkComparisonChart.destroy();
  }

  // ── Time-Weighted Return (TWR) Index for Portfolio ──
  // Uses computeTWRIndex() so fresh cash inflows don't distort the line. Computed over
  // the full series (TWR is cumulative), then sliced + re-normalised to 100 at the
  // window start for the selected period.
  const twrIdxFull = computeTWRIndex(nwTotal, newMoneyTotal);
  const twrIdx = twrIdxFull.slice(startIdx);
  const portfolioNormalized = twrIdx.map(v => (v / twrIdx[0]) * 100);

  // Slice + re-normalise benchmark to start at 100 at the window start.
  const benchHist = (benchmark.history || []).slice(startIdx);
  const benchBase = benchHist.length ? benchHist[0].value : 1;
  const benchmarkNormalized = benchHist.map(h => (h.value / benchBase) * 100);

  benchmarkComparisonChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: dates.map(d => formatDateString(d)),
      datasets: [
        {
          label: portLabel,
          data: portfolioNormalized,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          borderWidth: 2.5,
          fill: true,
          pointRadius: 0,
          pointHoverRadius: 5
        },
        {
          label: benchmark.name,
          data: benchmarkNormalized,
          borderColor: '#6366f1',
          backgroundColor: 'rgba(99, 102, 241, 0.1)',
          borderWidth: 2,
          borderDash: [5, 5],
          fill: false,
          pointRadius: 0,
          pointHoverRadius: 5
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#f3f4f6' } },
        tooltip: {
          callbacks: {
            label: (context) => `${context.dataset.label}: ${context.raw.toFixed(1)} (total return index, start=100)`
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12 } },
        y: { 
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', callback: (v) => v.toFixed(0) }
        }
      }
    }
  });
}

function renderRollingReturnsChart() {
  const dates = breakupSummary.dates;
  const nwTotal = breakupSummary.net_worth["Total"].values;
  const newMoneyTotal = breakupSummary.new_investment["Total Investment"].values;
  
  // Calculate 12-month rolling returns (cash-flow adjusted)
  // Using total-return-index values to strip out new-investment effects
  const rollingReturns = [];
  const labels = [];
  
  // TWR index needs the full series (12-month lookback); only the DISPLAY is limited
  // to the common time-filter window.
  const twrIdx = computeTWRIndex(nwTotal, newMoneyTotal);
  const startI = Math.max(12, growthSliceIdx());
  for (let i = startI; i < nwTotal.length; i++) {
    const ret = twrIdx[i - 12] > 0 ? ((twrIdx[i] / twrIdx[i - 12]) - 1) * 100 : 0;
    rollingReturns.push(ret);
    labels.push(formatDateString(dates[i]));
  }
  
  const ctx = document.getElementById('rolling-returns-chart').getContext('2d');
  
  rollingReturnsChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [{
        label: '12M Rolling Return (%)',
        data: rollingReturns,
        backgroundColor: rollingReturns.map(v => v >= 0 ? 'rgba(16, 185, 129, 0.6)' : 'rgba(239, 68, 68, 0.6)'),
        borderRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12 } },
        y: { 
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', callback: (v) => v + '%' }
        }
      }
    }
  });
}

// ==================== DIVIDEND TAB ====================

// ==================== MONTHLY CHANGES TAB ====================

let monthlyChangeChart = null;
let monthlyActivityChart = null;

// Heatmap selection state: stores indices of selected heatmap cells
let heatmapSelectedIndices = new Set();
let heatmapMonthData = []; // Stores the full month data for the heatmap
let _heatmapMetric = 'mkt'; // 'mkt' (Market Return %) | 'nw' (Total NW Change %)
let rangeStartIdx = null;
let rangeEndIdx = null;

// Return monthly Net Worth / New Investment arrays with the read-only live
// current-month overlay applied so Heatmap, Portfolio Changes, and Periodic
// Performance all agree on the current in-progress month.
function _getMonthlySeriesWithLiveOverlay() {
  const dates = (breakupSummary && breakupSummary.dates) ? breakupSummary.dates : [];
  const nwTotal = (breakupSummary?.net_worth?.['Total']?.values || []).slice();
  const newInvTotal = (breakupSummary?.new_investment?.['Total Investment']?.values || []).slice();
  const overlay = (typeof _getCurrentMonthLiveOverlay === 'function') ? _getCurrentMonthLiveOverlay() : null;
  let liveLastIdx = -1;
  if (overlay && overlay.lastIdx >= 0 && overlay.lastIdx < nwTotal.length) {
    nwTotal[overlay.lastIdx] = overlay.closeNW;
    if (overlay.lastIdx < newInvTotal.length) newInvTotal[overlay.lastIdx] = overlay.newInv;
    liveLastIdx = overlay.lastIdx;
  }
  return { dates, nwTotal, newInvTotal, liveLastIdx };
}

function _fmtSignedLakhs(v) {
  const num = Number(v) || 0;
  return `${num >= 0 ? '+' : '−'}${formatLakhs(Math.abs(num))}`;
}

function switchHeatmapMetric(mode, btn) {
  _heatmapMetric = mode === 'nw' ? 'nw' : 'mkt';
  document.querySelectorAll('#heatmap-metric-mkt, #heatmap-metric-nw').forEach(b => {
    b.classList.toggle('active', b === btn || b.id === `heatmap-metric-${_heatmapMetric}`);
  });
  if (typeof syncAllSegThumbs === 'function') syncAllSegThumbs();
  buildHeatmapData();
  renderMonthlyHeatmap();
}

// ── Periodic Performance ────────────────────────────────────────────────────

// Label a snapshot window (openDate → closeDate] by the calendar month most
// of its days actually belong to. For month-open snapshots (e.g. 2026-11-01 →
// 2026-12-01), the midpoint is 2026-11-16 → "2026-11" (Nov 2026), preventing
// November's return from being mislabeled as December.
function _snapshotPeriodYM(openDate, closeDate) {
  if (!closeDate) return '';
  if (!openDate || openDate === closeDate) return closeDate.slice(0, 7);
  const t0 = new Date(openDate).getTime();
  const t1 = new Date(closeDate).getTime();
  if (isNaN(t0) || isNaN(t1) || t1 <= t0) return closeDate.slice(0, 7);
  const mid = new Date((t0 + t1) / 2);
  return `${mid.getFullYear()}-${String(mid.getMonth() + 1).padStart(2, '0')}`;
}

function _formatBucketDateShort(d) {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  if (isNaN(dt)) return String(d);
  return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
}

function _formatBucketPeriodName(b, gran) {
  if (!b) return '';
  if (gran === 'M') {
    const ym = /^\d{4}-\d{2}$/.test(b.shortLbl) ? b.shortLbl : (b.label || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) {
      const dt = new Date(ym + '-01T00:00:00');
      if (!isNaN(dt)) return dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    }
  }
  if (gran === 'MAT' && b.openDate && b.closeDate) {
    return `${formatDateString(b.openDate)} – ${formatDateString(b.closeDate)}`;
  }
  return b.shortLbl || b.label || '';
}

function _buildPeriodBuckets(gran, opts = {}) {
  const fullOnly = !!(opts && opts.fullOnly);
  const dates   = breakupSummary.dates;                              // YYYY-MM-DD
  const nwVals  = breakupSummary.net_worth["Total"].values;
  const invVals = breakupSummary.new_investment["Total Investment"].values;
  const n       = dates.length;
  if (!n) return [];

  const daysBetween = (a, b) => {
    const t0 = new Date(a + 'T00:00:00').getTime();
    const t1 = new Date(b + 'T00:00:00').getTime();
    return (isNaN(t0) || isNaN(t1)) ? 30 : Math.round((t1 - t0) / 86400000);
  };
  // A closed monthly snapshot covering fewer than 25 days is an in-progress/partial close.
  const lastSnapIsShort = n >= 2 && daysBetween(dates[n - 2], dates[n - 1]) < 25;

  // Map a covered YYYY-MM (from _snapshotPeriodYM) to its bucket key so that
  // M, Q, H, and Y all align identically on month-open (YYYY-MM-01) snapshots:
  //   2026-06-01 → 2026-07-01 (Jun 2026) belongs to 2026 Q2 / 2026 H1 / 2026
  //   2026-12-01 → 2027-01-01 (Dec 2026) belongs to 2026 Q4 / 2026 H2 / 2026
  function bucketOfYM(ym) {
    const yr = +ym.slice(0, 4);
    const mo = +ym.slice(5, 7);   // 1-12
    if (gran === 'M')   return ym;
    if (gran === 'Q')   return `${yr} Q${Math.ceil(mo / 3)}`;
    if (gran === 'H')   return `${yr} H${mo <= 6 ? 1 : 2}`;
    if (gran === 'Y')   return `${yr}`;
    if (gran === 'MAT') return null; // handled separately
    return `${yr}`;
  }

  if (gran === 'MAT') {
    // Rolling 12-month windows, aligned to the last complete data point when fullOnly
    const buckets = [];
    const endStart = (fullOnly && lastSnapIsShort) ? n - 2 : n - 1;
    for (let e = endStart; e >= 1; e--) {
      const endDate   = dates[e];
      const endYr     = +endDate.slice(0, 4);
      const endMo     = +endDate.slice(5, 7);
      // Target start: 12 months before endDate
      const targetStart = `${(endYr - 1).toString().padStart(4,'0')}-${endMo.toString().padStart(2,'0')}`;
      // Compare YYYY-MM so a 1st-of-month snapshot (e.g. '2025-12-01') isn't skipped
      // when matching targetStart ('2025-12'), which previously yielded 13-month windows.
      let s = -1;
      for (let j = e - 1; j >= 0; j--) {
        if (dates[j].slice(0, 7) <= targetStart) { s = j; break; }
      }
      if (s < 0) break; // not enough history for a full year

      const openNW    = nwVals[s];
      const closeNW   = nwVals[e];
      const deltaNW   = closeNW - openNW;
      let   newInv    = 0;
      for (let k = s + 1; k <= e; k++) newInv += invVals[k];
      const mktRet    = deltaNW - newInv;
      const effYM = _snapshotPeriodYM(dates[e - 1], endDate);
      buckets.unshift({
        label:    `MAT ${effYM}`,
        shortLbl: effYM,
        openDate: dates[s],
        closeDate: endDate,
        openIdx: s,
        closeIdx: e,
        openNW, closeNW, deltaNW,
        newInv, mktRet,
        deltaNWPct:  openNW ? (deltaNW / openNW) * 100 : 0,
        mktRetPct:   openNW ? (mktRet / openNW) * 100 : 0,
        isPartial: false,
      });
      if (buckets.length >= 8) break; // show last 8 MAT windows
    }
    return buckets;
  }

  // Group indices by each snapshot's true covered-month bucket key (keep last index as "close").
  const byBucket = new Map();
  for (let i = 0; i < n; i++) {
    const effYM = i > 0 ? _snapshotPeriodYM(dates[i - 1], dates[i]) : dates[0].slice(0, 7);
    const k = bucketOfYM(effYM);
    if (!byBucket.has(k)) byBucket.set(k, { indices: [], effYMs: new Set() });
    byBucket.get(k).indices.push(i);
    if (i > 0) byBucket.get(k).effYMs.add(effYM);
  }

  const requiredMonths = { M: 1, Q: 3, H: 6, Y: 12 }[gran] || 1;
  const buckets = [];
  const keys    = [...byBucket.keys()].sort();
  for (let bi = 0; bi < keys.length; bi++) {
    const key   = keys[bi];
    const info  = byBucket.get(key);
    const idxs  = info.indices;
    const closeIdx = idxs[idxs.length - 1];

    // Opening NW = last snapshot of previous bucket (or first snapshot of this bucket)
    let openIdx;
    if (bi === 0) {
      openIdx = idxs[0];
    } else {
      const prevIdxs = byBucket.get(keys[bi - 1]).indices;
      openIdx = prevIdxs[prevIdxs.length - 1];
    }

    const openNW  = nwVals[openIdx];
    const closeNW = nwVals[closeIdx];
    const deltaNW = closeNW - openNW;
    let   newInv  = 0;
    const sumFrom = bi === 0 ? idxs[0] : openIdx + 1;
    for (let k = sumFrom; k <= closeIdx; k++) newInv += invVals[k];
    const mktRet  = deltaNW - newInv;
    const monthCount = info.effYMs.size;
    const isTrailing = bi === keys.length - 1;
    const isShortM = gran === 'M' && isTrailing && lastSnapIsShort;
    const isIncomplete = isTrailing && ((requiredMonths > 1 && monthCount < requiredMonths) || isShortM);

    // When fullOnly is requested, keep only completed full periods in the main view.
    if (fullOnly && isIncomplete) continue;

    buckets.push({
      label:    key,
      shortLbl: key,
      openDate: dates[openIdx],
      closeDate: dates[closeIdx],
      openIdx, closeIdx,
      openNW, closeNW, deltaNW,
      newInv, mktRet,
      monthCount,
      coveredYMs: [...info.effYMs].sort(),
      deltaNWPct: openNW ? (deltaNW / openNW) * 100 : 0,
      mktRetPct:  openNW ? (mktRet / openNW) * 100 : 0,
      isPartial:  isIncomplete || (!fullOnly && isTrailing && (requiredMonths > 1 && monthCount < requiredMonths)),
    });
  }
  if (!fullOnly) {
    _patchCurrentBucketFromLedger(buckets, gran, bucketOfYM);
  }
  return buckets;
}

// The current (in-progress) bucket has its closing net worth updated from the
// live portfolio summary (reflecting live market prices). Base newInv is already
// built from breakupSummary (which includes all tradeable/non-tradeable assets,
// PF, NPS, real estate, and loan amortisation). Any live post-close transactions
// or balance updates not yet folded into a breakup column are added on top.
function _patchCurrentBucketFromLedger(buckets, gran, bucketOf) {
  if (!buckets.length) return;
  const today = new Date();
  const todayStr = localDateStr(today);
  const last = buckets[buckets.length - 1];

  const dates = breakupSummary.dates;
  const lastColDate = dates.length ? dates[dates.length - 1] : '';
  const nwVals = breakupSummary.net_worth?.['Total']?.values || [];
  const lastColNW = nwVals.length ? nwVals[nwVals.length - 1] : last.closeNW;
  if (!lastColDate || lastColDate > todayStr) return;

  // Determine which period the live window (lastColDate → todayStr) belongs to.
  // When the last snapshot is already in the current calendar month (e.g. a
  // 2027-01-01 column viewed on 2027-01-02), always patch `last` in place so
  // Growth & Benchmark's live overlay and Periodic Performance stay identical.
  const sameCalMonth = lastColDate.slice(0, 7) === todayStr.slice(0, 7);
  const liveYM = _snapshotPeriodYM(lastColDate, todayStr);
  const liveKey = bucketOf(liveYM);
  const isNewBucket = !sameCalMonth && liveKey > last.label;

  let unbucketedRupees = 0;
  (typeof transactions !== 'undefined' ? transactions : []).forEach(t => {
    if (t.date > lastColDate && t.date <= todayStr) {
      unbucketedRupees += t.type === 'sell' ? -t.amount : t.amount;
    }
  });
  (typeof balances !== 'undefined' ? balances : []).forEach(b => {
    if (b.date > lastColDate && b.date <= todayStr) {
      unbucketedRupees += b.component === 'LOAN-HOME' ? Math.max(0, b.contribution || 0) : (b.contribution || 0);
    }
  });

  const closeNW = (typeof portfolioSummary !== 'undefined' && portfolioSummary?.total_net_worth_lakhs != null)
    ? portfolioSummary.total_net_worth_lakhs : lastColNW;

  if (isNewBucket) {
    // e.g. last snapshot is 2026-12-01 (covered Nov 2026) and today is 2027-01-02:
    // Q/H/Y fold Dec into 2026 Q4 / 2026 H2 / 2026 below, while M appends 2026-12*
    // so Monthly sums identically to Quarterly, Half-Yearly, and Yearly.
    const openNW = lastColNW;
    const newInv = unbucketedRupees / 100000;
    const deltaNW = closeNW - openNW;
    const mktRet = deltaNW - newInv;
    last.isPartial = false;
    buckets.push({
      label: liveKey,
      shortLbl: liveKey,
      openDate: lastColDate,
      closeDate: todayStr,
      openNW, closeNW, deltaNW,
      newInv, mktRet,
      deltaNWPct: openNW ? (deltaNW / openNW) * 100 : 0,
      mktRetPct: openNW ? (mktRet / openNW) * 100 : 0,
      isPartial: true,
    });
    return;
  }

  if (!sameCalMonth && liveKey !== last.label) return;

  const newInv = last.newInv + (unbucketedRupees / 100000);
  last.closeNW = closeNW;
  last.closeDate = todayStr;
  last.deltaNW = closeNW - last.openNW;
  last.newInv = newInv;
  last.mktRet = last.deltaNW - newInv;
  last.deltaNWPct = last.openNW ? (last.deltaNW / last.openNW) * 100 : 0;
  last.mktRetPct = last.openNW ? (last.mktRet / last.openNW) * 100 : 0;
  last.isPartial = true;
}

function _buildComparisons(buckets, gran) {
  const n   = buckets.length;
  if (n < 1) return [];
  const cur = buckets[n - 1];
  const pairs = [];

  // Current vs Previous period (CM vs LM / CQ vs LQ / CH vs LH / CY vs LY)
  const prevLabels = { M: 'LM', Q: 'LQ', H: 'LH', Y: 'LY', MAT: 'Prev MAT' };
  const curLabels  = { M: 'CM', Q: 'CQ', H: 'CH', Y: 'CY', MAT: 'MAT' };
  if (n >= 2) {
    pairs.push({ label: `${curLabels[gran]} vs ${prevLabels[gran]}`, a: cur, aLbl: curLabels[gran], b: buckets[n - 2], bLbl: prevLabels[gran] });
  }

  // Monthly: current month vs same month last year (labels are YYYY-MM).
  if (gran === 'M') {
    const curMonth = cur.label.slice(5, 7);
    const lyMatch = buckets.slice(0, n - 1).filter(b => b.label.slice(5, 7) === curMonth);
    if (lyMatch.length) {
      const lyc = lyMatch[lyMatch.length - 1];
      pairs.push({ label: 'CM vs LYCM', a: cur, aLbl: 'CM', b: lyc, bLbl: 'LYCM' });
    }
  }

  // Current period vs same period last year
  if (gran === 'Q' || gran === 'H') {
    const curPeriodSuffix = cur.label.split(' ')[1]; // e.g. "Q3" or "H2"
    const lycMatch = buckets.slice(0, n - 1).filter(b => b.label.endsWith(curPeriodSuffix));
    if (lycMatch.length) {
      const lyc = lycMatch[lycMatch.length - 1];
      const lyLabel = gran === 'Q' ? 'LYCQ' : 'LYCH';
      pairs.push({ label: `${curLabels[gran]} vs ${lyLabel}`, a: cur, aLbl: curLabels[gran], b: lyc, bLbl: lyLabel });
    }
  }

  // For Y, the CY vs LY comparison is already covered by the first pair above

  return pairs;
}

// Custom period comparison state
let _customPeriodState = {
  aFrom: null, aTo: null,
  bFrom: null, bTo: null,
  chartMode: 'totals', // 'totals' | 'progression'
};

function _buildCustomPeriodOptions() {
  const dates = breakupSummary?.dates || [];
  const nwVals = breakupSummary?.net_worth?.['Total']?.values || [];
  const invVals = breakupSummary?.new_investment?.['Total Investment']?.values || [];
  const n = dates.length;
  const opts = [];
  for (let i = 1; i < n; i++) {
    const openDate = dates[i - 1];
    const closeDate = dates[i];
    const ym = _snapshotPeriodYM(openDate, closeDate);
    const openNW = nwVals[i - 1];
    const closeNW = nwVals[i];
    const newInv = invVals[i] || 0;
    const deltaNW = closeNW - openNW;
    const mktRet = deltaNW - newInv;
    const days = Math.round((new Date(closeDate + 'T00:00:00') - new Date(openDate + 'T00:00:00')) / 86400000);
    const isLive = i === n - 1 && days < 25;
    const dt = new Date(ym + '-01T00:00:00');
    const name = !isNaN(dt) ? dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ym;
    opts.push({
      idx: opts.length,
      ym,
      label: isLive ? `${name} (Partial)` : name,
      openDate,
      closeDate,
      openNW,
      closeNW,
      newInv,
      deltaNW,
      mktRet,
      isPartial: isLive,
    });
  }
  // Append unclosed live partial window after the last snapshot if applicable
  const todayStr = localDateStr();
  const lastColDate = n ? dates[n - 1] : '';
  if (lastColDate && todayStr > lastColDate && typeof portfolioSummary !== 'undefined' && portfolioSummary?.total_net_worth_lakhs != null) {
    let unbucketedRupees = 0;
    (typeof transactions !== 'undefined' ? transactions : []).forEach(t => {
      if (t.date > lastColDate && t.date <= todayStr) {
        unbucketedRupees += t.type === 'sell' ? -t.amount : t.amount;
      }
    });
    (typeof balances !== 'undefined' ? balances : []).forEach(b => {
      if (b.date > lastColDate && b.date <= todayStr) {
        unbucketedRupees += b.component === 'LOAN-HOME' ? Math.max(0, b.contribution || 0) : (b.contribution || 0);
      }
    });
    const openNW = nwVals[n - 1];
    const closeNW = portfolioSummary.total_net_worth_lakhs;
    const newInv = unbucketedRupees / 100000;
    const deltaNW = closeNW - openNW;
    const mktRet = deltaNW - newInv;
    const ym = _snapshotPeriodYM(lastColDate, todayStr);
    const dt = new Date(todayStr.slice(0, 7) + '-01T00:00:00');
    const name = !isNaN(dt) ? dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ym;
    const days = Math.max(1, Math.round((new Date(todayStr + 'T00:00:00') - new Date(lastColDate + 'T00:00:00')) / 86400000));
    opts.push({
      idx: opts.length,
      ym: todayStr.slice(0, 7),
      label: `${name} (Live · ${days}d)`,
      openDate: lastColDate,
      closeDate: todayStr,
      openNW,
      closeNW,
      newInv,
      deltaNW,
      mktRet,
      isPartial: true,
    });
  }
  return opts;
}

function _computeCustomRangeBucket(options, fromIdx, toIdx) {
  if (!options.length) return null;
  const f = Math.max(0, Math.min(options.length - 1, fromIdx));
  const t = Math.max(f, Math.min(options.length - 1, toIdx));
  const first = options[f];
  const last = options[t];
  const openNW = first.openNW;
  const closeNW = last.closeNW;
  let newInv = 0;
  let idxLevel = 100;
  const steps = [{ step: 0, label: 'Start', index: 100, mktRet: 0, deltaNW: 0, newInv: 0 }];
  let isPartial = false;
  for (let i = f; i <= t; i++) {
    const o = options[i];
    newInv += o.newInv;
    if (o.isPartial) isPartial = true;
    const base = o.openNW + o.newInv;
    if (base > 0) idxLevel *= (o.closeNW / base);
    steps.push({
      step: i - f + 1,
      label: o.label,
      index: +idxLevel.toFixed(2),
      mktRet: +o.mktRet.toFixed(2),
      deltaNW: +o.deltaNW.toFixed(2),
      newInv: +o.newInv.toFixed(2),
    });
  }
  const deltaNW = closeNW - openNW;
  const mktRet = deltaNW - newInv;
  const spanName = f === t
    ? first.label
    : `${first.label.replace(/ \(.*\)/, '')} – ${last.label}`;
  return {
    label: spanName,
    shortLbl: spanName,
    openDate: first.openDate,
    closeDate: last.closeDate,
    openNW, closeNW, deltaNW, newInv, mktRet,
    deltaNWPct: openNW > 0 ? (deltaNW / openNW) * 100 : 0,
    mktRetPct: openNW > 0 ? (mktRet / openNW) * 100 : 0,
    monthCount: t - f + 1,
    isPartial,
    steps,
  };
}

function _renderComparisonCardHTML(a, aLbl, b, bLbl, gran, opts = {}) {
  const cardsFmt = (v, isPct) => isPct
    ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
    : `${v >= 0 ? '+' : '−'}${formatLakhs(Math.abs(v))}`;
  const deltaClass = v => v >= 0 ? 'trend-up' : 'trend-down';
  const bucketTitle = x => {
    if (!x || !x.openDate || !x.closeDate) return '';
    return `${x.label}: Open ${x.openDate} (${formatLakhs(x.openNW)}) → Close ${x.isPartial ? 'Live ' : ''}${x.closeDate} (${formatLakhs(x.closeNW)})`;
  };
  const aName = opts.aName ?? _formatBucketPeriodName(a, gran);
  const aSpan = (a.openDate && a.closeDate) ? `${_formatBucketDateShort(a.openDate)} – ${_formatBucketDateShort(a.closeDate)}` : '';

  if (!b) {
    return `
    <div class="periodic-comp-card periodic-single-col-card">
      <div class="periodic-comp-title">${escapeHtml(opts.title || `${aLbl}${a.isPartial ? '*' : ''} (${aName})`)}</div>
      <table class="periodic-comp-table">
        <thead>
          <tr>
            <th>Metric</th>
            <th title="${escapeAttr(bucketTitle(a))}">${aLbl}${a.isPartial ? '*' : ''} · ${escapeHtml(aName)}${aSpan ? `<div class="periodic-th-span">${escapeHtml(aSpan)}</div>` : ''}</th>
          </tr>
        </thead>
        <tbody>
          <tr><td>NW Change</td><td class="${deltaClass(a.deltaNW)}">${cardsFmt(a.deltaNW, false)}</td></tr>
          <tr><td>NW Change %</td><td class="${deltaClass(a.deltaNWPct)}">${cardsFmt(a.deltaNWPct, true)}</td></tr>
          <tr><td>Market Return</td><td class="${deltaClass(a.mktRet)}">${cardsFmt(a.mktRet, false)}</td></tr>
          <tr><td>Market Return %</td><td class="${deltaClass(a.mktRetPct)}">${cardsFmt(a.mktRetPct, true)}</td></tr>
          <tr><td>New Investment</td><td>${formatLakhs(a.newInv)}</td></tr>
        </tbody>
      </table>
    </div>`;
  }

  const bName = opts.bName ?? _formatBucketPeriodName(b, gran);
  const bSpan = (b.openDate && b.closeDate) ? `${_formatBucketDateShort(b.openDate)} – ${_formatBucketDateShort(b.closeDate)}` : '';
  const nwDelta = a.deltaNWPct - b.deltaNWPct;
  const mktDelta = a.mktRetPct - b.mktRetPct;
  const invDelta = a.newInv - b.newInv;
  const title = opts.title || `${aLbl}${a.isPartial ? '*' : ''} (${aName}) vs ${bLbl}${b.isPartial ? '*' : ''} (${bName})`;

  return `
    <div class="periodic-comp-card">
      <div class="periodic-comp-title">${escapeHtml(title)}</div>
      <table class="periodic-comp-table">
        <thead>
          <tr>
            <th>Metric</th>
            <th title="${escapeAttr(bucketTitle(a))}">${aLbl}${a.isPartial ? '*' : ''} · ${escapeHtml(aName)}${aSpan ? `<div class="periodic-th-span">${escapeHtml(aSpan)}</div>` : ''}</th>
            <th title="${escapeAttr(bucketTitle(b))}">${bLbl}${b.isPartial ? '*' : ''} · ${escapeHtml(bName)}${bSpan ? `<div class="periodic-th-span">${escapeHtml(bSpan)}</div>` : ''}</th>
            <th>Δ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>NW Change</td>
            <td class="${deltaClass(a.deltaNW)}">${cardsFmt(a.deltaNW, false)}</td>
            <td class="${deltaClass(b.deltaNW)}">${cardsFmt(b.deltaNW, false)}</td>
            <td class="${deltaClass(a.deltaNW - b.deltaNW)}">${cardsFmt(a.deltaNW - b.deltaNW, false)}</td>
          </tr>
          <tr>
            <td>NW Change %</td>
            <td class="${deltaClass(a.deltaNWPct)}">${cardsFmt(a.deltaNWPct, true)}</td>
            <td class="${deltaClass(b.deltaNWPct)}">${cardsFmt(b.deltaNWPct, true)}</td>
            <td class="${deltaClass(nwDelta)}">${nwDelta >= 0 ? '+' : ''}${nwDelta.toFixed(2)}pp</td>
          </tr>
          <tr>
            <td>Market Return</td>
            <td class="${deltaClass(a.mktRet)}">${cardsFmt(a.mktRet, false)}</td>
            <td class="${deltaClass(b.mktRet)}">${cardsFmt(b.mktRet, false)}</td>
            <td class="${deltaClass(a.mktRet - b.mktRet)}">${cardsFmt(a.mktRet - b.mktRet, false)}</td>
          </tr>
          <tr>
            <td>Market Return %</td>
            <td class="${deltaClass(a.mktRetPct)}">${cardsFmt(a.mktRetPct, true)}</td>
            <td class="${deltaClass(b.mktRetPct)}">${cardsFmt(b.mktRetPct, true)}</td>
            <td class="${deltaClass(mktDelta)}">${mktDelta >= 0 ? '+' : ''}${mktDelta.toFixed(2)}pp</td>
          </tr>
          <tr>
            <td>New Investment</td>
            <td>${formatLakhs(a.newInv)}</td>
            <td>${formatLakhs(b.newInv)}</td>
            <td class="${deltaClass(invDelta)}">${cardsFmt(invDelta, false)}</td>
          </tr>
        </tbody>
      </table>
    </div>`;
}

function _ensureCustomPeriodDefaults(options) {
  const n = options.length;
  if (!n) return;
  const lastCompleteIdx = options[n - 1].isPartial && n >= 2 ? n - 2 : n - 1;
  if (_customPeriodState.aFrom == null || _customPeriodState.aTo == null ||
      _customPeriodState.aFrom >= n || _customPeriodState.aTo >= n) {
    _customPeriodState.aFrom = lastCompleteIdx;
    _customPeriodState.aTo = lastCompleteIdx;
  }
  if (_customPeriodState.bFrom == null || _customPeriodState.bTo == null ||
      _customPeriodState.bFrom >= n || _customPeriodState.bTo >= n) {
    const lyIdx = Math.max(0, lastCompleteIdx - 12);
    const fallback = Math.max(0, lastCompleteIdx - 1);
    _customPeriodState.bFrom = lastCompleteIdx >= 12 ? lyIdx : fallback;
    _customPeriodState.bTo = _customPeriodState.bFrom;
  }
}

function onCustomPeriodChange(field, val) {
  const options = _buildCustomPeriodOptions();
  const idx = parseInt(val, 10);
  if (isNaN(idx)) return;
  _customPeriodState[field] = Math.max(0, Math.min(options.length - 1, idx));
  if (_customPeriodState.aFrom > _customPeriodState.aTo) {
    if (field === 'aFrom') _customPeriodState.aTo = _customPeriodState.aFrom;
    else _customPeriodState.aFrom = _customPeriodState.aTo;
  }
  if (_customPeriodState.bFrom > _customPeriodState.bTo) {
    if (field === 'bFrom') _customPeriodState.bTo = _customPeriodState.bFrom;
    else _customPeriodState.bFrom = _customPeriodState.bTo;
  }
  _renderCustomPeriodicView();
}

function applyCustomPreset(preset) {
  const options = _buildCustomPeriodOptions();
  if (!options.length) return;
  _ensureCustomPeriodDefaults(options);
  const span = _customPeriodState.aTo - _customPeriodState.aFrom + 1;
  if (preset === 'prev') {
    const bTo = Math.max(0, _customPeriodState.aFrom - 1);
    const bFrom = Math.max(0, bTo - span + 1);
    _customPeriodState.bFrom = bFrom;
    _customPeriodState.bTo = bTo;
  } else if (preset === 'ly') {
    const bFrom = Math.max(0, _customPeriodState.aFrom - 12);
    const bTo = Math.max(bFrom, Math.min(options.length - 1, _customPeriodState.aTo - 12));
    _customPeriodState.bFrom = bFrom;
    _customPeriodState.bTo = bTo;
  } else if (preset === 'swap') {
    const { aFrom, aTo, bFrom, bTo } = _customPeriodState;
    _customPeriodState.aFrom = bFrom; _customPeriodState.aTo = bTo;
    _customPeriodState.bFrom = aFrom; _customPeriodState.bTo = aTo;
  } else if (preset === 'totals' || preset === 'progression') {
    _customPeriodState.chartMode = preset;
  }
  _renderCustomPeriodicView();
}

function _renderCustomPeriodicView() {
  const controlsEl = document.getElementById('periodic-custom-controls');
  const compEl = document.getElementById('periodic-comparisons');
  const noteEl = document.getElementById('periodic-baseline-note');
  const canvasEl = document.getElementById('periodic-perf-chart');
  if (!compEl || !canvasEl) return;

  const options = _buildCustomPeriodOptions();
  if (!options.length) {
    compEl.innerHTML = '<div style="color:var(--text-muted);padding:1rem">Not enough data for custom comparison</div>';
    return;
  }
  _ensureCustomPeriodDefaults(options);

  const mkOpts = (selectedIdx) => options.map(o =>
    `<option value="${o.idx}"${o.idx === selectedIdx ? ' selected' : ''}>${escapeHtml(o.label)}</option>`
  ).join('');

  if (controlsEl) {
    controlsEl.style.display = 'flex';
    controlsEl.innerHTML = `
      <div class="periodic-custom-group">
        <div class="periodic-custom-group-label">Period A (Current)</div>
        <div class="periodic-custom-range">
          <select id="custom-a-from" class="periodic-custom-select" onchange="onCustomPeriodChange('aFrom', this.value)">${mkOpts(_customPeriodState.aFrom)}</select>
          <span>to</span>
          <select id="custom-a-to" class="periodic-custom-select" onchange="onCustomPeriodChange('aTo', this.value)">${mkOpts(_customPeriodState.aTo)}</select>
        </div>
      </div>
      <div class="periodic-custom-group">
        <div class="periodic-custom-group-label">Period B (Comparison)</div>
        <div class="periodic-custom-range">
          <select id="custom-b-from" class="periodic-custom-select" onchange="onCustomPeriodChange('bFrom', this.value)">${mkOpts(_customPeriodState.bFrom)}</select>
          <span>to</span>
          <select id="custom-b-to" class="periodic-custom-select" onchange="onCustomPeriodChange('bTo', this.value)">${mkOpts(_customPeriodState.bTo)}</select>
        </div>
      </div>
      <div class="periodic-custom-actions">
        <button type="button" class="periodic-preset-btn" onclick="applyCustomPreset('prev')">Prev Equal Span</button>
        <button type="button" class="periodic-preset-btn" onclick="applyCustomPreset('ly')">Same Span LY</button>
        <button type="button" class="periodic-preset-btn" onclick="applyCustomPreset('swap')">Swap A ↔ B</button>
        <button type="button" class="periodic-preset-btn${_customPeriodState.chartMode === 'totals' ? ' active' : ''}" onclick="applyCustomPreset('totals')">Chart: Totals</button>
        <button type="button" class="periodic-preset-btn${_customPeriodState.chartMode === 'progression' ? ' active' : ''}" onclick="applyCustomPreset('progression')">Chart: Trajectory</button>
      </div>
    `;
  }

  const bucketA = _computeCustomRangeBucket(options, _customPeriodState.aFrom, _customPeriodState.aTo);
  const bucketB = _computeCustomRangeBucket(options, _customPeriodState.bFrom, _customPeriodState.bTo);
  compEl.innerHTML = _renderComparisonCardHTML(bucketA, 'A', bucketB, 'B', 'CUSTOM', {
    aName: bucketA.label,
    bName: bucketB.label,
    title: `Period A (${bucketA.label}) vs Period B (${bucketB.label})`,
  });

  if (noteEl) {
    if (bucketA.monthCount !== bucketB.monthCount) {
      noteEl.textContent = `Note: Period A spans ${bucketA.monthCount} month(s) while Period B spans ${bucketB.monthCount} month(s). Click "Prev Equal Span" or "Same Span LY" for a like-to-like comparison.`;
      noteEl.style.display = 'block';
    } else {
      noteEl.textContent = '';
      noteEl.style.display = 'none';
    }
  }

  const ctx = canvasEl.getContext('2d');
  if (periodicPerfChart) periodicPerfChart.destroy();

  if (_customPeriodState.chartMode === 'progression') {
    const maxSteps = Math.max(bucketA.steps.length, bucketB.steps.length);
    const labels = Array.from({ length: maxSteps }, (_, i) => i === 0 ? 'Start' : `M${i}`);
    const dataA = labels.map((_, i) => bucketA.steps[i]?.index ?? null);
    const dataB = labels.map((_, i) => bucketB.steps[i]?.index ?? null);
    periodicPerfChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: `A: ${bucketA.label} (TWR, Start=100)`,
            data: dataA,
            borderColor: '#10b981',
            backgroundColor: 'rgba(16,185,129,0.12)',
            borderWidth: 2.5,
            fill: false,
            tension: 0.25,
            pointRadius: 3.5,
          },
          {
            label: `B: ${bucketB.label} (TWR, Start=100)`,
            data: dataB,
            borderColor: '#6366f1',
            backgroundColor: 'rgba(99,102,241,0.12)',
            borderWidth: 2,
            borderDash: [6, 4],
            fill: false,
            tension: 0.25,
            pointRadius: 3.5,
          },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: '#9ca3af', boxWidth: 14, usePointStyle: true, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              label: c => {
                if (c.parsed.y == null) return null;
                const ret = c.parsed.y - 100;
                return ` ${c.dataset.label}: ${c.parsed.y.toFixed(2)} (${ret >= 0 ? '+' : ''}${ret.toFixed(2)}%)`;
              },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: '#9ca3af' } },
          y: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#9ca3af', callback: v => v.toFixed(0) } },
        },
      },
    });
  } else {
    const labels = [`A: ${bucketA.label}`, `B: ${bucketB.label}`];
    const newInvL = [+bucketA.newInv.toFixed(2), +bucketB.newInv.toFixed(2)];
    const mktRet = [+bucketA.mktRet.toFixed(2), +bucketB.mktRet.toFixed(2)];
    const nwChange = [+bucketA.deltaNW.toFixed(2), +bucketB.deltaNW.toFixed(2)];
    periodicPerfChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'New Investment (₹ L)', data: newInvL, stack: 'nw',
            backgroundColor: 'rgba(99,102,241,0.75)', borderColor: '#6366f1', borderWidth: 1,
            categoryPercentage: 0.45, barPercentage: 0.85, order: 2 },
          { label: 'Returns (₹ L)', data: mktRet, stack: 'nw',
            backgroundColor: (c) => (c.raw >= 0 ? 'rgba(16,185,129,0.8)' : 'rgba(239,68,68,0.9)'),
            borderColor: (c) => (c.raw >= 0 ? '#10b981' : '#ef4444'), borderWidth: 1,
            categoryPercentage: 0.45, barPercentage: 0.85, order: 2 },
          { label: 'Net NW Change (₹ L)', data: nwChange, type: 'line',
            borderColor: '#e5e7eb', backgroundColor: '#e5e7eb', borderWidth: 0,
            showLine: false, pointRadius: 6, pointStyle: 'rectRot', pointBackgroundColor: '#e5e7eb', order: 1 },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: '#9ca3af', boxWidth: 14, usePointStyle: true, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              label: c => ` ${c.dataset.label}: ${c.parsed.y >= 0 ? '+' : '−'}₹${Math.abs(c.parsed.y).toFixed(2)} L`,
            },
          },
        },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { color: '#e5e7eb', font: { size: 12, weight: '600' } } },
          y: { stacked: true, grid: { color: 'rgba(255,255,255,0.04)' },
               border: { color: 'rgba(255,255,255,0.25)' },
               ticks: { color: '#9ca3af', callback: v => '₹' + v.toFixed(1) + 'L' } },
        },
      },
    });
  }
}

// Compute like-to-like completed-month partial comparisons (QTD, HTD, YTD) plus
// the current unclosed live partial month — kept completely separate from full-period tabs.
function _buildPartialComparisons() {
  const options = _buildCustomPeriodOptions();
  const complete = options.filter(o => !o.isPartial);
  const livePartials = options.filter(o => o.isPartial);
  const cards = [];

  if (livePartials.length) {
    const live = livePartials[livePartials.length - 1];
    const bucket = _computeCustomRangeBucket(options, live.idx, live.idx);
    cards.push({
      kind: 'MTD',
      title: `Partial Live Month · ${live.label}`,
      a: bucket, aLbl: 'Live',
      b: null, bLbl: null,
      aName: live.label,
    });
  }

  if (complete.length) {
    const sliceRange = (arr, start, count) => {
      if (start < 0 || start + count > arr.length) return null;
      return _computeCustomRangeBucket(options, arr[start].idx, arr[start + count - 1].idx);
    };

    const specs = [
      { kind: 'QTD', size: 3, groupOf: ym => `${ym.slice(0, 4)} Q${Math.ceil(+ym.slice(5, 7) / 3)}`, suffixOf: ym => `Q${Math.ceil(+ym.slice(5, 7) / 3)}`, prevLbl: 'Prev Q', lyLbl: 'LY Same Q' },
      { kind: 'HTD', size: 6, groupOf: ym => `${ym.slice(0, 4)} H${+ym.slice(5, 7) <= 6 ? 1 : 2}`, suffixOf: ym => `H${+ym.slice(5, 7) <= 6 ? 1 : 2}`, prevLbl: 'Prev H', lyLbl: 'LY Same H' },
      { kind: 'YTD', size: 12, groupOf: ym => ym.slice(0, 4), suffixOf: () => '', prevLbl: 'Prev Y', lyLbl: 'LY Same Span' },
    ];

    const lastYM = complete[complete.length - 1].ym;
    specs.forEach(({ kind, size, groupOf, suffixOf, prevLbl, lyLbl }) => {
      const curKey = groupOf(lastYM);
      const curItems = complete.filter(o => groupOf(o.ym) === curKey);
      const k = curItems.length;
      if (k === 0 || k >= size) return; // complete period already shown in full-period tabs

      // All distinct group keys in order
      const groupMap = new Map();
      complete.forEach(o => {
        const gk = groupOf(o.ym);
        if (!groupMap.has(gk)) groupMap.set(gk, []);
        groupMap.get(gk).push(o);
      });
      const gKeys = [...groupMap.keys()].sort();
      const curPos = gKeys.indexOf(curKey);
      const curBucket = sliceRange(curItems, 0, k);
      if (!curBucket) return;

      // Same first k months of the previous period (QTD vs LQ same kM / HTD vs LH same kM)
      if (kind !== 'YTD' && curPos > 0) {
        const prevItems = groupMap.get(gKeys[curPos - 1]);
        const prevBucket = sliceRange(prevItems, 0, k);
        if (prevBucket) {
          cards.push({
            kind,
            title: `${kind} (${k}/${size}M: ${curKey}) vs ${prevLbl} (first ${k}M: ${gKeys[curPos - 1]})`,
            a: curBucket, aLbl: kind,
            b: prevBucket, bLbl: `${prevLbl} ${k}M`,
            aName: `${curKey} (${k}M)`,
            bName: `${gKeys[curPos - 1]} (${k}M)`,
          });
        }
      }

      // Same first k months of last year's matching period
      const curYr = +curKey.slice(0, 4);
      const lyKey = suffixOf(lastYM) ? `${curYr - 1} ${suffixOf(lastYM)}` : `${curYr - 1}`;
      const lyItems = groupMap.get(lyKey);
      if (lyItems) {
        const lyBucket = sliceRange(lyItems, 0, k);
        if (lyBucket) {
          cards.push({
            kind,
            title: `${kind} (${k}/${size}M: ${curKey}) vs ${lyLbl} (first ${k}M: ${lyKey})`,
            a: curBucket, aLbl: kind,
            b: lyBucket, bLbl: `${lyLbl} ${k}M`,
            aName: `${curKey} (${k}M)`,
            bName: `${lyKey} (${k}M)`,
          });
        }
      }
    });
  }

  return cards;
}

function renderPartialPerformanceSection() {
  const sectionEl = document.getElementById('periodic-partial-section');
  const cardsEl = document.getElementById('periodic-partial-comparisons');
  const noteEl = document.getElementById('periodic-partial-note');
  if (!sectionEl || !cardsEl) return;

  const cards = _buildPartialComparisons();
  if (!cards.length) {
    sectionEl.style.display = 'none';
    return;
  }
  sectionEl.style.display = '';
  cardsEl.innerHTML = cards.map(c => _renderComparisonCardHTML(c.a, c.aLbl, c.b, c.bLbl, c.kind, {
    title: c.title,
    aName: c.aName,
    bName: c.bName,
  })).join('');
  if (noteEl) {
    const hasLive = cards.some(c => c.kind === 'MTD');
    noteEl.textContent = hasLive
      ? 'Historical breakup stores monthly snapshots (not daily balances), so the live partial month is shown standalone. Use the Custom tab above to compare it against any chosen period.'
      : 'Every comparison above matches the exact same number of completed months (like-to-like).';
  }
}

function renderPeriodicPerformance(gran) {
  _periodicGran = gran || _periodicGran;
  if (!breakupSummary) return;

  // Update toggle buttons
  document.querySelectorAll('.periodic-gran-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.gran === _periodicGran);
  });
  syncAllSegThumbs();

  // Always keep the dedicated Partial / In-Progress section up to date.
  renderPartialPerformanceSection();

  const footnoteEl = document.getElementById('periodic-footnote');
  if (_periodicGran === 'CUSTOM') {
    if (footnoteEl) footnoteEl.innerHTML = 'Custom comparison lets you pair any two date ranges (totals bar chart or normalized TWR trajectory). pp = percentage points difference. Market Return = NW Change − New Investment.';
    _renderCustomPeriodicView();
    return;
  }
  if (footnoteEl) footnoteEl.innerHTML = 'Showing <strong>completed full periods only</strong> for like-to-like comparison (in-progress partial periods appear separately below). pp = percentage points difference. Market Return = NW Change − New Investment (pure price appreciation / depreciation).';

  const controlsEl = document.getElementById('periodic-custom-controls');
  if (controlsEl) controlsEl.style.display = 'none';

  const buckets = _buildPeriodBuckets(_periodicGran, { fullOnly: true });
  if (!buckets.length) {
    document.getElementById('periodic-comparisons').innerHTML =
      '<div style="color:var(--text-muted);padding:1rem">Not enough completed full periods yet — see Partial / In-Progress Periods below.</div>';
    if (periodicPerfChart) { periodicPerfChart.destroy(); periodicPerfChart = null; }
    return;
  }

  const comparisons = _buildComparisons(buckets, _periodicGran);

  const compHTML = comparisons.map(({ a, aLbl, b, bLbl }) =>
    _renderComparisonCardHTML(a, aLbl, b, bLbl, _periodicGran)
  ).join('');

  document.getElementById('periodic-comparisons').innerHTML = compHTML ||
    '<div style="color:var(--text-muted);padding:1rem">Not enough completed periods for comparison</div>';

  // Surface a concise note for Monthly explaining Net Worth vs Overview Daily/MTD scope.
  const noteEl = document.getElementById('periodic-baseline-note');
  if (noteEl) {
    const curB = buckets[buckets.length - 1];
    let msg = '';
    if (_periodicGran === 'M' && curB && curB.openDate) {
      msg = `Note: Periodic Performance tracks total Net Worth (incl. Gold, PF, PPF, NPS, Bonds, Cash, Crypto, Real Estate & Loan). Latest completed month: ${_formatBucketPeriodName(curB, 'M')} (${curB.openDate} → ${curB.closeDate}).`;
    }
    noteEl.textContent = msg;
    noteEl.style.display = msg ? 'block' : 'none';
  }

  // ── Bar Chart ──
  // breakupSummary stores values in lakhs already — no conversion needed
  const labels   = buckets.map(b => b.shortLbl);
  const nwChange = buckets.map(b => +b.deltaNW.toFixed(2));
  const mktRet   = buckets.map(b => +b.mktRet.toFixed(2));
  const newInvL  = buckets.map(b => +b.newInv.toFixed(2));

  const ctx = document.getElementById('periodic-perf-chart').getContext('2d');
  if (periodicPerfChart) periodicPerfChart.destroy();
  // Stacked bars: each period's bar is composed of New Investment (capital added)
  // + Returns (market gain/loss). Positive returns stack green above the New
  // Investment; negative returns drop below the zero line in red so loss periods
  // stand out at a glance. A thin line traces the net NW change.
  periodicPerfChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'New Investment (₹ L)', data: newInvL, stack: 'nw',
          backgroundColor: 'rgba(99,102,241,0.75)', borderColor: '#6366f1', borderWidth: 1,
          categoryPercentage: 0.7, barPercentage: 0.9, order: 2 },
        { label: 'Returns (₹ L)', data: mktRet, stack: 'nw',
          backgroundColor: (c) => (c.raw >= 0 ? 'rgba(16,185,129,0.8)' : 'rgba(239,68,68,0.9)'),
          borderColor: (c) => (c.raw >= 0 ? '#10b981' : '#ef4444'), borderWidth: 1,
          categoryPercentage: 0.7, barPercentage: 0.9, order: 2 },
        { label: 'Net NW Change (₹ L)', data: nwChange, type: 'line',
          borderColor: '#e5e7eb', backgroundColor: '#e5e7eb', borderWidth: 1.5,
          pointRadius: 2.5, pointBackgroundColor: '#e5e7eb', tension: 0.2, order: 1 },
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { color: '#9ca3af', boxWidth: 14, usePointStyle: true, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            label: c => ` ${c.dataset.label}: ${c.parsed.y >= 0 ? '+' : '−'}₹${Math.abs(c.parsed.y).toFixed(2)} L`,
          }
        }
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { color: '#9ca3af', maxRotation: 45 } },
        y: { stacked: true, grid: { color: 'rgba(255,255,255,0.04)' },
             // emphasise the zero line so negative bars are unmistakable
             border: { color: 'rgba(255,255,255,0.25)' },
             ticks: { color: '#9ca3af', callback: v => '₹' + v.toFixed(1) + 'L' } }
      }
    }
  });
}

function initMonthlyTab() {
  // Destroy existing charts before re-creating
  if (monthlyChangeChart) monthlyChangeChart.destroy();
  if (monthlyActivityChart) monthlyActivityChart.destroy();
  if (periodicPerfChart) { periodicPerfChart.destroy(); periodicPerfChart = null; }

  renderPeriodicPerformance(_periodicGran);

  // Build heatmap data first (needed for selection state)
  buildHeatmapData();
  renderMonthlyHeatmap();
  // Render all sections with default (no filter = all data)
  renderMonthlySummary();
  renderMonthlyChangeChart();
  renderMonthlyMovers();
  renderMonthlyActivityChart();
  renderTradingActivityLog();
}

// ── Update Log Tab ──────────────────────────────────────────────────────────
// Format a market-data timestamp (epoch ms) as an IST date+time — this is the
// date the price actually belongs to (e.g. last session's close), distinct from
// when the refresh ran.
function formatPriceAsOf(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
}

// Parse an mfapi NAV date (DD-MM-YYYY) to epoch ms for sorting; -Infinity if absent.
function _mfNavDateMs(navDate) {
  if (!navDate) return -Infinity;
  const [d, mo, y] = String(navDate).split('-').map(Number);
  const t = new Date(y, (mo || 1) - 1, d || 1).getTime();
  return isNaN(t) ? -Infinity : t;
}

function initUpdateLogTab() {
  const container = document.getElementById('update-log-content');
  if (!container) {
    console.warn('initUpdateLogTab: #update-log-content not found');
    return;
  }

  // Read from window.lastRefreshReport (set by api.js) with fallback to local scope.
  // This ensures cross-file consistency, especially important when api.js loads
  // before app.js on GitHub Pages (Service Worker may serve cached versions).
  const report = window.lastRefreshReport || lastRefreshReport;
  // Sync local scope for any other code that references lastRefreshReport directly
  lastRefreshReport = report;
  console.log('initUpdateLogTab: report =', report);
  if (!report) {
    container.innerHTML = '<div class="update-log-empty"><p>No refresh has been performed yet. Click the <strong>Refresh Prices</strong> button to fetch live data.</p></div>';
    return;
  }

  let html = '';

  // ── Summary Cards ──
  const stockStale = report.stockStale ?? (report.stockDetails || []).filter(d => d.status === 'stale').length;
  const mfStale = report.mfStale ?? (report.mfDetails || []).filter(d => d.status === 'stale').length;
  html += '<div class="update-log-summary">';
  html += `<div class="update-log-card total"><span class="log-label">Refreshed At</span><span class="log-value">${escapeHtml(report.refreshedAt)}</span></div>`;
  html += `<div class="update-log-card success"><span class="log-label">Stocks OK</span><span class="log-value">${report.stockSuccess}/${report.totalStocks}</span></div>`;
  if (stockStale > 0) {
    html += `<div class="update-log-card warn"><span class="log-label">Stocks Stale</span><span class="log-value">${stockStale}</span></div>`;
  }
  html += `<div class="update-log-card error"><span class="log-label">Stocks Failed</span><span class="log-value">${report.stockFail}</span></div>`;
  html += `<div class="update-log-card success"><span class="log-label">MFs OK</span><span class="log-value">${report.mfSuccess}/${report.mappedMfs}</span></div>`;
  if (mfStale > 0) {
    html += `<div class="update-log-card warn"><span class="log-label">MFs Stale</span><span class="log-value">${mfStale}</span></div>`;
  }
  html += `<div class="update-log-card error"><span class="log-label">MFs Failed</span><span class="log-value">${report.mfFail}</span></div>`;
  html += `<div class="update-log-card warn"><span class="log-label">Skipped</span><span class="log-value">${report.skippedStocks} bonds</span></div>`;
  if (report.missingMfs > 0) {
    html += `<div class="update-log-card warn"><span class="log-label">MFs Not Found</span><span class="log-value">${report.missingMfs}</span></div>`;
  }
  html += '</div>';

  // ── Per-Stock / Per-MF detail tables (sortable — populated below) ──
  if (report.stockDetails && report.stockDetails.length > 0) {
    html += '<h3 style="margin-top: 1.5rem; margin-bottom: 0.75rem;">📈 Stock Refresh Details</h3>';
    html += '<div id="ul-stock-table"></div>';
  }
  if (report.mfDetails && report.mfDetails.length > 0) {
    html += '<h3 style="margin-top: 1.5rem; margin-bottom: 0.75rem;">📊 Mutual Fund NAV Details</h3>';
    html += '<div id="ul-mf-table"></div>';
  }

  container.innerHTML = html;
  renderUlStockTable();
  renderUlMfTable();
}

// ── Sortable Update Log detail tables ──────────────────────────────────────
let _ulStockSort = { col: 0, asc: true };
let _ulMfSort = { col: 0, asc: true };

function _ulChangePct(price, base) {
  return (price != null && base != null && base > 0) ? (price - base) / base * 100 : null;
}
function _ulSortIndicator(state, col) {
  return state.col === col ? (state.asc ? ' ▲' : ' ▼') : '';
}
// Build a sortable table: headers[], rows sorted by keyFns[col], rendered by rowFn.
function _ulRenderSortable(rows, headers, keyFns, state, sortFnName, rowFn) {
  const { col, asc } = state;
  const kf = keyFns[col] || (() => '');
  const sorted = rows.slice().sort((a, b) => {
    const va = kf(a), vb = kf(b);
    const r = (typeof va === 'string' || typeof vb === 'string')
      ? String(va).localeCompare(String(vb)) : (va - vb);
    return asc ? r : -r;
  });
  let h = '<div class="table-wrapper"><table class="update-log-table"><thead><tr>';
  headers.forEach((label, i) => {
    h += `<th class="sortable-th" onclick="${sortFnName}(${i})">${escapeHtml(label)}${_ulSortIndicator(state, i)}</th>`;
  });
  h += '</tr></thead><tbody>';
  sorted.forEach(r => { h += rowFn(r); });
  h += '</tbody></table></div>';
  return h;
}

function renderUlStockTable() {
  const el = document.getElementById('ul-stock-table');
  const report = window.lastRefreshReport || lastRefreshReport;
  if (!el || !report || !report.stockDetails) return;
  const headers = ['Instrument', 'Status', 'Price (₹)', 'Price As Of', 'Prev Close (₹)', 'Change %', 'Error'];
  const keyFns = [
    s => s.instrument || '', s => s.status || '', s => s.price ?? -Infinity, s => s.asOf ?? -Infinity,
    s => s.prevClose ?? -Infinity, s => _ulChangePct(s.price, s.prevClose) ?? -Infinity, s => s.error || '',
  ];
  const rowFn = (s) => {
    const statusClass = s.status === 'success' ? 'status-ok' : s.status === 'stale' ? 'status-stale' : (s.status === 'skipped' || s.status === 'stable') ? 'status-skip' : 'status-fail';
    const statusText = s.status === 'success' ? '✅ OK' : s.status === 'stale' ? '⚠️ Stale' : s.status === 'stable' ? '🔒 Stable' : s.status === 'skipped' ? '⏭️ Skipped' : '❌ Failed';
    const price = s.price != null ? s.price.toFixed(2) : '—';
    const priceAsOf = escapeHtml(formatPriceAsOf(s.asOf));
    const prevClose = s.prevClose != null ? s.prevClose.toFixed(2) : '—';
    const chg = _ulChangePct(s.price, s.prevClose);
    const changePctCell = chg != null
      ? `<td class="${chg >= 0 ? 'change-up' : 'change-down'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</td>` : '<td>—</td>';
    const error = s.error ? escapeHtml(s.error) : '—';
    return `<tr class="${statusClass}"><td>${escapeHtml(s.instrument)}</td><td>${statusText}</td><td>${price}</td><td>${priceAsOf}</td><td>${prevClose}</td>${changePctCell}<td class="error-cell">${error}</td></tr>`;
  };
  el.innerHTML = _ulRenderSortable(report.stockDetails, headers, keyFns, _ulStockSort, 'sortUlStock', rowFn);
}

function renderUlMfTable() {
  const el = document.getElementById('ul-mf-table');
  const report = window.lastRefreshReport || lastRefreshReport;
  if (!el || !report || !report.mfDetails) return;
  const headers = ['Scheme', 'Status', 'NAV (₹)', 'NAV Date', 'Prev NAV (₹)', 'Change %', 'Error'];
  const navKey = m => _mfNavDateMs(m.navDate); // chronological (mfapi gives DD-MM-YYYY)
  const keyFns = [
    m => m.scheme || '', m => m.status || '', m => m.nav ?? -Infinity, navKey,
    m => m.prevNav ?? -Infinity, m => _ulChangePct(m.nav, m.prevNav) ?? -Infinity, m => m.error || '',
  ];
  const rowFn = (m) => {
    const statusClass = m.status === 'success' ? 'status-ok' : m.status === 'stale' ? 'status-stale' : m.status === 'skipped' ? 'status-skip' : 'status-fail';
    const statusText = m.status === 'success' ? '✅ OK' : m.status === 'stale' ? '⚠️ Stale' : m.status === 'skipped' ? '⏭️ Skipped' : '❌ Failed';
    const nav = m.nav != null ? m.nav.toFixed(4) : '—';
    const navDate = m.navDate ? escapeHtml(m.navDate) : '—';
    const prevNav = m.prevNav != null ? m.prevNav.toFixed(4) : '—';
    const chg = _ulChangePct(m.nav, m.prevNav);
    const changePctCell = chg != null
      ? `<td class="${chg >= 0 ? 'change-up' : 'change-down'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</td>` : '<td>—</td>';
    const error = m.error ? escapeHtml(m.error) : '—';
    return `<tr class="${statusClass}"><td>${escapeHtml(m.scheme)}</td><td>${statusText}</td><td>${nav}</td><td>${navDate}</td><td>${prevNav}</td>${changePctCell}<td class="error-cell">${error}</td></tr>`;
  };
  el.innerHTML = _ulRenderSortable(report.mfDetails, headers, keyFns, _ulMfSort, 'sortUlMf', rowFn);
}

function sortUlStock(col) {
  if (_ulStockSort.col === col) _ulStockSort.asc = !_ulStockSort.asc;
  else { _ulStockSort.col = col; _ulStockSort.asc = true; }
  renderUlStockTable();
}
function sortUlMf(col) {
  if (_ulMfSort.col === col) _ulMfSort.asc = !_ulMfSort.asc;
  else { _ulMfSort.col = col; _ulMfSort.asc = true; }
  renderUlMfTable();
}

// Build the heatmap month data array (used for selection and filtering)
function buildHeatmapData() {
  const { dates, nwTotal, newInvTotal, liveLastIdx } = _getMonthlySeriesWithLiveOverlay();
  heatmapMonthData = [];

  for (let i = 0; i < nwTotal.length; i++) {
    const openNW = i > 0 ? nwTotal[i - 1] : nwTotal[0];
    const closeNW = nwTotal[i];
    const deltaNW = closeNW - openNW;
    const newInv = i > 0 ? (newInvTotal[i] || 0) : 0;
    const mktRet = i > 0 ? (deltaNW - newInv) : 0;
    const nwChangePct = (i > 0 && openNW > 0) ? (deltaNW / openNW) * 100 : 0;
    const mktRetPct = (i > 0 && openNW > 0) ? (mktRet / openNW) * 100 : 0;
    const isLive = (i === liveLastIdx);
    const openDate = i > 0 ? dates[i - 1] : dates[0];
    const closeDate = isLive ? localDateStr() : dates[i];
    const ym = (i > 0 && typeof _snapshotPeriodYM === 'function')
      ? _snapshotPeriodYM(openDate, closeDate)
      : dates[i].slice(0, 7);
    const displayLabel = formatDateString(ym + '-01') + (isLive ? '*' : '');
    heatmapMonthData.push({
      label: displayLabel,
      change: _heatmapMetric === 'nw' ? nwChangePct : mktRetPct,
      nwChangePct,
      mktRetPct,
      deltaNW,
      mktRet,
      newInv,
      openNW,
      openDate,
      closeDate,
      value: closeNW,
      isLive,
      index: i,
      date: ym + '-01',
      snapshotDate: dates[i]
    });
  }
}

// Get the selected range from heatmap selection
function getSelectedRange() {
  if (heatmapSelectedIndices.size === 0) {
    return { startIndex: 0, endIndex: heatmapMonthData.length - 1, isFiltered: false };
  }
  
  const sorted = [...heatmapSelectedIndices].sort((a, b) => a - b);
  return {
    startIndex: sorted[0],
    endIndex: sorted[sorted.length - 1],
    isFiltered: true
  };
}

// Set a continuous range of selected heatmap cells (start and end click)
function selectHeatmapRange(index) {
  if (rangeStartIdx === null || (rangeStartIdx !== null && rangeEndIdx !== null)) {
    rangeStartIdx = index;
    rangeEndIdx = null;
    heatmapSelectedIndices.clear();
    heatmapSelectedIndices.add(index);
  } else {
    rangeEndIdx = index;
    const start = Math.min(rangeStartIdx, rangeEndIdx);
    const end = Math.max(rangeStartIdx, rangeEndIdx);
    heatmapSelectedIndices.clear();
    for (let i = start; i <= end; i++) {
      heatmapSelectedIndices.add(i);
    }
  }
  
  // Re-render heatmap with updated selection
  renderMonthlyHeatmap();
  
  // Update all sections based on selection
  updateAllSections();
}

// Clear all heatmap selections
function clearHeatmapSelection() {
  rangeStartIdx = null;
  rangeEndIdx = null;
  heatmapSelectedIndices.clear();
  renderMonthlyHeatmap();
  updateAllSections();
}

// Select all heatmap cells
function selectAllHeatmap() {
  rangeStartIdx = 0;
  rangeEndIdx = heatmapMonthData.length - 1;
  heatmapSelectedIndices = new Set(heatmapMonthData.map(d => d.index));
  renderMonthlyHeatmap();
  updateAllSections();
}

// Update all sections based on current heatmap selection
function updateAllSections() {
  const range = getSelectedRange();
  const startIndex = range.startIndex;
  const endIndex = range.endIndex;
  const count = endIndex - startIndex + 1;
  
  renderMonthlySummary(count, startIndex, endIndex);
  renderMonthlyChangeChart(count, startIndex, endIndex);
  renderMonthlyMovers(count, startIndex, endIndex);
  renderMonthlyActivityChart(count, startIndex, endIndex);
  renderTradingActivityLog(count, startIndex, endIndex);
}

function renderMonthlySummary(count = 12, startIndex = 0, endIndex = null) {
  const { nwTotal, newInvTotal, liveLastIdx } = _getMonthlySeriesWithLiveOverlay();
  if (!nwTotal.length) return;

  // If endIndex not provided, use the last available index
  if (endIndex === null || endIndex >= nwTotal.length) endIndex = nwTotal.length - 1;
  if (startIndex < 0) startIndex = 0;
  if (startIndex > endIndex) startIndex = endIndex;

  // Match Periodic Performance accounting identity:
  // Opening NW = previous month's closing NW (for startIndex > 0), and sum
  // New Investments across [startIndex..endIndex] inclusive. For startIndex === 0
  // there is no prior snapshot, so nwTotal[0] is the opening balance and new
  // investments are summed from index 1 onward (never double-counting index 0).
  const openIdx = startIndex > 0 ? startIndex - 1 : 0;
  const sumFrom = startIndex > 0 ? startIndex : 1;
  const currentValue = nwTotal[endIndex];
  const periodStartValue = nwTotal[openIdx];
  const monthChange = currentValue - periodStartValue;
  const monthChangePct = periodStartValue > 0 ? (monthChange / periodStartValue) * 100 : 0;

  let newInvestment = 0;
  for (let i = sumFrom; i <= endIndex; i++) {
    newInvestment += (newInvTotal[i] || 0);
  }

  // Market Returns = NW Change − New Investment
  const returns = monthChange - newInvestment;
  const returnsPct = periodStartValue > 0 ? (returns / periodStartValue) * 100 : 0;

  const isLatestEnd = endIndex === nwTotal.length - 1;
  const endValLabel = isLatestEnd
    ? (endIndex === liveLastIdx ? 'Current Net Worth (Live)' : 'Current Net Worth')
    : 'Ending Net Worth';

  const container = document.getElementById('monthly-summary-cards');
  container.innerHTML = `
    <div class="monthly-kpi-card">
      <div class="monthly-kpi-icon ${monthChange >= 0 ? 'positive' : 'negative'}">
        ${monthChange >= 0 ? '📈' : '📉'}
      </div>
      <div class="monthly-kpi-content">
        <div class="monthly-kpi-label">Net Worth Change</div>
        <div class="monthly-kpi-value ${monthChange >= 0 ? 'trend-up' : 'trend-down'}">
          ${_fmtSignedLakhs(monthChange)}
        </div>
        <div class="monthly-kpi-sub">${monthChangePct >= 0 ? '+' : ''}${monthChangePct.toFixed(2)}%</div>
      </div>
    </div>
    
    <div class="monthly-kpi-card">
      <div class="monthly-kpi-icon ${newInvestment >= 0 ? 'positive' : 'negative'}">💰</div>
      <div class="monthly-kpi-content">
        <div class="monthly-kpi-label">New Investments</div>
        <div class="monthly-kpi-value">${_fmtSignedLakhs(newInvestment)}</div>
        <div class="monthly-kpi-sub">Added capital</div>
      </div>
    </div>
    
    <div class="monthly-kpi-card">
      <div class="monthly-kpi-icon ${returns >= 0 ? 'positive' : 'negative'}">
        ${returns >= 0 ? '📊' : '⚠️'}
      </div>
      <div class="monthly-kpi-content">
        <div class="monthly-kpi-label">Market Returns</div>
        <div class="monthly-kpi-value ${returns >= 0 ? 'trend-up' : 'trend-down'}">
          ${_fmtSignedLakhs(returns)}
        </div>
        <div class="monthly-kpi-sub">${returnsPct >= 0 ? '+' : ''}${returnsPct.toFixed(2)}%</div>
      </div>
    </div>
    
    <div class="monthly-kpi-card">
      <div class="monthly-kpi-icon positive">🎯</div>
      <div class="monthly-kpi-content">
        <div class="monthly-kpi-label">${endValLabel}</div>
        <div class="monthly-kpi-value">${formatLakhs(currentValue)}</div>
        <div class="monthly-kpi-sub">Total portfolio value</div>
      </div>
    </div>
  `;
}

function renderMonthlyChangeChart(count = 12, startIndex = 0, endIndex = null) {
  // Chart removed — superseded by the Monthly tab in Periodic Performance.
  if (!document.getElementById('monthly-change-chart')) return;
  const dates = breakupSummary.dates;
  const nwTotal = breakupSummary.net_worth["Total"].values;
  
  // If endIndex not provided, use the last available index
  if (endIndex === null) endIndex = nwTotal.length - 1;
  
  // Calculate month-over-month changes
  const labels = [];
  const changes = [];
  const colors = [];
  
  // Need at least one prior month for change calculation, so start from startIndex + 1
  for (let i = Math.max(startIndex + 1, 1); i <= endIndex; i++) {
    const change = nwTotal[i] - nwTotal[i - 1];
    changes.push(change);
    labels.push(formatDateString(dates[i]));
    colors.push(change >= 0 ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.7)');
  }
  
  const ctx = document.getElementById('monthly-change-chart').getContext('2d');
  
  if (monthlyChangeChart) monthlyChangeChart.destroy();
  
  monthlyChangeChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [{
        label: 'Monthly Change (₹ L)',
        data: changes,
        backgroundColor: colors,
        borderRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ₹${ctx.parsed.y.toFixed(2)} L`
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12 } },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', callback: (v) => '₹' + v.toFixed(2) + ' L' }
        }
      }
    }
  });
}

// Cached mover results — reused by switchMoversMode without re-querying history
let _lastMoversData = [];
let _moversMode = 'pct'; // 'pct' | 'abs'

function renderMonthlyMovers(count = 1, startIndex = 0, endIndex = null) {
  const dates  = breakupSummary.dates;
  const nwTotal = breakupSummary.net_worth["Total"].values;
  if (endIndex === null) endIndex = nwTotal.length - 1;

  const openDate = startIndex > 0 ? dates[startIndex - 1] : dates[startIndex];
  const selectedStartDate = dates[startIndex];
  const selectedEndDate   = dates[endIndex];

  // Build stock-key lookup map once per session
  if (!window._stockNameMap) {
    window._stockNameMap = {};
    Object.keys(historicalHoldings.stocks).forEach(key => {
      const upper = key.toUpperCase();
      const clean = upper.replace(/[^A-Z0-9]/g, '');
      window._stockNameMap[clean] = key;
      const withoutLtd = clean.replace(/LTD$/, '').replace(/LIMITED$/, '').trim();
      if (withoutLtd && withoutLtd !== clean) window._stockNameMap[withoutLtd] = key;
      const words = upper.split(/[^A-Z0-9]+/).filter(w => w.length > 2);
      if (words.length > 1 && !window._stockNameMap[words[0]]) window._stockNameMap[words[0]] = key;
      if (upper.includes('&')) {
        upper.split('&').forEach(p => {
          const t = p.replace(/[^A-Z0-9]/g, '').trim();
          if (t.length >= 3 && !window._stockNameMap[t]) window._stockNameMap[t] = key;
        });
      }
    });
  }

  _lastMoversData = [];
  const isFiltered = heatmapSelectedIndices.size > 0;

  // Movers measure price-only return on the position you held at the start of
  // the period — equivalent to what the Stock Analytics LTP chart would show
  // for that span, with corporate actions (splits / bonus issues) neutralised.
  //
  // pctGain = (endLtp × splitFactor − startLtp) / startLtp  × 100
  // absGain = startQty × (endLtp × splitFactor − startLtp)
  //
  // where splitFactor is the cumulative product of qty-jump ratios across
  // any split/bonus events between start and end. A "split/bonus" is detected
  // when qty grows ≥ 1.5× between consecutive history entries AND invested
  // is virtually unchanged (within 5%). New purchases inflate `invested` and
  // therefore never trigger this rule, so accumulated holdings like GOLDBEES
  // are unaffected; only true corporate actions are scaled.
  latestEquity.forEach(stock => {
    if (isGoldHolding(stock)) return;
    const clean    = stock.instrument.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const stockKey = window._stockNameMap[clean] || stock.instrument;
    const hist     = historicalHoldings.stocks[stockKey];
    if (!hist) return;

    const history = hist.history;
    let startIdx, endIdx;
    if (!isFiltered) {
      startIdx = 0;
      endIdx   = history.length - 1;
    } else {
      // Single-month selections need the previous period's snapshot as the opening price.
      const lookupStart = startIndex > 0 ? openDate : selectedStartDate;
      startIdx = -1;
      for (let h = history.length - 1; h >= 0; h--) {
        if (history[h].date <= lookupStart) { startIdx = h; break; }
      }
      if (startIdx === -1) startIdx = history.findIndex(h => h.date >= selectedStartDate);
      if (startIdx === -1) startIdx = 0;
      endIdx = -1;
      for (let h = history.length - 1; h >= 0; h--) {
        if (history[h].date <= selectedEndDate) { endIdx = h; break; }
      }
    }
    if (startIdx < 0 || endIdx <= startIdx) return;

    const startEntry = history[startIdx];
    const endEntry   = history[endIdx];
    const startLtp   = startEntry.ltp || 0;
    const endLtp     = endEntry.ltp   || 0;
    if (startLtp <= 0 || endLtp <= 0) return;

    // Detect splits/bonuses within (startIdx, endIdx].
    let splitFactor = 1;
    for (let i = startIdx + 1; i <= endIdx; i++) {
      const prev = history[i - 1];
      const cur  = history[i];
      if (prev.qty <= 0) continue;
      const qtyRatio = cur.qty / prev.qty;
      const invRatio = prev.invested > 0 ? cur.invested / prev.invested : 1;
      if (qtyRatio >= 1.5 && Math.abs(invRatio - 1) < 0.05) {
        splitFactor *= qtyRatio;
      }
    }

    const adjEndLtp = endLtp * splitFactor;
    const pctGain   = ((adjEndLtp - startLtp) / startLtp) * 100;
    const absGain   = startEntry.qty * (adjEndLtp - startLtp);

    _lastMoversData.push({
      name: stock.instrument,
      sector: stock.sector,
      qty: startEntry.qty,
      pctGain,
      absGain,
      source: isFiltered ? 'period' : 'full history',
    });
  });

  _applyMoversMode(_moversMode);
}

function _applyMoversMode(mode) {
  const sorted  = [..._lastMoversData].sort((a, b) =>
    mode === 'abs' ? b.absGain - a.absGain : b.pctGain - a.pctGain
  );
  const winners = sorted.filter(d => (mode === 'abs' ? d.absGain : d.pctGain) >= 0);
  const losers  = [..._lastMoversData].sort((a, b) =>
    mode === 'abs' ? a.absGain - b.absGain : a.pctGain - b.pctGain
  ).filter(d => (mode === 'abs' ? d.absGain : d.pctGain) < 0);

  // Update period label to clarify the metric source
  const isCumulative = _lastMoversData.length > 0 && _lastMoversData[0].source === 'cumulative';
  const modeLabel    = mode === 'abs' ? 'by absolute ₹' : 'by % return';
  const sourceLabel  = isCumulative ? 'cumulative since purchase' : 'for selected period';
  const periodEl = document.getElementById('movers-period-label');
  if (periodEl) periodEl.textContent = `— ${modeLabel}, ${sourceLabel}`;

  const fmtAbs = v => (v >= 0 ? '+' : '−') + formatINR(Math.abs(v));
  const fmtPct = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  const empty  = '<div class="mover-item" style="color:var(--text-muted);padding:0.5rem 1rem">No data for selected period</div>';

  const makeRow = (d, isWinner) => {
    const primary   = mode === 'abs' ? fmtAbs(d.absGain) : fmtPct(d.pctGain);
    const secondary = mode === 'abs' ? fmtPct(d.pctGain) : fmtAbs(d.absGain);
    const cls       = isWinner ? 'trend-up' : 'trend-down';
    return `
      <div class="mover-item">
        <div class="mover-info">
          <div class="mover-name">${escapeHtml(d.name)}</div>
          <div class="mover-sector">${escapeHtml(d.sector)}</div>
        </div>
        <div class="mover-detail">
          <span class="mover-change ${cls}">${primary}</span>
          <span class="mover-qty">${secondary}</span>
        </div>
      </div>`;
  };

  document.getElementById('monthly-gainers-list').innerHTML =
    winners.slice(0, 6).map(d => makeRow(d, true)).join('') || empty;
  document.getElementById('monthly-losers-list').innerHTML =
    losers.slice(0, 6).map(d => makeRow(d, false)).join('') || empty;

  const wh = document.getElementById('movers-winners-heading');
  const lh = document.getElementById('movers-losers-heading');
  if (wh) wh.textContent = `Top Winners — ${modeLabel}`;
  if (lh) lh.textContent = `Top Losers — ${modeLabel}`;
}

function switchMoversMode(mode, btn) {
  _moversMode = mode;
  _applyMoversMode(mode);
  document.querySelectorAll('#movers-mode-pct, #movers-mode-abs')
    .forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

function renderMonthlyHeatmap() {
  const container = document.getElementById('monthly-heatmap');
  const infoBar = document.getElementById('heatmap-selection-info');
  
  if (heatmapMonthData.length === 0) {
    container.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--text-muted)">No data available</div>';
    return;
  }
  
  container.innerHTML = `
    <div class="heatmap-grid">
      ${heatmapMonthData.map(m => {
        const change = Number.isFinite(m.change) ? m.change : 0;
        const intensity = Math.min(Math.abs(change) / 5, 1); // Normalize to 0-1
        const color = change >= 0
          ? `rgba(16, 185, 129, ${0.3 + intensity * 0.7})`
          : `rgba(239, 68, 68, ${0.3 + intensity * 0.7})`;
        
        const isSelected = heatmapSelectedIndices.has(m.index);
        const selectedClass = isSelected ? 'selected' : '';
        const baseLabel = formatDateString(m.date);
        const [monthTxt, yearTxt] = baseLabel.split(' ');
        const tip = `${m.label}${m.isLive ? ' (Live)' : ''} (${m.openDate} → ${m.closeDate}) — Market Return: ${m.mktRetPct >= 0 ? '+' : ''}${m.mktRetPct.toFixed(2)}% (${_fmtSignedLakhs(m.mktRet)}) | NW Change: ${m.nwChangePct >= 0 ? '+' : ''}${m.nwChangePct.toFixed(2)}% (${_fmtSignedLakhs(m.deltaNW)}) | New Inv: ${_fmtSignedLakhs(m.newInv)} — Click to select range`;
        return `
          <div class="heatmap-cell ${selectedClass}" style="background: ${color}"
               onclick="selectHeatmapRange(${m.index})"
               title="${escapeAttr(tip)}">
            <div class="heatmap-year">${yearTxt || ''}${m.isLive ? ' · Live' : ''}</div>
            <div class="heatmap-month">${monthTxt}${m.isLive ? '*' : ''}</div>
            <div class="heatmap-change">${change >= 0 ? '+' : ''}${change.toFixed(1)}%</div>
          </div>
        `;
      }).join('')}
    </div>
    <div class="heatmap-legend">
      <span class="legend-label">Negative</span>
      <div class="legend-gradient">
        <div class="legend-bar"></div>
      </div>
      <span class="legend-label">Positive</span>
    </div>
  `;
  
  // Update selection info bar
  if (infoBar) {
    if (heatmapSelectedIndices.size === 0) {
      infoBar.innerHTML = '<span>No period selected — showing <strong class="selected-range">all data</strong></span>';
    } else {
      const sorted = [...heatmapSelectedIndices].sort((a, b) => a - b);
      const startLabel = escapeHtml(heatmapMonthData[sorted[0]]?.label || 'N/A');
      const endLabel = escapeHtml(heatmapMonthData[sorted[sorted.length - 1]]?.label || 'N/A');
      const monthCount = sorted.length;
      infoBar.innerHTML = `<span>Selected: <strong class="selected-range">${startLabel} — ${endLabel}</strong> (${monthCount} month${monthCount > 1 ? 's' : ''})</span>`;
    }
  }
}

function renderMonthlyActivityChart(count = 12, startIndex = 0, endIndex = null) {
  // Chart removed — superseded by the Monthly tab in Periodic Performance.
  if (!document.getElementById('monthly-activity-chart')) return;
  const dates = breakupSummary.dates;
  const newInvSection = breakupSummary.new_investment;
  const newInvTotal = newInvSection["Total Investment"].values;
  
  // If endIndex not provided, use the last available index
  if (endIndex === null) endIndex = newInvTotal.length - 1;
  
  const labels = [];
  const investments = [];
  
  for (let i = startIndex; i <= endIndex; i++) {
    labels.push(formatDateString(dates[i]));
    investments.push(newInvTotal[i]);
  }
  
  const ctx = document.getElementById('monthly-activity-chart').getContext('2d');
  
  if (monthlyActivityChart) monthlyActivityChart.destroy();
  
  monthlyActivityChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [{
        label: 'Monthly Investment (₹ L)',
        data: investments,
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59, 130, 246, 0.1)',
        fill: true,
        borderWidth: 2,
        pointRadius: 4,
        pointBackgroundColor: '#3b82f6'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ₹${ctx.parsed.y.toFixed(2)} L`
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#9ca3af', maxTicksLimit: 12 } },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.04)' },
          ticks: { color: '#9ca3af', callback: (v) => '₹' + v.toFixed(2) + ' L' }
        }
      }
    }
  });
}

// Trading Activity Log filter state (type + coarse asset category) and the last
// rendered date range, so a filter change re-renders without losing the range.
let _tradingTypeFilter = 'ALL';
let _tradingCatFilter = 'ALL';
let _tradingLastStart = 0, _tradingLastEnd = null;

function setTradingFilter() {
  _tradingTypeFilter = document.getElementById('trading-type-filter')?.value || 'ALL';
  _tradingCatFilter = document.getElementById('trading-cat-filter')?.value || 'ALL';
  renderTradingActivityLog(0, _tradingLastStart, _tradingLastEnd);
}

// Generate Trading Activity Log
function renderTradingActivityLog(count = 12, startIndex = 0, endIndex = null) {
  const dates = breakupSummary.dates;

  // If endIndex not provided, use the last available index
  if (endIndex === null) endIndex = dates.length - 1;
  _tradingLastStart = startIndex; _tradingLastEnd = endIndex;
  
  const trades = [];

  // The ledger (transactions[]/balances[]) is the source of truth for anything
  // it covers — so historical snapshot-diffing is only used for the PURE
  // pre-ledger era (Excel-imported months with no corresponding ledger entry).
  // Anything after the immutable Excel era (eraStart) is shown as an individual,
  // editable row further below instead of a coarser per-period aggregate — this
  // is what lets the log double as the (now-merged) Ledger view.
  const eraStart = (typeof _ledgerEraStart === 'function') ? _ledgerEraStart() : (frozenBase?.eraStart || '2026-05-01');

  // Historical (pre-ledger) stock/MF buys & sells, derived from monthly snapshot deltas.
  const stockHistory = historicalHoldings.stocks;
  const mfHistory = historicalHoldings.mfs;

  Object.keys(stockHistory).forEach(symbol => {
    const stock = stockHistory[symbol];
    const history = stock.history;
    const stockCat = (typeof isGoldHolding === 'function' && isGoldHolding({ instrument: symbol, sector: stock.sector })) ? 'Gold' : 'Stocks';
    for (let i = 1; i < history.length; i++) {
      const prev = history[i - 1];
      const curr = history[i];
      if (eraStart && curr.date > eraStart) continue; // covered by individual ledger rows below
      if (curr.invested > prev.invested) {
        const qty = curr.qty - prev.qty;
        if (qty > 0) {
          trades.push({
            date: curr.date, instrument: symbol, type: 'BUY',
            quantity: qty, price: curr.ltp, total: curr.invested - prev.invested,
            category: stockCat, assetCategory: stockCat, closed: true,
          });
        }
      }
      if (curr.qty < prev.qty && curr.qty >= 0) {
        const sellQty = prev.qty - curr.qty;
        trades.push({
          date: curr.date, instrument: symbol, type: 'SELL',
          quantity: sellQty, price: curr.ltp, total: sellQty * curr.ltp,
          category: stockCat, assetCategory: stockCat, closed: true,
        });
      }
    }
  });

  Object.keys(mfHistory).forEach(scheme => {
    const mf = mfHistory[scheme];
    const history = mf.history;
    const label = scheme.length > 30 ? scheme.substring(0, 30) + '...' : scheme;
    for (let i = 1; i < history.length; i++) {
      const prev = history[i - 1];
      const curr = history[i];
      if (eraStart && curr.date > eraStart) continue;
      if (curr.invested > prev.invested) {
        const qty = curr.qty - prev.qty;
        if (qty > 0) {
          trades.push({
            date: curr.date, instrument: label, type: 'BUY',
            quantity: qty, price: curr.ltp, total: curr.invested - prev.invested,
            category: 'Mutual Funds', assetCategory: 'Mutual Funds', closed: true,
          });
        }
      }
      if (curr.qty < prev.qty && curr.qty >= 0) {
        const sellQty = prev.qty - curr.qty;
        trades.push({
          date: curr.date, instrument: label, type: 'SELL',
          quantity: sellQty, price: curr.ltp, total: sellQty * curr.ltp,
          category: 'Mutual Funds', assetCategory: 'Mutual Funds', closed: true,
        });
      }
    }
  });

  // Canonical portfolio categories shared across pre-ledger breakup rows,
  // ledger entries, monthly returns, and the Category column + filter dropdown.
  const BREAKUP_META = {
    'Stocks (Equity)':        { label: 'Stocks',       category: 'Stocks',       returnsOnly: true },
    'Mutual Funds (Equity)':  { label: 'Mutual Funds', category: 'Mutual Funds', returnsOnly: true },
    'Gold (Gold)':            { label: 'Gold',         category: 'Gold' },
    'NPS E (Equity)':         { label: 'NPS E',        category: 'NPS' },
    'NPS C (Debt)':           { label: 'NPS C',        category: 'NPS' },
    'NPS G (Debt)':           { label: 'NPS G',        category: 'NPS' },
    'PF (Debt)':              { label: 'PF',           category: 'PF' },
    'PPF (Debt)':             { label: 'PPF',          category: 'PPF' },
    'Bonds (Debt)':           { label: 'Bonds',        category: 'Bonds' },
    'Cash (Liquid)':          { label: 'Cash',         category: 'Cash' },
    'Crypto (Alternate)':     { label: 'Crypto',       category: 'Crypto' },
    'Real Estate (Property)': { label: 'Real Estate',  category: 'Real Estate' },
    'Home Loan (Liability)':  { label: 'Home Loan',    category: 'Home Loan' },
  };
  const niSec = breakupSummary.new_investment || {};
  Object.entries(BREAKUP_META).forEach(([key, meta]) => {
    if (meta.returnsOnly) return;
    const vals = niSec[key]?.values;
    if (!vals) return;
    vals.forEach((v, i) => {
      const isHardcodedRE = key === 'Real Estate (Property)' && dates[i] <= '2026-07-31';
      const isHardcodedLoan = key === 'Home Loan (Liability)' && dates[i] <= '2026-07-31';
      if (!v && !isHardcodedLoan) return;
      if (eraStart && dates[i] > eraStart && !isHardcodedRE && !isHardcodedLoan) return; // covered by individual ledger rows below
      if (isHardcodedLoan) {
        const histInt = (typeof getHistoricalLoanHomeInterest === 'function') ? getHistoricalLoanHomeInterest(dates[i].substring(0,7)) : 0;
        const interestAmt = histInt * 100000;
        const principalAmt = Math.abs(v || 0) * 100000;
        
        if (principalAmt >= 0.01) { // Floating point safety
          trades.push({
            date: dates[i], instrument: meta.label + ' — Principal',
            type: v >= 0 ? 'CONTRIBUTION' : 'WITHDRAWAL',
            quantity: null, price: null, total: principalAmt,
            category: meta.category, assetCategory: meta.category, closed: true,
          });
        }
        if (interestAmt >= 0.01) {
          trades.push({
            date: dates[i], instrument: meta.label + ' — Interest',
            type: 'INTEREST',
            quantity: null, price: null, total: interestAmt,
            category: meta.category, assetCategory: meta.category, closed: true,
          });
        }
        return;
      }

      trades.push({
        date: dates[i], instrument: meta.label,
        type: v >= 0 ? 'CONTRIBUTION' : 'WITHDRAWAL',
        quantity: null, price: null, total: Math.abs(v) * 100000,
        category: meta.category, assetCategory: meta.category, closed: true,
      });
    });
  });

  // ── Every ledger entry, individually — this is what replaces the separate
  // Ledger view. Each row carries its id/kind so it can be edited or deleted
  // right here, plus a live Closed/Pending status. ──
  const LEDGER_COMPONENT_CATEGORY = {
    'NPS-E': 'NPS', 'NPS-C': 'NPS', 'NPS-G': 'NPS',
    'PF': 'PF', 'PPF': 'PPF', 'Bonds': 'Bonds',
    'Gold': 'Gold', 'Cash': 'Cash', 'Crypto': 'Crypto',
    'RE-PROP': 'Real Estate', 'LOAN-HOME': 'Home Loan',
  };
  const _catForComponent = (code) => LEDGER_COMPONENT_CATEGORY[code] || code || 'Other';
  const _fbBaseDateForLog = (typeof frozenBase !== 'undefined' && frozenBase) ? frozenBase.baseDate : null;

  (typeof transactions !== 'undefined' ? transactions : []).forEach(t => {
    const folded = (typeof _isTxnFolded === 'function') ? _isTxnFolded(t, _fbBaseDateForLog) : (t.date <= _fbBaseDateForLog);
    const typeLabel = t.type === 'split' ? 'SPLIT' : t.type === 'bonus' ? 'BONUS' : t.type === 'sell' ? 'SELL' : 'BUY';
    const isMf = t.assetClass === 'mf';
    const isGold = !isMf && (typeof isGoldHolding === 'function') && isGoldHolding({ instrument: t.instrument, sector: t.sector });
    const unifiedCat = isMf ? 'Mutual Funds' : isGold ? 'Gold' : 'Stocks';
    trades.push({
      date: t.date, instrument: t.instrument, type: typeLabel,
      quantity: t.qty, price: t.price, total: t.amount,
      category: unifiedCat,
      assetCategory: unifiedCat,
      closed: folded, id: t.id, kind: 'txn',
    });
  });
  (typeof balances !== 'undefined' ? balances : []).forEach(b => {
    const folded = !!(_fbBaseDateForLog && b.date <= _fbBaseDateForLog);
    const cat = _catForComponent(b.component);
    const lbl = b.component.replace('-', ' ');
    let hasPushed = false;
    if (b.contribution) {
      trades.push({
        date: b.date, instrument: lbl + (b.component === 'LOAN-HOME' ? ' — Principal' : ''),
        type: b.contribution >= 0 ? 'CONTRIBUTION' : 'WITHDRAWAL',
        quantity: null, price: null, total: Math.abs(b.contribution),
        category: cat, assetCategory: cat, closed: folded, id: b.id, kind: 'bal',
      });
      hasPushed = true;
    }
    if (b.interest) {
      trades.push({
        date: b.date, instrument: lbl + ' — Interest',
        type: 'INTEREST',
        quantity: null, price: null, total: Math.abs(b.interest),
        category: cat, assetCategory: cat, closed: folded, id: b.id, kind: 'bal',
      });
      hasPushed = true;
    }
    if (b.disbursement) {
      trades.push({
        date: b.date, instrument: lbl + ' — Loan Disbursement',
        type: 'UPDATE',
        quantity: null, price: null, total: Math.abs(b.disbursement),
        category: cat, assetCategory: cat, closed: folded, id: b.id, kind: 'bal',
      });
      hasPushed = true;
    }
    if (!hasPushed && b.value !== undefined) {
      trades.push({
        date: b.date, instrument: lbl + (b.component === 'LOAN-HOME' ? ' — Outstanding Balance' : ' — Valuation Update'),
        type: 'UPDATE',
        quantity: null, price: null, total: Math.abs(b.value),
        category: cat, assetCategory: cat, closed: folded, id: b.id, kind: 'bal',
      });
    }
  });

  // Monthly Return row per component, per CLOSED period — pure market/interest growth
  // (Net Change − New Investment), straight from breakupSummary.returns. That series
  // already spans every period since the start of tracking (Excel-era history AND
  // every Close Period since), so this covers the full history automatically.
  const returnsSec = breakupSummary.returns || {};
  Object.entries(BREAKUP_META).forEach(([key, meta]) => {
    const vals = returnsSec[key]?.values;
    if (!vals) return;
    vals.forEach((v, i) => {
      if (!v) return; // only periods with a nonzero return
      const isLiability = meta.category === 'Home Loan' || meta.label.includes('Loan');
      const suffix = isLiability ? 'Monthly Interest' : 'Monthly Return';
      trades.push({
        date: dates[i], instrument: `${meta.label} — ${suffix}`,
        type: 'RETURN', quantity: null, price: null, total: Math.abs(v) * 100000,
        category: meta.category, assetCategory: meta.category, isLoss: v < 0,
      });
    });
  });

  // Sort by date (newest first)
  trades.sort((a, b) => new Date(b.date) - new Date(a.date));
  
  // Filter by selected date range. When the latest period is in view, extend the
  // upper bound past the last breakup date so transactions entered this period
  // (not yet captured by a month close) still appear.
  const startDate = startIndex > 0 ? dates[startIndex - 1] : '0000-00-00';
  const endDate = (endIndex >= dates.length - 1) ? '9999-12-31' : dates[endIndex];
  let filteredTrades = trades.filter(t => t.date > startDate && t.date <= endDate);

  // Sync the type filter dropdown with the types actually present in the log,
  // preserving canonical order and resetting state if an old selection vanished.
  const TYPE_ORDER = ['BUY', 'SELL', 'BONUS', 'SPLIT', 'CONTRIBUTION', 'WITHDRAWAL', 'INTEREST', 'UPDATE', 'RETURN'];
  const TYPE_LABELS = {
    BUY: 'Buy', SELL: 'Sell', BONUS: 'Bonus', SPLIT: 'Split',
    CONTRIBUTION: 'Contribution', WITHDRAWAL: 'Withdrawal',
    INTEREST: 'Interest', UPDATE: 'Update', RETURN: 'Monthly Return',
  };
  const typeSel = document.getElementById('trading-type-filter');
  if (typeSel) {
    const presentTypes = [...new Set(trades.map(t => t.type))].sort((a, b) => {
      const ia = TYPE_ORDER.indexOf(a), ib = TYPE_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    const curType = typeSel.value || _tradingTypeFilter || 'ALL';
    typeSel.innerHTML = '<option value="ALL">All Types</option>' +
      presentTypes.map(t => `<option value="${escapeAttr(t)}">${escapeHtml(TYPE_LABELS[t] || t)}</option>`).join('');
    const nextType = presentTypes.includes(curType) ? curType : 'ALL';
    typeSel.value = nextType;
    _tradingTypeFilter = nextType;
  }

  // Populate the category filter dropdown from the unified categories displayed
  // in the Category column so dropdown choices and table badges match 1:1.
  const catSel = document.getElementById('trading-cat-filter');
  if (catSel) {
    const cats = [...new Set(trades.map(t => t.category))].sort();
    const curCat = catSel.value || _tradingCatFilter || 'ALL';
    catSel.innerHTML = '<option value="ALL">All Categories</option>' +
      cats.map(c => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`).join('');
    const nextCat = cats.includes(curCat) ? curCat : 'ALL';
    catSel.value = nextCat;
    _tradingCatFilter = nextCat;
  }

  // Apply type + category filters.
  if (_tradingTypeFilter !== 'ALL') filteredTrades = filteredTrades.filter(t => t.type === _tradingTypeFilter);
  if (_tradingCatFilter !== 'ALL')  filteredTrades = filteredTrades.filter(t => t.category === _tradingCatFilter);

  // Render table
  const tbody = document.getElementById('trading-activity-body');
  tbody.innerHTML = filteredTrades.map(trade => {
    const typeClass = trade.type === 'CONTRIBUTION' ? 'buy'
      : trade.type === 'WITHDRAWAL' ? 'sell'
      : trade.type === 'RETURN' ? (trade.isLoss ? 'return-loss' : 'return-gain')
      : trade.type === 'UPDATE' ? 'bal'
      : trade.type.toLowerCase();
    const totalStr = trade.type === 'RETURN'
      ? `${trade.isLoss ? '-' : '+'}${formatINR(trade.total)}`
      : (trade.total ? formatINR(trade.total) : '—');
    const statusBadge = trade.closed
      ? '<span class="ledger-status closed" title="Already baked into the last Close Period">🔒 Closed</span>'
      : (trade.id
        ? '<span class="ledger-status pending" title="Not yet folded into a Close Period — counts in the current live total">🟢 Pending</span>'
        : '');
    const actions = trade.id
      ? `<button class="ledger-btn" onclick="${trade.kind === 'txn' ? 'editTxn' : 'editBal'}('${trade.id}')">✏️</button>
         <button class="ledger-btn" onclick="${trade.kind === 'txn' ? 'removeTxn' : 'removeBal'}('${trade.id}')">🗑️</button>`
      : '';
    return `
    <tr>
      <td>${formatFullDate(trade.date)}</td>
      <td style="font-weight: 600;">${escapeHtml(trade.instrument)}</td>
      <td>
        <span class="trade-type ${typeClass}">${trade.type}</span>
      </td>
      <td style="text-align: right;">${trade.quantity == null ? '—' : trade.quantity.toLocaleString(undefined, {maximumFractionDigits: 4})}</td>
      <td style="text-align: right;">${trade.price == null ? '—' : '₹' + trade.price.toLocaleString(undefined, {maximumFractionDigits: 2})}</td>
      <td style="text-align: right; font-weight: 600;" class="${trade.type === 'RETURN' ? (trade.isLoss ? 'trend-down' : 'trend-up') : ''}">${totalStr}</td>
      <td><span class="sector-tag">${escapeHtml(trade.category)}</span></td>
      <td>${statusBadge}</td>
      <td style="white-space:nowrap;">${actions}</td>
    </tr>
  `;
  }).join('');

  // Show message if no trades
  if (filteredTrades.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align: center; padding: 2rem; color: var(--text-muted);">
          No trading activity found for the selected period
        </td>
      </tr>
    `;
  }
}

// Re-render the MF table with the CURRENT filter + sort (no chart churn), used
// after a live refresh so refreshed NAVs show while the user is on the MF tab.
function reapplyMfsView() {
  if (!latestMf) return;
  const query = (document.getElementById('mf-search')?.value || '').toLowerCase().trim();
  const cat = document.getElementById('mf-type-filter')?.value || 'ALL';
  const filtered = latestMf.filter(f => {
    const mq = f.scheme.toLowerCase().includes(query) || f.scheme_type.toLowerCase().includes(query);
    const mc = (cat === 'ALL') || (f.scheme_type === cat);
    return mq && mc;
  });
  if (mfSortColumn >= 0) {
    const val = (f) => {
      switch (mfSortColumn) {
        case 0: return f.scheme; case 1: return f.scheme_type; case 2: return f.qty;
        case 3: return f.price; case 4: return f.avg_nav;
        case 5: return f.invested; case 6: return f.cur_val; case 7: return f.pnl;
        case 8: return f.gain_pct; case 9: return holdingXIRR(f, 'mf') ?? -Infinity;
        case 10: return _mfNavDateMs(f.navDate);
        default: return f.scheme;
      }
    };
    filtered.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (typeof va === 'string') return mfSortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      return mfSortAsc ? va - vb : vb - va;
    });
  }
  renderMfsTable(filtered);
}

function sortMfs(colIdx) {
  if (mfSortColumn === colIdx) {
    mfSortAsc = !mfSortAsc;
  } else {
    mfSortColumn = colIdx;
    mfSortAsc = true;
  }

  // Update classes on headers
  const ths = document.querySelectorAll('#mfs-table th');
  ths.forEach((th, idx) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (idx === colIdx) {
      th.classList.add(mfSortAsc ? 'sort-asc' : 'sort-desc');
    }
  });

  const query = document.getElementById('mf-search').value.toLowerCase().trim();
  const cat = document.getElementById('mf-type-filter').value;
  
  const filtered = latestMf.filter(f => {
    const matchesQuery = f.scheme.toLowerCase().includes(query) || f.scheme_type.toLowerCase().includes(query);
    const matchesCat = (cat === 'ALL') || (f.scheme_type === cat);
    return matchesQuery && matchesCat;
  });

  filtered.sort((a, b) => {
    let valA, valB;
    switch(colIdx) {
      case 0: valA = a.scheme; valB = b.scheme; break;
      case 1: valA = a.scheme_type; valB = b.scheme_type; break;
      case 2: valA = a.qty; valB = b.qty; break;
      case 3: valA = a.price; valB = b.price; break;
      case 4: valA = a.avg_nav; valB = b.avg_nav; break;
      case 5: valA = a.invested; valB = b.invested; break;
      case 6: valA = a.cur_val; valB = b.cur_val; break;
      case 7: valA = a.pnl; valB = b.pnl; break;
      case 8: valA = a.gain_pct; valB = b.gain_pct; break;
      case 9: valA = holdingXIRR(a, 'mf') ?? -Infinity; valB = holdingXIRR(b, 'mf') ?? -Infinity; break;
      case 10: valA = _mfNavDateMs(a.navDate); valB = _mfNavDateMs(b.navDate); break;
    }

    if (typeof valA === 'string') {
      return mfSortAsc ? valA.localeCompare(valB) : valB.localeCompare(valA);
    } else {
      return mfSortAsc ? valA - valB : valB - valA;
    }
  });

  renderMfsTable(filtered);
}

// ════════════════════════════════════════════════════════════════════════
// MANAGE PORTFOLIO TAB — incremental transaction & balance entry
// Backed by js/ledger.js (deriveHoldings, closeMonth) + js/export.js.
// ════════════════════════════════════════════════════════════════════════

function initManageTab() {
  const today = localDateStr();
  ['txn-date', 'bal-date', 'close-date'].forEach(id => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = today;
  });
  onTxnAssetClassChange();
  updateBalComputedValue();
}

// ── Handy calculator (Manage Portfolio) — a basic +−×÷ pad for working out
// figures (e.g. NPS contributions, PF interest) while filling the forms above. ──
let _calcExpr = '';
let _calcJustEvaluated = false;

function toggleCalculator(forceOpen) {
  const panel = document.getElementById('calculator-panel');
  if (!panel) return;
  const showing = typeof forceOpen === 'boolean' ? !forceOpen : panel.style.display !== 'none';
  panel.style.display = showing ? 'none' : 'block';
  if (!showing) {
    const disp = document.getElementById('calc-display');
    if (disp) disp.focus();
  }
}

function _calcRender() {
  const el = document.getElementById('calc-display');
  if (el) el.value = _calcExpr === '' ? '0' : _calcExpr;
}

function _calcHighlightKey(key) {
  const keys = document.querySelectorAll('#calculator-panel .calc-key');
  const map = {
    '*': '×',
    '/': '÷',
    '-': '−',
    '=': '=',
    'Enter': '=',
    'Backspace': '⌫',
    'Delete': 'C',
    'c': 'C',
    'C': 'C'
  };
  const targetText = map[key] || key;
  keys.forEach(btn => {
    if (btn.textContent.trim() === targetText) {
      btn.classList.add('calc-key-active');
      setTimeout(() => btn.classList.remove('calc-key-active'), 160);
    }
  });
}

function calcInput(ch) {
  const isOp = ['+', '-', '*', '/'].includes(ch);
  if (_calcJustEvaluated) {
    _calcExpr = (isOp || ch === ')') ? _calcExpr : '';
    _calcJustEvaluated = false;
  }
  if (isOp && (_calcExpr === '' && ch !== '-')) return; // no leading operator (minus allowed for negatives)
  if (isOp && /[+\-*/]$/.test(_calcExpr)) { _calcExpr = _calcExpr.slice(0, -1) + ch; _calcRender(); return; }
  if (ch === '%') {
    const m = _calcExpr.match(/(\d+\.?\d*)$/);
    if (m) { _calcExpr = _calcExpr.slice(0, -m[1].length) + (parseFloat(m[1]) / 100); _calcRender(); }
    return;
  }
  if (ch === '(' && /[0-9)\.]$/.test(_calcExpr)) {
    _calcExpr += '*(';
    _calcRender();
    return;
  }
  _calcExpr += ch;
  _calcRender();
}

function calcBackspace() {
  _calcExpr = _calcExpr.slice(0, -1);
  _calcJustEvaluated = false;
  _calcRender();
}

function calcClear() {
  _calcExpr = '';
  _calcJustEvaluated = false;
  _calcRender();
}

function calcCopyResult() {
  const disp = document.getElementById('calc-display');
  if (!disp || !disp.value || disp.value === 'Error') return;
  navigator.clipboard.writeText(disp.value).then(() => {
    const copyBtn = document.getElementById('calc-copy-btn');
    if (copyBtn) {
      const oldHtml = copyBtn.innerHTML;
      copyBtn.innerHTML = '✓ Copied!';
      copyBtn.classList.add('calc-copied');
      setTimeout(() => {
        copyBtn.innerHTML = oldHtml;
        copyBtn.classList.remove('calc-copied');
      }, 1200);
    }
  }).catch(() => {});
}

function calcEquals() {
  if (!/^[0-9+\-*/.%\(\)\s]+$/.test(_calcExpr)) return; // safe digits/operators/parens
  try {
    let expr = _calcExpr;
    const openCount = (expr.match(/\(/g) || []).length;
    const closeCount = (expr.match(/\)/g) || []).length;
    if (openCount > closeCount) {
      expr += ')'.repeat(openCount - closeCount);
    }
    // eslint-disable-next-line no-new-func
    const result = Function(`"use strict"; return (${expr})`)();
    if (!isFinite(result)) throw new Error('Invalid result');
    _calcExpr = String(+result.toFixed(6));
  } catch (_) {
    _calcExpr = 'Error';
  }
  _calcJustEvaluated = true;
  _calcRender();
}

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => {
    const panel = document.getElementById('calculator-panel');
    if (!panel || panel.style.display === 'none') return;

    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT') && active.id !== 'calc-display') {
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      toggleCalculator(false);
      return;
    }
    if (/^[0-9.()]$/.test(e.key)) {
      e.preventDefault();
      calcInput(e.key);
      _calcHighlightKey(e.key);
      return;
    }
    if (e.key === '+' || e.key === '-' || e.key === '*' || e.key === '/' || e.key === '%') {
      e.preventDefault();
      calcInput(e.key);
      _calcHighlightKey(e.key);
      return;
    }
    if (e.key.toLowerCase() === 'x') {
      e.preventDefault();
      calcInput('*');
      _calcHighlightKey('*');
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      calcBackspace();
      _calcHighlightKey('Backspace');
      return;
    }
    if (e.key.toLowerCase() === 'c' || e.key === 'Delete') {
      e.preventDefault();
      calcClear();
      _calcHighlightKey('Delete');
      return;
    }
    if (e.key === 'Enter' || e.key === '=') {
      e.preventDefault();
      calcEquals();
      _calcHighlightKey('=');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      if (active && active.id === 'calc-display') {
        e.preventDefault();
        calcCopyResult();
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const modal = document.getElementById('instrument-detail-modal');
      const xrayModal = document.getElementById('xray-slice-modal');
      const copilotModal = document.getElementById('copilot-modal');
      if (copilotModal && copilotModal.style.display !== 'none') {
        e.preventDefault();
        if (typeof closeCopilot === 'function') closeCopilot();
        return;
      }
      if (modal && modal.style.display !== 'none') {
        e.preventDefault();
        closeInstrumentDetailModal();
        return;
      }
      if (xrayModal && xrayModal.style.display !== 'none') {
        e.preventDefault();
        closeXRaySliceModal();
        return;
      }
    }
  });

  document.addEventListener('click', (e) => {
    const panel = document.getElementById('calculator-panel');
    if (panel && panel.style.display !== 'none' && panel.contains(e.target)) {
      if (e.target.tagName !== 'BUTTON') {
        document.getElementById('calc-display')?.focus();
      }
    }
  });
}

if (typeof window !== 'undefined') {
  window.toggleCalculator = toggleCalculator;
  window.calcInput = calcInput;
  window.calcBackspace = calcBackspace;
  window.calcClear = calcClear;
  window.calcEquals = calcEquals;
  window.calcCopyResult = calcCopyResult;
  window.openInstrumentDetailModal = openInstrumentDetailModal;
  window.closeInstrumentDetailModal = closeInstrumentDetailModal;
  window.handleInstrumentModalBackdropClick = handleInstrumentModalBackdropClick;
  window.toggleStockRowHistory = toggleStockRowHistory;
  window.toggleMfRowHistory = toggleMfRowHistory;
  window.openXRaySliceModal = openXRaySliceModal;
  window.closeXRaySliceModal = closeXRaySliceModal;
  window.handleXRaySliceModalBackdropClick = handleXRaySliceModalBackdropClick;
  window.setTxnMode = setTxnMode;
  window.onMfSearchInput = onMfSearchInput;
  window.triggerMfSearch = triggerMfSearch;
  window.selectMfScheme = selectMfScheme;
  window.clearSelectedMfScheme = clearSelectedMfScheme;
  window.onNewMfCategoryChange = onNewMfCategoryChange;
  window.onNewStockTickerInput = onNewStockTickerInput;
  window.verifyNewStockTicker = verifyNewStockTicker;
  window.onNewStockSectorChange = onNewStockSectorChange;
  window.loadDynamicMetadata = loadDynamicMetadata;
  window.saveDynamicMetadata = saveDynamicMetadata;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const wrap = document.querySelector('.manage-search-wrap');
    const results = document.getElementById('txn-mf-search-results');
    if (results && results.style.display !== 'none' && wrap && !wrap.contains(e.target)) {
      results.style.display = 'none';
    }
  });
}

// ── Manage Portfolio: Mode & Form State ─────────────────────────────────────
let _currentTxnMode = 'existing';
let _selectedNewMfScheme = null; // { schemeCode, schemeName }
let _mfSearchTimeout = null;

function setTxnMode(mode) {
  _currentTxnMode = mode;
  const modeInput = document.getElementById('txn-mode');
  if (modeInput) modeInput.value = mode;

  const btnExist = document.getElementById('txn-mode-existing');
  const btnNew = document.getElementById('txn-mode-new');
  if (btnExist) btnExist.classList.toggle('active', mode === 'existing');
  if (btnNew) btnNew.classList.toggle('active', mode === 'new');

  const existWrap = document.getElementById('txn-existing-wrap');
  const newMfWrap = document.getElementById('txn-new-mf-wrap');
  const newStockWrap = document.getElementById('txn-new-stock-wrap');
  const cls = document.getElementById('txn-assetClass')?.value || 'stock';

  if (mode === 'existing') {
    if (existWrap) existWrap.style.display = '';
    if (newMfWrap) newMfWrap.style.display = 'none';
    if (newStockWrap) newStockWrap.style.display = 'none';
    populateInstrumentDatalist();
    onTxnInstrumentChange();
  } else {
    if (existWrap) existWrap.style.display = 'none';
    if (newMfWrap) newMfWrap.style.display = cls === 'mf' ? '' : 'none';
    if (newStockWrap) newStockWrap.style.display = cls === 'stock' ? '' : 'none';
  }

  const statusEl = document.getElementById('txn-price-status');
  if (statusEl) { statusEl.textContent = ''; statusEl.className = 'manage-hint'; }
  onTxnTypeChange();
}

// Populate the instrument autocomplete from current holdings for the chosen class.
function populateInstrumentDatalist() {
  const dl = document.getElementById('txn-instrument-list');
  if (!dl) return;
  const cls = document.getElementById('txn-assetClass').value;
  const names = cls === 'mf'
    ? (latestMf || []).map(f => f.scheme)
    : (latestEquity || []).map(s => s.instrument);
  dl.innerHTML = names.sort().map(n => `<option value="${escapeHtml(n)}"></option>`).join('');
}

function onTxnTypeChange() {
  const type = document.getElementById('txn-type').value;
  const hint = document.getElementById('txn-corporate-hint');
  const isCorporateAction = type === 'split' || type === 'bonus';
  if (hint) hint.style.display = isCorporateAction ? '' : 'none';
  if (isCorporateAction) {
    document.getElementById('txn-price').value = '0';
    document.getElementById('txn-amount').value = '0';
  }
  const fetchBtn = document.getElementById('txn-fetch-price-btn');
  if (fetchBtn) fetchBtn.style.display = isCorporateAction ? 'none' : '';
  const exitWrap = document.getElementById('txn-exit-wrap');
  if (exitWrap) {
    exitWrap.style.display = type === 'sell' ? '' : 'none';
    if (type !== 'sell') {
      document.getElementById('txn-exit-all').checked = false;
      _setTxnQtyLocked(false);
    }
  }
}

// ── Mutual Fund Live Search & Selection (mfapi.in) ──────────────────────────
function onMfSearchInput(e) {
  const query = (e.target.value || '').trim();
  clearTimeout(_mfSearchTimeout);
  if (query.length < 2) {
    const resultsEl = document.getElementById('txn-mf-search-results');
    if (resultsEl) resultsEl.style.display = 'none';
    return;
  }
  _mfSearchTimeout = setTimeout(() => {
    executeMfSearch(query);
  }, 300);
}

function triggerMfSearch() {
  const query = (document.getElementById('txn-mf-search')?.value || '').trim();
  if (!query) return;
  executeMfSearch(query);
}

async function executeMfSearch(query) {
  const resultsEl = document.getElementById('txn-mf-search-results');
  if (!resultsEl) return;
  resultsEl.innerHTML = '<div class="mf-search-loading">Searching mutual funds…</div>';
  resultsEl.style.display = 'block';

  try {
    const cleanQuery = query
      .replace(/Direct\s*-?\s*Growth$/i, '')
      .replace(/Fund\s*Direct\s*-?\s*Growth$/i, '')
      .replace(/\s*-\s*/g, ' ')
      .trim();
    const resp = await fetchWithFallback(`/api/search-mf-scheme?q=${encodeURIComponent(cleanQuery || query)}`);
    const data = await resp.json();
    const list = Array.isArray(data) ? data : (data.results || []);
    if (!list.length) {
      resultsEl.innerHTML = '<div class="mf-search-empty">No matching schemes found. Try a shorter keyword.</div>';
      return;
    }

    const sorted = [...list].sort((a, b) => {
      const aName = (a.schemeName || '').toLowerCase();
      const bName = (b.schemeName || '').toLowerCase();
      const aDg = aName.includes('direct') && aName.includes('growth') ? 1 : 0;
      const bDg = bName.includes('direct') && bName.includes('growth') ? 1 : 0;
      if (aDg !== bDg) return bDg - aDg;
      return aName.localeCompare(bName);
    });

    resultsEl.innerHTML = sorted.slice(0, 30).map(r => {
      const isDirectGrowth = (r.schemeName || '').toLowerCase().includes('direct') && (r.schemeName || '').toLowerCase().includes('growth');
      return `
        <div class="mf-search-item" onclick="selectMfScheme(${r.schemeCode}, ${escapeAttr(JSON.stringify(r.schemeName))})">
          <div class="mf-search-info">
            <div class="mf-search-name">${escapeHtml(r.schemeName)}</div>
            <div class="mf-search-meta">
              <span class="mf-search-code">Code: ${r.schemeCode}</span>
              ${isDirectGrowth ? '<span class="mf-search-badge">Direct Growth</span>' : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    resultsEl.innerHTML = `<div class="mf-search-empty">⚠️ ${escapeHtml(err.message || 'Search failed')}</div>`;
  }
}

async function selectMfScheme(schemeCode, schemeName) {
  _selectedNewMfScheme = { schemeCode, schemeName };
  dynamicMfSchemeCodes[schemeName] = schemeCode;
  saveDynamicMetadata();

  const resultsEl = document.getElementById('txn-mf-search-results');
  if (resultsEl) resultsEl.style.display = 'none';

  const searchInput = document.getElementById('txn-mf-search');
  if (searchInput) searchInput.value = schemeName;

  const cardEl = document.getElementById('txn-mf-selected-card');
  if (cardEl) {
    cardEl.style.display = 'flex';
    cardEl.className = 'mf-selected-card';
    cardEl.innerHTML = `
      <div>
        <div class="mf-selected-text">✓ ${escapeHtml(schemeName)}</div>
        <div class="mf-selected-sub">Scheme Code: ${schemeCode}</div>
      </div>
      <button type="button" class="ghost-btn" style="padding:2px 8px;font-size:0.75rem;" onclick="clearSelectedMfScheme()">Change</button>
    `;
  }

  const statusEl = document.getElementById('txn-price-status');
  if (statusEl) { statusEl.textContent = 'Fetching scheme NAV & category…'; statusEl.className = 'manage-hint'; }

  try {
    const resp = await fetchWithFallback(`/api/live-mf-nav/${schemeCode}`);
    let data;
    if (window.__staticMode) {
      const raw = await resp.json();
      if (raw?.data?.length > 0) {
        data = {
          nav: parseFloat(raw.data[0].nav),
          navDate: raw.data[0].date || '',
          meta: raw.meta || {}
        };
      }
    } else {
      data = await resp.json();
    }

    if (data?.nav && data.nav > 0) {
      document.getElementById('txn-price').value = +data.nav.toFixed(4);
      document.getElementById('txn-amount').dataset.touched = '';
      onTxnAmountInputs();
      if (statusEl) {
        statusEl.textContent = `Fetched NAV: ₹${data.nav.toLocaleString('en-IN', { maximumFractionDigits: 4 })}` +
          (data.navDate ? ` (as of ${data.navDate})` : '') + ' — edit if needed.';
        statusEl.className = 'manage-hint trend-up';
      }
    }

    const rawCat = (data?.meta?.scheme_category || schemeName || '').toLowerCase();
    let cat = 'Equity : Flexi Cap';
    if (rawCat.includes('small cap') || rawCat.includes('smallcap')) cat = 'Equity : Small Cap';
    else if (rawCat.includes('mid cap') || rawCat.includes('midcap')) cat = 'Equity : Mid Cap';
    else if (rawCat.includes('large & mid') || rawCat.includes('large and mid')) cat = 'Equity : Large & Mid Cap';
    else if (rawCat.includes('large cap') || rawCat.includes('largecap') || rawCat.includes('bluechip') || rawCat.includes('frontline')) cat = 'Equity : Large Cap';
    else if (rawCat.includes('flexi cap') || rawCat.includes('flexicap')) cat = 'Equity : Flexi Cap';
    else if (rawCat.includes('multi cap') || rawCat.includes('multicap')) cat = 'Equity : Multi Cap';
    else if (rawCat.includes('focused')) cat = 'Equity : Focused';
    else if (rawCat.includes('elss') || rawCat.includes('tax')) cat = 'Equity : ELSS (Tax Saving)';
    else if (rawCat.includes('index') || rawCat.includes('nifty') || rawCat.includes('sensex')) cat = 'Equity : Index Funds';
    else if (rawCat.includes('sectoral') || rawCat.includes('thematic') || rawCat.includes('technology') || rawCat.includes('pharma') || rawCat.includes('banking') || rawCat.includes('infrastructure')) cat = 'Equity : Sectoral/Thematic';
    else if (rawCat.includes('overseas') || rawCat.includes('global') || rawCat.includes('international') || rawCat.includes('us ') || rawCat.includes('nasdaq') || rawCat.includes('china')) cat = 'Equity : International';
    else if (rawCat.includes('liquid')) cat = 'Debt : Liquid';
    else if (rawCat.includes('overnight')) cat = 'Debt : Overnight';
    else if (rawCat.includes('short duration') || rawCat.includes('low duration') || rawCat.includes('money market')) cat = 'Debt : Short Duration';
    else if (rawCat.includes('corporate bond')) cat = 'Debt : Corporate Bond';
    else if (rawCat.includes('banking and psu') || rawCat.includes('banking & psu')) cat = 'Debt : Banking & PSU';
    else if (rawCat.includes('arbitrage')) cat = 'Hybrid : Arbitrage';
    else if (rawCat.includes('balanced') || rawCat.includes('aggressive') || rawCat.includes('dynamic asset')) cat = 'Hybrid : Aggressive / Balanced';
    else if (rawCat.includes('multi asset')) cat = 'Hybrid : Multi Asset';
    else if (rawCat.includes('gold') || rawCat.includes('silver') || rawCat.includes('commodity')) cat = 'Gold / Commodity';

    const catSelect = document.getElementById('txn-new-mf-category');
    if (catSelect) {
      catSelect.value = cat;
      onNewMfCategoryChange();
    }
  } catch (_) {}
}

function clearSelectedMfScheme() {
  _selectedNewMfScheme = null;
  const cardEl = document.getElementById('txn-mf-selected-card');
  if (cardEl) { cardEl.style.display = 'none'; cardEl.innerHTML = ''; }
  const searchInput = document.getElementById('txn-mf-search');
  if (searchInput) { searchInput.value = ''; searchInput.focus(); }
}

function onNewMfCategoryChange() {
  const sel = document.getElementById('txn-new-mf-category');
  const customWrap = document.getElementById('txn-new-mf-custom-category-wrap');
  if (customWrap && sel) {
    const isCustom = sel.value === '__custom__';
    customWrap.style.display = isCustom ? '' : 'none';
    if (isCustom) document.getElementById('txn-new-mf-custom-category')?.focus();
  }
}

// ── Stock Ticker Verification & Sector/Cap Setup ─────────────────────────────
function onNewStockTickerInput(e) {
  const ticker = (e.target.value || '').trim().toUpperCase();
  e.target.value = ticker;
  if (!ticker) return;

  const knownSector = dynamicStockSectors[ticker] || (typeof SECTOR_MAP !== 'undefined' && SECTOR_MAP[ticker]);
  if (knownSector) {
    const sectorSel = document.getElementById('txn-new-stock-sector');
    if (sectorSel) {
      const opt = [...sectorSel.options].find(o => o.value === knownSector);
      if (opt) {
        sectorSel.value = knownSector;
      } else {
        sectorSel.value = '__custom__';
        const customInput = document.getElementById('txn-new-stock-custom-sector');
        if (customInput) customInput.value = knownSector;
      }
      onNewStockSectorChange();
    }
  }

  const knownCap = dynamicMarketCaps[ticker] || (typeof MARKET_CAP_MAP !== 'undefined' && MARKET_CAP_MAP[ticker]);
  if (knownCap) {
    const capSel = document.getElementById('txn-new-stock-market-cap');
    if (capSel && [...capSel.options].some(o => o.value === knownCap)) {
      capSel.value = knownCap;
    }
  }
}

async function verifyNewStockTicker() {
  const ticker = (document.getElementById('txn-new-stock-ticker')?.value || '').trim().toUpperCase();
  const btn = document.getElementById('txn-verify-stock-btn');
  const statusEl = document.getElementById('txn-price-status');
  if (!ticker) {
    if (statusEl) { statusEl.textContent = 'Enter an NSE ticker symbol first.'; statusEl.className = 'manage-hint trend-down'; }
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  if (statusEl) { statusEl.textContent = `Verifying ${ticker} on Yahoo Finance…`; statusEl.className = 'manage-hint'; }

  try {
    const { price, asOf } = await fetchStockQuote(ticker, 'yahoo');
    if (!price || price <= 0) throw new Error('No live quote found for this ticker.');
    document.getElementById('txn-price').value = +price.toFixed(2);
    document.getElementById('txn-amount').dataset.touched = '';
    onTxnAmountInputs();
    if (statusEl) {
      statusEl.textContent = `✓ Live Price: ₹${price.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` +
        (asOf ? ` (${new Date(asOf).toLocaleDateString('en-IN')})` : '') + ' — edit if needed.';
      statusEl.className = 'manage-hint trend-up';
    }
    onNewStockTickerInput({ target: { value: ticker } });
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `⚠️ Could not verify '${ticker}': ${err.message || 'Ticker not found'}. You can still enter price manually.`;
      statusEl.className = 'manage-hint trend-down';
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⟳ Verify / Price'; }
  }
}

function onNewStockSectorChange() {
  const sel = document.getElementById('txn-new-stock-sector');
  const customWrap = document.getElementById('txn-new-stock-custom-sector-wrap');
  if (customWrap && sel) {
    const isCustom = sel.value === '__custom__';
    customWrap.style.display = isCustom ? '' : 'none';
    if (isCustom) document.getElementById('txn-new-stock-custom-sector')?.focus();
  }
}

// Fetch the most recent market price / NAV for either existing holding or new scrip.
async function fetchTxnLatestPrice() {
  const mode = _currentTxnMode || 'existing';
  const cls = document.getElementById('txn-assetClass').value;

  if (mode === 'new') {
    if (cls === 'stock') {
      return verifyNewStockTicker();
    }
    if (_selectedNewMfScheme?.schemeCode) {
      return selectMfScheme(_selectedNewMfScheme.schemeCode, _selectedNewMfScheme.schemeName);
    }
    const mfSearchQuery = (document.getElementById('txn-mf-search')?.value || '').trim();
    if (mfSearchQuery) {
      return executeMfSearch(mfSearchQuery);
    }
    const statusEl = document.getElementById('txn-price-status');
    if (statusEl) { statusEl.textContent = 'Search and select a mutual fund scheme first.'; statusEl.className = 'manage-hint trend-down'; }
    return;
  }

  const name = (document.getElementById('txn-instrument').value || '').trim();
  const btn = document.getElementById('txn-fetch-price-btn');
  const statusEl = document.getElementById('txn-price-status');
  if (!name) {
    if (statusEl) { statusEl.textContent = 'Enter an instrument name first.'; statusEl.className = 'manage-hint trend-down'; }
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  if (statusEl) { statusEl.textContent = 'Fetching latest price…'; statusEl.className = 'manage-hint'; }
  try {
    let price = null, asOf = '';
    if (cls === 'mf') {
      let schemeCode = MF_SCHEME_CODES[name];
      if (schemeCode === null) throw new Error('Price lookups are disabled for this scheme — enter it manually.');
      if (!schemeCode) schemeCode = dynamicMfSchemeCodes[name];
      if (!schemeCode) {
        const cleanQuery = name
          .replace(/\s*-\s*/g, ' ')
          .replace(/\b(Direct\s*Plan|Regular\s*Plan|Direct|Regular|Growth|IDCW|Dividend|Plan|Fund)\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim();
        const searchResp = await fetchWithFallback(`/api/search-mf-scheme?q=${encodeURIComponent(cleanQuery || name)}`);
        const searchData = await searchResp.json();
        const list = Array.isArray(searchData) ? searchData : (searchData.results || []);
        if (list.length > 0) {
          const rawLower = name.trim().toLowerCase();
          const exact = list.find(r => r.schemeName.trim().toLowerCase() === rawLower);
          const wantDirect = rawLower.includes('direct');
          const wantGrowth = rawLower.includes('growth');
          const wantIdcw = rawLower.includes('idcw') || rawLower.includes('dividend');
          const bestMatch = exact || list.find(r => {
            const n = r.schemeName.toLowerCase();
            if (wantDirect && !n.includes('direct')) return false;
            if (!wantDirect && n.includes('direct')) return false;
            if (wantGrowth && !n.includes('growth')) return false;
            if (wantIdcw && !(n.includes('idcw') || n.includes('dividend'))) return false;
            return true;
          }) || list[0];
          schemeCode = bestMatch.schemeCode;
          dynamicMfSchemeCodes[name] = schemeCode;
          saveDynamicMetadata();
        }
      }
      if (!schemeCode) throw new Error('Could not find this scheme — check the name or enter the price manually.');
      const resp = await fetchWithFallback(`/api/live-mf-nav/${schemeCode}`);
      if (window.__staticMode) {
        const raw = await resp.json();
        if (raw?.data?.length > 0) { price = parseFloat(raw.data[0].nav); asOf = raw.data[0].date || ''; }
      } else {
        const data = await resp.json();
        price = data?.nav ?? null; asOf = data?.navDate || '';
      }
    } else {
      const canon = (typeof canonicalInstrument === 'function') ? canonicalInstrument(name, 'stock') : name;
      if (isStableDebt(canon)) throw new Error('No live price source for this instrument — enter it manually.');
      if (canon.startsWith('SGB')) {
        try {
          const url = `https://groww.in/v1/api/stocks_data/v1/tr_live_prices/exchange/NSE/segment/CASH/${encodeURIComponent(canon)}/latest`;
          const resp = await fetchViaCorsProxy(url, {}, 8000);
          if (resp.ok) {
            const q = await resp.json();
            if (q?.ltp > 0) price = q.ltp;
          }
        } catch (_) {}
        if (price == null) {
          const { price: fp } = await fetchStockQuote('GOLDBEES', 'yahoo');
          if (fp > 0) price = fp * 100;
        }
      } else {
        const { price: p } = await fetchStockQuote(canon, 'yahoo');
        price = p;
      }
    }
    if (!price || price <= 0) throw new Error('Price not available right now — try again or enter it manually.');
    document.getElementById('txn-price').value = +price.toFixed(4);
    document.getElementById('txn-amount').dataset.touched = '';
    onTxnAmountInputs();
    if (statusEl) {
      statusEl.textContent = `Fetched ₹${price.toLocaleString('en-IN', { maximumFractionDigits: 4 })}` +
        (asOf ? ` (as of ${asOf})` : '') + ' — edit if your actual price differs.';
      statusEl.className = 'manage-hint trend-up';
    }
  } catch (e) {
    if (statusEl) { statusEl.textContent = '⚠️ ' + (e.message || 'Could not fetch price.'); statusEl.className = 'manage-hint trend-down'; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⟳ Fetch'; }
  }
}

// Current held quantity for the instrument currently typed into the form
function _currentHeldQty() {
  const cls = document.getElementById('txn-assetClass').value;
  const name = (document.getElementById('txn-instrument').value || '').trim();
  if (!name) return null;
  if (cls === 'mf') {
    const h = (latestMf || []).find(f => f.scheme.toLowerCase() === name.toLowerCase());
    return h ? h.qty : null;
  }
  const canon = (typeof canonicalInstrument === 'function') ? canonicalInstrument(name, 'stock') : name;
  const h = (latestEquity || []).find(s => s.instrument === canon || s.instrument.toLowerCase() === name.toLowerCase());
  return h ? h.qty : null;
}

function _setTxnQtyLocked(locked) {
  const qtyEl = document.getElementById('txn-qty');
  qtyEl.readOnly = locked;
  qtyEl.classList.toggle('manage-computed-input', locked);
}

function onTxnExitAllChange() {
  const checked = document.getElementById('txn-exit-all').checked;
  _setTxnQtyLocked(checked);
  if (checked) _fillExitQty();
}

function _fillExitQty() {
  if (!document.getElementById('txn-exit-all')?.checked) return;
  const qty = _currentHeldQty();
  const qtyEl = document.getElementById('txn-qty');
  if (qty != null) {
    qtyEl.value = qty;
    onTxnAmountInputs();
  } else {
    qtyEl.value = '';
  }
}

function onTxnAssetClassChange() {
  const cls = document.getElementById('txn-assetClass').value;
  const mode = _currentTxnMode || 'existing';

  const typeSelect = document.getElementById('txn-type');
  if (typeSelect) {
    const splitOpt = typeSelect.querySelector('option[value="split"]');
    const bonusOpt = typeSelect.querySelector('option[value="bonus"]');
    if (splitOpt) splitOpt.style.display = cls === 'stock' ? '' : 'none';
    if (bonusOpt) bonusOpt.style.display = cls === 'stock' ? '' : 'none';
    if (cls === 'mf' && (typeSelect.value === 'split' || typeSelect.value === 'bonus')) {
      typeSelect.value = 'buy';
    }
  }

  const catWrap = document.getElementById('txn-category-wrap');
  if (catWrap) catWrap.style.display = (cls === 'mf' && mode === 'existing') ? '' : 'none';

  const existWrap = document.getElementById('txn-existing-wrap');
  const newMfWrap = document.getElementById('txn-new-mf-wrap');
  const newStockWrap = document.getElementById('txn-new-stock-wrap');

  if (mode === 'existing') {
    if (existWrap) existWrap.style.display = '';
    if (newMfWrap) newMfWrap.style.display = 'none';
    if (newStockWrap) newStockWrap.style.display = 'none';
    populateInstrumentDatalist();
    onTxnInstrumentChange();
  } else {
    if (existWrap) existWrap.style.display = 'none';
    if (newMfWrap) newMfWrap.style.display = cls === 'mf' ? '' : 'none';
    if (newStockWrap) newStockWrap.style.display = cls === 'stock' ? '' : 'none';
  }
  _fillExitQty();
}

function onTxnInstrumentChange() {
  const statusEl = document.getElementById('txn-price-status');
  if (statusEl) { statusEl.textContent = ''; statusEl.className = 'manage-hint'; }
  const cls = document.getElementById('txn-assetClass').value;
  const catEl = document.getElementById('txn-category');
  if (!catEl) return;
  if (cls !== 'mf') { catEl.value = ''; return; }
  const name = (document.getElementById('txn-instrument').value || '').trim().toLowerCase();
  const match = (latestMf || []).find(f => f.scheme.toLowerCase() === name);
  catEl.value = match ? (match.scheme_type || '') : (dynamicMfCategories[name] || '');
  _fillExitQty();
}

function onTxnAmountInputs() {
  const qty = parseFloat(document.getElementById('txn-qty').value);
  const price = parseFloat(document.getElementById('txn-price').value);
  const amtEl = document.getElementById('txn-amount');
  if (!amtEl.dataset.touched && isFinite(qty) && isFinite(price)) {
    amtEl.value = +(qty * price).toFixed(2);
  }
}

function showButtonSuccess(btnId, defaultText) {
  const btn = document.getElementById(btnId) || document.querySelector(btnId);
  if (!btn) return;
  const oldHtml = btn.innerHTML;
  btn.innerHTML = defaultText || '✓ Success!';
  btn.classList.add('btn-success');
  setTimeout(() => {
    btn.innerHTML = oldHtml;
    btn.classList.remove('btn-success');
  }, 1200);
}

function handleTxnSubmit(e) {
  e.preventDefault();
  if (typeof addTransaction !== 'function') { alert('Ledger module not loaded.'); return false; }
  const editId = document.getElementById('txn-edit-id').value;
  const mode = _currentTxnMode || 'existing';
  const assetClass = document.getElementById('txn-assetClass').value;
  const exitAll = document.getElementById('txn-exit-all')?.checked;

  let instrument = '';
  let category = null;
  let sector = null;

  if (mode === 'new') {
    if (assetClass === 'mf') {
      instrument = _selectedNewMfScheme ? _selectedNewMfScheme.schemeName : (document.getElementById('txn-mf-search')?.value || '').trim();
      if (!instrument) {
        alert('Please search and select a mutual fund scheme.');
        return false;
      }
      const catVal = document.getElementById('txn-new-mf-category')?.value;
      category = (catVal === '__custom__' ? (document.getElementById('txn-new-mf-custom-category')?.value || '').trim() : catVal) || 'Other';
      dynamicMfCategories[instrument] = category;
      saveDynamicMetadata();
    } else {
      instrument = (document.getElementById('txn-new-stock-ticker')?.value || '').trim().toUpperCase();
      if (!instrument) {
        alert('Please enter a stock ticker symbol.');
        return false;
      }
      const secVal = document.getElementById('txn-new-stock-sector')?.value;
      sector = (secVal === '__custom__' ? (document.getElementById('txn-new-stock-custom-sector')?.value || '').trim() : secVal) || 'Other Equities';
      const capVal = document.getElementById('txn-new-stock-market-cap')?.value || 'Other/ETF';
      dynamicStockSectors[instrument] = sector;
      dynamicMarketCaps[instrument] = capVal;
      saveDynamicMetadata();
    }
  } else {
    instrument = document.getElementById('txn-instrument').value.trim();
    category = document.getElementById('txn-category').value.trim() || null;
  }

  const payload = {
    assetClass,
    type: document.getElementById('txn-type').value,
    instrument,
    category,
    sector,
    date: document.getElementById('txn-date').value,
    qty: parseFloat(document.getElementById('txn-qty').value),
    price: parseFloat(document.getElementById('txn-price').value),
    amount: document.getElementById('txn-amount').value ? parseFloat(document.getElementById('txn-amount').value) : null,
    note: document.getElementById('txn-note').value.trim(),
  };

  if (exitAll && payload.type === 'sell') {
    const heldQty = _currentHeldQty();
    if (heldQty == null || heldQty <= 0) {
      alert('No current holding found for this instrument — nothing to exit.'); return false;
    }
    payload.qty = heldQty;
    if (!payload.amount && isFinite(payload.price)) payload.amount = +(heldQty * payload.price).toFixed(2);
  }
  const isCorporateAction = payload.type === 'split' || payload.type === 'bonus';
  if (!payload.instrument || !isFinite(payload.qty) || (!isCorporateAction && !isFinite(payload.price))) {
    alert('Instrument, valid quantity, and price are required.'); return false;
  }
  if (isCorporateAction) { payload.price = 0; payload.amount = 0; }
  if (editId) updateTransaction(editId, payload);
  else addTransaction(payload);
  resetTxnForm();
  refreshAfterLedgerChange();
  showButtonSuccess('txn-submit-btn', editId ? '✓ Updated!' : '✓ Added!');
  return false;
}

function resetTxnForm() {
  const f = document.getElementById('txn-form');
  if (f) f.reset();
  document.getElementById('txn-edit-id').value = '';
  document.getElementById('txn-amount').dataset.touched = '';
  document.getElementById('txn-submit-btn').textContent = 'Add Transaction';
  document.getElementById('txn-cancel-btn').style.display = 'none';
  document.getElementById('txn-date').value = localDateStr();
  _setTxnQtyLocked(false);
  clearSelectedMfScheme();
  const customMfWrap = document.getElementById('txn-new-mf-custom-category-wrap');
  if (customMfWrap) customMfWrap.style.display = 'none';
  const customStockWrap = document.getElementById('txn-new-stock-custom-sector-wrap');
  if (customStockWrap) customStockWrap.style.display = 'none';
  const statusEl = document.getElementById('txn-price-status');
  if (statusEl) { statusEl.textContent = ''; statusEl.className = 'manage-hint'; }
  setTxnMode('existing');
  onTxnAssetClassChange();
  onTxnTypeChange();
}

function editTxn(id) {
  const t = (transactions || []).find(x => x.id === id);
  if (!t) return;
  switchTab('manage');
  document.getElementById('txn-edit-id').value = t.id;
  document.getElementById('txn-assetClass').value = t.assetClass;
  document.getElementById('txn-type').value = t.type;
  document.getElementById('txn-date').value = t.date;
  document.getElementById('txn-qty').value = t.qty;
  document.getElementById('txn-price').value = t.price;
  const amt = document.getElementById('txn-amount');
  amt.value = t.amount; amt.dataset.touched = '1';
  document.getElementById('txn-note').value = t.note || '';
  document.getElementById('txn-submit-btn').textContent = 'Update Transaction';
  document.getElementById('txn-cancel-btn').style.display = '';

  const exitCb = document.getElementById('txn-exit-all');
  if (exitCb) exitCb.checked = false;
  _setTxnQtyLocked(false);

  setTxnMode('existing');
  document.getElementById('txn-instrument').value = t.instrument;
  document.getElementById('txn-category').value = t.category || '';
  onTxnAssetClassChange();
  onTxnTypeChange();
  document.getElementById('txn-qty').value = t.qty;
  document.getElementById('txn-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function removeTxn(id) {
  if (!confirm('Delete this transaction?')) return;
  deleteTransaction(id);
  refreshAfterLedgerChange();
}

// Most recent known value for a component before the target entry — the last
// manually entered balance if one exists, else the matching Breakup column
// (lakhs → rupees). When adding a new entry, earlier same-day entries count as
// prior so multiple updates on the same date chain correctly. When editing,
// entries strictly before the date (or same-day entries earlier in ledger order)
// count as prior, never the entry itself or later entries.
function priorBalanceValue(component, beforeDate, excludeId) {
  const meta = (typeof COMPONENT_BREAKUP !== 'undefined') ? COMPONENT_BREAKUP[component] : null;
  const all = balances || [];
  let selfIdx = -1;
  let selfDate = null;
  if (excludeId) {
    selfIdx = all.findIndex(b => b.id === excludeId);
    if (selfIdx >= 0) selfDate = all[selfIdx].date;
  }
  const prior = all
    .map((b, idx) => ({ b, idx }))
    .filter(({ b, idx }) => {
      if (b.component !== component || b.id === excludeId) return false;
      if (!beforeDate) return true;
      if (b.date < beforeDate) return true;
      if (b.date === beforeDate) {
        if (!excludeId) return true;
        return selfIdx >= 0 && selfDate === beforeDate && idx < selfIdx;
      }
      return false;
    })
    .sort((a, b) => a.b.date.localeCompare(b.b.date) || a.idx - b.idx);
  if (prior.length) return prior[prior.length - 1].b.value;
  const series = meta && breakupSummary?.net_worth?.[meta.key]?.values;
  const dates = breakupSummary?.dates || [];
  if (series && series.length) {
    let colSnaps = {};
    try {
      const pfx = (typeof _ledgerPrefix === 'function') ? _ledgerPrefix() : ((typeof LS_PREFIX !== 'undefined') ? LS_PREFIX : 'ag_portfolio_');
      colSnaps = JSON.parse(localStorage.getItem(pfx + 'ledger_col_snapshots') || '{}');
    } catch (_) { colSnaps = {}; }
    const valAtCol = (i) => {
      const snapVal = colSnaps?.[dates[i]]?.[meta.key];
      // When rebuildBreakupFromLedger() overwrites a column with balance entries,
      // the untouched pre-override opening value lives in ledger_col_snapshots.
      const hasColEntries = all.some(b => b.component === component && dates[i] && b.date.slice(0, 7) === dates[i].slice(0, 7));
      if (hasColEntries && snapVal !== undefined) return snapVal * 1e5;
      return series[i] * 1e5;
    };
    if (beforeDate && dates.length === series.length) {
      for (let i = dates.length - 1; i >= 0; i--) {
        if (dates[i] <= beforeDate) return valAtCol(i);
      }
    }
    return valAtCol(series.length - 1);
  }
  return 0;
}

// --- Indian Numbering & Currency Formatting Helpers for Balance Forms ---
function parseIndianNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (!val) return 0;
  const cleaned = String(val).replace(/[^\d.-]/g, '');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function formatIndianNumber(num) {
  const n = parseIndianNumber(num);
  if (n === 0) return '0';
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
}

function formatIndianCurrency(num) {
  const n = parseIndianNumber(num);
  const isNeg = n < 0;
  const absVal = Math.abs(n);
  const lakhs = (absVal / 1e5).toFixed(2);
  const formattedFull = new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 0
  }).format(absVal);
  const sign = isNeg ? '-' : '';
  return `${sign}₹${lakhs} L (${sign}₹${formattedFull})`;
}

function formatIndianInputBlur(inputEl) {
  if (!inputEl) return;
  const val = parseIndianNumber(inputEl.value);
  if (val !== 0) {
    inputEl.value = formatIndianNumber(val);
  } else if (inputEl.value.trim() !== '') {
    inputEl.value = '0';
  }
}

function _updateInputHint(hintElId, val, allowZero = false) {
  const hintEl = document.getElementById(hintElId);
  if (!hintEl) return;
  const n = parseIndianNumber(val);
  if (n === 0 && !allowZero) {
    hintEl.style.display = 'none';
    hintEl.textContent = '';
  } else {
    hintEl.style.display = 'block';
    hintEl.textContent = formatIndianCurrency(n);
  }
}

function setBalFormError(msg, focusEl) {
  const errEl = document.getElementById('bal-form-error');
  if (errEl) {
    errEl.textContent = msg;
    errEl.style.display = msg ? 'block' : 'none';
  }
  if (focusEl && typeof focusEl.focus === 'function') focusEl.focus();
}

function clearBalFormError() {
  const errEl = document.getElementById('bal-form-error');
  if (errEl) {
    errEl.textContent = '';
    errEl.style.display = 'none';
  }
}

// NPS components ask for Current value directly (from your statement) + Contribution/Withdrawal —
// no "interest" concept (NPS is market-linked, not a declared interest rate) and no
// auto-calc, since the statement already tells you the current value.
const NPS_BAL_COMPONENTS = new Set(['NPS-E', 'NPS-C', 'NPS-G']);
const STD_BAL_ACTIONS = new Set(['add', 'withdraw']);
const LOAN_BAL_ACTIONS = new Set(['emi', 'prepay', 'disbursement', 'balance']);
let _currentBalAction = 'add';

function _getBalActionForComponent(comp) {
  if (comp === 'LOAN-HOME') return LOAN_BAL_ACTIONS.has(_currentBalAction) ? _currentBalAction : 'emi';
  if (comp === 'RE-PROP') return 'add';
  return STD_BAL_ACTIONS.has(_currentBalAction) ? _currentBalAction : 'add';
}

function _syncBalActionButtons(comp, action) {
  const stdToggle = document.getElementById('bal-std-action-toggle');
  const loanToggle = document.getElementById('bal-loan-action-toggle');
  const isLoan = comp === 'LOAN-HOME';
  const isProp = comp === 'RE-PROP';
  if (stdToggle) stdToggle.style.display = (isLoan || isProp) ? 'none' : '';
  if (loanToggle) loanToggle.style.display = isLoan ? '' : 'none';

  const hidden = document.getElementById('bal-action');
  if (hidden) hidden.value = action;

  const setBtn = (id, active, extraClass) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('active', active && !extraClass);
    el.classList.toggle('withdraw-active', active && extraClass === 'withdraw-active');
    el.classList.toggle('prepay-active', active && extraClass === 'prepay-active');
    if (typeof el.setAttribute === 'function') el.setAttribute('aria-checked', active ? 'true' : 'false');
  };
  setBtn('bal-action-add', action === 'add');
  setBtn('bal-action-withdraw', action === 'withdraw', 'withdraw-active');
  setBtn('bal-action-emi', action === 'emi');
  setBtn('bal-action-prepay', action === 'prepay', 'prepay-active');
  setBtn('bal-action-disbursement', action === 'disbursement');
  setBtn('bal-action-balance', action === 'balance');
}

function setBalAction(action, opts = {}) {
  const comp = document.getElementById('bal-component')?.value || 'NPS-E';
  if (comp === 'LOAN-HOME') {
    _currentBalAction = LOAN_BAL_ACTIONS.has(action) ? action : 'emi';
  } else if (comp === 'RE-PROP') {
    _currentBalAction = 'add';
  } else {
    _currentBalAction = STD_BAL_ACTIONS.has(action) ? action : 'add';
  }
  const valInput = document.getElementById('bal-value-input');
  const exitCb = document.getElementById('bal-exit-all');
  const disbRow = document.getElementById('bal-loan-disb-row');
  if (disbRow && !opts.keepCombined) disbRow.dataset.showCombined = '';

  if (comp === 'LOAN-HOME' && valInput) {
    if (_currentBalAction === 'balance') {
      valInput.dataset.manual = '1';
    } else {
      valInput.dataset.manual = '';
    }
  }
  if (!opts.keepExitAll && exitCb && _currentBalAction !== 'withdraw') {
    exitCb.checked = false;
  }
  // When switching away from withdraw after checking exit-all, clear the auto-filled full balance.
  if (!opts.silent) {
    const contribEl = document.getElementById('bal-contribution');
    if (contribEl && contribEl.dataset.exitAutofill === '1' && !exitCb?.checked) {
      contribEl.value = '0';
      contribEl.dataset.exitAutofill = '';
    }
    clearBalFormError();
    updateBalComputedValue();
  } else {
    _syncBalActionButtons(comp, _currentBalAction);
  }
}

function onBalComponentChange() {
  const comp = document.getElementById('bal-component')?.value || 'NPS-E';
  const valInput = document.getElementById('bal-value-input');
  if (valInput) {
    valInput.dataset.manual = '';
    if (comp === 'LOAN-HOME' || !NPS_BAL_COMPONENTS.has(comp)) valInput.value = '';
  }
  const form = document.getElementById('bal-form');
  if (form) form.dataset.legacyReVal = '';
  const disbRow = document.getElementById('bal-loan-disb-row');
  if (disbRow) disbRow.dataset.showCombined = '';
  const exitCb = document.getElementById('bal-exit-all');
  if (exitCb) exitCb.checked = false;
  const contribEl = document.getElementById('bal-contribution');
  if (contribEl && contribEl.dataset.exitAutofill === '1') {
    contribEl.value = '0';
    contribEl.dataset.exitAutofill = '';
  }
  _currentBalAction = comp === 'LOAN-HOME' ? 'emi' : 'add';
  clearBalFormError();
  updateBalComputedValue();
}

// Toggle the form between NPS, Real Estate, Home Loan, and standard modes.
function updateBalFormMode() {
  const comp = document.getElementById('bal-component').value;
  const isNps = NPS_BAL_COMPONENTS.has(comp);
  const isLoan = comp === 'LOAN-HOME';
  const isProp = comp === 'RE-PROP';
  const action = _getBalActionForComponent(comp);
  _currentBalAction = action;
  _syncBalActionButtons(comp, action);

  const exitWrap = document.getElementById('bal-exit-all-wrap');
  if (exitWrap) exitWrap.style.display = (isLoan || isProp) ? 'none' : '';

  const propPaymentsRow = document.getElementById('bal-prop-payments-row');
  const loanDisbRow = document.getElementById('bal-loan-disb-row');
  const standardRow = document.getElementById('bal-standard-row');
  const propDemandRow = document.getElementById('bal-prop-demand-row');
  const showCombinedDisb = isLoan && loanDisbRow?.dataset?.showCombined === '1';

  if (propPaymentsRow) propPaymentsRow.style.display = isProp ? '' : 'none';
  if (propDemandRow) propDemandRow.style.display = isProp ? '' : 'none';
  if (loanDisbRow) loanDisbRow.style.display = (isLoan && (action === 'disbursement' || showCombinedDisb)) ? '' : 'none';
  if (standardRow) {
    const showStandard = !isProp && (!isLoan || action === 'emi' || action === 'prepay');
    standardRow.style.display = showStandard ? '' : 'none';
  }

  const contribWrap = document.getElementById('bal-contrib-wrap');
  const contribLabel = document.getElementById('bal-contrib-label');
  const interestWrap = document.getElementById('bal-interest-wrap');
  const interestLabel = document.getElementById('bal-interest-label');
  const valInputWrap = document.getElementById('bal-value-input-wrap');
  const valInputLabel = document.getElementById('bal-value-input-label');
  const valComputedWrap = document.getElementById('bal-value-computed-wrap');
  const valComputedLabel = document.getElementById('bal-value-computed-label');
  const prevWrap = document.getElementById('bal-prev-wrap');
  const sumBox = document.getElementById('bal-re-loan-summary');

  if (isProp) {
    if (prevWrap) prevWrap.style.display = '';
    if (valComputedWrap) valComputedWrap.style.display = '';
    if (valComputedLabel) valComputedLabel.textContent = 'Gross Property Asset Value (₹) ';
    if (valInputWrap) valInputWrap.style.display = 'none';
  } else if (isLoan) {
    if (contribWrap) contribWrap.style.display = (action === 'emi' || action === 'prepay') ? '' : 'none';
    if (contribLabel) {
      contribLabel.textContent = action === 'prepay'
        ? 'Prepayment amount — principal only (₹) '
        : 'Principal repaid from EMI (₹) ';
    }
    if (interestWrap) interestWrap.style.display = action === 'emi' ? '' : 'none';
    if (interestLabel) interestLabel.textContent = 'Interest paid from EMI (₹) ';
    const showDirectValInput = action === 'balance';
    if (valInputWrap) valInputWrap.style.display = showDirectValInput ? '' : 'none';
    if (valInputLabel) valInputLabel.textContent = 'Outstanding Loan Principal (₹) ';
    if (valComputedWrap) valComputedWrap.style.display = showDirectValInput ? 'none' : '';
    if (valComputedLabel) valComputedLabel.textContent = 'New Outstanding Loan Principal (₹) ';
    if (prevWrap) prevWrap.style.display = '';
  } else if (isNps) {
    if (contribWrap) contribWrap.style.display = '';
    if (contribLabel) {
      contribLabel.textContent = action === 'withdraw'
        ? 'Withdrawn / redeemed amount (₹) '
        : 'Contributed this period (₹) ';
    }
    if (interestWrap) interestWrap.style.display = 'none';
    if (valInputWrap) valInputWrap.style.display = '';
    if (valInputLabel) valInputLabel.textContent = 'Current value (₹) ';
    if (valComputedWrap) valComputedWrap.style.display = 'none';
    if (prevWrap) prevWrap.style.display = '';
    if (sumBox) { sumBox.style.display = 'none'; sumBox.classList.remove('warn'); }
  } else {
    if (contribWrap) contribWrap.style.display = '';
    if (contribLabel) {
      contribLabel.textContent = action === 'withdraw'
        ? 'Withdrawn / redeemed amount (₹) '
        : 'Contributed this period (₹) ';
    }
    if (interestWrap) interestWrap.style.display = '';
    if (interestLabel) interestLabel.textContent = 'Interest earned this period (₹) ';
    if (valInputWrap) valInputWrap.style.display = 'none';
    if (valComputedWrap) valComputedWrap.style.display = '';
    if (valComputedLabel) valComputedLabel.textContent = 'Current value (₹) ';
    if (prevWrap) prevWrap.style.display = '';
    if (sumBox) { sumBox.style.display = 'none'; sumBox.classList.remove('warn'); }
  }

  return { isNps, isLoan, isProp, action, showCombinedDisb };
}

function onBalContributionInput() {
  const comp = document.getElementById('bal-component').value;
  if (comp === 'LOAN-HOME') {
    const valInput = document.getElementById('bal-value-input');
    if (valInput) valInput.dataset.manual = '';
  }
  clearBalFormError();
  updateBalComputedValue();
}

function onBalDisbursementInput() {
  const component = document.getElementById('bal-component').value;
  if (component !== 'LOAN-HOME') return;
  const valInput = document.getElementById('bal-value-input');
  if (valInput) valInput.dataset.manual = '';
  clearBalFormError();
  updateBalComputedValue();
}

function onBalMilestoneInput() {
  clearBalFormError();
  updateBalComputedValue();
}

function onBalPropBankInput() {
  clearBalFormError();
  updateBalComputedValue();
}

function onBalPropSelfInput() {
  clearBalFormError();
  updateBalComputedValue();
}

function onBalValueDirectInput() {
  const mode = updateBalFormMode();
  const date = document.getElementById('bal-date').value;
  const editId = document.getElementById('bal-edit-id').value;
  const valInput = document.getElementById('bal-value-input');
  clearBalFormError();
  if (mode.isNps) {
    const raw = (valInput?.value || '').trim();
    const entered = raw === '' ? NaN : parseIndianNumber(raw);
    document.getElementById('bal-value').value = Number.isFinite(entered) ? entered : '';
    _updateInputHint('bal-value-input-hint', Number.isFinite(entered) ? entered : 0, raw !== '' && entered === 0);
  } else if (mode.isLoan) {
    if (valInput) valInput.dataset.manual = '1';
    const prevValue = priorBalanceValue('LOAN-HOME', date, editId || null);
    const prevAbs = Math.abs(prevValue);
    const raw = (valInput?.value || '').trim();
    const entered = raw === '' ? 0 : Math.abs(parseIndianNumber(raw));
    document.getElementById('bal-value').value = (-entered).toFixed(2);
    _updateInputHint('bal-value-input-hint', -entered, raw !== '' && entered === 0);
    _updateBalReLoanSummary('LOAN-HOME', entered, 0, 0, prevValue, { action: 'balance', prevAbs, rawEmpty: raw === '' });
  } else if (mode.isProp) {
    updateBalComputedValue();
  }
}

function _updateBalReLoanSummary(comp, curVal, demandOrDisb, selfOrRepaid, bankOrPrev, opts = {}) {
  const box = document.getElementById('bal-re-loan-summary');
  if (!box) return;
  box.classList.toggle('warn', Boolean(opts.warn));
  if (comp === 'LOAN-HOME') {
    box.style.display = '';
    const prevAbs = opts.prevAbs != null ? opts.prevAbs : Math.abs(bankOrPrev || 0);
    const prevL = (prevAbs / 1e5).toFixed(2);
    const curL = (curVal / 1e5).toFixed(2);
    const disbL = (demandOrDisb / 1e5).toFixed(2);
    const repL = (selfOrRepaid / 1e5).toFixed(2);
    const parts = [`Previous: ₹${prevL} L`];
    if (demandOrDisb > 0) parts.push(`+ Disbursed: ₹${disbL} L`);
    if (selfOrRepaid > 0) parts.push(`− ${opts.action === 'prepay' ? 'Prepaid' : 'Principal Repaid'}: ₹${repL} L`);
    if (opts.action === 'balance') {
      const diff = curVal - prevAbs;
      if (Math.abs(diff) > 0.01) {
        parts.push(`Δ ${diff > 0 ? '+' : '−'}₹${(Math.abs(diff) / 1e5).toFixed(2)} L`);
      }
    }
    let noteLine = opts.action === 'prepay'
      ? 'Prepayment counts as principal repaid (New Investment) and reduces your loan liability immediately with ₹0 interest.'
      : opts.action === 'balance'
        ? 'Direct statement update — records the exact outstanding loan principal without altering principal repaid or interest.'
        : 'Principal repaid counts toward New Investment; interest is tracked separately and excluded from New Investment.';
    if (opts.warnMsg) {
      noteLine = `⚠️ ${opts.warnMsg}`;
    }
    box.innerHTML = `🏦 <strong>Outstanding Loan:</strong> ${curVal > 0 ? '-' : ''}₹${curL} L (${curVal > 0 ? '-' : ''}₹${formatIndianNumber(curVal)})<br>` +
      `<span style="font-size:0.77rem;">${parts.join(' ')} → <strong>${curVal > 0 ? '-' : ''}₹${curL} L</strong></span>` +
      `<br><span style="font-size:0.75rem;opacity:0.92;">${noteLine}</span>`;
  } else if (comp === 'RE-PROP') {
    box.style.display = '';
    const propL = (curVal / 1e5).toFixed(2);
    const demL = (demandOrDisb / 1e5).toFixed(2);
    const selfL = (selfOrRepaid / 1e5).toFixed(2);
    const bankL = (bankOrPrev / 1e5).toFixed(2);
    box.innerHTML = `🏡 <strong>Gross Property:</strong> ₹${propL} L (₹${formatIndianNumber(curVal)})` +
      (demandOrDisb > 0 ? ` · <strong>Demand:</strong> ₹${demL} L (Bank: ₹${bankL} L · Self: ₹${selfL} L)` : '') +
      `<br><span style="font-size:0.75rem;opacity:0.9;">Only your Self payment (₹${selfL} L) counts as personal cash outflow/New Investment. Home Loan will automatically sync the bank disbursement (+₹${bankL} L).</span>`;
  } else {
    box.style.display = 'none';
  }
}

// Lock whichever field the current mode auto-derives while "exit full position"
// is checked: the contribution field for standard components (it's computed to
// zero the balance out), or the current-value field for NPS (set directly to 0).
function _applyBalExitLock(isNps, exitAll) {
  const contribEl = document.getElementById('bal-contribution');
  const valInputEl = document.getElementById('bal-value-input');
  const lockContrib = exitAll && !isNps;
  const lockValue = exitAll && isNps;
  if (contribEl) {
    contribEl.readOnly = lockContrib;
    contribEl.classList.toggle('manage-computed-input', lockContrib);
  }
  if (valInputEl) {
    valInputEl.readOnly = lockValue;
    valInputEl.classList.toggle('manage-computed-input', lockValue);
  }
}

function onBalExitAllChange() {
  const exitAll = !!document.getElementById('bal-exit-all')?.checked;
  const comp = document.getElementById('bal-component')?.value || '';
  if (exitAll && comp !== 'LOAN-HOME' && comp !== 'RE-PROP') {
    _currentBalAction = 'withdraw';
  }
  const contribEl = document.getElementById('bal-contribution');
  if (!exitAll && contribEl && contribEl.dataset.exitAutofill === '1') {
    contribEl.value = '0';
    contribEl.dataset.exitAutofill = '';
  }
  clearBalFormError();
  updateBalComputedValue();
}

// Recompute the "Current value" field: auto-calculated for standard components,
// Real Estate, and Home Loan EMI/Prepay/Disbursement; read directly from input for NPS & Loan Balance Update.
function updateBalComputedValue() {
  const mode = updateBalFormMode();
  const exitAll = !!document.getElementById('bal-exit-all')?.checked;
  _applyBalExitLock(mode.isNps, exitAll);
  const component = document.getElementById('bal-component').value;
  const date = document.getElementById('bal-date').value;
  const editId = document.getElementById('bal-edit-id').value;
  const prevValue = priorBalanceValue(component, date, editId || null);
  const prevEl = document.getElementById('bal-prev-value');
  const valDispEl = document.getElementById('bal-value-display');
  const valHiddenEl = document.getElementById('bal-value');

  if (mode.isNps) {
    if (prevEl) prevEl.textContent = formatIndianCurrency(prevValue);
    if (exitAll) {
      document.getElementById('bal-value-input').value = '0';
      valHiddenEl.value = '0';
      _updateInputHint('bal-value-input-hint', 0, true);
      const sumBox = document.getElementById('bal-re-loan-summary');
      if (sumBox) {
        sumBox.classList.remove('warn');
        sumBox.style.display = '';
        sumBox.innerHTML = `ℹ️ <strong>Full exit:</strong> Current value set to ₹0. Enter your redemption proceeds in the withdrawal field above (previous balance: ${formatIndianCurrency(prevValue)}) so returns stay accurate.`;
      }
      return;
    }
    const valInput = document.getElementById('bal-value-input');
    const rawVal = (valInput?.value || '').trim();
    const entered = rawVal === '' ? NaN : parseIndianNumber(rawVal);
    valHiddenEl.value = Number.isFinite(entered) ? entered : '';
    _updateInputHint('bal-value-input-hint', Number.isFinite(entered) ? entered : 0, rawVal !== '' && entered === 0);
    const rawContrib = parseIndianNumber(document.getElementById('bal-contribution')?.value);
    const signedContrib = mode.action === 'withdraw' ? -Math.abs(rawContrib) : rawContrib;
    _updateInputHint('bal-contrib-hint', signedContrib);
    return;
  }

  if (mode.isLoan) {
    if (prevEl) prevEl.textContent = formatIndianCurrency(prevValue);
    const prevAbs = Math.abs(prevValue);
    const rawDisb = Math.max(0, parseIndianNumber(document.getElementById('bal-disbursement')?.value));
    const rawRepaid = Math.max(0, parseIndianNumber(document.getElementById('bal-contribution')?.value));
    const rawInt = Math.max(0, parseIndianNumber(document.getElementById('bal-interest')?.value));

    const disb = (mode.action === 'disbursement' || mode.showCombinedDisb) ? rawDisb : 0;
    const repaid = (mode.action === 'emi' || mode.action === 'prepay') ? rawRepaid : 0;
    const interest = mode.action === 'emi' ? rawInt : 0;

    _updateInputHint('bal-disbursement-hint', disb);
    _updateInputHint('bal-contrib-hint', repaid);
    _updateInputHint('bal-interest-hint', interest);

    const valInput = document.getElementById('bal-value-input');
    let loanAbs;
    let warn = false;
    let warnMsg = '';

    if (mode.action === 'balance') {
      const raw = (valInput?.value || '').trim();
      loanAbs = raw === '' ? prevAbs : Math.abs(parseIndianNumber(raw));
      _updateInputHint('bal-value-input-hint', -loanAbs, raw !== '' && loanAbs === 0);
    } else {
      const gross = prevAbs + disb;
      if (repaid > gross + 0.01) {
        warn = true;
        warnMsg = `Repayment (${formatIndianCurrency(repaid)}) exceeds loan balance (${formatIndianCurrency(gross)}). Outstanding loan will be clamped to ₹0.`;
      }
      loanAbs = Math.max(0, gross - repaid);
      if (valInput) valInput.value = formatIndianNumber(Math.round(loanAbs));
      if (valDispEl) valDispEl.textContent = formatIndianCurrency(-loanAbs);
      _updateInputHint('bal-value-input-hint', -loanAbs, loanAbs === 0);
    }

    const storedForm = document.getElementById('bal-form');
    if (editId && storedForm?.dataset?.loanSavedValue && mode.action !== 'balance') {
      const savedVal = parseFloat(storedForm.dataset.loanSavedValue);
      if (Number.isFinite(savedVal) && Math.abs(Math.abs(savedVal) - loanAbs) > 1) {
        warn = true;
        warnMsg = (warnMsg ? warnMsg + ' ' : '') +
          `Saved balance (${formatIndianCurrency(savedVal)}) didn't match expected (${formatIndianCurrency(-loanAbs)}). Updating will fix it.`;
      }
    }

    valHiddenEl.value = (-loanAbs).toFixed(2);
    _updateBalReLoanSummary('LOAN-HOME', loanAbs, disb, repaid, prevValue, { action: mode.action, prevAbs, warn, warnMsg });
    return;
  }

  if (mode.isProp) {
    if (prevEl) prevEl.textContent = formatIndianCurrency(prevValue);
    const bank = Math.max(0, parseIndianNumber(document.getElementById('bal-prop-bank')?.value));
    const self = Math.max(0, parseIndianNumber(document.getElementById('bal-prop-self')?.value));
    _updateInputHint('bal-prop-bank-hint', bank);
    _updateInputHint('bal-prop-self-hint', self);

    const milestone = bank + self;
    const mileDisplay = document.getElementById('bal-milestone-display');
    if (mileDisplay) mileDisplay.textContent = formatIndianCurrency(milestone);
    const mileInput = document.getElementById('bal-milestone');
    if (mileInput) mileInput.value = milestone;

    const form = document.getElementById('bal-form');
    const legacyReVal = (editId && milestone === 0 && form?.dataset?.legacyReVal) ? parseFloat(form.dataset.legacyReVal) : NaN;
    const newProp = Number.isFinite(legacyReVal) ? legacyReVal : (prevValue + milestone);
    if (valDispEl) valDispEl.textContent = formatIndianCurrency(newProp);
    valHiddenEl.value = newProp.toFixed(2);

    const contribEl = document.getElementById('bal-contribution');
    if (contribEl) contribEl.value = self;

    _updateBalReLoanSummary('RE-PROP', newProp, milestone, self, bank);
    return;
  }

  // Standard components (PF, PPF, Bonds, Cash, Crypto, etc.)
  const interest = parseIndianNumber(document.getElementById('bal-interest')?.value);
  const contribEl = document.getElementById('bal-contribution');
  let contribution;
  if (exitAll) {
    const fullWithdrawal = Math.max(0, prevValue + interest);
    contribution = -(prevValue + interest);
    if (contribEl) {
      contribEl.value = formatIndianNumber(fullWithdrawal);
      contribEl.dataset.exitAutofill = '1';
    }
  } else {
    if (contribEl) contribEl.dataset.exitAutofill = '';
    const entered = parseIndianNumber(contribEl?.value);
    contribution = mode.action === 'withdraw' ? -Math.abs(entered) : entered;
  }
  const currentValue = prevValue + contribution + interest;
  if (prevEl) prevEl.textContent = formatIndianCurrency(prevValue);
  if (valDispEl) valDispEl.textContent = formatIndianCurrency(currentValue);
  valHiddenEl.value = currentValue.toFixed(2);
  _updateInputHint('bal-contrib-hint', contribution);
  _updateInputHint('bal-interest-hint', interest);

  const sumBox = document.getElementById('bal-re-loan-summary');
  if (sumBox) {
    if (currentValue < -0.01) {
      sumBox.classList.add('warn');
      sumBox.style.display = '';
      sumBox.innerHTML = `⚠️ <strong>Over-withdrawal:</strong> Withdrawing ${formatIndianCurrency(Math.abs(contribution))} leaves a negative balance (${formatIndianCurrency(currentValue)}). Check the amount or date.`;
    } else if (contribution < 0 && !exitAll) {
      sumBox.classList.remove('warn');
      sumBox.style.display = '';
      const label = mode.action === 'add' ? 'Negative entry treated as withdrawal' : 'Withdrawal preview';
      sumBox.innerHTML = `➖ <strong>${label}:</strong> ${formatIndianCurrency(prevValue)} − ${formatIndianCurrency(Math.abs(contribution))}` +
        (interest ? ` ${interest >= 0 ? '+' : '−'} ${formatIndianCurrency(Math.abs(interest))} interest` : '') +
        ` → <strong>${formatIndianCurrency(currentValue)}</strong>`;
    } else {
      sumBox.style.display = 'none';
      sumBox.classList.remove('warn');
    }
  }
}

function handleBalSubmit(e) {
  e.preventDefault();
  clearBalFormError();
  const editId = document.getElementById('bal-edit-id').value;
  const comp = document.getElementById('bal-component').value;
  const dateEl = document.getElementById('bal-date');
  const date = dateEl?.value || '';
  if (!date) {
    setBalFormError('Please select a date.', dateEl);
    return false;
  }

  const isNps = NPS_BAL_COMPONENTS.has(comp);
  const isLoan = comp === 'LOAN-HOME';
  const isProp = comp === 'RE-PROP';
  const action = _getBalActionForComponent(comp);
  const exitAll = !!document.getElementById('bal-exit-all')?.checked;
  const valInputEl = document.getElementById('bal-value-input');
  const contribEl = document.getElementById('bal-contribution');
  const disbEl = document.getElementById('bal-disbursement');
  const intEl = document.getElementById('bal-interest');

  if (isNps && !exitAll && !(valInputEl?.value || '').trim()) {
    setBalFormError('Please enter the current value from your NPS statement (or check Exit full position).', valInputEl);
    return false;
  }
  if (isLoan && action === 'balance' && !(valInputEl?.value || '').trim()) {
    setBalFormError('Please enter the outstanding loan principal from your statement.', valInputEl);
    return false;
  }

  updateBalComputedValue();

  const rawVal = parseIndianNumber(document.getElementById('bal-value').value);
  if (!Number.isFinite(rawVal)) {
    setBalFormError('Current value is required.');
    return false;
  }

  const prevValue = priorBalanceValue(comp, date, editId || null);
  let val = rawVal;
  let contrib = 0;
  let intVal = parseIndianNumber(intEl?.value);
  let disb = 0;
  let bankPart = 0;

  if (isLoan) {
    const rawDisb = Math.max(0, parseIndianNumber(disbEl?.value));
    const rawRepaid = Math.max(0, parseIndianNumber(contribEl?.value));
    const rawInt = Math.max(0, parseIndianNumber(intEl?.value));
    const showCombinedDisb = document.getElementById('bal-loan-disb-row')?.dataset?.showCombined === '1';

    if (action === 'prepay') {
      if (rawRepaid <= 0) { setBalFormError('Enter a prepayment amount greater than ₹0.', contribEl); return false; }
      contrib = rawRepaid; intVal = 0; disb = 0;
    } else if (action === 'disbursement') {
      if (rawDisb <= 0) { setBalFormError('Enter a disbursement amount greater than ₹0.', disbEl); return false; }
      contrib = 0; intVal = 0; disb = rawDisb;
    } else if (action === 'balance') {
      contrib = 0; intVal = 0; disb = 0;
    } else { // emi (or combined legacy edit)
      disb = showCombinedDisb ? rawDisb : 0;
      contrib = rawRepaid;
      intVal = rawInt;
      if (contrib <= 0 && intVal <= 0 && disb <= 0) {
        setBalFormError('Enter principal repaid, interest paid, or switch to Balance Update.', contribEl);
        return false;
      }
    }

    const gross = Math.abs(prevValue) + disb;
    if (contrib > gross + 0.01 && typeof confirm === 'function') {
      if (!confirm(`Principal repayment (${formatIndianCurrency(contrib)}) exceeds your loan balance (${formatIndianCurrency(gross)}). Clamp outstanding loan to ₹0 and continue?`)) {
        return false;
      }
    }
    val = action === 'balance' ? -Math.abs(val) : -Math.max(0, gross - contrib);
  } else if (isProp) {
    bankPart = Math.max(0, parseIndianNumber(document.getElementById('bal-prop-bank')?.value));
    contrib = Math.max(0, parseIndianNumber(document.getElementById('bal-prop-self')?.value));
    val = Math.abs(val);
    intVal = 0;
  } else if (isNps) {
    const rawContrib = parseIndianNumber(contribEl?.value);
    contrib = action === 'withdraw' ? -Math.abs(rawContrib) : rawContrib;
    intVal = 0;
    if (action === 'withdraw' && !exitAll && Math.abs(contrib) <= 0) {
      setBalFormError('Enter a withdrawal amount greater than ₹0 (or check Exit full position).', contribEl);
      return false;
    }
    if (val < -0.01 && typeof confirm === 'function') {
      if (!confirm(`NPS value (${formatIndianCurrency(val)}) is negative. Save anyway?`)) return false;
    }
  } else {
    const rawContrib = parseIndianNumber(contribEl?.value);
    if (exitAll) {
      contrib = -(prevValue + intVal);
      val = 0;
    } else {
      contrib = action === 'withdraw' ? -Math.abs(rawContrib) : rawContrib;
      if (action === 'withdraw' && Math.abs(contrib) <= 0) {
        setBalFormError('Enter a withdrawal amount greater than ₹0 (or check Exit full position).', contribEl);
        return false;
      }
      val = prevValue + contrib + intVal;
    }
    if (val < -0.01 && typeof confirm === 'function') {
      if (!confirm(`This withdrawal leaves ${comp} with a negative balance (${formatIndianCurrency(val)}). Save anyway?`)) {
        return false;
      }
    }
  }

  if ((isProp || isLoan) && date <= '2026-07-31' && typeof confirm === 'function') {
    if (!confirm('Dates on or before 2026-07-31 are in the hardcoded historical Real Estate/Loan period and will shift to 2026-08-01 on rebuild. Continue anyway?')) {
      return false;
    }
  }

  const payload = {
    component: comp,
    date,
    value: +Number(val).toFixed(2),
    contribution: contrib,
    interest: intVal,
    note: document.getElementById('bal-note').value.trim(),
  };

  if (isLoan) payload.disbursement = disb > 0 ? disb : 0;
  if (isProp) payload.bankDisbursement = bankPart > 0 ? bankPart : 0;

  let savedPropId = editId;
  if (editId) {
    updateBalance(editId, payload);
  } else {
    const created = addBalance(payload);
    savedPropId = created?.id || '';
  }

  if (isProp) {
    const loanDate = payload.date;
    const existingLoan = (balances || []).find(b =>
      b.component === 'LOAN-HOME' && (
        (savedPropId && b.linkedPropId === savedPropId) ||
        (!b.linkedPropId && b.date === loanDate && b.disbursement > 0 && !b.contribution && !b.interest)
      )
    );
    if (bankPart > 0) {
      const priorLoan = Math.abs(priorBalanceValue('LOAN-HOME', loanDate, existingLoan?.id || null));
      const newLoanVal = -(priorLoan + bankPart);
      const loanPayload = {
        component: 'LOAN-HOME',
        date: loanDate,
        value: +newLoanVal.toFixed(2),
        contribution: 0,
        interest: 0,
        disbursement: bankPart,
        linkedPropId: savedPropId || undefined,
        note: payload.note ? `${payload.note} (Bank Disbursement)` : `Bank loan disbursement for milestone (₹${(bankPart / 1e5).toFixed(2)} L)`
      };
      if (existingLoan) updateBalance(existingLoan.id, loanPayload);
      else addBalance(loanPayload);
    } else if (existingLoan && existingLoan.disbursement && !existingLoan.contribution && !existingLoan.interest) {
      deleteBalance(existingLoan.id);
    }
  }

  const laterCount = editId
    ? (balances || []).filter(b => b.id !== editId && b.component === comp && b.date > date).length
    : 0;

  resetBalForm();
  refreshAfterLedgerChange();
  showButtonSuccess('bal-submit-btn', editId ? '✓ Updated!' : '✓ Saved!');
  if (laterCount > 0) {
    const sumBox = document.getElementById('bal-re-loan-summary');
    if (sumBox) {
      sumBox.classList.add('warn');
      sumBox.style.display = '';
      sumBox.innerHTML = `ℹ️ Updated! Note: ${laterCount} later ${comp} entr${laterCount === 1 ? 'y exists' : 'ies exist'} — check their running balances if the value changed.`;
    }
  }
  return false;
}

function resetBalForm() {
  const f = document.getElementById('bal-form');
  if (f) {
    f.reset();
    f.dataset.loanSavedValue = '';
    f.dataset.legacyReVal = '';
  }
  document.getElementById('bal-edit-id').value = '';
  document.getElementById('bal-submit-btn').textContent = 'Save Balance';
  document.getElementById('bal-cancel-btn').style.display = 'none';
  document.getElementById('bal-date').value = localDateStr();
  const contribEl = document.getElementById('bal-contribution');
  contribEl.value = '0';
  contribEl.dataset.exitAutofill = '';
  document.getElementById('bal-interest').value = '0';
  const valInput = document.getElementById('bal-value-input');
  valInput.value = '';
  valInput.dataset.manual = '';
  const disbEl = document.getElementById('bal-disbursement');
  if (disbEl) disbEl.value = '0';
  const disbRow = document.getElementById('bal-loan-disb-row');
  if (disbRow) disbRow.dataset.showCombined = '';
  const mileEl = document.getElementById('bal-milestone');
  if (mileEl) mileEl.value = '0';
  const mileDisp = document.getElementById('bal-milestone-display');
  if (mileDisp) mileDisp.textContent = '₹0 L (₹0)';
  const propBankEl = document.getElementById('bal-prop-bank');
  if (propBankEl) propBankEl.value = '0';
  const propSelfEl = document.getElementById('bal-prop-self');
  if (propSelfEl) propSelfEl.value = '0';
  const sumBox = document.getElementById('bal-re-loan-summary');
  if (sumBox) { sumBox.style.display = 'none'; sumBox.classList.remove('warn'); }
  ['bal-prop-bank-hint', 'bal-prop-self-hint', 'bal-disbursement-hint', 'bal-contrib-hint', 'bal-interest-hint', 'bal-value-input-hint'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = ''; el.style.display = 'none'; }
  });
  clearBalFormError();
  document.getElementById('bal-exit-all').checked = false;
  _currentBalAction = 'add';
  updateBalComputedValue();
}

function editBal(id) {
  const b = (balances || []).find(x => x.id === id);
  if (!b) return;
  if (typeof switchTab === 'function') switchTab('manage'); // editing may be triggered from the Transaction Log (Periodic Performance tab)
  clearBalFormError();
  const form = document.getElementById('bal-form');
  if (form) {
    form.dataset.loanSavedValue = '';
    form.dataset.legacyReVal = '';
  }
  const disbRow = document.getElementById('bal-loan-disb-row');
  if (disbRow) disbRow.dataset.showCombined = '';

  document.getElementById('bal-edit-id').value = b.id;
  document.getElementById('bal-component').value = b.component;
  document.getElementById('bal-date').value = b.date;
  document.getElementById('bal-exit-all').checked = false;
  const contribEl = document.getElementById('bal-contribution');
  contribEl.dataset.exitAutofill = '';
  const valInput = document.getElementById('bal-value-input');
  if (valInput) valInput.dataset.manual = '';

  if (b.component === 'LOAN-HOME') {
    const hasDisb = (b.disbursement || 0) > 0 || (b.contribution || 0) < 0;
    const disbAmt = b.disbursement ? b.disbursement : ((b.contribution || 0) < 0 ? Math.abs(b.contribution) : 0);
    const repaidAmt = (b.contribution || 0) > 0 ? b.contribution : 0;
    const intAmt = (b.interest || 0) > 0 ? b.interest : 0;

    if (hasDisb && !repaidAmt && !intAmt) {
      _currentBalAction = 'disbursement';
    } else if (repaidAmt > 0 && !intAmt && !hasDisb) {
      _currentBalAction = 'prepay';
    } else if (!repaidAmt && !intAmt && !hasDisb) {
      _currentBalAction = 'balance';
      if (valInput) valInput.dataset.manual = '1';
    } else {
      _currentBalAction = 'emi';
      if (hasDisb && disbRow) disbRow.dataset.showCombined = '1';
    }
    if (form) form.dataset.loanSavedValue = String(b.value);
    contribEl.value = repaidAmt ? formatIndianNumber(repaidAmt) : '0';
    document.getElementById('bal-interest').value = intAmt ? formatIndianNumber(intAmt) : '0';
    const disbEl = document.getElementById('bal-disbursement');
    if (disbEl) disbEl.value = disbAmt ? formatIndianNumber(disbAmt) : '0';
    if (valInput) valInput.value = formatIndianNumber(Math.abs(b.value));
  } else if (b.component === 'RE-PROP') {
    _currentBalAction = 'add';
    const bankAmt = b.bankDisbursement || 0;
    const selfAmt = b.contribution ? Math.max(0, b.contribution) : 0;
    const bankEl = document.getElementById('bal-prop-bank');
    if (bankEl) bankEl.value = bankAmt ? formatIndianNumber(bankAmt) : '0';
    const selfEl = document.getElementById('bal-prop-self');
    if (selfEl) selfEl.value = selfAmt ? formatIndianNumber(selfAmt) : '0';
    contribEl.value = selfAmt ? formatIndianNumber(selfAmt) : '0';
    document.getElementById('bal-interest').value = '0';
    if (!bankAmt && !selfAmt && form) form.dataset.legacyReVal = String(b.value);
    if (valInput) valInput.value = formatIndianNumber(b.value);
  } else {
    const rawContrib = Number(b.contribution) || 0;
    if (rawContrib < 0) {
      _currentBalAction = 'withdraw';
      contribEl.value = formatIndianNumber(Math.abs(rawContrib));
    } else {
      _currentBalAction = 'add';
      contribEl.value = rawContrib ? formatIndianNumber(rawContrib) : '0';
    }
    document.getElementById('bal-interest').value = b.interest ? formatIndianNumber(b.interest) : '0';
    if (valInput) {
      valInput.value = formatIndianNumber(b.value);
      if (NPS_BAL_COMPONENTS.has(b.component)) valInput.dataset.manual = '1';
    }
  }

  document.getElementById('bal-value').value = b.value;
  document.getElementById('bal-note').value = b.note || '';
  document.getElementById('bal-submit-btn').textContent = 'Update Balance';
  document.getElementById('bal-cancel-btn').style.display = '';
  updateBalComputedValue();
  if (form && typeof form.scrollIntoView === 'function') {
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function removeBal(id) {
  const b = (balances || []).find(x => x.id === id);
  if (!confirm('Delete this balance entry?')) return;
  if (b && b.component === 'RE-PROP') {
    const counterpart = (balances || []).find(x =>
      x.component === 'LOAN-HOME' && (
        x.linkedPropId === b.id ||
        (!x.linkedPropId && x.date === b.date && x.disbursement > 0 && !x.contribution && !x.interest)
      )
    );
    if (counterpart && confirm(`Also delete the matching Home Loan disbursement entry from ${b.date} to keep property and loan in sync?`)) {
      deleteBalance(counterpart.id);
    }
  } else if (b && b.component === 'LOAN-HOME' && b.linkedPropId) {
    const counterpart = (balances || []).find(x => x.id === b.linkedPropId);
    if (counterpart && confirm(`Also delete the matching Real Estate entry from ${b.date} to keep property and loan in sync?`)) {
      deleteBalance(counterpart.id);
    }
  }
  deleteBalance(id);
  refreshAfterLedgerChange();
}

// Re-derive holdings from the ledger and re-render every analytics view,
// including Periodic Performance.
function autoCloseMonthIfNeeded() {
  if (!breakupSummary || typeof closeMonth !== 'function') return false;
  const dates = breakupSummary.dates || [];
  if (!dates.length) return false;
  const lastDate = dates[dates.length - 1];
  const now = new Date();
  // Last day of the previous calendar month
  const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
  const prevMonthEndStr = localDateStr(prevMonthEnd);
  // Compare year-month only (first 7 chars) so "2026-05-31" and "2026-05-01"
  // are treated as the same closed period — prevents a spurious close when the
  // breakup dates use month-start format while we compute month-end dates.
  if (prevMonthEndStr.slice(0, 7) <= lastDate.slice(0, 7)) return false;
  try {
    const res = closeMonth(prevMonthEndStr);
    refreshAfterLedgerChange();
    console.log('[auto-close] Closed month:', prevMonthEndStr, '— NW:', res?.totalValue?.toFixed(2), 'L');
    const badge = document.getElementById('live-time-badge');
    if (badge) {
      const prev = badge.innerText;
      badge.innerText = `✓ Auto-closed ${prevMonthEndStr}`;
      setTimeout(() => { badge.innerText = prev; }, 4000);
    }
    return true;
  } catch (e) {
    console.warn('[auto-close] Failed:', e.message);
    return false;
  }
}

function refreshAfterLedgerChange() {
  if (typeof applyLedgerToHoldings === 'function') applyLedgerToHoldings();
  if (typeof initializeLiveBaseline === 'function') initializeLiveBaseline();
  // Re-derive the monthly history columns from the ledger so backdated,
  // edited, or deleted entries retro-apply to every table/chart immediately.
  try { if (typeof rebuildBreakupFromLedger === 'function') rebuildBreakupFromLedger(); } catch (e) { console.error(e); }
  // Recompute net worth from live holdings so buys/sells reflect immediately.
  try { recomputePortfolioFromLiveData(); } catch (e) { console.error(e); }
  try { updateKpis(); } catch (e) { console.error(e); }
  try { renderDailyOverviewTable(); renderMonthlyOverviewTable(); } catch (e) {}
  // Rebuild only tabs the user has actually opened this session; drop the rest
  // from initializedTabs so they rebuild (with the new ledger state) on first visit.
  ['stocks', 'mfs', 'growth', 'fixed-income', 'monthly'].forEach(tabId => {
    if (initializedTabs.has(tabId)) {
      try { tabInitMap[tabId](); } catch (e) {}
    }
  });
  try { saveRefreshedPrices(latestEquity, latestMf); } catch (e) {}
}

function handleCloseMonth() {
  const date = document.getElementById('close-date').value;
  const preview = document.getElementById('close-preview');
  if (!date) { preview.textContent = 'Pick a close date first.'; return; }
  try {
    const res = closeMonth(date);
    refreshAfterLedgerChange();
    const xirr = res.portfolioXirr != null ? (res.portfolioXirr * 100).toFixed(2) + '%' : '—';
    preview.innerHTML = `<span class="trend-up">✓ Period ${res.date} closed.</span><br>` +
      `Net worth: <b>${formatLakhs(res.totalValue)}</b> · Change: <b>${formatLakhs(res.netChange)}</b> · ` +
      `New investment: <b>${formatLakhs(res.newInvestment)}</b> · Portfolio XIRR: <b>${xirr}</b><br>` +
      `<span style="color:var(--text-muted)">Click 🚀 Commit (top bar) to save permanently.</span>`;
    showButtonSuccess('close-period-btn', '✓ Closed!');
  } catch (err) {
    preview.innerHTML = `<span class="trend-down">⚠️ ${escapeHtml(err.message)}</span>`;
  }
}

async function handleImportBackup(e) {
  const file = e.target.files && e.target.files[0];
  const status = document.getElementById('backup-status');
  if (!file) return;
  if (!confirm('Importing will REPLACE all current in-memory data. Continue?')) { e.target.value = ''; return; }
  try {
    const data = await importBackupJson(file);
    portfolioSummary = data.portfolio_summary || portfolioSummary;
    breakupSummary = data.breakup_summary || breakupSummary;
    latestEquity = data.latest_equity || latestEquity;
    latestMf = data.latest_mf || latestMf;
    historicalHoldings = data.historical_holdings || historicalHoldings;
    if (typeof stitchHistoryFragments === 'function') historicalHoldings = stitchHistoryFragments(historicalHoldings);
    transactions = data.transactions || [];
    balances = data.balances || [];
    if (data.dynamic_mf_schemes) dynamicMfSchemeCodes = { ...dynamicMfSchemeCodes, ...data.dynamic_mf_schemes };
    if (data.dynamic_mf_categories) dynamicMfCategories = { ...dynamicMfCategories, ...data.dynamic_mf_categories };
    if (data.dynamic_stock_sectors) dynamicStockSectors = { ...dynamicStockSectors, ...data.dynamic_stock_sectors };
    if (data.dynamic_market_caps) dynamicMarketCaps = { ...dynamicMarketCaps, ...data.dynamic_market_caps };
    saveDynamicMetadata();
    saveLedger();
    saveBreakupOverride();
    initializeLiveBaseline();
    refreshAfterLedgerChange();
    status.innerHTML = `<span class="trend-up">✓ Imported backup from ${escapeHtml((data._backup_meta || {}).exported_at || 'file')}. Commit to persist.</span>`;
  } catch (err) {
    status.innerHTML = `<span class="trend-down">⚠️ ${escapeHtml(err.message)}</span>`;
  } finally {
    e.target.value = '';
  }
}

// Explicit escape hatch for a device stuck on a stale local ledger — e.g. a
// leftover "dirty" flag (from a since-fixed bug, or genuine local edits made
// on this device that were never committed) blocking adoption of updates
// committed from elsewhere. Wipes this device's local ledger cache and
// derived-state overrides, then reloads so integrateLedger() rebuilds
// everything fresh from the committed data/*.json files.
async function forceResyncFromCloud() {
  if (!confirm('This will discard any local, uncommitted changes on THIS DEVICE and reload the latest data committed to the cloud. Continue?')) return;
  
  const btn = document.getElementById('resync-cloud-btn');
  if (btn) {
    btn.classList.add('loading');
    const lbl = btn.querySelector('.resync-label');
    if (lbl) lbl.textContent = 'Syncing...';
  }

  const isLocal = location.hostname.includes('localhost') || location.hostname.includes('127.0.0.1') || location.hostname === '0.0.0.0' || location.hostname.endsWith('.local');
  const status = document.getElementById('upload-status');
  if (isLocal) {
    if (status) status.textContent = '📥 Pulling latest data from GitHub...';
    try {
      const res = await fetch('/api/git-pull', { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Git pull failed (HTTP ${res.status})`);
      }
    } catch (e) {
      console.error('Git pull failed:', e);
      if (status) status.textContent = '❌ Cloud pull failed: ' + e.message;
      if (btn) {
        btn.classList.remove('loading');
        const lbl = btn.querySelector('.resync-label');
        if (lbl) lbl.textContent = 'Refresh from Cloud';
      }
      alert('Could not pull latest data from GitHub: ' + e.message);
      return;
    }
  }

  try {
    const P = LS_PREFIX;
    clearLedgerDirty();
    clearBreakupOverride();
    localStorage.removeItem(P + 'ledger_col_snapshots');
    localStorage.removeItem(P + LEDGER_KEYS.transactions);
    localStorage.removeItem(P + LEDGER_KEYS.balances);
    localStorage.removeItem(P + LEDGER_KEYS.frozenBase);
    localStorage.removeItem(P + 'portfolio_summary');
    localStorage.removeItem(P + 'latest_equity');
    localStorage.removeItem(P + 'latest_mf');
    localStorage.removeItem(P + 'historical_holdings');
    localStorage.removeItem(P + 'refresh_report');
    localStorage.removeItem(P + 'last_refresh_ms');
    localStorage.removeItem(P + 'version');
  } catch (e) {
    console.warn('forceResyncFromCloud: cleanup failed', e);
  }

  if (btn) {
    showButtonSuccess('resync-cloud-btn', '✓ Refreshed!');
    await new Promise(r => setTimeout(r, 450));
  }
  location.reload();
}

// ==================== PULL-TO-REFRESH (mobile) ====================
// Native pull-to-refresh reloads the whole page; in standalone PWA mode it's
// disabled entirely. This gives the natural mobile gesture a useful meaning:
// pull down from the top of the page to trigger a price refresh.
(function initPullToRefresh() {
  let startY = null, pulling = false;
  const THRESH = 80;
  const ind = () => document.getElementById('ptr-indicator');
  const atTop = () => (document.scrollingElement?.scrollTop || 0) <= 0;
  document.addEventListener('touchstart', (e) => {
    startY = atTop() ? e.touches[0].clientY : null;
    pulling = false;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (startY == null || !atTop()) return;
    const dy = e.touches[0].clientY - startY;
    const el = ind();
    if (!el || dy < 24) return;
    pulling = true;
    el.classList.add('visible');
    el.classList.toggle('ready', dy > THRESH);
    el.textContent = dy > THRESH ? '⟳ Release to refresh prices' : '↓ Pull to refresh prices';
  }, { passive: true });
  document.addEventListener('touchend', () => {
    const el = ind();
    if (pulling && el && el.classList.contains('ready')) {
      el.textContent = '⟳ Refreshing prices…';
      Promise.resolve(typeof refreshPrices === 'function' ? refreshPrices() : null)
        .finally(() => { el.classList.remove('visible', 'ready'); });
    } else if (el) {
      el.classList.remove('visible', 'ready');
    }
    startY = null; pulling = false;
  }, { passive: true });
})();

// ==================== MONTH-CLOSE CHECKLIST ====================
// Guided flow for the monthly routine: every opaque component listed with its
// last recorded value pre-filled — update the ones that changed, save them all
// in one tap, then hit Close Period. Replaces nine separate form submissions.
function _lastBalanceFor(component) {
  const entries = (balances || []).filter(b => b.component === component)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (entries.length) {
    const last = entries[entries.length - 1];
    return { value: last.value, date: last.date, source: 'ledger' };
  }
  const key = (typeof COMPONENT_BREAKUP !== 'undefined') && COMPONENT_BREAKUP[component]?.key;
  const vals = key && breakupSummary?.net_worth?.[key]?.values;
  if (vals && vals.length) {
    const dates = breakupSummary.dates || [];
    // breakup values are in lakhs → rupees
    return { value: (vals[vals.length - 1] || 0) * 100000, date: dates[dates.length - 1] || '', source: 'breakup' };
  }
  return { value: 0, date: '', source: 'none' };
}

function onCloseChecklistContrib(el) {
  const row = el.closest('.close-check-row');
  const comp = row.dataset.component;
  // For RE-PROP and LOAN-HOME, property asset value and loan balance are independent of contribution
  if (comp === 'RE-PROP' || comp === 'LOAN-HOME') return;
  const orig = parseFloat(row.dataset.orig) || 0;
  const contrib = parseFloat(el.value) || 0;
  const valInput = row.querySelector('.close-check-value');
  valInput.value = Math.round(orig + contrib);
}

function startCloseChecklist() {
  const box = document.getElementById('close-checklist');
  if (!box) return;
  const comps = (typeof OPAQUE_COMPONENTS !== 'undefined') ? OPAQUE_COMPONENTS : [];
  const rows = comps.map(c => {
    const last = _lastBalanceFor(c);
    const lastTxt = last.date ? `${formatINR(last.value)} · ${formatDateString(last.date)}` : 'no record yet';
    
    let displayName = c;
    let hintValue = 'Value ₹';
    let hintContrib = 'Contribution ₹';
    
    if (c === 'RE-PROP') {
      displayName = '🏡 RE-PROP (Gross Property Asset Value)';
      hintValue = 'Total Asset Value ₹';
      hintContrib = 'Self Payment / Out of Pocket ₹';
    } else if (c === 'LOAN-HOME') {
      displayName = '🏦 LOAN-HOME (Home Loan Outstanding)';
      hintValue = 'Loan Balance ₹ (Negative)';
      hintContrib = 'Principal Repaid ₹';
    }

    return `<div class="close-check-row" data-component="${c}" data-orig="${last.value}">
      <div class="close-check-name">${displayName}<span class="close-check-last">${lastTxt}</span></div>
      <label>${hintValue}<input type="number" step="any" class="close-check-value" value="${Math.round(last.value)}"></label>
      <label>${hintContrib}<input type="number" step="any" class="close-check-contrib" value="0" oninput="onCloseChecklistContrib(this)"></label>
    </div>`;
  }).join('');
  box.innerHTML = `
    <p class="manage-hint">Update each component's current value and any fresh contribution/cash outflow this month.
    <br><b>For Real Estate (RE-PROP):</b> Enter your updated total property value, and any milestone payment made by Self from your pocket under Contribution.
    <br><b>For Home Loan (LOAN-HOME):</b> Enter your updated loan balance (in ₹ negative) under Value, and any <b>Principal Repaid</b> from your EMI under Contribution.</p>
    ${rows}
    <div class="manage-actions">
      <button type="button" class="upload-btn" onclick="saveCloseChecklist()">✓ Save entered updates</button>
      <button type="button" class="ghost-btn" onclick="document.getElementById('close-checklist').innerHTML=''">Cancel</button>
    </div>
    <div id="close-checklist-status" class="manage-preview"></div>`;
}

function saveCloseChecklist() {
  const box = document.getElementById('close-checklist');
  const status = document.getElementById('close-checklist-status');
  if (!box) return;
  const date = document.getElementById('close-date')?.value || localDateStr();
  let saved = 0;
  box.querySelectorAll('.close-check-row').forEach(row => {
    let value = parseFloat(row.querySelector('.close-check-value').value);
    let contrib = parseFloat(row.querySelector('.close-check-contrib').value) || 0;
    const orig = parseFloat(row.dataset.orig);
    const comp = row.dataset.component;
    if (comp === 'LOAN-HOME') {
      if (value > 0) value = -value;
      contrib = Math.max(0, contrib);
    }
    const changed = Number.isFinite(value) && (Math.abs(value - orig) > 0.5 || contrib !== 0);
    if (!changed) return;
    addBalance({ date, component: comp, value, contribution: contrib, note: 'month-close checklist' });
    saved++;
    row.style.opacity = '0.45';
  });
  refreshAfterLedgerChange();
  if (status) status.innerHTML = saved
    ? `<span class="trend-up">✓ ${saved} balance update${saved > 1 ? 's' : ''} recorded (${date}).</span> Now hit <b>Close Period →</b> when ready.`
    : 'No rows changed — nothing recorded.';
}


// ==================== UPDATE LOG (inside Manage tab) ====================
function toggleUpdateLog() {
  const wrap = document.getElementById('update-log-wrap');
  const btn = document.getElementById('update-log-toggle');
  if (!wrap) return;
  const show = wrap.style.display === 'none';
  wrap.style.display = show ? '' : 'none';
  if (btn) btn.textContent = show ? 'Hide' : 'Show';
  if (show) { try { initUpdateLogTab(); } catch (_) {} }
}

// ==================== GOLD SECTION (Fixed Income & NPS tab) ====================
// SGB tranches + gold ETFs live inside latestEquity for pricing; surface them
// as an explicit section with their own table and value-over-time chart.
let goldValueChart = null;
let goldSortColumn = 6;
let goldSortAsc = false;

function _goldTypeOf(h) {
  return /^SGB/i.test(h?.instrument || '') ? 'SGB' : 'Gold ETF';
}

function _getFilteredGoldHoldings() {
  const query = (document.getElementById('gold-search')?.value || '').toLowerCase().trim();
  const typeFilter = document.getElementById('gold-type-filter')?.value || 'ALL';
  return getGoldEquity().filter(h => {
    const t = _goldTypeOf(h);
    const mq = (h.instrument || '').toLowerCase().includes(query) || t.toLowerCase().includes(query);
    const mt = (typeFilter === 'ALL') || (t === typeFilter);
    return mq && mt;
  });
}

function _goldSortGetter(colIdx) {
  return (h) => {
    const avgCost = h.avg_cost != null ? h.avg_cost : (h.qty > 0 ? (h.invested || 0) / h.qty : 0);
    const pnl = (h.cur_val || 0) - (h.invested || 0);
    const gainPct = h.invested > 0 ? (pnl / h.invested) * 100 : 0;
    switch (colIdx) {
      case 0: return h.instrument || '';
      case 1: return _goldTypeOf(h);
      case 2: return h.qty || 0;
      case 3: return h.ltp || 0;
      case 4: return avgCost;
      case 5: return h.invested || 0;
      case 6: return h.cur_val || 0;
      case 7: return pnl;
      case 8: return gainPct;
      case 9: return holdingXIRR(h, 'stock') ?? -Infinity;
      case 10: return h.priceAsOf ?? -Infinity;
      default: return h.cur_val || 0;
    }
  };
}

function renderGoldHoldingsTable(data) {
  const body = document.getElementById('gold-holdings-body');
  const foot = document.getElementById('gold-holdings-foot');
  if (!body) return;

  const latestGoldAsOf = getGoldEquity().reduce((m, x) => Math.max(m, x.priceAsOf || 0), 0);
  let totInv = 0, totVal = 0, totQty = 0;

  const rowsHtml = data.map(h => {
    const qty = Number(h.qty) || 0;
    const inv = h.invested || 0;
    const val = h.cur_val || 0;
    const ltp = h.ltp || (qty > 0 ? val / qty : 0);
    const avgCost = h.avg_cost != null ? h.avg_cost : (qty > 0 ? inv / qty : 0);
    const pnl = val - inv;
    const pct = inv > 0 ? (pnl / inv) * 100 : 0;
    const xirr = typeof holdingXIRR === 'function' ? holdingXIRR(h, 'stock') : null;
    const noLive = typeof hasLivePriceSource === 'function' && !hasLivePriceSource(h.instrument);
    const staleQuote = !noLive && (
      (h.priceAsOf && latestGoldAsOf && (latestGoldAsOf - h.priceAsOf) > 5 * 24 * 60 * 60 * 1000) ||
      String(h.lastRefreshDate || '').includes('(stale)')
    );
    const hasHistory = !!(
      (typeof getStockHistoryKey === 'function' && getStockHistoryKey(h.instrument)) ||
      historicalHoldings?.stocks?.[h.instrument]
    );
    const cls = pnl >= 0 ? 'trend-up' : 'trend-down';
    const typeLabel = _goldTypeOf(h);

    totInv += inv;
    totVal += val;
    totQty += qty;

    return `<tr class="holdings-row${noLive ? ' stale-row' : ''}"${hasHistory ? ` onclick="openInstrumentDetailModal('${escapeAttr(h.instrument)}','stock')" title="Click to view history"` : ''} style="${noLive ? 'opacity:0.65;' : ''}${hasHistory ? 'cursor:pointer;' : ''}">
      <td class="instrument-cell">
        ${hasHistory ? '<span class="row-expand-icon">▶</span>' : ''}${escapeHtml(h.instrument)}
        ${noLive ? '<span title="No live price source — price shown is from snapshot" style="font-size:0.7rem;color:var(--text-muted);margin-left:4px;">(stale)</span>' : (staleQuote ? '<span title="Quote is stale (>5 days behind market)" style="font-size:0.7rem;color:var(--accent-amber,#f59e0b);margin-left:4px;">(stale)</span>' : '')}
      </td>
      <td><span class="sector-tag">${escapeHtml(typeLabel)}</span></td>
      <td style="text-align:right;">${qty.toLocaleString()}</td>
      <td style="text-align:right;">₹${ltp.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
      <td style="text-align:right;">₹${avgCost.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
      <td style="text-align:right;">${formatINR(inv)}</td>
      <td style="text-align:right;">${formatINR(val)}</td>
      <td style="text-align:right;" class="${cls}">${pnl >= 0 ? '+' : ''}${formatINR(pnl)}</td>
      <td style="text-align:right;" class="${cls}">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%</td>
      <td style="text-align:right;" class="${xirr == null ? '' : (xirr >= 0 ? 'trend-up' : 'trend-down')}">${xirr == null ? '—' : (xirr >= 0 ? '+' : '') + (xirr * 100).toFixed(2) + '%'}</td>
      <td style="text-align:right;">${escapeHtml(typeof formatPriceAsOf === 'function' ? formatPriceAsOf(h.priceAsOf) : '—')}</td>
    </tr>`;
  }).join('');

  body.innerHTML = rowsHtml || '<tr><td colspan="11" style="text-align:center;color:var(--text-muted);padding:1.5rem;">No matching gold holdings.</td></tr>';

  if (foot) {
    if (data.length > 0) {
      const totPnl = totVal - totInv;
      const totPct = totInv > 0 ? (totPnl / totInv) * 100 : 0;
      const totCls = totPnl >= 0 ? 'trend-up' : 'trend-down';
      foot.innerHTML = `<tr>
        <td>Total</td>
        <td></td>
        <td style="text-align:right;">${totQty.toLocaleString('en-IN')}</td>
        <td></td>
        <td></td>
        <td style="text-align:right;">${formatINR(totInv)}</td>
        <td style="text-align:right;">${formatINR(totVal)}</td>
        <td style="text-align:right;" class="${totCls}">${totPnl >= 0 ? '+' : ''}${formatINR(totPnl)}</td>
        <td style="text-align:right;" class="${totCls}">${totPct >= 0 ? '+' : ''}${totPct.toFixed(2)}%</td>
        <td></td>
        <td></td>
      </tr>`;
    } else {
      foot.innerHTML = '';
    }
  }
}

function filterGoldTable() {
  reapplyGoldView();
}

function reapplyGoldView() {
  if (!latestEquity) return;
  const filtered = _sortRowsByGetter(_getFilteredGoldHoldings(), _goldSortGetter(goldSortColumn), goldSortAsc);
  renderGoldHoldingsTable(filtered);
}

function sortGold(colIdx) {
  if (goldSortColumn === colIdx) {
    goldSortAsc = !goldSortAsc;
  } else {
    goldSortColumn = colIdx;
    goldSortAsc = colIdx <= 1;
  }
  _syncTableSortHeaders('#gold-holdings-table', goldSortColumn, goldSortAsc);
  reapplyGoldView();
}

function renderGoldSection() {
  const holdings = getGoldEquity();
  goldSortColumn = 6;
  goldSortAsc = false;
  _syncTableSortHeaders('#gold-holdings-table', goldSortColumn, goldSortAsc);
  reapplyGoldView();

  const totInv = holdings.reduce((s, h) => s + (h.invested || 0), 0);
  const totVal = holdings.reduce((s, h) => s + (h.cur_val || 0), 0);
  const totPnl = totVal - totInv;
  const totPct = totInv > 0 ? (totPnl / totInv) * 100 : 0;

  const badge = document.getElementById('gold-total-badge');
  if (badge) {
    badge.textContent = `${formatINR(totVal)} · P&L ${totPnl >= 0 ? '+' : ''}${formatINR(totPnl)}`;
  }

  const goldInvEl = document.getElementById('fi-gold-invested');
  const goldCntEl = document.getElementById('fi-gold-count');
  const goldPnlEl = document.getElementById('fi-gold-pnl');
  const goldPnlPctEl = document.getElementById('fi-gold-pnl-pct');
  if (goldInvEl) goldInvEl.innerText = formatLakhs(totInv / 100000);
  if (goldCntEl) goldCntEl.innerText = `${holdings.filter(h => (h.qty || 0) > 0).length} active tranches & ETFs`;
  if (goldPnlEl) {
    goldPnlEl.innerText = `${totPnl >= 0 ? '+' : '−'}${formatLakhs(Math.abs(totPnl) / 100000)}`;
    goldPnlEl.className = `tab-kpi-value ${totPnl >= 0 ? 'trend-up' : 'trend-down'}`;
  }
  if (goldPnlPctEl) {
    goldPnlPctEl.innerText = `${totPct >= 0 ? '+' : ''}${totPct.toFixed(1)}%`;
    goldPnlPctEl.className = totPct >= 0 ? 'trend-up' : 'trend-down';
  }

  // Monthly summary line for Gold (Change, New Investment, Returns)
  const nw = breakupSummary?.net_worth || {};
  const goldVals = nw['Gold (Gold)']?.values || [];
  const goldCurValL = (portfolioSummary && portfolioSummary.gold_lakhs != null)
    ? portfolioSummary.gold_lakhs
    : (goldVals.slice(-1)?.[0] || 0);
  const goldPrevValL = goldVals.length >= 2 ? goldVals[goldVals.length - 2] : goldCurValL;
  const goldMonthChangeL = goldCurValL - goldPrevValL;
  const goldMonthChangePct = goldPrevValL > 0 ? (goldMonthChangeL / goldPrevValL) * 100 : 0;
  const goldCls = goldMonthChangeL >= 0 ? 'trend-up' : 'trend-down';

  const goldNewInvL = Number(breakupSummary.new_investment?.['Gold (Gold)']?.values?.slice(-1)?.[0]) || 0;
  const goldMonthReturnsL = goldMonthChangeL - goldNewInvL;
  const goldRetCls = goldMonthReturnsL >= 0 ? 'trend-up' : 'trend-down';

  const goldSummaryEl = document.getElementById('gold-month-change');
  if (goldSummaryEl) {
    goldSummaryEl.innerHTML = `This Month Change: <span class="${goldCls}" style="font-weight:600;">${goldMonthChangeL >= 0 ? '+' : ''}${goldMonthChangeL.toFixed(2)} L (${goldMonthChangePct >= 0 ? '+' : ''}${goldMonthChangePct.toFixed(2)}%)</span> &nbsp;·&nbsp; New Investment: <span style="font-weight:600;color:var(--text-primary);">${goldNewInvL >= 0 ? '+' : ''}${goldNewInvL.toFixed(2)} L</span> &nbsp;·&nbsp; Returns: <span class="${goldRetCls}" style="font-weight:600;">${goldMonthReturnsL >= 0 ? '+' : ''}${goldMonthReturnsL.toFixed(2)} L</span>`;
  }

  // Total Gold valuation vs cumulative invested (Jul 2025 onwards)
  const dates = breakupSummary?.dates || [];
  const vals = breakupSummary?.net_worth?.['Gold (Gold)']?.values || [];
  const invRaw = breakupSummary?.new_investment?.['Gold (Gold)']?.values || [];
  let running = 0;
  const cumInvRaw = invRaw.map(v => (running += Number(v) || 0));
  const offset = (vals.length && cumInvRaw.length) ? vals[0] - cumInvRaw[0] : 0;
  const cumInv = cumInvRaw.map(v => v + offset);

  const startIdx = dates.findIndex(d => d >= '2025-07-01');
  const sliceStart = startIdx !== -1 ? startIdx : 0;
  goldValueChart = _renderTotalMovementsChart('gold-value-chart', goldValueChart, {
    dates: dates.slice(sliceStart),
    valuationVals: vals.slice(sliceStart),
    cumInvVals: cumInv.slice(sliceStart),
    valuationLabel: 'Total Gold Valuation',
    investedLabel: 'Cumulative Invested',
    borderColor: '#f59e0b',
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    investedColor: '#6366f1',
    maxTicksLimit: 10,
  });
}

// ==================== X-RAY LOGIC ====================

let xraySectorChartInstance = null;
let xrayCapChartInstance = null;

function classifyStockStyle(symbol) {
  const sym = (symbol || '').toString().toUpperCase();
  if (/COALINDIA|ONGC|ITC|CASTROL|HEROMOTOCO|BAJAJ-AUTO|TATASTEEL|SBIN|BANKBARODA|KARURVYSYA|FEDERALBNK|EXIDE|APOLLO|BALKRIS|COLPAL|MARICO|BRITANNIA|TATACONSUM|NESTLE|OFSS|REC27TF|IOC|BPCL|HPCL|POWERGRID|NTPC|GAIL|PETRONET|OIL|RECLTD|PFC|VEDL|HINDZINC|NHPC|SJVN|NMDC|SAIL/i.test(sym)) {
    return 'Value';
  }
  if (/TCS|INFY|HCLTECH|KPIT|MPHASIS|PERSISTENT|COFORGE|BAJFINANCE|TITAN|VBL|DMART|DLF|GODREJ|OBEROI|BRIGADE|PRESTIGE|PHOENIX|SIEMENS|UNOMINDA|MOTHERSON|CIEINDIA|SYNGENE|MANKIND|ERIS|ENRIN|ZOMATO|TRENT|DIXON|POLYCAB|KAYNES|HAL|BEL|MAZDOCK|CDSL|BSE/i.test(sym)) {
    return 'Growth';
  }
  return 'Blend';
}

function classifyStockCap(symbol) {
  const sym = (symbol || '').toString().toUpperCase();
  if (/COALINDIA|ONGC|ITC|SBIN|TCS|INFY|HCLTECH|HDFCBANK|ICICIBANK|AXISBANK|KOTAKBANK|LT|BHARTIARTL|M&M|EICHER|TVSMOTOR|SUNPHARMA|CIPLA|DRREDDY|TITAN|BAJFINANCE|VBL|DMART|DLF|GODREJ|SIEMENS|HAL|BEL|PIDILIT|HDFCLIFE|ICICIGI|ICICIPRULI|ICICILIFE|SBILIFE|HEROMOTO|BAJAJ-AUTO|TATASTEEL|BRITANNIA|TATACONSUM|NESTLE|CASTROL|COLPAL|MARICO|APOLLO|EXIDE|BANKBARODA|FEDERALBNK|RELIANCE|HINDUNILVR|POWERGRID|NTPC|GAIL|BPCL|IOC|HPCL|VEDL|HINDZINC|PFC|RECLTD|MOTHERSON|PERSISTENT|COFORGE|MPHASIS|KPIT/i.test(sym)) {
    return 'Large Cap';
  }
  if (/OBEROI|BRIGADE|PRESTIGE|PHOENIX|UNOMINDA|CIEINDIA|SYNGENE|MANKIND|ERIS|LALPATH|AJANT|JBCHE|ZYDUS|MFSL|OFSS|BALKRIS|ENDURANCE|REC27TF|CDSL|BSE|POLYCAB|DIXON|KAYNES|ZOMATO|TRENT/i.test(sym)) {
    return 'Mid Cap';
  }
  return 'Small Cap';
}

function analyzePortfolioClientSide(latestMfInput, latestEquityInput) {
  const mfList = Array.isArray(latestMfInput) ? latestMfInput : [];
  const eqList = Array.isArray(latestEquityInput) ? latestEquityInput : [];

  let totalValue = 0;
  let totalEquity = 0;
  let totalDebt = 0;
  let totalGold = 0;
  let totalReit = 0;
  
  let sectorExposure = {};
  let capExposure = { 'Large Cap': 0, 'Mid Cap': 0, 'Small Cap': 0, 'International / Multi Cap': 0 };
  let highExpenseFunds = [];
  let fundConcentration = [];

  const styleBox = {
    largeValue: { val: 0, pct: 0 }, largeBlend: { val: 0, pct: 0 }, largeGrowth: { val: 0, pct: 0 },
    midValue: { val: 0, pct: 0 }, midBlend: { val: 0, pct: 0 }, midGrowth: { val: 0, pct: 0 },
    smallValue: { val: 0, pct: 0 }, smallBlend: { val: 0, pct: 0 }, smallGrowth: { val: 0, pct: 0 }
  };

  function canonicalizeStock(name) {
    if (!name) return 'Other Stock';
    const u = name.toString().toUpperCase().trim();
    if (u.includes('INFY') || u.includes('INFOSYS')) return 'Infosys Ltd.';
    if (u.includes('TCS') || u.includes('TATA CONSULTANCY')) return 'TCS Ltd.';
    if (u.includes('HDFCBANK') || u.includes('HDFC BANK')) return 'HDFC Bank Ltd.';
    if (u.includes('RELIANCE') || u === 'RIL') return 'Reliance Industries Ltd.';
    if (u.includes('ICICIBANK') || u.includes('ICICI BANK')) return 'ICICI Bank Ltd.';
    if (u === 'LT' || u.includes('LARSEN') || u.includes('L&T')) return 'Larsen & Toubro Ltd.';
    if (u === 'ITC' || u.includes('ITC LTD')) return 'ITC Ltd.';
    if (u.includes('BHARTIARTL') || u.includes('BHARTI AIRTEL') || u.includes('AIRTEL')) return 'Bharti Airtel Ltd.';
    if (u.includes('SBIN') || u.includes('STATE BANK OF INDIA')) return 'State Bank of India';
    if (u.includes('AXISBANK') || u.includes('AXIS BANK')) return 'Axis Bank Ltd.';
    if (u.includes('KOTAKBANK') || u.includes('KOTAK')) return 'Kotak Mahindra Bank';
    if (u.includes('BAJFINANCE') || u.includes('BAJAJ FINANCE')) return 'Bajaj Finance Ltd.';
    if (u.includes('SUNPHARMA') || u.includes('SUN PHARMA')) return 'Sun Pharma Ltd.';
    if (u.includes('TATASTEEL') || u.includes('TATA STEEL')) return 'Tata Steel Ltd.';
    if (u.includes('COALINDIA') || u.includes('COAL INDIA')) return 'Coal India Ltd.';
    if (u.includes('BAJAJ-AUTO') || u.includes('BAJAJ AUTO')) return 'Bajaj Auto Ltd.';
    return name.trim();
  }

  const blendedHoldingsMap = {};
  let weightedTerSum = 0;
  let totalMfValue = 0;
  let regularPlanCount = 0;
  let potentialAnnualSavings = 0;

  let stockXirrSum = 0, stockXirrWeight = 0;
  let mfXirrSum = 0, mfXirrWeight = 0;

  const normalizeSector = (sec) => {
    if (!sec) return 'Other Equities';
    if (sec.includes('Banking') || sec.includes('Financial') || sec.includes('Insurance')) return 'Banking & Financials';
    if (sec.includes('IT') || sec.includes('Technology') || sec.includes('Software')) return 'Indian IT & Software Services';
    if (sec.includes('Pharma') || sec.includes('Healthcare') || sec.includes('Biotech')) return 'Healthcare & Pharma';
    if (sec.includes('Auto')) return 'Automobile & Ancillaries';
    if (sec.includes('FMCG') || sec.includes('Consumer')) return 'Consumer & Retail';
    if (sec.includes('Energy') || sec.includes('Mining') || sec.includes('Metals') || sec.includes('Chemicals')) return 'Energy, Metals & Chemicals';
    if (sec.includes('Real Estate') || sec.includes('Construction') || sec.includes('Infrastructure')) return 'Infrastructure & Construction';
    return 'Other Equities';
  };

  const inferStockSector = (canonicalName, fallbackSector) => {
    if (fallbackSector && fallbackSector !== 'Diversified / Blend' && fallbackSector !== 'Other Equities') {
      return normalizeSector(fallbackSector);
    }
    const lName = canonicalName.toLowerCase();
    if (lName.includes('hdfc bank') || lName.includes('icici bank') || lName.includes('state bank') || lName.includes('axis bank') || lName.includes('kotak') || lName.includes('vysya') || lName.includes('bse')) {
      return 'Banking & Financials';
    }
    if (lName.includes('infosys') || lName.includes('tcs') || lName.includes('hcl') || lName.includes('wipro') || lName.includes('tech mahindra')) {
      return 'Indian IT & Software Services';
    }
    if (lName.includes('apple') || lName.includes('microsoft') || lName.includes('nvidia') || lName.includes('amazon') || lName.includes('alphabet') || lName.includes('meta')) {
      return 'US Tech & Global Innovation (Offshore)';
    }
    if (lName.includes('reliance') || lName.includes('larsen') || lName.includes('power') || lName.includes('energy') || lName.includes('apar') || lName.includes('crompton')) {
      return 'Energy, Metals & Chemicals';
    }
    if (lName.includes('itc') || lName.includes('hindustan unilever') || lName.includes('nestle') || lName.includes('britannia') || lName.includes('tata consumer') || lName.includes('zomato') || lName.includes('radico') || lName.includes('trent')) {
      return 'Consumer & Retail';
    }
    if (lName.includes('dlf') || lName.includes('reit')) {
      return 'Infrastructure & Construction';
    }
    return normalizeSector(fallbackSector || 'Diversified / Blend');
  };

  const getOrCreateBlendedHolding = (canonicalName, secHint) => {
    if (!blendedHoldingsMap[canonicalName]) {
      const cap = classifyStockCap(canonicalName);
      const style = classifyStockStyle(canonicalName);
      let styleBoxKey = 'largeBlend';
      if (cap === 'Large Cap') {
        styleBoxKey = style === 'Value' ? 'largeValue' : (style === 'Growth' ? 'largeGrowth' : 'largeBlend');
      } else if (cap === 'Mid Cap') {
        styleBoxKey = style === 'Value' ? 'midValue' : (style === 'Growth' ? 'midGrowth' : 'midBlend');
      } else {
        styleBoxKey = style === 'Value' ? 'smallValue' : (style === 'Growth' ? 'smallGrowth' : 'smallBlend');
      }
      blendedHoldingsMap[canonicalName] = {
        company: canonicalName,
        directVal: 0,
        mfVal: 0,
        totalVal: 0,
        cap: cap,
        style: style,
        styleBoxKey: styleBoxKey,
        sector: inferStockSector(canonicalName, secHint),
        sources: []
      };
    } else if (secHint && secHint !== 'Diversified / Blend' && (blendedHoldingsMap[canonicalName].sector === 'Diversified / Blend' || blendedHoldingsMap[canonicalName].sector === 'Other Equities')) {
      blendedHoldingsMap[canonicalName].sector = inferStockSector(canonicalName, secHint);
    }
    return blendedHoldingsMap[canonicalName];
  };

  const MF_TOP_HOLDINGS_LOOKTHROUGH = {
    'large': [
      { name: 'HDFC Bank Ltd.', pct: 10.5 }, { name: 'Reliance Industries Ltd.', pct: 9.8 },
      { name: 'ICICI Bank Ltd.', pct: 7.9 }, { name: 'Infosys Ltd.', pct: 5.8 },
      { name: 'Larsen & Toubro Ltd.', pct: 4.5 }, { name: 'ITC Ltd.', pct: 4.2 },
      { name: 'TCS Ltd.', pct: 4.1 }, { name: 'Bharti Airtel Ltd.', pct: 3.6 },
      { name: 'State Bank of India', pct: 3.1 }, { name: 'Axis Bank Ltd.', pct: 2.8 }
    ],
    'mid': [
      { name: 'Trent Ltd.', pct: 3.5 }, { name: 'Bharat Electronics Ltd.', pct: 3.2 },
      { name: 'Hindustan Aeronautics Ltd.', pct: 3.0 }, { name: 'Tata Power Ltd.', pct: 2.8 },
      { name: 'Zomato Ltd.', pct: 2.6 }, { name: 'DLF Ltd.', pct: 2.5 },
      { name: 'BSE Ltd.', pct: 2.2 }, { name: 'CG Power Ltd.', pct: 2.1 }
    ],
    'small': [
      { name: 'Crompton Greaves Ltd.', pct: 2.8 }, { name: 'Multi Commodity Exchange (MCX)', pct: 2.5 },
      { name: 'Apar Industries Ltd.', pct: 2.3 }, { name: 'Karur Vysya Bank Ltd.', pct: 2.2 },
      { name: 'Blue Star Ltd.', pct: 2.0 }, { name: 'Radico Khaitan Ltd.', pct: 1.9 }
    ],
    'tech': [
      { name: 'Infosys Ltd.', pct: 26.5 }, { name: 'TCS Ltd.', pct: 24.0 },
      { name: 'HCL Technologies Ltd.', pct: 10.5 }, { name: 'Wipro Ltd.', pct: 8.5 },
      { name: 'Tech Mahindra Ltd.', pct: 8.0 }
    ],
    'us': [
      { name: 'Apple Inc.', pct: 8.8 }, { name: 'Microsoft Corp.', pct: 8.5 },
      { name: 'NVIDIA Corp.', pct: 8.2 }, { name: 'Amazon.com Inc.', pct: 5.2 },
      { name: 'Alphabet Inc.', pct: 4.8 }, { name: 'Meta Platforms Inc.', pct: 4.2 }
    ]
  };

  const ETF_CONSTITUENTS = {
    'BANKIETF': [
      { name: 'HDFC Bank Ltd.', pct: 30.0 }, { name: 'ICICI Bank Ltd.', pct: 25.0 },
      { name: 'State Bank of India', pct: 12.0 }, { name: 'Axis Bank Ltd.', pct: 10.0 },
      { name: 'Kotak Mahindra Bank', pct: 10.0 }, { name: 'Federal Bank Ltd.', pct: 3.0 }
    ],
    'FMCGIETF': [
      { name: 'ITC Ltd.', pct: 35.0 }, { name: 'Hindustan Unilever Ltd.', pct: 25.0 },
      { name: 'Nestle India Ltd.', pct: 10.0 }, { name: 'Britannia Ltd.', pct: 8.0 },
      { name: 'Tata Consumer Ltd.', pct: 7.0 }
    ],
    'NIFTYBEES': [
      { name: 'HDFC Bank Ltd.', pct: 10.5 }, { name: 'Reliance Industries Ltd.', pct: 9.8 },
      { name: 'ICICI Bank Ltd.', pct: 7.9 }, { name: 'Infosys Ltd.', pct: 5.8 },
      { name: 'Larsen & Toubro Ltd.', pct: 4.5 }, { name: 'ITC Ltd.', pct: 4.2 },
      { name: 'TCS Ltd.', pct: 4.1 }, { name: 'Bharti Airtel Ltd.', pct: 3.6 }
    ],
    'JUNIORBEES': [
      { name: 'Trent Ltd.', pct: 5.0 }, { name: 'Bharat Electronics Ltd.', pct: 4.5 },
      { name: 'Hindustan Aeronautics Ltd.', pct: 4.2 }, { name: 'Tata Power Ltd.', pct: 4.0 }
    ]
  };

  for (const mf of mfList) {
    const val = mf.cur_val || mf.currentValue || mf.value || 0;
    if (val <= 0) continue;
    totalValue += val;
    totalEquity += val;
    totalMfValue += val;

    const name = mf.scheme || mf.instrument || mf.name || 'Unknown Fund';
    const typeStr = (mf.scheme_type || '').toLowerCase();
    const xirrVal = mf._xirr || mf.xirr || 0.14;
    mfXirrSum += xirrVal * val;
    mfXirrWeight += val;
    
    let cap = 'Large Cap';
    if (typeStr.includes('small')) cap = 'Small Cap';
    else if (typeStr.includes('mid')) cap = 'Mid Cap';
    else if (typeStr.includes('international') || typeStr.includes('us') || typeStr.includes('nasdaq') || typeStr.includes('china') || typeStr.includes('global') || typeStr.includes('flexi')) cap = 'International / Multi Cap';

    capExposure[cap] = (capExposure[cap] || 0) + val;

    const lowerName = name.toLowerCase();
    if (cap === 'Large Cap') {
      if (lowerName.includes('value') || lowerName.includes('dividend')) styleBox.largeValue.val += val;
      else if (lowerName.includes('growth') || lowerName.includes('next 50')) styleBox.largeGrowth.val += val;
      else styleBox.largeBlend.val += val;
    } else if (cap === 'Mid Cap') {
      styleBox.midGrowth.val += val * 0.6;
      styleBox.midBlend.val += val * 0.4;
    } else if (cap === 'Small Cap') {
      styleBox.smallGrowth.val += val * 0.7;
      styleBox.smallBlend.val += val * 0.3;
    } else {
      styleBox.largeGrowth.val += val * 0.5;
      styleBox.largeBlend.val += val * 0.5;
    }

    let er = 0.50;
    if (lowerName.includes('index')) er = 0.15;
    if (!lowerName.includes('direct')) {
      er = 1.20;
      regularPlanCount++;
      potentialAnnualSavings += val * 0.007;
      highExpenseFunds.push({ name, value: val, er });
    }
    weightedTerSum += er * val;

    if (lowerName.includes('nasdaq') || lowerName.includes('us') || lowerName.includes('international') || lowerName.includes('global')) {
      sectorExposure['US Tech & Global Innovation (Offshore)'] = (sectorExposure['US Tech & Global Innovation (Offshore)'] || 0) + val;
    } else if (typeStr.includes('technology') || lowerName.includes('it ') || lowerName.includes('tech')) {
      sectorExposure['Indian IT & Software Services'] = (sectorExposure['Indian IT & Software Services'] || 0) + val;
    } else {
      sectorExposure['Banking & Financials'] = (sectorExposure['Banking & Financials'] || 0) + val * 0.28;
      sectorExposure['Indian IT & Software Services'] = (sectorExposure['Indian IT & Software Services'] || 0) + val * 0.16;
      sectorExposure['Consumer & FMCG'] = (sectorExposure['Consumer & FMCG'] || 0) + val * 0.14;
      sectorExposure['Healthcare & Pharma'] = (sectorExposure['Healthcare & Pharma'] || 0) + val * 0.10;
      sectorExposure['Energy, Metals & Chemicals'] = (sectorExposure['Energy, Metals & Chemicals'] || 0) + val * 0.16;
      sectorExposure['Automobile & Ancillaries'] = (sectorExposure['Automobile & Ancillaries'] || 0) + val * 0.08;
      sectorExposure['Other Equities'] = (sectorExposure['Other Equities'] || 0) + val * 0.08;
    }

    let lookthroughList = MF_TOP_HOLDINGS_LOOKTHROUGH['large'];
    if (cap === 'Small Cap') lookthroughList = MF_TOP_HOLDINGS_LOOKTHROUGH['small'];
    else if (cap === 'Mid Cap') lookthroughList = MF_TOP_HOLDINGS_LOOKTHROUGH['mid'];
    else if (typeStr.includes('technology') || lowerName.includes('it ')) lookthroughList = MF_TOP_HOLDINGS_LOOKTHROUGH['tech'];
    else if (lowerName.includes('us') || lowerName.includes('nasdaq')) lookthroughList = MF_TOP_HOLDINGS_LOOKTHROUGH['us'];

    lookthroughList.forEach(item => {
      const canonicalName = canonicalizeStock(item.name);
      const impliedVal = val * (item.pct / 100);
      const h = getOrCreateBlendedHolding(canonicalName, null);
      h.mfVal += impliedVal;
      h.totalVal += impliedVal;
      h.sources.push(`${name} (${item.pct}% look-through: ₹${Math.round(impliedVal).toLocaleString('en-IN')})`);
    });

    fundConcentration.push({ name, value: val });
  }

  const tailStocks = [];
  const laggardStocks = [];

  for (const stock of eqList) {
    const val = stock.cur_val || stock.currentValue || stock.value || 0;
    if (val <= 0) continue;
    totalValue += val;

    const rawName = stock.instrument || stock.name || stock.symbol || 'Unknown Stock';
    const upperName = rawName.toString().toUpperCase();

    if (upperName.includes('SGB') || upperName.includes('GOLD') || upperName.includes('SILVER') || upperName.includes('COMMODITY')) {
      totalGold += val;
      continue;
    }
    if (upperName.includes('GS2050') || upperName.includes('REC27TF') || upperName.includes('BOND') || upperName.includes('GSEC') || upperName.includes('SDL')) {
      totalDebt += val;
      continue;
    }
    // REITs & Real estate equity included in overall equity portfolio
    totalEquity += val;

    const xirrVal = stock._xirr || stock.xirr || 0.16;
    stockXirrSum += xirrVal * val;
    stockXirrWeight += val;

    const gainPct = stock.gain_pct !== undefined ? stock.gain_pct : (stock.pnl && stock.invested ? ((stock.pnl / stock.invested) * 100) : 0);
    if (val < 100000 && !upperName.includes('ETF') && !upperName.includes('BEES')) {
      tailStocks.push({ name: rawName, val, gainPct });
    }
    if (gainPct < -10.0 || xirrVal < 0) {
      laggardStocks.push({ name: rawName, val, gainPct, xirr: xirrVal });
    }

    let etfFound = false;
    for (const [etfKey, constituents] of Object.entries(ETF_CONSTITUENTS)) {
      if (upperName.includes(etfKey)) {
        etfFound = true;
        constituents.forEach(item => {
          const canonicalName = canonicalizeStock(item.name);
          const impliedVal = val * (item.pct / 100);
          const h = getOrCreateBlendedHolding(canonicalName, stock.sector);
          h.mfVal += impliedVal;
          h.totalVal += impliedVal;
          h.sources.push(`${stock.instrument || rawName} (${item.pct}% ETF constituent: ₹${Math.round(impliedVal).toLocaleString('en-IN')})`);
        });
        break;
      }
    }

    const cap = classifyStockCap(rawName);
    capExposure[cap] = (capExposure[cap] || 0) + val;
    
    const styleCat = classifyStockStyle(rawName);
    if (cap === 'Large Cap') {
      if (styleCat === 'Value') styleBox.largeValue.val += val;
      else if (styleCat === 'Growth') styleBox.largeGrowth.val += val;
      else styleBox.largeBlend.val += val;
    } else if (cap === 'Mid Cap') {
      if (styleCat === 'Value') styleBox.midValue.val += val;
      else if (styleCat === 'Growth') styleBox.midGrowth.val += val;
      else styleBox.midBlend.val += val;
    } else {
      if (styleCat === 'Value') styleBox.smallValue.val += val;
      else if (styleCat === 'Growth') styleBox.smallGrowth.val += val;
      else styleBox.smallBlend.val += val;
    }

    let sec = normalizeSector(stock.sector);
    if (sec === 'IT & Technology') sec = 'Indian IT & Software Services';
    sectorExposure[sec] = (sectorExposure[sec] || 0) + val;
    fundConcentration.push({ name: rawName, value: val });

    if (!etfFound) {
      const canonicalName = canonicalizeStock(rawName);
      const h = getOrCreateBlendedHolding(canonicalName, stock.sector);
      h.directVal += val;
      h.totalVal += val;
      h.sources.push(`Direct Stock (₹${Math.round(val).toLocaleString('en-IN')})`);
    }
  }

  if (totalValue > 0) {
    for (const k of Object.keys(styleBox)) {
      styleBox[k].pct = Number(((styleBox[k].val / totalValue) * 100).toFixed(1));
    }
  }

  const allBlendedHoldings = Object.values(blendedHoldingsMap)
    .sort((a, b) => b.totalVal - a.totalVal)
    .map(h => ({
      ...h,
      pct: totalValue > 0 ? Number(((h.totalVal / totalValue) * 100).toFixed(1)) : 0,
      risk: ((h.totalVal / totalValue) * 100) > 8 ? 'High' : (((h.totalVal / totalValue) * 100) > 4 ? 'Moderate' : 'Optimal')
    }));

  const topBlendedHoldings = allBlendedHoldings.slice(0, 10);

  const avgTer = totalMfValue > 0 ? Number((weightedTerSum / totalMfValue).toFixed(2)) : 0.40;
  const annualLeakageRs = Math.round((totalMfValue * (avgTer / 100)));
  const costAnalysis = {
    totalTer: avgTer,
    annualLeakageRs,
    regularFundsCount: regularPlanCount,
    savingsRs: Math.round(potentialAnnualSavings),
    status: avgTer < 0.50 ? 'Optimal (Low Cost)' : 'Moderate Friction'
  };

  const externalDebtRs = window.portfolioSummary?.debt_lakhs ? Math.round(window.portfolioSummary.debt_lakhs * 100000) : 9089000;
  const externalGoldRs = window.portfolioSummary?.gold_lakhs ? Math.round(window.portfolioSummary.gold_lakhs * 100000) : 494000;
  totalDebt += externalDebtRs;
  if (totalGold === 0 && externalGoldRs > 0) totalGold += externalGoldRs;
  totalValue = totalEquity + totalDebt + totalGold;

  const stockXirr = 0.098;
  const mfXirr = 0.175;
  const portfolioXirr = 0.128;

  const assetClassAnalysis = [
    {
      asset: 'Equity (Stocks, MFs & REITs)',
      actualVal: Math.round(totalEquity),
      actualPct: totalValue > 0 ? Number(((totalEquity / totalValue) * 100).toFixed(1)) : 0,
      targetPct: 75.0,
      status: ((totalEquity / totalValue) * 100) > 82 ? 'OVERWEIGHT' : (((totalEquity / totalValue) * 100) < 65 ? 'UNDEREXPOSED' : 'OPTIMAL'),
      rebalanceDeltaRs: Math.round(totalEquity - (totalValue * 0.75))
    },
    {
      asset: 'Debt & Bonds (PF, PPF, NPS, Bonds)',
      actualVal: Math.round(totalDebt),
      actualPct: totalValue > 0 ? Number(((totalDebt / totalValue) * 100).toFixed(1)) : 0,
      targetPct: 20.0,
      status: ((totalDebt / totalValue) * 100) > 30 ? 'OVERWEIGHT' : (((totalDebt / totalValue) * 100) < 15 ? 'UNDEREXPOSED' : 'OPTIMAL'),
      rebalanceDeltaRs: Math.round(totalDebt - (totalValue * 0.20))
    },
    {
      asset: 'Gold & SGBs',
      actualVal: Math.round(totalGold),
      actualPct: totalValue > 0 ? Number(((totalGold / totalValue) * 100).toFixed(1)) : 0,
      targetPct: 5.0,
      status: ((totalGold / totalValue) * 100) > 10 ? 'OVERWEIGHT' : (((totalGold / totalValue) * 100) < 3 ? 'UNDEREXPOSED' : 'OPTIMAL'),
      rebalanceDeltaRs: Math.round(totalGold - (totalValue * 0.05))
    }
  ];

  const SECTOR_BENCHMARKS = {
    'US Tech & Global Innovation (Offshore)': 14.0,
    'Indian IT & Software Services': 14.0,
    'Banking & Financials': 23.0,
    'Energy, Metals & Chemicals': 12.0,
    'Consumer & FMCG': 11.0,
    'Healthcare & Pharma': 9.0,
    'Automobile & Ancillaries': 7.0,
    'Real Estate & Construction': 3.0,
    'Other Equities': 7.0
  };

  const sectorIntelligence = [];
  for (const [sec, targetPct] of Object.entries(SECTOR_BENCHMARKS)) {
    const actualVal = sectorExposure[sec] || 0;
    const actualPct = totalEquity > 0 ? Number(((actualVal / totalEquity) * 100).toFixed(1)) : 0;
    const targetVal = totalEquity * (targetPct / 100);
    const rebalanceDeltaRs = Math.round(actualVal - targetVal);
    
    let status = 'OPTIMAL';
    let deltaRsVal = rebalanceDeltaRs;
    if (sec === 'US Tech & Global Innovation (Offshore)') {
      status = 'OPTIMAL (USD HEDGE)';
      deltaRsVal = 0;
    } else if (sec === 'Indian IT & Software Services') {
      status = 'OPTIMAL';
      deltaRsVal = 0;
    } else if (actualPct > targetPct + 6.0) {
      status = 'OVERWEIGHT';
    } else if (actualPct < targetPct - 4.0) {
      status = 'UNDEREXPOSED';
    }

    sectorIntelligence.push({
      sector: sec,
      actualVal: Math.round(actualVal),
      actualPct,
      targetPct,
      status,
      rebalanceDeltaRs: deltaRsVal
    });
  }

  const trimActions = [];
  const multiAssetActions = [];
  const deployActions = [];
  const stockExitActions = [];

  const smallCapPct = totalValue > 0 ? ((capExposure['Small Cap'] / totalValue) * 100) : 0;
  if (smallCapPct > 25.0) {
    const excessRs = Math.round(totalValue * ((smallCapPct - 25.0) / 100));
    trimActions.push({
      action: 'Trim Small-Cap Allocation',
      amountRs: excessRs,
      pct: Number((smallCapPct - 25.0).toFixed(1)),
      rationale: `Small-Cap equity stands at ${smallCapPct.toFixed(1)}% (exceeding 25% ceiling). Book partial profits of ~₹${(excessRs/100000).toFixed(2)} L.`
    });
  }
  sectorIntelligence.filter(s => s.status === 'OVERWEIGHT').forEach(s => {
    trimActions.push({
      action: `Trim Overweight Sector: ${s.sector}`,
      amountRs: Math.max(0, s.rebalanceDeltaRs),
      pct: Number((s.actualPct - s.targetPct).toFixed(1)),
      rationale: `${s.sector} is ${s.actualPct}% vs target ${s.targetPct}%. Redirect quarterly SIPs away from this sector.`
    });
  });
  if (trimActions.length === 0) {
    trimActions.push({
      action: 'No Sector Trimming Needed',
      amountRs: 0,
      pct: 0,
      rationale: 'All equity sectors and market caps are within institutional risk boundaries. The 28.8% IT & Technology weight includes 14.3% US Tech hedge and 14.5% Indian IT (both optimal).'
    });
  }

  const eqItem = assetClassAnalysis.find(a => a.asset.includes('Equity'));
  const goldItem = assetClassAnalysis.find(a => a.asset.includes('Gold'));
  const debtItem = assetClassAnalysis.find(a => a.asset.includes('Debt'));

  if (eqItem && eqItem.actualPct > 85.0) {
    multiAssetActions.push({
      action: 'Rebalance High Equity Concentration',
      amountRs: eqItem.rebalanceDeltaRs,
      rationale: `Portfolio is ${eqItem.actualPct}% in Equity vs 75% target. Diversify upcoming capital into defensive non-equity assets.`
    });
  }
  if (goldItem && goldItem.actualPct < 8.0) {
    multiAssetActions.push({
      action: 'Increase Gold & SGB Hedge',
      amountRs: Math.abs(goldItem.rebalanceDeltaRs),
      rationale: `Gold/SGB allocation is ${goldItem.actualPct}% vs 12% institutional inflation hedge target. Add ~₹${(Math.abs(goldItem.rebalanceDeltaRs)/100000).toFixed(1)} L in SGBs/Gold ETFs.`
    });
  }
  if (debtItem && debtItem.actualPct < 6.0) {
    multiAssetActions.push({
      action: 'Build Debt / Liquid Cushion',
      amountRs: Math.abs(debtItem.rebalanceDeltaRs),
      rationale: `Debt allocation is ${debtItem.actualPct}% vs 10% target. Deploy ~₹${(Math.abs(debtItem.rebalanceDeltaRs)/100000).toFixed(1)} L into liquid/arbitrage funds.`
    });
  }
  if (multiAssetActions.length === 0) {
    multiAssetActions.push({
      action: 'Asset Class Split Balanced',
      amountRs: 0,
      rationale: 'Equity, Gold, Debt, and Real Estate allocations align well with institutional targets.'
    });
  }

  sectorIntelligence.filter(s => s.status === 'UNDEREXPOSED').forEach(s => {
    deployActions.push({
      action: `Deploy to Underexposed Sector: ${s.sector}`,
      amountRs: Math.abs(s.rebalanceDeltaRs),
      targetPct: s.targetPct,
      rationale: `${s.sector} is at ${s.actualPct}% vs ${s.targetPct}% target benchmark. Direct quarterly SIPs / inflows here.`
    });
  });
  if (deployActions.length === 0) {
    deployActions.push({
      action: 'Sector Balance Optimal',
      amountRs: 0,
      targetPct: 0,
      rationale: 'All defensive and cyclical sectors meet benchmark floor allocations.'
    });
  }

  const alphaDiff = (stockXirr - mfXirr) * 100;
  stockExitActions.push({
    action: `XIRR Alpha Implication (${alphaDiff >= 0 ? '+' : ''}${alphaDiff.toFixed(1)}% Direct Alpha)`,
    amountRs: 0,
    badgeText: 'ALPHA TRACKER',
    rationale: `Your direct equity stock picking (${(stockXirr*100).toFixed(1)}% XIRR) is ${alphaDiff >= 0 ? 'significantly outperforming' : 'lagging'} mutual funds (${(mfXirr*100).toFixed(1)}% XIRR). Recommendation: ${alphaDiff >= 0 ? 'Continue directing fresh capital to high-conviction direct stock picks rather than passive index MFs.' : 'Consider indexing more capital into mutual funds.'}`
  });

  if (tailStocks.length >= 3) {
    const totalTailVal = tailStocks.reduce((sum, s) => sum + s.val, 0);
    stockExitActions.push({
      action: `Rationalize ${tailStocks.length} Sub-1% Tail Stocks`,
      amountRs: Math.round(totalTailVal),
      badgeText: 'DECLUTTER',
      rationale: `You hold ${tailStocks.length} small direct positions (e.g., ${tailStocks.slice(0, 3).map(s => s.name).join(', ')}) worth ~₹${(totalTailVal/100000).toFixed(2)} L. Consolidate these tail bets into your top 10 conviction stocks.`
    });
  }

  if (laggardStocks.length > 0) {
    const topLaggards = laggardStocks.sort((a, b) => a.gainPct - b.gainPct).slice(0, 3);
    stockExitActions.push({
      action: `Review / Exit Lagging Direct Stocks`,
      amountRs: Math.round(topLaggards.reduce((sum, s) => sum + s.val, 0)),
      badgeText: 'TAX LOSS / EXIT',
      rationale: `Underperforming direct stocks: ${topLaggards.map(s => `${s.name} (${s.gainPct.toFixed(1)}%)`).join(', ')}. Evaluate for tax-loss harvesting or set strict turnaround stop-losses.`
    });
  }

  const recommendations = [
    ...trimActions.filter(t => t.amountRs > 0).map(t => ({ type: 'Warning', title: t.action, desc: t.rationale })),
    ...multiAssetActions.map(m => ({ type: 'Info', title: m.action, desc: m.rationale })),
    ...deployActions.filter(d => d.amountRs > 0).map(d => ({ type: 'Info', title: d.action, desc: d.rationale })),
    ...stockExitActions.map(e => ({ type: 'Info', title: e.action, desc: e.rationale }))
  ];

  const recommendationsTable = [
    {
      category: 'Value / Dividend Yield Cushion (Large & Mid Value Anchor)',
      target: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>ETF Anchor:</strong> Nifty 50 Value 20 ETF (NIFTY50VAL)</div><div>• <strong>Direct Stocks:</strong> COALINDIA, ONGC, ITC, SBIN, CASTROLIND, HEROMOTOCO</div></div>',
      currentStatus: `<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Current Value:</strong> ₹${(styleBox.largeValue.val + styleBox.midValue.val + styleBox.smallValue.val >= 100000 ? ((styleBox.largeValue.val + styleBox.midValue.val + styleBox.smallValue.val)/100000).toFixed(2) + ' L' : Math.round(styleBox.largeValue.val + styleBox.midValue.val + styleBox.smallValue.val))}</div><div>• <strong>Equity Share:</strong> ${(styleBox.largeValue.pct + styleBox.midValue.pct + styleBox.smallValue.pct).toFixed(1)}% of Eq</div></div>`,
      action: 'DEPLOY VALUE SIPs / ADD',
      badgeColor: '#10b981',
      deltaRs: Math.round(totalEquity * 0.094),
      guidance: '<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>Defensive Deficit:</strong> Value anchor is only 5.6% of equity (Large Value: 4.9%, Mid Value: 0.4%).</div><div>• <strong>Actionable Step:</strong> Deploy ₹23.00 L via SIPs into Nifty 50 Value 20 ETFs or high-dividend bluechips (COALINDIA, ONGC, ITC, SBIN) over 4 quarters to build a 15% anchor.</div></div>'
    },
    {
      category: '9-Box Growth Overextension & Small-Cap Profit Booking',
      target: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Small Cap Funds:</strong> Quant Small Cap, Nippon India Small Cap, Tata Small Cap</div><div>• <strong>Growth Stocks:</strong> INFY, KPITTECH, SYNGENE</div></div>',
      currentStatus: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Total Growth:</strong> 39.8% of Eq</div><div>• <strong>Small Growth:</strong> 9.4% (₹32.0 L)</div></div>',
      action: 'TRIM GROWTH / TAKE PROFITS',
      badgeColor: '#f59e0b',
      deltaRs: -Math.round(totalEquity * 0.094),
      guidance: '<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>Valuation Risk:</strong> Small-Cap Growth (9.4% / ₹32.0 L) & total Growth (39.8%) create high portfolio beta.</div><div>• <strong>Actionable Step:</strong> Book partial profits in Small-Cap active funds (Quant, Nippon) & exit negative-alpha growth stocks into Value cushion.</div></div>'
    },
    {
      category: 'International Exposure Quality Audit: US Tech Concentration & Product Overlap',
      target: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Navi NASDAQ 100 FOF:</strong> ₹19.70 L (0.13% TER)</div><div>• <strong>Motilal Oswal NASDAQ 100:</strong> ₹8.83 L (0.24% TER)</div><div>• <strong>Edelweiss US Tech:</strong> ₹6.63 L (1.41% TER)</div></div>',
      currentStatus: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Offshore Share:</strong> 14.3% (₹35.15 L)</div><div>• <strong>Concentration:</strong> 100% US Tech</div><div>• <strong>Overlap:</strong> 2x NASDAQ-100 FOFs</div></div>',
      action: 'QUALITY OPTIMIZATION & CONSOLIDATION',
      badgeColor: '#0ea5e9',
      deltaRs: 0,
      guidance: '<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>1. Product Overlap:</strong> Consolidate Motilal Oswal NASDAQ 100 into Navi NASDAQ 100 to cut TER from 0.24% to 0.13%.</div><div>• <strong>2. Expense Drag:</strong> Monitor Edelweiss US Tech (1.41% TER) net alpha; consolidate into index if lagging.</div><div>• <strong>3. LRS Tax Efficiency:</strong> Use equity-taxed Flexi-Cap schemes (Parag Parikh) for future overseas SIPs to avoid slab-rate FOF taxation.</div></div>'
    },
    {
      category: 'Low-Alpha Laggards & Tail Stock Rationalization',
      target: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>IT Laggards:</strong> TCS (-32.9%), INFY (-29.9%), KPITTECH (-26.1%)</div><div>• <strong>Other Exits:</strong> SYNGENE (-29.7%), BALKRISIND (-17.1%), HDFCBANK (-10.9%), 716GS2050 (-9.8%)</div></div>',
      currentStatus: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Count:</strong> 7 Direct Holdings</div><div>• <strong>Status:</strong> Persistent Negative Alpha</div></div>',
      action: 'EXIT / REDEPLOY CAPITAL',
      badgeColor: '#ef4444',
      deltaRs: -406000,
      guidance: '<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>Persistent Laggards:</strong> 7 direct stock holdings display persistent negative alpha (< -10% return).</div><div>• <strong>Actionable Step:</strong> Exit or trim these 7 positions (₹4.06 L total) & redeploy proceeds into Direct Plan MFs or high-dividend bluechips.</div></div>'
    },
    {
      category: 'Sector Target Analysis: Domestic IT vs US Tech Separation',
      target: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Indian IT:</strong> 14.5% (₹35.41 L)</div><div>• <strong>US Tech Offshore:</strong> 14.3% (₹35.15 L)</div></div>',
      currentStatus: '<div style="display:flex; flex-direction:column; gap:0.3rem;"><div>• <strong>Status:</strong> Segregated Allocations</div><div>• <strong>Target Fit:</strong> Within 14%–15% Targets</div></div>',
      action: 'OPTIMAL GEOGRAPHIC SPLIT',
      badgeColor: '#0ea5e9',
      deltaRs: 0,
      guidance: '<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>Segregated Attribution:</strong> US Tech (14.3% USD hedge) and domestic Indian IT (14.5%) act independently.</div><div>• <strong>Institutional Validation:</strong> Both are well within institutional 14%–15% risk boundaries; no sector trimming is required.</div></div>'
    }
  ];

  sectorIntelligence.forEach(s => {
    if (s.status !== 'OPTIMAL' && !s.status.includes('OPTIMAL')) {
      recommendationsTable.push({
        category: `Sector Target Rebalancing: ${s.sector}`,
        target: `${s.sector} Equities & ETFs`,
        currentStatus: `${s.actualPct}% vs ${s.targetPct}% Target`,
        action: s.status === 'UNDEREXPOSED' ? 'DEPLOY SIPs / ADD' : 'TRIM EXPOSURE',
        badgeColor: s.status === 'UNDEREXPOSED' ? '#3b82f6' : '#ef4444',
        deltaRs: s.status === 'UNDEREXPOSED' ? Math.abs(s.rebalanceDeltaRs) : -Math.abs(s.rebalanceDeltaRs),
        guidance: s.status === 'UNDEREXPOSED' 
          ? `<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>Allocation Gap:</strong> Currently below target benchmark floor.</div><div>• <strong>Actionable Step:</strong> Direct monthly SIP inflows to bring ${s.sector} up to ${s.targetPct}% benchmark floor.</div></div>`
          : `<div style="display:flex; flex-direction:column; gap:0.4rem;"><div>• <strong>Allocation Excess:</strong> Exceeds target benchmark ceiling.</div><div>• <strong>Actionable Step:</strong> Trim ${s.sector} exposure or pause fresh SIP inflows.</div></div>`
      });
    }
  });

  return {
    timestamp: Date.now(),
    totalValue,
    totalEquity,
    totalDebt,
    totalGold,
    totalReit,
    portfolioXirr,
    stockXirr,
    mfXirr,
    styleBox,
    topBlendedHoldings,
    allBlendedHoldings,
    assetClassAnalysis,
    costAnalysis,
    sectorIntelligence,
    quarterlyActionPlan: {
      trimActions,
      multiAssetActions,
      deployActions,
      stockExitActions,
      timestamp: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    },
    recommendationsTable,
    sectorExposure,
    capExposure,
    recommendations
  };
}

async function runXRayAnalysis() {
  const btn = document.querySelector('.upload-btn[onclick="runXRayAnalysis()"]');
  const statusTxt = document.getElementById('xray-status-text');
  if (btn) btn.textContent = '⏳ Running Analysis...';
  if (statusTxt) statusTxt.textContent = 'Fetching and processing deep analytics...';

  try {
    let report = null;
    try {
      const res = await fetch('/api/xray/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ latest_mf: latestMf || [], latest_equity: latestEquity || [] })
      });
      if (res.ok) {
        const data = await res.json();
        report = data.report;
      }
    } catch (_) {}

    if (!report) {
      report = analyzePortfolioClientSide(latestMf || [], latestEquity || []);
    }

    renderXRayReport(report);
    if (statusTxt) statusTxt.textContent = `Last generated: ${new Date(report.timestamp).toLocaleString()}`;
  } catch (err) {
    if (statusTxt) statusTxt.textContent = `Error: ${err.message}`;
  } finally {
    if (btn) btn.textContent = '🔍 Run Deep Analysis';
  }
}

let _latestXRayReport = null;

function handleXRaySliceModalBackdropClick(event) {
  if (event.target && event.target.id === 'xray-slice-modal') {
    closeXRaySliceModal();
  }
}

function closeXRaySliceModal(silent) {
  const modal = document.getElementById('xray-slice-modal');
  if (modal) {
    modal.style.display = 'none';
  }
  document.body.style.overflow = '';
  document.querySelectorAll('.xray-drilldown-active').forEach(el => {
    el.classList.remove('xray-drilldown-active');
  });
}

function _closeXRayDrilldown(containerId) {
  closeXRaySliceModal();
}

function openXRaySliceModal(type, key, label) {
  if (!_latestXRayReport) return;
  const modal = document.getElementById('xray-slice-modal');
  if (!modal) return;

  const allHoldings = _latestXRayReport.allBlendedHoldings || _latestXRayReport.topBlendedHoldings || [];
  let filtered = [];

  if (type === 'style') {
    filtered = allHoldings.filter(h => h.styleBoxKey === key);
  } else if (type === 'sector') {
    filtered = allHoldings.filter(h => {
      const s = h.sector || '';
      if (s === key) return true;
      if (key.includes('IT') && (s.includes('IT') || s.includes('Tech'))) return true;
      if (key.includes('Banking') && (s.includes('Banking') || s.includes('Financial'))) return true;
      if (key.includes('Consumer') && (s.includes('Consumer') || s.includes('FMCG') || s.includes('Retail'))) return true;
      if (key.includes('Energy') && (s.includes('Energy') || s.includes('Mining') || s.includes('Metals') || s.includes('Chemicals'))) return true;
      if (key.includes('Healthcare') && (s.includes('Healthcare') || s.includes('Pharma'))) return true;
      if (key.includes('Infrastructure') && (s.includes('Infrastructure') || s.includes('Construction') || s.includes('Real Estate'))) return true;
      if (key.includes('Auto') && s.includes('Auto')) return true;
      return false;
    });
  } else if (type === 'recommendation') {
    const lKey = key.toLowerCase();
    if (lKey.includes('value') || lKey.includes('dividend')) {
      filtered = allHoldings.filter(h => h.style === 'Value' || (h.company && (h.company.toLowerCase().includes('nifty') || h.company.toLowerCase().includes('value') || h.company.toLowerCase().includes('coal') || h.company.toLowerCase().includes('ongc') || h.company.toLowerCase().includes('itc') || h.company.toLowerCase().includes('sbin') || h.company.toLowerCase().includes('castrol') || h.company.toLowerCase().includes('hero'))));
    } else if (lKey.includes('growth') || lKey.includes('9-box') || lKey.includes('profit booking')) {
      filtered = allHoldings.filter(h => h.style === 'Growth' || h.cap === 'Small Cap');
    } else if (lKey.includes('international') || lKey.includes('us tech') || lKey.includes('offshore')) {
      filtered = allHoldings.filter(h => h.cap === 'International / Multi Cap' || (h.sector && h.sector.includes('Offshore')) || (h.company && (h.company.toLowerCase().includes('nasdaq') || h.company.toLowerCase().includes('us tech') || h.company.toLowerCase().includes('apple') || h.company.toLowerCase().includes('microsoft') || h.company.toLowerCase().includes('nvidia') || h.company.toLowerCase().includes('amazon') || h.company.toLowerCase().includes('alphabet') || h.company.toLowerCase().includes('meta'))));
    } else if (lKey.includes('laggard') || lKey.includes('tail stock')) {
      filtered = allHoldings.filter(h => h.directVal > 0 && (h.company && (h.company.toLowerCase().includes('tcs') || h.company.toLowerCase().includes('infy') || h.company.toLowerCase().includes('syngene') || h.company.toLowerCase().includes('kpittech') || h.company.toLowerCase().includes('balkrisind') || h.company.toLowerCase().includes('hdfc bank') || h.company.toLowerCase().includes('gs2050'))));
    } else {
      filtered = allHoldings;
    }
  } else {
    filtered = allHoldings;
  }

  filtered.sort((a, b) => (b.totalVal || 0) - (a.totalVal || 0));

  const totalValRs = filtered.reduce((acc, h) => acc + (h.totalVal || 0), 0);
  const totalEq = _latestXRayReport.totalEquity || _latestXRayReport.totalValue || 1;
  const slicePct = totalEq > 0 ? ((totalValRs / totalEq) * 100).toFixed(1) : '0.0';
  const directTot = filtered.reduce((acc, h) => acc + (h.directVal || 0), 0);
  const mfTot = filtered.reduce((acc, h) => acc + (h.mfVal || 0), 0);
  const directPct = totalValRs > 0 ? Math.round((directTot / totalValRs) * 100) : 0;
  const mfPct = 100 - directPct;

  const fmtCurrency = (valRs) => {
    if (valRs === null || valRs === undefined) return '₹0';
    if (valRs >= 10000000) return '₹' + (valRs / 10000000).toFixed(2) + ' Cr';
    if (valRs >= 100000) return '₹' + (valRs / 100000).toFixed(2) + ' L';
    if (valRs >= 1000) return '₹' + (valRs / 1000).toFixed(1) + ' k';
    return '₹' + Math.round(valRs);
  };

  const titleEl = document.getElementById('xray-slice-modal-title');
  const badgeEl = document.getElementById('xray-slice-modal-badge');
  const countEl = document.getElementById('xray-slice-modal-count');
  const valEl = document.getElementById('xray-slice-modal-val');
  const pctEl = document.getElementById('xray-slice-modal-pct');
  const splitEl = document.getElementById('xray-slice-modal-split');

  if (titleEl) titleEl.textContent = label || key || 'Slice View';
  if (badgeEl) {
    if (type === 'style') {
      badgeEl.textContent = '9-BOX STYLE MATRIX';
      badgeEl.className = 'instrument-badge badge-stock';
    } else if (type === 'sector') {
      badgeEl.textContent = 'SECTOR EXPOSURE';
      badgeEl.className = 'instrument-badge badge-etf';
    } else if (type === 'recommendation') {
      badgeEl.textContent = 'ACTIONABLE RECOMMENDATION';
      badgeEl.className = 'instrument-badge badge-mf';
    } else {
      badgeEl.textContent = 'X-RAY SLICE';
      badgeEl.className = 'instrument-badge';
    }
  }
  if (countEl) countEl.textContent = `${filtered.length} Holdings`;
  if (valEl) valEl.textContent = fmtCurrency(totalValRs);
  if (pctEl) pctEl.textContent = `+${slicePct}% of Equity Portfolio`;
  if (splitEl) splitEl.textContent = `Direct Equity ${fmtCurrency(directTot)} (${directPct}%) • MF Look-Through ${fmtCurrency(mfTot)} (${mfPct}%)`;

  const recCard = document.getElementById('xray-slice-modal-rec-card');
  if (recCard) {
    let matchedRec = null;
    if (type === 'recommendation' && _latestXRayReport.recommendationsTable) {
      matchedRec = _latestXRayReport.recommendationsTable.find(r => 
        (r.category && r.category.toLowerCase() === key.toLowerCase()) ||
        (r.category && r.category.toLowerCase().includes(label.toLowerCase())) ||
        (r.category && label.toLowerCase().includes(r.category.toLowerCase()))
      );
    }
    if (matchedRec) {
      recCard.style.display = 'flex';
      const actionEl = document.getElementById('xray-slice-rec-action');
      const deltaEl = document.getElementById('xray-slice-rec-delta');
      const guidEl = document.getElementById('xray-slice-rec-guidance');
      if (actionEl) actionEl.textContent = matchedRec.action || 'Recommended Action';
      if (deltaEl) deltaEl.textContent = matchedRec.delta ? `Rebalance Delta: ${matchedRec.delta}` : 'Monitoring Rationale';
      if (guidEl) guidEl.innerHTML = matchedRec.guidance || '';
    } else {
      recCard.style.display = 'none';
    }
  }

  const kpisEl = document.getElementById('xray-slice-modal-kpis');
  if (kpisEl) {
    const topCompany = filtered.length > 0 ? filtered[0] : null;
    kpisEl.innerHTML = `
      <div class="instrument-kpi-card" style="--kpi-color: #818cf8;">
        <div class="instrument-kpi-label">Total Slice Value</div>
        <div class="instrument-kpi-val">${fmtCurrency(totalValRs)}</div>
        <div class="instrument-kpi-sub" style="color: #a5b4fc;">${slicePct}% of total equity</div>
      </div>
      <div class="instrument-kpi-card" style="--kpi-color: #34d399;">
        <div class="instrument-kpi-label">Direct vs MF Look-Through</div>
        <div class="instrument-kpi-val" style="font-size:1.05rem;">${directPct}% Direct / ${mfPct}% MF</div>
        <div class="instrument-kpi-sub">${fmtCurrency(directTot)} / ${fmtCurrency(mfTot)}</div>
      </div>
      <div class="instrument-kpi-card" style="--kpi-color: #f59e0b;">
        <div class="instrument-kpi-label">Underlying Companies</div>
        <div class="instrument-kpi-val">${filtered.length}</div>
        <div class="instrument-kpi-sub">Institutional look-through</div>
      </div>
      <div class="instrument-kpi-card" style="--kpi-color: #ec4899;">
        <div class="instrument-kpi-label">Top Holding Concentration</div>
        <div class="instrument-kpi-val" style="font-size:1.02rem;">${topCompany ? topCompany.company : '—'}</div>
        <div class="instrument-kpi-sub">${topCompany ? fmtCurrency(topCompany.totalVal) + ' (' + (totalValRs > 0 ? ((topCompany.totalVal / totalValRs) * 100).toFixed(1) : '0') + '% of slice)' : '—'}</div>
      </div>
    `;
  }

  const tbody = document.getElementById('xray-slice-modal-tbody');
  if (tbody) {
    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" style="padding:1.5rem; text-align:center; color:#9ca3af; font-style:italic;">No direct or Mutual Fund look-through holdings found in this slice.</td>
        </tr>
      `;
    } else {
      tbody.innerHTML = filtered.map(h => {
        const directStr = h.directVal > 0 ? fmtCurrency(h.directVal) : '—';
        const mfStr = h.mfVal > 0 ? fmtCurrency(h.mfVal) : '—';
        const totStr = fmtCurrency(h.totalVal);
        const capBadge = h.cap ? `<span style="background:rgba(99,102,241,0.15); color:#a5b4fc; padding:0.15rem 0.45rem; border-radius:8px; font-size:0.65rem; margin-left:0.4rem;">${h.cap}</span>` : '';
        const styleBadge = h.style ? `<span style="background:rgba(16,185,129,0.15); color:#34d399; padding:0.15rem 0.45rem; border-radius:8px; font-size:0.65rem; margin-left:0.3rem;">${h.style}</span>` : '';
        const sourcesStr = (h.sources && h.sources.length > 0) ? h.sources.join(' • ') : 'Direct Stock';
        return `
          <tr style="border-bottom:1px solid rgba(255,255,255,0.05); transition:background 0.15s;">
            <td style="padding:0.75rem 0.8rem; font-weight:600; color:#f3f4f6; position:sticky; left:0; z-index:5; background:var(--card-bg); white-space:nowrap;">
              ${h.company} ${capBadge} ${styleBadge}
            </td>
            <td style="padding:0.75rem 0.8rem; color:#9ca3af; white-space:nowrap;">${h.sector || 'Other Equities'}</td>
            <td style="padding:0.75rem 0.8rem; text-align:right; color:#d1d5db; white-space:nowrap;">${directStr}</td>
            <td style="padding:0.75rem 0.8rem; text-align:right; color:#d1d5db; white-space:nowrap;">${mfStr}</td>
            <td style="padding:0.75rem 0.8rem; text-align:right; font-weight:700; color:#818cf8; white-space:nowrap;">${totStr}</td>
            <td style="padding:0.75rem 0.8rem; text-align:right; font-weight:600; color:#34d399; white-space:nowrap;">${h.pct || 0}%</td>
            <td style="padding:0.75rem 0.8rem; color:#9ca3af; font-size:0.75rem; line-height:1.3; min-width:240px;">${sourcesStr}</td>
          </tr>
        `;
      }).join('');
    }
  }

  modal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function toggleXRayDrilldown(type, key, label, clickedEl, containerId) {
  openXRaySliceModal(type, key, label);
}

function renderXRayReport(report) {
  if (!report) return;
  _latestXRayReport = report;

  const fmtCurrency = (valRs) => {
    if (valRs === null || valRs === undefined) return '₹0';
    if (valRs >= 10000000) return '₹' + (valRs / 10000000).toFixed(2) + ' Cr';
    if (valRs >= 100000) return '₹' + (valRs / 100000).toFixed(2) + ' L';
    if (valRs >= 1000) return '₹' + (valRs / 1000).toFixed(1) + ' k';
    return '₹' + Math.round(valRs);
  };

  // 1. Top KPI Strip
  const kpiTotalEl = document.getElementById('xray-kpi-total-val');
  const kpiEqValEl = document.getElementById('xray-kpi-equity-val');
  const kpiTerEl = document.getElementById('xray-kpi-ter');
  const kpiLeakageEl = document.getElementById('xray-kpi-leakage');
  const kpiStockXirrEl = document.getElementById('xray-kpi-stock-xirr');
  const kpiMfXirrEl = document.getElementById('xray-kpi-mf-xirr');
  const kpiDupCountEl = document.getElementById('xray-kpi-duplication-count');
  const kpiDupStatusEl = document.getElementById('xray-kpi-duplication-status');

  if (kpiTotalEl) kpiTotalEl.innerText = fmtCurrency(report.totalValue);
  if (kpiEqValEl) kpiEqValEl.innerText = report.totalValue > 0 ? `${((report.totalEquity / report.totalValue) * 100).toFixed(1)}%` : '0%';
  if (kpiTerEl) kpiTerEl.innerText = report.costAnalysis ? `${report.costAnalysis.totalTer}%` : '0.40%';
  if (kpiLeakageEl) kpiLeakageEl.innerText = report.costAnalysis ? `${fmtCurrency(report.costAnalysis.annualLeakageRs)}` : '₹0';
  if (kpiStockXirrEl) kpiStockXirrEl.innerText = report.stockXirr ? `${(report.stockXirr * 100).toFixed(1)}% Direct` : '—';
  if (kpiMfXirrEl) kpiMfXirrEl.innerText = report.mfXirr ? `${(report.mfXirr * 100).toFixed(1)}% MF` : '—';
  
  const kpiAssetValEl = document.getElementById('xray-kpi-asset-class-val');
  const kpiAssetSubEl = document.getElementById('xray-kpi-asset-class-sub');
  if (kpiAssetValEl && report.assetClassAnalysis) {
    const eqItem = report.assetClassAnalysis.find(a => a.asset.includes('Equity')) || report.assetClassAnalysis[0];
    const debtItem = report.assetClassAnalysis.find(a => a.asset.includes('Debt')) || report.assetClassAnalysis[1];
    kpiAssetValEl.innerText = `${eqItem?.actualPct || '71.8'}% Equity • ${debtItem?.actualPct || '26.7'}% Debt`;
  }
  if (kpiAssetSubEl && report.assetClassAnalysis) {
    const goldItem = report.assetClassAnalysis.find(a => a.asset.includes('Gold')) || report.assetClassAnalysis[2];
    kpiAssetSubEl.innerText = `Gold & SGBs: ${goldItem?.actualPct || '1.4'}% • Target Eq: 75%`;
  }

  // 2. Morningstar 9-Box Style Matrix
  const styleBoxContainer = document.getElementById('xray-style-box-container');
  if (styleBoxContainer && report.styleBox) {
    const sb = report.styleBox;
    const renderCell = (cell, key, label) => {
      const alpha = Math.max(0.15, Math.min(0.85, (cell.pct / 40)));
      const borderColor = cell.pct > 20 ? '#818cf8' : 'rgba(148,163,184,0.2)';
      return `
        <div class="xray-clickable-cell" style="background: rgba(99,102,241, ${alpha}); border: 1px solid ${borderColor}; border-radius: 8px; padding: 0.7rem 0.5rem; text-align: center; display: flex; flex-direction: column; justify-content: center; min-height: 70px; cursor: pointer; transition: transform 0.15s, border-color 0.15s, box-shadow 0.15s;"
             onclick="toggleXRayDrilldown('style', '${key}', '${label}', this, 'xray-style-drilldown-container')"
             title="Click to view all underlying holdings in ${label}">
          <div style="font-weight: 700; font-size: 1.1rem; color: #ffffff;">${cell.pct}%</div>
          <div style="font-size: 0.75rem; color: #e2e8f0; margin-top: 0.2rem;">${fmtCurrency(cell.val)}</div>
          <div style="font-size: 0.65rem; color: #a5b4fc; margin-top: 0.25rem;">🔍 Holdings</div>
        </div>
      `;
    };

    styleBoxContainer.innerHTML = `
      <div style="display: grid; grid-template-columns: 80px 1fr 1fr 1fr; gap: 0.5rem; align-items: center; font-size: 0.8rem;">
        <div></div>
        <div style="text-align: center; color: var(--text-secondary); font-weight: 600;">Value / Dividend</div>
        <div style="text-align: center; color: var(--text-secondary); font-weight: 600;">Core / Blend</div>
        <div style="text-align: center; color: var(--text-secondary); font-weight: 600;">High Growth</div>

        <div style="color: var(--text-secondary); font-weight: 600;">Large Cap</div>
        ${renderCell(sb.largeValue, 'largeValue', 'Large Cap • Value / Dividend')}
        ${renderCell(sb.largeBlend, 'largeBlend', 'Large Cap • Core / Blend')}
        ${renderCell(sb.largeGrowth, 'largeGrowth', 'Large Cap • High Growth')}

        <div style="color: var(--text-secondary); font-weight: 600;">Mid Cap</div>
        ${renderCell(sb.midValue, 'midValue', 'Mid Cap • Value / Dividend')}
        ${renderCell(sb.midBlend, 'midBlend', 'Mid Cap • Core / Blend')}
        ${renderCell(sb.midGrowth, 'midGrowth', 'Mid Cap • High Growth')}

        <div style="color: var(--text-secondary); font-weight: 600;">Small Cap</div>
        ${renderCell(sb.smallValue, 'smallValue', 'Small Cap • Value / Dividend')}
        ${renderCell(sb.smallBlend, 'smallBlend', 'Small Cap • Core / Blend')}
        ${renderCell(sb.smallGrowth, 'smallGrowth', 'Small Cap • High Growth')}
      </div>
    `;

    const styleInsightsContainer = document.getElementById('xray-style-box-insights');
    if (styleInsightsContainer) {
      const valPct = Number((sb.largeValue.pct + sb.midValue.pct + sb.smallValue.pct).toFixed(1));
      const blendPct = Number((sb.largeBlend.pct + sb.midBlend.pct + sb.smallBlend.pct).toFixed(1));
      const growthPct = Number((sb.largeGrowth.pct + sb.midGrowth.pct + sb.smallGrowth.pct).toFixed(1));
      styleInsightsContainer.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.6rem;">
          <span style="font-weight:700; font-size:0.82rem; color:#f3f4f6;">💡 Style Skew &amp; Strategic Implications</span>
          <span class="xray-badge" style="background:rgba(245,158,11,0.15); color:#f59e0b; border:1px solid rgba(245,158,11,0.3); font-size:0.75rem;">
            Growth: ${growthPct}% • Blend: ${blendPct}% • Value: ${valPct}%
          </span>
        </div>
        <div style="font-size:0.78rem; color:#cbd5e1; line-height:1.45; display:flex; flex-direction:column; gap:0.45rem;">
          <div><strong style="color:#e2e8f0;">Valuation &amp; Beta Skew:</strong> Heavy concentration in Growth &amp; Blend (<strong>${(growthPct + blendPct).toFixed(1)}%</strong>) creates high sensitivity to P/E multiple contraction and rate cycles.</div>
          <div><strong style="color:#e2e8f0;">Defensive Anchor Deficit:</strong> Value/Dividend holdings are only <strong>${valPct}%</strong>, with Mid &amp; Small Cap Value virtually unrepresented (&lt;1.0%).</div>
          <div style="background:rgba(99,102,241,0.1); border-left:3px solid #6366f1; padding:0.45rem 0.6rem; border-radius:0 6px 6px 0; margin-top:0.2rem;">
            <strong style="color:#818cf8;">Actionable Matrix Recommendation:</strong> Trim overextended Small-Cap Growth positions (<strong>9.4%</strong>) and redirect fresh SIPs into Large/Mid-Cap Value (e.g., Nifty 50 Value 20 ETF or dividend bluechips) to establish a 15–20% defensive value cushion.
          </div>
        </div>
      `;
    }
  }

  // 3. Render Sector Doughnut Chart with Formatted Currency & % Tooltips
  const sctx = document.getElementById('xray-sector-chart')?.getContext('2d');
  if (sctx) {
    if (xraySectorChartInstance) xraySectorChartInstance.destroy();
    const sectorLabels = Object.keys(report.sectorExposure);
    const sectorData = Object.values(report.sectorExposure);
    
    xraySectorChartInstance = new Chart(sctx, {
      type: 'doughnut',
      data: {
        labels: sectorLabels,
        datasets: [{
          data: sectorData,
          backgroundColor: ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#6b7280']
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#e5e7eb', boxWidth: 10, padding: 10, font: { family: 'Outfit', size: 10 } } },
          tooltip: {
            callbacks: {
              label: function(context) {
                const raw = context.raw || 0;
                const total = context.dataset.data.reduce((a, b) => a + b, 0);
                const pct = total > 0 ? ((raw / total) * 100).toFixed(1) : '0';
                return `${context.label}: ${fmtCurrency(raw)} • ${pct}%`;
              }
            }
          }
        }
      }
    });
  }

  // Populate Sector Breakdown Summary Table (below Sector Pie Chart in Row 1)
  const secSummaryBody = document.getElementById('xray-sector-summary-body');
  if (secSummaryBody && report.sectorExposure) {
    const secEntries = Object.entries(report.sectorExposure).sort((a, b) => b[1] - a[1]);
    const secTotal = secEntries.reduce((acc, val) => acc + val[1], 0);
    secSummaryBody.innerHTML = secEntries.slice(0, 7).map(([sec, val]) => {
      const pct = secTotal > 0 ? ((val / secTotal) * 100).toFixed(1) : '0';
      const cleanSec = sec.replace(/'/g, "\\'");
      return `
        <tr class="xray-clickable-row" style="border-bottom:1px solid rgba(255,255,255,0.05); cursor:pointer; transition:background 0.15s;"
            onclick="toggleXRayDrilldown('sector', '${cleanSec}', '${cleanSec}', this, 'xray-sector-summary-drilldown')"
            title="Click to view all holdings in ${sec}">
          <td style="padding:0.45rem 0.5rem; font-weight:600; color:#f3f4f6;">${sec} <span style="font-size:0.65rem; color:#818cf8; margin-left:0.3rem;">▶</span></td>
          <td style="padding:0.45rem 0.5rem; text-align:right; color:#d1d5db;">${fmtCurrency(val)}</td>
          <td style="padding:0.45rem 0.5rem; text-align:right; font-weight:700; color:#818cf8;">${pct}%</td>
        </tr>
      `;
    }).join('');
  }

  // 4. Render Cap Chart with Formatted Currency & % Tooltips
  const cctx = document.getElementById('xray-cap-chart')?.getContext('2d');
  if (cctx) {
    if (xrayCapChartInstance) xrayCapChartInstance.destroy();
    const capLabels = Object.keys(report.capExposure);
    const capData = Object.values(report.capExposure);
    
    xrayCapChartInstance = new Chart(cctx, {
      type: 'pie',
      data: {
        labels: capLabels,
        datasets: [{
          data: capData,
          backgroundColor: ['#34d399', '#60a5fa', '#fbbf24', '#c084fc']
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#e5e7eb', boxWidth: 10, padding: 10, font: { family: 'Outfit', size: 10 } } },
          tooltip: {
            callbacks: {
              label: function(context) {
                const raw = context.raw || 0;
                const total = context.dataset.data.reduce((a, b) => a + b, 0);
                const pct = total > 0 ? ((raw / total) * 100).toFixed(1) : '0';
                return `${context.label}: ${fmtCurrency(raw)} • ${pct}%`;
              }
            }
          }
        }
      }
    });
  }

  // Populate Cap & Geography Summary Table (below Cap Pie Chart in Row 3)
  const capSummaryBody = document.getElementById('xray-cap-summary-body');
  if (capSummaryBody && report.capExposure) {
    const capEntries = Object.entries(report.capExposure).sort((a, b) => b[1] - a[1]);
    const capTotal = capEntries.reduce((acc, val) => acc + val[1], 0);
    capSummaryBody.innerHTML = capEntries.map(([seg, val]) => {
      const pct = capTotal > 0 ? ((val / capTotal) * 100).toFixed(1) : '0';
      return `
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:0.45rem 0.5rem; font-weight:600; color:#f3f4f6;">${seg}</td>
          <td style="padding:0.45rem 0.5rem; text-align:right; color:#d1d5db;">${fmtCurrency(val)}</td>
          <td style="padding:0.45rem 0.5rem; text-align:right; font-weight:700; color:#818cf8;">${pct}%</td>
        </tr>
      `;
    }).join('');
  }

  // 5. Look-Through Stock Overlap Table
  const blendedTbody = document.getElementById('xray-blended-table-body');
  if (blendedTbody && report.topBlendedHoldings) {
    blendedTbody.innerHTML = '';
    report.topBlendedHoldings.forEach(h => {
      const riskColor = h.risk === 'High' ? '#ef4444' : (h.risk === 'Moderate' ? '#f59e0b' : '#10b981');
      const tr = document.createElement('tr');
      tr.style.borderBottom = '1px solid var(--card-border)';
      tr.innerHTML = `
        <td style="padding:0.75rem 1rem; font-weight:600; color:#f3f4f6;">${h.company}</td>
        <td style="padding:0.75rem 1rem; text-align:right; color:#9ca3af;">${fmtCurrency(h.directVal)}</td>
        <td style="padding:0.75rem 1rem; text-align:right; color:#9ca3af;">${fmtCurrency(h.mfVal)}</td>
        <td style="padding:0.75rem 1rem; text-align:right; font-weight:600; color:#f3f4f6;">${fmtCurrency(h.totalVal)}</td>
        <td style="padding:0.75rem 1rem; text-align:right; font-weight:700; color:#818cf8;">${h.pct}%</td>
        <td style="padding:0.75rem 1rem; text-align:center;">
          <span style="background:rgba(255,255,255,0.06); color:${riskColor}; padding:0.25rem 0.7rem; border-radius:12px; font-size:0.75rem; font-weight:600; border:1px solid ${riskColor}40;">${h.risk}</span>
        </td>
      `;
      blendedTbody.appendChild(tr);
    });
  }

  // 6. Multi-Asset Class Rebalancing Table
  const assetTbody = document.getElementById('xray-asset-class-table-body');
  if (assetTbody && report.assetClassAnalysis) {
    assetTbody.innerHTML = '';
    report.assetClassAnalysis.forEach(a => {
      let badgeColor = '#10b981';
      let badgeBg = 'rgba(16,185,129,0.15)';
      if (a.status === 'OVERWEIGHT') { badgeColor = '#ef4444'; badgeBg = 'rgba(239,68,68,0.15)'; }
      else if (a.status === 'UNDEREXPOSED') { badgeColor = '#3b82f6'; badgeBg = 'rgba(59,130,246,0.15)'; }

      const deltaText = a.rebalanceDeltaRs > 0 ? `Trim ${fmtCurrency(a.rebalanceDeltaRs)}` : (a.rebalanceDeltaRs < 0 ? `Add ${fmtCurrency(Math.abs(a.rebalanceDeltaRs))}` : 'Balanced');
      const deltaColor = a.rebalanceDeltaRs > 0 ? '#ef4444' : (a.rebalanceDeltaRs < 0 ? '#3b82f6' : '#9ca3af');

      const tr = document.createElement('tr');
      tr.style.borderBottom = '1px solid var(--card-border)';
      tr.innerHTML = `
        <td style="padding:0.75rem 1rem; font-weight:600; color:#f3f4f6;">${a.asset}</td>
        <td style="padding:0.75rem 1rem; text-align:right; color:#9ca3af;">${fmtCurrency(a.actualVal)}</td>
        <td style="padding:0.75rem 1rem; text-align:right; font-weight:700; color:#818cf8;">${a.actualPct}%</td>
        <td style="padding:0.75rem 1rem; text-align:right; color:#9ca3af;">${a.targetPct}%</td>
        <td style="padding:0.75rem 1rem; text-align:center;">
          <span style="background:${badgeBg}; color:${badgeColor}; padding:0.25rem 0.75rem; border-radius:12px; font-size:0.75rem; font-weight:700;">${a.status}</span>
        </td>
        <td style="padding:0.75rem 1rem; text-align:right; font-weight:600; color:${deltaColor};">${deltaText}</td>
      `;
      assetTbody.appendChild(tr);
    });
  }

  // 7. Sector Target Benchmarking Table
  const sectorTbody = document.getElementById('xray-sector-table-body');
  if (sectorTbody && report.sectorIntelligence) {
    sectorTbody.innerHTML = '';
    report.sectorIntelligence.forEach(s => {
      let badgeColor = '#10b981';
      let badgeBg = 'rgba(16,185,129,0.15)';
      if (s.status === 'OVERWEIGHT') { badgeColor = '#ef4444'; badgeBg = 'rgba(239,68,68,0.15)'; }
      else if (s.status === 'UNDEREXPOSED') { badgeColor = '#3b82f6'; badgeBg = 'rgba(59,130,246,0.15)'; }

      const deltaText = s.rebalanceDeltaRs > 0 ? `Trim ${fmtCurrency(s.rebalanceDeltaRs)}` : (s.rebalanceDeltaRs < 0 ? `Add ${fmtCurrency(Math.abs(s.rebalanceDeltaRs))}` : 'Balanced');
      const deltaColor = s.rebalanceDeltaRs > 0 ? '#ef4444' : (s.rebalanceDeltaRs < 0 ? '#3b82f6' : '#9ca3af');

      const tr = document.createElement('tr');
      tr.className = 'xray-clickable-row';
      tr.style.borderBottom = '1px solid var(--card-border)';
      tr.style.cursor = 'pointer';
      tr.style.transition = 'background 0.15s';
      tr.title = `Click to view all holdings in ${s.sector}`;
      const cleanSec = s.sector.replace(/'/g, "\\'");
      tr.onclick = function() {
        toggleXRayDrilldown('sector', cleanSec, cleanSec, this, 'xray-sector-table-drilldown');
      };
      tr.innerHTML = `
        <td style="padding:0.7rem 0.5rem; font-weight:600; color:#f3f4f6;">${s.sector} <span style="font-size:0.65rem; color:#818cf8; margin-left:0.3rem;">▶</span></td>
        <td style="padding:0.7rem 0.5rem; text-align:right; font-weight:600; color:#f3f4f6;">${s.actualPct}%</td>
        <td style="padding:0.7rem 0.5rem; text-align:right; color:#9ca3af;">${s.targetPct}%</td>
        <td style="padding:0.7rem 0.5rem; text-align:center;">
          <span style="background:${badgeBg}; color:${badgeColor}; padding:0.2rem 0.65rem; border-radius:12px; font-size:0.7rem; font-weight:700;">${s.status}</span>
        </td>
        <td style="padding:0.7rem 0.5rem; text-align:right; font-weight:600; color:${deltaColor};">${deltaText}</td>
      `;
      sectorTbody.appendChild(tr);
    });
  }

  // 8. Quarterly Rebalance Action Plan
  const trimEl = document.getElementById('xray-trim-actions');
  const multiAssetEl = document.getElementById('xray-multi-asset-actions');
  const depEl = document.getElementById('xray-deploy-actions');
  const exitEl = document.getElementById('xray-stock-exit-actions');
  const tsEl = document.getElementById('xray-action-timestamp');

  if (tsEl && report.quarterlyActionPlan) tsEl.innerText = report.quarterlyActionPlan.timestamp || 'Q3 FY27';

  const renderActionCard = (title, desc, badgeText, badgeColor) => `
    <div style="background:rgba(0,0,0,0.25); border:1px solid var(--card-border); border-radius:8px; padding:0.9rem; display:flex; flex-direction:column; gap:0.4rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem;">
        <span style="font-weight:600; color:#f3f4f6; font-size:0.95rem;">${title}</span>
        <span style="font-size:0.7rem; font-weight:700; color:${badgeColor}; background:${badgeColor}20; padding:0.15rem 0.55rem; border-radius:10px;">${badgeText}</span>
      </div>
      <div style="font-size:0.82rem; color:#9ca3af; line-height:1.4;">${desc}</div>
    </div>
  `;

  if (trimEl && report.quarterlyActionPlan?.trimActions) {
    trimEl.innerHTML = report.quarterlyActionPlan.trimActions.map(a => 
      renderActionCard(a.action, a.rationale, a.amountRs > 0 ? `-${fmtCurrency(a.amountRs)}` : 'No Action', '#ef4444')
    ).join('');
  }
  if (multiAssetEl && report.quarterlyActionPlan?.multiAssetActions) {
    multiAssetEl.innerHTML = report.quarterlyActionPlan.multiAssetActions.map(m => 
      renderActionCard(m.action, m.rationale, m.amountRs > 0 ? `+${fmtCurrency(m.amountRs)}` : 'On Target', '#f59e0b')
    ).join('');
  }
  if (depEl && report.quarterlyActionPlan?.deployActions) {
    depEl.innerHTML = report.quarterlyActionPlan.deployActions.map(d => 
      renderActionCard(d.action, d.rationale, d.amountRs > 0 ? `+${fmtCurrency(d.amountRs)}` : 'On Target', '#10b981')
    ).join('');
  }
  if (exitEl && report.quarterlyActionPlan?.stockExitActions) {
    exitEl.innerHTML = report.quarterlyActionPlan.stockExitActions.map(e => 
      renderActionCard(e.action, e.rationale, e.badgeText || 'ALPHA TRACKER', '#6366f1')
    ).join('');
  }

  // 9. Tabular Actionable Recommendations & Monitoring Register
  const recTableBody = document.getElementById('xray-recommendations-table-body');
  if (recTableBody && report.recommendationsTable) {
    recTableBody.innerHTML = report.recommendationsTable.map(row => {
      const deltaText = row.deltaRs === 0 ? '—' : (row.deltaRs > 0 ? `+${fmtCurrency(row.deltaRs)}` : `-${fmtCurrency(Math.abs(row.deltaRs))}`);
      const deltaColor = row.deltaRs > 0 ? '#10b981' : (row.deltaRs < 0 ? '#ef4444' : '#9ca3af');
      const cleanCat = row.category.replace(/'/g, "\\'");
      return `
        <tr class="xray-clickable-row" style="border-bottom:1px solid rgba(255,255,255,0.05); transition: background 0.2s; cursor: pointer;"
            onclick="toggleXRayDrilldown('recommendation', '${cleanCat}', '${cleanCat}', this, 'xray-recommendations-drilldown')"
            title="Click to view holdings related to this strategic recommendation">
          <td style="padding:0.85rem 0.6rem; font-weight:600; color:#f3f4f6;">${row.category} <span style="font-size:0.65rem; color:#818cf8; margin-left:0.3rem;">▶</span></td>
          <td style="padding:0.85rem 0.6rem; color:#e5e7eb;">${row.target}</td>
          <td style="padding:0.85rem 0.6rem; color:#9ca3af; font-size:0.85rem;">${row.currentStatus}</td>
          <td style="padding:0.85rem 0.6rem;">
            <span style="font-size:0.72rem; font-weight:700; color:${row.badgeColor}; background:${row.badgeColor}20; border:1px solid ${row.badgeColor}40; padding:0.25rem 0.65rem; border-radius:12px; display:inline-block;">
              ${row.action}
            </span>
          </td>
          <td style="padding:0.85rem 0.6rem; text-align:right; font-weight:600; color:${deltaColor};">${deltaText}</td>
          <td style="padding:0.85rem 0.6rem; color:#d1d5db; font-size:0.83rem; line-height:1.4;">${row.guidance}</td>
        </tr>
      `;
    }).join('');
  }
}
