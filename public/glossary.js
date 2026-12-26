// ==============================================================================
// SAFAR TRADE — INTERACTIVE INDICATOR & PATTERN GLOSSARY
// ==============================================================================

const GLOSSARY_ITEMS = [
  // --- Technical Indicators (Server-Computed Live Values + Chart Plot) ---
  {
    id: 'sma',
    kind: 'indicator',
    title: 'Simple Moving Average (SMA)',
    shortTitle: 'SMA',
    category: 'Trend',
    apiKey: 'sma20',
    velaMatch: ['sma', 'moving average', 'ma'],
    summary: 'Average closing price over the last N candles, weighting every bar equally.',
    howToRead: [
      'Price above SMA suggests an uptrend; price below suggests a downtrend.',
      'Common crossover: SMA 50 crossing above SMA 200 ("Golden Cross") is bullish; crossing below ("Death Cross") is bearish.',
      'Works as dynamic support/resistance in trending markets.'
    ],
    settings: 'SMA 20 (short-term), SMA 50 (swing), SMA 200 (macro trend)',
    mistake: 'Relying on crossovers in choppy sideways markets—they lag and produce whipsaws.',
  },
  {
    id: 'ema',
    kind: 'indicator',
    title: 'Exponential Moving Average (EMA)',
    shortTitle: 'EMA',
    category: 'Trend',
    apiKey: 'ema20',
    velaMatch: ['ema', 'exponential'],
    summary: 'A moving average that gives more weight to recent candles so it reacts faster than SMA.',
    howToRead: [
      'Favored by intraday & momentum traders for faster trend detection.',
      'Slope rising = bullish momentum; falling = bearish momentum.',
      'Pullbacks to the EMA 9/20 in a strong trend often act as continuation zones.'
    ],
    settings: 'EMA 9/21 (intraday), EMA 50/200 (higher timeframe bias)',
    mistake: 'Chasing entries far away from the EMA instead of waiting for pullbacks.',
  },
  {
    id: 'rsi',
    kind: 'indicator',
    title: 'Relative Strength Index (RSI)',
    shortTitle: 'RSI',
    category: 'Momentum',
    apiKey: 'rsi14',
    velaMatch: ['rsi', 'relative strength'],
    summary: 'Oscillator from 0 to 100 measuring the speed and magnitude of recent price moves.',
    howToRead: [
      'Above 70 = overbought (momentum stretched); below 30 = oversold.',
      'In strong trends, RSI can stay overbought/oversold for a long time—look for divergences instead.',
      'Bullish divergence: price makes a lower low while RSI makes a higher low.'
    ],
    settings: 'Period 14 (standard), 70/30 levels (or 80/20 in strong crypto trends)',
    mistake: 'Blindly shorting the moment RSI hits 70 during a parabolic breakout.',
  },
  {
    id: 'macd',
    kind: 'indicator',
    title: 'MACD (Moving Average Convergence Divergence)',
    shortTitle: 'MACD',
    category: 'Momentum',
    apiKey: 'macd',
    velaMatch: ['macd'],
    summary: 'Tracks the spread between EMA 12 and EMA 26, paired with a 9-period signal line and histogram.',
    howToRead: [
      'MACD crossing above signal line signals building bullish momentum (and vice versa).',
      'Histogram bars growing = momentum accelerating; shrinking = momentum fading.',
      'Zero-line cross confirms broader trend shift.'
    ],
    settings: '12, 26, 9 (classic)',
    mistake: 'Ignoring higher-timeframe trend direction when taking MACD signals.',
  },
  {
    id: 'bb',
    kind: 'indicator',
    title: 'Bollinger Bands (BB)',
    shortTitle: 'BB',
    category: 'Volatility',
    apiKey: 'bb',
    velaMatch: ['bollinger', 'bb'],
    summary: 'A 20-period SMA surrounded by upper and lower bands set at ±2 standard deviations.',
    howToRead: [
      'Bands narrow ("squeeze") during low volatility—often precedes an explosive breakout.',
      'Bands widen during high volatility.',
      'Price "walking the band" signals a strong trend, not necessarily an immediate reversal.'
    ],
    settings: 'Length 20, Multiplier 2.0',
    mistake: 'Treating a touch of the upper band as an automatic sell signal.',
  },
  {
    id: 'atr',
    kind: 'indicator',
    title: 'Average True Range (ATR)',
    shortTitle: 'ATR',
    category: 'Volatility',
    apiKey: 'atr14',
    velaMatch: ['atr', 'average true range'],
    summary: 'Measures average candle range (including gaps) in price units—direction-neutral volatility.',
    howToRead: [
      'High ATR = wide swings (use smaller position size & wider stop-loss).',
      'Low ATR = quiet consolidation (tighter ranges).',
      'Popular stop rule: place SL 1.5x to 2x ATR away from entry to avoid normal noise.'
    ],
    settings: 'Period 14',
    mistake: 'Using ATR to guess direction—it only tells you HOW MUCH price moves, not which way.',
  },
  {
    id: 'vwap',
    kind: 'indicator',
    title: 'Volume Weighted Average Price (VWAP)',
    shortTitle: 'VWAP',
    category: 'Volume',
    apiKey: 'vwap',
    velaMatch: ['vwap'],
    summary: 'The average price traded weighted by volume—the institutional fair-value benchmark.',
    howToRead: [
      'Price above VWAP = buyers in control for the session; below = sellers in control.',
      'Frequently acts as intraday magnet, support, or resistance.',
      'Reclaiming VWAP with rising volume is a classic momentum shift signal.'
    ],
    settings: 'Session-anchored (resets daily)',
    mistake: 'Using intraday VWAP as a swing-trading signal across multiple weeks.',
  },
  {
    id: 'obv',
    kind: 'indicator',
    title: 'On-Balance Volume (OBV)',
    shortTitle: 'OBV',
    category: 'Volume',
    apiKey: 'obv',
    velaMatch: ['obv', 'on balance volume'],
    summary: 'Cumulative volume flow: adds volume on up-closes and subtracts volume on down-closes.',
    howToRead: [
      'Focus on slope and trend rather than the raw number.',
      'Rising OBV alongside flat price can hint at stealth accumulation.',
      'Price making new highs while OBV fails to confirm warns of weakening demand.'
    ],
    settings: 'No parameters (cumulative)',
    mistake: 'Comparing the absolute OBV value across two different coins or timeframes.',
  },
  {
    id: 'supertrend',
    kind: 'indicator',
    title: 'SuperTrend',
    shortTitle: 'SuperTrend',
    category: 'Trend',
    apiKey: null,
    velaMatch: ['supertrend', 'super trend'],
    summary: 'ATR-based trailing trend overlay that flips between green (support) and red (resistance).',
    howToRead: [
      'Line flips below price → bullish trend bias.',
      'Line flips above price → bearish trend bias.',
      'Also acts as a visual trailing stop reference.'
    ],
    settings: 'ATR Period 10, Multiplier 3',
    mistake: 'Using SuperTrend alone in range-bound markets where flips happen repeatedly.',
  },
  {
    id: 'stochastic',
    kind: 'indicator',
    title: 'Stochastic Oscillator',
    shortTitle: 'Stoch',
    category: 'Momentum',
    apiKey: null,
    velaMatch: ['stoch', 'stochastic'],
    summary: 'Compares the latest close to the high-low range over a lookback period (0–100).',
    howToRead: [
      'Above 80 = near top of recent range; below 20 = near bottom.',
      '%K crossing above %D below 20 signals potential upward turn.',
      'Works best in clearly defined trading ranges.'
    ],
    settings: '14, 3, 3',
    mistake: 'Ignoring macro trend—oscillators pin near extremes during strong breakouts.',
  },

  // --- Candlestick & Chart Patterns ---
  {
    id: 'hammer',
    kind: 'pattern',
    title: 'Hammer',
    shortTitle: 'Hammer',
    category: 'Bullish Reversal',
    svg: `<svg viewBox="0 0 80 60" width="80" height="60" aria-hidden="true">
      <line x1="40" y1="10" x2="40" y2="52" stroke="#10b981" stroke-width="2"/>
      <rect x="31" y="12" width="18" height="14" rx="2" fill="#10b981"/>
    </svg>`,
    summary: 'Small body near the top of the candle with a long lower wick (at least 2× body length).',
    howToRead: [
      'Appears after a downtrend: sellers pushed price sharply lower, but buyers rejected the lows.',
      'Stronger when formed at key support and followed by a bullish confirmation candle.',
      'Invalidation level is typically just below the hammer wick.'
    ],
    settings: 'Best on 15m, 1h, 4h, or Daily charts at support',
    mistake: 'Trading a hammer in the middle of nowhere without a prior downtrend or level.',
  },
  {
    id: 'shooting-star',
    kind: 'pattern',
    title: 'Shooting Star',
    shortTitle: 'Shooting Star',
    category: 'Bearish Reversal',
    svg: `<svg viewBox="0 0 80 60" width="80" height="60" aria-hidden="true">
      <line x1="40" y1="8" x2="40" y2="50" stroke="#f43f5e" stroke-width="2"/>
      <rect x="31" y="34" width="18" height="14" rx="2" fill="#f43f5e"/>
    </svg>`,
    summary: 'Small body near the bottom with a long upper wick showing strong rejection of higher prices.',
    howToRead: [
      'Appears after an uptrend or at resistance.',
      'Indicates buyers failed to hold breakout highs and sellers stepped in.',
      'Watch for the next candle closing below the star’s low for confirmation.'
    ],
    settings: 'Most reliable at resistance or stretched RSI',
    mistake: 'Shorting immediately before the candle actually closes.',
  },
  {
    id: 'engulfing',
    kind: 'pattern',
    title: 'Bullish / Bearish Engulfing',
    shortTitle: 'Engulfing',
    category: 'Reversal',
    svg: `<svg viewBox="0 0 80 60" width="80" height="60" aria-hidden="true">
      <line x1="27" y1="18" x2="27" y2="44" stroke="#f43f5e" stroke-width="2"/>
      <rect x="20" y="23" width="14" height="15" rx="1" fill="#f43f5e"/>
      <line x1="51" y1="10" x2="51" y2="52" stroke="#10b981" stroke-width="2"/>
      <rect x="42" y="15" width="18" height="31" rx="1" fill="#10b981"/>
    </svg>`,
    summary: 'A two-candle pattern where the second candle’s body completely engulfs the prior candle’s body.',
    howToRead: [
      'Bullish engulfing after a selloff shows aggressive buyer takeover.',
      'Bearish engulfing after a rally shows strong seller control.',
      'Higher volume on the engulfing bar adds significant conviction.'
    ],
    settings: 'Check volume & nearby market structure',
    mistake: 'Confusing tiny engulfing bars inside low-volume chop for real reversals.',
  },
  {
    id: 'doji',
    kind: 'pattern',
    title: 'Doji',
    shortTitle: 'Doji',
    category: 'Indecision',
    svg: `<svg viewBox="0 0 80 60" width="80" height="60" aria-hidden="true">
      <line x1="40" y1="8" x2="40" y2="52" stroke="#94a3b8" stroke-width="2"/>
      <line x1="28" y1="30" x2="52" y2="30" stroke="#f8fafc" stroke-width="3"/>
    </svg>`,
    summary: 'Open and close are nearly equal, creating a cross/plus shape representing equilibrium.',
    howToRead: [
      'Signals hesitation between buyers and sellers after a directional move.',
      'Not a reversal signal alone—wait for the following candle to break the doji high or low.',
      'Clusters of dojis often mark pre-breakout compression.'
    ],
    settings: 'Pair with key levels or news events',
    mistake: 'Assuming every doji means price must immediately reverse.',
  },
  {
    id: 'double-top-bottom',
    kind: 'pattern',
    title: 'Double Top & Double Bottom',
    shortTitle: 'M / W',
    category: 'Chart Pattern',
    svg: `<svg viewBox="0 0 90 60" width="90" height="60" aria-hidden="true">
      <polyline points="8,48 25,14 45,36 65,14 82,48" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="8" y1="36" x2="82" y2="36" stroke="#64748b" stroke-width="1.2" stroke-dasharray="3,3"/>
    </svg>`,
    summary: 'Price tests the same horizontal zone twice and fails to break through, forming an M (top) or W (bottom).',
    howToRead: [
      'Confirmed only when price breaks the "neckline" between the two peaks/troughs.',
      'Measured move target ≈ height from peaks/troughs to neckline.',
      'Retests of the broken neckline often offer cleaner risk/reward than chasing the break.'
    ],
    settings: 'Works cleanly across 15m–1D',
    mistake: 'Front-running the pattern before the neckline actually breaks.',
  },
  {
    id: 'bull-flag',
    kind: 'pattern',
    title: 'Bull / Bear Flag',
    shortTitle: 'Flag',
    category: 'Continuation',
    svg: `<svg viewBox="0 0 90 60" width="90" height="60" aria-hidden="true">
      <polyline points="10,50 34,12" fill="none" stroke="#10b981" stroke-width="2.5"/>
      <line x1="34" y1="12" x2="64" y2="20" stroke="#94a3b8" stroke-width="1.5"/>
      <line x1="34" y1="26" x2="64" y2="34" stroke="#94a3b8" stroke-width="1.5"/>
      <polyline points="60,24 82,6" fill="none" stroke="#10b981" stroke-width="2" stroke-dasharray="3,2"/>
    </svg>`,
    summary: 'A sharp impulse move ("flagpole") followed by a tight, slightly counter-trend consolidation channel ("flag").',
    howToRead: [
      'Consolidation ideally shows shrinking volume as profit-takers exit.',
      'Breakout in the direction of the pole with expanding volume signals continuation.',
      'Target often approximates the length of the initial flagpole.'
    ],
    settings: 'Look for clean tight parallel boundaries',
    mistake: 'Confusing a deep retracement (>50% of the pole) with a healthy flag.',
  },
];

