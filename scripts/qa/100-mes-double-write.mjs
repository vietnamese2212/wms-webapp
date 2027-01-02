// GÓI 100 — HAI NGƯỜI CÙNG GHI MỘT VIỆC CỦA MES (C243, ca mô phỏng 4 giờ 02/01/2027)
// Hai màn cùng mở, cùng điền sẵn một lượng, hai người bấm gần như cùng lúc ⇒ trước đây sổ ghi GẤP ĐÔI. Nay người đến sau nhận 409 MES_JUST_DONE
// (màn hỏi "Ghi thêm một lần nữa?"), gửi lại kèm again thì ghi; lượng khác thì không hỏi. Cùng MỘT tài khoản ghi trùng cũng hỏi (xưởng có chỗ dùng chung tài khoản).
// [7] Hai người cùng bấm "Hủy chuyển" ⇒ người sau không gỡ nhầm lần chuyển TRƯỚC ĐÓ (màn gửi kèm seen_at = lần chuyển đang nhìn).
// Sáu cửa: nạp bồn · chuyển bồn · xác nhận rót · xả bỏ · cấp NVL (quét tem, không tem). Kho / mã / người dựng riêng (QA100), dọn 0 sót.
import { randomUUID } from 'node:crypto'
import { login, api, check, finish, restAll, restWrite, BASE } from './lib.mjs'
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)

console.log('── GÓI 100 · HAI NGƯỜI CÙNG GHI MỘT VIỆC (MES) ──')
const T = 'QA100', WP = 'QA100_P', WC = 'QA100_C', BTP = 'QA100_BTP', RM = 'QA100_RM', NT = 'QA100_NT', now = () => new Date().toISOString()
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }), r3 = x => Math.round(x * 1000) / 1000
async function cleanup() {
  const ts = (await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)).map(t => t.id), bs = (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`)).map(b => b.id)
  if (ts.length) for (const t of ['tank_movement', 'tank_lot', 'tank_fill_void']) await restWrite(t, 'DELETE', `tank_id=in.(${ts.join(',')})`)
  if (bs.length) { for (const t of ['batch_consumption', 'batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank', 'production_batch_stage_tank', 'production_batch_dev_line', 'production_batch_fact'])
    await restWrite(t, 'DELETE', `batch_id=in.(${bs.join(',')})`)
    await restWrite('production_batch', 'DELETE', `id=in.(${bs.join(',')})`) }
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${WC}`); await restWrite('production_tank', 'DELETE', `warehouse_id=eq.${WC}`)
  await restWrite('production_recipe', 'DELETE', `material_id=eq.${BTP}`); await restWrite('Material', 'DELETE', `id=in.(${[BTP, RM, NT].join(',')})`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}U*`)) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}U*`); await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=in.(${WC},${WP})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}
async function user(n) {
  const jid = randomUUID(), eid = randomUUID(), pw = 'Qa' + randomUUID().slice(0, 12) + '!', email = `${T.toLowerCase()}u${n}-${eid.slice(0, 6)}@test.local`
  await restWrite('JobTitle', 'POST', null, { id: jid, name: `${T}U${n}`, updated_at: now(), module_permissions: { production: ['view', 'consume', 'fill', 'tank_ops'], inventory: ['view'] } })
  await restWrite('Employee', 'POST', null, { id: eid, employee_code: `${T}U${n}`, name: `${T} người ${n}`, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: WC, warehouse_scope: 'ASSIGNED', updated_at: now() })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: WC })
  const J = { 'Content-Type': 'application/json' }, tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: J, body: JSON.stringify({ email, password: pw }) })).json())?.data?.token
  return async (p, body) => { const r = await fetch(`${BASE}/api/wms/production/${p}`, { method: 'POST', headers: { ...J, Authorization: `Bearer ${tk}` }, body: JSON.stringify(body) }); return { s: r.status, c: (await r.json().catch(() => null))?.error?.code ?? '' } }
}
const must = (r, w) => { if (r.s >= 300) throw new Error(`${w}: ${r.s} ${r.j?.error?.message ?? ''}`); return r.j.data }

