// GÓI 80 — DỮ LIỆU SAP + KHÁCH HÀNG HÀNG LOẠT (rà Gemini nhóm SAP, sửa 16/12 — docs/plans/APP_REVIEW_2026-12-10.md)
// [1]–[4] SAP-07: "chọn tất cả theo bộ lọc" đổi ĐÚNG những khách màn đang hiện (kể cả lọc "Chưa khai mức date"), không cắt ở 1.000 khách
// [5]–[6] SAP-15: đặt mức date là một giao dịch · tạo / ngừng khách cũng áp mức cho đơn đang mở
// [7]–[9] SAP-06: ô lọc DO SAP gom trong DB · "Trong kế hoạch" không đếm dòng hết hiệu lực · "Sử dụng" theo đúng bộ lọc của màn · ngày rác ⇒ 400
// [10]–[12] SAP-15: sửa tay DO SAP — không xoá trắng Nhà máy, đổi mã phải kiểm số lẻ, đổi số DO thì chuyến cũ được đối chiếu
// [13]–[15] SAP-14: SAP thêm dòng vào DO của chuyến đang xuất / đã xong / chưa bắt đầu
// Dữ liệu dựng mang tag QA80, dọn 0 sót.
import { randomUUID } from 'crypto'
import { login, api, check, finish, BASE, FIX, restAll, restWrite, resolveFixtures } from './lib.mjs'

console.log('── GÓI 80 · DỮ LIỆU SAP + KHÁCH HÀNG HÀNG LOẠT ──')
await login()
await resolveFixtures()
const now = () => new Date().toISOString()
const T = 'QA80', CH = 'QA80CH', PL = 'QA8P', WH = '80800000-0000-4000-8000-000000000080'
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const err = r => `${r.s}/${r.j?.error?.code ?? ''} ${(r.j?.error?.message ?? '').slice(0, 140)}`

async function cleanup() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${T}*`)) {
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`)
    await restWrite('OutboundDelivery', 'DELETE', `gdo_id=eq.${g.id}`)
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
  }
  await restWrite('reconcile_tasks', 'DELETE', `group_code=like.${T}*`)
  await restWrite('outbound_events', 'DELETE', `group_code=like.${T}*`)
  for (const o of await restAll('TmsOrder', `select=id&order_code=like.${T}*`)) { await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`); await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`) }
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${T}*`)
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.${T}*`)
  const cs = await restAll('Customer', `select=id&ship_to_code=like.${T}*`)
  for (let i = 0; i < cs.length; i += 200) await restWrite('date_rule_master', 'DELETE', `scope_key=in.(${cs.slice(i, i + 200).map(c => c.id).join(',')})`)
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`)
  await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH}`)
  await restWrite('Material', 'DELETE', `material_code=like.${T}*`)
  await restWrite('UserWarehouseAccess', 'DELETE', `warehouse_id=eq.${WH}`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('LoginSession', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {}); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
}
const pctOf = async (id) => (await restAll('date_rule_master', `select=rule,category&scope=eq.CUSTOMER&scope_key=eq.${id}`)).map(r => `${r.category ?? '*'}:${r.rule?.value}`).sort().join(',')

