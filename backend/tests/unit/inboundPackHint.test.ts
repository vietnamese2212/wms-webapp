// Rà Gemini Nhập kho (16/12): ô số lượng của form Nhập NCC / Nhập nhiều mã / Sửa nhóm mất dòng gợi ý "50 bao" của mã cân / đong
// (đường 1 bao = 20 kg). Trang tự chép MatUnits chỉ 3 trường (base_unit, entry_unit, units_per_carton) ⇒ mất id / mã hàng / quy cách
// gợi ý, packFields không tra được gợi ý đã nạp lúc khởi động. Nay dùng matUnitsOf chung (utils/qtyUnits) giữ đủ trường.
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { matUnitsOf, qtyPackHint, setPackHints, isPackHintMaterial } from '../../../frontend/src/utils/qtyUnits'

afterEach(() => setPackHints([]))

describe('matUnitsOf — giữ đủ trường cho dòng gợi ý quy cách', () => {
  it('dòng API ô chọn mã (bản lite: có id + mã, không có pack_*) — gợi ý tra theo id / mã đã nạp lúc khởi động', () => {
    setPackHints([{ id: 'm-duong', material_code: 'DUONG01', pack_unit: 'BAO', pack_size: 20 }])
    const lite = { id: 'm-duong', material_code: 'DUONG01', base_unit: 'KG', entry_unit: null, units_per_carton: null, short_name: 'Đường', category: 'RM01' }
    const mu = matUnitsOf(lite)
    expect(mu).toMatchObject({ id: 'm-duong', material_code: 'DUONG01', base_unit: 'KG' })
    expect(isPackHintMaterial(mu)).toBe(true)
    expect(qtyPackHint(1000, mu)).toBe('50 bao')
  })

  it('dòng mang sẵn pack_unit / pack_size: giữ nguyên', () => {
    const mu = matUnitsOf({ base_unit: 'KG', pack_unit: 'BAO', pack_size: 25 })
    expect(qtyPackHint(100, mu)).toBe('4 bao')
  })

  it('mã thùng + hộp và null giữ hành vi cũ', () => {
    expect(matUnitsOf(null)).toBeNull()
    expect(matUnitsOf(undefined)).toBeNull()
    expect(matUnitsOf({ base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 48 })).toMatchObject({ base_unit: 'HOP', entry_unit: 'CAR', units_per_carton: 48 })
  })

  it('trang Nhập kho dùng matUnitsOf chung, không tự chép bản 3 trường', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'pages', 'wms', 'Inbound.tsx'), 'utf8')
    expect(src).not.toMatch(/const matUnitsOf\s*=/)
    expect(src).toMatch(/import \{[^}]*\bmatUnitsOf\b[^}]*\} from '@\/utils\/qtyUnits'/)
  })
})
