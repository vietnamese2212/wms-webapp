// R3-04: Kiểm lại ST-29 (commit f7728f89) — Kiểm kê pallet đã xuất hết (DEPLETED, cartons_remaining = 0).
// Kiểm tra điều kiện !STOCKTAKE_COUNTABLE || nowQty <= 0 trong stocktakeEntry đang bị bọc bên trong
// `if (expected_app_qty !== undefined && expected_app_qty !== null)` -> thiếu expected_app_qty thì lọt qua và gắn cờ lên pallet đã xuất hết.
import { login, api, check, finish, restAll, restWrite, FIX } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── R3-04: KIỂM KÊ PALLET ĐÃ XUẤT HẾT KHI KHÔNG GỬI expected_app_qty (ST-29) ──')
await login()

const TAG = `GEMR3K${Math.floor(Math.random() * 1e5)}`
const nowIso = new Date().toISOString()
const whId = FIX.WH_QR.id
const entryIds = []

try {
  const [mat] = await restAll('Material', 'select=id,material_code&is_active=eq.true&limit=1')
  const [loc] = await restAll('Location', `select=id,location_code&warehouse_id=eq.${whId}&is_active=eq.true&kind=eq.STORAGE&limit=1`)
  if (!mat || !loc) throw new Error('Thiếu fixture Material/Location')

  const eId = randomUUID()
  await restWrite('InventoryEntry', 'POST', '', [{
    id: eId, material_id: mat.id, pallet_code: `${TAG}_DEP`, warehouse_id: whId, location_id: loc.id,
    status: 'DEPLETED', cartons_imported: 10, cartons_remaining: 0, cartons_reserved: 0,
    import_date: nowIso.slice(0, 10), stack_layer: 1, notes: TAG, created_at: nowIso, updated_at: nowIso,
  }])
  entryIds.push(eId)

  // [1] Đối chứng: CÓ gửi expected_app_qty -> ST-29 chặn 409 STOCK_CHANGED
  const rWith = await api(`/wms/inventory/${eId}/stocktake`, 'POST', {
    physical_count: 5, expected_app_qty: 10, qty_semantics: 'base',
  })
  check('[1] Đối chứng: có expected_app_qty trên pallet DEPLETED => 409 STOCK_CHANGED',
    rWith.s === 409 && rWith.j?.error?.code === 'STOCK_CHANGED',
    `s=${rWith.s} code=${rWith.j?.error?.code}`)

  // [2] Không gửi expected_app_qty (trường optional) trên chính pallet DEPLETED (remaining = 0)
  const rNo = await api(`/wms/inventory/${eId}/stocktake`, 'POST', {
    physical_count: 5, qty_semantics: 'base',
  })
  const [dbEnt] = await restAll('InventoryEntry', `select=id,status,cartons_remaining,stocktake_flagged,stocktake_flag_note&id=eq.${eId}`)
  const dbLogs = await restAll('StocktakeLog', `select=id,entry_id,app_qty,physical_qty,is_flagged&entry_id=eq.${eId}`)
  console.log('[2] POST stocktake không gửi expected_app_qty:', { s: rNo.s, dbEnt, logsCount: dbLogs.length })
  check('[2] Không gửi expected_app_qty trên pallet DEPLETED: kỳ vọng chặn 409, thực tế đo được',
    rNo.s === 409 && dbLogs.length === 0 && !dbEnt?.stocktake_flagged,
    `THỰC TẾ: http=${rNo.s}, stocktake_flagged=${dbEnt?.stocktake_flagged}, note="${dbEnt?.stocktake_flag_note}", StocktakeLog=${dbLogs.length} dòng`)
} finally {
  for (const id of entryIds) {
    await restWrite('StocktakeLog', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
    await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  }
  const leftE = await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}*`)
  const leftL = entryIds.length ? await restAll('StocktakeLog', `select=id&entry_id=in.(${entryIds.join(',')})`) : []
  check('[9] Dọn sạch dữ liệu GEM 0 sót', leftE.length === 0 && leftL.length === 0, `entries=${leftE.length} logs=${leftL.length}`)
}
finish('R3-STOCKTAKE-GUARD')
