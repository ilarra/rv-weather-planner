import {
  ORIGINS,
  DEFAULT_ORIGIN,
  DESTINATIONS,
  CLUSTER_META,
  estimateDrive,
  getDistanceCluster,
} from './destinations.js';
import {
  describeWeatherCode,
  scoreDestinationDays,
  resolveUpcomingWeekend,
  getCandidateStartIndices,
  findBestWindow,
} from './scoring.js';
import { buildCombinedItineraries, buildWeatherPulse } from './itinerary.js';
import { fetchLiveForecasts, readCachedForecast } from './weather.js';
import {
  REFRESH_OPTIONS,
  loadWatchlistPrefs,
  saveWatchlistPrefs,
  toggleFavoriteId,
  computeAndUpdateTrends,
  getWatchlistVerdict,
  buildWatchlistUrl,
  parseViewStateFromSearch,
} from './favorites.js';
import { renderWeatherMap } from './map.js';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fmtDateShort(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()}`;
}

function fmtDateRange(startIso, endIso) {
  if (!startIso) return '';
  const s = new Date(`${startIso}T12:00:00Z`);
  const e = new Date(`${endIso}T12:00:00Z`);
  if (s.getUTCMonth() === e.getUTCMonth()) {
    return `${DOW[s.getUTCDay()]} ${s.getUTCDate()}–${DOW[e.getUTCDay()]} ${e.getUTCDate()} ${MONTHS[s.getUTCMonth()]}`;
  }
  return `${DOW[s.getUTCDay()]} ${s.getUTCDate()} ${MONTHS[s.getUTCMonth()]} – ${DOW[e.getUTCDay()]} ${e.getUTCDate()} ${MONTHS[e.getUTCMonth()]}`;
}

function fmtHours(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m < 8 ? `${h}h` : `${h}h ${m}m`;
}

function scoreClass(score) {
  if (score >= 70) return 'score-good';
  if (score >= 55) return 'score-mixed';
  return 'score-poor';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function destCategoryTags(dest, hasSeasideBonus) {
  const tags = [];
  if (dest.isSeaside) {
    tags.push(`<span class="tag tag-sea">🌊 Seaside${hasSeasideBonus ? ' ★' : ''}</span>`);
  }
  if (dest.categories.includes('ski')) {
    tags.push(`<span class="tag tag-ski">🎿 Ski (${dest.elevation} m)</span>`);
  }
  if (dest.categories.includes('city')) {
    tags.push(`<span class="tag tag-city">🏙️ City</span>`);
  }
  if (dest.categories.includes('nature') && !dest.isSeaside && !dest.categories.includes('ski')) {
    tags.push(`<span class="tag tag-nature">🌲 Nature</span>`);
  }
  return tags.join('');
}

function dayMetricLabel(day, isSki) {
  if (isSki && day.snowfallSum >= 1) return `❄️${Math.round(day.snowfallSum)}cm`;
  const liquid = day.snowfallSum > 0 ? Math.max(0, day.precipSum - day.snowfallSum * 1.1) : day.precipSum;
  if (liquid >= 0.5) return `💧${liquid.toFixed(1)}mm`;
  return `💨${Math.round(day.windMax)}`;
}

// Application state
const state = {
  theme: 'light',
  originId: DEFAULT_ORIGIN.id,
  activePreset: 'quick', // 'quick' | 'mid' | 'week' | 'custom'
  maxDistanceKm: 150,
  tripDays: 3,
  windowMode: 'best', // 'best' | 'weekend' | 'midweek' | 'today' | 'custom'
  customStartIndex: 0,
  categoryFilter: 'all', // 'all' | 'favorites' | 'seaside' | 'city' | 'ski' | 'nature'
  seasideBonus: 8,
  showAllRows: false,
  selectedDestId: null,
  selectedItineraryId: null,
  inspectorMode: 'dest', // 'dest' | 'itinerary'
  forecastPayload: null,
  loadingLive: false,
  errorMsg: null,
  favoriteIds: [],
  refreshMinutes: 30,
  nextRefreshAt: null,
  trends: {},
  shareCopied: false,
};

let autoRefreshTimer = null;
let countdownTimer = null;

function isFavorite(destId) {
  return state.favoriteIds.includes(destId);
}

function renderStarButton(destId, name) {
  const fav = isFavorite(destId);
  return `<button class="star-btn ${fav ? 'is-fav' : ''}" data-toggle-fav="${esc(destId)}" data-stop-prop="1" title="${
    fav ? `Remove ${esc(name)} from favorites` : `Track ${esc(name)} in Favorites`
  }" aria-label="${fav ? 'Remove from favorites' : 'Add to favorites'}">${fav ? '★' : '☆'}</button>`;
}

function fmtNextRefresh() {
  if (!state.refreshMinutes) return 'Auto-refresh paused';
  if (!state.nextRefreshAt) return `Auto every ${state.refreshMinutes}m`;
  const diffMin = Math.max(1, Math.ceil((state.nextRefreshAt - Date.now()) / 60000));
  if (diffMin >= 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return m ? `Next check in ${h}h ${m}m` : `Next check in ${h}h`;
  }
  return `Next check in ${diffMin}m`;
}

function getOrigin() {
  return ORIGINS.find((o) => o.id === state.originId) || DEFAULT_ORIGIN;
}

function matchesCategory(dest) {
  if (state.categoryFilter === 'all') return true;
  if (state.categoryFilter === 'favorites') return isFavorite(dest.id);
  if (state.categoryFilter === 'seaside') return dest.isSeaside;
  return dest.categories.includes(state.categoryFilter);
}

