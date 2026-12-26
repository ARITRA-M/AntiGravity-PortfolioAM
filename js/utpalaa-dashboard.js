/* Interactive Property Payment, Documents & Cash Flow Dashboard */
(function () {
  'use strict';

  const D = window.UtpalaaData;
  const { formatINR, formatCompactINR, formatMonthLabel, formatDateDisplay } = D;

  let state = D.deepClone(D.EMPTY_UTPALAA_STATE);
  let metrics = D.computeUtpalaaMetrics(state);
  let loadedFromLabel = 'Encrypted';
  let scheduleFilter = 'all';
  let scheduleQuery = '';
  let paymentsView = 'flat';
  let paymentsQuery = '';
  let paymentsTypeFilter = 'all';
  let paymentsSourceFilter = 'all';
  let paymentsMsFilter = 'all';
  let docsFolderFilter = 'all';
  let docsQuery = '';
  let charts = {};
  let toastTimer = null;

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const safeUrl = (u) => {
    if (!u) return '';
    const s = String(u).trim();
    return /^https?:\/\//i.test(s) ? esc(s) : '';
  };

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  function updateSaveStatusBadge(text) {
    const badge = document.getElementById('save-status');
    if (badge) badge.textContent = text;
  }

  function loadDirtyLocalState() {
    try {
      if (localStorage.getItem(D.DIRTY_KEY) !== '1') return null;
      const raw = localStorage.getItem(D.STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schemaVersion === D.SCHEMA_VERSION && Array.isArray(parsed.milestones) && Array.isArray(parsed.payments)) {
        return parsed;
      }
    } catch (_) { /* ignore corrupt local cache */ }
    return null;
  }

  function normalizeLoadedState(obj) {
    const base = D.deepClone(D.EMPTY_UTPALAA_STATE);
    const merged = Object.assign(base, obj || {});
    merged.property = Object.assign({}, D.EMPTY_UTPALAA_STATE.property, (obj && obj.property) || {});
    merged.costSheet = Object.assign({}, D.EMPTY_UTPALAA_STATE.costSheet, (obj && obj.costSheet) || {});
    merged.loanTracker = Object.assign({}, D.EMPTY_UTPALAA_STATE.loanTracker, (obj && obj.loanTracker) || {});
    if (!Array.isArray(merged.milestones)) merged.milestones = [];
    if (!Array.isArray(merged.payments)) merged.payments = [];
    if (!Array.isArray(merged.documents)) merged.documents = [];
    if (!Array.isArray(merged.alerts)) merged.alerts = [];
    if (!Array.isArray(merged.openActions)) merged.openActions = [];
    if (!Array.isArray(merged.missingArtifacts)) merged.missingArtifacts = [];
    merged.schemaVersion = D.SCHEMA_VERSION;
    return merged;
  }

  function configureCommitButtonVisibility() {
    const btn = document.getElementById('btn-commit-utpalaa');
    if (!btn) return;
    const isLocalHost = window.location.hostname.includes('localhost') ||
                        window.location.hostname.includes('127.0.0.1') ||
                        window.location.hostname === '0.0.0.0' ||
                        window.location.hostname.endsWith('.local');
    const hasWorker = typeof WORKER_PROXY_URL !== 'undefined' && !!WORKER_PROXY_URL;
    btn.style.display = (isLocalHost || hasWorker) ? 'inline-flex' : 'none';
  }

  window.loadData = async function loadData() {
    try {
      if (window.__staticModeReady) await window.__staticModeReady;
    } catch (_) {}

    configureCommitButtonVisibility();
    updateSaveStatusBadge('Loading encrypted data...');

    let nextState = loadDirtyLocalState();
    let statusLabel = 'Unsaved locally (click Commit)';

    if (!nextState) {
      const cb = `v=${Date.now()}`;
      try {
        const res = await fetch(`data/utpalaa.json?${cb}`, { credentials: 'same-origin' });
        if (res.status === 401) {
          if (typeof clearAuthToken === 'function') clearAuthToken();
          const appContainer = document.querySelector('.app-container');
          if (appContainer) appContainer.style.display = 'none';
          if (typeof showLogin === 'function' && !document.getElementById('auth-overlay')) {
            showLogin('Session expired. Please unlock again.');
          }
          return;
        }
        if (res.ok) {
          const rawObj = await res.json();
          const hasCrypto = typeof PortfolioCrypto !== 'undefined';
          const isEnv = hasCrypto && PortfolioCrypto.isEnvelope(rawObj);
          if (window.__isGitHubPages && !isEnv) {
            throw new Error('Encrypted data envelope is required on public static hosts.');
          }
          if (isEnv) {
            const decrypted = await PortfolioCrypto.decryptEnvelope(rawObj);
            if (decrypted === null) {
              if (typeof clearAuthToken === 'function') clearAuthToken();
              const appContainer = document.querySelector('.app-container');
              if (appContainer) appContainer.style.display = 'none';
              if (typeof showLogin === 'function' && !document.getElementById('auth-overlay')) {
                showLogin('Please unlock again to decrypt your property data.');
              }
              return;
            }
            nextState = decrypted;
            statusLabel = 'Encrypted · Synced';
          } else {
            nextState = rawObj;
            statusLabel = 'Loaded (unencrypted local)';
          }
        } else if (res.status === 404 && !window.__isGitHubPages) {
          const seedRes = await fetch(`/api/utpalaa-seed?${cb}`, { credentials: 'same-origin' });
          if (seedRes.status === 401) {
            if (typeof clearAuthToken === 'function') clearAuthToken();
            const appContainer = document.querySelector('.app-container');
            if (appContainer) appContainer.style.display = 'none';
            if (typeof showLogin === 'function' && !document.getElementById('auth-overlay')) {
              showLogin('Please unlock to load local baseline data.');
            }
            return;
          }
          if (seedRes.ok) {
            nextState = await seedRes.json();
            statusLabel = 'Local Baseline (click 🚀 Commit)';
          }
        }
      } catch (err) {
        console.error('Failed to load encrypted property data:', err);
        showToast('Could not load encrypted property data: ' + err.message);
      }
    }

    if (!nextState) {
      nextState = D.deepClone(D.EMPTY_UTPALAA_STATE);
      statusLabel = 'Empty workspace';
    }

    state = normalizeLoadedState(nextState);
    try {
      localStorage.setItem(D.STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
    window._utpalaaState = state;
    loadedFromLabel = statusLabel;
    metrics = D.computeUtpalaaMetrics(state);
    updateSaveStatusBadge(loadedFromLabel);
    renderAll();
  };

  async function commitUtpalaaData(opts = {}) {
    const btn = document.getElementById('btn-commit-utpalaa');
    const isLocalHost = window.location.hostname.includes('localhost') ||
                        window.location.hostname.includes('127.0.0.1') ||
                        window.location.hostname === '0.0.0.0' ||
                        window.location.hostname.endsWith('.local');
    const workerBase = (typeof WORKER_PROXY_URL !== 'undefined' && WORKER_PROXY_URL)
      ? WORKER_PROXY_URL.replace(/\/$/, '')
      : null;
    const useWorker = !isLocalHost || !!opts.forceWorker;
    const commitUrl = useWorker ? (workerBase ? `${workerBase}/api/commit-data` : null) : '/api/commit-data';
    if (!commitUrl) {
      showToast('Commit requires localhost or a configured Cloudflare Worker proxy.');
      return;
    }

    try {
      if (typeof PortfolioCrypto === 'undefined' || !(await PortfolioCrypto.hasKey())) {
        if (typeof clearAuthToken === 'function') clearAuthToken();
        const appContainer = document.querySelector('.app-container');
        if (appContainer) appContainer.style.display = 'none';
        if (typeof showLogin === 'function' && !document.getElementById('auth-overlay')) {
          showLogin('Unlock with your password so changes can be AES-256 encrypted before committing.');
        }
        return;
      }

      if (btn) { btn.disabled = true; btn.textContent = '⏳ Encrypting...'; }
      updateSaveStatusBadge(useWorker ? 'Encrypting & pushing...' : 'Encrypting & committing...');

      const encryptedEnvelope = await PortfolioCrypto.encryptObject(state);
      const reqHeaders = { 'Content-Type': 'application/json' };
      if (useWorker) {
        const savedSyncSecret = localStorage.getItem('ag_sync_secret');
        if (savedSyncSecret) reqHeaders['X-Sync-Secret'] = savedSyncSecret;
        const savedToken = localStorage.getItem('ag_github_token');
        if (savedToken) reqHeaders['X-GitHub-Token'] = savedToken;
      }

      const res = await fetch(commitUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: reqHeaders,
        body: JSON.stringify({ utpalaa: encryptedEnvelope })
      });
      const data = await res.json().catch(() => ({}));
      const errText = String(data.error || '');
      const isGitNetTimeout = !useWorker && !res.ok && (
        data.networkTimeout ||
        /ETIMEDOUT|could not resolve host|failed to connect|operation timed out|connection timed out|unreachable/i.test(errText)
      );
      if (isGitNetTimeout && workerBase) {
        updateSaveStatusBadge('Retrying via Cloudflare Worker...');
        return await commitUtpalaaData({ forceWorker: true });
      }

      if (res.ok && data.success) {
        try {
          localStorage.removeItem(D.DIRTY_KEY);
          localStorage.setItem(D.STORAGE_KEY, JSON.stringify(state));
        } catch (_) {}
        updateSaveStatusBadge('Encrypted & Synced');
        showToast('✅ Encrypted & pushed data/utpalaa.json to GitHub Pages');
      } else if (data.needsSyncSecret) {
        localStorage.removeItem('ag_sync_secret');
        const secretPrompt = prompt('Enter your Cloudflare Worker Sync Secret (SYNC_SECRET) to authorize this commit:');
        if (secretPrompt && secretPrompt.trim()) {
          localStorage.setItem('ag_sync_secret', secretPrompt.trim());
          return await commitUtpalaaData(useWorker ? { forceWorker: true } : {});
        }
        updateSaveStatusBadge('Commit aborted');
        showToast(data.error || 'Sync secret required to commit via Worker.');
      } else {
        updateSaveStatusBadge('Commit failed');
        showToast('❌ ' + (data.error || `Commit failed (${res.status})`));
      }
    } catch (err) {
      updateSaveStatusBadge('Commit error');
      showToast('❌ Commit error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🚀 Commit'; }
    }
  }

  function saveState(msg) {
    state.lastUpdated = new Date().toISOString();
    window._utpalaaState = state;
    try {
      localStorage.setItem(D.STORAGE_KEY, JSON.stringify(state));
      localStorage.setItem(D.DIRTY_KEY, '1');
      const t = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      updateSaveStatusBadge(`Unsynced edit ${t}`);
    } catch (err) {
      showToast('Could not save to browser storage: ' + err.message);
    }
    metrics = D.computeUtpalaaMetrics(state);
    renderAll();
    if (msg) showToast(msg);
  }

  function showToast(text) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2900);
  }

  function announce(text) {
    const el = document.getElementById('live-announcer');
    if (el) el.textContent = text;
  }

  function statusBadge(status) {
    const map = {
      settled: ['badge-settled', 'Settled'],
      excess: ['badge-excess', 'Excess Paid'],
      adjusted: ['badge-adjusted', 'Adjusted'],
      partial: ['badge-partial', 'Partial'],
      invoiced: ['badge-invoiced', 'Invoiced'],
      upcoming: ['badge-upcoming', 'Upcoming']
    };
    const [cls, label] = map[status] || map.upcoming;
    return `<span class="badge ${cls}">${label}</span>`;
  }

  // ─────────────── TABS ───────────────
  function initTabs() {
    const tablist = document.getElementById('main-tablist');
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    const panels = [...document.querySelectorAll('[role="tabpanel"]')];

    function activateTab(targetTab, moveFocus = false) {
      for (const tab of tabs) {
        const active = tab === targetTab;
        tab.setAttribute('aria-selected', String(active));
        tab.setAttribute('tabindex', active ? '0' : '-1');
      }
      const targetPanelId = targetTab.dataset.panel;
      for (const panel of panels) {
        const active = panel.id === targetPanelId;
        if (active) {
          panel.removeAttribute('hidden');
          panel.setAttribute('tabindex', '0');
        } else {
          panel.hidden = 'until-found';
          panel.removeAttribute('tabindex');
        }
      }
      targetTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (moveFocus) targetTab.focus();
      requestAnimationFrame(() => {
        if (targetPanelId === 'panel-overview') renderOverviewCharts();
        if (targetPanelId === 'panel-cashflow') renderCashflowChart();
      });
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activateTab(tab));
      tab.addEventListener('keydown', (e) => {
        let next = null;
        if (e.key === 'ArrowRight') next = tabs[(idx + 1) % tabs.length];
        else if (e.key === 'ArrowLeft') next = tabs[(idx - 1 + tabs.length) % tabs.length];
        else if (e.key === 'Home') next = tabs[0];
        else if (e.key === 'End') next = tabs[tabs.length - 1];
        if (next) {
          e.preventDefault();
          activateTab(next, true);
        }
      });
    });

    panels.forEach((panel) => {
      panel.addEventListener('beforematch', () => {
        const tab = tabs.find(t => t.dataset.panel === panel.id);
        if (tab) activateTab(tab);
      });
    });

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-goto-tab]');
      if (btn) {
        const tab = document.getElementById(btn.dataset.gotoTab);
        if (tab) activateTab(tab, true);
      }
    });
  }

  // ─────────────── RENDER ALL ───────────────
  function renderAll() {
    renderHeader();
    renderOverview();
    renderSchedule();
    renderPayments();
    renderCashflow();
    renderTdsTab();
    renderDocumentsTab();
    renderCostSheet();
    renderRecoAndSync();
    populateMilestoneSelects();
  }

  function renderHeader() {
    const p = state.property || {};
    document.getElementById('hdr-project-title').textContent = p.projectName || 'Property Payment Tracker';
    if (p.projectName && p.flatName) {
      document.title = `${p.projectName} · ${p.flatName} — Payment & Document Tracker`;
    }
    document.getElementById('hdr-flat-chip').textContent = p.flatName || '—';
    document.getElementById('hdr-owners').textContent = p.owners && p.owners.length ? `Joint Owners: ${p.owners.join(' & ')}` : '';
    document.getElementById('hdr-area').textContent = p.superBuiltUpArea
      ? `${Number(p.superBuiltUpArea).toLocaleString('en-IN')} sq.ft SBU · ${Number(p.carpetArea || 0).toLocaleString('en-IN')} sq.ft Carpet`
      : '';
    document.getElementById('hdr-possession').textContent = p.expectedPossession
      ? `Target Possession: ${formatMonthLabel(p.expectedPossession)}`
      : '';
    document.getElementById('count-milestones').textContent = state.milestones.length;
    document.getElementById('count-payments').textContent = state.payments.length;
    document.getElementById('count-docs').textContent = (state.documents || []).length;

    const driveHref = safeUrl(state.sourceFolderUrl);
    for (const id of ['btn-open-drive-folder', 'btn-docs-drive-folder']) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (driveHref) {
        el.href = driveHref;
        el.style.display = 'inline-flex';
      } else {
        el.removeAttribute('href');
        el.style.display = 'none';
      }
    }
    const repoTitle = document.getElementById('docs-repo-title');
    if (repoTitle && (state.documents || []).length) {
      repoTitle.textContent = `Google Drive Repository (${state.documents.length} Files Indexed)`;
    }
  }

  // ─────────────── OVERVIEW ───────────────
  function renderOverview() {
    const m = metrics;
    const totalDue = m.allTotals.gross;
    const totalPaid = m.totalOutflow;
    const remaining = m.remaining;
    const sbiPaid = m.paymentsBySource['SBI Loan'] || 0;
    const selfPaid = m.paymentsBySource['Self'] || 0;
    const tdsAritra = m.paymentsBySource['TDS Aritra'] || 0;
    const tdsAnchal = m.paymentsBySource['TDS Anchal'] || 0;
    const totalTds = tdsAritra + tdsAnchal;
    const invPend = m.invoicedBuilderTotals.pending;

    document.getElementById('overview-kpis').innerHTML = `
      <div class="kpi-card" style="--kpi-accent:#0ea5e9;">
        <div class="kpi-label">All-In Cost (Incl. Govt)</div>
        <div class="kpi-value">${formatCompactINR(totalDue)}</div>
        <div class="kpi-sub">${formatINR(totalDue, true)} · Builder ${formatCompactINR(m.builderTotals.gross)}</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#10b981;">
        <div class="kpi-label">Paid / Settled to Date</div>
        <div class="kpi-value">${formatCompactINR(totalPaid)}</div>
        <div class="kpi-sub">${formatINR(totalPaid)} (${m.progressPct.toFixed(1)}% of all-in)</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#f59e0b;">
        <div class="kpi-label">Remaining Commitment</div>
        <div class="kpi-value">${formatCompactINR(remaining)}</div>
        <div class="kpi-sub">${formatINR(remaining)} · Jan 2027 → Oct 2029</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#6366f1;">
        <div class="kpi-label">SBI Loan Disbursed</div>
        <div class="kpi-value">${formatCompactINR(sbiPaid)}</div>
        <div class="kpi-sub">${formatINR(sbiPaid)} · ${totalPaid > 0 ? ((sbiPaid / totalPaid) * 100).toFixed(1) : 0}% of paid</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#14b8a6;">
        <div class="kpi-label">Self Outflow + Stamp Duty</div>
        <div class="kpi-value">${formatCompactINR(selfPaid)}</div>
        <div class="kpi-sub">${formatINR(selfPaid)} direct + govt GRIPS</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#a78bfa;">
        <div class="kpi-label">Total TDS (Form 141 · 1%)</div>
        <div class="kpi-value">${formatCompactINR(totalTds)}</div>
        <div class="kpi-sub">Aritra ${formatINR(tdsAritra)} · Anchal ${formatINR(tdsAnchal)}</div>
      </div>
    `;

    const pct = (v) => totalDue > 0 ? ((v / totalDue) * 100) : 0;
    const invCount = m.invoicedBuilder.length ? m.invoicedBuilder[m.invoicedBuilder.length - 1].id : 0;
    document.getElementById('progress-subtitle').innerHTML = `Breakdown across SBI Home Loan, Self Payments, TDS Aritra &amp; TDS Anchal · <span class="badge ${Math.abs(invPend) <= 15 ? 'badge-settled' : 'badge-partial'}">M1–M${invCount} Reco Net: ${formatINR(invPend, true)}</span>`;
    document.getElementById('progress-pct-label').textContent = `${m.progressPct.toFixed(1)}% Paid`;
    document.getElementById('progress-track').innerHTML = `
      <div class="progress-seg" style="width:${pct(sbiPaid)}%;background:#6366f1;" title="SBI Loan: ${formatINR(sbiPaid)}"></div>
      <div class="progress-seg" style="width:${pct(selfPaid)}%;background:#14b8a6;" title="Self & Govt: ${formatINR(selfPaid)}"></div>
      <div class="progress-seg" style="width:${pct(tdsAritra)}%;background:#38bdf8;" title="TDS Aritra: ${formatINR(tdsAritra)}"></div>
      <div class="progress-seg" style="width:${pct(tdsAnchal)}%;background:#a78bfa;" title="TDS Anchal: ${formatINR(tdsAnchal)}"></div>
    `;
    document.getElementById('progress-legend').innerHTML = `
      <span class="legend-item"><span class="legend-dot" style="background:#6366f1;"></span>SBI Loan: <strong>${formatCompactINR(sbiPaid)}</strong> (${pct(sbiPaid).toFixed(1)}%)</span>
      <span class="legend-item"><span class="legend-dot" style="background:#14b8a6;"></span>Self &amp; Govt: <strong>${formatCompactINR(selfPaid)}</strong> (${pct(selfPaid).toFixed(1)}%)</span>
      <span class="legend-item"><span class="legend-dot" style="background:#38bdf8;"></span>TDS Aritra: <strong>${formatINR(tdsAritra)}</strong></span>
      <span class="legend-item"><span class="legend-dot" style="background:#a78bfa;"></span>TDS Anchal: <strong>${formatINR(tdsAnchal)}</strong></span>
      <span class="legend-item"><span class="legend-dot" style="background:rgba(255,255,255,0.12);"></span>Remaining: <strong>${formatCompactINR(remaining)}</strong> (${pct(remaining).toFixed(1)}%)</span>
    `;

    const p = state.property;
    const baseApt = (m.part1Rows[0] && m.part1Rows[0].base) || 0;
    const towerLabel = p.block ? String(p.block).split('·')[0].trim() : '—';
    const specs = [
      ['Flat / Tower', `${p.flatName || '—'} · ${towerLabel}`],
      ['Super Built-Up', `${Number(p.superBuiltUpArea).toLocaleString('en-IN')} sqft`],
      ['Carpet Area', `${Number(p.carpetArea).toLocaleString('en-IN')} sqft`],
      ['Parkings', `${p.parkings}${Number(p.extraParking) > 0 ? ` + ${p.extraParking} extra` : ''}`],
      ['Base / SBU', p.superBuiltUpArea ? `${formatINR(baseApt / p.superBuiltUpArea)}/sqft` : '—'],
      ['All-In / Carpet', p.carpetArea ? `${formatINR(totalDue / p.carpetArea)}/sqft` : '—'],
      ['Target Handover', formatMonthLabel(p.expectedPossession)]
    ];
    document.getElementById('overview-specs').innerHTML = specs
      .map(([k, v]) => `<div class="spec-item"><div class="spec-k">${esc(k)}</div><div class="spec-v">${esc(v)}</div></div>`).join('');

    document.getElementById('overview-alerts').innerHTML = (m.openActions || []).map(a => `
      <div class="alert-item ${a.severity}">
        <div>${a.severity === 'success' ? '✅' : a.severity === 'warning' ? '⚠️' : '→'}</div>
        <div class="alert-body"><strong>${esc(a.title)}:</strong> ${esc(a.detail)}</div>
      </div>
    `).join('');

    const upcoming = m.projectedItems.slice(0, 6);
    document.getElementById('overview-upcoming').innerHTML = upcoming.length
      ? `<div class="alerts-list">${upcoming.map(u => `
          <div class="alert-item" style="justify-content:space-between;align-items:center;border-left-color:${u.category === 'govt' ? '#14b8a6' : '#f59e0b'};background:rgba(255,255,255,0.03);">
            <div>
              <strong>M${u.id}: ${esc(u.name)}</strong>
              <div class="text-secondary" style="font-size:0.78rem;">${u.percentage ? `${u.percentage}% · ` : ''}${u.month ? formatMonthLabel(u.month) : 'TBD'}${u.isProjected ? '<span class="proj-pill">Est.</span>' : ''} · Self Total: ${formatCompactINR(u.estTotalSelf)}</div>
            </div>
            <div class="num" style="font-weight:700;">${formatCompactINR(u.amountDue)}</div>
          </div>`).join('')}</div>`
      : '<p class="text-green">All milestones are settled! 🎉</p>';

    renderOverviewCharts();
  }

  function renderOverviewCharts() {
    if (typeof Chart === 'undefined') return;
    const overviewPanel = document.getElementById('panel-overview');
    if (overviewPanel && overviewPanel.hidden) return;

    const m = metrics;
    const gridColor = 'rgba(255,255,255,0.06)';
    const tickColor = '#9ca3af';

    const c1 = document.getElementById('chart-funding-donut');
    if (c1) {
      if (charts.donut) charts.donut.destroy();
      const sbi = m.paymentsBySource['SBI Loan'] || 0;
      const self = m.paymentsBySource['Self'] || 0;
      const tdsAr = m.paymentsBySource['TDS Aritra'] || 0;
      const tdsAn = m.paymentsBySource['TDS Anchal'] || 0;
      charts.donut = new Chart(c1, {
        type: 'doughnut',
        data: {
          labels: ['SBI Loan', 'Self & Govt', 'TDS Aritra', 'TDS Anchal'],
          datasets: [{
            data: [sbi, self, tdsAr, tdsAn],
            backgroundColor: ['#6366f1', '#14b8a6', '#38bdf8', '#a78bfa'],
            borderColor: '#0b0f19',
            borderWidth: 2
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '64%',
          plugins: {
            legend: { position: 'bottom', labels: { color: tickColor, boxWidth: 12, font: { family: 'Outfit', size: 12 } } },
            tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${formatINR(ctx.raw)} (${m.totalOutflow ? ((ctx.raw / m.totalOutflow) * 100).toFixed(1) : 0}%)` } }
          }
        }
      });
    }

    const c2 = document.getElementById('chart-cumulative');
    if (c2) {
      if (charts.cum) charts.cum.destroy();
      const series = m.monthlySeries;
      const currentYm = '2026-12';
      charts.cum = new Chart(c2, {
        type: 'line',
        data: {
          labels: series.map(r => formatMonthLabel(r.month)),
          datasets: [
            {
              label: 'Projected Total (₹L)',
              data: series.map(r => +(r.cumScheduled / 100000).toFixed(2)),
              borderColor: '#f59e0b',
              backgroundColor: 'rgba(245,158,11,0.08)',
              tension: 0.25,
              borderDash: [5, 4],
              pointRadius: 3
            },
            {
              label: 'Actual Paid (₹L)',
              data: series.map(r => r.month <= currentYm ? +(r.cumActual / 100000).toFixed(2) : null),
              borderColor: '#10b981',
              backgroundColor: 'rgba(16,185,129,0.14)',
              fill: true,
              tension: 0.25,
              pointRadius: 4,
              spanGaps: false
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: { ticks: { color: tickColor, maxRotation: 40, font: { size: 10 } }, grid: { color: gridColor } },
            y: { ticks: { color: tickColor, callback: v => `₹${v}L` }, grid: { color: gridColor } }
          },
          plugins: {
            legend: { position: 'bottom', labels: { color: tickColor, boxWidth: 12 } },
            tooltip: { callbacks: { label: (ctx) => ctx.raw == null ? '' : `${ctx.dataset.label}: ₹${ctx.raw} L` } }
          }
        }
      });
    }

    const c3 = document.getElementById('chart-cost-breakdown');
    if (c3) {
      if (charts.cost) charts.cost.destroy();
      const aptBase = m.part1Rows[0]?.base || 0;
      const otherPart1 = Math.max(0, m.part1Totals.base - aptBase);
      const part2Base = m.part2Totals.base;
      const totalGst = m.builderCostTotal.gst;
      const govt = m.govtTotals.gross;
      charts.cost = new Chart(c3, {
        type: 'bar',
        data: {
          labels: ['Apartment', 'Part I Extras', 'Part II Maint.', 'Total GST', 'Stamp & Govt'],
          datasets: [{
            label: 'Cost (₹ Lakhs)',
            data: [aptBase, otherPart1, part2Base, totalGst, govt].map(v => +(v / 100000).toFixed(2)),
            backgroundColor: ['#0ea5e9', '#6366f1', '#8b5cf6', '#f59e0b', '#14b8a6'],
            borderRadius: 6
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: { ticks: { color: tickColor }, grid: { display: false } },
            y: { ticks: { color: tickColor, callback: v => `₹${v}L` }, grid: { color: gridColor } }
          },
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: (ctx) => `${formatINR(ctx.raw * 100000)}` } }
          }
        }
      });
    }
  }

  // ─────────────── PAYMENT SCHEDULE ───────────────
  function getFilteredMilestones() {
    const q = scheduleQuery.trim().toLowerCase();
    return metrics.milestones.filter(m => {
      if (scheduleFilter === 'builder' && m.category !== 'builder') return false;
      if (scheduleFilter === 'govt' && m.category !== 'govt') return false;
      if (scheduleFilter === 'settled' && !['settled', 'excess', 'adjusted'].includes(m.derivedStatus)) return false;
      if (scheduleFilter === 'variance' && !(m.receiptCount > 0 && Math.abs(m.pending) >= 15)) return false;
      if (scheduleFilter === 'upcoming' && !['upcoming', 'invoiced'].includes(m.derivedStatus)) return false;
      if (q) {
        const hay = `m${m.id} ${m.name} ${m.invoiceNo} ${m.comment} ${formatMonthLabel(m.month)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderSchedule() {
    const rows = getFilteredMilestones();
    const tbody = document.getElementById('schedule-tbody');
    tbody.innerHTML = rows.map(m => {
      const pendCls = m.receiptCount === 0
        ? 'text-muted'
        : Math.abs(m.pending) <= 15
          ? 'text-green'
          : m.pending < 0
            ? 'text-sky'
            : 'text-amber';
      const invUrl = safeUrl(m.invoiceUrl);
      const invHtml = m.invoiceNo
        ? (invUrl
          ? `<a class="doc-link text-mono" href="${invUrl}" target="_blank" rel="noopener noreferrer" title="Open Invoice PDF in Drive">📎 ${esc(m.invoiceNo)}</a>${safeUrl(m.invoiceUrl2) ? ` <a class="doc-chip" href="${safeUrl(m.invoiceUrl2)}" target="_blank" rel="noopener noreferrer">Inv #2</a>` : ''}`
          : `<span class="text-mono">${esc(m.invoiceNo)}</span> <span class="badge badge-warn" title="Invoice PDF not in Drive">No PDF</span>`)
        : '—';
      return `<tr data-ms-id="${m.id}">
        <th scope="row" class="row-sticky" data-value="${m.id}">${m.id}</th>
        <td class="wrap-cell" data-value="${esc(m.name)}">
          ${esc(m.name)}
          ${m.category === 'govt' ? ' <span class="badge badge-govt">Govt</span>' : ''}
        </td>
        <td class="num" data-value="${m.percentage || 0}">${m.percentage ? m.percentage.toFixed(1).replace(/\.0$/, '') + '%' : '—'}</td>
        <td class="num" data-value="${m.baseAmount || 0}">${m.baseAmount ? formatINR(m.baseAmount) : '—'}</td>
        <td class="num" data-value="${m.additionalCost || 0}">${m.additionalCost ? formatINR(m.additionalCost) : '—'}</td>
        <td class="num" data-value="${m.gstAmount || 0}">${m.gstAmount ? formatINR(m.gstAmount) : '—'}</td>
        <td class="num" data-value="${m.gross}" style="font-weight:700;">${formatINR(m.gross)}</td>
        <td style="white-space:nowrap;">${invHtml}</td>
        <td class="num" data-value="${m.plannedSbi || 0}">${m.plannedSbi ? formatINR(m.plannedSbi) : '—'}</td>
        <td class="num" data-value="${m.plannedSelf || 0}">${m.plannedSelf ? formatINR(m.plannedSelf) : '—'}</td>
        <td class="num" data-value="${m.plannedTdsAritra || 0}">${m.plannedTdsAritra ? formatINR(m.plannedTdsAritra) : '—'}</td>
        <td class="num" data-value="${m.plannedTdsAnchal || 0}">${m.plannedTdsAnchal ? formatINR(m.plannedTdsAnchal) : '—'}</td>
        <td class="num" data-value="${m.plannedTdsTotal}">${m.plannedTdsTotal ? formatINR(m.plannedTdsTotal) : '—'}</td>
        <td data-value="${esc(m.month || '9999-99')}" style="white-space:nowrap;">${m.month ? formatMonthLabel(m.month) : '—'}${m.isProjected ? '<span class="proj-pill">Est.</span>' : ''}</td>
        <td class="num" data-value="${m.receiptReco}" style="font-weight:600;">${m.receiptReco ? formatINR(m.receiptReco) : '—'}${m.receiptCount ? `<div class="text-muted" style="font-size:0.68rem;">${m.receiptCount} rcpt${m.receiptCount > 1 ? 's' : ''}</div>` : ''}</td>
        <td class="num ${pendCls}" data-value="${m.pending}" style="font-weight:700;">${formatINR(m.pending)}</td>
        <td>${statusBadge(m.derivedStatus)}</td>
        <td class="wrap-cell text-secondary" style="min-width:150px;">${esc(m.comment || '')}</td>
        <td>
          <div class="actions-cell">
            <button type="button" class="btn btn-sm" data-pay-ms="${m.id}" title="Log receipt against M${m.id}">+ Pay</button>
            <button type="button" class="btn btn-sm" data-edit-ms="${m.id}" title="Edit M${m.id}">Edit</button>
          </div>
        </td>
      </tr>`;
    }).join('') || `<tr><td colspan="19" style="text-align:center;padding:2rem;color:var(--text-muted);">No milestones match this filter.</td></tr>`;

    const bt = metrics.builderTotals;
    const at = metrics.allTotals;
    document.getElementById('schedule-tfoot').innerHTML = `
      <tr class="row-total">
        <th class="row-sticky">—</th>
        <td>Total to Builder (Ambujaa)</td>
        <td class="num">100%</td>
        <td class="num">${formatINR(bt.base)}</td>
        <td class="num">${formatINR(bt.add)}</td>
        <td class="num">${formatINR(bt.gst)}</td>
        <td class="num">${formatINR(bt.gross)}</td>
        <td></td>
        <td class="num">${formatINR(bt.plannedSbi)}</td>
        <td class="num">${formatINR(bt.plannedSelf)}</td>
        <td class="num">${formatINR(bt.plannedTdsAritra)}</td>
        <td class="num">${formatINR(bt.plannedTdsAnchal)}</td>
        <td class="num">${formatINR(bt.plannedTdsTotal)}</td>
        <td></td>
        <td class="num">${formatINR(bt.receiptReco)}</td>
        <td class="num">${formatINR(bt.pending)}</td>
        <td colspan="3"></td>
      </tr>
      <tr class="row-grand">
        <th class="row-sticky">ALL</th>
        <td>True All-In Total (Incl. Stamp Duty &amp; M19 Govt)</td>
        <td class="num">—</td>
        <td class="num">${formatINR(at.base)}</td>
        <td class="num">${formatINR(at.add)}</td>
        <td class="num">${formatINR(at.gst)}</td>
        <td class="num">${formatINR(at.gross)}</td>
        <td></td>
        <td class="num">${formatINR(at.plannedSbi)}</td>
        <td class="num">${formatINR(at.plannedSelf)}</td>
        <td class="num">${formatINR(at.plannedTdsAritra)}</td>
        <td class="num">${formatINR(at.plannedTdsAnchal)}</td>
        <td class="num">${formatINR(at.plannedTdsTotal)}</td>
        <td></td>
        <td class="num">${formatINR(at.receiptReco)}</td>
        <td class="num">${formatINR(at.pending)}</td>
        <td colspan="3"></td>
      </tr>
    `;
  }

  // ─────────────── PAYMENTS & RECEIPTS ───────────────
  function getFilteredPayments() {
    const q = paymentsQuery.trim().toLowerCase();
    return (state.payments || []).filter(p => {
      if (paymentsTypeFilter !== 'all' && p.type !== paymentsTypeFilter) return false;
      if (paymentsSourceFilter !== 'all' && p.source !== paymentsSourceFilter) return false;
      if (paymentsMsFilter !== 'all' && String(p.milestoneId) !== paymentsMsFilter) return false;
      if (q) {
        const hay = `m${p.milestoneId} ${p.receiptNo} ${p.docNo} ${p.bankRef} ${p.challanRef} ${p.type} ${p.source} ${p.notes} ${p.date}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.milestoneId - a.milestoneId);
  }

  function renderPayments() {
    const m = metrics;
    const withPdf = state.payments.filter(p => p.receiptUrl || p.challanUrl).length;
    const tdsRcptDone = m.challans.filter(c => !!c.receiptUrl).length;
    const tdsRcptRefs = m.challans.map(c => c.receiptNo).filter(Boolean).slice(0, 5).join(', ');
    document.getElementById('payments-kpis').innerHTML = `
      <div class="kpi-card" style="--kpi-accent:#10b981;">
        <div class="kpi-label">Total Verified Outflow</div>
        <div class="kpi-value">${formatCompactINR(m.totalOutflow)}</div>
        <div class="kpi-sub">${formatINR(m.totalOutflow)} (${state.payments.length} entries)</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#0ea5e9;">
        <div class="kpi-label">Linked to Drive PDFs</div>
        <div class="kpi-value">${withPdf} / ${state.payments.length}</div>
        <div class="kpi-sub">100% backed by receipt, challan, or GRIPS PDF</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#6366f1;">
        <div class="kpi-label">Unique Documents / Challans</div>
        <div class="kpi-value">${new Set(state.payments.map(p => p.receiptNo)).size}</div>
        <div class="kpi-sub">Split receipts grouped cleanly</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#10b981;">
        <div class="kpi-label">Builder TDS Receipts</div>
        <div class="kpi-value">${tdsRcptDone} / ${m.challans.length} Complete</div>
        <div class="kpi-sub">${esc(tdsRcptRefs || 'Builder TDS credit receipts')}</div>
      </div>
    `;

    const rows = getFilteredPayments();
    const thead = document.getElementById('payments-thead');
    const tbody = document.getElementById('payments-tbody');
    const tfoot = document.getElementById('payments-tfoot');
    const sum = rows.reduce((s, p) => s + Number(p.amount || 0), 0);

    if (paymentsView === 'grouped') {
      thead.innerHTML = `<tr>
        <th scope="col">Receipt / Challan #</th>
        <th scope="col">Date</th>
        <th scope="col">Type</th>
        <th scope="col">Source</th>
        <th scope="col">Milestones Allocated</th>
        <th scope="col">Drive Docs</th>
        <th scope="col" class="th-right">Entries</th>
        <th scope="col" class="th-right">Total Amount</th>
      </tr>`;
      const groups = new Map();
      for (const p of rows) {
        const key = `${p.receiptNo}||${p.date}||${p.type}`;
        if (!groups.has(key)) groups.set(key, { receiptNo: p.receiptNo, date: p.date, type: p.type, source: p.source, receiptUrl: p.receiptUrl, challanUrl: p.challanUrl, statementUrl: p.statementUrl, items: [], total: 0 });
        const g = groups.get(key);
        g.items.push(p);
        g.total += Number(p.amount || 0);
      }
      tbody.innerHTML = [...groups.values()].map(g => `
        <tr>
          <td class="text-mono"><strong>${esc(g.receiptNo)}</strong></td>
          <td>${formatDateDisplay(g.date)}</td>
          <td><span class="badge badge-upcoming">${esc(g.type)}</span></td>
          <td>${esc(g.source)}</td>
          <td>${g.items.map(i => `<span class="badge badge-excess">M${i.milestoneId}: ${formatINR(i.amount)}</span>`).join(' ')}</td>
          <td style="white-space:nowrap;">
            ${safeUrl(g.receiptUrl) ? `<a class="doc-chip" href="${safeUrl(g.receiptUrl)}" target="_blank" rel="noopener noreferrer">Receipt</a>` : ''}
            ${safeUrl(g.challanUrl) ? `<a class="doc-chip" href="${safeUrl(g.challanUrl)}" target="_blank" rel="noopener noreferrer">Challan</a>` : ''}
            ${safeUrl(g.statementUrl) ? `<a class="doc-chip" href="${safeUrl(g.statementUrl)}" target="_blank" rel="noopener noreferrer">Form 141</a>` : ''}
          </td>
          <td class="num">${g.items.length}</td>
          <td class="num" style="font-weight:700;">${formatINR(g.total)}</td>
        </tr>`).join('') || `<tr><td colspan="8" style="text-align:center;padding:2rem;color:var(--text-muted);">No matching receipts.</td></tr>`;
      tfoot.innerHTML = `<tr class="row-total"><td colspan="6">Filtered Total (${groups.size} unique documents)</td><td class="num">${rows.length}</td><td class="num">${formatINR(sum)}</td></tr>`;
    } else {
      thead.innerHTML = `<tr>
        <th scope="col" data-type="text"><button type="button" class="th-sort-btn" aria-description="Sortable" data-col="0">Date <span class="sort-ind" aria-hidden="true"></span></button></th>
        <th scope="col" data-type="number"><button type="button" class="th-sort-btn" aria-description="Sortable" data-col="1">M# <span class="sort-ind" aria-hidden="true"></span></button></th>
        <th scope="col">Receipt / SAP Doc</th>
        <th scope="col">Challan / Bank Ref</th>
        <th scope="col">Type / Source</th>
        <th scope="col" class="th-right" data-type="number"><button type="button" class="th-sort-btn" aria-description="Sortable" data-col="5">Amount <span class="sort-ind" aria-hidden="true"></span></button></th>
        <th scope="col">Drive Docs</th>
        <th scope="col">141 / 16B</th>
        <th scope="col">Notes</th>
        <th scope="col" class="th-right">Actions</th>
      </tr>`;
      tbody.innerHTML = rows.map(p => {
        const ms = state.milestones.find(x => Number(x.id) === Number(p.milestoneId));
        const f141 = p.form141 || p.form26qb || 'NA';
        return `<tr>
          <td data-value="${esc(p.date || '')}" style="white-space:nowrap;">${formatDateDisplay(p.date)}</td>
          <td data-value="${p.milestoneId}" title="${esc(ms ? ms.name : '')}"><span class="badge badge-excess">M${p.milestoneId}</span></td>
          <td class="text-mono">
            <div>${esc(p.receiptNo)}</div>
            ${p.docNo ? `<div class="text-muted" style="font-size:0.7rem;">Doc: ${esc(p.docNo)}</div>` : ''}
          </td>
          <td class="text-mono text-secondary">
            ${p.challanRef ? `<div>${esc(p.challanRef)}</div>` : ''}
            ${p.bankRef ? `<div class="text-muted" style="font-size:0.7rem;">${esc(p.bankRef)}</div>` : (!p.challanRef ? '—' : '')}
          </td>
          <td style="white-space:nowrap;">
            <div>${esc(p.type)}</div>
            <div class="text-muted" style="font-size:0.72rem;">${esc(p.source)}</div>
          </td>
          <td class="num" data-value="${p.amount}" style="font-weight:700;">${formatINR(p.amount)}</td>
          <td style="white-space:nowrap;">
            <div style="display:flex;gap:0.25rem;flex-wrap:wrap;">
              ${safeUrl(p.receiptUrl) ? `<a class="doc-chip" href="${safeUrl(p.receiptUrl)}" target="_blank" rel="noopener noreferrer">Receipt</a>` : ''}
              ${safeUrl(p.challanUrl) ? `<a class="doc-chip" href="${safeUrl(p.challanUrl)}" target="_blank" rel="noopener noreferrer">Challan</a>` : ''}
              ${safeUrl(p.statementUrl) ? `<a class="doc-chip" href="${safeUrl(p.statementUrl)}" target="_blank" rel="noopener noreferrer">Form 141</a>` : ''}
              ${safeUrl(p.certUrl) ? `<a class="doc-chip" href="${safeUrl(p.certUrl)}" target="_blank" rel="noopener noreferrer">Form 132</a>` : ''}
            </div>
          </td>
          <td style="white-space:nowrap;">${(p.type === 'TDS Aritra' || p.type === 'TDS Anchal')
            ? `<span class="badge ${f141 === 'Filed' ? 'badge-settled' : 'badge-partial'}">141: ${esc(f141)}</span> <span class="badge ${p.form16b === 'Shared with Builder' || p.form16b === 'Downloaded' ? 'badge-settled' : 'badge-upcoming'}">132: ${esc(p.form16b || 'Pending')}</span>`
            : '<span class="text-muted">—</span>'}</td>
          <td class="wrap-cell text-secondary" style="min-width:150px;">${esc(p.notes || '')}</td>
          <td><div class="actions-cell"><button type="button" class="btn btn-sm" data-edit-pay="${esc(p.id)}">Edit</button></div></td>
        </tr>`;
      }).join('') || `<tr><td colspan="10" style="text-align:center;padding:2rem;color:var(--text-muted);">No matching payments found.</td></tr>`;
      tfoot.innerHTML = `<tr class="row-total"><td colspan="5">Filtered Total (${rows.length} entries)</td><td class="num">${formatINR(sum)}</td><td colspan="4"></td></tr>`;
    }
  }

  // ─────────────── CASH FLOW PLAN ───────────────
  function renderCashflow() {
    const m = metrics;
    document.getElementById('cf-loan-pct').value = m.loanPct;
    document.getElementById('cf-loan-pct-label').textContent = `${m.loanPct}%`;
    document.querySelectorAll('#cf-presets .pill-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.pct) === m.loanPct));

    const totDue = m.projectedItems.reduce((s, i) => s + i.amountDue, 0);
    const totLoan = m.projectedItems.reduce((s, i) => s + i.estLoan, 0);
    const totTds = m.projectedItems.reduce((s, i) => s + i.estTds, 0);
    const totSelf = m.projectedItems.reduce((s, i) => s + i.estSelf, 0);
    const totSelfAll = Math.round((totTds + totSelf) * 100) / 100;

    document.getElementById('cf-year-kpis').innerHTML = m.projectedByYear.map(y => `
      <div class="kpi-card" style="--kpi-accent:${y.year === '2027' ? '#0ea5e9' : y.year === '2028' ? '#8b5cf6' : '#10b981'};">
        <div class="kpi-label">${esc(y.year)} (${y.count} milestone${y.count > 1 ? 's' : ''})</div>
        <div class="kpi-value">${formatCompactINR(y.total)}</div>
        <div class="kpi-sub">Bank ${formatCompactINR(y.estLoan)} · TDS ${formatCompactINR(y.estTds)}${y.estSelf > 0 ? ` · <strong>Extra Self ${formatCompactINR(y.estSelf)}</strong>` : ' · Self = TDS only'}</div>
      </div>
    `).join('') + `
      <div class="kpi-card" style="--kpi-accent:#f59e0b;">
        <div class="kpi-label">Total Remaining (2027–2029)</div>
        <div class="kpi-value">${formatCompactINR(totDue)}</div>
        <div class="kpi-sub">Bank ${formatCompactINR(totLoan)} · <strong>All Self ${formatCompactINR(totSelfAll)}</strong></div>
      </div>
    `;

    let running = m.totalOutflow;
    document.getElementById('cf-tbody').innerHTML = m.projectedItems.map(i => {
      running += i.amountDue;
      return `<tr>
        <td style="white-space:nowrap;">${i.month ? formatMonthLabel(i.month) : 'TBD'}${i.isProjected ? '<span class="proj-pill">Est.</span>' : ''}</td>
        <td><span class="badge badge-excess">M${i.id}</span></td>
        <td class="wrap-cell">${esc(i.name)}${i.category === 'govt' ? ' <span class="badge badge-govt">Govt</span>' : ''}</td>
        <td class="num" style="font-weight:700;">${formatINR(i.amountDue)}</td>
        <td class="num text-sky">${i.estLoan ? formatINR(i.estLoan) : '—'}</td>
        <td class="num" style="color:#c4b5fd;">${i.estTds ? formatINR(i.estTds) : '—'}</td>
        <td class="num text-amber" style="font-weight:600;">${formatINR(i.estSelf)}</td>
        <td class="num text-secondary">${formatCompactINR(running)}</td>
      </tr>`;
    }).join('');
    document.getElementById('cf-tfoot').innerHTML = `<tr class="row-total">
      <td colspan="3">Total Projected Outflow (${m.projectedItems.length} milestones)</td>
      <td class="num">${formatINR(totDue)}</td>
      <td class="num">${formatINR(totLoan)}</td>
      <td class="num">${formatINR(totTds)}</td>
      <td class="num">${formatINR(totSelf)}</td>
      <td class="num">${formatCompactINR(running)}</td>
    </tr>`;

    renderCashflowChart();
  }

  function renderCashflowChart() {
    if (typeof Chart === 'undefined') return;
    const panel = document.getElementById('panel-cashflow');
    if (panel && panel.hidden) return;
    const canvas = document.getElementById('chart-cashflow');
    if (!canvas) return;
    if (charts.cashflow) charts.cashflow.destroy();
    const items = metrics.projectedItems;
    const gridColor = 'rgba(255,255,255,0.06)';
    const tickColor = '#9ca3af';
    charts.cashflow = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: items.map(i => `${formatMonthLabel(i.month)} (M${i.id})`),
        datasets: [
          { label: 'Est. SBI Loan (₹L)', data: items.map(i => +(i.estLoan / 100000).toFixed(2)), backgroundColor: '#6366f1', stack: 'cf' },
          { label: 'Est. 1% TDS (₹L)', data: items.map(i => +(i.estTds / 100000).toFixed(2)), backgroundColor: '#38bdf8', stack: 'cf' },
          { label: 'Est. Self Cash (₹L)', data: items.map(i => +(i.estSelf / 100000).toFixed(2)), backgroundColor: '#f59e0b', stack: 'cf' }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { stacked: true, ticks: { color: tickColor, maxRotation: 35, font: { size: 11 } }, grid: { display: false } },
          y: { stacked: true, ticks: { color: tickColor, callback: v => `₹${v}L` }, grid: { color: gridColor } }
        },
        plugins: {
          legend: { position: 'bottom', labels: { color: tickColor, boxWidth: 12 } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ₹${ctx.raw} L` } }
        }
      }
    });
  }

  // ─────────────── TDS & CO-OWNERS ───────────────
  function renderTdsTab() {
    const m = metrics;
    const tdsAr = m.paymentsBySource['TDS Aritra'] || 0;
    const tdsAn = m.paymentsBySource['TDS Anchal'] || 0;
    const guideBtn = document.getElementById('btn-tds-guide-pdf');
    if (guideBtn) {
      const guideDoc = (state.documents || []).find(d => d.folder === 'TDS' && /process/i.test(d.name || ''));
      const gUrl = guideDoc ? safeUrl(guideDoc.url) : '';
      if (gUrl) {
        guideBtn.href = gUrl;
        guideBtn.style.display = 'inline-flex';
      } else {
        guideBtn.removeAttribute('href');
        guideBtn.style.display = 'none';
      }
    }

    const totalTdsLogged = tdsAr + tdsAn;
    const invoicedBase = m.invoicedBuilderTotals.base;
    const expectedOnInvoiced = Math.round(invoicedBase * 0.01);
    const totalBaseAll = m.builderTotals.base;
    const expectedTotal1Pct = Math.round(totalBaseAll * 0.01);
    const missing16b = m.challans.filter(c => c.form16b === 'Pending').length;

    document.getElementById('tds-kpis').innerHTML = `
      <div class="kpi-card" style="--kpi-accent:#10b981;">
        <div class="kpi-label">Form 141 TDS Filed</div>
        <div class="kpi-value">${formatINR(totalTdsLogged)}</div>
        <div class="kpi-sub">1% expected on invoiced base: ${formatINR(expectedOnInvoiced)}</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#0ea5e9;">
        <div class="kpi-label">Invoiced Base (u/s 393(1))</div>
        <div class="kpi-value">${formatCompactINR(invoicedBase)}</div>
        <div class="kpi-sub">${formatINR(invoicedBase)} (excl. GST &amp; RAC)</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#f59e0b;">
        <div class="kpi-label">Future TDS Liability (1%)</div>
        <div class="kpi-value">${formatINR(Math.max(0, expectedTotal1Pct - totalTdsLogged))}</div>
        <div class="kpi-sub">Full-project 1% TDS: ${formatINR(expectedTotal1Pct)}</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:${missing16b ? '#f59e0b' : '#10b981'};">
        <div class="kpi-label">Form 132 (was 16B)</div>
        <div class="kpi-value">${m.challans.length - missing16b} / ${m.challans.length} Done</div>
        <div class="kpi-sub">${missing16b ? `${missing16b} pending TRACES download` : 'All 4 certificates filed in Drive!'}</div>
      </div>
    `;

    const ownerSummary = (owner, color) => {
      const items = m.tdsPayments.filter(p => p.type === `TDS ${owner}`);
      const total = items.reduce((s, p) => s + Number(p.amount || 0), 0);
      const filed = items.filter(p => (p.form141 || p.form26qb) === 'Filed').reduce((s, p) => s + Number(p.amount || 0), 0);
      const challans = new Set(items.filter(p => p.challanRef).map(p => p.challanRef));
      const sharePct = totalTdsLogged ? ((total / totalTdsLogged) * 100).toFixed(1) : '0';
      return `<div class="card owner-card" style="--owner-color:${color};">
        <div class="owner-head">
          <div>
            <h2 class="card-title">${esc(owner)} (Co-Owner)</h2>
            <p class="card-subtitle">${sharePct}% of total TDS deducted to date</p>
          </div>
          <strong style="font-size:1.35rem;color:${color};font-variant-numeric:tabular-nums;">${formatINR(total)}</strong>
        </div>
        <div class="owner-stat-row"><span class="text-secondary">Entries Logged</span><strong>${items.length}</strong></div>
        <div class="owner-stat-row"><span class="text-secondary">Form 141 Challans Verified</span><strong>${challans.size ? [...challans].join(', ') : 'None'}</strong></div>
        <div class="owner-stat-row"><span class="text-secondary">Form 141 Filed Amount</span><strong class="text-green">${formatINR(filed)}</strong></div>
        <div class="owner-stat-row" style="border-bottom:none;"><span class="text-secondary">Pending Form 141</span><strong class="${total - filed > 0 ? 'text-amber' : 'text-green'}">${formatINR(total - filed)}</strong></div>
      </div>`;
    };
    document.getElementById('tds-owner-cards').innerHTML = ownerSummary('Aritra', '#38bdf8') + ownerSummary('Anchal', '#a78bfa');

    document.getElementById('challan-tbody').innerHTML = m.challans.map(c => `
      <tr>
        <td class="text-mono"><strong>${esc(c.challanRef || `Pending (${c.receiptNo})`)}</strong></td>
        <td>${esc(c.owner)}</td>
        <td>${formatDateDisplay(c.date)}</td>
        <td>${c.items.map(i => `<span class="badge badge-excess">M${i.milestoneId}: ${formatINR(i.amount)}</span>`).join(' ')}</td>
        <td class="num" style="font-weight:700;">${formatINR(c.amount)}</td>
        <td><span class="badge ${c.form141 === 'Filed' ? 'badge-settled' : 'badge-partial'}">${esc(c.form141)}</span></td>
        <td><span class="badge ${c.form16b === 'Downloaded' || c.form16b === 'Shared with Builder' ? 'badge-settled' : 'badge-warn'}">${esc(c.form16b)}${c.certNo ? ` · ${esc(c.certNo)}` : ''}</span></td>
        <td style="white-space:nowrap;">
          <div style="display:flex;gap:0.25rem;flex-wrap:wrap;">
            ${safeUrl(c.challanUrl) ? `<a class="doc-chip" href="${safeUrl(c.challanUrl)}" target="_blank" rel="noopener noreferrer">Challan</a>` : ''}
            ${safeUrl(c.statementUrl) ? `<a class="doc-chip" href="${safeUrl(c.statementUrl)}" target="_blank" rel="noopener noreferrer">Form 141</a>` : ''}
            ${safeUrl(c.certUrl) ? `<a class="doc-chip" href="${safeUrl(c.certUrl)}" target="_blank" rel="noopener noreferrer">Form 132</a>` : ''}
            ${safeUrl(c.receiptUrl) ? `<a class="doc-chip" href="${safeUrl(c.receiptUrl)}" target="_blank" rel="noopener noreferrer">Builder Rcpt</a>` : `<span class="badge badge-upcoming">No Rcpt</span>`}
          </div>
        </td>
      </tr>
    `).join('');

    document.getElementById('tds-ms-tbody').innerHTML = m.builderMs.filter(x => x.baseAmount > 0).map(ms => {
      const diff = ms.paidTdsTotal - ms.expectedTds1Pct;
      const showDiff = ms.paidTdsTotal > 0;
      return `<tr>
        <td><strong>M${ms.id}</strong></td>
        <td class="wrap-cell">${esc(ms.name)}</td>
        <td class="num">${formatINR(ms.baseAmount)}</td>
        <td class="num">${formatINR(ms.expectedTds1Pct)}</td>
        <td class="num">${ms.paidTdsTotal ? formatINR(ms.paidTdsTotal) : '—'}</td>
        <td class="num ${!showDiff ? 'text-muted' : Math.abs(diff) <= 5 ? 'text-green' : 'text-amber'}">${showDiff ? formatINR(diff) : '—'}</td>
      </tr>`;
    }).join('');

    const calcSel = document.getElementById('calc-ms-select');
    const prevVal = calcSel.value;
    const baseMsList = m.builderMs.filter(x => x.baseAmount > 0);
    calcSel.innerHTML = baseMsList.map(ms =>
      `<option value="${ms.id}" data-base="${ms.baseAmount}">M${ms.id}: ${esc(ms.name)} (${formatINR(ms.baseAmount)})</option>`
    ).join('');
    if (prevVal && baseMsList.some(x => String(x.id) === prevVal)) {
      calcSel.value = prevVal;
    } else {
      const firstUpcoming = baseMsList.find(x => x.derivedStatus === 'upcoming' || x.derivedStatus === 'invoiced') || baseMsList[0];
      if (firstUpcoming) {
        calcSel.value = String(firstUpcoming.id);
        document.getElementById('calc-base-amount').value = firstUpcoming.baseAmount;
      }
    }
    updateTdsCalc();
  }

  function updateTdsCalc() {
    const base = Number(document.getElementById('calc-base-amount').value) || 0;
    const arPct = Math.min(100, Math.max(0, Number(document.getElementById('calc-split-pct').value) || 0));
    const anPct = 100 - arPct;
    const totalTds = Math.round(base * 0.01);
    const arTds = Math.round(totalTds * (arPct / 100));
    const anTds = totalTds - arTds;
    const dStr = document.getElementById('calc-deduct-date').value;
    let dueText = 'Pick a payment date to compute Form 141 (was 26QB) due date';
    if (dStr && /^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
      const [y, mo] = dStr.split('-').map(Number);
      const endOfMonth = new Date(Date.UTC(y, mo, 0));
      endOfMonth.setUTCDate(endOfMonth.getUTCDate() + 30);
      dueText = `Form 141 due (30 days from end of month): <strong>${endOfMonth.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}</strong>`;
    }
    document.getElementById('calc-output').innerHTML = `
      <div><strong>Total 1% TDS:</strong> ${formatINR(totalTds)} &nbsp;·&nbsp; <strong>Net to Builder (Base + 5% GST − TDS):</strong> ${formatINR(base * 1.05 - totalTds)}</div>
      <div style="margin-top:0.35rem;"><strong>Aritra (${arPct}%):</strong> ${formatINR(arTds)} &nbsp;|&nbsp; <strong>Anchal (${anPct}%):</strong> ${formatINR(anTds)}</div>
      <div style="margin-top:0.35rem;color:#bae6fd;">${dueText}</div>
    `;
  }

  // ─────────────── DOCUMENTS VAULT ───────────────
  function renderDocumentsTab() {
    const missing = state.missingArtifacts || [];
    document.getElementById('missing-docs-list').innerHTML = missing.map(x => `
      <div class="alert-item warning">
        <div>📎</div>
        <div class="alert-body"><strong>[${esc(x.category)}] ${esc(x.item)}:</strong> ${esc(x.impact)}</div>
      </div>
    `).join('') || '<p class="text-green">No missing documents flagged!</p>';

    const q = docsQuery.trim().toLowerCase();
    const docs = (state.documents || []).filter(d => {
      if (docsFolderFilter !== 'all' && d.folder !== docsFolderFilter) return false;
      if (q) {
        const hay = `${d.folder} ${d.name} ${d.tag} ${d.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    document.getElementById('docs-grid').innerHTML = docs.map(d => `
      <div class="doc-card">
        <div>
          <div style="display:flex;justify-content:space-between;gap:0.4rem;align-items:center;margin-bottom:0.35rem;">
            <span class="badge badge-upcoming">${esc(d.folder)}</span>
            <span class="badge ${String(d.tag).includes('Duplicate') ? 'badge-invoiced' : 'badge-excess'}">${esc(d.tag)}</span>
          </div>
          <div class="doc-card-title">${esc(d.name)}</div>
          <div class="doc-card-meta" style="margin-top:0.25rem;">${esc(d.note || '')}</div>
        </div>
        <div>
          <a class="btn btn-sm" style="width:100%;" href="${safeUrl(d.url)}" target="_blank" rel="noopener noreferrer">Open in Drive ↗</a>
        </div>
      </div>
    `).join('') || '<p class="text-secondary">No documents match your filter.</p>';
  }

  // ─────────────── COST SHEET & SPECS ───────────────
  function renderCostSheet() {
    const p = state.property;
    const mainFields = [
      ['projectName', 'Project Name', 'text'],
      ['builderName', 'Builder / Developer', 'text'],
      ['flatName', 'Block & Flat Name', 'text'],
      ['block', 'Tower / Floor / Unit', 'text'],
      ['owners', 'Co-Owners (comma separated)', 'text', (p.owners || []).join(', ')],
      ['superBuiltUpArea', 'Super Built-Up Area (sqft)', 'number'],
      ['carpetArea', 'Carpet Area (sqft)', 'number'],
      ['parkings', 'No. of Parkings', 'number'],
      ['lender', 'Lender / Bank', 'text'],
      ['loanAccountRef', 'Loan Account #', 'text'],
      ['agreementDate', 'Agreement Date', 'date'],
      ['expectedPossession', 'Expected Possession', 'month']
    ];
    const optionalFields = [
      ['balconyArea', 'Balcony Area (sqft)', 'number'],
      ['serviceArea', 'Service Area (sqft)', 'number'],
      ['terraceArea', 'Terrace Area (sqft)', 'number'],
      ['extraParking', 'Extra Parking', 'number'],
      ['vrvOpted', 'Opting for VRV', 'text'],
      ['customerId', 'Builder Customer ID', 'text'],
      ['salesOrderRef', 'Sales Order Ref', 'text'],
      ['applicationNo', 'Application #', 'text'],
      ['reraNumber', 'WBRERA Reg #', 'text']
    ];
    const renderField = ([k, label, type, overrideVal]) => {
      const val = overrideVal !== undefined ? overrideVal : (p[k] ?? '');
      return `<div class="form-field">
        <label for="prop-${k}">${esc(label)}</label>
        <input id="prop-${k}" name="${k}" type="${type}" value="${esc(val)}">
      </div>`;
    };
    document.getElementById('property-form').innerHTML =
      mainFields.map(renderField).join('') +
      `<details class="full more-specs">
        <summary>Optional specs &amp; builder reference IDs (Balcony, Service, Terrace, Extra Parking, VRV, WBRERA…)</summary>
        <div class="form-grid" style="margin-top:0.85rem;">${optionalFields.map(renderField).join('')}
          <div class="form-field full">
            <label for="prop-notes">General Notes</label>
            <textarea id="prop-notes" name="notes" rows="2">${esc(p.notes || '')}</textarea>
          </div>
        </div>
      </details>`;

    const m = metrics;
    const aptBase = m.part1Rows[0]?.base || 0;
    const allIn = m.allTotals.gross;
    const sbu = Number(p.superBuiltUpArea) || 0;
    const carpet = Number(p.carpetArea) || 0;
    const efficiency = sbu ? ((carpet / sbu) * 100).toFixed(1) + '%' : '—';
    document.getElementById('cost-derived-rates').innerHTML = [
      ['Carpet Efficiency', efficiency],
      ['Base / SBU sqft', sbu ? formatINR(aptBase / sbu) : '—'],
      ['Base / Carpet sqft', carpet ? formatINR(aptBase / carpet) : '—'],
      ['Builder Total / SBU', sbu ? formatINR(m.builderCostTotal.total / sbu) : '—'],
      ['All-In (Incl. Govt) / SBU', sbu ? formatINR(allIn / sbu) : '—'],
      ['All-In / Carpet sqft', carpet ? formatINR(allIn / carpet) : '—']
    ].map(([k, v]) => `<div class="spec-item"><div class="spec-k">${k}</div><div class="spec-v">${v}</div></div>`).join('');

    const renderPart = (rows, totals, label) => rows.map(r => `
      <tr>
        <td class="wrap-cell">${esc(r.label)}${r.note ? `<div class="text-muted" style="font-size:0.72rem;">${esc(r.note)}</div>` : ''}</td>
        <td class="num">${formatINR(r.base)}</td>
        <td class="num">${r.gstPct}%</td>
        <td class="num">${formatINR(r.gst, true)}</td>
        <td class="num" style="font-weight:700;">${formatINR(r.total, true)}</td>
      </tr>`).join('') + `
      <tr class="row-total">
        <td>${label}</td>
        <td class="num">${formatINR(totals.base)}</td>
        <td class="num">—</td>
        <td class="num">${formatINR(totals.gst, true)}</td>
        <td class="num">${formatINR(totals.total, true)}</td>
      </tr>`;

    document.getElementById('cost-part1-tbody').innerHTML = renderPart(m.part1Rows, m.part1Totals, 'Subtotal - 1 (Consideration)');
    document.getElementById('cost-part2-tbody').innerHTML = renderPart(m.part2Rows, m.part2Totals, 'Subtotal - 2 (Maintenance & Deposits)');

    const d = m.scheduleVsCostDiff;
    const ok = Math.abs(d.total) <= 2;
    document.getElementById('cost-crosscheck').innerHTML = `
      <div class="alert-item ${ok ? 'success' : 'warning'}">
        <div>${ok ? '✅' : '⚠️'}</div>
        <div class="alert-body">
          <strong>Part I + II Cost Sheet (${formatINR(m.builderCostTotal.total, true)}) vs. Builder Milestones 1–16 (${formatINR(m.builderTotals.gross, true)}):</strong>
          Base diff: <strong>${formatINR(d.base, true)}</strong> · GST diff: <strong>${formatINR(d.gst, true)}</strong> · Total diff: <strong>${formatINR(d.total, true)}</strong>.
        </div>
      </div>
    `;
  }

  // ─────────────── RECONCILIATION & PORTFOLIO SYNC ───────────────
  function renderRecoAndSync() {
    const m = metrics;
    document.getElementById('reco-alerts').innerHTML = m.alerts.map(a => `
      <div class="alert-item ${a.severity}">
        <div>${a.severity === 'success' ? '✅' : a.severity === 'warning' ? '⚠️' : 'ℹ️'}</div>
        <div class="alert-body"><strong>${esc(a.title)}:</strong> ${esc(a.detail)}</div>
      </div>
    `).join('');

    const matrixRows = [
      ['Builder Cost (Part I + II)', 38029147.66, m.builderTotals.gross, 'Exact match to Excel G51 (RAC ₹6L via supplementary agreement + DG ₹1L)'],
      ['All-In Cost ("Total for us")', 40461427.16, m.allTotals.gross, 'Excel G56 sums D51:D53 and omits M19 (Other Govt Charges ₹13,643)'],
      ['Receipts Ledger Total (S:W)', 15642631.00, m.totalOutflow, 'Sheet receipt rows + ₹13,643 M19 GRIPS e-Challan PDF'],
      ['Scheduled Split (Bank+Self+TDS)', 15632616.38, m.allTotals.plannedTotal, 'Includes M19 Self (+₹13,643); actual receipts exceed initial split by ₹10,014.62'],
      ['Co-Owner 1 TDS (3 Form 141 Challans)', 78180.00, m.paymentsBySource['TDS Aritra'] || 0, '3 Form 141 challans verified & archived in Drive'],
      ['Co-Owner 2 TDS (1 Form 141 Challan)', 60807.00, m.paymentsBySource['TDS Anchal'] || 0, 'Form 141 challan & Form 132 verified & archived in Drive'],
      ['M1–M7 Builder Pending Net', -6.00, m.invoicedBuilderTotals.pending, 'M1 (−₹10,000) + M4 (+₹2,500) + M7 (+₹7,497.63) + rounding = −₹6.00']
    ];
    document.getElementById('reco-matrix-tbody').innerHTML = matrixRows.map(([item, sheet, live, note]) => {
      const diff = live - sheet;
      return `<tr>
        <td><strong>${esc(item)}</strong></td>
        <td class="num">${formatINR(sheet, true)}</td>
        <td class="num">${formatINR(live, true)}</td>
        <td class="num ${Math.abs(diff) <= 1 ? 'text-green' : 'text-amber'}">${formatINR(diff, true)}</td>
        <td class="wrap-cell text-secondary">${esc(note)}</td>
      </tr>`;
    }).join('');

    const lt = state.loanTracker || {};
    document.getElementById('loan-principal-repaid').value = lt.principalRepaidToDate || 0;
    document.getElementById('loan-interest-paid').value = lt.interestPaidToDate || 0;
    document.getElementById('loan-sanctioned').value = lt.sanctionedAmount || 0;
    document.getElementById('loan-rate').value = lt.interestRatePct || 0;

    const payload = D.buildPortfolioSyncPayload(state, m);
    const s = payload.summaryLakhs;
    document.getElementById('sync-kpis').innerHTML = `
      <div class="kpi-card" style="--kpi-accent:#0ea5e9;">
        <div class="kpi-label">RE-PROP (Excl. Govt)</div>
        <div class="kpi-value">₹${s.grossPropertyAsset.toFixed(2)} L</div>
        <div class="kpi-sub">${formatINR(payload.summaryINR.builderPaidExclGovt)}</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#6366f1;">
        <div class="kpi-label">Disbursed Bank (SBI)</div>
        <div class="kpi-value">₹${s.disbursedBank.toFixed(2)} L</div>
        <div class="kpi-sub">${formatINR(payload.summaryINR.disbursedBankSBI)}</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#f43f5e;">
        <div class="kpi-label">LOAN-HOME Liability</div>
        <div class="kpi-value">${s.loanLiability < 0 ? '−' : ''}₹${Math.abs(s.loanLiability).toFixed(2)} L</div>
        <div class="kpi-sub">After ₹${(payload.summaryINR.principalRepaid / 100000).toFixed(2)} L repaid</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:#10b981;">
        <div class="kpi-label">Net Property Equity</div>
        <div class="kpi-value">₹${s.netEquity.toFixed(2)} L</div>
        <div class="kpi-sub">Excl. ₹${(payload.summaryINR.govtPaid / 100000).toFixed(2)} L Stamp/Govt</div>
      </div>
    `;
    document.getElementById('sync-json-preview').textContent = JSON.stringify(payload, null, 2);
  }

  // ─────────────── SELECTS & MODALS ───────────────
  function populateMilestoneSelects() {
    const opts = state.milestones
      .slice()
      .sort((a, b) => a.id - b.id)
      .map(ms => `<option value="${ms.id}">M${ms.id}: ${esc(ms.name)}</option>`)
      .join('');
    document.getElementById('pay-milestone').innerHTML = opts;
    const msFilter = document.getElementById('payments-ms-filter');
    const prev = msFilter.value;
    msFilter.innerHTML = `<option value="all">All Milestones</option>${opts}`;
    if (prev) msFilter.value = prev;
  }

  function openMilestoneModal(msId) {
    const modal = document.getElementById('modal-milestone');
    const isNew = msId === null || msId === undefined;
    document.getElementById('modal-milestone-title').textContent = isNew ? 'Add New Milestone' : `Edit Milestone #${msId}`;
    document.getElementById('btn-delete-milestone').style.display = isNew ? 'none' : 'inline-flex';

    const ms = isNew ? {
      id: Math.max(0, ...state.milestones.map(x => Number(x.id))) + 1,
      category: 'builder', name: '', percentage: 0, baseAmount: 0, additionalCost: 0, gstAmount: 0,
      invoiceNo: '', invoiceUrl: '', month: '', isProjected: true,
      plannedSbi: 0, plannedSelf: 0, plannedTdsAritra: 0, plannedTdsAnchal: 0,
      status: 'upcoming', comment: ''
    } : state.milestones.find(x => Number(x.id) === Number(msId));

    document.getElementById('ms-edit-id').value = isNew ? '' : String(ms.id);
    document.getElementById('ms-id-num').value = ms.id;
    document.getElementById('ms-category').value = ms.category || 'builder';
    document.getElementById('ms-name').value = ms.name || '';
    document.getElementById('ms-pct').value = ms.percentage || 0;
    document.getElementById('ms-base').value = ms.baseAmount || 0;
    document.getElementById('ms-add').value = ms.additionalCost || 0;
    document.getElementById('ms-gst').value = ms.gstAmount || 0;
    document.getElementById('ms-invoice').value = ms.invoiceNo || '';
    document.getElementById('ms-invoice-url').value = ms.invoiceUrl || '';
    document.getElementById('ms-month').value = ms.month || '';
    document.getElementById('ms-projected').value = ms.isProjected ? 'true' : 'false';
    document.getElementById('ms-sbi').value = ms.plannedSbi || 0;
    document.getElementById('ms-self').value = ms.plannedSelf || 0;
    document.getElementById('ms-tds-aritra').value = ms.plannedTdsAritra || 0;
    document.getElementById('ms-tds-anchal').value = ms.plannedTdsAnchal || 0;
    document.getElementById('ms-status').value = ms.status || 'upcoming';
    document.getElementById('ms-comment').value = ms.comment || '';
    updateMilestonePreview();
    modal.showModal();
  }

  function updateMilestonePreview() {
    const base = Number(document.getElementById('ms-base').value) || 0;
    const add = Number(document.getElementById('ms-add').value) || 0;
    const gst = Number(document.getElementById('ms-gst').value) || 0;
    const gross = base + add + gst;
    const sbi = Number(document.getElementById('ms-sbi').value) || 0;
    const self = Number(document.getElementById('ms-self').value) || 0;
    const tds = (Number(document.getElementById('ms-tds-aritra').value) || 0) + (Number(document.getElementById('ms-tds-anchal').value) || 0);
    const planTot = sbi + self + tds;
    document.getElementById('ms-modal-preview').innerHTML = `
      <strong>Gross Due:</strong> ${formatINR(gross, true)} &nbsp;|&nbsp;
      <strong>Planned Split Total:</strong> ${formatINR(planTot, true)} &nbsp;|&nbsp;
      <strong>Unallocated:</strong> ${formatINR(gross - planTot, true)}
    `;
  }

  function openPaymentModal(payId, defaultMsId) {
    const modal = document.getElementById('modal-payment');
    const isNew = !payId;
    document.getElementById('modal-payment-title').textContent = isNew ? 'Log Payment / Receipt' : 'Edit Payment / Receipt';
    document.getElementById('btn-delete-payment').style.display = isNew ? 'none' : 'inline-flex';
    const today = new Date().toISOString().slice(0, 10);

    const p = isNew ? {
      id: '',
      milestoneId: defaultMsId || (state.milestones[0] ? state.milestones[0].id : 1),
      receiptNo: '', docNo: '', bankRef: '', challanRef: '', receiptUrl: '', challanUrl: '', statementUrl: '',
      amount: '', date: today, type: 'Payment', source: 'SBI Loan', form141: 'NA', form16b: 'NA', notes: ''
    } : state.payments.find(x => x.id === payId);

    document.getElementById('pay-edit-id').value = p.id || '';
    document.getElementById('pay-milestone').value = String(p.milestoneId);
    document.getElementById('pay-receipt').value = p.receiptNo || '';
    document.getElementById('pay-challan').value = p.challanRef || '';
    document.getElementById('pay-bank-ref').value = p.bankRef || '';
    document.getElementById('pay-doc-no').value = p.docNo || '';
    document.getElementById('pay-amount').value = p.amount;
    document.getElementById('pay-date').value = p.date || today;
    document.getElementById('pay-type').value = p.type || 'Payment';
    document.getElementById('pay-source').value = p.source || 'SBI Loan';
    document.getElementById('pay-141').value = p.form141 || p.form26qb || 'NA';
    document.getElementById('pay-16b').value = p.form16b || 'NA';
    document.getElementById('pay-receipt-url').value = p.receiptUrl || '';
    document.getElementById('pay-challan-url').value = p.challanUrl || '';
    document.getElementById('pay-statement-url').value = p.statementUrl || '';
    document.getElementById('pay-notes').value = p.notes || '';
    updatePaymentPreview();
    modal.showModal();
  }

  function updatePaymentPreview() {
    const mid = Number(document.getElementById('pay-milestone').value);
    const editId = document.getElementById('pay-edit-id').value;
    const amt = Number(document.getElementById('pay-amount').value) || 0;
    const ms = metrics.milestones.find(x => Number(x.id) === mid);
    if (!ms) { document.getElementById('pay-modal-preview').textContent = ''; return; }
    const existingOther = (state.payments || [])
      .filter(p => Number(p.milestoneId) === mid && p.id !== editId)
      .reduce((s, p) => s + Number(p.amount || 0), 0);
    const afterPending = ms.gross - (existingOther + amt);
    document.getElementById('pay-modal-preview').innerHTML = `
      <strong>M${ms.id} Total Due:</strong> ${formatINR(ms.gross, true)} &nbsp;|&nbsp;
      <strong>Other Receipts:</strong> ${formatINR(existingOther)} &nbsp;|&nbsp;
      <strong>Pending After Save:</strong> <span class="${Math.abs(afterPending) <= 15 ? 'text-green' : 'text-amber'}">${formatINR(afterPending, true)}</span>
    `;
  }

  // ─────────────── SORTABLE TABLES ───────────────
  function attachTableSorter(tableId) {
    const table = document.getElementById(tableId);
    if (!table) return;
    table.addEventListener('click', (e) => {
      const btn = e.target.closest('button.th-sort-btn');
      if (!btn || !table.tHead) return;
      const th = btn.closest('th');
      const tbody = table.tBodies[0];
      if (!th || !tbody) return;
      const col = Number(btn.dataset.col ?? th.cellIndex);
      const type = th.dataset.type || 'text';
      const dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
      for (const h of table.tHead.rows[0].cells) h.removeAttribute('aria-sort');
      th.setAttribute('aria-sort', dir);
      const factor = dir === 'ascending' ? 1 : -1;
      const rows = [...tbody.rows];
      rows.sort((a, b) => {
        const ca = a.cells[col], cb = b.cells[col];
        if (!ca || !cb) return 0;
        const va = ca.dataset.value ?? ca.textContent.trim();
        const vb = cb.dataset.value ?? cb.textContent.trim();
        return factor * (type === 'number' ? (Number(va) - Number(vb)) : collator.compare(va, vb));
      });
      for (const r of rows) {
        if (typeof tbody.moveBefore === 'function') tbody.moveBefore(r, null);
        else tbody.appendChild(r);
      }
      announce(`Sorted by ${btn.textContent.trim()}, ${dir}, ${rows.length} rows`);
    });
  }

  // ─────────────── EXPORTS ───────────────
  function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportXlsx() {
    if (typeof XLSX === 'undefined') {
      showToast('Excel library not loaded; use Backup JSON or CSV export.');
      return;
    }
    const wb = XLSX.utils.book_new();
    const m = metrics;

    const projTitle = `${state.property.projectName || 'Property'} — Summary (Drive-Reconciled)`;
    const specAoA = [
      [projTitle],
      ['Block & Flat Name', state.property.flatName],
      ['Tower', state.property.block],
      ['Co-Owners', (state.property.owners || []).join(' & ')],
      ['WBRERA Reg #', state.property.reraNumber],
      ['Customer ID', state.property.customerId],
      ['Sales Order', state.property.salesOrderRef],
      ['Super Built Up Area (sqft)', state.property.superBuiltUpArea],
      ['Carpet Area (sqft)', state.property.carpetArea],
      ['Target Possession', state.property.expectedPossession],
      [],
      ['All-In Cost (Incl. Govt)', m.allTotals.gross],
      ['Paid to Date', m.totalOutflow],
      ['Remaining Commitment', m.remaining]
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(specAoA), 'Summary');

    const schedRows = m.milestones.map(x => ({
      'Milestone ID': x.id, 'Category': x.category, 'Particulars': x.name, 'Percentage': x.percentage,
      'Base Amount': x.baseAmount, 'Additional Cost': x.additionalCost, 'GST': x.gstAmount, 'Total Due': x.gross,
      'Invoice #': x.invoiceNo, 'Invoice Drive URL': x.invoiceUrl || '', 'Month': x.month, 'Projected': x.isProjected ? 'Yes' : 'No',
      'Receipt Reco': x.receiptReco, 'Pending': x.pending, 'Status': x.derivedStatus, 'Comment': x.comment
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(schedRows), 'Payment Schedule');

    const payRows = state.payments.map(p => ({
      'Milestone ID': p.milestoneId, 'Receipt No': p.receiptNo, 'SAP Doc / GRN': p.docNo, 'Bank / UTR Ref': p.bankRef,
      'TDS Ack / Challan': p.challanRef, 'Date': p.date, 'Amount': p.amount, 'Type': p.type, 'Source': p.source,
      'Form 141 (was 26QB)': p.form141, 'Form 16B': p.form16b, 'Receipt URL': p.receiptUrl || '', 'Challan URL': p.challanUrl || '', 'Notes': p.notes
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(payRows), 'Payments');

    const cfRows = m.projectedItems.map(i => ({
      'Est. Month': i.month, 'Milestone ID': i.id, 'Particulars': i.name,
      'Total Due': i.amountDue, 'Est. SBI Loan': i.estLoan, 'Est. 1% TDS': i.estTds, 'Est. Self Cash': i.estSelf
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cfRows), 'Cash Flow Plan');

    const tdsRows = m.challans.map(c => ({
      'Ack / Challan': c.challanRef || `Pending (${c.receiptNo})`, 'Owner': c.owner, 'Date': c.date,
      'Amount': c.amount, 'Form 141': c.form141, 'Form 16B': c.form16b, 'Challan URL': c.challanUrl || '', 'Form 141 URL': c.statementUrl || ''
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(tdsRows), 'TDS');

    XLSX.writeFile(wb, `Utpalaa-${state.property.flatName}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast('Exported multi-sheet Excel workbook (.xlsx)');
  }

  function exportCsv(rows, filename) {
    if (!rows.length) return;
    const keys = Object.keys(rows[0]);
    const csvEsc = (v) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [keys.map(csvEsc).join(',')];
    for (const r of rows) lines.push(keys.map(k => csvEsc(r[k])).join(','));
    downloadBlob(lines.join('\n'), filename, 'text/csv;charset=utf-8');
  }

  function installDialogLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const outside = (e, d) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const d of document.querySelectorAll('dialog[closedby="any"]')) {
      let downOutside = false;
      d.addEventListener('pointerdown', (e) => { downOutside = outside(e, d); });
      d.addEventListener('pointerup', (e) => { if (downOutside && outside(e, d)) d.close(); });
    }
  }

  // ─────────────── EVENT WIRING ───────────────
  function bindEvents() {
    initTabs();
    installDialogLightDismissFallback();
    attachTableSorter('schedule-table');
    attachTableSorter('payments-table');

    const btnQuickPay = document.getElementById('btn-quick-log-payment');
    if (btnQuickPay) btnQuickPay.addEventListener('click', () => openPaymentModal(null));
    const btnCommit = document.getElementById('btn-commit-utpalaa');
    if (btnCommit) btnCommit.addEventListener('click', () => commitUtpalaaData());
    document.getElementById('btn-add-payment').addEventListener('click', () => openPaymentModal(null));
    document.getElementById('btn-add-milestone').addEventListener('click', () => openMilestoneModal(null));
    document.getElementById('btn-export-xlsx').addEventListener('click', exportXlsx);

    document.getElementById('btn-export-json').addEventListener('click', () => {
      const slug = (state.property.flatName || 'property').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      downloadBlob(JSON.stringify(state, null, 2), `${slug}-backup-v4.json`, 'application/json');
      showToast('Full tracker backup downloaded');
    });

    document.getElementById('btn-import-json').addEventListener('click', () => {
      document.getElementById('import-json-input').click();
    });
    document.getElementById('import-json-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!Array.isArray(parsed.milestones) || !Array.isArray(parsed.payments)) {
            throw new Error('Missing milestones or payments arrays');
          }
          parsed.schemaVersion = D.SCHEMA_VERSION;
          state = parsed;
          saveState('Backup restored successfully');
        } catch (err) {
          showToast('Invalid JSON backup: ' + err.message);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    const resetDialog = document.getElementById('modal-confirm-reset');
    document.getElementById('btn-open-reset').addEventListener('click', () => resetDialog.showModal());
    resetDialog.addEventListener('close', async () => {
      const val = resetDialog.returnValue;
      resetDialog.returnValue = '';
      if (val === 'reset') {
        try {
          localStorage.removeItem(D.DIRTY_KEY);
          localStorage.removeItem(D.STORAGE_KEY);
        } catch (_) {}
        await window.loadData();
        showToast('Reloaded encrypted cloud baseline');
      }
    });

    document.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) document.getElementById(closeBtn.dataset.closeModal).close();
      const editMs = e.target.closest('[data-edit-ms]');
      if (editMs) openMilestoneModal(Number(editMs.dataset.editMs));
      const payMs = e.target.closest('[data-pay-ms]');
      if (payMs) openPaymentModal(null, Number(payMs.dataset.payMs));
      const editPay = e.target.closest('[data-edit-pay]');
      if (editPay) openPaymentModal(editPay.dataset.editPay);
    });

    // Schedule filters & search
    document.getElementById('schedule-search').addEventListener('input', (e) => { scheduleQuery = e.target.value; renderSchedule(); });
    document.getElementById('schedule-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      document.querySelectorAll('#schedule-filters .pill-btn').forEach(b => b.classList.toggle('active', b === btn));
      scheduleFilter = btn.dataset.filter;
      renderSchedule();
    });

    // Payments filters & view toggle
    document.getElementById('payments-search').addEventListener('input', (e) => { paymentsQuery = e.target.value; renderPayments(); });
    document.getElementById('payments-type-filter').addEventListener('change', (e) => { paymentsTypeFilter = e.target.value; renderPayments(); });
    document.getElementById('payments-source-filter').addEventListener('change', (e) => { paymentsSourceFilter = e.target.value; renderPayments(); });
    document.getElementById('payments-ms-filter').addEventListener('change', (e) => { paymentsMsFilter = e.target.value; renderPayments(); });
    document.getElementById('payments-view-toggle').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      document.querySelectorAll('#payments-view-toggle .pill-btn').forEach(b => b.classList.toggle('active', b === btn));
      paymentsView = btn.dataset.view;
      renderPayments();
    });

    // Cash Flow slider
    document.getElementById('cf-loan-pct').addEventListener('input', (e) => {
      if (!state.loanTracker) state.loanTracker = {};
      state.loanTracker.projectedLoanPct = Number(e.target.value);
      metrics = D.computeUtpalaaMetrics(state);
      renderCashflow();
    });
    document.getElementById('cf-loan-pct').addEventListener('change', () => saveState('Updated projected loan %'));
    document.getElementById('cf-presets').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      if (!state.loanTracker) state.loanTracker = {};
      state.loanTracker.projectedLoanPct = Number(btn.dataset.pct);
      saveState(`Set bank funding to ${btn.dataset.pct}% of non-TDS builder demand`);
    });

    // Documents filters & search
    document.getElementById('docs-search').addEventListener('input', (e) => { docsQuery = e.target.value; renderDocumentsTab(); });
    document.getElementById('docs-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      document.querySelectorAll('#docs-filters .pill-btn').forEach(b => b.classList.toggle('active', b === btn));
      docsFolderFilter = btn.dataset.folder;
      renderDocumentsTab();
    });

    // CSV exports
    document.getElementById('btn-export-schedule-csv').addEventListener('click', () => {
      exportCsv(getFilteredMilestones().map(x => ({
        ID: x.id, Category: x.category, Particulars: x.name, Pct: x.percentage,
        Base: x.baseAmount, AddlCost: x.additionalCost, GST: x.gstAmount, TotalDue: x.gross,
        Invoice: x.invoiceNo, InvoiceURL: x.invoiceUrl || '', Month: x.month, Projected: x.isProjected ? 'Yes' : 'No',
        ReceiptReco: x.receiptReco, Pending: x.pending, Status: x.derivedStatus, Comment: x.comment
      })), `utpalaa-schedule-${new Date().toISOString().slice(0, 10)}.csv`);
      showToast('Schedule exported as CSV');
    });
    document.getElementById('btn-export-payments-csv').addEventListener('click', () => {
      exportCsv(getFilteredPayments().map(p => ({
        Date: p.date, Milestone: p.milestoneId, ReceiptNo: p.receiptNo, SAPDoc: p.docNo, BankRef: p.bankRef,
        ChallanRef: p.challanRef, Type: p.type, Source: p.source, Amount: p.amount,
        Form141: p.form141, Form16B: p.form16b, ReceiptURL: p.receiptUrl || '', ChallanURL: p.challanUrl || '', Notes: p.notes
      })), `utpalaa-payments-${new Date().toISOString().slice(0, 10)}.csv`);
      showToast('Payments ledger exported as CSV');
    });

    // Milestone form
    ['ms-base', 'ms-add', 'ms-gst', 'ms-sbi', 'ms-self', 'ms-tds-aritra', 'ms-tds-anchal'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateMilestonePreview);
    });
    document.getElementById('form-milestone').addEventListener('submit', (e) => {
      e.preventDefault();
      const editId = document.getElementById('ms-edit-id').value;
      const newObj = {
        id: Number(document.getElementById('ms-id-num').value),
        category: document.getElementById('ms-category').value,
        name: document.getElementById('ms-name').value.trim(),
        percentage: Number(document.getElementById('ms-pct').value) || 0,
        baseAmount: Number(document.getElementById('ms-base').value) || 0,
        additionalCost: Number(document.getElementById('ms-add').value) || 0,
        gstAmount: Number(document.getElementById('ms-gst').value) || 0,
        invoiceNo: document.getElementById('ms-invoice').value.trim(),
        invoiceUrl: document.getElementById('ms-invoice-url').value.trim(),
        month: document.getElementById('ms-month').value,
        isProjected: document.getElementById('ms-projected').value === 'true',
        plannedSbi: Number(document.getElementById('ms-sbi').value) || 0,
        plannedSelf: Number(document.getElementById('ms-self').value) || 0,
        plannedTdsAritra: Number(document.getElementById('ms-tds-aritra').value) || 0,
        plannedTdsAnchal: Number(document.getElementById('ms-tds-anchal').value) || 0,
        status: document.getElementById('ms-status').value,
        comment: document.getElementById('ms-comment').value.trim()
      };
      if (editId) {
        const idx = state.milestones.findIndex(x => String(x.id) === editId);
        if (idx >= 0) state.milestones[idx] = newObj;
      } else {
        state.milestones.push(newObj);
      }
      state.milestones.sort((a, b) => a.id - b.id);
      document.getElementById('modal-milestone').close();
      saveState(`Saved milestone M${newObj.id}`);
    });
    document.getElementById('btn-delete-milestone').addEventListener('click', () => {
      const editId = Number(document.getElementById('ms-edit-id').value);
      if (!editId) return;
      state.milestones = state.milestones.filter(x => Number(x.id) !== editId);
      document.getElementById('modal-milestone').close();
      saveState(`Deleted milestone M${editId}`);
    });

    // Payment form
    ['pay-milestone', 'pay-amount'].forEach(id => {
      document.getElementById(id).addEventListener('input', updatePaymentPreview);
      document.getElementById(id).addEventListener('change', updatePaymentPreview);
    });
    document.getElementById('pay-type').addEventListener('change', (e) => {
      const t = e.target.value;
      const src = document.getElementById('pay-source');
      if (t === 'TDS Aritra' || t === 'TDS Anchal') {
        src.value = t;
        if (document.getElementById('pay-141').value === 'NA') document.getElementById('pay-141').value = 'Pending';
        if (document.getElementById('pay-16b').value === 'NA') document.getElementById('pay-16b').value = 'Pending';
      } else if (t === 'Stamp Duty' || t === 'Govt Charges') {
        src.value = 'Self';
      }
    });
    document.getElementById('form-payment').addEventListener('submit', (e) => {
      e.preventDefault();
      const editId = document.getElementById('pay-edit-id').value;
      const entry = {
        id: editId || 'p_' + Date.now(),
        milestoneId: Number(document.getElementById('pay-milestone').value),
        receiptNo: document.getElementById('pay-receipt').value.trim(),
        docNo: document.getElementById('pay-doc-no').value.trim(),
        bankRef: document.getElementById('pay-bank-ref').value.trim(),
        challanRef: document.getElementById('pay-challan').value.trim(),
        receiptUrl: document.getElementById('pay-receipt-url').value.trim(),
        challanUrl: document.getElementById('pay-challan-url').value.trim(),
        statementUrl: document.getElementById('pay-statement-url').value.trim(),
        amount: Number(document.getElementById('pay-amount').value) || 0,
        date: document.getElementById('pay-date').value,
        type: document.getElementById('pay-type').value,
        source: document.getElementById('pay-source').value,
        form141: document.getElementById('pay-141').value,
        form16b: document.getElementById('pay-16b').value,
        notes: document.getElementById('pay-notes').value.trim(),
        fromSheet: true
      };
      if (editId) {
        const idx = state.payments.findIndex(x => x.id === editId);
        if (idx >= 0) state.payments[idx] = entry;
      } else {
        state.payments.push(entry);
      }
      document.getElementById('modal-payment').close();
      saveState(`Saved payment ${entry.receiptNo} (${formatINR(entry.amount)})`);
    });
    document.getElementById('btn-delete-payment').addEventListener('click', () => {
      const editId = document.getElementById('pay-edit-id').value;
      if (!editId) return;
      state.payments = state.payments.filter(x => x.id !== editId);
      document.getElementById('modal-payment').close();
      saveState('Deleted payment entry');
    });

    // TDS calculator
    document.getElementById('calc-ms-select').addEventListener('change', (e) => {
      const opt = e.target.selectedOptions[0];
      if (opt && opt.dataset.base) document.getElementById('calc-base-amount').value = opt.dataset.base;
      updateTdsCalc();
    });
    ['calc-base-amount', 'calc-split-pct', 'calc-deduct-date'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateTdsCalc);
    });

    // Property save
    document.getElementById('btn-save-property').addEventListener('click', () => {
      const fd = new FormData(document.getElementById('property-form'));
      const p = state.property;
      for (const [k, v] of fd.entries()) {
        if (k === 'owners') p.owners = String(v).split(',').map(x => x.trim()).filter(Boolean);
        else if (['superBuiltUpArea', 'carpetArea', 'balconyArea', 'serviceArea', 'terraceArea', 'parkings', 'extraParking'].includes(k)) p[k] = Number(v) || 0;
        else p[k] = String(v).trim();
      }
      saveState('Property profile updated');
    });

    // Loan sync fields
    const bindLoanField = (id, key) => {
      document.getElementById(id).addEventListener('change', (e) => {
        if (!state.loanTracker) state.loanTracker = {};
        state.loanTracker[key] = Number(e.target.value) || 0;
        saveState('Loan sync metrics updated');
      });
    };
    bindLoanField('loan-principal-repaid', 'principalRepaidToDate');
    bindLoanField('loan-interest-paid', 'interestPaidToDate');
    bindLoanField('loan-sanctioned', 'sanctionedAmount');
    bindLoanField('loan-rate', 'interestRatePct');

    document.getElementById('btn-copy-sync').addEventListener('click', async () => {
      const txt = JSON.stringify(D.buildPortfolioSyncPayload(state, metrics), null, 2);
      try {
        await navigator.clipboard.writeText(txt);
        showToast('Portfolio sync JSON copied to clipboard');
      } catch (_) {
        showToast('Clipboard blocked — use Download Sync JSON instead');
      }
    });
    document.getElementById('btn-download-sync').addEventListener('click', () => {
      const txt = JSON.stringify(D.buildPortfolioSyncPayload(state, metrics), null, 2);
      downloadBlob(txt, `utpalaa-${state.property.flatName}-portfolio-sync.json`, 'application/json');
      showToast('Portfolio sync JSON downloaded');
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
  });
})();
