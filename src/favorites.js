/**
 * Persistent Favorites Watchlist & Auto-Refresh Tracker
 *
 * Manages starred RV destinations, auto-refresh interval settings, URL watchlist
 * sharing (?fav=...), and score-delta tracking across forecast refreshes so
 * you can immediately see whether tracked spots are trending up or down.
 */

const FAV_STORAGE_KEY = 'rv_weather_planner_favorites_v1';
const HISTORY_STORAGE_KEY = 'rv_weather_planner_fav_history_v1';

export const DEFAULT_FAVORITES = ['donostia', 'pierre-saint-martin', 'valencia'];
export const DEFAULT_REFRESH_MINUTES = 30;
export const REFRESH_OPTIONS = [
  { minutes: 0, label: 'Auto-refresh: Off' },
  { minutes: 15, label: 'Auto-refresh: 15m' },
  { minutes: 30, label: 'Auto-refresh: 30m' },
  { minutes: 60, label: 'Auto-refresh: 1h' },
  { minutes: 180, label: 'Auto-refresh: 3h' },
];

function getDefaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Parse ?fav=id1,id2 from a search string and filter to valid destination IDs.
 */
export function parseFavoritesFromSearch(searchStr, validIds) {
  if (!searchStr) return null;
  try {
    const params = new URLSearchParams(searchStr);
    if (!params.has('fav')) return null;
    const raw = params.get('fav') || '';
    if (!raw.trim()) return [];
    const ids = raw
      .split(',')
      .map((s) => s.trim())
      .filter((id) => validIds.has(id));
    return [...new Set(ids)];
  } catch {
    return null;
  }
}

/**
 * Load persisted favorites + auto-refresh preference.
 * URL ?fav=... takes precedence if present; otherwise falls back to localStorage;
 * on first-ever visit, seeds DEFAULT_FAVORITES.
 */
export function loadWatchlistPrefs(validIds, storage = getDefaultStorage(), searchStr = '') {
  const fromUrl = parseFavoritesFromSearch(searchStr, validIds);
  let stored = null;
  try {
    const raw = storage?.getItem(FAV_STORAGE_KEY);
    if (raw) stored = JSON.parse(raw);
  } catch {
    stored = null;
  }

  const refreshMinutes =
    typeof stored?.refreshMinutes === 'number' && stored.refreshMinutes >= 0
      ? stored.refreshMinutes
      : DEFAULT_REFRESH_MINUTES;

  if (fromUrl !== null) {
    return {
      ids: fromUrl,
      refreshMinutes,
      initialized: true,
      fromUrl: true,
    };
  }

  if (stored && Array.isArray(stored.ids) && stored.initialized) {
    return {
      ids: [...new Set(stored.ids.filter((id) => validIds.has(id)))],
      refreshMinutes,
      initialized: true,
      fromUrl: false,
    };
  }

  return {
    ids: DEFAULT_FAVORITES.filter((id) => validIds.has(id)),
    refreshMinutes,
    initialized: true,
    fromUrl: false,
  };
}

