import { randomUUID } from 'crypto'
import { db } from '../lib/supabase'
import { recordBackgroundFailure } from '../utils/response'

/** Đổi THÔNG TIN của pallet mà không đổi tồn (mã hàng, QA, NCC, NSX, số nhập, bỏ cờ kiểm kê): ghi một dòng vào sổ điều chỉnh với delta = 0
 *  ⇒ Sổ pallet và lịch sử điều chỉnh kể được ai đổi, từ gì sang gì (22/12 — trước đó các cửa này không để lại vết). delta = 0 nên mọi phép
 *  cộng trên sổ (chốt ca Sản xuất, báo cáo) không đổi. `before` / `after` là số trên dòng: bằng nhau, trừ sửa số nhập. */
export interface EntryChange { entry_id: string; note: string; before: number; after?: number }
export async function logEntryChanges(changes: EntryChange[], who: { actor_id: string | null; actor_name: string | null }, where: string): Promise<void> {
  const at = new Date().toISOString()
  // Số không hợp lệ (NaN ⇒ null ⇒ 23502) là lỗi của NƠI GỌI: nói tên cửa ngay, đừng để cả lô bị DB từ chối mà không ai biết dòng nào (C233)
  const bad = changes.filter(c => !Number.isFinite(c.before) || (c.after !== undefined && !Number.isFinite(c.after)))
  if (bad.length) {
    recordBackgroundFailure(`Ghi sổ đổi thông tin pallet: số trước / sau không hợp lệ ở ${bad.length} dòng (${bad[0].entry_id})`, 'ENTRY_CHANGE_LOG', where, new Error('NaN before/after'))
    changes = changes.filter(c => !bad.includes(c))
  }
  for (let i = 0; i < changes.length; i += 500) {
    const { error } = await db.from('InventoryAdjustmentLog').insert(changes.slice(i, i + 500).map(c => ({
      id: randomUUID(), entry_id: c.entry_id, delta: 0, cartons_before: c.before, cartons_after: c.after ?? c.before,
      note: c.note.slice(0, 500), actor_id: who.actor_id, actor_name: who.actor_name, adjusted_at: at,
    })))
    if (error) recordBackgroundFailure(`Ghi sổ đổi thông tin pallet thất bại: ${error.message}`, 'ENTRY_CHANGE_LOG', where, error)
  }
}
