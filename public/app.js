/**
 * SAFAR TRADE - Frontend Application Logic
 * Vanilla JavaScript implementation for Market Watch, Charting, Auth, Subscriptions, and WebSocket
 */

// =============================================================================
// 1. GLOBAL APPLICATION STATE
// =============================================================================
const state = {
  // Auth & User
  token: localStorage.getItem('safar_token') || '',
  refreshToken: localStorage.getItem('safar_refresh_token') || '',
  user: null,
  subscription: null,

  // Market & Navigation
  activeTab: 'market',
  symbols: [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
    'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT'
  ],
  tickers: {},             // Map: symbol -> { o, h, l, c, v, t, is_closed }
  selectedSymbol: 'BTCUSDT',
  selectedTimeframe: '15m',
  selectedCountback: 100,

  // Charting (Vela Charts - self-hosted)
  chart: null,
  velaProviderRegistered: false,
  velaLiveSub: null,       // { symbol, timeframe, fn }
  chartCandles: [],        // Current array of OHLCV bars
  isChartLoading: false,
  chartLoadId: 0,

  // WebSocket & Polling
  ws: null,
  wsReconnectTimer: null,
  wsSubscribedTopics: new Set(),
  tickerPollTimer: null,

  // Alerts
  alerts: [],
  unreadAlerts: 0,

  // Trending & Notes
  trendingTokens: [],
  trendingFilter: 'all',
  notes: [],
  editingNoteId: null,
};

// =============================================================================
// 2. HTTP API CLIENT & TOKEN REFRESH INTERCEPTOR
// =============================================================================
async function apiCall(endpoint, options = {}) {
  const url = endpoint.startsWith('http') ? endpoint : endpoint;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };

  if (state.token) {
    headers['Authorization'] = `Bearer ${state.token}`;
  }

  let response;
  try {
    response = await fetch(url, { ...options, headers });
  } catch (err) {
    console.error(`Network error requesting ${url}:`, err);
    throw new Error('Network connection failed. Please check your internet or server.');
  }

  // Handle Token Expiry (401 Unauthorized)
  if (response.status === 401 && state.refreshToken) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      headers['Authorization'] = `Bearer ${state.token}`;
      response = await fetch(url, { ...options, headers });
    } else {
      logout();
      showToast('Session expired. Please sign in again.', 'warning');
      throw new Error('Session expired');
    }
  }

  let data = null;
  const contentType = response.headers.get('content-type');
  if (contentType && contentType.includes('application/json')) {
    data = await response.json();
  }

  if (!response.ok) {
    const errorMsg = data?.detail || data?.message || data?.title || `Request failed (${response.status})`;
    const error = new Error(errorMsg);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

async function refreshAccessToken() {
  if (!state.refreshToken) return false;
  try {
    const res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: state.refreshToken }),
    });

    if (!res.ok) return false;

    const tokens = await res.json();
    setTokens(tokens.access_token, tokens.refresh_token);
    return true;
  } catch (err) {
    console.error('Failed to refresh access token:', err);
    return false;
  }
}

function setTokens(access, refresh) {
  state.token = access || '';
  state.refreshToken = refresh || '';
  if (access) {
    localStorage.setItem('safar_token', access);
  } else {
    localStorage.removeItem('safar_token');
  }
  if (refresh) {
    localStorage.setItem('safar_refresh_token', refresh);
  } else {
    localStorage.removeItem('safar_refresh_token');
  }
}

function hasActiveSubscription() {
  if (!state.subscription) return false;
  const status = state.subscription.status?.toLowerCase();
  return status === 'active' || status === 'trialing';
}

// =============================================================================
// 3. AUTHENTICATION & USER MANAGEMENT
// =============================================================================
async function initAuth() {
  if (!state.token) {
    renderUserNav();
    return;
  }

  try {
    const res = await apiCall('/api/v1/auth/me');
    state.user = res.user;
    state.subscription = res.subscription || null;
  } catch (err) {
    console.warn('Could not restore user session:', err.message);
    setTokens('', '');
    state.user = null;
    state.subscription = null;
  }

  renderUserNav();
  updatePaywallBanner();
  initWebSocket();
}

async function handleLogin(email, password) {
  const res = await apiCall('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });

  setTokens(res.access_token, res.refresh_token);
  state.user = res.user;
  state.subscription = res.subscription || null;

  renderUserNav();
  updatePaywallBanner();
  closeAuthModal();
  showToast(`Welcome back, ${res.user.name || res.user.email}!`, 'success');

  // Connect WebSocket & refresh UI
  initWebSocket();
  if (state.activeTab === 'chart') loadCandleHistory();
  if (state.activeTab === 'subscriptions') loadSubscriptionsTab();
  if (state.activeTab === 'events') loadEconomicEvents();
  if (state.activeTab === 'trending') loadTrendingTokens();
  if (state.activeTab === 'notes') loadNotes();
}

async function handleRegister(email, password, fullName) {
  const res = await apiCall('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, name: fullName })
  });

  setTokens(res.access_token, res.refresh_token);
  state.user = res.user;
  state.subscription = res.subscription || null;

  renderUserNav();
  updatePaywallBanner();
  closeAuthModal();
  showToast('Account created successfully! Welcome to Safar Trade.', 'success');

  initWebSocket();
  if (state.activeTab === 'subscriptions') loadSubscriptionsTab();
  if (state.activeTab === 'trending') loadTrendingTokens();
  if (state.activeTab === 'notes') loadNotes();
}

async function logout() {
  if (state.token) {
    try {
      await apiCall('/api/v1/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: state.refreshToken })
      });
    } catch (e) {
      // Ignore logout request errors
    }
  }

  setTokens('', '');
  state.user = null;
  state.subscription = null;

  closeWebSocket();
  renderUserNav();
  updatePaywallBanner();
  showToast('You have been signed out.', 'info');

  if (state.activeTab === 'subscriptions') loadSubscriptionsTab();
  if (state.activeTab === 'trending') loadTrendingTokens();
  if (state.activeTab === 'notes') loadNotes();
}

function renderUserNav() {
  const container = document.getElementById('user-profile-section');
  if (!container) return;

  if (state.user) {
    const isPro = hasActiveSubscription();
    const subLabel = isPro ? 'PRO ACTIVE' : 'NO SUBSCRIPTION';
    const subClass = isPro ? 'sub-pro' : 'sub-free';

    container.innerHTML = `
      <div class="user-badge-group">
        <div class="user-avatar">${(state.user.name || state.user.email)[0].toUpperCase()}</div>
        <div class="user-info-text">
          <span class="user-name">${state.user.name || state.user.email}</span>
          <span class="user-sub-badge ${subClass}">${subLabel}</span>
        </div>
        <button class="btn btn-xs btn-outline" onclick="logout()" title="Logout">Sign Out</button>
      </div>
    `;
  } else {
    container.innerHTML = `
      <button class="btn btn-sm btn-primary" onclick="openAuthModal('login')">
        Sign In / Register
      </button>
    `;
  }
}

