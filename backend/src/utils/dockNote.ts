import { vnDayOf } from './dates'

/**
 * Xe giữ cửa từ NGÀY TRƯỚC. Cửa chỉ nhả khi chuyến hoàn thành (luật user chốt), nên một chuyến quên bấm hoàn thành giữ cửa mãi;
 * câu "đang đủ 2/2 xe (29FL05, …)" làm người ở cửa tưởng xe đang đứng đó (đo 02/01: cửa sca bị hai chuyến từ 16/09 và 22/12 giữ).
 * Trả câu nối vào sau câu báo cửa đầy; không có xe cũ thì trả chuỗi rỗng.
 */
export function staleDockNote(rows: { group_code: string | null; license_plate: string | null; dock_assigned_at: string | null }[], today: string): string {
  const old = rows.flatMap(r => { const d = vnDayOf(r.dock_assigned_at); return d && d < today ? [{ ...r, d }] : [] }).sort((a, b) => (a.d < b.d ? -1 : 1))
  if (!old.length) return ''
  const list = old.slice(0, 3).map(r => `${r.license_plate ?? 'xe không biển'} từ ${r.d.slice(8, 10)}/${r.d.slice(5, 7)}${r.group_code ? ` (chuyến ${r.group_code})` : ''}`).join(', ')
  return ` Giữ cửa từ hôm trước: ${list}${old.length > 3 ? ` và ${old.length - 3} xe nữa` : ''} — xe đã đi thì vào chuyến đó bấm Hoàn thành, chưa xuất thì Bỏ bắt đầu.`
}
