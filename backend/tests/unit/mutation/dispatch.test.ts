// Luật ghép xe — mốc biên và câu báo lỗi (23/12, đợt làm hỏng code). Người điều vận đọc câu này để biết sửa ở đâu nên nội dung là luật.
import { describe, it, expect } from 'vitest'
import { basisOf, comboModel, dropsBlockReason, fits, fitsOnN, hasAllowList, isTransferOd, lineConditions, mainCatsOf, manualRuleBlocks, minCap, mixBlockReason, odStopsCap, resolveAllowedModels, resolveMaxCustomers, servesConditions, splitLoad, withLoadBands, type EngineModel, type RuleRow } from '../../../src/services/dispatchEngine'

const m = (o: Partial<EngineModel> = {}): EngineModel => ({ id: 'x16', sap_code: 'X16', name: 'Xe 16', parent_type_name: 'T', capacity_mode: 'PALLET', max_pallets: 16, max_tons: null, tariff_unit: 'PER_TRIP', serve_conditions: null, max_drops: 9, is_active: true, ...o }) as EngineModel
const r = (o: Partial<RuleRow> = {}): RuleRow => ({ od_number: 'od1', ship_to_code: 'K1', ship_to_name: 'Khách 1', max_customers: 9, pallets: 1, tons: 1, cat_load: { FG01: 1 }, channel: 'GT', ...o })
const k2 = (o: Partial<RuleRow> = {}) => r({ od_number: 'od2', ship_to_code: 'K2', ship_to_name: 'Khách 2', ...o })
type O = Parameters<typeof manualRuleBlocks>[3]
const ask = (fleet: EngineModel[], on: RuleRow[], mv: RuleRow[], o: Partial<O> = {}) => manualRuleBlocks(fleet, on, mv, { allowMixCategories: true, allowMixChannels: true, follow: [], ...o })
const codes = (...a: Parameters<typeof ask>) => ask(...a).map(b => b.code)
const msg = (...a: Parameters<typeof ask>) => ask(...a).map(b => b.message).join('\n')

