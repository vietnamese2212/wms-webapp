// MIRROR ô bắt buộc của Mã hàng: BE utils/materialRequired (form + nạp Excel chặn mã mới thiếu ô) ⇄ FE utils/materialRequired
// (danh mục tô đỏ "Thiếu thông tin"). 16/12: danh mục dùng một hàm riêng thiếu nhánh miễn — mã phi hàng hoá, bán thành phẩm, pallet
// mang hàng bị báo thiếu mà form không đòi. Cột SQL is_incomplete (materials_page / materials_summary) gác ở tests/unit/materialIncomplete.
import { describe, it, expect, vi } from 'vitest'
import * as BE from '../../src/utils/materialRequired'
import * as FE from '../../../frontend/src/utils/materialRequired'
import type { WhTypeMeta } from '../../../frontend/src/utils/cargoCategory'
import { rng, SEED, N } from '../helpers/rng'
import { fakeDb } from '../helpers/fakeDb'

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('../helpers/fakeDb').fakeDb> }))
vi.mock('../../src/lib/supabase', () => ({ get supabase() { return h.db }, get db() { return h.db } }))

const CATS = ['FG01', 'PM01', 'RM01', 'Thùng', 'POSM', 'Raw', 'Giấy', 'Thành phẩm', 'Lạ', '', null] as const

describe('materialMissingFields BE ⇄ FE', () => {
  it(`cùng input ⇒ cùng danh sách ô thiếu (seed ${SEED}, N=${N})`, () => {
    const r = rng()
    const opt = <T>(v: T): T | null | undefined => (r.bool(0.15) ? null : r.bool(0.05) ? undefined : v)
    for (let i = 0; i < N; i++) {
      const m = {
        category: r.pick(CATS),
        base_unit: opt(r.pick(['HOP', 'KG', ' ', '', 'EA'])),
        cartons_per_pallet: opt(r.pick([0, -1, 1, 50, 0.5])),
        shelf_life_days: opt(r.pick([0, 30, 365])),
        pallet_per_ea: opt(r.pick([0, 0.02, 1])),
        is_non_stock: opt(r.bool(0.15)),
        is_semi_finished: opt(r.bool(0.15)),
        is_pallet_carrier: opt(r.bool(0.15)),
      }
      const rule = r.bool(0.1) ? undefined : { sl: r.bool(), pe: r.bool() }
      expect(FE.materialMissingFields(m, rule), JSON.stringify({ m, rule })).toEqual(BE.materialMissingFields(m, rule))
    }
  })

  it('miễn: phi hàng hoá / bán thành phẩm không thiếu gì; pallet mang hàng không cần HSD / Pallet-EA', () => {
    const empty = { category: null, base_unit: null, cartons_per_pallet: null, shelf_life_days: null, pallet_per_ea: null }
    const all = { sl: true, pe: true }
    for (const side of [BE, FE]) {
      expect(side.materialMissingFields({ ...empty, is_non_stock: true }, all)).toEqual([])
      expect(side.materialMissingFields({ ...empty, is_semi_finished: true }, all)).toEqual([])
      expect(side.materialMissingFields({ category: 'FG01', base_unit: 'EA', cartons_per_pallet: 10, shelf_life_days: null,
        pallet_per_ea: null, is_pallet_carrier: true }, all)).toEqual([])
      expect(side.materialMissingFields({ ...empty, category: 'FG01' }, all)).toEqual(['Base Unit', 'Thùng/Pallet', 'HSD (ngày)', 'Pallet/EA'])
    }
  })

  it('FE categoryRuleOf (cờ Loại kho, chưa khai cờ thì danh sách cũ) khớp getMaterialCategoryRules của BE', async () => {
    const { getMaterialCategoryRules, invalidateWhTypeMetaCache } = await import('../../src/utils/warehouseTypeMeta')
    const r = rng(SEED + 1)
    for (let i = 0; i < 200; i++) {
      const meta = new Map<string, WhTypeMeta>()
      for (const c of CATS) {
        if (!c || r.bool(0.3)) continue
        const m: WhTypeMeta = {}
        if (r.bool(0.7)) m.requires_shelf_life = r.bool()
        if (r.bool(0.7)) m.requires_pallet_per_ea = r.bool()
        meta.set(c, m)
      }
      h.db = fakeDb({ LookupValue: [...meta].map(([value, m]) => ({ type: 'warehouse_type', value, meta: m })) })
      invalidateWhTypeMetaCache()
      const beRules = await getMaterialCategoryRules()
      for (const { c, sl, pe } of beRules) expect(FE.categoryRuleOf(c, meta), c).toEqual({ sl, pe })
    }
  })
})
