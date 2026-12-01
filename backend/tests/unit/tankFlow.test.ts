// 1/12 — SƠ ĐỒ BỒN THEO QUY TRÌNH: bồn xếp hàng từ trên xuống theo chặng · đường nối giữa các bồn theo các lần chuyển của mẻ còn dịch
// (mẻ rút hết thì đường mất) · gốc tích đường đi của mẻ in thành chữ.
import { describe, it, expect } from 'vitest'
import { routeTypeRanks, batchTankPaths, type RouteGraph, type TankMove } from '../../src/utils/tankRoute'
import { layoutTanks, tankLinks, linkPath, pathText, NODE_W, NODE_H, ROW_HEAD, GAP_X, LINK_BAND, LINK_IN_DX, LINK_TIP, type LayoutTank } from '../../../frontend/src/utils/tankMapLayout'

const N = (id: string, type: string | null, kind: 'tank' | 'fill' = 'tank') => ({ id, kind, name: id, type, branch: null, tank_ids: [], qa: false, x: 0, y: 0 })
const G = (nodes: ReturnType<typeof N>[], edges: [string, string][]): RouteGraph => ({ nodes, edges: edges.map(([from, to]) => ({ from, to, machine: null })) })

describe('routeTypeRanks — thứ tự chặng của loại bồn', () => {
  it('Trộn → Đệm → Asep → Rót ⇒ 0, 1, 2', () => {
    const r = routeTypeRanks([G([N('a', 'TRON'), N('b', 'DEM'), N('c', 'ASEP'), N('f', null, 'fill')], [['a', 'b'], ['b', 'c'], ['c', 'f']])])
    expect([r.get('TRON'), r.get('DEM'), r.get('ASEP')]).toEqual([0, 1, 2])
  })
  it('hai nhánh trộn (Base, Dịch) cùng đổ vào Asep; quy trình khác bỏ chặng Đệm ⇒ Asep vẫn đứng dưới Đệm', () => {
    const r = routeTypeRanks([
      G([N('tb', 'TRON'), N('td', 'TRON'), N('de', 'DEM'), N('as', 'ASEP'), N('f', null, 'fill')], [['tb', 'de'], ['de', 'as'], ['td', 'as'], ['as', 'f']]),
      G([N('t', 'TRON'), N('s', 'ASEP'), N('f', null, 'fill')], [['t', 's'], ['s', 'f']]), null])
    expect([r.get('TRON'), r.get('DEM'), r.get('ASEP')]).toEqual([0, 1, 2])
  })
  it('sơ đồ có vòng không treo', () => expect(routeTypeRanks([G([N('a', 'X'), N('b', 'Y')], [['a', 'b'], ['b', 'a']])]).size).toBe(2))
})

const mv = (batch_id: string, kind: string, tank_id: string, ref: string | null, at: string): TankMove => ({ batch_id, kind, tank_id, ref_tank_id: ref, qty: 100, machine_code: kind === 'TRANSFER_IN' ? 'UHT1' : null, off_route: false, created_at: at })
const codes: Record<string, string> = { t1: 'TR-01', t2: 'TR-02', d1: 'BD-01', a1: 'AS-01' }
const moves = [mv('B1', 'TRANSFER_IN', 'a1', 'd1', '2026-12-01T05:00:00Z'), mv('B1', 'FILL', 't1', null, '2026-12-01T01:00:00Z'), mv('B1', 'FILL', 't2', null, '2026-12-01T01:05:00Z'),
  mv('B1', 'TRANSFER_OUT', 't1', 'd1', '2026-12-01T03:00:00Z'), mv('B1', 'TRANSFER_IN', 'd1', 't1', '2026-12-01T03:00:00Z'), mv('B1', 'TRANSFER_IN', 'd1', 't2', '2026-12-01T03:10:00Z'), mv('B2', 'FILL', 't1', null, '2026-12-01T06:00:00Z')]

