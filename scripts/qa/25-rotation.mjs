// GÓI 25 — NGUYÊN TẮC LUÂN CHUYỂN FEFO/FIFO/LIFO (14/08). Luật "bug chết hai lần" cho lớp lỗi
// đã đo được ngày 14/08: luật "pallet nào nên lấy trước" tồn tại 4 BẢN CHÉP TAY khác nhau —
// cột "Vị trí lấy" sắp theo %Date (tức HSD), 3 màn quét so production_date (tức NSX), và nền so
// sánh của cảnh báo hẹp hơn tập pallet thật sự lấy được. Hàng cùng mã khác NCC có shelf-life khác
// nhau ⇒ hai bản chỉ vào HAI pallet khác nhau là chuyện thường. Thêm nữa gợi ý KHÔNG lọc pallet bị
// QA giữ, mà lúc quét thì chặn — công nhân đi tới nơi mới biết không lấy được.
//
// Fixture cố tình dựng ca mà FEFO và FIFO TRẢ LỜI KHÁC NHAU (pallet NSX mới nhưng HSD ngắn nhất):
// nếu ai đó lỡ gộp hai khái niệm lại làm một, gói này đỏ ngay.
//
// 16 phép kiểm: FEFO chọn đúng HSD ngắn nhất · FIFO chọn đúng NGÀY NHẬP sớm nhất (KHÁC pallet FEFO, KHÁC pallet NSX cũ nhất — 18/11) ·
// [14..15] đơn có %Date yêu cầu: pallet không đạt bị LOẠI khỏi đề cử (không kẹt 2 luật) ·
// pallet QA giữ không bao giờ được đề cử · quét đúng thứ tự = không vi phạm · kho chỉ-cảnh-báo
// KHÔNG chặn · kho bắt-buộc chặn khi thiếu lý do · mã lý do bậy bị từ chối · có lý do thì qua và
// GHI VẾT đủ 4 cột · cột gợi ý không liệt kê vị trí của pallet QA · dòng ghi lưu đúng nguyên tắc
// đang hiệu lực · [11..13] HÀNG DƯ sau khi bốc đặt sang ô khác phải theo QUY TẮC CẤT của kho
// (cảnh báo / chặn theo mức), còn "Giữ chỗ cũ" thì không bao giờ bị chặn.
// usage: node scripts/qa/25-rotation.mjs
import { farDay, login, api, check, finish, restAll, restWrite } from './lib.mjs'
import { randomUUID } from 'crypto'

const TAG = 'QA-ROTATION'
console.log('── GÓI ROTATION (nguyên tắc luân chuyển) ──')
await login()

const nowIso = () => new Date().toISOString()
const vnDate = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const created = { locs: [], entries: [], gdo: null, do: null, items: [] }
let whId = null
// KHO RIÊNG CỦA GÓI (08/10, C49 lặp). Bản cũ MƯỢN một kho thật bất kỳ (`anyEntry.warehouse_id` — thường là Ba Vì), ép nó về THỦ CÔNG
// + đổi luân chuyển / luật cất suốt lượt đo rồi trả bản sao lưu ở cuối: trong lúc chạy người dùng thật mất chế độ Hướng dẫn, lượt bị
// ngắt là kho thật kẹt giá trị QA, và lượt sau chụp chính giá trị QA đó làm "gốc". Mã kho bắt đầu `QA` (bất biến 00 [11b] bỏ qua).
const WH_CODE = 'QAROTWH'

