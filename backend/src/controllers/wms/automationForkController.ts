// MODULE AUTOMATION › tab Xe nâng (31/12). Camera trên giá càng thấy "pallet X được hạ ở vị trí Y" ⇒ app làm đúng việc của người quét:
//   pallet chưa từng nhập ⇒ nhập kho (cửa quét nhập) · đã có tồn mà app ghi chỗ khác ⇒ chuyển vị trí · app đã ghi đúng ⇒ không làm gì.
// File này KHÔNG tự ghi tồn: nó gọi đúng `scanQR` / `createOrder` / `movePalletsChecked`, nên mọi luật chặn của hai cửa đó vẫn giữ. Kết luận từng dòng: migration 20261231_automation_fork.sql.
import { randomUUID } from 'crypto'
import { Request, Response } from 'express'
import { z } from 'zod'
import { db } from '../../lib/supabase'
import { hasPerm } from '../../middlewares/auth'
import { logRideAlong, movePalletsChecked } from '../../services/palletMove'
import { logPalletMoves } from '../../services/palletMoveLog'
import { resolveActorId } from '../../utils/actor'
import { isDay, vnDayOf } from '../../utils/dates'
import { parseListParam } from '../../utils/httpQuery'
import { effCartonsPerPallet } from '../../utils/palletCalc'
import { fetchAllByIdChunks, fetchAllRowsParallel } from '../../utils/pagination'
import { normalizeQR, parseInboundQR } from '../../utils/qrParser'
import { callInside } from '../../utils/resFacade'
import { ok, fail } from '../../utils/response'
import { categoryRequiresNcc } from '../../utils/warehouseTypeMeta'
import { wrapTemsOf, type WrapTem } from '../../utils/wrapTem'
import type { Json, TablesUpdate } from '../../types/database'
import { createOrder, scanQR } from './inboundController'
import { guardEntriesScope } from './inventoryController'

// ── Cổng nhận (máy cắm camera, khoá API) ────────────────────────────────────
const zMs = z.number().int().min(Date.UTC(2026, 0, 1)).max(Date.UTC(2100, 0, 1))
const zKey = z.string().trim().min(1).max(60), zLoc = z.string().trim().min(1).max(100)
const zSight = z.object({
  type: z.enum(['move', 'seen']), id: zKey, start: zMs, end: zMs,
  codes: z.array(z.object({ text: z.string().trim().min(1).max(200), reads: z.number().int().min(0).max(1e6).default(0) })).max(10),
  from: zLoc.nullish(), loc: zLoc.nullish(), choices: z.array(zLoc).max(10).nullish(), sure: z.boolean().default(false), why: z.string().max(300).nullish(),
})
const zGap = z.object({ type: z.literal('gap'), id: zKey, start: zMs, end: zMs, why: z.string().max(300).default('') })
export const zForkIngest = z.object({
  station_code: z.string().trim().min(1).max(20).transform(s => s.toUpperCase()), warehouse_id: z.string().trim().min(1).max(60),
  rows: z.array(z.discriminatedUnion('type', [zSight, zGap]).refine(r => r.end >= r.start, 'Giờ hạ hàng trước giờ lấy')).max(200),
})

