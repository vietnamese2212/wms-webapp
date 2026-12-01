// 1/12 — BỒN CÁC CHẶNG SAU CỦA MẺ: chặng sau = ô bồn thuộc nhánh của mẻ (hoặc hoà chung) có mũi tên đi vào, xếp theo thứ tự chặng.
// Cùng luật với hàm DB mes_batch_stage_nodes (gói QA 65 mục [15] kiểm phía DB).
import { describe, it, expect } from 'vitest'
import { routeStageNodes, type RouteGraph, type RouteNode } from '../../src/utils/tankRoute'

const N = (id: string, name: string, type: string | null, branch: RouteNode['branch'], kind: 'tank' | 'fill' = 'tank'): RouteNode => ({ id, kind, name, type, branch, tank_ids: [], qa: false, x: 0, y: 0 })
const g: RouteGraph = {
  nodes: [N('mix', 'Asep hoà chung', 'ASEP', 'MIX'), N('tb', 'Trộn Base', 'TRON', 'BASE'), N('db', 'Đệm Base', 'DEM', 'BASE'), N('ab', 'Asep 1', 'ASEP', 'BASE'),
    N('td', 'Trộn Dịch', 'TRON', 'DICH'), N('dd', 'Đệm Dịch', 'DEM', 'DICH'), N('rot', 'Rót', null, null, 'fill')],
  edges: [['tb', 'db'], ['db', 'ab'], ['ab', 'mix'], ['td', 'dd'], ['dd', 'mix'], ['mix', 'rot']].map(([from, to]) => ({ from, to, machine: null })),
}
describe('routeStageNodes — các chặng sau của một nhánh', () => {
  it('mẻ BTP: Đệm Base → Asep 1 → Asep hoà chung (không có chặng đầu, không có ô Rót, không có ô của nhánh Dịch)', () =>
    expect(routeStageNodes(g, 'BASE').map(n => n.name)).toEqual(['Đệm Base', 'Asep 1', 'Asep hoà chung']))
  it('mẻ dịch: Đệm Dịch → Asep hoà chung', () => expect(routeStageNodes(g, 'DICH').map(n => n.name)).toEqual(['Đệm Dịch', 'Asep hoà chung']))
  it('quy trình một chặng / mẻ không quy trình ⇒ không có chặng sau', () => {
    expect(routeStageNodes({ nodes: [N('a', 'Trộn', 'TRON', 'BASE'), N('rot', 'Rót', null, null, 'fill')], edges: [{ from: 'a', to: 'rot', machine: null }] }, 'BASE')).toEqual([])
    expect(routeStageNodes(null, 'BASE')).toEqual([])
  })
})
