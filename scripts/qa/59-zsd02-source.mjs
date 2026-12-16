// GÓI 59 — ZSD02 THAY VL06O làm nguồn DO (đợt 0 TMS điều vận, 22/09; plan docs/plans/TMS_DISPATCH_PLAN.md).
// Bốn điều phải giữ, mỗi điều là một lớp lỗi đã đo được sẽ xảy ra nếu bỏ:
//   [1] Dòng CHƯA có OD KHÔNG được vào sổ OD (SAP để "OD Qty (Base Unit)" = 0 ở 100 % dòng đó → reconcile hiểu
//       "SAP nói 0" và hạ cartons_ordered). Nó chỉ sống ở sổ SO `erp_so_lines` với base DẪN XUẤT có cờ.
//   [2] Đơn vị bán ghi CHỮ (Thùng/Hộp/Cái) phải quy nhãn trước khi so master; nhãn lạ → 400 UNIT_MISMATCH kèm bảng.
//   [3] Hai nguồn cùng sổ: VL06O nạp SAU không xoá cột ZSD02-only; upload lại cùng file = NO-OP (không đổi id).
//   [4] DO flow RETURN/DISCOUNT không được lên Kế hoạch xuất; công tắc `sap_do_source` đóng đúng cửa.
// Fixture QA59_*: dựng bằng file Excel qua API thật, dọn bằng PostgREST.
import { randomUUID } from 'crypto'
import { login, api, restAll, restWrite, resolveFixtures, FIX, BASE, authToken, check, finish, storagePutSigned, storageExists } from './lib.mjs'

const XLSX = (await import('../../backend/node_modules/xlsx/xlsx.mjs')).default
  ?? await import('../../backend/node_modules/xlsx/xlsx.mjs')