/** POST /api/integration/v1/automation/fork — gửi lại vô hại (khoá mã trạm + số lượt). */
export async function ingestFork(req: Request, res: Response) {
  const { station_code, warehouse_id, rows } = req.body as z.infer<typeof zForkIngest>
  // Một máy làm được nhiều kho (người chạy chọn kho ở tab Ghi vị trí), nên không khoá mã trạm vào một kho như máy quấn
  const { data: wh, error: whErr } = await db.from('Warehouse').select('id').eq('id', warehouse_id).maybeSingle()
  if (whErr) return fail(res, whErr)
  if (!wh) return fail(res, 400, 'VALIDATION_ERROR', `Kho không tồn tại: ${warehouse_id}`)
  if (!rows.length) return ok(res, { saved: 0, received: 0 })
  const now = new Date().toISOString(), iso = (ms: number) => new Date(ms).toISOString()
  const { data, error } = await db.from('automation_fork_moves').upsert(rows.map(r => {
    const base = { id: randomUUID(), station_code, warehouse_id, source_key: r.id, day: vnDayOf(iso(r.end))!, kind: r.type, start_at: iso(r.start), end_at: iso(r.end), why: r.why || null, updated_at: now }
    if (r.type === 'gap') return { ...base, status: 'skip', codes: [], pallet_code: null, material_code: null, tem_ok: false, from_code: null, loc_code: null, choices: null, sure: false }
    const tems = wrapTemsOf({ codes: r.codes }), own = tems.length === 1 ? tems[0] : null
    return { ...base, status: 'open', codes: tems as unknown as Json, ...temFields(own), from_code: r.from ?? null, loc_code: r.loc ?? null, choices: r.choices ?? null, sure: r.sure && !!own?.v && !!r.loc }
  }), { onConflict: 'station_code,source_key', ignoreDuplicates: true }).select('id')
  if (error) return fail(res, error)
  return ok(res, { saved: data?.length ?? 0, received: rows.length })
}
const temFields = (t: WrapTem | null) => ({ pallet_code: t?.t ?? null, material_code: t?.mat ?? null, tem_ok: !!t?.v })

/** GET /api/integration/v1/automation/locations?warehouse_id= — mã các vị trí của kho, để máy camera biết QR nào là nhãn vị trí. */
export async function listForkLocations(req: Request, res: Response) {
  const wh = typeof req.query.warehouse_id === 'string' ? req.query.warehouse_id : ''
  if (!wh) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu warehouse_id')
  const rows = await fetchAllRowsParallel(() => db.from('Location').select('location_code').eq('warehouse_id', wh).eq('is_active', true).order('id')) as { location_code: string }[]
  return ok(res, { codes: rows.map(r => r.location_code) })
}

// ── Màn hình ────────────────────────────────────────────────────────────────
export type ForkVerdict = 'GAP' | 'DONE' | 'SKIP' | 'OLD' | 'PICK' | 'NOTEM' | 'BADTEM' | 'NOMAT' | 'NOLOC' | 'BADLOC' | 'SAME' | 'CHANGED' | 'MOVE' | 'OTHER_WH' | 'GONE' | 'OUT' | 'NEW'
interface ForkRow {
  id: string; station_code: string; warehouse_id: string; kind: 'move' | 'seen' | 'gap'; end_at: string; codes: WrapTem[]; pallet_code: string | null; material_code: string | null; material_id: string | null
  loc_code: string | null; location_id: string | null; book_code: string | null; entry_id: string | null; other_wh: string | null; sure: boolean; status: string; error_code: string | null; verdict: ForkVerdict
}
interface Report { total: number; rows: ForkRow[]; counts: Partial<Record<ForkVerdict, number>>; received: number; moved: number; stations: string[] }
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const whScope = (req: Request) => (req.user?.warehouse_scope === 'NATIONAL' ? null : req.user?.warehouse_ids ?? []) as string[]
const callReport = (req: Request, a: { from?: string | null; to?: string | null; warehouses?: string[] | null; verdicts?: string[] | null; stations?: string[] | null; search?: string | null; id?: string; offset?: number; limit?: number }) =>
  db.rpc('automation_fork_report', { p_wh_scope: whScope(req), p_warehouse_ids: (a.warehouses ?? null) as string[], p_from: (a.from ?? null) as string, p_to: (a.to ?? null) as string, p_verdicts: (a.verdicts ?? null) as string[],
    p_stations: (a.stations ?? null) as string[], p_search: (a.search ?? null) as string, p_id: (a.id ?? null) as string, p_offset: a.offset ?? 0, p_limit: a.limit ?? 1 })

