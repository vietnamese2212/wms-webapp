/**
 * Lượng KẾ HOẠCH của mẻ đổi ra LÍT — sổ bồn ghi lít (30/11). Bản FE của hàm SQL `mes_to_liters`:
 * mã tính L giữ nguyên; mã tính KG × tỷ lệ "1 KG = ? L" của mẻ; thiếu tỷ lệ / đơn vị khác ⇒ null (không tự coi là 1).
 * Mọi form nạp bồn (trang mẻ, "Check trước khi đổ bồn") điền sẵn từ đây — rà Gemini MES-01 (10/12).
 */
export function batchPlannedLiters(plannedQty: number | string | null | undefined, baseUnit: string | null | undefined,
  litersPerKg: number | string | null | undefined): number | null {
  if (plannedQty == null || plannedQty === '') return null
  const q = Number(plannedQty)
  if (!Number.isFinite(q)) return null
  const u = String(baseUnit ?? '').trim().toUpperCase()
  if (u === 'L') return q
  if (u !== 'KG') return null
  const k = litersPerKg == null || litersPerKg === '' ? NaN : Number(litersPerKg)
  if (!Number.isFinite(k) || k <= 0) return null
  return Math.round(q * k * 1000) / 1000
}

/** Nạp VƯỢT kế hoạch bao nhiêu lít (đã nạp + lượt sắp nạp − kế hoạch); 0 = không vượt hoặc chưa biết kế hoạch ra lít. Chỉ để tô đỏ, không chặn. */
export function fillOverPlan(plannedL: number | null | undefined, filled: number, adding = 0): number {
  if (plannedL == null || plannedL <= 0) return 0
  const over = Math.round((filled + adding - plannedL) * 1000) / 1000
  return over > 0 ? over : 0
}
