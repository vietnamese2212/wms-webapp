// Biến môi trường để backend + bộ QA dùng DB tại máy thay cho staging.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LDB, API_PORT } from './lib.mjs'
export const FRONTEND_PORT = Number(process.env.QA_FE_PORT || 5180)  // frontend.mjs — gói giao diện bắn vào đây
export const BACKEND_PORT = 4100   // tách khỏi 4000 (backend tại máy trỏ staging)
export function localEnv() {
  const { serviceKey } = JSON.parse(readFileSync(join(LDB, 'secrets.json'), 'utf8'))
  return { ...process.env, SUPABASE_URL: `http://127.0.0.1:${API_PORT}`, SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    LOCAL_VERCEL_LIMITS: '1', PORT: String(BACKEND_PORT), QA_LOCALDB: '1' }
}
