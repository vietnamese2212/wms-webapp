import { utcMs, vnDayOf } from './dates'

export interface DockHolder { group_code: string | null; license_plate: string | null; dock_assigned_at: string | null }

/** "29FL05 từ 16/09 (chuyến X), …" — cũ nhất trước, tối đa 3 xe rồi gộp. Dùng chung câu ở cửa Bắt đầu và cảnh báo giữ cửa. */
export function dockHolderList(rows: DockHolder[]): string {
  const old = rows.flatMap(r => { const d = vnDayOf(r.dock_assigned_at); return d ? [{ ...r, d }] : [] }).sort((a, b) => (a.d < b.d ? -1 : 1))
  return old.slice(0, 3).map(r => `${r.license_plate ?? 'xe không biển'} từ ${r.d.slice(8, 10)}/${r.d.slice(5, 7)}${r.group_code ? ` (chuyến ${r.group_code})` : ''}`).join(', ')
    + (old.length > 3 ? ` và ${old.length - 3} xe nữa` : '')
}

/** Cách gỡ — một câu duy nhất cho cả hai chỗ báo. */
export const DOCK_RELEASE_HINT = 'xe đã đi thì vào chuyến đó bấm Hoàn thành, chưa xuất thì Bỏ bắt đầu.'

/** Chuyến còn mở đã giữ cửa quá `hours` giờ, gom theo cửa (cảnh báo vận hành: mỗi cửa một dòng, không dội từng xe). */
export function docksHeldTooLong<T extends DockHolder & { dock_location_id: string | null }>(rows: T[], nowMs: number, hours = 24): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const r of rows) {
    if (!r.dock_location_id || !r.dock_assigned_at || nowMs - utcMs(r.dock_assigned_at) < hours * 3600_000) continue
    out.set(r.dock_location_id, [...(out.get(r.dock_location_id) ?? []), r])
  }
  return out
}

/**
 * Xe giữ cửa từ NGÀY TRƯỚC. Cửa chỉ nhả khi chuyến hoàn thành (luật user chốt), nên một chuyến quên bấm hoàn thành giữ cửa mãi;
 * câu "đang đủ 2/2 xe (29FL05, …)" làm người ở cửa tưởng xe đang đứng đó (đo 02/01: cửa sca bị hai chuyến từ 16/09 và 22/12 giữ).
 * Trả câu nối vào sau câu báo cửa đầy; không có xe cũ thì trả chuỗi rỗng.
 */
export function staleDockNote(rows: DockHolder[], today: string): string {
  const old = rows.filter(r => { const d = vnDayOf(r.dock_assigned_at); return !!d && d < today })
  return old.length ? ` Giữ cửa từ hôm trước: ${dockHolderList(old)} — ${DOCK_RELEASE_HINT}` : ''
}
