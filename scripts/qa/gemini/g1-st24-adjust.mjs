// ST-24: adjustInventory fallback khi RPC adjust_inventory_atomic gặp lỗi (vd FK actor_id)
// Kiểm chứng:
// [1] employee_id là UUID không tồn tại trong Employee -> RPC lỗi 23503 -> rơi vào nhánh CAS cũ ->
//     cập nhật InventoryEntry thành công (200), mất hoàn toàn dòng InventoryAdjustmentLog (nuốt logErr),
//     và tính sai status (PARTIAL thay vì LOOSE_PICKING khi cartons_reserved > 0).
// [2] Kiểm chứng thêm: với employee_id hợp lệ, chốt RESERVED vẫn hoạt động (409 RESERVED).
import { login, api, check, finish, restAll, restWrite, FIX, resolveFixtures } from '../lib.mjs'
import { randomUUID } from 'crypto'

await login()
await resolveFixtures()

const TAG = `GEM-ST24-${Math.floor(Math.random() * 1e6)}`
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const nowIso = new Date().toISOString()
const fakeEmpId = '00000000-0000-4000-8000-000000000099'
const seeded = []

try {
  const id1 = randomUUID()
  await restWrite('InventoryEntry', 'POST', null, [{
    id: id1,
    material_id: FIX.MAT_POOL_ID,
    pallet_code: TAG,
    warehouse_id: FIX.WH_QTY.id,
    location_id: null,
    stack_layer: 1,
    cartons_imported: 10,
    cartons_remaining: 10,
    cartons_reserved: 4,
    status: 'PARTIAL',
    import_date: vnToday,
    production_date: '2001-01-03',
    notes: TAG,
    created_at: nowIso,
    updated_at: nowIso,
  }])
  seeded.push(id1)

  // [1] Gửi employee_id UUID không tồn tại + adjustment = -2 (v_new=8 >= v_reserved=4)
  // Nếu RPC chạy đúng không fallback thì phải trả lỗi (không được ghi tồn mà mất log).
  const r1 = await api(`/wms/inventory/${id1}/adjust`, 'PATCH', {
    adjustment: -2,
    employee_id: fakeEmpId,
    note: TAG,
    qty_semantics: 'base',
  })
  const [eAfter] = await restAll('InventoryEntry', `select=id,cartons_remaining,cartons_reserved,status,adjustment_qty&id=eq.${id1}`)
  const logs = await restAll('InventoryAdjustmentLog', `select=id,delta,actor_id&entry_id=eq.${id1}`)
  console.log('ST24 [1] HTTP:', r1.s, 'entry:', JSON.stringify(eAfter), 'logs:', logs.length)

  check('[1] Tái hiện fallback: trả 200, tồn đổi 10->8, mất 100% AdjustmentLog, status=PARTIAL (sai với inventory_entry_status=LOOSE_PICKING)',
    r1.s === 200 && Number(eAfter?.cartons_remaining) === 8 && logs.length === 0 && eAfter?.status === 'PARTIAL',
    `http=${r1.s} rem=${eAfter?.cartons_remaining} status=${eAfter?.status} logs=${logs.length}`)

  // [2] Thử hạ xuống dưới cartons_reserved (8 - 6 = 2 < 4) với fakeEmpId: RPC trả 'RESERVED' trước khi insert log nên vẫn bị chặn
  const r2 = await api(`/wms/inventory/${id1}/adjust`, 'PATCH', {
    adjustment: -6,
    employee_id: fakeEmpId,
    note: TAG,
    qty_semantics: 'base',
  })
  console.log('ST24 [2] HTTP:', r2.s, JSON.stringify(r2.j?.error ?? r2.j?.data?.entry?.cartons_remaining))
  check('[2] Hạ dưới reserved khi RPC chỉ trả RESERVED (không lỗi PG) vẫn chặn 409',
    r2.s === 409 && r2.j?.error?.code === 'RESERVED',
    `http=${r2.s} code=${r2.j?.error?.code}`)
} finally {
  for (const id of seeded) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
  for (const id of seeded) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  const left = seeded.length ? await restAll('InventoryEntry', `select=id&id=in.(${seeded.join(',')})`) : []
  check('[9] Dọn GEM-ST24 0 sót', left.length === 0, `còn ${left.length}`)
}
finish('GEM-ST24')
