import { useEffect, useState } from 'react'

import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  Legend
} from 'recharts'

import Sidebar from '../components/Sidebar'
import { airFetch } from '../services/airFetch'

import {
  useLanguage
} from '../i18n/useLanguage'

import {
  usePreferences,
  temperatureValue
} from '../preferences/usePreferences'

import {
  localDateTime
} from '../services/location'

import {
  environmentScore
} from '../services/environmentScore'

// ========================================
// COMPARISON CITIES
// ========================================

const cities = [
  ['Mumbai', 19.076, 72.8777],
  ['Bengaluru', 12.9716, 77.5946],
  ['Delhi', 28.6139, 77.209],
  ['Chennai', 13.0827, 80.2707],
  ['Kochi', 9.9312, 76.2673]
]

// ========================================
// ANALYTICS METRICS
// ========================================

const metrics = [
  'Temperature',
  'Humidity',
  'Peak US AQI',
  'Environmental score'
]

const finite = Number.isFinite

const round = n =>
  Math.round(n * 100) / 100

const mean = xs =>
  xs.length
    ? round(
        xs.reduce((a, b) => a + b, 0) /
        xs.length
      )
    : null

// ========================================
// STYLING
// ========================================

const panel = {
  background: 'white',
  padding: 18,
  borderRadius: 18,
  border: '1px solid #dce7df',
  marginTop: 16,
  minWidth: 0,
  overflow: 'clip'
}

const row = {
  display: 'flex',
  gap: 12,
  alignItems: 'center',
  flexWrap: 'wrap'
}

const control = {
  padding: 10,
  border: '1px solid #94b4a6',
  borderRadius: 10,
  background: 'white',
  color: '#164737',
  maxWidth: '100%'
}

// ========================================
// FETCH HISTORICAL DATA
// ========================================

async function historyFor(place, signal) {
  const params = {
    latitude: place.latitude,
    longitude: place.longitude,
    timezone: place.timezone || 'auto',
    past_days: 30,
    forecast_days: 1
  }

  async function load(path, current, hourly) {
    const q = new URLSearchParams({
      ...params,
      current,
      hourly
    })

    const fetchData = path === 'air' ? airFetch : fetch
    const res = await fetchData(
      '/api/v2/' + path + '?' + q,
      { signal }
    )

    if (!res.ok) {
      throw Error('Historical request failed')
    }

    const data = await res.json()

    if (!data.hourly?.time?.length) {
      throw Error('Missing historical data')
    }

    return data
  }

  const [w, a] = await Promise.allSettled([
    load(
      'weather',
      'temperature_2m',
      [
        'temperature_2m',
        'relative_humidity_2m',
        'weather_code',
        'wind_speed_10m',
        'uv_index',
        'precipitation_probability'
      ].join(',')
    ),

    load(
      'air',
      'us_aqi',
      'us_aqi'
    )
  ])

  return {
    w: w.value?.hourly,
    a: a.value?.hourly,
    timezone: w.value?.timezone || a.value?.timezone
  }
}

// ========================================
// CALCULATE DAILY STATISTICS
// ========================================

function daily({ w, a, timezone }, dates, unit) {
  const today = localDateTime(timezone).slice(0, 10)
  const air = new Map(
    a?.time.map((time, i) => [
      time,
      a.us_aqi[i]
    ]) || []
  )

  const times = new Map(
    w?.time.map((time, i) => [
      time,
      i
    ]) || []
  )

  return dates.map(date => {
    if (date >= today) return [null, null, null, null]

    const temps = []
    const humidity = []
    const aq = []
    const scores = []

    for (let n = 0; n < 24; n++) {
      const time =
        date +
        'T' +
        String(n).padStart(2, '0') +
        ':00'

      const i = times.get(time)
      const us_aqi = air.get(time)

      if (finite(us_aqi) && us_aqi >= 0) {
        aq.push(us_aqi)
      }

      if (i === undefined) continue

      const temperature_2m =
        w.temperature_2m[i]

      const relative_humidity_2m =
        w.relative_humidity_2m[i]

      if (finite(temperature_2m)) {
        temps.push(
          temperatureValue(
            temperature_2m,
            unit
          )
        )
      }

      if (finite(relative_humidity_2m)) {
        humidity.push(
          relative_humidity_2m
        )
      }

      const current = {
        time,
        temperature_2m,
        relative_humidity_2m,
        wind_speed_10m: w.wind_speed_10m[i]
      }

      const score = environmentScore(
        {
          current,
          hourly: w
        },
        {
          current: { us_aqi }
        }
      )?.score

      if (finite(score)) {
        scores.push(score)
      }
    }

    // Only report complete days

    const valid = xs =>
      xs.length === 24
        ? mean(xs)
        : null

    return [
      valid(temps),
      valid(humidity),

      aq.length === 24
        ? Math.max(...aq)
        : null,

      valid(scores)
    ]
  })
}

