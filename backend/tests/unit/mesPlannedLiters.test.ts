import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { batchPlannedLiters, fillOverPlan } from '../../../frontend/src/utils/mesLiters'

// Rà Gemini MES-01 (10/12): "Check trước khi đổ bồn" điền sẵn KG − LÍT và gửi KG vào sổ bồn (ghi lít).
// Luật = SQL mes_to_liters: L giữ nguyên · KG × tỷ lệ của mẻ · thiếu tỷ lệ / đơn vị khác ⇒ không đoán.
describe('batchPlannedLiters', () => {
  it('mã tính L giữ nguyên', () => expect(batchPlannedLiters(3000, 'L', null)).toBe(3000))
  it('mã tính KG × tỷ lệ', () => expect(batchPlannedLiters(3000, 'KG', 0.97)).toBe(2910))
  it('KG thiếu tỷ lệ ⇒ null, không coi là 1', () => expect(batchPlannedLiters(3000, 'KG', null)).toBeNull())
  it('đơn vị khác ⇒ null', () => expect(batchPlannedLiters(3000, 'BAG', 1)).toBeNull())
  it('chưa có kế hoạch ⇒ null', () => expect(batchPlannedLiters(null, 'KG', 0.97)).toBeNull())
  it('làm tròn 3 số lẻ', () => expect(batchPlannedLiters(1, 'KG', 1.0333333)).toBe(1.033))
})

describe('fillOverPlan — nạp vượt kế hoạch chỉ báo, không chặn', () => {
  it('chưa vượt / vừa đủ ⇒ 0', () => { expect(fillOverPlan(700, 0, 700)).toBe(0); expect(fillOverPlan(700, 500)).toBe(0) })
  it('mẻ đã nạp ĐỦ mà nạp thêm ⇒ báo (dấu hiệu ghi hai lần)', () => expect(fillOverPlan(700, 700, 700)).toBe(700))
  it('đã vượt sẵn ⇒ số vượt của trang mẻ', () => expect(fillOverPlan(700, 1400)).toBe(700))
  it('không biết kế hoạch ra lít ⇒ không đoán', () => { expect(fillOverPlan(null, 1400)).toBe(0); expect(fillOverPlan(0, 10)).toBe(0) })
  it('sai số cộng dồn không báo oan', () => expect(fillOverPlan(0.3, 0.1, 0.2)).toBe(0))
  it('cả ba form nạp đều có lời báo', () => {
    const r = (p: string) => readFileSync(new URL(`../../../frontend/src/components/wms/production/${p}`, import.meta.url), 'utf8').split('<FillOverNote').length - 1
    expect(r('TankSheets.tsx')).toBe(2); expect(r('BatchFlow.tsx')).toBe(1)
  })
})

describe('hai form nạp bồn dùng chung một phép quy đổi', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
  it('"Check trước khi đổ bồn" (BatchFlow) tính lít và ghi nhãn L', () => {
    const s = read('../../../frontend/src/components/wms/production/BatchFlow.tsx')
    expect(s).toMatch(/batchPlannedLiters\(v\.batch\.planned_qty/)
    expect(s).not.toMatch(/Number\(v\.batch\.planned_qty\) - v\.filled/)
  })
  it('trang mẻ dùng cùng helper', () => {
    expect(read('../../../frontend/src/pages/wms/ProductionBatchDetail.tsx')).toMatch(/batchPlannedLiters\(b\.planned_qty/)
  })
  it('pourView trả tỷ lệ của mẻ', () => {
    expect(read('../../src/controllers/wms/productionController.ts')).toMatch(/planned_qty, liters_per_kg, label_count/)
  })
})