let glossaryFilter = 'all';
let glossarySelectedId = 'rsi';
let glossaryLiveData = null;
let glossaryMode = 'browse'; // 'browse' | 'focus'

function findGlossaryMatchForIndicator(item) {
  const hay = `${item.title || ''} ${item.shortTitle || ''} ${item.type || ''}`.toLowerCase();
  return GLOSSARY_ITEMS.find(g =>
    g.kind === 'indicator' && Array.isArray(g.velaMatch) && g.velaMatch.some(k => hay.includes(k))
  ) || null;
}

function formatGlossaryLiveValue(entry, indicators) {
  if (!entry || !entry.apiKey || !indicators) return null;
  const val = indicators[entry.apiKey];
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') {
    const label = entry.apiKey === 'obv'
      ? val.toLocaleString(undefined, { maximumFractionDigits: 0 })
      : val.toFixed(entry.apiKey === 'rsi14' ? 2 : 4);
    let hint = '';
    if (entry.apiKey === 'rsi14') {
      hint = val >= 70 ? 'Overbought' : (val <= 30 ? 'Oversold' : 'Neutral');
    }
    return { text: label, hint };
  }
  if (entry.apiKey === 'macd' && val.macd !== null && val.macd !== undefined) {
    const hint = (val.histogram || 0) >= 0 ? 'Bullish Momentum' : 'Bearish Momentum';
    return { text: `MACD ${Number(val.macd).toFixed(4)} | Sig ${Number(val.signal || 0).toFixed(4)}`, hint };
  }
  if (entry.apiKey === 'bb' && val.upper !== null && val.lower !== null) {
    return {
      text: `U ${Number(val.upper).toFixed(2)} / M ${Number(val.middle || 0).toFixed(2)} / L ${Number(val.lower).toFixed(2)}`,
      hint: '20, 2σ Band',
    };
  }
  return null;
}

