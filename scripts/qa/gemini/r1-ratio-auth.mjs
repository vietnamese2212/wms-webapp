// Kiểm lại NHÓM 1 (commit 71a863f7): Quyền & phạm vi loại hàng (category_scope) + source_id = btp_id
// Chạy: node scripts/localdb/qa.mjs gemini/r1-ratio-auth.mjs
import { randomUUID } from 'crypto'
import { login, api, restAll, restWrite, check, finish, BASE } from '../lib.mjs'
import { createRequire } from 'module'
const bcrypt = createRequire(new URL('../../../backend/package.json', import.meta.url))('bcrypt')

const PACK = 'gemini/r1-ratio-auth'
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
  return async (path, method = 'GET', body) => {
    const x = await fetch(`${BASE}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { s: x.status, j: await x.json().catch(() => null) }
  }
}

await cleanup()

try {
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

  // 1. Category scope on GET / POST / PUT / DELETE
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

  // 2. Permissions & settings isolation
  const vGet = await uView(`${RP}?warehouse_id=${WC1}`)
  const vSett = await uView(`/wms/production/settings?warehouse_id=${WC1}`)
  const outScope = await uCatA(`${RP}?warehouse_id=${WC2}`)
  check('2. Quyền đọc & phạm vi kho: production:view bị 403 ở material-ratios, GET settings không lộ tỷ lệ, kho ngoài phạm vi bị 403',
    vGet.s === 403 && vSett.s === 200 && !JSON.stringify(vSett.j).includes('material_ratio') && outScope.s === 403,
    `viewGet=${vGet.s} sett=${vSett.s} outScope=${outScope.s}`)

  // 3. source_id = btp_id loop check
  await restWrite('production_material_ratio', 'DELETE', `warehouse_id=eq.${WC1}`)
  const s1 = await api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: M1, source_qty: 10, targets: [{ target_id: BTP_A, target_qty: 5 }] })
  const s2 = await api(RP, 'POST', { warehouse_id: WC1, btp_id: BTP_A, source_id: BTP_A, source_qty: 10, targets: [{ target_id: M1, target_qty: 5 }] })
  const s3 = await api(RP, 'POST', { warehouse_id: WC1, btp_id: null, source_id: BTP_A, source_qty: 10, targets: [{ target_id: M1, target_qty: 5 }] })
  check('3. source_id = btp_id: riêng BTP_A (BTP_A→M1) + chung (M1→BTP_A) cho phép (201), chung (BTP_A→M1) + chung (M1→BTP_A) bị chặn vòng (422)',
    s1.s === 201 && s2.s === 201 && s3.s === 422,
    `s1=${s1.s} s2=${s2.s} s3=${s3.s}`)
} finally {
  await cleanup()
  const leftWh = await restAll('Warehouse', `select=id&id=in.(${WP},${WC1},${WC2})`)
  const leftMat = await restAll('Material', `select=id&id=in.(${[M1, M2, M3, M4, BTP_A, BTP_B].join(',')})`)
  check('Z. Dọn sạch fixture GEM_R1', leftWh.length === 0 && leftMat.length === 0, `wh=${leftWh.length} mat=${leftMat.length}`)
}

finish(PACK)
