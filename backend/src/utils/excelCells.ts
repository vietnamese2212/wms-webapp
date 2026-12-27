// Chuẩn hoá Ô Excel dùng chung cho các cửa nạp raw SAP (VL06O · ZSD02 · KHVC).
// Tách khỏi outboundController (22/09) để bộ parse ZSD02 là hàm THUẦN test được không cần DB.

/** Chuỗi trim; rỗng → null. */
export const cellStr = (v: unknown): string | null => { const s = String(v ?? '').trim(); return s || null }

/** Số; rỗng / NaN → null. Chuỗi có dấu phẩy nghìn "1,234" → 1234 (SAP xuất Excel kiểu Anh). */
export const cellNum = (v: unknown): number | null => {
  if (v === '' || v == null) return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

// Đọc ô ngày: utils/excelCellRules.ts (27/12 — một luật cho mọi cửa nạp file)
export { parseExcelDate } from './excelCellRules'
