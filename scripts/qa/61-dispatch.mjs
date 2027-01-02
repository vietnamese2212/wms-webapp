// GÓI 61 — ĐIỀU VẬN: kế hoạch ghép chuyến nháp + vòng đời xe chờ ĐVVT (đợt 2 TMS điều vận, 24/09;
// plan docs/plans/TMS_DISPATCH_PLAN.md mục 7 · đề xuất benchmark A3). Điều user chốt 24/09 mà gói này khoá lại:
//   [1] Máy ĐỀ XUẤT: pool = OD ZSD02 của kho × ngày giao chưa vào Kế hoạch xuất → chuyến nháp; OD cùng phường ghép một xe,
//       dòng xe rẻ nhất còn vừa, ĐVVT theo bảng cước; oracle độc lập = giá bảng cước × ceil(pallet từ master).
//   [2] Người SỬA nháp: đổi ĐVVT (cước tính lại, thiếu cước nói lý do), chuyển OD sang xe mới / xe khác, nháp cũ bị thay.
//   [3] Config "ĐVVT cần phản hồi" (TransportCompany.tender_required): Xác nhận ⇒ xe của ĐVVT KHÔNG cần phản hồi vào
//       Kế hoạch xuất ngay (khvc_lines + chuyến sinh), xe của ĐVVT CẦN phản hồi đứng CHỜ; xe chờ/đã chốt không sửa được;
//       từ chối ⇒ đổi ĐVVT ⇒ chốt lẻ xe ⇒ kế hoạch CONFIRMED. Kế hoạch đang chờ không cho lập lại.
// Fixture QA61_*: dựng qua API thật + PostgREST, ngày giao 2027-03-16 (xa để không đụng OD thật), dọn hết ở finally.
import { farDay, login, api, restAll, restWrite, resolveFixtures, FIX, check, finish, BASE, authToken, ENV } from './lib.mjs'

const PACK = '61-dispatch'
const DAY = farDay('2027-03-16')
const SAP = 'QA61X09', W1 = 'QA61-W1', W2 = 'QA61-W2', REGION = 'QA61R'
const OD = ['QA61OD1', 'QA61OD2', 'QA61OD3'], SHIP = ['QA61SHIP1', 'QA61SHIP2', 'QA61SHIP3']
const nowIso = () => new Date().toISOString()
// 29/09 (user: "bỏ loại xe, chọn dòng xe luôn"): KHÔNG còn kiểu đi Pallet / Xá của khách hay của xe. Dòng xe QA không khai
// `max_drops` ⇒ OD1+OD2 cùng xe như các kịch bản cũ; "xe pallet chỉ một khách" = `max_drops = 1` trên dòng xe, kiểm ở [11].

await login(); await resolveFixtures()
// KHO RIÊNG CỦA GÓI (05/10). Bàn điều vận bỏ cửa sổ 14 ngày (user chốt: đơn chưa đi ở MỌI ngày giao là việc của bàn) ⇒ kế hoạch ngày
// 16/03/2027 của một kho THẬT thấy mọi đơn chưa đi của plant (Ba Vì ~3.500): gói chạy trên Ba Vì sẽ ghép đơn thật lên xe QA và trigger
// "lên xe ở đâu thì rời khung chờ nơi khác" rút chúng khỏi nháp của người dùng; ngược lại ngày giả lùi về quá khứ thì nháp thật thấy đơn
// QA. Kho QA61 mang plant SAP RIÊNG ⇒ hai bên không thấy nhau. Kho + 2 ô + 2 pallet QA tạo một lần (mã `QA*`: bất biến 00 [11b] bỏ qua),
// giữ lại giữa các lượt; dữ liệu điều vận của gói vẫn dọn ở cleanup.
const QAWH = { id: '6a610000-0000-4000-8000-000000000061', code: 'QA61WH', name: 'QA61 — kho kiểm thử điều vận (bộ kiểm tự dùng)', plant: 'QA61P' }
{
  const nowI = new Date().toISOString()
  if (!(await restAll('Warehouse', `select=id&id=eq.${QAWH.id}`)).length) await restWrite('Warehouse', 'POST', null, {
    id: QAWH.id, code: QAWH.code, name: QAWH.name, warehouse_type: 'CENTRAL', inventory_mode: 'QR', sap_plant: QAWH.plant, is_active: true, updated_at: nowI })
  const locs = [{ code: 'QA61WH-L1', cats: [] }, { code: 'QA61WH-L2', cats: ['PM01'] }]   // L2 thuộc Loại kho KHÁC mã pallet (FG02) — "để nhờ" ([12j2])
  const matId = (await restAll('Material', `select=id&material_code=eq.${FIX.MAT_POOL}`))[0]?.id
  const m0 = (await restAll('Material', `select=units_per_carton,cartons_per_pallet&material_code=eq.${FIX.MAT_POOL}`))[0]
  const base = Number(m0?.units_per_carton) * Number(m0?.cartons_per_pallet) || 1
  for (const [i, l] of locs.entries()) {
    let loc = (await restAll('Location', `select=id&warehouse_id=eq.${QAWH.id}&location_code=eq.${l.code}`))[0]
    if (!loc) loc = (await restWrite('Location', 'POST', null, { id: crypto.randomUUID(), location_code: l.code, row: 'QA61', shelf: String(i + 1), sub_code: '1', warehouse_id: QAWH.id, kind: 'STORAGE', is_active: true, categories: l.cats, updated_at: nowI }))[0]
    const pc = `QA61WH-P${i + 1}`
    if (matId && !(await restAll('InventoryEntry', `select=id&pallet_code=eq.${pc}`)).length) await restWrite('InventoryEntry', 'POST', null, {
      id: crypto.randomUUID(), pallet_code: pc, material_id: matId, warehouse_id: QAWH.id, location_id: loc.id, cartons_imported: base, cartons_remaining: base,
      status: 'IN_STOCK', import_date: '2026-01-01', updated_at: nowI })
  }
}
const WH = QAWH.id
const PREFIX = `${QAWH.code}_X_160327_`
const PLAN_BODY = { warehouse_id: WH, plan_date: DAY }
const DAY2 = farDay('2027-03-17')   // [17] (03/10 tối) kế hoạch ngày THỨ HAI cùng kho — rào "một đơn một ngày", khung chờ tự do, Kéo về đây
const DAY3 = farDay('2027-03-18')   // [11j] (19/10) đổi ngày CẢ XE trên bàn — kế hoạch đích tự lập ở ngày này rồi dời về
// ĐVVT RIÊNG CỦA GÓI (08/10, C49 lặp). Bản cũ dùng Đông Á / Hải An THẬT và bật/tắt "cần phản hồi" của Hải An 5 lần mỗi lượt: lượt bị
// ngắt giữa chừng là Hải An kẹt "cần phản hồi" ⇒ mọi xe Hải An của người dùng đứng Chờ ĐVVT. Hai ĐVVT QA tạo qua cửa app trong
// fixture (sau bước dọn đầu gói), xoá ở cleanup. `DA` = ĐVVT không cần phản hồi, `HA` = ĐVVT bật/tắt cờ.
const QA_CARRIERS = { DA: 'QA61DA', HA: 'QA61HA' }
let DA = null, HA = null
// [7] (08/10, C49 lặp) Loại kho + mã RIÊNG cho phép kiểm điều kiện bảo quản — bản cũ ghi đè `storage_condition` của Loại kho THẬT
// của mã fixture (FG02) rồi trả lại ở bước dọn; lượt bị ngắt thì lượt sau chụp "trống" làm giá trị gốc ⇒ FG02 mất mức 2–8 °C.
const CAT7 = 'QA61K7', MAT7 = 'QA61MAT7'
// [13e] kênh RIÊNG để đo cửa ghi dòng xe của kênh (bản cũ ghi vào kênh ĐẦU danh sách = GT thật)
const CH13 = 'QA61CH13'
const XEPALLET = ((await api('/tms/vehicle-types')).j?.data ?? []).find(p => p.code === 'XEPALLET')
const wh = (await restAll('Warehouse', `select=sap_plant&id=eq.${WH}`))[0]
const mat = (await restAll('Material', `select=units_per_carton,cartons_per_pallet,base_unit,entry_unit&material_code=eq.${FIX.MAT_POOL}`))[0]
const perPallet = Number(mat.units_per_carton) * Number(mat.cartons_per_pallet)
const PAL = [4, 3, 3]           // OD1 4 pallet W1 · OD2 3 pallet W1 · OD3 3 pallet W2 ⇒ xe 1 = OD1+OD2 (7/9) · xe 2 = OD3 (3/9 Non tải, gộp vào xe 1 thì 10 > 9)
const PRICE_DA = 200_000, PRICE_HA = 250_000
// [7] Điều kiện bảo quản (24/09): mã QA riêng nên KHÔNG dòng xe thật nào phục vụ ⇒ đo được cả hai chiều
// (khai cho xe QA ⇒ chọn được; gỡ ⇒ không xe nào phục vụ). Loại kho đo trên là `CAT7` của riêng gói (xem trên).
const COND = 'QA61C'
const MAT_CAT = FIX.MAT_POOL_CAT

// [12] (26/09) Luật 9 + kiểu đi theo Loại kho + ĐK theo vị trí: cần một mã hàng thứ HAI thuộc Loại kho KHÁC (có quy cách
// pallet), một pallet tồn thật ở kho fixture (ô sẽ khai ĐK riêng) — meta Loại kho 2, cờ kho và ĐK của ô đều là dữ liệu dùng
// chung nên ghi nhớ gốc và trả lại trong cleanup (chạy cả ở ĐẦU gói).
const COND_LOC = 'QA61L'
// Loại kho THỨ HAI là của RIÊNG gói (01/10). Bản cũ lấy Loại kho THẬT khác MAT_CAT (= FG01, loại của 346 mã bán) rồi bật/tắt cờ
// "Đi kèm đơn" của nó ~35 s mỗi lượt CI: lượt Tối ưu lại của người dùng trên bàn Ba Vì 29/09 rơi đúng cửa sổ đó (07:37:03, cờ trả
// lại 07:37:05) ⇒ mọi OD FG01 chụp danh sách dòng xe của KÊNH, Blue Star mất Xe 4/6 pallet đã khai riêng. Dữ liệu dùng chung không
// được là fixture — mã + Loại kho QA tạo ở đầu [12], xoá trong cleanup (chạy cả ở ĐẦU gói).
const CAT2 = 'QA61F'
const MAT2 = 'QA61MAT2'
const CAT2_META0 = { label: 'QA61 Loại kho 2', badge_color: 'blue', storage_condition: 'AMBIENT' }
let cat2Row = null, mat2 = null
const WH_MIX0 = (await restAll('Warehouse', `select=dispatch_allow_mix_categories&id=eq.${WH}`))[0]?.dispatch_allow_mix_categories === true
// [16] (01/10) dải tải theo dòng xe cha: lượt ghép có gửi dải thì kho NHỚ (Warehouse.dispatch_load_bands) — trả lại gốc (05/10 kho QA61 riêng, trước đó là Ba Vì thật)
const WH_BANDS0 = (await restAll('Warehouse', `select=dispatch_load_bands&id=eq.${WH}`))[0]?.dispatch_load_bands ?? null
// Chỉ pallet mồi CỦA GÓI (QA61WH-P*): DB tại máy rải pallet giả lập (seed-big) vào cả ô mồi ⇒ ieLoc chọn nhầm ô L2 rồi ieStray
// loại đúng ô đó ⇒ [12j2] "thiếu fixture" (14/12). Gói không được phụ thuộc hàng khác nằm trong kho của nó.
const ieLoc = (await restAll('InventoryEntry', `select=location_id,material_id,material:Material(category),loc:Location(categories)&warehouse_id=eq.${WH}&pallet_code=like.QA61WH-P*&cartons_remaining=gt.0&location_id=not.is.null&status=in.(IN_STOCK,PARTIAL)&limit=200`))
  .find(x => !(x.loc?.categories ?? []).length || (x.loc.categories).includes(x.material?.category)) ?? null   // ô lạnh chỉ áp cho hàng THUỘC Loại kho của ô (20260926c)
const locRow = ieLoc ? (await restAll('Location', `select=id,storage_condition&id=eq.${ieLoc.location_id}`))[0] ?? null : null
const LOC_COND0 = locRow?.storage_condition ?? null
const ieStray = (await restAll('InventoryEntry', `select=location_id,material_id,material:Material(material_code,category,units_per_carton),loc:Location(categories)&warehouse_id=eq.${WH}&pallet_code=like.QA61WH-P*&cartons_remaining=gt.0&location_id=not.is.null&status=in.(IN_STOCK,PARTIAL)&limit=500`))
  .find(x => (x.loc?.categories ?? []).length && x.material?.category && !x.loc.categories.includes(x.material.category) && x.location_id !== ieLoc?.location_id) ?? null
const STRAY_COND0 = ieStray ? ((await restAll('Location', `select=storage_condition&id=eq.${ieStray.location_id}`))[0]?.storage_condition ?? null) : null

async function cleanupTrips() {
  const gdos = await restAll('GroupDeliveryOrder', `select=id&group_code=like.${PREFIX}*`)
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
  await restWrite('reconcile_tasks', 'DELETE', `group_code=like.${PREFIX}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=like.${QAWH.code}_X_${DAY2.slice(8)}${DAY2.slice(5, 7)}${DAY2.slice(2, 4)}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=like.${PREFIX.replace(/_$/, '')}*`).catch(() => {})   // cả vết mức kế hoạch (tiền tố KHÔNG có `_` cuối — 19/10)
  for (const o of await restAll('TmsOrder', `select=id&order_code=like.${PREFIX}*`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${PREFIX}*`).catch(() => {})
  await restWrite('dispatch_plan', 'DELETE', `warehouse_id=eq.${WH}&plan_date=eq.${DAY}`).catch(() => {})   // cascade trip + trip_od
  await restWrite('dispatch_plan', 'DELETE', `warehouse_id=eq.${WH}&plan_date=eq.${DAY2}`).catch(() => {})  // [17] nháp ngày thứ hai
  await restWrite('dispatch_plan', 'DELETE', `warehouse_id=eq.${WH}&plan_date=eq.${DAY3}`).catch(() => {})  // [11j] kế hoạch đích đổi ngày (rỗng sau khi dời về)
  await restWrite('dispatch_od_hold', 'DELETE', `warehouse_id=eq.${WH}&od_number=like.QA61*`).catch(() => {})
  await restWrite('dispatch_od_outside', 'DELETE', `warehouse_id=eq.${WH}&od_number=like.QA61*`).catch(() => {})
  await restWrite('od_lineage', 'DELETE', `old_od=like.QA61*`).catch(() => {})
  await restWrite('khvc_lines', 'DELETE', `group_code=like.QA61RAIL*`).catch(() => {})
  await restWrite('dispatch_od_segment', 'DELETE', `warehouse_id=eq.${WH}&od_number=like.QA61*`).catch(() => {})   // [19] dấu lấy sang mảng
  await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.QA61CH`).catch(() => {})            // [19] kênh trung chuyển QA
}
async function cleanup() {
  await cleanupTrips()
  // Loại kho + mã hàng RIÊNG của gói ([7], [12]): mã trước, loại sau (cửa xoá Loại kho đếm mã hàng đang dùng; qua cửa app để dọn cả dòng gán kho)
  for (const [cat, code] of [[CAT2, MAT2], [CAT7, MAT7]]) {
    await restWrite('erp_outbound_orders', 'DELETE', `material_code=eq.${code}`).catch(() => {})
    await restWrite('Material', 'DELETE', `material_code=eq.${code}`).catch(() => {})
    for (const lk of await restAll('LookupValue', `select=id&type=eq.warehouse_type&value=eq.${cat}`)) {
      const d = await api(`/wms/lookup/${lk.id}`, 'DELETE').catch(() => ({ s: 0 }))
      if (d.s !== 200) { await restWrite('warehouse_type_configs', 'DELETE', `type_code=eq.${cat}`).catch(() => {}); await restWrite('LookupValue', 'DELETE', `id=eq.${lk.id}`).catch(() => {}) }
    }
  }
  await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH13}`).catch(() => {})
  await restWrite('Warehouse', 'PATCH', `id=eq.${WH}`, { dispatch_allow_mix_categories: WH_MIX0, dispatch_load_bands: WH_BANDS0 }).catch(() => {})
  if (locRow) await restWrite('Location', 'PATCH', `id=eq.${locRow.id}`, { storage_condition: LOC_COND0 }).catch(() => {})
  if (ieStray) await restWrite('Location', 'PATCH', `id=eq.${ieStray.location_id}`, { storage_condition: STRAY_COND0 }).catch(() => {})
  await restWrite('LookupValue', 'DELETE', `type=eq.storage_condition&value=eq.${COND}`).catch(() => {})
  await restWrite('LookupValue', 'DELETE', `type=eq.storage_condition&value=eq.${COND_LOC}`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.QA61*`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=like.QA61*`).catch(() => {})
  await restWrite('freight_tariff', 'DELETE', `ward_code=like.QA61*`).catch(() => {})
  const vm = await restAll('vehicle_model', `select=id&sap_code=like.QA61*`)
  if (vm.length) {
    await restWrite('freight_tariff', 'DELETE', `vehicle_model_id=in.(${vm.map(v => v.id).join(',')})`).catch(() => {})
    await restWrite('vehicle_model', 'DELETE', `id=in.(${vm.map(v => v.id).join(',')})`).catch(() => {})
  }
  // ĐVVT của gói: phân tuyến kho QA (mọi dòng của kho QA là của gói — kể cả dòng trỏ Hải An THẬT của bản cũ) + cước còn sót rồi mới xoá ĐVVT
  await restWrite('carrier_allocation', 'DELETE', `from_warehouse_id=eq.${WH}`).catch(() => {})
  const qaCos = await restAll('TransportCompany', `select=id&code=in.(${Object.values(QA_CARRIERS).join(',')})`)
  if (qaCos.length) {
    const ids = qaCos.map(c => c.id).join(',')
    await restWrite('freight_tariff', 'DELETE', `transport_company_id=in.(${ids})`).catch(() => {})
    await restWrite('carrier_allocation', 'DELETE', `transport_company_id=in.(${ids})`).catch(() => {})
    await restWrite('TransportCompany', 'DELETE', `id=in.(${ids})`).catch(() => {})
  }
}
await cleanup()
// Kho fixture (tới 04/10 là Ba Vì THẬT): người dùng chọn dải trên bàn (vd XE PALLET 90–105) là mọi kịch bản cũ của gói đổi kết quả (7/9 thành
// Non tải, 14 pallet chia 9,45 + 4,55 — lượt 01/10). Gói chạy với kho KHÔNG có dải mặc định; cleanup trả lại WH_BANDS0.
await restWrite('Warehouse', 'PATCH', `id=eq.${WH}`, { dispatch_load_bands: null })

const planOf = async (id) => (await api(`/tms/dispatch/plans/${id}`)).j?.data
// XEM ĐƠN LÀ BƯỚC BẮT BUỘC (27/09 tối): lập = mọi OD vào khung chờ CHƯA XEM, 0 xe. Các kịch bản đo MÁY GHÉP ⇒ lập rồi
// "Xác nhận … đơn & ghép xe" (review_all). Giữ hình dạng { s, j } của lần lập (s = 201) nhưng data là kế hoạch SAU khi ghép.
// Khung chờ rỗng (mọi OD "không lên xe") ⇒ không có gì để ghép ⇒ trả nguyên kế hoạch vừa lập (0 xe) như máy cũ.
const mkPlan = async (body) => {
  const c = await api('/tms/dispatch/plan', 'POST', body)
  if (c.s !== 201) return c
  const r = await api(`/tms/dispatch/plans/${c.j.data.id}/reoptimize`, 'POST', { review_all: true })
  if (r.s === 422 && r.j?.error?.code === 'NOTHING_TO_OPTIMIZE') return c
  if (r.s !== 200) return { s: r.s, j: r.j }
  return { s: 201, j: { ...r.j, data: { ...r.j.data, in_plan: c.j.data.in_plan } } }
}
const tripOfOd = (plan, od) => plan?.trips?.find(t => t.ods.some(o => o.od_number === od))
const sur = (t) => (t?.detail?.freight?.surcharges ?? []).reduce((s, x) => s + Number(x.total ?? 0), 0)

try {
  // ── Fixture: dòng xe con 9 pallet (gán cha) · cước DA@W1 · cước HA@W2 · 3 OD ZSD02 + khách (phường/vùng) ──
  // 02/10: dòng xe / khách CHƯA KHAI số điểm giao = 1 ⇒ fixture khai 3 để các kịch bản ghép (OD1+OD2) vẫn đúng; ca "chưa khai" kiểm ở [11e]/[13i]
  // 02/10: tạo dòng con BẮT BUỘC cha + điều kiện bảo quản + sức chứa theo thước đo. Xe QA khai MỌI mức trong danh mục = đúng nghĩa
  // "chở được mọi điều kiện" của fixture cũ (khai rỗng) — mã fixture là hàng THẬT có tồn ở ô khai ĐK riêng của Ba Vì, khai một mức
  // thì [12c] đỏ oan (hàng đòi mức khác, OD CAT2 không ghép được vì không xe nào chở cả hai mức)
  const mkCo = await Promise.all(Object.entries(QA_CARRIERS).map(([k, code]) =>
    api('/tms/transport-companies', 'POST', { code, name: `QA61 ĐVVT ${k} (bộ kiểm tự dùng)`, type: 'ĐVVT' })))
  DA = mkCo[0].j?.data ?? null; HA = mkCo[1].j?.data ?? null
  if (!DA?.id || !HA?.id) throw new Error(`Fixture: không tạo được ĐVVT QA — ${mkCo.map(r => `${r.s} ${r.j?.error?.message ?? ''}`).join(' | ')}`)
  // [1r] danh sách ĐVVT của xe = ĐVVT có cước ở phường xe đi + ĐVVT phân tuyến / tỷ trọng của KHO: phân tuyến HA tới một phường KHÔNG
  // có đơn nào ⇒ HA vào danh sách (không cước W1, có lý do) mà máy ghép không đổi lựa chọn
  await restWrite('carrier_allocation', 'POST', null, { id: crypto.randomUUID(), from_warehouse_id: WH, area_kind: 'WARD', area_code: 'QA61-W9', transport_company_id: HA.id, priority: 9, effective_from: '2026-01-01', note: 'QA61 — đưa HA vào danh sách ĐVVT của kho QA' })
  const ALL_CONDS = (await restAll('LookupValue', 'select=value&type=eq.storage_condition')).map(r => r.value)
  // allow_multi_vehicle khai RIÊNG ở dòng xe QA (07/10): cha XEPALLET là danh mục thật, user tắt "ghép nhiều xe" cho xe pallet ⇒ không
  // khai riêng thì [15g] (thẻ 2 xe) đỏ theo cấu hình thật của người dùng
  const cr = await api('/tms/vehicle-models', 'POST', { sap_code: SAP, name: 'QA61 Xe 9 Pallet', parent_type_id: XEPALLET?.id, storage_conditions: ALL_CONDS, capacity_mode: 'PALLET', max_pallets: 9, tariff_unit: 'PER_PALLET', max_drops: 3, allow_multi_vehicle: true })
  const vmId = cr.j?.data?.id
  const t1 = await api('/tms/freight/tariffs', 'POST', { from_warehouse_id: WH, transport_company_id: DA.id, vehicle_model_id: vmId, ward_code: W1, price: PRICE_DA, distance_km: 15 })
  const t2 = await api('/tms/freight/tariffs', 'POST', { from_warehouse_id: WH, transport_company_id: HA.id, vehicle_model_id: vmId, ward_code: W2, price: PRICE_HA, distance_km: 30 })
  check('0. Fixture: dòng xe con QA61 + cước DA@W1 + HA@W2 → 201', cr.s === 201 && !!vmId && t1.s === 201 && t2.s === 201, `vm=${cr.s} t1=${t1.s} t2=${t2.s} ${t1.j?.error?.message ?? ''}`)
  // 28/09 (user: "dòng xe chọn theo khai báo của khách, không khai thì không chọn") — khách fixture khai MỌI dòng xe đang hoạt
  // động để các kịch bản cũ (viết khi "không khai = mọi xe") giữ nguyên ý; luật "không khai ⇒ không chọn" kiểm riêng ở [13f]
  const ALLV = { '*': (await restAll('vehicle_model', 'select=id&is_active=eq.true')).map(v => v.id) }
  // 08/10 — THỨ TỰ GIAO cần ghim kho + khách: kho QA ghim cạnh Ba Vì; NPP 1 gần hơn NPP 2 (cùng hướng) ⇒ xe 1 giao NPP 1 rồi NPP 2 ([3e])
  await restWrite('Warehouse', 'PATCH', `id=eq.${WH}`, { geo_lat: 21.1958, geo_lng: 105.3936, geo_source: 'MANUAL' })
  const PIN = [{ lat: 21.05, lng: 105.75 }, { lat: 20.95, lng: 106.05 }, { lat: 20.85, lng: 106.69 }]
  for (let i = 0; i < 3; i++) {
    const ward = i < 2 ? W1 : W2
    await restWrite('Customer', 'POST', null, { id: crypto.randomUUID(), ship_to_code: SHIP[i], name: `QA61 NPP ${i + 1}`, ward_code: ward, region_code: REGION, is_active: true, auto_created: true, dispatch_vehicles: ALLV, max_customers_per_trip: 3, geo_lat: PIN[i].lat, geo_lng: PIN[i].lng, geo_source: 'MANUAL', updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: OD[i], od_item: '10', material_code: FIX.MAT_POOL, qty_base: PAL[i] * perPallet,
      ship_to_code: SHIP[i], ship_to_name: `QA61 NPP ${i + 1}`, ward_code: ward, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
  }
  const hf = await api(`/tms/transport-companies/${HA.id}`, 'PUT', { tender_required: true })
  check('0b. PUT ĐVVT HA tender_required=true → 200 và cột đổi; DA giữ false', hf.s === 200 && hf.j?.data?.tender_required === true, `http=${hf.s} ${hf.j?.error?.message ?? ''}`)
  const hfBad = await api(`/tms/transport-companies/${HA.id}`, 'PUT', { tender_required: 'yes' })
  check('0c. tender_required không phải boolean → 400', hfBad.s === 400, `http=${hfBad.s}`)

  // ── [1] Lập kế hoạch ──
  const bad = await api('/tms/dispatch/plan', 'POST', { warehouse_id: WH, plan_date: '2027-13-40' })
  check('1a. plan_date không có thật → 400 (zod tại biên)', bad.s === 400, `http=${bad.s}`)
  // id rác trên :id (FE ghép /${id} khi state chưa có) → 400, KHÔNG 500: bậc fast 24/09 bắt GET plans/undefined + PATCH trips/undefined ra 500 vì controller ném new Error(message) làm mất mã 22P02
  const g0 = await api('/tms/dispatch/plans/undefined'), p0 = await api('/tms/dispatch/trips/undefined', 'PATCH', { transport_company_id: null }), s0 = await api('/tms/dispatch/trips/undefined/settle', 'POST', {}), r0x = await api('/tms/dispatch/trips/undefined/respond', 'POST', { accept: true }), d0 = await api('/tms/dispatch/plans/undefined', 'DELETE')
  check('1a2. id rác "undefined" trên 5 route :id → 400 (lỗi Postgres = lỗi đầu vào), không 5xx', [g0, p0, s0, r0x, d0].every(r => r.s === 400), `get=${g0.s} patch=${p0.s} settle=${s0.s} respond=${r0x.s} del=${d0.s}`)
  const p1 = await mkPlan(PLAN_BODY)
  const plan = p1.j?.data
  const trips = plan?.trips ?? []
  const x1 = tripOfOd(plan, OD[0]), x2 = tripOfOd(plan, OD[2])
  check('1b. POST /dispatch/plan → 201, DRAFT, 2 xe: OD1+OD2 (cùng phường W1) một xe · OD3 (W2) xe khác — gộp vào xe 1 thì 10 > 9 pallet',
    p1.s === 201 && plan?.status === 'DRAFT' && trips.length === 2 && !!x1 && x1 === tripOfOd(plan, OD[1]) && !!x2 && x2 !== x1,
    `http=${p1.s} trips=${trips.length} ${p1.j?.error?.message ?? ''} unplanned=${JSON.stringify(plan?.unplanned ?? [])}`)
  check('1c. Xe 1: dòng xe QA61 · ĐVVT DA (chỉ DA có cước W1) · 7 pallet · 2 điểm giao · tải 77,8 % không Non tải',
    x1?.detail?.vehicle_model?.sap_code === SAP && x1?.detail?.carrier?.code === DA.code && Number(x1?.pallets) === 7 && x1?.stops === 2 && Number(x1?.load_pct) === 77.8 && x1?.underload === false,
    `vm=${x1?.detail?.vehicle_model?.sap_code} co=${x1?.detail?.carrier?.code} pal=${x1?.pallets} stops=${x1?.stops} load=${x1?.load_pct}`)
  check(`1d. Oracle cước xe 1 = ${PRICE_DA.toLocaleString('vi-VN')} × ceil(7) + phụ phí đang có của DA (nếu có)`,
    Number(x1?.detail?.freight?.base) === PRICE_DA * 7 && Number(x1?.freight_estimated) === PRICE_DA * 7 + sur(x1) && x1?.detail?.freight?.ward === W1,
    `base=${x1?.detail?.freight?.base} total=${x1?.freight_estimated} sur=${sur(x1)} ward=${x1?.detail?.freight?.ward}`)
  check('1e. Xe 2: ĐVVT HA · 3 pallet · Non tải 33,3 % · merge_hint nói máy không gộp được; cước HA = 250.000 × 3',
    x2?.detail?.carrier?.code === HA.code && Number(x2?.pallets) === 3 && x2?.underload === true && /Non tải/.test(x2?.detail?.merge_hint ?? '') && Number(x2?.detail?.freight?.base) === PRICE_HA * 3,
    `co=${x2?.detail?.carrier?.code} pal=${x2?.pallets} under=${x2?.underload} hint=${x2?.detail?.merge_hint?.slice(0, 60)} base=${x2?.detail?.freight?.base}`)
  check(`1f. Số xe theo quy ước ${PREFIX}<stt>, hai xe STT liền nhau, mọi xe status DRAFT`,
    trips.every(t => t.group_code.startsWith(PREFIX) && t.status === 'DRAFT') && Math.abs(Number(trips[0].group_code.slice(PREFIX.length)) - Number(trips[1].group_code.slice(PREFIX.length))) === 1,
    trips.map(t => `${t.group_code}:${t.status}`).join(' '))
  check('1g. summary: 2 chuyến · 3 OD · 10 pallet · Σ cước = cước xe 1 + xe 2 · shares có DA và HA mỗi bên 1 chuyến',
    plan?.summary?.trips === 2 && plan?.summary?.ods === 3 && Number(plan?.summary?.pallets) === 10 && Number(plan?.summary?.freight_total) === Number(x1?.freight_estimated) + Number(x2?.freight_estimated)
    && (plan?.summary?.shares ?? []).filter(s => [DA.code, HA.code].includes(s.code) && s.trips >= 1).length === 2,
    `sum=${JSON.stringify({ t: plan?.summary?.trips, o: plan?.summary?.ods, p: plan?.summary?.pallets, f: plan?.summary?.freight_total })}`)
  const lst = await api(`/tms/dispatch/plans?warehouse_id=${WH}&date_from=${DAY}&date_to=${DAY}`)
  check('1h. GET /dispatch/plans lọc kho + ngày: đúng 1 kế hoạch DRAFT kèm tên kho', lst.s === 200 && (lst.j?.data?.items ?? []).filter(p => p.status === 'DRAFT').length === 1 && !!lst.j?.data?.items?.[0]?.warehouse?.name, `http=${lst.s} n=${lst.j?.data?.items?.length}`)
  // 12/10 tab "Nháp": status=OPEN = DRAFT + TENDERED của kho, mọi ngày (thay băng "nháp quá ngày")
  const lstO = await api(`/tms/dispatch/plans?warehouse_id=${WH}&status=OPEN`)
  check('1h2. GET /dispatch/plans?status=OPEN: chỉ DRAFT / TENDERED, có nháp vừa lập', lstO.s === 200 && (lstO.j?.data?.items ?? []).every(p => p.status === 'DRAFT' || p.status === 'TENDERED') && (lstO.j?.data?.items ?? []).some(p => p.id === plan?.id),
    `http=${lstO.s} n=${lstO.j?.data?.items?.length} st=${[...new Set((lstO.j?.data?.items ?? []).map(p => p.status))].join(',')}`)
  const p1b = await mkPlan(PLAN_BODY)
  const lst2 = await api(`/tms/dispatch/plans?warehouse_id=${WH}&date_from=${DAY}&date_to=${DAY}&status=DRAFT`)
  check('1i. Lập lại → nháp cũ bị THAY (vẫn đúng 1 DRAFT, id mới)', p1b.s === 201 && p1b.j?.data?.id !== plan?.id && (lst2.j?.data?.items ?? []).length === 1 && lst2.j?.data?.items?.[0]?.id === p1b.j?.data?.id, `http=${p1b.s} n=${lst2.j?.data?.items?.length}`)
  let P = p1b.j?.data
  let T1 = tripOfOd(P, OD[0]), T2 = tripOfOd(P, OD[2])

  // [1r] Đổi ĐVVT ngay trên thẻ xe (user 25/09 "có tiền trong đó, xếp theo rank"): số tiền trong danh sách = số xe nhận.
  // ⚠ Hỏi xe của nháp HIỆN HÀNH (T1) — nháp của `x1` đã bị "Lập lại" ở 1i thay mất (lượt đầu viết nhầm x1 ⇒ 404 đúng luật)
  const rk = await api(`/tms/dispatch/trips/${T1?.id}/carriers`)
  const its = rk.j?.data?.items ?? []
  const rk0 = await api('/tms/dispatch/trips/undefined/carriers')
  check('1r. GET trips/:id/carriers → DA đứng ĐẦU (có cước W1), cước = đúng cước xe đang mang, cờ current; HA không có cước W1 xếp sau có lý do; id rác → 400',
    rk.s === 200 && its[0]?.code === DA.code && its[0]?.current === true && Number(its[0]?.freight) === Number(T1?.freight_estimated)
    && its.some(i => i.code === HA.code && i.freight == null && !!i.reason) && its.findIndex(i => i.code === HA.code) > 0 && rk0.s === 400,
    `http=${rk.s} ${rk.j?.error?.message ?? ''} items=${its.map(i => `${i.code}:${i.freight ?? '∅'}${i.current ? '*' : ''}`).join(' ')} xe=${T1?.freight_estimated} rác=${rk0.s}`)

  // ── [2] Người sửa nháp ──
  const sw = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { transport_company_id: HA.id })
  check('2a. PATCH xe 1 sang HA (không có cước W1) → 200, cước NULL kèm lý do "Chưa có bảng cước", manual_edited', sw.s === 200 && sw.j?.data?.freight_estimated === null && /Chưa có bảng cước/.test(sw.j?.data?.detail?.freight?.reason ?? '') && sw.j?.data?.manual_edited === true,
    `http=${sw.s} f=${sw.j?.data?.freight_estimated} reason=${sw.j?.data?.detail?.freight?.reason?.slice(0, 50)}`)
  const sw2 = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { transport_company_id: DA.id })
  check('2b. PATCH về DA → cước quay lại đúng oracle', sw2.s === 200 && Number(sw2.j?.data?.detail?.freight?.base) === PRICE_DA * 7, `http=${sw2.s} base=${sw2.j?.data?.detail?.freight?.base}`)
  const swBad = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { vehicle_model_id: 'khong-co-that' })
  check('2c. PATCH dòng xe rác → 400 VEHICLE_MODEL_INVALID', swBad.s === 400 && swBad.j?.error?.code === 'VEHICLE_MODEL_INVALID', `http=${swBad.s} code=${swBad.j?.error?.code}`)
  const mv = await api(`/tms/dispatch/trips/${T1.id}/move-od`, 'POST', { od_number: OD[1] })
  P = mv.j?.data
  const T1b = tripOfOd(P, OD[0]), Tnew = tripOfOd(P, OD[1])
  check('2d. Tách OD2 ra xe MỚI → 3 xe; xe 1 còn 4 pallet cước 200.000 × 4; xe mới kế thừa DA, 3 pallet, STT kế tiếp',
    mv.s === 200 && (P?.trips ?? []).length === 3 && Number(T1b?.pallets) === 4 && Number(T1b?.detail?.freight?.base) === PRICE_DA * 4 && Tnew && Tnew.id !== T1b.id && Tnew.detail?.carrier?.code === DA.code && Number(Tnew.pallets) === 3 && Tnew.status === 'DRAFT',
    `http=${mv.s} trips=${P?.trips?.length} x1=${T1b?.pallets}/${T1b?.detail?.freight?.base} new=${Tnew?.pallets}/${Tnew?.detail?.carrier?.code}`)
  const mvBack = await api(`/tms/dispatch/trips/${Tnew.id}/move-od`, 'POST', { od_number: OD[1], to_trip_id: T1b.id })
  P = mvBack.j?.data
  check('2e. Chuyển OD2 về xe 1 → xe mới (hết OD) tự xoá, còn 2 xe, xe 1 lại 7 pallet', mvBack.s === 200 && (P?.trips ?? []).length === 2 && Number(tripOfOd(P, OD[0])?.pallets) === 7, `http=${mvBack.s} trips=${P?.trips?.length}`)
  const mv404 = await api(`/tms/dispatch/trips/${T1b.id}/move-od`, 'POST', { od_number: 'KHONGCO' })
  check('2f. move-od OD không nằm trong xe → 404', mv404.s === 404, `http=${mv404.s}`)
  T1 = tripOfOd(P, OD[0]); T2 = tripOfOd(P, OD[2])

  // ── [3] Xác nhận: DA không cần phản hồi ⇒ vào Kế hoạch xuất ngay · HA cần ⇒ CHỜ ──
  // 13/10 (user: "trả về luôn chứ"): đơn còn ở KHUNG CHỜ có mốc "trong kế hoạch" lúc Xác nhận phải VỀ CHỜ ĐIỀU (bỏ mốc) — dựng một dòng
  // khung chờ có mốc từ bản chụp của OD1 (số OD giả, không trùng OD thật của kho QA)
  const seedRow = (await restAll('dispatch_trip_od', `select=*&plan_id=eq.${P.id}&od_number=eq.${OD[0]}&limit=1`))[0]
  const waitId = crypto.randomUUID()
  if (seedRow) await restWrite('dispatch_trip_od', 'POST', null, { ...seedRow, id: waitId, trip_id: null, od_number: 'QA61WAIT1', reviewed_at: nowIso(), reviewed_by: 'QA61', created_at: nowIso(), updated_at: nowIso() }).catch(e => console.log('   [3] không dựng được dòng khung chờ có mốc:', String(e).slice(0, 120)))
  const cf = await api(`/tms/dispatch/plans/${P.id}/confirm`, 'POST', {})
  const waitAfter = (await restAll('dispatch_trip_od', `select=reviewed_at,trip_id&id=eq.${waitId}`))[0]
  check('3a0. Xác nhận ⇒ đơn còn ở khung chờ có mốc VỀ CHỜ ĐIỀU (reviewed_at null, vẫn ở khung chờ) · phản hồi returned_to_wait = 1',
    !!seedRow && !!waitAfter && waitAfter.reviewed_at === null && waitAfter.trip_id === null && cf.j?.data?.returned_to_wait === 1,
    `seed=${!!seedRow} sau=${JSON.stringify(waitAfter ?? null)} returned_to_wait=${cf.j?.data?.returned_to_wait}`)
  const kh1 = await restAll('khvc_lines', `select=do_no,dvvt,veh_type,vehicle_model_id,source,booking_category,stop_seq&group_code=eq.${T1.group_code}`)
  const kh2 = await restAll('khvc_lines', `select=do_no&group_code=eq.${T2.group_code}`)
  const gdo1 = (await restAll('GroupDeliveryOrder', `select=id,status,vehicle_model_id,dvvt,delivery_date&group_code=eq.${T1.group_code}`))[0]
  check('3a. Confirm → 200: 1 xe vào Kế hoạch xuất (DA) · 1 xe chờ (HA) · kế hoạch TENDERED · tendered_group_codes nêu Số xe HA',
    cf.s === 200 && cf.j?.data?.trips === 1 && cf.j?.data?.tendered === 1 && cf.j?.data?.status === 'TENDERED' && cf.j?.data?.tendered_group_codes?.[0] === T2.group_code,
    `http=${cf.s} ${JSON.stringify(cf.j?.data ?? cf.j?.error)}`)
  check('3b. khvc_lines xe 1: 2 dòng (OD1, OD2) · dvvt "Đông Á" · veh_type = tên cha · vehicle_model_id · source DISPATCH · booking_category; xe 2 KHÔNG có dòng nào',
    kh1.length === 2 && kh1.every(k => k.dvvt === DA.name && k.veh_type === XEPALLET?.name && k.vehicle_model_id === vmId && k.source === 'DISPATCH' && !!k.booking_category) && kh2.length === 0,
    `kh1=${kh1.length} kh2=${kh2.length} ${JSON.stringify(kh1[0] ?? null)}`)
  // 09/10 (20261009b): cờ in_khvc của dòng ZSD02 do trigger giữ — OD lên Kế hoạch xuất ⇒ true, OD còn chờ (xe HA) ⇒ false; pool đọc theo cờ
  const flag = await restAll('erp_outbound_orders', `select=od_number,in_khvc&od_number=in.(${OD[0]},${OD[1]},${OD[2]})`)
  const flagOf = (od) => [...new Set(flag.filter(r => r.od_number === od).map(r => r.in_khvc))]
  check('3b2. Cờ in_khvc (trigger): OD1/OD2 đã vào Kế hoạch xuất = true · OD3 (xe chờ HA) = false',
    JSON.stringify(flagOf(OD[0])) === '[true]' && JSON.stringify(flagOf(OD[1])) === '[true]' && JSON.stringify(flagOf(OD[2])) === '[false]',
    `OD1=${flagOf(OD[0])} OD2=${flagOf(OD[1])} OD3=${flagOf(OD[2])}`)
  check('3c. Chuyến bên Xuất kho sinh cho xe 1 (dội từ Kế hoạch xuất) mang vehicle_model_id + ĐVVT + ngày giao', !!gdo1 && gdo1.vehicle_model_id === vmId && gdo1.dvvt === DA.name && gdo1.delivery_date === DAY, `gdo=${JSON.stringify(gdo1 ?? null)} replan_err=${cf.j?.data?.replan_error ?? ''}`)
  // 08/10 — THỨ TỰ GIAO (user: "in thứ tự giao lên Kế hoạch xuất / chuyến xuất kho"): kho → NPP 1 (gần) → NPP 2; Kế hoạch xuất mang số
  // điểm của từng DO, chuyến Xuất kho mang số điểm của từng đơn (1 NPP) — dội qua đường Kế hoạch xuất → chuyến
  const seqOf = Object.fromEntries(kh1.map(k => [k.do_no, k.stop_seq]))
  const dels1 = gdo1 ? await restAll('OutboundDelivery', `select=distributor_name,stop_seq&gdo_id=eq.${gdo1.id}`) : []
  const delSeq = Object.fromEntries(dels1.map(d => [d.distributor_name, d.stop_seq]))
  check('3e. Thứ tự giao: Kế hoạch xuất OD1 = điểm 1, OD2 = điểm 2 · chuyến Xuất kho: đơn NPP 1 = điểm 1, NPP 2 = điểm 2',
    seqOf[OD[0]] === 1 && seqOf[OD[1]] === 2 && delSeq['QA61 NPP 1'] === 1 && delSeq['QA61 NPP 2'] === 2,
    `khvc=${JSON.stringify(seqOf)} chuyến=${JSON.stringify(delSeq)}`)
  // Chuyển DO sang Số xe khác ở Kế hoạch xuất ⇒ số điểm của xe CŨ không đi theo (xe đích có Điểm 2 của nó) — dòng riêng, không đụng xe 1
  {
    const kId = crypto.randomUUID()
    await restWrite('khvc_lines', 'POST', null, { id: kId, group_code: `${PREFIX}94`, do_no: 'QA61STOPMV', warehouse_code: QAWH.code, export_date: DAY, source: 'EXCEL', sync_status: 'ACTIVE', stop_seq: 2, updated_at: nowIso() })
    const mvK = await api(`/external/khvc/${kId}`, 'PUT', { group_code: `${PREFIX}93` })
    const kAfter = (await restAll('khvc_lines', `select=group_code,stop_seq&id=eq.${kId}`))[0]
    await restWrite('khvc_lines', 'DELETE', `id=eq.${kId}`).catch(() => {})
    check('3e2. Kế hoạch xuất: chuyển DO sang Số xe khác → bỏ số điểm giao của xe cũ (trống), không mang "Điểm 2" sang xe đích',
      mvK.s === 200 && kAfter?.group_code === `${PREFIX}93` && kAfter?.stop_seq == null,
      `http=${mvK.s} ${JSON.stringify(kAfter ?? mvK.j?.error ?? null)}`)
  }
  P = await planOf(P.id); T1 = tripOfOd(P, OD[0]); T2 = tripOfOd(P, OD[2])
  check('3d. GET plan: xe 1 CONFIRMED có confirmed_at · xe 2 TENDERED có tendered_at · summary tendered 1 / confirmed 1',
    P?.status === 'TENDERED' && T1?.status === 'CONFIRMED' && !!T1?.confirmed_at && T2?.status === 'TENDERED' && !!T2?.tendered_at && P?.summary?.tendered === 1 && P?.summary?.confirmed === 1,
    `plan=${P?.status} t1=${T1?.status} t2=${T2?.status} sum=${JSON.stringify({ te: P?.summary?.tendered, co: P?.summary?.confirmed })}`)
  const cf2 = await api(`/tms/dispatch/plans/${P.id}/confirm`, 'POST', {})
  check('3e. Confirm lần hai → 409 PLAN_NOT_DRAFT', cf2.s === 409 && cf2.j?.error?.code === 'PLAN_NOT_DRAFT', `http=${cf2.s} code=${cf2.j?.error?.code}`)
  const e1 = await api(`/tms/dispatch/trips/${T2.id}`, 'PATCH', { transport_company_id: DA.id })
  const e2 = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { locked: true })
  const e3 = await api(`/tms/dispatch/trips/${T2.id}/move-od`, 'POST', { od_number: OD[2], to_trip_id: T1.id })
  check('3f. Xe CHỜ không sửa được (PATCH → 409 TRIP_NOT_EDITABLE); xe ĐÃ VÀO KH xuất: khoá → 409, move-od vào xe đã chốt → 409',
    e1.s === 409 && e1.j?.error?.code === 'TRIP_NOT_EDITABLE' && e2.s === 409 && e2.j?.error?.code === 'TRIP_NOT_EDITABLE' && e3.s === 409,
    `e1=${e1.s}/${e1.j?.error?.code} e2=${e2.s}/${e2.j?.error?.code} e3=${e3.s}/${e3.j?.error?.code}`)
  // 13/10 ĐẠI PHẪU Kế hoạch xuất (user chốt "sửa trên bàn, không sửa trên Kế hoạch xuất"): xe ĐÃ CHỐT đổi ĐVVT ngay trên bàn ⇒ ghi
  // thẳng dòng Kế hoạch xuất (dvvt) + chuyến Xuất kho (dvvt) — không "Mở lại"; đổi lại DA để các mục sau không lệch
  {
    const sw = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { transport_company_id: HA.id })
    const khSw = await restAll('khvc_lines', `select=dvvt,source&group_code=eq.${T1.group_code}`)
    const gdoSw = (await restAll('GroupDeliveryOrder', `select=id,dvvt,status&group_code=eq.${T1.group_code}`))[0]
    check('3f2. Xe ĐÃ CHỐT đổi ĐVVT trên bàn → 200, xe vẫn CONFIRMED · mọi dòng Kế hoạch xuất của xe mang ĐVVT mới (source giữ DISPATCH) · chuyến Xuất kho mang ĐVVT mới',
      sw.s === 200 && sw.j?.data?.status === 'CONFIRMED' && sw.j?.data?.transport_company_id === HA.id && khSw.length === 2 && khSw.every(k => k.dvvt === HA.name && k.source === 'DISPATCH') && gdoSw?.dvvt === HA.name,
      `http=${sw.s} ${sw.j?.error?.code ?? ''} st=${sw.j?.data?.status} kh=${JSON.stringify(khSw)} gdo=${JSON.stringify(gdoSw ?? null)} replan_err=${sw.j?.data?.replan_error ?? ''}`)
    const back = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { transport_company_id: DA.id })
    const khBack = await restAll('khvc_lines', `select=id,dvvt,booking_category&group_code=eq.${T1.group_code}`)
    check('3f3. Đổi lại ĐVVT cũ → 200, dòng Kế hoạch xuất theo', back.s === 200 && khBack.every(k => k.dvvt === DA.name), `http=${back.s} kh=${khBack.map(k => k.dvvt).join(',')}`)
    // 13/10 tối ("tìm kỹ"): hai cửa DẪN XUẤT — sửa chuyến Xuất kho (PUT dvvt) · sửa / xoá lệnh VC — từ chối xe do bàn ghi và CHỈ ĐƯỜNG VỀ BÀN
    // (services/khvcOwner): bảo "sửa ở tab Kế hoạch xuất" khi tab đó cũng khoá dòng là bắt người dùng đi hai vòng
    {
      const tmsRow = (await restAll('TmsOrder', `select=id&order_code=eq.${T1.group_code}`))[0]
      const gPut = gdoSw?.id ? await api(`/wms/outbound/${gdoSw.id}`, 'PUT', { dvvt: HA.name, qty_semantics: 'base' }) : { s: -1, j: null }
      const oPat = tmsRow ? await api(`/tms/orders/${tmsRow.id}`, 'PATCH', { ncc_id: HA.id }) : { s: -1, j: null }
      const oDel = tmsRow ? await api(`/tms/orders/${tmsRow.id}`, 'DELETE') : { s: -1, j: null }
      const toBoard = (r) => /Bàn ghép xe/.test(r.j?.error?.message ?? '')
      const khAfter = await restAll('khvc_lines', `select=dvvt&group_code=eq.${T1.group_code}`)
      check('3f8. Cửa dẫn xuất: sửa chuyến Xuất kho (dvvt) → 422 SAP_PLAN_LOCKED · sửa lệnh VC (ncc_id) → 422 TMS_PLAN_DERIVED · xoá lệnh VC → 422 — cả ba câu chỉ đường về "Bàn ghép xe" (không về tab đang khoá); dòng KH xuất không đổi',
        gPut.s === 422 && gPut.j?.error?.code === 'SAP_PLAN_LOCKED' && toBoard(gPut) && oPat.s === 422 && oPat.j?.error?.code === 'TMS_PLAN_DERIVED' && toBoard(oPat) && oDel.s === 422 && toBoard(oDel) && khAfter.every(k => k.dvvt === DA.name),
        `gdo=${gPut.s}/${gPut.j?.error?.code} "${String(gPut.j?.error?.message ?? '').slice(0, 90)}" · tms=${oPat.s}/${oPat.j?.error?.code} · del=${oDel.s}/${oDel.j?.error?.code} · kh=${khAfter.map(k => k.dvvt).join(',')}`)
      // QA đêm 22/12 (F8): XOÁ chuyến Xuất kho của xe do bàn ghi cũng phải chỉ đường về bàn (bản cũ bảo "Xóa Số xe ở tab Kế hoạch xuất" — tab đang khoá)
      const gDel = gdoSw?.id ? await api(`/wms/outbound/${gdoSw.id}`, 'DELETE') : { s: -1, j: null }
      const gdoStill = gdoSw?.id ? (await restAll('GroupDeliveryOrder', `select=id&id=eq.${gdoSw.id}`)).length : 0
      check('3f8b. Xoá chuyến Xuất kho của xe do bàn ghi → 422 SAP_PLAN_LOCKED, câu chỉ đường về "Bàn ghép xe"; chuyến còn nguyên',
        gDel.s === 422 && gDel.j?.error?.code === 'SAP_PLAN_LOCKED' && toBoard(gDel) && gdoStill === 1,
        `del=${gDel.s}/${gDel.j?.error?.code} "${String(gDel.j?.error?.message ?? '').slice(0, 120)}" still=${gdoStill}`)
      // sự kiện của chuyến ghi old → new bằng TÊN (hộp "Thông tin chuyến" in thẳng hai giá trị) — bản đầu ghi uuid dòng xe
      const vm0 = T1.vehicle_model_id
      const two = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { vehicle_model_ids: [vmId, vmId] })
      const one = await api(`/tms/dispatch/trips/${T1.id}`, 'PATCH', { vehicle_model_id: vm0 })
      const evs = gdoSw?.id ? ((await api(`/wms/outbound/${gdoSw.id}/events`)).j?.data?.items ?? []) : []
      const evM = evs.find(e => e.event_type === 'PLAN_VEHICLE_MODEL_CHANGED'), evD = evs.find(e => e.event_type === 'PLAN_DVVT_CHANGED')
      const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s ?? ''))
      check('3f9. Sự kiện xe đã chốt: PLAN_DVVT_CHANGED old/new = tên hai ĐVVT · PLAN_VEHICLE_MODEL_CHANGED old/new = TÊN dòng xe (không uuid)',
        two.s === 200 && one.s === 200 && !!evD && [evD.old_value, evD.new_value].sort().join('|') === [DA.name, HA.name].sort().join('|') && !!evM && !isUuid(evM.old_value) && !isUuid(evM.new_value) && !!evM.new_value,
        `two=${two.s} one=${one.s} evD=${evD ? `${evD.old_value} → ${evD.new_value}` : 'none'} evM=${evM ? `${evM.old_value} → ${evM.new_value}` : 'none'}`)
    }
    // tab Kế hoạch xuất KHOÁ dòng do bàn ghi (source DISPATCH) ở CẢ 5 cửa — không cờ cấu hình, khoá theo nguồn từng dòng
    const kId = khBack[0]?.id
    const kPut = await api(`/external/khvc/${kId}`, 'PUT', { dvvt: 'QA61 sửa tay' })
    const kDate = await api('/external/khvc/bulk-date', 'POST', { ids: [kId], export_date: DAY2 })
    const kDel = await api(`/external/khvc/${kId}`, 'DELETE')
    const kBulk = await api('/external/khvc/bulk-delete', 'POST', { ids: [kId] })
    const kAdd = await api('/external/khvc', 'POST', { group_code: T1.group_code, do_no: 'QA61ADD', npp: 'QA61 NPP 1', export_date: DAY, veh_type: XEPALLET?.name, dvvt: DA.name, booking_category: khBack[0]?.booking_category ?? null })
    const khStill = await restAll('khvc_lines', `select=id,dvvt,export_date&group_code=eq.${T1.group_code}`)
    check('3f4. Tab Kế hoạch xuất: dòng do bàn ghi ⇒ sửa 409 KHVC_LINE_FROM_DISPATCH · đổi ngày bị chặn per-xe (0 xe đổi) · xoá 409 · xoá hàng loạt 0 xoá + 1 chặn · thêm DO vào xe 409; dòng không đổi',
      kPut.s === 409 && kPut.j?.error?.code === 'KHVC_LINE_FROM_DISPATCH' && kDate.s === 200 && kDate.j?.data?.updated_groups === 0 && kDate.j?.data?.blocked?.[0]?.group_code === T1.group_code
        && kDel.s === 409 && kDel.j?.error?.code === 'KHVC_LINE_FROM_DISPATCH' && kBulk.s === 200 && kBulk.j?.data?.deleted === 0 && kBulk.j?.data?.blocked_count === 1
        && kAdd.s === 409 && kAdd.j?.error?.code === 'KHVC_LINE_FROM_DISPATCH' && khStill.length === 2 && khStill.every(k => k.dvvt === DA.name && k.export_date === DAY),
      `put=${kPut.s}/${kPut.j?.error?.code} date=${kDate.s}/${kDate.j?.data?.updated_groups}/${kDate.j?.data?.blocked?.length} del=${kDel.s}/${kDel.j?.error?.code} bulk=${kBulk.s}/${kBulk.j?.data?.deleted}/${kBulk.j?.data?.blocked_count} add=${kAdd.s}/${kAdd.j?.error?.code} còn=${khStill.length}`)
    // cửa 6: chuyển DO của xe KHÁC (dòng tay) sang xe do bàn ghi = thêm DO vào xe đã chốt ⇒ 409; cửa 7: nạp file Excel đè Số xe do bàn ghi ⇒ file bị chặn
    const mvId = crypto.randomUUID()
    await restWrite('khvc_lines', 'POST', null, { id: mvId, group_code: `${PREFIX}95`, do_no: 'QA61MOVEIN', warehouse_code: QAWH.code, export_date: DAY, source: 'MANUAL', sync_status: 'ACTIVE', booking_category: khBack[0]?.booking_category ?? null, updated_at: nowIso() })
    const kMove = await api(`/external/khvc/${mvId}`, 'PUT', { group_code: T1.group_code })
    const kMoveAfter = (await restAll('khvc_lines', `select=group_code&id=eq.${mvId}`))[0]
    await restWrite('khvc_lines', 'DELETE', `id=eq.${mvId}`).catch(() => {})
    check('3f6. Chuyển DO từ xe tay sang Số xe do bàn ghi (PUT group_code) → 409 KHVC_LINE_FROM_DISPATCH, dòng ở nguyên xe cũ',
      kMove.s === 409 && kMove.j?.error?.code === 'KHVC_LINE_FROM_DISPATCH' && kMoveAfter?.group_code === `${PREFIX}95`, `http=${kMove.s}/${kMove.j?.error?.code} gc=${kMoveAfter?.group_code}`)
    let XLSX = null
    try { XLSX = (await import('../../backend/node_modules/xlsx/xlsx.mjs')).default ?? await import('../../backend/node_modules/xlsx/xlsx.mjs') } catch { /* thiếu dependency backend */ }
    if (XLSX) {
      const tok = authToken()
      const upload = async (rows, preflight) => {
        const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'KHVC')
        const fd = new FormData(); fd.append('file', new Blob([XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })]), 'khvc.xlsx')
        const r = await fetch(`${BASE}/api/wms/outbound/upload-khvc${preflight ? '?preflight=1' : ''}`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd })
        let j = null; try { j = JSON.parse(await r.text()) } catch { /* */ }
        return { s: r.status, j }
      }
      const fileRow = { 'Số xe': T1.group_code, 'DO': OD[0], 'Tên NPP': 'QA61 NPP 1', 'Ngày xuất': DAY, 'Loại xe': XEPALLET?.name ?? '', 'DVVT': HA.name, 'Loại kho booking': khBack[0]?.booking_category ?? '' }
      const pre = await upload([fileRow], true)
      const real = await upload([fileRow], false)
      const khUp = await restAll('khvc_lines', `select=dvvt,source&group_code=eq.${T1.group_code}`)
      check('3f7. Nạp file Excel mang Số xe do bàn ghi: kiểm-trước báo "Số xe … do bàn ghép xe ghi", nạp thật → 400 có validation_errors, dòng KH xuất KHÔNG bị đè (dvvt · source giữ)',
        pre.s === 200 && (pre.j?.data?.errors ?? []).some(e => /do bàn ghép xe ghi/.test(e)) && real.s === 400 && (real.j?.validation_errors ?? []).some(v => v.group_code === T1.group_code) && khUp.every(k => k.dvvt === DA.name && k.source === 'DISPATCH'),
        `pre=${pre.s} errs=${JSON.stringify(pre.j?.data?.errors ?? []).slice(0, 160)} real=${real.s}/${real.j?.error?.code} kh=${JSON.stringify(khUp)}`)
    }
    const kList = await api(`/external/khvc?group_code_eq=${T1.group_code}&page_size=10`)
    const kRow = (kList.j?.data?.items ?? [])[0]
    check('3f5. GET Kế hoạch xuất: dòng do bàn ghi mang `dispatch` (xe · kế hoạch · kho · ngày · mảng) để nút "Sửa ở bàn ghép xe" nhảy đúng chỗ',
      kList.s === 200 && kRow?.dispatch?.trip_id === T1.id && kRow?.dispatch?.plan_id === P.id && kRow?.dispatch?.warehouse_id === WH && kRow?.dispatch?.plan_date === DAY,
      `http=${kList.s} dispatch=${JSON.stringify(kRow?.dispatch ?? null)}`)
  }
  const again = await mkPlan(PLAN_BODY)
  check('3g. Lập lại khi kế hoạch đang chờ ĐVVT → 409 PLAN_TENDERED_EXISTS (OD xe chờ chưa vào KH xuất, lập lại là xếp trùng)', again.s === 409 && again.j?.error?.code === 'PLAN_TENDERED_EXISTS', `http=${again.s} code=${again.j?.error?.code}`)
  const r0 = await api(`/tms/dispatch/trips/${T1.id}/respond`, 'POST', { accept: true })
  check('3h. respond cho xe KHÔNG chờ → 409 TRIP_NOT_EDITABLE', r0.s === 409 && r0.j?.error?.code === 'TRIP_NOT_EDITABLE', `http=${r0.s} code=${r0.j?.error?.code}`)
  const rBad = await api(`/tms/dispatch/trips/${T2.id}/respond`, 'POST', { accept: 'maybe' })
  check('3i. respond accept không phải boolean → 400', rBad.s === 400, `http=${rBad.s}`)

  // ── ĐVVT từ chối → đổi ĐVVT → chốt lẻ ──
  const dec = await api(`/tms/dispatch/trips/${T2.id}/respond`, 'POST', { accept: false, note: 'QA61 hết xe ngày đó' })
  P = await planOf(P.id); T2 = tripOfOd(P, OD[2])
  check('3j. ĐVVT từ chối (ghi lý do) → xe DECLINED có response_note/response_by/responded_at · kế hoạch vẫn TENDERED · summary declined 1',
    dec.s === 200 && dec.j?.data?.trip_status === 'DECLINED' && T2?.status === 'DECLINED' && T2?.response_note === 'QA61 hết xe ngày đó' && !!T2?.response_by && !!T2?.responded_at && P?.status === 'TENDERED' && P?.summary?.declined === 1,
    `http=${dec.s} st=${T2?.status} note=${T2?.response_note} plan=${P?.status}`)
  const kh2b = await restAll('khvc_lines', `select=do_no&group_code=eq.${T2.group_code}`)
  check('3k. Xe bị từ chối KHÔNG có dòng nào trong Kế hoạch xuất', kh2b.length === 0, `n=${kh2b.length}`)
  const sw3 = await api(`/tms/dispatch/trips/${T2.id}`, 'PATCH', { transport_company_id: DA.id })
  check('3l. Đổi ĐVVT của xe bị từ chối → 200, xe về DRAFT (ghi chú từ chối giữ làm vết), cước null có lý do (DA không có cước W2)',
    sw3.s === 200 && sw3.j?.data?.status === 'DRAFT' && sw3.j?.data?.response_note === 'QA61 hết xe ngày đó' && sw3.j?.data?.freight_estimated === null,
    `http=${sw3.s} st=${sw3.j?.data?.status} f=${sw3.j?.data?.freight_estimated}`)
  const st = await api(`/tms/dispatch/trips/${T2.id}/settle`, 'POST', {})
  const kh2c = await restAll('khvc_lines', `select=do_no,dvvt&group_code=eq.${T2.group_code}`)
  P = await planOf(P.id); T2 = tripOfOd(P, OD[2])
  check('3m. Chốt lẻ xe 2 (DA không cần phản hồi) → CONFIRMED · khvc_lines có OD3 dvvt Đông Á · kế hoạch CONFIRMED có confirmed_at',
    st.s === 200 && st.j?.data?.trip_status === 'CONFIRMED' && st.j?.data?.plan_status === 'CONFIRMED' && kh2c.length === 1 && kh2c[0].dvvt === DA.name && P?.status === 'CONFIRMED' && !!P?.confirmed_at && T2?.status === 'CONFIRMED',
    `http=${st.s} ${JSON.stringify(st.j?.data ?? st.j?.error)} kh=${kh2c.length} plan=${P?.status}`)
  const st2 = await api(`/tms/dispatch/trips/${T2.id}/settle`, 'POST', {})
  check('3n. Chốt lại xe đã chốt → 409 (kế hoạch đã xác nhận)', st2.s === 409, `http=${st2.s} code=${st2.j?.error?.code}`)

  // ── [4] Pool sau khi mọi OD đã vào Kế hoạch xuất ──
  // 22/12: mỗi kho × ngày × mảng MỘT kế hoạch còn sống — ngày đã xác nhận thì lập lại bị từ chối; nháp dùng cho [4b] lập ở ngày kế
  const p3x = await mkPlan(PLAN_BODY)
  check('4a0. Lập lại trên ngày ĐÃ XÁC NHẬN → 409 PLAN_CONFIRMED_EXISTS, không sinh kế hoạch thứ hai', p3x.s === 409 && p3x.j?.error?.code === 'PLAN_CONFIRMED_EXISTS' && (await restAll('dispatch_plan', `select=id&warehouse_id=eq.${WH}&plan_date=eq.${DAY}&segment=eq.SALES&status=neq.DISCARDED`)).length === 1, `http=${p3x.s} ${p3x.j?.error?.code}`)
  const p3 = await mkPlan({ warehouse_id: WH, plan_date: DAY2 })
  check('4a. Lập ngày kế khi 3 OD đã vào Kế hoạch xuất → 201, 3 OD đó không vào khung chờ (một đơn một ngày), 0 xe', p3.s === 201 && (p3.j?.data?.trips ?? []).length === 0 && !(p3.j?.data?.pool ?? []).some(r => OD.includes(r.od_number)), `http=${p3.s} trips=${p3.j?.data?.trips?.length} in_plan=${p3.j?.data?.in_plan?.length}`)
  // [4b0] SAP-02 (14/12): khvc_lines không mang id kế hoạch, chỉ mang Số xe. Nháp p3 có một xe NHÁP (chưa từng chốt) lỡ mang Số xe của
  // xe 1 kế hoạch P (đã vào Kế hoạch xuất) — hai người lập cùng lúc tính trùng STT. Xoá nháp p3 trước đây gỡ luôn 2 dòng Kế hoạch xuất
  // của xe 1 (coi "có dòng mang Số xe này" là "của mình"). Nay chỉ Số xe p3 ĐÃ TỪNG ghi mới bị gỡ.
  const t1Row = (await restAll('dispatch_trip', `select=*&id=eq.${T1.id}`))[0]
  const clashId = crypto.randomUUID()
  let seeded = false
  if (t1Row && p3.j?.data?.id) seeded = await restWrite('dispatch_trip', 'POST', null, {
    ...t1Row, id: clashId, plan_id: p3.j.data.id, status: 'DRAFT', confirmed_at: null, tendered_at: null,
    locked: false, created_at: nowIso(), updated_at: nowIso(),
  }).then(() => true).catch(e => { console.log('   [4b0] không dựng được xe trùng Số xe:', String(e).slice(0, 160)); return false })
  const dc = await api(`/tms/dispatch/plans/${p3.j?.data?.id}`, 'DELETE')
  const kh1After = await restAll('khvc_lines', `select=do_no&group_code=eq.${T1.group_code}&sync_status=neq.OBSOLETE`)
  check('4b0. Xoá nháp có xe NHÁP trùng Số xe của xe đã vào Kế hoạch xuất (kế hoạch khác) → dòng Kế hoạch xuất của xe kia GIỮ NGUYÊN',
    seeded && dc.s === 200 && kh1After.length === 2 && dc.j?.data?.removed_from_khvc === 0,
    `dựng=${seeded} http=${dc.s} gỡ=${dc.j?.data?.removed_from_khvc} · dòng xe 1 còn ${kh1After.length}/2`)
  check('4b. Bỏ nháp → DISCARDED', dc.s === 200 && dc.j?.data?.status === 'DISCARDED', `http=${dc.s}`)
  const dc2 = await api(`/tms/dispatch/plans/${p3.j?.data?.id}`, 'DELETE')
  check('4c. Bỏ lần hai → 409', dc2.s === 409, `http=${dc2.s}`)
  // [4d] (19/10, user hỏi "lịch sử với xoá chuyến, xoá kế hoạch thì sao"): vết MỨC KẾ HOẠCH trên tiền tố Số xe (không STT) — lập [2] · xác nhận [3]
  //      · bỏ nháp [4b]; xe hết đơn bị bỏ khi kéo [2e] có PLAN_TRIP_DISCARDED; cửa GET /plans/:id/events trả cả vết kế hoạch lẫn vết từng xe
  {
    const planCode = PREFIX.replace(/_$/, '')
    const planCode2 = `${QAWH.code}_X_${DAY2.slice(8)}${DAY2.slice(5, 7)}${DAY2.slice(2, 4)}`   // [4b] bỏ nháp của ngày kế
    const evP = await restAll('outbound_events', `select=event_type,actor,detail&group_code=in.(${planCode},${planCode2})&order=created_at.desc`)
    const evX = await restAll('outbound_events', `select=event_type,group_code&group_code=like.${PREFIX}*&event_type=eq.PLAN_TRIP_DISCARDED`)
    // 20/10 (user: "lịch sử toàn bộ, có search, filter" + "list các DO trong chiếc xe bị xoá"): cửa GET /tms/dispatch/history phân trang + lọc ngày
    //       kế hoạch / loại việc / tìm; vết "Bỏ xe" của [2e] mang "DO: <OD2>"
    const hist = await api(`/tms/dispatch/history?warehouse_id=${WH}&plan_date=${DAY}&page_size=200`)
    const hv = hist.j?.data?.items ?? []
    const hv2 = (await api(`/tms/dispatch/history?warehouse_id=${WH}&plan_date=${DAY2}&page_size=200`)).j?.data?.items ?? []   // bỏ nháp [4b] ở ngày kế
    const TODAY_VN = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)
    const histQ = await api(`/tms/dispatch/history?warehouse_id=${WH}&q=${OD[1]}&types=PLAN_TRIP_DISCARDED&from=${TODAY_VN}&to=${TODAY_VN}`)
    const hvQ = histQ.j?.data?.items ?? []
    const histWide = await api(`/tms/dispatch/history?warehouse_id=${WH}&from=2020-01-01&to=2026-12-31`)                       // > 1 năm ⇒ 400 nêu cách thu hẹp
    const histQWide = await api(`/tms/dispatch/history?warehouse_id=${WH}&q=abc&from=2026-01-01&to=2026-12-31`)                // tìm chữ > 3 tháng ⇒ 400
    check('4d2. Sổ vết vài năm (20/10): khoảng > 1 năm → 400 WINDOW_TOO_WIDE · tìm chữ > 3 tháng → 400 · không gửi "từ" ⇒ máy chủ tự lùi đúng trần (trả from)',
      histWide.s === 400 && histWide.j?.error?.code === 'WINDOW_TOO_WIDE' && histQWide.s === 400 && histQWide.j?.error?.code === 'WINDOW_TOO_WIDE' && !!histQ.j?.data?.from,
      `wide=${histWide.s}/${histWide.j?.error?.code} qwide=${histQWide.s}/${histQWide.j?.error?.code} from=${histQ.j?.data?.from}`)
    // [4d3] LƯU TRỮ sổ vết (20/10, user: "vài năm, 1–2 GB quá lớn — xử lý luôn"): cờ retention_days.ledger = 3650 (10 năm — không đụng vết
    //       thật của staging), gieo 1 vết QA 11 năm trước ⇒ POST /wms/maintenance/archive {force, tasks:[ledger]} (bộ bảo trì chung 20/10 tối):
    //       tệp 2015-03.csv.gz trong bucket + vết xoá khỏi DB (vết QTY_REDUCED cùng tháng GIỮ) + GET archives liệt kê có vé tải; cờ trả về
    //       như cũ; ledger 0 ⇒ status off; ledger 30 (dưới sàn 180) ⇒ 400
    {
      const retRow = ((await api('/wms/settings')).j?.data ?? []).find?.(s => s.key === 'retention_days') ?? null
      const retBefore = retRow?.value ?? null
      const base = retBefore && typeof retBefore === 'object' ? retBefore : { photos: 60, feed: 3, error_logs: 30 }
      const OLD_AT = '2015-03-15T03:00:00.000Z', OLD_KEEP = '2015-03-16T03:00:00.000Z'
      const stoDel = n => fetch(`${ENV.SUPABASE_URL}/storage/v1/object/ledger-archive/outbound_events/${n}`, { method: 'DELETE', headers: { apikey: ENV.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}` } }).catch(() => {})
      const ARC_FILES = ['2015-03.csv.gz', '2015-03.p2.csv.gz', '2015-03.p3.csv.gz']
      for (const n of ARC_FILES) await stoDel(n)   // tệp sót của lượt trước (tên phần mới không ghi đè tệp cũ)
      const arcRun = async () => {   // lượt bảo trì của người dùng thật đang giữ khoá ⇒ chờ rồi thử lại
        for (let i = 0; ; i++) {
          const r = await api('/wms/maintenance/archive', 'POST', { force: true, tasks: ['ledger'] })
          if (r.j?.data?.status !== 'busy' || i >= 4) return r
          await new Promise(res => setTimeout(res, 4000))
        }
      }
      await restWrite('outbound_events', 'POST', null, [
        // chèn LÔ PostgREST: mọi dòng phải CÙNG bộ khoá (PGRST102)
        { id: crypto.randomUUID(), group_code: `${PREFIX}1`, event_type: 'PLAN_DO_ADDED', source: 'PLAN', actor: 'QA61', old_value: null, new_value: null, detail: 'QA61 vết cũ, "có dấu phẩy", xuống\ndòng', created_at: OLD_AT, updated_at: OLD_AT },
        { id: crypto.randomUUID(), group_code: `${PREFIX}1`, event_type: 'QTY_REDUCED', source: 'SYSTEM', actor: 'QA61', old_value: '10', new_value: '8', detail: 'QA61 giữ lại', created_at: OLD_KEEP, updated_at: OLD_KEEP },
      ])
      const setLow = await api('/wms/settings/retention_days', 'PUT', { value: { ...base, ledger: 30 } })
      const setOff = await api('/wms/settings/retention_days', 'PUT', { value: { ...base, ledger: 0 } })
      const arcOff = await arcRun()
      const setOn = await api('/wms/settings/retention_days', 'PUT', { value: { ...base, ledger: 3650 } })
      const arc = await arcRun()
      const r0 = arc.j?.data?.results?.find(r => r.table === 'outbound_events' && r.status === 'archived') ?? arc.j?.data?.results?.[0]
      const left = await restAll('outbound_events', `select=event_type&group_code=eq.${PREFIX}1&created_at=lt.2016-01-01`)
      const arcs = await api('/tms/dispatch/history/archives')
      const file = (arcs.j?.data?.files ?? []).find(x => x.month === '2015-03')
      const dl = file?.url ? await fetch(file.url) : null
      const gz = dl ? Buffer.from(await dl.arrayBuffer()) : null
      const csv = gz ? (await import('zlib')).gunzipSync(gz).toString('utf8') : ''
      const restore = await api('/wms/settings/retention_days', 'PUT', { value: retBefore ?? base })
      check('4d3. Lưu trữ sổ vết (20/10): ledger 30 → 400 (sàn 180) · ledger 0 ⇒ off · ledger 3650 ⇒ tháng 2015-03 ghi tệp + xoá vết QA (giữ QTY_REDUCED) · GET archives có vé tải, tệp gunzip ra CSV có dòng vết (ô có dấu phẩy / xuống dòng bọc ngoặc kép) · cờ trả như cũ',
        setLow.s === 400 && setOff.s === 200 && arcOff.s === 200 && arcOff.j?.data?.results?.[0]?.status === 'off'
        && setOn.s === 200 && arc.s === 200 && r0?.status === 'archived' && r0?.month === '2015-03' && r0?.rows >= 1 && r0?.deleted >= 1
        && left.length === 1 && left[0].event_type === 'QTY_REDUCED' && arcs.s === 200 && !!file?.url && dl?.status === 200
        && csv.startsWith('id,') && csv.includes('group_code') && csv.includes('"QA61 vết cũ, ""có dấu phẩy"", xuống\ndòng"') && restore.s === 200,
        `low=${setLow.s} off=${arcOff.j?.data?.results?.[0]?.status} on=${setOn.s} arc=${arc.s} ${arc.j?.error?.message ?? ''} r0=${JSON.stringify(r0 ?? null)} left=${left.map(x => x.event_type).join(',')} files=${(arcs.j?.data?.files ?? []).map(x => x.month).join(',')} dl=${dl?.status} csvLen=${csv.length} restore=${restore.s}`)
      // dọn: vết giữ lại + tệp lưu trữ của tháng gieo (Storage REST, service role)
      await restWrite('outbound_events', 'DELETE', `group_code=eq.${PREFIX}1&created_at=lt.2016-01-01`).catch(() => {})
      for (const n of ARC_FILES) await stoDel(n)
    }
    check('4d. LỊCH SỬ (19–20/10): tiền tố có DISPATCH_PLAN_CREATED + CONFIRMED + DISCARDED (có người làm) · xe hết đơn khi chuyển OD có PLAN_TRIP_DISCARDED kèm "DO: <số>" · GET /dispatch/history lọc ngày kế hoạch 200 gộp vết kế hoạch + từng Số xe, code = tiền tố, total ≥ n · tìm q + types ra đúng vết',
      ['DISPATCH_PLAN_CREATED', 'DISPATCH_PLAN_CONFIRMED', 'DISPATCH_PLAN_DISCARDED'].every(k => evP.some(e => e.event_type === k && !!e.actor)) && evX.length >= 1
      && hist.s === 200 && hist.j?.data?.code === planCode && hv2.some(e => e.event_type === 'DISPATCH_PLAN_DISCARDED') && hv.some(e => e.group_code !== planCode) && (hist.j?.data?.total ?? 0) >= hv.length
      && histQ.s === 200 && hvQ.length >= 1 && hvQ.every(e => e.event_type === 'PLAN_TRIP_DISCARDED') && hvQ.some(e => (e.detail ?? '').includes(`DO: ${OD[1]}`)),
      `plan=${evP.map(e => e.event_type).join(',')} xeBỏ=${evX.length} http=${hist.s} ${hist.j?.error?.message ?? ''} n=${hv.length}/${hist.j?.data?.total} code=${hist.j?.data?.code} · q=${histQ.s} n=${hvQ.length} ${(hvQ[0]?.detail ?? '').slice(0, 120)}`)
  }

  // ── [7] ĐIỀU KIỆN BẢO QUẢN (user chốt 24/09: lạnh âm · 2–8 · 15–25 · thường) ──
  // Hàng lấy điều kiện theo LOẠI KHO (Cài đặt WMS), xe khai chở được mức nào (Cài đặt TMS) → engine khớp hai bên.
  {
    const mk = await api('/wms/lookup', 'POST', { type: 'storage_condition', value: COND, meta: { label: 'QA61 2 – 8 °C', temp_min: 2, temp_max: 8, badge_color: 'sky' } })
    const saved = (await restAll('LookupValue', `select=meta&type=eq.storage_condition&value=eq.${COND}`))[0]
    check('7a. Thêm điều kiện bảo quản → 200 và meta GIỮ NGUYÊN nhãn + dải nhiệt (bộ lọc meta của LookupValue vứt khoá lạ nếu quên khai)',
      mk.s === 200 && saved?.meta?.label === 'QA61 2 – 8 °C' && Number(saved?.meta?.temp_min) === 2 && Number(saved?.meta?.temp_max) === 8,
      `http=${mk.s} meta=${JSON.stringify(saved?.meta ?? null)}`)

    const badC = await api('/tms/vehicle-models/assign-conditions', 'PATCH', { ids: [vmId], storage_conditions: ['KHONG_CO_THAT'] })
    check('7b. Khai điều kiện KHÔNG có trong danh mục → 400 STORAGE_CONDITION_INVALID (không để mã mồ côi làm engine loại xe âm thầm)',
      badC.s === 400 && badC.j?.error?.code === 'STORAGE_CONDITION_INVALID', `http=${badC.s} code=${badC.j?.error?.code}`)

    const before = (await api('/tms/vehicle-models')).j?.data?.unconditioned
    const okC = await api('/tms/vehicle-models/assign-conditions', 'PATCH', { ids: [vmId], storage_conditions: [COND] })
    const listVm = await api('/tms/vehicle-models')
    const mine = (listVm.j?.data?.items ?? []).find(m => m.id === vmId)
    check('7c. Khai hàng loạt → updated 1 · dòng xe mang đúng mã · ô đếm "chưa khai" không đổi (fixture đã có ĐK từ lúc tạo — 02/10 bắt buộc)',
      okC.s === 200 && okC.j?.data?.updated === 1 && JSON.stringify(mine?.storage_conditions) === JSON.stringify([COND]) && listVm.j?.data?.unconditioned === before,
      `http=${okC.s} conds=${JSON.stringify(mine?.storage_conditions)} unconditioned ${before}→${listVm.j?.data?.unconditioned}`)

    // Loại kho + mã RIÊNG của khúc này (08/10, C49 lặp — bản cũ ghi vào Loại kho THẬT của mã fixture): 3 OD fixture tạm mang mã
    // MAT7 (cùng quy cách pallet với mã fixture ⇒ số pallet không đổi) rồi trả về mã fixture ở `finally`
    const mkCat7 = await api('/wms/lookup', 'POST', { type: 'warehouse_type', value: CAT7, meta: { label: 'QA61 Loại kho [7]', badge_color: 'sky' } })
    const catRow = (await restAll('LookupValue', `select=id,value,meta&type=eq.warehouse_type&value=eq.${CAT7}`))[0] ?? null
    const mkMat7 = catRow ? await api('/masterdata/materials', 'POST', { material_code: MAT7, material_description: 'QA61 hàng Loại kho [7]', category: CAT7,
      base_unit: mat.base_unit, entry_unit: mat.entry_unit, units_per_carton: mat.units_per_carton, cartons_per_pallet: mat.cartons_per_pallet }) : null
    const mat7 = (await restAll('Material', `select=category&material_code=eq.${MAT7}`))[0]
    const odIn = `od_number=in.(${OD.join(',')})`
    if (!catRow || mat7?.category !== CAT7) check('7d. Fixture: Loại kho + mã hàng riêng của [7] dựng được qua cửa app', false,
      `cat=${mkCat7.s} ${mkCat7.j?.error?.message ?? ''} mat=${mkMat7?.s} ${mkMat7?.j?.error?.message ?? ''}`)
    else try {
      await restWrite('erp_outbound_orders', 'PATCH', odIn, { material_code: MAT7, updated_at: nowIso() })
      const CAT_META0 = { ...(catRow.meta ?? {}) }
      // Loại kho của mã khai điều kiện ⇒ hàng "đòi" mức đó; chỉ dòng xe QA phục vụ nên nó phải được chọn
      const setCat = await api(`/wms/lookup/${catRow.id}`, 'PUT', { value: catRow.value, meta: { ...CAT_META0, storage_condition: COND } })
      const catNow = (await restAll('LookupValue', `select=meta&id=eq.${catRow.id}`))[0]
      check('7d. Loại kho khai điều kiện bảo quản → 200 và meta giữ CẢ cờ cũ lẫn khoá mới (không đè mất cấu hình đang chạy)',
        setCat.s === 200 && catNow?.meta?.storage_condition === COND && catNow?.meta?.badge_color === CAT_META0.badge_color,
        `http=${setCat.s} meta=${JSON.stringify(catNow?.meta ?? null)}`)

      await cleanupTrips()
      const pc = await mkPlan(PLAN_BODY)
      const tr = (pc.j?.data?.trips ?? [])
      check('7e. Lập kế hoạch: mọi xe đều là dòng xe PHỤC VỤ được mức đó, và chuyến mang điều kiện của hàng',
        pc.s === 201 && tr.length > 0 && tr.every(t => t.vehicle_model_id === vmId) && tr.every(t => JSON.stringify(t.detail?.conditions) === JSON.stringify([COND])),
        `http=${pc.s} trips=${tr.length} vm=${[...new Set(tr.map(t => t.detail?.vehicle_model?.sap_code))].join(',')} conds=${JSON.stringify(tr[0]?.detail?.conditions)}`)

      // Gỡ khai khỏi dòng xe QA ⇒ KHÔNG dòng xe nào phục vụ mức QA ⇒ phải nói thẳng thiếu mức nào, không im lặng
      await api('/tms/vehicle-models/assign-conditions', 'PATCH', { ids: [vmId], storage_conditions: ['AMBIENT'] })
      await cleanupTrips()
      const pn = await mkPlan(PLAN_BODY)
      const tn = (pn.j?.data?.trips ?? [])
      check('7f. Không dòng xe nào phục vụ mức hàng đòi → chuyến KHÔNG có dòng xe, cảnh báo gọi đúng TÊN mức + chỉ chỗ khai',
        pn.s === 201 && tn.length > 0 && tn.every(t => !t.vehicle_model_id) && /QA61 2 – 8 °C/.test(tn[0]?.detail?.warnings?.join(' ') ?? '') && /Mã dòng xe/.test(tn[0]?.detail?.warnings?.join(' ') ?? ''),
        `http=${pn.s} trips=${tn.length} vm=${tn[0]?.vehicle_model_id} warn=${(tn[0]?.detail?.warnings ?? []).join(' | ').slice(0, 120)}`)
      await cleanupTrips()

      const condRow = (await restAll('LookupValue', `select=id&type=eq.storage_condition&value=eq.${COND}`))[0]
      const delUsed = await api(`/wms/lookup/${condRow.id}`, 'DELETE')
      check('7g. Xoá điều kiện đang được Loại kho dùng → 409 nêu rõ nơi đang dùng (không để lại mã mồ côi)',
        delUsed.s === 409 && /Loại kho/.test(delUsed.j?.error?.message ?? ''), `http=${delUsed.s} msg=${delUsed.j?.error?.message?.slice(0, 90)}`)
      await api(`/wms/lookup/${catRow.id}`, 'PUT', { value: catRow.value, meta: { ...CAT_META0, storage_condition: null } })
      // 02/10: không còn khai RỖNG (ĐK bắt buộc) — gỡ mức QA khỏi xe = khai lại mọi mức của danh mục (như fixture)
      const emptyC = await api('/tms/vehicle-models/assign-conditions', 'PATCH', { ids: [vmId], storage_conditions: [] })
      await api('/tms/vehicle-models/assign-conditions', 'PATCH', { ids: [vmId], storage_conditions: ALL_CONDS })
      const delFree = await api(`/wms/lookup/${condRow.id}`, 'DELETE')
      check('7h. Khai rỗng → 400 (ĐK bắt buộc) · gỡ mức QA khỏi hai bên rồi xoá → 200', emptyC.s === 400 && delFree.s === 200, `empty=${emptyC.s} http=${delFree.s} ${delFree.j?.error?.message ?? ''}`)
    } finally {
      await restWrite('erp_outbound_orders', 'PATCH', odIn, { material_code: FIX.MAT_POOL, updated_at: nowIso() }).catch(() => {})
    }
  }

  // ── [5] Tắt cờ HA → Xác nhận là vào thẳng (hành vi mặc định — không phản hồi, muốn đổi thì sửa tay) ──
  await cleanupTrips()
  await api(`/tms/transport-companies/${HA.id}`, 'PUT', { tender_required: false })
  const p5 = await mkPlan(PLAN_BODY)
  const cf5 = await api(`/tms/dispatch/plans/${p5.j?.data?.id}/confirm`, 'POST', {})
  const P5 = await planOf(p5.j?.data?.id)
  check('5a. Cờ HA tắt: Confirm → 2 xe vào Kế hoạch xuất ngay, 0 xe chờ, kế hoạch CONFIRMED (điều vận muốn đổi ĐVVT thì đổi ngay trên bàn — 13/10)',
    cf5.s === 200 && cf5.j?.data?.trips === 2 && cf5.j?.data?.tendered === 0 && cf5.j?.data?.status === 'CONFIRMED' && P5?.status === 'CONFIRMED' && (P5?.trips ?? []).every(t => t.status === 'CONFIRMED'),
    `http=${cf5.s} ${JSON.stringify(cf5.j?.data ?? cf5.j?.error)}`)
  const kh5 = await restAll('khvc_lines', `select=do_no&group_code=like.${PREFIX}*`)
  check('5b. Kế hoạch xuất có đủ 3 dòng OD của hai xe', kh5.length === 3, `n=${kh5.length}`)

  // ── [8] MÃ HÀNG LẠ: chặn TRƯỚC khi ghi, không "thành công" rồi 0 chuyến (kiểm app 24/09) ──────────
  // VÌ SAO: 5 % dòng OD của SAP trỏ mã chưa đồng bộ sang WMS (đo staging: 4 mã ⇒ 47 OD Ba Vì + 19 OD
  // Bàu Bàng). Đường `replanKhvcGroups` → derive validate mã hàng rồi từ chối TRỌN GÓI, nhưng nó
  // KHÔNG ném lỗi — nó trả `{derive:{success:false}}` mà trước 24/09 không ai đọc ⇒ API trả 200,
  // màn hình in "Chuyến bên Xuất kho + lệnh VC đã sinh", thực tế 0/50 chuyến. Lớp C5 "trả 200 im lặng".
  await cleanupTrips()
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${PREFIX}*`).catch(() => {})
  const OD4 = 'QA61OD4', MAT_LA = 'QA61MAKHONGCO'
  await restWrite('Customer', 'POST', null, { id: crypto.randomUUID(), ship_to_code: 'QA61SHIP4', name: 'QA61 NPP 4', ward_code: W1, region_code: REGION, is_active: true, auto_created: true, dispatch_vehicles: ALLV, max_customers_per_trip: 3, updated_at: nowIso() })
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: OD4, od_item: '10', material_code: MAT_LA, qty_base: 2 * perPallet,
    ship_to_code: 'QA61SHIP4', ship_to_name: 'QA61 NPP 4', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null,
    delivery_date: DAY, flow: 'SALE', sap_pallets: 2, source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  const matGone = (await restAll('Material', `select=material_code&material_code=eq.${MAT_LA}`)).length === 0
  check('8a. Fixture: mã hàng của OD4 KHÔNG có trong danh mục Mã hàng', matGone, matGone ? MAT_LA : 'mã lại có thật — đổi tên fixture')
  // 03/10 (user: "mã chưa có thì phải xử lý TRƯỚC khi ghép đơn"): OD mã lạ bị loại NGAY lúc nạp (excluded NO_MATERIAL, nêu đích danh mã),
  // không vào khung chờ / xe nào; chip Khai thiếu đếm; khai mã xong ⇒ cửa sync thấy OD "mới" ⇒ nạp vào khung chờ. Bản cũ chỉ chặn ở Xác nhận
  // (422 MATERIAL_UNKNOWN — vẫn giữ làm lưới thứ hai) nên người ghép xong 50 xe mới biết.
  const p8 = await mkPlan(PLAN_BODY)
  const d8 = p8.j?.data
  const ex8 = (d8?.params?.excluded ?? []).find(x => x.od_number === OD4)
  const onBoard8 = [...(d8?.pool ?? []), ...(d8?.trips ?? []).flatMap(t => t.ods)].some(o => o.od_number === OD4)
  check('8b. Lập kế hoạch: OD mã lạ bị LOẠI (excluded NO_MATERIAL), KHÔNG vào khung chờ / xe; ô Khai thiếu đếm 1 OD + nêu mã',
    p8.s === 201 && ex8?.kind === 'NO_MATERIAL' && !onBoard8 && d8?.params?.config_gaps?.no_material?.ods === 1 && (d8?.params?.config_gaps?.no_material?.materials ?? []).includes(MAT_LA),
    `http=${p8.s} kind=${ex8?.kind ?? '-'} onBoard=${onBoard8} gaps=${JSON.stringify(d8?.params?.config_gaps?.no_material ?? null)}`)
  check('8c. Lý do loại nêu ĐÍCH DANH mã phải khai (người dùng biết làm gì tiếp)', String(ex8?.info ?? '').includes(MAT_LA), String(ex8?.info ?? '').slice(0, 140))
  const sy8 = await api(`/tms/dispatch/plans/${d8?.id}/sync`)
  check('8c2. Cửa sync KHÔNG đếm OD mã lạ là "OD mới" (không thì bàn tự nạp mãi)', sy8.s === 200 && !(sy8.j?.data?.new_od_numbers ?? []).includes(OD4), `http=${sy8.s} new=${sy8.j?.data?.new_ods}`)
  const kh8 = await restAll('khvc_lines', `select=do_no&group_code=like.${PREFIX}*`)
  check('8d. Không ghi dòng Kế hoạch xuất nào cho OD mã lạ (không có trạng thái nửa vời)', kh8.length === 0, `n=${kh8.length}`)
  // khai mã qua cửa app ⇒ sync thấy OD4 là "mới" ⇒ refresh-pool đưa vào khung chờ (đúng đường bàn làm việc tự chạy)
  const mk8 = await api('/masterdata/materials', 'POST', { material_code: MAT_LA, material_description: 'QA61 mã khai sau', category: mat2?.category ?? 'FG01', base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 12, cartons_per_pallet: 40, weight_kg: 5 })
  const sy8b = await api(`/tms/dispatch/plans/${d8?.id}/sync`)
  const rf8 = await api(`/tms/dispatch/plans/${d8?.id}/refresh-pool`, 'POST', {})
  const inPool8 = (rf8.j?.data?.pool ?? []).some(o => o.od_number === OD4)
  const ex8b = (rf8.j?.data?.params?.excluded ?? []).find(x => x.od_number === OD4)
  check('8e. Khai mã xong → sync báo OD4 là OD mới → nạp OD mới đưa OD4 vào khung chờ, hết dấu NO_MATERIAL',
    [200, 201].includes(mk8.s) && sy8b.s === 200 && (sy8b.j?.data?.new_od_numbers ?? []).includes(OD4) && rf8.s === 200 && inPool8 && !ex8b,
    `mat=${mk8.s} ${mk8.j?.error?.message ?? ''} sync=${sy8b.j?.data?.new_ods} refresh=${rf8.s} inPool=${inPool8} ex=${ex8b?.kind ?? '-'}`)
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${OD4}`).catch(() => {})
  await restWrite('Material', 'DELETE', `material_code=eq.${MAT_LA}`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=eq.QA61SHIP4`).catch(() => {})

  // ── [10] BÀN GHÉP XE + POOL LŨY TIẾN (user chốt 25/09) ──────────────────────────────────────────────
  // Kéo thả = MỘT cửa `POST /plans/:id/move` (xe · xe mới · khung chờ · bỏ); sai luật ghép xe CHẶN (14/10); xe hết OD bị BỎ ngay
  // (15/10 — trước đó giữ xe trống để Hoàn tác, nay Hoàn tác dựng lại xe từ `restore`); khoá xe + "Tối ưu lại phần chưa khoá"; OD đã
  // điều / đã đi / bị SAP thay phải tự rời đợt ghép và chặn Xác nhận; OD tồn đọng (ngày giao trước) gộp vào kèm số ngày trễ.
  await cleanupTrips()
  const rowOf = (pl, od) => [...(pl?.trips ?? []).flatMap(t => t.ods), ...(pl?.pool ?? [])].find(o => o.od_number === od)
  const mvB = (pl, body) => api(`/tms/dispatch/plans/${pl.id}/move`, 'POST', body)
  const pb = await mkPlan(PLAN_BODY)
  let B = pb.j?.data
  const r1 = rowOf(B, OD[0])
  check('10a. Kế hoạch mới: khung chờ rỗng · summary có mốc máy lập + số chuyến theo dòng xe · dòng OD mang plan_id + điều kiện + tải theo loại',
    pb.s === 201 && Array.isArray(B?.pool) && B.pool.length === 0 && B?.summary?.baseline?.trips === 2 && (B?.summary?.by_model ?? []).some(m => m.sap_code === SAP && m.trips === 2)
    && r1?.plan_id === B?.id && Array.isArray(r1?.conditions) && r1?.cat_load && typeof r1.cat_load === 'object',
    `http=${pb.s} pool=${B?.pool?.length} base=${JSON.stringify(B?.summary?.baseline)} row=${JSON.stringify({ p: r1?.plan_id === B?.id, c: r1?.conditions, l: r1?.cat_load })}`)
  const mp = await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'pool' })
  B = mp.j?.data
  check('10b. Kéo OD2 về KHUNG CHỜ → OD2 trip_id null · xe OD1 còn 4 pallet cước 200.000 × 4 · summary pool_ods 1',
    mp.s === 200 && rowOf(B, OD[1])?.trip_id === null && Number(tripOfOd(B, OD[0])?.pallets) === 4 && Number(tripOfOd(B, OD[0])?.detail?.freight?.base) === PRICE_DA * 4 && B?.summary?.pool_ods === 1,
    `http=${mp.s} ${mp.j?.error?.message ?? ''} pool=${B?.summary?.pool_ods} x1=${tripOfOd(B, OD[0])?.pallets}`)
  // [10b2–10b3] 06/10 (user: "thao tác ở phần thay đổi"): `delta: true` trả CÁC XE BỊ ĐỤNG (đủ dòng OD) + tổng kết + dấu phiên bản thay cả
  // kế hoạch; phần trả về phải KHỚP bản đọc lại cả kế hoạch, dấu `/stamp` = dấu trả về và đổi sau lần ghi (bàn hỏi dấu trước khi tải lại)
  {
    const X1 = tripOfOd(B, OD[0]), od2 = rowOf(B, OD[1])
    const st0 = await api(`/tms/dispatch/plans/${B.id}/stamp`)
    const md = await mvB(B, { ids: [od2.id], to: 'trip', to_trip_id: X1.id, delta: true })
    const st1 = await api(`/tms/dispatch/plans/${B.id}/stamp`)
    const Bf = await planOf(B.id)
    const dT = md.j?.data?.trips ?? [], X1f = (Bf?.trips ?? []).find(t => t.id === X1.id)
    const sameOds = (a, b) => (a ?? []).map(o => o.id).sort().join() === (b ?? []).map(o => o.id).sort().join()
    const stBad = await api(`/tms/dispatch/plans/${crypto.randomUUID()}/stamp`)
    check('10b2. Thả có delta → trả ĐÚNG xe bị đụng (đủ dòng OD, pallet = bản đọc lại) · id dòng vừa chuyển · tổng kết = bản đọc lại · dấu /stamp = dấu trả về, khác dấu trước · GET kế hoạch mang dấu · id lạ 404',
      md.s === 200 && md.j?.data?.delta === true && !md.j?.data?.pool && dT.length === 1 && dT[0].id === X1.id && sameOds(dT[0].ods, X1f?.ods) && Number(dT[0].pallets) === Number(X1f?.pallets)
      && (md.j?.data?.removed_od_ids ?? []).includes(od2.id) && md.j?.data?.summary?.pool_ods === Bf?.summary?.pool_ods && md.j?.data?.summary?.trips === Bf?.summary?.trips
      && st0.s === 200 && !!st1.j?.data?.stamp && st1.j?.data?.stamp === md.j?.data?.stamp && st1.j?.data?.stamp !== st0.j?.data?.stamp && Bf?.stamp === st1.j?.data?.stamp && stBad.s === 404,
      `http=${md.s} ${md.j?.error?.message ?? ''} trips=${dT.map(t => t.id === X1.id).join()} ods=${sameOds(dT[0]?.ods, X1f?.ods)} pal=${dT[0]?.pallets}/${X1f?.pallets} stamp=${st0.j?.data?.stamp?.slice(-12)}→${st1.j?.data?.stamp?.slice(-12)} (trả ${md.j?.data?.stamp?.slice(-12)} · GET ${Bf?.stamp?.slice(-12)}) lạ=${stBad.s}`)
    const mb = await mvB(Bf, { ids: [od2.id], to: 'pool', delta: true })
    check('10b3. Delta về KHUNG CHỜ → pool_add mang dòng OD2 (trip_id null) · xe OD1 trả về không còn OD2',
      mb.s === 200 && (mb.j?.data?.pool_add ?? []).some(o => o.id === od2.id && o.trip_id === null) && (mb.j?.data?.trips ?? []).some(t => t.id === X1.id && !t.ods.some(o => o.id === od2.id)),
      `http=${mb.s} ${mb.j?.error?.message ?? ''} pool_add=${(mb.j?.data?.pool_add ?? []).map(o => o.od_number).join()}`)
    B = await planOf(B.id)
  }
  // [10b4] 06/10: tín hiệu realtime của ZSD02 / Kế hoạch xuất / sổ dấu tay KHÔNG mang kho ⇒ bàn hỏi DẤU ĐẦU VÀO của kho mình
  // (GET /inputs-stamp, RPC dispatch_inputs_stamp) trước khi tải lại Xem đơn · sync · dấu tay · hàng chờ. Dấu phải ĐỔI ở MỌI bước nguồn
  // của kho đổi — không đổi là bàn đứng số cũ mà không ai hay. Bước xoá chỉ làm giảm SỐ dòng (mốc sửa cuối quay về như trước).
  // Dòng nháp dùng số OD giả, ZSD02 ghi OBSOLETE ⇒ không đơn nào vào khung chờ / tab của kế hoạch đang kiểm.
  {
    const NOPE = 'QA61NOPE'
    const ist = async () => (await api(`/tms/dispatch/inputs-stamp?warehouse_id=${WH}`)).j?.data?.stamp ?? null
    const s0 = await ist()
    const eId = crypto.randomUUID(), hId = crypto.randomUUID(), kId = crypto.randomUUID()
    await restWrite('erp_outbound_orders', 'POST', null, { id: eId, od_number: NOPE, od_item: '10', plant: QAWH.plant, sync_status: 'OBSOLETE', updated_at: nowIso() })
    const s1a = await ist()
    // phả hệ DO không mang kho — dấu chỉ đếm cạnh có đầu thuộc plant của kho. Bản đầu đếm cả bảng ⇒ [17c] ghi phả hệ cho đơn QA61 làm
    // bàn Ba Vì đang mở tải lại Xem đơn 3.529 đơn đúng lúc gói lập nháp ⇒ 503 hai lượt liền. Kho khác (Ba Vì) đọc ngay trước / sau.
    const BAVI = '56cf7a64-d3aa-4fd2-948d-490ec487acb9'
    const other = async () => (await api(`/tms/dispatch/inputs-stamp?warehouse_id=${BAVI}`)).j?.data?.stamp ?? null
    const lId = crypto.randomUUID()
    const o0 = await other()
    await restWrite('od_lineage', 'POST', null, { id: lId, old_od: NOPE, new_od: `${NOPE}2`, kind: 'REPLACE', source: 'QA61', updated_at: nowIso() })
    const o1 = await other()
    const s1 = await ist()
    await restWrite('od_lineage', 'DELETE', `id=eq.${lId}`).catch(() => {})
    await restWrite('dispatch_od_hold', 'POST', null, { id: hId, warehouse_id: WH, od_number: NOPE, hold_until: null, reason: 'QA61 dấu đầu vào', created_by: 'QA61', updated_at: nowIso() })
    const s2 = await ist()
    await restWrite('dispatch_od_hold', 'DELETE', `id=eq.${hId}`)
    const s3 = await ist()
    await restWrite('khvc_lines', 'POST', null, { id: kId, group_code: `${PREFIX}95`, do_no: NOPE, warehouse_code: QAWH.code, export_date: DAY, source: 'EXCEL', sync_status: 'ACTIVE', updated_at: nowIso() })
    const s4 = await ist()
    await restWrite('khvc_lines', 'DELETE', `id=eq.${kId}`).catch(() => {})
    await restWrite('erp_outbound_orders', 'DELETE', `id=eq.${eId}`).catch(() => {})
    const s5 = await ist()
    const seq = [s0, s1a, s1, s2, s3, s4, s5]
    const bad = await api(`/tms/dispatch/inputs-stamp?warehouse_id=${crypto.randomUUID()}`)
    const miss = await api('/tms/dispatch/inputs-stamp')
    check('10b4. Dấu đầu vào của kho ĐỔI ở mọi bước: thêm dòng ZSD02 · thêm cạnh phả hệ · thêm dấu hoãn · xoá dấu hoãn · thêm dòng KH xuất · xoá — phả hệ của kho này KHÔNG đổi dấu kho khác · kho lạ 404 · thiếu kho 400',
      seq.every(Boolean) && seq.every((s, i) => i === 0 || s !== seq[i - 1]) && !!o0 && o0 === o1 && bad.s === 404 && miss.s === 400,
      `dấu=${seq.map(s => s?.replace(/\d{4}-\d\d-\d\d \d\d:\d\d:/g, '') ?? 'null').join(' → ')} khoKhác=${o0 === o1 ? 'giữ' : `ĐỔI ${o0?.slice(-24)} → ${o1?.slice(-24)}`} lạ=${bad.s} thiếu=${miss.s}`)
  }
  const X3 = tripOfOd(B, OD[2])
  const pv = await api(`/tms/dispatch/plans/${B.id}/preview-move`, 'POST', { ids: [rowOf(B, OD[1]).id], to_trip_id: X3.id })
  const Bpv = await planOf(B.id)
  check('10c. Xem trước OD2 → xe OD3: 6 pallet · 2 điểm · 66,7 % · có cước — và KHÔNG ghi gì (xe OD3 vẫn 3 pallet)',
    pv.s === 200 && Number(pv.j?.data?.pallets) === 6 && pv.j?.data?.stops === 2 && Number(pv.j?.data?.load_pct) === 66.7 && pv.j?.data?.freight_estimated != null && Number(tripOfOd(Bpv, OD[2])?.pallets) === 3,
    `http=${pv.s} ${JSON.stringify(pv.j?.data ?? pv.j?.error)}`)
  const mn = await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'new' })
  B = mn.j?.data
  const TN = tripOfOd(B, OD[1])
  check('10d. Thả OD2 vào "Xe mới" → xe STT kế tiếp, MÁY chọn dòng xe QA61 + ĐVVT DA (chỉ DA có cước W1) · cước 200.000 × 3',
    mn.s === 200 && (B?.trips ?? []).length === 3 && TN?.detail?.vehicle_model?.sap_code === SAP && TN?.detail?.carrier?.code === DA.code && Number(TN?.detail?.freight?.base) === PRICE_DA * 3,
    `http=${mn.s} ${mn.j?.error?.message ?? ''} vm=${TN?.detail?.vehicle_model?.sap_code} co=${TN?.detail?.carrier?.code} base=${TN?.detail?.freight?.base}`)
  // 15/10 (user: "gỡ đơn ra khỏi xe 31 thì phải xoá cả xe — nó vẫn đang treo ở đó"): bản 25/09 ở đây KHOÁ hành vi cũ "xe trống không tự xoá"
  const mt = await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'trip', to_trip_id: tripOfOd(B, OD[0]).id, delta: true })
  B = await planOf(B.id)
  check('10e. Thả OD2 (đơn duy nhất của xe mới) về xe OD1 → 7 pallet · xe mới HẾT OD bị BỎ ngay — delta nêu removed_trip_ids, kế hoạch không còn xe trống',
    mt.s === 200 && (mt.j?.data?.removed_trip_ids ?? []).includes(TN?.id) && !(mt.j?.data?.trips ?? []).some(t => t.id === TN?.id) && Number(tripOfOd(B, OD[0])?.pallets) === 7
    && !(B?.trips ?? []).some(t => t.id === TN?.id) && B?.summary?.trips === 2 && (B?.summary?.empty_trips ?? 0) === 0,
    `http=${mt.s} ${mt.j?.error?.message ?? ''} removed=${(mt.j?.data?.removed_trip_ids ?? []).length} x1=${tripOfOd(B, OD[0])?.pallets} xeMớiCòn=${(B?.trips ?? []).some(t => t.id === TN?.id)} trips=${B?.summary?.trips} empty_n=${B?.summary?.empty_trips}`)
  // [10e2] Hoàn tác (Ctrl+Z) dựng lại xe đã bị bỏ: `to:'new'` + `restore` (bản chụp xe lúc chuyển) ⇒ đúng SỐ xe cũ khi số còn trống (không
  //        phải số kế tiếp như Xe mới) · dòng xe · ĐVVT · khoá; số đã có xe khác giữ ⇒ số khác; `restore` với to ≠ new ⇒ 400
  {
    const free = Math.max(0, ...(B?.trips ?? []).map(t => t.seq)) + 5
    const rs = { seq: free, vehicle_model_ids: TN?.vehicle_model_id ? [TN.vehicle_model_id] : [], transport_company_id: TN?.transport_company_id ?? null, locked: true, allow_mix_categories: null }
    const u1 = await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'new', restore: rs, delta: true })
    B = await planOf(B.id)
    const R1 = tripOfOd(B, OD[1]), held = tripOfOd(B, OD[2])?.seq
    await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'trip', to_trip_id: tripOfOd(B, OD[0]).id })
    B = await planOf(B.id)
    const u2 = await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'new', restore: { ...rs, seq: held, locked: false } })
    B = await planOf(B.id)
    const R2 = tripOfOd(B, OD[1])
    const bad = await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'pool', restore: rs })
    await mvB(B, { ids: [rowOf(B, OD[1]).id], to: 'trip', to_trip_id: tripOfOd(B, OD[0]).id })   // trả lại như [10e] cho các bước sau
    B = await planOf(B.id)
    check('10e2. Hoàn tác dựng lại xe đã bỏ (restore): đúng số xe cũ còn trống (không phải số kế tiếp) · dòng xe · ĐVVT · khoá — số đã có xe giữ ⇒ số khác, không trùng · restore với to ≠ new → 400 · trả về xe OD1 thì xe dựng lại lại bị bỏ',
      u1.s === 200 && R1?.seq === free && R1?.vehicle_model_id === (rs.vehicle_model_ids[0] ?? null) && R1?.transport_company_id === rs.transport_company_id && R1?.locked === true
      && u2.s === 200 && !!R2 && R2.seq !== held && R2.locked === false && bad.s === 400 && (B?.trips ?? []).length === 2 && Number(tripOfOd(B, OD[0])?.pallets) === 7,
      `u1=${u1.s} ${u1.j?.error?.message ?? ''} số=${R1?.seq}/${free} xe=${R1?.vehicle_model_id === (rs.vehicle_model_ids[0] ?? null)} đvvt=${R1?.transport_company_id === rs.transport_company_id} khoá=${R1?.locked} · u2=${u2.s} số=${R2?.seq} (giữ ${held}) khoá=${R2?.locked} · sai=${bad.s} · xe=${(B?.trips ?? []).length} x1=${tripOfOd(B, OD[0])?.pallets}`)
  }
  // xe trống chỉ còn là xe SÓT từ trước 15/10 (ghi thẳng) — cửa ✕ "Bỏ xe trống" vẫn phải bỏ được nó
  const legacy = crypto.randomUUID()
  await restWrite('dispatch_trip', 'POST', null, { id: legacy, plan_id: B.id, seq: 77, group_code: `${PREFIX}77`, stops: 0, status: 'DRAFT', updated_at: nowIso() })
  const dne = await api(`/tms/dispatch/trips/${tripOfOd(B, OD[0]).id}`, 'DELETE')
  const de = await api(`/tms/dispatch/trips/${legacy}`, 'DELETE')
  const dg = await api(`/tms/dispatch/trips/${TN.id}`, 'DELETE')
  check('10f. Bỏ xe còn OD → 409 TRIP_NOT_EMPTY · bỏ xe trống sót từ trước → 200 · xe đã bị bỏ → 404', dne.s === 409 && dne.j?.error?.code === 'TRIP_NOT_EMPTY' && de.s === 200 && dg.s === 404,
    `nonempty=${dne.s}/${dne.j?.error?.code} empty=${de.s} gone=${dg.s}`)
  const evDel = await restAll('outbound_events', `select=event_type,actor,detail&group_code=eq.${PREFIX}77&event_type=eq.PLAN_TRIP_DELETED`)
  check('10f1. Xoá xe trống ghi vết PLAN_TRIP_DELETED (ai · lúc nào · Số xe) — 19/10, xe không còn trên bàn nên vết đọc ở Lịch sử ngày', evDel.length === 1 && !!evDel[0]?.actor && (evDel[0]?.detail ?? '').includes(`${PREFIX}77`),
    `n=${evDel.length} actor=${evDel[0]?.actor} detail=${evDel[0]?.detail}`)
  B = await planOf(B.id)
  // [10f2] (15/10, "xe cùng tuyến còn nhận đơn không" — nhãn tiếp nhận trên bàn) `fit-check` hỏi ĐÚNG hàm luật của cửa thả cho từng cặp
  //        (dòng OD, xe), không ghi gì: kết luận phải TRÙNG lời xem trước của cửa thả (`preview-move.blocked`) trên cùng cặp; OD3 → xe OD1+OD2
  //        (7 + 3 = 10/9 pallet) không nhận, lý do vượt trần · xe lạ ⇒ không nhận + lý do · thân rỗng 400.
  //        `kind` (15/10 tối): chỉ vướng tải ⇒ 'full' (xe vẫn là xe của đơn, chỉ đầy) · xe lạ ⇒ 'off' · 'fit' đúng khi và chỉ khi nhận được
  {
    const X1f = tripOfOd(B, OD[0]), X3f = tripOfOd(B, OD[2])
    const pairs = [{ row_id: rowOf(B, OD[2]).id, trip_id: X1f.id }, { row_id: rowOf(B, OD[0]).id, trip_id: X3f.id }, { row_id: rowOf(B, OD[1]).id, trip_id: crypto.randomUUID() }]
    const fc = await api(`/tms/dispatch/plans/${B.id}/fit-check`, 'POST', { pairs })
    const pvA = await api(`/tms/dispatch/plans/${B.id}/preview-move`, 'POST', { ids: [pairs[0].row_id], to_trip_id: X1f.id })
    const pvB = await api(`/tms/dispatch/plans/${B.id}/preview-move`, 'POST', { ids: [pairs[1].row_id], to_trip_id: X3f.id })
    const fcBad = await api(`/tms/dispatch/plans/${B.id}/fit-check`, 'POST', { pairs: [] })
    const B2 = await planOf(B.id)
    const r = fc.j?.data?.results ?? []
    check('10f2. Xe còn nhận đơn (fit-check, chỉ đọc) TRÙNG lời xem trước của cửa thả trên cùng cặp · OD3 → xe OD1+OD2 (10/9 pallet) không nhận, lý do vượt trần, kind "full" · xe lạ ⇒ không nhận + lý do, kind "off" · kind "fit" ⟺ nhận · thân rỗng 400 · kế hoạch không đổi',
      fc.s === 200 && r.length === 3 && r[0].fits === false && /trần/.test(r[0].reason ?? '') && r[0].fits === (pvA.j?.data?.blocked == null)
      && r[1].fits === (pvB.j?.data?.blocked == null) && pvB.s === 200 && r[2].fits === false && !!r[2].reason && fcBad.s === 400 && B2?.updated_at === B?.updated_at
      && r[0].kind === 'full' && r[2].kind === 'off' && r.every(x => (x.kind === 'fit') === x.fits),
      `http=${fc.s} ${fc.j?.error?.message ?? ''} ${JSON.stringify(r.map(x => [x.fits, x.kind, (x.reason ?? '').slice(0, 60)]))} · xem trước A=${pvA.j?.data?.blocked ? 'chặn' : 'qua'} B=${pvB.j?.data?.blocked ? 'chặn' : 'qua'} · rỗng=${fcBad.s} · đổi=${B2?.updated_at !== B?.updated_at}`)
  }
  const X3g = tripOfOd(B, OD[2])
  const mo = await mvB(B, { ids: [rowOf(B, OD[2]).id], to: 'trip', to_trip_id: tripOfOd(B, OD[0]).id })
  B = await planOf(B.id)
  const TO = tripOfOd(B, OD[0])
  // 14/10 (user: "làm sai rule cần hiện popup và ngăn chặn — không chỉ số khách") — bản 25/09 ở đây KHOÁ hành vi cũ "cho thả, đánh dấu đỏ"
  check('10g. Thả làm xe VƯỢT TẢI (10/9 pallet > trần) → CHẶN 409 LOAD_EXCEEDED nêu % + trần · OD3 ở nguyên xe · xe OD1 vẫn 7 pallet',
    mo.s === 409 && mo.j?.error?.code === 'LOAD_EXCEEDED' && /quá trần/.test(mo.j?.error?.message ?? '') && tripOfOd(B, OD[2])?.id === X3g?.id && Number(TO?.pallets) === 7,
    `http=${mo.s} ${mo.j?.error?.code ?? ''} ${(mo.j?.error?.message ?? '').slice(0, 100)} od3Xe=${tripOfOd(B, OD[2])?.id === X3g?.id} x1=${TO?.pallets}`)
  for (const t of (B?.trips ?? []).filter(x => !x.ods.length)) await api(`/tms/dispatch/trips/${t.id}`, 'DELETE')
  // khoá CẢ HAI xe (OD1+OD2 · OD3) ⇒ mọi OD đều trên xe khoá
  const lk = await api(`/tms/dispatch/trips/${TO.id}`, 'PATCH', { locked: true })
  const lk3 = await api(`/tms/dispatch/trips/${X3g.id}`, 'PATCH', { locked: true })
  const ro = await api(`/tms/dispatch/plans/${B.id}/reoptimize`, 'POST', {})
  check('10h. Khoá xe → "Tối ưu lại" khi mọi OD đều trên xe khoá → 422 NOTHING_TO_OPTIMIZE (xe khoá không bị đụng)',
    lk.s === 200 && lk.j?.data?.locked === true && lk3.s === 200 && ro.s === 422 && ro.j?.error?.code === 'NOTHING_TO_OPTIMIZE', `lock=${lk.s}/${lk3.s} reopt=${ro.s}/${ro.j?.error?.code}`)
  await api(`/tms/dispatch/trips/${TO.id}`, 'PATCH', { locked: false })
  await api(`/tms/dispatch/trips/${X3g.id}`, 'PATCH', { locked: false })
  const ro2 = await api(`/tms/dispatch/plans/${B.id}/reoptimize`, 'POST', {})
  B = ro2.j?.data
  check('10i. Mở khoá → Tối ưu lại → máy ghép lại như lần đầu: OD1+OD2 một xe · OD3 xe khác · khung chờ rỗng',
    ro2.s === 200 && (B?.trips ?? []).length === 2 && tripOfOd(B, OD[0])?.id === tripOfOd(B, OD[1])?.id && tripOfOd(B, OD[2])?.id !== tripOfOd(B, OD[0])?.id && (B?.pool ?? []).length === 0,
    `http=${ro2.s} ${ro2.j?.error?.message ?? ''} trips=${B?.trips?.length} pool=${B?.pool?.length}`)
  // 12/10 (đóng vai 12/10: khoá #1 #2 rồi Tối ưu lại ⇒ xe mới #11…#18): xe làm lại nhả số, xe mới lấp chỗ trống ⇒ STT của kế hoạch
  // liền mạch 1..n (xe khoá giữ số). Bản cũ (max + 1) ở đây ra #1 #2 → sau lượt ghép #3 #4 ⇒ đỏ.
  {
    const lkA = tripOfOd(B, OD[2])
    await api(`/tms/dispatch/trips/${lkA.id}`, 'PATCH', { locked: true })
    const ro3 = await api(`/tms/dispatch/plans/${B.id}/reoptimize`, 'POST', {})
    B = ro3.j?.data ?? B
    const fresh = (B?.trips ?? []).find(t => t.id !== lkA.id)
    // số bị chiếm trên CẢ tiền tố (mọi nháp sống cùng kho × ngày + Kế hoạch xuất) trừ chính xe mới ⇒ xe mới phải là số trống NHỎ NHẤT
    const used = new Set([...(await restAll('dispatch_trip', `select=id,group_code&group_code=like.${PREFIX}*&status=neq.DISCARDED`)).filter(t => t.id !== fresh?.id),
      ...await restAll('khvc_lines', `select=group_code&group_code=like.${PREFIX}*`)].map(r => Number(r.group_code.slice(PREFIX.length))))
    let want = 1; while (used.has(want)) want++
    check('10i2. Khoá một xe rồi Tối ưu lại ⇒ xe mới lấy STT TRỐNG NHỎ NHẤT (xe khoá giữ số; không nhảy lên max+1)',
      ro3.s === 200 && (B?.trips ?? []).length === 2 && !!fresh && fresh.seq === want && tripOfOd(B, OD[2])?.id === lkA.id && tripOfOd(B, OD[2])?.seq === lkA.seq,
      `http=${ro3.s} mới=#${fresh?.seq} mong=#${want} khoá=#${lkA.seq}→#${tripOfOd(B, OD[2])?.seq}`)
    await api(`/tms/dispatch/trips/${lkA.id}`, 'PATCH', { locked: false })
  }
  const rr = await mvB(B, { ids: [rowOf(B, OD[2]).id], to: 'remove' })
  const sy = await api(`/tms/dispatch/plans/${B.id}/sync`)
  check('10j. Bỏ OD3 khỏi kế hoạch → không còn ở xe/khung chờ; /sync báo OD3 là OD MỚI chưa có trong kế hoạch (vẫn chưa điều)',
    rr.s === 200 && !rowOf(rr.j?.data, OD[2]) && sy.s === 200 && (sy.j?.data?.new_od_numbers ?? []).includes(OD[2]),
    `rm=${rr.s} sync=${sy.s} new=${JSON.stringify(sy.j?.data?.new_od_numbers ?? sy.j?.error)}`)
  const rf = await api(`/tms/dispatch/plans/${B.id}/refresh-pool`, 'POST', {})
  B = rf.j?.data
  // 28/09: trang tự gọi cửa này khi /sync báo OD mới; OD vừa nạp nằm trong params.fresh_ods ⇒ nhãn "Mới" ở Xem đơn + khung chờ
  check('10k. Nạp OD mới → OD3 vào KHUNG CHỜ (trip_id null) với 3 pallet + đứng trong fresh_ods (nhãn "Mới")', rf.s === 200 && rf.j?.data?.refreshed?.added >= 1 && rowOf(B, OD[2])?.trip_id === null && Number(rowOf(B, OD[2])?.pallets) === 3
    && (B?.params?.fresh_ods ?? []).includes(OD[2]),
    `http=${rf.s} ${JSON.stringify(rf.j?.data?.refreshed ?? rf.j?.error)} fresh=${JSON.stringify(B?.params?.fresh_ods ?? null)}`)
  const mNr = await mvB(B, { ids: [rowOf(B, OD[2]).id], to: 'new' })
  // 27/09 tối (user: "dữ liệu mới không có trong Đã điều thì mặc định là Điều") — OD mới về kéo thẳng lên xe được
  check('10k2. OD mới về (Nạp OD mới) mặc định ĐIỀU: kéo thẳng vào "Xe mới" → 200, OD3 lên xe mới, xe cũ giữ nguyên',
    mNr.s === 200 && !!tripOfOd(mNr.j?.data, OD[2]) && tripOfOd(mNr.j?.data, OD[0])?.id === tripOfOd(B, OD[0])?.id,
    `move=${mNr.s} ${mNr.j?.error?.code ?? ''} ${mNr.j?.error?.message ?? ''}`)
  B = mNr.j?.data
  await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { sap_dispatch_status: 'ASSIGNED', dvvt_raw: 'QA61 NHA XE', license_plate: '29C99999', updated_at: nowIso() })
  const sy2 = await api(`/tms/dispatch/plans/${B.id}/sync`)
  const fl3 = (sy2.j?.data?.flags ?? []).find(x => x.od_number === OD[2])
  check('10l. SAP ghi "Đã điều" cho OD3 SAU khi lập → /sync gắn cờ SAP_ASSIGNED nêu ĐVVT + biển số', fl3?.kind === 'SAP_ASSIGNED' && /QA61 NHA XE/.test(fl3?.info ?? '') && /29C99999/.test(fl3?.info ?? ''), `flag=${JSON.stringify(fl3 ?? null)}`)
  // 03/10 tối: cờ "SAP đã gắn xe" chỉ THAM CHIẾU — KHÔNG chặn Xác nhận nữa (người quyết bằng dấu Ngoài app); chặn chỉ với SAP SỬA / THAY / BỎ.
  // Giả lập SAP SỬA số lượng OD3 (khác bản chụp lúc lập) ⇒ cờ CHANGED ⇒ 409; rồi trả lại số cũ.
  await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { qty_base: PAL[2] * perPallet + 1, updated_at: nowIso() })
  const cfb = await api(`/tms/dispatch/plans/${B.id}/confirm`, 'POST', {})
  const khb = await restAll('khvc_lines', `select=id&group_code=like.${PREFIX}*`)
  check('10m. Xác nhận khi còn OD SAP ĐÃ SỬA (cờ CHANGED) → 409 OD_CHANGED_IN_SAP nêu OD, KHÔNG ghi dòng Kế hoạch xuất nào (cờ SAP gắn xe một mình không chặn — 03/10 tối)',
    cfb.s === 409 && cfb.j?.error?.code === 'OD_CHANGED_IN_SAP' && String(cfb.j?.error?.message ?? '').includes(OD[2]) && khb.length === 0, `http=${cfb.s} code=${cfb.j?.error?.code} kh=${khb.length}`)
  await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { qty_base: PAL[2] * perPallet, updated_at: nowIso() })
  // SO sửa ⇒ SAP thay OD3 bằng OD5 (cửa nạp ZSD02 ghi OBSOLETE + replaced_by_od — luật thuần có test đơn vị riêng)
  const OD5 = 'QA61OD5'
  await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { sap_dispatch_status: 'UNASSIGNED', sync_status: 'OBSOLETE', replaced_by_od: OD5, replaced_at: nowIso(), updated_at: nowIso() })
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: OD5, od_item: '10', material_code: FIX.MAT_POOL, qty_base: 2 * perPallet,
    ship_to_code: SHIP[2], ship_to_name: 'QA61 NPP 3', ward_code: W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  const sy3 = await api(`/tms/dispatch/plans/${B.id}/sync`)
  const fl3b = (sy3.j?.data?.flags ?? []).find(x => x.od_number === OD[2])
  const tripOf3 = tripOfOd(B, OD[2])?.id
  const rp = await api(`/tms/dispatch/plans/${B.id}/replace-od`, 'POST', { od_number: OD[2] })
  B = rp.j?.data ?? B // thất bại thì giữ kế hoạch cũ — đừng để một phép đỏ giết cả gói (02/10: "reading 'id'")
  check('10n. OD bị SAP thay → cờ REPLACED chỉ OD mới; "Thay bằng OD mới" → OD5 nằm ĐÚNG xe của OD3 với 2 pallet, OD3 rời kế hoạch',
    fl3b?.kind === 'REPLACED' && fl3b?.replaced_by === OD5 && rp.s === 200 && tripOfOd(B, OD5)?.id === tripOf3 && Number(rowOf(B, OD5)?.pallets) === 2 && !rowOf(B, OD[2]),
    `flag=${JSON.stringify(fl3b ?? null)} http=${rp.s} ${rp.j?.error?.message ?? ''} same_trip=${tripOfOd(B, OD5)?.id === tripOf3}`)
  const rpAgain = await api(`/tms/dispatch/plans/${B.id}/replace-od`, 'POST', { od_number: OD[0] })
  const mBad = await mvB(B, { ids: [], to: 'pool' })
  const mBad2 = await api('/tms/dispatch/plans/undefined/move', 'POST', { ids: [crypto.randomUUID()], to: 'pool' })
  const mBad3 = await mvB(B, { ids: [crypto.randomUUID()], to: 'pool' })
  check('10o. Đầu vào sai: thay OD chưa bị thay → 422 NOT_REPLACED · ids rỗng → 400 · id kế hoạch rác → 400 · dòng không thuộc kế hoạch → 404',
    rpAgain.s === 422 && rpAgain.j?.error?.code === 'NOT_REPLACED' && mBad.s === 400 && mBad2.s === 400 && mBad3.s === 404,
    `rp=${rpAgain.s}/${rpAgain.j?.error?.code} empty=${mBad.s} junkplan=${mBad2.s} foreign=${mBad3.s}`)
  // LŨY TIẾN lúc LẬP: OD đã post ở SAP vẫn vào + OD ngày giao trước gộp vào (05/10 khuya: không "trễ n ngày" — ngày giao chỉ hiển thị)
  await cleanupTrips()
  await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[0]}`, { mat_doc: 'QA61MATDOC', updated_at: nowIso() })
  const OD6 = 'QA61OD6', LATE = farDay('2027-03-14')
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: OD6, od_item: '10', material_code: FIX.MAT_POOL, qty_base: perPallet,
    ship_to_code: SHIP[1], ship_to_name: 'QA61 NPP 2', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: LATE, flow: 'SALE',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  // OD TRẢ VỀ: không phải việc của xe — /sync KHÔNG được đếm nó là "OD mới" (Preview 25/09: báo "12 OD mới" ngay sau khi vừa lập,
  // đúng 12 OD RETURN của Ba Vì). 05/10 khuya bỏ ngày giao ⇒ không còn "đúng ngày" để hiện ở "không lên xe": đơn trả về không vào kế hoạch
  const OD7 = 'QA61OD7'
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: OD7, od_item: '10', material_code: FIX.MAT_POOL, qty_base: perPallet,
    ship_to_code: SHIP[0], ship_to_name: 'QA61 NPP 1', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'RETURN',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  const pl2 = await mkPlan(PLAN_BODY)
  const P2 = pl2.j?.data
  const sy4 = await api(`/tms/dispatch/plans/${P2?.id}/sync`)
  check('10q. OD trả về (RETURN) KHÔNG vào kế hoạch (không khung chờ / xe / "không lên xe") và /sync KHÔNG báo nó là OD mới (0 OD mới ngay sau khi lập)',
    pl2.s === 201 && !rowOf(P2, OD7) && !(P2?.unplanned ?? []).some(u => u.od_number === OD7) && sy4.s === 200 && !(sy4.j?.data?.new_od_numbers ?? []).includes(OD7) && sy4.j?.data?.new_ods === 0,
    `unplanned=${(P2?.unplanned ?? []).map(u => u.od_number).join(',')} sync=${sy4.s} new=${JSON.stringify(sy4.j?.data?.new_od_numbers ?? sy4.j?.error)}`)
  const ex1 = (P2?.params?.excluded ?? []).find(x => x.od_number === OD[0])
  const r6 = rowOf(P2, OD6)
  const fl1 = (sy4.j?.data?.flags ?? []).find(f => f.od_number === OD[0])
  // 03/10 tối (user: "dựa theo SAP sẽ rối loạn — lấy theo lịch sử của app và dấu tay"): OD đã post ở SAP KHÔNG bị loại nữa — vào đợt
  // ghép như thường, /sync cắm cờ SHIPPED làm THAM CHIẾU; người quyết bằng dấu Ngoài app. Bản 25/09 loại nó sang "đã bỏ ra".
  // 05/10 khuya: ngày giao SAP chỉ để hiển thị — không "trễ n ngày" (user: "trong đó không có ngày giao đáng tin cậy")
  check('10p. Lập kế hoạch: OD đã post ở SAP VẪN vào (không nằm "đã bỏ ra"), /sync cắm cờ SHIPPED tham chiếu · OD ngày giao 14/03 lên xe, dòng mang ngày giao SAP để hiển thị',
    pl2.s === 201 && !!rowOf(P2, OD[0]) && !ex1 && fl1?.kind === 'SHIPPED' && !!r6?.trip_id && r6?.delivery_date === LATE,
    `http=${pl2.s} ${pl2.j?.error?.message ?? ''} od1=${!!rowOf(P2, OD[0])} ex=${JSON.stringify(ex1 ?? null)} flag=${fl1?.kind} od6=${JSON.stringify({ t: r6?.trip_id != null, dd: r6?.delivery_date })}`)
  // 29/09 (Ba Vì thật: 17 OD "SAP đã sửa" oan): dòng CHIẾT KHẤU (mã 9100000xx) của OD TỒN ĐỌNG không vào bản chụp (không lên xe
  // được) ⇒ /sync cũng phải bỏ nó khi so — dòng đó có sẵn trong ZSD02 từ trước, SAP không sửa gì
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: OD6, od_item: '20', material_code: '910000060', qty_base: 1,
    ship_to_code: SHIP[1], ship_to_name: 'QA61 NPP 2', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: LATE, flow: 'DISCOUNT',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  const sy5 = await api(`/tms/dispatch/plans/${P2?.id}/sync`)
  const fl6 = (sy5.j?.data?.flags ?? []).find(f => f.od_number === OD6)
  check('10p2. OD tồn đọng có thêm dòng CHIẾT KHẤU (không lên xe) trong ZSD02 → /sync KHÔNG gắn cờ "SAP đã sửa" (bản chụp và phép so cùng một luật dòng)',
    sy5.s === 200 && !fl6, `sync=${sy5.s} flag=${JSON.stringify(fl6 ?? null)}`)
  // 30/09 (user: "170 đơn đi đâu mất, sao không nằm trong Đã điều"): OD TỒN ĐỌNG đã đi không nằm trong params.excluded (2.000 dòng
  // lịch sử) nhưng phải xem được qua GET /backlog — kèm ngày giao + khách; OD tồn đọng ĐANG trên xe (OD6) thì không nằm đó
  const OD9 = 'QA61OD9'
  await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: OD9, od_item: '10', material_code: FIX.MAT_POOL, qty_base: perPallet,
    ship_to_code: SHIP[0], ship_to_name: 'QA61 NPP 1', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: LATE, flow: 'SALE', mat_doc: 'QA61MD9',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  // 03/10 tối: OD9 đã post KHÔNG còn là "tồn đọng đã đi" — nó là đơn mới của khung chờ (cờ SHIPPED tham chiếu); /backlog chỉ còn đơn
  // đã ở Kế hoạch xuất / DO tạo lại — kiểm bằng một dòng Kế hoạch xuất thật cho OD9
  const rf9 = await api(`/tms/dispatch/plans/${P2?.id}/refresh-pool`, 'POST', {})
  const sy9 = await api(`/tms/dispatch/plans/${P2?.id}/sync`)
  const fl9 = (sy9.j?.data?.flags ?? []).find(f => f.od_number === OD9)
  check('10p4. OD tồn đọng ĐÃ POST ở SAP → nạp OD mới đưa vào khung chờ (không loại), /sync cờ SHIPPED tham chiếu · id rác /backlog → 400',
    rf9.s === 200 && !!rowOf(rf9.j?.data, OD9) && fl9?.kind === 'SHIPPED' && (await api('/tms/dispatch/plans/xx/backlog')).s === 400,
    `refresh=${rf9.s} ${rf9.j?.error?.message ?? ''} od9=${!!rowOf(rf9.j?.data, OD9)} flag=${fl9?.kind}`)
  await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${P2?.id}&od_number=eq.${OD9}`).catch(() => {})
  await restWrite('khvc_lines', 'POST', null, { id: crypto.randomUUID(), group_code: `${PREFIX}99`, do_no: OD9, warehouse_code: QAWH.code, export_date: LATE, source: 'EXCEL', sync_status: 'ACTIVE', updated_at: nowIso() })
  const bl = await api(`/tms/dispatch/plans/${P2?.id}/backlog`)
  const bl9 = (bl.j?.data?.excluded ?? []).find(x => x.od_number === OD9)
  check('10p5. GET /backlog: OD tồn đọng ĐÃ Ở Kế hoạch xuất (không trong kế hoạch này) hiện với kind IN_PLAN + ngày giao + khách · OD trên xe (OD6) và OD đúng ngày (OD1) KHÔNG nằm trong đó',
    bl.s === 200 && bl9?.kind === 'IN_PLAN' && bl9?.d?.delivery_date === LATE && bl9?.d?.ship_to_name === 'QA61 NPP 1'
    && !(bl.j?.data?.excluded ?? []).some(x => x.od_number === OD6 || x.od_number === OD[0]),
    `http=${bl.s} ${bl.j?.error?.message ?? ''} od9=${JSON.stringify(bl9 ?? null)?.slice(0, 200)} n=${(bl.j?.data?.excluded ?? []).length}`)
  await restWrite('khvc_lines', 'DELETE', `group_code=eq.${PREFIX}99`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${OD9}`).catch(() => {})
  // 05/10 (user chốt: trạng thái chỉ là Đã đi · chưa đi Trung chuyển / Bán hàng · Không liên quan · Không điều…): BỎ cửa sổ 14 ngày —
  // đơn ngày giao 01/02 chưa đi vẫn là việc của bàn; dấu hẹn tới ngày đã qua (20/02, quá 14 ngày) hết hiệu lực ⇒ đơn VÀO kèm số ngày trễ.
  // (29/09–04/10 phép này kiểm ngược lại: hẹn quá 14 ngày là "lịch sử", không vào.)
  // 05/10 khuya (user: "gỡ luật, dữ liệu trong zsd02 mặc kệ nó, trong đó không có ngày giao đáng tin cậy. USER sẽ là người chọn"):
  // NGÀY GIAO KHÔNG QUYẾT ĐƠN VÀO / RA — đơn ghi ngày giao SAU ngày lập (Ba Vì thật: 9 STO ghi năm 2040) cũng vào tab Điều; tab Đã điều
  // của ngày lập = đơn có NGÀY XUẤT (Kế hoạch xuất) = ngày lập, không theo ngày giao SAP. Bản cũ: ODFUT vắng mặt ở mọi tab tới 2040,
  // ODKX (ngày giao 14/03, xuất 16/03) không hiện ở Đã điều ngày 16/03, ODKY (ngày giao 16/03, xuất 10/03) hiện nhầm ở đó.
  const OLD_DD = '2027-02-01', OD_H1 = 'QA61ODH1', OD_H2 = 'QA61ODH2', OD_FUT = 'QA61ODFUT', OD_KX = 'QA61ODKX', OD_KY = 'QA61ODKY'
  for (const [od, ship, dd] of [[OD_H1, SHIP[0], OLD_DD], [OD_H2, SHIP[1], OLD_DD], [OD_FUT, SHIP[0], '2040-10-03'], [OD_KX, SHIP[1], LATE], [OD_KY, SHIP[1], DAY]]) await restWrite('erp_outbound_orders', 'POST', null, {
    id: crypto.randomUUID(), od_number: od, od_item: '10', material_code: FIX.MAT_POOL, qty_base: perPallet,
    ship_to_code: ship, ship_to_name: 'QA61 NPP', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: dd, flow: 'SALE',
    source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
  })
  await cleanupTrips()   // bỏ kế hoạch P2 (OD6/OD7 về sổ) — dấu hoãn QA ghi SAU vì cleanupTrips xoá dấu QA61*
  await restWrite('khvc_lines', 'POST', null, { id: crypto.randomUUID(), group_code: `${PREFIX}97`, do_no: OD_KX, warehouse_code: QAWH.code, export_date: DAY, source: 'EXCEL', sync_status: 'ACTIVE', updated_at: nowIso() })
  await restWrite('khvc_lines', 'POST', null, { id: crypto.randomUUID(), group_code: `${PREFIX}96`, do_no: OD_KY, warehouse_code: QAWH.code, export_date: '2027-03-10', source: 'EXCEL', sync_status: 'ACTIVE', updated_at: nowIso() })
  await restWrite('dispatch_od_hold', 'POST', null, { id: crypto.randomUUID(), warehouse_id: WH, od_number: OD_H1, hold_until: '2027-02-20', reason: 'QA61 hẹn quá 14 ngày', created_by: 'QA61', updated_at: nowIso() })
  await restWrite('dispatch_od_hold', 'POST', null, { id: crypto.randomUUID(), warehouse_id: WH, od_number: OD_H2, hold_until: '2027-03-10', reason: 'QA61 hẹn trong cửa sổ', created_by: 'QA61', updated_at: nowIso() })
  const pl3 = await mkPlan(PLAN_BODY)
  const P3 = pl3.j?.data
  check('10p3. KHÔNG CÒN CỬA SỔ 14 NGÀY: OD ngày giao 01/02 có dấu hẹn 20/02 (đã qua, quá 14 ngày trước ngày lập) ⇒ VÀO kế hoạch · hẹn 10/03 ⇒ vào',
    pl3.s === 201 && !!rowOf(P3, OD_H1) && !!rowOf(P3, OD_H2),
    `http=${pl3.s} ${pl3.j?.error?.message ?? ''} h1=${!!rowOf(P3, OD_H1)} h2=${!!rowOf(P3, OD_H2)}`)
  const exP3 = P3?.params?.excluded ?? []
  const blP3 = await api(`/tms/dispatch/plans/${P3?.id}/backlog`)
  const blOds = (blP3.j?.data?.excluded ?? []).map(x => x.od_number)
  check('10p6. NGÀY GIAO KHÔNG QUYẾT (05/10 khuya): OD ghi ngày giao 03/10/2040 (sau ngày lập) VÀO tab Điều · Đã điều theo NGÀY XUẤT: OD ngày giao 14/03 xuất 16/03 hiện IN_PLAN ở kế hoạch 16/03, OD ngày giao 16/03 xuất 10/03 KHÔNG hiện mà nằm ở "Xem cả đơn đã điều ngày khác"',
    pl3.s === 201 && !!rowOf(P3, OD_FUT) && exP3.some(x => x.od_number === OD_KX && x.kind === 'IN_PLAN') && !exP3.some(x => x.od_number === OD_KY) && !rowOf(P3, OD_KY)
    && blP3.s === 200 && blOds.includes(OD_KY) && !blOds.includes(OD_KX),
    `fut=${!!rowOf(P3, OD_FUT)} kx=${JSON.stringify(exP3.find(x => x.od_number === OD_KX) ?? null)?.slice(0, 120)} ky=${exP3.some(x => x.od_number === OD_KY)}/${!!rowOf(P3, OD_KY)} backlog=${blP3.s} ${blOds.filter(o => o.startsWith('QA61')).join(',')}`)
  await restWrite('khvc_lines', 'DELETE', `group_code=in.(${PREFIX}97,${PREFIX}96)`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(${OD_H1},${OD_H2},${OD_FUT},${OD_KX},${OD_KY})`).catch(() => {})

  // ── [11] SỐ KHÁCH TRÊN MỘT XE THEO DÒNG XE + MỞ LẠI (29/09 — user: "bỏ loại xe, chọn dòng xe luôn") ────────────
  // Không còn kiểu đi Pallet / Xá. "Xe pallet chỉ một khách" = `max_drops = 1` khai ở CHÍNH dòng xe (Cài đặt TMS → Mã dòng xe);
  // hai khách cùng phường được vào cùng một dòng xe thì ghép hay không do trần đó quyết.
  await cleanupTrips()
  await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[0]}`, { mat_doc: null, updated_at: nowIso() })
  const cust1 = (await restAll('Customer', `select=id,dispatch_separate&ship_to_code=eq.${SHIP[0]}`))[0]
  const cOld = await api(`/masterdata/customers/${cust1.id}`, 'PUT', { load_mode: 'PALLET', load_mode_by_category: { [MAT_CAT]: 'PALLET' } })
  const cOldRow = (await restAll('Customer', `select=load_mode,load_mode_by_category&id=eq.${cust1.id}`))[0]
  const bOld = await api('/masterdata/customers/bulk', 'PATCH', { ids: [cust1.id], patch: { load_mode: 'PALLET' } })
  check('11a. Kiểu đi Pallet / Xá KHÔNG còn là cấu hình: form gửi load_mode bị bỏ qua (200, cột giữ mặc định) · hàng loạt → 400 nêu tên trường',
    cOld.s === 200 && cOldRow?.load_mode === 'LOOSE' && !Object.keys(cOldRow?.load_mode_by_category ?? {}).length && bOld.s === 400 && /load_mode/.test(bOld.j?.error?.message ?? ''),
    `put=${cOld.s} row=${JSON.stringify(cOldRow)} bulk=${bOld.s} ${bOld.j?.error?.message ?? ''}`)
  const d1 = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_drops: 1 })
  const p11 = await mkPlan(PLAN_BODY)
  const P11 = p11.j?.data
  check('11b. Dòng xe QA khai max_drops = 1 ⇒ OD1 và OD2 (cùng phường, khác khách, cùng dòng xe) đi HAI xe, mỗi xe một khách',
    d1.s === 200 && p11.s === 201 && !!tripOfOd(P11, OD[0]) && !!tripOfOd(P11, OD[1]) && tripOfOd(P11, OD[0])?.id !== tripOfOd(P11, OD[1])?.id
    && (P11?.trips ?? []).every(t => new Set(t.ods.map(o => o.ship_to_code)).size <= 1),
    `drops=${d1.s} http=${p11.s} ${p11.j?.error?.message ?? ''} trips=${(P11?.trips ?? []).map(t => [...new Set(t.ods.map(o => o.ship_to_code))].join('+')).join(' ')}`)
  const X11 = tripOfOd(P11, OD[0])
  const mv11 = await api(`/tms/dispatch/plans/${P11.id}/move`, 'POST', { ids: [rowOf(P11, OD[1]).id], to: 'trip', to_trip_id: X11.id })
  const X11b = tripOfOd(await planOf(P11.id), OD[1])
  // 14/10 (user: "nếu vượt thì chặn luôn và có popup") — trước đó [11c] khoá hành vi CŨ "cho thả, chỉ cảnh báo xám" (C80)
  check('11c. Người kéo khách thứ hai lên xe có dòng xe max_drops = 1 ⇒ CHẶN 409 DROPS_EXCEEDED nêu dòng xe + chỗ khai · OD2 ở nguyên xe của nó',
    mv11.s === 409 && mv11.j?.error?.code === 'DROPS_EXCEEDED' && /chỉ nhận 1 khách.*Điểm giao tối đa/.test(mv11.j?.error?.message ?? '') && !!X11b && X11b.id !== X11.id,
    `http=${mv11.s} ${mv11.j?.error?.code ?? ''} ${(mv11.j?.error?.message ?? '').slice(0, 120)} od2Xe=${X11b?.id?.slice(0, 6)} x11=${X11.id.slice(0, 6)}`)
  const oldMode = await api(`/tms/dispatch/plans/${P11.id}/ods`, 'PATCH', { ids: [rowOf(P11, OD[0]).id], load_mode: 'LOOSE' })
  const oldFlip = await api(`/tms/dispatch/trips/${X11.id}`, 'PATCH', { load_mode: 'LOOSE' })
  check('11d. Cửa đổi kiểu đi cũ: route /ods không còn (404) · PATCH xe với load_mode không đổi gì (200, không 5xx)',
    oldMode.s === 404 && oldFlip.s === 200 && !oldFlip.j?.data?.load_mode, `ods=${oldMode.s} trip=${oldFlip.s} mode=${oldFlip.j?.data?.load_mode ?? 'null'}`)
  await cleanupTrips()
  // 02/10 (user: "dòng xe muốn được ghép phải khai, không khai thì cảnh báo"): gỡ max_drops ⇒ dòng xe CHƯA KHAI = 1 ⇒ vẫn hai xe, và
  // config_gaps.no_drops nêu tên dòng xe; khai lại 3 ⇒ chung xe
  const dNull = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_drops: null })
  const p11e = await mkPlan(PLAN_BODY)
  const gaps11 = p11e.j?.data?.params?.config_gaps?.no_drops
  await cleanupTrips()
  const d3 = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { max_drops: 3 })
  const p11e2 = await mkPlan(PLAN_BODY)
  check('11e. Gỡ max_drops của dòng xe ⇒ CHƯA KHAI = 1: OD1 và OD2 vẫn HAI xe + Khai thiếu nêu tên dòng xe · khai lại 3 ⇒ chung MỘT xe (7/9 pallet)',
    dNull.s === 200 && p11e.s === 201 && tripOfOd(p11e.j?.data, OD[0])?.id !== tripOfOd(p11e.j?.data, OD[1])?.id && (gaps11?.models ?? []).includes('QA61 Xe 9 Pallet')
    && d3.s === 200 && p11e2.s === 201 && tripOfOd(p11e2.j?.data, OD[0])?.id === tripOfOd(p11e2.j?.data, OD[1])?.id && !(p11e2.j?.data?.params?.config_gaps?.no_drops?.models ?? []).includes('QA61 Xe 9 Pallet'),
    `drops=${dNull.s} http=${p11e.s} trips=${(p11e.j?.data?.trips ?? []).map(t => t.ods.map(o => o.od_number).join('+')).join(' | ')} gaps=${JSON.stringify(gaps11)} re=${d3.s}/${p11e2.s} same=${tripOfOd(p11e2.j?.data, OD[0])?.id === tripOfOd(p11e2.j?.data, OD[1])?.id}`)
  const ro11 = await api(`/tms/dispatch/plans/${p11e2.j?.data?.id}/reopen`, 'POST', {})   // p11e đã bị cleanupTrips dọn ở [11e]
  check('11f. Mở lại khi chưa xe nào vào Kế hoạch xuất → 422 NOTHING_TO_REOPEN', ro11.s === 422 && ro11.j?.error?.code === 'NOTHING_TO_REOPEN', `http=${ro11.s} code=${ro11.j?.error?.code}`)

  // Mở lại: xác nhận ⇒ mở lại ⇒ dòng Kế hoạch xuất gỡ, xe về nháp, chuyến bên Xuất GIỮ id ⇒ xác nhận lại ⇒ cùng Số xe sống lại
  await cleanupTrips()
  await api(`/tms/transport-companies/${HA.id}`, 'PUT', { tender_required: false })
  const pR = await mkPlan(PLAN_BODY)
  const cR = await api(`/tms/dispatch/plans/${pR.j?.data?.id}/confirm`, 'POST', {})
  let PR = await planOf(pR.j?.data?.id)
  const gcR = (PR?.trips ?? []).map(t => t.group_code)
  const gdoBefore = await restAll('GroupDeliveryOrder', `select=id,group_code&group_code=like.${PREFIX}*`)
  // chuyến của xe đầu ĐANG XUẤT ⇒ 23/10 (user chốt "Sửa = bản nháp, có Lưu, lưu xong mới tính kế hoạch mới; Khôi phục"): MỞ KHOÁ cả kế hoạch
  // KHÔNG đụng Kế hoạch xuất / bên Xuất (bản 17/10: hỏi một lần rồi rút cả xe đang xuất — chuyến ngừng + việc PLAN_PULLED) — mọi xe về nháp,
  // dòng KH xuất còn đủ, chuyến không ngừng, không việc nào; Lưu khi không đổi gì ⇒ chỉ khoá lại (kể cả xe đang xuất), chuyến giữ nguyên id
  const busyGc = gcR[0]
  await restWrite('GroupDeliveryOrder', 'PATCH', `group_code=eq.${busyGc}`, { status: 'IN_PROGRESS', updated_at: nowIso() })
  const khBefore = await restAll('khvc_lines', `select=group_code&group_code=like.${PREFIX}*`)
  const rop = await api(`/tms/dispatch/plans/${PR.id}/reopen`, 'POST', {})
  PR = await planOf(PR.id)
  const khAfter = await restAll('khvc_lines', `select=group_code&group_code=like.${PREFIX}*`)
  const busyG = (await restAll('GroupDeliveryOrder', `select=id,status,plan_dropped&group_code=eq.${busyGc}`))[0]
  const busyTask = busyG ? (await restAll('reconcile_tasks', `select=status&gdo_id=eq.${busyG.id}&change_type=eq.PLAN_PULLED`)) : []
  const edit11 = (await restAll('dispatch_plan_edit', `select=plan_id&plan_id=eq.${PR.id}`)).length
  check('11g. MỞ KHOÁ cả kế hoạch có xe ĐANG XUẤT → 200, mọi xe NHÁP, dòng KH xuất GIỮ NGUYÊN, chuyến đang xuất không ngừng, không việc PLAN_PULLED, có bản đã lưu',
    cR.s === 200 && rop.s === 200 && rop.j?.data?.reopened?.trips === gcR.length && (PR?.trips ?? []).every(t => t.status === 'DRAFT')
    && khAfter.length === khBefore.length && khAfter.length > 0 && busyG?.plan_dropped === false && busyG?.status === 'IN_PROGRESS' && busyTask.length === 0 && edit11 === 1,
    `cf=${cR.s} mở=${rop.s} ${rop.j?.error?.code ?? ''} xe=${(PR?.trips ?? []).map(t => t.status).join(',')} kh=${khBefore.length}→${khAfter.length} gdo=${busyG?.plan_dropped}/${busyG?.status} việc=${busyTask.length} bản=${edit11}`)
  const cR2 = await api(`/tms/dispatch/plans/${PR.id}/confirm`, 'POST', {})
  PR = await planOf(PR.id)
  const gdoAfter = await restAll('GroupDeliveryOrder', `select=id,group_code,plan_dropped&group_code=like.${PREFIX}*`)
  const sameIds = gdoBefore.every(g => gdoAfter.some(a => a.id === g.id && a.group_code === g.group_code))
  const edit11b = (await restAll('dispatch_plan_edit', `select=plan_id&plan_id=eq.${PR.id}`)).length
  check('11h. LƯU khi không đổi gì → 200, unchanged = mọi xe (kể cả xe ĐANG XUẤT — không bị chặn vì không ghi gì), mọi xe CONFIRMED, chuyến bên Xuất GIỮ NGUYÊN id, bản đã lưu xoá',
    cR2.s === 200 && cR2.j?.data?.unchanged === gcR.length && (cR2.j?.data?.group_codes ?? []).length === 0 && PR?.status === 'CONFIRMED' && (PR?.trips ?? []).every(t => t.status === 'CONFIRMED')
    && sameIds && gdoAfter.length === gdoBefore.length && gdoAfter.every(g => g.plan_dropped === false) && edit11b === 0,
    `http=${cR2.s} ${cR2.j?.error?.message ?? ''} unchanged=${cR2.j?.data?.unchanged} ghi=${(cR2.j?.data?.group_codes ?? []).length} plan=${PR?.status} gdo ${gdoBefore.length}→${gdoAfter.length} same=${sameIds} bản=${edit11b}`)
  if (busyG) await restWrite('reconcile_tasks', 'DELETE', `gdo_id=eq.${busyG.id}`).catch(() => {})
  // ── [11j] (19/10, user: "đổi ngày dễ như bên Kế hoạch xuất — giữ Số xe, xe đã đặt khung giờ vẫn cho đổi") ĐỔI NGÀY CẢ XE trên bàn:
  // xe đã chốt (chuyến chưa bắt đầu — xe busyGc đang IN_PROGRESS phải bị CHỪA) sang DAY3 GIỮ Số xe ⇒ KH xuất đổi ngày xuất, chuyến + lệnh VC
  // đổi ngày theo, kế hoạch đích TỰ LẬP ở trạng thái đã xác nhận, vết PLAN_DATE_CHANGED (ai · lúc nào); dời về DAY ⇒ về lại kế hoạch cũ ──
  {
    const tM = (PR?.trips ?? []).find(t => t.group_code !== busyGc && t.status === 'CONFIRMED')
    const tBusy = (PR?.trips ?? []).find(t => t.group_code === busyGc)
    const mvBusy = tBusy ? await api(`/tms/dispatch/plans/${PR.id}/move-date`, 'POST', { trip_ids: [tBusy.id], new_date: DAY3 }) : { s: 0, j: {} }
    const mv = tM ? await api(`/tms/dispatch/plans/${PR.id}/move-date`, 'POST', { trip_ids: [tM.id], new_date: DAY3, reason: 'QA61 khách hẹn lại' }) : { s: 0, j: {} }
    const M = mv.j?.data?.moved
    const khM = tM ? await restAll('khvc_lines', `select=export_date&group_code=eq.${tM.group_code}`) : []
    const gM = tM ? (await restAll('GroupDeliveryOrder', `select=delivery_date,plan_dropped&group_code=eq.${tM.group_code}`))[0] : null
    const oM = tM ? (await restAll('TmsOrder', `select=date,plan_dropped&order_code=eq.${tM.group_code}`))[0] : null
    const PT = M?.target_plan_id ? await planOf(M.target_plan_id) : null
    const evM = tM ? await restAll('outbound_events', `select=event_type,actor,detail&group_code=eq.${tM.group_code}&event_type=eq.PLAN_DATE_CHANGED`) : []
    const back = tM && M?.target_plan_id ? await api(`/tms/dispatch/plans/${M.target_plan_id}/move-date`, 'POST', { trip_ids: [tM.id], new_date: DAY }) : { s: 0, j: {} }
    PR = await planOf(PR.id)
    check('11j. Đổi ngày CẢ XE (19/10): xe đang xuất bị chừa 409 · xe chưa bắt đầu sang ngày khác GIỮ Số xe → 200, KH xuất / chuyến / lệnh VC đổi ngày, kế hoạch đích tự lập CONFIRMED, vết PLAN_DATE_CHANGED có người làm; dời về ⇒ về kế hoạch cũ',
      mvBusy.s === 409 && mvBusy.j?.error?.code === 'ALL_BLOCKED'
      && mv.s === 200 && M?.trips === 1 && M?.target_created === true && M?.target_status === 'CONFIRMED'
      && khM.length > 0 && khM.every(l => String(l.export_date).slice(0, 10) === DAY3) && String(gM?.delivery_date ?? '').slice(0, 10) === DAY3 && gM?.plan_dropped === false
      && String(oM?.date ?? '').slice(0, 10) === DAY3 && (PT?.trips ?? []).some(t => t.id === tM.id && t.group_code === tM.group_code && t.status === 'CONFIRMED')
      && evM.length >= 1 && !!evM[0]?.actor && back.s === 200 && (PR?.trips ?? []).some(t => t.id === tM?.id && t.status === 'CONFIRMED') && PR?.status === 'CONFIRMED',
      `busy=${mvBusy.s}/${mvBusy.j?.error?.code} · http=${mv.s} ${mv.j?.error?.message ?? ''} moved=${JSON.stringify(M ?? {}).slice(0, 160)} kh=${khM.map(l => l.export_date).join(',')} gdo=${gM?.delivery_date}/${gM?.plan_dropped} tms=${oM?.date} đích=${(PT?.trips ?? []).length} xe ev=${evM.length} về=${back.s} plan=${PR?.status}`)
  }
  // ── [11k] RÀ CHUỖI ĐIỀU VẬN (24/10, user: "dữ liệu không bị mắc ở chỗ này chỗ kia"): chuyến đã BẮT ĐẦU rồi Tạm dừng không dời ngày được
  //    (giữ cửa xuất / việc kho) · Thử lại dội xuống chuyến Xuất kho + lệnh VC (resync-outbound) chạy lại được · đổi ĐVVT trên xe đã chốt ⇒
  //    biển số / tài xế của ĐVVT cũ bị xoá, vết TMS_PLAN_REBOOK (user chốt "không cần ĐVVT phản hồi") ──
  {
    const tK = (PR?.trips ?? []).find(t => t.group_code !== busyGc && t.status === 'CONFIRMED')
    let paused = { s: 0, j: {} }, rs = { s: 0, j: {} }, sw = { s: 0, j: {} }, vsAfter = null, ev = []
    if (tK) {
      const gK = (await restAll('GroupDeliveryOrder', `select=id,status&group_code=eq.${tK.group_code}`))[0]
      if (gK) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gK.id}`, { status: 'PAUSED', updated_at: nowIso() })
      paused = await api(`/tms/dispatch/plans/${PR.id}/move-date`, 'POST', { trip_ids: [tK.id], new_date: DAY3 })
      if (gK) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gK.id}`, { status: gK.status, updated_at: nowIso() })
      rs = await api(`/tms/dispatch/plans/${PR.id}/resync-outbound`, 'POST', {})
      const oK = (await restAll('TmsOrder', `select=id&order_code=eq.${tK.group_code}`))[0]
      const vs = oK ? (await restAll('TmsVehicleSlot', `select=id&order_id=eq.${oK.id}`))[0] : null
      if (vs) await restWrite('TmsVehicleSlot', 'PATCH', `id=eq.${vs.id}`, { license_plate: 'QA61REBOOK', driver_name: 'QA61 tài xế', updated_at: nowIso() })
      const curCo = tK.transport_company_id
      const other = curCo === HA?.id ? DA : HA
      sw = await api(`/tms/dispatch/trips/${tK.id}`, 'PATCH', { transport_company_id: other?.id })
      vsAfter = vs ? (await restAll('TmsVehicleSlot', `select=license_plate,driver_name&id=eq.${vs.id}`))[0] : null
      ev = await restAll('outbound_events', `select=event_type&group_code=eq.${tK.group_code}&event_type=eq.TMS_PLAN_REBOOK`)
      if (curCo) await api(`/tms/dispatch/trips/${tK.id}`, 'PATCH', { transport_company_id: curCo })   // trả ĐVVT cũ cho các phép sau
      PR = await planOf(PR.id)
    }
    check('11k. RÀ CHUỖI (24/10): chuyến Tạm dừng không đổi ngày được (409 nêu Tạm dừng) · Thử lại dội xuống (resync-outbound) 200 không lỗi · đổi ĐVVT trên xe đã chốt ⇒ biển số / tài xế bên cũ xoá + vết TMS_PLAN_REBOOK',
      !!tK && paused.s === 409 && /Tạm dừng/.test(paused.j?.error?.message ?? '') && rs.s === 200 && rs.j?.data?.replan_error === null && Number(rs.j?.data?.group_codes) > 0
      && sw.s === 200 && vsAfter && vsAfter.license_plate == null && vsAfter.driver_name == null && ev.length >= 1,
      `xe=${tK?.group_code ?? 'không có'} tạm dừng=${paused.s}/${paused.j?.error?.code ?? ''} «${(paused.j?.error?.message ?? '').slice(0, 80)}» · thử lại=${rs.s}/${rs.j?.data?.group_codes}/${rs.j?.data?.replan_error ?? rs.j?.error?.message ?? 'null'} · đổi ĐVVT=${sw.s} ${sw.j?.error?.message ?? ''} biển=${vsAfter?.license_plate ?? 'null'} tài xế=${vsAfter?.driver_name ?? 'null'} vết=${ev.length}`)
  }
  // DO TẠO LẠI – ĐÃ ĐIỀU (user chốt 28/09): SO sửa ⇒ OD mới thay OD đã nằm Kế hoạch xuất ⇒ OD mới KHÔNG vào đợt ghép, sang tab Đã điều
  const khR = (await restAll('khvc_lines', `select=do_no,group_code&group_code=like.${PREFIX}*&order=do_no`))[0]
  const ODR = 'QA61ODR1'
  if (khR) {
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${khR.do_no}`, { sync_status: 'OBSOLETE', replaced_by_od: ODR, replaced_at: nowIso(), updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: ODR, od_item: '10', material_code: FIX.MAT_POOL, qty_base: 2 * perPallet,
      ship_to_code: SHIP[2], ship_to_name: 'QA61 NPP 3', ward_code: W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
  }
  const pRd0 = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, reuse: true })   // 22/12: ngày đã có kế hoạch thì mở lại rồi nạp đơn mới
  const pRd = pRd0.j?.data?.reused ? await api(`/tms/dispatch/plans/${pRd0.j.data.id}/refresh-pool`, 'POST', {}) : pRd0
  const exR = (pRd.j?.data?.params?.excluded ?? []).find(x => x.od_number === ODR)
  check('11i. OD mới thay OD ĐÃ lên xe → không vào khung chờ, params.excluded kind REDO_DISPATCHED nêu OD cũ + Số xe (tab Đã điều "DO tạo lại – đã điều")',
    !!khR && [200, 201].includes(pRd.s) && exR?.kind === 'REDO_DISPATCHED' && (exR?.info ?? '').includes(khR.do_no) && (exR?.info ?? '').includes(khR.group_code) && !rowOf(pRd.j?.data, ODR),
    `kh=${JSON.stringify(khR ?? null)} http=${pRd.s} ${pRd.j?.error?.message ?? ''} ex=${JSON.stringify(exR ?? null)} inPool=${!!rowOf(pRd.j?.data, ODR)}`)
  if (khR) await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${khR.do_no}`, { sync_status: 'ACTIVE', replaced_by_od: null, replaced_at: null, updated_at: nowIso() })
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${ODR}`).catch(() => {})

  // ── [12] KHÔNG TRỘN LOẠI KHO · KIỂU ĐI THEO LOẠI KHO · ĐK BẢO QUẢN THEO VỊ TRÍ (user chốt 26/09) ────────────────
  // "FG01 đi FG01, FG02 đi FG02, muốn đi chung phải bật công tắc" · "POSM đi theo đơn" · "khách A FG01 đi pallet, FG02 đi xe thường"
  // · "điều kiện bảo quản khai theo cả vị trí — mặc định theo loại kho"
  await cleanupTrips()
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(QA61OD6,QA61OD7)`).catch(() => {})
  const whFlag = await api(`/masterdata/warehouses/${WH}`, 'PUT', { dispatch_allow_mix_categories: true })
  const whNow = (await restAll('Warehouse', `select=dispatch_allow_mix_categories&id=eq.${WH}`))[0]
  check('12a. Form Kho: "Cho ghép nhiều Loại kho trên một chuyến" lưu được qua cửa app (PUT 200, cột đổi)', whFlag.s === 200 && whNow?.dispatch_allow_mix_categories === true,
    `http=${whFlag.s} ${whFlag.j?.error?.message ?? ''} col=${whNow?.dispatch_allow_mix_categories}`)
  await api(`/masterdata/warehouses/${WH}`, 'PUT', { dispatch_allow_mix_categories: false })
  // Loại kho + mã hàng RIÊNG của gói (01/10 — xem chú thích ở CAT2): qua cửa app để Loại kho có dòng gán kho như loại thật
  const mkCat2 = await api('/wms/lookup', 'POST', { type: 'warehouse_type', value: CAT2, meta: CAT2_META0 })
  cat2Row = (await restAll('LookupValue', `select=id,value,meta&type=eq.warehouse_type&value=eq.${CAT2}`))[0] ?? null
  const mkMat2 = await api('/masterdata/materials', 'POST', { material_code: MAT2, material_description: 'QA61 hàng Loại kho 2', category: CAT2, base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 12, cartons_per_pallet: 40 })
  mat2 = (await restAll('Material', `select=material_code,category,units_per_carton,cartons_per_pallet&material_code=eq.${MAT2}`))[0] ?? null
  // meta Loại kho (ĐK bảo quản) nhớ 30 s mỗi instance — loại vừa tạo mà lập ngay thì instance khác coi là "chưa khai ĐK" ([12b2] đỏ oan 01/10)
  await new Promise(r => setTimeout(r, 31_000))
  if (!mat2 || !cat2Row || mat2.category !== CAT2) check('12b. Fixture: Loại kho + mã hàng riêng của gói dựng được qua cửa app', false, `cat=${mkCat2.s} ${mkCat2.j?.error?.message ?? ''} mat=${mkMat2.s} ${mkMat2.j?.error?.message ?? ''} mat2=${JSON.stringify(mat2)}`)
  else {
    const OD8 = 'QA61OD8'
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: OD8, od_item: '10', material_code: mat2.material_code, qty_base: Number(mat2.units_per_carton) * Number(mat2.cartons_per_pallet),
      ship_to_code: SHIP[0], ship_to_name: 'QA61 NPP 1', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
    const rowOfP = (pl, od) => [...(pl?.trips ?? []).flatMap(t => t.ods), ...(pl?.pool ?? [])].find(o => o.od_number === od)
    const pOff = await mkPlan(PLAN_BODY)
    const POff = pOff.j?.data
    check(`12b. Kho KHÔNG cho trộn (mặc định): OD ${MAT_CAT} và OD ${CAT2} cùng khách cùng phường đi HAI chuyến · tham số kế hoạch ghi allow_mix_categories=false`,
      pOff.s === 201 && POff?.params?.allow_mix_categories === false && !!tripOfOd(POff, OD[0]) && !!tripOfOd(POff, OD8) && tripOfOd(POff, OD[0])?.id !== tripOfOd(POff, OD8)?.id,
      `http=${pOff.s} ${pOff.j?.error?.message ?? ''} mix=${POff?.params?.allow_mix_categories} trips=${(POff?.trips ?? []).map(t => `${t.group_code}:${t.ods.map(o => o.od_number).join('+')}`).join(' ')}`)
    const gaps = POff?.params?.config_gaps
    const cat2Cond = CAT2_META0?.storage_condition || null
    check('12b2. Kế hoạch mang danh sách KHAI THIẾU: Loại kho không có ĐK bảo quản (và không đi kèm) được liệt kê, loại đã khai thì không',
      !!gaps && Array.isArray(gaps.no_condition) && (cat2Cond ? !gaps.no_condition.some(x => x.category === CAT2) : gaps.no_condition.some(x => x.category === CAT2)),
      `cat2=${CAT2} cond=${cat2Cond} gaps=${JSON.stringify(gaps ?? null).slice(0, 160)}`)
    await cleanupTrips()
    const pOn = await mkPlan({ ...PLAN_BODY, allow_mix_categories: true })
    check('12c. Lượt lập BẬT cho trộn ⇒ OD hai Loại kho gom MỘT chuyến (xe QA phục vụ mọi điều kiện, còn chỗ)',
      pOn.s === 201 && tripOfOd(pOn.j?.data, OD[0])?.id === tripOfOd(pOn.j?.data, OD8)?.id,
      `http=${pOn.s} trips=${(pOn.j?.data?.trips ?? []).map(t => t.ods.map(o => o.od_number).join('+')).join(' | ')}`)
    // (29/09: [12f–12h] "kiểu đi theo Khách × Loại kho" bỏ theo luật 7 — kiểm ở [11a]; kho cho trộn ⇒ hai loại chung xe là [12c])

    // [14] SWITCH "Ghép Loại kho khác" trên TỪNG thẻ xe (user 27/09: "TẮT = chặn thả")
    await cleanupTrips()
    const pX = await mkPlan(PLAN_BODY)
    const PX = pX.j?.data
    const tA = tripOfOd(PX, OD[0]), tB = tripOfOd(PX, OD8)
    const r8x = rowOfP(PX, OD8)
    if (pX.s !== 201 || !tA || !tB || tA.id === tB.id || !r8x) check('14. Fixture: kế hoạch kho không cho trộn phải có hai xe riêng cho hai Loại kho', false, `http=${pX.s} trips=${(PX?.trips ?? []).map(t => t.ods.map(o => o.od_number).join('+')).join(' | ')}`)
    else {
      const pv = await api(`/tms/dispatch/plans/${PX.id}/preview-move`, 'POST', { ids: [r8x.id], to_trip_id: tA.id })
      const mvNo = await api(`/tms/dispatch/plans/${PX.id}/move`, 'POST', { ids: [r8x.id], to: 'trip', to_trip_id: tA.id })
      const still = tripOfOd(await planOf(PX.id), OD8)
      check(`14a. Switch xe ${MAT_CAT} TẮT (theo kho) ⇒ rê OD ${CAT2} qua: xem trước báo "không nhận" · thả → 409 CATEGORY_MIX_BLOCKED nêu cách bật · OD ở nguyên xe cũ`,
        pv.s === 200 && !!pv.j?.data?.blocked && mvNo.s === 409 && mvNo.j?.error?.code === 'CATEGORY_MIX_BLOCKED' && /Ghép Loại kho khác/.test(mvNo.j?.error?.message ?? '') && still?.id === tB.id,
        `pv=${pv.s} blocked=${String(pv.j?.data?.blocked ?? '').slice(0, 60)} mv=${mvNo.s} ${mvNo.j?.error?.code} still=${still?.group_code}`)
      const on = await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { allow_mix_categories: true })
      // 14/10: luật TẢI nay cũng chặn (10/9 pallet một xe = 111 %) — nới xe thành thẻ 2 xe để chỉ còn đúng luật đang kiểm (switch Loại kho)
      const big = await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { vehicle_model_ids: [tA.vehicle_model_id, tA.vehicle_model_id] })
      const mvOk = await api(`/tms/dispatch/plans/${PX.id}/move`, 'POST', { ids: [r8x.id], to: 'trip', to_trip_id: tA.id })
      const tAnow = (await planOf(PX.id))?.trips?.find(t => t.id === tA.id)
      check('14b. Bật switch trên thẻ xe → 200 · thả lại → 200, xe chở cả hai loại, KHÔNG cảnh báo chở lẫn',
        on.s === 200 && big.s === 200 && tAnow?.allow_mix_categories === true && mvOk.s === 200 && (tAnow?.ods ?? []).some(o => o.od_number === OD8) && !/chở lẫn/.test((tAnow?.detail?.warnings ?? []).join(' ')),
        `on=${on.s} big=${big.s} ${big.j?.error?.message ?? ''} col=${tAnow?.allow_mix_categories} mv=${mvOk.s} ${mvOk.j?.error?.message ?? ''} warn=${(tAnow?.detail?.warnings ?? []).join(' | ').slice(0, 120)}`)
      const off = await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { allow_mix_categories: false })
      const tOff = (await planOf(PX.id))?.trips?.find(t => t.id === tA.id)
      const bad = await api(`/tms/dispatch/trips/${tA.id}`, 'PATCH', { allow_mix_categories: 'yes' })
      // 14/10 (user: "làm sai rule cần popup và ngăn chặn"): tắt switch trên xe ĐANG chở lẫn = tự tạo xe sai luật ⇒ CHẶN (bản 27/09 cho tắt rồi cảnh báo)
      check('14c. Tắt lại khi xe ĐANG chở lẫn ⇒ CHẶN 409 CATEGORY_MIX_BLOCKED bảo kéo OD khác loại ra trước · switch giữ BẬT, OD ở nguyên · giá trị không phải boolean → 400',
        off.s === 409 && off.j?.error?.code === 'CATEGORY_MIX_BLOCKED' && /kéo các OD khác loại ra/.test(off.j?.error?.message ?? '') && tOff?.allow_mix_categories === true && (tOff?.ods ?? []).some(o => o.od_number === OD8) && bad.s === 400,
        `off=${off.s} ${off.j?.error?.code ?? ''} ${(off.j?.error?.message ?? '').slice(0, 100)} col=${tOff?.allow_mix_categories} bad=${bad.s}`)
    }

    // ⚠ Đặt SAU phần kiểu đi: meta Loại kho được nhớ 30 s mỗi instance (getWhTypeMetaMap) — bật "đi kèm" cho loại 2 trước
    // thì các lượt lập kế hoạch ngay sau đó vẫn coi loại 2 là đi kèm (đo 26/09: 12g đỏ oan vì thế).

    // POSM "đi theo đơn": bật cờ đi kèm cho Loại kho 2 qua CỬA APP (bộ lọc meta phải giữ khoá mới) ⇒ kho không cho trộn vẫn đi chung
    await cleanupTrips()
    const fl = await api(`/wms/lookup/${cat2Row.id}`, 'PUT', { value: cat2Row.value, meta: { ...CAT2_META0, dispatch_follow: true } })
    const cat2Now = (await restAll('LookupValue', `select=meta&id=eq.${cat2Row.id}`))[0]
    check('12d. Loại kho "Đi kèm đơn khi điều vận" → 200 và meta GIỮ khoá mới + cờ cũ (bộ lọc meta vứt khoá lạ nếu quên khai)',
      fl.s === 200 && cat2Now?.meta?.dispatch_follow === true && cat2Now?.meta?.badge_color === CAT2_META0?.badge_color,
      `http=${fl.s} meta=${JSON.stringify(cat2Now?.meta ?? null)}`)
    // cấu hình Loại kho nhớ 30 s / instance (warehouseTypeMeta) — lời gọi lập rơi vào instance KHÁC thì còn đọc cờ cũ ⇒ đỏ oan
    // (check-app 27/09: lượt thứ hai liền nhau đỏ [12e], lượt đầu xanh). Chờ hết hạn nhớ rồi mới đo.
    await new Promise(r => setTimeout(r, 31_000))
    const pF = await mkPlan(PLAN_BODY)
    check('12e. Loại kho đi kèm ⇒ kho KHÔNG cho trộn mà OD loại đó vẫn ké vào chuyến của chính khách (không đẻ chuyến riêng)',
      pF.s === 201 && pF.j?.data?.params?.allow_mix_categories === false && tripOfOd(pF.j?.data, OD[0])?.id === tripOfOd(pF.j?.data, OD8)?.id,
      `http=${pF.s} trips=${(pF.j?.data?.trips ?? []).map(t => t.ods.map(o => o.od_number).join('+')).join(' | ')}`)
    await api(`/wms/lookup/${cat2Row.id}`, 'PUT', { value: cat2Row.value, meta: CAT2_META0 })
    // [12f] (01/10) Cờ "đi kèm" đã TẮT ngoài danh mục nhưng kế hoạch ĐANG MỞ giữ bản chụp: Tối ưu lại phải nạp OD theo bản chụp
    // (cùng nguồn với máy ghép) — bản lỗi nạp theo cờ SỐNG ⇒ OD loại 2 thành loại chính, kho không trộn ⇒ tách xe, và danh sách
    // dòng xe của OD chụp lại theo Loại kho chính thay vì "*" (chính ca Blue Star mất Xe 4/6 pallet). Chờ hết 30 s nhớ meta.
    if (pF.s === 201 && pF.j?.data?.id) {
      await new Promise(r => setTimeout(r, 31_000))
      const a8 = JSON.stringify(rowOfP(pF.j.data, OD8)?.allowed_models ?? null)
      const re = await api(`/tms/dispatch/plans/${pF.j.data.id}/reoptimize`, 'POST', { review_all: true })
      const PR = re.j?.data
      check('12f. Tắt cờ đi kèm rồi Tối ưu lại kế hoạch đang mở ⇒ vẫn theo BẢN CHỤP của kế hoạch: OD loại 2 vẫn ké xe khách, danh sách dòng xe của OD không đổi',
        re.s === 200 && PR?.params?.follow_categories?.includes(CAT2) && tripOfOd(PR, OD[0])?.id === tripOfOd(PR, OD8)?.id && JSON.stringify(rowOfP(PR, OD8)?.allowed_models ?? null) === a8,
        `http=${re.s} ${re.j?.error?.message ?? ''} follow=${JSON.stringify(PR?.params?.follow_categories ?? null)} trips=${(PR?.trips ?? []).map(t => t.ods.map(o => o.od_number).join('+')).join(' | ')} allowed ${a8} → ${JSON.stringify(rowOfP(PR, OD8)?.allowed_models ?? null)}`)
      // [12g] (01/10) Tab Bản đồ: toạ độ khách của kế hoạch — chỉ đọc Customer.geo_*, khách chưa định vị vẫn có mặt (lat null)
      const geo = await api(`/tms/dispatch/plans/${pF.j.data.id}/geo`)
      const gc = geo.j?.data?.customers ?? []
      check('12g. GET /plans/:id/geo → 200, có đủ khách của kế hoạch kể cả khách chưa định vị (lat null) · có khối kho + measure · id rác → 400',
        geo.s === 200 && gc.some(c => c.ship_to_code === SHIP[0]) && gc.every(c => 'geo_lat' in c) && 'warehouse' in (geo.j?.data ?? {}) && typeof geo.j?.data?.measure?.pending === 'number'
          && (await api('/tms/dispatch/plans/undefined/geo')).s === 400,
        `http=${geo.s} n=${gc.length} ships=${gc.map(c => c.ship_to_code).join(',')} wh=${JSON.stringify(geo.j?.data?.warehouse ?? null).slice(0, 80)}`)
      // [12i] (02/10) Bản đồ theo KHÁCH HÀNG: hạng pallet SAP trong kênh của kho × N ngày — RPC trả dòng; days lạ → 400; kho rác → 400
      {
        // RPC gom cả plant thật (Ba Vì ~16k dòng ZSD02) — staging NANO lúc bận trả 503 QUERY_TIMEOUT (quá tải, không phải hỏng): thử lại MỘT lần sau 4 s (như [17h])
        let cm = await api(`/tms/dispatch/customers-map?warehouse_id=${WH}&days=30`)
        if (cm.s === 503) { await new Promise(r => setTimeout(r, 4000)); cm = await api(`/tms/dispatch/customers-map?warehouse_id=${WH}&days=30`) }
        const rows = cm.j?.data?.rows ?? []
        const okRank = rows.every(r => typeof r.ship_to_code === 'string' && typeof r.pallets === 'number' && Number.isInteger(r.rank_in_channel) && r.rank_in_channel >= 1 && 'geo_lat' in r)
        // hạng 1 của mỗi kênh có pallet ≥ mọi khách khác cùng kênh
        const byCh = new Map()
        for (const r of rows) { const k = r.channel ?? '—'; const l = byCh.get(k) ?? []; l.push(r); byCh.set(k, l) }
        const okTop = [...byCh.values()].every(l => { const top = l.find(r => r.rank_in_channel === 1); return top && l.every(r => r.pallets <= top.pallets) })
        // id kho đi trên QUERY (không phải :param) nên lưới id-rác của app.ts không chạm; zId nhận text (48/82 bảng khoá TEXT) ⇒ kho lạ = 404
        const d5 = await api(`/tms/dispatch/customers-map?warehouse_id=${WH}&days=5`)
        const whBad = await api('/tms/dispatch/customers-map?warehouse_id=undefined&days=30')
        check('12i. GET /dispatch/customers-map → 200 có warehouse/from/to/rows, mỗi dòng có hạng trong kênh ≥ 1 + toạ độ, hạng 1 là pallet lớn nhất của kênh · days=5 → 400 · kho lạ → 404',
          cm.s === 200 && typeof cm.j?.data?.from === 'string' && Array.isArray(rows) && okRank && okTop && d5.s === 400 && whBad.s === 404,
          `http=${cm.s} n=${rows.length} from=${cm.j?.data?.from} kênh=${[...byCh.keys()].join(',')} okRank=${okRank} okTop=${okTop} days5=${d5.s} whBad=${whBad.s}`)
      }
      // [12h] (02/10) Ghim KHO + đo km: kho fixture là Ba Vì THẬT ⇒ đọc ghim gốc, chấm thử, trả lại. Đo km: chưa có khoá Goong trên
      // staging ⇒ 422 GEO_NOT_CONFIGURED (có khoá ⇒ 200 với counts) — kho chưa ghim ⇒ 422 WAREHOUSE_NOT_LOCATED.
      const wh0 = (await restAll('Warehouse', `select=geo_lat,geo_lng,geo_source,geo_accuracy_m&id=eq.${WH}`))[0] ?? {}
      try {
        const clr = await api(`/masterdata/warehouses/${WH}/location`, 'PATCH', { lat: null, lng: null })
        const mNoWh = await api(`/tms/dispatch/plans/${pF.j.data.id}/geo/measure`, 'POST', {})
        // (02/10) máy định vị kho từ địa chỉ: ghim trống ⇒ 200 nguồn GOONG/OSM, hoặc 422 (máy tắt / không thấy) — không 5xx
        const gw = await api(`/masterdata/warehouses/${WH}/geocode`, 'POST', {})
        const setWh = await api(`/masterdata/warehouses/${WH}/location`, 'PATCH', { lat: 21.1958, lng: 105.3936, source: 'MANUAL' })
        const whNow = (await restAll('Warehouse', `select=geo_lat,geo_lng,geo_source&id=eq.${WH}`))[0]
        const gw2 = await api(`/masterdata/warehouses/${WH}/geocode`, 'POST', {})   // đã có ghim NGƯỜI ⇒ máy không đè: 409
        const geo2 = await api(`/tms/dispatch/plans/${pF.j.data.id}/geo`)
        // max_calls 1: ghim kho ở đây là toạ độ GIẢ ⇒ mọi cặp đo ra không bao giờ dùng; không giới hạn thì mỗi lượt CI đốt ~30 lượt Goong (user hỏi phí 02/10)
        const m = await api(`/tms/dispatch/plans/${pF.j.data.id}/geo/measure`, 'POST', { max_calls: 1 })
        const bad = await api(`/masterdata/warehouses/${WH}/location`, 'PATCH', { lat: 91, lng: 0, source: 'MANUAL' })
        check('12h. Ghim kho: xoá → đo km 422 WAREHOUSE_NOT_LOCATED · máy định vị kho 200 (GOONG/OSM) hoặc 422 · chấm MANUAL → 200, cột lưu, /geo trả toạ độ kho · máy không đè ghim người 409 · đo km → 422 chưa cấu hình hoặc 200 · lat 91 → 400',
          clr.s === 200 && mNoWh.s === 422 && mNoWh.j?.error?.code === 'WAREHOUSE_NOT_LOCATED'
            && ((gw.s === 200 && ['GOONG', 'OSM'].includes(gw.j?.data?.geo_source)) || gw.s === 422)
            && setWh.s === 200 && Number(whNow?.geo_lat) === 21.1958 && whNow?.geo_source === 'MANUAL' && Number(geo2.j?.data?.warehouse?.geo_lat) === 21.1958
            && gw2.s === 409 && gw2.j?.error?.code === 'HUMAN_PIN'
            && ((m.s === 422 && m.j?.error?.code === 'GEO_NOT_CONFIGURED') || (m.s === 200 && typeof m.j?.data?.measured === 'number')) && bad.s === 400,
          `clr=${clr.s} noWh=${mNoWh.s}/${mNoWh.j?.error?.code} gw=${gw.s}/${gw.j?.data?.geo_source ?? gw.j?.error?.code} set=${setWh.s} col=${JSON.stringify(whNow)} gw2=${gw2.s}/${gw2.j?.error?.code} geoWh=${geo2.j?.data?.warehouse?.geo_lat} measure=${m.s}/${m.j?.error?.code ?? 'ok'} bad=${bad.s}`)
      } finally {
        await restWrite('Warehouse', 'PATCH', `id=eq.${WH}`, { geo_lat: wh0.geo_lat ?? null, geo_lng: wh0.geo_lng ?? null, geo_source: wh0.geo_source ?? null, geo_accuracy_m: wh0.geo_accuracy_m ?? null }).catch(() => {})
      }
    }
  }

  // ĐK bảo quản theo VỊ TRÍ: ô đang chứa một mã THẬT của kho khai mức riêng ⇒ OD của mã đó mang mức của ô
  await cleanupTrips()
  if (!ieLoc || !locRow) check('12i. Fixture: cần một pallet tồn có vị trí ở kho fixture', false, `wh=${WH}`)
  else {
    const m9 = (await restAll('Material', `select=material_code,category,units_per_carton,cartons_per_pallet&id=eq.${ieLoc.material_id}`))[0]
    const mkL = await api('/wms/lookup', 'POST', { type: 'storage_condition', value: COND_LOC, meta: { label: 'QA61 kho lạnh ô', badge_color: 'sky' } })
    const lBad = await api(`/masterdata/locations/${locRow.id}`, 'PUT', { storage_condition: 'KHONG_CO_THAT' })
    const lOk = await api(`/masterdata/locations/${locRow.id}`, 'PUT', { storage_condition: COND_LOC })
    check('12i. Vị trí: ĐK bảo quản ngoài danh mục → 400 · mức có thật → 200 và cột lưu đúng',
      mkL.s === 200 && lBad.s === 400 && lOk.s === 200 && lOk.j?.data?.storage_condition === COND_LOC,
      `mk=${mkL.s} bad=${lBad.s} ok=${lOk.s} col=${lOk.j?.data?.storage_condition}`)
    // oracle (ĐẢO 27/09, user: "vị trí lấy ĐK bảo quản là để phục vụ cho WMS"): OD chỉ mang ĐK của LOẠI KHO của mã, ô khai
    // riêng không đi vào điều vận — kể cả ô đang chứa đúng mã đó
    const catMeta = m9?.category ? (await restAll('LookupValue', `select=meta&type=eq.warehouse_type&value=eq.${encodeURIComponent(m9.category)}`))[0]?.meta : null
    const expected = catMeta?.storage_condition && !catMeta?.dispatch_follow ? [catMeta.storage_condition] : []
    const OD9 = 'QA61OD9'
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: OD9, od_item: '10', material_code: m9.material_code, qty_base: Math.max(1, Number(m9.units_per_carton) || 1),
      ship_to_code: SHIP[2], ship_to_name: 'QA61 NPP 3', ward_code: W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE', sap_pallets: 1,
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
    const pL = await mkPlan(PLAN_BODY)
    const r9 = [...(pL.j?.data?.trips ?? []).flatMap(t => t.ods), ...(pL.j?.data?.pool ?? [])].find(o => o.od_number === OD9)
    check('12j. OD của mã đang nằm ở ô khai ĐK riêng chỉ mang ĐK của LOẠI KHO (ĐK vị trí là của WMS, không đi vào điều vận)',
      pL.s === 201 && !!r9 && JSON.stringify([...(r9.conditions ?? [])].sort()) === JSON.stringify(expected) && !(r9.conditions ?? []).includes(COND_LOC),
      `http=${pL.s} ${pL.j?.error?.message ?? ''} got=${JSON.stringify(r9?.conditions)} expected=${JSON.stringify(expected)}`)
    // Hàng ĐỂ NHỜ ô lạnh của Loại kho khác (vd FG01 trong Kho Lạnh NVL của RM01) KHÔNG thành hàng lạnh (20260926c — đo Bàu Bàng: 94/97 chuyến bị ép xe kết hợp)
    if (ieStray) {
      await cleanupTrips()
      await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${OD9}`).catch(() => {})
      await api(`/masterdata/locations/${ieStray.location_id}`, 'PUT', { storage_condition: COND_LOC })
      await restWrite('erp_outbound_orders', 'POST', null, {
        id: crypto.randomUUID(), od_number: 'QA61OD10', od_item: '10', material_code: ieStray.material.material_code, qty_base: Math.max(1, Number(ieStray.material.units_per_carton) || 1),
        ship_to_code: SHIP[2], ship_to_name: 'QA61 NPP 3', ward_code: W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE', sap_pallets: 1,
        source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
      })
      const pS = await mkPlan(PLAN_BODY)
      const rS = [...(pS.j?.data?.trips ?? []).flatMap(t => t.ods), ...(pS.j?.data?.pool ?? [])].find(o => o.od_number === 'QA61OD10')
      check(`12j2. Mã ${ieStray.material.category} để nhờ ô Loại kho ${ieStray.loc.categories.join('+')} khai lạnh ⇒ OD KHÔNG mang mức của ô (ô lạnh chỉ nói về hàng thuộc ô)`,
        pS.s === 201 && !!rS && !(rS.conditions ?? []).includes(COND_LOC), `http=${pS.s} got=${JSON.stringify(rS?.conditions)}`)
      await api(`/masterdata/locations/${ieStray.location_id}`, 'PUT', { storage_condition: STRAY_COND0 })
    } else check('12j2. Fixture: cần một pallet để nhờ ô của Loại kho khác', false)
    const condL = (await restAll('LookupValue', `select=id&type=eq.storage_condition&value=eq.${COND_LOC}`))[0]
    const delL = await api(`/wms/lookup/${condL.id}`, 'DELETE')
    check('12k. Xoá mức đang được VỊ TRÍ dùng → 409 nêu "vị trí" (không để mã mồ côi trên ô)', delL.s === 409 && /vị trí/.test(delL.j?.error?.message ?? ''),
      `http=${delL.s} msg=${String(delL.j?.error?.message ?? '').slice(0, 100)}`)
    const lBack = await api(`/masterdata/locations/${locRow.id}`, 'PUT', { storage_condition: null })
    check('12l. Gửi null → ô về "theo Loại kho"', lBack.s === 200 && lBack.j?.data?.storage_condition === LOC_COND0, `http=${lBack.s} col=${lBack.j?.data?.storage_condition}`)
  }

  // ── [13] DÒNG XE ĐƯỢC VÀO theo Kênh → Khách × Loại kho (user 27/09: "khách hàng nào vào được dòng xe nào — multi check box";
  // thay "tải trọng xe tối đa" tự suy theo tấn của 26/09) ──────────────────────────────────────────────────────────────
  await cleanupTrips()
  // QA61OD10 (mã loại khác của [12j2]) cũng phải đi — sót nó thì xe QA chở hai Loại kho và [13c] vướng switch ghép loại
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(QA61OD8,QA61OD9,QA61OD10)`).catch(() => {})
  {
    const c1 = (await restAll('Customer', `select=id&ship_to_code=eq.${SHIP[0]}`))[0]
    const vms = (await api('/tms/vehicle-models')).j?.data?.items ?? []
    const palParents = new Set((await restAll('VehicleType', 'select=id&is_pallet_truck=eq.true')).map(v => v.id))
    // dòng xe thật đủ chở OD1 (4 pallet) — KHÁC xe QA (xe QA có cước rẻ nên không khai thì máy chọn xe QA) — và CHỞ ĐƯỢC mức bảo quản
    // của hàng: mã fixture là hàng THẬT (FG02 = 2–8 °C), bản cũ chỉ lấy xe pallet (xe thường) và chỉ xanh vì FG02 đã bị gói này xoá
    // mất mức lạnh (C49, 08/10). Ưu tiên xe pallet, không có thì xe tấn đủ lớn.
    const catCond = (await restAll('LookupValue', `select=meta&type=eq.warehouse_type&value=eq.${encodeURIComponent(MAT_CAT)}`))[0]?.meta?.storage_condition ?? null
    const fitsOd1 = m => (m.capacity_mode === 'TON' ? Number(m.max_tons) >= 5 : Number(m.max_pallets) >= 7)
    const pick = vms.filter(m => m.is_active && m.parent_type_id && m.sap_code !== SAP && fitsOd1(m) && (!catCond || (m.storage_conditions ?? []).includes(catCond)))
      .sort((x, y) => Number(palParents.has(y.parent_type_id)) - Number(palParents.has(x.parent_type_id)) || Number(x.max_pallets ?? x.max_tons) - Number(y.max_pallets ?? y.max_tons))[0]
    const other = vms.find(m => m.is_active && m.id !== pick?.id && m.sap_code !== SAP)
    const bad1 = await api(`/masterdata/customers/${c1.id}`, 'PUT', { dispatch_vehicles: { KHONGCOLOAI: [pick?.id] } })
    const bad2 = await api(`/masterdata/customers/${c1.id}`, 'PUT', { dispatch_vehicles: { '*': ['khong-co-that'] } })
    const bad3 = await api(`/masterdata/customers/${c1.id}`, 'PUT', { dispatch_vehicles: { '*': 'abc' } })
    const okV = await api(`/masterdata/customers/${c1.id}`, 'PUT', { dispatch_vehicles: { '*': [pick?.id] } })
    check('13a. Khách hàng: dòng xe được vào — Loại kho lạ / dòng xe không có thật / không phải mảng → 400 · hợp lệ → 200 và lưu đúng',
      !!pick && bad1.s === 400 && bad2.s === 400 && bad3.s === 400 && okV.s === 200 && JSON.stringify(okV.j?.data?.dispatch_vehicles) === JSON.stringify({ '*': [pick.id] }),
      `pick=${pick?.name} bad=${bad1.s},${bad2.s},${bad3.s} ok=${okV.s} map=${JSON.stringify(okV.j?.data?.dispatch_vehicles ?? okV.j?.error)}`)
    const pV = await mkPlan(PLAN_BODY)
    const PV = pV.j?.data
    const tV = tripOfOd(PV, OD[0])
    check('13b. Khách chỉ được vào MỘT dòng xe ⇒ OD lên đúng dòng xe đó (không lên xe QA rẻ hơn) · dòng OD chụp danh sách',
      pV.s === 201 && tV?.vehicle_model_id === pick?.id && JSON.stringify(rowOf(PV, OD[0])?.allowed_models) === JSON.stringify([pick?.id]),
      `http=${pV.s} ${pV.j?.error?.message ?? ''} vm=${tV?.detail?.vehicle_model?.name} snap=${JSON.stringify(rowOf(PV, OD[0])?.allowed_models)}`)
    // Người tự đổi xe của khách sang dòng xe không được vào (xe QA) ⇒ CHẶN (14/10, user: "làm sai rule cần popup và ngăn chặn" — bản
    // 28/09 cho đổi rồi cảnh báo). Xe QA có thể còn không chở được mức lạnh của hàng ⇒ mã đầu có thể là CONDITION_MISMATCH, câu vẫn phải nêu khách
    if (tV) {
      const ch = await api(`/tms/dispatch/trips/${tV.id}`, 'PATCH', { vehicle_model_id: vmId })
      const qNow = (await planOf(PV.id))?.trips?.find(t => t.id === tV.id)
      check('13c. Người đổi xe của khách sang dòng xe không được vào ⇒ CHẶN 409 nêu "không được vào dòng xe" · xe giữ dòng xe cũ',
        ch.s === 409 && ['VEHICLE_NOT_ALLOWED', 'CONDITION_MISMATCH'].includes(ch.j?.error?.code) && /không được vào dòng xe/.test(ch.j?.error?.message ?? '') && qNow?.vehicle_model_id === pick?.id,
        `http=${ch.s} ${ch.j?.error?.code ?? ''} ${(ch.j?.error?.message ?? '').slice(0, 160)} vm=${qNow?.detail?.vehicle_model?.name}`)
    } else check('13c. Fixture: OD1 phải có xe ở [13b]', false)
    // Hàng loạt: Thêm / Bớt / Về theo kênh gộp vào map từng khách, không đè khoá khác
    const bAdd = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c1.id], patch: { dispatch_vehicles: { category: null, mode: 'ADD', vehicle_model_ids: [other?.id] } } })
    const m1 = (await restAll('Customer', `select=dispatch_vehicles&id=eq.${c1.id}`))[0]?.dispatch_vehicles ?? {}
    const bRm = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c1.id], patch: { dispatch_vehicles: { category: null, mode: 'REMOVE', vehicle_model_ids: [pick?.id] } } })
    const m2 = (await restAll('Customer', `select=dispatch_vehicles&id=eq.${c1.id}`))[0]?.dispatch_vehicles ?? {}
    const bCat = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c1.id], patch: { dispatch_vehicles: { category: MAT_CAT, mode: 'SET', vehicle_model_ids: [pick?.id] } } })
    const bClr = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c1.id], patch: { dispatch_vehicles: { category: null, mode: 'CLEAR', vehicle_model_ids: [] } } })
    const m3 = (await restAll('Customer', `select=dispatch_vehicles&id=eq.${c1.id}`))[0]?.dispatch_vehicles ?? {}
    const bMix = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c1.id], patch: { dispatch_vehicles: { category: null, mode: 'ADD', vehicle_model_ids: [other?.id] }, is_active: true } })
    const bEmpty = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c1.id], patch: { dispatch_vehicles: { category: null, mode: 'ADD', vehicle_model_ids: [] } } })
    const setEq = (x, y) => JSON.stringify([...(x ?? [])].sort()) === JSON.stringify([...y].sort())
    check('13d. Hàng loạt dòng xe: Thêm → cả hai · Bớt → còn một · SET theo Loại kho không đụng "mọi loại" · Về theo kênh gỡ đúng khoá · đi chung thao tác khác / Thêm rỗng → 400',
      bAdd.s === 200 && setEq(m1['*'], [pick?.id, other?.id]) && bRm.s === 200 && setEq(m2['*'], [other?.id]) && bCat.s === 200 && bClr.s === 200
      && !('*' in m3) && setEq(m3[MAT_CAT], [pick?.id]) && bMix.s === 400 && bEmpty.s === 400,
      `add=${bAdd.s} ${JSON.stringify(m1)} rm=${bRm.s} ${JSON.stringify(m2)} cat=${bCat.s} clr=${bClr.s} ${JSON.stringify(m3)} mix=${bMix.s} empty=${bEmpty.s}`)
    // Kênh: mặc định theo kênh — đo cửa ghi + đọc lại trên kênh RIÊNG của gói (08/10, C49 lặp: bản cũ ghi vào kênh ĐẦU danh sách = GT
    // thật rồi trả ngay; bấm Ghép xe đúng mấy giây đó là bàn của người dùng đọc dòng xe QA). Thứ tự áp đo ở test engine
    await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH13}`).catch(() => {})
    await restWrite('LookupValue', 'POST', null, { id: crypto.randomUUID(), type: 'customer_channel', value: CH13, meta: { label: 'QA61 kênh [13e]' }, sort_order: 999, updated_at: nowIso() })
    const chs = (await api('/masterdata/customer-channels')).j?.data ?? []
    const ch = chs.find(x => x.value === CH13)
    if (ch) {
      const before = ch.dispatch_vehicles ?? {}
      const cBad = await api(`/masterdata/customer-channels/${ch.id}`, 'PUT', { dispatch_vehicles: { '*': ['khong-co-that'] } })
      const cOk = await api(`/masterdata/customer-channels/${ch.id}`, 'PUT', { dispatch_vehicles: { ...before, [MAT_CAT]: [pick?.id] } })
      const chNow = ((await api('/masterdata/customer-channels')).j?.data ?? []).find(x => x.id === ch.id)
      const cBack = await api(`/masterdata/customer-channels/${ch.id}`, 'PUT', { dispatch_vehicles: before })
      const chBack = ((await api('/masterdata/customer-channels')).j?.data ?? []).find(x => x.id === ch.id)
      check(`13e. Kênh ${ch.value}: dòng xe mặc định — id lạ → 400 · lưu → danh sách kênh trả lại đúng · trả về như cũ`,
        cBad.s === 400 && cOk.s === 200 && setEq(chNow?.dispatch_vehicles?.[MAT_CAT], [pick?.id]) && cBack.s === 200 && JSON.stringify(chBack?.dispatch_vehicles ?? {}) === JSON.stringify(before),
        `bad=${cBad.s} ok=${cOk.s} now=${JSON.stringify(chNow?.dispatch_vehicles)} back=${cBack.s}`)
    } else check(`13e. Fixture: kênh QA ${CH13} dựng được và hiện trong danh sách kênh`, false)
    await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH13}`).catch(() => {})
    // [13f] 28/09 (user: "dòng xe chọn theo khai báo của khách, khách không khai thì không chọn"): khách + kênh chưa khai ⇒ máy
    // KHÔNG chọn xe, OD nằm KHUNG CHỜ (không vào "không lên xe" — kẹt tới khi lập lại); khai xong ghép phần đã chọn ⇒ lên xe
    await cleanupTrips()
    await restWrite('Customer', 'PATCH', `id=eq.${c1.id}`, { dispatch_vehicles: {}, channel: null })
    const pN = await mkPlan(PLAN_BODY)
    const PN = pN.j?.data
    const rN = rowOf(PN, OD[0])
    check('13f. Khách + kênh CHƯA khai dòng xe ⇒ OD1 ở KHUNG CHỜ (không xe, không "không lên xe"), dòng OD chụp danh sách RỖNG · khách khác vẫn lên xe',
      pN.s === 201 && rN?.trip_id === null && JSON.stringify(rN?.allowed_models) === '[]' && !(PN?.unplanned ?? []).some(u => u.od_number === OD[0]) && !!tripOfOd(PN, OD[1]),
      `http=${pN.s} ${pN.j?.error?.message ?? ''} trip=${rN?.trip_id} snap=${JSON.stringify(rN?.allowed_models)} unpl=${JSON.stringify(PN?.unplanned ?? [])}`)
    const kv = await api(`/masterdata/customers/${c1.id}`, 'PUT', { dispatch_vehicles: { '*': [vmId] } })
    const gN = rN ? await api(`/tms/dispatch/plans/${PN.id}/reoptimize`, 'POST', { ids: [rN.id] }) : null
    const tN = tripOfOd(gN?.j?.data, OD[0])
    check('13g. Khai dòng xe cho khách rồi "Ghép phần đã chọn" ⇒ OD1 lên đúng dòng xe đã khai (không phải lập lại kế hoạch)',
      kv.s === 200 && gN?.s === 200 && tN?.vehicle_model_id === vmId,
      `put=${kv.s} reopt=${gN?.s} ${gN?.j?.error?.message ?? ''} vm=${tN?.vehicle_model_id}`)
    // [13h][13i] 28/09 (user: "không tự ép gì cả, config hết"): ĐI XE RIÊNG và SỐ KHÁCH TỐI ĐA CÙNG XE là cấu hình trên Khách / Kênh —
    // OD1 + OD2 cùng phường W1 (4 + 3 pallet ≤ 9) vốn đi CHUNG một xe ([1b]); bật ô nào là tách ra, tắt lại là chung
    await restWrite('Customer', 'PATCH', `id=eq.${c1.id}`, { dispatch_vehicles: ALLV, channel: null })
    const c2 = (await restAll('Customer', `select=id&ship_to_code=eq.${SHIP[1]}`))[0]
    const sepOn = await api(`/masterdata/customers/${c2.id}`, 'PUT', { dispatch_separate: true })
    await cleanupTrips()
    const pS = await mkPlan(PLAN_BODY); const PS = pS.j?.data
    const sepOff = await api(`/masterdata/customers/${c2.id}`, 'PUT', { dispatch_separate: false })
    await cleanupTrips()
    const pS2 = await mkPlan(PLAN_BODY); const PS2 = pS2.j?.data
    check('13h. "Đi xe riêng" bật cho khách 2 ⇒ OD1 và OD2 KHÔNG chung xe, dòng OD chụp separate=true · tắt lại ⇒ chung xe như [1b]',
      sepOn.s === 200 && sepOn.j?.data?.dispatch_separate === true && pS.s === 201 && !!tripOfOd(PS, OD[0]) && !!tripOfOd(PS, OD[1]) && tripOfOd(PS, OD[0]) !== tripOfOd(PS, OD[1])
      && rowOf(PS, OD[1])?.separate === true && rowOf(PS, OD[0])?.separate === false
      && sepOff.s === 200 && pS2.s === 201 && !!tripOfOd(PS2, OD[0]) && tripOfOd(PS2, OD[0]) === tripOfOd(PS2, OD[1]),
      `on=${sepOn.s} plan=${pS.s} ${pS.j?.error?.message ?? ''} t1=${tripOfOd(PS, OD[0])?.id?.slice(0, 6)} t2=${tripOfOd(PS, OD[1])?.id?.slice(0, 6)} sep=${rowOf(PS, OD[1])?.separate} off=${sepOff.s} plan2=${pS2.s} same=${tripOfOd(PS2, OD[0]) === tripOfOd(PS2, OD[1])}`)
    const mxBad1 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_per_trip: 'abc' })
    const mxBad2 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_per_trip: 99 })
    const mx1 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_per_trip: 1 })
    await cleanupTrips()
    const pM = await mkPlan(PLAN_BODY); const PM = pM.j?.data
    const tM2 = tripOfOd(PM, OD[1])
    // [13l] 14/10 (user: "nếu vượt thì chặn luôn và có popup" — kéo tay khách thứ hai lên Xe 16 Pallet 1 khách từng chỉ ra cảnh báo xám):
    // kéo OD1 (khách 1) lên xe một mình của OD2 (khách 2 tối đa 1 khách / xe) ⇒ xem trước báo "không nhận" · thả → 409 DROPS_EXCEEDED ·
    // OD1 ở nguyên xe cũ; cửa cũ "chuyển từng OD" (panel xe) cùng luật
    const r1M = rowOf(PM, OD[0]), t1M = tripOfOd(PM, OD[0])
    const pvD = tM2 && r1M ? await api(`/tms/dispatch/plans/${PM.id}/preview-move`, 'POST', { ids: [r1M.id], to_trip_id: tM2.id }) : null
    const mvD = tM2 && r1M ? await api(`/tms/dispatch/plans/${PM.id}/move`, 'POST', { ids: [r1M.id], to: 'trip', to_trip_id: tM2.id }) : null
    const mv1D = tM2 && t1M ? await api(`/tms/dispatch/trips/${t1M.id}/move-od`, 'POST', { od_number: OD[0], to_trip_id: tM2.id }) : null
    const stillD = r1M ? (await restAll('dispatch_trip_od', `select=trip_id&id=eq.${r1M.id}`))[0] : null
    check('13l. Kéo tay khách thứ hai lên xe "tối đa 1 khách" ⇒ xem trước báo không nhận · thả → 409 DROPS_EXCEEDED (cả cửa chuyển từng OD) · OD ở nguyên xe cũ',
      !!t1M && pvD?.s === 200 && /khách/.test(pvD?.j?.data?.blocked ?? '') && mvD?.s === 409 && mvD?.j?.error?.code === 'DROPS_EXCEEDED'
      && mv1D?.s === 409 && mv1D?.j?.error?.code === 'DROPS_EXCEEDED' && stillD?.trip_id === t1M?.id,
      `t1=${t1M?.id?.slice(0, 6)} t2=${tM2?.id?.slice(0, 6)} pv=${pvD?.s} blocked=${String(pvD?.j?.data?.blocked ?? '').slice(0, 60)} mv=${mvD?.s} ${mvD?.j?.error?.code} mv1=${mv1D?.s} ${mv1D?.j?.error?.code} still=${stillD?.trip_id?.slice(0, 6)}`)
    // 02/10: hàng loạt về null = CHƯA KHAI = 1 (không còn "không giới hạn") ⇒ vẫn xe riêng + Khai thiếu đếm OD của khách không kênh; khai lại 3 ⇒ chung xe
    const mxClr = await api('/masterdata/customers/bulk', 'PATCH', { ids: [c2.id], patch: { max_customers_per_trip: null } })
    const c2Now = (await restAll('Customer', `select=max_customers_per_trip,dispatch_separate&id=eq.${c2.id}`))[0]
    await cleanupTrips()
    const pM2 = await mkPlan(PLAN_BODY); const PM2 = pM2.j?.data
    const mx3 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_per_trip: 3 })
    await cleanupTrips()
    const pM3 = await mkPlan(PLAN_BODY); const PM3 = pM3.j?.data
    check('13i. "Số khách tối đa cùng xe" = 1 cho khách 2 ⇒ OD2 đi xe một mình (chụp max_customers=1) · về null = CHƯA KHAI ⇒ vẫn xe riêng + Khai thiếu đếm OD không kênh · khai 3 ⇒ chung xe · "abc"/99 → 400',
      mxBad1.s === 400 && mxBad2.s === 400 && mx1.s === 200 && mx1.j?.data?.max_customers_per_trip === 1
      && pM.s === 201 && !!tM2 && tM2.ods.length === 1 && rowOf(PM, OD[1])?.max_customers === 1 && tripOfOd(PM, OD[0]) !== tM2
      && mxClr.s === 200 && c2Now?.max_customers_per_trip === null && pM2.s === 201 && tripOfOd(PM2, OD[0]) !== tripOfOd(PM2, OD[1]) && (PM2?.params?.config_gaps?.no_drops?.no_channel_ods ?? 0) >= 1
      && mx3.s === 200 && pM3.s === 201 && tripOfOd(PM3, OD[0]) === tripOfOd(PM3, OD[1]),
      `bad=${mxBad1.s},${mxBad2.s} set=${mx1.s}/${mx1.j?.data?.max_customers_per_trip} plan=${pM.s} ${pM.j?.error?.message ?? ''} t2ods=${tM2?.ods?.length} snap=${rowOf(PM, OD[1])?.max_customers} clr=${mxClr.s} now=${JSON.stringify(c2Now)} plan2=${pM2.s} sep=${tripOfOd(PM2, OD[0]) !== tripOfOd(PM2, OD[1])} gaps=${JSON.stringify(PM2?.params?.config_gaps?.no_drops)} re=${mx3.s}/${pM3.s} same=${tripOfOd(PM3, OD[0]) === tripOfOd(PM3, OD[1])}`)
    // [13k] 04/10 (user: "khách Trung chuyển mà đi FG01 thì đi một mình, còn FG02 thì ghép 3–4 điểm"): số khách tối đa cùng xe THEO LOẠI KHO —
    // khách 2 Chung = 3 (vừa khai ở trên) nhưng loại của mã fixture = 1 ⇒ OD2 xe riêng, chụp max_customers=1; khai cho LOẠI KHÁC = 1 ⇒ không
    // ảnh hưởng (Chung 3 áp) ⇒ chung xe; loại không có trong danh mục / 99 → 400; xoá bảng (null) ⇒ chung xe
    const otherCat = (await restAll('LookupValue', `select=value&type=eq.warehouse_type&value=neq.${MAT_CAT}&limit=1`))[0]?.value
    const bc1 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_by_category: { [MAT_CAT]: 1 } })
    await cleanupTrips()
    const pK = await mkPlan(PLAN_BODY); const PK = pK.j?.data
    const bc2 = otherCat ? await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_by_category: { [otherCat]: 1 } }) : { s: 200 }
    await cleanupTrips()
    const pK2 = await mkPlan(PLAN_BODY); const PK2 = pK2.j?.data
    const bcBad1 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_by_category: { QA61NOPE: 1 } })
    const bcBad2 = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_by_category: { [MAT_CAT]: 99 } })
    const bcClr = await api(`/masterdata/customers/${c2.id}`, 'PUT', { max_customers_by_category: null })
    const c2K = (await restAll('Customer', `select=max_customers_per_trip,max_customers_by_category&id=eq.${c2.id}`))[0]
    check('13k. "Số khách tối đa cùng xe" THEO LOẠI KHO: khách 2 Chung=3 nhưng loại của mã = 1 ⇒ OD2 xe riêng (chụp max_customers=1) · khai 1 cho loại KHÁC ⇒ không ảnh hưởng, chung xe · loại lạ / 99 → 400 · null ⇒ bảng rỗng, Chung 3 giữ',
      bc1.s === 200 && bc1.j?.data?.max_customers_by_category?.[MAT_CAT] === 1 && pK.s === 201 && tripOfOd(PK, OD[0]) !== tripOfOd(PK, OD[1]) && rowOf(PK, OD[1])?.max_customers === 1
      && bc2.s === 200 && pK2.s === 201 && !!tripOfOd(PK2, OD[0]) && tripOfOd(PK2, OD[0]) === tripOfOd(PK2, OD[1]) && rowOf(PK2, OD[1])?.max_customers === 3
      && bcBad1.s === 400 && bcBad2.s === 400 && bcClr.s === 200 && JSON.stringify(c2K?.max_customers_by_category) === '{}' && c2K?.max_customers_per_trip === 3,
      `cat=${MAT_CAT} set=${bc1.s}/${JSON.stringify(bc1.j?.data?.max_customers_by_category)} plan=${pK.s} sep=${tripOfOd(PK, OD[0]) !== tripOfOd(PK, OD[1])} snap=${rowOf(PK, OD[1])?.max_customers} other=${otherCat}/${bc2.s} plan2=${pK2.s} same=${tripOfOd(PK2, OD[0]) === tripOfOd(PK2, OD[1])} snap2=${rowOf(PK2, OD[1])?.max_customers} bad=${bcBad1.s},${bcBad2.s} clr=${bcClr.s} now=${JSON.stringify(c2K)}`)
  }

  // ── [13j] DÒNG XE THEO KHO (03/10 — user: "mỗi kho sẽ có setting khác nhau"; "config riêng rồi thì không lấy theo chung nữa") ──
  // Máy của kho đọc bản HIỆU LỰC tại kho: tắt ở kho ⇒ không xếp lên dòng xe QA dù Chung vẫn hoạt động; sức chứa 5 tại kho ⇒ OD1 (4) + OD2 (3)
  // không chung xe nữa; "Về theo chung" ⇒ 9 ⇒ chung xe như [1b].
  {
    await cleanupTrips()
    const off = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { is_active: false })
    const pOff = await mkPlan(PLAN_BODY); const POff = pOff.j?.data
    const usedOff = (POff?.trips ?? []).some(t => t.vehicle_model_id === vmId)
    const sharedStill = ((await api('/tms/vehicle-models')).j?.data?.items ?? []).find(m => m.id === vmId)
    await cleanupTrips()
    const cap5 = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { is_active: true, max_pallets: 5 })
    const p5 = await mkPlan(PLAN_BODY); const P5 = p5.j?.data
    const t1 = tripOfOd(P5, OD[0]), t2 = tripOfOd(P5, OD[1])
    await cleanupTrips()
    const back = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'DELETE')
    const pBack = await mkPlan(PLAN_BODY); const PBack = pBack.j?.data
    check('13j. Tắt dòng xe QA TẠI KHO ⇒ kế hoạch không xe nào dùng nó (Chung vẫn hoạt động) · bật lại với 5 pallet tại kho ⇒ OD1 (4) và OD2 (3) HAI xe, đều dòng xe QA · Về theo chung ⇒ 9 ⇒ chung MỘT xe',
      off.s === 201 && pOff.s === 201 && !usedOff && sharedStill?.is_active === true && sharedStill?.max_pallets === 9
      && cap5.s === 200 && p5.s === 201 && !!t1 && !!t2 && t1.id !== t2.id && t1.vehicle_model_id === vmId && t2.vehicle_model_id === vmId
      && back.s === 200 && pBack.s === 201 && !!tripOfOd(PBack, OD[0]) && tripOfOd(PBack, OD[0]) === tripOfOd(PBack, OD[1]),
      `off=${off.s}/${pOff.s} used=${usedOff} shared=${sharedStill?.is_active}/${sharedStill?.max_pallets} cap5=${cap5.s}/${p5.s} t1=${t1?.vehicle_model_id === vmId}/${t1?.pallets} t2=${t2?.vehicle_model_id === vmId}/${t2?.pallets} same5=${t1?.id === t2?.id} back=${back.s}/${pBack.s} same=${tripOfOd(PBack, OD[0]) === tripOfOd(PBack, OD[1])} ${pOff.j?.error?.message ?? p5.j?.error?.message ?? ''}`)
  }

  // ── [15] (27/09) XEM ĐƠN TRƯỚC KHI GHÉP · HOÃN / KHÔNG ĐIỀU · SỬA DÒNG XE KHÁCH TỪ BÀN · THẺ NHIỀU XE ─────────────────────────
  // user: "đơn key một ngày nhưng điều ngày khác — không tự động được, user review trước khi tự ghép" · "config dòng xe ngay trên bàn,
  // đổi KÊNH thì kho làm sai" · "10 tấn có thể 8 + 2 tấn, luôn so tổ hợp" (Xuất kho vẫn một biển — chấp nhận lệch)
  await cleanupTrips()
  {
    // Fixture SẠCH cho [15]: các mục trước đã đánh dấu OD1 đã xuất ([10p]), đổi / xoá OD3, đổi kiểu đi khách ⇒ dựng lại
    // đúng 3 OD như lúc đầu gói (lượt đầu 27/09 dùng lại trạng thái cũ nên pool ra OD5 thay OD3 và cả dây 15b–15f đổ theo)
    await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.QA61OD*`).catch(() => {})
    for (let i = 0; i < 3; i++) {
      const ward = i < 2 ? W1 : W2
      await restWrite('Customer', 'PATCH', `ship_to_code=eq.${SHIP[i]}`, { dispatch_vehicles: ALLV, ward_code: ward, is_active: true })
      await restWrite('erp_outbound_orders', 'POST', null, {
        id: crypto.randomUUID(), od_number: OD[i], od_item: '10', material_code: FIX.MAT_POOL, qty_base: PAL[i] * perPallet,
        ship_to_code: SHIP[i], ship_to_name: `QA61 NPP ${i + 1}`, ward_code: ward, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
        source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
      })
    }
    const c1 = (await restAll('Customer', `select=id&ship_to_code=eq.${SHIP[0]}`))[0]
    const next = (() => { const d = new Date(`${DAY}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) })()
    const pR0 = await api('/tms/dispatch/plan', 'POST', PLAN_BODY)
    let PR = pR0.j?.data
    const poolOds = (p) => [...new Set((p?.pool ?? []).map(o => o.od_number))].sort()
    const pid = (p) => p && p.id   // KHÔNG viết ${PR?.id} trong đường dẫn: thước độ phủ đọc đường dẫn tới dấu '?' đầu tiên
    check('15a. Lập (bước 1 = bảng XEM ĐƠN) → 201, máy CHƯA ghép (0 xe), cả 3 OD nằm khung chờ (tab Điều) nguyên OD, chưa có mốc máy lập',
      pR0.s === 201 && (PR?.trips ?? []).length === 0 && JSON.stringify(poolOds(PR)) === JSON.stringify([...OD].sort()) && (PR?.pool ?? []).every(o => !o.part_of)
      && PR?.params?.baseline == null,
      `http=${pR0.s} ${pR0.j?.error?.message ?? ''} trips=${(PR?.trips ?? []).length} pool=${poolOds(PR).join(',')} baseline=${JSON.stringify(PR?.params?.baseline)}`)
    // 07/10 (user: "đơn không tick ở lại Chờ điều"): khung chờ tách hai theo mốc reviewed_at — dòng có mốc thuộc kế hoạch, chưa mốc = CHỜ
    // ĐIỀU. Bản trước 07/10 "Tối ưu lại" không cờ ghép CẢ khung chờ (phép cũ khoá đúng điều đó: pool 0 sau lượt ghép) ⇒ phép này đỏ trên bản cũ.
    const PR0id = pid(PR)
    const rowAt = (p, od) => [...(p?.trips ?? []).flatMap(t => t.ods), ...(p?.pool ?? [])].find(o => o.od_number === od)
    const waiting = (p, od) => { const r = rowAt(p, od); return !!r && !r.trip_id && !r.reviewed_at }
    const r1u = (PR?.pool ?? []).find(o => o.od_number === OD[0])
    const mvU = await api(`/tms/dispatch/plans/${PR0id}/move`, 'POST', { ids: [r1u?.id], to: 'new' })
    const roU = await api(`/tms/dispatch/plans/${PR0id}/reoptimize`, 'POST', {})
    // nút "Xem đơn" khi kế hoạch đang mở: trả lại ĐÚNG kế hoạch đó (không thay — xe OD1 còn nguyên)
    const reuse = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, reuse: true })
    const unp = await api(`/tms/dispatch/plans/${PR0id}/move`, 'POST', { ids: [rowAt(roU.j?.data, OD[0])?.id], to: 'unplan' })
    const roWait = await api(`/tms/dispatch/plans/${PR0id}/reoptimize`, 'POST', {})
    const legacy = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, review_first: false })
    PR = legacy.j?.data
    check('15a2. Đơn không tick ở lại CHỜ ĐIỀU: kéo OD1 vào "Xe mới" → 200 (OD1 nhận mốc) · "Tối ưu lại" không cờ → 200 chỉ OD1 trên xe, OD2 + OD3 vẫn khung chờ KHÔNG mốc · Xem đơn (reuse) → 200 đúng kế hoạch đang mở, còn xe · "Trả về Chờ điều" OD1 → 200 về khung chờ không mốc · "Tối ưu lại" khi chỉ còn Chờ điều → 422 NOTHING_TO_OPTIMIZE · lập lại (bản cũ review_first=false) → 201 vẫn 0 xe',
      mvU.s === 200 && roU.s === 200 && (roU.j?.data?.trips ?? []).filter(t => t.ods.length).length === 1 && !!rowAt(roU.j?.data, OD[0])?.trip_id && !!rowAt(roU.j?.data, OD[0])?.reviewed_at
      && waiting(roU.j?.data, OD[1]) && waiting(roU.j?.data, OD[2])
      && reuse.s === 200 && reuse.j?.data?.reused === true && reuse.j?.data?.id === PR0id && (reuse.j?.data?.trips ?? []).some(t => t.ods.length)
      && unp.s === 200 && waiting(unp.j?.data, OD[0]) && roWait.s === 422 && roWait.j?.error?.code === 'NOTHING_TO_OPTIMIZE'
      && legacy.s === 201 && (PR?.trips ?? []).length === 0,
      `move=${mvU.s}/${mvU.j?.error?.code ?? ''} reopt=${roU.s} ${(roU.j?.error?.message ?? '').slice(0, 60)} xe=${(roU.j?.data?.trips ?? []).filter(t => t.ods.length).length} chờ=${[1, 2].map(i => waiting(roU.j?.data, OD[i])).join(',')} reuse=${reuse.s}/${reuse.j?.data?.reused}/${reuse.j?.data?.id === PR0id} unplan=${unp.s}/${waiting(unp.j?.data, OD[0])} ${unp.j?.error?.message ?? ''} reoptChờ=${roWait.s}/${roWait.j?.error?.code ?? ''} legacy=${legacy.s} trips=${(PR?.trips ?? []).length}`)
    const r3 = (PR?.pool ?? []).find(o => o.od_number === OD[2])
    const hBad = await api(`/tms/dispatch/plans/${pid(PR)}/hold`, 'POST', { ids: [r3?.id], until: DAY, reason: 'QA hẹn' })
    // Bảng Xem đơn (27/09 tối): Điều → "Không điều" (lý do TUỲ CHỌN) → đổi sang "Không điều ngày này" theo SỐ OD (OD đã rời kế hoạch)
    const hNever = await api(`/tms/dispatch/plans/${pid(PR)}/hold`, 'POST', { ids: [r3?.id], until: null })
    // 05/10: tab dấu tay đọc thẳng sổ dấu (GET /marks) — dấu KHÔNG chép vào params.excluded nữa
    const mkNever = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=NEVER`)
    const exN = (mkNever.j?.data?.rows ?? []).find(x => x.od_number === OD[2])
    // 03/10 tối: hoãn theo SỐ OD nay nhận cả OD CHƯA hoãn miễn thuộc plant (đơn quá cửa sổ 14 ngày không có `ids`) → 200, rồi bỏ hoãn
    // ngay để các phép sau giữ nguyên trạng thái; OD không có trong ZSD02 của kho → 404 OD_NOT_FOUND
    const hNotHeld = await api(`/tms/dispatch/plans/${pid(PR)}/hold`, 'POST', { od_numbers: ['QA61KHONGCO'], until: next })
    const hFree = await api(`/tms/dispatch/plans/${pid(PR)}/hold`, 'POST', { od_numbers: [OD[1]], until: next, reason: 'QA hoãn theo số OD' })
    const hFreeRow = (await restAll('dispatch_od_hold', `select=hold_until&warehouse_id=eq.${WH}&od_number=eq.${OD[1]}`))[0]
    await api(`/tms/dispatch/plans/${pid(PR)}/unhold`, 'POST', { od_numbers: [OD[1]] })
    const hOk = await api(`/tms/dispatch/plans/${pid(PR)}/hold`, 'POST', { od_numbers: [OD[2]], until: next, reason: 'QA NPP hẹn ngày sau' })
    PR = hOk.j?.data
    const holdRow = (await restAll('dispatch_od_hold', `select=od_number,hold_until,reason&warehouse_id=eq.${WH}&od_number=eq.${OD[2]}`))
    const mkDay = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=DAY`)
    const exH = (mkDay.j?.data?.rows ?? []).find(x => x.od_number === OD[2])
    check('15b. Chuyển trạng thái: ngày ≤ ngày lập → 400 · Điều→Không điều KHÔNG cần lý do → 200 (tab Không điều đọc sổ dấu: until null, kèm tên khách + ngày giao để bảng in dòng) · hoãn theo số OD không có trong ZSD02 kho → 404 OD_NOT_FOUND · OD CHƯA hoãn theo số OD → 200 ghi sổ (03/10: đơn quá 14 ngày) · Không điều→Không điều ngày này theo số OD → 200, sổ hoãn MỘT dòng mang ngày mới + lý do',
      hBad.s === 400 && hNever.s === 200 && mkNever.s === 200 && exN?.kind === 'NEVER' && exN?.hold_until === null && exN?.reason === 'Không điều' && exN?.ship_to_name === 'QA61 NPP 3' && exN?.delivery_date === DAY
      && hNotHeld.s === 404 && hNotHeld.j?.error?.code === 'OD_NOT_FOUND' && hFree.s === 200 && hFreeRow?.hold_until === next
      && hOk.s === 200 && !poolOds(PR).includes(OD[2]) && holdRow.length === 1 && holdRow[0]?.hold_until === next
      && mkDay.s === 200 && exH?.kind === 'DAY' && exH?.hold_until === next && exH?.reason === 'QA NPP hẹn ngày sau' && exH?.ship_to_name === 'QA61 NPP 3'
      && !!exN?.marked_by && !!exN?.marked_at && !!exH?.marked_by && !!exH?.marked_at,   // 05/10: tab Chung phải có dấu vết ai đưa vào
      `bad=${hBad.s} never=${hNever.s}/${mkNever.s} ${hNever.j?.error?.message ?? mkNever.j?.error?.message ?? ''} exN=${JSON.stringify(exN)} notFound=${hNotHeld.s}/${hNotHeld.j?.error?.code} free=${hFree.s}/${hFreeRow?.hold_until} ok=${hOk.s} ${hOk.j?.error?.message ?? ''} pool=${poolOds(PR).join(',')} row=${JSON.stringify(holdRow)} day=${mkDay.s} ex=${JSON.stringify(exH)}`)
    // 05/10 (user: "bản chất nó bị loại bỏ khỏi kế hoạch"): dấu tay KHÔNG nằm trong kế hoạch — trước đó mỗi kế hoạch về sau mang theo mọi
    // đơn từng đánh dấu (params.excluded HELD / OUTSIDE_APP chỉ tăng). Số đếm ba tab trả cả khi không xin dòng; chi tiết OD mang dấu mở được.
    const mkCnt = await api(`/tms/dispatch/plans/${pid(PR)}/marks`)
    const mkBad = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=XYZ`)
    const odMarked = await api(`/tms/dispatch/plans/${pid(PR)}/ods/${OD[2]}`)
    // 05/10 tối: dấu tăng theo lịch sử ⇒ server trả `limit` dấu gần nhất + `total`; `q` tìm trong TOÀN BỘ sổ dấu (số đếm tính trong DB)
    const mkQ = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=DAY&q=${encodeURIComponent(OD[2].slice(-4))}`)
    const mkQNo = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=DAY&q=QA61KHONGKHOP`)
    const mkQLong = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=DAY&q=${'x'.repeat(101)}`)
    check('15b2. Dấu tay KHÔNG chép vào kế hoạch: params.excluded không có HELD · GET /marks không kind → số đếm DAY 1, không dòng, limit 1000 · kind lạ → 400 · chi tiết OD mang dấu (không nằm trong kế hoạch) → 200 · tìm q theo đuôi số OD → đúng OD đó, total 1 · q không khớp → 0 dòng, total 0 · q > 100 ký tự → 400',
      !(PR?.params?.excluded ?? []).some(x => x.kind === 'HELD' || x.kind === 'OUTSIDE_APP') && mkCnt.s === 200 && mkCnt.j?.data?.counts?.DAY === 1 && (mkCnt.j?.data?.rows ?? []).length === 0
      && mkCnt.j?.data?.limit === 1000
      && mkBad.s === 400 && odMarked.s === 200 && (odMarked.j?.data?.lines ?? []).length >= 1
      && mkQ.s === 200 && (mkQ.j?.data?.rows ?? []).map(x => x.od_number).join(',') === OD[2] && mkQ.j?.data?.total === 1
      && mkQNo.s === 200 && (mkQNo.j?.data?.rows ?? []).length === 0 && mkQNo.j?.data?.total === 0 && mkQLong.s === 400,
      `kinds=${JSON.stringify((PR?.params?.excluded ?? []).map(x => x.kind))} cnt=${mkCnt.s}/${JSON.stringify(mkCnt.j?.data?.counts)} limit=${mkCnt.j?.data?.limit} rows=${(mkCnt.j?.data?.rows ?? []).length} bad=${mkBad.s} od=${odMarked.s} ${odMarked.j?.error?.code ?? ''} q=${mkQ.s}/${(mkQ.j?.data?.rows ?? []).map(x => x.od_number).join(',')}/${mkQ.j?.data?.total} qNo=${mkQNo.s}/${(mkQNo.j?.data?.rows ?? []).length}/${mkQNo.j?.data?.total} qLong=${mkQLong.s}`)
    const syncH = await api(`/tms/dispatch/plans/${pid(PR)}/sync`)
    const pAgain = await api('/tms/dispatch/plan', 'POST', PLAN_BODY)
    PR = pAgain.j?.data
    const mkAgain = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=DAY`)
    check('15c. Dấu hoãn GIỮ qua lần nạp / lập lại: "OD mới" không đếm OD3 · lập lại không đưa OD3 vào · kế hoạch mới vẫn liệt kê OD3 ở tab Không điều ngày này (sổ dấu), không chép vào params',
      syncH.s === 200 && !(syncH.j?.data?.new_od_numbers ?? []).includes(OD[2]) && pAgain.s === 201 && !poolOds(PR).includes(OD[2])
      && (mkAgain.j?.data?.rows ?? []).some(x => x.od_number === OD[2]) && !(PR?.params?.excluded ?? []).some(x => x.od_number === OD[2]),
      `sync=${syncH.s} new=${JSON.stringify(syncH.j?.data?.new_od_numbers)} again=${pAgain.s} pool=${poolOds(PR).join(',')} marks=${mkAgain.s}/${(mkAgain.j?.data?.rows ?? []).map(x => x.od_number).join(',')}`)
    const r1 = (PR?.pool ?? []).find(o => o.od_number === OD[0])
    const rs = await api(`/tms/dispatch/plans/${pid(PR)}/reoptimize`, 'POST', { ids: [r1?.id] })
    PR = rs.j?.data
    const rowNow = (p, od) => [...(p?.trips ?? []).flatMap(t => t.ods), ...(p?.pool ?? [])].find(o => o.od_number === od)
    check('15d. "Ghép phần đã chọn": chỉ OD1 lên xe (vết người ghép) · OD2 vẫn ở khung chờ · lần ghép đầu thành mốc máy lập',
      rs.s === 200 && (PR?.trips ?? []).length === 1 && !!tripOfOd(PR, OD[0]) && poolOds(PR).join(',') === OD[1] && PR?.params?.baseline?.trips === 1
      && !!rowNow(PR, OD[0])?.reviewed_at && !!rowNow(PR, OD[0])?.reviewed_by,
      `http=${rs.s} ${rs.j?.error?.message ?? ''} trips=${(PR?.trips ?? []).length} pool=${poolOds(PR).join(',')} base=${JSON.stringify(PR?.params?.baseline)}`)
    // 01/10 (Ba Vì: xe #2/#10 trống mà vẫn 3,3 pallet · 812 k, đếm Non tải): Không điều rút HẾT đơn của xe ⇒ xe bị bỏ, không để xe trống số cũ
    const r1t = rowNow(PR, OD[0])
    const hT = await api(`/tms/dispatch/plans/${pid(PR)}/hold`, 'POST', { ids: [r1t?.id], until: next, reason: 'QA rút hết xe' })
    const PH = hT.j?.data
    const holdT = (await restAll('dispatch_od_hold', `select=hold_until&warehouse_id=eq.${WH}&od_number=eq.${OD[0]}`))[0]
    check('15d2. Không điều OD duy nhất của một xe → xe đó bị BỎ (held.trips_removed = 1, 0 xe, summary.empty_trips = 0), OD vào sổ hoãn',
      hT.s === 200 && hT.j?.data?.held?.trips_removed === 1 && (PH?.trips ?? []).length === 0 && (PH?.summary?.empty_trips ?? 0) === 0 && holdT?.hold_until === next,
      `http=${hT.s} ${hT.j?.error?.message ?? ''} removed=${hT.j?.data?.held?.trips_removed} trips=${(PH?.trips ?? []).length} empty=${PH?.summary?.empty_trips}`)
    const evHold = await restAll('outbound_events', `select=event_type,actor,detail&group_code=like.${PREFIX}*&event_type=eq.PLAN_TRIP_DISCARDED&detail=like.*hoãn*`)
    check('15d3. Xe bị bỏ vì hết đơn sau khi hoãn ghi vết PLAN_TRIP_DISCARDED nêu lý do "hoãn" (19/10)', evHold.length >= 1 && !!evHold[0]?.actor, `n=${evHold.length} ${evHold[0]?.detail ?? ''}`)
    // trả về trạng thái sau 15d cho các phép sau: bỏ hoãn OD1 → về khung chờ → ghép riêng OD1 lên xe
    await api(`/tms/dispatch/plans/${pid(PR)}/unhold`, 'POST', { od_numbers: [OD[0]] })
    const prBack = await api(`/tms/dispatch/plans/${pid(PR)}`)
    const r1b = (prBack.j?.data?.pool ?? []).find(o => o.od_number === OD[0])
    PR = (await api(`/tms/dispatch/plans/${pid(PR)}/reoptimize`, 'POST', { ids: [r1b?.id] })).j?.data ?? PR
    const uOk = await api(`/tms/dispatch/plans/${pid(PR)}/unhold`, 'POST', { od_numbers: [OD[2]] })
    PR = uOk.j?.data
    const uAgain = await api(`/tms/dispatch/plans/${pid(PR)}/unhold`, 'POST', { od_numbers: [OD[2]] })
    const holdLeft = (await restAll('dispatch_od_hold', `select=id&warehouse_id=eq.${WH}&od_number=eq.${OD[2]}`)).length
    const mkLeft = await api(`/tms/dispatch/plans/${pid(PR)}/marks?kind=DAY`)
    check('15e. Bỏ hoãn → OD3 về NGAY khung chờ ở CHỜ ĐIỀU (không mốc — 07/10: tick + Tạo kế hoạch mới vào kế hoạch), sổ hoãn trống, tab Không điều ngày này hết OD3 · bỏ hoãn lần hai → 404',
      uOk.s === 200 && uOk.j?.data?.unheld?.back_to_pool === 1 && poolOds(PR).includes(OD[2]) && !rowNow(PR, OD[2])?.trip_id && !rowNow(PR, OD[2])?.reviewed_at && holdLeft === 0
      && mkLeft.s === 200 && !(mkLeft.j?.data?.rows ?? []).some(x => x.od_number === OD[2]) && uAgain.s === 404,
      `ok=${uOk.s} ${uOk.j?.error?.message ?? ''} back=${uOk.j?.data?.unheld?.back_to_pool} pool=${poolOds(PR).join(',')} rev=${rowNow(PR, OD[2])?.reviewed_at} left=${holdLeft} marks=${(mkLeft.j?.data?.rows ?? []).map(x => x.od_number).join(',')} again=${uAgain.s}`)
    // BẢNG XEM ĐƠN (27/09 khuya, user: "thiếu SO, người tạo, ghi chú, thùng, loại kho… cần xem được detail"): thông tin SAP
    // từng OD gọi riêng; "Không điều ngày này" đã tới ngày ⇒ OD về Điều kèm ghi chú lần hoãn trước (giả lập dấu hôm qua hẹn tới hôm nay)
    const hPrev = await restWrite('dispatch_od_hold', 'POST', null, { id: crypto.randomUUID(), warehouse_id: WH, od_number: OD[1], hold_until: DAY, reason: 'QA61 hẹn hôm nay', created_by: 'QA61', updated_at: nowIso() })
    const rv = await api(`/tms/dispatch/plans/${pid(PR)}/review`)
    const i1 = rv.j?.data?.ods?.[OD[0]], i2 = rv.j?.data?.ods?.[OD[1]]
    await restWrite('dispatch_od_hold', 'DELETE', `warehouse_id=eq.${WH}&od_number=eq.${OD[1]}`)
    const dOd = await api(`/tms/dispatch/plans/${pid(PR)}/ods/${OD[0]}`)
    const dFor = await api(`/tms/dispatch/plans/${pid(PR)}/ods/QA61KHONGCO`)
    check('15m. Xem đơn: /review có đủ 3 OD kèm SL quy đổi > 0 + số dòng · OD2 hết "Không điều ngày này" mang ghi chú lần hoãn trước · chi tiết OD1 → dòng ZSD02 + quy cách mã · OD không thuộc kế hoạch → 404',
      hPrev.ok !== false && rv.s === 200 && OD.every(o => !!rv.j?.data?.ods?.[o]) && Number(i1?.qty_conv) > 0 && i1?.lines >= 1
      && i2?.held_before?.until === DAY && i2?.held_before?.reason === 'QA61 hẹn hôm nay'
      && dOd.s === 200 && (dOd.j?.data?.lines ?? []).length >= 1 && (dOd.j?.data?.materials ?? []).length >= 1 && dFor.s === 404 && dFor.j?.error?.code === 'OD_NOT_IN_PLAN',
      `review=${rv.s} ${rv.j?.error?.message ?? ''} i1=${JSON.stringify(i1)?.slice(0, 160)} held=${JSON.stringify(i2?.held_before)} od=${dOd.s}/${(dOd.j?.data?.lines ?? []).length} foreign=${dFor.s}/${dFor.j?.error?.code}`)
    // SAP SỬA ĐƠN sau khi đã xem: cùng OD, SL đổi (OD1 đang trên xe 4 → 5 pallet) · ghi chú đổi (OD3 ở khung chờ)
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[0]}`, { qty_base: 5 * perPallet, updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { note_delivery: 'QA61 NPP hẹn giao sáng', updated_at: nowIso() })
    const syC = await api(`/tms/dispatch/plans/${pid(PR)}/sync`)
    const fC1 = (syC.j?.data?.flags ?? []).find(x => x.od_number === OD[0]), fC3 = (syC.j?.data?.flags ?? []).find(x => x.od_number === OD[2]), fC2 = (syC.j?.data?.flags ?? []).find(x => x.od_number === OD[1])
    const cfC = await api(`/tms/dispatch/plans/${pid(PR)}/confirm`, 'POST', {})
    check('15e2. SAP SỬA đơn sau khi xem → /sync cờ CHANGED: OD1 "sửa số lượng", OD3 "ghi chú đổi" kèm câu mới · OD2 không đổi thì không cờ · Xác nhận → 409 OD_CHANGED_IN_SAP nêu "Cập nhật theo SAP"',
      fC1?.kind === 'CHANGED' && /số lượng/.test(fC1?.info ?? '') && fC3?.kind === 'CHANGED' && /QA61 NPP hẹn giao sáng/.test(fC3?.info ?? '') && !fC2
      && cfC.s === 409 && cfC.j?.error?.code === 'OD_CHANGED_IN_SAP' && /Cập nhật theo SAP/.test(cfC.j?.error?.message ?? ''),
      `f1=${JSON.stringify(fC1)} f3=${JSON.stringify(fC3)} f2=${JSON.stringify(fC2)} confirm=${cfC.s}/${cfC.j?.error?.code}`)
    const tBefore = tripOfOd(PR, OD[0])
    const rsy = await api(`/tms/dispatch/plans/${pid(PR)}/resync-od`, 'POST', { od_number: OD[0] })
    const rsy3 = await api(`/tms/dispatch/plans/${pid(PR)}/resync-od`, 'POST', { od_number: OD[2] })
    const rsyNo = await api(`/tms/dispatch/plans/${pid(PR)}/resync-od`, 'POST', { od_number: 'QA61KHONGCO' })
    PR = rsy3.j?.data
    const syC2 = await api(`/tms/dispatch/plans/${pid(PR)}/sync`)
    const tAfter = tripOfOd(PR, OD[0])
    check('15e3. "Cập nhật theo SAP": OD1 ở NGUYÊN xe, 4 → 5 pallet, xe tính lại 5 pallet (cước 200.000 × 5) · OD3 ở khung chờ mang ghi chú mới · hết cờ CHANGED · OD không có → 404',
      rsy.s === 200 && rsy.j?.data?.resynced?.pallets_before === 4 && Number(rsy.j?.data?.resynced?.pallets_after) === 5 && tAfter?.id === tBefore?.id && Number(tAfter?.pallets) === 5 && Number(tAfter?.detail?.freight?.base) === PRICE_DA * 5
      && rsy3.s === 200 && rowNow(PR, OD[2])?.trip_id == null && rowNow(PR, OD[2])?.note === 'QA61 NPP hẹn giao sáng' && !(syC2.j?.data?.flags ?? []).some(x => x.kind === 'CHANGED') && rsyNo.s === 404,
      `r1=${rsy.s} ${rsy.j?.error?.message ?? ''} ${JSON.stringify(rsy.j?.data?.resynced)} same=${tAfter?.id === tBefore?.id} pal=${tAfter?.pallets} base=${tAfter?.detail?.freight?.base} r3=${rsy3.s} note=${rowNow(PR, OD[2])?.note} flags=${JSON.stringify(syC2.j?.data?.flags)} no=${rsyNo.s}`)
    // 15/10 — icon xe tải = NGOẠI LỆ "dòng xe được vào" CHỈ cho xe của dòng đó (user: "chỉ thay đổi cho chuyến đó thôi"); cấu hình GỐC của
    // khách KHÔNG đổi. Trước 15/10 cửa này ghi Customer.dispatch_vehicles — phép cũ khoá đúng hành vi đó (user không muốn) ⇒ viết lại.
    const rid = r => r && r.id   // không viết ${x?.id} trong đường dẫn (thước độ phủ đọc tới dấu '?')
    const row1 = rowNow(PR, OD[0]), row2 = rowNow(PR, OD[1]), t1 = tripOfOd(PR, OD[0])
    const cBefore = (await restAll('Customer', `select=dispatch_vehicles&id=eq.${c1.id}`))[0]
    const gV = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row1)}/vehicles`)
    const gNo = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${crypto.randomUUID()}/vehicles`)
    const tm = gV.j?.data?.trip?.vehicle_model_id ?? vmId   // dòng xe xe OD1 đang chạy — "xe khác" là dòng nào khác nó
    const pick = (gV.j?.data?.models ?? []).find(m => m.id !== tm)
    const pBad = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row1)}/vehicles`, 'PUT', { allowed_models: [crypto.randomUUID()] })
    const pEmpty = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row1)}/vehicles`, 'PUT', { allowed_models: [] })
    const pOk = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row1)}/vehicles`, 'PUT', { allowed_models: [pick?.id] })
    const cNow = (await restAll('Customer', `select=dispatch_vehicles&id=eq.${c1.id}`))[0]
    const tW = tripOfOd(pOk.j?.data, OD[0])
    const g2 = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row1)}/vehicles`)
    const pPool = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row2)}/vehicles`, 'PUT', { allowed_models: [tm] })
    const rst = await api(`/tms/dispatch/plans/${pid(PR)}/rows/${rid(row1)}/vehicles`, 'PUT', { allowed_models: null })
    PR = rst.j?.data ?? PR
    const tR = tripOfOd(rst.j?.data, OD[0])
    const am = (p, od) => JSON.stringify(rowNow(p, od)?.allowed_models)
    check('15f. Icon xe tải = NGOẠI LỆ chỉ xe đó (15/10): xem → 200 (cấu hình khách · xe đang chạy · dòng xe của kho, chưa ngoại lệ) · dòng lạ → 404 · dòng xe lạ → 400 · rỗng → 400 · lưu [xe khác] → 200: dòng OD1 chụp [xe khác], Customer KHÔNG đổi, xe OD1 cảnh báo "không được vào dòng xe", xem lại báo đang ngoại lệ · đơn ở khung chờ (OD2) → 200 chỉ đúng đơn đó · "Về theo cấu hình khách" → OD1 về như cấu hình, hết cảnh báo',
      gV.s === 200 && gV.j?.data?.od_number === OD[0] && gV.j?.data?.trip?.id === t1?.id && (gV.j?.data?.models ?? []).some(m => m.id === tm) && gV.j?.data?.exception === false && !!pick
      && gNo.s === 404 && pBad.s === 400 && pEmpty.s === 400
      && pOk.s === 200 && am(pOk.j?.data, OD[0]) === JSON.stringify([pick?.id]) && JSON.stringify(cNow?.dispatch_vehicles) === JSON.stringify(cBefore?.dispatch_vehicles)
      && /không được vào dòng xe/.test((tW?.detail?.warnings ?? []).join(' ')) && pOk.j?.data?.row_vehicles?.trip_seq === t1?.seq && g2.j?.data?.exception === true
      && pPool.s === 200 && pPool.j?.data?.row_vehicles?.trip_seq == null && am(pPool.j?.data, OD[1]) === JSON.stringify([tm]) && am(pPool.j?.data, OD[0]) === JSON.stringify([pick?.id])
      && rst.s === 200 && am(rst.j?.data, OD[0]) === JSON.stringify(gV.j?.data?.config) && !/không được vào dòng xe/.test((tR?.detail?.warnings ?? []).join(' ')),
      `get=${gV.s} ${gV.j?.error?.message ?? ''} exc=${gV.j?.data?.exception}/${g2.j?.data?.exception} no=${gNo.s} bad=${pBad.s} empty=${pEmpty.s} ok=${pOk.s} ${pOk.j?.error?.message ?? ''} cust=${JSON.stringify(cNow?.dispatch_vehicles) === JSON.stringify(cBefore?.dispatch_vehicles) ? 'giữ' : 'ĐỔI'} od1=${am(pOk.j?.data, OD[0])} warn=${(tW?.detail?.warnings ?? []).join(' | ').slice(0, 100)} pool=${pPool.s}/${am(pPool.j?.data, OD[1])} reset=${rst.s}/${am(rst.j?.data, OD[0]) === JSON.stringify(gV.j?.data?.config)}`)

    // THẺ NHIỀU XE: OD 14 pallet, khách chỉ được vào xe QA 9 pallet ⇒ KHÔNG tách OD, một thẻ 2 × xe QA (9 + 5), cước = Σ từng xe
    await cleanupTrips()
    await restWrite('Customer', 'PATCH', `id=eq.${c1.id}`, { dispatch_vehicles: { '*': [vmId] } })
    const OD11 = 'QA61OD11'
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: OD11, od_item: '10', material_code: FIX.MAT_POOL, qty_base: 14 * perPallet,
      ship_to_code: SHIP[0], ship_to_name: 'QA61 NPP 1', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
    const pMV = await mkPlan(PLAN_BODY)
    const PM = pMV.j?.data
    const tM = tripOfOd(PM, OD11)
    const parts = (PM?.trips ?? []).flatMap(t => t.ods).filter(o => o.od_number === OD11)
    check('15g. OD 14 pallet > xe 9 pallet được vào ⇒ MỘT thẻ, OD nguyên (không phần), 2 xe QA chia 9 + 5, cước = 200.000 × 14 (+ phụ phí), tải 77,8 %',
      pMV.s === 201 && parts.length === 1 && !parts[0].part_of && JSON.stringify(tM?.extra_vehicle_model_ids) === JSON.stringify([vmId])
      && (tM?.detail?.vehicles ?? []).map(v => Number(v.pallets)).join('+') === '9+5' && Number(tM?.detail?.freight?.base) === PRICE_DA * 14 && Number(tM?.load_pct) === 77.8,
      `http=${pMV.s} ${pMV.j?.error?.message ?? ''} parts=${parts.length} extra=${JSON.stringify(tM?.extra_vehicle_model_ids)} veh=${(tM?.detail?.vehicles ?? []).map(v => `${v.name}:${v.pallets}`).join(' + ')} base=${tM?.detail?.freight?.base} load=${tM?.load_pct}`)
    if (tM) {
      const one = await api(`/tms/dispatch/trips/${tM.id}`, 'PATCH', { vehicle_model_id: vmId })
      const two = await api(`/tms/dispatch/trips/${tM.id}`, 'PATCH', { vehicle_model_ids: [vmId, vmId] })
      const badIds = await api(`/tms/dispatch/trips/${tM.id}`, 'PATCH', { vehicle_model_ids: [vmId, 'd4c5d4c5-0000-4000-8000-000000000000'] })
      // 14/10 (user: "làm sai rule cần popup và ngăn chặn"): về MỘT xe 9 pallet cho 14 pallet = vượt trần ⇒ CHẶN (bản 27/09 cho về rồi cảnh báo)
      check('15h. Người chọn MỘT xe làm thẻ vượt tải → CHẶN 409 LOAD_EXCEEDED, thẻ giữ 2 xe · chọn 2 xe → chia 9 + 5 · dòng xe không có thật → 400',
        one.s === 409 && one.j?.error?.code === 'LOAD_EXCEEDED'
        && two.s === 200 && JSON.stringify(two.j?.data?.extra_vehicle_model_ids) === JSON.stringify([vmId]) && Number(two.j?.data?.load_pct) === 77.8 && badIds.s === 400,
        `one=${one.s} ${one.j?.error?.code ?? ''} ${(one.j?.error?.message ?? '').slice(0, 90)} two=${two.s} load=${two.j?.data?.load_pct} bad=${badIds.s}`)
      const cf = await api(`/tms/dispatch/plans/${PM.id}/confirm`, 'POST', {})
      const kl = await restAll('khvc_lines', `select=do_no,vehicle_model_id,extra_vehicle_model_ids&group_code=eq.${tM.group_code}`)
      const klist = await api(`/external/khvc?do_no=${OD11}`)
      const kRow = (klist.j?.data?.items ?? []).find(i => i.do_no === OD11)
      check('15i. Xác nhận → Kế hoạch xuất ghi dòng xe chính + xe PHỤ (ĐVVT booking đủ xe); danh sách Kế hoạch xuất trả tên xe phụ',
        cf.s === 200 && kl.length === 1 && kl[0].vehicle_model_id === vmId && JSON.stringify(kl[0].extra_vehicle_model_ids) === JSON.stringify([vmId]) && (kRow?.extra_vehicle_models ?? []).length === 1,
        `confirm=${cf.s} ${cf.j?.error?.message ?? ''} kl=${JSON.stringify(kl)} list=${klist.s} extra=${JSON.stringify(kRow?.extra_vehicle_models)}`)
      // "gom là để TÍNH CƯỚC" (user 27/09 tối): cước dự tính trên CHUYẾN XUẤT KHO phải là Σ các xe của thẻ — bản trước chỉ tính
      // xe chính ⇒ 14 pallet trên một xe 9 pallet: tải 155,6 %, không có danh sách xe
      const gM = (await restAll('GroupDeliveryOrder', `select=freight_estimated,freight_detail&group_code=eq.${tM.group_code}`))[0]
      const gv = gM?.freight_detail?.vehicles ?? []
      check('15j. Chuyến Xuất kho của thẻ 2 xe: cước dự tính = Σ 2 xe (9 + 5 pallet), % tải theo sức chứa cộng 18 pallet = 77,8 %, cùng số với thẻ điều vận',
        !!gM && gv.length === 2 && gv.map(v => Number(v.pallets)).join('+') === '9+5' && Number(gM?.freight_detail?.load?.pct) === 77.8 && Number(gM?.freight_estimated) === Number(tM?.freight_estimated ?? two.j?.data?.freight_estimated),
        `gdo=${JSON.stringify({ f: gM?.freight_estimated, veh: gv.map(v => v.pallets), load: gM?.freight_detail?.load?.pct, reason: gM?.freight_detail?.reason })} thẻ=${two.j?.data?.freight_estimated}`)
    } else check('15h. Fixture: OD11 phải có xe ở [15g]', false)

    // [15g2] (07/10, user: "dòng xe pallet, container sẽ không ghép xe, chỉ Xá, SCA" · "khai như các tính năng khác: cha → con → kho" ·
    // OD quá xe ⇒ "để ở khung chờ"): dòng xe QA KHÔNG được ghép nhiều xe ⇒ OD 14 pallet > xe 9 không thành thẻ 2 xe, không bị tách — nằm
    // khung chờ kèm params.too_big; kho khai riêng "được ghép" ⇒ danh sách in giá trị hiệu lực theo kho + Tối ưu lại ra lại thẻ 2 xe
    // (tầng kho thắng tầng dòng xe). Bản cũ: OD11 lên thẻ 2 xe bất kể cấu hình ⇒ phép đỏ.
    await cleanupTrips()
    const offM = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { allow_multi_vehicle: false })
    const pNo = await mkPlan(PLAN_BODY)
    const tbNo = pNo.j?.data?.params?.too_big?.[OD11]
    const onTripNo = !!tripOfOd(pNo.j?.data, OD11)
    const inPoolNo = (pNo.j?.data?.pool ?? []).some(o => o.od_number === OD11 && !o.trip_id)
    const whOn = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { allow_multi_vehicle: true })
    const vmAtWh = ((await api(`/tms/vehicle-models?warehouse_id=${WH}`)).j?.data?.items ?? []).find(m => m.id === vmId)
    const pNoId = pNo.j?.data?.id ?? ''
    const reM = pNoId ? await api(`/tms/dispatch/plans/${pNoId}/reoptimize`, 'POST', {}) : { s: 0, j: null }
    const tReM = tripOfOd(reM.j?.data, OD11)
    check('15g2. Dòng xe KHÔNG ghép nhiều xe ⇒ OD 14 pallet không thành thẻ 2 xe, không tách — ở khung chờ kèm params.too_big (xe · % · trần); kho khai riêng "được ghép" ⇒ danh sách in hiệu lực theo kho, Tối ưu lại ra lại thẻ 2 xe',
      offM.s === 200 && pNo.s === 201 && !onTripNo && inPoolNo && tbNo?.vehicle === 'QA61 Xe 9 Pallet' && Number(tbNo?.pct) === 155.6 && Number(tbNo?.max) === 100
      && [200, 201].includes(whOn.s) && vmAtWh?.multi_vehicle === true   // 201 = kho chưa có dòng riêng, vừa tạo && (vmAtWh?.wh_fields ?? []).includes('allow_multi_vehicle')
      && reM.s === 200 && (tReM?.detail?.vehicles ?? []).length === 2,
      `tắt=${offM.s} lập=${pNo.s} ${pNo.j?.error?.message ?? ''} trênXe=${onTripNo} khungChờ=${inPoolNo} too_big=${JSON.stringify(tbNo)} kho=${whOn.s} ${whOn.j?.error?.message ?? ''} hiệuLực=${vmAtWh?.multi_vehicle} riêng=${JSON.stringify(vmAtWh?.wh_fields)} tốiƯu=${reM.s} ${reM.j?.error?.message ?? ''} xe=${(tReM?.detail?.vehicles ?? []).length}`)
    await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'DELETE').catch(() => {})
    await api(`/tms/vehicle-models/${vmId}`, 'PUT', { allow_multi_vehicle: true }).catch(() => {})

    // [15g3] (08/10, user: "config TMS ở kho là không phù hợp — chuyển sang dòng xe cha; dòng xe con chọn khác thì lấy theo con"):
    // "xe tuyến liên tỉnh — đường vòng tối đa %" theo thang kho → dòng xe → loại xe cha (như 15g2). Chỉ ghi trên dòng xe QA của gói —
    // loại xe cha là danh mục THẬT, không ghi (C49). Bản trước: dòng xe không nhận ô này (zod bỏ khoá lạ) ⇒ hiệu lực không đổi ⇒ phép đỏ.
    {
      const dBad = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { detour_pct: 150 })
      const dOn = await api(`/tms/vehicle-models/${vmId}`, 'PUT', { detour_pct: 15 })
      const shared = ((await api('/tms/vehicle-models')).j?.data?.items ?? []).find(m => m.id === vmId)
      const whOff = await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'PUT', { detour_pct: 0 })
      const atWh = ((await api(`/tms/vehicle-models?warehouse_id=${WH}`)).j?.data?.items ?? []).find(m => m.id === vmId)
      check('15g3. Xe tuyến (đường vòng %) theo thang dòng xe: 150 → 400 · dòng xe khai 15 ⇒ hiệu lực 15 · kho khai 0 ⇒ tắt tại kho, ô riêng "detour_pct", bản Chung vẫn 15',
        dBad.s === 400 && dOn.s === 200 && Number(shared?.detour_eff) === 15 && [200, 201].includes(whOff.s) && atWh?.detour_eff == null
          && (atWh?.wh_fields ?? []).includes('detour_pct') && Number(atWh?.shared?.detour_pct) === 15,
        `150=${dBad.s} 15=${dOn.s} chung=${shared?.detour_eff} kho=${whOff.s} ${whOff.j?.error?.message ?? ''} hiệuLựcKho=${atWh?.detour_eff} riêng=${JSON.stringify(atWh?.wh_fields)} chungTạiKho=${atWh?.shared?.detour_pct}`)
      await api(`/tms/vehicle-models/${vmId}/warehouses/${WH}`, 'DELETE').catch(() => {})
      await api(`/tms/vehicle-models/${vmId}`, 'PUT', { detour_pct: null }).catch(() => {})
    }

    // HAI NGƯỜI CÙNG BẤM "Xác nhận … đơn & ghép xe" (check-app 27/09 tối: Bàu Bàng 173 OD ⇒ 150 xe, MỌI OD nằm hai xe, cả hai
    // lượt 200). Bước này nay bắt buộc nên ai mở bàn cũng bấm nó ⇒ chỉ MỘT lượt được chạy, lượt kia 409, mỗi OD đúng một chỗ.
    //
    // ⚠ TÁCH LÀM HAI PHÉP (28/09) — đòi "đúng một lượt 409" từ một cuộc ĐUA là đòi thứ không nắm được:
    // hai lời gọi song song chỉ CHỒNG NHAU khi lượt sau tới lúc lượt đầu còn đang chạy. Fixture này có 4 OD nên máy ghép
    // xong trong khoảng một giây, còn lượt thứ hai trên Vercel có thể phải chờ dựng một instance mới ⇒ đêm 28/09 hai lượt
    // đi NỐI ĐUÔI: cả hai 200, dữ liệu vẫn đúng (4 OD · 4 dòng · 0 trùng) mà cổng vẫn đỏ, email gửi về người dùng.
    //   [15k]  cuộc đua đo ĐÚNG THỨ ĐÃ HỎNG 27/09: mỗi OD nằm đúng MỘT dòng, MỘT chỗ — ghép hai lần là lòi ra ngay.
    //   [15k2] cửa "thuê kế hoạch" đo TẤT ĐỊNH: tự giữ chỗ (busy_until tương lai) rồi gọi ⇒ phải 409 PLAN_BUSY; thả ra
    //          thì lại chạy được (không kẹt vĩnh viễn). Đo trên Preview 28/09 cả hai nhánh: không giữ chỗ → cửa cho
    //          vào tận handler, giữ chỗ → PLAN_BUSY ⇒ phép kiểm phân biệt được thật, không phải câu luôn đúng.
    await cleanupTrips()
    const pK = await api('/tms/dispatch/plan', 'POST', PLAN_BODY)
    const kId = pK.j?.data?.id
    const kRes = await Promise.all([0, 1].map(() => api(`/tms/dispatch/plans/${kId}/reoptimize`, 'POST', { review_all: true })))
    // lập hỏng ⇒ kId rỗng ⇒ PostgREST 400 "uuid undefined" làm GÓI CHẾT không nêu lý do (05/10) — báo thành phép đỏ có mã
    const kRows = kId ? await restAll('dispatch_trip_od', `select=od_number,trip_id,part_of&plan_id=eq.${kId}`) : []
    const kPlaces = new Map()
    for (const r of kRows) { const s = kPlaces.get(r.od_number) ?? new Set(); s.add(r.part_of ? `part:${r.trip_id}` : (r.trip_id ?? 'pool')); kPlaces.set(r.od_number, s) }
    const kDup = [...kPlaces].filter(([od, s]) => s.size > 1 || kRows.filter(r => r.od_number === od && !r.part_of).length > 1)
    check('15k. Hai người cùng "Xác nhận & ghép": mỗi OD đúng MỘT dòng, MỘT chỗ — máy KHÔNG ghép hai lần (lượt kia 409 hay nối đuôi 200 đều được)',
      kRes.some(r => r.s === 200) && kRes.every(r => r.s === 200 || (r.s === 409 && r.j?.error?.code === 'PLAN_BUSY')) && kDup.length === 0 && kPlaces.size > 0,
      `lập=${pK.s} ${pK.j?.error?.code ?? ''} ${(pK.j?.error?.message ?? '').slice(0, 120)} codes=${kRes.map(r => `${r.s}/${r.j?.error?.code ?? ''}`).join(' ')} OD=${kPlaces.size} dòng=${kRows.length} trùng=${kDup.map(([od]) => od).join(',')}`)

    // Cửa thuê kế hoạch, đo không qua đua: giữ chỗ 2 phút rồi gọi → phải bị chặn; thả ra → phải chạy lại được.
    await restWrite('dispatch_plan', 'PATCH', `id=eq.${kId}`, { busy_until: new Date(Date.now() + 120_000).toISOString(), busy_token: 'qa61-probe' })
    const kBusy = await api(`/tms/dispatch/plans/${kId}/reoptimize`, 'POST', { review_all: true })
    await restWrite('dispatch_plan', 'PATCH', `id=eq.${kId}`, { busy_until: new Date(Date.now() - 60_000).toISOString(), busy_token: null })
    const kFree = await api(`/tms/dispatch/plans/${kId}/reoptimize`, 'POST', { review_all: true })
    check('15k2. Kế hoạch đang có người thuê → lượt sau 409 PLAN_BUSY; thuê hết hạn → lại làm được (không kẹt vĩnh viễn)',
      kBusy.s === 409 && kBusy.j?.error?.code === 'PLAN_BUSY' && kFree.s === 200,
      `đang thuê=${kBusy.s}/${kBusy.j?.error?.code ?? ''} hết hạn=${kFree.s}/${kFree.j?.error?.code ?? ''} ${kFree.j?.error?.message ?? ''}`)

    // XE ĐANG CHỜ ĐVVT mà SAP sửa OD: ghi "ĐVVT nhận" bị chặn (đúng — tải cũ) nhưng "Cập nhật theo SAP" từng từ chối xe CHỜ ⇒
    // ngõ cụt, lối ra duy nhất là ghi "từ chối" dù ĐVVT đã nhận (check-app 27/09 tối). HA cần phản hồi (0b) ⇒ xe OD3 đứng CHỜ.
    await api(`/tms/transport-companies/${HA.id}`, 'PUT', { tender_required: true })   // cờ đọc LÚC CHỐT (các mục trước đã tắt)
    const cfK = await api(`/tms/dispatch/plans/${kId}/confirm`, 'POST', {})
    const PK = await planOf(kId)
    const tK3 = tripOfOd(PK, OD[2])
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { qty_base: 2 * perPallet, updated_at: nowIso() })
    const acc1 = await api(`/tms/dispatch/trips/${tK3?.id}/respond`, 'POST', { accept: true })
    const rsK = await api(`/tms/dispatch/plans/${kId}/resync-od`, 'POST', { od_number: OD[2] })
    const acc2 = await api(`/tms/dispatch/trips/${tK3?.id}/respond`, 'POST', { accept: true })
    const khK = await restAll('khvc_lines', `select=do_no&group_code=eq.${tK3?.group_code}`)
    check('15l. Xe CHỜ ĐVVT có OD bị SAP sửa: ghi nhận → 409 OD_CHANGED_IN_SAP · "Cập nhật theo SAP" làm được trên xe chờ (xe vẫn chờ, 3 → 2 pallet) · ghi nhận lại → 200, xe vào Kế hoạch xuất',
      cfK.s === 200 && tK3?.status === 'TENDERED' && acc1.s === 409 && acc1.j?.error?.code === 'OD_CHANGED_IN_SAP'
      && rsK.s === 200 && Number(rsK.j?.data?.resynced?.pallets_after) === 2 && tripOfOd(rsK.j?.data, OD[2])?.status === 'TENDERED' && acc2.s === 200 && khK.length === 1,
      `confirm=${cfK.s} xe=${tK3?.status} acc1=${acc1.s}/${acc1.j?.error?.code} resync=${rsK.s}/${rsK.j?.error?.code ?? ''} after=${rsK.j?.data?.resynced?.pallets_after} acc2=${acc2.s}/${acc2.j?.error?.code ?? ''} kh=${khK.length}`)
  }

  // [16] DẢI TẢI THEO DÒNG XE CHA (01/10, user: "rank theo %, chỉnh ngay trên bàn lúc Ghép / Lập lại, hiện lên bàn, có nút bỏ qua %").
  // Fixture 4 + 3 + 3 pallet trên xe 9: mặc định = 2 xe (7/9 · 3/9). Dải XEPALLET 80–115 % ⇒ trần xếp 10,35 pallet ⇒ máy GỘP cả ba
  // thành MỘT xe 10/9 = 111,1 % (không vượt — trong dải), và kho nhớ dải. Bypass ⇒ xếp theo 100 %: xe đó thành VƯỢT. Dải 200 % ⇒ 400.
  if (XEPALLET?.id) {
    await api(`/tms/transport-companies/${HA.id}`, 'PUT', { tender_required: false })
    await cleanupTrips()
    // Các mục trước đã sửa SL / thay OD / thêm OD11 14 pallet… nên tập OD lúc này không còn là 4 + 3 + 3 (lượt đầu 01/10: 9,5 + 3 + 2).
    // Dựng ĐÚNG fixture cho mục này: ẩn mọi OD QA61 cũ (OBSOLETE) rồi tạo 3 OD mới 4 / 3 / 3 pallet — cleanup xoá cả QA61* nên không rác.
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=like.QA61*`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    const OD16 = ['QA61OD16A', 'QA61OD16B', 'QA61OD16C']
    for (let i = 0; i < 3; i++) await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: OD16[i], od_item: '10', material_code: FIX.MAT_POOL, qty_base: PAL[i] * perPallet,
      ship_to_code: SHIP[i], ship_to_name: `QA61 NPP ${i + 1}`, ward_code: i < 2 ? W1 : W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
    const BAND = { [XEPALLET.id]: { min: 80, max: 115 } }
    // jsonb trả khoá theo thứ tự chữ cái ({max,min}) — so theo GIÁ TRỊ, đừng so chuỗi JSON
    const bandEq = (o, min, max) => Number(o?.[XEPALLET.id]?.min) === min && Number(o?.[XEPALLET.id]?.max) === max && Object.keys(o ?? {}).length === 1
    const p16 = await mkPlan({ ...PLAN_BODY, load_bands: BAND })
    const P16 = p16.j?.data
    let p16Id = P16?.id ?? ''   // máy quét độ phủ (coverage-surface) không đọc được `${P16?.id}` trong đường dẫn — dấu ? cắt chuỗi; [17] dọn rồi dựng lại ⇒ let
    const t16 = (P16?.trips ?? []).filter(t => t.ods?.length)
    const whB = (await restAll('Warehouse', `select=dispatch_load_bands&id=eq.${WH}`))[0]?.dispatch_load_bands
    // 08/10: dải chỉ số đếm "vượt tải" theo CÙNG luật (quá trần dải) — bản cũ đếm > 100 % nên xe 111,1 % trong dải 80–115 báo 1 vượt
    check('16a. Lập + ghép với dải XEPALLET 80–115 %: params.load_bands ghi đúng · 3 OD gộp MỘT xe 10/9 = 111,1 % không vượt (cả dải chỉ số: 0 vượt tải) · kho nhớ dải',
      p16.s === 201 && bandEq(P16?.params?.load_bands, 80, 115) && t16.length === 1 && Number(t16[0].load_pct) === 111.1
      && t16[0].oversize === false && t16[0].underload === false && Number(t16[0].detail?.load?.max_pct) === 115 && bandEq(whB, 80, 115)
      && P16?.summary?.overload === 0,
      `s=${p16.s} bands=${JSON.stringify(P16?.params?.load_bands)} xe=${t16.length} tải=${t16.map(t => `${t.load_pct}%/over=${t.oversize}/under=${t.underload}/max=${t.detail?.load?.max_pct}`).join(' ')} kho=${JSON.stringify(whB)} chỉ số vượt=${P16?.summary?.overload}`)
    const by1 = await api(`/tms/dispatch/plans/${p16Id}/params`, 'PATCH', { load_bypass: true })
    const tb = (by1.j?.data?.trips ?? []).filter(t => t.ods?.length)
    const by0 = await api(`/tms/dispatch/plans/${p16Id}/params`, 'PATCH', { load_bypass: false })
    const tb0 = (by0.j?.data?.trips ?? []).filter(t => t.ods?.length)
    check('16b. PATCH params bỏ qua dải: xe 111 % thành VƯỢT (trần 100), không ghép lại; bỏ bypass ⇒ lại trong dải (dải cũ còn giữ)',
      by1.s === 200 && by1.j?.data?.params?.load_bypass === true && tb.length === 1 && tb[0].oversize === true && Number(by1.j?.data?.summary?.oversize) === 1
      && by0.s === 200 && tb0.length === 1 && tb0[0].oversize === false && bandEq(by0.j?.data?.params?.load_bands, 80, 115),
      `bypass=${by1.s} over=${tb[0]?.oversize} sum=${by1.j?.data?.summary?.oversize} · bỏ bypass=${by0.s} over=${tb0[0]?.oversize} bands=${JSON.stringify(by0.j?.data?.params?.load_bands)}`)
    // [16a] làm kho NHỚ dải 80–115 ⇒ kế hoạch [17]–[19] lập sau (không gửi dải) đọc dải đó — từ 07/10 cận dưới bắt buộc nên OD1+OD2
    // (7/9 = 77,8 % < 80) và OD3 (33 %) không còn lên xe, 8 phép cần đơn trên xe nháp đỏ oan. Gói chạy với kho KHÔNG có dải mặc định.
    await restWrite('Warehouse', 'PATCH', `id=eq.${WH}`, { dispatch_load_bands: null })

  // ── [17] (03/10 tối — user: "double 2 lần cho kế hoạch đi hàng các ngày khác nhau ⇒ hậu quả nghiêm trọng"; "283 đơn bị nháp 30/09 giữ
  // dù chưa lên xe"; "lấy theo lịch sử app + dấu tay"; "sai lệch đơn hàng chưa sửa thì ngăn ở xuất hàng") ──
  // RÀO DB một đơn một ngày xuất (kể cả họ hàng) · khung chờ TỰ DO, xe thì khoá · Kéo về đây · dấu Ngoài app · đơn quá hạn · cổng SAP ở kho.
  {
    await cleanupTrips()
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { mat_doc: null, qty_issued_base: null, sync_status: 'ACTIVE', replaced_by_od: null, updated_at: nowIso() })
    // [18] hàng chờ "Cần xử lý" của điều vận (đợt 2) — tính theo KHO; chỉ soi dòng của fixture QA61 (kho Ba Vì thật có thể có việc thật)
    const decUrl = `/tms/dispatch/decisions?warehouse_id=${WH}`
    const qa61 = d => (d.j?.data?.rows ?? []).filter(r => String(r.od_number).startsWith('QA61') || String(r.group_code ?? '').startsWith(PREFIX))
    const pA = await mkPlan(PLAN_BODY)           // DAY: OD1+OD2 xe 1 (DA) · OD3 xe 2 (HA chờ)
    const A = pA.j?.data
    const cfA = await api(`/tms/dispatch/plans/${A?.id}/confirm`, 'POST', {})
    const khA = await restAll('khvc_lines', `select=do_no,group_code,export_date,gdo_id&group_code=like.${PREFIX}*`)
    const railErr = async (table, body) => { try { await restWrite(table, 'POST', null, body); return null } catch (e) { return String(e.message) } }
    const khRow = (od, gc, d) => ({ id: crypto.randomUUID(), group_code: gc, do_no: od, warehouse_code: QAWH.code, export_date: d, source: 'EXCEL', sync_status: 'ACTIVE', updated_at: nowIso() })
    const e1 = await railErr('khvc_lines', khRow(OD[0], 'QA61RAIL_X1', DAY2))
    const e2 = await railErr('khvc_lines', khRow(OD[0], 'QA61RAIL_X2', DAY))
    check('17a. RÀO DB: DO đã ở Kế hoạch xuất 16/03 mà ghi vào Kế hoạch xuất 17/03 (ghi thẳng PostgREST = cửa Excel / thêm tay) → 23505 OD_ALREADY_PLANNED · cùng ngày khác Số xe → cho',
      cfA.s === 200 && khA.some(k => k.do_no === OD[0]) && /OD_ALREADY_PLANNED/.test(e1 ?? '') && e2 === null,
      `confirm=${cfA.s} ${cfA.j?.error?.message ?? ''} e1=${(e1 ?? 'KHÔNG CHẶN').slice(0, 140)} e2=${e2 ? e2.slice(0, 80) : 'ok'}`)
    await restWrite('od_lineage', 'POST', null, { id: crypto.randomUUID(), old_od: OD[0], new_od: 'QA61ODNEW', kind: 'REPLACE', so_number: 'QA61SO', so_item: '10', updated_at: nowIso() })
    const e3 = await railErr('khvc_lines', khRow('QA61ODNEW', 'QA61RAIL_X3', DAY2))
    await restWrite('od_lineage', 'PATCH', `new_od=eq.QA61ODNEW`, { resolved_at: nowIso(), resolved_by: 'QA61', resolution: 'TEST', updated_at: nowIso() })
    const e4 = await railErr('khvc_lines', khRow('QA61ODNEW', 'QA61RAIL_X4', DAY2))
    check('17b. RÀO theo HỌ: DO mới thay cho DO đang ở KH xuất ngày khác → chặn, câu nêu "cùng họ" · quan hệ đã giải quyết → cho',
      /OD_ALREADY_PLANNED.*cùng họ/.test(e3 ?? '') && e4 === null, `e3=${(e3 ?? 'KHÔNG CHẶN').slice(0, 160)} e4=${e4 ? e4.slice(0, 80) : 'ok'}`)
    // cổng SAP ở KHO: chuyến Xuất kho của xe DA; DO1 bị SAP bỏ (mọi dòng OBSOLETE) ⇒ Bắt đầu chuyến 409 SAP_ISSUE_OPEN
    const gcA = khA.find(k => k.do_no === OD[0])?.group_code
    const gdoA = khA.find(k => k.do_no === OD[0])?.gdo_id ?? (gcA ? (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gcA}`))[0]?.id : null)
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[0]}`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    const st17 = gdoA ? await api(`/wms/outbound/${gdoA}/start`, 'POST', { license_plate: '29C12345' }) : { s: 0, j: null }
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[0]}`, { sync_status: 'ACTIVE', updated_at: nowIso() })
    check('17c. CỔNG SAP Ở KHO: chuyến có DO bị SAP bỏ (mọi dòng ZSD02 OBSOLETE) → Bắt đầu chuyến 409 SAP_ISSUE_OPEN nêu DO + đường gỡ (huỷ chuyến rồi điều lại)',
      st17.s === 409 && st17.j?.error?.code === 'SAP_ISSUE_OPEN' && (st17.j?.error?.message ?? '').includes(OD[0]) && /Bỏ bắt đầu/.test(st17.j?.error?.message ?? ''),
      `gdo=${gdoA ? 'có' : 'KHÔNG'} http=${st17.s} code=${st17.j?.error?.code} ${(st17.j?.error?.message ?? '').slice(0, 120)}`)
    // [17c2] (03/10, user chốt (b)) HỌ HÀNG ĐÃ ĐI: OD1 đã ở Kế hoạch xuất DAY (17a); SAP sinh ODSUP cùng dòng SO (cạnh AFTER_POST) giao DAY2
    // ⇒ nháp DAY2 thấy ODSUP ở khung chờ mang cờ KIN_SHIPPED (cứng — Xác nhận 409), rào DB chặn ODSUP vào Kế hoạch xuất DAY2;
    // "Xác nhận đơn bổ sung" ⇒ cạnh resolved (ai · SUPPLEMENT), cờ tắt, rào cho qua; OD lạ → 404; không có cạnh → 422 NOT_KIN
    const ODSUP = 'QA61ODSUP'
    await restWrite('erp_outbound_orders', 'POST', null, {
      id: crypto.randomUUID(), od_number: ODSUP, od_item: '10', material_code: FIX.MAT_POOL, qty_base: perPallet, so_number: 'QA61SOSUP', so_item: '10',
      ship_to_code: SHIP[0], ship_to_name: 'QA61 NPP 1', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY2, flow: 'SALE',
      source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(),
    })
    await restWrite('od_lineage', 'POST', null, { id: crypto.randomUUID(), old_od: OD[0], new_od: ODSUP, kind: 'AFTER_POST', so_number: 'QA61SOSUP', so_item: '10', updated_at: nowIso() })
    const pS = await api('/tms/dispatch/plan', 'POST', { warehouse_id: WH, plan_date: DAY2 })
    const SID = pS.j?.data?.id ?? ''
    const decK = await api(decUrl)   // [17c3] hàng chờ Cần xử lý phải thấy họ hàng đã đi TRƯỚC khi người quyết
    const syS = await api(`/tms/dispatch/plans/${SID}/sync`)
    const flS = (syS.j?.data?.flags ?? []).find(x => x.od_number === ODSUP)
    const rS = rowOf(pS.j?.data, ODSUP)
    // 24/10 (user chốt): máy KHÔNG tự ghép đơn họ hàng đã đi (kinPendingOds) — "Tối ưu lại" xem hết để ODSUP ở khung chờ; người kéo tay
    // vào "Xe mới" + Tối ưu lại (giữ đơn đã kéo, gán dòng xe) thì Xác nhận vẫn chặn 409. Bản 03/10 để máy tự ghép ODSUP lên xe.
    const roAll = rS ? await api(`/tms/dispatch/plans/${SID}/reoptimize`, 'POST', { review_all: true }) : { s: 0, j: null }
    const supOnTrip = ((await planOf(SID))?.trips ?? []).some(t => t.ods.some(o => o.od_number === ODSUP))
    const mvS0 = rS ? await api(`/tms/dispatch/plans/${SID}/move`, 'POST', { ids: [rS.id], to: 'new' }) : { s: 0, j: null }
    const mvS = mvS0.s === 200 ? await api(`/tms/dispatch/plans/${SID}/reoptimize`, 'POST', {}) : mvS0
    const cfS = await api(`/tms/dispatch/plans/${SID}/confirm`, 'POST', {})
    const eS1 = await railErr('khvc_lines', khRow(ODSUP, 'QA61RAIL_S1', DAY2))
    const sup404 = await api(`/tms/dispatch/plans/${SID}/confirm-supplement`, 'POST', { od_numbers: ['QA61KHONGCO'] })
    const sup422 = await api(`/tms/dispatch/plans/${SID}/confirm-supplement`, 'POST', { od_numbers: [OD[1]] })
    const supOk = await api(`/tms/dispatch/plans/${SID}/confirm-supplement`, 'POST', { od_numbers: [ODSUP] })
    const edge = (await restAll('od_lineage', `select=resolved_at,resolved_by,resolution&new_od=eq.${ODSUP}`))[0]
    const syS2 = await api(`/tms/dispatch/plans/${SID}/sync`)
    const decK2 = await api(decUrl)
    const eS2 = await railErr('khvc_lines', khRow(ODSUP, 'QA61RAIL_S2', DAY2))
    // RPC trả MỘT dòng mỗi (DO, Số xe) — OD1 còn dòng rào QA61RAIL_X2 của [17a]; tìm đúng Số xe đã chốt (05/10: kho QA61WH làm
    // "QA61RAIL…" xếp TRƯỚC Số xe thật theo thứ tự chữ, bản cũ lấy dòng đầu nên trượt)
    const kinRow = qa61(decK).find(r => r.kind === 'KIN' && r.od_number === OD[0] && r.group_code === gcA)
    check('17c3. Hàng chờ Cần xử lý (đợt 2): họ hàng đã đi ra dòng KIN (DO cũ · Số xe · DO mới cùng dòng SO) trước khi quyết · sau "Xác nhận đơn bổ sung" dòng hết',
      decK.s === 200 && !!kinRow && kinRow.group_code === gcA && (kinRow.new_ods ?? []).some(n => n.od === ODSUP) && decK2.s === 200 && !qa61(decK2).some(r => r.kind === 'KIN' && r.od_number === OD[0]),
      `dec=${decK.s} row=${JSON.stringify(kinRow ?? null)?.slice(0, 200)} after=${qa61(decK2).filter(r => r.kind === 'KIN').length}`)
    check('17c2. HỌ HÀNG ĐÃ ĐI: OD mới cùng dòng SO với OD đã đi → khung chờ nháp ngày khác, cờ KIN_SHIPPED nêu DO cũ + xe · Xác nhận 409 OD_CHANGED_IN_SAP · rào DB chặn vào KH xuất ngày khác · OD lạ 404 · không cạnh 422 NOT_KIN · "Xác nhận đơn bổ sung" → cạnh resolved SUPPLEMENT có người, cờ tắt, rào cho qua',
      pS.s === 201 && !!rS && flS?.kind === 'KIN_SHIPPED' && (flS?.info ?? '').includes(OD[0]) && !supOnTrip && mvS0.s === 200 && mvS.s === 200
      && cfS.s === 409 && cfS.j?.error?.code === 'OD_CHANGED_IN_SAP' && /OD_ALREADY_PLANNED/.test(eS1 ?? '')
      && sup404.s === 404 && sup422.s === 422 && sup422.j?.error?.code === 'NOT_KIN'
      && supOk.s === 200 && supOk.j?.data?.supplement?.edges === 1 && !!edge?.resolved_at && edge?.resolution === 'SUPPLEMENT' && !!edge?.resolved_by
      && !(syS2.j?.data?.flags ?? []).some(x => x.od_number === ODSUP) && eS2 === null,
      `plan=${pS.s} inPool=${!!rS} flag=${JSON.stringify(flS ?? null)?.slice(0, 160)} roAll=${roAll.s} supOnTrip=${supOnTrip} move=${mvS0.s}/${mvS.s} ${mvS.j?.error?.message?.slice(0, 80) ?? ''} confirm=${cfS.s}/${cfS.j?.error?.code} ${cfS.s !== 409 ? (cfS.j?.error?.message ?? '').slice(0, 100) : ''}`
      + ` rail1=${(eS1 ?? 'KHÔNG CHẶN').slice(0, 60)} 404=${sup404.s} 422=${sup422.s}/${sup422.j?.error?.code} ok=${supOk.s} ${supOk.j?.error?.message ?? ''} edge=${JSON.stringify(edge ?? null)} flagAfter=${(syS2.j?.data?.flags ?? []).some(x => x.od_number === ODSUP)} rail2=${eS2 ? eS2.slice(0, 60) : 'ok'}`)
    await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${ODSUP}`).catch(() => {})
    await cleanupTrips()
    // khung chờ TỰ DO, xe thì khoá: nháp 16/03 và nháp 17/03 cùng kho đều thấy OD1 ở khung chờ; ghép ở A ⇒ OD rời khung chờ B
    const pA2 = await api('/tms/dispatch/plan', 'POST', PLAN_BODY)
    const pB = await api('/tms/dispatch/plan', 'POST', { warehouse_id: WH, plan_date: DAY2 })
    const A2 = pA2.j?.data, B = pB.j?.data
    const BID = B?.id ?? ''   // máy quét độ phủ không đọc được `${B?.id}` trong đường dẫn
    check('17d. Khung chờ TỰ DO: nháp 16/03 và nháp 17/03 cùng kho đều thấy OD1 ở khung chờ, không "nằm ở nháp ngày khác" (bản cũ giữ cả khung chờ)',
      pA2.s === 201 && pB.s === 201 && !!rowOf(A2, OD[0]) && !rowOf(A2, OD[0])?.trip_id && !!rowOf(B, OD[0]) && !rowOf(B, OD[0])?.trip_id && !(B?.params?.excluded ?? []).some(x => x.kind === 'OTHER_DRAFT'),
      `A=${pA2.s} B=${pB.s} ${pB.j?.error?.message ?? ''} inA=${!!rowOf(A2, OD[0])} inB=${!!rowOf(B, OD[0])} exB=${JSON.stringify((B?.params?.excluded ?? []).map(x => x.kind))}`)
    const rA = await api(`/tms/dispatch/plans/${A2?.id}/reoptimize`, 'POST', { review_all: true })
    const B2 = await planOf(B?.id)
    const rfB = await api(`/tms/dispatch/plans/${BID}/refresh-pool`, 'POST', {})
    const exB = (rfB.j?.data?.params?.excluded ?? []).find(x => x.od_number === OD[0])
    check('17e. OD lên xe ở nháp 16/03 ⇒ rời khung chờ nháp 17/03 ngay (trigger) · nạp lại thấy OTHER_DRAFT kèm ref (nháp A, xe #, người lập)',
      rA.s === 200 && !rowOf(B2, OD[0]) && exB?.kind === 'OTHER_DRAFT' && exB?.ref?.plan_id === A2?.id && Number(exB?.ref?.seq) >= 1 && /xe #/.test(exB?.info ?? ''),
      `reopt=${rA.s} ${rA.j?.error?.message ?? ''} inB=${!!rowOf(B2, OD[0])} ex=${JSON.stringify(exB ?? null)?.slice(0, 220)}`)
    const tB = crypto.randomUUID()
    await restWrite('dispatch_trip', 'POST', null, { id: tB, plan_id: B?.id, seq: 1, group_code: 'QA61RAIL_GB', status: 'DRAFT', created_at: nowIso(), updated_at: nowIso() })
    const e5 = await railErr('dispatch_trip_od', { id: crypto.randomUUID(), plan_id: B?.id, trip_id: tB, od_number: OD[0], lines: 1, updated_at: nowIso() })
    await restWrite('dispatch_trip', 'DELETE', `id=eq.${tB}`).catch(() => {})
    check('17f. RÀO DB: OD đang trên xe nháp 16/03 mà lên xe nháp 17/03 → 23505 OD_ON_OTHER_PLAN (nêu nháp, xe, người)', /OD_ON_OTHER_PLAN/.test(e5 ?? ''), (e5 ?? 'KHÔNG CHẶN').slice(0, 160))
    // Kéo về đây: B kéo OD3 từ xe A ⇒ A mất OD3 (xe rỗng tự bỏ), B có OD3 ở khung chờ, vết ở cả hai
    const pull = await api(`/tms/dispatch/plans/${BID}/pull-od`, 'POST', { od_number: OD[2] })
    const A3 = await planOf(A2?.id)
    const pull404 = await api(`/tms/dispatch/plans/${BID}/pull-od`, 'POST', { od_number: 'QA61KHONGCO' })
    check('17g. Kéo về đây: OD3 rời xe nháp 16/03 (xe rỗng tự bỏ) → khung chờ nháp 17/03 · vết pull_log / pulled_away ở hai kế hoạch · OD không ở nháp khác → 404',
      pull.s === 200 && !!rowOf(pull.j?.data, OD[2]) && !rowOf(A3, OD[2]) && (pull.j?.data?.params?.pull_log ?? []).some(x => x.od_number === OD[2]) && (A3?.params?.pulled_away ?? []).some(x => x.od_number === OD[2]) && pull404.s === 404,
      `pull=${pull.s} ${pull.j?.error?.message ?? ''} inB=${!!rowOf(pull.j?.data, OD[2])} inA=${!!rowOf(A3, OD[2])} logB=${(pull.j?.data?.params?.pull_log ?? []).length} awayA=${(A3?.params?.pulled_away ?? []).length} 404=${pull404.s}`)
    // Ngoài app: dấu tay theo số OD · bảng dấu · GET coverage · bỏ dấu ⇒ về khung chờ · theo id dòng · lý do rỗng 400
    const outR = await api(`/tms/dispatch/plans/${BID}/outside`, 'POST', { od_numbers: [OD[2]], reason: 'QA61 đã điều tay ngoài app' })
    const outRow = (await restAll('dispatch_od_outside', `select=od_number,reason&warehouse_id=eq.${WH}&od_number=eq.${OD[2]}`))[0]
    const mkOut = await api(`/tms/dispatch/plans/${BID}/marks?kind=OUTSIDE`)
    const exOut = (mkOut.j?.data?.rows ?? []).find(x => x.od_number === OD[2])
    // coverage đếm cả plant thật (Ba Vì ~16k dòng ZSD02) — staging NANO lúc bận trả 503 QUERY_TIMEOUT (quá tải, không phải hỏng): thử lại MỘT lần sau 4 s
    let covB = wh?.sap_plant ? await api(`/external/do-sap/coverage?plant=${wh.sap_plant}`) : { s: 0, j: null }
    if (covB.s === 503 && wh?.sap_plant) { await new Promise(r => setTimeout(r, 4000)); covB = await api(`/external/do-sap/coverage?plant=${wh.sap_plant}`) }
    const unR = await api(`/tms/dispatch/plans/${BID}/unoutside`, 'POST', { od_numbers: [OD[2]] })
    check('17h. Ngoài app: đánh dấu → OD rời khung chờ, tab Ngoài app (sổ dấu, GET /marks) có OD kèm lý do, KHÔNG chép vào params.excluded · bảng dấu có dòng · GET /do-sap/coverage 200 · bỏ dấu → về khung chờ',
      outR.s === 200 && !rowOf(outR.j?.data, OD[2]) && exOut?.kind === 'OUTSIDE' && exOut?.reason === 'QA61 đã điều tay ngoài app' && !(outR.j?.data?.params?.excluded ?? []).some(x => x.od_number === OD[2])
      && outRow?.reason === 'QA61 đã điều tay ngoài app'
      && covB.s === 200 && Array.isArray(covB.j?.data?.by_so_created) && unR.s === 200 && !!rowOf(unR.j?.data, OD[2]),
      `out=${outR.s} ${outR.j?.error?.message ?? ''} marks=${mkOut.s}/${JSON.stringify(exOut ?? null)?.slice(0, 120)} row=${!!outRow} cov=${covB.s} pending=${covB.j?.data?.pending_ods} un=${unR.s} back=${!!rowOf(unR.j?.data, OD[2])}`)
    const idB = rowOf(unR.j?.data, OD[2])?.id
    const outR2 = idB ? await api(`/tms/dispatch/plans/${BID}/outside`, 'POST', { ids: [idB], reason: 'QA61 SAP đã post' }) : { s: 0, j: null }
    const outBad = await api(`/tms/dispatch/plans/${BID}/outside`, 'POST', { od_numbers: [OD[1]], reason: '' })
    check('17h2. Ngoài app theo dòng kế hoạch (ids) → 200, OD rời khung chờ · lý do rỗng → 400', outR2.s === 200 && !rowOf(outR2.j?.data, OD[2]) && outBad.s === 400, `ids=${outR2.s} ${outR2.j?.error?.message ?? ''} bad=${outBad.s}`)
    // ── [17i] (05/10) BỎ CỬA SỔ 14 NGÀY + băng "quá hạn chưa quyết" (user chốt: trạng thái chỉ là Đã đi · chưa đi Trung chuyển / Bán
    // hàng · Không liên quan · Không điều…): đơn ngày giao 2020 chưa xử lý là CHƯA ĐI ⇒ /sync báo OD mới, Nạp OD mới đưa vào tab Điều.
    // A2 = nháp DAY (OD1 trên xe), B = nháp DAY2. (03–04/10: [17i–17k] kiểm băng quá hạn — băng đã bỏ.)
    const erpRow = (od, dd) => ({ id: crypto.randomUUID(), od_number: od, od_item: '10', material_code: FIX.MAT_POOL, qty_base: perPallet, ship_to_code: SHIP[0], ship_to_name: 'QA61 NPP 1', ward_code: W1, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: dd, flow: 'SALE', source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso() })
    const ODST = 'QA61ODSTALE', ODST3 = 'QA61ODST3'
    await restWrite('erp_outbound_orders', 'POST', null, erpRow(ODST, '2020-01-01'))
    const syBi = await api(`/tms/dispatch/plans/${BID}/sync`)
    const rfBi = await api(`/tms/dispatch/plans/${BID}/refresh-pool`, 'POST', {})
    const rST = rowOf(rfBi.j?.data, ODST)
    check('17i. KHÔNG CÒN CỬA SỔ 14 NGÀY: đơn ngày giao 01/01/2020 chưa xử lý → /sync báo OD mới · Nạp OD mới đưa vào khung chờ (tab Điều)',
      syBi.s === 200 && (syBi.j?.data?.new_od_numbers ?? []).includes(ODST) && rfBi.s === 200 && !!rST && !rST.trip_id,
      `sync=${syBi.s} mới=${JSON.stringify(syBi.j?.data?.new_od_numbers ?? [])} nạp=${rfBi.s} ${rfBi.j?.error?.message ?? ''} trongB=${!!rST}`)
    // 17l — dấu tay toàn kho: đơn ở khung chờ nháp khác → rời khung chờ đó (trigger) · đơn TRÊN XE nháp khác → 409, không để lại dấu.
    // ODST3 vào khung chờ nháp DAY (A2) và CHƯA vào B (B không nạp lại sau khi ODST3 có mặt).
    await restWrite('erp_outbound_orders', 'POST', null, erpRow(ODST3, '2020-01-01'))
    const rfA = await api(`/tms/dispatch/plans/${A2?.id}/refresh-pool`, 'POST', {})
    const hl = await api(`/tms/dispatch/plans/${BID}/hold`, 'POST', { od_numbers: [ODST3], until: null, reason: 'QA61 không điều' })
    const A4 = await planOf(A2?.id)
    const onTruckA = !!rowOf(A4, OD[0])?.trip_id
    const hl409 = await api(`/tms/dispatch/plans/${BID}/hold`, 'POST', { od_numbers: [OD[0]], until: null, reason: 'QA61 không điều' })
    const ol409 = await api(`/tms/dispatch/plans/${BID}/outside`, 'POST', { od_numbers: [OD[0]], reason: 'QA61 ngoài app' })
    const marks0 = [...await restAll('dispatch_od_hold', `select=id&warehouse_id=eq.${WH}&od_number=eq.${OD[0]}`), ...await restAll('dispatch_od_outside', `select=id&warehouse_id=eq.${WH}&od_number=eq.${OD[0]}`)]
    await restWrite('dispatch_od_hold', 'DELETE', `warehouse_id=eq.${WH}&od_number=eq.${OD[0]}`).catch(() => {})
    await restWrite('dispatch_od_outside', 'DELETE', `warehouse_id=eq.${WH}&od_number=eq.${OD[0]}`).catch(() => {})
    check('17l. Không điều theo số OD cho đơn ở KHUNG CHỜ nháp ngày khác → 200 + đơn rời khung chờ đó · đơn TRÊN XE nháp ngày khác → Không điều 409 + Ngoài app 409 OD_ON_OTHER_PLAN nêu xe/nháp, không để lại dấu',
      rfA.s === 200 && !!rowOf(rfA.j?.data, ODST3) && hl.s === 200 && !rowOf(A4, ODST3) && onTruckA && hl409.s === 409 && hl409.j?.error?.code === 'OD_ON_OTHER_PLAN' && /xe #/.test(hl409.j?.error?.message ?? '')
      && ol409.s === 409 && ol409.j?.error?.code === 'OD_ON_OTHER_PLAN' && marks0.length === 0,
      `nạpA=${rfA.s} ODST3vàoA=${!!rowOf(rfA.j?.data, ODST3)} hold=${hl.s} ${hl.j?.error?.message ?? ''} ODST3ởA=${!!rowOf(A4, ODST3)} OD1trênXeA=${onTruckA} hold409=${hl409.s}/${hl409.j?.error?.code} ${(hl409.j?.error?.message ?? '').slice(0, 100)} out409=${ol409.s}/${ol409.j?.error?.code} dấuSót=${marks0.length}`)
    // 17m — đơn vừa KÉO sang nháp khác (còn ở đó) → nháp gốc /sync KHÔNG báo "OD mới", Nạp OD mới không kéo về (giả lập hai ngày 04/10)
    const unO = await api(`/tms/dispatch/plans/${BID}/unoutside`, 'POST', { od_numbers: [OD[2]] })   // OD3 (đã kéo từ A2 ở 17g) về lại khung chờ B
    const syA = await api(`/tms/dispatch/plans/${A2?.id}/sync`)
    const rfA2 = await api(`/tms/dispatch/plans/${A2?.id}/refresh-pool`, 'POST', {})
    check('17m. Đơn đã KÉO sang nháp khác (còn ở đó) → nháp gốc /sync không báo OD mới, Nạp OD mới không kéo về',
      unO.s === 200 && !!rowOf(unO.j?.data, OD[2]) && syA.s === 200 && !(syA.j?.data?.new_od_numbers ?? []).includes(OD[2]) && rfA2.s === 200 && !rowOf(rfA2.j?.data, OD[2]),
      `unout=${unO.s} ${unO.j?.error?.message ?? ''} OD3ởB=${!!rowOf(unO.j?.data, OD[2])} syncA=${syA.s} mớiA=${JSON.stringify(syA.j?.data?.new_od_numbers ?? [])} OD3ởA=${!!rowOf(rfA2.j?.data, OD[2])}`)
    // 17n (06/10) — GHÉP HỎNG GIỮA CHỪNG KHÔNG ĐƯỢC MẤT ĐƠN (Ba Vì 15:28: 503 lúc ghi dòng ⇒ 896 xe rỗng, 3.517 đơn rời kế hoạch — bản ghép
    // cũ xoá khung chờ TRƯỚC khi ghi dòng mới). Ép hỏng ĐÚNG bước ghi: ODST (khung chờ B) cùng HỌ với OD1 (trên xe A2) qua phả hệ — cửa nạp
    // chỉ loại đơn TRÙNG SỐ trên xe nháp khác, rào DB `trg_dispatch_od_one_open_vehicle` chặn CẢ HỌ ⇒ máy xếp ODST lên xe, rào chặn lúc ghi.
    // Phải: 409 · ODST VẪN ở khung chờ B · B không mọc thêm xe nào.
    {
      const B5 = await planOf(BID)
      const rST5 = rowOf(B5, ODST)
      const tripsB5 = (B5?.trips ?? []).length
      const linId = crypto.randomUUID()
      await restWrite('od_lineage', 'POST', null, { id: linId, old_od: OD[0], new_od: ODST, kind: 'REPLACE', so_number: 'QA61SOFAM', so_item: '10', updated_at: nowIso() })
      const rN = rST5 ? await api(`/tms/dispatch/plans/${BID}/reoptimize`, 'POST', { ids: [rST5.id] }) : { s: 0, j: null }
      const B6 = await planOf(BID)
      await restWrite('od_lineage', 'DELETE', `id=eq.${linId}`).catch(() => {})
      const errTxt = `${rN.j?.error?.code ?? ''} ${rN.j?.error?.message ?? ''}`
      check('17n. Ghép HỎNG ở bước ghi dòng mới (rào DB chặn đơn cùng họ với đơn trên xe nháp khác) → 409 · đơn VẪN ở khung chờ · KHÔNG đẻ xe rỗng (bản cũ xoá khung chờ trước khi ghi ⇒ mất đơn + xe rỗng)',
        !!rST5 && rN.s === 409 && /OD_ON_OTHER_PLAN|đang xếp trên xe/.test(errTxt) && !!rowOf(B6, ODST) && !rowOf(B6, ODST)?.trip_id && (B6?.trips ?? []).length === tripsB5,
        `ODSTởB=${!!rST5} ghép=${rN.s} ${errTxt.slice(0, 110)} · sau: ODSTởKhungChờ=${!!rowOf(B6, ODST) && !rowOf(B6, ODST)?.trip_id} xe ${tripsB5}→${(B6?.trips ?? []).length}`)
    }
    await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(${[ODST, ODST3].join(',')})`).catch(() => {})

    // ── [18] ĐỢT 2 VÒNG ĐỜI OD (03/10): hàng chờ "Cần xử lý" của điều vận (RPC dispatch_decisions) + gỡ / đổi số DO bậc Đã xác nhận
    // (POST /dispatch/khvc/remove · /renumber) + tiến độ kho ở /review + "Lập lại" đè nháp người khác (409 PLAN_RECENTLY_EDITED) ──
    await cleanupTrips()
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'ACTIVE', replaced_by_od: null, updated_at: nowIso() })
    const p18 = await mkPlan(PLAN_BODY)            // DAY: OD1+OD2 xe 1 · OD3 xe 2 (HA không cần phản hồi từ [16])
    const P18 = p18.j?.data
    const cf18 = await api(`/tms/dispatch/plans/${P18?.id}/confirm`, 'POST', {})
    // khvc_lines.gdo_id KHÔNG được cửa nào ghi (0/63 dòng staging) — chuyến bên Xuất tra theo Số xe (lượt đầu 18a–18e đỏ vì tin cột đó)
    const kh18 = await restAll('khvc_lines', `select=do_no,group_code,export_date&group_code=like.${PREFIX}*`)
    const gc3 = kh18.find(k => k.do_no === OD[2])?.group_code ?? '', gc1 = kh18.find(k => k.do_no === OD[0])?.group_code ?? ''
    const gdo1 = gc1 ? (await restAll('GroupDeliveryOrder', `select=id,status&group_code=eq.${gc1}&order=created_at.desc`))[0]?.id ?? null : null
    const d0 = await api(decUrl)
    const rv18 = await api(`/tms/dispatch/plans/${P18?.id}/review`)
    const k1 = rv18.j?.data?.ods?.[OD[0]]?.khvc
    check('18a. Hàng chờ Cần xử lý: kế hoạch vừa xác nhận khớp ZSD02 → 0 việc QA61 · /review trả TIẾN ĐỘ KHO của OD đã vào KH xuất (Số xe · chuyến Chờ xuất, tra theo Số xe)',
      cf18.s === 200 && !!gdo1 && d0.s === 200 && qa61(d0).length === 0 && k1?.group_code === gc1 && k1?.gdo_status === 'PENDING' && k1?.gdo_id === gdo1,
      `confirm=${cf18.s} ${cf18.j?.error?.message ?? ''} replan_err=${cf18.j?.data?.confirmed?.replan_error ?? cf18.j?.data?.replan_error ?? ''} gdo1=${gdo1 ? 'có' : 'KHÔNG'} dec=${d0.s} n=${qa61(d0).length} khvc=${JSON.stringify(k1 ?? null)}`)
    // 18b — SAP THAY OD3 bằng QA61ODR3 (cùng khách, cùng SL): dòng REPLACED, chuyến Chờ xuất, DO mới trống ⇒ "Đổi số DO"
    const ODR3 = 'QA61ODR3'
    // DO mới chép ĐÚNG khách + tổng SL hiện tại của OD3 (các mục trước có thể đã sửa SL của OD3) ⇒ `same_content` phải true
    const od3Rows = await restAll('erp_outbound_orders', `select=qty_base,ship_to_code&od_number=eq.${OD[2]}&sync_status=eq.ACTIVE`)
    const od3Qty = od3Rows.reduce((s, r) => s + Number(r.qty_base ?? 0), 0) || PAL[2] * perPallet
    await restWrite('erp_outbound_orders', 'POST', null, { id: crypto.randomUUID(), od_number: ODR3, od_item: '10', material_code: FIX.MAT_POOL, qty_base: od3Qty, so_number: 'QA61SO3', so_item: '10',
      ship_to_code: od3Rows[0]?.ship_to_code ?? SHIP[2], ship_to_name: 'QA61 NPP 3', ward_code: W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE', source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { sync_status: 'OBSOLETE', replaced_by_od: ODR3, replaced_at: nowIso(), updated_at: nowIso() })
    await restWrite('od_lineage', 'POST', null, { id: crypto.randomUUID(), old_od: OD[2], new_od: ODR3, kind: 'REPLACE', so_number: 'QA61SO3', so_item: '10', updated_at: nowIso() })
    const d1 = await api(decUrl)
    const r1 = qa61(d1).find(r => r.od_number === OD[2])
    const rn = await api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: WH, od_number: OD[2], group_code: gc3 })
    const kh2 = await restAll('khvc_lines', `select=do_no,group_code,export_date&group_code=eq.${gc3}`)
    const edgeR = (await restAll('od_lineage', `select=resolved_at,resolution,resolved_by&old_od=eq.${OD[2]}&new_od=eq.${ODR3}`))[0]
    const tripOd = await restAll('dispatch_trip_od', `select=od_number&plan_id=eq.${P18?.id}&od_number=eq.${ODR3}`)
    const d2 = await api(decUrl)
    check('18b. SAP thay OD3 → QA61ODR3: hàng chờ ra dòng REPLACED (Chờ xuất · DO mới trống · cùng khách cùng SL) · "Đổi số DO" → KH xuất mang số mới cùng Số xe/ngày · cạnh phả hệ resolved RENUMBER có người · dòng OD trên xe đổi theo · hàng chờ hết dòng',
      r1?.kind === 'REPLACED' && r1?.gdo_status === 'PENDING' && r1?.all_free === true && r1?.same_content === true && (r1?.new_ods ?? [])[0]?.od === ODR3
      && rn.s === 200 && rn.j?.data?.to?.[0] === ODR3 && kh2.some(k => k.do_no === ODR3 && k.export_date === DAY) && !kh2.some(k => k.do_no === OD[2])
      && edgeR?.resolution === 'RENUMBER' && !!edgeR?.resolved_by && tripOd.length === 1 && !qa61(d2).some(r => r.od_number === OD[2]),
      `row=${r1?.kind}/${r1?.gdo_status}/free=${r1?.all_free}/same=${r1?.same_content}/new=${(r1?.new_ods ?? []).map(n => n.od).join(',')} rn=${rn.s} ${rn.j?.error?.message ?? ''} to=${JSON.stringify(rn.j?.data?.to)} kh=${kh2.map(k => k.do_no).join(',')} edge=${JSON.stringify(edgeR ?? null)} tripOd=${tripOd.length} after=${qa61(d2).length}`)
    // 18c — SAP BỎ OD1 (xe 1 còn OD khác — OD16A–C vẫn ACTIVE từ [16] nên xe 1 không chắc là OD1+OD2): dòng GONE chưa bắt đầu →
    // "Gỡ khỏi kế hoạch" có lý do → KH xuất của xe còn dòng, chuyến còn sống, nhật ký có lý do
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[0]}`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    const d3 = await api(decUrl)
    const r3 = qa61(d3).find(r => r.od_number === OD[0])
    const rm = await api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH, od_number: OD[0], group_code: gc1, reason: 'QA61 SAP bỏ DO — điều lại' })
    const kh3 = await restAll('khvc_lines', `select=do_no&group_code=eq.${gc1}`)
    // replan dựng lại chuyến PENDING như re-upload ⇒ id chuyến có thể ĐỔI — tra lại theo Số xe (lượt 2 bắt: id cũ không còn)
    const g1 = (await restAll('GroupDeliveryOrder', `select=id,status,plan_dropped&group_code=eq.${gc1}&order=created_at.desc`))[0] ?? null
    const gdo1b = g1?.id ?? null
    const ev = await restAll('outbound_events', `select=event_type,detail,do_number&group_code=eq.${gc1}&event_type=eq.PLAN_DO_REMOVED&do_number=eq.${OD[0]}`)
    const rm404 = await api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH, od_number: OD[0], group_code: gc1 })
    const d4 = await api(decUrl)
    check('18c. SAP bỏ OD1: hàng chờ ra dòng GONE (chuyến Chờ xuất) · "Gỡ khỏi kế hoạch" (lý do) → KH xuất của xe còn dòng khác, chuyến bên Xuất còn sống, nhật ký PLAN_DO_REMOVED có lý do · gỡ lần nữa → 404 · hàng chờ hết dòng',
      r3?.kind === 'GONE' && r3?.gdo_status === 'PENDING' && r3?.gdo_id === gdo1 && rm.s === 200 && rm.j?.data?.removed === 1 && !kh3.some(k => k.do_no === OD[0]) && kh3.length >= 1
      && g1?.status === 'PENDING' && g1?.plan_dropped !== true && ev.some(e => /QA61 SAP bỏ DO/.test(e.detail ?? '')) && rm404.s === 404 && !qa61(d4).some(r => r.od_number === OD[0]),
      `row=${r3?.kind}/${r3?.gdo_status}/${r3?.gdo_id === gdo1} rm=${rm.s} ${rm.j?.error?.message ?? ''} kh=${kh3.map(k => k.do_no).join(',')} gdo=${JSON.stringify(g1)} ev=${ev.length} 404=${rm404.s} after=${qa61(d4).some(r => r.od_number === OD[0])}`)
    // 18d — KHO ĐANG XUẤT (cột C): chuyến xe 1 IN_PROGRESS, SAP bỏ một DO còn lại của xe ⇒ dòng ghi "đang xuất"; gỡ / đổi số → 409 (đường (c): huỷ rồi điều lại)
    const ODC = kh3[0]?.do_no ?? OD[1]
    if (gdo1b) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdo1b}`, { status: 'IN_PROGRESS', started_at: nowIso(), updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${ODC}`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    const d5 = await api(decUrl)
    const r5 = qa61(d5).find(r => r.od_number === ODC)
    const rmC = await api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH, od_number: ODC, group_code: gc1, reason: 'QA61' })
    const rnC = await api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: WH, od_number: ODC, group_code: gc1, new_ods: [ODR3] })
    if (gdo1b) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdo1b}`, { status: 'PENDING', started_at: null, updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${ODC}`, { sync_status: 'ACTIVE', updated_at: nowIso() })
    check('18d. Kho ĐANG XUẤT chuyến có DO bị SAP bỏ: hàng chờ ghi trạng thái đang xuất · gỡ → 409 KHVC_LINE_LOCKED nêu đường (c) "Bỏ bắt đầu" · đổi số → 409',
      !!gdo1b && r5?.kind === 'GONE' && r5?.gdo_status === 'IN_PROGRESS' && rmC.s === 409 && rmC.j?.error?.code === 'KHVC_LINE_LOCKED' && /Bỏ bắt đầu/.test(rmC.j?.error?.message ?? '') && rnC.s === 409,
      `od=${ODC} gdo=${gdo1b ? 'có' : 'KHÔNG'} row=${r5?.kind}/${r5?.gdo_status} rm=${rmC.s}/${rmC.j?.error?.code} ${(rmC.j?.error?.message ?? '').slice(0, 100)} rn=${rnC.s}/${rnC.j?.error?.code}`)
    // 18e — SAP đổi SL sau khi kho quét = việc reconcile OPEN ⇒ hàng chờ liệt kê kind QTY kèm task (chỉ dẫn link, không nhân đôi nút)
    const tkId = crypto.randomUUID()
    await restWrite('reconcile_tasks', 'POST', null, { id: tkId, gdo_id: gdo1b, group_code: gc1, od_number: ODC, od_item: '10', change_type: 'QTY_DECREASE', zone: 'Z3', action: 'NEEDS_REVIEW', status: 'OPEN', old_ordered: 100, new_ordered: 80, scanned: 90, detail: 'QA61 SAP giảm còn 80 đã quét 90', created_at: nowIso(), updated_at: nowIso() })
    const d6 = await api(decUrl)
    const r6 = qa61(d6).find(r => r.kind === 'QTY' && r.task_id === tkId)
    await restWrite('reconcile_tasks', 'DELETE', `id=eq.${tkId}`).catch(() => {})
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'ACTIVE', replaced_by_od: null, updated_at: nowIso() })
    check('18e. SAP đổi SL sau khi kho quét (việc reconcile OPEN) → hàng chờ ra dòng QTY nêu task + chi tiết', !!r6 && r6.gdo_status === 'PENDING' && /QA61 SAP giảm/.test(r6.detail ?? ''), `row=${JSON.stringify(r6 ?? null)?.slice(0, 160)}`)
    // 18f — LẬP LẠI đè nháp NGƯỜI KHÁC vừa cập nhật → 409 PLAN_RECENTLY_EDITED nêu tên; force → 201 (một nháp mỗi kho × ngày — lưới cho nhiều điều vận)
    const pB2 = await api('/tms/dispatch/plan', 'POST', { warehouse_id: WH, plan_date: DAY2 })
    await restWrite('dispatch_plan', 'PATCH', `id=eq.${pB2.j?.data?.id}`, { created_by: 'QA61 Người khác', updated_at: nowIso() })
    const again = await api('/tms/dispatch/plan', 'POST', { warehouse_id: WH, plan_date: DAY2 })
    const forced = await api('/tms/dispatch/plan', 'POST', { warehouse_id: WH, plan_date: DAY2, force: true })
    check('18f. Lập lại đè nháp của NGƯỜI KHÁC vừa cập nhật → 409 PLAN_RECENTLY_EDITED nêu tên · force → 201',
      pB2.s === 201 && again.s === 409 && again.j?.error?.code === 'PLAN_RECENTLY_EDITED' && /QA61 Người khác/.test(again.j?.error?.message ?? '') && forced.s === 201,
      `first=${pB2.s} again=${again.s}/${again.j?.error?.code} forced=${forced.s} ${forced.j?.error?.message ?? ''}`)
    await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${ODR3}`).catch(() => {})

    // ── [18g–18m] RÀ GEMINI 16/12 (SAP-08 · 09 · 13 · N1 · N3 · 15): SAP TÁCH DO của xe đã chốt + đổi ĐVVT xe đã chốt trong lúc Sửa ──
    await cleanupTrips()
    const qty18 = await restAll('erp_outbound_orders', `select=id,qty_base&od_number=in.(${OD.join(',')})`)   // các mục trước đã sửa SL — trả nguyên cuối khối
    for (const [i, od] of OD.entries()) await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${od}`, { sync_status: 'ACTIVE', replaced_by_od: null, qty_base: PAL[i] * perPallet, updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=like.QA61OD16*`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    {
      const SPB = 'QA61SPB', SPC = 'QA61SPC'
      await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(${SPB},${SPC})`).catch(() => {})
      const pG = await mkPlan(PLAN_BODY), GID = pG.j?.data?.id ?? ''
      const cfG = await api(`/tms/dispatch/plans/${GID}/confirm`, 'POST', {})
      const G0 = await planOf(GID)
      const tA = tripOfOd(G0, OD[0]), tC = tripOfOd(G0, OD[2])
      const gcA = tA?.group_code ?? '', gcC = tC?.group_code ?? ''
      const od3 = (await restAll('erp_outbound_orders', `select=*&od_number=eq.${OD[2]}&limit=1`))[0] ?? {}
      const { id: _i, od_number: _o, in_khvc: _k, created_at: _c, ...od3x } = od3
      const mkSplit = (od, pal) => restWrite('erp_outbound_orders', 'POST', null, { ...od3x, id: crypto.randomUUID(), od_number: od, qty_base: pal * perPallet, sync_status: 'ACTIVE', replaced_by_od: null, replaced_at: null, updated_at: nowIso() })
      await mkSplit(SPB, 2); await mkSplit(SPC, 1)
      await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${OD[2]}`, { sync_status: 'OBSOLETE', replaced_by_od: SPB, replaced_at: nowIso(), updated_at: nowIso() })
      for (const n of [SPB, SPC]) await restWrite('od_lineage', 'POST', null, { id: crypto.randomUUID(), old_od: OD[2], new_od: n, kind: 'SPLIT', so_number: 'QA61SO3', so_item: '10', updated_at: nowIso() })

      const p2 = await mkPlan({ warehouse_id: WH, plan_date: DAY2 })
      const ex2 = (p2.j?.data?.params?.excluded ?? []).filter(x => x.kind === 'REDO_DISPATCHED').map(x => x.od_number).sort()
      const syG = await api(`/tms/dispatch/plans/${GID}/sync`)
      await api(`/tms/dispatch/plans/${p2.j?.data?.id}`, 'DELETE')
      check('18g. SAP tách DO đã điều A → B + C: CẢ B lẫn C đứng ở "Đã điều" của kế hoạch mới (trước chỉ B, C vào thẳng tab Điều ⇒ điều hai lần) · /sync không báo C là OD mới',
        cfG.s === 200 && !!gcA && !!gcC && gcA !== gcC && p2.s === 201 && ex2.join(',') === [SPB, SPC].join(',') && !rowOf(p2.j?.data, SPB) && !rowOf(p2.j?.data, SPC)
        && syG.s === 200 && !(syG.j?.data?.new_od_numbers ?? []).some(o => [SPB, SPC].includes(o)),
        `confirm=${cfG.s} ${cfG.j?.error?.message ?? ''} gc=${gcA}/${gcC} p2=${p2.s} redo=${ex2} C trong kế hoạch=${!!rowOf(p2.j?.data, SPC)} new=${JSON.stringify(syG.j?.data?.new_od_numbers)}`)

      // A CÒN trên xe đã chốt ⇒ không cửa nào của chính kế hoạch này được kéo C vào khung chờ (nạp OD mới · hoãn rồi bỏ hoãn · mở khoá mà A vẫn ở xe)
      const rfA = await api(`/tms/dispatch/plans/${GID}/refresh-pool`, 'POST', {})
      await api(`/tms/dispatch/plans/${GID}/reopen`, 'POST', { trip_ids: [tC?.id] })
      const rfB = await api(`/tms/dispatch/plans/${GID}/refresh-pool`, 'POST', { review_all: true })
      const hC = await api(`/tms/dispatch/plans/${GID}/hold`, 'POST', { od_numbers: [SPC], until: null, reason: 'QA61' })
      const uC = await api(`/tms/dispatch/plans/${GID}/unhold`, 'POST', { od_numbers: [SPC] })
      await api(`/tms/dispatch/plans/${GID}/edit`, 'POST', { action: 'restore' })
      check('18g2. A còn trên xe của chính kế hoạch: nạp OD mới (xe chốt / xe mở khoá) và bỏ hoãn đều KHÔNG kéo C vào khung chờ',
        rfA.s === 200 && rfB.s === 200 && hC.s === 200 && uC.s === 200 && [rfA, rfB, uC].every(r => !rowOf(r.j?.data, SPB) && !rowOf(r.j?.data, SPC)),
        `nạp=${rfA.s}/${rfB.s} hoãn=${hC.s} ${hC.j?.error?.message ?? ''} bỏ=${uC.s} ${uC.j?.error?.message ?? ''} C=${[rfA, rfB, uC].map(r => !!rowOf(r.j?.data, SPC))}`)

      // mở khoá xe ⇒ cửa ngoài bàn bị chặn; trên bàn thì "Thay bằng" chạy được (trước 409 vì Kế hoạch xuất còn giữ dòng của chính xe đó)
      const renG = (ods) => api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: WH, od_number: OD[2], group_code: gcC, new_ods: ods })
      const ro = await api(`/tms/dispatch/plans/${GID}/reopen`, 'POST', { trip_ids: [tC?.id] })
      const inEd = await renG([SPB, SPC])
      const inEdRm = await api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH, od_number: OD[2], group_code: gcC })
      const rpG = await api(`/tms/dispatch/plans/${GID}/replace-od`, 'POST', { od_number: OD[2], new_od: SPB })
      await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${SPB}`, { qty_base: 2.5 * perPallet, updated_at: nowIso() })
      const rsG = await api(`/tms/dispatch/plans/${GID}/resync-od`, 'POST', { od_number: SPB })
      await restWrite('erp_outbound_orders', 'PATCH', `od_number=eq.${SPB}`, { qty_base: 2 * perPallet, updated_at: nowIso() })
      const rst = await api(`/tms/dispatch/plans/${GID}/edit`, 'POST', { action: 'restore' })
      check('18h. Xe đang mở khoá: đổi số / gỡ DO từ Cần xử lý → 409 TRIP_IN_EDIT (bàn và bản chụp đang khác nhau) · trên bàn "Thay bằng B" → 200 · "Cập nhật theo SAP" → 200 · Khôi phục → xe về A',
        ro.s === 200 && inEd.s === 409 && inEd.j?.error?.code === 'TRIP_IN_EDIT' && inEdRm.s === 409 && inEdRm.j?.error?.code === 'TRIP_IN_EDIT' && rpG.s === 200 && !!tripOfOd(rpG.j?.data, SPB)
        && rsG.s === 200 && Number(rsG.j?.data?.resynced?.pallets_after) === 2.5 && rst.s === 200 && tripOfOd(rst.j?.data, OD[2])?.status === 'CONFIRMED',
        `reopen=${ro.s} ren=${inEd.s}/${inEd.j?.error?.code} rm=${inEdRm.s}/${inEdRm.j?.error?.code} replace=${rpG.s} ${rpG.j?.error?.message ?? ''} resync=${rsG.s} ${rsG.j?.error?.message ?? ''} after=${rsG.j?.data?.resynced?.pallets_after} restore=${rst.s} ${rst.j?.error?.message ?? ''}`)

      const rn2 = await renG([SPB, SPC])
      const G1 = await planOf(GID), tC1 = tripOfOd(G1, SPB)
      const ro2 = await api(`/tms/dispatch/plans/${GID}/reopen`, 'POST', { trip_ids: [tC?.id] })
      const other = tC1?.transport_company_id === HA.id ? DA : HA
      const sw2 = await api(`/tms/dispatch/trips/${tC?.id}`, 'PATCH', { transport_company_id: other.id })
      const cf2 = await api(`/tms/dispatch/plans/${GID}/confirm`, 'POST', {})
      const khG = (await restAll('khvc_lines', `select=do_no,dvvt&group_code=eq.${gcC}&sync_status=neq.OBSOLETE&order=do_no`))
      check('18i. Đổi số A → B + C trên xe đã chốt: bàn mang ĐỦ hai DO với tải của từng DO (2 + 1 pallet, xe 3) · mở khoá đổi ĐVVT rồi Lưu → Kế hoạch xuất còn cả B lẫn C (trước: C bị xoá im lặng)',
        rn2.s === 200 && !rn2.j?.data?.replan_error && (tC1?.ods ?? []).map(o => `${o.od_number}:${Number(o.pallets)}`).sort().join(',') === `${SPB}:2,${SPC}:1` && Number(tC1?.pallets) === 3 && tC1?.status === 'CONFIRMED'
        && ro2.s === 200 && sw2.s === 200 && cf2.s === 200 && khG.map(k => k.do_no).join(',') === `${SPB},${SPC}` && khG.every(k => k.dvvt === other.name),
        `ren=${rn2.s} ${rn2.j?.error?.message ?? rn2.j?.data?.replan_error ?? ''} bàn=${(tC1?.ods ?? []).map(o => `${o.od_number}:${o.pallets}`)} xe=${tC1?.pallets}/${tC1?.status} reopen=${ro2.s} sw=${sw2.s} save=${cf2.s} ${cf2.j?.error?.message ?? ''} kh=${JSON.stringify(khG)}`)

      // SAP-13 — đang Sửa (xe C mở khoá), đổi ĐVVT xe A đã chốt: ba sổ + cước chuyến theo ĐVVT mới, Khôi phục KHÔNG kéo bàn về ĐVVT cũ
      const ro3 = await api(`/tms/dispatch/plans/${GID}/reopen`, 'POST', { trip_ids: [tC?.id] })
      const oA = tripOfOd(await planOf(GID), OD[0])?.transport_company_id === HA.id ? DA : HA
      const sw3 = await api(`/tms/dispatch/trips/${tA?.id}`, 'PATCH', { transport_company_id: oA.id })
      const gA = (await restAll('GroupDeliveryOrder', `select=id,dvvt,freight_estimated,freight_detail&group_code=eq.${gcA}&plan_dropped=eq.false`))[0]
      const rst3 = await api(`/tms/dispatch/plans/${GID}/edit`, 'POST', { action: 'restore' })
      const tA3 = tripOfOd(await planOf(GID), OD[0])
      const khA = await restAll('khvc_lines', `select=dvvt&group_code=eq.${gcA}&sync_status=neq.OBSOLETE`)
      const tmA = (await restAll('TmsOrder', `select=ncc_id&order_code=eq.${gcA}`))[0]
      check('18j. Đang Sửa mà đổi ĐVVT xe đã chốt KHÁC rồi Khôi phục: bàn · Kế hoạch xuất · chuyến · lệnh VC cùng ĐVVT mới (trước: bàn về ĐVVT cũ, ba sổ giữ mới) · cước chuyến Xuất kho tính theo ĐVVT mới',
        ro3.s === 200 && sw3.s === 200 && sw3.j?.data?.status === 'CONFIRMED' && rst3.s === 200 && tA3?.transport_company_id === oA.id && khA.length > 0 && khA.every(k => k.dvvt === oA.name) && gA?.dvvt === oA.name && tmA?.ncc_id === oA.id
        && gA?.freight_detail?.transport_company_id === oA.id && Number(gA?.freight_estimated) === Number(sw3.j?.data?.freight_estimated),
        `reopen=${ro3.s} sw=${sw3.s} ${sw3.j?.error?.message ?? ''} restore=${rst3.s} bàn=${tA3?.transport_company_id === oA.id} kh=${JSON.stringify(khA)} gdo=${gA?.dvvt} tms=${tmA?.ncc_id === oA.id} cước=${gA?.freight_estimated}/${sw3.j?.data?.freight_estimated} coDetail=${gA?.freight_detail?.transport_company_id === oA.id}`)
      // kho bấm Bắt đầu đúng lúc người đổi ĐVVT ⇒ RPC kiểm lại trong khoá, không ghi gì
      await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gA?.id}`, { status: 'IN_PROGRESS', started_at: nowIso(), updated_at: nowIso() })
      const rpcB = await restWrite('rpc/dispatch_apply_fleet', 'POST', null, { p_trip_id: tA?.id, p_trip: { ...tA3, ods: undefined }, p_dvvt: 'QA61 SAI', p_veh_type: null, p_actor: 'QA61' })
      const khA2 = await restAll('khvc_lines', `select=dvvt&group_code=eq.${gcA}&sync_status=neq.OBSOLETE`)
      check('18k. Chuyến vừa bắt đầu xuất → dispatch_apply_fleet trả blocked, Kế hoạch xuất không đổi',
        (Array.isArray(rpcB) ? rpcB[0] : rpcB)?.blocked === 'IN_PROGRESS' && khA2.every(k => k.dvvt === oA.name), `rpc=${JSON.stringify(rpcB)} kh=${JSON.stringify(khA2)}`)

      // SAP-N3 — Thử lại dội xuống: chuyến đang xuất không đẻ việc đối soát mỗi lần bấm; xe không đổi trạng thái
      const tk0 = (await restAll('reconcile_tasks', `select=id&group_code=like.${PREFIX}*`)).length
      const rr1 = await api(`/tms/dispatch/plans/${GID}/resync-outbound`, 'POST', {})
      const rr2 = await api(`/tms/dispatch/plans/${GID}/resync-outbound`, 'POST', {})
      const tk1 = (await restAll('reconcile_tasks', `select=id&group_code=like.${PREFIX}*`)).length
      check('18l. "Thử lại" hai lần khi một chuyến đang xuất → 200, không lỗi, 0 việc đối soát mới', rr1.s === 200 && rr2.s === 200 && !rr2.j?.data?.replan_error && tk1 === tk0,
        `rr=${rr1.s}/${rr2.s} err=${rr2.j?.data?.replan_error ?? ''} việc ${tk0}→${tk1}`)
      await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gA?.id}`, { status: 'PENDING', started_at: null, updated_at: nowIso() })

      // SAP-N1 — /sync tự chữa KHÔNG chen vào khi kế hoạch đang có người thuê (đang Xác nhận)
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${tA?.id}`, { status: 'DRAFT', updated_at: nowIso() })
      await restWrite('dispatch_plan', 'PATCH', `id=eq.${GID}`, { busy_until: new Date(Date.now() + 120_000).toISOString(), busy_token: 'qa61-probe' })
      const h1 = await api(`/tms/dispatch/plans/${GID}/sync`)
      const st1 = (await restAll('dispatch_trip', `select=status&id=eq.${tA?.id}`))[0]?.status
      await restWrite('dispatch_plan', 'PATCH', `id=eq.${GID}`, { busy_until: null, busy_token: null })
      const h2 = await api(`/tms/dispatch/plans/${GID}/sync`)
      const st2 = (await restAll('dispatch_trip', `select=status&id=eq.${tA?.id}`))[0]?.status
      check('18m. /sync tự chữa trạng thái xe: kế hoạch đang có người thuê → không đụng (xe vẫn nháp) · thả ra → xe về Đã chốt như cũ',
        h1.s === 200 && st1 === 'DRAFT' && h2.s === 200 && st2 === 'CONFIRMED', `bận=${h1.s}/${st1} rảnh=${h2.s}/${st2}`)

      // gỡ DO cuối của xe từ Cần xử lý ⇒ xe bỏ, tổng kết kế hoạch theo kịp (trước: tổng số xe / pallet của kế hoạch đứng số cũ)
      const rmB = await api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH, od_number: SPB, group_code: gcC, reason: 'QA61' })
      const G4 = await planOf(GID), tC4 = tripOfOd(G4, SPC)
      const rmC2 = await api('/tms/dispatch/khvc/remove', 'POST', { warehouse_id: WH, od_number: SPC, group_code: gcC, reason: 'QA61' })
      const G5 = await planOf(GID)
      check('18n. Gỡ B khỏi xe B + C: tải xe tính lại còn 1 pallet, tổng kết theo kịp · gỡ nốt C → xe bỏ, kế hoạch còn 1 xe đã chốt',
        rmB.s === 200 && Number(tC4?.pallets) === 1 && rmC2.s === 200 && Number(G5?.summary?.confirmed) === 1 && G5?.trips?.find(t => t.id === tC?.id)?.status === 'DISCARDED' && Number(G5?.summary?.pallets) === Number(tripOfOd(G5, OD[0])?.pallets),
        `rmB=${rmB.s} ${rmB.j?.error?.message ?? ''} xe=${tC4?.pallets} rmC=${rmC2.s} ${rmC2.j?.error?.message ?? ''} sum=${JSON.stringify({ c: G5?.summary?.confirmed, p: G5?.summary?.pallets })} xeC=${G5?.trips?.find(t => t.id === tC?.id)?.status}`)

      // SAP-15 — đánh dấu Ngoài app đơn cuối của xe nháp duy nhất ⇒ trạng thái kế hoạch chốt lại (như cửa Hoãn) + có vết trên Số xe
      const ro5 = await api(`/tms/dispatch/plans/${GID}/reopen`, 'POST', { trip_ids: [tA?.id] })
      const odsA = tripOfOd(await planOf(GID), OD[0])?.ods?.map(o => o.od_number) ?? []
      const g5 = await api(`/tms/dispatch/plans/${GID}/outside`, 'POST', { od_numbers: odsA, reason: 'QA61 tự đi' })
      const evO = await restAll('outbound_events', `select=event_type,detail&group_code=eq.${gcA}&event_type=in.(PLAN_OD_HELD,PLAN_TRIP_DISCARDED)`)
      check('18o. Ngoài app rút hết đơn của xe → vết rút đơn + bỏ xe trên Số xe (trước không có vết nào)',
        ro5.s === 200 && g5.s === 200 && evO.filter(e => e.event_type === 'PLAN_OD_HELD' && /Ngoài app/.test(e.detail ?? '')).length === odsA.length && evO.some(e => e.event_type === 'PLAN_TRIP_DISCARDED' && /Ngoài app/.test(e.detail ?? '')),
        `reopen=${ro5.s} outside=${g5.s} ${g5.j?.error?.message ?? ''} vết=${JSON.stringify(evO.map(e => e.event_type))}`)
      await restWrite('erp_outbound_orders', 'DELETE', `od_number=in.(${SPB},${SPC})`).catch(() => {})
      await restWrite('dispatch_od_outside', 'DELETE', `warehouse_id=eq.${WH}&od_number=like.QA61*`).catch(() => {})
      for (const q of qty18) await restWrite('erp_outbound_orders', 'PATCH', `id=eq.${q.id}`, { sync_status: 'ACTIVE', replaced_by_od: null, qty_base: q.qty_base, updated_at: nowIso() })
    }

    // ── [19] MẢNG Trung chuyển / Bán hàng (03/10 tối — user: "một kế hoạch tổng, mỗi người lo một mảng; khách setting Trung chuyển tự vào
    // Trung chuyển, còn lại Bán hàng; user lấy được DO của bên kia; lên kế hoạch riêng cho hai mảng") + "Không liên quan" theo từng người ──
    await cleanupTrips()
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'ACTIVE', replaced_by_od: null, updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=like.QA61OD16*`, { sync_status: 'OBSOLETE', updated_at: nowIso() })   // chỉ còn OD1–3 cho dễ đếm
    const c3_19 = (await restAll('Customer', `select=id&ship_to_code=eq.${SHIP[2]}`))[0]
    const tk3_19 = await api(`/masterdata/customers/${c3_19?.id}`, 'PUT', { dispatch_transfer: true })
    // 04/10: mảng khai được ở KÊNH (user lập kênh Trung chuyển 7 khách mà chỉ 5 có ô tick) — khách SHIP2 vào kênh QA61CH có meta dispatch_transfer
    const CH19 = 'QA61CH'
    await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH19}`).catch(() => {})
    const chRow = (await restWrite('LookupValue', 'POST', null, { id: crypto.randomUUID(), type: 'customer_channel', value: CH19, meta: { label: 'QA61 kênh trung chuyển' }, sort_order: 999, updated_at: nowIso() }))[0]
    // 04/10: kênh cũng khai được "số khách tối đa cùng xe" theo Loại kho (meta.max_customers_by_category) — danh sách kênh trả lại; 99 → 400
    const chTick = await api(`/masterdata/customer-channels/${chRow?.id}`, 'PUT', { dispatch_transfer: true, max_customers_by_category: { [MAT_CAT]: 4 } })
    const chBad = await api(`/masterdata/customer-channels/${chRow?.id}`, 'PUT', { max_customers_by_category: { [MAT_CAT]: 99 } })
    const chList = await api('/masterdata/customer-channels')
    await restWrite('Customer', 'PATCH', `ship_to_code=eq.${SHIP[1]}`, { channel: CH19 })
    const pS19 = await api('/tms/dispatch/plan', 'POST', PLAN_BODY)                                   // Bán hàng (mặc định)
    const pT19 = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, segment: 'TRANSFER' })      // Trung chuyển — kế hoạch RIÊNG cùng kho × ngày
    const S = pS19.j?.data, T = pT19.j?.data
    const SID19 = S?.id ?? '', TID19 = T?.id ?? ''
    check('19a. Khách tick "Trung chuyển" (OD3) + khách thuộc KÊNH Trung chuyển (OD2) → kế hoạch Bán hàng chỉ OD1 · kế hoạch Trung chuyển (riêng, cùng kho × ngày, cùng mở) có OD2 + OD3 · danh sách kênh trả dispatch_transfer + số khách theo Loại kho (99 → 400) · cột segment ghi đúng',
      tk3_19.s === 200 && chTick.s === 200 && chBad.s === 400 && (chList.j?.data ?? []).some(c => c.value === CH19 && c.dispatch_transfer === true && c.max_customers_by_category?.[MAT_CAT] === 4) && pS19.s === 201 && pT19.s === 201 && S?.segment === 'SALES' && T?.segment === 'TRANSFER'
      && !!rowOf(S, OD[0]) && !rowOf(S, OD[1]) && !rowOf(S, OD[2]) && !!rowOf(T, OD[1]) && !!rowOf(T, OD[2]) && !rowOf(T, OD[0]),
      `tick=${tk3_19.s} kênh=${chTick.s} ${chTick.j?.error?.message ?? ''} S=${pS19.s}/${S?.segment} ${pS19.j?.error?.message ?? ''} T=${pT19.s}/${T?.segment} ${pT19.j?.error?.message ?? ''} S:[${[0, 1, 2].map(i => !!rowOf(S, OD[i])).join(',')}] T:[${[0, 1, 2].map(i => !!rowOf(T, OD[i])).join(',')}]`)
    // 19b — sync Bán hàng không coi OD2/OD3 là "OD mới" · lấy OD1 sang Trung chuyển (dấu kho × OD) · lấy OD2 (mảng theo kênh) về Bán hàng — dấu THẮNG kênh ·
    // nạp OD mới bên Bán hàng không kéo OD1 về
    const sy19 = await api(`/tms/dispatch/plans/${SID19}/sync`)
    const take1 = await api('/tms/dispatch/segment/take', 'POST', { warehouse_id: WH, od_numbers: [OD[0]], segment: 'TRANSFER', ...(TID19 ? { plan_id: TID19 } : {}) })
    const take1b = await api('/tms/dispatch/segment/take', 'POST', { warehouse_id: WH, od_numbers: [OD[1]], segment: 'SALES', ...(SID19 ? { plan_id: SID19 } : {}) })
    const S19b = await planOf(SID19), T19b = await planOf(TID19)
    const segRow = (await restAll('dispatch_od_segment', `select=segment,created_by&warehouse_id=eq.${WH}&od_number=eq.${OD[0]}`))[0]
    const rf19 = await api(`/tms/dispatch/plans/${SID19}/refresh-pool`, 'POST', {})
    const syT = await api(`/tms/dispatch/plans/${TID19}/sync`)
    check('19b. /sync Bán hàng không đếm OD2/OD3 là OD mới · "Lấy sang Trung chuyển" OD1 → rời Bán hàng, vào khung chờ Trung chuyển, dấu (kho, OD)=TRANSFER có người · lấy OD2 về Bán hàng (dấu thắng kênh) · nạp OD mới bên Bán hàng KHÔNG kéo OD1 về · /sync Trung chuyển 0 mới',
      sy19.s === 200 && !(sy19.j?.data?.new_od_numbers ?? []).some(od => od === OD[1] || od === OD[2]) && take1.s === 200 && take1.j?.data?.added_to_plan === 1 && !rowOf(S19b, OD[0]) && !!rowOf(T19b, OD[0])
      && take1b.s === 200 && !!rowOf(S19b, OD[1]) && !rowOf(T19b, OD[1])
      && segRow?.segment === 'TRANSFER' && !!segRow?.created_by && rf19.s === 200 && !rowOf(rf19.j?.data, OD[0]) && !!rowOf(rf19.j?.data, OD[1]) && syT.s === 200 && Number(syT.j?.data?.new_ods) === 0,
      `syncS=${sy19.s} new=${JSON.stringify(sy19.j?.data?.new_od_numbers)} take=${take1.s} ${take1.j?.error?.message ?? ''} added=${take1.j?.data?.added_to_plan} inS=${!!rowOf(S19b, OD[0])} inT=${!!rowOf(T19b, OD[0])} take2=${take1b.s} ${take1b.j?.error?.message ?? ''} od2inS=${!!rowOf(S19b, OD[1])} seg=${JSON.stringify(segRow ?? null)} refresh=${rf19.s} back=${!!rowOf(rf19.j?.data, OD[0])} syncT=${syT.s}/${syT.j?.data?.new_ods}`)
    // 05/10 (user: "tab Chung phải có dấu vết ai là người đưa vào"): /review của bàn Trung chuyển nói ai lấy OD1 sang, lúc nào
    const rv19 = await api(`/tms/dispatch/plans/${TID19}/review`)
    const tk19 = rv19.j?.data?.ods?.[OD[0]]?.taken
    check('19b2. Dấu vết "Lấy sang": /review trả taken = mảng TRANSFER + người lấy (khớp sổ dấu) + lúc nào',
      rv19.s === 200 && tk19?.segment === 'TRANSFER' && !!tk19?.by && tk19?.by === segRow?.created_by && !!tk19?.at,
      `review=${rv19.s} taken=${JSON.stringify(tk19 ?? null)} sổ=${segRow?.created_by}`)
    // 19c — "Không liên quan" theo NGƯỜI trên kế hoạch Bán hàng: GET kế hoạch trả `hidden` của chính người xem; bỏ dấu → hết
    const hd19 = await api(`/tms/dispatch/plans/${SID19}/hide`, 'POST', { od_numbers: [OD[1]] })
    const gS19 = await api(`/tms/dispatch/plans/${SID19}`)
    const hdRow19 = (await restAll('dispatch_od_hidden', `select=user_id&plan_id=eq.${SID19}&od_number=eq.${OD[1]}`))[0]
    const unhd19 = await api(`/tms/dispatch/plans/${SID19}/unhide`, 'POST', { od_numbers: [OD[1]] })
    const gS19b = await api(`/tms/dispatch/plans/${SID19}`)
    check('19c. "Không liên quan" theo người: đánh dấu → GET kế hoạch trả hidden=[OD2] cho chính người đó (dòng có user_id), OD2 VẪN ở khung chờ kế hoạch (người khác thấy) · bỏ dấu → hidden rỗng',
      hd19.s === 200 && (hd19.j?.data?.hidden ?? []).includes(OD[1]) && (gS19.j?.data?.hidden ?? []).includes(OD[1]) && !!rowOf(gS19.j?.data, OD[1]) && !!hdRow19?.user_id && unhd19.s === 200 && (gS19b.j?.data?.hidden ?? []).length === 0,
      `hide=${hd19.s} ${hd19.j?.error?.message ?? ''} hidden=${JSON.stringify(gS19.j?.data?.hidden)} inPool=${!!rowOf(gS19.j?.data, OD[1])} user=${hdRow19?.user_id ? 'có' : 'KHÔNG'} unhide=${unhd19.s} after=${JSON.stringify(gS19b.j?.data?.hidden)}`)
    // 19d — hai mảng ghép xe RIÊNG → Số xe KHÔNG trùng giữa hai kế hoạch cùng kho × ngày (nextSeq đếm cả kế hoạch mảng kia)
    const gpS19 = await api(`/tms/dispatch/plans/${SID19}/reoptimize`, 'POST', { review_all: true })
    const gpT19 = await api(`/tms/dispatch/plans/${TID19}/reoptimize`, 'POST', { review_all: true })
    const gcS19 = (gpS19.j?.data?.trips ?? []).filter(t => t.ods?.length).map(t => t.group_code), gcT19 = (gpT19.j?.data?.trips ?? []).filter(t => t.ods?.length).map(t => t.group_code)
    const dup19 = gcS19.filter(g => gcT19.includes(g))
    // lấy OD2 đang trên XE NHÁP bên Bán hàng sang Trung chuyển → xe bên đó rỗng tự bỏ, OD2 vào khung chờ Trung chuyển
    const take2 = await api('/tms/dispatch/segment/take', 'POST', { warehouse_id: WH, od_numbers: [OD[1]], segment: 'TRANSFER', ...(TID19 ? { plan_id: TID19 } : {}) })
    const S19c = await planOf(SID19), T19c = await planOf(TID19)
    check('19d. Hai mảng ghép riêng → Số xe không trùng giữa hai kế hoạch cùng kho × ngày · lấy OD2 đang trên xe NHÁP Bán hàng sang Trung chuyển → xe rỗng bên Bán hàng tự bỏ, OD2 vào khung chờ Trung chuyển, vết taken_away',
      gpS19.s === 200 && gpT19.s === 200 && gcS19.length >= 1 && gcT19.length >= 1 && dup19.length === 0 && take2.s === 200 && (take2.j?.data?.moved_from ?? [])[0]?.rows === 1 && (take2.j?.data?.moved_from ?? [])[0]?.trips_removed === 1
      && !(S19c?.trips ?? []).some(t => t.ods?.some(o => o.od_number === OD[1])) && !!rowOf(T19c, OD[1]) && !rowOf(T19c, OD[1])?.trip_id && (S19c?.params?.taken_away ?? []).some(x => x.od_number === OD[1]),
      `gS19=${gpS19.s} ${gcS19.join(',')} gT=${gpT19.s} ${gcT19.join(',')} dup19=${dup19.join(',')} take2=${take2.s} ${take2.j?.error?.message ?? ''} moved=${JSON.stringify(take2.j?.data?.moved_from)} inT=${!!rowOf(T19c, OD[1])} away=${(S19c?.params?.taken_away ?? []).length}`)
    // 19e — xe đã CHỐT bên kia thì không lấy đơn được (409) — Trung chuyển ghép lại + xác nhận (3 OD), rồi Bán hàng đòi OD3
    const gpT19b = await api(`/tms/dispatch/plans/${TID19}/reoptimize`, 'POST', { review_all: true })
    const cfT19 = await api(`/tms/dispatch/plans/${TID19}/confirm`, 'POST', {})
    const kh19 = await restAll('khvc_lines', `select=do_no,group_code&group_code=like.${PREFIX}*`)
    const take3 = await api('/tms/dispatch/segment/take', 'POST', { warehouse_id: WH, od_numbers: [OD[2]], segment: 'SALES' })
    check('19e. Trung chuyển ghép lại + xác nhận → 3 OD vào Kế hoạch xuất · lấy đơn đang ở kế hoạch ĐÃ CHỐT (không còn mở) → chỉ ghi dấu, không đụng Kế hoạch xuất (200, moved_from rỗng)',
      gpT19b.s === 200 && cfT19.s === 200 && [0, 1, 2].every(i => kh19.some(k => k.do_no === OD[i])) && take3.s === 200 && (take3.j?.data?.moved_from ?? []).length === 0 && kh19.some(k => k.do_no === OD[2]),
      `gT2=${gpT19b.s} cf=${cfT19.s} ${cfT19.j?.error?.message ?? ''} kh=${kh19.map(k => k.do_no).join(',')} take3=${take3.s} moved=${JSON.stringify(take3.j?.data?.moved_from)}`)
    // tab Đã điều: ai đưa đơn vào Kế hoạch xuất (người xác nhận điều vận), lúc nào, bằng cửa nào
    const rv19e = await api(`/tms/dispatch/plans/${TID19}/review`)
    const kv19 = rv19e.j?.data?.ods?.[OD[0]]?.khvc
    check('19e2. Dấu vết "Đã điều": /review trả khvc.by (người xác nhận) + at + source DISPATCH',
      rv19e.s === 200 && !!kv19?.by && !!kv19?.at && kv19?.source === 'DISPATCH',
      `review=${rv19e.s} khvc=${JSON.stringify(kv19 ?? null)}`)
    await restWrite('Customer', 'PATCH', `id=eq.${c3_19?.id}`, { dispatch_transfer: false }).catch(() => {})
    await restWrite('Customer', 'PATCH', `ship_to_code=eq.${SHIP[1]}`, { channel: null }).catch(() => {})
    await restWrite('LookupValue', 'DELETE', `type=eq.customer_channel&value=eq.${CH19}`).catch(() => {})
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=like.QA61OD16*`, { sync_status: 'ACTIVE', updated_at: nowIso() })
    await cleanupTrips()
    // trả OD1–3 về OBSOLETE như [16] đã đặt — không thì [16d] ghép 4+3+3 của OD1–3 lẫn 4+3+3 của OD16A–C thành 9+6+5
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
  }
  // [16c–16d] tiếp — cần kế hoạch p16 còn nguyên: dựng lại nếu [17] đã dọn (cleanupTrips xoá mọi kế hoạch của kho × DAY)
  {
    const again16 = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, load_bands: { [XEPALLET.id]: { min: 80, max: 115 } } })
    if (again16.s === 201) { p16Id = again16.j?.data?.id; await api(`/tms/dispatch/plans/${p16Id}/reoptimize`, 'POST', { review_all: true }) }
  }
    const bad = await api(`/tms/dispatch/plans/${p16Id}/params`, 'PATCH', { load_bands: { [XEPALLET.id]: { min: 50, max: 200 } } })
    const bad2 = await api(`/tms/dispatch/plans/${p16Id}/params`, 'PATCH', { load_bands: { [XEPALLET.id]: { min: 90, max: 80 } } })
    check('16c. Dải sai (trần 200 % · tối thiểu > tối đa) → 400, không ghi', bad.s === 400 && bad2.s === 400, `max200=${bad.s} min>max=${bad2.s}`)
    const back = await api(`/tms/dispatch/plans/${p16Id}/reoptimize`, 'POST', { review_all: true, load_bands: { [XEPALLET.id]: { min: 70, max: 100 } } })
    const tBack = (back.j?.data?.trips ?? []).filter(t => t.ods?.length).map(t => Number(t.pallets)).sort((a, b) => b - a)
    // 07/10 CẬN DƯỚI BẮT BUỘC (user: "đã ràng % cận dưới mà sao lại có xe 5 %"): lô 3 pallet = 33,3 % < 70 KHÔNG thành xe — ở khung chờ
    // của kế hoạch (có mốc), params.under_min ghi xe máy định dùng + % để bàn in chip; trước 07/10 phép này mong 7 + 3 (xe Non tải).
    // 15/10: kèm MÃ LÔ (`lot` = OD nhỏ nhất của lô) — bàn gom khung chờ theo lô bằng mã này, không đoán theo phường + xe + %
    const um = back.j?.data?.params?.under_min ?? {}, umOds = Object.keys(um)
    const poolIn = (back.j?.data?.pool ?? []).filter(o => !o.trip_id && o.reviewed_at).map(o => o.od_number)
    check('16d. Tối ưu lại với dải 70–100 % gửi kèm: dải của lượt ghép thắng dải cũ — 7 pallet lên xe; lô 3 pallet (33,3 % < 70) KHÔNG thành xe, ở khung chờ kế hoạch kèm params.under_min (có mã lô)',
      back.s === 200 && tBack.join('+') === '7' && bandEq(back.j?.data?.params?.load_bands, 70, 100) && back.j?.data?.reoptimized?.under_min === 1
      && umOds.length === 1 && um[umOds[0]]?.pct === 33.3 && um[umOds[0]]?.min === 70 && um[umOds[0]]?.lot === umOds[0] && poolIn.includes(umOds[0]),
      `s=${back.s} xe=${tBack.join('+')} bands=${JSON.stringify(back.j?.data?.params?.load_bands)} under_min=${JSON.stringify(um)} khungChờKH=${poolIn.join(',')}`)
  } else check('16a. Fixture: cần Loại xe cha XEPALLET', false)

  // ── [20] (11/10 — chạy thử QA61WH) ĐUA "Xác nhận" ∥ "kéo OD": hai cửa ghi cùng kế hoạch mà không cùng thuê ⇒ cả hai 200, bàn nói OD2
  //     ở xe 2 còn Kế hoạch xuất + chuyến Xuất kho nói xe 1 (3/3 lần); trễ 250 ms thì xe về NHÁP dù Kế hoạch xuất đã có dòng (hàm tính
  //     lại xe chép trạng thái cũ). Nay: Xác nhận / kéo / sửa xe đều thuê kế hoạch (người sau 409 PLAN_BUSY) + rào DB cấm đổi xe của
  //     OD khi xe đã CONFIRMED + computeTripPatch không ghi status. Phép đo: trạng thái SAU đua phải KHỚP — không xem ai thắng. ──
  {
    await cleanupTrips()
    // chỉ OD1–3 trong pool ([16] để OD16A–C ACTIVE và OD1–3 OBSOLETE — đảo lại cho đúng fixture 4/3/3 ⇒ 2 xe)
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=like.QA61OD16*`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'ACTIVE', updated_at: nowIso() })
    const p20 = await mkPlan(PLAN_BODY)
    const P20 = p20.j?.data
    // kéo OD2 ra XE MỚI (không phụ thuộc máy ghép ra 1 hay 2 xe — cuối gói kho QA đang cho thẻ nhiều xe nên 10 pallet đi một thẻ 2 xe)
    const od2 = (P20?.trips ?? []).flatMap(t => t.ods).find(o => o.od_number === OD[1])
    if (p20.s === 201 && od2) {
      const [cf20, mv20] = await Promise.all([
        api(`/tms/dispatch/plans/${P20.id}/confirm`, 'POST', {}),
        api(`/tms/dispatch/plans/${P20.id}/move`, 'POST', { ids: [od2.id], to: 'new', delta: true }),
      ])
      let after = await planOf(P20.id)
      const kh20 = await restAll('khvc_lines', `select=group_code,do_no&group_code=like.${PREFIX}*&sync_status=neq.OBSOLETE`)
      const board = new Map((after?.trips ?? []).flatMap(t => t.ods.map(o => [o.od_number, { gc: t.group_code, st: t.status }])))
      // mọi dòng Kế hoạch xuất phải trỏ đúng xe trên bàn và xe đó đã CONFIRMED; không xe DRAFT nào có dòng Kế hoạch xuất
      const lineOk = kh20.every(k => board.get(k.do_no)?.gc === k.group_code && board.get(k.do_no)?.st === 'CONFIRMED')
      const draftWithLines = (after?.trips ?? []).filter(t => t.status === 'DRAFT' && kh20.some(k => k.group_code === t.group_code)).map(t => t.group_code)
      const okCodes = ['PLAN_BUSY', 'TRIP_NOT_EDITABLE']
      const codeOk = r => r.s === 200 || (r.s === 409 && okCodes.includes(r.j?.error?.code))
      check('20a. Xác nhận ∥ kéo OD2 (A→B) cùng lúc: người thua nhận 409 PLAN_BUSY / TRIP_NOT_EDITABLE; sau đua bàn KHỚP Kế hoạch xuất, không xe nháp nào có dòng KH xuất',
        codeOk(cf20) && codeOk(mv20) && (cf20.s !== 200 || kh20.length > 0) && lineOk && !draftWithLines.length,
        `confirm=${cf20.s} ${cf20.j?.error?.code ?? ''} · move=${mv20.s} ${mv20.j?.error?.code ?? ''} · KHxuất=${kh20.map(k => `${k.do_no}→${k.group_code.slice(PREFIX.length)}`).join(',')} · bàn=${[...board].map(([od, v]) => `${od}→${v.gc.slice(PREFIX.length)}(${v.st})`).join(',')} · nháp có dòng=${draftWithLines.join(',') || 0}`)
      // rào DB độc lập đường code: đổi xe của dòng OD trên xe đã CONFIRMED thẳng qua PostgREST phải bị từ chối
      if (!(after?.trips ?? []).some(t => t.status === 'CONFIRMED')) { await api(`/tms/dispatch/plans/${P20.id}/confirm`, 'POST', {}); after = await planOf(P20.id) }   // kéo thắng đua ⇒ xác nhận lại để có xe CONFIRMED
      const rowC = (after?.trips ?? []).find(t => t.status === 'CONFIRMED')?.ods?.[0]
      const rail = rowC ? await restWrite('dispatch_trip_od', 'PATCH', `id=eq.${rowC.id}`, { trip_id: null }).then(() => 'ghi được', e => String(e)) : 'không có xe CONFIRMED'
      check('20b. Rào DB trg_dispatch_od_trip_frozen: đổi trip_id của dòng OD trên xe CONFIRMED (ghi thẳng PostgREST) → từ chối TRIP_NOT_EDITABLE',
        /TRIP_NOT_EDITABLE/.test(rail), rail.slice(0, 160))
    } else check('20a. Fixture đua: lập kế hoạch có OD2 trên xe', false, `http=${p20.s} ${p20.j?.error?.message ?? ''} trips=${P20?.trips?.length}`)
    // [20c] XE TRỐNG lúc Xác nhận (11/10): Xác nhận phải BỎ xe trống, kế hoạch không được thành "Chờ ĐVVT" với 0 xe chờ. Từ 15/10 kéo OD1
    //       ra xe mới rồi kéo trả KHÔNG còn để lại xe trống (xe hết OD bị bỏ ngay) ⇒ xe trống ở đây là xe SÓT từ trước 15/10 (ghi thẳng)
    await cleanupTrips()
    const p20c = await mkPlan(PLAN_BODY)
    const Pc = p20c.j?.data
    const tA = tripOfOd(Pc, OD[0]), od1 = tA?.ods?.find(o => o.od_number === OD[0])
    if (p20c.s === 201 && tA && od1) {
      const mvN = await api(`/tms/dispatch/plans/${Pc.id}/move`, 'POST', { ids: [od1.id], to: 'new', delta: true })
      const back = await api(`/tms/dispatch/plans/${Pc.id}/move`, 'POST', { ids: [od1.id], to: 'trip', to_trip_id: tA.id, delta: true })
      const left = (await planOf(Pc.id))?.trips?.filter(t => !t.ods.length).length
      await restWrite('dispatch_trip', 'POST', null, { id: crypto.randomUUID(), plan_id: Pc.id, seq: 88, group_code: `${PREFIX}88`, stops: 0, status: 'DRAFT', updated_at: nowIso() })
      const mid = await planOf(Pc.id)
      const emptyBefore = (mid?.trips ?? []).filter(t => !t.ods.length).length
      const cfc = await api(`/tms/dispatch/plans/${Pc.id}/confirm`, 'POST', {})
      const fin = await planOf(Pc.id)
      const emptyAfter = (fin?.trips ?? []).filter(t => !t.ods.length && t.status !== 'DISCARDED').length
      check('20c. Kéo ra xe mới rồi kéo trả → xe mới bị bỏ ngay (không xe trống) · xe trống SÓT từ trước → Xác nhận bỏ nó (discarded_empty = 1), không còn xe trống, kế hoạch không "Chờ ĐVVT" với 0 xe chờ',
        mvN.s === 200 && back.s === 200 && (back.j?.data?.removed_trip_ids ?? []).length === 1 && left === 0 && emptyBefore === 1 && cfc.s === 200 && cfc.j?.data?.discarded_empty === 1 && emptyAfter === 0
        && (fin?.status !== 'TENDERED' || (fin?.summary?.tendered ?? 0) > 0),
        `new=${mvN.s} back=${back.s} bỏNgay=${(back.j?.data?.removed_trip_ids ?? []).length} trốngSauKéo=${left} trốngTrước=${emptyBefore} confirm=${cfc.s} discarded_empty=${cfc.j?.data?.discarded_empty} trốngSau=${emptyAfter} plan=${fin?.status} tendered=${fin?.summary?.tendered}`)
    } else check('20c. Fixture xe trống: lập kế hoạch', false, `http=${p20c.s}`)
    // [20d] (11/10; 23/10 user: "1 nút giải quyết lỡ tay tạo nhầm kế hoạch — xoá nó đi", "xoá chỉ là soft delete") XOÁ KẾ HOẠCH ĐÃ XÁC NHẬN
    //       một nhát (không Mở lại trước): kế hoạch ĐÃ XOÁ (không phải "Chờ ĐVVT" 0 xe), khung chờ dọn, xe đã chốt GIỮ dòng đơn (xem lại được),
    //       dòng Kế hoạch xuất của các xe gỡ hết, chuyến bên Xuất NGỪNG (giữ lại, không xoá)
    if (Pc?.id) {
      const gcsD = ((await planOf(Pc.id))?.trips ?? []).filter(t => t.status === 'CONFIRMED').map(t => t.group_code)
      const dcD = await api(`/tms/dispatch/plans/${Pc.id}`, 'DELETE')
      const pD = (await restAll('dispatch_plan', `select=status&id=eq.${Pc.id}`))[0]
      const poolD = (await restAll('dispatch_trip_od', `select=id&plan_id=eq.${Pc.id}&trip_id=is.null`)).length
      const keptD = (await restAll('dispatch_trip_od', `select=id&plan_id=eq.${Pc.id}&trip_id=not.is.null`)).length
      const khD = gcsD.length ? (await restAll('khvc_lines', `select=id&group_code=in.(${gcsD.join(',')})`)).length : -1
      const gdD = gcsD.length ? await restAll('GroupDeliveryOrder', `select=plan_dropped&group_code=in.(${gcsD.join(',')})`) : []
      check('20d. XOÁ kế hoạch đã xác nhận (không cần Mở lại): ĐÃ XOÁ, khung chờ dọn, xe đã chốt giữ dòng đơn (xoá mềm), KH xuất gỡ hết, chuyến bên Xuất ngừng (còn đó)',
        gcsD.length > 0 && dcD.s === 200 && dcD.j?.data?.status === 'DISCARDED' && pD?.status === 'DISCARDED' && poolD === 0 && keptD > 0 && khD === 0
        && gdD.length === gcsD.length && gdD.every(g => g.plan_dropped === true),
        `xe=${gcsD.length} xoá=${dcD.s}/${dcD.j?.error?.code ?? dcD.j?.data?.status} plan=${pD?.status} chờ=${poolD} giữ=${keptD} kh=${khD} gdo=${gdD.map(g => g.plan_dropped).join(',')}`)
    }
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
  }

  // ── [21] (14/10 tối — user: "test kỹ phần thay đổi này") LUẬT GHÉP XE Ở MỌI CỬA LÀM TAY + CỬA XÁC NHẬN: từng luật × từng cửa (kéo vào xe ·
  //     Xe mới · chuyển từng OD · đổi dòng xe / tổ hợp xe · Xác nhận), cả ca PHẢI CHẶN lẫn ca PHẢI CHO (khách chưa khai dòng xe · khách chưa có
  //     kênh · Non tải · kéo đơn RA khỏi xe đang sai) + hai người cùng kéo vào một xe. Xe dựng TAY từ khung chờ (mỗi OD một xe qua ô Xe mới) —
  //     không phụ thuộc máy ghép ra mấy xe. Đã phủ chỗ khác: [10g] tải khi kéo · [11c][13l] số khách · [13c] dòng xe được vào khi đổi xe ·
  //     [14c] switch Loại kho · [15h] thẻ nhiều xe. Đi xe riêng / số khách / dòng xe được vào là BẢN CHỤP lúc lập ⇒ khai TRƯỚC khi lập. ──
  {
    await cleanupTrips()
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=like.QA61OD16*`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'ACTIVE', updated_at: nowIso() })
    const vio = (r, code) => r?.s === 409 && r?.j?.error?.code === code
    const em = r => `${r?.s}/${r?.j?.error?.code ?? ''}`
    const cus = await Promise.all(SHIP.map(async s => (await restAll('Customer', `select=id&ship_to_code=eq.${s}`))[0]))
    // dòng xe QA phụ (xoá cuối mục; cleanup dọn `QA61*`): X05 khách KHÔNG được vào · X06 không chở mức bảo quản của hàng (đặt sau khi biết
    // mức của dòng OD) · X07 chỉ 1 điểm · X08 không ghép nhiều xe · X04 chỉ 5 pallet
    const mkVm = (code, o = {}) => api('/tms/vehicle-models', 'POST', { sap_code: code, name: `QA61 ${code}`, parent_type_id: XEPALLET?.id, storage_conditions: ALL_CONDS, capacity_mode: 'PALLET', max_pallets: 9, tariff_unit: 'PER_PALLET', max_drops: 3, allow_multi_vehicle: true, ...o })
    const vr = await Promise.all([mkVm('QA61X05'), mkVm('QA61X06'), mkVm('QA61X07', { max_drops: 1 }), mkVm('QA61X08', { allow_multi_vehicle: false }), mkVm('QA61X04', { max_pallets: 5 })])
    const [X5, X6, X7, X8, X4] = vr.map(r => r.j?.data?.id)
    check('21. Fixture: 5 dòng xe QA phụ (khách không được vào · sai mức bảo quản · 1 điểm · không ghép nhiều xe · 5 pallet) → 201', vr.every(r => r.s === 201), vr.map(r => `${r.s} ${r.j?.error?.message ?? ''}`).join(' | '))
    const ALLV2 = { '*': [...ALLV['*'], X6, X7, X8, X4].filter(Boolean) }   // mọi xe trừ X05
    const setCust = (i, o = {}) => restWrite('Customer', 'PATCH', `id=eq.${cus[i].id}`, { dispatch_vehicles: ALLV2, dispatch_separate: false, max_customers_per_trip: 3, max_customers_by_category: {}, channel: null, updated_at: nowIso(), ...o })
    // lập KHÔNG ghép (mọi OD ở khung chờ) rồi mỗi OD một xe qua ô Xe mới ⇒ A = OD1 (4 pl, W1) · B = OD2 (3 pl, W1) · C = OD3 (3 pl, W2)
    const build = async () => {
      const c = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, allow_mix_channels: false })
      const id = c.j?.data?.id
      let pl = c.j?.data
      const rows = OD.map(od => rowOf(pl, od))
      for (const r of rows) if (r) pl = (await api(`/tms/dispatch/plans/${id}/move`, 'POST', { ids: [r.id], to: 'new' })).j?.data ?? pl
      const A = tripOfOd(pl, OD[0]), B = tripOfOd(pl, OD[1]), C = tripOfOd(pl, OD[2])
      const ok = c.s === 201 && rows.every(Boolean) && !!A && !!B && !!C && new Set([A.id, B.id, C.id]).size === 3
      const mv = (ids, to, tid) => api(`/tms/dispatch/plans/${id}/move`, 'POST', { ids, to, ...(tid ? { to_trip_id: tid } : {}) })
      const pv = (ids, tid) => api(`/tms/dispatch/plans/${id}/preview-move`, 'POST', { ids, to_trip_id: tid })
      return { ok, s: c.s, id, pl, A, B, C, q: rows, mv, pv }
    }
    const tripOfRow = async rowId => (await restAll('dispatch_trip_od', `select=trip_id&id=eq.${rowId}`))[0]?.trip_id

    // ── 21a–21d: đi xe riêng · trộn kênh · nhiều luật một lần · cửa Xác nhận + kéo đơn RA khỏi xe đang sai ──
    await Promise.all([setCust(0, { channel: 'QA61CHA' }), setCust(1, { dispatch_separate: true }), setCust(2, { channel: 'QA61CHB' })])
    const s1 = await build()
    if (s1.ok) {
      const { A, B, q: [r1, r2, r3], mv, pv } = s1
      const pvS = await pv([r1.id], B.id), mvS = await mv([r1.id], 'trip', B.id)
      const oneS = await api(`/tms/dispatch/trips/${A.id}/move-od`, 'POST', { od_number: OD[0], to_trip_id: B.id })
      const revS = await mv([r2.id], 'trip', A.id), newS = await mv([r1.id, r2.id], 'new')
      const stay = [await tripOfRow(r1.id), await tripOfRow(r2.id)]
      check('21a. ĐI XE RIÊNG: kéo khách thường lên xe khách đi riêng · kéo khách đi riêng lên xe khách khác · cả hai ra Xe mới · chuyển từng OD ⇒ 409 SEPARATE_CUSTOMER ở cả 4 · xem trước báo không nhận · OD ở nguyên xe',
        /xe riêng/.test(pvS.j?.data?.blocked ?? '') && vio(mvS, 'SEPARATE_CUSTOMER') && vio(oneS, 'SEPARATE_CUSTOMER') && vio(revS, 'SEPARATE_CUSTOMER')
        && vio(newS, 'SEPARATE_CUSTOMER') && /^Xe mới/.test(newS.j?.error?.message ?? '') && stay[0] === A.id && stay[1] === B.id,
        `xem=${String(pvS.j?.data?.blocked ?? '').slice(0, 50)} kéo=${em(mvS)} từngOD=${em(oneS)} ngược=${em(revS)} xeMới=${em(newS)} ở=${stay.map(x => x?.slice(0, 6)).join(',')}`)
      const pvC = await pv([r3.id], A.id), mvC = await mv([r3.id], 'trip', A.id), newC = await mv([r1.id, r3.id], 'new')
      check('21b. TRỘN KÊNH (kho không cho): kéo đơn kênh B lên xe kênh A · hai kênh ra Xe mới ⇒ 409 CHANNEL_MIX_BLOCKED · xem trước nêu "kênh"',
        /kênh/.test(pvC.j?.data?.blocked ?? '') && vio(mvC, 'CHANNEL_MIX_BLOCKED') && vio(newC, 'CHANNEL_MIX_BLOCKED') && (await tripOfRow(r3.id)) === s1.C.id,
        `xem=${String(pvC.j?.data?.blocked ?? '').slice(0, 60)} kéo=${em(mvC)} xeMới=${em(newC)}`)
      // 15/10 tối (user: "nhận diện xe cùng tuyến phải theo config — xe 1 khách thì đơn khách khác liên quan gì"): cửa fit-check xếp cặp vướng
      // CẤU HÌNH là 'off' (bàn không đánh dấu xe đó), KHÁC 'full' (chỉ vướng sức chứa — [10f2])
      const fk = await api(`/tms/dispatch/plans/${s1.id}/fit-check`, 'POST', { pairs: [{ row_id: r1.id, trip_id: B.id }, { row_id: r3.id, trip_id: A.id }] })
      const fr = fk.j?.data?.results ?? []
      check('21b2. Xe cùng tuyến theo CẤU HÌNH: cặp vướng đi xe riêng / trộn kênh ⇒ fit-check kind "off" (không phải "đầy") kèm lý do',
        fk.s === 200 && fr.length === 2 && fr.every(x => x.kind === 'off' && x.fits === false) && /xe riêng/.test(fr[0]?.reason ?? '') && /kênh/.test(fr[1]?.reason ?? ''),
        `http=${fk.s} ${fk.j?.error?.message ?? ''} ${JSON.stringify(fr.map(x => [x.kind, (x.reason ?? '').slice(0, 50)]))}`)
      const two = await mv([r2.id, r3.id], 'trip', A.id)
      const m2 = two.j?.error?.message ?? ''
      check('21c. Phạm BA luật một lần (đi xe riêng + trộn kênh + 10/9 pallet) ⇒ 409 mã ưu tiên SEPARATE_CUSTOMER, câu liệt kê mỗi luật một dòng "• "',
        vio(two, 'SEPARATE_CUSTOMER') && (m2.match(/\n• /g) ?? []).length === 3 && /xe riêng/.test(m2) && /kênh/.test(m2) && /tải/.test(m2), `${em(two)} ${m2.slice(0, 200)}`)
      // xe sai luật TỪ TRƯỚC (ghi thẳng, như xe kéo trước 14/10): Xác nhận chặn nêu đích danh xe, không ghi gì · kéo đơn RA được · gỡ xong Xác nhận qua
      await restWrite('dispatch_trip_od', 'PATCH', `id=eq.${r3.id}`, { trip_id: A.id, updated_at: nowIso() })
      const cf1 = await api(`/tms/dispatch/plans/${s1.id}/confirm`, 'POST', {})
      const kh1 = (await restAll('khvc_lines', `select=id&group_code=like.${PREFIX}*`)).length
      const out = await mv([r3.id], 'new')
      const cf2 = await api(`/tms/dispatch/plans/${s1.id}/confirm`, 'POST', {})
      const m1 = cf1.j?.error?.message ?? ''
      check('21d. Xe sai luật từ trước ⇒ Xác nhận 409 TRIP_RULE_VIOLATION nêu đích danh xe + luật, KHÔNG ghi Kế hoạch xuất · kéo đơn RA khỏi xe sai → 200 · gỡ xong Xác nhận → 200',
        vio(cf1, 'TRIP_RULE_VIOLATION') && m1.includes(A.group_code) && /kênh/.test(m1) && kh1 === 0 && out.s === 200 && cf2.s === 200,
        `xn1=${em(cf1)} ${m1.slice(0, 140)} · KHxuất=${kh1} · kéo ra=${em(out)} · xn2=${em(cf2)} ${(cf2.j?.error?.message ?? '').slice(0, 100)}`)
    } else check('21a. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s1.s} A=${s1.A?.id} B=${s1.B?.id} C=${s1.C?.id}`)

    // ── 21e–21j: ca PHẢI CHO · chuyển từng OD · đổi dòng xe / tổ hợp xe · xe đang mang dòng xe sai · Non tải · đua ──
    await cleanupTrips()
    await Promise.all([setCust(0, { channel: 'QA61CHA' }), setCust(1), setCust(2, { dispatch_vehicles: {} })])   // khách 3: CHƯA khai dòng xe, CHƯA có kênh
    const s2 = await build()
    if (s2.ok) {
      const { A, B, q: [q1, q2, q3], mv, pv } = s2
      const in3 = await mv([q3.id], 'trip', A.id)
      check('21e. PHẢI CHO: đơn của khách CHƯA KHAI dòng xe + CHƯA có kênh lên xe kênh A (vừa tải, 2 khách ≤ 3) → 200',
        in3.s === 200 && (await tripOfRow(q3.id)) === A.id, `${em(in3)} ${(in3.j?.error?.message ?? '').slice(0, 120)}`)
      const one = await api(`/tms/dispatch/trips/${B.id}/move-od`, 'POST', { od_number: OD[1], to_trip_id: A.id })
      check('21f. CHUYỂN TỪNG OD (panel xe) cùng luật tải: thêm OD2 vào xe đang chở OD1 + OD3 (cả ba > 9 pallet) ⇒ 409 LOAD_EXCEEDED, OD2 ở nguyên xe',
        vio(one, 'LOAD_EXCEEDED') && (await tripOfRow(q2.id)) === B.id, `${em(one)} ${(one.j?.error?.message ?? '').slice(0, 100)}`)
      // ĐỔI DÒNG XE / TỔ HỢP XE trên xe A (OD1 + OD3: 2 khách, ≤ 9 pallet, > 5 pallet). X06 = một mức bảo quản KHÔNG có trong mức của OD1
      const conds1 = q1.conditions ?? []
      const c6 = ALL_CONDS.filter(c => !conds1.includes(c)).slice(0, 1)
      const put6 = conds1.length && c6.length ? await api(`/tms/vehicle-models/${X6}`, 'PUT', { storage_conditions: c6 }) : null
      const vm0 = A.vehicle_model_id
      const pt = b => api(`/tms/dispatch/trips/${A.id}`, 'PATCH', b)
      const p7 = await pt({ vehicle_model_id: X7 }), p4 = await pt({ vehicle_model_id: X4 }), p5 = await pt({ vehicle_model_id: X5 })
      const p6 = put6?.s === 200 ? await pt({ vehicle_model_id: X6 }) : null
      const p8 = await pt({ vehicle_model_ids: [vmId, X8] })
      const maxV = Number(s2.pl?.params?.max_vehicles ?? 1)
      const pMax = maxV < 5 ? await pt({ vehicle_model_ids: Array(maxV + 1).fill(vmId) }) : null
      const aNow = (await restAll('dispatch_trip', `select=vehicle_model_id,extra_vehicle_model_ids&id=eq.${A.id}`))[0]
      const pOk = maxV >= 2 ? await pt({ vehicle_model_ids: [vmId, vmId] }) : { s: 200 }
      const pBack = await pt({ vehicle_model_id: vmId })
      check('21g. ĐỔI DÒNG XE sai luật ⇒ 409 đúng mã — 1 điểm: DROPS_EXCEEDED · 5 pallet: LOAD_EXCEEDED · khách không được vào: VEHICLE_NOT_ALLOWED (nêu khách, bỏ qua khách chưa khai) · sai mức bảo quản: CONDITION_MISMATCH · xe không ghép được / quá số xe của kho: MULTI_VEHICLE_BLOCKED · xe giữ nguyên; tổ hợp đúng luật → 200',
        vio(p7, 'DROPS_EXCEEDED') && vio(p4, 'LOAD_EXCEEDED') && vio(p5, 'VEHICLE_NOT_ALLOWED') && /QA61 NPP 1/.test(p5.j?.error?.message ?? '') && !/QA61 NPP 3/.test(p5.j?.error?.message ?? '')
        && (p6 == null || vio(p6, 'CONDITION_MISMATCH')) && vio(p8, 'MULTI_VEHICLE_BLOCKED') && /không được ghép nhiều xe/.test(p8.j?.error?.message ?? '')
        && (pMax == null || (vio(pMax, 'MULTI_VEHICLE_BLOCKED') && /tối đa/.test(pMax.j?.error?.message ?? '')))
        && aNow?.vehicle_model_id === vm0 && !(aNow?.extra_vehicle_model_ids ?? []).length && pOk.s === 200 && pBack.s === 200,
        `1điểm=${em(p7)} 5pl=${em(p4)} khôngVào=${em(p5)} mức=${p6 ? em(p6) : `bỏ (OD1 mức ${JSON.stringify(conds1)})`} ghép=${em(p8)} quáXe(${maxV})=${pMax ? em(pMax) : '—'} giữXe=${aNow?.vehicle_model_id === vm0} tổHợpĐúng=${em(pOk)} về=${em(pBack)}`)
      // KÉO lên xe đang mang dòng xe sai (ghi thẳng — như xe cũ / cấu hình đổi sau lúc lập)
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${B.id}`, { vehicle_model_id: X5, updated_at: nowIso() })
      const pvN = await pv([q1.id], B.id), mvN = await mv([q1.id], 'trip', B.id)
      let mvK = null
      if (p6) { await restWrite('dispatch_trip', 'PATCH', `id=eq.${B.id}`, { vehicle_model_id: X6, updated_at: nowIso() }); mvK = await mv([q1.id], 'trip', B.id) }
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${B.id}`, { vehicle_model_id: vmId, updated_at: nowIso() })
      check('21h. KÉO lên xe mang dòng xe khách không được vào / không chở được mức bảo quản ⇒ 409 VEHICLE_NOT_ALLOWED / CONDITION_MISMATCH · xem trước báo không nhận · OD ở nguyên xe',
        /không được vào/.test(pvN.j?.data?.blocked ?? '') && vio(mvN, 'VEHICLE_NOT_ALLOWED') && (mvK == null || vio(mvK, 'CONDITION_MISMATCH')) && (await tripOfRow(q1.id)) === A.id,
        `xem=${String(pvN.j?.data?.blocked ?? '').slice(0, 60)} khôngVào=${em(mvN)} mức=${mvK ? em(mvK) : '—'}`)
      const outU = await mv([q3.id], 'new')   // xe A còn mỗi OD1 — dưới ngưỡng Non tải 70 % của kho QA
      const aU = (await restAll('dispatch_trip', `select=underload,load_pct&id=eq.${A.id}`))[0]
      check('21i. PHẢI CHO: kéo đơn ra để xe còn lại NON TẢI → 200, xe mang cờ Non tải (Gom lô dưới tối thiểu do người quyết — không chặn)',
        outU.s === 200 && aU?.underload === true, `${em(outU)} xe A ${aU?.load_pct}% non tải=${aU?.underload}`)
      // ĐUA: xe A = OD1; hai người cùng kéo OD2 và OD3 vào A — mỗi đơn một mình vừa, cả ba > 9 pallet (21f)
      const [ra, rb] = await Promise.all([mv([q2.id], 'trip', A.id), mv([q3.id], 'trip', A.id)])
      const fin = (await restAll('dispatch_trip_od', `select=pallets&trip_id=eq.${A.id}`)).reduce((s, o) => s + Number(o.pallets ?? 0), 0)
      const lose = [ra, rb].find(r => r.s !== 200)
      check('21j. ĐUA: hai người cùng kéo hai đơn vào một xe (một mình vừa, cùng nhau quá 9 pallet) ⇒ đúng MỘT 200, người sau 409 PLAN_BUSY / LOAD_EXCEEDED · xe ≤ 9 pallet',
        [ra, rb].filter(r => r.s === 200).length === 1 && lose?.s === 409 && ['PLAN_BUSY', 'LOAD_EXCEEDED'].includes(lose?.j?.error?.code) && fin <= 9 + 1e-9,
        `a=${em(ra)} b=${em(rb)} xe A=${fin} pallet`)
      // [21k] KÊNH CHỤP LÚC LẬP (15/10, user chốt): đổi kênh khách SAU khi lập không đổi luật của nháp đang mở (kéo / Xác nhận đọc kênh đã
      // chụp trên dòng OD); "Tối ưu lại" nạp lại cấu hình khách ⇒ dòng mang kênh mới và máy tách xe theo kênh
      for (const o of (await restAll('dispatch_trip_od', `select=id,od_number&trip_id=eq.${A.id}`)).filter(o => o.od_number !== OD[0])) await mv([o.id], 'new')
      await setCust(1, { channel: 'QA61CHB' })   // khách 2 đổi kênh SAU khi lập — dòng OD2 vẫn chụp kênh rỗng, khách 1 = QA61CHA
      const kIn = await mv([q2.id], 'trip', A.id)
      // lượt 1 theo dải tải của kho QA (các mục trước có thể để lại "Tối thiểu %" ⇒ xe một khách dưới mức, đơn về khung chờ): dòng của đơn KHÔNG
      // xếp được cũng phải mang kênh mới (bản đầu chỉ chụp lại dòng lên xe — lượt đầu của [21k] đỏ đúng chỗ này). Lượt 2 bỏ qua dải ⇒ hai xe.
      const ro = await api(`/tms/dispatch/plans/${s2.id}/reoptimize`, 'POST', {})
      const pk = ro.j?.data
      const ro2 = await api(`/tms/dispatch/plans/${s2.id}/reoptimize`, 'POST', { load_bypass: true })
      const pk2 = ro2.j?.data
      const t1 = tripOfOd(pk2, OD[0]), t2 = tripOfOd(pk2, OD[1])
      check('21k. KÊNH CHỤP LÚC LẬP: đổi kênh khách 2 sau khi lập ⇒ kéo OD2 lên xe kênh A vẫn CHO · "Tối ưu lại" ⇒ dòng OD2 mang kênh mới kể cả khi ở lại khung chờ · máy xếp ⇒ OD1 và OD2 hai xe',
        kIn.s === 200 && ro.s === 200 && rowOf(pk, OD[1])?.channel === 'QA61CHB' && rowOf(pk, OD[0])?.channel === 'QA61CHA'
        && ro2.s === 200 && !!t1 && !!t2 && t1.id !== t2.id && rowOf(pk2, OD[1])?.channel === 'QA61CHB',
        `kéo=${em(kIn)} ${(kIn.j?.error?.message ?? '').slice(0, 80)} · tối ưu lại=${em(ro)} kênh OD1/OD2=${rowOf(pk, OD[0])?.channel}/${rowOf(pk, OD[1])?.channel} xe=${!!tripOfOd(pk, OD[0])}/${!!tripOfOd(pk, OD[1])} · bỏ qua dải=${em(ro2)} hai xe=${!!t1 && !!t2 && t1.id !== t2.id}`)
    } else check('21e. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s2.s} A=${s2.A?.id} B=${s2.B?.id} C=${s2.C?.id}`)
    await cleanupTrips()
    // ── [21l] CÔNG TẮC "CHO VƯỢT SỐ KHÁCH" của xe (16/10, user chốt "thêm công tắc — switch tiêu chuẩn AppSheet"): mặc định luật 14/10 chặn;
    //     bật cho MỘT xe ⇒ kéo thả + Xác nhận không chặn số khách xe đó; tắt khi xe đang quá trần ⇒ 409 ──
    await Promise.all([setCust(0), setCust(1), setCust(2)])
    const s3 = await build()
    if (s3.ok) {
      const { A, q: [, r2], mv } = s3
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${A.id}`, { vehicle_model_id: X7, updated_at: nowIso() })   // xe 1 điểm giao (ghi thẳng)
      const d0 = await mv([r2.id], 'trip', A.id)
      const on = await api(`/tms/dispatch/trips/${A.id}`, 'PATCH', { allow_extra_drops: true })
      const d1 = await mv([r2.id], 'trip', A.id)
      const off = await api(`/tms/dispatch/trips/${A.id}`, 'PATCH', { allow_extra_drops: false })
      const aNow = (await restAll('dispatch_trip', `select=allow_extra_drops,stops&id=eq.${A.id}`))[0]
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${A.id}`, { allow_extra_drops: false, updated_at: nowIso() })   // ghi thẳng: xe vượt mà công tắc tắt
      const cfNo = await api(`/tms/dispatch/plans/${s3.id}/confirm`, 'POST', {})
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${A.id}`, { allow_extra_drops: true, updated_at: nowIso() })
      const cfYes = await api(`/tms/dispatch/plans/${s3.id}/confirm`, 'POST', {})
      check('21l. CÔNG TẮC "Cho vượt số khách": xe 1 điểm nhận khách thứ hai ⇒ 409 DROPS_EXCEEDED · bật → 200, kéo → 200 (2 khách) · tắt khi đang quá trần → 409 DROPS_EXCEEDED · Xác nhận: công tắc tắt → 409 TRIP_RULE_VIOLATION, bật → 200',
        vio(d0, 'DROPS_EXCEEDED') && on.s === 200 && on.j?.data?.allow_extra_drops === true && d1.s === 200 && vio(off, 'DROPS_EXCEEDED') && aNow?.allow_extra_drops === true && aNow?.stops === 2
        && vio(cfNo, 'TRIP_RULE_VIOLATION') && cfYes.s === 200,
        `kéo=${em(d0)} bật=${em(on)} kéo2=${em(d1)} ${(d1.j?.error?.message ?? '').slice(0, 80)} tắt=${em(off)} xe=${JSON.stringify(aNow)} xnTắt=${em(cfNo)} xnBật=${em(cfYes)} ${(cfYes.j?.error?.message ?? '').slice(0, 120)}`)
    } else check('21l. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s3.s} A=${s3.A?.id} B=${s3.B?.id} C=${s3.C?.id}`)
    await cleanupTrips()
    // ── [21m] SỬA KẾ HOẠCH ĐÃ XÁC NHẬN (16/10 "mở từng xe"; 23/10 "Sửa = bản nháp — Lưu mới tính kế hoạch mới, Khôi phục về bản đã lưu, MỘT
    //     nút Xoá"): kế hoạch CONFIRMED vẫn nhận thao tác mức XE — nạp khung chờ, mở khoá MỘT xe (KH xuất chưa đổi), xe mới từ khung chờ,
    //     Lưu ghi phần đổi (gỡ xe đã chốt bị bỏ hết đơn), Khôi phục, Xoá kế hoạch ⇒ ĐÃ XOÁ, dòng KH xuất 0 ──
    await Promise.all([setCust(0), setCust(1), setCust(2)])
    const s4 = await build()
    if (s4.ok) {
      const { A, B, C, q: [, , r3], mv } = s4
      const P = async () => (await api(`/tms/dispatch/plans/${s4.id}`)).j?.data
      const tripSt = (pl, id) => pl?.trips?.find(t => t.id === id)?.status
      const kh = async gc => (await restAll('khvc_lines', `select=id&group_code=eq.${gc}&sync_status=neq.OBSOLETE`)).length
      for (const t of [A, B, C]) await restWrite('dispatch_trip', 'PATCH', `id=eq.${t.id}`, { transport_company_id: DA.id, updated_at: nowIso() })   // ĐVVT không cần phản hồi ⇒ vào KH xuất ngay
      const cf1 = await api(`/tms/dispatch/plans/${s4.id}/confirm`, 'POST', {})
      const p1 = await P()
      const rp = await api(`/tms/dispatch/plans/${s4.id}/refresh-pool`, 'POST', {})                       // "Sửa": nạp khung chờ trên kế hoạch ĐÃ XÁC NHẬN
      const ro1 = await api(`/tms/dispatch/plans/${s4.id}/reopen`, 'POST', { trip_ids: [C.id] })          // mở lại RIÊNG xe C
      const p2 = await P()
      const khA2 = await kh(A.group_code)
      const mvP = await mv([r3.id], 'pool')                                                                  // đơn của C về khung chờ (C hết đơn ⇒ bỏ)
      // 16/10 tối (user: "sửa mà không có đơn chờ"): nút Sửa = refresh-pool {review_all:true} ⇒ MỌI dòng Chờ điều (reviewed_at null) của kế hoạch
      // nhận mốc ⇒ hiện ở khung chờ trên bàn; không cờ (đường tự nạp OD mới) thì dòng Chờ điều GIỮ NGUYÊN
      const poolRow = async () => (await restAll('dispatch_trip_od', `select=id,reviewed_at&plan_id=eq.${s4.id}&od_number=eq.${OD[2]}&trip_id=is.null`))[0] ?? null
      await restWrite('dispatch_trip_od', 'PATCH', `plan_id=eq.${s4.id}&od_number=eq.${OD[2]}&trip_id=is.null`, { reviewed_at: null, reviewed_by: null, updated_at: nowIso() })
      const rp0 = await api(`/tms/dispatch/plans/${s4.id}/refresh-pool`, 'POST', {})
      const rv0 = (await poolRow())?.reviewed_at ?? null
      // "Không liên quan" của CHÍNH người bấm Sửa ở lại Chờ điều (tự soi 16/10 tối) — ẩn OD rồi review_all ⇒ vẫn null; bỏ ẩn ⇒ vào khung chờ
      const hd = await api(`/tms/dispatch/plans/${s4.id}/hide`, 'POST', { od_numbers: [OD[2]] })
      const rpH = await api(`/tms/dispatch/plans/${s4.id}/refresh-pool`, 'POST', { review_all: true })
      const rvH = (await poolRow())?.reviewed_at ?? null
      const uh = await api(`/tms/dispatch/plans/${s4.id}/unhide`, 'POST', { od_numbers: [OD[2]] })
      const rp1 = await api(`/tms/dispatch/plans/${s4.id}/refresh-pool`, 'POST', { review_all: true })
      const rv1 = (await poolRow())?.reviewed_at ?? null
      // ── [21m0] (20/10, user: "upload ngày mới rồi Sửa ngày cũ + Tối ưu ⇒ đơn ngày mới nhảy vào ngày cũ — khoá tự động với SO tạo sau ngày đi,
      //    chỉ đưa tay; đơn bù"): SO tạo DAY+1 về ZSD02 ⇒ Sửa (review_all) nạp vào Chờ điều với so_created_date = DAY+1 nhưng KHÔNG đặt mốc
      //    (late_skipped = 1); Tối ưu lại review_all không ghép; tick tay (reoptimize ids) mới lên xe ──
      const ODL = 'QA61ODL1', DAYL = new Date(Date.parse(`${DAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
      await restWrite('erp_outbound_orders', 'POST', null, {
        id: crypto.randomUUID(), od_number: ODL, od_item: '10', material_code: FIX.MAT_POOL, qty_base: 2 * perPallet,
        ship_to_code: SHIP[2], ship_to_name: 'QA61 NPP 3', ward_code: W2, region_code: REGION, plant: wh?.sap_plant ?? null, delivery_date: DAY, flow: 'SALE',
        source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: nowIso(), updated_at: nowIso(), so_created_at: `${DAYL}T08:00:00+07:00`,
      })
      const rowL = async () => (await restAll('dispatch_trip_od', `select=id,reviewed_at,so_created_date,trip_id&plan_id=eq.${s4.id}&od_number=eq.${ODL}`))[0] ?? null
      const rpL = await api(`/tms/dispatch/plans/${s4.id}/refresh-pool`, 'POST', { review_all: true })
      const L1 = await rowL()
      const reL = await api(`/tms/dispatch/plans/${s4.id}/reoptimize`, 'POST', { review_all: true })
      const L2 = await rowL()
      // tay 1: tick ở Xem đơn → "Tạo kế hoạch" (ids) ⇒ đặt mốc (2 pallet dưới dải tải nên máy không dựng xe — đúng luật 07/10, không phải cổng chặn)
      const reM = L1 ? await api(`/tms/dispatch/plans/${s4.id}/reoptimize`, 'POST', { ids: [L1.id] }) : { s: 0, j: null }
      const L3 = await rowL()
      // tay 2: kéo lên "Xe mới" trên bàn ⇒ lên xe
      const mvL = L1 ? await mv([L1.id], 'new') : { s: 0, j: null }
      const L4 = await rowL()
      check('21m0. SO TẠO SAU NGÀY ĐI (20/10): Sửa nạp vào Chờ điều với so_created_date = ngày sau, KHÔNG đặt mốc (late_skipped = 1) · Tối ưu lại review_all không ghép · tick (ids) đặt mốc · kéo tay Xe mới ⇒ lên xe',
        rpL.s === 200 && rpL.j?.data?.refreshed?.late_skipped === 1 && !!L1 && L1.so_created_date === DAYL && L1.reviewed_at === null
        && reL.s === 200 && L2?.trip_id == null && L2?.reviewed_at === null && reM.s === 200 && !!L3?.reviewed_at && mvL.s === 200 && !!L4?.trip_id,
        `sửa=${rpL.s} ${rpL.j?.error?.message ?? ''} skipped=${rpL.j?.data?.refreshed?.late_skipped} row=${JSON.stringify(L1)} tối_ưu=${reL.s} sau=${JSON.stringify(L2)} ids=${reM.s} mốc=${!!L3?.reviewed_at} kéo=${mvL.s} ${mvL.j?.error?.message ?? ''} xe=${L4?.trip_id ? 'có' : 'không'}`)
      // dọn (ghi thẳng): dòng OD + xe tay của ODL + dòng ZSD02 — không để lại xe làm lệch các phép sau của [21m]
      await restWrite('dispatch_trip_od', 'DELETE', `plan_id=eq.${s4.id}&od_number=eq.${ODL}`).catch(() => {})
      if (L4?.trip_id) await restWrite('dispatch_trip', 'DELETE', `id=eq.${L4.trip_id}`).catch(() => {})
      await restWrite('erp_outbound_orders', 'DELETE', `od_number=eq.${ODL}`).catch(() => {})
      // 23/10: C đã chốt bị kéo hết đơn ⇒ LƯU gỡ C khỏi Kế hoạch xuất (chuyến C ngừng, giữ lại), bản đã lưu xoá
      const khC1 = await kh(C.group_code)
      const cf2 = await api(`/tms/dispatch/plans/${s4.id}/confirm`, 'POST', {})
      const khC2 = await kh(C.group_code)
      const gC2 = (await restAll('GroupDeliveryOrder', `select=plan_dropped&group_code=eq.${C.group_code}`))[0]
      const ed2 = (await restAll('dispatch_plan_edit', `select=plan_id&plan_id=eq.${s4.id}`)).length
      const mvN = await mv([r3.id], 'new')                                                                   // xe MỚI từ khung chờ trên kế hoạch đã chốt
      const p3 = await P()
      const D = tripOfOd(p3, OD[2])
      const cf3 = await api(`/tms/dispatch/plans/${s4.id}/confirm`, 'POST', {})                           // chỉ ghi xe nháp D
      const p4 = await P()
      // XEM ĐƠN (reuse) trên ngày ĐÃ XÁC NHẬN (23/10, lỗi Ba Vì 02/10: lập thêm nháp thứ hai cùng mảng) ⇒ trả lại đúng kế hoạch đã xác nhận
      const ru = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, reuse: true })
      const ruDraft = (await restAll('dispatch_plan', `select=id&warehouse_id=eq.${WH}&plan_date=eq.${DAY}&segment=eq.SALES&status=eq.DRAFT`)).length
      // KHÔI PHỤC (23/10): Sửa → mở khoá D → kéo đơn của D về khung chờ (D hết đơn bị bỏ) → Khôi phục ⇒ D về đúng bản đã lưu, KH xuất không đổi
      const eb = await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'begin' })
      const ro2 = D ? await api(`/tms/dispatch/plans/${s4.id}/reopen`, 'POST', { trip_ids: [D.id] }) : { s: 0 }
      const mvD = await mv([r3.id], 'pool')
      const khD4 = D ? await kh(D.group_code) : -1
      const rs = await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'restore' })
      const p5 = await P()
      const D5 = p5?.trips?.find(t => t.id === D?.id)
      const khD5 = D ? await kh(D.group_code) : -1
      // CÔNG TẮC XEM | SỬA (23/10): Sửa chưa đổi gì ⇒ GET kèm chữ ký bản đã lưu, "end" 200 bỏ bản lưu · mở khoá D (có thay đổi) ⇒ "end" 409
      // EDIT_DIRTY, bản lưu còn ⇒ Khôi phục
      const edN = async () => (await restAll('dispatch_plan_edit', `select=plan_id&plan_id=eq.${s4.id}`)).length
      await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'begin' })
      const sig = (await P())?.edit
      const en1 = await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'end' })
      const edE1 = await edN()
      await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'begin' })
      const ro4 = D ? await api(`/tms/dispatch/plans/${s4.id}/reopen`, 'POST', { trip_ids: [D.id] }) : { s: 0 }
      const en2 = await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'end' })
      const edE2 = await edN()
      const rs2 = await api(`/tms/dispatch/plans/${s4.id}/edit`, 'POST', { action: 'restore' })
      // XOÁ kế hoạch (23/10, một nút) ⇒ ĐÃ XOÁ, dòng KH xuất của A · B · D gỡ hết
      const dc2 = await api(`/tms/dispatch/plans/${s4.id}`, 'DELETE')
      const p6 = await P()
      check('21m. SỬA KẾ HOẠCH ĐÃ XÁC NHẬN (23/10 Lưu / Khôi phục): xác nhận 3 xe · mở khoá RIÊNG C → C nháp, A·B chốt, KH xuất của C CHƯA đổi · C hết đơn ⇒ LƯU gỡ C (removed 1, KH xuất C = 0, chuyến C ngừng, bản đã lưu xoá) · xe MỚI từ khung chờ lấy Số xe KHÁC C · Xác nhận chỉ ghi xe mới (A giữ mốc chốt) · Xem đơn (reuse) ngày đã xác nhận ⇒ trả lại kế hoạch đó, 0 nháp mới · mở khoá D, kéo hết đơn, KHÔI PHỤC ⇒ D chốt lại đủ đơn, KH xuất D không đổi · công tắc Xem: chưa đổi ⇒ end 200 bỏ bản lưu, mở khoá D ⇒ end 409 EDIT_DIRTY · XOÁ kế hoạch ⇒ ĐÃ XOÁ, KH xuất 0',
        cf1.s === 200 && p1?.status === 'CONFIRMED' && rp.s === 200
        && ro1.s === 200 && ro1.j?.data?.reopened?.trips === 1 && tripSt(p2, C.id) === 'DRAFT' && tripSt(p2, A.id) === 'CONFIRMED' && tripSt(p2, B.id) === 'CONFIRMED' && p2?.status === 'TENDERED' && khC1 === 1 && khA2 === 1
        && mvP.s === 200 && rp0.s === 200 && rv0 === null && hd.s === 200 && rpH.s === 200 && rvH === null && uh.s === 200 && rp1.s === 200 && (rp1.j?.data?.refreshed?.reviewed ?? 0) >= 1 && rv1 !== null
        && cf2.s === 200 && cf2.j?.data?.removed === 1 && khC2 === 0 && gC2?.plan_dropped === true && ed2 === 0
        && mvN.s === 200 && !!D && D.status === 'DRAFT' && D.group_code !== C.group_code && p3?.status === 'TENDERED'
        && cf3.s === 200 && cf3.j?.data?.trips === 1 && p4?.status === 'CONFIRMED' && p4.trips.find(t => t.id === A.id)?.confirmed_at === p1.trips.find(t => t.id === A.id)?.confirmed_at
        && ru.s === 200 && ru.j?.data?.reused === true && ru.j?.data?.id === s4.id && ruDraft === 0
        && eb.s === 200 && ro2.s === 200 && mvD.s === 200 && khD4 === 1 && rs.s === 200 && D5?.status === 'CONFIRMED' && (D5?.ods ?? []).some(o => o.od_number === OD[2]) && khD5 === 1
        && Array.isArray(sig?.trips) && sig.trips.length > 0 && en1.s === 200 && edE1 === 0 && ro4.s === 200 && en2.s === 409 && en2.j?.error?.code === 'EDIT_DIRTY' && edE2 === 1 && rs2.s === 200
        && dc2.s === 200 && p6?.status === 'DISCARDED' && await kh(A.group_code) === 0 && await kh(B.group_code) === 0 && (D ? await kh(D.group_code) : 0) === 0,
        `xn=${em(cf1)}/${p1?.status} nạp=${em(rp)} mởC=${em(ro1)}/${ro1.j?.data?.reopened?.trips} C=${tripSt(p2, C.id)} A=${tripSt(p2, A.id)} B=${tripSt(p2, B.id)} kh=${p2?.status} khC=${khC1} khA=${khA2} · về chờ=${em(mvP)} nạp0=${em(rp0)}/rv=${rv0} ẩn=${em(hd)} nạpẨn=${em(rpH)}/rv=${rvH} bỏẩn=${em(uh)} nạpAll=${em(rp1)}/${rp1.j?.data?.refreshed?.reviewed}/rv=${rv1 ? 'có' : 'null'} · lưu=${em(cf2)}/removed=${cf2.j?.data?.removed} khC=${khC2} gdoC=${gC2?.plan_dropped} bản=${ed2} · xe mới=${em(mvN)} D=${D?.status}/${D?.group_code?.slice(PREFIX.length)} (C=${C.group_code.slice(PREFIX.length)}) kh=${p3?.status} · xn3=${em(cf3)}/${cf3.j?.data?.trips} kh=${p4?.status} · sửa=${em(eb)} mởD=${em(ro2)} kéo=${em(mvD)} khD=${khD4} khôi phục=${em(rs)} D=${D5?.status}/${(D5?.ods ?? []).length} khD=${khD5} · reuse=${em(ru)}/${ru.j?.data?.reused}/${ru.j?.data?.id === s4.id} nháp=${ruDraft} · sig=${sig?.trips?.length} end=${em(en1)}/bản=${edE1} mởD=${em(ro4)} end2=${em(en2)}/bản=${edE2} kp=${em(rs2)} · xoá=${em(dc2)} kh=${p6?.status}`)
    } else check('21m. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s4.s}`)
    // ── [21n] XE MÀ BÊN XUẤT ĐÃ LÀM (23/10, user chốt — thay luật 17/10 "bàn rút xe đã quét, hỏi một lần"): kho đã quét 2 (base) trên chuyến C ⇒
    //     /sync báo đơn đã thực thi · mở khoá C KHÔNG hỏi, KH xuất C giữ nguyên · bỏ hết đơn của C rồi Lưu ⇒ 409 OUTBOUND_WORK_BLOCKS, KHÔNG ghi gì ·
    //     Khôi phục ⇒ C chốt lại · Xoá kế hoạch ⇒ 409 PLAN_HAS_OUTBOUND_WORK · thêm đơn B lên C khi chuyến ĐANG XUẤT ⇒ Lưu 409 (kho phải Tạm dừng) ·
    //     kho Tạm dừng ⇒ Lưu 200: chuyến C GỘP (cùng id, giữ Tạm dừng + 2 đã quét), KH xuất C 2 dòng, B đã chốt hết đơn ⇒ gỡ, chuyến B ngừng ──
    await Promise.all([setCust(0), setCust(1), setCust(2)])
    const s5 = await build()
    if (s5.ok) {
      const { A, B, C, q: [, r2, r3], mv } = s5
      const P5 = async () => (await api(`/tms/dispatch/plans/${s5.id}`)).j?.data
      const st5 = (pl, id) => pl?.trips?.find(t => t.id === id)?.status
      const kh5 = async gc => (await restAll('khvc_lines', `select=id&group_code=eq.${gc}&sync_status=neq.OBSOLETE`)).length
      for (const t of [A, B, C]) await restWrite('dispatch_trip', 'PATCH', `id=eq.${t.id}`, { transport_company_id: DA.id, updated_at: nowIso() })
      const cf0 = await api(`/tms/dispatch/plans/${s5.id}/confirm`, 'POST', {})
      const gdo = async gc => (await restAll('GroupDeliveryOrder', `select=id,status,plan_dropped&group_code=eq.${gc}`))[0] ?? null
      const g0 = await gdo(C.group_code)
      const doC = g0 ? (await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g0.id}`))[0] : null
      const itC = doC ? (await restAll('OutboundItem', `select=id&do_id=eq.${doC.id}`))[0] : null
      if (itC) await restWrite('OutboundItem', 'PATCH', `id=eq.${itC.id}`, { cartons_scanned: 2, updated_at: nowIso() })   // giả lập kho đã quét 2 (base)
      const sy = await api(`/tms/dispatch/plans/${s5.id}/sync`)
      const wOd = (sy.j?.data?.work?.ods ?? []).find(w => w.od_number === OD[2])
      const ro1 = await api(`/tms/dispatch/plans/${s5.id}/reopen`, 'POST', { trip_ids: [C.id] })                 // không hỏi
      const stC1 = st5(await P5(), C.id), khC1 = await kh5(C.group_code), g1 = await gdo(C.group_code)
      const mvP = await mv([r3.id], 'pool')                                                                         // bỏ đơn đã quét khỏi C
      const cfX = await api(`/tms/dispatch/plans/${s5.id}/confirm`, 'POST', {})
      const khC2 = await kh5(C.group_code), g2 = await gdo(C.group_code)
      const rs = await api(`/tms/dispatch/plans/${s5.id}/edit`, 'POST', { action: 'restore' })
      const p3 = await P5(), C3 = p3?.trips?.find(t => t.id === C.id)
      const dl0 = await api(`/tms/dispatch/plans/${s5.id}`, 'DELETE')
      const pSt = (await restAll('dispatch_plan', `select=status&id=eq.${s5.id}`))[0]?.status
      // thêm đơn của B lên C (B hết đơn) khi chuyến C ĐANG XUẤT ⇒ phải Tạm dừng; Tạm dừng ⇒ gộp giữ hàng đã quét
      if (g0) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g0.id}`, { status: 'IN_PROGRESS', started_at: nowIso(), updated_at: nowIso() })
      const ro2 = await api(`/tms/dispatch/plans/${s5.id}/reopen`, 'POST', { trip_ids: [B.id, C.id] })
      const mvBC = await mv([r2.id], 'trip', C.id)
      const cfIP = await api(`/tms/dispatch/plans/${s5.id}/confirm`, 'POST', {})
      if (g0) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g0.id}`, { status: 'PAUSED', updated_at: nowIso() })
      const cfPa = await api(`/tms/dispatch/plans/${s5.id}/confirm`, 'POST', {})
      const g4 = await gdo(C.group_code), gB = await gdo(B.group_code)
      const it4 = itC ? (await restAll('OutboundItem', `select=id,cartons_scanned&id=eq.${itC.id}`))[0] : null
      const nDo4 = g4 ? (await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g4.id}`)).length : 0
      const khC4 = await kh5(C.group_code), khB4 = await kh5(B.group_code)
      check('21n. XE BÊN XUẤT ĐÃ LÀM (23/10): /sync báo đơn đã thực thi (2) · mở khoá C không hỏi, KH xuất C giữ nguyên · bỏ đơn đã quét rồi Lưu ⇒ 409 OUTBOUND_WORK_BLOCKS, không ghi gì · Khôi phục ⇒ C chốt lại · Xoá kế hoạch ⇒ 409 PLAN_HAS_OUTBOUND_WORK · thêm đơn lúc ĐANG XUẤT ⇒ Lưu 409 (Tạm dừng) · Tạm dừng ⇒ Lưu 200, chuyến C GỘP cùng id giữ 2 đã quét, KH xuất C 2 dòng, B gỡ + chuyến B ngừng',
        cf0.s === 200 && !!g0 && !!itC && wOd?.group_code === C.group_code && Number(wOd?.done) === 2
        && ro1.s === 200 && stC1 === 'DRAFT' && khC1 === 1 && g1?.plan_dropped === false
        && mvP.s === 200 && cfX.s === 409 && cfX.j?.error?.code === 'OUTBOUND_WORK_BLOCKS' && (cfX.j?.error?.message ?? '').includes(C.group_code) && khC2 === 1 && g2?.plan_dropped === false
        && rs.s === 200 && C3?.status === 'CONFIRMED' && (C3?.ods ?? []).some(o => o.od_number === OD[2])
        && dl0.s === 409 && dl0.j?.error?.code === 'PLAN_HAS_OUTBOUND_WORK' && pSt !== 'DISCARDED'
        && ro2.s === 200 && mvBC.s === 200 && cfIP.s === 409 && cfIP.j?.error?.code === 'OUTBOUND_WORK_BLOCKS' && /Tạm dừng/.test(cfIP.j?.error?.message ?? '')
        && cfPa.s === 200 && g4?.id === g0.id && g4?.status === 'PAUSED' && g4?.plan_dropped === false && Number(it4?.cartons_scanned) === 2 && nDo4 === 2 && khC4 === 2 && khB4 === 0 && gB?.plan_dropped === true,
        `xn=${em(cf0)} quét=${!!itC} work=${JSON.stringify(wOd)} · mở=${em(ro1)} C=${stC1} khC=${khC1} gdo=${g1?.plan_dropped} · bỏ đơn lưu=${em(cfX)} «${(cfX.j?.error?.message ?? '').slice(0, 140)}» khC=${khC2} · khôi phục=${em(rs)} C=${C3?.status} · xoá=${em(dl0)} plan=${pSt} · mở BC=${em(ro2)} kéo=${em(mvBC)} lưu IP=${em(cfIP)} · lưu PAUSED=${em(cfPa)} ${(cfPa.j?.error?.message ?? '').slice(0, 160)} gdo=${g4?.id === g0?.id}/${g4?.status}/${g4?.plan_dropped} quét=${it4?.cartons_scanned} DO=${nDo4} khC=${khC4} khB=${khB4} gdoB=${gB?.plan_dropped}`)
      if (itC) await restWrite('OutboundItem', 'PATCH', `id=eq.${itC.id}`, { cartons_scanned: 0, updated_at: nowIso() })   // kho trả hàng
      if (g0) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g0.id}`, { status: 'PENDING', started_at: null, updated_at: nowIso() })   // kho huỷ bắt đầu
      await api(`/tms/dispatch/plans/${s5.id}`, 'DELETE')
    } else check('21n. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s5.s}`)
    await cleanupTrips()
    // ── [21o] XE KHÔNG DÒNG XE ở cửa Xác nhận (20/10, chạy thử một ngày Ba Vì — C5 lặp): "Xe mới" cho OD lớn hơn mọi dòng xe khách được vào
    //     tạo xe không dòng xe; trước bản vá Xác nhận 200 · ghi dòng KH xuất cho CẢ lô · đường dội từ chối cả lô ("Thiếu Loại xuất") ⇒ 0 chuyến
    //     Xuất kho mà xe vẫn CONFIRMED. Nay: 422 VEHICLE_MODEL_REQUIRED nêu đích danh xe, KHÔNG ghi gì · chọn dòng xe xong ⇒ 200, đủ chuyến ──
    await Promise.all([setCust(0), setCust(1), setCust(2)])
    const s6 = await build()
    if (s6.ok) {
      const { A, B, C, q: [, , r3], mv } = s6
      const kh6 = async gcs => (await restAll('khvc_lines', `select=id&group_code=in.(${gcs.join(',')})&sync_status=neq.OBSOLETE`)).length
      const gd6 = async gcs => (await restAll('GroupDeliveryOrder', `select=id&group_code=in.(${gcs.join(',')})`)).length
      for (const t of [A, B, C]) await restWrite('dispatch_trip', 'PATCH', `id=eq.${t.id}`, { transport_company_id: DA.id, updated_at: nowIso() })
      await mv([r3.id], 'pool')
      const mvN = await api(`/tms/dispatch/plans/${s6.id}/move`, 'POST', { ids: [r3.id], to: 'new', restore: { seq: 91, vehicle_model_ids: [], transport_company_id: DA.id, locked: false, allow_mix_categories: null } })
      // "Xe mới" không tìm được dòng xe khách được vào (ca thật 20/10: OD lớn hơn mọi dòng xe) ⇒ xe KHÔNG dòng xe. Fixture có dòng xe vừa đủ nên
      // máy luôn gợi ý được — dựng thẳng trạng thái đó (22/10: lượt chạy đầu [21o] đỏ vì xe mới vẫn có dòng xe gợi ý)
      const N0 = tripOfOd(mvN.j?.data, OD[2])
      if (N0) await restWrite('dispatch_trip', 'PATCH', `id=eq.${N0.id}`, { vehicle_model_id: null, extra_vehicle_model_ids: [], updated_at: nowIso() })
      const P6 = (await api(`/tms/dispatch/plans/${s6.id}`)).j?.data
      const N = P6?.trips?.find(t => t.status !== 'DISCARDED' && t.ods.some(o => o.od_number === OD[2]))
      const cfBad = await api(`/tms/dispatch/plans/${s6.id}/confirm`, 'POST', {})
      const gcs = [A.group_code, B.group_code, N?.group_code].filter(Boolean)
      const khBad = await kh6(gcs), stBad = (await api(`/tms/dispatch/plans/${s6.id}`)).j?.data?.trips?.filter(t => gcs.includes(t.group_code)).map(t => t.status)
      const pt = N ? await api(`/tms/dispatch/trips/${N.id}`, 'PATCH', { vehicle_model_id: C.vehicle_model_id }) : { s: 0 }
      const cfOk = await api(`/tms/dispatch/plans/${s6.id}/confirm`, 'POST', {})
      const khOk = await kh6(gcs), gdOk = await gd6(gcs)
      check('21o. XE KHÔNG DÒNG XE: Xác nhận ⇒ 422 VEHICLE_MODEL_REQUIRED nêu Số xe, KHÔNG ghi dòng KH xuất nào, mọi xe giữ nháp · chọn dòng xe ⇒ Xác nhận 200, đủ 3 chuyến Xuất kho',
        mvN.s === 200 && !!N && !N.vehicle_model_id
        && cfBad.s === 422 && cfBad.j?.error?.code === 'VEHICLE_MODEL_REQUIRED' && (cfBad.j?.error?.message ?? '').includes(N.group_code) && khBad === 0 && (stBad ?? []).every(s => s === 'DRAFT')
        && pt.s === 200 && cfOk.s === 200 && !cfOk.j?.data?.derive_failed && khOk === 3 && gdOk === 3,
        `xe mới=${em(mvN)} vm=${N?.vehicle_model_id ?? 'null'} · xn=${em(cfBad)} «${(cfBad.j?.error?.message ?? '').slice(0, 90)}» kh=${khBad} xe=${JSON.stringify(stBad)} · chọn dòng=${em(pt)} xn2=${em(cfOk)} derive_failed=${cfOk.j?.data?.derive_failed} kh=${khOk} gdo=${gdOk}`)
      await api(`/tms/dispatch/plans/${s6.id}`, 'DELETE')   // 23/10: Xoá kế hoạch một nhát (không cần Mở lại)
    } else check('21o. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s6.s}`)
    await cleanupTrips()
    // ── [21p] XOÁ KẾ HOẠCH rồi LẬP LẠI cùng ngày (23/10, user chốt: "đã có thao tác bên Xuất thì bên Xuất phải gỡ ra thì Kế hoạch mới xoá được;
    //     kế hoạch đã xoá thì chuyến bên Xuất vẫn giữ lại, không ghi đè, tạo lại thì có Số xe mới") — thay luật 22/10 (C92: xe chở lại đơn của
    //     chuyến cũ lấy lại số). Kèm C94 (22/10): mở khoá MỘT xe đã khoá tay ⇒ gỡ luôn cờ khoá; Lưu không đổi gì ⇒ chỉ khoá lại ──
    await Promise.all([setCust(0), setCust(1), setCust(2)])
    const s7 = await build()
    if (s7.ok) {
      const { A, B, C } = s7
      for (const t of [A, B, C]) await restWrite('dispatch_trip', 'PATCH', `id=eq.${t.id}`, { transport_company_id: DA.id, updated_at: nowIso() })
      await restWrite('dispatch_trip', 'PATCH', `id=eq.${A.id}`, { locked: true, updated_at: nowIso() })   // khoá tay trước khi chốt
      const cf7 = await api(`/tms/dispatch/plans/${s7.id}/confirm`, 'POST', {})
      const roA = await api(`/tms/dispatch/plans/${s7.id}/reopen`, 'POST', { trip_ids: [A.id] })
      const aAfter = (await restAll('dispatch_trip', `select=status,locked&id=eq.${A.id}`))[0]
      const khA = (await restAll('khvc_lines', `select=id&group_code=eq.${A.group_code}`)).length
      const cfA = await api(`/tms/dispatch/plans/${s7.id}/confirm`, 'POST', {})
      const gC = async () => (await restAll('GroupDeliveryOrder', `select=id,status,plan_dropped&group_code=eq.${C.group_code}`))[0] ?? null
      const g0 = await gC()
      if (g0) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g0.id}`, { status: 'IN_PROGRESS', started_at: nowIso(), updated_at: nowIso() })   // kho Bắt đầu xe C
      const dl0 = await api(`/tms/dispatch/plans/${s7.id}`, 'DELETE')                        // chặn: chuyến C đã bắt đầu
      const g1 = await gC()
      if (g0) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g0.id}`, { status: 'PENDING', started_at: null, updated_at: nowIso() })   // kho Huỷ bắt đầu
      const dl = await api(`/tms/dispatch/plans/${s7.id}`, 'DELETE')
      const g2 = await gC()
      const oldMax = Math.max(A.seq, B.seq, C.seq)
      // lập lại cùng ngày: mọi xe mới nhận Số xe MỚI (lớn hơn mọi số đã có chuyến bên Xuất) — chuyến C không sống lại, không bị ghi đè
      const c8 = await api('/tms/dispatch/plan', 'POST', { ...PLAN_BODY, allow_mix_channels: false })
      const id8 = c8.j?.data?.id
      let pl8 = c8.j?.data
      for (const od of [OD[0], OD[2], OD[1]]) { const r = rowOf(pl8, od); if (r) pl8 = (await api(`/tms/dispatch/plans/${id8}/move`, 'POST', { ids: [r.id], to: 'new' })).j?.data ?? pl8 }
      const nt = [OD[0], OD[1], OD[2]].map(od => tripOfOd(pl8, od)).filter(Boolean)
      for (const t of nt) await restWrite('dispatch_trip', 'PATCH', `id=eq.${t.id}`, { transport_company_id: DA.id, updated_at: nowIso() })
      const cf8 = id8 ? await api(`/tms/dispatch/plans/${id8}/confirm`, 'POST', {}) : { s: 0 }
      const g3 = await gC()
      check('21p. Mở khoá xe đã KHOÁ TAY ⇒ nháp + hết khoá, KH xuất giữ nguyên · Lưu không đổi ⇒ 200 · XOÁ kế hoạch khi chuyến C ĐÃ BẮT ĐẦU ⇒ 409 PLAN_HAS_OUTBOUND_WORK, không gì đổi · kho Huỷ bắt đầu ⇒ Xoá 200, chuyến C ngừng (còn đó) · lập lại cùng ngày ⇒ MỌI xe Số xe MỚI (> số cũ), Xác nhận 200, chuyến C KHÔNG sống lại',
        cf7.s === 200 && roA.s === 200 && aAfter?.status === 'DRAFT' && aAfter?.locked === false && khA === 1 && cfA.s === 200 && cfA.j?.data?.unchanged === 1
        && !!g0 && dl0.s === 409 && dl0.j?.error?.code === 'PLAN_HAS_OUTBOUND_WORK' && (dl0.j?.error?.message ?? '').includes(C.group_code) && g1?.plan_dropped === false
        && dl.s === 200 && g2?.plan_dropped === true
        && c8.s === 201 && nt.length === 3 && nt.every(t => t.seq > oldMax) && cf8.s === 200 && g3?.id === g0.id && g3?.plan_dropped === true,
        `xn=${em(cf7)} mởA=${em(roA)} A=${aAfter?.status}/khoá=${aAfter?.locked} khA=${khA} lưuA=${em(cfA)}/unchanged=${cfA.j?.data?.unchanged} · xoá khi bắt đầu=${em(dl0)} gdoC=${g1?.plan_dropped} · xoá=${em(dl)} gdoC=${g2?.plan_dropped} · lập lại=${c8.s} số=${nt.map(t => t.seq).join(',')} (cũ ≤ ${oldMax}) xn=${em(cf8)} C sau: ngừng=${g3?.plan_dropped}`)
      if (id8) await api(`/tms/dispatch/plans/${id8}`, 'DELETE')
    } else check('21p. Fixture: 3 OD, mỗi OD một xe qua ô Xe mới', false, `plan=${s7.s}`)
    await cleanupTrips()
    await Promise.all([0, 1, 2].map(i => setCust(i, { dispatch_vehicles: ALLV })))
    await restWrite('vehicle_model', 'DELETE', `sap_code=in.(QA61X05,QA61X06,QA61X07,QA61X08,QA61X04)`).catch(() => {})
    await restWrite('erp_outbound_orders', 'PATCH', `od_number=in.(${OD.join(',')})`, { sync_status: 'OBSOLETE', updated_at: nowIso() })
  }
} finally {
  await cleanup()
  const left = (await restAll('dispatch_plan', `select=id&warehouse_id=eq.${WH}&plan_date=eq.${DAY}`)).length
    + (await restAll('khvc_lines', `select=id&group_code=like.${PREFIX}*`)).length
    + (await restAll('erp_outbound_orders', `select=id&od_number=like.QA61*`)).length
    + (await restAll('vehicle_model', `select=id&sap_code=like.QA61*`)).length
  const coLeft = (await restAll('TransportCompany', `select=code&code=in.(${Object.values(QA_CARRIERS).join(',')})`)).map(c => c.code)
  const lkLeft = (await restAll('LookupValue', `select=value&value=in.(${[COND, CAT7, CH13].join(',')})`)).map(r => r.value)
  check('9. Dọn sạch fixture QA61 (kế hoạch · KH xuất · OD · dòng xe · ĐVVT · Loại kho / kênh / ĐK bảo quản của gói)', left === 0 && !coLeft.length && !lkLeft.length,
    `còn ${left} · ĐVVT QA còn ${coLeft.join(',') || 0} · danh mục QA còn ${lkLeft.join(',') || 0}`)
}
finish(PACK)