async function report(req: Request, res: Response, maxLimit: number) {
  const q = req.query, from = str(q.from), to = str(q.to)
  if ([from, to].some(d => d && !isDay(d))) return fail(res, 400, 'VALIDATION_ERROR', 'Ngày lọc không hợp lệ')
  const page = Math.max(1, Number.parseInt(String(q.page ?? 1), 10) || 1), limit = Math.min(maxLimit, Math.max(1, Number.parseInt(String(q.limit ?? 100), 10) || 100))
  const { data, error } = await callReport(req, { from, to, warehouses: parseListParam(q.warehouse_ids), verdicts: parseListParam(q.verdicts), stations: parseListParam(q.stations), search: str(q.search), offset: (page - 1) * limit, limit })
  if (error) return fail(res, error)
  const r = data as unknown as Report
  const [mats, whs] = await Promise.all([
    fetchAllByIdChunks([...new Set(r.rows.flatMap(x => [x.material_code, ...(x.codes ?? []).map(c => c.mat)].filter((m): m is string => !!m)))], c => db.from('Material').select('material_code, short_name, base_unit, entry_unit, units_per_carton, pack_unit, pack_size').in('material_code', c).order('id')) as Promise<unknown> as Promise<{ material_code: string }[]>,
    fetchAllByIdChunks([...new Set(r.rows.flatMap(x => [x.warehouse_id, ...(x.other_wh ? [x.other_wh] : [])]))], c => db.from('Warehouse').select('id, name').in('id', c).order('id')) as Promise<{ id: string; name: string }[]>,
  ])
  const wh = new Map(whs.map(w => [w.id, w.name]))
  return ok(res, { ...r, page, limit, materials: Object.fromEntries(mats.map(m => [m.material_code, m])), rows: r.rows.map(x => ({ ...x, warehouse_name: wh.get(x.warehouse_id) ?? null, other_wh_name: x.other_wh ? wh.get(x.other_wh) ?? null : null })) })
}
/** GET /wms/automation/fork (automation.view) · /wms/automation/fork/export (automation.export) */
export const listFork = (req: Request, res: Response) => report(req, res, 500)
export const exportFork = (req: Request, res: Response) => report(req, res, 1000)

// ── Ghi vào tồn ─────────────────────────────────────────────────────────────
const AUTO_WITHIN_MS = 30 * 60_000, CLAIM_MS = 60_000
/** Vì sao một dòng không ghi được. Câu này hiện cho lái xe, nên nói luôn việc phải làm. */
const STOP: Partial<Record<ForkVerdict, string>> = {
  GAP: 'Dòng này không phải một lượt đặt pallet', DONE: 'Lượt này đã ghi rồi', SKIP: 'Lượt này đã được bỏ qua', OLD: 'Camera đã thấy pallet này ở chỗ khác sau đó, ghi theo lần mới nhất',
  PICK: 'Trên pallet có nhiều tem, chọn đúng tem của pallet', NOTEM: 'Camera không đọc được tem, quét tem của pallet', BADTEM: 'Tem không đúng mẫu tem pallet', NOMAT: 'Mã hàng trên tem chưa có trong danh mục Mã hàng',
  NOLOC: 'Chưa rõ vị trí, quét nhãn vị trí', BADLOC: 'Nhãn này không có trong danh mục vị trí của kho', OTHER_WH: 'Pallet đang là tồn của kho khác, phải nhận qua phiếu chuyển kho',
  OUT: 'Pallet này đã xuất hết', GONE: 'Pallet này đã nhập và đã xuất hết trước đây, nhận lại bằng phiếu hàng trả về hoặc phiếu chuyển kho',
}
type Stop = { status: number; code: string; message: string }
type Done = { action: 'RECEIVE' | 'MOVE' | 'SAME'; note: string | null; order_id?: string | null }
const stop = (status: number, code: string, message: string): Stop => ({ status, code, message })
/** Lỗi tự hết (đang bận, quá tải, máy chủ trục trặc): không ghi vào dòng như một lời từ chối, để máy còn được thử lại. */
export const passing = (r: { status: number; code: string }) => r.status >= 500 || r.status === 429 || r.code === 'BUSY' || r.code === 'DUPLICATE'

export const zForkId = z.object({ id: z.string().uuid() })
export const zForkApply = z.object({
  auto: z.boolean().optional(), pallet_code: z.string().trim().min(1).max(200).nullish(), location_id: z.string().trim().min(1).max(64).nullish(), qty_base: z.number().positive().max(1e9).nullish(),
})

