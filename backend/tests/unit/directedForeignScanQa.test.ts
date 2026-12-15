// ST-45 (5) (rà Gemini 10/12, sửa 15/12): chuyến khác lấy mất pallet đã ghim ⇒ đổi ghim sang pallet TƯƠNG ĐƯƠNG cùng ô cùng
// date. Pallet QA đang giữ không tương đương — bản cũ chỉ xét còn hàng nên ghim sang pallet bị giữ.
import { describe, it, expect, vi } from 'vitest'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))
import { skipTasksOnForeignScan } from '../../src/services/directedTasks'
import { clearQaStatusCache } from '../../src/services/qaStatus'

const pallet = (id: string, code: string, extra: Record<string, unknown> = {}) => ({
  id, pallet_code: code, location_id: 'L1', material_id: 'm1', production_date: '2026-11-01T00:00:00', expiry_date: null,
  batch: null, qa_status_id: null, status: 'IN_STOCK', cartons_remaining: 10, cartons_imported: 10, cartons_reserved: 0, ...extra,
})

describe('skipTasksOnForeignScan — đổi ghim bỏ qua pallet QA giữ', () => {
  it('pallet cùng ô cùng date nhưng QA giữ ⇒ không ghim sang, ghim sang pallet sạch', async () => {
    clearQaStatusCache()
    h.db = fakeDb({
      QAStatus: [{ id: 'q-x', code: 'X' }, { id: 'q-ok', code: 'OK' }],
      InventoryEntry: [pallet('e1', 'P1'), pallet('e2', 'P2', { qa_status_id: 'q-x' }), pallet('e3', 'P3', { qa_status_id: 'q-ok' })],
      wms_tasks: [{ id: 't1', gdo_id: 'gB', entry_id: 'e1', pallet_code: 'P1', status: 'PENDING' }],
      wms_task_events: [],
    })
    await skipTasksOnForeignScan('e1', 'gA', 'QA')
    const t = h.db.tables.wms_tasks.find(r => r.id === 't1')!
    expect(t.status).toBe('PENDING')
    expect(t.entry_id).toBe('e3')   // P2 bị giữ (X) bị bỏ qua; P3 dấu OK = đã duyệt
  })
})
