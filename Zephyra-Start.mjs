import fs from 'node:fs'
import {execFileSync as run} from 'node:child_process'
import {basename,dirname,resolve} from 'node:path'
import {tmpdir} from 'node:os'

const files = {}

const api = 'backend/saved.mjs'
const ui = 'frontend/src/components/Saved.jsx'

console.log('Preparing Zephyra installation...')

// ========================================
// BACKEND
// ========================================

files[api] = String.raw`
import {pool} from './db.mjs'
import {verifyToken} from './auth.mjs'

export async function saved(req,send,origins){

  let id

  try {
    id = Number(
      verifyToken(
        req.headers.cookie
        ?.match(/(?:^|;\s*)zephyra=([^;]+)/)?.[1]
      ).sub
    )
  } catch {}

  if(!Number.isSafeInteger(id) || id < 1)
    return send(401,{error:'Sign in again'})

  const db = await pool.getConnection()

  const query = async(sql,args=[]) =>
    (await db.execute(sql,[id,...args]))[0]

  const rules = async() =>
    (await query(
      'SELECT enabled,aqi_threshold AS aqi,temperature_threshold AS temp,rain_threshold AS rain,uv_threshold AS uv FROM alert_preferences WHERE user_id=?'
    ))[0] || {
      enabled:0,
      aqi:101,
      temp:32,
      rain:60,
      uv:8
    }

  try {

    if(req.method === 'POST'){

      if(
        !origins.has(req.headers.origin) ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return send(403,{error:'Invalid origin or format'})

      let raw = ''
      let b

      req.setEncoding('utf8')

      for await(const c of req){
        raw += c

        if(raw.length > 8192)
          return send(413,{error:'Too large'})
      }

      try {
        b = JSON.parse(raw)
      } catch {
        return send(400,{error:'Invalid JSON'})
      }

      if(b?.id !== id)
        return send(409,{error:'Account changed. Reload.'})

      await db.beginTransaction()

      const check = x => {
        if(!x) throw Error('Invalid input')
      }

      check(
        (await query(
          'SELECT id FROM users WHERE id=? FOR UPDATE'
        )).length
      )

      const {
        action,item,location:l,
        activity,day,start,end,score
      } = b

      const keys = ['aqi','temp','rain','uv']

      if(['savePlace','savePlan','check'].includes(action)){
        check(
          typeof l?.name === 'string' &&
          l.name.trim() &&
          l.name.length <= 150 &&
          Number.isFinite(l.latitude) &&
          Math.abs(l.latitude) <= 90 &&
          Number.isFinite(l.longitude) &&
          Math.abs(l.longitude) <= 180
        )
      }

      const note = (title,message) =>
        query(
          'INSERT INTO notifications(user_id,title,message) VALUES(?,?,?)',
          [title,message]
        )

      // SAVE FAVOURITE CITY

      if(action === 'savePlace'){

        const j = JSON.stringify(l)

        await query(
          'INSERT INTO saved_locations(user_id,city,latitude,longitude,location_json) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE city=?,location_json=?',
          [l.name,l.latitude,l.longitude,j,l.name,j]
        )

      }

      // SAVE PLANNED ACTIVITY

      else if(action === 'savePlan'){

        check(
          [
            'Cycling',
            'Jogging',
            'Gardening',
            'Drying clothes'
          ].includes(activity) &&
          typeof day === 'string' &&
          /^\d{4}-\d\d-\d\d$/.test(day) &&
          Number.isFinite(Date.parse(day)) &&
          new Date(day).toISOString().startsWith(day)
        )

        check(
          [start,end,score].every(Number.isInteger) &&
          start >= 0 &&
          end < 24 &&
          end-start === (activity === 'Drying clothes'?2:1) &&
          score >= 0 &&
          score <= 100
        )

        const time = n =>
          String(n).padStart(2,'0') + ':00'

        const args = [
          activity,
          l.name,
          day,
          time(start)
        ]

        const existing = await query(
          'SELECT id FROM planned_activities WHERE user_id=? AND activity=? AND city=? AND activity_date=? AND start_time=?',
          args
        )

        if(!existing.length){

          await query(
            'INSERT INTO planned_activities(user_id,activity,city,activity_date,start_time,end_time,weather_score) VALUES(?,?,?,?,?,?,?)',
            [...args,time(end),score]
          )

          await note(
            'Plan saved',
            args.join(' / ')
          )
        }
      }

      // SAVE ALERT PREFERENCES

      else if(action === 'rules'){

        const r = b.rules

        check(
          typeof r?.enabled === 'boolean' &&
          keys.every((k,i)=>
            Number.isInteger(r[k]) &&
            r[k] >= 1 &&
            r[k] <= [500,60,100,20][i]
          )
        )

        const v = [
          Number(r.enabled),
          ...keys.map(k=>r[k])
        ]

        await query(
          'INSERT INTO alert_preferences(user_id,enabled,aqi_threshold,temperature_threshold,rain_threshold,uv_threshold) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE enabled=?,aqi_threshold=?,temperature_threshold=?,rain_threshold=?,uv_threshold=?',
          [...v,...v]
        )
      }

      // CHECK ENVIRONMENTAL ALERTS

      else if(action === 'check'){

        const r = await rules()

        if(Number(r.enabled)){

          for(const k of keys){

            const v = b.readings?.[k]

            if(
              r[k] == null ||
              !Number.isFinite(v) ||
              v < Number(r[k])
            ) continue

            const title = {
              aqi:'US AQI',
              temp:'Temperature C',
              rain:'Next-hour rain %',
              uv:'UV index'
            }[k] + ' alert'

            const city = l.name + ' - '

            const prior = await query(
              'SELECT id FROM notifications WHERE user_id=? AND title=? AND LEFT(message,CHAR_LENGTH(?))=? AND created_at>=DATE_SUB(NOW(),INTERVAL 6 HOUR) LIMIT 1',
              [title,city,city]
            )

            if(!prior.length){
              await note(
                title,
                city + v +
                ' (forecast threshold ' +
                r[k] + ')'
              )
            }
          }
        }
      }

      // MARK ALL NOTIFICATIONS READ

      else if(action === 'readAll'){

        await query(
          'UPDATE notifications SET is_read=1 WHERE user_id=? AND is_read=0'
        )
      }

      // REMOVE SAVED ITEMS

      else {

        check(
          Number.isSafeInteger(item) &&
          item > 0 &&
          ['read','removePlan','removePlace'].includes(action)
        )

        await query({
          read:
            'UPDATE notifications SET is_read=1 WHERE user_id=? AND id=?',

          removePlan:
            'DELETE FROM planned_activities WHERE user_id=? AND id=?',

          removePlace:
            'DELETE FROM saved_locations WHERE user_id=? AND id=?'

        }[action],[item])
      }

      await db.commit()

    } else if(req.method !== 'GET'){

      return send(405,{error:'Use GET or POST'})
    }

    // RETRIEVE ACCOUNT INFORMATION

    const places = await query(
      'SELECT id,city,location_json FROM saved_locations WHERE user_id=? ORDER BY id DESC'
    )

    const plans = await query(
      "SELECT id,activity,city,DATE_FORMAT(activity_date,'%Y-%m-%d') AS day,LEFT(start_time,5) AS starts,LEFT(end_time,5) AS ends,weather_score AS score FROM planned_activities WHERE user_id=? ORDER BY activity_date DESC,start_time DESC"
    )

    const notes = await query(
      'SELECT id,title,message,is_read,UNIX_TIMESTAMP(created_at) AS stamp FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100'
    )

    const [count] = await query(
      'SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND is_read=0'
    )

    return send(200,{
      id,
      places,
      plans,
      notes,
      unread:Number(count.n),
      rules:await rules()
    })

  } catch(e){

    await db.rollback()

    if(e.message === 'Invalid input')
      return send(400,{error:e.message})

    throw e

  } finally {

    db.release()
  }
}
`