function updatePaywallBanner() {
  const banner = document.getElementById('paywall-banner');
  if (!banner) return;

  if (!hasActiveSubscription()) {
    banner.style.display = 'block';
  } else {
    banner.style.display = 'none';
  }
}

// =============================================================================
// 4. NAVIGATION & TABS
// =============================================================================
function switchTab(tabId) {
  state.activeTab = tabId;

  // Update nav buttons
  document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
  const activeBtn = document.getElementById(`tab-btn-${tabId}`);
  if (activeBtn) activeBtn.classList.add('active');

  // Update panels
  document.querySelectorAll('.view-panel').forEach(panel => panel.classList.remove('active'));
  const targetPanel = document.getElementById(`view-${tabId}`);
  if (targetPanel) targetPanel.classList.add('active');

  // Reset alert badge if opening alerts tab
  if (tabId === 'alerts') {
    state.unreadAlerts = 0;
    updateAlertsBadge();
  }

  // Trigger tab-specific loaders & sync WebSocket subscriptions
  if (tabId === 'market') {
    syncSubscriptionsForActiveTab();
    fetchLiveTickers();
  } else if (tabId === 'chart') {
    initChartIfNeeded();
    loadCandleHistory();
  } else if (tabId === 'subscriptions') {
    syncSubscriptionsForActiveTab();
    loadSubscriptionsTab();
  } else if (tabId === 'events') {
    syncSubscriptionsForActiveTab();
    loadEconomicEvents();
  } else if (tabId === 'trending') {
    syncSubscriptionsForActiveTab();
    loadTrendingTokens();
  } else if (tabId === 'notes') {
    syncSubscriptionsForActiveTab();
    loadNotes();
  } else {
    syncSubscriptionsForActiveTab();
  }
}

// =============================================================================
// 5. TAB 1: REAL-TIME MARKET WATCH
// =============================================================================
async function loadSupportedSymbols() {
  try {
    const res = await apiCall('/api/v1/data/symbols');
    if (res && res.symbols && res.symbols.length > 0) {
      state.symbols = res.symbols;
      populateSymbolSelectors();
      syncSubscriptionsForActiveTab();
    }
  } catch (err) {
    console.warn('Failed to load supported symbols, using defaults:', err.message);
  }
}

function populateSymbolSelectors() {
  const select = document.getElementById('chart-symbol-select');
  if (!select) return;

  select.innerHTML = state.symbols.map(s => {
    const selected = s === state.selectedSymbol ? 'selected' : '';
    return `<option value="${s}" ${selected}>${s}</option>`;
  }).join('');

  const countElem = document.getElementById('active-symbols-count');
  if (countElem) {
    countElem.textContent = `Tracking ${state.symbols.length} Symbols`;
  }
}

async function fetchLiveTickers() {
  try {
    const res = await apiCall(`/api/v1/data/tickers?symbols=${state.symbols.slice(0, 12).join(',')}`);
    if (res && res.tickers) {
      Object.entries(res.tickers).forEach(([sym, candle]) => {
        if (candle) {
          updateTickerData(sym, candle, false);
        }
      });
      renderMarketGrid();
    }
  } catch (err) {
    console.warn('Could not fetch tickers:', err.message);
  }
}

function updateTickerData(symbol, candle, flash = true) {
  const prev = state.tickers[symbol];
  state.tickers[symbol] = candle;

  const card = document.getElementById(`ticker-card-${symbol}`);
  if (!card) return;

  const open = parseFloat(candle.o || candle.open || 0);
  const close = parseFloat(candle.c || candle.close || 0);
  const high = parseFloat(candle.h || candle.high || 0);
  const low = parseFloat(candle.l || candle.low || 0);
  const volume = parseFloat(candle.v || candle.volume || 0);

  // 1. Update Price
  const priceElem = card.querySelector('.ticker-price');
  if (priceElem && close > 0) {
    priceElem.textContent = formatPrice(close);
  }

  // 2. Update 24h Change % Badge
  const badgeElem = card.querySelector('.ticker-badge');
  if (badgeElem && open > 0 && close > 0) {
    const changePercent = ((close - open) / open) * 100;
    const isPositive = changePercent >= 0;
    badgeElem.className = `ticker-badge ${isPositive ? 'change-positive' : 'change-negative'}`;
    badgeElem.textContent = `${isPositive ? '+' : ''}${changePercent.toFixed(2)}%`;
  }

  // 3. Update High, Low, Volume
  const metaVals = card.querySelectorAll('.meta-val');
  if (metaVals.length >= 3) {
    if (high > 0) metaVals[0].textContent = formatPrice(high);
    if (low > 0) metaVals[1].textContent = formatPrice(low);
    if (volume > 0) metaVals[2].textContent = volume.toFixed(2);
  }

  // 4. Trigger flash pulse animation
  if (flash) {
    const prevClose = prev ? parseFloat(prev.c || prev.close || 0) : 0;
    card.classList.remove('flash-up', 'flash-down');
    void card.offsetWidth; // Force CSS reflow to retrigger animation
    if (close >= prevClose) {
      card.classList.add('flash-up');
    } else {
      card.classList.add('flash-down');
    }
  }
}

function renderMarketGrid() {
  const grid = document.getElementById('market-grid');
  if (!grid) return;

  const symbolsToRender = state.symbols.slice(0, 12);

  grid.innerHTML = symbolsToRender.map(sym => {
    const ticker = state.tickers[sym];
    const open = ticker ? parseFloat(ticker.o || ticker.open || 0) : 0;
    const close = ticker ? parseFloat(ticker.c || ticker.close || 0) : 0;
    const high = ticker ? parseFloat(ticker.h || ticker.high || 0) : 0;
    const low = ticker ? parseFloat(ticker.l || ticker.low || 0) : 0;
    const volume = ticker ? parseFloat(ticker.v || ticker.volume || 0) : 0;

    let changePercent = 0;
    if (open > 0 && close > 0) {
      changePercent = ((close - open) / open) * 100;
    }

    const isPositive = changePercent >= 0;
    const changeClass = isPositive ? 'change-positive' : 'change-negative';
    const changeSign = isPositive ? '+' : '';
    const formattedPrice = close > 0 ? formatPrice(close) : '--';

    return `
      <div id="ticker-card-${sym}" class="ticker-card" onclick="openDeepDiveChart('${sym}')">
        <div class="ticker-card-header">
          <div class="ticker-symbol-group">
            <span class="ticker-symbol">${sym}</span>
            <span class="ticker-exchange">BINANCE</span>
          </div>
          <span class="ticker-badge ${changeClass}">
            ${changeSign}${changePercent.toFixed(2)}%
          </span>
        </div>

        <div class="ticker-price-row">
          <span class="ticker-price">${formattedPrice}</span>
          <span class="ticker-currency">USDT</span>
        </div>

        <div class="ticker-meta-grid">
          <div class="meta-item">
            <span class="meta-label">High (1m)</span>
            <span class="meta-val">${high > 0 ? formatPrice(high) : '--'}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Low (1m)</span>
            <span class="meta-val">${low > 0 ? formatPrice(low) : '--'}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Volume</span>
            <span class="meta-val">${volume > 0 ? volume.toFixed(2) : '--'}</span>
          </div>
        </div>

        <button class="btn btn-xs btn-outline btn-block mt-3" onclick="event.stopPropagation(); openDeepDiveChart('${sym}')">
          In-Depth Chart & Candles →
        </button>
      </div>
    `;
  }).join('');
}

