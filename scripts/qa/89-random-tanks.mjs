// GÓI 89 — MỘT CA CHẾ BIẾN NGẪU NHIÊN (22/12/2026, đợt 2 của docs/plans/TEST_PLAN_2026-12-22.md, phần Sản xuất).
// Máy trộn: mở mẻ + nạp bồn · chuyển · huỷ chuyển · rót · rót xong · xả · điều chỉnh mức · QA đạt / loại / chờ · huỷ nạp.
// Sổ riêng của TỪNG BỒN chỉ cộng trừ theo câu trả lời của máy chủ, so với DB sau mỗi bước / mỗi loạt:
//   mức bồn = sổ · mức từng lô = Σ sổ bồn của lô · không âm · không vượt sức chứa · hai mã khác nhau không chung bồn ·
//   mẻ QA loại / lô loại không rót, không chuyển được · không lỗi 5xx.
// Pha 1 tuần tự, pha 2 nhiều người cùng lúc trên vài bồn. QA89_SEED chạy lại đúng chuỗi. Chỉ chạy trên DB tại máy, dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite, blankRecipe } from './lib.mjs'

console.log('── GÓI 89 · MỘT CA CHẾ BIẾN NGẪU NHIÊN ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const SEED = Number(process.env.QA89_SEED) || Math.floor(Math.random() * 1e6), STEPS = Number(process.env.QA89_STEPS) || 200, BATCHES = Number(process.env.QA89_BATCHES) || 40, WIDTH = 8
const T = `QA89S${SEED}`, WP = `${T}_P`, WC = `${T}_C`, MATS = [`${T}_M1`, `${T}_M2`]
let st = SEED >>> 0
const rnd = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = a => a.length ? a[Math.floor(rnd() * a.length)] : undefined
const now = () => new Date().toISOString(), DAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }), r3 = n => Math.round(n * 1000) / 1000

async function cleanup() {
  const ts = (await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)).map(t => t.id), bs = (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`)).map(b => b.id)
  if (ts.length) for (const t of ['tank_movement', 'tank_lot', 'tank_fill_void']) await restWrite(t, 'DELETE', `tank_id=in.(${ts.join(',')})`)
  for (let i = 0; i < bs.length; i += 80) { const c = bs.slice(i, i + 80).join(',')
    for (const t of ['batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank', 'production_batch_stage_tank', 'production_batch_dev_line', 'production_batch_fact']) await restWrite(t, 'DELETE', `batch_id=in.(${c})`).catch(() => { })
    await restWrite('production_batch', 'DELETE', `id=in.(${c})`) }
  for (const m of MATS) await restWrite('production_recipe', 'DELETE', `material_id=eq.${m}`)
  await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${WC}`)
  await restWrite('Material', 'DELETE', `id=in.(${MATS.join(',')})`)
  await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WP})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

const book = new Map(), tanks = [], batches = [], ops = [], s5 = [], stat = {}, bad = new Map(), wrong = []
let concurrent = false, cyc = 0
const add = (t, q) => book.set(t, r3((book.get(t) ?? 0) + q))
const say = (n, r, d) => { const c = r.j?.error?.code ?? '', m = r.j?.error?.message ?? ''; ops.push(`${n} ${JSON.stringify(d)} → ${r.s} ${c}`); const x = stat[n] ??= { ok: 0, no: 0, why: {} }; x[r.s < 300 ? 'ok' : 'no']++
  if (r.s >= 300) x.why[c || m.slice(0, 40)] = (x.why[c || m.slice(0, 40)] ?? 0) + 1; if (r.s >= 500) s5.push(`${ops.at(-1)} ${m.slice(0, 160)}`); return r.s < 300 }
const flag = (rule, msg) => { if (!bad.has(rule)) bad.set(rule, `${msg}\n        chuỗi gần nhất:\n          ${ops.slice(-(concurrent ? WIDTH + 2 : 6)).join('\n          ')}`) }
const P = (id, p, b) => api(`/wms/production/tanks/${id}/${p}`, 'POST', b), full = () => tanks.filter(t => (book.get(t.id) ?? 0) > 0)
// Luật QA chỉ kiểm được ở pha tuần tự: đọc lô ngay trước khi rút rồi so với câu trả lời
const rejectedIn = async t => { const ls = await restAll('tank_lot', `select=qa_status,batch_id&tank_id=eq.${t}&status=eq.ACTIVE&qty_remaining=gt.0`); if (!ls.length) return false
  if (ls.some(l => l.qa_status === 'REJECTED')) return true
  return (await restAll('production_batch', `select=id&qa_status=eq.REJECTED&id=in.(${ls.map(l => l.batch_id).join(',')})`)).length > 0 }

