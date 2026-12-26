/**
 * RV 10-Day Weather Scoring Engine
 *
 * Scores every destination-day on a transparent 0–100 scale tailored to RV travel:
 *   - Standard travel (seaside, cities, nature):
 *       Dryness/Rain (40) + Temperature comfort (30) + Sunshine (20) + RV Wind safety (10)
 *       + Seaside Bonus (+seasideBonus, default +8) on pleasant non-stormy coastal days.
 *   - Ski destinations (when snow/winter conditions apply):
 *       Snow & Cold/Winter suitability (35) + Visibility/Sunshine (30)
 *       + Lift Wind safety (25, 60 km/h hold threshold) + RV Overnight access (10).
 */

export const GOOD_DAY_THRESHOLD = 70;
export const MIXED_DAY_THRESHOLD = 55;

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * WMO weather code human metadata + concise icon glyph.
 */
export function describeWeatherCode(code) {
  if (code === 0) return { label: 'Clear sky', short: 'Clear', icon: '☀️', kind: 'clear' };
  if (code === 1) return { label: 'Mainly clear', short: 'Sunny', icon: '🌤️', kind: 'clear' };
  if (code === 2) return { label: 'Partly cloudy', short: 'Pt Cloudy', icon: '⛅', kind: 'cloudy' };
  if (code === 3) return { label: 'Overcast', short: 'Cloudy', icon: '☁️', kind: 'cloudy' };
  if (code === 45 || code === 48) return { label: 'Fog', short: 'Fog', icon: '🌫️', kind: 'fog' };
  if ([51, 53, 55, 56, 57].includes(code)) return { label: 'Drizzle', short: 'Drizzle', icon: '🌦️', kind: 'rain' };
  if ([61, 63, 80, 81].includes(code)) return { label: 'Rain', short: 'Rain', icon: '🌧️', kind: 'rain' };
  if ([65, 66, 67, 82].includes(code)) return { label: 'Heavy rain', short: 'Hvy Rain', icon: '⛈️', kind: 'storm' };
  if ([71, 73, 75, 77, 85, 86].includes(code)) return { label: 'Snow', short: 'Snow', icon: '❄️', kind: 'snow' };
  if ([95, 96, 99].includes(code)) return { label: 'Thunderstorm', short: 'Storm', icon: '⛈️', kind: 'storm' };
  return { label: 'Mixed', short: 'Mixed', icon: '⛅', kind: 'cloudy' };
}

/**
 * Score a single day for standard RV travel (cities, seaside, nature).
 */
