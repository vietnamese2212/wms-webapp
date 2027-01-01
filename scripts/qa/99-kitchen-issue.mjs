// PHIẾU NGẮN CỦA KHO CHẾ BIẾN (01/01/2027): xuất tiêu hao / trả về kho chính chỉ khai mã + lượng + lý do, và hàng trả về phải NHẬN ĐƯỢC ở kho chính.
// C230: cửa nhận chuyển kho chép tay luật "trong khuôn viên" một chiều (cha → phụ) ⇒ kho chính bị đòi biển số, SĐT lái xe, giờ xe của chuyến không có xe.
// Tự dựng kho, mã, khách, tồn theo thẻ QA99 rồi dọn. Chạy: node scripts/localdb/qa.mjs 99-kitchen-issue.mjs
import { login, api, check, finish, restAll, restWrite, cleanupTmsOrdersFor } from './lib.mjs'

const T = 'QA99', ts = () => new Date().toISOString(), today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const [M1, M2, M3] = ['M1', 'M2', 'M3'].map(x => `${T}_${x}`)
// InventoryEntry.warehouse_id là uuid ⇒ id kho cố định dạng uuid, lượt chết giữa chừng vẫn dọn được
const [WP, WK, WX] = [1, 2, 3].map(n => `99990000-0000-4000-8000-00000000000${n}`)
const WHS = `warehouse_id=in.(${WP},${WK},${WX})`

