// Trang Định mức (1/12 — user: "hiển thị Mã BTP, expand thì thấy các công thức của nó; lọc nhanh mã nào chưa có định mức").
// Gom công thức theo MÃ: mọi mã BTP + mã dịch con (kể cả mã CHƯA có công thức), mã dịch đứng ngay dưới mã BTP cha.
// "Chưa có công thức" = không có công thức ĐANG DÙNG — đúng điều kiện form Mở mẻ chặn (utils/batchOpenBlockers.ts).
// Hàm thuần — test ở backend/tests/unit/recipeCoverage.test.ts.

export interface CovSource {
  material_id: string; material_code: string; short_name: string | null; base_unit: string | null; is_active: boolean
  dich_codes: { id: string; material_code: string; short_name: string | null; base_unit: string | null; is_active: boolean }[]
}
export interface CovRecipe {
  id: string; material_id: string; name: string; is_active: boolean; is_default: boolean
  material?: { material_code?: string | null; short_name?: string | null; base_unit?: string | null } | null
}
export interface CovCode { id: string; code: string; name: string | null; unit: string | null; kind: 'BTP' | 'DICH'; parentCode: string | null; active: boolean }
export interface CovGroup<R extends CovRecipe> { code: CovCode; recipes: R[]; activeCount: number; missing: boolean }
export type CovFilter = 'all' | 'missing' | 'has'

const byRecipe = (a: CovRecipe, b: CovRecipe) => Number(b.is_active) - Number(a.is_active) || Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name, 'vi')

export function recipeCoverage<R extends CovRecipe>(btps: CovSource[], recipes: R[]): CovGroup<R>[] {
  const of = new Map<string, R[]>()
  for (const r of recipes) { const a = of.get(r.material_id); if (a) a.push(r); else of.set(r.material_id, [r]) }
  const out: CovGroup<R>[] = []
  const seen = new Set<string>()
  const push = (code: CovCode) => {
    if (seen.has(code.id)) return
    const rs = [...(of.get(code.id) ?? [])].sort(byRecipe)
    if (!code.active && !rs.length) return          // mã đã ngừng mà không có công thức ⇒ không cần hiện
    seen.add(code.id)
    const activeCount = rs.filter(r => r.is_active).length
    out.push({ code, recipes: rs, activeCount, missing: code.active && activeCount === 0 })
  }
  for (const m of [...btps].sort((a, b) => a.material_code.localeCompare(b.material_code))) {
    push({ id: m.material_id, code: m.material_code, name: m.short_name, unit: m.base_unit, kind: 'BTP', parentCode: null, active: m.is_active })
    for (const d of [...m.dich_codes].sort((a, b) => a.material_code.localeCompare(b.material_code, undefined, { numeric: true })))
      push({ id: d.id, code: d.material_code, name: d.short_name, unit: d.base_unit, kind: 'DICH', parentCode: m.material_code, active: d.is_active })
  }
  // công thức của mã không còn là BTP / không nằm trong danh sách ⇒ vẫn hiện (cuối bảng) để không "mất" công thức
  const rest = [...of.keys()].filter(id => !seen.has(id)).map(id => of.get(id)![0])
    .sort((a, b) => (a.material?.material_code ?? '').localeCompare(b.material?.material_code ?? ''))
  for (const r of rest) push({ id: r.material_id, code: r.material?.material_code ?? '—', name: r.material?.short_name ?? null, unit: r.material?.base_unit ?? null, kind: 'BTP', parentCode: null, active: true })
  return out
}

/** lọc theo chip + ô tìm (mã / tên mã / tên công thức); `hitRecipe` = khớp nhờ tên công thức ⇒ trang tự mở dòng đó */
export function filterCoverage<R extends CovRecipe>(groups: CovGroup<R>[], filter: CovFilter, term: string): (CovGroup<R> & { hitRecipe: boolean })[] {
  const t = term.trim().toLowerCase()
  const out: (CovGroup<R> & { hitRecipe: boolean })[] = []
  for (const g of groups) {
    if (filter === 'missing' && !g.missing) continue
    if (filter === 'has' && g.activeCount === 0) continue
    const codeHit = !t || `${g.code.code} ${g.code.name ?? ''} ${g.code.parentCode ?? ''}`.toLowerCase().includes(t)
    const hitRecipe = !!t && g.recipes.some(r => r.name.toLowerCase().includes(t))
    if (codeHit || hitRecipe) out.push({ ...g, hitRecipe: hitRecipe && !codeHit })
  }
  return out
}
