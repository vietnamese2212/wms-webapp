// C151 (1/12): lựa chọn trong ô chọn bị cắt "…" (form Mở mẻ — ô chọn bồn rộng 176 px, "còn chỗ 5.000 L · trống" và chữ gợi ý bị cắt).
// User: "các lựa chọn không được phép …". Lựa chọn + ô đang chọn của các ô chọn dùng chung phải XUỐNG DÒNG, không cắt.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const src = (f: string) => readFileSync(path.join(__dirname, '../../../frontend/src/components/shared', f), 'utf8')

describe('ô chọn dùng chung không cắt "…"', () => {
  it('SingleSelect: không còn truncate / text-ellipsis ở lựa chọn lẫn ô đang chọn', () => {
    expect(src('SingleSelect.tsx')).not.toMatch(/(?<![\w-])(truncate|text-ellipsis|line-clamp-\d)(?![\w-])/)
  })
  it.each(['WarehouseSingleSelect.tsx', 'WarehouseMultiSelect.tsx', 'MultiSelectFilter.tsx'])('%s: dòng lựa chọn trong menu không truncate', f => {
    expect(src(f)).not.toMatch(/text-slate-700 flex-1 truncate/)
  })
})
