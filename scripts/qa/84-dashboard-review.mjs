// GÓI 84 — rà logic Dashboard · KPI · Giám sát vận hành · Chi phí kho · Cảnh báo (16/12).
// Mỗi phép khẳng định HÀNH VI ĐÚNG và đã đỏ trên bản trước 16/12. Dữ liệu tự seed có tag (kho riêng, kỳ 2031), dọn sạch.
import { randomUUID } from 'crypto'
import { login, check, finish, BASE, api, restAll, restWrite, restRpc } from './lib.mjs'

const TAG = 'QA84DB'
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const now = () => new Date().toISOString()
const PW = 'Gem' + randomUUID().slice(0, 10) + '9!'
const WH = `${TAG}_WH`, MA = randomUUID(), MB = randomUUID(), JT = randomUUID(), JTC = randomUUID(), GDO = randomUUID(), LOC = `${TAG}_LOC`
const PER = '2031-03', PREV = '2031-02', DAY = '2031-03-15'
const ITEM = `${TAG}_X`, ITEM2 = `${TAG}_Y`, ITEM3 = `${TAG}_Z`
const E1 = randomUUID(), EC = randomUUID(), ER = randomUUID()
let NCC = null
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.001
const post = (path, body, method = 'POST') => api(path, method, body)
const cost = (lines, base) => api('/wms/warehouse-costs/voucher', 'PUT', { period: PER, warehouse_id: WH, lines, ...(base ? { base } : {}) })
const costRows = (per = PER) => restAll('warehouse_costs', `select=*&warehouse_id=eq.${WH}&period=eq.${per}-01&order=cost_item`)

