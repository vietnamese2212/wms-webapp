// ĐỢT B (user chốt 03/08): Kế hoạch VC (lệnh booking bên TMS) là KẾT QUẢ DẪN XUẤT của Kế hoạch xuất.
// Điều vận nạp kế hoạch 1 lần → lệnh vận chuyển tự có để đặt khung giờ, khỏi upload 2 nơi.
//
// KHÓA = SỐ XE (khvc_lines.group_code = GroupDeliveryOrder.group_code = TmsOrder.order_code):
//   • sửa/thêm/bớt DO trong xe → lệnh + KHUNG GIỜ ĐÃ ĐẶT giữ nguyên, chỉ cập nhật số liệu
//   • CẢ XE biến mất khỏi kế hoạch → đánh dấu "kế hoạch đã bỏ" + TỰ NHẢ khung giờ cho xe khác
//   • xe xuất hiện lại → lệnh sống lại NHƯNG KHÔNG kèm khung giờ (phải booking lại — user chốt)
// Số xe đã có lệnh up tay từ trước → NHẬN NUÔI (cập nhật + đóng dấu KHVC), KHÔNG tạo lệnh trùng
// (order_code UNIQUE — tạo trùng sẽ 23505 và làm hỏng cả lượt upload).
//
// Đồng bộ là AUGMENT: hỏng đồng bộ KHÔNG được làm hỏng việc nạp kế hoạch (caller bọc try/catch).
import { randomUUID } from 'crypto'
import type { Request } from 'express'
import { supabase } from '../lib/supabase'
import { fetchAllByIdChunks } from '../utils/pagination'
import { logOutboundEvents, actorOf } from './outboundEvents'
import { qtyEntryDecimal, type MatUnits } from '../utils/qtyUnits'

const now = () => new Date().toISOString()

type GdoRow = {
  id: string; group_code: string; status: string; delivery_date: string | null
  warehouse_id: string | null; warehouse_type: string | null; dvvt: string | null
  plan_dropped: boolean | null; awaiting_sap: boolean | null
}
type KLine = { group_code: string; npp: string | null; veh_type: string | null; dvvt: string | null; note: string | null; booking_category: string | null }
type OrderRow = { id: string; order_code: string; origin: string | null; plan_dropped: boolean | null; ncc_id: string | null; booking_category: string | null }
type SlotRow = { id: string; order_id: string; slot_id: string | null; status: string; license_plate: string | null; gate_registration_id?: string | null }

// errors (24/10, rà chuỗi điều vận): lỗi ghi từng phần trước chỉ console.error ⇒ cửa gọi (Xoá kế hoạch · đổi ngày …) báo "xong" trong khi
// lệnh VC vẫn giữ khung giờ. Nay gom lại để cửa gọi trả `replan_error` + nút Thử lại.
export type TmsPlanSyncResult = { created: number; updated: number; dropped: number; reopened: number; slots_released: number; rebooked: number; errors: string[] }

