import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { relinkAfterDelete } from './gateRegistrationController'
import { normalizePlate } from '../../utils/plate'
import { carrierMayTouch } from '../../utils/carrierScope'
import { splitCategories } from '../../utils/categoryScope'

// ── Scope-write: user ASSIGNED chỉ thao tác xe của lệnh thuộc kho mình (nguồn hoặc đích).
// NATIONAL → toàn quyền. ĐVVT (ncc_id) → scope theo CÔNG TY (book xe liên kho là hợp lệ, xe hãng khác thì không).
function whInScope(scope: string[], ...whs: (string | null | undefined)[]): boolean {
  return (whs.filter(Boolean) as string[]).some(w => scope.includes(w))
}
// ĐVVT chỉ thao tác xe của lệnh giao cho CHÍNH công ty mình (20/10, chạy thử một ngày Ba Vì: tài khoản ĐVVT 3S sửa được tài xế / biển số
// trên xe của Hải An — danh sách GET /tms/orders đã lọc theo ncc_id nhưng cửa GHI thì không; cửa Đã giao thì có). Đường đọc cắt scope bao
// nhiêu, đường ghi cắt đúng bấy nhiêu.
const CARRIER_FORBIDDEN = 'Xe của lệnh này thuộc đơn vị vận chuyển khác — không thể thao tác'
type OrderScopeRow = { warehouse_id: string | null; destination_warehouse_id: string | null; ncc_id: string | null; source_type: string | null }
function orderAllowed(req: Request, res: Response, o: OrderScopeRow): boolean {
  if (req.user?.warehouse_scope === 'NATIONAL') return true
  if (req.user?.ncc_id) {
    // Luật chung ở utils/carrierScope (lệnh của công ty mình; lệnh chuyển kho cũ chưa gán hãng vẫn cho khai giờ đến / SĐT)
    if (!carrierMayTouch(req.user.ncc_id, o)) { fail(res, CARRIER_FORBIDDEN, 403); return false }
    return true
  }
  if (!whInScope(req.user?.warehouse_ids ?? [], o.warehouse_id, o.destination_warehouse_id)) {
    fail(res, 'Ngoài phạm vi kho được giao — không thể thao tác xe của lệnh kho này', 403); return false
  }
  return true
}
// Gác theo order: lệnh phải dính kho trong phạm vi (ĐVVT: lệnh phải của công ty mình).
async function guardOrderWh(req: Request, res: Response, orderId: string): Promise<boolean> {
  if (req.user?.warehouse_scope === 'NATIONAL') return true
  const { data } = await supabase.from('TmsOrder')
    .select('warehouse_id, destination_warehouse_id, ncc_id, source_type').eq('id', orderId).maybeSingle()
  if (!data) { fail(res, 'Không tìm thấy đơn hàng', 404); return false }
  return orderAllowed(req, res, data as OrderScopeRow)
}
// Gác theo vehicle-slot id (suy ra order rồi gác kho / công ty).
async function guardSlotWh(req: Request, res: Response, slotId: string): Promise<boolean> {
  if (req.user?.warehouse_scope === 'NATIONAL') return true
  const { data } = await supabase.from('TmsVehicleSlot')
    .select('order:TmsOrder!order_id(warehouse_id, destination_warehouse_id, ncc_id, source_type)').eq('id', slotId).maybeSingle()
  const o = (data as { order: OrderScopeRow | null } | null)?.order ?? null
  if (!o) { fail(res, 'Không tìm thấy vehicle slot', 404); return false }
  return orderAllowed(req, res, o)
}

/**
 * TRẠNG THÁI DÒNG XE — danh sách ĐÓNG, không nhận giá trị lạ (chốt 07/09).
 *
 * Sức chứa khung giờ được tính bằng ĐẾM SỐNG các dòng có `status IN ('BOOKED','ARRIVED','DONE')`
 * (RPC `book_vehicle_slot` + `recount_slot`). Một dòng mang trạng thái ngoài danh sách vẫn GIỮ
 * `slot_id` nhưng rơi khỏi phép đếm ⇒ khung giờ nhận quá sức chứa mà sổ đếm ghi 0, và bước "Lưu
 * cụm khung giờ" của kho đó đổ 500 vì gỡ phải dòng nó tưởng không tồn tại.
 * Đo thật 07/09 (gói QA 50 phép [36][43b]): gửi `status:"XYZ"` → DB lưu "XYZ", sổ đếm về 0 trong
 * khi vẫn có 1 xe trỏ vào khung 22h, và cả trang Cài đặt khung giờ của kho hỏng theo.
 * Danh sách này phải KHỚP `SLOT_STATUS_CFG` bên `frontend/src/pages/tms/TMSBookings.tsx`.
 */
export const VSLOT_STATUSES = ['PENDING', 'BOOKED', 'ARRIVED', 'DONE', 'CANCELLED'] as const
const isVslotStatus = (v: unknown): v is typeof VSLOT_STATUSES[number] =>
  typeof v === 'string' && (VSLOT_STATUSES as readonly string[]).includes(v)

// Kế toán slot (booked_count + sức chứa) được xử lý NGUYÊN TỬ trong Postgres:
//   • book_vehicle_slot(vslot, new_slot, plate, status, actor) — gán/đổi/nhả slot,
//     kiểm sức chứa bằng ĐẾM SỐNG biển-số-distinct dưới row-lock (không tin booked_count),
//     rồi recount cache. Trả 'OK' | 'FULL' | 'NOT_FOUND' | 'SLOT_NOT_FOUND'.
//   • recount_slot(slot) — tính lại booked_count từ dữ liệu thực (dùng sau khi xóa dòng).
// Xem migration 20260623_atomic_slot_booking.sql. Nhờ vậy hàng trăm user đặt cùng lúc
// KHÔNG thể overbooking và booked_count không lệch (chỉ là cache, capacity dựa đếm sống).

