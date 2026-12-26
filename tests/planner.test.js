import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DESTINATIONS,
  DEFAULT_ORIGIN,
  estimateDrive,
  getDistanceCluster,
} from '../src/destinations.js';
import {
  scoreTravelDay,
  scoreSkiDay,
  scoreDestinationDays,
  resolveUpcomingWeekend,
  getCandidateStartIndices,
  findBestWindow,
} from '../src/scoring.js';
import { buildCombinedItineraries } from '../src/itinerary.js';
import {
  DEFAULT_FAVORITES,
  loadWatchlistPrefs,
  saveWatchlistPrefs,
  toggleFavoriteId,
  computeAndUpdateTrends,
  getWatchlistVerdict,
  buildWatchlistUrl,
  parseViewStateFromSearch,
} from '../src/favorites.js';

function makeDay(overrides = {}) {
  return {
    date: '2026-12-26',
    weatherCode: 0,
    tmax: 20,
    tmin: 10,
    precipSum: 0,
    precipProb: 5,
    snowfallSum: 0,
    sunshineSec: 30000,
    daylightSec: 33000,
    windMax: 12,
    ...overrides,
  };
}

test('catalog covers all three distance clusters and all key categories', () => {
  assert.ok(DESTINATIONS.length >= 50, `Expected >= 50 destinations, got ${DESTINATIONS.length}`);
  const clusters = { quick: 0, mid: 0, week: 0 };
  let seaside = 0;
  let ski = 0;
  let city = 0;
  for (const d of DESTINATIONS) {
    const drive = estimateDrive(DEFAULT_ORIGIN, d);
    clusters[getDistanceCluster(drive.km)]++;
    if (d.isSeaside) seaside++;
    if (d.categories.includes('ski')) ski++;
    if (d.categories.includes('city')) city++;
    assert.ok(drive.km <= 600, `${d.name} exceeds 600 km (${drive.km} km)`);
  }
  assert.ok(clusters.quick >= 15, `Quick cluster <=150km should have >=15 places, got ${clusters.quick}`);
  assert.ok(clusters.mid >= 15, `Mid cluster 151-350km should have >=15 places, got ${clusters.mid}`);
  assert.ok(clusters.week >= 15, `Week cluster 351-600km should have >=15 places, got ${clusters.week}`);
  assert.ok(seaside >= 20, 'Should have rich seaside coverage');
  assert.ok(ski >= 8, 'Should have multiple ski stations');
  assert.ok(city >= 20, 'Should have rich city coverage');
});

test('seaside bonus boosts pleasant coastal days but NOT stormy/wet days', () => {
  const coast = DESTINATIONS.find((d) => d.id === 'donostia');
  const inland = DESTINATIONS.find((d) => d.id === 'bilbao');

  const sunnyMild = makeDay({ tmax: 14, tmin: 7, precipSum: 0, precipProb: 10, windMax: 14 });
  const coastSunny = scoreTravelDay(sunnyMild, coast, { seasideBonus: 8 });
  const inlandSunny = scoreTravelDay(sunnyMild, inland, { seasideBonus: 8 });
  assert.equal(coastSunny.seasideBonus, 8);
  assert.equal(inlandSunny.seasideBonus, 0);
  assert.ok(coastSunny.score > inlandSunny.score, 'Seaside should outscore inland on identical pleasant day');

  const stormy = makeDay({ weatherCode: 65, precipSum: 14, precipProb: 90, windMax: 52, tmax: 12 });
  const coastStorm = scoreTravelDay(stormy, coast, { seasideBonus: 8 });
  assert.equal(coastStorm.seasideBonus, 0, 'Seaside bonus must not apply during storm/heavy rain');
  assert.equal(coastStorm.isGoodDay, false);
});

test('ski scoring rewards cold sunny/snowy days and penalizes rain on slopes & wind-hold gusts', () => {
  const lpsm = DESTINATIONS.find((d) => d.id === 'pierre-saint-martin');
  const bluebirdPowder = makeDay({
    date: '2026-12-28',
    weatherCode: 0,
    tmax: 2,
    tmin: -5,
    precipSum: 0,
    snowfallSum: 0,
    windMax: 18,
  });
  const goodSki = scoreSkiDay(bluebirdPowder, lpsm, { recentSnowCm: 15 });
  assert.ok(goodSki.score >= 85, `Expected bluebird powder >= 85, got ${goodSki.score}`);
  assert.equal(goodSki.isGoodDay, true);

  const windHold = scoreSkiDay(makeDay({ date: '2026-12-28', tmax: 1, tmin: -4, windMax: 68 }), lpsm, {
    recentSnowCm: 10,
  });
  assert.ok(windHold.score < goodSki.score - 20);
  assert.ok(windHold.flags.includes('Lift wind-hold risk'));

  const rainyWarm = scoreSkiDay(
    makeDay({ date: '2026-12-28', weatherCode: 63, tmax: 7, tmin: 3, precipSum: 10, snowfallSum: 0, sunshineSec: 1000 }),
    lpsm,
    { recentSnowCm: 0 }
  );
  assert.equal(rainyWarm.isGoodDay, false);
  assert.ok(rainyWarm.flags.includes('Rain on slopes'));
});

