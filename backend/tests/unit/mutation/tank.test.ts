// Quy trình bồn — phần kiểm sơ đồ và tra ô (23/12, đợt làm hỏng code: hai hàm chưa test nào chạm, nhiều câu báo lỗi bỏ đi vẫn xanh).
import { describe, it, expect } from 'vitest'
import { normalizeRoute, parseRouteGraph, routeHasDich, routeIsFinal, routeNodeName, routeStarts, transferUndoable, batchTankPaths, ROUTE_MAX_NODES, type RouteGraph, type RouteNode, type TankMove } from '../../../src/utils/tankRoute'

const n = (id: string, o: Partial<RouteNode> = {}): RouteNode => ({ id, kind: 'tank', name: id.toUpperCase(), type: 'T', branch: null, tank_ids: [], qa: false, x: 0, y: 0, ...o })
const rot = (id = 'r', o: Partial<RouteNode> = {}) => n(id, { kind: 'fill', type: null, ...o })
const g = (nodes: RouteNode[], ...es: string[]): RouteGraph => ({ nodes, edges: es.map(x => ({ from: x.split('>')[0], to: x.split('>')[1], machine: null })) })
const errs = (x: RouteGraph) => normalizeRoute(x).errors.map(e => `${e.message}|${e.node_ids.join(',')}`)