// Helper: tìm gate_regs theo plate+date+warehouse, gom nhóm theo criteria của gate_reg rồi relink
export async function relinkGatesByPlate(plate: string, orderId: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: ord } = await supabase.from('TmsOrder')
    .select('date, warehouse_id')
    .eq('id', orderId)
    .single()
  if (!ord) return
  const o = ord as { date: string; warehouse_id: string }

  const { data: gateGroups } = await supabase
    .from('gate_registrations')
    .select('direction, warehouse_type, vehicle_type, company_id')
    .eq('license_plate', plate)
    .eq('date', o.date)
    .eq('warehouse_id', o.warehouse_id)

  const seen = new Set<string>()
  for (const g of (gateGroups ?? []) as { direction: string | null; warehouse_type: string | null; vehicle_type: string | null; company_id: string | null }[]) {
    const key = `${g.direction ?? '\x00'}|${g.warehouse_type ?? '\x00'}|${g.vehicle_type ?? '\x00'}|${g.company_id ?? '\x00'}`
    if (!seen.has(key)) {
      seen.add(key)
      await relinkAfterDelete(plate, o.date, o.warehouse_id, g.direction, g.warehouse_type, g.vehicle_type, g.company_id)
    }
  }
}

/**
 * XE ĐÃ ĐẾN KHO = trạng thái ARRIVED/DONE HOẶC đã vào cổng (22/12, F3). Cửa Vào cổng (gateRegistrationController.doEntry) chỉ ghi
 * `gate_entry_at` / `gate_export_status`, không đổi `status` — gác chỉ đọc status thì xe đang trong kho vẫn bị Trả lại khung / huỷ lệnh.
 * Cùng luật với RPC `tms_order_cancel` (migration 20261222t).
 */
export function vslotArrived(v: { status?: string | null; gate_entry_at?: string | null } | null | undefined): boolean {
  return !!v && (v.status === 'ARRIVED' || v.status === 'DONE' || !!v.gate_entry_at)
}

/**
 * TRẠNG THÁI MÀ CLIENT ĐƯỢC GỬI (22/12, F2). App chỉ ghi tới BOOKED — ARRIVED / DONE là trạng thái chỉ ĐỌC trong các gác, CANCELLED không có
 * đường ghi nào. Trước đây PATCH nhận mọi giá trị trong danh sách: nhà xe đặt DONE là khoá chỗ vĩnh viễn (Trả lại chặn DONE), BOOKED khi chưa
 * có khung là "đã đặt" mà không giữ chỗ nào, PENDING / CANCELLED khi đang giữ khung là dòng xe vẫn mang slot_id mà sổ đếm bỏ qua.
 * Trả câu lỗi, hoặc null khi hợp lệ. `finalSlotId` = khung giờ dòng xe sẽ mang sau lệnh này.
 */
export function vslotStatusError(from: string | null | undefined, to: string | undefined, finalSlotId: string | null | undefined): string | null {
  if (to === undefined || to === from) return null
  if (from === 'ARRIVED' || from === 'DONE') return 'Xe đã đến kho / đã làm hàng — không đổi trạng thái dòng xe được nữa.'
  if (to !== 'PENDING' && to !== 'BOOKED') return 'Trạng thái này do kho ghi khi xe đến / làm hàng — không đặt tay được (chỉ Chờ đặt lịch hoặc Đã đặt lịch).'
  if (to === 'BOOKED' && !finalSlotId) return 'Chưa chọn khung giờ — chọn khung giờ để đặt lịch.'
  if (to === 'PENDING' && finalSlotId) return 'Dòng xe đang giữ khung giờ — muốn bỏ đặt lịch thì bấm "Trả lại".'
  return null
}

/** Ô chọn khung (SlotPicker ở TMSBookings) lọc theo loại kho + loại xe của lệnh; máy chủ gác đúng tập đó (22/12, F4). Trả câu lỗi hoặc null. */
export function slotKindMismatch(
  slot: { cargo_type?: string | null; vehicle_type_name?: string | null; vehicle_type_code?: string | null },
  order: { booking_category?: string | null; warehouse_type?: string | null; vehicle_type?: string | null },
): { code: string; msg: string } | null {
  const cargo = slot.cargo_type ?? null
  if (cargo && cargo !== 'ALL') {
    if (order.booking_category) {
      if (cargo !== order.booking_category)
        return { code: 'BOOKING_CATEGORY_MISMATCH', msg: `Xe đặt lịch tại cửa ${order.booking_category} — không đặt được khung giờ của cửa ${cargo}. Đổi "Loại kho booking" ở tab Kế hoạch xuất nếu cần.` }
    } else {
      const cats = splitCategories(order.warehouse_type)
      if (cats.length && !cats.includes(cargo))
        return { code: 'SLOT_CARGO_MISMATCH', msg: `Lệnh chở ${cats.join(' + ')} — không đặt được khung giờ của loại kho ${cargo}.` }
    }
  }
  if (order.vehicle_type && slot.vehicle_type_name && ![slot.vehicle_type_name, slot.vehicle_type_code].includes(order.vehicle_type))
    return { code: 'SLOT_VEHICLE_TYPE_MISMATCH', msg: `Lệnh dùng loại xe "${order.vehicle_type}" — không đặt được khung giờ dành cho loại xe "${slot.vehicle_type_name}".` }
  return null
}

