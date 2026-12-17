# Zephyra

Zephyra displays weather, air quality, activity recommendations, a live map, and forecast flags for the selected location. Open **Settings** from the sidebar to change language, temperature units, or location. Preferences are stored in the current browser.

## Run locally

```sh
npm ci
npm run dev
```

## Build and preview

```sh
npm run lint
npm run build
npm run preview
```

Deploy the generated `dist/` directory to a static HTTPS host. Configure the host to serve `index.html` for app routes such as `/weather` and `/settings`. HTTPS is required for browser location detection outside localhost.

## Data

Weather and modeled US AQI come from [Open-Meteo](https://open-meteo.com/). The Air Quality page links to the official [Indian National AQI dashboard](https://app.cpcbccr.com/AQIIndia?frmapp=yes) for station readings. Safety Watch evaluates forecast conditions and links to the [IMD district warning map](https://mausam.imd.gov.in/responsive/districtWiseWarningGIS.php). Connecting its authenticated district-warning feed would require a server-side integration that keeps the API key private.

The six dashboard routes and Settings load on demand. Interface translations live in `src/i18n/messages.js`.