function computeModel() {
  const origin = getOrigin();
  const forecasts = state.forecastPayload?.forecasts || {};
  const firstEntry = Object.values(forecasts)[0];
  const dates = firstEntry?.days?.map((d) => d.date) || [];
  const upcomingWeekend = resolveUpcomingWeekend(dates);
  const effectiveTripDays =
    state.windowMode === 'upcoming-weekend' ? upcomingWeekend.tripDays : state.tripDays;
  const candidateStarts = getCandidateStartIndices(
    dates,
    effectiveTripDays,
    state.windowMode,
    state.customStartIndex
  );

  const allEvaluated = DESTINATIONS.filter((d) => forecasts[d.id]?.days?.length).map((dest) => {
    const drive = estimateDrive(origin, dest);
    const scoredDays = scoreDestinationDays(dest, forecasts[dest.id].days, {
      seasideBonus: state.seasideBonus,
    });
    const bestWindow = findBestWindow(scoredDays, effectiveTripDays, candidateStarts);
    return {
      dest,
      drive,
      cluster: getDistanceCluster(drive.km),
      scoredDays,
      bestWindow,
      matchesFilter: matchesCategory(dest),
    };
  });

  const filtered = allEvaluated
    .filter((e) => (state.categoryFilter === 'favorites' || e.drive.km <= state.maxDistanceKm) && e.matchesFilter)
    .sort((a, b) => {
      if (b.bestWindow.rankScore !== a.bestWindow.rankScore) return b.bestWindow.rankScore - a.bestWindow.rankScore;
      if (b.bestWindow.goodDays !== a.bestWindow.goodDays) return b.bestWindow.goodDays - a.bestWindow.goodDays;
      return a.drive.km - b.drive.km;
    });

  filtered.forEach((item, idx) => {
    item.rankInView = idx + 1;
  });

  // Tracked favorites always evaluated across the full 10-day window (ignoring distance cap)
  const favSet = new Set(state.favoriteIds);
  const favoritesEvaluated = allEvaluated
    .filter((e) => favSet.has(e.dest.id))
    .sort((a, b) => b.bestWindow.rankScore - a.bestWindow.rankScore);

  const itineraries = buildCombinedItineraries({
    origin,
    evaluated: filtered,
    tripDays: effectiveTripDays,
    candidateStarts,
    maxDistanceKm: state.maxDistanceKm,
    limit: 6,
  });

  // Also compute cluster comparison leaders (all clusters evaluated at representative trip lengths)
  const clusterBoards = ['quick', 'mid', 'week'].map((cid) => {
    const meta = CLUSTER_META[cid];
    const clusterDays =
      state.windowMode === 'upcoming-weekend'
        ? upcomingWeekend.tripDays
        : cid === 'quick'
        ? Math.min(effectiveTripDays, 3)
        : cid === 'mid'
        ? Math.max(3, Math.min(effectiveTripDays, 5))
        : Math.max(5, effectiveTripDays);
    const cStarts = getCandidateStartIndices(dates, clusterDays, state.windowMode, state.customStartIndex);
    const items = allEvaluated
      .filter((e) => e.cluster === cid && e.matchesFilter)
      .map((e) => ({
        ...e,
        clusterWindow: findBestWindow(e.scoredDays, clusterDays, cStarts),
      }))
      .sort((a, b) => b.clusterWindow.rankScore - a.clusterWindow.rankScore);
    return { meta, clusterDays, items: items.slice(0, 4) };
  });

  // Ensure selections stay valid
  if (!state.selectedDestId || !allEvaluated.some((e) => e.dest.id === state.selectedDestId)) {
    state.selectedDestId = filtered[0]?.dest.id || allEvaluated[0]?.dest.id || null;
  }
  if (state.selectedItineraryId && !itineraries.some((it) => it.id === state.selectedItineraryId)) {
    state.selectedItineraryId = null;
    if (state.inspectorMode === 'itinerary') state.inspectorMode = 'dest';
  }

  return {
    origin,
    dates,
    upcomingWeekend,
    effectiveTripDays,
    allEvaluated,
    filtered,
    favoritesEvaluated,
    itineraries,
    clusterBoards,
    pulse: buildWeatherPulse(allEvaluated),
  };
}

