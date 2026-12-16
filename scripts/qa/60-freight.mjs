// GÓI 60 — CƯỚC VẬN CHUYỂN + DÒNG XE CHA–CON (đợt 1 TMS điều vận, 23/09; plan docs/plans/TMS_DISPATCH_PLAN.md 5.3 · 6.0–6.4).
// Bốn điều user chốt 23/09 mà gói này khoá lại:
//   [1] Dòng xe CON mang mã SAP nằm dưới CHA (VehicleType); seed 60 dòng, gán cha hàng loạt; cha rác → 400.
//   [2] Bảng cước khoá (kho × ĐVVT × dòng con × phường × hiệu lực); cùng khoá lần hai → 409; upload 2 pha
//       all-or-nothing, kiểm-trước phải nói đúng thêm / đè giá / không đổi.
//   [3] Phụ phí theo kho × ĐVVT, loại phải có trong danh mục; rớt điểm có min_stops + count_mode.
//   [4] Phân tuyến: ưu tiên khu vực + tỷ trọng, Σ tỷ trọng một kho ≤ 100 %.
//   [6] (23/09 mục 15) Dòng xe con khai ở Kế hoạch xuất dội xuống chuyến; cước dự tính tự tính khi dội, tính lại qua
//       POST /tms/freight/recompute; oracle độc lập = giá bảng cước × ceil(pallet từ master); Non tải theo underload_pct.
// Fixture QA60_*: dựng qua API thật, dọn bằng PostgREST.
import { login, api, restAll, restWrite, resolveFixtures, FIX, BASE, authToken, check, finish } from './lib.mjs'

const XLSX = (await import('../../backend/node_modules/xlsx/xlsx.mjs')).default
  ?? await import('../../backend/node_modules/xlsx/xlsx.mjs')
const PACK = '60-freight'
const SAP = 'QA60X01', WARD1 = 'QA60-Test', WARD2 = 'QA60-Test2'

await login(); await resolveFixtures()
const WH = FIX.WH_QR.id
const cos = await restAll('TransportCompany', `select=id,code,name&code=in.(DA,HA)`)
const DA = cos.find(c => c.code === 'DA'), HA = cos.find(c => c.code === 'HA')
if (!DA || !HA) throw new Error('Fixture: cần ĐVVT DA và HA trong danh mục TransportCompany')
const parents = (await api('/tms/vehicle-types')).j?.data ?? []
const XEPALLET = parents.find(p => p.code === 'XEPALLET')
// [6] dòng xe con trên Kế hoạch xuất → chuyến → cước dự tính: Số xe đúng dạng Mãkho_X_ddmmyy_stt của kho QR (Ba Vì)
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const [qy, qm, qd] = today.split('-')
const GC6 = `${FIX.WH_QR.code}_X_${qd}${qm}${qy.slice(2)}_98`   // stt PHẢI là số (validation derive) — 98 để không đụng xe thật
const DO6 = 'QA60DO1', SHIP6 = 'QA60SHIP'
const BK_CAT = (await restAll('LookupValue', 'select=value&type=eq.warehouse_type&order=sort_order&limit=1'))[0]?.value ?? null
const nowIso = () => new Date().toISOString()

