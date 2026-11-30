/** MÃ DỊCH tự đặt (30/11 — user: "mã dịch mới là mã dùng mã của BTP và thêm ký tự .1, .2"): <mã BTP>.<n>, n = số lớn nhất đang có + 1.
 *  Số đã dùng không cấp lại (mã dịch đã ẩn vẫn giữ số của nó). Mã đặt tay kiểu khác (vd "ABC-D") không tính vào dãy.
 *  Bản FE: frontend/src/utils/dichCode.ts — hai bản phải ra cùng kết quả (tests/mirror/dichCode.mirror.test.ts). */
export function nextDichCode(parentCode: string, existing: string[]): string {
  const pre = `${parentCode}.`
  let max = 0
  for (const c of existing) {
    const tail = c.startsWith(pre) ? c.slice(pre.length) : ''
    if (/^\d+$/.test(tail)) max = Math.max(max, Number(tail))
  }
  return `${pre}${max + 1}`
}
