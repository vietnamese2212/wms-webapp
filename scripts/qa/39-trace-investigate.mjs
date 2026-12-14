// GÓI TRACE-INVESTIGATE (tính năng 01/09, v2 cùng ngày — TRUY XUẤT THEO THÙNG):
// bắt buộc Ngày·Giờ·MÁY·CHU KỲ (mã hàng tùy chọn); tem pallet lệch được ±1–3 ngày so chữ in phun
// → GỢI Ý SỔ ĐÓNG GÓI theo Máy+Chu kỳ cửa sổ ±3 ngày, user BUỘC CHỌN 1 sổ → hành trình TOÀN
// CÔNG TY (lot_trace kind='codes' + lịch sử nhập mọi kho) → HỒ SƠ lưu vết.
// Gói tự dựng trang sổ + dòng sổ riêng (tag SIMTRC) nên không phụ thuộc dữ liệu nền, tự dọn 0 sót.
import { login, api, check, finish, restWrite, restAll, FIX, ENV } from './lib.mjs'
import { randomUUID } from 'crypto'

console.log('── GÓI TRACE-INVESTIGATE (truy xuất theo thùng · chọn sổ · hành trình) ──')
await login()

const PAL = `SIMTRC_${Math.floor(Math.random() * 1e6)}`
const RUN_ID = randomUUID()
const NOW = new Date().toISOString()
// Cửa sổ giờ SX cố định: 01:00→01:30 UTC = 08:00→08:30 giờ VN ngày 15-01-2026 (quá khứ xa, không đụng data thật)
const WIN = { date: '2026-01-15', from: '2026-01-15T01:00:00+00:00', to: '2026-01-15T01:30:00+00:00' }

let invId = null
try {
  await restWrite('packing_runs', 'POST', null, {
    id: RUN_ID, warehouse_id: FIX.WH_QR.id, run_date: WIN.date, shift: 'CA1', cycle: '7',
    material_code: FIX.MAT_POOL, machine_code: 'QA1', start_at: WIN.from, status: 'CLOSED',
    created_at: NOW, updated_at: NOW,
  })
  await restWrite('packing_logs', 'POST', null, {
    id: randomUUID(), pallet_code: PAL, material_code: FIX.MAT_POOL, machine_code: 'QA1',
    warehouse_id: FIX.WH_QR.id, qty_cartons: 10, status: 'CLOSED', run_id: RUN_ID,
    open_scan_at: WIN.from, prod_start_at: WIN.from, prod_end_at: WIN.to,
    created_at: NOW, updated_at: NOW,
  })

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
} finally {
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
