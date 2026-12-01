// 1/12: form "Bồn của mẻ" vẽ theo quy trình — xếp tầng từ trên xuống, cột Base / Dịch / Hoà chung.
import { describe, it, expect } from 'vitest'
import { planBands, planRanks, planStart, planMachinesInto, singleStepView, type PlanView } from '../../../frontend/src/utils/batchTankPlan'

const T = (id: string, branch: 'BASE' | 'DICH' | 'MIX', type = 'X') => ({ id, kind: 'tank' as const, name: id, type, branch })
const V: PlanView = {
  nodes: [T('tb', 'BASE'), T('db', 'BASE'), T('td', 'DICH'), T('dd', 'DICH'), T('ab', 'BASE'), T('mx', 'MIX'), { id: 'rot', kind: 'fill', name: 'Rót', type: null, branch: null }],
  edges: [{ from: 'tb', to: 'db', machine: null }, { from: 'db', to: 'ab', machine: 'UHT' }, { from: 'td', to: 'dd', machine: null },
    { from: 'ab', to: 'mx', machine: null }, { from: 'dd', to: 'mx', machine: 'UHT2' }, { from: 'mx', to: 'rot', machine: null }],
}

describe('batchTankPlan', () => {
  it('tầng = quãng đường dài nhất từ ô đầu; ô hoà chung đứng sau nhánh dài hơn', () => {
    const r = planRanks(V)
    expect([r.get('tb'), r.get('db'), r.get('ab'), r.get('td'), r.get('dd'), r.get('mx'), r.get('rot')]).toEqual([0, 1, 2, 0, 1, 3, 4])
  })
  it('mỗi tầng chia cột Base / Dịch / Hoà chung / Rót', () => {
    const b = planBands(V)
    expect(b.map(x => x.rank)).toEqual([0, 1, 2, 3, 4])
    expect(b[0].base.map(n => n.id)).toEqual(['tb']); expect(b[0].dich.map(n => n.id)).toEqual(['td'])
    expect(b[3].mix.map(n => n.id)).toEqual(['mx']); expect(b[4].fill.map(n => n.id)).toEqual(['rot'])
  })
  it('ô đầu của từng nhánh; máy trên đường vào ô', () => {
    expect(planStart(V, 'BASE')?.id).toBe('tb'); expect(planStart(V, 'DICH')?.id).toBe('td')
    expect(planMachinesInto(V, 'ab')).toEqual(['UHT']); expect(planMachinesInto(V, 'mx')).toEqual(['UHT2']); expect(planMachinesInto(V, 'db')).toEqual([])
  })
  it('sơ đồ có vòng không treo; mẻ không quy trình có một ô', () => {
    expect(() => planRanks({ nodes: [T('a', 'BASE'), T('b', 'BASE')], edges: [{ from: 'a', to: 'b', machine: null }, { from: 'b', to: 'a', machine: null }] })).not.toThrow()
    const s = singleStepView('DICH', 'TRON')
    expect(planBands(s)[0].dich).toHaveLength(1); expect(planStart(s, 'DICH')?.id).toBe('_first')
  })
})
