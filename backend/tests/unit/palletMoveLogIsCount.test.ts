// Sổ chuyển vị trí ≠ lượt kiểm kê (10/12, rà Gemini ST-08). Dòng "chỉ chuyển chỗ" phải mang is_count = false để
// cycle_count_info (Luân phiên ABC) và Lịch sử kiểm không coi một cú "✓ Xong" là đã kiểm mã hàng.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { logPalletMoves } from '../../src/services/palletMoveLog'

const base = { moved: [{ entry_id: 'e1', from_location_id: 'L1', pallet_code: 'P1', material_id: 'm1' }], to_location_id: 'L2',
  actor_id: null, actor_name: 'T', note: 'Hạ xuống kho lẻ — ✓ Xong ở Việc cần làm', where: 'test' }

describe('logPalletMoves is_count', () => {
  it('chuyển chỗ không quét tem ⇒ is_count = false', async () => {
    h.db = fakeDb({ Location: [{ id: 'L2', location_code: 'B-01', warehouse_id: 'wh1', categories: ['TP'] }], StocktakeLog: [] })
    expect(await logPalletMoves(base)).toBe(1)
    expect(h.db.tables.StocktakeLog[0]).toMatchObject({ is_count: false, physical_qty: null, location_changed_to: 'L2' })
  })
  it('quét tem để kiểm (mark_stocktake) ⇒ is_count = true', async () => {
    h.db = fakeDb({ Location: [{ id: 'L2', location_code: 'B-01', warehouse_id: 'wh1', categories: ['TP'] }], StocktakeLog: [], InventoryEntry: [{ id: 'e1' }] })
    await logPalletMoves({ ...base, mark_stocktake: true })
    expect(h.db.tables.StocktakeLog[0]).toMatchObject({ is_count: true })
  })
})

// ST-43 (rà Gemini 10/12, sửa 15/12): caller gửi sẵn mã tem nhưng thiếu số lượng / mã hàng / đơn vị (Dồn pallet, Tối ưu vị trí,
// Xuất kho, Fill) ⇒ hàm vẫn phải tra bù. Bản cũ chỉ tra khi thiếu mã tem ⇒ sổ ghi SL 0, mã hàng trống.
describe('logPalletMoves bù cột mô tả', () => {
  it('có mã tem mà thiếu SL / mã hàng ⇒ tra InventoryEntry + Material', async () => {
    h.db = fakeDb({
      Location: [{ id: 'L2', location_code: 'B-01', warehouse_id: 'wh1', categories: ['TP'] }], StocktakeLog: [],
      InventoryEntry: [{ id: 'e1', pallet_code: 'P1', material_id: 'm1', cartons_remaining: 12,
        material: { material_code: 'M-01', short_name: 'Sữa', base_unit: 'EA', entry_unit: 'CS', units_per_carton: 24 } }],
    })
    await logPalletMoves({ ...base, moved: [{ entry_id: 'e1', from_location_id: 'L1', pallet_code: 'P1' }] })
    expect(h.db.tables.StocktakeLog[0]).toMatchObject({ pallet_code: 'P1', app_qty: 12, material_id: 'm1', material_code: 'M-01', base_unit: 'EA', entry_unit: 'CS' })
  })
  it('caller gửi đủ ⇒ giữ số của caller (không ghi đè bằng ảnh chụp)', async () => {
    h.db = fakeDb({ Location: [{ id: 'L2', location_code: 'B-01', warehouse_id: 'wh1', categories: ['TP'] }], StocktakeLog: [],
      InventoryEntry: [{ id: 'e1', pallet_code: 'P1', material_id: 'm1', cartons_remaining: 99, material: { material_code: 'X' } }] })
    await logPalletMoves({ ...base, moved: [{ entry_id: 'e1', from_location_id: 'L1', pallet_code: 'P1', material_id: 'm1',
      material_code: 'M-01', base_unit: 'EA', app_qty: 7 }] })
    expect(h.db.tables.StocktakeLog[0]).toMatchObject({ app_qty: 7, material_code: 'M-01' })
  })
})
