import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const weather = "https://api.open-meteo.com/v1/forecast";
const air = "https://air-quality-api.open-meteo.com/v1/air-quality";

// Bengaluru coordinates
const city = {
  latitude: 12.9716,
  longitude: 77.5946,
  timezone: "Asia/Kolkata",
};

// Live Map locations
const map = {
  latitude: "12.9763,12.9698,13.0354,12.9250,12.8452,13.0250",
  longitude: "77.5929,77.7500,77.5988,77.5938,77.6602,77.5400",
  timezone: city.timezone,
};

const pollutants =
  "us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone";

// API routes
const routes = new Map([
  [
    "/api/weather",
    [
      weather,
      {
        ...city,
        forecast_days: 7,
        current:
          "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,weather_code,wind_speed_10m,wind_direction_10m",
        hourly:
          "weather_code,temperature_2m,precipitation_probability,uv_index,wind_speed_10m,relative_humidity_2m",
        daily:
          "temperature_2m_max,temperature_2m_min,uv_index_max,precipitation_probability_max,sunrise,sunset",
      },
    ],
  ],

  [
    "/api/overview",
    [
      weather,
      {
        ...city,
        forecast_hours: 24,
        current:
          "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m",
        hourly:
          "temperature_2m,weather_code,uv_index,precipitation_probability",
      },
    ],
  ],

  [
    "/api/air-quality",
    [
      air,
      {
        ...city,
        forecast_hours: 24,
        current: pollutants,
        hourly: pollutants,
      },
    ],
  ],

  [
    "/api/map/weather",
    [
      weather,
      {
        ...map,
        current:
          "temperature_2m,relative_humidity_2m,wind_speed_10m",
      },
    ],
  ],

  [
    "/api/map/air",
    [
      air,
      {
        ...map,
        current: "pm2_5",
      },
    ],
  ],
]);

// Validate API responses
function valid(data, params) {
  const rows = Array.isArray(data) ? data : [data];

  if (rows.length !== String(params.latitude).split(",").length) {
    return false;
  }

  return rows.every((item) => {
    if (
      !item?.current?.time ||
      !params.current
        .split(",")
        .some((key) => Number.isFinite(item.current[key]))
    ) {
      return false;
    }

    for (const group of ["hourly", "daily"]) {
      if (!params[group]) continue;

      const series = item[group];

      if (!Array.isArray(series?.time) || !series.time.length) {
        return false;
      }

      if (
        !params[group].split(",").every(
          (key) =>
            Array.isArray(series[key]) &&
            series[key].length === series.time.length
        )
      ) {
        return false;
      }
    }

    return true;
  });
}

// Create backend server
export function createApi(request = fetch, now = Date.now) {
  const cache = new Map();
  const pending = new Map();

  async function get(path) {
    const cached = cache.get(path);

    if (cached && cached.expires > now()) {
      return cached.body;
    }

    if (pending.has(path)) {
      return pending.get(path);
    }

    const work = (async () => {
      const [endpoint, params] = routes.get(path);

      const response = await request(
        endpoint + "?" + new URLSearchParams(params),
        {
          signal: AbortSignal.timeout(9000),
          redirect: "error",
        }
      );

      if (!response.ok) {
        throw Error("Provider unavailable");
      }

      const body = await response.json();

      if (!valid(body, params)) {
        throw Error("Incomplete response");
      }

      // Cache data for up to five minutes
      const time = now();

      cache.set(path, {
        body,
        expires: time + 300000 - (time % 300000),
      });

      return body;
    })();

    pending.set(path, work);

    try {
      return await work;
    } finally {
      pending.delete(path);
    }
  }

  return createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });

      res.end(JSON.stringify(data));
    };

    try {
      if (req.method !== "GET") {
        res.setHeader("Allow", "GET");
        return send(405, { error: "Use GET" });
      }

      const path = req.url;

      // Backend health check
      if (path === "/api/health") {
        return send(200, {
          status: "ok",
          service: "Zephyra",
        });
      }

      if (!routes.has(path)) {
        return send(404, {
          error: "Unknown endpoint",
        });
      }

      send(200, await get(path));
    } catch (error) {
      const timedOut =
        error.name === "TimeoutError" ||
        error.name === "AbortError";

      console.warn("Forecast request failed:", error.message);

      send(timedOut ? 504 : 502, {
        error: timedOut ? "Provider timed out" : "Data unavailable",
      });
    }
  });
}

// Start server
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const server = createApi();

  server.on("error", (error) => {
    console.error(
      error.code === "EADDRINUSE"
        ? "Port 4000 is already in use."
        : error.message
    );

    process.exitCode = 1;
  });

  server.listen(4000, "127.0.0.1", () => {
    console.log("Zephyra API running at http://127.0.0.1:4000/api/health");
  });
}