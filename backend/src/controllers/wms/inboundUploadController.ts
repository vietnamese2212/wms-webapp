// NHẬP UPLOAD (27/12/2026, Nhập kho › tab "Nhập upload") — nạp file → lô nháp → chia pallet → tạo tem → in → nhập kho / không nhập / hủy.
// Luật tra danh mục, chỗ cất, đối chiếu trùng: services/inboundUpload.ts. Ghi dữ liệu: RPC inbound_upload_* (một giao dịch mỗi thao tác).
// Mọi lệnh ghi trả về CHI TIẾT LÔ mới nhất nên màn hình không phải tải lại.
import { freeSlotHint } from '../../services/freeSlotHint'
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { db } from '../../lib/supabase'
import { ok, fail, failAny } from '../../utils/response'
import { z, zText, zDay, zId } from '../../middlewares/validate'
import { categoriesAllAllowed, categoriesAnyAllowed, scopeCategoriesOf, scopeWarehouseIdsOf, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { parseListParam, nonUuidEntries } from '../../utils/httpQuery'
import { safeSearch } from '../../utils/search'
import { actorUuid } from '../../utils/actor'
import { maxSeqFor } from '../../utils/codeSeq'
import { fetchAllByIdChunks } from '../../utils/pagination'
import { parseSheetByHeader, expandMergedCells, readWorkbookSafe, BAD_EXCEL_MSG } from '../../utils/excelHeader'
import { isPreflight, buildPreflight } from '../../utils/uploadPreflight'
import { qtyIntegerError, qtyLabel, type MatUnits } from '../../utils/qtyUnits'
import { splitEven, splitFull, splitStep, sameQty, sumQty, UPLOAD_MAX_PALLETS } from '../../utils/palletSplit'
import { temPrefix, toDdmmyy } from '../../utils/palletLabelCode'
import { UPLOAD_FIELDS, readUploadRow, type UploadRow } from '../../utils/inboundUploadRow'
import { palletPrintRows } from '../../utils/palletPrintRows'
import { checkPlacement, prepareUpload, uploadConflicts, type PlacePallet } from '../../services/inboundUpload'
import { effectiveNoQr } from '../../lib/inventoryMode'
import { IN_SLOT_STATUSES } from '../../utils/slotOccupancy'
import { emitInboundChanged } from '../../lib/events'
import { getLabelFormat } from './systemSettingController'
import type { Json } from '../../types/database'

const vnDate = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const MAX_FILE_ROWS = 500
const SEQ_RETRIES = 8
const jitter = (attempt: number) => new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * (60 + attempt * 40))))

// ── Khuôn đầu vào ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const zOptDay = z.union([zDay, z.literal('')]).optional()
export const zUploadQuery = z.object({ preflight: z.enum(['0', '1']).optional() })
export const zListQuery = z.object({ date_from: zOptDay, date_to: zOptDay, page: z.coerce.number().int().min(1).optional(), page_size: z.coerce.number().int().min(1).max(200).optional() }).passthrough()
export const zBatchParams = z.object({ id: z.string().uuid() })
export const zLineParams = z.object({ id: z.string().uuid(), lineId: z.string().uuid() })
const zPos = z.number().finite().positive()
// Giao diện gắn `qty_semantics` vào MỌI body (interceptor axios) ⇒ khuôn strict phải nhận cờ đó (tests/unit/strictBodySchema.test.ts)
const zFlag = { qty_semantics: z.literal('base').optional() }
export const zLinePatch = z.union([
  z.object({ pallet_count: z.number().int().min(1).max(UPLOAD_MAX_PALLETS), ...zFlag }).strict(),
  z.object({ per_pallet: zPos, ...zFlag }).strict(),
  z.object({ pallet_qtys: z.array(zPos).min(1).max(UPLOAD_MAX_PALLETS), ...zFlag }).strict(),
  z.object({ location_id: zId, ...zFlag }).strict(),
])
export const zConfirm = z.object({ ack_conflicts: z.boolean().optional() })
const zPalletIds = z.array(z.string().uuid()).min(1).max(UPLOAD_MAX_PALLETS)
export const zReceive = z.object({ pallet_ids: zPalletIds.optional() })
export const zSkip = z.object({ pallet_ids: zPalletIds, skip: z.boolean() })
export const zCancel = z.object({ reason: zText(3, 300) })
export const zPrint = z.object({ pallet_ids: zPalletIds })

