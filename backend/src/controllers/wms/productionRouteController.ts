// MES — LOẠI BỒN · QUY TRÌNH BỒN · GÁN QUY TRÌNH CHO MÃ BTP (29/11/2026 — migration 20261129_mes_tank_routes).
//   • Loại bồn: danh mục tự thêm (Trộn · Đệm · Ủ · Lên men · Sau lên men · Asep …), mỗi bồn chọn một loại.
//   • Quy trình bồn: sơ đồ kéo thả có tên. Kiểm sơ đồ + tính nhánh ở utils/tankRoute (thuần, có test); hàm DB mes_route_save kiểm phần cần
//     đọc DB (loại bồn còn không · bồn ghim đúng loại · mã đang gán có / không có mã dịch) rồi ghi.
//   • Mã BTP: mã dịch kèm theo + các quy trình, một mặc định — hàm DB mes_material_routes_save (một giao dịch).
// Quyền: đọc `production.view`; ghi `production.configure` (cùng quyền với Cài đặt MES).
import { Request, Response } from 'express'
import { db } from '../../lib/supabase'
import { z, zText } from '../../middlewares/validate'
import { ok, fail, failAny } from '../../utils/response'
import { resolveActorName } from '../../utils/actor'
import { categoryAllowed, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { parseRouteGraph, normalizeRoute, routeHasDich, routeStarts, type RouteGraph } from '../../utils/tankRoute'
import { mesFail } from './productionController'
import { fetchAllByIdChunks } from '../../utils/pagination'
import { createMaterial, updateMaterial } from '../masterdata/materialController'
import { nextDichCode } from '../../utils/dichCode'
import type { Json } from '../../types/database'

const nowIso = () => new Date().toISOString()

// ═══ LOẠI BỒN ═════════════════════════════════════════════════════════════════════════════════════════════════
/** Tên người gõ ⇒ mã: bỏ dấu, IN HOA, chỉ chữ / số / gạch dưới (vd "Sau lên men" ⇒ SAU_LEN_MEN). */
export function tankTypeCode(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20)
}

export async function listTankTypes(_req: Request, res: Response) {
  try {
    const [{ data, error }, { data: tanks, error: tErr }] = await Promise.all([
      db.from('production_tank_type').select('code, name, sort_order, is_active').order('sort_order').order('name').limit(200),
      db.from('production_tank').select('tank_type').not('tank_type', 'is', null).limit(1000),   // ≤1000: bồn của mọi kho chế biến (vài chục / kho)
    ])
    if (error) return fail(res, error)
    if (tErr) return fail(res, tErr)
    const used = new Map<string, number>()
    for (const t of tanks ?? []) if (t.tank_type) used.set(t.tank_type, (used.get(t.tank_type) ?? 0) + 1)
    return ok(res, (data ?? []).map(t => ({ ...t, tanks: used.get(t.code) ?? 0 })))
  } catch (e) { return failAny(res, e) }
}

export const zTankTypeCreate = z.object({ name: zText(1, 60), sort_order: z.number().int().min(0).max(9999).optional() })
export async function createTankType(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankTypeCreate>
    const code = tankTypeCode(body.name)
    if (!code) return fail(res, 422, 'TANK_TYPE', 'Tên loại bồn phải có chữ hoặc số')
    const { data: max } = await db.from('production_tank_type').select('sort_order').order('sort_order', { ascending: false }).limit(1)
    const { data, error } = await db.from('production_tank_type').insert({
      code, name: body.name.trim(), sort_order: body.sort_order ?? (Number(max?.[0]?.sort_order ?? 0) + 10), is_active: true,
      updated_by_name: resolveActorName(req), created_at: nowIso(), updated_at: nowIso(),
    }).select('code, name, sort_order, is_active').single()
    if (error) return error.code === '23505' ? fail(res, 409, 'TANK_TYPE_DUP', `Đã có loại bồn "${body.name.trim()}" (mã ${code})`) : fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return failAny(res, e) }
}