/** POST /wms/automation/fork/:id/apply (automation.apply + quyền của chính cửa được gọi). `auto`: màn đang bật Tự ghi gọi hộ, chỉ nhận lượt chắc và còn mới. */
export async function applyFork(req: Request, res: Response) {
  const { id } = req.params, b = req.body as z.infer<typeof zForkApply>, now = new Date().toISOString()
  const read = async () => { const { data, error } = await callReport(req, { id }); if (error) throw error; return (data as unknown as Report).rows[0] as ForkRow | undefined }
  let row = await read()
  if (!row) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy lượt này')
  if (b.auto && !(row.kind === 'move' && row.sure && (row.verdict === 'NEW' || row.verdict === 'MOVE') && !row.error_code && Date.now() - Date.parse(row.end_at) < AUTO_WITHIN_MS))
    return fail(res, 409, 'NEEDS_PERSON', 'Lượt này chưa chắc, cần người xác nhận')
  // Hai người cùng bấm, hoặc máy tự ghi đúng lúc người bấm: chỉ một bên được làm
  const { data: mine, error: claimErr } = await db.from('automation_fork_moves').update({ claimed_at: now, updated_at: now }).eq('id', id).eq('status', 'open')
    .or(`claimed_at.is.null,claimed_at.lt.${new Date(Date.now() - CLAIM_MS).toISOString()}`).select('id')
  if (claimErr) return fail(res, claimErr)
  if (!mine?.length) return fail(res, 409, 'BUSY', STOP[row.verdict] ?? 'Lượt này đang được ghi ở máy khác')
  const save = (v: TablesUpdate<'automation_fork_moves'>) => db.from('automation_fork_moves').update({ claimed_at: null, updated_at: new Date().toISOString(), ...v }).eq('id', id)
  try {
    const fix = await fixOf(row, b)
    if (fix.stop) { await save({}); return fail(res, fix.stop.status, fix.stop.code, fix.stop.message) }
    if (fix.set) { const { error } = await save({ ...fix.set, by_hand: true, claimed_at: now }); if (error) { await save({}); return fail(res, error) } row = (await read())! }
    const bookBefore = row.book_code, r = STOP[row.verdict] ? stop(422, row.verdict, STOP[row.verdict]!) : await write(req, row, b.qty_base ?? null)
    if ('status' in r) {
      await save(passing(r) ? {} : { error_code: r.code, error: r.message.slice(0, 500) })
      return fail(res, r.status, r.code, r.message)
    }
    const { error } = await save({ status: 'done', action: r.action, action_note: r.note, order_id: r.order_id ?? null, book_code: bookBefore, acted_at: new Date().toISOString(), acted_by: resolveActorId(req), acted_name: req.user?.name ?? null, auto: b.auto === true, error_code: null, error: null })
    if (error) return fail(res, error)
    return ok(res, { action: r.action, note: r.note, pallet_code: row.pallet_code, loc_code: row.loc_code })
  } catch (e) { await save({}); throw e }
}

/** Người chọn lại tem / vị trí: tem phải là một trong các tem camera thấy (không đọc được tem nào thì nhận tem người vừa quét), vị trí phải của đúng kho. */
async function fixOf(row: ForkRow, b: z.infer<typeof zForkApply>): Promise<{ stop?: Stop; set?: TablesUpdate<'automation_fork_moves'> }> {
  const set: TablesUpdate<'automation_fork_moves'> = {}
  if (b.pallet_code && normalizeQR(b.pallet_code) !== row.pallet_code) {
    const code = normalizeQR(b.pallet_code), seen = row.codes.find(c => c.t === code)
    if (row.pallet_code || row.codes.length && !seen) return { stop: stop(422, 'PALLET_MISMATCH', 'Tem này không phải tem camera thấy trên pallet') }
    const p = parseInboundQR(code)
    if (!p.is_valid) return { stop: stop(400, 'INVALID_QR', p.error ?? 'Tem không hợp lệ') }
    Object.assign(set, { pallet_code: code, material_code: p.material_code, tem_ok: true })
  }
  if (b.location_id && b.location_id !== row.location_id) {
    const { data: loc, error } = await db.from('Location').select('location_code, warehouse_id').eq('id', b.location_id).maybeSingle()
    if (error) throw error
    if (!loc || loc.warehouse_id !== row.warehouse_id) return { stop: stop(422, 'WRONG_WAREHOUSE', 'Vị trí không thuộc kho của camera này') }
    set.loc_code = loc.location_code
  }
  return Object.keys(set).length ? { set } : {}
}

