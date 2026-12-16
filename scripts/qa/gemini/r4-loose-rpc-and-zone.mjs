// Kiểm lại nhóm 4 (16/12/2026) — script 2:
// [1] Commit 848028c6 (20261215q_outbound_items_set_loose.sql): RPC outbound_items_set_loose
//     không kiểm `oi.status <> 'CANCELLED'` và không kiểm `x.t <= oi.cartons_ordered`
//     ⇒ (a) dòng vừa bị huỷ song song vẫn bị ghi đè loose_picking;
//       (b) dòng vừa bị giảm cartons_ordered song song bị ghi loose_picking > cartons_ordered.
// [2] Commit 33622e41 (zoneController.ts deleteZone + zoneLivePallets): xác minh xoá khu có ô xoá mềm
//     còn hàng (409 ZONE_NOT_EMPTY) vs hết hàng (200 OK).
import { login, api, check, finish, restAll, restWrite, restRpc, FIX, resolveFixtures, teardownGdo } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── R4-2: outbound_items_set_loose (848028c6) & deleteZone (33622e41) ──')
await login()
await resolveFixtures()

const TAG = `GEMR4B${Math.floor(Math.random() * 1e5)}`
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const nowIso = new Date().toISOString()

let gdoId = null
const createdEntryIds = []
const createdLocIds = []
const createdZoneIds = []

