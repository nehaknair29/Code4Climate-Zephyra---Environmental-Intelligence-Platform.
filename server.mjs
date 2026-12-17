// Zephyra local API. Run with Node 22+ using: node server.mjs
import 'dotenv/config'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { createAirCache } from './airCache.mjs'
import { createWeatherProvider } from './services/weatherProvider.mjs'

const weather = 'https://api.open-meteo.com/v1/forecast'
const air = 'https://air-quality-api.open-meteo.com/v1/air-quality'
const city = {latitude:12.9716, longitude:77.5946, timezone:'Asia/Kolkata'}
// Order must match the six locations in LiveMap.jsx.
const map = {
  latitude:'12.9763,12.9698,13.0354,12.9250,12.8452,13.0250',
  longitude:'77.5929,77.7500,77.5988,77.5938,77.6602,77.5400',
  timezone:city.timezone
}
const pollutants='us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone'
const routes = new Map([
  ['/api/weather',[weather,{
    ...city,forecast_days:7,
    current:'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,weather_code,wind_speed_10m,wind_direction_10m',
    hourly:'weather_code,temperature_2m,precipitation_probability,uv_index,wind_speed_10m,relative_humidity_2m',
    daily:'temperature_2m_max,temperature_2m_min,uv_index_max,precipitation_probability_max,sunrise,sunset'
  }]],
  ['/api/overview',[weather,{
    ...city,forecast_hours:24,
    current:'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m',
    hourly:'temperature_2m,weather_code,uv_index,precipitation_probability'
  }]],
  ['/api/air-quality',[air,{...city,forecast_hours:24,current:pollutants,hourly:pollutants}]],
  ['/api/map/weather',[weather,{...map,current:'temperature_2m,relative_humidity_2m,wind_speed_10m'}]],
  ['/api/map/air',[air,{...map,current:'pm2_5'}]]
])

function valid(data,params) {
  const rows=Array.isArray(data)?data:[data]
  if(rows.length!==String(params.latitude).split(',').length) return false
  return rows.every(item=>{
    if(!item?.current?.time || !params.current.split(',').some(k=>Number.isFinite(item.current[k]))) return false
    for(const group of ['hourly','daily']){
      if(!params[group]) continue
      const series=item[group]
      if(!Array.isArray(series?.time)||!series.time.length) return false
      if(!params[group].split(',').every(k=>Array.isArray(series[k])&&series[k].length===series.time.length)) return false
    }
    return true
  })
}

const activities = [
  {name:'Jogging', ideal:20, wind:22, rain:30, hours:1},
  {name:'Cycling', ideal:22, wind:18, rain:25, hours:1},
  {name:'Drying clothes', ideal:31, wind:28, rain:15, hours:2, drying:true},
  {name:'Gardening', ideal:24, wind:24, rain:35, hours:1}
]
const local = ms => new Date(ms + 330*60000).toISOString().slice(0,23)
const fieldTime = (d,h) => d+'T'+String(h).padStart(2,'0')+':00'

