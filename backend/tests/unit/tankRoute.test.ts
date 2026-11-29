import { describe, it, expect } from 'vitest'
import { parseRouteGraph, normalizeRoute, routeHasDich, routeStarts, type RouteGraph } from '../../src/utils/tankRoute'
import { parseBatchLabel, batchLabelQr } from '../../src/utils/batchLabel'

// QUY TRÌNH BỒN (29/11) — các đường đi user vẽ tay: Trộn → Đệm —UHT→ Asep → Rót · sản phẩm có dịch: hai nhánh hoà chung ở Asep cuối.
const T = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'tank', name: id, type, x: 0, y: 0, ...extra })
const FILL = { id: 'rot', kind: 'fill', name: 'Rót', x: 0, y: 0 }
const E = (from: string, to: string, machine?: string) => ({ from, to, machine })
const norm = (raw: unknown) => normalizeRoute(parseRouteGraph(raw) as RouteGraph)
const branchOf = (g: RouteGraph) => Object.fromEntries(g.nodes.filter(n => n.kind === 'tank').map(n => [n.id, n.branch]))

const UHT = { nodes: [T('tron', 'TRON'), T('dem', 'DEM'), T('asep', 'ASEP'), FILL], edges: [E('tron', 'dem'), E('dem', 'asep', 'uht'), E('asep', 'rot')] }
const BASE_DICH = {
  nodes: [T('t1', 'TRON'), T('t2', 'TRON'), T('d1', 'DEM'), T('a1', 'ASEP'),
    T('t3', 'TRON', { branch: 'DICH' }), T('t4', 'TRON', { branch: 'DICH' }), T('d2', 'DEM'), T('a2', 'ASEP'), T('mix', 'ASEP'), FILL],
  edges: [E('t1', 'd1'), E('t2', 'd1'), E('d1', 'a1', 'UHT'), E('t3', 'd2'), E('t4', 'd2'), E('d2', 'a2', 'UHT'), E('a1', 'mix'), E('a2', 'mix'), E('mix', 'rot')],
}