export async function syncTmsPlanFromKhvc(req: Request, groupCodes: string[]): Promise<TmsPlanSyncResult> {
  const out: TmsPlanSyncResult = { created: 0, updated: 0, dropped: 0, reopened: 0, slots_released: 0, rebooked: 0, errors: [] }
  const gcs = [...new Set(groupCodes.map(g => String(g ?? '').trim()).filter(Boolean))]
  if (!gcs.length) return out
  const actor = actorOf(req, 'KHVC-SYNC')
  const t = now()

  // 1) Chuyến (nguồn của ngày/kho/loại kho) — xe chưa dựng được chuyến thì chưa có gì để đặt lịch
  const gdos = await fetchAllByIdChunks(gcs, chunk => supabase.from('GroupDeliveryOrder')
    .select('id, group_code, status, delivery_date, warehouse_id, warehouse_type, dvvt, plan_dropped, awaiting_sap')
    .in('group_code', chunk).order('id')) as GdoRow[]
  if (!gdos.length) return out
  const gdoByGc = new Map(gdos.map(g => [g.group_code, g]))

  // 2) Dòng kế hoạch (nguồn của NPP + Loại xe — điều vận khai, không suy từ chuyến)
  const lines = await fetchAllByIdChunks(gcs, chunk => supabase.from('khvc_lines')
    .select('group_code, npp, veh_type, dvvt, note, booking_category').in('group_code', chunk)
    .neq('sync_status', 'OBSOLETE').order('group_code')) as KLine[]
  const linesByGc = new Map<string, KLine[]>()
  for (const l of (lines ?? [])) { const a = linesByGc.get(l.group_code) ?? []; a.push(l); linesByGc.set(l.group_code, a) }

  // 3) Số liệu để đặt lịch (pallet/tấn) — chỉ có SAU khi VL06O về; chuyến đang chờ thì để trống,
  //    lượt đồng bộ kế tiếp (lúc kích hoạt) sẽ điền. Pallet lấy từ dòng hàng, KL lấy RPC dùng chung
  //    với trang Phiếu cân (đừng tính lại công thức thứ hai).
  const liveGdoIds = gdos.filter(g => !g.plan_dropped).map(g => g.id)
  const palletsByGdo = new Map<string, number>()
  const boxesByGdo = new Map<string, number>()
  if (liveGdoIds.length) {
    const dos = await fetchAllByIdChunks(liveGdoIds, chunk => supabase.from('OutboundDelivery')
      .select('id, gdo_id').in('gdo_id', chunk).order('id')) as { id: string; gdo_id: string }[]
    const gdoByDo = new Map((dos ?? []).map(d => [d.id, d.gdo_id]))
    const doIds = (dos ?? []).map(d => d.id)
    if (doIds.length) {
      const items = await fetchAllByIdChunks(doIds, chunk => supabase.from('OutboundItem')
        .select('do_id, material_id, cartons_ordered, pallets_estimated').in('do_id', chunk).order('id')) as
        { do_id: string; material_id: string | null; cartons_ordered: number | null; pallets_estimated: number | null }[]
      // BASE UNIT: `cartons_ordered` là số BASE (hộp/chai/KG). Cột "Thùng" của lệnh vận chuyển là
      // ĐƠN VỊ NHẬP (thùng) ⇒ phải quy đổi PER-MÃ rồi mới cộng — cộng base thô rồi gắn nhãn "thùng"
      // là thổi số (luật cốt tử CLAUDE.md; đo 03/08: 55 base hiện thành "55 thùng").
      const matIds = [...new Set((items ?? []).map(i => i.material_id).filter(Boolean) as string[])]
      const matById = new Map<string, MatUnits>()
      if (matIds.length) {
        const mats = await fetchAllByIdChunks(matIds, chunk => supabase.from('Material')
          .select('id, base_unit, entry_unit, units_per_carton').in('id', chunk).order('id')) as ({ id: string } & MatUnits)[]
        for (const m of (mats ?? [])) matById.set(m.id, m)
      }
      for (const it of (items ?? [])) {
        const gid = gdoByDo.get(it.do_id); if (!gid) continue
        const mat = it.material_id ? matById.get(it.material_id) ?? null : null
        palletsByGdo.set(gid, (palletsByGdo.get(gid) ?? 0) + Number(it.pallets_estimated ?? 0))
        boxesByGdo.set(gid, (boxesByGdo.get(gid) ?? 0) + qtyEntryDecimal(Number(it.cartons_ordered ?? 0), mat))
      }
    }
  }
  const tonsByGdo = new Map<string, number>()
  if (liveGdoIds.length) {
    try {
      for (let i = 0; i < liveGdoIds.length; i += 300) {
        const { data } = await supabase.rpc('gdo_weight_estimates', { p_gdo_ids: liveGdoIds.slice(i, i + 300) })
        for (const w of ((data ?? []) as { gdo_id: string; kg_planned: number | null }[]))
          if (w.kg_planned != null) tonsByGdo.set(w.gdo_id, Number(w.kg_planned) / 1000)
      }
    } catch (e) { console.error('[tmsPlanSync] KL ước tính:', e) }
  }

  // 4) ĐVVT → TransportCompany.id (cột ncc_id của lệnh) — tra 1 lượt theo tên có mặt
  const dvvtNames = [...new Set(gdos.map(g => (g.dvvt ?? '').trim()).filter(Boolean))]
  const nccByName = new Map<string, string>()
  if (dvvtNames.length) {
    const { data } = await supabase.from('TransportCompany').select('id, name').in('name', dvvtNames)
    for (const c of ((data ?? []) as { id: string; name: string }[])) nccByName.set(c.name.trim().toLowerCase(), c.id)
  }

  // 5) Lệnh hiện có theo Số xe
  const orders = await fetchAllByIdChunks(gcs, chunk => supabase.from('TmsOrder')
    .select('id, order_code, origin, plan_dropped, ncc_id, booking_category').in('order_code', chunk).order('id')) as OrderRow[]
  const orderByCode = new Map((orders ?? []).map(o => [o.order_code, o]))

  const events: Parameters<typeof logOutboundEvents>[0] = []
  const dropList: { orderId: string; gc: string; gdoId: string }[] = []
  // Ghi theo LÔ: vòng lặp cũ ghi 1-2 request/xe NỐI TIẾP — nạp kế hoạch 300 xe là ~600 round-trip,
  // mỗi cái chiếm 1 khe pool PostgREST + 3 câu SQL ⇒ chạm trần 60s của Vercel và chết giữa chừng
  // (đúng lớp lỗi đã đo ở nhánh "bỏ kế hoạch hàng loạt" 03/08, nay tái sinh ở nhánh TẠO/CẬP NHẬT).
  const orderInserts: Record<string, unknown>[] = []
  const vslotInserts: Record<string, unknown>[] = []
  const orderUpdates: { id: string; fields: Record<string, unknown> }[] = []
  // ĐỔI ĐVVT / CỬA ĐẶT LỊCH trên xe đã có lệnh (24/10, user chốt "không cần ĐVVT phản hồi"): khung giờ + biển số + tài xế là của ĐVVT CŨ
  // (và của cửa cũ) ⇒ nhả để ĐVVT mới đặt lại; ĐVVT cũ mất quyền thấy xe nên không ai khác sửa được booking đó. Đổi dòng xe cùng ĐVVT giữ nguyên.
  const rebookList: { orderId: string; gc: string; gdoId: string; why: string }[] = []

  for (const gc of gcs) {
    const g = gdoByGc.get(gc)
    if (!g || !g.warehouse_id || !g.delivery_date) continue
    const kl = linesByGc.get(gc) ?? []
    const npp = [...new Set(kl.map(l => (l.npp ?? '').trim()).filter(Boolean))].join(' · ') || null
    const vehType = kl.map(l => (l.veh_type ?? '').trim()).find(Boolean) ?? null
    // CỬA đặt lịch: 1 Số xe chỉ 1 giá trị (trigger DB gác) nên lấy dòng đầu có giá trị là đủ.
    // Đây là giá trị ĐƠN, KHÁC warehouse_type (chuỗi ghép các loại xe CHỞ, dùng cho quyền + lọc).
    const bookingCat = kl.map(l => (l.booking_category ?? '').trim()).find(Boolean) ?? null
    const existing = orderByCode.get(gc)

    // Trường DẪN XUẤT (luôn ghi đè) — KHÔNG đụng gì thuộc về booking (slot/biển số/tài xế)
    const derived = {
      date: String(g.delivery_date).slice(0, 10),
      warehouse_id: g.warehouse_id,
      warehouse_type: g.warehouse_type,
      booking_category: bookingCat,
      npp_name: npp,
      vehicle_type: vehType,
      ncc_id: nccByName.get((g.dvvt ?? '').trim().toLowerCase()) ?? null,
      direction: 'OUTBOUND',
      gdo_refs: gc,
      planned_pallets: palletsByGdo.get(g.id) ? Math.round(palletsByGdo.get(g.id)!) : null,
      planned_boxes: boxesByGdo.get(g.id) ? Math.round(boxesByGdo.get(g.id)!) : null,
      planned_tons: tonsByGdo.get(g.id) ? Number(tonsByGdo.get(g.id)!.toFixed(3)) : null,
      origin: 'KHVC',
      updated_by: actor, updated_at: t,
    }

    // ── Xe bị bỏ khỏi kế hoạch → ngừng hiệu lực + NHẢ khung giờ (gom xử theo LÔ ở dưới) ──
    if (g.plan_dropped) {
      if (!existing || existing.plan_dropped) continue        // chưa có lệnh / đã xử lượt trước
      dropList.push({ orderId: existing.id, gc, gdoId: g.id })
      continue
    }

    // ── Xe còn trong kế hoạch ── (GOM để ghi theo LÔ ở dưới — xem chú thích khối "GHI THEO LÔ")
    if (!existing) {
      const orderId = randomUUID()
      orderInserts.push({
        id: orderId, order_code: gc, ...derived,
        status: 'PENDING', plan_dropped: false, created_by: actor, created_at: t,
      })
      vslotInserts.push({ id: randomUUID(), order_id: orderId, status: 'PENDING', created_at: t, updated_at: t })
      out.created++
      events.push({
        group_code: gc, gdo_id: g.id, event_type: 'TMS_PLAN_CREATED', source: 'PLAN', actor,
        detail: 'Tự sinh lệnh vận chuyển từ Kế hoạch xuất (sẵn sàng đặt khung giờ)',
      })
      continue
    }

    const wasDropped = existing.plan_dropped === true
    if (!wasDropped) {
      const why = existing.ncc_id && derived.ncc_id && existing.ncc_id !== derived.ncc_id ? 'đổi ĐVVT'
        : existing.booking_category && derived.booking_category && existing.booking_category !== derived.booking_category ? `đổi cửa đặt lịch ${existing.booking_category} → ${derived.booking_category}` : null
      if (why) rebookList.push({ orderId: existing.id, gc, gdoId: g.id, why })
    }
    orderUpdates.push({
      id: existing.id,
      fields: { ...derived, ...(wasDropped ? { plan_dropped: false, plan_dropped_at: null } : {}) },
    })
    out.updated++
    if (wasDropped) {
      out.reopened++
      events.push({
        group_code: gc, gdo_id: g.id, event_type: 'TMS_PLAN_REOPENED', source: 'PLAN', actor,
        detail: 'Kế hoạch có lại Số xe này — lệnh vận chuyển hoạt động trở lại, PHẢI đặt khung giờ lại (khung cũ đã nhả)',
      })
    } else if (!existing.origin) {
      events.push({
        group_code: gc, gdo_id: g.id, event_type: 'TMS_PLAN_ADOPTED', source: 'PLAN', actor,
        detail: 'Số xe đã có lệnh vận chuyển tạo tay — cập nhật theo Kế hoạch xuất thay vì tạo lệnh trùng',
      })
    }
  }

  // ── GHI THEO LÔ: tạo lệnh + dòng xe, rồi cập nhật ──────────────────────────
  // INSERT gom chunk 500. Lô hỏng → fallback TỪNG DÒNG để chỉ mất đúng xe hỏng (chuẩn upload của dự
  // án), và 23505 vẫn nuốt như cũ: lượt khác vừa tạo cùng Số xe thì lượt sau tự cập nhật.
  {
    const okOrderIds = new Set<string>()
    for (let i = 0; i < orderInserts.length; i += 500) {
      const chunk = orderInserts.slice(i, i + 500)
      const { error } = await supabase.from('TmsOrder').insert(chunk)
      if (!error) { for (const r of chunk) okOrderIds.add(String(r.id)); continue }
      for (const r of chunk) {
        const { error: e1 } = await supabase.from('TmsOrder').insert(r)
        if (!e1) okOrderIds.add(String(r.id))
        else if (e1.code !== '23505') { console.error('[tmsPlanSync] tạo lệnh:', e1.message); out.errors.push(`tạo lệnh VC ${String(r.order_code)}: ${e1.message}`) }
      }
    }
    // 1 lệnh luôn có sẵn 1 dòng xe để đặt khung giờ — CHỈ cho lệnh đã tạo được (tránh dòng xe mồ côi)
    const vslots = vslotInserts.filter(v => okOrderIds.has(String(v.order_id)))
    for (let i = 0; i < vslots.length; i += 500) {
      const { error } = await supabase.from('TmsVehicleSlot').insert(vslots.slice(i, i + 500))
      if (error) { console.error('[tmsPlanSync] tạo dòng xe:', error.message); out.errors.push(`tạo dòng xe của lệnh VC: ${error.message}`) }
    }
    out.created -= orderInserts.length - okOrderIds.size

    // UPDATE: mỗi xe một bộ giá trị riêng nên không gộp được thành 1 câu — chạy SONG SONG có trần 8
    // (pool PostgREST ~10 khe; bắn hết cùng lúc là tự xếp hàng chặn chính mình).
    for (let i = 0; i < orderUpdates.length; i += 8) {
      await Promise.all(orderUpdates.slice(i, i + 8).map(async u => {
        const { error } = await supabase.from('TmsOrder').update(u.fields).eq('id', u.id)
        if (error) { console.error('[tmsPlanSync] cập nhật lệnh:', error.message); out.errors.push(`cập nhật lệnh VC: ${error.message}`) }
      }))
    }
  }

  if (rebookList.length) {
    const rb = await releaseBookingsFor(rebookList, actor)
    out.rebooked += rb.rebooked
    out.slots_released += rb.released
    out.errors.push(...rb.errors)
    events.push(...rb.events)
  }

  // ── LÔ: bỏ hàng loạt (điều vận bỏ cả ngày) ──────────────────────────────────
  // Nhả khung giờ vẫn phải đi TỪNG dòng xe qua RPC nguyên tử (đếm chỗ không được ghi tay), nhưng
  // chạy song song có TRẦN — pool PostgREST ~10 khe, bắn hết cùng lúc là tự chặn chính mình.
  if (dropList.length) {
    const orderIds = dropList.map(d => d.orderId)

    // ⚠️ ĐÁNH DẤU `plan_dropped` TRƯỚC, RỒI MỚI đọc + nhả khung. Thứ tự ngược lại (đọc → nhả →
    // đánh dấu) để hở một cửa sổ đua có thật: người đặt lịch chen vào GIỮA thấy cờ vẫn false nên
    // gác TMS_PLAN_DROPPED cho qua, RPC chiếm chỗ hợp lệ — rồi lệnh bị đánh dấu chết ngay sau đó.
    // Chỗ ấy KHÔNG lượt đồng bộ nào nhả lần hai (nhánh trên `continue` với mọi lệnh đã dropped),
    // nên nó nằm im tới khi có người tình cờ phát hiện. Đặt cờ trước thì mọi booking tới sau bị
    // gác chặn, còn booking đã COMMIT trước đó nằm trong ảnh chụp ở dưới và được nhả đúng.
    for (let i = 0; i < orderIds.length; i += 300) {
      const { error } = await supabase.from('TmsOrder')
        .update({ plan_dropped: true, plan_dropped_at: t, origin: 'KHVC', updated_by: actor, updated_at: t })
        .in('id', orderIds.slice(i, i + 300))
      if (error) out.errors.push(`ngừng lệnh VC: ${error.message}`)
    }

    const slotRows: SlotRow[] = []
    for (let i = 0; i < orderIds.length; i += 300) {
      const { data, error } = await supabase.from('TmsVehicleSlot')
        .select('id, order_id, slot_id, status, license_plate, gate_registration_id').in('order_id', orderIds.slice(i, i + 300))
      if (error) out.errors.push(`đọc khung giờ để nhả: ${error.message}`)
      slotRows.push(...((data ?? []) as SlotRow[]))
    }
    // Xe ĐÃ ĐĂNG KÝ CỔNG thì không tự nhả (cùng luật `releaseBookingsFor`, 15/12 OUT-19): xe đang ở bãi, nhả khung là cổng mất dấu xe
    const atGate = new Set(slotRows.filter(s => s.gate_registration_id).map(s => s.order_id))
    const booked = slotRows.filter(s => s.slot_id && !s.gate_registration_id)
    const releasedByOrder = new Map<string, number>()
    for (let i = 0; i < booked.length; i += 8) {
      const batch = booked.slice(i, i + 8)
      const oks = await Promise.all(batch.map(async s => {
        const { error } = await supabase.rpc('book_vehicle_slot', {
          p_vslot_id: s.id, p_new_slot_id: null, p_plate: null, p_status: 'PENDING', p_actor: actor,
        })
        if (error) { console.error('[tmsPlanSync] nhả khung giờ:', error.message); out.errors.push(`nhả khung giờ ${s.order_id}: ${error.message}`); return null }
        return s.order_id
      }))
      for (const oid of oks) if (oid) releasedByOrder.set(oid, (releasedByOrder.get(oid) ?? 0) + 1)
    }
    out.slots_released = [...releasedByOrder.values()].reduce((a, b) => a + b, 0)
    out.dropped = dropList.length
    for (const d of dropList) {
      const n = releasedByOrder.get(d.orderId) ?? 0
      events.push({
        group_code: d.gc, gdo_id: d.gdoId, event_type: 'TMS_PLAN_DROPPED', source: 'PLAN', actor,
        detail: atGate.has(d.orderId)
          ? `Kế hoạch bỏ Số xe này nhưng xe đã đăng ký cổng — lệnh vận chuyển ngừng hiệu lực, KHÔNG tự nhả khung giờ của xe đang ở bãi${n > 0 ? ` (đã nhả ${n} khung của xe chưa tới)` : ''}; xử tay ở Đặt lịch / Đăng ký cổng`
          : n > 0
          ? `Kế hoạch bỏ Số xe này — lệnh vận chuyển ngừng hiệu lực và ĐÃ NHẢ ${n} khung giờ cho xe khác`
          : 'Kế hoạch bỏ Số xe này — lệnh vận chuyển ngừng hiệu lực (chưa đặt khung giờ nào)',
      })
    }
  }

  await logOutboundEvents(events)
  return out
}

