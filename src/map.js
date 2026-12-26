/**
 * Lightweight Geo-Projected SVG Map of Iberia & SW France
 * Zero external tile dependencies — works offline, on GitHub Pages, and inside previews.
 */

const BOUNDS = {
  minLon: -8.2,
  maxLon: 4.1,
  minLat: 38.8,
  maxLat: 46.8,
};

const SVG_W = 640;
const SVG_H = 440;

// Equirectangular projection corrected at mid-latitude (42.8°N)
const COS_MID = Math.cos((42.8 * Math.PI) / 180);

export function project(lat, lon) {
  const xNorm = (lon - BOUNDS.minLon) / (BOUNDS.maxLon - BOUNDS.minLon);
  const yNorm = (BOUNDS.maxLat - lat) / (BOUNDS.maxLat - BOUNDS.minLat);
  return {
    x: Math.round(xNorm * SVG_W * 10) / 10,
    y: Math.round(yNorm * SVG_H * 10) / 10,
  };
}

/**
 * Convert a radius in km (accounting for ~1.24 road factor -> straight-line radius)
 * into SVG rx / ry ellipse radii at the origin latitude.
 */
function kmToSvgRadii(roadKm, lat) {
  const straightKm = roadKm / 1.24;
  const degLat = straightKm / 111.32;
  const degLon = straightKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  const rx = (degLon / (BOUNDS.maxLon - BOUNDS.minLon)) * SVG_W;
  const ry = (degLat / (BOUNDS.maxLat - BOUNDS.minLat)) * SVG_H;
  return { rx: Math.round(rx * 10) / 10, ry: Math.round(ry * 10) / 10 };
}

function pointsToPath(coords, close = false) {
  return (
    coords
      .map(([lat, lon], i) => {
        const p = project(lat, lon);
        return `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`;
      })
      .join(' ') + (close ? ' Z' : '')
  );
}

// Simplified accurate coastline polygons (Iberia + SW France land mass + Pyrenees spine)
const LAND_COAST = [
  [46.9, -2.1], [46.5, -1.8], [46.15, -1.18], [45.6, -1.15], [44.65, -1.25],
  [43.65, -1.45], [43.38, -1.78], [43.32, -2.0], [43.42, -2.7], [43.38, -3.2],
  [43.47, -3.8], [43.4, -4.4], [43.46, -5.05], [43.55, -5.68], [43.55, -7.05],
  [43.75, -7.85], [43.35, -8.45], [42.0, -8.9], [38.7, -8.9], [38.7, -0.35],
  [39.47, -0.33], [39.95, 0.02], [40.36, 0.42], [40.72, 0.85], [41.12, 1.25],
  [41.38, 2.18], [41.9, 3.18], [42.43, 3.16], [42.8, 3.04], [43.15, 3.15],
  [43.45, 3.9], [43.7, 4.3], [46.9, 4.3],
];

const PYRENEES_RIDGE = [
  [43.28, -1.65], [42.98, -0.75], [42.8, -0.4], [42.75, 0.2],
  [42.68, 0.95], [42.54, 1.65], [42.42, 2.5], [42.45, 3.12],
];

const BORDER_LINE = [
  [43.35, -1.78], [43.05, -1.2], [42.95, -0.75], [42.78, -0.35],
  [42.72, 0.3], [42.82, 0.72], [42.6, 1.45], [42.45, 1.75], [42.44, 3.13],
];

