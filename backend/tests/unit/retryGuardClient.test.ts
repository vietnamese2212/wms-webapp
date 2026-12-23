// Nửa trình duyệt của lưới chống ghi hai lần (frontend/src/api/retryGuard.ts).
import { describe, expect, it, vi } from 'vitest'
import { withRetryGuard } from '@/api/retryGuard'

type Cfg = { method: string; url: string; data?: unknown; headers: Map<string, string> & { Authorization?: string } }
const cfg = (over: Partial<Cfg> = {}): Cfg => ({ method: 'post', url: '/wms/x', data: '{"cartons":5}', headers: new Map(), ...over })
const fail = (status?: number, code?: string) => Object.assign(new Error('x'), { isAxiosError: true, response: status ? { status, data: { error: { code } } } : undefined })
const tick = () => new Promise(r => setTimeout(r, 5))
function rig(answers: unknown[], onReplayed = () => {}) {
  const sent: { key?: string; retry?: string }[] = []
  const send = vi.fn(async (c: Cfg) => { sent.push({ key: c.headers.get('X-Idem-Key'), retry: c.headers.get('X-Idem-Retry') }); await tick()
    const a = answers.shift(); if (a instanceof Error) throw a; return a ?? { status: 200, headers: {}, data: {} } })
  const go = withRetryGuard(send as never, onReplayed) as unknown as (c: Cfg) => Promise<unknown>
  return { sent, send, go }
}

describe('chống ghi hai lần (trình duyệt)', () => {
  it('bấm đúp ⇒ một lệnh gửi, cả hai nhận cùng kết quả', async () => {
    const r = rig([]); const [a, b] = await Promise.all([r.go(cfg()), r.go(cfg())])
    expect(r.send).toHaveBeenCalledTimes(1); expect(a).toBe(b)
  })
  it('hai lệnh khác nội dung cùng lúc ⇒ gửi đủ hai, hai mã', async () => {
    const r = rig([]); await Promise.all([r.go(cfg()), r.go(cfg({ data: '{"cartons":6}' }))])
    expect(new Set(r.sent.map(s => s.key)).size).toBe(2)
  })
  it.each([['mất trả lời', fail()], ['cổng cắt 504', fail(504)], ['lượt trước đang chạy', fail(409, 'RETRY_RUNNING')]])('%s ⇒ bấm lại mang mã cũ', async (_n, e) => {
    const r = rig([e]); await expect(r.go(cfg())).rejects.toBe(e); await r.go(cfg())
    expect(r.sent[1]).toEqual({ key: r.sent[0].key, retry: '1' })
  })
  it.each([['bị từ chối 422', fail(422)], ['lỗi 500', fail(500)], ['thành công', undefined]])('%s ⇒ lần sau là lệnh mới', async (_n, e) => {
    const r = rig([e]); await r.go(cfg()).catch(() => {}); await r.go(cfg())
    expect(r.sent[1].key).not.toBe(r.sent[0].key); expect(r.sent[1].retry).toBeUndefined()
  })
  it('quá 5 phút mới bấm lại ⇒ lệnh mới', async () => {
    const r = rig([fail()]); await r.go(cfg()).catch(() => {})
    const now = Date.now(); const spy = vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60_000 + 1)
    await r.go(cfg()); spy.mockRestore(); expect(r.sent[1].retry).toBeUndefined()
  })
  it('máy chủ phát lại kết quả cũ ⇒ báo người dùng', async () => {
    const told = vi.fn(); const r = rig([{ status: 200, headers: { 'x-idem-replayed': '1' } }], told)
    await r.go(cfg()); expect(told).toHaveBeenCalledTimes(1)
  })
  it.each([['đọc', cfg({ method: 'get' })], ['quét pallet', cfg({ url: '/wms/inbound-orders/1/scan' })], ['nạp Excel', cfg({ url: '/wms/materials/upload' })], ['tệp', cfg({ data: new Uint8Array(3) })], ['thân lớn', cfg({ data: 'x'.repeat(20_001) })]])('%s ⇒ không gắn mã', async (_n, c) => {
    const r = rig([]); await Promise.all([r.go(c), r.go(c)])
    expect(r.send).toHaveBeenCalledTimes(2); expect(r.sent[0].key).toBeUndefined()
  })
  it('hai người trên cùng máy ⇒ không dùng chung mã', async () => {
    const h = (t: string) => Object.assign(new Map<string, string>(), { Authorization: t })
    const r = rig([fail()]); await r.go(cfg({ headers: h('Bearer a') })).catch(() => {}); await r.go(cfg({ headers: h('Bearer b') }))
    expect(r.sent[1].key).not.toBe(r.sent[0].key)
  })
})
