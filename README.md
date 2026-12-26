# RV Sun, Sea & Ski Planner

Zero-backend 10-day RV weather optimizer & multi-stop itinerary planner, defaulting to **Oñati** (with quick origin switching) across **54 curated RV-friendly destinations** spanning Basque Coast, Cantabria, Asturias, Navarra, La Rioja, Aragón, Pyrenees & Cantabrian ski resorts, Landes/Aquitaine, Castile, and the Mediterranean coast.

## Features
- **Live 10-day Open-Meteo forecasts** fetched in 2 fast CORS batch requests (with 30-min browser cache and embedded instant-first-paint snapshot).
- **Distance Clusters tailored to trip length**:
  - **Quick Escape (`≤ 150 km`)** — Weekend or 2–3 midweek days
  - **Mid-Range Break (`151–350 km`)** — 3–5 day long weekends
  - **Full Week (`351–600 km`)** — 5–10 day sun or snow chases
- **RV-specific Weather Scoring**:
  - Travel destinations: Dryness (40%) + Temperature comfort (30%) + Sunshine (20%) + 7 m RV wind comfort (10%) + **configurable Seaside Bonus** (`+8` default on pleasant coastal days).
  - Ski resorts: Snow/winter cold (35%) + Visibility (30%) + Lift wind-hold safety at `60 km/h` (25%) + RV mountain overnight access (10%).
- **Combined Multi-Stop Itinerary Optimizer**: Dynamically splits 2–10 day windows across 2–3 geographically coherent stops (including **Ski + Seaside**, **City + Coast**, **Coastal Hop**, and **Weather Chaser** combos) with Google Maps multi-stop route links.
- **Favorite Watchlist & Auto-Refresh**: Star any destination to track its 10-day outlook across distance clusters, automatically refresh forecasts on a configurable interval (`15m` / `30m` / `1h` / `3h` + tab-focus check), see score trends (`↑` / `↓`) vs. the previous check, and share/bookmark watchlists via `?fav=...` URLs.
- **Interactive Geo SVG Radar Map**, **10-Day Heatmap Matrix**, **7 m RV Parking & Park4Night links**, and **Stay Close vs. Drive Farther** cluster board.

## Commands
```bash
npm test       # Run unit tests for scoring, clustering, and itinerary optimizer
npm run snapshot  # Refresh embedded Open-Meteo 10-day snapshot
npm run build  # Assemble self-contained zero-dependency index.html
```
