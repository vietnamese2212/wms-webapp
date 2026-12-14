// Tồn kho — rà Gemini nhóm 1 (14/12). Chạy CHÍNH controller trên DB giả.
//  · ST-26: "Chuyển mã hàng" hàng loạt không gác loại kho của mã ĐÍCH, đổi mã pallet đang giữ cho xuất / nhặt lẻ,
//    và để số gốc lẻ trên mã có thùng.
//  · ST-24: điều chỉnh tồn rơi về vòng CAS cũ trên MỌI lỗi RPC — đường đó không có chốt "không hạ dưới phần đang giữ".
import { describe, it, expect, vi } from 'vitest'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { bulkTransferMaterial, adjustInventory } from '../../src/controllers/wms/inventoryController'

const FG01 = { is_superadmin: false, warehouse_scope: 'WAREHOUSE', warehouse_ids: ['wh1'], allowed_categories: ['FG01'], sub: 'u2', name: 'K' }
const ADMIN = { is_superadmin: true, warehouse_scope: 'NATIONAL', sub: 'u1', name: 'T' }
const M_OLD = { id: 'm1', material_code: '100000001', category: 'FG01', base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 12 }
const M_FG02 = { id: 'm2', material_code: '510000177', category: 'FG02', base_unit: 'HOP', entry_unit: null, units_per_carton: null }
const M_CAR = { id: 'm3', material_code: '100000002', category: 'FG01', base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 12 }
const M_KG = { id: 'm4', material_code: '100000003', category: 'FG01', base_unit: 'KG', entry_unit: null, units_per_carton: null }

function ent(id: string, o: Record<string, unknown> = {}) {
  return { id, pallet_code: 'P-' + id, warehouse_id: 'wh1', location: { warehouse_id: 'wh1' }, material_id: 'm1',
    material: { category: 'FG01' }, status: 'IN_STOCK', cartons_imported: 24, cartons_remaining: 24, cartons_reserved: 0, ...o }
}
async function transfer(rows: Record<string, unknown>[], material_id: string, user: Record<string, unknown> = FG01) {
  h.db = fakeDb({ Material: [M_OLD, M_FG02, M_CAR, M_KG], InventoryEntry: rows })
  const { req, res } = fakeReqRes({ body: { ids: rows.map(r => r.id), material_id }, user })
  await bulkTransferMaterial(req, res)
  return res
}
const matOf = (id: string) => h.db.tables.InventoryEntry.find(r => r.id === id)?.material_id

describe('bulkTransferMaterial (ST-26)', () => {
  it('mã đích thuộc loại kho ngoài phạm vi ⇒ 403, pallet giữ mã cũ', async () => {
    const res = await transfer([ent('e1')], 'm2')
    expect(res.statusCode).toBe(403)
    expect(matOf('e1')).toBe('m1')
  })
  it('pallet đang nhặt lẻ hoặc đang giữ cho xuất ⇒ 409, không đổi mã pallet nào trong lô', async () => {
    let res = await transfer([ent('e1'), ent('e2', { status: 'LOOSE_PICKING' })], 'm3')
    expect(res.statusCode).toBe(409)
    expect(matOf('e1')).toBe('m1')
    res = await transfer([ent('e1', { cartons_reserved: 4 })], 'm3')
    expect(res.statusCode).toBe(409)
    expect(matOf('e1')).toBe('m1')
  })
  it('số gốc lẻ sang mã có thùng ⇒ 422; sang mã đo (KG) thì được', async () => {
    let res = await transfer([ent('e1', { material_id: 'm4', cartons_imported: 12.5, cartons_remaining: 12.5 })], 'm3')
    expect(res.statusCode).toBe(422)
    expect(matOf('e1')).toBe('m4')
    res = await transfer([ent('e1', { cartons_imported: 12.5, cartons_remaining: 12.5 })], 'm4')
    expect(res.statusCode).toBe(200)
    expect(matOf('e1')).toBe('m4')
  })
  it('pallet có hàng bị chặn của Sản xuất (inventory_block còn mở) ⇒ 409, không đổi mã', async () => {
    h.db = fakeDb({ Material: [M_OLD, M_FG02, M_CAR, M_KG], InventoryEntry: [ent('e1')],
      inventory_block: [{ id: 'b1', entry_id: 'e1', qty: 5, qty_written_off: 2, qty_released: 0 }] })
    const { req, res } = fakeReqRes({ body: { ids: ['e1'], material_id: 'm3' }, user: FG01 })
    await bulkTransferMaterial(req, res)
    expect(res.statusCode).toBe(409)
    expect(matOf('e1')).toBe('m1')
  })
  it('hợp lệ ⇒ 200 và đổi mã', async () => {
    const res = await transfer([ent('e1'), ent('e2')], 'm3')
    expect(res.statusCode).toBe(200)
    expect([matOf('e1'), matOf('e2')]).toEqual(['m3', 'm3'])
  })
})

describe('adjustInventory khi RPC lỗi (ST-24)', () => {
  async function adjust(rpcError: { code: string; message: string }) {
    h.db = fakeDb({ InventoryEntry: [ent('e1', { status: 'LOOSE_PICKING', cartons_reserved: 20, material: M_OLD })] })
    h.db.rpcHandler = () => ({ __error: rpcError })
    const { req, res } = fakeReqRes({ params: { id: 'e1' }, body: { adjustment: -12, qty_semantics: 'base' }, user: ADMIN })
    await adjustInventory(req, res)
    return res
  }
  it('lỗi lúc chạy (timeout) ⇒ báo lỗi, KHÔNG tự trừ tồn qua đường cũ (sẽ hạ dưới phần đang giữ)', async () => {
    const res = await adjust({ code: '57014', message: 'canceling statement due to statement timeout' })
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
    expect(h.db.tables.InventoryEntry[0].cartons_remaining).toBe(24)
    expect(h.db.writes.filter(w => w.table === 'InventoryEntry')).toHaveLength(0)
  })
  it('hàm chưa có trên DB ⇒ 503 NOT_READY, không ghi', async () => {
    const res = await adjust({ code: 'PGRST202', message: 'Could not find the function public.adjust_inventory_atomic' })
    expect(res.statusCode).toBe(503)
    expect(h.db.tables.InventoryEntry[0].cartons_remaining).toBe(24)
  })
})
