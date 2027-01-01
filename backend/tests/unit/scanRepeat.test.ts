import { describe, it, expect } from 'vitest'
import { scanRepeat } from '../../../frontend/src/utils/scanRepeat'

describe('scanRepeat — camera giữ mở quét nhiều tem', () => {
  it('đọc lại tem vừa nhận ⇒ same; tem nhận từ trước ⇒ again; tem chưa nhận (kể cả tem vừa bị từ chối) ⇒ new', () => {
    expect(scanRepeat('A', [])).toBe('new')
    expect(scanRepeat('A', ['A'])).toBe('same')
    expect(scanRepeat('A', ['A', 'B'])).toBe('again')
    expect(scanRepeat('C', ['A', 'B'])).toBe('new')
  })
})