// ── Đọc lô ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type DMat = MatUnits & { id: string; material_code: string; short_name: string | null; category: string | null }
type DLine = { id: string; line_no: number; material_id: string; qty: number; lot: string; production_date: string; ncc_id: string; ncc_code: string; ncc_name: string
  location_id: string; location_code: string; per_pallet: number | null; pallet_qtys: number[]; material: DMat }
type DPallet = { id: string; line_id: string; seq: number; qr_code: string; qty: number; cancelled_at: string | null; entry_id: string | null; prints: number }
type DBatch = { id: string; batch_code: string; warehouse_id: string; source_warehouse_id: string | null; import_date: string; issue_no: string; nmsx: string; receipt_id: string | null
  receipt_code: string | null; confirmed_at: string | null; cancelled_at: string | null; status: string; cats: string[] | null; open: number; received: number
  warehouse: { id: string; code: string | null; name: string } | null; source_warehouse: { id: string; code: string | null; name: string } | null }
type Detail = { batch: DBatch; lines: DLine[]; pallets: DPallet[] }

const loadDetail = async (id: string): Promise<Detail | null> => {
  const { data, error } = await db.rpc('inbound_upload_detail', { p_batch_id: id })
  if (error) throw error
  return (data as unknown as Detail | null) ?? null
}

/** Lô trong phạm vi của người dùng. Xem: được giao ít nhất một loại hàng của lô. Ghi: phải được giao MỌI loại (thao tác trên cả lô). */
async function scoped(req: Request, res: Response, write: boolean): Promise<Detail | null> {
  const d = await loadDetail(String(req.params.id))
  if (!d) { fail(res, 404, 'NOT_FOUND', 'Không tìm thấy lô nhập upload'); return null }
  const wh = scopeWarehouseIdsOf(req)
  if (wh && !wh.includes(d.batch.warehouse_id)) { fail(res, 403, 'FORBIDDEN', 'Lô này thuộc kho ngoài phạm vi bạn được giao'); return null }
  if (!(write ? categoriesAllAllowed : categoriesAnyAllowed)(req, d.batch.cats)) { fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return null }
  return d
}

/** Lô còn nháp thì kèm danh sách nghi trùng theo dòng (lô khác cùng phiếu xuất · đã quét tay · kho xuất còn tồn). */
async function sendDetail(req: Request, res: Response, id: string, extra: Record<string, unknown> = {}) {
  const d = await loadDetail(id)
  if (!d) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy lô nhập upload')
  return ok(res, { ...d, conflicts: d.batch.status === 'DRAFT' ? await conflictsOf(d) : [], can_write: categoriesAllAllowed(req, d.batch.cats), ...extra })
}
async function conflictsOf(d: Detail) {
  const m = await uploadConflicts(d.lines.map(l => ({ key: l.id, warehouse_id: d.batch.warehouse_id, source_warehouse_id: d.batch.source_warehouse_id, issue_no: d.batch.issue_no,
    material_id: l.material_id, production_date: l.production_date, lot: l.lot, ncc_id: l.ncc_id })), d.batch.id)
  return [...m.values()].filter(c => c.lots?.length || c.stock_pallets > 0 || Number(c.source_qty) > 0)
}

