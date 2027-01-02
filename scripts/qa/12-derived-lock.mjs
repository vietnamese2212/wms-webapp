// GÓI DERIVED-LOCK (user chốt 02/08): Xuất/Nhặt lẻ = KẾT QUẢ DẪN XUẤT của VL06O + Kế hoạch xuất.
// Gác: (1) chuyến origin='SAP' khóa sửa phần KẾ HOẠCH trên đơn (422 chỉ đường về nguồn), chuyến tay
// sửa như cũ; (2) CRUD tab Kế hoạch xuất TỰ DỘI xuống chuyến (thêm dòng → sinh chuyến · sửa → cập
// nhật · xóa hết → xóa chuyến PENDING · chuyến đang chạy → reconcile_task, không tự đụng);
// (3) xuất thiếu trên chuyến SAP: message Hoàn thành chỉ đường sửa DO SAP (không bảo sửa đơn).
// Tự seed tag QADRV, tự dọn 0 sót.
import { BASE, login, api, check, finish, restWrite, restAll, FIX, resolveFixtures } from './lib.mjs'
import { randomUUID } from 'crypto'
import { createRequire } from 'module'
// bcrypt của backend — seed tài khoản vai giới hạn cho case scope (mật khẩu ngẫu nhiên, xóa sau)
const bcrypt = createRequire(new URL('../../backend/package.json', import.meta.url))('bcrypt')

console.log('── GÓI DERIVED-LOCK (Xuất = dẫn xuất của VL06O + Kế hoạch xuất) ──')
await login()
await resolveFixtures()
// CỬA đặt lịch BẮT BUỘC từ 03/08 (gói 15 gác luật) — lấy loại đầu danh mục, không viết cứng mã
const BK_CAT = (await restAll('LookupValue', 'select=value&type=eq.warehouse_type&order=sort_order&limit=1'))[0]?.value ?? null
const now = () => new Date().toISOString()
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

const WH_CODE = 'QADRV1'
// Số xe phải đúng định dạng Mãkho_X_ddmmyy_stt (replan chạy NGUYÊN validation của upload)
const [qy, qm, qd] = today.split('-')
const GC = (n) => `${WH_CODE}_X_${qd}${qm}${qy.slice(2)}_${n}`
// ĐVVT + Loại xuất phải KHỚP DANH MỤC thật (validation upload) — neo từ DB, không bịa
const vehTypeName = (await restAll('VehicleType', 'select=name&is_active=eq.true&order=name&limit=1'))[0]?.name
const dvvtName = (await restAll('TransportCompany', 'select=name&type=eq.ĐVVT&order=name&limit=1'))[0]?.name
if (!vehTypeName || !dvvtName) { console.log('❌ thiếu danh mục Loại xe/ĐVVT trên môi trường test'); process.exit(1) }