export function scoreTravelDay(day, dest, options = {}) {
  const seasideBonusPts = options.seasideBonus ?? 8;
  const rain = Number(day.precipSum ?? 0);
  const prob = Number(day.precipProb ?? 0);
  const tmax = Number(day.tmax ?? 15);
  const tmin = Number(day.tmin ?? 6);
  const wind = Number(day.windMax ?? 15);
  const sunRatio = day.daylightSec > 0 ? clamp((day.sunshineSec ?? 0) / day.daylightSec, 0, 1) : 0.5;
  const wmo = describeWeatherCode(day.weatherCode);

  // 1. Dryness / Rain (0–40)
  let rainScore = 40;
  if (rain <= 0.1) {
    rainScore = 40 - Math.max(0, (prob - 20) * 0.12);
  } else if (rain <= 1.0) {
    rainScore = 34 - rain * 6 - Math.max(0, (prob - 30) * 0.08);
  } else if (rain <= 4.0) {
    rainScore = 26 - (rain - 1.0) * 4.2;
  } else if (rain <= 10.0) {
    rainScore = 13.4 - (rain - 4.0) * 1.6;
  } else {
    rainScore = Math.max(0, 3.8 - (rain - 10.0) * 0.3);
  }
  rainScore = clamp(rainScore, 0, 40);

  // 2. Temperature comfort for RV outdoor living (0–30)
  // Peak sweet spot: 19–25°C (shirt-sleeve RV outdoor living); still strong at 14–18°C.
  let tempScore = 30;
  if (tmax >= 19 && tmax <= 25) {
    tempScore = 30;
  } else if (tmax >= 14 && tmax < 19) {
    tempScore = 22 + ((tmax - 14) / 5) * 8;
  } else if (tmax >= 9 && tmax < 14) {
    tempScore = 14 + ((tmax - 9) / 5) * 8;
  } else if (tmax >= 4 && tmax < 9) {
    tempScore = 7 + ((tmax - 4) / 5) * 7;
  } else if (tmax < 4) {
    tempScore = Math.max(0, 7 - (4 - tmax) * 1.4);
  } else if (tmax > 25 && tmax <= 32) {
    tempScore = 30 - (tmax - 25) * 1.6;
  } else {
    tempScore = Math.max(5, 18.8 - (tmax - 32) * 2.5);
  }
  // Sub-zero overnight RV water-pipe / heating penalty
  if (tmin < 0) {
    tempScore -= Math.min(5, Math.abs(tmin) * 0.8);
  }
  tempScore = clamp(tempScore, 0, 30);

  // 3. Sunshine & Sky (0–20)
  let sunScore = sunRatio * 17;
  if (wmo.kind === 'clear') sunScore += 3;
  else if (wmo.kind === 'cloudy') sunScore += 1;
  else if (wmo.kind === 'storm') sunScore -= 4;
  sunScore = clamp(sunScore, 0, 20);

  // 4. Wind comfort for 7 m RV driving & outdoor awning (0–10)
  let windScore = 10;
  if (wind > 25 && wind <= 40) {
    windScore = 10 - ((wind - 25) / 15) * 3;
  } else if (wind > 40 && wind <= 55) {
    windScore = 7 - ((wind - 40) / 15) * 4.5;
  } else if (wind > 55) {
    windScore = Math.max(0, 2.5 - (wind - 55) * 0.15);
  }
  windScore = clamp(windScore, 0, 10);

  // Scale base travel score into 0–92 so the seaside bonus separates top coastal picks cleanly up to 100
  const rawBase = rainScore + tempScore + sunScore + windScore;
  const baseScore = rawBase * 0.92;

  // 5. Seaside Bonus: awarded when coastal AND genuinely decent outdoor weather
  const seasideEligible = Boolean(dest.isSeaside) && rain < 2.0 && wind < 45 && rawBase >= 56;
  const seasideBonus = seasideEligible ? seasideBonusPts : 0;

  const totalScore = Math.round(clamp(baseScore + seasideBonus, 0, 100));
  const isGoodDay = totalScore >= GOOD_DAY_THRESHOLD && rain < 2.0 && wind < 50;

  const flags = [];
  if (rain >= 5) flags.push('Wet');
  else if (rain >= 1.5) flags.push('Showers');
  if (wind >= 45) flags.push('Windy RV');
  if (tmin < 0) flags.push('Freezing night');
  if (seasideBonus > 0) flags.push('Seaside bonus');

  return {
    score: totalScore,
    baseScore: Math.round(baseScore),
    seasideBonus,
    mode: 'travel',
    isGoodDay,
    tier: totalScore >= GOOD_DAY_THRESHOLD ? 'good' : totalScore >= MIXED_DAY_THRESHOLD ? 'mixed' : 'poor',
    breakdown: {
      rain: Math.round(rainScore),
      temp: Math.round(tempScore),
      sun: Math.round(sunScore),
      wind: Math.round(windScore),
    },
    flags,
  };
}

/**
 * Score a single day specifically for skiing at a ski resort.
 * Uses contextSnowCm (total snowfall across the window / preceding days) to reward fresh snow.
 */
