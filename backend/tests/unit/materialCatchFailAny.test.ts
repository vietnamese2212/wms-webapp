// Mã hàng + Nhà máy: khối catch trả lỗi qua failAny(res, e) để lỗi Postgres do đầu vào (id sai dạng 22P02, trùng mã 23505,
// khoá ngoại 23503, quá hạn truy vấn 57014…) thành 400 / 409 / 404 / 503 có câu tiếng người — không thành "Lỗi hệ thống" 500
// rồi ghi error_logs làm cảnh báo "lỗi BE 24h" kêu oan (16/12: 13 khối catch của hai controller này trả 500 cứng cho mọi lỗi).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(__dirname, '../../src/controllers/masterdata')
const FILES = ['materialController.ts', 'manufacturerController.ts']

describe('catch của Mã hàng / Nhà máy không trả 500 cứng', () => {
  for (const f of FILES) {
    const src = readFileSync(join(DIR, f), 'utf8')
    it(`${f}: không còn fail(res, 500, …) / fail(res, String(e))`, () => {
      expect(src).not.toMatch(/\bfail\(res,\s*500\b/)
      expect(src).not.toMatch(/\bfail\(res,\s*String\(e\)/)
    })
    it(`${f}: mọi khối catch (e) đưa CẢ đối tượng lỗi cho fail (failAny / fail(res, e as …))`, () => {
      const catches = [...src.matchAll(/catch\s*\(e\)\s*\{([^}]*)\}/g)].map(m => m[1])
      expect(catches.length).toBeGreaterThan(0)
      for (const body of catches) expect(body).toMatch(/\bfailAny\(res,\s*e\)|\bfail\(res,\s*e as /)
    })
  }
})