async function cleanup() {
  const gdos = await restAll('GroupDeliveryOrder', `select=id&group_code=like.${WH_CODE}*`)
  const gids = gdos.map(g => g.id)
  if (gids.length) {
    const csv = `(${gids.join(',')})`
    const dos = await restAll('OutboundDelivery', `select=id&gdo_id=in.${csv}`)
    if (dos.length) {
      const doCsv = `(${dos.map(d => d.id).join(',')})`
      const items = await restAll('OutboundItem', `select=id&do_id=in.${doCsv}`)
      if (items.length) await restWrite('OutboundScanEntry', 'DELETE', `item_id=in.(${items.map(i => i.id).join(',')})`).catch(() => {})
      await restWrite('OutboundItem', 'DELETE', `do_id=in.${doCsv}`)
      await restWrite('OutboundDelivery', 'DELETE', `gdo_id=in.${csv}`)
    }
    await restWrite('reconcile_tasks', 'DELETE', `group_code=like.${WH_CODE}*`)
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=in.${csv}`)
  }
  await restWrite('reconcile_tasks', 'DELETE', `group_code=like.${WH_CODE}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=like.${WH_CODE}*`).catch(() => {})
  // LỆNH VẬN CHUYỂN tự sinh theo Số xe (03/08) — phải dọn TRƯỚC khi xóa kho, không thì FK chặn
  // (`TmsOrder_warehouse_id_fkey`). Đây là hệ quả của Kế hoạch VC dẫn xuất: cleaner cũ không biết.
  const tmsOrders = await restAll('TmsOrder', `select=id&order_code=like.${WH_CODE}*`)
  for (const o of tmsOrders) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`)
  }
  await restWrite('khvc_lines', 'DELETE', `group_code=like.${WH_CODE}*`)
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.QADRVDO*`)
  // KHÁCH HÀNG TỰ SINH (11/09): upload/derive gặp ship-to lạ thì `ensureCustomers` tự tạo dòng
  // trong danh mục Khách hàng. Cleaner cũ không biết nên mỗi lượt chạy để lại rác trong danh mục
  // thật — đúng lớp "bảng CHA sống sót sau khi con bị xoá" đã vấp ở GDO 23/07.
  await restWrite('Customer', 'DELETE', 'ship_to_code=in.(QADRVSHIP,QACAP)').catch(() => {})
  // pool tồn dựng cho case nhặt lẻ (12c) — xóa theo kho test trước khi xóa kho
  const whs = await restAll('Warehouse', `select=id&code=eq.${WH_CODE}`)
  for (const w of whs) await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
  await restWrite('Warehouse', 'DELETE', `code=eq.${WH_CODE}`)
}
await cleanup()

// ── Seed nền: kho QTY + 2 DO raw (VL06O) dùng mã fixture (có thật trong Material) ──
const whId = (await restWrite('Warehouse', 'POST', null, {
  id: randomUUID(), code: WH_CODE, name: 'QA derived-lock', warehouse_type: 'CENTRAL', inventory_mode: 'QTY',
  is_active: true, updated_at: now(),
}))[0].id
const mkRaw = async (doNo, item, qty) => (await restWrite('erp_outbound_orders', 'POST', null, {
  id: randomUUID(), od_number: doNo, od_item: item, material_code: FIX.MAT_POOL, qty_base: qty,
  ship_to_code: 'QADRVSHIP', ship_to_name: 'QADRV NPP', source: 'EXCEL', sync_status: 'ACTIVE',
  last_synced_at: now(), updated_at: now(),
}))[0]
await mkRaw('QADRVDO1', '10', 100)
await mkRaw('QADRVDO2', '10', 40)
// 03/10 (rào `trg_khvc_one_export_day`, user chốt: MỘT DO chỉ ở MỘT ngày xuất): mỗi tình huống ngày khác nhau dùng DO RIÊNG —
// DO1/DO2 nằm trên xe 01 ngày mai từ mục 4 nên không tái dùng cho xe ngày hôm nay nữa
for (const d of ['QADRVDO3', 'QADRVDO4', 'QADRVDO5', 'QADRVDO6', 'QADRVDO7', 'QADRVDO8', 'QADRVDO9', 'QADRVDO10']) await mkRaw(d, '10', 40)

// ── 1. Thêm dòng Kế hoạch xuất → replan SINH CHUYẾN origin='SAP' + item đúng SL raw ──
// Ngày tương lai tính theo hôm nay (viết cứng thì tới ngày là phép kiểm đỏ oan — C227)
const FAR = n => new Date(Date.now() + (30 + n) * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
let r = await api('/external/khvc', 'POST', { group_code: GC('01'), do_no: 'QADRVDO1', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
let gdo1 = (await restAll('GroupDeliveryOrder', `select=id,origin,status,dvvt,delivery_date&group_code=eq.${GC('01')}`))[0]
let it1 = gdo1 ? (await restAll('OutboundItem', `select=id,cartons_ordered,cartons_scanned,od_refs&do_id=in.(${(await restAll('OutboundDelivery', `select=id&gdo_id=eq.${gdo1.id}`)).map(d => d.id).join(',')})`))[0] : null
check('thêm dòng KH xuất → tự sinh chuyến SAP + SL = raw', r.s === 201 && gdo1?.origin === 'SAP' && Number(it1?.cartons_ordered) === 100 && (it1?.od_refs?.length ?? 0) > 0,
  `${r.s} origin=${gdo1?.origin} ordered=${it1?.cartons_ordered} refs=${it1?.od_refs?.length}`)

// ── 2. Chuyến SAP: khóa sửa phần kế hoạch trên đơn (mỗi field 1 phát 422), field kho vẫn sửa được ──
{
  const base = { delivery_date: gdo1.delivery_date, dvvt: gdo1.dvvt ?? '', customer_name: 'QADRV NPP', delivery_code: 'QADRVDO1' }
  const tryPatch = (body) => api(`/wms/outbound/${gdo1.id}`, 'PUT', { ...base, ...body })
  const rDate = await tryPatch({ delivery_date: FAR(5) })
  const rAdd  = await tryPatch({ items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 5 }] })
  const rQty  = await tryPatch({ items: [{ db_id: it1.id, material_code: FIX.MAT_POOL, cartons_ordered: 999 }] })
  const rNpp  = await tryPatch({ customer_name: 'NPP KHÁC' })
  const rAttr = await tryPatch({ items: [{ db_id: it1.id, material_code: FIX.MAT_POOL, cartons_ordered: 100, batch_required: 'B123' }] })
  const itAfter = (await restAll('OutboundItem', `select=batch_required,cartons_ordered&id=eq.${it1.id}`))[0]
  check('chuyến SAP: 422 đổi ngày / thêm dòng tay / sửa SL / đổi NPP — Batch vẫn sửa được',
    rDate.s === 422 && rAdd.s === 422 && rQty.s === 422 && rNpp.s === 422 && rAttr.s === 200
    && itAfter?.batch_required === 'B123' && Number(itAfter?.cartons_ordered) === 100,
    `date=${rDate.s} add=${rAdd.s} qty=${rQty.s} npp=${rNpp.s} attr=${rAttr.s} batch=${itAfter?.batch_required}`)
  check('message 422 chỉ đường về tab nguồn', /Kế hoạch xuất|DO SAP/.test(rDate.j?.error?.message ?? ''), rDate.j?.error?.message?.slice(0, 80))

  // "Chuyển ngày" hàng loạt (PATCH /outbound/:id {delivery_date}) — lỗ sót user bắt được 02/08:
  // updateGDO khóa ngày mà PATCH thì không → chuyến SAP vẫn đổi ngày lệch khỏi Kế hoạch xuất
  const rPatchDate = await api(`/wms/outbound/${gdo1.id}`, 'PATCH', { delivery_date: FAR(7) })
  const gAfterPatch = (await restAll('GroupDeliveryOrder', `select=delivery_date&id=eq.${gdo1.id}`))[0]
  check('PATCH đổi ngày (Chuyển ngày hàng loạt) trên chuyến SAP → 422 + ngày không đổi',
    rPatchDate.s === 422 && rPatchDate.j?.error?.code === 'SAP_PLAN_LOCKED' && gAfterPatch?.delivery_date === gdo1.delivery_date,
    `${rPatchDate.s} ${rPatchDate.j?.error?.code} date=${gAfterPatch?.delivery_date}`)
}

// ── 3. Chuyến TẠO TAY (origin='MANUAL') vẫn sửa tự do như cũ ──
{
  r = await api('/wms/outbound', 'POST', { delivery_date: today, warehouse_id: whId, dvvt: '', customer_name: 'QADRV TAY', delivery_code: 'QADRVTAY1', items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 10 }] })
  const g = (await restAll('GroupDeliveryOrder', `select=id,origin,delivery_date&group_code=like.${WH_CODE}*&origin=eq.MANUAL`))[0]
  const r2 = g ? await api(`/wms/outbound/${g.id}`, 'PUT', { delivery_date: FAR(6), dvvt: '', customer_name: 'QADRV TAY SỬA', delivery_code: 'QADRVTAY1' }) : { s: 0 }
  const gAfter = g ? (await restAll('GroupDeliveryOrder', `select=delivery_date&id=eq.${g.id}`))[0] : null
  check('chuyến tay: origin=MANUAL + sửa ngày/NPP 200 như cũ', (r.s === 200 || r.s === 201) && g?.origin === 'MANUAL' && r2.s === 200 && gAfter?.delivery_date === FAR(6),
    `create=${r.s} origin=${g?.origin} edit=${r2.s} date=${gAfter?.delivery_date}`)
}

// ── 3b. CHẶN XUẤT SỚM (user chốt 02/08): đơn Ngày xuất TƯƠNG LAI → hôm nay không Bắt đầu /
// Xuất luôn / ghi nhận số lượng được (422 FUTURE_DATE); đổi ngày về hôm nay thì đi tiếp bình thường ──
{
  const tomorrow = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const g = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${WH_CODE}*&origin=eq.MANUAL`))[0]   // case 3 đã đưa về FAR(6) (tương lai)
  const rStart = await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: 'QADRV1234' })
  const rQx = await api(`/wms/outbound/${g.id}/quick-export`, 'POST', { license_plate: 'QADRV1234', qty_semantics: 'base' })
  // Chuyến TAY đổi ngày về hôm nay được → Bắt đầu phải qua
  const rDate = await api(`/wms/outbound/${g.id}`, 'PATCH', { delivery_date: today })
  const rStart2 = await api(`/wms/outbound/${g.id}/start`, 'POST', { license_plate: 'QADRV1234' })
  // Edge: chuyến ĐÃ bắt đầu mà bị đổi ngày lên tương lai → ghi nhận số lượng vẫn bị chặn
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g.id}`, { delivery_date: tomorrow, updated_at: now() })
  const doTay = (await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`))[0]
  const itTay = (await restAll('OutboundItem', `select=id&do_id=eq.${doTay.id}`))[0]
  const rMc = await api(`/wms/outbound/${g.id}/items/${itTay.id}/manual-complete`, 'POST', { cartons: 1, qty_semantics: 'base' })
  check('đơn ngày TƯƠNG LAI: 422 FUTURE_DATE cả Bắt đầu + Xuất luôn + Lưu thủ công; về hôm nay thì Bắt đầu 200',
    rStart.s === 422 && rStart.j?.error?.code === 'FUTURE_DATE'
    && rQx.s === 422 && rQx.j?.error?.code === 'FUTURE_DATE'
    && rDate.s === 200 && rStart2.s === 200
    && rMc.s === 422 && rMc.j?.error?.code === 'FUTURE_DATE',
    `start=${rStart.s}/${rStart.j?.error?.code} qx=${rQx.s} date=${rDate.s} start2=${rStart2.s} mc=${rMc.s}/${rMc.j?.error?.code}`)
}

