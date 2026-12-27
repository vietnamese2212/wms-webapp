// AI THẤY GÌ TRONG PHIẾU CỦA MỘT MẺ CHẾ BIẾN (27/12 — user chốt "tránh công thức bị xem bởi người không có quyền").
// Phiếu của mẻ (mã nguyên liệu + số lượng cần / đã cấp) là công thức đã nhân ra. Một hàm cho MỌI cửa đọc: trang mẻ · tra chỗ lấy hàng ·
// quét tem ở bồn · truy xuất lô · sổ pallet. Danh sách mẻ lọc trong SQL (mes_batch_page.see_closed) bằng cùng mốc đóng + cùng số giờ.
//
//   mẻ đang chạy                 người làm việc với nguyên liệu của mẻ ⇒ full · chỉ xem MES ⇒ steps (mẻ, bồn, bước — không nguyên liệu)
//   phiếu đã đóng                có quyền "Xem phiếu mẻ đã đóng" ⇒ full · còn lại ⇒ steps NGAY khi đóng
//   đóng quá số giờ của kho      có quyền ⇒ full · còn lại ⇒ hidden (không mở được phiếu, không còn trong danh sách)
//
// Mốc đóng = production_batch.closed_at (trigger DB giữ — migration 20261227c) · số giờ = Warehouse.mes_closed_hide_hours (Cài đặt MES).
import { utcMs } from './dates'

export type BatchView = 'full' | 'steps' | 'hidden'
/** Quyền làm việc với nguyên liệu của mẻ: cấp · hủy cấp · lập / duyệt / sửa phiếu · duyệt hàng hết hạn — và các quyền xem công thức. */
export const BATCH_NVL_ACTIONS = ['consume', 'reverse', 'open_batch', 'approve_lead', 'approve_qa', 'edit_requirement', 'approve_expired',
  'view_closed', 'view_recipe', 'manage_recipe'] as const
export interface BatchCloseState { closed_at: string | null; hide_hours: number }

export function batchView(can: (action: string) => boolean, s: BatchCloseState, now = Date.now()): BatchView {
  if (!s.closed_at) return BATCH_NVL_ACTIONS.some(can) ? 'full' : 'steps'
  if (can('view_closed')) return 'full'
  return now >= utcMs(s.closed_at) + s.hide_hours * 3_600_000 ? 'hidden' : 'steps'
}

/** Cổng của mẻ (mes_batch_gate) cho người không thấy nguyên liệu: bỏ danh sách mã còn thiếu, giữ SỐ mã (dải bước vẫn đúng). */
export function gateView(gate: unknown, view: BatchView): unknown {
  if (!gate || typeof gate !== 'object' || Array.isArray(gate)) return gate ?? null
  const g = gate as Record<string, unknown>
  const short = Array.isArray(g.short) ? g.short : []
  return { ...g, short: view === 'full' ? short : [], short_count: short.length }
}

/** Gia phả lô: người không thấy nguyên liệu của mẻ vẫn thu hồi được — `lots` giữ mã + lô, bỏ số lượng; `none` bỏ cả danh sách. */
export function genealogyMaterials<M extends { qty?: number | null }>(rows: M[], show: 'full' | 'lots' | 'none'): M[] {
  return show === 'full' ? rows : show === 'none' ? [] : rows.map(r => ({ ...r, qty: null }))
}
