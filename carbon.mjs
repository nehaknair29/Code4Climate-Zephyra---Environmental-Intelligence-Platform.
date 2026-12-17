import { verifyToken } from './auth.mjs'
import { pool } from './db.mjs'

const factors = { fuel: 2.348, power: 0.727, rice: 4.45, waste: 0.551 }
const fields = Object.keys(factors)
const monthPattern = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/
const maxTarget = 99999999999.999
const maxBodyBytes = 128 * 1024
const maxImportMonths = 240

const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5))
const decimal = value => Number(value.toFixed(3))
const numberOrNull = value => value == null ? null : Number(value)

function normalize(record) {
  if (typeof record?.month !== 'string' || !monthPattern.test(record.month)) return null

  const values = {}
  for (const key of [...fields, 'goal']) {
    const raw = record[key]
    if (raw == null || raw === '') {
      values[key] = null
      continue
    }
    if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null
    const value = Number(raw)
    if (!Number.isFinite(value) || value < 0 || value > (key === 'goal' ? maxTarget : 1000000)) return null
    values[key] = decimal(value)
  }

  const hasQuantities = fields.some(key => values[key] !== null)
  if (!hasQuantities && values.goal === null) return null

  return {
    month: record.month,
    ...values,
    total: hasQuantities
      ? decimal(fields.reduce((sum, key) => sum + (values[key] ?? 0) * factors[key], 0))
      : null
  }
}

const recordsSql = `
  SELECT DATE_FORMAT(months.month, '%Y-%m') AS month,
         r.petrol_litres AS fuel, r.electricity_kwh AS power,
         r.rice_kg AS rice, r.food_waste_kg AS waste,
         r.total_emissions AS total, g.target_emissions AS goal
  FROM (
    SELECT record_month AS month FROM carbon_records
      WHERE user_id = ? AND record_month BETWEEN ? AND ?
    UNION
    SELECT goal_month AS month FROM carbon_goals
      WHERE user_id = ? AND goal_month BETWEEN ? AND ?
  ) AS months
  LEFT JOIN carbon_records AS r ON r.user_id = ? AND r.record_month = months.month
  LEFT JOIN carbon_goals AS g ON g.user_id = ? AND g.goal_month = months.month
  ORDER BY months.month
`

async function writeRecords(userId, records, importing) {
  const db = await pool.getConnection()
  try {
    await db.beginTransaction()
    for (const record of records) {
      const date = record.month + '-01'
      if (record.total !== null) {
        await db.execute(
          `INSERT INTO carbon_records
            (user_id, record_month, petrol_litres, electricity_kwh, rice_kg, food_waste_kg, total_emissions)
            VALUES (?, ?, ?, ?, ?, ?, ?) AS incoming
            ON DUPLICATE KEY UPDATE ${importing ? 'id = carbon_records.id' : `
              petrol_litres = incoming.petrol_litres, electricity_kwh = incoming.electricity_kwh,
              rice_kg = incoming.rice_kg, food_waste_kg = incoming.food_waste_kg,
              total_emissions = incoming.total_emissions`}`,
          [userId, date, record.fuel, record.power, record.rice, record.waste, record.total]
        )
      } else if (!importing) {
        await db.execute('DELETE FROM carbon_records WHERE user_id = ? AND record_month = ?', [userId, date])
      }
      if (record.goal !== null) {
        await db.execute(
          `INSERT INTO carbon_goals (user_id, goal_month, target_emissions)
            VALUES (?, ?, ?) AS incoming
            ON DUPLICATE KEY UPDATE ${importing ? 'id = carbon_goals.id' : 'target_emissions = incoming.target_emissions'}`,
          [userId, date, record.goal]
        )
      } else if (!importing) {
        await db.execute('DELETE FROM carbon_goals WHERE user_id = ? AND goal_month = ?', [userId, date])
      }
    }
    await db.commit()
  } catch (error) {
    await db.rollback()
    throw error
  } finally {
    db.release()
  }
}

export async function carbon(req, send, origins) {
  let userId
  try {
    const token = req.headers.cookie?.match(/(?:^|;\s*)zephyra=([^;]+)/)?.[1]
    const { sub } = verifyToken(token)
    userId = /^[1-9]\d{0,9}$/.test(sub) ? Number(sub) : null
  } catch {
    userId = null
  }
  if (!userId || userId > 4294967295) return send(401, { error: 'Please sign in' })

  if (req.method === 'GET') {
    const query = new URL(req.url, 'http://localhost').searchParams
    const month = query.get('month')
    const from = month ?? query.get('from')
    const to = month ?? query.get('to')
    if (!monthPattern.test(from) || !monthPattern.test(to) ||
      query.size !== (month ? 1 : 2) || monthIndex(to) < monthIndex(from) ||
      monthIndex(to) - monthIndex(from) > 11) {
      return send(400, { error: 'Select a valid month or a range of up to 12 months.' })
    }
    const first = from + '-01'
    const last = to + '-01'
    const [rows] = await pool.execute(recordsSql, [userId, first, last, userId, first, last, userId, userId])
    const records = rows.map(({ month: key, ...values }) => ({
      month: key,
      ...Object.fromEntries(Object.entries(values).map(([field, value]) => [field, numberOrNull(value)]))
    }))
    return send(200, { records })
  }

  if (req.method !== 'POST') return send(405, { error: 'Use GET or POST' })
  if (!origins.has(req.headers.origin)) return send(403, { error: 'Unexpected origin' })
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
    return send(415, { error: 'Send JSON' })
  }
  let bytes = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > maxBodyBytes) {
      req.resume()
      return send(413, { error: 'Request too large' })
    }
    chunks.push(chunk)
  }

  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return send(400, { error: 'Invalid JSON' })
  }
  const importing = Array.isArray(body?.records)
  const input = importing ? body.records : [body]
  if (!input.length || input.length > maxImportMonths) {
    return send(400, { error: 'Choose up to 240 months to import.' })
  }
  const records = input.map(normalize)
  if (!records.every(Boolean) || new Set(records.map(record => record.month)).size !== records.length) {
    return send(400, { error: 'Check your months, quantities and targets.' })
  }
  records.sort((a, b) => a.month.localeCompare(b.month))
  await writeRecords(userId, records, importing)
  return send(200, importing ? { ok: true } : { record: records[0] })
}
