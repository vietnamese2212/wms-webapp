// Nhóm 1 — Kiểm lại commit a9ed11cf (Gemini, 22/12/2026)
// Tag: GEMR1, dọn sạch 0 sót trong finally.
import { randomUUID } from 'crypto'
import { login, api, check, finish, restAll, restWrite } from '../lib.mjs'

console.log('── NHÓM 1 · KIỂM LẠI COMMIT a9ed11cf (GEMR1) ──')
await login()

const T = 'GEMR1'
const now = () => new Date().toISOString()
const day = (o = 0) => new Date(Date.now() + o * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const WH = randomUUID()
const M_TP = randomUUID()
const M_NVL = randomUUID()
const err = r => `${r.s} ${r.j?.error?.code ?? ''} ${r.j?.error?.message ?? ''}`

async function cleanup() {
  for (const w of await restAll('Warehouse', `select=id&code=like.${T}*`)) {
    for (const g of await restAll('GroupDeliveryOrder', `select=id&warehouse_id=eq.${w.id}`)) {
      for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
        await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`)
        await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`)
      }
      await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
    }
    for (const e of await restAll('InventoryEntry', `select=id&warehouse_id=eq.${w.id}`)) {
      await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${e.id}`)
    }
    await restWrite('PalletOperation', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('StocktakeLog', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('ProductionImport', 'DELETE', `warehouse_id=eq.${w.id}`)
    await restWrite('Location', 'DELETE', `warehouse_id=eq.${w.id}`)
  }
  await restWrite('Material', 'DELETE', `material_code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `code=like.${T}*`)
}

await cleanup()

try {
  await restWrite('Warehouse', 'POST', null, {
    id: WH, code: `${T}WH`, name: `${T} kho`, warehouse_type: 'CENTRAL',
    inventory_mode: 'QR', is_active: true, updated_at: now(),
  })
  const mkMat = (id, code, cat) => restWrite('Material', 'POST', null, {
    id, material_code: code, material_description: code, short_name: code,
    category: cat, base_unit: 'KG', cartons_per_pallet: 100, is_active: true, updated_at: now(),
  })
  await mkMat(M_TP, `${T}M_TP`, 'TP')
  await mkMat(M_NVL, `${T}M_NVL`, 'NVL')

  const mkLoc = async (code, cats) => {
    const id = randomUUID()
    await restWrite('Location', 'POST', null, {
      id, location_code: `${T}-${code}`, warehouse_id: WH,
      row: T, shelf: code, sub_code: T, max_pallets: 30,
      is_active: true, categories: cats, created_at: now(), updated_at: now(),
    })
    return id
  }
  const LTP = await mkLoc('TP', ['TP'])
  const LTP2 = await mkLoc('TP2', ['TP'])

  let seq = 0
  const mkPal = async (matId, locId, extra = {}) => {
    const id = randomUUID()
    const mCode = matId === M_TP ? `${T}M_TP` : `${T}M_NVL`
    const code = `221226_${mCode}_1_M1_${++seq}_B`
    await restWrite('InventoryEntry', 'POST', null, {
      id, pallet_code: code, material_id: matId, warehouse_id: WH, location_id: locId,
      cartons_imported: 100, cartons_remaining: 100, cartons_reserved: 0, adjustment_qty: 0,
      stack_layer: 1, status: 'IN_STOCK', origin: 'IMPORT',
      production_date: `${day(-10)}T00:00:00`, import_date: day(-5),
      created_at: now(), updated_at: now(), ...extra,
    })
    return { id, code }
  }
  const rowOf = async id => (await restAll('InventoryEntry', `select=*&id=eq.${id}`))[0]

  // 1. Sót cửa (b): PATCH /wms/inventory/bulk-material đổi mã hàng của pallet đang nằm trong ô chỉ nhận TP sang mã NVL
  const pTp = await mkPal(M_TP, LTP)
  const rBulkMat = await api('/wms/inventory/bulk-material', 'PATCH', { ids: [pTp.id], material_id: M_NVL })
  const pTpAfter = await rowOf(pTp.id)
  console.log('[TEST 1] bulk-material TP -> NVL trong ô chỉ nhận TP:', err(rBulkMat), 'material_after=', pTpAfter?.material_id === M_NVL ? 'NVL (LỖI)' : 'TP')
  check('[R1-01] Đổi mã hàng bulk-material sang NVL khi pallet đang ở ô chỉ nhận TP phải bị chặn 422', rBulkMat.s === 422 && pTpAfter?.material_id === M_TP, err(rBulkMat))

  // 2. Biên dồn pallet (a): A->B và C->A cùng lúc (không được tạo chuỗi 2 tầng C->A->B)
  let twoLevel = 0, bothOkChain = 0
  for (let i = 0; i < 6; i++) {
    const a = await mkPal(M_TP, LTP)
    const b = await mkPal(M_TP, LTP2)
    const c = await mkPal(M_TP, LTP)
    const [r1, r2] = await Promise.all([
      api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: b.code, child_pallet_codes: [a.code], warehouse_id: WH }),
      api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: a.code, child_pallet_codes: [c.code], warehouse_id: WH }),
    ])
    const [ra, rb, rc] = await Promise.all([rowOf(a.id), rowOf(b.id), rowOf(c.id)])
    if (ra.parent_pallet_code === b.code && rc.parent_pallet_code === a.code) twoLevel++
    if (r1.s === 200 && r2.s === 200) bothOkChain++
  }
  check('[R1-02] Dồn đồng thời A->B và C->A: 0 chuỗi 2 tầng, không cả hai cùng 200', twoLevel === 0 && bothOkChain === 0, `twoLevel=${twoLevel} bothOk=${bothOkChain}`)

  // 3. Biên dồn pallet (a): cùng 1 tem con A dồn vào B và C cùng lúc
  let bothOkSameChild = 0
  for (let i = 0; i < 6; i++) {
    const a = await mkPal(M_TP, LTP)
    const b = await mkPal(M_TP, LTP2)
    const c = await mkPal(M_TP, LTP2)
    const [r1, r2] = await Promise.all([
      api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: b.code, child_pallet_codes: [a.code], warehouse_id: WH }),
      api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: c.code, child_pallet_codes: [a.code], warehouse_id: WH }),
    ])
    if (r1.s === 200 && r2.s === 200) bothOkSameChild++
  }
  check('[R1-03] Dồn đồng thời cùng tem con A vào B và C: chỉ 1 người 200', bothOkSameChild === 0, `bothOk=${bothOkSameChild}`)

  // 4. Chuyến rỗng (d): 0 DO -> 422 TRIP_EMPTY
  const gEmpty = randomUUID()
  await restWrite('GroupDeliveryOrder', 'POST', null, {
    id: gEmpty, group_code: `${T}WH_X_EMPTY0`, warehouse_id: WH,
    status: 'IN_PROGRESS', started_at: now(), planned_date: day(), delivery_date: day(), updated_at: now(),
  })
  const rEmpty = await api(`/wms/outbound/${gEmpty}`, 'PATCH', { status: 'COMPLETED' })
  check('[R1-04] Hoàn thành chuyến không có DO nào -> 422 TRIP_EMPTY', rEmpty.s === 422 && rEmpty.j?.error?.code === 'TRIP_EMPTY', err(rEmpty))
} finally {
  await cleanup()
  const left = (await restAll('Warehouse', `select=id&code=like.${T}*`)).length
    + (await restAll('Material', `select=id&material_code=like.${T}*`)).length
  console.log(`Dọn tag ${T}: còn sót = ${left}`)
}
finish()