describe('thẻ nhiều xe', () => {
  it('đúng số xe tối đa thì được; hơn một xe thì không; chỉ hỏi khi đổi xe', () => {
    const f = [m(), m(), m()]
    expect(codes(f, [r()], [], { modelOnly: true, maxVehicles: 3 })).toEqual([]); expect(codes(f, [r()], [], { modelOnly: true, maxVehicles: 2 })).toEqual(['MULTI_VEHICLE_BLOCKED'])
    expect(msg(f, [r()], [], { modelOnly: true, maxVehicles: 2 })).toContain('Thẻ 3 xe — kho chỉ cho tối đa 2 xe'); expect(codes(f, [r()], [], { maxVehicles: 2 })).toEqual([]); expect(codes(f, [r()], [], { modelOnly: true })).toEqual([])
  })
  it('dòng xe cấm ghép nêu tên MỘT lần, bỏ xe được phép; một xe thì không cấm', () => {
    const no = m({ id: 'n', name: 'Xe cấm', multi_vehicle: false })
    expect(msg([no, m(), no], [r()], [], { modelOnly: true })).toMatch(/^Dòng xe Xe cấm không được ghép/); expect(codes([no], [r()], [], { modelOnly: true })).toEqual([])
  })
})
describe('điều kiện và dòng xe được vào', () => {
  it('nêu đủ điều kiện (bỏ trùng, theo nhãn), nói đúng đơn đưa lên hay đơn trên xe', () => {
    const f = [m({ serve_conditions: ['NONG'] })], on = [r({ conditions: ['MAT', 'LANH', 'MAT'] })]
    expect(msg(f, [], on, { condLabel: c => `<${c}>` })).toContain('bảo quản <LANH> + <MAT> của đơn đưa lên.')
    expect(msg(f, on, [], { modelOnly: true })).toContain('bảo quản LANH + MAT của đơn trên xe.'); expect(msg(f, [], on, { whole: true })).toContain('của đơn trên xe.')
    expect(codes(f, on, [k2({ conditions: ['NONG'] })])).toEqual([])
  })
  it('khách không được vào: gọi bằng tên → mã → số đơn; quá ba khách thì rút gọn', () => {
    const bad = (i: number, o = {}) => r({ od_number: `od${i}`, ship_to_code: `K${i}`, ship_to_name: `N${i}`, allowed_models: ['khác'], ...o })
    expect(msg([m()], [], [bad(1), bad(2, { ship_to_name: null }), bad(3, { ship_to_name: null, ship_to_code: null })])).toContain('Khách N1, K2, od3 không được')
    expect(msg([m()], [], [1, 2, 3, 4].map(i => bad(i)))).toContain('Khách N1, N2, N3… không được'); expect(codes([m()], [], [bad(1, { allowed_models: ['x16'] })])).toEqual([])
    expect(codes([m(), m()], [], [bad(1)])).toEqual(['VEHICLE_NOT_ALLOWED'])   // hai xe cùng dòng: một câu
  })
})
describe('kênh khách', () => {
  const o = { allowMixChannels: false }
  it('nói đúng kênh đang chở và kênh đưa lên; ba câu cho ba cửa', () => {
    expect(msg([m()], [r()], [k2({ channel: 'MT' })], o)).toContain('Xe đang chở kênh GT — đơn đưa lên là kênh MT;')
    expect(msg([m()], [], [k2({ channel: 'MT' }), r()], o)).toContain('thuộc nhiều kênh (GT, MT)'); expect(msg([m()], [], [k2({ channel: 'MT' }), r()], { ...o, whole: true })).toContain('Xe chở lẫn kênh GT + MT')
    expect(codes([m()], [r(), k2({ channel: 'MT' })], [r({ od_number: 'od3' })], o)).toEqual([])
  })
})
describe('trộn loại kho', () => {
  const c = (x: string) => ({ cat_load: { [x]: 1 } })
  it('chỉ nêu loại MỚI; ba câu cho ba cửa', () => {
    expect(mixBlockReason(false, [c('B')], [c('A'), c('B')])).toBe('Xe đang chở B — OD thả vào là A. Bật "Ghép Loại kho khác" trên thẻ xe để cho ghép.')
    expect(mixBlockReason(false, [c('B'), c('A')], [c('B')])).toContain('Xe đang chở A, B — OD thả vào là B.')
    expect(mixBlockReason(false, [], [c('B'), c('A')])).toContain('nhiều Loại kho (A, B)'); expect(mixBlockReason(false, [], [c('B'), c('A')], [], true)).toContain('Xe chở lẫn A + B')
    expect(mixBlockReason(false, [{ cat_load: null }], [c('A')])).toBeNull()
  })
  it('loại kho chính: bỏ trống, bỏ hàng đi kèm, bỏ trùng, xếp thứ tự', () => expect(mainCatsOf([{ category: 'B' }, { category: null }, { category: 'P' }, { category: 'A' }, { category: 'B' }], ['P'])).toEqual(['A', 'B']))
})
describe('số khách cùng xe', () => {
  it('đúng trần thì được; đổi xe hỏi theo điểm giao của dòng xe', () => {
    expect(codes([m({ max_drops: 2 })], [r(), k2()], [], { modelOnly: true })).toEqual([]); expect(codes([m({ max_drops: 1 })], [r(), k2()], [], { modelOnly: true })).toEqual(['DROPS_EXCEEDED'])
    expect(codes([m({ max_drops: 1 })], [r(), k2()], [], { modelOnly: true, allowExtraDrops: true })).toEqual([])
  })
  it('hai trần bằng nhau ⇒ nói về dòng xe (sửa được ở một chỗ)', () => {
    expect(dropsBlockReason({ name: 'D', max_drops: 1 }, [r({ max_customers: 1 })], [k2({ max_customers: 1 })])).toContain('dòng xe D chỉ nhận 1 khách')
  })
  it('khách chưa khai, khai 0 hay khai sai ⇒ 1; không đơn nào ⇒ không giới hạn', () => {
    expect([null, undefined, 0, -3, 1, 4].map(v => odStopsCap([{ max_customers: v }]))).toEqual([1, 1, 1, 1, 1, 4]); expect(odStopsCap([])).toBe(Infinity); expect(odStopsCap([{ max_customers: 5 }, { max_customers: 2 }])).toBe(2)
    expect(resolveMaxCustomers({ max: 2.5 }, { max: 3 }, [])).toBe(3); expect(resolveMaxCustomers({ max: '4' as unknown as number }, { max: 3 }, [])).toBe(3)
    expect([minCap(3, null, 2, undefined), minCap(null), minCap()]).toEqual([2, null, null])
  })
})
describe('sức chứa', () => {
  it('đúng 100 % thì được, quá thì nói số; thiếu số pallet của MỘT đơn ⇒ không đoán', () => {
    expect(codes([m()], [r({ pallets: 15 })], [k2({ pallets: '1' })])).toEqual([])
    expect(msg([m()], [r({ pallets: 15 })], [k2({ pallets: 5 })])).toContain('Xe sẽ tải 125% — quá trần 100% của dòng xe Xe 16. Thả vào xe khác')
    expect(msg([m()], [], [r({ pallets: 20 })], { whole: true })).toContain('Xe đang tải 125% — quá trần 100% của dòng xe Xe 16. Chọn dòng xe lớn hơn')
    for (const pallets of [null, undefined, '']) expect(codes([m()], [r({ pallets: 20 })], [k2({ pallets })])).toEqual([])
    expect(codes([m()], [r({ pallets: 20 })], [])).toEqual([])   // không đưa gì lên ⇒ không hỏi
  })
  it('hai xe trên thẻ: cộng sức chứa, câu nói về cả thẻ', () => {
    expect(codes([m(), m()], [], [r({ pallets: 32 })])).toEqual([]); expect(msg([m(), m()], [r({ pallets: 40 })], [], { modelOnly: true })).toContain('Xe sẽ tải 125% — quá trần 100% của 2 xe trên thẻ cộng lại. Chọn dòng xe lớn hơn')
  })
  it('xe pallet đo pallet, xe tấn đo tấn; đúng sức chứa vẫn vừa; thiếu số cần đo ⇒ không vừa', () => {
    const t = m({ capacity_mode: 'TON', max_tons: 5, max_pallets: 16 })
    expect([fits(m(), 16, 99), fits(m(), 16.01, 0), fits(m(), null, 1), fits(t, 99, 5), fits(t, 1, 5.01), fits(t, 1, null), fits(m({ capacity_mode: 'TON' }), 1, 1), fits(m({ max_pallets: null, max_tons: 5 }), 99, 5)]).toEqual([true, false, false, true, false, false, false, true])
    expect([basisOf(m()), basisOf(t), basisOf(m({ max_pallets: 0, max_tons: 5 })), basisOf(m({ capacity_mode: null }))]).toEqual(['PALLET', 'TON', 'TON', 'PALLET'])
  })
  it('trần dải tải: 105 % của 5 tấn là 5,25; trần 0 hay hỏng ⇒ 100 %', () => {
    const t = (load_max_pct: number | null) => m({ capacity_mode: 'TON', max_tons: 5, load_max_pct })
    expect([fits(t(105), 0, 5.25), fits(t(105), 0, 5.26), fits(t(0), 0, 5), fits(t(null), 0, 5.01), fits(t(NaN), 0, 5)]).toEqual([true, false, true, false, true])
    const a = m({ parent_type_id: 'c' }), P = (o: object) => o as Parameters<typeof withLoadBands>[1]
    expect(withLoadBands([a], P({ load_bands: { c: { min: 90, max: 105 } } }))[0]).toMatchObject({ load_min_pct: 90, load_max_pct: 105 }); expect(withLoadBands([a], P({ load_bands: { d: { min: 90, max: 105 } } }))[0]).toBe(a)
    expect(withLoadBands([a], P({ load_bypass: true, load_bands: { c: { min: 90, max: 105 } } }))[0]).toMatchObject({ load_min_pct: 0, load_max_pct: 100 })
  })
  it('chia tải: xe đầu đầy rồi tới xe sau; vừa khít thì được; dư xe hoặc thiếu chỗ ⇒ không', () => {
    expect(splitLoad([m(), m()], 20, 10)).toEqual([{ pallets: 16, tons: 8 }, { pallets: 4, tons: 2 }]); expect(splitLoad([m(), m()], 32, null)).toEqual([{ pallets: 16, tons: null }, { pallets: 16, tons: null }])
    expect([splitLoad([m(), m()], 16, 1), splitLoad([m(), m()], 32.1, 1), splitLoad([], 1, 1), splitLoad([m()], null, 1)]).toEqual([null, null, null, null])
    const t = m({ capacity_mode: 'TON', max_tons: 5 })
    expect(splitLoad([t, t], 20, 8)).toEqual([{ pallets: 12.5, tons: 5 }, { pallets: 7.5, tons: 3 }]); expect(splitLoad([t], 1, null)).toBeNull(); expect(splitLoad([t], 0, 0)).toEqual([{ pallets: 0, tons: 0 }]); expect(splitLoad([m()], 0, 0)).toEqual([{ pallets: 0, tons: 0 }])
    expect(splitLoad([m({ load_max_pct: 110 }), m({ load_max_pct: 110 })], 33, null)).toEqual([{ pallets: 17.6, tons: null }, { pallets: 15.4, tons: null }]); expect(splitLoad([m(), m({ load_max_pct: 110 })], 33, null)).toEqual([{ pallets: 16, tons: null }, { pallets: 17, tons: null }])
  })
  it('chở hết bằng tối đa n xe', () => { expect([fitsOnN(m(), 3, 40, 1), fitsOnN(m(), 2, 40, 1), fitsOnN(m(), 3, 20, 1), fitsOnN(m(), 1, 20, 1), fitsOnN(m(), 2, 32, 1)]).toEqual([true, false, true, false, true]) })
  it('thẻ nhiều xe: cộng sức chứa, trần bình quân theo sức chứa; một xe thiếu số ⇒ không cộng', () => {
    expect(comboModel([m({ load_max_pct: 100 }), m({ max_pallets: 8, load_max_pct: 110 })])).toMatchObject({ max_pallets: 24, max_tons: null, load_max_pct: 103.4 }); const a = m({ load_max_pct: 105 }); expect(comboModel([a])).toBe(a)
    expect(comboModel([m({ max_tons: 5 }), m({ max_tons: 3 })]).max_tons).toBe(8); expect(comboModel([m({ max_tons: 5 }), m({ max_tons: 0 })]).max_tons).toBeNull()
    expect(comboModel([m({ capacity_mode: 'TON', max_tons: 5 }), m({ capacity_mode: 'TON', max_tons: 5 })])).toMatchObject({ capacity_mode: 'TON', max_pallets: null, max_tons: 10, load_max_pct: 100 }); expect(comboModel([m({ max_pallets: null, load_max_pct: 107 }), m({ max_pallets: null })]).load_max_pct).toBe(107)
  })
})
describe('khai báo', () => {
  it('điều kiện dòng hàng: theo tồn, thiếu thì theo loại kho; hàng đi kèm không mang điều kiện', () => {
    expect([lineConditions('N', undefined), lineConditions(null, []), lineConditions('N', ['M', null, 'L', 'M']), lineConditions(null, [null]), lineConditions('N', ['M'], true)]).toEqual([['N'], [], ['L', 'M', 'N'], [], []])
    expect([servesConditions(m({ serve_conditions: [''] }), ['A']), servesConditions(m({ serve_conditions: ['A'] }), ['A', 'B']), servesConditions(m({ serve_conditions: ['A'] }), [])]).toEqual([true, false, true])
  })
  it('danh sách dòng xe: bỏ giá trị lạ và trùng', () => expect(resolveAllowedModels({ '*': ['b', 'a', '', null, 5, 'b'] }, null, [])).toEqual(['a', 'b']))
  it('cờ trung chuyển và cờ có danh sách xe', () => {
    expect((['STO', 'INTERNAL', 'SALE'] as const).map(flow => isTransferOd({ flow } as Parameters<typeof isTransferOd>[0]))).toEqual([true, true, false]); expect([hasAllowList([{ allowed_models: null }, { allowed_models: [] }]), hasAllowList([{ allowed_models: null }]), hasAllowList([])]).toEqual([true, false, false])
  })
})
