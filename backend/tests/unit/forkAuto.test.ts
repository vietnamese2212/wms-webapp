// TỰ GHI của camera xe nâng: lỗi tự hết thì thử lại, bị từ chối thật thì chờ người; trạm vẫn thấy lượt hạ sát 0 giờ (01/01/2027).
import { describe, it, expect } from 'vitest'
import { forkFromDay, forkRetryMs } from '../../../frontend/src/utils/automationFork'
import { passing } from '../../src/controllers/wms/automationForkController'

const ERR: [number, string, boolean][] = [[500, 'X', true], [503, 'X', true], [429, 'X', true], [409, 'BUSY', true], [409, 'DUPLICATE', true],
  [409, 'NEEDS_PERSON', false], [422, 'QTY_REQUIRED', false], [422, 'LOCATION_FULL', false], [409, 'DUPLICATE_PALLET', false], [403, 'FORBIDDEN', false], [400, 'INVALID_QR', false]]
describe('tự ghi của camera xe nâng', () => {
  it('máy chủ và màn hình cùng một luật: lỗi nào tự hết, lỗi nào là từ chối', () => {
    for (const [status, code, yes] of ERR) { expect(passing({ status, code }), code).toBe(yes); expect(forkRetryMs(1, { status, code }) !== null, code).toBe(yes) }
    expect(forkRetryMs(1, { code: 'NETWORK' })).toBe(5000)
  })
  it('thử lại ba lần giãn dần rồi thôi', () => expect([1, 2, 3, 4].map(n => forkRetryMs(n, { status: 503 }))).toEqual([5000, 15000, 45000, null]))
  it('trước 12 giờ trưa (giờ Việt Nam) lấy cả hôm qua', () => {
    const at = (s: string) => forkFromDay(Date.parse(s + '+07:00'))
    expect([at('2027-01-02T00:05:00'), at('2027-01-02T11:59:00'), at('2027-01-02T12:01:00'), at('2027-01-02T23:59:00')]).toEqual(['2027-01-01', '2027-01-01', '2027-01-02', '2027-01-02'])
  })
})