export const zTankTypeParams = z.object({ code: z.string().regex(/^[A-Z0-9][A-Z0-9_]{0,19}$/) })
export const zTankTypeUpdate = z.object({ name: zText(1, 60).optional(), sort_order: z.number().int().min(0).max(9999).optional(), is_active: z.boolean().optional() })
export async function updateTankType(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zTankTypeUpdate>
    const code = req.params.code
    if (body.is_active === false) {
      // ngừng dùng một loại đang có bồn / đang nằm trong quy trình ⇒ các chặng đó không còn bồn nào khớp
      const [{ count: nTank }, { data: routes }] = await Promise.all([
        db.from('production_tank').select('id', { count: 'exact', head: true }).eq('tank_type', code).eq('is_active', true),
        db.from('production_route').select('name, graph').eq('is_active', true).limit(500),
      ])
      if (nTank) return fail(res, 409, 'TANK_TYPE_IN_USE', `Còn ${nTank} bồn đang mang loại này — đổi loại của các bồn đó trước`)
      const hit = (routes ?? []).find(r => parseRouteGraph(r.graph)?.nodes.some(n => n.type === code))
      if (hit) return fail(res, 409, 'TANK_TYPE_IN_USE', `Quy trình "${hit.name}" đang dùng loại bồn này — sửa quy trình trước`)
    }
    const { data, error } = await db.from('production_tank_type').update({
      ...(body.name !== undefined ? { name: body.name.trim() } : {}),
      ...(body.sort_order !== undefined ? { sort_order: body.sort_order } : {}),
      ...(body.is_active !== undefined ? { is_active: body.is_active } : {}),
      updated_by_name: resolveActorName(req), updated_at: nowIso(),
    }).eq('code', code).select('code, name, sort_order, is_active')
    if (error) return fail(res, error)
    if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy loại bồn')
    return ok(res, data[0])
  } catch (e) { return failAny(res, e) }
}

// ═══ QUY TRÌNH BỒN ════════════════════════════════════════════════════════════════════════════════════════════
type RouteRow = { id: string; name: string; graph: unknown; note: string | null; is_active: boolean; updated_at: string; updated_by_name: string | null }
/** Tóm tắt một quy trình cho màn hình: có nhánh Dịch không · các ô đầu của từng nhánh (form mở mẻ chọn bồn theo đây) · dãy tên chặng. */
function routeView(r: RouteRow, withGraph: boolean) {
  const g: RouteGraph = parseRouteGraph(r.graph) ?? { nodes: [], edges: [] }
  const start = (part: 'BASE' | 'DICH') => routeStarts(g, part).map(n => ({ node_id: n.id, name: n.name, type: n.type, tank_ids: n.tank_ids }))
  return {
    id: r.id, name: r.name, note: r.note, is_active: r.is_active, updated_at: r.updated_at, updated_by_name: r.updated_by_name,
    has_dich: routeHasDich(g), starts: { BASE: start('BASE'), DICH: start('DICH') },
    steps: g.nodes.filter(n => n.kind === 'tank').length, machines: [...new Set(g.edges.map(e => e.machine).filter((x): x is string => !!x))],
    ...(withGraph ? { graph: g } : {}),
  }
}

export const zRouteListQuery = z.object({ active: z.enum(['1']).optional() })
export const zRouteParams = z.object({ id: zText(1, 64) })
export async function listRoutes(req: Request, res: Response) {
  try {
    const q = req.query as unknown as z.infer<typeof zRouteListQuery>
    let rq = db.from('production_route').select('id, name, graph, note, is_active, updated_at, updated_by_name').order('name').limit(500)
    if (q.active === '1') rq = rq.eq('is_active', true)
    const [{ data, error }, { data: links, error: lErr }] = await Promise.all([
      rq, db.from('production_material_route').select('route_id').limit(1000),   // ≤1000: mã BTP × quy trình (mỗi nhà máy vài chục mã)
    ])
    if (error) return fail(res, error)
    if (lErr) return fail(res, lErr)
    const used = new Map<string, number>()
    for (const l of links ?? []) used.set(l.route_id, (used.get(l.route_id) ?? 0) + 1)
    return ok(res, ((data ?? []) as RouteRow[]).map(r => ({ ...routeView(r, true), materials: used.get(r.id) ?? 0 })))
  } catch (e) { return failAny(res, e) }
}

