/**
 * Multi-Stop RV Combined Itinerary Optimizer
 *
 * Searches geographically coherent 2-stop (and 3-stop for >= 6 day trips)
 * RV itineraries within the selected distance cluster & departure window to:
 *   1. Maximize good weather days (dodging local rain/wind by moving stops)
 *   2. Reward complementary pairings (Ski + Seaside, City + Seaside, Coastal Hop)
 *   3. Respect realistic 7 m RV driving legs & total loop km.
 */

import { estimateLeg } from './destinations.js';
import { GOOD_DAY_THRESHOLD } from './scoring.js';

function getComboBadge(stops, weatherGain) {
  const hasSki = stops.some((s) => s.dest.categories.includes('ski'));
  const hasSea = stops.some((s) => s.dest.isSeaside);
  const hasCity = stops.some((s) => s.dest.categories.includes('city'));
  const allSea = stops.every((s) => s.dest.isSeaside);

  if (hasSki && hasSea) return { label: 'Ski + Seaside', kind: 'snow-sea', bonus: 4.5 };
  if (weatherGain >= 4) return { label: 'Weather Chaser', kind: 'chaser', bonus: 2.0 };
  if (allSea) return { label: 'Coastal Hop', kind: 'coast', bonus: 2.0 };
  if (hasCity && hasSea) return { label: 'City + Coast', kind: 'city-sea', bonus: 2.5 };
  if (hasSki && hasCity) return { label: 'Ski + City', kind: 'ski-city', bonus: 2.5 };
  return { label: 'Scenic Loop', kind: 'loop', bonus: 1.0 };
}