/**
 * Biển số thuộc ĐỘI XE của nhà xe khác (22/12, F1). Biển không có trong đội xe nào vẫn cho (tài xế đặt bằng mã nhân viên, xe thuê ngoài gõ tay);
 * chi nhánh cùng tên + cùng loại công ty coi là một nhà xe (như ô chọn biển gom chi nhánh). Trả câu lỗi hoặc null.
 */
async function plateOfOtherCarrier(plate: string, orderNccId: string): Promise<string | null> {
  const { data: vs } = await supabase.from('Vehicle').select('ncc_id').eq('license_plate', plate)
  const owners = [...new Set(((vs ?? []) as { ncc_id: string | null }[]).map(v => v.ncc_id).filter((x): x is string => !!x))]
  if (!owners.length || owners.includes(orderNccId)) return null
  const { data: cos } = await supabase.from('TransportCompany').select('id, name, type').in('id', [orderNccId, ...owners])
  const list = (cos ?? []) as { id: string; name: string | null; type: string | null }[]
  const key = (c: { name: string | null; type: string | null } | undefined) => c ? `${c.type ?? ''}|${String(c.name ?? '').trim().toLowerCase()}` : ''
  const mine = key(list.find(c => c.id === orderNccId))
  if (mine && owners.some(o => key(list.find(c => c.id === o)) === mine)) return null
  const ownerName = list.find(c => c.id === owners[0])?.name ?? 'nhà xe khác'
  return `Xe ${plate} thuộc đội xe của ${ownerName} — không đặt lịch lệnh của nhà xe khác bằng xe này.`
}

const VSLOT_OCCUPYING = new Set(['BOOKED', 'ARRIVED', 'DONE'])
/** Đổi trạng thái from → to làm dòng xe BẮT ĐẦU chiếm một chỗ của khung (cùng tập RPC book_vehicle_slot đếm). */
export function vslotStartsOccupying(from: string | null | undefined, to: string | null | undefined): boolean {
  return !VSLOT_OCCUPYING.has(String(from ?? '')) && VSLOT_OCCUPYING.has(String(to ?? ''))
}
type SlotKey = { warehouse_id?: string | null; date?: string | null }
/** Khung giờ phải cùng kho, cùng ngày với lệnh (đúng tập picker SlotPicker liệt kê). Trả câu báo lỗi hoặc null. */
export function slotOrderMismatch(slot: SlotKey | null, order: SlotKey | null): string | null {
  if (!slot || !order) return null
  if (slot.warehouse_id && order.warehouse_id && slot.warehouse_id !== order.warehouse_id)
    return 'Khung giờ thuộc kho khác với kho của lệnh — chỉ đặt được khung giờ của chính kho đó.'
  const sd = String(slot.date ?? '').slice(0, 10), od = String(order.date ?? '').slice(0, 10)
  if (sd && od && sd !== od) return `Khung giờ ngày ${sd} khác ngày của lệnh (${od}) — đổi ngày lệnh trước rồi đặt lịch.`
  return null
}