function renderWatchlist(model) {
  const { favoritesEvaluated, allEvaluated } = model;
  const favSet = new Set(state.favoriteIds);
  const untracked = allEvaluated
    .filter((e) => !favSet.has(e.dest.id))
    .sort((a, b) => a.dest.name.localeCompare(b.dest.name));

  return `
    <section class="card watchlist-card" aria-label="Favorite destinations watchlist">
      <div class="watchlist-toolbar">
        <div>
          <div class="kicker" style="color:#ca8a04;">★ Favorite Watchlist · Auto-Tracked</div>
          <h2 class="card-title" style="margin-top:2px;">Your Tracked Destinations (${favoritesEvaluated.length})</h2>
          <div class="card-hint">10-day outlook across all your starred spots (even outside the active km filter) · <span id="next-refresh-label">${esc(
            fmtNextRefresh()
          )}</span></div>
        </div>
        <div class="watchlist-controls">
          <select class="ctrl-select" id="add-fav-select" aria-label="Add destination to favorites">
            <option value="">+ Add favorite…</option>
            ${untracked
              .map((e) => `<option value="${esc(e.dest.id)}">${esc(e.dest.name)} (${e.drive.km} km)</option>`)
              .join('')}
          </select>
          <select class="ctrl-select" id="auto-refresh-select" aria-label="Auto-refresh interval">
            ${REFRESH_OPTIONS.map(
              (opt) => `<option value="${opt.minutes}" ${opt.minutes === state.refreshMinutes ? 'selected' : ''}>${esc(opt.label)}</option>`
            ).join('')}
          </select>
          <button class="btn btn-sm" data-action="share-watchlist">${state.shareCopied ? '✓ Link copied' : '🔗 Share list'}</button>
        </div>
      </div>

      ${
        favoritesEvaluated.length
          ? `<div class="watchlist-grid">
              ${favoritesEvaluated
                .map((item) => {
                  const w = item.bestWindow;
                  const isSki = item.dest.categories.includes('ski');
                  const totalGood10d = item.scoredDays.filter((d) => d.isGoodDay).length;
                  const verdict = getWatchlistVerdict(w, totalGood10d);
                  const trend = state.trends[item.dest.id];
                  const delta = trend?.deltaScore || 0;
                  const isSel = item.dest.id === state.selectedDestId && state.inspectorMode === 'dest';
                  const trendBadge =
                    delta > 0
                      ? `<span class="trend-up" title="Score vs previous forecast check">↑ +${delta}</span>`
                      : delta < 0
                      ? `<span class="trend-down" title="Score vs previous forecast check">↓ ${delta}</span>`
                      : '';

                  return `
                    <article class="fav-card ${isSel ? 'is-selected' : ''}" data-select-dest="${esc(item.dest.id)}">
                      <div class="fav-top">
                        <div>
                          <div class="fav-title-row">
                            ${renderStarButton(item.dest.id, item.dest.name)}
                            <span class="fav-name">${esc(item.dest.name)}</span>
                            ${item.dest.isSeaside ? '<span>🌊</span>' : ''}
                            ${isSki ? '<span>🎿</span>' : ''}
                          </div>
                          <div class="fav-meta">${item.drive.km} km (~${fmtHours(item.drive.minutes)}) · Best ${
                    w.tripDays
                  }d: <strong>${fmtDateRange(w.startDate, w.endDate)}</strong></div>
                        </div>
                        <span class="score-badge ${scoreClass(w.avgScore)}">${w.avgScore}</span>
                      </div>

                      <div class="fav-verdict-row">
                        <span class="verdict-pill verdict-${verdict.tone}">${esc(verdict.label)}</span>
                        <span class="tag">${totalGood10d}/10 good days</span>
                        <span class="tag">${w.avgTmax}°C · ${
                    isSki && w.totalSnowCm >= 1 ? `❄️ ${w.totalSnowCm}cm` : `💧 ${w.totalRainMm}mm`
                  }</span>
                        ${trendBadge}
                      </div>

                      <div class="fav-10d-bar" title="10-day forecast (outlined = best ${w.tripDays}-day window)">
                        ${item.scoredDays
                          .map((d, idx) => {
                            const wmo = describeWeatherCode(d.weatherCode);
                            const inWin = idx >= w.startIdx && idx <= w.endIdx;
                            return `
                              <div class="fav-day-pip tier-${d.tier} ${inWin ? 'in-window' : ''}">
                                <div class="pip-d">${fmtDateShort(d.date).split(' ')[0].slice(0, 2)}</div>
                                <div class="pip-i">${wmo.icon}</div>
                                <div class="pip-t">${Math.round(d.tmax)}°</div>
                              </div>
                            `;
                          })
                          .join('')}
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
          : `<div class="fav-empty">No favorite destinations tracked yet. Click ☆ on any destination below or pick one from "+ Add favorite…" above to watch its 10-day weather automatically.</div>`
      }
    </section>
  `;
}

function renderInspector(model) {
  const { origin, allEvaluated, itineraries } = model;

  if (state.inspectorMode === 'itinerary' && state.selectedItineraryId) {
    const it = itineraries.find((x) => x.id === state.selectedItineraryId);
    if (it) {
      const stopNotes = it.stops
        .map(
          (s, idx) =>
            `<div style="margin-top:5px;"><strong>Stop ${idx + 1}: ${esc(s.dest.name)}</strong> (${s.daysCount}d · ${s.avgScore}/100) — ${esc(
              s.dest.rvNotes
            )}</div>`
        )
        .join('');

      return `
        <div class="card inspector-card">
          <div class="inspector-head">
            <div>
              <div class="spot-kicker">Combined RV Itinerary · ${esc(it.badge.label)}</div>
              <h3 class="card-title" style="margin-top:2px;">${it.stops.map((s) => esc(s.dest.name)).join(' → ')}</h3>
              <div class="card-hint">${fmtDateRange(it.startDate, it.endDate)} · ${it.totalLoopKm} km total loop (~${fmtHours(
        it.totalDriveMin
      )} driving)</div>
            </div>
            <span class="score-badge ${scoreClass(it.avgScore)}">${it.avgScore}</span>
          </div>
          <div class="tag-row">
            <span class="tag tag-gain">${it.goodDays}/${it.tripDays} good days</span>
            ${it.weatherGain > 0 ? `<span class="tag tag-gain">+${it.weatherGain} pts vs single stop</span>` : ''}
            <span class="tag">Avg high ${it.avgTmax}°C</span>
            <span class="tag">${it.totalSnowCm >= 2 ? `❄️ ${it.totalSnowCm} cm snow` : `💧 ${it.totalRainMm} mm rain`}</span>
          </div>
          <div class="mini-days-strip">
            ${it.timeline
              .map((d) => {
                const wmo = describeWeatherCode(d.weatherCode);
                return `
                  <div class="mini-day in-window">
                    <div class="md-dow">${fmtDateShort(d.date)}</div>
                    <div class="md-ico">${wmo.icon}</div>
                    <div class="md-temp">${Math.round(d.tmax)}°/${Math.round(d.tmin)}°</div>
                    <div class="md-rain">${dayMetricLabel(d, d.stopIsSki)}</div>
                    <div class="md-stop">${esc(d.stopName.split(' &')[0])}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
          <div class="rv-box">
            <strong>7 m RV Stops & Driving Legs:</strong>
            <div style="margin-top:4px;color:var(--muted);">
              ${it.legs.map((l) => `${esc(l.from.split(' &')[0])} → ${esc(l.to.split(' &')[0])} (${l.km} km)`).join(' · ')}
            </div>
            ${stopNotes}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">
            <a class="btn btn-primary btn-sm" href="${esc(it.mapsUrl)}" target="_blank" rel="noopener">Open Route in Google Maps ↗</a>
            <button class="btn btn-sm" data-action="clear-itinerary">Back to Destination View</button>
          </div>
        </div>
      `;
    }
  }

  const item = allEvaluated.find((e) => e.dest.id === state.selectedDestId) || model.filtered[0];
  if (!item) {
    return `<div class="card inspector-card"><p class="card-hint">No destinations match the active filter. Try increasing max distance or switching categories.</p></div>`;
  }

  const w = item.bestWindow;
  const isSki = item.dest.categories.includes('ski');
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lon}&destination=${item.dest.lat},${item.dest.lon}&travelmode=driving`;
  const p4nUrl = `https://park4night.com/en/search?lat=${item.dest.lat}&lng=${item.dest.lon}&z=12`;

  return `
    <div class="card inspector-card">
      <div class="inspector-head">
        <div>
          <div class="spot-kicker">${esc(item.dest.region)} · ${item.drive.km} km (~${fmtHours(item.drive.minutes)} each way)</div>
          <h3 class="card-title" style="margin-top:2px;display:flex;align-items:center;gap:6px;">
            ${renderStarButton(item.dest.id, item.dest.name)}
            <span>${esc(item.dest.name)}</span>
          </h3>
          <div class="card-hint">Best ${w.tripDays}-day window: <strong>${fmtDateRange(w.startDate, w.endDate)}</strong></div>
        </div>
        <span class="score-badge ${scoreClass(w.avgScore)}">${w.avgScore}</span>
      </div>

      <div class="tag-row">
        ${destCategoryTags(item.dest, w.hasSeasideBonus)}
        <span class="tag tag-gain">${w.goodDays}/${w.tripDays} good days</span>
        <span class="tag">High ${w.avgTmax}°C · Low ${w.avgTmin}°C</span>
        <span class="tag">${isSki && w.totalSnowCm >= 1 ? `❄️ ${w.totalSnowCm} cm snow` : `💧 ${w.totalRainMm} mm rain`}</span>
        <span class="tag">☀️ ${w.avgSunHrs}h sun/day</span>
      </div>

      <div class="mini-days-strip ten-day-grid">
        ${item.scoredDays
          .map((d, idx) => {
            const wmo = describeWeatherCode(d.weatherCode);
            const inWin = idx >= w.startIdx && idx <= w.endIdx;
            return `
              <div class="mini-day ${inWin ? 'in-window' : ''}" title="${wmo.label} · Score ${d.score}/100 · Wind ${Math.round(
              d.windMax
            )} km/h">
                <div class="md-dow">${fmtDateShort(d.date)}</div>
                <div class="md-ico">${wmo.icon}</div>
                <div class="md-temp">${Math.round(d.tmax)}°/${Math.round(d.tmin)}°</div>
                <div class="md-rain">${dayMetricLabel(d, isSki)}</div>
              </div>
            `;
          })
          .join('')}
      </div>

      <div class="rv-box">
        <div><strong>7 m RV Parking:</strong> ${esc(item.dest.rvNotes)}</div>
        <div style="margin-top:5px;color:var(--muted);"><strong>Highlights:</strong> ${item.dest.highlights
          .map(esc)
          .join(' · ')}</div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">
        <a class="btn btn-primary btn-sm" href="${esc(mapsUrl)}" target="_blank" rel="noopener">Directions from ${esc(
    origin.name
  )} ↗</a>
        <a class="btn btn-sm" href="${esc(p4nUrl)}" target="_blank" rel="noopener">Park4Night Aires ↗</a>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  document.documentElement.setAttribute('data-theme', state.theme);

  const model = computeModel();
  const { origin, dates, upcomingWeekend, effectiveTripDays, filtered, itineraries, clusterBoards, pulse } = model;
  const topSingle = filtered[0] || null;
  const topCombo = itineraries[0] || null;
  const selectedItinerary = itineraries.find((it) => it.id === state.selectedItineraryId) || null;
  const upcomingLabel = upcomingWeekend.startDate
    ? `${fmtDateRange(upcomingWeekend.startDate, upcomingWeekend.endDate)} · ${upcomingWeekend.tripDays}d`
    : '2–3d';
  const isUpcomingWeekend = state.windowMode === 'upcoming-weekend';

  const updatedLabel = state.forecastPayload?.fetchedAt
    ? new Date(state.forecastPayload.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '—';
  const sourceText = state.loadingLive
    ? 'Refreshing live Open-Meteo…'
    : state.forecastPayload?.source === 'live'
    ? `Live Open-Meteo · ${updatedLabel}`
    : `Snapshot · ${updatedLabel}`;

  const visibleRows = state.showAllRows ? filtered : filtered.slice(0, 16);

  root.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div>
          <div class="kicker">10-Day RV Weather Optimizer</div>
          <h1>RV Sun, Sea &amp; Ski Planner</h1>
          <p class="subtitle">Chasing dry skies, warm coasts, and fresh ski windows from <strong>${esc(
            origin.name
          )}</strong> across 54 RV-ready stops.</p>
        </div>
        <div class="top-actions">
          <span class="status-pill">
            <span class="status-dot ${
              state.loadingLive ? 'is-loading' : state.forecastPayload?.source === 'live' ? '' : 'is-snapshot'
            }"></span>
            ${esc(sourceText)}
          </span>
          <select class="ctrl-select" id="origin-select" aria-label="Starting origin">
            ${ORIGINS.map(
              (o) => `<option value="${o.id}" ${o.id === state.originId ? 'selected' : ''}>From ${esc(o.name)}</option>`
            ).join('')}
          </select>
          <button class="btn" data-action="refresh">↻ Refresh</button>
          <button class="btn" data-action="share-watchlist">${state.shareCopied ? '✓ Link copied' : '🔗 Share'}</button>
          <button class="btn" data-action="toggle-theme">${state.theme === 'dark' ? '☀️ Light' : '🌙 Dark'}</button>
        </div>
      </header>

      <div class="pulse-bar">
        <span class="pulse-tag">10-Day Pulse</span>
        <span>${esc(pulse)}</span>
      </div>

      <!-- Control Deck -->
      <section class="card controls-deck" aria-label="Trip filters">
        <div class="preset-row preset-row-4">
          <button class="preset-card ${isUpcomingWeekend ? 'is-active' : ''}" data-preset="upcoming-weekend">
            <div class="preset-top">
              <span class="preset-title">📅 Upcoming Weekend</span>
              <span class="preset-km">${esc(upcomingLabel)}</span>
            </div>
            <div class="preset-sub">Locks dates &amp; length · ≤ 150 km</div>
          </button>
          ${['quick', 'mid', 'week']
            .map((key) => {
              const c = CLUSTER_META[key];
              return `
                <button class="preset-card ${!isUpcomingWeekend && state.activePreset === key ? 'is-active' : ''}" data-preset="${key}">
                  <div class="preset-top">
                    <span class="preset-title">${esc(c.label)}</span>
                    <span class="preset-km">${esc(c.rangeLabel)}</span>
                  </div>
                  <div class="preset-sub">${esc(c.subtitle)}</div>
                </button>
              `;
            })
            .join('')}
        </div>

        <div class="filter-grid">
          <div class="ctrl-group">
            <label class="ctrl-label" for="days-select">Trip Length${isUpcomingWeekend ? ' (Weekend)' : ''}</label>
            <select class="ctrl-select" id="days-select" ${isUpcomingWeekend ? 'disabled title="Locked to Upcoming Weekend dates"' : ''}>
              ${[2, 3, 4, 5, 6, 7, 8, 9, 10]
                .map((n) => `<option value="${n}" ${n === effectiveTripDays ? 'selected' : ''}>${n} days</option>`)
                .join('')}
            </select>
          </div>

          <div class="ctrl-group">
            <label class="ctrl-label" for="window-select">Departure Window</label>
            <select class="ctrl-select" id="window-select">
              <option value="upcoming-weekend" ${state.windowMode === 'upcoming-weekend' ? 'selected' : ''}>Upcoming weekend (${esc(
    upcomingLabel
  )})</option>
              <option value="best" ${state.windowMode === 'best' ? 'selected' : ''}>Best window (next 10d)</option>
              <option value="weekend" ${state.windowMode === 'weekend' ? 'selected' : ''}>Any weekend (Sat–Sun)</option>
              <option value="midweek" ${state.windowMode === 'midweek' ? 'selected' : ''}>Midweek (Mon–Fri)</option>
              <option value="today" ${state.windowMode === 'today' ? 'selected' : ''}>Leave today</option>
              <option value="custom" ${state.windowMode === 'custom' ? 'selected' : ''}>Pick start date…</option>
            </select>
          </div>

          ${
            state.windowMode === 'custom'
              ? `
            <div class="ctrl-group">
              <label class="ctrl-label" for="start-day-select">Start Day</label>
              <select class="ctrl-select" id="start-day-select">
                ${dates
                  .slice(0, Math.max(1, dates.length - state.tripDays + 1))
                  .map(
                    (d, idx) =>
                      `<option value="${idx}" ${idx === state.customStartIndex ? 'selected' : ''}>${fmtDateShort(d)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          `
              : ''
          }

          <div class="ctrl-group">
            <label class="ctrl-label" for="dist-slider">Max Distance Each Way</label>
            <div class="slider-wrap">
              <input type="range" id="dist-slider" min="80" max="600" step="10" value="${state.maxDistanceKm}" />
              <span class="slider-val">${state.maxDistanceKm} km</span>
            </div>
          </div>

          <div class="ctrl-group">
            <span class="ctrl-label">Destination Vibe</span>
            <div class="pill-group">
              ${[
                ['all', 'All'],
                ['favorites', `★ Favorites (${state.favoriteIds.length})`],
                ['seaside', '🌊 Seaside'],
                ['city', '🏙️ Cities'],
                ['ski', '🎿 Ski'],
                ['nature', '🌲 Nature'],
              ]
                .map(
                  ([val, label]) =>
                    `<button class="chip ${state.categoryFilter === val ? 'is-active' : ''}" data-cat="${val}">${label}</button>`
                )
                .join('')}
            </div>
          </div>

          <div class="ctrl-group">
            <span class="ctrl-label">Seaside Bonus</span>
            <div class="pill-group">
              ${[
                [0, 'Off'],
                [8, '+8 pts'],
                [14, '+14 pts'],
              ]
                .map(
                  ([val, label]) =>
                    `<button class="chip ${state.seasideBonus === val ? 'is-active' : ''}" data-seabonus="${val}">${label}</button>`
                )
                .join('')}
            </div>
          </div>
        </div>
      </section>

      ${renderWatchlist(model)}

      <!-- Overview Grid: Map + Winner Spotlights + Inspector -->
      <section class="overview-grid">
        <div class="card map-card">
          <div class="card-head">
            <h2 class="card-title">Weather &amp; Distance Radar</h2>
            <span class="card-hint">${filtered.length} destinations ${
    state.categoryFilter === 'favorites' ? 'in Favorites' : `within ${state.maxDistanceKm} km`
  } · click any pin</span>
          </div>
          ${renderWeatherMap({
            origin,
            allEvaluated: model.allEvaluated,
            maxDistanceKm: state.categoryFilter === 'favorites' ? 600 : state.maxDistanceKm,
            selectedDestId: state.selectedDestId,
            selectedItinerary,
            favoriteIds: new Set(state.favoriteIds),
          })}
          <div class="map-legend">
            <span class="legend-item"><span class="dot-swatch" style="background:#10b981"></span> 82+ Prime</span>
            <span class="legend-item"><span class="dot-swatch" style="background:#0d9488"></span> 70–81 Good</span>
            <span class="legend-item"><span class="dot-swatch" style="background:#f59e0b"></span> 55–69 Mixed</span>
            <span class="legend-item"><span class="dot-swatch" style="background:#ef4444"></span> &lt;55 Wet/Poor</span>
            <span class="legend-item"><span class="ring-swatch"></span> Seaside</span>
            <span class="legend-item"><span class="diamond-swatch"></span> Ski</span>
            <span class="legend-item"><span class="fav-ring-swatch"></span> ★ Favorite</span>
          </div>
        </div>

        <div class="right-stack">
          <div class="spotlight-pair">
            <div class="spot-card" data-select-dest="${topSingle ? esc(topSingle.dest.id) : ''}">
              <div class="spot-kicker">#1 Single Base (${effectiveTripDays}d · ≤${state.maxDistanceKm} km)</div>
              <div class="spot-name">${topSingle ? esc(topSingle.dest.name) : 'None in range'}</div>
              <div class="spot-meta">
                ${
                  topSingle
                    ? `Score <strong>${topSingle.bestWindow.avgScore}</strong> · ${topSingle.bestWindow.goodDays}/${topSingle.bestWindow.tripDays} good days · ${topSingle.drive.km} km`
                    : 'Widen distance filter'
                }
              </div>
            </div>
            <div class="spot-card" data-select-itinerary="${topCombo ? esc(topCombo.id) : ''}">
              <div class="spot-kicker">#1 Combined Route (${topCombo ? esc(topCombo.badge.label) : 'Multi-stop'})</div>
              <div class="spot-name">${topCombo ? topCombo.stops.map((s) => esc(s.dest.name.split(' &')[0])).join(' → ') : '—'}</div>
              <div class="spot-meta">
                ${
                  topCombo
                    ? `Score <strong>${topCombo.avgScore}</strong> · ${topCombo.goodDays}/${topCombo.tripDays} good · ${
                        topCombo.weatherGain > 0 ? `+${topCombo.weatherGain} gain` : `${topCombo.totalLoopKm} km loop`
                      }`
                    : 'Needs ≥2 stops in range'
                }
              </div>
            </div>
          </div>

          ${renderInspector(model)}
        </div>
      </section>

      <!-- Section 1: Smart Combined Itineraries -->
      <section>
        <div class="section-head">
          <h2>Smart Combined RV Itineraries</h2>
          <span class="section-sub">Multi-stop weather-chasing loops optimized for ${effectiveTripDays} days${
    isUpcomingWeekend ? ` (${fmtDateRange(upcomingWeekend.startDate, upcomingWeekend.endDate)})` : ''
  } within ${state.maxDistanceKm} km one-way</span>
        </div>
        <div class="combo-grid" style="margin-top:10px;">
          ${
            itineraries.length
              ? itineraries
                  .map((it) => {
                    const isSel = state.selectedItineraryId === it.id;
                    return `
                      <article class="combo-card ${isSel ? 'is-selected' : ''}" data-select-itinerary="${esc(it.id)}">
                        <div class="inspector-head">
                          <div>
                            <div class="tag-row" style="margin-bottom:5px;">
                              <span class="tag tag-sea">${esc(it.badge.label)}</span>
                              <span class="tag tag-gain">${it.goodDays}/${it.tripDays} good days</span>
                              ${
                                it.weatherGain > 0
                                  ? `<span class="tag tag-gain">+${it.weatherGain} pts weather gain</span>`
                                  : ''
                              }
                            </div>
                            <div class="combo-route">
                              ${it.stops
                                .map((s) => `${esc(s.dest.name)} <span style="font-weight:500;color:var(--muted);">(${s.daysCount}d)</span>`)
                                .join('<span class="combo-arrow">→</span>')}
                            </div>
                          </div>
                          <span class="score-badge ${scoreClass(it.avgScore)}">${it.avgScore}</span>
                        </div>

                        <div class="combo-stats">
                          <span>📅 ${fmtDateRange(it.startDate, it.endDate)}</span>
                          <span>🚐 ${it.totalLoopKm} km loop (~${fmtHours(it.totalDriveMin)})</span>
                          <span>🌡️ ${it.avgTmax}°C avg high</span>
                          <span>${it.totalSnowCm >= 2 ? `❄️ ${it.totalSnowCm} cm` : `💧 ${it.totalRainMm} mm`}</span>
                        </div>

                        <div class="mini-days-strip">
                          ${it.timeline
                            .map((d) => {
                              const wmo = describeWeatherCode(d.weatherCode);
                              return `
                                <div class="mini-day">
                                  <div class="md-dow">${fmtDateShort(d.date)}</div>
                                  <div class="md-ico">${wmo.icon}</div>
                                  <div class="md-temp">${Math.round(d.tmax)}°</div>
                                  <div class="md-stop">${esc(d.stopName.split(' &')[0])}</div>
                                </div>
                              `;
                            })
                            .join('')}
                        </div>

                        <div class="combo-legs">
                          ${it.legs.map((l) => `${esc(l.from.split(' &')[0])} → ${esc(l.to.split(' &')[0])} (${l.km} km)`).join(' · ')}
                        </div>

                        <div class="combo-actions">
                          <span class="card-hint">${isSel ? 'Highlighted on map ↑' : 'Click to inspect route on map'}</span>
                          <a class="btn btn-sm" href="${esc(it.mapsUrl)}" target="_blank" rel="noopener" data-stop-prop="1">Google Maps ↗</a>
                        </div>
                      </article>
                    `;
                  })
                  .join('')
              : `<div class="card"><span class="card-hint">Not enough matching stops in range to build a multi-stop loop. Try expanding distance or selecting "All" vibes.</span></div>`
          }
        </div>
      </section>

      <!-- Section 2: 10-Day Destination Weather Matrix -->
      <section>
        <div class="section-head">
          <h2>10-Day Destination Weather Matrix</h2>
          <span class="section-sub">Outlined cells show ${
            isUpcomingWeekend
              ? `the upcoming weekend (${fmtDateRange(upcomingWeekend.startDate, upcomingWeekend.endDate)})`
              : `each place's best ${effectiveTripDays}-day window`
          } · click any row for 7 m RV parking tips</span>
        </div>
        <div class="matrix-wrap" style="margin-top:10px;">
          <table class="matrix-table">
            <thead>
              <tr>
                <th>Destination &amp; Distance</th>
                <th>${isUpcomingWeekend ? 'Wknd' : `Best ${effectiveTripDays}d`}</th>
                <th>Good</th>
                ${dates.map((d) => `<th>${fmtDateShort(d)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${visibleRows
                .map((item) => {
                  const w = item.bestWindow;
                  const isSki = item.dest.categories.includes('ski');
                  const isSel = item.dest.id === state.selectedDestId;
                  return `
                    <tr class="${isSel ? 'is-selected' : ''}" data-select-dest="${esc(item.dest.id)}">
                      <td>
                        <div class="dest-cell-name">
                          ${renderStarButton(item.dest.id, item.dest.name)}
                          <span>#${item.rankInView} ${esc(item.dest.name)}</span>
                          ${item.dest.isSeaside ? '<span title="Seaside bonus eligible">🌊</span>' : ''}
                          ${isSki ? '<span title="Ski station">🎿</span>' : ''}
                        </div>
                        <div class="dest-cell-sub">${item.drive.km} km (~${fmtHours(item.drive.minutes)}) · ${esc(
                    item.dest.region
                  )}</div>
                      </td>
                      <td><span class="score-badge ${scoreClass(w.avgScore)}">${w.avgScore}</span></td>
                      <td><strong>${w.goodDays}/${w.tripDays}</strong></td>
                      ${item.scoredDays
                        .map((d, idx) => {
                          const wmo = describeWeatherCode(d.weatherCode);
                          const inWin = idx >= w.startIdx && idx <= w.endIdx;
                          return `
                            <td>
                              <div class="day-cell tier-${d.tier} ${inWin ? 'in-window' : ''}">
                                <span class="dc-top">${wmo.icon} ${Math.round(d.tmax)}°</span>
                                <span class="dc-sub">${dayMetricLabel(d, isSki)}</span>
                              </div>
                            </td>
                          `;
                        })
                        .join('')}
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
        ${
          filtered.length > 16
            ? `<div style="margin-top:10px;text-align:center;">
                <button class="btn btn-sm" data-action="toggle-rows">${
                  state.showAllRows ? 'Show top 16' : `Show all ${filtered.length} destinations`
                }</button>
              </div>`
            : ''
        }
      </section>

      <!-- Section 3: Distance Cluster Comparison Board -->
      <section>
        <div class="section-head">
          <h2>Stay Close vs. Drive Farther — Cluster Comparison</h2>
          <span class="section-sub">Side-by-side leaders in each distance band so you can weigh extra driving against better sun or snow</span>
        </div>
        <div class="cluster-board" style="margin-top:10px;">
          ${clusterBoards
            .map(
              ({ meta, clusterDays, items }) => `
              <div class="cluster-col">
                <div class="preset-top">
                  <span class="preset-title">${esc(meta.label)}</span>
                  <span class="preset-km">${esc(meta.rangeLabel)}</span>
                </div>
                <div class="card-hint">${esc(meta.subtitle)} (scored for ${clusterDays}d)</div>
                ${
                  items.length
                    ? items
                        .map((e) => {
                          const cw = e.clusterWindow;
                          const isSki = e.dest.categories.includes('ski');
                          return `
                            <div class="cluster-item" data-jump-cluster="${meta.id}" data-jump-dest="${esc(e.dest.id)}">
                              <div style="display:flex;align-items:flex-start;gap:4px;">
                                ${renderStarButton(e.dest.id, e.dest.name)}
                                <div>
                                  <div class="ci-name">${esc(e.dest.name)} ${e.dest.isSeaside ? '🌊' : ''}${
                            isSki ? '🎿' : ''
                          }</div>
                                  <div class="ci-meta">${e.drive.km} km · ${cw.goodDays}/${cw.tripDays} good · ${
                            cw.avgTmax
                          }°C · ${isSki && cw.totalSnowCm >= 1 ? `❄️ ${cw.totalSnowCm}cm` : `💧 ${cw.totalRainMm}mm`}</div>
                                </div>
                              </div>
                              <span class="score-badge ${scoreClass(cw.avgScore)}">${cw.avgScore}</span>
                            </div>
                          `;
                        })
                        .join('')
                    : '<div class="card-hint">No matches for this category filter.</div>'
                }
              </div>
            `
            )
            .join('')}
        </div>
      </section>

      <footer class="footer-note">
        Live 10-day multi-location forecasts via Open-Meteo · Travel score blends dryness (40%), temperature comfort (30%), sunshine (20%), 7 m RV wind safety (10%) + Seaside Bonus · Ski score blends snow/cold (35%), visibility (30%), lift wind hold (25%) &amp; RV mountain access (10%).
      </footer>
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  const root = document.getElementById('app');

  root.querySelector('#origin-select')?.addEventListener('change', (e) => {
    state.originId = e.target.value;
    state.selectedItineraryId = null;
    render();
  });

  root.querySelector('#days-select')?.addEventListener('change', (e) => {
    state.tripDays = Number(e.target.value);
    state.selectedItineraryId = null;
    render();
  });

  root.querySelector('#window-select')?.addEventListener('change', (e) => {
    state.windowMode = e.target.value;
    if (state.windowMode === 'upcoming-weekend') {
      const model = computeModel();
      state.tripDays = model.upcomingWeekend.tripDays;
    }
    state.selectedItineraryId = null;
    render();
  });

  root.querySelector('#start-day-select')?.addEventListener('change', (e) => {
    state.customStartIndex = Number(e.target.value);
    state.selectedItineraryId = null;
    render();
  });

  root.querySelector('#dist-slider')?.addEventListener('input', (e) => {
    state.maxDistanceKm = Number(e.target.value);
    state.activePreset =
      state.maxDistanceKm === 150 ? 'quick' : state.maxDistanceKm === 350 ? 'mid' : state.maxDistanceKm === 600 ? 'week' : 'custom';
    state.selectedItineraryId = null;
    render();
  });

  root.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-preset');
      if (key === 'upcoming-weekend') {
        const model = computeModel();
        state.windowMode = 'upcoming-weekend';
        state.activePreset = 'quick';
        state.maxDistanceKm = 150;
        state.tripDays = model.upcomingWeekend.tripDays;
        state.selectedItineraryId = null;
        state.inspectorMode = 'dest';
        render();
        return;
      }
      const meta = CLUSTER_META[key];
      state.activePreset = key;
      state.maxDistanceKm = meta.maxKm;
      state.tripDays = meta.defaultDays;
      if (state.windowMode === 'upcoming-weekend') {
        state.windowMode = 'best';
      }
      state.selectedItineraryId = null;
      state.inspectorMode = 'dest';
      render();
    });
  });

  root.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.categoryFilter = btn.getAttribute('data-cat');
      state.selectedItineraryId = null;
      render();
    });
  });

  root.querySelectorAll('[data-seabonus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.seasideBonus = Number(btn.getAttribute('data-seabonus'));
      render();
    });
  });

  root.querySelector('[data-action="toggle-theme"]')?.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    render();
  });

  root.querySelector('[data-action="refresh"]')?.addEventListener('click', () => {
    refreshLive(true);
  });

  root.querySelector('[data-action="toggle-rows"]')?.addEventListener('click', () => {
    state.showAllRows = !state.showAllRows;
    render();
  });

  root.querySelector('[data-action="clear-itinerary"]')?.addEventListener('click', () => {
    state.selectedItineraryId = null;
    state.inspectorMode = 'dest';
    render();
  });

  root.querySelectorAll('[data-toggle-fav]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const destId = btn.getAttribute('data-toggle-fav');
      state.favoriteIds = toggleFavoriteId(state.favoriteIds, destId);
      saveWatchlistPrefs({ ids: state.favoriteIds, refreshMinutes: state.refreshMinutes });
      render();
    });
  });

  root.querySelector('#add-fav-select')?.addEventListener('change', (e) => {
    const destId = e.target.value;
    if (!destId) return;
    if (!state.favoriteIds.includes(destId)) {
      state.favoriteIds = [...state.favoriteIds, destId];
      saveWatchlistPrefs({ ids: state.favoriteIds, refreshMinutes: state.refreshMinutes });
    }
    state.selectedDestId = destId;
    state.inspectorMode = 'dest';
    render();
  });

  root.querySelector('#auto-refresh-select')?.addEventListener('change', (e) => {
    state.refreshMinutes = Number(e.target.value);
    saveWatchlistPrefs({ ids: state.favoriteIds, refreshMinutes: state.refreshMinutes });
    scheduleAutoRefresh();
    render();
  });

  root.querySelectorAll('[data-action="share-watchlist"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = buildWatchlistUrl(window.location.href, state.favoriteIds, {
        originId: state.originId,
        maxDistanceKm: state.maxDistanceKm,
        tripDays: state.tripDays,
        windowMode: state.windowMode,
        categoryFilter: state.categoryFilter,
        seasideBonus: state.seasideBonus,
      });
      try {
        if (navigator.share) {
          await navigator.share({
            title: 'RV Sun, Sea & Ski Planner — 10-Day Weather & Itineraries',
            text: `10-day RV weather recommendations from ${getOrigin().name} (${state.tripDays}d · ≤${state.maxDistanceKm} km)`,
            url,
          });
          return;
        }
        await navigator.clipboard.writeText(url);
        state.shareCopied = true;
        render();
        setTimeout(() => {
          state.shareCopied = false;
          render();
        }, 2200);
      } catch {
        try {
          await navigator.clipboard.writeText(url);
          state.shareCopied = true;
          render();
          setTimeout(() => {
            state.shareCopied = false;
            render();
          }, 2200);
        } catch {
          window.prompt('Copy your shareable RV planner link:', url);
        }
      }
    });
  });

  root.querySelectorAll('[data-select-dest]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-stop-prop]')) return;
      const id = el.getAttribute('data-select-dest');
      if (!id) return;
      state.selectedDestId = id;
      state.inspectorMode = 'dest';
      state.selectedItineraryId = null;
      render();
    });
  });

  root.querySelectorAll('[data-dest-id]').forEach((el) => {
    const activate = () => {
      state.selectedDestId = el.getAttribute('data-dest-id');
      state.inspectorMode = 'dest';
      state.selectedItineraryId = null;
      render();
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
  });

  root.querySelectorAll('[data-select-itinerary]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-stop-prop]')) return;
      const id = el.getAttribute('data-select-itinerary');
      if (!id) return;
      state.selectedItineraryId = id;
      state.inspectorMode = 'itinerary';
      render();
    });
  });

  root.querySelectorAll('[data-jump-dest]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-stop-prop]')) return;
      const cluster = el.getAttribute('data-jump-cluster');
      const destId = el.getAttribute('data-jump-dest');
      const meta = CLUSTER_META[cluster];
      if (meta && state.maxDistanceKm < meta.maxKm) {
        state.activePreset = cluster;
        state.maxDistanceKm = meta.maxKm;
        state.tripDays = meta.defaultDays;
      }
      state.selectedDestId = destId;
      state.selectedItineraryId = null;
      state.inspectorMode = 'dest';
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function updateTrendsFromCurrentModel() {
  const model = computeModel();
  state.trends = computeAndUpdateTrends(model.allEvaluated, state.forecastPayload?.fetchedAt);
}

function scheduleAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (!state.refreshMinutes || state.refreshMinutes <= 0) {
    state.nextRefreshAt = null;
    return;
  }
  const intervalMs = state.refreshMinutes * 60 * 1000;
  state.nextRefreshAt = Date.now() + intervalMs;
  autoRefreshTimer = setInterval(() => {
    state.nextRefreshAt = Date.now() + intervalMs;
    refreshLive(true);
  }, intervalMs);

  // Update only the lightweight countdown text once per minute (no full DOM re-render)
  countdownTimer = setInterval(() => {
    const el = document.getElementById('next-refresh-label');
    if (el) el.textContent = fmtNextRefresh();
  }, 60 * 1000);
}

async function refreshLive(force = false) {
  if (!force) {
    const cached = readCachedForecast();
    if (cached) {
      state.forecastPayload = cached;
      updateTrendsFromCurrentModel();
      render();
      return;
    }
  }
  state.loadingLive = true;
  render();
  try {
    const live = await fetchLiveForecasts(DESTINATIONS);
    state.forecastPayload = live;
    state.errorMsg = null;
    updateTrendsFromCurrentModel();
    if (state.refreshMinutes > 0) {
      state.nextRefreshAt = Date.now() + state.refreshMinutes * 60 * 1000;
    }
  } catch (err) {
    state.errorMsg = err?.message || 'Live refresh unavailable; using embedded snapshot.';
  } finally {
    state.loadingLive = false;
    render();
  }
}

