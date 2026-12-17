import { useLanguage } from '../i18n/useLanguage'
import { useEffect, useState } from 'react'
import { Bike, Footprints, Shirt, Sprout, RefreshCw, Check, Clock, CloudRain, Wind, Sun, Thermometer } from 'lucide-react'
import { Link } from 'react-router-dom'
import Sidebar from '../components/Sidebar'
import { getAirQuality, getWeather } from '../services/weatherService'
import { localDateTime } from '../services/location'
import { formatTemperature, usePreferences } from '../preferences/usePreferences'
import { DataError, Skeleton } from '../components/Feedback'

const activities = [
  {name:'Jogging', icon:Footprints, ideal:20, wind:22, rain:30, hours:1},
  {name:'Cycling', icon:Bike, ideal:22, wind:18, rain:25, hours:1},
  {name:'Drying clothes', icon:Shirt, ideal:31, wind:28, rain:15, hours:2, drying:true},
  {name:'Gardening', icon:Sprout, ideal:24, wind:24, rain:35, hours:1}
]
const clock = (h, locale) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
  .format(Date.UTC(2000, 0, 1, h))
const dateText = (d, locale) => new Date(d+'T12:00:00').toLocaleDateString(locale,{day:'numeric',month:'short'})
const fieldTime = (d,h) => d+'T'+String(h).padStart(2,'0')+':00'

function rank(h, day, a, now, airByTime) {
  const candidates = []
  let missing = false
  let remaining = 0, missingAir = 0, blocked = 0, highest = 0
  for (let start=a.drying?8:6; start+a.hours <= (a.drying?18:20); start++) {
    if (fieldTime(day,start) < now) continue
    remaining++
    const hours = []
    for (let t=start; t<start+a.hours; t++) {
      const i = h.time.indexOf(fieldTime(day,t))
      // Rain probability covers the hour ending at the forecast timestamp.
      const end = h.time.indexOf(fieldTime(day,t+1))
      const temp = h.temperature_2m?.[i]
      const rain = h.precipitation_probability?.[end]
      const wind = h.wind_speed_10m?.[i]
      const uv = h.uv_index?.[i]
      const raw = airByTime.get(fieldTime(day,t))
      const aqi = Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null
      if (i < 0 || end < 0 || ![temp,rain,wind,uv].every(Number.isFinite) || rain < 0 || rain > 100 || wind < 0 || uv < 0) {
        missing = true
        break
      }
      if (rain>a.rain || wind>a.wind || (a.drying ? temp<20 : temp>32 || uv>5)) break
      const loss = a.drying
        ? rain + 2*Math.max(0,31-temp) + Math.max(0,10-wind)
        : rain + 2*Math.abs(temp-a.ideal) + 3*uv + wind/2
      hours.push({temp,rain,wind,uv,loss,aqi})
    }
    if (hours.length !== a.hours) continue
    const average = k => hours.reduce((sum,x)=>sum+x[k],0)/hours.length
    const peak = k => Math.max(...hours.map(x=>x[k]))
    const known = hours.map(hour=>hour.aqi).filter(Number.isFinite)
    const aqi = known.length === a.hours ? peak('aqi') : null
    highest = Math.max(highest, ...known)
    if (aqi === null) {
      missingAir++
      if (!a.drying) continue
    }
    // Product preferences, not a clinical risk calculation.
    if (!a.drying && aqi > 150) {
      blocked++
      continue
    }
    const penalty = !a.drying && aqi > 100 ? 10 + (aqi - 100) * 0.4 : 0
    const score = Math.max(0, Math.round(100 - average('loss') - penalty))
    candidates.push({start,end:start+a.hours,temp:Math.round(average('temp')*10)/10,
      rain:peak('rain'),wind:peak('wind'),uv:peak('uv'),score,aqi,peakKnown:Math.max(0,...known)})
  }
  const best = []
  for (const slot of candidates.sort((x,y)=>y.score-x.score || (a.drying ? 0 : x.aqi-y.aqi) || x.start-y.start)) {
    if (best.every(x=>slot.start>=x.end || slot.end<=x.start)) best.push(slot)
    if (best.length===3) break
  }
  return {best,missing,remaining,missingAir,blocked,highest}
}

