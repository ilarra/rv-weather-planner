import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESTINATIONS } from '../src/destinations.js';
import { fetchLiveForecasts } from '../src/weather.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.join(__dirname, '..', 'src', 'snapshot.json');

console.log(`Fetching 10-day Open-Meteo snapshot for ${DESTINATIONS.length} RV destinations...`);
const payload = await fetchLiveForecasts(DESTINATIONS);
payload.source = 'snapshot';

const count = Object.keys(payload.forecasts).length;
if (count !== DESTINATIONS.length) {
  throw new Error(`Expected ${DESTINATIONS.length} forecasts, received ${count}`);
}

await fs.writeFile(outPath, JSON.stringify(payload), 'utf8');
console.log(`Saved snapshot for ${count} destinations (${payload.fetchedAt}) -> ${outPath}`);
