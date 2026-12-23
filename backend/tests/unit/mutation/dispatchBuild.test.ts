// MÁY TỰ GHÉP XE — hai tầng (23/12, đợt làm hỏng code): (A) trăm ngày đơn ngẫu nhiên so với cách tính RIÊNG viết lại từ luật, không gọi hàm của máy
// ghép; (B) từng luật nhỏ với số tính tay. Tiền cước lấy từ services/freight (có bộ kiểm riêng). Đỏ ở (A) thì chạy lại đúng số seed in trong câu lỗi.
import { describe, it, expect } from 'vitest'
import { billedPallets, computeFreight, effectiveAt, routeTariff } from '../../../src/services/freight'
import {
  buildCtx, condsOf, priceCombo, priceFor, runDispatch, sharePct, splitLoad, splitOversize, suggestVehicle, tripLoad, underPctOf,
  type DispatchTrip, type EngineAllocation, type EngineCarrier, type EngineInput, type EngineLine, type EngineModel, type EngineOd, type EngineSurcharge, type EngineTariff, type ShareActual,
} from '../../../src/services/dispatchEngine'

const DAY = '2026-09-25'
const model = (id: string, o: Partial<EngineModel> = {}): EngineModel => ({ id, sap_code: id, name: `Xe ${id}`, parent_type_name: 'T', capacity_mode: 'PALLET', max_pallets: 9, max_tons: null, tariff_unit: 'PER_PALLET', serve_conditions: null, max_drops: 9, is_active: true, ...o })
const M9 = model('M9'), M16 = model('M16', { max_pallets: 16 })
const carrier = (id: string): EngineCarrier => ({ id, code: id, name: `ĐVVT ${id}` })
const tariff = (c: string, m: string, w: string, price: number, o: Partial<EngineTariff> = {}): EngineTariff => ({ id: `${c}|${m}|${w}`, transport_company_id: c, vehicle_model_id: m, ward_code: w, price, distance_km: 10, effective_from: '2026-01-01', effective_to: null, is_active: true, ...o })
const line = (pallets: number | null, o: Partial<EngineLine> = {}): EngineLine => ({ material_code: 'M1', qty_base: 1, pallets, kg: pallets == null ? null : pallets * 500, category: 'FG01', condition: null, ...o })
const od = (n: string, ward: string, pallets: number, o: Partial<EngineOd> = {}): EngineOd => ({ od_number: n, ship_to_code: `S${n}`, ship_to_name: null, ward_code: ward, region_code: 'R1', channel: null, flow: 'SALE', lines: [line(pallets)], max_customers: 9, ...o })
const params = { day: DAY, allow_mix_channels: false, underload_pct: null, code_prefix: 'K_', start_seq: 1 }
const WARDS = ['W1', 'W2', 'W3', 'W4']
const TARIFFS = WARDS.flatMap(w => [tariff('A', 'M9', w, 100_000), tariff('A', 'M16', w, 150_000)])
const input = (ods: EngineOd[], o: Partial<EngineInput> = {}): EngineInput => ({ ods, models: [M9, M16], carriers: [carrier('A'), carrier('B')], tariffs: TARIFFS, surcharges: [], allocations: [], share_targets: [], share_actual: {}, params, ...o })
const run = (ods: EngineOd[], o: Partial<EngineInput> = {}) => runDispatch(input(ods, o))
const lots = (r: { trips: DispatchTrip[] }) => r.trips.map(t => t.ods.map(x => x.od_number).sort().join('+')).sort()
const warn = (t: DispatchTrip) => t.warnings.join('\n')

// ───────── (A) ngày đơn ngẫu nhiên ─────────
const uniq = <T,>(a: T[]) => [...new Set(a)]
const r3 = (x: number) => Math.round(x * 1000) / 1000
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)
function rng(seed: number) { let s = seed * 7919 + 17; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 } }
const FOLLOW = 'PM01'

