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
  defaultWatchlist: [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
    'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT'
  ],
  watchlist: [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
    'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT'
  ],
  watchlistIsDefault: true,
  symbols: [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
    'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT'
  ],
  tickers: {},             // Map: symbol -> { o, h, l, c, v, t, is_closed }
  selectedSymbol: 'BTCUSDT',
  selectedTimeframe: '1m',
  selectedCountback: 200,

  // Charting (Vela Charts - self-hosted)
  chart: null,
  chartSidePane: 'watchlist', // 'watchlist' | 'events' | null
  sideEventsHighOnly: false,
  velaProviderRegistered: false,
  velaLiveSub: null,       // { symbol, timeframe, fn }
  chartCandles: [],        // Current array of OHLCV bars
  isChartLoading: false,
  chartLoadId: 0,
  chartLayoutLoaded: false,
  isRestoringChartState: false,
  saveDrawingsTimer: null,
  saveLayoutTimer: null,
  loadedDrawingsSymbol: null,
  indicatorCatalog: [],
  pendingIndicatorsToRestore: null,

  // WebSocket & Polling
  ws: null,
  wsReconnectTimer: null,
  wsSubscribedTopics: new Set(),
  tickerPollTimer: null,

  // Alerts
  alerts: [],
  unreadAlerts: 0,

  // Trending, Notes & Economic Calendar
  trendingTokens: [],
  trendingFilter: 'all',
  notes: [],
  editingNoteId: null,
  economicEvents: [],
  eventsHighOnly: false,
  eventsCountry: 'all',
  eventsWeekStart: null,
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
  await loadWatchlist();
  if (state.activeTab === 'market') fetchLiveTickers();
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

  // Reset watchlist to default on logout
  state.watchlist = [...state.defaultWatchlist];
  state.watchlistIsDefault = true;
  renderWatchlistMeta();
  renderMarketGrid();

  // Clear cached chart state flags on logout so next user gets their own saved layout/drawings
  state.chartLayoutLoaded = false;
  state.loadedDrawingsSymbol = null;
  clearTimeout(state.saveDrawingsTimer);
  clearTimeout(state.saveLayoutTimer);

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
      <button type="button" class="btn btn-sm btn-primary auth-trigger-btn" onclick="openAuthModal('login')">
        <span class="auth-label-full">Sign In / Register</span>
        <span class="auth-label-short">Sign In</span>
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
  if (activeBtn) {
    activeBtn.classList.add('active');
    if (window.innerWidth <= 960 && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }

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
    loadWatchlist().then(() => {
      syncSubscriptionsForActiveTab();
      fetchLiveTickers();
    });
  } else if (tabId === 'chart') {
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
  if (select) {
    select.innerHTML = state.symbols.map(s => {
      const selected = s === state.selectedSymbol ? 'selected' : '';
      return `<option value="${s}" ${selected}>${s}</option>`;
    }).join('');
  }

  const datalist = document.getElementById('watchlist-symbol-options');
  if (datalist) {
    datalist.innerHTML = state.symbols.map(s => `<option value="${escapeHtml(s)}"></option>`).join('');
  }

  renderWatchlistMeta();
}

function getActiveWatchlistSymbols() {
  const list = Array.isArray(state.watchlist) && state.watchlist.length > 0
    ? state.watchlist
    : state.defaultWatchlist;
  return list.slice(0, 50);
}

function renderWatchlistMeta() {
  const list = getActiveWatchlistSymbols();
  const countElem = document.getElementById('active-symbols-count');
  if (countElem) {
    countElem.textContent = `Tracking ${list.length} Symbol${list.length === 1 ? '' : 's'}`;
  }

  const badgeElem = document.getElementById('watchlist-mode-badge');
  if (badgeElem) {
    if (state.user && !state.watchlistIsDefault) {
      badgeElem.textContent = 'Custom Watchlist';
      badgeElem.className = 'badge badge-success';
    } else {
      badgeElem.textContent = 'Default Watchlist';
      badgeElem.className = 'badge badge-neutral';
    }
  }

  const resetBtn = document.getElementById('watchlist-reset-btn');
  if (resetBtn) {
    resetBtn.style.display = (state.user && !state.watchlistIsDefault) ? 'inline-flex' : 'none';
  }
}

async function loadWatchlist() {
  if (!state.token) {
    state.watchlist = [...state.defaultWatchlist];
    state.watchlistIsDefault = true;
    renderWatchlistMeta();
    return;
  }

  try {
    const res = await apiCall('/api/v1/watchlist');
    if (Array.isArray(res?.symbols) && res.symbols.length > 0) {
      state.watchlist = res.symbols;
      state.watchlistIsDefault = Boolean(res.is_default);
    } else {
      state.watchlist = [...state.defaultWatchlist];
      state.watchlistIsDefault = true;
    }
  } catch (err) {
    console.warn('Could not load watchlist, using defaults:', err.message);
    state.watchlist = [...state.defaultWatchlist];
    state.watchlistIsDefault = true;
  }

  renderWatchlistMeta();
  syncSubscriptionsForActiveTab();
}

async function saveWatchlist(symbols) {
  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to save your watchlist.', 'info');
    return;
  }

  try {
    const res = await apiCall('/api/v1/watchlist', {
      method: 'PUT',
      body: JSON.stringify({ symbols }),
    });
    state.watchlist = Array.isArray(res?.symbols) && res.symbols.length > 0
      ? res.symbols
      : [...state.defaultWatchlist];
    state.watchlistIsDefault = Boolean(res?.is_default);
    renderWatchlistMeta();
    syncSubscriptionsForActiveTab();
    renderMarketGrid();
    fetchLiveTickers();
  } catch (err) {
    showToast(err.message || 'Failed to save watchlist', 'error');
  }
}

async function handleAddWatchlistSymbol(event) {
  event.preventDefault();
  const input = document.getElementById('watchlist-add-input');
  if (!input) return;

  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to customize your watchlist.', 'info');
    return;
  }

  const symbol = input.value.trim().toUpperCase();
  if (!symbol) return;

  const current = getActiveWatchlistSymbols();
  if (current.includes(symbol)) {
    showToast(`${symbol} is already in your watchlist.`, 'info');
    input.value = '';
    return;
  }

  input.value = '';
  await saveWatchlist([...current, symbol]);
  showToast(`Added ${symbol} to your watchlist.`, 'success');
}

async function removeFromWatchlist(symbol) {
  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to customize your watchlist.', 'info');
    return;
  }

  const next = getActiveWatchlistSymbols().filter(s => s !== symbol);
  await saveWatchlist(next);
  if (next.length === 0) {
    showToast('Watchlist emptied — restored default watchlist.', 'info');
  } else {
    showToast(`Removed ${symbol} from your watchlist.`, 'info');
  }
}

async function resetWatchlistToDefault() {
  if (!state.token) return;
  await saveWatchlist([]);
  showToast('Reset to default watchlist.', 'info');
}

