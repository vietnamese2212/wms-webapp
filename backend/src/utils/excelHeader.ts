import * as XLSX from 'xlsx'
import { rowCellProblems, type CellKind } from './excelCellRules'

// ── Parse Excel theo TÊN CỘT (đồng bộ với VL06O/KHVC) — chịu ĐẢO thứ tự cột + đổi tên nhãn ──
// Mỗi field khai alias = {key snake_case + nhãn tiếng Việt}. Chuẩn hóa trim + lowercase + BỎ DẤU
// nên "Số thùng", "so thung", "SO THUNG", "cartons" đều khớp về cùng field. Tự dò dòng tiêu đề trong
// vài dòng đầu (template có 2 dòng đầu = nhãn + key → tự bỏ), map theo tên, guard cột bắt buộc thiếu.

/** `kind` = cột số / ngày: ô sai kiểu được gom vào `badCells` của parseSheetByHeader, cửa nạp phải báo ra (cổng tĩnh `excel_cells_unchecked`). */
export type FieldDef = { key: string; label: string; aliases: string[]; required?: boolean; kind?: CellKind }

// File không phải Excel (ảnh/PDF/binary đội lốt .xlsx) → XLSX.read THROW; không đỡ là 500 thô
// (upfuzz 31/08: PNG đội lốt .xlsx làm 6/7 cửa upload nổ 500). Mọi cửa upload đọc workbook qua đây:
// hỏng → null để controller trả 400 sạch kèm BAD_EXCEL_MSG.
export const BAD_EXCEL_MSG = 'File không đọc được như Excel (.xlsx) — kiểm tra lại định dạng file'
export function readWorkbookSafe(buf: Buffer): XLSX.WorkBook | null {
  try { return XLSX.read(buf, { type: 'buffer' }) } catch { return null }
}

// trim + lowercase + bỏ dấu tiếng Việt + gộp mọi ký tự không phải chữ/số thành 1 space
// (loại '*', '()', '/', '-', '_'…) → "Thùng/Pallet *" và "cartons_per_pallet" cùng chuẩn hóa gọn.
export const normHeader = (s: unknown): string =>
  String(s ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

// Ô GỘP (merge) — TRẢI giá trị ra mọi ô trong vùng gộp TRƯỚC khi parse.
// Excel chỉ lưu giá trị ở ô TRÁI-TRÊN của vùng gộp; `sheet_to_json` đọc các ô còn lại là RỖNG.
// Điều vận rất hay gộp ô "Số xe" cho nhiều DO của cùng một xe ⇒ mọi DO trừ dòng đầu mất Số xe và
// bị vòng parse bỏ ÂM THẦM (không lỗi, không cảnh báo, kiểm-trước cũng không lộ). Trải trước thì
// dòng "rỗng vì gộp" khác hẳn dòng "rỗng thật" — cái sau mới đáng báo lỗi.
export function expandMergedCells(ws: XLSX.WorkSheet): number {
  const merges = (ws['!merges'] ?? []) as XLSX.Range[]
  let filled = 0
  for (const m of merges) {
    const src = ws[XLSX.utils.encode_cell({ r: m.s.r, c: m.s.c })]
    if (!src) continue
    for (let r = m.s.r; r <= m.e.r; r++)
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (r === m.s.r && c === m.s.c) continue
        const addr = XLSX.utils.encode_cell({ r, c })
        // Ô trong vùng gộp có thể KHÔNG TỒN TẠI, hoặc tồn tại nhưng RỖNG (tuỳ công cụ tạo file) —
        // phải xử CẢ HAI. Chỉ trải lên ô thật sự trống, không đè giá trị của file dị dạng.
        const cur = ws[addr] as { v?: unknown } | undefined
        if (!cur || cur.v == null || String(cur.v).trim() === '') { ws[addr] = { ...src }; filled++ }
      }
  }
  return filled
}

// File xuất của app đặt dấu nháy trước ô bắt đầu bằng = + - @ (chống công thức, FE utils/excelSafe). Nhập lại thì bỏ dấu đó, kẻo tên bị đổi.
export const unquoteCell = (v: unknown): unknown => (typeof v === 'string' && /^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v)

export type ParsedSheet = {
  rows: Record<string, unknown>[]
  missingRequired: string[]   // NHÃN của field required không tìm thấy cột
  /** Số DÒNG EXCEL (1 = dòng đầu của sheet) của từng phần tử `rows` — để báo lỗi "dòng 12" đúng như người dùng thấy trong Excel */
  rowNums: number[]
  /** Tên cột có chữ mà app KHÔNG dùng (gõ sai tên, hoặc trùng ý với cột đã nhận) — cửa nạp kể ra để dữ liệu không rơi êm */
  ignoredHeaders: string[]
  /** Ô sai kiểu theo từng phần tử `rows` (chỉ các cột khai `kind`): chỉ số dòng → các câu lỗi. Dòng có mặt ở đây thì KHÔNG được ghi. */
  badCells: Map<number, string[]>
}