export const zRoutePut = z.object({
  name: zText(1, 80), note: zText(0, 500).nullable().optional(), is_active: z.boolean().optional(),
  graph: z.object({ nodes: z.array(z.record(z.string(), z.unknown())).max(60), edges: z.array(z.record(z.string(), z.unknown())).max(200) }),
})
async function saveRoute(req: Request, res: Response, id: string | null) {
  const body = req.body as z.infer<typeof zRoutePut>
  const parsed = parseRouteGraph(body.graph)
  if (!parsed) return fail(res, 422, 'MES_ROUTE_INVALID', 'Sơ đồ không đọc được')
  const { graph, errors } = normalizeRoute(parsed)
  // lỗi sơ đồ: trả kèm danh sách ô sai để màn kéo thả tô đỏ đúng ô
  if (errors.length) return res.status(422).json({ success: false, error: { code: 'MES_ROUTE_INVALID', message: errors.map(e => e.message).join(' · '), details: errors } })
  const { data, error } = await db.rpc('mes_route_save', { p: {
    ...(id ? { id } : {}), name: body.name, graph: graph as unknown as Json, note: body.note ?? null,
    ...(body.is_active !== undefined ? { is_active: body.is_active } : {}), actor_name: resolveActorName(req),
  } })
  if (error) return mesFail(res, error)
  return ok(res, routeView(data as unknown as RouteRow, true), id ? 200 : 201)
}
export async function createRoute(req: Request, res: Response) { try { return await saveRoute(req, res, null) } catch (e) { return failAny(res, e) } }
export async function putRoute(req: Request, res: Response) { try { return await saveRoute(req, res, req.params.id) } catch (e) { return failAny(res, e) } }

export async function deleteRoute(req: Request, res: Response) {
  try {
    const id = req.params.id
    const [{ count: nMat }, { count: nBatch }] = await Promise.all([
      db.from('production_material_route').select('route_id', { count: 'exact', head: true }).eq('route_id', id),
      db.from('production_batch').select('id', { count: 'exact', head: true }).eq('route_id', id),
    ])
    if (nMat) return fail(res, 409, 'MES_ROUTE_IN_USE', `Quy trình đang gán cho ${nMat} mã bán thành phẩm — gỡ khỏi các mã rồi mới xoá`)
    if (nBatch) return fail(res, 409, 'MES_ROUTE_IN_USE', 'Đã có mẻ mở theo quy trình này — không xoá được; tắt "Đang dùng" để ngừng dùng')
    const { data, error } = await db.from('production_route').delete().eq('id', id).select('id')
    if (error) return error.code === '23503' ? fail(res, 409, 'MES_ROUTE_IN_USE', 'Quy trình đang được dùng — không xoá được') : fail(res, error)
    if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy trình')
    return ok(res, { id })
  } catch (e) { return failAny(res, e) }
}

// ═══ MÃ BTP ⇄ QUY TRÌNH + MÃ DỊCH CON (30/11: mã dịch = mã con của mã BTP, khai ở Mã hàng) ═══════════════════════════════════
type BtpRow = { id: string; material_code: string; short_name: string | null; base_unit: string | null; category: string | null; is_active: boolean | null
  dich_parent_id: string | null; dich_default: boolean; dich_required: boolean; liters_per_kg: number | null; tank_hold_hours: number | null }
const BTP_COLS = 'id, material_code, short_name, base_unit, category, is_active, dich_parent_id, dich_default, dich_required, liters_per_kg, tank_hold_hours'
const dichView = (c: BtpRow) => ({ id: c.id, material_code: c.material_code, short_name: c.short_name, base_unit: c.base_unit, is_default: c.dich_default,
  is_active: c.is_active !== false, liters_per_kg: c.liters_per_kg, tank_hold_hours: c.tank_hold_hours })
async function btpRoutesOf(ids: string[]) {
  const links: { material_id: string; route_id: string; is_default: boolean }[] = []
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await db.from('production_material_route').select('material_id, route_id, is_default').in('material_id', ids.slice(i, i + 300)).limit(1000)
    if (error) throw error
    links.push(...(data ?? []))
  }
  return links
}

