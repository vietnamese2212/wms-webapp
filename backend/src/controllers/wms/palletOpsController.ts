import { freeSlotHint } from '../../services/freeSlotHint'
import { Request, Response } from 'express'
import { IN_SLOT_STATUSES } from '../../utils/slotOccupancy'
import { maskServerMessage } from '../../utils/response'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { fetchAllRowsParallel, fetchAllByIdChunks } from '../../utils/pagination'
import { normalizeQR } from '../../utils/qrParser'
import { childBaseOf, childLikePattern, childIndexOf, childCodeOf, childInheritedFields } from '../../utils/palletChild'
import { wrongFormatHint } from './systemSettingController'
import { qtyLabel, qtyIntegerError, type MatUnits } from '../../utils/qtyUnits'
import { requireBaseQty } from '../../utils/qtySemantics'
import { guardPutawayBatch, type IncomingInput } from '../../services/putawayContext'
import { isDay } from '../../utils/dates'
import { safeFilterValue } from '../../utils/search'
import { logPalletMoves } from '../../services/palletMoveLog'
import { actorUuid } from '../../utils/actor'
import { movePalletsChecked, logRideAlong, groupHeadBlock, detachKidsOf } from '../../services/palletMove'
import { inventoryEntryStatus } from '../../utils/inventoryStatus'
import { locationCategoryError, LOCATION_CATEGORY_CODE } from '../../utils/locationCategory'
import { categoryAllowed, scopeCategoriesOf, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'

function ok(res: Response, data: unknown) { return res.json({ success: true, data }) }
function fail(res: Response, message: string, status = 400) {
  // 5xx KHÔNG trả nguyên văn message (lộ tên bảng/cột PostgREST) — xem utils/response.ts
  return res.status(status).json({ success: false, error: { message: maskServerMessage(message, status, res) } })
}
function failCode(res: Response, status: number, code: string, message: string, extra?: Record<string, unknown>) {
  return res.status(status).json({ success: false, error: { code, message: maskServerMessage(message, status, res), ...(extra ?? {}) } })
}
// Luật cất hàng chặn ⇒ trả kèm MÃ vi phạm (`blocked`) để màn Dồn / Tách dựng hộp chọn lý do vượt luật rồi gửi lại (ST-46, 15/12).
// Bản cũ chỉ trả câu chữ ⇒ người CÓ quyền `putaway_override` cũng kẹt 422 vì màn không có chỗ nhập lý do.
function failPutaway(res: Response, put: { error?: { code: string; message: string } | null; blocked?: string | null }) {
  const e = put.error!
  return failCode(res, e.code === 'FORBIDDEN' ? 403 : 422, e.code, e.message, put.blocked ? { blocked: put.blocked } : undefined)
}

// Quyền duyệt CẤT khác quy tắc — cùng một năng lực với inbound/inventory (xem inboundController)
const canPutawayOverride = (req: Request): boolean =>
  req.user?.is_superadmin === true ||
  (req.user?.module_permissions ?? {})['inbound']?.includes('putaway_override') === true

const vnDate = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ACTIVE = ['IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING']

// Kho thực của 1 entry: pallet nhập SX có cột warehouse_id=NULL → kho suy từ LOCATION;
// hàng POSM/shared có location_id=NULL → dùng cột warehouse_id. (Giống scanQR/scanItem dùng location.warehouse_id.)
// ⚠️ KHÔNG lọc trực tiếp .eq('warehouse_id') — ~99.8% pallet có cột này NULL → sẽ không khớp.
const ENTRY_WH = (e: { warehouse_id?: string | null; location?: { warehouse_id?: string | null } | null }): string | null =>
  e?.location?.warehouse_id ?? e?.warehouse_id ?? null
const matchWh = (e: Parameters<typeof ENTRY_WH>[0], wh?: string | null): boolean => !wh || ENTRY_WH(e) === wh
const WH_SELECT = 'warehouse_id, location:Location!location_id(warehouse_id)'

// Gác scope kho theo KHO THẬT của entry (không tin warehouse_id từ body — body chỉ để khử trùng mã)
function guardEntryWh(req: Request, res: Response, whId: string | null): boolean {
  if (req.user?.warehouse_scope === 'NATIONAL') return true
  const scope = req.user?.warehouse_ids ?? []
  // KHÔNG có ngoại lệ "chưa gán kho thì cho qua": đó là đường cho tài khoản chưa gán kho DỒN/TÁCH
  // pallet của mọi kho, trong khi cùng tình huống đó Tồn kho lại chặn sạch (guardEntriesScope).
  // Trạng thái này nay bị chặn từ cửa ghi hồ sơ nhân sự (emptyScopeError), đây là lớp thứ hai.
  if (!whId || !scope.includes(whId)) {
    fail(res, 'Ngoài phạm vi kho được giao — không thể thao tác pallet của kho này', 403)
    return false
  }
  return true
}

// Gác LOẠI KHO theo mã hàng của pallet (ST-28, 14/12 — Gemini đo): Dồn/Tách từng chỉ gác KHO, người được giao FG01
// dồn / tách / gỡ / hoàn tác được pallet PM01 cùng kho. Cùng luật guardEntriesScope của Tồn kho (categoryAllowed).
// rows phải select kèm MAT_CAT. Trả false + đã gửi 403 nếu chặn.
const MAT_CAT = 'material:Material!material_id(category)'
function guardEntryCat(req: Request, res: Response, rows: unknown[]): boolean {
  for (const r of rows as { material?: { category?: string | null } | { category?: string | null }[] | null }[]) {
    const m = Array.isArray(r?.material) ? r.material[0] : r?.material
    if (!categoryAllowed(req, m?.category)) { failCode(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG); return false }
  }
  return true
}

// Bản ghi truy vết thao tác
async function logOp(req: Request, type: string, source_codes: string[], target_codes: string[], detail: unknown, warehouse_id: string | null) {
  const now = new Date().toISOString()
  await supabase.from('PalletOperation').insert({
    id: randomUUID(), type, source_codes, target_codes, detail,
    operated_by: req.user?.sub ?? null, operated_by_name: req.user?.name ?? null,
    warehouse_id, created_at: now, updated_at: now,
  })
}

// ── DỒN: gom nhiều tem con về 1 tem đích (co-location, KHÔNG đổi số lượng) ──
// POST /wms/pallet-ops/merge  { target_pallet_code, child_pallet_codes: string[] }
export async function mergePallets(req: Request, res: Response) {
  try {
    const { target_pallet_code, child_pallet_codes, warehouse_id } = req.body as { target_pallet_code?: string; child_pallet_codes?: string[]; warehouse_id?: string }
    const target = normalizeQR(target_pallet_code ?? '')
    const children = Array.isArray(child_pallet_codes) ? [...new Set(child_pallet_codes.map(c => normalizeQR(c ?? '')).filter(Boolean))] : []
    if (!target) return fail(res, 'Thiếu mã pallet đích')
    if (!children.length) return fail(res, 'Chưa chọn pallet con để dồn')
    if (children.includes(target)) return fail(res, 'Pallet đích không thể vừa là pallet con')

    // Scope theo KHO qua location (warehouse_id cột thường NULL) → tránh trùng mã giữa kho tổng/NPP
    const { data: tRows, error: tErr } = await supabase.from('InventoryEntry')
      .select(`id, pallet_code, location_id, parent_pallet_code, ${MAT_CAT}, ${WH_SELECT}`)
      .eq('pallet_code', target).in('status', ACTIVE)
    if (tErr) return fail(res, tErr.message, 500)
    const tMatch = (tRows ?? []).filter((r: any) => matchWh(r, warehouse_id))
    if (tMatch.length > 1) return fail(res, `Mã "${target}" có ở nhiều kho — chọn Kho trước khi dồn`)
    const tgt = tMatch[0]
    if (!tgt) return fail(res, (await wrongFormatHint(target)) ?? `Không tìm thấy pallet đích "${target}" đang tồn ${warehouse_id ? 'trong kho đã chọn' : 'kho'}`, 404)
    if (!guardEntryWh(req, res, ENTRY_WH(tgt as unknown as Parameters<typeof ENTRY_WH>[0]))) return
    if (!guardEntryCat(req, res, [tgt])) return
    if (tgt.parent_pallet_code) return fail(res, 'Pallet đích đang là pallet con của nhóm khác — chọn pallet đầu nhóm')

    const { data: kRows, error: kErr } = await supabase.from('InventoryEntry')
      .select(`id, pallet_code, parent_pallet_code, location_id, cartons_remaining, material_id, ncc_id, production_date, import_date, expiry_date, shelf_life_days, ${MAT_CAT}, ${WH_SELECT}`).in('pallet_code', children).in('status', ACTIVE)
    if (kErr) return fail(res, kErr.message, 500)
    const kids = (kRows ?? []).filter((k: any) => matchWh(k, warehouse_id))
    const found = kids.map((k: any) => k.pallet_code)
    const missing = children.filter(c => !found.includes(c))
    if (missing.length) return fail(res, (await wrongFormatHint(missing[0])) ?? `Pallet không tồn tại/đã xuất: ${missing.join(', ')}`)
    if (!guardEntryCat(req, res, kids)) return
    // NHÓM CHỈ MỘT TẦNG (ST-46, 15/12): pallet con đang là ĐẦU một nhóm khác thì dồn vào đây sẽ thành C → B → A — gỡ nhóm,
    // hoàn tác, Sổ pallet và màn Tồn kho đều chỉ đọc một tầng cha. Chặn, bảo gỡ nhóm trước (cùng luật với pallet đích ở trên).
    {
      const heads = await fetchAllByIdChunks(found, c => supabase.from('InventoryEntry')
        .select(`id, parent_pallet_code, ${WH_SELECT}`).in('parent_pallet_code', c).in('status', ACTIVE).order('id'))
      // Cùng KHO với tem đích: kho khác có nhóm trùng mã tem thì không liên quan (Gemini kiểm lại 16/12, R4-01: chặn oan)
      const headWh = ENTRY_WH(tgt as unknown as Parameters<typeof ENTRY_WH>[0])
      const headCodes = [...new Set(((heads ?? []) as unknown as ({ parent_pallet_code: string | null } & Parameters<typeof ENTRY_WH>[0])[])
        .filter(h => ENTRY_WH(h) === headWh).map(h => h.parent_pallet_code).filter((c): c is string => !!c))]
      if (headCodes.length)
        return failCode(res, 422, 'CHILD_IS_GROUP_HEAD', `Pallet ${headCodes.slice(0, 3).join(', ')} đang là đầu một nhóm khác — gỡ nhóm đó trước rồi mới dồn (nhóm chỉ một tầng)`)
    }
    // HÀNG KHÔNG TỰ BAY SANG KHO KHÁC (ST-07, 14/12): body không gửi Kho thì `kids` lấy theo mã ở MỌI kho;
    // dồn kéo tem con về ô của tem đích ⇒ pallet kho B nằm trên ô kho A, cột warehouse_id vẫn ghi kho B.
    // Cùng luật với Chuyển vị trí (services/palletMove): chuyển giữa 2 kho phải đi lệnh Chuyển kho.
    {
      const tgtWh = ENTRY_WH(tgt as unknown as Parameters<typeof ENTRY_WH>[0])
      const cross = kids.filter((k: any) => { const w = ENTRY_WH(k); return !!w && !!tgtWh && w !== tgtWh })
      if (cross.length)
        return failCode(res, 422, 'CROSS_WAREHOUSE', `Pallet con ${cross.map((k: any) => k.pallet_code).slice(0, 3).join(', ')} thuộc KHO KHÁC pallet đích — chuyển hàng giữa 2 kho phải đi lệnh Chuyển kho`)
    }

    // Pallet con đang đứng Ô KHÁC bị kéo về ô của pallet đích = hàng MỚI đi vào ô đó ⇒ một lần
    // CẤT HÀNG, phải qua luật cất của kho (bịt lỗ 25/08 — trước đây dồn đi thẳng, kho bật "bắt
    // buộc" vẫn dồn được hàng vào ô cấm/vượt số mã). Sức chứa cố ý KHÔNG kiểm: dồn = chồng vật lý
    // lên pallet đích, không chiếm thêm chân pallet.
    let putawayWarning: string | null = null
    const movingKids = tgt.location_id ? kids.filter((k: any) => k.location_id !== tgt.location_id) : []
    if (movingKids.length) {
      // Loại kho của ô (22/12): tem con bị kéo về ô của tem đích ⇒ ô đó phải nhận loại hàng của tem con
      const { data: destLoc } = await supabase.from('Location').select('location_code, categories').eq('id', tgt.location_id).maybeSingle()
      for (const k of movingKids as unknown as { pallet_code: string; material?: { category?: string | null } | null }[]) {
        const ce = locationCategoryError(destLoc as { location_code: string; categories: string[] | null } | null, k.material?.category)
        if (ce) return failCode(res, 422, LOCATION_CATEGORY_CODE, `Pallet ${k.pallet_code}: ${ce}`)
      }
      const put = await guardPutawayBatch({
        warehouseId: ENTRY_WH(tgt as unknown as Parameters<typeof ENTRY_WH>[0]),
        locationId:  tgt.location_id,
        entries: movingKids.map((k: any): IncomingInput => ({
          material_id: k.material_id, ncc_id: k.ncc_id ?? null,
          production_date: k.production_date ?? null, import_date: k.import_date ?? null, expiry_date: k.expiry_date ?? null,
          shelf_life_days: k.shelf_life_days ?? null,
        })),
        overrideReason: (req.body as { putaway_override_reason?: unknown }).putaway_override_reason,
        canOverride: canPutawayOverride(req),
      })
      if (put.error) return failPutaway(res, put)
      putawayWarning = put.warning
    }

    const now = new Date().toISOString()
    // Lưu trạng thái cũ (parent + vị trí) để hoàn tác
    const prev = kids.map((k: any) => ({ code: k.pallet_code, parent: k.parent_pallet_code, location_id: k.location_id }))
    // Kiểm ở trên chỉ là ảnh lúc đọc; hàm khoá mọi dòng rồi kiểm lại (22/12: hai người dồn A→B và B→A cùng lúc từng tạo vòng cha–con)
    const { data: applied, error: uErr } = await supabase.rpc('pallet_merge_apply', {
      p_target_id: tgt.id, p_child_ids: kids.map((k: any) => k.id), p_expected_parents: kids.map((k: any) => k.parent_pallet_code ?? null),
      p_location_id: tgt.location_id, p_update_date: vnDate(), p_now: now,
    })
    if (uErr) return fail(res, uErr.message, 500)
    const conflict = applied as { conflict?: 'TARGET' | 'CHILD' | 'HEAD'; code?: string | null } | null
    if (conflict?.conflict)
      return failCode(res, 409, 'PALLET_CHANGED', `Pallet ${conflict.code ?? ''} vừa được người khác dồn / chuyển / xuất — quét lại rồi dồn`)

    await logOp(req, 'MERGE', children, [target], { count: kids.length, prev }, ENTRY_WH(tgt as unknown as Parameters<typeof ENTRY_WH>[0]))
    // SỔ CHUYỂN VỊ TRÍ — dồn pallet KÉO tem con sang ô của tem đích (chính vì thế ngay trên đây có
    // `guardPutawayBatch`: đội ngũ vốn coi đây là một lần CẤT HÀNG thật). Cửa này nằm ngoài tầm
    // nhìn của sổ vì nó ghi thẳng `location_id`, không qua RPC chuyển ô — nên tab Lịch sử của màn
    // Chuyển vị trí không trả lời được "sao pallet của tôi sang ô khác" khi thủ phạm là một lần dồn.
    // KHÔNG trùng với dòng MERGED của Sổ pallet: dòng đó để TRỐNG ô đi/ô đến, dòng này mới nói
    // từ ô nào sang ô nào. Helper tự bỏ qua tem đã đứng sẵn ở ô đích.
    if (tgt.location_id) {
      await logPalletMoves({
        moved: kids.map((k: any) => ({
          entry_id: k.id, from_location_id: k.location_id ?? null,
          pallet_code: k.pallet_code, material_id: k.material_id ?? null,
          app_qty: Number(k.cartons_remaining ?? 0),
        })),
        to_location_id: tgt.location_id,
        actor_id: actorUuid(req), actor_name: req.user?.name ?? null,
        note: `Dồn pallet về tem ${target}`,
        where: '/wms/pallet-ops/merge', at: now,
      })
    }
    return ok(res, { target, merged: kids.length, putaway_warning: putawayWarning })
  } catch (e) { return fail(res, (e as Error).message, 500) }
}

// ── TÁCH NHÓM (gỡ dồn): trả tem con về pallet độc lập ──
// POST /wms/pallet-ops/ungroup  { pallet_codes: string[] }
export async function ungroupPallets(req: Request, res: Response) {
  try {
    const { pallet_codes, warehouse_id } = req.body as { pallet_codes?: string[]; warehouse_id?: string }
    const codes = Array.isArray(pallet_codes) ? [...new Set(pallet_codes.map(c => normalizeQR(c ?? '')).filter(Boolean))] : []
    if (!codes.length) return fail(res, 'Chưa chọn pallet để gỡ nhóm')
    const now = new Date().toISOString()
    // Scope theo KHO qua location (vd 810000000 ở 2 kho) → tránh gỡ nhầm pallet kho khác
    // Lưu parent cũ để hoàn tác
    const { data: bRows } = await supabase.from('InventoryEntry')
      .select(`id, pallet_code, parent_pallet_code, ${MAT_CAT}, ${WH_SELECT}`).in('pallet_code', codes).not('parent_pallet_code', 'is', null)
    const before = (bRows ?? []).filter((b: any) => matchWh(b, warehouse_id))
    for (const b of before) {
      if (!guardEntryWh(req, res, ENTRY_WH(b as unknown as Parameters<typeof ENTRY_WH>[0]))) return
    }
    if (!guardEntryCat(req, res, before)) return
    const prev = before.map((b: any) => ({ code: b.pallet_code, parent: b.parent_pallet_code }))
    let n = 0
    if (before.length) {
      const { data, error } = await supabase.from('InventoryEntry')
        .update({ parent_pallet_code: null, update_date: vnDate(), updated_at: now })
        .in('id', before.map((b: any) => b.id)).select('pallet_code')
      if (error) return fail(res, error.message, 500)
      n = (data ?? []).length
    }
    // warehouse_id để log: ưu tiên param, suy từ entry nếu thiếu — trước đây log null → Lịch sử (lọc theo kho) ẩn mất ca gỡ nhóm
    const whForLog = warehouse_id ?? (before[0] ? ENTRY_WH(before[0] as unknown as Parameters<typeof ENTRY_WH>[0]) : null)
    if (n) await logOp(req, 'UNGROUP', codes, [], { count: n, prev }, whForLog)
    return ok(res, { ungrouped: n })
  } catch (e) { return fail(res, (e as Error).message, 500) }
}

// ── TÁCH SỐ LƯỢNG: 1 pallet → giữ phần còn lại + sinh pallet con mới (in tem) ──
// POST /wms/pallet-ops/split  { source_pallet_code, children: [{ qty }] }
export async function splitPallet(req: Request, res: Response) {
  try {
    if (!requireBaseQty(req, res)) return   // BASE UNIT: qty con = SỐ BASE (bundle cũ gửi thùng → chặn)
    const { source_pallet_code, children, warehouse_id, location_id } = req.body as { source_pallet_code?: string; children?: { qty: number }[]; warehouse_id?: string; location_id?: string }
    const src = normalizeQR(source_pallet_code ?? '')
    // BASE UNIT: qty con = SỐ BASE. KHÔNG floor (mã KG tách được phần lẻ; mã entry tách được hộp lẻ).
    // Số nguyên cho mã có entry được chốt qtyIntegerError sau khi biết material (dưới).
    const rawQty = Array.isArray(children) ? children.map(c => Number(c?.qty ?? 0)) : []
    if (rawQty.some(q => !Number.isFinite(q) || q < 0)) return fail(res, 'Số lượng tách phải là số lớn hơn 0')   // trước 22/12 dòng âm bị bỏ im lặng
    const items = rawQty.filter(q => q > 0)   // ô để trống trên form gửi 0
    if (!src) return fail(res, 'Thiếu mã pallet gốc')
    // Luật đặt tên con ".N" (V1 đoạn STT · V2 đuôi mã lô) — một nguồn utils/palletChild (dùng chung nhận hàng lẻ trả về)
    const { base: cb, error: cbErr } = childBaseOf(src)
    if (!cb) return fail(res, cbErr ?? 'Mã pallet gốc không đúng định dạng QR')
    if (!items.length) return fail(res, 'Chưa nhập số lượng tách')

    // Scope theo KHO qua location (cột warehouse_id thường NULL ở pallet nhập SX)
    const { data: sRows, error: sErr } = await supabase.from('InventoryEntry')
      .select(`id, pallet_code, status, location_id, material_id, manufacturer_id, nmsx, cycle, machine_code, pallet_sequence_no, qa_status_id, stack_layer, cartons_imported, cartons_remaining, cartons_reserved, production_date, batch, expiry_date, import_date, ncc_id, shelf_life_days, material:Material!material_id(base_unit, entry_unit, units_per_carton, category), ${WH_SELECT}`)
      .eq('pallet_code', src).in('status', ACTIVE)
    if (sErr) return fail(res, sErr.message, 500)
    const sMatch = (sRows ?? []).filter((r: any) => matchWh(r, warehouse_id))
    if (sMatch.length > 1) return fail(res, `Mã "${src}" có ở nhiều kho — chọn Kho trước khi tách`)
    const source = sMatch[0]
    if (!source) return fail(res, (await wrongFormatHint(src)) ?? `Không tìm thấy pallet gốc "${src}" đang tồn ${warehouse_id ? 'trong kho đã chọn' : 'kho'}`, 404)
    if (!guardEntryWh(req, res, ENTRY_WH(source as unknown as Parameters<typeof ENTRY_WH>[0]))) return
    if (!guardEntryCat(req, res, [source])) return

    // Ngày hàng vào kho của pallet GỐC — pallet con kế thừa (xem chỗ dựng dòng con bên dưới)
    const srcImportDate = (source as { import_date?: string | null }).import_date ?? null

    const remaining = Number(source.cartons_remaining ?? 0)
    const reserved = Number(source.cartons_reserved ?? 0)
    const free = remaining - reserved
    // BASE UNIT: mã có entry → mỗi phần tách phải SỐ NGUYÊN theo base (không tách 0,5 hộp)
    for (const q of items) {
      const ie = qtyIntegerError(q, (source as any).material as MatUnits)
      if (ie) return fail(res, ie)
    }
    const totalSplit = items.reduce((s, q) => s + q, 0)
    if (totalSplit > free) return fail(res, `Tách ${qtyLabel(totalSplit, (source as any).material as MatUnits)} vượt số khả dụng (${qtyLabel(free, (source as any).material as MatUnits)}, đã trừ ${qtyLabel(reserved, (source as any).material as MatUnits)} giữ chỗ)`)

    // ĐÍCH do người chọn = một lần CẤT HÀNG (bịt lỗ 25/08 — trước đây tách đặt con vào Ô BẤT KỲ:
    // không kiểm cùng kho, không sức chứa, không luật cất ⇒ kho bật "bắt buộc" vẫn bị lách qua
    // đường Tách). Mặc định giữ chỗ pallet nguồn thì MIỄN — hàng không di chuyển, cùng lý lẽ
    // "Giữ chỗ cũ" của quét xuất (chặn là ngõ cụt).
    let putawayWarning: string | null = null
    const srcWh = ENTRY_WH(source as unknown as Parameters<typeof ENTRY_WH>[0])
    if (location_id && location_id !== source.location_id) {
      const { data: dest } = await supabase.from('Location')
        .select('id, location_code, warehouse_id, is_active, max_pallets, categories').eq('id', location_id).maybeSingle()
      if (!dest) return fail(res, 'Không tìm thấy vị trí đặt pallet con', 404)
      if (dest.is_active === false) return fail(res, `Vị trí ${dest.location_code} không hoạt động`)
      { const ce = locationCategoryError(dest as { location_code: string; categories: string[] | null }, (source as unknown as { material?: { category?: string | null } | null }).material?.category)
        if (ce) return failCode(res, 422, LOCATION_CATEGORY_CODE, ce) }
      if (srcWh && dest.warehouse_id !== srcWh)
        return fail(res, `Vị trí ${dest.location_code} thuộc kho khác — pallet con phải nằm trong kho của pallet gốc`)
      // Sức chứa (loại tồn=0 — cùng định nghĩa used_slots): N pallet con cần N chỗ
      const cap = Number(dest.max_pallets ?? 0)
      if (cap > 0) {
        const { count } = await supabase.from('InventoryEntry')
          .select('id', { count: 'exact', head: true })
          .eq('location_id', location_id).in('status', IN_SLOT_STATUSES).eq('stack_layer', 1).gt('cartons_remaining', 0)   // một luật chiếm ô (ST-03)
        if ((count ?? 0) + items.length > cap)
          return failCode(res, 400, 'LOCATION_FULL',
            `Vị trí ${dest.location_code} không đủ chỗ (đang ${count ?? 0}/${cap} pallet, cần thêm ${items.length}).`
            + await freeSlotHint({ warehouseId: srcWh, fullLocationId: location_id, need: items.length,
              category: (source as unknown as { material?: { category?: string | null } | null }).material?.category,
              incoming: { material_id: source.material_id, ncc_id: source.ncc_id, production_date: source.production_date, import_date: srcImportDate, expiry_date: source.expiry_date, shelf_life_days: source.shelf_life_days } }))
      }
      const put = await guardPutawayBatch({
        warehouseId: srcWh, locationId: location_id,
        entries: items.map((): IncomingInput => ({
          material_id: source.material_id, ncc_id: source.ncc_id ?? null,
          production_date: source.production_date ?? null, import_date: srcImportDate, expiry_date: source.expiry_date ?? null,
          shelf_life_days: source.shelf_life_days ?? null,
        })),
        overrideReason: (req.body as { putaway_override_reason?: unknown }).putaway_override_reason,
        canOverride: canPutawayOverride(req),
      })
      if (put.error) return failPutaway(res, put)
      putawayWarning = put.warning
    }

    // Tìm số thứ tự con kế tiếp (baseCode.N) — luật đặt tên ở utils/palletChild. Cột `batch` DB vẫn lưu mã lô GỐC
    // (bỏ ".N") để khớp kế toán; ".N" chỉ để phân biệt con + tách bạch với STT thùng (đoạn 8 tương lai).
    // Phân trang (fetchAllRowsParallel): quét cả bảng theo material_id bị cap ~1000 → maxN sai → SINH MÃ TRÙNG.
    const scanMaxN = async (): Promise<number> => {
      const sameMat = await fetchAllRowsParallel(() => supabase.from('InventoryEntry')
        .select('pallet_code').eq('material_id', source.material_id)
        .ilike('pallet_code', childLikePattern(cb)).order('id'))
      let maxN = 0
      for (const r of (sameMat ?? []) as { pallet_code: string }[]) {
        const n = childIndexOf(cb, String(r.pallet_code))
        if (n != null && n > maxN) maxN = n
      }
      return maxN
    }

    const now = new Date().toISOString()
    const buildRows = (maxN: number) => items.map((qty, i) => {
      const childCode = childCodeOf(cb, maxN + 1 + i)
      return {
        id: randomUUID(),
        pallet_code: childCode,
        location_id: location_id || source.location_id,   // vị trí chọn, mặc định = vị trí pallet nguồn
        warehouse_id: source.warehouse_id ?? null,
        // Lý lịch lô (mã · NCC · NMSX · lô · NSX · HSD · QA …) chép nguyên từ tem gốc — một danh sách ở utils/palletChild (C123)
        ...childInheritedFields(source),
        stack_layer: source.stack_layer ?? 1,
        cartons_imported: qty,         // hiển thị trên tồn; KHÔNG vào báo cáo nhập vì import_order_id=NULL + origin=SPLIT
        cartons_remaining: qty,
        cartons_reserved: 0,
        import_order_id: null,          // ⚠️ tách KHÔNG thuộc phiếu nhập → báo cáo nhập không bị thổi phồng
        origin: 'SPLIT',
        parent_pallet_code: null,
        // Con kế thừa trạng thái giữ của gốc (QUARANTINE…) — trước 14/12 cứng 'IN_STOCK' nên tách là cách
        // "rửa" hàng cách ly thành hàng xuất được (ST-05). MỘT luật: inventoryEntryStatus (= SQL).
        status: inventoryEntryStatus((source as { status?: string | null }).status ?? null, qty, qty, 0),
        created_by: req.user?.sub ?? null,
        updated_by: req.user?.sub ?? null,
        // `import_date` = NGÀY HÀNG THỰC TẾ VÀO KHO (user chốt 09/09/2026), KHÔNG phải ngày thao tác.
        // Tách pallet là xử lý NỘI BỘ — hàng đã nằm trong kho từ trước, không có gì mới vào. Đóng dấu
        // hôm nay thì pallet tồn lâu chỉ cần tách một lần là "trẻ" lại và rơi khỏi Hàng chậm / Không
        // luân chuyển / tuổi tồn — đúng kiểu che số liệu mà không ai thấy (NSX, HSD, mã lô, QA đã kế
        // thừa sẵn từ pallet gốc ở trên; chỉ mỗi ngày nhập là bị đặt lại).
        import_date: srcImportDate ?? vnDate(),
        update_date: vnDate(),                     // ngày CHẠM gần nhất — đúng là hôm nay
        created_at: now,
        updated_at: now,
      }
    })

    // TRỪ GỐC TRƯỚC, CHÈN CON SAU (ST-05, 14/12). Bản cũ chèn con trước rồi CAS gốc ⇒ giữa hai bước (hoặc
    // hàm chết giữa chừng) tồn bị thổi phồng bằng hàng ma; CAS tự tính status đè LOOSE_PICKING và để gốc
    // tách hết thành PARTIAL. Nay: RPC inventory_take_free khoá dòng gốc, kiểm còn trống DƯỚI khoá, status qua
    // inventory_entry_status. Chèn con thất bại ⇒ cộng trả qua outbound_adjust_entry (cùng khoá dòng).
    const { data: take, error: takeErr } = await supabase.rpc('inventory_take_free', {
      p_entry_id: source.id, p_qty: totalSplit, p_now: now,
    })
    if (takeErr) {
      if (/inventory_take_free/.test(takeErr.message ?? '') && /function|schema cache/i.test(takeErr.message ?? ''))
        return failCode(res, 503, 'NOT_READY', 'Hệ thống chưa cập nhật xong — thử lại sau ít phút')
      return fail(res, takeErr.message, 500)
    }
    const t = (take ?? {}) as { ok?: boolean; remaining?: number; short?: boolean; available?: number; blocked?: string; missing?: boolean }
    if (!t.ok) return fail(res, t.short
      ? `Pallet gốc "${src}" vừa bị tách / giữ bớt — chỉ còn ${qtyLabel(Number(t.available ?? 0), (source as any).material as MatUnits)} khả dụng, thử lại`
      : `Pallet gốc "${src}" đã đổi trạng thái (xuất / đóng) — tải lại rồi thử`, 409)
    const newRemaining = Number(t.remaining ?? 0)
    const refund = async () => {
      await supabase.rpc('outbound_adjust_entry', { p_entry_id: source.id, p_delta_remaining: totalSplit, p_delta_reserved: 0, p_now: new Date().toISOString() })
    }

    // ĐUA ĐẶT TÊN: 2 người tách cùng pallet đồng thời cùng tính ra ".N" → người sau dính unique
    // uq_inventory_active_wh_pallet (23505). Không phải lỗi hệ thống: tính lại maxN + jitter rồi
    // thử lại; hết lượt → 409 sạch (trước 19/08 trả 500 thô — gói QA 27 [8] gác).
    let rows: ReturnType<typeof buildRows> = []
    let created: unknown[] | null = null
    for (let nameTry = 0; nameTry < 4; nameTry++) {
      rows = buildRows(await scanMaxN())
      const { data: ins, error: cErr } = await supabase.from('InventoryEntry').insert(rows).select('*')
      if (!cErr) { created = ins ?? []; break }
      if ((cErr as { code?: string }).code !== '23505') { await refund(); return fail(res, cErr.message, 500) }
      await new Promise(r => setTimeout(r, 30 + Math.floor(Math.random() * (100 + nameTry * 80))))
    }
    if (!created) { await refund(); return fail(res, `Pallet gốc "${src}" đang bận (nhiều người cùng tách) — thử lại`, 409) }

    const childCodes = rows.map(r => r.pallet_code)
    await logOp(req, 'SPLIT', [src], childCodes, { children: rows.map(r => ({ code: r.pallet_code, qty: r.cartons_remaining })), source_remaining: newRemaining }, ENTRY_WH(source as unknown as Parameters<typeof ENTRY_WH>[0]))

    return ok(res, { source: src, source_remaining: newRemaining, children: created ?? [], putaway_warning: putawayWarning })
  } catch (e) { return fail(res, (e as Error).message, 500) }
}

const OPS_SELECT = 'id, type, source_codes, target_codes, detail, operated_by_name, created_at, undone_at, undone_by_name'

// ── LỊCH SỬ dồn/tách: PHÂN TRANG SERVER (?page=) ──
// Đường cũ (mảng trần, hardCap 5.000) CẮT ÂM THẦM: 25.000 thao tác → trả 5.000, không total,
// không cờ ⇒ người dùng tưởng đã hết. Nâng trần không cứu (20.000 dòng ≈ 5,6MB > trần 4,5MB
// của Vercel). Lọc Loại kho cũng phải xuống SQL — lọc ở client sau khi phân trang là lọc trên
// ĐÚNG 1 TRANG (số dòng và ô tổng đều sai). Chi tiết: migration 20260728_pallet_ops_paged_rpc.sql
// Phạm vi kho của người xem sổ: null = không giới hạn (NATIONAL), mảng = chỉ các kho được gán.
// Đo 07/09 (gói QA 53): sổ Dồn/Tách là controller DUY NHẤT trong nhóm pallet-ops không đọc
// `warehouse_ids` — 3 cửa ghi (dồn/tách/gỡ) + hoàn tác đều gác, riêng cửa ĐỌC thì tài khoản kho
// Ba Vì xem trọn thao tác của kho Bluestar. Cùng mẫu "bất đối xứng đọc/ghi" đã gặp ở Chấm công.
const opsScope = (req: Request): string[] | null =>
  req.user?.warehouse_scope === 'NATIONAL' ? null : (req.user?.warehouse_ids ?? [])

// Ngày trên bộ lọc phải là ngày thật — `new Date('abc').toISOString()` ném RangeError → 500 "Lỗi hệ thống"
const badDate = (q: Record<string, string | undefined>): string | null =>
  (q.date_from && !isDay(q.date_from)) || (q.date_to && !isDay(q.date_to))
    ? 'date_from/date_to phải theo định dạng YYYY-MM-DD' : null

async function listOpsPaged(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>
  const dErr = badDate(q)
  if (dErr) return fail(res, dErr)
  const scope = opsScope(req)
  let wh = q.warehouse_id || null
  if (scope !== null) {
    if (wh && !scope.includes(wh)) return fail(res, 'Ngoài phạm vi kho được giao', 403)
    // RPC nhận MỘT kho; tài khoản gán nhiều kho phải chọn kho (trang này vốn bắt chọn kho trước khi xem)
    if (!wh) { if (scope.length === 1) wh = scope[0]; else return fail(res, 'Chọn kho để xem sổ Dồn/Tách') }
  }
  const pageNum  = Math.max(1, parseInt(String(q.page ?? '1'), 10) || 1)
  const pageSize = Math.min(1000, Math.max(1, parseInt(String(q.page_size ?? '200'), 10) || 200))
  const { data, error } = await supabase.rpc('pallet_ops_page', {
    p_wh:       wh,
    p_type:     q.type || null,
    p_category: q.category || null,
    p_search:   q.search ? (safeFilterValue(q.search) || null) : null,
    p_from:     q.date_from ? new Date(`${q.date_from}T00:00:00+07:00`).toISOString() : null,
    p_to:       q.date_to   ? new Date(`${q.date_to}T23:59:59+07:00`).toISOString()   : null,
    p_offset:   (pageNum - 1) * pageSize,
    p_limit:    pageSize,
    p_categories: scopeCategoriesOf(req),   // ST-28: đọc cắt theo loại kho giống 4 cửa ghi
  })
  if (error) return fail(res, error.message, 500)
  const p = (data ?? {}) as { ids?: string[]; total?: number; merge_n?: number; split_n?: number; undone_n?: number }
  const ids = p.ids ?? []
  const meta = {
    total: p.total ?? 0, merge_n: p.merge_n ?? 0, split_n: p.split_n ?? 0, undone_n: p.undone_n ?? 0,
    page: pageNum, page_size: pageSize,
  }
  if (!ids.length) return ok(res, { items: [], ...meta })
  const rows = await fetchAllByIdChunks(ids, chunk =>
    supabase.from('PalletOperation').select(OPS_SELECT).in('id', chunk))
  // `.in()` không giữ thứ tự → sắp lại theo thứ tự RPC đã trả (created_at desc, id)
  const byId = new Map((rows as { id: string }[]).map(r => [r.id, r]))
  const items = ids.map(id => byId.get(id)).filter(Boolean)
  return ok(res, { items, ...meta })
}

// ── LỊCH SỬ dồn/tách + tìm kiếm theo mã pallet ──
// GET /wms/pallet-ops?search=&type=&date_from=&date_to=&limit=   (thêm ?page= = 1 trang)
export async function listOps(req: Request, res: Response) {
  try {
    if (req.query.page) return await listOpsPaged(req, res)
    const query = req.query as Record<string, string | undefined>
    const { search, type, warehouse_id, date_from, date_to, limit } = query
    const dErr = badDate(query)
    if (dErr) return fail(res, dErr)
    // Phạm vi kho: chỉ kho được gán (null-inclusive — thao tác không ghi được kho vẫn hiện, theo quy ước chung)
    const scope = opsScope(req)
    let whs: string[] | null = warehouse_id ? [warehouse_id] : null
    if (scope !== null) {
      if (warehouse_id && !scope.includes(warehouse_id)) return fail(res, 'Ngoài phạm vi kho được giao', 403)
      whs = warehouse_id ? [warehouse_id] : scope
      if (!whs.length) return ok(res, [])
    }
    // Lọc dùng chung; tạo query MỚI mỗi trang (PostgREST cap ~1000 dòng/response → phải phân trang)
    const applyFilters = () => {
      let q = supabase.from('PalletOperation')
        .select(OPS_SELECT)
        .order('created_at', { ascending: false })
      if (type) q = q.eq('type', type)
      if (whs) {
        q = scope !== null
          ? q.or(`warehouse_id.in.(${whs.map(w => JSON.stringify(w)).join(',')}),warehouse_id.is.null`)
          : q.eq('warehouse_id', whs[0])
      }
      if (search) {
        // Dấu nháy/phẩy/ngoặc trong từ khoá lọt vào chuỗi filter `.cs.{"…"}` = PostgREST không parse được → 500
        const s = safeFilterValue(search)
        if (s) q = q.or(`source_codes.cs.{"${s}"},target_codes.cs.{"${s}"}`)
      }
      if (date_from) q = q.gte('created_at', new Date(`${date_from}T00:00:00+07:00`).toISOString())
      if (date_to)   q = q.lte('created_at', new Date(`${date_to}T23:59:59+07:00`).toISOString())
      return q
    }

    const PAGE = 1000
    const hardCap = Math.min(parseInt(limit ?? '5000', 10) || 5000, 20000)
    const out: unknown[] = []
    for (let p = 0; p * PAGE < hardCap; p++) {
      const { data, error } = await applyFilters().range(p * PAGE, p * PAGE + PAGE - 1)
      if (error) return fail(res, error.message, 500)
      const batch = data ?? []
      out.push(...batch)
      if (batch.length < PAGE) break
    }
    return ok(res, await keepOpsInCategoryScope(req, out as { target_codes?: string[] | null; source_codes?: string[] | null }[]))
  } catch (e) { return fail(res, (e as Error).message, 500) }
}

// Mã hàng suy từ tem của một thao tác — BẢN JS của hàm SQL `pallet_op_material_code` (migration 20260728_pallet_ops_paged_rpc):
// tem đầu tiên của đích, không có thì của nguồn; tem V2 (`;`) lấy đoạn 1, tem V1 (`_`) lấy đoạn 2. Sửa luật phải sửa CẢ HAI.
export function palletOpMaterialCode(target: string[] | null | undefined, source: string[] | null | undefined): string | null {
  const code = target?.[0] ?? source?.[0] ?? null
  if (!code) return null
  const part = code.includes(';') ? code.split(';')[0] : (code.split('_')[1] ?? '')
  return part.trim() || null
}

// Sổ không phân trang (ô tìm của tab Tách) cắt theo loại kho cùng luật với RPC pallet_ops_page.p_categories (ST-28):
// chỉ ẩn thao tác khi mã hàng của tem CÓ loại và loại đó ngoài phạm vi; không suy được mã / mã chưa khai loại vẫn hiện.
async function keepOpsInCategoryScope<T extends { target_codes?: string[] | null; source_codes?: string[] | null }>(req: Request, ops: T[]): Promise<T[]> {
  if (scopeCategoriesOf(req) === null || !ops.length) return ops
  const codes = [...new Set(ops.map(o => palletOpMaterialCode(o.target_codes, o.source_codes)).filter((c): c is string => !!c))]
  const mats = await fetchAllByIdChunks(codes, chunk => supabase.from('Material').select('material_code, category').in('material_code', chunk)) as { material_code: string; category: string | null }[]
  const catOf = new Map(mats.map(m => [m.material_code, m.category]))
  return ops.filter(o => { const c = palletOpMaterialCode(o.target_codes, o.source_codes); return !c || categoryAllowed(req, catOf.get(c) ?? null) })
}

// ── HOÀN TÁC (sửa khi làm sai) — POST /wms/pallet-ops/:id/undo ──
export async function undoOp(req: Request, res: Response) {
  try {
    const { id } = req.params
    // id rác (không phải uuid) → 400 rõ ràng, đừng để PostgREST nổ 22P02 thành 500
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id ?? ''))
      return fail(res, 'Id thao tác không hợp lệ')
    const { data: op, error } = await supabase.from('PalletOperation').select('*').eq('id', id).maybeSingle()
    if (error) return fail(res, error.message, 500)
    if (!op) return fail(res, 'Không tìm thấy thao tác', 404)
    if (op.undone_at) return fail(res, 'Thao tác này đã được hoàn tác trước đó')
    // Chống IDOR (kiểm định 02/09): hoàn tác cũng đụng tồn của kho ⇒ kho của thao tác phải thuộc phạm vi người
    // bấm, y như 3 cửa thuận merge/ungroup/split (trước đây chỉ cửa thuận kiểm, cửa hoàn tác không).
    if (!guardEntryWh(req, res, (op.warehouse_id as string | null) ?? null)) return

    // Hoàn tác = nghịch đảo của thao tác → đòi ĐÚNG quyền của loại op đó (route chỉ chặn
    // anyOf(merge|ungroup|split) — người chỉ có split không được undo op MERGE của người khác).
    if (req.user?.is_superadmin !== true) {
      const needAction = op.type === 'MERGE' ? 'merge' : op.type === 'UNGROUP' ? 'ungroup' : op.type === 'SPLIT' ? 'split' : null
      const p = req.user?.module_permissions ?? {}
      if (needAction && !p['pallet_ops']?.includes(needAction))
        return fail(res, `Bạn không có quyền hoàn tác thao tác ${op.type}`, 403)
    }

    // Scope theo kho của thao tác (resolve qua location, cột warehouse_id thường NULL) → không hoàn tác nhầm kho khác
    const opWh: string | null = op.warehouse_id ?? null
    // Lấy entries khớp kho theo danh sách mã (kèm field tùy chọn)
    const fetchInWh = async (codes: string[], extra = ''): Promise<any[]> => {
      if (!codes.length) return []
      const { data } = await supabase.from('InventoryEntry')
        .select(`id, pallet_code${extra ? ', ' + extra : ''}, ${WH_SELECT}`).in('pallet_code', codes)
      return ((data ?? []) as any[]).filter(e => matchWh(e, opWh))
    }
    // ST-28: hoàn tác đụng tồn / nhóm của các pallet trong thao tác ⇒ loại hàng của chúng phải trong phạm vi người bấm
    if (scopeCategoriesOf(req) !== null) {
      const opCodes = [...new Set([...((op.source_codes ?? []) as string[]), ...((op.target_codes ?? []) as string[])])]
      if (!guardEntryCat(req, res, await fetchInWh(opCodes, MAT_CAT))) return
    }

    const now = new Date().toISOString()
    // CHIẾM NGUYÊN TỬ quyền hoàn tác (chống 2 lượt undo cùng op — double-click / 2 user — chạy song song
    // → SPLIT cộng `total` về nguồn 2 lần = over-restore). Chỉ lượt set được undone_at (đang NULL) mới chạy;
    // lượt kia khớp 0 dòng → dừng. Nếu guard nghiệp vụ phía dưới fail thì RELEASE (trả undone_at về NULL).
    const { data: claimed } = await supabase.from('PalletOperation')
      .update({ undone_at: now, undone_by: req.user?.sub ?? null, undone_by_name: req.user?.name ?? null, updated_at: now })
      .eq('id', id).is('undone_at', null).select('id')
    if (!claimed?.length) return fail(res, 'Thao tác đang được hoàn tác bởi phiên khác')
    const release = async () => {
      await supabase.from('PalletOperation')
        .update({ undone_at: null, undone_by: null, undone_by_name: null, updated_at: new Date().toISOString() })
        .eq('id', id)
    }
    if (op.type === 'MERGE') {
      // Trả parent + vị trí cũ cho từng pallet con. ST-07 (14/12): bản cũ lấy theo MÃ không lọc trạng thái ⇒
      // pallet con đã XUẤT (hoặc đã sang nhóm khác / đã chuyển ô) bị ghi đè parent + ô cũ, và đổi ô thẳng
      // `location_id` không qua luật chuyển vị trí, không vào Sổ chuyển vị trí. Nay chỉ hoàn tác pallet CÒN
      // trong đúng nhóm đó và còn tồn; trả ô cũ qua cửa chuyển chung (khác kho · luật cất · sức chứa dưới khoá).
      const target = ((op.target_codes ?? []) as string[])[0] ?? null
      const prev: { code: string; parent: string | null; location_id: string | null }[] = op.detail?.prev ?? (op.source_codes as string[]).map((c: string) => ({ code: c, parent: null, location_id: null }))
      const entries = await fetchInWh(prev.map(p => p.code), 'status, cartons_remaining, parent_pallet_code, location_id, material_id')
      const byCode = new Map<string, any>(entries.map(e => [e.pallet_code, e]))
      const live = prev.map(p => ({ p, e: byCode.get(p.code) }))
        .filter(x => x.e && ACTIVE.includes(x.e.status) && Number(x.e.cartons_remaining) > 0 && x.e.parent_pallet_code === target)
      const skipped = prev.length - live.length
      if (!live.length) {
        await release()
        return failCode(res, 409, 'NOTHING_TO_UNDO', 'Không hoàn tác được: các pallet con đã xuất hoặc đã đổi nhóm sau lần dồn này')
      }
      // Trả về nhóm CŨ chỉ khi tem đầu nhóm cũ còn tồn, đứng riêng và cùng ô (như nhánh UNGROUP) — 22/12, gói QA 88: tem đầu nhóm cũ đã vào
      // nhóm khác mà vẫn gắn lại ⇒ nhóm hai tầng. Tem cũ có thể chính là pallet đang được trả về riêng trong cùng lượt này.
      const backBy = new Map(live.map(x => [x.p.code, x.p]))
      const oldParents = new Map<string, any>()
      for (const e of await fetchInWh([...new Set(live.map(x => x.p.parent).filter((c): c is string => !!c))], 'status, cartons_remaining, parent_pallet_code, location_id'))
        if (ACTIVE.includes(e.status) && Number(e.cartons_remaining) > 0) oldParents.set(e.pallet_code, e)
      const parentBack = (p: { parent: string | null; location_id: string | null }, e: any): string | null => {
        const par = p.parent ? oldParents.get(p.parent) : null
        if (!par) return null
        const back = backBy.get(par.pallet_code)
        if (back ? back.parent : par.parent_pallet_code) return null
        return (back?.location_id ?? par.location_id) === (p.location_id ?? e.location_id) ? p.parent : null
      }
      for (const { p, e } of live) {
        await supabase.from('InventoryEntry')
          .update({ parent_pallet_code: parentBack(p, e), update_date: vnDate(), updated_at: now }).eq('id', e.id)
      }
      const byLoc = new Map<string, any[]>()
      for (const { p, e } of live) {
        if (!p.location_id || p.location_id === e.location_id) continue
        byLoc.set(p.location_id, [...(byLoc.get(p.location_id) ?? []), e])
      }
      const stuck: string[] = []
      for (const [locId, group] of byLoc) {
        const mv = await movePalletsChecked(req, group.map(e => e.id), locId, actorUuid(req), now, vnDate())
        if (!mv.ok) { stuck.push(`${group.map(e => e.pallet_code).join(', ')} (${mv.message})`); continue }
        await logPalletMoves({
          moved: group.map(e => ({
            entry_id: e.id, from_location_id: e.location_id ?? null, pallet_code: e.pallet_code,
            material_id: e.material_id ?? null, app_qty: Number(e.cartons_remaining ?? 0),
          })),
          to_location_id: locId,
          actor_id: actorUuid(req), actor_name: req.user?.name ?? null,
          note: `Hoàn tác dồn pallet về tem ${target ?? ''}`,
          where: '/wms/pallet-ops/undo', at: now,
        })
        await logRideAlong(mv.children, locId, { actor_id: actorUuid(req), actor_name: req.user?.name ?? null, where: '/wms/pallet-ops/undo', at: now })
      }
      if (skipped || stuck.length) return ok(res, {
        undone: true, type: op.type, partial: true,
        message: [
          skipped ? `${skipped} pallet con đã xuất / đổi nhóm — giữ nguyên` : '',
          stuck.length ? `Đã gỡ nhóm nhưng chưa trả về ô cũ: ${stuck.join('; ')}` : '',
        ].filter(Boolean).join(' · '),
      })
    } else if (op.type === 'UNGROUP') {
      // G1-01 (14/12, Gemini đo): bản cũ gắn lại tem đầu nhóm cũ theo MÃ, không lọc ⇒ pallet đã XUẤT bị gắn vào nhóm,
      // pallet đã DỒN sang nhóm mới bị giật về nhóm cũ (sót khi vá ST-07 ở nhánh MERGE). Cùng chốt với nhánh MERGE:
      // chỉ gắn lại pallet còn tồn, đang đứng riêng (chưa vào nhóm khác), và tem đầu nhóm cũ còn tồn, đứng riêng, CÙNG Ô
      // (nhóm dồn = chồng vật lý một chỗ; gắn lại hai pallet đã ở hai ô là dựng nhóm ma).
      const prev: { code: string; parent: string | null }[] = op.detail?.prev ?? []
      const parents = [...new Set(prev.map(p => p.parent).filter((c): c is string => !!c))]
      const entries = await fetchInWh([...new Set([...prev.map(p => p.code), ...parents])], 'status, cartons_remaining, parent_pallet_code, location_id')
      // Một mã có thể còn dòng cũ đã xuất bên cạnh dòng đang tồn ⇒ ưu tiên dòng đang tồn
      const byCode = new Map<string, any>()
      for (const e of entries) {
        const cur = byCode.get(e.pallet_code)
        if (!cur || (!ACTIVE.includes(cur.status) && ACTIVE.includes(e.status))) byCode.set(e.pallet_code, e)
      }
      const standing = (e: any) => !!e && ACTIVE.includes(e.status) && Number(e.cartons_remaining) > 0 && !e.parent_pallet_code
      const live = prev.flatMap(p => {
        const e = byCode.get(p.code), par = p.parent ? byCode.get(p.parent) : null
        return standing(e) && standing(par) && par.location_id === e.location_id ? [{ p, e }] : []
      })
      let n = 0
      for (const { p, e } of live) {
        // `.is(parent null)`: người khác vừa dồn pallet này vào nhóm khác giữa lúc đọc và ghi ⇒ không giật về
        const { data: upd } = await supabase.from('InventoryEntry')
          .update({ parent_pallet_code: p.parent, update_date: vnDate(), updated_at: now })
          .eq('id', e.id).is('parent_pallet_code', null).select('id')
        n += (upd ?? []).length
      }
      if (!n) {
        await release()
        return failCode(res, 409, 'NOTHING_TO_UNDO', 'Không hoàn tác được: các pallet đã xuất, đã vào nhóm khác hoặc không còn đứng cùng ô với tem đầu nhóm cũ')
      }
      if (n < prev.length) return ok(res, {
        undone: true, type: op.type, partial: true,
        message: `${prev.length - n} pallet đã xuất / đã vào nhóm khác / đã rời ô của tem đầu nhóm — giữ nguyên`,
      })
    } else if (op.type === 'SPLIT') {
      const childCodes = (op.target_codes ?? []) as string[]
      const srcCode = (op.source_codes ?? [])[0] as string
      const found = await fetchInWh(childCodes, 'origin, parent_pallet_code, cartons_imported, cartons_remaining, cartons_reserved')
      // Guard: pallet con phải còn nguyên (chưa xuất/giữ chỗ/dồn/đổi số lượng) mới hoàn tác được
      const bad = found.find(k => k.origin !== 'SPLIT' || k.parent_pallet_code || Number(k.cartons_remaining) !== Number(k.cartons_imported) || Number(k.cartons_reserved || 0) > 0)
      if (found.length !== childCodes.length) { await release(); return fail(res, 'Không hoàn tác được: pallet con đã bị xuất/xóa.') }
      if (bad) { await release(); return fail(res, `Không hoàn tác được: pallet con "${bad.pallet_code}" đã thay đổi (xuất/giữ chỗ/dồn).`) }
      // 10/12 (rà Gemini ST-06): bản cũ XOÁ con trước rồi mới tìm gốc ⇒ gốc mất / lệch kho là tồn của con biến mất mà vẫn báo
      // "đã hoàn tác"; cộng trả bằng CAS tự tính status đè mất LOOSE_PICKING / QUARANTINE của gốc.
      // Nay: tìm gốc TRƯỚC (không thấy ⇒ không xoá gì) · cộng trả đúng tổng các dòng THỰC SỰ bị xoá · cộng qua RPC khoá dòng
      // outbound_adjust_entry (status qua inventory_entry_status — cùng luật mọi cửa ghi tồn).
      const srcRows = await fetchInWh([srcCode], 'cartons_imported, cartons_remaining')
      const src = srcRows[0]
      if (!src) { await release(); return fail(res, `Không hoàn tác được: không thấy pallet gốc "${srcCode}" trong kho của thao tác.`) }
      const grp = await groupHeadBlock(found.map(k => k.id))
      if (grp.message) { await release(); return failCode(res, 409, 'GROUP_HEAD', `Không hoàn tác được: ${grp.message}`) }
      const { data: deleted, error: delErr } = await supabase.from('InventoryEntry').delete()
        .in('id', found.map(k => k.id)).eq('origin', 'SPLIT').is('parent_pallet_code', null).eq('cartons_reserved', 0)
        .select('id, cartons_remaining')
      if (delErr) {
        await release()
        // 23503: pallet con vừa được quét xuất / cấp vào mẻ giữa lúc kiểm và xoá
        if (delErr.code === '23503') return failCode(res, 409, 'STOCK_CHANGED', 'Không hoàn tác được: pallet con vừa được dùng ở nơi khác (quét xuất, cấp nguyên liệu)')
        return fail(res, delErr.message, 500)
      }
      const deletedIds = new Set(((deleted ?? []) as { id: string }[]).map(d => d.id))
      await detachKidsOf(grp.heads.filter(h => deletedIds.has(h.id)))
      const total = ((deleted ?? []) as { cartons_remaining: number | string }[]).reduce((t, k) => t + Number(k.cartons_remaining), 0)
      if (total > 0) {
        const { data: adj, error: adjErr } = await supabase.rpc('outbound_adjust_entry', {
          p_entry_id: src.id, p_delta_remaining: total, p_delta_reserved: 0, p_now: now,
        })
        if (adjErr || !(adj as { ok?: boolean } | null)?.ok)
          return fail(res, `Pallet con đã xoá nhưng CHƯA cộng trả ${total} về gốc "${srcCode}" — dùng Điều chỉnh tồn để bù (${adjErr?.message ?? 'không thấy gốc'})`, 409)
      }
      if ((deleted ?? []).length !== found.length)
        return ok(res, { undone: true, type: op.type, partial: true, message: `Chỉ hoàn tác được ${(deleted ?? []).length}/${found.length} pallet con — số còn lại vừa có người thao tác.` })
    } else {
      await release()
      return fail(res, 'Loại thao tác không hỗ trợ hoàn tác')
    }

    // undone_at đã set ở bước CHIẾM NGUYÊN TỬ đầu hàm (không cần cập nhật lại).
    return ok(res, { undone: true, type: op.type })
  } catch (e) { return fail(res, (e as Error).message, 500) }
}
