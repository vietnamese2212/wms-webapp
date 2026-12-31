// NHẬP EXCEL danh mục Nhà cung cấp / Đơn vị vận tải (31/12): từ các dòng của file + danh mục đang có ⇒ dòng thêm, dòng sửa, lỗi, cảnh báo.
// Hàm thuần, không đụng DB. Một lỗi là cả file không ghi. Ô trống giữ giá trị đang lưu.
// Danh sách SAP trộn cả đơn vị vận tải lẫn mã phụ của NCC đã gộp ⇒ các dòng đó BỎ QUA kèm cảnh báo, không chặn cả file.
import { randomUUID } from 'crypto'
import type { FieldDef } from '../utils/excelHeader'
import { activeCell, missingFromFile } from '../utils/uploadCatalog'
import type { Tables } from '../types/database'

export type CompanyRow = Tables<'TransportCompany'>
export type CompanyKind = 'NCC' | 'ĐVVT'
const KIND_LABEL: Record<CompanyKind, string> = { NCC: 'Nhà cung cấp', 'ĐVVT': 'Đơn vị vận tải' }
const kindOf = (t: string | null): CompanyKind => (t === 'NCC' ? 'NCC' : 'ĐVVT')

export const COMPANY_FIELDS: FieldDef[] = [
  { key: 'code', label: 'Mã', required: true, aliases: ['Mã NCC', 'Mã nhà cung cấp', 'Mã ĐVVT', 'Mã đơn vị vận tải', 'Vendor', 'Vendor code', 'Supplier', 'Supplier code', 'Business Partner'] },
  { key: 'name', label: 'Tên', required: true, aliases: ['Tên NCC', 'Tên nhà cung cấp', 'Tên ĐVVT', 'Tên đơn vị vận tải', 'Vendor name', 'Supplier name', 'Name 1', 'Name of supplier'] },
  { key: 'alias', label: 'Mã phụ', aliases: ['alias_codes'] },
  { key: 'contact_name', label: 'Người liên hệ', aliases: ['Contact'] },
  { key: 'contact_phone', label: 'SĐT', aliases: ['SĐT liên hệ', 'Số điện thoại', 'Phone', 'Telephone'] },
  { key: 'active', label: 'Trạng thái', aliases: ['is_active', 'Status'] },
]

const str = (v: unknown) => String(v ?? '').trim()
const upper = (v: unknown) => str(v).toUpperCase()
const codesOf = (c: { code: string; alias_codes: string[] | null }) => [upper(c.code), ...(c.alias_codes ?? []).map(upper)].filter(Boolean)
// Ô SĐT gõ dạng số thì Excel bỏ mất số 0 đầu
const phoneOf = (v: unknown) => { const s = str(v).replace(/[\s.\-()]/g, ''); return typeof v === 'number' && /^\d{9}$/.test(s) ? `0${s}` : s }

export type CompanyPlan = { inserts: CompanyRow[]; updates: CompanyRow[]; same: number; errors: string[]; warnings: string[]; missing: string[] }

