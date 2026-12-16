// R2-2 — Kiểm lại commit 7cfdc370 (OUT-11: hạn mức từng phần của dòng chia phần %Date ở cửa quét).
// Nghi vấn lớp C8 (kiểm rồi mới ghi, không khoá):
//   Dòng đặt 20 thùng, chia phần: 10 × ≥ 90% + 10 × FEFO.
//   Hai lượt quét ĐỒNG THỜI (Promise.all) 2 pallet ~50% (mỗi pallet 10 thùng): cả hai đọc `splitAllowanceOf` trước khi
//   ai kịp ghi `OutboundScanEntry` ⇒ cả hai thấy splitAllow=10 ⇒ cả hai qua `claimItemQuota(10, 20)` ⇒ quét đủ 20/20
//   bằng hàng 50%, lách hoàn toàn phần ≥ 90%.
import { randomUUID } from 'crypto'
import { login, check, finish, FIX, restAll, restWrite, api } from '../lib.mjs'

const TAG = 'GEMR2B'
await login()
const now = () => new Date().toISOString()
const vnDay = (offset = 0) => new Date(Date.now() + 7 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10)
const today = vnDay(0)

async function clean() {
  for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)) {
    await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${g.id}`).catch(() => {})
    for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
      for (const it of await restAll('OutboundItem', `select=id&do_id=eq.${d.id}`))
        await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${it.id}`).catch(() => {})
      await restWrite('OutboundItem', 'DELETE', `do_id=eq.${d.id}`).catch(() => {})
      await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
    }
    await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
  }
  await restWrite('InventoryEntry', 'DELETE', `pallet_code=like.${TAG}*`).catch(() => {})
}
await clean()

const wh = FIX.WH_QR
const gid = randomUUID(), did = randomUUID(), itemId = randomUUID()
const e1 = randomUUID(), e2 = randomUUID(), e3 = randomUUID()

try {
  // Tìm mã hàng QR có shelf_life_days >= 100 và không phải non-stock
  const mats = await restAll('Material', 'select=id,material_code,category,shelf_life_days,no_qr_tracking,is_non_stock,units_per_carton,entry_unit&shelf_life_days=gte.100&limit=300')
  const m = mats.find(x => !x.no_qr_tracking && !x.is_non_stock && Number(x.shelf_life_days) >= 100)
  const locs = await restAll('Location', `select=id,location_code&warehouse_id=eq.${wh.id}&is_active=is.true&order=location_code&limit=5`)
  const loc = locs[0]
  check('Dựng: có mã QR có HSD >= 100 ngày và vị trí kho QR', !!(m && loc), `${m?.material_code} (SL=${m?.shelf_life_days}d)`)

  const sl = Number(m.shelf_life_days)
  const prod50 = vnDay(-Math.floor(sl * 0.5)) // ~50% hạn còn lại (KHÔNG đạt ≥ 90%, chỉ đạt FEFO)
  const unitMult = (m.entry_unit && Number(m.units_per_carton) > 0) ? Number(m.units_per_carton) : 1
  const q10 = 10 * unitMult // 10 thùng theo đơn vị gốc (base)
  const q20 = 20 * unitMult

  await restWrite('GroupDeliveryOrder', 'POST', '', [{
    id: gid, group_code: `${TAG}-01`, warehouse_id: wh.id, warehouse_type: m.category ?? null,
    status: 'IN_PROGRESS', planned_date: today, delivery_date: today,
    started_at: now(), license_plate: '29C99201', updated_at: now(),
  }])
  await restWrite('OutboundDelivery', 'POST', '', [{ id: did, gdo_id: gid, delivery_code: `${TAG}-DO1`, updated_at: now() }])
  await restWrite('OutboundItem', 'POST', '', [{
    id: itemId, do_id: did, material_id: m.id, material_code_raw: m.material_code,
    cartons_ordered: q20, cartons_scanned: 0, status: 'PENDING',
    date_rule: {
      kind: 'SPLIT',
      parts: [
        { qty_base: q10, kind: 'MIN_PCT', value: 90 },
        { qty_base: q10, kind: 'FEFO' },
      ],
    },
    updated_at: now(),
  }])

  const mkPal = (id, code) => ({
    id, pallet_code: code, material_id: m.id, location_id: loc.id, warehouse_id: wh.id, status: 'IN_STOCK',
    cartons_imported: q10, cartons_remaining: q10, cartons_reserved: 0,
    import_date: today, production_date: prod50, updated_at: now(),
  })
  const p1 = `${TAG}-P1`, p2 = `${TAG}-P2`, p3 = `${TAG}-P3`
  await restWrite('InventoryEntry', 'POST', '', [mkPal(e1, p1), mkPal(e2, p2), mkPal(e3, p3)])

  // Bắn 2 lượt quét ĐỒNG THỜI 2 pallet ~50% (mỗi pallet q10) — hạn mức FEFO chỉ cho tối đa q10!
  const scanReq = (qr) => api(`/wms/outbound/${gid}/items/${itemId}/scan`, 'POST', {
    qr_code: qr,
    rotation_override_reason: 'OTHER:test',
  })
  const [r1, r2] = await Promise.all([scanReq(p1), scanReq(p2)])

  // Đọc lại DB làm chuẩn
  const dbItem = (await restAll('OutboundItem', `select=cartons_ordered,cartons_scanned,status&id=eq.${itemId}`))[0]
  const dbScans = await restAll('OutboundScanEntry', `select=id,pallet_code,cartons_scanned&item_id=eq.${itemId}`)
  const totalScanned = dbScans.reduce((s, x) => s + Number(x.cartons_scanned), 0)

  console.log(`  [MEASURE RACE] r1=${r1.s} (${r1.j?.error?.code ?? 'OK'}) · r2=${r2.s} (${r2.j?.error?.code ?? 'OK'})`)
  console.log(`  [MEASURE DB]   item.cartons_scanned=${dbItem?.cartons_scanned}/${q20} (limit FEFO=${q10}) · scans=${dbScans.length} total=${totalScanned}`)

  check('[1] Hai người quét cùng lúc hai pallet 50 %: chỉ một lượt được, không lấp phần ≥ 90 %',
    [r1.s, r2.s].sort().join() === '200,400' && totalScanned === q10 && Number(dbItem?.cartons_scanned) === q10,
    `r1=${r1.s} r2=${r2.s} totalScanned=${totalScanned} vs FEFO_limit=${q10}`)

  // Kiểm thêm: nếu chỉ có 1 lượt quét đã xong (hoặc đã vượt), quét tuần tự pallet thứ 3 phải bị chặn
  const r3 = await scanReq(p3)
  console.log(`  [MEASURE SEQ]  r3=${r3.s} code=${r3.j?.error?.code ?? r3.j?.error?.message}`)
  check('[2] Quét tuần tự pallet thứ 3 bị chặn (400)', r3.s === 400, `http=${r3.s} ${r3.j?.error?.code ?? r3.j?.error?.message}`)
} finally {
  await clean()
  const left = (await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}*`)).length
    + (await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}*`)).length
  console.log(`  [CLEANUP] ${TAG} còn sót = ${left}`)
}
finish('R2-SPLIT-RACE')
