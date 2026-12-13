// Tắt DB + PostgREST + cổng giả tại máy.
import { execSync } from 'node:child_process'
import { join } from 'node:path'
import { LDB, PGRST_PORT, API_PORT, run, pgEnvLocal } from './lib.mjs'
for (const port of [API_PORT, PGRST_PORT]) {
  try {
    const out = execSync(`netstat -ano -p tcp`, { encoding: 'utf8' })
    const pids = new Set(out.split('\n').filter(l => l.includes(`127.0.0.1:${port} `) && /LISTENING/.test(l)).map(l => l.trim().split(/\s+/).pop()))
    for (const p of pids) execSync(`taskkill /PID ${p} /F`, { stdio: 'ignore' })
  } catch { /* đã tắt */ }
}
run('pg_ctl.exe', ['-D', join(LDB, 'data'), '-m', 'fast', 'stop'], pgEnvLocal('postgres'), { allowFail: true })
console.log('localdb đã tắt')