await cleanup()
try {
  // ── KHÁCH HÀNG ──
  await restWrite('LookupValue', 'POST', null, { id: randomUUID(), type: 'customer_channel', value: CH, meta: { label: 'QA80 kênh' }, sort_order: 999, updated_at: now() })
  const C = Object.fromEntries(['A', 'B', 'C'].map(k => [k, randomUUID()]))
  await restWrite('Customer', 'POST', null, Object.entries(C).map(([k, id]) => ({ id, ship_to_code: `${T}${k}`, name: `${T} khách ${k}`, is_active: true, auto_created: false, updated_at: now() })))
  const own = await api(`/masterdata/date-rules/CUSTOMER/${C.A}`, 'PUT', { rules: [{ category: null, kind: 'MIN_PCT', value: 80 }] })
  const lst = await api(`/masterdata/customers?search=${T}&has_rule=0`)
  const bulk = await api('/masterdata/customers/bulk-rule', 'PATCH', { filter: { search: T, has_rule: '0' }, category: null, kind: 'MIN_PCT', value: 60 })
  check('[1] Lọc "Chưa khai mức date" (2 khách) rồi đặt 60 % cho tất cả ⇒ đúng 2 khách đổi, khách đã khai riêng 80 % giữ nguyên (cũ: thành 60 %)',
    own.s === 200 && lst.j?.data?.total === 2 && bulk.s === 200 && bulk.j?.data?.updated === 2 && await pctOf(C.A) === '*:80' && await pctOf(C.B) === '*:60' && await pctOf(C.C) === '*:60',
    `own=${own.s} màn=${lst.j?.data?.total} bulk=${err(bulk)} updated=${bulk.j?.data?.updated} A=${await pctOf(C.A)} B=${await pctOf(C.B)}`)

  const N = 1200
  for (let i = 0; i < N; i += 400) await restWrite('Customer', 'POST', null, Array.from({ length: 400 }, (_, j) => ({ id: randomUUID(), ship_to_code: `${T}Z${String(i + j).padStart(4, '0')}`, name: `${T}Z khách ${i + j}`, is_active: true, auto_created: false, geo_lat: 21, geo_lng: 105, geo_source: 'MANUAL', updated_at: now() })))
  const b2 = await api('/masterdata/customers/bulk', 'PATCH', { filter: { search: `${T}Z` }, patch: { channel: CH } })
  const left = await restAll('Customer', `select=id&ship_to_code=like.${T}Z*&channel=is.null`)
  check('[2] Đổi kênh cho 1.200 khách theo bộ lọc ⇒ đủ 1.200 (cũ: dừng ở 1.000, màn vẫn báo xong)', b2.s === 200 && b2.j?.data?.updated === N && left.length === 0, `${err(b2)} updated=${b2.j?.data?.updated} sót=${left.length}`)
  const chs = await api('/masterdata/customer-channels')
  check('[3] Tab Kênh đếm đủ 1.200 khách của kênh', (chs.j?.data ?? []).find(c => c.value === CH)?.customers === N, `n=${(chs.j?.data ?? []).find(c => c.value === CH)?.customers}`)
  const geo = await api('/masterdata/customers/geo-status')
  const act = (await restAll('Customer', 'select=id&is_active=eq.true')).length, loc = (await restAll('Customer', 'select=id&is_active=eq.true&geo_lat=not.is.null')).length
  check('[4] Tình trạng định vị đếm đúng khi quá 1.000 khách', geo.s === 200 && geo.j?.data?.total_active === act && geo.j?.data?.located === loc && loc > 1000 && geo.j?.data?.remaining === act - loc, `${JSON.stringify({ ...geo.j?.data, provider: undefined })} thật=${act}/${loc}`)
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}Z*`)

  const many = await Promise.all(Array.from({ length: 8 }, (_, i) => api(`/masterdata/date-rules/CUSTOMER/${C.A}`, 'PUT', { rules: [{ category: null, kind: 'MIN_PCT', value: 70 + i }, { category: FIX.MAT_POOL_CAT, kind: 'MIN_PCT', value: 50 + i }] })))
  const fin = await restAll('date_rule_master', `select=category,rule&scope_key=eq.${C.A}`)
  const vAll = Number(fin.find(r => !r.category)?.rule?.value), vCat = Number(fin.find(r => r.category)?.rule?.value)
  check('[5] 8 người cùng lưu mức date một khách ⇒ 8 × 200, còn đúng MỘT bộ trọn vẹn của một người', many.every(r => r.s === 200) && fin.length === 2 && vAll - vCat === 20, `http=${many.map(r => r.s)} còn=${JSON.stringify(fin)}`)

  const cr = await api('/masterdata/customers', 'POST', { ship_to_code: `${T}N`, name: `${T} khách mới`, channel: CH })
  const de = await api(`/masterdata/customers/${cr.j?.data?.id}`, 'DELETE')
  check('[6] Thêm khách có kênh · Ngừng khách ⇒ đều áp lại mức date cho đơn đang mở (trả date_rule_applied; cũ: chỉ Sửa mới áp)', cr.s === 201 && !!cr.j?.data?.date_rule_applied && de.s === 200 && !!de.j?.data?.date_rule_applied, `tạo=${err(cr)} ngừng=${err(de)}`)

  // ── DO SAP ──
  await restWrite('Warehouse', 'POST', null, { id: WH, code: 'QA80', name: 'QA80 — kho kiểm thử', warehouse_type: 'CENTRAL', inventory_mode: 'QR', sap_plant: PL, is_active: true, updated_at: now() })
  const mat = (await restAll('Material', `select=id,material_code,units_per_carton,base_unit,entry_unit&material_code=eq.${FIX.MAT_POOL}`))[0]
  const upc = Number(mat.units_per_carton) || 1
  const doRow = (od, item, q, x = {}) => ({ id: randomUUID(), od_number: od, od_item: item, plant: PL, storage_location: 'FG01', material_code: mat.material_code, material_name: 'QA80 hàng', qty_sales: q, sales_unit: mat.entry_unit, qty_base: q * upc, base_unit: mat.base_unit,
    ship_to_code: `${T}B`, ship_to_name: `${T} khách B`, delivery_date: '2026-12-20', source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE', last_synced_at: now(), created_at: now(), updated_at: now(), ...x })
  await restWrite('erp_outbound_orders', 'POST', null, [doRow(`${T}D1`, '10', 5), doRow(`${T}D2`, '10', 5, { delivery_date: '2026-12-25' })])
  await restWrite('khvc_lines', 'POST', null, { id: randomUUID(), group_code: `${T}_X_201226_9`, do_no: `${T}D1`, warehouse_code: 'QA80', npp: `${T} khách B`, source: 'EXCEL', sync_status: 'OBSOLETE', export_date: '2026-12-20', updated_at: now() })
  const fc = await api('/external/do-sap/facets'), fk = await api('/external/khvc/facets')
  const i1 = await api(`/external/do-sap?od_number=${T}D&in_plan=1`), i0 = await api(`/external/do-sap?od_number=${T}D&in_plan=0&delivery_from=2026-12-24`)
  const d1 = (await api(`/external/do-sap?od_number=${T}D1`)).j?.data?.items?.[0]
  check('[7] Ô lọc DO SAP / Kế hoạch xuất có giá trị của dòng mới · dòng Kế hoạch xuất HẾT HIỆU LỰC không làm DO thành "Trong kế hoạch" (cũ: có) · lọc kèm Ngày giao đúng',
    fc.s === 200 && fc.j?.data?.plants?.includes(PL) && fc.j?.data?.shiptos?.some(s => s.code === `${T}B` && s.name === `${T} khách B`) && fc.j?.data?.flows?.includes('SALE') && fk.s === 200 && fk.j?.data?.warehouses?.includes('QA80')
    && i1.s === 200 && i1.j?.data?.total === 0 && i0.s === 200 && i0.j?.data?.total === 1 && i0.j?.data?.items?.[0]?.od_number === `${T}D2` && d1?.in_plan === false,
    `facets=${fc.s}/${fk.s} plants=${fc.j?.data?.plants?.includes(PL)} in1=${i1.j?.data?.total} in0=${i0.j?.data?.total} d1=${d1?.in_plan}`)
  const bad = await Promise.all(['/external/do-sap?date_from=rac', '/external/do-sap?delivery_to=2026-02-31', '/external/khvc?date_from=rac'].map(p => api(p)))
  const empty = await api('/external/do-sap?date_from=&date_to=&page_size=1')
  check('[8] Ô ngày rác ⇒ 400 (cũ: 500) · ô ngày trống vẫn là "không lọc"', bad.every(r => r.s === 400) && empty.s === 200, `${bad.map(r => r.s)} trống=${empty.s}`)

  const mkTrip = async (n, od, status) => {
    const ts = now(), gc = `${T}_X_201226_${n}`
    const [g] = await restWrite('GroupDeliveryOrder', 'POST', null, { id: randomUUID(), group_code: gc, warehouse_id: WH, delivery_date: '2026-12-20', planned_date: '2026-12-20', status, created_at: ts, updated_at: ts, ...(status !== 'PENDING' ? { started_at: ts } : {}), ...(status === 'COMPLETED' ? { completed_at: ts } : {}) })
    const [d] = await restWrite('OutboundDelivery', 'POST', null, { id: randomUUID(), gdo_id: g.id, delivery_code: od, distributor_name: `${T} khách B`, ship_to_code: `${T}B`, created_at: ts, updated_at: ts })
    await restWrite('OutboundItem', 'POST', null, { id: randomUUID(), do_id: d.id, material_id: mat.id, material_code_raw: mat.material_code, cartons_ordered: 5 * upc, cartons_scanned: 0, status: 'PENDING', od_refs: [{ od_number: od, od_item: '10', qty_base: 5 * upc }], created_at: ts, updated_at: ts })
    return { id: g.id, gc }
  }
  const run = await mkTrip(1, `${T}D2`, 'IN_PROGRESS')
  const u1 = await api(`/external/do-sap?od_number=${T}D&used=1`), u0 = await api(`/external/do-sap?od_number=${T}D&used=0&delivery_from=2026-12-24`)
  check('[9] "Sử dụng" theo đúng bộ lọc của màn: D2 đang trên chuyến; lọc Ngày giao ≥ 24/12 + chưa dùng ⇒ 0 dòng', u1.j?.data?.total === 1 && u1.j?.data?.items?.[0]?.od_number === `${T}D2` && u0.j?.data?.total === 0, `dùng=${u1.j?.data?.total} chưa=${u0.j?.data?.total}`)

  // tài khoản phạm vi kho QA80
  const jid = randomUUID(), eid = randomUUID(), pw = 'Qa80' + randomUUID().slice(0, 10) + '!', email = `${T.toLowerCase()}-${randomUUID().slice(0, 6)}@test.local`
  await restWrite('JobTitle', 'POST', null, { id: jid, name: `${T}_ROLE`, updated_at: now(), module_permissions: { external_do_sap: ['view', 'create', 'edit'] } })
  await restWrite('Employee', 'POST', null, { id: eid, employee_code: T, name: T, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: WH, warehouse_scope: 'ASSIGNED', updated_at: now() })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: WH })
  const tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })).json().catch(() => null))?.data?.token
  const scoped = async (p, method, body) => { const r = await fetch(`${BASE}/api${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` }, body: JSON.stringify(body) }); return { s: r.status, j: await r.json().catch(() => null) } }
  const [rowD1] = await restAll('erp_outbound_orders', `select=id&od_number=eq.${T}D1`)
  const pl0 = await scoped(`/external/do-sap/${rowD1.id}`, 'PUT', { plant: '' })
  const ok1 = await scoped(`/external/do-sap/${rowD1.id}`, 'PUT', { note_delivery: 'QA80 ghi chú' })
  check('[10] Tài khoản theo kho xoá trắng Nhà máy của dòng ⇒ 400 PLANT_REQUIRED (cũ: 200, dòng thành của mọi kho) · sửa ô khác vẫn 200', !!tk && pl0.s === 400 && pl0.j?.error?.code === 'PLANT_REQUIRED' && ok1.s === 200, `tk=${!!tk} ${err(pl0)} khác=${err(ok1)}`)

  const kg = `${T}KG`
  await restWrite('Material', 'POST', null, { id: randomUUID(), material_code: kg, material_description: 'QA80 kg', short_name: 'QA80 kg', category: FIX.MAT_POOL_CAT, base_unit: 'KG', is_active: true, updated_at: now() })
  await restWrite('erp_outbound_orders', 'POST', null, doRow(`${T}D3`, '10', 1, { material_code: kg, qty_base: 2.5, base_unit: 'KG', sales_unit: 'KG' }))
  const [rowD3] = await restAll('erp_outbound_orders', `select=id&od_number=eq.${T}D3`)
  const mc = await api(`/external/do-sap/${rowD3.id}`, 'PUT', { material_code: mat.material_code })
  check('[11] Đổi mã kg (2,5) sang mã đếm hộp mà không gửi số lượng ⇒ 422 (cũ: 200, dòng 2,5 hộp)', mc.s === 422, err(mc))

  // ── SAP THÊM DÒNG ──
  const add = (od, item, q) => api('/external/do-sap', 'POST', { od_number: od, od_item: item, plant: PL, storage_location: 'FG01', material_code: mat.material_code, material_name: 'QA80 hàng', qty_base: q * upc, base_unit: mat.base_unit, sales_unit: mat.entry_unit, qty_sales: q, ship_to_code: `${T}B`, ship_to_name: `${T} khách B` })
  const a1 = await add(`${T}D2`, '20', 3)
  const tk1 = await restAll('reconcile_tasks', `select=id,status,action,new_ordered,warehouse_id&group_code=eq.${run.gc}&change_type=eq.LINE_ADDED`)
  const [r20] = await restAll('erp_outbound_orders', `select=id&od_number=eq.${T}D2&od_item=eq.20`)
  await api(`/external/do-sap/${r20?.id}`, 'PUT', { qty_base: 4 * upc, qty_sales: 4 })
  const tk1b = await restAll('reconcile_tasks', `select=id&group_code=eq.${run.gc}&change_type=eq.LINE_ADDED`)
  const apl = await api(`/wms/outbound/reconcile-tasks/${tk1[0]?.id}/resolve`, 'POST', { resolution: 'apply' })
  const keep = await api(`/wms/outbound/reconcile-tasks/${tk1[0]?.id}/resolve`, 'POST', { resolution: 'keep' })
  check('[13] SAP thêm dòng vào DO của chuyến ĐANG XUẤT ⇒ một việc "SAP thêm dòng" chờ quyết (cũ: im lặng, thiếu hàng) · sửa tiếp dòng đó không đẻ thêm việc · "Áp SAP" khi đang xuất ⇒ 409 bảo kho Tạm dừng · "Giữ WMS" ⇒ 200',
    a1.s === 201 && tk1.length === 1 && tk1[0].status === 'OPEN' && Number(tk1[0].new_ordered) === 3 * upc && tk1[0].warehouse_id === WH && tk1b.length === 1 && apl.s === 409 && apl.j?.error?.code === 'TRIP_RUNNING' && keep.s === 200,
    `thêm=${err(a1)} việc=${JSON.stringify(tk1)} sau=${tk1b.length} áp=${err(apl)} giữ=${err(keep)}`)

  await restWrite('erp_outbound_orders', 'POST', null, doRow(`${T}D4`, '10', 5))
  const done = await mkTrip(2, `${T}D4`, 'COMPLETED')
  const a2 = await add(`${T}D4`, '20', 2)
  const tk2 = await restAll('reconcile_tasks', `select=status,action&group_code=eq.${done.gc}&change_type=eq.LINE_ADDED`)
  check('[14] … của chuyến ĐÃ HOÀN THÀNH ⇒ chỉ ghi đối soát (đã đóng), không bắt ai quyết', a2.s === 201 && tk2.length === 1 && tk2[0].status === 'RESOLVED' && tk2[0].action === 'RECONCILE_ONLY', `${err(a2)} ${JSON.stringify(tk2)}`)

  // chuyến chưa bắt đầu: thêm tay / đổi số DO đều dội xuống chuyến
  const veh = (await restAll('VehicleType', 'select=name&is_active=eq.true&order=name&limit=1'))[0]?.name
  await restWrite('erp_outbound_orders', 'POST', null, doRow(`${T}D5`, '10', 5))
  const gc5 = `${T}_X_201226_5`
  const kh = await api('/external/khvc', 'POST', { group_code: gc5, do_no: `${T}D5`, warehouse_code: 'QA80', npp: `${T} khách B`, veh_type: veh, booking_category: FIX.MAT_POOL_CAT, dvvt: '', export_date: '2026-12-20' })
  const ordered = async () => { const g = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc5}`))[0]; if (!g) return -1; let s = 0; for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) for (const i of await restAll('OutboundItem', `select=cartons_ordered&do_id=eq.${d.id}`)) s += Number(i.cartons_ordered); return s / upc }
  const q0 = await ordered()
  const a3 = await add(`${T}D5`, '20', 2)
  const q1 = await ordered()
  check('[15] … của chuyến CHƯA BẮT ĐẦU ⇒ chuyến nhận dòng mới ngay: 5 → 7 thùng (cũ: thêm tay / nạp VL06O không dội)', kh.s === 201 && q0 === 5 && a3.s === 201 && q1 === 7, `kh=${err(kh)} ${q0}→${q1} ${a3.j?.data?.chain_error ?? ''}`)
  const [r5b] = await restAll('erp_outbound_orders', `select=id&od_number=eq.${T}D5&od_item=eq.20`)
  const mv = await api(`/external/do-sap/${r5b?.id}`, 'PUT', { od_number: `${T}D6` })
  const q2 = await ordered()
  check('[12] Đổi số DO của một dòng ⇒ chuyến đang mang DO cũ bớt đúng phần đó: 7 → 5 thùng', mv.s === 200 && q2 === 5, `${err(mv)} ${q1}→${q2} ${mv.j?.data?.chain_error ?? ''}`)

  // chuyến Tạm dừng: "Áp SAP" ⇒ chuyến nhận dòng mới
  const g5 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc5}`))[0]
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g5?.id}`, { status: 'IN_PROGRESS', started_at: now(), updated_at: now() })
  const a4 = await add(`${T}D5`, '30', 1)
  const [tk4] = await restAll('reconcile_tasks', `select=id&group_code=eq.${gc5}&change_type=eq.LINE_ADDED&status=eq.OPEN`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g5?.id}`, { status: 'PAUSED', updated_at: now() })
  const ap4 = await api(`/wms/outbound/reconcile-tasks/${tk4?.id}/resolve`, 'POST', { resolution: 'apply' })
  const q3 = await ordered()
  check('[16] Kho Tạm dừng rồi "Áp SAP" ⇒ 200, chuyến nhận dòng mới: 5 → 6 thùng, việc đóng', a4.s === 201 && !!tk4 && ap4.s === 200 && ap4.j?.data?.status === 'RESOLVED' && q3 === 6, `${err(a4)} việc=${!!tk4} áp=${err(ap4)} ${q2}→${q3}`)
} finally {
  await cleanup()
  const left = (await restAll('Customer', `select=id&ship_to_code=like.${T}*`)).length + (await restAll('erp_outbound_orders', `select=id&od_number=like.${T}*`)).length + (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${T}*`)).length + (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length
  check('[99] Dọn 0 sót', left === 0, `còn ${left}`)
}
finish('80-sap-customers')
