// ĐỢT 2 — Engine đối chiếu SAP↔WMS (line-level, bất biến xuyên 3 GĐ).
// Nhiệm vụ: khi DO SAP đổi (up VL06O lại / sửa DO SAP), tìm các OutboundItem bị ảnh hưởng (qua od_refs),
// PHÂN VÙNG theo trạng thái QUÉT, rồi:
//   • Z1/Z2 (chưa quét)  → TỰ ÁP số/thuộc tính mới (an toàn, không mất dữ liệu vì chưa ai quét)
//   • Z3 (đã quét)       → KHÔNG tự áp → đẩy "Cần xử lý" (giảm < đã quét = BLOCKED cần trả hàng; còn lại NEEDS_REVIEW)
//   • Z4 (đã đóng: quét đủ hoặc chuyến đã Hoàn thành) → RECONCILE_ONLY (chỉ ghi đối soát)
//   • Đổi mã hàng        → NEEDS_REVIEW (QR khác, không tự đổi)
//   • Đổi thuộc tính hiển thị (batch/%date) → TỰ ÁP mọi vùng (không đụng số quét/tồn — an toàn)
// BẤT BIẾN: KHÔNG bao giờ tự sửa/xóa dòng đã quét; auto chỉ khi cartons_scanned=0 mức DÒNG (v2.1).
// Reconcile là AUGMENT — caller phải bọc try/catch để lỗi engine KHÔNG làm hỏng upload cốt lõi.
import { randomUUID } from 'crypto'
import { supabase } from '../lib/supabase'
import { fetchAllByIdChunks, mapLimit } from '../utils/pagination'
import { deliveriesByDo, itemsByOds, type ItemOfOd } from './doLookup'
import { loosePalletRemainder, looseConfigOf, type MatPalletUnits } from '../controllers/wms/outboundController'
import { sendPushToPerm } from './pushService'

const now = () => new Date().toISOString()

export type OdKey = { od_number: string; od_item: string }
export type ReconcileSummary = { auto: number; review: number; blocked: number; recon: number; skipped: number }

type RawLine = { od_number: string; od_item: string; material_code: string | null; qty_base: number | null
  batch: string | null; pct_date_req: number | null; note_delivery: string | null; note_invoice: string | null
  ship_to_code: string | null; ship_to_name: string | null; sync_status: string | null }
const normShipTo = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase()
type ItemRow = ItemOfOd
type GdoInfo = { id: string; status: string; scan_completed_at: string | null; group_code: string; warehouse_id: string | null }

const keyOf = (od: string, item: string) => `${od}__${item}`
/**
 * Chuyến đã ĐÓNG với đối soát SAP. `scan_completed_at` chỉ có khi MỌI dòng quét đủ (hoặc xuất nhanh); nút "Hoàn thành chuyến" trên
 * chuyến xuất thiếu chỉ ghi `status` + `completed_at` ⇒ soi mỗi mốc quét thì nạp lại SAP tự sửa số đặt của chuyến đã xong (OUT-09).
 */
const gdoClosed = (g: Pick<GdoInfo, 'status' | 'scan_completed_at'> | undefined) => !!g?.scan_completed_at || g?.status === 'COMPLETED'
const joinDistinct = (vals: (string | null | undefined)[]) =>
  [...new Set(vals.map(v => String(v ?? '').trim()).filter(Boolean))].join(' | ') || null

/** SAP THÊM DÒNG HÀNG vào DO đang nằm trên chuyến ĐANG XUẤT hoặc ĐÃ XONG (16/12, SAP-14). Dòng mới không có dòng hàng nào của chuyến trỏ tới nên
 *  `reconcileFromSap` không thấy, còn đường dựng lại chuyến chỉ chạy cho chuyến chờ / tạm dừng ⇒ trước đây hàng thêm rơi mất im lặng. Chuyến đang
 *  xuất ⇒ việc OPEN (cổng SAP ở kho chặn hoàn thành tới khi quyết); chuyến đã xong ⇒ chỉ ghi đối soát. Mỗi (chuyến, DO, dòng) báo một lần. */
