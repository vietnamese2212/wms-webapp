// Chạy frontend tại máy (cổng 5180) cho test giao diện với DB tại máy:
//  - lời gọi /api chuyển sang backend tại máy cổng 4100 (backend.mjs), không sang 4000 (backend trỏ staging);
//  - TẮT realtime: VITE_SUPABASE_URL / ANON_KEY rỗng ⇒ supabaseClient = null, trình duyệt không mở
//    kết nối nào tới Supabase staging. Màn hình chỉ cập nhật khi F5 — đúng như khi tab mất realtime.
// Playwright: QA_BASE_URL=http://localhost:5180 node scripts/qa/ui-mobile-sweep.mjs
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { ROOT } from './lib.mjs'
import { BACKEND_PORT } from './env.mjs'
export const FRONTEND_PORT = 5180
const env = { ...process.env, VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '', VITE_API_URL: '',
  VITE_PROXY_TARGET: `http://localhost:${BACKEND_PORT}` }
const p = spawn(process.execPath, [join(ROOT, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
  '--port', String(FRONTEND_PORT), '--strictPort'], { cwd: join(ROOT, 'frontend'), env, stdio: 'inherit', windowsHide: true })
p.on('exit', (c) => process.exit(c ?? 0))
