// 22/12/2026 — ô SỐ của phiếu theo dõi mẻ chỉ nhận số (vận hành thử: "chưa đo" lọt vào ô số bắt buộc).
// Cửa PUT trọn phiếu kiểm bằng processNumCellError; cửa ghi từng ô kiểm trong hàm DB mes_log_cell (gói QA 63 [16l3]).
import { describe, it, expect } from 'vitest'
import { processCellKind, processNumCellError, type ProcessBlock } from '../../src/utils/processBlocks'
import { parseVnNumber } from '../../src/utils/vnNumber'

const blocks: ProcessBlock[] = [
  { type: 'fields', title: 'A', fields: [{ key: 'temp', label: 'Nhiệt độ', kind: 'num', min: 80, max: 95 }, { key: 'start', label: 'Bắt đầu', kind: 'time' }, { key: 'note', label: 'Ghi chú', kind: 'text' }] },
  { type: 'grid', key: 'wash', title: 'Rửa', rows: 3, cols: [{ key: 's1' }], cells: [{ key: 't', kind: 'time' }, { key: 'v', kind: 'num' }] },
]
const isNum = (v: string) => parseVnNumber(v) != null

describe('processCellKind — cùng cách tra với mes_log_cell', () => {
  it('ô nhóm và ô bảng theo dõi', () => {
    expect(processCellKind(blocks, 'temp')).toBe('num')
    expect(processCellKind(blocks, 'start')).toBe('time')
    expect(processCellKind(blocks, 'wash_2_s1_v')).toBe('num')
    expect(processCellKind(blocks, 'wash_2_s1_t')).toBe('time')
  })
  it('ô không có trên phiếu', () => {
    expect(processCellKind(blocks, 'nope')).toBeNull()
    expect(processCellKind(blocks, 'wash_4_s1_v')).toBeNull()   // quá số lần
    expect(processCellKind(blocks, 'wash_1_s9_v')).toBeNull()   // cột lạ
  })
})

describe('processNumCellError — ô số chỉ nhận số', () => {
  it('chữ trong ô số ⇒ lỗi', () => {
    expect(processNumCellError(blocks, { temp: 'chưa đo' }, isNum)).toMatch(/chỉ nhận số/)
    expect(processNumCellError(blocks, { wash_1_s1_v: 'mười hai' }, isNum)).toMatch(/mười hai/)
  })
  it('số kiểu Việt Nam, số ngoài ngưỡng, ô trống, ô chữ / giờ ⇒ hợp lệ', () => {
    expect(processNumCellError(blocks, { temp: '12,5', wash_1_s1_v: '1.250,5' }, isNum)).toBeNull()
    expect(processNumCellError(blocks, { temp: '120' }, isNum)).toBeNull()   // ngoài ngưỡng vẫn lưu, màn hình tô đỏ
    expect(processNumCellError(blocks, { temp: '  ', note: 'chưa đo', start: '07:30' }, isNum)).toBeNull()
  })
})
