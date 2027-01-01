import { isInSitePair } from '../../services/transferDest'
import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { carrierNccOf, tmsScopeWhIds } from '../../utils/tmsScope'
import { vnDayOf } from '../../utils/dates'
import { effectiveNoQr } from '../../lib/inventoryMode'
import { khvcSourceHint } from '../../services/khvcOwner'
import { categoryAllowed, categoryTextOrScopeFilter, scopeCategoriesOf, CATEGORY_FORBIDDEN_MSG } from '../../utils/categoryScope'
import { qtyEntryDecimal, unitCodeOf, type MatUnits } from '../../utils/qtyUnits'
import { uuidList, isUuid } from '../../utils/ids'
import { fetchUpTo, LIST_TOO_LARGE_MSG, LIST_ROW_CAP, isQueryTimeout, QUERY_TIMEOUT_MSG } from '../../utils/pagination'
import { fetchAllByIdChunks as fetchByIdChunks } from '../../utils/pagination'
import { parseListParam } from '../../utils/httpQuery'
import { relinkGatesByPlate } from './vehicleSlotController'
import { heldSlotsByOrderId, slotHeldBlockingDate } from '../../utils/bookingGuards'
import { getReceiptRatingCfg } from '../../utils/settings'
import { carrierMayTouch, type CarrierOrderRow } from '../../utils/carrierScope'
import { maxSeqFor } from '../../utils/codeSeq'

// Ngày hôm nay theo giờ VN (YYYY-MM-DD) — chặn nghiệp vụ ngày quá khứ. So sánh chuỗi ISO date là an toàn.
const todayVN = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

/**
 * VÒNG ĐỜI LỆNH VẬN CHUYỂN — danh sách ĐÓNG (user chốt 07/09: "Chờ · Xong · Huỷ").
 *
 * Trước đây `PATCH /tms/orders/:id` nhận `status` thô từ body: gọi thẳng API là ghi được giá trị
 * bất kỳ, y như lỗi trạng thái DÒNG XE đã vá cùng ngày (giá trị lạ làm xe rơi khỏi phép đếm sức
 * chứa và hỏng cả trang cài khung giờ của kho).
 *
 * Kèm một BẪY DI SẢN đã dọn cùng đợt: 3.173 lệnh cũ (17/07–17/08) mang `'COMPLETED'` trong khi
 * code hiện tại ghi `'DONE'` — hai tên cho cùng một việc. Chưa gây lỗi vì chưa ai lọc theo chúng,
 * nhưng báo cáo "lệnh đã hoàn thành" đầu tiên sẽ mất một nửa số liệu mà KHÔNG báo gì. Migration
 * `20260907_tmsorder_status_enum.sql` chuẩn hoá về `DONE` + CHECK ở DB để không đẻ tên thứ ba.
 */
export const ORDER_STATUSES = ['PENDING', 'DONE', 'CANCELLED'] as const
const isOrderStatus = (v: unknown): v is typeof ORDER_STATUSES[number] =>
  typeof v === 'string' && (ORDER_STATUSES as readonly string[]).includes(v)

export const ORDER_DIRECTIONS = ['INBOUND', 'OUTBOUND'] as const
const isDirection = (v: unknown): v is typeof ORDER_DIRECTIONS[number] =>
  typeof v === 'string' && (ORDER_DIRECTIONS as readonly string[]).includes(v)

// Phân trang TUẦN TỰ cho 1 query bất kỳ — né cap ~1000 dòng/response của PostgREST.
// `makeQuery`: hàm trả về query MỚI mỗi lần (đã .select + filter + .order ổn định), CHƯA .range. Throw nếu lỗi.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchAllPaged(makeQuery: () => any, pageSize = 1000): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = []
  for (let p = 0; ; p++) {
    const { data, error } = await makeQuery().range(p * pageSize, p * pageSize + pageSize - 1)
    if (error) throw new Error(error.message)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const batch = (data ?? []) as any[]
    rows.push(...batch)
    if (batch.length < pageSize) break
  }
  return rows
}

// Chia danh sách id thành lô (né giới hạn độ dài URL của `.in(...)`), mỗi lô vẫn phân trang né cap-1000.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchAllByIdChunks(ids: string[], makeQuery: (chunk: string[]) => any, chunkSize = 100): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = []
  for (let i = 0; i < ids.length; i += chunkSize) {
    out.push(...await fetchAllPaged(() => makeQuery(ids.slice(i, i + chunkSize))))
  }
  return out
}

const ORDER_SELECT = `
  *,
  ncc:TransportCompany!ncc_id(id, code, name),
  warehouse:Warehouse!warehouse_id(id, code, name),
  vehicle_slots:TmsVehicleSlot(
    id, order_id, slot_id,
    slot:DeliverySlot!slot_id(id, date, time_from, time_to, direction, cargo_type, max_vehicles, booked_count),
    license_plate, driver_name, driver_phone, status, booked_by,
    consolidation_group_id, is_consolidation_primary,
    gate_export_status, gate_registered_at, gate_entry_at, gate_exit_at,
    gate_registration_id,
    created_at, updated_at
  )
`

// ── Scope-write: user ASSIGNED chỉ thao tác lệnh thuộc kho mình (nguồn HOẶC đích).
// NATIONAL → null (toàn quyền). ĐVVT (ncc_id) → null vì scope theo CÔNG TY, không theo kho (mirror listOrders).
// ĐVVT cắt theo công ty (orderAllowed), không theo kho
const scopeWhIds = (req: Request) => tmsScopeWhIds(req, { carrierAllWarehouses: true })
function whInScope(scope: string[], ...whs: (string | null | undefined)[]): boolean {
  return (whs.filter(Boolean) as string[]).some(w => scope.includes(w))
}
/** TMS-08 (14/12): NHẬN hàng chuyển kho = ghi phiếu nhập vào KHO NHẬN ⇒ người theo kho phải được giao kho nhận (hoặc kho cha của kho
 *  phụ nhận — cùng site), ĐVVT không nhận thay kho. Bản cũ dùng guardOrderScope ("dính kho nguồn HOẶC đích") nên người chỉ thuộc kho
 *  xuất tạo được phiếu nhập ở kho nhận. Trả false + đã gửi lỗi nếu chặn. */
async function guardReceiverScope(req: Request, res: Response, destWhId: string | null): Promise<boolean> {
  if (req.user?.is_superadmin === true || req.user?.warehouse_scope === 'NATIONAL') return true
  if (req.user?.ncc_id) { fail(res, 'Nhận hàng chuyển kho do kho nhận xác nhận — tài khoản đơn vị vận chuyển không nhận thay', 403); return false }
  const whs = req.user?.warehouse_ids ?? []
  if (destWhId && whs.includes(destWhId)) return true
  if (destWhId) {
    const { data: w } = await supabase.from('Warehouse').select('parent_warehouse_id').eq('id', destWhId).maybeSingle()
    const parent = (w as { parent_warehouse_id?: string | null } | null)?.parent_warehouse_id
    if (parent && whs.includes(parent)) return true
  }
  fail(res, 'Kho nhận ngoài phạm vi được giao — chỉ người của kho nhận mới xác nhận nhận hàng', 403); return false
}

// Gác theo id: lệnh phải dính kho trong phạm vi (nguồn hoặc đích). Trả false + đã gửi lỗi nếu chặn.
// ĐVVT: lệnh phải của CHÍNH công ty mình (utils/carrierScope — C3 lặp 20/10: bản cũ trả "toàn quyền" cho mọi tài khoản ncc_id ⇒ chức danh
// "Điều hành ĐVVT" có tms_plan.edit sửa / xem hàng được lệnh của hãng khác).
async function guardOrderScope(req: Request, res: Response, id: string): Promise<boolean> {
  if (req.user?.warehouse_scope !== 'NATIONAL' && req.user?.ncc_id) {
    const { data: co } = await supabase.from('TmsOrder').select('ncc_id, source_type').eq('id', id).maybeSingle()
    if (!co) { fail(res, 'Không tìm thấy lệnh', 404); return false }
    if (!carrierMayTouch(req.user.ncc_id, co as CarrierOrderRow)) {
      fail(res, 'Lệnh này thuộc đơn vị vận chuyển khác — không thể xem / thao tác', 403); return false
    }
    return true
  }
  const scope = scopeWhIds(req)
  if (scope === null) return true
  const { data } = await supabase.from('TmsOrder')
    .select('warehouse_id, destination_warehouse_id').eq('id', id).maybeSingle()
  if (!data) { fail(res, 'Không tìm thấy lệnh', 404); return false }
  const o = data as { warehouse_id: string | null; destination_warehouse_id: string | null }
  if (!whInScope(scope, o.warehouse_id, o.destination_warehouse_id)) {
    fail(res, 'Ngoài phạm vi kho được giao — không thể thao tác lệnh của kho này', 403); return false
  }
  return true
}
// Gác tạo/đổi sang 1 kho cụ thể.
function guardWhCreate(req: Request, res: Response, whId: string | null | undefined): boolean {
  const scope = scopeWhIds(req)
  if (scope === null) return true
  if (!whId || !scope.includes(whId)) {
    fail(res, 'Ngoài phạm vi kho — không thể tạo/đổi lệnh sang kho này', 403); return false
  }
  return true
}

// GET /api/tms/orders?date=YYYY-MM-DD&warehouse_id=...&source_type=TRANSFER&destination_warehouse_id=
export async function listOrders(req: Request, res: Response) {
  try {
    const { date, date_from, date_to, warehouse_id, source_type, destination_warehouse_id } = req.query as Record<string, string>

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userNccId: string | null = req.user?.ncc_id ?? null

    // TRANSFER orders: không bắt buộc date, nhưng NHẬN date_from/date_to — lệnh tích lũy vô hạn
    // (mỗi đơn xuất hoàn thành = 1 lệnh), kéo ALL sẽ chết theo thời gian; FE Bookings mặc định ~30 ngày.
    if (source_type === 'TRANSFER') {
      const tCats = scopeCategoriesOf(req)
      // Scope KHO cho lệnh chuyển kho: user ASSIGNED chỉ thấy lệnh dính kho mình (NGUỒN hoặc ĐÍCH)
      // — mirror guardOrderScope (write). NATIONAL/ĐVVT → null (không giới hạn). Chưa gán kho → rỗng.
      const tScope = scopeWhIds(req)
      if (tScope !== null && tScope.length === 0) return ok(res, [])
      // Phân trang né cap-1000: lệnh chuyển kho tích lũy không giới hạn ngày → 1 response sẽ cắt mất lệnh
      const orders = await fetchAllPaged(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let q = supabase.from('TmsOrder')
          .select(`${ORDER_SELECT}, transfer_gdo:GroupDeliveryOrder!transfer_gdo_id(id, group_code, status, shipto_party, transfer_status, delivery_date, dvvt, license_plate, warehouse:Warehouse!warehouse_id(id, code, name))`)
          .eq('source_type', 'TRANSFER')
          .order('created_at', { ascending: false })
          .order('id')
        if (destination_warehouse_id) q = q.eq('destination_warehouse_id', destination_warehouse_id)
        if (date_from) q = q.gte('date', date_from)
        if (date_to)   q = q.lte('date', date_to)
        if (tCats) q = q.or(categoryTextOrScopeFilter('warehouse_type', tCats))
        if (tScope) q = q.or(`warehouse_id.in.(${tScope.join(',')}),destination_warehouse_id.in.(${tScope.join(',')})`)
        // ĐVVT: chỉ lệnh của công ty mình + lệnh cũ chưa gán hãng (cùng luật carrierMayTouch của cửa ghi) — bản cũ trả lệnh MỌI hãng
        if (userNccId) q = q.or(`ncc_id.eq.${userNccId},ncc_id.is.null`)
        return q
      })
      const orderIds = orders.map((o: any) => o.id as string)

      // Gắn delivery_codes + tên khách (customer_label — hiển thị "Kho nhận" cho lệnh OTHER không có kho đích)
      const gdoIds = [...new Set(orders.map((o: any) => o.transfer_gdo_id).filter(Boolean))] as string[]
      const codesByGdo = new Map<string, string[]>()
      const custByGdo  = new Map<string, string>()
      if (gdoIds.length) {
        // Chunk + phân trang né cap-1000 (nhiều GDO → nhiều delivery)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dos = await fetchAllByIdChunks(gdoIds, chunk => supabase.from('OutboundDelivery')
          .select('gdo_id, delivery_code, distributor_name').in('gdo_id', chunk).order('id'))
        for (const d of (dos ?? [])) {
          if (d.distributor_name?.trim() && !custByGdo.has(d.gdo_id)) custByGdo.set(d.gdo_id, d.distributor_name.trim())
          if (!d.delivery_code) continue
          const list = codesByGdo.get(d.gdo_id) ?? []
          list.push(d.delivery_code)
          codesByGdo.set(d.gdo_id, list)
        }
      }

      // Tính receiving_started_at và actual_received từ phiếu nhập tại kho nhận
      const receivingStartedAt = new Map<string, string>()   // tms_order_id → ISO
      const importToOrder = new Map<string, string>()         // import_id → tms_order_id
      const actualReceivedByOrder = new Map<string, number>() // tms_order_id → total cartons

      if (orderIds.length) {
        // Chunk + phân trang né cap-1000 (nhiều lệnh → nhiều phiếu nhập)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const importOrders = await fetchAllByIdChunks(orderIds, chunk => supabase.from('ProductionImport')
          .select('id, tms_order_id, created_at, posm_cartons, material:Material!material_id(no_qr_tracking, units_per_carton, entry_unit, base_unit), warehouse:Warehouse!warehouse_id(inventory_mode)')
          .in('tms_order_id', chunk)
          .eq('source_type', 'TRANSFER')
          .neq('status', 'CANCELLED')
          .order('id'))

        const qrImportIds: string[] = []
        for (const imp of (importOrders ?? []) as any[]) {
          importToOrder.set(imp.id, imp.tms_order_id)
          const existing = receivingStartedAt.get(imp.tms_order_id)
          if (!existing || imp.created_at < existing) receivingStartedAt.set(imp.tms_order_id, imp.created_at)
          if (effectiveNoQr(imp.material?.no_qr_tracking, imp.warehouse?.inventory_mode)) {
            // No-QR: nhận vào pool dùng chung (import_order_id ≠ phiếu) → cộng theo posm_cartons.
            // BASE UNIT: quy đổi THÙNG per-mã trước khi cộng (khớp planned_boxes cấp lệnh = thùng quy đổi).
            if (imp.posm_cartons != null)
              actualReceivedByOrder.set(imp.tms_order_id, (actualReceivedByOrder.get(imp.tms_order_id) ?? 0) + qtyEntryDecimal(Number(imp.posm_cartons), imp.material as MatUnits | null))
          } else {
            qrImportIds.push(imp.id)
          }
        }

        if (qrImportIds.length) {
          // Chunk 300 id/lô + phân trang né cap-1000: khoảng ngày rộng → hàng trăm/nghìn phiếu nhập,
          // nhét cả danh sách vào `.in()` là vỡ URL (trần ~300 id — đo 27/07).
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const entries = await fetchAllByIdChunks(qrImportIds, chunk => supabase.from('InventoryEntry')
            .select('import_order_id, cartons_imported, material:Material!material_id(units_per_carton, entry_unit, base_unit)').in('import_order_id', chunk)
            .order('import_order_id', { ascending: true }))
          for (const entry of entries as any[]) {
            const ordId = importToOrder.get(entry.import_order_id)
            if (!ordId) continue
            // BASE UNIT: quy đổi THÙNG per-mã trước khi cộng cross-mã (khớp đơn vị planned_boxes cấp lệnh)
            actualReceivedByOrder.set(ordId, (actualReceivedByOrder.get(ordId) ?? 0) + qtyEntryDecimal(entry.cartons_imported ?? 0, entry.material as MatUnits | null))
          }
        }
      }

      return ok(res, orders.map((o: any) => ({
        ...o,
        transfer_gdo: o.transfer_gdo
          ? { ...o.transfer_gdo, delivery_codes: codesByGdo.get(o.transfer_gdo_id) ?? [], customer_label: custByGdo.get(o.transfer_gdo_id) ?? null }
          : o.transfer_gdo,
        receiving_started_at: receivingStartedAt.get(o.id) ?? null,
        actual_received: actualReceivedByOrder.get(o.id) ?? 0,
      })))
    }

    // Lọc theo khoảng ngày (date_from/date_to) — fallback `date` đơn cho tương thích cũ
    const from = date_from || date
    const to   = date_to || date
    if (!from) return fail(res, 'date_from là bắt buộc', 400)

    // Có ?page= → TRANG (lưới Kế hoạch). Không có → giữ mode cũ trả MẢNG cho consumer khác
    // (dialog chọn đơn, trang chi tiết…) — đổi hết một lượt là rủi ro, không cần thiết.
    if (req.query.page) {
      const ctx = getTmsListCtx(req)
      if (!ctx.warehouseId && !ctx.nccUser) return fail(res, 'warehouse_id là bắt buộc', 400)
      return await listOrdersPaged(req, res, ctx)
    }
    if (!warehouse_id && !userNccId) return fail(res, 'warehouse_id là bắt buộc', 400)

    // Scope kho + Loại hàng: ASSIGNED không xem được kho ngoài phạm vi / loại ngoài allowed_categories
    const listScope = scopeWhIds(req)
    if (listScope !== null && warehouse_id && !listScope.includes(warehouse_id)) return ok(res, [])
    const listCats = scopeCategoriesOf(req)

    // Phân trang né cap-1000 của PostgREST: >1000 đơn/ngày/kho sẽ bị mất nếu không page.
    // Kèm TRẦN CỨNG: FE render toàn bộ lưới Kế hoạch ở client → kéo rộng khoảng ngày (cả năm)
    // sẽ là hàng chục nghìn đơn. Vượt trần thì BÁO RÕ, KHÔNG cắt âm thầm (luật CLAUDE.md).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { rows: data, truncated } = await fetchUpTo(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q = supabase.from('TmsOrder')
        .select(ORDER_SELECT)
        .gte('date', from)
        .lte('date', to || from)
        .neq('source_type', 'TRANSFER')
        .order('date', { ascending: false })
        .order('created_at')
      if (warehouse_id) q = q.eq('warehouse_id', warehouse_id)
      if (userNccId)    q = q.eq('ncc_id', userNccId)
      if (listCats)     q = q.or(categoryTextOrScopeFilter('warehouse_type', listCats))
      return q
    }, LIST_ROW_CAP)
    if (truncated) return fail(res, LIST_TOO_LARGE_MSG(LIST_ROW_CAP), 400)
    return ok(res, data)
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    return fail(res, String(e))
  }
}