try {
  // ── [1] outbound_items_set_loose (commit 848028c6) ──
  const gdo = await api('/wms/outbound', 'POST', {
    delivery_date: FIX.EXEC_DATE, warehouse_id: FIX.WH_QTY.id, dvvt: FIX.DVVT_TAG,
    customer_name: `${TAG} NPP`, delivery_code: TAG,
    items: [
      { material_code: FIX.MAT_POOL, cartons_ordered: 20 },
      { material_code: FIX.MAT_POOL, cartons_ordered: 20 },
    ],
  })
  gdoId = gdo.j?.data?.id
  check('[1a] Tạo GDO PENDING 2 dòng', (gdo.s === 200 || gdo.s === 201) && !!gdoId, `s=${gdo.s} ${JSON.stringify(gdo.j?.error ?? '')}`)

  if (gdoId) {
    const det = await api(`/wms/outbound/${gdoId}`)
    const items = (det.j?.data?.delivery_orders ?? []).flatMap(d => d.items ?? [])
    check('[1b] Đọc được 2 dòng OutboundItem', items.length === 2, `n=${items.length}`)

    if (items.length === 2) {
      const [itCancel, itReduced] = items
      // Giả lập trạng thái sau khi recalcLoosePicking đọc xong nhưng trước khi RPC ghi:
      // - itCancel vừa bị huỷ (status='CANCELLED', loose_picking=5)
      // - itReduced vừa bị giảm cartons_ordered từ 20 xuống 5 (loose_picking=2)
      await restWrite('OutboundItem', 'PATCH', `id=eq.${itCancel.id}`, { status: 'CANCELLED', loose_picking: 5 })
      await restWrite('OutboundItem', 'PATCH', `id=eq.${itReduced.id}`, { cartons_ordered: 5, loose_picking: 2 })

      const rpcRes = await restRpc('outbound_items_set_loose', {
        p_rows: [
          { id: itCancel.id, from: 5, to: 10 },
          { id: itReduced.id, from: 2, to: 12 },
        ],
      })
      const dbItems = await restAll('OutboundItem', `select=id,status,cartons_ordered,loose_picking&id=in.(${itCancel.id},${itReduced.id})`)
      const byId = Object.fromEntries(dbItems.map(x => [x.id, x]))
      console.log('  [1c] RPC result:', JSON.stringify(rpcRes), 'DB:', JSON.stringify(byId))

      check('[1c] BUG 848028c6 (a): RPC không được ghi loose_picking lên dòng đã CANCELLED',
        Number(byId[itCancel.id]?.loose_picking) === 5,
        `rpc=${JSON.stringify(rpcRes)} db_cancel=${JSON.stringify(byId[itCancel.id])}`)

      check('[1d] BUG 848028c6 (b): RPC không được ghi loose_picking (12) > cartons_ordered (5)',
        Number(byId[itReduced.id]?.loose_picking) <= Number(byId[itReduced.id]?.cartons_ordered),
        `rpc=${JSON.stringify(rpcRes)} db_reduced=${JSON.stringify(byId[itReduced.id])}`)
    }
  }

  // ── [2] deleteZone với ô đã xoá mềm còn hàng vs hết hàng (commit 33622e41) ──
  const [wh] = await restAll('Warehouse', 'select=id,code&is_active=eq.true&order=id&limit=1')
  const [mat] = await restAll('Material', 'select=id,category&is_active=eq.true&category=not.is.null&limit=1')
  if (wh && mat) {
    const zCode = `GZ${TAG.slice(-4)}`
    const zRes = await api('/wms/zones', 'POST', {
      warehouse_id: wh.id, code: zCode, name: `Zone ${TAG}`, categories: [mat.category],
    })
    const zId = zRes.j?.data?.id
    if (zId) createdZoneIds.push(zId)
    const locRes = await api('/masterdata/locations', 'POST', {
      warehouse_id: wh.id, sub_code: zCode, row: 'Z1', shelf: '1', max_pallets: 4,
    })
    const locId = locRes.j?.data?.id
    if (locId) createdLocIds.push(locId)

    if (zId && locId) {
      // Xoá mềm ô (ô trống) → rồi chèn pallet tồn > 0 trên ô đã xoá mềm (mô phỏng dữ liệu cũ)
      const delLoc = await api(`/masterdata/locations/${locId}`, 'DELETE')
      check('[2a] Xoá mềm vị trí trống', delLoc.s === 200, `s=${delLoc.s}`)

      const eId = randomUUID()
      await restWrite('InventoryEntry', 'POST', null, [{
        id: eId, pallet_code: `${TAG}-P1`, material_id: mat.id,
        warehouse_id: wh.id, location_id: locId, status: 'IN_STOCK',
        cartons_imported: 5, cartons_remaining: 5, cartons_reserved: 0,
        stack_layer: 1, production_date: '2026-01-01', import_date: vnToday,
        notes: TAG, created_at: nowIso, updated_at: nowIso,
      }])
      createdEntryIds.push(eId)

      const delZ1 = await api(`/wms/zones/${zId}`, 'DELETE')
      check('[2b] 33622e41: Xoá khu có ô xoá mềm còn pallet tồn > 0 ⇒ 409 ZONE_NOT_EMPTY',
        delZ1.s === 409 && delZ1.j?.error?.code === 'ZONE_NOT_EMPTY',
        `s=${delZ1.s} ${JSON.stringify(delZ1.j?.error ?? '')}`)

      // Đưa tồn về 0 → xoá khu phải thành công 200 (không bị kẹt vì ô đã xoá mềm!)
      await restWrite('InventoryEntry', 'PATCH', `id=eq.${eId}`, { cartons_remaining: 0, status: 'EXPORTED' })
      const delZ2 = await api(`/wms/zones/${zId}`, 'DELETE')
      const dbZ = await restAll('WarehouseZone', `select=id&id=eq.${zId}`)
      check('[2c] 33622e41: Xoá khu chỉ còn ô xoá mềm hết hàng ⇒ 200 OK',
        delZ2.s === 200 && dbZ.length === 0,
        `s=${delZ2.s} dbZ=${dbZ.length} ${JSON.stringify(delZ2.j?.error ?? '')}`)
      if (dbZ.length === 0) createdZoneIds.length = 0
    }
  }
} finally {
  if (gdoId) {
    const [g] = await restAll('GroupDeliveryOrder', `select=status&id=eq.${gdoId}`)
    await teardownGdo(gdoId, g?.status)
  }
  if (createdEntryIds.length) await restWrite('InventoryEntry', 'DELETE', `id=in.(${createdEntryIds.join(',')})`).catch(() => {})
  if (createdLocIds.length) await restWrite('Location', 'DELETE', `id=in.(${createdLocIds.join(',')})`).catch(() => {})
  if (createdZoneIds.length) await restWrite('WarehouseZone', 'DELETE', `id=in.(${createdZoneIds.join(',')})`).catch(() => {})

  const remE = createdEntryIds.length ? await restAll('InventoryEntry', `select=id&id=in.(${createdEntryIds.join(',')})`) : []
  const remL = createdLocIds.length ? await restAll('Location', `select=id&id=in.(${createdLocIds.join(',')})`) : []
  const remZ = createdZoneIds.length ? await restAll('WarehouseZone', `select=id&id=in.(${createdZoneIds.join(',')})`) : []
  check('[9] Dọn dữ liệu 0 sót', remE.length === 0 && remL.length === 0 && remZ.length === 0,
    `entries=${remE.length} locs=${remL.length} zones=${remZ.length}`)
}

finish('R4-LOOSE-ZONE')