export async function reportAddedLines(keys: OdKey[], opts: { actor: string | null }): Promise<{ review: number; recon: number }> {
  const out = { review: 0, recon: 0 }
  const ods = [...new Set(keys.map(k => k.od_number).filter(Boolean))]
  if (!ods.length) return out
  const on = (await deliveriesByDo(ods)).filter(d => d.status === 'IN_PROGRESS' || d.status === 'COMPLETED')
  if (!on.length) return out
  const gdoIds = [...new Set(on.map(d => d.gdo_id))]
  const want = new Set(on.flatMap(d => d.dos))
  const hot = keys.filter(k => want.has(k.od_number))
  const [items, raws, olds] = await Promise.all([
    itemsByOds(hot.map(k => k.od_number)),
    fetchAllByIdChunks([...new Set(hot.map(k => k.od_number))], c => supabase.from('erp_outbound_orders').select('od_number, od_item, material_code, material_name, qty_base, sync_status').in('od_number', c).order('id')) as Promise<{ od_number: string; od_item: string; material_code: string | null; material_name: string | null; qty_base: number | null; sync_status: string | null }[]>,
    fetchAllByIdChunks(gdoIds, c => supabase.from('reconcile_tasks').select('gdo_id, od_number, od_item').eq('change_type', 'LINE_ADDED').in('gdo_id', c).order('id')) as Promise<{ gdo_id: string | null; od_number: string | null; od_item: string | null }[]>,
  ])
  const mats = new Set((await fetchAllByIdChunks([...new Set(raws.map(r => r.material_code).filter((x): x is string => !!x))], c => supabase.from('Material').select('material_code').in('material_code', c).eq('is_non_stock', true).order('material_code')) as { material_code: string }[]).map(m => m.material_code))
  const rawBy = new Map(raws.map(r => [keyOf(r.od_number, r.od_item), r]))
  const onTrip = new Set(items.flatMap(i => (i.od_refs ?? []).map(r => `${i.do_id}|${keyOf(r.od_number, r.od_item)}`)))
  // chuyến dựng không qua SAP (dòng hàng không mang od_refs) thì không có mốc để nói "chưa có dòng này"
  const linked = new Set(items.flatMap(i => (i.od_refs ?? []).map(r => `${i.do_id}|${r.od_number}`)))
  const seen = new Set(olds.map(o => `${o.gdo_id}|${keyOf(String(o.od_number), String(o.od_item))}`))
  const t = now()
  const tasks: Record<string, unknown>[] = []
  for (const d of on) for (const k of hot) {
    if (!linked.has(`${d.do_id}|${k.od_number}`)) continue
    const key = keyOf(k.od_number, k.od_item), raw = rawBy.get(key)
    if (!raw || raw.sync_status === 'OBSOLETE' || !(Number(raw.qty_base) > 0) || mats.has(String(raw.material_code))) continue   // mã phi hàng hoá không lên chuyến
    if (onTrip.has(`${d.do_id}|${key}`) || seen.has(`${d.gdo_id}|${key}`)) continue
    seen.add(`${d.gdo_id}|${key}`)
    const closed = d.status === 'COMPLETED'
    const what = `SAP thêm dòng ${raw.material_code ?? '?'} × ${Number(raw.qty_base)} (base) vào DO ${k.od_number} khi chuyến ${closed ? 'đã hoàn thành' : 'đang xuất'} — chuyến chưa có dòng này`
    tasks.push({ id: randomUUID(), item_id: null, gdo_id: d.gdo_id, group_code: d.group_code, material_code: raw.material_code, material_name: raw.material_name, od_number: k.od_number, od_item: k.od_item,
      change_type: 'LINE_ADDED', zone: closed ? 'Z4' : 'Z2', old_ordered: 0, new_ordered: Number(raw.qty_base), scanned: 0, actor: opts.actor, created_at: t, updated_at: t,
      ...(closed ? { action: 'RECONCILE_ONLY', status: 'RESOLVED', detail: `${what}. Chỉ đối soát; phần thêm cần một chuyến khác hoặc báo SAP.` }
        : { action: 'NEEDS_REVIEW', status: 'OPEN', detail: `${what}. Giao thêm trên xe này: kho Tạm dừng chuyến rồi bấm "Áp SAP" (chuyến nhận dòng mới, phần đã quét giữ nguyên). Không giao: "Giữ WMS" + báo SAP.` }) })
    if (closed) out.recon++; else out.review++
  }
  for (let i = 0; i < tasks.length; i += 500) {
    const { error } = await supabase.from('reconcile_tasks').insert(tasks.slice(i, i + 500))
    if (error) throw new Error(error.message)
  }
  return out
}