describe('kiểm sơ đồ — từng câu báo lỗi, đúng ô để tô đỏ', () => {
  it('sơ đồ đúng ⇒ không lỗi', () => expect(errs(g([n('a'), n('b'), rot()], 'a>b', 'b>r'))).toEqual([]))
  it('trùng mã · chưa có bồn · ô Rót thiếu, thừa, chưa nối', () => {
    expect(errs(g([n('a'), n('a'), rot()], 'a>r'))).toContain('Hai ô trùng mã|')
    expect(errs(g([rot()]))).toEqual(['Sơ đồ chưa có chặng bồn nào|', 'Chưa có chặng nào nối vào ô Rót|r'])
    expect(errs(g([n('a')]))).toEqual(['Sơ đồ chưa có ô Rót (điểm cuối — máy rót)|'])
    expect(errs(g([n('a'), rot('r'), rot('q')], 'a>r', 'a>q'))).toEqual(['Sơ đồ chỉ có MỘT ô Rót|r,q'])
  })
  it('đúng số ô tối đa thì được, hơn một ô thì không', () => {
    const chain = (k: number) => { const a = Array.from({ length: k - 1 }, (_, i) => n(`a${i}`)); return g([...a, rot()], ...a.map((x, i) => `${x.id}>${a[i + 1]?.id ?? 'r'}`)) }
    expect(errs(chain(ROUTE_MAX_NODES))).toEqual([]); expect(errs(chain(ROUTE_MAX_NODES + 1))).toEqual([`Sơ đồ tối đa ${ROUTE_MAX_NODES} ô|`])
  })
  it('ô chưa chọn loại gọi bằng tên, không có tên thì bằng mã', () => {
    expect(errs(g([n('a', { type: null }), rot()], 'a>r'))).toEqual(['Ô "A" chưa chọn loại bồn|a'])
    expect(errs(g([n('a', { type: null, name: '' }), rot()], 'a>r'))).toEqual(['Ô "a" chưa chọn loại bồn|a'])
  })
  it('mũi tên: tới ô đã xoá (đầu nào cũng vậy) · tự nối · đi ra từ ô Rót', () => {
    expect(errs(g([n('a'), rot()], 'a>r', 'a>mất'))).toEqual(['Có mũi tên nối tới ô đã xoá|'])
    expect(errs(g([n('a'), rot()], 'a>r', 'mất>a'))).toEqual(['Có mũi tên nối tới ô đã xoá|'])
    expect(errs(g([n('a'), rot()], 'a>r', 'a>a'))).toEqual(['Ô "A" tự nối vào chính nó|a'])
    expect(errs(g([n('a', { name: '' }), rot()], 'a>r', 'a>a'))).toEqual(['Ô "a" tự nối vào chính nó|a'])
    expect(errs(g([n('a'), rot()], 'a>r', 'r>a'))).toEqual(['Ô Rót là điểm cuối — không có mũi tên đi ra|r'])
  })
  it('vòng lặp ⇒ chỉ đúng các ô trong vòng; chỉ có nhánh Dịch ⇒ chỉ ô đầu', () => {
    expect(errs(g([n('a'), n('b'), rot()], 'a>b', 'b>a', 'b>r'))).toEqual(['Sơ đồ không có chặng đầu (ô nào cũng có mũi tên đi vào ⇒ vòng lặp)|', 'Sơ đồ có vòng lặp — dịch chỉ đi một chiều tới ô Rót|a,b,r'])
    expect(errs(g([n('a', { branch: 'DICH' }), rot()], 'a>r'))).toEqual(['Sơ đồ phải có chặng đầu của nhánh Base|a'])
  })
  it('ô Rót lưu xuống: có tên mặc định, không mang loại, ghim bồn hay QA', () => {
    const out = normalizeRoute(g([n('a'), rot('r', { name: '', type: 'X', branch: 'BASE', tank_ids: ['k'], qa: true })], 'a>r')).graph.nodes
    expect(out[1]).toMatchObject({ name: 'Rót', type: null, branch: null, tank_ids: [], qa: false }); expect(out[0].branch).toBe('BASE')
    expect(normalizeRoute(g([n('a'), rot('r', { name: 'Máy 2' })], 'a>r')).graph.nodes[1].name).toBe('Máy 2')
  })
})
describe('đọc sơ đồ gửi lên', () => {
  const one = (o: object) => parseRouteGraph({ nodes: [{ id: 'a', ...o }], edges: [] })?.nodes[0]
  it('cấu trúc hỏng ⇒ không nhận', () => {
    for (const x of [null, undefined, 1, 'x', [], {}, { nodes: [] }, { edges: [] }, { nodes: [null], edges: [] }, { nodes: ['a'], edges: [] }, { nodes: [{ id: 5 }], edges: [] }, { nodes: [{ id: 'có dấu' }], edges: [] },
      { nodes: [], edges: [null] }, { nodes: [], edges: ['a>b'] }, { nodes: [], edges: [{ from: 'a' }] }, { nodes: [], edges: [{ to: 'a' }] }, Object.assign([], { nodes: [], edges: [] })]) expect(parseRouteGraph(x)).toBeNull()
  })
  it('toạ độ: làm tròn, chặn 0 tới 20.000, giá trị hỏng về 0', () => {
    expect(one({ x: 10.6, y: -5 })).toMatchObject({ x: 11, y: 0 }); expect(one({ x: 99_999, y: '7' })).toMatchObject({ x: 20_000, y: 0 }); expect(one({ x: NaN, y: Infinity })).toMatchObject({ x: 0, y: 0 })
  })
  it('tên và loại: cắt khoảng trắng rồi cắt độ dài', () => {
    expect(one({ name: `  ${'x'.repeat(50)}  `, type: '  TB ' })).toMatchObject({ name: 'x'.repeat(40), type: 'TB' }); expect(one({ name: 5 })).toMatchObject({ name: '', type: null })
  })
  it('ghim bồn: bỏ giá trị lạ, trống, quá dài, trùng; tối đa 30', () => {
    expect(one({ tank_ids: ['k', 'k', '', 5, null, 'y'.repeat(64), 'y'.repeat(65)] })?.tank_ids).toEqual(['k', 'y'.repeat(64)])
    expect(one({ tank_ids: Array.from({ length: 40 }, (_, i) => `k${i}`) })?.tank_ids).toHaveLength(30); expect(one({ tank_ids: 'k' })?.tank_ids).toEqual([])
  })
  it('nhánh lạ ⇒ trống; ô Rót không có loại, không QA', () => {
    expect(['BASE', 'DICH', 'MIX', 'X', null].map(branch => one({ branch })?.branch)).toEqual(['BASE', 'DICH', 'MIX', null, null])
    expect(one({ kind: 'fill', type: 'TB', qa: true, tank_ids: ['k'] })).toMatchObject({ type: null, qa: false, tank_ids: [] }); expect(one({ qa: true })?.qa).toBe(true); expect(one({ qa: 1 })?.qa).toBe(false)
  })
})
describe('tra ô trên sơ đồ', () => {
  const x = g([n('a', { branch: 'BASE' }), n('d', { branch: 'DICH' }), n('b', { branch: 'MIX', name: '' }), rot()], 'a>b', 'd>b', 'b>r')
  it('chặng cuối = ô nối thẳng tới Rót', () => {
    expect(['a', 'd', 'b', 'r', 'lạ', '', null].map(i => routeIsFinal(x, i))).toEqual([false, false, true, false, false, false, false]); expect(routeIsFinal(null, 'b')).toBe(false)
  })
  it('tên ô: không tên, ô lạ, không sơ đồ ⇒ trống', () => { expect(['a', 'b', 'lạ', null].map(i => routeNodeName(x, i))).toEqual(['A', null, null, null]); expect(routeNodeName(null, 'a')).toBeNull() })
  it('ô đầu của từng nhánh; ô Rót mang nhánh lạ không tính', () => {
    expect(routeStarts(x, 'BASE').map(i => i.id)).toEqual(['a']); expect(routeStarts(x, 'DICH').map(i => i.id)).toEqual(['d'])
    expect(routeHasDich(x)).toBe(true); const f = g([n('a', { branch: 'BASE' }), rot('r', { branch: 'DICH' })], 'a>r'); expect(routeHasDich(f)).toBe(false); expect(routeStarts(f, 'DICH')).toEqual([])
  })
})
describe('huỷ lần chuyển cuối', () => {
  const m = (batch_id: string, tank_id: string, kind: string, created_at: string): TankMove => ({ batch_id, tank_id, kind, created_at, ref_tank_id: null, qty: 1, machine_code: null, off_route: null })
  it('xét lần chuyển MỚI NHẤT, bất kể thứ tự dòng; việc của bồn và mẻ khác không cản', () => {
    const a = m('m1', 'b1', 'TRANSFER_IN', '1'), b = m('m2', 'b1', 'TRANSFER_IN', '5'), draw = m('m1', 'b1', 'DRAW', '3')
    expect(transferUndoable([a, draw], 'b1')).toBe(false)
    for (const l of [[a, draw, b], [b, draw, a]]) expect(transferUndoable(l, 'b1')).toBe(true)
    expect(transferUndoable([b, m('m2', 'b9', 'DRAW', '6')], 'b1')).toBe(false); expect(transferUndoable([b, m('m9', 'b9', 'DRAW', '6')], 'b1')).toBe(true)
    expect(transferUndoable([a, b, m('m1', 'b9', 'DRAW', '6')], 'b1')).toBe(true); expect(transferUndoable([draw], 'b1')).toBe(false)
  })
})
describe('đường đi của mẻ qua các bồn', () => {
  const m = (o: Partial<TankMove>): TankMove => ({ batch_id: 'm', tank_id: 'b1', kind: 'FILL', created_at: '1', ref_tank_id: null, qty: 10, machine_code: null, off_route: null, ...o })
  const path = (l: TankMove[]) => batchTankPaths(l, id => (id ? id.toUpperCase() : null)).get('m')
  it('xếp theo thời gian, bỏ thao tác rút / xả; nạp không có bồn nguồn', () => {
    expect(path([m({ tank_id: 'b2', kind: 'TRANSFER_IN', ref_tank_id: 'b1', created_at: '5', qty: '7', machine_code: 'UHT', off_route: true }), m({ kind: 'DRAW', created_at: '3' }), m({ ref_tank_id: 'lạ' })])).toEqual([
      { tank_id: 'b1', code: 'B1', from_tank_id: null, from_code: null, at: '1', kind: 'FILL', qty: 10, machine: null, off_route: false },
      { tank_id: 'b2', code: 'B2', from_tank_id: 'b1', from_code: 'B1', at: '5', kind: 'TRANSFER_IN', qty: 7, machine: 'UHT', off_route: true }])
  })
  it('cùng chặng đi nhiều đợt ⇒ một bước, cộng lượng, giữ giờ đầu và máy; một đợt sai đường là cả bước sai đường', () => {
    const t = (o: Partial<TankMove>) => m({ kind: 'TRANSFER_IN', tank_id: 'b2', ref_tank_id: 'b1', ...o })
    expect(path([t({ created_at: '2' }), t({ created_at: '3', qty: 5, machine_code: 'UHT', off_route: true }), t({ created_at: '4', qty: 1, machine_code: 'X' })])).toMatchObject([{ at: '2', qty: 16, machine: 'UHT', off_route: true }])
  })
  it('khác bồn đích, khác bồn nguồn hay khác kiểu ⇒ bước riêng', () => {
    const t = (o: Partial<TankMove>) => m({ kind: 'TRANSFER_IN', tank_id: 'b3', ref_tank_id: 'b1', ...o })
    expect(path([t({ created_at: '1' }), t({ created_at: '2', ref_tank_id: 'b2' }), t({ created_at: '3', tank_id: 'b4' }), m({ created_at: '4', tank_id: 'b3' }), m({ created_at: '5', tank_id: 'b3', kind: 'TRANSFER_IN' })])).toHaveLength(5)
  })
})
