// GÓI 78 — Xuất kho, phần còn lại của đợt rà Gemini 10/12 (15/12/2026).
// Mỗi phép kiểm khoá một lỗi đã sửa; ghi chú [mã] trỏ về sổ docs/plans/APP_REVIEW_2026-12-10.md.
//   [1] OUT-22  bảng Chuẩn bị hàng: tổng tồn của mã tính MỌI vị trí, không chỉ hai vị trí gợi ý
//   [2] OUT-21  ô Thiếu hàng: tồn trừ phần đang giữ nhặt lẻ; chuyến bị bỏ khỏi kế hoạch không còn là nhu cầu
//   [3] OUT-21  màn chốt %Date không liệt kê dòng của chuyến bị bỏ khỏi kế hoạch
//   [4] OUT-24  tham số trang hỏng (page=abc) không thành lỗi 500
//   [5] OUT-23  ô chọn lái xe nâng: người kho gốc khác nhưng được giao làm ở kho này vẫn hiện, người không được giao thì không
//   [6] OUT-20  chuyến đã hoàn thành: không đổi ngày, không giao đơn
//   [7] OUT-18  chuyến đã hoàn thành: không sửa thông tin xe
//   [8] OUT-09  bỏ hoàn thành bị chặn khi chuyến đã có phiếu nhập hàng trả về còn hiệu lực
//   [9] OUT-13  Lịch sử quét lọc đúng MỘT mã hàng (bản cũ luôn ra 0 dòng)
//  [10] OUT-14  ô tìm danh sách Xuất (mã hàng) và tra tem pallet tìm ra chuyến
//  [11] OUT-N3  xoá chuyến có hàng đã quét / đã soạn: trả tồn đúng một lần, gọi lại không trả lần hai
//  [12] OUT-21  màn Nhặt lẻ không giao việc cho chuyến bị bỏ khỏi kế hoạch (chưa soạn gì)
//  [13] OUT-21  ô "Không QR" của dải tổng danh sách Xuất tính cả hàng ở kho quản theo số lượng (như từng dòng)
//  [14] OUT-19  "Tạo & Xuất luôn" hai dòng cùng mã: so TỔNG với tồn (60 + 60 trên tồn 100 ⇒ chặn trước khi tạo chuyến)
// Dựng riêng: một mã hàng, ba pallet tồn ở ba vị trí của kho QR, ba chuyến, một chức danh lái xe nâng và hai nhân sự.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, api, restAll, restWrite, restRpc } from './lib.mjs'

const TAG = 'QA78X'
await login()
const now = () => new Date().toISOString()
const vnDay = (offset = 0) => new Date(Date.now() + 7 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10)
const today = vnDay(0), yesterday = vnDay(-1)

async function clean() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)) {
    await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => {})
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
      for (const it of await restAll('OutboundItem', `select=id&do_id=eq.${d.id}`))
        await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${it.id}`).catch(() => {})
      await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
    }
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
  }
  await restWrite('ProductionImport', 'DELETE', `import_code=like.${TAG}*`).catch(() => {})
  await restWrite('inbound_return', 'DELETE', `return_code=like.${TAG}*`).catch(() => {})
  await restWrite('InventoryEntry', 'DELETE', `pallet_code=like.${TAG}*`).catch(() => {})
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`).catch(() => {})
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`).catch(() => {})
  for (const w of await restAll('Warehouse', `select=id&code=like.${TAG}*`)) {
    await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`).catch(() => {})
  }
}
await clean()

