// Dồn/Tách pallet — rà Gemini nhóm 1 (14/12). Chạy CHÍNH controller trên DB giả.
//  · G1-01: hoàn tác GỠ NHÓM ghi lại tem đầu nhóm cũ theo mã, không lọc ⇒ pallet đã xuất bị gắn vào nhóm, pallet đã dồn
//    sang nhóm mới bị giật về nhóm cũ.
//  · ST-28: 4 cửa ghi (dồn / gỡ / tách / hoàn tác) + sổ đọc chỉ gác KHO, không gác LOẠI KHO của mã hàng trên pallet.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
vi.mock('../../src/controllers/wms/systemSettingController', () => ({ wrongFormatHint: async () => null }))
import { undoOp, mergePallets, ungroupPallets, splitPallet, listOps, palletOpMaterialCode } from '../../src/controllers/wms/palletOpsController'

const OP = '44444444-4444-4444-8444-444444444444'
const ADMIN = { is_superadmin: true, warehouse_scope: 'NATIONAL', sub: 'u1', name: 'T' }
// Người được giao kho wh1, loại FG01, đủ quyền Dồn/Tách
const FG01 = {
  is_superadmin: false, warehouse_scope: 'WAREHOUSE', warehouse_ids: ['wh1'], allowed_categories: ['FG01'], sub: 'u2', name: 'K',
  module_permissions: { pallet_ops: ['merge', 'ungroup', 'split'] },
}
const PM = { category: 'PM01', base_unit: 'PCS', entry_unit: null, units_per_carton: null }
const loc = { warehouse_id: 'wh1' }

function ent(code: string, o: Record<string, unknown> = {}) {
  return { id: 'e-' + code, pallet_code: code, warehouse_id: 'wh1', location: loc, location_id: 'L1', status: 'IN_STOCK',
    cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0, parent_pallet_code: null, material: PM, ...o }
}

describe('undoOp UNGROUP (G1-01)', () => {
  function setup() {
    h.db = fakeDb({
      PalletOperation: [{ id: OP, type: 'UNGROUP', warehouse_id: 'wh1', source_codes: ['P2', 'P3', 'P4', 'P5'], target_codes: [], undone_at: null,
        detail: { prev: [{ code: 'P2', parent: 'P1' }, { code: 'P3', parent: 'P1' }, { code: 'P4', parent: 'P1' }, { code: 'P5', parent: 'P1' }] } }],
      InventoryEntry: [
        ent('P1'),
        ent('P2', { status: 'EXPORTED', cartons_remaining: 0 }),     // đã xuất sau lần gỡ
        ent('P3', { parent_pallet_code: 'PNEW' }),                  // đã dồn sang nhóm mới
        ent('P4'),                                                  // vẫn đứng riêng, cùng ô P1 ⇒ gắn lại được
        ent('P5', { location_id: 'L9' }),                           // đã chuyển ô khác
      ],
    })
  }
  it('chỉ gắn lại pallet còn tồn, đứng riêng, cùng ô tem đầu nhóm — không đụng pallet đã xuất / đã vào nhóm khác', async () => {
    setup()
    const { req, res } = fakeReqRes({ params: { id: OP }, user: ADMIN })
    await undoOp(req, res)
    expect(res.statusCode).toBe(200)
    const inv = h.db.tables.InventoryEntry
    const parentOf = (c: string) => inv.find(r => r.pallet_code === c)?.parent_pallet_code ?? null
    expect(parentOf('P2')).toBeNull()
    expect(parentOf('P3')).toBe('PNEW')
    expect(parentOf('P4')).toBe('P1')
    expect(parentOf('P5')).toBeNull()
    expect((res.body as { data: { partial?: boolean } }).data.partial).toBe(true)
  })
  it('không còn pallet nào gắn lại được ⇒ 409, nhả quyền hoàn tác', async () => {
    setup()
    h.db.tables.InventoryEntry = h.db.tables.InventoryEntry.filter(r => r.pallet_code !== 'P4')
    const { req, res } = fakeReqRes({ params: { id: OP }, user: ADMIN })
    await undoOp(req, res)
    expect(res.statusCode).toBe(409)
    expect(h.db.tables.PalletOperation[0].undone_at).toBeNull()
  })
})

