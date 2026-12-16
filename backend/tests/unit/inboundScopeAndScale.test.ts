// Rà Gemini 10/12 — Nhập kho: phạm vi loại kho + cỡ lớn, chạy CHÍNH controller trên DB giả (trần 1.000 dòng, .in() > 300 ⇒ 414).
//  · Lọc ?material_category ngoài phạm vi làm SQL bỏ qua phạm vi loại kho ⇒ người chỉ được giao FG01 xem được phiếu RM01.
//  · Cửa ghi theo id phiếu chỉ kiểm KHO, không kiểm LOẠI KHO (chỉ màn chi tiết kiểm).
//  · Quét thử (preview) không kiểm phạm vi; quét thật + quét thử không kiểm vị trí có thuộc kho của phiếu.
//  · Phiếu > 1.000 pallet: màn chi tiết chỉ hiện 1.000. Gỡ vài trăm pallet một lần: URL quá dài ⇒ báo oan "Không tìm thấy pallet".
import { describe, it, expect, vi } from 'vitest'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const U1 = '11111111-1111-4111-8111-111111111111'
const FG_ONLY = { id: 'u1', sub: U1, name: 'Thủ kho TP', warehouse_scope: 'WAREHOUSE', warehouse_ids: ['wh1'], allowed_categories: ['FG01'], module_permissions: {} }
const NATIONAL = { id: 'u0', name: 'Quản lý', warehouse_scope: 'NATIONAL', warehouse_ids: [], is_superadmin: true, module_permissions: {} }
const ORDER_RM = { id: 'oR', import_code: 'NK-R', warehouse_id: 'wh1', warehouse_type: 'RM01', material_id: 'mR', status: 'OPEN', source_type: 'NCC', location_id: null, created_at: '2026-12-16T01:00:00Z', import_date: '2026-12-16' }
const ORDER_FG = { ...ORDER_RM, id: 'oF', import_code: 'NK-F', warehouse_type: 'FG01', material_id: 'mF' }
const MAT_R = { id: 'mR', material_code: '510000127', category: 'RM01', base_unit: 'KG', entry_unit: null, units_per_carton: null, cartons_per_pallet: 10 }

function seed(extra: Record<string, Record<string, unknown>[]> = {}) {
  h.db = fakeDb({
    ProductionImport: [{ ...ORDER_RM }, { ...ORDER_FG }], Material: [MAT_R], Warehouse: [{ id: 'wh1', code: 'K1', nmsx_code: 'A' }, { id: 'wh2', code: 'K2', nmsx_code: 'A' }],
    Location: [{ id: 'L1', warehouse_id: 'wh1', location_code: 'A1-01', is_active: true, categories: null, max_pallets: 5 }, { id: 'L2', warehouse_id: 'wh2', location_code: 'B1-01', is_active: true, categories: null, max_pallets: 5 }],
    InventoryEntry: [], OutboundDelivery: [], inbound_receipts: [], SystemSetting: [], OutboundScanEntry: [], LookupValue: [], warehouse_type_configs: [],
    ...extra,
  })
}

describe('Nhập kho — phạm vi loại kho', () => {
  it('danh sách: lọc loại kho NGOÀI phạm vi ⇒ rỗng (không lộ phiếu RM01 cho người chỉ được giao FG01)', async () => {
    seed()
    const { listOrders } = await import('../../src/controllers/wms/inboundController')
    const { req, res } = fakeReqRes({ user: FG_ONLY, query: { material_category: 'RM01' } })
    await listOrders(req, res)
    const data = (res.body as { data: { id: string }[] }).data
    expect(res.statusCode, JSON.stringify(res.body).slice(0, 300)).toBe(200)
    expect(data.map(o => o.id)).not.toContain('oR')
  })
  it('cửa ghi theo id phiếu (gỡ pallet) chặn phiếu ngoài loại kho được giao', async () => {
    // pallet do CHÍNH người này nhập hôm nay ⇒ luật xoá của người nhập cho phép; chỉ còn phạm vi loại kho chặn
    seed({ InventoryEntry: [{ id: 'e1', import_order_id: 'oR', status: 'IN_STOCK', cartons_reserved: 0, adjustment_qty: 0, created_by: U1, created_at: new Date().toISOString(), import_date: null }] })
    const { removeEntries } = await import('../../src/controllers/wms/inboundController')
    const { req, res } = fakeReqRes({ user: FG_ONLY, params: { id: 'oR' }, body: { entry_ids: ['e1'] } })
    await removeEntries(req, res)
    expect(res.statusCode).toBe(403)
    expect(h.db.tables.InventoryEntry).toHaveLength(1)
  })
  it('quét thử: phiếu ngoài loại kho ⇒ 403; vị trí của kho khác ⇒ 400 WRONG_WAREHOUSE', async () => {
    const { checkScanQR } = await import('../../src/controllers/wms/inboundController')
    seed()
    let rr = fakeReqRes({ user: FG_ONLY, params: { id: 'oR' }, body: { qr_code: '070526_510000127_C05_M1_001_B', location_id: 'L1' } })
    await checkScanQR(rr.req, rr.res)
    expect(rr.res.statusCode).toBe(403)
    seed()
    rr = fakeReqRes({ user: NATIONAL, params: { id: 'oR' }, body: { qr_code: '070526_510000127_C05_M1_001_B', location_id: 'L2' } })
    await checkScanQR(rr.req, rr.res)
    expect(rr.res.statusCode, JSON.stringify(rr.res.body).slice(0, 300)).toBe(400)
    expect((rr.res.body as { error: { code: string } }).error.code).toBe('WRONG_WAREHOUSE')
  })
})

describe('Nhập kho — phiếu lớn', () => {
  const pallets = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `e${String(i).padStart(5, '0')}`, import_order_id: 'oR', pallet_code: `P${i}`, cartons_imported: 10, cartons_remaining: 10,
    status: 'IN_STOCK', cartons_reserved: 0, adjustment_qty: 0, created_at: '2026-12-16T02:00:00Z', created_by: 'u0', import_date: '2026-12-16', location_id: 'L1',
  }))
  it('màn chi tiết phiếu 1.200 pallet hiện đủ 1.200', async () => {
    seed({ InventoryEntry: pallets(1200) })
    const { getOrder } = await import('../../src/controllers/wms/inboundController')
    const { req, res } = fakeReqRes({ user: NATIONAL, params: { id: 'oR' } })
    await getOrder(req, res)
    expect(res.statusCode, JSON.stringify(res.body).slice(0, 300)).toBe(200)
    const d = (res.body as { data: { entries?: unknown[]; inventory_entries?: unknown[] } }).data
    expect((d.entries ?? d.inventory_entries ?? []).length).toBe(1200)
  })
  it('gỡ 400 pallet một lần ⇒ gỡ đủ 400 (không còn báo oan "Không tìm thấy pallet")', async () => {
    seed({ InventoryEntry: pallets(400) })
    const ids = h.db.tables.InventoryEntry.map(e => String(e.id))
    const { removeEntries } = await import('../../src/controllers/wms/inboundController')
    const { req, res } = fakeReqRes({ user: NATIONAL, params: { id: 'oR' }, body: { entry_ids: ids } })
    await removeEntries(req, res)
    expect(res.statusCode, JSON.stringify(res.body).slice(0, 300)).toBe(200)
    expect(h.db.tables.InventoryEntry).toHaveLength(0)
  })
})
