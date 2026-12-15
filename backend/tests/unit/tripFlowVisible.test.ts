// Chuỗi tình trạng xe (GET /tms/trip-flow) — 15/12: tài khoản ĐVVT trước đây thấy MỌI xe chưa gán hãng (ncc_id null), kể cả chuyến
// bán hàng chưa có lệnh. Nay dùng chung luật carrierMayTouch với mọi cửa ghi lệnh: chưa gán hãng chỉ hiện khi là lệnh CHUYỂN KHO.
import { describe, it, expect, vi } from 'vitest'
vi.mock('../../src/lib/supabase', () => ({ supabase: {}, db: {} }))
import { tripFlowVisible } from '../../src/controllers/tms/tripFlowController'

const CARRIER = { ncc_id: 'ncc-A', warehouse_scope: 'WAREHOUSE', warehouse_ids: [] as string[], is_superadmin: false }
const flow = (o: Partial<{ ncc_id: string | null; source_type: string | null; warehouse_id: string | null }>) =>
  ({ ncc_id: null, source_type: null, warehouse_id: 'wh1', ...o })

describe('tripFlowVisible', () => {
  it('ĐVVT thấy xe của hãng mình, không thấy xe hãng khác', () => {
    expect(tripFlowVisible(CARRIER, flow({ ncc_id: 'ncc-A', source_type: 'OUTBOUND' }))).toBe(true)
    expect(tripFlowVisible(CARRIER, flow({ ncc_id: 'ncc-B', source_type: 'OUTBOUND' }))).toBe(false)
  })
  it('xe chưa gán hãng: ĐVVT KHÔNG thấy, trừ lệnh chuyển kho cũ', () => {
    expect(tripFlowVisible(CARRIER, flow({ ncc_id: null, source_type: 'OUTBOUND' }))).toBe(false)
    expect(tripFlowVisible(CARRIER, flow({ ncc_id: null, source_type: null }))).toBe(false)   // chưa có lệnh vận chuyển
    expect(tripFlowVisible(CARRIER, flow({ ncc_id: null, source_type: 'TRANSFER' }))).toBe(true)
  })
  it('người theo kho: thấy kho mình và xe chưa rõ kho; NATIONAL / superadmin thấy hết', () => {
    const wh = { ncc_id: null, warehouse_scope: 'WAREHOUSE', warehouse_ids: ['wh1'], is_superadmin: false }
    expect(tripFlowVisible(wh, flow({ warehouse_id: 'wh1' }))).toBe(true)
    expect(tripFlowVisible(wh, flow({ warehouse_id: 'wh2' }))).toBe(false)
    expect(tripFlowVisible(wh, flow({ warehouse_id: null }))).toBe(true)
    expect(tripFlowVisible({ ...wh, warehouse_scope: 'NATIONAL' }, flow({ warehouse_id: 'wh2' }))).toBe(true)
    expect(tripFlowVisible({ ...wh, is_superadmin: true }, flow({ ncc_id: 'ncc-B' }))).toBe(true)
  })
})
