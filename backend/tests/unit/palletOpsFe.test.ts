// ST-46 (4) (rà Gemini 10/12, sửa 15/12) — màn Dồn / Tách pallet:
//  (a) ba hook Dồn / Gỡ nhóm / Tách chỉ làm mới 'pallet-ops-log', quên 'pallet-ops-paged' (tab Lịch sử) — chỉ Hoàn tác có đủ;
//  (b) luật cất hàng CHẶN ⇒ BE trả 422 nhưng màn không có hộp chọn lý do vượt luật ⇒ người có quyền duyệt cũng kẹt.
// Đọc nguồn FE (vitest của backend không chạy React) — đủ để bản sửa không bị gỡ âm thầm.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const FE = join(__dirname, '..', '..', '..', 'frontend', 'src')
const hooks = readFileSync(join(FE, 'api', 'hooks.ts'), 'utf8')
const page = readFileSync(join(FE, 'pages', 'wms', 'PalletOps.tsx'), 'utf8')
const fnBody = (src: string, name: string): string => {
  const i = src.indexOf(`export function ${name}(`)
  if (i < 0) return ''
  const j = src.indexOf('\nexport ', i + 10)
  return src.slice(i, j < 0 ? undefined : j)
}

describe('hook thao tác pallet làm mới cả hai danh sách lịch sử', () => {
  it('invalidatePalletOps gồm pallet-ops-log + pallet-ops-paged', () => {
    const i = hooks.indexOf('function invalidatePalletOps(')
    expect(i).toBeGreaterThan(0)
    const body = hooks.slice(i, hooks.indexOf('\n}', i))
    expect(body).toContain("['pallet-ops-log']")
    expect(body).toContain("['pallet-ops-paged']")
  })
  for (const h of ['useMergePallets', 'useUngroupPallets', 'useSplitPallet', 'useUndoPalletOp']) {
    it(`${h} gọi invalidatePalletOps`, () => {
      expect(fnBody(hooks, h)).toMatch(/invalidatePalletOps\(qc\)/)
    })
  }
})

describe('màn Dồn / Tách có hộp lý do vượt luật cất hàng', () => {
  it('dùng usePutawayGate và dựng gợi ý từ lỗi 422 kèm mã vi phạm', () => {
    expect(page).toMatch(/usePutawayGate\(/)
    expect(page).toMatch(/PUTAWAY_VIOLATION/)
    expect(page).toMatch(/er\.blocked/)
  })
  it('Dồn và Tách đều gửi kèm lý do (putGate.arg) và khoá nút tới khi chọn lý do', () => {
    expect((page.match(/\.\.\.putGate\.arg/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect((page.match(/!putGate\.ok/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect((page.match(/\{putGate\.box\}/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
})