async function cleanup() {
  for (const id of created.items) await restWrite('OutboundScanEntry', 'DELETE', `item_id=eq.${id}`)
  for (const id of created.items) await restWrite('OutboundItem', 'DELETE', `id=eq.${id}`)
  if (created.do)  await restWrite('OutboundDelivery', 'DELETE', `id=eq.${created.do}`)
  if (created.gdo) await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${created.gdo}`)
  for (const id of created.entries) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`)
  for (const id of created.locs)    await restWrite('Location', 'DELETE', `id=eq.${id}`)
  await sweepWarehouse()
}
// Kho QA của lượt trước (hỏng giữa chừng) + mọi thứ trong nó → dọn trước (fixture phải TỰ HỒI PHỤC)
async function sweepWarehouse() {
  for (const w of await restAll('Warehouse', `select=id&code=eq.${WH_CODE}`)) {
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
    await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`).catch(() => {})
  }
}
for (const [t, col] of [['InventoryEntry', 'pallet_code'], ['Location', 'location_code']]) {
  const olds = await restAll(t, `select=id&${col}=like.${TAG}-*`)
  for (const o of olds) await restWrite(t, 'DELETE', `id=eq.${o.id}`)
}
await sweepWarehouse()

try {
  // ── Fixture ────────────────────────────────────────────────────────────────
  const [whQa] = await restWrite('Warehouse', 'POST', null, {
    id: randomUUID(), code: WH_CODE, name: 'QA luân chuyển (bộ kiểm tự dùng)', warehouse_type: 'CENTRAL', inventory_mode: 'QR',
    require_gate_on_start: false, require_weigh_on_start: false, is_active: true, work_mode: 'MANUAL',
    rotation_principle: 'FEFO', rotation_required: false, updated_at: nowIso(),
  })
  whId = whQa.id

  // MÃ dùng cho fixture phải KHÔNG CÓ tồn sống nào khác trong kho này.
  // VÌ SAO (bug của chính gói này, đo 21/08): trước đây gói lấy luôn `anyEntry.material_id`, tức MỘT
  // MÃ TUỲ Ý đang có tồn — rồi dựng 3 pallet với ngày CỐ ĐỊNH và khẳng định pallet SHORT là "HSD
  // ngắn nhất". Khẳng định đó chỉ đúng khi mã đó không có lô nào cũ hơn. Nó xanh nhiều tháng vì
  // `limit=1` KHÔNG có ORDER BY nên vô tình luôn bốc đúng một mã "sạch" — cho tới khi
  // `ALTER COLUMN TYPE` (migration 20260821h) GHI LẠI TOÀN BẢNG làm đổi thứ tự dòng vật lý ⇒ bốc
  // phải mã có lô NSX 14/07 (HSD suy ra 28/08, sớm hơn 01/12 của fixture) ⇒ 4 phép kiểm FEFO đỏ
  // dù engine trả lời HOÀN TOÀN ĐÚNG.
  // Nay chọn mã TRỐNG tồn ⇒ fixture là TOÀN BỘ tập ứng viên ⇒ kết quả tất định, không phụ thuộc
  // dữ liệu nền (staging giữ ~150k dòng seed vĩnh viễn nên "dữ liệu nền" chỉ ngày càng dày).
  const liveMatIds = new Set((await restAll('InventoryEntry',
    `select=material_id&warehouse_id=eq.${whId}&cartons_remaining=gt.0`)).map(r => r.material_id))
  const cands = await restAll('Material',
    'select=id,material_code,category,shelf_life_days&is_active=is.true&is_non_stock=not.is.true'
    + '&category=not.is.null&order=material_code&limit=1000')
  const mat = cands.find(m => !liveMatIds.has(m.id))
  if (!mat) {
    check('tìm được mã TRỐNG tồn để dựng fixture tất định', false,
      `${cands.length} mã ứng viên đều đang có tồn ở kho ${whId}`)
    finish('ROTATION'); process.exit()
  }
  // Kho QA chạy THỦ CÔNG (24/09: kho HƯỚNG DẪN sinh việc ghim pallet, và luật 20/09 `rotationCheckOf.excludeEntryIds` cố ý không coi
  // pallet đã ghim cho CHÍNH chuyến là "sai thứ tự" ⇒ [8][9][10][15] đỏ OAN). Gói đo LUÂN CHUYỂN, không đo chỉ dẫn công việc.
  const setRot = (principle, required) =>
    restWrite('Warehouse', 'PATCH', `id=eq.${whId}`, { rotation_principle: principle, rotation_required: required, work_mode: 'MANUAL', updated_at: nowIso() })
  // Luật CẤT đi qua API (backend cache 30s cho hot-path quét — ghi thẳng DB thì luật không hiệu lực)
  const setPut = (enforced) => api(`/masterdata/warehouses/${whId}`, 'PUT', { putaway_enforced: enforced })
  // Cache cấu hình 30s/instance serverless → phải chờ hết cửa sổ mới đo được mức BẮT BUỘC
  const waitConfigSettled = () => new Promise(r => setTimeout(r, 31_000))

  const mkLoc = async (code, extra = {}) => {
    const [row] = await restWrite('Location', 'POST', null, {
      id: randomUUID(), location_code: `${TAG}-${code}`, warehouse_id: whId, max_pallets: 20,
      is_active: true, row: 'QA', shelf: '1', sub_code: `${TAG}-${code}`,
      created_at: nowIso(), updated_at: nowIso(), ...extra,
    })
    created.locs.push(row.id)
    return row.id
  }
  const locMain = await mkLoc('MAIN')
  const locQa   = await mkLoc('QAHOLD')
  const locNoIn1 = await mkLoc('NOIN1', { slot_no_in: true })
  const locNoIn2 = await mkLoc('NOIN2', { slot_no_in: true })

  // Pallet: cố tình để FEFO ≠ FIFO.
  //   OLD  — NSX 2026-01-01, HSD xa (2027-06-01), NHẬP SỚM NHẤT (2026-02-01) → FIFO chọn cái này (18/11: FIFO so NGÀY NHẬP)
  //   SHORT— NSX mới (2026-06-01) nhưng HSD gần nhất (2026-12-01), nhập 2026-07-01 → FEFO chọn cái này
  //   LATEIN — NSX CŨ NHẤT trong số lấy được (2025-12-15) nhưng NHẬP MUỘN NHẤT (2026-08-01), HSD xa nhất → FIFO-theo-NSX (luật cũ)
  //            sẽ chọn nó; FIFO-theo-ngày-nhập thì KHÔNG ⇒ ai lỡ đưa FIFO về NSX là [3] đỏ
  //   HOLD — NSX + HSD đều sớm nhất NHƯNG bị QA giữ → KHÔNG bao giờ được đề cử
  const mkPallet = async (code, qty, locId, prod, exp, qaId = null, imp = vnDate()) => {
    const [row] = await restWrite('InventoryEntry', 'POST', null, {
      id: randomUUID(), pallet_code: `${TAG}-${code}`, material_id: mat.id, warehouse_id: whId,
      location_id: locId, cartons_imported: qty, cartons_remaining: qty, cartons_reserved: 0,
      status: 'IN_STOCK', production_date: prod, expiry_date: exp, qa_status_id: qaId,
      import_date: imp, created_at: nowIso(), updated_at: nowIso(),
    })
    created.entries.push(row.id)
    return row.id
  }
  const [qaHold] = await restAll('QAStatus', 'select=id,code&code=neq.OK&limit=1')
  await mkPallet('OLD',    100, locMain, '2026-01-01', farDay('2027-06-01'), null, '2026-02-01')
  await mkPallet('SHORT',  100, locMain, '2026-06-01', '2026-12-01', null, '2026-07-01')
  await mkPallet('LATEIN', 100, locMain, '2025-12-15', farDay('2027-12-01'), null, '2026-08-01')
  if (qaHold) await mkPallet('HOLD', 100, locQa, '2025-01-01', '2026-01-05', qaHold.id, '2025-02-01')

  // Chuyến ĐANG XUẤT ngày HÔM NAY (luật 02/08: ngày tương lai bị chặn FUTURE_DATE)
  const [gdo] = await restWrite('GroupDeliveryOrder', 'POST', null, {
    id: randomUUID(), group_code: `${TAG}-GDO`, warehouse_id: whId, warehouse_type: mat.category,
    delivery_date: vnDate(), planned_date: vnDate(), status: 'IN_PROGRESS',
    license_plate: 'QAROTATIONXE', started_at: nowIso(), created_at: nowIso(), updated_at: nowIso(),
  })
  created.gdo = gdo.id
  const [dlv] = await restWrite('OutboundDelivery', 'POST', null, {
    id: randomUUID(), gdo_id: gdo.id, delivery_code: `${TAG}-DO`, distributor_name: TAG,
    created_at: nowIso(), updated_at: nowIso(),
  })
  created.do = dlv.id
  const mkItem = async (ordered) => {
    const [row] = await restWrite('OutboundItem', 'POST', null, {
      id: randomUUID(), do_id: dlv.id, material_id: mat.id, material_code_raw: mat.material_code,
      cartons_ordered: ordered, cartons_scanned: 0, loose_picking: 0, status: 'PENDING',
      // Kho fixture (Ba Vì) đang chạy chế độ HƯỚNG DẪN ⇒ cửa quét đòi dòng phải KHAI quy định date
      // trước (luật 10/09, mở rộng 11/09). Gói này đo THỨ TỰ LUÂN CHUYỂN chứ không đo date ⇒ khai
      // "không đòi mốc" là đúng ngữ nghĩa và không đụng tới thứ tự (thứ tự do rotation_principle
      // của kho quyết). Khai ngay tại fixture để gói MIỄN NHIỄM với work_mode của kho dùng chung —
      // đo thật 12/09: một tài khoản mô phỏng bật GUIDED cho Ba Vì là 4 gói đỏ cùng lúc.
      date_rule: { kind: 'FEFO', source: 'MANUAL', set_at: nowIso(), set_by: 'QA 25' },
      created_at: nowIso(), updated_at: nowIso(),
    })
    created.items.push(row.id)
    return row.id
  }
  const itemA = await mkItem(500)

  const checkScan = (itemId, qr) => api(`/wms/outbound/${gdo.id}/items/${itemId}/check-scan`, 'POST', { qr_code: qr })
  const scan = (itemId, body) => api(`/wms/outbound/${gdo.id}/items/${itemId}/scan`, 'POST', body)

  // ── [1] FEFO chọn HSD ngắn nhất ────────────────────────────────────────────
  await setRot('FEFO', false)
  {
    const r = await checkScan(itemA, `${TAG}-OLD`)
    const rot = r.j?.data?.rotation
    check('[1] FEFO: quét pallet HSD xa → báo vi phạm, chỉ sang pallet HSD 2026-12-01',
      r.s === 200 && rot?.principle === 'FEFO' && rot?.violation === true
      && rot?.best_date === '2026-12-01' && rot?.best_pallet_code === `${TAG}-SHORT` && rot?.date_label === 'HSD',
      `http=${r.s} rot=${JSON.stringify(rot)}`)
  }
  {
    const r = await checkScan(itemA, `${TAG}-SHORT`)
    check('[2] FEFO: quét đúng pallet HSD ngắn nhất → KHÔNG vi phạm',
      r.s === 200 && r.j?.data?.rotation?.violation === false,
      `http=${r.s} rot=${JSON.stringify(r.j?.data?.rotation)}`)
  }

  // ── [3] FIFO trả lời KHÁC FEFO (chống gộp 2 khái niệm làm một) ─────────────
  await setRot('FIFO', false)
  {
    const rShort = await checkScan(itemA, `${TAG}-SHORT`)
    const rOld   = await checkScan(itemA, `${TAG}-OLD`)
    const rLate  = await checkScan(itemA, `${TAG}-LATEIN`)
    check('[3] FIFO theo NGÀY NHẬP (18/11): pallet nhập sau thành vi phạm, pallet NHẬP SỚM NHẤT hợp lệ — kể cả pallet NSX cũ nhất mà nhập muộn cũng là vi phạm',
      rShort.j?.data?.rotation?.violation === true && rShort.j?.data?.rotation?.best_pallet_code === `${TAG}-OLD`
      && rShort.j?.data?.rotation?.date_label === 'Ngày nhập' && rShort.j?.data?.rotation?.best_date === '2026-02-01'
      && rOld.j?.data?.rotation?.violation === false
      && rLate.j?.data?.rotation?.violation === true && rLate.j?.data?.rotation?.best_pallet_code === `${TAG}-OLD`,
      `short=${JSON.stringify(rShort.j?.data?.rotation)} old=${JSON.stringify(rOld.j?.data?.rotation)} late=${JSON.stringify(rLate.j?.data?.rotation)}`)
  }

  // ── [4] Pallet bị QA GIỮ không bao giờ được đề cử ──────────────────────────
  await setRot('FEFO', false)
  if (qaHold) {
    const r = await checkScan(itemA, `${TAG}-OLD`)
    const rot = r.j?.data?.rotation
    check('[4] Pallet QA giữ (HSD sớm nhất) KHÔNG được đề cử — lúc quét bị chặn nên đề cử là chỉ sai đường',
      rot?.best_pallet_code === `${TAG}-SHORT` && rot?.best_pallet_code !== `${TAG}-HOLD`,
      `best=${rot?.best_pallet_code}`)
    const sug = await api(`/wms/outbound/${gdo.id}/pick-suggestions`)
    const locs = JSON.stringify(sug.j?.data ?? {})
    check('[5] Cột "Vị trí lấy" không liệt kê vị trí của pallet QA giữ',
      sug.s === 200 && !locs.includes(`${TAG}-QAHOLD`), `http=${sug.s}`)
  } else {
    check('[4] Pallet QA giữ không được đề cử', true, 'BỎ QUA — DB không có QAStatus khác OK')
    check('[5] Cột "Vị trí lấy" bỏ pallet QA giữ', true, 'BỎ QUA — DB không có QAStatus khác OK')
  }

  // ── [6] Kho CHỈ CẢNH BÁO: không được chặn ─────────────────────────────────
  {
    const r = await scan(itemA, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base', leftover_ui: true, leftover_location_id: 'KEEP' })
    check('[6] Kho chỉ-cảnh-báo: quét sai thứ tự VẪN lưu được (không đổi hành vi cũ)',
      r.s === 200 || r.s === 201, `http=${r.s} ${JSON.stringify(r.j?.error ?? '')}`)
    const [se] = await restAll('OutboundScanEntry', `select=rotation_violation,rotation_principle,rotation_best_date,rotation_override_reason&item_id=eq.${itemA}&pallet_code=eq.${TAG}-OLD`)
    check('[7] Ghi VẾT: vi phạm=true, nguyên tắc FEFO, date nên lấy 2026-12-01, không có lý do vượt rào',
      se?.rotation_violation === true && se?.rotation_principle === 'FEFO'
      && se?.rotation_best_date === '2026-12-01' && !se?.rotation_override_reason,
      JSON.stringify(se))
  }

  // ── [8..10] Kho BẮT BUỘC: chặn, đòi lý do đúng danh sách ──────────────────
  await setRot('FEFO', true)
  // ⚠️ setRot ghi THẲNG DB, mà backend cache cấu hình kho 30s cho hot-path quét ⇒ quét ngay
  // vẫn thấy required=false và trả 200. Thiếu bước chờ này thì [8][9][10][15] ĐỎ OAN — gói
  // kêu oan vì chính nó, không phải app hỏng (đo lại 24/09: 2 lượt liên tiếp đỏ y hệt).
  await waitConfigSettled()
  const itemB = await mkItem(500)
  {
    const r = await scan(itemB, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base', leftover_ui: true, leftover_location_id: 'KEEP' })
    check('[8] Kho bắt buộc: quét sai thứ tự mà THIẾU lý do → 422, không ghi gì',
      r.s === 422 && (await restAll('OutboundScanEntry', `select=id&item_id=eq.${itemB}`)).length === 0,
      `http=${r.s} code=${r.j?.error?.code}`)
  }
  {
    const r = await scan(itemB, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base', leftover_ui: true, leftover_location_id: 'KEEP', rotation_override_reason: 'KHONG_CO_MA_NAY' })
    check('[9] Lý do NGOÀI danh sách bị từ chối (không cho gõ tự do → báo cáo mới gom nhóm được)',
      r.s === 422 && (await restAll('OutboundScanEntry', `select=id&item_id=eq.${itemB}`)).length === 0,
      `http=${r.s} code=${r.j?.error?.code}`)
  }
  {
    const r = await scan(itemB, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base', leftover_ui: true, leftover_location_id: 'KEEP', rotation_override_reason: 'BLOCKED' })
    const [se] = await restAll('OutboundScanEntry', `select=rotation_violation,rotation_override_reason&item_id=eq.${itemB}`)
    check('[10] Có lý do hợp lệ → qua được VÀ lưu vết lý do (van xả có dấu vết, không phải cửa mở toang)',
      (r.s === 200 || r.s === 201) && se?.rotation_violation === true && se?.rotation_override_reason === 'BLOCKED',
      `http=${r.s} se=${JSON.stringify(se)}`)
  }

  // ── [14..15] ĐƠN có yêu cầu %Date: pallet KHÔNG ĐẠT bị loại khỏi đề cử (bắt 25/08) ────
  // Đơn đòi %Date ≥ 30 mà pallet HSD ngắn nhất chỉ còn ~8% (quét nó = 400 %Date) → nếu vẫn lấy
  // nó làm "best" thì MỌI pallet đạt yêu cầu đều "sai thứ tự": kho bắt buộc KẸT CỨNG (lượt nào
  // cũng phải xin vượt rào), kho cảnh báo thì ghi vết vi phạm OAN. Best phải = tốt nhất TRONG SỐ
  // pallet đạt %Date của đơn. Ngày 2 pallet mới tính TƯƠNG ĐỐI theo hôm nay để %Date không mục
  // theo thời gian (%Date phụ thuộc NOW, khác các phép so thứ tự phía trên).
  const dPlus = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  await mkPallet('NEAR', 100, locMain, dPlus(-360), dPlus(30))   // FEFO-best tuyệt đối, %Date ≈ 8%
  await mkPallet('GOOD', 100, locMain, dPlus(-45),  dPlus(45))   // %Date = 50%, HSD ngắn nhất TRONG SỐ đạt (today+45 < SHORT/OLD)
  const [itemE] = await restWrite('OutboundItem', 'POST', null, {
    id: randomUUID(), do_id: dlv.id, material_id: mat.id, material_code_raw: mat.material_code,
    cartons_ordered: 500, cartons_scanned: 0, loose_picking: 0, status: 'PENDING',
    date_required: 30, created_at: nowIso(), updated_at: nowIso(),
  })
  created.items.push(itemE.id)
  {
    const r = await checkScan(itemE.id, `${TAG}-GOOD`)
    const rot = r.j?.data?.rotation
    check('[14] Đơn đòi %Date≥30: pallet ~8% bị loại khỏi đề cử — best = HSD ngắn nhất TRONG SỐ đạt, quét nó KHÔNG vi phạm',
      r.s === 200 && rot?.violation === false && rot?.best_pallet_code === `${TAG}-GOOD`,
      `http=${r.s} rot=${JSON.stringify(rot)}`)
    const w = await scan(itemE.id, { qr_code: `${TAG}-GOOD`, cartons_override: 10, qty_semantics: 'base', leftover_ui: true, leftover_location_id: 'KEEP' })
    check('[14b] Kho BẮT BUỘC: lượt quét đó LƯU ĐƯỢC không cần lý do (hết kẹt giữa 2 luật)',
      w.s === 200 || w.s === 201, `http=${w.s} ${JSON.stringify(w.j?.error ?? '')}`)
  }
  {
    const r = await scan(itemE.id, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base', leftover_ui: true, leftover_location_id: 'KEEP' })
    check('[15] Trong số pallet ĐẠT %Date luật vẫn giữ: quét pallet HSD xa hơn → 422 như thường',
      r.s === 422 && String(r.j?.error?.code ?? '').startsWith('ROTATION'),
      `http=${r.s} code=${r.j?.error?.code}`)
  }

  // ── [11..13] HÀNG DƯ SAU KHI BỐC = MỘT LẦN CẤT HÀNG (user chốt 18/08) ─────────────────
  // Bốc không hết rồi mang phần dư sang ô khác thì đó là "đưa hàng vào ô đó" — trước 18/08 cửa này
  // đi thẳng xuống RPC move, không hỏi luật cất, nên ô đánh dấu "không đưa hàng vào" vẫn nhận hàng
  // qua đường xuất. Van an toàn: "Giữ chỗ cũ" KHÔNG bị chấm (pallet đã nằm sẵn đó — chặn là ngõ cụt).
  await setRot('FEFO', false)          // tách khỏi luật luân chuyển: đang đo luật CẤT
  const itemC = await mkItem(500)
  const locOf = async (code) => (await restAll('InventoryEntry',
    `select=location_id&pallet_code=eq.${code}`))[0]?.location_id ?? null
  {
    const r = await scan(itemC, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base',
      leftover_ui: true, leftover_location_id: locNoIn1 })
    check('[11] Kho chỉ CẢNH BÁO: hàng dư vẫn đặt được vào ô "không đưa hàng vào" NHƯNG có cảnh báo',
      (r.s === 200 || r.s === 201) && /không đưa hàng vào/i.test(r.j?.data?.putaway_warning ?? '')
        && (await locOf(`${TAG}-OLD`)) === locNoIn1,
      `http=${r.s} warn=${r.j?.data?.putaway_warning ?? 'KHÔNG có'}`)
  }
  await setPut(['NO_IN']); await waitConfigSettled()
  {
    const r = await scan(itemC, { qr_code: `${TAG}-SHORT`, cartons_override: 10, qty_semantics: 'base',
      leftover_ui: true, leftover_location_id: locNoIn2 })
    check('[12] Kho BẮT BUỘC: gọi THẲNG API vẫn KHÔNG đặt được hàng dư vào ô cấm, pallet đứng yên',
      r.s === 422 && r.j?.error?.code === 'PUTAWAY_VIOLATION'
        && (await locOf(`${TAG}-SHORT`)) === locMain,
      `http=${r.s} code=${r.j?.error?.code} loc=${await locOf(`${TAG}-SHORT`)}`)
  }
  {
    // Pallet OLD đang NẰM ở ô cấm (từ [11]). Nếu "Giữ chỗ cũ" cũng bị chặn thì người quét kẹt:
    // không lưu được lượt quét mà cũng chẳng có cách nào dời pallet đi trong màn quét.
    const itemD = await mkItem(500)   // item MỚI: cùng pallet + cùng item = lượt quét trùng, bị chặn vì lý do khác
    const r = await scan(itemD, { qr_code: `${TAG}-OLD`, cartons_override: 10, qty_semantics: 'base',
      leftover_ui: true, leftover_location_id: 'KEEP' })
    check('[13] "Giữ chỗ cũ" KHÔNG bị chặn dù pallet đang ở chính ô cấm (không tạo ngõ cụt)',
      r.s === 200 || r.s === 201, `http=${r.s} ${JSON.stringify(r.j?.error ?? '')}`)
  }
} catch (e) {
  check('gói chạy không nổ', false, String(e))
} finally {
  await cleanup()
}

finish('ROTATION')