export function scoreSkiDay(day, dest, options = {}) {
  const rain = Number(day.precipSum ?? 0);
  const snow = Number(day.snowfallSum ?? 0);
  const tmax = Number(day.tmax ?? 4);
  const tmin = Number(day.tmin ?? -3);
  const wind = Number(day.windMax ?? 20);
  const sunRatio = day.daylightSec > 0 ? clamp((day.sunshineSec ?? 0) / day.daylightSec, 0, 1) : 0.5;
  const recentSnowCm = Number(options.recentSnowCm ?? 0);

  // Detect warm/off-season conditions (rain instead of snow, warm nights)
  const month = Number(String(day.date || '2026-12-26').slice(5, 7));
  const inSkiSeason = month === 12 || month <= 4;
  const liquidRainRisk = rain >= 1.5 && snow < 1.0 && tmax > 3;

  // 1. Snow & Winter Cold (0–35)
  let snowScore = 0;
  if (!inSkiSeason) {
    snowScore = 5;
  } else {
    // Base winter cold score (cold nights keep snowpack crisp & allow snowmaking)
    if (tmin <= -1 && tmax <= 6) snowScore = 24;
    else if (tmin <= 1 && tmax <= 9) snowScore = 20;
    else if (tmin <= 2 && tmax <= 12) snowScore = 15;
    else snowScore = 8;

    // Fresh snow bonus (either on the day or preceding 72h)
    const freshBonus = Math.min(11, recentSnowCm * 0.9 + snow * 0.6);
    snowScore += freshBonus;

    // Heavy penalty if raining on the slopes!
    if (liquidRainRisk) {
      snowScore -= Math.min(24, rain * 3.5);
    }
  }
  snowScore = clamp(snowScore, 0, 35);

  // 2. Ski Visibility & Sunshine (0–30)
  let visScore = sunRatio * 26;
  if (snow >= 2 && snow <= 15 && wind < 40) {
    // Powder day with manageable snow is still fun!
    visScore = Math.max(visScore, 19);
  } else if (liquidRainRisk) {
    visScore = Math.min(visScore, 6);
  }
  visScore = clamp(visScore, 0, 30);

  // 3. Lift Wind Safety (0–25) — 60 km/h is typical Pyrenean gondola/lift hold threshold
  let windScore = 25;
  if (wind <= 28) windScore = 25;
  else if (wind <= 45) windScore = 25 - ((wind - 28) / 17) * 9;
  else if (wind < 60) windScore = 16 - ((wind - 45) / 15) * 11;
  else windScore = Math.max(0, 5 - (wind - 60) * 0.3);
  windScore = clamp(windScore, 0, 25);

  // 4. RV Access & Mountain Overnight (0–10)
  let accessScore = 10;
  if (snow >= 20) accessScore -= 4; // chains / heavy plowing
  if (tmin < -12) accessScore -= 3; // extreme propane/water freeze risk
  if (wind >= 60) accessScore -= 3;
  accessScore = clamp(accessScore, 0, 10);

  const totalScore = Math.round(clamp(snowScore + visScore + windScore + accessScore, 0, 100));
  const isGoodDay = inSkiSeason && totalScore >= GOOD_DAY_THRESHOLD && !liquidRainRisk && wind < 55;

  const flags = [];
  if (!inSkiSeason) flags.push('Off-season');
  if (liquidRainRisk) flags.push('Rain on slopes');
  if (snow >= 5) flags.push(`+${Math.round(snow)}cm snow`);
  if (wind >= 60) flags.push('Lift wind-hold risk');
  else if (wind >= 45) flags.push('Gusty ridge');

  return {
    score: totalScore,
    baseScore: totalScore,
    seasideBonus: 0,
    mode: 'ski',
    isGoodDay,
    tier: totalScore >= GOOD_DAY_THRESHOLD ? 'good' : totalScore >= MIXED_DAY_THRESHOLD ? 'mixed' : 'poor',
    breakdown: {
      snow: Math.round(snowScore),
      vis: Math.round(visScore),
      wind: Math.round(windScore),
      access: Math.round(accessScore),
    },
    flags,
  };
}

/**
 * Score all 10 forecast days for a destination.
 */
export function scoreDestinationDays(dest, dailyDays, options = {}) {
  const isSki = dest.categories.includes('ski');
  return dailyDays.map((day, idx) => {
    if (isSki) {
      // Accumulate snowfall from the previous 2 days + today for powder freshness
      const prev1 = idx > 0 ? Number(dailyDays[idx - 1].snowfallSum ?? 0) : 0;
      const prev2 = idx > 1 ? Number(dailyDays[idx - 2].snowfallSum ?? 0) : 0;
      return {
        ...day,
        ...scoreSkiDay(day, dest, { ...options, recentSnowCm: prev1 + prev2 }),
      };
    }
    return {
      ...day,
      ...scoreTravelDay(day, dest, options),
    };
  });
}

/**
 * Resolve the exact "Upcoming Weekend" window (both startIdx and tripDays)
 * from the 10-day forecast dates array:
 *   - Saturday: this weekend Sat–Sun (2 days: [0, 1])
 *   - Friday: this weekend Fri–Sun (3 days: [0, 1, 2])
 *   - Mon–Thu or Sun: next Fri–Sun (3 days) if present, else next Sat–Sun (2 days).
 */
export function resolveUpcomingWeekend(dates) {
  if (!dates || !dates.length) {
    return { startIdx: 0, tripDays: 2, startDate: null, endDate: null };
  }
  const dows = dates.map((d) => new Date(`${d}T12:00:00Z`).getUTCDay());
  const todayDow = dows[0];

  // If today is Saturday and Sunday is in forecast -> Sat–Sun (2 days)
  if (todayDow === 6 && dates.length >= 2) {
    return { startIdx: 0, tripDays: 2, startDate: dates[0], endDate: dates[1] };
  }
  // If today is Friday and Sat+Sun are in forecast -> Fri–Sun (3 days)
  if (todayDow === 5 && dates.length >= 3) {
    return { startIdx: 0, tripDays: 3, startDate: dates[0], endDate: dates[2] };
  }

  // Otherwise (Mon–Thu or Sun), find the next Fri–Sun 3-day weekend
  for (let i = 1; i <= dates.length - 3; i++) {
    if (dows[i] === 5 && dows[i + 1] === 6 && dows[i + 2] === 0) {
      return { startIdx: i, tripDays: 3, startDate: dates[i], endDate: dates[i + 2] };
    }
  }
  // Fallback to next Sat–Sun 2-day weekend
  for (let i = 0; i <= dates.length - 2; i++) {
    if (dows[i] === 6 && dows[i + 1] === 0) {
      return { startIdx: i, tripDays: 2, startDate: dates[i], endDate: dates[i + 1] };
    }
  }
  return {
    startIdx: 0,
    tripDays: Math.min(2, dates.length),
    startDate: dates[0],
    endDate: dates[Math.min(1, dates.length - 1)],
  };
}

