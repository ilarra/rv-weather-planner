import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const srcDir = path.join(rootDir, 'src');

/**
 * Strip ES module import/export statements to produce a single clean IIFE bundle
 * with zero external dependencies so index.html works identically over file://,
 * GitHub Pages, or embedded previews.
 */
function stripModuleSyntax(code) {
  return code
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s+(?=(const|let|var|function|async\s+function|class)\b)/gm, '');
}

const filesInOrder = [
  'destinations.js',
  'scoring.js',
  'itinerary.js',
  'weather.js',
  'favorites.js',
  'map.js',
  'app.js',
];

const [css, snapshotRaw, ...jsSources] = await Promise.all([
  fs.readFile(path.join(srcDir, 'styles.css'), 'utf8'),
  fs.readFile(path.join(srcDir, 'snapshot.json'), 'utf8'),
  ...filesInOrder.map((f) => fs.readFile(path.join(srcDir, f), 'utf8')),
]);

const combinedJs = jsSources
  .map((src, i) => `// --- ${filesInOrder[i]} ---\n${stripModuleSyntax(src)}`)
  .join('\n\n');

// Escape closing script tags inside JSON safely
const safeSnapshot = snapshotRaw.replace(/<\/script/gi, '<\\/script');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>RV Sun, Sea &amp; Ski Planner — 10-Day Weather &amp; Itinerary Optimizer</title>
<meta name="description" content="10-day RV travel weather optimizer: ranks 54 seaside, city, ski, and nature destinations across 150 km weekend to 600 km week clusters and builds multi-stop weather-chasing itineraries." />
<meta property="og:title" content="RV Sun, Sea &amp; Ski Planner — 10-Day Weather &amp; Itineraries" />
<meta property="og:description" content="Find the sunniest RV destinations, seaside escapes, ski windows, and combined multi-stop itineraries for the next 10 days." />
<meta property="og:type" content="website" />
<meta name="theme-color" content="#0f766e" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='16' fill='%230f766e'/%3E%3Ccircle cx='46' cy='18' r='8' fill='%23fbbf24'/%3E%3Cpath d='M10 42h44v4a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4v-4zm4-14h24l8 8v6H14V28z' fill='%23fff'/%3E%3Ccircle cx='21' cy='49' r='5' fill='%2310202b' stroke='%23fff' stroke-width='2'/%3E%3Ccircle cx='43' cy='49' r='5' fill='%2310202b' stroke='%23fff' stroke-width='2'/%3E%3C/svg%3E" />
<style>
${css}
</style>
</head>
<body>
<div id="app"></div>
<script>
(() => {
'use strict';
const EMBEDDED_SNAPSHOT = ${safeSnapshot};
${combinedJs}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => initApp(EMBEDDED_SNAPSHOT));
} else {
  initApp(EMBEDDED_SNAPSHOT);
}
})();
</script>
</body>
</html>
`;

const outPath = path.join(rootDir, 'index.html');
await fs.writeFile(outPath, html, 'utf8');
console.log(`Built self-contained ${outPath} (${Math.round(html.length / 1024)} KB)`);
