// Nhóm 1 (d474c9fd): Nhập kho — tìm kiếm SEARCH_CAP, phân trang phiếu chung, kiểm vị trí đúng kho, dọn đầu phiếu chung, xoá nhiều không xoá pool
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures } from '../lib.mjs'
import { randomUUID } from 'crypto'

await login()
await resolveFixtures()

const TAG = `GEM-INB-${Math.floor(Math.random() * 1e6)}`
const createdOrderIds = []
const createdReceiptIds = []
const createdEntryIds = []

try {
  // [2] R1-04: Phiếu chung dài hơn cỡ trang (12 dòng, limit=5) ⇒ trang 2 rỗng (0 dòng) dù total=14 và trang 3 có 2 dòng
  const mats = await restAll('Material', 'select=id,material_code,category&is_active=eq.true&category=eq.FG01&limit=15')
  const rcptId = randomUUID()
  const nowIso = new Date().toISOString()
  await restWrite('inbound_receipts', 'POST', null, [{
    id: rcptId, receipt_code: `${TAG}-PN`, doc_no: TAG, source_type: 'FACTORY',
    warehouse_id: FIX.WH_QR.id, created_at: nowIso, updated_at: nowIso,
  }])
  createdReceiptIds.push(rcptId)
  const seedOrders = []
  for (let i = 0; i < 12; i++) {
    const id = randomUUID()
    createdOrderIds.push(id)
    seedOrders.push({
      id, import_code: `${TAG}-G${String(i + 1).padStart(2, '0')}`,
      warehouse_id: FIX.WH_QR.id, warehouse_type: 'FG01', source_type: 'FACTORY',
      status: 'OPEN', import_date: '2099-12-30', material_id: mats[i % mats.length].id,
      receipt_group: rcptId, notes: TAG, created_at: nowIso, updated_at: nowIso,
    })
  }
  for (let i = 0; i < 2; i++) {
    const id = randomUUID()
    createdOrderIds.push(id)
    seedOrders.push({
      id, import_code: `${TAG}-S${i + 1}`,
      warehouse_id: FIX.WH_QR.id, warehouse_type: 'FG01', source_type: 'FACTORY',
      status: 'OPEN', import_date: '2099-12-29', material_id: mats[i % mats.length].id,
      receipt_group: null, notes: TAG, created_at: nowIso, updated_at: nowIso,
    })
  }
  await restWrite('ProductionImport', 'POST', null, seedOrders)

  const qBase = `/wms/inbound-orders?warehouse_id=${FIX.WH_QR.id}&date_from=2099-12-29&date_to=2099-12-30&limit=5`
  const [p1, p2, p3] = await Promise.all([
    api(`${qBase}&page=1`), api(`${qBase}&page=2`), api(`${qBase}&page=3`),
  ])
  const n1 = (p1.j?.data?.items ?? []).length
  const n2 = (p2.j?.data?.items ?? []).length
  const n3 = (p3.j?.data?.items ?? []).length
  const tot = p1.j?.data?.total
  console.log(`  [MEASURE R1-04] limit=5, phiếu chung 12 dòng + 2 dòng lẻ (total=${tot}): page1=${n1}, page2=${n2}, page3=${n3}`)
  check('[2] R1-04: phiếu chung 12 dòng, cỡ trang 5 ⇒ trang 1 trọn phiếu, trang 2 là phần còn lại, không trang rỗng xen giữa',
    p1.s === 200 && p2.s === 200 && p3.s === 200 && tot === 14 && n1 === 12 && n2 === 2 && n3 === 0 && p1.j?.data?.total_pages === 2,
    `tot=${tot} p1=${n1} p2=${n2} p3=${n3}`)

  // [3] Kiểm bản sửa checkScanQR: vị trí thuộc KHO KHÁC ⇒ 400 WRONG_WAREHOUSE
  const otherLocs = await restAll('Location', `select=id,warehouse_id,location_code&warehouse_id=neq.${FIX.WH_QR.id}&is_active=is.true&limit=1`)
  if (otherLocs.length) {
    const testOrderId = seedOrders[0].id
    const matCode = mats[0].material_code
    const qr = `010126_${matCode}_C1_M1_1_B`
    const chk = await api(`/wms/inbound-orders/${testOrderId}/check-scan`, 'POST', {
      qr_code: qr, location_id: otherLocs[0].id,
    })
    check('[3] checkScanQR chặn vị trí thuộc kho khác (400 WRONG_WAREHOUSE)',
      chk.s === 400 && chk.j?.error?.code === 'WRONG_WAREHOUSE',
      `s=${chk.s} code=${chk.j?.error?.code} msg=${chk.j?.error?.message}`)
  }

  // [4] Kiểm bản sửa cancelOrder: huỷ dòng cuối của phiếu chung ⇒ tự xoá đầu phiếu inbound_receipts
  const rcpt2Id = randomUUID()
  const ordLastId = randomUUID()
  createdReceiptIds.push(rcpt2Id)
  createdOrderIds.push(ordLastId)
  await restWrite('inbound_receipts', 'POST', null, [{
    id: rcpt2Id, receipt_code: `${TAG}-PN2`, doc_no: TAG, source_type: 'FACTORY',
    warehouse_id: FIX.WH_QR.id, created_at: nowIso, updated_at: nowIso,
  }])
  await restWrite('ProductionImport', 'POST', null, [{
    id: ordLastId, import_code: `${TAG}-LAST`, warehouse_id: FIX.WH_QR.id, warehouse_type: 'FG01',
    source_type: 'FACTORY', status: 'OPEN', import_date: '2099-12-28', material_id: mats[0].id,
    receipt_group: rcpt2Id, notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])
  const canLast = await api(`/wms/inbound-orders/${ordLastId}/cancel`, 'POST', {})
  const remHead = await restAll('inbound_receipts', `select=id&id=eq.${rcpt2Id}`)
  check('[4] cancelOrder dòng cuối phiếu chung tự xoá đầu phiếu inbound_receipts',
    canLast.s === 200 && remHead.length === 0,
    `s=${canLast.s} remHead=${remHead.length}`)

  // [5] Kiểm bản sửa removeEntries: xoá nhiều chứa posm_entry_id chung ⇒ rút phần phiếu (không xoá dòng pool khi phiếu khác còn góp)
  const poolId = randomUUID()
  const pOrd1 = randomUUID()
  const pOrd2 = randomUUID()
  createdEntryIds.push(poolId)
  createdOrderIds.push(pOrd1, pOrd2)
  await restWrite('ProductionImport', 'POST', null, [
    { id: pOrd1, import_code: `${TAG}-P1`, warehouse_id: FIX.WH_QTY.id, warehouse_type: 'FG01', source_type: 'FACTORY', status: 'OPEN', import_date: '2099-12-27', material_id: FIX.MAT_POOL_ID, notes: TAG, created_at: nowIso, updated_at: nowIso },
    { id: pOrd2, import_code: `${TAG}-P2`, warehouse_id: FIX.WH_QTY.id, warehouse_type: 'FG01', source_type: 'FACTORY', status: 'OPEN', import_date: '2099-12-27', material_id: FIX.MAT_POOL_ID, notes: TAG, created_at: nowIso, updated_at: nowIso },
  ])
  await restWrite('InventoryEntry', 'POST', null, [{
    id: poolId, import_order_id: pOrd1, pallet_code: FIX.MAT_POOL, warehouse_id: FIX.WH_QTY.id,
    material_id: FIX.MAT_POOL_ID, location_id: null, stack_layer: 1,
    cartons_imported: 30, cartons_remaining: 30, status: 'IN_STOCK',
    production_date: '2001-03-03', import_date: '2099-12-27', notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])
  await restWrite('ProductionImport', 'PATCH', `id=eq.${pOrd1}`, { posm_entry_id: poolId, posm_cartons: 10 })
  await restWrite('ProductionImport', 'PATCH', `id=eq.${pOrd2}`, { posm_entry_id: poolId, posm_cartons: 20 })
  const bulkDel = await api(`/wms/inbound-orders/${pOrd1}/entries`, 'DELETE', { entry_ids: [poolId] })
  const [poolAfter] = await restAll('InventoryEntry', `select=id,cartons_imported,cartons_remaining&id=eq.${poolId}`)
  check('[5] removeEntries với posm_entry_id chỉ rút phần phiếu 1 (30→20), không xoá dòng tồn chung',
    bulkDel.s === 200 && Boolean(poolAfter) && Number(poolAfter.cartons_remaining) === 20,
    `s=${bulkDel.s} poolAfter=${JSON.stringify(poolAfter)}`)
} finally {
  for (const id of createdEntryIds) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of createdOrderIds) await restWrite('ProductionImport', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of createdReceiptIds) await restWrite('inbound_receipts', 'DELETE', `id=eq.${id}`).catch(() => {})
  const r1 = await restAll('ProductionImport', `select=id&notes=eq.${TAG}`)
  const r2 = await restAll('inbound_receipts', `select=id&doc_no=eq.${TAG}`)
  const r3 = await restAll('InventoryEntry', `select=id&notes=eq.${TAG}`)
  check('[CLEANUP] 0 dòng GEM còn sót', r1.length === 0 && r2.length === 0 && r3.length === 0,
    `orders=${r1.length} rcpts=${r2.length} entries=${r3.length}`)
}
finish('R1-INBOUND-PAGE')