// ========================================
// READ SAVED CARBON HISTORY
// ========================================

function carbon() {
  const now = new Date()

  return Array.from(
    { length: 12 },
    (_, i) => {
      const d = new Date(
        now.getFullYear(),
        now.getMonth() - 11 + i,
        1
      )

      const month =
        d.getFullYear() +
        '-' +
        String(d.getMonth() + 1)
          .padStart(2, '0')

      let kg = null

      try {
        const v = JSON.parse(
          localStorage.getItem(
            'zephyra.carbon.v1.' + month
          )
        )

        const factors = {
          fuel: 2.348,
          power: 0.727,
          rice: 4.45,
          waste: 0.551
        }

        const keys = Object.keys(factors)
          .filter(
            k =>
              v?.[k] != null &&
              v[k] !== ''
          )

        if (
          keys.length &&
          keys.every(
            k =>
              finite(+v[k]) &&
              +v[k] >= 0 &&
              +v[k] <= 1000000
          )
        ) {
          kg = round(
            keys.reduce(
              (sum, k) =>
                sum +
                v[k] * factors[k],
              0
            )
          )
        }
      } catch {
        // Leave unavailable months blank
      }

      return {
        month,
        kg
      }
    }
  )
}

// ========================================
// CSV EXPORT
// ========================================

function csv(name, rows) {
  const text = rows
    .map(r => r.join(','))
    .join('\r\n')

  const url = URL.createObjectURL(
    new Blob(
      [text],
      {
        type: 'text/csv;charset=utf-8'
      }
    )
  )

  const a = document.createElement('a')

  a.href = url
  a.download = name + '.csv'

  a.click()

  setTimeout(
    () => URL.revokeObjectURL(url),
    1000
  )
}

// ========================================
// MAIN ANALYTICS COMPONENT
// ========================================

