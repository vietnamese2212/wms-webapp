// NHẬP UPLOAD (27/12/2026) — nạp file số đã nhập thực tế → lô → chia pallet → cấp số tem → in dán → nhập kho không quét.
// User chốt: kho xuất CHỈ GHI LẠI (không trừ tồn, còn tồn trong app thì cảnh báo) · NCC bắt buộc · cột Ngày = ngày hàng vào kho · thêm cột
// Vị trí nhập, "nếu vị trí ko phù hợp thì phải chặn lại việc upload … Làm gì làm upload lên phải đúng quy tắc app".
// File này giữ LUẬT (tra danh mục, chỗ cất, đối chiếu trùng); ghi dữ liệu nằm trong các RPC inbound_upload_* (migration 20261227a).
import { randomUUID } from 'crypto'
import type { Request } from 'express'
import { db } from '../lib/supabase'
import { fetchAllRowsParallel, fetchAllByIdChunks, mapLimit } from '../utils/pagination'
import { categoryAllowed } from '../utils/categoryScope'
import { effectiveNoQr } from '../lib/inventoryMode'
import { isNccGoodsCategory } from '../utils/warehouseTypeMeta'
import { hasEntry, qtyIntegerError, qtyLabel, type MatUnits } from '../utils/qtyUnits'
import { effCartonsPerPallet } from '../utils/palletCalc'
import { computePctDate, type MaterialShelfInfo } from '../utils/shelfLife'
import { locationCategoryError } from '../utils/locationCategory'
import { makeNameResolver } from '../utils/nameResolver'
import { clean, toDdmmyy } from '../utils/palletLabelCode'
import { splitFull, UPLOAD_MAX_PALLETS } from '../utils/palletSplit'
import { vnDay, type UploadRow } from '../utils/inboundUploadRow'
import { putawayEnforces } from '../utils/putaway'
import { guardPutawayBatch, loadSlotFactsRaw } from './putawayContext'
import type { Json } from '../types/database'

export type UploadMat = { id: string; material_code: string; short_name: string | null; category: string | null; is_active: boolean | null; is_non_stock: boolean | null
  no_qr_tracking: boolean | null; cartons_per_pallet: number | null; warehouse_pallet_overrides: { warehouse_id: string; cartons_per_pallet: number }[] | null } & MatUnits & MaterialShelfInfo
const MAT_COLS = 'id, material_code, short_name, category, is_active, is_non_stock, no_qr_tracking, base_unit, entry_unit, units_per_carton, pack_unit, pack_size, cartons_per_pallet, warehouse_pallet_overrides, shelf_life_days, supplier_shelf_life_overrides'
type Wh = { id: string; code: string | null; name: string | null; nmsx_code: string | null; parent_warehouse_id: string | null; inventory_mode: string | null; is_active: boolean | null }

/** Số / pallet theo ĐƠN VỊ GỐC của mã tại kho (0 = chưa khai quy cách) — cùng phép tính với cửa quét nhập. */
export const perPalletBase = (m: Pick<UploadMat, 'cartons_per_pallet' | 'warehouse_pallet_overrides'> & MatUnits, whId: string): number =>
  effCartonsPerPallet(m, whId) * (hasEntry(m) ? Number(m.units_per_carton) : 1)

// ── Chỗ cất ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PlacePallet = { material_id: string; category: string | null; ncc_id: string | null; production_date: string; import_date: string }
type PutTrace = Awaited<ReturnType<typeof guardPutawayBatch>>['trace']
export type PlaceResult = { errors: Map<string, string[]>; warnings: Map<string, string[]>; maxMaterials: Map<string, number | null>; traces: Map<string, PutTrace>; codes: Map<string, string> }

