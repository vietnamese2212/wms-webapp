// Ô Excel ghi MÃ hoặc TÊN của một danh mục (NCC, kho) → id. Mã (kể cả mã phụ) ưu tiên; tên trùng nhau thì buộc dùng mã.
// Tách từ inventoryController (upload tồn) 27/12 để Nhập upload dùng cùng một luật.
export type NameItem = { id: string; code?: string | null; name?: string | null; alias_codes?: string[] | null }
export function makeNameResolver(items: readonly NameItem[]) {
  const byCode = new Map<string, string>(), byName = new Map<string, string>(), nameCount = new Map<string, number>()
  for (const it of items) {
    const c = String(it.code ?? '').trim().toLowerCase()
    const n = String(it.name ?? '').trim().toLowerCase()
    if (c) byCode.set(c, it.id)
    for (const a of (it.alias_codes ?? [])) { const ac = String(a ?? '').trim().toLowerCase(); if (ac) byCode.set(ac, it.id) }
    if (n) { byName.set(n, it.id); nameCount.set(n, (nameCount.get(n) ?? 0) + 1) }
  }
  return (input: string): { id: string | null; error: string | null } => {
    const k = String(input ?? '').trim().toLowerCase()
    if (!k) return { id: null, error: null }
    if (byCode.has(k)) return { id: byCode.get(k)!, error: null }
    if ((nameCount.get(k) ?? 0) > 1) return { id: null, error: 'trùng tên, hãy dùng MÃ' }
    if (byName.has(k)) return { id: byName.get(k)!, error: null }
    return { id: null, error: 'không khớp (mã hoặc tên)' }
  }
}