// ── 4. Sửa dòng Kế hoạch xuất → chuyến PENDING tự cập nhật (Ngày xuất + thêm DO thứ 2 vào cùng xe) ──
{
  const line1 = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('01')}`))[0]
  const tomorrow = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  r = await api(`/external/khvc/${line1.id}`, 'PUT', { export_date: tomorrow })
  const r2 = await api('/external/khvc', 'POST', { group_code: GC('01'), do_no: 'QADRVDO2', npp: 'QADRV NPP', export_date: tomorrow, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  // Replan chuyến PENDING chưa gán = XÓA-TẠO-LẠI (đúng ngữ nghĩa re-upload) → id ĐỔI, phải fetch lại SAU add
  const g = (await restAll('GroupDeliveryOrder', `select=id,delivery_date,origin&group_code=eq.${GC('01')}`))[0]
  const dosOf = await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)
  const items = await restAll('OutboundItem', `select=cartons_ordered&do_id=in.(${dosOf.map(d => d.id).join(',')})`)
  const total = items.reduce((s, i) => s + Number(i.cartons_ordered), 0)
  check('sửa Ngày xuất dòng KH → chuyến nhận ngày mới; thêm DO 2 → chuyến gộp SL 100+40',
    r.s === 200 && g?.delivery_date === tomorrow && r2.s === 201 && total === 140,
    `edit=${r.s} date=${g?.delivery_date} add2=${r2.s} total=${total}`)
}

// ── 4b. CHỐT %DATE PHẢI SỐNG SÓT khi dữ liệu ngoài dội xuống (user hỏi 10/09; đo thật cùng ngày:
// thủ kho chốt ≥60 % rồi điều vận sửa MỘT ô trên Kế hoạch xuất ⇒ derive xóa+tạo lại dòng hàng ⇒
// chốt biến mất KHÔNG một lời báo, chuyến vào ca không sinh việc nào). Cùng lớp với shipto gán tay.
{
  const g0 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('01')}`))[0]
  const dos0 = await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g0.id}`)
  const its0 = await restAll('OutboundItem', `select=id&do_id=in.(${dos0.map(d => d.id).join(',')})`)
  const rSet = await api('/wms/outbound/items/date-rule', 'PATCH', { item_ids: its0.map(i => i.id), rule: { kind: 'FEFO' } })
  const line = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('01')}`))[0]
  const rEdit = await api(`/external/khvc/${line.id}`, 'PUT', { note: 'điều vận sửa ghi chú' })
  // Chuyến có thể đã bị xóa-tạo-lại → tra LẠI theo Số xe, không giữ id cũ
  const g1 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('01')}`))[0]
  const dos1 = await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g1.id}`)
  const its1 = await restAll('OutboundItem', `select=id,date_rule&do_id=in.(${dos1.map(d => d.id).join(',')})`)
  const kept = its1.filter(i => i.date_rule?.kind === 'FEFO').length
  check('chốt %Date SỐNG SÓT qua lần sửa Kế hoạch xuất (derive xóa-tạo-lại dòng hàng)',
    rSet.s === 200 && rEdit.s === 200 && its1.length > 0 && kept === its1.length,
    `set=${rSet.s} edit=${rEdit.s} giữ=${kept}/${its1.length}`)
}

// ── 5. DO chưa có trong VL06O → KHÔNG chặn nữa (user chốt 03/08: điều vận nạp kế hoạch TRƯỚC khi
// có VL06O). Dòng vẫn nhận, chuyến sinh ra ở dạng CHỜ dữ liệu — chi tiết ở gói 13.
r = await api('/external/khvc', 'POST', { group_code: GC('02'), do_no: 'QADRVDO_MISSING', npp: 'X', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
check('thêm dòng KH với DO chưa có raw → NHẬN (chuyến sẽ chờ dữ liệu)', r.s === 201, `${r.s} ${r.j?.error?.message ?? ''}`)

// ── 6. Chuyến ĐANG XUẤT: sửa KH không tự đụng chuyến — sinh reconcile_task ──
{
  const g = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('01')}`))[0]
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g.id}`, { status: 'IN_PROGRESS', started_at: now(), license_plate: 'QADRV9999', updated_at: now() })
  const line2 = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('01')}&do_no=eq.QADRVDO2`))[0]
  r = await api(`/external/khvc/${line2.id}`, 'PUT', { note: 'đổi khi đang xuất' })
  const tasks = await restAll('reconcile_tasks', `select=id,change_type,status&group_code=eq.${GC('01')}&change_type=eq.KHVC_CHANGED`)
  const gAfter = (await restAll('GroupDeliveryOrder', `select=status&id=eq.${g.id}`))[0]
  check('chuyến ĐANG XUẤT: replan bỏ qua + tạo task KHVC_CHANGED, chuyến không bị đụng',
    r.s === 200 && tasks.length >= 1 && gAfter?.status === 'IN_PROGRESS',
    `edit=${r.s} tasks=${tasks.length} status=${gAfter?.status}`)
}

// ── 7. Xuất thiếu trên chuyến SAP: message Hoàn thành chỉ đường về DO SAP ──
{
  const g = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('01')}`))[0]
  r = await api(`/wms/outbound/${g.id}`, 'PATCH', { status: 'COMPLETED' })
  check('hoàn thành thiếu trên chuyến SAP → 400 chỉ đường "DO SAP" (không bảo sửa đơn)',
    r.s === 400 && /DO SAP/.test(r.j?.error?.message ?? '') && !/Sửa số lượng đơn xuống/.test(r.j?.error?.message ?? ''),
    `${r.s} ${r.j?.error?.message?.slice(0, 90)}`)
}