const OPS = {
  async nap() { const t = pick(tanks), mat = pick(MATS), q = int(20, 300) + (rnd() < .3 ? .125 : 0), o = await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: mat, prod_date: DAY, cycle: `C${++cyc}`, shift: 'Ca 1', planned_qty: q, tank_ids: [t.id] })
    if (!say('moMe', o, { t: t.n, mat: MATS.indexOf(mat) + 1, q })) return
    const b = { id: o.j.data.id, t: t.id, q }; batches.push(b)
    if (say('nap', await P(t.id, 'fill', { batch_id: b.id, qty: q }), { t: t.n, q })) { b.filled = true; add(t.id, q) } },
  async chuyen() { const a = pick(full()), b = pick(tanks); if (!a || a === b) return; const have = book.get(a.id), q = rnd() < .5 ? have : r3(Math.max(1, have * rnd())), rej = !concurrent && await rejectedIn(a.id)
    if (say('chuyen', await P(a.id, 'transfer', { to_tank_id: b.id, qty: q }), { a: a.n, b: b.n, q })) { add(a.id, -q); add(b.id, q); if (rej) wrong.push(`chuyển được dịch bị loại: bồn ${a.n}`) } },
  async huyChuyen() { const t = pick(full()); if (!t) return; const r = await P(t.id, 'transfer-undo', { reason: 'QA89 nhầm' })
    if (say('huyChuyen', r, { t: t.n })) { const d = r.j.data; add(t.id, -Number(d.qty)); add(tanks.find(x => d.from_code.endsWith(`-B${x.n}`)).id, Number(d.qty)) } },
  async rot() { const t = pick(full()); if (!t) return; const q = r3(Math.max(.5, (book.get(t.id) ?? 0) * rnd() * 1.1)), rej = !concurrent && await rejectedIn(t.id)
    if (say('rot', await P(t.id, 'draw', { qty: q }), { t: t.n, q })) { add(t.id, -q); if (rej) wrong.push(`rót được dịch bị loại: bồn ${t.n}`) } },
  async rotXong() { if (concurrent) return OPS.rot(); const t = pick(full()); if (t && say('rotXong', await P(t.id, 'draw', { qty: r3(book.get(t.id) * .9), finish: true }), { t: t.n })) book.set(t.id, 0) },
  async xa() { const t = pick(full()); if (!t) return; const q = rnd() < .4 ? book.get(t.id) : r3(Math.max(.5, book.get(t.id) * rnd())); if (say('xa', await P(t.id, 'discard', { qty: q, reason: 'QA89' }), { t: t.n, q })) add(t.id, -q) },
  async chinhMuc() { const t = pick(full()); if (!t) return; const level = r3(Math.max(0, (book.get(t.id) ?? 0) + int(-20, 20))), r = await P(t.id, 'adjust', { level, reason: 'QA89 đồng hồ' }); if (say('chinhMuc', r, { t: t.n, level })) add(t.id, Number(r.j.data.delta)) },
  async qa() { const t = pick(full()); if (t) { const s = pick(['RELEASED', 'RELEASED', 'HOLD', 'REJECTED']); say('qa', await P(t.id, 'qa', { qa_status: s, note: 'QA89' }), { t: t.n, s }) } },
  async huyNap() { const b = pick(batches.filter(x => x.filled)); if (!b) return; if (say('huyNap', await api(`/wms/production/batches/${b.id}/unfill`, 'POST', { reason: 'QA89 nạp nhầm' }), { q: b.q })) { b.filled = false; add(b.t, -b.q) } },
}
const WEIGHT = { nap: 9, chuyen: 9, huyChuyen: 5, rot: 8, rotXong: 1, xa: 4, chinhMuc: 4, qa: 6, huyNap: 3 }, BAG = Object.entries(WEIGHT).flatMap(([k, w]) => Array(w).fill(k))