function openDeepDiveChart(symbol) {
  state.selectedSymbol = symbol;
  const select = document.getElementById('chart-symbol-select');
  if (select) select.value = symbol;
  switchTab('chart');
}

// =============================================================================
// 6. TAB 2: IN-DEPTH CANDLESTICK CHART & HISTORICAL DATA (VELA CHARTS)
// =============================================================================
const VELA_TF_TO_API = {
  '1': '1m', '1m': '1m',
  '5': '5m', '5m': '5m',
  '15': '15m', '15m': '15m',
  '30': '30m', '30m': '30m',
  '60': '60m', '1h': '60m',
  '240': '240m', '4h': '240m',
  'D': '1d', '1D': '1d', '1d': '1d',
  'W': '1w', '1W': '1w', '1w': '1w',
  'M': '1M', '1M': '1M',
};

const API_TF_TO_VELA = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '60m': '60',
  '1h': '60',
  '240m': '240',
  '4h': '240',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M',
};

function normalizeCandleBar(c) {
  const timeMs = Number(c.open_time || c.openTime || c.t);
  return {
    time: timeMs,
    open: parseFloat(c.open || c.o),
    high: parseFloat(c.high || c.h),
    low: parseFloat(c.low || c.l),
    close: parseFloat(c.close || c.c),
    volume: parseFloat(c.volume || c.v || 0),
  };
}

const safarVelaProvider = {
  async getBars(ticker, timeframe, range = {}) {
    const apiTf = VELA_TF_TO_API[timeframe] || state.selectedTimeframe || '15m';
    const symbol = String(ticker || state.selectedSymbol).toUpperCase();
    const limit = Math.min(Math.max(Number(range.limit || state.selectedCountback || 100), 1), 1000);
    const loader = document.getElementById('chart-loader');
    const isCurrentMarket = symbol === state.selectedSymbol && apiTf === state.selectedTimeframe;

    if (isCurrentMarket && loader && !range.to) {
      loader.style.display = 'flex';
    }

    let query = `symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(apiTf)}`;
    if (range.from && range.to) {
      query += `&from=${Math.floor(range.from)}&to=${Math.floor(range.to)}`;
    } else if (range.to) {
      query += `&to=${Math.floor(range.to)}&countback=${limit}`;
    } else {
      query += `&countback=${limit}`;
    }

    try {
      const res = await apiCall(`/api/v1/data/candles?${query}`);
      if (isCurrentMarket && loader) loader.style.display = 'none';

      const rawCandles = Array.isArray(res?.candles) ? [...res.candles] : [];
      if (res?.live_candle && !range.to) {
        rawCandles.push(res.live_candle);
      }

      const bars = rawCandles
        .map(normalizeCandleBar)
        .filter(b => Number.isFinite(b.time) && b.time > 0)
        .sort((a, b) => a.time - b.time);

      // Deduplicate by open time (ascending)
      const uniqueBars = [];
      for (const bar of bars) {
        if (uniqueBars.length === 0 || uniqueBars[uniqueBars.length - 1].time !== bar.time) {
          uniqueBars.push(bar);
        } else {
          uniqueBars[uniqueBars.length - 1] = bar;
        }
      }

      if (isCurrentMarket && !range.to) {
        state.chartCandles = rawCandles;
        renderCandlesTable(rawCandles);
        if (uniqueBars.length > 0) {
          const latest = uniqueBars[uniqueBars.length - 1];
          updatePriceDisplay(latest.close, latest.time);
        }
      }

      return uniqueBars;
    } catch (err) {
      if (isCurrentMarket && loader) loader.style.display = 'none';
      console.error('Failed to load candle history:', err);

      if (err.status === 403 || err.status === 401) {
        showToast('Candlestick historical data is restricted to active subscribers.', 'warning');
        updatePaywallBanner();
      } else {
        showToast(err.message || 'Failed to fetch candles', 'error');
      }
      return [];
    }
  },

  async listSymbols() {
    return state.symbols.map(s => ({
      ticker: s,
      description: s,
      type: 'crypto',
      prefix: 'SAFAR',
    }));
  },

  subscribe(ticker, timeframe, onBar) {
    const symbol = String(ticker || state.selectedSymbol).toUpperCase();
    const apiTf = VELA_TF_TO_API[timeframe] || state.selectedTimeframe || '15m';
    state.velaLiveSub = { symbol, timeframe: apiTf, fn: onBar };
    syncSubscriptionsForActiveTab();
    return () => {
      if (
        state.velaLiveSub &&
        state.velaLiveSub.symbol === symbol &&
        state.velaLiveSub.timeframe === apiTf &&
        state.velaLiveSub.fn === onBar
      ) {
        state.velaLiveSub = null;
      }
    };
  },
};

function initChartIfNeeded() {
  const container = document.getElementById('candlestick-chart-container');
  if (!container || state.chart) return;

  const VelaCtor = window.Vela && (window.Vela.Vela || window.Vela.default);
  if (typeof VelaCtor !== 'function') {
    console.error('Vela Charts library not loaded from /vendor/vela.global.min.js');
    showToast('Chart library failed to load.', 'error');
    return;
  }

  const velaTheme = {
    background: '#0f141f',
    textColor: '#94a3b8',
    gridColor: 'rgba(255, 255, 255, 0.05)',
    borderColor: 'rgba(255, 255, 255, 0.1)',
    upColor: '#10b981',
    downColor: '#f43f5e',
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  };

  state.chart = new VelaCtor(container, {
    symbol: `safar:${state.selectedSymbol}`,
    timeframe: API_TF_TO_VELA[state.selectedTimeframe] || '15',
    bars: state.selectedCountback,
    live: true,
    theme: velaTheme,
    upColor: '#10b981',
    downColor: '#f43f5e',
    priceStyle: 'candles',
    currentPriceLine: true,
  });

  if (!state.velaProviderRegistered && state.chart.data && typeof state.chart.data.registerProvider === 'function') {
    state.chart.data.registerProvider('safar', safarVelaProvider);
    state.velaProviderRegistered = true;
  }

  // Responsive chart resize listener
  window.addEventListener('resize', () => {
    if (state.chart && typeof state.chart.resize === 'function') {
      state.chart.resize();
    }
  });
}

