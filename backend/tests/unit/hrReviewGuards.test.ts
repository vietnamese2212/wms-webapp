// Lưới phần MÀN HÌNH của đợt rà Nhân sự (16/12) — phần máy chủ + DB ở gói QA 83.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { apiErrorMessage } from '../../../frontend/src/utils/apiError'

const fe = (p: string) => readFileSync(join(__dirname, '../../../frontend/src', p), 'utf8').replace(/\r\n/g, '\n')

describe('câu lỗi hiện cho người dùng', () => {
  it('ưu tiên câu của máy chủ; không bao giờ lộ câu tiếng Anh của axios', () => {
    expect(apiErrorMessage({ response: { status: 409, data: { error: { message: 'Phiếu đã phát hành' } } }, message: 'Request failed with status code 409' })).toBe('Phiếu đã phát hành')
    expect(apiErrorMessage({ response: { status: 500 }, message: 'Request failed with status code 500' }, 'Không lưu được')).toBe('Không lưu được')
    expect(apiErrorMessage({ message: 'Network Error' })).toMatch(/mạng/)
    expect(apiErrorMessage({ code: 'OFFLINE', message: 'Mất kết nối mạng — thử lại' })).toBe('Mất kết nối mạng — thử lại')
  })
  it('các màn Nhân sự không in thẳng e.message', () => {
    for (const f of ['pages/hr/Assignments.tsx', 'pages/hr/Attendance.tsx', 'pages/hr/LeaveManagement.tsx', 'pages/masterdata/hrSkillSections.tsx'])
      expect(fe(f), f).not.toMatch(/setErr\(String\(/)
  })
})

describe('màn Nhân sự', () => {
  it('danh sách nghỉ phép không mặc định chặn "đến ngày" = hôm nay (đơn xin nghỉ luôn cho ngày tới)', () => {
    const line = fe('stores/wmsFilterStore.ts').split('\n').find(l => l.startsWith('    leave: {')) ?? ''
    expect(line).toContain("to: ''")
  })
  it('Bảng công dùng MỘT giờ công chuẩn — không đóng cứng 8', () => {
    expect(fe('pages/hr/Attendance.tsx')).not.toMatch(/\b8 [+-] |\/ 8\)/)
  })
  it('form Layout khoá nút Lưu khi danh mục vị trí chưa tải xong (gửi rỗng = xoá sạch vị trí)', () => {
    expect(fe('pages/hr/Assignments.tsx')).toMatch(/saving \|\| !catalogReady/)
  })
  it('lưu từ phiếu một ngày không gỡ vị trí khỏi layout mẫu', () => {
    expect(fe('pages/hr/Assignments.tsx')).toContain('keep_others: true')
  })
})
