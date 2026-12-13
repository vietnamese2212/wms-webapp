// Chạy backend tại máy (cổng 4100) trỏ DB tại máy, bật chốt giới hạn Vercel (4,5 MB / 60 giây).
// Cần localdb đang chạy: node scripts/localdb/start.mjs
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { ROOT } from './lib.mjs'
import { localEnv } from './env.mjs'
const p = spawn(process.execPath, [join(ROOT, 'backend', 'node_modules', 'ts-node-dev', 'lib', 'bin.js'), '--transpile-only', 'src/server.ts'],
  { cwd: join(ROOT, 'backend'), env: localEnv(), stdio: 'inherit', windowsHide: true })
p.on('exit', (c) => process.exit(c ?? 0))