async function fetchLiveTickers() {
  const symbolsToFetch = getActiveWatchlistSymbols();
  try {
    const res = await apiCall(`/api/v1/data/tickers?symbols=${symbolsToFetch.join(',')}`);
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

  // Keep chart side-pane watchlist row in sync live
  renderSideWatchlistRow(symbol, candle);
}

function renderMarketGrid() {
  const grid = document.getElementById('market-grid');
  if (!grid) return;

  const symbolsToRender = getActiveWatchlistSymbols();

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
    const safeSym = escapeHtml(sym);

    return `
      <div id="ticker-card-${safeSym}" class="ticker-card" onclick="openDeepDiveChart('${safeSym}')">
        <div class="ticker-card-header">
          <div class="ticker-symbol-group">
            <span class="ticker-symbol">${safeSym}</span>
            <span class="ticker-exchange">BINANCE</span>
          </div>
          <div class="ticker-header-actions">
            <span class="ticker-badge ${changeClass}">
              ${changeSign}${changePercent.toFixed(2)}%
            </span>
            <button type="button" class="ticker-remove-btn" title="Remove from watchlist" aria-label="Remove ${safeSym}" onclick="event.stopPropagation(); removeFromWatchlist('${safeSym}')">×</button>
          </div>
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
  renderSideWatchlist();
}

function openDeepDiveChart(symbol) {
  state.selectedSymbol = symbol;
  const select = document.getElementById('chart-symbol-select');
  if (select) select.value = symbol;
  switchTab('chart');
  renderSideWatchlist();
}

// =============================================================================
// 5b. CHART RIGHT SIDE PANE (TOGGLEABLE WATCHLIST & ECONOMIC EVENTS)
// =============================================================================
function toggleChartSidePane(pane) {
  const target = (pane && state.chartSidePane === pane) ? null : pane;
  state.chartSidePane = target;

  const paneEl = document.getElementById('chart-side-pane');
  const wlView = document.getElementById('side-pane-watchlist');
  const demoView = document.getElementById('side-pane-demo');
  const glossaryView = document.getElementById('side-pane-glossary');
  const evView = document.getElementById('side-pane-events');
  const notesView = document.getElementById('side-pane-notes');
  const aiView = document.getElementById('side-pane-ai');
  const wlBtn = document.getElementById('rail-btn-watchlist');
  const demoBtn = document.getElementById('rail-btn-demo');
  const glossaryBtn = document.getElementById('rail-btn-glossary');
  const evBtn = document.getElementById('rail-btn-events');
  const notesBtn = document.getElementById('rail-btn-notes');
  const aiBtn = document.getElementById('rail-btn-ai');

  if (paneEl) {
    paneEl.classList.toggle('open', target !== null);
    paneEl.classList.toggle('wide-ai', target === 'ai' || target === 'demo' || target === 'glossary');
    if (target !== null) {
      resetMobileSheetStyles(paneEl);
      applySavedSidePaneWidth();
    } else {
      paneEl.style.width = '';
      resetMobileSheetStyles(paneEl);
    }
  }
  const resizerEl = document.getElementById('side-pane-resizer');
  if (resizerEl) {
    resizerEl.classList.toggle('visible', target !== null && !isMobileChartLayout());
  }
  const backdropEl = document.getElementById('side-pane-backdrop');
  if (backdropEl) {
    backdropEl.classList.toggle('open', target !== null && isMobileChartLayout());
  }
  document.body.classList.toggle('mobile-sheet-open', target !== null && isMobileChartLayout());
  if (wlView) wlView.classList.toggle('active', target === 'watchlist');
  if (demoView) demoView.classList.toggle('active', target === 'demo');
  if (glossaryView) glossaryView.classList.toggle('active', target === 'glossary');
  if (evView) evView.classList.toggle('active', target === 'events');
  if (notesView) notesView.classList.toggle('active', target === 'notes');
  if (aiView) aiView.classList.toggle('active', target === 'ai');
  if (wlBtn) wlBtn.classList.toggle('active', target === 'watchlist');
  if (demoBtn) demoBtn.classList.toggle('active', target === 'demo');
  if (glossaryBtn) glossaryBtn.classList.toggle('active', target === 'glossary');
  if (evBtn) evBtn.classList.toggle('active', target === 'events');
  if (notesBtn) notesBtn.classList.toggle('active', target === 'notes');
  if (aiBtn) aiBtn.classList.toggle('active', target === 'ai');

  if (target === 'watchlist') {
    renderSideWatchlist();
  } else if (target === 'demo') {
    if (typeof initDemoPane === 'function') initDemoPane();
  } else if (target === 'glossary') {
    if (typeof renderGlossaryModal === 'function') renderGlossaryModal();
    if (typeof fetchGlossaryLiveValues === 'function') fetchGlossaryLiveValues();
  } else if (target === 'events') {
    if (!state.economicEvents || state.economicEvents.length === 0) {
      loadEconomicEvents();
    } else {
      renderSideEconomicEvents();
    }
  } else if (target === 'notes') {
    renderSideNotes();
    if (state.token && (!state.notes || state.notes.length === 0)) {
      loadNotes();
    }
  }
  syncSubscriptionsForActiveTab();

  requestAnimationFrame(() => {
    if (state.chart && typeof state.chart.resize === 'function') {
      state.chart.resize();
    }
  });
}

function toggleSideWatchlistAdd() {
  const form = document.getElementById('side-watchlist-add-form');
  if (!form) return;
  const show = form.style.display === 'none';
  form.style.display = show ? 'flex' : 'none';
  if (show) {
    const input = document.getElementById('side-watchlist-add-input');
    if (input) input.focus();
  }
}

async function handleSideWatchlistAdd(event) {
  event.preventDefault();
  const input = document.getElementById('side-watchlist-add-input');
  if (!input) return;
  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to customize your watchlist.', 'info');
    return;
  }
  const symbol = input.value.trim().toUpperCase();
  if (!symbol) return;
  const current = getActiveWatchlistSymbols();
  if (current.includes(symbol)) {
    showToast(`${symbol} is already in your watchlist.`, 'info');
    input.value = '';
    return;
  }
  input.value = '';
  await saveWatchlist([...current, symbol]);
  renderSideWatchlist();
  showToast(`Added ${symbol} to your watchlist.`, 'success');
}

function formatCompactPrice(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num === 0) return '--';
  if (Math.abs(num) >= 1000) return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (Math.abs(num) >= 1) return num.toFixed(3);
  return num.toFixed(5);
}

function renderSideWatchlistRowHtml(sym) {
  const ticker = state.tickers[sym];
  const open = ticker ? parseFloat(ticker.o || ticker.open || 0) : 0;
  const close = ticker ? parseFloat(ticker.c || ticker.close || 0) : 0;
  const chg = (open > 0 && close > 0) ? (close - open) : 0;
  const chgPct = (open > 0 && close > 0) ? ((chg / open) * 100) : 0;
  const isPos = chg >= 0;
  const cls = (open > 0 && close > 0) ? (isPos ? 'text-green' : 'text-red') : 'text-dim';
  const sign = (open > 0 && close > 0 && isPos) ? '+' : '';
  const safeSym = escapeHtml(sym);
  const shortCode = sym.replace(/_FUTURES$/i, '').replace(/USDT$/i, '').slice(0, 3);
  const activeCls = sym === state.selectedSymbol ? 'active' : '';

  return `
    <div id="side-wl-row-${safeSym}" class="side-wl-row ${activeCls}" onclick="onSymbolChange('${safeSym}')">
      <div class="side-wl-sym-cell">
        <span class="side-wl-avatar">${escapeHtml(shortCode)}</span>
        <span class="side-wl-sym">${safeSym}</span>
      </div>
      <span class="side-wl-num side-wl-last">${close > 0 ? formatCompactPrice(close) : '--'}</span>
      <span class="side-wl-num ${cls}">${(open > 0 && close > 0) ? `${sign}${formatCompactPrice(chg)}` : '--'}</span>
      <span class="side-wl-num ${cls}">${(open > 0 && close > 0) ? `${sign}${chgPct.toFixed(2)}%` : '--'}</span>
    </div>
  `;
}

function renderSideWatchlistRow(sym, candle) {
  const row = document.getElementById(`side-wl-row-${sym}`);
  if (!row || !candle) return;
  const open = parseFloat(candle.o || candle.open || 0);
  const close = parseFloat(candle.c || candle.close || 0);
  if (!(close > 0)) return;
  const nums = row.querySelectorAll('.side-wl-num');
  if (nums.length < 3) return;
  nums[0].textContent = formatCompactPrice(close);
  if (open > 0) {
    const chg = close - open;
    const chgPct = (chg / open) * 100;
    const isPos = chg >= 0;
    const cls = isPos ? 'text-green' : 'text-red';
    const sign = isPos ? '+' : '';
    nums[1].className = `side-wl-num ${cls}`;
    nums[1].textContent = `${sign}${formatCompactPrice(chg)}`;
    nums[2].className = `side-wl-num ${cls}`;
    nums[2].textContent = `${sign}${chgPct.toFixed(2)}%`;
  }
}

function renderSideWatchlist() {
  const body = document.getElementById('side-watchlist-body');
  if (!body) return;

  const symbols = getActiveWatchlistSymbols();
  const spot = symbols.filter(s => !s.endsWith('_FUTURES'));
  const futures = symbols.filter(s => s.endsWith('_FUTURES'));

  const parts = [];
  if (spot.length > 0) {
    parts.push(`<div class="side-wl-group-label">CRYPTO SPOT</div>`);
    parts.push(spot.map(renderSideWatchlistRowHtml).join(''));
  }
  if (futures.length > 0) {
    parts.push(`<div class="side-wl-group-label">FUTURES</div>`);
    parts.push(futures.map(renderSideWatchlistRowHtml).join(''));
  }
  body.innerHTML = parts.length > 0 ? parts.join('') : `<div class="side-empty">No symbols in watchlist.</div>`;
}

function toggleSideEventsHighOnly() {
  state.sideEventsHighOnly = !state.sideEventsHighOnly;
  const btn = document.getElementById('side-events-high-btn');
  if (btn) btn.classList.toggle('active', state.sideEventsHighOnly);
  renderSideEconomicEvents();
}

function renderSideEconomicEvents() {
  const body = document.getElementById('side-events-body');
  if (!body) return;

  let items = (state.economicEvents || []).map(evt => ({
    evt,
    dateObj: parseEventDate(evt),
  })).filter(i => i.dateObj !== null);

  if (state.sideEventsHighOnly) {
    items = items.filter(i => String(i.evt.impact_name || i.evt.impact || '').toLowerCase() === 'high');
  }

  items.sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());
  items = items.slice(0, 60);

  if (items.length === 0) {
    body.innerHTML = `<div class="side-empty">${state.sideEventsHighOnly ? 'No high-importance events.' : 'No economic events loaded.'}</div>`;
    return;
  }

  const groups = new Map();
  for (const item of items) {
    const d = item.dateObj;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!groups.has(key)) groups.set(key, { dateObj: d, items: [] });
    groups.get(key).items.push(item);
  }

  body.innerHTML = Array.from(groups.values()).map(g => {
    const dayLabel = g.dateObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const rows = g.items.map(({ evt, dateObj }) => {
      const timeStr = dateObj.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
      const code = String(evt.country || evt.currency || '').toUpperCase();
      const meta = COUNTRY_META[code] || COUNTRY_META[String(evt.currency || '').toUpperCase()];
      const flag = meta ? meta.flag : '🌐';
      const impact = evt.impact_name || evt.impact || 'Low';
      return `
        <div class="side-ev-row">
          <div class="side-ev-top">
            <span class="side-ev-left"><span class="font-mono">${timeStr}</span><span>${flag}</span><span>${escapeHtml(code)}</span></span>
            ${renderImpactBars(impact)}
          </div>
          <div class="side-ev-title">${escapeHtml(evt.name)}</div>
          <div class="side-ev-vals">
            <span>A: <strong>${escapeHtml(evt.actual || '--')}</strong></span>
            <span>F: ${escapeHtml(evt.forecast || '--')}</span>
            <span>P: ${escapeHtml(evt.previous || '--')}</span>
          </div>
        </div>
      `;
    }).join('');
    return `<div class="side-ev-day">${escapeHtml(dayLabel)}</div>${rows}`;
  }).join('');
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
    const apiTf = VELA_TF_TO_API[timeframe] || state.selectedTimeframe || '1m';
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
      const liveTime = !range.to && res?.live_candle
        ? Number(res.live_candle.open_time || res.live_candle.openTime || res.live_candle.t)
        : 0;
      if (res?.live_candle && !range.to) {
        rawCandles.push(res.live_candle);
      }

      const bars = rawCandles
        .map(normalizeCandleBar)
        .filter(b => Number.isFinite(b.time) && b.time > 0 && (!liveTime || b.time <= liveTime))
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
          updatePriceDisplay(latest.close, latest.time, latest);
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
    const apiTf = VELA_TF_TO_API[timeframe] || state.selectedTimeframe || '1m';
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
    background: '#0b0e14',
    textColor: '#cbd5e1',
    gridColor: 'rgba(148, 163, 184, 0.08)',
    borderColor: 'rgba(148, 163, 184, 0.16)',
    upColor: '#26a69a',
    downColor: '#ef5350',
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  };

  state.chart = new VelaCtor(container, {
    // Do NOT pass 'safar:...' before registerProvider('safar', ...) runs!
    timeframe: API_TF_TO_VELA[state.selectedTimeframe] || '1',
    bars: 200,
    live: true,
    theme: velaTheme,
    upColor: '#26a69a',
    downColor: '#ef5350',
    priceStyle: 'candles',
    volume: true,
    currentPriceLine: true,
    nativeBackend: 'auto',
    glow: 0.25,
    animations: {
      zoom: true,
      pan: true,
      autoscale: true,
      liveBar: true,
      intro: { style: 'settle', duration: 400 },
    },
    drawings: { toolbar: true },
  });

  if (!state.velaProviderRegistered && state.chart.data && typeof state.chart.data.registerProvider === 'function') {
    state.chart.data.registerProvider('safar', safarVelaProvider);
    state.velaProviderRegistered = true;
  }

  // Apply compact price axis & responsive layout mode (hides left drawing toolbar on mobile)
  applyChartResponsiveLayout(state.chart);

  // Persist user drawings & layout changes to backend (cross-device sync)
  bindChartPersistenceListeners(state.chart);

  // Mount live hovered-candle OHLC legend directly above Volume row
  initChartHoverOhlc();

  // Responsive chart resize listener
  window.addEventListener('resize', () => {
    applyChartResponsiveLayout(state.chart);
    if (state.chart && typeof state.chart.resize === 'function') {
      state.chart.resize();
    }
  });
}

// =============================================================================
// 6a. ON-CHART HOVERED CANDLE OHLC LEGEND (DIRECTLY ABOVE VOLUME)
// =============================================================================
const chartHoverOhlcState = {
  el: null,
  bound: false,
  observer: null,
  isHovering: false,
  lastSig: '',
  lastBar: null,
};

function createChartHoverOhlcEl() {
  if (chartHoverOhlcState.el) return chartHoverOhlcState.el;
  const el = document.createElement('div');
  el.id = 'chart-hover-ohlc-bar';
  el.className = 'chart-hover-ohlc-bar is-up';
  el.innerHTML = [
    '<span class="chart-hover-ohlc-item"><span class="chart-hover-ohlc-label">O</span><span class="chart-hover-ohlc-val" data-k="o">--</span></span>',
    '<span class="chart-hover-ohlc-item"><span class="chart-hover-ohlc-label">H</span><span class="chart-hover-ohlc-val" data-k="h">--</span></span>',
    '<span class="chart-hover-ohlc-item"><span class="chart-hover-ohlc-label">L</span><span class="chart-hover-ohlc-val" data-k="l">--</span></span>',
    '<span class="chart-hover-ohlc-item"><span class="chart-hover-ohlc-label">C</span><span class="chart-hover-ohlc-val" data-k="c">--</span></span>',
    '<span class="chart-hover-ohlc-chg" data-k="chg"></span>',
  ].join('');
  chartHoverOhlcState.el = el;
  return el;
}

function mountChartHoverOhlcBar() {
  const container = document.getElementById('candlestick-chart-container');
  const wrapper = document.querySelector('#view-chart .chart-wrapper');
  if (!container) return;

  const el = createChartHoverOhlcEl();
  const topLegend = container.querySelector('[data-vela-pane-at-top]');

  if (topLegend) {
    el.classList.remove('is-floating');
    if (el.parentElement !== topLegend || topLegend.firstElementChild !== el) {
      topLegend.prepend(el);
    }
  } else if (wrapper) {
    el.classList.add('is-floating');
    if (el.parentElement !== wrapper) {
      wrapper.appendChild(el);
    }
  }
}

function renderChartHoverOhlc(bar, prevBar) {
  const el = createChartHoverOhlcEl();
  if (!bar) {
    el.style.display = 'none';
    return;
  }

  const o = Number(bar.open ?? bar.o);
  const h = Number(bar.high ?? bar.h);
  const l = Number(bar.low ?? bar.l);
  const c = Number(bar.close ?? bar.c);
  if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) {
    return;
  }

  const prevClose = prevBar ? Number(prevBar.close ?? prevBar.c) : o;
  const base = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : o;
  const diff = c - base;
  const pct = base > 0 ? (diff / base) * 100 : 0;
  const isUp = c >= o;

  const sig = `${o}|${h}|${l}|${c}|${base}|${isUp ? 1 : 0}`;
  if (sig === chartHoverOhlcState.lastSig) return;
  chartHoverOhlcState.lastSig = sig;
  chartHoverOhlcState.lastBar = bar;

  el.style.display = 'inline-flex';
  el.classList.toggle('is-up', isUp);
  el.classList.toggle('is-down', !isUp);

  const oEl = el.querySelector('[data-k="o"]');
  const hEl = el.querySelector('[data-k="h"]');
  const lEl = el.querySelector('[data-k="l"]');
  const cEl = el.querySelector('[data-k="c"]');
  const chgEl = el.querySelector('[data-k="chg"]');

  if (oEl) oEl.textContent = formatPrice(o);
  if (hEl) hEl.textContent = formatPrice(h);
  if (lEl) lEl.textContent = formatPrice(l);
  if (cEl) cEl.textContent = formatPrice(c);
  if (chgEl) {
    const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
    chgEl.textContent = `${sign}${formatPrice(Math.abs(diff))} (${sign}${Math.abs(pct).toFixed(2)}%)`;
  }
}

function getHoveredVelaBar(clientX, clientY) {
  const orch = state.chart && state.chart.orchestrator;
  const renderer = orch && orch.renderer;
  const coords = renderer && renderer.coords;
  const plotEl = renderer && renderer.plot;
  const bars = orch && Array.isArray(orch.rawBars) ? orch.rawBars : [];
  if (!coords || !plotEl || bars.length === 0 || typeof coords.xToLogical !== 'function') {
    return null;
  }

  const rect = plotEl.getBoundingClientRect();
  const localX = clientX - rect.left;
  const localY = clientY - rect.top;
  if (localX < 0 || localX > rect.width || localY < 0 || localY > rect.height) {
    return null;
  }

  const idx = Math.round(coords.xToLogical(localX));
  if (idx < 0 || idx >= bars.length) return null;

  return {
    bar: bars[idx],
    prevBar: idx > 0 ? bars[idx - 1] : null,
  };
}

function refreshChartHoverOhlc() {
  const orch = state.chart && state.chart.orchestrator;
  const bars = orch && Array.isArray(orch.rawBars) ? orch.rawBars : [];
  if (bars.length > 0) {
    const lastIdx = bars.length - 1;
    renderChartHoverOhlc(bars[lastIdx], lastIdx > 0 ? bars[lastIdx - 1] : null);
  }
}

function initChartHoverOhlc() {
  const container = document.getElementById('candlestick-chart-container');
  if (!container) return;

  mountChartHoverOhlcBar();
  refreshChartHoverOhlc();

  if (chartHoverOhlcState.bound) return;
  chartHoverOhlcState.bound = true;

  container.addEventListener('pointermove', (e) => {
    const hit = getHoveredVelaBar(e.clientX, e.clientY);
    if (hit) {
      chartHoverOhlcState.isHovering = true;
      renderChartHoverOhlc(hit.bar, hit.prevBar);
    } else if (chartHoverOhlcState.isHovering) {
      chartHoverOhlcState.isHovering = false;
      refreshChartHoverOhlc();
    }
  }, { passive: true });

  container.addEventListener('pointerleave', () => {
    chartHoverOhlcState.isHovering = false;
    refreshChartHoverOhlc();
  }, { passive: true });

  // Keep bar mounted at top of Vela's price-pane legend if Vela recreates it
  if (!chartHoverOhlcState.observer && typeof MutationObserver !== 'undefined') {
    chartHoverOhlcState.observer = new MutationObserver(() => {
      const topLegend = container.querySelector('[data-vela-pane-at-top]');
      const el = chartHoverOhlcState.el;
      if (topLegend && el && (el.parentElement !== topLegend || topLegend.firstElementChild !== el)) {
        mountChartHoverOhlcBar();
      }
    });
    chartHoverOhlcState.observer.observe(container, { childList: true, subtree: true });
  }

  if (state.chart && typeof state.chart.on === 'function') {
    state.chart.on('load:end', () => {
      mountChartHoverOhlcBar();
      if (!chartHoverOhlcState.isHovering) refreshChartHoverOhlc();
    });
    state.chart.on('market:changed', () => {
      chartHoverOhlcState.isHovering = false;
      chartHoverOhlcState.lastSig = '';
      mountChartHoverOhlcBar();
      refreshChartHoverOhlc();
    });
  }
}

// =============================================================================
// 6b. BUILT-IN VELA INDICATORS PICKER (ALL AVAILABLE NATIVE STUDIES)
// =============================================================================
function updateIndicatorsCountBadge() {
  const badge = document.getElementById('indicators-count-badge');
  if (!badge) return;
  const count = state.chart && typeof state.chart.indicators === 'function'
    ? state.chart.indicators().length
    : 0;
  badge.textContent = String(count);
  badge.style.display = count > 0 ? 'inline-block' : 'none';
}

async function openIndicatorsModal() {
  const modal = document.getElementById('indicators-modal');
  if (!modal) return;
  modal.style.display = 'flex';

  initChartIfNeeded();
  const listEl = document.getElementById('indicators-catalog-list');
  if (!state.chart || typeof state.chart.availableNativeIndicators !== 'function') {
    if (listEl) listEl.innerHTML = `<div class="empty-state text-red">Open the chart tab first to load indicators.</div>`;
    return;
  }

  try {
    state.indicatorCatalog = await state.chart.availableNativeIndicators();
  } catch (err) {
    console.warn('Could not load Vela indicators catalog:', err);
    if (listEl) listEl.innerHTML = `<div class="empty-state text-red">Failed to load indicators: ${escapeHtml(err.message)}</div>`;
    return;
  }

  renderIndicatorsModal();
  const searchEl = document.getElementById('indicators-search-input');
  if (searchEl) searchEl.focus();
}

function closeIndicatorsModal() {
  const modal = document.getElementById('indicators-modal');
  if (modal) modal.style.display = 'none';
}

function renderIndicatorsModal() {
  const activeSec = document.getElementById('active-indicators-section');
  const activeListEl = document.getElementById('active-indicators-list');
  const catalogEl = document.getElementById('indicators-catalog-list');
  const countEl = document.getElementById('available-indicators-count');
  const searchEl = document.getElementById('indicators-search-input');
  if (!catalogEl) return;

  updateIndicatorsCountBadge();

  const activeHandles = state.chart && typeof state.chart.indicators === 'function'
    ? state.chart.indicators()
    : [];

  if (activeSec && activeListEl) {
    if (activeHandles.length > 0) {
      activeSec.style.display = 'block';
      activeListEl.innerHTML = activeHandles.map(h => {
        const title = escapeHtml(h.title || h.nativeType || h.id);
        const safeId = escapeHtml(h.id);
        const eyeIcon = h.visible ? '👁' : '🙈';
        return `
          <span class="active-ind-chip">
            <span>${title}</span>
            <button type="button" title="Toggle visibility" onclick="toggleChartIndicatorVisibility('${safeId}')">${eyeIcon}</button>
            <button type="button" title="Remove" onclick="removeChartIndicator('${safeId}')">✕</button>
          </span>
        `;
      }).join('');
    } else {
      activeSec.style.display = 'none';
      activeListEl.innerHTML = '';
    }
  }

  const query = searchEl ? searchEl.value.trim().toLowerCase() : '';
  const catalog = (state.indicatorCatalog || []).filter(item => {
    if (!query) return true;
    const hay = `${item.title || ''} ${item.type || ''} ${item.shortTitle || ''} ${item.category || ''}`.toLowerCase();
    return hay.includes(query);
  });

  if (countEl) {
    countEl.textContent = `(${catalog.length})`;
  }

  if (catalog.length === 0) {
    catalogEl.innerHTML = `<div class="empty-state">No indicators match "${escapeHtml(query)}".</div>`;
    return;
  }

  catalogEl.innerHTML = catalog.map(item => {
    const type = item.type;
    const name = escapeHtml(item.title || item.shortTitle || type);
    const meta = escapeHtml(item.category || type);
    const safeType = escapeHtml(type);
    const isPresent = activeHandles.some(h => h.nativeType === type);
    const btnLabel = (isPresent && item.singleInstance) ? 'Added' : '+ Add';
    const disabledAttr = (isPresent && item.singleInstance) ? 'disabled' : '';
    const glossaryMatch = typeof findGlossaryMatchForIndicator === 'function' ? findGlossaryMatchForIndicator(item) : null;
    const helpBtn = glossaryMatch
      ? `<button type="button" class="btn btn-xs btn-outline" title="Learn about ${escapeHtml(glossaryMatch.shortTitle)}" onclick="openGlossaryModal('${glossaryMatch.id}')">?</button>`
      : '';

    return `
      <div class="ind-item-card">
        <div class="ind-item-info">
          <div class="ind-item-name">${name}</div>
          <div class="ind-item-meta">${meta}</div>
        </div>
        <div style="display:flex; gap:0.35rem; align-items:center;">
          ${helpBtn}
          <button type="button" class="btn btn-xs ${disabledAttr ? 'btn-secondary' : 'btn-primary'}" ${disabledAttr} onclick="addChartIndicator('${safeType}')">${btnLabel}</button>
        </div>
      </div>
    `;
  }).join('');
}

function addChartIndicator(type) {
  if (!state.chart || typeof state.chart.addNativeIndicator !== 'function') return;
  try {
    state.chart.addNativeIndicator(type);
    updateIndicatorsCountBadge();
    scheduleSaveChartLayout();
    renderIndicatorsModal();
    showToast(`Added indicator: ${type}`, 'success', 2000);
  } catch (err) {
    showToast(err.message || `Could not add ${type}`, 'error');
  }
}


function removeChartIndicator(id) {
  if (!state.chart || typeof state.chart.indicators !== 'function') return;
  const handle = state.chart.indicators().find(h => h.id === id);
  if (handle && typeof handle.remove === 'function') {
    handle.remove();
    updateIndicatorsCountBadge();
    scheduleSaveChartLayout();
    renderIndicatorsModal();
  }
}

function toggleChartIndicatorVisibility(id) {
  if (!state.chart || typeof state.chart.indicators !== 'function') return;
  const handle = state.chart.indicators().find(h => h.id === id);
  if (handle && typeof handle.setVisible === 'function') {
    handle.setVisible(!handle.visible);
    renderIndicatorsModal();
  }
}

function restoreSavedIndicators(types, options = {}) {
  if (!state.chart || typeof state.chart.addNativeIndicator !== 'function') return;
  if (!Array.isArray(types)) return;
  const syncRemovals = Boolean(options.syncRemovals);
  if (!syncRemovals && types.length === 0) return;

  const desired = new Set(types.filter(type => typeof type === 'string' && type));

  if (syncRemovals && typeof state.chart.indicators === 'function') {
    const handles = state.chart.indicators();
    for (const handle of handles) {
      const t = handle.nativeType || handle.type;
      if (t && !desired.has(t) && typeof handle.remove === 'function') {
        try {
          handle.remove();
        } catch (err) {
          console.warn('Could not remove indicator during sync:', t, err);
        }
      }
    }
  }

  const existing = typeof state.chart.presentNativeIndicators === 'function'
    ? new Set(state.chart.presentNativeIndicators())
    : new Set();

  for (const type of desired) {
    if (type === 'volume' && existing.has('volume')) continue;
    if (!existing.has(type)) {
      try {
        state.chart.addNativeIndicator(type);
        existing.add(type);
      } catch (err) {
        console.warn('Could not restore indicator:', type, err);
      }
    }
  }
  updateIndicatorsCountBadge();
  if (syncRemovals && typeof renderIndicatorsModal === 'function') {
    const modal = document.getElementById('indicators-modal');
    if (modal && modal.classList.contains('active')) {
      renderIndicatorsModal();
    }
  }
}

// =============================================================================
// 6c. CHART DRAWINGS & LAYOUT PERSISTENCE (CROSS-DEVICE SYNC)
// =============================================================================
const CHART_LAYOUT_KEY = '__layout__';

function bindChartPersistenceListeners(chart) {
  if (!chart || typeof chart.on !== 'function') return;

  const drawingEvents = [
    'drawing:created',
    'drawing:edited',
    'drawing:removed',
    'drawing:history',
    'drawing:groups',
  ];
  for (const evt of drawingEvents) {
    chart.on(evt, () => {
      if (state.isRestoringChartState) return;
      scheduleSaveChartDrawings(state.selectedSymbol);
    });
  }

  chart.on('drawing:replaced', (payload) => {
    if (state.isRestoringChartState) return;
    if (payload && payload.cause === 'load') return;
    scheduleSaveChartDrawings(state.selectedSymbol);
  });

  if (chart.renderer && typeof chart.renderer.onConfigChanged === 'function') {
    chart.renderer.onConfigChanged(() => {
      if (state.isRestoringChartState) return;
      scheduleSaveChartLayout();
    });
  }
}

function sendWSRaw(payload) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  try {
    state.ws.send(JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn('Failed to send WS payload:', err);
    return false;
  }
}

function scheduleSaveChartDrawings(symbol) {
  if (!state.token || !state.chart || !state.chart.drawings) return;
  const targetSymbol = String(symbol || state.selectedSymbol || '').toUpperCase();
  if (!targetSymbol) return;

  clearTimeout(state.saveDrawingsTimer);
  state.saveDrawingsTimer = setTimeout(() => {
    saveChartDrawingsNow(targetSymbol);
  }, 150);
}

async function saveChartDrawingsNow(symbol) {
  if (!state.token || !state.chart || !state.chart.drawings) return;
  const targetSymbol = String(symbol || state.selectedSymbol || '').toUpperCase();
  if (!targetSymbol) return;

  const drawingsDoc = state.chart.drawings.toJSON();
  // Primary path: send over WebSocket
  const sent = sendWSRaw({
    action: 'save_chart_state',
    symbol: targetSymbol,
    timeframe: state.selectedTimeframe,
    drawings: drawingsDoc,
    layout: {},
  });
  if (sent) return;

  // Fallback: REST PUT if WebSocket isn't open
  try {
    await apiCall('/api/v1/chart-state', {
      method: 'PUT',
      body: JSON.stringify({
        symbol: targetSymbol,
        timeframe: state.selectedTimeframe,
        drawings: drawingsDoc,
        layout: {},
      }),
    });
  } catch (err) {
    console.warn('Could not save chart drawings:', err.message);
  }
}

function scheduleSaveChartLayout() {
  if (!state.token || !state.chart) return;
  clearTimeout(state.saveLayoutTimer);
  state.saveLayoutTimer = setTimeout(() => {
    saveChartLayoutNow();
  }, 300);
}

async function saveChartLayoutNow() {
  if (!state.token) return;
  const rendererConfig = state.chart && state.chart.renderer && typeof state.chart.renderer.getConfig === 'function'
    ? state.chart.renderer.getConfig()
    : null;
  const activeIndicators = state.chart && typeof state.chart.presentNativeIndicators === 'function'
    ? state.chart.presentNativeIndicators()
    : [];
  const layoutObj = {
    selectedSymbol: state.selectedSymbol,
    selectedTimeframe: state.selectedTimeframe,
    selectedCountback: state.selectedCountback,
    renderer: rendererConfig,
    indicators: activeIndicators,
  };

  // Primary path: send over WebSocket
  const sent = sendWSRaw({
    action: 'save_chart_state',
    symbol: CHART_LAYOUT_KEY,
    timeframe: state.selectedTimeframe,
    drawings: { version: 1, drawings: [] },
    layout: layoutObj,
  });
  if (sent) return;

  // Fallback: REST PUT if WebSocket isn't open
  try {
    await apiCall('/api/v1/chart-state', {
      method: 'PUT',
      body: JSON.stringify({
        symbol: CHART_LAYOUT_KEY,
        timeframe: state.selectedTimeframe,
        drawings: { version: 1, drawings: [] },
        layout: layoutObj,
      }),
    });
  } catch (err) {
    console.warn('Could not save chart layout:', err.message);
  }
}

function applyChartLayoutPayload(res, options = {}) {
  const layout = res && res.layout ? res.layout : null;
  if (!layout || typeof layout !== 'object') return;
  const isRemoteUpdate = Boolean(options.isRemoteUpdate);

  if (isRemoteUpdate && state.saveLayoutTimer) {
    clearTimeout(state.saveLayoutTimer);
    state.saveLayoutTimer = null;
  }

  const prevSymbol = state.selectedSymbol;
  const prevTimeframe = state.selectedTimeframe;

  if (layout.selectedSymbol && typeof layout.selectedSymbol === 'string') {
    state.selectedSymbol = layout.selectedSymbol.toUpperCase();
    const select = document.getElementById('chart-symbol-select');
    if (select) select.value = state.selectedSymbol;
  }

  if (layout.selectedTimeframe && typeof layout.selectedTimeframe === 'string') {
    state.selectedTimeframe = layout.selectedTimeframe;
    document.querySelectorAll('#timeframe-selector .tf-btn').forEach(b => {
      if (b.dataset.tf === state.selectedTimeframe) b.classList.add('active');
      else b.classList.remove('active');
    });
  }

  // Countback is now managed automatically via scroll-back pagination.

  if (layout.renderer && state.chart && state.chart.renderer && typeof state.chart.renderer.applyConfig === 'function') {
    state.isRestoringChartState = true;
    try {
      state.chart.renderer.applyConfig(layout.renderer);
    } finally {
      state.isRestoringChartState = false;
    }
  }

  if (Array.isArray(layout.indicators) && (isRemoteUpdate || layout.indicators.length > 0)) {
    if (state.chart) {
      state.isRestoringChartState = true;
      try {
        restoreSavedIndicators(layout.indicators, { syncRemovals: isRemoteUpdate });
      } finally {
        state.isRestoringChartState = false;
      }
    } else {
      state.pendingIndicatorsToRestore = layout.indicators;
    }
  }

  if (isRemoteUpdate && (state.selectedSymbol !== prevSymbol || state.selectedTimeframe !== prevTimeframe)) {
    if (state.selectedSymbol !== prevSymbol) {
      state.loadedDrawingsSymbol = null;
      if (typeof renderSideWatchlist === 'function') renderSideWatchlist();
      if (typeof renderSideNotes === 'function') renderSideNotes();
    }
    if (state.activeTab === 'chart' && state.chart) {
      loadCandleHistory();
    }
  }
}

function applyChartDrawingsPayload(res, options = {}) {
  if (!state.chart || !state.chart.drawings || !res || !res.symbol) return;
  const targetSymbol = String(res.symbol).toUpperCase();
  if (targetSymbol !== state.selectedSymbol) return;
  const isRemoteUpdate = Boolean(options.isRemoteUpdate);

  if (isRemoteUpdate && state.saveDrawingsTimer) {
    clearTimeout(state.saveDrawingsTimer);
    state.saveDrawingsTimer = null;
  }

  const doc = res.drawings && Array.isArray(res.drawings.drawings)
    ? res.drawings
    : { version: 1, drawings: [] };

  state.isRestoringChartState = true;
  try {
    state.chart.drawings.fromJSON(doc);
    state.loadedDrawingsSymbol = targetSymbol;
  } finally {
    state.isRestoringChartState = false;
  }
}

async function loadGlobalChartLayout() {
  if (!state.token || state.chartLayoutLoaded) return;
  state.chartLayoutLoaded = true;

  // Ask over WebSocket if connected; otherwise use REST so initial load works immediately
  if (sendWSRaw({ action: 'get_chart_state', symbol: CHART_LAYOUT_KEY })) {
    return;
  }

  try {
    const res = await apiCall(`/api/v1/chart-state?symbol=${encodeURIComponent(CHART_LAYOUT_KEY)}`);
    applyChartLayoutPayload(res);
  } catch (err) {
    console.warn('Could not load saved chart layout:', err.message);
  }
}

async function loadChartDrawingsForSymbol(symbol) {
  if (!state.token || !state.chart || !state.chart.drawings) return;
  const targetSymbol = String(symbol || state.selectedSymbol || '').toUpperCase();
  if (!targetSymbol) return;

  // Primary path: request over WebSocket
  if (sendWSRaw({ action: 'get_chart_state', symbol: targetSymbol })) {
    return;
  }

  // Fallback: REST GET if WebSocket isn't open yet
  try {
    const res = await apiCall(`/api/v1/chart-state?symbol=${encodeURIComponent(targetSymbol)}`);
    applyChartDrawingsPayload(res);
  } catch (err) {
    console.warn('Could not load saved chart drawings:', err.message);
  }
}

async function flushPendingChartSaves() {
  if (state.saveDrawingsTimer) {
    clearTimeout(state.saveDrawingsTimer);
    state.saveDrawingsTimer = null;
    await saveChartDrawingsNow(state.loadedDrawingsSymbol || state.selectedSymbol);
  }
  if (state.saveLayoutTimer) {
    clearTimeout(state.saveLayoutTimer);
    state.saveLayoutTimer = null;
    await saveChartLayoutNow();
  }
}

async function loadCandleHistory() {
  if (state.token && !state.chartLayoutLoaded) {
    await loadGlobalChartLayout();
  }

  const existed = Boolean(state.chart);
  initChartIfNeeded();
  syncSubscriptionsForActiveTab();

  if (!state.chart) return;

  // Apply saved renderer layout once the chart instance exists
  if (state.token && existed === false) {
    state.chartLayoutLoaded = false;
    await loadGlobalChartLayout();
  }

  const symbol = state.selectedSymbol;
  const tf = state.selectedTimeframe;
  const countback = state.selectedCountback;
  const velaTf = API_TF_TO_VELA[tf] || '1';
  const loadId = ++state.chartLoadId;

  state.isChartLoading = true;
  const loader = document.getElementById('chart-loader');
  if (loader) loader.style.display = 'flex';

  try {
    // Always call setMarket AFTER safar provider is registered (fixes initial load bug!)
    if (typeof state.chart.setMarket === 'function') {
      await state.chart.setMarket({
        symbol: `safar:${symbol}`,
        timeframe: velaTf,
        bars: 50000,
        history: {
          mode: 'paged',
          pageBars: Math.min(Math.max(Number(countback) || 500, 200), 1000),
          edgeBars: 50,
        },
      });
    } else if (typeof state.chart.ready === 'function') {
      await state.chart.ready();
    }
    if (loadId === state.chartLoadId) {
      if (typeof state.chart.resize === 'function') {
        state.chart.resize();
      }
      if (state.token && state.loadedDrawingsSymbol !== symbol) {
        await loadChartDrawingsForSymbol(symbol);
      }
      if (state.pendingIndicatorsToRestore) {
        const toRestore = state.pendingIndicatorsToRestore;
        state.pendingIndicatorsToRestore = null;
        restoreSavedIndicators(toRestore);
      }
      updateIndicatorsCountBadge();
      mountChartHoverOhlcBar();
      refreshChartHoverOhlc();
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

function updatePriceDisplay(price, timestamp, bar) {
  const priceElem = document.getElementById('chart-price-val');
  const symElem = document.getElementById('side-wl-live-symbol');
  const timeElem = document.getElementById('chart-price-time');

  if (symElem && state.selectedSymbol) {
    symElem.textContent = state.selectedSymbol;
  }
  if (priceElem) {
    priceElem.textContent = formatPrice(price);
  }
  if (bar) {
    const o = Number(bar.open ?? bar.o);
    const h = Number(bar.high ?? bar.h);
    const l = Number(bar.low ?? bar.l);
    const c = Number(bar.close ?? bar.c ?? price);
    const oEl = document.getElementById('wl-ohlc-o');
    const hEl = document.getElementById('wl-ohlc-h');
    const lEl = document.getElementById('wl-ohlc-l');
    const cEl = document.getElementById('wl-ohlc-c');
    const isUp = Number.isFinite(o) && Number.isFinite(c) ? c >= o : true;
    const dirClass = isUp ? 'text-green' : 'text-red';
    if (oEl && Number.isFinite(o) && o > 0) oEl.textContent = formatPrice(o);
    if (hEl && Number.isFinite(h) && h > 0) hEl.textContent = formatPrice(h);
    if (lEl && Number.isFinite(l) && l > 0) lEl.textContent = formatPrice(l);
    if (cEl && Number.isFinite(c) && c > 0) {
      cEl.textContent = formatPrice(c);
      cEl.className = dirClass;
    }
    if (priceElem && Number.isFinite(o) && o > 0) {
      priceElem.className = `price-val font-mono ${dirClass}`;
    }
    if (typeof chartHoverOhlcState !== 'undefined' && !chartHoverOhlcState.isHovering) {
      const orch = state.chart && state.chart.orchestrator;
      const rawBars = orch && Array.isArray(orch.rawBars) ? orch.rawBars : [];
      const prevBar = rawBars.length >= 2 ? rawBars[rawBars.length - 2] : null;
      renderChartHoverOhlc(bar, prevBar);
    }
  }
  if (timeElem && timestamp) {
    const date = new Date(timestamp);
    timeElem.textContent = `Last update: ${date.toLocaleTimeString()}`;
  }
}

let symbolSearchMatches = [];
let symbolSearchRenderedCount = 0;
const SYMBOL_SEARCH_PAGE_SIZE = 40;

function renderSymbolSearchItemHtml(sym) {
  const isFutures = sym.endsWith('_FUTURES');
  const pill = isFutures
    ? `<span class="symbol-market-pill futures">FUTURES</span>`
    : `<span class="symbol-market-pill spot">SPOT</span>`;
  const activeCls = sym === state.selectedSymbol ? 'active' : '';
  const safeSym = escapeHtml(sym);
  return `<div class="symbol-search-item ${activeCls}" onclick="selectSearchedSymbol('${safeSym}')"><span>${safeSym}</span>${pill}</div>`;
}

function appendSymbolSearchPage() {
  const resultsEl = document.getElementById('chart-symbol-search-results');
  if (!resultsEl || symbolSearchRenderedCount >= symbolSearchMatches.length) return;

  const nextBatch = symbolSearchMatches.slice(
    symbolSearchRenderedCount,
    symbolSearchRenderedCount + SYMBOL_SEARCH_PAGE_SIZE
  );
  if (nextBatch.length === 0) return;

  resultsEl.insertAdjacentHTML('beforeend', nextBatch.map(renderSymbolSearchItemHtml).join(''));
  symbolSearchRenderedCount += nextBatch.length;
}

function renderSymbolSearchResults(rawQuery) {
  const resultsEl = document.getElementById('chart-symbol-search-results');
  if (!resultsEl) return;

  const q = String(rawQuery || '').trim().toUpperCase();
  symbolSearchMatches = (state.symbols || []).filter(s => !q || s.toUpperCase().includes(q));
  symbolSearchRenderedCount = 0;
  resultsEl.innerHTML = '';
  resultsEl.scrollTop = 0;

  if (symbolSearchMatches.length === 0) {
    resultsEl.innerHTML = `<div class="side-empty" style="padding:0.75rem;">No symbols found</div>`;
    resultsEl.style.display = 'block';
    return;
  }

  appendSymbolSearchPage();
  resultsEl.style.display = 'block';

  if (!resultsEl.dataset.scrollBound) {
    resultsEl.dataset.scrollBound = '1';
    resultsEl.addEventListener('scroll', () => {
      if (resultsEl.scrollTop + resultsEl.clientHeight >= resultsEl.scrollHeight - 24) {
        appendSymbolSearchPage();
      }
    });
  }
}

function selectSearchedSymbol(symbol) {
  const input = document.getElementById('chart-symbol-search');
  const resultsEl = document.getElementById('chart-symbol-search-results');
  if (input) input.value = '';
  if (resultsEl) resultsEl.style.display = 'none';
  onSymbolChange(symbol);
}

function handleSymbolSearchKeydown(event) {
  if (event.key === 'Escape') {
    const resultsEl = document.getElementById('chart-symbol-search-results');
    if (resultsEl) resultsEl.style.display = 'none';
    event.target.blur();
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    const q = event.target.value.trim().toUpperCase();
    if (!q) return;
    const exact = (state.symbols || []).find(s => s.toUpperCase() === q);
    const first = exact || (state.symbols || []).find(s => s.toUpperCase().includes(q));
    if (first) {
      selectSearchedSymbol(first);
    } else {
      showToast(`Symbol "${q}" not found.`, 'warning');
    }
  }
}

document.addEventListener('click', (event) => {
  const wrap = event.target.closest && event.target.closest('.chart-symbol-search-wrap');
  if (!wrap) {
    const resultsEl = document.getElementById('chart-symbol-search-results');
    if (resultsEl) resultsEl.style.display = 'none';
  }
});

async function onSymbolChange(newSymbol) {
  await flushPendingChartSaves();
  state.selectedSymbol = newSymbol;
  const select = document.getElementById('chart-symbol-select');
  if (select) select.value = newSymbol;
  state.loadedDrawingsSymbol = null;
  renderSideWatchlist();
  renderSideNotes();
  scheduleSaveChartLayout();
  loadCandleHistory();
}

function setTimeframe(tf) {
  state.selectedTimeframe = tf;
  document.querySelectorAll('#timeframe-selector .tf-btn').forEach(b => {
    if (b.dataset.tf === tf) b.classList.add('active');
    else b.classList.remove('active');
  });
  scheduleSaveChartLayout();
  loadCandleHistory();
}

function setCountback(val) {
  state.selectedCountback = parseInt(val, 10) || 100;
  scheduleSaveChartLayout();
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
    // Reset watchlist to default on logout
    state.watchlist = [...state.defaultWatchlist];
    state.watchlistIsDefault = true;
    renderWatchlistMeta();
    renderMarketGrid();

    // Clear cached chart state flags on logout so next user gets their own saved layout/drawings
    state.chartLayoutLoaded = false;
    state.loadedDrawingsSymbol = null;
    clearTimeout(state.saveDrawingsTimer);
    clearTimeout(state.saveLayoutTimer);

    closeWebSocket();
  } catch (err) {
    showToast(err.message || 'Failed to cancel subscription', 'error');
  }
}

// =============================================================================
// 8. TAB 4: ECONOMIC CALENDAR (TRADINGVIEW-STYLE)
// =============================================================================
const COUNTRY_META = {
  US: { flag: '🇺🇸', name: 'United States' },
  EU: { flag: '🇪🇺', name: 'Euro Area' },
  GB: { flag: '🇬🇧', name: 'United Kingdom' },
  JP: { flag: '🇯🇵', name: 'Japan' },
  CN: { flag: '🇨🇳', name: 'Mainland China' },
  AU: { flag: '🇦🇺', name: 'Australia' },
  CA: { flag: '🇨🇦', name: 'Canada' },
  DE: { flag: '🇩🇪', name: 'Germany' },
  FR: { flag: '🇫🇷', name: 'France' },
  IT: { flag: '🇮🇹', name: 'Italy' },
  BR: { flag: '🇧🇷', name: 'Brazil' },
  AR: { flag: '🇦🇷', name: 'Argentina' },
  IN: { flag: '🇮🇳', name: 'India' },
  ID: { flag: '🇮🇩', name: 'Indonesia' },
  KR: { flag: '🇰🇷', name: 'South Korea' },
  MX: { flag: '🇲🇽', name: 'Mexico' },
  RU: { flag: '🇷🇺', name: 'Russia' },
  SA: { flag: '🇸🇦', name: 'Saudi Arabia' },
  ZA: { flag: '🇿🇦', name: 'South Africa' },
  TR: { flag: '🇹🇷', name: 'Turkey' },
  USD: { flag: '🇺🇸', name: 'USD' },
  EUR: { flag: '🇪🇺', name: 'EUR' },
  GBP: { flag: '🇬🇧', name: 'GBP' },
  JPY: { flag: '🇯🇵', name: 'JPY' },
  AUD: { flag: '🇦🇺', name: 'AUD' },
  CAD: { flag: '🇨🇦', name: 'CAD' },
  CHF: { flag: '🇨🇭', name: 'CHF' },
  NZD: { flag: '🇳🇿', name: 'NZD' },
};

function getStartOfWeek(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0 = Sun, 1 = Mon
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function getLocalTimezoneLabel() {
  const offsetMin = -new Date().getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return mm === 0 ? `UTC${sign}${hh}` : `UTC${sign}${hh}:${String(mm).padStart(2, '0')}`;
}

function initEventsWeekIfNeeded() {
  if (!state.eventsWeekStart) {
    state.eventsWeekStart = getStartOfWeek(new Date());
  }
  const tzEl = document.getElementById('events-timezone-pill');
  if (tzEl) tzEl.textContent = getLocalTimezoneLabel();
}

function updateEventsDateRangeLabel() {
  const rangeEl = document.getElementById('events-date-range');
  if (!rangeEl || !state.eventsWeekStart) return;
  const start = new Date(state.eventsWeekStart);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const startStr = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const endStr = end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  rangeEl.textContent = `${startStr} — ${endStr}`;
}

function shiftEventsWeek(delta) {
  initEventsWeekIfNeeded();
  const next = new Date(state.eventsWeekStart);
  next.setDate(next.getDate() + delta * 7);
  state.eventsWeekStart = next;
  renderEconomicCalendar();
}

function goToEventsToday() {
  state.eventsWeekStart = getStartOfWeek(new Date());
  renderEconomicCalendar();
}

function toggleHighImportanceEvents() {
  state.eventsHighOnly = !state.eventsHighOnly;
  const btn = document.getElementById('events-high-only-btn');
  if (btn) btn.classList.toggle('active', state.eventsHighOnly);
  renderEconomicCalendar();
}

function setEventsCountryFilter(val) {
  state.eventsCountry = val || 'all';
  renderEconomicCalendar();
}

function populateEventsCountryFilter(events) {
  const select = document.getElementById('events-country-filter');
  if (!select) return;
  const current = state.eventsCountry || 'all';
  const codes = Array.from(new Set(
    (events || [])
      .map(e => String(e.country || e.currency || '').toUpperCase().trim())
      .filter(Boolean)
  )).sort();

  select.innerHTML = [
    `<option value="all"${current === 'all' ? ' selected' : ''}>All Economies</option>`,
    ...codes.map(code => {
      const meta = COUNTRY_META[code];
      const label = meta ? `${meta.flag} ${meta.name}` : code;
      return `<option value="${escapeHtml(code)}"${current === code ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    }),
  ].join('');
}