describe('Dồn/Tách gác loại kho (ST-28)', () => {
  it('tách pallet loại ngoài phạm vi ⇒ 403, tồn không đổi', async () => {
    h.db = fakeDb({ InventoryEntry: [ent('010126_510000177_C1_M1_001_NMA')] })
    const { req, res } = fakeReqRes({ body: { source_pallet_code: '010126_510000177_C1_M1_001_NMA', children: [{ qty: 3 }], qty_semantics: 'base' }, user: FG01 })
    await splitPallet(req, res)
    expect(res.statusCode).toBe(403)
    expect(h.db.tables.InventoryEntry).toHaveLength(1)
    expect(h.db.tables.InventoryEntry[0].cartons_remaining).toBe(10)
  })
  it('dồn pallet loại ngoài phạm vi ⇒ 403, không gán nhóm', async () => {
    h.db = fakeDb({ InventoryEntry: [ent('T1'), ent('K1')] })
    const { req, res } = fakeReqRes({ body: { target_pallet_code: 'T1', child_pallet_codes: ['K1'] }, user: FG01 })
    await mergePallets(req, res)
    expect(res.statusCode).toBe(403)
    expect(h.db.tables.InventoryEntry.find(r => r.pallet_code === 'K1')?.parent_pallet_code).toBeNull()
  })
  it('gỡ nhóm pallet loại ngoài phạm vi ⇒ 403, nhóm giữ nguyên', async () => {
    h.db = fakeDb({ InventoryEntry: [ent('T1'), ent('K1', { parent_pallet_code: 'T1' })] })
    const { req, res } = fakeReqRes({ body: { pallet_codes: ['K1'] }, user: FG01 })
    await ungroupPallets(req, res)
    expect(res.statusCode).toBe(403)
    expect(h.db.tables.InventoryEntry.find(r => r.pallet_code === 'K1')?.parent_pallet_code).toBe('T1')
  })
  it('hoàn tác thao tác trên pallet loại ngoài phạm vi ⇒ 403, không chiếm quyền hoàn tác', async () => {
    h.db = fakeDb({
      PalletOperation: [{ id: OP, type: 'UNGROUP', warehouse_id: 'wh1', source_codes: ['K1'], target_codes: [], undone_at: null,
        detail: { prev: [{ code: 'K1', parent: 'T1' }] } }],
      InventoryEntry: [ent('T1'), ent('K1')],
    })
    const { req, res } = fakeReqRes({ params: { id: OP }, user: FG01 })
    await undoOp(req, res)
    expect(res.statusCode).toBe(403)
    expect(h.db.tables.PalletOperation[0].undone_at).toBeNull()
    expect(h.db.tables.InventoryEntry.find(r => r.pallet_code === 'K1')?.parent_pallet_code).toBeNull()
  })
  it('sổ không phân trang ẩn thao tác trên mã loại ngoài phạm vi, giữ mã trong phạm vi và tem không suy được mã', async () => {
    h.db = fakeDb({
      PalletOperation: [
        { id: 'o1', type: 'SPLIT', warehouse_id: 'wh1', source_codes: ['010126_510000177_C1_M1_001_NMA'], target_codes: ['010126_510000177_C1_M1_001.1_NMA'] },
        { id: 'o2', type: 'SPLIT', warehouse_id: 'wh1', source_codes: ['010126_100000001_C1_M1_001_NMA'], target_codes: [] },
        { id: 'o3', type: 'SPLIT', warehouse_id: 'wh1', source_codes: ['XYZ'], target_codes: [] },
      ],
      Material: [{ material_code: '510000177', category: 'PM01' }, { material_code: '100000001', category: 'FG01' }],
    })
    const { req, res } = fakeReqRes({ query: {}, user: FG01 })
    await listOps(req, res)
    expect(res.statusCode).toBe(200)
    expect((res.body as { data: { id: string }[] }).data.map(o => o.id).sort()).toEqual(['o2', 'o3'])
  })
})

describe('palletOpMaterialCode — bản JS của SQL pallet_op_material_code', () => {
  it.each([
    [['010126_510000177_C1_M1_001_NMA'], [], '510000177'],   // V1: đoạn 2 theo `_`
    [[], ['510000177;LOT1;010126'], '510000177'],             // V2: đoạn 1 theo `;`, đích rỗng thì lấy nguồn
    [[' 510000177 ;X'], ['999_888'], '510000177'],            // đích có trước nguồn, bỏ khoảng trắng
    [['XYZ'], [], null],                                      // không có `_` ⇒ không suy được
    [[], [], null],
  ])('%j / %j ⇒ %j', (t, s, want) => {
    expect(palletOpMaterialCode(t as string[], s as string[])).toBe(want)
  })
})