export function initApp(embeddedSnapshot) {
  // Respect OS dark preference if standalone
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      state.theme = 'dark';
    }
  } catch {
    // ignore
  }

  const validIds = new Set(DESTINATIONS.map((d) => d.id));
  const searchStr = window.location?.search || '';
  const prefs = loadWatchlistPrefs(validIds, undefined, searchStr);
  state.favoriteIds = prefs.ids;
  state.refreshMinutes = prefs.refreshMinutes;
  saveWatchlistPrefs(prefs);

  // Restore shared view parameters (?origin, ?km, ?days, ?win, ?cat, ?sea) if present
  const sharedView = parseViewStateFromSearch(searchStr);
  if (sharedView.originId && ORIGINS.some((o) => o.id === sharedView.originId)) {
    state.originId = sharedView.originId;
  }
  if (sharedView.maxDistanceKm) {
    state.maxDistanceKm = sharedView.maxDistanceKm;
    state.activePreset =
      sharedView.maxDistanceKm === 150
        ? 'quick'
        : sharedView.maxDistanceKm === 350
        ? 'mid'
        : sharedView.maxDistanceKm === 600
        ? 'week'
        : 'custom';
  }
  if (sharedView.tripDays) state.tripDays = sharedView.tripDays;
  if (sharedView.windowMode) state.windowMode = sharedView.windowMode;
  if (sharedView.categoryFilter) state.categoryFilter = sharedView.categoryFilter;
  if (typeof sharedView.seasideBonus === 'number') state.seasideBonus = sharedView.seasideBonus;

  state.forecastPayload = readCachedForecast() || embeddedSnapshot;
  updateTrendsFromCurrentModel();
  render();
  scheduleAutoRefresh();

  // Refresh automatically when returning to the tab if the scheduled window elapsed
  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      state.refreshMinutes > 0 &&
      state.nextRefreshAt &&
      Date.now() >= state.nextRefreshAt
    ) {
      refreshLive(true);
    }
  });

  // Trigger non-blocking background live refresh if we only had the embedded snapshot
  if (state.forecastPayload?.source !== 'live') {
    refreshLive(false);
  }
}
