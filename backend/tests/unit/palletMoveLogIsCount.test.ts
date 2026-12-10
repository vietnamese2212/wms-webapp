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
