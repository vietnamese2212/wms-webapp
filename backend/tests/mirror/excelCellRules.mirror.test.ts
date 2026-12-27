// Luật đọc ô Excel: cửa đọc file ở máy chủ và cửa đọc file ngay trong trình duyệt (Đặt lịch xe) phải cùng một luật ⇒ hai bản y hệt nhau.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
const read = (p: string) => readFileSync(path.resolve(__dirname, '../../..', p), 'utf8').replace(/\r\n/g, '\n')
describe('excelCellRules BE ⇄ FE', () => {
  it('hai bản giống hệt từng dòng', () => expect(read('frontend/src/utils/excelCellRules.ts')).toBe(read('backend/src/utils/excelCellRules.ts')))
})