function dayOf(seed: number): EngineInput {
  const R = rng(seed), pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)], yes = (p: number) => R() < p, int = (a: number, b: number) => a + Math.floor(R() * (b - a + 1))
  const cold = yes(0.5), COMBO = ['LANH', 'THUONG']
  const models = [model('P04', { max_pallets: 4 }), model('P09'), model('P16', { max_pallets: 16, multi_vehicle: !yes(0.3) }), model('T05', { capacity_mode: 'TON', max_pallets: null, max_tons: 5, tariff_unit: 'PER_TRIP' })]
    .map(m => ({ ...m, max_drops: pick([null, 2, 3, 9, 9]), serve_conditions: cold ? pick([['THUONG'], ['LANH'], COMBO, null]) : null }))
  const cs = ['C', 'A', 'B'].map(carrier)
  const tariffs = cs.flatMap(c => models.flatMap(m => WARDS.filter(() => yes(0.75)).map(w => tariff(c.id, m.id, w, m.tariff_unit === 'PER_TRIP' ? int(3000, 14_000) * 101 : int(600, 2400) * 101, { distance_km: int(5, 90) }))))
  const allocations: EngineAllocation[] = []
  for (const c of cs) { if (yes(0.35)) allocations.push({ area_kind: 'WARD', area_code: pick(WARDS), transport_company_id: c.id, priority: int(1, 2), effective_from: '2026-01-01', effective_to: null }); if (yes(0.3)) allocations.push({ area_kind: 'REGION', area_code: pick(['R1', 'R2']), transport_company_id: c.id, priority: int(1, 2), effective_from: yes(0.8) ? '2026-01-01' : '2027-01-01', effective_to: null }) }
  const wardRegion: Record<string, string> = { W1: 'R1', W2: 'R1', W3: 'R1', W4: 'R2' }
  const ods = Array.from({ length: int(4, 14) }, (_, i) => {
    const w = pick(WARDS), cat = pick(['FG01', 'FG01', 'FG02']), k = int(1, 9)
    const mk = (p: number, c: string | null): EngineLine => line(p, { material_code: `M${int(1, 5)}`, category: c, condition: cold && c !== FOLLOW ? (c === 'FG02' ? 'LANH' : 'THUONG') : null })
    const lines = yes(0.12) ? [mk(int(1, 9) / 10, FOLLOW)] : yes(0.08) ? [mk(int(1, 30) / 10, null)] : yes(0.3) ? [mk(int(5, 60) / 10, cat), mk(int(1, 40) / 10, cat)] : [mk(int(3, 90) / 10, cat)]
    return od(`D${String(i).padStart(2, '0')}`, w, 0, { ship_to_code: `K${w}${k % 4}`, region_code: wardRegion[w], channel: k % 4 === 2 ? 'MT' : 'GT', separate: k % 4 === 3 && w === 'W3', lines, max_customers: pick([null, 2, 4, 9, 9]), allowed_models: yes(0.25) ? models.filter(() => yes(0.6)).map(m => m.id).concat('P16') : null })
  })
  return { ods, models, carriers: cs, tariffs, surcharges: [], allocations,
    share_targets: cs.filter(() => yes(0.4)).map(c => ({ transport_company_id: c.id, share_pct: int(10, 80), basis: pick(['TRIPS', 'PALLETS', 'TONS'] as const) })),
    share_actual: yes(0.5) ? { A: { trips: int(0, 5), pallets: int(0, 50), tons: int(0, 25) }, B: { trips: int(0, 5), pallets: int(0, 50), tons: int(0, 25) } } : {},
    params: { ...params, allow_mix_channels: yes(0.4), allow_mix_categories: yes(0.4), follow_categories: [FOLLOW], combo_conditions: cold ? COMBO : [], max_vehicles: pick([1, 1, 2, 3]), start_seq: int(1, 20), free_seqs: yes(0.3) ? [2, 5] : undefined } }
}
// — tính lại từ luật —
type Load = { ods: EngineOd[]; lines: EngineLine[]; p: number; t: number; wards: string[]; stops: number; conds: string[]; region: string | null }
const loadOf = (ods: EngineOd[]): Load => { const lines = ods.flatMap(o => o.lines); return { ods, lines, p: r3(sum(lines.map(l => l.pallets!))), t: r3(sum(lines.map(l => l.kg! / 1000))), wards: uniq(ods.map(o => o.ward_code!)).sort(), stops: uniq(ods.map(o => o.ship_to_code)).length, conds: uniq(lines.map(l => l.condition).filter((c): c is string => !!c)), region: ods[0].region_code } }
const serves = (m: EngineModel, conds: string[]) => !m.serve_conditions?.length || conds.every(c => m.serve_conditions!.includes(c))
const holds = (m: EngineModel, l: Load) => (m.capacity_mode === 'TON' ? l.t <= m.max_tons! + 1e-9 : l.p <= m.max_pallets! + 1e-9)
const pctOf = (m: EngineModel, l: Load) => Math.round((m.capacity_mode === 'TON' ? l.t / m.max_tons! : l.p / m.max_pallets!) * 1000) / 10
const fleet = (I: EngineInput, l: Load) => { const main = I.params.allow_mix_categories ? l.ods : l.ods.filter(o => o.lines.some(x => x.category !== FOLLOW)); return I.models.filter(m => main.every(o => !o.allowed_models || o.allowed_models.includes(m.id))) }
const drops = (m: EngineModel, l: Load) => l.stops <= (m.max_drops ?? 1)
type Pick1 = { c: string; total: number; why: string[] }
function price1(I: EngineInput, m: EngineModel, c: string, wards: string[], p: number, t: number, stops: number) {
  const { tariff } = routeTariff(I.tariffs.filter(x => x.transport_company_id === c && x.vehicle_model_id === m.id && wards.includes(x.ward_code)), wards, DAY)
  return tariff ? { total: computeFreight({ unit: m.tariff_unit, tariff, surcharges: [], pallets: p, tons: t, stops }).total!, ward: tariff.ward_code } : null
}
function carrierFor(I: EngineInput, l: Load, act: Record<string, ShareActual>, price: (c: string) => { total: number; ward: string } | null): Pick1 | null {
  let pool = I.carriers.map(c => c.id).sort().map(c => ({ c, f: price(c) })).filter((x): x is { c: string; f: { total: number; ward: string } } => !!x.f)
  if (!pool.length) return null
  const why: string[] = [], n = pool.length, far = pool[0].f.ward
  for (const [k, code] of [['WARD', far], ['REGION', l.region]]) {
    const rows = effectiveAt(I.allocations, DAY).filter(a => a.area_kind === k && a.area_code === code && pool.some(x => x.c === a.transport_company_id))
    if (!rows.length) continue
    const best = Math.min(...rows.map(a => a.priority)); pool = pool.filter(x => rows.some(a => a.priority === best && a.transport_company_id === x.c)); why.push('Phân tuyến'); break
  }
  const all = Object.values(act), shareOf = (c: string, b: 'TRIPS' | 'PALLETS' | 'TONS') => { const k = ({ TRIPS: 'trips', PALLETS: 'pallets', TONS: 'tons' } as const)[b], d = sum(all.map(a => a[k])); return d > 0 ? Math.round((act[c]?.[k] ?? 0) / d * 1000) / 10 : 0 }
  const low = pool.filter(x => I.share_targets.some(s => s.transport_company_id === x.c && shareOf(x.c, s.basis) < s.share_pct))
  if (low.length) { pool = low; why.push('Dưới tỷ trọng kỳ') }
  pool.sort((a, b) => a.f.total - b.f.total || (a.c < b.c ? -1 : 1))
  why.push(pool.length > 1 ? `Cước thấp nhất trong ${pool.length} ĐVVT ${pool.length < n ? 'còn lại sau lọc' : 'có cước'}` : n === 1 ? 'ĐVVT duy nhất có cước' : low.length === 1 ? 'ĐVVT duy nhất đang dưới tỷ trọng kỳ' : 'ĐVVT duy nhất của phân tuyến')
  return { c: pool[0].c, total: pool[0].f.total, why }
}
const size = (a: EngineModel, b: EngineModel) => (a.max_pallets ?? 1e9) - (b.max_pallets ?? 1e9) || (a.max_tons ?? 1e9) - (b.max_tons ?? 1e9) || (a.id < b.id ? -1 : 1)
const comboCar = (I: EngineInput, m: EngineModel) => I.params.combo_conditions!.filter(c => serves(m, [c])).length >= 2
const needTwo = (I: EngineInput, l: Load) => I.params.combo_conditions!.filter(c => l.conds.includes(c)).length >= 2
type Choice = { ms: string[]; c: string | null; total: number | null; why: string[]; small?: boolean }
function single(I: EngineInput, l: Load, act: Record<string, ShareActual>): Choice {
  const ok = fleet(I, l).filter(m => serves(m, l.conds) && holds(m, l) && drops(m, l)).sort(size)
  const plain = I.params.combo_conditions!.length >= 2 && !needTwo(I, l) ? ok.filter(m => !comboCar(I, m)) : ok
  for (const list of [plain, ok.filter(m => !plain.includes(m))]) {
    const priced = list.flatMap(m => { const o = carrierFor(I, l, act, c => price1(I, m, c, l.wards, l.p, l.t, l.stops)); return o ? [{ m, o }] : [] })
    if (!priced.length) continue
    const full = priced.filter(x => pctOf(x.m, l) >= 70)
    const best = full.length ? full.reduce((a, b) => (b.o.total < a.o.total ? b : a)) : priced[0]
    return { ms: [best.m.id], c: best.o.c, total: best.o.total, why: best.o.why, small: !full.length }
  }
  return { ms: (plain[0] ?? ok[0]) ? [(plain[0] ?? ok[0]).id] : [], c: null, total: null, why: [] }
}
function choose(I: EngineInput, l: Load, act: Record<string, ShareActual>): Choice {
  const one = single(I, l, act), K = I.params.max_vehicles ?? 1
  if (K < 2) return one
  const ok = fleet(I, l).filter(m => serves(m, l.conds) && drops(m, l) && m.multi_vehicle !== false)
  const plain = I.params.combo_conditions!.length >= 2 && !needTwo(I, l) ? ok.filter(m => !comboCar(I, m)) : ok
  let best: Choice | null = null
  for (const tier of plain.length && plain.length < ok.length ? [plain, ok] : [ok]) {
    const has = tier.filter(m => I.tariffs.some(t => t.vehicle_model_id === m.id && l.wards.includes(t.ward_code)))
    const list = (has.length ? has : tier).sort((a, b) => (b.max_tons ?? 0) - (a.max_tons ?? 0) || (b.max_pallets ?? 0) - (a.max_pallets ?? 0))
    let any = false
    const go = (from: number, ms: EngineModel[]) => {
      if (ms.length >= 2) {
        const parts = uniq(ms.map(m => m.capacity_mode)).length === 1 ? splitLoad(ms, l.p, l.t) : null
        if (parts) {
          any = true
          const o = carrierFor(I, l, act, c => { const f = ms.map((m, i) => price1(I, m, c, l.wards, parts[i].pallets!, parts[i].tons!, l.stops)); return f.every(Boolean) ? { total: sum(f.map(x => x!.total)), ward: f[0]!.ward } : null })
          if (o && (!best || o.total < best.total!)) best = { ms: ms.map(m => m.id), c: o.c, total: o.total, why: o.why }
        }
      }
      if (ms.length < K) for (let i = from; i < list.length; i++) go(i, [...ms, list[i]])
    }
    go(0, []); if (any) break
  }
  const b = best as Choice | null
  return b && (one.total == null || b.total! <= one.total - 1) ? b : one
}
const chanOk = (I: EngineInput, a: EngineOd, b: EngineOd) => I.params.allow_mix_channels || a.channel === b.channel
const mainCats = (o: EngineOd) => uniq(o.lines.map(l => l.category).filter(c => c && c !== FOLLOW))