function getFilteredGlossaryItems() {
  const searchEl = document.getElementById('glossary-search-input');
  const query = searchEl ? searchEl.value.trim().toLowerCase() : '';
  return GLOSSARY_ITEMS.filter(g => {
    if (glossaryFilter !== 'all' && g.kind !== glossaryFilter) return false;
    if (!query) return true;
    return `${g.title} ${g.shortTitle} ${g.category} ${g.summary}`.toLowerCase().includes(query);
  });
}

function syncGlossaryViewMode() {
  const browseEl = document.getElementById('glossary-browse-view');
  const focusEl = document.getElementById('glossary-focus-view');
  if (browseEl) browseEl.classList.toggle('active', glossaryMode === 'browse');
  if (focusEl) focusEl.classList.toggle('active', glossaryMode === 'focus');
}

function showGlossaryBrowse() {
  glossaryMode = 'browse';
  syncGlossaryViewMode();
  renderGlossaryModal();
}

function stepGlossaryStudy(delta) {
  const items = getFilteredGlossaryItems();
  if (!items.length) return;
  let idx = items.findIndex(i => i.id === glossarySelectedId);
  if (idx === -1) idx = 0;
  idx = (idx + delta + items.length) % items.length;
  glossarySelectedId = items[idx].id;
  renderGlossaryDetail();
}

