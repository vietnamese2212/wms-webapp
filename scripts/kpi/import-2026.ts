// NẠP SỐ LIỆU KPI 2026 TỪ FILE EXCEL VÀO APP (19/12/2026) — docs/modules/staff_kpi.md mục "Số liệu 2026".
//
// File gốc (KPI Kho BV 2026.xlsm) có tên + số điện thoại nhân viên và nội dung tiêu chí của công ty: KHÔNG commit, không đưa nội
// dung lên đâu. Script này chỉ đọc file tại máy và ghi thẳng vào DB qua khoá dịch vụ (đọc trong tiến trình, như ci-account.mjs).
//
// Làm gì (mặc định CHẠY THỬ, chỉ in tóm tắt; thêm --apply mới ghi):
//   1. Bộ tiêu chí theo vị trí của sheet "tieu chi" (nhóm + trọng số + tiêu chí); mỗi nhóm thêm tiêu chí "khác" cho lỗi không khớp.
//      Vị trí → chức danh trong app: tên trùng, hoặc chức danh bắt đầu bằng tên vị trí + dấu cách (NV SAP → NV SAP TP, NV SAP NVL).
//   2. Nhóm KPI cho vị trí có "Mục tiêu chung" (mốc ban đầu theo cột Diễn giải, user chốt 18/12) + kết quả Đạt cho các tháng có điểm.
//   3. Sự việc của sheet "data" (source = 'import', đã duyệt). Thưởng năng lực 0,5 phẳng theo sheet "Thông tin nhân viên".
//   4. Chốt từng tháng có điểm bằng RPC kpi_close_month, bản chụp tính bằng CHÍNH khung tính điểm của app (utils/staffKpi.ts).
//      Người có ô trống ở "Tổng cả năm" trong tháng đó thì không có dòng điểm tháng đó.
// Tháng đã chốt thì bỏ qua (chạy lại an toàn). Người trong file không tìm thấy trong app được liệt kê, không nạp.
//
// Chạy (từ thư mục backend):
//   npx ts-node --transpile-only --compiler-options '{"module":"commonjs"}' ../scripts/kpi/import-2026.ts "<đường dẫn xlsm>" --warehouse <id kho> [--apply]
// DB tại máy: đặt SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (scripts/localdb/env.mjs) trước khi chạy.
/* eslint-disable @typescript-eslint/no-require-imports */
import { readFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { zKpiParams, monthScore, type KpiParams, type MonthEvent } from '../../backend/src/utils/staffKpi'
const XLSX = require(join(__dirname, '..', '..', 'backend', 'node_modules', 'xlsx'))

const YEAR = 2026
const RULESET_ID = 'kpi-rs-2026'
const BY = 'Nạp từ file KPI 2026'
const args = process.argv.slice(2)
const file = args.find(a => !a.startsWith('--'))
const WH = args[args.indexOf('--warehouse') + 1]
const APPLY = args.includes('--apply')
if (!file || !WH || args.indexOf('--warehouse') < 0) { console.error('usage: import-2026.ts <xlsm> --warehouse <id> [--apply]'); process.exit(2) }

// ── kết nối PostgREST bằng khoá dịch vụ (biến môi trường, hoặc backend/.env) ──
function env() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) return { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
  const raw = readFileSync(join(__dirname, '..', '..', 'backend', '.env'), 'utf8')
  const get = (k: string) => (raw.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '').trim()
  return { url: get('SUPABASE_URL'), key: get('SUPABASE_SERVICE_ROLE_KEY') }
}
const E = env()
async function rest(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}) {
  const r = await fetch(`${E.url}/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers: { apikey: E.key, Authorization: `Bearer ${E.key}`, 'Content-Type': 'application/json', ...(init.prefer ? { Prefer: init.prefer } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const t = await r.text()
  if (!r.ok) throw new Error(`${r.status} ${path.slice(0, 80)} — ${t.slice(0, 300)}`)
  return t ? JSON.parse(t) : null
}
const rpc = (fn: string, body: unknown) => rest(`rpc/${fn}`, { method: 'POST', body })
const insert = async (table: string, rows: unknown[]) => { for (let i = 0; i < rows.length; i += 500) await rest(table, { method: 'POST', body: rows.slice(i, i + 500), prefer: 'return=minimal' }) }

// ── đọc file ──
const wb = XLSX.readFile(file, { cellFormula: true })
type Cell = string | number
const rowsOf = (n: string): Cell[][] => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' })
const norm = (s: unknown) => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const LV: Record<string, string> = { 'nội bộ': 'NN', 'xem xét pb': 'PB', 'xem xét hạ b': 'HB', 'xem xét hạ c': 'HC' }
const mm = (m: number) => `${YEAR}-${String(m).padStart(2, '0')}`

type FGroup = { name: string; weight: number; criteria: { name: string; key: string }[] }
const positions = new Map<string, { groups: FGroup[]; team: boolean }>()
for (const r of rowsOf('tieu chi').slice(1)) {
  if (!r[0]) continue
  const pos = String(r[0]).trim(), g = String(r[2]).trim(), w = Number(r[5]) || 0, key = String(r[4]).trim()
  if (!positions.has(pos)) positions.set(pos, { groups: [], team: false })
  const p = positions.get(pos)!
  if (g === 'Mục tiêu chung') { if (w > 0) p.team = true; continue }
  if (!g) continue
  let grp = p.groups.find(x => x.name === g)
  if (!grp) { grp = { name: g, weight: 0, criteria: [] }; p.groups.push(grp) }
  grp.weight += w
  const text = key.startsWith(`${pos}-`) ? key.slice(pos.length + 1).trim() : String(r[3]).trim()
  if (text) grp.criteria.push({ name: text.slice(0, 400), key: norm(key) })
}
const kpiRows = rowsOf('kpi'), kpiWs = wb.Sheets['kpi']
const posOf = new Map<string, string>(), teamOf = new Map<string, boolean>()
kpiRows.forEach((r, i) => { if (i >= 6 && r[1]) { posOf.set(norm(r[1]), String(r[0]).trim()); const c = kpiWs['M' + (i + 1)]; teamOf.set(norm(r[1]), !!(c && c.f)) } })
const bonusOf = new Map(rowsOf('Thông tin nhân viên').slice(1).filter(r => r[0]).map(r => [norm(r[0]), Number(r[2]) || 0]))
const yearRows = rowsOf('Tổng cả năm').slice(2).filter(r => r[2])
const people = yearRows.map(r => {
  const key = norm(r[2])
  const months: Record<number, number> = {}
  for (let m = 1; m <= 12; m++) { const v = r[2 + m]; if (v !== '' && Number(v) > 0) months[m] = Number(v) }
  return { key, label: String(r[2]).trim(), position: posOf.get(key) || String(r[0]).trim(), months }
})
const excelDay = (serial: number) => new Date(Math.round((serial - 25569) * 86_400_000)).toISOString().slice(0, 10)
const events = rowsOf('data').slice(1).filter(r => r[1]).map(r => {
  const month = Number(r[8]); const d = typeof r[0] === 'number' ? excelDay(r[0]) : ''
  return { key: norm(r[1]), group: String(r[4]).trim(), level: norm(r[5]), month, critKey: norm(r[3]), note: String(r[7] ?? '').trim(),
    day: d.startsWith(mm(month)) ? d : `${mm(month)}-01` }
})

async function main() {
  const rs = (await rest(`kpi_rulesets?select=params&id=eq.${RULESET_ID}`))[0]
  if (!rs) throw new Error(`Chưa có bộ luật ${RULESET_ID} — áp migration 20261219a trước`)
  const P: KpiParams = zKpiParams.parse(rs.params)
  const titles: { id: string; name: string }[] = await rest('JobTitle?select=id,name&is_active=eq.true')
  const emps: { id: string; name: string; job_title_id: string | null; employee_code: string | null }[] =
    await rest(`Employee?select=id,name,job_title_id,employee_code&warehouse_id=eq.${WH}&deleted_at=is.null`)
  const empByName = new Map<string, typeof emps>()
  for (const e of emps) empByName.set(norm(e.name), [...(empByName.get(norm(e.name)) ?? []), e])

  // vị trí → chức danh app
  const posTitles = new Map<string, string[]>()
  for (const pos of positions.keys()) {
    const p = norm(pos)
    posTitles.set(pos, titles.filter(t => norm(t.name) === p || norm(t.name).startsWith(p + ' ')).map(t => t.id))
  }
  console.log('Vị trí → chức danh trong app:')
  for (const [pos, ids] of posTitles) console.log(`  ${pos} → ${ids.map(id => titles.find(t => t.id === id)?.name).join(', ') || '(KHÔNG CÓ — bỏ qua vị trí này)'}`)

  // người → nhân viên app
  // Tên trong file đôi khi thiếu tên đệm (file "Họ Tên" ↔ app "Họ Thị Tên"): không khớp nguyên văn thì nhận nhân viên
  // DUY NHẤT có cùng họ + tên và chứa đủ các chữ của file theo đúng thứ tự. In ra từng cặp để người chạy kiểm.
  const toks = (s: string) => s.split(' ')
  const looseMatch = (fileKey: string, empKey: string) => {
    const a = toks(fileKey), b = toks(empKey)
    if (a[0] !== b[0] || a[a.length - 1] !== b[b.length - 1] || a.length >= b.length) return false
    let i = 0
    for (const w of b) if (w === a[i]) i++
    return i === a.length
  }
  const unmatched: string[] = [], dup: string[] = [], loose: string[] = []
  const empOf = new Map<string, (typeof emps)[number]>()
  for (const p of people) {
    let c = empByName.get(p.key) ?? []
    if (!c.length) {
      c = emps.filter(e => looseMatch(p.key, norm(e.name)))
      if (c.length === 1) loose.push(`${p.label} ↔ ${c[0].name}`)
    }
    if (c.length === 1) empOf.set(p.key, c[0])
    else (c.length ? dup : unmatched).push(`${p.label} (${p.position})`)
  }
  console.log(`Người trong file: ${people.length} · khớp nhân viên của kho: ${empOf.size} · không thấy: ${unmatched.length} · trùng tên: ${dup.length}`)
  for (const u of loose) console.log('  khớp khi bỏ qua tên đệm:', u)
  for (const u of unmatched) console.log('  không thấy:', u)
  for (const u of dup) console.log('  trùng tên:', u)
  const months = [...new Set(people.flatMap(p => Object.keys(p.months).map(Number)))].sort((a, b) => a - b)
  console.log(`Tháng có điểm: ${months.join(', ')} · sự việc: ${events.length}`)

  const closed = new Set((await rest(`kpi_months?select=month&warehouse_id=eq.${WH}&status=eq.closed`)).map((m: { month: string }) => m.month))
  const todo = months.filter(m => !closed.has(mm(m)))
  if (closed.size) console.log(`Tháng đã chốt, bỏ qua: ${[...closed].sort().join(', ')}`)
  if (!APPLY) { console.log('\nCHẠY THỬ — chưa ghi gì. Thêm --apply để nạp.'); return }

  // 1. bộ tiêu chí (tạo mới hoặc dùng lại theo tên "<vị trí> (2026)")
  const existingSets: { id: string; name: string }[] = await rest('kpi_criteria_sets?select=id,name')
  const setIdOf = new Map<string, string>()
  const critIdOf = new Map<string, { id: string; group_id: string; group_name: string; name: string }>()   // pos|critKey
  const otherOf = new Map<string, { id: string; group_id: string; group_name: string; name: string }>()   // pos|group
  const groupsOf = new Map<string, { id: string; name: string; weight: number }[]>()
  for (const [pos, p] of positions) {
    const tids = posTitles.get(pos) ?? []
    if (!tids.length) continue
    const name = `${pos} (2026)`
    const setId = existingSets.find(s => s.name === name)?.id ?? randomUUID()
    const groups = p.groups.filter(g => g.weight > 0).map((g, gi) => {
      const gid = randomUUID()
      const crit = g.criteria.map((c, ci) => ({ id: randomUUID(), name: c.name, default_level: 'NN', rule_id: null, is_other: false, is_active: true, sort_order: ci, key: c.key }))
      crit.push({ id: randomUUID(), name: 'Lỗi khác (nạp từ file 2026)', default_level: 'NN', rule_id: null, is_other: true, is_active: true, sort_order: crit.length, key: '' })
      return { id: gid, name: g.name, weight: g.weight, sort_order: gi, criteria: crit }
    })
    await rpc('kpi_save_criteria_set', { p: { id: setId, name, is_active: true, title_ids: tids, by: BY, groups: groups.map(g => ({ ...g, criteria: g.criteria.map(({ key: _k, ...c }) => c) })) } })
    setIdOf.set(pos, setId)
    groupsOf.set(pos, groups.map(g => ({ id: g.id, name: g.name, weight: g.weight })))
    for (const g of groups) for (const c of g.criteria) {
      const v = { id: c.id, group_id: g.id, group_name: g.name, name: c.name }
      if (c.is_other) otherOf.set(`${pos}|${g.name}`, v); else critIdOf.set(`${pos}|${c.key}`, v)
    }
  }
  // 2. nhóm KPI
  const TEAM_METRICS: Record<string, { name: string; unit: string; threshold: number }[]> = {
    'Thủ kho TP': [{ name: 'Âm tồn / lệch tồn', unit: 'thùng', threshold: 20 }, { name: 'Pallet lọc sót', unit: 'pallet', threshold: 20 }],
    'Lái xe nâng': [{ name: 'Hàng móp méo', unit: 'thùng', threshold: 150 }],
  }
  const teamsNow: { id: string; name: string }[] = await rest(`kpi_teams?select=id,name&warehouse_id=eq.${WH}`)
  const teamIdOf = new Map<string, string>()
  for (const [pos, p] of positions) {
    const tids = posTitles.get(pos) ?? []
    if (!p.team || !tids.length) continue
    const name = `Mục tiêu chung — ${pos}`
    const id = teamsNow.find(t => t.name === name)?.id ?? randomUUID()
    const metrics = (TEAM_METRICS[pos] ?? [{ name: 'Mục tiêu chung', unit: '', threshold: 0 }]).map((m, i) => ({ id: randomUUID(), name: m.name, unit: m.unit || null, op: 'le', threshold: m.threshold, sort_order: i }))
    await rpc('kpi_save_team', { p: { id, warehouse_id: WH, name, is_active: true, title_ids: tids, by: BY, metrics } })
    teamIdOf.set(pos, id)
  }

  // 3–4. từng tháng chưa chốt
  for (const m of todo) {
    const month = mm(m)
    await rest(`kpi_events?warehouse_id=eq.${WH}&month=eq.${month}&source=eq.import`, { method: 'DELETE' })
    await rest(`kpi_bonus?warehouse_id=eq.${WH}&month=eq.${month}&scored_by_name=eq.${encodeURIComponent(BY)}`, { method: 'DELETE' })
    const now = new Date().toISOString()
    const evRows: Record<string, unknown>[] = [], bonusRows: Record<string, unknown>[] = [], snap: Record<string, unknown>[] = []
    for (const p of people) {
      const emp = empOf.get(p.key)
      const setId = setIdOf.get(p.position)
      if (!emp || !setId || !(m in p.months)) continue
      const mine = events.filter(e => e.key === p.key && e.month === m)
      const monthEvents: MonthEvent[] = []
      for (const e of mine) {
        const base = { id: randomUUID(), employee_id: emp.id, warehouse_id: WH, event_date: e.day, month, description: e.note || null, status: 'approved',
          decided_by_name: BY, decided_at: now, source: 'import', created_by_name: BY, updated_at: now }
        if (e.level === 'khen thưởng') { evRows.push({ ...base, kind: 'commend', criterion_id: null, criterion_name: null, group_id: null, group_name: null, level_code: null, suggested_level: null, intentional: false, repeat_index: 1 }); monthEvents.push({ kind: 'commend', group_id: null, group_name: null, level_code: null, status: 'approved' }); continue }
        const lv = LV[e.level]
        if (!lv) { console.warn(`  bỏ qua mức lạ "${e.level}" (${p.label}, tháng ${m})`); continue }
        const c = critIdOf.get(`${p.position}|${e.critKey}`) ?? otherOf.get(`${p.position}|${e.group}`)
        evRows.push({ ...base, kind: 'violation', criterion_id: c?.id ?? null, criterion_name: c?.name ?? e.group, group_id: c?.group_id ?? null, group_name: c?.group_name ?? e.group,
          level_code: lv, suggested_level: lv, intentional: false, repeat_index: 1 })
        monthEvents.push({ kind: 'violation', group_id: c?.group_id ?? null, group_name: c?.group_name ?? e.group, level_code: lv, status: 'approved' })
      }
      const bonus = bonusOf.get(p.key) ?? 0
      if (bonus > 0) bonusRows.push({ id: randomUUID(), employee_id: emp.id, warehouse_id: WH, month, items: [{ code: 'FLAT', example: 'Theo danh sách thưởng năng lực của file KPI 2026' }], points: bonus, scored_by_name: BY, updated_at: now })
      const teamId = teamIdOf.get(p.position) ?? null
      const member = !!teamId && (teamOf.has(p.key) ? teamOf.get(p.key)! : true)
      const bd = monthScore({ params: P, groups: groupsOf.get(p.position) ?? [], teamMember: member, teamMet: member ? true : null, events: monthEvents, bonusPoints: bonus })
      if (Math.abs(bd.total - p.months[m]) > 1e-6) console.log(`  tháng ${m} ${p.label}: file ${p.months[m]} · app ${bd.total}`)
      snap.push({ employee_id: emp.id, job_title_id: emp.job_title_id, criteria_set_id: setId, team_id: member ? teamId : null, ruleset_id: RULESET_ID, total: bd.total,
        breakdown: { ...bd, name: emp.name, employee_code: emp.employee_code, excluded: false, exclude_reason: null } })
    }
    await insert('kpi_events', evRows)
    await insert('kpi_bonus', bonusRows)
    const results = [...teamIdOf.values()].map(t => ({ id: randomUUID(), team_id: t, warehouse_id: WH, month, values: {}, met: true, note: 'Nạp từ file 2026 (Đạt)', entered_by_name: BY, updated_at: now }))
    await rest('kpi_team_results?on_conflict=team_id,month', { method: 'POST', body: results, prefer: 'resolution=merge-duplicates,return=minimal' })
    const n = await rpc('kpi_close_month', { p_wh: WH, p_month: month, p_scores: snap, p_by: BY })
    console.log(`  ${month}: ${evRows.length} sự việc · ${bonusRows.length} thưởng · chốt ${n} người`)
  }
  console.log('XONG')
}
main().catch(e => { console.error(e); process.exit(1) })