async function cleanup() {
  const gs = await restAll('GroupDeliveryOrder', `select=id,group_code&${WHS}`)
  if (gs.length) await cleanupTmsOrdersFor(gs.map(g => g.group_code), gs.map(g => g.id))
  await restWrite('ProductionImport', 'DELETE', WHS)
  for (const g of gs) {
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
      for (const i of await restAll('OutboundItem', `select=id&do_id=eq.${d.id}`)) await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${i.id}`)
      await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`)
    }
    await restWrite('OutboundDelivery', 'DELETE', `gdo_id=eq.${g.id}`); await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`)
  }
  await restWrite('InventoryEntry', 'DELETE', WHS)
  await restWrite('Customer', 'DELETE', `ship_to_code=like.${T}*`)
  await restWrite('Material', 'DELETE', `id=in.(${M1},${M2},${M3})`)
  await restWrite('Warehouse', 'DELETE', `id=in.(${WK},${WX})`); await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}
const left = async code => (await restAll('InventoryEntry', `select=cartons_remaining&warehouse_id=eq.${WK}&material_id=eq.${code}`)).reduce((s, e) => s + Number(e.cartons_remaining), 0)
const body = (kind, items, o = {}) => ({ kitchen_issue: kind, reason: 'đổ vỡ', warehouse_id: WK, delivery_date: today, qty_semantics: 'base', items: items.map(([material_code, cartons_ordered]) => ({ material_code, cartons_ordered })), ...o })
const create = (...a) => api('/wms/outbound', 'POST', body(...a)), quick = (...a) => api('/wms/outbound/quick-export', 'POST', body(...a))
const msg = r => `${r.s} ${r.j?.error?.code ?? ''} ${r.j?.error?.message ?? ''}`

await login(); await cleanup()
try {
  const W = (id, parent) => ({ id, code: `${T}W${id.slice(-1)}`, name: `Kho thử ${T} ${id.slice(-1)}`, warehouse_type: 'CENTRAL', inventory_mode: 'QTY', parent_warehouse_id: parent, updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, [W(WP, null), W(WX, null)]); await restWrite('Warehouse', 'POST', null, W(WK, WP))
  const M = (id, category) => ({ id, material_code: id, material_description: `Mã thử ${id}`, short_name: id, base_unit: 'KG', category, updated_at: ts() })
  await restWrite('Material', 'POST', null, [M(M1, 'RM01'), M(M2, 'RM01'), M(M3, 'PK01')])
  await restWrite('InventoryEntry', 'POST', null, [M1, M2, M3].map(m => ({ id: `${T}_E_${m}`, pallet_code: m, material_id: m, cartons_imported: 100, cartons_remaining: 100, status: 'IN_STOCK', warehouse_id: WK, import_date: today, created_at: ts(), updated_at: ts() })))

  const r0 = await create('RETURN', [[M1, 5]])
  check('[1] Kho chính chưa có Ship-to nhận ⇒ phiếu trả về bị chặn, câu báo chỉ đúng chỗ khai; không tạo chuyến', r0.s === 422 && /Ship-to nhận/.test(r0.j?.error?.message ?? '') && !(await restAll('GroupDeliveryOrder', `select=id&warehouse_id=eq.${WK}`)).length, msg(r0))
  await restWrite('Customer', 'POST', null, { id: `${T}_C`, ship_to_code: `${T}SHIP`, name: 'Kho chính thử', warehouse_id: WP, is_active: true, updated_at: ts() })

  const bad = [await create('XYZ', [[M1, 1]]), await create('CONSUME', [[M1, 1]], { warehouse_id: WX }), await create('CONSUME', [[M1, 1], [M3, 1]]), await quick('CONSUME', [[M1, 101]])]
  check('[2] Loại phiếu lạ ⇒ 400; kho thường ⇒ 422; mã của hai loại kho ⇒ 422; xuất luôn quá tồn ⇒ 400; không ghi gì', bad.map(b => b.s).join() === '400,422,422,400' && !(await restAll('GroupDeliveryOrder', `select=id&${WHS}`)).length && await left(M1) === 100, bad.map(msg).join(' | '))

  const c1 = await create('CONSUME', [[M1, 3], [M2, 2]]), g1 = c1.j?.data?.id
  const d1 = g1 ? (await restAll('OutboundDelivery', `select=delivery_code,distributor_name&gdo_id=eq.${g1}`))[0] : null
  check('[3] Tạo phiếu tiêu hao chỉ với mã + lượng + lý do ⇒ có chuyến chờ xuất, số phiếu TH tự sinh, ghi đúng lý do, tồn chưa trừ',
    [200, 201].includes(c1.s) && /^TH\d{6}-[0-9A-F]{6}$/.test(d1?.delivery_code ?? '') && /Xuất tiêu hao · đổ vỡ/.test(d1?.distributor_name ?? '') && await left(M1) === 100, `${msg(c1)} ${JSON.stringify(d1)}`)

  const q1 = await quick('CONSUME', [[M1, 10.5]]), qOrders = q1.j?.data?.id ? await restAll('TmsOrder', `select=id&transfer_gdo_id=eq.${q1.j.data.id}`) : [1]
  check('[4] Tiêu hao + Xuất luôn ⇒ trừ đúng tồn, không sinh lệnh chuyển kho', [200, 201].includes(q1.s) && await left(M1) === 89.5 && !qOrders.length, `${msg(q1)} còn ${await left(M1)}`)

  const q2 = await quick('RETURN', [[M1, 20], [M2, 7]]), g2 = q2.j?.data?.id, o2 = g2 ? (await restAll('TmsOrder', `select=id,destination_warehouse_id&transfer_gdo_id=eq.${g2}`))[0] : null
  check('[5] Trả về + Xuất luôn ⇒ trừ đúng tồn, có lệnh chuyển kho tới đúng kho chính', [200, 201].includes(q2.s) && await left(M1) === 69.5 && await left(M2) === 93 && o2?.destination_warehouse_id === WP, `${msg(q2)} ${JSON.stringify(o2)}`)
  const rc = o2 ? await api(`/tms/orders/${o2.id}/confirm-receipt`, 'POST', {}) : { s: 0 }
  const imps = await restAll('ProductionImport', `select=material_id,planned_cartons,warehouse_id&from_gdo_id=eq.${g2}`)
  check('[6] Kho chính bấm Nhận hàng ⇒ nhận được ngay, không đòi biển số / SĐT / giờ xe; phiếu nhập đủ mã đủ lượng',
    rc.s === 200 && imps.length === 2 && imps.every(i => i.warehouse_id === WP) && imps.map(i => Number(i.planned_cartons)).sort((a, b) => a - b).join() === '7,20', `${msg(rc)} ${JSON.stringify(imps)}`)

  const many = await Promise.all(Array.from({ length: 12 }, () => quick('CONSUME', [[M2, 10]])))
  const okN = many.filter(r => [200, 201].includes(r.s)).length
  check('[7] 12 người cùng xuất luôn 10 trên tồn 93 ⇒ tồn không âm, trừ đúng số phiếu thành công, không lỗi hệ thống', okN <= 9 && await left(M2) === 93 - okN * 10 && many.every(r => r.s < 500), `xong ${okN}, còn ${await left(M2)} · ${many.map(r => r.s)}`)
} finally { await cleanup() }
finish('99-kitchen-issue')