// POST /api/tms/orders/:orderId/vehicle-slots  — thêm xe cho đơn (split delivery)
export async function addVehicleSlot(req: Request, res: Response) {
  try {
    const { orderId } = req.params
    const now = new Date().toISOString()
    if (!(await guardOrderWh(req, res, orderId))) return

    // Kiểm tra order tồn tại
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: order, error: ordErr } = await supabase.from('TmsOrder')
      .select('id').eq('id', orderId).single()
    if (ordErr || !order) return fail(res, 'Không tìm thấy đơn hàng', 404)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('TmsVehicleSlot')
      .insert({ id: randomUUID(), order_id: orderId, status: 'PENDING', created_at: now, updated_at: now })
      .select('*, slot:DeliverySlot!slot_id(id, date, time_from, time_to, direction, cargo_type, max_vehicles, booked_count)')
      .single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

// PATCH /api/tms/vehicle-slots/:id  — ĐVVT book slot, điền biển số, SĐT
export async function updateVehicleSlot(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { slot_id, license_plate, driver_name, driver_phone, status, consolidation_order_ids, gate_registration_id } = req.body
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = req.user
    const now = new Date().toISOString()
    // Chặn TRƯỚC mọi thứ khác: giá trị lạ lọt xuống DB là hỏng phép đếm sức chứa của cả kho
    // (xem chú thích VSLOT_STATUSES) — và không có đường nào trong app sửa lại được.
    if (status !== undefined && !isVslotStatus(status))
      return fail(res, `Trạng thái xe không hợp lệ (${VSLOT_STATUSES.join(' | ')})`, 400, 'BAD_VSLOT_STATUS')
    if (!(await guardSlotWh(req, res, id))) return

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: existing, error: fetchErr } = await supabase.from('TmsVehicleSlot')
      .select('id, slot_id, status, order_id, license_plate, consolidation_group_id, is_consolidation_primary, gate_entry_at').eq('id', id).maybeSingle()
    if (fetchErr) return fail(res, fetchErr)
    if (!existing) return fail(res, 'Không tìm thấy vehicle slot', 404)

    // Không cho thay đổi slot sau khi xe đã đến (kể cả đã vào cổng) / đã xong
    if (vslotArrived(existing) && slot_id !== undefined && (slot_id || null) !== (existing.slot_id ?? null)) {
      return fail(res, 'Không thể thay đổi khung giờ sau khi xe đã đến hoặc hoàn thành', 400)
    }

    const newSlotId = slot_id !== undefined ? slot_id : existing.slot_id
    // Trạng thái client gửi phải khớp khung giờ sau lệnh này, và không vượt BOOKED (F2, 22/12)
    const stErr = vslotStatusError(existing.status as string, status, newSlotId as string | null)
    if (stErr) return fail(res, 422, 'VSLOT_STATUS_NOT_ALLOWED', stErr)
    const isChangingSlot = newSlotId !== existing.slot_id
    // Biển số về dạng chuẩn NGAY tại rìa (chỉ chữ+số, in hoa) — DB có CHECK chặn dạng khác
    const newPlate = license_plate !== undefined ? normalizePlate(license_plate) : ((existing.license_plate as string | null) ?? null)
    const isChangingPlate = license_plate !== undefined && newPlate !== ((existing.license_plate as string | null) ?? null)

    // Gác giờ (chỉ đọc) khi đổi khung giờ — làm TRƯỚC khi đụng kế toán
    if (isChangingSlot) {
      const nowMs = Date.now()
      if (existing.slot_id) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: oldSlot } = await supabase.from('DeliverySlot')
          .select('date, time_from').eq('id', existing.slot_id).single()
        if (oldSlot) {
          const slotStart = new Date(`${oldSlot.date}T${oldSlot.time_from}+07:00`).getTime()
          if (nowMs >= slotStart) {
            return fail(res, `Đã qua giờ ${String(oldSlot.time_from).slice(0, 5)}, không thể thay đổi khung giờ`, 400)
          }
        }
      }
      if (newSlotId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: newSlot } = await supabase.from('DeliverySlot')
          .select('date, time_from, cargo_type, warehouse_id, vehicle_type:VehicleType!vehicle_type_id(name, code)').eq('id', newSlotId).single()
        if (!newSlot) return fail(res, 'Slot không tồn tại', 404)
        // ── GÁC CỬA ĐẶT LỊCH (user chốt 03/08 "làm khóa cứng") ──
        // 1 xe chở lẫn nhiều loại nhưng chỉ đậu MỘT cửa, cửa đó KHAI ở Kế hoạch xuất
        // (khvc_lines.booking_category → TmsOrder.booking_category). Lọc ở picker chỉ là GỢI Ý:
        // gọi thẳng API vẫn đặt được khung của cửa khác nếu không gác tại đây. Lệnh chưa chốt cửa
        // (dữ liệu nạp trước khi có cột này) → không gác, giữ hành vi cũ.
        {
          const { data: ord } = await supabase.from('TmsOrder')
            .select('booking_category, plan_dropped, order_code, warehouse_id, date, status, warehouse_type, vehicle_type').eq('id', existing.order_id as string).maybeSingle()
          // KHUNG GIỜ PHẢI CÙNG KHO + CÙNG NGÀY với lệnh (rà Gemini TMS-03): picker chỉ liệt kê khung của
          // order.warehouse_id + order.date, nhưng API nhận slot_id bất kỳ ⇒ xe kho A chiếm chỗ kho B.
          const mismatch = slotOrderMismatch(newSlot as SlotKey, ord as SlotKey | null)
          if (mismatch) return fail(res, 422, 'SLOT_ORDER_MISMATCH', mismatch)
          // ── LỆNH ĐÃ NGỪNG HIỆU LỰC thì KHÔNG được chiếm chỗ (probe 04/08 P1) ──
          // Kế hoạch bỏ Số xe ⇒ lệnh plan_dropped + hệ thống TỰ NHẢ khung giờ cho xe khác. Nhưng
          // không có gì cấm đặt LẠI: nút đồng hồ vẫn hiện trên lưới (canBookSlot không soi cờ này)
          // ⇒ xe KHÔNG có trong kế hoạch vẫn giữ 1 chỗ, và giữ VĨNH VIỄN (không lượt đồng bộ nào
          // nhả lần hai vì lệnh đã ở trạng thái dropped). Khung giờ là tài nguyên khan hiếm giờ cao
          // điểm — chỗ này mất là xe thật không đặt được. Nhả khung thì vẫn cho (chỉ gác lúc GÁN).
          if ((ord as { plan_dropped?: boolean | null } | null)?.plan_dropped)
            return fail(res, 422, 'TMS_PLAN_DROPPED',
              `Lệnh ${(ord as { order_code?: string | null }).order_code ?? ''} đã NGỪNG HIỆU LỰC (Kế hoạch xuất không còn Số xe này)`
              + ' — không đặt được khung giờ. Đưa Số xe trở lại Kế hoạch xuất trước, rồi đặt lịch.')
          // Lệnh ĐÃ HUỶ cũng vậy (16/12): huỷ là đã nhả chỗ, đặt lại được là chỗ ma. DB kiểm lại dưới khoá (trg_tms_vslot_order_rail)
          if ((ord as { status?: string | null } | null)?.status === 'CANCELLED')
            return fail(res, 422, 'ORDER_CANCELLED', `Lệnh ${(ord as { order_code?: string | null }).order_code ?? ''} đã huỷ — không đặt được khung giờ.`)
          const ns = newSlot as unknown as { cargo_type: string | null; vehicle_type: { name: string | null; code: string | null } | null }
          const kind = slotKindMismatch({ cargo_type: ns.cargo_type, vehicle_type_name: ns.vehicle_type?.name ?? null, vehicle_type_code: ns.vehicle_type?.code ?? null }, (ord ?? {}) as Parameters<typeof slotKindMismatch>[1])
          if (kind) return fail(res, 422, kind.code, kind.msg)
        }
        const newSlotStart = new Date(`${newSlot.date}T${newSlot.time_from}+07:00`).getTime()
        if (nowMs >= newSlotStart) {
          return fail(res, `Khung giờ ${String(newSlot.time_from).slice(0, 5)} đã qua, không thể đặt`, 400)
        }
      }
    }

    // Biển thuộc đội xe của nhà xe khác (F1, 22/12) — chỉ khi đặt / đổi biển, dòng đang giữ sẵn biển cũ thì không xét lại
    if (newPlate && (isChangingPlate || (isChangingSlot && newSlotId))) {
      const { data: oNcc } = await supabase.from('TmsOrder').select('ncc_id').eq('id', existing.order_id as string).maybeSingle()
      const other = oNcc?.ncc_id ? await plateOfOtherCarrier(newPlate, oNcc.ncc_id) : null
      if (other) return fail(res, 409, 'PLATE_OTHER_CARRIER', other)
    }

    // ── GÁC GOM ĐƠN CHẠY CHUNG — PHẢI CHẠY TRƯỚC RPC ─────────────────────────
    // RPC book_vehicle_slot COMMIT ngay; mọi gác đặt SAU nó chỉ còn là lời từ chối trên giấy: API
    // trả 422 nhưng xe CHÍNH đã chiếm chỗ rồi, user tưởng "không có gì xảy ra" (đúng lớp lỗi mà
    // chính 3 gác dưới đây sinh ra khi mới thêm 04/08). Toàn bộ phần KIỂM dời lên đây; phần GHI
    // (gán consolidation_group_id + rải slot sang xe phụ) vẫn nằm sau, vì nó cần kết quả RPC.
    type ConsolOrder = {
      order_code?: string | null; direction?: string | null; warehouse_type?: string | null
      booking_category?: string | null; plan_dropped?: boolean | null; warehouse_id?: string | null; date?: string | null
    }
    const consolidationIds = Array.isArray(consolidation_order_ids) ? consolidation_order_ids as string[] : []
    // Xe chạy chung = MỘT xe vật lý, chỉ tính một chỗ nhờ CÙNG BIỂN SỐ. Không biển thì mỗi dòng phụ
    // ghi thẳng BOOKED tính thêm một chỗ ngoài RPC ⇒ vượt sức chứa, recount nổ CHECK (rà Gemini TMS-02a).
    if (consolidationIds.length > 0 && !newPlate)
      return fail(res, 422, 'CONSOLIDATION_NEEDS_PLATE', 'Gom xe chạy chung cần biển số xe — nhập biển số trước khi gom.')
    if (consolidationIds.length > 0) {
      const { data: po } = await supabase.from('TmsOrder')
        .select('direction, warehouse_type, booking_category, warehouse_id, date').eq('id', existing.order_id).single()
      const primary = (po ?? null) as ConsolOrder | null
      const { data: secondaryOrders } = await supabase.from('TmsOrder')
        .select('order_code, direction, warehouse_type, booking_category, plan_dropped, warehouse_id, date, ncc_id, status').in('id', consolidationIds)
      const secs = (secondaryOrders ?? []) as (ConsolOrder & { ncc_id?: string | null; status?: string | null })[]
      // ĐVVT chỉ gom lệnh của CHÍNH công ty mình (cùng luật với orderAllowed ở đầu file)
      const otherCarrier = req.user?.ncc_id ? secs.find(o => o.ncc_id !== req.user!.ncc_id) : undefined
      if (otherCarrier) return fail(res, 403, 'FORBIDDEN', `Không gom được Số xe ${otherCarrier.order_code ?? ''} — ${CARRIER_FORBIDDEN.toLowerCase()}.`)

      // KHO + NGÀY: picker (listConsolidatable) vốn chỉ liệt kê lệnh CÙNG kho/CÙNG ngày/CÙNG ĐVVT,
      // nhưng đường ghi nhận thẳng id từ body ⇒ gọi API bằng id lệnh kho khác là ghi đè được dòng xe
      // của kho đó (ghi thẳng, không qua RPC, không để lại booked_by). Gác đúng bất biến của picker.
      const lac = secs.find(o => primary?.warehouse_id && o.warehouse_id && o.warehouse_id !== primary.warehouse_id)
      if (lac) return fail(res, 403, 'FORBIDDEN',
        `Không gom được Số xe ${lac.order_code ?? ''} — lệnh thuộc KHO KHÁC. Chỉ gom các lệnh cùng kho, cùng ngày.`)
      const lechNgay = secs.find(o => primary?.date && o.date && String(o.date).slice(0, 10) !== String(primary.date).slice(0, 10))
      if (lechNgay) return fail(res, 422, 'DATE_MISMATCH',
        `Không gom được Số xe ${lechNgay.order_code ?? ''} — lệnh ngày ${String(lechNgay.date).slice(0, 10)}, khác ngày xe đang đặt lịch (1 xe chạy 1 ngày).`)

      if (primary?.direction && secs.some(o => o.direction !== primary!.direction)) {
        const dirLabel = primary.direction === 'OUTBOUND' ? 'Xuất' : 'Nhập'
        return fail(res, `Không thể gom đơn khác hướng: ${dirLabel} chỉ đi với ${dirLabel}`, 400)
      }
      if (primary?.warehouse_type && secs.some(o => o.warehouse_type && o.warehouse_type !== primary!.warehouse_type))
        return fail(res, `Không thể gom đơn khác loại kho: chỉ gom được các đơn cùng loại kho "${primary.warehouse_type}"`, 400)

      // Nhánh gom ghi THẲNG slot_id sang vslot đơn phụ ⇒ đơn phụ đã NGỪNG HIỆU LỰC cũng chiếm chỗ
      // được qua cửa này, lách gác "lệnh NGỪNG" ở trên.
      const chet = secs.find(o => o.plan_dropped || o.status === 'CANCELLED')
      if (chet) return fail(res, 422, chet.plan_dropped ? 'TMS_PLAN_DROPPED' : 'ORDER_CANCELLED',
        `Không gom được Số xe ${chet.order_code ?? ''} — lệnh ${chet.plan_dropped ? 'đã NGỪNG HIỆU LỰC (Kế hoạch xuất không còn Số xe này)' : 'đã huỷ'}.`)

      // CỬA đặt lịch: xe chạy chung là 1 xe VẬT LÝ nên chỉ đậu MỘT cửa. warehouse_type ở trên KHÔNG
      // chặn được vì đó là hàng xe CHỞ (chuỗi ghép) — cửa là trường RIÊNG, giá trị ĐƠN.
      const cuaChinh = primary?.booking_category ?? null
      const lech = secs.find(o => cuaChinh && o.booking_category && o.booking_category !== cuaChinh)
      if (lech) return fail(res, 422, 'BOOKING_CATEGORY_MISMATCH',
        `Không gom được Số xe ${lech.order_code ?? ''} (cửa ${lech.booking_category}) vào xe đang đặt lịch tại cửa ${cuaChinh}`
        + ' — xe chạy chung chỉ đậu MỘT cửa. Sửa "Loại kho booking" ở tab Kế hoạch xuất nếu khai nhầm.')
    }

    // Kế toán NGUYÊN TỬ qua RPC khi đổi slot, đổi biển số, HOẶC chỉ đổi trạng thái mà dòng bắt đầu CHIẾM CHỖ
    // (PENDING → BOOKED trên khung đã gán): ghi thẳng bỏ qua phép đếm sức chứa (rà Gemini TMS-02b).
    const statusTakesSeat = !!newSlotId && status !== undefined && vslotStartsOccupying(existing.status as string, status)
    const statusFreesSeat = !!newSlotId && status !== undefined && vslotStartsOccupying(status, existing.status as string)
    if (isChangingSlot || isChangingPlate || statusTakesSeat) {
      const finalStatus = status !== undefined
        ? status
        : isChangingSlot
          ? (newSlotId ? (license_plate !== undefined && !license_plate ? 'PENDING' : 'BOOKED') : 'PENDING')
          : (existing.status as string)   // chỉ đổi biển: giữ nguyên trạng thái (ARRIVED/DONE…)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: rpcRes, error: rpcErr } = await (supabase.rpc as any)('book_vehicle_slot', {
        p_vslot_id: id, p_new_slot_id: newSlotId, p_plate: newPlate,
        p_status: finalStatus, p_actor: user?.name || null,
      })
      if (rpcErr) return fail(res, rpcErr)
      if (rpcRes === 'PLATE_OTHER_CARRIER') return fail(res, 409, 'PLATE_OTHER_CARRIER', `Xe ${newPlate} đang giữ khung giờ này cho lệnh của nhà xe khác — kiểm lại biển số.`)
      if (rpcRes === 'FULL')           return fail(res, 'Slot đã hết chỗ', 409)
      if (rpcRes === 'SLOT_NOT_FOUND') return fail(res, 'Slot không tồn tại', 404)
      if (rpcRes === 'NOT_FOUND')      return fail(res, 'Không tìm thấy vehicle slot', 404)
    }

    // Validate gate_registration_id: cảnh báo nếu link sai thứ tự lần (nhưng vẫn cho phép)
    let sequenceWarning: string | null = null
    if (gate_registration_id !== undefined && gate_registration_id) {
      const { data: gateReg } = await supabase
        .from('gate_registrations')
        .select('id, license_plate, date, registration_number, warehouse_id')
        .eq('id', gate_registration_id)
        .single()

      if (gateReg) {
        const g = gateReg as { license_plate: string | null; date: string; registration_number: number; warehouse_id: string }
        if (g.license_plate) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { data: sameOrder } = await supabase.from('TmsOrder')
            .select('id').eq('id', existing.order_id).single()
          if (sameOrder) {
            const { count: gatesBefore } = await supabase
              .from('gate_registrations')
              .select('*', { count: 'exact', head: true })
              .eq('license_plate', g.license_plate)
              .eq('date', g.date)
              .eq('warehouse_id', g.warehouse_id)
              .lt('registration_number', g.registration_number)

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const { data: samePlateSlotsData } = await supabase.from('TmsVehicleSlot')
              .select('id, order_id, gate_registration_id, created_at')
              .eq('license_plate', g.license_plate)
              .neq('id', id)
              .not('gate_registration_id', 'is', null)
              .order('created_at')

            const linkedBefore = ((samePlateSlotsData ?? []) as { gate_registration_id: string }[]).length
            const expectedGateIndex = linkedBefore
            if ((gatesBefore ?? 0) !== expectedGateIndex) {
              sequenceWarning = `Cảnh báo: Xe ${g.license_plate} đã có ${gatesBefore ?? 0} lần đăng ký trước đó — bạn đang link lần ${g.registration_number} vào slot không đúng thứ tự (nên là lần ${expectedGateIndex + 1})`
            }
          }
        }
      }
    }

    // Cập nhật các trường KHÔNG liên quan kế toán (slot_id/license_plate/status do RPC xử lý)
    const updates: Record<string, unknown> = { booked_by: user?.name || null, updated_at: now }
    if (driver_name          !== undefined) updates.driver_name          = driver_name || null
    if (driver_phone         !== undefined) updates.driver_phone         = driver_phone || null
    if (gate_registration_id !== undefined) updates.gate_registration_id = gate_registration_id || null
    // status chỉ set qua plain update khi RPC KHÔNG được gọi (không đổi slot/biển)
    if (status !== undefined && !(isChangingSlot || isChangingPlate || statusTakesSeat)) updates.status = status

    // Consolidation: tạo group mới (lần đầu) hoặc thêm đơn vào group hiện có (BOOKED).
    // MỌI phép KIỂM của nhánh này đã chạy TRƯỚC RPC (xem khối "GÁC GOM ĐƠN CHẠY CHUNG" ở trên) —
    // ở đây chỉ còn phần GHI, vốn phải đứng sau khi kế toán slot đã xong.
    let newGroupId: string | null = null
    const orderIds = consolidationIds
    if (orderIds.length > 0) {
      if (existing.status === 'PENDING') {
        newGroupId = randomUUID()
        updates.consolidation_group_id = newGroupId
        updates.is_consolidation_primary = true
      } else if (['BOOKED', 'ARRIVED'].includes(existing.status as string)) {
        newGroupId = (existing.consolidation_group_id as string | null) ?? randomUUID()
        if (!existing.consolidation_group_id) {
          updates.consolidation_group_id = newGroupId
          updates.is_consolidation_primary = true
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('TmsVehicleSlot')
      .update(updates).eq('id', id)
      .select('*, slot:DeliverySlot!slot_id(id, date, time_from, time_to, direction, cargo_type, max_vehicles, booked_count)')
      .single()
    if (error) return fail(res, error)
    // Dòng thôi chiếm chỗ qua ghi thẳng ⇒ đếm lại khung để booked_count không giữ chỗ ma
    if (statusFreesSeat && !(isChangingSlot || isChangingPlate)) await supabase.rpc('recount_slot', { p_slot_id: newSlotId as string })

    // Áp cùng slot+plate cho xe chính của các đơn chạy chung (cùng biển → recount không tăng số chỗ)
    if (newGroupId && orderIds.length > 0) {
      const finalSlotId = newSlotId
      const finalPlate  = newPlate

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: candidateSlots } = await supabase.from('TmsVehicleSlot')
        .select('id, order_id, status, consolidation_group_id')
        .in('order_id', orderIds)
        .eq('status', 'PENDING')
        .is('consolidation_group_id', null)
        .order('created_at', { ascending: true })

      const seen = new Set<string>()
      const eligible = ((candidateSlots ?? []) as { id: string; order_id: string; status: string; consolidation_group_id: string | null }[])
        .filter(s => { if (seen.has(s.order_id)) return false; seen.add(s.order_id); return true })

      if (eligible.length > 0) {
        // SO-SÁNH-RỒI-GHI: lặp lại ĐÚNG điều kiện đã lọc ở câu SELECT ngay trên câu UPDATE.
        // Ghi mù theo ảnh chụp (`.eq('id')` trần) làm MẤT CẬP NHẬT im lặng: giữa hai câu, người
        // khác có thể vừa đặt lịch cho chính dòng xe đó (RPC nguyên tử, hợp lệ) — câu ghi mù sẽ
        // đè booking của họ sang khung của mình, không ai được báo, và khung CŨ của họ giữ lại 1
        // chỗ ma (không có lời gọi recount nào cho khung cũ). Thêm 2 điều kiện thì dòng đã đổi
        // trạng thái sẽ KHÔNG khớp và bị bỏ qua — thà gom thiếu 1 xe còn hơn xoá booking người khác.
        const ghi = await Promise.all(eligible.map(s =>
          supabase.from('TmsVehicleSlot').update({
            slot_id: finalSlotId, license_plate: finalPlate, status: 'BOOKED',
            consolidation_group_id: newGroupId, is_consolidation_primary: false, updated_at: now,
          }).eq('id', s.id).eq('status', 'PENDING').is('consolidation_group_id', null).select('id')
        ))
        const bo = eligible.length - ghi.filter(r => (r.data ?? []).length > 0).length
        if (bo > 0) console.warn(`[consolidation] bỏ qua ${bo} xe phụ vừa đổi trạng thái (người khác đặt lịch xen giữa)`)
        // Recount slot đích sau khi thêm các xe gom (cùng biển → số chỗ không đổi, nhưng đảm bảo cache đúng)
        if (finalSlotId) await supabase.rpc('recount_slot', { p_slot_id: finalSlotId })
      }
    }

    // Cascade + re-sort position khi slot hoặc biển số thay đổi
    const relinkPlate = newPlate as string | null
    const isChangingPlateForRelink = isChangingPlate

    if (isChangingSlot) {
      const newSlot = (data as { slot?: { time_from?: string; time_to?: string } | null }).slot
      await supabase
        .from('gate_registrations')
        .update({
          booking_slot_from: newSlot?.time_from ?? null,
          booking_slot_to:   newSlot?.time_to ?? null,
          updated_at: now,
        })
        .eq('tms_vehicle_slot_id', id)
    }

    if ((isChangingSlot || isChangingPlateForRelink) && relinkPlate) {
      await relinkGatesByPlate(relinkPlate, existing.order_id as string)
    }
    if (isChangingPlateForRelink && (existing.license_plate as string | null)) {
      await relinkGatesByPlate(existing.license_plate as string, existing.order_id as string)
    }

    const result = sequenceWarning ? { ...data, _warning: sequenceWarning } : data
    return ok(res, result)
  } catch (e) { return fail(res, String(e)) }
}

