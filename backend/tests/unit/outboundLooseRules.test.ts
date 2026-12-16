// Nhặt lẻ trong vòng đời chuyến xuất (10/12, rà Gemini OUT-01 / OUT-08) — đọc mã nguồn vì hai luật nằm sâu trong controller lớn.
// Sổ: lượt SOẠN nhặt lẻ cộng vào OutboundItem.cartons_scanned (claimItemQuota / addItemScanned) nhưng chỉ trừ tồn lúc XÁC NHẬN.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const src = readFileSync(join(__dirname, '../../src/controllers/wms/outboundController.ts'), 'utf8').replace(/\r\n/g, '\n')
const fnBody = (name: string) => { const i = src.indexOf(`async function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i)) }

describe('nhặt lẻ chưa xác nhận', () => {
  it('OUT-08: "phần kho đã làm" không cộng nhặt lẻ lần hai (đã nằm trong cartons_scanned)', () => {
    expect(fnBody('heldWorkByItem')).not.toMatch(/looseUnconfirmedByItem/)
  })
  it('OUT-01: hoàn thành chuyến chặn khi còn nhặt lẻ chưa xác nhận', () => {
    const i = src.indexOf('còn ${short.length} mã chưa xuất đủ kế hoạch')
    const after = src.slice(i, i + 1500)
    expect(after).toMatch(/looseUnconfirmedByItem\(/)
    expect(after).toMatch(/LOOSE_UNCONFIRMED/)
  })
  it('cả hai cửa soạn nhặt lẻ đều cộng vào cartons_scanned (tiền đề của hai luật trên)', () => {
    expect(src).toMatch(/statusOfTotal = loose_picking_mode \? \(\) => 'IN_PROGRESS'[\s\S]{0,500}claimItemQuota\(itemId, wanted, ordered, statusOfTotal/)
    expect(src).toMatch(/Cập nhật cartons_scanned của item theo delta \(chưa complete — loose chưa xác nhận\)\s*\n\s*if \(delta !== 0\) await addItemScanned/)
  })
})