// GET /wms/production/btp-routes — mọi mã BTP kèm các mã dịch con + quy trình đã khai (tab "Quy trình theo mã" của Cài đặt MES)
export async function listBtpRoutes(req: Request, res: Response) {
  try {
    const { data: mats, error } = await db.from('Material').select(BTP_COLS)
      .eq('is_semi_finished', true).order('material_code').limit(1000)   // ≤1000: mã BTP + mã dịch của nhà máy (vài chục – vài trăm)
    if (error) return fail(res, error)
    // 16/12 (rà Gemini): cắt phạm vi Loại kho như danh sách công thức và cửa ghi
    const rows = ((mats ?? []) as BtpRow[]).filter(m => categoryAllowed(req, m.category))
    const btps = rows.filter(m => !m.dich_parent_id)
    const links = await btpRoutesOf(btps.map(m => m.id))
    return ok(res, btps.map(m => ({
      material_id: m.id, material_code: m.material_code, short_name: m.short_name, base_unit: m.base_unit, is_active: m.is_active !== false,
      liters_per_kg: m.liters_per_kg, tank_hold_hours: m.tank_hold_hours, dich_required: m.dich_required,
      dich_codes: rows.filter(c => c.dich_parent_id === m.id).map(dichView),
      routes: links.filter(l => l.material_id === m.id).map(l => ({ route_id: l.route_id, is_default: l.is_default })),
    })))
  } catch (e) { return failAny(res, e) }
}

// GET /wms/production/btp-routes/:materialId — form mở mẻ. Mã BTP: quy trình của mã + các mã dịch con. Mã DỊCH: mã BTP cha + các quy trình
// CÓ NHÁNH DỊCH của mã cha (mẻ dịch đi theo nhánh Dịch). Kèm quy đổi lít · hạn lưu của mã để form điền sẵn.
export async function getBtpRoutes(req: Request, res: Response) {
  try {
    const { data: m0, error } = await db.from('Material').select(BTP_COLS).eq('id', req.params.materialId).maybeSingle()
    if (error) return fail(res, error)
    const m = m0 as BtpRow | null
    if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã hàng')
    if (!categoryAllowed(req, m.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    const ownerId = m.dich_parent_id ?? m.id
    const links = await btpRoutesOf([ownerId])
    const rIds = links.map(l => l.route_id)
    const [{ data: routes, error: rErr }, { data: fam, error: cErr }] = await Promise.all([
      rIds.length ? db.from('production_route').select('id, name, graph, note, is_active, updated_at, updated_by_name').in('id', rIds.slice(0, 300)).limit(300)
        : Promise.resolve({ data: [] as RouteRow[], error: null }),
      m.dich_parent_id ? db.from('Material').select(BTP_COLS).eq('id', m.dich_parent_id).limit(1)
        : db.from('Material').select(BTP_COLS).eq('dich_parent_id', m.id).order('material_code').limit(50),
    ])
    if (rErr) return fail(res, rErr)
    if (cErr) return fail(res, cErr)
    const kin = (fam ?? []) as BtpRow[]
    const defId = links.find(l => l.is_default)?.route_id
    const views = ((routes ?? []) as RouteRow[]).map(r => ({ ...routeView(r, false), is_default: r.id === defId }))
      .filter(r => !m.dich_parent_id || r.has_dich)
      .sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name, 'vi'))
    return ok(res, {
      material_id: m.id, kind: m.dich_parent_id ? 'DICH' : 'BTP', base_unit: m.base_unit, liters_per_kg: m.liters_per_kg, tank_hold_hours: m.tank_hold_hours,
      dich_required: !m.dich_parent_id && m.dich_required,
      parent: m.dich_parent_id && kin[0] ? { id: kin[0].id, material_code: kin[0].material_code, short_name: kin[0].short_name } : null,
      dich_codes: m.dich_parent_id ? [] : kin.filter(c => c.is_active !== false).map(dichView),
      /** mã cha có khai quy trình nhưng không quy trình nào có nhánh Dịch ⇒ mẻ dịch chưa mở được (form báo ngay) */
      parent_routes: m.dich_parent_id ? rIds.length : 0,
      routes: views,
    })
  } catch (e) { return failAny(res, e) }
}

