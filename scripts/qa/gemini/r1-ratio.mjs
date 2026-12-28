// Kiểm lại NHÓM 1 (commit 71a863f7): CẶP TỶ LỆ NGUYÊN LIỆU
// Chạy: node scripts/localdb/qa.mjs gemini/r1-ratio.mjs
import { randomUUID } from 'crypto'
import { login, api, restAll, restWrite, check, finish, BASE } from '../lib.mjs'
import { createRequire } from 'module'
const bcrypt = createRequire(new URL('../../../backend/package.json', import.meta.url))('bcrypt')

const PACK = 'gemini/r1-ratio'
await login()

const WP = 'GEM_R1_P', WC1 = 'GEM_R1_C1', WC2 = 'GEM_R1_C2'
const M1 = 'GEM_R1_M1', M2 = 'GEM_R1_M2', M3 = 'GEM_R1_M3', M4 = 'GEM_R1_M4'
const BTP_A = 'GEM_R1_BTPA', BTP_B = 'GEM_R1_BTPB'
const JT_CATA = 'GEM_R1_JTA', JT_VIEW = 'GEM_R1_JTV'
const U_CATA = 'gem_r1_cata@test.local', U_VIEW = 'gem_r1_view@test.local'
const RP = '/wms/production/material-ratios'
const ts = () => new Date().toISOString()

async function cleanup() {
  const emps = await restAll('Employee', `select=id&email=in.(${U_CATA},${U_VIEW})`)
  if (emps.length) {
    const eids = emps.map(u => u.id).join(',')
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=in.(${eids})`)
    await restWrite('Employee', 'DELETE', `id=in.(${eids})`)
  }
  await restWrite('JobTitle', 'DELETE', `id=in.(${JT_CATA},${JT_VIEW})`)
  await restWrite('production_material_ratio', 'DELETE', `warehouse_id=in.(${WC1},${WC2})`)
  await restWrite('Material', 'DELETE', `id=in.(${[M1, M2, M3, M4, BTP_A, BTP_B].join(',')})`)
  await restWrite('Warehouse', 'DELETE', `id=in.(${WC1},${WC2})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

async function mkUser(email, jtId, code, actions, whIds, allowedCats = null) {
  await restWrite('JobTitle', 'POST', '', [{ id: jtId, name: jtId, updated_at: ts(), module_permissions: { production: actions } }])
  const pw = 'Gem' + randomUUID().slice(0, 8) + '!'
  const id = randomUUID()
  await restWrite('Employee', 'POST', '', [{
    id, employee_code: code, name: code, email,
    password: await bcrypt.hash(pw, 4), is_active: true, job_title_id: jtId,
    warehouse_id: whIds[0], warehouse_scope: 'ASSIGNED', updated_at: ts(),
    ...(allowedCats ? { allowed_categories: allowedCats } : {}),
  }])
  for (const w of whIds) await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: id, warehouse_id: w }])
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) })
  const tok = (await r.json().catch(() => null))?.data?.token ?? null
  if (!tok) throw new Error(`Login fail for ${email}`)
  return async (path, method = 'GET', body) => {   // không dùng api(): hàm đó luôn gửi vé của tài khoản quản trị
    const x = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { s: x.status, j: await x.json().catch(() => null) }
  }
}

await cleanup()

