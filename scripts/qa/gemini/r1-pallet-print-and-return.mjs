// Nhóm 1 (d474c9fd, 72b2aa34): In tem pallet (qty numeric, POST lookup, date_from 400) + Sổ nhận trả (resyncReturnScan)
// + R1-03 (tìm đúng mã hàng ở Nhập kho bị too_broad khi mã có > 500 pallet) + checkScanQR vị trí kho khác
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures } from '../lib.mjs'
import { randomUUID } from 'crypto'

await login()
await resolveFixtures()

const TAG = `GEM-P3-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
let printBatchId = null
let returnId = null
let returnOrderId = null
let returnPoolId = null
let searchMatId = null
let searchOrderId = null

try {
  // ─── [1] In tem pallet: số lẻ 12.5 + POST /pallet-prints/lookup tem V2 dài + ngày lọc rác 400 ───
  const v2Qr = `${TAG};OK;B001;01/01/2026;01/01/2027;     08;30:00`
  const logRes = await api('/wms/pallet-prints', 'POST', {
    mode: 'REPRINT',
    labels: [{
      qr_code: v2Qr, material_code: TAG, category: 'FG01',
      qty: 12.5, warehouse_id: FIX.WH_QR.id,
    }],
  })
  printBatchId = logRes.j?.data?.batch_id ?? null
  const dbPrints = printBatchId
    ? await restAll('PalletLabelPrint', `select=id,qr_code,qty&batch_id=eq.${printBatchId}`)
    : []
  check('[1a] POST /pallet-prints ghi được qty thập phân (12.5) vào DB',
    logRes.s === 200 && dbPrints.length === 1 && Number(dbPrints[0].qty) === 12.5,
    `s=${logRes.s} db=${JSON.stringify(dbPrints)}`)

  const longCodes = [v2Qr]
  for (let i = 1; i < 60; i++) {
    longCodes.push(`${TAG}-PAD-${String(i).padStart(3, '0')};OK;B${String(i).padStart(4, '0')};01/01/2026;01/01/2027;     08;30:${String(i % 60).padStart(2, '0')}`)
  }
  const lkRes = await api('/wms/pallet-prints/lookup', 'POST', { qr_codes: longCodes })
  const lkRows = lkRes.j?.data ?? []
  check('[1b] POST /pallet-prints/lookup tra 60 mã tem V2 dài tìm đúng bản ghi GEM',
    lkRes.s === 200 && lkRows.some(r => r.qr_code === v2Qr && Number(r.qty) === 12.5),
    `s=${lkRes.s} count=${lkRows.length}`)

  const badDay1 = await api('/wms/pallet-prints?date_from=2026-02-31')
  const badDay2 = await api('/wms/pallet-prints?date_from=abc')
  check('[1c] GET /pallet-prints ngày lọc không hợp lệ trả 400 (không 500)',
    badDay1.s === 400 && badDay2.s === 400,
    `s1=${badDay1.s} s2=${badDay2.s}`)

  // ─── [2] Sổ nhận trả resyncReturnScan: lưu thủ công 20 → sửa 15 → xoá ───
  const [reason] = await restAll('LookupValue', 'select=value,meta&type=eq.return_reason&limit=10')
  const reasonCode = reason?.value ?? 'OTHER'
  const mkRet = await api('/wms/inbound-returns', 'POST', {
    warehouse_id: FIX.WH_QTY.id,
    ship_to_name: TAG,
    reason_code: reasonCode,
    reason: TAG,
    qa_hold: false,
    qty_semantics: 'base',
    lines: [{ material_id: FIX.MAT_POOL_ID, qty_base: 20 }],
  })
  returnId = mkRet.j?.data?.return_id ?? null
  returnOrderId = mkRet.j?.data?.imports?.[0]?.id ?? null
  check('[2a] Tạo phiếu trả về lập tay (mã không tem)',
    mkRet.s === 201 && Boolean(returnId && returnOrderId),
    `s=${mkRet.s} err=${JSON.stringify(mkRet.j?.error ?? '')}`)

  if (returnOrderId) {
    const sm = await api(`/wms/inbound-orders/${returnOrderId}/scan-manual`, 'POST', {
      cartons: 20, production_date: '2001-04-04', qty_semantics: 'base',
    })
    returnPoolId = sm.j?.data?.entry?.id ?? null
    const scan1 = await restAll('inbound_return_scan', `select=id,qty_base,entry_id&import_order_id=eq.${returnOrderId}`)
    const sum1 = scan1.reduce((s, r) => s + Number(r.qty_base), 0)
    check('[2b] Lưu thủ công 20 ⇒ sổ inbound_return_scan = 20',
      sm.s === 200 && Boolean(returnPoolId) && sum1 === 20,
      `s=${sm.s} sum1=${sum1} err=${JSON.stringify(sm.j?.error ?? '')}`)

    if (returnPoolId) {
      const upd = await api(`/wms/inbound-orders/${returnOrderId}/entries/${returnPoolId}`, 'PATCH', {
        cartons_imported: 15, qty_semantics: 'base',
      })
      const scan2 = await restAll('inbound_return_scan', `select=id,qty_base&import_order_id=eq.${returnOrderId}`)
      const sum2 = scan2.reduce((s, r) => s + Number(r.qty_base), 0)
      check('[2c] Sửa số 20→15 ⇒ sổ inbound_return_scan đi theo tồn = 15',
        upd.s === 200 && sum2 === 15,
        `s=${upd.s} sum2=${sum2} rows=${scan2.length}`)

      const del = await api(`/wms/inbound-orders/${returnOrderId}/entries/${returnPoolId}`, 'DELETE')
      const scan3 = await restAll('inbound_return_scan', `select=id,qty_base&import_order_id=eq.${returnOrderId}`)
      check('[2d] Xoá phần lưu thủ công ⇒ sổ inbound_return_scan còn 0 dòng',
        del.s === 200 && scan3.length === 0,
        `s=${del.s} rows=${scan3.length}`)
    }
  }

  // ─── [3] R1-03: Tìm ĐÚNG MÃ HÀNG ở Nhập kho bị too_broad khi mã có 501 pallet + checkScanQR vị trí kho khác ───
  const matCode = `GEM501${Math.floor(Math.random() * 1e4)}`
  const cMat = await api('/masterdata/materials', 'POST', {
    material_code: matCode, material_description: `${TAG} Mat 501 pallets`,
    category: 'FG01', base_unit: 'HOP', cartons_per_pallet: 40, shelf_life_days: 180,
  })
  searchMatId = cMat.j?.data?.id ?? null
  searchOrderId = randomUUID()
  await restWrite('ProductionImport', 'POST', null, [{
    id: searchOrderId, import_code: `${TAG}-ORD`, warehouse_id: FIX.WH_QR.id, warehouse_type: 'FG01',
    source_type: 'FACTORY', status: 'OPEN', import_date: '2099-12-25', material_id: searchMatId,
    notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])
  const pRows = []
  for (let i = 1; i <= 501; i++) {
    pRows.push({
      id: randomUUID(), import_order_id: searchOrderId,
      pallet_code: `010126_BV_01_A_${String(i).padStart(3, '0')}_${matCode}`,
      warehouse_id: FIX.WH_QR.id, material_id: searchMatId, location_id: null, stack_layer: 1,
      cartons_imported: 10, cartons_remaining: 10, status: 'IN_STOCK',
      import_date: '2099-12-25', notes: TAG, created_at: nowIso, updated_at: nowIso,
    })
  }
  await restWrite('InventoryEntry', 'POST', null, pRows)

  const srch = await api(`/wms/inbound-orders?search=${encodeURIComponent(matCode)}&page=1&limit=50`)
  const errCode = srch.j?.error?.code ?? null
  const errMsg = srch.j?.error?.message ?? null
  console.log(`  [MEASURE R1-03] search="${matCode}" (1 mã duy nhất, 1 phiếu, 501 pallet): HTTP=${srch.s} code=${errCode} msg=${JSON.stringify(errMsg)}`)
  check('[3a] R1-03: Tìm đúng mã hàng (khớp 1 mã · 1 phiếu · 501 pallet) vẫn ra phiếu, không bị chặn quá chung',
    srch.s === 200 && (srch.j?.data?.items ?? []).length === 1,
    `s=${srch.s} code=${errCode} msg=${errMsg}`)

  // [3b] checkScanQR với QR hợp lệ và vị trí thuộc KHO KHÁC ⇒ 400 WRONG_WAREHOUSE
  const otherLocs = await restAll('Location', `select=id,warehouse_id,location_code&warehouse_id=neq.${FIX.WH_QR.id}&is_active=is.true&limit=1`)
  if (otherLocs.length) {
    const chk = await api(`/wms/inbound-orders/${searchOrderId}/check-scan`, 'POST', {
      qr_code: `010126_${matCode}_BV_01_A_999`, location_id: otherLocs[0].id,
    })
    check('[3b] checkScanQR chặn vị trí thuộc kho khác (400 WRONG_WAREHOUSE)',
      chk.s === 400 && chk.j?.error?.code === 'WRONG_WAREHOUSE',
      `s=${chk.s} code=${chk.j?.error?.code} msg=${chk.j?.error?.message}`)
  }
} finally {
  if (printBatchId) await restWrite('PalletLabelPrint', 'DELETE', `batch_id=eq.${printBatchId}`).catch(() => {})
  if (searchOrderId) {
    await restWrite('InventoryEntry', 'DELETE', `import_order_id=eq.${searchOrderId}`).catch(() => {})
    await restWrite('ProductionImport', 'DELETE', `id=eq.${searchOrderId}`).catch(() => {})
  }
  if (searchMatId) await restWrite('Material', 'DELETE', `id=eq.${searchMatId}`).catch(() => {})
  if (returnOrderId) {
    await restWrite('inbound_return_scan', 'DELETE', `import_order_id=eq.${returnOrderId}`).catch(() => {})
    await restWrite('ProductionImport', 'DELETE', `id=eq.${returnOrderId}`).catch(() => {})
  }
  if (returnId) await restWrite('inbound_return', 'DELETE', `id=eq.${returnId}`).catch(() => {})
  if (returnPoolId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${returnPoolId}`).catch(() => {})
  const r1 = await restAll('PalletLabelPrint', `select=id&material_code=eq.${TAG}`)
  const r2 = await restAll('ProductionImport', `select=id&notes=eq.${TAG}`)
  const r3 = await restAll('InventoryEntry', `select=id&notes=eq.${TAG}`)
  const r4 = await restAll('inbound_return', `select=id&ship_to_name=eq.${TAG}`)
  check('[CLEANUP] 0 dòng GEM còn sót', r1.length === 0 && r2.length === 0 && r3.length === 0 && r4.length === 0,
    `prints=${r1.length} orders=${r2.length} entries=${r3.length} returns=${r4.length}`)
}
finish('R1-PRINT-RETURN')