type RpcOut = { ok: boolean; code?: string; line_no?: number; count?: number; a?: string; b?: string; pallet_id?: string; pallets?: number; received?: number }
const CHANGED_MSG = 'Lô vừa được người khác thay đổi — xem lại rồi bấm lại'
function rpcFail(res: Response, r: RpcOut) {
  switch (r.code) {
    case 'NOT_FOUND': return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy lô nhập upload')
    case 'CANCELLED': return fail(res, 409, 'CANCELLED', 'Lô đã hủy')
    case 'CONFIRMED': return fail(res, 409, 'CONFIRMED', 'Lô đã tạo tem nên không sửa chia pallet được nữa')
    case 'ALREADY':   return fail(res, 409, 'ALREADY', 'Lô đã được tạo tem')
    case 'STATE':     return fail(res, 409, 'STATE', 'Lô chưa tạo tem hoặc đã hủy')
    case 'RECEIVED':  return fail(res, 409, 'RECEIVED', `Lô đã có ${r.count} pallet trong tồn kho — gỡ pallet ở phiếu nhập trước rồi mới hủy lô được`)
    case 'SPLIT':     return fail(res, 422, 'SPLIT', r.line_no ? `Dòng ${r.line_no}: chưa chia pallet hoặc tổng các pallet khác số lượng của dòng` : 'Tổng các pallet phải đúng bằng số lượng của dòng')
    default:          return fail(res, 409, 'CHANGED', CHANGED_MSG)
  }
}

export async function listBatches(req: Request, res: Response) {
  try {
    const q = req.query as unknown as { date_from?: string; date_to?: string; search?: string; page?: number; page_size?: number } & Record<string, string | undefined>
    const page = q.page ?? 1, size = q.page_size ?? 50
    const arr = (v: unknown) => { const a = parseListParam(v); return a?.length ? a : null }
    const nccs = arr(q.ncc_ids)
    if (nccs && nonUuidEntries(nccs).length) return fail(res, 400, 'VALIDATION', 'ncc_ids: không phải id hợp lệ')
    const search = safeSearch(q.search).trim()
    // RPC khai tham số text[] / date — kiểu sinh ra không ghi "nhận null" nên ép ở đúng một chỗ này
    const args = { p_wh_scope: scopeWarehouseIdsOf(req), p_cat_scope: scopeCategoriesOf(req), p_from: q.date_from || null, p_to: q.date_to || null, p_search: search || null,
      p_statuses: arr(q.statuses), p_warehouse_ids: arr(q.warehouse_ids), p_source_ids: arr(q.source_ids), p_cats: arr(q.categories), p_nccs: nccs, p_offset: (page - 1) * size, p_limit: size, p_prints: arr(q.prints) }
    const { data, error } = await db.rpc('inbound_upload_page', args as unknown as Parameters<typeof db.rpc<'inbound_upload_page'>>[1])
    if (error) return fail(res, error)
    ok(res, { ...(data as Record<string, unknown>), page, page_size: size })
  } catch (e) { console.error(e); failAny(res, e) }
}

export async function getBatch(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, false); if (!d) return
    ok(res, { ...d, conflicts: d.batch.status === 'DRAFT' ? await conflictsOf(d) : [], can_write: categoriesAllAllowed(req, d.batch.cats) })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── Nạp file ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// "Làm gì làm upload lên phải đúng quy tắc app, k cho làm sai" ⇒ một dòng sai là cả file không ghi gì.