describe('quy trình bồn — kiểm sơ đồ + tính nhánh', () => {
  it('một nhánh Trộn → Đệm —UHT→ Asep → Rót: hợp lệ, mọi ô là Base, máy viết hoa', () => {
    const { graph, errors } = norm(UHT)
    expect(errors).toEqual([])
    expect(branchOf(graph)).toEqual({ tron: 'BASE', dem: 'BASE', asep: 'BASE' })
    expect(graph.edges.find(e => e.from === 'dem')?.machine).toBe('UHT')
    expect(routeHasDich(graph)).toBe(false)
    expect(routeStarts(graph, 'BASE').map(n => n.id)).toEqual(['tron'])
  })
  it('Base + Dịch: hai nhánh giữ nhánh riêng tới Asep 1 / Asep 2, ô nhận cả hai là hoà chung', () => {
    const { graph, errors } = norm(BASE_DICH)
    expect(errors).toEqual([])
    expect(branchOf(graph)).toEqual({ t1: 'BASE', t2: 'BASE', d1: 'BASE', a1: 'BASE', t3: 'DICH', t4: 'DICH', d2: 'DICH', a2: 'DICH', mix: 'MIX' })
    expect(routeHasDich(graph)).toBe(true)
    expect(routeStarts(graph, 'BASE').map(n => n.id)).toEqual(['t1', 't2'])
    expect(routeStarts(graph, 'DICH').map(n => n.id)).toEqual(['t3', 't4'])
  })
  it('ô sau chặng hoà chung vẫn là hoà chung', () => {
    const g = { nodes: [...BASE_DICH.nodes.filter(n => n.id !== 'rot'), T('sau', 'ASEP'), FILL],
      edges: [...BASE_DICH.edges.filter(e => e.to !== 'rot'), E('mix', 'sau'), E('sau', 'rot')] }
    expect(branchOf(norm(g).graph).sau).toBe('MIX')
  })
  it('nhánh người vẽ đặt cho ô KHÔNG phải ô đầu bị bỏ qua — nhánh tính theo ô đứng trước', () => {
    const g = { nodes: [T('tron', 'TRON'), T('dem', 'DEM', { branch: 'DICH' }), FILL], edges: [E('tron', 'dem'), E('dem', 'rot')] }
    expect(branchOf(norm(g).graph).dem).toBe('BASE')
  })
  it('thiếu ô Rót · hai ô Rót · ô chưa chọn loại bồn', () => {
    expect(norm({ nodes: [T('a', 'TRON')], edges: [] }).errors.map(e => e.message).join()).toContain('chưa có ô Rót')
    expect(norm({ nodes: [T('a', 'TRON'), FILL, { ...FILL, id: 'rot2' }], edges: [E('a', 'rot'), E('a', 'rot2')] }).errors.map(e => e.message).join()).toContain('MỘT ô Rót')
    const e = norm({ nodes: [{ id: 'a', kind: 'tank', name: 'A', x: 0, y: 0 }, FILL], edges: [E('a', 'rot')] }).errors
    expect(e[0]).toMatchObject({ node_ids: ['a'] })
  })
  it('ô cụt / ô lẻ không tới được Rót ⇒ lỗi kèm đúng ô để tô đỏ', () => {
    const g = { nodes: [T('tron', 'TRON'), T('dem', 'DEM'), T('le', 'ASEP'), FILL], edges: [E('tron', 'dem'), E('dem', 'rot')] }
    const e = norm(g).errors
    expect(e).toHaveLength(1)
    expect(e[0].node_ids).toEqual(['le'])
  })
  it('vòng lặp ⇒ lỗi', () => {
    const g = { nodes: [T('a', 'TRON'), T('b', 'DEM'), T('c', 'ASEP'), FILL], edges: [E('a', 'b'), E('b', 'c'), E('c', 'b'), E('c', 'rot')] }
    expect(norm(g).errors.some(e => e.message.includes('vòng lặp'))).toBe(true)
  })
  it('chỉ có ô đầu nhánh Dịch (không có Base) ⇒ lỗi', () => {
    const g = { nodes: [T('a', 'TRON', { branch: 'DICH' }), FILL], edges: [E('a', 'rot')] }
    expect(norm(g).errors.some(e => e.message.includes('nhánh Base'))).toBe(true)
  })
  it('mũi tên từ ô Rót đi ra · tự nối · trùng ⇒ bỏ / báo lỗi', () => {
    expect(norm({ nodes: [T('a', 'TRON'), FILL], edges: [E('a', 'rot'), E('rot', 'a')] }).errors.some(e => e.message.includes('điểm cuối'))).toBe(true)
    expect(norm({ nodes: [T('a', 'TRON'), FILL], edges: [E('a', 'rot'), E('a', 'a')] }).errors.some(e => e.message.includes('tự nối'))).toBe(true)
    expect(norm({ nodes: [T('a', 'TRON'), FILL], edges: [E('a', 'rot'), E('a', 'rot')] }).graph.edges).toHaveLength(1)
  })
  it('sơ đồ sai cấu trúc ⇒ không đọc được', () => {
    expect(parseRouteGraph(null)).toBeNull()
    expect(parseRouteGraph({ nodes: 'x', edges: [] })).toBeNull()
    expect(parseRouteGraph({ nodes: [{ id: 'có dấu cách' }], edges: [] })).toBeNull()
  })
  it('ghim bồn: bỏ trùng, ô Rót không ghim; ô QA chỉ ở ô bồn', () => {
    const g = parseRouteGraph({ nodes: [T('a', 'TRON', { tank_ids: ['x', 'x', 'y'], qa: true }), { ...FILL, tank_ids: ['z'], qa: true }], edges: [E('a', 'rot')] })!
    expect(g.nodes[0].tank_ids).toEqual(['x', 'y'])
    expect(g.nodes[0].qa).toBe(true)
    expect(g.nodes[1]).toMatchObject({ tank_ids: [], qa: false })
  })
})

describe('phiếu Dịch — mã lô = mã lô Base + "-D" vẫn in / đọc tem được', () => {
  it('tem của phiếu Dịch đọc lại ra đúng mã lô', () => {
    expect(parseBatchLabel(batchLabelQr('B300001BD62-D', 1, 2, 1))).toEqual({ batch_code: 'B300001BD62-D', pallet_no: 1, pallet_total: 2, label_ver: 1 })
  })
})

describe('sơ đồ đã lưu đọc lại', () => {
  it('nhánh hoà chung (MIX) do backend tính KHÔNG rơi khi đọc lại sơ đồ đã lưu (29/11 — gói 65 [2e] từng đỏ)', () => {
    const saved = norm(BASE_DICH).graph
    const again = parseRouteGraph(JSON.parse(JSON.stringify(saved)))!
    expect(again.nodes.find(n => n.id === 'mix')?.branch).toBe('MIX')
    expect(normalizeRoute(again).errors).toEqual([])
  })
  it('màn hình gửi MIX cho ô ĐẦU ⇒ coi là Base (nhánh hoà chung không tự khai được)', () => {
    const g = norm({ nodes: [T('a', 'TRON', { branch: 'MIX' }), FILL], edges: [E('a', 'rot')] }).graph
    expect(g.nodes[0].branch).toBe('BASE')
  })
})
