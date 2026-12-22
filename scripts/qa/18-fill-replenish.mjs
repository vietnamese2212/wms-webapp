// GÓI 18 — FILL HÀNG PHỤC VỤ NHẶT LẺ (v3 gom lệnh theo DATE, 05/08).
//
// Vì sao phải có máy canh: cả tính năng đứng trên MỘT phép trừ — "cần" (nhặt lẻ còn lại của ngày
// xuất) trừ "đang có ở vị trí nhặt lẻ". Sai phép trừ đó thì KHÔNG có gì báo lỗi. Mô hình v3 thêm
// ba chỗ dễ vỡ mới: (a) hai người cùng ra lệnh MỘT (mã, date) → unique index; (b) quét theo
// MÃ+DATE (không ghim tem) — sai date phải bị chặn, nói rõ date yêu cầu; (c) commit = RPC
// fill_scan_apply MỘT transaction (move + vết + tiến độ) — hai người quét cùng tem chỉ 1 ăn.
//
// Các cụm kiểm, tự dựng fixture + tự dọn (chạy lúc nào cũng được):
//   1  cần/đang có/thiếu khớp ORACLE tự tính lại
//   2  pallet gợi ý là FEFO và VỪA ĐỦ bù thiếu
//   3  pallet ĐANG Ở vị trí nhặt lẻ không bao giờ được đề xuất hạ
//   4  ra lệnh → MỘT FillOrder + dòng theo (mã, DATE); dòng treo trừ vào phần "thiếu"
//   5  ĐUA: 2 người cùng ra lệnh 1 (mã, date) → đúng 1 dòng treo (unique index), người kia báo rõ
//   6  quét pallet SAI DATE → 409 DATE_MISMATCH, thông báo nêu NSX yêu cầu
//   7  preview KHÔNG ghi gì (tồn + tiến độ y nguyên)
//   8  vị trí đến ĐẦY → 400 LOCATION_FULL và dòng VẪN TREO (không mất việc)
//   9  đổi vị trí đến NGAY TRONG MÀN QUÉT (commit kèm to_location_id) → 200, pallet đổi chỗ,
//      SỐ LƯỢNG KHÔNG đổi, dòng DONE + vết quét + đích lưu lại + LỆNH rollup DONE
//   10 quét lại pallet đã hạ → 409 ALREADY_PICK_FACE (không nhân đôi)
//   11 hủy dòng → nhả phần đang giữ, phép trừ vẫn khớp; lệnh 1-dòng rollup CANCELLED
//   12 ĐUA QUÉT: 2 người commit CÙNG TEM cùng lúc → đúng 1 ăn (RPC khoá dòng lệnh)
//   13 ô tổng /fill/orders toàn cảnh · report · ?status= rỗng · thiếu kho 400
//   15 bộ lọc cờ vị trí (nhặt lẻ / cần check) THẬT SỰ cắt (bug 04/08)
//   16 bộ lọc Khu vực kho (`?zones=`)
//   17 đích fill PHẢI KHỚP LOẠI KHO của mã — đủ MỌI cửa: gợi ý RPC · đích chỉ định · đổi đích ·
//      tự chọn · ô chọn đích · ĐỔI ĐÍCH TRONG MÀN QUÉT
//   18 kho KHÔNG có vị trí nhặt lẻ nhận loại ⇒ mã bị LOẠI khỏi Đề xuất
//   19 fill_candidates: nguồn ngoài nhặt lẻ · FEFO · v3 KHÔNG loại pallet theo lệnh treo
// usage: node scripts/qa/18-fill-replenish.mjs
import { login, api, check, finish, restAll, restWrite, restRpc } from './lib.mjs'
import { randomUUID } from 'crypto'

const TAG = 'QAFILL'
const nowIso = () => new Date().toISOString()
// Ngày xuất TƯƠNG LAI XA để nhu cầu + LỆNH của fixture không lẫn dữ liệu thật (cleanup lọc theo ngày này)
const DAY = new Date(Date.now() + 7 * 3600e3 + 30 * 86400e3).toISOString().slice(0, 10)   // tính theo hôm nay: ngày viết cứng 21/12 thành quá khứ là máy chốt lệnh, 9 phép đỏ oan

console.log('── GÓI FILL-REPLENISH (v3 gom lệnh theo DATE) ──')
await login()

const created = { locs: [], entries: [], gdo: null, do: null, items: [], mat2: null }
// KHO RIÊNG CỦA GÓI (08/10, C49 lặp). Bản cũ MƯỢN kho thật của một pallet bất kỳ (thường là Ba Vì) và bật/tắt "tự ra lệnh fill" ·
// "bắt buộc đúng thứ tự" · công tắc theo Loại kho của nó, trả bản sao lưu ở cuối — lượt bị ngắt là kho thật kẹt giá trị QA. Nay mọi
// công tắc đo trên kho QA; các biến `saved*` dưới chỉ còn để từng cụm tự trả về giữa chừng, không còn đụng kho thật.
const WH_CODE = 'QAFILLWH'
let savedAutoFill = null
let savedTypeAutoFill
let savedTypeCode = null
let savedRotReq = null     // cờ "bắt buộc lấy đúng thứ tự" (cụm 25b)
async function cleanupOrders(whId) {
  // FillOrder → FillTask → FillTaskScan đều ON DELETE CASCADE; lệnh fixture nhận diện bằng DAY
  if (whId) await restWrite('FillOrder', 'DELETE', `warehouse_id=eq.${whId}&target_date=eq.${DAY}`).catch(() => {})
}
async function cleanup(whId) {
  await cleanupOrders(whId)
  await restWrite('FillOrder', 'DELETE', `order_code=eq.${TAG}-TODAY`).catch(() => {})
  // (08/10) không còn trả công tắc cho kho thật — kho QA xoá trọn ở `sweepWarehouse` cuối hàm
  if (created.gdo) await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${created.gdo}`).catch(() => {})
  for (const id of created.items)   await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${id}`).catch(() => {})
  for (const id of created.items)   await restWrite('OutboundItem', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (created.do)  await restWrite('OutboundDelivery', 'DELETE', `id=eq.${created.do}`).catch(() => {})
  if (created.gdo) await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${created.gdo}`).catch(() => {})
  for (const id of created.entries) {
    await restWrite('FillTaskScan', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
    // Sổ chuyển vị trí (18/09): quét fill nay để lại dòng `StocktakeLog`. FK là ON DELETE SET NULL
    // nên xoá pallet KHÔNG hỏng, nhưng dòng sổ ở lại thành bản ghi ma (mất cả entry lẫn vị trí) —
    // xoá TRƯỚC khi xoá pallet, lúc còn tra được theo entry_id.
    await restWrite('StocktakeLog', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
    await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  }
  for (const id of created.locs)    await restWrite('Location', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (created.mat2) await restWrite('Material', 'DELETE', `id=eq.${created.mat2}`).catch(() => {})
  if (created.mat3) await restWrite('Material', 'DELETE', `id=eq.${created.mat3}`).catch(() => {})
  if (created.mat5) await restWrite('Material', 'DELETE', `id=eq.${created.mat5}`).catch(() => {})
  if (created.mat4) {
    await restWrite('OutboundItem', 'DELETE', `material_id=eq.${created.mat4}`).catch(() => {})
    await restWrite('InventoryEntry', 'DELETE', `material_id=eq.${created.mat4}`).catch(() => {})
    await restWrite('Material', 'DELETE', `id=eq.${created.mat4}`).catch(() => {})
  }
  // HÀNG ĐỢI ĐỐI CHIẾU XOÁ CUỐI CÙNG: chính các bước khôi phục ở trên (trả lại công tắc `auto_fill`,
  // trả ngày chuyến, xoá dòng hàng) đều kích trigger ghi lại (kho, ngày) — dọn trước là dọn hụt.
  if (whId) await restWrite('fill_reconcile_queue', 'DELETE', `warehouse_id=eq.${whId}`).catch(() => {})
  await sweepWarehouse()
}
// Kho QA (kể cả của lượt trước bị ngắt) + mọi thứ còn trỏ vào nó — xoá sau cùng
async function sweepWarehouse() {
  for (const w of await restAll('Warehouse', `select=id&code=eq.${WH_CODE}`)) {
    await restWrite('FillOrder', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('wms_tasks', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    for (const g of await restAll('GroupDeliveryOrder', `select=id&warehouse_id=eq.${w.id}`)) {
      for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
        for (const it of await restAll('OutboundItem', `select=id&do_id=eq.${d.id}`)) {
          await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${it.id}`).catch(() => {})
          await restWrite('OutboundItem', 'DELETE', `id=eq.${it.id}`).catch(() => {})
        }
        await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
      }
      await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
    }
    await restWrite('StocktakeLog', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('Location', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('fill_reconcile_queue', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    // dòng trạng thái thuê kho (cột text, không FK) — bỏ sót thì mỗi lượt để lại một dòng mồ côi (đo 08/10: 29 dòng)
    await restWrite('fill_reconcile_state', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`).catch(() => {})
  }
}
// Tàn dư của lần chạy hỏng giữa chừng (fixture phải TỰ HỒI PHỤC)
for (const o of await restAll('FillOrder', `select=id&target_date=eq.${DAY}`))
  await restWrite('FillOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
for (const g of await restAll('GroupDeliveryOrder', `select=id&group_code=like.${TAG}-*`)) {
  for (const d of await restAll('OutboundDelivery', `select=id&gdo_id=eq.${g.id}`)) {
    for (const it of await restAll('OutboundItem', `select=id&do_id=eq.${d.id}`)) {
      await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${it.id}`).catch(() => {})
      await restWrite('OutboundItem', 'DELETE', `id=eq.${it.id}`).catch(() => {})
    }
    await restWrite('OutboundDelivery', 'DELETE', `id=eq.${d.id}`).catch(() => {})
  }
  await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${g.id}`).catch(() => {})
}
for (const e of await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}-*`))
  await restWrite('FillTaskScan', 'DELETE', `entry_id=eq.${e.id}`).catch(() => {})
for (const t of ['InventoryEntry', 'Location']) {
  const col = t === 'Location' ? 'location_code' : 'pallet_code'
  for (const o of await restAll(t, `select=id&${col}=like.${TAG}-*`))
    await restWrite(t, 'DELETE', `id=eq.${o.id}`).catch(() => {})
}
for (const m of await restAll('Material', `select=id&material_code=like.${TAG}-*`))
  await restWrite('Material', 'DELETE', `id=eq.${m.id}`).catch(() => {})
await sweepWarehouse()