// ── 8. Xóa dòng của chuyến ĐÃ QUÉT bị chặn; xóa hết dòng chuyến PENDING chưa quét → chuyến tự xóa ──
{
  // 8a — chuyến GC01 đang IN_PROGRESS + có scanned (giả lập scanned trên item)
  const g1 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('01')}`))[0]
  const dosOf = await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g1.id}`)
  const it = (await restAll('OutboundItem', `select=id&do_id=in.(${dosOf.map(d => d.id).join(',')})`))[0]
  await restWrite('OutboundItem', 'PATCH', `id=eq.${it.id}`, { cartons_scanned: 5, updated_at: now() })
  const line1 = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('01')}&do_no=eq.QADRVDO1`))[0]
  const rDel = await api(`/external/khvc/${line1.id}`, 'DELETE')
  // 8b — chuyến PENDING sạch: tạo group mới rồi xóa dòng duy nhất → chuyến biến mất
  await api('/external/khvc', 'POST', { group_code: GC('03'), do_no: 'QADRVDO3', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  const g3 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('03')}`))[0]
  const line3 = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('03')}`))[0]
  const rDel3 = await api(`/external/khvc/${line3.id}`, 'DELETE')
  const g3After = await restAll('GroupDeliveryOrder', `select=id,plan_dropped&group_code=eq.${GC('03')}`)
  // user chốt 03/08: xóa hết dòng kế hoạch KHÔNG xóa chuyến nữa — chuyến NGỪNG HOẠT ĐỘNG để còn tra lịch sử
  check('xóa dòng chuyến ĐÃ QUÉT → 409; xóa hết dòng chuyến PENDING sạch → chuyến NGỪNG HOẠT ĐỘNG (không xóa)',
    rDel.s === 409 && !!g3 && rDel3.s === 200 && g3After.length === 1 && g3After[0]?.plan_dropped === true,
    `delScanned=${rDel.s} g3=${!!g3} del3=${rDel3.s} left=${g3After.length} dropped=${g3After[0]?.plan_dropped}`)
}

// ── 8b. ĐỔI NGÀY = thuộc tính CẤP XE: sửa 1 dòng → đồng bộ mọi dòng của xe + chuyến nhận ngày mới ──
// (1 xe vật lý chạy 1 ngày; không đồng bộ thì xe mang 2 ngày, ngày chuyến phụ thuộc dòng đứng đầu)
// Dùng xe PENDING SẠCH riêng — GC01 đã bị case 6 đưa vào ĐANG XUẤT (replan không đụng là ĐÚNG luật).
{
  const dayAfter = new Date(Date.now() + 2 * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  await api('/external/khvc', 'POST', { group_code: GC('06'), do_no: 'QADRVDO4', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  await api('/external/khvc', 'POST', { group_code: GC('06'), do_no: 'QADRVDO5', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  const lines = await restAll('khvc_lines', `select=id,do_no&group_code=eq.${GC('06')}&sync_status=neq.OBSOLETE&order=do_no`)
  const r = await api(`/external/khvc/${lines[0].id}`, 'PUT', { export_date: dayAfter })
  const after = await restAll('khvc_lines', `select=export_date&group_code=eq.${GC('06')}&sync_status=neq.OBSOLETE`)
  const g = (await restAll('GroupDeliveryOrder', `select=delivery_date&group_code=eq.${GC('06')}`))[0]
  check('đổi Ngày xuất 1 dòng → MỌI dòng của xe đồng bộ + chuyến nhận ngày mới',
    r.s === 200 && lines.length >= 2 && after.every(l => l.export_date === dayAfter) && g?.delivery_date === dayAfter,
    `edit=${r.s} lines=${lines.length} dates=${[...new Set(after.map(l => l.export_date))].join(',')} gdo=${g?.delivery_date}`)
}

// ── 9. Chuyến mà KH toàn OBSOLETE (kế hoạch đã bỏ) → PHẢI xóa được, không kẹt vĩnh viễn (fix 02/08) ──
{
  await api('/external/khvc', 'POST', { group_code: GC('04'), do_no: 'QADRVDO6', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  const g = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('04')}`))[0]
  await restWrite('khvc_lines', 'PATCH', `group_code=eq.${GC('04')}`, { sync_status: 'OBSOLETE', updated_at: now() })
  const rDel = await api(`/wms/outbound/${g.id}`, 'DELETE')
  check('KH toàn OBSOLETE → chuyến xóa được 200 (không kẹt)', rDel.s === 200, `${rDel.s}`)
  await restWrite('khvc_lines', 'DELETE', `group_code=eq.${GC('04')}`)
}

