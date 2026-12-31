// Lõi của reset-trial-data.mjs: danh sách bảng và ba thao tác trên một kết nối `q(sql, params) → rows`. Tách riêng để diễn tập trên Postgres trống.
export const GROUPS = {
  'Tồn kho, pallet, kiểm kho': ['InventoryEntry', 'InventoryAdjustmentLog', 'StocktakeLog', 'inventory_block', 'inventory_block_event', 'PalletOperation', 'PalletLabelPrint', 'SlottingPlan', 'SlottingPlanLine', 'recall_campaign', 'trace_investigations'],
  'Nhập kho': ['ProductionImport', 'inbound_receipts', 'inbound_upload_batches', 'inbound_upload_lines', 'inbound_upload_pallets', 'inbound_plan_lines', 'inbound_return', 'inbound_return_line', 'inbound_return_scan', 'receipt_ratings'],
  'Xuất kho, nhặt lẻ, việc cần làm': ['GroupDeliveryOrder', 'OutboundDelivery', 'OutboundItem', 'OutboundScanEntry', 'outbound_events', 'reconcile_tasks', 'FillOrder', 'FillTask', 'FillTaskScan', 'fill_reconcile_queue', 'fill_reconcile_state', 'wms_tasks', 'wms_task_events', 'wms_replan_queue'],
  'Đơn SAP, điều vận, lệnh xe, cổng': ['erp_outbound_orders', 'erp_od_versions', 'erp_so_lines', 'khvc_lines', 'od_lineage', 'zsd02_upload_log', 'dispatch_plan', 'dispatch_plan_edit', 'dispatch_trip', 'dispatch_trip_od', 'dispatch_od_hidden', 'dispatch_od_hold', 'dispatch_od_outside', 'dispatch_od_segment', 'TmsOrder', 'TmsVehicleSlot', 'gate_registrations'],
  'Sản xuất: mẻ, bồn, sổ đóng gói': ['production_batch', 'production_batch_dev_line', 'production_batch_fact', 'production_batch_stage_tank', 'production_batch_tank', 'batch_requirement', 'batch_consumption', 'batch_pour_scan', 'batch_process_log', 'production_shift_count', 'production_shift_report', 'tank_lot', 'tank_movement', 'tank_fill_void', 'mes_expiry_approval', 'packing_runs', 'packing_logs'],
  'Camera, cảnh báo, thông báo': ['automation_wrap_passes', 'automation_fork_moves', 'automation_fork_orders', 'alert_events', 'user_notifications', 'dashboard_cache', 'x_seed_manifest'],
  'Chấm công, nghỉ phép, phân công': ['Attendance', 'LeaveRequest', 'WorkAssignment', 'WorkAssignmentDemand', 'WorkAssignmentSheet'],
}
export const TABLES = Object.values(GROUPS).flat()
const id = n => `"${n.replace(/"/g, '""')}"`

/** Khoá ngoại trong lược đồ public: { con, cha } */
const fks = q => q(`select c.relname con, p.relname cha, k.conname ten, pg_get_constraintdef(k.oid) luat from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_class p on p.oid = k.confrelid
  where k.contype = 'f' and k.connamespace = 'public'::regnamespace`)
const countAll = async (q, names, schema = 'public') => new Map((await q(names.map(n => `select '${n}' n, count(*)::int c from ${schema}.${id(n)}`).join(' union all '))).map(r => [r.n, Number(r.c)]))

export async function plan(q, tables = TABLES) {
  const all = (await q(`select c.relname n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 1`)).map(r => r.n)
  const unknown = tables.filter(t => !all.includes(t)); if (unknown.length) throw new Error(`không có bảng: ${unknown.join(', ')}`)
  const links = await fks(q), outside = links.filter(l => tables.includes(l.cha) && !tables.includes(l.con))
  if (outside.length) throw new Error(`bảng giữ lại đang trỏ vào bảng sẽ xóa: ${outside.map(l => `${l.con} → ${l.cha}`).join(', ')}`)
  return { counts: await countAll(q, tables), keep: await countAll(q, all.filter(n => !tables.includes(n))), links: links.filter(l => tables.includes(l.con)) }
}