export async function uploadBatches(req: Request, res: Response) {
  try {
    if (!req.file) return fail(res, 400, 'VALIDATION_ERROR', 'Không có file upload')
    if ((await getLabelFormat()) === 'semicolon') return fail(res, 422, 'QR_FORMAT_MISMATCH', 'Đơn vị đang dùng tem dấu chấm phẩy (;) — Nhập upload chỉ tạo tem dạng gạch dưới (_)')
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, 400, 'VALIDATION_ERROR', BAD_EXCEL_MSG)
    const ws = wb.Sheets[wb.SheetNames[0]]
    expandMergedCells(ws)
    const { rows, missingRequired, rowNums, ignoredHeaders } = parseSheetByHeader(ws, UPLOAD_FIELDS)
    if (missingRequired.length) return fail(res, 400, 'VALIDATION_ERROR', `File thiếu cột bắt buộc: ${missingRequired.join(', ')} — tải file mẫu trong hộp Nhập Excel`)
    const used = rows.map((r, i) => ({ r, row: rowNums[i] })).filter(x => ['material_code', 'qty', 'issue_no', 'lot', 'lot_conv'].some(k => String(x.r[k] ?? '').trim()))
    if (!used.length) return fail(res, 400, 'VALIDATION_ERROR', 'Sheet đầu tiên không có dòng hàng nào')
    if (used.length > MAX_FILE_ROWS) return fail(res, 400, 'VALIDATION_ERROR', `File có ${used.length.toLocaleString('vi-VN')} dòng — tối đa ${MAX_FILE_ROWS}, hãy tách file`)

    const today = vnDate()
    const errors: string[] = [], warnings: string[] = [], good: UploadRow[] = []
    // Cột không bắt buộc mà gõ sai tên (vd "Ngày") thì app lấy mặc định — phải nói ra, không bỏ êm
    if (ignoredHeaders.length) warnings.push(`Dòng tiêu đề — app không dùng cột ${ignoredHeaders.slice(0, 8).map(h => `"${h.slice(0, 40)}"`).join(', ')}${ignoredHeaders.length > 8 ? ` và ${ignoredHeaders.length - 8} cột nữa` : ''}; nếu là dữ liệu cần nạp thì sửa tên cột theo file mẫu`)
    for (const { r, row } of used) {
      const x = readUploadRow(r, row, today)
      errors.push(...x.errors); warnings.push(...x.warnings)
      if (x.value) good.push(x.value)
    }
    const fileName = String(req.file.originalname ?? '').slice(0, 200) || null
    const prep = await prepareUpload(req, good, fileName, today)
    errors.push(...prep.errors); warnings.push(...prep.warnings)
    const byRow = (a: string, b: string) => (Number(/^Dòng (\d+)/.exec(a)?.[1] ?? 0) - Number(/^Dòng (\d+)/.exec(b)?.[1] ?? 0))
    errors.sort(byRow); warnings.sort(byRow)

    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'dòng', total: used.length, toInsert: errors.length ? 0 : prep.lines.length, errors, warnings, mode: 'all_or_nothing',
      extra: [{ label: 'Số lô (theo phiếu xuất)', value: prep.batches.length }, { label: 'Mã hàng', value: prep.materials }, { label: 'Pallet dự kiến', value: prep.pallets }],
    }))
    if (errors.length) return ok(res, { inserted: 0, errors })
    if (!prep.lines.length) return fail(res, 400, 'VALIDATION_ERROR', 'File không có dòng nào dùng được')
    const { data, error } = await db.rpc('inbound_upload_create', { p_batches: prep.batches as unknown as Json, p_lines: prep.lines as unknown as Json, p_actor: actorUuid(req) as string })
    if (error) return fail(res, error)
    ok(res, { inserted: prep.lines.length, errors: [], warnings, batches: data }, 201)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── Sửa một dòng: chia lại pallet (khi còn nháp) hoặc đổi vị trí nhập (tới khi pallet cuối của dòng vào kho) ──────────────────────
