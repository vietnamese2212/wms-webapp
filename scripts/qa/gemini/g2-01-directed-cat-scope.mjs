// Tái hiện G2-01 (MỚI, lớp C3): directedWorkController (getLooseRoute & replan) chỉ kiểm warehouse_id, KHÔNG kiểm warehouse_type (loại kho) & replan không chặn chuyến COMPLETED
import { login, api, check, finish, FIX, BASE, restAll, restWrite, resolveFixtures, teardownGdo } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GEM G2-01: directedWorkController bỏ sót kiểm loại kho (warehouse_type) & trạng thái chuyến ──')
await login()
await resolveFixtures()

const TAG = `GEMG201-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
const bc = await import('../../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
let gdoId = null
const jid = randomUUID(), eid = randomUUID(), pw = 'Gem' + randomUUID().slice(0, 10) + '!'

try {
  // 1. Tạo chuyến kho QTY, gán loại kho GEMLOAI_A + loose_picking = 5
  const gdo = await api('/wms/outbound', 'POST', {
    delivery_date: FIX.EXEC_DATE, warehouse_id: FIX.WH_QTY.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: TAG,
    items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 10 }],
  })
  gdoId = gdo.j?.data?.id
  const item = gdo.j?.data?.delivery_orders?.[0]?.items?.[0]
  check('[0] Dựng chuyến loại kho GEMLOAI_A', !!(gdoId && item?.id), `gdo=${gdoId}`)
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { warehouse_type: 'GEMLOAI_A', updated_at: nowIso })
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: 5, updated_at: nowIso })

  // 2. Tạo tài khoản ĐÚNG KHO (WH_QTY) nhưng SAI LOẠI KHO (chỉ GEMLOAI_B)
  await restWrite('JobTitle', 'POST', '', [{
    id: jid, name: `${TAG} chuc danh`, updated_at: nowIso,
    module_permissions: { directed_work: ['view', 'replan', 'confirm'], loosepicking: ['view'] },
  }])
  await restWrite('Employee', 'POST', '', [{
    id: eid, employee_code: TAG, name: `${TAG} nv`, email: `${TAG.toLowerCase()}@test.local`,
    password: await bc.hash(pw, 10), is_active: true, job_title_id: jid,
    warehouse_id: FIX.WH_QTY.id, warehouse_scope: 'ASSIGNED',
    allowed_categories: ['GEMLOAI_B'], updated_at: nowIso,
  }])
  await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QTY.id }])

  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${TAG.toLowerCase()}@test.local`, password: pw }),
  })
  const tk = (await lr.json().catch(() => null))?.data?.token
  check('[0] Đăng nhập tài khoản loại GEMLOAI_B', !!tk, `http=${lr.status}`)

  const call = async (path, method = 'GET', body) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    let j = null; try { j = JSON.parse(await r.text()) } catch {}
    return { s: r.status, j }
  }

  // 3. Test A: GET /wms/directed/loose-route trên chuyến GEMLOAI_A → lọt 200 kèm dữ liệu dòng hàng!
  const lrRes = await call(`/wms/directed/loose-route?gdo_id=${gdoId}`)
  const leakedItems = (lrRes.j?.data?.stops?.length ?? 0) + (lrRes.j?.data?.unlocated?.length ?? 0) + (lrRes.j?.data?.done?.length ?? 0)
  console.log(`  [A] GET /directed/loose-route (user GEMLOAI_B → chuyến GEMLOAI_A) → HTTP ${lrRes.s} leaked_items=${leakedItems}`)
  check('[A] Bắt lỗi G2-01a: getLooseRoute không kiểm warehouse_type → lộ 200 chuyến loại kho khác',
    lrRes.s === 200 && leakedItems >= 1, `s=${lrRes.s} leaked=${leakedItems}`)

  // 4. Test B: POST /wms/directed/gdos/:id/replan trên chuyến GEMLOAI_A → lọt 200!
  const rpRes = await call(`/wms/directed/gdos/${gdoId}/replan`, 'POST', {})
  console.log(`  [B] POST /directed/gdos/:id/replan (user GEMLOAI_B → chuyến GEMLOAI_A) → HTTP ${rpRes.s} data=${JSON.stringify(rpRes.j?.data)}`)
  check('[B] Bắt lỗi G2-01b: replan không kiểm warehouse_type → chạy 200 trên chuyến loại kho khác',
    rpRes.s === 200, `s=${rpRes.s}`)

  // 5. Test C: Chuyến đã COMPLETED vẫn gọi replan 200!
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'COMPLETED', completed_at: nowIso })
  const rpClosed = await call(`/wms/directed/gdos/${gdoId}/replan`, 'POST', {})
  console.log(`  [C] POST /directed/gdos/:id/replan trên chuyến COMPLETED → HTTP ${rpClosed.s}`)
  check('[C] Bắt lỗi G2-01c: replan không chặn chuyến COMPLETED → trả 200',
    rpClosed.s === 200, `s=${rpClosed.s}`)
} finally {
  if (gdoId) {
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'PENDING', completed_at: null }).catch(() => {})
    await teardownGdo(gdoId, 'PENDING').catch(() => {})
  }
  await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${eid}`).catch(() => {})
  await restWrite('Employee', 'DELETE', `id=eq.${eid}`).catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${jid}`).catch(() => {})
  const leftG = gdoId ? await restAll('GroupDeliveryOrder', `select=id&id=eq.${gdoId}`) : []
  const leftE = await restAll('Employee', `select=id&id=eq.${eid}`)
  const leftJ = await restAll('JobTitle', `select=id&id=eq.${jid}`)
  check('[9] Dọn 0 sót', leftG.length === 0 && leftE.length === 0 && leftJ.length === 0,
    `G=${leftG.length} E=${leftE.length} J=${leftJ.length}`)
}
finish('GEM-G2-01')
