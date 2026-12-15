// ST-45 (1) (rà Gemini 10/12, sửa 15/12): dải vàng "Cần đã giảm" ở trang chi tiết lệnh Fill đo cùng thước với bộ đối chiếu
// máy. `pending_base` của fill_demand đã gồm việc hạ hàng xe nâng (LOOSE_FEED) — bản cũ trừ LOOSE_FEED ở nhu cầu mà vẫn so
// với `pending_base` gồm LOOSE_FEED ⇒ cứ có việc xe nâng là giục hủy dòng đúng.
import { describe, it, expect } from 'vitest'
import { fillOverhang } from '../../../frontend/src/utils/fillWarn'

describe('fillOverhang', () => {
  it('cần 100, xe nâng đang hạ 40, lệnh fill 60 ⇒ vừa đủ, KHÔNG báo vàng', () => {
    // fill_demand: pending_base = 60 (lệnh fill) + 40 (LOOSE_FEED) = 100
    expect(fillOverhang({ demand_base: 100, pick_face_ok_base: 0, pending_base: 100, feed_pending_base: 40 }))
      .toEqual({ needLeft: 60, fillPending: 60, over: false })
  })
  it('cần giảm còn 70, đã có 20 đúng lô, xe nâng 0, lệnh fill 80 ⇒ thừa, báo vàng', () => {
    expect(fillOverhang({ demand_base: 70, pick_face_ok_base: 20, pending_base: 80, feed_pending_base: 0 }))
      .toEqual({ needLeft: 50, fillPending: 80, over: true })
  })
  it('không có pick_face_ok_base thì dùng pick_face_base (bản trả cũ)', () => {
    expect(fillOverhang({ demand_base: 10, pick_face_base: 4, pending_base: 6 }).over).toBe(false)
  })
})
