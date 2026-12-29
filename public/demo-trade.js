// ==============================================================================
// SAFAR TRADE — TOKEN-GATED DEMO TRADING (LEVERAGED) & CANDLE REPLAY CONTROLLER
// ==============================================================================

const demoState = {
  accounts: [],
  activeAccountId: null,
  summary: null,
  side: 'long',
  orderType: 'market',
  marginMode: 'isolated',
  leverage: 10,
  subTab: 'positions', // 'positions' | 'orders' | 'history'
  lastIssuedToken: null,
  refreshTimer: null,
  countdownTimer: null,
  livePrices: {}, // symbol -> latest live tick close price
};

const replayState = {
  toolbarOpen: false,
  active: false,
  playing: false,
  pickMode: null, // null | 'start' | 'end'
  speedMs: 800,
  symbol: null,
  timeframe: null,
  startTime: null,
  endTime: null,
  cursorTime: null,
  currentPrice: null,
  allBars: [],
  hoverBar: null,
  pickingEndResume: null,
  _suppressNextEnd: false,
  _scrubbing: false,
  _boundChart: null,
  _unsubs: [],
  _domBound: false,
  _dragStart: null,
  _lastClickSuppressed: false,
  _popoverOutsideHandler: null,
};

function getDemoMarkPrice(symbol) {
  const sym = String(symbol || state.selectedSymbol || '').toUpperCase();
  if (replayState.active && replayState.symbol === sym && Number.isFinite(replayState.currentPrice) && replayState.currentPrice > 0) {
    return replayState.currentPrice;
  }
  const live = Number(demoState.livePrices[sym] || 0);
  if (live > 0) return live;
  const ticker = state.tickers && state.tickers[sym];
  if (ticker) {
    const tp = parseFloat(ticker.c || ticker.close || 0);
    if (Number.isFinite(tp) && tp > 0) return tp;
  }
  if (sym === state.selectedSymbol && state.chartCandles && state.chartCandles.length > 0) {
    const last = state.chartCandles[state.chartCandles.length - 1];
    const p = parseFloat(last.c || last.close || 0);
    if (Number.isFinite(p) && p > 0) return p;
  }
  return 0;
}

