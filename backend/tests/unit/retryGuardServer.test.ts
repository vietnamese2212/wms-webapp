import { beforeEach, describe, expect, it, vi } from 'vitest'

// C238 (02/01/2027): hai lượt cùng mã tới hai máy chủ. Lượt nào KHÔNG ghi được mã thì không được chạy xử lý — kể cả lượt đầu
// (không mang cờ bấm lại) tới sau vì máy chủ của nó còn đang khởi động.
const rpc = vi.fn()
vi.mock('../../src/lib/supabase', () => ({ db: { rpc: (...a: unknown[]) => rpc(...a) } }))
import { retryGuard } from '../../src/middlewares/retryGuard'

const KEY = '11111111-1111-4111-8111-111111111111'
async function run(state: object, headers: Record<string, string> = {}) {
  rpc.mockImplementation(async (fn: string) => ({ data: fn === 'api_retry_begin' ? state : null, error: null }))
  const h: Record<string, string> = { 'x-idem-key': KEY, ...headers }
  const out = { status: 200, body: undefined as unknown, ran: false }
  const res = { statusCode: 200, headersSent: false, set() { return res }, status(s: number) { out.status = s; res.statusCode = s; return res }, json(b: unknown) { out.body = b; return res } }
  const req = { get: (k: string) => h[k.toLowerCase()], user: { sub: 'u1' }, method: 'PATCH', originalUrl: '/api/wms/x' }
  await retryGuard(req as never, res as never, (() => { out.ran = true }) as never)
  return out
}

describe('chống ghi hai lần — máy chủ', () => {
  beforeEach(() => rpc.mockReset())
  it('ghi được mã ⇒ chạy', async () => { expect((await run({ state: 'new' })).ran).toBe(true) })
  it('lượt ĐẦU tới sau lượt bấm lại ⇒ không chạy', async () => {
    const r = await run({ state: 'running' })
    expect(r.ran).toBe(false); expect(r.status).toBe(409)
  })
  it('lượt ĐẦU tới khi lượt bấm lại đã xong ⇒ phát lại trả lời cũ, không chạy', async () => {
    const r = await run({ state: 'done', status: 201, response: { success: true, data: 7 } })
    expect(r).toMatchObject({ ran: false, status: 201, body: { success: true, data: 7 } })
  })
  it('bảng nhớ mã hỏng ⇒ lệnh ghi bình thường vẫn chạy', async () => {
    rpc.mockReset(); expect((await run(null as never)).ran).toBe(true)
  })
})
