// NẠP BỘ QUY ĐỊNH DẠNG NHÁP TỪ FILE NỘI BỘ (23/12/2026) — docs/modules/hr_rules.md.
// File nội dung (Du lieu mau/*.cjs) có tên người + quy định công ty: KHÔNG commit. Script chỉ đọc tại máy và ghi thẳng DB bằng khoá dịch vụ.
// Quy định vào app ở dạng NHÁP: nhân viên chưa thấy tới khi người quản lý duyệt và phát hành. Mã cố định theo số thứ tự; mã đã có thì BỎ QUA
// (không ghi đè phần người quản lý đã sửa). Muốn nạp lại mục đã có: --update 2,4,7 — chỉ nhận mục còn NHÁP và chưa ai sửa trong app.
// Mặc định chạy thử, thêm --apply mới ghi.
// Chạy từ thư mục backend:
//   npx ts-node --transpile-only --compiler-options '{"module":"commonjs"}' ../scripts/kpi/import-rules.ts "<file .cjs>" --prefix qd12 [--warehouse <id>] [--update 2,4] [--apply]
// DB tại máy: đặt SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (scripts/localdb/env.mjs) trước khi chạy.
/* eslint-disable @typescript-eslint/no-require-imports */
import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import { parseFact, variantsOf, type FactKind } from '../../backend/src/utils/ruleQuiz'

const args = process.argv.slice(2)
const file = args.find(a => /\.cjs$/.test(a))
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
const APPLY = args.includes('--apply'), prefix = opt('--prefix')
if (!file || !prefix) { console.error('usage: import-rules.ts <file.cjs> --prefix <mã đợt> [--warehouse <id>] [--apply]'); process.exit(2) }
function env() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) return { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
  const raw = readFileSync(join(__dirname, '..', '..', 'backend', '.env'), 'utf8')
  const get = (k: string) => (raw.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '').trim()
  return { url: get('SUPABASE_URL'), key: get('SUPABASE_SERVICE_ROLE_KEY') }
}
const E = env()
async function rest(path: string, body?: unknown) {
  const r = await fetch(`${E.url}/rest/v1/${path}`, { method: body ? 'POST' : 'GET', headers: { apikey: E.key, Authorization: `Bearer ${E.key}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const t = await r.text()
  if (!r.ok) throw new Error(`${r.status} ${path.slice(0, 60)} — ${t.slice(0, 300)}`)
  return t ? JSON.parse(t) : null
}
type Fact = { kind: FactKind; question: string; data?: unknown; options?: string[]; correct_index?: number }
type Rule = { n: number; category_id: string; job_title_ids: string[]; title: string; body: string; facts: Fact[]; review_note: string | null; clip_scene?: string | null; is_active?: boolean }
const BY = 'Nạp từ danh sách quy định'

async function main() {
  const rules = require(resolve(file as string)) as Rule[]
  let wh = opt('--warehouse')
  if (!wh) {
    const on = await rest('Warehouse?select=id,name&kpi_enabled=eq.true') as { id: string; name: string }[]
    if (on.length !== 1) throw new Error(`Có ${on.length} kho bật Quy định & KPI — chỉ rõ bằng --warehouse`)
    wh = on[0].id; console.log(`Kho: ${on[0].name}`)
  }
  const titles = new Set((await rest('JobTitle?select=id') as { id: string }[]).map(x => x.id))
  const old = await rest(`hr_rules?select=id,is_draft,updated_by_name&id=like.hrr-${prefix}-*`) as { id: string; is_draft: boolean; updated_by_name: string | null }[]
  const have = new Set(old.map(x => x.id))
  const update = new Set((opt('--update') ?? '').split(',').filter(Boolean).map(n => `hrr-${prefix}-${n.trim().padStart(2, '0')}`))
  let bad = 0, variants = 0, facts = 0
  for (const id of update) {
    const o = old.find(x => x.id === id)
    if (!o || !o.is_draft || o.updated_by_name !== BY) { bad++; console.log(`✗ ${id}: ${!o ? 'chưa có trong DB' : !o.is_draft ? 'đã phát hành' : 'đã có người sửa trong app'} — không cập nhật`) }
  }
  const payloads = rules.map(r => {
    const id = `hrr-${prefix}-${String(r.n).padStart(2, '0')}`
    for (const t of r.job_title_ids) if (!titles.has(t)) { bad++; console.log(`✗ ${r.n}: không có chức danh ${t}`) }
    const questions = r.facts.map((f, i) => {
      const p = parseFact(f)
      if (!p.ok) { bad++; console.log(`✗ ${r.n}: ${p.message}`) }
      const q = { id: `${id}-q${i + 1}`, kind: f.kind, question: f.question, options: f.options ?? [], correct_index: f.correct_index ?? 0, data: p.ok ? p.data : {}, is_active: true }
      const v = variantsOf(q); facts++; variants += v.length
      if (args.includes('--show')) for (const x of v) console.log(`${r.n}.${i + 1} ${x.question}  ✓ ${x.correct}  ✗ ${x.wrongs.join(' | ')}`)
      return q
    })
    return { id, title: r.title, body: r.body, warehouse_ids: [wh], job_title_ids: r.job_title_ids, skill_ids: [], is_active: r.is_active ?? true, is_draft: true, category_id: r.category_id, clip_scene: r.clip_scene ?? null, review_note: r.review_note, by: BY, questions }
  })
  console.log(`${rules.length} quy định · ${facts} ý · ${variants} cách hỏi · ${rules.filter(r => r.review_note).length} cần làm rõ · ${have.size} đã có (cập nhật ${update.size}, bỏ qua phần còn lại)`)
  if (bad) { console.error(`${bad} lỗi — không nạp`); process.exit(1) }
  if (!APPLY) return console.log('Chạy thử — thêm --apply để ghi')
  for (const p of payloads.filter(p => !have.has(p.id) || update.has(p.id))) await rest('rpc/hr_save_rule', { p })
  console.log('Đã nạp dạng nháp')
}
main().catch(e => { console.error(e.message); process.exit(1) })