// PATCH /api/tms/vehicle-slots/:id/revoke — thu hồi booking, bỏ qua kiểm tra giờ (quyền đặc biệt)
export async function revokeVehicleSlot(req: Request, res: Response) {
  return releaseInternal(req, res, { skipTimeCheck: true })
}

// PATCH /api/tms/vehicle-slots/:id/release — trả lại: tách khỏi nhóm (nếu có), xoá slot+biển số+sdt
export async function releaseVehicleSlot(req: Request, res: Response) {
  return releaseInternal(req, res, { skipTimeCheck: false })
}

// Dùng chung cho release/revoke (RPC vehicle_slot_release). revoke bỏ qua kiểm tra giờ.
async function releaseInternal(req: Request, res: Response, opts: { skipTimeCheck: boolean }) {
  try {
    const { id } = req.params
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const user = req.user
    if (!(await guardSlotWh(req, res, id))) return

    const { data: existing, error: fetchErr } = await supabase.from('TmsVehicleSlot')
      .select('id, slot_id, status, order_id, gate_entry_at').eq('id', id).maybeSingle()
    if (fetchErr) return fail(res, fetchErr)
    if (!existing) return fail(res, 'Không tìm thấy vehicle slot', 404)

    // Xe đã đến / đã xong: "Trả lại" không áp dụng nữa (cùng luật với cửa đổi khung — 16/12, TMS-11); "Thu hồi" là quyền đặc biệt nên còn gỡ được
    // xe đã đến, nhưng xe đã làm hàng xong thì không ai gỡ
    if (existing.status === 'DONE' || (!opts.skipTimeCheck && vslotArrived(existing)))
      return fail(res, `Xe đã ${existing.status === 'DONE' ? 'làm hàng xong' : 'đến kho'} — không trả lại khung giờ được nữa`, 400)

    if (!opts.skipTimeCheck && existing.slot_id) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: oldSlot } = await supabase.from('DeliverySlot')
        .select('date, time_from').eq('id', existing.slot_id).single()
      if (oldSlot) {
        const slotStart = new Date(`${oldSlot.date}T${oldSlot.time_from}+07:00`).getTime()
        if (Date.now() >= slotStart) {
          return fail(res, 'Đã qua giờ, không thể trả lại khung giờ', 400)
        }
      }
    }

    // Nhả khung + tách khỏi nhóm chạy chung + xoá tài xế / lượt cổng / "Đã giao" + đếm lại khung — một giao dịch, dùng chung với huỷ lệnh và đổi kế hoạch
    const { data: oldPlate, error: rpcErr } = await supabase.rpc('vehicle_slot_release', { p_vslot_id: id, p_actor: user?.name ?? '' })
    if (rpcErr) return fail(res, rpcErr)
    const { data, error } = await supabase.from('TmsVehicleSlot')
      .select('*, slot:DeliverySlot!slot_id(id, date, time_from, time_to, direction, cargo_type, max_vehicles, booked_count)').eq('id', id).single()
    if (error) return fail(res, error)
    if (oldPlate) await relinkGatesByPlate(String(oldPlate), existing.order_id as string)
    return ok(res, data)
  } catch (e) { return fail(res, String(e)) }
}