try {
  // 1. Setup warehouses & materials
  await restWrite('Warehouse', 'POST', '', { id: WP, code: WP, name: 'GEM R1 Parent', warehouse_type: 'BTP', inventory_mode: 'QTY', is_active: true, updated_at: ts() })
  await restWrite('Warehouse', 'POST', '', { id: WC1, code: WC1, name: 'GEM R1 Kitchen 1', warehouse_type: 'BTP', parent_warehouse_id: WP, inventory_mode: 'QTY', mes_norm_mode: 'QA_QTY', is_active: true, updated_at: ts() })
  await restWrite('Warehouse', 'POST', '', { id: WC2, code: WC2, name: 'GEM R1 Kitchen 2', warehouse_type: 'BTP', parent_warehouse_id: WP, inventory_mode: 'QTY', mes_norm_mode: 'QA_QTY', is_active: true, updated_at: ts() })

  for (const [id, extra] of [
    [M1, { is_semi_finished: false }],
    [M2, { is_semi_finished: false }],
    [M3, { is_semi_finished: false }],
    [M4, { is_semi_finished: false }],
    [BTP_A, { is_semi_finished: true, category: 'CAT_A' }],
    [BTP_B, { is_semi_finished: true, category: 'CAT_B' }],
  ]) {
    await restWrite('Material', 'POST', '', { id, material_code: id, material_description: id, short_name: id, base_unit: 'KG', is_active: true, updated_at: ts(), ...extra })
  }

  const uCatA = await mkUser(U_CATA, JT_CATA, 'GEMR1A', ['view', 'manage_recipe'], [WC1], ['CAT_A'])
  const uView = await mkUser(U_VIEW, JT_VIEW, 'GEMR1V', ['view'], [WC1])

  // 2. Test category scope on GET / POST / PUT / DELETE
  const bRow1 = await api(RP, 'POST', { warehouse_id: WC1, btp_id: BTP_B, source_id: M1, source_qty: 1000, targets: [{ target_id: M2, target_qty: 900 }] })
  const bId1 = bRow1.j?.data?.ids?.[0]
  const bRow2 = await api(RP, 'POST', { warehouse_id: WC1, btp_id: BTP_B, source_id: M3, source_qty: 100, targets: [{ target_id: M4, target_qty: 50 }] })
  const bId2 = bRow2.j?.data?.ids?.[0]

  const listCatA = await uCatA(`${RP}?warehouse_id=${WC1}`)
  const postCatB = await uCatA(RP, 'POST', { warehouse_id: WC1, btp_id: BTP_B, source_id: M2, source_qty: 10, targets: [{ target_id: M3, target_qty: 5 }] })
  const putCatBtoA = await uCatA(RP, 'PUT', { ids: [bId1], warehouse_id: WC1, btp_id: BTP_A, source_id: M1, source_qty: 1000, targets: [{ target_id: M2, target_qty: 900 }] })
  const delCatB = await uCatA(`${RP}/${bId2}?warehouse_id=${WC1}`, 'DELETE')

  const dbAfterCat = await restAll('production_material_ratio', `select=id,btp_id&id=in.(${bId1},${bId2})`)
  check('1. Category scope: GET ẩn CAT_B, POST CAT_B bị 403; PUT/DELETE dòng CAT_B bởi user chỉ có CAT_A cũng phải bị 403 và không đổi DB',
    listCatA.s === 200 && !(listCatA.j?.data ?? []).some(r => r.btp_id === BTP_B)
      && postCatB.s === 403 && putCatBtoA.s === 403 && delCatB.s === 403
      && dbAfterCat.length === 2 && dbAfterCat.find(r => r.id === bId1)?.btp_id === BTP_B,
    `GET=${listCatA.s} POST=${postCatB.s} PUT=${putCatBtoA.s} DELETE=${delCatB.s} DB_rows=${JSON.stringify(dbAfterCat)}`)

  // Clean up those 2 rows before loop tests
  await restWrite('production_material_ratio', 'DELETE', `warehouse_id=eq.${WC1}`)

  // 3. Test permissions & settings isolation
  const vGet = await uView(`${RP}?warehouse_id=${WC1}`)
  const vSett = await uView(`/wms/production/settings?warehouse_id=${WC1}`)
  const outScope = await uCatA(`${RP}?warehouse_id=${WC2}`)
  check('2. Quyền đọc & phạm vi kho: production:view bị 403 ở material-ratios, GET settings không lộ tỷ lệ, kho ngoài phạm vi bị 403',
    vGet.s === 403 && vSett.s === 200 && !JSON.stringify(vSett.j).includes('material_ratio') && outScope.s === 403,
    `viewGet=${vGet.s} sett=${vSett.s} outScope=${outScope.s}`)

  // 4. Cross-warehouse PUT / DELETE
  const rW1 = await api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M1, source_qty: 10, targets: [{ target_id: M2, target_qty: 5 }] })
  const rW1Id = rW1.j?.data?.ids?.[0]
  const putWrongWh = await api(RP, 'PUT', { ids: [rW1Id], warehouse_id: WC2, btp_id: null, source_id: M1, source_qty: 10, targets: [{ target_id: M2, target_qty: 6 }] })
  const delWrongWh = await api(`${RP}/${rW1Id}?warehouse_id=${WC2}`, 'DELETE')
  const dbW1 = await restAll('production_material_ratio', `select=id,target_qty&id=eq.${rW1Id}`)
  check('3. Chéo kho: PUT id của WC1 với warehouse_id=WC2 phải 409 (nhóm không khớp), DELETE phải 404, không đổi DB',
    putWrongWh.s === 409 && delWrongWh.s === 404 && dbW1.length === 1 && Number(dbW1[0].target_qty) === 5,
    `putWrongWh=${putWrongWh.s} delWrongWh=${delWrongWh.s} db=${JSON.stringify(dbW1)}`)

  // 5. Loop detection: 3-node cross-scope + delete/put override exposing loop
  // rW1 is M1 -> M2 (common). Add BTP_A: M4 -> M2 (overrides M2) and BTP_A: M2 -> M1 (safe while M4 -> M2 exists).
  const rOvr = await api(RP, 'POST', { warehouse_id: WC1, btp_id: BTP_A, source_id: M4, source_qty: 10, targets: [{ target_id: M2, target_qty: 5 }] })
  const rRev = await api(RP, 'POST', { warehouse_id: WC1, btp_id: BTP_A, source_id: M2, source_qty: 10, targets: [{ target_id: M1, target_qty: 5 }] })
  const delOvrLoop = await api(`${RP}/${rOvr.j?.data?.ids?.[0]}?warehouse_id=${WC1}`, 'DELETE')
  const putOvrLoop = await api(RP, 'PUT', { ids: [rOvr.j?.data?.ids?.[0]], warehouse_id: WC1, btp_id: BTP_A, source_id: M4, source_qty: 10, targets: [{ target_id: M3, target_qty: 5 }] })
  const dbOvr = await restAll('production_material_ratio', `select=id,target_id&id=eq.${rOvr.j?.data?.ids?.[0]}`)
  check('4. Xóa hoặc sửa dòng riêng làm lộ vòng với dòng chung ⇒ 422 và dữ liệu DB giữ nguyên',
    rOvr.s === 201 && rRev.s === 201 && delOvrLoop.s === 422 && putOvrLoop.s === 422 && dbOvr.length === 1 && dbOvr[0].target_id === M2,
    `ovr=${rOvr.s} rev=${rRev.s} del=${delOvrLoop.s} put=${putOvrLoop.s} db=${JSON.stringify(dbOvr)}`)

  // 6. Concurrent 3-node cycle
  await restWrite('production_material_ratio', 'DELETE', `warehouse_id=eq.${WC1}`)
  await api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M1, source_qty: 10, targets: [{ target_id: M2, target_qty: 5 }] })
  const conc = await Promise.all([
    api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M2, source_qty: 10, targets: [{ target_id: M3, target_qty: 5 }] }),
    api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M3, source_qty: 10, targets: [{ target_id: M1, target_qty: 5 }] }),
    api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M2, source_qty: 10, targets: [{ target_id: M3, target_qty: 5 }] }),
    api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M3, source_qty: 10, targets: [{ target_id: M1, target_qty: 5 }] }),
  ])
  const dbConc = await restAll('production_material_ratio', `select=source_id,target_id&warehouse_id=eq.${WC1}`)
  const hasM2M3 = dbConc.some(r => r.source_id === M2 && r.target_id === M3)
  const hasM3M1 = dbConc.some(r => r.source_id === M3 && r.target_id === M1)
  check('5. Đua 4 lệnh tạo vòng 3 nút (M2→M3 và M3→M1) ⇒ chỉ tối đa 1 nhánh sống, không lọt vòng trong DB',
    !(hasM2M3 && hasM3M1) && dbConc.length === 2,
    `statuses=${conc.map(x => x.s).join(',')} edges=${JSON.stringify(dbConc)}`)
} finally {
  await cleanup()
  const leftWh = await restAll('Warehouse', `select=id&id=in.(${WP},${WC1},${WC2})`)
  const leftMat = await restAll('Material', `select=id&id=in.(${[M1, M2, M3, M4, BTP_A, BTP_B].join(',')})`)
  check('Z. Dọn sạch fixture GEM_R1', leftWh.length === 0 && leftMat.length === 0, `wh=${leftWh.length} mat=${leftMat.length}`)
}

finish(PACK)
