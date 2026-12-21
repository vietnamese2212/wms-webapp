// Chạy một gói QA vào backend tại máy + DB tại máy, in số lượt gọi DB và MB tải về (thước đo thay số giây).
// node scripts/localdb/qa.mjs <file gói trong scripts/qa> [tham số của gói]   (cần start.mjs + backend.mjs đang chạy)
// Gói giao diện (ui-*.mjs) bắn vào frontend tại máy (frontend.mjs, cổng 5180) thay vì backend — 21/12: chạy ui-mobile-sweep qua đây
// từng nhắm vào backend, mọi trang ra "Cannot GET" mà báo 0 vấn đề.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, API_PORT, psqlLocal } from './lib.mjs'
import { localEnv, BACKEND_PORT, FRONTEND_PORT } from './env.mjs'
const pack = process.argv[2]
if (!pack) { console.error('usage: node scripts/localdb/qa.mjs <gói>'); process.exit(2) }
const env = localEnv()
// DB tại máy phải cùng bảng mã với staging (ICU, UTF-8): locale C làm lower('BẢN') = 'bẢn' ⇒ chỉ mục chống trùng tên tiếng Việt,
// ILIKE, sắp xếp khác staging ⇒ gói đỏ oan hoặc che lỗi thật (14/12). DB dựng trước 14/12 ⇒ chạy lại setup-db hoặc chuyển bằng dump.
if (psqlLocal("select lower('BẢN Đ')") !== 'bản đ') { console.error('DB tại máy dùng locale C (lower tiếng Việt sai) — dựng lại bằng scripts/localdb/setup-db.mjs (ICU en-US) rồi mới chạy gói'); process.exit(2) }
const ci = join(ROOT, 'scripts', 'qa', 'ci-account.mjs')
const prov = spawnSync(process.execPath, [ci, 'provision'], { cwd: ROOT, env, encoding: 'utf8' })
const g = (k) => (prov.stdout.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim()
if (!g('email')) { console.error('không cấp được tài khoản tại máy', prov.stderr.slice(-800)); process.exit(1) }
await fetch(`http://127.0.0.1:${API_PORT}/__stats/reset`)
// --import net-guard: chặn mọi kết nối ra ngoài localhost ở tầng socket (kể cả script không import lib.mjs)
const guard = pathToFileURL(join(ROOT, 'scripts', 'localdb', 'net-guard.mjs')).href
const base = /^ui-/.test(pack) ? `http://localhost:${FRONTEND_PORT}` : `http://localhost:${BACKEND_PORT}`
if (/^ui-/.test(pack)) { const ping = await fetch(base).catch(() => null); if (!ping?.ok) { console.error(`gói giao diện cần frontend tại máy: node scripts/localdb/frontend.mjs (cổng ${FRONTEND_PORT})`); process.exit(2) } }
const r = spawnSync(process.execPath, ['--import', guard, join(ROOT, 'scripts', 'qa', pack), ...process.argv.slice(3)], { cwd: ROOT, stdio: 'inherit',
  env: { ...env, QA_BASE_URL: base, QA_ADMIN_EMAIL: g('email'), QA_ADMIN_PASSWORD: g('password') } })
// Gói chạy lâu (giao diện: vài phút) ⇒ socket giữ từ lượt reset đã bị cổng giả đóng ⇒ fetch đầu ném ECONNRESET (21/12) — thử lại một lần.
const stats = () => fetch(`http://127.0.0.1:${API_PORT}/__stats`).then(x => x.json())
const st = await stats().catch(stats)
spawnSync(process.execPath, [ci, 'cleanup'], { cwd: ROOT, env, encoding: 'utf8' })
console.log(`\n[localdb] ${st.calls} lượt gọi DB · ${(st.bytes / 1048576).toFixed(1)} MB tải về (đo tại cổng giả Supabase)`)
process.exit(r.status ?? 1)
