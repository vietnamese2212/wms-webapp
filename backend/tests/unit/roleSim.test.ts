// GIẢ LẬP VAI TRÒ (25/12): chỉ superadmin trong DB bật được; phiên giả lập không còn cờ superadmin; mất cờ thì vai giả lập hết hiệu lực.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import jwt from 'jsonwebtoken'

process.env.JWT_SECRET = 'test'
const h = vi.hoisted(() => ({ emp: {} as Record<string, unknown>, title: null as Record<string, unknown> | null, audit: [] as unknown[] }))
vi.mock('../../src/lib/supabase', () => {
  const rows = (t: string, one: boolean) => {
    if (t === 'Employee') return { data: one ? h.emp : [h.emp], error: null }
    if (t === 'JobTitle') return { data: h.title, error: null }
    if (t === 'Warehouse') return { data: one ? { name: 'Kho A' } : [{ id: 'w1', name: 'Kho A' }], error: null }
    if (t === 'TransportCompany') return { data: { name: 'Nhà xe X' }, error: null }
    return { data: [], error: null }
  }
  const q = (t: string, one = false): unknown => new Proxy({}, { get: (_o, k) => k === 'then'
    ? (ok: (v: unknown) => unknown) => Promise.resolve(rows(t, one)).then(ok)
    : (...a: unknown[]) => { if (k === 'insert') h.audit.push(a[0]); return q(t, one || k === 'maybeSingle' || k === 'single') } })
  const supabase = { from: (t: string) => q(t), rpc: async () => ({ data: null, error: null }) }
  return { supabase, db: supabase }
})
type Out = { status: number; body: { success: boolean; data?: { token: string; user: Record<string, unknown> }; error?: { code: string } } }
const call = async (fn: 'startRoleSim' | 'stopRoleSim' | 'me', user: unknown, body: unknown = {}): Promise<Out> => {
  const c = await import('../../src/controllers/auth/authController')
  const out = { status: 200 } as Out
  const res = { status(s: number) { out.status = s; return res }, json(b: never) { out.body = b; return res } }
  await c[fn]({ user, body, ip: '' } as never, res as never)
  return out
}
const claims = (o: Out) => jwt.decode(o.body.data!.token) as Record<string, unknown> & { sim?: Record<string, unknown> }
const BODY = { job_title_id: 'j1', warehouse_scope: 'ASSIGNED', warehouse_ids: ['w1'], categories: ['FG01'], ncc_id: null, plate: null }
const ME = { sub: 'e1', iat: 2_000_000_000, is_superadmin: true }

beforeEach(() => {
  h.audit = []
  h.emp = { id: 'e1', name: 'Quản trị', employee_code: 'ADM', is_active: true, deleted_at: null, job_title_id: null, warehouse_id: null, warehouse_scope: 'NATIONAL', is_superadmin: true }
  h.title = { id: 'j1', name: 'Thủ kho', module_permissions: { inventory: ['view'] }, is_driver: false, Department: { name: 'Kho', is_carrier: false } }
})

describe('giả lập vai trò', () => {
  it('phiên mang đúng quyền + phạm vi của vai, không còn cờ superadmin, vẫn đứng tên người thật', async () => {
    const r = await call('startRoleSim', ME, BODY)
    expect(claims(r)).toMatchObject({ sub: 'e1', name: 'Quản trị', is_superadmin: false, module_permissions: { inventory: ['view'] }, warehouse_scope: 'ASSIGNED', warehouse_ids: ['w1'], allowed_categories: ['FG01'] })
    expect(r.body.data?.user).toMatchObject({ is_superadmin: false, job_title_name: 'Thủ kho', role_sim: { scope_label: 'Kho A · FG01' } })
    expect(h.audit).toHaveLength(1)
  })
  it('không phải superadmin trong DB ⇒ 403, kể cả token tự nhận là superadmin', async () => {
    h.emp = { ...h.emp, is_superadmin: false }
    for (const f of ['startRoleSim', 'stopRoleSim'] as const) expect((await call(f, ME, BODY)).status).toBe(403)
  })
  it('làm mới phiên giữ vai; mất cờ superadmin hoặc chức danh bị xoá ⇒ hết giả lập', async () => {
    const sim = claims(await call('startRoleSim', ME, BODY)).sim
    const u = { ...ME, is_superadmin: false, sim }
    expect(claims(await call('me', u))).toMatchObject({ is_superadmin: false, sim: { job_title_id: 'j1' } })
    h.emp = { ...h.emp, is_superadmin: false, warehouse_scope: 'ASSIGNED' }
    const lost = claims(await call('me', u))
    expect(lost.sim).toBeUndefined(); expect(lost.is_superadmin).toBe(false); expect(lost.module_permissions).toEqual({})
    h.emp = { ...h.emp, is_superadmin: true }; h.title = null
    expect(claims(await call('me', u)).sim).toBeUndefined()
  })
  it('thoát ⇒ trở lại superadmin', async () => {
    const t = claims(await call('stopRoleSim', { ...ME, is_superadmin: false, sim: { job_title_id: 'j1' } }))
    expect(t.is_superadmin).toBe(true); expect(t.sim).toBeUndefined()
  })
  it('phạm vi trống không được hiểu là toàn quốc; nhà xe phải có công ty và không bao giờ toàn quốc', async () => {
    expect((await call('startRoleSim', ME, { ...BODY, warehouse_ids: [] })).status).toBe(422)
    h.title = { ...h.title, Department: { name: 'Nhà xe', is_carrier: true } }
    expect((await call('startRoleSim', ME, BODY)).status).toBe(422)
    expect(claims(await call('startRoleSim', ME, { ...BODY, warehouse_scope: 'NATIONAL', ncc_id: 'n1' }))).toMatchObject({ ncc_id: 'n1', warehouse_scope: 'ASSIGNED' })
  })
  // Cửa nào tự đọc chức danh của NGƯỜI GỌI từ hồ sơ thì giả lập ra kết quả của chính superadmin ⇒ phải hỏi callerJobTitleId / req.user.sim
  it('không cửa nào tự đọc chức danh người gọi mà bỏ qua vai giả lập', () => {
    const files = readdirSync(join(__dirname, '../../src'), { recursive: true }).map(String).filter(f => f.endsWith('.ts') && !/authController|roleSim|database/.test(f))
    const bad = files.filter(f => {
      const s = readFileSync(join(__dirname, '../../src', f), 'utf8')
      return /from\('Employee'\)\s*\.select\('[^']*job_title_id[^']*'\)\s*\.eq\('id', *(sub|self|u\??\.sub|req\.user\??\.sub|id\)\.maybeSingle\(\)\s+if \(error\) throw error\s+if \(!me)/.test(s)
        && !/\.sim\b/.test(s)
    })
    expect(bad).toEqual([])
  })
})
