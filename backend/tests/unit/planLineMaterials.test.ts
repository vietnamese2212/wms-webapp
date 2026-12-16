// Rà Gemini 10/12 — Nhập kho: ba cửa thêm dòng kế hoạch nhập (thêm một dòng · nạp Excel · thêm hàng vào lệnh ở Đặt lịch xe) mỗi cửa
// tự nạp mã + kiểm số nguyên riêng, và cửa "thêm hàng vào lệnh" KHÔNG kiểm loại kho ⇒ lệnh RM01 nhận mã PK01 (ô chọn mã ở Chi tiết
// đơn cũng không lọc theo loại kho). Nay một hàm planLineMaterialError cho cả ba.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { fakeDb, fakeReqRes } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const RM = { id: 'mR', material_code: '210000308', category: 'RM01', base_unit: 'KG', entry_unit: null, units_per_carton: null }
const PK = { id: 'mP', material_code: '310000001', category: 'PK01', base_unit: 'CAI', entry_unit: 'CAR', units_per_carton: 100 }
const ORDER = { id: 'o1', date: '2026-12-16', warehouse_id: 'wh1', warehouse_type: 'RM01', vehicle_type: null, ncc_id: null, direction: 'INBOUND', status: 'PENDING' }
const seed = () => { h.db = fakeDb({ Material: [RM, PK], TmsOrder: [{ ...ORDER }], inbound_plan_lines: [] }) }
const user = { name: 'Thủ kho', warehouse_scope: 'NATIONAL', warehouse_ids: [] }

describe('planLineMaterialError — một luật cho ba cửa', () => {
  it('mã sai loại kho ⇒ lỗi; lệnh chở nhiều loại thì mã thuộc một trong các loại là đúng', async () => {
    seed()
    const { planLineMaterialError } = await import('../../src/controllers/wms/inboundPlanController')
    expect(await planLineMaterialError([{ material_id: 'mR', planned_boxes: 5, warehouse_type: 'RM01' }])).toBeNull()
    expect(await planLineMaterialError([{ material_id: 'mR', planned_boxes: 5, warehouse_type: 'RM01' }, { material_id: 'mP', planned_boxes: 100, warehouse_type: 'RM01' }]))
      .toMatch(/^Dòng 2: .*PK01.*RM01/)
    expect(await planLineMaterialError([{ material_id: 'mP', planned_boxes: 100, warehouse_type: 'FG01+PK01' }])).toBeNull()
  })
  it('số lẻ ở mã có thùng ⇒ lỗi; mã không có thật ⇒ lỗi', async () => {
    seed()
    const { planLineMaterialError } = await import('../../src/controllers/wms/inboundPlanController')
    expect(await planLineMaterialError([{ material_id: 'mP', planned_boxes: 12.5, warehouse_type: 'PK01' }])).toMatch(/^Dòng 1: /)
    expect(await planLineMaterialError([{ material_id: 'nope', planned_boxes: 1 }], false)).toBe('không tìm thấy mã hàng')
  })
  it('thêm hàng vào lệnh RM01 bằng mã PK01 ⇒ 422, không ghi dòng nào', async () => {
    seed()
    const { bulkCreateForOrder } = await import('../../src/controllers/wms/inboundPlanController')
    const { req, res } = fakeReqRes({ user, body: { qty_semantics: 'base', tms_order_id: 'o1', lines: [{ material_id: 'mP', planned_boxes: 100 }] } })
    await bulkCreateForOrder(req, res)
    expect(res.statusCode, JSON.stringify(res.body)).toBe(422)
    expect(h.db.tables.inbound_plan_lines).toHaveLength(0)
  })
  it('cả ba cửa gọi planLineMaterialError, không cửa nào tự nạp hệ số mã riêng', () => {
    const src = readFileSync(path.resolve(__dirname, '../../src/controllers/wms/inboundPlanController.ts'), 'utf8')
    for (const fn of ['createPlanLine', 'bulkCreatePlanLines', 'bulkCreateForOrder']) {
      const i = src.indexOf(`export async function ${fn}(`)
      const j = src.indexOf('\nexport async function ', i + 10)
      const body = src.slice(i, j < 0 ? undefined : j)
      expect(body, fn).toMatch(/planLineMaterialError\(/)
      expect(body, fn).not.toMatch(/from\('Material'\)/)
    }
  })
  it('ô thêm hàng ở Chi tiết đơn lọc mã theo loại kho của lệnh', () => {
    const fe = readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/tms/TMSBookings.tsx'), 'utf8')
    const i = fe.indexOf('value={addCode}')
    expect(fe.slice(i, i + 400)).toMatch(/filterCategory=\{order\?\.warehouse_type/)
  })
})