const HEADER_SCAN_ROWS = 8

export function parseSheetByHeader(ws: XLSX.WorkSheet, fields: FieldDef[]): ParsedSheet {
  const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { defval: '', header: 1 }) as unknown[][]

  // Alias (đã chuẩn hóa) → field key. Alias mơ hồ (khớp >1 field) → bỏ để không map nhầm.
  const aliasToKey = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const f of fields) {
    // NHÃN cũng là alias: nếu ai sửa nhãn mẫu tải về về đúng `label` khai trong code mà label không
    // nằm trong aliases thì cột đó mất âm thầm (vd INV_FIELDS.boxes_base label 'Hộp (lẻ)' → 'hop le'
    // không khớp alias nào ⇒ mất phần HỘP LẺ của BASE UNIT). Phát hiện qua fuzz 26/07.
    for (const a of [f.key, f.label, ...f.aliases]) {
      const n = normHeader(a)
      if (!n) continue
      const owner = aliasToKey.get(n)
      if (owner && owner !== f.key) ambiguous.add(n)
      else aliasToKey.set(n, f.key)
    }
  }
  for (const n of ambiguous) aliasToKey.delete(n)

  // Dò dòng tiêu đề: trong vài dòng đầu, chọn dòng khớp NHIỀU field nhất. HÒA → giữ dòng ĐẦU TIÊN.
  // (Trước dùng `>=` = ưu tiên dòng SAU cho template 2 dòng nhãn+key; nhưng nếu tiêu đề LẶP LẠI trong
  // 8 dòng đầu — hoặc 1 dòng dữ liệu trùng tên cột — thì headerIdx nhảy xuống và MẤT ÂM THẦM các dòng
  // phía trên: `[H, dòng1, H, dòng2]` → chỉ còn dòng2, không báo lỗi gì. Fuzz 26/07 bắt được.
  // Template 2 dòng vẫn đúng: dòng "key" ở dưới bị `isHeaderLike` bỏ qua, và nếu dòng key khớp NHIỀU
  // field hơn dòng nhãn thì score cao hơn nên vẫn được chọn.)
  let headerIdx = -1
  let headerCols = new Map<number, string>()
  let bestScore = 0
  const scan = Math.min(raw.length, HEADER_SCAN_ROWS)
  for (let i = 0; i < scan; i++) {
    const row = raw[i] || []
    const cols = new Map<number, string>()
    const taken = new Set<string>()
    for (let c = 0; c < row.length; c++) {
      const key = aliasToKey.get(normHeader(row[c]))
      if (key && !taken.has(key)) { cols.set(c, key); taken.add(key) }  // cột ĐẦU khớp field thì giữ
    }
    if (cols.size > 0 && cols.size > bestScore) { bestScore = cols.size; headerIdx = i; headerCols = cols }
  }

  if (headerIdx < 0) return { rows: [], missingRequired: fields.filter(f => f.required).map(f => f.label), rowNums: [], ignoredHeaders: [], badCells: new Map() }
  // `defval: ''` giữ cả dòng trống ⇒ phần tử thứ i của `raw` = dòng (đầu vùng !ref + i) của sheet
  const firstRow = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0

  const found = new Set(headerCols.values())
  const missingRequired = fields.filter(f => f.required && !found.has(f.key)).map(f => f.label)

  // Dòng cũng là "tiêu đề" (vd dòng key ngay dưới dòng nhãn) → bỏ, không coi là dữ liệu.
  const isHeaderLike = (row: unknown[]): boolean => {
    let hit = 0
    for (const [c, key] of headerCols) if (aliasToKey.get(normHeader(row?.[c])) === key) hit++
    return hit >= Math.max(2, Math.ceil(headerCols.size / 2))
  }

  const rows: Record<string, unknown>[] = []
  const rowNums: number[] = []
  for (let i = headerIdx + 1; i < raw.length; i++) {
    const row = raw[i] || []
    if (isHeaderLike(row)) continue
    const obj: Record<string, unknown> = {}
    for (const [c, key] of headerCols) obj[key] = unquoteCell(row[c])
    if (Object.values(obj).some(v => String(v ?? '').trim())) { rows.push(obj); rowNums.push(firstRow + i + 1) }
  }
  const ignoredHeaders = (raw[headerIdx] ?? []).filter((h, c) => !headerCols.has(c) && normHeader(h)).map(h => String(h).trim())
  const typed = fields.filter(f => f.kind && found.has(f.key))
  const badCells = new Map<number, string[]>()
  if (typed.length) rows.forEach((r, i) => { const p = rowCellProblems(typed.map(f => [f.label, f.kind!, r[f.key]])); if (p.length) badCells.set(i, p) })
  return { rows, missingRequired, rowNums, ignoredHeaders, badCells }
}
