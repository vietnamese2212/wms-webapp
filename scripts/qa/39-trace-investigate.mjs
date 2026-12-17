// GÓI TRACE-INVESTIGATE (tính năng 01/09, v2 cùng ngày — TRUY XUẤT THEO THÙNG):
// bắt buộc Ngày·Giờ·MÁY·CHU KỲ (mã hàng tùy chọn); tem pallet lệch được ±1–3 ngày so chữ in phun
// → GỢI Ý SỔ ĐÓNG GÓI theo Máy+Chu kỳ cửa sổ ±3 ngày, user BUỘC CHỌN 1 sổ → hành trình TOÀN
// CÔNG TY (lot_trace kind='codes' + lịch sử nhập mọi kho) → HỒ SƠ lưu vết.
// Gói tự dựng trang sổ + dòng sổ riêng (tag SIMTRC) nên không phụ thuộc dữ liệu nền, tự dọn 0 sót.
import { login, api, check, finish, restWrite, restAll, FIX, ENV, BASE } from './lib.mjs'
import { randomUUID } from 'crypto'
import bcrypt from '../../backend/node_modules/bcrypt/bcrypt.js'

console.log('── GÓI TRACE-INVESTIGATE (truy xuất theo thùng · chọn sổ · hành trình) ──')
await login()

const PAL = `SIMTRC_${Math.floor(Math.random() * 1e6)}`
const RUN_ID = randomUUID()
const NOW = new Date().toISOString()
// Cửa sổ giờ SX cố định: 01:00→01:30 UTC = 08:00→08:30 giờ VN ngày 15-01-2026 (quá khứ xa, không đụng data thật)
const WIN = { date: '2026-01-15', from: '2026-01-15T01:00:00+00:00', to: '2026-01-15T01:30:00+00:00' }

