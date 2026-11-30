// C149 (30/11): form Mở mẻ — ô mã đã chọn chỉ in MÃ, thiếu TÊN (user: "ô mã phải in cả tên"). Nhãn lựa chọn dựng bằng hàm thuần này.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { codeNameLabel } from '../../../frontend/src/utils/codeNameLabel'

describe('codeNameLabel — nhãn lựa chọn mã hàng', () => {
  it('có tên ⇒ "mã · tên"', () => expect(codeNameLabel('ZZ-SPTHACH', 'SP thạch nha đam (base)')).toBe('ZZ-SPTHACH · SP thạch nha đam (base)'))
  it('tên trống / chỉ có khoảng trắng / null ⇒ chỉ mã, không thừa dấu chấm giữa', () => {
    expect(codeNameLabel('A1', '')).toBe('A1'); expect(codeNameLabel('A1', '   ')).toBe('A1'); expect(codeNameLabel('A1', null)).toBe('A1'); expect(codeNameLabel('A1')).toBe('A1')
  })
  it('form Mở mẻ dựng nhãn mã BTP / mã dịch bằng hàm này (nhãn chỉ có mã là lỗi cũ)', () => {
    const src = readFileSync(path.join(__dirname, '../../../frontend/src/components/wms/production/BatchFormSheet.tsx'), 'utf8')
    expect(src).toMatch(/label: codeNameLabel\(m\.material_code, /)
    expect(src).not.toMatch(/label: m\.material_code,/)
  })
})
