// Lõi của reset-warehouse-data.mjs: dọn số liệu chạy thử của MỘT kho, trên một kết nối `q(sql, params) → rows`.
// Gốc = các dòng của kho đó trong những sổ dưới đây; rồi đi theo khoá ngoại gom hết dòng con (thẻ kho, NVL của mẻ, pallet của lần upload…).
// Chạm tới bảng ngoài danh sách, hoặc tới dòng của kho khác, thì DỪNG chứ không xóa lan.
export const LEDGERS = {
  'Tồn kho, tem, kiểm kho': ['InventoryEntry', 'InventoryAdjustmentLog', 'StocktakeLog', 'inventory_block', 'inventory_block_event', 'PalletOperation', 'PalletLabelPrint', 'SlottingPlan', 'SlottingPlanLine'],
  'Nhập kho': ['ProductionImport', 'inbound_receipts', 'inbound_upload_batches', 'inbound_upload_lines', 'inbound_upload_pallets', 'inbound_plan_lines', 'inbound_return', 'inbound_return_line', 'inbound_return_scan', 'receipt_ratings'],
  'Xuất kho, việc cần làm': ['GroupDeliveryOrder', 'OutboundDelivery', 'OutboundItem', 'OutboundScanEntry', 'reconcile_tasks', 'FillOrder', 'FillTask', 'FillTaskScan', 'wms_tasks', 'wms_task_events'],
  'Sản xuất: mẻ, bồn, sổ đóng gói': ['production_batch', 'production_batch_dev_line', 'production_batch_fact', 'production_batch_stage_tank', 'production_batch_tank', 'batch_requirement', 'batch_consumption', 'batch_pour_scan', 'batch_process_log', 'production_shift_count', 'production_shift_report', 'tank_lot', 'tank_movement', 'tank_fill_void', 'mes_expiry_approval', 'packing_runs', 'packing_logs'],
  'Camera': ['automation_wrap_passes', 'automation_fork_moves', 'automation_fork_orders'],
}
const TABLES = Object.values(LEDGERS).flat(), id = n => `"${n.replace(/"/g, '""')}"`

const links = q => q(`select c.relname con, p.relname cha, a.attname cot, b.attname ref, k.confdeltype d from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_class p on p.oid = k.confrelid
  join pg_attribute a on a.attrelid = c.oid and a.attnum = k.conkey[1] join pg_attribute b on b.attrelid = p.oid and b.attnum = k.confkey[1] where k.contype = 'f' and k.connamespace = 'public'::regnamespace`)

