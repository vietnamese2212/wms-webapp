// R2-1 — Kiểm lại commit 0f0d62ba (Việc cần làm + hộp việc cắt theo loại kho).
// Ba nghi vấn sót cửa trên bản hiện tại (HEAD):
//   [1] GET /wms/directed/supervision (RPC directed_supervision) không nhận p_categories ⇒ người loại A thấy chuyến/việc loại B.
//   [2] GET /wms/directed/inbox (RPC work_inbox) nhánh SLOTTING không lọc SlottingPlan.categories ⇒ người loại B thấy kế hoạch loại A (bấm link sang chi tiết bị 404).
//   [3] GET /wms/directed/board (RPC directed_board) hồ sơ chuyến `trips[].lines_unset` không lọc theo p_categories ⇒ chuyến chở lẫn A+B báo lines_unset=1 trong khi unset_items=[].
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite, api } from '../lib.mjs'
import bcrypt from '../../../backend/node_modules/bcrypt/bcrypt.js'

const TAG = 'GEMR2A'
await login()
const now = () => new Date().toISOString()
const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)

async function clean() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)) {
    await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => {})
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
      await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
    }
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
  }
  for (const p of await restAll('SlottingPlan', `select=id&name=like.${TAG}*`)) {
    await restWrite('SlottingPlanLine', 'DELETE', `plan_id=eq.${p.id}`).catch(() => {})
    await restWrite('SlottingPlan', 'DELETE', `id=eq.${p.id}`).catch(() => {})
  }
  await restWrite('InventoryEntry', 'DELETE', `pallet_code=like.${TAG}*`).catch(() => {})
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`).catch(() => {})
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) {
    await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`).catch(() => {})
  }
}
await clean()

const wh = FIX.WH_QR
const gidB = randomUUID(), didB = randomUUID(), itB = randomUUID(), tB = randomUUID()
const gidMix = randomUUID(), didMix = randomUUID(), itMixA = randomUUID(), itMixB = randomUUID()
const entId = randomUUID(), planId = randomUUID(), planLineId = randomUUID()
const jid = randomUUID(), eA = randomUUID(), eB = randomUUID()
const pw = 'Gem' + randomUUID().slice(0, 10) + '!'