/**
 * Find candidate start indices inside a 10-day forecast for a given window mode.
 * windowMode: 'best' | 'upcoming-weekend' | 'weekend' | 'midweek' | 'today' | 'custom'
 */
export function getCandidateStartIndices(dates, tripDays, windowMode = 'best', customStartIndex = 0) {
  const maxStart = Math.max(0, dates.length - tripDays);
  if (windowMode === 'upcoming-weekend') {
    const wk = resolveUpcomingWeekend(dates);
    return [clamp(wk.startIdx, 0, Math.max(0, dates.length - wk.tripDays))];
  }
  if (windowMode === 'today') return [0];
  if (windowMode === 'custom') return [clamp(customStartIndex, 0, maxStart)];

  const all = [];
  for (let i = 0; i <= maxStart; i++) all.push(i);

  if (windowMode === 'weekend') {
    // Prefer windows containing Sat+Sun
    const wknd = all.filter((i) => {
      const slice = dates.slice(i, i + tripDays);
      const dows = slice.map((d) => new Date(`${d}T12:00:00Z`).getUTCDay());
      return dows.includes(6) && dows.includes(0);
    });
    return wknd.length ? wknd : all;
  }

  if (windowMode === 'midweek') {
    // Prefer windows that avoid Saturday & Sunday (Mon–Fri)
    const mid = all.filter((i) => {
      const slice = dates.slice(i, i + tripDays);
      const dows = slice.map((d) => new Date(`${d}T12:00:00Z`).getUTCDay());
      return !dows.includes(6) && !dows.includes(0);
    });
    return mid.length ? mid : all;
  }

  return all;
}

/**
 * Evaluate a specific [startIdx, startIdx + tripDays) slice for a scored destination.
 */
export function summarizeWindow(scoredDays, startIdx, tripDays) {
  const slice = scoredDays.slice(startIdx, startIdx + tripDays);
  const count = slice.length || 1;
  const avgScore = slice.reduce((acc, d) => acc + d.score, 0) / count;
  const goodDays = slice.filter((d) => d.isGoodDay).length;
  // Liquid rain excludes snow water equivalent (~1 mm SWE per ~1 cm snow)
  const totalRainMm = slice.reduce((acc, d) => {
    const p = Number(d.precipSum ?? 0);
    const s = Number(d.snowfallSum ?? 0);
    const liquid = s > 0 ? Math.max(0, p - s * 1.1) : p;
    return acc + liquid;
  }, 0);
  const totalSnowCm = slice.reduce((acc, d) => acc + Number(d.snowfallSum ?? 0), 0);
  const avgTmax = slice.reduce((acc, d) => acc + Number(d.tmax ?? 0), 0) / count;
  const avgTmin = slice.reduce((acc, d) => acc + Number(d.tmin ?? 0), 0) / count;
  const maxWind = Math.max(...slice.map((d) => Number(d.windMax ?? 0)));
  const avgSunHrs = slice.reduce((acc, d) => acc + Number(d.sunshineSec ?? 0) / 3600, 0) / count;
  const hasSeasideBonus = slice.some((d) => d.seasideBonus > 0);

  // Composite rank score weights average quality + proportion of crisp good days
  const rankScore = Math.round(avgScore * 0.8 + (goodDays / count) * 100 * 0.2);

  return {
    startIdx,
    endIdx: startIdx + count - 1,
    startDate: slice[0]?.date,
    endDate: slice[count - 1]?.date,
    days: slice,
    tripDays: count,
    avgScore: Math.round(avgScore),
    rankScore,
    goodDays,
    totalRainMm: Math.round(totalRainMm * 10) / 10,
    totalSnowCm: Math.round(totalSnowCm * 10) / 10,
    avgTmax: Math.round(avgTmax * 10) / 10,
    avgTmin: Math.round(avgTmin * 10) / 10,
    maxWind: Math.round(maxWind),
    avgSunHrs: Math.round(avgSunHrs * 10) / 10,
    hasSeasideBonus,
  };
}

/**
 * Pick the optimal N-day window for a destination given the candidate start indices.
 */
export function findBestWindow(scoredDays, tripDays, candidateStarts) {
  let best = null;
  for (const startIdx of candidateStarts) {
    const summary = summarizeWindow(scoredDays, startIdx, tripDays);
    if (
      !best ||
      summary.rankScore > best.rankScore ||
      (summary.rankScore === best.rankScore && summary.goodDays > best.goodDays) ||
      (summary.rankScore === best.rankScore && summary.totalRainMm < best.totalRainMm)
    ) {
      best = summary;
    }
  }
  return best;
}