/** MỘT bộ kiểm chỗ cất cho cả ba lúc: nạp file · đổi vị trí của dòng · bấm Nhập kho. Khoá trả về = id vị trí. Không có đường duyệt vượt quy tắc. */
export async function checkPlacement(warehouseId: string, byLoc: Map<string, PlacePallet[]>): Promise<PlaceResult> {
  const out: PlaceResult = { errors: new Map(), warnings: new Map(), maxMaterials: new Map(), traces: new Map(), codes: new Map() }
  const ids = [...byLoc.keys()]
  const [locs, facts] = await Promise.all([
    fetchAllByIdChunks(ids, c => db.from('Location').select('id, location_code, warehouse_id, categories, is_active, kind, max_pallets').in('id', c)),
    loadSlotFactsRaw(ids, null, false),
  ])
  const locById = new Map((locs as { id: string; location_code: string; warehouse_id: string | null; categories: string[] | null; is_active: boolean; kind: string | null; max_pallets: number | null }[]).map(l => [l.id, l]))
  const used = new Map((facts as { location_id: string; pallets: number }[]).map(f => [f.location_id, Number(f.pallets) || 0]))
  await mapLimit(ids, 4, async id => {
    const l = locById.get(id), pallets = byLoc.get(id) ?? []
    const errs: string[] = []
    if (!l) { out.errors.set(id, ['không tìm thấy vị trí']); return }
    out.codes.set(id, l.location_code)
    if (!l.is_active) errs.push(`Vị trí ${l.location_code} không hoạt động`)
    if (l.warehouse_id !== warehouseId) errs.push(`Vị trí ${l.location_code} không thuộc kho nhận`)
    if (l.kind && l.kind !== 'STORAGE') errs.push(`Vị trí ${l.location_code} không phải ô chứa hàng (cửa / điểm đầu dãy)`)
    for (const c of new Set(pallets.map(p => p.category))) { const e = locationCategoryError(l, c); if (e) errs.push(e) }
    const u = used.get(id) ?? 0, max = Number(l.max_pallets) || 0
    if (max > 0 && u + pallets.length > max) errs.push(`Vị trí ${l.location_code} còn ${Math.max(0, max - u)} chỗ (đang ${u}/${max} pallet), cần ${pallets.length}`)
    if (!errs.length) {
      const put = await guardPutawayBatch({ warehouseId, locationId: id, canOverride: false,
        entries: pallets.map(p => ({ material_id: p.material_id, ncc_id: p.ncc_id, category: p.category, production_date: p.production_date, import_date: p.import_date })) })
      if (put.error) errs.push(put.error.message)
      else {
        if (put.warning) out.warnings.set(id, [put.warning])
        out.traces.set(id, put.trace)
        out.maxMaterials.set(id, putawayEnforces(put.rules, 'MAX_MATERIALS') ? put.max_materials : null)
      }
    }
    if (errs.length) out.errors.set(id, errs)
  })
  return out
}

// ── Đối chiếu trùng ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Conflict = { key: string; lots: string[] | null; stock_pallets: number; source_qty: number | null }
export type ConflictLine = { key: string; warehouse_id: string; source_warehouse_id: string | null; issue_no: string; material_id: string; production_date: string; lot: string; ncc_id: string }
export async function uploadConflicts(lines: ConflictLine[], excludeBatch: string | null): Promise<Map<string, Conflict>> {
  const out = new Map<string, Conflict>()
  for (let i = 0; i < lines.length; i += 200) {
    const { data, error } = await db.rpc('inbound_upload_conflicts', { p_lines: lines.slice(i, i + 200) as unknown as Json, p_exclude_batch: excludeBatch })
    if (error) throw error
    for (const c of (data ?? []) as unknown as Conflict[]) out.set(c.key, c)
  }
  return out
}

// ── Đọc file → lô ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PreparedLine = { id: string; batch_id: string; line_no: number; material_id: string; qty: number; lot: string; lot_raw: string | null; production_date: string
  ncc_id: string; ncc_code: string; location_id: string; doc_header: string | null; per_pallet: number | null; pallet_qtys: number[] }
