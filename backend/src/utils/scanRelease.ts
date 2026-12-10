// Gỡ MỘT dòng quét xuất thì trả tồn bao nhiêu — MỘT công thức cho mọi cửa gỡ (xoá dòng quét, gỡ chuyến / DO).
//
// Sổ của một dòng quét trên InventoryEntry:
//   · quét thường            : lúc quét  remaining −sc                ⇒ gỡ: remaining +sc
//   · nhặt lẻ CHƯA xác nhận  : lúc soạn  reserved  +sc                ⇒ gỡ: reserved  −sc
//   · nhặt lẻ ĐÃ xác nhận    : soạn reserved +sc, xác nhận (−sc, −sc) ⇒ còn lại: remaining −sc, reserved 0
//                                                                     ⇒ gỡ: remaining +sc, reserved KHÔNG đổi
// 10/12 (rà Gemini ST-11): hai cửa cũ gỡ dòng đã xác nhận bằng (+sc, −sc) ⇒ trừ reserved LẦN HAI ⇒ ăn mất phần giữ chỗ
// của chuyến khác trên cùng pallet (chuyến đó xác nhận sau thì bị kẹp STOCK_CLAMPED).
export type ScanForRelease = { cartons_scanned: number | string; is_loose_picking: boolean | null; loose_confirmed: boolean | null }

export function scanReleaseDelta(s: ScanForRelease): { remaining: number; reserved: number } {
  const sc = Number(s.cartons_scanned)
  if (s.is_loose_picking && !s.loose_confirmed) return { remaining: 0, reserved: -sc }
  return { remaining: sc, reserved: 0 }
}