export function saveWatchlistPrefs(prefs, storage = getDefaultStorage()) {
  try {
    storage?.setItem(
      FAV_STORAGE_KEY,
      JSON.stringify({
        ids: [...new Set(prefs.ids || [])],
        refreshMinutes: prefs.refreshMinutes ?? DEFAULT_REFRESH_MINUTES,
        initialized: true,
      })
    );
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

export function toggleFavoriteId(ids, destId) {
  const set = new Set(ids);
  if (set.has(destId)) set.delete(destId);
  else set.add(destId);
  return [...set];
}

/**
 * Load previous check scores for trend comparison (e.g. "+4 pts vs last refresh").
 */
export function loadScoreHistory(storage = getDefaultStorage()) {
  try {
    const raw = storage?.getItem(HISTORY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Compare current evaluated scores against stored baseline and update history
 * when a genuinely newer forecast timestamp arrives.
 * Returns a map { [destId]: { deltaScore, deltaGoodDays, prevScore, prevCheckedAt } }.
 */
export function computeAndUpdateTrends(evaluated, fetchedAt, storage = getDefaultStorage()) {
  const prev = loadScoreHistory(storage);
  const trends = {};
  const nextHistory = { ...prev };

  for (const item of evaluated) {
    const id = item.dest.id;
    const curScore = item.bestWindow.avgScore;
    const curGood = item.bestWindow.goodDays;
    const prior = prev[id];

    if (prior && typeof prior.avgScore === 'number') {
      // Only compute delta if this is a newer forecast timestamp; otherwise retain stored delta
      if (prior.fetchedAt && fetchedAt && prior.fetchedAt !== fetchedAt) {
        const deltaScore = curScore - prior.avgScore;
        const deltaGoodDays = curGood - (prior.goodDays ?? curGood);
        trends[id] = {
          deltaScore,
          deltaGoodDays,
          prevScore: prior.avgScore,
          prevFetchedAt: prior.fetchedAt,
        };
        nextHistory[id] = {
          avgScore: curScore,
          goodDays: curGood,
          fetchedAt,
          lastDeltaScore: deltaScore,
          lastDeltaGoodDays: deltaGoodDays,
        };
      } else {
        trends[id] = {
          deltaScore: prior.lastDeltaScore ?? 0,
          deltaGoodDays: prior.lastDeltaGoodDays ?? 0,
          prevScore: prior.avgScore,
          prevFetchedAt: prior.fetchedAt,
        };
      }
    } else {
      trends[id] = { deltaScore: 0, deltaGoodDays: 0, prevScore: curScore, prevFetchedAt: fetchedAt };
      nextHistory[id] = {
        avgScore: curScore,
        goodDays: curGood,
        fetchedAt,
        lastDeltaScore: 0,
        lastDeltaGoodDays: 0,
      };
    }
  }

  try {
    storage?.setItem(HISTORY_STORAGE_KEY, JSON.stringify(nextHistory));
  } catch {
    // ignore
  }

  return trends;
}

/**
 * Human-friendly 10-day outlook verdict for a tracked favorite.
 */
export function getWatchlistVerdict(bestWindow, totalGoodIn10d) {
  if (bestWindow.avgScore >= 82 && bestWindow.goodDays === bestWindow.tripDays) {
    return { label: 'Go! Prime window', tone: 'good' };
  }
  if (bestWindow.avgScore >= 70 && bestWindow.goodDays >= Math.ceil(bestWindow.tripDays * 0.6)) {
    return { label: 'Good window', tone: 'good' };
  }
  if (bestWindow.avgScore >= 58 || totalGoodIn10d >= 2) {
    return { label: 'Mixed — pick days', tone: 'mixed' };
  }
  return { label: 'Skip for now', tone: 'poor' };
}

/**
 * Build a shareable URL preserving the current view state & favorites list.
 */
export function buildWatchlistUrl(currentHref, favoriteIds, viewState = null) {
  try {
    const url = new URL(currentHref);
    if (favoriteIds.length) url.searchParams.set('fav', favoriteIds.join(','));
    else url.searchParams.delete('fav');
    if (viewState) {
      if (viewState.originId && viewState.originId !== 'onati') url.searchParams.set('origin', viewState.originId);
      else url.searchParams.delete('origin');
      if (typeof viewState.maxDistanceKm === 'number') url.searchParams.set('km', String(viewState.maxDistanceKm));
      if (typeof viewState.tripDays === 'number') url.searchParams.set('days', String(viewState.tripDays));
      if (viewState.windowMode && viewState.windowMode !== 'best') url.searchParams.set('win', viewState.windowMode);
      else url.searchParams.delete('win');
      if (viewState.categoryFilter && viewState.categoryFilter !== 'all') url.searchParams.set('cat', viewState.categoryFilter);
      else url.searchParams.delete('cat');
      if (typeof viewState.seasideBonus === 'number' && viewState.seasideBonus !== 8) {
        url.searchParams.set('sea', String(viewState.seasideBonus));
      } else {
        url.searchParams.delete('sea');
      }
    }
    return url.toString();
  } catch {
    return `?fav=${encodeURIComponent(favoriteIds.join(','))}`;
  }
}

/**
 * Parse optional view-state query params (?origin, ?km, ?days, ?win, ?cat, ?sea).
 */
export function parseViewStateFromSearch(searchStr) {
  const out = {};
  if (!searchStr) return out;
  try {
    const p = new URLSearchParams(searchStr);
    if (p.has('origin')) out.originId = p.get('origin');
    const km = Number(p.get('km'));
    if (km >= 80 && km <= 600) out.maxDistanceKm = km;
    const days = Number(p.get('days'));
    if (days >= 2 && days <= 10) out.tripDays = days;
    const win = p.get('win');
    if (['best', 'upcoming-weekend', 'weekend', 'midweek', 'today', 'custom'].includes(win)) out.windowMode = win;
    const cat = p.get('cat');
    if (['all', 'favorites', 'seaside', 'city', 'ski', 'nature'].includes(cat)) out.categoryFilter = cat;
    if (p.has('sea')) {
      const sea = Number(p.get('sea'));
      if ([0, 8, 14].includes(sea)) out.seasideBonus = sea;
    }
  } catch {
    // ignore malformed search string
  }
  return out;
}
