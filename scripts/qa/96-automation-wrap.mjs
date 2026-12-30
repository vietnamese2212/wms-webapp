// GÓI 96 — AUTOMATION › MÁY QUẤN (30/12): máy cắm camera gửi lượt quấn lên, màn hình trả "mỗi chu kỳ ra bao nhiêu pallet, bao nhiêu hàng".
// Số của app được so với bản đếm viết riêng ở đây (không dùng lại code của app). Tự tạo 2 kho + 2 mã hàng + khoá, tag QAWRAP, tự dọn.
import { login, api, check, finish, restWrite, restAll, BASE } from './lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GÓI 96 · AUTOMATION, MÁY QUẤN ──')
await login()
const now = () => new Date().toISOString(), ST = 'QAWRAP1', M1 = 'QAWRAP1M', M2 = 'QAWRAP2M'
async function cleanup() {
  await restWrite('automation_wrap_passes', 'DELETE', 'station_code=like.QAWRAP*')
  await restWrite('Material', 'DELETE', 'material_code=like.QAWRAP*')
  await restWrite('Warehouse', 'DELETE', 'code=like.QAWRAP*')
  for (const k of await restAll('ApiKey', 'select=id&name=like.QAWRAP*')) { await api(`/wms/integration-keys/${k.id}/revoke`, 'PATCH'); await api(`/wms/integration-keys/${k.id}`, 'DELETE') }
}
await cleanup()
try {
  const [whA, whB] = (await restWrite('Warehouse', 'POST', null, ['QAWRAP_A', 'QAWRAP_B'].map(code => ({ id: randomUUID(), code, name: `QA wrap ${code}`, warehouse_type: 'CENTRAL', inventory_mode: 'QTY', is_active: true, updated_at: now() })))).map(w => w.id)
  const [{ category }] = await restAll('Material', 'select=category&category=not.is.null&order=id&limit=1')
  await restWrite('Material', 'POST', null, [{ id: randomUUID(), material_code: M1, short_name: 'QA quấn một', material_description: 'QA quấn một', category, base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 48, cartons_per_pallet: 110, is_active: true, updated_at: now() },
    { id: randomUUID(), material_code: M2, short_name: 'QA quấn hai', material_description: 'QA quấn hai', category, base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 48, cartons_per_pallet: null, is_active: true, updated_at: now() }])

  // ── Cổng nhận ──
  const mk = async scopes => (await api('/wms/integration-keys', 'POST', { name: 'QAWRAP ' + scopes[0], scopes })).j?.data?.key
  const [key, wrong] = [await mk(['automation:write']), await mk(['weigh:write'])]
  const send = async (rows, x = {}, k = key) => {
    const r = await fetch(`${BASE}/api/integration/v1/automation/wrap`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(k ? { 'X-API-Key': k } : {}) }, body: JSON.stringify({ station_code: ST, warehouse_id: whA, rows, ...x }) })
    const j = await r.json().catch(() => null); return { s: r.status, d: j?.data, code: j?.error?.code }
  }
  const T0 = Date.parse('2026-12-29T08:00:00+07:00')
  let n = 0
  const pass = (texts, x = {}) => { const id = `Q${String(++n).padStart(5, '0')}`, start = T0 + n * 60_000; return { type: 'pass', id, start, end: start + 45_000, spin: 30_000, codes: texts.map((text, i) => ({ text, reads: 9 - i })), photos: 2, ...x } }
  const tem = (mat, cyc, mc, no, nsx = '291226') => `${nsx}_${mat}_${cyc}_${mc}_${no}_B`
  check('Không khoá, khoá sai quyền → bị chặn', (await send([], {}, '')).s === 401 && (await send([], {}, wrong)).s === 403)
  const bad = await Promise.all([send([], { station_code: ' ' }), send([], { warehouse_id: 'khong-co' }), send([{ ...pass(['x']), end: 1 }]), send(Array.from({ length: 201 }, () => pass([])))])
  check('Thiếu mã trạm, kho lạ, giờ ngược, quá 200 dòng → 400', bad.every(r => r.s === 400), bad.map(r => r.s).join(' '))

  // ── Một ngày dựng sẵn: các tình huống đã gặp ở hiện trường ──
  const A = k => tem(M1, 74, 'R', k), rows = [
    pass([A(1)]), pass([A(2)]), pass([A(5)]),                                                             // nhảy số 3, 4
    pass([A(2)], { again: { [A(2)]: T0 } }),                                                              // quấn lại: không tính hai lần
    pass([A(6), tem(M2, 5, 'P', 9)], { main: A(6) }),                                                     // tem khác dính thêm: không tính cho chu kỳ 5
    pass([tem(M1, 74, 'U', 30), tem(M1, 74, 'U', 31)]),                                                   // hai tem, chưa rõ tem nào
    pass([]), pass(['https://mal.vn']), pass([tem(M1, 75, 'R', 1)]), pass([tem(M2, 74, 'R', 1)]), pass([tem(M1, 74, 'R', 1, '281226')]),
    { type: 'gap', id: 'gap-1', start: T0 - 600_000, end: T0 - 300_000, why: 'Camera tắt' },
  ]
  const s1 = await send(rows), s2 = await send([...rows, pass([A(7)])])
  check('Gửi lần đầu lưu đủ, gửi lại chỉ thêm dòng mới', s1.d?.saved === rows.length && s2.d?.saved === 1, `${JSON.stringify(s1)} ${JSON.stringify(s2)}`)
  const other = await send([pass([A(8)])], { warehouse_id: whB })
  check('Trùng mã trạm ở kho khác → 409, không ghi', other.s === 409 && other.code === 'STATION_CODE_CONFLICT', `${other.s} ${other.code}`)

  const read = async (q, path = '') => (await api(`/wms/automation/wrap${path}?warehouse_ids=${whA}&${new URLSearchParams(q)}`)).j?.data
  const d = await read({ view: 'cycles' }), row = (mat, cyc, nsx = '2026-12-29') => d.rows.find(r => r.mat === mat && r.cyc === String(cyc) && r.nsx === nsx), c74 = row(M1, 74)
  check('Chu kỳ 74: 5 pallet, nhảy số 3 và 4, hai tem chưa rõ', c74?.pallets === 5 && c74.missing === 2 && c74.unsure === 2 && c74.machines.find(m => m.mc === 'R')?.miss?.join() === '3,4', JSON.stringify(c74))
  check('Số hàng = 5 pallet × 110 thùng × 48', c74?.qty === 5 * 110 * 48 && c74.per_pallet === 5280, String(c74?.qty))
  check('Khác mã, khác chu kỳ, khác NSX là dòng riêng; tem dính thêm không đẻ ra chu kỳ', d.cycles === 4 && !!row(M1, 75) && !!row(M2, 74) && !!row(M1, 74, '2026-12-28') && !row(M2, 5), String(d.cycles))
  check('Mã chưa khai quy cách: không coi là 0, có báo tên mã', row(M2, 74)?.qty === null && d.no_spec.includes(M2) && !d.no_spec.includes(M1))
  check('Dải tổng: 8 pallet, 1 không mã, 2 chưa rõ tem, 5 phút không theo dõi', d.pallets === 8 && d.none === 1 && d.unsure === 2 && d.blind_ms === 300_000, `${d.pallets} ${d.none} ${d.unsure} ${d.blind_ms}`)
  const p = await read({ view: 'passes', materials: M1, cycles: '74', nsx_from: '2026-12-29', nsx_to: '2026-12-29' }), gap = await read({ view: 'passes', results: 'gap' }), byText = await read({ view: 'passes', search: tem(M1, 74, 'U', 31) })
  check('Từng pallet: lọc theo chu kỳ, theo kết quả, tìm đúng mã tem', p.total === 7 && gap.total === 1 && gap.rows[0].note === 'Camera tắt' && byText.total === 1, `${p.total} ${gap.total} ${byText.total}`)
  check('Tem đã tách sẵn từng phần', JSON.stringify(p.rows.at(-1).codes[0]) !== undefined && p.rows.at(-1).codes[0].mat === M1 && p.rows.at(-1).codes[0].nsx === '2026-12-29' && p.rows.at(-1).codes[0].cyc === '74' && p.rows.at(-1).codes[0].mc === 'R' && p.rows.at(-1).codes[0].no === 1)
  check('Lọc rỗng ra rỗng, không ra tất cả; ngày sai → 400', (await read({ view: 'cycles', materials: '' })).cycles === 0 && (await api('/wms/automation/wrap?from=30-12')).s === 400)

  // ── Dữ liệu ngẫu nhiên, so với bản đếm riêng ──
  let seed = 20261230
  const rnd = k => { seed = (seed * 1664525 + 1013904223) >>> 0; return Math.floor(seed / 4294967296 * k) }
  const pool = Array.from({ length: 60 }, () => tem([M1, M2][rnd(2)], 80 + rnd(2), 'RU'[rnd(2)], 1 + rnd(12))), many = []
  for (let i = 0; i < 190; i++) {
    const texts = [...new Set(Array.from({ length: [0, 1, 1, 1, 1, 2, 3][rnd(7)] }, () => pool[rnd(60)]))]
    many.push(pass(texts, texts.length > 1 && rnd(2) ? { main: texts[rnd(texts.length)] } : {}))
  }
  const seen = new Map(), ownAll = new Set()
  for (const r of many) { const own = r.codes.length === 1 ? r.codes[0].text : r.main; if (own) ownAll.add(own) }
  for (const r of many) for (const { text } of r.codes) {
    const own = r.codes.length === 1 ? r.codes[0].text : r.main, [, mat, cyc, mc, no] = text.split('_'), k = mat + '/' + cyc
    const g = seen.get(k) ?? seen.set(k, { own: new Set(), unsure: new Set(), mc: {} }).get(k), m = g.mc[mc] ??= { all: new Set(), real: new Set() }
    m.all.add(+no); if (!own || own === text) m.real.add(+no)
    if (own === text) g.own.add(text); else if (!own && !ownAll.has(text)) g.unsure.add(text)
  }
  const want = {}
  for (const [k, g] of seen) {
    let missing = 0
    for (const m of Object.values(g.mc)) if (m.real.size) for (let i = Math.min(...m.real); i <= Math.max(...m.real); i++) if (!m.all.has(i)) missing++
    if (Object.values(g.mc).some(m => m.real.size)) want[k] = [g.own.size, g.unsure.size, missing]
  }
  await send(many)
  const got = Object.fromEntries((await read({ view: 'cycles', cycles: '80,81' })).rows.map(r => [`${r.mat}/${r.cyc}`, [r.pallets, r.unsure, r.missing]])), sort = o => JSON.stringify(Object.entries(o).sort())
  check('190 lượt ngẫu nhiên: pallet, chưa rõ, nhảy số khớp bản đếm riêng', sort(got) === sort(want), `app ${sort(got)} · tính tay ${sort(want)}`)
  const all = (await read({ view: 'passes', limit: 1000 }, '/export')).rows, p1 = await read({ view: 'passes', limit: 50, page: 1 }), p2 = await read({ view: 'passes', limit: 50, page: 2 })
  check('Xuất lấy đủ dòng; hai trang liền nhau không trùng, không sót', all.length === rows.length + 1 + 190 && [...p1.rows, ...p2.rows].map(r => r.id).join() === all.slice(0, 100).map(r => r.id).join(), String(all.length))

  // ── Quyền và phạm vi kho (phiên giả lập đúng chức danh thật) ──
  const titles = await restAll('JobTitle', 'select=id,name,module_permissions&order=name'), has = (t, a) => (t.module_permissions?.automation ?? []).includes(a)
  const sim = async (t, wh) => (await api('/auth/role-sim', 'POST', { job_title_id: t.id, warehouse_scope: 'ASSIGNED', warehouse_ids: [wh], categories: [], ncc_id: null })).j?.data?.token
  const as = async (tk, path) => { const r = await fetch(`${BASE}/api${path}`, { headers: { Authorization: `Bearer ${tk}` } }); return { s: r.status, d: (await r.json().catch(() => null))?.data } }
  const viewer = titles.find(t => has(t, 'view') && !has(t, 'export')), none = titles.find(t => !has(t, 'view') && !t.is_carrier)
  check('Có chức danh được cấp quyền xem (migration)', !!viewer, titles.filter(t => has(t, 'view')).map(t => t.name).join(', '))
  if (viewer && none) {
    const [tA, tB, tN] = [await sim(viewer, whA), await sim(viewer, whB), await sim(none, whA)]
    const [inA, inB, sneaky, exp, no] = [await as(tA, '/wms/automation/wrap'), await as(tB, '/wms/automation/wrap'), await as(tB, `/wms/automation/wrap?warehouse_ids=${whA}`), await as(tA, '/wms/automation/wrap/export'), await as(tN, '/wms/automation/wrap')]
    check(`${viewer.name}: thấy đúng kho được giao, đòi kho khác thì rỗng`, inA.d?.turns > 0 && inA.d.rows.every(r => r.warehouse_id === whA) && inB.d?.turns === 0 && sneaky.d?.turns === 0, `${inA.s}/${inA.d?.turns} ${inB.s}/${inB.d?.turns} ${sneaky.d?.turns}`)
    check('Không có quyền xuất → 403; không có quyền xem → 403', exp.s === 403 && no.s === 403, `${exp.s} ${no.s} (${none.name})`)
  }
} finally { await cleanup() }
const left = (await restAll('automation_wrap_passes', 'select=id&station_code=like.QAWRAP*')).length + (await restAll('Warehouse', 'select=id&code=like.QAWRAP*')).length + (await restAll('Material', 'select=id&material_code=like.QAWRAP*')).length
check('Dọn sạch dữ liệu thử', left === 0, String(left))
finish('96-automation-wrap')