async function upload(path, buf, extra = {}) {
  const fd = new FormData(); fd.append('file', new Blob([buf]), 'cuoc.xlsx')
  for (const [k, v] of Object.entries(extra)) fd.append(k, v)
  const r = await fetch(`${BASE}/api${path}`, { method: 'POST', headers: { Authorization: `Bearer ${authToken()}` }, body: fd })
  let j = null; try { j = JSON.parse(await r.text()) } catch { /* */ }
  return { s: r.status, j }
}
const xlsxOf = (rows) => { const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Cuoc'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) }
const tariffRow = (o) => ({
  'Tỉnh/TP (Cũ)': 'QA', 'Quận/Huyện (Cũ)': 'QA', 'Tỉnh/TP (Mới)': 'QA60 Tỉnh', 'Phường/Xã (Mới)': o.ward, 'Cự ly (Km)': o.km ?? 12,
  'DVVT': o.dvvt ?? 'Đông Á', 'Loại xe': 'QA60 Xe 9 Pallet', 'Cước (VND)': o.price, 'Mã xe SAP': o.sap ?? SAP,
})

// Dọn fixture kế hoạch/chuyến của [6] (khuôn gói 12: con trước cha; chuyến plan_dropped KHÔNG tự xoá nên phải dọn tay)
async function cleanupPlan() {
  const gdos = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC6}`)
  const gids = gdos.map(g => g.id)
  if (gids.length) {
    const csv = `(${gids.join(',')})`
    const dos = await restAll('OutboundDelivery', `select=id&gdo_id=in.${csv}`)
    if (dos.length) {
      const doCsv = `(${dos.map(d => d.id).join(',')})`
      const items = await restAll('OutboundItem', `select=id&do_id=in.${doCsv}`)
      if (items.length) await restWrite('OutboundScanEntry', 'DELETE', `item_id=in.(${items.map(i => i.id).join(',')})`).catch(() => {})
      await restWrite('OutboundItem', 'DELETE', `do_id=in.${doCsv}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `gdo_id=in.${csv}`).catch(() => {})
    }
    await restWrite('wms_tasks', 'DELETE', `gdo_id=in.${csv}`).catch(() => {})
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=in.${csv}`).catch(() => {})
  }
  await restWrite('reconcile_tasks', 'DELETE', `group_code=eq.${GC6}`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=eq.${GC6}`).catch(() => {})
  for (const o of await restAll('TmsOrder', `select=id&order_code=eq.${GC6}`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=eq.${GC6}`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${DO6}`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=eq.${SHIP6}`).catch(() => {})
}
async function cleanup() {
  await cleanupPlan()
  const vm = await restAll('vehicle_model', `select=id&sap_code=like.QA60*`)
  const ids = vm.map(v => v.id)
  if (ids.length) {
    await restWrite('freight_tariff', 'DELETE', `vehicle_model_id=in.(${ids.join(',')})`).catch(() => {})
    await restWrite('freight_surcharge', 'DELETE', `vehicle_model_id=in.(${ids.join(',')})`).catch(() => {})
  }
  await restWrite('freight_tariff', 'DELETE', `ward_code=like.QA60*`).catch(() => {})
  await restWrite('freight_surcharge', 'DELETE', `note=like.QA60*`).catch(() => {})
  await restWrite('carrier_allocation', 'DELETE', `area_code=like.QA60*`).catch(() => {})
  await restWrite('carrier_share_target', 'DELETE', `note=like.QA60*`).catch(() => {})
  if (ids.length) await restWrite('vehicle_model', 'DELETE', `id=in.(${ids.join(',')})`).catch(() => {})
}
await cleanup()

try {
  // ── [1] Dòng xe con ──
  const list = await api('/tms/vehicle-models')
  const seeded = list.j?.data?.items ?? []
  const m30 = seeded.find(m => m.sap_code === '910000030')
  check('1a. GET vehicle-models: seed ≥ 60 dòng, 910000030 = 16 pallet · PER_PALLET · PALLET', list.s === 200 && seeded.length >= 60
    && m30?.max_pallets === 16 && m30?.tariff_unit === 'PER_PALLET' && m30?.capacity_mode === 'PALLET',
    `http=${list.s} n=${seeded.length} m30=${JSON.stringify(m30 ? { p: m30.max_pallets, u: m30.tariff_unit } : null)}`)
  const m05 = seeded.find(m => m.sap_code === '910000005')
  // 3,85 = 3,5 tấn danh định + 10 % cho phép vượt tải (user chốt 03/10: "tôi yêu cầu 10% mà").
  check('1a2. 910000005 "Xe tải 3,5 tấn (nóng)" = 3,85 tấn (danh định + 10 %) · HOT · PER_TRIP', Number(m05?.max_tons) === 3.85 && m05?.temp_mode === 'HOT' && m05?.tariff_unit === 'PER_TRIP', JSON.stringify(m05 ? { t: m05.max_tons, tm: m05.temp_mode, u: m05.tariff_unit } : null))

  // 02/10 (user): tạo dòng con BẮT BUỘC cha + điều kiện bảo quản + sức chứa theo thước đo — thiếu là 400, không còn "chưa gán cha"
  const BODY = { sap_code: SAP, name: 'QA60 Xe 9 Pallet', parent_type_id: XEPALLET?.id, storage_conditions: ['AMBIENT'], capacity_mode: 'PALLET', max_pallets: 9, tariff_unit: 'PER_PALLET' }
  const noP = await api('/tms/vehicle-models', 'POST', { ...BODY, parent_type_id: undefined })
  const noC = await api('/tms/vehicle-models', 'POST', { ...BODY, storage_conditions: [] })
  const noCap = await api('/tms/vehicle-models', 'POST', { ...BODY, max_pallets: undefined, max_tons: 9 })
  check('1b0. POST thiếu cha → 400 · thiếu điều kiện bảo quản → 400 · đo bằng Pallet mà không khai pallet (chỉ khai tấn) → 400 CAPACITY_REQUIRED',
    noP.s === 400 && noC.s === 400 && noCap.s === 400 && noCap.j?.error?.code === 'CAPACITY_REQUIRED', `cha=${noP.s} đk=${noC.s} cap=${noCap.s}/${noCap.j?.error?.code}`)
  const cr = await api('/tms/vehicle-models', 'POST', BODY)
  const vmId = cr.j?.data?.id
  check('1b. POST vehicle-models đủ cha + ĐK + sức chứa → 201', cr.s === 201 && !!vmId && cr.j?.data?.parent_type_id === XEPALLET?.id && JSON.stringify(cr.j?.data?.storage_conditions) === '["AMBIENT"]', `http=${cr.s} ${cr.j?.error?.message ?? ''}`)
  const dup = await api('/tms/vehicle-models', 'POST', { ...BODY, name: 'trùng' })
  check('1b2. POST cùng mã SAP lần hai → 409', dup.s === 409, `http=${dup.s}`)
  const badP = await api('/tms/vehicle-models/assign-parent', 'PATCH', { ids: [vmId], parent_type_id: 'khong-co-that' })
  check('1c. Gán cha rác → 400', badP.s === 400, `http=${badP.s}`)
  const asg = await api('/tms/vehicle-models/assign-parent', 'PATCH', { ids: [vmId], parent_type_id: XEPALLET?.id })
  const after = (await api('/tms/vehicle-models?unassigned=1')).j?.data?.items ?? []
  const mine = ((await api('/tms/vehicle-models')).j?.data?.items ?? []).find(m => m.id === vmId)
  check('1c2. Gán cha XEPALLET → updated 1 · dòng mang parent.code XEPALLET · không trong ?unassigned=1 · gỡ cha (null) → 400',
    asg.s === 200 && asg.j?.data?.updated === 1 && mine?.parent?.code === 'XEPALLET' && !after.some(m => m.id === vmId)
    && (await api('/tms/vehicle-models/assign-parent', 'PATCH', { ids: [vmId], parent_type_id: null })).s === 400, `http=${asg.s} parent=${mine?.parent?.code}`)
  const badU = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_pallets: null })
  check('1d. PUT xoá pallet tối đa của dòng xe đo bằng Pallet → 400 CAPACITY_REQUIRED (kiểm trên bản sau khi ghép)', badU.s === 400 && badU.j?.error?.code === 'CAPACITY_REQUIRED', `http=${badU.s} code=${badU.j?.error?.code}`)
  const okU = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_drops: 3, underload_pct: 60, max_m3: 5 })
  // cột underload_pct / max_m3 còn tồn tại tới khi migration 20261003b áp (sau Preview) ⇒ chỉ kiểm KHÔNG LƯU giá trị gửi lên, không kiểm khoá vắng mặt
  check('1d2. PUT hợp lệ → 200, giữ giá trị; underload_pct / max_m3 của bundle cũ bị bỏ qua (không 400, không lưu)', okU.s === 200 && okU.j?.data?.max_drops === 3 && okU.j?.data?.underload_pct !== 60 && okU.j?.data?.max_m3 !== 5, `http=${okU.s} under=${okU.j?.data?.underload_pct} m3=${okU.j?.data?.max_m3}`)

  // ── [1e] DÒNG XE THEO KHO (03/10 — user: "mỗi kho sẽ có setting khác nhau: Bàu Bàng có xe 1,9 tấn, Ba Vì không";
  //        "thêm dòng xe thì bắt buộc thêm ở Chung, không cho master data khác nhau ở các kho") ──
  // RIÊNG THEO TỪNG Ô (03/10 chiều, user: "đổi 1 điểm tại kho mà mọi setting Chung không với tới nữa — chưa hợp lý")
  const ov1 = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { max_pallets: 12 })
  const atWh = ((await api(`/tms/vehicle-models?warehouse_id=${WH}`)).j?.data?.items ?? []).find(m => m.id === vmId)
  const shared = ((await api('/tms/vehicle-models')).j?.data?.items ?? []).find(m => m.id === vmId)
  check('1e. PUT riêng kho CHỈ pallet 12 → 201, wh_fields = [max_pallets] (is_active + điểm giao vẫn theo Chung) · GET ?warehouse_id= in 12 + shared 9 · GET Chung vẫn 9',
    ov1.s === 201 && ov1.j?.data?.max_pallets === 12 && ov1.j?.data?.max_drops === 3 && ov1.j?.data?.is_active === true && JSON.stringify(ov1.j?.data?.wh_fields) === '["max_pallets"]'
    && atWh?.max_pallets === 12 && atWh?.wh_override === true && JSON.stringify(atWh?.wh_fields) === '["max_pallets"]' && atWh?.shared?.max_pallets === 9 && shared?.max_pallets === 9 && shared?.wh_override === false,
    `put=${ov1.s} ${ov1.j?.error?.message ?? ''} row=${JSON.stringify(ov1.j?.data ? { p: ov1.j.data.max_pallets, d: ov1.j.data.max_drops, a: ov1.j.data.is_active, f: ov1.j.data.wh_fields } : null)} atWh=${atWh?.max_pallets}/${JSON.stringify(atWh?.wh_fields)} shared=${shared?.max_pallets}`)
  const ov2 = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { is_active: false })
  const upShared = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_pallets: 10, max_drops: 4 })
  const atWh2 = ((await api(`/tms/vehicle-models?warehouse_id=${WH}`)).j?.data?.items ?? []).find(m => m.id === vmId)
  const activeAtWh = ((await api(`/tms/vehicle-models?warehouse_id=${WH}&is_active=true`)).j?.data?.items ?? []).some(m => m.id === vmId)
  check('1e2. PUT thêm tắt ở kho → 200, wh_fields = [is_active, max_pallets], pallet riêng giữ 12 · đổi Chung (pallet 10, điểm giao 4): kho VẪN 12 pallet nhưng điểm giao THEO CHUNG = 4 · ?is_active=true tại kho không còn dòng này',
    ov2.s === 200 && ov2.j?.data?.is_active === false && ov2.j?.data?.max_pallets === 12 && upShared.s === 200
    && atWh2?.max_pallets === 12 && atWh2?.is_active === false && atWh2?.max_drops === 4 && atWh2?.shared?.max_pallets === 10 && JSON.stringify(atWh2?.wh_fields) === '["is_active","max_pallets"]' && !activeAtWh,
    `put2=${ov2.s}/${ov2.j?.data?.is_active}/${ov2.j?.data?.max_pallets} shared=${upShared.s} atWh=${atWh2?.max_pallets}/${atWh2?.is_active}/drops=${atWh2?.max_drops}/${JSON.stringify(atWh2?.wh_fields)} active=${activeAtWh}`)
  const ovZero = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { max_pallets: 0 })
  const ovWh = await api(`/tms/vehicle-models/${vmId}/warehouses/khong-co-kho`, 'PUT', { is_active: true })
  const ovVm = await api(`/tms/vehicle-models/00000000-0000-0000-0000-000000000000/warehouses/${WH}`, 'PUT', { is_active: true })
  // pallet null = ô sức chứa VỀ THEO CHUNG (10) — còn ô dùng/không vẫn riêng (false)
  const ovNull = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { max_pallets: null })
  check('1e3. pallet 0 → 400 · kho rác → 404 · dòng xe rác → 404 · pallet null = ô đó về theo Chung (10), ô dùng/không vẫn riêng (wh_fields = [is_active])',
    ovZero.s === 400 && ovWh.s === 404 && ovVm.s === 404 && ovNull.s === 200 && ovNull.j?.data?.max_pallets === 10 && ovNull.j?.data?.is_active === false && JSON.stringify(ovNull.j?.data?.wh_fields) === '["is_active"]',
    `zero=${ovZero.s} wh=${ovWh.s} vm=${ovVm.s} null=${ovNull.s}/${ovNull.j?.data?.max_pallets}/${JSON.stringify(ovNull.j?.data?.wh_fields)}`)
  // ô cuối cùng về theo Chung ⇒ không còn dòng riêng ⇒ DELETE "Về theo chung" 404 (không có gì để bỏ)
  const ovLast = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { is_active: null })
  const clr0 = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'DELETE')
  const ovAgain = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { max_drops: 2, is_active: true })
  const clr = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'DELETE')
  const clr2 = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'DELETE')
  const atWh3 = ((await api(`/tms/vehicle-models?warehouse_id=${WH}`)).j?.data?.items ?? []).find(m => m.id === vmId)
  check('1e4. Ô riêng cuối về theo Chung ⇒ wh_override=false, dòng riêng tự xoá (DELETE → 404) · khai lại 2 ô → 201 · DELETE "Về theo chung" → 200, kho đọc lại Chung (10 · 4 điểm · hoạt động) · DELETE lần hai → 404',
    ovLast.s === 200 && ovLast.j?.data?.wh_override === false && clr0.s === 404 && ovAgain.s === 201 && JSON.stringify(ovAgain.j?.data?.wh_fields) === '["is_active","max_drops"]'
    && clr.s === 200 && clr2.s === 404 && atWh3?.max_pallets === 10 && atWh3?.max_drops === 4 && atWh3?.is_active === true && atWh3?.wh_override === false,
    `last=${ovLast.s}/${ovLast.j?.data?.wh_override} del0=${clr0.s} again=${ovAgain.s}/${JSON.stringify(ovAgain.j?.data?.wh_fields)} del=${clr.s}/${clr2.s} atWh=${atWh3?.max_pallets}/${atWh3?.max_drops}/${atWh3?.is_active}/${atWh3?.wh_override}`)
  await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_pallets: 9, max_drops: 3 })

  // ── [2] Bảng cước ──
  const t1 = await api('/tms/freight/tariffs', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, vehicle_model_id: vmId, ward_code: WARD1, price: 250000, distance_km: 12 })
  const tId = t1.j?.data?.id
  check('2a. POST tariff → 201', t1.s === 201 && !!tId, `http=${t1.s} ${t1.j?.error?.message ?? ''}`)
  const t1d = await api('/tms/freight/tariffs', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, vehicle_model_id: vmId, ward_code: WARD1, price: 999 })
  check('2a2. Cùng khoá (kho·ĐVVT·dòng xe·phường·hiệu lực từ) lần hai → 409', t1d.s === 409, `http=${t1d.s}`)
  const tBad = await api('/tms/freight/tariffs', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, vehicle_model_id: 'khong-co', ward_code: WARD1, price: 1 })
  check('2a3. Dòng xe không tồn tại → 400', tBad.s === 400, `http=${tBad.s}`)
  const tl = await api(`/tms/freight/tariffs?warehouse_id=${WH}&q=QA60`)
  const tRow = tl.j?.data?.items?.find(r => r.id === tId)
  check('2b. GET tariffs lọc kho + q: thấy dòng, kèm tên kho/ĐVVT/dòng xe + tariff_unit', tl.s === 200 && !!tRow && tRow.company?.code === 'DA' && tRow.model?.sap_code === SAP && tRow.model?.tariff_unit === 'PER_PALLET' && !!tRow.warehouse?.name,
    `http=${tl.s} total=${tl.j?.data?.total}`)
  const tu = await api(`/tms/freight/tariffs/${tId}`, 'PUT', { price: 260000, effective_to: '2020-01-01' })
  check('2c. PUT effective_to < effective_from → 400', tu.s === 400, `http=${tu.s}`)
  const tu2 = await api(`/tms/freight/tariffs/${tId}`, 'PUT', { price: 260000 })
  check('2c2. PUT đổi giá → 200', tu2.s === 200 && Number(tu2.j?.data?.price) === 260000, `http=${tu2.s}`)

  // Upload 2 pha: 1 dòng đè giá (khoá đã có) + 1 dòng mới + 1 dòng ĐVVT lạ → kiểm-trước 1 lỗi, ghi thật 400 không ghi gì
  const bad = xlsxOf([tariffRow({ ward: WARD1, price: 270000 }), tariffRow({ ward: WARD2, price: 300000 }), tariffRow({ ward: 'QA60-Test3', price: 1, dvvt: 'DVVT KHONG CO' })])
  const pfBad = await upload('/tms/freight/tariffs/upload?preflight=1', bad, { warehouse_id: WH })
  check('2d. Upload kiểm-trước có ĐVVT lạ: errors_total 1 · will_write 0 · to_update 1 · to_insert 1 (vẫn đếm đúng phần hợp lệ)',
    pfBad.s === 200 && pfBad.j?.data?.errors_total === 1 && pfBad.j?.data?.will_write === 0 && pfBad.j?.data?.to_update === 1 && pfBad.j?.data?.to_insert === 1,
    `http=${pfBad.s} err=${pfBad.j?.data?.errors_total} ins=${pfBad.j?.data?.to_insert} upd=${pfBad.j?.data?.to_update} ww=${pfBad.j?.data?.will_write}`)
  const wrBad = await upload('/tms/freight/tariffs/upload', bad, { warehouse_id: WH })
  const n2 = (await restAll('freight_tariff', `select=id&ward_code=eq.${WARD2}`)).length
  check('2d2. Ghi thật file lỗi → 400 TARIFF_INVALID, KHÔNG ghi gì (all-or-nothing)', wrBad.s === 400 && wrBad.j?.error?.code === 'TARIFF_INVALID' && n2 === 0, `http=${wrBad.s} code=${wrBad.j?.error?.code} n2=${n2}`)
  const good = xlsxOf([tariffRow({ ward: WARD1, price: 270000 }), tariffRow({ ward: WARD2, price: 300000 })])
  const pf = await upload('/tms/freight/tariffs/upload?preflight=1', good, { warehouse_id: WH })
  check('2e. Kiểm-trước file sạch: to_insert 1 · to_update 1 · 0 lỗi · có ô "Phường chưa thấy trong SAP" (phường QA60 không có khách)',
    pf.s === 200 && pf.j?.data?.to_insert === 1 && pf.j?.data?.to_update === 1 && pf.j?.data?.errors_total === 0 && pf.j?.data?.extra?.some(e => /chưa thấy trong SAP/.test(e.label)),
    `http=${pf.s} ins=${pf.j?.data?.to_insert} upd=${pf.j?.data?.to_update}`)
  const wr = await upload('/tms/freight/tariffs/upload', good, { warehouse_id: WH })
  const t1b = tId ? (await restAll('freight_tariff', `select=id,price&id=eq.${tId}`))[0] : null
  check('2e2. Ghi thật: inserted 1 · updated 1 · dòng cũ GIỮ id, giá đè 270.000', wr.s === 200 && wr.j?.data?.inserted === 1 && wr.j?.data?.updated === 1 && Number(t1b?.price) === 270000,
    `http=${wr.s} ins=${wr.j?.data?.inserted} upd=${wr.j?.data?.updated} price=${t1b?.price}`)
  const pf2 = await upload('/tms/freight/tariffs/upload?preflight=1', good, { warehouse_id: WH })
  check('2e3. Kiểm-trước lần hai (file y hệt) = 0 thêm · 0 đè · ô "Không đổi" = 2', pf2.s === 200 && pf2.j?.data?.to_insert === 0 && pf2.j?.data?.to_update === 0
    && Number(pf2.j?.data?.extra?.find(e => /Không đổi/.test(e.label))?.value) === 2, `ins=${pf2.j?.data?.to_insert} upd=${pf2.j?.data?.to_update}`)
  // 16/12 (TMS-13): kỳ hiệu lực gõ kiểu VN "01/10/2027" — qua bước kiểm mà ghi bằng chuỗi thô là lỗi ngày khi ghi; cùng giá cùng phường nhưng KỲ KHÁC là dòng mới
  const wrVn = await upload('/tms/freight/tariffs/upload', good, { warehouse_id: WH, effective_from: '01/10/2027' })
  const vnRows = await restAll('freight_tariff', `select=effective_from&ward_code=in.(${WARD1},${WARD2})&effective_from=eq.2027-10-01`)
  check('2e4. Hiệu lực từ "01/10/2027" ⇒ 200, hai dòng mới của kỳ 2027-10-01 (cũ: lỗi khi ghi)', wrVn.s === 200 && wrVn.j?.data?.inserted === 2 && vnRows.length === 2, `http=${wrVn.s} ${wrVn.j?.error?.message ?? ''} ins=${wrVn.j?.data?.inserted} n=${vnRows.length}`)
  await restWrite('freight_tariff', 'DELETE', `ward_code=in.(${WARD1},${WARD2})&effective_from=eq.2027-10-01`)
  const noWh = xlsxOf([tariffRow({ ward: WARD1, price: 1 })])
  const pfNoWh = await upload('/tms/freight/tariffs/upload?preflight=1', noWh)
  check('2f. Không chọn kho và file không có cột Kho xuất → lỗi nêu rõ ở từng dòng', pfNoWh.s === 200 && pfNoWh.j?.data?.errors_total === 1 && /Kho xuất/.test(pfNoWh.j?.data?.errors?.[0] ?? ''), `http=${pfNoWh.s} err=${pfNoWh.j?.data?.errors?.[0]?.slice(0, 80)}`)

  // ── [3] Phụ phí ──
  const s1 = await api('/tms/freight/surcharges', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, kind: 'DROP_POINT', amount: 100000, per: 'PER_STOP', count_mode: 'ALL_STOPS', min_stops: 2, note: 'QA60 rớt điểm' })
  const sId = s1.j?.data?.id
  check('3a. POST phụ phí rớt điểm PER_STOP → 201, min_stops 2, ALL_STOPS', s1.s === 201 && !!sId && s1.j?.data?.min_stops === 2 && s1.j?.data?.count_mode === 'ALL_STOPS', `http=${s1.s} ${s1.j?.error?.message ?? ''}`)
  const sBad = await api('/tms/freight/surcharges', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, kind: 'BOGUS_KIND', amount: 1, per: 'PER_TRIP', note: 'QA60' })
  check('3b. Loại phụ phí không có trong danh mục → 400', sBad.s === 400, `http=${sBad.s}`)
  const s2 = await api('/tms/freight/surcharges', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, vehicle_model_id: vmId, kind: 'LOADING', amount: 150000, per: 'PER_TRIP', note: 'QA60 bốc xếp' })
  check('3c. Phụ phí bốc xếp theo dòng xe cụ thể → 201', s2.s === 201, `http=${s2.s}`)
  const sl = await api(`/tms/freight/surcharges?warehouse_id=${WH}&company_id=${DA.id}`)
  check('3d. GET surcharges: thấy 2 dòng QA60 + danh mục kinds ≥ 4 (DROP_POINT/LOADING/WAITING/OTHER)',
    sl.s === 200 && (sl.j?.data?.items ?? []).filter(x => /QA60/.test(x.note ?? '')).length === 2 && (sl.j?.data?.kinds ?? []).length >= 4, `http=${sl.s} kinds=${sl.j?.data?.kinds?.length}`)
  const su = await api(`/tms/freight/surcharges/${sId}`, 'PUT', { amount: 120000, count_mode: 'EXTRA_STOPS' })
  check('3e. PUT phụ phí → 200 đổi count_mode EXTRA_STOPS', su.s === 200 && su.j?.data?.count_mode === 'EXTRA_STOPS' && Number(su.j?.data?.amount) === 120000, `http=${su.s}`)

  // ── [4] Phân tuyến ĐVVT ──
  const a1 = await api('/tms/freight/allocations', 'POST', { from_warehouse_id: WH, area_kind: 'WARD', area_code: WARD1, transport_company_id: DA.id, priority: 1 })
  const aId = a1.j?.data?.id
  check('4a. POST ưu tiên khu vực (WARD QA60-Test → DA, ưu tiên 1) → 201', a1.s === 201 && !!aId, `http=${a1.s} ${a1.j?.error?.message ?? ''}`)
  const a1d = await api('/tms/freight/allocations', 'POST', { from_warehouse_id: WH, area_kind: 'WARD', area_code: WARD1, transport_company_id: DA.id, priority: 2 })
  check('4a2. Cùng (kho·cấp·khu vực·ĐVVT·hiệu lực) lần hai → 409', a1d.s === 409, `http=${a1d.s}`)
  const au = await api(`/tms/freight/allocations/${aId}`, 'PUT', { priority: 2 })
  check('4b. PUT priority → 200', au.s === 200 && au.j?.data?.priority === 2, `http=${au.s}`)
  // Tỷ trọng ĐVVT: kho Ba Vì là kho THẬT và tỷ trọng là CẤU HÌNH THẬT (user khai 24/09) ⇒ KHÔNG
  // được giả định kho còn trống 100 %. Bản cũ gõ cứng 60 + 40 nên đỏ ngay hôm có người khai thật —
  // đúng lớp "gói QA đụng dữ liệu dùng chung". Nay ĐO chỗ trống rồi kiểm chính LUẬT Σ ≤ 100.
  const sh0 = await api(`/tms/freight/allocations?warehouse_id=${WH}`)
  const realShares = (sh0.j?.data?.shares ?? []).filter(x => x.effective_now && x.note !== 'QA60')
  const sumReal = realShares.reduce((a, x) => a + Number(x.share_pct), 0)
  const room = Math.round((100 - sumReal) * 10) / 10
  // ĐVVT fixture phải là ĐVVT CHƯA có dòng tỷ trọng thật ở kho này: dựng lên ĐVVT đã khai thật thì
  // đụng unique (kho, ĐVVT, hiệu lực từ) và làm lệch phép tính Σ.
  const busy = new Set(realShares.map(x => x.transport_company_id))
  const freeCos = (await restAll('TransportCompany', 'select=id,code,name&is_active=is.true&order=code&limit=200')).filter(c => !busy.has(c.id))
  let shId = null, sh2 = { j: {} }, nQa = 0
  if (room < 2 || freeCos.length < 2) {
    check(`4c. bỏ qua fixture tỷ trọng — kho đã khai thật ${sumReal} % (chỗ trống ${room} %), ĐVVT còn trống ${freeCos.length}`, true, 'không còn chỗ dựng ca kiểm Σ ≤ 100')
  } else {
    const [C1, C2] = freeCos
    const p1 = Math.round((room - 1) * 10) / 10       // chừa đúng 1 % cho bước sau
    const sh1 = await api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: C1.id, share_pct: p1, note: 'QA60' })
    shId = sh1.j?.data?.id
    check(`4c. POST tỷ trọng ${C1.code} ${p1} % (chỗ trống ${room} %, kho đã khai thật ${sumReal} %) → 201`, sh1.s === 201 && !!shId, `http=${sh1.s} ${sh1.j?.error?.message ?? ''}`)
    const sh2bad = await api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: C2.id, share_pct: 2, note: 'QA60' })
    check(`4c2. ${C2.code} 2 % khi chỗ trống chỉ còn 1 % → 400 (Σ > 100 %)`, sh2bad.s === 400 && /100/.test(sh2bad.j?.error?.message ?? ''), `http=${sh2bad.s} msg=${sh2bad.j?.error?.message?.slice(0, 80)}`)
    sh2 = await api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: C2.id, share_pct: 1, note: 'QA60' })
    check(`4c3. ${C2.code} 1 % → 201 (Σ = đúng 100 %)`, sh2.s === 201, `http=${sh2.s}`)
    const shUp = await api(`/tms/freight/shares/${shId}`, 'PUT', { share_pct: Math.round((p1 + 1) * 10) / 10 })
    check(`4c4. PUT ${C1.code} lên ${Math.round((p1 + 1) * 10) / 10} % → 400 (Σ > 100 %)`, shUp.s === 400, `http=${shUp.s}`)
    // Cửa POST phải đếm CẢ dòng của chính ĐVVT đó: thêm dòng thứ hai cho C1 (ngày hiệu lực khác) mà
    // bỏ qua phần nó đang giữ thì Σ vượt 100 âm thầm và engine gặp hai mục tiêu cho một ĐVVT.
    const dup = await api('/tms/freight/shares', 'POST', { from_warehouse_id: WH, transport_company_id: C1.id, share_pct: p1, effective_from: '2026-12-01', note: 'QA60' })
    check(`4c5. Thêm dòng THỨ HAI cho ${C1.code} (ngày hiệu lực khác) → 400, không bỏ qua phần nó đang giữ`, dup.s === 400, `http=${dup.s} msg=${dup.j?.error?.message?.slice(0, 90) ?? ''}`)
    if (dup.j?.data?.id) await api(`/tms/freight/shares/${dup.j.data.id}`, 'DELETE')
    nQa = 2
  }
  const al = await api(`/tms/freight/allocations?warehouse_id=${WH}`)
  check(`4d. GET allocations: 1 ưu tiên QA60 (effective_now) + ${nQa} tỷ trọng QA60`, al.s === 200
    && (al.j?.data?.allocations ?? []).filter(x => x.area_code === WARD1 && x.effective_now).length === 1
    && (al.j?.data?.shares ?? []).filter(x => x.note === 'QA60').length === nQa, `http=${al.s}`)

  // ── [6] Dòng xe con trên Kế hoạch xuất → chuyến → cước dự tính + tải (đợt 1 mục 15, 23/09) ──
  // Oracle độc lập: cước = giá bảng cước WARD1 (270.000, upload ở [2e2]) × ceil(pallet), pallet = (qty/upc)/cpp từ master.
  {
    const mat = (await restAll('Material', `select=units_per_carton,cartons_per_pallet&material_code=eq.${FIX.MAT_POOL}`))[0]
    const qty = 100
    const expectPallets = (qty / Number(mat.units_per_carton)) / Number(mat.cartons_per_pallet)
    // + phụ phí BỐC XẾP 150.000 trọn chuyến của đúng dòng xe này ([3c]); rớt điểm [3a] KHÔNG tính vì chuyến 1 điểm giao (< min_stops 2)
    const expectFreight = 270000 * Math.ceil(expectPallets - 1e-9) + 150000
    // Seed: DO raw có phường WARD1 (như ZSD02 điền) + khách hàng cùng phường
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: DO6, od_item: '10', material_code: FIX.MAT_POOL, qty_base: qty,
      ship_to_code: SHIP6, ship_to_name: 'QA60 NPP', ward_code: WARD1, plant: (await restAll('Warehouse', `select=sap_plant&id=eq.${WH}`))[0]?.sap_plant ?? null,
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
    await restWrite('Customer', 'POST', null, { id: crypto.randomUUID(), ship_to_code: SHIP6, name: 'QA60 NPP', ward_code: WARD1, is_active: true, auto_created: true, updated_at: nowIso() }).catch(() => {})
    const vtName = XEPALLET?.name ?? (await restAll('VehicleType', 'select=name&is_active=eq.true&order=name&limit=1'))[0]?.name

    const badVm = await api('/external/khvc', 'POST', { group_code: GC6, do_no: DO6, npp: 'QA60 NPP', export_date: today, veh_type: vtName, dvvt: 'Đông Á', booking_category: BK_CAT, vehicle_model_id: 'khong-phai-uuid' })
    check('6a. Thêm dòng KH xuất với dòng xe con RÁC → 400 (không 500 22P02)', badVm.s === 400, `http=${badVm.s} ${badVm.j?.error?.message?.slice(0, 80) ?? ''}`)
    const mk = await api('/external/khvc', 'POST', { group_code: GC6, do_no: DO6, npp: 'QA60 NPP', export_date: today, veh_type: vtName, dvvt: 'Đông Á', booking_category: BK_CAT, vehicle_model_id: vmId })
    const khId = mk.j?.data?.id
    const gdo6 = (await restAll('GroupDeliveryOrder', `select=id,status,vehicle_model_id,freight_estimated,freight_tariff_id,freight_detail&group_code=eq.${GC6}`))[0]
    check('6b. Thêm dòng KH xuất có dòng xe con → 201; chuyến sinh ra MANG vehicle_model_id', mk.s === 201 && !!gdo6 && gdo6.vehicle_model_id === vmId,
      `http=${mk.s} ${mk.j?.error?.message ?? ''} gdo=${gdo6 ? gdo6.vehicle_model_id === vmId : 'none'}`)
    check(`6c. Cước dự tính tự tính khi dội kế hoạch = ${expectFreight.toLocaleString('vi-VN')} (270.000 × ceil(${expectPallets.toFixed(4)} pallet) + bốc xếp 150.000; rớt điểm 0 vì 1 điểm), tariff_id = dòng cước WARD1, basis PLAN`,
      !!gdo6 && Number(gdo6.freight_estimated) === expectFreight && gdo6.freight_tariff_id === tId && gdo6.freight_detail?.basis === 'PLAN' && gdo6.freight_detail?.ward === WARD1,
      `freight=${gdo6?.freight_estimated} tariff=${gdo6?.freight_tariff_id === tId} reason=${gdo6?.freight_detail?.reason ?? '—'} ward=${gdo6?.freight_detail?.ward}`)
    const listK = await api(`/external/khvc?group_code_eq=${encodeURIComponent(GC6)}&page_size=10`)
    const row6 = (listK.j?.data?.items ?? []).find(x => x.do_no === DO6)
    check('6d. GET khvc: dòng mang vehicle_model {sap_code, name} để bảng in tên (không in uuid)', listK.s === 200 && row6?.vehicle_model?.sap_code === SAP, `http=${listK.s} vm=${JSON.stringify(row6?.vehicle_model ?? null)}`)
    const listG = await api(`/wms/outbound?page=1&limit=50&date=${today}&warehouse_id=${WH}`)
    const g6 = (listG.j?.data?.items ?? []).find(x => x.group_code === GC6)
    check('6e. GET outbound (list phân trang): chuyến có vehicle_model.name · load.pct (so sức chứa 9 pallet) · freight_estimated',
      listG.s === 200 && g6?.vehicle_model?.sap_code === SAP && g6?.load?.basis === 'PALLET' && Number(g6?.load?.cap) === 9 && g6?.load?.pct != null && Number(g6?.freight_estimated) === expectFreight,
      `http=${listG.s} vm=${g6?.vehicle_model?.sap_code} load=${JSON.stringify(g6?.load ?? null)} freight=${g6?.freight_estimated}`)
    // 02/10: ô Non tải của dòng xe đã bỏ — ngưỡng đọc từ KHO (dải tải theo cha → ngưỡng kho → 70); kho fixture không khai dải cho XEPALLET ⇒ 70
    const whUnder = (await restAll('Warehouse', `select=dispatch_underload_pct,dispatch_load_bands&id=eq.${WH}`))[0]
    const expectUnder = Number(whUnder?.dispatch_load_bands?.[XEPALLET?.id]?.min) >= 0 ? Number(whUnder.dispatch_load_bands[XEPALLET.id].min) : (Number(whUnder?.dispatch_underload_pct) > 0 ? Number(whUnder.dispatch_underload_pct) : 70)
    check('6e2. Chuyến 0,02 pallet trên xe 9 pallet ⇒ NON TẢI; ngưỡng là của KHO (dải theo cha → ngưỡng kho → 70), không còn ô của dòng xe', g6?.load?.underload === true && Number(g6?.load?.underload_pct) === expectUnder, `load=${JSON.stringify(g6?.load ?? null)} expect=${expectUnder}`)

    // Bỏ dòng xe con → chuyến mất cước, lý do nói rõ "Chưa chọn dòng xe con"
    const un = await api(`/external/khvc/${khId}`, 'PUT', { group_code: GC6, do_no: DO6, npp: 'QA60 NPP', export_date: today, veh_type: vtName, dvvt: 'Đông Á', booking_category: BK_CAT, vehicle_model_id: null })
    const gdo6b = (await restAll('GroupDeliveryOrder', `select=id,vehicle_model_id,freight_estimated,freight_detail&group_code=eq.${GC6}`))[0]
    check('6f. PUT bỏ dòng xe con → chuyến vehicle_model_id NULL, cước NULL kèm lý do "Chưa chọn dòng xe con"',
      un.s === 200 && gdo6b?.vehicle_model_id === null && gdo6b?.freight_estimated === null && /Chưa chọn dòng xe con/.test(gdo6b?.freight_detail?.reason ?? ''),
      `http=${un.s} vm=${gdo6b?.vehicle_model_id} freight=${gdo6b?.freight_estimated} reason=${gdo6b?.freight_detail?.reason?.slice(0, 60)}`)
    const re = await api(`/external/khvc/${khId}`, 'PUT', { group_code: GC6, do_no: DO6, npp: 'QA60 NPP', export_date: today, veh_type: vtName, dvvt: 'Đông Á', booking_category: BK_CAT, vehicle_model_id: vmId })
    const ev = await restAll('outbound_events', `select=event_type&group_code=eq.${GC6}&event_type=eq.PLAN_VEHICLE_MODEL_CHANGED`)
    check('6g. PUT chọn lại → 200 + sổ sự kiện PLAN_VEHICLE_MODEL_CHANGED ghi 2 lượt (bỏ · chọn lại)', re.s === 200 && ev.length === 2, `http=${re.s} events=${ev.length}`)

    // Tính lại theo khoảng ngày (bảng cước nạp sau kế hoạch) — đúng quyền freight.manage
    const rc = await api('/tms/freight/recompute', 'POST', { warehouse_id: WH, date_from: today, date_to: today })
    const gdo6c = (await restAll('GroupDeliveryOrder', `select=freight_estimated,freight_detail&group_code=eq.${GC6}`))[0]
    check('6h. POST /tms/freight/recompute → 200, đếm ≥1 chuyến, chuyến QA60 có lại cước đúng oracle', rc.s === 200 && Number(rc.j?.data?.gdos) >= 1 && Number(gdo6c?.freight_estimated) === expectFreight,
      `http=${rc.s} gdos=${rc.j?.data?.gdos} priced=${rc.j?.data?.priced} freight=${gdo6c?.freight_estimated}`)
    const rcBad = await api('/tms/freight/recompute', 'POST', { warehouse_id: WH, date_from: '2026-01-01', date_to: '2026-06-30' })
    check('6h2. recompute khoảng > 62 ngày → 400', rcBad.s === 400, `http=${rcBad.s}`)
    await cleanupPlan()
  }

  // ── [5] Xoá có gác ──
  const dm = await api(`/tms/vehicle-models/${vmId}`, 'DELETE')
  check('5a. DELETE dòng xe đang có cước + phụ phí → 409 nêu số dòng', dm.s === 409 && /dòng cước/.test(dm.j?.error?.message ?? ''), `http=${dm.s} msg=${dm.j?.error?.message?.slice(0, 80)}`)
  const dt = await api(`/tms/freight/tariffs/${tId}`, 'DELETE')
  check('5b. DELETE dòng cước chưa dùng cho chuyến → 200', dt.s === 200, `http=${dt.s}`)
  const dt2 = await api(`/tms/freight/tariffs/${tId}`, 'DELETE')
  check('5b2. DELETE lần hai → 404 (không "đã xoá" giả)', dt2.s === 404, `http=${dt2.s}`)
  for (const r of await restAll('freight_tariff', `select=id&ward_code=like.QA60*`)) await api(`/tms/freight/tariffs/${r.id}`, 'DELETE')
  const ds = await api(`/tms/freight/surcharges/${sId}`, 'DELETE'); await api(`/tms/freight/surcharges/${s2.j?.data?.id}`, 'DELETE')
  const da = await api(`/tms/freight/allocations/${aId}`, 'DELETE')
  // shId null = đã bỏ qua fixture tỷ trọng ở [4c] vì kho khai kín 100 % — không kết luận về DELETE tỷ trọng
  const dsh = shId ? await api(`/tms/freight/shares/${shId}`, 'DELETE') : { s: null }
  if (sh2.j?.data?.id) await api(`/tms/freight/shares/${sh2.j.data.id}`, 'DELETE')
  check('5c. DELETE phụ phí / ưu tiên / tỷ trọng → 200', ds.s === 200 && da.s === 200 && (shId ? dsh.s === 200 : true), `s=${ds.s} a=${da.s} sh=${dsh.s ?? '(bỏ qua)'}`)
  const dm2 = await api(`/tms/vehicle-models/${vmId}`, 'DELETE')
  check('5d. DELETE dòng xe sau khi gỡ hết tham chiếu → 200', dm2.s === 200, `http=${dm2.s} ${dm2.j?.error?.message ?? ''}`)
} finally {
  await cleanup()
  const left = (await restAll('vehicle_model', `select=id&sap_code=like.QA60*`)).length + (await restAll('freight_tariff', `select=id&ward_code=like.QA60*`)).length
  check('9. Dọn sạch fixture QA60', left === 0, `còn ${left}`)
}
finish(PACK)