// ── 10. SCOPE KHO cho CRUD Kế hoạch xuất (fix 02/08 — lỗ cũ, nặng lên khi CRUD sinh chuyến) ──
{
  const PWD = 'Qa' + randomUUID().slice(0, 10) + '!'
  const jobId = randomUUID(), empId = randomUUID()
  const whOther = (await restWrite('Warehouse', 'POST', null, {
    id: randomUUID(), code: 'QADRV2', name: 'QA drv kho khác', warehouse_type: 'CENTRAL', inventory_mode: 'QTY', is_active: true, updated_at: now(),
  }))[0].id
  await restWrite('JobTitle', 'POST', null, { id: jobId, name: 'QADRV Điều vận', module_permissions: { external_khvc: ['view', 'create', 'edit', 'delete'] }, updated_at: now() })
  await restWrite('Employee', 'POST', null, {
    id: empId, employee_code: 'QADRVU1', name: 'QADRV user', email: 'qadrvu1@qa.local',
    password: bcrypt.hashSync(PWD, 10), job_title_id: jobId, is_active: true,
    warehouse_scope: 'ASSIGNED', warehouse_id: whOther, created_at: now(), updated_at: now(),
  })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: empId, warehouse_id: whOther })
  // login vai giới hạn (scope = QADRV2, KHÔNG có QADRV1)
  const BASE2 = BASE
  const lr = await fetch(`${BASE2}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'qadrvu1@qa.local', password: PWD }) })
  const tok = (await lr.json().catch(() => null))?.data?.token
  const rOut = await fetch(`${BASE2}/api/external/khvc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ group_code: GC('05'), do_no: 'QADRVDO2', npp: 'X', export_date: today }),
  })
  check('vai scope kho KHÁC tạo dòng KH kho QADRV1 → 403', !!tok && rOut.status === 403, `tok=${!!tok} s=${rOut.status}`)
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${empId}`)
  await restWrite('Employee', 'DELETE', `id=eq.${empId}`)
  await restWrite('JobTitle', 'DELETE', `id=eq.${jobId}`)
  await restWrite('Warehouse', 'DELETE', `code=eq.QADRV2`)
}

// ── 11. ĐỔI NGÀY HÀNG LOẠT theo Số xe (user chốt 02/08) — xe PENDING đổi CẢ XE + chuyến theo;
// xe có chuyến ĐANG XUẤT bị chặn per-xe; sửa lẻ dòng của xe đang xuất cũng 422 ──
{
  const day3 = new Date(Date.now() + 3 * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const linesBusy = await restAll('khvc_lines', `select=id&group_code=eq.${GC('01')}&sync_status=neq.OBSOLETE`)   // GC01 đang IN_PROGRESS (case 6)
  const linesFree = await restAll('khvc_lines', `select=id&group_code=eq.${GC('06')}&sync_status=neq.OBSOLETE`)   // GC06 PENDING sạch (case 8b)
  const r = await api('/external/khvc/bulk-date', 'POST', { ids: [linesBusy[0].id, linesFree[0].id], export_date: day3 })
  const freeAfter = await restAll('khvc_lines', `select=export_date&group_code=eq.${GC('06')}&sync_status=neq.OBSOLETE`)
  const busyAfter = await restAll('khvc_lines', `select=export_date&group_code=eq.${GC('01')}&sync_status=neq.OBSOLETE`)
  const gFree = (await restAll('GroupDeliveryOrder', `select=delivery_date&group_code=eq.${GC('06')}`))[0]
  const d = r.j?.data ?? {}
  check('bulk-date: xe PENDING đổi CẢ XE + chuyến nhận ngày mới; xe ĐANG XUẤT bị chặn per-xe (dòng không đổi)',
    r.s === 200 && d.updated_groups === 1 && (d.blocked ?? []).some(b => b.group_code === GC('01'))
    && freeAfter.length >= 2 && freeAfter.every(l => l.export_date === day3)
    && busyAfter.every(l => l.export_date !== day3) && gFree?.delivery_date === day3,
    `s=${r.s} upd=${d.updated_groups} blocked=${(d.blocked ?? []).map(b => b.group_code).join(',')} free=${[...new Set(freeAfter.map(l => l.export_date))]} gdo=${gFree?.delivery_date}`)
  const r2 = await api(`/external/khvc/${linesBusy[0].id}`, 'PUT', { export_date: day3 })
  check('sửa lẻ Ngày xuất dòng của xe ĐANG XUẤT → 422 GDO_STATUS_LOCKED',
    r2.s === 422 && r2.j?.error?.code === 'GDO_STATUS_LOCKED', `${r2.s} ${r2.j?.error?.code}`)
}

// ── 12. Vá từ probe 02/08 (4 lỗ đã bịt — case khoá không cho tái sinh) ──
{
  const tomorrow = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  // 12a — chuyến ĐÃ BẮT ĐẦU không được dời ngày sang TƯƠNG LAI (nếu được → kẹt: tồn đã trừ, mọi
  // đường ghi 422, không đường nào hoàn lại)
  const c = await api('/wms/outbound', 'POST', { delivery_date: today, warehouse_id: whId, dvvt: '', customer_name: 'QADRV KET', delivery_code: 'QADRVKET1', items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 2 }] })
  const gk = c.j?.data
  const rStart = await api(`/wms/outbound/${gk.id}/start`, 'POST', { license_plate: 'QADRV2222' })
  const rPush = await api(`/wms/outbound/${gk.id}`, 'PATCH', { delivery_date: tomorrow })
  const gAfter = (await restAll('GroupDeliveryOrder', `select=delivery_date&id=eq.${gk.id}`))[0]
  check('chuyến ĐÃ BẮT ĐẦU: chặn dời ngày sang tương lai (chống ngõ cụt không hoàn được tồn)',
    rStart.s === 200 && rPush.s === 422 && rPush.j?.error?.code === 'FUTURE_DATE' && gAfter?.delivery_date === today,
    `start=${rStart.s} push=${rPush.s}/${rPush.j?.error?.code} date=${gAfter?.delivery_date}`)

  // 12b — dữ liệu CŨ đã lỡ ở trạng thái đó vẫn phải SỬA GIẢM/hoàn được (luật là "không xuất sớm",
  // không phải "không sửa sai") → ép ngày tương lai thẳng DB rồi hoàn số về 0
  const itK = (await restAll('OutboundItem', `select=id&do_id=eq.${(await restAll('OutboundDelivery', `select=id&gdo_id=eq.${gk.id}`))[0].id}`))[0]
  await api(`/wms/outbound/${gk.id}/items/${itK.id}/manual-complete`, 'POST', { cartons: 2, qty_semantics: 'base' })
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gk.id}`, { delivery_date: tomorrow, updated_at: now() })
  const rUp = await api(`/wms/outbound/${gk.id}/items/${itK.id}/manual-complete`, 'POST', { cartons: 2, qty_semantics: 'base' })   // giữ nguyên số = không tăng → cho
  const rMore = await api(`/wms/outbound/${gk.id}/items/${itK.id}/manual-complete`, 'POST', { cartons: 2 + 1, qty_semantics: 'base' })
  const rZero = await api(`/wms/outbound/${gk.id}/items/${itK.id}/manual-complete`, 'POST', { cartons: 0, qty_semantics: 'base' })
  const itAfter = (await restAll('OutboundItem', `select=cartons_scanned&id=eq.${itK.id}`))[0]
  check('ngày tương lai: GHI THÊM bị chặn nhưng GIẢM/hoàn về 0 luôn được (không kẹt tồn)',
    rMore.s === 422 && rMore.j?.error?.code === 'FUTURE_DATE' && rZero.s === 200 && Number(itAfter?.cartons_scanned) === 0,
    `same=${rUp.s} more=${rMore.s}/${rMore.j?.error?.code} zero=${rZero.s} scanned=${itAfter?.cartons_scanned}`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gk.id}`, { delivery_date: today, updated_at: now() })

  // 12c — XÁC NHẬN nhặt lẻ = trừ tồn thật ⇒ phải chặn khi ngày tương lai (soạn/giữ hàng thì vẫn cho).
  // Nhặt lẻ cần TỒN trong kho test → dựng pool riêng (kho QADRV1 mới tạo nên rỗng), xóa ở cleanup.
  await restWrite('InventoryEntry', 'POST', null, {
    id: randomUUID(), material_id: FIX.MAT_POOL_ID, pallet_code: FIX.MAT_POOL,
    warehouse_id: whId, location_id: null, cartons_imported: 50, cartons_remaining: 50, cartons_reserved: 0,
    status: 'IN_STOCK', stack_layer: 1, import_date: today, created_at: now(), updated_at: now(),
  })
  await restWrite('OutboundItem', 'PATCH', `id=eq.${itK.id}`, { loose_picking: 2, updated_at: now() })
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gk.id}`, { delivery_date: tomorrow, updated_at: now() })
  const rLoose = await api(`/wms/outbound/${gk.id}/items/${itK.id}/manual-loose`, 'POST', { cartons: 1, qty_semantics: 'base' })
  const rConfirm = await api(`/wms/outbound/${gk.id}/items/${itK.id}/confirm-loose`, 'POST', {})
  check('nhặt lẻ ngày tương lai: SOẠN được nhưng XÁC NHẬN (trừ tồn) bị chặn',
    rLoose.s === 200 && rConfirm.s === 422 && rConfirm.j?.error?.code === 'FUTURE_DATE',
    `loose=${rLoose.s} confirm=${rConfirm.s}/${rConfirm.j?.error?.code}`)
  // 12d — (user chốt 22/12) soạn chỉ GIỮ HÀNG; "Check nhặt lẻ" (trừ tồn) chỉ khi chuyến đã Bắt đầu
  {
    const [g0] = await restAll('GroupDeliveryOrder', `select=started_at&id=eq.${gk.id}`)
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gk.id}`, { delivery_date: today, started_at: null, updated_at: now() })
    const pool = async () => (await restAll('InventoryEntry', `select=cartons_remaining,cartons_reserved&warehouse_id=eq.${whId}&pallet_code=eq.${FIX.MAT_POOL}`))[0]
    const p0 = await pool()
    const rNs = await api(`/wms/outbound/${gk.id}/items/${itK.id}/confirm-loose`, 'POST', {})
    const p1 = await pool()
    check('nhặt lẻ khi chuyến CHƯA Bắt đầu: hàng được giữ, xác nhận trừ tồn ⇒ 409 TRIP_NOT_STARTED, tồn y nguyên (cũ: trừ tồn)',
      rNs.s === 409 && rNs.j?.error?.code === 'TRIP_NOT_STARTED' && Number(p1.cartons_remaining) === Number(p0.cartons_remaining) && Number(p1.cartons_remaining) === 50,
      `http=${rNs.s}/${rNs.j?.error?.code} tồn ${p0?.cartons_remaining}→${p1?.cartons_remaining} giữ=${p1?.cartons_reserved}`)
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gk.id}`, { started_at: g0.started_at, updated_at: now() })
  }
  await api(`/wms/outbound/${gk.id}/items/${itK.id}/manual-loose`, 'POST', { cartons: 0, qty_semantics: 'base' })
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gk.id}`, { delivery_date: today, updated_at: now() })
}

// ── 13. 1 XE = 1 NGÀY: thêm DO / chuyển DO sang xe khác đều phải theo ngày của xe đích ──
// Số xe 77 / 78 (không phải 07 / 08): chuyến tạo tay ở mục 12 được app tự đánh số cùng mẫu <kho>_X_<ngày>_NN ⇒ lấy đúng số 07 và đã
// Bắt đầu, nên xe 07 của mục này rơi vào chuyến "đang xuất" và bị chốt SAP-10 chặn chuyển DO (đỏ oan từ 14/12).
{
  const tomorrow = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  await api('/external/khvc', 'POST', { group_code: GC('77'), do_no: 'QADRVDO7', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  const rAdd = await api('/external/khvc', 'POST', { group_code: GC('77'), do_no: 'QADRVDO8', npp: 'QADRV NPP', export_date: tomorrow, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  const lines7 = await restAll('khvc_lines', `select=export_date&group_code=eq.${GC('77')}&sync_status=neq.OBSOLETE`)
  const dates7 = [...new Set(lines7.map(l => l.export_date))]
  check('thêm DO ngày KHÁC vào xe đã có → ép về ngày của xe (1 xe 1 ngày)',
    rAdd.s === 201 && dates7.length === 1 && dates7[0] === today,
    `add=${rAdd.s} dates=${dates7.join('|')} forced=${rAdd.j?.data?.date_forced_to ?? '-'}`)

  // chuyển 1 dòng của xe 07 sang xe 08 (xe 08 mang ngày khác) → dòng phải theo ngày xe 08
  // (DO của xe 08 phải là DO ĐÃ SEED trong raw — DO lạ bị chặn 400 "chưa có trong VL06O")
  const rMk8 = await api('/external/khvc', 'POST', { group_code: GC('78'), do_no: 'QADRVDO1', npp: 'QADRV NPP', export_date: tomorrow, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
  if (rMk8.s !== 201) console.log(`     (fixture xe 08: ${rMk8.s} ${rMk8.j?.error?.message ?? ''})`)
  const mv = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('77')}&do_no=eq.QADRVDO8`))[0]
  const rMove = await api(`/external/khvc/${mv.id}`, 'PUT', { group_code: GC('78') })
  const lines8 = await restAll('khvc_lines', `select=export_date&group_code=eq.${GC('78')}&sync_status=neq.OBSOLETE`)
  const dates8 = [...new Set(lines8.map(l => l.export_date))]
  check('chuyển DO sang xe khác → dòng nhận ngày của xe ĐÍCH',
    rMove.s === 200 && dates8.length === 1 && dates8[0] === tomorrow,
    `move=${rMove.s} dates=${dates8.join('|')}`)
}

