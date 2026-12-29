// GÓI 22 — SỔ ĐÓNG GÓI ĐIỆN TỬ (11/08; v2 = TRANG SỔ cùng ngày): vòng đời TRANG SỔ
// (mở → quét pallet → Giờ kết thúc tính tổng → sửa/hủy) + gate "mở sổ trước mới quét"
// + chống đua (unique 1-trang-mở per kho+mã+máy; 1-tem-1-dòng-sống) + luật giờ.
// KHÔNG gửi ảnh trong QA (tránh residue storage) — đường ảnh/OCR verify tay trên Preview.
import { randomUUID } from 'crypto'
import { login, api, restAll, restWrite, check, finish, resolveFixtures, BASE, FIX } from './lib.mjs'

const TAG = 'QAPACK'
const WH = 'QAPACKWH'   // kho tổng hợp giả có TAG — packing_runs.warehouse_id là text, dọn theo TAG
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ddmmyy = today.slice(8, 10) + today.slice(5, 7) + today.slice(2, 4)
const tem = (n, mat = `${TAG}${n}`) => `${ddmmyy}_${mat}_55_M9_00${n}_B`   // V1 hợp lệ ≥6 đoạn
const iso = (h, m = 0) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+07:00`).toISOString()
// Đóng trang sổ mà KHÔNG truyền giờ kết thúc thì server lấy "bây giờ" — và fixture đặt giờ bắt đầu
// 07:00, nên gói chạy trong khoảng 00:00–07:00 giờ VN sẽ có end < start ⇒ app từ chối ĐÚNG LUẬT
// (422 TIME_ORDER), trang không đóng được, các phép kiểm sau lệch dây chuyền (đo thật 16/08 lúc
// 00:20: 6 FAIL, trong đó 3 cái báo RUN_AMBIGUOUS vì trang cũ còn mở). Không phải lỗi app — nhưng
// CI chạy mỗi lần push, push ban đêm là cổng đỏ oan. Mọi lời gọi đóng đều truyền giờ TƯỜNG MINH.
const END_OK = iso(16, 30)

async function cleanup() {
  await restWrite('packing_logs', 'DELETE', `pallet_code=like.*${TAG}*`).catch(() => {})
  await restWrite('packing_logs', 'DELETE', `warehouse_id=eq.${WH}`).catch(() => {})         // [17] tem mã THẬT (không mang TAG)
  await restWrite('packing_runs', 'DELETE', `warehouse_id=eq.${WH}`).catch(() => {})
  await restWrite('InventoryEntry', 'DELETE', `pallet_code=like.*${TAG}*`).catch(() => {})   // [16] giả lập kho nhận
  await restWrite('warehouse_machines', 'DELETE', `warehouse_id=eq.${WH}`).catch(() => {})   // [19] danh mục máy
  await restWrite('PalletLabelPrint', 'DELETE', `warehouse_id=eq.${WH}&printed_by_name=is.null`).catch(() => {})  // [17b] tem in giả lập
}
const openRun = (mat, machine, extra = {}) =>
  api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_code: mat, machine_code: machine, run_date: today, start_at: iso(7, 0), shift: 'Ca 1', cycle: '55', ...extra })

console.log(`── SỔ ĐÓNG GÓI (trang sổ) · ${BASE.replace('https://', '')} ──`)

// [0] chưa đăng nhập → 401
{
  const r = await fetch(`${BASE}/api/wms/packing-runs/board`)
  check('Chưa đăng nhập → board trang sổ 401', r.status === 401, `http=${r.status}`)
}

await login()
await cleanup()

// [1] GATE: chưa mở trang sổ → quét tem bị chặn 422 RUN_REQUIRED (user chốt 11/08 chiều)
{
  const r = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(1) })
  check('Quét khi CHƯA mở trang sổ → 422 RUN_REQUIRED', r.s === 422 && r.j?.error?.code === 'RUN_REQUIRED', `http=${r.s} code=${r.j?.error?.code}`)
  const bad = await api('/wms/packing-logs/open', 'POST', { qr_code: 'khong-phai-tem' })
  check('Tem sai định dạng → 422', bad.s === 422, `http=${bad.s}`)
}

// [2] MỞ TRANG SỔ: thiếu field → 422; mở OK → OPEN; mở trùng (kho+mã+máy) → 409; đua 2 mở → 1 thắng
let runA = null
{
  const miss = await api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_code: `${TAG}1` })
  check('Mở trang thiếu Máy → 422', miss.s === 422, `http=${miss.s}`)
  const r = await openRun(`${TAG}1`, 'A')
  runA = r.j?.data
  check('Mở trang sổ hợp lệ → 200 OPEN', r.s === 200 && runA?.status === 'OPEN', `http=${r.s} st=${runA?.status}`)
  const dup = await openRun(`${TAG}1`, 'A')
  check('Mở trùng kho+mã+máy đang MỞ → 409 RUN_DUP', dup.s === 409 && dup.j?.error?.code === 'RUN_DUP', `http=${dup.s} code=${dup.j?.error?.code}`)
  const rs = await Promise.all([1, 2].map(() => openRun(`${TAG}2`, 'M9')))
  const okN = rs.filter(x => x.s === 200).length
  check('Đua 2 người cùng mở 1 trang → 1 thắng + 1 RUN_DUP', okN === 1 && rs.filter(x => x.s === 409).length === 1, rs.map(x => x.s).join(','))
}

// [3] QUÉT VÀO TRANG: tự khớp trang theo MÃ, pallet KẾ THỪA Máy + Kho của trang (tem in M9 → máy A)
{
  const r = await api('/wms/packing-logs/open', 'POST', {
    qr_code: tem(1), prod_start_at: iso(8, 0), prod_start_src: 'MANUAL', ocr_raw: `${TAG} raw 08:00 533`,
  })
  check('Quét tem khi trang mở → 200 OPEN + gắn run_id', r.s === 200 && r.j?.data?.status === 'OPEN' && r.j?.data?.run_id === runA?.id,
    `http=${r.s} run=${r.j?.data?.run_id === runA?.id}`)
  check('Pallet kế thừa Máy A + Kho của trang (tem in M9)',
    r.j?.data?.machine_code === 'A' && r.j?.data?.warehouse_id === WH,
    `machine=${r.j?.data?.machine_code} wh=${r.j?.data?.warehouse_id}`)
  const again = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(1) })
  check('Quét lại tem đang MỞ → 409 ALREADY_LOGGED', again.s === 409 && again.j?.error?.code === 'ALREADY_LOGGED', `http=${again.s} code=${again.j?.error?.code}`)
}

// [4] NHIỀU TRANG cùng mã (khác máy) → quét không chỉ định = 409 RUN_AMBIGUOUS; chỉ định run_id = OK
let runB = null
{
  const rB = await openRun(`${TAG}1`, 'B')
  runB = rB.j?.data
  check('Mở trang 2 cùng mã khác máy → 200', rB.s === 200, `http=${rB.s}`)
  const amb = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(6, `${TAG}1`) })
  check('Quét khi mã mở 2 trang, không chỉ định → 409 RUN_AMBIGUOUS', amb.s === 409 && amb.j?.error?.code === 'RUN_AMBIGUOUS', `http=${amb.s} code=${amb.j?.error?.code}`)
  const pick = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(6, `${TAG}1`), run_id: runB?.id, complete: true, qty_cartons: 20 })
  check('Chỉ định run_id → 200, máy theo trang B', pick.s === 200 && pick.j?.data?.machine_code === 'B' && pick.j?.data?.status === 'CLOSED',
    `http=${pick.s} machine=${pick.j?.data?.machine_code}`)
  const wrong = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(3), run_id: runB?.id })
  check('Tem mã khác trang chỉ định → 422 RUN_MATERIAL_MISMATCH', wrong.s === 422 && wrong.j?.error?.code === 'RUN_MATERIAL_MISMATCH', `http=${wrong.s} code=${wrong.j?.error?.code}`)
}

// [5] GHI 1 PHIÊN TRỌN (complete:true) + luật giờ TIME_ORDER
{
  await openRun(`${TAG}4`, 'M9')
  const r = await api('/wms/packing-logs/open', 'POST', {
    qr_code: tem(4), qty_cartons: 110, complete: true,
    prod_start_at: iso(2, 44), prod_start_src: 'MANUAL', ocr_raw: '02:44 HSD:06/03/27 B/UR55',
    prod_end_at: iso(2, 49), prod_end_src: 'MANUAL', ocr_end_raw: '02:49 HSD:06/03/27 B/UR55',
  })
  check('Ghi 1 phiên (complete) → CLOSED ngay, đủ 2 giờ SX', r.s === 200 && r.j?.data?.status === 'CLOSED' && r.j?.data?.prod_end_at != null,
    `http=${r.s} st=${r.j?.data?.status}`)
  const bad = await api('/wms/packing-logs/open', 'POST', {
    qr_code: tem(5, `${TAG}4`), complete: true,
    prod_start_at: iso(3, 0), prod_start_src: 'MANUAL', prod_end_at: iso(2, 0), prod_end_src: 'MANUAL',
  })
  check('1 phiên giờ cuối < giờ đầu → 422 TIME_ORDER', bad.s === 422 && bad.j?.error?.code === 'TIME_ORDER', `http=${bad.s} code=${bad.j?.error?.code}`)
}

// [6] ĐUA quét mở cùng 1 tem mới → đúng 1 thắng (unique 1-tem-1-dòng-sống)
{
  const rs = await Promise.all([1, 2].map(() => api('/wms/packing-logs/open', 'POST', { qr_code: tem(2) })))
  const okN = rs.filter(r => r.s === 200).length
  check('Đua 2 quét mở cùng tem → 1 thắng + 1 báo trùng', okN === 1 && rs.filter(r => r.s === 409).length === 1, rs.map(r => r.s).join(','))
  const rows = await restAll('packing_logs', `select=id&pallet_code=like.*${TAG}2*&status=neq.CANCELLED`)
  check('DB chỉ 1 dòng sổ sống cho tem đó', rows.length === 1, `rows=${rows.length}`)
}

// [7] ĐÓNG PALLET: giờ cuối < giờ đầu → 422; đóng OK → CLOSED qty MANUAL; đóng lần 2 → 409 (CAS)
{
  const rows = await restAll('packing_logs', `select=id&pallet_code=like.*${TAG}1_*&status=eq.OPEN`)
  const id = rows[0]?.id
  const bad = await api(`/wms/packing-logs/${id}/close`, 'POST', { prod_end_at: iso(7, 0), prod_end_src: 'MANUAL' })
  check('Đóng pallet giờ cuối < giờ đầu → 422 TIME_ORDER', bad.s === 422 && bad.j?.error?.code === 'TIME_ORDER', `http=${bad.s} code=${bad.j?.error?.code}`)
  const ok1 = await api(`/wms/packing-logs/${id}/close`, 'POST', { qty_cartons: 54, prod_end_at: iso(9, 3), prod_end_src: 'MANUAL' })
  check('Đóng pallet hợp lệ → CLOSED qty=54 MANUAL',
    ok1.s === 200 && ok1.j?.data?.status === 'CLOSED' && Number(ok1.j?.data?.qty_cartons) === 54 && ok1.j?.data?.qty_source === 'MANUAL',
    `http=${ok1.s} qty=${ok1.j?.data?.qty_cartons}`)
  const r2 = await api(`/wms/packing-logs/${id}/close`, 'POST', { qty_cartons: 54 })
  check('Đóng pallet lần 2 → 409 NOT_OPEN', r2.s === 409 && r2.j?.error?.code === 'NOT_OPEN', `http=${r2.s} code=${r2.j?.error?.code}`)

  // [7b] ĐƠN VỊ CỦA SỐ TRÊN SỔ — lớp lỗi LẶP (`packing-qty-unit-mixup`, 06/09; tái phát 17/09 khi
  // dựng Sổ pallet): cột `packing_logs.qty_cartons` TÊN là "thùng" nhưng GIÁ TRỊ là BASE. Màn nào
  // đọc theo TÊN cột sẽ in sai gấp `units_per_carton` lần mà không lỗi nào nổ. Sổ pallet phải trả
  // đúng ô `qty_base`, và ô `qty_cartons` phải RỖNG — không nguồn nào trong app ghi theo thùng.
  const pal = (await restAll('packing_logs', `select=pallet_code&id=eq.${id}`))[0]?.pallet_code
  if (pal) {
    const led = await api(`/wms/inventory/pallet-ledger?pallet_code=${encodeURIComponent(pal)}`)
    const pk = (led.j?.data?.events ?? []).find(x => x.kind === 'PACKED')
    check('[7b] Sổ pallet đọc số sổ đóng gói là BASE (không tin cái tên cột "cartons")',
      led.s === 200 && !!pk && Number(pk.qty_base) === 54 && pk.qty_cartons == null,
      `http=${led.s} qty_base=${pk?.qty_base} qty_cartons=${pk?.qty_cartons} · chờ base=54, thùng=rỗng`)
  }
}

// [8] HỦY TRANG có pallet → 409 RUN_HAS_PALLETS (bảo toàn sổ)
{
  const r = await api(`/wms/packing-runs/${runA?.id}/cancel`, 'POST', {})
  check('Hủy trang đã có pallet → 409 RUN_HAS_PALLETS', r.s === 409 && r.j?.error?.code === 'RUN_HAS_PALLETS', `http=${r.s} code=${r.j?.error?.code}`)
}

// [9] GIỜ KẾT THÚC: end<start → 422; đóng OK → CLOSED + TỔNG SẢN LƯỢNG = Σ pallet; đua 2 đóng → 1 ăn
{
  const bad = await api(`/wms/packing-runs/${runA?.id}/close`, 'POST', { end_at: iso(6, 0) })
  check('Giờ kết thúc < giờ bắt đầu → 422 TIME_ORDER', bad.s === 422 && bad.j?.error?.code === 'TIME_ORDER', `http=${bad.s} code=${bad.j?.error?.code}`)
  const rs = await Promise.all([1, 2].map(() => api(`/wms/packing-runs/${runA?.id}/close`, 'POST', { end_at: iso(16, 30) })))
  const okR = rs.find(r => r.s === 200)
  check('Đua 2 lần Giờ kết thúc → 1 ăn + 1 RUN_NOT_OPEN', !!okR && rs.filter(r => r.s === 409).length === 1, rs.map(r => r.s).join(','))
  // trang A có đúng 1 pallet sống (tem1, qty 54) → tổng chốt phải = 54, đếm = 1
  check('Tổng sản lượng chốt = Σ thùng pallet (54) + đếm pallet = 1',
    Number(okR?.j?.data?.qty_total) === 54 && Number(okR?.j?.data?.pallet_count) === 1,
    `qty_total=${okR?.j?.data?.qty_total} pallets=${okR?.j?.data?.pallet_count}`)
  // [9b] "SL (quy đổi)" = THÙNG quy đổi per mã, KHÔNG phải base thô (ca đêm 20/09: pallet 190 thùng in "4.560").
  // Đọc lại trang qua GET detail: qty_conv = qty_total ÷ quy cách của chính mã đó (mã không entry ⇒ bằng base).
  {
    const d = await api(`/wms/packing-runs/${runA?.id}`)
    const mat = (await restAll('Material', `select=units_per_carton,entry_unit&material_code=eq.${encodeURIComponent(d.j?.data?.material_code ?? '')}`))[0]
    const upc = Number(mat?.units_per_carton ?? 0)
    const expect = mat?.entry_unit && upc > 0 ? Math.round(54 / upc * 1000) / 1000 : 54
    check('[9b] Trang sổ trả qty_conv = thùng quy đổi theo quy cách mã (nhãn "SL (quy đổi)" không còn đội số base)',
      d.s === 200 && Number(d.j?.data?.qty_conv) === expect,
      `http=${d.s} qty_conv=${d.j?.data?.qty_conv} qty_total=${d.j?.data?.qty_total} upc=${upc} entry=${mat?.entry_unit ?? '—'} chờ=${expect}`)
  }
}

// [10] Trang ĐÃ ĐÓNG không nhận quét nữa: đóng nốt trang B + trang M9 → quét mã đó lại bị RUN_REQUIRED
{
  await api(`/wms/packing-runs/${runB?.id}/close`, 'POST', { end_at: END_OK })
  const r = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(7, `${TAG}1`) })
  check('Mọi trang của mã đã đóng → quét lại 422 RUN_REQUIRED', r.s === 422 && r.j?.error?.code === 'RUN_REQUIRED', `http=${r.s} code=${r.j?.error?.code}`)
}

// [11] SỬA TRANG (PATCH): trang ĐÃ CÓ pallet chỉ sửa được ghi chú (luật 15/08); end<start → 422;
// sửa dòng pallet sau đóng → nguồn MANUAL
{
  const upd = await api(`/wms/packing-runs/${runA?.id}`, 'PATCH', { shift: 'Ca 2', machine_code: 'A2', note: `${TAG} sửa` })
  check('Sửa ca/máy trang ĐÃ CÓ pallet → 409 RUN_LOCKED_HAS_PALLETS',
    upd.s === 409 && upd.j?.error?.code === 'RUN_LOCKED_HAS_PALLETS', `http=${upd.s} code=${upd.j?.error?.code}`)
  const noteOk = await api(`/wms/packing-runs/${runA?.id}`, 'PATCH', { note: `${TAG} sửa` })
  check('Sửa RIÊNG ghi chú trang có pallet → 200', noteOk.s === 200 && noteOk.j?.data?.note === `${TAG} sửa`, `http=${noteOk.s}`)
  const bad = await api(`/wms/packing-runs/${runA?.id}`, 'PATCH', { end_at: iso(5, 0) })
  check('Sửa giờ kết thúc < bắt đầu → 422', bad.s === 422 && bad.j?.error?.code === 'TIME_ORDER', `http=${bad.s}`)
  const rows = await restAll('packing_logs', `select=id&pallet_code=like.*${TAG}1_*&status=eq.CLOSED`)
  const pe = await api(`/wms/packing-logs/${rows[0]?.id}`, 'PATCH', { prod_start_at: iso(8, 5) })
  check('Sửa giờ pallet sau đóng → nguồn MANUAL', pe.s === 200 && pe.j?.data?.prod_start_src === 'MANUAL', `http=${pe.s} src=${pe.j?.data?.prod_start_src}`)
}

// [12] HỦY TRANG RỖNG được + tem/khóa unique được GIẢI PHÓNG
{
  const r9 = await openRun(`${TAG}9`, 'M9')
  const c = await api(`/wms/packing-runs/${r9.j?.data?.id}/cancel`, 'POST', { note: `${TAG} mở nhầm` })
  check('Hủy trang chưa có pallet → 200', c.s === 200, `http=${c.s}`)
  const re = await openRun(`${TAG}9`, 'M9')
  check('Khóa unique giải phóng sau hủy → mở lại được', re.s === 200, `http=${re.s}`)
  await api(`/wms/packing-runs/${re.j?.data?.id}/cancel`, 'POST', {})
}

// [13] LIST + BOARD: lọc trạng thái đúng; board chỉ còn trang MỞ
{
  const closed = await api(`/wms/packing-runs?status=CLOSED&search=${TAG}&date_from=${today}&date_to=${today}`, 'GET')
  const n = (closed.j?.data?.rows ?? []).filter(r => r.warehouse_id === WH).length
  check('Tra cứu trang CLOSED thấy đủ 2 trang (A + B)', closed.s === 200 && n === 2, `http=${closed.s} n=${n}`)
  const board = await api('/wms/packing-runs/board', 'GET')
  const mine = (board.j?.data ?? []).filter(r => r.warehouse_id === WH)
  // còn mở: trang QAPACK2 (đua mở) + QAPACK4 — board phải thấy đúng 2, kèm Σ sống
  const r4 = mine.find(r => r.material_code === `${TAG}4`)
  check('Board còn đúng 2 trang mở + Σ sống trang QAPACK4 = 110/1 pallet',
    board.s === 200 && mine.length === 2 && Number(r4?.qty_total) === 110 && Number(r4?.pallet_count) === 1,
    `n=${mine.length} qty4=${r4?.qty_total}`)
}

// [13b] NGUỒN GIỜ 'AI' (12/08 — nhãn nguồn AI/OCR/người): BE phải nhận src='AI' và lưu đúng
{
  await openRun(`${TAG}9`, 'M9')
  const r = await api('/wms/packing-logs/open', 'POST', {
    qr_code: tem(9), qty_cartons: 10, prod_start_at: iso(8, 0), prod_start_src: 'AI', complete: true,
    prod_end_at: iso(9, 0), prod_end_src: 'MANUAL',
  })
  check('Nguồn giờ AI được nhận + lưu đúng (start=AI, end=MANUAL)',
    r.s === 200 && r.j?.data?.prod_start_src === 'AI' && r.j?.data?.prod_end_src === 'MANUAL',
    `http=${r.s} start=${r.j?.data?.prod_start_src} end=${r.j?.data?.prod_end_src}`)
  // tem KHÁC tem(9) — tem(9) đã ghi ở trên, nếu dùng lại sẽ 409 ALREADY_LOGGED trước khi tới validation nguồn
  const bad = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(8, `${TAG}9`), prod_start_at: iso(8, 0), prod_start_src: 'ROBOT' })
  check('Nguồn giờ lạ (ROBOT) → 422', bad.s === 422, `http=${bad.s}`)
}

// [14] AI VISION (12/08): key KHÔNG rò qua settings hở đọc; lỗi vision = 422 SẠCH (FE rơi về OCR, không 500)
{
  // 14a. PUT /wms/settings/vision_api phải bị chặn (cửa ghi duy nhất = /wms/vision-config)
  const viaSettings = await api('/wms/settings/vision_api', 'PUT', { value: { key_enc: 'x' } })
  check('Ghi vision_api qua /wms/settings bị chặn 400 UNKNOWN_SETTING',
    viaSettings.s === 400 && viaSettings.j?.error?.code === 'UNKNOWN_SETTING', `http=${viaSettings.s}`)

  // 14b. Trước khi cấu hình: vision-ocr trả 422 VISION_NOT_CONFIGURED (không 500) — nhớ trạng thái để khôi phục
  const pre = await api('/wms/vision-config', 'GET')
  const hadKey = pre.j?.data?.configured === true
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  if (!hadKey) {
    const r = await api('/wms/packing/vision-ocr', 'POST', { photo_data: tinyPng })
    check('Chưa cấu hình → vision-ocr 422 VISION_NOT_CONFIGURED (FE rơi về OCR)',
      r.s === 422 && r.j?.error?.code === 'VISION_NOT_CONFIGURED', `http=${r.s} code=${r.j?.error?.code}`)
  }

  // 14c. Key giả CHỈ lưu khi môi trường CHƯA cấu hình (không đè key thật của đơn vị)
  if (!hadKey) {
    const saved = await api('/wms/vision-config', 'PUT', { api_key: `${TAG}-dummy-key-0123456789abcdef` })
    check('Lưu key AI Vision qua /wms/vision-config OK', saved.s === 200 && saved.j?.data?.configured === true, `http=${saved.s}`)

    // 14d. Key giả gọi Google bị từ chối → 422 VISION_FAILED (không 500, không đổ error_logs)
    const bad = await api('/wms/packing/vision-ocr', 'POST', { photo_data: tinyPng })
    check('Key hỏng → vision-ocr 422 VISION_FAILED (không 500 — FE tự rơi về OCR)',
      bad.s === 422 && bad.j?.error?.code === 'VISION_FAILED', `http=${bad.s} code=${bad.j?.error?.code} msg=${bad.j?.error?.message}`)
  } else {
    console.log('ℹ️  vision-config đã có key thật — bỏ qua kịch bản key giả (không đè key của đơn vị)')
  }

  // 14e. Key (thật hay giả) KHÔNG rò: settings hở đọc không thấy vision_api; GET config chỉ trả đuôi che
  const settings = await api('/wms/settings', 'GET')
  const leaked = (settings.j?.data ?? []).some(r => r.key === 'vision_api')
  check('GET /wms/settings KHÔNG lộ vision_api (key mã hóa không rò cho user thường)', settings.s === 200 && !leaked, `leaked=${leaked}`)
  const cfg = await api('/wms/vision-config', 'GET')
  const body = JSON.stringify(cfg.j?.data ?? {})
  check('GET /wms/vision-config chỉ trả đuôi che, không chứa key thô',
    cfg.s === 200 && cfg.j?.data?.configured === true && !body.includes(`${TAG}-dummy-key`) && !/AIza[\w-]{20}/.test(body),
    `body=${body.slice(0, 120)}`)
  const badImg = await api('/wms/packing/vision-ocr', 'POST', { photo_data: 'khong-phai-anh' })
  check('photo_data rác → 400 BAD_IMAGE', badImg.s === 400 && badImg.j?.error?.code === 'BAD_IMAGE', `http=${badImg.s}`)

  // 14f. Khôi phục: gỡ key giả (chỉ khi chính test này lưu)
  if (!hadKey) {
    const off = await api('/wms/vision-config', 'PUT', { api_key: null })
    check('Gỡ key → configured=false', off.s === 200 && off.j?.data?.configured === false, `http=${off.s}`)
  }
}

// [16] NHIỀU MÃ / 1 TRANG SỔ + SEARCH TEM + ĐỐI CHIẾU SX↔KHO (user 13/08):
// 1 số hàng có 2-3 mã SX chung 1 chu kỳ + 1 máy → 1 trang nhiều mã; search tem ra trang chứa nó;
// quét sổ = xác nhận LẦN 1, kho quét nhập = LẦN 2 → lọc "SX tạo mà kho CHƯA nhận".
{
  const temX2 = tem(5, `${TAG}X2`)
  const multi = await api('/wms/packing-runs', 'POST', {
    warehouse_id: WH, material_codes: [`${TAG}X1`, `${TAG}X2`], machine_code: 'MX', cycle: '55', run_date: today, start_at: iso(7, 0),
  })
  const mrun = multi.j?.data
  check('[16] Mở trang 2 mã → 200 + material_codes đủ 2 (primary = mã đầu)',
    multi.s === 200 && (mrun?.material_codes ?? []).length === 2 && mrun?.material_code === `${TAG}X1`,
    `http=${multi.s} codes=${JSON.stringify(mrun?.material_codes)}`)

  const p2 = await api('/wms/packing-logs/open', 'POST', { qr_code: temX2, qty_cartons: 7, complete: true })
  check('[16] Quét tem mã THỨ HAI → tự khớp trang nhiều mã + kế thừa máy',
    p2.s === 200 && p2.j?.data?.run_id === mrun?.id && p2.j?.data?.machine_code === 'MX', `http=${p2.s} machine=${p2.j?.data?.machine_code}`)

  const ovl = await api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_codes: [`${TAG}X2`, `${TAG}X3`], machine_code: 'MX', cycle: '55' })
  check('[16] Mở trang có mã GIAO NHAU cùng kho+máy → 409 RUN_DUP',
    ovl.s === 409 && ovl.j?.error?.code === 'RUN_DUP', `http=${ovl.s} code=${ovl.j?.error?.code}`)

  // đua 2 mở giao nhau nhưng KHÁC mã đầu — unique index cũ không bắt được, phải nhờ advisory lock trong RPC
  const rs = await Promise.all([
    api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_codes: [`${TAG}Y1`, `${TAG}Y9`], machine_code: 'MY', cycle: '55' }),
    api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_codes: [`${TAG}Y9`], machine_code: 'MY', cycle: '55' }),
  ])
  check('[16] Đua 2 mở trang mã giao nhau (khác mã đầu) → 1 thắng + 1 RUN_DUP',
    rs.filter(r => r.s === 200).length === 1 && rs.filter(r => r.s === 409).length === 1, rs.map(r => r.s).join(','))
  const yWin = rs.find(r => r.s === 200)?.j?.data

  const sr = await api(`/wms/packing-runs?search=${encodeURIComponent(temX2)}`, 'GET')
  check('[16] Search theo TEM PALLET → ra trang sổ chứa tem đó',
    sr.s === 200 && (sr.j?.data?.rows ?? []).some(r => r.id === mrun?.id), `http=${sr.s} n=${(sr.j?.data?.rows ?? []).length}`)

  const q0 = await api(`/wms/packing-logs?search=${TAG}X2&received=NO`, 'GET')
  check('[16] Pallet SX ghi sổ, kho chưa quét → nằm danh sách CHƯA NHẬN + missing_count đếm đúng',
    q0.s === 200 && (q0.j?.data?.rows ?? []).some(r => r.pallet_code === temX2) && Number(q0.j?.data?.missing_count) >= 1,
    `http=${q0.s} missing=${q0.j?.data?.missing_count}`)

  const { randomUUID } = await import('crypto')
  const invId = randomUUID()
  const matPool = (await restAll('Material', `select=id&material_code=eq.${FIX.MAT_POOL}&limit=1`))[0]
  // kho nhập 5 thùng trong khi sổ ghi 7 → phải nổi LỆCH SL (user duyệt 13/08: "số lượng chưa khớp
  // của pallet đó thì cũng đưa vào theo dõi ở sổ")
  await restWrite('InventoryEntry', 'POST', null, {
    id: invId, material_id: matPool?.id ?? null, pallet_code: temX2, warehouse_id: FIX.WH_QR.id, location_id: null,
    cartons_imported: 5, cartons_remaining: 5, cartons_reserved: 0, status: 'IN_STOCK', stack_layer: 1,
    import_date: today, notes: `${TAG} recon`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  })
  const q1 = await api(`/wms/packing-logs?search=${TAG}X2&received=YES`, 'GET')
  const hit = (q1.j?.data?.rows ?? []).find(r => r.pallet_code === temX2)
  check('[16] Kho quét nhập xong → pallet sang ĐÃ NHẬN kèm giờ kho nhận',
    q1.s === 200 && !!hit && !!hit.received_at, `http=${q1.s} received_at=${hit?.received_at ?? 'null'}`)
  const qd = await api(`/wms/packing-logs?search=${TAG}X2&received=DIFF`, 'GET')
  const dHit = (qd.j?.data?.rows ?? []).find(r => r.pallet_code === temX2)
  check('[16] Sổ ghi 7 / kho nhập 5 → nổi LỆCH SL (filter DIFF + diff_count + received_qty)',
    qd.s === 200 && !!dHit && dHit.is_qty_diff === true && Number(dHit.received_qty) === 5 && Number(qd.j?.data?.diff_count) >= 1,
    `http=${qd.s} diff_count=${qd.j?.data?.diff_count} received_qty=${dHit?.received_qty}`)
  await restWrite('InventoryEntry', 'DELETE', `id=eq.${invId}`)

  await api(`/wms/packing-runs/${mrun?.id}/close`, 'POST', { end_at: END_OK })
  if (yWin?.id) await api(`/wms/packing-runs/${yWin.id}/cancel`, 'POST', {})
}

// [17] SỐ LƯỢNG TỰ ĐIỀN THEO QUY CÁCH khi tem KHÔNG có lịch sử in (user 13/08 "số thùng phải
// tự nhảy theo quy cách") — nguồn SPEC (không phải MANUAL); dùng mã THẬT có khai quy cách.
//
// ⚠️ CỘT qty_cartons LƯU SỐ BASE (như tem in PalletLabelPrint.qty và như mọi số lượng trong app).
// Quy cách `cartons_per_pallet` là SỐ THÙNG ⇒ phải × units_per_carton. Bản đầu của chính phép kiểm
// này đòi `qty_cartons === cartons_per_pallet` nên đã KHOÁ hành vi sai vào bộ QA: cùng một cột mang
// 2 đơn vị tuỳ đường đi (tem in → 6.720 base · quy cách → 140 thùng), tổng sản lượng trang thành
// phép cộng lẫn đơn vị và cờ "lệch SL sổ ↔ kho" báo oan pallet kho nhận ĐÚNG (đo thật 06/09).
{
  const mp = (await restAll('Material', `select=material_code,cartons_per_pallet,units_per_carton&material_code=eq.${FIX.MAT_POOL}&limit=1`))[0]
  if (!mp?.cartons_per_pallet) console.log('ℹ️  bỏ qua [17] — mã fixture chưa khai quy cách thùng/pallet')
  else {
    const upc = Number(mp.units_per_carton) > 0 ? Number(mp.units_per_carton) : 1
    const specBase = Number(mp.cartons_per_pallet) * upc
    await api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_codes: [FIX.MAT_POOL], machine_code: 'MQ', cycle: '55' })
    const r = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(1, FIX.MAT_POOL) })
    check('[17] Tem không có lịch sử in → SL tự điền theo quy cách, tính bằng BASE (nguồn SPEC)',
      r.s === 200 && Number(r.j?.data?.qty_cartons) === specBase && r.j?.data?.qty_source === 'SPEC',
      `http=${r.s} qty=${r.j?.data?.qty_cartons} src=${r.j?.data?.qty_source} · quy cách ${mp.cartons_per_pallet} thùng × ${upc} = ${specBase} base`)

    // MỘT ĐƠN VỊ DUY NHẤT: pallet có tem in và pallet không có tem in phải ra CÙNG một con số.
    const temLabel = tem(2, FIX.MAT_POOL)
    await restWrite('PalletLabelPrint', 'POST', null, {
      id: randomUUID(), qr_code: temLabel, material_code: FIX.MAT_POOL, machine: 'MQ',
      qty: specBase, warehouse_id: WH, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).catch(() => {})
    const rl = await api('/wms/packing-logs/open', 'POST', { qr_code: temLabel })
    check('[17b] Pallet CÓ tem in và pallet KHÔNG tem in ghi sổ cùng một số (không lẫn thùng/base)',
      rl.s === 200 && Number(rl.j?.data?.qty_cartons) === Number(r.j?.data?.qty_cartons),
      `tem in=${rl.j?.data?.qty_cartons} (${rl.j?.data?.qty_source}) · quy cách=${r.j?.data?.qty_cartons} (${r.j?.data?.qty_source})`)

    for (const id of [r.j?.data?.id, rl.j?.data?.id].filter(Boolean))
      await api(`/wms/packing-logs/${id}/cancel`, 'POST', {})
    await restWrite('PalletLabelPrint', 'DELETE', `qr_code=eq.${encodeURIComponent(temLabel)}`).catch(() => {})
    const mq = await restAll('packing_runs', `select=id&warehouse_id=eq.${WH}&machine_code=eq.MQ&status=eq.OPEN`)
    for (const rr of mq) await api(`/wms/packing-runs/${rr.id}/cancel`, 'POST', {})
  }
}

// [15] IDOR CROSS-KHO (12/08 — bug thật: write theo id từng KHÔNG kiểm scope kho): user có đủ
// quyền packing nhưng scope kho KHÁC → đóng/sửa/hủy pallet + trang sổ của kho khác phải 403.
{
  const T5 = `${TAG}SCP`
  const cleanUser = async () => {
    for (const e of await restAll('Employee', `select=id&employee_code=like.*${T5}*`)) {
      await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`).catch(() => {})
      await restWrite('Employee', 'DELETE', `id=eq.${e.id}`)
    }
    for (const j of await restAll('JobTitle', `select=id&name=like.*${T5}*`)) await restWrite('JobTitle', 'DELETE', `id=eq.${j.id}`)
  }
  const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m).catch(() => null)
  if (!bcrypt) console.log('ℹ️  bỏ qua [15] IDOR scope (không load được bcrypt của backend — chạy `npm i` trong backend)')
  else {
    await cleanUser()
    const { randomUUID } = await import('crypto')
    const now = () => new Date().toISOString()
    const jid = randomUUID(), eid = randomUUID()
    const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng 1 lần, không in ra
    await restWrite('JobTitle', 'POST', '', [{
      id: jid, name: `${T5} chuc danh`,
      module_permissions: { packing: ['view', 'record', 'edit', 'cancel', 'open_run'] }, updated_at: now(),
    }])
    // user gán kho THẬT (WH_QR) — mục tiêu nằm ở kho QAPACKWH ⇒ ngoài scope
    await restWrite('Employee', 'POST', '', [{
      id: eid, employee_code: `${T5}01`, name: `${T5} nv`, email: `${T5.toLowerCase()}01@test.local`,
      password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: jid, warehouse_id: FIX.WH_QR.id,
      warehouse_scope: 'ASSIGNED', updated_at: now(),
    }])
    await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: FIX.WH_QR.id }])
    const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${T5.toLowerCase()}01@test.local`, password: pw }) })
    const tk = (await lr.json())?.data?.token
    check('[15] login user scope hẹp (đủ quyền packing, kho khác)', !!tk, `http=${lr.status}`)
    if (tk) {
      // mục tiêu: 1 trang MỞ + 1 pallet MỞ ở kho QAPACKWH (admin tạo)
      const r7 = await openRun(`${TAG}7`, 'M9')
      const rid = r7.j?.data?.id
      const p7 = await api('/wms/packing-logs/open', 'POST', { qr_code: tem(3, `${TAG}7`) })
      const lid = p7.j?.data?.id
      const as5 = async (p, method, body) => {
        const r = await fetch(`${BASE}/api${p}`, {
          method, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        })
        return r.status
      }
      const hits = [
        ['PATCH trang sổ', await as5(`/wms/packing-runs/${rid}`, 'PATCH', { shift: 'Ca 3' })],
        ['Giờ kết thúc trang', await as5(`/wms/packing-runs/${rid}/close`, 'POST', { end_at: END_OK })],
        ['Hủy trang', await as5(`/wms/packing-runs/${rid}/cancel`, 'POST', {})],
        ['PATCH pallet', await as5(`/wms/packing-logs/${lid}`, 'PATCH', { qty_cartons: 1 })],
        ['Đóng pallet', await as5(`/wms/packing-logs/${lid}/close`, 'POST', {})],
        ['Hủy pallet', await as5(`/wms/packing-logs/${lid}/cancel`, 'POST', {})],
      ]
      check('[15] cả 6 cửa write theo id kho ngoài scope → 403 (chống IDOR cross-kho)',
        hits.every(([, s]) => s === 403), hits.map(([n, s]) => `${n}=${s}`).join(' · '))
      // dọn mục tiêu: hủy pallet rồi đóng trang bằng ADMIN (cleanup() cuối cùng vẫn quét lại theo TAG)
      await api(`/wms/packing-logs/${lid}/cancel`, 'POST', {})
      await api(`/wms/packing-runs/${rid}/cancel`, 'POST', {})
    }
    await cleanUser()
  }
}

// [18] RULE ĐỐI CHIẾU user chốt 13/08 vòng 3: "CÓ trong sổ mà chưa nhập tồn → cảnh báo Ở SỔ ĐÓNG GÓI
// (rule PACKING_UNRECEIVED); KHÔNG có trong sổ thì KHÔNG SAO" ⇒ nhập kho quét pallet NGOÀI sổ (kể cả
// mã đang ghi sổ — ca dễ báo oan nhất: NCC/trung chuyển/return cùng mã) KHÔNG được kèm cảnh báo sổ.
{
  await resolveFixtures()
  const stF = await api('/wms/settings')
  const lblFlag = (stF.j?.data ?? []).find(s => s.key === 'label_format')?.value ?? 'underscore'
  if (!FIX.MAT_POOL_ID || !FIX.LOC_QR_ID || lblFlag !== 'underscore')
    console.log(`ℹ️  bỏ qua [18] (fixture mat=${!!FIX.MAT_POOL_ID} loc=${!!FIX.LOC_QR_ID} flag=${lblFlag} — cần tem V1)`)
  else {
    const temIn = tem(31, FIX.MAT_POOL), temOut = tem(32, FIX.MAT_POOL)
    // sổ đang ghi mã pool: mở trang QAPACKWH + ghi 1 pallet (temIn) — temOut là pallet NGOÀI sổ
    const r18 = await openRun(FIX.MAT_POOL, 'MW')
    const rid18 = r18.j?.data?.id
    const l18 = await api('/wms/packing-logs/open', 'POST', { qr_code: temIn, complete: true, qty_cartons: 5 })
    const lid18 = l18.j?.data?.id
    const c18 = await api('/wms/inbound-orders', 'POST', {
      warehouse_id: FIX.WH_QR.id, material_id: FIX.MAT_POOL_ID, planned_cartons: 20,
      source_type: 'FACTORY', notes: `${TAG} warn`,
    })
    const oF = c18.j?.data?.order ?? c18.j?.data
    check('[18] tạo phiếu FACTORY tại kho QR', !!oF?.id, `http=${c18.s}`)
    if (oF?.id) {
      const r = await api(`/wms/inbound-orders/${oF.id}/scan`, 'POST', { qr_code: temOut, location_id: FIX.LOC_QR_ID, cartons_override: 5 })
      const warn = (r.j?.data?.warnings ?? []).some(w => String(w).includes('Sổ đóng gói'))
      check('[18] quét nhập pallet NGOÀI sổ (mã đang ghi sổ) → KHÔNG cảnh báo (rule: không có trong sổ thì không sao)',
        r.s === 200 && !warn, `http=${r.s} warn=${warn}`)
      // dọn phiếu + pallet quét
      const g = await api(`/wms/inbound-orders/${oF.id}`)
      for (const e of (g.j?.data?.inventory_entries ?? [])) await api(`/wms/inbound-orders/${oF.id}/entries/${e.id}`, 'DELETE', {})
      await api(`/wms/inbound-orders/${oF.id}/cancel`, 'POST')
    }
    // filter Chu kỳ mới của tab Trang sổ (user 13/08): khớp partial + không khớp thì rỗng
    const fcHit = await api(`/wms/packing-runs?cycle=55&warehouse_id=${WH}`)
    const fcMiss = await api(`/wms/packing-runs?cycle=zz9x&warehouse_id=${WH}`)
    check('[18] filter Chu kỳ: khớp thấy trang, không khớp rỗng',
      fcHit.s === 200 && (fcHit.j?.data?.rows ?? []).some(r => r.id === rid18)
        && fcMiss.s === 200 && !(fcMiss.j?.data?.rows ?? []).some(r => r.id === rid18),
      `hit=${(fcHit.j?.data?.rows ?? []).length} miss=${(fcMiss.j?.data?.rows ?? []).length}`)
    // KHÓA SHAPE (check-app dữ liệu lớn 13/08): list trang sổ KHÔNG được trả pallet rows
    // (payload 2,2MB@60 pallet/trang, trang thật 100-150 pallet vượt trần 4,5MB) — chỉ pallet_count
    check('[18] list trang sổ trả pallet_count, KHÔNG kèm mảng pallets (chống phình payload)',
      (fcHit.j?.data?.rows ?? []).every(r => !('pallets' in r) && r.pallet_count != null),
      (fcHit.j?.data?.rows ?? []).slice(0, 1).map(r => `keys=${Object.keys(r).length} pallets=${'pallets' in r}`).join(''))
    // tab Sổ pallet cũng lọc được Chu kỳ (recon v3 join trang — user 13/08 "bộ filter đầy đủ")
    const flHit = await api(`/wms/packing-logs?cycle=55&warehouse_id=${WH}`)
    const flMiss = await api(`/wms/packing-logs?cycle=zz9x&warehouse_id=${WH}`)
    check('[18] filter Chu kỳ tab Sổ pallet: khớp thấy pallet, không khớp rỗng',
      flHit.s === 200 && (flHit.j?.data?.rows ?? []).some(r => r.id === lid18)
        && flMiss.s === 200 && !(flMiss.j?.data?.rows ?? []).some(r => r.id === lid18),
      `hit=${(flHit.j?.data?.rows ?? []).length} miss=${(flMiss.j?.data?.rows ?? []).length}`)
    if (lid18) await api(`/wms/packing-logs/${lid18}/cancel`, 'POST')
    if (rid18) await api(`/wms/packing-runs/${rid18}/cancel`, 'POST')
    // các tem [18] mang mã THẬT (không TAG trong pallet_code) — quét phòng thủ residue theo đúng tem
    for (const t of [temIn, temOut])
      await restWrite('InventoryEntry', 'DELETE', `pallet_code=eq.${encodeURIComponent(t)}`).catch(() => {})
  }
}

// [19] DANH MỤC MÁY THEO KHO (user 13/08 tối): kho có setup máy → mở/sửa trang sổ PHẢI chọn máy
// trong danh mục (422 MACHINE_INVALID); kho chưa setup (hoặc máy toàn tạm dừng) → điền tự do.
{
  const un = await fetch(`${BASE}/api/masterdata/machines`)
  check('[19] chưa đăng nhập → GET machines 401', un.status === 401, `http=${un.status}`)

  const mc = await api('/masterdata/machines', 'POST', { warehouse_id: WH, code: 'm9', note: `${TAG} may` })
  const mid = mc.j?.data?.id
  check('[19] tạo máy cho kho (code tự UPPERCASE)', mc.s === 200 && mc.j?.data?.code === 'M9', `http=${mc.s} code=${mc.j?.data?.code}`)
  const dup = await api('/masterdata/machines', 'POST', { warehouse_id: WH, code: 'M9' })
  check('[19] máy trùng tên trong kho → 409', dup.s === 409, `http=${dup.s}`)

  const bad = await openRun(`${TAG}M`, 'ZZ')
  check('[19] kho CÓ danh mục: mở trang máy LẠ → 422 MACHINE_INVALID',
    bad.s === 422 && bad.j?.error?.code === 'MACHINE_INVALID', `http=${bad.s} code=${bad.j?.error?.code}`)
  const good = await openRun(`${TAG}M`, 'M9')
  const gid = good.j?.data?.id
  check('[19] máy ĐÚNG danh mục → mở được', good.s === 200, `http=${good.s}`)
  const patchBad = await api(`/wms/packing-runs/${gid}`, 'PATCH', { machine_code: 'ZZ' })
  check('[19] sửa trang sang máy lạ → 422', patchBad.s === 422 && patchBad.j?.error?.code === 'MACHINE_INVALID', `http=${patchBad.s}`)
  if (gid) await api(`/wms/packing-runs/${gid}/cancel`, 'POST')

  // máy TẠM DỪNG = coi như kho không còn danh mục sống → điền tự do trở lại
  await api(`/masterdata/machines/${mid}`, 'PUT', { is_active: false })
  const free = await openRun(`${TAG}M`, 'ZZ')
  check('[19] danh mục toàn máy tạm dừng → điền tự do trở lại', free.s === 200, `http=${free.s}`)
  if (free.j?.data?.id) await api(`/wms/packing-runs/${free.j.data.id}/cancel`, 'POST')
  const del = await api(`/masterdata/machines/${mid}`, 'DELETE')
  check('[19] xóa máy → 200', del.s === 200, `http=${del.s}`)
}

// [20] TEM PHẢI KHỚP TRANG SỔ — CHU KỲ + MÁY (user chốt 15/08). Trước đó chỉ kiểm MÃ nên quét
// nhầm trang vẫn ghi được và pallet KẾ THỪA máy của trang ⇒ sổ ghi sai máy ÂM THẦM (đo staging
// 3 dòng thì 2 lệch). Fail-open có chủ đích: chu kỳ chỉ kiểm khi trang CÓ khai; máy chỉ kiểm khi
// đoạn máy trên tem NẰM TRONG danh mục máy của kho (đoạn đó = MÃ NCC với hàng NCC → không kết luận).
{
  const temCyc = (cyc, mat) => `${ddmmyy}_${mat}_${cyc}_M9_007_B`
  const noCyc = await api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_code: `${TAG}C`, machine_code: 'M9' })
  check('[20] Mở trang THIẾU Chu kỳ → 422 (không khai thì không đối chiếu được)', noCyc.s === 422, `http=${noCyc.s}`)

  const rc = await openRun(`${TAG}C`, 'M9', { cycle: '55' })
  const rcId = rc.j?.data?.id
  check('[20] mở trang chu kỳ 55 → 200', rc.s === 200, `http=${rc.s}`)

  const wrongCyc = await api('/wms/packing-logs/open', 'POST', { qr_code: temCyc('99', `${TAG}C`) })
  check('[20] Tem chu kỳ 99 vào trang chu kỳ 55 → 422 RUN_CYCLE_MISMATCH',
    wrongCyc.s === 422 && wrongCyc.j?.error?.code === 'RUN_CYCLE_MISMATCH', `http=${wrongCyc.s} code=${wrongCyc.j?.error?.code}`)

  // "055" ≡ "55" — tem in số có đệm 0 không được chặn oan
  const padCyc = await api('/wms/packing-logs/open', 'POST', { qr_code: temCyc('055', `${TAG}C`), complete: true, qty_cartons: 3 })
  check('[20] Tem chu kỳ "055" ≡ trang "55" → cho qua (chuẩn hoá số)', padCyc.s === 200, `http=${padCyc.s} code=${padCyc.j?.error?.code}`)

  // MÁY: tem đoạn 4 = M9. Kho CHƯA khai danh mục ⇒ không kết luận (mã NCC cũng nằm ở đoạn này)
  const freeMachine = await api('/wms/packing-logs/open', 'POST', { qr_code: `${ddmmyy}_${TAG}C_55_ZZ_008_B`, complete: true, qty_cartons: 3 })
  check('[20] Kho CHƯA khai danh mục máy → tem máy lạ KHÔNG bị chặn oan', freeMachine.s === 200, `http=${freeMachine.s} code=${freeMachine.j?.error?.code}`)

  // khai danh mục máy gồm M9 → tem M9 giờ ĐƯỢC coi là máy thật ⇒ phải khớp trang.
  // Trang rc đã có pallet nên KHÔNG đổi máy được nữa (luật khóa 15/08) → đóng trang, mở trang MỚI
  // máy A cho cùng mã (2 trang OPEN cùng mã sẽ thành RUN_AMBIGUOUS nên phải đóng trang cũ trước).
  const m9 = await api('/masterdata/machines', 'POST', { warehouse_id: WH, code: 'M9' })
  const mA = await api('/masterdata/machines', 'POST', { warehouse_id: WH, code: 'A' })
  await api(`/wms/packing-runs/${rcId}/close`, 'POST', { end_at: END_OK })
  const rcA = await openRun(`${TAG}C`, 'A', { cycle: '55' })
  const rcAId = rcA.j?.data?.id
  check('[20] mở trang máy A (danh mục có A) → 200', rcA.s === 200, `http=${rcA.s} code=${rcA.j?.error?.code}`)
  const wrongMachine = await api('/wms/packing-logs/open', 'POST', { qr_code: temCyc('55', `${TAG}C`) })
  check('[20] Tem máy M9 (có trong danh mục) vào trang máy A → 422 RUN_MACHINE_MISMATCH',
    wrongMachine.s === 422 && wrongMachine.j?.error?.code === 'RUN_MACHINE_MISMATCH', `http=${wrongMachine.s} code=${wrongMachine.j?.error?.code}`)

  const okMachine = await api('/wms/packing-logs/open', 'POST', { qr_code: `${ddmmyy}_${TAG}C_55_A_009_B`, complete: true, qty_cartons: 3 })
  check('[20] Tem máy A khớp trang máy A → ghi được', okMachine.s === 200, `http=${okMachine.s} code=${okMachine.j?.error?.code}`)
  check('[20] Máy ghi vào sổ = máy TRANG SỔ (không nhận override từ body)',
    okMachine.j?.data?.machine_code === 'A', `machine=${okMachine.j?.data?.machine_code}`)

  if (rcAId) await api(`/wms/packing-runs/${rcAId}/close`, 'POST', { end_at: END_OK })   // có pallet → đóng, không hủy được
  for (const id of [m9.j?.data?.id, mA.j?.data?.id]) if (id) await api(`/masterdata/machines/${id}`, 'DELETE')
}

// [21] KHÓA SỬA TRANG SỔ KHI ĐÃ CÓ PALLET QUÉT (user chốt 15/08): còn dữ liệu quét thì CHỈ sửa
// được Ghi chú; muốn sửa Ca/Chu kỳ/Máy/Giờ/Tổng phải hủy hết pallet trước. Gửi nguyên giá trị cũ
// kèm ghi chú mới KHÔNG được 409 oan (so theo GIÁ TRỊ, không theo sự hiện diện của field).
{
  const r = await openRun(`${TAG}L`, 'ML', { cycle: '55' })
  const rid = r.j?.data?.id
  const free = await api(`/wms/packing-runs/${rid}`, 'PATCH', { cycle: '56', shift: 'Ca 2' })
  check('[21] Trang CHƯA có pallet → sửa thoải mái', free.s === 200 && free.j?.data?.cycle === '56', `http=${free.s} cycle=${free.j?.data?.cycle}`)
  await api(`/wms/packing-runs/${rid}`, 'PATCH', { cycle: '55', shift: 'Ca 1' })   // trả về đúng giá trị openRun

  const temL = tem(1, `${TAG}L`)
  const scan = await api('/wms/packing-logs/open', 'POST', { qr_code: temL, qty_cartons: 9, complete: true })
  check('[21] quét 1 pallet vào trang → 200', scan.s === 200, `http=${scan.s} code=${scan.j?.error?.code}`)

  for (const [label, body] of [
    ['Chu kỳ', { cycle: '77' }], ['Máy', { machine_code: 'MZ' }],
    ['Ca', { shift: 'Ca 3' }], ['Giờ bắt đầu', { start_at: iso(6, 15) }],
  ]) {
    const bad = await api(`/wms/packing-runs/${rid}`, 'PATCH', body)
    check(`[21] Có pallet → sửa ${label} bị chặn 409 RUN_LOCKED_HAS_PALLETS`,
      bad.s === 409 && bad.j?.error?.code === 'RUN_LOCKED_HAS_PALLETS', `http=${bad.s} code=${bad.j?.error?.code}`)
  }

  const noteOnly = await api(`/wms/packing-runs/${rid}`, 'PATCH', { note: `${TAG} chi ghi chu` })
  check('[21] Có pallet → sửa RIÊNG Ghi chú vẫn được',
    noteOnly.s === 200 && noteOnly.j?.data?.note === `${TAG} chi ghi chu`, `http=${noteOnly.s} note=${noteOnly.j?.data?.note}`)

  // client gửi ĐỦ field như form cũ nhưng giá trị KHÔNG đổi → phải lưu được ghi chú, không 409 oan
  const same = await api(`/wms/packing-runs/${rid}`, 'PATCH', {
    shift: 'Ca 1', cycle: '55', machine_code: 'ML', start_at: iso(7, 0), note: `${TAG} khong doi`,
  })
  check('[21] Gửi nguyên giá trị cũ + ghi chú mới → 200 (không 409 oan)',
    same.s === 200 && same.j?.data?.note === `${TAG} khong doi`, `http=${same.s} code=${same.j?.error?.code}`)

  // gỡ hết dữ liệu quét → mở khóa
  if (scan.j?.data?.id) await api(`/wms/packing-logs/${scan.j.data.id}/cancel`, 'POST', {})
  const after = await api(`/wms/packing-runs/${rid}`, 'PATCH', { cycle: '58' })
  check('[21] Hủy hết pallet → sửa lại được (mở khóa)', after.s === 200 && after.j?.data?.cycle === '58', `http=${after.s} cycle=${after.j?.data?.cycle}`)
  if (rid) await api(`/wms/packing-runs/${rid}/cancel`, 'POST', {})
}

// [22] SYMBOL "KHO ĐÃ NHẬP HẾT CHƯA" Ở CẤP TRANG SỔ (user 15/08): list/board trả received_count +
// recv_total + recv_diff_count (RPC packing_runs_received — đếm trong SQL, 1 round-trip). Oracle:
// tự dựng 3 pallet, cho kho "nhập" 2 (1 trong đó lệch SL) → 2/3 · 1 lệch.
{
  const { randomUUID } = await import('crypto')
  const matPool = (await restAll('Material', `select=id&material_code=eq.${FIX.MAT_POOL}&limit=1`))[0]
  const r = await openRun(`${TAG}R`, 'MR', { cycle: '55' })
  const rid = r.j?.data?.id
  const tems = [41, 42, 43].map(n => tem(n, `${TAG}R`))
  for (const t of tems) await api('/wms/packing-logs/open', 'POST', { qr_code: t, qty_cartons: 10, complete: true })

  const runOf = async () => {
    const l = await api(`/wms/packing-runs?warehouse_id=${WH}&search=${TAG}R`, 'GET')
    return (l.j?.data?.rows ?? []).find(x => x.id === rid)
  }
  const r0 = await runOf()
  check('[22] Chưa kho nào nhập → 0/3 (recv_total = pallet sống)',
    Number(r0?.received_count) === 0 && Number(r0?.recv_total) === 3, `recv=${r0?.received_count}/${r0?.recv_total}`)

  // kho "nhập" 2 tem: 1 đúng 10 thùng, 1 lệch (7 ≠ 10)
  const invIds = []
  for (const [t, qty] of [[tems[0], 10], [tems[1], 7]]) {
    const iid = randomUUID(); invIds.push(iid)
    await restWrite('InventoryEntry', 'POST', null, {
      id: iid, material_id: matPool?.id ?? null, pallet_code: t, warehouse_id: FIX.WH_QR.id, location_id: null,
      cartons_imported: qty, cartons_remaining: qty, cartons_reserved: 0, status: 'IN_STOCK', stack_layer: 1,
      import_date: today, notes: `${TAG} runrecv`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })
  }
  const r1 = await runOf()
  check('[22] Kho nhập 2/3 tem → received_count=2, recv_total=3',
    Number(r1?.received_count) === 2 && Number(r1?.recv_total) === 3, `recv=${r1?.received_count}/${r1?.recv_total}`)
  check('[22] 1 tem lệch SL (kho 7 ≠ sổ 10) → recv_diff_count=1',
    Number(r1?.recv_diff_count) === 1, `diff=${r1?.recv_diff_count}`)

  // board (trang đang MỞ) cũng phải trả đủ 3 số — 2 màn không được nói khác nhau
  const b = await api('/wms/packing-runs/board', 'GET')
  const bRun = (b.j?.data ?? []).find(x => x.id === rid)
  check('[22] Board trang MỞ trả cùng bộ số với list',
    Number(bRun?.received_count) === 2 && Number(bRun?.recv_total) === 3 && Number(bRun?.recv_diff_count) === 1,
    `recv=${bRun?.received_count}/${bRun?.recv_total} diff=${bRun?.recv_diff_count}`)

  // nốt tem thứ 3 → đủ, hết lệch? (vẫn còn 1 lệch của tem thứ 2)
  const iid3 = randomUUID(); invIds.push(iid3)
  await restWrite('InventoryEntry', 'POST', null, {
    id: iid3, material_id: matPool?.id ?? null, pallet_code: tems[2], warehouse_id: FIX.WH_QR.id, location_id: null,
    cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0, status: 'IN_STOCK', stack_layer: 1,
    import_date: today, notes: `${TAG} runrecv`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  })
  const r2 = await runOf()
  check('[22] Kho nhập ĐỦ 3/3 (vẫn còn 1 lệch SL)',
    Number(r2?.received_count) === 3 && Number(r2?.recv_total) === 3 && Number(r2?.recv_diff_count) === 1,
    `recv=${r2?.received_count}/${r2?.recv_total} diff=${r2?.recv_diff_count}`)

  // Máy quấn ↔ hai sổ (29/12): mã máy đọc được tra ra giờ đóng gói + giờ nhập; mã lạ trả trống; pallet sổ có mà máy không gửi vẫn hiện
  const cmpBody = { codes: [tems[0], 'khong-co-ma-nay'], warehouse_id: WH, from: new Date(Date.now() - 86400_000).toISOString(), to: new Date(Date.now() + 3600_000).toISOString() }
  const cmp = await api('/wms/wrap-compare', 'POST', cmpBody), cmpOf = c => (cmp.j?.data?.rows ?? []).find(x => x.code === c)
  check('[22] Đối chiếu máy quấn: mã có ở cả hai sổ, mã lạ trống, pallet máy không gửi vẫn trả về',
    !!cmpOf(tems[0])?.packing_at && !!cmpOf(tems[0])?.inbound_at && !!cmpOf('khong-co-ma-nay') && !cmpOf('khong-co-ma-nay').packing_at && !!cmpOf(tems[1])?.packing_at && !!cmpOf(tems[1])?.inbound_at,
    JSON.stringify((cmp.j?.data?.rows ?? cmp.j?.error ?? []).slice?.(0, 4)))
  check('[22] Đối chiếu máy quấn: khoảng quá 2 ngày bị chặn', (await api('/wms/wrap-compare', 'POST', { ...cmpBody, to: new Date(Date.now() + 5 * 86400_000).toISOString() })).s === 400)

  // pallet HỦY không tính vào mẫu số (khớp aggRuns)
  const rows3 = await restAll('packing_logs', `select=id,pallet_code&pallet_code=like.*${TAG}R*&status=neq.CANCELLED`)
  const cancelTarget = rows3.find(x => x.pallet_code === tems[2])
  if (cancelTarget) await api(`/wms/packing-logs/${cancelTarget.id}/cancel`, 'POST', {})
  const r3 = await runOf()
  check('[22] Hủy 1 pallet → mẫu số còn 2 (dòng CANCELLED không tính)',
    Number(r3?.recv_total) === 2 && Number(r3?.received_count) === 2, `recv=${r3?.received_count}/${r3?.recv_total}`)

  for (const iid of invIds) await restWrite('InventoryEntry', 'DELETE', `id=eq.${iid}`)
  if (rid) await api(`/wms/packing-runs/${rid}/close`, 'POST', { end_at: END_OK })
}

console.log('\n🧹 dọn…')
await cleanup()
const residueL = (await restAll('packing_logs', `select=id&pallet_code=like.*${TAG}*`)).length
const residueR = (await restAll('packing_runs', `select=id&warehouse_id=eq.${WH}`)).length
console.log(`residue logs=${residueL} runs=${residueR}`)
finish('PACKING')