async function write(req: Request, row: ForkRow, qty: number | null): Promise<Done | Stop> {
  if (row.verdict === 'SAME') return { action: 'SAME', note: null }
  if (row.verdict === 'NEW') return receive(req, row, qty)
  if (!hasPerm(req, 'inventory', 'move_location')) return stop(403, 'FORBIDDEN', 'Bạn không có quyền chuyển vị trí pallet')
  const scope = await callInside(async (rq, rs) => { if (await guardEntriesScope(rq, rs, [row.entry_id!])) ok(rs, {}) }, req, {})
  if (!scope.ok) return scope
  const at = new Date().toISOString(), actor = resolveActorId(req), who = { actor_id: actor, actor_name: req.user?.name ?? null, where: '/wms/automation/fork/:id/apply', at }
  const mv = await movePalletsChecked(req, [row.entry_id!], row.location_id!, actor, at, vnDayOf(at)!)
  if (!mv.ok) return mv
  const kids = new Set(mv.children.map(k => k.id))
  await logPalletMoves({ ...who, to_location_id: row.location_id!, note: `Camera xe nâng ${row.station_code}`, mark_stocktake: true,           // camera nhìn thấy đúng tem ở đúng ô ⇒ như người quét tem
    moved: (mv.moving as { id: string; location_id: string | null; pallet_code: string; location?: { location_code?: string } | null }[]).filter(e => !kids.has(e.id)).map(e => ({ entry_id: e.id, from_location_id: e.location_id, from_location_code: e.location?.location_code ?? null, pallet_code: e.pallet_code })) })
  await logRideAlong(mv.children, row.location_id!, who)
  return { action: 'MOVE', note: typeof mv.putaway_warning === 'string' ? mv.putaway_warning : null }
}

/** Pallet chưa từng nhập. Đúng một phiếu người mở đang chờ mã này ⇒ nhập vào phiếu đó; không có hoặc có từ hai phiếu ⇒ phiếu của camera (user 31/12). */
async function receive(req: Request, row: ForkRow, qty: number | null): Promise<Done | Stop> {
  if (!hasPerm(req, 'inbound', 'scan')) return stop(403, 'FORBIDDEN', 'Bạn không có quyền quét nhập kho')
  const day = vnDayOf(new Date().toISOString())!
  const [{ data: open, error }, { data: own, error: ownErr }] = await Promise.all([
    db.from('ProductionImport').select('id, import_code, source_type').eq('warehouse_id', row.warehouse_id).eq('material_id', row.material_id!).eq('status', 'OPEN').order('created_at', { ascending: false }).limit(50),
    db.from('automation_fork_orders').select('order_id').eq('warehouse_id', row.warehouse_id).eq('material_id', row.material_id!).order('day', { ascending: false }).limit(60),
  ])
  if (error ?? ownErr) throw (error ?? ownErr)!
  const camera = new Set((own ?? []).map(o => o.order_id)), people = (open ?? []).filter(o => o.source_type !== 'RETURN' && !camera.has(o.id))
  const order = people.length === 1 ? { id: people[0].id, code: people[0].import_code } : await cameraOrder(req, row, day, !!qty)
  if ('status' in order) return order
  const r = await callInside<{ warnings?: string[] }>(scanQR, req, { params: { id: order.id }, body: { qty_semantics: 'base', qr_code: row.pallet_code, location_id: row.location_id, stack_layer: 1, ...(qty ? { cartons_override: qty } : {}) } })
  if (!r.ok) return r
  return { action: 'RECEIVE', order_id: order.id, note: [`Phiếu ${order.code}`, ...(r.data.warnings ?? [])].join('. ').slice(0, 500) }
}

