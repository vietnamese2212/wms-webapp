// Cước — mốc biên (23/12, đợt làm hỏng code: 46 chỗ hỏng còn sống, phần lớn ở đúng ngày hết hạn, đúng ngưỡng, giá 0).
import { describe, it, expect } from 'vitest'
import { computeFreight, effectiveAt, loadUtilization, peakShareSum, pickTariff, routeTariff, type FreightInput, type SurchargeLike, type TariffLike } from '../../../src/services/freight'

const t = (o: Partial<TariffLike> = {}): TariffLike => ({ id: 't', price: 100_000, ward_code: 'A', distance_km: 10, effective_from: '2026-01-01', effective_to: null, ...o })
const s = (o: Partial<SurchargeLike> = {}): SurchargeLike => ({ id: 's', kind: 'K', amount: 1_000, per: 'PER_TRIP', count_mode: 'ALL_STOPS', min_stops: 1, effective_from: '2026-01-01', effective_to: null, ...o })
const f = (o: Partial<FreightInput> = {}) => computeFreight({ unit: 'PER_TRIP', tariff: t(), surcharges: [], pallets: 2, tons: 3, stops: 1, ...o })

describe('hiệu lực', () => {
  it('tính cả ngày đầu lẫn ngày cuối, ngày kế tiếp thì thôi', () => {
    const r = [t({ effective_from: '2026-02-01', effective_to: '2026-02-10' })]
    expect(['2026-01-31', '2026-02-01', '2026-02-10', '2026-02-11'].map(d => effectiveAt(r, d).length)).toEqual([0, 1, 1, 0])
  })
  it('lấy dòng cước mới nhất, bất kể thứ tự; cùng ngày thì giữ dòng đứng trước', () => {
    const a = t({ id: 'a' }), b = t({ id: 'b', effective_from: '2026-03-01' }), c = t({ id: 'c', effective_from: '2026-03-01' })
    expect([pickTariff([a, b], '2026-04-01')?.id, pickTariff([b, a], '2026-04-01')?.id, pickTariff([b, c], '2026-04-01')?.id]).toEqual(['b', 'b', 'b'])
  })
})
describe('tổng tỷ trọng cao nhất trong khoảng', () => {
  const r = (from: string, to: string | null, share_pct: number) => ({ effective_from: from, effective_to: to, share_pct })
  it('đỉnh ở GIỮA khoảng rồi giảm ⇒ giữ đỉnh, không lấy ngày cuối; bằng nhau thì báo ngày sớm nhất', () => {
    expect(peakShareSum([r('2026-01-01', null, 30), r('2026-02-01', '2026-02-10', 50), r('2026-03-01', null, 20)], '2026-01-01', null)).toEqual({ sum: 80, day: '2026-02-01' })
    expect(peakShareSum([r('2026-01-01', '2026-01-31', 40), r('2026-02-01', null, 40)], '2026-01-01', null)).toEqual({ sum: 40, day: '2026-01-01' })
  })
  it('dòng bắt đầu đúng ngày cuối khoảng có tính, sau ngày cuối thì không', () => {
    const rows = [r('2026-01-01', null, 30), r('2026-02-01', null, 50)]
    expect(peakShareSum(rows, '2026-01-01', '2026-02-01').sum).toBe(80)
    expect(peakShareSum(rows, '2026-01-01', '2026-01-31').sum).toBe(30)
  })
})
describe('xe đi nhiều phường', () => {
  it('hoà giá ⇒ phường xa hơn; hoà cả km ⇒ mã phường nhỏ; thứ tự đưa vào không đổi kết quả', () => {
    const far = [t({ id: 'A', ward_code: 'A', distance_km: 5 }), t({ id: 'B', ward_code: 'B', distance_km: 9 })]
    const tie = [t({ id: 'B', ward_code: 'B' }), t({ id: 'A', ward_code: 'A' }), t({ id: 'C', ward_code: 'C' })]
    for (const w of [['A', 'B'], ['B', 'A']]) expect(routeTariff(far, w, '2026-02-01').tariff?.id).toBe('B')
    for (const w of [['A', 'B', 'C'], ['C', 'B', 'A']]) expect(routeTariff(tie, w, '2026-02-01').tariff?.id).toBe('A')
    expect(routeTariff([t({ id: 'A', ward_code: 'A', distance_km: null }), t({ id: 'B', ward_code: 'B', distance_km: 0 })], ['A', 'B'], '2026-02-01').tariff?.id).toBe('B')
  })
  it('phường thiếu cước: kê theo thứ tự, bỏ mã trống và mã trùng', () => {
    expect(routeTariff([t()], ['Z', '', 'A', 'M', 'Z'], '2026-02-01').missing).toEqual(['M', 'Z'])
  })
})
describe('tải của xe', () => {
  const m = (o = {}) => ({ capacity_mode: 'PALLET', max_pallets: 10, max_tons: 5, underload_pct: 70, ...o })
  it('đúng ngưỡng KHÔNG phải non tải; ngưỡng 0 hay trống ⇒ 70', () => {
    expect(loadUtilization(m(), 7, 1).underload).toBe(false); expect(loadUtilization(m(), 6.9, 1).underload).toBe(true)
    expect(loadUtilization(m({ underload_pct: 0 }), 7, 1).underload_pct).toBe(70)
    expect(loadUtilization(m({ underload_pct: -5 }), 7, 1).underload_pct).toBe(70)
  })
  it('xe đo theo tấn dùng tấn dù có số pallet; xe pallet không khai pallet (trống / 0) thì đo theo tấn', () => {
    expect(loadUtilization(m({ capacity_mode: 'TON' }), 10, 1)).toMatchObject({ basis: 'TON', cap: 5, pct: 20 })
    for (const max_pallets of [null, 0]) expect(loadUtilization(m({ max_pallets }), 10, 1)).toMatchObject({ basis: 'TON', pct: 20 })
  })
  it('thiếu sức chứa hay tải hỏng ⇒ không đoán, nhưng vẫn trả số đã biết', () => {
    expect(loadUtilization(m({ max_pallets: null, max_tons: 0 }), 4, 2)).toMatchObject({ basis: 'TON', used: 2, cap: null, pct: null, underload: null })
    expect(loadUtilization(m({ max_pallets: null, max_tons: 'x' }), 4, 2)).toMatchObject({ used: 2, cap: null, pct: null })
    expect(loadUtilization(m(), NaN, 2)).toMatchObject({ basis: 'PALLET', cap: 10, pct: null })
    expect(loadUtilization(m(), null, 2)).toMatchObject({ used: null, cap: 10, pct: null })
  })
})
describe('cước chuyến', () => {
  it('giá 0 là giá hợp lệ; giá âm hay hỏng thì không tính', () => {
    expect(f({ tariff: t({ price: 0 }) })).toMatchObject({ total: 0, reason: null })
    for (const price of [-1, NaN]) expect(f({ tariff: t({ price }) })).toMatchObject({ total: null, reason: 'Đơn giá cước không hợp lệ' })
  })
  it('theo pallet mà không có pallet ⇒ nói rõ; theo chuyến thì vẫn tính', () => {
    expect(f({ unit: 'PER_PALLET', pallets: 0 })).toMatchObject({ total: null, billed_pallets: 0, reason: 'Chuyến không có pallet để tính cước theo pallet' })
    expect(f({ pallets: 0 })).toMatchObject({ total: 100_000, billed_pallets: null, reason: null })
    expect(f({ tariff: null })).toMatchObject({ total: null, billed_pallets: null })
    expect(f({ unit: 'PER_PALLET' })).toMatchObject({ total: 200_000, billed_pallets: 2, reason: null })
  })
  it('phụ phí 0, âm hay hỏng thì bỏ, không thành dòng 0 đồng', () => {
    expect(f({ surcharges: [s({ amount: 0 }), s({ amount: -5 }), s({ amount: NaN }), s()] }).surcharges).toHaveLength(1)
  })
  it('phụ phí theo tấn: nhân số tấn; tấn trống, âm, hỏng ⇒ không có dòng', () => {
    expect(f({ surcharges: [s({ per: 'PER_TON' })] })).toMatchObject({ total: 103_000 })
    for (const tons of [0, -2, NaN, Infinity]) expect(f({ tons, surcharges: [s({ per: 'PER_TON' })] })).toMatchObject({ total: 100_000, surcharges: [] })
  })
})