// ========================================
// FRONTEND COMPONENTS
// ========================================

files[ui] = String.raw`
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef
} from 'react'

import {Session} from './AuthGate'
import {usePreferences} from '../preferences/usePreferences'

const C = createContext(null)

const box = {
  padding:18,
  margin:'14px 0',
  background:'white',
  color:'#124536',
  borderRadius:16,
  border:'1px solid #cde3d7',
  lineHeight:1.8
}

const btn = {
  padding:'8px 13px',
  margin:5,
  background:'#d9f4e5',
  color:'#124536',
  borderRadius:10,
  cursor:'pointer',
  fontWeight:600
}

const heading = {
  fontSize:20,
  fontWeight:700,
  marginTop:14
}

// SAVED DATA PROVIDER

export function SavedProvider({children}){

  const {user:{id}} = useContext(Session)

  const {location} = usePreferences()

  const [data,set] = useState(null)
  const [error,warn] = useState('')
  const [status,show] = useState('')
  const [tick,refresh] = useState(0)

  const seq = useRef(0)

  const send = useCallback(async body=>{

    const n = ++seq.current

    try {

      const r = await fetch('/api/auth/saved',{
        method:body?'POST':'GET',
        headers:{
          'Content-Type':'application/json'
        },
        body:body
          ? JSON.stringify({...body,id})
          : undefined,
        signal:AbortSignal.timeout(12000)
      })

      const d = await r.json()

      if(!r.ok || id !== d.id)
        throw Error(d.error || 'Reload your account')

      if(n === seq.current){
        set(d)
        warn('')
      }

    } catch(e){

      if(n === seq.current)
        warn(e.message)
    }

  },[id])

  useEffect(()=>{
    send()
  },[send])

  const enabled = Boolean(
    Number(data?.rules.enabled)
  )

  // CHECK ALERTS EVERY 30 MINUTES

  useEffect(()=>{

    if(!enabled) return

    let live = true

    async function check(){

      if(document.hidden) return

      const q = new URLSearchParams({
        latitude:location.latitude,
        longitude:location.longitude,
        timezone:location.timezone || 'auto'
      })

      async function read(path){

        const r = await fetch(
          '/api/v2/' + path + '&' + q,
          {signal:AbortSignal.timeout(12000)}
        )

        if(
          r.ok &&
          r.headers.get('X-Air-Stale') !== 'true'
        ) return r.json()
      }

      const [w,a] = await Promise.allSettled([
        read(
          'weather?current=temperature_2m&hourly=uv_index,precipitation_probability&forecast_hours=2'
        ),
        read('air?current=us_aqi')
      ])

      if(!live) return

      const readings = {
        aqi:a.value?.current?.us_aqi,
        temp:w.value?.current?.temperature_2m,
        uv:w.value?.hourly?.uv_index?.[0],
        rain:w.value?.hourly?.precipitation_probability?.[1]
      }

      const missing = Object.keys(readings)
        .filter(k=>!Number.isFinite(readings[k]))

      show(
        'Checked ' +
        new Date().toLocaleTimeString() +
        (missing.length
          ? ' / Unavailable: ' + missing.join(', ')
          : '')
      )

      await send({
        action:'check',
        location,
        readings
      })
    }

    const timer = setTimeout(check,500)
    const repeat = setInterval(check,1800000)

    return ()=>{
      live=false
      clearTimeout(timer)
      clearInterval(repeat)
    }

  },[location,enabled,tick,send])

  return (
    <C.Provider value={{
      data,
      send,
      location,
      status,
      error,
      check:()=>refresh(x=>x+1)
    }}>
      {children}
    </C.Provider>
  )
}

// SAVE SMART PLANNER SLOT

export function SaveSlot({slot,day,activity}){

  const {data,send,location,error} = useContext(C)

  const done = data?.plans.some(p=>
    p.city === location.name &&
    p.day === day &&
    p.activity === activity.name &&
    Number(p.starts.slice(0,2)) === slot.start
  )

  return (
    <div>
      <button
        style={btn}
        type="button"
        disabled={!data || done}
        onClick={()=>send({
          action:'savePlan',
          location,
          day,
          activity:activity.name,
          start:slot.start,
          end:slot.end,
          score:slot.score
        })}
      >
        {done?'Saved':'Save this slot'}
      </button>

      {error}
    </div>
  )
}

// SAVED ACTIVITY LIST

export function SavedPlans(){

  const {data,send,error} = useContext(C)

  return (
    <section style={box}>

      <strong style={heading}>
        My plans ({data?.plans.length ?? 0})
      </strong>

      {error}

      {data?.plans.length === 0 &&
        <p>Save a recommended time to see it here.</p>
      }

      {data?.plans.map(p=>
        <div key={p.id} style={{
          padding:12,
          borderBottom:'1px solid #dcebe3'
        }}>

          <strong>{p.activity}</strong>

          <p>
            {p.city} / {p.day}
          </p>

          <p>
            {p.starts} - {p.ends} local
            {' / '}Score: {p.score}/100
          </p>

          <button
            style={btn}
            type="button"
            onClick={()=>{
              if(window.confirm('Remove this plan?')){
                send({
                  action:'removePlan',
                  item:p.id
                })
              }
            }}
          >
            Remove
          </button>

        </div>
      )}

    </section>
  )
}

// SETTINGS COMPONENT

export function SavedSettings(){

  const {
    data,
    send,
    location,
    error,
    status,
    check
  } = useContext(C)

  const {setLocation} = usePreferences()

  if(!data) return (
    <div style={box}>

      {error || 'Loading saved items...'}

      <button
        type="button"
        style={btn}
        onClick={()=>send()}
      >
        Retry
      </button>

    </div>
  )

  const r = data.rules

  return (
    <section style={box}>

      <p role="alert">{error}</p>

      <h2 style={heading}>
        Favourite locations
      </h2>

      <p>
        Save your selected location and coordinates
        to your account.
      </p>

      <button
        type="button"
        style={btn}
        onClick={()=>send({
          action:'savePlace',
          location
        })}
      >
        Save {location.name}
      </button>

      {data.places.map(p=>
        <div key={p.id}>

          <button
            type="button"
            style={btn}
            disabled={!p.location_json}
            onClick={()=>setLocation(
              typeof p.location_json === 'string'
                ? JSON.parse(p.location_json)
                : p.location_json
            )}
          >
            Use {p.city}
          </button>

          <button
            type="button"
            style={btn}
            onClick={()=>{
              if(window.confirm('Remove this favourite?')){
                send({
                  action:'removePlace',
                  item:p.id
                })
              }
            }}
          >
            Remove
          </button>

        </div>
      )}

      <hr style={{margin:'20px 0'}}/>

      <form
        key={JSON.stringify(r)}
        onSubmit={async e=>{

          e.preventDefault()

          const f = new FormData(e.currentTarget)

          const rules = {
            enabled:f.has('enabled')
          }

          for(const k of ['aqi','temp','rain','uv']){
            rules[k] = Number(f.get(k))
          }

          await send({
            action:'rules',
            rules
          })

          check()
        }}
      >

        <h2 style={heading}>
          Personal forecast alerts
        </h2>

        <label>
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={Boolean(Number(r.enabled))}
          />

          {' '}Enable automatic forecast checks
        </label>

        <p style={{fontSize:13}}>
          Checks every 30 minutes while the app is visible.
        </p>

        <div style={{
          display:'grid',
          gridTemplateColumns:
            'repeat(auto-fit,minmax(150px,1fr))',
          gap:12,
          margin:'15px 0'
        }}>

          {['aqi','temp','rain','uv'].map((k,i)=>

            <label key={k}>

              {[
                'US AQI',
                'Temperature (C)',
                'Rain (%)',
                'UV index'
              ][i]}

              <input
                style={{
                  border:'1px solid #abc',
                  padding:10,
                  width:'100%',
                  display:'block',
                  borderRadius:10,
                  boxSizing:'border-box'
                }}
                type="number"
                name={k}
                required
                min="1"
                max={[500,60,100,20][i]}
                defaultValue={
                  r[k] ?? [101,32,60,8][i]
                }
              />

            </label>
          )}

        </div>

        <button style={btn}>
          Save alerts
        </button>

        {!!Number(r.enabled) && (
          <>
            <button
              style={btn}
              type="button"
              onClick={check}
            >
              Check now
            </button>

            <p>{status}</p>
          </>
        )}

      </form>

      <hr style={{margin:'20px 0'}}/>

      <h2 style={heading}>
        Notifications ({data.unread} unread)
      </h2>

      <button
        style={btn}
        type="button"
        onClick={()=>send({action:'readAll'})}
      >
        Mark all read
      </button>

      <button
        style={btn}
        type="button"
        onClick={()=>send()}
      >
        Refresh
      </button>

      {data.notes.length === 0 &&
        <p>No notifications yet.</p>
      }

      {data.notes.map(n=>
        <div key={n.id} style={{
          background:Number(n.is_read)
            ? '#f4f7f5'
            : '#dff5e7',
          padding:14,
          borderRadius:12,
          marginTop:10
        }}>

          <strong>{n.title}</strong>

          <p>{n.message}</p>

          <small>
            {new Date(
              Number(n.stamp)*1000
            ).toLocaleString()}
          </small>

          {!Number(n.is_read) && (
            <button
              style={btn}
              type="button"
              onClick={()=>send({
                action:'read',
                item:n.id
              })}
            >
              Mark read
            </button>
          )}

        </div>
      )}

    </section>
  )
}
`