// ── 14. ĐUA 2 lượt đổi ngày cùng xe → KHÔNG để lại DO mồ côi (chuyến bị xóa-tạo-lại) ──
{
  const d1 = new Date(Date.now() + 4 * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const d2 = new Date(Date.now() + 5 * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const l7 = (await restAll('khvc_lines', `select=id&group_code=eq.${GC('77')}&sync_status=neq.OBSOLETE`))[0]
  await Promise.all([
    api('/external/khvc/bulk-date', 'POST', { ids: [l7.id], export_date: d1 }),
    api('/external/khvc/bulk-date', 'POST', { ids: [l7.id], export_date: d2 }),
  ])
  const gs = await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${GC('77')}`)
  const allDos = await restAll('OutboundDelivery', 'select=id,gdo_id&delivery_code=eq.QADRVDO7')
  const aliveIds = new Set(gs.map(g => g.id))
  const orphan = allDos.filter(d => !aliveIds.has(d.gdo_id))
  check('đua 2 lượt đổi ngày cùng xe → 1 chuyến, 0 DO mồ côi',
    gs.length === 1 && orphan.length === 0, `chuyến=${gs.length} mồ côi=${orphan.length}`)
}

// ── 10. Cột/bộ lọc "Trong DO SAP" KHÔNG được dính cap-1000 (bug thật user báo 03/08) ─────────
// 1 DO có NHIỀU dòng VL06O (mỗi mã hàng 1 dòng) nên 1 trang 200 DO đã cho >1.000 DÒNG. Query trần
// bị PostgREST cắt âm thầm ở 1000 ⇒ DO rơi vào phần bị cắt hiện SAI thành "DO chưa có", điều vận
// tưởng thiếu dữ liệu SAP và đi up lại vô ích. Dựng đúng ngưỡng: 210 DO × 5 dòng = 1.050 dòng.
{
  const N_DO = 210, N_LINE = 5
  const TAGD = 'QACAP1000'
  const gcCap = `${WH_CODE}_X_${qd}${qm}${qy.slice(2)}_CAP`
  const cleanCap = async () => {
    await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.${TAGD}*`).catch(() => {})
    await restWrite('khvc_lines', 'DELETE', `group_code=eq.${gcCap}`).catch(() => {})
  }
  try {
    await cleanCap()
    const doNos = Array.from({ length: N_DO }, (_, i) => `${TAGD}${String(i).padStart(4, '0')}`)
    // VL06O: mỗi DO N_LINE dòng (mỗi dòng 1 od_item) → tổng vượt trần 1000
    const rows = doNos.flatMap(dn => Array.from({ length: N_LINE }, (_, k) => ({
      id: randomUUID(), od_number: dn, od_item: String((k + 1) * 10), material_code: FIX.MAT_POOL,
      qty_base: 1, ship_to_code: 'QACAP', ship_to_name: 'QA CAP NPP', source: 'EXCEL',
      sync_status: 'ACTIVE', last_synced_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })))
    for (let i = 0; i < rows.length; i += 350) await restWrite('erp_outbound_orders', 'POST', '', rows.slice(i, i + 350))
    // KH xuất: 1 Số xe mang đủ N_DO dòng (ghi thẳng raw — nhanh, không cần replan)
    const kh = doNos.map(dn => ({
      id: randomUUID(), group_code: gcCap, do_no: dn, warehouse_code: WH_CODE,
      npp: 'QA CAP NPP', export_date: today, booking_category: BK_CAT,
      source: 'EXCEL', sync_status: 'ACTIVE', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }))
    for (let i = 0; i < kh.length; i += 350) await restWrite('khvc_lines', 'POST', '', kh.slice(i, i + 350))

    const r10 = await api(`/external/khvc?group_code_eq=${gcCap}&page=1&page_size=200`)
    const items = r10.j?.data?.items ?? []
    const chuaCo = items.filter(x => x.do_ready === false)
    check(`10. ${N_DO} DO × ${N_LINE} dòng VL06O (${N_DO * N_LINE} > cap 1000): KHÔNG DO nào bị báo sai "chưa có"`,
      r10.s === 200 && items.length === 200 && chuaCo.length === 0,
      `http=${r10.s} soi ${items.length} dòng · báo sai ${chuaCo.length}: ${JSON.stringify(chuaCo.slice(0, 3).map(x => x.do_no))}`)
    // Bộ lọc "Trong DO SAP" phải nói CÙNG một sự thật với cột
    const rY = await api(`/external/khvc?group_code_eq=${gcCap}&in_do_sap=1&page=1&page_size=200&export_from=${today}&export_to=${today}`)
    const rN = await api(`/external/khvc?group_code_eq=${gcCap}&in_do_sap=0&page=1&page_size=200&export_from=${today}&export_to=${today}`)
    check('10b. Bộ lọc "Trong DO SAP" khớp cột: có=đủ, không=rỗng',
      rY.j?.data?.total === N_DO && (rN.j?.data?.total ?? 0) === 0,
      `có=${rY.j?.data?.total} không=${rN.j?.data?.total}`)
  } catch (e) {
    check('10. mục cap-1000 chạy lỗi', false, String(e).slice(0, 160))
  } finally {
    await cleanCap()
  }
}