/** Các dòng phải xóa: Map<bảng, tid[]>, cha trước con */
export async function collect(q, wh, tables = TABLES) {
  const fk = await links(q), scoped = (await q(`select table_name t from information_schema.columns where table_schema = 'public' and column_name = 'warehouse_id'`)).map(r => r.t).filter(t => tables.includes(t))
  const got = new Map(), add = (t, rows) => { const s = got.get(t) ?? new Set(), fresh = rows.map(r => r.tid).filter(x => !s.has(x)); fresh.forEach(x => s.add(x)); if (s.size) got.set(t, s); return fresh }
  let queue = []
  for (const t of scoped) { const f = add(t, await q(`select ctid::text tid from public.${id(t)} where warehouse_id::text = $1`, [wh])); if (f.length) queue.push([t, f]) }
  while (queue.length) {
    const [cha, tids] = queue.shift()
    for (const l of fk.filter(x => x.cha === cha)) {
      const rows = await q(`select c.ctid::text tid from public.${id(l.con)} c join public.${id(cha)} p on c.${id(l.cot)} = p.${id(l.ref)} where p.ctid = any($1::text[]::tid[])`, [tids])
      if (!rows.length) continue
      if (!tables.includes(l.con)) throw new Error(`${l.con} (bảng giữ lại) có ${rows.length} dòng trỏ vào ${cha} của kho này`)
      const f = add(l.con, rows); if (f.length) queue.push([l.con, f])
    }
  }
  for (const [t, s] of got) if (scoped.includes(t)) {
    const [r] = await q(`select count(*)::int n from public.${id(t)} where ctid = any($1::text[]::tid[]) and warehouse_id is not null and warehouse_id::text <> $2`, [[...s], wh])
    if (r.n) throw new Error(`${t}: ${r.n} dòng của kho khác đang nối với số liệu kho này`)
  }
  const left = new Set(got.keys()), order = []
  while (left.size) {
    const free = [...left].filter(t => !fk.some(l => l.con === t && l.cha !== t && left.has(l.cha)))
    if (!free.length) throw new Error(`khoá ngoại vòng tròn: ${[...left].join(', ')}`)
    for (const t of free) { left.delete(t); order.push(t) }
  }
  return new Map(order.map(t => [t, [...got.get(t)]]))
}
const countAll = async q => { const ts = (await q(`select relname n from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)).map(r => r.n)
  return new Map((await q(ts.map(n => `select '${n}' n, count(*)::int c from public.${id(n)}`).join(' union all '))).map(r => [r.n, Number(r.c)])) }

/** Sao lưu rồi xóa trong MỘT giao dịch; số dòng mọi bảng khác phải y nguyên, sai là hoàn lại hết. */
export async function apply(q, wh, bak, tables = TABLES) {
  await q('begin')
  try {
    await q(`set local lock_timeout = '15s'`); await q(`set local statement_timeout = '120s'`)
    const have = (await q(`select relname n from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)).map(r => r.n), lock = tables.filter(t => have.includes(t))
    await q(`lock table ${lock.map(t => `public.${id(t)}`).join(', ')} in share row exclusive mode`)   // người khác vẫn đọc được, ghi thì chờ vài giây
    const set = await collect(q, wh, tables), before = await countAll(q)
    await q(`create schema ${bak}`)
    for (const [t, tids] of set) {
      await q(`create table ${bak}.${id(t)} as select * from public.${id(t)} where ctid = any('{${tids.map(x => `"${x}"`).join(',')}}'::text[]::tid[])`)
      const [r] = await q(`select count(*)::int n from ${bak}.${id(t)}`); if (r.n !== tids.length) throw new Error(`sao lưu ${t}: ${r.n} / ${tids.length}`)
    }
    for (const [t, tids] of [...set].reverse()) { const r = await q(`delete from public.${id(t)} where ctid = any($1::text[]::tid[]) returning 1`, [tids]); if (r.length !== tids.length) throw new Error(`xóa ${t}: ${r.length} / ${tids.length}`) }
    const after = await countAll(q), logs = ['wms_replan_queue', 'fill_reconcile_queue']   // hàng đợi máy tự sinh khi xóa, không phải số liệu
    for (const [t, n] of before) if (!logs.includes(t) && after.get(t) !== n - (set.get(t)?.length ?? 0)) throw new Error(`${t} đổi ngoài dự kiến: ${n} → ${after.get(t)}`)
    if ((await collect(q, wh, tables)).size) throw new Error('vẫn còn dòng của kho sau khi xóa')
    await q('commit'); return set
  } catch (e) { await q('rollback'); throw e }
}

/** Ghi trả từ bản sao lưu (cha trước con, không chạy trigger). Trùng khoá với số liệu mới thì cả lượt hoàn lại. */
export async function restore(q, bak, tables = TABLES) {
  await q('begin')
  try {
    const saved = new Set((await q(`select table_name n from information_schema.tables where table_schema = $1`, [bak])).map(r => r.n)), fk = await links(q), left = new Set(tables.filter(t => saved.has(t))), done = new Map()
    if (!left.size) throw new Error(`không có bản sao lưu ${bak}`)
    while (left.size) for (const t of [...left].filter(t => !fk.some(l => l.con === t && l.cha !== t && left.has(l.cha)))) {
      left.delete(t)
      const cols = (await q(`select b.column_name c from information_schema.columns b join information_schema.columns p on p.table_schema = 'public' and p.table_name = b.table_name and p.column_name = b.column_name
        where b.table_schema = $1 and b.table_name = $2 and p.is_generated = 'NEVER' order by b.ordinal_position`, [bak, t])).map(r => id(r.c)).join(', ')
      await q(`alter table public.${id(t)} disable trigger user`)
      done.set(t, await q(`insert into public.${id(t)} (${cols}) overriding system value select ${cols} from ${bak}.${id(t)} returning 1`))
      await q(`alter table public.${id(t)} enable trigger user`)
    }
    await q('commit'); return done
  } catch (e) { await q('rollback'); throw e }
}