export type PreparedBatch = { id: string; code_prefix: string; warehouse_id: string; source_warehouse_id: string | null; import_date: string; issue_no: string; nmsx: string; file_name: string | null }
export type PreparedUpload = { errors: string[]; warnings: string[]; batches: PreparedBatch[]; lines: PreparedLine[]; pallets: number; materials: number }

export async function prepareUpload(req: Request, rows: UploadRow[], fileName: string | null, today: string): Promise<PreparedUpload> {
  const errors: string[] = [], warnings: string[] = []
  const up = (s: string) => s.trim().toUpperCase()
  const codes = [...new Set(rows.map(r => up(r.material_code)))]
  const locCodes = [...new Set(rows.flatMap(r => [r.location, up(r.location)]))]
  const [mats, whs, nccs, locs] = await Promise.all([
    fetchAllByIdChunks(codes, c => db.from('Material').select(MAT_COLS).in('material_code', c)),
    fetchAllRowsParallel(() => db.from('Warehouse').select('id, code, name, nmsx_code, parent_warehouse_id, inventory_mode, is_active').order('id')),
    fetchAllRowsParallel(() => db.from('TransportCompany').select('id, code, name, alias_codes, is_active').eq('type', 'NCC').order('id')),
    fetchAllByIdChunks(locCodes, c => db.from('Location').select('id, location_code').in('location_code', c)),
  ])
  const matByCode = new Map((mats as UploadMat[]).map(m => [up(m.material_code), m]))
  const whById = new Map((whs as Wh[]).map(w => [w.id, w]))
  const resolveWh = makeNameResolver((whs as Wh[]).filter(w => w.is_active !== false) as { id: string; code: string; name: string }[])
  type Ncc = { id: string; code: string; name: string; alias_codes: string[] | null; is_active: boolean | null }
  const nccById = new Map((nccs as Ncc[]).map(n => [n.id, n]))
  const resolveNcc = makeNameResolver(nccs as Ncc[])
  const locByCode = new Map((locs as { id: string; location_code: string }[]).map(l => [up(l.location_code), l.id]))
  const scope = req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? [])

  const batchByKey = new Map<string, PreparedBatch>()
  const lines: (PreparedLine & { mat: UploadMat })[] = []
  const nccGoods = new Map<string, boolean>()
  for (const r of rows) {
    const before = errors.length
    const at = (m: string) => errors.push(`Dòng ${r.row} — ${m}`)
    const m = matByCode.get(up(r.material_code))
    const whR = resolveWh(r.warehouse), wh = whR.id ? whById.get(whR.id) : undefined
    if (!wh) at(`Kho nhận "${r.warehouse}" ${whR.error ?? 'không có trong danh mục Kho'}`)
    else if (scope && !scope.includes(wh.id)) at(`Kho nhận "${wh.name}" ngoài phạm vi kho bạn được giao`)
    else if (wh.inventory_mode && wh.inventory_mode !== 'QR') at(`Kho "${wh.name}" không quản lý tồn theo tem pallet — dùng "Nhập nhiều mã"`)
    let src: Wh | undefined
    if (r.source_warehouse) {
      const s = resolveWh(r.source_warehouse); src = s.id ? whById.get(s.id) : undefined
      if (!src) at(`Kho xuất "${r.source_warehouse}" ${s.error ?? 'không có trong danh mục Kho'}`)
      else if (wh && src.id === wh.id) at('Kho xuất trùng Kho nhận')
    }
    if (!m) at(`mã "${r.material_code}" không có trong danh mục Mã hàng`)
    else {
      if (m.is_active === false) at(`mã ${m.material_code} đã ngừng dùng`)
      if (m.is_non_stock) at(`mã ${m.material_code} là phi hàng hóa, không nhập kho`)
      if (clean(m.material_code) !== m.material_code) at(`mã ${m.material_code} chứa ký tự không in được lên tem`)
      const ie = qtyIntegerError(r.qty, m); if (ie) at(`${m.material_code}: ${ie}`)
      if (!m.category) at(`mã ${m.material_code} chưa khai Loại kho (sửa ở Mã hàng)`)
      else if (!categoryAllowed(req, m.category)) at(`mã ${m.material_code} thuộc loại ${m.category} ngoài loại hàng bạn được giao`)
      else if (wh) {
        if (effectiveNoQr(m.no_qr_tracking, wh.inventory_mode)) at(`mã ${m.material_code} không quản lý theo tem — dùng "Nhập nhiều mã"`)
        const k = `${wh.id}|${m.category}`
        if (!nccGoods.has(k)) nccGoods.set(k, await isNccGoodsCategory(m.category, wh.id))
        if (!nccGoods.get(k)) at(`mã ${m.material_code} loại ${m.category} là hàng sản xuất, tem mang số Máy chứ không mang NCC — Nhập upload chỉ nhận hàng nhập NCC`)
      }
    }
    const nR = resolveNcc(r.ncc), ncc = nR.id ? nccById.get(nR.id) : undefined
    let nccCode: string | undefined
    if (!ncc) at(`NCC "${r.ncc}" ${nR.error ?? 'không có trong danh mục NCC'}`)
    else if (ncc.is_active === false) at(`NCC ${ncc.name} đã ngừng dùng`)
    else {
      nccCode = [ncc.code, ...(ncc.alias_codes ?? [])].find(c => !!c && clean(c) === c)
      if (!nccCode) at(`NCC ${ncc.name} có mã "${ncc.code}" chứa ký tự không in được lên tem`)
    }
    const locId = locByCode.get(up(r.location))
    if (!locId) at(`Vị trí nhập "${r.location}" không có trong danh mục Vị trí kho`)
    const nmsx = wh ? (src?.nmsx_code || wh.nmsx_code || (wh.parent_warehouse_id ? whById.get(wh.parent_warehouse_id)?.nmsx_code : null) || '') : ''
    if (wh && (!nmsx || clean(nmsx) !== nmsx)) at(`Kho "${wh.name}" chưa khai mã NMSX để in lên tem (Cài đặt WMS → Kho)`)
    if (errors.length > before || !wh || !m || !ncc || !nccCode || !locId) continue

    const key = [wh.id, src?.id ?? '', r.import_date, up(r.issue_no), nmsx].join('|')
    let b = batchByKey.get(key)
    if (!b) {
      b = { id: randomUUID(), code_prefix: `${wh.code ?? 'XX'}_UP_${toDdmmyy(today)}_`, warehouse_id: wh.id, source_warehouse_id: src?.id ?? null, import_date: r.import_date, issue_no: r.issue_no, nmsx, file_name: fileName }
      batchByKey.set(key, b)
    }
    const per = perPalletBase(m, wh.id)
    lines.push({ id: randomUUID(), batch_id: b.id, line_no: r.row, material_id: m.id, qty: r.qty, lot: r.lot, lot_raw: r.lot_raw, production_date: r.production_date,
      ncc_id: ncc.id, ncc_code: nccCode, location_id: locId, doc_header: r.doc_header, per_pallet: per > 0 ? per : null, pallet_qtys: per > 0 ? splitFull(r.qty, per) : [], mat: m })
  }
  const batches = [...batchByKey.values()]
  const batchById = new Map(batches.map(b => [b.id, b]))

  // Quá nhiều pallet một lô (quy cách khai nhầm / file quá lớn)
  for (const b of batches) {
    const n = lines.filter(l => l.batch_id === b.id).reduce((s, l) => s + l.pallet_qtys.length, 0)
    if (n > UPLOAD_MAX_PALLETS) errors.push(`Phiếu xuất "${b.issue_no}" ra ${n.toLocaleString('vi-VN')} pallet — tối đa ${UPLOAD_MAX_PALLETS} một lô, hãy tách file hoặc kiểm lại quy cách pallet`)
  }
  // Chỗ cất: chấm cả file theo từng kho (mã chưa có quy cách tính tạm một pallet)
  for (const whId of new Set(batches.map(b => b.warehouse_id))) {
    const mine = lines.filter(l => batchById.get(l.batch_id)!.warehouse_id === whId)
    const byLoc = new Map<string, PlacePallet[]>()
    for (const l of mine) {
      const a = byLoc.get(l.location_id) ?? []
      for (let i = 0; i < Math.max(1, l.pallet_qtys.length); i++) a.push({ material_id: l.material_id, category: l.mat.category, ncc_id: l.ncc_id, production_date: l.production_date, import_date: batchById.get(l.batch_id)!.import_date })
      byLoc.set(l.location_id, a)
    }
    const place = await checkPlacement(whId, byLoc)
    const rowsAt = (loc: string) => rowList(mine.filter(l => l.location_id === loc).map(l => l.line_no))
    for (const [loc, e] of place.errors) for (const msg of e) errors.push(`${rowsAt(loc)} — ${msg}`)
    for (const [loc, w] of place.warnings) for (const msg of w) warnings.push(`${rowsAt(loc)} — ${msg}`)
  }

  // Cảnh báo — không chặn
  const same = new Map<string, number[]>()
  for (const l of lines) {
    const k = [l.batch_id, l.material_id, l.lot, l.production_date, l.ncc_id, l.location_id, l.qty].join('|')
    same.set(k, [...(same.get(k) ?? []), l.line_no])
    if (!l.pallet_qtys.length) warnings.push(`Dòng ${l.line_no} — mã ${l.mat.material_code} chưa khai quy cách pallet, mở lô gõ số pallet rồi mới tạo được tem`)
    if (computePctDate({ production_date: l.production_date, ncc_id: l.ncc_id }, l.mat) === 0) warnings.push(`Dòng ${l.line_no} — mã ${l.mat.material_code} sản xuất ${vnDay(l.production_date)} đã HẾT HẠN theo hạn dùng của mã`)
  }
  for (const a of same.values()) if (a.length > 1) warnings.push(`${rowList(a)} — giống hệt nhau (mã, lot, ngày, NCC, vị trí, số lượng), kiểm lại kẻo ghi hai lần`)
  for (const b of batches) if (dayDiff(b.import_date, today) > 7) warnings.push(`Phiếu xuất "${b.issue_no}": ngày nhập ${vnDay(b.import_date)} đã qua hơn 7 ngày`)
  if (lines.length) {
    const con = await uploadConflicts(lines.map(l => { const b = batchById.get(l.batch_id)!; return { key: l.id, warehouse_id: b.warehouse_id, source_warehouse_id: b.source_warehouse_id, issue_no: b.issue_no, material_id: l.material_id, production_date: l.production_date, lot: l.lot, ncc_id: l.ncc_id } }), null)
    for (const l of lines) {
      const c = con.get(l.id); if (!c) continue
      if (c.lots?.length) warnings.push(`Dòng ${l.line_no} — ${l.mat.material_code} lot ${l.lot} cùng phiếu xuất đã có ở lô ${c.lots.join(', ')}`)
      if (c.stock_pallets > 0) warnings.push(`Dòng ${l.line_no} — kho nhận đã có ${c.stock_pallets} pallet ${l.mat.material_code} cùng ngày, lot, NCC nhập bằng cách khác`)
      if (Number(c.source_qty) > 0) warnings.push(`Dòng ${l.line_no} — kho xuất còn tồn ${qtyLabel(Number(c.source_qty), l.mat)} mã ${l.mat.material_code} trong app, app không tự trừ`)
    }
  }
  return { errors, warnings: [...new Set(warnings)], batches, lines: lines.map(({ mat: _m, ...l }) => l),
    pallets: lines.reduce((s, l) => s + l.pallet_qtys.length, 0), materials: new Set(lines.map(l => l.material_id)).size }
}

const rowList = (a: number[]) => { const u = [...new Set(a)].sort((x, y) => x - y); return `Dòng ${u.slice(0, 12).join(', ')}${u.length > 12 ? ` và ${u.length - 12} dòng nữa` : ''}` }
const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
