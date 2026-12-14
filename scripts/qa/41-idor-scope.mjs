// 41 — CHỐNG IDOR THEO CẶP ID + PHẠM VI KHO Ở CỬA GHI (kiểm định trước chào bán 02/09).
// (1) 8 route /outbound/:gdoId/items/:itemId/*: dòng hàng KHÔNG thuộc chuyến trên URL → 404 như không tồn tại
//     (trước: item kho B ghép với gdo hợp lệ của kho A = ghi số / hoàn tồn vào kho B). Cặp khớp vẫn chạy bình thường.
// (2) Tài khoản ASSIGNED (kho Ba Vì) có ĐỦ quyền nhưng ngoài phạm vi: sửa kho khác 403 · DO SAP plant ngoài phạm vi
//     403 (thêm tay phải khai plant thuộc phạm vi) · hoàn tác Dồn/Tách của kho khác 403 và KHÔNG bị đánh dấu.
// Fixture tự dựng (tag QAIDOR + dvvt QA-SUITE), tự dọn ở finally.
import { randomUUID } from 'crypto'
import { login, api, check, finish, FIX, BASE, restAll, restWrite, teardownGdo } from './lib.mjs'

const TAG = 'QAIDOR'
await login()

async function cleanExtra() {
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`)
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`)
  for (const o of await restAll('TmsOrder', `select=id&order_code=like.${TAG}*`)) {
    await restWrite('TmsVehicleSlot', 'DELETE', `order_id=eq.${o.id}`).catch(() => {})
    await restWrite('TmsOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
  }
  await restWrite('PalletOperation', 'DELETE', `operated_by_name=eq.${TAG}`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `od_number=like.${TAG}*`).catch(() => {})
}
await cleanExtra()

