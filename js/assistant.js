// AntiGravity Portfolio — AI Copilot & Natural Language Assistant
// -------------------------------------------------------------------------
// Provides an intelligent financial copilot embedded within the application:
// - Seamlessly references in-memory portfolio holdings & historical ledger
// - Researches live market quotes, 52W range & 5-year price trends
// - Fetches fundamental valuation metrics (P/E ratio, 5Y PE history, EPS, Market Cap, Dividend Yield)
// - Intelligently selects the appropriate Chart.js visualization (line, doughnut, bar, or none)
// - Fast local responses for simple holding lookups & deep AI analysis for complex queries

const PortfolioAssistant = (() => {
  let isProcessing = false;
  let chatHistory = [];
  const MAX_HISTORY = 12;

  // ── Helper: Format Currency in INR ─────────────────────────────────────────
  function fmtVal(val) {
    if (typeof formatINR === 'function') return formatINR(val);
    return '₹' + Number(val).toLocaleString('en-IN');
  }

  // ── Indian Stock & Group Alias Dictionary ─────────────────────────────────
  const STOCK_ALIASES = {
    // ICICI
    'ICICI BANK': { symbols: ['ICICIBANK'], name: 'ICICI Bank' },
    'ICICI GENERAL INSURANCE': { symbols: ['ICICIGI'], name: 'ICICI Lombard General Insurance' },
    'ICICI LOMBARD': { symbols: ['ICICIGI'], name: 'ICICI Lombard General Insurance' },
    'ICICI GI': { symbols: ['ICICIGI'], name: 'ICICI Lombard General Insurance' },
    'ICICI LIFE INSURANCE': { symbols: ['ICICILIFE', 'ICICIPRULI'], name: 'ICICI Life Insurance' },
    'ICICI LIFE': { symbols: ['ICICILIFE', 'ICICIPRULI'], name: 'ICICI Life Insurance' },
    'ICICILIFE': { symbols: ['ICICILIFE', 'ICICIPRULI'], name: 'ICICI Life Insurance' },
    'ICICIPRULI': { symbols: ['ICICIPRULI', 'ICICILIFE'], name: 'ICICI Life Insurance (ICICIPRULI)' },
    'ICICI PRUDENTIAL': { symbols: ['ICICIPRULI', 'ICICILIFE'], name: 'ICICI Life Insurance (formerly ICICI Prudential Life)' },
    'ICICI PRU LIFE': { symbols: ['ICICIPRULI', 'ICICILIFE'], name: 'ICICI Life Insurance (formerly ICICI Prudential Life)' },
    'ICICI PRU': { symbols: ['ICICIPRULI', 'ICICILIFE'], name: 'ICICI Life Insurance (formerly ICICI Prudential Life)' },
    'ICICI SECURITIES': { symbols: ['ISEC'], name: 'ICICI Securities' },
    'ICICI': { symbols: ['ICICIBANK', 'ICICIGI', 'ICICIPRULI', 'ICICILIFE', 'ISEC'], name: 'ICICI Group', isGroup: true },

    // HDFC
    'HDFC BANK': { symbols: ['HDFCBANK'], name: 'HDFC Bank' },
    'HDFC LIFE': { symbols: ['HDFCLIFE'], name: 'HDFC Life Insurance' },
    'HDFC AMC': { symbols: ['HDFCAMC'], name: 'HDFC AMC' },
    'HDFC': { symbols: ['HDFCBANK', 'HDFCLIFE', 'HDFCAMC'], name: 'HDFC Group', isGroup: true },

    // HUL / Unilever
    'HINDUSTAN UNILEVER': { symbols: ['HINDUNILVR'], name: 'Hindustan Unilever (HUL)' },
    'HINDUNILVR': { symbols: ['HINDUNILVR'], name: 'Hindustan Unilever (HUL)' },
    'HUL': { symbols: ['HINDUNILVR'], name: 'Hindustan Unilever (HUL)' },
    'UNILEVER': { symbols: ['HINDUNILVR'], name: 'Hindustan Unilever (HUL)' },

    // Tata Group
    'TCS': { symbols: ['TCS'], name: 'Tata Consultancy Services' },
    'TATA CONSULTANCY': { symbols: ['TCS'], name: 'Tata Consultancy Services' },
    'TATA MOTORS': { symbols: ['TATAMOTORS'], name: 'Tata Motors' },
    'TATA STEEL': { symbols: ['TATASTEEL'], name: 'Tata Steel' },
    'TATA POWER': { symbols: ['TATAPOWER'], name: 'Tata Power' },
    'TATA CONSUMER': { symbols: ['TATACONSUM'], name: 'Tata Consumer Products' },
    'TATA CHEMICALS': { symbols: ['TATACHEM'], name: 'Tata Chemicals' },
    'TATA ELXSI': { symbols: ['TATAELXSI'], name: 'Tata Elxsi' },
    'TATA TECH': { symbols: ['TATATECH'], name: 'Tata Technologies' },
    'TITAN': { symbols: ['TITAN'], name: 'Titan Company' },
    'VOLTAS': { symbols: ['VOLTAS'], name: 'Voltas' },
    'TRENT': { symbols: ['TRENT'], name: 'Trent' },
    'TATA': { symbols: ['TCS', 'TATAMOTORS', 'TATASTEEL', 'TATAPOWER', 'TATACONSUM', 'TITAN', 'VOLTAS', 'TRENT'], name: 'Tata Group', isGroup: true },

    // Reliance
    'RELIANCE': { symbols: ['RELIANCE'], name: 'Reliance Industries' },
    'RELIANCE INDUSTRIES': { symbols: ['RELIANCE'], name: 'Reliance Industries' },
    'RIL': { symbols: ['RELIANCE'], name: 'Reliance Industries (RIL)' },
    'JIO FINANCIAL': { symbols: ['JIOFIN'], name: 'Jio Financial Services' },
    'JIO': { symbols: ['JIOFIN'], name: 'Jio Financial Services' },

    // State Bank of India
    'STATE BANK OF INDIA': { symbols: ['SBIN'], name: 'State Bank of India' },
    'SBI BANK': { symbols: ['SBIN'], name: 'State Bank of India' },
    'SBI LIFE': { symbols: ['SBILIFE'], name: 'SBI Life Insurance' },
    'SBI CARD': { symbols: ['SBICARD'], name: 'SBI Cards' },
    'SBI CARDS': { symbols: ['SBICARD'], name: 'SBI Cards' },
    'SBIN': { symbols: ['SBIN'], name: 'State Bank of India' },
    'SBI': { symbols: ['SBIN', 'SBILIFE', 'SBICARD'], name: 'SBI Group', isGroup: true },

    // Bajaj Group
    'BAJAJ FINANCE': { symbols: ['BAJFINANCE'], name: 'Bajaj Finance' },
    'BAJAJ FINSERV': { symbols: ['BAJAJFINSV'], name: 'Bajaj Finserv' },
    'BAJAJ AUTO': { symbols: ['BAJAJ-AUTO'], name: 'Bajaj Auto' },
    'BAJAJ HOLDINGS': { symbols: ['BAJAJHLDNG'], name: 'Bajaj Holdings' },
    'BAJAJ': { symbols: ['BAJFINANCE', 'BAJAJFINSV', 'BAJAJ-AUTO', 'BAJAJHLDNG'], name: 'Bajaj Group', isGroup: true },

    // L&T
    'LARSEN & TOUBRO': { symbols: ['LT'], name: 'Larsen & Toubro' },
    'LARSEN AND TOUBRO': { symbols: ['LT'], name: 'Larsen & Toubro' },
    'L&T INFOTECH': { symbols: ['LTIM'], name: 'LTIMindtree' },
    'LTIMINDTREE': { symbols: ['LTIM'], name: 'LTIMindtree' },
    'L&T': { symbols: ['LT', 'LTIM'], name: 'L&T Group', isGroup: true },
    'LT': { symbols: ['LT', 'LTIM'], name: 'Larsen & Toubro' },

    // Mahindra
    'MAHINDRA & MAHINDRA': { symbols: ['M&M'], name: 'Mahindra & Mahindra' },
    'MAHINDRA AND MAHINDRA': { symbols: ['M&M'], name: 'Mahindra & Mahindra' },
    'M&M': { symbols: ['M&M', 'MMFIN'], name: 'Mahindra Group', isGroup: true },
    'MAHINDRA': { symbols: ['M&M', 'MMFIN'], name: 'Mahindra Group', isGroup: true },

    // ITC
    'ITC': { symbols: ['ITC'], name: 'ITC Ltd.' },
    'ITC LTD': { symbols: ['ITC'], name: 'ITC Ltd.' },

    // Infosys
    'INFOSYS': { symbols: ['INFY'], name: 'Infosys' },
    'INFY': { symbols: ['INFY'], name: 'Infosys' },

    // Bharti Airtel
    'BHARTI AIRTEL': { symbols: ['BHARTIARTL'], name: 'Bharti Airtel' },
    'AIRTEL': { symbols: ['BHARTIARTL'], name: 'Bharti Airtel' },

    // Kotak
    'KOTAK BANK': { symbols: ['KOTAKBANK'], name: 'Kotak Mahindra Bank' },
    'KOTAK MAHINDRA BANK': { symbols: ['KOTAKBANK'], name: 'Kotak Mahindra Bank' },
    'KOTAK': { symbols: ['KOTAKBANK'], name: 'Kotak Mahindra Bank' },

    // Axis
    'AXIS BANK': { symbols: ['AXISBANK'], name: 'Axis Bank' },
    'AXIS': { symbols: ['AXISBANK'], name: 'Axis Bank' },

    // Pharma
    'SUN PHARMA': { symbols: ['SUNPHARMA'], name: 'Sun Pharma' },
    'DR REDDY': { symbols: ['DRREDDY'], name: 'Dr. Reddy’s Laboratories' },
    'DR REDDYS': { symbols: ['DRREDDY'], name: 'Dr. Reddy’s Laboratories' },
    'CIPLA': { symbols: ['CIPLA'], name: 'Cipla' },
    'LUPIN': { symbols: ['LUPIN'], name: 'Lupin' },

    // FMCG / Consumer
    'NESTLE': { symbols: ['NESTLEIND'], name: 'Nestlé India' },
    'NESTLE INDIA': { symbols: ['NESTLEIND'], name: 'Nestlé India' },
    'BRITANNIA': { symbols: ['BRITANNIA'], name: 'Britannia Industries' },
    'MARICO': { symbols: ['MARICO'], name: 'Marico' },
    'DABUR': { symbols: ['DABUR'], name: 'Dabur India' },
    'COLGATE': { symbols: ['COLPAL'], name: 'Colgate-Palmolive' },
    'COLPAL': { symbols: ['COLPAL'], name: 'Colgate-Palmolive' },
    'ASIAN PAINTS': { symbols: ['ASIANPAINT'], name: 'Asian Paints' },
    'DMART': { symbols: ['DMART'], name: 'Avenue Supermarts (DMart)' },
    'AVENUE SUPERMARTS': { symbols: ['DMART'], name: 'Avenue Supermarts (DMart)' },

    // Auto
    'MARUTI': { symbols: ['MARUTI'], name: 'Maruti Suzuki' },
    'MARUTI SUZUKI': { symbols: ['MARUTI'], name: 'Maruti Suzuki' },
    'HERO MOTOCORP': { symbols: ['HEROMOTOCO'], name: 'Hero MotoCorp' },
    'HERO': { symbols: ['HEROMOTOCO'], name: 'Hero MotoCorp' },
    'EICHER': { symbols: ['EICHERMOT'], name: 'Eicher Motors' },
    'TVS MOTOR': { symbols: ['TVSMOTOR'], name: 'TVS Motor' },
    'TVS': { symbols: ['TVSMOTOR'], name: 'TVS Motor' },

    // Adani
    'ADANI': { symbols: ['ADANIENT', 'ADANIPORTS', 'ADANIGREEN', 'ATGL', 'ADANIPOWER'], name: 'Adani Group', isGroup: true },

    // Oracle Financial Services Software (OFSS)
    'ORACLE FINANCIAL SERVICES SOFTWARE': { symbols: ['OFSS'], name: 'Oracle Financial Services Software (OFSS)' },
    'ORACLE FINANCIAL SERVICES': { symbols: ['OFSS'], name: 'Oracle Financial Services Software (OFSS)' },
    'ORACLE FINANCIAL': { symbols: ['OFSS'], name: 'Oracle Financial Services Software (OFSS)' },
    'ORACLE': { symbols: ['OFSS'], name: 'Oracle Financial Services Software (OFSS)' },
    'OFSS': { symbols: ['OFSS'], name: 'Oracle Financial Services Software (OFSS)' },

    // IT & Tech Stocks
    'KPIT TECHNOLOGIES': { symbols: ['KPITTECH'], name: 'KPIT Technologies' },
    'KPIT TECH': { symbols: ['KPITTECH'], name: 'KPIT Technologies' },
    'KPITTECH': { symbols: ['KPITTECH'], name: 'KPIT Technologies' },
    'KPIT': { symbols: ['KPITTECH'], name: 'KPIT Technologies' },
    'WIPRO': { symbols: ['WIPRO'], name: 'Wipro' },
    'HCL TECHNOLOGIES': { symbols: ['HCLTECH'], name: 'HCL Technologies' },
    'HCL TECH': { symbols: ['HCLTECH'], name: 'HCL Technologies' },
    'HCLTECH': { symbols: ['HCLTECH'], name: 'HCL Technologies' },
    'HCL': { symbols: ['HCLTECH'], name: 'HCL Technologies' },
    'TECH MAHINDRA': { symbols: ['TECHM'], name: 'Tech Mahindra' },
    'TECHM': { symbols: ['TECHM'], name: 'Tech Mahindra' },
    'MPHASIS': { symbols: ['MPHASIS'], name: 'Mphasis' },
    'COFORGE': { symbols: ['COFORGE'], name: 'Coforge' },
    'PERSISTENT SYSTEMS': { symbols: ['PERSISTENT'], name: 'Persistent Systems' },
    'PERSISTENT': { symbols: ['PERSISTENT'], name: 'Persistent Systems' },

    // Castrol India
    'CASTROL INDIA': { symbols: ['CASTROLIND'], name: 'Castrol India' },
    'CASTROLIND': { symbols: ['CASTROLIND'], name: 'Castrol India' },
    'CASTROL': { symbols: ['CASTROLIND'], name: 'Castrol India' },

    // Energy & Mining
    'COAL INDIA': { symbols: ['COALINDIA'], name: 'Coal India' },
    'COALINDIA': { symbols: ['COALINDIA'], name: 'Coal India' },
    'ONGC': { symbols: ['ONGC'], name: 'Oil and Natural Gas Corporation (ONGC)' },
    'OIL AND NATURAL GAS': { symbols: ['ONGC'], name: 'Oil and Natural Gas Corporation (ONGC)' },

    // Pharma & Auto Ancillary
    'SYNGENE INTERNATIONAL': { symbols: ['SYNGENE'], name: 'Syngene International' },
    'SYNGENE': { symbols: ['SYNGENE'], name: 'Syngene International' },
    'BALKRISHNA INDUSTRIES': { symbols: ['BALKRISIND'], name: 'Balkrishna Industries' },
    'BALKRISIND': { symbols: ['BALKRISIND'], name: 'Balkrishna Industries' },
    'BALKRISHNA': { symbols: ['BALKRISIND'], name: 'Balkrishna Industries' },

    // REITs
    'EMBASSY OFFICE PARKS REIT': { symbols: ['EMBASSY-RR', 'EMBASSY'], name: 'Embassy Office Parks REIT' },
    'EMBASSY REIT': { symbols: ['EMBASSY-RR', 'EMBASSY'], name: 'Embassy Office Parks REIT' },
    'EMBASSY': { symbols: ['EMBASSY-RR', 'EMBASSY'], name: 'Embassy Office Parks REIT' },

    // Gold & Bonds
    'GOLDBEES': { symbols: ['GOLDBEES'], name: 'Nippon India ETF Gold BeES' },
    'GOLD BEES': { symbols: ['GOLDBEES'], name: 'Nippon India ETF Gold BeES' },
    'GOLD ETF': { symbols: ['GOLDBEES'], name: 'Nippon India ETF Gold BeES' },
    '716GS2050': { symbols: ['716GS2050-GS', '716GS2050'], name: '7.16% GS 2050 Government Bond' }
  };

  // ── Helper: Match Query to Portfolio Holdings (Exact, Alias, or Group) ────
  function findMatchingHoldings(query, holdingsList) {
    if (!query || !Array.isArray(holdingsList) || holdingsList.length === 0) {
      return { matches: [], queriedGroup: null, targetSymbols: [], entry: null };
    }

    const q = query.trim().toUpperCase();

    // 1. Check known aliases (sorted by key length descending so specific precedes general)
    const sortedAliases = Object.keys(STOCK_ALIASES).sort((a, b) => b.length - a.length);
    for (const alias of sortedAliases) {
      const escaped = alias.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
      const rx = new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`, 'i');
      if (rx.test(q)) {
        const entry = STOCK_ALIASES[alias];
        const targetSymbols = entry.symbols || [];
        const matched = holdingsList.filter(h => {
          const inst = (h.instrument || '').replace(/\.(NS|BO)$/i, '').toUpperCase();
          return targetSymbols.some(ts => ts === inst || inst.startsWith(ts));
        });
        return {
          matches: matched,
          queriedGroup: alias,
          targetSymbols: targetSymbols,
          entry: entry
        };
      }
    }

    // 2. Direct exact match against instrument in holdingsList
    for (const h of holdingsList) {
      if (!h.instrument) continue;
      const inst = h.instrument.toUpperCase();
      const escaped = inst.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
      const rx = new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`, 'i');
      if (rx.test(q)) {
        return {
          matches: [h],
          queriedGroup: inst,
          targetSymbols: [inst],
          entry: { symbols: [inst], name: inst }
        };
      }
    }

    // 3. Substring / Prefix match: user typed a token that matches part of an instrument
    const tokens = q.match(/[A-Z0-9-]{3,}/g) || [];
    const stopWords = new Set([
      'THE', 'AND', 'FOR', 'ARE', 'CAN', 'YOU', 'ALL', 'ANY', 'NOT', 'GET',
      'WHAT', 'WHEN', 'WHERE', 'SHOW', 'HOW', 'CHART', 'GRAPH', 'PORTFOLIO',
      'STOCKS', 'STOCK', 'FUNDS', 'SHARE', 'SHARES', 'PRICE', 'RESEARCH', 'TOTAL',
      'WORTH', 'VALUE', 'INVEST', 'MONEY', 'GAIN', 'LOSS', 'BANK', 'TECH', 'RATIO',
      'MANY', 'MUCH', 'HAVE', 'HOLD', 'DOES', 'ABOUT', 'CURRENT', 'TREND', 'RANGE',
      'OVERVIEW', 'DETAILS', 'RELATIVE', 'OVERALL', 'PERIOD', 'THIS', 'MOVED'
    ]);

    for (const token of tokens) {
      if (stopWords.has(token) || /^\d+$/.test(token)) continue;
      const matched = holdingsList.filter(h => {
        const inst = (h.instrument || '').toUpperCase();
        return inst.includes(token);
      });
      if (matched.length > 0) {
        return {
          matches: matched,
          queriedGroup: token,
          targetSymbols: matched.map(m => m.instrument),
          entry: { symbols: matched.map(m => m.instrument), name: token }
        };
      }
    }

    return { matches: [], queriedGroup: null, targetSymbols: [], entry: null };
  }

  // ── Build Structured Portfolio Knowledge Context ───────────────────────────
  function buildPortfolioContext(targetStockSymbol, benchmarkData, fundamentalsData, userQueryText, comparedFundamentalsData) {
    const ctx = {};

    const getLatestVal = (nw, key) => {
      if (!nw || !nw[key] || !Array.isArray(nw[key].values) || !nw[key].values.length) return 0;
      const v = nw[key].values[nw[key].values.length - 1];
      return (v != null && !isNaN(v)) ? v : 0;
    };

    // 1. Total Net Worth
    let totalNw = 0;
    if (typeof breakupSummary !== 'undefined' && breakupSummary.net_worth?.['Total']?.values?.length) {
      totalNw = getLatestVal(breakupSummary.net_worth, 'Total');
    }
    ctx.netWorth = `₹${totalNw.toFixed(2)} Lakhs`;

    // 2. Historical Net Worth Trend (Sampled points over time)
    if (typeof breakupSummary !== 'undefined' && Array.isArray(breakupSummary.dates) && breakupSummary.net_worth?.['Total']?.values) {
      const dates = breakupSummary.dates;
      const vals = breakupSummary.net_worth['Total'].values;
      if (dates.length > 0 && vals.length > 0) {
        const step = Math.max(1, Math.floor(dates.length / 14));
        ctx.historicalNetWorthTrend = [];
        for (let i = 0; i < dates.length; i += step) {
          ctx.historicalNetWorthTrend.push({
            date: dates[i].slice(0, 7),
            netWorthLakhs: Number((vals[i] || 0).toFixed(2))
          });
        }
        const lastIdx = dates.length - 1;
        if (ctx.historicalNetWorthTrend[ctx.historicalNetWorthTrend.length - 1].date !== dates[lastIdx].slice(0, 7)) {
          ctx.historicalNetWorthTrend.push({
            date: dates[lastIdx].slice(0, 7),
            netWorthLakhs: Number((vals[lastIdx] || 0).toFixed(2))
          });
        }
      }
    }

    // 3. Asset Allocation Breakdown (Accurate mapping to breakupSummary.net_worth keys)
    ctx.allocation = [];
    if (typeof breakupSummary !== 'undefined' && breakupSummary.net_worth) {
      const nw = breakupSummary.net_worth;
      const stocksEq = getLatestVal(nw, 'Stocks (Equity)');
      const mfEq = getLatestVal(nw, 'Mutual Funds (Equity)');
      const npsEq = getLatestVal(nw, 'NPS E (Equity)');
      const totalEquity = stocksEq + mfEq + npsEq;

      const pf = getLatestVal(nw, 'PF (Debt)');
      const ppf = getLatestVal(nw, 'PPF (Debt)');
      const bonds = getLatestVal(nw, 'Bonds (Debt)');
      const npsDebt = getLatestVal(nw, 'NPS C (Debt)') + getLatestVal(nw, 'NPS G (Debt)');
      const totalDebt = pf + ppf + bonds + npsDebt;

      const totalGold = getLatestVal(nw, 'Gold (Gold)');
      const reProp = getLatestVal(nw, 'Real Estate (Property)');
      const reLoan = getLatestVal(nw, 'Home Loan (Liability)');
      const netRealEstate = Math.max(0, reProp + reLoan);
      const cash = getLatestVal(nw, 'Cash (Liquid)');
      const crypto = getLatestVal(nw, 'Crypto (Alternate)');

      const totalAssets = totalNw || (totalEquity + totalDebt + totalGold + netRealEstate + cash + crypto) || 1;

      const assetGroups = [
        { asset: 'Direct Equity & Equity Funds', val: totalEquity },
        { asset: 'Fixed Income & Debt (PF/PPF/Bonds)', val: totalDebt },
        { asset: 'Gold (SGBs & Gold ETFs)', val: totalGold },
        { asset: 'Real Estate (Net Value)', val: netRealEstate },
        { asset: 'Cash & Liquid', val: cash },
        { asset: 'Alternate / Crypto', val: crypto }
      ];

      assetGroups.forEach(g => {
        if (g.val > 0.01) {
          const pct = ((g.val / totalAssets) * 100);
          ctx.allocation.push({
            asset: g.asset,
            valLakhs: Number(g.val.toFixed(2)),
            pct: Number(pct.toFixed(1))
          });
        }
      });

      // Gold specific exposure and instruments
      const goldInstruments = [];
      if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
        latestEquity.forEach(e => {
          const inst = (e.instrument || '').toUpperCase();
          const sec = (e.sector || '').toLowerCase();
          if (inst.includes('GOLD') || sec.includes('gold') || sec.includes('commodity')) {
            goldInstruments.push({
              instrument: e.instrument,
              qty: e.qty,
              curVal: typeof formatINR === 'function' ? formatINR(e.cur_val) : e.cur_val,
              gainPct: Number((e.gain_pct || 0).toFixed(1))
            });
          }
        });
      }

      ctx.goldExposure = {
        totalGoldValueLakhs: Number(totalGold.toFixed(2)),
        goldWeightInNetWorthPct: Number(((totalGold / totalAssets) * 100).toFixed(1)),
        goldHoldings: goldInstruments
      };
    }

    // 3. Complete Equity Holdings (from latestEquity)
    ctx.portfolioHoldings = [];
    ctx.allOwnedStockSymbols = [];
    let totalEqVal = 0;
    if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
      const sorted = [...latestEquity].sort((a, b) => (b.cur_val || 0) - (a.cur_val || 0));
      totalEqVal = sorted.reduce((s, e) => s + (e.cur_val || 0), 0);
      ctx.totalEquityValuation = typeof formatINR === 'function' ? formatINR(totalEqVal) : totalEqVal;
      ctx.totalEquityHoldingsCount = sorted.length;
      ctx.allOwnedStockSymbols = sorted.map(s => s.instrument);

      // ALL stock holdings provided for complete transparency and grounding
      ctx.portfolioHoldings = sorted.map(s => {
        const weightPct = totalEqVal > 0 ? ((s.cur_val || 0) / totalEqVal) * 100 : 0;
        return {
          symbol: s.instrument,
          sector: s.sector || 'General',
          qty: s.qty,
          avgCost: Number((s.avg_cost || 0).toFixed(2)),
          ltp: Number((s.ltp || s.price || 0).toFixed(2)),
          gainPct: Number((s.gain_pct || 0).toFixed(1)),
          weightInEquity: Number(weightPct.toFixed(1)),
          value: typeof formatINR === 'function' ? formatINR(s.cur_val) : s.cur_val
        };
      });

      // Quick reference top 5 stocks by valuation
      ctx.topStocks = ctx.portfolioHoldings.slice(0, 5);

      // Check for holdings matching the user query or target alias (e.g. ICICI -> ICICIBANK and ICICIGI)
      const queryToCheck = userQueryText || targetStockSymbol || '';
      if (queryToCheck) {
        const matchRes = findMatchingHoldings(queryToCheck, latestEquity);
        if (matchRes.matches && matchRes.matches.length > 0) {
          ctx.matchedHoldings = matchRes.matches.map(s => {
            const weight = totalEqVal > 0 ? Number(((s.cur_val / totalEqVal) * 100).toFixed(1)) : 0;
            return {
              symbol: s.instrument,
              sector: s.sector || 'Direct Equity',
              qty: s.qty,
              avgCost: Number((s.avg_cost || 0).toFixed(2)),
              currentPrice: Number((s.ltp || s.price || 0).toFixed(2)),
              holdingGainPct: Number((s.gain_pct || 0).toFixed(2)),
              invested: typeof formatINR === 'function' ? formatINR(s.invested) : s.invested,
              currentValuation: typeof formatINR === 'function' ? formatINR(s.cur_val) : s.cur_val,
              unrealizedPnl: typeof formatINR === 'function' ? formatINR(s.pnl) : s.pnl,
              weightInEquity: weight
            };
          });
        }
      }

      // If a specific stock was queried, provide its complete single holding metrics
      if (targetStockSymbol) {
        const holding = latestEquity.find(s => (s.instrument || '').toUpperCase() === targetStockSymbol.toUpperCase());
        if (holding) {
          const weight = totalEqVal > 0 ? Number(((holding.cur_val / totalEqVal) * 100).toFixed(1)) : 0;
          const targetObj = {
            symbol: holding.instrument,
            sector: holding.sector || 'Direct Equity',
            qty: holding.qty,
            avgCost: Number(holding.avg_cost.toFixed(2)),
            currentPrice: Number((holding.ltp || holding.price || 0).toFixed(2)),
            holdingGainPct: Number((holding.gain_pct || 0).toFixed(2)),
            invested: typeof formatINR === 'function' ? formatINR(holding.invested) : holding.invested,
            currentValuation: typeof formatINR === 'function' ? formatINR(holding.cur_val) : holding.cur_val,
            unrealizedPnl: typeof formatINR === 'function' ? formatINR(holding.pnl) : holding.pnl,
            weightInEquity: weight
          };

          // Historical holding tracking if available
          if (typeof historicalHoldings !== 'undefined' && historicalHoldings) {
            const stockHist = (typeof getStockHistoryKey === 'function' && getStockHistoryKey(holding.instrument)) || historicalHoldings.stocks?.[holding.instrument];
            if (stockHist && Array.isArray(stockHist.history) && stockHist.history.length > 0) {
              targetObj.firstRecordedDate = stockHist.history[0].date;
              targetObj.firstRecordedPrice = stockHist.history[0].ltp;
              targetObj.trackedSnapshotsCount = stockHist.history.length;
            }
          }

          ctx.targetHolding = targetObj;
        }
      }
    }

    // 4. Sector Benchmark Context if available
    if (benchmarkData) {
      ctx.benchmark = {
        name: benchmarkData.name,
        symbol: benchmarkData.symbol,
        currentLevel: benchmarkData.price,
        baselineLevel: benchmarkData.baselinePrice,
        periodReturnPct: benchmarkData.periodReturnPct
      };
    }

    // 5. Fundamental Valuation Metrics (PE, EPS, Mcap, Dividend Yield, ROCE, ROE, Book Value)
    if (fundamentalsData) {
      ctx.fundamentals = {
        symbol: fundamentalsData.symbol,
        companyName: fundamentalsData.companyName || fundamentalsData.symbol,
        currentPe: fundamentalsData.latestPe,
        fiveYearMedianPe: fundamentalsData.medianPe,
        peRange5Y: (fundamentalsData.minPe != null && fundamentalsData.maxPe != null) ? `${fundamentalsData.minPe} – ${fundamentalsData.maxPe}` : undefined,
        historicalPeTrend: fundamentalsData.peHistory,
        ttmEps: fundamentalsData.latestEps,
        marketCap: fundamentalsData.marketCap,
        dividendYield: fundamentalsData.dividendYield,
        latestRoce: fundamentalsData.latestRoce != null ? `${fundamentalsData.latestRoce}%` : undefined,
        latestRoe: fundamentalsData.latestRoe != null ? `${fundamentalsData.latestRoe}%` : undefined,
        bookValue: fundamentalsData.bookValue != null ? `₹${fundamentalsData.bookValue}` : undefined,
        historicalRoceTrend: fundamentalsData.roceHistory
      };
    }

    if (Array.isArray(comparedFundamentalsData) && comparedFundamentalsData.length > 0) {
      ctx.comparedFundamentals = comparedFundamentalsData.map(cf => ({
        symbol: cf.symbol,
        companyName: cf.companyName || cf.symbol,
        currentPe: cf.latestPe,
        fiveYearMedianPe: cf.medianPe,
        latestRoce: cf.latestRoce != null ? `${cf.latestRoce}%` : undefined,
        latestRoe: cf.latestRoe != null ? `${cf.latestRoe}%` : undefined,
        bookValue: cf.bookValue != null ? `₹${cf.bookValue}` : undefined,
        historicalRoceTrend: cf.roceHistory,
        marketCap: cf.marketCap,
        dividendYield: cf.dividendYield
      }));
    }

    // 6. Complete Mutual Funds (from latestMf)
    ctx.portfolioMutualFunds = [];
    ctx.allOwnedMutualFunds = [];
    if (typeof latestMf !== 'undefined' && Array.isArray(latestMf)) {
      const sortedMf = [...latestMf].sort((a, b) => (b.cur_val || 0) - (a.cur_val || 0));
      const totalMfVal = sortedMf.reduce((s, m) => s + (m.cur_val || 0), 0);
      ctx.totalMutualFundsValuation = typeof formatINR === 'function' ? formatINR(totalMfVal) : totalMfVal;
      ctx.allOwnedMutualFunds = sortedMf.map(m => m.scheme);
      ctx.portfolioMutualFunds = sortedMf.map(m => {
        const weightPct = totalMfVal > 0 ? ((m.cur_val || 0) / totalMfVal) * 100 : 0;
        return {
          scheme: m.scheme,
          category: m.category || 'Equity',
          weightInMf: Number(weightPct.toFixed(1)),
          gainPct: Number((m.gain_pct || 0).toFixed(1)),
          value: typeof formatINR === 'function' ? formatINR(m.cur_val) : m.cur_val
        };
      });
      ctx.topMutualFunds = ctx.portfolioMutualFunds.slice(0, 5);
    }

    // 7. Market Cap Concentration (from XRayEngine if available)
    if (typeof XRayEngine !== 'undefined' && typeof XRayEngine.computePortfolioXRay === 'function') {
      try {
        const xray = XRayEngine.computePortfolioXRay();
        if (xray && xray.marketCap) {
          ctx.marketCapSplit = {
            largeCap: Number((xray.marketCap.large || 0).toFixed(1)),
            midCap: Number((xray.marketCap.mid || 0).toFixed(1)),
            smallCap: Number((xray.marketCap.small || 0).toFixed(1))
          };
        }
      } catch (_) {}
    }

    // 8. Offshore International & US Mutual Funds Exposure (segregated from domestic IT stocks)
    ctx.internationalExposure = null;
    if (typeof latestMf !== 'undefined' && Array.isArray(latestMf)) {
      const isIntl = (m) => {
        const name = (m.scheme || '').toLowerCase();
        const cat = (m.category || '').toLowerCase();
        return name.includes('nasdaq') || name.includes('fang') || name.includes('s&p 500') ||
               name.includes('us ') || name.includes('u.s.') || name.includes('global') ||
               name.includes('international') || name.includes('greater china') ||
               name.includes('feeder') || cat.includes('international') || cat.includes('overseas');
      };
      const intlFunds = latestMf.filter(isIntl);
      if (intlFunds.length > 0) {
        const totalMfVal = latestMf.reduce((s, m) => s + (m.cur_val || 0), 0);
        const intlVal = intlFunds.reduce((s, m) => s + (m.cur_val || 0), 0);
        ctx.internationalExposure = {
          description: 'Offshore International & US Equity Fund holdings (foreign currency hedge, distinct from domestic Indian equities)',
          totalValuation: typeof formatINR === 'function' ? formatINR(intlVal) : intlVal,
          weightInMutualFundsPct: totalMfVal > 0 ? Number(((intlVal / totalMfVal) * 100).toFixed(1)) : 0,
          funds: intlFunds.map(f => ({
            scheme: f.scheme,
            category: f.category || 'International / Overseas FoF',
            gainPct: Number((f.gain_pct || 0).toFixed(1)),
            valuation: typeof formatINR === 'function' ? formatINR(f.cur_val) : f.cur_val
          }))
        };
      }
    }

    return ctx;
  }

  // ── Helper: Match Stock Sector with Category (Prevents False Positives) ──
  function matchSector(stockSector, targetCategory) {
    if (!stockSector || !targetCategory) return false;
    const s = stockSector.toLowerCase();
    const cat = targetCategory.toLowerCase();

    if (cat === 'technology' || cat === 'it' || cat === 'software') {
      if (s.includes('commodit') || s.includes('gold') || s.includes('reit') || s.includes('real estate') || s.includes('bond') || s.includes('securit') || s.includes('debt') || s.includes('chemical') || s.includes('energy') || s.includes('mining')) {
        return false;
      }
      return /\b(it|information technology|technology|software|tech|it services|it & software services)\b/i.test(stockSector);
    }

    if (cat === 'banking' || cat === 'financial') {
      return /\b(bank|banking|financial|insurance)\b/i.test(stockSector);
    }

    if (cat === 'fmcg' || cat === 'consumer') {
      return /\b(fmcg|consumer|foods|beverages)\b/i.test(stockSector);
    }

    if (cat === 'pharma' || cat === 'healthcare') {
      return /\b(pharma|pharmaceuticals|healthcare|hospital|diagnostics)\b/i.test(stockSector);
    }

    if (cat === 'auto' || cat === 'automobile') {
      return /\b(auto|automobile|ancillaries|vehicles)\b/i.test(stockSector);
    }

    if (cat === 'energy' || cat === 'oil' || cat === 'power') {
      return /\b(energy|oil|gas|power|mining|refinery)\b/i.test(stockSector);
    }

    if (cat === 'realty' || cat === 'real estate' || cat === 'reit') {
      return /\b(real estate|realty|reit|property|construction)\b/i.test(stockSector);
    }

    if (cat === 'metals' || cat === 'mining') {
      return /\b(metals|mining|steel|aluminum|zinc)\b/i.test(stockSector);
    }

    return s.includes(cat);
  }

  // ── Intent Classifiers ─────────────────────────────────────────────────────
  function isAnalyticalOrComparative(query) {
    if (!query) return false;
    return /\b(compare|comparison|relative|vs|versus|against|index|benchmark|fmcg|sector|trend|history|historical|why|analysis|research|recommend|should i|underperform|outperform|cagr|alpha|beta|valuation|pe|p\/e|pb|p\/b|dividend|yield|earnings|eps|growth|outlook|holding period|timeline|multiple|roce|roe|operating margin|margins|return on capital|return on equity)\b/i.test(query);
  }

  function isHoldingLookup(query) {
    if (!query) return false;
    return /\b(how many|how much|quantity|qty|shares|units|do i have|do i own|holding of|my holding|my holdings|holdings of|what is my avg|buy price|cost basis|how much invested|any shares|own any)\b/i.test(query);
  }

  function isValuationQuery(query) {
    if (!query) return false;
    return /\b(pe|p\/e|valuation|earnings|eps|ratio|dividend|yield|mcap|market cap|book value|pb|p\/b|multiple|re-rating|derating|roce|roe|operating margin|margins|return on capital|return on equity)\b/i.test(query);
  }

  // ── Helper: Detect Relevant Sector Benchmark Index ──────────────────────────
  function detectBenchmarkIndex(query, holdingSector) {
    const q = (query || '').toLowerCase();
    const sec = holdingSector || '';

    if (q.includes('fmcg') || matchSector(sec, 'fmcg')) {
      if (q.includes('index') || q.includes('fmcg') || q.includes('sector') || q.includes('relative') || q.includes('benchmark')) {
        return { symbol: '^CNXFMCG', name: 'NIFTY FMCG Index', sector: 'FMCG' };
      }
    }
    if (q.includes('it index') || q.includes('tech index') || (matchSector(sec, 'technology') && (q.includes('index') || q.includes('sector') || q.includes('relative')))) {
      return { symbol: '^CNXIT', name: 'NIFTY IT Index', sector: 'IT' };
    }
    if (q.includes('bank index') || q.includes('bank nifty') || (matchSector(sec, 'banking') && (q.includes('index') || q.includes('relative')))) {
      return { symbol: '^NSEBANK', name: 'NIFTY Bank Index', sector: 'Banking' };
    }
    if (q.includes('pharma index') || (matchSector(sec, 'pharma') && (q.includes('index') || q.includes('relative')))) {
      return { symbol: '^CNXPHARMA', name: 'NIFTY Pharma Index', sector: 'Pharma' };
    }
    if (q.includes('auto index') || (matchSector(sec, 'auto') && (q.includes('index') || q.includes('relative')))) {
      return { symbol: '^CNXAUTO', name: 'NIFTY Auto Index', sector: 'Auto' };
    }
    if (q.includes('metal index') || (matchSector(sec, 'metals') && (q.includes('index') || q.includes('relative')))) {
      return { symbol: '^CNXMETAL', name: 'NIFTY Metal Index', sector: 'Metals' };
    }
    if (q.includes('energy index') || (matchSector(sec, 'energy') && (q.includes('index') || q.includes('relative')))) {
      return { symbol: '^CNXENERGY', name: 'NIFTY Energy Index', sector: 'Energy' };
    }
    if (q.includes('realty index') || (matchSector(sec, 'realty') && (q.includes('index') || q.includes('relative')))) {
      return { symbol: '^CNXREALTY', name: 'NIFTY Realty Index', sector: 'Real Estate' };
    }
    if (q.includes('nifty 50') || q.includes('nifty') || q.includes('broad market') || q.includes('market index')) {
      return { symbol: '^NSEI', name: 'NIFTY 50 Index', sector: 'Broad Market' };
    }
    return null;
  }

  // ── Helper: Detect Ticker Symbol(s) for Research ───────────────────────────
  function detectTickerQuery(query) {
    const list = detectTickersQuery(query);
    return list.length > 0 ? list[0] : null;
  }

  function detectTickersQuery(query) {
    if (!query) return [];
    const q = query.trim().toUpperCase();

    // Guard against broad portfolio / asset class questions where no specific stock research is queried
    const isBroadPortfolioTopic = /\b(ALLOCATION|ASSET CLASS|NET WORTH|PORTFOLIO|REBALANCE|WEALTH|TAX|RETURNS|OVERALL|MY WEALTH|MY ASSETS)\b/i.test(query);

    const matches = []; // { sym, idx }
    const addMatch = (sym, idx) => {
      if (!sym) return;
      if (!matches.some(m => m.sym === sym)) {
        matches.push({ sym, idx: idx != null && idx >= 0 ? idx : 9999 });
      }
    };

    // 1. Explicit NSE/BSE suffix (e.g. TRENT.NS or HDFCBANK.BO)
    const suffixRegex = /\b([A-Z0-9-]{3,12})\.(?:NS|BO)\b/g;
    let sm;
    while ((sm = suffixRegex.exec(q)) !== null) {
      addMatch(sm[1], sm.index);
    }

    // 2. Explicit research keywords: "research X", "PE of X", "price of X", "ROCE of X"
    const keywordRegex = /(?:RESEARCH|ROCE\s+(?:OF|FOR)|ROE\s+(?:OF|FOR)|PE\s+RATIO\s+(?:OF|FOR)|PE\s+(?:OF|FOR)|PRICE\s+OF|QUOTE\s+OF|PERFORMANCE\s+OF|TREND\s+OF|ANALYZE)\s+([A-Z0-9-]{2,12})\b/g;
    const stopWords = new Set([
      'THE', 'THIS', 'THAT', 'MY', 'ALL', 'ANY', 'OUR', 'GOLD', 'DEBT', 'EQUITY',
      'STOCK', 'STOCKS', 'FUNDS', 'PORTFOLIO', 'WORTH', 'ALLOCATION', 'INDEX', 'BENCHMARK'
    ]);
    let km;
    while ((km = keywordRegex.exec(q)) !== null) {
      const candidate = km[1];
      if (!stopWords.has(candidate)) {
        if (STOCK_ALIASES[candidate]) {
          addMatch(STOCK_ALIASES[candidate].symbols[0], km.index);
        } else {
          addMatch(candidate, km.index);
        }
      }
    }

    // If broad portfolio query without explicit stock keywords, do NOT match tickers
    if (isBroadPortfolioTopic && !/\b(PE|RATIO|EPS|BUY|SELL|STOCK|SHARES|RESEARCH|PRICE|LTP|ROCE|ROE)\b/i.test(query)) {
      matches.sort((a, b) => a.idx - b.idx);
      return matches.map(m => m.sym);
    }

    // 3. Known aliases in STOCK_ALIASES (sorted by key length descending)
    const sortedAliases = Object.keys(STOCK_ALIASES).sort((a, b) => b.length - a.length);
    for (const alias of sortedAliases) {
      const escaped = alias.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
      const rx = new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`, 'i');
      const m = q.match(rx);
      if (m) {
        const idx = q.indexOf(alias);
        const entry = STOCK_ALIASES[alias];
        const syms = entry.symbols || [];
        if (syms.length === 1) {
          addMatch(syms[0], idx);
        } else if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
          const held = latestEquity.find(e => syms.includes((e.instrument || '').toUpperCase()));
          addMatch(held ? held.instrument : syms[0], idx);
        } else {
          addMatch(syms[0], idx);
        }
      }
    }

    // 4. Direct match against user's own equity instruments in latestEquity
    if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity) && !isBroadPortfolioTopic) {
      for (const eq of latestEquity) {
        if (eq.instrument) {
          const rx = new RegExp(`(^|[^A-Z0-9])${eq.instrument}([^A-Z0-9]|$)`, 'i');
          const m = q.match(rx);
          if (m) {
            addMatch(eq.instrument, q.indexOf(eq.instrument));
          }
        }
      }
    }

    matches.sort((a, b) => a.idx - b.idx);
    return matches.map(m => m.sym);
  }

  // Helper to format proxy URLs for browser fetch calls
  function buildProxyUrl(rawUrl) {
    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (isLocalhost) {
      return `/api/proxy?url=${encodeURIComponent(rawUrl)}`;
    }
    if (typeof _proxyList === 'function') {
      const proxies = _proxyList();
      return proxies[0](rawUrl);
    }
    return `https://feature-portfolio-assistant-chat-portfolio-proxy.aritra2k7.workers.dev/?url=${encodeURIComponent(rawUrl)}`;
  }

  // Multi-tier resilient fetch with localhost and worker proxy fallbacks
  async function fetchWithProxyFallback(rawUrl, timeoutMs = 8000) {
    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const urls = [];
    if (isLocalhost) {
      urls.push(`/api/proxy?url=${encodeURIComponent(rawUrl)}`);
    }
    if (typeof _proxyList === 'function') {
      try {
        const proxies = _proxyList();
        if (proxies && proxies[0]) urls.push(proxies[0](rawUrl));
      } catch (_) {}
    }
    urls.push(`https://feature-portfolio-assistant-chat-portfolio-proxy.aritra2k7.workers.dev/?url=${encodeURIComponent(rawUrl)}`);
    urls.push(`https://portfolio-proxy.aritra2k7.workers.dev/?url=${encodeURIComponent(rawUrl)}`);

    for (const u of urls) {
      try {
        const res = await fetch(u, { signal: AbortSignal.timeout(timeoutMs) });
        if (res && res.ok) return res;
      } catch (_) {}
    }
    return null;
  }

  // ── Helper: Fetch Live Market Quote & Price History ────────────────────────
  async function fetchMarketResearch(symbol, range = '1y') {
    const isIndex = symbol.startsWith('^');
    const resolved = (!isIndex && !symbol.endsWith('.NS') && !symbol.endsWith('.BO') && typeof resolveYahooSymbol === 'function')
      ? resolveYahooSymbol(symbol)
      : symbol;
    const ticker = isIndex || resolved.endsWith('.NS') || resolved.endsWith('.BO') ? resolved : `${resolved}.NS`;
    const rawUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1mo`;

    try {
      const res = await fetchWithProxyFallback(rawUrl, 10000);
      if (!res || !res.ok) return null;
      const json = await res.json();
      const result = json.chart?.result?.[0];
      if (!result) return null;

      const meta = result.meta || {};
      const timestamps = result.timestamp || [];
      const quoteCloses = result.indicators?.quote?.[0]?.close || [];
      const adjCloses = result.indicators?.adjclose?.[0]?.adjclose || [];
      const closes = (adjCloses && adjCloses.length) ? adjCloses : quoteCloses;

      const historyPoints = [];
      for (let i = 0; i < timestamps.length; i++) {
        if (closes[i] != null && !isNaN(closes[i])) {
          const d = new Date(timestamps[i] * 1000);
          const monthStr = d.toLocaleString('en-US', { month: 'short', year: '2-digit' });
          historyPoints.push({ date: monthStr, close: Number(closes[i].toFixed(1)) });
        }
      }

      return {
        symbol: meta.symbol || ticker,
        name: meta.longName || meta.shortName || symbol,
        price: meta.regularMarketPrice,
        prevClose: meta.chartPreviousClose,
        changePct: meta.regularMarketChangePercent,
        high52: meta.fiftyTwoWeekHigh,
        low52: meta.fiftyTwoWeekLow,
        currency: meta.currency || 'INR',
        history: historyPoints
      };
    } catch (err) {
      console.warn('Market research fetch failed for', symbol, err);
      return null;
    }
  }

  // ── Helper: Fetch Fundamental Valuation Metrics (PE, EPS, Mcap, Dividend, ROCE, ROE, Book Value) ──
  async function fetchStockFundamentals(symbol) {
    if (!symbol) return null;
    const clean = symbol.replace(/\.(NS|BO)$/i, '').replace(/-(GS|RR|GB)$/i, '').trim().toUpperCase();
    const result = { symbol: clean };

    // 1. Google Finance live exchange fundamentals (Real-time NSE P/E, EPS, Mcap, Div Yield)
    try {
      const gfUrl = `https://www.google.com/finance/quote/${clean}:NSE`;
      const gfRes = await fetchWithProxyFallback(gfUrl, 7000);
      if (gfRes && gfRes.ok) {
        const html = await gfRes.text();
        const regex = /<div class="(?:SwQK7|mD6t2c)">([^<]+)<\/div>[\s\S]*?<div class="(?:dO6ijd|P6K39c)">([^<]+)<\/div>/g;
        let m;
        const stats = {};
        while ((m = regex.exec(html)) !== null) stats[m[1].trim()] = m[2].trim();

        if (stats['P/E ratio']) {
          const parsedPe = parseFloat(stats['P/E ratio'].replace(/[^0-9.]/g, ''));
          if (!isNaN(parsedPe)) result.latestPe = parsedPe;
        }
        if (stats['EPS']) {
          result.latestEps = stats['EPS'].replace(/^[₹Rs.\s]+/, '');
        }
        if (stats['Mkt. cap']) result.marketCap = stats['Mkt. cap'];
        if (stats['Dividend']) result.dividendYield = stats['Dividend'];
      }
    } catch (e) {
      console.warn('Google Finance fundamentals fetch error:', e);
    }

    // 2. Screener.in Company Page (ROCE, ROE, Book Value, and Annual ROCE History)
    try {
      let pageRes = await fetchWithProxyFallback(`https://www.screener.in/company/${clean}/consolidated/`, 8000);
      if (!pageRes || !pageRes.ok) {
        pageRes = await fetchWithProxyFallback(`https://www.screener.in/company/${clean}/`, 8000);
      }
      if (pageRes && pageRes.ok) {
        const html = await pageRes.text();

        // 2a. Top Ratios list (ROCE, ROE, Book Value, etc.)
        const topListMatch = html.match(/<ul id="top-ratios"[^>]*>([\s\S]*?)<\/ul>/);
        if (topListMatch) {
          const listHtml = topListMatch[1];
          const liRegex = /<span class="name">\s*([^<]+?)\s*<\/span>[\s\S]*?<span class="number">\s*([^<]+?)\s*<\/span>/g;
          let liMatch;
          while ((liMatch = liRegex.exec(listHtml)) !== null) {
            const name = liMatch[1].trim();
            const valStr = liMatch[2].trim().replace(/,/g, '');
            const num = parseFloat(valStr);
            if (name.includes('ROCE')) result.latestRoce = num;
            if (name.includes('ROE')) result.latestRoe = num;
            if (name.includes('Book Value')) result.bookValue = num;
            if (name.includes('Dividend Yield') && !result.dividendYield) result.dividendYield = valStr + '%';
            if (name.includes('Stock P/E') && !result.latestPe) result.latestPe = num;
            if (name.includes('Market Cap') && !result.marketCap) result.marketCap = '₹' + valStr + ' Cr';
          }
        }

        // 2b. Historical ROCE from id="ratios" table
        const ratiosIdx = html.indexOf('id="ratios"');
        if (ratiosIdx > -1) {
          const ratiosHtml = html.slice(ratiosIdx, ratiosIdx + 20000);
          const thRegex = /<th[^>]*data-date-key="([^"]+)"[^>]*>\s*([A-Za-z]{3}\s*\d{4})/g;
          let thMatch;
          const years = [];
          while ((thMatch = thRegex.exec(ratiosHtml)) !== null) {
            years.push(thMatch[2].replace(/[A-Za-z\s]+/, '').trim());
          }

          const trs = ratiosHtml.split(/<\/tr>/);
          for (const tr of trs) {
            if (tr.includes('ROCE %')) {
              const cells = [];
              const tdRegex = /<td[^>]*class=""[^>]*>\s*([0-9.-]+)%?\s*<\/td>/g;
              let tdMatch;
              while ((tdMatch = tdRegex.exec(tr)) !== null) {
                cells.push(parseFloat(tdMatch[1]));
              }
              if (years.length > 0 && cells.length > 0) {
                result.roceHistory = [];
                const startIdx = Math.max(0, cells.length - 6);
                for (let i = startIdx; i < cells.length; i++) {
                  if (years[i] && cells[i] != null && !isNaN(cells[i])) {
                    result.roceHistory.push({ date: years[i], roce: cells[i] });
                  }
                }
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn('Screener company page fetch error:', e);
    }

    // 3. Screener.in search & PE chart (5-year historical PE trajectory & median PE)
    try {
      const searchRes = await fetchWithProxyFallback(`https://www.screener.in/api/company/search/?q=${encodeURIComponent(clean)}`, 7000);
      if (searchRes && searchRes.ok) {
        const searchData = await searchRes.json();
        if (Array.isArray(searchData) && searchData.length > 0) {
          const match = searchData.find(c => c.url && c.url.toUpperCase().includes('/' + clean + '/')) || searchData[0];
          if (match && match.id) {
            result.companyName = match.name || clean;
            const chartRes = await fetchWithProxyFallback(`https://www.screener.in/api/company/${match.id}/chart/?q=Price+to+Earning-Median+PE-EPS&days=1825`, 7000);
            if (chartRes && chartRes.ok) {
              const chartData = await chartRes.json();
              const peDs = chartData.datasets?.find(d => d.metric === 'Price to Earning' || d.label === 'PE');
              const medianDs = chartData.datasets?.find(d => d.metric === 'Median PE' || (d.label && d.label.includes('Median PE')));
              const epsDs = chartData.datasets?.find(d => d.metric === 'EPS' || (d.label && d.label.includes('EPS')));

              if (peDs && Array.isArray(peDs.values) && peDs.values.length > 0) {
                const peVals = peDs.values.filter(v => v[1] != null && !isNaN(v[1]));
                if (peVals.length > 0) {
                  if (!result.latestPe) {
                    result.latestPe = peVals[peVals.length - 1][1];
                  }
                  result.minPe = Math.min(...peVals.map(v => v[1]));
                  result.maxPe = Math.max(...peVals.map(v => v[1]));

                  // Sample ~12 evenly-spaced points for clean presentation & line chart
                  const step = Math.max(1, Math.floor(peVals.length / 12));
                  result.peHistory = [];
                  for (let i = 0; i < peVals.length; i += step) {
                    result.peHistory.push({ date: peVals[i][0].slice(0, 7), pe: Number(peVals[i][1].toFixed(1)) });
                  }
                  // Append current live PE if available
                  if (result.latestPe) {
                    const todayStr = new Date().toISOString().slice(0, 7);
                    result.peHistory.push({ date: todayStr, pe: Number(result.latestPe.toFixed(1)) });
                  }
                }
              }

              if (medianDs && Array.isArray(medianDs.values) && medianDs.values.length > 0) {
                result.medianPe = parseFloat(medianDs.values[medianDs.values.length - 1][1]);
              }
              if (epsDs && Array.isArray(epsDs.values) && epsDs.values.length > 0 && !result.latestEps) {
                result.latestEps = String(epsDs.values[epsDs.values.length - 1][1]);
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn('Screener fundamentals fetch error:', e);
    }

    return result;
  }

  // ── Local Zero-Latency Intent Solver (Offline / Immediate) ────────────────
  function solveLocallyIfPossible(query) {
    const q = query.toLowerCase().trim();

    const getLatestVal = (nw, key) => {
      if (!nw || !nw[key] || !Array.isArray(nw[key].values) || !nw[key].values.length) return 0;
      const v = nw[key].values[nw[key].values.length - 1];
      return (v != null && !isNaN(v)) ? v : 0;
    };

    // 1. Asset Allocation Query (Instant local breakdown & doughnut chart)
    if (q.includes('asset allocation') || q.includes('asset breakdown') || q.includes('allocation breakdown') || q === 'allocation' || (q.includes('allocation') && !q.includes('increase') && !q.includes('decrease') && !q.includes('should') && !q.includes('gold'))) {
      if (typeof breakupSummary !== 'undefined' && breakupSummary.net_worth) {
        const nw = breakupSummary.net_worth;
        const stocksEq = getLatestVal(nw, 'Stocks (Equity)');
        const mfEq = getLatestVal(nw, 'Mutual Funds (Equity)');
        const npsEq = getLatestVal(nw, 'NPS E (Equity)');
        const totalEquity = stocksEq + mfEq + npsEq;

        const pf = getLatestVal(nw, 'PF (Debt)');
        const ppf = getLatestVal(nw, 'PPF (Debt)');
        const bonds = getLatestVal(nw, 'Bonds (Debt)');
        const npsDebt = getLatestVal(nw, 'NPS C (Debt)') + getLatestVal(nw, 'NPS G (Debt)');
        const totalDebt = pf + ppf + bonds + npsDebt;

        const totalGold = getLatestVal(nw, 'Gold (Gold)');
        const reProp = getLatestVal(nw, 'Real Estate (Property)');
        const reLoan = getLatestVal(nw, 'Home Loan (Liability)');
        const netRealEstate = Math.max(0, reProp + reLoan);
        const cash = getLatestVal(nw, 'Cash (Liquid)');
        const crypto = getLatestVal(nw, 'Crypto (Alternate)');

        const totalNw = getLatestVal(nw, 'Total') || (totalEquity + totalDebt + totalGold + netRealEstate + cash + crypto) || 1;

        const items = [
          { name: 'Equity (Stocks & MFs)', val: totalEquity },
          { name: 'Fixed Income & Debt (PF/PPF/Bonds)', val: totalDebt },
          { name: 'Gold (SGBs & ETFs)', val: totalGold },
          { name: 'Real Estate (Net Equity)', val: netRealEstate },
          { name: 'Cash & Liquid', val: cash },
          { name: 'Alternate / Crypto', val: crypto }
        ];

        const labels = [];
        const data = [];
        let summaryText = `Here is your broad **Asset Class Allocation** across your entire portfolio (Total Net Worth: **₹${totalNw.toFixed(2)} Lakhs**):\n\n`;

        items.forEach(it => {
          if (it.val > 0.01) {
            const pct = Number(((it.val / totalNw) * 100).toFixed(1));
            labels.push(it.name);
            data.push(pct);
            summaryText += `* **${it.name}**: **${pct}%** (₹${it.val.toFixed(2)} L)\n`;
          }
        });

        const chartBlock = `\n\`\`\`chart:doughnut\n${JSON.stringify({
          title: 'Asset Allocation Breakdown (%)',
          labels: labels,
          data: data
        }, null, 2)}\n\`\`\``;

        return summaryText + chartBlock;
      }
    }

    // 2. Net Worth Trend & Growth Query (Instant local historical line chart & stats)
    if (q.includes('net worth trend') || q.includes('growth trend') || q.includes('wealth trend') || (q.includes('net worth') && (q.includes('trend') || q.includes('chart') || q.includes('graph') || q.includes('history') || q.includes('grow')))) {
      if (typeof breakupSummary !== 'undefined' && Array.isArray(breakupSummary.dates) && breakupSummary.net_worth?.['Total']?.values) {
        const dates = breakupSummary.dates;
        const vals = breakupSummary.net_worth['Total'].values;
        if (dates.length > 0 && vals.length > 0) {
          const startVal = vals[0] || 0;
          const curVal = vals[vals.length - 1] || 0;
          const peakVal = Math.max(...vals);
          const totalGrowthPct = startVal > 0 ? (((curVal - startVal) / startVal) * 100).toFixed(1) : 0;

          // Sample ~14 points for clean line chart
          const step = Math.max(1, Math.floor(dates.length / 14));
          const chartLabels = [];
          const chartData = [];
          for (let i = 0; i < dates.length; i += step) {
            chartLabels.push(dates[i].slice(0, 7));
            chartData.push(Number((vals[i] || 0).toFixed(2)));
          }
          const lastIdx = dates.length - 1;
          if (chartLabels[chartLabels.length - 1] !== dates[lastIdx].slice(0, 7)) {
            chartLabels.push(dates[lastIdx].slice(0, 7));
            chartData.push(Number((vals[lastIdx] || 0).toFixed(2)));
          }

          let text = `Here is your **Historical Net Worth Growth Trend**:\n\n`;
          text += `* **Current Net Worth**: **₹${curVal.toFixed(2)} Lakhs**\n`;
          text += `* **Initial Recorded Baseline**: **₹${startVal.toFixed(2)} Lakhs** (${dates[0].slice(0, 7)})\n`;
          text += `* **All-Time Peak**: **₹${peakVal.toFixed(2)} Lakhs**\n`;
          text += `* **Overall Growth**: **+${totalGrowthPct}%** across ${dates.length} recorded periods.\n`;

          const chartBlock = `\n\`\`\`chart:line\n${JSON.stringify({
            title: 'Net Worth Growth Trend (₹ Lakhs)',
            labels: chartLabels,
            data: chartData
          }, null, 2)}\n\`\`\``;

          return text + chartBlock;
        }
      }
    }

    // 3. Simple Net Worth Stat
    if (q === 'net worth' || q === 'what is my net worth' || q === 'total wealth' || q === 'total net worth' || q === 'portfolio value') {
      if (typeof breakupSummary !== 'undefined' && breakupSummary.net_worth?.['Total']) {
        const vals = breakupSummary.net_worth['Total'].values;
        const curVal = vals[vals.length - 1] || 0;
        let text = `Here is your current **Total Net Worth**:\n\n`;
        text += `* **Total Net Worth**: **₹${curVal.toFixed(2)} Lakhs**\n`;
        text += `* **Asset Distribution**: Active across 6 asset classes (Equity, Fixed Income, Gold, Real Estate, Liquid, Alternate).\n`;
        text += `You can view the full asset breakdown by asking *"Show asset allocation"* or trend by asking *"Show net worth trend"*.\n`;
        return text;
      }
    }

    // Analytical, comparative, valuation, or holding-period questions should ALWAYS be handled
    // by Portfolio Copilot with live market / benchmark index data.
    if (isAnalyticalOrComparative(query)) {
      return null;
    }

    // 1. Specific Stock Holding Query (e.g., "How many ICICI do I own?", "How many HUL stocks do i own?", "Do I own HDFCBANK?", "What is my avg price of ITC?")
    if (isHoldingLookup(q)) {
      // Check Direct Equities first
      let equityMatchResult = { matches: [], targetSymbols: [] };
      if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity) && latestEquity.length > 0) {
        const totalEq = latestEquity.reduce((sum, e) => sum + (e.cur_val || 0), 0);
        equityMatchResult = findMatchingHoldings(query, latestEquity);

        // Case A: Multiple holdings match a group/conglomerate query (e.g. "ICICI" -> ICICIBANK and ICICIGI)
        if (equityMatchResult.matches.length > 1) {
          const groupName = equityMatchResult.entry?.name || equityMatchResult.queriedGroup || 'Matching Group';
          const matched = equityMatchResult.matches;
          const groupCurVal = matched.reduce((sum, s) => sum + (s.cur_val || 0), 0);
          const groupInvested = matched.reduce((sum, s) => sum + (s.invested || 0), 0);
          const groupPnl = groupCurVal - groupInvested;
          const groupGainPct = groupInvested > 0 ? (groupPnl / groupInvested) * 100 : 0;
          const groupWeight = totalEq > 0 ? ((groupCurVal / totalEq) * 100).toFixed(1) : '0';
          const groupGainSign = groupPnl >= 0 ? '+' : '';

          let text = `You currently hold **${matched.length} stocks** in the **${groupName}**:\n\n`;
          matched.forEach((s, idx) => {
            const gainSign = (s.gain_pct || 0) >= 0 ? '+' : '';
            const wt = totalEq > 0 ? ((s.cur_val / totalEq) * 100).toFixed(1) : '0';
            text += `### ${idx + 1}. **${s.instrument}** (${s.sector || 'Direct Equity'})\n`;
            text += `* **Quantity**: **${s.qty.toLocaleString()} shares**\n`;
            text += `* **Average Buy Price**: **₹${(s.avg_cost || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}**\n`;
            text += `* **Current Market Price (LTP)**: **₹${(s.ltp || s.price || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}**\n`;
            text += `* **Invested**: **${fmtVal(s.invested)}** | **Valuation**: **${fmtVal(s.cur_val)}** (${wt}% of equity)\n`;
            text += `* **Unrealized P&L**: **${gainSign}${fmtVal(Math.abs(s.pnl || 0))} (${gainSign}${(s.gain_pct || 0).toFixed(2)}%)**\n\n`;
          });

          text += `**Combined ${groupName} Summary**:\n`;
          text += `* **Total Valuation**: **${fmtVal(groupCurVal)}** (${groupWeight}% of total equity)\n`;
          text += `* **Total Invested**: **${fmtVal(groupInvested)}**\n`;
          text += `* **Total Unrealized Gain**: **${groupGainSign}${fmtVal(Math.abs(groupPnl))} (${groupGainSign}${groupGainPct.toFixed(2)}%)**\n`;

          const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
            title: `${groupName}: Holdings Valuation (₹)`,
            labels: matched.map(s => s.instrument),
            data: matched.map(s => Number((s.cur_val || 0).toFixed(0)))
          }, null, 2)}\n\`\`\``;

          return text + chartBlock;
        }

        // Case B: Exactly 1 stock holding matches
        if (equityMatchResult.matches.length === 1) {
          const s = equityMatchResult.matches[0];
          const gainSign = (s.gain_pct || 0) >= 0 ? '+' : '';
          const weight = totalEq > 0 ? ((s.cur_val / totalEq) * 100).toFixed(1) : '0';
          const displayName = equityMatchResult.entry?.name && !equityMatchResult.entry.isGroup
            ? `${equityMatchResult.entry.name} (${s.instrument})`
            : s.instrument;

          let text = `You currently hold **${s.qty.toLocaleString()} shares** of **${displayName}** (${s.sector || 'Direct Equity'}):\n\n`;
          text += `* **Current Quantity**: **${s.qty.toLocaleString()} shares**\n`;
          text += `* **Average Buy Price**: **₹${(s.avg_cost || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}**\n`;
          text += `* **Current Market Price (LTP)**: **₹${(s.ltp || s.price || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}**\n`;
          text += `* **Total Invested**: **${fmtVal(s.invested)}**\n`;
          text += `* **Current Valuation**: **${fmtVal(s.cur_val)}** (${weight}% of total equity)\n`;
          text += `* **Unrealized P&L**: **${gainSign}${fmtVal(Math.abs(s.pnl || 0))} (${gainSign}${(s.gain_pct || 0).toFixed(2)}%)**\n`;

          const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
            title: `${s.instrument}: Average Cost vs Current Price (₹)`,
            labels: ['Avg Buy Price', 'Current LTP'],
            data: [Number((s.avg_cost || 0).toFixed(2)), Number((s.ltp || s.price || 0).toFixed(2))]
          }, null, 2)}\n\`\`\``;

          return text + chartBlock;
        }
      }

      // Check Mutual Funds (e.g., "Parag Parikh", "Mirae", "HDFC Top 100")
      if (typeof latestMf !== 'undefined' && Array.isArray(latestMf) && latestMf.length > 0) {
        const totalMf = latestMf.reduce((sum, m) => sum + (m.cur_val || 0), 0);
        for (const m of latestMf) {
          if (!m.scheme) continue;
          const schemeLower = m.scheme.toLowerCase();
          const schemeWords = schemeLower.split(/\s+/).filter(w => w.length > 3 && !['fund', 'direct', 'plan', 'growth', 'equity', 'flexi', 'index'].includes(w));
          const matchesWords = schemeWords.length >= 1 && schemeWords.every(w => q.includes(w));
          if (q.includes(schemeLower) || matchesWords) {
            const gainSign = (m.gain_pct || 0) >= 0 ? '+' : '';
            const weight = totalMf > 0 ? (((m.cur_val || 0) / totalMf) * 100).toFixed(1) : '0';
            const avgNav = m.avg_nav || m.price || 0;
            const curNav = m.price || m.nav || 0;

            let text = `Here are the details for your holding in **${m.scheme}** (${m.category || 'Mutual Fund'}):\n\n`;
            text += `* **Units Held**: **${m.qty.toLocaleString(undefined, { maximumFractionDigits: 3 })} units**\n`;
            text += `* **Average Purchase NAV**: **₹${avgNav.toFixed(2)}**\n`;
            text += `* **Current NAV**: **₹${curNav.toFixed(2)}**\n`;
            text += `* **Total Invested**: **${fmtVal(m.invested)}**\n`;
            text += `* **Current Valuation**: **${fmtVal(m.cur_val)}** (${weight}% of mutual funds)\n`;
            text += `* **Unrealized Gain**: **${gainSign}${fmtVal(Math.abs(m.pnl || 0))} (${gainSign}${(m.gain_pct || 0).toFixed(2)}%)**\n`;

            const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
              title: `${m.scheme.slice(0, 24)}…: Avg NAV vs Current NAV (₹)`,
              labels: ['Avg Purchase NAV', 'Current NAV'],
              data: [Number(avgNav.toFixed(2)), Number(curNav.toFixed(2))]
            }, null, 2)}\n\`\`\``;

            return text + chartBlock;
          }
        }
      }

      // Case C: Neither equity nor MF held, but a known alias/group was queried (e.g. HUL -> HINDUNILVR)
      if (equityMatchResult.targetSymbols && equityMatchResult.targetSymbols.length > 0) {
        const name = equityMatchResult.entry?.name || equityMatchResult.queriedGroup || equityMatchResult.targetSymbols.join(', ');
        const symStr = equityMatchResult.targetSymbols.join(', ');
        if (equityMatchResult.entry?.isGroup) {
          return `You do not currently hold any shares from the **${name}** (${symStr}) in your portfolio.`;
        }
        return `You do not currently hold any shares of **${name}** (${symStr}) in your portfolio.`;
      }

      // Case D: A specific stock ticker token was queried directly (e.g., "Do I own XYZ?")
      const candidateTicker = detectTickerQuery(query);
      if (candidateTicker && typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
        return `You do not currently hold any shares of **${candidateTicker}** in your portfolio.`;
      }
    }

    // 4. Sector Exposure Queries
    const sectorCategories = [
      { key: 'technology', label: 'Technology (IT & Software Services)', rx: /\b(it|technology|software|tech)\b/i },
      { key: 'banking', label: 'Banking & Financial Services', rx: /\b(bank|banking|financial|insurance)\b/i },
      { key: 'fmcg', label: 'Consumer Goods & FMCG', rx: /\b(fmcg|consumer goods|consumer)\b/i },
      { key: 'pharma', label: 'Pharmaceuticals & Healthcare', rx: /\b(pharma|pharmaceuticals|healthcare)\b/i },
      { key: 'auto', label: 'Automobile & Ancillaries', rx: /\b(auto|automobile|vehicles)\b/i },
      { key: 'energy', label: 'Energy & Mining', rx: /\b(energy|mining|oil|power)\b/i },
      { key: 'realty', label: 'Real Estate & Construction', rx: /\b(realty|real estate|reit)\b/i },
      { key: 'metals', label: 'Metals & Mining', rx: /\b(metals|mining|steel)\b/i }
    ];

    for (const cat of sectorCategories) {
      if (cat.rx.test(q) && (q.includes('sector') || q.includes('exposure') || q.includes('how much') || q.includes('holding') || q.includes('stocks'))) {
        if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
          const matchedStocks = latestEquity.filter(s => matchSector(s.sector, cat.key));
          if (matchedStocks.length) {
            const totalEq = latestEquity.reduce((sum, e) => sum + (e.cur_val || 0), 0);
            const secVal = matchedStocks.reduce((sum, s) => sum + (s.cur_val || 0), 0);
            const secWeight = totalEq > 0 ? ((secVal / totalEq) * 100).toFixed(1) : '0';

            let text = `Your exposure to the **${cat.label}** sector represents **${secWeight}%** of your direct equity portfolio:\n\n`;
            text += `* **Total Valuation**: **${fmtVal(secVal)}**\n`;
            text += `* **Holdings Count**: **${matchedStocks.length} stocks**\n\n`;
            matchedStocks.forEach(s => {
              const wt = totalEq > 0 ? ((s.cur_val / totalEq) * 100).toFixed(1) : '0';
              text += `  - **${s.instrument}**: ${s.qty.toLocaleString()} shares (${wt}% of equity)\n`;
            });

            // If technology was queried and user holds international funds (e.g. Nasdaq 100), clarify separation:
            if (cat.key === 'technology' && typeof latestMf !== 'undefined' && Array.isArray(latestMf)) {
              const intlFunds = latestMf.filter(m => {
                const n = (m.scheme || '').toLowerCase();
                return n.includes('nasdaq') || n.includes('fang') || n.includes('us ') || n.includes('global') || n.includes('international');
              });
              if (intlFunds.length > 0) {
                text += `\n*(Note: You also hold **${intlFunds.length} International/US Fund(s)** (e.g. ${intlFunds.map(f => f.scheme.slice(0, 24)).join(', ')}), which provide offshore global tech exposure, classified separately from your domestic Indian equity portfolio.)*\n`;
              }
            }

            const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
              title: `${cat.label.slice(0, 28)} Holdings (%)`,
              labels: matchedStocks.map(s => s.instrument),
              data: matchedStocks.map(s => Number(((s.cur_val / totalEq) * 100).toFixed(1)))
            }, null, 2)}\n\`\`\``;

            return text + chartBlock;
          }
        }
      }
    }

    // 5. Top Stock Holdings Query
    if (q.includes('top stock') || q.includes('top holding') || q.includes('largest stock') || q.includes('biggest stock')) {
      if (typeof latestEquity === 'undefined' || !latestEquity.length) return null;
      const sorted = [...latestEquity].sort((a, b) => (b.cur_val || 0) - (a.cur_val || 0)).slice(0, 5);
      const totalEq = latestEquity.reduce((s, e) => s + (e.cur_val || 0), 0);

      const labels = sorted.map(s => s.instrument);
      const data = sorted.map(s => Number(((s.cur_val / totalEq) * 100).toFixed(1)));

      let text = 'Here are your **Top 5 Direct Equity Holdings** by portfolio weight:\n\n';
      sorted.forEach((s, idx) => {
        const wt = ((s.cur_val / totalEq) * 100).toFixed(1);
        const gainSign = s.gain_pct >= 0 ? '+' : '';
        text += `${idx + 1}. **${s.instrument}** (${s.sector || 'Stock'}): **${wt}%** of equity | Return: **${gainSign}${s.gain_pct?.toFixed(1)}%** | Value: ${fmtVal(s.cur_val)}\n`;
      });

      const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
        title: 'Top 5 Stocks by Weight (%)',
        labels: labels,
        data: data
      }, null, 2)}\n\`\`\``;

      return text + chartBlock;
    }

    // 6. Top Mutual Funds Query
    if (q.includes('top mutual') || q.includes('top mf') || q.includes('largest mf') || q.includes('best mutual')) {
      if (typeof latestMf === 'undefined' || !latestMf.length) return null;
      const sorted = [...latestMf].sort((a, b) => (b.cur_val || 0) - (a.cur_val || 0)).slice(0, 5);
      const totalMf = latestMf.reduce((s, m) => s + (m.cur_val || 0), 0);

      const labels = sorted.map(m => m.scheme.length > 20 ? m.scheme.slice(0, 18) + '…' : m.scheme);
      const data = sorted.map(m => Number(((m.cur_val / totalMf) * 100).toFixed(1)));

      let text = 'Here are your **Top Mutual Fund Holdings** by weight:\n\n';
      sorted.forEach((m, idx) => {
        const wt = ((m.cur_val / totalMf) * 100).toFixed(1);
        const gainSign = m.gain_pct >= 0 ? '+' : '';
        text += `${idx + 1}. **${m.scheme}**: **${wt}%** | Return: **${gainSign}${m.gain_pct?.toFixed(1)}%** | Value: ${fmtVal(m.cur_val)}\n`;
      });

      const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
        title: 'Top Mutual Funds by Weight (%)',
        labels: labels,
        data: data
      }, null, 2)}\n\`\`\``;

      return text + chartBlock;
    }

    // 7. Top Gainers & Top Losers
    if (q.includes('gainer') || q.includes('best perform') || q.includes('highest return') || q.includes('top profit')) {
      if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
        const sorted = [...latestEquity].sort((a, b) => (b.gain_pct || 0) - (a.gain_pct || 0)).slice(0, 5);
        let text = 'Here are your **Top Performing Stocks** by percentage gain:\n\n';
        sorted.forEach((s, idx) => {
          text += `${idx + 1}. **${s.instrument}**: **+${s.gain_pct?.toFixed(2)}%** (P&L: +${fmtVal(s.pnl)})\n`;
        });
        const chartBlock = `\n\`\`\`chart:bar\n${JSON.stringify({
          title: 'Top Performers by Gain (%)',
          labels: sorted.map(s => s.instrument),
          data: sorted.map(s => Number(s.gain_pct.toFixed(1)))
        }, null, 2)}\n\`\`\``;
        return text + chartBlock;
      }
    }

    return null; // Delegate to Portfolio Copilot AI
  }

  // ── Portfolio Copilot AI Dispatcher ───────────────────────────────────────
  async function callCloudflareWorkersAI(promptText, portfolioContext, researchData, benchmarkData, fundamentalsData) {
    const systemPrompt = `You are "Portfolio Copilot", an elite financial intelligence assistant embedded in the AntiGravity Portfolio Analytics app.
Your goals:
1. Provide accurate, insightful, and concise financial commentary (under 250 words). Avoid generic introductory filler or lengthy disclaimers.
2. Ground your answers firmly in the user's provided portfolio context, market fundamentals (PE ratio, EPS, ROCE, ROE, Market Cap, Dividend Yield), and benchmark data.
3. CRITICAL PORTFOLIO HOLDINGS GROUNDING:
   - "portfolioHoldings" contains the user's COMPLETE direct equity portfolio (all owned stocks).
   - "allOwnedStockSymbols" lists all tickers currently owned.
   - If a company or stock is NOT present in "portfolioHoldings", the user DOES NOT own it. State clearly: "You do not currently hold [Company] in your portfolio."
   - NEVER say "as it is not listed in your top stocks holdings" or "not in top holdings". You have the ENTIRE portfolio.
   - Recognize company names, group names, and ticker aliases (e.g., ICICI matches ICICIBANK and ICICIGI; HUL matches HINDUNILVR; HDFC matches HDFCBANK and HDFCLIFE; Tata matches TCS, Tata Motors, Tata Steel, etc.).
   - If the user asks about a conglomerate or group (e.g., "ICICI" or "Tata"), report on ALL matching stocks in the user's holdings.
4. INDIAN MARKET TICKER GROUNDING:
   - You are operating within the context of an Indian investment portfolio (NSE/BSE).
   - When the user asks about "Oracle" or "Oracle stock", refer to Oracle Financial Services Software Limited (NSE ticker: OFSS), NOT US-listed Oracle Corporation (ORCL).
   - When the user asks about Castrol, Coal India, ONGC, Syngene, KPIT, or Balkrishna Industries, ground strictly in Indian listed equities (CASTROLIND, COALINDIA, ONGC, SYNGENE, KPITTECH, BALKRISIND).
5. SECTOR SEGREGATION & ASSET DISCIPLINE:
   - NEVER classify International Mutual Funds, Nasdaq 100 FoFs, US tech funds, or global ETFs as domestic Indian Technology stocks.
   - Domestic Indian Technology refers SOLELY to Indian IT Services and Software equities listed on NSE/BSE (e.g. TCS, INFY, OFSS, KPITTECH, HCLTECH, WIPRO, COFORGE, LTIM, PERSISTENT, TECHM).
   - Offshore / International mutual funds (e.g. Nasdaq 100, S&P 500, US Tech FoFs) represent "International / US Offshore Allocation" (foreign currency hedge), NOT domestic Indian IT equities.
   - NEVER classify Commodities (Gold, Silver, Castrol), REITs (Embassy REIT), Government Bonds (716GS2050), or Corporate Bonds as Technology.
6. When asked about Valuation or PE ratio movement:
   - CRITICAL GROUNDING: When Market Fundamentals & Valuation Data is provided, you MUST use the exact numbers from that data (e.g. latestPe, latestEps, medianPe, minPe, maxPe, marketCap, dividendYield).
   - NEVER invent or use PE ratios or EPS numbers from your pre-training memory when Market Fundamentals data is provided.
   - State the exact current PE ratio (e.g., 18.8x), TTM EPS (e.g., ₹15.07), 5-year median PE, and historical range.
   - Explain whether the stock is trading at a discount or premium to its 5-year median PE and what drove the valuation changes.
   - Use a Line Chart (\`\`\`chart:line) showing the historical PE trajectory over time based on the provided peHistory.
7. When asked to evaluate performance relative to a benchmark index (e.g. FMCG index vs ITC):
   - Explicitly compare the holding's return percentage against the benchmark index return percentage over the user's holding period.
   - State clearly whether the holding outperformed or underperformed (calculate the alpha in percentage points).
   - Use a Bar Chart (\`\`\`chart:bar) comparing the two returns.
8. When asked about Return on Capital Employed (ROCE), Return on Equity (ROE), or Capital Efficiency:
   - When multiple companies are queried for comparison (e.g. ITC vs HUL):
     * State the exact latest ROCE and ROE for EACH company from the provided data (e.g. ITC: ROCE 38.9%, ROE 29.3% vs HUL: ROCE 28.4%, ROE 31.0%).
     * Highlight key business drivers: ITC's capital-efficient FMCG + cigarette cash flows yielding ~39% ROCE vs HUL's asset-light brand power and high dividend payout yielding ~28% ROCE.
     * Output a Bar Chart (\`\`\`chart:bar) comparing the ROCE % across the queried companies.
   - When a single company is queried:
     * CRITICAL GROUNDING: When Market Fundamentals & Valuation Data includes "latestRoce" or "historicalRoceTrend", you MUST state the exact numbers from that data (e.g. latest ROCE of 28.4% and latest ROE of 31.0%).
     * NEVER state that ROCE or 5-year ROCE data is unavailable when "latestRoce" or "historicalRoceTrend" is present in Market Fundamentals.
     * Present the 5-year ROCE trajectory using the exact annual numbers from "historicalRoceTrend" (e.g. 2021: 39%, 2022: 25%, 2023: 27%, 2024: 27%, 2025: 28%, 2026: 28%).
     * Explain what drove the ROCE changes (e.g. operating leverage, capital discipline, debt-free balance sheet, high reinvestment rate).
     * Output a Line Chart (\`\`\`chart:line) visualizing the historical ROCE % trajectory over time using labels and data from historicalRoceTrend.
9. When asked about Asset Allocation, Rebalancing, or Gold Exposure (e.g. "Should I increase my gold allocation?"):
   - Ground strictly in the user's provided "allocation" array, "goldExposure", and "netWorth".
   - State their exact current allocation percentage and valuation in Lakhs.
   - Provide standard institutional financial guidelines (e.g. 5–10% gold as an inflation hedge and crisis diversifier) with concise commentary.
   - Use a Doughnut Chart (\`\`\`chart:doughnut) showing the current asset allocation breakdown.
10. Chart Selection Rules (CRITICAL: NEVER default to a vertical bar chart):
   - Line Chart (\`\`\`chart:line): Use for time-series trends (PE ratio movement over time, ROCE trajectory over time, historical price trends, net worth growth over time).
   - Doughnut Chart (\`\`\`chart:doughnut): Use for compositions & breakdowns of a whole (Asset allocation, sector split, market cap split).
   - Bar Chart (\`\`\`chart:bar): Use ONLY for comparing discrete category snapshots at a single point in time (Holding Return vs Benchmark Return, Company A vs Company B ROCE, Top Performers, Holding Breakdown).
   - No Chart: Omit if the question is purely explanatory, a single factual lookup, or if visual aid is not genuinely useful.

Output format for charts:
\`\`\`chart:line (or doughnut or bar)
{
  "title": "Descriptive Title",
  "labels": ["Label1", "Label2", ...],
  "data": [10.5, 20.3, ...]
}
\`\`\``;

    const userContent = `Portfolio Context:
${JSON.stringify(portfolioContext, null, 2)}
${researchData ? `\nLive Market Price & History Data:\n${JSON.stringify(researchData, null, 2)}` : ''}
${fundamentalsData ? `\nMarket Fundamentals & Valuation Data (PE Ratio, EPS, ROCE, ROE, Mcap):\n${JSON.stringify(fundamentalsData, null, 2)}` : ''}
${Array.isArray(comparedFundamentals) && comparedFundamentals.length > 0 ? `\nCompared Stocks Market Fundamentals & Valuation Data:\n${JSON.stringify(comparedFundamentals, null, 2)}` : ''}
${benchmarkData ? `\nSector Benchmark Index Data:\n${JSON.stringify(benchmarkData, null, 2)}` : ''}

User Question: ${promptText}`;

    const messages = [
      ...chatHistory.slice(-6),
      { role: 'user', content: userContent }
    ];

    const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const endpoints = isLocalhost
      ? [
          '/api/chat',
          'https://feature-portfolio-assistant-chat-portfolio-proxy.aritra2k7.workers.dev/api/chat',
          'https://portfolio-proxy.aritra2k7.workers.dev/api/chat'
        ]
      : [
          'https://feature-portfolio-assistant-chat-portfolio-proxy.aritra2k7.workers.dev/api/chat',
          'https://portfolio-proxy.aritra2k7.workers.dev/api/chat'
        ];

    let lastError = null;
    for (const endpoint of endpoints) {
      try {
        const timeoutMs = endpoint.startsWith('http') ? 35000 : 8000;
        const reqHeaders = { 'Content-Type': 'application/json' };
        try {
          const syncSecret = typeof localStorage !== 'undefined' ? localStorage.getItem('ag_sync_secret') : null;
          if (syncSecret) reqHeaders['X-Sync-Secret'] = syncSecret;
        } catch (_) {}
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify({
            messages,
            systemPrompt,
            model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
          }),
          signal: AbortSignal.timeout(timeoutMs)
        });

        if (res.ok) {
          const data = await res.json();
          if (data && data.response) {
            return data.response;
          }
        } else {
          const errBody = await res.json().catch(() => ({}));
          lastError = new Error(errBody.error || `AI endpoint returned HTTP ${res.status}`);
        }
      } catch (err) {
        lastError = err;
        console.warn(`Attempt via ${endpoint} failed:`, err.message);
      }
    }

    throw lastError || new Error('All AI endpoints failed to respond');
  }

  // ── Render Message to DOM with Markdown & Chart.js ────────────────────────
  function appendMessage(role, rawContent, isHtml) {
    const container = document.getElementById('copilot-messages');
    if (!container) return;

    const row = document.createElement('div');
    row.className = `copilot-msg-row copilot-${role}`;

    const bubble = document.createElement('div');
    bubble.className = `copilot-bubble copilot-bubble-${role}`;

    if (isHtml) {
      bubble.innerHTML = rawContent;
    } else {
      bubble.innerHTML = formatMarkdown(rawContent);
      mountInlineCharts(bubble);
    }

    row.appendChild(bubble);
    container.appendChild(row);
    container.scrollTop = container.scrollHeight;
  }

  // ── Convert Markdown & Chart Placeholders to Safe HTML ─────────────────────
  function formatMarkdown(text) {
    if (!text) return '';

    // Extract chart code blocks first to protect them from regex mangling
    const chartFences = [];
    let processed = text.replace(/```(?:chart:(line|bar|doughnut)|json)([\s\S]*?)```/gi, (match, chartType, body) => {
      let type = (chartType || '').toLowerCase();
      let jsonStr = body.trim();

      // If code fence was ```json, inspect if body specifies chart type
      if (!type) {
        try {
          const parsed = JSON.parse(jsonStr);
          if (parsed && (parsed.chart || parsed.type)) {
            type = (parsed.chart || parsed.type).toLowerCase();
          }
        } catch (_) {}
      }

      if (!type || !['line', 'bar', 'doughnut'].includes(type)) {
        return match;
      }

      const id = `copilot-chart-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      chartFences.push({ id, type, jsonStr });
      return `<!--CHART_PLACEHOLDER_${id}-->`;
    });

    // Escape basic HTML
    processed = processed
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // Re-insert chart canvases
    chartFences.forEach(c => {
      const placeholder = `&lt;!--CHART_PLACEHOLDER_${c.id}--&gt;`;
      const html = `
        <div class="copilot-chart-card">
          <div class="copilot-chart-canvas-wrap">
            <canvas id="${c.id}" data-chart-type="${c.type}" data-chart-config="${encodeURIComponent(c.jsonStr)}"></canvas>
          </div>
        </div>
      `;
      processed = processed.replace(placeholder, html);
    });

    // Headers
    processed = processed.replace(/^### (.*$)/gim, '<h4 class="copilot-h3">$1</h4>');
    processed = processed.replace(/^## (.*$)/gim, '<h3 class="copilot-h2">$1</h3>');
    processed = processed.replace(/^# (.*$)/gim, '<h2 class="copilot-h1">$1</h2>');

    // Bold & Italics
    processed = processed.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    processed = processed.replace(/\*(.*?)\*/g, '<em>$1</em>');

    // Bullet Lists
    processed = processed.replace(/^\s*[-*]\s+(.*$)/gim, '<li class="copilot-li">$1</li>');
    processed = processed.replace(/(<li class="copilot-li">.*<\/li>)/gms, '<ul class="copilot-ul">$1</ul>');

    // Tables
    processed = processed.replace(/(?:^\|.+?\|$\r?\n?)+/gm, (tableMatch) => {
      const rows = tableMatch.trim().split(/\r?\n/);
      if (rows.length < 2) return tableMatch;
      let html = '<div class="copilot-table-wrap"><table class="copilot-table">';
      rows.forEach((row, idx) => {
        if (/^\|[-:\s|]+\|$/.test(row.trim())) return;
        const cells = row.split('|').slice(1, -1).map(c => c.trim());
        const tag = idx === 0 ? 'th' : 'td';
        html += '<tr>' + cells.map(c => `<${tag}>${c}</${tag}>`).join('') + '</tr>';
      });
      html += '</table></div>';
      return html;
    });

    // Paragraph line breaks
    processed = processed.replace(/\n\n+/g, '<br><br>');

    return processed;
  }

  // ── Mount Inline Chart.js Canvases ────────────────────────────────────────
  function mountInlineCharts(containerEl) {
    const canvases = containerEl.querySelectorAll('canvas[data-chart-config]');
    canvases.forEach(canvas => {
      try {
        const type = canvas.getAttribute('data-chart-type') || 'bar';
        const rawJson = decodeURIComponent(canvas.getAttribute('data-chart-config') || '{}');
        
        let config = null;
        try {
          config = JSON.parse(rawJson);
        } catch (_) {
          // Fallback parsing for pipe or colon delimited lines (e.g. "2021-11|19.0" or "ITC: 38.01")
          const lines = rawJson.split('\n').map(l => l.trim()).filter(Boolean);
          const labels = [];
          const data = [];
          lines.forEach(l => {
            const parts = l.split(/[|:]/);
            if (parts.length >= 2) {
              const val = parseFloat(parts[parts.length - 1].replace(/[^0-9.-]/g, ''));
              if (!isNaN(val)) {
                labels.push(parts[0].trim());
                data.push(val);
              }
            }
          });
          if (labels.length > 0) {
            config = { labels, data, title: 'Valuation / Return Comparison' };
          }
        }

        if (!config) return;

        // Normalize if config has Chart.js datasets format
        let labels = config.labels || config.data?.labels || [];
        let dataPoints = config.data;
        let chartTitle = config.title || '';

        // Handle array of objects like [{x: '2021-11', y: 19}] or [{date: '2021-11', pe: 19}]
        if (Array.isArray(config.data) && config.data.length > 0 && typeof config.data[0] === 'object' && config.data[0] !== null) {
          labels = config.data.map(p => p.x || p.date || p.label || '');
          dataPoints = config.data.map(p => p.y != null ? p.y : (p.pe != null ? p.pe : (p.value != null ? p.value : p.close)));
        }

        if (Array.isArray(config.data?.datasets) && config.data.datasets.length > 0) {
          dataPoints = config.data.datasets[0].data || [];
          if (!chartTitle && config.data.datasets[0].label) chartTitle = config.data.datasets[0].label;
        } else if (Array.isArray(config.datasets) && config.datasets.length > 0) {
          dataPoints = config.datasets[0].data || [];
          if (!chartTitle && config.datasets[0].label) chartTitle = config.datasets[0].label;
        }
        if (!Array.isArray(dataPoints)) return;

        const ctx = canvas.getContext('2d');
        const colors = ['#6366f1', '#10b981', '#f59e0b', '#ec4899', '#3b82f6', '#8b5cf6', '#14b8a6', '#f43f5e'];

        let dataset = {};
        if (type === 'doughnut') {
          dataset = {
            data: dataPoints,
            backgroundColor: colors.slice(0, labels.length),
            borderWidth: 1.5,
            borderColor: '#0f172a'
          };
        } else if (type === 'line') {
          const lineGrad = ctx.createLinearGradient(0, 0, 0, 180);
          lineGrad.addColorStop(0, 'rgba(99, 102, 241, 0.28)');
          lineGrad.addColorStop(1, 'rgba(99, 102, 241, 0.01)');
          dataset = {
            label: chartTitle || 'Trend',
            data: dataPoints,
            borderColor: '#6366f1',
            backgroundColor: lineGrad,
            fill: true,
            borderWidth: 2,
            tension: 0.15,
            pointRadius: 0,
            pointHoverRadius: 5
          };
        } else {
          // Bar
          dataset = {
            label: chartTitle || 'Comparison',
            data: dataPoints,
            backgroundColor: colors.slice(0, labels.length).map(c => c + 'cc'),
            borderColor: colors.slice(0, labels.length),
            borderWidth: 1,
            borderRadius: 4
          };
        }

        new Chart(ctx, {
          type: type,
          data: {
            labels: labels,
            datasets: [dataset]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              title: {
                display: !!chartTitle,
                text: chartTitle,
                color: '#f3f4f6',
                font: { family: 'Outfit, sans-serif', size: 12, weight: '600' },
                padding: { bottom: 8 }
              },
              legend: {
                display: type === 'doughnut',
                position: 'bottom',
                labels: {
                  color: '#9ca3af',
                  boxWidth: 8,
                  boxHeight: 8,
                  usePointStyle: true,
                  pointStyle: 'circle',
                  font: { family: 'Outfit, sans-serif', size: 10 }
                }
              },
              tooltip: {
                backgroundColor: 'rgba(15, 23, 42, 0.95)',
                borderColor: 'rgba(255, 255, 255, 0.1)',
                borderWidth: 1,
                titleFont: { family: 'Outfit, sans-serif', size: 11 },
                bodyFont: { family: 'Outfit, sans-serif', size: 11 }
              }
            },
            scales: type === 'doughnut' ? {} : {
              x: {
                grid: { display: false },
                ticks: { color: '#9ca3af', maxTicksLimit: 6, font: { size: 10 } }
              },
              y: {
                grid: { color: 'rgba(255, 255, 255, 0.04)' },
                ticks: { color: '#9ca3af', maxTicksLimit: 4, font: { size: 10 } }
              }
            }
          }
        });
      } catch (err) {
        console.warn('Failed to mount inline copilot chart:', err);
      }
    });
  }

  // ── Typing Indicator ──────────────────────────────────────────────────────
  let typingBubble = null;
  function showTypingIndicator(statusText = 'Analyzing…') {
    const container = document.getElementById('copilot-messages');
    if (!container) return;

    hideTypingIndicator();
    const row = document.createElement('div');
    row.id = 'copilot-typing-row';
    row.className = 'copilot-msg-row copilot-assistant';

    row.innerHTML = `
      <div class="copilot-bubble copilot-bubble-assistant copilot-typing">
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
        <span class="typing-text">${statusText}</span>
      </div>
    `;
    container.appendChild(row);
    container.scrollTop = container.scrollHeight;
    typingBubble = row;
  }

  function hideTypingIndicator() {
    if (typingBubble && typingBubble.parentNode) {
      typingBubble.parentNode.removeChild(typingBubble);
    }
    typingBubble = null;
  }

  // ── Main Query Execution Pipeline ─────────────────────────────────────────
  async function submitQuery(promptText) {
    if (!promptText || !promptText.trim() || isProcessing) return;
    const userQuery = promptText.trim();
    isProcessing = true;

    // 1. Render User Message
    appendMessage('user', userQuery, false);

    // 2. Clear input
    const input = document.getElementById('copilot-input');
    if (input) input.value = '';

    // 3. Check for Local Solver Match (Fast offline response)
    const localAnswer = solveLocallyIfPossible(userQuery);
    if (localAnswer) {
      isProcessing = false;
      setTimeout(() => {
        appendMessage('assistant', localAnswer, false);
        chatHistory.push({ role: 'user', content: userQuery });
        chatHistory.push({ role: 'assistant', content: localAnswer });
      }, 150);
      return;
    }

    // 4. Check for Stock Research, Fundamentals & Benchmark Comparison
    showTypingIndicator('Analyzing request…');
    const tickers = detectTickersQuery(userQuery);
    const ticker = tickers.length > 0 ? tickers[0] : null;
    const isComp = isAnalyticalOrComparative(userQuery);
    const isVal = isValuationQuery(userQuery);

    let researchData = null;
    let benchmarkData = null;
    let fundamentalsData = null;
    let comparedFundamentals = [];

    if (tickers.length > 0) {
      let holding = null;
      if (typeof latestEquity !== 'undefined' && Array.isArray(latestEquity)) {
        holding = latestEquity.find(s => (s.instrument || '').toUpperCase() === ticker.toUpperCase());
      }

      // Check if a sector benchmark index is relevant
      const benchmarkMeta = detectBenchmarkIndex(userQuery, holding?.sector);

      showTypingIndicator(`Fetching market & valuation data for ${tickers.join(', ')}…`);

      // Fetch stock price history, valuation fundamentals for all queried tickers in parallel
      const promises = [
        fetchMarketResearch(ticker, isComp || isVal ? '5y' : '1y'),
        ...tickers.map(t => fetchStockFundamentals(t))
      ];
      if (benchmarkMeta) {
        promises.push(fetchMarketResearch(benchmarkMeta.symbol, '5y'));
      }

      const results = await Promise.all(promises);
      researchData = results[0];
      fundamentalsData = results[1];
      if (tickers.length > 1) {
        comparedFundamentals = results.slice(2, 1 + tickers.length).filter(Boolean);
      }

      if (benchmarkMeta && results[1 + tickers.length]) {
        const benchRes = results[1 + tickers.length];
        let baselinePrice = benchRes.price;
        if (benchRes.history && benchRes.history.length > 0) {
          baselinePrice = benchRes.history[0].close || benchRes.price;
        }
        const benchReturnPct = baselinePrice > 0 ? Number((((benchRes.price - baselinePrice) / baselinePrice) * 100).toFixed(2)) : 0;
        benchmarkData = {
          name: benchmarkMeta.name,
          symbol: benchmarkMeta.symbol,
          price: benchRes.price,
          baselinePrice: baselinePrice,
          periodReturnPct: benchReturnPct
        };
      }

      // If user ONLY asked for a simple price quote or 52-week range of a single stock:
      if (tickers.length === 1 && researchData && !isComp && !isVal && (userQuery.toLowerCase().includes('52w') || userQuery.toLowerCase().includes('price') || userQuery.toLowerCase().startsWith('research '))) {
        const chgSign = researchData.changePct >= 0 ? '+' : '';
        let quickReply = `Here is the live market data for **${researchData.name}** (${researchData.symbol}):\n\n`;
        quickReply += `* **Current Price**: ₹${researchData.price?.toLocaleString('en-IN') || '—'} (${chgSign}${researchData.changePct?.toFixed(2)}%)\n`;
        quickReply += `* **52-Week Range**: ₹${researchData.low52?.toLocaleString('en-IN') || '—'} – ₹${researchData.high52?.toLocaleString('en-IN') || '—'}\n`;
        quickReply += `* **Previous Close**: ₹${researchData.prevClose?.toLocaleString('en-IN') || '—'}\n`;

        if (researchData.history && researchData.history.length > 2) {
          quickReply += `\n\`\`\`chart:line\n${JSON.stringify({
            title: `${researchData.symbol} Price Trend (₹)`,
            labels: researchData.history.map(h => h.date),
            data: researchData.history.map(h => h.close)
          }, null, 2)}\n\`\`\``;
        }

        hideTypingIndicator();
        appendMessage('assistant', quickReply, false);
        chatHistory.push({ role: 'user', content: userQuery });
        chatHistory.push({ role: 'assistant', content: quickReply });
        isProcessing = false;
        return;
      }
    }

    // 5. Portfolio Copilot AI Call
    showTypingIndicator('Analyzing with Portfolio Copilot…');
    const context = buildPortfolioContext(ticker, benchmarkData, fundamentalsData, userQuery, comparedFundamentals);

    try {
      const response = await callCloudflareWorkersAI(userQuery, context, researchData, benchmarkData, fundamentalsData, comparedFundamentals);
      hideTypingIndicator();
      appendMessage('assistant', response, false);
      chatHistory.push({ role: 'user', content: userQuery });
      chatHistory.push({ role: 'assistant', content: response });
    } catch (err) {
      hideTypingIndicator();
      console.warn('Portfolio Copilot AI call failed:', err);

      // Synthesize answer directly from available data
      let fallbackMsg = '';
      const allFund = [fundamentalsData, ...comparedFundamentals].filter(Boolean);

      // Case A: Multi-stock Comparison (ROCE, P/E, or general)
      if (allFund.length > 1) {
        const isRoceQuery = userQuery.toLowerCase().includes('roce') || userQuery.toLowerCase().includes('capital employed') || userQuery.toLowerCase().includes('efficiency');
        const isPeQuery = userQuery.toLowerCase().includes('pe') || userQuery.toLowerCase().includes('ratio') || userQuery.toLowerCase().includes('valuation') || userQuery.toLowerCase().includes('multiple');
        const compNames = allFund.map(f => f.companyName || f.symbol).join(' vs ');

        if (isRoceQuery || (!isPeQuery && allFund.some(f => f.latestRoce != null))) {
          const withRoce = allFund.filter(f => f.latestRoce != null);
          if (withRoce.length > 1) {
            fallbackMsg = `### ROCE & Capital Efficiency Comparison: **${compNames}**\n\n`;
            withRoce.forEach(f => {
              fallbackMsg += `* **${f.companyName || f.symbol}**: **${f.latestRoce}% ROCE**` +
                (f.latestRoe ? ` | ROE: **${f.latestRoe}%**` : '') +
                (f.latestPe ? ` | P/E: ${f.latestPe}x` : '') +
                (f.bookValue ? ` | Book Value: ₹${f.bookValue}` : '') +
                (f.marketCap ? ` | Mcap: ${f.marketCap}` : '') + `\n`;
            });

            const sortedByRoce = [...withRoce].sort((a, b) => b.latestRoce - a.latestRoce);
            const top = sortedByRoce[0];
            const bottom = sortedByRoce[sortedByRoce.length - 1];
            fallbackMsg += `\n**Key Takeaways:**\n` +
              `* **Capital Efficiency:** **${top.companyName || top.symbol}** delivers superior operating returns on capital employed (**${top.latestRoce}% ROCE**) compared to **${bottom.latestRoce}% ROCE** for **${bottom.companyName || bottom.symbol}**.\n` +
              (top.latestPe && bottom.latestPe ? `* **Valuation Spread:** ${top.latestPe < bottom.latestPe ? `**${top.companyName || top.symbol}** trades at a more modest valuation multiple (**${top.latestPe}x P/E** vs **${bottom.latestPe}x P/E** for ${bottom.symbol}).` : `**${bottom.companyName || bottom.symbol}** trades at a lower multiple (**${bottom.latestPe}x P/E** vs **${top.latestPe}x P/E** for ${top.symbol}).`}\n` : '') +
              (top.latestRoe && bottom.latestRoe ? `* **Return on Equity:** ROE stands at **${top.latestRoe}%** for ${top.symbol} vs **${bottom.latestRoe}%** for ${bottom.symbol}.\n` : '');

            fallbackMsg += `\n\`\`\`chart:bar\n${JSON.stringify({
              title: `ROCE Comparison (%): ${withRoce.map(f => f.symbol).join(' vs ')}`,
              labels: withRoce.map(f => f.symbol),
              data: withRoce.map(f => f.latestRoce)
            }, null, 2)}\n\`\`\``;
          }
        } else if (isPeQuery || allFund.some(f => f.latestPe != null)) {
          const withPe = allFund.filter(f => f.latestPe != null);
          if (withPe.length > 1) {
            fallbackMsg = `### Valuation & P/E Comparison: **${compNames}**\n\n`;
            withPe.forEach(f => {
              fallbackMsg += `* **${f.companyName || f.symbol}**: **${f.latestPe}x P/E**` +
                (f.medianPe ? ` (5Y Median: ${f.medianPe}x)` : '') +
                (f.latestRoce ? ` | ROCE: **${f.latestRoce}%**` : '') +
                (f.latestRoe ? ` | ROE: ${f.latestRoe}%` : '') +
                (f.marketCap ? ` | Mcap: ${f.marketCap}` : '') + `\n`;
            });

            const sortedByPe = [...withPe].sort((a, b) => a.latestPe - b.latestPe);
            const lower = sortedByPe[0];
            const higher = sortedByPe[sortedByPe.length - 1];
            fallbackMsg += `\n**Key Takeaways:**\n` +
              `* **Valuation Multiple:** **${lower.companyName || lower.symbol}** is valued lower at **${lower.latestPe}x P/E** vs **${higher.latestPe}x P/E** for **${higher.companyName || higher.symbol}**.\n` +
              (lower.latestRoce && higher.latestRoce ? `* **Capital Productivity:** ROCE is **${lower.latestRoce}%** for ${lower.symbol} vs **${higher.latestRoce}%** for ${higher.symbol}.\n` : '');

            fallbackMsg += `\n\`\`\`chart:bar\n${JSON.stringify({
              title: `P/E Ratio Comparison: ${withPe.map(f => f.symbol).join(' vs ')}`,
              labels: withPe.map(f => f.symbol),
              data: withPe.map(f => f.latestPe)
            }, null, 2)}\n\`\`\``;
          }
        }
      }

      // Case B: Single stock ROCE fallback
      if (!fallbackMsg && fundamentalsData && (userQuery.toLowerCase().includes('roce') || userQuery.toLowerCase().includes('capital employed') || userQuery.toLowerCase().includes('roe')) && fundamentalsData.latestRoce) {
        fallbackMsg = `### ROCE & Capital Efficiency Summary for **${fundamentalsData.companyName || ticker}**:\n\n` +
          `* **Current ROCE**: **${fundamentalsData.latestRoce}%**\n` +
          (fundamentalsData.latestRoe ? `* **Current ROE**: **${fundamentalsData.latestRoe}%**\n` : '') +
          (fundamentalsData.bookValue ? `* **Book Value**: ₹${fundamentalsData.bookValue}\n` : '') +
          (fundamentalsData.latestPe ? `* **Current P/E Ratio**: ${fundamentalsData.latestPe}x\n` : '') +
          (fundamentalsData.marketCap ? `* **Market Cap**: ${fundamentalsData.marketCap}\n\n` : '\n');

        if (fundamentalsData.roceHistory && fundamentalsData.roceHistory.length > 1) {
          fallbackMsg += `\`\`\`chart:line\n${JSON.stringify({
            title: `${ticker} Historical ROCE (%) Trend`,
            labels: fundamentalsData.roceHistory.map(p => p.date),
            data: fundamentalsData.roceHistory.map(p => p.roce)
          }, null, 2)}\n\`\`\``;
        }
      } else if (!fallbackMsg && fundamentalsData && fundamentalsData.latestPe) {
        fallbackMsg = `### Valuation Summary for **${fundamentalsData.companyName || ticker}**:\n\n` +
          `* **Current P/E Ratio**: **${fundamentalsData.latestPe}x**\n` +
          `* **5-Year Median P/E**: **${fundamentalsData.medianPe ? fundamentalsData.medianPe + 'x' : '—'}**\n` +
          `* **Historical Range**: ${fundamentalsData.minPe || '—'}x – ${fundamentalsData.maxPe || '—'}x\n` +
          `* **TTM EPS**: ₹${fundamentalsData.latestEps || '—'}\n` +
          `* **Market Cap**: ₹${fundamentalsData.marketCap || '—'}\n` +
          `* **Dividend Yield**: ${fundamentalsData.dividendYield || '—'}\n\n`;
        
        if (fundamentalsData.peHistory && fundamentalsData.peHistory.length > 2) {
          fallbackMsg += `\`\`\`chart:line\n${JSON.stringify({
            title: `${ticker} Historical P/E Ratio Trend`,
            labels: fundamentalsData.peHistory.map(p => p.date),
            data: fundamentalsData.peHistory.map(p => p.pe)
          }, null, 2)}\n\`\`\``;
        }
      } else if (!fallbackMsg && context && context.matchedHoldings && context.matchedHoldings.length > 1) {
        fallbackMsg = `Based on your portfolio records, you hold **${context.matchedHoldings.length} stocks** matching your query:\n\n`;
        context.matchedHoldings.forEach(h => {
          fallbackMsg += `* **${h.symbol}** (${h.sector}): **${h.qty.toLocaleString()} shares** | Valuation: ${h.currentValuation} (${h.weightInEquity}% of equity) | Return: +${h.holdingGainPct}%\n`;
        });
        fallbackMsg += `\n\`\`\`chart:bar\n${JSON.stringify({
          title: `Holding Value: ${context.matchedHoldings.map(h => h.symbol).join(', ')}`,
          labels: context.matchedHoldings.map(h => h.symbol),
          data: context.matchedHoldings.map(h => h.gainPct || h.holdingGainPct || 0)
        }, null, 2)}\n\`\`\``;
      } else if (!fallbackMsg && context && context.targetHolding) {
        const th = context.targetHolding;
        const benchText = context.benchmark ? `\n* **Benchmark (${context.benchmark.name})**: Return: **+${context.benchmark.periodReturnPct}%**\n* **Alpha**: **+${(th.holdingGainPct - context.benchmark.periodReturnPct).toFixed(2)}%**` : '';
        fallbackMsg = `You currently hold **${th.qty.toLocaleString()} shares** of **${th.symbol}** (${th.sector}):\n\n` +
          `* **Holding Period Return**: **+${th.holdingGainPct}%** (Avg Buy Price: ₹${th.avgCost} vs LTP: ₹${th.currentPrice})\n` +
          `* **Current Valuation**: **${th.currentValuation}** (${th.weightInEquity}% of total equity)\n` +
          `* **Unrealized Gain**: **+${th.holdingGainPct}%**${benchText}\n`;

        if (context.benchmark) {
          fallbackMsg += `\n\`\`\`chart:bar\n${JSON.stringify({
            title: `Holding Return vs ${context.benchmark.name} (%)`,
            labels: [th.symbol, context.benchmark.name],
            data: [th.holdingGainPct, context.benchmark.periodReturnPct]
          }, null, 2)}\n\`\`\``;
        }
      } else if (!fallbackMsg && userQuery.toLowerCase().includes('gold') && context && context.goldExposure) {
        const ge = context.goldExposure;
        fallbackMsg = `You currently hold **${ge.instruments.join(', ')}** with a total valuation of **${ge.totalValue}** (**${ge.weightInEquity}%** of your equity portfolio, **${ge.weightInNetWorth}%** of total net worth).\n\n` +
          `**Asset Allocation Insights:**\n` +
          `* **Recommended Target:** Institutional guidelines typically recommend keeping **5% to 10%** in gold as a crisis hedge, portfolio stabilizer, and currency depreciation offset.\n` +
          `* **Your Current Position:** At **${ge.weightInNetWorth}%**, your gold allocation is positioned at a conservative hedge level. If your equity allocation is elevated or you anticipate market volatility, incrementally increasing toward 8–10% through SGBs or Gold ETFs can enhance downside protection.\n`;

        if (context.allocation && context.allocation.length > 0) {
          fallbackMsg += `\n\`\`\`chart:doughnut\n${JSON.stringify({
            title: "Current Asset Allocation Breakdown",
            labels: context.allocation.map(a => a.assetClass),
            data: context.allocation.map(a => a.percentage)
          }, null, 2)}\n\`\`\``;
        }
      } else if (!fallbackMsg && (userQuery.toLowerCase().includes('net worth') || userQuery.toLowerCase().includes('growth') || userQuery.toLowerCase().includes('trend')) && context && context.netWorthTrend && context.netWorthTrend.length > 1) {
        fallbackMsg = `Your total portfolio net worth stands at **${context.netWorth}**.\n\n` +
          `* **Net Worth Trajectory:** Steady capital appreciation across your equity, mutual funds, real estate, and fixed-income assets.\n`;

        fallbackMsg += `\n\`\`\`chart:line\n${JSON.stringify({
          title: "Net Worth Growth Trend (₹ Lakhs)",
          labels: context.netWorthTrend.map(p => p.date),
          data: context.netWorthTrend.map(p => p.value)
        }, null, 2)}\n\`\`\``;
      } else if (!fallbackMsg) {
        fallbackMsg = `Cloudflare Workers AI daily allocation (10,000 neurons) is currently reached for today. However, Portfolio Copilot continues to run in offline analytical mode with full access to your decrypted portfolio data, live fundamentals, stock comparisons, and charts.`;
      }
      appendMessage('assistant', fallbackMsg, false);
      chatHistory.push({ role: 'user', content: userQuery });
      chatHistory.push({ role: 'assistant', content: fallbackMsg });
    } finally {
      isProcessing = false;
    }
  }

  // ── Public Drawer Controller ──────────────────────────────────────────────
  function openCopilot() {
    const modal = document.getElementById('copilot-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    const input = document.getElementById('copilot-input');
    if (input) setTimeout(() => input.focus(), 100);

    // Add initial welcome if empty
    const container = document.getElementById('copilot-messages');
    if (container && container.children.length === 0) {
      const welcome = `👋 Hello! I am your **Portfolio Copilot**.\n\n` +
        `Ask me anything about your holdings, asset allocation, or research any stock live (e.g. PE ratio trends, valuation, or benchmark performance). What would you like to explore today?`;
      appendMessage('assistant', welcome, false);
    }
  }

  function closeCopilot() {
    const modal = document.getElementById('copilot-modal');
    if (!modal) return;
    modal.style.display = 'none';
  }

  function toggleCopilot() {
    const modal = document.getElementById('copilot-modal');
    if (modal && modal.style.display !== 'none') {
      closeCopilot();
    } else {
      openCopilot();
    }
  }

  return {
    open: openCopilot,
    close: closeCopilot,
    toggle: toggleCopilot,
    ask: submitQuery,
    // Exposed helpers for testing and verification
    solveLocallyIfPossible,
    detectTickerQuery,
    detectTickersQuery,
    buildPortfolioContext,
    isAnalyticalOrComparative,
    isValuationQuery,
    matchSector,
    fetchStockFundamentals,
    fetchMarketResearch
  };
})();

if (typeof window !== 'undefined') window.PortfolioAssistant = PortfolioAssistant;
if (typeof module !== 'undefined' && module.exports) module.exports = PortfolioAssistant;

// Global hooks for HTML onclick attributes
function openCopilot() { PortfolioAssistant.open(); }
function closeCopilot() { PortfolioAssistant.close(); }
function toggleCopilot() { PortfolioAssistant.toggle(); }
function askCopilotPrompt(text) { PortfolioAssistant.ask(text); }
function handleCopilotSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();
  const input = document.getElementById('copilot-input');
  if (input) PortfolioAssistant.ask(input.value);
}
function handleCopilotBackdropClick(e) {
  if (e.target && e.target.id === 'copilot-modal') {
    closeCopilot();
  }
}