async function loadCandleHistory() {
  const existed = Boolean(state.chart);
  initChartIfNeeded();
  syncSubscriptionsForActiveTab();

  if (!state.chart) return;

  const symbol = state.selectedSymbol;
  const tf = state.selectedTimeframe;
  const countback = state.selectedCountback;
  const velaTf = API_TF_TO_VELA[tf] || '15';
  const loadId = ++state.chartLoadId;

  state.isChartLoading = true;
  const loader = document.getElementById('chart-loader');
  if (loader) loader.style.display = 'flex';

  try {
    if (existed && typeof state.chart.setMarket === 'function') {
      await state.chart.setMarket({
        symbol: `safar:${symbol}`,
        timeframe: velaTf,
        bars: countback,
      });
    } else if (typeof state.chart.ready === 'function') {
      await state.chart.ready();
    }
    if (loadId === state.chartLoadId && typeof state.chart.resize === 'function') {
      state.chart.resize();
    }
  } catch (err) {
    console.error('Vela chart market load error:', err);
  } finally {
    if (loadId === state.chartLoadId) {
      state.isChartLoading = false;
      if (loader) loader.style.display = 'none';
    }
  }
}

function renderCandlesTable(candles) {
  const tbody = document.getElementById('candles-table-body');
  const countElem = document.getElementById('candles-record-count');
  if (!tbody) return;

  if (countElem) {
    countElem.textContent = `${candles.length} bars`;
  }

  if (!candles || candles.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted">No candle records available.</td></tr>`;
    return;
  }

  // Show latest 50 records in reverse order
  const displayCandles = [...candles].reverse().slice(0, 50);

  tbody.innerHTML = displayCandles.map(c => {
    const t = c.open_time || c.openTime || c.t;
    const dateStr = new Date(t).toISOString().replace('T', ' ').substring(0, 19);
    const o = parseFloat(c.open || c.o);
    const h = parseFloat(c.high || c.h);
    const l = parseFloat(c.low || c.l);
    const close = parseFloat(c.close || c.c);
    const v = parseFloat(c.volume || c.v || 0);

    const isGreen = close >= o;
    const colorClass = isGreen ? 'text-green' : 'text-red';

    return `
      <tr>
        <td class="font-mono">${dateStr}</td>
        <td class="font-mono">${formatPrice(o)}</td>
        <td class="font-mono">${formatPrice(h)}</td>
        <td class="font-mono">${formatPrice(l)}</td>
        <td class="font-mono ${colorClass}">${formatPrice(close)}</td>
        <td class="font-mono">${v.toFixed(3)}</td>
      </tr>
    `;
  }).join('');
}

function updatePriceDisplay(price, timestamp) {
  const priceElem = document.getElementById('chart-price-val');
  const timeElem = document.getElementById('chart-price-time');

  if (priceElem) {
    priceElem.textContent = formatPrice(price);
  }
  if (timeElem && timestamp) {
    const date = new Date(timestamp);
    timeElem.textContent = `Last update: ${date.toLocaleTimeString()}`;
  }
}

function onSymbolChange(newSymbol) {
  state.selectedSymbol = newSymbol;
  loadCandleHistory();
}

function setTimeframe(tf) {
  state.selectedTimeframe = tf;
  document.querySelectorAll('#timeframe-selector .tf-btn').forEach(b => {
    if (b.dataset.tf === tf) b.classList.add('active');
    else b.classList.remove('active');
  });
  loadCandleHistory();
}

function setCountback(val) {
  state.selectedCountback = parseInt(val, 10) || 100;
  loadCandleHistory();
}

// =============================================================================
// 7. TAB 3: PACKAGES & SUBSCRIPTIONS
// =============================================================================
async function loadSubscriptionsTab() {
  await Promise.all([
    renderCurrentSubscription(),
    renderPackagesList()
  ]);
}

async function renderCurrentSubscription() {
  const container = document.getElementById('current-subscription-card');
  if (!container) return;

  if (!state.user) {
    container.innerHTML = `
      <div class="empty-state">
        <p>Please <strong>sign in</strong> to view and manage your active subscription.</p>
        <button class="btn btn-sm btn-primary mt-3" onclick="openAuthModal('login')">Sign In</button>
      </div>
    `;
    return;
  }

  try {
    const sub = await apiCall('/api/v1/subscriptions/current');
    state.subscription = sub;
    updatePaywallBanner();
    renderUserNav();

    const expiresDate = sub.expires_at ? new Date(sub.expires_at).toLocaleDateString() : 'N/A';
    const startsDate = sub.starts_at ? new Date(sub.starts_at).toLocaleDateString() : 'N/A';
    const pkgName = sub.package_name || 'Subscription';

    container.innerHTML = `
      <div class="active-sub-banner">
        <div class="sub-header-row">
          <div>
            <span class="badge badge-success">ACTIVE SUBSCRIPTION</span>
            <h2 class="sub-plan-title">${pkgName}</h2>
          </div>
          <button class="btn btn-sm btn-danger-outline" onclick="cancelSubscription()">Cancel Plan</button>
        </div>
        <div class="sub-details-grid">
          <div>
            <span class="sub-detail-label">Status:</span>
            <span class="sub-detail-val font-bold text-green">${sub.status.toUpperCase()}</span>
          </div>
          <div>
            <span class="sub-detail-label">Activated:</span>
            <span class="sub-detail-val">${startsDate}</span>
          </div>
          <div>
            <span class="sub-detail-label">Expiry:</span>
            <span class="sub-detail-val">${expiresDate}</span>
          </div>
          <div>
            <span class="sub-detail-label">Access:</span>
            <span class="sub-detail-val">${sub.is_active ? 'Enabled' : 'Inactive'}</span>
          </div>
        </div>
      </div>
    `;
  } catch (err) {
    state.subscription = null;
    updatePaywallBanner();
    renderUserNav();

    container.innerHTML = `
      <div class="no-sub-banner">
        <div class="no-sub-content">
          <h3>No Active Subscription</h3>
          <p class="text-muted">You are currently on the Free tier. Choose a package below to unlock real-time WebSocket feeds, historical candle datasets, and macroeconomic alerts.</p>
        </div>
      </div>
    `;
  }
}