export async function patchLine(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, true); if (!d) return
    const line = d.lines.find(l => l.id === req.params.lineId)
    if (!line) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy dòng hàng trong lô')
    const b = req.body as { pallet_count?: number; per_pallet?: number; pallet_qtys?: number[]; location_id?: string }
    if (d.batch.cancelled_at) return rpcFail(res, { ok: false, code: 'CANCELLED' })

    if (b.location_id !== undefined) {
      const waiting = d.batch.confirmed_at ? d.pallets.filter(p => p.line_id === line.id && !p.entry_id && !p.cancelled_at).length : 1
      if (!waiting) return fail(res, 409, 'STATE', 'Dòng này không còn pallet chờ nhập — đổi vị trí ở Tồn kho')
      const moved = d.lines.map(l => (l.id === line.id ? { ...l, location_id: b.location_id! } : l))
      const place = await checkPlacement(d.batch.warehouse_id, new Map([[b.location_id, placeInputs(d, moved).get(b.location_id) ?? []]]))
      const err = place.errors.get(b.location_id)
      if (err) return fail(res, 422, 'LOCATION_INVALID', err.join(' · '))
      const { data, error } = await db.from('inbound_upload_lines').update({ location_id: b.location_id, updated_at: new Date().toISOString() }).eq('id', line.id).select('id')
      if (error) return fail(res, error)
      if (!data?.length) return rpcFail(res, { ok: false, code: 'CHANGED' })
      return sendDetail(req, res, d.batch.id, { warnings: place.warnings.get(b.location_id) ?? [] })
    }

    const qty = Number(line.qty)
    let qtys: number[] | null = null, per: number | null = null
    if (b.pallet_count !== undefined) {
      qtys = splitEven(qty, b.pallet_count, splitStep(qty, line.material))
      if (!qtys) return fail(res, 422, 'SPLIT', `Không chia được ${qtyLabel(qty, line.material)} ra ${b.pallet_count} pallet`)
    } else if (b.per_pallet !== undefined) {
      const e = qtyIntegerError(b.per_pallet, line.material); if (e) return fail(res, 422, 'VALIDATION_ERROR', e)
      if (qty / b.per_pallet > UPLOAD_MAX_PALLETS) return fail(res, 422, 'SPLIT', `Số / pallet quá nhỏ — dòng này sẽ ra hơn ${UPLOAD_MAX_PALLETS} pallet`)
      qtys = splitFull(qty, b.per_pallet); per = b.per_pallet
    } else {
      qtys = b.pallet_qtys ?? []
      for (const q of qtys) { const e = qtyIntegerError(q, line.material); if (e) return fail(res, 422, 'VALIDATION_ERROR', e) }
      if (!sameQty(sumQty(qtys), qty)) return fail(res, 422, 'SPLIT', `Tổng các pallet là ${qtyLabel(sumQty(qtys), line.material)}, dòng này có ${qtyLabel(qty, line.material)}`)
    }
    const others = d.lines.reduce((s, l) => s + (l.id === line.id ? 0 : l.pallet_qtys.length), 0)
    if (others + qtys.length > UPLOAD_MAX_PALLETS) return fail(res, 422, 'SPLIT', `Lô sẽ có ${others + qtys.length} pallet — tối đa ${UPLOAD_MAX_PALLETS} một lô`)
    const { data, error } = await db.rpc('inbound_upload_set_split', { p_line_id: line.id, p_qtys: qtys, p_per: per as number, p_actor: actorUuid(req) as string })
    if (error) return fail(res, error)
    const r = data as unknown as RpcOut
    if (!r.ok) return rpcFail(res, r)
    return sendDetail(req, res, d.batch.id)
  } catch (e) { console.error(e); failAny(res, e) }
}

/** Pallet sẽ vào từng vị trí: lô nháp tính theo cách chia hiện tại, lô đã có tem tính pallet còn chờ (hoặc đúng những pallet chọn nhập). */
function placeInputs(d: Detail, lines: DLine[], only?: Set<string>): Map<string, PlacePallet[]> {
  const out = new Map<string, PlacePallet[]>()
  for (const l of lines) {
    const n = d.batch.confirmed_at
      ? d.pallets.filter(p => p.line_id === l.id && !p.entry_id && !p.cancelled_at && (!only || only.has(p.id))).length
      : Math.max(1, l.pallet_qtys.length)
    if (!n) continue
    const a = out.get(l.location_id) ?? []
    for (let i = 0; i < n; i++) a.push({ material_id: l.material_id, category: l.material.category, ncc_id: l.ncc_id, production_date: l.production_date, import_date: d.batch.import_date })
    out.set(l.location_id, a)
  }
  return out
}

