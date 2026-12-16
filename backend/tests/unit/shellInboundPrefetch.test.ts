// Rà Gemini Nhập kho (16/12): khung app (Shell) nạp sẵn trang 500 dòng của danh sách Nhập kho cho MỌI tài khoản mở app — lái xe,
// người chỉ chấm công… — tốn một lượt hỏi DB nặng mỗi lần mở app cho người không bao giờ mở trang này (máy chủ có khi trả 403).
// Nay chỉ nạp sẵn khi người dùng xem được Nhập kho (quyền inbound.view, hoặc superadmin).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const shell = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'components', 'layout', 'Shell.tsx'), 'utf8')

describe('Shell — nạp sẵn danh sách Nhập kho chỉ cho người xem được', () => {
  it('lời prefetch danh sách Nhập kho nằm trong nhánh kiểm quyền inbound.view', () => {
    const call = shell.indexOf('inboundPagedQueryOptions(')
    const importLine = shell.indexOf("from '@/api/hooks'")
    const callSite = shell.indexOf('inboundPagedQueryOptions(', importLine)
    expect(call).toBeGreaterThan(-1)
    expect(callSite).toBeGreaterThan(-1)
    // khối code ngay trước lời gọi phải là `if (… can(…, 'inbound', 'view') …) {`
    const before = shell.slice(Math.max(0, callSite - 400), callSite)
    const gate = before.lastIndexOf('if (')
    expect(gate, 'không thấy nhánh if trước lời prefetch').toBeGreaterThan(-1)
    expect(before.slice(gate)).toMatch(/^if \([^\n]*can\([^\n]*'inbound', 'view'\)[^\n]*\) \{/)
  })
})