const row = {display:'flex',alignItems:'center',flexWrap:'wrap',gap:12,justifyContent:'space-between'}
const grid = size => ({display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min('+size+'px,100%),1fr))',gap:12})
const card = {border:'1px solid #dbe7df',borderRadius:18,background:'#fff',minWidth:0}
const hint = {color:'#526b60',fontSize:14,lineHeight:1.6}
const heading = {fontSize:19,fontWeight:700,margin:'24px 0 12px'}
const option = active => ({
  ...card,font:'inherit',cursor:'pointer',padding:14,textAlign:'start',
  color:active?'#104c39':'#24483b',background:active?'#e2f4e8':'#fff',
  borderColor:active?'#207458':'#dbe7df',boxShadow:active?'inset 0 0 0 1px #207458':'none'
})

function Slot({slot,first,day,activity}) {
  const { language, t } = useLanguage()
  const { unit } = usePreferences()
  const {start,end,temp,rain,wind,uv,score,aqi}=slot
  const details = [
    [Thermometer,'Temperature',formatTemperature(temp, { unit, locale: language.locale })],
    [CloudRain,'Rain chance',rain+'%'],[Wind,'Wind speed',wind+' km/h'],[Sun,'UV index',uv],
    [Wind, 'US AQI', aqi ?? '—'],
  ]
  return <article style={{...card,padding:'clamp(18px,3vw,30px)',marginBottom:14,
    background:first?'linear-gradient(115deg,#103a30,#226750)':'white',color:first?'white':'#173b2e'}}>
    <div style={row}>
      <div>
        <div style={{fontSize:12,fontWeight:700,letterSpacing:1.1,color:first?'#c5efd5':'#547466'}}>
          {t(first?'Best match':'Alternative')} · {dateText(day, language.locale)} · {t(activity.name)}
        </div>
        <h3 style={{fontSize:first?'clamp(26px,3vw,38px)':22,letterSpacing:-0.7,margin:'6px 0',fontWeight:700}}>
          <bdi>{clock(start, language.locale)} – {clock(end, language.locale)}</bdi>
        </h3>
      </div>
      <div style={{background:first?'#ffffff19':'#edf5f0',borderRadius:14,padding:'10px 16px',minWidth:128}}>
        <div style={{fontSize:12}}>{t(activity.drying ? 'Weather fit' : 'Activity fit')}</div>
        <strong style={{fontSize:24}}>{score}</strong> / 100
        <div style={{height:5,background:first?'#ffffff40':'#c5dece',borderRadius:10,marginTop:5}}>
          <div style={{height:5,width:score+'%',borderRadius:10,background:first?'#bcf6ac':'#267656'}}/>
        </div>
      </div>
    </div>
    <div style={{...grid(114),marginTop:18,borderTop:first?'1px solid #ffffff35':'1px solid #e3ece5',paddingTop:16}}>
      {details.map(([Icon,label,val])=><div key={label}>
        <div style={{display:'flex',gap:6,alignItems:'center',fontSize:13}}><Icon size={15}/>{t(label)}</div>
        <strong style={{display:'block',marginTop:5,fontSize:18}}>{val}</strong>
      </div>)}
    </div>
    {slot.peakKnown > 100 && <p style={{marginTop:14,fontWeight:650}}>
      {t('US AQI')} {slot.peakKnown} · {t(slot.peakKnown > 300 ? 'Hazardous' : slot.peakKnown > 200 ? 'Very unhealthy' : slot.peakKnown > 150 ? 'Unhealthy' : 'Unhealthy for sensitive groups')}
    </p>}
  </article>
}

export default function Planner() {
  const { location } = usePreferences()
  const key = JSON.stringify([location.name, location.latitude, location.longitude, location.timezone])
  return <CityPlanner key={key} />
}

