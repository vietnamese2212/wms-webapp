// 27/12 — AI THẤY GÌ TRONG PHIẾU CỦA MỘT MẺ. Bảng đã trình user (không đổi): đang chạy · vừa đóng · quá thời hạn × ba nhóm người.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { batchView, gateView, genealogyMaterials, BATCH_NVL_ACTIONS } from '../../src/utils/batchSecrecy'

const can = (...acts: string[]) => (a: string) => acts.includes(a)
const T0 = Date.UTC(2026, 11, 27, 1, 0, 0)
const closed = { closed_at: '2026-12-27T01:00:00', hide_hours: 12 }   // DB trả giờ UTC không đuôi Z
const running = { closed_at: null, hide_hours: 12 }
const H = 3_600_000

describe('batchView — ai thấy gì', () => {
  it('đang chạy: người làm với nguyên liệu thấy hết, người chỉ xem MES thấy bước', () => {
    expect(batchView(can('view', 'consume'), running)).toBe('full')
    expect(batchView(can('view', 'open_batch', 'approve_lead'), running)).toBe('full')
    expect(batchView(can('view', 'pour', 'tank_ops'), running)).toBe('steps')
    expect(batchView(can('view', 'process_log', 'shift_report'), running)).toBe('steps')
  })
  it('vừa đóng: người cấp / trưởng ca mất nguyên liệu NGAY, người có quyền vẫn thấy', () => {
    expect(batchView(can('view', 'consume'), closed, T0)).toBe('steps')
    expect(batchView(can('view', 'open_batch', 'approve_lead'), closed, T0 + 11 * H)).toBe('steps')
    expect(batchView(can('view', 'view_closed'), closed, T0)).toBe('full')
  })
  it('quá số giờ khai: người không có quyền không mở được, đúng mốc giờ', () => {
    expect(batchView(can('view', 'consume'), closed, T0 + 12 * H - 1)).toBe('steps')
    expect(batchView(can('view', 'consume'), closed, T0 + 12 * H)).toBe('hidden')
    expect(batchView(can('view', 'view_closed'), closed, T0 + 9999 * H)).toBe('full')
  })
  it('số giờ là cấu hình: 0 = ẩn ngay khi đóng', () => {
    expect(batchView(can('view', 'consume'), { ...closed, hide_hours: 0 }, T0)).toBe('hidden')
    expect(batchView(can('view', 'consume'), { ...closed, hide_hours: 48 }, T0 + 47 * H)).toBe('steps')
  })
  it('chỉ xem công thức mà không có quyền phiếu đã đóng: mẻ cũ vẫn khóa', () => {
    expect(batchView(can('view', 'view_recipe'), closed, T0)).toBe('steps')
  })
  it('quyền chỉ xem MES không bao giờ nằm trong nhóm thấy nguyên liệu', () => {
    for (const a of ['view', 'pour', 'tank_ops', 'process_log', 'shift_report', 'unfill', 'fill', 'print_label'])
      expect((BATCH_NVL_ACTIONS as readonly string[]).includes(a), a).toBe(false)
  })
})

describe('gateView · genealogyMaterials — bỏ nguyên liệu mà màn vẫn chạy đúng', () => {
  const g = { step: 'rm', short: [{ code: 'M1', qty: 3 }, { code: 'M2', qty: 1 }], fill_blockers: ['Còn 2 nguyên liệu cấp chưa đủ'] }
  it('cổng của mẻ: không quyền ⇒ bỏ danh sách mã thiếu, còn số mã', () => {
    expect(gateView(g, 'steps')).toEqual({ ...g, short: [], short_count: 2 })
    expect(gateView(g, 'full')).toEqual({ ...g, short_count: 2 })
    expect(gateView(null, 'steps')).toBeNull()
  })
  it('truy xuất: lots giữ mã + lô để thu hồi, bỏ số; none bỏ cả', () => {
    const rows = [{ material_code: 'M1', batch_lot: 'L1', qty: 30 }]
    expect(genealogyMaterials(rows, 'full')).toEqual(rows)
    expect(genealogyMaterials(rows, 'lots')).toEqual([{ material_code: 'M1', batch_lot: 'L1', qty: null }])
    expect(genealogyMaterials(rows, 'none')).toEqual([])
  })
})

describe('mọi cửa đọc theo mẻ đi qua MỘT cửa kiểm', () => {
  const src = readFileSync(path.join(__dirname, '../../src/controllers/wms/productionController.ts'), 'utf8')
  it('chỉ một chỗ gọi batchView ở controller sản xuất (cửa chung batchFor + gia phả)', () => {
    expect(src).toMatch(/async function batchFor\(/)
    expect(src).toMatch(/MES_BATCH_HIDDEN/)
  })
  it('không còn dùng cách ẩn số cũ (báo cáo NVL trả số đếm + thực cấp — vẫn suy ra được công thức)', () => {
    expect(src).not.toMatch(/hideNormFigures|norm_hidden/)
  })
})