/** Phiếu của camera: mỗi mã mỗi kho mỗi ngày một phiếu. Giành chỗ trong `automation_fork_orders` trước rồi mới mở phiếu, nên nhiều xe cùng lúc vẫn chỉ ra một phiếu. */
async function cameraOrder(req: Request, row: ForkRow, day: string, hasQty: boolean): Promise<{ id: string; code: string } | Stop> {
  const key = { warehouse_id: row.warehouse_id, material_id: row.material_id!, day }
  for (let i = 0; i < 12; i++) {
    const { data: cur, error } = await db.from('automation_fork_orders').select('order_id, updated_at').match(key).maybeSingle()
    if (error) throw error
    if (cur?.order_id) {
      const { data: o } = await db.from('ProductionImport').select('id, import_code, status').eq('id', cur.order_id).maybeSingle()
      if (o?.status === 'OPEN') return { id: o.id, code: o.import_code ?? '' }
    }
    // chưa có, phiếu cũ đã đóng / đã huỷ, hoặc người giành chỗ trước bị ngắt giữa chừng
    const now = new Date().toISOString(), stale = cur && !cur.order_id && Date.parse(cur.updated_at) > Date.now() - 20_000
    if (stale) { await new Promise(r => setTimeout(r, 250 + Math.random() * 350)); continue }
    const got = cur
      ? await db.from('automation_fork_orders').update({ order_id: null, updated_at: now }).match(key).eq('updated_at', cur.updated_at).select('day')
      : await db.from('automation_fork_orders').upsert({ ...key, order_id: null, updated_at: now }, { onConflict: 'warehouse_id,material_id,day', ignoreDuplicates: true }).select('day')
    if (got.error) throw got.error
    if (!got.data?.length) continue
    const release = () => db.from('automation_fork_orders').delete().match(key).is('order_id', null)
    if (!hasPerm(req, 'inbound', 'create')) { await release(); return stop(403, 'FORBIDDEN', 'Chưa có phiếu nhập nào mở cho mã này, và bạn không có quyền tạo phiếu nhập') }
    const { data: mat } = await db.from('Material').select('category, cartons_per_pallet, warehouse_pallet_overrides').eq('id', row.material_id!).maybeSingle()
    // Hai điều mà cửa quét chắc chắn sẽ từ chối: hỏi trước, để khỏi mở ra một phiếu trống
    if (await categoryRequiresNcc(mat?.category, row.warehouse_id)) { await release(); return stop(422, 'NCC_REQUIRED', 'Mã này phải nhập theo nhà cung cấp: mở phiếu nhập NCC cho mã này rồi ghi lại') }
    if (!hasQty && !(effCartonsPerPallet(mat as unknown as Parameters<typeof effCartonsPerPallet>[0], row.warehouse_id) > 0)) { await release(); return stop(422, 'QTY_REQUIRED', `Mã ${row.material_code} chưa khai quy cách pallet, gõ số lượng của pallet này`) }
    const r = await callInside<{ order: { id: string; import_code: string } }>(createOrder, req, { body: { qty_semantics: 'base', warehouse_id: row.warehouse_id, material_id: row.material_id, location_id: row.location_id, warehouse_type: mat?.category ?? null, source_type: 'FACTORY', import_date: day, imported_by: resolveActorId(req), notes: 'Camera xe nâng tự mở phiếu' } })
    if (!r.ok) { await release(); return r }
    const { error: upErr } = await db.from('automation_fork_orders').update({ order_id: r.data.order.id, updated_at: new Date().toISOString() }).match(key)
    if (upErr) throw upErr
    return { id: r.data.order.id, code: r.data.order.import_code }
  }
  return stop(409, 'BUSY', 'Đang có nhiều người mở phiếu cho mã này, thử lại')
}

export const zForkSkip = z.object({ on: z.boolean() })
/** POST /wms/automation/fork/:id/skip (automation.apply) — bỏ qua một dòng camera đọc sai, hoặc lấy lại. Không đụng tồn. */
export async function skipFork(req: Request, res: Response) {
  const { on } = req.body as z.infer<typeof zForkSkip>, now = new Date().toISOString()
  const scope = whScope(req)
  let q = db.from('automation_fork_moves').update(on ? { status: 'skip', acted_at: now, acted_by: resolveActorId(req), acted_name: req.user?.name ?? null, updated_at: now } : { status: 'open', acted_at: null, acted_by: null, acted_name: null, updated_at: now })
    .eq('id', req.params.id).neq('kind', 'gap').eq('status', on ? 'open' : 'skip')
  if (scope) q = q.in('warehouse_id', scope)
  const { data, error } = await q.select('id')
  if (error) return fail(res, error)
  return data?.length ? ok(res, { id: data[0].id }) : fail(res, 409, 'STATE_CHANGED', 'Lượt này vừa được xử lý ở chỗ khác, tải lại')
}
