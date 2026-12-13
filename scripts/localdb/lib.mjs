// DB + PostgREST TẠI MÁY để test tải / dữ liệu lớn mà không chạm Supabase / Vercel (user 13/12/2026).
// Chương trình và dữ liệu nằm ở .localdb/ (git bỏ qua). Mật khẩu staging chỉ đọc trong tiến trình, không qua dòng lệnh.
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const LDB = join(ROOT, '.localdb')
export const BIN = join(LDB, 'pgsql', 'bin')
export const PG_PORT = 54329
export const PGRST_PORT = 54330      // PostgREST
export const API_PORT = 54321        // cổng giả Supabase (/rest/v1 → PostgREST)
export const LOCAL_DB = 'wms'

/** Chuỗi kết nối staging (chỉ đọc) — luôn qua cổng phiên 5432 (pg_dump cần phiên, không chạy qua 6543). */
export function stagingConn() {
  const env = readFileSync(join(ROOT, 'backend', '.env'), 'utf8')
  const m = env.match(/^DATABASE_URL="?([^"\r\n]+)/m)
  if (!m) throw new Error('backend/.env thiếu DATABASE_URL')
  const u = new URL(m[1])
  if (!/bxxryrmpfabvjitqbdnw/.test(u.username + u.hostname)) throw new Error('DATABASE_URL không phải staging — dừng')
  return { host: u.hostname, port: '5432', user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), db: u.pathname.slice(1) || 'postgres' }
}

export const pgEnvStaging = (c = stagingConn()) => ({ ...process.env, PGHOST: c.host, PGPORT: c.port, PGUSER: c.user, PGPASSWORD: c.password, PGDATABASE: c.db, PGSSLMODE: 'require' })
export const pgEnvLocal = (db = LOCAL_DB) => ({ ...process.env, PGHOST: '127.0.0.1', PGPORT: String(PG_PORT), PGUSER: 'postgres', PGDATABASE: db, PGPASSWORD: '', PGCLIENTENCODING: 'UTF8' })

export function run(exe, args, env, opts = {}) {
  const r = spawnSync(join(BIN, exe), args, { env, encoding: 'utf8', maxBuffer: 1 << 30, ...opts })
  if (r.status !== 0 && !opts.allowFail) throw new Error(`${exe} ${args.join(' ')} → ${r.status}\n${(r.stderr || '').slice(-3000)}`)
  return r
}

// SQL đi qua stdin (tham số dòng lệnh Windows làm hỏng chữ tiếng Việt)
export const psqlLocal = (sql, db = LOCAL_DB, opts = {}) => run('psql.exe', ['-v', 'ON_ERROR_STOP=1', '-Atq', '-f', '-'], pgEnvLocal(db), { input: sql, ...opts }).stdout.trim()
export const haveBinaries = () => existsSync(join(BIN, 'postgres.exe'))
