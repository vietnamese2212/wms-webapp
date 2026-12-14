// G4 — IN-06: Sửa số lượng pallet trên phiếu Hàng trả về không đồng bộ inbound_return_scan
import { login, api, check, finish, FIX, resolveFixtures, restAll, restWrite } from '../lib.mjs'

const TAG = 'GEMIN06'
await login()
await resolveFixtures()

let returnId = null
let importOrderId = null
let entryId = null

try {
  // Tìm 1 lý do trả không bắt buộc recall_id và 1 vị trí ở kho WH_QR
  const reasons = await restAll('LookupValue', 'select=value,meta&type=eq.return_reason')
  const reason = reasons.find(r => !r.meta?.requires_recall) ?? reasons[0]
  const [loc] = await restAll('Location', `select=id&warehouse_id=eq.${FIX.WH_QR.id}&is_active=eq.true&limit=1`)
  check('[0] Có lý do trả và vị trí kho', !!(reason?.value && loc?.id), `reason=${reason?.value} loc=${loc?.id}`)

  // 1. Tạo phiếu Hàng trả về tự do (không theo chuyến)
  const cr = await api('/wms/inbound-returns', 'POST', {
    qty_semantics: 'base',
    warehouse_id: FIX.WH_QR.id,
    ship_to_name: `${TAG} NPP`,
    reason_code: reason.value,
    reason: TAG,
    qa_hold: false,
    lines: [{ material_id: FIX.MAT_QR_ID, qty_base: 10 }],
  })
  returnId = cr.j?.data?.return?.id ?? cr.j?.data?.id ?? null
  importOrderId = cr.j?.data?.orders?.[0]?.id ?? cr.j?.data?.import_order_id ?? null
  if (returnId && !importOrderId) {
    const imps = await restAll('ProductionImport', `select=id&return_id=eq.${returnId}`)
    importOrderId = imps[0]?.id ?? null
  }
  check('[1] Tạo phiếu Hàng trả về thành công', (cr.s === 200 || cr.s === 201) && !!returnId && !!importOrderId,
    `http=${cr.s} ret=${returnId} imp=${importOrderId} err=${JSON.stringify(cr.j?.error ?? '')}`)

  // 2. Nhận 10 đơn vị qua return-loose (tạo InventoryEntry + ghi inbound_return_scan)
  const rl = await api(`/wms/inbound-orders/${importOrderId}/return-loose`, 'POST', {
    qty_semantics: 'base',
    source_pallet_code: `${TAG}_SRC01`,
    qty_base: 10,
    location_id: loc.id,
    production_date: '2026-12-01',
    putaway_override_reason: TAG,
  })
  entryId = rl.j?.data?.entry_id ?? null
  const [scanBefore] = entryId ? await restAll('inbound_return_scan', `select=id,qty_base,entry_id&entry_id=eq.${entryId}`) : [null]
  check('[2] Nhận hàng trả về 10 đơn vị ghi đủ InventoryEntry + inbound_return_scan',
    rl.s === 201 && !!entryId && Number(scanBefore?.qty_base) === 10,
    `http=${rl.s} entry=${entryId} scanQty=${scanBefore?.qty_base} err=${JSON.stringify(rl.j?.error ?? '')}`)

  // 3. Sửa số lượng pallet từ 10 -> 4 qua PATCH /wms/inbound-orders/:id/entries/:entryId
  const up = await api(`/wms/inbound-orders/${importOrderId}/entries/${entryId}`, 'PATCH', {
    qty_semantics: 'base',
    cartons_imported: 4,
  })
  const [entryAfter] = await restAll('InventoryEntry', `select=id,cartons_imported,cartons_remaining&id=eq.${entryId}`)
  const [scanAfter] = await restAll('inbound_return_scan', `select=id,qty_base&entry_id=eq.${entryId}`)
  const byOrd = await api(`/wms/inbound-returns/by-order/${importOrderId}`)
  const reportedScans = byOrd.j?.data?.scans ?? []
  const reportedSum = reportedScans.reduce((s, x) => s + Number(x.qty_base ?? 0), 0)

  console.log(`MEASURE IN-06: patch_http=${up.s} entry_imported=${entryAfter?.cartons_imported} entry_remaining=${entryAfter?.cartons_remaining} return_scan_qty=${scanAfter?.qty_base} api_by_order_sum=${reportedSum}`)
  check('[3] Tái hiện IN-06: InventoryEntry đã sửa xuống 4 nhưng inbound_return_scan vẫn là 10 (lệch 6)',
    up.s === 200 && Number(entryAfter?.cartons_imported) === 4 && Number(scanAfter?.qty_base) === 10,
    `http=${up.s} entry=${entryAfter?.cartons_imported} scan=${scanAfter?.qty_base} apiSum=${reportedSum}`)
} finally {
  if (entryId) await restWrite('InventoryEntry', 'DELETE', `id=eq.${entryId}`).catch(() => {})
  if (importOrderId) await restWrite('ProductionImport', 'DELETE', `id=eq.${importOrderId}`).catch(() => {})
  if (returnId) {
    await restWrite('inbound_return_scan', 'DELETE', `return_id=eq.${returnId}`).catch(() => {})
    await restWrite('inbound_return_line', 'DELETE', `return_id=eq.${returnId}`).catch(() => {})
    await restWrite('inbound_return', 'DELETE', `id=eq.${returnId}`).catch(() => {})
  }
  const leftE = entryId ? await restAll('InventoryEntry', `select=id&id=eq.${entryId}`) : []
  const leftS = returnId ? await restAll('inbound_return_scan', `select=id&return_id=eq.${returnId}`) : []
  const leftR = returnId ? await restAll('inbound_return', `select=id&id=eq.${returnId}`) : []
  check('[9] Dọn dữ liệu GEMIN06 0 sót', leftE.length === 0 && leftS.length === 0 && leftR.length === 0,
    `entry=${leftE.length} scan=${leftS.length} ret=${leftR.length}`)
}
finish('G4-IN06')