async function renderPackagesList() {
  const container = document.getElementById('packages-grid');
  if (!container) return;

  try {
    const packages = await apiCall('/api/v1/packages');
    if (!packages || packages.length === 0) {
      container.innerHTML = `<div class="empty-state">No subscription packages found.</div>`;
      return;
    }

    container.innerHTML = packages.map(pkg => {
      const isCurrent = state.subscription && state.subscription.package_id === pkg.id && state.subscription.status === 'active';
      const priceDollars = ((pkg.price_cents ?? 0) / 100).toFixed(2);
      const durationDays = pkg.duration_days || 30;
      const features = Array.isArray(pkg.features) && pkg.features.length > 0
        ? pkg.features
        : [`${durationDays}-day access`, pkg.is_active ? 'Available now' : 'Currently unavailable'];

      return `
        <div class="package-card ${isCurrent ? 'package-card-active' : ''}">
          ${isCurrent ? '<div class="popular-tag">CURRENT PLAN</div>' : ''}
          <h3 class="package-name">${pkg.name}</h3>
          <p class="package-desc">${pkg.description || 'Full access to professional market analytics.'}</p>
          
          <div class="package-pricing">
            <span class="price-currency">$</span>
            <span class="price-number">${priceDollars}</span>
            <span class="price-period">/ ${durationDays} days</span>
          </div>

          <ul class="package-features">
            ${features.map(f => `<li><span class="check-icon">✓</span> ${f}</li>`).join('')}
          </ul>

          <div class="package-action">
            ${isCurrent ? `
              <button class="btn btn-block btn-secondary" disabled>Currently Subscribed</button>
            ` : `
              <button class="btn btn-block btn-primary" onclick="subscribeToPackage(${pkg.id})">
                ${state.subscription ? 'Switch to this Plan' : 'Subscribe Now'}
              </button>
            `}
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-state text-red">Failed to load packages: ${err.message}</div>`;
  }
}

async function subscribeToPackage(packageId) {
  if (!state.user) {
    openAuthModal('login');
    showToast('Please sign in or create an account first.', 'info');
    return;
  }

  try {
    const res = await apiCall('/api/v1/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        package_id: packageId
      })
    });

    state.subscription = res;
    showToast('Subscription activated successfully! Enjoy full access.', 'success');
    updatePaywallBanner();
    renderUserNav();
    loadSubscriptionsTab();

    // Connect WebSocket if not connected
    initWebSocket();
  } catch (err) {
    showToast(err.message || 'Failed to activate subscription', 'error');
  }
}

async function cancelSubscription() {
  if (!confirm('Are you sure you want to cancel your subscription? You will lose access to live streams and candlestick data.')) {
    return;
  }

  try {
    await apiCall('/api/v1/subscriptions/cancel', { method: 'POST' });
    showToast('Subscription canceled successfully.', 'info');
    state.subscription = null;
    updatePaywallBanner();
    renderUserNav();
    loadSubscriptionsTab();
    closeWebSocket();
  } catch (err) {
    showToast(err.message || 'Failed to cancel subscription', 'error');
  }
}

// =============================================================================
// 8. TAB 4: FOREX FACTORY ECONOMIC CALENDAR
// =============================================================================
async function loadEconomicEvents() {
  const tbody = document.getElementById('events-table-body');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">Loading economic calendar events...</td></tr>`;

  try {
    const res = await apiCall('/api/v1/data/economic-events?limit=50');
    const events = res.events || [];

    if (events.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No economic events scheduled.</td></tr>`;
      return;
    }

    tbody.innerHTML = events.map(evt => {
      const dateStr = new Date(evt.date).toLocaleString(undefined, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });

      const impactName = evt.impact_name || evt.impact || 'Low';
      const impactLower = impactName.toLowerCase();
      let impactBadge = 'badge-neutral';
      if (impactLower === 'high') impactBadge = 'badge-danger';
      else if (impactLower === 'medium') impactBadge = 'badge-warning';

      return `
        <tr>
          <td class="font-mono">${dateStr}</td>
          <td><span class="currency-tag">${evt.currency}</span></td>
          <td class="font-medium">${evt.name}</td>
          <td><span class="badge ${impactBadge}">${impactName}</span></td>
          <td class="font-mono text-bold">${evt.actual || '--'}</td>
          <td class="font-mono text-muted">${evt.forecast || '--'}</td>
          <td class="font-mono text-dim">${evt.previous || '--'}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    if (err.status === 403 || err.status === 401) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="text-center text-muted">
            <span class="text-red">Subscription Required:</span> Economic calendar data is restricted to active subscribers.
            <button class="btn btn-xs btn-primary ml-2" onclick="switchTab('subscriptions')">Upgrade Plan</button>
          </td>
        </tr>
      `;
    } else {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center text-red">Failed to load events: ${err.message}</td></tr>`;
    }
  }
}

// =============================================================================
// 9. TAB 5: TRENDING GAINERS & LOSERS
// =============================================================================
async function loadTrendingTokens() {
  const tbody = document.getElementById('trending-table-body');
  const countBadge = document.getElementById('trending-count-badge');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="9" class="text-center text-muted">Loading trending tokens...</td></tr>`;

  try {
    const res = await apiCall('/api/v1/data/trending-tokens?limit=50');
    const tokens = Array.isArray(res?.tokens) ? res.tokens : [];
    state.trendingTokens = tokens;
    renderTrendingTokens();
  } catch (err) {
    state.trendingTokens = [];
    if (countBadge) countBadge.textContent = '0 tokens';

    if (err.status === 403 || err.status === 401 || err.message === 'Session expired') {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" class="text-center text-muted">
            <span class="text-red">Subscription Required:</span> Trending gainers &amp; losers data is restricted to active subscribers.
            ${!state.user ? `<button class="btn btn-xs btn-outline ml-2" onclick="openAuthModal('login')">Sign In</button>` : ''}
            <button class="btn btn-xs btn-primary ml-2" onclick="switchTab('subscriptions')">Upgrade Plan</button>
          </td>
        </tr>
      `;
    } else {
      tbody.innerHTML = `<tr><td colspan="9" class="text-center text-red">Failed to load trending tokens: ${escapeHtml(err.message)}</td></tr>`;
    }
  }
}

function setTrendingFilter(filter) {
  state.trendingFilter = filter || 'all';
  document.querySelectorAll('#trending-filter-group .tf-btn').forEach(btn => {
    if (btn.dataset.filter === state.trendingFilter) btn.classList.add('active');
    else btn.classList.remove('active');
  });
  renderTrendingTokens();
}