describe('batchTankPaths + pathText — gốc tích đường đi của mẻ', () => {
  const paths = batchTankPaths(moves, id => (id ? codes[id] ?? null : null))
  it('theo thời gian, chỉ Nạp + Chuyển tới, kèm bồn nguồn và máy trên đường chuyển', () => {
    const p = paths.get('B1')!
    expect(p.map(s => `${s.kind}:${s.from_code ?? ''}>${s.code}`)).toEqual(['FILL:>TR-01', 'FILL:>TR-02', 'TRANSFER_IN:TR-01>BD-01', 'TRANSFER_IN:TR-02>BD-01', 'TRANSFER_IN:BD-01>AS-01'])
    expect(p[2].machine).toBe('UHT1')
  })
  it('in thành chữ: bồn nạp đầu nối " + ", rồi các bồn chuyển tới', () => {
    expect(pathText(paths.get('B1'))).toBe('TR-01 + TR-02 → BD-01 → AS-01')
    expect(pathText(paths.get('B2'))).toBe('TR-01'); expect(pathText(undefined)).toBe('')
  })
  it('đường nối: gom theo cặp bồn, chỉ mẻ CÒN lô trong bồn; mẻ rút hết (không còn lô) ⇒ không còn đường', () => {
    const lot = (b: string) => ({ batch_id: b, batch: { batch_code: b, batch_no: 1 }, path: paths.get(b) })
    const live = tankLinks([{ id: 'a1', lots: [lot('B1')] }, { id: 't1', lots: [lot('B2')] }])
    expect(live.map(l => l.key).sort()).toEqual(['d1>a1', 't1>d1', 't2>d1'])
    expect(live.find(l => l.key === 'd1>a1')!.batches[0].code).toBe('B1')
    expect(tankLinks([{ id: 'a1', lots: [] }, { id: 't1', lots: [lot('B2')] }])).toEqual([])
  })
})

