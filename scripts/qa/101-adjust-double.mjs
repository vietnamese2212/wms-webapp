// GÓI 101 — ĐIỀU CHỈNH TỒN GHI HAI LẦN (03/01/2027, C243 mở rộng sang Tồn kho, mọi kho)
// Hai người cùng thấy pallet thiếu, cùng nhập −2 ⇒ trước đây trừ 4. Nay người sau nhận 409 JUST_DONE (màn hỏi "Ghi thêm một lần nữa?"), gửi kèm again thì ghi.
// Số khác, pallet khác, quá 60 giây ⇒ không hỏi. Cùng một tài khoản cũng hỏi. Kho / mã / người dựng riêng (QA101), dọn 0 sót.
import { randomUUID } from 'node:crypto'
import { login, check, finish, restAll, restWrite, restRpc, BASE } from './lib.mjs'
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
console.log('── GÓI 101 · ĐIỀU CHỈNH TỒN GHI HAI LẦN ──')
const T = 'QA101', WH = 'QA101_W', MAT = 'QA101_M', now = () => new Date().toISOString(), P1 = randomUUID(), P2 = randomUUID()
async function cleanup() {
  const ids = (await restAll('InventoryEntry', `select=id&warehouse_id=eq.${WH}`)).map(e => e.id)
  if (ids.length) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=in.(${ids.join(',')})`)
  await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${WH}`); await restWrite('Material', 'DELETE', `id=eq.${MAT}`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}U*`)) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}U*`); await restWrite('warehouse_type_configs', 'DELETE', `warehouse_id=eq.${WH}`); await restWrite('Warehouse', 'DELETE', `id=eq.${WH}`)
}
async function user(n) {
  const jid = randomUUID(), eid = randomUUID(), pw = 'Qa' + randomUUID().slice(0, 12) + '!', email = `${T.toLowerCase()}u${n}-${eid.slice(0, 6)}@test.local`, J = { 'Content-Type': 'application/json' }
  await restWrite('JobTitle', 'POST', null, { id: jid, name: `${T}U${n}`, updated_at: now(), module_permissions: { inventory: ['view', 'adjust'] } })
  await restWrite('Employee', 'POST', null, { id: eid, employee_code: `${T}U${n}`, name: `${T} người ${n}`, email, password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: WH, warehouse_scope: 'ASSIGNED', updated_at: now() })
  await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: WH })
  const tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: J, body: JSON.stringify({ email, password: pw }) })).json())?.data?.token
  return async (id, adjustment, x = {}) => { const r = await fetch(`${BASE}/api/wms/inventory/${id}/adjust`, { method: 'PATCH', headers: { ...J, Authorization: `Bearer ${tk}` }, body: JSON.stringify({ adjustment, qty_semantics: 'base', ...x }) })
    const j = await r.json().catch(() => null); return { s: r.status, c: j?.error?.code ?? '', m: j?.error?.message ?? '' } }
}
await login(); await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, { id: WH, code: 'QA101W', name: 'QA101 kho kiểm thử', warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now() })
  await restWrite('Material', 'POST', null, { id: MAT, material_code: 'QA101M', material_description: T, short_name: T, base_unit: 'KG', updated_at: now() })
  for (const id of [P1, P2]) await restWrite('InventoryEntry', 'POST', null, { id, pallet_code: `QA101_${id.slice(0, 8)}`, material_id: MAT, warehouse_id: WH, cartons_imported: 100, cartons_remaining: 100, cartons_reserved: 0, status: 'IN_STOCK', import_date: '2026-12-01', production_date: '2026-11-01', updated_at: now() })
  const u1 = await user(1), u2 = await user(2), left = async id => Number((await restAll('InventoryEntry', `select=cartons_remaining&id=eq.${id}`))[0].cartons_remaining)
  const logs = async id => (await restAll('InventoryAdjustmentLog', `select=id&entry_id=eq.${id}`)).length
  const rs = await Promise.all([u1(P1, -2), u2(P1, -2)]), q1 = await left(P1), lose = rs.find(r => r.s === 409)
  check('[1] Hai người cùng bấm −2 ⇒ trừ MỘT lần, người sau được hỏi, câu hỏi nói rõ ai ghi', rs.filter(r => r.s < 300).length === 1 && lose?.c === 'JUST_DONE' && /QA101 người \d vừa điều chỉnh/.test(lose.m) && q1 === 98 && await logs(P1) === 1, `${rs.map(r => `${r.s} ${r.c}`).join(' | ')} · còn ${q1} · ${lose?.m}`)
  const late = rs[0].s < 300 ? u2 : u1, a = await late(P1, -2, { again: true }), q2 = await left(P1)
  check('[2] Chọn Ghi thêm ⇒ ghi được, sổ có đủ hai dòng', a.s < 300 && q2 === 96 && await logs(P1) === 2, `${a.s} ${a.c} · còn ${q2}`)
  const b = await late(P1, -2), q3 = await left(P1)
  check('[3] Cùng tài khoản nhập lại đúng số ⇒ cũng hỏi, không ghi', b.s === 409 && b.c === 'JUST_DONE' && /Tài khoản của bạn/.test(b.m) && q3 === 96, `${b.s} ${b.c} · còn ${q3}`)
  const c = await late(P1, 2), d = await late(P1, -3), e = await late(P2, -2)
  check('[4] Trả lại (+2), số khác (−3), pallet khác ⇒ không hỏi', [c, d, e].every(r => r.s < 300) && await left(P1) === 95 && await left(P2) === 98, [c, d, e].map(r => `${r.s} ${r.c}`).join(' | '))
  await restWrite('InventoryAdjustmentLog', 'PATCH', `entry_id=eq.${P2}`, { adjusted_at: new Date(Date.now() - 61_000).toISOString() })
  const f = await u1(P2, -2)
  check('[5] Lượt trước đã quá 60 giây ⇒ không hỏi', f.s < 300 && await left(P2) === 96, `${f.s} ${f.c}`)
  // bản app cũ gọi hàm chín tham số trong lúc đổi bản: vẫn ghi, không hỏi
  const old = await restRpc('adjust_inventory_atomic', { p_entry_id: P2, p_delta: -2, p_note: null, p_actor_name: null, p_actor_id: null, p_stocktake_by: null, p_now: now(), p_vn_date: '2027-01-03', p_updated_by: null })
  check('[6] Gọi kiểu cũ (không có p_again) ⇒ ghi như trước', (old?.data ?? old) === 'OK' && await left(P2) === 94, JSON.stringify(old)?.slice(0, 80))
} catch (e) { check('chạy hết gói', false, e.stack?.slice(0, 300)) } finally { await cleanup() }
check('[dọn] không còn dữ liệu QA101', !(await restAll('Warehouse', `select=id&id=eq.${WH}`)).length && !(await restAll('Employee', `select=id&employee_code=like.${T}U*`)).length)
finish('101-adjust-double')
