// ST-31 (rà Gemini 15/12): phần nhặt lẻ của một dòng đơn — MỘT công thức cho cửa quét, ghi tay, lộ trình nhặt lẻ và bộ lập Việc cần làm.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { looseProgress } from '../../src/utils/looseProgress'
import { looseProgress as looseProgressFE } from '../../../frontend/src/utils/looseProgress'

const CASES = [
  // [tên, input, remaining mong đợi]
  ['đơn 120 lẻ 20, đã quét chẵn đủ 100 ⇒ còn 20 lẻ (bản cũ của bộ lập việc ra 0)', { ordered: 120, scanned: 100, loose: 20, looseScanned: 0 }, 20],
  ['quét chẵn vượt 10 ⇒ phần lẻ hiệu lực còn 10', { ordered: 120, scanned: 110, loose: 20, looseScanned: 0 }, 10],
  ['quét chẵn đủ cả đơn ⇒ hết lẻ', { ordered: 120, scanned: 120, loose: 20, looseScanned: 0 }, 0],
  ['đã nhặt lẻ 5 ⇒ còn 15', { ordered: 120, scanned: 105, loose: 20, looseScanned: 5 }, 15],
  ['chưa quét gì', { ordered: 120, scanned: 0, loose: 20, looseScanned: 0 }, 20],
  ['không có lẻ', { ordered: 50, scanned: 10, loose: 0, looseScanned: 0 }, 0],
  ['nhặt lẻ vượt phần lẻ', { ordered: 30, scanned: 30, loose: 20, looseScanned: 25 }, 0],
] as const

describe('looseProgress', () => {
  for (const [name, input, rem] of CASES) {
    it(name, () => {
      const r = looseProgress(input)
      expect(r.remaining).toBe(rem)
      expect(r.done).toBeLessThanOrEqual(r.effective)
      expect(looseProgressFE(input)).toEqual(r)   // BE ⇄ FE cùng kết quả
    })
  }
  it('bộ lập việc + 3 cửa nhặt lẻ đều gọi helper, không còn bản chép tay', () => {
    const read = (p: string) => readFileSync(join(__dirname, '../../', p), 'utf8')
    const planner = read('src/services/directedTasks.ts')
    expect(planner).not.toMatch(/loose_picking \?\? 0\) - scanned/)
    expect(planner).toMatch(/looseProgress\(/)
    expect(read('src/controllers/wms/directedWorkController.ts')).toMatch(/looseProgress\(/)
    const out = read('src/controllers/wms/outboundController.ts')
    expect(out.match(/looseProgress\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(out).not.toMatch(/regular_quota|regularQuota/)
    for (const f of ['pages/wms/LoosePickingItemDetail.tsx', 'pages/wms/LoosePickingDetail.tsx', 'pages/wms/LoosePicking.tsx', 'components/wms/GdoScanSheet.tsx']) {
      const fe = readFileSync(join(__dirname, '../../../frontend/src/', f), 'utf8')
      expect(fe, f).not.toMatch(/cartons_ordered - \w+\.loose_picking/)
      expect(fe, f).toMatch(/looseProgress\(/)
    }
  })
})