// ── 11. RỚT ĐƠN KHÔNG BỐC: chuyến ĐÃ BẮT ĐẦU không được dời ngày sang TƯƠNG LAI ─────────────
// Tình huống user 03/08: "đã có nhặt lẻ xong nhưng rớt đơn ko bốc — cần chuyển kế hoạch qua ngày
// hôm sau để theo dõi, booking tiếp". Đo được 03/08: cửa "sửa trên đơn" chặn 422 FUTURE_DATE còn
// cửa "Kế hoạch xuất" CHO QUA ⇒ đường lách, tạo NGÕ CỤT (tồn đã trừ mà chuyến ở ngày tương lai).
// Lỗ ẩn sau nút "Tạm dừng" (PAUSED không nằm trong danh sách chặn cũ). Đường ĐÚNG: Bỏ bắt đầu
// (hoàn số + trả tồn) rồi mới dời ngày.
{
  const gc11 = GC('11')
  const DO11 = 'QADRVDO10'
  const tmr = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  try {
    await api('/external/khvc', 'POST', { group_code: gc11, do_no: DO11, npp: 'QADRV NPP',
      export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
    const g11 = (await restAll('GroupDeliveryOrder', `select=id,status&group_code=eq.${gc11}`))[0]
    const l11 = (await restAll('khvc_lines', `select=id&group_code=eq.${gc11}`))[0]
    const st = g11 ? await api(`/wms/outbound/${g11.id}/start`, 'POST', { license_plate: 'QADRV11' }) : { s: 0 }
    check('11a. Bắt đầu chuyến để dựng tình huống', st.s === 200, `http=${st.s} ${st.j?.error?.message ?? ''}`)
    // ĐANG XUẤT → chặn (luật cũ, vẫn phải đúng)
    const m1 = await api(`/external/khvc/${l11.id}`, 'PUT', { export_date: tmr })
    check('11b. [ĐANG XUẤT] dời ngày ở Kế hoạch xuất → 422', m1.s === 422, `http=${m1.s}`)
    // TẠM DỪNG rồi dời → PHẢI VẪN CHẶN (đây là đường lách đã vá)
    await api(`/wms/outbound/${g11.id}`, 'PATCH', { status: 'PAUSED' })
    const m2 = await api(`/external/khvc/${l11.id}`, 'PUT', { export_date: tmr })
    const kept = (await restAll('GroupDeliveryOrder', `select=delivery_date&group_code=eq.${gc11}`))[0]
    check('11c. [TẠM DỪNG mà ĐÃ BẮT ĐẦU] dời ngày sang TƯƠNG LAI vẫn bị CHẶN + ngày KHÔNG đổi',
      m2.s === 422 && String(kept?.delivery_date ?? '').slice(0, 10) === today,
      `http=${m2.s} ngày=${kept?.delivery_date} · ${String(m2.j?.error?.message ?? '').slice(0, 90)}`)
    check('11d. Thông báo chỉ ĐÚNG đường đi (Bỏ bắt đầu / Hoàn thành theo số thực xuất)',
      /Bỏ bắt đầu/i.test(String(m2.j?.error?.message ?? '')) && /thực xuất/i.test(String(m2.j?.error?.message ?? '')),
      String(m2.j?.error?.message ?? '').slice(0, 120))
    // Đường ĐÚNG: Bỏ bắt đầu → dời ngày được
    const un = await api(`/wms/outbound/${g11.id}/unstart`, 'POST', {})
    const m3 = await api(`/external/khvc/${l11.id}`, 'PUT', { export_date: tmr })
    const after = (await restAll('GroupDeliveryOrder', `select=delivery_date,status,started_at&group_code=eq.${gc11}`))[0]
    check('11e. Bỏ bắt đầu → dời ngày sang mai ĐƯỢC (đường đi đúng cho đơn rớt không bốc)',
      un.s === 200 && m3.s === 200 && String(after?.delivery_date ?? '').slice(0, 10) === tmr && !after?.started_at,
      `unstart=${un.s} move=${m3.s} ngày=${after?.delivery_date} đã_bắt_đầu=${after?.started_at ? 'CÒN' : 'đã gỡ'}`)
  } catch (e) {
    check('11. mục rớt-đơn-dời-ngày chạy lỗi', false, String(e).slice(0, 160))
  }
}

// ── 15. CHUYẾN ĐANG GIỮ HÀNG NHẶT LẺ (đã soạn — hàng VẬT LÝ đã rời pallet xuống vị trí chờ):
// kế hoạch xuất KHÔNG được tự xóa/ghi đè/ngừng chuyến này — user phải GỠ TRẢ nhặt lẻ trước
// (user chốt 05/08: "nếu động tới chuyến xe có nhặt lẻ thì đơn phải được user gỡ trả thì mới được phép")
{
  const gc15 = GC('15')
  const tmr15 = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  try {
    await api('/external/khvc', 'POST', { group_code: gc15, do_no: 'QADRVDO9', npp: 'QADRV NPP',
      export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
    const g15 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc15}`))[0]
    const do15 = (await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g15.id}`))[0]
    const it15 = (await restAll('OutboundItem', `select=id&do_id=eq.${do15.id}`))[0]
    await restWrite('OutboundItem', 'PATCH', `id=eq.${it15.id}`, { loose_picking: 2, updated_at: now() })
    // SOẠN nhặt lẻ (giữ chỗ, CHƯA xác nhận — cartons_scanned của item chưa tăng, lớp lọt lưới cũ).
    // Pool tồn dựng ở 12c vẫn còn (cleanup cuối mới xóa).
    const rl = await api(`/wms/outbound/${g15.id}/items/${it15.id}/manual-loose`, 'POST', { cartons: 1, qty_semantics: 'base' })
    const l15 = (await restAll('khvc_lines', `select=id&group_code=eq.${gc15}&sync_status=neq.OBSOLETE`))[0]

    // (a) XÓA dòng kế hoạch → 409 nêu rõ nhặt lẻ + chỉ đường gỡ trả
    const rDel = await api(`/external/khvc/${l15.id}`, 'DELETE')
    check('15a. Đang giữ nhặt lẻ: xóa dòng Kế hoạch xuất → 409 chỉ đường gỡ trả',
      rl.s === 200 && rDel.s === 409 && /nhặt lẻ/i.test(String(rDel.j?.error?.message ?? '')),
      `loose=${rl.s} del=${rDel.s} msg="${String(rDel.j?.error?.message ?? '').slice(0, 80)}"`)

    // (b) SỬA dòng (đổi ngày) → replan KHÔNG ghi đè chuyến (ghi đè = xóa-tạo-lại item, tự nhả
    // phần giữ): ngày chuyến giữ nguyên + vết soạn + reserve còn nguyên + có task báo xử tay
    const rPut = await api(`/external/khvc/${l15.id}`, 'PUT', { export_date: tmr15 })
    const g15b = (await restAll('GroupDeliveryOrder', `select=delivery_date,status&id=eq.${g15.id}`))[0]
    const scans15 = await restAll('OutboundScanEntry', `select=id&item_id=eq.${it15.id}&is_loose_picking=is.true&cartons_scanned=gt.0`)
    const tasks15 = await restAll('reconcile_tasks', `select=id&group_code=eq.${gc15}`)
    check('15b. Sửa kế hoạch của chuyến đang giữ nhặt lẻ → chuyến KHÔNG bị ghi đè (vết soạn còn) + task xử tay',
      String(g15b?.delivery_date ?? '').slice(0, 10) === today && g15b?.status === 'PENDING'
        && scans15.length === 1 && tasks15.length >= 1,
      `put=${rPut.s} ngày=${g15b?.delivery_date} vết=${scans15.length} task=${tasks15.length}`)

    // (b2) VL06O/DO SAP đổi SỐ khi đang soạn nhặt lẻ → engine đối chiếu KHÔNG "tự áp, an toàn"
    // (soạn không tăng cartons_scanned nên lưới Z1/Z2 cũ coi là chưa quét): số giữ nguyên + task OPEN
    const raw15 = (await restAll('erp_outbound_orders', 'select=id,qty_base&od_number=eq.QADRVDO9'))[0]
    const rSap = await api(`/external/do-sap/${raw15.id}`, 'PUT', { qty_base: 35 })
    const it15b = (await restAll('OutboundItem', `select=cartons_ordered&id=eq.${it15.id}`))[0]
    const task15b = await restAll('reconcile_tasks',
      `select=id,action,detail&group_code=eq.${gc15}&status=eq.OPEN&action=in.(NEEDS_REVIEW,BLOCKED)`)
    check('15b2. SAP đổi số khi đang SOẠN NHẶT LẺ → KHÔNG tự áp (số giữ nguyên) + task nêu rõ nhặt lẻ',
      rSap.s === 200 && Number(it15b?.cartons_ordered) === 40
        && task15b.some(x => /SOẠN NHẶT LẺ/i.test(x.detail ?? '')),
      `sap=${rSap.s} ordered=${it15b?.cartons_ordered} task=${task15b.length}`)
    await api(`/external/do-sap/${raw15.id}`, 'PUT', { qty_base: 40 })   // trả raw về như cũ

    // (c) GỠ TRẢ (manual-loose 0) → xóa kế hoạch ĐƯỢC + chuyến ngừng hoạt động (hết dòng)
    await api(`/wms/outbound/${g15.id}/items/${it15.id}/manual-loose`, 'POST', { cartons: 0, qty_semantics: 'base' })
    const rDel2 = await api(`/external/khvc/${l15.id}`, 'DELETE')
    const g15c = (await restAll('GroupDeliveryOrder', `select=plan_dropped&id=eq.${g15.id}`))[0]
    const resv15 = (await restAll('InventoryEntry', `select=cartons_reserved&pallet_code=eq.${FIX.MAT_POOL}&warehouse_id=eq.${whId}`))[0]
    check('15c. Gỡ trả xong → xóa được kế hoạch, chuyến ngừng hoạt động, reserve về 0 (không kẹt tồn)',
      rDel2.s === 200 && g15c?.plan_dropped === true && Number(resv15?.cartons_reserved ?? 0) === 0,
      `del=${rDel2.s} dropped=${g15c?.plan_dropped} reserve=${resv15?.cartons_reserved}`)
  } catch (e) {
    check('15. mục giữ-nhặt-lẻ-chặn-kế-hoạch chạy lỗi', false, String(e).slice(0, 160))
  }
}

// ── 16. XOÁ dòng DO SAP khi DO đang trên chuyến CHỜ (22/12): chuyến còn lại không có hàng ⇒ phải khoá (chờ SAP) hoặc báo chuyến rỗng, không bao giờ hoàn thành được
{
  const gc16 = GC('16')
  try {
    const raw16 = await mkRaw('QADRVDO16', '10', 40)
    await api('/external/khvc', 'POST', { group_code: gc16, do_no: 'QADRVDO16', npp: 'QADRV NPP', export_date: today, veh_type: vehTypeName, dvvt: dvvtName, booking_category: BK_CAT })
    const g0 = (await restAll('GroupDeliveryOrder', `select=id&group_code=eq.${gc16}`))[0]
    const rd = await api(`/external/do-sap/${raw16.id ?? raw16[0]?.id}`, 'DELETE')
    const g16 = (await restAll('GroupDeliveryOrder', `select=id,status,plan_dropped&group_code=eq.${gc16}`))[0]
    const dos16 = g16 ? await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g16.id}`) : []
    const it16 = dos16.length ? await restAll('OutboundItem', `select=cartons_ordered&do_id=in.(${dos16.map(d => d.id).join(',')})`) : []
    if (g16) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g16.id}`, { status: 'IN_PROGRESS', started_at: now() })
    const cp = g16 ? await api(`/wms/outbound/${g16.id}`, 'PATCH', { status: 'COMPLETED' }) : null
    check('16. Xoá dòng DO SAP của chuyến chờ ⇒ chuyến không còn hàng thì hoàn thành bị chặn 422 (chờ SAP / chuyến rỗng)',
      !!g0 && rd.s === 200 && it16.every(i => Number(i.cartons_ordered) === 0) && (!g16 || ['TRIP_EMPTY', 'TRIP_INERT'].includes(cp.j?.error?.code)), `xoá=${rd.s} dòng=${it16.length} hoàn thành=${cp?.s} ${cp?.j?.error?.code ?? ''}`)
  } catch (e) { check('16. xoá DO SAP trên chuyến chờ chạy lỗi', false, String(e).slice(0, 160)) }
}

// ── Dọn 0 sót ──
await cleanup()
{
  const [w, g, k, e, t] = await Promise.all([
    restAll('Warehouse', `select=id&code=eq.${WH_CODE}`),
    restAll('GroupDeliveryOrder', `select=id&group_code=like.${WH_CODE}*`),
    restAll('khvc_lines', `select=id&group_code=like.${WH_CODE}*`),
    restAll('erp_outbound_orders', `select=id&od_number=like.QADRVDO*`),
    restAll('reconcile_tasks', `select=id&group_code=like.${WH_CODE}*`),
  ])
  check('dọn sạch 0 sót', [w, g, k, e, t].every(x => x.length === 0), `wh=${w.length} gdo=${g.length} khvc=${k.length} erp=${e.length} task=${t.length}`)
}

finish('DERIVED-LOCK')