export function planCompanyUpload(p: {
  rows: Record<string, unknown>[]; rowNums: number[]; badCells: Map<number, string[]>
  existing: CompanyRow[]; kind: CompanyKind; actor: string | null; now: string
}): CompanyPlan {
  const { rows, rowNums, existing, kind, actor, now } = p
  const inserts: CompanyRow[] = [], updates: CompanyRow[] = [], errors: string[] = [], warnings: string[] = []
  const byCode = new Map(existing.map(c => [upper(c.code), c]))
  const byAlias = new Map(existing.flatMap(c => (c.alias_codes ?? []).map(a => [upper(a), c] as const)))
  const seen = new Map<string, { row: number; name: string }>()
  const final = new Map(existing.map(c => [c.id, c]))   // danh mục SAU khi ghi, để xét mã trùng
  const rowOf = new Map<string, number>()
  let same = 0

  rows.forEach((r, i) => {
    const at = `Dòng ${rowNums[i]}`, code = upper(r.code), name = str(r.name)
    const bad = p.badCells.get(i)
    if (bad) { errors.push(`${at}: ${bad.join('; ')}`); return }
    if (!code) { errors.push(`${at}: thiếu Mã${name ? ` ("${name}")` : ''}`); return }
    const dup = seen.get(code)
    if (dup) {
      if (dup.name.toLowerCase() === name.toLowerCase()) warnings.push(`${at}: mã ${code} đã có ở dòng ${dup.row}, cùng tên — bỏ qua dòng này`)
      else errors.push(`${at}: mã ${code} đã có ở dòng ${dup.row} nhưng tên khác nhau`)
      return
    }
    seen.set(code, { row: rowNums[i], name })
    const active = activeCell(r.active)
    if (active === undefined) { errors.push(`${at}: Trạng thái "${str(r.active)}" không hiểu được, chỉ nhận "Hoạt động" hoặc "Tạm dừng"`); return }

    const ex = byCode.get(code), main = ex ? undefined : byAlias.get(code)
    if (main) { warnings.push(`${at}: ${code} đang là mã phụ của ${main.code} · ${main.name} — bỏ qua`); return }
    if (ex && kindOf(ex.type) !== kind) { warnings.push(`${at}: ${code} · ${ex.name} đang ở danh mục ${KIND_LABEL[kindOf(ex.type)]} — bỏ qua`); return }
    if (!ex && !name) { errors.push(`${at}: mã mới ${code} thiếu Tên`); return }
    // Tạm dừng một đơn vị vận tải kéo theo xe và tài khoản lái xe ⇒ chỉ làm ở màn hình, từng đơn vị
    if (kind === 'ĐVVT' && active !== null && active !== (ex?.is_active ?? true)) {
      errors.push(`${at}: ${code} đổi Trạng thái kéo theo xe và tài khoản lái xe, hãy đổi trên màn hình rồi để trống ô này`); return
    }

    const alias = [...new Set(str(r.alias).split(/[,;\n]/).map(upper).filter(a => a && a !== code))]
    const contact = str(r.contact_name), phone = phoneOf(r.contact_phone)
    const base: CompanyRow = ex ?? {
      id: randomUUID(), code, name, type: kind, alias_codes: [], tender_required: false, contact_name: null, contact_phone: null,
      is_active: true, created_at: now, updated_at: now, created_by: actor, updated_by: actor,
    }
    const next: CompanyRow = {
      ...base, name: name || base.name, alias_codes: alias.length ? alias : base.alias_codes ?? [],
      contact_name: contact || base.contact_name, contact_phone: phone || base.contact_phone, is_active: active ?? base.is_active,
    }
    rowOf.set(next.id, rowNums[i]); final.set(next.id, next)
    if (!ex) { inserts.push(next); return }
    const changed = (['name', 'contact_name', 'contact_phone', 'is_active'] as const).some(k => next[k] !== ex[k])
      || next.alias_codes.join() !== (ex.alias_codes ?? []).join()
    if (changed) updates.push({ ...next, updated_at: now, updated_by: actor })
    else same++
  })

  // Một mã chỉ thuộc một nơi, kể cả mã phụ và danh mục kia (cùng luật với form Thêm / Sửa)
  const owner = new Map<string, CompanyRow>()
  for (const c of final.values()) for (const k of codesOf(c)) {
    const o = owner.get(k)
    if (!o) { owner.set(k, c); continue }
    if (o.id === c.id) continue
    const [mine, other] = rowOf.has(c.id) ? [c, o] : [o, c]
    if (rowOf.has(mine.id)) errors.push(`Dòng ${rowOf.get(mine.id)}: mã ${k} đang thuộc cả ${mine.code} · ${mine.name} và ${other.code} · ${other.name}`)
  }
  const missing = missingFromFile(existing.filter(c => kindOf(c.type) === kind && c.is_active), c => codesOf(c).some(k => seen.has(k))).map(c => `${c.code} · ${c.name}`)
  return { inserts, updates, same, errors, warnings, missing }
}