// DELETE /api/tms/vehicle-slots/:id  — xoá xe phụ (PENDING hoặc BOOKED)
export async function deleteVehicleSlot(req: Request, res: Response) {
  try {
    const { id } = req.params
    const now = new Date().toISOString()
    if (!(await guardSlotWh(req, res, id))) return

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: existing, error: fetchErr } = await supabase.from('TmsVehicleSlot')
      .select('id, slot_id, status, order_id, license_plate, consolidation_group_id, is_consolidation_primary, gate_entry_at').eq('id', id).maybeSingle()
    if (fetchErr) return fail(res, fetchErr)
    if (!existing) return fail(res, 'Không tìm thấy vehicle slot', 404)
    if (!['PENDING', 'BOOKED'].includes(existing.status as string) || vslotArrived(existing)) return fail(res, 'Chỉ xoá được xe chưa thực hiện', 400)

    // Không cho xoá slot duy nhất của đơn
    const { data: siblings } = await supabase.from('TmsVehicleSlot')
      .select('id').eq('order_id', existing.order_id)
    if ((siblings ?? []).length <= 1) return fail(res, 'Không thể xoá xe duy nhất của đơn hàng', 400)

    // Kiểm lại dưới khoá + xoá + đếm lại khung trong MỘT giao dịch (16/12, TMS-15): hai người cùng xoá hai dòng xe cuối thì lệnh không còn 0 xe
    const { data: del, error } = await supabase.rpc('tms_vehicle_slot_delete', { p_id: id })
    if (error) return fail(res, error)
    if (del === 'NOT_FOUND') return fail(res, 'Không tìm thấy vehicle slot', 404)
    if (del === 'LAST') return fail(res, 'Không thể xoá xe duy nhất của đơn hàng', 400)
    if (del === 'BUSY') return fail(res, 'Chỉ xoá được xe chưa thực hiện', 400)

    // Xử lý consolidation group
    const groupId = existing.consolidation_group_id as string | null
    if (groupId) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: mates } = await supabase.from('TmsVehicleSlot')
        .select('id, is_consolidation_primary')
        .eq('consolidation_group_id', groupId)
        .neq('id', id)
      const mateList = (mates ?? []) as { id: string; is_consolidation_primary: boolean }[]
      if (mateList.length === 1) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await supabase.from('TmsVehicleSlot').update({
          consolidation_group_id: null, is_consolidation_primary: false, updated_at: now,
        }).eq('id', mateList[0].id)
      } else if (mateList.length >= 2 && (existing.is_consolidation_primary as boolean)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await supabase.from('TmsVehicleSlot').update({
          is_consolidation_primary: true, updated_at: now,
        }).eq('id', mateList[0].id)
      }
    }

    const deletedPlate = existing.license_plate as string | null
    if (deletedPlate) await relinkGatesByPlate(deletedPlate, existing.order_id as string)

    return ok(res, { id })
  } catch (e) { return fail(res, String(e)) }
}
