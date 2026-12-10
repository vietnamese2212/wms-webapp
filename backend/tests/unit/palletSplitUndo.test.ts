// Hoàn tác TÁCH pallet (10/12, rà Gemini ST-06) — chạy CHÍNH undoOp trên DB giả.
// Bản cũ xoá pallet con TRƯỚC rồi mới tìm gốc ⇒ gốc không còn trong kho của thao tác là tồn của con biến mất mà vẫn
// báo "đã hoàn tác"; cộng trả tự tính status đè mất LOOSE_PICKING / QUARANTINE của gốc.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { undoOp } from '../../src/controllers/wms/palletOpsController'

const OP = '33333333-3333-4333-8333-333333333333'
const ADMIN = { is_superadmin: true, warehouse_scope: 'NATIONAL', sub: 'u1', name: 'T' }
function setup(withParent: boolean) {
  h.db = fakeDb({
    PalletOperation: [{ id: OP, type: 'SPLIT', warehouse_id: 'wh1', source_codes: ['P1'], target_codes: ['P1.1'], undone_at: null }],
    InventoryEntry: [
      ...(withParent ? [{ id: 'e1', pallet_code: 'P1', warehouse_id: 'wh1', cartons_imported: 100, cartons_remaining: 60, cartons_reserved: 0, status: 'LOOSE_PICKING' }] : []),
      { id: 'e2', pallet_code: 'P1.1', warehouse_id: 'wh1', origin: 'SPLIT', parent_pallet_code: null, cartons_imported: 40, cartons_remaining: 40, cartons_reserved: 0, status: 'IN_STOCK' },
    ],
  })
  h.db.rpcHandler = (name, a) => {
    if (name !== 'outbound_adjust_entry') return null
    const e = h.db.tables.InventoryEntry.find(r => r.id === a.p_entry_id)
    if (!e) return { missing: true }
    e.cartons_remaining = Number(e.cartons_remaining) + Number(a.p_delta_remaining)   // status giữ nguyên ở DB giả
    return { ok: true }
  }
}

describe('undoOp SPLIT', () => {
  it('có gốc ⇒ con bị xoá, gốc nhận lại đủ 40 qua RPC khoá dòng, status gốc không bị đè', async () => {
    setup(true)
    const { req, res } = fakeReqRes({ params: { id: OP }, user: ADMIN })
    await undoOp(req, res)
    expect(res.statusCode).toBe(200)
    const inv = h.db.tables.InventoryEntry
    expect(inv.find(r => r.pallet_code === 'P1.1')).toBeUndefined()
    expect(inv.find(r => r.pallet_code === 'P1')).toMatchObject({ cartons_remaining: 100, status: 'LOOSE_PICKING' })
  })
  it('không thấy gốc ⇒ KHÔNG xoá con (tồn không biến mất), nhả quyền hoàn tác', async () => {
    setup(false)
    const { req, res } = fakeReqRes({ params: { id: OP }, user: ADMIN })
    await undoOp(req, res)
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
    expect(h.db.tables.InventoryEntry.find(r => r.pallet_code === 'P1.1')).toBeTruthy()
    expect(h.db.tables.PalletOperation[0].undone_at).toBeNull()
  })
})
