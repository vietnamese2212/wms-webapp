// Chuyến đã HOÀN THÀNH / ĐÃ HUỶ thì các cửa sửa số trên dòng hàng đứng yên (10/12, rà Gemini OUT-03 / OUT-04).
// Bản cũ chỉ chặn PAUSED ⇒ xoá QR / lưu thủ công / gỡ bắt đầu trên chuyến đã hoàn thành = bỏ hoàn thành không cần quyền.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { closedTripError } from '../../src/controllers/wms/outboundController'

const src = readFileSync(join(__dirname, '../../src/controllers/wms/outboundController.ts'), 'utf8').replace(/\r\n/g, '\n')
const body = (name: string) => { const i = src.indexOf(`export async function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i)) }

describe('closedTripError', () => {
  it('chặn COMPLETED / CANCELLED, để yên các trạng thái khác', () => {
    expect(closedTripError('COMPLETED')).toMatch(/Bỏ hoàn thành/)
    expect(closedTripError('CANCELLED')).toBeTruthy()
    for (const s of ['PENDING', 'IN_PROGRESS', 'PAUSED', null, undefined]) expect(closedTripError(s)).toBeNull()
  })
  it.each(['deleteScanEntry', 'confirmLoosePickingItem', 'manualLooseItem', 'manualCompleteItem', 'unstartGDO'])(
    '%s gọi closedTripError', fn => { expect(body(fn)).toMatch(/closedTripError\(/) })
  it('deleteScanEntry: xoá (chiếm) dòng quét TRƯỚC rồi mới hoàn tồn — hai lượt xoá không hoàn hai lần', () => {
    const b = body('deleteScanEntry')
    const del = b.indexOf(".from('OutboundScanEntry').delete()")
    const adj = b.indexOf('adjustInventoryAtomic(')
    expect(del).toBeGreaterThan(0)
    expect(adj).toBeGreaterThan(del)
    expect(b).toMatch(/ALREADY_REMOVED/)
  })
  it('unstartGDO: hàng không tem còn số ghi tay ⇒ chặn', () => { expect(body('unstartGDO')).toMatch(/MANUAL_QTY_LEFT/) })
})
