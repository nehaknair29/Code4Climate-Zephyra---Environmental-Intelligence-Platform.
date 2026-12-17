import { createHash } from 'node:crypto'

const hour = 3600000

const fields = {
  us_aqi: 'aqi',
  pm2_5: 'pm25',
  pm10: 'pm10',
  nitrogen_dioxide: 'no2',
  ozone: 'o3'
}

const all = Object.keys(fields).join(',')

const hash = value =>
  createHash('sha256').update(value).digest('hex')

const asArray = data =>
  Array.isArray(data) ? data : [data]

// Optional Weatherbit fallback
async function backup(p, request, now) {
  const key = process.env.WEATHERBIT_KEY

  if (
    !key ||
    p.past_days ||
    p.forecast_days ||
    Number(p.forecast_hours || 1) > 72 ||
    [p.current, p.hourly]
      .filter(Boolean)
      .some(group =>
        group.split(',').some(k => !fields[k])
      )
  ) return

  const lat = p.latitude.split(',')
  const lon = p.longitude.split(',')
  const signal = AbortSignal.timeout(4500)

  const rows = await Promise.all(
    lat.map(async (latitude, i) => {
      const query = new URLSearchParams({
        lat: latitude,
        lon: lon[i],
        key
      })

      const response = await request(
        'https://api.weatherbit.io/v2.0/forecast/airquality?' +
        query,
        {
          signal,
          redirect: 'error'
        }
      )

      if (!response.ok) {
        throw Error('Weatherbit HTTP ' + response.status)
      }

      const data = await response.json()

      const timezone = p.timezone === 'auto'
        ? data.timezone
        : p.timezone

      if (!timezone) throw Error('Missing timezone')

      const formatter = new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      })

      const series = data.data
        .filter(x =>
          Number.isFinite(x.ts) &&
          x.ts * 1000 > now() - hour
        )
        .sort((a, b) => a.ts - b.ts)
        .slice(0, Number(p.forecast_hours || 24))

      if (
        !series.length ||
        Math.abs(series[0].ts * 1000 - now()) > hour
      ) {
        throw Error('Forecast gap')
      }

      const points = series.map(x => {
        const row = {
          time: formatter
            .format(x.ts * 1000)
            .replace(' ', 'T')
        }

        for (const [name, field] of Object.entries(fields)) {
          row[name] = Number.isFinite(x[field])
            ? x[field]
            : null
        }

        return row
      })

      const row = {
        latitude: Number(latitude),
        longitude: Number(lon[i]),
        timezone,
        current: points[0]
      }

      if (p.hourly) {
        row.hourly = Object.fromEntries(
          ['time', ...p.hourly.split(',')].map(k => [
            k,
            points.map(point => point[k])
          ])
        )
      }

      return row
    })
  )

  return rows.length === 1 ? rows[0] : rows
}