// ── Tạo tem ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function confirmBatch(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, true); if (!d) return
    if (d.batch.status === 'DRAFT' && !(req.body as { ack_conflicts?: boolean }).ack_conflicts) {
      const dup = (await conflictsOf(d)).filter(c => c.lots?.length || c.stock_pallets > 0)
      if (dup.length) return fail(res, 409, 'CONFLICT', `${dup.length} dòng nghi đã nhập trước đó — xem cảnh báo ở từng dòng, đúng là hàng khác thì tích xác nhận rồi tạo tem`)
    }
    const prefixes = d.lines.map(l => ({ line_id: l.id, prefix: temPrefix({ iso: l.production_date, code: l.material.material_code, cycle: l.lot, machine: l.ncc_code }) }))
    const { data, error } = await db.rpc('inbound_upload_confirm', { p_batch_id: d.batch.id, p_lines: prefixes, p_actor: actorUuid(req) as string })
    if (error) return fail(res, error)
    const r = data as unknown as RpcOut
    if (!r.ok) return rpcFail(res, r)
    return sendDetail(req, res, d.batch.id, { created: r.pallets })
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── Nhập kho không quét: tồn + phiếu nhập trong MỘT giao dịch, mỗi pallet qua cùng `scan_insert_pallet` với quét tay ──────────────
export async function receiveBatch(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, true); if (!d) return
    const { batch } = d
    if (!batch.confirmed_at || batch.cancelled_at) return rpcFail(res, { ok: false, code: 'STATE' })
    const want = (req.body as { pallet_ids?: string[] }).pallet_ids
    const wantSet = want ? new Set(want) : null
    const pick = d.pallets.filter(p => !p.entry_id && !p.cancelled_at && (!wantSet || wantSet.has(p.id)))
    if (wantSet && pick.length !== wantSet.size) return fail(res, 409, 'CHANGED', 'Có pallet vừa được nhập hoặc đánh dấu không nhập — xem lại rồi bấm lại')
    if (!pick.length) return fail(res, 409, 'EMPTY', 'Lô không còn pallet nào chờ nhập')

    const lineById = new Map(d.lines.map(l => [l.id, l]))
    // Mã đã có phiếu từ lượt nhập trước xếp SAU: RPC bỏ qua phiếu đã có nên số phiếu của mã mới không bị nhảy cóc
    const hasOrder = new Set(batch.receipt_id ? d.pallets.filter(p => p.entry_id).map(p => lineById.get(p.line_id)!.material_id) : [])
    const matIds = [...new Set(pick.map(p => lineById.get(p.line_id)!.material_id))].sort((a, b) => Number(hasOrder.has(a)) - Number(hasOrder.has(b)))
    const [mats, live, whR, mfR] = await Promise.all([
      fetchAllByIdChunks(matIds, c => db.from('Material').select('id, material_code, is_active, is_non_stock, no_qr_tracking').in('id', c)),
      fetchAllByIdChunks(pick.map(p => p.qr_code), c => db.from('InventoryEntry').select('id, pallet_code, warehouse:Warehouse(name)').in('pallet_code', c).in('status', IN_SLOT_STATUSES).gt('cartons_remaining', 0)),
      db.from('Warehouse').select('code, inventory_mode, is_active').eq('id', batch.warehouse_id).maybeSingle(),
      db.from('Manufacturer').select('id').eq('code', batch.nmsx).maybeSingle(),
    ])
    if (whR.error) throw whR.error
    if (mfR.error) throw mfR.error
    const errs: string[] = []
    if (whR.data?.is_active === false) errs.push('Kho nhận đã ngừng dùng')
    for (const m of mats as { material_code: string; is_active: boolean | null; is_non_stock: boolean | null; no_qr_tracking: boolean | null }[]) {
      if (m.is_active === false) errs.push(`Mã ${m.material_code} đã ngừng dùng`)
      if (m.is_non_stock || effectiveNoQr(m.no_qr_tracking, whR.data?.inventory_mode)) errs.push(`Mã ${m.material_code} không còn quản lý theo tem`)
    }
    const elsewhere = live as { pallet_code: string; warehouse: { name: string } | null }[]
    if (elsewhere.length) errs.push(`${elsewhere.length} tem đang còn tồn (${elsewhere.slice(0, 3).map(e => `${e.pallet_code} ở ${e.warehouse?.name ?? 'kho khác'}`).join(', ')}) — đánh dấu Không nhập các pallet này`)
    const place = await checkPlacement(batch.warehouse_id, placeInputs(d, d.lines, new Set(pick.map(p => p.id))))
    for (const e of place.errors.values()) errs.push(...e)
    if (errs.length) return fail(res, 422, 'RECEIVE_BLOCKED', errs.slice(0, 6).join(' · ') + (errs.length > 6 ? ` · và ${errs.length - 6} lỗi nữa` : ''))

    const actor = actorUuid(req) as string, now = new Date().toISOString(), today = vnDate()
    const note = [`Nhập upload ${batch.batch_code}`, `Phiếu xuất ${batch.issue_no}`, batch.source_warehouse ? `Kho xuất ${batch.source_warehouse.name}` : null].filter(Boolean).join(' · ')
    const entries = pick.map(p => {
      const l = lineById.get(p.line_id)!
      return { pallet_id: p.id, material_id: l.material_id, max_materials: place.maxMaterials.get(l.location_id) ?? null, entry: {
        id: randomUUID(), pallet_code: p.qr_code, ...place.traces.get(l.location_id), location_id: l.location_id, warehouse_id: batch.warehouse_id, material_id: l.material_id,
        manufacturer_id: mfR.data?.id ?? null, nmsx: batch.nmsx, cycle: l.lot, machine_code: null, pallet_sequence_no: p.seq, stack_layer: 1,
        cartons_imported: Number(p.qty), cartons_remaining: Number(p.qty), production_date: `${l.production_date.slice(0, 10)}T00:00:00.000Z`, qa_status_id: null, batch: null, expiry_date: null,
        created_by: actor, updated_by: actor, status: 'IN_STOCK', ncc_id: l.ncc_id, shelf_life_days: null, import_date: batch.import_date.slice(0, 10), update_date: today, created_at: now, updated_at: now } }
    })
    const whCode = whR.data?.code ?? 'XX', ddmmyy = toDdmmyy(today)
    for (let attempt = 0; attempt < SEQ_RETRIES; attempt++) {
      const nPrefix = `${whCode}_N_${ddmmyy}_`, pPrefix = `${whCode}_PN_${ddmmyy}_`
      const [seqN, seqP] = await Promise.all([maxSeqFor('ProductionImport', 'import_code', nPrefix), batch.receipt_id ? 0 : maxSeqFor('inbound_receipts', 'receipt_code', pPrefix)])
      const orders = matIds.map((id, i) => {
        const ls = d.lines.filter(l => l.material_id === id), one = new Set(ls.map(l => l.ncc_id)).size === 1
        return { id: randomUUID(), import_code: `${nPrefix}${String(seqN + 1 + i).padStart(2, '0')}`, material_id: id, location_id: ls[0].location_id, notes: note, warehouse_type: ls[0].material.category, ncc_id: one ? ls[0].ncc_id : null }
      })
      const receipt = batch.receipt_id ? null : { id: randomUUID(), receipt_code: `${pPrefix}${String(seqP + 1).padStart(3, '0')}`, doc_no: batch.issue_no }
      const { data, error } = await db.rpc('inbound_upload_receive', { p_batch_id: batch.id, p_receipt: receipt as Json, p_orders: orders, p_entries: entries as unknown as Json, p_actor: actor })
      if (error) return fail(res, error)
      const r = data as unknown as RpcOut & { constraint?: string }
      if (r.ok) {
        emitInboundChanged()
        return await sendDetail(req, res, batch.id, { received_now: r.received, warnings: [...new Set([...place.warnings.values()].flat())] })
      }
      if (r.code === 'DUP_CODE') { await jitter(attempt); continue }
      const bad = d.pallets.find(p => p.id === r.pallet_id), badLine = bad ? lineById.get(bad.line_id)! : null, loc = badLine?.location_code ?? ''
      switch (r.code) {
        case 'FULL':   return fail(res, 422, 'LOCATION_FULL', `Vị trí ${loc} đã đầy (${r.a}/${r.b} pallet) — chưa nhập pallet nào, đổi vị trí của dòng rồi nhập lại.`
          + (badLine ? await freeSlotHint({ warehouseId: batch.warehouse_id, fullLocationId: badLine.location_id, category: badLine.material.category, need: pick.filter(p => p.line_id === badLine.id).length,
            incoming: { material_id: badLine.material_id, ncc_id: badLine.ncc_id, production_date: badLine.production_date, import_date: batch.import_date } }) : ''))
        case 'MAXMAT': return fail(res, 422, 'PUTAWAY_VIOLATION', `Vị trí ${loc} đang có ${r.a} mã, kho giới hạn ${r.b} mã cho một vị trí — chưa nhập pallet nào`)
        case 'NOLOC':  return fail(res, 409, 'CHANGED', `Vị trí ${loc} không còn trong danh mục`)
        case 'DUP':    return fail(res, 409, 'DUPLICATE_PALLET', `Tem ${bad?.qr_code ?? ''} đã có trong tồn kho`)
        default:       return rpcFail(res, r)
      }
    }
    return fail(res, 409, 'DUPLICATE', 'Không cấp được số phiếu (nhiều người tạo cùng lúc) — bấm lại')
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── Không nhập / mở lại · Hủy lô ──────────────────────────────────────────────────────────────────────────────────────────────
export async function skipPallets(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, true); if (!d) return
    const b = req.body as { pallet_ids: string[]; skip: boolean }
    const { data, error } = await db.rpc('inbound_upload_skip', { p_batch_id: d.batch.id, p_pallet_ids: b.pallet_ids, p_skip: b.skip, p_actor: actorUuid(req) as string })
    if (error) return fail(res, error)
    const r = data as unknown as RpcOut
    if (!r.ok) return rpcFail(res, r)
    if (d.batch.receipt_id) emitInboundChanged()
    return sendDetail(req, res, d.batch.id, { changed: r.count })
  } catch (e) { console.error(e); failAny(res, e) }
}