try {
  const mats = await restAll('Material', 'select=id,material_code,category&category=not.is.null&limit=2000')
  const byCat = new Map()
  for (const m of mats) if (!byCat.has(m.category)) byCat.set(m.category, m)
  const [mA, mB] = [...byCat.values()]
  const locs = await restAll('Location', `select=id,location_code&warehouse_id=eq.${wh.id}&is_active=is.true&order=location_code&limit=2`)
  check('Dựng: có 2 mã khác loại và 2 vị trí kho QR', !!(mA && mB && locs.length >= 2), `${mA?.category} / ${mB?.category} · locs=${locs.length}`)

  // Hai tài khoản cùng kho, khác loại (có đủ quyền directed_work.replan + slotting.view)
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} giám sát`, updated_at: now(),
    module_permissions: { directed_work: ['view', 'confirm', 'replan'], slotting: ['view', 'plan'] },
  }])
  const hash = await bcrypt.hash(pw, 10)
  const mkEmp = (id, n, cat) => ({
    id, employee_code: `${TAG}0${n}`, name: `${TAG} ${cat}`, email: `${TAG.toLowerCase()}0${n}@test.local`, password: hash,
    is_active: true, job_title_id: jid, warehouse_id: wh.id, warehouse_scope: 'ASSIGNED', allowed_categories: [cat], updated_at: now(),
  })
  await restWrite('Employee', 'POST', '', [mkEmp(eA, 1, mA.category), mkEmp(eB, 2, mB.category)])
  await restWrite('UserWarehouseAccess', 'POST', '', [
    { id: randomUUID(), employee_id: eA, warehouse_id: wh.id },
    { id: randomUUID(), employee_id: eB, warehouse_id: wh.id },
  ])
  const tok = async (n) => (await (await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}0${n}@test.local`, password: pw }),
  })).json().catch(() => null))?.data?.token
  const tkA = await tok(1), tkB = await tok(2)
  check('Đăng nhập 2 tài khoản cùng kho khác loại', !!(tkA && tkB))

  const call = async (tk, path) => {
    const r = await fetch(`${BASE}/api/wms${path}`, { headers: { Authorization: `Bearer ${tk}` } })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  // [1] Chuyến thuần loại B có việc hạ PENDING → kiểm GET /wms/directed/supervision bằng user loại A
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gidB, group_code: `${TAG}-B`, warehouse_id: wh.id, warehouse_type: mB.category,
    status: 'IN_PROGRESS', planned_date: today, delivery_date: today, started_at: now(), updated_at: now(),
  }])
  await restWrite('OutboundDelivery', 'POST', '', [{ id: didB, gdo_id: gidB, delivery_code: `${TAG}-DOB`, updated_at: now() }])
  await restWrite('OutboundItem', 'POST', '', [{
    id: itB, do_id: didB, material_id: mB.id, material_code_raw: mB.material_code,
    cartons_ordered: 1, cartons_scanned: 0, date_rule: { kind: 'FEFO' }, updated_at: now(),
  }])
  await restWrite('wms_tasks', 'POST', '', [{
    id: tB, warehouse_id: wh.id, gdo_id: gidB, item_id: itB, material_id: mB.id, material_code: mB.material_code,
    pallet_code: `${TAG}-PB`, qty_base: 1, seq: 1, kind: 'PICK', status: 'PENDING', needs_lower: true, created_at: now(), updated_at: now(),
  }])

  const supA = await call(tkA, `/directed/supervision?warehouse_id=${wh.id}&days=7`)
  const liveHasB = (supA.j?.data?.live ?? []).some(x => x.gdo_id === gidB)
  const dbTaskB = (await restAll('wms_tasks', `select=id,material_id,status&id=eq.${tB}`))[0]
  console.log(`  [MEASURE 1] supervision user A (${mA.category}) liveHasB=${liveHasB} (http=${supA.s}) · dbTask=${dbTaskB?.status}`)
  check('[1] Giám sát: người loại A không thấy chuyến thuần loại B', supA.s === 200 && !liveHasB, `http=${supA.s} liveHasB=${liveHasB}`)

  // [2] Kế hoạch SlottingPlan thuần loại A (ACTIVE, còn 1 pallet sống chưa về đích) → kiểm work_inbox của user loại B
  await restWrite('InventoryEntry', 'POST', '', [{
    id: entId, pallet_code: `${TAG}-SLOT1`, material_id: mA.id, location_id: locs[0].id, warehouse_id: wh.id,
    status: 'IN_STOCK', cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0, import_date: today, updated_at: now(),
  }])
  const mkPlan = await api('/wms/slotting/plans', 'POST', {
    warehouse_id: wh.id, name: `${TAG} Plan A`, level: 'NORMAL', principle: 'FEFO',
    lines: [{ material_id: mA.id, material_code: mA.material_code, entry_ids: [entId], from_location_id: locs[0].id, to_location_id: locs[1].id }],
  })
  const realPlanId = mkPlan.j?.data?.id
  check('[2a] Dựng SlottingPlan loại A qua API thành công', mkPlan.s === 200 && !!realPlanId, `http=${mkPlan.s}`)

  const inboxB = await call(tkB, `/directed/inbox?warehouse_id=${wh.id}`)
  const slotInB = (inboxB.j?.data?.shared ?? []).find(r => r.source === 'SLOTTING' && r.key === `slot:${realPlanId}`)
  const detailB = await call(tkB, `/slotting/plans/${realPlanId}`)
  const dbPlan = (await restAll('SlottingPlan', `select=id,categories,status&id=eq.${realPlanId}`))[0]
  console.log(`  [MEASURE 2] inbox user B (${mB.category}) thấy slot:${realPlanId}=${!!slotInB} · mở link detail=${detailB.s} · DB categories=${JSON.stringify(dbPlan?.categories)}`)
  check('[2] Hộp việc của người loại B không hiện kế hoạch tối ưu vị trí loại A',
    inboxB.s === 200 && !slotInB && detailB.s === 404, `inbox=${inboxB.s} slotInB=${!!slotInB} detailB=${detailB.s}`)

  // [3] Chuyến chở lẫn A+B: dòng A đã chốt date, dòng B chưa chốt date → kiểm board user A
  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gidMix, group_code: `${TAG}-MIX`, warehouse_id: wh.id, warehouse_type: `${mA.category}+${mB.category}`,
    status: 'IN_PROGRESS', planned_date: today, delivery_date: today, started_at: now(), updated_at: now(),
  }])
  await restWrite('OutboundDelivery', 'POST', '', [{ id: didMix, gdo_id: gidMix, delivery_code: `${TAG}-DOMIX`, updated_at: now() }])
  await restWrite('OutboundItem', 'POST', '', [
    { id: itMixA, do_id: didMix, material_id: mA.id, material_code_raw: mA.material_code, cartons_ordered: 5, cartons_scanned: 0, date_rule: { kind: 'FEFO' }, updated_at: now() },
    { id: itMixB, do_id: didMix, material_id: mB.id, material_code_raw: mB.material_code, cartons_ordered: 5, cartons_scanned: 0, date_rule: null, updated_at: now() },
  ])
  const bdA = await call(tkA, `/directed/board?warehouse_id=${wh.id}&mode=LOWER&gdo_id=${gidMix}`)
  const tripMix = (bdA.j?.data?.trips ?? []).find(t => t.gdo_id === gidMix)
  const unsetMix = (bdA.j?.data?.unset_items ?? []).filter(u => u.gdo_id === gidMix)
  console.log(`  [MEASURE 3] board user A chuyến hỗn hợp ${mA.category}+${mB.category}: trips.lines_total=${tripMix?.lines_total}, lines_unset=${tripMix?.lines_unset}, unset_items.length=${unsetMix.length}`)
  check('[3] Hồ sơ chuyến chở lẫn chỉ đếm dòng loại A, khớp danh sách chưa chốt mức',
    bdA.s === 200 && tripMix?.lines_total === 1 && tripMix?.lines_unset === 0 && unsetMix.length === 0,
    `lines_total=${tripMix?.lines_total} lines_unset=${tripMix?.lines_unset} unset_items=${unsetMix.length}`)
} finally {
  await clean()
  const left = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)).length
    + (await restAll('SlottingPlan', `select=id&name=like.${TAG}*`)).length
    + (await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}*`)).length
    + (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length
    + (await restAll('JobTitle', `select=id&name=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('R2-DIRECTED-SCOPE')
