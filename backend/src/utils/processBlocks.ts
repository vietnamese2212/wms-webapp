// LUẬT HÌNH DẠNG của mẫu phiếu theo dõi (MES 14/11) — BE dùng ở PUT mẫu phiếu + PUT phiếu của mẻ (bản sửa riêng tại bàn).
// MIRROR: FE `frontend/src/config/processForms.ts` → `blocksError` (test backend/tests/mirror/processBlocks.mirror.test.ts).
// Sửa một bên thì sửa cả hai — FE lọt luật thì người dùng gõ xong cả phiếu mới bị 422 lúc lưu.
export interface ProcessBlockField { key: string; label: string; kind: 'num' | 'time' | 'text'; min?: number; max?: number }
export type ProcessBlock =
  | { type: 'fields'; title: string; fields: ProcessBlockField[] }
  | { type: 'grid'; key: string; title: string; rows: number; cols: { key: string }[]; cells: { key: string; kind?: 'num' | 'time' | 'text' }[] }
export const PROCESS_MAX_CELLS = 300

/** lỗi nghiệp vụ của một bộ khối ô (trùng mã ô, ngưỡng ngược, quá số ô một phiếu chứa được) — null = hợp lệ */
export function processBlocksError(blocks: ProcessBlock[]): string | null {
  const keys = new Set<string>()
  const gridKeys: string[] = []
  let total = 0
  for (const bl of blocks) {
    if (bl.type === 'grid') {
      if (gridKeys.includes(bl.key)) return `Hai bảng cùng mã "${bl.key}"`
      gridKeys.push(bl.key)
      if (new Set(bl.cols.map(c => c.key)).size !== bl.cols.length) return `Bảng "${bl.title}" có cột trùng mã`
      if (new Set(bl.cells.map(c => c.key)).size !== bl.cells.length) return `Bảng "${bl.title}" có ô trùng mã`
      total += bl.rows * bl.cols.length * bl.cells.length
      continue
    }
    for (const f of bl.fields) {
      if (keys.has(f.key)) return `Mã ô "${f.key}" bị trùng`
      keys.add(f.key)
      if (f.kind !== 'num' && (f.min != null || f.max != null)) return `Ô "${f.label}" không phải ô số — không đặt ngưỡng được`
      if (f.min != null && f.max != null && f.min > f.max) return `Ô "${f.label}": ngưỡng dưới lớn hơn ngưỡng trên`
      total++
    }
  }
  for (const k of keys) if (gridKeys.some(g => k.startsWith(`${g}_`))) return `Mã ô "${k}" trùng tiền tố với bảng — đổi tên ô`
  if (total > PROCESS_MAX_CELLS) return `Phiếu có ${total} ô — tối đa ${PROCESS_MAX_CELLS} ô (bảng tính số lần × cột × ô)`
  return null
}

/** Loại của MỘT ô theo mã ô — ô của nhóm ô, hoặc ô bảng theo dõi `<bảng>_<lần>_<cột>_<ô>`. Cùng cách tra với hàm DB mes_log_cell
 *  (cửa ghi từng ô); null = phiếu không có ô này. */
export function processCellKind(blocks: ProcessBlock[], key: string): 'num' | 'time' | 'text' | null {
  for (const bl of blocks) if (bl.type === 'fields') { const f = bl.fields.find(x => x.key === key); if (f) return f.kind }
  const m = /^([a-z][a-z0-9]{0,11})_([0-9]{1,2})_([a-z0-9]{1,8})_([a-z0-9]{1,8})$/.exec(key)
  if (!m) return null
  for (const bl of blocks) {
    if (bl.type !== 'grid' || bl.key !== m[1] || Number(m[2]) < 1 || Number(m[2]) > bl.rows || !bl.cols.some(c => c.key === m[3])) continue
    const c = bl.cells.find(x => x.key === m[4])
    if (c) return c.kind ?? null
  }
  return null
}

/** Ô SỐ chỉ nhận số (22/12 — "chưa đo" từng làm ô bắt buộc coi như đã ghi). Số đọc bằng `isNum` (parseVnNumber — một luật đọc số
 *  cho cả app); số ngoài ngưỡng vẫn hợp lệ (màn hình tô đỏ). Trả câu lỗi của ô đầu tiên sai, null = hợp lệ. */
export function processNumCellError(blocks: ProcessBlock[], data: Record<string, string>, isNum: (v: string) => boolean): string | null {
  for (const [k, v] of Object.entries(data)) {
    if (!v.trim() || processCellKind(blocks, k) !== 'num' || isNum(v)) continue
    return `Ô này chỉ nhận số (vd 12,5) — "${v.trim().slice(0, 40)}" không phải số`
  }
  return null
}
