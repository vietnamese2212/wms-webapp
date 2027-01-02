import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// C240 (02/01/2027): cột "Số xe" hẹp hơn mã chuyến ⇒ trên điện thoại từ chuyến thứ 10 chỉ còn "…_1…", không phân biệt được chuyến.
// Mã dài nhất: kho 8 số + _X_ + ngày 6 + _ + số thứ tự 4 = 22 ký tự; chữ đều 10px ≈ 6,02px mỗi ký tự; lề ô 16px.
const need = Math.ceil(22 * 6.02 + 16)
it.each(['LoosePicking.tsx', 'Outbound.tsx'])('%s: cột Số xe đủ chỗ cho cả mã', (f) => {
  const src = readFileSync(join(__dirname, '../../../frontend/src/pages/wms', f), 'utf8')
  const w = Number(/id: 'code',\s*label: 'Số xe',\s*w: (\d+)/.exec(src)?.[1])
  expect(w).toBeGreaterThanOrEqual(need)
})
