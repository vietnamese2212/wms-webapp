// ST-34 (rà Gemini 10/12, sửa 15/12): hàng đợi SẮP LẠI theo tồn + huỷ việc "chưa ai đụng".
//  (1) hai lượt xả cùng kho từng chạy song song trên một chuyến; lượt chết giữa chừng làm mất dòng hàng đợi đã lấy;
//  (2) "chưa ai đụng" chỉ kiểm lúc ĐỌC — xe nâng bấm ✓ Xong giữa lúc đọc và lúc huỷ thì việc vừa hạ bị huỷ luôn.
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Op = { table: string; method: string; args: unknown[] }
const h = vi.hoisted(() => ({
  ops: [] as { table: string; method: string; args: unknown[] }[],
  leaseFree: true,
  queue: [] as { material_id: string }[],
  failTasksSelect: false,
}))

vi.mock('../../src/lib/supabase', () => {
  const builder = (table: string) => {
    const log: { method: string; args: unknown[] }[] = []
    const b: Record<string, unknown> = {}
    const chain = (method: string) => (...args: unknown[]) => { log.push({ method, args }); h.ops.push({ table, method, args }); return b }
    for (const m of ['select', 'update', 'delete', 'insert', 'upsert', 'eq', 'is', 'in', 'or', 'lt', 'gt', 'order', 'limit', 'neq'])
      b[m] = chain(m)
    const result = () => {
      const has = (m: string) => log.some(l => l.method === m)
      if (table === 'wms_replan_queue' && has('delete')) return { data: h.queue, error: null }
      if (table === 'wms_tasks' && has('update')) return { data: [{ id: 't1' }], error: null }
      if (table === 'wms_tasks' && has('select')) {
        if (h.failTasksSelect) throw new Error('canceling statement due to statement timeout')
        return { data: [{ id: 't1', entry_id: 'e1', qty_base: 10, claimed_by: null, claimed_at: null, gdo_id: 'g1' }], error: null }
      }
      return { data: null, error: null }
    }
    b.maybeSingle = async () => { h.ops.push({ table, method: 'maybeSingle', args: [] }); return { data: null, error: null } }
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => {
      try { return Promise.resolve(result()).then(ok, ko) } catch (e) { return Promise.reject(e).then(ok, ko) }
    }
    return b
  }
  const supabase = {
    from: (table: string) => builder(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      h.ops.push({ table: `rpc:${name}`, method: 'rpc', args: [args] })
      if (name === 'wms_replan_take') return { data: h.leaseFree, error: null }
      return { data: null, error: null }
    },
  }
  return { supabase, db: supabase }
})

import { drainReplanQueue, replanGdoTasks, resetUntouchedTasksOfItems } from '../../src/services/directedTasks'

const updateFilters = () => {
  // Các phép lọc gắn vào câu UPDATE wms_tasks (từ 'update' tới hết chuỗi đó)
  const i = h.ops.findIndex(o => o.table === 'wms_tasks' && o.method === 'update')
  if (i < 0) return [] as Op[]
  const out: Op[] = []
  for (let k = i + 1; k < h.ops.length && h.ops[k].table === 'wms_tasks' && h.ops[k].method !== 'update'; k++) {
    if (h.ops[k].method === 'select' && out.length) break
    out.push(h.ops[k])
  }
  return out
}

describe('huỷ việc "chưa ai đụng" — điều kiện nằm ở mệnh đề GHI (ST-34 (2))', () => {
  beforeEach(() => { h.ops = []; h.leaseFree = true; h.queue = []; h.failTasksSelect = false })

  it('Sắp lại: UPDATE kèm lowered_at IS NULL, moved_at IS NULL và "không ai đang cầm"', async () => {
    await replanGdoTasks('g1', 'qa')
    const f = updateFilters()
    expect(f).toContainEqual(expect.objectContaining({ method: 'is', args: ['lowered_at', null] }))
    expect(f).toContainEqual(expect.objectContaining({ method: 'is', args: ['moved_at', null] }))
    expect(f.some(o => o.method === 'or' && String(o.args[0]).includes('claimed_by.is.null'))).toBe(true)
  })

  it('Đổi %Date: UPDATE kèm lowered_at IS NULL, moved_at IS NULL', async () => {
    await resetUntouchedTasksOfItems(['i1'], 'qa')
    const f = updateFilters()
    expect(f).toContainEqual(expect.objectContaining({ method: 'is', args: ['lowered_at', null] }))
    expect(f).toContainEqual(expect.objectContaining({ method: 'is', args: ['moved_at', null] }))
  })
})

describe('xả hàng đợi sắp lại có ổ khoá theo kho (ST-34 (1))', () => {
  beforeEach(() => { h.ops = []; h.leaseFree = true; h.queue = []; h.failTasksSelect = false })

  it('kho đang có lượt khác giữ ⇒ KHÔNG xoá hàng đợi, không sắp lại gì', async () => {
    h.leaseFree = false
    h.queue = [{ material_id: 'm1' }]
    const r = await drainReplanQueue('w1')
    expect(r).toEqual({ replanned: 0, checked: 0 })
    expect(h.ops.some(o => o.table === 'wms_replan_queue' && o.method === 'delete')).toBe(false)
  })

  it('lượt chết giữa chừng ⇒ trả các mã đã lấy về hàng đợi và nhả khoá', async () => {
    h.queue = [{ material_id: 'm1' }, { material_id: 'm2' }]
    h.failTasksSelect = true
    await expect(drainReplanQueue('w1')).rejects.toThrow(/timeout/)
    const up = h.ops.find(o => o.table === 'wms_replan_queue' && o.method === 'upsert')
    expect((up?.args[0] as { material_id: string }[] | undefined)?.map(x => x.material_id)).toEqual(['m1', 'm2'])
    expect(h.ops.some(o => o.table === 'rpc:wms_replan_release')).toBe(true)
  })
})
