// Rà Gemini Nhập kho (16/12): kho BẮT BUỘC cất đúng quy tắc ⇒ máy chủ trả 422 PUTAWAY_VIOLATION; người có quyền "duyệt cất khác quy
// tắc" gửi lại kèm putaway_override_reason là qua. Máy chủ nhận trường này ở cửa nhận hàng lẻ trả về, tạo nhóm và sửa nhóm "Nhập
// nhiều mã", nhưng ba màn đó KHÔNG BAO GIỜ gửi ⇒ người có quyền cũng kẹt ở câu lỗi. Nay cả ba mở hộp hai lối thoát dùng chung
// (PutawayViolationBox — như màn quét nhập) và gửi lại kèm lý do.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { putawayViolationOf } from '../../../frontend/src/utils/putaway'

const root = join(__dirname, '..', '..', '..')
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8')
const between = (src: string, start: string, end: string) => {
  const i = src.indexOf(start)
  if (i < 0) return ''
  const j = src.indexOf(end, i + start.length)
  return src.slice(i, j < 0 ? undefined : j)
}

describe('Duyệt cất khác quy tắc — màn trả về / Nhập nhiều mã gửi được lý do', () => {
  it('putawayViolationOf: chỉ nhận đúng lỗi PUTAWAY_VIOLATION của máy chủ', () => {
    const ax = (code: string, message = 'Vị trí A1 đã đầy.') => ({ response: { data: { error: { code, message } } } })
    expect(putawayViolationOf(ax('PUTAWAY_VIOLATION'))).toBe('Vị trí A1 đã đầy.')
    expect(putawayViolationOf(ax('PUTAWAY_VIOLATION', ''))).toBeTruthy()
    expect(putawayViolationOf(ax('FORBIDDEN'))).toBeNull()
    expect(putawayViolationOf(ax('PUTAWAY_REASON_REQUIRED'))).toBeNull()
    expect(putawayViolationOf(new Error('Network Error'))).toBeNull()
    expect(putawayViolationOf(null)).toBeNull()
    expect(putawayViolationOf(undefined)).toBeNull()
  })

  it('máy chủ nhận putaway_override_reason ở cả ba cửa (đầu kia của cặp)', () => {
    const ret = read('backend', 'src', 'controllers', 'wms', 'inboundReturnController.ts')
    const inb = read('backend', 'src', 'controllers', 'wms', 'inboundController.ts')
    expect(between(ret, 'export const zReturnLoose', '})')).toMatch(/putaway_override_reason/)
    expect(between(inb, 'export const zCreateGroup', 'lines:')).toMatch(/putaway_override_reason/)
    expect(between(inb, 'export const zGroupPatch', '.refine')).toMatch(/putaway_override_reason/)
  })

  it('Nhận hàng lẻ trả về: gửi lý do + mở hộp chọn lý do khi bị từ chối', () => {
    const src = read('frontend', 'src', 'components', 'wms', 'InboundReturnPanel.tsx')
    const save = between(src, 'async function saveLoose(', '\n  }\n')
    expect(save).toMatch(/async function saveLoose\(reason\?: string\)/)
    expect(save).toMatch(/recv\.mutateAsync\(\{[^}]*putaway_override_reason: reason/)
    expect(save).toMatch(/putawayViolationOf\(e\)/)
    expect(src).toMatch(/<PutawayViolationBox[\s\S]{0,200}onReason=\{code => void saveLoose\(code\)\}/)
    expect(src).toMatch(/can\(perms, 'inbound', 'putaway_override'\)/)
  })

  it('Nhập nhiều mã (tạo / sửa nhóm): đổi vị trí nhóm + thêm mã đều gửi lý do, lỗi chặn mở hộp chọn lý do', () => {
    const src = read('frontend', 'src', 'pages', 'wms', 'Inbound.tsx')
    const body = between(src, 'async function handleMultiSubmit(', '\n  async function handleNccSubmit(')
    expect(body).toMatch(/async function handleMultiSubmit\(overrideReason\?: string\)/)
    expect(between(body, 'patchGroup.mutateAsync(', 'await Promise.all(')).toMatch(/putaway_override_reason: overrideReason/)
    expect(between(body, 'createGroupAsync(', 'lines:')).toMatch(/putaway_override_reason: overrideReason/)
    expect(body).toMatch(/putawayViolationOf\(e\)/)
    expect(src).toMatch(/<PutawayViolationBox[\s\S]{0,300}onReason=\{code => void handleMultiSubmit\(code\)\}/)
    expect(src).toMatch(/can\([^)]*'inbound', 'putaway_override'\)/)
  })

  it('Nhập SX (một mã, cùng form): tạo phiếu với vị trí bị chặn cũng chọn được lý do', () => {
    const src = read('frontend', 'src', 'pages', 'wms', 'Inbound.tsx')
    const body = between(src, 'function handleFactorySubmit(', '\n  }\n')
    expect(body).toMatch(/function handleFactorySubmit\(overrideReason\?: string\)/)
    expect(body).toMatch(/putaway_override_reason: overrideReason/)
    // nút gọi qua arrow — truyền thẳng handler thì sự kiện click thành "lý do"
    expect(src).not.toMatch(/onClick=\{handleFactorySubmit\}/)
    expect(src).toMatch(/<PutawayViolationBox[\s\S]{0,300}onReason=\{code => handleFactorySubmit\(code\)\}/)
  })

  it('hook sửa nhóm / tạo phiếu khai trường lý do (không thì tsc chặn màn gửi)', () => {
    const hooks = read('frontend', 'src', 'api', 'hooks.ts')
    const acts = between(hooks, 'export function useInboundGroupActs(', '\nexport ')
    expect(between(acts, 'const patch = useMutation(', 'onSuccess')).toMatch(/putaway_override_reason\?: string/)
    expect(between(hooks, 'export function useCreateInboundOrder(', 'onSuccess')).toMatch(/putaway_override_reason\?: string/)
  })
})
