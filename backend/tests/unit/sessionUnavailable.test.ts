// DB bận lúc làm mới phiên KHÔNG phải "tài khoản bị khoá" (16/12, rà Nhân sự — lớp C185).
// /auth/me trả 401 là máy khách đăng xuất ngay và xoá luôn hàng đợi quét ngoại tuyến; trả phiên với kho / quyền rỗng là mọi màn trống.
import { describe, it, expect, vi, beforeEach } from 'vitest'

process.env.JWT_SECRET = 'test'
const h = vi.hoisted(() => ({ fail: new Set<string>(), emp: {} as Record<string, unknown>, whs: [] as string[] }))
const ERR = { code: '57014', message: 'canceling statement due to statement timeout' }
vi.mock('../../src/lib/supabase', () => {
  const rows = (t: string) => (h.fail.has(t) ? { data: null, error: ERR }
    : t === 'Employee' ? { data: [h.emp], error: null }
    : t === 'UserWarehouseAccess' ? { data: h.whs.map(warehouse_id => ({ warehouse_id })), error: null }
    : t === 'JobTitle' ? { data: { name: 'Thủ kho', module_permissions: { inventory: ['view'] } }, error: null }
    : { data: { name: 'Kho' }, error: null })
  const q = (t: string): unknown => new Proxy({}, { get: (_o, k) => k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve(rows(t)).then(ok) : () => q(t) })
  const supabase = { from: (t: string) => q(t), rpc: async () => ({ data: null, error: null }) }
  return { supabase, db: supabase }
})

const run = async () => {
  const { me } = await import('../../src/controllers/auth/authController')
  const out = { status: 200, body: null as unknown as { success: boolean; data?: { token: string; user: Record<string, unknown> }; error?: { code: string } } }
  const res = { status(s: number) { out.status = s; return res }, json(b: never) { out.body = b; return res } }
  await me({ user: { sub: 'e1', iat: 2_000_000_000 } } as never, res as never)
  return out
}

beforeEach(() => { h.fail.clear(); h.whs = ['w1']; h.emp = { id: 'e1', name: 'A', is_active: true, deleted_at: null, job_title_id: 'j1', warehouse_id: 'w1', warehouse_scope: 'ASSIGNED' } })

describe('/auth/me khi DB bận', () => {
  it('bình thường: phát phiên mới đủ kho + quyền', async () => {
    const r = await run()
    expect(r.status).toBe(200)
    expect(r.body.data?.user).toMatchObject({ warehouse_ids: ['w1'], module_permissions: { inventory: ['view'] }, warehouse_id: 'w1' })
  })
  it.each(['Employee', 'UserWarehouseAccess', 'JobTitle'])('đọc %s lỗi ⇒ 503 (máy khách giữ phiên), không 401, không phát phiên thiếu', async t => {
    h.fail.add(t)
    const r = await run()
    expect(r.status).toBe(503)
    expect(r.body.success).toBe(false)
  })
  it('tài khoản bị khoá hoặc đã xoá ⇒ 401', async () => {
    h.emp = { ...h.emp, is_active: false }
    expect((await run()).status).toBe(401)
    h.emp = { ...h.emp, is_active: true, deleted_at: '2026-12-01' }
    expect((await run()).status).toBe(401)
  })
  it('kho chính cũ không còn được giao ⇒ bỏ khỏi phiên', async () => {
    h.whs = ['w2']
    expect((await run()).body.data?.user.warehouse_id).toBeNull()
  })
})
