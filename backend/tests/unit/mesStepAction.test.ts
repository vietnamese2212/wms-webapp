// BƯỚC ĐANG SÁNG ⇒ NÚT (28/12). Bấm bước phải chạy đúng nút của bước đó; bước ở bồn chỉ lấy nút chính, không lấy việc quản trị trong ⋮.
import { describe, it, expect } from 'vitest'
import { actionsOfStep } from '../../../frontend/src/utils/mesStepAction'

const A = (key: string, admin?: boolean) => ({ key, ...(admin ? { admin } : {}) })
const ALL = [A('ok-lead'), A('ok-qa'), A('log'), A('consume'), A('label'), A('pour'), A('fill'), A('tank-qa-T01'), A('tank-move-T01'), A('tank-move-T02'), A('tank-draw-T09'),
  A('tank-run-T08'), A('tank-qa-T05', true), A('tank-discard-T01', true), A('close'), A('edit', true), A('cancel', true)]
const keys = (step: string, tanks?: string[], list = ALL) => actionsOfStep(step, list, tanks && new Set(tanks)).map(a => a.key)

describe('bước ⇒ nút', () => {
  it.each([['lead', 'ok-lead'], ['qa', 'ok-qa'], ['log', 'log'], ['rm', 'consume'], ['label', 'label'], ['pour', 'pour'], ['fill', 'fill'], ['close', 'close']])('%s ⇒ %s', (step, key) =>
    expect(keys(step)).toEqual([key]))
  it('QA bồn ⇒ chỉ bồn đang chờ chấm; bồn đã chấm (nút nằm trong ⋮) không tính', () => expect(keys('tankqa')).toEqual(['tank-qa-T01']))
  it('chuyển chặng: dịch ở hai bồn ⇒ hai lựa chọn; chỉ tính bồn đứng ở chặng ngay trước', () => {
    expect(keys('stage-1', ['T01', 'T02'])).toEqual(['tank-move-T01', 'tank-move-T02'])
    expect(keys('stage-2', ['T02'])).toEqual(['tank-move-T02'])
  })
  it('rót: "Xác nhận rót" hoặc mở trang sổ máy đang rót', () => expect(keys('draw', ['T08', 'T09'])).toEqual(['tank-draw-T09', 'tank-run-T08']))
  it('mẻ đã nạp: "Nạp thêm vào bồn", "In lại tem" là việc quản trị ⇒ bước không bấm vào đó', () => {
    expect(keys('fill', undefined, [A('fill', true)])).toEqual([]); expect(keys('label', undefined, [A('label', true)])).toEqual([])
  })
  it('bước lạ hoặc bước lập mẻ ⇒ không có nút', () => { expect(keys('make')).toEqual([]); expect(keys('')).toEqual([]) })
})