// ── Tầng 1: cặp (chuyến, dòng hàng) LỆCH nhau trên 8 route ──
const mk = async (wh, date) => {
  const r = await api('/wms/outbound', 'POST', {
    delivery_date: date, warehouse_id: wh.id, dvvt: FIX.DVVT_TAG, customer_name: `${TAG} NPP`,
    delivery_code: `${TAG}-${wh.code}-${Math.floor(Math.random() * 1e9)}`,
    items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 1 }],
  })
  return r.j?.data
}
const A = await mk(FIX.WH_QTY, FIX.EXEC_DATE)     // kho QTY hôm nay → Bắt đầu được (Bluestar không có rule cổng/cân)
const B = await mk(FIX.WH_NONE, FIX.DATE)          // kho khác, nằm im
const itemA = A?.delivery_orders?.[0]?.items?.[0]?.id, itemB = B?.delivery_orders?.[0]?.items?.[0]?.id
check('Dựng 2 chuyến ở 2 kho khác nhau', !!(A?.id && B?.id && itemA && itemB), `A=${A?.id?.slice(0, 8)} B=${B?.id?.slice(0, 8)}`)
if (A?.id && B?.id && itemA && itemB) {
  try {
    await api(`/wms/outbound/${A.id}/assign`, 'POST', {})
    const st = await api(`/wms/outbound/${A.id}/start`, 'POST', { license_plate: `${TAG}XE1` })
    check('Chuyến A Bắt đầu được (để route đòi started_at đi tới bước kiểm dòng hàng)', st.s === 200, `http=${st.s} ${st.j?.error?.message ?? ''}`)

    // Cặp KHỚP vẫn chạy — cửa ghi không bị siết oan
    const okInv = await api(`/wms/outbound/${A.id}/items/${itemA}/inventory`)
    check('Cặp khớp: GET inventory → 200', okInv.s === 200, `http=${okInv.s}`)
    const okStock = await api(`/wms/outbound/${A.id}/items/${itemA}/manual-stock`)
    check('Cặp khớp: GET manual-stock → 200', okStock.s === 200, `http=${okStock.s}`)
    const okMc = await api(`/wms/outbound/${A.id}/items/${itemA}/manual-complete`, 'POST', { cartons: 0 })
    check('Cặp khớp: POST manual-complete (0 thùng) → 200', okMc.s === 200, `http=${okMc.s} ${okMc.j?.error?.message ?? ''}`)

    // Cặp LỆCH: chuyến A (đã start, trong phạm vi) + dòng hàng của chuyến B (kho khác) → 404 ở MỌI route
    const X = `/wms/outbound/${A.id}/items/${itemB}`
    const cases = [
      ['GET inventory',        () => api(`${X}/inventory`)],
      ['GET manual-stock',     () => api(`${X}/manual-stock`)],
      ['POST check-scan',      () => api(`${X}/check-scan`, 'POST', { qr_code: `${TAG}-NOQR` })],
      ['POST scan',            () => api(`${X}/scan`, 'POST', { qr_code: `${TAG}-NOQR`, leftover_ui: true, leftover_location_id: 'KEEP' })],
      ['POST manual-complete', () => api(`${X}/manual-complete`, 'POST', { cartons: 1 })],
      ['POST manual-loose',    () => api(`${X}/manual-loose`, 'POST', { cartons: 1 })],
      ['POST confirm-loose',   () => api(`${X}/confirm-loose`, 'POST', {})],
      ['DELETE scans/:scanId', () => api(`${X}/scans/${randomUUID()}`, 'DELETE')],
    ]
    for (const [name, fn] of cases) {
      const r = await fn()
      check(`Cặp lệch chuyến↔dòng hàng: ${name} → 404`, r.s === 404, `http=${r.s} ${r.j?.error?.message ?? ''}`)
    }
    const rev = await api(`/wms/outbound/${B.id}/items/${itemA}/inventory`)
    check('Cặp lệch chiều ngược (chuyến B + dòng hàng A): GET inventory → 404', rev.s === 404, `http=${rev.s}`)
    const bAfter = await api(`/wms/outbound/${B.id}`)
    const itB = (bAfter.j?.data?.delivery_orders ?? []).flatMap(d => d.items ?? []).find(i => i.id === itemB)
    check('Dòng hàng kho B KHÔNG bị ghi số qua chuyến A', Number(itB?.cartons_scanned ?? -1) === 0 && itB?.status === 'PENDING', `scanned=${itB?.cartons_scanned} status=${itB?.status}`)
  } finally {
    await teardownGdo(A.id, 'IN_PROGRESS').catch(() => {})
    await teardownGdo(B.id, 'PENDING').catch(() => {})
  }
}