function scoreColor(score, inRange) {
  if (!inRange) return 'var(--map-dim-dot)';
  if (score >= 82) return '#10b981';
  if (score >= 70) return '#0d9488';
  if (score >= 55) return '#f59e0b';
  return '#ef4444';
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render the interactive weather & route map as an SVG string.
 */
export function renderWeatherMap({
  origin,
  allEvaluated,
  maxDistanceKm,
  selectedDestId,
  selectedItinerary,
  favoriteIds = new Set(),
}) {
  const originPt = project(origin.lat, origin.lon);
  const rings = [150, 350, 600].map((km) => ({
    km,
    ...kmToSvgRadii(km, origin.lat),
    active: km <= maxDistanceKm + 5,
  }));

  // Dynamic zoom viewBox centered on origin when maxDistanceKm is compact,
  // so 150 km and 350 km clusters fill the radar cleanly with readable labels.
  let vbX = 0;
  let vbY = 0;
  let vbW = SVG_W;
  let vbH = SVG_H;
  if (maxDistanceKm <= 200) {
    const r = kmToSvgRadii(220, origin.lat);
    vbW = Math.min(SVG_W, Math.max(250, r.rx * 2.5));
    vbH = (vbW * SVG_H) / SVG_W;
    vbX = Math.max(0, Math.min(SVG_W - vbW, originPt.x - vbW / 2));
    vbY = Math.max(0, Math.min(SVG_H - vbH, originPt.y - vbH / 2));
  } else if (maxDistanceKm <= 380) {
    const r = kmToSvgRadii(390, origin.lat);
    vbW = Math.min(SVG_W, Math.max(400, r.rx * 2.25));
    vbH = (vbW * SVG_H) / SVG_W;
    vbX = Math.max(0, Math.min(SVG_W - vbW, originPt.x - vbW / 2));
    vbY = Math.max(0, Math.min(SVG_H - vbH, originPt.y - vbH / 2));
  }
  const zoomScale = vbW / SVG_W;

  const routeStopIds = new Set(selectedItinerary ? selectedItinerary.stops.map((s) => s.dest.id) : []);

  // Build route arcs if an itinerary is highlighted
  let routeSvg = '';
  if (selectedItinerary && selectedItinerary.stops.length > 0) {
    const pts = [
      originPt,
      ...selectedItinerary.stops.map((s) => project(s.dest.lat, s.dest.lon)),
      originPt,
    ];
    const segments = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      // Gentle curve offset perpendicular to leg
      const cx = mx - dy * 0.12;
      const cy = my + dx * 0.12;
      const isReturn = i === pts.length - 2;
      segments.push(
        `<path d="M${a.x},${a.y} Q${cx.toFixed(1)},${cy.toFixed(1)} ${b.x},${b.y}" class="map-route-arc ${
          isReturn ? 'is-return' : ''
        }" style="stroke-width:${(isReturn ? 1.8 : 2.6) * zoomScale}" />`
      );
    }
    const stopBadges = selectedItinerary.stops
      .map((s, idx) => {
        const p = project(s.dest.lat, s.dest.lon);
        const br = (9.5 * zoomScale).toFixed(1);
        const fs = (9.5 * zoomScale).toFixed(1);
        return `
          <g class="map-stop-badge" transform="translate(${p.x},${p.y})">
            <circle r="${br}" fill="var(--pri)" stroke="#fff" stroke-width="${(1.8 * zoomScale).toFixed(1)}" />
            <text y="${(3.2 * zoomScale).toFixed(1)}" text-anchor="middle" fill="#fff" font-size="${fs}" font-weight="700">${idx + 1}</text>
          </g>
        `;
      })
      .join('');
    routeSvg = `<g class="map-route-layer">${segments.join('')}${stopBadges}</g>`;
  }

  // Sort dots so in-range and higher-score dots draw on top
  const sortedDots = [...allEvaluated].sort((a, b) => {
    const aIn = a.drive.km <= maxDistanceKm ? 1 : 0;
    const bIn = b.drive.km <= maxDistanceKm ? 1 : 0;
    if (aIn !== bIn) return aIn - bIn;
    return a.bestWindow.avgScore - b.bestWindow.avgScore;
  });

  // Track placed label boxes to prevent overlapping city labels
  const placedLabels = [];
  const labelW = 68 * zoomScale;
  const labelH = 12 * zoomScale;
  const canPlaceLabel = (x, y) => {
    for (const box of placedLabels) {
      if (Math.abs(box.x - x) < labelW && Math.abs(box.y - y) < labelH) return false;
    }
    placedLabels.push({ x, y });
    return true;
  };

  const dotsSvg = sortedDots
    .map((item) => {
      const p = project(item.dest.lat, item.dest.lon);
      const inRange = item.drive.km <= maxDistanceKm && item.matchesFilter;
      const isSelected = item.dest.id === selectedDestId || routeStopIds.has(item.dest.id);
      const isSki = item.dest.categories.includes('ski');
      const isSea = item.dest.isSeaside;
      const color = scoreColor(item.bestWindow.avgScore, inRange);
      const r = (isSelected ? 7.2 : inRange ? 5.2 : 3.4) * zoomScale;

      let shape = `<circle r="${r.toFixed(1)}" fill="${color}" stroke="${isSelected ? '#ffffff' : 'var(--map-stroke)'}" stroke-width="${(
        (isSelected ? 2.1 : 1.1) * zoomScale
      ).toFixed(1)}" />`;
      if (isSki) {
        const s = (r + 1.2 * zoomScale).toFixed(1);
        shape = `<polygon points="0,-${s} ${s},0 0,${s} -${s},0" fill="${color}" stroke="${
          isSelected ? '#ffffff' : 'var(--map-stroke)'
        }" stroke-width="${((isSelected ? 2 : 1.1) * zoomScale).toFixed(1)}" />`;
      }

      const isFav = favoriteIds.has(item.dest.id);
      const seaRing =
        isSea && inRange
          ? `<circle r="${(r + 2.4 * zoomScale).toFixed(1)}" fill="none" stroke="var(--c-sea)" stroke-width="${(
              1.15 * zoomScale
            ).toFixed(1)}" opacity="0.72" />`
          : '';
      const favRing = isFav
        ? `<circle r="${(r + 4.0 * zoomScale).toFixed(1)}" fill="none" stroke="#eab308" stroke-width="${(
            1.45 * zoomScale
          ).toFixed(1)}" stroke-dasharray="${(2.4 * zoomScale).toFixed(1)} ${(1.6 * zoomScale).toFixed(1)}" />`
        : '';

      const wantsLabel = isSelected || isFav || (inRange && item.rankInView && item.rankInView <= 6);
      const showLabel = wantsLabel && (isSelected || canPlaceLabel(p.x, p.y));
      const labelFs = ((isSelected ? 10.2 : 9.2) * zoomScale).toFixed(1);
      const labelSvg = showLabel
        ? `<text x="${(r + 4.5 * zoomScale).toFixed(1)}" y="${(3.2 * zoomScale).toFixed(1)}" style="font-size:${labelFs}px;stroke-width:${(
            2.8 * zoomScale
          ).toFixed(1)}px" class="map-city-label ${isSelected ? 'is-selected' : ''}">${isFav ? '★ ' : ''}${escapeXml(
            item.dest.name.split(' &')[0]
          )} ${item.bestWindow.avgScore}</text>`
        : '';

      return `
        <g class="map-dot ${inRange ? 'in-range' : 'out-range'} ${isSelected ? 'is-selected' : ''}"
           data-dest-id="${escapeXml(item.dest.id)}"
           transform="translate(${p.x},${p.y})"
           tabindex="0"
           role="button"
           aria-label="${escapeXml(item.dest.name)}: score ${item.bestWindow.avgScore}, ${item.drive.km} km">
          <title>${isFav ? '★ ' : ''}${escapeXml(item.dest.name)} (${item.drive.km} km) — Score ${item.bestWindow.avgScore}/100 · ${
        item.bestWindow.goodDays
      }/${item.bestWindow.tripDays} good days · ${item.bestWindow.avgTmax}°C</title>
          ${favRing}
          ${seaRing}
          ${shape}
          ${labelSvg}
        </g>
      `;
    })
    .join('');

  // Sea labels for instant geographic orientation
  const biscay = project(44.4, -3.1);
  const med = project(40.1, 2.5);

  return `
    <svg viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" class="weather-map-svg" role="img" aria-label="10-day RV weather map from ${escapeXml(
    origin.name
  )}">
      <rect width="${SVG_W}" height="${SVG_H}" class="map-ocean" />
      <path d="${pointsToPath(LAND_COAST, true)}" class="map-land" style="stroke-width:${(1.1 * zoomScale).toFixed(1)}" />
      <path d="${pointsToPath(PYRENEES_RIDGE, false)}" class="map-pyrenees" style="stroke-width:${(3.8 * zoomScale).toFixed(1)}" />
      <path d="${pointsToPath(BORDER_LINE, false)}" class="map-border" style="stroke-width:${(0.9 * zoomScale).toFixed(1)}" />

      <text x="${biscay.x}" y="${biscay.y}" class="map-sea-label" style="font-size:${(8.5 * zoomScale).toFixed(1)}px">BAY OF BISCAY</text>
      <text x="${med.x}" y="${med.y}" class="map-sea-label" style="font-size:${(8.5 * zoomScale).toFixed(1)}px">MEDITERRANEAN</text>

      <!-- Concentric 150 / 350 / 600 km distance rings -->
      ${rings
        .map(
          (ring) => `
          <ellipse cx="${originPt.x}" cy="${originPt.y}" rx="${ring.rx}" ry="${ring.ry}"
            class="map-ring ${ring.active ? 'is-active' : ''}" style="stroke-width:${(
            (ring.active ? 1.15 : 0.85) * zoomScale
          ).toFixed(1)}" />
          <text x="${originPt.x}" y="${Math.max(vbY + 12 * zoomScale, originPt.y - ring.ry + 11 * zoomScale)}" text-anchor="middle"
            class="map-ring-label ${ring.active ? 'is-active' : ''}" style="font-size:${(8.8 * zoomScale).toFixed(1)}px">${ring.km} km</text>
        `
        )
        .join('')}

      ${routeSvg}
      ${dotsSvg}

      <!-- Origin Home Marker -->
      <g class="map-origin" transform="translate(${originPt.x},${originPt.y})">
        <circle r="${(8.5 * zoomScale).toFixed(1)}" fill="var(--c-origin)" opacity="0.22" />
        <circle r="${(4.6 * zoomScale).toFixed(1)}" fill="var(--c-origin)" stroke="#fff" stroke-width="${(1.8 * zoomScale).toFixed(1)}" />
        <text x="${(7 * zoomScale).toFixed(1)}" y="${(-6 * zoomScale).toFixed(1)}" class="map-origin-label" style="font-size:${(
    10 * zoomScale
  ).toFixed(1)}px">${escapeXml(origin.name)}</text>
      </g>
    </svg>
  `;
}