let invId = null
const T12 = `SIMTRC12_${Math.floor(Math.random() * 1e6)}`
const fx12 = { gdo: [], od: [], oi: [], ose: [], emp: null, jt: null, ret: [], pi: [] }
try {
  await restWrite('packing_runs', 'POST', null, {
    id: RUN_ID, warehouse_id: FIX.WH_QR.id, run_date: WIN.date, shift: 'CA1', cycle: '7',
    material_code: FIX.MAT_POOL, machine_code: 'QA1', start_at: WIN.from, status: 'OPEN',
    created_at: NOW, updated_at: NOW,
  })
  await restWrite('packing_logs', 'POST', null, {
    id: randomUUID(), pallet_code: PAL, material_code: FIX.MAT_POOL, machine_code: 'QA1',
    warehouse_id: FIX.WH_QR.id, qty_cartons: 10, status: 'CLOSED', run_id: RUN_ID,
    open_scan_at: WIN.from, prod_start_at: WIN.from, prod_end_at: WIN.to,
    created_at: NOW, updated_at: NOW,
  })
  // Trang sổ phải MỞ lúc ghi dòng (trigger MES chặn ghi vào trang đã đóng — RUN_NOT_OPEN), rồi mới đóng như sổ thật
  await restWrite('packing_runs', 'PATCH', `id=eq.${RUN_ID}`, { status: 'CLOSED', updated_at: NOW })

  // [1] Gợi ý sổ: đúng ngày + chu kỳ dạng chuẩn ("07" ≡ "7") → thấy sổ, kèm tên kho SX
  const r1 = await api(`/wms/trace/runs?machine=QA1&cycle=07&date=${WIN.date}`)
  const hit1 = (r1.j?.data ?? []).find(r => r.id === RUN_ID)
  check('[1] Tìm sổ theo Máy+Chu kỳ ("07"≡"7") đúng ngày → thấy sổ + tên kho SX',
    r1.s === 200 && !!hit1 && !!hit1.warehouse_name, `s=${r1.s} wh=${hit1?.warehouse_name ?? ''}`)

  // [1b] Ngày in phun LỆCH +2 ngày so ngày sổ (tem lệch 1-3 ngày) → sổ VẪN được gợi ý (cửa sổ ±3)
  const r1b = await api(`/wms/trace/runs?machine=QA1&cycle=7&date=2026-01-17`)
  check('[1b] Ngày lệch +2 vẫn gợi ý được sổ (cửa sổ ±3 ngày)',
    r1b.s === 200 && (r1b.j?.data ?? []).some(r => r.id === RUN_ID), `s=${r1b.s}`)

  // [1c] Ngày lệch +4 → NGOÀI cửa sổ, không gợi ý
  const r1c = await api(`/wms/trace/runs?machine=QA1&cycle=7&date=2026-01-19`)
  check('[1c] Ngày lệch +4 → ngoài cửa sổ ±3, không gợi ý',
    r1c.s === 200 && !(r1c.j?.data ?? []).some(r => r.id === RUN_ID), `s=${r1c.s}`)

  // [1d] Kho SX theo KÝ HIỆU NMSX (user bổ sung 01/09): B = Kho Ba Vì (WH_QR) thấy · D không thấy
  const r1d = await api(`/wms/trace/runs?machine=QA1&cycle=7&date=${WIN.date}&nmsx=b`)
  const r1e = await api(`/wms/trace/runs?machine=QA1&cycle=7&date=${WIN.date}&nmsx=D`)
  check('[1d] Ký hiệu kho SX "b" (Ba Vì, so không phân hoa-thường) → thấy · "D" → không',
    r1d.s === 200 && (r1d.j?.data ?? []).some(r => r.id === RUN_ID)
    && r1e.s === 200 && !(r1e.j?.data ?? []).some(r => r.id === RUN_ID),
    `s=${r1d.s}/${r1e.s}`)

  // [1f] ST-46 (3): máy chạy NHIỀU sổ trong ±3 ngày — bản cũ lấy 50 dòng KHÔNG sắp xếp rồi mới lọc chu kỳ ở JS ⇒ sổ đúng chu kỳ
  // (ghi sau 60 sổ khác) rơi mất; sổ ĐÃ HUỶ cùng chu kỳ vẫn hiện làm ứng viên.
  {
    const M = `${T12}M`.slice(0, 40)
    const mk = (cycle, status = 'CLOSED') => ({ id: randomUUID(), warehouse_id: FIX.WH_QR.id, run_date: WIN.date, shift: 'CA1', cycle,
      material_code: FIX.MAT_POOL, machine_code: M, start_at: WIN.from, status, created_at: NOW, updated_at: NOW })
    try {
      await restWrite('packing_runs', 'POST', null, Array.from({ length: 60 }, (_, i) => mk(String(i + 1))))
      const target = mk('99'), cancelled = mk('99', 'CANCELLED')
      await restWrite('packing_runs', 'POST', null, [target, cancelled])
      const rf = await api(`/wms/trace/runs?machine=${encodeURIComponent(M)}&cycle=99&date=${WIN.date}`)
      const ids = (rf.j?.data ?? []).map(r => r.id)
      check('[1f] Máy có 60 sổ khác trong khung ±3 ngày → vẫn thấy sổ chu kỳ 99; sổ ĐÃ HUỶ cùng chu kỳ không hiện',
        rf.s === 200 && ids.length === 1 && ids[0] === target.id, `s=${rf.s} ứng viên=${ids.length} đúng=${ids.includes(target.id)} huỷ=${ids.includes(cancelled.id)}`)
    } finally {
      await restWrite('packing_runs', 'DELETE', `machine_code=eq.${encodeURIComponent(M)}`).catch(() => {})
    }
  }

  // [2] Xem sổ trước khi chọn: pallet + giờ từng pallet
  const r2 = await api(`/wms/trace/runs/${RUN_ID}`)
  check('[2] Xem sổ → có pallet + giờ thùng đầu/cuối',
    r2.s === 200 && (r2.j?.data?.pallets ?? []).some(p => p.pallet_code === PAL), `s=${r2.s}`)

  // [3] Truy theo sổ ĐÃ CHỌN: giờ trong cửa sổ → pallet gắn ★ time_hit; giờ ngoài → hit=false nhưng
  //     sổ vẫn truy được (kết quả theo SỔ user chọn, giờ chỉ để đánh dấu thùng nghi vấn)
  const GOOD = { run_id: RUN_ID, carton_date: WIN.date, carton_time: '08:10', machine_code: 'QA1', cycle: '07' }
  const p1 = await api('/wms/trace/investigations/preview', 'POST', GOOD)
  const m1 = (p1.j?.data?.matched ?? []).find(m => m.pallet_code === PAL)
  check('[3] Giờ 08:10 ∈ [08:00, 08:30] → pallet time_hit=★', p1.s === 200 && m1?.time_hit === true,
    `s=${p1.s} hit=${m1?.time_hit}`)
  const p2 = await api('/wms/trace/investigations/preview', 'POST', { ...GOOD, carton_time: '09:45' })
  const m2 = (p2.j?.data?.matched ?? []).find(m => m.pallet_code === PAL)
  check('[3b] Giờ 09:45 ngoài cửa sổ → pallet vẫn thuộc sổ nhưng time_hit=false',
    p2.s === 200 && m2?.time_hit === false, `s=${p2.s} hit=${m2?.time_hit}`)
  // [3c] NGÀY nhập lệch +2 so sổ (tem lệch ngày) nhưng giờ đúng → vẫn ★ (đo thật 01/09: ±1 trượt)
  const p3 = await api('/wms/trace/investigations/preview', 'POST', { ...GOOD, carton_date: '2026-01-17' })
  const m3 = (p3.j?.data?.matched ?? []).find(m => m.pallet_code === PAL)
  check('[3c] Ngày lệch +2, giờ đúng → time_hit vẫn ★ (dò ±3 ngày)',
    p3.s === 200 && m3?.time_hit === true, `s=${p3.s} hit=${m3?.time_hit}`)

  // [4] Input rác = 400 sạch: thiếu run_id / run_id rác / giờ rác / thiếu máy-chu kỳ / runs thiếu tham số
  const b1 = await api('/wms/trace/investigations/preview', 'POST', { carton_date: WIN.date, carton_time: '08:10', machine_code: 'QA1', cycle: '7' })
  const b2 = await api('/wms/trace/investigations/preview', 'POST', { ...GOOD, run_id: 'undefined' })
  const b3 = await api('/wms/trace/investigations/preview', 'POST', { ...GOOD, carton_time: '99:99' })
  const b4 = await api('/wms/trace/investigations/preview', 'POST', { ...GOOD, machine_code: '', cycle: '' })
  const b5 = await api('/wms/trace/runs?machine=QA1')
  check('[4] Thiếu/rác run_id · giờ rác · thiếu máy/chu kỳ · runs thiếu tham số → 400 (không 500)',
    b1.s === 400 && b2.s === 400 && b3.s === 400 && b4.s === 400 && b5.s === 400,
    `s=${b1.s}/${b2.s}/${b3.s}/${b4.s}/${b5.s}`)
  // [4b] run_id uuid ma → 404
  const b6 = await api('/wms/trace/investigations/preview', 'POST', { ...GOOD, run_id: '11111111-1111-1111-1111-111111111111' })
  check('[4b] Sổ uuid ma → 404', b6.s === 404, `s=${b6.s}`)

  // [5] Tạo hồ sơ (mã hàng BỎ TRỐNG — tùy chọn) kèm 1 ảnh PNG → 201; list + detail thấy; có run info
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const cr = await api('/wms/trace/investigations', 'POST', { ...GOOD, note: `${PAL} hồ sơ QA — tự dọn`, photos: [PNG] })
  invId = cr.j?.data?.id
  check('[5] Tạo hồ sơ 201 (mã hàng trống OK) + performed_by_name',
    cr.s === 201 && !!invId && !!cr.j?.data?.performed_by_name, `s=${cr.s} by=${cr.j?.data?.performed_by_name ?? ''}`)
  const ls = await api(`/wms/trace/investigations?search=${PAL}`)
  const row = (ls.j?.data?.rows ?? []).find(r => r.id === invId)
  check('[5b] List thấy hồ sơ + mang thông tin SỔ (trace->run)',
    ls.s === 200 && !!row && row.run?.id === RUN_ID, `s=${ls.s} run=${row?.run?.id === RUN_ID}`)
  const dt = await api(`/wms/trace/investigations/${invId}`)
  check('[5c] Detail có signed URL ảnh + lịch sử nhập (trace.inbound là mảng)',
    dt.s === 200 && (dt.j?.data?.photo_urls ?? []).length === 1 && Array.isArray(dt.j?.data?.trace?.inbound),
    `s=${dt.s} urls=${dt.j?.data?.photo_urls?.length} inbound=${Array.isArray(dt.j?.data?.trace?.inbound)}`)

  // [6] Ảnh rác → 422, không tạo hồ sơ mồ côi
  const badImg = await api('/wms/trace/investigations', 'POST', { ...GOOD, note: `${PAL} rác`, photos: ['data:text/html;base64,PGI+'] })
  check('[6] Ảnh rác → 422 BAD_PHOTO', badImg.s === 422, `s=${badImg.s} code=${badImg.j?.error?.code ?? ''}`)

  // [8] Gợi ý "giá trị cần tìm" (dropdown tìm-trên-server, user chốt 01/09 tối): nguồn tem =
  //     TỒN KHO (InventoryEntry — pallet chỉ có trong sổ đóng gói CHƯA gợi ý được, đúng thiết kế);
  //     kind rác → 400; kiểu quét bảng lớn mà không có từ khóa → mảng rỗng
  const { restAll } = await import('./lib.mjs')
  // maxRows=1000 = 1 trang duy nhất (restAll tự phân trang — không kẹp là quét cả bảng tồn)
  const [ieRow] = await restAll('InventoryEntry', 'select=pallet_code&pallet_code=like.*_*&order=pallet_code', 1000)
  const sg1 = await api(`/wms/trace/suggest?kind=pallet&search=${encodeURIComponent(ieRow?.pallet_code ?? '')}`)
  const sg2 = await api(`/wms/trace/suggest?kind=xxx&search=a`)
  const sg3 = await api(`/wms/trace/suggest?kind=npp`)
  check('[8] Suggest: tem tồn kho tìm thấy chính nó · kind rác 400 · npp không từ khóa → rỗng',
    sg1.s === 200 && (sg1.j?.data ?? []).some(o => o.value === ieRow?.pallet_code)
    && sg2.s === 400 && sg3.s === 200 && (sg3.j?.data ?? []).length === 0,
    `s=${sg1.s}/${sg2.s}/${sg3.s} tìm=${ieRow?.pallet_code ?? 'KHÔNG CÓ TỒN'} n=${sg1.j?.data?.length}`)

  // [9] FILTER TỔ HỢP (kind=fwd/rev, 01/09 tối "làm theo filter chuẩn, ra filter nào lấy cái
  //     đó"): lấy 1 pallet V1 đủ 6 đoạn từ tồn kho, bóc chu kỳ/máy/nmsx rồi truy KHÔNG ngày —
  //     pallet mẫu phải có mặt (index biểu thức idx_ie_tem_*); chu kỳ đệm 0 vẫn khớp; tổ hợp
  //     thêm tiền tố tem phải THU HẸP (AND) chứ không nới.
  // Mẫu phải CÒN TỒN: phép kiểm này đo "tổ hợp bộ lọc có thu hẹp đúng không", nên mẫu bắt buộc
  // phải là thứ chắc chắn hiện ra ở bảng. Bậc full 12/09 vớ trúng một pallet tồn=0 mà KHÔNG có
  // lượt quét xuất nào (tồn bị đưa về 0 bằng đường khác) ⇒ không vào bảng tồn, cũng không vào
  // bảng giao, và phép kiểm đỏ vì MẪU chứ không vì bộ lọc.
  // ⚠ Chính ca đó lộ ra một chỗ LỆCH THẬT của màn Truy xuất lô: ô tổng đếm 1 pallet trong khi cả
  //   hai bảng rỗng. Đã báo user, CHƯA sửa — đừng tưởng dòng lọc dưới đây là đã xử lý xong.
  const ie6 = (await restAll('InventoryEntry',
    'select=pallet_code&pallet_code=like.*_*_*_*_*_*&cartons_remaining=gt.0&order=pallet_code', 1000))
    .find(r => /^\d{6}(_[^_]+){5}$/.test(r.pallet_code))
  if (ie6) {
    const seg = ie6.pallet_code.split('_')
    const f1 = await api(`/wms/trace?kind=fwd&cycle=0${encodeURIComponent(seg[2])}` +
      `&machine=${encodeURIComponent(seg[3])}&nmsx=${encodeURIComponent(seg[5].toLowerCase())}`)
    const all = [...(f1.j?.data?.stock ?? []), ...(f1.j?.data?.shipments ?? [])]
    const f2 = await api(`/wms/trace?kind=fwd&cycle=${encodeURIComponent(seg[2])}` +
      `&machine=${encodeURIComponent(seg[3])}&pallet=${encodeURIComponent(seg[0] + '_' + seg[1])}`)
    check('[9] kind=fwd KHÔNG ngày: chu kỳ đệm 0 + nmsx thường → mẫu có mặt; thêm tiền tố tem → thu hẹp',
      f1.s === 200 && (f1.j?.data?.summary?.pallets ?? 0) >= 1 && all.some(x => x.pallet_code === ie6.pallet_code)
      && f2.s === 200 && (f2.j?.data?.summary?.pallets ?? 0) >= 1
      && (f2.j?.data?.summary?.pallets ?? 0) <= (f1.j?.data?.summary?.pallets ?? 0),
      `s=${f1.s}/${f2.s} pallets=${f1.j?.data?.summary?.pallets}→${f2.j?.data?.summary?.pallets} mẫu=${ie6.pallet_code}`)
  } else {
    check('[9] kind=fwd (BỎ QUA — tồn kho không có pallet V1 đủ 6 đoạn)', true, 'skip')
  }
  const pv1 = await api('/wms/trace?kind=fwd')                       // không điều kiện nào
  const pv2 = await api('/wms/trace?kind=rev')                       // không điều kiện nào (chiều ngược)
  const pv3 = await api('/wms/trace?kind=fwd&pallet=19')             // tiền tố tem < 4 ký tự
  check('[9b] fwd/rev không điều kiện · tiền tố tem <4 ký tự → 400 nói rõ (không 500)',
    pv1.s === 400 && pv2.s === 400 && pv3.s === 400, `s=${pv1.s}/${pv2.s}/${pv3.s}`)
  // [9c] chiều ngược tổ hợp: NPP (ilike) + Ngày giao — 200 và shape đủ summary
  const rv = await api('/wms/trace?kind=rev&npp=a&ship_from=2026-08-13&ship_to=2026-08-13')
  check('[9c] kind=rev tổ hợp NPP+Ngày giao → 200 có summary', rv.s === 200 && typeof rv.j?.data?.summary?.pallets === 'number',
    `s=${rv.s} pallets=${rv.j?.data?.summary?.pallets}`)

  // [7] :id rác → 400 · uuid ma → 404 (luật route :param, gói 07)
  const g1 = await api('/wms/trace/investigations/undefined')
  const g2 = await api('/wms/trace/investigations/11111111-1111-1111-1111-111111111111')
  const g3 = await api('/wms/trace/runs/undefined')
  check('[7] :id rác 400 · uuid ma 404 (cả hồ sơ lẫn sổ)', g1.s === 400 && g2.s === 404 && g3.s === 400,
    `s=${g1.s}/${g2.s}/${g3.s}`)

  // [10] ST-22 (14/12): lọc Ngày SX theo CỘT production_date. Bản cũ (khoảng ≤ 92 ngày) chỉ dò tiền tố ddmmyy_
  // của mã tem ⇒ tem V2 (`;`) và pallet đã sửa NSX (tem giữ ngày cũ) không bao giờ ra. Ngày xa trong quá khứ
  // (07/03/2019, 09/03/2019) để không lẫn dữ liệu thật.
  {
    const mat = (await restAll('Material', `select=id&material_code=eq.${FIX.MAT_POOL}`))[0]
    const V2 = `${FIX.MAT_POOL};      1;SIMTRC${PAL.slice(-6)};07/03/2019;07/03/2020;      1;05:26`
    const V1E = `070319_${FIX.MAT_POOL}_${PAL.slice(-6)}_QA1_1_B`   // tem ngày 07/03 nhưng NSX đã sửa thành 09/03
    const ids10 = []
    const mk = (code, prod) => { const id = randomUUID(); ids10.push(id); return restWrite('InventoryEntry', 'POST', null, {
      id, pallet_code: code, material_id: mat?.id, warehouse_id: FIX.WH_QR.id,
      cartons_imported: 5, cartons_remaining: 5, cartons_reserved: 0, status: 'IN_STOCK',
      production_date: prod, import_date: '2019-03-10', created_at: NOW, updated_at: NOW,
    }) }
    await mk(V2, '2019-03-07T00:00:00')
    await mk(V1E, '2019-03-09T00:00:00')
    const codesOf = r => (r.j?.data?.stock ?? []).map(x => x.pallet_code)
    const d7 = await api('/wms/trace?kind=fwd&prod_from=2019-03-07&prod_to=2019-03-07')
    const d9 = await api('/wms/trace?kind=fwd&prod_from=2019-03-09&prod_to=2019-03-09')
    check('[10] Lọc Ngày SX theo NSX thật: tem V2 (;) ra đúng ngày · pallet đã sửa NSX ra theo NSX MỚI, không theo ngày in trên tem',
      d7.s === 200 && codesOf(d7).includes(V2) && !codesOf(d7).includes(V1E)
        && d9.s === 200 && codesOf(d9).includes(V1E),
      `07/03: http=${d7.s} V2=${codesOf(d7).includes(V2)} tem-cũ=${codesOf(d7).includes(V1E)} · 09/03: http=${d9.s} sửa-NSX=${codesOf(d9).includes(V1E)}`)
    for (const id of ids10) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  }

  // [11] ST-20 (14/12): pallet con ".N" (tách / trả lẻ) cùng lô với tem gốc. Truy tem GỐC phải thấy tem con, truy tem CON phải
  // thấy tem gốc — bản cũ so mã chính xác (tiền tố "…_901_B" không khớp "…_901.1_B") nên chuỗi đứt ở mỗi lần tách.
  {
    const mat = (await restAll('Material', `select=id&material_code=eq.${FIX.MAT_POOL}`))[0]
    const PARENT = `080319_${FIX.MAT_POOL}_${PAL.slice(-6)}_QA1_7_B`
    const CHILD = `080319_${FIX.MAT_POOL}_${PAL.slice(-6)}_QA1_7.1_B`
    const ids11 = []
    for (const code of [PARENT, CHILD]) {
      const id = randomUUID(); ids11.push(id)
      await restWrite('InventoryEntry', 'POST', null, {
        id, pallet_code: code, material_id: mat?.id, warehouse_id: FIX.WH_QR.id,
        cartons_imported: 5, cartons_remaining: 5, cartons_reserved: 0, status: 'IN_STOCK',
        production_date: '2019-03-08T00:00:00', import_date: '2019-03-10', created_at: NOW, updated_at: NOW,
        ...(code === CHILD ? { origin: 'SPLIT' } : {}),
      })
    }
    const codesOf = r => (r.j?.data?.stock ?? []).map(x => x.pallet_code)
    const fromParent = await api(`/wms/trace?kind=fwd&pallet=${encodeURIComponent(PARENT)}`)
    const fromChild = await api(`/wms/trace?kind=fwd&pallet=${encodeURIComponent(CHILD)}`)
    check('[11] Truy tem gốc thấy cả tem con ".1" (tách / trả lẻ); truy tem con thấy cả tem gốc',
      fromParent.s === 200 && codesOf(fromParent).includes(CHILD) && fromChild.s === 200 && codesOf(fromChild).includes(PARENT),
      `gốc→con: http=${fromParent.s} ${codesOf(fromParent).includes(CHILD)} · con→gốc: http=${fromChild.s} ${codesOf(fromChild).includes(PARENT)}`)
    for (const id of ids11) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  }
  // [12] CHIỀU NGƯỢC (ST-41) + PHẠM VI LOẠI KHO TRÊN NHÁNH GIAO (ST-40), 15/12:
  // P1 (mã loại A) nhặt lẻ cho NPP A 30 thùng (chuyến 1) và NPP B 20 thùng (chuyến 2); P2 (mã loại B) giao NPP A 10 thùng.
  // "NPP A đã nhận những lô nào?" ⇒ chỉ dòng giao của NPP A (P1 30 + P2 10), không lẫn chuyến của NPP B.
  // Người chỉ được giao loại A tra cùng câu ⇒ chỉ P1 30 (dòng mã loại B không hiện).
  {
    const mats = await restAll('Material', 'select=id,material_code,category&category=not.is.null&is_active=is.true&order=material_code')
    const byCat = new Map(); for (const m of mats) if (!byCat.has(m.category)) byCat.set(m.category, m)
    const [mA, mB] = [...byCat.values()]
    if (!mA || !mB) check('[12] Fixture: hai mã khác loại kho', false, 'thiếu')
    else {
      const day = '2019-03-20'
      const mkG = n => ({ id: randomUUID(), warehouse_id: FIX.WH_QR.id, group_code: `${T12}_X${n}`, status: 'COMPLETED', planned_date: day, delivery_date: day, updated_at: NOW })
      const g1 = mkG(1), g2 = mkG(2); fx12.gdo.push(g1.id, g2.id)
      await restWrite('GroupDeliveryOrder', 'POST', null, [g1, g2])
      const nppA = `${T12} NPP A`, nppB = `${T12} NPP B`
      const dA = { id: randomUUID(), gdo_id: g1.id, delivery_code: `${T12}-DA`, distributor_name: nppA, updated_at: NOW }
      const dB = { id: randomUUID(), gdo_id: g2.id, delivery_code: `${T12}-DB`, distributor_name: nppB, updated_at: NOW }
      fx12.od.push(dA.id, dB.id)
      await restWrite('OutboundDelivery', 'POST', null, [dA, dB])
      const it = (d, m, n) => ({ id: randomUUID(), do_id: d.id, material_id: m.id, material_code_raw: m.material_code, cartons_ordered: n, cartons_scanned: n, updated_at: NOW })
      const i1 = it(dA, mA, 30), i2 = it(dB, mA, 20), i3 = it(dA, mB, 10); fx12.oi.push(i1.id, i2.id, i3.id)
      await restWrite('OutboundItem', 'POST', null, [i1, i2, i3])
      const P1 = `${T12}_P1`, P2 = `${T12}_P2`
      const se = (i, p, n) => ({ id: randomUUID(), item_id: i.id, pallet_code: p, cartons_scanned: n, scanned_at: `${day}T03:00:00Z`, updated_at: NOW })
      const ses = [se(i1, P1, 30), se(i2, P1, 20), se(i3, P2, 10)]; fx12.ose.push(...ses.map(s => s.id))
      await restWrite('OutboundScanEntry', 'POST', null, ses)

      const r = await api(`/wms/trace?kind=rev&npp=${encodeURIComponent(nppA)}`)
      const sh = r.j?.data?.shipments ?? [], sm = r.j?.data?.summary ?? {}
      check('[12a] Ngược theo NPP A → chỉ dòng giao của NPP A (không lẫn chuyến NPP B dùng chung pallet), Khách = 1, SL đã giao = 40',
        r.s === 200 && sh.length === 2 && sh.every(x => x.distributor_name === nppA) && sm.customers === 1 && sm.trips === 1 && Number(sm.qty_shipped) === 40,
        `http=${r.s} dòng=${sh.length} NPP=${[...new Set(sh.map(x => x.distributor_name))].join('/')} khách=${sm.customers} chuyến=${sm.trips} SL=${sm.qty_shipped}`)
      // [16a] (17/12) ô tổng phải theo TỪNG đơn vị + mỗi dòng mang đơn vị của mã — trước đây cộng số gốc mọi mã rồi in không đơn vị
      {
        const mu = new Map((await restAll('Material', `select=id,base_unit,entry_unit,units_per_carton&id=in.(${mA.id},${mB.id})`)).map(m => [m.id, m]))
        const exp = new Map()
        for (const [m, n] of [[mA, 30], [mB, 10]]) {
          const u = mu.get(m.id), e = !!u.entry_unit && Number(u.units_per_carton) > 0
          const k = String((e ? u.entry_unit : u.base_unit) ?? '').trim().toUpperCase()
          exp.set(k, (exp.get(k) ?? 0) + (e ? n / Number(u.units_per_carton) : n))
        }
        const got = new Map((sm.shipped_by_unit ?? []).map(x => [x.unit, Number(x.qty)]))
        const same = got.size === exp.size && [...exp].every(([k, v]) => Math.abs((got.get(k) ?? -1) - v) < 0.002)
        const rowOk = sh.length > 0 && sh.every(x => { const u = [...mu.values()].find(z => z.base_unit === x.base_unit && z.entry_unit === x.entry_unit); return !!u && Number(u.units_per_carton ?? 0) === Number(x.units_per_carton ?? 0) })
        check('[16a] Tổng đã giao cộng theo từng đơn vị chính, dòng giao mang đơn vị của mã', same && rowOk && Array.isArray(sm.returned_by_unit) && Array.isArray(sm.on_hand_by_unit),
          `mong đợi=${JSON.stringify([...exp])} nhận=${JSON.stringify(sm.shipped_by_unit ?? null)} đơn vị dòng=${rowOk}`)
      }
      const rt = await api(`/wms/trace?kind=trip&value=${encodeURIComponent(g2.group_code)}`)
      const sht = rt.j?.data?.shipments ?? []
      check('[12b] Kiểu cũ "chuyến" (kind=trip) → chỉ dòng của chuyến 2', rt.s === 200 && sht.length === 1 && sht[0].group_code === g2.group_code,
        `http=${rt.s} dòng=${sht.length} chuyến=${[...new Set(sht.map(x => x.group_code))].join('/')}`)

      // tài khoản chỉ được giao loại A, quyền xem Truy xuất lô
      const pw = 'Qa' + randomUUID().slice(0, 10) + '!'
      fx12.jt = randomUUID(); fx12.emp = randomUUID()
      await restWrite('JobTitle', 'POST', null, [{ id: fx12.jt, name: `${T12} chuc danh`, updated_at: NOW, module_permissions: { traceability: ['view'] } }])
      await restWrite('Employee', 'POST', null, [{ id: fx12.emp, employee_code: T12.slice(0, 20), name: `${T12} nv`, email: `${T12.toLowerCase()}@test.local`,
        password: await bcrypt.hash(pw, 10), is_active: true, job_title_id: fx12.jt, warehouse_id: FIX.WH_QR.id, warehouse_scope: 'ASSIGNED',
        allowed_categories: [mA.category], updated_at: NOW }])
      await restWrite('UserWarehouseAccess', 'POST', null, [{ id: randomUUID(), employee_id: fx12.emp, warehouse_id: FIX.WH_QR.id }])
      const tk = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `${T12.toLowerCase()}@test.local`, password: pw }) })).json().catch(() => null))?.data?.token
      if (!tk) check('[12c] Đăng nhập tài khoản loại A', false, 'không có token')
      else {
        const rs = await fetch(`${BASE}/api/wms/trace?kind=rev&npp=${encodeURIComponent(nppA)}`, { headers: { Authorization: `Bearer ${tk}` } })
        const js = await rs.json().catch(() => null)
        const shs = js?.data?.shipments ?? []
        check(`[12c] Người chỉ được giao loại ${mA.category} tra ngược NPP A → chỉ dòng mã loại ${mA.category} (P1 30), không thấy mã loại ${mB.category}`,
          rs.status === 200 && shs.length === 1 && shs[0].pallet_code === P1 && Number(js?.data?.summary?.qty_shipped) === 30,
          `http=${rs.status} dòng=${shs.length} tem=${shs.map(x => x.pallet_code).join(',')} SL=${js?.data?.summary?.qty_shipped}`)
        // [12g] user chốt 16/12 (rà Gemini ST-40(2)): bảng hồ sơ Truy xuất theo thùng chỉ cho người có quyền ĐIỀU TRA.
        // Tài khoản này chỉ có quyền xem ⇒ danh sách + chi tiết hồ sơ 403. Bản cũ: 200, thấy hành trình toàn công ty.
        const hdr = { headers: { Authorization: `Bearer ${tk}` } }
        const li = await fetch(`${BASE}/api/wms/trace/investigations`, hdr)
        const di = await fetch(`${BASE}/api/wms/trace/investigations/${invId ?? randomUUID()}`, hdr)
        check('[12g] Người chỉ có quyền xem Truy xuất lô → không mở được bảng / chi tiết hồ sơ truy xuất theo thùng (403)',
          li.status === 403 && di.status === 403, `danh sách=${li.status} chi tiết=${di.status}`)
      }

      // [12e][12f] ST-46 (3): P3 chia cho NPP C (15) và NPP D (25) trên CÙNG chuyến 3; NPP D trả 5 (phiếu trả mang ship-to D).
      // Bản cũ gán phần trả vào dòng đầu của (tem, chuyến) = dòng NPP C ⇒ tra theo tem thấy C trả 5, tra ngược NPP C thấy C trả 5.
      const g3 = mkG(3); fx12.gdo.push(g3.id)
      await restWrite('GroupDeliveryOrder', 'POST', null, [g3])
      const nppC = `${T12} NPP C`, nppD = `${T12} NPP D`
      const dC = { id: randomUUID(), gdo_id: g3.id, delivery_code: `${T12}-DC`, distributor_name: nppC, ship_to_code: `${T12}C`, updated_at: NOW }
      const dD = { id: randomUUID(), gdo_id: g3.id, delivery_code: `${T12}-DD`, distributor_name: nppD, ship_to_code: `${T12}D`, updated_at: NOW }
      fx12.od.push(dC.id, dD.id)
      await restWrite('OutboundDelivery', 'POST', null, [dC, dD])
      const iC = it(dC, mA, 15), iD = it(dD, mA, 25); fx12.oi.push(iC.id, iD.id)
      await restWrite('OutboundItem', 'POST', null, [iC, iD])
      const P3 = `${T12}_P3`
      const s3 = [{ ...se(iC, P3, 15), scanned_at: `${day}T03:00:00Z` }, { ...se(iD, P3, 25), scanned_at: `${day}T04:00:00Z` }]
      fx12.ose.push(...s3.map(s => s.id))
      await restWrite('OutboundScanEntry', 'POST', null, s3)
      const piId = randomUUID(), retId = randomUUID(); fx12.pi.push(piId); fx12.ret.push(retId)
      await restWrite('ProductionImport', 'POST', null, [{ id: piId, updated_at: NOW }])
      await restWrite('inbound_return', 'POST', null, [{ id: retId, return_code: `${T12}_RT`, warehouse_id: FIX.WH_QR.id, gdo_id: g3.id,
        group_code: g3.group_code, ship_to_code: dD.ship_to_code, ship_to_name: nppD, qa_hold: false, created_at: NOW, updated_at: NOW }])
      await restWrite('inbound_return_scan', 'POST', null, [{ id: randomUUID(), return_id: retId, import_order_id: piId,
        source_pallet_code: P3, merged: false, qty_base: 5, surplus: false, created_at: NOW, updated_at: NOW }])
      const rf = await api(`/wms/trace?kind=trip&value=${encodeURIComponent(g3.group_code)}`)
      const shf = (rf.j?.data?.shipments ?? []).filter(x => x.pallet_code === P3)
      const retOf = npp => Number(shf.find(x => x.distributor_name === npp)?.returned ?? -1)
      check('[12e] Tra theo chuyến: phần NPP D trả (5) nằm ở dòng NPP D, dòng NPP C trả 0 (trước gán cho NPP đầu)',
        rf.s === 200 && retOf(nppD) === 5 && retOf(nppC) === 0, `http=${rf.s} C=${retOf(nppC)} D=${retOf(nppD)}`)
      const rc = await api(`/wms/trace?kind=rev&npp=${encodeURIComponent(nppC)}`)
      check('[12f] Tra ngược NPP C → SL trả về 0 (NPP C không trả gì)',
        rc.s === 200 && Number(rc.j?.data?.summary?.qty_returned ?? -1) === 0 && Number(rc.j?.data?.summary?.qty_shipped) === 15,
        `http=${rc.s} trả=${rc.j?.data?.summary?.qty_returned} giao=${rc.j?.data?.summary?.qty_shipped}`)
    }
  }

  // [12d] ST-42 (15/12): kiểu tra CŨ (ở đây: NPP chứa chữ "a" — gần như mọi khách) cũng trần 5000 tem như kiểu tổ hợp.
  // Trước đây gom hết tem của mọi chuyến khớp rồi kéo cả họ pallet + mọi dòng giao ⇒ kho lớn quá hạn truy vấn. Dữ liệu nhỏ
  // (staging) thì số tem < 5000 nên phép kiểm qua tự nhiên; DB tại máy (175k dòng quét) mới thật sự chạm trần.
  {
    const r = await api('/wms/trace?kind=npp&value=a')
    const sm = r.j?.data?.summary ?? {}
    check('[12d] Tra NPP "a" (kiểu cũ) → tối đa 5000 tem, chạm trần thì báo codes_truncated',
      r.s === 200 && Number(sm.pallets ?? 0) <= 5000 && (Number(sm.pallets) < 5000 || sm.codes_truncated === true),
      `http=${r.s} tem=${sm.pallets} cắt=${sm.codes_truncated}`)
    // [16b] không điều kiện nào khớp ⇒ ba tổng theo đơn vị vẫn là mảng rỗng (màn đọc .length)
    const z = (await api('/wms/trace?kind=fwd&pallet=KHONGCOTEMNAY')).j?.data?.summary ?? {}
    check('[16b] Không có kết quả → tổng theo đơn vị là mảng rỗng', [z.shipped_by_unit, z.returned_by_unit, z.on_hand_by_unit].every(a => Array.isArray(a) && a.length === 0), JSON.stringify(z).slice(0, 160))
  }
} finally {
  // [12] dọn
  for (const id of fx12.ret) await restWrite('inbound_return', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of fx12.pi) await restWrite('ProductionImport', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of fx12.ose) await restWrite('OutboundScanEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of fx12.oi) await restWrite('OutboundItem', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of fx12.od) await restWrite('OutboundDelivery', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of fx12.gdo) await restWrite('GroupDeliveryOrder', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (fx12.emp) {
    await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${fx12.emp}`).catch(() => {})
    await restWrite('auth_login_events', 'DELETE', `email=eq.${T12.toLowerCase()}@test.local`).catch(() => {})
    await restWrite('Employee', 'DELETE', `id=eq.${fx12.emp}`).catch(() => {})
  }
  if (fx12.jt) await restWrite('JobTitle', 'DELETE', `id=eq.${fx12.jt}`).catch(() => {})
  // Dọn 0 sót: ảnh storage → hồ sơ → dòng sổ → trang sổ (ảnh trước, kẻo orphan trong bucket)
  if (invId) {
    try {
      const env = ENV   // qua lib.mjs: tại máy là cổng giả, không phải staging
      if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
        await fetch(`${env.SUPABASE_URL}/storage/v1/object/trace-photos/${invId}/1.png`,
          { method: 'DELETE', headers: { Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } })
    } catch { /* thiếu .env → ảnh 70 byte nằm lại, không chặn gói */ }
  }
  await restWrite('trace_investigations', 'DELETE', `note=like.*SIMTRC*`).catch(() => {})
  await restWrite('packing_logs', 'DELETE', `pallet_code=eq.${PAL}`).catch(() => {})
  await restWrite('packing_runs', 'DELETE', `id=eq.${RUN_ID}`).catch(() => {})
}
finish('TRACE-INVESTIGATE')
