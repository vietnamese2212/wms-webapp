// GÓI 77 — Việc cần làm cắt theo LOẠI KHO của người xem (15/12/2026).
// Trước đây `directed_board` / `work_inbox` chỉ nhận kho ⇒ người được giao một loại kho thấy, đếm badge và bấm ✓ Xong / Nhận
// được việc hạ của mã loại khác cùng kho. Kèm ST-35: chip "Đang cầm" chỉ đếm việc còn chờ hạ.
// Dựng: một chuyến IN_PROGRESS ở kho QR, hai việc hạ PENDING — một mã loại A, một mã loại B. Hai tài khoản cùng kho, khác loại.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite, api } from './lib.mjs'
import bcrypt from '../../backend/node_modules/bcrypt/bcrypt.js'

const TAG = 'QA77D'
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
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`).catch(() => {})
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`).catch(() => {})
  for (const p of await restAll('SlottingPlan', `select=id&name=like.${TAG}*`)) await restWrite('SlottingPlan', 'DELETE', `id=eq.${p.id}`).catch(() => {})
}
await clean()

const wh = FIX.WH_QR
const gid = randomUUID(), did = randomUUID(), itA = randomUUID(), itB = randomUUID(), tA = randomUUID(), tB = randomUUID()
const jid = randomUUID(), eA = randomUUID(), eB = randomUUID()
const pw = 'Qa' + randomUUID().slice(0, 10) + '!'
try {
  // hai mã thuộc hai loại khác nhau
  const mats = await restAll('Material', 'select=id,material_code,category&category=not.is.null&limit=2000')
  const byCat = new Map()
  for (const m of mats) if (!byCat.has(m.category)) byCat.set(m.category, m)
  const [mA, mB] = [...byCat.values()]
  check('Có hai mã thuộc hai loại kho khác nhau', !!(mA && mB), `${mA?.category} / ${mB?.category}`)

  await restWrite('GroupDeliveryOrder', 'POST', '', [{ id: gid, group_code: `${TAG}-01`, warehouse_id: wh.id, status: 'IN_PROGRESS',
    planned_date: today, delivery_date: today, started_at: now(), updated_at: now() }])
  await restWrite('OutboundDelivery', 'POST', '', [{ id: did, gdo_id: gid, delivery_code: `${TAG}-DO`, updated_at: now() }])
  await restWrite('OutboundItem', 'POST', '', [
    { id: itA, do_id: did, material_id: mA.id, material_code_raw: mA.material_code, cartons_ordered: 1, cartons_scanned: 0, date_rule: 'FIFO', updated_at: now() },
    { id: itB, do_id: did, material_id: mB.id, material_code_raw: mB.material_code, cartons_ordered: 1, cartons_scanned: 0, date_rule: 'FIFO', updated_at: now() },
  ])
  const task = (id, item, m, seq) => ({ id, warehouse_id: wh.id, gdo_id: gid, item_id: item, material_id: m.id, material_code: m.material_code,
    pallet_code: `${TAG}-P${seq}`, qty_base: 1, seq, kind: 'PICK', status: 'PENDING', needs_lower: true, created_at: now(), updated_at: now() })
  await restWrite('wms_tasks', 'POST', '', [task(tA, itA, mA, 1), task(tB, itB, mB, 2)])

  await restWrite('JobTitle', 'POST', '', [{ id: jid, name: `${TAG} xe nâng`, updated_at: now(), module_permissions: { directed_work: ['view', 'confirm'], slotting: ['view', 'plan'] } }])
  const hash = await bcrypt.hash(pw, 10)
  const emp = (id, n, cat) => ({ id, employee_code: `${TAG}0${n}`, name: `${TAG} ${cat}`, email: `${TAG.toLowerCase()}0${n}@test.local`, password: hash,
    is_active: true, job_title_id: jid, warehouse_id: wh.id, warehouse_scope: 'ASSIGNED', allowed_categories: [cat], updated_at: now() })
  await restWrite('Employee', 'POST', '', [emp(eA, 1, mA.category), emp(eB, 2, mB.category)])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eA, warehouse_id: wh.id }, { id: randomUUID(), employee_id: eB, warehouse_id: wh.id }])
  const tok = async (n) => (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}0${n}@test.local`, password: pw }) })).json().catch(() => null))?.data?.token
  const tkA = await tok(1), tkB = await tok(2)
  check('Đăng nhập hai tài khoản cùng kho, khác loại', !!(tkA && tkB))
  const call = async (tk, path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api/wms${path}`, { method, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  // [1] bảng Cần hạ: mỗi người chỉ thấy việc của loại mình; ô đếm cũng vậy
  const bA = await call(tkA, `/directed/board?warehouse_id=${wh.id}&mode=LOWER&gdo_id=${gid}`)
  const idsA = (bA.j?.data?.rows ?? []).flatMap(r => r.task_ids ?? [])
  check('[1a] Bảng Cần hạ của người loại A chỉ có việc mã loại A', bA.s === 200 && idsA.includes(tA) && !idsA.includes(tB), `http=${bA.s} ids=${JSON.stringify(idsA)}`)
  check('[1b] Ô "Cần hạ" của người loại A đếm 1 việc, không đếm việc loại B', bA.j?.data?.totals?.to_lower === 1, `to_lower=${bA.j?.data?.totals?.to_lower}`)
  const trip = (bA.j?.data?.trips ?? []).find(t => t.gdo_id === gid)
  check('[1c] Hồ sơ chuyến đếm việc chờ theo loại của người xem', trip?.tasks_pending === 1, `tasks_pending=${trip?.tasks_pending}`)
  const bB = await call(tkB, `/directed/board?warehouse_id=${wh.id}&mode=LOWER&gdo_id=${gid}`)
  const idsB = (bB.j?.data?.rows ?? []).flatMap(r => r.task_ids ?? [])
  check('[1d] Bảng của người loại B chỉ có việc mã loại B', bB.s === 200 && idsB.includes(tB) && !idsB.includes(tA), `ids=${JSON.stringify(idsB)}`)

  // [2] hộp việc: dòng "Cần hạ" chung của kho đếm theo loại
  const iA = await call(tkA, `/directed/inbox?warehouse_id=${wh.id}`)
  const lowerA = (iA.j?.data?.shared ?? []).find(r => r.source === 'LOWER')
  check('[2] Hộp việc người loại A: "Cần hạ" đếm 1 pallet (không cộng loại B)', iA.s === 200 && lowerA?.n === 1, `http=${iA.s} n=${lowerA?.n}`)

  // [3] cửa ghi: không nhận / ✓ Xong được việc của loại ngoài phạm vi
  const cl = await call(tkA, '/directed/tasks/claim', 'POST', { task_ids: [tB] })
  check('[3a] Người loại A bấm Nhận việc mã loại B ⇒ 403', cl.s === 403, `http=${cl.s} ${cl.j?.error?.message ?? ''}`)
  const cf = await call(tkA, '/directed/tasks/confirm', 'POST', { task_ids: [tB], stage: 'LOWER' })
  check('[3b] Người loại A bấm ✓ Xong việc mã loại B ⇒ 403', cf.s === 403, `http=${cf.s}`)
  const dbB = (await restAll('wms_tasks', `select=lowered_at,claimed_by&id=eq.${tB}`))[0]
  check('[3c] Việc loại B không bị đụng (DB đọc lại)', dbB && !dbB.lowered_at && !dbB.claimed_by, JSON.stringify(dbB))

  // [4] ST-35: nhận rồi ✓ Xong hạ ⇒ chip "Đang cầm" biến mất ngay (không đứng thêm 10 phút)
  const c1 = await call(tkA, '/directed/tasks/claim', 'POST', { task_ids: [tA] })
  const iA1 = await call(tkA, `/directed/inbox?warehouse_id=${wh.id}`)
  const held1 = (iA1.j?.data?.mine ?? []).find(r => r.source === 'CLAIM')
  check('[4a] Nhận việc hạ ⇒ hộp việc hiện "Đang cầm 1 việc hạ"', c1.s === 200 && held1?.n === 1, `claim=${c1.s} n=${held1?.n}`)
  const d1 = await call(tkA, '/directed/tasks/confirm', 'POST', { task_ids: [tA], stage: 'LOWER' })
  const iA2 = await call(tkA, `/directed/inbox?warehouse_id=${wh.id}`)
  const held2 = (iA2.j?.data?.mine ?? []).find(r => r.source === 'CLAIM')
  check('[4b] ✓ Xong hạ ⇒ chip "Đang cầm" hết ngay', d1.s === 200 && !held2, `confirm=${d1.s} ${d1.j?.error?.message ?? ''} chip=${JSON.stringify(held2 ?? null)}`)

  // [5] ST-35: ô "Khai quy định date" cùng luật màn Quy định date — dòng HUỶ và chuyến đã RÚT khỏi kế hoạch không đếm
  const dateN = async () => {
    const r = await api(`/wms/directed/inbox?warehouse_id=${wh.id}`)
    const all = [...(r.j?.data?.shared ?? []), ...(r.j?.data?.waiting ?? []), ...(r.j?.data?.mine ?? [])]
    return { s: r.s, n: Number(all.find(x => x.source === 'DATE')?.n ?? 0) }
  }
  const n0 = await dateN()
  const g2 = randomUUID(), d2 = randomUUID()
  await restWrite('GroupDeliveryOrder', 'POST', '', [{ id: g2, group_code: `${TAG}-02`, warehouse_id: wh.id, status: 'PENDING',
    planned_date: today, delivery_date: today, updated_at: now() }])
  await restWrite('OutboundDelivery', 'POST', '', [{ id: d2, gdo_id: g2, delivery_code: `${TAG}-DO2`, updated_at: now() }])
  await restWrite('OutboundItem', 'POST', '', [
    { id: randomUUID(), do_id: d2, material_id: mA.id, material_code_raw: mA.material_code, cartons_ordered: 5, cartons_scanned: 0, status: 'PENDING', updated_at: now() },
    { id: randomUUID(), do_id: d2, material_id: mA.id, material_code_raw: mA.material_code, cartons_ordered: 5, cartons_scanned: 0, status: 'CANCELLED', updated_at: now() },
  ])
  const n1 = await dateN()
  check('[5a] Hộp việc "Khai quy định date": dòng chưa khai được đếm, dòng ĐÃ HUỶ thì không', n1.s === 200 && n1.n === n0.n + 1, `trước=${n0.n} sau=${n1.n} (chờ +1)`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g2}`, { plan_dropped: true, updated_at: now() })
  const n2 = await dateN()
  check('[5b] Chuyến đã RÚT khỏi kế hoạch ⇒ không giục khai date nữa (màn Quy định date cũng không có nó)', n2.n === n0.n, `trước=${n0.n} sau khi rút=${n2.n}`)

  // [6] ST-38 (15/12): kế hoạch Tối ưu vị trí cắt theo Loại kho — trước đây chỉ cắt kho: người loại B xem / lập kế hoạch cho mã loại A.
  {
    const [ent] = await restAll('InventoryEntry', `select=id,location_id&warehouse_id=eq.${wh.id}&location_id=not.is.null&material_id=eq.${mA.id}&limit=1`)
    const line = { material_id: mA.id, material_code: mA.material_code, entry_ids: [ent.id], from_location_id: ent.location_id, to_location_id: ent.location_id }
    const mk = await api('/wms/slotting/plans', 'POST', { warehouse_id: wh.id, name: `${TAG} slot A`, level: 'NORMAL', principle: 'FEFO', lines: [line] })
    const pid = mk.j?.data?.id
    check('[6a] Quản trị lập kế hoạch mã loại A ⇒ kế hoạch nhớ Loại kho A', mk.s === 200 && !!pid
      && JSON.stringify((await restAll('SlottingPlan', `select=categories&id=eq.${pid}`))[0]?.categories) === JSON.stringify([mA.category]), `http=${mk.s}`)
    const lA = await call(tkA, `/slotting/plans?warehouse_id=${wh.id}`), lB = await call(tkB, `/slotting/plans?warehouse_id=${wh.id}`)
    const gA = await call(tkA, `/slotting/plans/${pid}`), gB = await call(tkB, `/slotting/plans/${pid}`)
    check('[6b] Người loại A thấy kế hoạch; người loại B không thấy ở danh sách lẫn trang chi tiết (404)',
      (lA.j?.data ?? []).some(p => p.id === pid) && !(lB.j?.data ?? []).some(p => p.id === pid) && gA.s === 200 && gB.s === 404,
      `dsA=${(lA.j?.data ?? []).some(p => p.id === pid)} dsB=${(lB.j?.data ?? []).some(p => p.id === pid)} ctA=${gA.s} ctB=${gB.s}`)
    const cB = await call(tkB, '/slotting/plans', 'POST', { warehouse_id: wh.id, name: `${TAG} slot B`, lines: [line] })
    check('[6c] Người loại B lập kế hoạch có mã loại A ⇒ 403', cB.s === 403, `http=${cB.s} ${cB.j?.error?.message ?? ''}`)
    if (pid) await api(`/wms/slotting/plans/${pid}`, 'DELETE')
  }
} finally {
  await clean()
  const left = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)).length + (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('DIRECTED-CATEGORY-SCOPE')
