// Bật DB + PostgREST + cổng giả Supabase tại máy (chạy nền, tắt bằng stop.mjs). Lần đầu tự sinh khoá JWT riêng cho máy.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, createHmac } from 'node:crypto'
import { LDB, BIN, PG_PORT, PGRST_PORT, API_PORT, LOCAL_DB, run, pgEnvLocal } from './lib.mjs'

const SEC = join(LDB, 'secrets.json')
if (!existsSync(SEC)) {
  const secret = randomBytes(32).toString('hex')
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'service_role', iss: 'wms-localdb', iat: 1_700_000_000, exp: 4_000_000_000 })}`
  const serviceKey = `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
  writeFileSync(SEC, JSON.stringify({ secret, serviceKey }, null, 2))
}
const { secret } = JSON.parse(readFileSync(SEC, 'utf8'))
writeFileSync(join(LDB, 'postgrest.conf'), [
  `db-uri = "postgres://authenticator@127.0.0.1:${PG_PORT}/${LOCAL_DB}"`,
  `db-schemas = "public"`, `db-anon-role = "anon"`, `jwt-secret = "${secret}"`,
  `db-max-rows = 1000`,   // như Supabase: cắt âm thầm ở 1.000 dòng / phản hồi
  `db-pool = 10`,         // như Supabase máy nhỏ: khoảng 10 khe
  `server-host = "127.0.0.1"`, `server-port = ${PGRST_PORT}`, `log-level = "warn"`,
].join('\n'))

const up = (port) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)
const pgUp = () => run('pg_isready.exe', [], pgEnvLocal('postgres'), { allowFail: true }).status === 0
// Chạy nền ẨN qua PowerShell Start-Process -WindowStyle Hidden: spawn({detached}) trên máy có Windows Terminal làm terminal
// mặc định thì mở thêm tab / cửa sổ cho mỗi chương trình (user 13/12 thấy nhiều cửa sổ bật lên).
const psq = (v) => `'${String(v).replace(/'/g, "''")}'`
const detached = (exe, args, log, env = process.env) => {
  const cmd = `Start-Process -WindowStyle Hidden -FilePath ${psq(exe)} -ArgumentList @(${args.map(a => psq(`"${a}"`)).join(',')}) ` +
    `-RedirectStandardOutput ${psq(join(LDB, log))} -RedirectStandardError ${psq(join(LDB, log.replace(/\.log$/, '.err.log')))}`
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { env, windowsHide: true, stdio: 'ignore' })
}
const wait = async (ok, what) => { for (let i = 0; i < 60; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 500)) } throw new Error(`${what} không lên`) }

if (!pgUp()) { detached(join(BIN, 'postgres.exe'), ['-D', join(LDB, 'data')], 'pg.log'); await wait(pgUp, 'Postgres') }
if (!(await up(PGRST_PORT))) { detached(join(LDB, 'bin', 'postgrest.exe'), [join(LDB, 'postgrest.conf')], 'postgrest.log', { ...process.env, PATH: `${BIN};${process.env.PATH}` }); await wait(() => up(PGRST_PORT), 'PostgREST') }
if (!(await up(API_PORT))) { detached(process.execPath, [join(import.meta.dirname, 'gateway.mjs')], 'gateway.log'); await wait(() => up(API_PORT), 'gateway') }
console.log(`localdb sẵn sàng · Postgres :${PG_PORT} · PostgREST :${PGRST_PORT} · Supabase giả http://127.0.0.1:${API_PORT}`)
