// G3 · SAP-05 (5 cửa đọc IDOR) + G3-01 (lách khvcScopeError qua chữ thường / warehouse_code)
import { randomUUID } from 'crypto'
import { login, check, finish, BASE, restAll, restWrite } from '../lib.mjs'

const TAG = `GEMG3SC_${Math.floor(Math.random() * 1e5)}`
const now = () => new Date().toISOString()
await login()

const bcrypt = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const whs = await restAll('Warehouse', 'select=id,code,sap_plant&sap_plant=not.is.null&limit=20')
const whA = whs[0]
const whB = whs.find(w => w.id !== whA.id && w.sap_plant && w.sap_plant !== whA.sap_plant)
const [catRow] = await restAll('LookupValue', 'select=value&type=eq.warehouse_type&limit=1')
const bcat = catRow?.value ?? 'KHÔ'
check('[0] Có 2 kho với 2 sap_plant khác nhau', !!(whA && whB), `${whA?.code}/${whA?.sap_plant} vs ${whB?.code}/${whB?.sap_plant}`)

const jid = randomUUID(), eid = randomUUID(), pw = 'Gem' + randomUUID().slice(0, 10) + '!'
const email = `${TAG.toLowerCase()}@test.local`
const khvcId = randomUUID(), doId = randomUUID(), soId = randomUUID(), verId = randomUUID()
const verDoOd = `${TAG}_VER`, otherPlant = String(whB.sap_plant).trim().toUpperCase()
const gcB = `${whB.code}_20261228_${TAG}`
const createdKhvcIds = []

