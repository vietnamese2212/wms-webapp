// 1/12: THÁNG SX của mẻ — chu kỳ · số mẻ · mã lô đếm lại mỗi tháng (user: "mỗi tháng sẽ reset về chu kỳ cũ"; mã lô không mang tháng).
// Lưới: (1) hàm thuần lấy sẵn / in tháng; (2) mọi cửa của mẻ phải mang tháng SX — form, API, migration (đỏ nếu gỡ một cửa).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { periodOfDate, periodLabel, periodDiffers, cycleKey, parseCycleKey, PERIOD_RE } from '../../../frontend/src/utils/prodPeriod'

const ROOT = join(__dirname, '../../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

describe('prodPeriod — hàm thuần', () => {
  it('tháng SX lấy sẵn = tháng dương lịch của ngày sản xuất', () => {
    expect(periodOfDate('2026-12-01')).toBe('2026-12')
    expect(periodOfDate('2027-01-31')).toBe('2027-01')
    expect(periodOfDate('')).toBe('')
    expect(periodOfDate(null)).toBe('')
    expect(periodOfDate('2026-13-01')).toBe('')
    expect(periodOfDate('2026-12')).toBe('')
  })
  it('in tháng dạng MM/YYYY', () => {
    expect(periodLabel('2026-12')).toBe('12/2026')
    expect(periodLabel('2026-1')).toBe('')
    expect(periodLabel(null)).toBe('')
  })
  it('chỉ báo "khác" khi người mở mẻ tự chọn tháng khác tháng của ngày', () => {
    expect(periodDiffers('2026-11', '2026-12-01')).toBe(true)
    expect(periodDiffers('2026-12', '2026-12-01')).toBe(false)
    expect(periodDiffers(null, '2026-12-01')).toBe(false)
  })
  it('khoá chọn chu kỳ của báo cáo tách theo tháng — cùng chu kỳ ở hai tháng là hai khoá', () => {
    expect(cycleKey('2026-12', '100')).not.toBe(cycleKey('2027-01', '100'))
    expect(parseCycleKey(cycleKey('2026-12', '100'))).toEqual({ period: '2026-12', cycle: '100' })
    expect(parseCycleKey('100')).toEqual({ period: '', cycle: '100' })
  })
  it('dạng tháng khớp ràng buộc ở DB', () => {
    expect(PERIOD_RE.test('2026-00')).toBe(false)
    expect(PERIOD_RE.test('2026-12')).toBe(true)
    expect(read('backend/migrations/20261201c_mes_month_period.sql')).toContain(`CHECK (prod_period ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')`)
  })
})

describe('prodPeriod — mọi cửa của mẻ mang tháng SX', () => {
  const mig = read('backend/migrations/20261201c_mes_month_period.sql')
  it('DB: duy nhất theo tháng SX, không còn duy nhất mãi mãi trong kho', () => {
    expect(mig).toContain('(warehouse_id, prod_period, batch_code)')
    expect(mig).toContain('(warehouse_id, prod_period, cycle, batch_no, part)')
    expect(mig).toContain('DROP CONSTRAINT IF EXISTS production_batch_warehouse_id_batch_code_key')
  })
  it('DB: số kế tiếp, kiểm trùng mã lô, báo cáo chu kỳ đều lọc theo tháng SX', () => {
    expect(mig).toContain(`WHERE warehouse_id = p_wh AND prod_period = v_period AND cycle = p_cycle AND part = v_part`)
    expect(mig).toContain(`WHERE warehouse_id = v_wh AND prod_period = v_period AND batch_code = v_code`)
    expect(mig).toContain(`AND prod_period = v_period AND batch_code = v_code AND id <> b.id`)
    expect(mig.split('cycle = p_cycle AND prod_period = v_period').length - 1).toBe(3)
    expect(mig).not.toMatch(/\(v_cycle IS NULL OR b\.cycle = v_cycle\)/)
  })
  it('API: mở mẻ, sửa mẻ, số kế tiếp, báo cáo chu kỳ, dữ liệu thô nhận tháng SX', () => {
    const c = read('backend/src/controllers/wms/productionController.ts')
    expect(c).toContain('p_period:')
    expect(c).toContain('prod_period: zPeriod.optional(),   // tháng SX')
    expect(c).toContain('if (body.prod_period !== undefined) p.prod_period = body.prod_period')
    expect(c).toContain(`...(a.period ? { p_period: a.period } : {})`)
    expect(c).toContain(`prod_period: cycle ? q.prod_period ?? null : null`)
    // quét tem tại bồn: mã lô lặp lại giữa các tháng ⇒ phải có thứ tự chọn, không lấy bừa một mẻ
    expect(c).toContain(`.order('first_filled_at', { ascending: true, nullsFirst: true }).order('prod_period', { ascending: false })`)
  })
  it('Màn: form mở mẻ có ô Tháng SX và gửi kèm; báo cáo chu kỳ chọn theo (tháng, chu kỳ)', () => {
    const f = read('frontend/src/components/wms/production/BatchFormSheet.tsx')
    expect(f).toContain('data-testid="batch-period"')
    expect(f).toContain('prod_period: period')
    expect(f).toContain('prod_period: period || undefined')
    const r = read('frontend/src/components/wms/production/CycleReport.tsx')
    expect(r).toContain('cycleKey(c.prod_period, c.cycle)')
    expect(r).toContain('prod_period: period')
  })
})