function parseEventDate(evt) {
  if (evt.dateline && Number(evt.dateline) > 0) {
    return new Date(Number(evt.dateline));
  }
  const d = new Date(evt.date);
  return Number.isNaN(d.getTime()) ? null : d;
}

function renderImpactBars(impactName) {
  const lower = String(impactName || 'low').toLowerCase();
  const cls = lower === 'high' ? 'high' : (lower === 'medium' ? 'medium' : 'low');
  return `<span class="impact-bars ${cls}" title="${escapeHtml(impactName || 'Low')} importance" aria-label="${escapeHtml(impactName || 'Low')} importance"><span></span><span></span><span></span></span>`;
}

async function loadEconomicEvents() {
  const container = document.getElementById('events-calendar-body');
  if (!container) return;

  initEventsWeekIfNeeded();
  updateEventsDateRangeLabel();
  container.innerHTML = `<div class="empty-state">Loading economic calendar events...</div>`;

  try {
    const res = await apiCall('/api/v1/data/economic-events?limit=200');
    state.economicEvents = Array.isArray(res?.events) ? res.events : [];
    populateEventsCountryFilter(state.economicEvents);
    renderEconomicCalendar();
    renderSideEconomicEvents();
  } catch (err) {
    state.economicEvents = [];
    const countBadge = document.getElementById('events-count-badge');
    if (countBadge) countBadge.textContent = '0 events';

    if (err.status === 403 || err.status === 401) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="text-red">Subscription Required:</span> Economic calendar data is restricted to active subscribers.
          <button class="btn btn-xs btn-primary ml-2" onclick="switchTab('subscriptions')">Upgrade Plan</button>
        </div>
      `;
    } else {
      container.innerHTML = `<div class="empty-state text-red">Failed to load events: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function renderEconomicCalendar() {
  const container = document.getElementById('events-calendar-body');
  const countBadge = document.getElementById('events-count-badge');
  if (!container) return;

  initEventsWeekIfNeeded();
  updateEventsDateRangeLabel();

  const weekStart = state.eventsWeekStart;
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);

  let filtered = (state.economicEvents || []).map(evt => ({
    evt,
    dateObj: parseEventDate(evt),
  })).filter(item => item.dateObj !== null);

  if (state.eventsHighOnly) {
    filtered = filtered.filter(item => String(item.evt.impact_name || item.evt.impact || '').toLowerCase() === 'high');
  }

  if (state.eventsCountry && state.eventsCountry !== 'all') {
    const target = state.eventsCountry.toUpperCase();
    filtered = filtered.filter(item => {
      const c1 = String(item.evt.country || '').toUpperCase();
      const c2 = String(item.evt.currency || '').toUpperCase();
      return c1 === target || c2 === target;
    });
  }

  // Filter to selected week if any events fall inside it; otherwise show empty notice with navigation hint
  const inWeek = filtered.filter(item => item.dateObj >= weekStart && item.dateObj < weekEnd);
  inWeek.sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());

  if (countBadge) {
    countBadge.textContent = `${inWeek.length} event${inWeek.length === 1 ? '' : 's'}`;
  }

  if (inWeek.length === 0) {
    const extraHint = filtered.length > 0
      ? ' Try switching weeks with ‹ / › or turning off filters.'
      : '';
    container.innerHTML = `<div class="empty-state">No economic events match this view.${extraHint}</div>`;
    return;
  }

  // Group by local YYYY-MM-DD
  const groups = new Map();
  for (const item of inWeek) {
    const d = item.dateObj;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!groups.has(key)) {
      groups.set(key, { dateObj: d, items: [] });
    }
    groups.get(key).items.push(item);
  }

  container.innerHTML = Array.from(groups.values()).map(group => {
    const dayHeading = group.dateObj.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });

    const rowsHtml = group.items.map(({ evt, dateObj }) => {
      const timeStr = dateObj.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const countryCode = String(evt.country || evt.currency || '').toUpperCase();
      const meta = COUNTRY_META[countryCode] || COUNTRY_META[String(evt.currency || '').toUpperCase()];
      const flag = meta ? meta.flag : '🌐';
      const label = meta ? meta.name : (countryCode || '--');
      const impactName = evt.impact_name || evt.impact || 'Low';
      const safeUrl = (evt.url && /^https?:\/\//i.test(evt.url)) ? evt.url : '';
      const titleHtml = safeUrl
        ? `<a class="cal-event-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(evt.name)}</a>`
        : `<span class="cal-event-title">${escapeHtml(evt.name)}</span>`;

      return `
        <div class="cal-event-row">
          <div class="cal-col-time font-mono">${timeStr}</div>
          <div class="cal-col-country">
            <span class="cal-flag" aria-hidden="true">${flag}</span>
            <span class="cal-country-name">${escapeHtml(label)}</span>
          </div>
          <div class="cal-col-impact">${renderImpactBars(impactName)}</div>
          <div class="cal-col-title">${titleHtml}</div>
          <div class="cal-col-num font-mono cal-actual" data-label="Actual">${escapeHtml(evt.actual || '')}</div>
          <div class="cal-col-num font-mono text-muted" data-label="Forecast">${escapeHtml(evt.forecast || '')}</div>
          <div class="cal-col-num font-mono text-dim" data-label="Prior">${escapeHtml(evt.previous || '')}</div>
        </div>
      `;
    }).join('');

    return `
      <div class="cal-day-block">
        <div class="cal-day-header">
          <div class="cal-day-title">${escapeHtml(dayHeading)}</div>
          <div class="cal-col-num cal-head-label">Actual</div>
          <div class="cal-col-num cal-head-label">Forecast</div>
          <div class="cal-col-num cal-head-label">Prior</div>
        </div>
        <div class="cal-day-rows">${rowsHtml}</div>
      </div>
    `;
  }).join('');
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