function renderTrendingTokens() {
  const tbody = document.getElementById('trending-table-body');
  const countBadge = document.getElementById('trending-count-badge');
  if (!tbody) return;

  let filtered = state.trendingTokens || [];
  if (state.trendingFilter === 'gainers') {
    filtered = filtered.filter(t => (t?.quote_usd?.percent_change_24h ?? 0) > 0);
  } else if (state.trendingFilter === 'losers') {
    filtered = filtered.filter(t => (t?.quote_usd?.percent_change_24h ?? 0) < 0);
  }

  if (countBadge) {
    countBadge.textContent = `${filtered.length} token${filtered.length === 1 ? '' : 's'}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center text-muted">No trending tokens found for this view.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((token, idx) => {
    const q = token.quote_usd || {};
    const rank = token.rank_position || idx + 1;
    const symbol = escapeHtml(token.symbol || '--');
    const name = escapeHtml(token.name || '');
    const platformName = token.platform?.name ? escapeHtml(token.platform.name) : '';
    const price = q.price != null ? `$${formatPrice(q.price)}` : '--';

    const pct1h = formatPercentCell(q.percent_change_1h);
    const pct24h = formatPercentBadge(q.percent_change_24h);
    const pct7d = formatPercentCell(q.percent_change_7d);
    const vol24h = formatCompactUSD(q.volume_24h);
    const mcap = formatCompactUSD(q.market_cap);
    const cmcRank = token.cmc_rank ? `#${token.cmc_rank}` : '--';

    return `
      <tr>
        <td class="font-mono text-dim">${rank}</td>
        <td>
          <div class="trending-token-cell">
            <span class="trending-symbol">${symbol}</span>
            <span class="trending-name">${name}</span>
            ${platformName ? `<span class="trending-platform-tag">${platformName}</span>` : ''}
          </div>
        </td>
        <td class="font-mono">${price}</td>
        <td class="font-mono ${pct1h.cls}">${pct1h.text}</td>
        <td>${pct24h}</td>
        <td class="font-mono ${pct7d.cls}">${pct7d.text}</td>
        <td class="font-mono">${vol24h}</td>
        <td class="font-mono">${mcap}</td>
        <td class="font-mono text-dim">${cmcRank}</td>
      </tr>
    `;
  }).join('');
}

function formatPercentCell(val) {
  if (val === null || val === undefined || isNaN(Number(val))) {
    return { text: '--', cls: 'text-dim' };
  }
  const num = Number(val);
  const sign = num >= 0 ? '+' : '';
  return {
    text: `${sign}${num.toFixed(2)}%`,
    cls: num >= 0 ? 'text-green' : 'text-red',
  };
}

function formatPercentBadge(val) {
  if (val === null || val === undefined || isNaN(Number(val))) {
    return `<span class="badge badge-neutral">--</span>`;
  }
  const num = Number(val);
  const sign = num >= 0 ? '+' : '';
  const cls = num >= 0 ? 'change-positive' : 'change-negative';
  return `<span class="trending-pct-badge ${cls}">${sign}${num.toFixed(2)}%</span>`;
}

function formatCompactUSD(val) {
  if (val === null || val === undefined || isNaN(Number(val))) return '--';
  const num = Number(val);
  if (num >= 1e9) return `$${(num / 1e9).toFixed(2)}B`;
  if (num >= 1e6) return `$${(num / 1e6).toFixed(2)}M`;
  if (num >= 1e3) return `$${(num / 1e3).toFixed(2)}K`;
  return `$${num.toFixed(2)}`;
}

// =============================================================================
// 10. TAB 6: TRADING NOTES (CRUD)
// =============================================================================
function setNotesAuthRequired(required) {
  const gate = document.getElementById('notes-auth-gate');
  const workspace = document.getElementById('notes-workspace');
  if (gate) gate.style.display = required ? 'block' : 'none';
  if (workspace) workspace.style.display = required ? 'none' : 'grid';
}