describe('ngày đơn ngẫu nhiên: máy ghép xe so với cách tính riêng', () => {
  const N = 160
  it(`${N} ngày: không mất đơn, đúng luật ghép, đúng xe, đúng ĐVVT, đúng tiền`, () => {
    let multi = 0, two = 0, checked = 0, waited = 0
    for (let seed = 1; seed <= N; seed++) {
      const I = dayOf(seed), r = runDispatch(I), at = (s: string) => `seed ${seed} · ${s}`, by = new Map(I.ods.map(o => [o.od_number, o]))
      // không mất, không trùng
      const seen = r.trips.flatMap(t => t.ods.flatMap(o => (o.part && o.part.index > 1 ? [] : [o.od_number])))
      expect([...seen, ...r.unplanned.map(u => u.od_number)].sort(), at('đơn')).toEqual(I.ods.map(o => o.od_number).sort())
      expect(r3(sum(r.trips.flatMap(t => t.ods.map(o => o.pallets!)))), at('pallet')).toBe(r3(sum(uniq(seen).flatMap(n => by.get(n)!.lines.map(l => l.pallets!)))))
      waited += r.unplanned.length
      // số xe: lấp số trống rồi nối tiếp
      const free = I.params.free_seqs ?? []
      expect(r.trips.map(t => t.group_code), at('số xe')).toEqual(r.trips.map((_, i) => `K_${i < free.length ? free[i] : I.params.start_seq + i - free.length}`))
      // chờ: chỉ đơn toàn hàng đi kèm, hoặc đơn quá xe
      for (const u of r.unplanned) expect(u.code === 'TOO_BIG' || (u.code === 'FOLLOW_ONLY' && !I.params.allow_mix_categories && !by.get(u.od_number)!.lines.some(l => l.category !== FOLLOW)), at(`chờ ${u.od_number} ${u.code}`)).toBe(true)
      const act: Record<string, ShareActual> = structuredClone(I.share_actual)
      for (const t of r.trips) {
        const ods = t.ods.map(o => by.get(o.od_number)!), whole = t.ods.every(o => !o.part) && !t.oversize, w = at(`xe ${t.seq} [${t.ods.map(o => o.od_number)}]`)
        if (t.ods.length > 1) multi++
        expect(uniq(ods.map(o => o.region_code)).length, w).toBe(1)
        for (const a of ods) for (const b of ods) { expect(chanOk(I, a, b), w).toBe(true); if (a.separate) expect(b.ship_to_code, w).toBe(a.ship_to_code) }
        if (!I.params.allow_mix_categories) expect(uniq(ods.flatMap(mainCats)).length, w).toBeLessThanOrEqual(1)
        expect(t.stops === 1 || t.stops <= Math.min(...ods.map(o => o.max_customers ?? 1)), w).toBe(true)
        if (whole) {
          checked++
          const l = loadOf(ods), c = choose(I, l, act)
          expect({ ms: t.vehicles.map(v => v.model.id), c: t.carrier?.id ?? null, total: t.freight.total }, w).toEqual({ ms: c.ms, c: c.c, total: c.total })
          if (c.ms.length > 1) two++
          for (const y of c.why) expect(t.carrier_reasons.join(' · '), w).toContain(y)
          if (c.ms.length === 1) expect(t.carrier_reasons.join(' · ').includes('Không dòng xe nào chở đủ tải'), w).toBe(!!c.small)
          expect({ p: t.pallets, t: t.tons, wards: t.wards, stops: t.stops, conds: t.conditions, cats: t.categories }, w).toEqual({ p: l.p, t: l.t, wards: l.wards, stops: l.stops, conds: l.conds.sort(), cats: uniq(l.lines.map(x => x.category).filter(Boolean)).sort() })
          if (c.ms.length === 1) expect([t.load.pct, t.underload], w).toEqual([pctOf(t.vehicle_model!, l), pctOf(t.vehicle_model!, l) < 70])
        }
        if (t.carrier) { const a = act[t.carrier.id] ??= { trips: 0, pallets: 0, tons: 0 }; a.trips++; a.pallets += t.pallets!; a.tons += t.tons! }
      }
      // tổng kết
      const S = r.summary, tr = r.trips
      expect({ ...S, shares: 0 }, at('tổng')).toEqual({ trips: tr.length, ods: uniq(seen).length, pallets: r3(sum(tr.map(t => t.pallets!))), tons: r3(sum(tr.map(t => t.tons!))), freight_total: sum(tr.map(t => t.freight.total ?? 0)), unpriced: tr.filter(t => t.freight.total === null).length, underload: tr.filter(t => t.underload).length, oversize: tr.filter(t => t.oversize).length, shares: 0 })
      expect(S.shares.map(s => [s.code, s.trips, s.pallets, s.tons, s.target_pct]), at('tỷ trọng')).toEqual(I.carriers.map(c => c.id).sort().map(c => ({ c, a: act[c] ?? { trips: 0, pallets: 0, tons: 0 }, g: I.share_targets.find(s => s.transport_company_id === c) })).filter(x => x.a.trips > 0 || x.g).map(x => [x.c, x.a.trips, r3(x.a.pallets), r3(x.a.tons), x.g?.share_pct ?? null]))
    }
    // các ca khó phải thật sự xuất hiện, không thì bộ kiểm này xanh vì không hỏi gì
    expect({ multi: multi > 100, two: two > 15, checked: checked > 500, waited: waited > 5 }, JSON.stringify({ multi, two, checked, waited })).toEqual({ multi: true, two: true, checked: true, waited: true })
  })
  it('gộp tới cùng: không còn hai xe cùng vùng mà gộp lại vẫn vừa và không đắt hơn đi riêng', () => {
    let asked = 0
    for (let seed = 1; seed <= N; seed++) {
      const I = dayOf(seed); I.params.max_vehicles = 1
      const by = new Map(I.ods.map(o => [o.od_number, o])), T = runDispatch(I).trips.filter(t => t.ods.every(o => !o.part) && !t.oversize).map(t => t.ods.map(o => by.get(o.od_number)!))
      const key = (o: EngineOd) => [o.separate ? o.ship_to_code : '', o.region_code, I.params.allow_mix_channels ? '' : o.channel].join('|'), cat = (os: EngineOd[]) => uniq(os.flatMap(mainCats)).join('+')
      for (const a of T) {
        const la = loadOf(a), ca = single(I, la, I.share_actual), ma = I.models.find(m => m.id === ca.ms[0])
        if (ma && pctOf(ma, la) >= 70) continue
        for (const b of T) {
          if (a === b || key(a[0]) !== key(b[0]) || (!I.params.allow_mix_categories && cat(a) !== cat(b))) continue
          const l = loadOf([...b, ...a]); if (l.stops > Math.min(...l.ods.map(o => o.max_customers ?? 1))) continue
          const fam = fleet(I, l), has = fam.filter(m => I.tariffs.some(t => t.vehicle_model_id === m.id && l.wards.includes(t.ward_code)))
          if (!(has.length ? has : fam).some(m => serves(m, l.conds) && holds(m, l) && drops(m, l))) continue
          asked++
          const cb = single(I, loadOf(b), I.share_actual), cm = single(I, l, I.share_actual)
          expect(cm.total != null && ca.total != null && cb.total != null && cm.total > ca.total + cb.total, `seed ${seed}: [${a.map(o => o.od_number)}] ${ca.total} + [${b.map(o => o.od_number)}] ${cb.total} → ${cm.total}`).toBe(true)
        }
      }
    }
    expect(asked).toBeGreaterThan(30)
  })
  it('đảo thứ tự mọi danh sách đầu vào ⇒ cùng kết quả, và không sửa dữ liệu của người gọi', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const I = dayOf(seed), frozen = JSON.stringify(I), a = runDispatch(I)
      expect(JSON.stringify(I), `seed ${seed}`).toBe(frozen)
      const rev = <T,>(x: T[]) => [...x].reverse()
      expect(runDispatch({ ...I, ods: rev(I.ods), models: rev(I.models), carriers: rev(I.carriers), tariffs: rev(I.tariffs), allocations: rev(I.allocations), share_targets: rev(I.share_targets) }), `seed ${seed}`).toEqual(a)
    }
  })
})

