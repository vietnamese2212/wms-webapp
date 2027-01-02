import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// C236 (02/01): chuyến đã hoàn thành rồi mới sinh lệnh chuyển kho, nên một lời gọi DB hỏng mà không ai nhìn tới là kho nhận
// không thấy hàng và không có dấu vết nào. Đọc thẳng nguồn: trong hàm này, mọi lời gọi phải lấy `error` ra và ghi lại.
const src = readFileSync(join(__dirname, '../../src/controllers/wms/outboundController.ts'), 'utf8').replace(/\r\n/g, '\n')
const from = src.indexOf('async function maybeAutoCreateTransferOrder(')
const body = src.slice(from, src.indexOf('\n}\n', from))

describe('lệnh chuyển kho tự sinh — không nuốt lỗi', () => {
  it('tìm thấy hàm', () => { expect(from).toBeGreaterThan(0); expect(body.length).toBeGreaterThan(2000) })
  it('mọi lệnh GHI và ba lệnh đọc quyết định đều nhận error', () => {
    const bare = body.split('\n').filter(l => /^\s*await supabase\b/.test(l))
    expect(bare.length, bare.join('\n')).toBeLessThanOrEqual(1)   // còn một: cập nhật biển số phụ của lệnh đã có
    for (const step of ['đọc chuyến', 'đọc lệnh đang có', 'đọc đơn của chuyến', 'tạo lệnh', 'gắn kho nhận', 'ghi xe của lệnh']) expect(body).toContain(`lost('${step}'`)
  })
})