export default function Analytics() {
  const { t, language } = useLanguage()

  const {
    location,
    unit
  } = usePreferences()

  const [metric, setMetric] =
    useState(0)

  const [compare, setCompare] =
    useState('')

  const [range, setRange] =
    useState(7)

  const [data, setData] =
    useState(null)

  const [version, retry] =
    useState(0)

  const [months] = useState(carbon)

  // ======================================
  // DATE RANGE
  // ======================================

  const other = cities.find(c => c[0] === compare)
  const requestDate = localDateTime(location.timezone).slice(0, 10)
  const key = JSON.stringify([
    location.latitude,
    location.longitude,
    location.timezone,
    compare,
    requestDate,
    version
  ])
  const results = data?.key === key ? data.results : null
  const today = localDateTime(results?.[0]?.timezone || location.timezone).slice(0, 10)

  const days = Array.from(
    { length: 30 },
    (_, i) =>
      new Date(
        Date.parse(
          today + 'T00:00Z'
        ) -
        (30 - i) * 86400000
      )
        .toISOString()
        .slice(0, 10)
  )

  const [selectedFrom, start] = useState(null)
  const [selectedTo, end] = useState(null)
  const from = selectedFrom ?? days[23]
  const to = selectedTo ?? days[29]

  const dates = range
    ? days.slice(-range)
    : days.filter(
        d =>
          from &&
          to &&
          d >= from &&
          d <= to
      )

  // ======================================
  // REQUEST DATA
  // ======================================

  useEffect(() => {
    const controller =
      new AbortController()

    const places = [location]

    if (other) {
      places.push({
        latitude: other[1],
        longitude: other[2],
        timezone: 'Asia/Kolkata'
      })
    }

    Promise.all(
      places.map(p =>
        historyFor(
          p,
          controller.signal
        )
      )
    ).then(results => {
      if (!controller.signal.aborted) {
        setData({
          key,
          results
        })
      }
    })

    return () =>
      controller.abort()
  }, [key, location, other])

  // ======================================
  // PREPARE CHART DATA
  // ======================================

  const series =
    results?.map(r =>
      daily(r, dates, unit)
    ) || []

  const rows = dates.map(
    (date, i) => ({
      date,

      primary:
        series[0]?.[i][metric] ??
        null,

      secondary:
        series[1]?.[i][metric] ??
        null
    })
  )

  const values = rows
    .map(r => r.primary)
    .filter(finite)

  const suffix = [
    '°' + unit,
    '%',
    'US AQI',
    '/100'
  ][metric]

  const fmt = n =>
    finite(n)
      ? n.toLocaleString(
          language.locale,
          {
            maximumFractionDigits: 2
          }
        )
      : '—'

  const formatDate = d =>
    new Date(
      d + 'T12:00:00'
    ).toLocaleDateString(
      language.locale,
      {
        day: 'numeric',
        month: 'short'
      }
    )

  const saved = months.filter(
    r => finite(r.kg)
  )

  const peak = rows.find(
    r =>
      r.primary ===
      Math.max(...values)
  )

  // ======================================
  // USER INTERFACE
  // ======================================

  return (
    <div className="app-layout">

      <Sidebar />

      <main
        className="main-content"
        id="main-content"
        tabIndex={-1}

        style={{
          minWidth: 0,
          flex: 1,
          padding: 'clamp(16px,3vw,40px)',
          color: '#163c30',
          background: '#f5f8f6'
        }}
      >

        {/* HEADER */}

        <h1
          style={{
            fontSize: 30,
            fontWeight: 750
          }}
        >
          {t('Analytics')}
        </h1>

        <p>
          {location.name}
          {' · '}
          {t('Last 30 completed days')}
        </p>

        {/* ENVIRONMENTAL ANALYTICS */}

        <section style={panel}>

          <div style={row}>

            {/* METRIC FILTER */}

            <select
              aria-label={t('Metric')}
              style={control}
              value={metric}
              onChange={e =>
                setMetric(+e.target.value)
              }
            >
              {metrics.map((m, i) => (
                <option
                  key={m}
                  value={i}
                >
                  {t(m)}
                </option>
              ))}
            </select>

            {/* DATE RANGE FILTER */}

            <select
              aria-label={t('Date range')}
              style={control}
              value={range}

              onChange={e =>
                setRange(+e.target.value)
              }
            >
              <option value="7">
                {t('7 days')}
              </option>

              <option value="30">
                {t('30 days')}
              </option>

              <option value="0">
                {t('Custom')}
              </option>
            </select>

            {/* CITY COMPARISON */}

            <select
              aria-label={t('Compare city')}
              style={control}
              value={compare}

              onChange={e =>
                setCompare(e.target.value)
              }
            >
              <option value="">
                {t('Compare city')}
              </option>

              {cities
                .filter(
                  c =>
                    c[0] !== location.name
                )
                .map(([name]) => (
                  <option
                    key={name}
                    value={name}
                  >
                    {t(name)}
                  </option>
                ))}
            </select>

            {/* REFRESH BUTTON */}

            <button
              style={control}
              onClick={() =>
                retry(v => v + 1)
              }
            >
              {t('Refresh')}
            </button>

          </div>

          {/* CUSTOM DATE SELECTOR */}

          {!range && (
            <div
              style={{
                ...row,
                marginTop: 12
              }}
            >
              <label>
                {t('From')}{' '}

                <input
                  style={control}
                  type="date"
                  min={days[0]}
                  max={days[29]}
                  value={from}

                  onChange={e =>
                    start(e.target.value)
                  }
                />
              </label>

              <label>
                {t('To')}{' '}

                <input
                  style={control}
                  type="date"
                  min={days[0]}
                  max={days[29]}
                  value={to}

                  onChange={e =>
                    end(e.target.value)
                  }
                />
              </label>
            </div>
          )}

          {/* METRIC TITLE */}

          <h2
            style={{
              fontSize: 20,
              fontWeight: 700,
              marginBlock: 16
            }}
          >
            {t(metrics[metric])}
            {' · '}
            {suffix}
          </h2>

          {!dates.length ? (
            <p>{t('Check your dates.')}</p>
          ) : !results ? (
            <p>{t('Loading…')}</p>
          ) : (
            <>

              {/* STATISTICS SUMMARY */}

              <div
                style={{
                  ...row,
                  background: '#154b3b',
                  padding: 16,
                  color: 'white',
                  borderRadius: 12
                }}
              >
                <b>{location.name}</b>

                <span>
                  {t('Average')}{' '}
                  {fmt(mean(values))}
                </span>

                <span>
                  {t('Lowest')}{' '}
                  {fmt(Math.min(...values))}
                </span>

                <span>
                  {t('Highest')}{' '}
                  {fmt(peak?.primary)}
                  {' '}
                  {peak && formatDate(peak.date)}
                </span>

                <span>
                  {values.length}/{dates.length}
                  {' '}
                  {t('days')}
                </span>
              </div>

              {/* MISSING DATA MESSAGE */}

              {series.map((s, i) =>
                s.some(
                  v => v[metric] === null
                ) && (
                  <p key={i} role="status">
                    {i ? compare : location.name}
                    {' · '}
                    {t('Missing data')}
                    {' · '}
                    {t(
                      'Incomplete days are left blank.'
                    )}
                  </p>
                )
              )}

              {/* INTERACTIVE LINE CHART */}

              <ResponsiveContainer
                width="100%"
                height={310}
              >
                <LineChart
                  data={rows}
                  margin={{
                    top: 20,
                    right: 22,
                    left: 0,
                    bottom: 6
                  }}
                >
                  <CartesianGrid
                    strokeDasharray="4 4"
                    vertical={false}
                  />

                  <XAxis
                    dataKey="date"
                    tickFormatter={formatDate}
                    minTickGap={20}
                  />

                  <YAxis width={54} />

                  <Tooltip
                    labelFormatter={formatDate}
                    formatter={value => fmt(value) + ' ' + suffix}
                  />

                  <Legend />

                  <Line
                    name={location.name}
                    dataKey="primary"
                    stroke="#116950"
                    strokeWidth={3}
                    dot={{ r: 3 }}
                  />

                  {other && (
                    <Line
                      name={compare}
                      dataKey="secondary"
                      stroke="#ac541f"
                      strokeWidth={2}
                      strokeDasharray="6 4"
                    />
                  )}

                </LineChart>
              </ResponsiveContainer>

              <p>
                {t(
                  'Daily means except for peak hourly US AQI. Scores are reconstructed from hourly model data.'
                )}
              </p>

              {/* EXPORT WEATHER CSV */}

              <button
                style={control}

                onClick={() =>
                  csv(
                    'zephyra-' +
                    metric +
                    '-' +
                    dates[0],

                    [
                      [
                        'date',
                        'metric',
                        'unit',
                        'latitude',
                        'longitude',

                        ...(other
                          ? [
                              'comparison_city',
                              'comparison_value'
                            ]
                          : []),

                        'value'
                      ],

                      ...rows.map(r => [
                        r.date,
                        metrics[metric],
                        suffix,
                        +location.latitude,
                        +location.longitude,

                        ...(other
                          ? [
                              compare,
                              r.secondary
                            ]
                          : []),

                        r.primary
                      ])
                    ]
                  )
                }
              >
                {t('Export CSV')}
              </button>
            </>
          )}
        </section>

        {/* CARBON HISTORY */}

        <section style={panel}>

          <h2
            style={{
              fontSize: 20,
              fontWeight: 700
            }}
          >
            {t('Carbon history')}
            {' · '}
            kg CO₂e
          </h2>

          <p>
            {t(
              'Saved on this device. Totals include only the inputs recorded each month.'
            )}
          </p>

          {saved.length ? (
            <>

              <ResponsiveContainer
                width="100%"
                height={230}
              >
                <BarChart data={months}>

                  <XAxis
                    dataKey="month"
                    minTickGap={16}
                  />

                  <YAxis />

                  <Tooltip />

                  <Bar
                    dataKey="kg"
                    name="kg CO₂e"
                    fill="#167452"
                    radius={[5, 5, 0, 0]}
                  />

                </BarChart>
              </ResponsiveContainer>

              {/* EXPORT CARBON CSV */}

              <button
                style={control}
                onClick={() =>
                  csv(
                    'zephyra-carbon',
                    [
                      ['month', 'kg_CO2e'],

                      ...saved.map(r => [
                        r.month,
                        r.kg
                      ])
                    ]
                  )
                }
              >
                {t('Export CSV')}
              </button>

            </>
          ) : (
            <p>
              {t(
                'Save a month in Carbon Tracker to begin.'
              )}
            </p>
          )}

        </section>

        <small>
          {t('Data sources')}
          {' · '}
          Open-Meteo · CAMS
        </small>

      </main>
    </div>
  )
}