// ========================================
// AUTOMATIC SOURCE CODE UPDATES
// ========================================

function patch(file,changes){

  let s = fs.readFileSync(file,'utf8')

  for(const [a,b] of changes){

    if(s.includes(b)) continue

    if(s.split(a).length !== 2){
      throw Error(
        'Check ' + file +
        ' near ' + a +
        '. Nothing changed.'
      )
    }

    s = s.replace(a,b)
  }

  files[file] = s
}

const src = 'frontend/src/'

// CONNECT BACKEND ROUTE

patch('backend/authRoutes.mjs',[
  [
    "if (!['me',",
    "if (path === 'saved') return (await import('./saved.mjs')).saved(req,send,origins)\n  if (!['me',"
  ]
])

// CONNECT AUTHENTICATION

patch(src+'components/AuthGate.jsx',[
  [
    'const Session = createContext',
    'export const Session = createContext'
  ],
  [
    '<Session.Provider ',
    '<Session.Provider key={user.id} '
  ]
])

// CONNECT APP PROVIDER

patch(src+'App.jsx',[
  [
    'import { Component',
    "import { SavedProvider } from './components/Saved'\nimport { Component"
  ],
  [
    '<Pages />',
    '<SavedProvider><Pages /></SavedProvider>'
  ]
])

