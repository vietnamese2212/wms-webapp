// BẢN SONG SINH của backend/src/utils/looseProgress.ts (test mirror trong backend/tests/unit/looseProgress.test.ts).
// PHẦN NHẶT LẺ của một dòng đơn (đơn vị gốc) — MỘT công thức cho cửa quét nhặt lẻ, ghi nhặt lẻ tay, lộ trình nhặt lẻ và bộ lập việc
// (Việc cần làm). Trước 15/12 công thức này chép tay ở 3 chỗ, còn bộ lập việc dùng bản riêng `loose_picking − cartons_scanned`
// (rà Gemini ST-31): quét đủ phần CHẴN (100 trên đơn 120, lẻ 20) là phần lẻ về 0 ⇒ 20 còn lại thành việc chở cả pallet ra cửa.
//
// Luật (giữ nguyên từ cửa quét):
//   · phần quét CHẴN = đã quét − đã quét ở chế độ nhặt lẻ;
//   · phần chẵn VƯỢT kế hoạch chẵn (đặt − lẻ) ăn vào phần lẻ ⇒ phần lẻ hiệu lực = lẻ − phần vượt;
//   · còn phải nhặt = phần lẻ hiệu lực − đã nhặt lẻ.
export interface LooseInput { ordered: number; scanned: number; loose: number; looseScanned: number }
export interface LooseProgress { effective: number; done: number; remaining: number }

export function looseProgress(i: LooseInput): LooseProgress {
  const loose = Math.max(0, Number(i.loose) || 0)
  const ls = Math.max(0, Number(i.looseScanned) || 0)
  const regularScanned = (Number(i.scanned) || 0) - ls
  const regularQuota = (Number(i.ordered) || 0) - loose
  const overshoot = Math.max(0, regularScanned - regularQuota)
  const effective = Math.max(0, loose - overshoot)
  const done = Math.min(ls, effective)
  return { effective, done, remaining: Math.max(0, effective - ls) }
}
