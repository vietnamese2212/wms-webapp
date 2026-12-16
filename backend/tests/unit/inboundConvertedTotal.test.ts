// Rà Gemini Nhập kho (16/12): tổng NHIỀU MÃ ở trang Nhập kho (dòng "Vị trí hàng nhập", cột của bảng vị trí, chân trang) in chữ
// "thùng" cứng. Tổng đó là số QUY ĐỔI (summary.total_cartons = qty_entry_decimal từng mã): mã có thùng quy về thùng, mã kg / cái
// góp số gốc ⇒ gọi là "thùng" là sai đơn vị và thổi số. Nhãn chuẩn: QTY_CONVERTED_LABEL ("SL (quy đổi)") + QTY_CONVERTED_TIP.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { QTY_CONVERTED_LABEL } from '../../../frontend/src/utils/qtyUnits'

const src = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'pages', 'wms', 'Inbound.tsx'), 'utf8')

describe('Trang Nhập kho — tổng nhiều mã mang nhãn SL (quy đổi), không gọi là thùng', () => {
  it('không còn chữ "thùng" gắn cứng sau tổng totalCartons / cột "Thùng nhập"', () => {
    expect(src).not.toMatch(/totalCartons\.toLocaleString\([^)]*\)\)?\}?\s*thùng/)
    expect(src).not.toMatch(/>Thùng nhập</)
  })

  it('ba chỗ hiện tổng quy đổi dùng nhãn chuẩn, kèm giải thích ở chỗ có tooltip', () => {
    expect(QTY_CONVERTED_LABEL).toBe('SL (quy đổi)')
    expect(src).toMatch(/import \{[^}]*QTY_CONVERTED_LABEL[^}]*QTY_CONVERTED_TIP[^}]*\} from '@\/utils\/qtyUnits'/)
    expect(src).toMatch(/Vị trí hàng nhập[^\n]*<span title=\{QTY_CONVERTED_TIP\}>\{QTY_CONVERTED_LABEL\} \{totalCartons/)
    expect(src).toMatch(/<th [^>]*title=\{QTY_CONVERTED_TIP\}>\{QTY_CONVERTED_LABEL\}<\/th>/)
    expect(src).toMatch(/right=\{`\$\{totalPallets\} pallet · \$\{QTY_CONVERTED_LABEL\} \$\{totalCartons/)
  })
})