async function loadNotes() {
  const listEl = document.getElementById('notes-list');
  const countBadge = document.getElementById('notes-count-badge');

  if (!state.token) {
    state.notes = [];
    if (countBadge) countBadge.textContent = '0 notes';
    setNotesAuthRequired(true);
    return;
  }

  setNotesAuthRequired(false);
  if (listEl) {
    listEl.innerHTML = `<div class="empty-state">Loading notes...</div>`;
  }

  try {
    const res = await apiCall('/api/v1/notes?limit=50&offset=0');
    const notes = Array.isArray(res?.data) ? res.data : [];
    state.notes = notes;
    renderNotesList();
  } catch (err) {
    if (err.status === 401 || err.message === 'Session expired') {
      state.notes = [];
      if (countBadge) countBadge.textContent = '0 notes';
      setNotesAuthRequired(true);
      return;
    }

    if (listEl) {
      listEl.innerHTML = `<div class="empty-state text-red">Failed to load notes: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function renderNotesList() {
  const listEl = document.getElementById('notes-list');
  const countBadge = document.getElementById('notes-count-badge');
  if (!listEl) return;

  const notes = state.notes || [];
  if (countBadge) {
    countBadge.textContent = `${notes.length} note${notes.length === 1 ? '' : 's'}`;
  }

  if (notes.length === 0) {
    listEl.innerHTML = `<div class="empty-state">No notes yet. Create your first trading note on the left.</div>`;
    return;
  }

  listEl.innerHTML = notes.map(note => {
    const title = escapeHtml(note.title || 'Untitled');
    const content = escapeHtml(note.content || '');
    const category = note.category ? escapeHtml(note.category) : '';
    const updatedAt = note.updated_at || note.created_at;
    const dateStr = updatedAt
      ? new Date(updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    const isEditing = state.editingNoteId === note.id;

    return `
      <article class="note-card ${isEditing ? 'note-card-editing' : ''}">
        <div class="note-card-header">
          <div class="note-card-title-row">
            <h3 class="note-card-title">${title}</h3>
            ${category ? `<span class="note-category-badge">${category}</span>` : ''}
          </div>
          <span class="note-card-time font-mono">${dateStr}</span>
        </div>
        <p class="note-card-content">${content}</p>
        <div class="note-card-actions">
          <button type="button" class="btn btn-xs btn-outline" onclick="startEditNote(${note.id})">Edit</button>
          <button type="button" class="btn btn-xs btn-danger" onclick="deleteNote(${note.id})">Delete</button>
        </div>
      </article>
    `;
  }).join('');
}

function resetNoteForm(focusTitle = false) {
  state.editingNoteId = null;
  const idInput = document.getElementById('note-edit-id');
  const titleInput = document.getElementById('note-title-input');
  const catInput = document.getElementById('note-category-input');
  const contentInput = document.getElementById('note-content-input');
  const heading = document.getElementById('note-form-heading');
  const submitBtn = document.getElementById('note-submit-btn');
  const cancelBtn = document.getElementById('note-cancel-btn');
  const errBox = document.getElementById('note-form-error');

  if (idInput) idInput.value = '';
  if (titleInput) titleInput.value = '';
  if (catInput) catInput.value = '';
  if (contentInput) contentInput.value = '';
  if (heading) heading.textContent = 'Create Note';
  if (submitBtn) submitBtn.textContent = 'Save Note';
  if (cancelBtn) cancelBtn.style.display = 'none';
  if (errBox) errBox.style.display = 'none';

  renderNotesList();
  if (focusTitle && titleInput) {
    if (!state.token) {
      openAuthModal('login');
      showToast('Please sign in to create notes.', 'info');
      return;
    }
    titleInput.focus();
  }
}

function startEditNote(noteId) {
  const note = state.notes.find(n => n.id === noteId);
  if (!note) return;

  state.editingNoteId = note.id;
  const idInput = document.getElementById('note-edit-id');
  const titleInput = document.getElementById('note-title-input');
  const catInput = document.getElementById('note-category-input');
  const contentInput = document.getElementById('note-content-input');
  const heading = document.getElementById('note-form-heading');
  const submitBtn = document.getElementById('note-submit-btn');
  const cancelBtn = document.getElementById('note-cancel-btn');
  const errBox = document.getElementById('note-form-error');

  if (idInput) idInput.value = String(note.id);
  if (titleInput) titleInput.value = note.title || '';
  if (catInput) catInput.value = note.category || '';
  if (contentInput) contentInput.value = note.content || '';
  if (heading) heading.textContent = `Edit Note #${note.id}`;
  if (submitBtn) submitBtn.textContent = 'Update Note';
  if (cancelBtn) cancelBtn.style.display = 'inline-flex';
  if (errBox) errBox.style.display = 'none';

  renderNotesList();
  if (titleInput) titleInput.focus();
}

async function handleNoteSubmit(event) {
  event.preventDefault();
  const idInput = document.getElementById('note-edit-id');
  const titleInput = document.getElementById('note-title-input');
  const catInput = document.getElementById('note-category-input');
  const contentInput = document.getElementById('note-content-input');
  const errBox = document.getElementById('note-form-error');
  const submitBtn = document.getElementById('note-submit-btn');

  if (!state.token) {
    setNotesAuthRequired(true);
    openAuthModal('login');
    return;
  }

  const title = titleInput ? titleInput.value.trim() : '';
  const category = catInput ? catInput.value.trim() : '';
  const content = contentInput ? contentInput.value.trim() : '';
  const editId = idInput && idInput.value ? parseInt(idInput.value, 10) : null;

  if (!title || !content) {
    if (errBox) {
      errBox.textContent = 'Title and content are required.';
      errBox.style.display = 'block';
    }
    return;
  }

  if (errBox) errBox.style.display = 'none';
  if (submitBtn) submitBtn.disabled = true;

  try {
    const payload = { title, content, category };
    if (editId) {
      const updated = await apiCall(`/api/v1/notes/${editId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      state.notes = state.notes.map(n => (n.id === editId ? updated : n));
      showToast('Note updated.', 'success');
    } else {
      const created = await apiCall('/api/v1/notes', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.notes.unshift(created);
      showToast('Note created.', 'success');
    }
    resetNoteForm(false);
  } catch (err) {
    if (err.status === 401 || err.message === 'Session expired') {
      setNotesAuthRequired(true);
      showToast('Please sign in to save notes.', 'warning');
      return;
    }
    if (errBox) {
      errBox.textContent = err.message || 'Failed to save note.';
      errBox.style.display = 'block';
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function deleteNote(noteId) {
  if (!state.token) {
    setNotesAuthRequired(true);
    openAuthModal('login');
    return;
  }

  if (!confirm('Delete this note?')) return;

  try {
    await apiCall(`/api/v1/notes/${noteId}`, { method: 'DELETE' });
    state.notes = state.notes.filter(n => n.id !== noteId);
    if (state.editingNoteId === noteId) {
      resetNoteForm(false);
    } else {
      renderNotesList();
    }
    showToast('Note deleted.', 'info');
  } catch (err) {
    if (err.status === 401 || err.message === 'Session expired') {
      setNotesAuthRequired(true);
      showToast('Please sign in to delete notes.', 'warning');
      return;
    }
    showToast(err.message || 'Failed to delete note.', 'error');
  }
}

// =============================================================================
// 11. TAB 7: LIVE ALERTS FEED
// =============================================================================
function handleIncomingAlert(alert) {
  state.alerts.unshift(alert);

  if (state.activeTab !== 'alerts') {
    state.unreadAlerts++;
    updateAlertsBadge();
  }

  renderAlertsList();

  // Show toast notification
  const toastType = alert.level === 'critical' ? 'error' : (alert.level === 'warning' ? 'warning' : 'info');
  showToast(`[${alert.level?.toUpperCase()}] ${alert.title}: ${alert.message}`, toastType);
}

function updateAlertsBadge() {
  const badge = document.getElementById('alerts-badge');
  if (!badge) return;

  if (state.unreadAlerts > 0) {
    badge.textContent = state.unreadAlerts;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }
}

function renderAlertsList() {
  const container = document.getElementById('alerts-list');
  if (!container) return;

  if (state.alerts.length === 0) {
    container.innerHTML = `<div class="empty-state">No alerts received yet. Live notifications will appear here.</div>`;
    return;
  }

  container.innerHTML = state.alerts.map(a => {
    const timeStr = a.timestamp ? new Date(a.timestamp).toLocaleTimeString() : new Date().toLocaleTimeString();
    const level = (a.level || 'info').toLowerCase();
    let badgeClass = 'badge-neutral';
    if (level === 'critical') badgeClass = 'badge-danger';
    else if (level === 'warning') badgeClass = 'badge-warning';

    return `
      <div class="alert-card ${level}">
        <div class="alert-card-header">
          <div class="alert-title-wrap">
            <span class="badge ${badgeClass}">${level.toUpperCase()}</span>
            <strong class="alert-title">${a.title}</strong>
          </div>
          <span class="alert-time font-mono">${timeStr}</span>
        </div>
        <p class="alert-msg">${a.message}</p>
        ${a.category ? `<span class="alert-cat">#${a.category}</span>` : ''}
      </div>
    `;
  }).join('');
}

function clearAlerts() {
  state.alerts = [];
  state.unreadAlerts = 0;
  updateAlertsBadge();
  renderAlertsList();
}

// =============================================================================
// 10. WEBSOCKET REAL-TIME CLIENT
// =============================================================================
function initWebSocket() {
  if (!state.token || !hasActiveSubscription()) {
    closeWebSocket();
    setWSStatus('disconnected', 'Disconnected (Sub Required)');
    return;
  }

  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/api/v1/ws?token=${encodeURIComponent(state.token)}`;

  setWSStatus('connecting', 'Connecting...');

  try {
    state.ws = new WebSocket(wsUrl);

    state.ws.onopen = () => {
      setWSStatus('connected', 'Live Connected');
      console.log('WebSocket connected successfully');
      state.wsSubscribedTopics.clear();
      syncSubscriptionsForActiveTab();
    };

    state.ws.onmessage = (event) => {
      // The Go backend batches multiple messages in a single frame separated by newlines (\n)
      const lines = event.data.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          handleWSMessage(msg);
        } catch (err) {
          console.error('Failed to parse WebSocket message:', err, 'Raw line:', trimmed);
        }
      }
    };

    state.ws.onerror = (err) => {
      console.warn('WebSocket error encountered:', err);
      setWSStatus('disconnected', 'Connection Error');
    };

    state.ws.onclose = (event) => {
      setWSStatus('disconnected', 'Disconnected');
      state.ws = null;
      state.wsSubscribedTopics.clear();

      // Auto-reconnect after 3 seconds if user still has active subscription
      if (state.token && hasActiveSubscription()) {
        clearTimeout(state.wsReconnectTimer);
        state.wsReconnectTimer = setTimeout(() => {
          console.log('Attempting WebSocket reconnect...');
          initWebSocket();
        }, 3000);
      }
    };
  } catch (err) {
    console.error('Failed to construct WebSocket:', err);
    setWSStatus('disconnected', 'Error');
  }
}

function closeWebSocket() {
  clearTimeout(state.wsReconnectTimer);
  if (state.ws) {
    state.ws.close();
    state.ws = null;
  }
  state.wsSubscribedTopics.clear();
  setWSStatus('disconnected', 'Disconnected');
}

function sendWSCommand(action, topics) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  const cleanTopics = Array.from(new Set((topics || []).filter(t => typeof t === 'string' && t.length > 0)));
  if (cleanTopics.length === 0) return;

  const payload = { action, topics: cleanTopics };
  state.ws.send(JSON.stringify(payload));

  if (action === 'subscribe') {
    cleanTopics.forEach(t => state.wsSubscribedTopics.add(t));
  } else if (action === 'unsubscribe') {
    cleanTopics.forEach(t => state.wsSubscribedTopics.delete(t));
  }
}

function getDesiredTopicsForActiveTab() {
  if (state.activeTab === 'chart') {
    return [
      'alerts',
      `candles:${state.selectedSymbol}:${state.selectedTimeframe}`
    ];
  }

  return [
    'alerts',
    ...state.symbols.slice(0, 10).map(s => `candles:${s}:1m`)
  ];
}

function syncWSSubscriptions(desiredTopics) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  const desiredSet = new Set((desiredTopics || []).filter(t => typeof t === 'string' && t.length > 0));
  const toUnsubscribe = Array.from(state.wsSubscribedTopics).filter(t => !desiredSet.has(t));
  const toSubscribe = Array.from(desiredSet).filter(t => !state.wsSubscribedTopics.has(t));

  if (toUnsubscribe.length > 0) {
    sendWSCommand('unsubscribe', toUnsubscribe);
  }
  if (toSubscribe.length > 0) {
    sendWSCommand('subscribe', toSubscribe);
  }
}

function syncSubscriptionsForActiveTab() {
  syncWSSubscriptions(getDesiredTopicsForActiveTab());
}

function handleWSMessage(msg) {
  if (msg.type === 'candle') {
    const candle = msg.data;
    if (!candle) return;

    const sym = candle.symbol;
    // Extract timeframe from msg.data.timeframe OR from topic "candles:SYMBOL:TIMEFRAME"
    let tf = candle.timeframe;
    if (!tf && msg.topic) {
      const parts = msg.topic.split(':');
      if (parts.length >= 3) {
        tf = parts[2];
      }
    }
    tf = tf || '1m';

    // Update ticker card in Market Watch
    updateTickerData(sym, candle, true);

    // If candle belongs to the currently active chart symbol & timeframe, push to Vela in real-time!
    if (sym === state.selectedSymbol && tf === state.selectedTimeframe) {
      const bar = normalizeCandleBar(candle);
      if (Number.isFinite(bar.time) && bar.time > 0) {
        updatePriceDisplay(bar.close, bar.time);
        if (
          state.velaLiveSub &&
          state.velaLiveSub.symbol === sym &&
          state.velaLiveSub.timeframe === tf &&
          typeof state.velaLiveSub.fn === 'function'
        ) {
          state.velaLiveSub.fn(bar);
        }
      }
    }
  } else if (msg.type === 'alert') {
    handleIncomingAlert(msg.data || msg);
  } else if (msg.type === 'status') {
    console.log('WS Server Status:', msg.message, msg.data);
  }
}

function setWSStatus(status, text) {
  const container = document.getElementById('ws-status');
  const textElem = document.getElementById('ws-status-text');
  if (!container || !textElem) return;

  container.className = `status-indicator ${status}`;
  textElem.textContent = text;
}

// =============================================================================
// 11. AUTH MODAL & QUICK LOGIN
// =============================================================================
let currentAuthMode = 'login';

function openAuthModal(mode = 'login') {
  switchAuthMode(mode);
  const modal = document.getElementById('auth-modal');
  if (modal) modal.style.display = 'flex';
}

function closeAuthModal() {
  const modal = document.getElementById('auth-modal');
  if (modal) modal.style.display = 'none';
  const errorElem = document.getElementById('auth-error-msg');
  if (errorElem) errorElem.style.display = 'none';
}

function switchAuthMode(mode) {
  currentAuthMode = mode;
  const loginTab = document.getElementById('modal-tab-login');
  const regTab = document.getElementById('modal-tab-register');
  const nameGroup = document.getElementById('name-field-group');
  const submitBtn = document.getElementById('auth-submit-btn');

  if (mode === 'login') {
    loginTab.classList.add('active');
    regTab.classList.remove('active');
    nameGroup.style.display = 'none';
    submitBtn.textContent = 'Sign In';
  } else {
    loginTab.classList.remove('active');
    regTab.classList.add('active');
    nameGroup.style.display = 'block';
    submitBtn.textContent = 'Create Account';
  }
}

async function quickLogin(email, password) {
  try {
    await handleLogin(email, password);
  } catch (err) {
    showAuthError(err.message || 'Login failed');
  }
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const fullName = document.getElementById('auth-name').value.trim();

  try {
    if (currentAuthMode === 'login') {
      await handleLogin(email, password);
    } else {
      await handleRegister(email, password, fullName);
    }
  } catch (err) {
    showAuthError(err.message || 'Authentication failed');
  }
}

function showAuthError(msg) {
  const errorElem = document.getElementById('auth-error-msg');
  if (!errorElem) return;
  errorElem.textContent = msg;
  errorElem.style.display = 'block';
}

// =============================================================================
// 12. TOAST NOTIFICATIONS & HELPERS
// =============================================================================
function showToast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${type === 'success' ? '✓' : (type === 'error' ? '✕' : 'ℹ')}</span>
    <span class="toast-text">${message}</span>
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-10px)';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPrice(val) {
  const num = parseFloat(val);
  if (isNaN(num)) return '--';
  if (num >= 1000) {
    return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } else if (num >= 1) {
    return num.toFixed(4);
  } else {
    return num.toFixed(6);
  }
}

// =============================================================================
// 13. BOOTSTRAP APPLICATION
// =============================================================================
document.addEventListener('DOMContentLoaded', async () => {
  // 1. Initialize Authentication & Session
  await initAuth();

  // 2. Load Supported Symbols
  await loadSupportedSymbols();

  // 3. Load Initial Live Tickers on Market Watch
  await fetchLiveTickers();

  // 4. Polling fallback for live tickers every 10 seconds (great when WS is not connected)
  state.tickerPollTimer = setInterval(() => {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      fetchLiveTickers();
    }
  }, 10000);
});