/** Sao lưu rồi xóa trong MỘT giao dịch: sai bất kỳ bước nào thì không có gì thay đổi. */
export async function apply(q, bak, tables = TABLES) {
  await q('begin')
  try {
    await q(`set local lock_timeout = '15s'`); await q('set local statement_timeout = 0')
    await q(`lock table ${tables.map(id).join(', ')}, "DeliverySlot" in access exclusive mode`)
    const { counts, keep } = await plan(q, tables)
    await q(`create schema ${bak}`)
    for (const t of tables) await q(`create table ${bak}.${id(t)} as select * from public.${id(t)}`)
    await q(`create table ${bak}."DeliverySlot" as select id, booked_count from public."DeliverySlot" where booked_count <> 0`)
    const saved = await countAll(q, tables, bak)
    for (const [t, n] of counts) if (saved.get(t) !== n) throw new Error(`sao lưu ${t} thiếu dòng: ${saved.get(t)} / ${n}`)
    await q(`truncate table ${tables.map(t => `public.${id(t)}`).join(', ')}`)
    await q(`update public."DeliverySlot" set booked_count = 0 where booked_count <> 0`)   // số lượt đặt của khung giờ là bộ đếm: không trả về 0 thì khung báo đầy
    const after = await countAll(q, [...tables, ...keep.keys()])
    for (const t of tables) if (after.get(t)) throw new Error(`${t} còn ${after.get(t)} dòng sau khi xóa`)
    for (const [t, n] of keep) if (after.get(t) < n) throw new Error(`bảng giữ lại ${t} mất dòng: ${n} → ${after.get(t)}`)
    await q('commit'); return counts
  } catch (e) { await q('rollback'); throw e }
}

/** Ghi trả toàn bộ từ bản sao lưu; chỉ chạy khi các bảng còn trống, để không trộn với số liệu mới. */
export async function restore(q, bak, tables = TABLES) {
  await q('begin')
  try {
    await q('set local statement_timeout = 0')
    const { counts, links } = await plan(q, tables), dirty = [...counts].filter(([, n]) => n)
    if (dirty.length) throw new Error(`đang có số liệu mới, không ghi trả đè lên: ${dirty.map(([t, n]) => `${t} ${n}`).join(', ')}`)
    const saved = await countAll(q, tables, bak)
    // Các bảng trỏ vòng vào nhau nên không có thứ tự ghi nào đúng: tháo khoá ngoại, ghi đủ, gắn lại (lúc gắn DB kiểm lại từng dòng)
    for (const l of links) await q(`alter table public.${id(l.con)} drop constraint ${id(l.ten)}`)
    for (const t of tables) {
      const cols = (await q(`select b.column_name c from information_schema.columns b join information_schema.columns p on p.table_schema = 'public' and p.table_name = b.table_name and p.column_name = b.column_name
        where b.table_schema = $1 and b.table_name = $2 and p.is_generated = 'NEVER' order by b.ordinal_position`, [bak, t])).map(r => id(r.c)).join(', ')
      await q(`alter table public.${id(t)} disable trigger user`)
      await q(`insert into public.${id(t)} (${cols}) overriding system value select ${cols} from ${bak}.${id(t)}`)
      await q(`alter table public.${id(t)} enable trigger user`)
    }
    for (const l of links) await q(`alter table public.${id(l.con)} add constraint ${id(l.ten)} ${l.luat}`)
    await q(`update public."DeliverySlot" d set booked_count = b.booked_count from ${bak}."DeliverySlot" b where b.id = d.id`)
    const now = await countAll(q, tables)
    for (const [t, n] of saved) if (now.get(t) !== n) throw new Error(`${t} ghi trả thiếu: ${now.get(t)} / ${n}`)
    await q('commit'); return saved
  } catch (e) { await q('rollback'); throw e }
}