// CONNECT SETTINGS

patch(src+'pages/Settings.jsx',[
  [
    'import Sidebar',
    "import { SavedSettings } from '../components/Saved'\nimport Sidebar"
  ],
  [
    '</main>',
    '<SavedSettings /></main>'
  ]
])

// CONNECT SMART PLANNER

patch(src+'pages/Planner.jsx',[
  [
    'import Sidebar',
    "import { SavedPlans, SaveSlot } from '../components/Saved'\nimport Sidebar"
  ],
  [
    '</header>',
    '</header><SavedPlans />'
  ],
  [
    '</article>',
    '<SaveSlot slot={slot} day={day} activity={activity}/></article>'
  ]
])

// ========================================
// BACKUP EXISTING FILES
// ========================================

const backup = 'backup-saved-' + Date.now()

for(const f of [api,ui]){

  if(
    fs.existsSync(f) &&
    fs.readFileSync(f,'utf8') !== files[f]
  ){
    throw Error(
      'Existing file differs: ' + f +
      '. No files changed.'
    )
  }
}

for(const f in files){

  if(fs.existsSync(f)){

    fs.mkdirSync(
      backup + '/' + f.slice(0,f.lastIndexOf('/')),
      {recursive:true}
    )

    fs.copyFileSync(f,backup+'/'+f)
  }
}

