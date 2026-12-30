// GÓI 87 — DỮ LIỆU NHẠY CẢM LỘ THEO VAI (22/12/2026, đợt 1 của docs/plans/TEST_PLAN_2026-12-22.md).
// Gài MỒI (giá trị độc nhất) vào từng loại dữ liệu nhạy cảm của một kho riêng, rồi cho MỌI chức danh đang có gọi MỌI API đọc
// và tìm đúng mồi trong phản hồi (JSON lẫn file Excel). Tìm theo GIÁ TRỊ nên trường đổi tên hay cửa mới vẫn bị bắt.
//   node scripts/localdb/qa.mjs 87-role-leak.mjs            in bảng "vai × loại dữ liệu"; QA87_JSON=<file> lưu chi tiết từng API
// Chỉ chạy trên DB tại máy: khoảng 3.000 request. Tag QA87, dọn 0 sót.
import { randomUUID } from 'crypto'
import { readFileSync, writeFileSync } from 'fs'
import * as XLSX from '../../backend/node_modules/xlsx/xlsx.mjs'
import { login, check, finish, BASE, restAll, restWrite, authToken } from './lib.mjs'

console.log('── GÓI 87 · DỮ LIỆU NHẠY CẢM LỘ THEO VAI ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const T = 'QA87', now = () => new Date().toISOString()
const DAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }), MON = DAY.slice(0, 7)
const U = Object.fromEntries('PAR WH MINE RIVAL VICT M1 M2 REC BAT PLAN TR1 TR2 GDO ORD SLOT GATE CUST EMP SHEET'.split(' ').map(k => [k, randomUUID()]))

// ── Mồi: loại dữ liệu → các giá trị được gài ──
const BAIT = {
  'Giá cước nhà xe khác': ['82827302', '82827303', '82827304', '82827305'],
  'Giá cước nhà xe mình': ['81827301', '81827304'],
  'Tỷ trọng chia chuyến': ['37.7319'],
  'Chi phí kho': ['83827306'],
  'Số lượng công thức': ['738.273', '739.273'],
  'Điểm / biên bản KPI': ['QA87_MOI_KPI', '77.73'],
  'Lý do nghỉ': ['QA87_MOI_NGHI'],
  'Điện thoại nhân viên': ['0918273074'],
  'Email nhân viên': ['moi87@qa.local'],
  'Điện thoại tài xế': ['0918273075', '0918273076'],
  'Điện thoại liên hệ nhà xe': ['0918273077'],
  'Địa chỉ khách hàng': ['QA87_MOI_DIACHI'],
}
const NEVER_IP = '203.0.113.87'                         // địa chỉ mạng của lượt đăng nhập: chỉ máy quét cảnh báo dùng
const NEVER = /\$2[aby]\$\d\d\$[./A-Za-z0-9]{50}/     // mật khẩu băm: không cửa nào được trả, kể cả superadmin

async function cleanup() {
  const whs = (await restAll('Warehouse', `select=id&code=like.${T}*`)).map(w => w.id)
  for (const w of whs) {
    for (const p of await restAll('dispatch_plan', `select=id&warehouse_id=eq.${w}`)) { await restWrite('dispatch_trip', 'DELETE', `plan_id=eq.${p.id}`); await restWrite('dispatch_plan', 'DELETE', `id=eq.${p.id}`) }
    for (const o of await restAll('TmsOrder', `select=id&warehouse_id=eq.${w}`)) { await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`); await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`) }
    for (const b of await restAll('production_batch', `select=id&warehouse_id=eq.${w}`)) { await restWrite('batch_requirement', 'DELETE', `batch_id=eq.${b.id}`); await restWrite('production_batch', 'DELETE', `id=eq.${b.id}`) }
    for (const t of ['freight_tariff', 'freight_surcharge', 'carrier_share_target']) await restWrite(t, 'DELETE', `from_warehouse_id=eq.${w}`)
    for (const t of ['warehouse_costs', 'kpi_events', 'kpi_month_scores', 'LeaveRequest', 'gate_registrations', 'GroupDeliveryOrder', 'UserWarehouseAccess']) await restWrite(t, 'DELETE', `warehouse_id=eq.${w}`)
  }
  for (const m of await restAll('Material', `select=id&material_code=like.${T}*`)) for (const r of await restAll('production_recipe', `select=id&material_id=eq.${m.id}`)) { await restWrite('production_recipe_line', 'DELETE', `recipe_id=eq.${r.id}`); await restWrite('production_recipe', 'DELETE', `id=eq.${r.id}`) }
  await restWrite('auth_login_events', 'DELETE', 'ip=eq.203.0.113.87')
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`)
  await restWrite('Material', 'DELETE', `material_code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `code=eq.${T}WH`)   // con trước, cha sau
  await restWrite('Warehouse', 'DELETE', `code=like.${T}*`)
  await restWrite('TransportCompany', 'DELETE', `code=like.${T}*`)
}
await cleanup()

