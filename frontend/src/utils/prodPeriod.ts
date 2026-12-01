// THÁNG SẢN XUẤT của mẻ (1/12 — user: "mỗi tháng sẽ reset về chu kỳ cũ" · "tháng dương lịch ngày SX, nhưng có thể tự gõ").
// Dạng lưu 'YYYY-MM' (production_batch.prod_period). Chu kỳ · số mẻ · mã lô chỉ duy nhất TRONG một tháng SX; mã lô không mang tháng.
// DB là nơi chốt (hàm mes_period); file này chỉ lo lấy sẵn theo ngày + cách in. Test: backend/tests/unit/prodPeriod.test.ts
export const PERIOD_RE = /^20\d{2}-(0[1-9]|1[0-2])$/

/** tháng SX lấy sẵn theo ngày sản xuất 'YYYY-MM-DD' ('' khi ngày chưa hợp lệ) */
export function periodOfDate(day: string | null | undefined): string {
  const p = (day ?? '').slice(0, 7)
  return PERIOD_RE.test(p) && /^\d{4}-\d{2}-\d{2}/.test(day ?? '') ? p : ''
}

/** '2026-12' → '12/2026' ('' khi trống / sai dạng) */
export function periodLabel(p: string | null | undefined): string {
  return p && PERIOD_RE.test(p) ? `${p.slice(5, 7)}/${p.slice(0, 4)}` : ''
}

/** tháng SX của mẻ có khác tháng của ngày sản xuất không (người mở mẻ đã tự chọn) — danh sách chỉ in tháng khi khác */
export function periodDiffers(p: string | null | undefined, day: string | null | undefined): boolean {
  return !!p && PERIOD_RE.test(p) && p !== periodOfDate(day)
}

/** khoá chọn chu kỳ ở báo cáo: một dòng / (tháng SX, chu kỳ) — cùng chu kỳ ở hai tháng là hai lựa chọn */
export const cycleKey = (period: string | null | undefined, cycle: string) => `${period ?? ''}|${cycle}`
export function parseCycleKey(k: string): { period: string; cycle: string } {
  const i = k.indexOf('|')
  return i < 0 ? { period: '', cycle: k } : { period: k.slice(0, i), cycle: k.slice(i + 1) }
}