export function createAirCache(
  request,
  now,
  db = async () => (await import('./db.mjs')).pool
) {
  const memory = new Map()
  const pending = new Map()

  const pauseKey = hash('open-meteo-air-pause')

  let until = 0

  // Read cached information
  async function read(id) {
    if (memory.has(id)) return memory.get(id)

    try {
      const pool = await db()

      const [[row]] = await pool.execute(
        'SELECT saved,payload FROM air_cache WHERE id=?',
        [id]
      )

      if (row) {
        return {
          saved: Number(row.saved),
          payload: typeof row.payload === 'string'
            ? JSON.parse(row.payload)
            : row.payload
        }
      }
    } catch (error) {
      console.warn('Air cache read:', error.code || error.name)
    }
  }

  // Save API response
  async function save(id, payload, persist = true) {
    const saved = now()

    if (memory.size >= 128) {
      memory.delete(memory.keys().next().value)
    }

    memory.set(id, { saved, payload })

    if (!persist) return

    try {
      const pool = await db()

      await pool.execute(
        `REPLACE INTO air_cache
         (id, saved, payload)
         VALUES (?, ?, ?)`,
        [id, saved, JSON.stringify(payload)]
      )

      await pool.execute(
        'DELETE FROM air_cache WHERE saved < ? AND id <> ?',
        [saved - 6 * hour, pauseKey]
      )
    } catch (error) {
      console.warn('Air cache write:', error.code || error.name)
    }
  }

  async function run(id, p, endpoint) {
    const cached = await read(id)

    const fresh = cached &&
      now() - cached.saved < 30 * 60000 &&
      Math.floor(now() / hour) ===
      Math.floor(cached.saved / hour)

    if (fresh) {
      return {
        ...cached.payload,
        saved: cached.saved,
        stale: false
      }
    }

    if (!until) {
      until = (await read(pauseKey))?.payload?.until || -1
    }

    function valid(body) {
      const rows = asArray(body)

      return rows.length === p.latitude.split(',').length &&
        rows.every(row =>
          row?.current?.time &&
          p.current.split(',').some(k =>
            Number.isFinite(row.current[k])
          ) &&
          (
            !p.hourly ||
            (
              Array.isArray(row.hourly?.time) &&
              row.hourly.time.length &&
              p.hourly.split(',').every(k =>
                Array.isArray(row.hourly[k]) &&
                row.hourly[k].length === row.hourly.time.length
              )
            )
          )
        )
    }

    // Primary provider
    if (now() >= until) {
      try {
        const response = await request(
          endpoint + '?' + new URLSearchParams(p),
          {
            signal: AbortSignal.timeout(5500),
            redirect: 'error'
          }
        )

        const body = await response.json().catch(() => null)

        const daily = /daily.*limit/i.test(body?.reason || '')

        if (response.status === 429 || daily) {
          const retry = response.headers?.get('retry-after')

          const delay = Number(retry) * 1000 ||
            Date.parse(retry) - now()

          until = now() + Math.max(
            60000,
            delay || (daily ? 24 * hour : 15 * 60000)
          )

          await save(pauseKey, { until })
        }

        if (!response.ok || !body || !valid(body)) {
          throw Error(
            'HTTP ' + response.status + ' or missing readings'
          )
        }

        const result = {
          body,
          source: 'Open-Meteo'
        }

        await save(id, result)

        return {
          ...result,
          saved: now(),
          stale: false
        }
      } catch (error) {
        console.warn('Air provider:', error.message)
      }
    }

    // Secondary provider
    try {
      const body = await backup(p, request, now)

      if (body && valid(body)) {
        const result = {
          body,
          source: 'Weatherbit forecast'
        }

        await save(id, result, false)

        return {
          ...result,
          saved: now(),
          stale: false
        }
      }
    } catch (error) {
      console.warn('Backup air provider:', error.name)
    }

    // Previously saved readings
    if (cached && now() - cached.saved < 6 * hour) {
      return {
        ...cached.payload,
        saved: cached.saved,
        stale: true
      }
    }

    return {
      retry: Math.max(
        0,
        Math.ceil((until - now()) / 1000)
      )
    }
  }

  return async function serve(req, res, send, endpoint, params) {
    const p = {
      ...params,
      latitude: String(params.latitude),
      longitude: String(params.longitude)
    }

    const labelled = req.headers['x-zephyra-air'] === '1'

    // Share compatible requests between pages
    if (
      !p.latitude.includes(',') &&
      !p.past_days &&
      !p.forecast_days &&
      (!p.hourly || Number(p.forecast_hours) === 24) &&
      [p.current, p.hourly]
        .filter(Boolean)
        .every(group => group.split(',').every(k => fields[k]))
    ) {
      p.current = all
      p.hourly = all
      p.forecast_hours = '24'
    }

    const id = hash(
      JSON.stringify(p, Object.keys(p).sort())
    )

    if (!pending.has(id)) {
      pending.set(
        id,
        run(id, p, endpoint).finally(() => pending.delete(id))
      )
    }

    const result = await pending.get(id)

    if (!result.body) {
      if (result.retry) {
        res.setHeader('Retry-After', String(result.retry))
      }

      return send(result.retry ? 429 : 502, {
        error: result.retry
          ? 'Air quality quota reached'
          : 'Air quality unavailable'
      })
    }

    res.setHeader('X-Air-Source', result.source)

    res.setHeader(
      'X-Air-Saved',
      new Date(result.saved).toISOString()
    )

    res.setHeader('X-Air-Stale', String(result.stale))

    if (
      !labelled &&
      (result.stale || result.source !== 'Open-Meteo')
    ) {
      return send(503, {
        error: 'Only saved or alternate estimates available. Enable airFetch.'
      })
    }

    return send(200, result.body)
  }
}