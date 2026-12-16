// Rà Gemini 10/12 — Nhập kho, kế hoạch nhập:
//  (1) tính lại tổng lệnh xe bỏ qua lỗi đọc ⇒ "lệnh không còn dòng" ⇒ TỰ HUỶ lệnh PENDING + nhả khung giờ chỉ vì một lần đọc hết giờ;
//  (2) ngày rác ở danh sách kế hoạch ⇒ 500 (lỗi ném từ hàm phân trang mất mã Postgres) — nay 400;
//  (3) mọi catch của controller trả 500 bằng String(e) — nay failAny đọc mã lỗi.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { fakeReqRes } from '../helpers/fakeDb'
import { pgError } from '../../src/utils/pagination'

type Res = { data: unknown; error: null | { message: string; code: string }; count?: number }
const h = vi.hoisted(() => ({ db: null as unknown, log: [] as { table: string; ops: string[]; args: unknown[][] }[] }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

/** DB giả tối thiểu: ghi lại chuỗi lệnh của mỗi truy vấn, kết quả do `answer` quyết. */
function stubDb(answer: (table: string, ops: string[], args: unknown[][]) => Res) {
  return {
    from(table: string) {
      const ops: string[] = [], args: unknown[][] = []
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'insert', 'update', 'delete', 'upsert', 'eq', 'neq', 'in', 'is', 'gte', 'lte', 'order', 'range', 'limit', 'single', 'maybeSingle', 'or'])
        chain[m] = (...a: unknown[]) => { ops.push(m); args.push(a); return chain }
      chain.then = (ok: (r: Res) => unknown, ko?: (e: unknown) => unknown) => {
        h.log.push({ table, ops, args })
        return Promise.resolve(answer(table, ops, args)).then(ok, ko)
      }
      return chain
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  }
}

describe('kế hoạch nhập: lỗi đọc không được thành "lệnh rỗng"', () => {
  it('xoá một dòng mà lần đọc lại dòng còn lại hết giờ ⇒ báo lỗi, KHÔNG huỷ lệnh xe', async () => {
    h.log = []
    h.db = stubDb((t, ops) => {
      if (t === 'inbound_plan_lines' && ops.includes('single')) return { data: { id: 'L1', tms_order_id: 'o1', warehouse_id: 'wh1', warehouse_type: 'RM01' }, error: null }
      if (t === 'inbound_plan_lines' && ops[0] === 'delete') return { data: null, error: null }
      if (t === 'inbound_plan_lines' && ops.includes('neq')) return { data: null, error: { message: 'canceling statement due to statement timeout', code: '57014' } }
      if (t === 'inbound_plan_lines') return { data: null, error: null, count: 1 }
      if (t === 'TmsOrder' && ops[0] === 'select') return { data: { status: 'PENDING' }, error: null }
      return { data: [], error: null }
    })
    const { deletePlanLine } = await import('../../src/controllers/wms/inboundPlanController')
    const { req, res } = fakeReqRes({ params: { id: 'L1' }, user: { name: 'Điều phối', warehouse_scope: 'NATIONAL', warehouse_ids: [] } })
    await deletePlanLine(req, res)
    const cancelled = h.log.some(q => q.table === 'TmsOrder' && q.ops[0] === 'update' && (q.args[0][0] as { status?: string }).status === 'CANCELLED')
    expect(cancelled).toBe(false)
    expect(res.statusCode).toBeGreaterThanOrEqual(500)
  })
  it('danh sách kế hoạch với ngày rác ⇒ 400', async () => {
    h.db = stubDb(() => ({ data: [], error: null }))
    const { listPlanLines } = await import('../../src/controllers/wms/inboundPlanController')
    const { req, res } = fakeReqRes({ query: { date_from: '2026-13-99', warehouse_id: 'wh1' }, user: { warehouse_scope: 'NATIONAL', warehouse_ids: [] } })
    await listPlanLines(req, res)
    expect(res.statusCode).toBe(400)
  })
  it('lỗi ném từ hàm phân trang giữ mã Postgres', () => {
    const e = pgError({ message: 'invalid input syntax for type date', code: '22007' })
    expect(e).toBeInstanceOf(Error)
    expect(e.code).toBe('22007')
    const src = readFileSync(path.resolve(__dirname, '../../src/utils/pagination.ts'), 'utf8')
    expect(src).not.toMatch(/throw new Error\(r\.error\.message\)/)
  })
  it('controller kế hoạch nhập không còn catch trả String(e)', () => {
    const src = readFileSync(path.resolve(__dirname, '../../src/controllers/wms/inboundPlanController.ts'), 'utf8')
    expect(src).not.toMatch(/fail\(res,\s*String\(e\)\)/)
  })
})
