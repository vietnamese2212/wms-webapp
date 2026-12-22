import { isInboundWeigh } from '../../utils/weighDirection'
import { Request, Response } from 'express'
import { maskServerMessage } from '../../utils/response'
import { isDay } from '../../utils/dates'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { fetchAllRowsParallel, fetchAllByIdChunks, isRangeNotSatisfiable } from '../../utils/pagination'
import { parseListParam } from '../../utils/httpQuery'
import { normalizePlate } from '../../utils/plate'

// ─── Phiếu cân trạm cân 100T (PM Cân Kinh Bắc) ────────────────────────────────
// Agent LAN đọc Access TVTDB.mdb (bảng WeightForm) → POST lô phiếu lên đây (ApiKey
// scope weigh:write). Upsert theo (station_code, source_id) — agent gửi lại vô hại.
// Auto-khớp chuyến XUẤT theo biển số chuẩn hóa + ngày (duy nhất mới gắn, mơ hồ để tay).

const now = () => new Date().toISOString()

function ok(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ success: true, data })
}
function fail(res: Response, message: string, status = 500, code = 'ERROR') {
  // 5xx KHÔNG trả nguyên văn message (lộ tên bảng/cột PostgREST) — xem utils/response.ts
  return res.status(status).json({ success: false, error: { code, message: maskServerMessage(message, status, res) } })
}

// Biển số về dạng khớp ("29K-06037" → "29K06037") — dùng CHUNG helper của app (utils/plate),
// trước đây chép lại luật ngay tại đây nên có 2 bản rời nhau.
// LƯU Ý: chỉ dùng cho cột `license_plate_norm`; cột `license_plate` GIỮ NGUYÊN VĂN phiếu cân giấy.
export const normPlate = normalizePlate