describe('layoutTanks — xếp hàng theo chặng', () => {
  const T = (id: string, rank: number | null, type: string | null, x: number | null = null): LayoutTank => ({ id, warehouse_id: 'K', map_x: x, map_y: x, stage_rank: rank, tank_type_name: type })
  const tanks = [T('as1', 2, 'Asep'), T('x1', null, null), T('tr1', 0, 'Trộn'), T('de1', 1, 'Đệm'), T('tr2', 0, 'Trộn')]
  const L = layoutTanks(tanks, { K: 'Kho' }, 1200, 700)
  const y = (id: string) => L.nodes.get(id)!.y
  it('Trộn trên cùng → Đệm → Asep → bồn ngoài quy trình ở cuối; cùng chặng thì cùng hàng', () => {
    expect(y('tr1')).toBe(y('tr2')); expect(y('tr1')).toBeLessThan(y('de1')); expect(y('de1')).toBeLessThan(y('as1')); expect(y('as1')).toBeLessThan(y('x1'))
    expect(y('de1') - y('tr1')).toBeGreaterThanOrEqual(NODE_H + ROW_HEAD)
  })
  it('mỗi hàng có nhãn tên loại bồn, nằm ngay trên hàng', () => {
    expect(L.rows.map(r => r.label)).toEqual(['Trộn', 'Đệm', 'Asep', 'Chưa thuộc quy trình nào'])
    expect(L.rows[0].y + ROW_HEAD).toBe(y('tr1'))
  })
  it('khu đã kéo tay (có bồn ghim) hoặc không bồn nào thuộc quy trình ⇒ giữ cách xếp cũ, không có hàng chặng', () => {
    expect(layoutTanks([T('a', 0, 'Trộn', 40), T('b', 1, 'Đệm')], { K: 'Kho' }, 1200, 700).rows).toEqual([])
    expect(layoutTanks([T('a', null, null), T('b', null, null)], { K: 'Kho' }, 1200, 700).rows).toEqual([])
  })
  it('đường nối đi từ ĐÁY bồn hàng trên tới ĐỈNH bồn hàng dưới', () => {
    const a = L.nodes.get('tr1')!, b = L.nodes.get('de1')!, p = linkPath(a, b)
    expect(p.d.startsWith(`M${a.x + NODE_W / 2},${a.y + NODE_H} `)).toBe(true); expect(p.d.endsWith(` ${b.x + NODE_W / 2},${b.y - LINK_TIP}`)).toBe(true)
    expect(p.my).toBeGreaterThan(a.y + NODE_H); expect(p.my).toBeLessThan(b.y)
  })
  // 1/12 (user: "đường đi Asep 1, 2, 3 vẽ tệ quá"): cùng hàng ⇒ không đâm xuyên bồn đứng giữa
  it('hai bồn CÙNG HÀNG: ống ra ở đáy bồn nguồn, chạy ngang NGAY DƯỚI hàng, đi lên mép dưới bồn đích; không đoạn nào nằm trong thân bồn', () => {
    const step = NODE_W + GAP_X
    for (const [a, b] of [[{ x: 0, y: 500 }, { x: 2 * step, y: 500 }], [{ x: 2 * step, y: 500 }, { x: 0, y: 500 }], [{ x: step, y: 500 }, { x: 2 * step, y: 500 }]]) {
      const p = linkPath(a, b), right = b.x > a.x, bottom = 500 + NODE_H, yU = bottom + LINK_BAND
      expect(p.d.startsWith(`M${a.x + NODE_W / 2},${bottom} `)).toBe(true)        // ra từ ĐÁY bồn nguồn
      expect(p.d.endsWith(`V${bottom + LINK_TIP}`)).toBe(true); expect(LINK_BAND - 14).toBeGreaterThan(LINK_TIP)   // đoạn đi lên còn dài sau góc bo                          // dừng ở mép dưới bồn đích
      // mọi toạ độ y của đường đều nằm DƯỚI mép dưới hàng bồn ⇒ không cắt thân bồn nào
      const ys = [...p.d.matchAll(/(?:,|V)(-?\d+(?:\.\d+)?)/g)].map(m => Number(m[1]))
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(bottom); expect(Math.max(...ys)).toBe(yU)
      // vào bồn đích lệch về phía bồn nguồn (tim đáy dành cho ống ra máy đóng gói)
      expect(p.d).toContain(`Q${b.x + NODE_W / 2 - (right ? LINK_IN_DX : -LINK_IN_DX)},${yU}`)
      expect(p.my).toBe(yU); expect(Math.abs(p.mx - (a.x + NODE_W / 2))).toBeLessThan(NODE_W / 2)
    }
  })
})

describe('batchTankPaths — một chặng đi nhiều đợt', () => {
  it('nạp / chuyển cùng bồn nhiều lần ⇒ một bước, cộng lượng', () => {
    const p = batchTankPaths([mv('B9', 'FILL', 't1', null, '2026-12-01T01:00:00Z'), mv('B9', 'FILL', 't1', null, '2026-12-01T01:30:00Z'),
      mv('B9', 'TRANSFER_IN', 'd1', 't1', '2026-12-01T02:00:00Z'), mv('B9', 'TRANSFER_IN', 'd1', 't1', '2026-12-01T02:30:00Z')], id => (id ? codes[id] ?? null : null)).get('B9')!
    expect(p.map(s => `${s.kind}:${s.code}:${s.qty}`)).toEqual(['FILL:TR-01:200', 'TRANSFER_IN:BD-01:200'])
    expect(p[0].at).toBe('2026-12-01T01:00:00Z')
  })
})

describe('pathText — gốc tích tính tới bồn đang xem', () => {
  const paths = batchTankPaths(moves, id => (id ? codes[id] ?? null : null))
  it('bồn đệm chỉ in tới bồn đệm; bồn asep in trọn đường; bồn trộn (chưa chuyển) chỉ có chính nó', () => {
    expect(pathText(paths.get('B1'), 'd1')).toBe('TR-01 + TR-02 → BD-01')
    expect(pathText(paths.get('B1'), 'a1')).toBe('TR-01 + TR-02 → BD-01 → AS-01')
    expect(pathText(paths.get('B1'), 't1')).toBe('TR-01')
  })
})