// Đối chiếu 1 loạt (od,item) đã đổi → xử các item bị ảnh hưởng. Trả tổng kết theo action.
export async function reconcileFromSap(changedKeys: OdKey[], opts: { actor: string | null }): Promise<ReconcileSummary> {
  const sum: ReconcileSummary = { auto: 0, review: 0, blocked: 0, recon: 0, skipped: 0 }
  const odNumbers = [...new Set(changedKeys.map(k => k.od_number).filter(Boolean))]
  if (!odNumbers.length) return sum

  // 1) Tìm item bị ảnh hưởng: od_refs chứa BẤT KỲ od_number đã đổi (recompute idempotent — thừa item vô hại)
  // Hỏi theo LÔ (15/12, OUT-14): bản cũ một request cho mỗi OD, nối tiếp, và nuốt lỗi ⇒ OD nào hỏi hỏng thì bỏ qua im lặng.
  const items: ItemRow[] = await itemsByOds(odNumbers)
  if (!items.length) return sum

  // Dòng đang SOẠN NHẶT LẺ (giữ chỗ — hàng VẬT LÝ đã rời pallet xuống vị trí chờ, user chốt 05/08):
  // KHÔNG được coi là "chưa quét, an toàn" — soạn không tăng cartons_scanned nên phải soi thẳng
  // OutboundScanEntry. Tự áp đổi số ở đây là đổi loose_picking dưới chân người đang soạn.
  const looseByItem = new Map<string, number>()
  {
    const ses = await fetchAllByIdChunks(items.map(i => i.id), chunk => supabase.from('OutboundScanEntry')
      .select('item_id, cartons_scanned').eq('is_loose_picking', true).gt('cartons_scanned', 0)
      .in('item_id', chunk).order('id')) as { item_id: string; cartons_scanned: number }[]
    for (const s of (ses ?? [])) looseByItem.set(s.item_id, (looseByItem.get(s.item_id) ?? 0) + Number(s.cartons_scanned))
  }

  // 2) Nạp GDO (trạng thái/scan_completed_at/kho) qua OutboundDelivery
  const doIds = [...new Set(items.map(i => i.do_id))]
  type DoRow = { id: string; gdo_id: string; ship_to_code: string | null; distributor_name: string | null }
  const dosData = await fetchAllByIdChunks(doIds, c => supabase.from('OutboundDelivery')
    .select('id, gdo_id, ship_to_code, distributor_name').in('id', c).order('id')) as DoRow[]
  const gdoIdByDo = new Map(dosData.map(d => [d.id, d.gdo_id]))
  const gdoIds = [...new Set([...gdoIdByDo.values()])]
  const gdosData = await fetchAllByIdChunks(gdoIds, c => supabase.from('GroupDeliveryOrder')
    .select('id, status, scan_completed_at, group_code, warehouse_id').in('id', c).order('id')) as GdoInfo[]
  const gdoById = new Map(gdosData.map(g => [g.id, g]))

  // 3) Nạp raw HIỆN TẠI (ACTIVE) cho mọi (od,item) mà các item tham chiếu → tính lại
  const allRefKeys = new Set<string>()
  const refOds = new Set<string>()
  for (const it of items) for (const r of (it.od_refs ?? [])) { allRefKeys.add(keyOf(r.od_number, r.od_item)); refOds.add(r.od_number) }
  const rawRows = await fetchAllByIdChunks([...refOds], chunk => supabase.from('erp_outbound_orders')
    .select('od_number, od_item, material_code, qty_base, batch, pct_date_req, note_delivery, note_invoice, ship_to_code, ship_to_name, sync_status')
    .in('od_number', chunk).order('od_number')) as RawLine[]
  const rawByKey = new Map<string, RawLine>()
  for (const r of (rawRows ?? [])) if (r.sync_status !== 'OBSOLETE') rawByKey.set(keyOf(r.od_number, r.od_item), r)

  // 4) Material units (recompute loose)
  const matIds = [...new Set(items.map(i => i.material_id).filter(Boolean) as string[])]
  const matById = new Map<string, MatPalletUnits & { id: string }>()
  if (matIds.length) {
    const mats = await fetchAllByIdChunks(matIds, c => supabase.from('Material')
      .select('id, units_per_carton, entry_unit, base_unit, cartons_per_pallet, warehouse_pallet_overrides, category').in('id', c).order('id')) as (MatPalletUnits & { id: string })[]
    for (const m of mats) matById.set(m.id, m)
  }
  // Policy nhặt lẻ 2 tầng (24/08) — engine dội SAP phải tính CÙNG luật với upload/tạo đơn
  const loosePol = await looseConfigOf(null)

  const tasks: Record<string, unknown>[] = []
  const patches: { id: string; patch: Record<string, unknown> }[] = []   // ghi một lượt sau vòng lặp: file đổi 2.000 dòng mà ghi nối tiếp là quá 60 giây
  const t = now()

  for (const it of items) {
    const refs = it.od_refs ?? []
    if (!refs.length) { sum.skipped++; continue }
    const gdoId = gdoIdByDo.get(it.do_id)
    const gdo = gdoId ? gdoById.get(gdoId) : undefined

    // Recompute từ raw HIỆN TẠI
    let newOrdered = 0, anyRemoved = false, materialChanged = false
    const pcts: number[] = [], batches: (string | null)[] = []
    for (const r of refs) {
      const raw = rawByKey.get(keyOf(r.od_number, r.od_item))
      if (!raw) { anyRemoved = true; continue }        // dòng OD biến mất / OBSOLETE
      newOrdered += Number(raw.qty_base ?? 0)
      if (raw.material_code && it.material_code_raw && String(raw.material_code).trim() !== String(it.material_code_raw).trim()) materialChanged = true
      if (raw.pct_date_req != null) pcts.push(Number(raw.pct_date_req))
      batches.push(raw.batch)
    }
    const newDate = pcts.length ? Math.max(...pcts) : null
    const newBatch = joinDistinct(batches)

    const oldOrdered = Number(it.cartons_ordered)
    const scanned = Number(it.cartons_scanned)
    const qtyChanged = Math.round(newOrdered) !== Math.round(oldOrdered)
    const attrChanged = (newDate ?? null) !== (it.date_required ?? null) || (newBatch ?? null) !== (it.batch_required ?? null)
    if (!qtyChanged && !attrChanged && !materialChanged) { sum.skipped++; continue }

    // Vùng theo trạng thái QUÉT (mốc đóng = `gdoClosed`, KHÔNG dùng item.status)
    const closed = gdoClosed(gdo)
    const zone = closed ? 'Z4' : scanned > 0 ? 'Z3' : (gdo?.status === 'PENDING' ? 'Z1' : 'Z2')

    const changeType = materialChanged ? 'MATERIAL_CHANGED'
      : (anyRemoved && newOrdered < oldOrdered) ? 'LINE_REMOVED'
      : qtyChanged ? (newOrdered > oldOrdered ? 'QTY_INCREASE' : 'QTY_DECREASE')
      : 'ATTR_CHANGED'

    const mu = it.material_id ? matById.get(it.material_id) ?? null : null
    const baseTask = {
      id: randomUUID(), item_id: it.id, gdo_id: gdoId ?? null, group_code: gdo?.group_code ?? null,
      material_code: it.material_code_raw, material_name: null,
      od_number: refs[0]?.od_number ?? null, od_item: refs[0]?.od_item ?? null,
      change_type: changeType, zone,
      old_ordered: oldOrdered, new_ordered: newOrdered, scanned,
      actor: opts.actor, created_at: t, updated_at: t,
    }

    // ── Áp / xếp hàng chờ ──
    const autoApply = (withQty: boolean) => {
      const patch: Record<string, unknown> = { batch_required: newBatch, date_required: newDate, updated_at: t }
      if (withQty) {
        patch.cartons_ordered = newOrdered
        patch.loose_picking = loosePalletRemainder(newOrdered, mu, gdo?.warehouse_id ?? null,
          loosePol.of(gdo?.warehouse_id ?? null, mu?.category ?? null))
        // refresh snapshot od_refs.qty_base = raw hiện tại (nguồn so sánh lần sau)
        patch.od_refs = refs.map(r => ({ od_number: r.od_number, od_item: r.od_item, qty_base: Number(rawByKey.get(keyOf(r.od_number, r.od_item))?.qty_base ?? 0) }))
      }
      patches.push({ id: it.id, patch })
    }

    if (changeType === 'ATTR_CHANGED') {
      // Thuộc tính hiển thị (batch/%date) — an toàn mọi vùng (không đụng số quét/tồn)
      autoApply(false)
      tasks.push({ ...baseTask, action: 'AUTO_APPLIED', status: 'RESOLVED', detail: `Cập nhật yêu cầu: batch/%Date theo SAP (không đổi số lượng)` })
      sum.auto++
      continue
    }
    if (closed) {
      tasks.push({ ...baseTask, action: 'RECONCILE_ONLY', status: 'RESOLVED', detail: `Chuyến đã đóng (đã hoàn thành/GI) — chỉ đối soát; xử bằng trả hàng/điều chỉnh + báo SAP` })
      sum.recon++
      continue
    }
    if (materialChanged) {
      tasks.push({ ...baseTask, action: 'NEEDS_REVIEW', status: 'OPEN', detail: `SAP đổi MÃ HÀNG dòng OD — QR khác, không tự đổi. Kiểm tra & xử tay.` })
      sum.review++
      continue
    }
    // Soạn nhặt lẻ CÓ cộng vào item.cartons_scanned (addItemScanned) nên item đang soạn vốn đã rơi
    // Z3 (không tự áp) — nhưng message "đã quét, chuyến đang xuất" sai bản chất. Tách: chỉ-soạn
    // (chưa quét xuất thật) → message GỠ TRẢ nhặt lẻ (hàng ở vị trí chờ, user chốt 05/08).
    const loosePrepped = looseByItem.get(it.id) ?? 0
    if (loosePrepped > 0 && scanned - loosePrepped <= 0) {
      if (newOrdered < loosePrepped) {
        tasks.push({ ...baseTask, action: 'BLOCKED', status: 'OPEN',
          detail: `SAP giảm còn ${newOrdered} nhưng ĐÃ SOẠN NHẶT LẺ ${loosePrepped} (base, hàng đang ở vị trí chờ) → gỡ trả nhặt lẻ trên chuyến rồi "Áp SAP", hoặc Giữ WMS + báo SAP.` })
        sum.blocked++
      } else {
        tasks.push({ ...baseTask, action: 'NEEDS_REVIEW', status: 'OPEN',
          detail: `SAP đổi ${oldOrdered}→${newOrdered} nhưng chuyến ĐANG SOẠN NHẶT LẺ ${loosePrepped} (base, hàng ở vị trí chờ) → gỡ trả/kiểm hàng rồi "Áp SAP", hoặc Giữ WMS.` })
        sum.review++
      }
      continue
    }
    if (scanned > 0) {
      // Z3 — đã quét → KHÔNG tự áp (v2.1). Giảm < đã quét = BLOCKED (cần trả hàng vật lý).
      if (newOrdered < scanned) {
        tasks.push({ ...baseTask, action: 'BLOCKED', status: 'OPEN',
          detail: `SAP giảm còn ${newOrdered} nhưng ĐÃ QUÉT ${scanned} → cần TRẢ HÀNG ${scanned - newOrdered} (base) rồi sửa ở Xuất kho, hoặc Giữ WMS + báo SAP.` })
        sum.blocked++
      } else {
        tasks.push({ ...baseTask, action: 'NEEDS_REVIEW', status: 'OPEN',
          detail: `SAP đổi ${oldOrdered}→${newOrdered} nhưng đã quét ${scanned} (chuyến đang xuất) → xác nhận rồi "Áp SAP", hoặc Giữ WMS.` })
        sum.review++
      }
      continue
    }
    // Z1/Z2 chưa quét (và không soạn nhặt lẻ) → TỰ ÁP số + loose + thuộc tính
    autoApply(true)
    tasks.push({ ...baseTask, action: 'AUTO_APPLIED', status: 'RESOLVED',
      detail: `Tự áp: ${oldOrdered}→${newOrdered} (base)${anyRemoved ? ' [SAP bỏ dòng OD]' : ''} — chưa quét, an toàn.` })
    sum.auto++
  }

  // 5) SAP ĐỔI KHÁCH GIAO của DO đã lên chuyến (08/10, user chốt "cờ Cần xử lý + chặn kho"). Trước đó nạp ZSD02 THẤY ship-to đổi
  // (nằm trong bizHash) và gọi engine này, nhưng engine chỉ so SL / mã / %Date-lô ⇒ bỏ qua im lặng: chuyến vẫn mang khách cũ —
  // %Date tra theo khách của ĐƠN (C71), phiếu xuất, điểm giao đều sai. KHÔNG tự áp ở vùng nào: đổi khách là quyết định điều vận
  // (xe · tuyến · điểm giao). Việc OPEN ⇒ cổng SAP ở kho (`sapIssueError`) chặn Bắt đầu / quét / Hoàn thành tới khi người quyết.
  // Chỉ kết luận khi SAP mang ĐÚNG MỘT ship-to cho các OD của đơn (nhiều giá trị = dữ liệu lẫn, không đoán); đơn chưa có ship-to
  // (chuyến tạo trước 08/10, không điền được) thì không có mốc để so.
  {
    const odsByDo = new Map<string, Set<string>>()
    const scannedByDo = new Map<string, number>()
    for (const it of items) {
      const s = odsByDo.get(it.do_id) ?? new Set<string>()
      for (const r of it.od_refs ?? []) s.add(r.od_number)
      odsByDo.set(it.do_id, s)
      scannedByDo.set(it.do_id, (scannedByDo.get(it.do_id) ?? 0) + Number(it.cartons_scanned ?? 0))
    }
    const changedDo: { d: DoRow; od: string; to: string; toName: string | null }[] = []
    for (const d of dosData) {
      const was = normShipTo(d.ship_to_code)
      if (!was) continue
      const ods = [...(odsByDo.get(d.id) ?? [])]
      const live = ((rawRows ?? []) as RawLine[]).filter(r => r.sync_status !== 'OBSOLETE' && ods.includes(r.od_number))
      const cur = [...new Set(live.map(r => normShipTo(r.ship_to_code)).filter(Boolean))]
      if (cur.length !== 1 || cur[0] === was) continue
      changedDo.push({ d, od: ods.find(o => live.some(r => r.od_number === o)) ?? ods[0],
        to: cur[0], toName: live.find(r => normShipTo(r.ship_to_code) === cur[0])?.ship_to_name ?? null })
    }
    // Đã có việc cùng (chuyến, OD, khách MỚI) — đang mở HOẶC người đã quyết "Giữ WMS" — thì không đẻ thêm: nạp lại mà OD đó đổi thứ
    // khác cũng gọi lại engine, báo lại đúng chuyện người vừa quyết là cãi người. SAP đổi sang khách khác NỮA thì mới là việc mới.
    const seen = new Set<string>()
    const gIds = [...new Set(changedDo.map(c => c.d.gdo_id))]
    if (gIds.length) {
      const data = await fetchAllByIdChunks(gIds, c => supabase.from('reconcile_tasks').select('gdo_id, od_number, detail')
        .eq('change_type', 'SHIPTO_CHANGED').in('gdo_id', c).order('id'))
      for (const r of data as { gdo_id: string | null; od_number: string | null; detail: string | null }[]) {
        const to = /→ (\S+)/.exec(r.detail ?? '')?.[1]   // khách mới nằm ngay sau "→" trong câu engine tự ghi (khuôn `what` bên dưới)
        if (to) seen.add(`${r.gdo_id}|${r.od_number}|${to}`)
      }
    }
    for (const c of changedDo) {
      if (seen.has(`${c.d.gdo_id}|${c.od}|${c.to}`)) continue
      const gdo = gdoById.get(c.d.gdo_id)
      const closed = gdoClosed(gdo)
      const scanned = scannedByDo.get(c.d.id) ?? 0
      const base = {
        id: randomUUID(), item_id: null, gdo_id: c.d.gdo_id, group_code: gdo?.group_code ?? null,
        material_code: null, material_name: null, od_number: c.od, od_item: null,
        change_type: 'SHIPTO_CHANGED', zone: closed ? 'Z4' : scanned > 0 ? 'Z3' : (gdo?.status === 'PENDING' ? 'Z1' : 'Z2'),
        old_ordered: null, new_ordered: null, scanned, actor: opts.actor, created_at: t, updated_at: t,
      }
      const what = `SAP đổi khách giao DO ${c.od}: ${normShipTo(c.d.ship_to_code)}${c.d.distributor_name ? ` ${c.d.distributor_name}` : ''} → ${c.to}${c.toName ? ` ${c.toName}` : ''}`
      if (closed) {
        tasks.push({ ...base, action: 'RECONCILE_ONLY', status: 'RESOLVED', detail: `${what} — chuyến đã đóng, chỉ đối soát; báo SAP.` })
        sum.recon++
      } else {
        tasks.push({ ...base, action: 'NEEDS_REVIEW', status: 'OPEN',
          detail: `${what} — chuyến vẫn ghi khách cũ. Sửa NPP của DO ở Kế hoạch xuất (hoặc gỡ DO rồi điều lại) rồi bấm "Đã xử lý tay"; giữ khách cũ thì "Giữ WMS" + báo SAP.` })
        sum.review++
      }
    }
  }

  await mapLimit(patches, 8, async ({ id, patch }) => {
    const { error } = await supabase.from('OutboundItem').update(patch).eq('id', id)
    if (error) throw new Error(error.message)
  })

  if (tasks.length) {
    for (let i = 0; i < tasks.length; i += 500) {
      const { error } = await supabase.from('reconcile_tasks').insert(tasks.slice(i, i + 500))
      if (error) throw new Error(error.message)
    }
    // Web Push (Đợt 1 06/08): task OPEN = việc NGƯỜI phải xử → báo người có quyền
    // outbound.reconcile của từng kho. Push là phụ trợ — lỗi không được đụng reconcile.
    try {
      const openByWh = new Map<string | null, number>()
      for (const tk of tasks) {
        if (tk.status !== 'OPEN') continue
        const g = tk.gdo_id ? gdoById.get(tk.gdo_id as string) : undefined
        const wh = g?.warehouse_id ?? null
        openByWh.set(wh, (openByWh.get(wh) ?? 0) + 1)
      }
      for (const [wh, n] of openByWh) {
        await sendPushToPerm('outbound', 'reconcile', wh, {
          title: 'SAP đổi dữ liệu — cần xử lý',
          body: `${n} việc mới trong tab "Cần xử lý" (chuyến đã quét/đang soạn bị SAP đổi số lượng)`,
          url: '/external?tab=reconcile',
          tag: `reconcile-${wh ?? 'all'}`,
        }, 'reconcile')   // tôn trọng cài đặt chuông per user (nút chuông > Cài đặt)
      }
    } catch (e) { console.error('[push] reconcile notify:', e) }
  }
  return sum
}