function rank(h, day, a, now) {
  const candidates = []
  let missing = false
  let remaining = 0
  for (let start=a.drying?8:6; start+a.hours <= (a.drying?18:20); start++) {
    if (fieldTime(day,start)+':00.000' < now) continue
    remaining++
    const hours = []
    for (let t=start; t<start+a.hours; t++) {
      const i = h.time.indexOf(fieldTime(day,t))
      // Rain probability covers the hour ending at the forecast timestamp.
      const end = h.time.indexOf(fieldTime(day,t+1))
      if (i < 0 || end < 0) { missing = true; break }
      const temp = h.temperature_2m?.[i]
      const rain = h.precipitation_probability?.[end]
      const wind = h.wind_speed_10m?.[i]
      const uv = h.uv_index?.[i]
      if (![temp,rain,wind,uv].every(Number.isFinite) || rain<0 || rain>100 || wind<0 || uv<0) {
        missing = true
        break
      }
      if (rain>a.rain || wind>a.wind || (a.drying ? temp<20 : temp>32 || uv>5)) break
      const loss = a.drying
        ? rain + 2*Math.max(0,31-temp) + Math.max(0,10-wind)
        : rain + 2*Math.abs(temp-a.ideal) + 3*uv + wind/2
      hours.push({temp,rain,wind,uv,loss})
    }
    if (hours.length !== a.hours) continue
    const average = k => hours.reduce((sum,x)=>sum+x[k],0)/hours.length
    const peak = k => Math.max(...hours.map(x=>x[k]))
    candidates.push({start,end:start+a.hours,temp:Math.round(average('temp')*10)/10,
      rain:peak('rain'),wind:peak('wind'),uv:peak('uv'),score:Math.max(0,Math.round(100-average('loss')))})
  }
  const best = []
  for (const slot of candidates.sort((x,y)=>y.score-x.score || x.start-y.start)) {
    if (best.every(x=>slot.start>=x.end || slot.end<=x.start)) best.push(slot)
    if (best.length===3) break
  }
  return {best,missing,remaining}
}

function buildPlanner(data,location,time){
  const current=local(time)
  const h=data.hourly
  const days=[...new Set(h.time.filter(t=>typeof t==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)).map(t=>t.slice(0,10)))]
    .filter(day=>day>=current.slice(0,10)).sort().slice(0,7)
  return {
    location:{...city,...location}, generatedAt:new Date(time).toISOString(),
    days:days.map(date=>({date,activities:Object.fromEntries(activities.map(a=>[a.name,rank(h,date,a,current)]))}))
  }
}


// ==========================================
// FRONTEND API INTEGRATION
// ==========================================

const providers = new Map([
  ['/api/v2/weather', weather],
  ['/api/v2/air', air]
])

const airFields = new Set(
  (
    pollutants +
    ',carbon_monoxide,sulphur_dioxide,dust,' +
    'aerosol_optical_depth,ammonia,european_aqi,' +
    'uv_index,uv_index_clear_sky'
  ).split(',')
)

for (const scale of ['us_aqi', 'european_aqi']) {
  for (const field of [
    'pm2_5',
    'pm10',
    'nitrogen_dioxide',
    'ozone',
    'sulphur_dioxide',
    'carbon_monoxide'
  ]) {
    airFields.add(scale + '_' + field)
  }
}

const weatherFields = new Set(
  Object.values(routes.get('/api/weather')[1])
    .join(',')
    .split(',')
    .filter(s => /^[a-z][a-z0-9_]+$/.test(s))
)

const allowedKeys = new Set([
  'latitude',
  'longitude',
  'timezone',
  'current',
  'hourly',
  'daily',
  'forecast_days',
  'forecast_hours',
  'past_days'
])

// ==========================================
// VALIDATE FORECAST PARAMETERS
// ==========================================

