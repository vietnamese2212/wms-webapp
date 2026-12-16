// Rà Gemini 10/12 — Nhập kho:
//  (1) sửa số / xoá phần lưu thủ công của phiếu TRẢ VỀ chỉ đổi tồn, sổ nhận trả giữ số cũ ⇒ báo cáo lệch tồn; lưu lại ⇒ đếm hai lần;
//  (2) tìm kiếm khớp quá 500 mã / pallet bị cắt tuỳ ý mà không báo;
//  (3) bảng số thu hồi của một đợt không cắt theo loại kho.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import path from 'path'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const U = '11111111-1111-4111-8111-111111111111'
const user = { sub: U, name: 'Quản lý', warehouse_scope: 'NATIONAL', warehouse_ids: [], is_superadmin: true, module_permissions: {} }
const M = { id: 'm1', material_code: 'M1', category: 'FG01', base_unit: 'HOP', entry_unit: null, units_per_carton: null }
// Chuyến gốc đã xuất 100 hộp của tem P1
function seed(x: { posm?: boolean; scans?: Record<string, unknown>[] }) {
  h.db = fakeDb({
    Material: [M], SystemSetting: [], LookupValue: [], warehouse_type_configs: [], QAStatus: [], Warehouse: [{ id: 'wh1', code: 'K1' }],
    ProductionImport: [{ id: 'o1', status: 'OPEN', source_type: 'RETURN', return_id: 'r1', material_id: 'm1', warehouse_id: 'wh1', warehouse_type: 'FG01', material: M,
      posm_entry_id: x.posm ? 'e1' : null, posm_cartons: x.posm ? 60 : null, created_at: new Date().toISOString() }],
    inbound_return: [{ id: 'r1', gdo_id: 'g1', return_code: 'RT-1', qa_hold: false, group_code: 'G1' }],
    OutboundDelivery: [{ id: 'd1', gdo_id: 'g1' }], OutboundItem: [{ id: 'i1', do_id: 'd1', material_id: 'm1', cartons_scanned: 100 }],
    OutboundScanEntry: [{ id: 's1', item_id: 'i1', pallet_code: 'P1', cartons_scanned: 100 }],
    InventoryEntry: [{ id: 'e1', import_order_id: 'o1', pallet_code: x.posm ? 'M1' : 'P1', status: 'IN_STOCK', cartons_imported: 60, cartons_remaining: 60, cartons_reserved: 0, adjustment_qty: 0, created_by: U, created_at: new Date().toISOString(), material: M }],
    inbound_return_scan: x.scans ?? [{ id: 'l1', return_id: 'r1', import_order_id: 'o1', entry_id: x.posm ? null : 'e1', source_pallet_code: x.posm ? null : 'P1', merged: !!x.posm, qty_base: 60, surplus: false }],
  })
}
const ledger = () => h.db.tables.inbound_return_scan.map(r => ({ q: Number(r.qty_base), s: r.surplus, src: r.source_pallet_code ?? null, e: r.entry_id ?? null })).sort((a, b) => Number(a.s) - Number(b.s))
const ic = () => import('../../src/controllers/wms/inboundController')

describe('phiếu trả về: sổ nhận trả đi theo tồn', () => {
  it('sửa pallet có tem 60 → 45 ⇒ sổ ghi 45, giữ tem gốc', async () => {
    seed({})
    const { req, res } = fakeReqRes({ user, params: { id: 'o1', entryId: 'e1' }, body: { qty_semantics: 'base', cartons_imported: 45 } })
    await (await ic()).updateEntry(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200)
    expect(ledger()).toEqual([{ q: 45, s: false, src: 'P1', e: 'e1' }])
  })
  it('sửa 60 → 120 khi chuyến chỉ xuất 100 ⇒ 100 trả về + 20 THỪA (phần cũ của chính nó không bị tính trùng)', async () => {
    seed({})
    const { req, res } = fakeReqRes({ user, params: { id: 'o1', entryId: 'e1' }, body: { qty_semantics: 'base', cartons_imported: 120 } })
    await (await ic()).updateEntry(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200)
    expect(ledger()).toEqual([{ q: 100, s: false, src: 'P1', e: 'e1' }, { q: 20, s: true, src: 'P1', e: 'e1' }])
  })
  it('mã không tem: sửa phần đã lưu 60 → 30 ⇒ sổ 30', async () => {
    seed({ posm: true })
    const { req, res } = fakeReqRes({ user, params: { id: 'o1', entryId: 'e1' }, body: { qty_semantics: 'base', cartons_imported: 30 } })
    await (await ic()).updateEntry(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200)
    expect(ledger()).toEqual([{ q: 30, s: false, src: null, e: null }])
  })
  it('mã không tem: xoá phần đã lưu ⇒ sổ sạch', async () => {
    seed({ posm: true })
    const { req, res } = fakeReqRes({ user, params: { id: 'o1', entryId: 'e1' } })
    await (await ic()).removeEntry(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200)
    expect(ledger()).toEqual([])
  })
})

describe('xoá nhiều ở phiếu hàng không tem', () => {
  it('dòng tồn chung 300 (phiếu khác góp 240) ⇒ chỉ rút 60 của phiếu này, không xoá cả dòng', async () => {
    seed({ posm: true })
    Object.assign(h.db.tables.InventoryEntry[0], { cartons_imported: 300, cartons_remaining: 300 })
    const { req, res } = fakeReqRes({ user, params: { id: 'o1' }, body: { entry_ids: ['e1'] } })
    await (await ic()).removeEntries(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200)
    expect(h.db.tables.InventoryEntry.map(e => Number(e.cartons_remaining))).toEqual([240])
    expect(ledger()).toEqual([])
  })
})

describe('tìm kiếm quá chung', () => {
  it('khớp trên 500 mã ⇒ 400 báo gõ thêm ký tự, dù số mã CÓ phiếu còn ít', async () => {
    h.db = fakeDb({ Material: Array.from({ length: 900 }, (_, i) => ({ id: `m${i}`, material_code: `A-${i}`, short_name: '' })), InventoryEntry: [], inbound_receipts: [], ProductionImport: [], SystemSetting: [] })
    ;(h.db as unknown as { rpc: unknown }).rpc = async (n: string) => n === 'omni_narrow_import_material_ids' ? { data: [{ id: 'm1' }], error: null } : { data: { ids: [], total: 0 }, error: null }
    const { req, res } = fakeReqRes({ user, query: { search: 'A-', page: '1' } })
    await (await ic()).listOrders(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(400)
  })
})

describe('số thu hồi của một đợt cắt theo loại kho', () => {
  it('SQL nhận p_cats và backend truyền phạm vi loại kho', () => {
    const MIG = path.resolve(__dirname, '../../migrations')
    const f = readdirSync(MIG).sort().filter(n => /FUNCTION\s+public\.recall_breakdown\s*\(/.test(readFileSync(path.join(MIG, n), 'utf8'))).pop()!
    expect(readFileSync(path.join(MIG, f), 'utf8')).toMatch(/pi\.warehouse_type = ANY \(p_cats\)/)
    const src = readFileSync(path.resolve(__dirname, '../../src/controllers/wms/inboundReturnController.ts'), 'utf8')
    expect(src).toMatch(/rpc\('recall_breakdown',[^\n]*p_cats: scopeCategoriesOf\(req\)/)
  })
})
