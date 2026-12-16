// Rà Gemini 10/12 — Nhập kho, phiếu chung + hàng không tem dùng chung:
//  (1) danh sách phân trang theo DÒNG ⇒ phiếu chung vắt qua ranh trang bị cắt đôi (hai dòng cha, tiến độ / Đủ-Thiếu sai);
//  (2) huỷ từng dòng của phiếu chung (hộp Sửa nhóm) không dọn đầu phiếu khi hết dòng ⇒ đầu phiếu mồ côi;
//  (3) bảng "Vị trí hàng nhập" (SQL + màn chi tiết) cộng thô cả pool không tem mà phiếu tạo ⇒ lệch ô tổng, đếm trùng phần phiếu mượn.
// Hai hàm SQL đã thử trên DB tại máy (bản cũ: phiếu chung 8 dòng cắt 4/4 · bảng vị trí 10,417 khi ô tổng 6,25; bản mới: 8/0 · 6,25).
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import path from 'path'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const MIG = path.resolve(__dirname, '../../migrations')
const latestDef = (fn: string) => {
  const f = readdirSync(MIG).filter(n => n.endsWith('.sql')).sort()
    .filter(n => new RegExp(`FUNCTION\\s+public\\.${fn}\\s*\\(`).test(readFileSync(path.join(MIG, n), 'utf8'))).pop()!
  return readFileSync(path.join(MIG, f), 'utf8')
}

describe('phiếu chung không bị cắt giữa hai trang', () => {
  it('inbound_orders_page lấy trọn nhóm theo dòng ĐẦU của nhóm (không LIMIT/OFFSET theo dòng)', () => {
    const sql = latestDef('inbound_orders_page')
    expect(sql).toMatch(/min\(rn\)\s+OVER\s*\(\s*PARTITION BY grp\s*\)/i)
    // R1-04 (Gemini kiểm lại 16/12): số trang đánh lại liền mạch — phiếu dài hơn cỡ trang không để lại trang rỗng
    expect(sql).toMatch(/dense_rank\(\)\s+OVER\s*\(ORDER BY \(gstart - 1\)/i)
    expect(sql).toMatch(/'total_pages'/)
    expect(sql).not.toMatch(/LIMIT\s+GREATEST\(p_limit/i)
  })
})

describe('hàng không tem dùng chung: bảng vị trí = phần của phiếu', () => {
  it('SQL: loc_e thay pool bằng posm_cartons của phiếu tạo pool', () => {
    const sql = latestDef('inbound_orders_summary')
    const loc = sql.slice(sql.indexOf('loc_e AS ('), sql.indexOf('loc_conv AS ('))
    expect(loc).toMatch(/o\.posm_cartons/)
  })
  it('màn chi tiết / ô tổng của một phiếu: phiếu tạo pool 300 với phần của mình 100 ⇒ bảng vị trí ghi 100', async () => {
    h.db = fakeDb({})
    const { computeOrderStats } = await import('../../src/controllers/wms/inboundController')
    const order = { id: 'oA', posm_entry_id: 'pool', posm_cartons: 100, material: { material_code: 'M1' } }
    const entries = [{ import_order_id: 'oA', pallet_code: 'M1', cartons_imported: 300, cycle: null, machine_code: null, location: null }]
    const r = computeOrderStats(order, entries as never, 0, null) as { total_cartons: number; entries_by_location: { cartons: number }[] }
    expect(r.total_cartons).toBe(100)
    expect(r.entries_by_location[0].cartons).toBe(100)
  })
})

describe('huỷ dòng cuối của phiếu chung', () => {
  it('huỷ từng dòng tới hết ⇒ xoá luôn đầu phiếu', async () => {
    h.db = fakeDb({
      ProductionImport: [{ id: 'o1', status: 'OPEN', source_type: 'NCC', receipt_group: 'R1', warehouse_id: 'wh1', warehouse_type: 'RM01' }],
      inbound_receipts: [{ id: 'R1', receipt_code: 'PN-1', warehouse_id: 'wh1', source_type: 'NCC' }],
      InventoryEntry: [], inbound_return_line: [], inbound_return: [],
    })
    const { cancelOrder } = await import('../../src/controllers/wms/inboundController')
    const { req, res } = fakeReqRes({ params: { id: 'o1' }, user: { warehouse_scope: 'NATIONAL', warehouse_ids: [], is_superadmin: true } })
    await cancelOrder(req, res)
    expect(res.statusCode, JSON.stringify(res.body).slice(0, 200)).toBe(200)
    expect(h.db.tables.ProductionImport).toHaveLength(0)
    expect(h.db.tables.inbound_receipts).toHaveLength(0)
  })
})