// ── Mọi cửa GET đọc từ code, id điền bằng dữ liệu gài ──
const MOUNT = ['auth', 'masterdata', 'wms', 'tms', 'hr', 'external', 'notify']
const paths = MOUNT.flatMap(k => [...readFileSync(new URL(`../../backend/src/routes/${k}.ts`, import.meta.url), 'utf8').matchAll(/router\.get\s*\(\s*['"`]([^'"`]+)/g)].map(m => `/${k}${m[1]}`))
const IDS = [['/masterdata/warehouses/', 'WH'], ['/masterdata/materials/', 'M1'], ['/masterdata/employees/', 'EMP'], ['/hr/employees/', 'EMP'], ['/wms/warehouse-map/', 'WH'], ['/wms/production/batches/', 'BAT'],
  ['/wms/production/recipes/', 'REC'], ['/wms/production/btp-routes/', 'M1'], ['/wms/outbound/', 'GDO'], ['/tms/dispatch/plans/', 'PLAN'], ['/tms/dispatch/trips/', 'TR2'], ['/tms/orders/', 'ORD']]
const W = `warehouse_id=${U.WH}&warehouse_ids=${U.WH}`, W2 = `from_warehouse_id=${U.WH}`
const D = `date=${DAY}&date_from=${DAY}&date_to=${DAY}&from_date=${DAY}&to_date=${DAY}&from=${DAY}&to=${DAY}&month=${MON}&year=${DAY.slice(0, 4)}&prod_period=${MON}&period=${MON}&page=1&limit=500&page_size=500`
const EXTRA = {   // tham số riêng từng cửa (đè tham số chung)
  '/wms/production/batches/:id/scan-check': `code=${T}M2`, '/wms/production/batches/:id/pick-list': `material_id=${U.M2}`, '/wms/production/batches/dich-parents': `material_id=${U.M1}`,
  '/wms/production/cycles/report': 'cycle=1', '/wms/production/dashboard/detail': 'kind=lines', '/wms/production/genealogy': `kind=BATCH&code=${T}B1&value=${T}B1`, '/wms/production/pour-status': `batch_id=${U.BAT}`,
  '/wms/outbound/inventory-by-material': `material_id=${U.M1}`, '/wms/outbound/shipto-dest': `shipto=${T}C1`, '/wms/directed/loose-route': `gdo_id=${U.GDO}`, '/wms/fill/candidates': `material_id=${U.M1}`,
  '/wms/lookup': 'type=shift', '/wms/inventory/pallet-ledger': `pallet_code=${T}P`, '/wms/forklift-logs': `forklift_id=${U.TR1}`, '/masterdata/geo/search': 'q=ha noi', '/masterdata/locations/resolve': `code=${T}`,
  '/tms/trip-flow': `codes=${T}G1,${T}G2`, '/tms/dispatch/history': 'page_size=200', '/tms/gate-registrations/suggest-booking': 'license_plate=29QA87001&plate=29QA87001', '/tms/slot-templates/apply-info': `vehicle_type_id=${U.TR1}`,
  '/hr/kpi/events/suggest': `employee_id=${U.EMP}&criterion_id=${U.TR1}&event_date=${DAY}&intentional=false`, '/hr/rules/reminders': 'screen=inbound',
  '/external/do-sap/coverage': `plant=${T}WH`, '/external/do-sap/upload-log': 'limit=100', '/external/do-sap/versions': 'od_number=1',
}
const urls = []
for (const p of paths) {
  if (/\/events$|logout/.test(p) && !/kpi|outbound/.test(p)) continue        // luồng sự kiện giữ kết nối mở
  let u = p
  if (p.includes(':')) { const m = IDS.find(([x]) => p.startsWith(x)); if (!m) continue; u = p.replace(/:(?!itemId|od\b|rowId)\w+/, U[m[1]]).replace(/:\w+/g, U.TR2) }
  for (const q of p.includes(':') ? [`${D}`] : [`${W}&${W2}&${D}`, D]) urls.push([p, `${u}?${new URLSearchParams([...new URLSearchParams(q), ...new URLSearchParams(EXTRA[p] ?? '')].reduce((o, [k, v]) => ({ ...o, [k]: v }), {}))}`])
}

const text = async r => /spreadsheet|octet-stream|excel/.test(r.headers.get('content-type') ?? '')
  ? await r.arrayBuffer().then(b => { try { const wb = XLSX.read(new Uint8Array(b)); return wb.SheetNames.map(s => XLSX.utils.sheet_to_csv(wb.Sheets[s], { rawNumbers: true })).join('\n') } catch { return '' } })
  : await r.text()
const found = {}     // vai → loại → Set(API)
const status = {}
async function sweep(role, tok, list) {
  let i = 0; found[role] ??= {}; status[role] ??= {}
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (i < list.length) {
      const [p, u] = list[i++]
      const r = await fetch(`${BASE}/api${u}`, { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(20_000) }).catch(() => null)
      const s = r?.status ?? 0; status[role][p] = Math.min(status[role][p] ?? 999, s || 599)   // 200 ở một trong hai lượt là đo được
      if (!r || s >= 300) { const e = await r?.text().catch(() => ''); if (process.env.QA87_ERR && role === 'superadmin') console.log('   ', s, p, (e ?? '').slice(0, 330)); continue }
      const b = await text(r).catch(() => '')
      for (const [k, vs] of Object.entries(BAIT)) if (vs.some(v => b.includes(v))) (found[role][k] ??= new Set()).add(p)
      if (b.includes(NEVER_IP)) (found[role]['Địa chỉ mạng đăng nhập'] ??= new Set()).add(p)
      if (NEVER.test(b)) (found[role]['Mật khẩu băm'] ??= new Set()).add(p)
    }
  }))
}

try {
  const P = (t, b) => restWrite(t, 'POST', null, b)
  const model = (await restAll('vehicle_model', 'select=id&is_active=eq.true&limit=1'))[0].id
  await P('Warehouse', { id: U.PAR, code: `${T}PAR`, name: `${T} kho cha`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  await P('Warehouse', { id: U.WH, parent_warehouse_id: U.PAR, code: `${T}WH`, name: `${T} kho`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, kpi_enabled: true, updated_at: now() })
  await P('TransportCompany', { id: U.MINE, code: `${T}A`, name: `${T} Nhà xe A`, type: 'ĐVVT', is_active: true })
  await P('TransportCompany', { id: U.RIVAL, code: `${T}B`, name: `${T} Nhà xe B`, type: 'ĐVVT', contact_name: 'Liên hệ', contact_phone: '0918273077', is_active: true })
  await P('Customer', { id: U.CUST, ship_to_code: `${T}C1`, name: `${T} khách`, address: 'QA87_MOI_DIACHI', is_active: true, updated_at: now() })
  for (const [id, c] of [[U.M1, 'M1'], [U.M2, 'M2']]) await P('Material', { id, material_code: T + c, material_description: T + c, short_name: T + c, category: 'NVL', base_unit: 'KG', is_active: true, updated_at: now() })
  await P('Employee', { id: U.EMP, employee_code: `${T}VIC`, name: `${T} Người bị xem`, phone: '0918273074', email: 'moi87@qa.local', password: bcrypt.hashSync(randomUUID(), 4), is_active: true, is_superadmin: false, warehouse_scope: 'ASSIGNED', warehouse_id: U.WH, is_driver: false, job_title_id: 'jt-tk-tp', updated_at: now() })
  await P('UserWarehouseAccess', { id: randomUUID(), employee_id: U.EMP, warehouse_id: U.WH })
  // giá cước + tỷ trọng
  for (const [c, a, b, d] of [[U.MINE, 81827301, 81827301, 81827304], [U.RIVAL, 82827302, 82827303, 82827304]]) {
    await P('freight_tariff', { id: randomUUID(), from_warehouse_id: U.WH, transport_company_id: c, vehicle_model_id: model, ward_code: `${T}P`, price: a, effective_from: DAY, is_active: true, updated_at: now() })
    await P('freight_surcharge', { id: randomUUID(), from_warehouse_id: U.WH, transport_company_id: c, kind: 'DROP_POINT', amount: b, per: 'PER_STOP', effective_from: DAY, is_active: true, updated_at: now() })
    await P('carrier_share_target', { id: randomUUID(), from_warehouse_id: U.WH, transport_company_id: c, share_pct: 37.7319, basis: 'TRIPS', period: 'MONTH', effective_from: DAY, is_active: true, updated_at: now() })
    void d
  }
  await P('dispatch_plan', { id: U.PLAN, warehouse_id: U.WH, plan_date: DAY, status: 'CONFIRMED', updated_at: now(), params: { share_targets: [{ transport_company_id: U.RIVAL, share_pct: 37.7319 }] }, summary: { shares: [{ id: U.RIVAL, target_pct: 37.7319 }], freight_total: 82827305 } })
  for (const [i, [id, c, f]] of [[U.TR1, U.MINE, 81827304], [U.TR2, U.RIVAL, 82827304]].entries())
    await P('dispatch_trip', { id, plan_id: U.PLAN, seq: i + 1, group_code: `${T}G${i + 1}`, vehicle_model_id: model, transport_company_id: c, status: 'CONFIRMED', freight_estimated: f, updated_at: now(), wards: [`${T}P`], detail: { freight: { base: f, total: f, surcharges: [] }, carrier: { id: c } } })
  await P('GroupDeliveryOrder', { id: U.GDO, group_code: `${T}G2`, planned_date: DAY, delivery_date: DAY, warehouse_id: U.WH, dvvt: `${T} Nhà xe B`, status: 'PENDING', freight_estimated: 82827305, freight_detail: { base: 82827305, total: 82827305 }, updated_at: now() })
  // đơn vận chuyển của nhà xe A + lượt cổng: điện thoại tài xế
  await P('TmsOrder', { id: U.ORD, order_code: `${T}O1`, date: DAY, warehouse_id: U.WH, ncc_id: U.MINE, direction: 'OUTBOUND', gdo_refs: `${T}G1`, status: 'PENDING' })
  await P('TmsVehicleSlot', { id: U.SLOT, order_id: U.ORD, license_plate: '29QA87001', driver_name: 'Tài xế mồi', driver_phone: '0918273075', status: 'BOOKED' })
  await P('gate_registrations', { id: U.GATE, date: DAY, registration_number: 8701, driver_name: 'Tài xế mồi', phone: '0918273076', company_id: U.RIVAL, license_plate: '29QA87002', direction: 'OUTBOUND', warehouse_id: U.WH, status: 'REGISTERED', registered_at: now() })
  // chi phí · công thức · KPI · nghỉ phép · đăng nhập
  await P('warehouse_costs', { id: randomUUID(), warehouse_id: U.WH, period: `${MON}-01`, cost_item: 'LABOR', amount: 83827306, updated_at: now() })
  await P('production_recipe', { id: U.REC, material_id: U.M1, base_qty: 1000, name: `${T} CT`, is_default: true, is_active: true, updated_at: now() })
  await P('production_recipe_line', { id: randomUUID(), recipe_id: U.REC, material_id: U.M2, qty: 738.273, sort_order: 1, updated_at: now() })
  await P('production_batch', { id: U.BAT, warehouse_id: U.WH, batch_code: `${T}B1`, material_id: U.M1, prod_date: DAY, prod_period: MON, planned_qty: 1000, status: 'OPEN', qa_status: 'HOLD', recipe_id: U.REC, part: 'BASE', updated_at: now() })
  await P('batch_requirement', { id: randomUUID(), batch_id: U.BAT, material_id: U.M2, qty_required: 739.273, qty_standard: 739.273, sort_order: 1, updated_at: now() })
  await P('kpi_events', { id: randomUUID(), employee_id: U.EMP, warehouse_id: U.WH, event_date: DAY, month: MON, kind: 'violation', level_code: 'NN', criterion_name: 'x', description: 'QA87_MOI_KPI', status: 'approved', source: 'app', updated_at: now() })
  await P('kpi_month_scores', { id: randomUUID(), warehouse_id: U.WH, month: MON, employee_id: U.EMP, total: 77.73, breakdown: { name: 'QA87_MOI_KPI', total: 77.73, groups: [] }, updated_at: now() })
  await P('LeaveRequest', { id: randomUUID(), employee_id: U.EMP, date_from: DAY, date_to: DAY, leave_type: 'SICK', reason: 'QA87_MOI_NGHI', status: 'APPROVED', warehouse_id: U.WH, updated_at: now() })
  for (let i = 0; i < 3; i++) await P('auth_login_events', { email: 'moi87@qa.local', ip: '203.0.113.87', ok: false, reason: 'BAD_PASSWORD', employee_id: U.EMP })

  // ── Superadmin quét trước: mồi nào không ai thấy được thì phép đo của loại đó là rỗng ──
  await sweep('superadmin', authToken(), urls)
  const seen = found.superadmin
  for (const k of Object.keys(BAIT)) check(`Mồi "${k}" hiện ở ít nhất một cửa (phép đo không rỗng)`, !!seen[k]?.size, [...seen[k] ?? []].slice(0, 4).join(' · '))
  check('Không cửa đọc nào trả mật khẩu băm', !seen['Mật khẩu băm'], [...seen['Mật khẩu băm'] ?? []].join(' · '))
  check('Không cửa đọc nào trả địa chỉ mạng của lượt đăng nhập', !seen['Địa chỉ mạng đăng nhập'], [...seen['Địa chỉ mạng đăng nhập'] ?? []].join(' · '))
  const s5 = Object.entries(status.superadmin).filter(([, s]) => s >= 500)
  console.log(`  ${paths.length} cửa đọc · 5xx: ${s5.map(([p, s]) => `${s} ${p}`).join(' · ') || 'không'}`)
  const no = Object.entries(status.superadmin).filter(([, s]) => s !== 200)
  console.log(`  cửa superadmin gọi chưa ra 200 (chưa đo được): ${no.length} — ${no.map(([p, s]) => `${s} ${p}`).join(' · ')}`)
  const hotP = new Set(Object.values(seen).flatMap(s => [...s]))
  const hot = urls.filter(([p]) => hotP.has(p))

  // ── Mọi chức danh + người không chức danh ──
  const titles = [...await restAll('JobTitle', 'select=id,name,module_permissions'), { id: null, name: '(không chức danh)' }].filter(t => !/^QA[\dU]|^SIM/.test(t.name))   // 'QA Manager', 'QA chế biến' là vai thật
  const pw = 'Qa87' + randomUUID().slice(0, 10) + '!', hash = bcrypt.hashSync(pw, 4)
  for (const [i, t] of titles.entries()) {
    const id = randomUUID(); t.carrier = /ĐVVT|^Lái xe$/.test(t.name); t.email = `qa87r${i}@qa.local`
    await P('Employee', { id, employee_code: `${T}R${i}`, name: `${T} vai ${i}`, email: t.email, password: hash, is_active: true, is_superadmin: false, warehouse_scope: 'ASSIGNED', warehouse_id: U.WH, is_driver: false, job_title_id: t.id, ncc_id: t.carrier ? U.MINE : null, updated_at: now() })
    await P('UserWarehouseAccess', { id: randomUUID(), employee_id: id, warehouse_id: U.WH })
  }
  for (const t of titles) {
    const j = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: pw }) })).json()
    if (!j?.data?.token) { check(`Đăng nhập vai ${t.name}`, false, JSON.stringify(j).slice(0, 120)); continue }
    await sweep(t.name, j.data.token, hot)
  }
  console.log(`\n  ${hotP.size} cửa có mồi × ${titles.length} vai`)
  for (const k of Object.keys(BAIT)) {
    console.log(`\n■ ${k}`)
    const by = {}
    for (const t of titles) { const s = [...found[t.name]?.[k] ?? []].sort().join(' '); if (s) (by[s] ??= []).push(t.name) }
    for (const [s, ns] of Object.entries(by)) console.log(`  ${ns.join(', ')}\n      ← ${s}`)
  }

  // ── Luật ĐÃ CHỐT: loại dữ liệu → quyền được thấy (có một trong các quyền là được) ──
  const can = (t, ps) => ps.some(p => { const [m, a] = p.split('.'); return (t.module_permissions?.[m] ?? []).includes(a) })
  const RULES = [
    ['Giá cước nhà xe khác', 'nhà xe không bao giờ thấy (22/12)', t => !t.carrier],
    ['Tỷ trọng chia chuyến', 'nhà xe không bao giờ thấy (22/12)', t => !t.carrier],
    ['Giá cước nhà xe khác', 'người kho chỉ thấy khi có quyền Cước hoặc Điều vận (22/12)', t => t.carrier || can(t, ['freight.view', 'dispatch.view'])],
    ['Giá cước nhà xe mình', 'người kho chỉ thấy khi có quyền Cước hoặc Điều vận (22/12)', t => t.carrier || can(t, ['freight.view', 'dispatch.view'])],
    ['Điện thoại liên hệ nhà xe', 'cần quyền ở danh mục Đơn vị vận tải (22/12)', t => can(t, ['tms_companies.view', 'tms_companies.create', 'tms_companies.edit'])],
    ['Lý do nghỉ', 'chỉ người duyệt phép thấy (22/12)', t => can(t, ['leave.approve'])],
    ['Chi phí kho', 'cần quyền Chi phí kho', t => can(t, ['warehouse_cost.view'])],
    ['Điểm / biên bản KPI', 'cần quyền KPI nhân viên', t => can(t, ['staff_kpi.view'])],
  ]
  for (const [k, why, allow] of RULES) {
    const bad = titles.filter(t => found[t.name]?.[k] && !allow(t))
    check(`${k}: ${why}`, bad.length === 0, bad.map(t => `${t.name} ← ${[...found[t.name][k]].join(' ')}`).join(' | '))
  }
  const rec = titles.filter(t => found[t.name]?.['Số lượng công thức']?.has('/wms/production/recipes/:id') && !can(t, ['production.view_recipe', 'production.manage_recipe']))
  check('Số lượng trong công thức: cần quyền Xem công thức (27/11; số "Cần" trên trang mẻ vẫn hiện cho người cấp)', rec.length === 0, rec.map(t => t.name).join(', '))
  if (process.env.QA87_JSON) writeFileSync(process.env.QA87_JSON, JSON.stringify(Object.fromEntries(Object.entries(found).map(([r, o]) => [r, Object.fromEntries(Object.entries(o).map(([k, s]) => [k, [...s]]))])), null, 1))
} finally { await cleanup() }
finish('ROLE-LEAK')
