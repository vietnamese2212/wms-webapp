// LƯỚI của sơ đồ quy trình bồn (30/11 — user: "Tạo ra các cột Bước 1, Bước 2, Bước 3… thả vào thì gióng thẳng hàng" · "kéo dây thấy hiện các
// nét đứt lên mà gắn k đc"). Hàm THUẦN — không đọc state của React ⇒ thử được bằng test (backend/tests/unit/routeGrid.test.ts).
// Lỗi C148: quyết định "nối hay không" từng đọc cờ `moved` nằm trong state; nhả chuột nhanh thì sự kiện nhả tới TRƯỚC lượt vẽ lại ⇒ cờ còn bản
// cũ (chưa kéo) ⇒ coi là một cú chạm, dây không gắn. Luật: mọi quyết định lúc nhả tính từ TOẠ ĐỘ điểm bấm → điểm nhả truyền vào đây.
export const NODE_W = 148, NODE_H = 58, COL_W = 200, ROW_H = 80, PAD_X = 26, HEAD = 36
export const colX = (c: number) => PAD_X + c * COL_W
export const rowY = (r: number) => HEAD + 12 + r * ROW_H
export const colOf = (x: number) => Math.max(0, Math.round((x - PAD_X) / COL_W))
export const rowOf = (y: number) => Math.max(0, Math.round((y - HEAD - 12) / ROW_H))
export interface GridNode { id: string; x: number; y: number }

/** Hàng trống đầu tiên của cột `c` tính từ hàng `want` (bỏ qua ô `skip`) */
export function freeRow(nodes: GridNode[], c: number, want: number, skip?: string): number {
  const used = new Set(nodes.filter(n => n.id !== skip && colOf(n.x) === c).map(n => rowOf(n.y)))
  let r = Math.max(0, want)
  while (used.has(r)) r++
  return r
}

/** Đưa các ô đặt tự do về lưới: x gần nhau thành một cột, y gần nhau thành một hàng; trùng ô lưới thì ô sau xuống hàng. Đã đúng lưới ⇒ trả
 *  lại CHÍNH mảng đó (không làm sơ đồ thành "đã sửa"). */
export function alignNodes<T extends GridNode>(nodes: T[]): T[] {
  if (nodes.every(n => n.x === colX(colOf(n.x)) && n.y === rowY(rowOf(n.y)))) return nodes
  const rank = (vals: number[], gap: number) => {
    const sorted = [...new Set(vals)].sort((a, b) => a - b); const m = new Map<number, number>(); let k = -1, last = -Infinity
    for (const v of sorted) { if (v - last >= gap) k++; m.set(v, k); last = v }
    return m
  }
  const cx = rank(nodes.map(n => n.x), 90), ry = rank(nodes.map(n => n.y), 40)
  const out: T[] = []
  for (const n of nodes) { const c = cx.get(n.x) ?? 0; out.push({ ...n, x: colX(c), y: rowY(freeRow(out, c, ry.get(n.y) ?? 0)) }) }
  return out
}

/** Ô gần điểm (x, y) nhất trong biên `margin` px quanh ô — nhả dây sát mép ô vẫn nhận. Không ô nào ⇒ undefined. */
export function nodeNear<T extends GridNode>(nodes: T[], x: number, y: number, skip: string, margin = 16): T | undefined {
  let best: T | undefined, bd = Infinity
  for (const n of nodes) {
    if (n.id === skip || x < n.x - margin || x > n.x + NODE_W + margin || y < n.y - margin || y > n.y + NODE_H + margin) continue
    const d = Math.hypot(x - (n.x + NODE_W / 2), y - (n.y + NODE_H / 2))
    if (d < bd) { bd = d; best = n }
  }
  return best
}

/** Nhả tay cầm nối dây: `down` / `up` = điểm bấm / điểm nhả trên MÀN HÌNH, `at` = điểm nhả trên SƠ ĐỒ.
 *  Kéo quá 6 px ⇒ là KÉO: nối tới ô gần điểm nhả (không có ô ⇒ bỏ). Không kéo ⇒ là CHẠM (chờ chạm ô đích). */
export function linkDrop<T extends GridNode>(nodes: T[], from: string, down: { x: number; y: number }, up: { x: number; y: number }, at: { x: number; y: number }):
  { kind: 'tap' } | { kind: 'none' } | { kind: 'link'; to: string } {
  if (Math.hypot(up.x - down.x, up.y - down.y) <= 6) return { kind: 'tap' }
  const t = nodeNear(nodes, at.x, at.y, from)
  return t ? { kind: 'link', to: t.id } : { kind: 'none' }
}