async function cleanup() {
  await restWrite('warehouse_cost_locks', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('warehouse_costs', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('LookupValue', 'DELETE', `type=eq.cost_item&value=like.${TAG}*`)
  await restWrite('LookupValue', 'DELETE', `type=eq.cost_item&value=like.KHOAN_QA84*`)
  await restWrite('alert_events', 'DELETE', `dedup_key=like.${TAG}*`)
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('ProductionImport', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('Material', 'DELETE', `material_code=like.${TAG}*`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`)
    await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`)
  }
  await restWrite('JobTitle', 'DELETE', `name=like.${TAG}*`)
  await restWrite('TransportCompany', 'DELETE', `code=like.${TAG}*`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
  await restWrite('dashboard_cache', 'DELETE', 'key=not.is.null')
}
const as = async (mail) => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mail, password: PW }) })
  const tk = (await r.json())?.data?.token
  return async (path, method = 'GET', body) => {
    const x = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tk}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { s: x.status, j: await x.json().catch(() => null) }
  }
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', '', [{ id: WH, code: TAG, name: `${TAG} Kho`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() }])
  await restWrite('Material', 'POST', '', [['A', MA, 'FG01'], ['B', MB, 'PM01']].map(([k, id, c]) => ({ id, material_code: `${TAG}${k}`, material_description: `${TAG} ${k}`, short_name: `${TAG} ${k}`, base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 10, weight_kg: 10, is_active: true, category: c, updated_at: now() })))
  const ent = (k, o) => ({ id: randomUUID(), pallet_code: `${TAG}_${k}`, warehouse_id: WH, material_id: MA, cartons_imported: 1000, cartons_remaining: 1000, status: 'IN_STOCK', origin: 'IMPORT', created_at: now(), updated_at: now(), ...o })
  // 15/03/2031 06:30 giờ VN = 14/03 23:30 UTC · 16/03 00:30 giờ VN = 15/03 17:30 UTC
  await restWrite('InventoryEntry', 'POST', '', [
    ent('P1', { import_date: `${DAY}T03:00:00` }),
    ent('P1.1', { import_date: `${DAY}T03:00:00`, origin: 'SPLIT', cartons_imported: 400, cartons_remaining: 400 }),
    ent('SANG', { import_date: '2031-03-14T23:30:00', cartons_imported: 100, cartons_remaining: 100 }),
    ent('HOMSAU', { import_date: '2031-03-15T17:30:00', cartons_imported: 70, cartons_remaining: 70 }),
    ent('PM', { import_date: `${DAY}T04:00:00`, material_id: MB, cartons_imported: 500, cartons_remaining: 500 }),
  ])
  // đúng: 1000 + 100 (6h30 sáng) + 500 = 1.600 hộp = 160 thùng; FG01 = 110 thùng
  const ds = await restRpc('dashboard_stats', { p_warehouse_ids: [WH], p_categories: null, p_today: DAY })
  check('[1] SL nhập hôm nay: tính cả hàng nhập 6h30 sáng, không tính pallet tách, không lẫn hàng 0h30 hôm sau', near(ds.today.inbound_cartons, 160), `${ds.today.inbound_cartons} thùng (đúng 160)`)
  const dsFg = await restRpc('dashboard_stats', { p_warehouse_ids: [WH], p_categories: ['FG01'], p_today: DAY })
  check('[2] Người chỉ được giao một loại kho: SL nhập chỉ đếm loại đó', near(dsFg.today.inbound_cartons, 110), `${dsFg.today.inbound_cartons} (đúng 110)`)
  const ct = await restRpc('control_tower_stats', { p_warehouse_ids: [WH], p_categories: null, p_today: DAY, p_material_codes: null })
  check('[3] Giám sát vận hành: pallet nhập + SL cùng số với Dashboard', ct.inbound.pallets === 3 && near(ct.inbound.cartons, 160), `${ct.inbound.pallets} pallet · ${ct.inbound.cartons}`)
  const cr = await restRpc('control_tower_resources', { p_warehouse_ids: [WH], p_today: DAY, p_categories: null })
  check('[4] Khối nhân sự nhập: cùng số pallet', cr.staff_in.pallets === 3, `${cr.staff_in.pallets}`)
  const wp = await restRpc('warehouse_productivity', { p_warehouse_ids: [WH], p_categories: null, p_from: DAY, p_to: DAY, p_std_hours: 8 })
  check('[5] Năng suất kho: tấn nhập + pallet nhập không đếm đôi pallet tách', near(wp.rows[0]?.tons_in, 1.6) && wp.rows[0]?.pallets_in === 3, `${wp.rows[0]?.tons_in} tấn · ${wp.rows[0]?.pallets_in} pallet`)
  // đêm cuối tháng: 01/04 01:00 giờ VN = 31/03 18:00 UTC
  await restWrite('InventoryEntry', 'POST', '', [ent('T4', { import_date: '2031-03-31T18:00:00', cartons_imported: 200, cartons_remaining: 200 })])
  const apr = await restRpc('warehouse_productivity', { p_warehouse_ids: [WH], p_categories: null, p_from: '2031-04-01', p_to: '2031-04-30', p_std_hours: 8 })
  check('[6] Hàng nhập 1h sáng ngày 1 thuộc tháng MỚI', near(apr.rows[0]?.tons_in, 0.2) && apr.by_month[0]?.month === '2031-04', `${apr.rows[0]?.tons_in} · ${apr.by_month.map(m => m.month)}`)

  // KPI nhận đúng số với hàng không tem: hai phiếu cộng chung một dòng tồn
  const pool = randomUUID(), PI1 = randomUUID(), PI2 = randomUUID()
  const pi = (id, n, qty) => ({ id, import_code: `${TAG}_PI${n}`, warehouse_id: WH, material_id: MA, import_date: `${DAY}T05:00:00`, status: 'COMPLETED', source_type: 'NCC', planned_cartons: qty, posm_cartons: qty, created_at: now(), updated_at: now() })
  await restWrite('ProductionImport', 'POST', '', [pi(PI1, 1, 30), pi(PI2, 2, 50)])
  await restWrite('InventoryEntry', 'POST', '', [ent('POOL', { id: pool, import_date: `${DAY}T05:00:00`, import_order_id: PI1, cartons_imported: 80, cartons_remaining: 80 })])
  await restWrite('ProductionImport', 'PATCH', `warehouse_id=eq.${WH}`, { posm_entry_id: pool })
  const kpi = await restRpc('warehouse_kpi', { p_warehouse_ids: [WH], p_categories: null, p_from: DAY, p_to: DAY, p_std_hours: 8, p_pct_low: 30, p_slow_days: 90, p_dead_days: 180, p_skip_snapshot: true })
  check('[7] KPI "Nhận đúng số": hai phiếu không tem cùng dòng tồn đều nhận đủ → 2/2', Number(kpi.totals.recv_acc.num) === 2 && Number(kpi.totals.recv_acc.den) === 2, JSON.stringify(kpi.totals.recv_acc))

  // ── Chi phí kho ──
  await restWrite('LookupValue', 'POST', '', [[ITEM, 'Thuê QA84 X'], [ITEM2, 'Thuê QA84 Y'], [ITEM3, 'Thuê QA84 Z']].map(([value, label], i) => ({ id: randomUUID(), type: 'cost_item', value, sort_order: 9000 + i, meta: { label }, created_at: now(), updated_at: now() })))
  let r = await cost([{ cost_item: ITEM, amount: 100, note: 'hoá đơn 1' }])
  const opened = (await api(`/wms/warehouse-costs/voucher?warehouse_id=${WH}&period=${PER}`)).j?.data?.rows ?? []
  const base = opened.map(x => ({ cost_item: x.cost_item, updated_at: x.updated_at }))
  r = await cost([{ cost_item: ITEM, amount: 100, note: 'hoá đơn 1' }, { cost_item: ITEM2, amount: 200 }], base)   // người thứ nhất thêm Y
  const first = r.s
  r = await cost([{ cost_item: ITEM, amount: 150 }], base)                                                           // người thứ hai mở từ trước, không thấy Y
  let rows = await costRows()
  check('[8] Hai người cùng mở một phiếu: người lưu sau bị báo, dòng người trước vừa thêm KHÔNG mất', first === 200 && r.s === 409 && r.j?.error?.code === 'CONCURRENT_SAVE' && rows.length === 2, `${first}/${r.s} ${r.j?.error?.code ?? ''} · còn ${rows.length} dòng`)
  r = await api('/wms/warehouse-costs/voucher', 'PUT', { period: PER, warehouse_id: WH })
  check('[9] Lưu phiếu thiếu danh sách dòng → 400, không xoá sạch phiếu', r.s === 400 && (await costRows()).length === 2, `s=${r.s} · còn ${(await costRows()).length}`)

  // nạp lại không mất ghi chú + người tạo
  await restWrite('warehouse_costs', 'PATCH', `warehouse_id=eq.${WH}&cost_item=eq.${ITEM}`, { created_by: 'Kế toán A' })
  const XLSX = await import('../../frontend/node_modules/xlsx/xlsx.mjs')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Tháng', 'Kho', 'Khoản mục', 'Số tiền', 'Ghi chú'], ['03/2031', TAG, 'Thuê QA84 X', 175, '']]), 'S')
  const fd = new FormData()
  fd.append('file', new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })]), 'cp.xlsx'); fd.append('period', PER)
  const { authToken } = await import('./lib.mjs')
  const up = await fetch(`${BASE}/api/wms/warehouse-costs/upload`, { method: 'POST', headers: { Authorization: `Bearer ${authToken()}` }, body: fd })
  const uj = await up.json()
  const x = (await costRows()).find(c => c.cost_item === ITEM)
  check('[10] Nạp Excel sửa số tiền, ô Ghi chú trống → giữ ghi chú cũ và người tạo', up.status === 200 && uj.data?.updated === 1 && Number(x.amount) === 175 && x.note === 'hoá đơn 1' && x.created_by === 'Kế toán A', `${up.status} ${x.amount} note=${x.note} tạo=${x.created_by}`)

  // chốt kỳ đua với ghi
  let leaked = 0
  for (let i = 0; i < 12; i++) {
    await api('/wms/warehouse-costs/lock', 'POST', { period: PER, warehouse_id: WH, locked: false })
    await cost([{ cost_item: ITEM, amount: 1 }])
    const [lk] = await Promise.all([api('/wms/warehouse-costs/lock', 'POST', { period: PER, warehouse_id: WH, locked: true }), ...Array.from({ length: 4 }, (_, k) => cost([{ cost_item: ITEM, amount: 10 + k }, { cost_item: ITEM2, amount: 5 }]))])
    const lockedAt = (await restAll('warehouse_cost_locks', `select=locked_at,created_at&warehouse_id=eq.${WH}&period=eq.${PER}-01`))[0]
    const after = await costRows()
    await new Promise(s => setTimeout(s, 30))
    if (lk.s !== 200 || !lockedAt) leaked++
    const again = await costRows()
    if (JSON.stringify(after) !== JSON.stringify(again)) leaked++
  }
  const direct = await restWrite('warehouse_costs', 'PATCH', `warehouse_id=eq.${WH}&cost_item=eq.${ITEM}`, { amount: 999 }).then(() => 'ghi được', e => /PERIOD_LOCKED/.test(String(e)) ? 'chặn' : String(e))
  check('[11] Kỳ đã chốt: ghi thẳng vào bảng cũng bị DB chặn, chốt đua với lưu không lọt dòng sau khi chốt', direct === 'chặn' && leaked === 0, `${direct} · lọt ${leaked}`)
  r = await cost([{ cost_item: ITEM, amount: 5 }])
  check('[12] Lưu phiếu của kỳ đã chốt → 409 nói rõ kỳ', r.s === 409 && /CHỐT/.test(r.j?.error?.message ?? ''), `s=${r.s}`)
  await api('/wms/warehouse-costs/lock', 'POST', { period: PER, warehouse_id: WH, locked: false })

  // chép tháng trước: bấm nhiều lượt cùng lúc
  await restWrite('warehouse_costs', 'DELETE', `warehouse_id=eq.${WH}`)
  await restWrite('warehouse_costs', 'POST', '', [ITEM, ITEM2, ITEM3].map((c, i) => ({ id: randomUUID(), warehouse_id: WH, period: `${PREV}-01`, cost_item: c, amount: 10 * (i + 1), created_at: now(), updated_at: now() })))
  const cp = await Promise.all(Array.from({ length: 5 }, () => api('/wms/warehouse-costs/copy-previous', 'POST', { period: PER })))
  check('[13] Bấm "Chép tháng trước" 5 lượt cùng lúc → đủ 3 dòng, không lượt nào lỗi', cp.every(c => c.s === 200) && (await costRows()).length === 3, `${cp.map(c => c.s)} · ${(await costRows()).length} dòng`)
  r = await api('/wms/warehouse-costs/items', 'POST', { code: ITEM2, label: 'Thuê QA84 X' })
  check('[14] Đổi tên khoản mục trùng tên khoản mục khác → 409', r.s === 409, `s=${r.s}`)

  // ── Cảnh báo ──
  const hash = await bcrypt.hash(PW, 10)
  await restWrite('JobTitle', 'POST', '', [
    { id: JT, name: `${TAG} Thủ kho`, module_permissions: { alerts: ['view', 'ack'], dashboard: ['view'] }, updated_at: now() },
    { id: JTC, name: `${TAG} Nhà xe`, module_permissions: { dashboard: ['view'], tms_plan: ['view'] }, updated_at: now() },
  ])
  NCC = randomUUID()
  await restWrite('TransportCompany', 'POST', '', [{ id: NCC, code: `${TAG}_NX`, name: `${TAG} Nhà xe`, type: 'ĐVVT', is_active: true, updated_at: now() }])
  const emp = (id, k, jt, o) => ({ id, employee_code: `${TAG}_${k}`, name: `${TAG} ${k}`, email: `${TAG}_${k}@test.local`.toLowerCase(), password: hash, is_active: true, job_title_id: jt, warehouse_scope: 'ASSIGNED', allowed_categories: [], updated_at: now(), ...o })
  await restWrite('Employee', 'POST', '', [emp(E1, 'TK', JT, { ncc_id: null }), emp(EC, 'NX', JTC, { ncc_id: NCC })])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: E1, warehouse_id: WH }])
  const sec = randomUUID(), nor = randomUUID()
  const al = (id, rule) => ({ id, rule, dedup_key: `${TAG}|${rule}`, severity: 'WARNING', warehouse_id: null, title: `${TAG} ${rule}`, first_seen: now(), last_seen: now(), created_at: now(), updated_at: now() })
  await restWrite('alert_events', 'POST', '', [al(sec, 'ADMIN_NEW_IP'), al(nor, 'BE_ERRORS')])
  const tk = await as(`${TAG}_tk@test.local`.toLowerCase())
  r = await tk('/wms/alerts?status=open')
  const seen = (r.j?.data?.rows ?? []).filter(a => String(a.title).startsWith(TAG)).map(a => a.rule)
  const ack = await tk(`/wms/alerts/${sec}/ack`, 'POST')
  check('[15] Cảnh báo bảo mật (tên đăng nhập + IP quản trị) không hiện cho thủ kho, không bấm "Đã biết" được', seen.includes('BE_ERRORS') && !seen.includes('ADMIN_NEW_IP') && ack.s === 403, `thấy ${seen} · ack=${ack.s}`)
  const adm = ((await api('/wms/alerts?status=open&rule=ADMIN_NEW_IP')).j?.data?.rows ?? []).some(a => a.id === sec)
  check('[16] Quản trị vẫn thấy cảnh báo bảo mật', adm)

  const claims = await Promise.all(Array.from({ length: 8 }, () => restRpc('alert_scan_claim', { p_min_seconds: 5 })))
  check('[17] 8 máy chủ cùng giành lượt quét → đúng một lượt chạy', claims.filter(Boolean).length === 1, `${claims.filter(Boolean).length}`)

  // Quét thật với nhiều cảnh báo đang mở: dấu "Đã biết" phải còn, không bị coi là cảnh báo mới (chỉ ở DB tại máy — đụng dữ liệu cảnh báo có sẵn)
  if (process.env.QA_LOCALDB === '1') {
    const open = await restAll('alert_events', 'select=id,first_seen&resolved_at=is.null&rule=eq.TRIP_LATE&order=id')
    const pick = open[0]
    if (pick) {
      await restWrite('alert_events', 'PATCH', `id=eq.${pick.id}`, { ack_by: TAG, ack_at: now() })
      await restWrite('dashboard_cache', 'DELETE', 'key=eq.alert_scan')
      await new Promise(s => setTimeout(s, 21_000))
      await api('/wms/alerts/scan?fresh=1', 'POST')
      const a = (await restAll('alert_events', `select=ack_by,first_seen,resolved_at,last_seen&id=eq.${pick.id}`))[0]
      check(`[17b] Quét lại khi có ${open.length} chuyến trễ đang mở → dấu "Đã biết" + lần đầu thấy giữ nguyên`, a?.resolved_at !== null || (a?.ack_by === TAG && a?.first_seen === pick.first_seen), JSON.stringify(a))
      const scanned = (await restAll('alert_events', `select=id&last_seen=gte.${new Date(Date.now() - 60_000).toISOString()}&rule=eq.TRIP_LATE`)).length
      check('[17c] Lượt quét có chạy thật (cập nhật lần thấy gần nhất)', scanned > 0, `${scanned}`)
      await restWrite('alert_events', 'PATCH', `id=eq.${pick.id}`, { ack_by: null, ack_at: null })
    }
  }

  // ── Nhà xe không thấy tồn kho của công ty ──
  const nx = await as(`${TAG}_nx@test.local`.toLowerCase())
  const inv = await nx('/wms/dashboard'), prod = await nx('/wms/dashboard/productivity?date_from=2031-03-01&date_to=2031-03-31')
  check('[18] Tài khoản nhà xe chưa được giao kho: Tổng quan + Năng suất trống, không phải số toàn công ty', inv.s === 200 && (inv.j?.data?.inventory ?? []).length === 0 && (prod.j?.data?.rows ?? []).length === 0, `tồn ${inv.j?.data?.inventory?.length} nhóm · năng suất ${prod.j?.data?.rows?.length} kho`)
  const lst = await nx('/wms/inventory?page=1&limit=5')
  const items = lst.j?.data?.items ?? lst.j?.data?.rows ?? lst.j?.data?.data ?? (Array.isArray(lst.j?.data) ? lst.j.data : [])
  check('[19] …và danh sách Tồn kho cũng trống', lst.s === 403 || items.length === 0, `s=${lst.s} · ${items.length} dòng`)

  // ngày không có thật
  r = await api('/wms/kpi?date_from=2026-02-31&date_to=2026-03-05')
  const r2 = await api('/wms/dashboard/productivity?date_from=2026-02-31&date_to=2026-03-05')
  check('[20] Ngày không có thật (31/02) → 400 ở KPI và Năng suất', r.s === 400 && r2.s === 400, `${r.s}/${r2.s}`)
} finally {
  await cleanup()
  const left = (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length + (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length + (await restAll('Material', `select=id&material_code=like.${TAG}*`)).length + (await restAll('warehouse_costs', `select=id&warehouse_id=eq.${WH}`)).length
  check('Dọn 0 tàn dư', left === 0, `${left}`)
}
finish('DASHBOARD-REVIEW')
