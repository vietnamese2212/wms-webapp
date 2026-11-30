/** MÃ DỊCH tự đặt: <mã BTP>.<n>, n = số lớn nhất đang có + 1 — để màn hình in trước mã sẽ sinh.
 *  Bản BE (nguồn quyết định lúc ghi): backend/src/utils/dichCode.ts — hai bản phải ra cùng kết quả (backend/tests/mirror/dichCode.mirror.test.ts). */
export function nextDichCode(parentCode: string, existing: string[]): string {
  const pre = `${parentCode}.`
  let max = 0
  for (const c of existing) {
    const tail = c.startsWith(pre) ? c.slice(pre.length) : ''
    if (/^\d+$/.test(tail)) max = Math.max(max, Number(tail))
  }
  return `${pre}${max + 1}`
}