// ─── Phân trang SERVER lưới Kế hoạch (3 endpoint dùng CHUNG bộ lọc) ─────────────────────────────
// Lệch bộ lọc giữa page/summary/facets = pager và tổng đá nhau → parse 1 CHỖ duy nhất ở đây.
type TmsListCtx = {
  from: string; to: string
  warehouseId: string | null
  nccUser: string | null
  categories: string[] | null
  scopeWh: string[] | null
  directions: string[] | null
  dvvt: string[] | null
  whTypes: string[] | null
  vehicleTypes: string[] | null
  slotIds: string[] | null
  unbooked: boolean
  search: string | null     // ô tìm nhanh: mã đơn/Số xe · NPP · biển số · ghi chú (bỏ dấu)
  blocked: boolean          // ngoài phạm vi kho được giao → trả rỗng (không lộ dữ liệu kho khác)
}

// Nhận cả chuỗi CSV (query-string) lẫn mảng (bộ lọc gửi trong body JSON) — sai kiểu ở đây từng
// làm material-summary văng 500 khi client gửi mảng.
const csv = (v?: string | string[]): string[] | null => {
  const arr = parseListParam(v) ?? []
  return arr.length ? arr : null
}

// `q` tách khỏi req để dùng được cả cho query-string (GET) lẫn object bộ lọc trong body (POST).
type RawFilter = Record<string, string | string[] | boolean | undefined>
function getTmsListCtx(req: Request, raw: RawFilter = req.query as RawFilter): TmsListCtx {
  const q = raw
  const str = (v: string | string[] | boolean | undefined): string => (typeof v === 'string' ? v : '')
  const from = str(q.date_from) || str(q.date) || ''
  const to   = str(q.date_to)   || str(q.date) || from
  const scope = scopeWhIds(req)
  const warehouseId = str(q.warehouse_id) || null
  const slotIds = csv(q.slot_ids as string | string[] | undefined)
  return {
    from, to,
    warehouseId,
    nccUser: req.user?.ncc_id ?? null,
    categories: scopeCategoriesOf(req),
    // Chọn 1 kho cụ thể → đã gác bằng `blocked`; không chọn kho thì cắt theo danh sách kho được giao.
    scopeWh: warehouseId ? null : scope,
    directions:   csv(q.directions as string | string[] | undefined),
    dvvt:         uuidList(csv(q.dvvt as string | string[] | undefined) ?? []).length
                    ? uuidList(csv(q.dvvt as string | string[] | undefined) ?? []) : null,
    whTypes:      csv(q.wh_types as string | string[] | undefined),
    vehicleTypes: csv(q.vehicle_types as string | string[] | undefined),
    slotIds:      slotIds && uuidList(slotIds).length ? uuidList(slotIds) : null,
    unbooked:     q.unbooked === '1' || q.unbooked === true || (slotIds?.includes('__chua_dat__') ?? false),
    search:       str(q.search).trim() || null,
    blocked:      scope !== null && (scope.length === 0 || (!!warehouseId && !scope.includes(warehouseId))),
  }
}

const tmsRpcFilterParams = (c: TmsListCtx) => ({
  p_date_from: c.from, p_date_to: c.to,
  p_warehouse_id: c.warehouseId, p_ncc_user: c.nccUser,
  p_categories: c.categories, p_scope_wh: c.scopeWh,
  p_directions: c.directions, p_dvvt: c.dvvt,
  p_wh_types: c.whTypes, p_vehicle_types: c.vehicleTypes,
  p_slot_ids: c.slotIds, p_unbooked: c.unbooked,
  // Ô tìm nhanh đi CHUNG bộ tham số của cả page + summary — lệch là pager và ô tổng đá nhau
  p_search: c.search,
})

// GET /api/tms/orders?page=1&page_size=200&… — 1 TRANG lưới Kế hoạch.
// Đơn vị trang = CỤM xe gom (đơn chủ + đơn gom chung xe) để lưới rowspan không bị cắt ngang trang.
async function listOrdersPaged(req: Request, res: Response, ctx: TmsListCtx) {
  const q = req.query as Record<string, string>
  const page     = Math.max(1, Number(q.page) || 1)
  const pageSize = Math.min(1000, Math.max(1, Number(q.page_size) || 200))
  if (ctx.blocked) {
    return ok(res, { rows: [], total: 0, total_pages: 1, page_from: 0, page_to: 0 })
  }

  const { data: pageData, error: pageErr } = await supabase.rpc('tms_orders_page', {
    p_offset: (page - 1) * pageSize, p_limit: pageSize, ...tmsRpcFilterParams(ctx),
  })
  if (pageErr) throw new Error(pageErr.message)
  const p = (pageData ?? {}) as {
    ids?: string[]; total_orders?: number; total_blocks?: number; page_from?: number; page_orders?: number
    stt?: Record<string, number>
  }
  const ids = p.ids ?? []
  const sttMap = p.stt ?? {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = ids.length
    ? await fetchByIdChunks(ids, chunk => supabase.from('TmsOrder').select(ORDER_SELECT).in('id', chunk).order('id'))
    : []
  // PostgREST `.in()` KHÔNG giữ thứ tự → sắp lại đúng thứ tự hiển thị mà RPC đã quyết.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byId = new Map<string, any>(rows.map((r: any) => [r.id as string, r]))
  const ordered = ids.map(id => byId.get(id)).filter(Boolean)
  for (const o of ordered) {
    // Thứ tự xe trong 1 đơn phải KHỚP thứ tự RPC đánh STT (created_at, id) — PostgREST không đảm bảo.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    o.vehicle_slots = ((o.vehicle_slots ?? []) as any[]).sort((a, b) =>
      (a.created_at ?? '') < (b.created_at ?? '') ? -1 : (a.created_at ?? '') > (b.created_at ?? '') ? 1 : (a.id < b.id ? -1 : 1))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const s of o.vehicle_slots as any[]) s.stt = sttMap[`${o.id}/${s.id}`] ?? null
    o.stt_no_slot = sttMap[`${o.id}/`] ?? null   // đơn chưa có xe: STT của dòng ảo
  }

  const total      = p.total_orders ?? 0
  const totalPages = Math.max(1, Math.ceil((p.total_blocks ?? 0) / pageSize))
  const pageFrom   = p.page_orders ? (p.page_from ?? 1) : 0
  return ok(res, {
    rows: ordered, total, total_pages: totalPages,
    page_from: pageFrom, page_to: pageFrom ? pageFrom + (p.page_orders ?? 0) - 1 : 0,
  })
}

// GET /api/tms/orders/summary — tổng SummaryBand trên TOÀN BỘ bộ lọc (không phải trang đang xem)
export async function listOrdersSummary(req: Request, res: Response) {
  try {
    const ctx = getTmsListCtx(req)
    if (!ctx.from) return fail(res, 'date_from là bắt buộc', 400)
    if (ctx.blocked) return ok(res, { orders: 0, vehicles: 0, boxes: 0, pallets: 0, tons: 0, done: 0 })
    const { data, error } = await supabase.rpc('tms_orders_summary', tmsRpcFilterParams(ctx))
    if (error) throw new Error(error.message)
    return ok(res, data ?? {})
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    return fail(res, String(e))
  }
}

// GET /api/tms/orders/facets — option filter ĐVVT / Loại kho / Loại xe + gợi ý NPP (DISTINCT dưới DB)
export async function listOrdersFacets(req: Request, res: Response) {
  try {
    const ctx = getTmsListCtx(req)
    if (!ctx.from) return fail(res, 'date_from là bắt buộc', 400)
    if (ctx.blocked) return ok(res, { dvvt: [], wh_types: [], vehicle_types: [], npp_names: [] })
    const { data, error } = await supabase.rpc('tms_orders_facets', {
      p_date_from: ctx.from, p_date_to: ctx.to,
      p_warehouse_id: ctx.warehouseId, p_ncc_user: ctx.nccUser,
      p_categories: ctx.categories, p_scope_wh: ctx.scopeWh,
    })
    if (error) throw new Error(error.message)
    return ok(res, data ?? {})
  } catch (e) {
    if (isQueryTimeout(e)) return fail(res, 503, 'QUERY_TIMEOUT', QUERY_TIMEOUT_MSG)
    return fail(res, String(e))
  }
}

// GET /api/tms/orders/consolidatable?order_id=… — đơn có thể GOM CHUNG XE với đơn đang đặt lịch.
// Trước đây dialog lọc trong danh sách đã tải về máy; phân trang rồi thì phải hỏi server.
export async function listConsolidatable(req: Request, res: Response) {
  try {
    const orderId = (req.query.order_id as string) || ''
    if (!uuidList([orderId]).length) return ok(res, [])
    const { data: cur } = await supabase.from('TmsOrder')
      .select('id, date, ncc_id, direction, warehouse_id, source_type').eq('id', orderId).maybeSingle()
    if (!cur) return ok(res, [])
    const o = cur as { id: string; date: string; ncc_id: string | null; direction: string | null; warehouse_id: string; source_type: string | null }
    { const cNcc = carrierNccOf(req); if (cNcc && !carrierMayTouch(cNcc, o as CarrierOrderRow)) return ok(res, []) }   // TMS-07
    const scope = scopeWhIds(req)
    if (scope !== null && !scope.includes(o.warehouse_id)) return ok(res, [])
    if (!o.ncc_id) return ok(res, [])
    const cats = scopeCategoriesOf(req)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q = supabase.from('TmsOrder').select(ORDER_SELECT)
      .eq('date', o.date).eq('ncc_id', o.ncc_id).neq('id', o.id)
      .eq('warehouse_id', o.warehouse_id)
      .neq('source_type', 'TRANSFER')
      .order('created_at')
    if (o.direction) q = q.eq('direction', o.direction)
    if (cats) q = q.or(categoryTextOrScopeFilter('warehouse_type', cats))
    const { data, error } = await q.limit(500)
    if (error) throw new Error(error.message)
    // Điều kiện gom (mirror FE cũ): xe chính còn PENDING và CHƯA nằm trong cụm gom nào
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list = ((data ?? []) as any[]).filter(row => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const slots = (row.vehicle_slots ?? []) as any[]
      const main = slots.find(vs => vs.consolidation_group_id) ?? slots[0]
      return main && main.status === 'PENDING' && !main.consolidation_group_id
    })
    return ok(res, list)
  } catch (e) { return fail(res, String(e)) }
}

/** Số thứ tự kế tiếp của mã tự sinh `<KHO>_<X|N>_<ddmmyy>_<n>` = số LỚN NHẤT đang có + 1. 16/12 (TMS-10): bản cũ lấy "mã đứng cuối theo chữ cái" nên
 *  _9 đứng sau _10 ⇒ từ lệnh thứ 10 trở đi, xoá một lệnh là cả ngày không tạo tay được lệnh nào nữa (409 mãi). */
export const orderSeqOf = (prefix: string, code: string): number => { const t = code.startsWith(`${prefix}_`) ? code.slice(prefix.length + 1) : ''; return /^\d+$/.test(t) ? Number(t) : 0 }
async function nextOrderSeq(prefix: string): Promise<number> {
  const rows = await fetchAllPaged(() => supabase.from('TmsOrder').select('order_code').like('order_code', `${prefix.replace(/[%_\\]/g, '\\$&')}\\_%`).order('order_code')) as { order_code: string }[]
  return Math.max(0, ...rows.map(r => orderSeqOf(prefix, r.order_code))) + 1
}