const wh = FIX.WH_QR, whOther = FIX.WH_QTY
const gA = randomUUID(), gB = randomUUID(), gC = randomUUID(), gD = randomUUID()   // A: chờ xuất · B: bỏ khỏi kế hoạch · C: đã hoàn thành · D: kho QTY
const dA = randomUUID(), dB = randomUUID(), dC = randomUUID(), dD = randomUUID()
const iA = randomUUID(), iB = randomUUID(), iC = randomUUID(), iD = randomUUID()
const e1 = randomUUID(), e2 = randomUUID(), e3 = randomUUID()           // ba pallet ở ba vị trí
const sNorm = randomUUID(), sLoose = randomUUID()
const retId = randomUUID(), impId = randomUUID()
const jt = randomUUID(), empIn = randomUUID(), empOut = randomUUID()
const DEMAND_A = 900000, DEMAND_B = 5000                                 // nhu cầu rất lớn ⇒ mã luôn "thiếu", luôn có dòng ở ô Thiếu hàng
try {
  const mats = await restAll('Material', 'select=id,material_code,category,no_qr_tracking,is_non_stock&category=not.is.null&limit=300')
  const m = mats.find(x => !x.no_qr_tracking && !x.is_non_stock)
  const locs = (await restAll('Location', `select=id,location_code&warehouse_id=eq.${wh.id}&is_active=is.true&kind=eq.STORAGE&order=location_code&limit=3`)).slice(0, 3)
  check('Dựng: có mã hàng QR và ba vị trí ở kho QR', !!m && locs.length === 3, `${m?.material_code} · ${locs.length} vị trí`)

  // chèn hàng loạt qua PostgREST: mọi dòng phải cùng bộ khoá
  const gdo = (id, code, extra) => ({ id, group_code: `${TAG}-${code}`, warehouse_id: wh.id, planned_date: today, delivery_date: today,
    started_at: null, completed_at: null, license_plate: null, updated_at: now(), ...extra })
  await restWrite('GroupDeliveryOrder', 'POST', '', [
    gdo(gA, 'A', { status: 'PENDING' }),
    gdo(gB, 'B', { status: 'PENDING' }),
    gdo(gC, 'C', { status: 'COMPLETED', started_at: now(), completed_at: now(), license_plate: '29C78000' }),
  ])
  await restWrite('OutboundDelivery', 'POST', '', [
    { id: dA, gdo_id: gA, delivery_code: `${TAG}-DOA`, updated_at: now() },
    { id: dB, gdo_id: gB, delivery_code: `${TAG}-DOB`, updated_at: now() },
    { id: dC, gdo_id: gC, delivery_code: `${TAG}-DOC`, updated_at: now() },
  ])
  const item = (id, doId, qty, extra = {}) => ({ id, do_id: doId, material_id: m.id, material_code_raw: m.material_code, cartons_ordered: qty, cartons_scanned: 0, status: 'PENDING', updated_at: now(), ...extra })
  await restWrite('OutboundItem', 'POST', '', [item(iA, dA, DEMAND_A), item(iB, dB, DEMAND_B), item(iC, dC, 1, { cartons_scanned: 1, status: 'COMPLETED' })])
  const pal = (id, n, loc) => ({ id, pallet_code: `${TAG}-P${n}`, material_id: m.id, location_id: loc.id, warehouse_id: wh.id, status: 'IN_STOCK',
    cartons_imported: 20, cartons_remaining: 10, cartons_reserved: 0, import_date: today, production_date: vnDay(-5), updated_at: now() })
  await restWrite('InventoryEntry', 'POST', '', [pal(e1, 1, locs[0]), pal(e2, 2, locs[1]), pal(e3, 3, locs[2])])

  // [1] OUT-22 — bảng Chuẩn bị hàng
  {
    const r = await api(`/wms/outbound/prepare?gdo_ids=${gA}`)
    const row = (r.j?.data?.rows ?? []).find(x => x.material_id === m.id)
    const sug = row?.suggestions ?? []
    const sumSug = sug.reduce((s, x) => s + Number(x.available ?? 0), 0)
    check('[1a] Bảng Chuẩn bị hàng trả tổng tồn của mã ở mọi vị trí (available_total)', r.s === 200 && typeof row?.available_total === 'number',
      `http=${r.s} available_total=${row?.available_total}`)
    check('[1b] Tổng tồn ≥ ba pallet vừa dựng (30) và ≥ tổng hai vị trí gợi ý; gợi ý vẫn chỉ hai dòng',
      Number(row?.available_total) >= 30 && Number(row?.available_total) >= sumSug && sug.length <= 2,
      `available_total=${row?.available_total} hai_gợi_ý=${sumSug} số_gợi_ý=${sug.length}`)
  }

  // [2] OUT-21 — ô Thiếu hàng (so CHÊNH LỆCH để không phụ thuộc tồn sẵn có của mã trên DB)
  {
    const short = async () => ((await api(`/wms/outbound/shortages?warehouse_id=${wh.id}&date=${today}`)).j?.data ?? []).find(x => x.material_id === m.id)
    const s0 = await short()
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${e1}`, { cartons_reserved: 10, updated_at: now() })
    const s1 = await short()
    check('[2a] Pallet bị giữ hết cho nhặt lẻ ⇒ tồn ở ô Thiếu hàng giảm đúng 10', s0 && s1 && Number(s0.available) - Number(s1.available) === 10,
      `trước=${s0?.available} sau=${s1?.available}`)
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${e1}`, { cartons_reserved: 0, updated_at: now() })
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gB}`, { plan_dropped: true, updated_at: now() })
    const s2 = await short()
    check('[2b] Chuyến bị bỏ khỏi kế hoạch ⇒ nhu cầu giảm đúng số của chuyến đó', s0 && s2 && Number(s0.demand) - Number(s2.demand) === DEMAND_B,
      `trước=${s0?.demand} sau=${s2?.demand}`)
  }

  // [3] OUT-21 — màn chốt %Date (chuyến B đang bị bỏ khỏi kế hoạch)
  {
    const r = await api(`/wms/outbound/date-rule-lines?date_from=${today}&date_to=${today}&warehouse_id=${wh.id}&search=${TAG}&page_size=200`)
    const ids = (r.j?.data?.rows ?? []).map(x => x.item_id)
    check('[3] Màn chốt %Date có dòng của chuyến đang chờ, không có dòng của chuyến bị bỏ khỏi kế hoạch',
      r.s === 200 && ids.includes(iA) && !ids.includes(iB), `http=${r.s} A=${ids.includes(iA)} B=${ids.includes(iB)}`)
  }

  // [4] OUT-24 — tham số trang hỏng. Bản cũ: parseInt('abc') = NaN ⇒ gửi DB LIMIT/OFFSET rỗng = KHÔNG GIỚI HẠN (cả sổ quét về một lượt)
  {
    const a = await api(`/wms/outbound/scan-log?from_date=${today}&to_date=${today}&warehouse_ids=${wh.id}&page=abc&limit=xyz`)
    const b = await api(`/wms/weigh-tickets?date_from=${today}&date_to=${today}&page=abc&limit=xyz`)
    check('[4a] Lịch sử quét với page=abc&limit=xyz ⇒ về trang 1, 500 dòng / trang (không lỗi, không bỏ giới hạn)',
      a.s === 200 && a.j?.data?.page === 1 && a.j?.data?.limit === 500, `http=${a.s} page=${a.j?.data?.page} limit=${a.j?.data?.limit} ${a.j?.error?.message ?? ''}`)
    check('[4b] Phiếu cân với page=abc&limit=xyz ⇒ về trang 1, 500 dòng / trang',
      b.s === 200 && b.j?.data?.page === 1 && b.j?.data?.limit === 500, `http=${b.s} page=${b.j?.data?.page} limit=${b.j?.data?.limit}`)
  }

  // [5] OUT-23 — ô chọn lái xe nâng
  {
    await restWrite('JobTitle', 'POST', '', [{ id: jt, name: `${TAG} lái xe nâng`, is_forklift_driver: true, module_permissions: {}, updated_at: now() }])
    const emp = (id, n) => ({ id, employee_code: `${TAG}0${n}`, name: `${TAG} Lái xe ${n}`, email: `${TAG.toLowerCase()}0${n}@test.local`,
      password: '!no-login', is_active: true, job_title_id: jt, warehouse_id: whOther.id, warehouse_scope: 'ASSIGNED', updated_at: now() })
    await restWrite('Employee', 'POST', '', [emp(empIn, 1), emp(empOut, 2)])
    await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: empIn, warehouse_id: wh.id }])
    const r = await api(`/wms/outbound/employees?warehouse_id=${wh.id}`)
    const list = r.j?.data ?? []
    const hitIn = list.find(e => e.id === empIn), hitOut = list.find(e => e.id === empOut)
    check('[5a] Lái xe kho gốc khác, được giao làm ở kho này ⇒ có trong ô chọn, đánh dấu lái xe nâng', r.s === 200 && hitIn?.is_forklift_driver === true,
      `http=${r.s} có=${!!hitIn} cờ=${hitIn?.is_forklift_driver}`)
    check('[5b] Lái xe không được giao kho này ⇒ không có trong ô chọn', r.s === 200 && !hitOut, `có=${!!hitOut}`)
  }

  // [6] OUT-20 · [7] OUT-18 — chuyến đã hoàn thành đứng yên
  {
    // ngày QUÁ KHỨ: dời sang tương lai thì bản cũ cũng bị chặn nhờ luật khác (FUTURE_DATE), không đo được cửa thiếu
    const p = await api(`/wms/outbound/${gC}`, 'PATCH', { delivery_date: yesterday })
    const as = await api(`/wms/outbound/${gC}/assign`, 'POST', {})
    const t = await api(`/wms/outbound/${gC}/transport`, 'PATCH', { license_plate: '29C78999' })
    const c = (await restAll('GroupDeliveryOrder', `select=delivery_date,assigned_at,license_plate&id=eq.${gC}`))[0]
    check('[6a] Đổi Ngày xuất chuyến đã hoàn thành ⇒ 409 TRIP_CLOSED, ngày không đổi', p.s === 409 && p.j?.error?.code === 'TRIP_CLOSED' && c?.delivery_date === today,
      `http=${p.s} code=${p.j?.error?.code} ngày=${c?.delivery_date}`)
    check('[6b] Giao đơn chuyến đã hoàn thành ⇒ 409 TRIP_CLOSED', as.s === 409 && !c?.assigned_at, `http=${as.s} assigned_at=${c?.assigned_at}`)
    check('[7] Sửa thông tin xe chuyến đã hoàn thành ⇒ 409 TRIP_CLOSED, biển số không đổi', t.s === 409 && c?.license_plate === '29C78000',
      `http=${t.s} biển=${c?.license_plate}`)
  }

  // [8] OUT-09 — bỏ hoàn thành khi đã có phiếu nhập trả
  {
    await restWrite('inbound_return', 'POST', '', [{ id: retId, return_code: `${TAG}-R1`, warehouse_id: wh.id, gdo_id: gC, updated_at: now() }])
    await restWrite('ProductionImport', 'POST', '', [{ id: impId, import_code: `${TAG}-IMP1`, return_id: retId, status: 'OPEN', updated_at: now() }])
    const u = await api(`/wms/outbound/${gC}/uncomplete`, 'POST', {})
    const st = (await restAll('GroupDeliveryOrder', `select=status&id=eq.${gC}`))[0]?.status
    check('[8a] Chuyến có phiếu nhập trả còn hiệu lực ⇒ bỏ hoàn thành bị chặn 409 RETURN_OPEN, chuyến vẫn Hoàn thành',
      u.s === 409 && u.j?.error?.code === 'RETURN_OPEN' && st === 'COMPLETED', `http=${u.s} code=${u.j?.error?.code} status=${st}`)
    await restWrite('ProductionImport', 'PATCH', `id=eq.${impId}`, { status: 'CANCELLED', updated_at: now() })
    const u2 = await api(`/wms/outbound/${gC}/uncomplete`, 'POST', {})
    check('[8b] Huỷ phiếu nhập trả ⇒ bỏ hoàn thành được', u2.s === 200, `http=${u2.s} ${u2.j?.error?.message ?? ''}`)
  }

  // [12] OUT-21 — màn Nhặt lẻ (B đang bị bỏ khỏi kế hoạch, chưa soạn gì)
  {
    await restWrite('OutboundItem', 'PATCH', `id=in.(${iA},${iB})`, { loose_picking: 5, updated_at: now() })
    const r = await api(`/wms/loosepicking?warehouse_id=${wh.id}&date=${today}&page_size=500`)
    const body = JSON.stringify(r.j?.data ?? '')
    check('[12] Màn Nhặt lẻ có chuyến đang chờ, không có chuyến bị bỏ khỏi kế hoạch (chưa soạn)', r.s === 200 && body.includes(gA) && !body.includes(gB),
      `http=${r.s} A=${body.includes(gA)} B=${body.includes(gB)}`)
    await restWrite('OutboundItem', 'PATCH', `id=in.(${iA},${iB})`, { loose_picking: 0, updated_at: now() })
  }

  // [13] OUT-21 — ô "Không QR" ở kho QTY (mã QR nhưng kho quản theo số lượng ⇒ không quét tem): so CHÊNH LỆCH trước / sau khi thêm chuyến D
  {
    const sum = async () => (await api(`/wms/outbound/summary?warehouse_id=${whOther.id}&date_from=${today}&date_to=${today}`)).j?.data ?? {}
    const b = await sum()
    await restWrite('GroupDeliveryOrder', 'POST', '', [gdo(gD, 'D', { status: 'PENDING', warehouse_id: whOther.id })])
    await restWrite('OutboundDelivery', 'POST', '', [{ id: dD, gdo_id: gD, delivery_code: `${TAG}-DOD`, updated_at: now() }])
    await restWrite('OutboundItem', 'POST', '', [item(iD, dD, 7)])
    const a = await sum()
    const dAll = Number(a.cartons ?? 0) - Number(b.cartons ?? 0), dNoQr = Number(a.cartons_noqr ?? 0) - Number(b.cartons_noqr ?? 0)
    check('[13] Chuyến kho QTY ⇒ toàn bộ số của nó vào ô "Không QR" của dải tổng', dAll > 0 && Math.abs(dNoQr - dAll) < 1e-9,
      `tổng +${dAll} · không QR +${dNoQr}`)
  }

  // [14] OUT-19 — "Tạo & Xuất luôn" hai dòng cùng mã. Kho QTY riêng (không luật cổng / cân / date) + một dòng tồn gộp 100.
  {
    const whQ = randomUUID()
    await restWrite('Warehouse', 'POST', '', [{ id: whQ, code: `${TAG}_Q`, name: `${TAG} kho QTY`, warehouse_type: 'CENTRAL', inventory_mode: 'QTY',
      require_gate_on_start: false, require_weigh_on_start: false, is_active: true, updated_at: now() }])
    await restWrite('InventoryEntry', 'POST', '', [{ id: randomUUID(), pallet_code: m.material_code, material_id: m.id, warehouse_id: whQ, status: 'IN_STOCK',
      cartons_imported: 100, cartons_remaining: 100, cartons_reserved: 0, import_date: today, production_date: vnDay(-5), updated_at: now() }])
    const r = await api('/wms/outbound/quick-export', 'POST', {
      delivery_date: today, warehouse_id: whQ, customer_name: `${TAG} KH`, delivery_code: `${TAG}-QX`, license_plate: '29C78111',
      items: [{ material_code: m.material_code, cartons_ordered: 60 }, { material_code: m.material_code, cartons_ordered: 60 }],
    })
    const made = (await restAll('OutboundDelivery', `select=id&delivery_code=eq.${TAG}-QX`)).length
    const left = (await restAll('InventoryEntry', `select=cartons_remaining&warehouse_id=eq.${whQ}`))[0]?.cartons_remaining
    check('[14] Xuất luôn 2 dòng × 60 cùng mã trên tồn 100 ⇒ 400 INSUFFICIENT_STOCK, không tạo chuyến, tồn đứng yên',
      r.s === 400 && r.j?.error?.code === 'INSUFFICIENT_STOCK' && made === 0 && Number(left) === 100,
      `http=${r.s} code=${r.j?.error?.code} chuyến_tạo=${made} tồn=${left} ${(r.j?.error?.message ?? '').slice(0, 80)}`)
  }

  // dòng quét của chuyến A: một lượt xuất thường (pallet 2, 1 đơn vị) + một lượt soạn nhặt lẻ chưa xác nhận (pallet 3, 2 đơn vị, đang giữ)
  await restWrite('OutboundScanEntry', 'POST', '', [
    { id: sNorm, item_id: iA, inventory_entry_id: e2, pallet_code: `${TAG}-P2`, cartons_scanned: 1, is_loose_picking: false, loose_confirmed: false, scanned_by: empIn, scanned_at: now(), created_at: now(), updated_at: now() },
    { id: sLoose, item_id: iA, inventory_entry_id: e3, pallet_code: `${TAG}-P3`, cartons_scanned: 2, is_loose_picking: true, loose_confirmed: false, scanned_by: empIn, scanned_at: now(), created_at: now(), updated_at: now() },
  ])
  await restWrite('InventoryEntry', 'PATCH', `id=eq.${e2}`, { cartons_remaining: 9, updated_at: now() })     // lượt xuất thường đã trừ 1
  await restWrite('InventoryEntry', 'PATCH', `id=eq.${e3}`, { cartons_reserved: 2, updated_at: now() })      // lượt soạn đang giữ 2
  await restWrite('OutboundItem', 'PATCH', `id=eq.${iA}`, { cartons_scanned: 3, updated_at: now() })

  // [9] OUT-13 — lọc đúng một mã hàng
  {
    const r = await api(`/wms/outbound/scan-log?from_date=${today}&to_date=${today}&warehouse_ids=${wh.id}&material=${m.id}&limit=1000`)
    const pals = (r.j?.data?.rows ?? []).map(x => x.pallet_code)
    check('[9] Lịch sử quét lọc MỘT mã hàng (gửi id) ⇒ ra lượt quét của mã đó', r.s === 200 && pals.includes(`${TAG}-P2`),
      `http=${r.s} dòng=${pals.length} có_P2=${pals.includes(`${TAG}-P2`)}`)
  }

  // [10] OUT-14 — ô tìm danh sách Xuất + tra tem pallet
  {
    const l = await api(`/wms/outbound?warehouse_id=${wh.id}&date_from=${today}&date_to=${today}&search=${encodeURIComponent(m.material_code)}&page=1&limit=200`)   // đường màn hình dùng (phân trang)
    check('[10a] Tìm theo mã hàng trong kho + ngày đang xem ⇒ ra chuyến có mã đó', l.s === 200 && JSON.stringify(l.j?.data ?? '').includes(gA),
      `http=${l.s} ${l.j?.error?.message ?? ''}`)
    const pl = await api(`/wms/outbound/pallet-lookup?q=${TAG}-P2`)
    check('[10b] Tra tem pallet ⇒ ra chuyến đã quét tem đó', pl.s === 200 && (pl.j?.data ?? []).includes(gA), `http=${pl.s} ${JSON.stringify(pl.j?.data ?? null).slice(0, 120)}`)
  }

  // [11] OUT-N3 — xoá chuyến có hàng đã quét / đang soạn: trả tồn đúng một lần
  {
    const del = await api(`/wms/outbound/${gA}`, 'DELETE')
    const inv = async () => Object.fromEntries((await restAll('InventoryEntry', `select=id,cartons_remaining,cartons_reserved&pallet_code=like.${TAG}*`)).map(x => [x.id, x]))
    const a1 = await inv()
    const scansLeft = (await restAll('OutboundScanEntry', `select=id&item_id=eq.${iA}`)).length
    check('[11a] Xoá chuyến ⇒ pallet xuất thường được trả 1 (9 → 10), pallet đang soạn nhả giữ (2 → 0), sổ quét sạch',
      del.s === 200 && Number(a1[e2]?.cartons_remaining) === 10 && Number(a1[e3]?.cartons_reserved) === 0 && Number(a1[e3]?.cartons_remaining) === 10 && scansLeft === 0,
      `http=${del.s} P2=${a1[e2]?.cartons_remaining} P3 giữ=${a1[e3]?.cartons_reserved} còn=${a1[e3]?.cartons_remaining} quét_sót=${scansLeft}`)
    // Gọi lại bước trả tồn (như lần thử lại sau khi bị cắt giờ) ⇒ không trả lần hai
    const again = await restRpc('outbound_release_scans', { p_item_ids: [iA], p_now: now() })
    const a2 = await inv()
    check('[11b] Gọi lại bước trả tồn ⇒ 0 dòng, tồn đứng yên (không trả lần hai)',
      Number(again?.released ?? again?.data?.released ?? -1) === 0 && Number(a2[e2]?.cartons_remaining) === 10 && Number(a2[e3]?.cartons_reserved) === 0,
      `released=${JSON.stringify(again).slice(0, 80)} P2=${a2[e2]?.cartons_remaining}`)
  }
} finally {
  await clean()
  const left = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)).length
    + (await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}*`)).length
    + (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length
    + (await restAll('Warehouse', `select=id&code=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('OUTBOUND-REVIEW')
