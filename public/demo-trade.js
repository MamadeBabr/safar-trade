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
  active: false,
  playing: false,
  speedMs: 800,
  bars: [],
  cursor: 0,
  timer: null,
  symbol: null,
  timeframe: null,
};

function getDemoMarkPrice(symbol) {
  const sym = String(symbol || state.selectedSymbol || '').toUpperCase();
  if (replayState.active && replayState.symbol === sym && replayState.cursor > 0 && replayState.bars.length > 0) {
    return replayState.bars[Math.min(replayState.cursor - 1, replayState.bars.length - 1)].close;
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
// HISTORICAL CANDLE REPLAY CONTROLLER
// ==============================================================================
async function toggleReplayMode() {
  if (replayState.active) {
    stopReplayMode();
    return;
  }
  if (!state.token) {
    openAuthModal('login');
    return;
  }
  const symbol = state.selectedSymbol;
  const tf = state.selectedTimeframe || '15m';
  try {
    const res = await apiCall(`/api/v1/data/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(tf)}&countback=300`);
    const bars = (res?.candles || []).map(normalizeCandleBar).filter(b => Number.isFinite(b.time) && b.time > 0).sort((a, b) => a.time - b.time);
    if (bars.length < 30) {
      showToast('Need at least 30 historical candles to start Replay.', 'warning');
      return;
    }
    replayState.active = true;
    replayState.playing = false;
    replayState.bars = bars;
    replayState.symbol = symbol;
    replayState.timeframe = tf;
    replayState.cursor = Math.floor(bars.length * 0.45);

    const barEl = document.getElementById('replay-toolbar');
    if (barEl) barEl.style.display = 'flex';
    const toggleBtn = document.getElementById('replay-toggle-btn');
    if (toggleBtn) toggleBtn.classList.add('active');

    loadCandleHistory();
    renderReplayProgress();
    showToast(`Replay started on ${symbol} (${tf}) — bar ${replayState.cursor}/${replayState.bars.length}`, 'success');
  } catch (err) {
    showToast(err.message || 'Could not start replay mode', 'error');
  }
}

function stopReplayMode() {
  pauseReplay();
  replayState.active = false;
  replayState.bars = [];
  replayState.cursor = 0;
  const barEl = document.getElementById('replay-toolbar');
  if (barEl) barEl.style.display = 'none';
  const toggleBtn = document.getElementById('replay-toggle-btn');
  if (toggleBtn) toggleBtn.classList.remove('active');
  loadCandleHistory();
  showToast('Exited Replay Mode (back to Live).', 'info', 2000);
}

function toggleReplayPlay() {
  if (!replayState.active) return;
  if (replayState.playing) {
    pauseReplay();
  } else {
    replayState.playing = true;
    const btn = document.getElementById('replay-play-btn');
    if (btn) btn.textContent = '⏸ Pause';
    replayState.timer = setInterval(stepReplayForward, replayState.speedMs);
  }
}

function pauseReplay() {
  replayState.playing = false;
  if (replayState.timer) {
    clearInterval(replayState.timer);
    replayState.timer = null;
  }
  const btn = document.getElementById('replay-play-btn');
  if (btn) btn.textContent = '▶ Play';
}

function setReplaySpeed(ms) {
  replayState.speedMs = Number(ms) || 800;
  if (replayState.playing) {
    pauseReplay();
    toggleReplayPlay();
  }
}

async function stepReplayForward() {
  if (!replayState.active) return;
  if (replayState.cursor >= replayState.bars.length) {
    pauseReplay();
    showToast('Replay reached the end of loaded candles.', 'info');
    return;
  }
  const bar = replayState.bars[replayState.cursor];
  replayState.cursor++;
  if (state.velaLiveSub && typeof state.velaLiveSub.fn === 'function') {
    state.velaLiveSub.fn(bar);
  }
  updatePriceDisplay(bar.close, bar.time, bar);
  renderReplayProgress();
  updateDemoOrderPreview();
  updateDemoLivePnL(replayState.symbol, bar.close);

  // If user has an active replay-mode demo account, step server-side triggers!
  if (demoState.activeAccountId && demoState.summary && demoState.summary.account.mode === 'replay' && demoState.summary.account.status === 'active') {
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
}

function renderReplayProgress() {
  const el = document.getElementById('replay-progress-label');
  if (el) el.textContent = `Bar ${replayState.cursor} / ${replayState.bars.length}`;
}
