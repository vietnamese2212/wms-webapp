// Mọi lớp che màn phải có <BackLayer/> và nút đóng đánh dấu, nếu không nút Quay lại rời trang làm mất phần đang nhập (lib/backStack.ts).
import { readdirSync, readFileSync, statSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../../frontend/src')
const files = (d: string): string[] => readdirSync(d).flatMap(n => { const p = path.join(d, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [] })

describe('nút Quay lại đóng form', () => {
  it.each(['sheet', 'dialog'])('components/ui/%s.tsx gắn BackLayer và nút đóng', (n) => {
    const s = readFileSync(path.join(SRC, 'components/ui', `${n}.tsx`), 'utf8')
    expect(s).toMatch(/^\s*<BackLayer \/>/m)
    expect(s).toContain('Primitive.Close data-back-close')
  })
  it('không file nào khác tự dựng hộp thoại từ thư viện gốc', () => {
    const own = files(SRC).filter(f => /@radix-ui\/react-(alert-)?dialog/.test(readFileSync(f, 'utf8'))).map(f => path.basename(f)).sort()
    expect(own).toEqual(['dialog.tsx', 'sheet.tsx'])
  })
  it('Shell báo mỗi lần đổi trang', () => {
    expect(readFileSync(path.join(SRC, 'components/layout/Shell.tsx'), 'utf8')).toMatch(/useEffect\(noteLocation, \[location\]\)/)
  })
})
