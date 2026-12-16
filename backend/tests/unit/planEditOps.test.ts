// Rà Gemini 10/12 — Nhập kho: sửa đơn nhập ở Đặt lịch xe làm MẤT hàng.
//  (1) Thay hết hàng của lệnh: form xoá các dòng cũ song song với thêm dòng mới; xoá dòng cuối làm backend xoá luôn lệnh ⇒ thêm 404.
//  (2) Đổi mã trên một dòng cũ: form giữ id dòng cũ nên chỉ sửa số, mã mới bị bỏ qua.
//  (3) Xoá dòng mã X rồi thêm lại X ở dòng mới: backend gộp dòng mới vào dòng X sắp xoá, rồi lệnh xoá chạy ⇒ mất X.
//  Dán số "12,5" từ Excel thành 125 (bỏ hết ký tự không phải số).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { planEditOps, pastedQty } from '../../../frontend/src/utils/planEditOps'

const ex = (id: string, material_id: string, created_at = '2026-12-01') => ({ id, material_id, status: 'ACTIVE', created_at })

describe('sửa đơn nhập: việc cần ghi ghép theo mã hàng', () => {
  it('thay hết hàng ⇒ chỉ thêm + xoá, và thứ tự chạy là thêm trước xoá', () => {
    const ops = planEditOps([ex('L1', 'X'), ex('L2', 'Y')], [{ material_id: 'Z', boxes: 5, pallets: null }])
    expect(ops.adds.map(a => a.material_id)).toEqual(['Z'])
    expect(ops.deletes.sort()).toEqual(['L1', 'L2'])
    const src = readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/tms/TMSBookings.tsx'), 'utf8')
    const i = src.indexOf('planEditOps(')
    expect(i).toBeGreaterThan(0)
    const body = src.slice(i, i + 2500)
    const add = body.indexOf('ops.adds'), upd = body.indexOf('ops.updates'), del = body.indexOf('ops.deletes')
    expect(add).toBeGreaterThan(0); expect(upd).toBeGreaterThan(add); expect(del).toBeGreaterThan(upd)
  })
  it('đổi mã trên dòng cũ (form còn giữ id dòng cũ) ⇒ xoá dòng mã cũ, thêm mã mới', () => {
    const ops = planEditOps([ex('L1', 'X')], [{ material_id: 'Y', boxes: 3, pallets: null }])
    expect(ops.updates).toEqual([])
    expect(ops.adds.map(a => a.material_id)).toEqual(['Y'])
    expect(ops.deletes).toEqual(['L1'])
  })
  it('xoá dòng X rồi thêm lại X ở dòng khác ⇒ SỬA dòng X cũ, không xoá nó', () => {
    const ops = planEditOps([ex('L1', 'X'), ex('L2', 'Y')], [{ material_id: 'X', boxes: 9, pallets: 2 }])
    expect(ops.updates).toEqual([{ id: 'L1', material_id: 'X', boxes: 9, pallets: 2 }])
    expect(ops.deletes).toEqual(['L2'])
    expect(ops.adds).toEqual([])
  })
  it('mã có hai dòng cũ ⇒ sửa dòng cũ nhất, xoá dòng thừa; dòng đã huỷ không đụng tới', () => {
    const ops = planEditOps([ex('L2', 'X', '2026-12-02'), ex('L1', 'X', '2026-12-01'), { id: 'C', material_id: 'X', status: 'CANCELLED' }],
      [{ material_id: 'X', boxes: 4, pallets: null }])
    expect(ops.updates.map(u => u.id)).toEqual(['L1'])
    expect(ops.deletes).toEqual(['L2'])
  })
  it('dòng trống / số 0 bị bỏ qua', () => {
    const ops = planEditOps([], [{ material_id: '', boxes: 5, pallets: null }, { material_id: 'X', boxes: 0, pallets: null }])
    expect(ops).toEqual({ adds: [], updates: [], deletes: [] })
  })
})

describe('dán số lượng từ Excel', () => {
  it.each([['12,5', '12.5'], ['12.5', '12.5'], ['1.234', '1234'], ['45.000', '45000'], ['  7 ', '7'], ['-5', ''], ['abc', '']])('%s ⇒ %s', (v, want) => {
    expect(pastedQty(v)).toBe(want)
  })
  it('form Đặt lịch xe dán số qua pastedQty, không còn bỏ hết ký tự không phải số', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/tms/TMSBookings.tsx'), 'utf8')
    expect(src).not.toMatch(/planned_(boxes|pallets):\s*val\.trim\(\)\.replace\(\/\[\^0-9\]\/g/)
    expect(src).not.toMatch(/const (boxes|pallets)\s*=\s*\(cols\[\d\] \?\? ''\)\.trim\(\)\.replace\(\/\[\^0-9\]\/g/)
  })
})