function fmtMoney(v, decimals = 2) {
  const n = Number(v || 0);
  return `${n >= 0 ? '' : '-'}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

function fmtPrice(v) {
  const n = Number(v || 0);
  if (!n) return '--';
  if (n >= 1000) return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return n.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

function fmtSignedMoney(v, decimals = 2) {
  const n = Number(v || 0);
  const sign = n > 0 ? '+' : (n < 0 ? '-' : '');
  return `${sign}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

function fmtSignedPct(v, decimals = 2) {
  const n = Number(v || 0);
  const sign = n > 0 ? '+' : (n < 0 ? '-' : '');
  return `${sign}${Math.abs(n).toFixed(decimals)}%`;
}

function computeLiveDemoTotals(summary) {
  if (!summary || !summary.account) return null;
  const acc = summary.account;
  let unrealized = 0;
  let earliestMs = 0;

  const positions = Array.isArray(summary.positions) ? summary.positions : [];
  for (const p of positions) {
    const livePrice = getDemoMarkPrice(p.symbol) || p.mark_price || p.entry_price;
    const pnl = p.side === 'long'
      ? (livePrice - p.entry_price) * p.qty
      : (p.entry_price - livePrice) * p.qty;
    unrealized += pnl;
    const openedMs = new Date(p.opened_at).getTime();
    if (openedMs > 0 && (!earliestMs || openedMs < earliestMs)) {
      earliestMs = openedMs;
    }
  }

  const trades = Array.isArray(summary.trades) ? summary.trades : [];
  for (const t of trades) {
    const openedMs = new Date(t.opened_at).getTime();
    if (openedMs > 0 && (!earliestMs || openedMs < earliestMs)) {
      earliestMs = openedMs;
    }
  }

  const equity = Math.max(0, Number(acc.balance || 0) + unrealized);
  const initBal = Number(acc.initial_balance || 0);
  const totalPnL = equity - initBal;
  const totalPnLPct = initBal > 0 ? (totalPnL / initBal) * 100 : 0;
  const realizedPnL = Number(acc.balance || 0) - initBal;
  const hasTraded = positions.length > 0 || trades.length > 0 || Number(acc.total_fees || 0) > 0;

  return {
    unrealized,
    realizedPnL,
    equity,
    totalPnL,
    totalPnLPct,
    initialBalance: initBal,
    hasTraded,
    firstTradeTime: earliestMs > 0 ? new Date(earliestMs) : null,
  };
}

function fmtShortSince(dateObj) {
  if (!dateObj) return '';
  const sec = Math.max(0, Math.floor((Date.now() - dateObj.getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m ago`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h ago`;
}

function updateDemoLivePnL(symbol, price) {
  if (!demoState.summary) return;
  const isReplayAccount = demoState.summary.account.mode === 'replay';
  if (isReplayAccount && !replayState.active) return;
  if (symbol && Number(price) > 0) {
    const sym = String(symbol).toUpperCase();
    const numPrice = Number(price);
    if (!isReplayAccount) {
      demoState.livePrices[sym] = numPrice;
    }
    // Keep position mark_price fresh when live ticks stream in
    if (Array.isArray(demoState.summary.positions)) {
      for (const p of demoState.summary.positions) {
        if (String(p.symbol).toUpperCase() === sym) {
          p.mark_price = numPrice;
        }
      }
    }
  }

  const t = computeLiveDemoTotals(demoState.summary);
  if (!t) return;

  const totalCls = t.totalPnL > 0 ? 'text-green' : (t.totalPnL < 0 ? 'text-red' : '');
  const unrealCls = t.unrealized > 0 ? 'text-green' : (t.unrealized < 0 ? 'text-red' : '');
  const realCls = t.realizedPnL > 0 ? 'text-green' : (t.realizedPnL < 0 ? 'text-red' : '');

  const card = document.getElementById('demo-live-pnl-card');
  if (card) {
    card.classList.toggle('positive', t.totalPnL > 0);
    card.classList.toggle('negative', t.totalPnL < 0);
  }
  const valEl = document.getElementById('demo-live-pnl-value');
  if (valEl) {
    valEl.textContent = fmtSignedMoney(t.totalPnL);
    valEl.className = `demo-live-pnl-value font-mono ${totalCls}`;
  }
  const pctEl = document.getElementById('demo-live-pnl-pct');
  if (pctEl) {
    pctEl.textContent = `(${fmtSignedPct(t.totalPnLPct)})`;
    pctEl.className = `demo-live-pnl-pct font-mono ${totalCls}`;
  }
  const realEl = document.getElementById('demo-live-realized');
  if (realEl) {
    realEl.textContent = fmtSignedMoney(t.realizedPnL);
    realEl.className = `font-mono ${realCls}`;
  }
  const unrealBreakEl = document.getElementById('demo-live-unrealized-sub');
  if (unrealBreakEl) {
    unrealBreakEl.textContent = fmtSignedMoney(t.unrealized);
    unrealBreakEl.className = `font-mono ${unrealCls}`;
  }
  const sinceEl = document.getElementById('demo-live-since');
  if (sinceEl) {
    sinceEl.textContent = t.hasTraded && t.firstTradeTime ? `Since ${fmtShortSince(t.firstTradeTime)}` : 'No trades yet';
  }
  const eqMetric = document.getElementById('demo-metric-equity');
  if (eqMetric) eqMetric.textContent = fmtMoney(t.equity);
  const unMetric = document.getElementById('demo-metric-unrealized');
  if (unMetric) {
    unMetric.textContent = fmtSignedMoney(t.unrealized);
    unMetric.className = `font-mono ${unrealCls}`;
  }

  // Update open position card P&L in-place if visible
  if (demoState.subTab === 'positions' && Array.isArray(demoState.summary.positions)) {
    for (const p of demoState.summary.positions) {
      const posEl = document.getElementById(`demo-pos-pnl-${p.id}`);
      if (!posEl) continue;
      const livePrice = getDemoMarkPrice(p.symbol) || p.mark_price || p.entry_price;
      const pnl = p.side === 'long' ? (livePrice - p.entry_price) * p.qty : (p.entry_price - livePrice) * p.qty;
      const roe = p.initial_margin > 0 ? (pnl / p.initial_margin) * 100 : 0;
      posEl.textContent = `PnL: ${fmtSignedMoney(pnl)} (${fmtSignedPct(roe, 1)})`;
      posEl.className = pnl > 0 ? 'text-green' : (pnl < 0 ? 'text-red' : '');
    }
  }
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

// ==============================================================================
// ACCOUNT MANAGEMENT
// ==============================================================================
async function initDemoPane() {
  if (!state.token) {
    renderDemoPane();
    return;
  }
  await loadDemoAccounts();
  if (!demoState.activeAccountId && demoState.accounts.length > 0) {
    const firstActive = demoState.accounts.find(a => a.status === 'active') || demoState.accounts[0];
    demoState.activeAccountId = firstActive.id;
  }
  if (demoState.activeAccountId) {
    await refreshDemoSummary();
  } else {
    renderDemoPane();
  }
  startDemoTimers();
}

function startDemoTimers() {
  stopDemoTimers();
  demoState.refreshTimer = setInterval(() => {
    if (state.chartSidePane === 'demo' && state.token && demoState.activeAccountId) {
      refreshDemoSummary(true);
    }
  }, 5000);
  demoState.countdownTimer = setInterval(() => {
    if (state.chartSidePane === 'demo' && demoState.summary) {
      const el = document.getElementById('demo-countdown');
      if (el && demoState.summary.account.status === 'active') {
        const expMs = new Date(demoState.summary.account.expires_at).getTime();
        const rem = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
        el.textContent = rem > 0 ? fmtDuration(rem) : 'Expired';
      }
    }
  }, 1000);
}

function stopDemoTimers() {
  if (demoState.refreshTimer) clearInterval(demoState.refreshTimer);
  if (demoState.countdownTimer) clearInterval(demoState.countdownTimer);
  demoState.refreshTimer = null;
  demoState.countdownTimer = null;
}

async function loadDemoAccounts() {
  try {
    const res = await apiCall('/api/v1/demo/accounts');
    demoState.accounts = Array.isArray(res?.accounts) ? res.accounts : [];
  } catch (err) {
    console.warn('Failed to load demo accounts:', err);
  }
}

async function refreshDemoSummary(silent = false) {
  if (!state.token || !demoState.activeAccountId) return;
  try {
    const summary = await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}`);
    const prev = demoState.summary;
    const sameAccountRendered = prev &&
      prev.account.id === summary.account.id &&
      prev.account.status === summary.account.status &&
      Boolean(document.getElementById('demo-live-pnl-card'));
    demoState.summary = summary;
    if (typeof syncSubscriptionsForActiveTab === 'function') {
      syncSubscriptionsForActiveTab();
    }

    if (silent && sameAccountRendered) {
      patchDemoSummaryDOM();
    } else {
      renderDemoPane();
    }
  } catch (err) {
    if (!silent) showToast(err.message || 'Failed to load demo account', 'error');
  }
}

function patchDemoSummaryDOM() {
  const s = demoState.summary;
  if (!s) return;
  updateDemoLivePnL();
  const availEl = document.getElementById('demo-metric-available');
  if (availEl) availEl.textContent = fmtMoney(s.available_margin);
  const usedEl = document.getElementById('demo-metric-used');
  if (usedEl) usedEl.textContent = fmtMoney(s.used_margin);
  const posTab = document.querySelector('.demo-subtab-btn[data-subtab="positions"]');
  if (posTab) posTab.textContent = `Positions (${s.positions.length})`;
  const ordTab = document.querySelector('.demo-subtab-btn[data-subtab="orders"]');
  if (ordTab) ordTab.textContent = `Orders (${s.pending_orders.length})`;
  const hisTab = document.querySelector('.demo-subtab-btn[data-subtab="history"]');
  if (hisTab) hisTab.textContent = `Stats (${s.stats.total_trades})`;
  renderDemoSubContent();
}

async function handleCreateDemoAccount(event) {
  event.preventDefault();
  if (!state.token) {
    openAuthModal('login');
    return;
  }
  const name = document.getElementById('demo-new-name')?.value.trim() || 'Demo Account';
  const mode = document.getElementById('demo-new-mode')?.value || 'live';
  const balance = Number(document.getElementById('demo-new-balance')?.value || 10000);
  const durationHours = Number(document.getElementById('demo-new-hours')?.value || 168);
  const maxLeverage = Number(document.getElementById('demo-new-maxlev')?.value || 100);

  try {
    const res = await apiCall('/api/v1/demo/accounts', {
      method: 'POST',
      body: JSON.stringify({
        name,
        mode,
        initial_balance: balance,
        duration_hours: durationHours,
        max_leverage: maxLeverage,
      }),
    });
    demoState.lastIssuedToken = res.token;
    demoState.activeAccountId = res.account.id;
    await loadDemoAccounts();
    await refreshDemoSummary();
    showToast(`Demo account created (${mode.toUpperCase()}, max ${durationHours}h)! Copy your token.`, 'success', 4500);
  } catch (err) {
    showToast(err.message || 'Could not create demo account', 'error');
  }
}

async function handleActivateDemoToken(event) {
  event.preventDefault();
  if (!state.token) {
    openAuthModal('login');
    return;
  }
  const token = document.getElementById('demo-activate-token')?.value.trim();
  if (!token) return;
  try {
    const summary = await apiCall('/api/v1/demo/accounts/activate', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    demoState.activeAccountId = summary.account.id;
    demoState.summary = summary;
    demoState.lastIssuedToken = null;
    await loadDemoAccounts();
    renderDemoPane();
    showToast(`Activated demo: ${summary.account.name}`, 'success');
  } catch (err) {
    showToast(err.message || 'Invalid demo token', 'error');
  }
}

async function handleCloseDemoAccount() {
  if (!demoState.activeAccountId) return;
  if (!confirm('Close this demo account now? All open positions will settle immediately.')) return;
  try {
    const summary = await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}/close`, { method: 'POST' });
    demoState.summary = summary;
    await loadDemoAccounts();
    renderDemoPane();
    showToast('Demo account closed and positions settled.', 'info');
  } catch (err) {
    showToast(err.message || 'Failed to close demo account', 'error');
  }
}

function selectDemoAccount(idStr) {
  const id = Number(idStr);
  if (!id) return;
  demoState.activeAccountId = id;
  demoState.lastIssuedToken = null;
  refreshDemoSummary();
}

function copyDemoToken() {
  if (!demoState.lastIssuedToken) return;
  navigator.clipboard?.writeText(demoState.lastIssuedToken);
  showToast('Demo token copied to clipboard!', 'success', 2000);
}

// ==============================================================================
// ORDER TICKET & LIVE PREVIEW
// ==============================================================================
function setDemoSide(side) {
  demoState.side = side;
  renderDemoTicketState();
}

function setDemoOrderType(type) {
  demoState.orderType = type;
  const limGrp = document.getElementById('demo-limit-price-group');
  const stopGrp = document.getElementById('demo-stop-price-group');
  if (limGrp) limGrp.style.display = (type === 'limit' || type === 'stop_limit') ? 'block' : 'none';
  if (stopGrp) stopGrp.style.display = (type === 'stop_market' || type === 'stop_limit') ? 'block' : 'none';
  updateDemoOrderPreview();
}

function setDemoMarginMode(mode) {
  demoState.marginMode = mode;
  renderDemoTicketState();
}

function setDemoLeverage(val) {
  const maxLev = (demoState.summary && demoState.summary.account.max_leverage) || 100;
  demoState.leverage = Math.min(Math.max(1, Number(val) || 1), maxLev);
  const label = document.getElementById('demo-lev-label');
  const slider = document.getElementById('demo-lev-slider');
  if (label) label.textContent = `${demoState.leverage}x`;
  if (slider) slider.value = String(demoState.leverage);
  updateDemoOrderPreview();
}

function setDemoSubTab(tab) {
  demoState.subTab = tab;
  renderDemoSubContent();
  document.querySelectorAll('.demo-subtab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.subtab === tab);
  });
}

function renderDemoTicketState() {
  const longBtn = document.getElementById('demo-side-long');
  const shortBtn = document.getElementById('demo-side-short');
  const submitBtn = document.getElementById('demo-submit-order-btn');
  if (longBtn) longBtn.classList.toggle('active', demoState.side === 'long');
  if (shortBtn) shortBtn.classList.toggle('active', demoState.side === 'short');
  if (submitBtn) {
    submitBtn.className = `btn btn-sm btn-block ${demoState.side === 'long' ? 'btn-demo-long' : 'btn-demo-short'}`;
    submitBtn.textContent = demoState.side === 'long' ? `Buy / Long ${state.selectedSymbol}` : `Sell / Short ${state.selectedSymbol}`;
  }
  const isoBtn = document.getElementById('demo-mm-isolated');
  const crossBtn = document.getElementById('demo-mm-cross');
  if (isoBtn) isoBtn.classList.toggle('active', demoState.marginMode === 'isolated');
  if (crossBtn) crossBtn.classList.toggle('active', demoState.marginMode === 'cross');
  updateDemoOrderPreview();
}

function updateDemoOrderPreview() {
  const previewEl = document.getElementById('demo-order-preview');
  if (!previewEl || !demoState.summary) return;
  const qty = Number(document.getElementById('demo-order-qty')?.value || 0);
  const type = demoState.orderType;
  const limitP = Number(document.getElementById('demo-limit-price')?.value || 0);
  const stopP = Number(document.getElementById('demo-stop-price')?.value || 0);
  const sl = Number(document.getElementById('demo-order-sl')?.value || 0);
  const tp = Number(document.getElementById('demo-order-tp')?.value || 0);
  const mark = getDemoMarkPrice(state.selectedSymbol);
  const entry = (type === 'limit' || type === 'stop_limit') && limitP > 0
    ? limitP
    : (type === 'stop_market' && stopP > 0 ? stopP : mark);

  if (qty <= 0 || entry <= 0) {
    previewEl.innerHTML = `<div class="demo-prev-row"><span>Mark Price</span><span class="font-mono">${fmtPrice(mark)}</span></div>`;
    return;
  }

  const acc = demoState.summary.account;
  const lev = demoState.leverage;
  const avail = Number(demoState.summary.available_margin || 0);
  const buyingPower = avail * lev;
  const notional = qty * entry;
  const margin = notional / lev;
  const feeRate = type === 'limit' ? acc.maker_fee_rate : acc.taker_fee_rate;
  const fee = notional * feeRate;
  const totalNeeded = margin + fee;
  const insufficient = totalNeeded > avail + 0.01;
  const invLev = 1 / lev;
  const mmr = acc.maint_margin_rate || 0.005;
  let liq = 0;
  if (demoState.marginMode === 'cross') {
    const buffer = Math.max(0, (acc.balance - notional * mmr) / qty);
    liq = demoState.side === 'long' ? Math.max(0, entry - buffer) : entry + buffer;
  } else {
    liq = demoState.side === 'long'
      ? Math.max(0, entry * (1 - invLev + mmr))
      : entry * (1 + invLev - mmr);
  }
  const liqDistPct = entry > 0 ? ((liq - entry) / entry) * 100 : 0;

  let rrHtml = '';
  if (sl > 0 && tp > 0) {
    const risk = Math.abs(entry - sl);
    const reward = Math.abs(tp - entry);
    if (risk > 0) {
      rrHtml = `<div class="demo-prev-row"><span>Est. R:R</span><span class="font-mono">1 : ${(reward / risk).toFixed(2)}</span></div>`;
    }
  }

  previewEl.innerHTML = `
    <div class="demo-prev-row"><span>Buying Power (${lev}x)</span><span class="font-mono">${fmtMoney(buyingPower)}</span></div>
    <div class="demo-prev-row"><span>Notional</span><span class="font-mono">${fmtMoney(notional)}</span></div>
    <div class="demo-prev-row"><span>Req. Margin</span><span class="font-mono">${fmtMoney(margin)}</span></div>
    <div class="demo-prev-row"><span>Est. Fee (${(feeRate * 100).toFixed(2)}%)</span><span class="font-mono">${fmtMoney(fee)}</span></div>
    <div class="demo-prev-row"><span>Total Cost</span><span class="font-mono ${insufficient ? 'text-red' : ''}">${fmtMoney(totalNeeded)}${insufficient ? ' (Insufficient)' : ''}</span></div>
    <div class="demo-prev-row"><span>Est. Liq Price</span><span class="font-mono text-gold">${fmtPrice(liq)} (${fmtSignedPct(liqDistPct, 2)})</span></div>
    ${rrHtml}
  `;
}

function setDemoQuickSize(pct) {
  if (!demoState.summary) return;
  const acc = demoState.summary.account;
  const avail = Number(demoState.summary.available_margin || 0);
  const type = demoState.orderType;
  const limitP = Number(document.getElementById('demo-limit-price')?.value || 0);
  const stopP = Number(document.getElementById('demo-stop-price')?.value || 0);
  const mark = getDemoMarkPrice(state.selectedSymbol);
  const price = (type === 'limit' || type === 'stop_limit') && limitP > 0
    ? limitP
    : (type === 'stop_market' && stopP > 0 ? stopP : mark);
  if (avail <= 0 || price <= 0) return;

  // Solve: notional * (1/leverage + feeRate) <= avail * (pct/100)
  const feeRate = type === 'limit' ? acc.maker_fee_rate : acc.taker_fee_rate;
  const lev = demoState.leverage;
  const budget = avail * (pct / 100) * 0.995; // small rounding/slippage buffer
  const maxNotional = budget / ((1 / lev) + feeRate);
  const qty = maxNotional / price;

  const qtyEl = document.getElementById('demo-order-qty');
  if (qtyEl) {
    qtyEl.value = qty >= 1 ? qty.toFixed(3) : qty.toFixed(5);
    updateDemoOrderPreview();
  }
}

async function handlePlaceDemoOrder(event) {
  event.preventDefault();
  if (!demoState.activeAccountId || !demoState.summary) return;
  const qty = Number(document.getElementById('demo-order-qty')?.value || 0);
  if (qty <= 0) {
    showToast('Enter a valid quantity.', 'warning');
    return;
  }

  const body = {
    symbol: state.selectedSymbol,
    side: demoState.side,
    order_type: demoState.orderType,
    margin_mode: demoState.marginMode,
    leverage: demoState.leverage,
    qty,
  };
  const limitP = Number(document.getElementById('demo-limit-price')?.value || 0);
  const stopP = Number(document.getElementById('demo-stop-price')?.value || 0);
  const sl = Number(document.getElementById('demo-order-sl')?.value || 0);
  const tp = Number(document.getElementById('demo-order-tp')?.value || 0);
  if (limitP > 0) body.limit_price = limitP;
  if (stopP > 0) body.stop_price = stopP;
  if (sl > 0) body.stop_loss = sl;
  if (tp > 0) body.take_profit = tp;
  if (demoState.summary.account.mode === 'replay') {
    body.replay_price = getDemoMarkPrice(state.selectedSymbol);
  }

  try {
    const res = await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}/orders`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.position) {
      showToast(`${demoState.side.toUpperCase()} ${demoState.leverage}x ${state.selectedSymbol} filled @ ${fmtPrice(res.position.entry_price)}`, 'success');
    } else {
      showToast(`Pending ${demoState.orderType} order placed for ${state.selectedSymbol}.`, 'info');
    }
    await refreshDemoSummary(true);
  } catch (err) {
    showToast(err.message || 'Order rejected', 'error');
  }
}

async function closeDemoPosition(posId, pct = 100) {
  if (!demoState.activeAccountId || !demoState.summary) return;
  const body = { close_pct: pct };
  if (demoState.summary.account.mode === 'replay') {
    body.replay_price = getDemoMarkPrice(state.selectedSymbol);
  }
  try {
    const res = await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}/positions/${posId}/close`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const pnl = Number(res?.trade?.net_pnl || 0);
    showToast(`Closed ${pct}% · Net P&L: ${fmtMoney(pnl)}`, pnl >= 0 ? 'success' : 'warning');
    await refreshDemoSummary(true);
  } catch (err) {
    showToast(err.message || 'Failed to close position', 'error');
  }
}

async function editDemoSLTP(posId, currentSL, currentTP) {
  const slRaw = prompt('Stop-Loss price (leave blank or 0 to clear):', currentSL || '');
  if (slRaw === null) return;
  const tpRaw = prompt('Take-Profit price (leave blank or 0 to clear):', currentTP || '');
  if (tpRaw === null) return;

  const body = {
    stop_loss: slRaw.trim() === '' ? null : Number(slRaw),
    take_profit: tpRaw.trim() === '' ? null : Number(tpRaw),
  };
  try {
    await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}/positions/${posId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    showToast('Updated SL / TP.', 'success');
    await refreshDemoSummary(true);
  } catch (err) {
    showToast(err.message || 'Failed to update SL/TP', 'error');
  }
}

async function cancelDemoOrder(orderId) {
  if (!demoState.activeAccountId) return;
  try {
    await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}/orders/${orderId}`, {
      method: 'DELETE',
    });
    showToast('Pending order canceled.', 'info');
    await refreshDemoSummary(true);
  } catch (err) {
    showToast(err.message || 'Failed to cancel order', 'error');
  }
}

// ==============================================================================
// RENDERING
// ==============================================================================
function renderDemoPane() {
  const body = document.getElementById('side-demo-body');
  if (!body) return;

  if (!state.token) {
    body.innerHTML = `
      <div class="demo-empty-card">
        <div class="demo-empty-title">Token-Gated Demo Trading</div>
        <p class="text-muted">Sign in to create a leveraged demo account (1x–100x, Isolated/Cross, up to 7 days) and practice in Live or Replay mode.</p>
        <button type="button" class="btn btn-primary btn-sm btn-block" onclick="openAuthModal('login')">Sign In</button>
      </div>`;
    return;
  }

  const accSelect = demoState.accounts.length > 0 ? `
    <div class="demo-acc-switcher">
      <select class="form-control demo-acc-select" onchange="selectDemoAccount(this.value)">
        ${demoState.accounts.map(a => `
          <option value="${a.id}" ${a.id === demoState.activeAccountId ? 'selected' : ''}>
            ${escapeHtml(a.name)} · ${a.mode.toUpperCase()} · ${a.status.toUpperCase()}
          </option>`).join('')}
      </select>
      <button type="button" class="btn btn-outline btn-xs" title="New Demo" onclick="demoState.activeAccountId=null; demoState.summary=null; renderDemoPane();">＋</button>
    </div>` : '';

  const tokenBanner = demoState.lastIssuedToken ? `
    <div class="demo-token-banner">
      <div class="demo-token-label">🔑 Save your demo token (shown once):</div>
      <div class="demo-token-row">
        <code class="font-mono">${escapeHtml(demoState.lastIssuedToken)}</code>
        <button type="button" class="btn btn-xs btn-primary" onclick="copyDemoToken()">Copy</button>
      </div>
    </div>` : '';

  // Setup / Create / Activate view
  if (!demoState.summary) {
    body.innerHTML = `
      ${accSelect}
      <form class="demo-create-form" onsubmit="handleCreateDemoAccount(event)">
        <div class="indicators-section-label">Create Demo Account (Max 7 Days)</div>
        <div class="form-group">
          <label>Account Name</label>
          <input id="demo-new-name" class="form-control" value="Pro Paper Demo" maxlength="100" required>
        </div>
        <div class="demo-grid-2">
          <div class="form-group">
            <label>Mode</label>
            <select id="demo-new-mode" class="form-control">
              <option value="live">Live Stream</option>
              <option value="replay">Candle Replay</option>
            </select>
          </div>
          <div class="form-group">
            <label>Duration</label>
            <select id="demo-new-hours" class="form-control">
              <option value="24">1 Day</option>
              <option value="72">3 Days</option>
              <option value="168" selected>7 Days (Max)</option>
            </select>
          </div>
        </div>
        <div class="demo-grid-2">
          <div class="form-group">
            <label>Starting Balance ($)</label>
            <input id="demo-new-balance" type="number" min="100" max="1000000" step="100" class="form-control font-mono" value="10000">
          </div>
          <div class="form-group">
            <label>Max Leverage</label>
            <select id="demo-new-maxlev" class="form-control">
              <option value="10">10x</option>
              <option value="25">25x</option>
              <option value="50">50x</option>
              <option value="100" selected>100x</option>
            </select>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-sm btn-block">Generate Token & Start Demo</button>
      </form>

      <div class="divider"><span>OR ACTIVATE TOKEN</span></div>
      <form class="demo-activate-form" onsubmit="handleActivateDemoToken(event)">
        <input id="demo-activate-token" class="form-control font-mono" placeholder="st_demo_..." required>
        <button type="submit" class="btn btn-outline btn-xs">Open</button>
      </form>
    `;
    return;
  }

  const s = demoState.summary;
  const acc = s.account;
  const totals = computeLiveDemoTotals(s);
  const totalCls = totals.totalPnL > 0 ? 'text-green' : (totals.totalPnL < 0 ? 'text-red' : '');
  const pnlClass = totals.unrealized > 0 ? 'text-green' : (totals.unrealized < 0 ? 'text-red' : '');
  const realCls = totals.realizedPnL > 0 ? 'text-green' : (totals.realizedPnL < 0 ? 'text-red' : '');
  const active = acc.status === 'active';

  body.innerHTML = `
    ${accSelect}
    ${tokenBanner}

    <div class="demo-status-strip">
      <span class="badge ${active ? 'badge-success' : 'badge-neutral'}">${acc.mode.toUpperCase()} · ${acc.status.toUpperCase()}</span>
      <span id="demo-countdown" class="font-mono demo-countdown">${active ? fmtDuration(s.remaining_seconds) : 'Ended'}</span>
      ${active ? `<button type="button" class="side-pill-btn" title="End demo early" onclick="handleCloseDemoAccount()">End</button>` : ''}
    </div>

    <div id="demo-live-pnl-card" class="demo-live-pnl-card ${totals.totalPnL > 0 ? 'positive' : (totals.totalPnL < 0 ? 'negative' : '')}">
      <div class="demo-live-pnl-top">
        <span class="demo-live-pnl-label"><span class="demo-live-dot"></span>LIVE P&amp;L SINCE 1ST TRADE</span>
        <span id="demo-live-since" class="demo-live-since">${totals.hasTraded && totals.firstTradeTime ? `Since ${fmtShortSince(totals.firstTradeTime)}` : 'No trades yet'}</span>
      </div>
      <div class="demo-live-pnl-main">
        <span id="demo-live-pnl-value" class="demo-live-pnl-value font-mono ${totalCls}">${fmtSignedMoney(totals.totalPnL)}</span>
        <span id="demo-live-pnl-pct" class="demo-live-pnl-pct font-mono ${totalCls}">(${fmtSignedPct(totals.totalPnLPct)})</span>
      </div>
      <div class="demo-live-pnl-sub">
        <span>Realized: <b id="demo-live-realized" class="font-mono ${realCls}">${fmtSignedMoney(totals.realizedPnL)}</b></span>
        <span>Unrealized: <b id="demo-live-unrealized-sub" class="font-mono ${pnlClass}">${fmtSignedMoney(totals.unrealized)}</b></span>
        <span>Start: <b class="font-mono">${fmtMoney(totals.initialBalance)}</b></span>
      </div>
    </div>

    <div class="demo-metrics-grid">
      <div class="demo-metric"><span>Equity</span><strong id="demo-metric-equity" class="font-mono">${fmtMoney(totals.equity)}</strong></div>
      <div class="demo-metric"><span>Available</span><strong id="demo-metric-available" class="font-mono">${fmtMoney(s.available_margin)}</strong></div>
      <div class="demo-metric"><span>Used Margin</span><strong id="demo-metric-used" class="font-mono">${fmtMoney(s.used_margin)}</strong></div>
      <div class="demo-metric"><span>Unrealized</span><strong id="demo-metric-unrealized" class="font-mono ${pnlClass}">${fmtSignedMoney(totals.unrealized)}</strong></div>
    </div>

    ${active ? `
    <form class="demo-order-ticket" onsubmit="handlePlaceDemoOrder(event)">
      <div class="demo-side-toggle">
        <button type="button" id="demo-side-long" class="demo-side-btn long ${demoState.side === 'long' ? 'active' : ''}" onclick="setDemoSide('long')">Long</button>
        <button type="button" id="demo-side-short" class="demo-side-btn short ${demoState.side === 'short' ? 'active' : ''}" onclick="setDemoSide('short')">Short</button>
      </div>

      <div class="demo-grid-2">
        <select id="demo-order-type" class="form-control" onchange="setDemoOrderType(this.value)">
          <option value="market" ${demoState.orderType === 'market' ? 'selected' : ''}>Market</option>
          <option value="limit" ${demoState.orderType === 'limit' ? 'selected' : ''}>Limit</option>
          <option value="stop_market" ${demoState.orderType === 'stop_market' ? 'selected' : ''}>Stop Market</option>
          <option value="stop_limit" ${demoState.orderType === 'stop_limit' ? 'selected' : ''}>Stop Limit</option>
        </select>
        <div class="demo-mm-toggle">
          <button type="button" id="demo-mm-isolated" class="${demoState.marginMode === 'isolated' ? 'active' : ''}" onclick="setDemoMarginMode('isolated')">Iso</button>
          <button type="button" id="demo-mm-cross" class="${demoState.marginMode === 'cross' ? 'active' : ''}" onclick="setDemoMarginMode('cross')">Cross</button>
        </div>
      </div>

      <div class="demo-lev-row">
        <span>Leverage</span>
        <strong id="demo-lev-label" class="font-mono">${demoState.leverage}x</strong>
      </div>
      <input id="demo-lev-slider" type="range" min="1" max="${acc.max_leverage}" value="${demoState.leverage}" oninput="setDemoLeverage(this.value)" class="demo-lev-slider">

      <div id="demo-stop-price-group" style="display:${(demoState.orderType === 'stop_market' || demoState.orderType === 'stop_limit') ? 'block' : 'none'};">
        <input id="demo-stop-price" type="number" step="any" min="0" class="form-control font-mono" placeholder="Stop Trigger Price" oninput="updateDemoOrderPreview()">
      </div>
      <div id="demo-limit-price-group" style="display:${(demoState.orderType === 'limit' || demoState.orderType === 'stop_limit') ? 'block' : 'none'};">
        <input id="demo-limit-price" type="number" step="any" min="0" class="form-control font-mono" placeholder="Limit Price" oninput="updateDemoOrderPreview()">
      </div>

      <input id="demo-order-qty" type="number" step="any" min="0" class="form-control font-mono" placeholder="Qty (${escapeHtml(state.selectedSymbol)})" oninput="updateDemoOrderPreview()" required>
      <div class="demo-quick-pct">
        <button type="button" onclick="setDemoQuickSize(10)">10%</button>
        <button type="button" onclick="setDemoQuickSize(25)">25%</button>
        <button type="button" onclick="setDemoQuickSize(50)">50%</button>
        <button type="button" onclick="setDemoQuickSize(100)">Max</button>
      </div>

      <div class="demo-grid-2">
        <input id="demo-order-sl" type="number" step="any" min="0" class="form-control font-mono" placeholder="Stop Loss" oninput="updateDemoOrderPreview()">
        <input id="demo-order-tp" type="number" step="any" min="0" class="form-control font-mono" placeholder="Take Profit" oninput="updateDemoOrderPreview()">
      </div>

      <div id="demo-order-preview" class="demo-order-preview"></div>
      <button type="submit" id="demo-submit-order-btn" class="btn btn-sm btn-block ${demoState.side === 'long' ? 'btn-demo-long' : 'btn-demo-short'}">
        ${demoState.side === 'long' ? 'Buy / Long' : 'Sell / Short'} ${escapeHtml(state.selectedSymbol)}
      </button>
    </form>` : ''}

    <div class="demo-subtabs">
      <button type="button" class="demo-subtab-btn ${demoState.subTab === 'positions' ? 'active' : ''}" data-subtab="positions" onclick="setDemoSubTab('positions')">Positions (${s.positions.length})</button>
      <button type="button" class="demo-subtab-btn ${demoState.subTab === 'orders' ? 'active' : ''}" data-subtab="orders" onclick="setDemoSubTab('orders')">Orders (${s.pending_orders.length})</button>
      <button type="button" class="demo-subtab-btn ${demoState.subTab === 'history' ? 'active' : ''}" data-subtab="history" onclick="setDemoSubTab('history')">Stats (${s.stats.total_trades})</button>
    </div>
    <div id="demo-sub-content" class="demo-sub-content"></div>
  `;

  updateDemoOrderPreview();
  renderDemoSubContent();
}

function renderDemoSubContent() {
  const el = document.getElementById('demo-sub-content');
  if (!el || !demoState.summary) return;
  const s = demoState.summary;

  if (demoState.subTab === 'positions') {
    if (!s.positions.length) {
      el.innerHTML = `<div class="side-empty">No open positions.</div>`;
      return;
    }
    el.innerHTML = s.positions.map(p => {
      const livePrice = p.mark_price || getDemoMarkPrice(p.symbol) || p.entry_price;
      const pnl = p.side === 'long' ? (livePrice - p.entry_price) * p.qty : (p.entry_price - livePrice) * p.qty;
      const roe = p.initial_margin > 0 ? (pnl / p.initial_margin) * 100 : 0;
      const cls = pnl >= 0 ? 'text-green' : 'text-red';
      return `
        <div class="demo-pos-card">
          <div class="demo-pos-head">
            <span class="badge ${p.side === 'long' ? 'badge-success' : 'badge-danger'}">${p.side.toUpperCase()} ${p.leverage}x</span>
            <strong class="font-mono">${escapeHtml(p.symbol)}</strong>
            <span class="demo-mm-pill">${escapeHtml(p.margin_mode)}</span>
          </div>
          <div class="demo-pos-stats font-mono">
            <span>Qty: ${p.qty.toFixed(4)}</span>
            <span>Entry: ${fmtPrice(p.entry_price)}</span>
            <span>Liq: <b class="text-gold">${fmtPrice(p.liq_price)}</b></span>
            <span id="demo-pos-pnl-${p.id}" class="${cls}">PnL: ${fmtSignedMoney(pnl)} (${fmtSignedPct(roe, 1)})</span>
          </div>
          <div class="demo-pos-sltp font-mono">
            SL: ${p.stop_loss ? fmtPrice(p.stop_loss) : '--'} · TP: ${p.take_profit ? fmtPrice(p.take_profit) : '--'}
          </div>
          <div class="demo-pos-actions">
            <button type="button" class="btn btn-xs btn-outline" onclick="editDemoSLTP(${p.id}, ${p.stop_loss || 0}, ${p.take_profit || 0})">SL/TP</button>
            <button type="button" class="btn btn-xs btn-outline" onclick="closeDemoPosition(${p.id}, 25)">25%</button>
            <button type="button" class="btn btn-xs btn-outline" onclick="closeDemoPosition(${p.id}, 50)">50%</button>
            <button type="button" class="btn btn-xs btn-danger-outline" onclick="closeDemoPosition(${p.id}, 100)">Close</button>
          </div>
        </div>`;
    }).join('');
    return;
  }

  if (demoState.subTab === 'orders') {
    if (!s.pending_orders.length) {
      el.innerHTML = `<div class="side-empty">No pending limit or stop orders.</div>`;
      return;
    }
    el.innerHTML = s.pending_orders.map(o => `
      <div class="demo-pos-card">
        <div class="demo-pos-head">
          <span class="badge ${o.side === 'long' ? 'badge-success' : 'badge-danger'}">${o.side.toUpperCase()} ${o.leverage}x</span>
          <strong class="font-mono">${escapeHtml(o.symbol)}</strong>
          <span class="demo-mm-pill">${escapeHtml(o.order_type)}</span>
        </div>
        <div class="demo-pos-stats font-mono">
          <span>Qty: ${o.qty.toFixed(4)}</span>
          ${o.stop_price ? `<span>Stop: ${fmtPrice(o.stop_price)}</span>` : ''}
          ${o.limit_price ? `<span>Limit: ${fmtPrice(o.limit_price)}</span>` : ''}
        </div>
        <div class="demo-pos-actions">
          <button type="button" class="btn btn-xs btn-danger-outline" onclick="cancelDemoOrder(${o.id})">Cancel</button>
        </div>
      </div>`).join('');
    return;
  }

  // History & Stats
  const st = s.stats;
  el.innerHTML = `
    <div class="demo-metrics-grid" style="margin-bottom:0.5rem;">
      <div class="demo-metric"><span>Win Rate</span><strong class="font-mono">${st.win_rate_pct.toFixed(1)}%</strong></div>
      <div class="demo-metric"><span>Profit Factor</span><strong class="font-mono">${st.profit_factor.toFixed(2)}</strong></div>
      <div class="demo-metric"><span>Max DD</span><strong class="font-mono text-red">${st.max_drawdown_pct.toFixed(1)}%</strong></div>
      <div class="demo-metric"><span>Total Fees</span><strong class="font-mono">${fmtMoney(st.total_fees)}</strong></div>
    </div>
    ${s.trades.length === 0 ? `<div class="side-empty">No closed trades yet.</div>` : s.trades.slice(0, 30).map(t => `
      <div class="demo-trade-row font-mono">
        <div>
          <span class="${t.side === 'long' ? 'text-green' : 'text-red'}">${t.side.toUpperCase()}</span>
          ${escapeHtml(t.symbol)} ${t.leverage}x
          <span class="demo-mm-pill">${escapeHtml(t.close_reason)}</span>
        </div>
        <div class="${t.net_pnl >= 0 ? 'text-green' : 'text-red'}">${fmtMoney(t.net_pnl)}</div>
      </div>`).join('')}
  `;
}

function handleDemoWSUpdate(payload) {
  if (!payload) return;
  showToast(`${payload.title}: ${payload.message}`, payload.metadata?.reason === 'liquidation' ? 'error' : 'info', 4500);
  if (demoState.activeAccountId && (!payload.metadata?.account_id || payload.metadata.account_id === demoState.activeAccountId)) {
    refreshDemoSummary(true);
  }
}

// ==============================================================================
// TRADINGVIEW-STYLE HISTORICAL BAR REPLAY CONTROLLER (NATIVE VELA ENGINE)
// ==============================================================================
function getReplayPlotGeometry() {
  const wrapper = document.querySelector('#view-chart .chart-wrapper');
  const container = document.getElementById('candlestick-chart-container');
  if (!wrapper || !container || !state.chart) return null;

  const wrapperRect = wrapper.getBoundingClientRect();
  const renderer = state.chart.orchestrator && state.chart.orchestrator.renderer;
  const coords = renderer && renderer.coords;
  const plotEl = renderer && renderer.plot;

  if (plotEl && coords && typeof coords.xToLogical === 'function' && typeof coords.timeToX === 'function') {
    const plotRect = plotEl.getBoundingClientRect();
    if (plotRect.width > 0 && plotRect.height > 0) {
      return {
        wrapper,
        wrapperRect,
        plotEl,
        plotRect,
        left: plotRect.left - wrapperRect.left,
        top: plotRect.top - wrapperRect.top,
        width: plotRect.width,
        height: plotRect.height,
        coords,
      };
    }
  }

  // Fallback using public getVisibleRange() + container bounds
  const cRect = container.getBoundingClientRect();
  return {
    wrapper,
    wrapperRect,
    plotEl: container,
    plotRect: cRect,
    left: cRect.left - wrapperRect.left,
    top: cRect.top - wrapperRect.top,
    width: cRect.width,
    height: cRect.height,
    coords: null,
  };
}

function getAllReplayBars() {
  const orch = state.chart && state.chart.orchestrator;
  if (orch) {
    const raw = Array.isArray(orch.rawBars) ? orch.rawBars : [];
    const queue = Array.isArray(orch.replayQueue) ? orch.replayQueue : [];
    if (raw.length > 0 || queue.length > 0) {
      const merged = queue.length > 0 ? [...raw, ...queue] : raw;
      if (merged.length >= replayState.allBars.length || !replayState.pickingEndResume) {
        return merged;
      }
    }
  }
  return replayState.allBars || [];
}

function findReplayBarByTime(bars, timeMs) {
  if (!Array.isArray(bars) || bars.length === 0 || !Number.isFinite(timeMs)) return null;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = bars[mid].time;
    if (t === timeMs) return bars[mid];
    if (t < timeMs) lo = mid + 1;
    else hi = mid - 1;
  }
  const cand = bars[Math.max(0, Math.min(bars.length - 1, lo - 1))];
  return cand || null;
}

function findReplayBarIndex(bars, timeMs) {
  if (!Array.isArray(bars) || bars.length === 0 || !Number.isFinite(timeMs)) return -1;
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= timeMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function timeToOverlayX(timeMs, geom) {
  if (!geom || !Number.isFinite(timeMs)) return null;
  if (geom.coords && typeof geom.coords.timeToX === 'function') {
    const x = geom.coords.timeToX(timeMs);
    return Number.isFinite(x) ? geom.left + x : null;
  }
  const vr = state.chart && typeof state.chart.getVisibleRange === 'function'
    ? state.chart.getVisibleRange()
    : null;
  if (!vr || !(vr.to > vr.from)) return null;
  const frac = (timeMs - vr.from) / (vr.to - vr.from);
  return geom.left + frac * geom.width;
}

function clientXToReplayBar(clientX, geom) {
  const bars = getAllReplayBars();
  if (!geom || bars.length === 0) return null;
  const localX = clientX - geom.plotRect.left;
  if (localX < 0 || localX > geom.plotRect.width) return null;

  if (geom.coords && typeof geom.coords.xToLogical === 'function' && geom.coords.barCount > 0) {
    const logical = Math.round(geom.coords.xToLogical(localX));
    const clampedIdx = Math.max(0, Math.min(geom.coords.barCount - 1, logical));
    const t = geom.coords.logicalToTime(clampedIdx);
    const bar = findReplayBarByTime(bars, t);
    if (bar) return bar;
  }

  const vr = state.chart && typeof state.chart.getVisibleRange === 'function'
    ? state.chart.getVisibleRange()
    : null;
  if (!vr || !(vr.to > vr.from)) return null;
  const frac = Math.max(0, Math.min(1, localX / geom.plotRect.width));
  const targetTime = vr.from + frac * (vr.to - vr.from);
  return findReplayBarByTime(bars, targetTime);
}

function formatReplayTime(ms) {
  if (!Number.isFinite(ms)) return '--';
  const d = new Date(ms);
  const tf = replayState.timeframe || state.selectedTimeframe || '15m';
  const isDaily = tf === '1d' || tf === '1w' || tf === '1M';
  if (isDaily) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function toDatetimeLocalValue(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatReplayPrice(p) {
  const n = Number(p);
  if (!Number.isFinite(n)) return '--';
  if (n >= 1000) return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 1) return n.toFixed(4);
  return n.toFixed(6);
}

function getReplayRangeIndices() {
  const bars = getAllReplayBars();
  if (bars.length === 0) return { bars, startIdx: 0, endIdx: 0, cursorIdx: 0 };
  const startIdx = replayState.startTime != null
    ? Math.max(0, findReplayBarIndex(bars, replayState.startTime))
    : 0;
  const endIdx = replayState.endTime != null
    ? Math.max(startIdx, findReplayBarIndex(bars, replayState.endTime))
    : bars.length - 1;
  const rawCursorIdx = replayState.cursorTime != null
    ? findReplayBarIndex(bars, replayState.cursorTime)
    : startIdx;
  const cursorIdx = Math.max(0, Math.min(bars.length - 1, rawCursorIdx < 0 ? startIdx : rawCursorIdx));
  return { bars, startIdx, endIdx, cursorIdx };
}

function ensureReplayChartBindings() {
  if (!state.chart || typeof state.chart.on !== 'function') return;
  if (replayState._boundChart === state.chart) return;

  // Clean up previous chart listeners if chart was recreated
  for (const unsub of replayState._unsubs) {
    try { if (typeof unsub === 'function') unsub(); } catch (_) {}
  }
  replayState._unsubs = [];
  replayState._boundChart = state.chart;

  replayState._unsubs.push(
    state.chart.on('replay:start', (payload) => {
      if (!payload) return;
      replayState.active = true;
      replayState.playing = false;
      replayState.symbol = state.selectedSymbol;
      replayState.timeframe = state.selectedTimeframe;
      replayState.cursorTime = payload.cursorTime;
      if (replayState.startTime == null) replayState.startTime = payload.cursorTime;
      const bars = getAllReplayBars();
      replayState.allBars = bars;
      const bar = findReplayBarByTime(bars, payload.cursorTime);
      if (bar) {
        replayState.currentPrice = bar.close;
        updatePriceDisplay(bar.close, bar.time, bar);
      }
      if (payload.clamped) {
        showToast('Selected start time is before loaded history — clamped to earliest available bar.', 'warning');
      }
      updateDemoOrderPreview();
      renderReplayUI();
    }),

    state.chart.on('replay:step', (payload) => {
      if (!payload) return;
      replayState.active = true;
      replayState.cursorTime = payload.cursorTime;
      const bars = getAllReplayBars();
      replayState.allBars = bars;
      const bar = findReplayBarByTime(bars, payload.cursorTime);
      if (bar) {
        replayState.currentPrice = bar.close;
        updatePriceDisplay(bar.close, bar.time, bar);
        updateDemoOrderPreview();
        updateDemoLivePnL(replayState.symbol, bar.close);
        forwardDemoReplayStep(bar);
      }

      // Enforce user-selected End boundary (without restoring Live / spoiling future bars!)
      if (replayState.endTime != null) {
        const nextBarTime = state.chart.replay && state.chart.replay.state
          ? state.chart.replay.state.nextTime
          : null;
        if (payload.cursorTime >= replayState.endTime || (nextBarTime != null && nextBarTime > replayState.endTime)) {
          if (state.chart.replay) state.chart.replay.pause();
          replayState.playing = false;
          showToast(`Replay reached end point (${formatReplayTime(payload.cursorTime)}).`, 'info', 3000);
        }
      }
      renderReplayUI();
    }),

    state.chart.on('replay:play', () => {
      replayState.playing = true;
      renderReplayUI();
    }),

    state.chart.on('replay:pause', () => {
      replayState.playing = false;
      renderReplayUI();
    }),

    state.chart.on('replay:end', (payload) => {
      if (replayState._suppressNextEnd) {
        replayState._suppressNextEnd = false;
        return;
      }
      const reason = payload && payload.reason;
      replayState.active = false;
      replayState.playing = false;
      replayState.cursorTime = null;
      replayState.currentPrice = null;

      if (reason === 'finished') {
        showToast('Replay reached the latest candle (back to Live).', 'info', 3000);
        closeReplayToolbarState();
      } else if (reason === 'market') {
        closeReplayToolbarState();
      } else if (reason === 'stopped' && !replayState.pickMode) {
        closeReplayToolbarState();
      }
      renderReplayUI();
    }),

    state.chart.on('viewport:changed', () => {
      if (shouldShowReplayOverlay()) {
        renderReplayOverlay();
      }
    }),
  );

  if (!replayState._domBound) {
    replayState._domBound = true;
    const wrapper = document.querySelector('#view-chart .chart-wrapper');
    if (wrapper) {
      wrapper.addEventListener('pointerdown', onReplayWrapperPointerDown, true);
      wrapper.addEventListener('pointermove', onReplayWrapperPointerMove, true);
      wrapper.addEventListener('pointerup', onReplayWrapperPointerUp, true);
      wrapper.addEventListener('pointerleave', onReplayWrapperPointerLeave, true);
      wrapper.addEventListener('click', onReplayWrapperClick, true);
    }
    document.addEventListener('keydown', onReplayKeyDown);
    window.addEventListener('resize', () => {
      if (shouldShowReplayOverlay()) renderReplayOverlay();
    });
  }
}

function shouldShowReplayOverlay() {
  if (replayState.pickMode) return true;
  if (replayState.toolbarOpen && !replayState.active && (replayState.startTime != null || replayState.endTime != null)) {
    return true;
  }
  return false;
}

function closeReplayToolbarState() {
  replayState.toolbarOpen = false;
  replayState.active = false;
  replayState.playing = false;
  replayState.pickMode = null;
  replayState.startTime = null;
  replayState.endTime = null;
  replayState.cursorTime = null;
  replayState.currentPrice = null;
  replayState.hoverBar = null;
  replayState.pickingEndResume = null;
  closeReplayRangePopover();
}

function isEventInsideChartPlot(e) {
  const geom = getReplayPlotGeometry();
  if (!geom) return false;
  return (
    e.clientX >= geom.plotRect.left &&
    e.clientX <= geom.plotRect.right &&
    e.clientY >= geom.plotRect.top &&
    e.clientY <= geom.plotRect.bottom
  );
}

function onReplayWrapperPointerDown(e) {
  if (!replayState.pickMode) return;
  if (e.button !== 0) return;
  replayState._dragStart = { x: e.clientX, y: e.clientY };
  replayState._lastClickSuppressed = false;
}

function onReplayWrapperPointerMove(e) {
  if (!replayState.pickMode) return;
  if (replayState._dragStart) {
    const dist = Math.hypot(e.clientX - replayState._dragStart.x, e.clientY - replayState._dragStart.y);
    if (dist > 5) {
      replayState._lastClickSuppressed = true;
    }
  }
  const geom = getReplayPlotGeometry();
  if (!geom || !isEventInsideChartPlot(e)) {
    replayState.hoverBar = null;
    renderReplayOverlay();
    return;
  }
  replayState.hoverBar = clientXToReplayBar(e.clientX, geom);
  renderReplayOverlay();
}

function onReplayWrapperPointerUp() {
  if (!replayState.pickMode) return;
  replayState._dragStart = null;
}

function onReplayWrapperPointerLeave() {
  if (!replayState.pickMode) return;
  replayState.hoverBar = null;
  renderReplayOverlay();
}

function onReplayWrapperClick(e) {
  if (!replayState.pickMode) return;
  if (replayState._lastClickSuppressed) {
    replayState._lastClickSuppressed = false;
    return;
  }
  if (!isEventInsideChartPlot(e)) return;

  const geom = getReplayPlotGeometry();
  const bar = clientXToReplayBar(e.clientX, geom);
  if (!bar) return;

  // Swallow click so it doesn't select drawings underneath while picking replay cut bar
  e.preventDefault();
  e.stopPropagation();

  if (replayState.pickMode === 'start') {
    if (replayState.endTime != null && bar.time >= replayState.endTime) {
      showToast('Start bar must be before the selected End bar (End cleared).', 'warning');
      replayState.endTime = null;
    }
    replayState.pickMode = null;
    replayState.hoverBar = null;
    replayState.pickingEndResume = null;
    replayState.startTime = bar.time;
    const endHint = replayState.endTime != null
      ? ` → ${formatReplayTime(replayState.endTime)}. Press Play to start.`
      : '. Pick End or press Play to start.';
    showToast(`Start set to ${formatReplayTime(bar.time)}${endHint}`, 'success', 3000);
    renderReplayUI();
  } else if (replayState.pickMode === 'end') {
    const anchorStart = replayState.pickingEndResume
      ? replayState.pickingEndResume.cursorTime
      : replayState.startTime;
    if (anchorStart != null && bar.time <= anchorStart) {
      showToast('End bar must be after the Start / current bar.', 'warning');
      return;
    }
    replayState.endTime = bar.time;
    replayState.pickingEndResume = null;
    replayState.hoverBar = null;
    if (replayState.startTime == null) {
      replayState.pickMode = 'start';
      showToast(`End set to ${formatReplayTime(bar.time)} — now click a bar for Start.`, 'success', 3000);
    } else {
      replayState.pickMode = null;
      showToast(`Range set: ${formatReplayTime(replayState.startTime)} → ${formatReplayTime(bar.time)}. Press Play to start.`, 'success', 3000);
    }
    renderReplayUI();
  }
}

function onReplayKeyDown(e) {
  if (e.key !== 'Escape') return;
  if (!replayState.toolbarOpen) return;

  const pop = document.getElementById('replay-range-popover');
  if (pop && pop.style.display !== 'none') {
    closeReplayRangePopover();
    e.stopPropagation();
    return;
  }

  if (replayState.pickMode) {
    e.stopPropagation();
    cancelReplayPickMode();
  }
}

function cancelReplayPickMode() {
  const resume = replayState.pickingEndResume;
  replayState.pickingEndResume = null;
  replayState.pickMode = null;
  replayState.hoverBar = null;

  if (resume) {
    startReplayAt(resume.cursorTime, { keepStart: true, keepEnd: true, silent: true });
    return;
  }

  if (!replayState.active && replayState.startTime == null && replayState.endTime == null) {
    stopReplayMode();
    return;
  }
  renderReplayUI();
}

async function toggleReplayMode() {
  if (replayState.toolbarOpen || replayState.active) {
    stopReplayMode();
    return;
  }
  if (!state.token) {
    openAuthModal('login');
    return;
  }
  if (!state.chart || !state.chart.replay) {
    showToast('Chart is still loading — try Replay again in a moment.', 'warning');
    return;
  }

  ensureReplayChartBindings();
  const bars = getAllReplayBars();
  if (bars.length < 5) {
    showToast('Need historical candles loaded on the chart to start Replay.', 'warning');
    return;
  }

  replayState.toolbarOpen = true;
  replayState.symbol = state.selectedSymbol;
  replayState.timeframe = state.selectedTimeframe;
  replayState.allBars = bars;
  replayState.startTime = null;
  replayState.endTime = null;
  replayState.cursorTime = null;
  replayState.pickMode = 'start';
  replayState.hoverBar = null;

  renderReplayUI();
  showToast('Click any bar on the chart to start replay (or click End / Range).', 'info', 3500);
}

function enterReplayPickMode(mode) {
  if (!state.chart || !state.chart.replay) return;
  ensureReplayChartBindings();
  closeReplayRangePopover();

  // Clicking active pick button again cancels picking
  if (replayState.pickMode === mode) {
    cancelReplayPickMode();
    return;
  }

  replayState.toolbarOpen = true;
  replayState.hoverBar = null;

  // Whenever editing the range (Start or End), show the full uncut chart so nothing is hidden!
  if (replayState.active && state.chart.replay.state && state.chart.replay.state.active) {
    const savedCursor = replayState.cursorTime || replayState.startTime;
    replayState.allBars = getAllReplayBars();
    if (mode === 'end') {
      replayState.pickingEndResume = { cursorTime: savedCursor, wasPlaying: replayState.playing };
    }
    replayState._suppressNextEnd = true;
    state.chart.replay.stop();
    replayState.active = false;
    replayState.playing = false;
  }

  replayState.pickMode = mode === 'end' ? 'end' : 'start';
  if (mode === 'start') {
    replayState.pickingEndResume = null;
  }

  renderReplayUI();
}

function clearReplayEnd() {
  replayState.endTime = null;
  renderReplayUI();
  showToast('Replay end limit cleared (plays to live edge).', 'info', 2200);
}

async function startReplayAt(fromTimeMs, opts = {}) {
  if (!state.chart || !state.chart.replay || !Number.isFinite(fromTimeMs)) return;
  ensureReplayChartBindings();

  const { keepStart = false, keepEnd = false, silent = false, autoPlay = false } = opts;
  if (!keepStart) replayState.startTime = fromTimeMs;
  if (!keepEnd) replayState.endTime = null;
  replayState.symbol = state.selectedSymbol;
  replayState.timeframe = state.selectedTimeframe;

  try {
    await state.chart.replay.start({ from: fromTimeMs });
    if (replayState.startTime == null) replayState.startTime = fromTimeMs;
    replayState.allBars = getAllReplayBars();
    if (autoPlay && state.chart.replay) {
      state.chart.replay.play(replayState.speedMs);
      replayState.playing = true;
    }
    renderReplayUI();
    if (!silent) {
      const endLabel = replayState.endTime != null ? ` → ${formatReplayTime(replayState.endTime)}` : '';
      showToast(`Replay started at ${formatReplayTime(replayState.cursorTime || fromTimeMs)}${endLabel}`, 'success', 2800);
    }
  } catch (err) {
    showToast(err.message || 'Could not start replay at selected bar', 'error');
  }
}

function stopReplayMode() {
  const wasActive = replayState.active;
  replayState._suppressNextEnd = false;
  if (state.chart && state.chart.replay && state.chart.replay.state && state.chart.replay.state.active) {
    state.chart.replay.stop();
  }
  closeReplayToolbarState();
  renderReplayUI();
  if (wasActive) {
    showToast('Exited Replay Mode (back to Live).', 'info', 2000);
  }
}

async function toggleReplayPlay() {
  if (!state.chart || !state.chart.replay) return;
  if (!replayState.active) {
    if (replayState.startTime != null) {
      replayState.pickMode = null;
      replayState.hoverBar = null;
      replayState.pickingEndResume = null;
      await startReplayAt(replayState.startTime, { keepStart: true, keepEnd: true, autoPlay: true });
    } else {
      showToast('Pick a Start bar on the chart first (or use Range).', 'warning', 2500);
    }
    return;
  }
  if (replayState.playing) {
    state.chart.replay.pause();
  } else {
    if (replayState.endTime != null && replayState.cursorTime != null && replayState.cursorTime >= replayState.endTime) {
      showToast('Already at the selected End bar. Pick a later End, clear End, or step back.', 'info', 3000);
      return;
    }
    state.chart.replay.play(replayState.speedMs);
  }
}

function pauseReplay() {
  if (state.chart && state.chart.replay) {
    state.chart.replay.pause();
  }
  replayState.playing = false;
  renderReplayUI();
}

function setReplaySpeed(ms) {
  replayState.speedMs = Number(ms) || 800;
  if (state.chart && state.chart.replay && replayState.playing) {
    state.chart.replay.play(replayState.speedMs);
  }
}

async function stepReplayForward() {
  if (!state.chart || !state.chart.replay) return;
  if (!replayState.active) {
    if (replayState.startTime != null) {
      replayState.pickMode = null;
      replayState.hoverBar = null;
      replayState.pickingEndResume = null;
      await startReplayAt(replayState.startTime, { keepStart: true, keepEnd: true });
    }
    return;
  }
  if (replayState.endTime != null) {
    const nextBarTime = state.chart.replay.state ? state.chart.replay.state.nextTime : null;
    if ((replayState.cursorTime != null && replayState.cursorTime >= replayState.endTime) ||
        (nextBarTime != null && nextBarTime > replayState.endTime)) {
      pauseReplay();
      showToast(`Replay reached end point (${formatReplayTime(replayState.cursorTime)}).`, 'info', 2500);
      return;
    }
  }
  const ok = state.chart.replay.step();
  if (!ok) {
    pauseReplay();
    showToast('Replay reached the end of loaded candles.', 'info');
  }
}

async function stepReplayBackward() {
  if (!state.chart || !state.chart.replay || !replayState.active) return;
  if (replayState.playing) pauseReplay();
  const { bars, cursorIdx } = getReplayRangeIndices();
  if (cursorIdx <= 0 || bars.length === 0) {
    showToast('Already at the earliest loaded bar.', 'info', 2000);
    return;
  }
  const prevBar = bars[cursorIdx - 1];
  await startReplayAt(prevBar.time, {
    keepStart: replayState.startTime != null && prevBar.time >= replayState.startTime,
    keepEnd: true,
    silent: true,
  });
}

function onReplayScrubInput(val) {
  replayState._scrubbing = true;
  const idx = Number(val);
  const { bars, startIdx, endIdx } = getReplayRangeIndices();
  const bar = bars[idx];
  const label = document.getElementById('replay-progress-label');
  if (bar && label) {
    const rel = Math.max(1, idx - startIdx + 1);
    const total = Math.max(1, endIdx - startIdx + 1);
    label.textContent = `${formatReplayTime(bar.time)} · ${rel}/${total}`;
  }
}

async function onReplayScrubChange(val) {
  replayState._scrubbing = false;
  const idx = Number(val);
  const { bars } = getReplayRangeIndices();
  const bar = bars[idx];
  if (!bar) return;
  if (replayState.playing) pauseReplay();
  await startReplayAt(bar.time, { keepStart: true, keepEnd: true, silent: true });
}

function toggleReplayRangePopover(e) {
  if (e) e.stopPropagation();
  const pop = document.getElementById('replay-range-popover');
  if (!pop) return;
  const open = pop.style.display === 'none';
  if (open) {
    syncReplayRangeInputs();
    pop.style.display = 'flex';
    if (!replayState._popoverOutsideHandler) {
      replayState._popoverOutsideHandler = (ev) => {
        const p = document.getElementById('replay-range-popover');
        const btn = document.getElementById('replay-range-btn');
        if (p && !p.contains(ev.target) && ev.target !== btn) {
          closeReplayRangePopover();
        }
      };
      document.addEventListener('click', replayState._popoverOutsideHandler);
    }
  } else {
    closeReplayRangePopover();
  }
}

function closeReplayRangePopover() {
  const pop = document.getElementById('replay-range-popover');
  if (pop) pop.style.display = 'none';
  if (replayState._popoverOutsideHandler) {
    document.removeEventListener('click', replayState._popoverOutsideHandler);
    replayState._popoverOutsideHandler = null;
  }
}

function syncReplayRangeInputs() {
  const fromEl = document.getElementById('replay-from-input');
  const toEl = document.getElementById('replay-to-input');
  const bars = getAllReplayBars();
  const defaultFrom = replayState.startTime || replayState.cursorTime || (bars.length > 0 ? bars[Math.max(0, bars.length - 100)].time : null);
  if (fromEl) fromEl.value = defaultFrom ? toDatetimeLocalValue(defaultFrom) : '';
  if (toEl) toEl.value = replayState.endTime ? toDatetimeLocalValue(replayState.endTime) : '';
}

function applyReplayPreset(preset) {
  const bars = getAllReplayBars();
  if (bars.length === 0) return;
  const lastTime = bars[bars.length - 1].time;
  let fromMs = lastTime;
  if (preset === '100bars') {
    fromMs = bars[Math.max(0, bars.length - 100)].time;
  } else if (preset === '24h') {
    fromMs = lastTime - 24 * 60 * 60 * 1000;
  } else if (preset === '7d') {
    fromMs = lastTime - 7 * 24 * 60 * 60 * 1000;
  }
  const fromEl = document.getElementById('replay-from-input');
  const toEl = document.getElementById('replay-to-input');
  if (fromEl) fromEl.value = toDatetimeLocalValue(fromMs);
  if (toEl) toEl.value = '';
}

async function applyReplayRangeFromInputs() {
  const fromEl = document.getElementById('replay-from-input');
  const toEl = document.getElementById('replay-to-input');
  const fromVal = fromEl ? fromEl.value : '';
  const toVal = toEl ? toEl.value : '';
  if (!fromVal) {
    showToast('Please select a Start (From) date and time.', 'warning');
    return;
  }
  const fromMs = new Date(fromVal).getTime();
  if (!Number.isFinite(fromMs)) {
    showToast('Invalid Start date/time.', 'error');
    return;
  }
  let toMs = null;
  if (toVal) {
    toMs = new Date(toVal).getTime();
    if (!Number.isFinite(toMs) || toMs <= fromMs) {
      showToast('End (To) must be after Start (From).', 'warning');
      return;
    }
  }
  closeReplayRangePopover();
  // If replay was already cut, restore the full uncut chart so the new range is previewed cleanly
  if (replayState.active && state.chart && state.chart.replay && state.chart.replay.state && state.chart.replay.state.active) {
    replayState._suppressNextEnd = true;
    state.chart.replay.stop();
    replayState.active = false;
    replayState.playing = false;
  }
  replayState.toolbarOpen = true;
  replayState.pickMode = null;
  replayState.pickingEndResume = null;
  replayState.hoverBar = null;
  replayState.startTime = fromMs;
  replayState.endTime = toMs;

  // Pan/zoom chart to show the chosen range if it's inside loaded bars
  const bars = getAllReplayBars();
  if (bars.length > 1 && state.chart && typeof state.chart.setVisibleRange === 'function') {
    const oldest = bars[0].time;
    const newest = bars[bars.length - 1].time;
    if (fromMs >= oldest && fromMs <= newest) {
      const rangeEnd = toMs != null ? Math.min(toMs, newest) : newest;
      const span = Math.max(rangeEnd - fromMs, (bars[1].time - bars[0].time) * 20);
      const pad = span * 0.15;
      try {
        state.chart.setVisibleRange({
          from: Math.max(oldest, fromMs - pad),
          to: Math.min(newest, rangeEnd + pad),
        });
      } catch (_) {}
    }
  }

  renderReplayUI();
  const endLabel = toMs != null ? ` → ${formatReplayTime(toMs)}` : '';
  showToast(`Range set: ${formatReplayTime(fromMs)}${endLabel}. Press Play to start replay.`, 'success', 3000);
}

async function forwardDemoReplayStep(bar) {
  if (!(demoState.activeAccountId && demoState.summary && demoState.summary.account.mode === 'replay' && demoState.summary.account.status === 'active')) {
    return;
  }
  try {
    const res = await apiCall(`/api/v1/demo/accounts/${demoState.activeAccountId}/replay/step`, {
      method: 'POST',
      body: JSON.stringify({
        symbol: replayState.symbol,
        low: bar.low,
        high: bar.high,
        close: bar.close,
      }),
    });
    if (res.triggered_liquidations || res.triggered_stops || res.triggered_takes || res.filled_orders) {
      showToast(
        `Replay event: ${res.filled_orders} fill, ${res.triggered_takes} TP, ${res.triggered_stops} SL, ${res.triggered_liquidations} liq`,
        res.triggered_liquidations ? 'error' : 'info',
        3500
      );
      refreshDemoSummary(true);
    } else {
      renderDemoSubContent();
    }
  } catch (err) {
    console.warn('Replay server step error:', err);
  }
}

function renderReplayOverlay() {
  const overlay = document.getElementById('replay-pick-overlay');
  const wrapper = document.querySelector('#view-chart .chart-wrapper');
  const pickLine = document.getElementById('replay-pick-line');
  const pickPill = document.getElementById('replay-pick-pill');
  const pickShade = document.getElementById('replay-pick-shade');
  const anchorLine = document.getElementById('replay-anchor-line');
  const anchorPill = document.getElementById('replay-anchor-pill');
  const windowShade = document.getElementById('replay-window-shade');
  const hint = document.getElementById('replay-pick-hint');

  if (!overlay || !wrapper) return;

  const isPreview = !replayState.pickMode && !replayState.active && replayState.toolbarOpen &&
    (replayState.startTime != null || replayState.endTime != null);

  if (!replayState.pickMode && !isPreview) {
    overlay.style.display = 'none';
    wrapper.classList.remove('replay-picking');
    return;
  }

  overlay.style.display = 'block';
  wrapper.classList.toggle('replay-picking', Boolean(replayState.pickMode));

  const geom = getReplayPlotGeometry();
  const isEnd = replayState.pickMode === 'end';

  if (hint) {
    hint.style.display = 'block';
    hint.classList.toggle('is-end', isEnd);
    if (isPreview) {
      hint.textContent = replayState.startTime != null
        ? (replayState.endTime != null
          ? `Range preview · Press ▶ Play to cut & start replay`
          : `Start pinned · Click 🏁 End to set end or ▶ Play to start`)
        : `End pinned · Click ✂ Start to set start`;
    } else {
      hint.textContent = isEnd
        ? 'Click a bar on the chart to set replay END · Esc to cancel'
        : 'Click a bar on the chart to set replay START · Esc to cancel';
    }
  }

  if (!geom) {
    if (pickLine) pickLine.style.display = 'none';
    if (pickShade) pickShade.style.display = 'none';
    if (anchorLine) anchorLine.style.display = 'none';
    if (windowShade) windowShade.style.display = 'none';
    return;
  }

  const plotRight = geom.left + geom.width;

  // Helper to position a vertical marker line cleanly within plot bounds
  const drawMarkerLine = (lineEl, pillEl, x, label, { isEndStyle, isSolid, pillTop }) => {
    if (!lineEl || x == null || x < geom.left || x > plotRight) {
      if (lineEl) lineEl.style.display = 'none';
      return;
    }
    lineEl.style.display = 'block';
    lineEl.classList.toggle('is-end', Boolean(isEndStyle));
    lineEl.classList.toggle('is-anchor', Boolean(isSolid));
    lineEl.style.left = `${x}px`;
    lineEl.style.top = `${geom.top}px`;
    lineEl.style.height = `${geom.height}px`;
    if (pillEl) {
      pillEl.textContent = label;
      pillEl.classList.toggle('flip-left', x > plotRight - 210);
      pillEl.style.top = `${pillTop}px`;
    }
  };

  // Mode 1: Staged range preview on the full uncut chart (before pressing Play)
  if (isPreview) {
    const startX = replayState.startTime != null ? timeToOverlayX(replayState.startTime, geom) : null;
    const endX = replayState.endTime != null ? timeToOverlayX(replayState.endTime, geom) : null;

    drawMarkerLine(
      anchorLine,
      anchorPill,
      startX,
      `START · ${formatReplayTime(replayState.startTime)}`,
      { isEndStyle: false, isSolid: true, pillTop: 34 }
    );
    drawMarkerLine(
      pickLine,
      pickPill,
      endX,
      `END · ${formatReplayTime(replayState.endTime)}`,
      { isEndStyle: true, isSolid: true, pillTop: 8 }
    );

    if (pickShade) {
      if (endX != null && endX < plotRight) {
        const sx = Math.max(geom.left, endX);
        pickShade.style.display = 'block';
        pickShade.style.left = `${sx}px`;
        pickShade.style.top = `${geom.top}px`;
        pickShade.style.width = `${Math.max(0, plotRight - sx)}px`;
        pickShade.style.height = `${geom.height}px`;
      } else {
        pickShade.style.display = 'none';
      }
    }

    if (windowShade && startX != null) {
      const leftEdge = Math.max(geom.left, startX);
      const rightEdge = endX != null ? Math.min(plotRight, endX) : plotRight;
      if (rightEdge > leftEdge) {
        windowShade.style.display = 'block';
        windowShade.style.left = `${leftEdge}px`;
        windowShade.style.top = `${geom.top}px`;
        windowShade.style.width = `${rightEdge - leftEdge}px`;
        windowShade.style.height = `${geom.height}px`;
      } else {
        windowShade.style.display = 'none';
      }
    } else if (windowShade) {
      windowShade.style.display = 'none';
    }
    return;
  }

  // Mode 2: Interactive hover cut-line picker (picking START or END)
  const anchorTime = isEnd
    ? (replayState.pickingEndResume ? replayState.pickingEndResume.cursorTime : replayState.startTime)
    : replayState.endTime;
  const anchorX = anchorTime != null ? timeToOverlayX(anchorTime, geom) : null;

  drawMarkerLine(
    anchorLine,
    anchorPill,
    anchorX,
    `${isEnd ? 'START' : 'END'} · ${formatReplayTime(anchorTime)}`,
    { isEndStyle: !isEnd, isSolid: true, pillTop: 34 }
  );

  const hoverBar = replayState.hoverBar;
  const hoverX = hoverBar ? timeToOverlayX(hoverBar.time, geom) : null;

  if (hoverBar && hoverX != null && hoverX >= geom.left && hoverX <= plotRight) {
    drawMarkerLine(
      pickLine,
      pickPill,
      hoverX,
      `${isEnd ? 'END' : 'START'} · ${formatReplayTime(hoverBar.time)} · $${formatReplayPrice(hoverBar.close)}`,
      { isEndStyle: isEnd, isSolid: false, pillTop: 8 }
    );

    if (pickShade) {
      pickShade.style.display = 'block';
      pickShade.style.left = `${hoverX}px`;
      pickShade.style.top = `${geom.top}px`;
      pickShade.style.width = `${Math.max(0, plotRight - hoverX)}px`;
      pickShade.style.height = `${geom.height}px`;
    }

    if (windowShade && anchorX != null) {
      const leftEdge = Math.max(geom.left, Math.min(anchorX, hoverX));
      const rightEdge = Math.min(plotRight, Math.max(anchorX, hoverX));
      if (rightEdge > leftEdge && ((isEnd && hoverX > anchorX) || (!isEnd && hoverX < anchorX))) {
        windowShade.style.display = 'block';
        windowShade.style.left = `${leftEdge}px`;
        windowShade.style.top = `${geom.top}px`;
        windowShade.style.width = `${rightEdge - leftEdge}px`;
        windowShade.style.height = `${geom.height}px`;
      } else {
        windowShade.style.display = 'none';
      }
    } else if (windowShade) {
      windowShade.style.display = 'none';
    }
  } else {
    if (pickLine) pickLine.style.display = 'none';
    if (pickShade) pickShade.style.display = 'none';
    if (windowShade) windowShade.style.display = 'none';
  }
}

function renderReplayUI() {
  const barEl = document.getElementById('replay-toolbar');
  const toggleBtn = document.getElementById('replay-toggle-btn');
  const modeBadge = document.getElementById('replay-mode-badge');
  const jumpBtn = document.getElementById('replay-jump-btn');
  const endBtn = document.getElementById('replay-end-pick-btn');
  const clearEndBtn = document.getElementById('replay-clear-end-btn');
  const backBtn = document.getElementById('replay-back-btn');
  const playBtn = document.getElementById('replay-play-btn');
  const stepBtn = document.getElementById('replay-step-btn');
  const scrubberWrap = document.getElementById('replay-scrubber-wrap');
  const scrubber = document.getElementById('replay-scrubber');
  const speedSel = document.getElementById('replay-speed-select');

  const showToolbar = replayState.toolbarOpen || replayState.active;
  if (barEl) barEl.style.display = showToolbar ? 'flex' : 'none';
  if (toggleBtn) toggleBtn.classList.toggle('active', showToolbar);

  if (modeBadge) {
    if (replayState.pickMode === 'start') {
      modeBadge.textContent = '✂ PICK START';
      modeBadge.className = 'badge badge-info';
    } else if (replayState.pickMode === 'end') {
      modeBadge.textContent = '🏁 PICK END';
      modeBadge.className = 'badge badge-danger';
    } else if (!replayState.active && replayState.startTime != null) {
      modeBadge.textContent = 'READY';
      modeBadge.className = 'badge badge-info';
    } else {
      modeBadge.textContent = '⏪ REPLAY';
      modeBadge.className = 'badge badge-warning';
    }
  }

  if (jumpBtn) {
    jumpBtn.classList.toggle('active', replayState.pickMode === 'start');
    jumpBtn.textContent = replayState.startTime != null
      ? `✂ ${formatReplayTime(replayState.startTime)}`
      : '✂ Start';
  }
  if (endBtn) {
    endBtn.classList.toggle('active', replayState.pickMode === 'end');
    endBtn.classList.toggle('has-end', replayState.endTime != null);
    endBtn.textContent = replayState.endTime != null
      ? `🏁 ${formatReplayTime(replayState.endTime)}`
      : '🏁 End';
  }
  if (clearEndBtn) clearEndBtn.style.display = replayState.endTime != null ? 'inline-flex' : 'none';

  const canStartOrControl = !replayState.pickMode && (replayState.active || replayState.startTime != null);
  if (backBtn) backBtn.disabled = !(replayState.active && !replayState.pickMode);
  if (playBtn) {
    playBtn.disabled = !canStartOrControl;
    playBtn.textContent = replayState.playing ? '⏸ Pause' : '▶ Play';
  }
  if (stepBtn) stepBtn.disabled = !canStartOrControl;
  if (speedSel) speedSel.value = String(replayState.speedMs);

  const { bars, startIdx, endIdx, cursorIdx } = getReplayRangeIndices();
  if (scrubberWrap && scrubber) {
    if (replayState.active && bars.length > 1) {
      scrubberWrap.style.display = 'flex';
      scrubber.min = String(startIdx);
      scrubber.max = String(endIdx);
      if (!replayState._scrubbing) {
        scrubber.value = String(Math.max(startIdx, Math.min(endIdx, cursorIdx)));
      }
    } else {
      scrubberWrap.style.display = 'none';
    }
  }

  renderReplayProgress();
  renderReplayOverlay();
}

function renderReplayProgress() {
  const el = document.getElementById('replay-progress-label');
  if (!el || replayState._scrubbing) return;
  if (replayState.pickMode === 'start') {
    el.textContent = 'Click chart bar to set Start';
    return;
  }
  if (replayState.pickMode === 'end') {
    el.textContent = 'Click chart bar to set End';
    return;
  }
  if (!replayState.active) {
    if (replayState.startTime != null) {
      const { startIdx, endIdx } = getReplayRangeIndices();
      const total = Math.max(1, endIdx - startIdx + 1);
      el.textContent = replayState.endTime != null
        ? `${total} bars ready`
        : `${total} bars ready (to live)`;
    } else {
      el.textContent = 'Ready';
    }
    return;
  }
  const { startIdx, endIdx, cursorIdx } = getReplayRangeIndices();
  const rel = Math.max(1, cursorIdx - startIdx + 1);
  const total = Math.max(1, endIdx - startIdx + 1);
  const tLabel = replayState.cursorTime ? formatReplayTime(replayState.cursorTime) : '--';
  el.textContent = `${tLabel} · ${rel}/${total}`;
}