// ── Tầng 2: tài khoản ASSIGNED (kho Ba Vì) có quyền nhưng NGOÀI PHẠM VI ──
let bcrypt = null
try { bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m) } catch { /* chưa npm i backend */ }
if (!bcrypt) console.log('  ⏭  không load được bcrypt của backend (npm i trong backend) — bỏ qua tầng 2')
else {
  const now = () => new Date().toISOString()
  const jid = randomUUID(), eid = randomUUID(), pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng 1 lần, không in
  try {
    await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG} chuc danh`, updated_at: now(),
      module_permissions: { wms_settings: ['view', 'manage_warehouse'], external_do_sap: ['view', 'create', 'edit', 'delete'], pallet_ops: ['view', 'merge', 'ungroup', 'split'], traceability: ['view'], outbound: ['view', 'reconcile', 'prepare'] } }])
    await restWrite('Employee', 'POST', '', [{ id: eid, employee_code: `${TAG}01`, name: `${TAG} nv`, email: `${TAG.toLowerCase()}01@test.local`,
      password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED', updated_at: now() }])
    await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QR.id }])
    const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${TAG.toLowerCase()}01@test.local`, password: pw }) })
    const tk = (await lr.json().catch(() => null))?.data?.token
    check('Đăng nhập tài khoản ASSIGNED kho Ba Vì', !!tk, `http=${lr.status}`)
    if (tk) {
      const call = async (path, method = 'GET', body) => {
        const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
          body: body ? JSON.stringify({ qty_semantics: 'base', ...body }) : undefined })
        let j = null; try { j = JSON.parse(await r.text()) } catch { /* không phải JSON */ }
        return { s: r.status, j }
      }
      let r = await call(`/masterdata/warehouses/${FIX.WH_QTY.id}`, 'PUT', {})
      check('Sửa kho NGOÀI phạm vi (Bluestar) → 403', r.s === 403, `http=${r.s}`)
      r = await call(`/masterdata/warehouses/${FIX.WH_QR.id}`, 'PUT', {})
      check('Sửa kho TRONG phạm vi (Ba Vì) → 200', r.s === 200, `http=${r.s} ${r.j?.error?.message ?? ''}`)
      r = await call('/external/do-sap', 'POST', { od_number: `${TAG}1`, od_item: '10', plant: '9999' })
      check('Thêm DO SAP plant ngoài phạm vi → 403', r.s === 403, `http=${r.s}`)
      // THIẾU plant ≠ plant NGOÀI phạm vi (chốt ca đêm 20/09, erpOrderController): bỏ trống ô Nhà máy
      // mà trả 403 thì người dùng đi tìm lỗi phân quyền không có thật → nay 400 + PLANT_REQUIRED nêu
      // tên ô và liệt kê plant hợp lệ. Vẫn phải CHẶN (phép kiểm ngay trên khoá 403 cho plant sai).
      r = await call('/external/do-sap', 'POST', { od_number: `${TAG}2`, od_item: '10' })
      check('Thêm DO SAP KHÔNG khai plant (tài khoản kho lẻ) → 400 PLANT_REQUIRED, nói rõ thiếu ô nào',
        r.s === 400 && String(r.j?.error?.code ?? '') === 'PLANT_REQUIRED', `http=${r.s} code=${r.j?.error?.code}`)
      const plant = (await restAll('Warehouse', `select=sap_plant&id=eq.${FIX.WH_QR.id}`))[0]?.sap_plant
      if (plant) {
        r = await call('/external/do-sap', 'POST', { od_number: `${TAG}3`, od_item: '10', plant })
        check(`Thêm DO SAP plant ${plant} (kho mình) → 201`, r.s === 201, `http=${r.s} ${r.j?.error?.message ?? ''}`)
        if (r.j?.data?.id) { const d = await call(`/external/do-sap/${r.j.data.id}`, 'DELETE'); check('Xoá dòng DO SAP kho mình → 200', d.s === 200, `http=${d.s}`) }
        const list = await call('/external/do-sap?page=1&page_size=200')
        const bad = (list.j?.data?.items ?? []).filter(i => i.plant && String(i.plant).trim().toUpperCase() !== String(plant).trim().toUpperCase())
        check('Danh sách DO SAP chỉ còn plant của kho mình (hoặc trống plant)', list.s === 200 && bad.length === 0, `http=${list.s} · ${list.j?.data?.items?.length ?? 0} dòng · lệch=${bad.length}`)
      } else console.log(`  ⏭  kho ${FIX.WH_QR.name} chưa khai sap_plant — bỏ qua 3 phép DO SAP chiều dương`)
      const opId = randomUUID()
      await restWrite('PalletOperation', 'POST', '', [{ id: opId, type: 'MERGE', source_codes: [], target_codes: [], detail: { prev: [] },
        warehouse_id: FIX.WH_QTY.id, operated_by_name: TAG, created_at: now(), updated_at: now() }])
      r = await call(`/wms/pallet-ops/${opId}/undo`, 'POST', {})
      check('Hoàn tác Dồn/Tách của kho NGOÀI phạm vi → 403', r.s === 403, `http=${r.s} ${r.j?.error?.message ?? ''}`)
      const opRow = (await restAll('PalletOperation', `select=undone_at&id=eq.${opId}`))[0]
      check('Thao tác kho khác KHÔNG bị đánh dấu hoàn tác', !!opRow && opRow.undone_at == null, `undone_at=${opRow?.undone_at}`)
      // ST-23 (14/12): ô gợi ý Truy xuất lô cắt phạm vi kho như chính lot_trace — không lộ mã chuyến kho khác
      const [tripKhac] = await restAll('GroupDeliveryOrder', `select=group_code&warehouse_id=eq.${FIX.WH_QTY.id}&group_code=not.is.null&order=created_at.desc&limit=1`)
      if (tripKhac?.group_code) {
        const sg = await call(`/wms/trace/suggest?kind=trip&search=${encodeURIComponent(tripKhac.group_code)}`)
        const lo = (sg.j?.data ?? []).some(x => x.value === tripKhac.group_code)
        check('Gợi ý Truy xuất lô (mã chuyến) KHÔNG hiện chuyến của kho ngoài phạm vi', sg.s === 200 && !lo, `http=${sg.s} · ${tripKhac.group_code} lộ=${lo}`)
      } else console.log('  ⏭  kho ngoài phạm vi chưa có chuyến — bỏ qua phép gợi ý Truy xuất lô')
      // OUT-06 (14/12): hàng chờ "Cần xử lý" (đối chiếu SAP) cắt phạm vi kho — không thấy, không đếm, không xử lý việc của chuyến kho khác
      const [gKhac] = await restAll('GroupDeliveryOrder', `select=id,group_code&warehouse_id=eq.${FIX.WH_QTY.id}&order=created_at.desc&limit=1`)
      if (gKhac?.id) {
        const tid = randomUUID()
        await restWrite('reconcile_tasks', 'POST', '', [{ id: tid, gdo_id: gKhac.id, group_code: gKhac.group_code, change_type: 'QTY_INCREASE', zone: 'Z2',
          action: 'NEEDS_REVIEW', status: 'OPEN', old_ordered: 10, new_ordered: 12, scanned: 0, detail: `${TAG} việc thử`, actor: TAG, created_at: now(), updated_at: now() }])
        try {
          const [row] = await restAll('reconcile_tasks', `select=warehouse_id&id=eq.${tid}`)
          check('Việc đối soát tự mang kho của chuyến (trigger điền từ gdo_id)', row?.warehouse_id === FIX.WH_QTY.id, `warehouse_id=${row?.warehouse_id}`)
          const ls = await call(`/wms/outbound/reconcile-tasks?q=${encodeURIComponent(gKhac.group_code ?? '')}&page_size=200`)
          check('Danh sách "Cần xử lý" KHÔNG hiện việc của chuyến kho ngoài phạm vi', ls.s === 200 && !(ls.j?.data?.items ?? []).some(x => x.id === tid), `http=${ls.s}`)
          const rv = await call(`/wms/outbound/reconcile-tasks/${tid}/resolve`, 'POST', { resolution: 'keep' })
          const [after] = await restAll('reconcile_tasks', `select=status&id=eq.${tid}`)
          check('Xử lý việc đối soát của chuyến kho khác → 403, việc vẫn OPEN', rv.s === 403 && after?.status === 'OPEN', `http=${rv.s} status=${after?.status}`)
          const ev = await call(`/wms/outbound/${gKhac.id}/events`)
          check('Lịch sử chuyến (nút Thông tin) của kho khác → 403', ev.s === 403, `http=${ev.s}`)
        } finally { await restWrite('reconcile_tasks', 'DELETE', `id=eq.${tid}`).catch(() => {}) }
      }
      // OUT-06: hai cửa đọc nhận warehouse_id từ URL không kiểm phạm vi
      {
        const sh = await call(`/wms/outbound/shortages?warehouse_id=${FIX.WH_QTY.id}&date=${FIX.DATE}`)
        check('Cảnh báo thiếu hàng của kho ngoài phạm vi → 403', sh.s === 403, `http=${sh.s}`)
        const [anyMat] = await restAll('InventoryEntry', `select=material_id&warehouse_id=eq.${FIX.WH_QTY.id}&cartons_remaining=gt.0&limit=1`)
        if (anyMat?.material_id) {
          const ib = await call(`/wms/outbound/inventory-by-material?material_id=${anyMat.material_id}&warehouse_id=${FIX.WH_QTY.id}`)
          check('Tồn theo mã của kho ngoài phạm vi → 403', ib.s === 403, `http=${ib.s}`)
          const all = await call(`/wms/outbound/inventory-by-material?material_id=${anyMat.material_id}`)
          const ids = (all.j?.data ?? []).map(x => x.id)
          const own = ids.length ? await restAll('InventoryEntry', `select=id,warehouse_id&id=in.(${ids.slice(0, 300).join(',')})`) : []
          check('Tồn theo mã KHÔNG chọn kho → chỉ trả pallet các kho được giao', all.s === 200 && own.every(e => e.warehouse_id === FIX.WH_QR.id), `http=${all.s} · ${own.length} pallet · lệch=${own.filter(e => e.warehouse_id !== FIX.WH_QR.id).length}`)

        }
      }
      const [tripMinh] = await restAll('GroupDeliveryOrder', `select=group_code&warehouse_id=eq.${FIX.WH_QR.id}&group_code=not.is.null&order=created_at.desc&limit=1`)
      if (tripMinh?.group_code) {
        const sg = await call(`/wms/trace/suggest?kind=trip&search=${encodeURIComponent(tripMinh.group_code)}`)
        check('Gợi ý Truy xuất lô vẫn hiện chuyến của kho mình', sg.s === 200 && (sg.j?.data ?? []).some(x => x.value === tripMinh.group_code), `http=${sg.s}`)
      }
    }

    // ── Tầng 3 (20/10, chạy thử một ngày Ba Vì): tài khoản ĐVVT chỉ thao tác xe của lệnh giao cho CHÍNH công ty mình. Trước bản vá
    //    ĐVVT 3S PATCH được tài xế / biển số trên xe của Hải An (danh sách đã lọc ncc_id, cửa ghi thì không) ──
    const cos = (await restAll('TransportCompany', `select=id,name&type=eq.${encodeURIComponent('ĐVVT')}&order=code`)).slice(0, 2)
    if (cos.length === 2) {
      const cj = randomUUID(), ce = randomUUID(), cpw = 'Qa' + randomUUID().slice(0, 10) + '!'
      const mkOrd = async (ncc, n, extra = {}) => {
        const oid = randomUUID(), sid = randomUUID()
        await restWrite('TmsOrder', 'POST', '', [{ id: oid, order_code: `${TAG}-DVVT-${n}`, date: FIX.DATE, warehouse_id: FIX.WH_QR.id, direction: 'OUTBOUND', status: 'PENDING', ncc_id: ncc, created_at: now(), updated_at: now(), ...extra }])
        await restWrite('TmsVehicleSlot', 'POST', '', [{ id: sid, order_id: oid, status: 'PENDING', created_at: now(), updated_at: now() }])
        return sid
      }
      const mine = await mkOrd(cos[0].id, 1), theirs = await mkOrd(cos[1].id, 2)
      // lệnh CHUYỂN KHO (TRF_) sinh khi chuyến xuất xong không mang ncc_id — ĐVVT vẫn khai giờ đến / SĐT tài xế cho kho nhận (giữ như cũ)
      const trf = await mkOrd(null, 3, { direction: 'INBOUND', source_type: 'TRANSFER' })
      // quyền như chức danh thật "Điều hành ĐVVT" ở phần lệnh (có edit — tầng 3b)
      await restWrite('JobTitle', 'POST', '', [{ id: cj, name: `${TAG} dvvt`, updated_at: now(), module_permissions: { tms_plan: ['view', 'book', 'release', 'edit'] } }])
      await restWrite('Employee', 'POST', '', [{ id: ce, employee_code: `${TAG}02`, name: `${TAG} dvvt`, email: `${TAG.toLowerCase()}02@test.local`,
        password: await bcrypt.hash(cpw, 10), is_active: true, job_title_id: cj, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED', ncc_id: cos[0].id, updated_at: now() }])
      const cl = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${TAG.toLowerCase()}02@test.local`, password: cpw }) })
      const ctk = (await cl.json().catch(() => null))?.data?.token
      check('Đăng nhập tài khoản ĐVVT (gắn công ty)', !!ctk, `http=${cl.status}`)
      if (ctk) {
        const cc = async (path, body) => { const r = await fetch(`${BASE}/api${path}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctk}` }, body: JSON.stringify({ qty_semantics: 'base', ...body }) }); return r.status }
        const sOwn = await cc(`/tms/vehicle-slots/${mine}`, { driver_name: `${TAG} tai xe` })
        const sOther = await cc(`/tms/vehicle-slots/${theirs}`, { driver_name: `${TAG} chen` })
        const rel = await cc(`/tms/vehicle-slots/${theirs}/release`, {})
        const other = (await restAll('TmsVehicleSlot', `select=driver_name&id=eq.${theirs}`))[0]
        check(`ĐVVT ${cos[0].name}: sửa xe của CHÍNH mình → 200 · xe của ${cos[1].name} → 403 (sửa + nhả), dòng xe hãng khác không đổi`,
          sOwn === 200 && sOther === 403 && rel === 403 && other?.driver_name == null, `mình=${sOwn} khác=${sOther} nhả=${rel} driver=${other?.driver_name}`)
        const sTrf = await cc(`/tms/vehicle-slots/${trf}`, { driver_phone: '0900000041' })
        check('ĐVVT khai SĐT tài xế trên lệnh CHUYỂN KHO chưa gán hãng → 200 (giữ luồng giao nhận chuyển kho)', sTrf === 200, `http=${sTrf}`)

        // Tầng 3b (C3 lặp lần 2, 20/10 khuya): orderController.guardOrderScope trả "toàn quyền" cho mọi tài khoản ncc_id ⇒ chức danh
        // "Điều hành ĐVVT" (tms_plan.edit) sửa / xem hàng lệnh của hãng khác; tab Chuyển kho trả lệnh MỌI hãng. Lệnh chuyển kho nay kế thừa
        // ĐVVT của chuyến gốc ⇒ đọc và ghi đều theo công ty.
        const ordOf = async sid => (await restAll('TmsVehicleSlot', `select=order_id&id=eq.${sid}`))[0]?.order_id
        const [oMine, oTheirs] = [await ordOf(mine), await ordOf(theirs)]
        const trfMine = await mkOrd(cos[0].id, 4, { direction: 'INBOUND', source_type: 'TRANSFER' })
        const trfTheirs = await mkOrd(cos[1].id, 5, { direction: 'INBOUND', source_type: 'TRANSFER' })
        const [oTrfMine, oTrfTheirs, oTrfNull] = [await ordOf(trfMine), await ordOf(trfTheirs), await ordOf(trf)]
        const cget = async path => { const r = await fetch(`${BASE}/api${path}`, { headers: { Authorization: `Bearer ${ctk}` } }); return { s: r.status, j: await r.json().catch(() => null) } }
        const pOwn = await cc(`/tms/orders/${oMine}`, { notes: `${TAG} ghi chú của mình` })
        const pOther = await cc(`/tms/orders/${oTheirs}`, { notes: `${TAG} chen` })
        const gOther = await cget(`/tms/orders/${oTheirs}/plan-goods`)
        const theirNote = (await restAll('TmsOrder', `select=notes&id=eq.${oTheirs}`))[0]?.notes
        check(`ĐVVT ${cos[0].name}: sửa lệnh của mình → 200 · lệnh của ${cos[1].name} → 403 (sửa + xem hàng), ghi chú hãng khác không đổi`,
          pOwn === 200 && pOther === 403 && gOther.s === 403 && theirNote == null, `mình=${pOwn} khác=${pOther} xem-hàng-khác=${gOther.s} note=${theirNote}`)
        const lst = await cget(`/tms/orders?source_type=TRANSFER&date_from=${FIX.DATE}&date_to=${FIX.DATE}`)
        const ids = new Set(((lst.j?.data ?? [])).map(o => o.id))
        check('Tab Chuyển kho của ĐVVT: thấy lệnh của mình + lệnh cũ chưa gán hãng, KHÔNG thấy lệnh của hãng khác',
          lst.s === 200 && ids.has(oTrfMine) && ids.has(oTrfNull) && !ids.has(oTrfTheirs),
          `http=${lst.s} mình=${ids.has(oTrfMine)} chưa-gán=${ids.has(oTrfNull)} hãng-khác=${ids.has(oTrfTheirs)}`)
      }
    } else check('Fixture tầng 3: cần 2 ĐVVT trong danh mục TransportCompany', false, `tìm được ${cos.length}`)
  } finally { await cleanExtra() }
}
// ── OUT-06 (14/12): ĐÚNG KHO nhưng SAI LOẠI KHO. 11 cửa chuyến của Xuất kho (quét, ghi số, xem tồn, xoá quét, nhặt lẻ…) + bàn Soạn hàng
// + chốt %Date hàng loạt chỉ kiểm kho ⇒ tài khoản được giao kho Bluestar mà chỉ được giao loại khác vẫn đọc / ghi chuyến loại này.
{
  let bc = null
  try { bc = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m) } catch { /* chưa npm i backend */ }
  const C = await mk(FIX.WH_QTY, FIX.EXEC_DATE)
  const itemC = C?.delivery_orders?.[0]?.items?.[0]?.id
  if (!bc || !C?.id || !itemC) check('[OUT-06] dựng fixture (bcrypt + chuyến)', false, `bcrypt=${!!bc} chuyến=${!!C?.id}`)
  else {
    const now = () => new Date().toISOString()
    const jid = randomUUID(), eid = randomUUID(), pw = 'Qa' + randomUUID().slice(0, 10) + '!'
    try {
      await api(`/wms/outbound/${C.id}/start`, 'POST', { license_plate: 'QAIDOR06' })
      await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${C.id}`, { warehouse_type: 'QA41LOAI', updated_at: now() })
      await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG} loai kho`, updated_at: now(),
        module_permissions: { outbound: ['view', 'scan', 'prepare', 'set_date'] } }])
      await restWrite('Employee', 'POST', '', [{ id: eid, employee_code: `${TAG}06`, name: `${TAG} nv loai`, email: `${TAG.toLowerCase()}06@test.local`,
        password: await bc.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED',
        allowed_categories: ['QA41KHAC'], updated_at: now() }])
      await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QTY.id }])
      const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `${TAG.toLowerCase()}06@test.local`, password: pw }) })
      const tk = (await lr.json().catch(() => null))?.data?.token
      const call = async (path, method = 'GET', body) => {
        const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
          body: body ? JSON.stringify({ qty_semantics: 'base', ...body }) : undefined })
        let j = null; try { j = JSON.parse(await r.text()) } catch { /* không phải JSON */ }
        return { s: r.status, j }
      }
      const X = `/wms/outbound/${C.id}/items/${itemC}`
      const st = await call(`${X}/manual-stock`)
      const mc = await call(`${X}/manual-complete`, 'POST', { cartons: 1 })
      const pb = await call(`/wms/outbound/prepare?gdo_ids=${C.id}`)
      const sd = await call('/wms/outbound/items/date-rule', 'PATCH', { item_ids: [itemC], rule: null })
      const itC = (await restAll('OutboundItem', `select=cartons_scanned&id=eq.${itemC}`))[0]
      check('[OUT-06] Đúng kho, SAI loại kho: xem tồn / ghi số / bàn Soạn hàng / chốt %Date trên chuyến loại khác → 403, không ghi gì',
        !!tk && st.s === 403 && mc.s === 403 && pb.s === 403 && sd.s === 403 && Number(itC?.cartons_scanned ?? 0) === 0,
        `login=${!!tk} tồn=${st.s} ghi=${mc.s} soạn=${pb.s} %Date=${sd.s} scanned=${itC?.cartons_scanned}`)
      await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${C.id}`, { warehouse_type: null, updated_at: now() })
      const st2 = await call(`${X}/manual-stock`)
      check('[OUT-06] Chuyến chưa gán loại kho → cùng tài khoản xem được (luật null cho qua)', st2.s === 200, `http=${st2.s} ${st2.j?.error?.message ?? ''}`)
    } finally {
      await teardownGdo(C.id, 'IN_PROGRESS').catch(() => {})
      await cleanExtra()
    }
  }
}
finish('IDOR-SCOPE')