test('candidate start indices respect weekend and midweek modes', () => {
  // 2026-12-26 is Saturday, 27 Sun, 28 Mon, 29 Tue, 30 Wed, 31 Thu, 01 Fri, 02 Sat, 03 Sun, 04 Mon
  const dates = [
    '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30',
    '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04',
  ];
  const wknd = getCandidateStartIndices(dates, 2, 'weekend');
  assert.deepEqual(wknd, [0, 7]); // Sat-Sun windows

  const mid = getCandidateStartIndices(dates, 3, 'midweek');
  assert.ok(mid.every((i) => i >= 2 && i <= 4), `Midweek 3-day starts should fall Mon–Fri, got ${mid}`);
});

test('resolveUpcomingWeekend locks exact upcoming weekend dates and trip length for any day of week', () => {
  // Starting Saturday Dec 26 -> Sat 26–Sun 27 (2 days)
  const satStart = [
    '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30',
    '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04',
  ];
  assert.deepEqual(resolveUpcomingWeekend(satStart), {
    startIdx: 0,
    tripDays: 2,
    startDate: '2026-12-26',
    endDate: '2026-12-27',
  });
  assert.deepEqual(getCandidateStartIndices(satStart, 2, 'upcoming-weekend'), [0]);

  // Starting Tuesday Dec 29 -> Fri Jan 1–Sun Jan 3 (3 days)
  const tueStart = [
    '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02',
    '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07',
  ];
  assert.deepEqual(resolveUpcomingWeekend(tueStart), {
    startIdx: 3,
    tripDays: 3,
    startDate: '2027-01-01',
    endDate: '2027-01-03',
  });
  assert.deepEqual(getCandidateStartIndices(tueStart, 3, 'upcoming-weekend'), [3]);

  // Starting Friday Jan 1 -> Fri Jan 1–Sun Jan 3 (3 days)
  const friStart = tueStart.slice(3);
  assert.deepEqual(resolveUpcomingWeekend(friStart), {
    startIdx: 0,
    tripDays: 3,
    startDate: '2027-01-01',
    endDate: '2027-01-03',
  });

  // Starting Sunday Dec 27 -> skips today's ending Sunday, picks next Fri Jan 1–Sun Jan 3 (3 days)
  const sunStart = satStart.slice(1);
  assert.deepEqual(resolveUpcomingWeekend(sunStart), {
    startIdx: 5,
    tripDays: 3,
    startDate: '2027-01-01',
    endDate: '2027-01-03',
  });
});