// POST /api/tms/orders
export async function createOrder(req: Request, res: Response) {
  try {
    const {
      order_code: rawOrderCode, date, warehouse_id, ncc_id, npp_name,
      vehicle_type, direction, warehouse_type,
      planned_boxes, planned_pallets, planned_tons,
      gdo_refs, notes, priority,
    } = req.body
    if (!date || !warehouse_id) return fail(res, 'date và warehouse_id là bắt buộc', 400)
    if (!direction)  return fail(res, 'direction là bắt buộc', 400)
    // Danh sách đóng — DB có ràng buộc riêng nên giá trị lạ vốn rơi xuống 23514 → "Lỗi hệ thống";
    // và mã lệnh tự sinh suy tiền tố từ chiều (X/N) nên chiều rác đẻ luôn mã lệnh vô nghĩa.
    if (!isDirection(direction))
      return fail(res, 'Chiều không hợp lệ — chỉ nhận Nhập (INBOUND) hoặc Xuất (OUTBOUND)', 400, 'BAD_DIRECTION')
    if (!ncc_id)     return fail(res, 'ĐVVT là bắt buộc', 400)
    if (date < todayVN()) return fail(res, 'Không thể tạo đơn cho ngày quá khứ', 400)
    if (!guardWhCreate(req, res, warehouse_id)) return
    if (!categoryAllowed(req, warehouse_type)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = req.user
    const now = new Date().toISOString()
    const orderId = randomUUID()

    const autoGenerate = !rawOrderCode
    let order_code = rawOrderCode as string
    let codePrefix = ''

    if (autoGenerate) {
      // Tự sinh mã: X/N_MãKho_ddmmyy_STT
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: wh } = await supabase.from('Warehouse')
        .select('code').eq('id', warehouse_id).maybeSingle()
      const whCode = (wh?.code ?? 'KHO') as string
      const dirPrefix = direction === 'OUTBOUND' ? 'X' : 'N'
      const [yy, mm, dd] = String(date).slice(0, 10).split('-')   // ngày nghiệp vụ là chuỗi — đi qua Date là lệch theo múi giờ máy chủ
      const ddmmyy = `${dd}${mm}${yy.slice(-2)}`
      codePrefix = `${whCode}_${dirPrefix}_${ddmmyy}`
      order_code = `${codePrefix}_${await nextOrderSeq(codePrefix)}`
    }

    const row = {
      id: orderId, order_code, date, warehouse_id,
      ncc_id: ncc_id || null, npp_name: npp_name || null,
      vehicle_type: vehicle_type || null, direction: direction || null,
      warehouse_type: warehouse_type || null,
      planned_boxes: planned_boxes ?? null, planned_pallets: planned_pallets ?? null,
      planned_tons: planned_tons ?? null,
      gdo_refs: gdo_refs || null, notes: notes || null,
      priority: priority === true || priority === 'true',
      origin: 'MANUAL',   // tạo tay — phân biệt với 'KHVC' tự sinh từ Kế hoạch xuất
      status: 'PENDING',
      created_by: user?.name || null, updated_by: user?.name || null,
      created_at: now, updated_at: now,
    }

    // Lệnh + dòng xe mặc định trong MỘT giao dịch (trước: dòng xe ghi hỏng thì lệnh còn đó mà không ai đặt lịch được). Trùng mã tự sinh do đua ⇒
    // đọc lại số lớn nhất rồi thử lại, có giãn cách ngẫu nhiên.
    let ordErr: { code?: string; message: string } | null = null
    for (let attempt = 0; attempt < 8; attempt++) {
      const res2 = await supabase.rpc('tms_orders_create', { p_orders: [{ ...row, order_code }] })
      ordErr = res2.error
      if (!ordErr || ordErr.code !== '23505' || !autoGenerate) break   // mã nhập tay → không thử lại
      await new Promise(r => setTimeout(r, 15 + Math.floor(Math.random() * (40 + attempt * 25))))
      order_code = `${codePrefix}_${await nextOrderSeq(codePrefix)}`
    }
    if (ordErr) {
      if (ordErr.code === '23505') return fail(res, `Mã đơn "${order_code}" đã tồn tại`, 409)
      return fail(res, ordErr)
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('TmsOrder')
      .select(ORDER_SELECT).eq('id', orderId).single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

// POST /api/tms/orders/bulk
export async function bulkCreateOrders(req: Request, res: Response) {
  try {
    const { orders } = req.body
    if (!Array.isArray(orders) || !orders.length) return fail(res, 'orders phải là array không rỗng', 400)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = req.user
    const now = new Date().toISOString()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inputList = orders as any[]

    // Chặn ngày quá khứ với user thường; superadmin được back-date (nhập bù dữ liệu cũ).
    if (user?.is_superadmin !== true) {
      const today = todayVN()
      const pastDated = inputList.filter(o => o.date && o.date < today).map(o => o.order_code || o.date)
      if (pastDated.length) return fail(res, `Không thể upload đơn ngày quá khứ: ${pastDated.join(', ')}`, 400)
    }

    // Check trùng order_code trong DB → 409 (upload là TẠO MỚI, không cập nhật đơn đã có)
    // Chunk 300 code/lượt: file vài nghìn dòng mà .in() một phát → URL quá dài, PostgREST từ chối.
    const incomingCodes = inputList.map(o => o.order_code).filter(Boolean) as string[]
    // Chỉ rõ đơn trùng đang nằm Ở ĐÂU (kho + ngày) — tab Kế hoạch lọc theo 1 kho + khoảng ngày,
    // không ghi vị trí thì user không tìm thấy để xóa (đã dính thật: file 2 kho, xóa 1 kho vẫn sót kho kia).
    // Dùng cả ở pre-check LẪN khi thua đua 23505 (2 người cùng upload — người sau nhận đúng thông báo này).
    const findDupMessage = async (): Promise<string | null> => {
      if (!incomingCodes.length) return null
      const codeChunks: string[][] = []
      for (let i = 0; i < incomingCodes.length; i += 300) codeChunks.push(incomingCodes.slice(i, i + 300))
      // Embed PHẢI chỉ rõ FK: TmsOrder có 2 FK tới Warehouse (warehouse_id + destination_warehouse_id từ
      // tính năng chuyển kho) → 'Warehouse(name)' trần bị PGRST201 (ambiguous), data=null ÂM THẦM
      // → pre-check trùng mã từng chết không ai biết (phát hiện qua test đua 26/07).
      const dupResults = await Promise.all(codeChunks.map(chunk =>
        supabase.from('TmsOrder').select('order_code, date, warehouse:Warehouse!warehouse_id(name)').in('order_code', chunk)
      ))
      const existing = dupResults.flatMap(r => (r.data ?? []) as unknown as { order_code: string; date: string; warehouse: { name: string } | null }[])
      if (!existing.length) return null
      const fmtD = (d: string) => { const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}/${m}/${y}` }
      const dupes = existing.map(r => `${r.order_code} (${r.warehouse?.name ?? 'kho ?'} — ngày ${fmtD(r.date)})`).join(', ')
      return `Mã đơn đã tồn tại: ${dupes}. Mở đúng kho + ngày ghi trong ngoặc để tìm và xóa đơn cũ, rồi upload lại.`
    }
    const preDup = await findDupMessage()
    if (preDup) return fail(res, preDup, 409)

    const orderRows = inputList
      .filter(o => o.date && o.warehouse_id && o.order_code)
      .map(o => ({
        id: randomUUID(),
        order_code: o.order_code,
        date: o.date, warehouse_id: o.warehouse_id,
        ncc_id: o.ncc_id || null, npp_name: o.npp_name || null,
        vehicle_type: o.vehicle_type || null, direction: o.direction || null,
        warehouse_type: o.warehouse_type || null,
        planned_boxes: o.planned_boxes ?? null, planned_pallets: o.planned_pallets ?? null,
        planned_tons: o.planned_tons ?? null,
        gdo_refs: o.gdo_refs || null, notes: o.notes || null,
        priority: o.priority === true || o.priority === 'true',
        origin: 'EXCEL',   // luồng cũ (upload Excel bên TMS) — phân biệt với 'KHVC' tự sinh từ Kế hoạch xuất
        status: 'PENDING',
        created_by: user?.name || null, updated_by: user?.name || null,
        created_at: now, updated_at: now,
      }))

    if (!orderRows.length) return fail(res, 'Không có dòng hợp lệ để import', 400)

    // Scope-write: chặn upload lệnh cho kho ngoài phạm vi (ASSIGNED). NATIONAL/ĐVVT → scope null.
    const scope = scopeWhIds(req)
    if (scope !== null && orderRows.some(r => !scope.includes(r.warehouse_id as string)))
      return fail(res, 'Ngoài phạm vi kho — file chứa lệnh của kho ngoài phạm vi được giao', 403)
    // Guard LOẠI HÀNG — thiếu thì user chỉ được ['Thành phẩm'] vẫn upload được lệnh 'Raw'/'POSM'
    // (verify 26/07: ghi thành công). updateOrder đã guard; upload phải khớp.
    const badCat = orderRows.find(r => !categoryAllowed(req, r.warehouse_type as string | null))
    if (badCat) return fail(res, `${CATEGORY_FORBIDDEN_MSG} (loại "${badCat.warehouse_type}" trong file)`, 403)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    // cả file + dòng xe mặc định của từng lệnh trong MỘT giao dịch (trước: lỗi ghi dòng xe bị bỏ qua ⇒ lệnh không đặt lịch được)
    const { error: insErr } = await supabase.rpc('tms_orders_create', { p_orders: orderRows })
    if (insErr) {
      if (insErr.code === '23505') {
        // Thua đua với upload khác (pre-check qua nhưng người kia ghi trước) — jitter rồi tra lại
        // để trả đúng thông báo chi tiết (mã nào, kho nào, ngày nào) thay vì lỗi thô.
        await new Promise(r => setTimeout(r, 100 + Math.floor(Math.random() * 300)))
        const raceDup = await findDupMessage()
        return fail(res, raceDup ?? 'Mã đơn bị trùng do có người khác vừa upload cùng lúc — kiểm tra rồi upload lại.', 409)
      }
      return fail(res, insErr)
    }

    return ok(res, { inserted: orderRows.length }, 201)
  } catch (e) { return fail(res, String(e)) }
}

// PATCH /api/tms/orders/:id  — điều vận sửa thông tin đơn
export async function updateOrder(req: Request, res: Response) {
  try {
    const { id } = req.params
    const {
      date, warehouse_id, ncc_id, npp_name,
      vehicle_type, direction, warehouse_type,
      planned_boxes, planned_pallets, planned_tons,
      gdo_refs, notes, status, priority, eta,
    } = req.body

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = req.user
    const now = new Date().toISOString()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: existing, error: fetchErr } = await supabase.from('TmsOrder')
      .select('id, date, status, origin, order_code, warehouse_id, ncc_id, npp_name, vehicle_type, direction, warehouse_type, planned_boxes, planned_pallets, planned_tons, gdo_refs').eq('id', id).single()
    if (fetchErr || !existing) return fail(res, 'Không tìm thấy đơn hàng', 404)

    // LỆNH TỰ SINH TỪ KẾ HOẠCH XUẤT = dữ liệu BỊ ĐỘNG (user chốt 03/08): sửa tay ở đây sẽ bị lượt
    // đồng bộ kế tiếp ghi đè âm thầm → chặn thẳng, chỉ đường về nguồn. Các trường THUỘC VỀ ĐIỀU VẬN
    // (ghi chú, ưu tiên, ETA, trạng thái) vẫn sửa được vì đồng bộ không đụng tới.
    if ((existing as { origin?: string | null }).origin === 'KHVC') {
      const derivedTouched = [
        ['Ngày', date], ['Kho', warehouse_id], ['ĐVVT', ncc_id], ['NPP', npp_name],
        ['Loại xe', vehicle_type], ['Chiều', direction], ['Loại kho', warehouse_type],
        ['Thùng', planned_boxes], ['Pallet', planned_pallets], ['Tấn', planned_tons], ['Mã chuyến', gdo_refs],
      ].filter(([, v]) => v !== undefined).map(([k]) => k as string)
      if (derivedTouched.length)
        return fail(res, 422, 'TMS_PLAN_DERIVED',
          `Lệnh này TỰ SINH từ Kế hoạch xuất (Số xe ${(existing as { order_code?: string }).order_code}) — không sửa ${derivedTouched.join('/')} tại đây, sửa ở ${await khvcSourceHint((existing as { order_code?: string }).order_code)}; lệnh sẽ tự cập nhật theo.`)
    }

    // Scope-write: lệnh phải thuộc kho trong phạm vi; nếu chuyển sang kho mới thì kho đó cũng phải trong phạm vi.
    if (!(await guardOrderScope(req, res, id))) return
    // NHÀ XE chỉ ghi phần của mình (ghi chú, giờ dự kiến…): kế hoạch, kho, ĐVVT, trạng thái lệnh là của điều vận (22/12 — trước đó nhà xe tự
    // đặt lệnh "Hoàn thành", đẩy lệnh sang nhà xe khác). So với bản đang có vì form gửi đủ trường kể cả trường không đổi.
    if (carrierNccOf(req)) {
      const cur = existing as Record<string, unknown>
      const same = (a: unknown, b: unknown) => { const n = (v: unknown) => v == null || v === '' ? '' : String(v); return n(a) === n(b) || (n(a) !== '' && n(b) !== '' && Number(a) === Number(b)) }
      const touched = Object.entries({ date, warehouse_id, ncc_id, npp_name, vehicle_type, direction, warehouse_type, planned_boxes, planned_pallets, planned_tons, gdo_refs, status })
        .filter(([k, v]) => v !== undefined && !same(v, cur[k]))
      if (touched.length) return fail(res, 'Tài khoản đơn vị vận chuyển chỉ sửa được ghi chú và giờ dự kiến của lệnh — các phần khác do điều vận sửa', 403)
    }
    if (warehouse_id !== undefined && !guardWhCreate(req, res, warehouse_id)) return
    if (warehouse_type !== undefined && !categoryAllowed(req, warehouse_type)) return fail(res, CATEGORY_FORBIDDEN_MSG, 403)
    // Vòng đời lệnh là danh sách ĐÓNG — xem chú thích ORDER_STATUSES ở đầu file
    if (status !== undefined && !isOrderStatus(status))
      return fail(res, `Trạng thái lệnh không hợp lệ (${ORDER_STATUSES.join(' | ')})`, 400, 'BAD_ORDER_STATUS')
    if (direction !== undefined && direction !== null && !isDirection(direction))
      return fail(res, 'Chiều không hợp lệ — chỉ nhận Nhập (INBOUND) hoặc Xuất (OUTBOUND)', 400, 'BAD_DIRECTION')

    // ĐỔI NGÀY chỉ cho đơn PENDING (mirror bulkUpdateOrderDate): đơn đã BOOKED/ARRIVED có TmsVehicleSlot
    // gắn DeliverySlot theo ngày cũ — đổi TmsOrder.date ở đây KHÔNG recount slot → booked_count lệch (xe ma).
    // Muốn đổi ngày đơn đã đặt lịch → huỷ đặt lịch (revoke) rồi đặt lại, hoặc dùng luồng đổi lịch chuyên dụng.
    // ⚠️ Gác này TỪNG VÔ HIỆU (probe 04/08): nó soi `TmsOrder.status`, nhưng đặt lịch chỉ đổi
    // `TmsVehicleSlot.status` — BOOKED/ARRIVED là giá trị của DÒNG XE, lệnh thì luôn ở 'PENDING'
    // (chỉ nhận 'DONE' khi kho nhận xác nhận). Nên điều kiện không bao giờ đúng và ngày vẫn đổi được
    // dù đang giữ khung giờ. Phải soi ĐÚNG chỗ giữ chỗ: khung giờ mà dòng xe đang gắn.
    if (date !== undefined && date !== existing.date) {
      const held = (await heldSlotsByOrderId([id])).get(id)
      const heldMsg = slotHeldBlockingDate(held, String(date))
      if (heldMsg) return fail(res, 422, 'BOOKING_SLOT_HELD_DATE', heldMsg)
      if (date < todayVN())
        return fail(res, 'Không thể chuyển sang ngày quá khứ', 400)
    }
    // ĐỔI KHO khi xe đang giữ khung: khung giờ thuộc kho CŨ ⇒ xe chiếm chỗ kho này mà chạy tới kho kia (16/12, TMS-11; cùng luật với đổi ngày)
    if (warehouse_id !== undefined && warehouse_id !== existing.warehouse_id && (await heldSlotsByOrderId([id])).get(id)?.length)
      return fail(res, 422, 'BOOKING_SLOT_HELD_WAREHOUSE', 'Xe của lệnh đang giữ khung giờ ở kho hiện tại — nhả khung giờ trước rồi mới đổi kho.')
    const cancelling = status === 'CANCELLED' && existing.status !== 'CANCELLED', reviving = status !== undefined && status !== 'CANCELLED' && existing.status === 'CANCELLED'
    // `date` là NGÀY NGHIỆP VỤ (chuỗi 'YYYY-MM-DD' giờ VN) nên so thẳng với todayVN() là đúng.
    // `eta` thì KHÁC: nó là MỐC THỜI GIAN (ISO UTC). Cắt 10 ký tự đầu = lấy ngày theo ĐỒNG HỒ UTC
    // rồi đem so với ngày theo ĐỒNG HỒ VN — từ 00:00 đến 07:00 giờ VN, ngày UTC vẫn còn là HÔM QUA,
    // nên MỌI eta trong vài giờ tới đều bị phán "ngày quá khứ" và trả 400.
    // Đo 27/09: chính chỗ này làm bậc full chạy đêm đỏ hai đêm liền (gói 28 chạy lúc 04:48 giờ VN =
    // 21:48 UTC hôm trước, phép [5] `eta=400` rồi kéo sập 6 phép sau). Ca đêm thật cũng dính y vậy:
    // điều vận 1 giờ sáng đặt ETA 4 giờ sáng thì app bảo là quá khứ.
    const etaDay = eta ? vnDayOf(eta) : null
    if (etaDay && etaDay < todayVN())
      return fail(res, 'Dự kiến giao không thể là ngày quá khứ', 400)

    const updates: Record<string, unknown> = { updated_by: user?.name || null, updated_at: now }
    if (date            !== undefined) updates.date            = date
    if (warehouse_id    !== undefined) updates.warehouse_id    = warehouse_id
    if (ncc_id          !== undefined) updates.ncc_id          = ncc_id || null
    if (npp_name        !== undefined) updates.npp_name        = npp_name || null
    if (vehicle_type    !== undefined) updates.vehicle_type    = vehicle_type || null
    if (direction       !== undefined) updates.direction       = direction || null
    if (warehouse_type  !== undefined) updates.warehouse_type  = warehouse_type || null
    if (planned_boxes   !== undefined) updates.planned_boxes   = planned_boxes ?? null
    if (planned_pallets !== undefined) updates.planned_pallets = planned_pallets ?? null
    if (planned_tons    !== undefined) updates.planned_tons    = planned_tons ?? null
    if (gdo_refs        !== undefined) updates.gdo_refs        = gdo_refs || null
    if (notes           !== undefined) updates.notes           = notes || null
    if (status          !== undefined) updates.status          = status
    if (priority        !== undefined) updates.priority        = priority === true || priority === 'true'
    if (eta             !== undefined) updates.eta             = eta || null

    // HUỶ = nhả khung + dòng kế hoạch nhập huỷ theo, một giao dịch khoá lệnh (RPC) — ĐVVT đang đặt khung xen giữa thì hoặc được nhả cùng, hoặc nhận
    // "lệnh đã huỷ". Trước: lệnh đã huỷ vẫn chiếm chỗ của xe thật, và kế hoạch của nó vẫn nằm trong Báo cáo nhập.
    if (cancelling) {
      const { data: cRaw, error: cErr } = await supabase.rpc('tms_order_cancel', { p_id: id, p_actor: user?.name ?? '' })
      if (cErr) return fail(res, cErr)
      const c = (cRaw ?? {}) as { result?: string; plates?: string[] }
      if (c.result === 'NOT_FOUND') return fail(res, 'Không tìm thấy đơn hàng', 404)
      if (c.result === 'VEHICLE_ARRIVED') return fail(res, 409, 'VEHICLE_ARRIVED', 'Xe của lệnh đã đến kho / đã làm hàng — không huỷ lệnh được nữa.')
      for (const p of new Set(c.plates ?? [])) await relinkGatesByPlate(p, id)
      delete updates.status
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('TmsOrder')
      .update(updates).eq('id', id).select('id').maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy đơn hàng', 404)
    // dòng kế hoạch nhập mang ngày + kho riêng (Báo cáo nhập đọc theo dòng) ⇒ đi theo lệnh, như cửa đổi ngày hàng loạt
    const lineSync = { ...(date !== undefined ? { date } : {}), ...(warehouse_id !== undefined ? { warehouse_id } : {}) }
    if (Object.keys(lineSync).length) {
      const { error: lineErr } = await supabase.from('inbound_plan_lines').update({ ...lineSync, updated_by: user?.name || null, updated_at: now }).eq('tms_order_id', id)
      if (lineErr) return fail(res, lineErr)
    }
    // khôi phục lệnh đã huỷ ⇒ dòng kế hoạch bị huỷ CÙNG lệnh sống lại (dòng người huỷ riêng trước đó thì không)
    if (reviving) {
      const { error: lvErr } = await supabase.from('inbound_plan_lines').update({ status: 'ACTIVE', cancel_reason: null, updated_by: user?.name || null, updated_at: now })
        .eq('tms_order_id', id).eq('status', 'CANCELLED').eq('cancel_reason', 'Huỷ cùng lệnh vận chuyển')
      if (lvErr) return fail(res, lvErr)
    }
    const { data: full, error: rErr } = await supabase.from('TmsOrder').select(ORDER_SELECT).eq('id', id).single()
    if (rErr) return fail(res, rErr)
    return ok(res, full)
  } catch (e) { return fail(res, String(e)) }
}

// PATCH /api/tms/orders/bulk-date  — đổi ngày hàng loạt (chỉ PENDING orders)
export async function bulkUpdateOrderDate(req: Request, res: Response) {
  try {
    const { ids, date } = req.body as { ids: string[]; date: string }
    if (!Array.isArray(ids) || !ids.length) return fail(res, 'ids phải là array không rỗng', 400)
    if (!date) return fail(res, 'date là bắt buộc', 400)
    if (date < todayVN()) return fail(res, 'Không thể chuyển sang ngày quá khứ', 400)

    // Chunk ids (300/lượt) + phân trang — ids >1000 mà không chunk thì cap-1000 làm LỌT lệnh khỏi kiểm
    // scope; chunk 500 uuid vẫn cho URL ~18KB → PostgREST từ chối → 500 (verify 26/07 với 1.100 lệnh).
    const ords = await fetchAllByIdChunks(ids, chunk => supabase.from('TmsOrder')
      .select('id, warehouse_id, destination_warehouse_id, origin, order_code, ncc_id, source_type').in('id', chunk).order('id'), 300) as
      { id: string; warehouse_id: string | null; destination_warehouse_id: string | null; origin: string | null; order_code: string | null; ncc_id: string | null; source_type: string | null }[]
    // TMS-07: ĐVVT chỉ đổi ngày lệnh của chính công ty mình (cùng carrierMayTouch của cửa sửa từng lệnh)
    { const cNcc = carrierNccOf(req)
      if (cNcc && (ords ?? []).some(o => !carrierMayTouch(cNcc, o as CarrierOrderRow))) return fail(res, 'Có lệnh thuộc đơn vị vận chuyển khác — không thể đổi ngày', 403) }

    // Scope-write: mọi lệnh trong lô phải thuộc kho trong phạm vi (ASSIGNED). NATIONAL/ĐVVT → bỏ qua.
    const scope = scopeWhIds(req)
    if (scope !== null) {
      const bad = (ords ?? []).some(o => !whInScope(scope, o.warehouse_id, o.destination_warehouse_id))
      if (bad) return fail(res, 'Ngoài phạm vi kho — có lệnh thuộc kho ngoài phạm vi được giao', 403)
    }

    // LỆNH TỰ SINH TỪ KẾ HOẠCH XUẤT = dữ liệu BỊ ĐỘNG (user chốt 03/08): ngày đi theo Kế hoạch xuất
    // (đổi ở tab Kế hoạch xuất — sync cả xe), đổi tay ở đây sẽ bị lượt đồng bộ kế tiếp ghi đè âm thầm.
    // FE đã không cho tick; chặn ở BE là hàng rào thật (mirror updateOrder).
    const derived = (ords ?? []).filter(o => o.origin === 'KHVC')
    if (derived.length)
      return fail(res, 422, 'TMS_PLAN_DERIVED',
        `${derived.length} lệnh TỰ SINH từ Kế hoạch xuất (${derived.slice(0, 3).map(o => o.order_code).join(', ')}${derived.length > 3 ? '…' : ''}) — đổi Ngày xuất ở tab "Kế hoạch xuất" (Dữ liệu bên ngoài), lệnh sẽ tự cập nhật theo.`)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = req.user
    const now = new Date().toISOString()

    // Đơn ĐANG GIỮ KHUNG GIỜ → chặn cả lô (mirror updateOrder). `.eq('status','PENDING')` bên dưới
    // KHÔNG gánh được việc này: đó là trạng thái LỆNH, còn BOOKED/ARRIVED là trạng thái DÒNG XE
    // (probe 04/08 — comment cũ tưởng đã gác, thực tế điều kiện không bao giờ đúng).
    {
      const codeById = new Map((ords ?? []).map(o => [o.id, o.order_code ?? o.id]))
      const held = await heldSlotsByOrderId(ids, codeById)
      const guilty = [...held].filter(([, h]) => slotHeldBlockingDate(h, date)).map(([oid]) => codeById.get(oid))
      if (guilty.length)
        return fail(res, 422, 'BOOKING_SLOT_HELD_DATE',
          `${guilty.length} lệnh đang GIỮ KHUNG GIỜ của ngày khác (${guilty.slice(0, 3).join(', ')}${guilty.length > 3 ? '…' : ''})`
          + ' — nhả khung giờ trước khi đổi ngày, rồi đặt lại khung của ngày mới.')
    }

    // Chỉ đổi ngày đơn PENDING (đơn đã BOOKED/ARRIVED không được đổi → tránh lệch slot booked_count).
    // CHUNK 300: nhồi cả nghìn id vào `.in()` làm URL >40KB → PostgREST từ chối → 500, KHÔNG lệnh nào
    // được đổi (verify 26/07: 1.100 lệnh → 500, đổi 0/1100). Đồng thời `.select('id')` bị cap 1000 dòng
    // ⇒ updatedIds thiếu ⇒ dòng KH của lệnh thứ 1001+ không đổi ngày theo.
    const updatedIds: string[] = []
    for (let i = 0; i < ids.length; i += 300) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await supabase.from('TmsOrder')
        .update({ date, updated_by: user?.name || null, updated_at: now })
        .in('id', ids.slice(i, i + 300))
        .eq('status', 'PENDING')
        .select('id')
      if (error) return fail(res, error)
      updatedIds.push(...((data ?? []) as { id: string }[]).map(o => o.id))
    }

    // Đơn NHẬP: dòng KH (inbound_plan_lines) mang date riêng — đổi theo, không thì lệch ngày đơn vs dòng
    // (báo cáo nhập theo ngày + khóa gộp upload đều bám date của dòng). Đơn xuất không có lines → no-op.
    for (let i = 0; i < updatedIds.length; i += 300) {
      const { error: lineErr } = await supabase.from('inbound_plan_lines')
        .update({ date, updated_by: user?.name || null, updated_at: now })
        .in('tms_order_id', updatedIds.slice(i, i + 300))
      if (lineErr) return fail(res, lineErr)
    }
    return ok(res, { updated: updatedIds.length })
  } catch (e) { return fail(res, String(e)) }
}

// GET /api/tms/orders/:orderId/plan-vs-actual
// So sánh kế hoạch (InboundPlanLine) vs thực tế (InventoryEntry quét) theo từng mã hàng
export async function getPlanVsActual(req: Request, res: Response) {
  try {
    const { orderId } = req.params
    // TmsOrder.id là cột UUID → id rác (`undefined` do FE ghép chuỗi khi state chưa có, `null`,
    // `NaN`) lọt xuống Postgres thành 22P02 rồi controller nuốt ra **500**. Chặn ở rìa: 400 sạch.
    // (Đo 21/08: đúng dạng lỗi `invalid input syntax for type uuid: "undefined"` đã nằm trong
    // error_logs — client gửi id rỗng thì đó là lỗi ĐẦU VÀO, không phải app sập.)
    if (!isUuid(orderId)) return fail(res, 400, 'BAD_ID', 'Mã lệnh vận chuyển không hợp lệ')
    if (!(await guardOrderScope(req, res, orderId))) return   // chống IDOR: chỉ đọc lệnh dính kho trong phạm vi

    // Plan lines (kế hoạch)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: planLines, error: planErr } = await supabase.from('inbound_plan_lines')
      .select('material_id, planned_boxes, planned_pallets, material:Material!material_id(material_code, short_name, material_description, base_unit, entry_unit, units_per_carton)')
      .eq('tms_order_id', orderId)
      .neq('status', 'CANCELLED')
    if (planErr) return fail(res, planErr)

    // ProductionImport records cho order này (kèm no_qr + mode kho nhận để tính "no-QR hiệu lực")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: actualOrders, error: actErr } = await supabase.from('ProductionImport')
      .select('id, material_id, posm_cartons, material:Material!material_id(material_code, short_name, material_description, no_qr_tracking, base_unit, entry_unit, units_per_carton), warehouse:Warehouse!warehouse_id(inventory_mode)')
      .eq('tms_order_id', orderId)
      .neq('status', 'CANCELLED')
    if (actErr) return fail(res, actErr)

    // Thực nhận theo material: mã no-QR hiệu lực (mã no_qr_tracking HOẶC kho nhận QTY) → posm_cartons
    // (pool dùng chung, import_order_id ≠ phiếu nên không khớp InventoryEntry theo phiếu); còn lại → cartons_imported.
    const actualBoxMap = new Map<string, number>() // material_id → tổng thực nhận
    const qrImportIds: string[] = []
    const importMaterialMap = new Map<string, string>() // import_id → material_id
    for (const o of (actualOrders ?? []) as any[]) {
      if (!o.material_id) continue
      importMaterialMap.set(o.id as string, o.material_id as string)
      if (effectiveNoQr(o.material?.no_qr_tracking, o.warehouse?.inventory_mode)) {
        if (o.posm_cartons != null)
          actualBoxMap.set(o.material_id, (actualBoxMap.get(o.material_id) ?? 0) + Number(o.posm_cartons))
      } else {
        qrImportIds.push(o.id as string)
      }
    }
    if (qrImportIds.length > 0) {
      // Phân trang: 1 chuyến chuyển kho có thể >1000 pallet → cap-1000 sẽ cụt tổng thực nhận
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entries = await fetchAllPaged(() => supabase.from('InventoryEntry')
        .select('import_order_id, cartons_imported')
        .in('import_order_id', qrImportIds)
        .order('import_order_id', { ascending: true }))
      for (const e of entries as any[]) {
        const mid = importMaterialMap.get(e.import_order_id as string)
        if (!mid) continue
        actualBoxMap.set(mid, (actualBoxMap.get(mid) ?? 0) + ((e.cartons_imported ?? 0) as number))
      }
    }

    type PVARow = {
      material_code: string; material_name: string
      planned_boxes: number; planned_pallets: number
      actual_boxes: number; actual_pallets: number
    }
    // BASE UNIT: hiển thị = thùng quy đổi; units gom từ material của plan lines + imports
    const pvaUnits = new Map<string, MatUnits | null>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const l of (planLines ?? []) as any[]) if (l.material_id) pvaUnits.set(l.material_id, l.material ?? null)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const o of (actualOrders ?? []) as any[]) if (o.material_id && !pvaUnits.has(o.material_id)) pvaUnits.set(o.material_id, o.material ?? null)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const byMaterial: Record<string, PVARow> = {}

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const line of (planLines ?? []) as any[]) {
      const mid = line.material_id as string
      if (!mid) continue
      if (!byMaterial[mid]) byMaterial[mid] = {
        material_code: line.material?.material_code ?? '',
        material_name: line.material?.short_name ?? line.material?.material_description ?? '',
        planned_boxes: 0, planned_pallets: 0, actual_boxes: 0, actual_pallets: 0,
      }
      byMaterial[mid].planned_boxes   += qtyEntryDecimal((line.planned_boxes ?? 0) as number, pvaUnits.get(mid) ?? null)
      byMaterial[mid].planned_pallets += (line.planned_pallets ?? 0) as number
    }

    // Thêm material chưa có trong plan (phát sinh) + điền actual_boxes từ InventoryEntry
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const order of (actualOrders ?? []) as any[]) {
      const mid = order.material_id as string
      if (!mid) continue
      if (!byMaterial[mid]) byMaterial[mid] = {
        material_code: order.material?.material_code ?? '',
        material_name: order.material?.short_name ?? order.material?.material_description ?? '',
        planned_boxes: 0, planned_pallets: 0, actual_boxes: 0, actual_pallets: 0,
      }
    }
    for (const [mid, boxes] of actualBoxMap.entries()) {
      if (byMaterial[mid]) byMaterial[mid].actual_boxes = qtyEntryDecimal(boxes, pvaUnits.get(mid) ?? null)
    }

    return ok(res, Object.values(byMaterial))
  } catch (e) { return fail(res, String(e)) }
}

// POST /api/tms/orders/material-summary  body: { order_ids: string[] }
// Tổng hợp theo MÃ HÀNG across nhiều đơn (band tra cứu ở danh sách): kế hoạch (inbound_plan_lines)
// vs thực nhận (ProductionImport → InventoryEntry; mã no-QR dùng posm_cartons). Khớp với actual_received của list.
export async function getMaterialSummary(req: Request, res: Response) {
  try {
    let { order_ids } = req.body as { order_ids?: string[] }
    // Lưới Kế hoạch đã PHÂN TRANG → client không còn giữ đủ id đơn NHẬP của bộ lọc. Gửi CỜ bộ lọc
    // (`by_filter`) để BE tự resolve — không nhồi hàng nghìn id qua mạng (luật id-list-url-limits).
    if (!order_ids && (req.body as { by_filter?: boolean }).by_filter) {
      const ctx = getTmsListCtx(req, (req.body as { filter?: Record<string, string> }).filter ?? {})
      if (!ctx.from) return fail(res, 'date_from là bắt buộc', 400)
      if (ctx.blocked) return ok(res, [])
      // Chỉ đơn NHẬP mới có inbound_plan_lines; giao với filter Hướng đang chọn (chọn Xuất → rỗng).
      const dirs = ctx.directions ? (ctx.directions.includes('INBOUND') ? ['INBOUND'] : []) : ['INBOUND']
      if (!dirs.length) return ok(res, [])
      const { data, error } = await supabase.rpc('tms_orders_page', {
        p_offset: 0, p_limit: 2_000_000_000, p_with_stt: false,
        ...tmsRpcFilterParams({ ...ctx, directions: dirs }),
      })
      if (error) throw new Error(error.message)
      order_ids = ((data ?? {}) as { ids?: string[] }).ids ?? []
    }
    if (!Array.isArray(order_ids) || order_ids.length === 0) return ok(res, [])
    // Lọc id không phải UUID trước khi query cột uuid: id rác ("abc"/số/null) → Postgres lỗi cast
    // 22P02 → controller nuốt thành 500 thô (fuzz API 26/07). Lọc xong rỗng → trả [] (không khớp gì).
    const rawIds = uuidList(order_ids)
    if (rawIds.length === 0) return ok(res, [])
    // SCOPE KHO: order_ids do CLIENT truyền → phải cắt về lệnh thuộc kho được giao, không thì user kho A
    // đọc được tổng hợp KH/thực nhận của kho B (IDOR — verify 26/07). Chunk 300 (né URL dài + cap-1000).
    let validIds = rawIds
    // TMS-07: ĐVVT chỉ đọc tổng hợp hàng của lệnh công ty mình
    { const cNcc = carrierNccOf(req)
      if (cNcc) {
        const ords = await fetchAllByIdChunks(rawIds, chunk => supabase.from('TmsOrder').select('id, ncc_id, source_type').in('id', chunk).order('id'), 300) as ({ id: string } & CarrierOrderRow)[]
        const allow = new Set(ords.filter(o => carrierMayTouch(cNcc, o)).map(o => o.id))
        validIds = rawIds.filter(id => allow.has(id))
        if (validIds.length === 0) return ok(res, [])
      } }
    const msScope = scopeWhIds(req)
    if (msScope !== null) {
      const ords = await fetchAllByIdChunks(rawIds, chunk => supabase.from('TmsOrder')
        .select('id, warehouse_id, destination_warehouse_id').in('id', chunk).order('id'), 300) as
        { id: string; warehouse_id: string | null; destination_warehouse_id: string | null }[]
      const allow = new Set((ords ?? []).filter(o => whInScope(msScope, o.warehouse_id, o.destination_warehouse_id)).map(o => o.id))
      validIds = rawIds.filter(id => allow.has(id))
      if (validIds.length === 0) return ok(res, [])
    }

    type Row = { material_id: string; material_code: string; material_name: string; unit: string; planned_boxes: number; actual_boxes: number }
    const byMat: Record<string, Row> = {}
    const sumUnits = new Map<string, MatUnits | null>()   // BASE UNIT: quy đổi thùng khi cộng
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ensure = (mid: string, m: any): Row => {
      if (!sumUnits.has(mid)) sumUnits.set(mid, (m ?? null) as MatUnits | null)
      if (!byMat[mid]) byMat[mid] = {
        material_id: mid,
        material_code: m?.material_code ?? '',
        material_name: m?.short_name ?? m?.material_description ?? '',
        unit: unitCodeOf(m),
        planned_boxes: 0, actual_boxes: 0,
      }
      return byMat[mid]
    }

    // 1) Kế hoạch từ inbound_plan_lines
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const planLines = await fetchAllByIdChunks(validIds, (chunk) => supabase.from('inbound_plan_lines')
      .select('material_id, planned_boxes, material:Material!material_id(material_code, short_name, material_description, base_unit, entry_unit, units_per_carton)')
      .in('tms_order_id', chunk).neq('status', 'CANCELLED').order('material_id', { ascending: true }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const l of planLines as any[]) {
      if (!l.material_id) continue
      ensure(l.material_id, l.material).planned_boxes += qtyEntryDecimal((l.planned_boxes ?? 0) as number, (l.material ?? null) as MatUnits | null)
    }

    // 2) Thực nhận từ ProductionImport (+ InventoryEntry cho mã QR, posm_cartons cho mã no-QR)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const imports = await fetchAllByIdChunks(validIds, (chunk) => supabase.from('ProductionImport')
      .select('id, material_id, posm_cartons, material:Material!material_id(material_code, short_name, material_description, no_qr_tracking, base_unit, entry_unit, units_per_carton), warehouse:Warehouse!warehouse_id(inventory_mode)')
      .in('tms_order_id', chunk).neq('status', 'CANCELLED').order('id', { ascending: true }))
    const qrImportIds: string[] = []
    const importToMat = new Map<string, string>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const imp of imports as any[]) {
      if (!imp.material_id) continue
      const row = ensure(imp.material_id, imp.material)
      importToMat.set(imp.id, imp.material_id)
      if (effectiveNoQr(imp.material?.no_qr_tracking, imp.warehouse?.inventory_mode)) {
        if (imp.posm_cartons != null) row.actual_boxes += qtyEntryDecimal(Number(imp.posm_cartons), (imp.material ?? null) as MatUnits | null)
      } else {
        qrImportIds.push(imp.id)
      }
    }
    if (qrImportIds.length) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entries = await fetchAllByIdChunks(qrImportIds, (chunk) => supabase.from('InventoryEntry')
        .select('import_order_id, cartons_imported').in('import_order_id', chunk).order('import_order_id', { ascending: true }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const e of entries as any[]) {
        const mid = importToMat.get(e.import_order_id as string)
        if (!mid) continue
        byMat[mid].actual_boxes += qtyEntryDecimal((e.cartons_imported ?? 0) as number, sumUnits.get(mid) ?? null)
      }
    }

    const rows = Object.values(byMat)
      .map(r => ({ ...r, diff: r.actual_boxes - r.planned_boxes }))
      .sort((a, b) => b.planned_boxes - a.planned_boxes)
    return ok(res, rows)
  } catch (e) { return fail(res, String(e)) }
}

// GET /api/tms/reports/inbound?date_from=&date_to=&warehouse_id=
// Báo cáo nhập hàng: kế hoạch (inbound_plan_lines) vs thực tế (ProductionImport)
export async function getInboundReport(req: Request, res: Response) {
  try {
    const { date_from, date_to, warehouse_id } = req.query as Record<string, string>
    if (!date_from || !date_to) return fail(res, 'date_from và date_to là bắt buộc', 400)
    // Ngày sai định dạng ("not-a-date", "2026-13-45") → Postgres lỗi cast date → 500 thô (fuzz 26/07)
    const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())
    if (!isDate(date_from) || !isDate(date_to)) return fail(res, 'date_from/date_to phải theo định dạng YYYY-MM-DD', 400)

    // Scope kho + loại hàng (RULE user): chọn "Tất cả" vẫn CHỈ thấy kho/loại được gán —
    // trước đây không cắt gì → non-admin bỏ trống filter là xem được toàn bộ báo cáo nhập.
    const whScope = scopeWhIds(req)
    if (whScope !== null && warehouse_id && !whScope.includes(warehouse_id))
      return fail(res, 'Ngoài phạm vi kho được giao', 403)
    const whIds: string[] | null = warehouse_id ? [warehouse_id] : whScope   // null = không giới hạn
    if (whIds !== null && whIds.length === 0) return ok(res, [])

    // 1. Fetch plan lines với join material, ncc, warehouse — PHÂN TRANG (cap ~1000/response):
    // khoảng ngày rộng có thể vài nghìn dòng KH, không phân trang = báo cáo cắt cụt âm thầm.
    // TRẦN DÒNG: báo cáo trả MẢNG TRẦN 1 dòng/kế hoạch, không phân trang. Đo 28/07: 40.000 dòng
    // KH (1 năm) ⇒ ~12MB, vượt trần 4,5MB của Vercel. Chặn KÈM HƯỚNG DẪN thu hẹp (không cắt âm
    // thầm) — cùng cách đã dùng cho Nghỉ phép / Đăng ký cổng. Mặc định của trang là 30 ngày nên
    // hàng rào này chỉ chạm khi user tự kéo rộng khoảng ngày.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let planLines: any[]
    try {
      const pl = await fetchUpTo(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let q = supabase.from('inbound_plan_lines')
          .select(`
            id, date, warehouse_id, ncc_id, material_id, po_number,
            planned_boxes, tms_order_id, status,
            material:Material!material_id(material_code, short_name, category, base_unit, entry_unit, units_per_carton),
            ncc:TransportCompany!ncc_id(code, name),
            warehouse:Warehouse!warehouse_id(code, name)
          `)
          .gte('date', date_from)
          .lte('date', date_to)
          .neq('status', 'CANCELLED')
          .order('date')
          .order('ncc_id')
          .order('id')
        if (whIds) q = whIds.length === 1 ? q.eq('warehouse_id', whIds[0]) : q.in('warehouse_id', whIds)
        return q
      }, LIST_ROW_CAP)
      if (pl.truncated) return fail(res, LIST_TOO_LARGE_MSG(LIST_ROW_CAP), 400)
      planLines = pl.rows
    } catch (e) { return fail(res, (e as Error).message) }
    // Cắt theo Loại hàng của user (null-inclusive: dòng không khai loại vẫn hiện)
    planLines = planLines.filter((l: any) => categoryAllowed(req, l.material?.category))

    // 2. Collect distinct tms_order_ids từ plan lines
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const orderIds = [...new Set(((planLines ?? []) as any[]).map((l: any) => l.tms_order_id).filter(Boolean))]

    // 3. Fetch ProductionImports từ 2 nguồn:
    //    a) Theo tms_order_id có trong plan lines
    //    b) Theo import_date trong range (bắt orders không có plan line nào)
    const actualMap = new Map<string, number>() // key: `${tms_order_id}/${material_id}` → boxes
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let allImports: any[] = []
    const IMPORT_SELECT = 'id, tms_order_id, material_id, planned_cartons, posm_cartons, import_date, material:Material!material_id(material_code, short_name, category, no_qr_tracking, base_unit, entry_unit, units_per_carton), warehouse:Warehouse!warehouse_id(name, inventory_mode)'

    if (orderIds.length > 0) {
      // Chunk orderIds (URL 414 khi hàng trăm/nghìn lệnh) + phân trang mỗi lô (cap ~1000)
      try {
        allImports = await fetchAllByIdChunks(orderIds, chunk => supabase.from('ProductionImport')
          .select(IMPORT_SELECT)
          .in('tms_order_id', chunk)
          .neq('status', 'CANCELLED')
          .order('id'))
      } catch (e) { return fail(res, (e as Error).message) }
    }

    // Thêm imports theo date range (bắt phát sinh thuần — không nằm trong plan nào) — phân trang
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let dateImports: any[]
    try {
      dateImports = await fetchAllPaged(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let dateQ = supabase.from('ProductionImport')
          .select(IMPORT_SELECT)
          .gte('import_date', date_from)
          .lte('import_date', date_to)
          .neq('status', 'CANCELLED')
          .order('id')
        if (whIds) dateQ = whIds.length === 1 ? dateQ.eq('warehouse_id', whIds[0]) : dateQ.in('warehouse_id', whIds)
        return dateQ
      })
    } catch (e) { return fail(res, (e as Error).message) }

    // Merge + dedup by id
    const seenImportIds = new Set<string>(allImports.map((i: any) => i.id as string))
    for (const imp of (dateImports ?? []) as any[]) {
      if (!seenImportIds.has(imp.id)) {
        seenImportIds.add(imp.id)
        allImports.push(imp)
      }
    }
    // Cắt phiếu nhập theo Loại hàng của user (null-inclusive)
    allImports = allImports.filter((i: any) => categoryAllowed(req, i.material?.category))

    // Fetch InventoryEntry cho tất cả imports
    // Mã không tem (hoặc kho nhận theo số lượng): hàng vào DÒNG TỒN CHUNG, không có pallet nào trỏ về phiếu ⇒ thực nhận là số ghi trên phiếu —
    // cùng luật với ba bảng đối chiếu ở trên (16/12, TMS-11: báo cáo này từng quên nên mã không tem luôn "thực nhận 0" dù đã nhận đủ)
    const noQr = (i: any) => effectiveNoQr(i.material?.no_qr_tracking, i.warehouse?.inventory_mode)
    for (const i of allImports) if (noQr(i) && i.posm_cartons != null) {
      const key = `${i.tms_order_id}/${i.material_id}`
      actualMap.set(key, (actualMap.get(key) ?? 0) + Number(i.posm_cartons))
    }
    const importIds = allImports.filter((i: any) => !noQr(i)).map((i: any) => i.id as string)
    const importMeta = new Map<string, { tms_order_id: string; material_id: string }>()
    for (const i of allImports) {
      importMeta.set(i.id, { tms_order_id: i.tms_order_id, material_id: i.material_id })
    }

    if (importIds.length > 0) {
      // CHUNK 300 id — trước đây nhồi CẢ tập importIds vào MỘT `.in()`: khoảng ngày rộng có
      // 40.000 phiếu nhập ⇒ URL ~1,5MB, PostgREST đứt kết nối → 500 "Lỗi hệ thống" sau 43s
      // (đo 28/07). Trần thật là ~300 id uuid/URL (memory id-list-url-limits) — `fetchAllPaged`
      // chỉ phân trang KẾT QUẢ, không chia nhỏ FILTER nên không đỡ được.
      // Dùng helper DÙNG CHUNG (chunk 300 + các lô chạy SONG SONG). Bản `fetchAllByIdChunks` cục
      // bộ trong file này chunk 100 và chạy TUẦN TỰ ⇒ 4.400 phiếu = 44 lượt nối tiếp (đo: 10,3s).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entries = await fetchByIdChunks(importIds, chunk => supabase.from('InventoryEntry')
        .select('import_order_id, cartons_imported')
        .in('import_order_id', chunk)
        .order('import_order_id', { ascending: true }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const e of entries as any[]) {
        const meta = importMeta.get(e.import_order_id)
        if (!meta) continue
        const key = `${meta.tms_order_id}/${meta.material_id}`
        actualMap.set(key, (actualMap.get(key) ?? 0) + ((e.cartons_imported ?? 0) as number))
      }
    }

    // 4. Build TmsOrder context map từ plan lines (để dùng cho phát sinh rows)
    const orderInfoMap = new Map<string, { date: string; warehouse_name: string; ncc_code: string; ncc_name: string }>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const line of (planLines ?? []) as any[]) {
      if (line.tms_order_id && !orderInfoMap.has(line.tms_order_id)) {
        orderInfoMap.set(line.tms_order_id, {
          date: line.date as string,
          warehouse_name: (line.warehouse?.name ?? line.warehouse_id) as string,
          ncc_code: (line.ncc?.code ?? '') as string,
          ncc_name: (line.ncc?.name ?? '') as string,
        })
      }
    }
    // Bổ sung orderInfoMap cho orders không có plan line (lấy từ import_date và warehouse)
    for (const imp of allImports) {
      if (!imp.tms_order_id || orderInfoMap.has(imp.tms_order_id)) continue
      orderInfoMap.set(imp.tms_order_id, {
        date: (imp.import_date ?? '') as string,
        warehouse_name: (imp.warehouse?.name ?? '') as string,
        ncc_code: '',
        ncc_name: '',
      })
    }

    // 5. Build report rows từ plan lines (kế hoạch)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const planLineKeys = new Set<string>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = ((planLines ?? []) as any[]).map((line: any) => {
      const actualKey = line.tms_order_id && line.material_id
        ? `${line.tms_order_id}/${line.material_id}` : null
      if (actualKey) planLineKeys.add(actualKey)
      const actual_boxes = qtyEntryDecimal(actualKey ? (actualMap.get(actualKey) ?? 0) : 0, (line.material ?? null) as MatUnits | null)
      const planned = qtyEntryDecimal((line.planned_boxes ?? 0) as number, (line.material ?? null) as MatUnits | null)
      return {
        plan_line_id: line.id as string,
        date: line.date as string,
        warehouse_name: (line.warehouse?.name ?? line.warehouse_id) as string,
        po_number: (line.po_number ?? '') as string,
        ncc_code: (line.ncc?.code ?? '') as string,
        ncc_name: (line.ncc?.name ?? '') as string,
        material_code: (line.material?.material_code ?? '') as string,
        material_name: (line.material?.short_name ?? '') as string,
        unit: unitCodeOf(line.material as MatUnits | null),
        material_category: (line.material?.category ?? '') as string,
        planned_boxes: planned,
        actual_boxes,
        pct: planned > 0 ? Math.round((actual_boxes / planned) * 100) : null,
        note: null as string | null,
      }
    })

    // 6. Phát sinh: ProductionImport không có trong plan lines (kể cả chưa quét — planned_cartons > 0)
    const phatSinhSeen = new Set<string>()
    for (const imp of allImports) {
      if (!imp.tms_order_id || !imp.material_id) continue
      const key = `${imp.tms_order_id}/${imp.material_id}`
      if (planLineKeys.has(key) || phatSinhSeen.has(key)) continue
      const actual_boxes = qtyEntryDecimal(actualMap.get(key) ?? 0, (imp.material ?? null) as MatUnits | null)
      const planned_cartons = qtyEntryDecimal((imp.planned_cartons ?? 0) as number, (imp.material ?? null) as MatUnits | null)
      if (actual_boxes === 0 && planned_cartons === 0) continue
      phatSinhSeen.add(key)
      const info = orderInfoMap.get(imp.tms_order_id) ?? { date: '', warehouse_name: '', ncc_code: '', ncc_name: '' }
      rows.push({
        plan_line_id: '',
        date: info.date,
        warehouse_name: info.warehouse_name,
        po_number: '',
        ncc_code: info.ncc_code,
        ncc_name: info.ncc_name,
        material_code: (imp.material?.material_code ?? '') as string,
        material_name: (imp.material?.short_name ?? '') as string,
        unit: unitCodeOf(imp.material as MatUnits | null),
        material_category: (imp.material?.category ?? '') as string,
        planned_boxes: planned_cartons,
        actual_boxes,
        pct: planned_cartons > 0 && actual_boxes > 0 ? Math.round(actual_boxes / planned_cartons * 100) : null,
        note: 'Phát sinh',
      })
    }

    return ok(res, rows)
  } catch (e) { return fail(res, String(e)) }
}

// POST /api/tms/orders/:id/confirm-receipt  — NPP xác nhận nhận hàng → tạo ProductionImport
// NSX breakdown từ tem đã quét xuất ở kho nguồn: material_id → các dòng (NSX, Σ thùng, số pallet).
// Kho nhận QTY_DATE dùng để tách 1 phiếu nhập / (mã × NSX) — người nhận không phải nhìn tem gõ NSX,
// và 1 lần 1 mã nhận được NHIỀU date. Hàng no-QR (tem không có / production_date null) → dòng nsx=null.
type TransferNsxLine = { nsx: string | null; cartons: number; pallets: number }
async function transferNsxBreakdown(
  items: { id: string; material_id: string | null }[],
  materialCodeById: Map<string, string | null>,
): Promise<Map<string, TransferNsxLine[]>> {
  const itemMat = new Map(items.map(i => [i.id, i.material_id]))
  const scans = await fetchAllByIdChunks(items.map(i => i.id), chunk => supabase.from('OutboundScanEntry')
    .select('item_id, pallet_code, cartons_scanned, production_date').in('item_id', chunk).order('id'))
  const byKey = new Map<string, { material_id: string; nsx: string | null; cartons: number; palletCodes: Set<string> }>()
  for (const s of (scans ?? []) as { item_id: string; pallet_code: string | null; cartons_scanned: number | null; production_date: string | null }[]) {
    const mid = itemMat.get(s.item_id)
    if (!mid) continue
    const nsx = s.production_date ? String(s.production_date).slice(0, 10) : null
    const key = `${mid}|${nsx ?? ''}`
    const cur = byKey.get(key) ?? { material_id: mid, nsx, cartons: 0, palletCodes: new Set<string>() }
    cur.cartons += Number(s.cartons_scanned) || 0
    // Đếm pallet thật để đối chiếu tem khi nhận (hàng no-QR ghi pallet_code = mã hàng → không phải tem)
    if (s.pallet_code && s.pallet_code !== materialCodeById.get(mid)) cur.palletCodes.add(s.pallet_code)
    byKey.set(key, cur)
  }
  const out = new Map<string, TransferNsxLine[]>()
  for (const g of byKey.values()) {
    if (g.cartons <= 0) continue
    const list = out.get(g.material_id) ?? []
    list.push({ nsx: g.nsx, cartons: g.cartons, pallets: g.palletCodes.size })
    out.set(g.material_id, list)
  }
  for (const list of out.values()) list.sort((a, b) => ((a.nsx ?? '9999-99-99') < (b.nsx ?? '9999-99-99') ? -1 : 1))
  return out
}

export async function confirmTransferReceipt(req: Request, res: Response) {
  let claimRelease: (() => PromiseLike<unknown>) | null = null
  try {
    const { id } = req.params
    const t = new Date().toISOString()
    if (!(await guardOrderScope(req, res, id))) return

    const { data: tmsOrder } = await supabase.from('TmsOrder')
      .select('id, eta, destination_warehouse_id, transfer_gdo_id, warehouse:Warehouse!destination_warehouse_id(id, code, name, parent_warehouse_id, inventory_mode)')
      .eq('id', id).single()
    if (!tmsOrder) return fail(res, 'Không tìm thấy lệnh chuyển kho', 404)
    if (!tmsOrder.transfer_gdo_id) return fail(res, 'Lệnh này không phải lệnh chuyển kho', 400)
    if (!tmsOrder.destination_warehouse_id) return fail(res, 'Lệnh chưa có kho nhận', 400)
    if (!(await guardReceiverScope(req, res, tmsOrder.destination_warehouse_id as string))) return

    const gdoId = tmsOrder.transfer_gdo_id as string
    const nppWh = tmsOrder.warehouse as unknown as { id: string; code: string; name: string; parent_warehouse_id: string | null; inventory_mode: string | null }

    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('id, status, transfer_status, warehouse_id').eq('id', gdoId).single()
    if (!gdo) return fail(res, 'Không tìm thấy GDO', 404)
    if (gdo.transfer_status === 'DELIVERED') return fail(res, 'GDO này đã được xác nhận giao', 409)
    if (gdo.transfer_status !== 'IN_TRANSIT') return fail(res, 'GDO phải ở trạng thái Đang giao trước khi xác nhận', 400)
    // Kho xuất đang gỡ hoàn thành để sửa (lệnh giữ lại để không mất booking) → chờ chốt lại mới cho nhận
    if (gdo.status !== 'COMPLETED')
      return fail(res, 'Kho xuất đang sửa đơn (đã bỏ hoàn thành) — chờ kho xuất hoàn thành lại rồi mới nhận hàng', 409)

    // Gác ĐVVT booking: phải đủ Biển số + SĐT lái xe + Giờ xe tới (ETA) mới cho NPP nhận hàng.
    // MIỄN gác khi hai kho là cặp cha ↔ kho phụ, CẢ HAI CHIỀU (cùng khuôn viên — xe nâng/đẩy tay, không có xe tải).
    const srcWhId = (gdo as { warehouse_id?: string | null }).warehouse_id
    const { data: srcWh, error: srcErr } = srcWhId
      ? await supabase.from('Warehouse').select('id, parent_warehouse_id').eq('id', srcWhId).maybeSingle() : { data: null, error: null }
    if (srcErr) return fail(res, srcErr)
    if (!isInSitePair(srcWh as { id: string; parent_warehouse_id: string | null } | null, nppWh)) {
      const { data: bkSlots } = await supabase.from('TmsVehicleSlot')
        .select('license_plate, driver_phone').eq('order_id', id)
      const bk = ((bkSlots ?? []) as { license_plate: string | null; driver_phone: string | null }[])[0]
      if (!bk?.license_plate?.trim() || !bk?.driver_phone?.trim() || !tmsOrder.eta)
        return fail(res, 'Cần ĐVVT booking (đủ Biển số, SĐT lái xe, Giờ xe tới) trước khi nhận hàng', 400)
    }

    const { count: existing } = await supabase.from('ProductionImport')
      .select('id', { count: 'exact', head: true }).eq('from_gdo_id', gdoId).neq('status', 'CANCELLED')
    if (existing && existing > 0) return fail(res, 'Đã tạo phiếu nhập cho lô hàng này rồi', 409)

    // CHỐT NHẬN NGUYÊN TỬ: nhiều người cùng bấm Nhận → chỉ 1 request thắng CAS IN_TRANSIT→RECEIVING
    // (check-then-act ở trên không đủ — 5 request đồng thời từng tạo 3 bộ phiếu trùng).
    const { data: claimed } = await supabase.from('GroupDeliveryOrder')
      .update({ transfer_status: 'RECEIVING', updated_at: t })
      .eq('id', gdoId).eq('transfer_status', 'IN_TRANSIT').select('id')
    if (!claimed?.length) return fail(res, 'Đã có người khác bắt đầu nhận lô hàng này', 409)
    // TMS-08 (14/12): mọi lối thoát SAU khi chiếm phải nhả về IN_TRANSIT — bản cũ trả 400 (0 DO / 0 mã) mà chuyến kẹt "Đang nhận"
    const releaseClaim = () => supabase.from('GroupDeliveryOrder').update({ transfer_status: 'IN_TRANSIT', updated_at: new Date().toISOString() })
      .eq('id', gdoId).eq('transfer_status', 'RECEIVING')
    claimRelease = releaseClaim

    const dos = await fetchAllPaged(() => supabase.from('OutboundDelivery')
      .select('id').eq('gdo_id', gdoId).order('id'))
    const doIds: string[] = (dos ?? []).map((d: { id: string }) => d.id)
    if (!doIds.length) { await releaseClaim(); return fail(res, 'GDO không có đơn giao hàng', 400) }

    // Phiếu nhập tách từ list này — thiếu item (cap-1000) = có mã KHÔNG được tạo phiếu nhận → chunk + phân trang
    const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
      .select('id, material_id, cartons_ordered, material_type, material:Material(category, material_code)')
      .in('do_id', chunk).order('id'))

    const matMap = new Map<string, { material_id: string; cartons: number; category: string | null; material_code: string | null }>()
    for (const item of (items ?? []) as any[]) {
      if (!item.material_id) continue
      if (!matMap.has(item.material_id))
        matMap.set(item.material_id, { material_id: item.material_id, cartons: 0, category: item.material?.category ?? null, material_code: item.material?.material_code ?? null })
      matMap.get(item.material_id)!.cartons += item.cartons_ordered || 0
    }
    if (!matMap.size) { await releaseClaim(); return fail(res, 'GDO không có mặt hàng hợp lệ', 400) }

    // Kho nhận QTY_DATE: tách phiếu theo (mã × NSX) kế thừa từ tem quét xuất — Σ thùng theo THỰC QUÉT
    // từng NSX; mã không có tem quét (GDO cũ) → giữ 1 phiếu theo KH, NSX gõ tay lúc nhận.
    type ImportLine = { material_id: string; cartons: number; pallets: number; category: string | null; nsx: string | null }
    let importLines: ImportLine[] = [...matMap.values()]
      .map(m => ({ material_id: m.material_id, cartons: m.cartons, pallets: 0, category: m.category, nsx: null }))
    if (nppWh.inventory_mode === 'QTY_DATE') {
      const matCodeById = new Map([...matMap.values()].map(m => [m.material_id, m.material_code]))
      const nsxByMat = await transferNsxBreakdown(
        ((items ?? []) as { id: string; material_id: string | null }[]).map(i => ({ id: i.id, material_id: i.material_id })),
        matCodeById)
      importLines = [...matMap.values()].flatMap(m => {
        const lines = nsxByMat.get(m.material_id)
        if (!lines?.length)
          return [{ material_id: m.material_id, cartons: m.cartons, pallets: 0, category: m.category, nsx: null as string | null }]
        return lines.map(l => ({ material_id: m.material_id, cartons: l.cartons, pallets: l.pallets, category: m.category, nsx: l.nsx }))
      })
    }

    const vnDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const [vy, vm, vd] = vnDate.split('-')
    const ddmmyy = `${vd}${vm}${vy.slice(2)}`
    const importPrefix = `${nppWh.code}_N_${ddmmyy}_`
    // Đánh số phiếu: retry+jitter khi trùng số với lệnh KHÁC nhận cùng kho cùng lúc (23505)
    let created = 0
    let lastErr: string | null = null
    for (let attempt = 0; attempt < 8; attempt++) {
      const maxSeq = await maxSeqFor('ProductionImport', 'import_code', importPrefix)

      const toInsert = importLines.map((m, idx) => ({
        id: randomUUID(),
        import_code: `${importPrefix}${String(maxSeq + idx + 1).padStart(2, '0')}`,
        warehouse_id: tmsOrder.destination_warehouse_id,
        material_id: m.material_id,
        planned_cartons: m.cartons,
        planned_pallets: m.pallets,
        status: 'OPEN',
        source_type: 'TRANSFER',
        warehouse_type: m.category ?? null,
        import_date: vnDate,
        from_gdo_id: gdoId,
        tms_order_id: id,
        transfer_production_date: m.nsx,
        updated_at: t,
      }))
      const { error: insertError } = await supabase.from('ProductionImport').insert(toInsert)
      if (!insertError) { created = toInsert.length; lastErr = null; break }
      lastErr = insertError.message
      if (insertError.code !== '23505') break
      await new Promise(r => setTimeout(r, 15 + Math.floor(Math.random() * (40 + attempt * 25))))
    }
    if (lastErr) {
      // Không tạo được phiếu → NHẢ chốt nhận (trả IN_TRANSIT) để người khác/lần sau nhận lại được
      await supabase.from('GroupDeliveryOrder')
        .update({ transfer_status: 'IN_TRANSIT', updated_at: new Date().toISOString() })
        .eq('id', gdoId).eq('transfer_status', 'RECEIVING')
      return fail(res, `Lỗi tạo phiếu nhập: ${lastErr}`, 500)
    }
    claimRelease = null   // đã có phiếu — lỗi sau đây không được trả chuyến về Đang giao

    return ok(res, { created })
  } catch (e) { if (claimRelease) await claimRelease(); return fail(res, String(e)) }
}

// POST /api/tms/orders/:id/create-one-inbound — tạo phiếu nhập cho 1 mã hàng bị thiếu
export async function createOneInbound(req: Request, res: Response) {
  try {
    const { id } = req.params
    // production_date + planned_cartons (tùy chọn): THÊM 1 dòng NSX mới cho mã ở kho QTY_DATE
    // (hàng về có NSX ngoài dữ liệu quét xuất) — trùng (mã × NSX) mới chặn, khác NSX vẫn thêm được.
    const { material_id, production_date, planned_cartons } = req.body as { material_id: string; production_date?: string | null; planned_cartons?: number | null }
    if (!material_id) return fail(res, 'Thiếu material_id', 400)
    const manualNsx = /^\d{4}-\d{2}-\d{2}$/.test(String(production_date ?? '')) ? String(production_date).slice(0, 10) : null
    if (!(await guardOrderScope(req, res, id))) return

    const t = new Date().toISOString()
    const { data: tmsOrder } = await supabase.from('TmsOrder')
      .select('id, destination_warehouse_id, transfer_gdo_id, warehouse:Warehouse!destination_warehouse_id(id, code, inventory_mode)')
      .eq('id', id).single()
    if (!tmsOrder) return fail(res, 'Không tìm thấy lệnh chuyển kho', 404)
    if (!tmsOrder.transfer_gdo_id) return fail(res, 'Lệnh không phải chuyển kho', 400)
    if (!tmsOrder.destination_warehouse_id) return fail(res, 'Lệnh chưa có kho nhận', 400)
    if (!(await guardReceiverScope(req, res, tmsOrder.destination_warehouse_id as string))) return

    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('id, transfer_status').eq('id', tmsOrder.transfer_gdo_id).single()
    if (!gdo || gdo.transfer_status !== 'RECEIVING')
      return fail(res, 'GDO phải đang ở trạng thái Đang nhận', 400)

    // Kiểm tra trùng: thêm dòng NSX cụ thể → chặn theo (mã × NSX); tạo lại phiếu mã thiếu → chặn theo mã
    let dupQ = supabase.from('ProductionImport')
      .select('id').eq('tms_order_id', id).eq('material_id', material_id).neq('status', 'CANCELLED')   // TMS-08: phiếu đã huỷ không tính trùng
    if (manualNsx) dupQ = dupQ.eq('transfer_production_date', manualNsx)
    const { data: existing } = await dupQ
    if ((existing ?? []).length > 0)
      return fail(res, manualNsx ? `Đã có dòng nhận NSX ${manualNsx} cho mã hàng này` : 'Đã có phiếu nhập cho mã hàng này', 409)

    // Lấy planned_cartons từ GDO outbound items
    const { data: dos } = await supabase.from('OutboundDelivery')
      .select('id').eq('gdo_id', tmsOrder.transfer_gdo_id)
    const doIds = (dos ?? []).map((d: { id: string }) => d.id)
    let plannedCartons = 0
    let matItems: { id: string; material_id: string | null }[] = []
    if (doIds.length > 0) {
      const { data: items } = await supabase.from('OutboundItem')
        .select('id, cartons_ordered').in('do_id', doIds).eq('material_id', material_id)
      plannedCartons = (items ?? []).reduce((s: number, i: { cartons_ordered: number }) => s + (i.cartons_ordered || 0), 0)
      matItems = ((items ?? []) as { id: string }[]).map(i => ({ id: i.id, material_id }))
    }

    // Lấy category của material
    const { data: mat } = await supabase.from('Material')
      .select('category, material_code').eq('id', material_id).maybeSingle()

    // Thêm dòng NSX cụ thể (gõ tay) → 1 phiếu đúng NSX đó; còn lại: kho QTY_DATE tách theo tem quét xuất
    const destMode = (tmsOrder.warehouse as unknown as { inventory_mode?: string | null })?.inventory_mode ?? null
    let lines: TransferNsxLine[] = [{ nsx: null, cartons: plannedCartons, pallets: 0 }]
    if (manualNsx) {
      lines = [{ nsx: manualNsx, cartons: Math.max(0, Number(planned_cartons) || 0), pallets: 0 }]
    } else if (destMode === 'QTY_DATE' && matItems.length) {
      const nsxByMat = await transferNsxBreakdown(matItems, new Map([[material_id, (mat as any)?.material_code ?? null]]))
      const found = nsxByMat.get(material_id)
      if (found?.length) lines = found
    }

    // Generate import_code
    const vnDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const [vy, vm, vd] = vnDate.split('-')
    const ddmmyy = `${vd}${vm}${vy.slice(2)}`
    const whCode = (tmsOrder.warehouse as unknown as { code: string })?.code ?? 'XX'
    const prefix = `${whCode}_N_${ddmmyy}_`
    const maxSeq = await maxSeqFor('ProductionImport', 'import_code', prefix)
    // Hàng NPP chuyển về đã gắn lý do trả cho chuyến ⇒ phiếu thêm KẾ THỪA lý do / ghi chú / đợt (C107)
    const { data: tagged } = await supabase.from('ProductionImport').select('return_reason_code, return_note, recall_id')
      .eq('from_gdo_id', tmsOrder.transfer_gdo_id).neq('status', 'CANCELLED').not('return_reason_code', 'is', null).limit(1).maybeSingle()

    const { data: created, error } = await supabase.from('ProductionImport').insert(lines.map((l, idx) => ({
      id:              randomUUID(),
      import_code:     `${prefix}${String(maxSeq + idx + 1).padStart(2, '0')}`,
      warehouse_id:    tmsOrder.destination_warehouse_id,
      material_id,
      planned_cartons: l.cartons || null,
      planned_pallets: l.pallets,
      status:          'OPEN',
      source_type:     'TRANSFER',
      warehouse_type:  (mat as any)?.category ?? null,
      import_date:     vnDate,
      from_gdo_id:     tmsOrder.transfer_gdo_id,
      tms_order_id:    id,
      transfer_production_date: l.nsx,
      ...(tagged ?? {}),
      updated_at:      t,
    }))).select('id, import_code, status, material_id')
    if (error) throw error

    return ok(res, created, 201)
  } catch (e) { return fail(res, String(e)) }
}

// POST /api/tms/orders/:id/cancel-receipt
export async function cancelTransferReceipt(req: Request, res: Response) {
  try {
    const { id } = req.params
    const t = new Date().toISOString()
    if (!(await guardOrderScope(req, res, id))) return

    const { data: tmsOrder } = await supabase.from('TmsOrder')
      .select('id, transfer_gdo_id, destination_warehouse_id').eq('id', id).single()
    if (!tmsOrder) return fail(res, 'Không tìm thấy lệnh chuyển kho', 404)
    if (!tmsOrder.transfer_gdo_id) return fail(res, 'Lệnh này không phải lệnh chuyển kho', 400)
    if (!(await guardReceiverScope(req, res, (tmsOrder as { destination_warehouse_id?: string | null }).destination_warehouse_id ?? null))) return

    const gdoId = tmsOrder.transfer_gdo_id as string

    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('id, transfer_status').eq('id', gdoId).single()
    if (!gdo) return fail(res, 'Không tìm thấy GDO', 404)
    if (gdo.transfer_status !== 'RECEIVING') return fail(res, 'Lệnh không ở trạng thái Đang nhận', 400)

    // Không cho phép hủy nếu còn phiếu nhập đang hoạt động (OPEN hoặc COMPLETED)
    // NPP phải tự hủy/hoàn thành từng phiếu qua module Nhập kho trước
    const { count: activeCount } = await supabase.from('ProductionImport')
      .select('id', { count: 'exact', head: true })
      .eq('from_gdo_id', gdoId).neq('status', 'CANCELLED')
    if (activeCount && activeCount > 0)
      return fail(res, `Còn ${activeCount} phiếu nhập đang hoạt động — hủy từng phiếu ở module Nhập kho trước`, 409)

    // Reset GDO về IN_TRANSIT
    await supabase.from('GroupDeliveryOrder')
      .update({ transfer_status: 'IN_TRANSIT', updated_at: t }).eq('id', gdoId)

    return ok(res, { cancelled: true })
  } catch (e) { return fail(res, String(e)) }
}

// POST /api/tms/orders/:id/self-complete — booking SELF (kho nhận NONE / khách ngoài OTHER): tài xế TỰ HOÀN THÀNH.
// KHÔNG nhận-quét, KHÔNG tạo tồn/ProductionImport — chỉ đánh dấu đã giao: GDO.transfer_status=DELIVERED + TmsOrder.status=DONE.
export async function selfCompleteTransfer(req: Request, res: Response) {
  try {
    const { id } = req.params
    const t = new Date().toISOString()
    if (!(await guardOrderScope(req, res, id))) return

    const { data: tmsOrder } = await supabase.from('TmsOrder')
      .select('id, eta, delivery_mode, transfer_gdo_id').eq('id', id).single()
    if (!tmsOrder) return fail(res, 'Không tìm thấy lệnh chuyển kho', 404)
    if (!tmsOrder.transfer_gdo_id) return fail(res, 'Lệnh này không phải lệnh chuyển kho', 400)
    if (tmsOrder.delivery_mode !== 'SELF') return fail(res, 'Lệnh này cần nhận-quét, không thể tự hoàn thành', 400)

    const gdoId = tmsOrder.transfer_gdo_id as string
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('id, status, transfer_status').eq('id', gdoId).single()
    if (!gdo) return fail(res, 'Không tìm thấy GDO', 404)
    if (gdo.transfer_status === 'DELIVERED') return fail(res, 'Đã hoàn thành giao hàng', 409)
    if (gdo.transfer_status !== 'IN_TRANSIT') return fail(res, 'GDO phải ở trạng thái Đang giao', 400)
    // Kho xuất đang gỡ hoàn thành để sửa → chờ chốt lại mới cho tài xế tự hoàn thành
    if (gdo.status !== 'COMPLETED')
      return fail(res, 'Kho xuất đang sửa đơn (đã bỏ hoàn thành) — chờ kho xuất hoàn thành lại rồi mới hoàn thành giao', 409)

    // Gác ĐVVT booking: đủ Biển số + SĐT lái xe + Giờ xe tới (giờ giao) mới cho Hoàn thành.
    const { data: bkSlots } = await supabase.from('TmsVehicleSlot')
      .select('license_plate, driver_phone').eq('order_id', id)
    const bk = ((bkSlots ?? []) as { license_plate: string | null; driver_phone: string | null }[])[0]
    if (!bk?.license_plate?.trim() || !bk?.driver_phone?.trim() || !tmsOrder.eta)
      return fail(res, 'Cần ĐVVT booking (đủ Biển số, SĐT lái xe, Giờ xe tới) trước khi hoàn thành', 400)

    await supabase.from('TmsOrder').update({ status: 'DONE', completed_at: t, updated_at: t }).eq('id', id)
    await supabase.from('GroupDeliveryOrder').update({ transfer_status: 'DELIVERED', updated_at: t }).eq('id', gdoId)
    return ok(res, { completed: true })
  } catch (e) { return fail(res, String(e)) }
}

// GET /api/tms/orders/:id/plan-goods — DÒNG HÀNG của lệnh XUẤT theo Số xe (order_code = group_code
// chuyến Xuất), lấy từ Kế hoạch xuất + VL06O (user chốt 03/08). CHỈ ĐỂ ĐỌC cho điều vận biết xe chở
// gì khi booking — chuyến chờ dữ liệu SAP thì trả danh sách DO đang thiếu, KHÔNG chặn booking nào.
export async function getPlanGoods(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardOrderScope(req, res, id))) return   // chống IDOR: chỉ đọc lệnh dính kho trong phạm vi

    const { data: order } = await supabase.from('TmsOrder')
      .select('id, order_code, direction, origin').eq('id', id).maybeSingle()
    if (!order) return fail(res, 'Không tìm thấy lệnh', 404)
    const empty = { gdo_status: null, awaiting_sap: false, awaiting_dos: [] as string[], plan_dropped: false, lines: [] as unknown[] }
    if (!order.order_code || order.direction !== 'OUTBOUND') return ok(res, empty)

    // Khớp theo Số xe — lệnh Excel luồng cũ nếu trùng Số xe với chuyến Xuất cũng thấy được hàng
    const { data: gdo } = await supabase.from('GroupDeliveryOrder')
      .select('id, status, awaiting_sap, awaiting_dos, plan_dropped')
      .eq('group_code', order.order_code).order('id').limit(1).maybeSingle()
    if (!gdo) return ok(res, empty)

    const dos = await fetchAllPaged(() => supabase.from('OutboundDelivery')
      .select('id, delivery_code, distributor_name').eq('gdo_id', gdo.id).order('id'))
    const doIds = (dos ?? []).map((d: { id: string }) => d.id)
    const items = doIds.length
      ? await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
          .select('do_id, cartons_ordered, cartons_scanned, od_refs, material_code_raw, material:Material(material_code, short_name, base_unit, entry_unit, units_per_carton)')
          .in('do_id', chunk).order('id'))
      : []
    const doById = new Map((dos ?? []).map((d: { id: string; delivery_code: string | null; distributor_name: string | null }) => [d.id, d]))
    const lines = (items ?? []).map((it: {
      do_id: string; cartons_ordered: number | null; cartons_scanned: number | null
      od_refs: unknown[] | null; material_code_raw: string | null
      material: { material_code: string; short_name: string | null; base_unit: string | null; entry_unit: string | null; units_per_carton: number | null } | null
    }) => {
      const d = doById.get(it.do_id) as { delivery_code: string | null; distributor_name: string | null } | undefined
      // od_refs = mảng OBJECT {od_number, od_item, qty_base} (liên kết ngược dòng OD) — bóc SỐ DO,
      // đừng đưa nguyên object lên FE (in ra "[object Object]", bắt được khi verify sống 03/08)
      const refs = [...new Set(((it.od_refs ?? []) as unknown[])
        .map(r => typeof r === 'string' ? r : (r as { od_number?: string } | null)?.od_number)
        .filter(Boolean))] as string[]
      return {
        do_refs: (refs.length ? refs : [d?.delivery_code]).filter(Boolean),
        npp: d?.distributor_name ?? null,
        material_code: it.material?.material_code ?? it.material_code_raw,
        material_name: it.material?.short_name ?? null,
        qty_base: Number(it.cartons_ordered ?? 0),          // BASE — FE quy đổi thùng+hộp per-mã
        scanned_base: Number(it.cartons_scanned ?? 0),
        base_unit: it.material?.base_unit ?? null,
        entry_unit: it.material?.entry_unit ?? null,
        units_per_carton: it.material?.units_per_carton ?? null,
      }
    })
    return ok(res, {
      gdo_status: gdo.status, awaiting_sap: gdo.awaiting_sap === true,
      awaiting_dos: (gdo.awaiting_dos ?? []) as string[], plan_dropped: gdo.plan_dropped === true, lines,
    })
  } catch (e) { return fail(res, String(e)) }
}

// GET /api/tms/orders/:id/transfer-goods
export async function getTransferGoods(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardOrderScope(req, res, id))) return   // chống IDOR: chỉ đọc lệnh dính kho trong phạm vi

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: tmsOrder } = await supabase.from('TmsOrder')
      .select('id, transfer_gdo_id').eq('id', id).maybeSingle()
    if (!tmsOrder) return fail(res, 'Không tìm thấy lệnh', 404)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: planLines } = await supabase.from('inbound_plan_lines')
      .select('material_id, planned_boxes, material:Material(id, material_code, short_name, base_unit, entry_unit, units_per_carton)')
      .eq('tms_order_id', id)
      .neq('status', 'CANCELLED')

    if (!(planLines ?? []).length) return ok(res, [])

    // Pallet xuất từ kho nguồn: GDO → OutboundDelivery → OutboundItem → OutboundScanEntry
    type OutPallet = { pallet_code: string; cartons_outbound: number }
    const outPalletsByMat = new Map<string, Map<string, OutPallet>>()

    if (tmsOrder.transfer_gdo_id) {
      const dos = await fetchAllPaged(() => supabase.from('OutboundDelivery')
        .select('id').eq('gdo_id', tmsOrder.transfer_gdo_id).order('id'))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const doIds = (dos ?? []).map((d: any) => d.id as string)

      if (doIds.length) {
        // Bảng đối chiếu pallet xuất↔nhận — thiếu item (cap-1000) = scan không map được mã → chunk + phân trang
        const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
          .select('id, material_id').in('do_id', chunk).order('id'))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const itemIds = (items ?? []).map((i: any) => i.id as string)
        const itemMatMap = new Map<string, string>()
        for (const item of items ?? []) itemMatMap.set(item.id, item.material_id)

        if (itemIds.length) {
          // Chunk + phân trang né cap-1000: 1 chuyến chuyển kho có thể >1000 pallet quét
          const scans = await fetchAllByIdChunks(itemIds, chunk => supabase.from('OutboundScanEntry')
            .select('item_id, pallet_code, cartons_scanned')
            .in('item_id', chunk).order('id'))

          for (const scan of scans ?? []) {
            if (!scan.pallet_code) continue
            const matId = itemMatMap.get(scan.item_id)
            if (!matId) continue
            if (!outPalletsByMat.has(matId)) outPalletsByMat.set(matId, new Map())
            const byCode = outPalletsByMat.get(matId)!
            if (!byCode.has(scan.pallet_code)) {
              byCode.set(scan.pallet_code, { pallet_code: scan.pallet_code, cartons_outbound: 0 })
            }
            byCode.get(scan.pallet_code)!.cartons_outbound += (scan.cartons_scanned ?? 0)
          }
        }
      }
    }

    // Pallet đã nhận tại kho nhận: ProductionImport → InventoryEntry
    // Lấy mọi phiếu non-cancelled (kể cả OPEN) để "Thùng thực" cập nhật live khi đang nhận.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: importOrders } = await supabase.from('ProductionImport')
      .select('id, material_id, posm_cartons, material:Material!material_id(no_qr_tracking), warehouse:Warehouse!warehouse_id(inventory_mode)')
      .eq('tms_order_id', id).eq('source_type', 'TRANSFER').neq('status', 'CANCELLED')
    const importIds: string[] = (importOrders ?? []).map((o: any) => o.id)

    // Mã no-QR (Loscam/POSM): nhận vào pool dùng chung (import_order_id ≠ phiếu) nên không khớp
    // InventoryEntry theo phiếu → actual lấy theo posm_cartons (đóng góp thực của phiếu transfer).
    const posmByMaterial = new Map<string, number>()
    const noQrMat = new Set<string>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const o of (importOrders ?? []) as any[]) {
      if (effectiveNoQr(o.material?.no_qr_tracking, o.warehouse?.inventory_mode) && o.material_id) {
        noQrMat.add(o.material_id)
        if (o.posm_cartons != null)
          posmByMaterial.set(o.material_id, (posmByMaterial.get(o.material_id) ?? 0) + Number(o.posm_cartons))
      }
    }

    type InboundPallet = { cartons_inbound: number; inbound_at: string | null }
    const inboundByPalletCode = new Map<string, InboundPallet>()
    // Fallback cho Loscam/POSM: không có OutboundScanEntry, lookup theo material_id
    const inboundByMaterialId = new Map<string, InboundPallet & { pallet_code: string }>()

    if (importIds.length) {
      // Phân trang né cap-1000: 1 chuyến chuyển kho có thể >1000 pallet → bảng hàng/chênh lệch sẽ cụt
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entries = await fetchAllPaged(() => supabase.from('InventoryEntry')
        .select('material_id, pallet_code, cartons_imported, created_at')
        .in('import_order_id', importIds)
        .order('import_order_id', { ascending: true }))

      for (const entry of entries) {
        if (!entry.pallet_code) continue
        const existing = inboundByPalletCode.get(entry.pallet_code)
        inboundByPalletCode.set(entry.pallet_code, {
          cartons_inbound: (existing?.cartons_inbound ?? 0) + (entry.cartons_imported ?? 0),
          inbound_at: existing?.inbound_at ?? entry.created_at ?? null,
        })
        if (entry.material_id) {
          const existingM = inboundByMaterialId.get(entry.material_id)
          inboundByMaterialId.set(entry.material_id, {
            cartons_inbound: (existingM?.cartons_inbound ?? 0) + (entry.cartons_imported ?? 0),
            inbound_at: existingM?.inbound_at ?? entry.created_at ?? null,
            pallet_code: existingM?.pallet_code ?? entry.pallet_code,
          })
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return ok(res, (planLines ?? []).map((l: any) => {
      const outPallets = [...(outPalletsByMat.get(l.material_id)?.values() ?? [])]
      let pallets: { pallet_code: string; cartons_outbound: number; cartons_inbound: number; inbound_at: string | null }[]

      if (outPallets.length > 0) {
        // Regular pallets: khớp inbound theo pallet_code
        pallets = outPallets.map(op => {
          const inb = inboundByPalletCode.get(op.pallet_code)
          return {
            pallet_code: op.pallet_code,
            cartons_outbound: op.cartons_outbound,
            cartons_inbound: inb?.cartons_inbound ?? 0,
            inbound_at: inb?.inbound_at ?? null,
          }
        })
      } else {
        // Loscam/POSM: không có OutboundScanEntry — fallback sang inbound by material_id
        const inbM = inboundByMaterialId.get(l.material_id)
        pallets = inbM
          ? [{ pallet_code: inbM.pallet_code, cartons_outbound: 0, cartons_inbound: inbM.cartons_inbound, inbound_at: inbM.inbound_at }]
          : []
      }

      // Thùng thực: no-QR lấy theo posm_cartons (pool dùng chung); còn lại tổng inbound theo mã hàng
      const isNoQr = noQrMat.has(l.material_id)
      const actual_boxes = isNoQr
        ? (posmByMaterial.get(l.material_id) ?? 0)
        : (inboundByMaterialId.get(l.material_id)?.cartons_inbound ?? 0)
      return {
        material_id: l.material_id,
        material_code: l.material?.material_code ?? null,
        material_name: l.material?.short_name ?? null,
        unit: unitCodeOf(l.material as MatUnits | null) || null,
        // BASE UNIT: planned_boxes/actual_boxes trả BASE (khớp luật API=base) + kèm units để FE quy đổi hiển thị
        units_per_carton: l.material?.units_per_carton ?? null,
        entry_unit: l.material?.entry_unit ?? null,
        base_unit: l.material?.base_unit ?? null,
        planned_boxes: l.planned_boxes,
        actual_boxes,
        no_qr_tracking: isNoQr,
        pallets,
      }
    }))
  } catch (e) { return fail(res, String(e)) }
}

// DELETE /api/tms/orders/:id  — chỉ xoá khi chưa có slot nào BOOKED+
export async function deleteOrder(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardOrderScope(req, res, id))) return

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: order } = await supabase.from('TmsOrder')
      .select('id, source_type, transfer_gdo_id, origin, order_code, plan_dropped').eq('id', id).single()
    if (!order) return fail(res, 'Không tìm thấy lệnh', 404)

    // Lệnh tự sinh: xóa ở đây thì lượt đồng bộ kế tiếp tạo lại ngay → vô nghĩa. Muốn bỏ hẳn thì bỏ
    // Số xe khỏi Kế hoạch xuất (lệnh sẽ tự ngừng hiệu lực + nhả khung giờ). Lệnh ĐÃ ngừng hiệu lực
    // thì cho xóa để dọn bảng.
    if ((order as { origin?: string | null }).origin === 'KHVC' && !(order as { plan_dropped?: boolean }).plan_dropped)
      return fail(res, 422, 'TMS_PLAN_DERIVED',
        `Lệnh này TỰ SINH từ Kế hoạch xuất (Số xe ${(order as { order_code?: string }).order_code}) — xóa ở đây sẽ được tạo lại. Bỏ Số xe ở ${await khvcSourceHint((order as { order_code?: string }).order_code)} thì lệnh tự ngừng hiệu lực và nhả khung giờ.`)

    if (order.source_type === 'TRANSFER')
      return fail(res, 400, 'TRANSFER_ORDER', 'Lệnh chuyển kho được tạo tự động — gỡ hoàn thành ở Outbound để hủy')

    // Kiểm "còn xe giữ khung" và xoá (kèm dòng kế hoạch nhập) trong một giao dịch có khoá — ĐVVT vừa đặt khung xen giữa thì lệnh không bị xoá
    const { data: del, error } = await supabase.rpc('tms_order_delete', { p_id: id })
    if (error) return fail(res, error)
    if (del === 'BOOKED') return fail(res, 'Không thể xoá đơn đã có xe đặt khung giờ', 400)

    return ok(res, { id })
  } catch (e) { return fail(res, String(e)) }
}

// ─── ĐÁNH GIÁ SAO CHUYẾN GIAO (28/08) ──────────────────────────────────────────────────────────
// Kho NHẬN chấm chất lượng lô hàng vừa nhận. Fill rate đo được "đủ hay thiếu", còn "giao có tử tế
// không" (hàng móp, chứng từ thiếu, xe tới trễ) thì chỉ người nhận biết — nên chỗ hỏi phải nằm
// ngay trong luồng họ đang làm, không phải một biểu mẫu riêng ai đó nhớ thì điền.
//
// Gate quyền = `tms_plan.confirm_receipt`: ai xác nhận nhận hàng thì người đó chấm, không đẻ quyền mới.
const RATING_REASONS = ['SHORT', 'WRONG', 'DAMAGED', 'LATE', 'DOC', 'OTHER'] as const
type RatingReason = typeof RATING_REASONS[number]

/**
 * Lệnh chuyển kho → (gdo_id, kho gửi, kho nhận, có ai để chấm không).
 * null nếu không phải lệnh chuyển kho.
 *
 * ⚠️ `ratable=false` khi kho nhận KHÔNG tích nhận (`delivery_mode='SELF'` — kho nhận hình thức
 * NONE/OTHER, tài xế tự bấm hoàn thành). Ở những chuyến đó KHÔNG AI mở hàng ra xem trong app:
 * người bấm là bên gửi/điều vận, chấm sao là TỰ CHẤM MÌNH. Đo staging 28/08: 30 chuyến SELF đã
 * DELIVERED — bản đầu của tính năng cho chấm hết 30 chuyến đó (user hỏi đúng chỗ này).
 */
async function transferPartiesOf(orderId: string) {
  const { data } = await supabase.from('TmsOrder')
    .select('id, transfer_gdo_id, destination_warehouse_id, delivery_mode').eq('id', orderId).maybeSingle()
  const o = data as {
    transfer_gdo_id: string | null; destination_warehouse_id: string | null; delivery_mode: string | null
  } | null
  if (!o?.transfer_gdo_id) return null
  const { data: g } = await supabase.from('GroupDeliveryOrder')
    .select('warehouse_id').eq('id', o.transfer_gdo_id).maybeSingle()
  return {
    gdoId: o.transfer_gdo_id,
    fromWh: (g as { warehouse_id: string | null } | null)?.warehouse_id ?? null,
    toWh: o.destination_warehouse_id,
    ratable: o.delivery_mode !== 'SELF',
  }
}

export async function getReceiptRating(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardOrderScope(req, res, id))) return
    const cfg = await getReceiptRatingCfg()
    const parties = await transferPartiesOf(id)
    if (!parties) return ok(res, { mode: cfg.mode, ratable: false, can_rate: false, rating: null })
    const { data } = await supabase.from('receipt_ratings')
      .select('stars, reason_code, note, rated_by_name, rated_at').eq('gdo_id', parties.gdoId).maybeSingle()
    // `can_rate` = MỘT nguồn cho FE ẩn/hiện nút: gộp cả "chuyến có người nhận" lẫn "mình có phải
    // kho nhận không" — để FE khỏi tự suy luận lại rồi lệch với luật của BE.
    const scope = scopeWhIds(req)
    const isReceiver = scope === null || !parties.toWh || scope.includes(parties.toWh)
    return ok(res, {
      mode: cfg.mode, ratable: parties.ratable, can_rate: parties.ratable && isReceiver,
      rating: data ?? null,
    })
  } catch (e) { return fail(res, String(e)) }
}

export async function rateTransferReceipt(req: Request, res: Response) {
  try {
    const { id } = req.params
    if (!(await guardOrderScope(req, res, id))) return
    const cfg = await getReceiptRatingCfg()
    if (cfg.mode === 'off') return fail(res, 'Đơn vị đang TẮT tính năng đánh giá chuyến giao', 400, 'RATING_OFF')

    const body = req.body as { stars?: unknown; reason_code?: unknown; note?: unknown }
    const stars = Number(body.stars)
    if (!Number.isInteger(stars) || stars < 1 || stars > 5)
      return fail(res, 'Số sao phải là số nguyên 1–5', 400, 'BAD_STARS')
    const reason = body.reason_code == null || body.reason_code === '' ? null : String(body.reason_code)
    if (reason !== null && !RATING_REASONS.includes(reason as RatingReason))
      return fail(res, `Lý do không hợp lệ (${RATING_REASONS.join(' | ')})`, 400, 'BAD_REASON')
    // Chấm thấp mà không nêu lý do thì kho gửi không sửa được gì — DB cũng có CHECK cùng luật
    if (stars <= 3 && !reason)
      return fail(res, 'Chấm từ 3 sao trở xuống phải chọn lý do', 422, 'REASON_REQUIRED')

    const parties = await transferPartiesOf(id)
    if (!parties) return fail(res, 'Lệnh này không phải lệnh chuyển kho — không có chuyến giao để đánh giá', 400, 'NOT_TRANSFER')
    // Kho nhận không tích nhận (tài xế tự hoàn thành) ⇒ không ai xem hàng trong app để mà chấm.
    // Chặn ở BE chứ không chỉ ẩn nút: ẩn nút chỉ là gợi ý, gọi thẳng API vẫn ghi được điểm vô nghĩa.
    if (!parties.ratable)
      return fail(res, 'Chuyến này kho nhận KHÔNG tích nhận (tài xế tự hoàn thành) — không có người nhận để chấm sao',
        422, 'NOT_RATABLE')
    // CHỈ KHO NHẬN được chấm (user chốt 28/08: "NPP xác nhận sao thôi"). `guardOrderScope` ở trên
    // cho qua khi user thuộc kho GỬI *hoặc* kho nhận — đủ để thao tác lệnh, nhưng KHÔNG đủ để chấm:
    // bên gửi chấm chuyến của chính mình thì con số sao mất sạch ý nghĩa. Scope null (superadmin /
    // NATIONAL) vẫn được — cần đường sửa khi kho nhận chấm nhầm.
    {
      const scope = scopeWhIds(req)
      if (scope !== null && parties.toWh && !scope.includes(parties.toWh))
        return fail(res, 'Chỉ KHO NHẬN mới chấm sao chuyến giao — bạn không thuộc kho nhận của chuyến này',
          403, 'RATER_NOT_RECEIVER')
    }

    const t = new Date().toISOString()
    const { data: existing } = await supabase.from('receipt_ratings')
      .select('id').eq('gdo_id', parties.gdoId).maybeSingle()
    const row = {
      gdo_id: parties.gdoId, tms_order_id: id,
      from_warehouse_id: parties.fromWh, to_warehouse_id: parties.toWh,
      stars, reason_code: reason, note: String(body.note ?? '').trim() || null,
      rated_by: req.user?.sub ?? null, rated_by_name: req.user?.name ?? req.user?.email ?? null,
      rated_at: t, updated_at: t,
    }
    // Chấm lại là SỬA, không đẻ dòng mới — nếu không, ai bấm nhiều lần sẽ kéo lệch trung bình sao
    const { error } = existing
      ? await supabase.from('receipt_ratings').update(row).eq('id', (existing as { id: string }).id)
      : await supabase.from('receipt_ratings').insert({ id: randomUUID(), created_at: t, ...row })
    if (error) return fail(res, error)
    return ok(res, { gdo_id: parties.gdoId, stars, reason_code: reason })
  } catch (e) { return fail(res, String(e)) }
}
