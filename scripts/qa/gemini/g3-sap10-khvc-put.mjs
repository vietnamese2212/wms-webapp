// G3 · SAP-10: PUT /external/khvc/:id lách notLoadableDos, classifyKhvcDelete, và cho sửa source/sync_status
import { randomUUID } from 'crypto'
import { login, api, check, finish, FIX, resolveFixtures, restAll, restWrite, teardownGdo } from '../lib.mjs'

const TAG = `GEMG3S10_${Math.floor(Math.random() * 1e5)}`
const now = () => new Date().toISOString()
await login()
await resolveFixtures()

const [catRow] = await restAll('LookupValue', 'select=value&type=eq.warehouse_type&limit=1')
const bcat = catRow?.value ?? 'KHÔ'
const wh = FIX.WH_QTY
const gc1 = `${wh.code}_20261228_${TAG}1`
const gc2 = `${wh.code}_20261228_${TAG}2`
const doNormal = `${TAG}_DO1`, doReturn = `${TAG}_DORET`
const doRetId = randomUUID(), khvcId = randomUUID()
let gdoId = null

try {
  // Seed DO mang flow RETURN (không được lên xe)
  await restWrite('erp_outbound_orders', 'POST', '', [{
    id: doRetId, od_number: doReturn, od_item: '10', plant: wh.sap_plant ?? '2101',
    material_code: FIX.MAT_POOL, qty_sales: 5, sales_unit: 'CS', qty_base: 5,
    ship_to_code: `${TAG}_SH`, ship_to_name: `${TAG}_SH`,
    source: 'MANUAL', sync_status: 'ACTIVE', flow: 'RETURN', created_at: now(), updated_at: now(),
  }])

  // Seed dòng khvc_lines source=MANUAL gắn với gc1
  await restWrite('khvc_lines', 'POST', '', [{
    id: khvcId, group_code: gc1, do_no: doNormal, warehouse_code: wh.code,
    npp: `${TAG}_NPP`, veh_type: '8T', export_date: '2026-12-28', booking_category: bcat,
    source: 'MANUAL', sync_status: 'ACTIVE', created_at: now(), updated_at: now(),
  }])

  // Tạo chuyến GroupDeliveryOrder cho gc1 và đặt status=COMPLETED (để classifyKhvcDelete chặn xoá)
  const gdo = await api('/wms/outbound', 'POST', {
    delivery_date: '2026-12-28', warehouse_id: wh.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: gc1,
    items: [{ material_code: FIX.MAT_POOL, cartons_ordered: 1 }],
  })
  gdoId = gdo.j?.data?.id
  check('[0] Dựng chuyến GDO cho gc1', !!gdoId, `http=${gdo.s} id=${gdoId}`)
  if (gdoId) await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'COMPLETED', group_code: gc1 })

  // Đối chứng: POST /external/khvc với DO RETURN bị chặn · DELETE khvc trên chuyến COMPLETED bị chặn
  const postRet = await api('/external/khvc', 'POST', {
    group_code: gc2, do_no: doReturn, export_date: '2026-12-28', booking_category: bcat, veh_type: '8T',
  })
  check('[1] Đối chứng: POST /external/khvc chặn DO RETURN', postRet.s === 400 || postRet.s === 422, `http=${postRet.s} ${postRet.j?.error?.code ?? ''}`)

  const delLocked = await api(`/external/khvc/${khvcId}`, 'DELETE')
  check('[2] Đối chứng: DELETE /external/khvc/:id chặn dòng thuộc chuyến COMPLETED', delLocked.s === 409, `http=${delLocked.s}`)

  // Lỗi 1: PUT /external/khvc/:id đổi do_no sang DO RETURN → lách notLoadableDos
  const putRet = await api(`/external/khvc/${khvcId}`, 'PUT', { do_no: doReturn })
  const [row1] = await restAll('khvc_lines', `select=do_no,group_code,source,sync_status&id=eq.${khvcId}`)
  check('[3] SAP-10a PUT đổi do_no sang DO RETURN lách notLoadableDos → ghi DB', putRet.s === 200 && row1?.do_no === doReturn,
    `http=${putRet.s} db.do_no=${row1?.do_no}`)

  // Lỗi 2: PUT /external/khvc/:id đổi group_code rời khỏi chuyến COMPLETED → lách classifyKhvcDelete
  const putMove = await api(`/external/khvc/${khvcId}`, 'PUT', { group_code: gc2 })
  const [row2] = await restAll('khvc_lines', `select=group_code&id=eq.${khvcId}`)
  check('[4] SAP-10b PUT đổi group_code rời chuyến COMPLETED lách classifyKhvcDelete → ghi DB', putMove.s === 200 && row2?.group_code === gc2,
    `http=${putMove.s} db.group_code=${row2?.group_code}`)

  // Lỗi 3: PUT /external/khvc/:id ghi đè cột hệ thống source='DISPATCH' và sync_status='OBSOLETE'
  const putSys = await api(`/external/khvc/${khvcId}`, 'PUT', { source: 'DISPATCH', sync_status: 'OBSOLETE' })
  const [row3] = await restAll('khvc_lines', `select=source,sync_status&id=eq.${khvcId}`)
  check('[5] SAP-10c PUT ghi đè source=DISPATCH & sync_status=OBSOLETE → ghi DB',
    putSys.s === 200 && row3?.source === 'DISPATCH' && row3?.sync_status === 'OBSOLETE',
    `http=${putSys.s} db=${JSON.stringify(row3)}`)
} finally {
  await restWrite('khvc_lines', 'DELETE', `id=eq.${khvcId}`).catch(() => {})
  await restWrite('khvc_lines', 'DELETE', `group_code=like.*${TAG}*`).catch(() => {})
  await restWrite('outbound_events', 'DELETE', `group_code=like.*${TAG}*`).catch(() => {})
  await restWrite('erp_outbound_orders', 'DELETE', `id=eq.${doRetId}`).catch(() => {})
  if (gdoId) {
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdoId}`, { status: 'PENDING' }).catch(() => {})
    await teardownGdo(gdoId, 'PENDING').catch(() => {})
  }
  for (const g of await restAll('GroupDeliveryOrder', 'select=id,status&group_code=like.*GEMG3S10*')) {
    await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${g.id}`, { status: 'PENDING' }).catch(() => {})
    await teardownGdo(g.id, 'PENDING').catch(() => {})
  }
  const left = [
    ...(await restAll('khvc_lines', `select=id&group_code=like.*GEMG3S10*`)),
    ...(await restAll('erp_outbound_orders', `select=id&od_number=like.GEMG3S10*`)),
    ...(await restAll('GroupDeliveryOrder', `select=id&group_code=like.*GEMG3S10*`)),
  ]
  check('[9] Dọn dữ liệu GEM 0 sót', left.length === 0, `còn=${left.length}`)
}
finish('G3-SAP10')