// ───────── (B) từng luật nhỏ, số tính tay ─────────
const sur = (o: Partial<EngineSurcharge>): EngineSurcharge => ({ id: 's', kind: 'STOP', amount: 10_000, per: 'PER_TRIP', count_mode: 'ALL_STOPS', min_stops: 1, effective_from: '2026-01-01', effective_to: null, is_active: true, transport_company_id: 'A', vehicle_model_id: null, ...o })
describe('tính cước một xe', () => {
  const f = (o: Partial<EngineInput>, m = M9, wards = ['W1'], p: number | null = 3, t: number | null = 1.5, stops = 2) => priceFor(buildCtx(input([], o)), m, 'A', wards, stops, p, t)
  it('phụ phí: chung + riêng dòng xe; bỏ của nhà xe khác, dòng xe khác, hết hạn; phí rớt điểm chưa khai số điểm ⇒ từ điểm thứ hai', () => {
    const list = [sur({ id: '1', kind: 'A1', amount: '10000' as unknown as number }), sur({ id: '2', kind: 'A2', amount: 7000, vehicle_model_id: 'M9' }), sur({ id: '3', kind: 'A3', vehicle_model_id: 'M16' }), sur({ id: '4', kind: 'A4', transport_company_id: 'B' }), sur({ id: '5', kind: 'A5', effective_to: '2026-02-01' }),
      sur({ id: '6', kind: 'DROP', per: 'PER_STOP', amount: 500, min_stops: undefined as unknown as number }), sur({ id: '7', kind: 'TON', per: 'PER_TON', amount: 1000 })]
    const r = f({ surcharges: list })
    expect(Object.fromEntries(r.surcharges.map(x => [x.kind, x.total]))).toEqual({ A1: 10_000, A2: 7000, DROP: 1000, TON: 1500 }); expect([r.base, r.total, r.billed_pallets, r.tariff_id, r.ward, r.unit, r.reason, r.missing_wards]).toEqual([300_000, 319_500, 3, 'A|M9|W1', 'W1', 'PER_PALLET', null, undefined])
    expect(f({ surcharges: list }, M9, ['W1'], 3, 1.5, 1).surcharges.map(x => x.kind)).not.toContain('DROP'); expect(f({ surcharges: list }, M9, ['W1'], 3, null).surcharges.find(x => x.kind === 'TON')?.total ?? 0).toBe(0)
    expect(f({}).surcharges).toEqual([])
  })
  it('thiếu cước / thiếu số pallet ⇒ không ra tiền, nói vì sao; cước theo chuyến không cần pallet', () => {
    const none = { total: null, base: null, billed_pallets: null, tariff_id: null, surcharges: [] }
    expect(f({}, M9, ['X', 'Y'])).toEqual({ ...none, unit: 'PER_PALLET', ward: null, reason: 'Chưa có bảng cước (Xe M9 · phường X, Y)' }); expect(f({}, M9, []).reason).toBe('Chưa có bảng cước (Xe M9 · phường ?)')
    expect(f({}, M9, ['W1'], null)).toEqual({ ...none, unit: 'PER_PALLET', ward: 'W1', reason: 'Không đo được số pallet' }); expect(f({}, model('M9', { tariff_unit: 'PER_TRIP' }), ['W1'], null)).toMatchObject({ total: 100_000, reason: null })
  })
  it('nhiều phường: phường đắt nhất, hoà thì phường xa; km chưa khai xếp sau; nêu phường thiếu cước', () => {
    const t = (w: string, price: unknown, km: unknown) => tariff('A', 'M9', w, price as number, { distance_km: km as number })
    expect(f({ tariffs: [t('W1', '90000', '9'), t('W2', '100000', null), t('W3', '100000', '5')] }, M9, ['W1', 'W2', 'W3', 'W7'])).toMatchObject({ ward: 'W3', base: 300_000, missing_wards: ['W7'] })
  })
  it('thẻ nhiều xe: cộng tiền, pallet, phụ phí từng xe; không đổi danh sách gọi vào; xe chưa có pallet tính tiền ⇒ không cộng pallet', () => {
    const ms = [M9, M16], c = (o: Partial<EngineInput>, m = ms, p: number | null = 20, t: number | null = 10) => priceCombo(buildCtx(input([], o)), m, 'A', ['W1'], 1, p, t)
    const r = c({ surcharges: [sur({ amount: 5000 })] })
    expect(ms.map(m => m.id)).toEqual(['M9', 'M16']); expect(r.parts.map(x => [x.model.id, x.pallets, x.tons, x.freight])).toEqual([['M16', 16, 8, 2_405_000], ['M9', 4, 2, 405_000]])
    expect(r.freight).toMatchObject({ total: 2_810_000, base: 2_800_000, billed_pallets: 20, reason: null, ward: 'W1' }); expect(r.freight.surcharges).toHaveLength(2)
    const one = c({}, [M9], 4, 2); expect(one.parts).toEqual([{ model: M9, pallets: 4, tons: 2, freight: 400_000 }]); expect(one.freight.total).toBe(400_000)
    expect(c({ tariffs: [tariff('A', 'M16', 'W1', 1000)] }).freight).toMatchObject({ total: null, base: null, surcharges: [], reason: 'Chưa có bảng cước (Xe M9 · phường W1)' })
  })
  it('tổ hợp nhỏ hơn tải (người ép): chia theo tỷ lệ sức chứa, xe tấn chia theo tấn; thiếu số thì để trống', () => {
    const c = (m: EngineModel[], p: number | null, t: number | null) => priceCombo(buildCtx(input([])), m, 'A', ['W1'], 1, p, t).parts.map(x => [x.pallets, x.tons])
    expect(c([M9, M16], 50, 25)).toEqual([[32, 16], [18, 9]]); expect(c([M9, M16], 50, null)).toEqual([[32, null], [18, null]])
    const T = (id: string, n: number) => model(id, { capacity_mode: 'TON', max_pallets: null, max_tons: n }); expect(c([T('a', 2), T('b', 8)], 30, 20)).toEqual([[24, 16], [6, 4]]); expect(c([T('a', 2), T('b', 8)], null, 20)).toEqual([[null, 16], [null, 4]])
  })
})
describe('ngưỡng, tỷ trọng, tách đơn', () => {
  it('Non tải: dải của dòng xe → ngưỡng kho (> 0) → 70; đúng ngưỡng thì không Non tải', () => {
    const b = (v: number | null) => model('b', { max_pallets: 10, load_min_pct: v })
    expect([underPctOf(b(0), 50), underPctOf(b(90), 50), underPctOf(b(null), 50), underPctOf(b(null), 0), underPctOf(b(null), -5), underPctOf(null, null), underPctOf(b(NaN), 40)]).toEqual([0, 90, 50, 70, 70, 70, 40])
    expect(tripLoad(b(null), 7, 1, null)).toMatchObject({ pct: 70, underload: false, max_pct: 100 }); expect(tripLoad(b(null), 6.9, 1, null).underload).toBe(true); expect(tripLoad(b(0), 0.1, 1, 50)).toMatchObject({ underload_pct: 0, underload: false }); expect(tripLoad(null, 5, 1, null)).toMatchObject({ pct: null, underload: null, max_pct: 100 })
  })
  it('tỷ trọng theo chuyến / pallet / tấn; chưa có gì ⇒ không tính', () => {
    const a = { trips: 1, pallets: 30, tons: 2 }, T = { trips: 3, pallets: 40, tons: 16 }, o = { trips: 0, pallets: 0, tons: 0 }
    expect((['TRIPS', 'PALLETS', 'TONS'] as const).flatMap(b => [sharePct(b, a, T), sharePct(b, a, o)])).toEqual([33.3, null, 75, null, 12.5, null])
  })
  it('tách đơn: dòng lớn trước, cùng pallet thì nặng trước rồi theo mã; mỗi phần lấp chỗ trống của phần trước', () => {
    const L = (c: string, p: number | null, kg: number | null) => line(p, { material_code: c, kg })
    const parts = (lines: EngineLine[], big = M9) => splitOversize(od('1', 'W1', 0, { lines }), big).map(u => [u.lines.map(l => l.material_code).join(''), u.part?.index, u.part?.of, u.oversize])
    expect(parts([L('d', 3, 1), L('c', 5, 1), L('b', 5, 9), L('a', 5, 1)])).toEqual([['bd', 1, 3, false], ['a', 2, 3, false], ['c', 3, 3, false]])
    expect(parts([L('a', 1, 1), L('b', 12, 1), L('c', 8, 1)])).toEqual([['b', 1, 2, true], ['ca', 2, 2, false]])
    const T5 = model('T5', { capacity_mode: 'TON', max_pallets: null, max_tons: 5 }); expect(parts([L('a', null, 3000), L('b', null, null), L('c', null, 4000)], T5)[0]).toEqual(['c', 1, 3, false])
    const src = [L('a', 5, 1), L('b', 8, 1)]; parts(src); expect(src.map(l => l.material_code)).toEqual(['a', 'b'])
  })
  it('điều kiện của hàng: theo chỗ tồn thật thay theo loại; bỏ trống, bỏ trùng, xếp thứ tự', () => expect(condsOf([line(1, { condition: 'B' }), line(1, { condition: 'X', conditions: ['C', 'A'] }), line(1, { condition: 'B' }), line(1), line(1, { conditions: [''] })])).toEqual(['A', 'B', 'C']))
})
describe('đơn không lên xe', () => {
  const un = (o: Partial<EngineOd>, i: Partial<EngineInput> = {}) => { const r = run([od('1', 'W1', 3, o)], i); expect(r.trips).toEqual([]); return r.unplanned[0] }
  it('nói đúng lý do và số', () => {
    expect(un({ flow: 'RETURN' })).toEqual({ od_number: '1', ship_to_code: 'S1', reason: 'Phân loại RETURN không lên xe' }); expect(un({ lines: [] }).reason).toBe('OD không có dòng hàng')
    expect(un({ lines: [line(null), line(null), line(null, { kg: 5 }), line(2, { kg: null })] }).reason).toContain('(2 dòng thiếu quy cách')
    expect(un({ allowed_models: ['zz', 'yy'] })).toMatchObject({ code: 'NO_VEHICLE', reason: expect.stringContaining('Khách chỉ được vào 2 dòng xe đã khai') }); expect(un({ allowed_models: [] }).reason).toContain('Khách chưa có dòng xe nào được vào')
    expect(un({}, { models: [model('x', { max_pallets: null })] }).reason).toBe('Chưa có dòng xe con nào gán cha + khai sức chứa'); expect(run([od('1', 'W1', 3)], { models: [] }).summary).toMatchObject({ trips: 0, ods: 0, pallets: 0, freight_total: 0 })
  })
  it('chỉ thiếu tấn hoặc chỉ thiếu pallet ⇒ vẫn lên xe đo được', () => {
    expect(run([od('1', 'W1', 0, { lines: [line(3, { kg: null })] })]).trips[0]).toMatchObject({ pallets: 3, tons: null, carrier: { id: 'A' } })
    const T5 = model('T5', { capacity_mode: 'TON', max_pallets: null, max_tons: 5, tariff_unit: 'PER_TRIP' }); expect(run([od('1', 'W1', 0, { lines: [line(null, { kg: 4000 })] })], { models: [T5], tariffs: [tariff('A', 'T5', 'W1', 7)] }).trips[0]).toMatchObject({ pallets: null, tons: 4, freight: { total: 7 }, load: { pct: 80 } })
  })
})
describe('chọn xe: câu giải thích và cảnh báo', () => {
  const t1 = (o: EngineOd | EngineOd[], i: Partial<EngineInput> = {}) => run(Array.isArray(o) ? o : [o], i).trips[0]
  it('đủ tải ở hai dòng xe cùng tiền ⇒ xe nhỏ; đắt hơn thì thua dù nhỏ hơn', () => {
    const X = model('X10', { max_pallets: 10 }), Y = model('Y12', { max_pallets: 12 }), P = (x: number, y: number) => ({ models: [Y, X], tariffs: [tariff('A', 'X10', 'W1', x), tariff('A', 'Y12', 'W1', y)] })
    expect([t1(od('1', 'W1', 9), P(5, 5)), t1(od('1', 'W1', 9), P(6, 5)), t1(od('1', 'W1', 9), P(5, 6))].map(t => t.vehicle_model!.id)).toEqual(['X10', 'Y12', 'X10'])
    expect(t1(od('1', 'W1', 7), P(5, 1)).vehicle_model!.id).toBe('X10')   // 7/10 = đúng 70 % là đủ tải, 7/12 thì không
    expect(t1(od('1', 'W1', 7), P(5, 1)).carrier_reasons.join()).not.toContain('Không dòng xe nào chở đủ tải'); expect(t1(od('1', 'W1', 2), P(5, 1)).carrier_reasons).toContain('Không dòng xe nào chở đủ tải (dưới 70%) — chọn dòng xe nhỏ nhất còn vừa có cước')
  })
  it('không ai chào giá ⇒ xe nhỏ nhất vừa tải, không nhà xe, cảnh báo và lý do như nhau', () => {
    const t = t1(od('1', 'W1', 2.5), { tariffs: [] })
    expect(t).toMatchObject({ vehicle_model: { id: 'M9' }, carrier: null, freight: { total: null, base: null, billed_pallets: 3, unit: 'PER_PALLET', ward: 'W1', surcharges: [] }, vehicles: [{ pallets: 2.5, tons: 1.25, freight: null }], carrier_reasons: [] }); expect(t.warnings).toEqual(['Chưa có bảng cước cho tuyến/dòng xe này ở mọi ĐVVT — chọn dòng xe nhỏ nhất còn vừa tải']); expect(t.freight.reason).toBe(t.warnings[0])
  })
  it('mức bảo quản: không xe nào phục vụ / phục vụ nhưng nhỏ — mỗi ca một câu, dùng nhãn tiếng Việt', () => {
    const cold = (p: number) => od('1', 'W1', 0, { lines: [line(p, { condition: 'L' })] }), lab = { condition_labels: { L: '2–8 °C' } }
    expect(warn(t1(cold(5), { ...lab, models: [model('M9', { serve_conditions: ['N'] })] }))).toBe('Không dòng xe nào phục vụ điều kiện bảo quản 2–8 °C — khai ở Cài đặt TMS → Mã dòng xe')
    const t = t1(cold(12), { ...lab, models: [model('M9', { serve_conditions: ['L'], max_tons: 4 }), model('M16', { max_pallets: 16, serve_conditions: ['N'] })] }); expect(warn(t)).toContain('Một dòng hàng lớn hơn xe lớn nhất'); expect(t.oversize).toBe(true)
  })
  it('một mức ⇒ xe đúng mức trước, xe kết hợp là đường lui có nói; hai mức ⇒ xe kết hợp', () => {
    const K = model('K9', { serve_conditions: ['N', 'L'] }), N = model('N9', { serve_conditions: ['N'] }), P = { ...params, combo_conditions: ['N', 'L'] }, c = (x: string, p = 4) => line(p, { condition: x })
    const go = (lines: EngineLine[], prices: [string, number][]) => t1(od('1', 'W1', 0, { lines }), { models: [K, N], params: P, tariffs: prices.map(([m, v]) => tariff('A', m, 'W1', v)) })
    expect(go([c('N')], [['K9', 1], ['N9', 9]]).vehicle_model!.id).toBe('N9'); const back = go([c('N')], [['K9', 1]]); expect(back.vehicle_model!.id).toBe('K9'); expect(back.carrier_reasons.at(-1)).toContain('Không xe đúng mức bảo quản nào'); expect(go([c('N')], [['N9', 9]]).carrier_reasons.join()).not.toContain('kết hợp')
    expect(go([c('N'), c('L')], [['K9', 1], ['N9', 9]]).vehicle_model!.id).toBe('K9'); expect(go([c('N')], []).vehicle_model!.id).toBe('N9')   // không ai có cước ⇒ vẫn xe đúng mức
  })
  it('đơn lẫn hai loại kho: nêu tối đa ba số đơn; có thiếu cước phường thì nói phường nào', () => {
    const mix = (n: string) => od(n, 'W1', 0, { lines: [line(1), line(1, { category: 'FG02' })] }), P = { ...params, allow_mix_categories: false }
    expect(warn(t1(['1', '2', '3'].map(mix), { params: P }))).toMatch(/^3 OD chứa nhiều Loại kho \(FG01 \+ FG02\).*OD:1, 2, 3$/); expect(warn(t1(['1', '2', '3', '4'].map(mix), { params: P }))).toMatch(/OD:1, 2, 3…$/); expect(warn(t1(mix('1')))).toBe('')
    expect(warn(t1([od('1', 'W1', 4), od('2', 'W8', 4)]))).toContain('Chưa có cước phường W8 cho ĐVVT'); expect(t1(od('1', 'W1', 4)).warnings).toEqual([])
  })
  it('dòng đơn trên xe chụp đủ: kênh, đi riêng, số khách, mã hàng, tải theo loại', () => {
    const o = t1(od('1', 'W1', 0, { ship_to_name: 'Khách', channel: 'MT', separate: true, max_customers: 4, flow: 'STO', allowed_models: ['M9'], lines: [line(2, { material_code: 'a', condition: 'N' }), line(1, { material_code: 'b', category: 'FG02', kg: 0 })] })).ods[0]
    expect(o).toEqual({ od_number: '1', ship_to_code: 'S1', ship_to_name: 'Khách', ward_code: 'W1', pallets: 3, tons: 1, lines: 2, part: null, material_codes: ['a', 'b'], conditions: ['N'], cat_load: { FG01: 2.001, FG02: 1 }, transfer: true, allowed_models: ['M9'], separate: true, max_customers: 4, channel: 'MT', stop_seq: null })
    expect(t1(od('1', 'W1', 1, { channel: undefined as unknown as null })).ods[0]).toMatchObject({ channel: null, separate: false, allowed_models: null })
  })
  it('gợi ý gộp: nêu tối đa ba xe cùng vùng; một mình thì nói một mình; xe đủ tải không có gợi ý', () => {
    const solo1 = (n: string, w: string, p = 2) => od(n, w, p, { max_customers: 1 }), r = run([solo1('1', 'W1'), solo1('2', 'W2'), solo1('3', 'W3'), solo1('4', 'W4'), solo1('5', 'W4', 9), solo1('9', 'W1', 2.1)].map(o => (o.od_number === '9' ? { ...o, region_code: 'R2' } : o)))
    const h = Object.fromEntries(r.trips.map(t => [t.ods[0].od_number, t.merge_hint])); expect(h['1']).toBe('Non tải 22.2% — cùng vùng còn 4 chuyến (K_2, K_3, K_4); máy không gộp vì vượt điểm giao / vượt xe / đắt hơn đi riêng'); expect(h['5']).toBeNull(); expect(h['9']).toContain('Non tải 23.3% — không có chuyến cùng vùng để gộp')
  })
})
describe('thẻ nhiều xe', () => {
  const P = (n: number) => ({ ...params, max_vehicles: n })
  it('chỉ thắng khi rẻ hơn ít nhất 1 đồng; câu lý do nêu hai số tiền', () => {
    const go = (m9: number) => run([od('1', 'W1', 13)], { params: P(2), tariffs: [tariff('A', 'M9', 'W1', m9), tariff('A', 'M16', 'W1', 100)] }).trips[0]
    expect([go(100), go(99), go(101)].map(t => t.vehicles.length)).toEqual([1, 2, 1]); expect(go(99).carrier_reasons[0]).toBe('Ghép 2 xe (Xe M9 + Xe M9) 1.287 ₫ — rẻ hơn một xe Xe M16 1.300 ₫')
    expect(run([od('1', 'W1', 13)], { params: P(1), tariffs: [tariff('A', 'M9', 'W1', 99), tariff('A', 'M16', 'W1', 100)] }).trips[0].vehicles).toHaveLength(1)
  })
  it('đơn lớn hơn mọi xe: đi nguyên trên thẻ kể cả khi chưa có cước — ít xe nhất, chia tải từng xe', () => {
    const t = run([od('1', 'W1', 20)], { params: P(3), models: [M9], tariffs: [] }).trips[0]
    expect(t.vehicles.map(v => [v.model.id, v.pallets, v.tons, v.freight])).toEqual([['M9', 9, 4.5, null], ['M9', 9, 4.5, null], ['M9', 2, 1, null]]); expect(t).toMatchObject({ carrier: null, freight: { total: null, billed_pallets: 20, ward: 'W1', surcharges: [], unit: 'PER_PALLET' }, load: { pct: 74.1 }, oversize: false })
    expect(t.carrier_reasons).toEqual(['OD lớn hơn mọi dòng xe được vào — đi NGUYÊN trên 3 xe (Xe M9 + Xe M9 + Xe M9), không tách OD']); expect(t.warnings).toEqual(['Chưa có bảng cước đủ cho Xe M9 + Xe M9 + Xe M9 ở mọi ĐVVT — chọn tổ hợp ít xe nhất còn vừa tải'])
    expect(run([od('1', 'W1', 20)], { params: P(3), models: [M9, M16], tariffs: [] }).trips[0].vehicles).toHaveLength(2)
  })
  it('nhận thêm đơn nhỏ của CHÍNH khách đó khi không phải thêm xe; khách khác hoặc phải thêm xe thì không', () => {
    const go = (p: number, o: Partial<EngineOd> = {}) => lots(run([od('1', 'W1', 15), od('2', 'W1', p, { ship_to_code: 'S1', ...o })], { params: P(3), models: [M9] }))
    expect([go(3), go(3.1), go(3, { ship_to_code: 'S2' })]).toEqual([['1+2'], ['1', '2'], ['1', '2']])
  })
  it('số xe tối đa: bỏ trống hay hỏng ⇒ một xe, quá năm ⇒ năm', () => {
    const n = (v: unknown, p: number) => run([od('1', 'W1', p)], { models: [M9], params: { ...params, max_vehicles: v as number } }).trips.map(t => t.vehicles.length); expect([n(undefined, 13), n('x', 13), n(9, 45), n(9, 46), n(2.9, 18)]).toEqual([[1], [1], [5], [1], [2]])
  })
})
describe('không trộn loại kho: hàng đi kèm và mã chưa khai loại', () => {
  const P = { ...params, allow_mix_categories: false, follow_categories: ['PM01'] }, posm = (n: string, w: string, p: number, s: string) => od(n, w, 0, { ship_to_code: s, lines: [line(p, { category: 'PM01' })] }), raw = (n: string, w: string, p: number, s: string) => od(n, w, 0, { ship_to_code: s, lines: [line(p, { category: null })] })
  const go = (ods: EngineOd[], o: Partial<EngineInput> = {}) => { const r = run(ods, { params: P, models: [M9], ...o }); return [lots(r), r.unplanned.map(u => u.od_number).sort()] }
  it('hàng đi kèm ưu tiên xe của chính khách, hết chỗ mới sang xe cùng phường, không ai nhận thì chờ', () => {
    expect(go([od('1', 'W1', 7), od('2', 'W1', 6.5, { ship_to_code: 'S2' }), posm('3', 'W1', 1, 'S2')])).toEqual([['1', '2+3'], []]); expect(go([od('1', 'W1', 7), od('2', 'W1', 9, { ship_to_code: 'S2' }), posm('3', 'W1', 1, 'S2')])).toEqual([['1+3', '2'], []])
    expect(go([od('1', 'W1', 8.5), posm('3', 'W1', 1, 'S1')])).toEqual([['1'], ['3']]); expect(go([od('1', 'W1', 5), posm('3', 'W2', 1, 'S3')])).toEqual([['1'], ['3']]); expect(go([posm('3', 'W2', 1, 'S3')])).toEqual([[], ['3']])
  })
  it('mã chưa khai loại: ké xe chính khách, rồi xe cùng phường, không ai nhận thì đi xe riêng', () => {
    expect(go([od('1', 'W1', 7), od('2', 'W1', 6.5, { ship_to_code: 'S2' }), raw('3', 'W1', 1, 'S2')])).toEqual([['1', '2+3'], []]); expect(go([od('1', 'W1', 9), od('2', 'W1', 7, { ship_to_code: 'S2' }), raw('3', 'W1', 1, 'S9')])).toEqual([['1', '2+3'], []])
    expect(go([od('1', 'W1', 8.5), raw('3', 'W1', 1, 'S3')])).toEqual([['1', '3'], []]); expect(go([od('1', 'W1', 8), raw('3', 'W4', 5, 'S3')].map((o, i) => (i ? { ...o, region_code: 'R2' } : o)))).toEqual([['1', '3'], []])
  })
  it('mã chưa khai loại ké xe khách khác thì kéo theo hàng đi kèm của mình; không vừa cả hai ⇒ cả hai đi xe riêng', () => {
    expect(go([od('1', 'W1', 7), raw('3', 'W1', 1, 'S3'), posm('4', 'W1', 0.5, 'S3')])).toEqual([['1+3+4'], []]); expect(go([od('1', 'W1', 8), raw('3', 'W1', 1, 'S3'), posm('4', 'W1', 0.5, 'S3')])).toEqual([['1', '3+4'], []])
  })
  it('đơn lớn nhất của khách mang theo hàng đi kèm ngay lúc xếp; đơn thường kèm hàng đi kèm vẫn tính loại chính', () => {
    expect(go([od('1', 'W1', 8.4), od('2', 'W1', 0.6, { ship_to_code: 'S2' }), posm('3', 'W1', 0.6, 'S1')])).toEqual([['1+3', '2'], []])
    expect(go([od('1', 'W1', 0, { lines: [line(2), line(1, { category: 'PM01' })] }), od('2', 'W1', 2, { lines: [line(2, { category: 'FG02' })] })])).toEqual([['1', '2'], []])
  })
  it('kho cho trộn loại ⇒ hàng đi kèm là hàng thường: được xe riêng, theo đúng danh sách dòng xe', () => {
    const r = run([posm('3', 'W2', 1, 'S3')], { params: { ...P, allow_mix_categories: true } }); expect(lots(r)).toEqual(['3']); expect(run([{ ...posm('3', 'W2', 1, 'S3'), allowed_models: [] }], { params: { ...P, allow_mix_categories: true } }).unplanned[0].code).toBe('NO_VEHICLE')
  })
})
describe('gộp xe Non tải và xe dưới tối thiểu', () => {
  it('không đắt hơn đi riêng: bằng tiền thì gộp, đắt hơn thì thôi; chọn xe đích rẻ nhất', () => {
    const go = (w2: number) => lots(run([od('1', 'W1', 2), od('2', 'W2', 2)], { models: [M9], tariffs: [tariff('A', 'M9', 'W1', 100), tariff('A', 'M9', 'W2', w2)] })); expect([go(100), go(101)]).toEqual([['1+2'], ['1', '2']])
    const T = [['W1', 100], ['W2', 100], ['W3', 90]].map(([w, p]) => tariff('A', 'M9', w as string, p as number)), full = (n: string, w: string) => od(n, w, 7)
    expect(lots(run([od('1', 'W1', 2), full('2', 'W2'), full('3', 'W3')], { models: [M9], tariffs: T }))).toEqual(['1+2', '3'])   // vào xe W2: 900; vào xe W3 cũng 900 nhưng đi riêng rẻ hơn ⇒ đắt hơn
  })
  it('thiếu cước một bên ⇒ vẫn gộp (không có số để chê đắt)', () => expect(lots(run([od('1', 'W1', 2), od('2', 'W8', 2)], { models: [M9] }))).toEqual(['1+2']))
  const P9 = model('M9', { parent_type_id: 'PT' }), band = { ...params, load_bands: { PT: { min: 70, max: 100 } } }
  const lot = (ods: EngineOd[], o: Partial<EngineInput> = {}) => { const r = run(ods, { models: [P9], params: band, ...o }); return [lots(r), r.unplanned.map(u => u.od_number).sort()] }
  it('đúng tối thiểu thì đi; hai lô nhỏ ghép đủ thì đi; ghép vẫn thiếu thì chờ cùng một lô', () => {
    expect(lot([od('1', 'W1', 6.3)])).toEqual([['1'], []]); expect(lot([od('1', 'W1', 6.2)])).toEqual([[], ['1']]); expect(lot([od('1', 'W1', 3), od('2', 'W2', 4)])).toEqual([['1+2'], []]); expect(lot([od('1', 'W1', 1), od('2', 'W2', 2)])).toEqual([[], ['1', '2']])
    expect(run([od('2', 'W1', 1), od('1', 'W2', 2)], { models: [P9], params: band }).unplanned.map(u => u.under)).toEqual(Array(2).fill({ vehicle: 'Xe M9', pct: 33.3, min: 70, ods: 2, lot: '1' }))
  })
  it('ké xe: ưu tiên chỗ ghép xong đạt tối thiểu, rồi chỗ tăng cước ít nhất', () => {
    const T = [['W1', 500], ['W2', 300], ['W3', 100]].map(([w, p]) => tariff('A', 'M9', w as string, p as number))
    expect(lot([od('1', 'W1', 1), od('2', 'W2', 7), od('3', 'W3', 7)], { tariffs: T })).toEqual([['1+2', '3'], []])   // vào W2: 8×500 − 7×300 = 1900 · vào W3: 8×500 − 7×100 = 3300
    // vào lô W2 tăng ít hơn (1300 < 3300) nhưng ghép xong vẫn dưới tối thiểu ⇒ chọn xe W3
    expect(lot([od('1', 'W1', 1), od('2', 'W2', 2), od('3', 'W3', 7.5)], { tariffs: T.map(t => ({ ...t, price: t.ward_code === 'W1' ? 500 : 100 })) })).toEqual([['1+3'], ['2']])
  })
})
describe('bàn điều vận: đề xuất xe cho nhóm đơn người kéo ra', () => {
  it('cộng tải các đơn, tính tấn, giữ điều kiện bảo quản', () => {
    const T = model('T5', { capacity_mode: 'TON', max_pallets: null, max_tons: 5, serve_conditions: ['L'] }), S = model('T9', { capacity_mode: 'TON', max_pallets: null, max_tons: 9, serve_conditions: ['N'] }), I = input([], { models: [T, S], tariffs: [tariff('A', 'T5', 'W1', 100), tariff('A', 'T9', 'W1', 1)] })
    const s = (c: string[], tons: number | null = 2) => suggestVehicle(I, [{ od: od('1', 'W1', 0), pallets: 2, tons, conditions: c }, { od: od('2', 'W1', 0), pallets: 3, tons: 1.5, conditions: [] }], {})
    expect(s(['L'])).toMatchObject({ model: { id: 'T5' }, carrier: { id: 'A' }, freight: { total: 500 }, vehicles: [{ pallets: 5, tons: 3.5 }], warnings: [] }); expect(s(['N']).model?.id).toBe('T9'); expect(s(['L'], null).model).toBeNull()
  })
})
describe('thứ tự xếp — cùng dữ liệu phải ra cùng một cách xếp tốt', () => {
  const one = { models: [M9] }, free = { tariffs: [] as EngineTariff[], ...one }
  it('xếp đơn LỚN trước (nhỏ trước là tốn thêm xe); cùng pallet thì nặng trước, rồi theo số đơn', () => {
    const at = (n: string, p: number, kg = p * 500) => od(n, 'W1', 0, { lines: [line(p, { kg })] })
    expect(lots(run([at('1', 2), at('2', 3), at('3', 6), at('4', 7)], free))).toEqual(['1+4', '2+3'])   // nhỏ trước: 2+3 rồi 6 rồi 7 = ba xe
    expect(run([at('1', 6, 100), at('2', 6, 900), at('3', 3)], free).trips.find(t => t.ods.length > 1)!.ods.map(o => o.od_number)).toEqual(['2', '3']); expect(run([at('2', 6), at('1', 6), at('3', 3)], free).trips.find(t => t.ods.length > 1)!.ods.map(o => o.od_number)).toEqual(['1', '3'])
  })
  it('phần tách của một đơn lên xe theo thứ tự phần; đơn quá xe đi riêng, không nhận thêm đơn khác', () => {
    const L = (c: string, p: number) => line(p, { material_code: c }), r = run([od('1', 'W1', 0, { lines: [L('a', 8), L('b', 8), L('c', 8)] })], one); expect(r.trips.map(t => t.ods[0].part!.index)).toEqual([1, 2, 3])
    expect(lots(run([od('1', 'W1', 12), od('2', 'W1', 1)], one))).toEqual(['1', '2']); expect(lots(run([od('1', 'W1', 12), od('2', 'W2', 1)], one))).toEqual(['1', '2'])
  })
  it('gộp Non tải: xe ít pallet nhất đi trước, vào xe làm tổng tiền rẻ nhất, bằng tiền thì xe đầy hơn', () => {
    const T = (o: Record<string, number>) => ({ ...one, tariffs: Object.entries(o).map(([w, p]) => tariff('A', 'M9', w, p)) }), flat = T({ W1: 100, W2: 100, W3: 100, W4: 100 })
    expect(lots(run([od('1', 'W1', 4), od('2', 'W2', 5.5), od('3', 'W3', 2)], flat))).toEqual(['1+3', '2'])   // 3 vào 1 (6 pallet) rẻ hơn vào 2 (8 pallet)
    expect(lots(run([od('1', 'W1', 4), od('2', 'W2', 4), od('3', 'W3', 5)], flat))).toEqual(['1+2', '3'])
    expect(lots(run([od('1', 'W1', 2), od('2', 'W2', 4.2), od('3', 'W3', 4.8)], flat))).toEqual(['1+3', '2'])   // hai cách cùng 7 pallet tính tiền ⇒ xe 3 đầy hơn
  })
  it('số xe theo phường rồi xe nặng trước; hai xe bằng nhau thì theo số đơn', () => {
    const s = (n: string, w: string, p: number) => od(n, w, p, { max_customers: 1 }); expect(run([s('1', 'W2', 8), s('2', 'W1', 7), s('3', 'W1', 8), s('4', 'W1', 7)], one).trips.map(t => t.ods[0].od_number)).toEqual(['3', '2', '4', '1'])
  })
  it('mã chưa khai loại Non tải nhận / được nhận khi gộp cùng vùng, không kể loại', () => {
    const P = { ...params, allow_mix_categories: false }, raw = (n: string, w: string, p: number) => od(n, w, 0, { lines: [line(p, { category: null })] }), c2 = (n: string, w: string, p: number) => od(n, w, 0, { lines: [line(p, { category: 'FG02' })] })
    expect([lots(run([raw('1', 'W1', 1), c2('2', 'W2', 7)], { ...one, params: P })), lots(run([raw('1', 'W1', 7), c2('2', 'W2', 1)], { ...one, params: P })), lots(run([od('1', 'W1', 1), c2('2', 'W2', 7)], { ...one, params: P }))]).toEqual([['1+2'], ['1+2'], ['1', '2']])
  })
  it('đường vòng khai chữ thì đọc như số; khai hỏng hoặc âm ⇒ không đi liên tỉnh', () => {
    const geo = { wh: { lat: 21.1958, lng: 105.3936 }, points: { S1: { lat: 20.95, lng: 106.05 }, S2: { lat: 20.85, lng: 106.69 } }, km: {} }, go = (d: unknown) => lots(run([od('1', 'W1', 2, { region_code: 'HY' }), od('2', 'W2', 2, { region_code: 'HP' })], { geo, tariffs: TARIFFS, models: [model('M9', { detour_pct: d as number })] }))
    expect([go('15'), go('x'), go(-5), go(0), go(undefined)]).toEqual([['1+2'], ['1', '2'], ['1', '2'], ['1', '2'], ['1', '2']])
    const half = run([od('1', 'W1', 2, { region_code: 'HY' }), od('2', 'W2', 2, { region_code: 'HP', ship_to_code: null })], { geo, models: [model('M9', { detour_pct: 15 })] }); expect(half.trips[0].route?.order ?? half.trips[1].route?.order).toEqual(['S1'])
  })
})
describe('không xe nào chở được — người điều vận phải biết sửa ở đâu', () => {
  const sug = (o: Partial<EngineOd>[], p: number, conds: string[], models: EngineModel[]) => suggestVehicle(input([], { models, condition_labels: { L: 'Lạnh' } }), o.map((x, i) => ({ od: od(String(i), 'W1', 0, x), pallets: p, tons: 1, conditions: conds })), {})
  const w = (...a: Parameters<typeof sug>) => sug(...a).warnings.join('\n')
  const N = model('N9', { serve_conditions: ['N'] }), L4 = model('L4', { max_pallets: 4, max_tons: 2, serve_conditions: ['L'] })
  it('mỗi nguyên nhân một câu', () => {
    expect(w([{ allowed_models: ['M9'] }, { allowed_models: ['M16'] }], 1, [], [M9, M16])).toContain('không có dòng xe CHUNG nào được vào'); expect(w([{ allowed_models: ['M9'] }], 12.5, [], [M9, M16])).toBe('Dòng xe khách được vào lớn nhất chỉ 9 pallet — chuyến này 12,5 pallet / 1 tấn: tách chuyến hoặc thêm dòng xe lớn hơn cho khách (Khách hàng → Dòng xe được vào)')
    expect(w([{}], 40, [], [M9, M16])).toBe('Không dòng xe nào vừa tải 40 pallet / 1 tấn (lớn nhất 16 pallet) — tách chuyến'); expect(w([{}], 40, ['L'], [N, L4])).toContain('Không dòng xe nào vừa tải'); expect(w([{}], 5, ['L'], [N])).toBe('Không dòng xe nào phục vụ điều kiện bảo quản Lạnh — khai ở Cài đặt TMS → Mã dòng xe')
    expect(w([{}], 5, ['L'], [N, L4])).toBe('Dòng xe phục vụ điều kiện bảo quản Lạnh lớn nhất chỉ 4 pallet / 2 tấn — chuyến này 5 pallet / 1 tấn, phải tách chuyến'); expect(w([{}, {}], 1, ['L'], [N, { ...L4, max_drops: 1 }])).toBe('Dòng xe phục vụ điều kiện bảo quản Lạnh chở được tải này nhưng không dòng nào đi được 2 điểm giao — tách chuyến'); expect(w([{}], 1, [], [])).toContain('Chưa có dòng xe nào khai sức chứa')
    expect(sug([{}], 40, [], [M9])).toMatchObject({ model: null, vehicles: [], carrier: null, freight: { total: null, unit: null, billed_pallets: 40 } })
  })
  it('chọn nhà xe: đúng bằng tỷ trọng đã giao thì không còn "dưới"; phân tuyến theo vùng có lý do; thẻ ghép nói đủ', () => {
    const T = [tariff('A', 'M9', 'W1', 100), tariff('B', 'M9', 'W1', 200)], go = (o: Partial<EngineInput>) => run([od('1', 'W1', 8)], { models: [M9], tariffs: T, ...o }).trips[0]
    const act = { A: { trips: 1, pallets: 1, tons: 1 }, B: { trips: 1, pallets: 3, tons: 1 } }, tg = (share_pct: number, basis: 'TRIPS' | 'PALLETS') => [{ transport_company_id: 'B', share_pct, basis }]
    expect([go({ share_targets: tg(50, 'TRIPS'), share_actual: act }), go({ share_targets: tg(51, 'TRIPS'), share_actual: act }), go({ share_targets: tg(74, 'PALLETS'), share_actual: act }), go({ share_targets: tg(76, 'PALLETS'), share_actual: act })].map(t => t.carrier!.id)).toEqual(['A', 'B', 'A', 'B'])
    const R = go({ allocations: [{ area_kind: 'REGION', area_code: 'R1', transport_company_id: 'B', priority: 1, effective_from: '2026-01-01', effective_to: null, is_active: true } as EngineAllocation] }); expect(R.carrier_reasons).toEqual(['Phân tuyến vùng R1 (ưu tiên 1)', 'ĐVVT duy nhất của phân tuyến vùng R1 (ưu tiên 1) (2 ĐVVT có cước cho tuyến này)'])
  })
})