export async function cancelBatch(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, true); if (!d) return
    const { data, error } = await db.rpc('inbound_upload_cancel', { p_batch_id: d.batch.id, p_reason: (req.body as { reason: string }).reason, p_actor: actorUuid(req) as string })
    if (error) return fail(res, error)
    const r = data as unknown as RpcOut
    if (!r.ok) return rpcFail(res, r)
    return sendDetail(req, res, d.batch.id)
  } catch (e) { console.error(e); failAny(res, e) }
}

/** Từng lần in của từng tem trong lô: ai in, lúc nào, lần thứ mấy (gồm cả lần in lại ở trang In tem pallet). */
export async function listPrints(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, false); if (!d) return
    const { data, error } = await db.rpc('inbound_upload_prints', { p_batch_id: d.batch.id })
    if (error) return fail(res, error)
    ok(res, data)
  } catch (e) { console.error(e); failAny(res, e) }
}

// ── In tem: ghi Lịch sử in TRƯỚC khi mở hộp in (cùng luật với In tem pallet) — nội dung tem do máy chủ dựng, màn hình chỉ gửi id ──
export async function printPallets(req: Request, res: Response) {
  try {
    const d = await scoped(req, res, true); if (!d) return
    const ids = new Set((req.body as { pallet_ids: string[] }).pallet_ids)
    const pick = d.pallets.filter(p => ids.has(p.id))
    if (pick.length !== ids.size) return fail(res, 404, 'NOT_FOUND', 'Có tem không thuộc lô này')
    if (d.batch.cancelled_at) return fail(res, 409, 'CANCELLED', 'Lô đã hủy — không in tem')
    const off = pick.filter(p => p.cancelled_at)
    if (off.length) return fail(res, 409, 'SKIPPED', `${off.length} pallet đang đánh dấu Không nhập — bỏ chọn hoặc mở lại trước khi in`)
    const lineById = new Map(d.lines.map(l => [l.id, l])), printed = new Set(pick.filter(p => p.prints > 0).map(p => p.qr_code))
    const { batchId, rows } = palletPrintRows(req, pick.map(p => {
      const l = lineById.get(p.line_id)!
      return { qr_code: p.qr_code, material_code: l.material.material_code, material_id: l.material_id, category: l.material.category, cycle: l.lot, machine: l.ncc_code,
        seq: String(p.seq), nmsx: d.batch.nmsx, qty: Number(p.qty), warehouse_id: d.batch.warehouse_id }
    }), l => (printed.has(l.qr_code) ? 'REPRINT' : 'GENERATE'))
    const { error } = await db.from('PalletLabelPrint').insert(rows)
    if (error) return fail(res, error)
    ok(res, { logged: rows.length, batch_id: batchId }, 201)
  } catch (e) { console.error(e); failAny(res, e) }
}
