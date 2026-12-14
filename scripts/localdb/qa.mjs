// Chạy một gói QA vào backend tại máy + DB tại máy, in số lượt gọi DB và MB tải về (thước đo thay số giây).
// node scripts/localdb/qa.mjs <file gói trong scripts/qa>   (cần start.mjs + backend.mjs đang chạy)
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, API_PORT } from './lib.mjs'
import { localEnv, BACKEND_PORT } from './env.mjs'
const pack = process.argv[2]
if (!pack) { console.error('usage: node scripts/localdb/qa.mjs <gói>'); process.exit(2) }
const env = localEnv()
const ci = join(ROOT, 'scripts', 'qa', 'ci-account.mjs')
const prov = spawnSync(process.execPath, [ci, 'provision'], { cwd: ROOT, env, encoding: 'utf8' })
const g = (k) => (prov.stdout.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim()
if (!g('email')) { console.error('không cấp được tài khoản tại máy', prov.stderr.slice(-800)); process.exit(1) }
await fetch(`http://127.0.0.1:${API_PORT}/__stats/reset`)
// --import net-guard: chặn mọi kết nối ra ngoài localhost ở tầng socket (kể cả script không import lib.mjs)
const guard = pathToFileURL(join(ROOT, 'scripts', 'localdb', 'net-guard.mjs')).href
const r = spawnSync(process.execPath, ['--import', guard, join(ROOT, 'scripts', 'qa', pack)], { cwd: ROOT, stdio: 'inherit',
  env: { ...env, QA_BASE_URL: `http://localhost:${BACKEND_PORT}`, QA_ADMIN_EMAIL: g('email'), QA_ADMIN_PASSWORD: g('password') } })
const st = await (await fetch(`http://127.0.0.1:${API_PORT}/__stats`)).json()
spawnSync(process.execPath, [ci, 'cleanup'], { cwd: ROOT, env, encoding: 'utf8' })
console.log(`\n[localdb] ${st.calls} lượt gọi DB · ${(st.bytes / 1048576).toFixed(1)} MB tải về (đo tại cổng giả Supabase)`)
process.exit(r.status ?? 1)
