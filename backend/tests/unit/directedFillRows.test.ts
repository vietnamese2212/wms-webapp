// ST-45 (4) (rà Gemini 10/12, sửa 15/12) — Việc cần làm:
//  (a) dòng FILL mang id ô lấy / ô đặt để `reorderCrossTripPickup` đo đường được (thiếu thì dòng FILL không bao giờ được
//      "nhặt dọc đường");
//  (b) nút "Tất cả" đếm mọi việc đang mở (cả việc người khác cầm), không phải Của tôi + Chưa ai nhận.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { fillRowsOfWarehouse } from '../../src/controllers/wms/directedWorkController'

describe('fillRowsOfWarehouse', () => {
  it('dòng FILL có from_location_id + drop_location_id', async () => {
    h.db = fakeDb({ FillTask: [{
      id: 't1', fill_order_id: 'o1', warehouse_id: 'wh1', status: 'PENDING', 'order.status': 'PENDING',
      target_date: '2026-12-15', material_id: 'm1', material_code: 'M1', material_name: 'Mã 1', required_date: '2026-12-01',
      required_pallets: 1, scanned_pallets: 0, qty_base: 10, qty_done_base: 0,
      from_location_id: 'L-RSV', from_location_code: 'A-01', to_location_id: 'L-PF', to_location_code: 'PF-01',
      assignee_id: null, assignee_name: null, created_by: 'Hệ thống', material: null, order: { order_code: 'F1', status: 'PENDING' },
    }] })
    const rows = await fillRowsOfWarehouse('wh1', null)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'FILL', from_location_id: 'L-RSV', drop_location_id: 'L-PF' })
  })
})

describe('DirectedWork — nút "Tất cả"', () => {
  it('đếm scopeCount.all', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'frontend', 'src', 'pages', 'wms', 'DirectedWork.tsx'), 'utf8')
    const line = src.split('\n').find(l => l.includes("k: 'all'") && l.includes("label: 'Tất cả'")) ?? ''
    expect(line).toContain('n: scopeCount.all')
  })
})
