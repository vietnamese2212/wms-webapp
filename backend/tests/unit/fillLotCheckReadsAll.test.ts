// ST-C06 (15/12): `withLotCheck` (Fill — dựng gợi ý pallet + trừ việc nạp lẻ) đọc hai tập "đang treo" của kho:
// dòng FillTask PENDING (pallet đã ghim thì không gợi ý lần hai) và việc LOOSE_FEED của ngày (đã có người lo).
// Bản cũ đọc trần, PostgREST cắt ngầm 1.000 dòng ⇒ kho > 1.000 dòng treo thì pallet đã ghim lọt lại vào gợi ý và
// việc nạp lẻ bị đếm thiếu. DB giả cắt đúng 1.000 dòng / phản hồi như Supabase.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

type Db = ReturnType<typeof import('../helpers/fakeDb').fakeDb>
const h = vi.hoisted(() => ({ db: null as unknown as Db }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { fillDemandOf } from '../../src/controllers/wms/fillController'

const WH = 'W1', DAY = '2026-12-16', OTHER = '2026-12-20'
const pallet = (id: string, expiry: string) => ({
  id, pallet_code: id, material_id: 'M1', location_id: 'L-RSV', status: 'IN_STOCK',
  cartons_remaining: 50, cartons_imported: 50, cartons_reserved: 0,
  production_date: '2026-06-01', import_date: '2026-06-02', expiry_date: expiry, shelf_life_days: 365,
  ncc_id: null, qa_status_id: null,
  location: { location_code: 'RSV-01', warehouse_id: WH, is_pick_face: false },
  'location.warehouse_id': WH,                       // DB giả lọc khoá có dấu chấm như một cột phẳng
})

beforeEach(() => {
  // 1.200 dòng treo của mã khác / ngày khác đứng TRƯỚC dòng đã ghim pallet P1 ⇒ đọc trần chỉ thấy 1.000 dòng đầu
  const decoyTasks = Array.from({ length: 1200 }, (_, i) => ({
    id: 'ft' + String(i).padStart(5, '0'), warehouse_id: WH, status: 'PENDING', entry_id: 'X' + i, material_id: 'MX',
    target_date: OTHER, required_date: null, qty_base: 10, qty_done_base: 0, created_by: 'Người',
  }))
  const pinned = { id: 'ft99999', warehouse_id: WH, status: 'PENDING', entry_id: 'P1', material_id: 'M1',
    target_date: OTHER, required_date: null, qty_base: 50, qty_done_base: 0, created_by: 'Người' }
  const feedDecoys = Array.from({ length: 1200 }, (_, i) => ({
    id: 'wt' + String(i).padStart(5, '0'), warehouse_id: WH, kind: 'LOOSE_FEED', status: 'PENDING', moved_at: null,
    material_id: 'MX', qty_base: 5, 'gdo.delivery_date': DAY,
  }))
  const feedM1 = { id: 'wt99999', warehouse_id: WH, kind: 'LOOSE_FEED', status: 'PENDING', moved_at: null,
    material_id: 'M1', qty_base: 30, 'gdo.delivery_date': DAY }
  h.db = fakeDb({
    InventoryEntry: [pallet('P1', '2027-01-01'), pallet('P2', '2027-06-01'), pallet('P3', '2027-09-01')],
    Material: [{ id: 'M1', category: null, shelf_life_days: 365, supplier_shelf_life_overrides: null }],
    FillTask: [...decoyTasks, pinned],
    wms_tasks: [...feedDecoys, feedM1],
  })
  h.db.rpcHandler = (name) => name === 'fill_demand' ? {
    pick_face_locations: 1, excluded: [],
    rows: [{ material_id: 'M1', material_code: 'M1', demand_base: 100, pick_face_base: 0, pick_face_pallets: 0,
      pending_base: 0, pending_n: 0, short_base: 100 }],
  } : null
})

describe('Fill — withLotCheck đọc đủ tập đang treo của kho (> 1.000 dòng)', () => {
  it('pallet đã ghim ở dòng treo thứ 1.201 không được gợi ý lần hai', async () => {
    const out = await fillDemandOf(WH, DAY)
    const sug = (out.rows[0].suggestions ?? []).map(s => s.entry_id)
    expect(sug).not.toContain('P1')
    expect(sug).toContain('P2')
  })
  it('việc nạp lẻ của ngày nằm sau 1.000 dòng vẫn được trừ khỏi phần thiếu', async () => {
    const out = await fillDemandOf(WH, DAY)
    expect(out.rows[0].feed_pending_base).toBe(30)
    expect(out.rows[0].short_base).toBe(70)
  })
})
