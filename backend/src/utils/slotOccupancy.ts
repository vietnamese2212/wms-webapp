// "Pallet đang chiếm ô" — MỘT luật (ST-03, 14/12). Bản SQL: hàm public.inventory_in_slot (migration
// 20261214j_slot_occupancy_one_rule.sql) — sửa một bên phải sửa bên kia (test tests/unit/slotOccupancy.test.ts gác).
// Chiếm ô = còn hàng + đứng tầng 1 (pallet chồng lên không chiếm thêm chân) + còn nằm trên kệ: kể cả đang nhặt lẻ
// (LOOSE_PICKING) và cách ly (QUARANTINE). Trước 14/12 năm cửa đếm năm kiểu ⇒ ô có pallet đang nhặt lẻ vẫn nhận thêm.
export const IN_SLOT_STATUSES = ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING'] as const

export function inventoryInSlot(status: string | null | undefined, remaining: number | string | null | undefined,
  stackLayer: number | null | undefined): boolean {
  return Number(remaining ?? 0) > 0 && (stackLayer ?? 1) === 1 && (IN_SLOT_STATUSES as readonly string[]).includes(String(status))
}