console.log('Backup created:',backup)

const updated = []

const temp = fs.mkdtempSync(
  resolve(tmpdir(),'zephyra-test-')
)

try {

  for(const f in files){

    updated.push(f)

    fs.writeFileSync(f,files[f])

    console.log('Updated:',f)
  }

  console.log('Checking backend syntax...')

  for(const file of [
    api,
    'backend/authRoutes.mjs'
  ]){
    run(
      process.execPath,
      ['--check',file],
      {stdio:'inherit'}
    )
  }

  console.log('Checking frontend build...')

  run(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      'build',
      '--outDir',
      temp,
      '--logLevel',
      'error'
    ],
    {
      cwd:'frontend',
      stdio:'inherit'
    }
  )

  console.log('==================================')
  console.log('ZEPHYRA INSTALLATION SUCCESSFUL')
  console.log('==================================')
  console.log('Favourite locations installed')
  console.log('Saved activities installed')
  console.log('Alert preferences installed')
  console.log('Notifications installed')
  console.log('Frontend build passed')

} catch(e){

  console.log('Installation failed. Restoring files...')

  for(const f of updated){

    const original = backup + '/' + f

    if(fs.existsSync(original)){
      fs.copyFileSync(original,f)
    } else {
      fs.rmSync(f,{force:true})
    }
  }

  throw e

} finally {

  const cacheRoot = fs.realpathSync(tmpdir())
  const resolvedTemp = fs.realpathSync(temp)
  if (dirname(resolvedTemp) !== cacheRoot || !basename(resolvedTemp).startsWith('zephyra-test-')) {
    throw Error('Refusing to remove a directory outside the installer temp location')
  }
  fs.rmSync(resolvedTemp,{recursive:true,force:true})
}