function CityPlanner() {
  const { language, t } = useLanguage()
  const { location, unit } = usePreferences()
  const [index,select] = useState(0)
  const [chosen,choose] = useState('')
  const [hourly,setHourly] = useState(null)
  const [air, setAir] = useState(null)
  const [now,setNow] = useState(Date.now)
  const [request,retry] = useState(0)
  const tick = Math.floor(now/900000)
  useEffect(()=>{
    const update = ()=>setNow(Date.now())
    const timer = setInterval(update,30000)
    window.addEventListener('focus',update)
    return ()=>{clearInterval(timer);window.removeEventListener('focus',update)}
  },[])
  useEffect(()=>{
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const [weather, quality] = await Promise.allSettled([
        getWeather(location, { signal }),
        getAirQuality(location, { hourly: 'us_aqi', signal })
      ])
      if (signal.aborted) return
      const h = weather.value?.hourly
      const timezone = weather.value?.timezone
      const aq = quality.value?.hourly
      const zone = quality.value?.timezone
      const aligned = !zone || !timezone || zone === timezone ||
        (['Asia/Kolkata','Asia/Calcutta'].includes(zone) && ['Asia/Kolkata','Asia/Calcutta'].includes(timezone))
      setHourly(Array.isArray(h?.time) && h.time.length ? {readings:h,timezone} : false)
      setAir(aligned && Array.isArray(aq?.time) && aq.time.length && Array.isArray(aq.us_aqi) ? aq : false)
    }
    load()
    return ()=>controller.abort()
  },[tick, request, location])
  const current = localDateTime(hourly?.timezone || location.timezone, now)
  const today=current.slice(0,10)
  const readings = hourly?.readings
  const days=readings ? [...new Set(readings.time.map(t=>t.slice(0,10)))].filter(d=>d>=today).slice(0,7) : []
  const airByTime = new Map()
  air?.time?.forEach((time, i) => {
    // Never substitute a current reading or another hour for a missing forecast.
    if (typeof time !== 'string') return
    const key = time.replace(/T(\d{2}):00:00$/, 'T$1:00')
    airByTime.set(key, airByTime.has(key) ? null : air.us_aqi[i])
  })
  const day=days.includes(chosen)?chosen:days[0]
  const a=activities[index]
  const result=day && rank(readings,day,a,current,airByTime)
  const next=days.find(d=>d>day && rank(readings,d,a,current,airByTime).best.length)
  const temperature = value => formatTemperature(value, { unit, locale: language.locale })
  return <div className="app-layout">
    <Sidebar/>
    <main id="main-content" tabIndex={-1} className="main-content" style={{flex:1,minWidth:0,padding:'clamp(16px,3vw,42px)',fontFamily:'Inter,system-ui,sans-serif',background:'#f5f8f6',color:'#173b2e',lineHeight:1.45}}>
      <div style={{maxWidth:1100,margin:'0 auto'}}>
        <header style={row}>
          <div>
            <div style={{...hint,fontSize:12,letterSpacing:1.5,fontWeight:650}}><bdi>{t(location.name)}</bdi></div>
            <h1 style={{margin:'4px 0',fontSize:'clamp(27px,3vw,36px)',letterSpacing:-1,fontWeight:750}}>{t('Smart Planner')}</h1>
            <p style={hint}>{t('Choose an activity and a day to compare time slots.')}</p>
          </div>
          <button disabled={hourly===null} onClick={()=>{setHourly(null);setAir(null);setNow(Date.now());retry(n=>n+1)}}
            style={{...option(false),...row,background:'#174e3b',color:'white',fontSize:14,borderRadius:12}}>
            <RefreshCw size={16}/>{t(hourly===null?'Updating…':'Refresh')}
          </button>
        </header>
        <h2 style={heading}>{t("Choose an activity")}</h2>
        <div style={grid(135)}>
          {activities.map(({name,icon:Icon,hours},i)=>
            <button key={name} aria-pressed={index===i} onClick={()=>select(i)} style={option(index===i)}>
              <span style={row}><Icon size={25}/>{index===i && <Check size={18}/>}</span>
              <strong style={{display:'block',margin:'12px 0 4px',fontSize:16}}>{t(name)}</strong>
              <span style={{...hint,display:'flex',alignItems:'center',gap:6}}><Clock size={14}/>{hours*60} min</span>
            </button>)}
        </div>
        {!day ? (hourly===null ? <Skeleton /> : <DataError />) : <>
          <h2 style={heading}>{t("Choose a day")}</h2>
          <div style={grid(100)}>
            {days.map(d=><button key={d} aria-pressed={d===day} onClick={()=>choose(d)}
              style={{...option(d===day),textAlign:'center',padding:'12px 6px',background:d===day?'#18523e':'white',color:d===day?'white':'#234638'}}>
              <strong style={{display:'block'}}>{d===today?t('Today'):new Date(d+'T12:00:00').toLocaleDateString(language.locale,{weekday:'short'})}</strong>
              <span style={{fontSize:13}}>{dateText(d, language.locale)}</span>
            </button>)}
          </div>
          <h2 style={heading}>{t("Recommended times")}</h2>

          <div aria-live="polite">
            {result.highest > 150 && <aside role="status" style={{...card,marginBottom:16,padding:18,
              background:result.highest>300?'#50192d':'#fff1e9',color:result.highest>300?'white':'#84290e'}}>
              <strong>{t('Peak US AQI in weather-matched hours')} · {result.highest} · {t(result.highest>300?'Hazardous':result.highest>200?'Very unhealthy':'Unhealthy')}</strong>
              <p>{t(a.drying ? 'Drying times are based on weather alone. Check air quality before going outside.'
                : 'Hours above 150 are excluded. Consider an indoor activity instead.')}</p>
            </aside>}
            {(result.missingAir > 0 || air === false) && <p role="status" style={{...card,padding:14,marginBottom:14}}>
              {t(a.drying ? 'Some AQI readings are unavailable. Drying scores use weather only.'
                : 'Hours without an AQI forecast are excluded. Try another day or refresh later.')}
            </p>}
            {result.best.map((slot,i)=><Slot key={slot.start} slot={slot} day={day} first={i===0} activity={a}/>)}
            {!result.best.length && <div style={{...card,padding:22}}>
              <strong>{t(!result.remaining ? 'No full time slots left today.' : result.blocked ? 'No outdoor matches. Try an indoor activity.' : 'No matching time slots.')}</strong>
              <div style={{marginTop:12}}>{next?<button style={option(true)} onClick={()=>choose(next)}>{t('Show matches for {date}', { date: dateText(next, language.locale) })}</button>:t('Try another activity or check again later.')}</div>
            </div>}
            {result.missing && <p style={hint}>{t('Missing data')}</p>}
          </div>
          <details style={{...card,...hint,padding:18,marginTop:16}}>
            <summary style={{cursor:'pointer',fontWeight:700,color:'#174e3b'}}>{t(a.drying ? 'How the weather score works' : 'How the activity score works')}</summary>
            <p style={{margin:'12px 0'}}>{t('Rain limit: {rain}%. Wind limit: {wind} km/h.', { rain: a.rain, wind: a.wind })}</p>
            <p>{a.drying
              ? t('Drying needs two hours and at least {temperature}.', { temperature: temperature(20) })
              : t('The planner favours lower UV, lower US AQI and temperatures near {temperature}.', { temperature: temperature(a.ideal) })}</p>
            {!a.drying && <p style={{marginTop:10}}>{t('US AQI up to 100 has no penalty. From 101 to 150, subtract 10 points plus 0.4 per point above 100. Higher readings and missing forecasts are excluded. Ties favour lower AQI, then earlier starts.')}</p>}
          </details>
          <footer style={{...hint,marginTop:18}}>
            {t('Scores compare forecast conditions for planning. Check official warnings separately.')}
            <div style={{...row,justifyContent:'flex-start',marginTop:8}}>
              <Link style={{textDecoration:'underline'}} to="/air-quality">{t('Air Quality')}</Link>
              <Link style={{textDecoration:'underline'}} to="/safety">{t('Safety Watch')}</Link>
              <a style={{textDecoration:'underline'}} href="https://open-meteo.com/">Open-Meteo</a>
            </div>
          </footer>
        </>}
      </div>
    </main>
  </div>
}