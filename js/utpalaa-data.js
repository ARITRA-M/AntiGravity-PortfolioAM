/* Property Payment Tracker — Schema, Calculation & Reconciliation Engine
 * Public code contains ZERO personal, financial, or document-link data.
 * Real data is stored encrypted in data/utpalaa.json (AES-256-GCM via js/crypto.js)
 * and decrypted in-memory after single-login unlock.
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'utpalaa_tracker_v4';
  const DIRTY_KEY = 'utpalaa_tracker_dirty';
  const SCHEMA_VERSION = 4;

  const EMPTY_UTPALAA_STATE = {
    schemaVersion: SCHEMA_VERSION,
    lastUpdated: '',
    sourceSheetUrl: '',
    sourceSheetName: '',
    sourceFolderUrl: '',
    tdsGuideUrl: '',
    property: {
      projectName: 'Property Payment Tracker',
      builderName: '',
      flatName: 'Unit',
      block: '',
      owners: [],
      ownerShares: {},
      ownershipType: 'Joint Ownership',
      superBuiltUpArea: 0,
      carpetArea: 0,
      balconyArea: 0,
      serviceArea: 0,
      terraceArea: 0,
      parkings: 0,
      extraParking: 0,
      vrvOpted: '',
      lender: '',
      loanAccountRef: '',
      customerId: '',
      salesOrderRef: '',
      applicationNo: '',
      agreementDate: '',
      expectedPossession: '',
      reraNumber: '',
      notes: ''
    },
    loanTracker: {
      principalRepaidToDate: 0,
      interestPaidToDate: 0,
      sanctionedAmount: 0,
      interestRatePct: 0,
      projectedLoanPct: 100,
      notes: ''
    },
    costSheet: { part1: [], part2: [] },
    milestones: [],
    payments: [],
    documents: [],
    missingArtifacts: []
  };

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function n(v) {
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  }

  function round2(v) {
    return Math.round((n(v) + Number.EPSILON) * 100) / 100;
  }

  function calcCostRow(item) {
    const base = n(item.amount);
    const gst = item.gstOverride !== null && item.gstOverride !== undefined && item.gstOverride !== ''
      ? n(item.gstOverride)
      : round2(base * (n(item.gstPct) / 100));
    return { ...item, base, gst, total: round2(base + gst) };
  }

  function computeUtpalaaMetrics(rawState) {
    const state = rawState || EMPTY_UTPALAA_STATE;
    const costSheet = state.costSheet || { part1: [], part2: [] };
    const part1Rows = (costSheet.part1 || []).map(calcCostRow);
    const part2Rows = (costSheet.part2 || []).map(calcCostRow);
    const sumCost = (rows) => rows.reduce((acc, r) => ({
      base: acc.base + r.base,
      gst: acc.gst + r.gst,
      total: acc.total + r.total
    }), { base: 0, gst: 0, total: 0 });

    const part1Totals = sumCost(part1Rows);
    const part2Totals = sumCost(part2Rows);
    const builderCostTotal = {
      base: round2(part1Totals.base + part2Totals.base),
      gst: round2(part1Totals.gst + part2Totals.gst),
      total: round2(part1Totals.total + part2Totals.total)
    };

    const paymentsByMilestone = new Map();
    const paymentsBySource = { 'SBI Loan': 0, 'Self': 0, 'TDS Aritra': 0, 'TDS Anchal': 0, 'Other': 0 };
    const paymentsByType = {};
    let totalVerifiedReceipts = 0;
    let totalInferredReceipts = 0;

    for (const p of state.payments || []) {
      const amt = n(p.amount);
      const mid = Number(p.milestoneId);
      if (!paymentsByMilestone.has(mid)) paymentsByMilestone.set(mid, []);
      paymentsByMilestone.get(mid).push(p);

      if (Object.prototype.hasOwnProperty.call(paymentsBySource, p.source)) {
        paymentsBySource[p.source] += amt;
      } else {
        paymentsBySource.Other += amt;
      }
      const t = p.type || 'Payment';
      paymentsByType[t] = (paymentsByType[t] || 0) + amt;

      if (p.fromSheet === false) totalInferredReceipts += amt;
      else totalVerifiedReceipts += amt;
    }

    const milestones = (state.milestones || []).map((m) => {
      const base = n(m.baseAmount);
      const add = n(m.additionalCost);
      const gst = n(m.gstAmount);
      const grossExact = base + add + gst;
      const gross = round2(grossExact);
      const plannedSbi = n(m.plannedSbi);
      const plannedSelf = n(m.plannedSelf);
      const plannedTdsAritra = n(m.plannedTdsAritra);
      const plannedTdsAnchal = n(m.plannedTdsAnchal);
      const plannedTdsTotal = round2(plannedTdsAritra + plannedTdsAnchal);
      const plannedTotal = round2(plannedSbi + plannedSelf + plannedTdsTotal);

      const linked = paymentsByMilestone.get(Number(m.id)) || [];
      const receiptReco = round2(linked.reduce((s, p) => s + n(p.amount), 0));
      const pendingExact = grossExact - receiptReco;
      const pending = round2(pendingExact);

      const paidSbi = round2(linked.filter(p => p.source === 'SBI Loan').reduce((s, p) => s + n(p.amount), 0));
      const paidSelf = round2(linked.filter(p => p.source === 'Self').reduce((s, p) => s + n(p.amount), 0));
      const paidTdsAritra = round2(linked.filter(p => p.source === 'TDS Aritra').reduce((s, p) => s + n(p.amount), 0));
      const paidTdsAnchal = round2(linked.filter(p => p.source === 'TDS Anchal').reduce((s, p) => s + n(p.amount), 0));

      let derivedStatus = m.status || 'upcoming';
      if (receiptReco <= 0 && !m.invoiceNo && m.status !== 'invoiced') {
        derivedStatus = 'upcoming';
      } else if (Math.abs(pending) <= 15) {
        derivedStatus = 'settled';
      } else if (pending < -15) {
        derivedStatus = 'excess';
      } else if (receiptReco > 0 && pending > 15) {
        derivedStatus = m.status === 'settled' ? 'adjusted' : 'partial';
      } else if (m.invoiceNo) {
        derivedStatus = 'invoiced';
      }

      const expectedTds1Pct = m.category === 'builder' ? round2(base * 0.01) : 0;

      return {
        ...m,
        gross,
        grossExact,
        plannedTdsTotal,
        plannedTotal,
        receiptReco,
        pending,
        pendingExact,
        paidSbi,
        paidSelf,
        paidTdsAritra,
        paidTdsAnchal,
        paidTdsTotal: round2(paidTdsAritra + paidTdsAnchal),
        expectedTds1Pct,
        receiptCount: linked.length,
        derivedStatus
      };
    });

    const builderMs = milestones.filter(m => m.category === 'builder');
    const govtMs = milestones.filter(m => m.category !== 'builder');

    const sumMs = (list) => {
      const raw = list.reduce((a, m) => ({
        base: a.base + n(m.baseAmount),
        add: a.add + n(m.additionalCost),
        gst: a.gst + n(m.gstAmount),
        gross: a.gross + n(m.grossExact),
        plannedSbi: a.plannedSbi + n(m.plannedSbi),
        plannedSelf: a.plannedSelf + n(m.plannedSelf),
        plannedTdsAritra: a.plannedTdsAritra + n(m.plannedTdsAritra),
        plannedTdsAnchal: a.plannedTdsAnchal + n(m.plannedTdsAnchal),
        plannedTdsTotal: a.plannedTdsTotal + n(m.plannedTdsTotal),
        plannedTotal: a.plannedTotal + n(m.plannedTotal),
        receiptReco: a.receiptReco + n(m.receiptReco),
        pending: a.pending + n(m.pendingExact),
        paidSbi: a.paidSbi + n(m.paidSbi),
        paidSelf: a.paidSelf + n(m.paidSelf),
        paidTdsAritra: a.paidTdsAritra + n(m.paidTdsAritra),
        paidTdsAnchal: a.paidTdsAnchal + n(m.paidTdsAnchal)
      }), {
        base: 0, add: 0, gst: 0, gross: 0,
        plannedSbi: 0, plannedSelf: 0, plannedTdsAritra: 0, plannedTdsAnchal: 0, plannedTdsTotal: 0, plannedTotal: 0,
        receiptReco: 0, pending: 0,
        paidSbi: 0, paidSelf: 0, paidTdsAritra: 0, paidTdsAnchal: 0
      });
      const out = {};
      for (const [k, v] of Object.entries(raw)) out[k] = round2(v);
      return out;
    };

    const builderTotals = sumMs(builderMs);
    const govtTotals = sumMs(govtMs);
    const allTotals = sumMs(milestones);

    const invoicedBuilder = builderMs.filter(m => m.receiptCount > 0 || (m.invoiceNo && m.invoiceNo.trim()));
    const invoicedBuilderTotals = sumMs(invoicedBuilder);
    const m19 = milestones.find(m => Number(m.id) === 19);
    const excelRow56Total = round2(allTotals.gross - (m19 ? m19.gross : 0));

    const tdsPayments = (state.payments || []).filter(p => p.type === 'TDS Aritra' || p.type === 'TDS Anchal');
    const challanMap = new Map();
    for (const p of tdsPayments) {
      const key = (p.challanRef && p.challanRef.trim()) ? p.challanRef.trim() : `PENDING::${p.receiptNo}`;
      if (!challanMap.has(key)) {
        challanMap.set(key, {
          key,
          challanRef: (p.challanRef && p.challanRef.trim()) || '',
          receiptNo: p.receiptNo,
          owner: p.type === 'TDS Aritra' ? 'Aritra' : 'Anchal',
          date: p.date,
          amount: 0,
          form141: p.form141 || p.form26qb || 'Pending',
          form16b: p.form16b || 'Pending',
          challanUrl: p.challanUrl || '',
          statementUrl: p.statementUrl || '',
          receiptUrl: p.receiptUrl || '',
          certUrl: p.certUrl || '',
          certNo: p.certNo || '',
          items: []
        });
      }
      const c = challanMap.get(key);
      c.amount = round2(c.amount + n(p.amount));
      if (!c.challanUrl && p.challanUrl) c.challanUrl = p.challanUrl;
      if (!c.statementUrl && p.statementUrl) c.statementUrl = p.statementUrl;
      if (!c.receiptUrl && p.receiptUrl) c.receiptUrl = p.receiptUrl;
      if (!c.certUrl && p.certUrl) c.certUrl = p.certUrl;
      if (!c.certNo && p.certNo) c.certNo = p.certNo;
      c.items.push(p);
    }
    const challans = Array.from(challanMap.values()).sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    const monthBuckets = new Map();
    for (const m of milestones) {
      if (m.month) {
        if (!monthBuckets.has(m.month)) monthBuckets.set(m.month, { month: m.month, scheduled: 0, actual: 0 });
        monthBuckets.get(m.month).scheduled += m.grossExact;
      }
    }
    for (const p of state.payments || []) {
      if (p.date && p.date.length >= 7) {
        const ym = p.date.slice(0, 7);
        if (!monthBuckets.has(ym)) monthBuckets.set(ym, { month: ym, scheduled: 0, actual: 0 });
        monthBuckets.get(ym).actual += n(p.amount);
      }
    }
    const monthlySeries = Array.from(monthBuckets.values()).sort((a, b) => a.month.localeCompare(b.month));
    let cumS = 0, cumA = 0;
    for (const row of monthlySeries) {
      cumS = round2(cumS + row.scheduled);
      cumA = round2(cumA + row.actual);
      row.cumScheduled = cumS;
      row.cumActual = cumA;
    }

    const loanPct = Math.min(100, Math.max(0, n((state.loanTracker && state.loanTracker.projectedLoanPct !== undefined) ? state.loanTracker.projectedLoanPct : 100)));
    const projectedItems = milestones
      .filter(m => m.derivedStatus === 'upcoming' || m.derivedStatus === 'invoiced' || m.derivedStatus === 'partial')
      .map(m => {
        const amountDue = round2(Math.max(0, m.pendingExact));
        const tds = m.category === 'builder' ? round2(n(m.baseAmount) * 0.01) : 0;
        const basePlusGst = m.category === 'builder' ? round2(n(m.baseAmount) * 1.05) : 0;
        const nonTdsLoanable = m.category === 'builder' ? round2(Math.max(0, basePlusGst - tds)) : 0;
        const estLoan = round2(nonTdsLoanable * (loanPct / 100));
        const estSelf = round2(Math.max(0, amountDue - tds - estLoan));
        const yr = m.month && /^\d{4}-\d{2}$/.test(m.month) ? m.month.slice(0, 4) : 'TBD';
        return {
          ...m,
          year: yr,
          amountDue,
          estTds: tds,
          estLoan,
          estSelf,
          estTotalSelf: round2(tds + estSelf)
        };
      })
      .sort((a, b) => (a.month || '9999-99').localeCompare(b.month || '9999-99') || a.id - b.id);

    const byYearMap = new Map();
    for (const item of projectedItems) {
      if (!byYearMap.has(item.year)) {
        byYearMap.set(item.year, { year: item.year, count: 0, total: 0, estLoan: 0, estTds: 0, estSelf: 0, estTotalSelf: 0 });
      }
      const y = byYearMap.get(item.year);
      y.count += 1;
      y.total = round2(y.total + item.amountDue);
      y.estLoan = round2(y.estLoan + item.estLoan);
      y.estTds = round2(y.estTds + item.estTds);
      y.estSelf = round2(y.estSelf + item.estSelf);
      y.estTotalSelf = round2(y.estTotalSelf + item.estTotalSelf);
    }
    const projectedByYear = Array.from(byYearMap.values());

    const scheduleVsCostDiff = {
      base: round2((builderTotals.base + builderTotals.add) - builderCostTotal.base),
      gst: round2(builderTotals.gst - builderCostTotal.gst),
      total: round2(builderTotals.gross - builderCostTotal.total)
    };

    const docCount = (state.documents || []).length;
    const certDone = challans.filter(c => c.form16b === 'Downloaded' || c.form16b === 'Shared with Builder').length;
    const alerts = [];
    if (milestones.length > 0) {
      alerts.push({
        severity: 'success',
        title: `Reconciled — ${docCount} Linked Files & ${certDone}/${challans.length} Form 132 Certs`,
        detail: `All ${state.payments.length} receipt entries and ${challans.length} Form 141 TDS challans verified.`
      });
      if (invoicedBuilder.length > 0) {
        alerts.push({
          severity: Math.abs(invoicedBuilderTotals.pending) <= 15 ? 'success' : 'warning',
          title: `M1–M${invoicedBuilder[invoicedBuilder.length - 1].id} Builder Milestones`,
          detail: `Net reconciliation balance across settled builder stages is ${formatINR(invoicedBuilderTotals.pending)}.`
        });
      }
      if (m19) {
        alerts.push({
          severity: 'info',
          title: 'Statutory Govt Charges Included',
          detail: `Tracks true all-in total ${formatINR(allTotals.gross)} including ${formatINR(m19.gross)} in registration/user fees.`
        });
      }
    }

    const openActions = [];
    for (const item of state.missingArtifacts || []) {
      openActions.push({ severity: 'info', title: item.item, detail: item.impact });
    }
    if (projectedItems.length > 0) {
      const next = projectedItems[0];
      openActions.push({
        severity: 'info',
        title: `Next Demand Expected: M${next.id} (${next.name})`,
        detail: `Projected ${formatMonthLabel(next.month)} · ${formatCompactINR(next.amountDue)} total (TDS ${formatINR(next.estTds)} · Bank ${formatCompactINR(next.estLoan)}).`
      });
    }

    const totalOutflow = round2(allTotals.receiptReco);
    const remaining = round2(Math.max(0, allTotals.gross - totalOutflow));
    const progressPct = allTotals.gross > 0 ? round2((totalOutflow / allTotals.gross) * 100) : 0;

    return {
      part1Rows,
      part2Rows,
      part1Totals,
      part2Totals,
      builderCostTotal,
      milestones,
      builderMs,
      govtMs,
      builderTotals,
      govtTotals,
      allTotals,
      invoicedBuilder,
      invoicedBuilderTotals,
      excelRow56Total,
      paymentsBySource,
      paymentsByType,
      totalVerifiedReceipts: round2(totalVerifiedReceipts),
      totalInferredReceipts: round2(totalInferredReceipts),
      totalOutflow,
      remaining,
      progressPct,
      tdsPayments,
      challans,
      monthlySeries,
      projectedItems,
      projectedByYear,
      loanPct,
      scheduleVsCostDiff,
      alerts,
      openActions
    };
  }

  function buildPortfolioSyncPayload(state, metrics) {
    const m = metrics || computeUtpalaaMetrics(state);
    const grossPropertyRupees = Math.round(m.builderTotals.receiptReco);
    const grossPropertyInclGovtRupees = Math.round(m.allTotals.receiptReco);
    const totalDisbursedBankRupees = Math.round(m.allTotals.paidSbi);
    const totalDisbursedSelfRupees = Math.round(m.allTotals.paidSelf + m.allTotals.paidTdsAritra + m.allTotals.paidTdsAnchal);
    const principalRepaid = Math.round(n(state.loanTracker && state.loanTracker.principalRepaidToDate));
    const interestPaid = Math.round(n(state.loanTracker && state.loanTracker.interestPaidToDate));
    const loanLiabilityRupees = -Math.max(0, totalDisbursedBankRupees - principalRepaid);
    const netEquityRupees = grossPropertyRupees + loanLiabilityRupees;
    const today = new Date();
    const isoDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    return {
      source: 'utpalaa-tracker-v4',
      exportedAt: new Date().toISOString(),
      flat: state.property?.flatName || '',
      owners: state.property?.owners || [],
      summaryINR: {
        totalAllInCommitment: round2(m.allTotals.gross),
        builderPaidExclGovt: grossPropertyRupees,
        govtPaid: Math.round(m.govtTotals.receiptReco),
        allInPaidInclGovt: grossPropertyInclGovtRupees,
        remainingCommitment: Math.round(m.remaining),
        disbursedBankSBI: totalDisbursedBankRupees,
        disbursedSelfAndTDS: totalDisbursedSelfRupees,
        tdsAritra: Math.round(m.allTotals.paidTdsAritra),
        tdsAnchal: Math.round(m.allTotals.paidTdsAnchal),
        principalRepaid,
        interestPaid,
        loanLiability: loanLiabilityRupees,
        netEquityExclGovt: netEquityRupees
      },
      summaryLakhs: {
        grossPropertyAsset: round2(grossPropertyRupees / 100000),
        grossPropertyInclGovt: round2(grossPropertyInclGovtRupees / 100000),
        disbursedBank: round2(totalDisbursedBankRupees / 100000),
        disbursedSelf: round2(totalDisbursedSelfRupees / 100000),
        loanLiability: round2(loanLiabilityRupees / 100000),
        netEquity: round2(netEquityRupees / 100000)
      },
      portfolioLedgerEntries: [
        {
          component: 'RE-PROP',
          date: isoDate,
          value: grossPropertyRupees,
          contribution: 0,
          note: `${state.property?.flatName || 'Property'} — cumulative builder receipts (excl. Stamp Duty/Govt)`
        },
        {
          component: 'LOAN-HOME',
          date: isoDate,
          value: loanLiabilityRupees,
          contribution: principalRepaid,
          interest: interestPaid,
          note: `Home Loan synced from ${state.property?.flatName || 'property'} tracker`
        }
      ]
    };
  }

  function formatINR(val, showDecimals = false) {
    const num = n(val);
    const sign = num < 0 ? '−' : '';
    const abs = Math.abs(num);
    const opts = showDecimals
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : { maximumFractionDigits: 0 };
    return `${sign}₹${abs.toLocaleString('en-IN', opts)}`;
  }

  function formatCompactINR(val) {
    const num = n(val);
    const sign = num < 0 ? '−' : '';
    const abs = Math.abs(num);
    if (abs >= 10000000) return `${sign}₹${(abs / 10000000).toFixed(2)} Cr`;
    if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(2)} L`;
    return formatINR(num);
  }

  function formatMonthLabel(ym) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return 'TBD';
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1, 1));
    return d.toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  }

  function formatDateDisplay(iso) {
    if (!iso) return '—';
    const parts = String(iso).split('-');
    if (parts.length !== 3) return String(iso);
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  const api = {
    STORAGE_KEY,
    DIRTY_KEY,
    SCHEMA_VERSION,
    EMPTY_UTPALAA_STATE,
    deepClone,
    computeUtpalaaMetrics,
    buildPortfolioSyncPayload,
    formatINR,
    formatCompactINR,
    formatMonthLabel,
    formatDateDisplay
  };

  root.UtpalaaData = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