const PACK = '59-zsd02-source'
const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}` }
const DELIV = new Date(Date.now() + 40 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })   // xa tương lai — không đụng dữ liệu thật
const OD_CREATED = new Date(Date.now() + 35 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })   // "Thời gian tạo OD" — khác DELIV để lọc Ngày tạo OD không ăn theo Ngày giao
const SO_CREATED = new Date(Date.now() + 33 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })   // "Thời gian tạo SO" — khác cả OD_CREATED
const SO1 = 'QA59SO1', SO2 = 'QA59SO2', SO3 = 'QA59SO3', OD1 = 'QA59OD1', OD3 = 'QA59OD3'
// PLANT = plant của kho kiểm thử QA61WH (16/10, C49 lặp): bản cũ gieo đơn vào plant 1102 = Ba Vì THẬT ⇒ bàn ghép xe đang mở của người dùng
// tự hút "QA59OD1 · QA59 KHÁCH TEST" vào khung chờ nháp thật (pool luỹ tiến + realtime), bước dọn xoá ZSD02 nhưng dòng khung chờ ở lại = dòng ma.
const SHIPTO = 'QA59ST', SHIPTO2 = 'QA59ST2', ROUTE = 'BVQA59', WARD = 'QA59-Test', PLANT = 'QA61P'
const GC = `${FIX.WH_QR.code}_X_${todayVN.slice(8, 10)}${todayVN.slice(5, 7)}${todayVN.slice(2, 4)}_959`
// [4d] chuyến dựng thẳng ở kho kiểm thử riêng của gói 61 (bền, không phải kho thật)
const QA61WH = '6a610000-0000-4000-8000-000000000061', GC_S = 'QA59_SHIPTO_GDO'
// [7] (24/10) GC_K = chuyến ĐÃ XUẤT (hoàn thành) chở QA59OD4 · PLANT_C = plant giả riêng cho nạp BAO PHỦ (không chạm đơn chưa xuất của
// plant QA61P mà gói 61 dùng)
const GC_K = 'QA59_KIN_GDO', PLANT_C = 'QA59P'

await login(); await resolveFixtures()
// [7i] Số xe kiểm thử ở kho QA61WH (khớp khuôn Số xe của kho để đường dựng chuyến bên Xuất nhận) — kho kiểm thử riêng, không phải kho thật
const WH61_CODE = (await restAll('Warehouse', `select=code&id=eq.${QA61WH}`))[0]?.code ?? 'QA61WH'
const GC_R = `${WH61_CODE}_X_${todayVN.slice(8, 10)}${todayVN.slice(5, 7)}${todayVN.slice(2, 4)}_958`
const mat = (await restAll('Material', `select=material_code,base_unit,entry_unit,units_per_carton,short_name&material_code=eq.${FIX.MAT_POOL}`))[0]
const upc = Number(mat?.units_per_carton) || 0
const hasEntry = !!(mat?.entry_unit && upc > 0)
const suThung = hasEntry ? 'Thùng' : (mat?.base_unit === 'KG' ? 'kg' : 'Cái')
const factor = hasEntry ? upc : 1
const bu = mat?.base_unit ?? 'EA'
const loscam = (await restAll('Material', `select=material_code&material_code=eq.810000000`))[0]?.material_code ?? FIX.MAT_POOL
const dvvtDa = (await restAll('TransportCompany', `select=code,name&code=eq.DA`))[0]

// ── Dựng file ZSD02 (tiêu đề NGUYÊN VĂN của SAP) ──
const H = {
  so: 'SO/ PO SAP', od: 'Outbound Delivery', st: 'Ship to code', stn: 'Ship to name', mat: 'Material', matn: 'Material Description',
  plate: 'Biển số xe', disp: 'Trạng thái điều phối xe', sotype: 'SO/ PO type', addr: 'Địa chỉ giao hàng', plant: 'Plant', sloc: 'Sloc',
  note: 'Ghi chú giao hàng', dd: 'Delivery date', item: 'Item', ic: 'Item Category', su: 'Sales unit', soq: 'SO Qty/ SL SO', socar: 'SO Qty CAR/ SL SO THÙNG',
  odq: 'OD Qty', odcar: 'OD Qty CAR/ SL THÙNG đã điều phối', gi: 'Số lượng đã xuất / nhập', region: 'Region/ Tỉnh.TP', route: 'Route/ Tuyến giao hàng',
  gw: 'Gross Weight', ward: 'Tên Phường', dvvt: 'Đơn vị vận chuyển', mroute: 'Mã Route', base: 'OD Qty (Base Unit)', bunit: 'Base Unit',
  pal: 'SL SO PALLET', palod: 'SL PALLET đã điều phối', cancel: 'Trạng thái hủy đơn', dc: 'Distribution Channel',
  odc: 'Thời gian tạo OD', soc: 'Thời gian tạo SO',
}
const row = (o) => ({
  [H.so]: o.so, [H.od]: o.od ?? '', [H.st]: SHIPTO, [H.stn]: 'QA59 KHÁCH TEST', [H.mat]: o.mat, [H.matn]: 'QA59 hàng test',
  [H.plate]: o.plate ?? '', [H.disp]: o.od ? (o.plate ? 'Đã điều phối' : 'Chưa điều phối') : 'Chưa điều phối',
  [H.sotype]: o.sotype ?? 'ZOR1-SO Standard', [H.addr]: 'Địa chỉ QA59', [H.plant]: o.plant ?? PLANT, [H.sloc]: 'FG01', [H.note]: '',
  [H.dd]: dmy(DELIV), [H.item]: '10', [H.ic]: o.ic ?? 'ZTA1-IC Sales Standard', [H.su]: o.su, [H.soq]: o.soq, [H.socar]: o.socar ?? o.soq,
  [H.odq]: o.od ? o.soq : 0, [H.odcar]: o.od ? (o.socar ?? o.soq) : 0, [H.gi]: 0,
  [H.region]: '100-Thành phố Hà Nội', [H.route]: `BV-${WARD}`, [H.gw]: o.gw ?? 0, [H.ward]: WARD, [H.dvvt]: o.dvvt ?? 'Đông Á', [H.mroute]: ROUTE,
  [H.base]: o.od ? o.soq * o.factor : 0, [H.bunit]: o.bunit, [H.pal]: 0.1, [H.palod]: o.od ? 0.1 : 0, [H.cancel]: '',
  [H.odc]: o.od ? dmy(OD_CREATED) : '', [H.soc]: dmy(o.soc ?? SO_CREATED),
  // kênh bán SAP (28/09): khách tự sinh phải mang kênh theo mã đầu cột này — bỏ cột (QA59_NO_DC=1) để chứng minh phép 2h2 ĐỎ
  ...(process.env.QA59_NO_DC ? {} : { [H.dc]: o.dc ?? '20-Modern Trade' }),
})
const ROWS = [
  row({ so: SO1, od: OD1, mat: FIX.MAT_POOL, su: suThung, soq: 10, factor, bunit: bu, gw: 50_000 }),          // có OD — sổ OD
  row({ so: SO2, od: null, mat: FIX.MAT_POOL, su: suThung, soq: 5, factor, bunit: bu, gw: 25_000 }),         // CHƯA OD — chỉ sổ SO
  row({ so: SO3, od: OD3, mat: loscam, su: 'Cái', soq: 2, factor: 1, bunit: 'EA', sotype: 'ZRE3-SO Return Pallet', ic: 'ZRE3-Pallet Return' }),  // RETURN
]
const xlsxOf = (rows) => { const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Data'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) }
async function upload(path, buf, name = 'zsd02.xlsx', fields = {}) {
  const fd = new FormData(); fd.append('file', new Blob([buf]), name)
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') fd.append(k, String(v))
  const r = await fetch(`${BASE}/api${path}`, { method: 'POST', headers: { Authorization: `Bearer ${authToken()}` }, body: fd })
  let j = null; try { j = JSON.parse(await r.text()) } catch { /* */ }
  return { s: r.status, j }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
// cờ hệ thống cache 30 s theo instance ⇒ đo lại tới 45 s
const waitFor = async (fn) => { for (let i = 0; i < 9; i++) { const r = await fn(); if (r) return r; await sleep(5000) } return null }
const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

async function cleanup() {
  await restWrite('reconcile_tasks', 'DELETE', `group_code=eq.${GC_S}`).catch(() => {})
  await restWrite('khvc_lines', 'DELETE', `group_code=in.(${GC_K},${GC_R})`).catch(() => {})
  for (const o of await restAll('TmsOrder', `select=id&order_code=eq.${GC_R}`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
  }
  await restWrite('outbound_events', 'DELETE', `group_code=in.(${GC_K},${GC_R})`).catch(() => {})
  await restWrite('reconcile_tasks', 'DELETE', `group_code=in.(${GC_K},${GC_R})`).catch(() => {})
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=in.(${GC},${GC_S},${GC_K},${GC_R})`)) {
    const dos = await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)
    if (dos.length) { await restWrite('OutboundItem', 'DELETE', `do_id=in.(${dos.map(x => x.id).join(',')})`).catch(() => {}); await restWrite('OutboundDelivery', 'DELETE', `gdo_id=eq.${g.id}`) }
    await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => {})   // [7i] dựng lại chuyến có thể lập việc kho
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=eq.${GC}`).catch(() => {})
  await restWrite('reconcile_tasks', 'DELETE', `group_code=eq.${GC}`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=eq.${SHIPTO2}&auto_created=is.true`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.QA59*`)
  await restWrite('erp_so_lines', 'DELETE', `so_number=like.QA59SO*`)
  await restWrite('od_lineage', 'DELETE', `old_od=like.QA59*`).catch(() => {})
  await restWrite('erp_od_versions', 'DELETE', `od_number=like.QA59*`).catch(() => {})
  await restWrite('zsd02_upload_log', 'DELETE', `plants=ov.{${PLANT},${PLANT_C}}`).catch(() => {})
  await restWrite('sap_route', 'DELETE', `route_code=eq.${ROUTE}`).catch(() => {})
  await restWrite('Customer', 'DELETE', `ship_to_code=eq.${SHIPTO}&auto_created=is.true`).catch(() => {})
  await api('/wms/settings/sap_do_source', 'PUT', { value: 'BOTH' })
}
await cleanup()
await api('/wms/settings/sap_do_source', 'PUT', { value: 'BOTH' })
await waitFor(async () => { const r = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(ROWS)); return r.s === 200 && r.j?.data?.errors_total === 0 ? r : null })

try {
  // ── [1] Kiểm-trước rồi ghi ──
  const pf = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(ROWS))
  check('1a. Preflight 200, 0 lỗi, có ô "Dòng CHƯA OD → chỉ sổ SO" = 1', pf.s === 200 && pf.j?.data?.errors_total === 0
    && pf.j?.data?.extra?.some(e => /CHƯA OD/.test(e.label) && Number(e.value) === 1), `http=${pf.s} errors=${pf.j?.data?.errors_total} extra=${JSON.stringify(pf.j?.data?.extra ?? []).slice(0, 200)}`)
  check('1b. Preflight KHÔNG ghi gì', (await restAll('erp_so_lines', `select=id&so_number=like.QA59SO*`)).length === 0)
  const up = await upload('/external/do-sap/upload-zsd02', xlsxOf(ROWS))
  const d = up.j?.data
  check('1c. Ghi thật: sổ OD 2 dòng (OD1 + OD3), sổ SO 3 dòng, 1 dòng chưa OD', up.s === 200 && d?.od?.inserted === 2 && d?.so?.inserted === 3 && d?.so?.without_od === 1,
    `http=${up.s} od=${JSON.stringify(d?.od)} so=${JSON.stringify(d?.so)}`)
  // 29/09: FE đặt bộ lọc tab "Chưa có OD" (lọc theo Ngày giao) theo khoảng ngày của file để dòng vừa nạp hiện ngay
  check('1d. Kết quả nạp trả khoảng Ngày giao của file (from ≤ to, đúng ngày fixture)', d?.delivery_range?.from === DELIV && d?.delivery_range?.to === DELIV,
    `delivery_range=${JSON.stringify(d?.delivery_range)} kỳ vọng ${DELIV}`)

  // ── [2] Sổ đúng, số đúng, đơn vị đúng ──
  const od1 = (await restAll('erp_outbound_orders', `select=*&od_number=eq.${OD1}`))[0]
  check('2a. Sổ OD: qty_base = SL × hệ số (base SAP), sales_unit quy nhãn CAR/EA, base_unit = master', !!od1
    && Number(od1.qty_base) === 10 * factor && od1.sales_unit === (hasEntry ? 'CAR' : (bu === 'KG' ? 'KG' : 'EA')) && od1.base_unit === bu,
    `qty_base=${od1?.qty_base} (kỳ vọng ${10 * factor}) su=${od1?.sales_unit} bu=${od1?.base_unit}`)
  check('2b. Sổ OD: flow SALE · delivery_date · ward · route · gram→kg (50.000 g = 50 kg) · ĐP xe UNASSIGNED · nguồn ZSD02',
    od1?.flow === 'SALE' && od1?.delivery_date === DELIV && od1?.ward_code === WARD && od1?.route_code === ROUTE
    && Number(od1?.gross_weight_kg) === 50 && od1?.sap_dispatch_status === 'UNASSIGNED' && od1?.source === 'ZSD02',
    `flow=${od1?.flow} dd=${od1?.delivery_date} ward=${od1?.ward_code} route=${od1?.route_code} kg=${od1?.gross_weight_kg} disp=${od1?.sap_dispatch_status} src=${od1?.source}`)
  if (dvvtDa) check('2c. ĐVVT "Đông Á" khớp danh mục → dvvt_code DA (raw giữ nguyên văn)', od1?.dvvt_code === 'DA' && od1?.dvvt_raw === 'Đông Á', `code=${od1?.dvvt_code} raw=${od1?.dvvt_raw}`)
  // 2c2 (24/09): `raw` mang phiên bản hình dạng + ô ngày đã về YYYY-MM-DD — panel chi tiết dòng đọc 26 cột chỉ sống trong raw từ đây
  check('2c2. raw._v = 2 · raw.delivery_date đã chuẩn hoá YYYY-MM-DD', Number(od1?.raw?._v) === 2 && od1?.raw?.delivery_date === DELIV,
    `_v=${od1?.raw?._v} raw.delivery_date=${od1?.raw?.delivery_date}`)
  const so2 = (await restAll('erp_so_lines', `select=*&so_number=eq.${SO2}`))[0]
  check('2d. Sổ SO: dòng chưa OD OPEN · od_number NULL · base DẪN XUẤT = 5 × hệ số · derive_source FILE (hệ số quan sát từ OD1 cùng mã) · cờ derived',
    !!so2 && so2.status === 'OPEN' && so2.od_number === null && Number(so2.qty_so_base) === 5 * factor && so2.qty_base_derived === true
    && (hasEntry ? so2.derive_source === 'FILE' : so2.derive_source === 'SAP') && so2.qty_unresolved === false,
    `status=${so2?.status} od=${so2?.od_number} base=${so2?.qty_so_base} src=${so2?.derive_source} derived=${so2?.qty_base_derived}`)
  check('2e. Dòng chưa OD KHÔNG có mặt trong sổ OD (không có dòng nào mang so_number QA59SO2)',
    (await restAll('erp_outbound_orders', `select=id&so_number=eq.${SO2}`)).length === 0)
  const so1 = (await restAll('erp_so_lines', `select=status,od_number&so_number=eq.${SO1}`))[0]
  check('2f. Dòng có OD trong sổ SO = HAS_OD trỏ đúng OD', so1?.status === 'HAS_OD' && so1?.od_number === OD1, JSON.stringify(so1))
  const od3 = (await restAll('erp_outbound_orders', `select=flow,item_category&od_number=eq.${OD3}`))[0]
  check('2g. Dòng trả pallet (ZRE3) → flow RETURN', od3?.flow === 'RETURN', `flow=${od3?.flow}`)
  check('2h. Tuyến SAP nạp vào sap_route · khách QA59ST tự sinh mang ward_code',
    (await restAll('sap_route', `select=route_code,ward_code&route_code=eq.${ROUTE}`))[0]?.ward_code === WARD
    && (await restAll('Customer', `select=ward_code,region_code&ship_to_code=eq.${SHIPTO}`))[0]?.ward_code === WARD)
  // 2h2 (28/09): kênh khách = kênh bán SAP — khách CHƯA có kênh được ZSD02 tự điền theo mã đầu cột "Distribution Channel"
  // ("20-Modern Trade" → kênh khai sap_dist_channel = 20). Kênh tra từ danh mục, không gõ cứng 'MT'.
  const chans = (await api('/masterdata/customer-channels')).j?.data ?? []
  const chan20 = chans.find(c => String(c.sap_dist_channel ?? '') === '20')
  const custRow = (await restAll('Customer', `select=id,channel&ship_to_code=eq.${SHIPTO}`))[0]
  check('2h2. Khách tự sinh từ ZSD02 mang kênh theo mã SAP 20 của cột Distribution Channel', !!chan20 && custRow?.channel === chan20.value,
    `kênh có mã SAP 20=${chan20?.value ?? 'KHÔNG CÓ'} channel=${custRow?.channel ?? 'TRỐNG'}`)
  // gán tay sang kênh khác — nạp lại file ở [3] phải GIỮ kênh gán tay (ZSD02 chỉ điền cho khách chưa kênh)
  const chanOther = chans.find(c => c.value !== chan20?.value && !/^QA/.test(c.value))
  const setCh = custRow && chanOther ? await api(`/masterdata/customers/${custRow.id}`, 'PUT', { channel: chanOther.value }) : null
  const soList = await api(`/external/so-lines?date_from=${DELIV}&date_to=${DELIV}&status=OPEN&q=QA59`)
  check('2i. GET /external/so-lines liệt kê dòng chưa OD + summary.open ≥ 1 + cờ loadable',
    soList.s === 200 && soList.j?.data?.items?.some(r => r.so_number === SO2 && r.loadable === true) && Number(soList.j?.data?.summary?.open) >= 1,
    `http=${soList.s} n=${soList.j?.data?.items?.length} sum=${JSON.stringify(soList.j?.data?.summary ?? {}).slice(0, 160)}`)
  // 2i2 (23/09, soi bằng mắt trên Preview): ô tổng là BẢN TÓM TẮT CỦA DANH SÁCH — cộng đúng tập ĐANG LỌC.
  // Bản đầu cộng sap_pallets/kg với FILTER (WHERE status='OPEN') cứng trong RPC, còn rows/so_numbers/ship_tos
  // thì theo bộ lọc ⇒ lọc "Đã có OD" cho ra bảng 1.489 dòng bên cạnh "PALLET SAP 0 · TẤN 0", đè lên chính cột
  // Pallet SAP của từng dòng đang in 0,68. Oracle = cộng lại TỪ CHÍNH CÁC DÒNG endpoint vừa trả.
  const soHas = await api(`/external/so-lines?date_from=${DELIV}&date_to=${DELIV}&status=HAS_OD&q=QA59`)
  const it = soHas.j?.data?.items ?? []
  const sHas = soHas.j?.data?.summary ?? {}
  const palTay = Math.round(it.reduce((a, r) => a + Number(r.sap_pallets ?? 0), 0) * 10) / 10
  const kgTay = Math.round(it.reduce((a, r) => a + Number(r.gross_weight_kg ?? 0), 0) * 10) / 10
  check('2i2. Lọc Trạng thái=Đã có OD → ô tổng Pallet SAP / Tấn cộng ĐÚNG các dòng đang lọc (không cứng ở OPEN)',
    soHas.s === 200 && it.length >= 1 && palTay > 0
    && Math.abs(Number(sHas.sap_pallets ?? -1) - palTay) < 0.05 && Math.abs(Number(sHas.kg ?? -1) - kgTay) < 0.5,
    `n=${it.length} band={pallet:${sHas.sap_pallets},kg:${sHas.kg}} cộng-tay={pallet:${palTay},kg:${kgTay}}`)

  const doList = await api(`/external/do-sap?flow=RETURN&delivery_from=${DELIV}&delivery_to=${DELIV}&date_from=${todayVN}&date_to=${todayVN}`)
  check('2j. GET /external/do-sap lọc flow=RETURN + khoảng Ngày giao → thấy OD3, không thấy OD1',
    doList.s === 200 && doList.j?.data?.items?.some(r => r.od_number === OD3) && !doList.j?.data?.items?.some(r => r.od_number === OD1), `http=${doList.s} n=${doList.j?.data?.items?.length}`)
  // 2j2 (03/10, user: "ngày tạo là dữ liệu tôi cần filter trong ZSD02"): khoảng Ngày tạo OD (`od_created_at`, cột "Thời gian tạo OD")
  // là khoảng MỞ dữ liệu độc lập với Ngày nạp — fixture có cột đó = OD_CREATED; khoảng không chứa ngày ⇒ 0 dòng QA59, chứa ⇒ thấy OD1
  const cIn = await api(`/external/do-sap?q=QA59&created_from=${OD_CREATED}&created_to=${OD_CREATED}`)
  const cOut = await api(`/external/do-sap?q=QA59&created_from=2000-01-01&created_to=2000-01-02`)
  check('2j2. GET /external/do-sap lọc khoảng Ngày tạo OD (không cần Ngày nạp): trúng ngày → thấy OD1 · lệch ngày → 0 dòng',
    cIn.s === 200 && cIn.j?.data?.items?.some(r => r.od_number === OD1 && r.od_created_at === OD_CREATED) && cOut.s === 200 && (cOut.j?.data?.items?.length ?? -1) === 0,
    `in: http=${cIn.s} n=${cIn.j?.data?.items?.length} · out: http=${cOut.s} n=${cOut.j?.data?.items?.length}`)
  // 2j3 (03/10, user: "tôi nói filter của nó cơ mà" — Ngày tạo SO): khoảng so_created_at độc lập với Ngày tạo OD (fixture hai ngày khác nhau)
  const sIn = await api(`/external/do-sap?q=QA59&so_created_from=${SO_CREATED}&so_created_to=${SO_CREATED}`)
  const sOut = await api(`/external/do-sap?q=QA59&so_created_from=${OD_CREATED}&so_created_to=${OD_CREATED}`)
  check('2j3. GET /external/do-sap lọc khoảng Ngày tạo SO: trúng ngày tạo SO → thấy OD1 · đặt vào ngày tạo OD → 0 dòng (hai cột không lẫn nhau)',
    sIn.s === 200 && sIn.j?.data?.items?.some(r => r.od_number === OD1 && r.so_created_at === SO_CREATED) && sOut.s === 200 && (sOut.j?.data?.items?.length ?? -1) === 0,
    `in: http=${sIn.s} n=${sIn.j?.data?.items?.length} · out: http=${sOut.s} n=${sOut.j?.data?.items?.length}`)

  // ── [3] Idempotent + hai nguồn cùng sổ ──
  // 3a0 (kiểm lại 22/09): bảng KIỂM-TRƯỚC phải so với sổ đang có — nạp lại đúng file đã nạp thì "Sẽ thêm 0 · Sẽ cập nhật 0 ·
  // Không đổi 5", không phải "Sẽ thêm 5" (bản đầu đếm cả file, ghi thật lại NO-OP ⇒ màn hình nói một đằng máy làm một nẻo).
  const pf2 = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(ROWS))
  const noopTile = pf2.j?.data?.extra?.find(e => /Không đổi/.test(e.label))
  check('3a0. Kiểm-trước lần 2 (file y hệt) = to_insert 0 · to_update 0 · ô "Không đổi" = 5 dòng (2 OD + 3 SO)',
    pf2.s === 200 && pf2.j?.data?.to_insert === 0 && pf2.j?.data?.to_update === 0 && Number(noopTile?.value) === 5,
    `http=${pf2.s} ins=${pf2.j?.data?.to_insert} upd=${pf2.j?.data?.to_update} noop=${noopTile?.value}`)
  const again = await upload('/external/do-sap/upload-zsd02', xlsxOf(ROWS))
  const d2 = again.j?.data
  check('3a. Upload lại cùng file = NO-OP toàn bộ (không đổi id/updated_at)', again.s === 200 && d2?.od?.noop === 2 && d2?.so?.noop === 3 && d2?.od?.inserted === 0 && d2?.so?.inserted === 0,
    `od=${JSON.stringify(d2?.od)} so=${JSON.stringify(d2?.so)}`)
  const custAfter = (await restAll('Customer', `select=channel&ship_to_code=eq.${SHIPTO}`))[0]
  check('3a2. Nạp lại ZSD02 KHÔNG đè kênh đã gán tay của khách', setCh?.s === 200 && !!chanOther && custAfter?.channel === chanOther.value,
    `put=${setCh?.s} channel=${custAfter?.channel} kỳ vọng ${chanOther?.value}`)
  const od1id = od1?.id
  const vl = [{ Delivery: OD1, Item: '10', Material: FIX.MAT_POOL, 'Item Description': 'x', 'Delivery Quantity': 11, 'Sales Unit': hasEntry ? 'CAR' : bu,
    'Actual delivery qty': 11 * factor, 'Base Unit of Measure': bu, 'Ship-to Party': SHIPTO, 'Name ship-to party': 'QA59', Plant: PLANT, 'Storage Location': 'FG01' }]
  // 3b0: cửa VL06O cùng khuôn — dòng OD1 đã có nhưng SL đổi ⇒ kiểm-trước phải nói "Sẽ cập nhật 1 · Sẽ thêm 0"
  const vlPf = await upload('/wms/outbound/upload-vl06o?preflight=1', xlsxOf(vl), 'vl06o.xlsx')
  check('3b0. Kiểm-trước VL06O với dòng đã có nhưng SL đổi = to_insert 0 · to_update 1',
    vlPf.s === 200 && vlPf.j?.data?.to_insert === 0 && vlPf.j?.data?.to_update === 1,
    `http=${vlPf.s} ins=${vlPf.j?.data?.to_insert} upd=${vlPf.j?.data?.to_update}`)
  const vlUp = await upload('/wms/outbound/upload-vl06o', xlsxOf(vl), 'vl06o.xlsx')
  const od1b = (await restAll('erp_outbound_orders', `select=id,qty_base,route_code,ward_code,dvvt_code,flow,delivery_date,source&od_number=eq.${OD1}`))[0]
  check('3b. VL06O nạp SAU đè số lượng nhưng KHÔNG xoá cột ZSD02-only (route/ward/dvvt/flow/ngày giao), giữ id',
    vlUp.s === 200 && od1b?.id === od1id && Number(od1b?.qty_base) === 11 * factor && od1b?.route_code === ROUTE && od1b?.ward_code === WARD
    && od1b?.flow === 'SALE' && od1b?.delivery_date === DELIV,
    `http=${vlUp.s} qty=${od1b?.qty_base} route=${od1b?.route_code} flow=${od1b?.flow} src=${od1b?.source}`)

  // ── [2'] Nhãn đơn vị lạ → 400 UNIT_MISMATCH kèm bảng, không ghi ──
  const bad = await upload('/external/do-sap/upload-zsd02', xlsxOf([row({ so: 'QA59SO9', od: 'QA59OD9', mat: FIX.MAT_POOL, su: 'Thùng lớn', soq: 1, factor, bunit: bu })]))
  check('4a. Đơn vị bán "Thùng lớn" → 400 UNIT_MISMATCH + bảng unit_errors, không ghi dòng', bad.s === 400 && bad.j?.error?.code === 'UNIT_MISMATCH' && (bad.j?.unit_errors?.length ?? 0) > 0
    && (await restAll('erp_outbound_orders', `select=id&od_number=eq.QA59OD9`)).length === 0, `http=${bad.s} code=${bad.j?.error?.code}`)

  // ── [4] DO RETURN không lên Kế hoạch xuất ──
  const cats = (await restAll('LookupValue', 'select=value&type=eq.warehouse_type&order=sort_order')).map(x => x.value)
  const kh = await api('/external/khvc', 'POST', { group_code: GC, do_no: OD3, npp: 'QA59', export_date: DELIV, veh_type: 'Xe Pallet', dvvt: 'QA-SUITE', booking_category: cats[0] })
  check('4b. Thêm dòng Kế hoạch xuất với DO trả pallet (flow RETURN) → 400 nêu lý do, không ghi',
    kh.s === 400 && /TRẢ VỀ|RETURN/i.test(kh.j?.error?.message ?? '') && (await restAll('khvc_lines', `select=id&group_code=eq.${GC}`)).length === 0,
    `http=${kh.s} msg=${(kh.j?.error?.message ?? '').slice(0, 120)}`)
  const khOk = await api('/external/khvc', 'POST', { group_code: GC, do_no: OD1, npp: 'QA59', export_date: DELIV, veh_type: 'Xe Pallet', dvvt: 'QA-SUITE', booking_category: cats[0] })
  check('4c. Cùng cửa với DO bán hàng (flow SALE) → vẫn nhận (201)', khOk.s === 201, `http=${khOk.s} ${(khOk.j?.error?.message ?? '').slice(0, 100)}`)

  // ── [5] Công tắc nguồn — cache cờ 30s theo instance nên đo lại tới 40s ──
  await api('/wms/settings/sap_do_source', 'PUT', { value: 'ZSD02' })
  const vlBlocked = await waitFor(async () => { const r = await upload('/wms/outbound/upload-vl06o', xlsxOf(vl), 'vl06o.xlsx'); return r.s === 409 ? r : null })
  check('5a. sap_do_source=ZSD02 → cửa VL06O trả 409 SOURCE_DISABLED', vlBlocked?.s === 409 && vlBlocked?.j?.error?.code === 'SOURCE_DISABLED', `code=${vlBlocked?.j?.error?.code}`)
  await api('/wms/settings/sap_do_source', 'PUT', { value: 'VL06O' })
  const zsBlocked = await waitFor(async () => { const r = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(ROWS)); return r.s === 409 ? r : null })
  check('5b. sap_do_source=VL06O → cửa ZSD02 trả 409 SOURCE_DISABLED (kể cả preflight)', zsBlocked?.s === 409 && zsBlocked?.j?.error?.code === 'SOURCE_DISABLED', `code=${zsBlocked?.j?.error?.code}`)
  await api('/wms/settings/sap_do_source', 'PUT', { value: 'BOTH' })
  check('5c. Cờ trả về BOTH', (await api('/wms/settings')).j?.data?.find(s => s.key === 'sap_do_source')?.value === 'BOTH')

  // ── [6] FILE LỚN ĐI QUA STORAGE (29/09 — user: ZSD02 8,4 MB bị chặn "vượt giới hạn 4MB") ─────────────────────────
  // FE: xin vé → PUT thẳng lên bucket bằng vé → gọi cửa nạp với { storage_path }. Kiểm: cùng file ⇒ preflight qua storage
  // ra CÙNG số dòng như multipart; file trên bucket bị XOÁ sau khi nạp; path lạ / path của người khác ⇒ 400/403; vé đòi quyền.
  const signBad = await api('/wms/uploads/sign', 'POST', { filename: 'x.txt' })
  const sign = await api('/wms/uploads/sign', 'POST', { filename: 'zsd02.xlsx' })
  const sg = sign.j?.data
  check('6a. Vé đẩy file: .txt → 400 · .xlsx → 200 kèm path theo user + token + bucket excel-uploads',
    signBad.s === 400 && sign.s === 200 && /^u\/[A-Za-z0-9_-]+\/[0-9a-f-]{36}\.xlsx$/.test(sg?.path ?? '') && !!sg?.token && sg?.bucket === 'excel-uploads',
    `bad=${signBad.s} ok=${sign.s} path=${sg?.path}`)
  const putR = sg ? await storagePutSigned(sg.bucket, sg.path, sg.token, xlsxOf(ROWS)) : { s: 0, t: 'no ticket' }
  const pfDirect = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(ROWS))
  const pfStore = sg ? await api('/external/do-sap/upload-zsd02?preflight=1', 'POST', { storage_path: sg.path }) : { s: 0, j: null }
  // so TOÀN BỘ báo cáo preflight (cùng file, cùng thời điểm ⇒ phải y hệt) — so vài ô lẻ thì undefined == undefined cũng "bằng"
  check('6b. PUT bằng vé 200 · preflight qua storage_path ra Y HỆT báo cáo của multipart · file trên bucket đã bị xoá sau nạp',
    putR.s === 200 && pfDirect.s === 200 && pfStore.s === 200 && !!pfStore.j?.data
    && JSON.stringify(pfStore.j?.data) === JSON.stringify(pfDirect.j?.data)
    && !(await storageExists(sg?.bucket, sg?.path)),
    `put=${putR.s} ${putR.t.slice(0, 80)} direct=${pfDirect.s} store=${pfStore.s} ${pfStore.j?.error?.message ?? ''} same=${JSON.stringify(pfStore.j?.data) === JSON.stringify(pfDirect.j?.data)} keys=${Object.keys(pfStore.j?.data ?? {}).join(',')}`)
  // path đúng dạng nhưng KHÔNG có file (path đã dùng có thể còn trong cache CDN của Storage vài phút — không dựa vào nó)
  const gone = await api('/external/do-sap/upload-zsd02?preflight=1', 'POST', { storage_path: `u/${(sg?.path ?? 'u/x/').split('/')[1]}/00000000-0000-4000-8000-000000000000.xlsx` })
  const weird = await api('/external/do-sap/upload-zsd02?preflight=1', 'POST', { storage_path: '../../etc/passwd' })
  const other = await api('/external/do-sap/upload-zsd02?preflight=1', 'POST', { storage_path: 'u/nguoikhac/00000000-0000-4000-8000-000000000000.xlsx' })
  check('6c. storage_path không có file → 400 UPLOAD_MISSING · path rác → 400 · path ngăn người khác → 403 (superadmin thì 400 vì không có file)',
    gone.s === 400 && gone.j?.error?.code === 'UPLOAD_MISSING' && weird.s === 400 && (other.s === 403 || other.s === 400),
    `gone=${gone.s} ${gone.j?.error?.code} weird=${weird.s} other=${other.s}`)

  // ── [4d–4g] (08/10, user chốt "cờ Cần xử lý + chặn kho") SAP ĐỔI KHÁCH GIAO của DO đã lên chuyến ──
  // Trước bản vá: nạp ZSD02 thấy ship-to đổi (nằm trong bizHash) và gọi engine đối chiếu, nhưng engine chỉ so SL / mã / %Date-lô ⇒ bỏ qua
  // im lặng; chuyến vẫn đi khách cũ (%Date theo khách của ĐƠN — C71, phiếu xuất, điểm giao).
  // Chuyến dựng THẲNG ở kho QA61WH (kho kiểm thử riêng — không dựng trên Ba Vì thật, và không phụ thuộc đường dựng chuyến từ Kế hoạch
  // xuất), DO mang ship-to QA59ST + dòng hàng tham chiếu OD1/10; phần kích hoạt đi ĐÚNG đường thật: nạp ZSD02 → engine đối chiếu.
  {
    const mat0 = (await restAll('Material', `select=id,material_code&material_code=eq.${FIX.MAT_POOL}`))[0]
    const ts = new Date().toISOString()
    const [gdo] = await restWrite('GroupDeliveryOrder', 'POST', null, {
      id: randomUUID(), group_code: GC_S, warehouse_id: QA61WH, delivery_date: DELIV, planned_date: DELIV, status: 'PENDING', created_at: ts, updated_at: ts,
    })
    const [dv] = await restWrite('OutboundDelivery', 'POST', null, {
      id: randomUUID(), gdo_id: gdo.id, delivery_code: OD1, distributor_name: 'QA59 KHÁCH TEST', ship_to_code: SHIPTO, created_at: ts, updated_at: ts,
    })
    const [it] = await restWrite('OutboundItem', 'POST', null, {
      id: randomUUID(), do_id: dv.id, material_id: mat0.id, material_code_raw: mat0.material_code, cartons_ordered: 10 * factor, cartons_scanned: 0,
      status: 'PENDING', od_refs: [{ od_number: OD1, od_item: '10', qty_base: 10 * factor }], created_at: ts, updated_at: ts,
    })
    const rowsSt2 = ROWS.map((r, i) => (i === 0 ? { ...r, [H.st]: SHIPTO2, [H.stn]: 'QA59 KHÁCH MỚI' } : r))
    const upSt = await waitFor(async () => { const r = await upload('/external/do-sap/upload-zsd02', xlsxOf(rowsSt2)); return r.s === 200 ? r : null })
    const tasksSt = async () => restAll('reconcile_tasks', `select=id,action,status,gdo_id,detail&group_code=eq.${GC_S}&change_type=eq.SHIPTO_CHANGED`)
    const tk = await tasksSt()
    check('4d. SAP đổi khách giao của DO đã lên chuyến → việc "Cần xử lý" SHIPTO_CHANGED · NEEDS_REVIEW · OPEN gắn đúng chuyến, nêu cả hai ship-to',
      upSt?.s === 200 && tk.length === 1 && tk[0].action === 'NEEDS_REVIEW' && tk[0].status === 'OPEN'
        && tk[0].gdo_id === gdo.id && String(tk[0].detail ?? '').includes(SHIPTO) && String(tk[0].detail ?? '').includes(SHIPTO2),
      `up=${upSt?.s ?? 'timeout'} việc=${tk.length} ${tk[0]?.action}/${tk[0]?.status} · ${String(tk[0]?.detail ?? '').slice(0, 120)}`)
    if (tk.length === 1) {
      // Kho bị CHẶN (cổng SAP): thử quét một tem không có thật trên chuyến chưa bắt đầu — có cổng thì 409 SAP_ISSUE_OPEN, không cổng thì
      // bị chặn vì chưa Bắt đầu ⇒ phép thử không ghi gì trong mọi trường hợp
      const sc = await api(`/wms/outbound/${gdo.id}/items/${it.id}/scan`, 'POST', { qr_code: 'QA59-KHONG-CO', qty_semantics: 'base' })
      check('4e. Còn việc đổi khách chưa quyết ⇒ kho bị chặn quét (409 SAP_ISSUE_OPEN)', sc?.s === 409 && sc?.j?.error?.code === 'SAP_ISSUE_OPEN',
        `http=${sc?.s} code=${sc?.j?.error?.code} ${(sc?.j?.error?.message ?? '').slice(0, 100)}`)
      // Nạp lại có đổi thứ khác trên cùng OD (SL) ⇒ engine chạy lại nhưng KHÔNG đẻ việc đổi khách thứ hai
      await waitFor(async () => { const r = await upload('/external/do-sap/upload-zsd02', xlsxOf(rowsSt2.map((r, i) => (i === 0 ? { ...r, [H.soq]: 12, [H.socar]: 12, [H.odq]: 12, [H.odcar]: 12, [H.base]: 12 * factor } : r)))); return r.s === 200 ? r : null })
      check('4f. Nạp lại (OD đổi SL) → vẫn đúng MỘT việc đổi khách đang mở', (await tasksSt()).filter(x => x.status === 'OPEN').length === 1,
        `${(await tasksSt()).length} việc`)
      // "Áp SAP" không áp thẳng vào chuyến (đổi khách là quyết định điều vận, sửa ở NGUỒN — Kế hoạch xuất); "Giữ WMS" đóng việc
      const ap = await api(`/wms/outbound/reconcile-tasks/${tk[0].id}/resolve`, 'POST', { resolution: 'apply' })
      const kp = await api(`/wms/outbound/reconcile-tasks/${tk[0].id}/resolve`, 'POST', { resolution: 'keep' })
      check('4g. "Áp SAP" → 422 (sửa ở Kế hoạch xuất / gỡ rồi điều lại) · "Giữ WMS" → RESOLVED',
        ap.s === 422 && kp.s === 200 && kp.j?.data?.status === 'RESOLVED', `apply=${ap.s} ${(ap.j?.error?.message ?? '').slice(0, 80)} · keep=${kp.s}/${kp.j?.data?.status}`)
    }
  }

  // ── [7] (24/10, user chốt) NẠP THEO SO — SO trong file là BẢN CUỐI · SO vắng file không đụng (Lẻ) · đơn ĐÃ XUẤT theo app giữ nguyên ·
  //        BAO PHỦ theo NGÀY TẠO SO (thiếu ngày của đơn chưa xuất ⇒ từ chối; SO chưa xuất vắng ⇒ SAP đã xoá) · xoá mềm có lịch sử phiên bản ·
  //        sổ các lần nạp. Thay luật 03/10 "khoảng phủ ngày tạo OD" (OD cũ ngoài khoảng ⇒ cả A lẫn B + C cùng sống). ──
  const rowSo1 = (od) => row({ so: SO1, od, mat: FIX.MAT_POOL, su: suThung, soq: 10, factor, bunit: bu, gw: 50_000 })
  const up7 = await upload('/external/do-sap/upload-zsd02', xlsxOf([rowSo1('QA59OD1B'), ROWS[2]]), 'qa59-7a.xlsx', { kind: 'PARTIAL', file_name: 'qa59-7a.xlsx' })
  const od1x = (await restAll('erp_outbound_orders', `select=sync_status,replaced_by_od&od_number=eq.${OD1}`))[0]
  const lin = await restAll('od_lineage', `select=old_od,new_od,kind,so_number,resolved_at&old_od=eq.${OD1}`)
  const ver1 = await restAll('erp_od_versions', `select=od_number,new_status,old_row&od_number=eq.${OD1}&order=changed_at.desc`)
  check('7a. Nạp Lẻ: SAP xoá OD1, tạo OD1B cùng dòng SO ⇒ OD1 XOÁ MỀM (OBSOLETE, giữ dòng) thay bởi OD1B · phả hệ REPLACE · lịch sử phiên bản có bản cũ (ACTIVE) của OD1',
    up7.s === 200 && up7.j?.data?.od?.replaced?.[0]?.od_number === OD1 && od1x?.sync_status === 'OBSOLETE' && od1x?.replaced_by_od === 'QA59OD1B'
    && lin.length === 1 && lin[0].kind === 'REPLACE' && lin[0].new_od === 'QA59OD1B'
    && ver1.length >= 1 && ver1[0].new_status === 'OBSOLETE' && ver1[0].old_row?.sync_status === 'ACTIVE' && !('raw' in (ver1[0].old_row ?? {})),
    `http=${up7.s} replaced=${JSON.stringify(up7.j?.data?.od?.replaced)} od1=${od1x?.sync_status}/${od1x?.replaced_by_od} lin=${JSON.stringify(lin)} ver=${ver1.length}/${ver1[0]?.new_status}/${ver1[0]?.old_row?.sync_status}`)

  // [7b] Nạp lẻ SO KHÁC (chỉ SO3) ⇒ SO1 không có trong file ⇒ OD1B KHÔNG bị đụng (bản 03/10: vắng trong khoảng phủ là "SAP xoá")
  const up7b = await upload('/external/do-sap/upload-zsd02', xlsxOf([ROWS[2]]), 'qa59-7b.xlsx', { kind: 'PARTIAL' })
  const od1b7b = (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.QA59OD1B`))[0]
  check('7b. Nạp Lẻ chỉ SO3 ⇒ DO của SO1 (vắng file) GIỮ NGUYÊN ACTIVE, gone 0',
    up7b.s === 200 && od1b7b?.sync_status === 'ACTIVE' && (up7b.j?.data?.od?.gone ?? -1) === 0,
    `http=${up7b.s} od1b=${od1b7b?.sync_status} gone=${up7b.j?.data?.od?.gone}`)

  // [7c] SO1 vẫn có trong file nhưng chỉ còn dòng CHƯA có DO (SAP xoá DO, dòng SO mở lại) ⇒ OD1B = SAP bỏ, xoá mềm, không replaced_by
  const up7c = await upload('/external/do-sap/upload-zsd02', xlsxOf([row({ so: SO1, od: null, mat: FIX.MAT_POOL, su: suThung, soq: 10, factor, bunit: bu }), ROWS[2]]), 'qa59-7c.xlsx', { kind: 'PARTIAL' })
  const od1b7c = (await restAll('erp_outbound_orders', `select=sync_status,replaced_by_od&od_number=eq.QA59OD1B`))[0]
  check('7c. SO1 trong file chỉ còn dòng chưa có DO ⇒ OD1B SAP đã bỏ: OBSOLETE, không replaced_by (gone = 1); OD3 còn trong file giữ ACTIVE',
    up7c.s === 200 && up7c.j?.data?.od?.gone === 1 && od1b7c?.sync_status === 'OBSOLETE' && !od1b7c?.replaced_by_od
    && (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.${OD3}`))[0]?.sync_status === 'ACTIVE',
    `http=${up7c.s} gone=${up7c.j?.data?.od?.gone} od1b=${JSON.stringify(od1b7c)}`)

  // [7d] ĐƠN ĐÃ XUẤT theo APP (Số xe trên Kế hoạch xuất + chuyến HOÀN THÀNH, SAP CHƯA post) mà SAP xoá A, tạo B 8 (phần đã đi) + C 2 ⇒ A GIỮ,
  //      cạnh AFTER_POST tới B và C; hàng chờ "Cần xử lý" mang số kho đã quét của A (gợi ý B là phần đã đi)
  const SO4 = 'QA59SO4', OD4 = 'QA59OD4'
  const row4 = (od, q) => row({ so: SO4, od, mat: FIX.MAT_POOL, su: suThung, soq: q, factor, bunit: bu })
  await upload('/external/do-sap/upload-zsd02', xlsxOf([row4(OD4, 10)]), 'qa59-7d0.xlsx', { kind: 'PARTIAL' })
  {
    const mat0 = (await restAll('Material', `select=id,material_code&material_code=eq.${FIX.MAT_POOL}`))[0]
    const ts = new Date().toISOString()
    const [g4] = await restWrite('GroupDeliveryOrder', 'POST', null, { id: randomUUID(), group_code: GC_K, warehouse_id: QA61WH, delivery_date: todayVN, planned_date: todayVN, status: 'COMPLETED', created_at: ts, updated_at: ts })
    const [d4] = await restWrite('OutboundDelivery', 'POST', null, { id: randomUUID(), gdo_id: g4.id, delivery_code: OD4, distributor_name: 'QA59 KHÁCH TEST', ship_to_code: SHIPTO, created_at: ts, updated_at: ts })
    await restWrite('OutboundItem', 'POST', null, { id: randomUUID(), do_id: d4.id, material_id: mat0.id, material_code_raw: mat0.material_code, cartons_ordered: 10 * factor, cartons_scanned: 8 * factor,
      status: 'COMPLETED', od_refs: [{ od_number: OD4, od_item: '10', qty_base: 10 * factor }], created_at: ts, updated_at: ts })
    const ver4a = await restAll('erp_od_versions', `select=id&od_number=eq.${OD4}`)
    await restWrite('khvc_lines', 'POST', null, { id: randomUUID(), group_code: GC_K, do_no: OD4, export_date: todayVN, warehouse_code: FIX.WH_QR.code, source: 'EXCEL', sync_status: 'ACTIVE', updated_at: ts })
    const ver4b = await restAll('erp_od_versions', `select=id&od_number=eq.${OD4}`)
    const flag4 = await restAll('erp_outbound_orders', `select=in_khvc&od_number=eq.${OD4}`)
    // SAP-04 (10/12): cờ in_khvc do trigger app tự lật, không phải SAP sửa dòng ⇒ KHÔNG được sinh phiên bản mới
    check('7d0. Dòng ZSD02 vào Kế hoạch xuất (cờ in_khvc lật) KHÔNG ghi thêm phiên bản vào lịch sử DO',
      flag4.length > 0 && flag4.every(r => r.in_khvc === true) && ver4b.length === ver4a.length,
      `in_khvc=${flag4.map(r => r.in_khvc).join(',')} versions ${ver4a.length}→${ver4b.length}`)
  }
  const up7d = await upload('/external/do-sap/upload-zsd02', xlsxOf([row4('QA59OD4B', 8), row4('QA59OD4C', 2)]), 'qa59-7d.xlsx', { kind: 'PARTIAL' })
  const od4 = (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.${OD4}`))[0]
  const lin4 = await restAll('od_lineage', `select=new_od,kind&old_od=eq.${OD4}&order=new_od`)
  const dec = await api(`/tms/dispatch/decisions?warehouse_id=${QA61WH}`)
  const kin = (dec.j?.data?.rows ?? []).find(r => r.kind === 'KIN' && r.od_number === OD4)
  check('7d. A ĐÃ XUẤT theo app (chuyến hoàn thành, SAP chưa post) mà SAP xoá A tạo B + C ⇒ A GIỮ ACTIVE (kept_shipped 1) · cạnh AFTER_POST A→B, A→C · Cần xử lý có việc KIN mang số đã quét = 8 thùng',
    up7d.s === 200 && od4?.sync_status === 'ACTIVE' && up7d.j?.data?.od?.kept_shipped === 1
    && lin4.map(l => `${l.new_od}:${l.kind}`).join(',') === 'QA59OD4B:AFTER_POST,QA59OD4C:AFTER_POST'
    && !!kin && Math.abs(Number(kin.shipped_base) - 8 * factor) < 0.01 && kin.new_ods?.length === 2
    // 25/10: số HIỂN THỊ quy đổi thùng từng mã (8 thùng, không phải 8 × hệ số hộp) + quy cách mã để FE in "N thùng + M hộp"
    && Math.abs(Number(kin.shipped_entry) - 8) < 0.01 && !!kin.shipped_mat && kin.new_ods.every(n => n.mat && Number(n.qty_entry) > 0),
    `http=${up7d.s} od4=${od4?.sync_status} kept=${up7d.j?.data?.od?.kept_shipped} lin=${JSON.stringify(lin4)} dec=${dec.s} kin=${kin ? `${kin.shipped_base}/${kin.shipped_entry}/${JSON.stringify(kin.shipped_mat)}/${kin.new_ods?.map(n => n.qty_entry).join('+')}` : '✗'}`)

  // [7e] BAO PHỦ thiếu ngày tạo SO của đơn chưa xuất (plant giả QA59P: QA59OLD tạo OLD_SO, file chỉ SO_CREATED) ⇒ kiểm trước lỗi, ghi 422
  const OLD_SO = new Date(Date.now() + 20 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })   // ≠ SO_CREATED
  await restWrite('erp_outbound_orders', 'POST', null, { id: randomUUID(), od_number: 'QA59OLD', od_item: '10', so_number: 'QA59SOOLD', so_item: '10', material_code: FIX.MAT_POOL, qty_base: 1, ship_to_code: SHIPTO, ship_to_name: 'QA59 KHÁCH TEST', ward_code: WARD, plant: PLANT_C, so_created_at: OLD_SO, flow: 'SALE', source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: new Date().toISOString(), updated_at: new Date().toISOString() })
  const rowsC = [row({ so: 'QA59SO5', od: 'QA59OD5', mat: FIX.MAT_POOL, su: suThung, soq: 3, factor, bunit: bu, plant: PLANT_C })]
  const coverOnly = { kind: 'COVER', created_from: SO_CREATED, created_to: SO_CREATED }
  const pf7 = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(rowsC), 'qa59-7e.xlsx', coverOnly)
  const wr7 = await upload('/external/do-sap/upload-zsd02', xlsxOf(rowsC), 'qa59-7e.xlsx', coverOnly)
  const covC = pf7.j?.data?.coverage?.plants?.find(p => p.plant === PLANT_C)
  check(`7e. Bao phủ không chứa ngày tạo SO của đơn chưa xuất QA59OLD (plant ${PLANT_C}) ⇒ kiểm trước lỗi "Phủ ngày tạo SO", will_write 0 · ghi thật 422 COVERAGE_MISSING · QA59OLD vẫn ACTIVE`,
    pf7.s === 200 && pf7.j?.data?.will_write === 0 && (pf7.j?.data?.errors ?? []).some(e => /Phủ ngày tạo SO/.test(e)) && (covC?.missing?.length ?? 0) > 0 && pf7.j?.data?.coverage?.kind === 'COVER'
    && wr7.s === 422 && wr7.j?.error?.code === 'COVERAGE_MISSING' && (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.QA59OLD`))[0]?.sync_status === 'ACTIVE',
    `pf=${pf7.s} will=${pf7.j?.data?.will_write} err0=${(pf7.j?.data?.errors ?? [])[0]?.slice(0, 120)} missing=${covC?.missing?.length} write=${wr7.s}/${wr7.j?.error?.code}`)

  // [7f] Bao phủ khai khoảng KHÔNG chứa ngày tạo SO của dòng trong file ⇒ lỗi "NGOÀI khoảng" (file lọc khác khoảng khai)
  const pf7f = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(rowsC), 'qa59-7f.xlsx', { kind: 'COVER', created_from: OLD_SO, created_to: OLD_SO })
  check('7f. Bao phủ: dòng file có ngày tạo SO NGOÀI khoảng khai ⇒ kiểm trước lỗi, will_write 0',
    pf7f.s === 200 && pf7f.j?.data?.will_write === 0 && (pf7f.j?.data?.errors ?? []).some(e => /NGOÀI khoảng/.test(e)),
    `pf=${pf7f.s} will=${pf7f.j?.data?.will_write} errs=${(pf7f.j?.data?.errors ?? []).join(' | ').slice(0, 160)}`)

  // [7g] Bao phủ khoảng OLD_SO → SO_CREATED: phủ đủ; QA59SOOLD (chưa xuất, tạo trong khoảng) vắng file ⇒ SAP đã xoá ⇒ xoá mềm
  const lo = OLD_SO < SO_CREATED ? OLD_SO : SO_CREATED, hi = OLD_SO < SO_CREATED ? SO_CREATED : OLD_SO
  // [7g0] (24/10 tối, user chốt) bao phủ sắp xoá mềm dù CHỈ 1 SO ⇒ LUÔN đòi tick xác nhận, kiểm trước trả danh sách SO · DO (bản đầu: chỉ đòi khi
  //       vượt max(20, 10 %) ⇒ file lẻ bấm nhầm Bao phủ ở plant nhỏ xoá oan vài chục SO chỉ với một ô vàng)
  const pf7g = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(rowsC), 'qa59-7g.xlsx', { kind: 'COVER', created_from: lo, created_to: hi })
  const wr7g = await upload('/external/do-sap/upload-zsd02', xlsxOf(rowsC), 'qa59-7g.xlsx', { kind: 'COVER', created_from: lo, created_to: hi })
  const gone7g = pf7g.j?.data?.coverage?.gone
  check('7g0. Bao phủ sắp xoá mềm 1 SO mà chưa tick ⇒ kiểm trước khoá (will_write 0, gone_blocked, danh sách có QA59SOOLD / QA59OLD) · ghi thật 422 COVERAGE_SUSPECT · QA59OLD vẫn ACTIVE',
    pf7g.s === 200 && pf7g.j?.data?.will_write === 0 && pf7g.j?.data?.coverage?.gone_blocked === true
    && gone7g?.total === 1 && gone7g?.items?.[0]?.so_number === 'QA59SOOLD' && gone7g?.items?.[0]?.ods?.[0] === 'QA59OLD'
    && wr7g.s === 422 && wr7g.j?.error?.code === 'COVERAGE_SUSPECT' && (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.QA59OLD`))[0]?.sync_status === 'ACTIVE',
    `pf=${pf7g.s} will=${pf7g.j?.data?.will_write} blocked=${pf7g.j?.data?.coverage?.gone_blocked} gone=${JSON.stringify(gone7g)} write=${wr7g.s}/${wr7g.j?.error?.code}`)
  const up7g = await upload('/external/do-sap/upload-zsd02', xlsxOf(rowsC), 'qa59-7g.xlsx', { kind: 'COVER', created_from: lo, created_to: hi, file_name: 'qa59-7g.xlsx', confirm_gone: '1' })
  const old7g = (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.QA59OLD`))[0]
  check('7g. Bao phủ đủ + đã tick xác nhận: SO chưa xuất tạo trong khoảng mà vắng file ⇒ SAP đã xoá cả SO ⇒ QA59OLD xoá mềm (cover_gone_sos 1); QA59OD5 vào sổ',
    up7g.s === 200 && old7g?.sync_status === 'OBSOLETE' && up7g.j?.data?.od?.cover_gone_sos === 1
    && (await restAll('erp_outbound_orders', `select=sync_status&od_number=eq.QA59OD5`))[0]?.sync_status === 'ACTIVE',
    `http=${up7g.s} ${up7g.j?.error?.message?.slice(0, 120) ?? ''} old=${old7g?.sync_status} gone_sos=${up7g.j?.data?.od?.cover_gone_sos}`)

  // [7g1] lượt nạp CHỈ có xoá mềm (file y hệt lần trước, 1 SO SAP đã xoá) ⇒ kiểm trước phải đếm phần xoá vào will_write — bản đầu 0 ⇒ nút
  //       Xác nhận tắt "Không có gì mới", SO đó không bao giờ xoá được (C102)
  await restWrite('erp_outbound_orders', 'POST', null, { id: randomUUID(), od_number: 'QA59OLD2', od_item: '10', so_number: 'QA59SOOLD2', so_item: '10', material_code: FIX.MAT_POOL, qty_base: 1, ship_to_code: SHIPTO, ship_to_name: 'QA59 KHÁCH TEST', ward_code: WARD, plant: PLANT_C, so_created_at: OLD_SO, flow: 'SALE', source: 'EXCEL', sync_status: 'ACTIVE', last_synced_at: new Date().toISOString(), updated_at: new Date().toISOString() })
  const pf7g1 = await upload('/external/do-sap/upload-zsd02?preflight=1', xlsxOf(rowsC), 'qa59-7g1.xlsx', { kind: 'COVER', created_from: lo, created_to: hi, confirm_gone: '1' })
  check('7g1. Bao phủ y hệt lần trước chỉ có 1 SO SAP đã xoá + đã tick ⇒ kiểm trước will_write ≥ 1 (nút Xác nhận bấm được), 0 lỗi',
    pf7g1.s === 200 && (pf7g1.j?.data?.errors_total ?? -1) === 0 && pf7g1.j?.data?.to_insert === 0 && pf7g1.j?.data?.will_write >= 1 && pf7g1.j?.data?.coverage?.gone?.total === 1,
    `pf=${pf7g1.s} errors=${pf7g1.j?.data?.errors_total} ins=${pf7g1.j?.data?.to_insert} will=${pf7g1.j?.data?.will_write} gone=${pf7g1.j?.data?.coverage?.gone?.total}`)

  const cov7 = await api(`/external/do-sap/coverage?plant=${PLANT_C}`)
  const log7 = await api(`/external/do-sap/upload-log?plant=${PLANT_C}`)
  const logP = await api(`/external/do-sap/upload-log?plant=${PLANT}&limit=50`)
  const vers7 = await api(`/external/do-sap/versions?od_number=${OD1}`)
  check('7h. GET coverage (theo ngày tạo SO) · sổ các lần nạp có lần Bao phủ (plant, khoảng, tên file) + lần Lẻ · lịch sử phiên bản OD1 có bản cũ',
    cov7.s === 200 && Array.isArray(cov7.j?.data?.by_so_created) && typeof cov7.j?.data?.pending_ods === 'number'
    && log7.s === 200 && (log7.j?.data?.items ?? []).some(x => x.kind === 'COVER' && x.file_name === 'qa59-7g.xlsx' && x.so_from === lo && x.so_to === hi)
    && (logP.j?.data?.items ?? []).some(x => x.kind === 'PARTIAL' && x.file_name === 'qa59-7a.xlsx')
    && vers7.s === 200 && (vers7.j?.data?.versions ?? []).length >= 1 && vers7.j?.data?.current?.[0]?.sync_status === 'OBSOLETE',
    `cov=${cov7.s} log=${log7.s}/${(log7.j?.data?.items ?? []).length} logP=${(logP.j?.data?.items ?? []).length} vers=${vers7.s}/${(vers7.j?.data?.versions ?? []).length}`)
  // [7k] DO đã XOÁ MỀM (OD1B ở 7c) mà file sau lại có y hệt ⇒ SỐNG LẠI. Bản đầu 24/10 so NO-OP không xét sync_status ⇒ DO nằm OBSOLETE mãi
  //      (đo bằng kịch bản "file lẻ bấm Bao phủ rồi nạp lại SO" — SO trong file không còn DO nào sống)
  const up7k = await upload('/external/do-sap/upload-zsd02', xlsxOf([rowSo1('QA59OD1B')]), 'qa59-7k.xlsx', { kind: 'PARTIAL' })
  const od1b7k = (await restAll('erp_outbound_orders', `select=sync_status,replaced_by_od&od_number=eq.QA59OD1B`))[0]
  check('7k. DO đã xoá mềm xuất hiện lại y hệt trong file ⇒ ACTIVE trở lại, đếm "sửa" (không phải "không đổi")',
    up7k.s === 200 && od1b7k?.sync_status === 'ACTIVE' && !od1b7k?.replaced_by_od && up7k.j?.data?.od?.updated === 1 && up7k.j?.data?.od?.noop === 0,
    `http=${up7k.s} od1b=${JSON.stringify(od1b7k)} od=${JSON.stringify({ upd: up7k.j?.data?.od?.updated, noop: up7k.j?.data?.od?.noop })}`)
  // [7l] (16/12, SAP-09) DO đang "Không điều" mà SAP TÁCH thành hai ⇒ CẢ HAI DO con giữ dấu (bản cũ: chỉ DO đầu, DO kia tự về tab Điều)
  {
    const ODH = 'QA59OD7', rowH = (od, q) => row({ so: 'QA59SO7', od, mat: FIX.MAT_POOL, su: suThung, soq: q, factor, bunit: bu })
    await upload('/external/do-sap/upload-zsd02', xlsxOf([rowH(ODH, 10)]), 'qa59-7l0.xlsx', { kind: 'PARTIAL' })
    await restWrite('dispatch_od_hold', 'POST', null, { id: randomUUID(), warehouse_id: QA61WH, od_number: ODH, hold_until: null, reason: 'QA59 NPP nghỉ', created_by: 'QA59', updated_at: new Date().toISOString() })
    const upH = await upload('/external/do-sap/upload-zsd02', xlsxOf([rowH('QA59OD7B', 6), rowH('QA59OD7C', 4)]), 'qa59-7l.xlsx', { kind: 'PARTIAL' })
    const hs = (await restAll('dispatch_od_hold', `select=od_number&od_number=like.QA59OD7*`)).map(x => x.od_number).sort()
    check('7l. DO "Không điều" bị SAP tách B + C ⇒ cả B lẫn C mang dấu Không điều', upH.s === 200 && hs.includes('QA59OD7B') && hs.includes('QA59OD7C'), `http=${upH.s} ${upH.j?.error?.message ?? ''} dấu=${hs}`)
    await restWrite('dispatch_od_hold', 'DELETE', 'od_number=like.QA59OD7*')
  }
  // [7i–7j] (24/10, user: "SAP tách đơn cả trước và sau khi điều vận sắp lịch, và cả khi kho xếp hàng") — A 10 thùng trên Số xe đã vào Kế
  //  hoạch xuất, kho Tạm dừng sau khi quét 8; SAP xoá A tạo B 8 + C 2 ⇒ Đổi số DO CHỌN DO ở lại xe: chọn C (2 < 8 đã quét) ⇒ 409 không ghi gì;
  //  chọn B ⇒ đổi số, phần đã quét chuyển sang B (không quét lại), C về Chờ điều (cạnh phả hệ TO_POOL). Bản trước: chuyến đã bắt đầu ⇒ 409
  //  "huỷ rồi điều lại", và đổi số luôn đưa CẢ B lẫn C lên xe.
  {
    const SO6 = 'QA59SO6', OD6 = 'QA59OD6'
    const row6 = (od, q) => row({ so: SO6, od, mat: FIX.MAT_POOL, su: suThung, soq: q, factor, bunit: bu })
    await upload('/external/do-sap/upload-zsd02', xlsxOf([row6(OD6, 10)]), 'qa59-7i0.xlsx', { kind: 'PARTIAL' })
    const mat0 = (await restAll('Material', `select=id,material_code&material_code=eq.${FIX.MAT_POOL}`))[0]
    const ts = new Date().toISOString()
    const [g6] = await restWrite('GroupDeliveryOrder', 'POST', null, { id: randomUUID(), group_code: GC_R, warehouse_id: QA61WH, delivery_date: todayVN, planned_date: todayVN, status: 'PAUSED', started_at: ts, created_at: ts, updated_at: ts })
    const [d6] = await restWrite('OutboundDelivery', 'POST', null, { id: randomUUID(), gdo_id: g6.id, delivery_code: OD6, distributor_name: 'QA59 KHÁCH TEST', ship_to_code: SHIPTO, created_at: ts, updated_at: ts })
    const [i6] = await restWrite('OutboundItem', 'POST', null, { id: randomUUID(), do_id: d6.id, material_id: mat0.id, material_code_raw: mat0.material_code, cartons_ordered: 10 * factor, cartons_scanned: 8 * factor,
      status: 'IN_PROGRESS', od_refs: [{ od_number: OD6, od_item: '10', qty_base: 10 * factor }], created_at: ts, updated_at: ts })
    await restWrite('khvc_lines', 'POST', null, { id: randomUUID(), group_code: GC_R, do_no: OD6, npp: 'QA59 KHÁCH TEST', export_date: todayVN, warehouse_code: WH61_CODE, source: 'EXCEL', sync_status: 'ACTIVE', updated_at: ts })
    const up7i = await upload('/external/do-sap/upload-zsd02', xlsxOf([row6('QA59OD6B', 8), row6('QA59OD6C', 2)]), 'qa59-7i.xlsx', { kind: 'PARTIAL' })
    const lin6 = await restAll('od_lineage', `select=new_od,kind&old_od=eq.${OD6}&order=new_od`)
    const ren = (ods) => api('/tms/dispatch/khvc/renumber', 'POST', { warehouse_id: QA61WH, od_number: OD6, group_code: GC_R, new_ods: ods })
    const bad = await ren(['QA59OD6C'])
    const kh0 = await restAll('khvc_lines', `select=do_no&group_code=eq.${GC_R}&sync_status=neq.OBSOLETE`)
    check('7i. SAP tách A (Tạm dừng, đã quét 8) thành B 8 + C 2 ⇒ A thay bởi B (2 cạnh SPLIT) · chọn C ở lại xe ⇒ 409 OUTBOUND_WORK_BLOCKS (kế hoạch mới ít hơn phần đã quét), Kế hoạch xuất vẫn A',
      up7i.s === 200 && lin6.map(l => `${l.new_od}:${l.kind}`).join(',') === 'QA59OD6B:SPLIT,QA59OD6C:SPLIT'
      && bad.s === 409 && bad.j?.error?.code === 'OUTBOUND_WORK_BLOCKS' && kh0.map(k => k.do_no).join(',') === OD6,
      `up=${up7i.s} lin=${JSON.stringify(lin6)} bad=${bad.s}/${bad.j?.error?.code} ${(bad.j?.error?.message ?? '').slice(0, 120)} kh=${kh0.map(k => k.do_no)}`)
    // dòng Kế hoạch xuất thiếu loại xe ⇒ chuyến bên Xuất TỪ CHỐI dựng lại theo DO mới ⇒ cửa đổi số phải HOÀN TÁC (bản đầu 24/10: trả 200 kèm
    // replan_error, Kế hoạch xuất mang B trong khi chuyến Tạm dừng vẫn mang A — đo ở lượt chạy đầu của chính phép này)
    const rej = await ren(['QA59OD6B'])
    const khRej = await restAll('khvc_lines', `select=do_no&group_code=eq.${GC_R}&sync_status=neq.OBSOLETE`)
    const linRej = await restAll('od_lineage', `select=new_od,resolved_at&old_od=eq.${OD6}`)
    check('7j0. Chuyến bên Xuất từ chối dựng lại theo DO mới (dòng thiếu loại xe) ⇒ 409 DERIVE_REJECTED, HOÀN TÁC: Kế hoạch xuất vẫn A, phả hệ chưa giải quyết',
      rej.s === 409 && rej.j?.error?.code === 'DERIVE_REJECTED' && khRej.map(k => k.do_no).join(',') === OD6 && linRej.length === 2 && linRej.every(l => !l.resolved_at),
      `rej=${rej.s}/${rej.j?.error?.code} ${(rej.j?.error?.message ?? '').slice(0, 140)} kh=${khRej.map(k => k.do_no)} lin=${JSON.stringify(linRej)}`)
    const veh = (await restAll('VehicleType', 'select=name&is_active=eq.true&order=name&limit=1'))[0]?.name
    await restWrite('khvc_lines', 'PATCH', `group_code=eq.${GC_R}`, { veh_type: veh, updated_at: new Date().toISOString() })
    const good = await ren(['QA59OD6B'])
    const kh1 = await restAll('khvc_lines', `select=do_no&group_code=eq.${GC_R}&sync_status=neq.OBSOLETE`)
    const linC = (await restAll('od_lineage', `select=resolution,resolved_at&old_od=eq.${OD6}&new_od=eq.QA59OD6C`))[0]
    const it6 = (await restAll('OutboundItem', `select=cartons_scanned,cartons_ordered,od_refs&id=eq.${i6.id}`))[0]
    const dv6 = (await restAll('OutboundDelivery', `select=delivery_code&gdo_id=eq.${g6.id}`)).map(d => d.delivery_code)
    check('7j. Chọn B ở lại xe ⇒ 200, Kế hoạch xuất chỉ còn B · C về Chờ điều (phả hệ TO_POOL) · chuyến Tạm dừng GIỮ 8 đã quét trên dòng hàng giờ mang B (đặt 8, không quét lại)',
      good.s === 200 && !good.j?.data?.replan_error && kh1.map(k => k.do_no).join(',') === 'QA59OD6B' && linC?.resolution === 'TO_POOL' && !!linC?.resolved_at
      && Number(it6?.cartons_scanned) === 8 * factor && Number(it6?.cartons_ordered) === 8 * factor && dv6.join(',') === 'QA59OD6B'
      && (it6?.od_refs ?? []).some(r => r.od_number === 'QA59OD6B'),
      `good=${good.s} ${good.j?.data?.replan_error ?? good.j?.error?.message ?? ''} kh=${kh1.map(k => k.do_no)} linC=${JSON.stringify(linC)} item=${it6?.cartons_scanned}/${it6?.cartons_ordered} refs=${JSON.stringify(it6?.od_refs)} dv=${dv6}`)
  }
} finally {
  await cleanup()
  check('9. Dọn sạch fixture QA59', (await restAll('erp_so_lines', `select=id&so_number=like.QA59SO*`)).length === 0
    && (await restAll('erp_outbound_orders', `select=id&od_number=in.(${OD1},${OD3})`)).length === 0
    && (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC_S}`)).length === 0
    && (await restAll('reconcile_tasks', `select=id&group_code=eq.${GC_S}`)).length === 0)
}
finish(PACK)
