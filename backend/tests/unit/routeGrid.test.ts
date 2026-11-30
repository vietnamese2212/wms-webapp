// C148 (30/11): sơ đồ quy trình bồn — "kéo dây thấy hiện các nét đứt lên mà gắn k đc" + "kéo ra kéo vào nó lệch".
// Quyết định lúc nhả tay cầm nối dây và phép gióng lưới là hàm THUẦN (frontend/src/utils/routeGrid.ts) — không phụ thuộc state của màn hình.
import { describe, it, expect } from 'vitest'
import { colX, rowY, colOf, rowOf, freeRow, alignNodes, nodeNear, linkDrop, NODE_W, NODE_H } from '../../../frontend/src/utils/routeGrid'

const N = (id: string, c: number, r: number) => ({ id, x: colX(c), y: rowY(r) })
const nodes = [N('tron', 0, 0), N('dem', 1, 0), N('asep', 2, 1)]

describe('routeGrid — nhả tay cầm nối dây (C148)', () => {
  it('kéo từ ô Trộn rồi nhả GIỮA ô Đệm ⇒ nối, dù không có lượt vẽ lại nào giữa lúc kéo và lúc nhả', () => {
    const at = { x: colX(1) + NODE_W / 2, y: rowY(0) + NODE_H / 2 }
    expect(linkDrop(nodes, 'tron', { x: 100, y: 100 }, { x: 300, y: 104 }, at)).toEqual({ kind: 'link', to: 'dem' })
  })
  it('nhả sát MÉP ngoài ô đích (trong biên 16 px) vẫn nối', () => {
    expect(linkDrop(nodes, 'tron', { x: 0, y: 0 }, { x: 180, y: 0 }, { x: colX(1) - 12, y: rowY(0) + 10 })).toEqual({ kind: 'link', to: 'dem' })
  })
  it('nhả ở khoảng trống ⇒ không nối; không kéo (≤ 6 px) ⇒ là cú chạm', () => {
    expect(linkDrop(nodes, 'tron', { x: 0, y: 0 }, { x: 200, y: 200 }, { x: colX(1), y: rowY(4) })).toEqual({ kind: 'none' })
    expect(linkDrop(nodes, 'tron', { x: 50, y: 50 }, { x: 53, y: 52 }, { x: colX(1) + 10, y: rowY(0) + 10 })).toEqual({ kind: 'tap' })
  })
  it('không bao giờ nối một ô với chính nó; hai ô gần nhau ⇒ ô có tâm gần điểm nhả hơn', () => {
    expect(nodeNear(nodes, colX(0) + 20, rowY(0) + 20, 'tron')).toBeUndefined()
    const tight = [N('a', 0, 0), N('b', 0, 1)]
    expect(nodeNear(tight, colX(0) + 70, rowY(1) - 8, 'x')?.id).toBe('b')
  })
})

describe('routeGrid — cột Bước và gióng hàng', () => {
  it('toạ độ ⇄ (bước, hàng) đi về khớp nhau; kéo lệch vài chục px vẫn về đúng ô lưới', () => {
    for (const [c, r] of [[0, 0], [3, 2], [7, 5]]) { expect(colOf(colX(c))).toBe(c); expect(rowOf(rowY(r))).toBe(r) }
    expect(colX(colOf(colX(2) + 60))).toBe(colX(2))
    expect(rowY(rowOf(rowY(1) - 25))).toBe(rowY(1))
  })
  it('thả trùng ô lưới đang có ô khác ⇒ xuống hàng trống kế tiếp của cột đó', () => {
    expect(freeRow(nodes, 1, 0)).toBe(1)
    expect(freeRow(nodes, 1, 0, 'dem')).toBe(0)
    expect(freeRow(nodes, 5, 2)).toBe(2)
  })
  it('sơ đồ cũ đặt tự do (mẫu 29/11) được đưa về lưới theo đúng thứ tự cột / hàng; sơ đồ đã đúng lưới giữ nguyên mảng', () => {
    const old = [{ id: 'tb', x: 20, y: 30 }, { id: 'db', x: 220, y: 30 }, { id: 'ab', x: 460, y: 30 }, { id: 'td', x: 20, y: 170 }, { id: 'mix', x: 700, y: 100 }, { id: 'rot', x: 940, y: 100 }]
    const a = alignNodes(old)
    expect(a.map(n => [n.id, colOf(n.x), rowOf(n.y)])).toEqual([['tb', 0, 0], ['db', 1, 0], ['ab', 2, 0], ['td', 0, 2], ['mix', 3, 1], ['rot', 4, 1]])
    expect(a.every(n => n.x === colX(colOf(n.x)) && n.y === rowY(rowOf(n.y)))).toBe(true)
    expect(alignNodes(a)).toBe(a)
    const clash = alignNodes([{ id: 'p', x: 20, y: 30 }, { id: 'q', x: 25, y: 35 }])
    expect(clash.map(n => rowOf(n.y))).toEqual([0, 1])
  })
})