export const zBtpRoutesPut = z.object({
  routes: z.array(z.object({ route_id: zText(1, 64), is_default: z.boolean() })).max(30),
})
export async function putBtpRoutes(req: Request, res: Response) {
  try {
    const body = req.body as z.infer<typeof zBtpRoutesPut>
    const { data: m, error } = await db.from('Material').select('id, category').eq('id', req.params.materialId).maybeSingle()
    if (error) return fail(res, error)
    if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã hàng')
    if (!categoryAllowed(req, m.category)) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    const { data, error: sErr } = await db.rpc('mes_material_routes_save', { p: { material_id: m.id, routes: body.routes, actor_name: resolveActorName(req) } })
    if (sErr) return mesFail(res, sErr)
    return ok(res, data)
  } catch (e) { return failAny(res, e) }
}

// ═══ MÃ DỊCH · QUY ĐỔI LÍT · "MÃ YÊU CẦU MẺ DỊCH" — cửa ghi của Sản xuất (30/11, quyền production.manage_dich) ════════════════════════
// User: "chức năng ở MES này thì có admin và Phó phòng QA, Trưởng phòng QA làm được thôi" ⇒ người khai không cần quyền Mã hàng.
// Ba cửa dưới đây chỉ DỰNG thân yêu cầu rồi gọi lại đúng createMaterial / updateMaterial của Mã hàng — một bộ luật cho mọi cửa ghi mã.
type MesMat = { id: string; material_code: string; category: string | null; product_type: string | null; base_unit: string | null; storage_category: string | null
  manufacturer_id: string | null; is_semi_finished: boolean | null; dich_parent_id: string | null }
async function mesMat(id: string): Promise<MesMat | null> {
  const { data, error } = await db.from('Material').select('id, material_code, category, product_type, base_unit, storage_category, manufacturer_id, is_semi_finished, dich_parent_id').eq('id', id).maybeSingle()
  if (error) throw error
  return data as MesMat | null
}
const zRatio = z.number().positive().max(100).nullable().optional()
export const zBtpParams = z.object({ materialId: zText(1, 64) })
export const zDichCodeParams = z.object({ id: zText(1, 64) })

// POST /wms/production/btp/:materialId/dich-codes — thêm một mã dịch cho mã BTP (loại hàng · đơn vị · nhà sản xuất chép theo mã BTP)
// 30/11 (user: "mã dịch mới là mã dùng mã của BTP và thêm ký tự .1, .2"): không gửi material_code ⇒ server tự đặt <mã BTP>.<số kế tiếp>.
export const zDichCodeCreate = z.object({ material_code: zText(1, 40).optional(), name: zText(1, 200), liters_per_kg: zRatio })
   // mã tính KG thiếu quy đổi ⇒ createMaterial trả 400 (BTP_RATIO_MSG)
export async function createDichCode(req: Request, res: Response) {
  try {
    const p = await mesMat(req.params.materialId)
    if (!p) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã bán thành phẩm')
    if (!p.is_semi_finished || p.dich_parent_id) return fail(res, 422, 'MES_KIND', 'Mã dịch chỉ thêm được vào một mã BÁN THÀNH PHẨM (không phải mã dịch khác)')
    const b = req.body as z.infer<typeof zDichCodeCreate>
    let code = b.material_code?.trim().toUpperCase()
    if (!code) {
      const { data: sib, error: sErr } = await db.from('Material').select('material_code').like('material_code', `${p.material_code.replace(/[%_\\]/g, m => `\\${m}`)}.%`).limit(1000)   // ≤1000: mã dịch của MỘT mã BTP
      if (sErr) return fail(res, sErr)
      code = nextDichCode(p.material_code, (sib ?? []).map(x => x.material_code))
    }
    req.body = { material_code: code, material_description: b.name.trim(), category: p.category ?? undefined, product_type: p.product_type ?? undefined,
      base_unit: p.base_unit ?? undefined, storage_category: p.storage_category ?? undefined, manufacturer_id: p.manufacturer_id ?? undefined,
      is_semi_finished: true, dich_parent_id: p.id, ...(b.liters_per_kg != null ? { liters_per_kg: b.liters_per_kg } : {}) }
    return await createMaterial(req, res)
  } catch (e) { return failAny(res, e) }
}