async function audit() {
  const ids = tanks.map(t => t.id).join(','), [lots, mv] = await Promise.all([restAll('tank_lot', `select=id,tank_id,batch_id,qty_remaining,status,material_id&tank_id=in.(${ids})`), restAll('tank_movement', `select=tank_lot_id,tank_id,qty,kind&tank_id=in.(${ids})`)])
  const bmat = new Map((await restAll('production_batch', `select=id,material_id&warehouse_id=eq.${WC}`)).map(b => [b.id, b.material_id])), sum = {}, inTank = {}, mats = {}
  for (const m of mv) sum[m.tank_lot_id] = r3((sum[m.tank_lot_id] ?? 0) + Number(m.qty))
  for (const l of lots) { const q = Number(l.qty_remaining)
    if (q < 0) flag('Lô trong bồn không âm', `${l.id.slice(0, 8)} ${q}`)
    if ((l.status === 'ACTIVE') !== (q > 0)) flag('Trạng thái lô khớp lượng còn', `${l.status} ${q}`)
    if (sum[l.id] !== undefined && sum[l.id] !== r3(q)) flag('Lượng của lô = tổng sổ bồn của lô', `lô ${l.id.slice(0, 8)}: còn ${q}, sổ bồn ${sum[l.id]}`)
    inTank[l.tank_id] = r3((inTank[l.tank_id] ?? 0) + q); if (q > 0) (mats[l.tank_id] ??= new Set()).add(l.material_id ?? bmat.get(l.batch_id)) }
  for (const t of tanks) { const q = inTank[t.id] ?? 0, want = book.get(t.id) ?? 0
    if (q !== want) { flag('Mức từng bồn khớp sổ tính riêng', `bồn ${t.n}: DB ${q}, sổ ${want}`); book.set(t.id, q) }
    if (q > t.cap) flag('Bồn không vượt sức chứa', `bồn ${t.n}: ${q}/${t.cap}`)
    if ((mats[t.id]?.size ?? 0) > 1) flag('Một bồn chỉ một mã', `bồn ${t.n}`) }
}

await cleanup()
try {
  const W = (id, c, x = {}) => restWrite('Warehouse', 'POST', null, { id, code: c, name: c, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await W(WP, `${T}P`, { nmsx_code: 'K' }); await W(WC, `${T}C`, { parent_warehouse_id: WP })
  for (const m of MATS) await restWrite('Material', 'POST', null, { id: m, material_code: m, material_description: m, short_name: m, base_unit: 'L', is_semi_finished: true, is_active: true, category: 'FG01', dich_default: false, updated_at: now() })
  await blankRecipe(...MATS)
  for (let n = 1; n <= 6; n++) { const cap = 300 + n * 50, r = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: `${T}-B${n}`, capacity: cap, tank_type: 'TRON' }); if (r.s !== 201) throw new Error('bồn ' + JSON.stringify(r.j)); tanks.push({ id: r.j.data.id, n, cap }) }
  await OPS.nap(); await OPS.huyNap(); await audit()   // huỷ nạp hiếm khi trúng điều kiện (bồn còn nguyên): làm chắc một lần
  for (let i = 0; i < STEPS; i++) { await OPS[pick(BAG)](); await audit() }
  const seqBad = new Map(bad); bad.clear()
  for (const [k, v] of seqBad) check(`[tuần tự] ${k}`, false, v)
  if (!seqBad.size) check(`[tuần tự] ${STEPS} bước ngẫu nhiên: mọi luật sổ bồn giữ đúng sau TỪNG bước`, true, `mã ngẫu nhiên ${SEED}`)
  check('[tuần tự] Dịch bị QA loại không rót, không chuyển được', !wrong.length, wrong[0] ?? '')
  concurrent = true
  for (let i = 0; i < BATCHES; i++) {
    const kinds = rnd() < .5 ? pick([['rot', 'xa', 'chuyen'], ['chuyen', 'huyChuyen', 'rot'], ['nap', 'huyNap', 'chuyen'], ['chinhMuc', 'rot', 'xa'], ['qa', 'rot', 'chuyen']]) : BAG
    await Promise.all(Array.from({ length: WIDTH }, () => OPS[pick(kinds)]())); await audit()
    if (full().length < 3) { await OPS.nap(); await OPS.nap(); await audit() }
  }
  for (const [k, v] of bad) check(`[đua] ${k}`, false, v)
  if (!bad.size) check(`[đua] ${BATCHES * WIDTH} thao tác cùng lúc: mọi luật sổ bồn giữ đúng`, true, `mã ngẫu nhiên ${SEED}`)
  check('Không thao tác nào ra lỗi 5xx', !s5.length, s5.slice(0, 4).join(' | '))
  const lazy = [...Object.keys(WEIGHT), 'moMe'].filter(k => !stat[k]?.ok)
  check('Mọi loại thao tác đều có lần làm được (chuỗi ngẫu nhiên không rỗng)', !lazy.length, lazy.map(k => `${k}: ${JSON.stringify(stat[k]?.why ?? {})}`).join(' · '))
  console.log('  ' + Object.entries(stat).map(([k, v]) => `${k} ${v.ok}/${v.ok + v.no}`).join(' · '))
  if (process.env.QA89_WHY) console.log(JSON.stringify(stat))
} finally { await cleanup() }
console.log(`  chạy lại đúng chuỗi: QA89_SEED=${SEED}`)
finish('RANDOM-TANKS')
