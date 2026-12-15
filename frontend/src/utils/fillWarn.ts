// Dải vàng "Cần đã giảm" trên trang chi tiết lệnh Fill — đo CÙNG THƯỚC với bộ đối chiếu máy (`services/autoFill.ts`).
//
// Máy: nhu cầu còn phải phủ bằng lệnh fill = cần − hàng đúng lô đã ở ô lẻ − việc hạ hàng xe nâng (LOOSE_FEED) đang treo,
// rồi so với tổng dòng lệnh fill đang mở. `fill_demand` trả `pending_base` = dòng lệnh fill đang treo + LOOSE_FEED
// (fillController cộng `feed` vào), nên phía màn hình phải bỏ phần LOOSE_FEED ra trước khi so. ST-45 (15/12): bản cũ trừ
// LOOSE_FEED ở nhu cầu MÀ VẪN so với `pending_base` gồm LOOSE_FEED ⇒ có việc xe nâng là dải vàng giục hủy dòng đúng.
export type FillDemandLike = {
  demand_base: number | string | null
  pick_face_ok_base?: number | string | null
  pick_face_base?: number | string | null
  pending_base: number | string | null
  feed_pending_base?: number | string | null
}

/** Phần còn thiếu phải phủ bằng lệnh fill, và phần lệnh fill đang treo (không gồm LOOSE_FEED). */
export function fillOverhang(r: FillDemandLike): { needLeft: number; fillPending: number; over: boolean } {
  const feed = Number(r.feed_pending_base ?? 0)
  const needLeft = Math.max(0, Number(r.demand_base ?? 0) - Number(r.pick_face_ok_base ?? r.pick_face_base ?? 0) - feed)
  const fillPending = Math.max(0, Number(r.pending_base ?? 0) - feed)
  return { needLeft, fillPending, over: fillPending > needLeft }
}
