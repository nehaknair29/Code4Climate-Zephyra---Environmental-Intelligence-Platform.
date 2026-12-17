import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

dotenv.config({
  path: fileURLToPath(new URL('./.env', import.meta.url))
})

export const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,

  serverPublicKey: readFileSync(
    new URL('./public_key.pem', import.meta.url),
    'utf8'
  ),

  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 50,
  connectTimeout: 5000
})

if (import.meta.main) {
  try {
    const [tables] = await pool.query('SHOW TABLES')

    console.log('MySQL connected successfully!')
    console.log('Database:', process.env.DB_NAME)
    console.table(tables)

  } catch (error) {
    console.error('Connection failed:', error.message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