test('combined itinerary optimizer chases dry weather across complementary stops', () => {
  // Synthetic 6-day forecast:
  // Stop A (Panticosa Ski): sunny cold days 0-2, stormy rain/wind days 3-5
  // Stop B (Peñíscola Seaside): rainy days 0-2, sunny warm 19C days 3-5
  const dates = ['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
  const panticosa = DESTINATIONS.find((d) => d.id === 'formigal-panticosa');
  const peniscola = DESTINATIONS.find((d) => d.id === 'peniscola');
  const zaragoza = DESTINATIONS.find((d) => d.id === 'zaragoza');

  const panticosaDays = dates.map((date, idx) =>
    idx < 3
      ? makeDay({ date, tmax: 3, tmin: -4, snowfallSum: idx === 0 ? 8 : 0, windMax: 15, sunshineSec: 29000 })
      : makeDay({ date, weatherCode: 65, tmax: 6, tmin: 2, precipSum: 18, windMax: 65, sunshineSec: 2000 })
  );
  const peniscolaDays = dates.map((date, idx) =>
    idx < 3
      ? makeDay({ date, weatherCode: 63, tmax: 13, tmin: 8, precipSum: 14, precipProb: 85, sunshineSec: 3000 })
      : makeDay({ date, weatherCode: 0, tmax: 19, tmin: 10, precipSum: 0, precipProb: 5, windMax: 10, sunshineSec: 31000 })
  );
  const zaragozaDays = dates.map((date) =>
    makeDay({ date, weatherCode: 2, tmax: 12, tmin: 4, precipSum: 1.5, windMax: 28, sunshineSec: 18000 })
  );

  const evalItem = (dest, rawDays) => {
    const scoredDays = scoreDestinationDays(dest, rawDays, { seasideBonus: 8 });
    return {
      dest,
      drive: estimateDrive(DEFAULT_ORIGIN, dest),
      scoredDays,
      bestWindow: findBestWindow(scoredDays, 6, [0]),
    };
  };

  const evaluated = [
    evalItem(panticosa, panticosaDays),
    evalItem(peniscola, peniscolaDays),
    evalItem(zaragoza, zaragozaDays),
  ];

  const itineraries = buildCombinedItineraries({
    origin: DEFAULT_ORIGIN,
    evaluated,
    tripDays: 6,
    candidateStarts: [0],
    maxDistanceKm: 600,
    limit: 4,
  });

  assert.ok(itineraries.length >= 1, 'Should build at least one combined itinerary');
  const top = itineraries[0];
  assert.equal(top.stops[0].dest.id, 'formigal-panticosa', 'Should start at Panticosa while ski weather is great');
  assert.equal(top.stops[1].dest.id, 'peniscola', 'Should move to Peñíscola when coast turns sunny');
  assert.equal(top.stops[0].daysCount, 3);
  assert.equal(top.stops[1].daysCount, 3);
  assert.equal(top.goodDays, 6, 'Combined itinerary should achieve 6/6 good days!');
  assert.ok(top.weatherGain > 15, `Expected huge weather gain > 15 pts, got ${top.weatherGain}`);
  assert.equal(top.badge.label, 'Ski + Seaside');
});

test('favorites persistence, URL ?fav= override, clearing, and refresh trend deltas work', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  const validIds = new Set(DESTINATIONS.map((d) => d.id));

  // 1. First visit seeds starter favorites
  const initial = loadWatchlistPrefs(validIds, storage, '');
  assert.deepEqual(initial.ids, DEFAULT_FAVORITES);
  assert.equal(initial.refreshMinutes, 30);

  // 2. User clears all favorites and changes refresh interval — never re-seeds!
  saveWatchlistPrefs({ ids: [], refreshMinutes: 15 }, storage);
  const afterClear = loadWatchlistPrefs(validIds, storage, '');
  assert.deepEqual(afterClear.ids, []);
  assert.equal(afterClear.refreshMinutes, 15);

  // 3. Toggle add & remove
  const added = toggleFavoriteId([], 'zarautz-getaria');
  assert.deepEqual(added, ['zarautz-getaria']);
  assert.deepEqual(toggleFavoriteId(added, 'zarautz-getaria'), []);

  // 4. URL ?fav= overrides storage and ignores invalid IDs
  const fromUrl = loadWatchlistPrefs(validIds, storage, '?fav=valencia,bogus-id,llanes');
  assert.deepEqual(fromUrl.ids, ['valencia', 'llanes']);
  assert.equal(
    buildWatchlistUrl('https://ilarra.github.io/rv-weather-planner/', ['valencia', 'llanes']),
    'https://ilarra.github.io/rv-weather-planner/?fav=valencia%2Cllanes'
  );
  const fullUrl = buildWatchlistUrl('https://ilarra.github.io/rv-weather-planner/', ['valencia'], {
    originId: 'donostia',
    maxDistanceKm: 600,
    tripDays: 7,
    windowMode: 'weekend',
    categoryFilter: 'seaside',
    seasideBonus: 14,
  });
  const parsedView = parseViewStateFromSearch(new URL(fullUrl).search);
  assert.deepEqual(parsedView, {
    originId: 'donostia',
    maxDistanceKm: 600,
    tripDays: 7,
    windowMode: 'weekend',
    categoryFilter: 'seaside',
    seasideBonus: 14,
  });

  // 5. Score trend tracking across refreshes
  const run1 = [{ dest: { id: 'valencia' }, bestWindow: { avgScore: 86, goodDays: 3 } }];
  const t1 = computeAndUpdateTrends(run1, '2026-12-26T08:00:00Z', storage);
  assert.equal(t1.valencia.deltaScore, 0);

  const run2 = [{ dest: { id: 'valencia' }, bestWindow: { avgScore: 92, goodDays: 3 } }];
  const t2 = computeAndUpdateTrends(run2, '2026-12-26T08:30:00Z', storage);
  assert.equal(t2.valencia.deltaScore, 6);

  // Same timestamp retains last delta
  const t2Repeat = computeAndUpdateTrends(run2, '2026-12-26T08:30:00Z', storage);
  assert.equal(t2Repeat.valencia.deltaScore, 6);

  // Verdict thresholds
  assert.equal(getWatchlistVerdict({ avgScore: 90, goodDays: 3, tripDays: 3 }, 7).tone, 'good');
  assert.equal(getWatchlistVerdict({ avgScore: 45, goodDays: 0, tripDays: 3 }, 0).tone, 'poor');
});
