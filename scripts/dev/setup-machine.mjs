// Dựng một máy mới để cùng dev WMS. Chạy lại nhiều lần được: thứ đã có thì giữ nguyên, không ghi đè.
//   node scripts/dev/setup-machine.mjs                          → đủ để sửa code, chạy test, đẩy lên dev
//   node scripts/dev/setup-machine.mjs --from F:\WMS-laptop     → thêm .env + trí nhớ từ gói của máy chính, chạy được app tại máy
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { memoryDir } from './paths.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const at = (...p) => path.join(ROOT, ...p)
const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim() } catch { return '' } }
const i = process.argv.indexOf('--from'), from = i > 0 ? path.resolve(process.argv[i + 1] || '') : null
const todo = []
if (Number(process.versions.node.split('.')[0]) < 22) { console.error(`Node ${process.versions.node} quá cũ — cài Node 22 trở lên (nodejs.org).`); process.exit(1) }
if (from && !fs.existsSync(path.join(from, 'backend.env'))) { console.error(`Không thấy gói ở ${from} (thiếu backend.env).`); process.exit(1) }

git('config', 'core.hooksPath', '.githooks')                        // cổng kiểm trước khi đẩy — không tự có sau git clone
git('config', 'pull.rebase', 'true')
console.log('✓ git: bật cổng kiểm trước khi đẩy')
if (!git('config', 'user.name') || !git('config', 'user.email')) todo.push('Khai tên và email cho git: git config --global user.name "…" và git config --global user.email "…" (giống máy chính).')
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'dev') todo.push('Đang không ở nhánh dev: git switch dev')

const copy = (src, dst, label) => {
  if (fs.existsSync(dst)) return console.log(`· ${label}: đã có, giữ nguyên`)
  fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.cpSync(src, dst, { recursive: true }); console.log(`✓ ${label}`)
}
if (from) {
  for (const d of ['backend', 'frontend']) if (fs.existsSync(path.join(from, `${d}.env`))) copy(path.join(from, `${d}.env`), at(d, '.env'), `${d}/.env`)
  if (fs.existsSync(path.join(from, 'memory'))) copy(path.join(from, 'memory'), memoryDir(ROOT, os.homedir()), 'trí nhớ Claude')
}
if (!fs.existsSync(at('.mcp.json'))) {
  fs.writeFileSync(at('.mcp.json'), JSON.stringify({ mcpServers: {
    playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
    postgres: { command: 'node', args: [at('scripts/mcp/postgres-mcp.mjs').replace(/\\/g, '/')] },
  } }, null, 2) + '\n')
  console.log('✓ .mcp.json (trình duyệt thử + đọc DB, không chứa mật khẩu)')
}

console.log('… cài thư viện backend và frontend (vài phút)')
const ci = d => new Promise(r => { let log = ''; const p = spawn('npm ci --no-audit --no-fund', { cwd: at(d), shell: true }); p.stdout.on('data', x => { log += x }); p.stderr.on('data', x => { log += x }); p.on('close', code => r({ d, code, log })) })
for (const r of await Promise.all(['backend', 'frontend'].map(ci))) {
  if (r.code) { console.error(`✗ ${r.d}: npm ci hỏng\n${r.log.slice(-1500)}`); process.exitCode = 1 } else console.log(`✓ thư viện ${r.d}`)
}
const env = fs.existsSync(at('backend', '.env'))
console.log(env ? '\nMáy này chạy được app tại chỗ (dùng DB staging).' : '\nMáy này sửa code, chạy test và đẩy lên dev được. Chưa chạy được app tại chỗ vì chưa có .env — dùng gói từ máy chính (--from).')
todo.forEach(t => console.log('CẦN LÀM: ' + t))
