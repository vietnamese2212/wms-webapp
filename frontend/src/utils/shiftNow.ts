// CA ĐANG CHẠY theo giờ bắt đầu khai ở Cài đặt WMS → Ca nhập (01/01/2027). Trước đó "Mở ca" luôn điền sẵn ca đầu danh sách.
//   • ca có giờ bắt đầu gần nhất trước "bây giờ"; trước ca sớm nhất trong ngày ⇒ là ca đêm mở từ HÔM QUA (dayOffset −1);
//   • chưa khai giờ cho ít nhất hai ca ⇒ null: app không đoán, người dùng tự chọn ca.
export interface ShiftLite { id?: string; name?: string | null; code?: string | null; is_active?: boolean | null; start_time?: string | null }

/** phút trong ngày theo giờ Việt Nam */
export const vnMinutes = (at: Date = new Date()): number => {
  const [h, m] = at.toLocaleTimeString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number)
  return (h % 24) * 60 + m
}

export function shiftNow<T extends ShiftLite>(shifts: readonly T[] | null | undefined, minutes: number = vnMinutes()): { shift: T; dayOffset: 0 | -1 } | null {
  const list = (shifts ?? []).filter(s => s.is_active !== false && /^\d{2}:\d{2}$/.test(s.start_time ?? ''))
    .map(s => ({ s, at: Number(s.start_time!.slice(0, 2)) * 60 + Number(s.start_time!.slice(3)) }))
    .sort((a, b) => a.at - b.at)
  if (list.length < 2) return null
  const cur = [...list].reverse().find(x => x.at <= minutes)
  return cur ? { shift: cur.s, dayOffset: 0 } : { shift: list[list.length - 1].s, dayOffset: -1 }
}
