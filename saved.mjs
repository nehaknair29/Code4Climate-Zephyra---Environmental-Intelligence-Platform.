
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