/** ĐỔI ĐVVT / CỬA ĐẶT LỊCH trên lệnh VC đã có (24/10): nhả khung giờ + xoá biển số / tài xế của bên cũ (RPC nguyên tử đếm lại chỗ). Xe đã đăng
 *  ký cổng thì KHÔNG nhả — xe đang ở bãi, ghi vết để người xử tay. MỘT hàm cho mọi cửa đổi ĐVVT: đồng bộ theo Kế hoạch xuất (trên) và đường
 *  tắt đổi ĐVVT xe đã chốt của bàn ghép xe (`updateTripInner` ghi thẳng ncc_id) — gói 61 [11k] bắt cửa thứ hai đi vòng qua luật này.
 *  Trả vết để cửa gọi tự ghi (đường đồng bộ ghi chung một lô). */
export async function releaseBookingsFor(list: { orderId: string; gc: string; gdoId: string | null; why: string }[], actor: string | null): Promise<{ rebooked: number; released: number; errors: string[]; events: Parameters<typeof logOutboundEvents>[0] }> {
  const res = { rebooked: 0, released: 0, errors: [] as string[], events: [] as Parameters<typeof logOutboundEvents>[0] }
  if (!list.length) return res
  const t = now()
  const ids = list.map(r => r.orderId)
  const slots: SlotRow[] = []
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await supabase.from('TmsVehicleSlot').select('id, order_id, slot_id, status, license_plate, gate_registration_id').in('order_id', ids.slice(i, i + 300))
    if (error) { res.errors.push(`đọc khung giờ để đặt lại: ${error.message}`); continue }
    slots.push(...((data ?? []) as SlotRow[]))
  }
  const byOrder = new Map<string, SlotRow[]>()
  for (const s of slots) { const l = byOrder.get(s.order_id) ?? []; l.push(s); byOrder.set(s.order_id, l) }
  for (const r of list) {
    const mine = byOrder.get(r.orderId) ?? []
    const atGate = mine.filter(s => s.gate_registration_id)
    const free = mine.filter(s => !s.gate_registration_id && (s.slot_id || s.license_plate))
    let released = 0
    for (const s of free) {
      if (s.slot_id) {
        const { error } = await supabase.rpc('book_vehicle_slot', { p_vslot_id: s.id, p_new_slot_id: null, p_plate: null, p_status: 'PENDING', p_actor: actor ?? '' })
        if (error) { res.errors.push(`nhả khung giờ ${r.gc}: ${error.message}`); continue }
        released++
      }
      const { error: cErr } = await supabase.from('TmsVehicleSlot').update({ license_plate: null, driver_name: null, driver_phone: null, status: 'PENDING', updated_at: t }).eq('id', s.id)
      if (cErr) res.errors.push(`xoá biển số / tài xế ${r.gc}: ${cErr.message}`)
    }
    if (free.length || atGate.length) {
      res.rebooked++
      res.released += released
      res.events.push({
        group_code: r.gc, gdo_id: r.gdoId, event_type: 'TMS_PLAN_REBOOK', source: 'PLAN', actor,
        detail: atGate.length
          ? `Kế hoạch ${r.why} nhưng xe đã đăng ký cổng — KHÔNG tự nhả khung giờ / biển số; trao đổi với ĐVVT rồi xử tay ở Đặt lịch`
          : `Kế hoạch ${r.why} — đã nhả ${released} khung giờ và xoá biển số / tài xế của bên cũ; ĐVVT mới đặt lại`,
      })
    }
  }
  return res
}