// PUT /wms/production/dich-codes/:id — sửa tên · quy đổi lít của một mã dịch, hoặc đặt nó làm mã dịch mặc định
export const zDichCodeUpdate = z.object({ name: zText(1, 200).optional(), liters_per_kg: zRatio, dich_default: z.literal(true).optional() })
export async function updateDichCode(req: Request, res: Response) {
  try {
    const m = await mesMat(req.params.id)
    if (!m || !m.dich_parent_id) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã dịch')
    const b = req.body as z.infer<typeof zDichCodeUpdate>
    req.body = { ...(b.name !== undefined ? { material_description: b.name.trim() } : {}), ...(b.liters_per_kg !== undefined ? { liters_per_kg: b.liters_per_kg } : {}),
      ...(b.dich_default ? { dich_default: true } : {}) }
    return await updateMaterial(req, res)
  } catch (e) { return failAny(res, e) }
}

// PUT /wms/production/btp-ratio — MỘT mức "1 KG = ? L" cho nhiều mã bán thành phẩm / mã dịch đã chọn ở màn Mã hàng (31/12, user: "k sửa hàng loạt đc à").
// Lựa chọn có lẫn mã khác thì bỏ qua và báo số: mã không phải bán thành phẩm, mã tính lít sẵn. Một mã ngoài phạm vi loại hàng ⇒ không ghi mã nào.
export const zBtpRatio = z.object({ material_ids: z.array(zText(1, 64)).min(1).max(1000), liters_per_kg: z.number().positive().max(100) })
export async function putBtpRatio(req: Request, res: Response) {
  try {
    const b = req.body as z.infer<typeof zBtpRatio>
    const ids = [...new Set(b.material_ids)]
    const mats = await fetchAllByIdChunks(ids, c => db.from('Material').select('id, category, base_unit, is_semi_finished').in('id', c).order('id')) as Pick<MesMat, 'id' | 'category' | 'base_unit' | 'is_semi_finished'>[]
    const btp = mats.filter(m => m.is_semi_finished && String(m.base_unit ?? '').trim().toUpperCase() !== 'L')
    if (btp.some(m => !categoryAllowed(req, m.category))) return fail(res, 403, 'FORBIDDEN', CATEGORY_FORBIDDEN_MSG)
    let updated = 0
    for (let i = 0; i < btp.length; i += 300) {
      // điều kiện cờ BTP nằm trong lệnh ghi: mã vừa bị gỡ cờ giữa chừng thì không nhận quy đổi
      const { data, error } = await db.from('Material').update({ liters_per_kg: Math.round(b.liters_per_kg * 10000) / 10000, updated_at: nowIso(), updated_by: resolveActorName(req) })
        .in('id', btp.slice(i, i + 300).map(m => m.id)).eq('is_semi_finished', true).select('id')
      if (error) return fail(res, error)
      updated += data?.length ?? 0
    }
    return ok(res, { updated, skipped: ids.length - updated })
  } catch (e) { return failAny(res, e) }
}

// PUT /wms/production/btp/:materialId/mes — quy đổi "1 KG = ? L" và cờ "mã yêu cầu mẻ dịch" của mã BTP
export const zBtpMes = z.object({ liters_per_kg: zRatio, dich_required: z.boolean().optional() })
export async function putBtpMes(req: Request, res: Response) {
  try {
    const m = await mesMat(req.params.materialId)
    if (!m) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy mã bán thành phẩm')
    if (!m.is_semi_finished || m.dich_parent_id) return fail(res, 422, 'MES_KIND', 'Chỉ khai cho mã BÁN THÀNH PHẨM (mã dịch sửa ở khối "Mã dịch")')
    const b = req.body as z.infer<typeof zBtpMes>
    req.params.id = m.id
    req.body = { ...(b.liters_per_kg !== undefined ? { liters_per_kg: b.liters_per_kg } : {}), ...(b.dich_required !== undefined ? { dich_required: b.dich_required } : {}) }
    return await updateMaterial(req, res)
  } catch (e) { return failAny(res, e) }
}