// PM cân lưu giờ dạng "HH:mm:ss-dd/MM/yyyy" (WChar) → ISO UTC (giờ VN +07:00)
function parseKbTime(s: string | null | undefined): string | null {
  const m = String(s ?? '').trim().match(/^(\d{2}):(\d{2}):(\d{2})-(\d{2})\/(\d{2})\/(\d{4})$/)
  // Ngày giờ không có thật (31/02, 25:00) ⇒ coi như trống: một phiếu gõ sai không được làm hỏng cả lô 500 phiếu của trạm cân
  if (!m || !isDay(`${m[6]}-${m[5]}-${m[4]}`)) return null
  const d = new Date(`${m[6]}-${m[5]}-${m[4]}T${m[1]}:${m[2]}:${m[3]}+07:00`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
// GDate "dd/MM/yyyy" → "yyyy-MM-dd"
function parseKbDate(s: string | null | undefined): string | null {
  const m = String(s ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  const day = m ? `${m[3]}-${m[2]}-${m[1]}` : null
  return day && isDay(day) ? day : null
}
function numOrNull(v: unknown): number | null {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// Payload agent gửi = cột GỐC của WeightForm (agent không map gì — BE là nơi hiểu schema cân)
interface KbTicket {
  id?: number; OrderNum?: string; GDate?: string
  TruckNum?: string; TransCompany?: string; GoodsName?: string
  GrossWeight?: number; TareWeight?: number; NetWeight?: number
  GrossTime?: string; TareTime?: string; GInTime?: string; GOutTime?: string
  ImExType?: string; InOut?: number
}

// POST /api/integration/v1/weigh/tickets  { station_code?, warehouse_id?, tickets: KbTicket[] }
export async function ingestWeighTickets(req: Request, res: Response) {
  try {
    const { station_code, warehouse_id, tickets } =
      req.body as { station_code?: string; warehouse_id?: string; tickets?: KbTicket[] }
    // MÃ TRẠM BẮT BUỘC — mỗi trạm cân khai mã RIÊNG (agent có sẵn tham số StationCode).
    // KHÔNG có mã mặc định: source_id của phần mềm cân là autonumber đếm từ 1 ở MỖI trạm, nên
    // hai trạm mang cùng mã sẽ ĐÈ phiếu của nhau qua khóa upsert (station_code, source_id).
    const station = String(station_code ?? '').trim().toUpperCase()
    if (!station || station.length > 20)
      return fail(res, 'Thiếu station_code — mỗi trạm cân phải khai mã riêng (tối đa 20 ký tự)', 400, 'VALIDATION_ERROR')
    if (!Array.isArray(tickets)) return fail(res, 'tickets phải là mảng', 400, 'VALIDATION_ERROR')
    if (tickets.length === 0) return ok(res, { upserted: 0, matched: 0 })
    if (tickets.length > 500) return fail(res, 'Tối đa 500 phiếu/lần', 400, 'VALIDATION_ERROR')

    // Kho của trạm cân (config agent) — validate để bắt lỗi cấu hình ngay, không lưu id rác
    const whId = String(warehouse_id ?? '').trim() || null
    if (whId) {
      const { data: wh } = await supabase.from('Warehouse').select('id').eq('id', whId).maybeSingle()
      if (!wh) return fail(res, `warehouse_id không tồn tại: ${whId}`, 400, 'VALIDATION_ERROR')
      // Lưới bắt "cài agent trạm mới mà QUÊN đổi mã trạm": mã này đang mang phiếu của KHO KHÁC ⇒
      // ghi tiếp là đè chồng dữ liệu 2 trạm. Chặn ngay, nêu rõ phải đặt mã khác.
      const { data: other } = await supabase.from('WeighTicket')
        .select('warehouse_id').eq('station_code', station).not('warehouse_id', 'is', null)
        .neq('warehouse_id', whId).limit(1).maybeSingle()
      if (other) return fail(res,
        `Mã trạm ${station} đang dùng cho kho khác — đặt mã trạm RIÊNG cho trạm này (StationCode trong agent)`,
        409, 'STATION_CODE_CONFLICT')
    } else {
      // Không khai kho mà dùng mã trạm ĐÃ GẮN kho (22/12): trước đây bỏ qua phép kiểm ⇒ đè phiếu của trạm đó (source_id mỗi trạm đếm từ 1)
      const { data: owned } = await supabase.from('WeighTicket').select('id').eq('station_code', station).not('warehouse_id', 'is', null).limit(1).maybeSingle()
      if (owned) return fail(res, `Mã trạm ${station} đã gắn với một kho — khai warehouse_id của trạm trong agent, hoặc đặt mã trạm riêng`, 409, 'STATION_CODE_CONFLICT')
    }

    const t = now()
    const rows = tickets
      .filter(k => Number.isFinite(Number(k?.id)))
      .map(k => {
        const net = numOrNull(k.NetWeight)
        const tareAt = parseKbTime(k.TareTime), grossAt = parseKbTime(k.GrossTime)
        // giờ cân LẦN 1 = GInTime; thiếu thì lấy mốc cân sớm nhất (bì hoặc tổng) — dùng để sort list
        const firstWeigh = [tareAt, grossAt].filter((v): v is string => !!v).sort()[0] ?? null
        return {
          id: randomUUID() as string,   // chỉ dùng khi INSERT — dòng đã có sẽ được đắp id cũ bên dưới
          station_code: station,
          source_id: Number(k.id),
          ticket_no: String(k.OrderNum ?? '').trim() || null,
          weigh_date: parseKbDate(k.GDate),
          license_plate: String(k.TruckNum ?? '').trim() || null,
          license_plate_norm: normPlate(k.TruckNum),
          direction: String(k.ImExType ?? '').trim() || null,
          goods_name: String(k.GoodsName ?? '').trim() || null,
          trans_company: String(k.TransCompany ?? '').trim() || null,
          tare_kg: numOrNull(k.TareWeight),
          tare_at: tareAt,
          gross_kg: numOrNull(k.GrossWeight),
          gross_at: grossAt,
          net_kg: net,
          in_time: parseKbTime(k.GInTime) ?? firstWeigh,
          out_time: parseKbTime(k.GOutTime),
          is_complete: (net ?? 0) > 0,
          raw: k as unknown,
          updated_at: t,
          // chỉ đưa key khi agent có khai kho — chưa apply migration warehouse_id vẫn ingest được
          ...(whId ? { warehouse_id: whId } : {}),
        }
      })
    if (rows.length === 0) return fail(res, 'Không có phiếu hợp lệ (thiếu id)', 400, 'VALIDATION_ERROR')

    // Upsert giữ id + gdo_id cũ: lấy các dòng đã có trước, đắp id cũ vào payload
    const srcIds = rows.map(r => r.source_id)
    const existing: { id: string; source_id: number; gdo_id: string | null; matched_by: string | null; warehouse_id: string | null }[] = []
    for (let i = 0; i < srcIds.length; i += 300) {
      const { data } = await supabase.from('WeighTicket')
        .select('id, source_id, gdo_id, matched_by, warehouse_id')
        .eq('station_code', station).in('source_id', srcIds.slice(i, i + 300))
      existing.push(...((data ?? []) as typeof existing))
    }
    const oldMap = new Map(existing.map(e => [e.source_id, e]))
    for (const r of rows) {
      const old = oldMap.get(r.source_id)
      if (old) r.id = old.id
    }

    const { error } = await supabase.from('WeighTicket')
      .upsert(rows, { onConflict: 'station_code,source_id' })
    if (error) {
      if (/relation .*WeighTicket.* does not exist/i.test(error.message))
        return fail(res, 'Chưa apply migration 20260716_weigh_tickets', 503, 'NOT_READY')
      return fail(res, `Lỗi lưu phiếu cân: ${error.message}`, 500, 'DB_ERROR')
    }

    // Auto-khớp chuyến XUẤT: phiếu hoàn tất + chưa gắn + có biển số → GDO cùng ngày,
    // biển số chuẩn hóa khớp, DUY NHẤT 1 chuyến mới gắn (mơ hồ để khớp tay trên UI).
    // OUT-12 (15/12): phiếu "Cân Nhập" không phải của chuyến xuất; phiếu trạm kho A không ghép vào chuyến kho B (cùng luật với
    // cửa gắn tay `matchWeighTicket`) — xe sáng chở hàng vào kho này, chiều bốc ở kho kia là chuyện hằng ngày.
    let matched = 0
    const candidates = rows.filter(r => r.is_complete && r.license_plate_norm && r.weigh_date && !isInboundWeigh(r.direction)
      && !(oldMap.get(r.source_id)?.gdo_id))
    const dates = [...new Set(candidates.map(r => r.weigh_date))] as string[]
    for (const d of dates) {
      // Phân trang đủ MỌI chuyến trong ngày (cap-1000): cắt cụt → khớp NHẦM khi biển trùng
      const gdos = await fetchAllRowsParallel(() => supabase.from('GroupDeliveryOrder')
        .select('id, license_plate, warehouse_id').eq('delivery_date', d)
        .not('license_plate', 'is', null).neq('status', 'CANCELLED').order('id'))
      const byPlate = new Map<string, { id: string; warehouse_id: string | null }[]>()
      for (const g of gdos as { id: string; license_plate: string | null; warehouse_id: string | null }[]) {
        const p = normPlate(g.license_plate)
        if (!p) continue
        byPlate.set(p, [...(byPlate.get(p) ?? []), g])
      }
      for (const r of candidates.filter(c => c.weigh_date === d)) {
        const wh = whId ?? oldMap.get(r.source_id)?.warehouse_id ?? null
        const hits = (byPlate.get(r.license_plate_norm as string) ?? []).filter(g => !wh || !g.warehouse_id || g.warehouse_id === wh)
        if (hits.length === 1) {
          const { error: mErr } = await supabase.from('WeighTicket')
            .update({ gdo_id: hits[0].id, matched_at: t, matched_by: 'auto', updated_at: t })
            .eq('station_code', station).eq('source_id', r.source_id).is('gdo_id', null)
          if (!mErr) matched++
        }
      }
    }
    return ok(res, { upserted: rows.length, matched })
  } catch (e) { return fail(res, String(e)) }
}

// Đắp ước tính KL HÀNG (kg) của chuyến đã gắn vào từng phiếu — đối chiếu với net_kg cân thực
// (RPC gdo_weight_estimates, migration 20260801_weigh_gate: Σ SL÷đv/thùng×Material.weight_kg).
// 1 lời gọi POST-body cho cả trang (không dính trần URL); RPC chưa apply → trả nguyên trạng.
type WeightEst = { gdo_id: string; kg_planned: number | null; kg_actual: number | null; items_total: number; items_missing: number }
async function attachWeightEstimates<T extends { gdo_id?: string | null }>(rows: T[]): Promise<T[]> {
  const ids = [...new Set(rows.map(r => r.gdo_id).filter((v): v is string => !!v))]
  if (!ids.length) return rows
  const { data } = await supabase.rpc('gdo_weight_estimates', { p_gdo_ids: ids })
  const ests = (Array.isArray(data) ? data : []) as WeightEst[]
  const map = new Map(ests.map(e => [e.gdo_id, e]))
  return rows.map(r => {
    const e = r.gdo_id ? map.get(r.gdo_id) : undefined
    return e
      ? { ...r, est_kg_planned: e.kg_planned, est_kg_actual: e.kg_actual, est_items_missing: e.items_missing, est_items_total: e.items_total }
      : r
  })
}

// ─── API cho trang Phiếu cân (WMS UI) ─────────────────────────────────────────

// GET /wms/weigh-tickets?from_date&to_date&q&direction&match_state&warehouse_ids&page&limit
export async function listWeighTickets(req: Request, res: Response) {
  try {
    const { from_date, to_date, q, direction, match_state, warehouse_ids, page = '1', limit = '500' } = req.query
    const pageNum = Math.max(1, parseInt(String(page), 10) || 1)
    const limitNum = Math.min(1000, Math.max(1, parseInt(String(limit), 10) || 500))
    // 2 ô SummaryBand ("Đã cân xong" / "Đã gắn chuyến") phải đếm trên TOÀN BỘ bộ lọc — đếm ở FE
    // trên `rows` là đếm trang đang xem, đứng cạnh ô "Tổng" (toàn bộ) thành hai con số đá nhau.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const countQ = (): any => supabase.from('WeighTicket').select('id', { count: 'exact', head: true })
    let query = supabase.from('WeighTicket')
      .select('*', { count: 'exact' })
      // sort theo GIỜ CÂN LẦN 1 (in_time = GInTime, fallback mốc cân sớm nhất) — user chốt 16/07
      .order('in_time', { ascending: false, nullsFirst: false })
      .order('source_id', { ascending: false })
      .range((pageNum - 1) * limitNum, pageNum * limitNum - 1)
    let qDone = countQ().eq('is_complete', true)
    let qMatch = countQ().not('gdo_id', 'is', null)
    // Scope kho từ JWT (null-inclusive: phiếu chưa gắn kho vẫn hiện) + filter Kho user chọn
    const scopeWhIds = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : []
    const requested = parseListParam(warehouse_ids) ?? []
    const effective = scopeWhIds.length > 0
      ? (requested.length > 0 ? requested.filter(id => scopeWhIds.includes(id)) : scopeWhIds)
      : requested
    if (requested.length > 0 && effective.length === 0)
      return ok(res, { rows: [], total: 0, done: 0, matched: 0, page: pageNum, limit: limitNum })  // chọn kho ngoài scope

    // MỘT RPC cho cả trang: rows (đã đắp tên kho + group_code chuyến) + total + done + matched
    // (migration 20260729). Đường cũ = 5 request (trang + 2 câu đếm + nạp Kho + nạp GDO) — mỗi
    // request chiếm 1 khe pool ~10 khe của PostgREST. Filter trong RPC mirror applyFilters dưới
    // (kể cả null-inclusive khi lọc theo scope). Fallback đường cũ khi RPC chưa apply.
    {
      const nq0 = q ? String(q).trim().replace(/[%_,()]/g, ' ').trim() : ''
      const { data: rp, error: rpErr } = await supabase.rpc('weigh_tickets_page', {
        p_wh_ids:   effective.length > 0 ? effective : null,
        p_null_ok:  requested.length === 0,          // scope-mode: phiếu chưa gắn kho vẫn hiện
        p_from:      from_date ? String(from_date) : null,
        p_to:        to_date ? String(to_date) : null,
        p_direction: direction ? String(direction) : null,
        p_match:     match_state ? String(match_state) : null,
        p_q:         nq0 || null,
        p_plate:     nq0 ? normPlate(nq0) : null,
        p_offset:    (pageNum - 1) * limitNum,
        p_limit:     limitNum,
      })
      if (!rpErr && rp) {
        const d = rp as { rows?: { gdo_id?: string | null }[]; total?: number; done?: number; matched?: number }
        return ok(res, {
          rows: await attachWeightEstimates(d.rows ?? []), total: d.total ?? 0,
          done: d.done ?? 0, matched: d.matched ?? 0,
          page: pageNum, limit: limitNum,
        })
      }
    }

    // ── Nhánh dự phòng cửa sổ triển khai (RPC chưa apply) — đường cũ nguyên vẹn ──
    // Cùng 1 mệnh đề lọc cho trang và 2 ô đếm — lệch nhau là số trong band không khớp bảng
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const applyFilters = (qq: any): any => {
      if (requested.length > 0) qq = qq.in('warehouse_id', effective)
      else if (effective.length > 0)
        qq = qq.or(`warehouse_id.in.(${effective.join(',')}),warehouse_id.is.null`)
      if (from_date) qq = qq.gte('weigh_date', String(from_date))
      if (to_date)   qq = qq.lte('weigh_date', String(to_date))
      if (direction) qq = qq.eq('direction', String(direction))
      if (match_state === 'matched')   qq = qq.not('gdo_id', 'is', null)
      if (match_state === 'unmatched') qq = qq.is('gdo_id', null)
      if (match_state === 'pending')   qq = qq.eq('is_complete', false)
      if (q) {
        const nq = String(q).trim().replace(/[%_,()]/g, ' ').trim()
        if (nq) {
          const pl = normPlate(nq) ?? nq
          qq = qq.or(`license_plate_norm.ilike.%${pl}%,ticket_no.ilike.%${nq}%,goods_name.ilike.%${nq}%`)
        }
      }
      return qq
    }
    query = applyFilters(query); qDone = applyFilters(qDone); qMatch = applyFilters(qMatch)
    const [{ data, count, error }, doneRes, matchRes] = await Promise.all([query, qDone, qMatch])
    if (error) {
      if (/relation .*WeighTicket.* does not exist/i.test(error.message))
        return fail(res, 'Chưa apply migration 20260716_weigh_tickets', 503, 'NOT_READY')
      if (/warehouse_id/.test(error.message))
        return fail(res, 'Chưa apply migration 20260716_weigh_ticket_warehouse', 503, 'NOT_READY')
      // Trang vượt phạm vi = TRANG RỖNG, không phải lỗi hệ thống (PostgREST trả 416 khi offset ≥
      // tổng dòng). Rất dễ gặp: đang ở trang cuối rồi gõ tìm cho kết quả co lại, hoặc số trang đã
      // được nhớ theo user từ lần trước. Xem `isRangeNotSatisfiable`.
      // Đếm tổng CHỈ chạy ở nhánh này (query chính đã mang `count:'exact'`) — thêm 1 câu đếm
      // luôn chạy là tự làm nặng đường nóng dưới tải ghi.
      if (isRangeNotSatisfiable(error)) {
        const { count: totCount } = await applyFilters(countQ())
        return ok(res, {
          rows: [], total: totCount ?? 0,
          done: doneRes.count ?? 0, matched: matchRes.count ?? 0,
          page: pageNum, limit: limitNum,
        })
      }
      return fail(res, error.message, 500, 'DB_ERROR')
    }
    // Đính group_code của chuyến đã gắn + tên kho (soft link — join tay, ids ít)
    const rows = (data ?? []) as { gdo_id: string | null; warehouse_id?: string | null }[]
    const whIds = [...new Set(rows.map(r => r.warehouse_id).filter((v): v is string => !!v))]
    const whMap = new Map<string, string>()
    if (whIds.length > 0) {
      const { data: whs } = await supabase.from('Warehouse').select('id, name').in('id', whIds.slice(0, 300))
      for (const w of (whs ?? []) as { id: string; name: string }[]) whMap.set(w.id, w.name)
    }
    const gdoIds = [...new Set(rows.map(r => r.gdo_id).filter((v): v is string => !!v))]
    const gdoMap = new Map<string, { group_code: string | null; status: string | null }>()
    for (let i = 0; i < gdoIds.length; i += 300) {
      const { data: gs } = await supabase.from('GroupDeliveryOrder')
        .select('id, group_code, status').in('id', gdoIds.slice(i, i + 300))
      for (const g of (gs ?? []) as { id: string; group_code: string | null; status: string | null }[])
        gdoMap.set(g.id, { group_code: g.group_code, status: g.status })
    }
    const out = await attachWeightEstimates(rows.map(r => ({
      ...r,
      warehouse_name: r.warehouse_id ? (whMap.get(r.warehouse_id) ?? null) : null,
      gdo_group_code: r.gdo_id ? (gdoMap.get(r.gdo_id)?.group_code ?? null) : null,
      gdo_status:     r.gdo_id ? (gdoMap.get(r.gdo_id)?.status ?? null) : null,
    })))
    return ok(res, {
      rows: out, total: count ?? 0,
      done: doneRes?.count ?? 0, matched: matchRes?.count ?? 0,
      page: pageNum, limit: limitNum,
    })
  } catch (e) { return fail(res, String(e)) }
}

// GET /wms/weigh-tickets/warehouses — chỉ các kho THỰC CÓ phiếu cân (option filter Kho trên FE),
// vẫn cắt scope kho JWT.
// Trước 14/08 hỏi "kho này có phiếu cân không?" cho TỪNG kho: 153 kho hoạt động = 153 request
// PostgREST mỗi lần mở bộ lọc, qua pool ~10 khe ⇒ làm chậm cả app. Nay DISTINCT chạy TRONG DB
// (RPC weigh_ticket_warehouses) — 1 lời gọi, số dòng về bị chặn bởi số KHO chứ không phải số phiếu,
// nên cũng không dính cap-1000.
export async function listWeighWarehouses(req: Request, res: Response) {
  try {
    const scoped = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : null
    if (scoped && scoped.length === 0) return ok(res, [])
    const { data: whRows, error: rpcErr } = await supabase.rpc('weigh_ticket_warehouses')
    if (rpcErr) return fail(res, rpcErr.message, 500, 'DB_ERROR')
    let ids = ((whRows ?? []) as { warehouse_id: string }[]).map(r => r.warehouse_id).filter(Boolean)
    if (scoped) ids = ids.filter(id => scoped.includes(id))
    if (!ids.length) return ok(res, [])
    const whs = await fetchAllByIdChunks(ids, chunk =>
      supabase.from('Warehouse').select('id, name').in('id', chunk).order('name'))
    return ok(res, (whs ?? []) as { id: string; name: string }[])
  } catch (e) { return fail(res, String(e)) }
}

// PATCH /wms/weigh-tickets/:id/match  { gdo_id: string | null } — gắn/gỡ chuyến tay
export async function matchWeighTicket(req: Request, res: Response) {
  try {
    const { gdo_id } = req.body as { gdo_id?: string | null }
    const t = now()
    // Scope kho (chống IDOR gắn/gỡ chéo kho) + không CƯỚP phiếu đang gắn chuyến khác âm thầm
    const scopeIds = req.user?.warehouse_scope !== 'NATIONAL' ? (req.user?.warehouse_ids ?? []) : null
    const { data: tk } = await supabase.from('WeighTicket')
      .select('id, gdo_id, warehouse_id').eq('id', req.params.id).maybeSingle()
    if (!tk) return fail(res, 'Không tìm thấy phiếu cân', 404, 'NOT_FOUND')
    const tkRow = tk as { gdo_id: string | null; warehouse_id: string | null }
    if (scopeIds && tkRow.warehouse_id && !scopeIds.includes(tkRow.warehouse_id))
      return fail(res, 'Phiếu cân không thuộc kho trong phạm vi của bạn', 403, 'FORBIDDEN')
    // G5-01 (14/12, rà Gemini nhóm 5): GỠ phiếu đang gắn chuyến = sửa chuyến đó ⇒ kho của chuyến đang gắn phải trong phạm vi
    // (phiếu không mang kho thì bản cũ cho người kho A gỡ phiếu khỏi chuyến kho B)
    if (scopeIds && tkRow.gdo_id && tkRow.gdo_id !== gdo_id) {
      const { data: cur } = await supabase.from('GroupDeliveryOrder').select('warehouse_id').eq('id', tkRow.gdo_id).maybeSingle()
      const cWh = (cur as { warehouse_id?: string | null } | null)?.warehouse_id
      if (cWh && !scopeIds.includes(cWh)) return fail(res, 'Phiếu cân đang gắn chuyến của kho ngoài phạm vi — không gỡ được', 403, 'FORBIDDEN')
    }
    if (gdo_id && tkRow.gdo_id && tkRow.gdo_id !== gdo_id)
      return fail(res, 'Phiếu cân đang gắn chuyến khác — gỡ khỏi chuyến đó trước rồi mới gắn lại', 409, 'CONFLICT')
    if (gdo_id) {
      const { data: g } = await supabase.from('GroupDeliveryOrder')
        .select('id, group_code, warehouse_id').eq('id', gdo_id).maybeSingle()
      if (!g) return fail(res, 'Không tìm thấy chuyến xe', 404, 'NOT_FOUND')
      const gWh = (g as { warehouse_id?: string | null }).warehouse_id
      if (scopeIds && gWh && !scopeIds.includes(gWh))
        return fail(res, 'Chuyến xe không thuộc kho trong phạm vi của bạn', 403, 'FORBIDDEN')
      // G5-01: phiếu cân của trạm kho A không gắn vào chuyến kho B (xe cân ở đâu thì xuất ở đó)
      if (tkRow.warehouse_id && gWh && tkRow.warehouse_id !== gWh)
        return fail(res, 'Phiếu cân thuộc kho khác kho của chuyến xe — không gắn được', 422, 'CROSS_WAREHOUSE')
    }
    const { data, error } = await supabase.from('WeighTicket')
      .update({
        gdo_id: gdo_id ?? null,
        matched_at: gdo_id ? t : null,
        matched_by: gdo_id ? (req.user?.name ?? null) : null,
        updated_at: t,
      })
      .eq('id', req.params.id)
      // G5-01 (C8): ghi có điều kiện "phiếu vẫn gắn như lúc đọc" — hai chuyến cùng gắn một phiếu thì lượt sau 409, không cả hai cùng 200
      .filter('gdo_id', tkRow.gdo_id == null ? 'is' : 'eq', tkRow.gdo_id ?? null)
      .select('id').maybeSingle()
    if (error) return fail(res, error.message, 500, 'DB_ERROR')
    if (!data) return fail(res, 'Phiếu cân vừa được gắn / gỡ ở lượt khác — tải lại rồi thao tác lại', 409, 'CONFLICT')
    return ok(res, { id: req.params.id, gdo_id: gdo_id ?? null })
  } catch (e) { return fail(res, String(e)) }
}
