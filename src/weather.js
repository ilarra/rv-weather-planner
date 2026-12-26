/**
 * Open-Meteo 10-Day Multi-Location Batch Weather Client
 *
 * Fetches all curated destinations in just 2 lightweight CORS batch requests,
 * caches responses in localStorage for 30 minutes, and falls back gracefully
 * to an embedded snapshot if offline.
 */

const CACHE_KEY = 'rv_weather_planner_cache_v1';
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

const DAILY_FIELDS = [
  'weather_code',
  'temperature_2m_max',
  'temperature_2m_min',
  'precipitation_sum',
  'precipitation_probability_max',
  'snowfall_sum',
  'sunshine_duration',
  'daylight_duration',
  'wind_speed_10m_max',
].join(',');

/**
 * Normalize one Open-Meteo daily object into an array of 10 structured day objects.
 */
export function normalizeDaily(rawDaily) {
  const times = rawDaily?.time || [];
  return times.map((date, i) => ({
    date,
    weatherCode: rawDaily.weather_code?.[i] ?? 2,
    tmax: rawDaily.temperature_2m_max?.[i] ?? 15,
    tmin: rawDaily.temperature_2m_min?.[i] ?? 5,
    precipSum: rawDaily.precipitation_sum?.[i] ?? 0,
    precipProb: rawDaily.precipitation_probability_max?.[i] ?? 0,
    snowfallSum: rawDaily.snowfall_sum?.[i] ?? 0,
    sunshineSec: rawDaily.sunshine_duration?.[i] ?? 0,
    daylightSec: rawDaily.daylight_duration?.[i] ?? 36000,
    windMax: rawDaily.wind_speed_10m_max?.[i] ?? 15,
  }));
}

/**
 * Build Open-Meteo batch URL for a chunk of destinations.
 */
export function buildBatchUrl(chunk) {
  const lats = chunk.map((d) => d.lat.toFixed(4)).join(',');
  const lons = chunk.map((d) => d.lon.toFixed(4)).join(',');
  const params = new URLSearchParams({
    latitude: lats,
    longitude: lons,
    daily: DAILY_FIELDS,
    timezone: 'Europe/Madrid',
    forecast_days: '10',
  });
  return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
}

export function readCachedForecast() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.fetchedAt || !parsed?.forecasts) return null;
    const ageMs = Date.now() - new Date(parsed.fetchedAt).getTime();
    if (ageMs > CACHE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCachedForecast(payload) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors in sandboxed views
  }
}

/**
 * Fetch 10-day forecasts for all destinations in 2 parallel batches.
 */
export async function fetchLiveForecasts(destinations, fetchImpl = fetch) {
  const chunkSize = 28;
  const chunks = [];
  for (let i = 0; i < destinations.length; i += chunkSize) {
    chunks.push(destinations.slice(i, i + chunkSize));
  }

  const responses = await Promise.all(
    chunks.map(async (chunk) => {
      const res = await fetchImpl(buildBatchUrl(chunk));
      if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
      const json = await res.json();
      const arr = Array.isArray(json) ? json : [json];
      return { chunk, arr };
    })
  );

  const forecasts = {};
  for (const { chunk, arr } of responses) {
    chunk.forEach((dest, idx) => {
      const entry = arr[idx];
      if (entry?.daily) {
        forecasts[dest.id] = {
          elevation: entry.elevation ?? dest.elevation,
          days: normalizeDaily(entry.daily),
        };
      }
    });
  }

  const payload = {
    fetchedAt: new Date().toISOString(),
    source: 'live',
    forecasts,
  };
  writeCachedForecast(payload);
  return payload;
}