await login(); await cleanup()
try {
  const W = (id, x = {}) => ({ id, code: id.replace('_', ''), name: `${id} kho kiểm thử`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await restWrite('Warehouse', 'POST', null, W(WP, { nmsx_code: 'K' }))
  await restWrite('Warehouse', 'POST', null, W(WC, { parent_warehouse_id: WP, mes_norm_mode: 'LIST', mes_flow_gate: false, production_qa_gate: 'OFF', mes_own_keys: ['mes_norm_mode', 'mes_flow_gate', 'production_qa_gate'] }))
  const M = (id, x) => restWrite('Material', 'POST', null, { id, material_code: id.replace('_', ''), material_description: id, short_name: id, updated_at: now(), ...x })
  await M(BTP, { base_unit: 'L', is_semi_finished: true }); await M(RM, { base_unit: 'KG' }); await M(NT, { base_unit: 'KG', no_qr_tracking: true }); const rid = randomUUID()   // kho chỉ khai danh sách mã: công thức không số
  await restWrite('production_recipe', 'POST', null, { id: rid, material_id: BTP, name: 'QA100', base_qty: 1000, is_active: true, is_default: true, updated_at: now() })
  for (const [i, m] of [RM, NT].entries()) await restWrite('production_recipe_line', 'POST', null, { id: randomUUID(), recipe_id: rid, material_id: m, qty: null, sort_order: i, updated_at: now() })
  const E = { id: randomUUID(), pallet_code: `010126_QA100RM_1_10000555_001_B`, material_id: RM, warehouse_id: WC, cartons_imported: 1000, cartons_remaining: 1000, cartons_reserved: 0, status: 'IN_STOCK', stack_layer: 1, origin: 'IMPORT', production_date: '2026-12-01', expiry_date: '2030-01-01', import_date: TODAY, updated_at: now() }
  await restWrite('InventoryEntry', 'POST', null, E)
  await restWrite('InventoryEntry', 'POST', null, { ...E, id: randomUUID(), pallet_code: 'QA100NT', material_id: NT, batch: 'LO1' })
  const tank = async c => must(await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: c, capacity: 9000, tank_type: 'ASEP' }), 'bồn'), A = await tank('QA100-A'), B = await tank('QA100-B')
  const b = must(await api('/wms/production/batches', 'POST', { warehouse_id: WC, material_id: BTP, recipe_id: rid, prod_date: TODAY, cycle: 'D1', shift: 'Ca 1', planned_qty: 700, tank_ids: [A.id] }), 'mẻ')
  const u1 = await user(1), u2 = await user(2)
  const content = async t => r3((await restAll('tank_lot', `select=qty_remaining&tank_id=eq.${t.id}&status=eq.ACTIVE`)).reduce((a, l) => a + Number(l.qty_remaining), 0))
  const used = async m => r3((await restAll('batch_consumption', `select=qty&batch_id=eq.${b.id}&material_id=eq.${m}&reversed_at=is.null`)).reduce((a, l) => a + Number(l.qty), 0))
  /** hai người bấm CÙNG LÚC ⇒ đúng một lượt ghi; người đến sau đồng ý ⇒ ghi thêm; khác lượng ⇒ không hỏi; cùng tài khoản, cùng lượng ⇒ cũng hỏi */
  async function door(n, name, path, body, read, sign, other) {
    const v0 = await read(), q = body.qty, rs = await Promise.all([u1(path, body), u2(path, body)]), v1 = await read(), okN = rs.filter(r => r.s < 300).length
    check(`[${n}] ${name}: hai người bấm cùng lúc ⇒ ghi MỘT lần, người sau được hỏi lại`, okN === 1 && rs.some(r => r.s === 409 && r.c === 'MES_JUST_DONE') && r3(v1 - v0) === sign * q, `${rs.map(r => `${r.s} ${r.c}`).join(' | ')} · đổi ${r3(v1 - v0)} (đúng ${sign * q})`)
    const late = rs[0].s < 300 ? u2 : u1, g = await late(path, { ...body, again: true }), v2 = await read()
    check(`[${n}] ${name}: chọn Ghi thêm ⇒ ghi được`, g.s < 300 && r3(v2 - v1) === sign * q, `${g.s} ${g.c} · đổi ${r3(v2 - v1)}`)
    const d = await late(path, { ...body, qty: other }), v3 = await read()
    check(`[${n}] ${name}: lượng khác ⇒ không hỏi`, d.s < 300 && r3(v3 - v2) === sign * other, `${d.s} ${d.c}`)
    const e = await late(path, { ...body, qty: other }), v4 = await read()
    check(`[${n}] ${name}: cùng tài khoản ghi lại đúng lượng ⇒ cũng hỏi, không ghi`, e.s === 409 && e.c === 'MES_JUST_DONE' && v4 === v3, `${e.s} ${e.c} · đổi ${r3(v4 - v3)}`)
    const h = await late(path, { ...body, qty: other, again: true }), v5 = await read()
    check(`[${n}] ${name}: cùng tài khoản chọn Ghi thêm ⇒ ghi được`, h.s < 300 && r3(v5 - v4) === sign * other, `${h.s} ${h.c}`)
  }
  await door(1, 'Cấp NVL quét tem', `batches/${b.id}/consume-scan`, { entry_id: E.id, qty: 12.5, qty_semantics: 'base' }, () => used(RM), 1, 3)
  await door(2, 'Cấp NVL không tem', `batches/${b.id}/consume-lot`, { material_id: NT, production_date: '2026-12-01', batch_lot: 'LO1', qty: 20, qty_semantics: 'base' }, () => used(NT), 1, 4)
  await door(3, 'Nạp bồn', `tanks/${A.id}/fill`, { batch_id: b.id, qty: 700 }, () => content(A), 1, 650)
  await door(4, 'Chuyển bồn', `tanks/${A.id}/transfer`, { to_tank_id: B.id, qty: 500 }, () => content(B), 1, 400)
  await door(5, 'Xác nhận rót', `tanks/${B.id}/draw`, { qty: 300 }, () => content(B), -1, 100)
  await door(6, 'Xả bỏ', `tanks/${B.id}/discard`, { qty: 50, reason: 'QA100 xả' }, () => content(B), -1, 20)
  // [7] hai lần chuyển A → C liên tiếp, hai người cùng huỷ lần cuối
  const C = await tank('QA100-C')
  await u1(`tanks/${A.id}/transfer`, { to_tank_id: C.id, qty: 11 }); await u1(`tanks/${A.id}/transfer`, { to_tank_id: C.id, qty: 22 })
  const last = async () => (await restAll('tank_movement', `select=created_at&tank_id=eq.${C.id}&kind=eq.TRANSFER_IN&order=created_at.desc&limit=1`))[0]?.created_at, seen_at = await last(), c0 = await content(C)
  const undo = u => u(`tanks/${C.id}/transfer-undo`, { reason: 'QA100 chuyển nhầm', seen_at }), un = [await undo(u1), await undo(u2)], c1 = await content(C)
  check('[7] Hủy chuyển: hai người cùng bấm ⇒ chỉ gỡ lần cuối, lần trước còn nguyên', c0 === 33 && c1 === 11 && un.filter(r => r.s < 300).length === 1 && un.some(r => r.c === 'MES_NOT_LAST'), `${c0} → ${c1} · ${un.map(r => `${r.s} ${r.c}`).join(' | ')}`)
  const again = await u2(`tanks/${C.id}/transfer-undo`, { reason: 'QA100 chuyển nhầm', seen_at: await last() })
  check('[7] xem lại rồi hủy tiếp ⇒ được', again.s < 300 && await content(C) === 0, `${again.s} ${again.c}`)
} catch (e) { check('chạy hết gói', false, e.stack?.slice(0, 300)) } finally { await cleanup() }
const left = (await restAll('Warehouse', `select=id&id=in.(${WC},${WP})`)).length + (await restAll('Material', `select=id&id=in.(${[BTP, RM, NT].join(',')})`)).length + (await restAll('Employee', `select=id&employee_code=like.${T}U*`)).length
check('dọn 0 sót', left === 0, String(left))
finish('100-mes-double-write')