function parseForecast(path, p) {
  const params = Object.fromEntries(p)

  if (
    p.size !== Object.keys(params).length ||
    Object.keys(params).some(k => !allowedKeys.has(k))
  ) {
    return null
  }

  const lat = params.latitude?.split(',')
  const lon = params.longitude?.split(',')

  if (
    !lat ||
    !lon ||
    lat.length !== lon.length ||
    lat.length > 7
  ) {
    return null
  }

  const validNum = (s, max) =>
    s.trim() !== '' &&
    /^-?\d{1,3}(\.\d{1,18})?$/.test(s) &&
    Math.abs(Number(s)) <= max

  if (
    !lat.every(s => validNum(s, 90)) ||
    !lon.every(s => validNum(s, 180))
  ) {
    return null
  }

  // Multiple locations are supported for map readings.
  if (lat.length > 1 && (params.daily || params.hourly)) {
    return null
  }

  if (
    !params.current ||
    (params.daily && path === '/api/v2/air')
  ) {
    return null
  }

  const fields =
    path === '/api/v2/air' ? airFields : weatherFields

  for (const group of ['current', 'hourly', 'daily']) {
    if (!p.has(group)) continue

    const keys = params[group].split(',')

    if (
      keys.length > 32 ||
      !keys.every(k => fields.has(k))
    ) {
      return null
    }
  }

  if (p.has('forecast_hours') && p.has('forecast_days')) {
    return null
  }

  if (
    p.has('forecast_hours') &&
    (
      !/^[1-9]\d{0,2}$/.test(params.forecast_hours) ||
      Number(params.forecast_hours) > 168
    )
  ) {
    return null
  }

  if (
    p.has('forecast_days') &&
    !/^[1-7]$/.test(params.forecast_days)
  ) {
    return null
  }

  if (
    p.has('past_days') &&
    (
      lat.length !== 1 ||
      !/^(?:[1-9]|[12][0-9]|30)$/.test(params.past_days)
    )
  ) {
    return null
  }

  params.timezone ||= 'auto'

  if (params.timezone !== 'auto') {
    try {
      new Intl.DateTimeFormat('en', {
        timeZone: params.timezone
      })
    } catch {
      return null
    }
  }

  return params
}

// ==========================================
// VALIDATE FORECAST RESPONSES
// ==========================================

function checkForecast(body, params) {
  const rows = Array.isArray(body) ? body : [body]

  if (rows.length !== params.latitude.split(',').length) {
    return false
  }

  return (
    rows.some(row => row?.current?.time) &&
    rows.every(row =>
      ['hourly', 'daily'].every(group =>
        !params[group] ||
        (
          Array.isArray(row?.[group]?.time) &&
          row[group].time.length &&
          params[group].split(',').every(k =>
            Array.isArray(row[group][k]) &&
            row[group][k].length === row[group].time.length
          )
        )
      )
    )
  )
}

// ==========================================
// CREATE BACKEND API
// ==========================================