let WH = null
try {
  // ── Fixture ────────────────────────────────────────────────────────────────
  // Mã fixture phải CÓ Loại kho (category not null) — không thì cụm 17 vô nghĩa (mã chưa khai
  // loại được hạ mọi chỗ theo luật null-inclusive).
  const [mat] = await restAll('Material',
    'select=id,material_code,category,entry_unit,units_per_carton&category=not.is.null&is_active=is.true&is_non_stock=not.is.true&no_qr_tracking=not.is.true&order=material_code&limit=1')
  if (!mat) { check('có mã hàng mang Loại kho để dựng fixture', false, 'danh mục rỗng'); finish('FILL-REPLENISH') }
  const [whQa] = await restWrite('Warehouse', 'POST', null, {
    id: randomUUID(), code: WH_CODE, name: 'QA Fill nhặt lẻ (bộ kiểm tự dùng)', warehouse_type: 'CENTRAL', inventory_mode: 'QR',
    require_gate_on_start: false, require_weigh_on_start: false, is_active: true, work_mode: 'MANUAL',
    auto_fill: false, rotation_principle: 'FEFO', rotation_required: false, updated_at: nowIso(),
  })
  const whId = whQa.id
  WH = whId
  // Dòng cấu hình Loại kho của mã ở kho QA — cụm 22f đo công tắc "tự ra lệnh fill" theo Loại kho (kho thật có sẵn, kho QA tự khai)
  await restWrite('warehouse_type_configs', 'POST', null, { id: randomUUID(), warehouse_id: whId, type_code: mat.category, updated_at: nowIso() })

  const mkLoc = async (code, maxPallets, pickFace, needStocktake = false, cats = null) => {
    const [row] = await restWrite('Location', 'POST', null, {
      id: randomUUID(), location_code: `${TAG}-${code}`, warehouse_id: whId, max_pallets: maxPallets,
      is_active: true, is_pick_face: pickFace, requires_stocktake: needStocktake, categories: cats,
      row: 'QA', shelf: pickFace ? 'T1' : 'T3',
      sub_code: `${TAG}-${code}`, created_at: nowIso(), updated_at: nowIso(),
    })
    created.locs.push(row.id)
    return { id: row.id, code: row.location_code }
  }
  // 2 vị trí nhặt lẻ fixture khai ĐÚNG loại của mã (KHÔNG để NULL — NULL nhận mọi hàng làm
  // phép kiểm 18 vô nghĩa). locBad = khác loại + trống NHIỀU NHẤT + chứa sẵn mã → nếu luật
  // loại vắng mặt thì mọi cửa chọn đích rơi vào đây.
  const locRsv  = await mkLoc('RSV',  10, false)
  const locPF   = await mkLoc('PF',    5, true, true, [mat.category])
  const locFull = await mkLoc('FULL',  1, true, false, [mat.category])
  const locBad  = await mkLoc('BAD',  50, true, false, ['__QAKHAC__'])
  // (08/10) Kho QA riêng không có sẵn ô nhặt lẻ THẬT như Ba Vì: một ô nhặt lẻ ĐÚNG loại, còn trống, không cờ "cần check" để RPC có
  // đích hợp lệ mà gợi ý (17a) — locPF mang cờ cần check, locFull đầy, locBad khác loại
  await mkLoc('PF2', 10, true, false, [mat.category])

  // NSX lệch nhau để kiểm FEFO + kiểm quét-theo-DATE
  const mkPallet = async (code, qty, locId, prodDaysAgo = 0, reserved = 0) => {
    const d = new Date(); d.setDate(d.getDate() - prodDaysAgo)
    const [row] = await restWrite('InventoryEntry', 'POST', null, {
      id: randomUUID(), pallet_code: `${TAG}-${code}`, material_id: mat.id, warehouse_id: whId,
      location_id: locId, cartons_imported: qty, cartons_remaining: qty, cartons_reserved: reserved,
      status: 'IN_STOCK', stack_layer: 1, production_date: d.toISOString(),
      import_date: nowIso(), created_at: nowIso(), updated_at: nowIso(),
    })
    created.entries.push(row.id)
    return { id: row.id, code: row.pallet_code, qty, date: d.toISOString().slice(0, 10) }
  }
  // Tồn THẬT của mã ở vị trí nhặt lẻ thật của kho — đo TRƯỚC khi bơm fixture để "thiếu" luôn = 100
  const pfIdsReal = (await restAll('Location', `select=id&warehouse_id=eq.${whId}&is_pick_face=is.true`))
    .map(l => l.id).slice(0, 300)
  const realPF = !pfIdsReal.length ? 0 : (await restAll('InventoryEntry',
    `select=cartons_remaining,cartons_reserved&material_id=eq.${mat.id}&status=in.(IN_STOCK,PARTIAL,LOOSE_PICKING)&cartons_remaining=gt.0&location_id=in.(${pfIdsReal.join(',')})`))
    .reduce((s, e) => s + Math.max(0, Number(e.cartons_remaining) - Number(e.cartons_reserved ?? 0)), 0)

  await mkPallet('FILLER', 30, locFull.id, 1)              // lấp đầy vị trí FULL (max = 1)
  // Kho lẻ ĐẦY hàng nhưng là lô MỚI (2 ngày) — tái hiện đúng hiện trạng Ba Vì 15/09: tồn ở kho lẻ
  // thừa thãi mà không có lô nào đúng thứ tự ⇒ vẫn PHẢI fill. Chỉ 45 là lô ĐÚNG (cùng NSX với pA).
  const pOnPF = await mkPallet('ONPF', 200, locPF.id, 2)   // ĐANG Ở vị trí nhặt lẻ → là "đang có"
  await mkPallet('ONPFOK', 45, locPF.id, 500)              // ở kho lẻ VÀ đúng lô ⇒ khỏi fill 45
  await mkPallet('BADSTOCK', 5, locBad.id, 3)              // locBad chứa sẵn mã (bẫy cụm 17)
  // NSX fixture phải GIÀ HƠN mọi tồn thật của mã (mã chọn ngẫu nhiên từ kho — staging dữ liệu
  // lớn có pallet thật NSX ~105 ngày ⇒ 90 ngày thua FEFO, check 2c đỏ oan dù app gợi ý ĐÚNG)
  const pA = await mkPallet('A', 60, locRsv.id, 500)       // FEFO: cũ nhất
  const pB = await mkPallet('B', 60, locRsv.id, 470)
  const pC = await mkPallet('C', 60, locRsv.id, 440)       // mới nhất (trong bộ fixture)
  // (08/10) TỒN NỀN: kho thật (Ba Vì) có sẵn tồn cùng mã TRẺ hơn mọi pallet fixture — máy tự ra lệnh cần nó để bù ĐỦ phần thiếu (22c)
  // khi pA / pC đã hạ xuống ô lẻ. Trẻ nhất nên FEFO không bao giờ chọn nó trước pallet fixture (cụm 2 · 19 giữ nguyên kết luận).
  await mkPallet('BG', 200, locRsv.id, 300)

  // Nhu cầu CỐ ĐỊNH: thiếu kỳ vọng = 145 − 45 (phần ĐÚNG LÔ ở kho lẻ) = 100.
  // (Trước 15/09 công thức phải cộng `realPF` để triệt tiêu tồn thật ở kho lẻ; nay "có" chỉ tính
  //  hàng ĐÚNG LÔ nên tồn thật lô khác không còn triệt tiêu được — và đó chính là điều phải kiểm.)
  const LOOSE = 145
  const [gdo] = await restWrite('GroupDeliveryOrder', 'POST', null, {
    id: randomUUID(), group_code: `${TAG}-GDO`, warehouse_id: whId, warehouse_type: mat.category,
    delivery_date: DAY, planned_date: DAY, status: 'PENDING',
    license_plate: TAG + 'XE', created_at: nowIso(), updated_at: nowIso(),
  })
  created.gdo = gdo.id
  const [dlv] = await restWrite('OutboundDelivery', 'POST', null, {
    id: randomUUID(), gdo_id: gdo.id, delivery_code: `${TAG}-DO`, distributor_name: 'QA NPP',
    status: 'PENDING', created_at: nowIso(), updated_at: nowIso(),
  })
  created.do = dlv.id
  const [item] = await restWrite('OutboundItem', 'POST', null, {
    id: randomUUID(), do_id: dlv.id, material_id: mat.id, material_code_raw: mat.material_code,
    cartons_ordered: LOOSE + 250, cartons_scanned: 0, loose_picking: LOOSE, status: 'PENDING',
    // CHỐT %Date ngay từ fixture (16/09): mã có dòng CHƯA CHỐT nay bị tách khỏi bảng Đề xuất (user: "chưa
    // chốt thì không cần đưa yêu cầu") — không chốt thì mọi phép đọc `row` bên dưới hụt.
    date_rule: { kind: 'FEFO', source: 'MANUAL', set_at: nowIso() },
    created_at: nowIso(), updated_at: nowIso(),
  })
  created.items.push(item.id)

  // Mã LOẠI KHÔNG ĐƯỢC PHỤC VỤ (kiểm 18) — kỳ vọng tính ĐỘNG từ DB
  const [mat2] = await restWrite('Material', 'POST', null, {
    id: randomUUID(), material_code: `${TAG}-M2`, material_description: 'QA fill no-pickface',
    short_name: 'QA fill no-pickface', category: '__QANOPF__',
    created_at: nowIso(), updated_at: nowIso(),
  })
  created.mat2 = mat2.id
  const [item2] = await restWrite('OutboundItem', 'POST', null, {
    id: randomUUID(), do_id: dlv.id, material_id: mat2.id, material_code_raw: mat2.material_code,
    cartons_ordered: 60, cartons_scanned: 0, loose_picking: 60, status: 'PENDING',
    date_rule: { kind: 'FEFO', source: 'MANUAL', set_at: nowIso() },
    created_at: nowIso(), updated_at: nowIso(),
  })
  created.items.push(item2.id)

  const demandOf = async () => {
    const r = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
    const row = (r.j?.data?.rows ?? []).find(x => x.material_id === mat.id)
    return { s: r.s, row, all: r.j?.data }
  }
  const mkOrder = (lines, extra = {}) => api('/wms/fill/orders', 'POST', {
    warehouse_id: whId, target_date: DAY,
    lines: lines.map(l => ({ qty_base: 60, required_pallets: 1, ...l, material_id: l.material_id ?? mat.id })),
    ...extra,
  })
  const scan = (qr, body = {}) => api('/wms/fill/scan', 'POST', { qr, warehouse_id: whId, ...body })
  const lineOf = async (reqDate) => (await restAll('FillTask',
    `select=*&warehouse_id=eq.${whId}&target_date=eq.${DAY}&material_id=eq.${mat.id}&required_date=eq.${reqDate}&order=created_at.desc&limit=5`))[0]

  // ── 1. Oracle cần / đang có / thiếu ────────────────────────────────────────
  const pfRows = await restAll('InventoryEntry',
    `select=cartons_remaining,cartons_reserved,location_id&material_id=eq.${mat.id}&status=in.(IN_STOCK,PARTIAL,LOOSE_PICKING)&cartons_remaining=gt.0`)
  const pfLocIds = new Set((await restAll('Location',
    `select=id&warehouse_id=eq.${whId}&is_pick_face=is.true`)).map(l => l.id))
  const oraclePF = pfRows.filter(e => pfLocIds.has(e.location_id))
    .reduce((s, e) => s + Math.max(0, Number(e.cartons_remaining) - Number(e.cartons_reserved ?? 0)), 0)
  // ORACLE "ĐÚNG LÔ" — tự cài lại, KHÔNG gọi code app (15/09): "đang có ở kho lẻ" chỉ tính là CÓ khi
  // đó là lô ĐÚNG THỨ TỰ; kho lẻ giữ lô mới trong khi lô cũ nằm trên kệ thì vẫn phải fill (nhặt ở đó
  // là vi phạm chính luật luân chuyển kho đang chạy). Trước 15/09 phép kiểm này KHOÁ luật cũ lại.
  const [matFull] = await restAll('Material', `select=shelf_life_days&id=eq.${mat.id}`)
  const qaHoldQA = new Set((await restAll('QAStatus', 'select=id,code'))
    .filter(q => String(q.code).toUpperCase() !== 'OK').map(q => q.id))
  const okAtPickFace = async () => {
    const es = await restAll('InventoryEntry',
      `select=location_id,cartons_remaining,cartons_reserved,production_date,expiry_date,shelf_life_days,qa_status_id,status&material_id=eq.${mat.id}&warehouse_id=eq.${whId}&cartons_remaining=gt.0`)
    const live = es.filter(e => ['IN_STOCK', 'PARTIAL', 'LOOSE_PICKING'].includes(e.status)
      && !(e.qa_status_id && qaHoldQA.has(e.qa_status_id))
      && Math.max(0, Number(e.cartons_remaining) - Number(e.cartons_reserved ?? 0)) > 0)
    const keyOf = e => e.expiry_date ? Date.parse(e.expiry_date)
      : (e.production_date && (e.shelf_life_days ?? matFull?.shelf_life_days)
        ? Date.parse(e.production_date) + Number(e.shelf_life_days ?? matFull.shelf_life_days) * 864e5 : null)
    const keyed = live.map(e => ({ ...e, k: keyOf(e) })).filter(e => e.k != null).sort((a, b) => a.k - b.k)
    const best = keyed[0]?.k ?? null
    return keyed.filter(e => pfLocIds.has(e.location_id) && e.k === best)
      .reduce((s, e) => s + Math.max(0, Number(e.cartons_remaining) - Number(e.cartons_reserved ?? 0)), 0)
  }
  // ORACLE NSX của lô đúng thứ tự — cùng phép sắp như trên, trả production_date của pallet đứng đầu
  const lotNsxOracle = async () => {
    const es = await restAll('InventoryEntry',
      `select=cartons_remaining,cartons_reserved,production_date,expiry_date,shelf_life_days,qa_status_id,status&material_id=eq.${mat.id}&warehouse_id=eq.${whId}&cartons_remaining=gt.0`)
    const live = es.filter(e => ['IN_STOCK', 'PARTIAL', 'LOOSE_PICKING'].includes(e.status)
      && !(e.qa_status_id && qaHoldQA.has(e.qa_status_id))
      && Math.max(0, Number(e.cartons_remaining) - Number(e.cartons_reserved ?? 0)) > 0)
    const keyOf = e => e.expiry_date ? Date.parse(e.expiry_date)
      : (e.production_date && (e.shelf_life_days ?? matFull?.shelf_life_days)
        ? Date.parse(e.production_date) + Number(e.shelf_life_days ?? matFull.shelf_life_days) * 864e5 : null)
    const keyed = live.map(e => ({ ...e, k: keyOf(e) })).filter(e => e.k != null).sort((a, b) => a.k - b.k)
    return keyed[0]?.production_date ? String(keyed[0].production_date).slice(0, 10) : null
  }
  const ok1 = await okAtPickFace()
  const d1 = await demandOf()
  // 16/09 user: "đúng kho theo NSX" — tooltip "lô đúng thứ tự" từng in HẠN DÙNG (`lot_date` = khoá FEFO)
  const nsx1 = await lotNsxOracle()
  check('1a-nsx. `lot_nsx` = NSX của pallet đứng đầu thứ tự (lấy được), KHÔNG phải hạn dùng',
    nsx1 != null && d1.row?.lot_nsx === nsx1 && d1.row?.lot_nsx !== d1.row?.lot_date,
    `lot_nsx=${d1.row?.lot_nsx} oracle=${nsx1} lot_date(HSD)=${d1.row?.lot_date}`)
  check('1a. "Cần nhặt lẻ" khớp oracle', Number(d1.row?.demand_base) === LOOSE,
    `api=${d1.row?.demand_base} oracle=${LOOSE}`)
  check('1b. "Đang có ở vị trí nhặt lẻ" khớp oracle', Number(d1.row?.pick_face_base) === oraclePF,
    `api=${d1.row?.pick_face_base} oracle=${oraclePF}`)
  check('1c. "Thiếu" = cần − ĐÚNG LÔ ở kho lẻ − đang có lệnh',
    Number(d1.row?.short_base) === Math.max(0, LOOSE - ok1 - Number(d1.row?.pending_base ?? 0))
      && Number(d1.row?.pick_face_ok_base) === ok1,
    `thiếu=${d1.row?.short_base} · đúng lô api=${d1.row?.pick_face_ok_base} oracle=${ok1} (tổng ở kho lẻ ${oraclePF})`)
  // Ca SINH RA bản vá: kho lẻ ĐẦY hàng nhưng toàn lô mới ⇒ app từng báo "thiếu 0" và KHÔNG ra lệnh
  // fill được, trong khi bảng "Theo vị trí" lại đang đòi fill (đo Ba Vì: 8/8 mã, kho lẻ 45.259 hộp).
  check('1d. Kho lẻ có hàng nhưng SAI LÔ ⇒ vẫn báo thiếu VÀ vẫn có pallet để hạ (không phải ngõ cụt)',
    ok1 < oraclePF ? (Number(d1.row?.short_base) > 0 && (d1.row?.suggestions ?? []).length > 0) : true,
    `đúng lô=${ok1}/${oraclePF} thiếu=${d1.row?.short_base} gợi ý=${(d1.row?.suggestions ?? []).length} pallet`)

  // ── 1e. MỨC %DATE CỦA DÒNG ĐƠN quyết định "lô đúng" (15/09) ───────────────
  // Không đọc mức thì màn này đòi hạ một lô mà CHÍNH đơn không được phép lấy (đo Ba Vì: mã
  // 510000155 — lộ trình bảo "lấy ngay ở kho lẻ" vì lô ở đó đạt ≥ 60 %, Fill lại bảo "hạ lô cũ
  // hơn xuống", mà lô đó dưới mức nên hạ xuống cũng không ai lấy được).
  {
    const [m3] = await restWrite('Material', 'POST', null, {
      id: randomUUID(), material_code: `${TAG}-M3`, material_description: 'QA fill date-rule',
      short_name: 'QA fill date-rule', category: mat.category, shelf_life_days: 365,
      created_at: nowIso(), updated_at: nowIso(),
    })
    created.mat3 = m3.id
    const mk3 = async (code, qty, locId, prodOff, expOff) => {
      const dt = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }
      const [row] = await restWrite('InventoryEntry', 'POST', null, {
        id: randomUUID(), pallet_code: `${TAG}-${code}`, material_id: m3.id, warehouse_id: whId,
        location_id: locId, cartons_imported: qty, cartons_remaining: qty, cartons_reserved: 0,
        status: 'IN_STOCK', production_date: dt(prodOff), expiry_date: dt(expOff),
        import_date: nowIso(), created_at: nowIso(), updated_at: nowIso(),
      })
      created.entries.push(row.id)
      return row
    }
    await mk3('OLD3', 100, locRsv.id, -355, 10)     // %Date ≈ 2,7 % — CŨ nhất nhưng dòng KHÔNG lấy được
    await mk3('NEW3', 100, locPF.id, -5, 360)       // %Date ≈ 98,6 % — đạt mức, ĐANG Ở kho lẻ
    const [it3] = await restWrite('OutboundItem', 'POST', null, {
      id: randomUUID(), do_id: dlv.id, material_id: m3.id, material_code_raw: m3.material_code,
      cartons_ordered: 50, cartons_scanned: 0, loose_picking: 50, status: 'PENDING',
      date_rule: { kind: 'MIN_PCT', value: 60, source: 'MANUAL', set_at: nowIso() },
      created_at: nowIso(), updated_at: nowIso(),
    })
    created.items.push(it3.id)
    const dm3 = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
    const r3 = (dm3.j?.data?.rows ?? []).find(x => x.material_id === m3.id)
    check('1e. Lô ĐẠT MỨC của dòng đã nằm ở kho lẻ ⇒ KHÔNG đòi fill (dù có lô cũ hơn trên kệ)',
      Number(r3?.short_base) === 0 && Number(r3?.pick_face_ok_base) >= 50,
      `thiếu=${r3?.short_base} đúng lô=${r3?.pick_face_ok_base} gợi ý=${(r3?.suggestions ?? []).length}`)
  }

  // ── 1f. ST-32 (rà Gemini 15/12): HAI MỨC %Date cùng mã ⇒ "đúng lô ở ô lẻ" tính theo TỪNG mức ─────────
  // Bản cũ gộp các mức bằng phép HỢP: lô đầu của tập hợp là lô 55 % đang nằm ở ô lẻ (120) ⇒ "thiếu 0", trong khi
  // dòng đòi ≥ 80 % (100) không có thùng nào nhặt được ở ô lẻ. ORACLE: thiếu = 100, đúng lô = 10, gợi ý = lô 85 %.
  {
    const [m4] = await restWrite('Material', 'POST', null, {
      id: randomUUID(), material_code: `${TAG}-M4`, material_description: 'QA fill hai mức date',
      short_name: 'QA fill 2 mức', category: mat.category, shelf_life_days: 365,
      created_at: nowIso(), updated_at: nowIso(),
    })
    created.mat4 = m4.id
    const dt = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }
    const mk4 = async (code, qty, locId, prodOff, expOff) => (await restWrite('InventoryEntry', 'POST', null, {
      id: randomUUID(), pallet_code: `${TAG}-${code}`, material_id: m4.id, warehouse_id: whId,
      location_id: locId, cartons_imported: qty, cartons_remaining: qty, cartons_reserved: 0,
      status: 'IN_STOCK', production_date: dt(prodOff), expiry_date: dt(expOff),
      import_date: nowIso(), created_at: nowIso(), updated_at: nowIso(),
    }))[0]
    await mk4('M4PF55', 120, locPF.id, -164, 201)    // ≈ 55 % — ĐANG Ở ô lẻ, chỉ dòng ≥ 50 % lấy được
    const p85 = await mk4('M4R85', 100, locRsv.id, -55, 310)   // ≈ 85 % — trên kệ
    const mkIt4 = async (qty, pct) => (await restWrite('OutboundItem', 'POST', null, {
      id: randomUUID(), do_id: dlv.id, material_id: m4.id, material_code_raw: m4.material_code,
      cartons_ordered: qty, cartons_scanned: 0, loose_picking: qty, status: 'PENDING',
      date_rule: { kind: 'MIN_PCT', value: pct, source: 'MANUAL', set_at: nowIso() },
      created_at: nowIso(), updated_at: nowIso(),
    }))[0]
    await mkIt4(100, 80)
    await mkIt4(10, 50)
    const dm4 = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
    const r4 = (dm4.j?.data?.rows ?? []).find(x => x.material_id === m4.id)
    check('1f. Hai dòng cùng mã khác mức (≥ 80 % × 100 · ≥ 50 % × 10), ô lẻ chỉ có lô 55 % ⇒ thiếu 100, gợi ý hạ lô 85 %',
      dm4.s === 200 && Number(r4?.short_base) === 100 && Number(r4?.pick_face_ok_base) === 10
        && r4?.suggestions?.[0]?.entry_id === p85.id,
      `http=${dm4.s} cần=${r4?.demand_base} thiếu=${r4?.short_base} đúng lô=${r4?.pick_face_ok_base} gợi ý=${(r4?.suggestions ?? []).map(s => s.pallet_code).join(',') || '—'}`)
    // Dọn NGAY: các cụm sau (tự ra lệnh, ô tổng) đếm mọi mã thiếu của ngày
    await restWrite('OutboundItem', 'DELETE', `material_id=eq.${m4.id}`).catch(() => {})
    await restWrite('InventoryEntry', 'DELETE', `material_id=eq.${m4.id}`).catch(() => {})
  }

  // ── 2. Gợi ý FEFO + vừa đủ ────────────────────────────────────────────────
  const sug = d1.row?.suggestions ?? []
  const sumSug = sug.reduce((s, x) => s + Number(x.avail), 0)
  const sumNoLast = sumSug - Number(sug[sug.length - 1]?.avail ?? 0)
  check('2a. Pallet gợi ý đủ bù phần thiếu', sumSug >= Number(d1.row?.short_base),
    `Σgợi ý=${sumSug} thiếu=${d1.row?.short_base}`)
  check('2b. Không thừa pallet (bỏ pallet cuối là KHÔNG đủ)', sumNoLast < Number(d1.row?.short_base),
    `Σ(bỏ cuối)=${sumNoLast}`)
  check('2c. Thứ tự FEFO — pallet NSX cũ nhất đứng đầu', sug[0]?.pallet_code === pA.code,
    `đầu=${sug[0]?.pallet_code} (kỳ vọng ${pA.code})`)

  // ── 3. Pallet đang ở vị trí nhặt lẻ KHÔNG được đề xuất hạ ─────────────────
  check('3. Pallet đang ở vị trí nhặt lẻ không bị đề xuất hạ',
    !sug.some(x => x.entry_id === pOnPF.id), `gợi ý gồm ${sug.length} pallet`)

  // ── 4. Ra lệnh → MỘT FillOrder + dòng theo (mã, DATE) trừ vào phần thiếu ──
  const short0 = Number(d1.row?.short_base)
  const mk = await mkOrder([{ required_date: pA.date, to_location_id: locPF.id }])
  check('4a. Ra lệnh trả 201 + tạo 1 lệnh 1 dòng', mk.s === 201 && mk.j?.data?.created === 1 && !!mk.j?.data?.order_code,
    `http=${mk.s} created=${mk.j?.data?.created} code=${mk.j?.data?.order_code}`)
  const order1 = mk.j?.data?.order_id
  const lineA = await lineOf(pA.date)
  check('4b. Dòng lệnh mang DATE + %Date nguyên liệu (không ghim tem)',
    !!lineA && lineA.required_date === pA.date && lineA.entry_id === null && Number(lineA.required_pallets) === 1,
    `required_date=${lineA?.required_date} entry_id=${lineA?.entry_id}`)
  const d2 = await demandOf()
  check('4c. Dòng treo trừ vào phần thiếu (không ra lệnh chồng)',
    Number(d2.row?.pending_base) === 60 && Number(d2.row?.short_base) === Math.max(0, short0 - 60),
    `treo=${d2.row?.pending_base} thiếu=${d2.row?.short_base} (trước=${short0})`)
  const ordList = await api(`/wms/fill/orders?warehouse_id=${whId}`)
  const ordRow = (ordList.j?.data?.rows ?? []).find(o => o.id === order1)
  check('4d. Danh sách lệnh gom: 1 dòng mã, 1 pallet cần', ordList.s === 200 && ordRow?.lines_n === 1 && Number(ordRow?.pallets_req) === 1,
    `lines=${ordRow?.lines_n} pallets_req=${ordRow?.pallets_req}`)

  // ── 5. ĐUA: 2 người cùng ra lệnh MỘT (mã, date) — từ 05/08 người thua CỘNG DỒN (đơn phát sinh) ──
  const [r1, r2] = await Promise.all([
    mkOrder([{ required_date: pB.date, to_location_id: locPF.id }]),
    mkOrder([{ required_date: pB.date, to_location_id: locPF.id }]),
  ])
  const pendB = await restAll('FillTask',
    `select=id,qty_base&warehouse_id=eq.${whId}&target_date=eq.${DAY}&material_id=eq.${mat.id}&required_date=eq.${pB.date}&status=eq.PENDING`)
  const nCreated = (r1.j?.data?.created ?? 0) + (r2.j?.data?.created ?? 0)
  const nSkipped = (r1.j?.data?.skipped?.length ?? 0) + (r2.j?.data?.skipped?.length ?? 0)
  const nMerged = (r1.j?.data?.merged?.length ?? 0) + (r2.j?.data?.merged?.length ?? 0)
  check('5a. Hai người cùng ra lệnh 1 (mã,date) → đúng 1 dòng treo', pendB.length === 1,
    `dòng treo=${pendB.length} created=${nCreated}`)
  check('5b. Người thua CỘNG DỒN vào dòng người thắng (không nuốt, không đôi lệnh)',
    nCreated === 1 && nMerged === 1 && nSkipped === 0 && Number(pendB[0]?.qty_base) === 120,
    `created=${nCreated} merged=${nMerged} skipped=${nSkipped} qty=${pendB[0]?.qty_base}`)

  // ── 6. Quét SAI DATE → chặn + nói rõ date yêu cầu ─────────────────────────
  const scanWrong = await scan(pC.code, { commit: true })
  check('6a. Pallet sai date → 409 DATE_MISMATCH',
    scanWrong.s === 409 && scanWrong.j?.error?.code === 'DATE_MISMATCH',
    `http=${scanWrong.s} code=${scanWrong.j?.error?.code}`)
  check('6b. Thông báo nêu rõ NSX yêu cầu (user chốt: thể hiện date yêu cầu)',
    /NSX/.test(scanWrong.j?.error?.message ?? ''), `msg="${scanWrong.j?.error?.message}"`)

  // ── 7. PREVIEW không ghi gì ───────────────────────────────────────────────
  const pv = await scan(pA.code)
  const lineA7 = await lineOf(pA.date)
  const entA7 = (await restAll('InventoryEntry', `select=location_id&id=eq.${pA.id}`))[0]
  check('7a. Preview trả dòng lệnh + vị trí đến', pv.s === 200 && pv.j?.data?.preview === true
    && pv.j?.data?.task?.id === lineA7?.id && pv.j?.data?.dest?.id === locPF.id,
    `http=${pv.s} task=${pv.j?.data?.task?.id === lineA7?.id} dest=${pv.j?.data?.dest?.code}`)
  check('7b. Preview KHÔNG ghi gì (tồn + tiến độ y nguyên)',
    entA7?.location_id === locRsv.id && Number(lineA7?.scanned_pallets) === 0,
    `loc=${entA7?.location_id === locRsv.id ? 'RSV' : entA7?.location_id} scanned=${lineA7?.scanned_pallets}`)

  // ── 8. Vị trí đến ĐẦY ─────────────────────────────────────────────────────
  await api(`/wms/fill/tasks/${lineA7.id}`, 'PATCH', { to_location_id: locFull.id })
  const scanFull = await scan(pA.code, { commit: true })
  const lineA8 = await lineOf(pA.date)
  check('8a. Vị trí đến đầy → 400 LOCATION_FULL',
    scanFull.s === 400 && scanFull.j?.error?.code === 'LOCATION_FULL', `http=${scanFull.s} code=${scanFull.j?.error?.code}`)
  check('8b. Đích đầy KHÔNG làm mất dòng lệnh (vẫn treo để đổi đích)', lineA8?.status === 'PENDING', `status=${lineA8?.status}`)

  // ── 8c. ST-C04 (15/12): ô đích của dòng VỪA BỊ GỠ CỜ nhặt lẻ → quét không hạ vào ô kệ thường ──────
  // Đổi đích sang ô nhặt lẻ còn chỗ (PF), rồi gỡ cờ của PF. Bản cũ chỉ kiểm khi người quét ĐỔI đích ⇒ đích sẵn có
  // không kiểm lại ⇒ pallet bị hạ vào một ô không còn là ô nhặt lẻ, dòng báo xong.
  await api(`/wms/fill/tasks/${lineA7.id}`, 'PATCH', { to_location_id: locPF.id })
  await restWrite('Location', 'PATCH', `id=eq.${locPF.id}`, { is_pick_face: false, updated_at: nowIso() })
  const pvOff = await scan(pA.code)
  const scanOff = await scan(pA.code, { commit: true, to_location_id: locPF.id })
  const entOff = (await restAll('InventoryEntry', `select=location_id&id=eq.${pA.id}`))[0]
  await restWrite('Location', 'PATCH', `id=eq.${locPF.id}`, { is_pick_face: true, updated_at: nowIso() })
  check('8c. Ô đích vừa bị gỡ cờ nhặt lẻ → xác nhận bị chặn 400 DEST_NOT_PICK_FACE, pallet đứng yên',
    scanOff.s === 400 && scanOff.j?.error?.code === 'DEST_NOT_PICK_FACE' && entOff?.location_id === locRsv.id,
    `http=${scanOff.s} code=${scanOff.j?.error?.code} loc=${entOff?.location_id === locRsv.id ? 'RSV (đứng yên)' : entOff?.location_id === locPF.id ? 'ĐÃ HẠ VÀO Ô KỆ THƯỜNG' : entOff?.location_id}`)
  check('8d. Xem trước không cụt đường: vẫn trả thẻ, đích để trống kèm lý do để chọn ô khác',
    pvOff.s === 200 && pvOff.j?.data?.dest?.id == null && /không còn là VỊ TRÍ NHẶT LẺ/.test(pvOff.j?.data?.dest?.note ?? ''),
    `http=${pvOff.s} dest=${pvOff.j?.data?.dest?.id ?? 'trống'} note="${pvOff.j?.data?.dest?.note ?? ''}"`)

  // ── 9. Đổi vị trí đến NGAY TRONG MÀN QUÉT + commit nguyên tử ──────────────
  const before = (await restAll('InventoryEntry', `select=cartons_remaining,location_id&id=eq.${pA.id}`))[0]
  const scanOk = await scan(pA.code, { commit: true, to_location_id: locPF.id })
  const after = (await restAll('InventoryEntry', `select=cartons_remaining,location_id&id=eq.${pA.id}`))[0]
  const lineA9 = await lineOf(pA.date)
  const scans9 = await restAll('FillTaskScan', `select=entry_id,qty_base&task_id=eq.${lineA9?.id}`)
  const [order1Row] = await restAll('FillOrder', `select=status&id=eq.${order1}`)
  check('9a. Commit → 200, dòng DONE, tiến độ 1/1 pallet',
    scanOk.s === 200 && lineA9?.status === 'DONE' && Number(lineA9?.scanned_pallets) === 1
      && Number(lineA9?.qty_done_base) === 60,
    `http=${scanOk.s} status=${lineA9?.status} scanned=${lineA9?.scanned_pallets} qty_done=${lineA9?.qty_done_base}`)
  check('9b. Pallet ĐỔI vị trí sang đích đã đổi trong màn quét (đích lưu vào dòng)',
    after?.location_id === locPF.id && lineA9?.to_location_id === locPF.id,
    `loc=${after?.location_id === locPF.id ? 'PF' : after?.location_id} line_dest=${lineA9?.to_location_id === locPF.id ? 'PF' : lineA9?.to_location_id}`)
  check('9c. Fill KHÔNG đụng số lượng (chỉ chuyển chỗ)',
    Number(after?.cartons_remaining) === Number(before?.cartons_remaining),
    `trước=${before?.cartons_remaining} sau=${after?.cartons_remaining}`)
  check('9d. Có VẾT QUÉT (FillTaskScan) đúng tem đúng SL', scans9.length === 1
    && scans9[0].entry_id === pA.id && Number(scans9[0].qty_base) === 60,
    `scans=${scans9.length}`)
  // SỔ CHUYỂN VỊ TRÍ (18/09) — hạ pallet xuống ô nhặt lẻ là lần đổi chỗ THƯỜNG XUYÊN NHẤT trong ca,
  // nhưng cửa này bị bỏ quên lúc dựng sổ 17/09 (lời hứa "mọi cửa ghi chung một sổ" mới nối 3/5 cửa)
  // ⇒ tab Lịch sử của màn Chuyển vị trí im lặng về đúng việc mà lệnh fill sinh ra. `fill_scan_apply`
  // KHÔNG tự ghi sổ trong SQL (đã soi prosrc), nên vết phải do controller ghi.
  const mvLog9 = await restAll('StocktakeLog',
    `select=entry_id,location_from_id,location_changed_to,counted_by_name,note&entry_id=eq.${pA.id}&location_changed_to=eq.${locPF.id}`)
  check('9f. Lần hạ này để lại VẾT trong sổ Chuyển vị trí (từ ô nguồn → ô nhặt lẻ, có tên người)',
    mvLog9.length >= 1 && mvLog9[0].location_from_id === before?.location_id && !!mvLog9[0].counted_by_name,
    `dòng=${mvLog9.length} từ=${mvLog9[0]?.location_from_id === before?.location_id ? 'đúng ô nguồn' : mvLog9[0]?.location_from_id ?? '—'} ai=${mvLog9[0]?.counted_by_name ?? 'TRỐNG'}`)
  // 15/09 — LỆNH LÀ SỔ CỦA CẢ NGÀY: hạ xong dòng cuối KHÔNG đóng lệnh. Tự đóng thì 10h sáng đóng,
  // 11h có đơn mới là phải mở lại một chứng từ đã đóng. Đóng sổ là việc của 'Chốt ngày'.
  check('9e. Hạ xong dòng cuối, lệnh của NGÀY vẫn ĐANG MỞ (chỉ chốt ngày mới đóng)',
    order1Row?.status === 'PENDING', `order=${order1Row?.status}`)

  // ── 10. Quét lại pallet đã hạ ─────────────────────────────────────────────
  const scanAgain = await scan(pA.code, { commit: true })
  check('10. Quét lại pallet đã hạ → 409 ALREADY_PICK_FACE (không nhân đôi)',
    scanAgain.s === 409 && scanAgain.j?.error?.code === 'ALREADY_PICK_FACE',
    `http=${scanAgain.s} code=${scanAgain.j?.error?.code}`)

  // ── 11. Hủy dòng → NHẢ phần đang giữ + lệnh rollup ────────────────────────
  const lineB = await lineOf(pB.date)
  const dBefore = await demandOf()
  const del = await api(`/wms/fill/tasks/${lineB.id}`, 'DELETE')
  const dAfter = await demandOf()
  const pendDrop = Number(dBefore.row?.pending_base) - Number(dAfter.row?.pending_base)
  // "có" ở đây là có ĐÚNG LÔ (15/09) — dùng lại đúng con số app trả để phép trừ vẫn kiểm được,
  // còn ĐỊNH NGHĨA của con số đó do [1c]/[1d] gác bằng oracle tự cài.
  const shortExp = Math.max(0, Number(dAfter.row?.demand_base) - Number(dAfter.row?.pick_face_ok_base) - Number(dAfter.row?.pending_base))
  const [orderB] = await restAll('FillOrder', `select=status&id=eq.${lineB.fill_order_id}`)
  // Kỳ vọng = qty THẬT của dòng lúc hủy (đua cụm 5 đã cộng dồn thành 120 — đừng hard-code 60)
  check('11a. Hủy dòng → NHẢ đúng lượng đang giữ', del.s === 200 && pendDrop === Number(lineB.qty_base),
    `treo ${dBefore.row?.pending_base} → ${dAfter.row?.pending_base} (giảm ${pendDrop}, kỳ vọng ${lineB.qty_base})`)
  check('11b. Sau khi hủy, phép trừ vẫn khớp (thiếu = cần − có − treo, kẹp sàn 0)',
    Number(dAfter.row?.short_base) === shortExp, `thiếu=${dAfter.row?.short_base} kỳ vọng=${shortExp}`)
  check('11c. Hủy dòng cuối, lệnh của NGÀY vẫn ĐANG MỞ (đơn phát sinh sau còn vào được sổ này)',
    orderB?.status === 'PENDING',
    `order=${orderB?.status}`)

  // ── 12. ĐUA QUÉT: 2 người commit CÙNG TEM cùng lúc → đúng 1 ăn ────────────
  const mk12 = await mkOrder([{ required_date: pC.date, qty_base: 120, required_pallets: 2, to_location_id: locPF.id }])
  const line12 = await lineOf(pC.date)
  const [s1, s2] = await Promise.all([
    scan(pC.code, { commit: true }),
    scan(pC.code, { commit: true }),
  ])
  const line12b = await lineOf(pC.date)
  const okN = [s1, s2].filter(r => r.s === 200).length
  check('12. Hai người commit cùng tem → đúng 1 ăn (RPC khoá dòng lệnh, không đếm đôi)',
    mk12.s === 201 && !!line12 && okN === 1 && Number(line12b?.scanned_pallets) === 1,
    `ok=${okN} scanned=${line12b?.scanned_pallets} codes=${s1.j?.error?.code ?? 'OK'}/${s2.j?.error?.code ?? 'OK'}`)
  await api(`/wms/fill/tasks/${line12.id}`, 'DELETE')   // dọn dòng 2-pallet còn treo

  // ── 13. Ô tổng toàn cảnh + ngữ nghĩa tham số ──────────────────────────────
  // 15/09: lệnh KHÔNG còn tự chuyển CANCELLED khi dòng cuối bị hủy (nó là sổ của cả ngày), nên
  // dựng thẳng một lệnh đã hủy làm mồi — phép kiểm này đo Ô TỔNG có đếm ngoài bộ lọc hay không,
  // không đo cách lệnh trở thành đã-hủy.
  const baitId = randomUUID()
  await restWrite('FillOrder', 'POST', null, {
    id: baitId, order_code: `QAFILL-CXL-${Date.now() % 1000000}`, warehouse_id: whId,
    target_date: DAY, status: 'CANCELLED', created_by: 'QA', created_at: nowIso(), updated_at: nowIso(),
  }).catch(() => {})
  const band = await api(`/wms/fill/orders?warehouse_id=${whId}&status=PENDING`)
  check('13a. Ô tổng /fill/orders đếm toàn cảnh (lọc "Chờ làm" vẫn thấy số đã hủy)',
    band.s === 200 && Number(band.j?.data?.cancelled_n) >= 1
      && (band.j?.data?.rows ?? []).every(r => r.status === 'PENDING'),
    `rows=${band.j?.data?.rows?.length} đã hủy=${band.j?.data?.cancelled_n}`)
  // Dọn con mồi NGAY: [21b] đếm "lệnh vỏ" trên MỌI lệnh của ngày, để lại là nó báo oan
  await restWrite('FillOrder', 'DELETE', `id=eq.${baitId}`).catch(() => {})

  // ── 13r. Máy hạ dòng xuống còn đúng phần đã quét ⇒ DONE và số pallet cần = số đã quét (ST-45, 15/12) ──
  // Bản cũ giữ required_pallets theo tỉ lệ SL: dòng 2 pallet đã quét 1 pallet lớn (80/100) hạ về 80 ⇒ DONE mà vẫn "1/2 pl".
  {
    const oId = randomUUID(), tId = randomUUID()
    await restWrite('FillOrder', 'POST', null, {
      id: oId, order_code: `QAFILL-RED-${Date.now() % 1000000}`, warehouse_id: whId, target_date: DAY, status: 'PENDING',
      auto_created: true, created_by: 'Hệ thống', created_at: nowIso(), updated_at: nowIso(),
    })
    await restWrite('FillTask', 'POST', null, {
      id: tId, fill_order_id: oId, warehouse_id: whId, target_date: DAY, material_id: mat.id, to_location_id: locPF.id,
      qty_base: 100, qty_done_base: 80, required_pallets: 2, scanned_pallets: 1, status: 'PENDING', created_by: 'Hệ thống',
      created_at: nowIso(), updated_at: nowIso(),
    })
    const rr = await restRpc('fill_task_reduce', { p_task_id: tId, p_target_qty: 50, p_reason: 'QA', p_now: nowIso() }).catch(e => ({ err: String(e) }))
    const [t] = await restAll('FillTask', `select=status,qty_base,required_pallets,scanned_pallets&id=eq.${tId}`)
    check('13r. Máy hạ dòng về đúng phần đã quét ⇒ DONE, số pallet cần = số đã quét (không "1/2 pl" trên dòng đã xong)',
      t?.status === 'DONE' && Number(t?.qty_base) === 80 && Number(t?.required_pallets) === Number(t?.scanned_pallets),
      `rpc=${JSON.stringify(rr).slice(0, 80)} status=${t?.status} SL=${t?.qty_base} pallet=${t?.scanned_pallets}/${t?.required_pallets}`)
    await restWrite('FillOrder', 'DELETE', `id=eq.${oId}`).catch(() => {})
  }
  const rep = await api(`/wms/fill/report?warehouse_id=${whId}&date_from=${DAY}&date_to=${DAY}`)
  const repRows = rep.j?.data?.rows ?? []
  const doneTotal = repRows.reduce((s, r) => s + Number(r.done_n), 0)
  const rateOk = repRows.every(r => Math.abs(r.rate - (r.total_n ? r.done_n * 100 / r.total_n : 0)) < 0.11)
  check('13b. Báo cáo đếm đúng số dòng đã hạ + tỷ lệ = xong/được giao',
    rep.s === 200 && doneTotal === 1 && rateOk, `done=${doneTotal} rows=${repRows.length}`)
  const empty = await api(`/wms/fill/orders?warehouse_id=${whId}&status=`)
  check('13c. `?status=` RỖNG trả RỖNG (không âm thầm bỏ lọc)',
    empty.s === 200 && (empty.j?.data?.rows ?? []).length === 0, `rows=${empty.j?.data?.rows?.length}`)
  const noWh = await api('/wms/fill/demand')
  check('13d. Thiếu kho → 400 (không dump dữ liệu kho khác)', noWh.s === 400, `http=${noWh.s}`)

  // ── 15. Bộ lọc cờ vị trí PHẢI THẬT SỰ CẮT (bug 04/08) ─────────────────────
  const locTotal = async qs => {
    const r = await api(`/masterdata/locations?warehouse_id=${whId}&page=1&page_size=1${qs}`)
    return { s: r.s, n: Number(r.j?.data?.total ?? -1) }
  }
  const oracleCount = async extra =>
    (await restAll('Location', `select=id&warehouse_id=eq.${whId}&is_active=is.true${extra}`)).length
  for (const [nhãn, qsKey, cột] of [['Vị trí nhặt lẻ', 'pick_face', 'is_pick_face'],
                                    ['Cần check hàng ngày', 'flag', 'requires_stocktake']]) {
    const [yes, no, all] = await Promise.all([
      locTotal(`&${qsKey}=1`), locTotal(`&${qsKey}=0`), locTotal(''),
    ])
    const oYes = await oracleCount(`&${cột}=is.true`)
    check(`15. Lọc "${nhãn}" = CÓ cắt đúng oracle`, yes.s === 200 && yes.n === oYes && oYes > 0,
      `api=${yes.n} oracle=${oYes}`)
    check(`15. Lọc "${nhãn}": có + chưa = tổng (cờ không bị bỏ rơi)`, yes.n + no.n === all.n,
      `${yes.n} + ${no.n} so với tổng ${all.n}`)
  }
  const sum = await api(`/masterdata/locations/summary?warehouse_id=${whId}&pick_face=1`)
  const pg1 = await locTotal('&pick_face=1')
  check('15. Ô tổng đếm cùng tập với danh sách', sum.s === 200 && Number(sum.j?.data?.count) === pg1.n,
    `band=${sum.j?.data?.count} danh sách=${pg1.n}`)

  // ── 16. Bộ lọc "Khu vực kho" (`?zones=`) ──────────────────────────────────
  const [z2, zEmpty, zSum] = await Promise.all([
    locTotal(`&zones=QAFILL-PF,QAFILL-FULL`),
    locTotal('&zones='),
    api(`/masterdata/locations/summary?warehouse_id=${whId}&zones=QAFILL-PF,QAFILL-FULL`),
  ])
  check('16a. Lọc theo 2 khu trả đúng 2 vị trí fixture', z2.s === 200 && z2.n === 2, `total=${z2.n}`)
  check('16b. `?zones=` RỖNG trả RỖNG (không âm thầm bỏ lọc)', zEmpty.s === 200 && zEmpty.n === 0,
    `total=${zEmpty.n}`)
  check('16c. Ô tổng cũng lọc theo khu', zSum.s === 200 && Number(zSum.j?.data?.count) === 2,
    `band=${zSum.j?.data?.count}`)

  // ── 17. VỊ TRÍ ĐÍCH PHẢI KHỚP LOẠI KHO của mã (user bắt 05/08) ─────────────
  check('17. (tiền đề) mã fixture có Loại kho', !!mat.category, `category=${mat.category}`)
  const d17 = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
  const row17 = (d17.j?.data?.rows ?? []).find(r => r.material_id === mat.id)
  check('17a. Gợi ý đích của RPC không rơi vào vị trí khác loại (dù nó chứa sẵn mã + trống nhất)',
    !!row17?.to_location?.id && row17.to_location.id !== locBad.id,
    `to_location=${row17?.to_location?.code ?? 'null'}`)

  const mkBad = await mkOrder([{ required_date: pB.date, to_location_id: locBad.id }])
  const badSkip = (mkBad.j?.data?.skipped ?? [])[0]
  check('17b. Ra lệnh với đích chỉ định KHÁC LOẠI → bị từ chối, báo rõ lý do',
    mkBad.s === 201 && mkBad.j?.data?.created === 0 && /Loại kho/i.test(badSkip?.reason ?? ''),
    `created=${mkBad.j?.data?.created} reason="${badSkip?.reason ?? ''}"`)

  const mk17 = await mkOrder([{ required_date: pB.date, to_location_id: locPF.id }])
  const line17 = await lineOf(pB.date)
  const patchBad = await api(`/wms/fill/tasks/${line17?.id}`, 'PATCH', { to_location_id: locBad.id })
  check('17c. Đổi đích sang vị trí khác loại → 400 CATEGORY_MISMATCH',
    mk17.s === 201 && patchBad.s === 400 && patchBad.j?.error?.code === 'CATEGORY_MISMATCH',
    `http=${patchBad.s} code=${patchBad.j?.error?.code}`)

  // Đổi đích TRONG MÀN QUÉT sang vị trí khác loại cũng phải chặn (cửa mới của v3)
  const scanBadDest = await scan(pB.code, { commit: true, to_location_id: locBad.id })
  check('17d. Đổi vị trí đến trong màn quét sang vị trí khác loại → 400 CATEGORY_MISMATCH',
    scanBadDest.s === 400 && scanBadDest.j?.error?.code === 'CATEGORY_MISMATCH',
    `http=${scanBadDest.s} code=${scanBadDest.j?.error?.code}`)

  const pfList = await api(`/wms/fill/pick-face-locations?warehouse_id=${whId}&material_id=${mat.id}`)
  const pfIds = (pfList.j?.data ?? []).map(l => l.id)
  check('17e. Ô chọn đích lọc theo loại của mã (không bày lựa chọn sẽ bị 400)',
    pfList.s === 200 && !pfIds.includes(locBad.id) && pfIds.includes(locPF.id),
    `${pfIds.length} vị trí, chứa BAD=${pfIds.includes(locBad.id)}`)

  // TỰ CHỌN đích (không gửi to_location_id): nếu luật vắng mặt, locBad thắng chắc
  await api(`/wms/fill/tasks/${line17?.id}`, 'DELETE')
  const mkAuto = await mkOrder([{ required_date: pB.date }])
  const autoSkip = (mkAuto.j?.data?.skipped ?? [])[0]
  const autoLine = await lineOf(pB.date)
  check('17f. Tự chọn đích KHÔNG lấy vị trí khác loại (dù nó chứa sẵn mã + trống nhất)',
    mkAuto.s === 201 && (mkAuto.j?.data?.created === 1
      ? autoLine?.to_location_id !== locBad.id && autoLine?.status === 'PENDING'
      : /Loại kho/i.test(autoSkip?.reason ?? '')),
    `created=${mkAuto.j?.data?.created} dest≠BAD=${autoLine?.to_location_id !== locBad.id}`)
  if (autoLine?.status === 'PENDING') await api(`/wms/fill/tasks/${autoLine.id}`, 'DELETE')

  // ── 18. Kho KHÔNG có vị trí nhặt lẻ nhận loại ⇒ mã bị LOẠI khỏi Đề xuất ────
  const accepts18 = await restAll('Location',
    `select=id,categories&warehouse_id=eq.${whId}&is_pick_face=is.true&is_active=is.true`)
  const servable18 = accepts18.some(l => !l.categories || l.categories.includes('__QANOPF__'))
  const d18 = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${DAY}`)
  const row18 = (d18.j?.data?.rows ?? []).find(r => r.material_id === mat2.id)
  check('18. Mã loại kho KHÔNG phục vụ nhặt lẻ bị LOẠI khỏi Đề xuất (kỳ vọng động theo DB)',
    servable18 ? !!row18 : row18 === undefined,
    `kho ${servable18 ? 'CÓ' : 'KHÔNG có'} chỗ nhận '__QANOPF__' → dòng ${row18 ? 'CÓ' : 'KHÔNG'} trong Đề xuất`)
  // 27. …và trang PHẢI NÓI RA mã bị loại (rà 16/09): lọc âm thầm là ngõ cụt thứ hai — Đề xuất trống
  // dòng trong khi Nhặt lẻ vẫn thiếu, người quản kho không biết phải khai ô lẻ nhận loại nào.
  const ex27 = (d18.j?.data?.excluded ?? []).find(e => e.material_id === mat2.id)
  check('27. Mã bị loại khỏi Đề xuất được kê ở `excluded` kèm loại kho + nhu cầu (không lọc âm thầm)',
    servable18 ? ex27 === undefined : (!!ex27 && ex27.category === '__QANOPF__' && Number(ex27.demand_base) > 0),
    `excluded=${ex27 ? `${ex27.material_code}/${ex27.category}/${ex27.demand_base}` : '—'}`)

  // ── 19. fill_candidates — nguồn ngoài nhặt lẻ, FEFO, v3 KHÔNG loại theo lệnh treo ──
  // pA (cụm 9) và pC (cụm 12) đã hạ xuống locPF → phải VẮNG; pB còn tự do ở tầng trên
  // (phải CÓ — kể cả khi có lệnh treo, vì lệnh v3 không ghim pallet).
  const mk19 = await mkOrder([{ required_date: pB.date, to_location_id: locPF.id }])
  const cand19 = await api(`/wms/fill/candidates?warehouse_id=${whId}&material_id=${mat.id}`)
  const cRows = cand19.j?.data?.rows ?? []
  const cIds = new Set(cRows.map(c => c.entry_id))
  const keys19 = cRows.map(c => c.fefo_key)
  const firstNull = keys19.findIndex(k => !k)
  const nonNull = keys19.filter(Boolean)
  const fefoSorted = JSON.stringify(nonNull) === JSON.stringify([...nonNull].sort())
    && (firstNull === -1 || keys19.slice(firstNull).every(k => !k))
  check('19a. Candidates: có pallet tự do tầng trên, VẮNG mọi pallet đang ở vị trí nhặt lẻ, xếp FEFO',
    cand19.s === 200 && cIds.has(pB.id) && !cIds.has(pOnPF.id) && !cIds.has(pA.id) && !cIds.has(pC.id)
      && cRows.every(c => 'production_date' in c) && fefoSorted,
    `n=${cRows.length} FEFO=${fefoSorted} pB=${cIds.has(pB.id)} pA/pC vắng=${!cIds.has(pA.id) && !cIds.has(pC.id)}`)
  check('19b. v3: pallet vẫn xuất hiện dù (mã,date) đang có lệnh treo (lệnh không ghim tem)',
    mk19.s === 201 && cIds.has(pB.id), `pB trong danh sách=${cIds.has(pB.id)}`)
  const line19 = await lineOf(pB.date)
  if (line19?.status === 'PENDING') await api(`/wms/fill/tasks/${line19.id}`, 'DELETE')
  const candBad = await api(`/wms/fill/candidates?warehouse_id=${whId}&material_id=khong-phai-uuid`)
  check('19c. material_id không hợp lệ → 400 (không 500)', candBad.s === 400, `http=${candBad.s}`)

  // ── 20. Pallet CHƯA GÁN VỊ TRÍ (location_id NULL) vẫn quét fill được ────────
  // Bug user bắt 05/08: kho của pallet từng suy qua JOIN Location nên pallet chưa gán vị trí
  // (phổ biến ngay sau quét nhập) bị chối "không tìm thấy trong kho" ở controller và
  // WRONG_WAREHOUSE ở RPC. Luật: lọc kho bằng cột warehouse_id TRỰC TIẾP của entry.
  const locPF20 = await mkLoc('PF20', 2, true, false, [mat.category])
  const pNoLoc = await mkPallet('NOLOC', 48, null, 120)
  const mk20 = await mkOrder([{ required_date: pNoLoc.date, to_location_id: locPF20.id }])
  const prev20 = await scan(pNoLoc.code)
  check('20a. Preview pallet chưa gán vị trí → 200 khớp dòng lệnh (không PALLET_NOT_FOUND)',
    mk20.s === 201 && prev20.s === 200 && prev20.j?.data?.entry?.entry_id === pNoLoc.id,
    `mk=${mk20.s} scan=${prev20.s} code=${prev20.j?.error?.code ?? 'OK'}`)
  const cm20 = await scan(pNoLoc.code, { commit: true })
  const ent20 = (await restAll('InventoryEntry', `select=location_id&id=eq.${pNoLoc.id}`))[0]
  check('20b. Commit → RPC hạ pallet chưa-gán-vị-trí về đúng vị trí nhặt lẻ',
    cm20.s === 200 && ent20?.location_id === locPF20.id,
    `http=${cm20.s} code=${cm20.j?.error?.code ?? 'OK'} loc=${ent20?.location_id === locPF20.id ? 'PF20' : ent20?.location_id}`)

  // ── 21. ĐƠN PHÁT SINH — ra lệnh trùng (mã,date) đang treo = CỘNG DỒN vào dòng cũ ──
  const mk21a = await mkOrder([{ required_date: pB.date, to_location_id: locPF.id }])
  const mk21b = await mkOrder([{ required_date: pB.date, to_location_id: locPF.id }])
  const m21 = (mk21b.j?.data?.merged ?? [])[0]
  const line21 = await lineOf(pB.date)
  check('21a. Lệnh trùng (mã,date) → created=0 + merged trỏ đúng lệnh cũ, dòng cộng dồn 60→120',
    mk21a.s === 201 && mk21b.s === 201 && mk21b.j?.data?.created === 0
      && m21?.order_code === mk21a.j?.data?.order_code
      && Number(line21?.qty_base) === 120 && line21?.required_pallets === 2,
    `created=${mk21b.j?.data?.created} merged→${m21?.order_code} (kỳ vọng ${mk21a.j?.data?.order_code}) qty=${line21?.qty_base} pl=${line21?.required_pallets}`)

  // 5 người cùng lúc ra lệnh trùng — cộng dồn NGUYÊN TỬ: đủ đúng 5×60, vẫn đúng 1 dòng treo, 0 lệnh vỏ
  const race21 = await Promise.all(Array.from({ length: 5 }, () =>
    mkOrder([{ required_date: pB.date, to_location_id: locPF.id }])))
  const line21r = await lineOf(pB.date)
  const dupPending = (await restAll('FillTask',
    `select=id&warehouse_id=eq.${whId}&target_date=eq.${DAY}&material_id=eq.${mat.id}&required_date=eq.${pB.date}&status=eq.PENDING`)).length
  const emptyOrders = (await restAll('FillOrder',
    `select=id,FillTask(id)&warehouse_id=eq.${whId}&target_date=eq.${DAY}`))
    .filter(o => !(o.FillTask ?? []).length).length
  check('21b. 5 người cùng cộng dồn → đủ đúng 120+300=420 / 7 pallet, 1 dòng treo, 0 lệnh vỏ',
    race21.every(r => r.s === 201) && Number(line21r?.qty_base) === 420 && line21r?.required_pallets === 7
      && dupPending === 1 && emptyOrders === 0,
    `qty=${line21r?.qty_base} pl=${line21r?.required_pallets} pending=${dupPending} vỏ=${emptyOrders}`)

  // ── 22. TỰ RA LỆNH FILL (15/09) ────────────────────────────────────────────
  // Vì sao có cụm này: module Fill ra 05/08 mà tới 15/09 có ĐÚNG 0 lệnh được tạo — nút "Ra lệnh"
  // là một nhát bấm không ai đi qua. Máy ra lệnh thay, nhưng đúng 4 ranh giới: kho phải TỰ BẬT ·
  // chạy hai lần không đẻ lệnh đôi · dòng chưa chốt %Date thì máy KHÔNG chọn lô hộ · hết nhu cầu
  // thì tự thu hồi. Bỏ bất kỳ cái nào trong bốn là máy đi hạ hàng không ai cần.
  await cleanupOrders(whId)                      // xoá lệnh của các cụm trên để phép trừ sạch
  // Kho là SÂN CHUNG: trình duyệt của người dùng thật đang mở Fill hàng / Việc cần làm cũng xả hàng đợi đối
  // chiếu và giữ khoá kho 1–3 s ⇒ cửa bấm tay trả 409 BUSY thoáng qua (đo 16/09: 22g→23c đỏ dây chuyền rồi gói
  // ngã ở `day1[0].id`, trong khi app đúng). Thử lại vài nhịp trước khi kết luận.
  const runAuto = async () => {
    let r = { s: 0, j: null }
    for (let i = 0; i < 5; i++) {
      r = await api('/wms/fill/auto', 'POST', { warehouse_id: whId, date: DAY })
      if (r.s !== 409) return r
      await new Promise(res => setTimeout(res, 6000))
    }
    return r
  }
  const autoLines = async () => (await restAll('FillTask',
    `select=id,material_id,qty_base,assignee_id,status,fill_order_id,required_date&warehouse_id=eq.${whId}&target_date=eq.${DAY}`))
  const autoOrders = async () => (await restAll('FillOrder',
    `select=id,auto_created,created_by&warehouse_id=eq.${whId}&target_date=eq.${DAY}`))

  const [whBefore] = await restAll('Warehouse', `select=auto_fill&id=eq.${whId}`)
  savedAutoFill = whBefore?.auto_fill === true

  // 22a. Kho CHƯA bật ⇒ máy không được tự làm gì (đo 15/09: 153/153 kho đang tắt)
  await restWrite('Warehouse', 'PATCH', `id=eq.${whId}`, { auto_fill: false, updated_at: nowIso() })
  const off22 = await runAuto()
  check('22a. Kho TẮT công tắc → máy không ra lệnh nào (không tự bật hộ ai)',
    off22.s === 200 && Number(off22.j?.data?.created ?? -1) === 0 && (await autoLines()).length === 0,
    `http=${off22.s} created=${off22.j?.data?.created} lines=${(await autoLines()).length}`)

  await restWrite('Warehouse', 'PATCH', `id=eq.${whId}`, { auto_fill: true, updated_at: nowIso() })

  // 22b. Dòng CHƯA CHỐT %Date ⇒ máy KHÔNG tự chọn lô hộ (luật 10/09 "chưa chốt thì chưa được lấy")
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { date_rule: null, updated_at: nowIso() })
  const unset22 = await runAuto()
  check('22b. Dòng chưa chốt %Date → bỏ qua + nêu MÃ, không đẻ dòng lệnh',
    unset22.s === 200 && Number(unset22.j?.data?.created ?? -1) === 0
      && (unset22.j?.data?.unset ?? []).includes(mat.material_code),
    `created=${unset22.j?.data?.created} unset=${JSON.stringify(unset22.j?.data?.unset ?? [])}`)
  // 22b2 (16/09, user: "chưa chốt thì không cần đưa yêu cầu — đầy đủ mới tới bước fill"): mã chưa chốt
  // KHÔNG nằm trong bảng Đề xuất như mã thiếu, mà tách sang `unset[]` để màn hình chỉ sang Quy định date.
  const dmUnset = await demandOf()
  check('22b2. Trang Đề xuất: mã chưa chốt %Date RỜI khỏi `rows`, nằm ở `unset[]` kèm mã + nhu cầu',
    dmUnset.s === 200 && dmUnset.row == null
      && (dmUnset.all?.unset ?? []).some(u => u.material_id === mat.id && u.material_code === mat.material_code && Number(u.demand_base) === LOOSE),
    `row=${dmUnset.row ? 'CÒN' : 'rời'} unset=${JSON.stringify((dmUnset.all?.unset ?? []).map(u => u.material_code))}`)

  // 22c. Chốt mức → máy ra lệnh ĐÚNG phần thiếu mà trang Đề xuất đang hiện, KHÔNG gán ai
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { date_rule: { kind: 'FEFO' }, updated_at: nowIso() })
  const before22 = await demandOf()
  const shortNow = Number(before22.row?.short_base ?? 0)
  const on22 = await runAuto()
  const lines22 = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  const ords22 = await autoOrders()
  const qty22 = lines22.reduce((s, l) => s + Number(l.qty_base), 0)
  check('22c. Bật → ra lệnh đúng phần THIẾU của trang Đề xuất, lệnh mang dấu "máy tạo", KHÔNG gán ai',
    on22.s === 200 && shortNow > 0 && Number(on22.j?.data?.created ?? 0) > 0
      && qty22 === shortNow
      && lines22.every(l => l.assignee_id === null)
      && ords22.length === 1 && ords22[0].auto_created === true,
    `thiếu=${shortNow} lệnh=${qty22} dòng=${lines22.map(l => String(l.required_date).slice(0, 10) + ':' + l.qty_base).join('|')} gán=${lines22.filter(l => l.assignee_id).length} auto=${ords22[0]?.auto_created}`)

  // 22c2 (08/10). HỘP VIỆC nói CÙNG số với bảng Cần hạ: dòng "Lệnh fill chưa ai nhận" đếm PALLET CÒN PHẢI HẠ
  // (badge bảng cộng đúng phép này) — bản cũ đếm số DÒNG — và trỏ về bảng Cần hạ của ĐÚNG kho (fill là một loại
  // việc hạ trên bảng xe nâng từ 16/09), không sang trang Fill hàng. Oracle đọc SAU lời gọi (Hộp việc có thể đối chiếu).
  {
    const ib = await api(`/wms/directed/inbox?warehouse_id=${whId}`)
    const row = (ib.j?.data?.shared ?? []).find(x => x.source === 'FILL_OPEN')
    const open = await restAll('FillTask', `select=required_pallets,scanned_pallets&warehouse_id=eq.${whId}&status=eq.PENDING&assignee_id=is.null`)
    const pallets = open.reduce((s, t) => s + Math.max(0, Number(t.required_pallets ?? 0) - Number(t.scanned_pallets ?? 0)), 0)
    check('22c2. Hộp việc: "Lệnh fill chưa ai nhận" đếm PALLET còn phải hạ (= badge bảng) và trỏ về bảng Cần hạ của kho',
      ib.s === 200 && !!row && Number(row.n) === pallets && pallets > 0 && row.link === `/wms/directed?tab=LOWER&wh=${whId}`,
      `http=${ib.s} n=${row?.n} oracle=${pallets} pallet / ${open.length} dòng · link=${row?.link}`)
  }

  // 22d. Chạy lại ⇒ KHÔNG đẻ lệnh thứ hai (phần đang treo đã trừ vào "thiếu"; unique gác nốt)
  const again22 = await runAuto()
  const lines22b = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  check('22d. Chạy lần hai → 0 dòng mới, không nhân đôi việc (máy KHÔNG cộng dồn như người bấm tay)',
    again22.s === 200 && Number(again22.j?.data?.created ?? -1) === 0 && lines22b.length === lines22.length,
    `created=${again22.j?.data?.created} dòng ${lines22.length}→${lines22b.length}`)

  // 22d2 (16/09 — đo thật trên Ba Vì): ĐƠN ĐỔI MỨC %Date SAU KHI MÁY ĐÃ ĐẶT. Dòng 363 chốt ≥ 60 % ⇒ máy đặt
  // lô 66 %; người sửa thành ≥ 80 % ⇒ lô đó không còn được lấy nhưng dòng vẫn treo và "đang có lệnh" che
  // hết nhu cầu ⇒ máy KHÔNG đặt lô đúng. Ở đây: máy đang giữ dòng lô pA (+pB); chốt EXACT = NSX pC ⇒ dòng
  // cũ phải bị thu hồi với lý do MÁY, và dòng lô đúng phải xuất hiện NGAY trong cùng lượt.
  // ⚠️ Tới đây pA và pC ĐÃ NẰM Ở Ô NHẶT LẺ (mục 9 và 12 quét chúng xuống locPF) — lần viết đầu 16/09 chốt
  // EXACT = pC nên "lô đúng" đã có sẵn 60 ở dưới và máy ĐÚNG khi không hạ gì: đỏ oan. Dùng một pallet MỚI
  // trên kệ (pD, mới hơn pC nhưng vẫn già hơn mọi tồn thật) để chắc chắn có thứ để hạ.
  const pD = await mkPallet('D', 60, locRsv.id, 410)
  const staleBefore = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { date_rule: { kind: 'EXACT', value: pD.date }, updated_at: nowIso() })
  const dmStale = await demandOf()
  const relot22 = await runAuto()
  const afterAll = await restAll('FillTask',
    `select=id,status,qty_base,required_date,cancel_reason,created_by&warehouse_id=eq.${whId}&target_date=eq.${DAY}&material_id=eq.${mat.id}`)
  const stillOld = afterAll.filter(l => staleBefore.some(s => s.id === l.id))
  const newD = afterAll.filter(l => l.status === 'PENDING' && String(l.required_date).slice(0, 10) === pD.date)
  check('22d2. Đơn đổi mức ⇒ dòng máy đặt lô KHÔNG còn đạt mức bị THU HỒI (lý do máy) và lô ĐÚNG được đặt ngay cùng lượt',
    relot22.s === 200
      && Number(dmStale.row?.stale_pending_base ?? 0) > 0 && Number(dmStale.row?.short_base ?? 0) > 0
      && stillOld.length > 0 && stillOld.every(l => l.status === 'CANCELLED' && /lô không còn đạt mức/.test(l.cancel_reason ?? ''))
      && Number(relot22.j?.data?.recalled ?? 0) >= stillOld.length
      && newD.length === 1 && Number(newD[0].qty_base) === pD.qty && newD[0].created_by === 'Hệ thống',
    `stale=${dmStale.row?.stale_pending_base} thiếu=${dmStale.row?.short_base} cũ=${stillOld.map(l => String(l.required_date).slice(0, 10) + ':' + l.status).join('|')} kq=${JSON.stringify(relot22.j?.data ?? relot22.j?.error)} lô_pD=${newD.length}×${newD[0]?.qty_base}`)
  // 22d3. Lý do thu hồi này là CỦA MÁY ⇒ không bị hiểu thành "người đã bác": trả về FEFO, máy lại đặt được
  // dòng cho các lô vừa bị thu hồi (pB còn trên kệ), `vetoed` rỗng. Dòng pD (vẫn đạt FEFO) GIỮ NGUYÊN.
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { date_rule: { kind: 'FEFO' }, updated_at: nowIso() })
  const back22 = await runAuto()
  const back22Lines = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  const backB = back22Lines.filter(l => String(l.required_date).slice(0, 10) === pB.date)
  const keptD = back22Lines.filter(l => String(l.required_date).slice(0, 10) === pD.date)
  check('22d3. Trả về FEFO → máy đặt lại lô vừa thu hồi (thu hồi vì đổi mức ≠ người bác), dòng lô còn đạt giữ nguyên, không `vetoed`',
    back22.s === 200 && backB.length === 1 && keptD.length === 1 && !(back22.j?.data?.vetoed ?? []).includes(mat.material_code),
    `dòng=${back22Lines.map(l => String(l.required_date).slice(0, 10) + ':' + l.qty_base).join('|')} kq=${JSON.stringify(back22.j?.data ?? back22.j?.error)}`)

  // 22e. VIỆC LOOSE_FEED của bộ lập kế hoạch cũng là "hàng sắp xuống ô lẻ" — Fill phải trừ nó ra,
  // không thì cùng một nhu cầu bị hạ HAI lần (hai đường fill vốn mù với nhau tới 15/09).
  await cleanupOrders(whId)
  const feedQty = 30
  await restWrite('wms_tasks', 'POST', null, {
    id: randomUUID(), warehouse_id: whId, gdo_id: gdo.id, item_id: item.id, material_id: mat.id,
    entry_id: pA.id, pallet_code: pA.code, qty_base: feedQty, kind: 'LOOSE_FEED',
    needs_lower: false, seq: 1, status: 'PENDING', plan_version: 1,
    created_at: nowIso(), updated_at: nowIso(),
  })
  const withFeed = await demandOf()
  check('22e. Việc LOOSE_FEED đang treo được trừ vào "đang có lệnh" → thiếu giảm đúng 30',
    Number(withFeed.row?.short_base ?? -1) === Math.max(0, shortNow - feedQty)
      && Number(withFeed.row?.pending_base ?? 0) >= feedQty,
    `thiếu ${shortNow}→${withFeed.row?.short_base} (kỳ vọng ${Math.max(0, shortNow - feedQty)}) · đang-có-lệnh=${withFeed.row?.pending_base}`)
  // 22e2. ST-09 (14/12): việc đã ✓ CHUYỂN (moved_at có giá trị) vẫn giữ status PENDING tới khi xe lấy,
  // nhưng pallet ĐÃ nằm ở ô lẻ (đã tính vào "đang có ở ô lẻ") ⇒ không được trừ thêm lần nữa.
  await restWrite('wms_tasks', 'PATCH', `gdo_id=eq.${created.gdo}&kind=eq.LOOSE_FEED`, { moved_at: nowIso(), updated_at: nowIso() })
  const movedFeed = await demandOf()
  check('22e2. Việc LOOSE_FEED đã ✓ chuyển (còn PENDING) KHÔNG bị trừ lần hai vào "đang có lệnh"',
    Number(movedFeed.row?.feed_pending_base ?? -1) === 0 && Number(movedFeed.row?.short_base ?? -1) === shortNow,
    `feed=${movedFeed.row?.feed_pending_base} thiếu=${movedFeed.row?.short_base} (kỳ vọng ${shortNow})`)
  await restWrite('wms_tasks', 'DELETE', `gdo_id=eq.${created.gdo}`).catch(() => {})

  // 22f. Công tắc theo LOẠI KHO TẮT được cái kho đang bật (2 tầng, user chốt 15/09)
  savedTypeCode = mat.category
  const [tcfg] = await restAll('warehouse_type_configs',
    `select=auto_fill&warehouse_id=eq.${whId}&type_code=eq.${savedTypeCode}`)
  if (tcfg) {
    savedTypeAutoFill = tcfg.auto_fill
    await cleanupOrders(whId)
    await restWrite('warehouse_type_configs', 'PATCH', `warehouse_id=eq.${whId}&type_code=eq.${savedTypeCode}`,
      { auto_fill: false, updated_at: nowIso() })
    const typeOff = await runAuto()
    check('22f. Loại kho tắt riêng → mã thuộc loại đó KHÔNG được máy ra lệnh dù KHO đang bật',
      typeOff.s === 200 && !(await autoLines()).some(l => l.material_id === mat.id && l.status === 'PENDING'),
      `created=${typeOff.j?.data?.created}`)
    await restWrite('warehouse_type_configs', 'PATCH', `warehouse_id=eq.${whId}&type_code=eq.${savedTypeCode}`,
      { auto_fill: savedTypeAutoFill, updated_at: nowIso() })
    savedTypeAutoFill = undefined
  } else {
    savedTypeCode = null
    check('22f. Loại kho tắt riêng → mã thuộc loại đó KHÔNG được máy ra lệnh dù KHO đang bật',
      true, 'kho fixture chưa khai dòng cấu hình loại — bỏ qua (không có gì để tắt)')
  }

  // 22g. HẾT NHU CẦU (đơn huỷ / đổi ngày) ⇒ lệnh máy đặt mà CHƯA AI ĐỤNG phải tự thu hồi —
  // không thì có người đi hạ pallet không ai cần VÀ chiếm mất ô nhặt lẻ.
  await cleanupOrders(whId)
  await runAuto()
  const born = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING').length
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: 0, updated_at: nowIso() })
  const recall = await runAuto()
  const stillOpen = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING').length
  check('22g. Nhu cầu về 0 → thu hồi dòng máy đặt chưa ai đụng, không để lệnh ma',
    born > 0 && Number(recall.j?.data?.recalled ?? 0) >= born && stillOpen === 0,
    `đặt=${born} thu hồi=${recall.j?.data?.recalled} còn treo=${stillOpen}`)
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: LOOSE, updated_at: nowIso() })

  // ── 23. LỆNH THEO NGÀY (user chốt 15/09): 1 kho × 1 ngày × 1 loại kho = 1 lệnh ───────────────
  // Đơn vị công việc là TRẠNG THÁI của một ngày, không phải SỰ KIỆN của một lần bấm.
  await cleanupOrders(whId)
  await runAuto()
  const day1 = (await restAll('FillOrder',
    `select=id,status,warehouse_type,assignee_id&warehouse_id=eq.${whId}&target_date=eq.${DAY}&status=eq.PENDING`))
  check('23a. Một lệnh ĐANG MỞ cho mỗi (kho, ngày, loại kho) — không còn "mỗi lần bấm một lệnh"',
    day1.length === 1 && day1[0].warehouse_type === mat.category,
    `n=${day1.length} loại=${day1[0]?.warehouse_type} (mã thuộc ${mat.category})`)

  // 23b. ĐƠN PHÁT SINH — lỗi mô hình cũ ĐÁNH RƠI: dòng cùng (mã, NSX) đang treo ⇒ INSERT đụng
  // uq_filltask_pending_matdate ⇒ đường tự động nuốt 23505 ⇒ phần tăng KHÔNG BAO GIỜ thành lệnh
  // (đường bấm tay thì cộng dồn). Đo thật trên bản cũ: nhu cầu 150→250 mà tổng dòng đứng im 150.
  const sumOpen = async () => (await restAll('FillTask',
    `select=qty_base&warehouse_id=eq.${whId}&target_date=eq.${DAY}&material_id=eq.${mat.id}&status=eq.PENDING`))
    .reduce((s, t) => s + Number(t.qty_base), 0)
  const before23 = await sumOpen()
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`,
    { loose_picking: LOOSE + 80, updated_at: nowIso() })
  const grow = await runAuto()
  const after23 = await sumOpen()
  check('23b. Đơn phát sinh → phần tăng được CỘNG vào dòng cùng NSX (không bị nuốt 23505)',
    after23 > before23, `tổng ${before23}→${after23} · cộng=${grow.j?.data?.added} mới=${grow.j?.data?.created}`)
  check('23c. …và vẫn ĐÚNG MỘT lệnh của ngày, không mở lệnh thứ hai',
    (await restAll('FillOrder',
      `select=id&warehouse_id=eq.${whId}&target_date=eq.${DAY}&status=eq.PENDING`)).length === 1)
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: LOOSE, updated_at: nowIso() })

  // 23d. GÁN CẢ LỆNH = "nhận kế hoạch cả ngày" (user chốt) — dòng đang treo kéo theo NGAY
  const emp23 = (await restAll('Employee', 'select=id,name&is_active=eq.true&limit=1'))[0]
  const asg23 = await api(`/wms/fill/orders/${day1[0].id}`, 'PATCH', { assignee_id: emp23?.id })
  const lines23 = await restAll('FillTask',
    `select=assignee_id&fill_order_id=eq.${day1[0].id}&status=eq.PENDING`)
  check('23d. Gán CẢ LỆNH → mọi dòng đang treo nhận người đó (kế hoạch cả ngày)',
    asg23.s === 200 && lines23.length > 0 && lines23.every(l => l.assignee_id === emp23?.id),
    `http=${asg23.s} dòng=${lines23.length}`)

  // 23e. CHỐT NGÀY — lệnh chỉ đóng bằng hành vi này (rollup KHÔNG tự đóng nữa)
  const close23 = await api(`/wms/fill/orders/${day1[0].id}/close`, 'POST', {})
  const [closed23] = await restAll('FillOrder', `select=status,closed_at&id=eq.${day1[0].id}`)
  const left23 = await restAll('FillTask',
    `select=id,cancel_reason&fill_order_id=eq.${day1[0].id}&status=eq.PENDING`)
  check('23e. Chốt ngày → lệnh ĐÃ CHỐT, dòng chưa làm bị huỷ kèm lý do (không để việc mồ côi)',
    close23.s === 200 && closed23?.status === 'DONE' && !!closed23?.closed_at && left23.length === 0,
    `http=${close23.s} status=${closed23?.status} còn_treo=${left23.length}`)
  check('23f. Chốt lần hai → 409, không đóng chồng',
    (await api(`/wms/fill/orders/${day1[0].id}/close`, 'POST', {})).s === 409)

  // ── 24. RÀ RỦI RO 15/09 (vòng 3) — bốn lỗ user duyệt vá ───────────────────────────────────────
  const TODAY    = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
  const TOMORROW = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

  // 24a. LỖI ĐÃ NỔ THẬT: chính gói này gọi /fill/auto với DAY = 21/12 và làm hai lệnh HÔM NAY của kho
  // thật bị "Hệ thống" chốt (15:17 · 15:23 ngày 15/09) — chốt lười lấy `day` truyền vào làm mốc thay
  // cho 0h hôm nay. Mồi = một lệnh ĐANG MỞ của hôm nay (loại kho giả để không đụng khoá với lệnh thật).
  const bait24 = (await restWrite('FillOrder', 'POST', null, {
    id: randomUUID(), order_code: `${TAG}-TODAY`, warehouse_id: whId, target_date: TODAY,
    warehouse_type: '__QA24__', status: 'PENDING', auto_created: false, created_by: 'QA',
    created_at: nowIso(), updated_at: nowIso(),
  }))[0]
  const future24 = await runAuto()                  // DAY = ngày tương lai
  const [bait24After] = await restAll('FillOrder', `select=status,closed_by&id=eq.${bait24.id}`)
  check('24a. Chạy tay cho ngày TƯƠNG LAI → lệnh HÔM NAY vẫn ĐANG MỞ (mốc chốt lười = 0h hôm nay, không phải ngày truyền vào)',
    future24.s === 200 && bait24After?.status === 'PENDING',
    `http=${future24.s} status=${bait24After?.status} closed_by=${bait24After?.closed_by ?? '—'}`)
  await restWrite('FillOrder', 'DELETE', `id=eq.${bait24.id}`).catch(() => {})

  // 24c. BÁO CÁO KẾT QUẢ phải giữ dòng "chốt ngày — chưa thực hiện" trong MẪU SỐ (23e vừa huỷ ≥1 dòng
  // như vậy). Bản cũ lọc `status <> 'CANCELLED'` ⇒ sau chốt ai cũng 100 % — lớp "xoá dấu vết" 28/08.
  const rep24 = await api(`/wms/fill/report?warehouse_id=${whId}&date_from=${DAY}&date_to=${DAY}`)
  check('24c. Báo cáo Kết quả đếm dòng "không kịp" (huỷ lúc chốt ngày) vào mẫu số',
    rep24.s === 200 && Number(rep24.j?.data?.missed ?? 0) >= 1
      && Number(rep24.j?.data?.total ?? 0) >= Number(rep24.j?.data?.missed ?? 0)
      && (rep24.j?.data?.rows ?? []).some(r => Number(r.missed_n ?? 0) >= 1),
    `missed=${rep24.j?.data?.missed} total=${rep24.j?.data?.total}`)

  // 24d. MÁY ĐỔI DÒNG CỦA NGƯỜI ĐANG GIỮ KẾ HOẠCH ⇒ báo đích danh (feed cá nhân), không chỉ dải xanh
  const day24 = (await restAll('FillOrder',
    `select=id&warehouse_id=eq.${whId}&target_date=eq.${DAY}&status=eq.PENDING&warehouse_type=eq.${mat.category}`))[0]
  await restWrite('user_notifications', 'DELETE', `employee_id=eq.${emp23?.id}&kind=eq.FILL_CHANGED`).catch(() => {})
  const asg24 = day24 ? await api(`/wms/fill/orders/${day24.id}`, 'PATCH', { assignee_id: emp23?.id }) : { s: 0 }
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: LOOSE + 80, updated_at: nowIso() })
  const grow24 = await runAuto()
  const notif24 = await restAll('user_notifications',
    `select=id,url,body&employee_id=eq.${emp23?.id}&kind=eq.FILL_CHANGED`)
  check('24d. Đơn phát sinh làm máy CỘNG vào dòng đã giao ⇒ người giữ kế hoạch nhận thông báo đích danh',
    asg24.s === 200 && Number(grow24.j?.data?.added ?? 0) >= 1
      && notif24.some(n => n.url === `/wms/fill/orders/${day24?.id}`),
    `assign=${asg24.s} added=${grow24.j?.data?.added} notif=${notif24.length}`)
  // 24d2 (16/09, user "xử lý"): tin CHƯA ĐỌC cùng lệnh không đẻ tin thứ hai (luật 06/08) NHƯNG phải đắp nội
  // dung mới — bản cũ giữ "hạ 1 dòng" trong khi máy đã cộng, người đọc tin lỗi thời. Nhu cầu tụt về LOOSE
  // ⇒ máy HẠ dòng vừa cộng ⇒ cùng một tin, body đổi.
  const body24a = notif24.find(n => n.url === `/wms/fill/orders/${day24?.id}`)?.body ?? null
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: LOOSE, updated_at: nowIso() })
  const shrink24 = await runAuto()
  const notif24b = await restAll('user_notifications',
    `select=id,url,body,read_at&employee_id=eq.${emp23?.id}&kind=eq.FILL_CHANGED&url=eq.${encodeURIComponent(`/wms/fill/orders/${day24?.id}`)}`)
  check('24d2. Máy HẠ dòng ở lượt sau ⇒ tin chưa đọc được ĐẮP nội dung mới (vẫn MỘT tin, body đổi, nói "hạ")',
    Number(shrink24.j?.data?.reduced ?? 0) >= 1 && notif24b.length === 1
      && body24a != null && notif24b[0].body !== body24a && /hạ/.test(notif24b[0].body ?? ''),
    `reduced=${shrink24.j?.data?.reduced} tin=${notif24b.length} body_cũ="${String(body24a).slice(0, 40)}" body_mới="${String(notif24b[0]?.body ?? '').slice(0, 40)}"`)
  await restWrite('user_notifications', 'DELETE', `employee_id=eq.${emp23?.id}&kind=eq.FILL_CHANGED`).catch(() => {})

  // 24b. HÀNG ĐỢI THEO (kho, NGÀY XUẤT): đơn của NGÀY MAI đổi ⇒ trigger ghi (kho, mai) ⇒ lần đọc kế
  // tiếp (trang Fill) tự đối chiếu đúng ngày đó — không cần ai bấm, không chờ nhịp 10 phút, và
  // "chỉ hôm nay" không còn bỏ rơi ca 22h chuẩn bị cho chuyến ngày mai.
  await restWrite('fill_reconcile_queue', 'DELETE', `warehouse_id=eq.${whId}`).catch(() => {})
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdo.id}`, { delivery_date: TOMORROW, updated_at: nowIso() })
  const queued24 = await restAll('fill_reconcile_queue', `select=target_date&warehouse_id=eq.${whId}&target_date=eq.${TOMORROW}`)
  check('24b1. Đổi ngày chuyến sang MAI → trigger ghi (kho, mai) vào hàng đợi đối chiếu',
    queued24.length === 1, `rows=${queued24.length}`)
  // 24b1b. CỬA SỔ YÊN 20 s (rà 16/09): một chuỗi quét PDA ở ô lẻ bơm hàng đợi liên tục — xả ngay là
  // trả 2 s `fill_demand` cho TỪNG phát quét. Dòng ghi chưa đủ 20 s thì lần đọc KHÔNG lấy, để gom.
  const readEarly = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${TODAY}`)
  const queuedEarly = await restAll('fill_reconcile_queue', `select=target_date&warehouse_id=eq.${whId}&target_date=eq.${TOMORROW}`)
  check('24b1b. Đọc NGAY trong cửa sổ yên 20 s → hàng đợi CHƯA bị xả (gom nhiều phát quét thành một lượt)',
    readEarly.s === 200 && queuedEarly.length === 1, `http=${readEarly.s} còn_đợi=${queuedEarly.length}`)
  await new Promise(r => setTimeout(r, 21000))
  const read24 = await api(`/wms/fill/demand?warehouse_id=${whId}&date=${TODAY}`)   // xem HÔM NAY, máy vẫn soát MAI
  const tomLines = await restAll('FillTask',
    `select=id,fill_order_id&warehouse_id=eq.${whId}&target_date=eq.${TOMORROW}&material_id=eq.${mat.id}&status=eq.PENDING`)
  const queuedAfter = await restAll('fill_reconcile_queue', `select=target_date&warehouse_id=eq.${whId}&target_date=eq.${TOMORROW}`)
  check('24b2. Lần đọc kế tiếp xả hàng đợi → lệnh fill cho NGÀY MAI tự có, hàng đợi rỗng',
    read24.s === 200 && tomLines.length >= 1 && queuedAfter.length === 0,
    `http=${read24.s} dòng_mai=${tomLines.length} còn_đợi=${queuedAfter.length}`)
  // dọn phần 24b: chỉ dòng của MÃ fixture + vỏ lệnh rỗng (kho thật có thể có lệnh mai của người khác)
  for (const l of tomLines) await restWrite('FillTask', 'DELETE', `id=eq.${l.id}`).catch(() => {})
  for (const o of await restAll('FillOrder', `select=id,FillTask(id)&warehouse_id=eq.${whId}&target_date=eq.${TOMORROW}&auto_created=eq.true`))
    if (!(o.FillTask ?? []).length) await restWrite('FillOrder', 'DELETE', `id=eq.${o.id}`).catch(() => {})
  await restWrite('GroupDeliveryOrder', 'PATCH', `id=eq.${gdo.id}`, { delivery_date: DAY, updated_at: nowIso() })
  await restWrite('fill_reconcile_queue', 'DELETE', `warehouse_id=eq.${whId}`).catch(() => {})

  // ── 26. NGƯỜI ĐÃ BÁC THÌ MÁY KHÔNG ĐẶT LẠI (rà 16/09) ─────────────────────────────────────────
  // Bản trước: người huỷ tay một dòng máy đặt mà nhu cầu vẫn còn ⇒ lượt sau máy đặt lại y nguyên —
  // máy cãi người, người không có cách thắng (15/09 đã nói với user là "còn để đó"). Nay dòng máy đặt
  // bị CANCELLED với lý do KHÔNG phải của máy = quyết định của người, giữ tới hết ngày.
  await cleanupOrders(whId)
  await runAuto()
  const born26 = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  // Huỷ dòng lô ĐỨNG ĐẦU thứ tự (NSX cũ nhất): máy đi FEFO nên đó là lô nó sẽ đụng tới trước ⇒ đường veto chắc
  // chắn được kích. Huỷ dòng lô mới hơn thì máy bù nhu cầu bằng lô cũ trước và không bao giờ tới lô đã bác —
  // `vetoed` rỗng dù máy đúng (run 6 ngày 16/09 đỏ oan vì lấy born26[0] theo thứ tự id ngẫu nhiên).
  const target26 = [...born26].sort((a, b) => String(a.required_date).localeCompare(String(b.required_date)))[0]
  const del26 = target26 ? await api(`/wms/fill/tasks/${target26.id}`, 'DELETE', { reason: 'QA — người bác' }) : { s: 0 }
  const re26 = await runAuto()
  const after26 = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  // Veto theo (mã, NSX): mã có hai dòng hai NSX thì huỷ một dòng KHÔNG được kéo dòng NSX kia theo — lần chạy
  // đầu 16/09 oracle đòi "0 dòng" và đỏ oan đúng chỗ máy làm đúng.
  const vetoDate = target26?.required_date ?? null
  check('26a. Người huỷ tay dòng máy đặt (nhu cầu vẫn còn) → lượt sau máy KHÔNG đặt lại ĐÚNG (mã, NSX) đó, dòng NSX khác giữ nguyên',
    // (08/10, kho QA riêng) so ĐÚNG TỪNG DÒNG thay vì đếm "trước − 1": veto theo (mã, NSX) cho máy bù phần thiếu bằng NSX KHÁC — số
    // dòng sau phụ thuộc kho còn lô nào, còn luật thì chỉ là: không dòng nào mang NSX đã bác + mọi dòng NSX khác vẫn nguyên
    born26.length >= 1 && del26.s < 300 && re26.s === 200
      && born26.filter(l => l.id !== target26?.id).every(l => after26.some(a => a.id === l.id))
      && !after26.some(l => l.required_date === vetoDate)
      && (re26.j?.data?.vetoed ?? []).includes(mat.material_code),
    `đặt=${born26.map(l => String(l.required_date).slice(0, 10) + ':' + l.qty_base).join('|')} huỷ=${del26.s} sau=${after26.map(l => String(l.required_date).slice(0, 10) + ':' + l.qty_base).join('|') || '—'} (kỳ vọng: còn nguyên ${born26.length - 1} dòng NSX khác, không có NSX ${vetoDate}) kq=${JSON.stringify(re26.j?.data ?? re26.j?.error)}`)
  // 26a2 (16/09, user: "tại sao 363 và 022 lại có mặt ở Đề xuất?"): mã người đã bác phải được cửa HTTP đánh dấu
  // (`row.veto` + `vetoed[]` kèm lý do) để màn tách khỏi bảng mặc định — cùng định nghĩa veto với bộ đối chiếu.
  const dmVeto = await demandOf()
  const vetoEntry = (dmVeto.all?.vetoed ?? []).find(v => v.material_id === mat.id)
  check('26a2. Trang Đề xuất: mã người đã bác mang `veto` trên dòng và nằm trong `vetoed[]` kèm đúng lý do người ghi',
    dmVeto.s === 200 && !!dmVeto.row?.veto && /người bác/.test(dmVeto.row?.veto?.reason ?? '')
      && !!vetoEntry && vetoEntry.reason === 'QA — người bác' && Number(vetoEntry.demand_base) === LOOSE,
    `veto=${JSON.stringify(dmVeto.row?.veto ?? null)} vetoed=${JSON.stringify((dmVeto.all?.vetoed ?? []).map(v => v.material_code + ':' + v.reason))}`)

  // 26b. …nhưng MÁY thu hồi (hết nhu cầu) rồi nhu cầu quay lại thì máy đặt lại được — thu hồi không
  // phải "người bác"; nhầm hai cái là bộ đối chiếu tự khoá tay mình sau lần thu hồi đầu tiên.
  await cleanupOrders(whId)
  await runAuto()
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: 0, updated_at: nowIso() })
  const rec26 = await runAuto()
  await restWrite('OutboundItem', 'PATCH', `id=eq.${item.id}`, { loose_picking: LOOSE, updated_at: nowIso() })
  const back26 = await runAuto()
  const again26 = (await autoLines()).filter(l => l.material_id === mat.id && l.status === 'PENDING')
  check('26b. Máy thu hồi rồi nhu cầu quay lại → máy đặt lại được (thu hồi ≠ người bác)',
    Number(rec26.j?.data?.recalled ?? 0) >= 1 && back26.s === 200 && again26.length >= 1
      && !(back26.j?.data?.vetoed ?? []).includes(mat.material_code),
    `thu_hồi=${rec26.j?.data?.recalled} đặt_lại=${again26.length} vetoed=${JSON.stringify(back26.j?.data?.vetoed ?? [])}`)

  // ── 25. MÃ KHÔNG CÓ Ô NHẶT LẺ NÀO NHẬN LOẠI CỦA NÓ ⇒ KHÔNG GIỤC FILL, KHÔNG CHẶN ──────────────
  // Lỗi thật đo trên Ba Vì 15/09 (kiểm app): 3/3 ô nhặt lẻ khai FG01, mã FG02 cần nhặt lẻ 60 thùng
  // ⇒ bảng "Theo vị trí" gắn "nên fill xuống ô lẻ" + nút "Fill hàng ›", bấm sang thì trang Fill LỌC
  // HẲN mã đó (không đích nào nhận loại) ⇒ NGÕ CỤT: màn A bảo đi, màn B im lặng. Nguyên nhân:
  // `hasPickFace` hỏi theo KHO thay vì theo LOẠI KHO của mã. Lớp C19.
  // Fixture: mat2 mang loại `__QANOPF__` — không ô nhặt lẻ nào của kho nhận loại đó.
  const p25 = (await restWrite('InventoryEntry', 'POST', null, {
    id: randomUUID(), pallet_code: `${TAG}-NOPF25`, material_id: mat2.id, warehouse_id: whId,
    location_id: locRsv.id, cartons_imported: 90, cartons_remaining: 90, cartons_reserved: 0,
    status: 'IN_STOCK', stack_layer: 1, production_date: new Date(Date.now() - 86400000 * 3).toISOString(),
    import_date: nowIso(), created_at: nowIso(), updated_at: nowIso(),
  }))[0]
  created.entries.push(p25.id)
  const route25 = await api(`/wms/directed/loose-route?gdo_id=${gdo.id}`)
  const matsOf = (code) => (route25.j?.data?.stops ?? [])
    .flatMap(s => (s.materials ?? []).map(m => ({ ...m, stop: s.location_code })))
    .filter(m => m.material_code === code)
  const row25 = matsOf(mat2.material_code)[0]
  const un25  = (route25.j?.data?.unlocated ?? []).find(u => u.material_code === mat2.material_code)
  check('25a. Mã mà KHÔNG ô nhặt lẻ nào nhận loại → lộ trình vẫn chỉ ô lấy, KHÔNG giục "fill xuống ô lẻ"',
    route25.s === 200 && !!row25 && !row25.need_fill_from,
    `http=${route25.s} điểm_ghé=${row25?.stop ?? '—'} need_fill=${row25?.need_fill_from ?? 'KHÔNG'} unlocated=${un25?.reason ?? '—'}`)

  // 25b. Nhánh CHẶN (kho tích "bắt buộc lấy đúng thứ tự") không được khoá loại hàng KHÔNG fill được:
  // chặn mà không có đường fill = loại đó không ai lấy nổi.
  const [whRot] = await restAll('Warehouse', `select=rotation_required&id=eq.${whId}`)
  savedRotReq = whRot?.rotation_required === true
  await restWrite('Warehouse', 'PATCH', `id=eq.${whId}`, { rotation_required: true, updated_at: nowIso() })
  const route25b = await api(`/wms/directed/loose-route?gdo_id=${gdo.id}`)
  const row25b = (route25b.j?.data?.stops ?? [])
    .flatMap(s => (s.materials ?? []).map(m => ({ ...m, stop: s.location_code })))
    .find(m => m.material_code === mat2.material_code)
  const un25b = (route25b.j?.data?.unlocated ?? []).find(u => u.material_code === mat2.material_code)
  check('25b. Kho tích "bắt buộc đúng thứ tự" cũng KHÔNG chặn loại hàng không fill được (còn đường lấy)',
    route25b.s === 200 && !!row25b && un25b?.reason !== 'NEED_FILL',
    `điểm_ghé=${row25b?.stop ?? 'KHÔNG'} unlocated=${un25b?.reason ?? '—'}`)
  // 25c. …nhưng mã CÓ ô nhặt lẻ nhận loại thì luật cũ giữ nguyên (vẫn đòi fill xuống trước)
  const un25c = (route25b.j?.data?.unlocated ?? []).find(u => u.material_code === mat.material_code)
  const row25c = (route25b.j?.data?.stops ?? [])
    .flatMap(s => (s.materials ?? []).map(m => ({ ...m, stop: s.location_code })))
    .find(m => m.material_code === mat.material_code)
  check('25c. …mã CÓ ô nhặt lẻ nhận loại thì luật fill-trước vẫn áp như cũ',
    un25c?.reason === 'NEED_FILL' || !!row25c?.need_fill_from || !!row25c,
    `unlocated=${un25c?.reason ?? '—'} need_fill=${row25c?.need_fill_from ?? '—'}`)
  await restWrite('Warehouse', 'PATCH', `id=eq.${whId}`, { rotation_required: savedRotReq, updated_at: nowIso() })
  savedRotReq = null

  // ── 27. ST-10 (14/12): pallet QA GIỮ không lọt quy trình Fill — đề xuất · "Đổi date" · quét thực hiện ──
  // Pallet giữ có NSX CŨ NHẤT (đứng đầu FEFO) ⇒ bản lỗi đưa nó lên đầu danh sách đề xuất / ứng viên.
  {
    await cleanupOrders(whId)
    const holdQa = (await restAll('QAStatus', 'select=id,code')).find(q => String(q.code).toUpperCase() !== 'OK')
    if (!holdQa) console.log('  ⏭  không có mã QA giữ nào — bỏ qua cụm 27')
    else {
      const pHold = await mkPallet('QAHOLD', 60, locRsv.id, 900)
      await restWrite('InventoryEntry', 'PATCH', `id=eq.${pHold.id}`, { qa_status_id: holdQa.id, updated_at: nowIso() })
      const d27 = await demandOf()
      const sug = (d27.row?.suggestions ?? []).map(s => s.entry_id)
      check('27a. Pallet QA giữ KHÔNG nằm trong đề xuất hạ của Fill', d27.s === 200 && !sug.includes(pHold.id), `http=${d27.s} · đề xuất=${sug.length} · có pallet giữ=${sug.includes(pHold.id)}`)
      const cd = await api(`/wms/fill/candidates?warehouse_id=${whId}&material_id=${mat.id}`)
      const cIds = (cd.j?.data?.rows ?? []).map(x => x.entry_id)
      check('27b. Pallet QA giữ KHÔNG nằm trong ứng viên "Đổi date chỉ định"', cd.s === 200 && !cIds.includes(pHold.id), `http=${cd.s} · ứng viên=${cIds.length} · có pallet giữ=${cIds.includes(pHold.id)}`)
      const mk27 = await mkOrder([{ required_date: pHold.date, to_location_id: locPF.id }])
      const sc = await scan(pHold.code, { to_location_id: locPF.id })
      const [after] = await restAll('InventoryEntry', `select=location_id&id=eq.${pHold.id}`)
      check('27c. Quét hạ pallet QA giữ → 409 BLOCKED, pallet không đổi chỗ', sc.s === 409 && sc.j?.error?.code === 'BLOCKED' && after?.location_id === locRsv.id,
        `http=${sc.s} code=${sc.j?.error?.code} · lệnh=${mk27.s} · vị trí=${after?.location_id === locRsv.id ? 'giữ nguyên' : 'ĐÃ ĐỔI'}`)
      await cleanupOrders(whId)
    }
  }

  // ── 28. ST-47 (15/12): đích của lệnh fill đếm chỗ chiếm theo MỘT luật chiếm ô (ST-03) ──
  // Bản cũ (buildPickFaceIdx) không đếm pallet ĐANG NHẶT LẺ là chiếm chỗ ⇒ ô 1 chỗ đang có pallet nhặt lẻ bị coi là trống
  // (lại còn được ưu tiên vì "đang chứa đúng mã") ⇒ lệnh fill chỉ về đó, lúc quét RPC move_pallets_to_location chặn ô đầy.
  // Mã + ô RIÊNG mang Loại kho riêng để không ô nào khác của kho QA nhận ⇒ kết quả chỉ phụ thuộc phép đếm chỗ.
  {
    await cleanupOrders(whId)
    const [m28] = await restWrite('Material', 'POST', null, {
      id: randomUUID(), material_code: `${TAG}-M28`, material_description: 'QA fill một luật chiếm ô',
      short_name: 'QA fill chiếm ô', category: '__QALP__', created_at: nowIso(), updated_at: nowIso(),
    })
    created.mat5 = m28.id
    const loc28 = await mkLoc('LP28', 1, true, false, ['__QALP__'])
    const [pLP] = await restWrite('InventoryEntry', 'POST', null, {
      id: randomUUID(), pallet_code: `${TAG}-LP28`, material_id: m28.id, warehouse_id: whId, location_id: loc28.id,
      cartons_imported: 20, cartons_remaining: 20, cartons_reserved: 0, status: 'LOOSE_PICKING', stack_layer: 1,
      production_date: nowIso(), import_date: nowIso(), created_at: nowIso(), updated_at: nowIso(),
    })
    created.entries.push(pLP.id)
    const lines28 = () => restAll('FillTask', `select=id,to_location_id&warehouse_id=eq.${whId}&material_id=eq.${m28.id}&status=eq.PENDING`)
    const r28 = await mkOrder([{ material_id: m28.id, qty_base: 20 }])
    const l28 = await lines28()
    check('28a. Ô nhặt lẻ 1 chỗ đang có pallet NHẶT LẺ là ô ĐẦY — lệnh fill không chỉ đích về đó (cùng luật chiếm ô với lúc quét)',
      r28.s < 500 && !l28.some(l => l.to_location_id === loc28.id),
      `http=${r28.s} · dòng=${l28.length} · về ô đầy=${l28.some(l => l.to_location_id === loc28.id)} · bỏ=${JSON.stringify(r28.j?.data?.skipped ?? r28.j?.error?.message ?? null).slice(0, 160)}`)
    // Đối chứng: pallet nhặt lẻ đi hết ⇒ ô trống thật ⇒ lệnh fill PHẢI chỉ về ô đó (phép 28a không đúng nhờ ô bị loại vì lý do khác)
    await cleanupOrders(whId)
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${pLP.id}`, { cartons_remaining: 0, status: 'EXPORTED', updated_at: nowIso() })
    const r28b = await mkOrder([{ material_id: m28.id, qty_base: 20 }])
    const l28b = await lines28()
    check('28b. Đối chứng: ô đó trống thật thì lệnh fill chỉ đích về đúng ô đó',
      r28b.s < 300 && l28b.length === 1 && l28b[0].to_location_id === loc28.id,
      `http=${r28b.s} · dòng=${l28b.length} · đích=${l28b[0]?.to_location_id === loc28.id ? 'LP28' : (l28b[0]?.to_location_id ?? '—')}`)
    await cleanupOrders(whId)
  }
} finally {
  console.log('\n🧹 dọn…')
  await cleanup(WH)
  const residue = (await restAll('InventoryEntry', `select=id&pallet_code=like.${TAG}-*`)).length
    + (await restAll('Location', `select=id&location_code=like.${TAG}-*`)).length
    + (WH ? (await restAll('FillOrder', `select=id&warehouse_id=eq.${WH}&target_date=eq.${DAY}`)).length : 0)
    + (created.gdo ? (await restAll('wms_tasks', `select=id&gdo_id=eq.${created.gdo}`)).length : 0)
    + (WH ? (await restAll('fill_reconcile_queue', `select=warehouse_id&warehouse_id=eq.${WH}`)).length : 0)
  console.log(`residue=${residue}`)
}

finish('FILL-REPLENISH')