function getActiveTickerTag() {
  const sym = String(state.selectedSymbol || 'BTCUSDT').toUpperCase();
  return sym.includes(':') ? sym : `BINANCE:${sym}`;
}

function noteMatchesSymbol(note, symbol) {
  const sym = String(symbol || state.selectedSymbol || '').toUpperCase();
  const cat = String(note?.category || '').trim().toUpperCase();
  if (!cat || !sym) return false;
  return cat === sym || cat === `BINANCE:${sym}` || cat.endsWith(`:${sym}`);
}

function renderSideNotes() {
  const pill = document.getElementById('side-notes-ticker-pill');
  const body = document.getElementById('side-notes-body');
  const tickerTag = getActiveTickerTag();
  if (pill) pill.textContent = tickerTag;
  if (!body) return;

  if (!state.token) {
    body.innerHTML = `<div class="side-empty">Sign in to view and save notes for ${escapeHtml(tickerTag)}.</div>`;
    return;
  }

  const matched = (state.notes || []).filter(n => noteMatchesSymbol(n, state.selectedSymbol));
  if (matched.length === 0) {
    body.innerHTML = `<div class="side-empty">No notes yet for ${escapeHtml(tickerTag)}.</div>`;
    return;
  }

  body.innerHTML = matched.map(note => {
    const updatedAt = note.updated_at || note.created_at;
    const dateStr = updatedAt
      ? new Date(updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    return `
      <div class="side-note-card">
        <div class="side-note-head">
          <span class="side-note-title">${escapeHtml(note.title || 'Untitled')}</span>
          <button type="button" class="ticker-remove-btn" title="Delete note" onclick="deleteNote(${note.id})">×</button>
        </div>
        <div class="side-note-content">${escapeHtml(note.content || '')}</div>
        <div class="side-note-meta">
          <span>${escapeHtml(note.category || tickerTag)}</span>
          <span>${escapeHtml(dateStr)}</span>
        </div>
      </div>
    `;
  }).join('');
}

async function handleSideNoteSubmit(event) {
  event.preventDefault();
  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to save ticker notes.', 'info');
    return;
  }

  const titleEl = document.getElementById('side-note-title');
  const contentEl = document.getElementById('side-note-content');
  const btn = document.getElementById('side-note-submit-btn');

  const title = titleEl ? titleEl.value.trim() : '';
  const content = contentEl ? contentEl.value.trim() : '';
  const category = getActiveTickerTag();
  if (!title || !content) return;

  if (btn) btn.disabled = true;
  try {
    const created = await apiCall('/api/v1/notes', {
      method: 'POST',
      body: JSON.stringify({ title, content, category }),
    });
    state.notes.unshift(created);
    if (titleEl) titleEl.value = '';
    if (contentEl) contentEl.value = '';
    renderSideNotes();
    renderNotesList();
    showToast(`Saved note for ${category}.`, 'success');
  } catch (err) {
    showToast(err.message || 'Failed to save note', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderNotesList() {
  const listEl = document.getElementById('notes-list');
  const countBadge = document.getElementById('notes-count-badge');
  renderSideNotes();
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
    // Reset watchlist to default on logout
    state.watchlist = [...state.defaultWatchlist];
    state.watchlistIsDefault = true;
    renderWatchlistMeta();
    renderMarketGrid();

    // Clear cached chart state flags on logout so next user gets their own saved layout/drawings
    state.chartLayoutLoaded = false;
    state.loadedDrawingsSymbol = null;
    clearTimeout(state.saveDrawingsTimer);
    clearTimeout(state.saveLayoutTimer);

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
      // If user is already viewing the chart when WS connects, fetch latest drawings over WS
      if (state.activeTab === 'chart' && state.chart && state.token) {
        sendWSRaw({ action: 'get_chart_state', symbol: CHART_LAYOUT_KEY });
        sendWSRaw({ action: 'get_chart_state', symbol: state.selectedSymbol });
      }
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
    const topics = [
      'alerts',
      `candles:${state.selectedSymbol}:${state.selectedTimeframe}`
    ];
    if (state.chartSidePane === 'watchlist') {
      getActiveWatchlistSymbols().slice(0, 50).forEach(s => {
        topics.push(`candles:${s}:1m`);
      });
    } else if (state.chartSidePane === 'demo') {
      topics.push(`candles:${state.selectedSymbol}:1m`);
      if (typeof demoState !== 'undefined' && demoState.summary && Array.isArray(demoState.summary.positions)) {
        demoState.summary.positions.forEach(p => {
          if (p.symbol) topics.push(`candles:${String(p.symbol).toUpperCase()}:1m`);
        });
      }
    }
    return topics;
  }

  return [
    'alerts',
    ...getActiveWatchlistSymbols().slice(0, 50).map(s => `candles:${s}:1m`)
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

    // Update live Demo Trade P&L in-place on every incoming tick (Live accounts)
    if (typeof updateDemoLivePnL === 'function' && !(typeof replayState !== 'undefined' && replayState.active)) {
      const liveClose = parseFloat(candle.close || candle.c);
      if (Number.isFinite(liveClose) && liveClose > 0) {
        updateDemoLivePnL(sym, liveClose);
      }
    }

    // If candle belongs to the currently active chart symbol & timeframe, push to Vela in real-time (paused during Replay)!
    if (sym === state.selectedSymbol && tf === state.selectedTimeframe && !(typeof replayState !== 'undefined' && replayState.active)) {
      const bar = normalizeCandleBar(candle);
      if (Number.isFinite(bar.time) && bar.time > 0) {
        updatePriceDisplay(bar.close, bar.time, bar);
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
  } else if (msg.type === 'demo_update') {
    if (typeof handleDemoWSUpdate === 'function') handleDemoWSUpdate(msg.data);
  } else if (msg.type === 'chart_state') {
    const payload = msg.data;
    const isRemoteUpdate = msg.message === 'chart state updated';
    if (payload && payload.symbol === CHART_LAYOUT_KEY) {
      applyChartLayoutPayload(payload, { isRemoteUpdate });
    } else if (payload && payload.symbol) {
      applyChartDrawingsPayload(payload, { isRemoteUpdate });
    }
  } else if (msg.type === 'chart_state_saved') {
    console.log('Chart state saved via WS:', msg.data?.symbol);
  } else if (msg.type === 'chart_command') {
    handleAIChartCommand(msg.data);
  } else if (msg.type === 'ai_response') {
    finishAIChatRequest(msg.data, null);
  } else if (msg.type === 'ai_error') {
    finishAIChatRequest(null, msg.message || 'AI request failed');
  } else if (msg.type === 'status') {
    console.log('WS Server Status:', msg.message, msg.data);
  }
}

function undoLastAIDrawings() {
  if (!state.chart || !state.chart.drawings || !state.lastDrawingsSnapshot) return false;
  try {
    state.chart.drawings.fromJSON(state.lastDrawingsSnapshot);
    state.lastDrawingsSnapshot = null;
    scheduleSaveChartDrawings(state.selectedSymbol);
    return true;
  } catch (err) {
    console.warn('Failed to undo AI drawings:', err);
    return false;
  }
}

function handleAIChartCommand(cmd) {
  if (!cmd || typeof cmd.action !== 'string') return;
  const action = cmd.action.trim();
  const payload = cmd.payload && typeof cmd.payload === 'object' ? cmd.payload : {};

  switch (action) {
    case 'set_market': {
      let changed = false;
      if (typeof payload.symbol === 'string' && payload.symbol.trim()) {
        const nextSymbol = payload.symbol.trim().toUpperCase();
        state.selectedSymbol = nextSymbol;
        state.loadedDrawingsSymbol = null;
        const select = document.getElementById('chart-symbol-select');
        if (select) select.value = nextSymbol;
        changed = true;
      }
      if (typeof payload.timeframe === 'string' && payload.timeframe.trim()) {
        const nextTf = payload.timeframe.trim();
        state.selectedTimeframe = nextTf;
        document.querySelectorAll('#timeframe-selector .tf-btn').forEach(b => {
          if (b.dataset.tf === nextTf) b.classList.add('active');
          else b.classList.remove('active');
        });
        changed = true;
      }
      if (payload.countback !== undefined && payload.countback !== null) {
        const nextCb = parseInt(payload.countback, 10);
        if (Number.isFinite(nextCb) && nextCb > 0) {
          state.selectedCountback = nextCb;
          const cbSelect = document.getElementById('chart-countback');
          if (cbSelect) cbSelect.value = String(nextCb);
          changed = true;
        }
      }
      if (changed) {
        scheduleSaveChartLayout();
        loadCandleHistory();
      }
      break;
    }

    case 'add_indicator': {
      if (typeof payload.type === 'string' && payload.type.trim()) {
        addChartIndicator(payload.type.trim());
      }
      break;
    }

    case 'remove_indicator': {
      if (!state.chart || typeof state.chart.indicators !== 'function') break;
      const list = state.chart.indicators();
      const targetId = typeof payload.id === 'string' ? payload.id.trim() : '';
      const targetType = typeof payload.type === 'string' ? payload.type.trim() : '';
      let removed = false;
      for (const handle of list) {
        if ((targetId && handle.id === targetId) || (!targetId && targetType && handle.type === targetType)) {
          if (typeof handle.remove === 'function') {
            handle.remove();
            removed = true;
            if (targetId) break;
          }
        }
      }
      if (removed) {
        updateIndicatorsCountBadge();
        scheduleSaveChartLayout();
        renderIndicatorsModal();
      }
      break;
    }

    case 'add_drawing': {
      if (state.activeTab !== 'chart' && typeof switchTab === 'function') {
        switchTab('chart');
      }
      if (!state.chart || !state.chart.drawings || typeof state.chart.drawings.add !== 'function') break;
      if (typeof payload.type !== 'string' || !payload.type.trim() || !Array.isArray(payload.anchors)) break;
      if (typeof state.chart.drawings.toJSON === 'function') {
        state.lastDrawingsSnapshot = state.chart.drawings.toJSON();
      }
      const extraProps = payload.props && typeof payload.props === 'object' ? payload.props : {};
      state.chart.drawings.add(payload.type.trim(), {
        paneId: 'price',
        anchors: payload.anchors,
        ...extraProps,
      });
      scheduleSaveChartDrawings(state.selectedSymbol);
      break;
    }

    case 'clear_drawings': {
      if (!state.chart || !state.chart.drawings || typeof state.chart.drawings.fromJSON !== 'function') break;
      if (typeof state.chart.drawings.toJSON === 'function') {
        state.lastDrawingsSnapshot = state.chart.drawings.toJSON();
      }
      state.chart.drawings.fromJSON({ version: 1, drawings: [] });
      scheduleSaveChartDrawings(state.selectedSymbol);
      break;
    }

    case 'set_range': {
      if (!state.chart || typeof state.chart.setVisibleRangePreset !== 'function') break;
      if (typeof payload.preset === 'string' && payload.preset.trim()) {
        state.chart.setVisibleRangePreset(payload.preset.trim());
      }
      break;
    }

    case 'update_watchlist': {
      if (Array.isArray(payload.symbols)) {
        saveWatchlist(payload.symbols);
      }
      break;
    }

    case 'capture_screenshot': {
      if (!state.chart || !state.chart.renderer || typeof state.chart.renderer.screenshot !== 'function') break;
      try {
        const result = state.chart.renderer.screenshot();
        if (result && typeof result.then === 'function') {
          result.then(dataUrl => {
            state.lastChartScreenshot = dataUrl;
            console.log('AI chart screenshot captured');
          }).catch(err => {
            console.warn('Failed to capture chart screenshot:', err);
          });
        } else {
          state.lastChartScreenshot = result;
          console.log('AI chart screenshot captured');
        }
      } catch (err) {
        console.warn('Failed to capture chart screenshot:', err);
      }
      break;
    }

    default:
      console.warn('Unknown AI chart command action:', action);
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
// 11a. PRICE & INDICATOR ALERTS MODAL
// =============================================================================
const PA_MAX_CONDITIONS = 5;
const PA_MAX_CHART_INDICATORS = 6;
let paMode = 'simple';
let paConditions = [];
let paChartIndicators = [];

function paDefaultOperand(type) {
  switch (type) {
    case 'number':
      return { type: 'number', value: 20 };
    case 'sma':
    case 'ema':
      return { type, period: 20 };
    case 'rsi':
    case 'atr':
      return { type, period: 14 };
    case 'bb':
      return { type: 'bb', period: 20, std_dev: 2, field: 'upper' };
    case 'macd':
      return { type: 'macd', fast: 12, slow: 26, signal: 9, field: 'histogram' };
    case 'price':
    case 'vwap':
    case 'obv':
    default:
      return { type: type || 'price' };
  }
}

function paDefaultChartIndicator(type) {
  switch (type) {
    case 'sma':
    case 'ema':
      return { type, period: 20 };
    case 'rsi':
    case 'atr':
      return { type, period: 14 };
    case 'bb':
      return { type: 'bb', period: 20, std_dev: 2 };
    case 'macd':
      return { type: 'macd', fast: 12, slow: 26, signal: 9 };
    case 'vwap':
    case 'obv':
    default:
      return { type: type || 'ema', ...(type === 'ema' ? { period: 20 } : {}) };
  }
}

function paFormatTimeframe(tf) {
  if (!tf) return '';
  const map = { '60m': '1h', '240m': '4h' };
  return map[tf] || tf;
}

function paFormatOperand(op) {
  if (!op) return '';
  switch (op.type) {
    case 'number':
      return String(op.value ?? 0);
    case 'price':
    case 'vwap':
    case 'obv':
      return op.type;
    case 'sma':
    case 'ema':
    case 'rsi':
    case 'atr':
      return `${op.type}(${op.period || (op.type === 'rsi' || op.type === 'atr' ? 14 : 20)})`;
    case 'bb':
      return `bb.${op.field || 'middle'}(${op.period || 20},${op.std_dev || 2})`;
    case 'macd':
      return `macd.${op.field || 'macd'}(${op.fast || 12},${op.slow || 26},${op.signal || 9})`;
    default:
      return op.type || '';
  }
}

function setPriceAlertMode(mode) {
  paMode = mode === 'compound' ? 'compound' : 'simple';
  const simpleTab = document.getElementById('pa-mode-simple');
  const compoundTab = document.getElementById('pa-mode-compound');
  const simpleFields = document.getElementById('pa-simple-fields');
  const compoundFields = document.getElementById('pa-compound-fields');

  if (simpleTab) simpleTab.classList.toggle('active', paMode === 'simple');
  if (compoundTab) compoundTab.classList.toggle('active', paMode === 'compound');
  if (simpleFields) simpleFields.style.display = paMode === 'simple' ? 'grid' : 'none';
  if (compoundFields) compoundFields.style.display = paMode === 'compound' ? 'block' : 'none';

  if (paMode === 'compound' && paConditions.length === 0) {
    paConditions = [
      { left: paDefaultOperand('ema'), op: '>', right: { type: 'number', value: 20 } },
    ];
    renderAlertConditionRows();
  }
}

function toggleAlertChartConfig() {
  const cb = document.getElementById('pa-include-chart');
  const fields = document.getElementById('pa-chart-config-fields');
  if (fields) fields.style.display = cb && cb.checked ? 'block' : 'none';
  if (cb && cb.checked && paChartIndicators.length === 0) {
    paChartIndicators = [{ type: 'ema', period: 20 }];
    renderChartIndicatorRows();
  }
}

function renderOperandInputs(side, idx, op) {
  const types = side === 'left'
    ? ['price', 'ema', 'sma', 'rsi', 'macd', 'bb', 'atr', 'vwap', 'obv']
    : ['number', 'price', 'ema', 'sma', 'rsi', 'macd', 'bb', 'atr', 'vwap', 'obv'];
  const optionsHtml = types
    .map(t => `<option value="${t}" ${op.type === t ? 'selected' : ''}>${t.toUpperCase()}</option>`)
    .join('');

  let paramsHtml = '';
  if (op.type === 'number') {
    paramsHtml = `<input type="number" step="any" class="form-control font-mono pa-inline-control pa-inline-val" value="${escapeHtml(op.value ?? '')}" placeholder="value" onchange="updateAlertOperandParam(${idx}, '${side}', 'value', this.value)">`;
  } else if (op.type === 'sma' || op.type === 'ema' || op.type === 'rsi' || op.type === 'atr') {
    paramsHtml = `<input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(op.period || '')}" title="Period" placeholder="period" onchange="updateAlertOperandParam(${idx}, '${side}', 'period', this.value)">`;
  } else if (op.type === 'bb') {
    const field = op.field || 'upper';
    paramsHtml = `
      <select class="form-control pa-inline-control" onchange="updateAlertOperandParam(${idx}, '${side}', 'field', this.value)">
        <option value="upper" ${field === 'upper' ? 'selected' : ''}>Upper</option>
        <option value="middle" ${field === 'middle' ? 'selected' : ''}>Middle</option>
        <option value="lower" ${field === 'lower' ? 'selected' : ''}>Lower</option>
      </select>
      <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(op.period || 20)}" title="Period" placeholder="p" onchange="updateAlertOperandParam(${idx}, '${side}', 'period', this.value)">
      <input type="number" step="0.1" min="0.1" max="10" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(op.std_dev || 2)}" title="StdDev" placeholder="sd" onchange="updateAlertOperandParam(${idx}, '${side}', 'std_dev', this.value)">
    `;
  } else if (op.type === 'macd') {
    const field = op.field || 'histogram';
    paramsHtml = `
      <select class="form-control pa-inline-control" onchange="updateAlertOperandParam(${idx}, '${side}', 'field', this.value)">
        <option value="macd" ${field === 'macd' ? 'selected' : ''}>MACD</option>
        <option value="signal" ${field === 'signal' ? 'selected' : ''}>Signal</option>
        <option value="histogram" ${field === 'histogram' ? 'selected' : ''}>Hist</option>
      </select>
      <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(op.fast || 12)}" title="Fast" onchange="updateAlertOperandParam(${idx}, '${side}', 'fast', this.value)">
      <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(op.slow || 26)}" title="Slow" onchange="updateAlertOperandParam(${idx}, '${side}', 'slow', this.value)">
      <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(op.signal || 9)}" title="Signal" onchange="updateAlertOperandParam(${idx}, '${side}', 'signal', this.value)">
    `;
  }

  return `
    <div class="pa-operand-group">
      <select class="form-control pa-inline-control" onchange="changeAlertOperandType(${idx}, '${side}', this.value)">
        ${optionsHtml}
      </select>
      ${paramsHtml}
    </div>
  `;
}

function renderAlertConditionRows() {
  const listEl = document.getElementById('pa-conditions-list');
  const addBtn = document.getElementById('pa-add-cond-btn');
  if (addBtn) addBtn.disabled = paConditions.length >= PA_MAX_CONDITIONS;
  if (!listEl) return;

  const ops = [
    ['>', '>'],
    ['>=', '>='],
    ['<', '<'],
    ['<=', '<='],
    ['cross_above', 'Cross ↑'],
    ['cross_below', 'Cross ↓'],
    ['cross', 'Cross ↕'],
  ];

  listEl.innerHTML = paConditions.map((c, idx) => {
    const opOptions = ops.map(([val, label]) => `<option value="${val}" ${c.op === val ? 'selected' : ''}>${label}</option>`).join('');
    const removeBtn = paConditions.length > 1
      ? `<button type="button" class="btn btn-xs btn-danger-outline" onclick="removeAlertConditionRow(${idx})" title="Remove condition">✕</button>`
      : '';
    return `
      <div class="pa-cond-row">
        ${renderOperandInputs('left', idx, c.left)}
        <select class="form-control pa-inline-control pa-op-select" onchange="updateAlertConditionOp(${idx}, this.value)">
          ${opOptions}
        </select>
        ${renderOperandInputs('right', idx, c.right)}
        ${removeBtn}
      </div>
    `;
  }).join('');
}

function addAlertConditionRow() {
  if (paConditions.length >= PA_MAX_CONDITIONS) return;
  const ticker = state.tickers[state.selectedSymbol];
  const liveClose = ticker ? parseFloat(ticker.c || ticker.close || 0) : 0;
  const nextCond = paConditions.length === 1 && liveClose > 0
    ? { left: { type: 'price' }, op: '>=', right: { type: 'number', value: liveClose } }
    : { left: paDefaultOperand('rsi'), op: '>', right: { type: 'number', value: 50 } };
  paConditions.push(nextCond);
  renderAlertConditionRows();
}

function removeAlertConditionRow(idx) {
  if (paConditions.length <= 1) return;
  paConditions.splice(idx, 1);
  renderAlertConditionRows();
}

function changeAlertOperandType(idx, side, newType) {
  if (!paConditions[idx]) return;
  paConditions[idx][side] = paDefaultOperand(newType);
  renderAlertConditionRows();
}

function updateAlertOperandParam(idx, side, field, rawValue) {
  if (!paConditions[idx]) return;
  const op = paConditions[idx][side];
  if (field === 'field') {
    op[field] = rawValue;
  } else if (field === 'value' || field === 'std_dev') {
    op[field] = rawValue === '' ? undefined : parseFloat(rawValue);
  } else {
    op[field] = rawValue === '' ? undefined : parseInt(rawValue, 10);
  }
}

function updateAlertConditionOp(idx, op) {
  if (!paConditions[idx]) return;
  paConditions[idx].op = op;
}

function renderChartIndicatorRows() {
  const listEl = document.getElementById('pa-chart-indicators-list');
  const addBtn = document.getElementById('pa-add-chart-ind-btn');
  if (addBtn) addBtn.disabled = paChartIndicators.length >= PA_MAX_CHART_INDICATORS;
  if (!listEl) return;

  if (paChartIndicators.length === 0) {
    listEl.innerHTML = `<div class="empty-state" style="padding:0.4rem;">No overlay/pane indicators selected.</div>`;
    return;
  }

  const types = ['ema', 'sma', 'bb', 'vwap', 'rsi', 'macd', 'atr', 'obv'];
  listEl.innerHTML = paChartIndicators.map((ind, idx) => {
    const opts = types.map(t => `<option value="${t}" ${ind.type === t ? 'selected' : ''}>${t.toUpperCase()}</option>`).join('');
    let params = '';
    if (ind.type === 'sma' || ind.type === 'ema' || ind.type === 'rsi' || ind.type === 'atr') {
      params = `<input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(ind.period || '')}" title="Period" placeholder="period" onchange="updateChartIndicatorParam(${idx}, 'period', this.value)">`;
    } else if (ind.type === 'bb') {
      params = `
        <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(ind.period || 20)}" title="Period" placeholder="p" onchange="updateChartIndicatorParam(${idx}, 'period', this.value)">
        <input type="number" step="0.1" min="0.1" max="10" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(ind.std_dev || 2)}" title="StdDev" placeholder="sd" onchange="updateChartIndicatorParam(${idx}, 'std_dev', this.value)">
      `;
    } else if (ind.type === 'macd') {
      params = `
        <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(ind.fast || 12)}" title="Fast" onchange="updateChartIndicatorParam(${idx}, 'fast', this.value)">
        <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(ind.slow || 26)}" title="Slow" onchange="updateChartIndicatorParam(${idx}, 'slow', this.value)">
        <input type="number" min="1" max="500" class="form-control font-mono pa-inline-control pa-inline-num" value="${escapeHtml(ind.signal || 9)}" title="Signal" onchange="updateChartIndicatorParam(${idx}, 'signal', this.value)">
      `;
    }
    return `
      <div class="pa-chart-ind-row">
        <select class="form-control pa-inline-control" onchange="changeChartIndicatorType(${idx}, this.value)">${opts}</select>
        ${params}
        <button type="button" class="btn btn-xs btn-danger-outline" style="margin-left:auto;" onclick="removeChartIndicatorRow(${idx})" title="Remove indicator">✕</button>
      </div>
    `;
  }).join('');
}

function addChartIndicatorRow() {
  if (paChartIndicators.length >= PA_MAX_CHART_INDICATORS) return;
  const nextType = paChartIndicators.some(i => i.type === 'rsi') ? 'ema' : 'rsi';
  paChartIndicators.push(paDefaultChartIndicator(nextType));
  renderChartIndicatorRows();
}

function removeChartIndicatorRow(idx) {
  paChartIndicators.splice(idx, 1);
  renderChartIndicatorRows();
}

function changeChartIndicatorType(idx, newType) {
  if (!paChartIndicators[idx]) return;
  paChartIndicators[idx] = paDefaultChartIndicator(newType);
  renderChartIndicatorRows();
}

function updateChartIndicatorParam(idx, field, rawValue) {
  if (!paChartIndicators[idx]) return;
  if (field === 'std_dev') {
    paChartIndicators[idx][field] = rawValue === '' ? undefined : parseFloat(rawValue);
  } else {
    paChartIndicators[idx][field] = rawValue === '' ? undefined : parseInt(rawValue, 10);
  }
}

async function openPriceAlertModal() {
  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to create price alerts.', 'info');
    return;
  }
  const modal = document.getElementById('price-alert-modal');
  if (modal) modal.style.display = 'flex';

  const symInput = document.getElementById('pa-symbol');
  const targetInput = document.getElementById('pa-target');
  if (symInput) symInput.value = state.selectedSymbol || 'BTCUSDT';

  const ticker = state.tickers[state.selectedSymbol];
  const liveClose = ticker ? parseFloat(ticker.c || ticker.close || 0) : 0;
  if (targetInput && !targetInput.value && liveClose > 0) {
    targetInput.value = String(liveClose);
  }

  setPriceAlertMode(paMode);
  await loadPriceAlerts();
}

function closePriceAlertModal() {
  const modal = document.getElementById('price-alert-modal');
  if (modal) modal.style.display = 'none';
}

async function loadPriceAlerts() {
  const listEl = document.getElementById('price-alerts-list');
  if (!listEl || !state.token) return;

  try {
    const res = await apiCall('/api/v1/price-alerts');
    const alerts = Array.isArray(res?.alerts) ? res.alerts : [];
    if (alerts.length === 0) {
      listEl.innerHTML = `<div class="empty-state">No price alerts yet.</div>`;
      return;
    }

    listEl.innerHTML = alerts.map(a => {
      const isCompound = Array.isArray(a.conditions) && a.conditions.length > 0;
      let titleText = '';
      if (isCompound) {
        const joiner = a.match_mode === 'any' ? ' OR ' : ' AND ';
        const rule = a.conditions.map(c => `${paFormatOperand(c.left)} ${c.op} ${paFormatOperand(c.right)}`).join(joiner);
        const tf = a.timeframe ? ` (${paFormatTimeframe(a.timeframe)})` : '';
        titleText = `${escapeHtml(a.symbol)}${escapeHtml(tf)}: ${escapeHtml(rule)}`;
      } else {
        const condLabel = a.condition === 'above' ? 'Crosses Above' : (a.condition === 'below' ? 'Crosses Below' : 'Crosses');
        titleText = `${escapeHtml(a.symbol)} ${condLabel} $${escapeHtml(a.target_price)}`;
      }

      const badges = [
        a.is_active
          ? `<span class="badge badge-success">ACTIVE</span>`
          : `<span class="badge badge-warning">TRIGGERED</span>`,
      ];
      if (isCompound) {
        badges.push(`<span class="badge pa-badge-muted">${escapeHtml((a.eval_on || 'close').toUpperCase())}</span>`);
      }
      if (a.chart_config && a.chart_config.enabled) {
        const ctf = paFormatTimeframe(a.chart_config.timeframe || a.timeframe || '15m');
        badges.push(`<span class="badge pa-badge-info">PNG ${escapeHtml(ctf)}</span>`);
      }

      const extraParts = [];
      if (a.note) extraParts.push(escapeHtml(a.note));
      if (!a.is_active && a.triggered_values && typeof a.triggered_values === 'object') {
        const vals = Object.entries(a.triggered_values)
          .map(([k, v]) => `${k}=${Number(v).toPrecision(5).replace(/\.?0+$/, '')}`)
          .join(', ');
        if (vals) extraParts.push(escapeHtml(vals));
      }
      const extraText = extraParts.length > 0 ? `<span>${extraParts.join(' · ')}</span>` : '';

      return `
        <div class="pa-item ${a.is_active ? '' : 'triggered'}">
          <div class="pa-item-main">
            <div class="pa-item-title">${titleText}</div>
            <div class="pa-item-sub">${badges.join('')}${extraText}</div>
          </div>
          <button type="button" class="btn btn-xs btn-danger-outline" onclick="deletePriceAlert(${a.id})">Delete</button>
        </div>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `<div class="empty-state text-red">Failed to load price alerts: ${escapeHtml(err.message)}</div>`;
  }
}

function buildChartConfigPayload() {
  const cb = document.getElementById('pa-include-chart');
  if (!cb || !cb.checked) return undefined;

  const tfEl = document.getElementById('pa-chart-tf');
  const themeEl = document.getElementById('pa-chart-theme');
  const lastNEl = document.getElementById('pa-chart-lastn');
  const rawLastN = lastNEl ? parseInt(lastNEl.value, 10) : 180;
  const lastN = Number.isFinite(rawLastN) ? Math.min(500, Math.max(30, rawLastN)) : 180;

  return {
    enabled: true,
    timeframe: tfEl && tfEl.value ? tfEl.value : undefined,
    theme: themeEl ? themeEl.value : 'vela-dark',
    last_n: lastN,
    indicators: paChartIndicators.map(ind => ({ ...ind })),
  };
}

async function handleCreatePriceAlert(event) {
  event.preventDefault();
  const symInput = document.getElementById('pa-symbol');
  const noteInput = document.getElementById('pa-note');
  const submitBtn = document.getElementById('pa-submit-btn');

  const symbol = symInput ? symInput.value.trim().toUpperCase() : '';
  const note = noteInput ? noteInput.value.trim() : '';
  if (!symbol) {
    showToast('Enter a valid symbol.', 'warning');
    return;
  }

  let payload;
  const chartConfig = buildChartConfigPayload();

  if (paMode === 'simple') {
    const condInput = document.getElementById('pa-condition');
    const targetInput = document.getElementById('pa-target');
    const condition = condInput ? condInput.value : 'cross';
    const targetPrice = targetInput ? parseFloat(targetInput.value) : 0;
    if (!(targetPrice > 0)) {
      showToast('Enter a valid positive target price.', 'warning');
      return;
    }
    payload = {
      symbol,
      condition,
      target_price: targetPrice,
      note,
    };
  } else {
    const tfInput = document.getElementById('pa-timeframe');
    const matchInput = document.getElementById('pa-match-mode');
    const evalInput = document.getElementById('pa-eval-on');

    if (paConditions.length === 0) {
      showToast('Add at least one condition.', 'warning');
      return;
    }
    for (const c of paConditions) {
      if (c.right.type === 'number' && !Number.isFinite(c.right.value)) {
        showToast('Enter a numeric value for every number operand.', 'warning');
        return;
      }
      if (c.left.type === 'number' && !Number.isFinite(c.left.value)) {
        showToast('Enter a numeric value for every number operand.', 'warning');
        return;
      }
    }

    payload = {
      symbol,
      timeframe: tfInput ? tfInput.value : '15m',
      match_mode: matchInput ? matchInput.value : 'all',
      eval_on: evalInput ? evalInput.value : 'close',
      conditions: paConditions.map(c => ({
        left: { ...c.left },
        op: c.op,
        right: { ...c.right },
      })),
      note,
    };
  }

  if (chartConfig) {
    payload.chart_config = chartConfig;
  }

  if (submitBtn) submitBtn.disabled = true;
  try {
    await apiCall('/api/v1/price-alerts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (noteInput) noteInput.value = '';
    showToast(`Alert created for ${symbol}`, 'success');
    await loadPriceAlerts();
  } catch (err) {
    showToast(err.message || 'Failed to create alert', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function deletePriceAlert(id) {
  try {
    await apiCall(`/api/v1/price-alerts/${id}`, { method: 'DELETE' });
    showToast('Price alert deleted.', 'info');
    await loadPriceAlerts();
  } catch (err) {
    showToast(err.message || 'Failed to delete alert', 'error');
  }
}

// =============================================================================
// 11. AI COPILOT MODAL
// =============================================================================
function openAICopilotModal() {
  if (!state.token) {
    openAuthModal('login');
    showToast('Please sign in to use AI Copilot.', 'info');
    return;
  }
  if (state.activeTab !== 'chart') {
    switchTab('chart');
  }
  if (state.chartSidePane !== 'ai') {
    toggleChartSidePane('ai');
  } else {
    const input = document.getElementById('ai-chat-input');
    if (input) input.focus();
  }
}

function closeAICopilotModal() {
  if (state.chartSidePane === 'ai') {
    toggleChartSidePane(null);
  }
}

function appendAIMessage(role, text, metaText = '') {
  const list = document.getElementById('ai-chat-messages');
  if (!list) return;
  const div = document.createElement('div');
  div.className = `ai-msg ${role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}`;
  div.textContent = text;
  if (metaText) {
    const meta = document.createElement('div');
    meta.className = 'ai-msg-meta';
    meta.textContent = metaText;
    div.appendChild(meta);
  }
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
  return div;
}

function finishAIChatRequest(res, errorMsg) {
  if (state.pendingAIChatEl) {
    state.pendingAIChatEl.remove();
    state.pendingAIChatEl = null;
  }
  const sendBtn = document.getElementById('ai-chat-send-btn');
  if (sendBtn) sendBtn.disabled = false;

  if (errorMsg) {
    appendAIMessage('assistant', `Error: ${errorMsg}`);
    return;
  }
  const cmds = Array.isArray(res?.commands_dispatched) ? res.commands_dispatched : [];
  const meta = cmds.length > 0
    ? `Executed ${cmds.length} chart action${cmds.length === 1 ? '' : 's'}: ${cmds.map(c => c.action).join(', ')}`
    : (res?.model ? `Model: ${res.model}` : '');
  appendAIMessage('assistant', res?.analysis || 'Done.', meta);
}

async function handleAIChatSubmit(event) {
  event.preventDefault();
  const input = document.getElementById('ai-chat-input');
  const sendBtn = document.getElementById('ai-chat-send-btn');
  if (!input) return;

  const message = input.value.trim();
  if (!message) return;

  input.value = '';
  appendAIMessage('user', message);
  state.pendingAIChatEl = appendAIMessage('assistant', 'Analyzing chart & live indicators...');
  if (sendBtn) sendBtn.disabled = true;

  // Primary path: send over WebSocket so long AI calls never hit HTTP WriteTimeout
  const sent = sendWSRaw({
    action: 'ai_chat',
    message,
    symbol: state.selectedSymbol,
    timeframe: state.selectedTimeframe,
  });
  if (sent) return;

  // Fallback: REST POST when WebSocket isn't open
  try {
    const res = await apiCall('/api/v1/ai/chat', {
      method: 'POST',
      body: JSON.stringify({
        message,
        symbol: state.selectedSymbol,
        timeframe: state.selectedTimeframe,
      }),
    });
    finishAIChatRequest(res, null);
  } catch (err) {
    finishAIChatRequest(null, err.message);
  }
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

  // 2. Load Supported Symbols & User Watchlist
  await loadSupportedSymbols();
  await loadWatchlist();

  // 3. Load Initial Live Tickers on Market Watch
  await fetchLiveTickers();

  // 4. Polling fallback for live tickers every 10 seconds (great when WS is not connected)
  state.tickerPollTimer = setInterval(() => {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      fetchLiveTickers();
    }
  }, 10000);
});

// ==============================================================================
// FULL-SCREEN CHART TOGGLE & DRAGGABLE SIDE PANE RESIZER
// ==============================================================================
const SIDE_PANE_WIDTH_KEY = 'safar_side_pane_width';
const SIDE_PANE_MIN_WIDTH = 240;
const SIDE_PANE_MAX_WIDTH = 720;

function isMobileChartLayout() {
  return window.innerWidth <= 960;
}

function applyChartResponsiveLayout(chartInstance) {
  const chart = chartInstance || state.chart;
  if (!chart) return;

  const isMobile = isMobileChartLayout();
  const baseAxisW = isMobile ? 48 : 54; // Slimmer right price bar (Vela default is 64px)
  const axisFontSize = isMobile ? 9 : 10; // Crisp compact tick labels (Vela default is 11px)

  try {
    const orch = chart.orchestrator;
    if (orch && typeof orch.setLayoutMode === 'function') {
      // Mobile mode hides Vela's 44px left drawing toolbar & folds indicator legend
      orch.setLayoutMode(isMobile ? 'mobile' : 'desktop');
    }

    const renderer = orch && orch.renderer;
    if (renderer) {
      let fontChanged = false;
      if (renderer.scene && renderer.scene.style && renderer.scene.style.fontSize !== axisFontSize) {
        renderer.scene.style.fontSize = axisFontSize;
        fontChanged = true;
      }

      if (!renderer._safarBaseAxisPatched && typeof renderer.refreshAxisWidth === 'function') {
        renderer._safarBaseAxisPatched = true;
        renderer._safarBaseAxisW = baseAxisW;
        renderer.refreshAxisWidth = function () {
          const ownCols = typeof this.maxOwnScaleColumns === 'function' ? this.maxOwnScaleColumns() : 0;
          const targetW = this._safarBaseAxisW + 56 * ownCols;
          if (targetW === this.rightAxisW) return false;
          this.rightAxisW = targetW;
          if (typeof this.publishGutters === 'function') this.publishGutters();
          if (this.coords && this.coords.width > 0 && typeof this.syncSize === 'function') this.syncSize();
          return true;
        };
      } else {
        renderer._safarBaseAxisW = baseAxisW;
      }

      const widthChanged = typeof renderer.refreshAxisWidth === 'function' ? renderer.refreshAxisWidth() : false;

      // Keep hover A/L/% buttons aligned inside the narrower price axis column
      if (renderer.axisScaleButtons && !renderer.axisScaleButtons._safarPatched && typeof renderer.axisScaleButtons.reposition === 'function') {
        const origReposition = renderer.axisScaleButtons.reposition;
        renderer.axisScaleButtons._safarPatched = true;
        renderer.axisScaleButtons.reposition = function () {
          origReposition.call(this);
          if (this.cluster) {
            const curW = renderer._safarBaseAxisW || baseAxisW;
            this.cluster.style.right = `${Math.max(0, (renderer.rightAxisW || curW) - curW)}px`;
            this.cluster.style.width = `${Math.max(36, curW - 1)}px`;
          }
        };
      }

      if (widthChanged || fontChanged) {
        if (typeof renderer.publishPricePaneBounds === 'function') {
          renderer.publishPricePaneBounds();
        }
        if (renderer.scheduler && typeof renderer.scheduler.invalidate === 'function') {
          renderer.scheduler.invalidate(4);
        }
        if (typeof renderer.syncSize === 'function' && renderer.coords && renderer.coords.width > 0) {
          renderer.syncSize();
        }
      }
    }
  } catch (err) {
    console.warn('Could not apply compact chart layout:', err);
  }
}

function resizeVelaChartSoon() {
  requestAnimationFrame(() => {
    if (state.chart && typeof state.chart.resize === 'function') {
      state.chart.resize();
    }
  });
}

function toggleChartFullscreen(forceState) {
  const view = document.getElementById('view-chart');
  const btn = document.getElementById('chart-fullscreen-btn');
  if (!view) return;

  const willEnter = typeof forceState === 'boolean'
    ? forceState
    : !view.classList.contains('chart-fullscreen');

  // If entering fullscreen from another tab, switch to chart first
  if (willEnter && state.activeTab !== 'chart' && typeof switchTab === 'function') {
    switchTab('chart');
  }

  view.classList.toggle('chart-fullscreen', willEnter);
  document.body.classList.toggle('chart-is-fullscreen', willEnter);
  if (btn) {
    btn.classList.toggle('active', willEnter);
    btn.textContent = willEnter ? '✕ Exit Full' : '⛶ Full Screen';
    btn.title = willEnter ? 'Exit Full Screen (Esc)' : 'Full Screen Chart (Esc to exit)';
  }

  // Trigger native resize cleanly across the transition
  resizeVelaChartSoon();
  setTimeout(resizeVelaChartSoon, 120);
}

function getSavedSidePaneWidth() {
  try {
    const raw = Number(localStorage.getItem(SIDE_PANE_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= SIDE_PANE_MIN_WIDTH) {
      return Math.min(raw, Math.min(SIDE_PANE_MAX_WIDTH, window.innerWidth - 320));
    }
  } catch (_) {}
  return null;
}

function applySavedSidePaneWidth() {
  const paneEl = document.getElementById('chart-side-pane');
  if (!paneEl || !paneEl.classList.contains('open')) return;
  if (isMobileChartLayout()) {
    paneEl.style.width = '';
    return;
  }
  const saved = getSavedSidePaneWidth();
  if (saved) {
    paneEl.style.width = `${saved}px`;
  } else {
    paneEl.style.width = '';
  }
}

let mobileSheetCloseTimer = null;

function resetMobileSheetStyles(paneEl) {
  if (mobileSheetCloseTimer) {
    clearTimeout(mobileSheetCloseTimer);
    mobileSheetCloseTimer = null;
  }
  const el = paneEl || document.getElementById('chart-side-pane');
  const backdropEl = document.getElementById('side-pane-backdrop');
  if (el) {
    el.style.height = '';
    el.style.transform = '';
    el.classList.remove('is-dragging', 'sheet-fullscreen');
  }
  if (backdropEl) {
    backdropEl.style.opacity = '';
  }
}

function getMobileViewportHeight() {
  return (window.visualViewport && window.visualViewport.height) || window.innerHeight;
}

function initMobileSheetDrag() {
  const paneEl = document.getElementById('chart-side-pane');
  if (!paneEl || paneEl._safarSheetDragBound) return;
  paneEl._safarSheetDragBound = true;

  const backdropEl = document.getElementById('side-pane-backdrop');
  const handleEl = paneEl.querySelector('.side-pane-sheet-handle');
  let drag = null;

  const startDrag = (e) => {
    if (!isMobileChartLayout() || !paneEl.classList.contains('open')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Do not hijack taps on buttons/inputs/links inside the header bar
    const target = e.target;
    if (target && target.closest('button, input, select, textarea, a, label')) return;

    if (mobileSheetCloseTimer) {
      clearTimeout(mobileSheetCloseTimer);
      mobileSheetCloseTimer = null;
    }

    const startHeight = paneEl.getBoundingClientRect().height;
    drag = {
      pointerId: e.pointerId,
      targetEl: e.currentTarget,
      startY: e.clientY,
      startHeight,
      lastY: e.clientY,
      lastT: performance.now(),
      vy: 0, // px/ms (positive = dragging down, negative = dragging up)
      currentHeight: startHeight,
    };

    paneEl.classList.add('is-dragging');
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch (_) {}
    e.preventDefault();
  };

  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const now = performance.now();
    const dt = Math.max(1, now - drag.lastT);
    const instVy = (e.clientY - drag.lastY) / dt;
    drag.vy = drag.vy * 0.4 + instVy * 0.6;
    drag.lastY = e.clientY;
    drag.lastT = now;

    const vh = getMobileViewportHeight();
    const deltaY = drag.startY - e.clientY; // up = positive
    const rawHeight = drag.startHeight + deltaY;
    const minVisibleH = 140;

    drag.currentHeight = rawHeight;

    if (rawHeight >= minVisibleH) {
      const clampedH = Math.min(vh, rawHeight);
      paneEl.style.height = `${Math.round(clampedH)}px`;
      paneEl.style.transform = '';
      paneEl.classList.toggle('sheet-fullscreen', clampedH >= vh - 32);
      if (backdropEl) {
        const progress = Math.min(1, Math.max(0.25, clampedH / (vh * 0.75)));
        backdropEl.style.opacity = String(progress);
      }
    } else {
      const offsetY = Math.max(0, minVisibleH - rawHeight);
      paneEl.style.height = `${minVisibleH}px`;
      paneEl.style.transform = `translateY(${Math.round(offsetY)}px)`;
      paneEl.classList.remove('sheet-fullscreen');
      if (backdropEl) {
        const progress = Math.max(0, 0.25 * (1 - offsetY / 180));
        backdropEl.style.opacity = String(progress);
      }
    }

    e.preventDefault();
  };

  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const { vy, currentHeight, targetEl, pointerId } = drag;
    drag = null;

    try { targetEl.releasePointerCapture?.(pointerId); } catch (_) {}
    paneEl.classList.remove('is-dragging');
    if (backdropEl) backdropEl.style.opacity = '';

    const vh = getMobileViewportHeight();
    const shouldClose = vy > 0.55 || currentHeight < vh * 0.34;
    const shouldFullscreen = !shouldClose && (vy < -0.55 || currentHeight >= vh * 0.82);

    if (shouldClose) {
      paneEl.style.transform = 'translateY(100%)';
      paneEl.classList.remove('sheet-fullscreen');
      if (backdropEl) backdropEl.style.opacity = '0';
      mobileSheetCloseTimer = setTimeout(() => {
        mobileSheetCloseTimer = null;
        toggleChartSidePane(null);
      }, 190);
    } else if (shouldFullscreen) {
      paneEl.style.height = `${Math.round(vh)}px`;
      paneEl.style.transform = '';
      paneEl.classList.add('sheet-fullscreen');
    } else {
      const clampedH = Math.max(Math.round(vh * 0.34), Math.min(Math.round(vh), Math.round(currentHeight)));
      paneEl.style.height = `${clampedH}px`;
      paneEl.style.transform = '';
      paneEl.classList.toggle('sheet-fullscreen', clampedH >= vh - 32);
    }
  };

  // Attach to the notch handle and all side-pane headers inside the sheet
  const dragTargets = [];
  if (handleEl) dragTargets.push(handleEl);
  paneEl.querySelectorAll('.side-pane-header').forEach(h => dragTargets.push(h));

  dragTargets.forEach(el => {
    el.addEventListener('pointerdown', startDrag);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  });

  // Double-tap / double-click the notch to toggle between default (75dvh) and full screen
  if (handleEl) {
    handleEl.addEventListener('dblclick', () => {
      if (!isMobileChartLayout() || !paneEl.classList.contains('open')) return;
      const vh = getMobileViewportHeight();
      if (paneEl.classList.contains('sheet-fullscreen')) {
        resetMobileSheetStyles(paneEl);
      } else {
        paneEl.style.height = `${Math.round(vh)}px`;
        paneEl.style.transform = '';
        paneEl.classList.add('sheet-fullscreen');
      }
    });
  }
}

function syncResponsiveChartPaneState() {
  const paneEl = document.getElementById('chart-side-pane');
  const resizerEl = document.getElementById('side-pane-resizer');
  const backdropEl = document.getElementById('side-pane-backdrop');
  const isMobile = isMobileChartLayout();
  const isOpen = Boolean(paneEl && paneEl.classList.contains('open'));

  if (paneEl) {
    if (isMobile) {
      paneEl.style.width = '';
    } else {
      resetMobileSheetStyles(paneEl);
      if (isOpen) {
        applySavedSidePaneWidth();
      }
    }
  }
  if (resizerEl) {
    resizerEl.classList.toggle('visible', isOpen && !isMobile);
  }
  if (backdropEl) {
    backdropEl.classList.toggle('open', isOpen && isMobile);
  }
  document.body.classList.toggle('mobile-sheet-open', isOpen && isMobile);
}

function initChartPaneResizerAndShortcuts() {
  // On mobile viewports, start with the chart side pane collapsed so the chart gets full space
  if (isMobileChartLayout() && state.chartSidePane !== null) {
    toggleChartSidePane(null);
  }

  initMobileSheetDrag();

  const resizer = document.getElementById('side-pane-resizer');
  const paneEl = document.getElementById('chart-side-pane');
  if (resizer && paneEl) {
    // Sync initial visibility when side pane starts open
    syncResponsiveChartPaneState();

    let dragging = false;
    let startX = 0;
    let startWidth = 0;
    let rafId = null;

    resizer.addEventListener('pointerdown', (e) => {
      if (!paneEl.classList.contains('open')) return;
      dragging = true;
      startX = e.clientX;
      startWidth = paneEl.getBoundingClientRect().width;
      resizer.classList.add('dragging');
      document.body.classList.add('is-resizing-pane');
      resizer.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });

    const onMove = (e) => {
      if (!dragging) return;
      const dx = startX - e.clientX; // dragging left widens the right-side pane
      const maxW = Math.max(SIDE_PANE_MIN_WIDTH, Math.min(SIDE_PANE_MAX_WIDTH, window.innerWidth - 320));
      const nextW = Math.min(maxW, Math.max(SIDE_PANE_MIN_WIDTH, Math.round(startWidth + dx)));
      paneEl.style.width = `${nextW}px`;
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (state.chart && typeof state.chart.resize === 'function') {
            state.chart.resize();
          }
        });
      }
    };

    const onUp = (e) => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove('dragging');
      document.body.classList.remove('is-resizing-pane');
      resizer.releasePointerCapture?.(e.pointerId);
      const finalWidth = Math.round(paneEl.getBoundingClientRect().width);
      if (finalWidth >= SIDE_PANE_MIN_WIDTH) {
        try { localStorage.setItem(SIDE_PANE_WIDTH_KEY, String(finalWidth)); } catch (_) {}
      }
      resizeVelaChartSoon();
    };

    resizer.addEventListener('pointermove', onMove);
    resizer.addEventListener('pointerup', onUp);
    resizer.addEventListener('pointercancel', onUp);

    // Double-click resets width to CSS default
    resizer.addEventListener('dblclick', () => {
      try { localStorage.removeItem(SIDE_PANE_WIDTH_KEY); } catch (_) {}
      paneEl.style.width = '';
      resizeVelaChartSoon();
    });
  }

  // Exit full screen or close mobile side-pane sheet with Escape (when not focused inside an open modal)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const anyModalOpen = Array.from(document.querySelectorAll('.modal-backdrop'))
      .some(m => m.style.display && m.style.display !== 'none');
    if (anyModalOpen) return;

    if (isMobileChartLayout() && state.chartSidePane !== null) {
      toggleChartSidePane(null);
      return;
    }

    const view = document.getElementById('view-chart');
    if (view && view.classList.contains('chart-fullscreen')) {
      toggleChartFullscreen(false);
    }
  });

  // Also resize Vela chart and sync mobile/desktop pane state whenever the window or browser fullscreen changes
  window.addEventListener('resize', () => {
    syncResponsiveChartPaneState();
    applyChartResponsiveLayout(state.chart);
    resizeVelaChartSoon();
  });
  document.addEventListener('fullscreenchange', resizeVelaChartSoon);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initChartPaneResizerAndShortcuts);
} else {
  initChartPaneResizerAndShortcuts();
}