function buildMapsRouteUrl(origin, stopDests) {
  const originStr = `${origin.lat},${origin.lon}`;
  const waypoints = stopDests.map((d) => `${d.lat},${d.lon}`).join('|');
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(originStr)}&destination=${encodeURIComponent(originStr)}&waypoints=${encodeURIComponent(waypoints)}&travelmode=driving`;
}

/**
 * Evaluate a specific ordered sequence of stops and day allocations inside a window.
 */
function evaluateSequence(origin, stopItems, allocations, startIdx) {
  const timeline = [];
  let cursor = startIdx;
  for (let s = 0; s < stopItems.length; s++) {
    const item = stopItems[s];
    const nDays = allocations[s];
    for (let k = 0; k < nDays; k++) {
      const dayData = item.scoredDays[cursor];
      timeline.push({
        ...dayData,
        stopIndex: s,
        stopId: item.dest.id,
        stopName: item.dest.name,
        stopIsSeaside: item.dest.isSeaside,
        stopIsSki: item.dest.categories.includes('ski'),
      });
      cursor++;
    }
  }

  const tripDays = timeline.length;
  const avgScore = timeline.reduce((a, d) => a + d.score, 0) / tripDays;
  const goodDays = timeline.filter((d) => d.isGoodDay).length;
  const totalRainMm = Math.round(timeline.reduce((a, d) => a + Number(d.precipSum ?? 0), 0) * 10) / 10;
  const totalSnowCm = Math.round(timeline.reduce((a, d) => a + Number(d.snowfallSum ?? 0), 0) * 10) / 10;
  const avgTmax = Math.round((timeline.reduce((a, d) => a + Number(d.tmax ?? 0), 0) / tripDays) * 10) / 10;

  // Compare against staying at the best single stop from this sequence for the exact same window
  const singleStopAvgs = stopItems.map((item) => {
    const slice = item.scoredDays.slice(startIdx, startIdx + tripDays);
    return slice.reduce((a, d) => a + d.score, 0) / slice.length;
  });
  const bestSingleAvg = Math.max(...singleStopAvgs);
  const singleStopGoodDays = stopItems.map((item) => {
    const slice = item.scoredDays.slice(startIdx, startIdx + tripDays);
    return slice.filter((d) => d.isGoodDay).length;
  });
  const bestSingleGoodDays = Math.max(...singleStopGoodDays);

  const weatherGain = Math.round((avgScore - bestSingleAvg) * 10) / 10;
  const goodDaysGain = goodDays - bestSingleGoodDays;

  // Compute driving legs: origin -> stop[0] -> stop[1] -> ... -> origin
  const legs = [];
  legs.push({
    from: origin.name,
    to: stopItems[0].dest.name,
    km: stopItems[0].drive.km,
    minutes: stopItems[0].drive.minutes,
  });
  let interStopKm = 0;
  for (let s = 0; s < stopItems.length - 1; s++) {
    const leg = estimateLeg(stopItems[s].dest, stopItems[s + 1].dest);
    interStopKm += leg.km;
    legs.push({
      from: stopItems[s].dest.name,
      to: stopItems[s + 1].dest.name,
      km: leg.km,
      minutes: leg.minutes,
    });
  }
  const lastStop = stopItems[stopItems.length - 1];
  legs.push({
    from: lastStop.dest.name,
    to: origin.name,
    km: lastStop.drive.km,
    minutes: lastStop.drive.minutes,
  });

  const totalLoopKm = legs.reduce((a, l) => a + l.km, 0);
  const totalDriveMin = legs.reduce((a, l) => a + l.minutes, 0);
  const maxOneWayKm = Math.max(...stopItems.map((s) => s.drive.km));

  const badge = getComboBadge(stopItems, weatherGain);
  // Modest relocation friction so combos must bring real weather or vibe upside
  const hopPenalty = (stopItems.length - 1) * 1.4 + Math.min(3.5, interStopKm / 120);
  const compositeScore = Math.round(
    (avgScore * 0.78 + (goodDays / tripDays) * 100 * 0.22 + badge.bonus + Math.max(0, weatherGain * 0.45) - hopPenalty) * 10
  ) / 10;

  return {
    id: stopItems.map((s) => s.dest.id).join('__') + `__${startIdx}_${allocations.join('-')}`,
    stops: stopItems.map((s, idx) => ({
      dest: s.dest,
      drive: s.drive,
      daysCount: allocations[idx],
      dates: timeline.filter((t) => t.stopIndex === idx).map((t) => t.date),
      avgScore: Math.round(
        timeline.filter((t) => t.stopIndex === idx).reduce((a, d) => a + d.score, 0) / allocations[idx]
      ),
    })),
    startIdx,
    endIdx: startIdx + tripDays - 1,
    startDate: timeline[0]?.date,
    endDate: timeline[tripDays - 1]?.date,
    tripDays,
    timeline,
    avgScore: Math.round(avgScore),
    compositeScore,
    goodDays,
    goodDaysGain,
    weatherGain,
    totalRainMm,
    totalSnowCm,
    avgTmax,
    legs,
    interStopKm,
    totalLoopKm,
    totalDriveMin,
    maxOneWayKm,
    badge,
    mapsUrl: buildMapsRouteUrl(origin, stopItems.map((s) => s.dest)),
  };
}

/**
 * Generate the top diverse combined RV itineraries for the current filter settings.
 *
 * @param {object} params
 * @param {object} params.origin - Origin { name, lat, lon }
 * @param {Array}  params.evaluated - Destinations already filtered by maxKm/category with { dest, drive, scoredDays, bestWindow }
 * @param {number} params.tripDays - Trip duration in days (2..10)
 * @param {number[]} params.candidateStarts - Allowed start indices in the 10-day window
 * @param {number} params.maxDistanceKm - Active max one-way distance budget
 * @param {number} [params.limit=6] - Number of itineraries to return
 */
export function buildCombinedItineraries({
  origin,
  evaluated,
  tripDays,
  candidateStarts,
  maxDistanceKm,
  limit = 6,
}) {
  if (!evaluated || evaluated.length < 2 || tripDays < 2) return [];

  // Keep a focused pool of top ~24 weather performers + category leaders so search stays <15ms
  const byScore = [...evaluated].sort((a, b) => b.bestWindow.rankScore - a.bestWindow.rankScore);
  const poolMap = new Map();
  for (const item of byScore.slice(0, 20)) poolMap.set(item.dest.id, item);
  // Ensure top seaside, ski, and city picks are always represented for cross-vibe combos!
  for (const cat of ['seaside', 'ski', 'city']) {
    const catTop = byScore.filter((x) => x.dest.categories.includes(cat)).slice(0, 4);
    for (const item of catTop) poolMap.set(item.dest.id, item);
  }
  const pool = [...poolMap.values()];

  const maxHopKm = Math.max(125, Math.round(maxDistanceKm * 0.68));
  const maxLoopKm = Math.round(maxDistanceKm * 2.55);
  const minStay = tripDays >= 4 ? 2 : 1;

  // Precompute valid 2-stop allocations
  const twoSplits = [];
  for (let d1 = minStay; d1 <= tripDays - minStay; d1++) {
    twoSplits.push([d1, tripDays - d1]);
  }

  // Precompute inter-stop distances
  const legCache = new Map();
  const getLeg = (a, b) => {
    const key = `${a.dest.id}|${b.dest.id}`;
    if (!legCache.has(key)) legCache.set(key, estimateLeg(a.dest, b.dest));
    return legCache.get(key);
  };

  const candidates = [];

  // 1. Search all coherent 2-stop itineraries
  for (let i = 0; i < pool.length; i++) {
    for (let j = 0; j < pool.length; j++) {
      if (i === j) continue;
      const A = pool[i];
      const B = pool[j];
      const legAB = getLeg(A, B);
      if (legAB.km < 25 || legAB.km > maxHopKm) continue;
      const loopKm = A.drive.km + legAB.km + B.drive.km;
      if (loopKm > maxLoopKm) continue;

      let bestForPair = null;
      for (const startIdx of candidateStarts) {
        for (const alloc of twoSplits) {
          const result = evaluateSequence(origin, [A, B], alloc, startIdx);
          if (
            !bestForPair ||
            result.compositeScore > bestForPair.compositeScore ||
            (result.compositeScore === bestForPair.compositeScore && result.goodDays > bestForPair.goodDays)
          ) {
            bestForPair = result;
          }
        }
      }
      if (bestForPair) candidates.push(bestForPair);
    }
  }

  // 2. For full-week trips (>= 6 days), also evaluate coherent 3-stop grand loops!
  if (tripDays >= 6) {
    const threePool = pool.slice(0, 14);
    const threeSplits = [];
    for (let d1 = 2; d1 <= tripDays - 4; d1++) {
      for (let d2 = 2; d2 <= tripDays - d1 - 2; d2++) {
        const d3 = tripDays - d1 - d2;
        if (d3 >= 2) threeSplits.push([d1, d2, d3]);
      }
    }

    for (let i = 0; i < threePool.length; i++) {
      for (let j = 0; j < threePool.length; j++) {
        if (i === j) continue;
        const A = threePool[i];
        const B = threePool[j];
        const legAB = getLeg(A, B);
        if (legAB.km < 30 || legAB.km > maxHopKm) continue;

        for (let k = 0; k < threePool.length; k++) {
          if (k === i || k === j) continue;
          const C = threePool[k];
          const legBC = getLeg(B, C);
          if (legBC.km < 30 || legBC.km > maxHopKm) continue;
          // Ensure progressive loop (avoid jumping right back to A)
          const legAC = getLeg(A, C);
          if (legAC.km < 35) continue;

          const loopKm = A.drive.km + legAB.km + legBC.km + C.drive.km;
          if (loopKm > maxLoopKm * 1.1) continue;

          let bestForTriple = null;
          for (const startIdx of candidateStarts) {
            for (const alloc of threeSplits) {
              const result = evaluateSequence(origin, [A, B, C], alloc, startIdx);
              if (!bestForTriple || result.compositeScore > bestForTriple.compositeScore) {
                bestForTriple = result;
              }
            }
          }
          if (bestForTriple) candidates.push(bestForTriple);
        }
      }
    }
  }

  // Sort by composite score, then good days, then weather gain, then shorter loop
  candidates.sort((a, b) => {
    if (b.compositeScore !== a.compositeScore) return b.compositeScore - a.compositeScore;
    if (b.goodDays !== a.goodDays) return b.goodDays - a.goodDays;
    if (b.weatherGain !== a.weatherGain) return b.weatherGain - a.weatherGain;
    return a.totalLoopKm - b.totalLoopKm;
  });

  // Deduplicate unordered stop sets & enforce variety so the user gets diverse options
  const selected = [];
  const seenSets = new Set();
  const stopUsage = new Map();

  for (const cand of candidates) {
    const setKey = cand.stops.map((s) => s.dest.id).sort().join('|');
    if (seenSets.has(setKey)) continue;

    // Avoid repeating the same anchor destination too many times
    const overused = cand.stops.some((s) => (stopUsage.get(s.dest.id) || 0) >= 2);
    if (overused && selected.length < limit) continue;

    seenSets.add(setKey);
    for (const s of cand.stops) {
      stopUsage.set(s.dest.id, (stopUsage.get(s.dest.id) || 0) + 1);
    }
    selected.push(cand);
    if (selected.length >= limit) break;
  }

  // Guarantee at least one 3-stop loop in full-week results if a good one exists
  if (tripDays >= 6 && !selected.some((c) => c.stops.length === 3)) {
    const bestThree = candidates.find(
      (c) => c.stops.length === 3 && !seenSets.has(c.stops.map((s) => s.dest.id).sort().join('|'))
    );
    if (bestThree && selected.length >= limit) {
      selected[selected.length - 1] = bestThree;
    } else if (bestThree) {
      selected.push(bestThree);
    }
  }

  return selected;
}

/**
 * Helper to generate a single-sentence regional weather pulse across all destinations.
 */
export function buildWeatherPulse(evaluated) {
  if (!evaluated || !evaluated.length) return 'Waiting for 10-day forecast data…';

  const byRegion = {
    basque: evaluated.filter((e) => e.dest.corridor === 'basque-coast' || e.dest.corridor === 'cantabria-asturias'),
    med: evaluated.filter((e) => e.dest.corridor === 'catalonia-med' || e.dest.corridor === 'aragon-levante'),
    ski: evaluated.filter((e) => e.dest.categories.includes('ski')),
    inland: evaluated.filter((e) => e.dest.corridor === 'navarra-rioja' || e.dest.corridor === 'castile-center'),
  };

  const avg = (list, fn) => (list.length ? list.reduce((a, x) => a + fn(x), 0) / list.length : null);
  const parts = [];

  const northAvg = avg(byRegion.basque, (x) => x.bestWindow.avgScore);
  const northRain = avg(byRegion.basque, (x) => x.bestWindow.totalRainMm);
  if (northAvg !== null) {
    if (northRain <= 2) parts.push(`Cantabrian/Basque coast looks unusually dry (${Math.round(northRain)} mm avg)`);
    else if (northRain <= 10) parts.push(`North coast has mixed windows (${Math.round(northRain)} mm rain)`);
    else parts.push(`North coast is wet (${Math.round(northRain)} mm) — inland/south rain-shadow wins`);
  }

  const medTop = byRegion.med.sort((a, b) => b.bestWindow.avgScore - a.bestWindow.avgScore)[0];
  if (medTop) {
    parts.push(`Med/Levante warmest around ${medTop.dest.name} (${medTop.bestWindow.avgTmax}°C avg high)`);
  }

  const skiTop = byRegion.ski.sort((a, b) => b.bestWindow.avgScore - a.bestWindow.avgScore)[0];
  if (skiTop && skiTop.bestWindow.avgScore >= GOOD_DAY_THRESHOLD) {
    const snowNote = skiTop.bestWindow.totalSnowCm >= 2 ? `, +${skiTop.bestWindow.totalSnowCm} cm snow` : '';
    parts.push(`Best ski window: ${skiTop.dest.name} (${skiTop.bestWindow.avgScore}/100${snowNote})`);
  }

  return parts.join(' · ') || 'Live 10-day Open-Meteo forecasts loaded.';
}
