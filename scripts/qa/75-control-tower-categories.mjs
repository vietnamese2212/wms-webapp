// GÓI 75 — Giám sát vận hành: khối nguồn lực cắt theo loại kho — G8-02
// Gemini viết khi test nhóm 8 (14/12, docs/plans/gemini-test-2026-12-14/g8.md) — phép kiểm khẳng định HÀNH VI ĐÚNG, Claude nâng thành gói hồi quy.
// G8-02 — control_tower: control_tower_resources không nhận p_categories ⇒ rò số liệu tồn/nhập/xuất loại kho ngoài phạm vi.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, BASE, restAll, restWrite } from './lib.mjs'
import bcrypt from '../../backend/node_modules/bcrypt/bcrypt.js'

const TAG = 'QA75C'
await login()

async function clean() {
  for (const e of await restAll('Employee', `select=id&employee_code=like.${TAG}*`)) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${e.id}`).catch(() => {})
  }
  for (const j of await restAll('JobTitle', `select=id&name=like.${TAG}*`)) {
    await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`).catch(() => {})
  }
}
await clean()

const now = () => new Date().toISOString()
const jid = randomUUID(), e1 = randomUUID(), e2 = randomUUID()
const pw = 'Gem' + randomUUID().slice(0, 10) + '!'
const em1 = `${TAG.toLowerCase()}01@test.local`, em2 = `${TAG.toLowerCase()}02@test.local`

try {
  // Tìm 1 kho có pallet ở ít nhất 2 loại hàng khác nhau (ưu tiên kho nhỏ để đọc DB nhanh)
  const whs = await restAll('Warehouse', 'select=id,code,name&limit=50')
  const mats = await restAll('Material', 'select=id,category')
  const catByMat = new Map(mats.map(m => [m.id, m.category]))
  let targetWh = FIX.WH_QR, catA = 'Thành phẩm', catB = 'Bao bì', cntAll = 0, cntA = 0, cntB = 0
  for (const w of [FIX.WH_QTY, FIX.WH_QR, ...whs]) {
    if (!w?.id) continue
    const inv = await restAll('InventoryEntry',
      `select=material_id&warehouse_id=eq.${w.id}&cartons_remaining=gt.0&status=in.(IN_STOCK,PARTIAL,QUARANTINE,LOOSE_PICKING)`)
    if (inv.length === 0 || inv.length > 5000) continue
    const byCat = new Map()
    for (const r of inv) {
      const c = catByMat.get(r.material_id)
      if (!c) continue
      byCat.set(c, (byCat.get(c) ?? 0) + 1)
    }
    const entries = [...byCat.entries()].sort((a, b) => b[1] - a[1])
    if (entries.length >= 2) {
      targetWh = w; catA = entries[0][0]; catB = entries[1][0]
      cntAll = inv.length; cntA = entries[0][1]; cntB = entries[1][1]
      break
    }
  }
  console.log(`  [SETUP] Kho=${targetWh.name} (${targetWh.id}) · DB active total=${cntAll} · ${catA}=${cntA} · ${catB}=${cntB}`)
  check('Tìm được kho có ≥ 2 loại hàng trong DB để đối chứng', cntA > 0 && cntB > 0 && cntAll > cntA, `total=${cntAll} ${catA}=${cntA} ${catB}=${cntB}`)

  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} role`, updated_at: now(),
    module_permissions: { control_tower: ['view'] },
  }])
  const hash = await bcrypt.hash(pw, 10)
  await restWrite('Employee', 'POST', '', [
    { id: e1, employee_code: `${TAG}01`, name: `${TAG} catA`, email: em1, password: hash, is_active: true, job_title_id: jid, warehouse_id: targetWh.id, warehouse_scope: 'ASSIGNED', allowed_categories: [catA], updated_at: now() },
    { id: e2, employee_code: `${TAG}02`, name: `${TAG} catB`, email: em2, password: hash, is_active: true, job_title_id: jid, warehouse_id: targetWh.id, warehouse_scope: 'ASSIGNED', allowed_categories: [catB], updated_at: now() },
  ])
  await restWrite('UserWarehouseAccess', 'POST', '', [
    { id: randomUUID(), employee_id: e1, warehouse_id: targetWh.id },
    { id: randomUUID(), employee_id: e2, warehouse_id: targetWh.id },
  ])

  const loginAs = async (email) => {
    const r = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pw }),
    })
    return (await r.json().catch(() => null))?.data?.token
  }
  const tk1 = await loginAs(em1), tk2 = await loginAs(em2)
  check('Đăng nhập 2 tài khoản cùng kho, khác loại kho', !!(tk1 && tk2), `tk1=${!!tk1} tk2=${!!tk2}`)

  const getCT = async (tk, q = '') => {
    const r = await fetch(`${BASE}/api/wms/control-tower${q}`, {
      headers: { Authorization: `Bearer ${tk}` },
    })
    return { s: r.status, j: await r.json().catch(() => null) }
  }

  const r1 = await getCT(tk1)
  const r2 = await getCT(tk2)
  const inv1 = r1.j?.data?.resources?.inventory?.total
  const inv2 = r2.j?.data?.resources?.inventory?.total
  console.log(`  [MEASURE] User(${catA}): http=${r1.s} resources.inventory.total=${inv1} (DB ${catA}=${cntA}, DB ALL=${cntAll})`)
  console.log(`  [MEASURE] User(${catB}): http=${r2.s} resources.inventory.total=${inv2} (DB ${catB}=${cntB}, DB ALL=${cntAll})`)

  check(`resources.inventory.total của user chỉ có "${catA}" KHÔNG bao gồm loại ngoài phạm vi`,
    r1.s === 200 && inv1 === cntA, `got=${inv1} expected=${cntA} dbAll=${cntAll}`)
  check(`resources.inventory.total của user chỉ có "${catB}" KHÔNG trùng với user "${catA}"`,
    r2.s === 200 && inv2 === cntB && inv1 !== inv2, `inv1=${inv1} inv2=${inv2} expectedB=${cntB}`)

  // last=1 (03/01/2027): số gần nhất đã tính, hiện tạm lúc mở màn — phải cùng phạm vi, không lẫn số của người khác
  const l1 = await getCT(tk1, '?last=1'), l2 = await getCT(tk2, '?last=1'), strip = d => { const { stale, computed_at, ...x } = d ?? {}; return JSON.stringify(x, Object.keys(x).sort()) }
  check('last=1 trả số đã tính của ĐÚNG phạm vi từng người, kèm giờ tính', l1.j?.data?.resources?.inventory?.total === cntA && l2.j?.data?.resources?.inventory?.total === cntB && l1.j.data.stale === true && !!l1.j.data.computed_at
    && strip(l1.j.data) === strip(r1.j.data), `${l1.s}/${l2.s} · ${l1.j?.data?.resources?.inventory?.total}/${l2.j?.data?.resources?.inventory?.total}`)
  const l3 = await getCT(tk1, `?last=1&categories=${encodeURIComponent(catB)}`), l4 = await getCT(tk1, '?last=1&material_codes=QA75KHONGCO')
  check('last=1 với loại kho ngoài phạm vi ⇒ 403; bộ lọc chưa ai tính ⇒ null, không tính hộ', l3.s === 403 && l4.s === 200 && l4.j?.data === null, `${l3.s} · ${l4.s} ${JSON.stringify(l4.j?.data)?.slice(0, 40)}`)
} finally {
  await clean()
  const left = (await restAll('Employee', `select=id&employee_code=like.${TAG}*`)).length
    + (await restAll('JobTitle', `select=id&name=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('CONTROL-TOWER-CATEGORIES')