async function openGlossaryModal(selectedId) {
  if (selectedId) {
    glossarySelectedId = selectedId;
    glossaryMode = 'focus';
  } else {
    glossaryMode = 'browse';
  }
  if (state.activeTab !== 'chart' && typeof switchTab === 'function') {
    switchTab('chart');
  }
  if (typeof closeIndicatorsModal === 'function') {
    closeIndicatorsModal();
  }
  if (state.chartSidePane !== 'glossary' && typeof toggleChartSidePane === 'function') {
    toggleChartSidePane('glossary');
  } else {
    syncGlossaryViewMode();
    renderGlossaryModal();
    await fetchGlossaryLiveValues();
  }
}

function closeGlossaryModal() {
  if (state.chartSidePane === 'glossary' && typeof toggleChartSidePane === 'function') {
    toggleChartSidePane(null);
  }
}

function setGlossaryFilter(filter) {
  glossaryFilter = filter;
  document.querySelectorAll('.glossary-filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });
  renderGlossaryModal();
}

function selectGlossaryEntry(id) {
  glossarySelectedId = id;
  glossaryMode = 'focus';
  syncGlossaryViewMode();
  renderGlossaryDetail();
  const scrollEl = document.getElementById('glossary-detail');
  if (scrollEl) scrollEl.scrollTop = 0;
}

async function fetchGlossaryLiveValues() {
  if (!state || !state.token || !state.selectedSymbol) return;
  try {
    const tf = state.selectedTimeframe || '15m';
    const res = await apiCall(`/api/v1/data/indicators?symbol=${encodeURIComponent(state.selectedSymbol)}&timeframe=${encodeURIComponent(tf)}&countback=200`);
    glossaryLiveData = res;
    renderGlossaryDetail();
  } catch (err) {
    // Non-fatal: free users still see the full educational glossary
    glossaryLiveData = null;
  }
}

function renderGlossaryModal() {
  syncGlossaryViewMode();
  const listEl = document.getElementById('glossary-list');
  const countEl = document.getElementById('glossary-count-label');
  if (!listEl) return;

  const items = getFilteredGlossaryItems();
  if (countEl) {
    countEl.textContent = `${items.length} ${items.length === 1 ? 'study' : 'studies'}`;
  }

  if (items.length === 0) {
    listEl.innerHTML = `<div class="empty-state">No studies match your search.</div>`;
    return;
  }
  if (!items.some(i => i.id === glossarySelectedId)) {
    glossarySelectedId = items[0].id;
  }

  listEl.innerHTML = items.map(item => `
    <button type="button" class="glossary-row" onclick="selectGlossaryEntry('${item.id}')">
      <div class="glossary-row-body">
        <div class="glossary-row-title-line">
          <span class="glossary-row-title">${escapeHtml(item.shortTitle)}</span>
          <span class="glossary-row-tag ${item.kind === 'pattern' ? 'pattern' : ''}">${escapeHtml(item.category)}</span>
        </div>
        <div class="glossary-row-desc">${escapeHtml(item.title)}</div>
      </div>
      <span class="glossary-row-arrow" aria-hidden="true">›</span>
    </button>
  `).join('');

  if (glossaryMode === 'focus') {
    renderGlossaryDetail();
  }
}

function renderGlossaryDetail() {
  const detailEl = document.getElementById('glossary-detail');
  const stepEl = document.getElementById('glossary-step-index');
  if (!detailEl) return;

  const items = getFilteredGlossaryItems();
  const idx = items.findIndex(g => g.id === glossarySelectedId);
  if (stepEl && items.length > 0 && idx !== -1) {
    stepEl.textContent = `${idx + 1} / ${items.length}`;
  }

  const item = GLOSSARY_ITEMS.find(g => g.id === glossarySelectedId);
  if (!item) {
    detailEl.innerHTML = `<div class="empty-state">Select a study to view its guide.</div>`;
    return;
  }

  const live = item.kind === 'indicator'
    ? formatGlossaryLiveValue(item, glossaryLiveData && glossaryLiveData.indicators)
    : null;

  const plotBtn = item.kind === 'indicator'
    ? `<button type="button" class="btn btn-primary btn-sm btn-block glossary-plot-btn" onclick="plotGlossaryIndicator('${item.id}')">Plot ${escapeHtml(item.shortTitle)} on Chart</button>`
    : '';

  detailEl.innerHTML = `
    <div class="gf-header">
      <div class="gf-badges">
        <span class="glossary-row-tag ${item.kind === 'pattern' ? 'pattern' : ''}">${item.kind === 'indicator' ? 'Indicator' : 'Pattern'}</span>
        <span class="gf-cat">${escapeHtml(item.category)}</span>
      </div>
      <h3 class="gf-title">${escapeHtml(item.title)}</h3>
      <p class="gf-summary">${escapeHtml(item.summary)}</p>
    </div>

    ${plotBtn}

    ${item.svg ? `<div class="gf-svg-card">${item.svg}</div>` : ''}

    ${live ? `
      <div class="gf-live-card">
        <div class="gf-live-top">
          <span class="gf-live-label">LIVE · ${escapeHtml(glossaryLiveData.symbol)} ${escapeHtml(glossaryLiveData.timeframe)}</span>
          ${live.hint ? `<span class="gf-live-pill">${escapeHtml(live.hint)}</span>` : ''}
        </div>
        <div class="gf-live-value font-mono">${escapeHtml(live.text)}</div>
      </div>
    ` : (item.apiKey ? `<div class="gf-live-muted">Live value appears automatically when subscribed on an open chart.</div>` : '')}

    <div class="gf-section">
      <div class="gf-section-label">How to Read It</div>
      <div class="gf-points">
        ${item.howToRead.map(line => `<div class="gf-point"><span class="gf-point-dot"></span><span>${escapeHtml(line)}</span></div>`).join('')}
      </div>
    </div>

    <div class="gf-callout">
      <div class="gf-section-label">Typical Settings / Context</div>
      <div class="gf-callout-text">${escapeHtml(item.settings)}</div>
    </div>

    <div class="gf-callout gf-callout-warn">
      <div class="gf-section-label">Common Mistake</div>
      <div class="gf-callout-text">${escapeHtml(item.mistake)}</div>
    </div>
  `;
}

async function plotGlossaryIndicator(id) {
  const item = GLOSSARY_ITEMS.find(g => g.id === id);
  if (!item || item.kind !== 'indicator') return;

  if (state.activeTab !== 'chart') {
    switchTab('chart');
  }
  initChartIfNeeded();
  if (!state.chart || typeof state.chart.availableNativeIndicators !== 'function') {
    showToast('Open the chart tab to plot indicators.', 'warning');
    return;
  }

  let catalog = state.indicatorCatalog;
  if (!Array.isArray(catalog) || catalog.length === 0) {
    try {
      catalog = await state.chart.availableNativeIndicators();
      state.indicatorCatalog = catalog;
    } catch (err) {
      showToast('Could not load chart indicators catalog.', 'error');
      return;
    }
  }

  const match = catalog.find(ind => {
    const hay = `${ind.title || ''} ${ind.shortTitle || ''} ${ind.type || ''}`.toLowerCase();
    return item.velaMatch.some(k => hay.includes(k));
  });

  if (match) {
    addChartIndicator(match.type);
    closeGlossaryModal();
  } else {
    showToast(`No matching built-in Vela study found for ${item.shortTitle}.`, 'warning');
  }
}
