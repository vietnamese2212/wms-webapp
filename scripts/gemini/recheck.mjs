// Cho Gemini (agy) KIỂM LẠI các bản sửa của Claude — quy trình user chốt 16/12: Claude sửa + tự kiểm, xong mỗi phần gọi Gemini.
//   node scripts/gemini/recheck.mjs <thư mục trong docs/plans có BRIEF.md> <nhóm, vd 1 hoặc 1,2>
// Chạy tuần tự từng nhóm (DB tại máy + backend 4100 phải đang chạy), chốt hạn mức trước mỗi nhóm, in file lạ bị đổi.
// Claude / người dùng chạy file này; Gemini không tự gọi được (hook scripts/gemini/pre-tool-guard.mjs).
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const AGY = path.join(os.homedir(), '.gemini/bin/agy.exe')
const [dir, groups] = process.argv.slice(2)
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-4-hydrogen-medium'
const FLOOR_WEEK = Number(process.env.GEMINI_FLOOR_WEEK ?? 10), FLOOR_5H = 20   // 22/12 đo: một nhóm tốn khoảng 24 % tuần (171 nghìn token)
const LIMIT_S = 2400
if (!dir || !groups || !fs.existsSync(path.join(ROOT, 'docs/plans', dir, 'BRIEF.md'))) { console.error('Cách dùng: recheck.mjs <thư mục docs/plans có BRIEF.md> <nhóm>'); process.exit(1) }
const OUT = path.join(ROOT, '.localdb', 'gemini'); fs.mkdirSync(OUT, { recursive: true })
const SETTINGS = JSON.stringify({ permissions: { allow: ['command(*)', 'read_file(*)', 'write_file(*)'] } })
const usage = () => { const u = {}; for (const l of execFileSync(AGY, ['usage'], { encoding: 'utf8', timeout: 60_000 }).split(/\r?\n/)) { const c = l.split('\t'); if (c[0] === 'Gemini Models') u[/Weekly/.test(c[1]) ? 'week' : 'h5'] = parseInt(c[2], 10) }
  if (u.h5 === undefined && Number.isFinite(u.week)) u.h5 = 100   // 5 giờ qua chưa dùng gì thì agy không in dòng 5 giờ (22/12 tuần 100 %, 28/12 tuần 98 %); không đọc được dòng tuần thì vẫn dừng
  return u }
const dirty = () => new Set(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: ROOT, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean))
const run = (args, tag) => new Promise(res => {
  const out = fs.openSync(path.join(OUT, `${tag}.json`), 'w'), err = fs.openSync(path.join(OUT, `${tag}.err`), 'w')
  const c = spawn(AGY, [...args, '--model', MODEL, '--settings', SETTINGS, '--output-format', 'json', '--print-timeout', `${LIMIT_S}s`], { cwd: ROOT, stdio: ['ignore', out, err] })
  const k = setTimeout(() => c.kill(), (LIMIT_S + 120) * 1000)
  c.on('close', code => { clearTimeout(k); fs.closeSync(out); fs.closeSync(err); let j = {}; try { j = JSON.parse(fs.readFileSync(path.join(OUT, `${tag}.json`), 'utf8')) } catch { /* không có JSON */ } res({ code, j }) })
})

for (const g of groups.split(',')) {
  const u = usage()
  if (!(u.week >= FLOOR_WEEK && u.h5 >= FLOOR_5H)) { console.log(`DỪNG trước nhóm ${g}: hạn mức Gemini tuần ${u.week} %, 5 giờ ${u.h5} %`); process.exitCode = 2; break }
  if (!(await fetch('http://localhost:4100/api/health').then(r => r.text()).catch(() => '')).includes('"db":"ok"')) { console.log('Backend 4100 chưa chạy'); process.exitCode = 2; break }
  const rel = `docs/plans/${dir}`, report = `${rel}/r${g}.md`, before = dirty(), t0 = Date.now()
  const ask = `Đọc GEMINI.md và ${rel}/BRIEF.md rồi làm NHÓM ${g}. Ghi báo cáo vào ${report} (chỉ tạo / sửa file này và script trong scripts/qa/gemini/). KHÔNG gọi công cụ update_steps. Giữ trần hạn mức trong BRIEF.md. Xong thì trả lời một đoạn ngắn: số bản sửa đã đọc, số lỗi Thật, đường dẫn báo cáo.`
  let r = await run(['-p', ask], `r${g}`)
  if (!fs.existsSync(path.join(ROOT, report)) && r.j.conversation_id)
    r = await run(['--conversation', r.j.conversation_id, '-p', `Làm tiếp nhóm ${g} từ chỗ đang dở, KHÔNG gọi update_steps, ghi báo cáo vào ${report}.`], `r${g}b`)
  const stray = [...dirty()].filter(l => !before.has(l) && !l.includes('scripts/qa/gemini/') && !l.includes(rel))
  const u2 = usage()
  console.log(`nhóm ${g}: exit ${r.code} · ${Math.round((Date.now() - t0) / 60000)} phút · ${r.j.usage?.total_tokens ?? '?'} token · báo cáo ${fs.existsSync(path.join(ROOT, report)) ? 'có' : 'KHÔNG CÓ'} · còn tuần ${u2.week} %, 5 giờ ${u2.h5} %${stray.length ? ` · FILE LẠ ĐỔI: ${stray.join(', ')}` : ''}`)
  console.log(String(r.j.response ?? '').slice(0, 500))
}