try {
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG}_ROLE`, updated_at: now(),
    module_permissions: { external_khvc: ['view', 'create', 'edit'], external_do_sap: ['view'], dispatch: ['view'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: TAG, name: TAG, email, password: await bcrypt.hash(pw, 10),
    is_active: true, job_title_id: jid, warehouse_id: whA.id, warehouse_scope: 'ASSIGNED', updated_at: now(),
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: whA.id }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw }),
  })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('[0] Đăng nhập tài khoản ASSIGNED kho A', !!tk, `http=${lr.status}`)

  const scoped = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // Seed dữ liệu kho B (ngoài phạm vi)
  await restWrite('khvc_lines', 'POST', '', [{
    id: khvcId, group_code: gcB, do_no: `${TAG}_DO1`, warehouse_code: whB.code,
    npp: `${TAG}_NPP_B`, veh_type: '8T', export_date: '2026-12-28', booking_category: bcat,
    source: 'MANUAL', sync_status: 'ACTIVE', created_at: now(), updated_at: now(),
  }])
  await restWrite('erp_outbound_orders', 'POST', '', [{
    id: doId, od_number: `${TAG}_DO2`, od_item: '10', plant: otherPlant,
    material_code: `${TAG}_MAT`, qty_sales: 10, sales_unit: 'CS', qty_base: 10,
    ship_to_code: `${TAG}_SHIPB`, ship_to_name: `${TAG}_SHIPNAME_B`,
    source: 'MANUAL', sync_status: 'ACTIVE', flow: 'SALE', created_at: now(), updated_at: now(),
  }])
  await restWrite('erp_so_lines', 'POST', '', [{
    id: soId, so_number: `${TAG}_SO1`, so_item: '10', plant: otherPlant,
    material_code: `${TAG}_MAT`, ship_to_code: `${TAG}_SHIPB`, ship_to_name: `${TAG}_SHIPNAME_B`,
    delivery_date: '2026-12-28', status: 'OPEN', sync_status: 'ACTIVE', flow: 'SALE',
    created_at: now(), updated_at: now(),
  }])
  await restWrite('erp_od_versions', 'POST', '', [{
    id: verId, erp_id: randomUUID(), od_number: verDoOd, od_item: '10', changed_at: now(), updated_at: now(), new_status: 'DELETED',
    old_row: { od_number: verDoOd, plant: otherPlant, ship_to_name: `${TAG}_SECRET_B`, qty_base: 99 },
  }])

  // ── SAP-05: 5 cửa đọc ──
  const r1 = await scoped(`/external/khvc?group_code=${encodeURIComponent(gcB)}`)
  const leak1 = (r1.j?.data?.items ?? []).some(x => x.id === khvcId)
  check('[1] SAP-05a listKhvc lọt dòng kho B', leak1, `http=${r1.s} items=${r1.j?.data?.items?.length}`)

  const r2 = await scoped('/external/khvc/facets')
  const leak2 = (r2.j?.data?.warehouses ?? []).includes(whB.code) && (r2.j?.data?.npps ?? []).includes(`${TAG}_NPP_B`)
  check('[2] SAP-05b khvcFacets lọt kho B & NPP kho B', leak2, `http=${r2.s} hasWhB=${(r2.j?.data?.warehouses ?? []).includes(whB.code)}`)

  const r3 = await scoped('/external/do-sap/facets')
  const leak3 = (r3.j?.data?.shiptos ?? []).some(x => x.code === `${TAG}_SHIPB`)
  check('[3] SAP-05c doSapFacets lọt ship_to của plant kho B', leak3, `http=${r3.s} leak=${leak3}`)

  const r4 = await scoped(`/external/so-lines?plant=${encodeURIComponent(otherPlant)}&q=${encodeURIComponent(TAG)}`)
  const sumRows = Number(r4.j?.data?.summary?.rows ?? 0), itemRows = (r4.j?.data?.items ?? []).length
  check('[4] SAP-05d so-lines summary lọt khi truyền ?plant=khoB', itemRows === 0 && sumRows >= 1, `http=${r4.s} items=${itemRows} summary.rows=${sumRows}`)

  const r5 = await scoped(`/external/do-sap/versions?od_number=${encodeURIComponent(verDoOd)}`)
  const leak5 = r5.s === 200 && (r5.j?.data?.versions ?? []).some(v => v.old_row?.plant === otherPlant)
  check('[5] SAP-05e doSapVersions lọt old_row kho B khi current rỗng', leak5, `http=${r5.s} cur=${r5.j?.data?.current?.length} vers=${r5.j?.data?.versions?.length}`)

  // ── G3-01: lách khvcScopeError khi ghi POST /external/khvc ──
  const baseBody = { export_date: '2026-12-28', booking_category: bcat, veh_type: '8T' }
  const g0 = await scoped('/external/khvc', 'POST', { ...baseBody, group_code: `${whB.code}_20261228_${TAG}0`, do_no: `${TAG}_G0` })
  check('[6] G3-01 đối chứng: tiền tố hoa kho B bị chặn 403', g0.s === 403, `http=${g0.s}`)

  const g1 = await scoped('/external/khvc', 'POST', { ...baseBody, group_code: `${whB.code.toLowerCase()}_20261228_${TAG}1`, do_no: `${TAG}_G1` })
  if (g1.j?.data?.id) createdKhvcIds.push(g1.j.data.id)
  const dbG1 = g1.j?.data?.id ? await restAll('khvc_lines', `select=id,group_code,warehouse_code&id=eq.${g1.j.data.id}`) : []
  check('[7] G3-01a tiền tố chữ thường kho B lách khvcScopeError → ghi DB', (g1.s === 200 || g1.s === 201) && dbG1.length === 1,
    `http=${g1.s} db=${JSON.stringify(dbG1[0] ?? null)}`)

  const g2 = await scoped('/external/khvc', 'POST', { ...baseBody, group_code: `${TAG}_20261228_2`, do_no: `${TAG}_G2`, warehouse_code: whB.code })
  if (g2.j?.data?.id) createdKhvcIds.push(g2.j.data.id)
  const dbG2 = g2.j?.data?.id ? await restAll('khvc_lines', `select=id,group_code,warehouse_code&id=eq.${g2.j.data.id}`) : []
  check('[8] G3-01b truyền warehouse_code=kho B lách khvcScopeError → ghi DB', (g2.s === 200 || g2.s === 201) && dbG2[0]?.warehouse_code === whB.code,
    `http=${g2.s} db=${JSON.stringify(dbG2[0] ?? null)}`)
} finally {
  for (const id of [khvcId, ...createdKhvcIds]) await restWrite('khvc_lines', 'DELETE', `id=eq.${id}`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `do_number=like.${TAG}*`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `id=eq.${doId}`).catch(() => {})
  await restWrite('erp_so_lines', 'DELETE', `id=eq.${soId}`).catch(() => {})
  await restWrite('erp_od_versions', 'DELETE', `id=eq.${verId}`).catch(() => {})
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const left = [
    ...(await restAll('khvc_lines', `select=id&do_no=like.${TAG}*`)),
    ...(await restAll('erp_outbound_orders', `select=id&id=eq.${doId}`)),
    ...(await restAll('erp_so_lines', `select=id&id=eq.${soId}`)),
    ...(await restAll('erp_od_versions', `select=id&id=eq.${verId}`)),
    ...(await restAll('Employee', `select=id&id=eq.${eid}`)),
  ]
  check('[9] Dọn dữ liệu GEM 0 sót', left.length === 0, `còn=${left.length}`)
}
finish('G3-SCOPE-ALL')