export function createApi(request = fetch, now = Date.now) {
  const serveAir = createAirCache(request, now)
  const weatherProvider = createWeatherProvider(request, now)
  const cache = new Map()
  const pending = new Map()

  async function get(route, location) {
    const path = route + JSON.stringify(location)

    // Return cached data
    const cached = cache.get(path)

    if (cached && cached.expires > now()) {
      return cached.body
    }

    // Prevent duplicate requests
    if (pending.has(path)) {
      return pending.get(path)
    }

    const work = (async () => {
      const [endpoint, defaults] = providers.has(route)
        ? [providers.get(route), {}]
        : routes.get(route)

      const params = {
        ...defaults,
        ...location
      }

      const body = providers.has(route) && route === '/api/v2/weather'
        ? await weatherProvider(params, endpoint)
        : await (async () => {
          const response = await request(endpoint + '?' + new URLSearchParams(params), {
            signal: AbortSignal.timeout(Number(process.env.API_TIMEOUT_MS) || 5000),
            redirect: 'error'
          })
          if (!response.ok) throw Error('Provider unavailable')
          return response.json()
        })()

      const isValid = providers.has(route)
        ? checkForecast(body, params)
        : valid(body, params)

      if (!isValid) {
        throw Error('Incomplete response')
      }

      // Five-minute cache
      const time = now()

      if (cache.size >= 128) {
        cache.delete(cache.keys().next().value)
      }

      const ttl = Number(route === '/api/v2/weather' && params.daily
        ? process.env.FORECAST_CACHE_TTL
        : process.env.WEATHER_CACHE_TTL) * 1000 || (params.daily ? 1800000 : 900000)
      cache.set(path, { body, expires: time + ttl, saved: time })

      return body
    })()

    pending.set(path, work)

    try {
      return await work
    } catch (error) {
      if (cached?.body) return cached.body
      throw error
    } finally {
      pending.delete(path)
    }
  }

  // ==========================================
  // HTTP SERVER
  // ==========================================

  const rateWindows = new Map()
  return createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      })

      res.end(JSON.stringify(data))
    }

    try {
      if (req.url.startsWith('/api/') && !req.url.startsWith('/api/health')) {
        const ip = req.socket.remoteAddress || 'unknown'
        const t = now(), windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS) || 60000
        const limit = Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 20
        let slot = rateWindows.get(ip)
        if (!slot || t - slot.start >= windowMs) slot = { start: t, count: 0 }
        slot.count++
        rateWindows.set(ip, slot)
        if (slot.count > limit) {
          res.setHeader('Retry-After', String(Math.ceil((windowMs - (t - slot.start)) / 1000)))
          return send(429, { error: 'Too many requests' })
        }
        if (rateWindows.size > 10000) for (const [key, value] of rateWindows) if (t - value.start > windowMs) rateWindows.delete(key)
      }
      if (req.url.startsWith('/api/auth/')) {
        try {
          const { handleAuth } = await import('./authRoutes.mjs')
          return await handleAuth(req, res, send)
        } catch (err) {
          console.error('Auth error', err.code || err.name)

          return send(500, {
            error: 'Authentication unavailable'
          })
        }
      }

      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET')

        return send(405, {
          error: 'Use GET'
        })
      }

      const [path, query = ''] = req.url.split(/\?(.*)/s)
      const p = new URLSearchParams(query)

      // ======================================
      // NEW WEATHER AND AIR QUALITY APIs
      // ======================================

      if (providers.has(path)) {
        const params = parseForecast(path, p)

        if (!params) {
          return send(400, {
            error: 'Invalid forecast parameters'
          })
        }

        if (path === '/api/v2/air') {
          return await serveAir(req, res, send, air, params)
        }

        return send(200, await get(path, params))
      }

      // ======================================
      // CITY SEARCH
      // ======================================

      if (path === '/api/cities') {
        const name = p.get('q')?.trim()

        if (
          !name ||
          name.length < 2 ||
          name.length > 70 ||
          p.size !== 1
        ) {
          return send(400, {
            error: 'Enter 2-70 characters.'
          })
        }

        const params = new URLSearchParams({
          name,
          countryCode: 'IN',
          count: 8,
          language: 'en'
        })

        const response = await request(
          'https://geocoding-api.open-meteo.com/v1/search?' +
            params,
          {
            signal: AbortSignal.timeout(Number(process.env.API_TIMEOUT_MS) || 5000),
            redirect: 'error'
          }
        )

        if (!response.ok) {
          throw Error('Search unavailable')
        }

        const data = await response.json()

        const results = (data.results ?? [])
          .filter(r =>
            r.country_code === 'IN' &&
            r.name &&
            Number.isFinite(r.latitude) &&
            Number.isFinite(r.longitude)
          )
          .map(r => ({
            name: r.name,
            state: r.admin1 || '',
            district: r.admin2 || '',
            latitude: r.latitude,
            longitude: r.longitude
          }))

        return send(200, { results })
      }

      // ======================================
      // HEALTH CHECK
      // ======================================

      if (path === '/api/health') {
        return send(200, {
          status: 'ok',
          service: 'Zephyra'
        })
      }

      if (path === '/api/air-quality/stations') {
        const latitude = Number(p.get('latitude'))
        const longitude = Number(p.get('longitude'))
        if (p.size !== 2 || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
          return send(400, { error: 'Expected valid latitude and longitude.' })
        }
        const inIndia = latitude >= 6 && latitude <= 38 && longitude >= 67 && longitude <= 98
        if (inIndia) {
          const headers = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json', Cookie: 'ccr_public=A' }
          const decode = async response => {
            if (!response.ok) throw Error('CPCB request failed')
            const encoded = await response.text()
            try { return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) } catch { return JSON.parse(encoded) }
          }
          try {
            const stationResponse = await request('https://airquality.cpcb.gov.in/aqi_dashboard/aqi_station_all_india', {
              method: 'POST', headers, body: 'e30=', signal: AbortSignal.timeout(Number(process.env.API_TIMEOUT_MS) || 5000), redirect: 'error'
            })
            const directory = await decode(stationResponse)
            const stations = (directory.stations || []).flatMap(state => (state.stationsInCity || []).map(station => ({ ...station, state: state.stateName || state.stateID })))
              .filter(station => Number.isFinite(Number(station.latitude)) && Number.isFinite(Number(station.longitude)) && station.id)
            const distance = station => {
              const rad = value => value * Math.PI / 180
              const dLat = rad(Number(station.latitude) - latitude), dLon = rad(Number(station.longitude) - longitude)
              const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(latitude)) * Math.cos(rad(Number(station.latitude))) * Math.sin(dLon / 2) ** 2
              return 12742 * Math.asin(Math.sqrt(a))
            }
            stations.sort((a, b) => distance(a) - distance(b))
            const station = stations.find(item => distance(item) <= 100) || stations[0]
            if (station) {
              const date = new Date(now() + 330 * 60000)
              date.setUTCMinutes(0, 0, 0)
              const stationHour = `${date.toISOString().slice(0, 10)}T${date.toISOString().slice(11, 13)}:00:00Z`
              const payload = Buffer.from(JSON.stringify({ station_id: station.id, date: stationHour })).toString('base64')
              const dataResponse = await request('https://airquality.cpcb.gov.in/aqi_dashboard/aqi_all_Parameters', {
                method: 'POST', headers, body: payload, signal: AbortSignal.timeout(Number(process.env.API_TIMEOUT_MS) || 5000), redirect: 'error'
              })
              const data = await decode(dataResponse)
              const index = data.airQualityIndex
              const aqiValue = Number(typeof index === 'object' ? index?.aqi ?? index?.value ?? index?.index : index)
              const readings = (data.metrics || []).filter(metric => metric && Number.isFinite(Number(metric.avg)) && metric.name).map(metric => ({ pollutant: metric.name, value: Number(metric.avg), unit: metric.unit || '', measuredAt: metric.avgDesc || data.lastUpdate || date.toISOString() }))
              if (Number.isFinite(aqiValue) || readings.length) {
                return send(200, { source: 'CPCB', measured: true, station: station.name, city: station.cityID || '', distanceKm: Math.round(distance(station) * 10) / 10, latitude: Number(station.latitude), longitude: Number(station.longitude), aqi: Number.isFinite(aqiValue) ? aqiValue : null, category: typeof index === 'object' ? index?.category || index?.status || '' : '', measuredAt: data.lastUpdate || stationHour, readings })
              }
            }
          } catch (error) { console.warn('CPCB live AQI unavailable:', error.name) }
        }
        const key = process.env.OPENAQ_API_KEY
        if (!key) return send(503, { error: inIndia ? 'CPCB station has no current reportable reading.' : 'Measured station feed is not configured outside India.', source: inIndia ? 'CPCB' : 'OpenAQ' })
        const headers = { 'X-API-Key': key, Accept: 'application/json' }
        const nearbyUrl = new URL('https://api.openaq.org/v3/locations')
        nearbyUrl.searchParams.set('coordinates', `${latitude},${longitude}`)
        nearbyUrl.searchParams.set('radius', '25000')
        nearbyUrl.searchParams.set('limit', '100')
        const nearbyResponse = await request(nearbyUrl, { headers, signal: AbortSignal.timeout(Number(process.env.API_TIMEOUT_MS) || 5000), redirect: 'error' })
        if (!nearbyResponse.ok) throw Error('OpenAQ locations unavailable')
        const nearby = await nearbyResponse.json()
        const locations = (nearby.results || []).filter(x => Number.isFinite(x.id) && Number.isFinite(x.coordinates?.latitude) && Number.isFinite(x.coordinates?.longitude))
        const distance = (x) => {
          const rad = n => n * Math.PI / 180
          const dLat = rad(x.coordinates.latitude - latitude), dLon = rad(x.coordinates.longitude - longitude)
          const a = Math.sin(dLat/2)**2 + Math.cos(rad(latitude))*Math.cos(rad(x.coordinates.latitude))*Math.sin(dLon/2)**2
          return 12742 * Math.asin(Math.sqrt(a))
        }
        locations.sort((a,b) => distance(a)-distance(b))
        for (const station of locations.slice(0, 8)) {
          const latestResponse = await request(`https://api.openaq.org/v3/locations/${station.id}/latest?limit=100`, { headers, signal: AbortSignal.timeout(Number(process.env.API_TIMEOUT_MS) || 5000), redirect: 'error' })
          if (!latestResponse.ok) continue
          const latest = await latestResponse.json()
          const readings = (latest.results || []).filter(x => Number.isFinite(x.value) && x.datetime?.utc && x.parameter?.name)
          if (!readings.length) continue
          const timestamp = Math.max(...readings.map(x => Date.parse(x.datetime.utc)).filter(Number.isFinite))
          if (!Number.isFinite(timestamp) || now() - timestamp > 6 * 3600000 || timestamp > now() + 300000) continue
          return send(200, {
            source: 'OpenAQ', measured: true, station: station.name, aqi: null,
            distanceKm: Math.round(distance(station) * 10) / 10,
            latitude: station.coordinates.latitude, longitude: station.coordinates.longitude,
            measuredAt: new Date(timestamp).toISOString(),
            readings: readings.filter(x => Date.parse(x.datetime.utc) === timestamp).map(x => ({ pollutant: x.parameter.name, value: x.value, unit: x.parameter.units || '', measuredAt: x.datetime.utc }))
          })
        }
        return send(404, { error: 'No nearby station has a reading from the last six hours.', source: 'OpenAQ' })
      }

      // ======================================
      // EXISTING API ROUTES
      // ======================================

      if (path !== '/api/planner' && !routes.has(path)) {
        return send(404, {
          error: 'Unknown endpoint'
        })
      }

      let location = {}

      if (query) {
        const latitude = Number(p.get('latitude'))
        const longitude = Number(p.get('longitude'))

        if (
          path.startsWith('/api/map/') ||
          p.size !== 2 ||
          !['latitude', 'longitude'].every(k =>
            /^-?\d{1,3}(\.\d{1,12})?$/.test(p.get(k))
          ) ||
          Math.abs(latitude) > 90 ||
          Math.abs(longitude) > 180
        ) {
          return send(400, {
            error: 'Expected a valid latitude and longitude.'
          })
        }

        location = { latitude, longitude }
      }

      // ======================================
      // SMART PLANNER
      // ======================================

      if (
        path === '/api/weather' ||
        path === '/api/planner'
      ) {
        const data = await get('/api/weather', location)
        const planner = buildPlanner(data, location, now())

        return send(
          200,
          path === '/api/planner'
            ? planner
            : { ...data, planner }
        )
      }

      if (path === '/api/air-quality' || path === '/api/map/air') {
        return await serveAir(req, res, send, air, {
          ...routes.get(path)[1],
          ...location
        })
      }

      send(200, await get(path, location))

    } catch (error) {
      const timedOut =
        error.name === 'TimeoutError' ||
        error.name === 'AbortError'

      console.warn('Forecast request failed:', error.message)

      send(timedOut ? 504 : 502, {
        error: timedOut
          ? 'Provider timed out'
          : 'Data unavailable'
      })
    }
  })
}

// ==========================================
// START SERVER
// ==========================================

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const server = createApi()

  server.on('error', error => {
    console.error(
      error.code === 'EADDRINUSE'
        ? 'Port 4000 is already in use.'
        : error.message
    )

    process.exitCode = 1
  })

  server.listen(4000, '127.0.0.1', () => {
    console.log('====================================')
    console.log('Zephyra Backend Started Successfully')
    console.log('====================================')
    console.log('Server: http://127.0.0.1:4000')
    console.log('Health: http://127.0.0.1:4000/api/health')
    console.log('====================================')
  })
}
