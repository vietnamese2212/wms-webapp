---
name: qr-scan-flow
description: Áp dụng khi làm/ sửa BẤT KỲ tính năng quét QR (scan camera) nào — Inbound, Outbound, Inventory, Attendance. Gồm (A) quét ĐƠN 1 mã/lần (flow confirm vs instant, camera keep-alive, unlockAudio/playBeep, auto-resume 1.5s, parse QR); (B) quét HÀNG LOẠT nhiều QR trong 1 khung hình kiểu Scandit MatrixScan (BarcodeDetector native + fallback zxing-wasm, dedupe client, khung màu overlay, ống kính/zoom/torch, giới hạn quang học tem nhỏ).
---

# QR Scan Flow

> Có **2 kiểu**: **ĐƠN** (1 mã/lần, mục 1→7 bên dưới) và **HÀNG LOẠT** (nhiều QR/khung, mục "Multi-QR batch scan" cuối file). Chọn kiểu theo nghiệp vụ: xác nhận/ghi DB từng mã → ĐƠN; đếm/gom nhiều tem cùng lúc (pallet, kiện) → HÀNG LOẠT.

## Hai loại flow (kiểu ĐƠN)
- **Confirm** (Inbound): Scan → pause → preview → "Lưu" → API → auto-resume 1.5s
- **Instant** (Outbound/Inventory/Attendance): Scan → API ngay → auto-resume 1.5s / pause khi lỗi
- **Nhiều tem một lượt** (check đổ bồn): `QRScanDialog continuous` — `onScan` trả `Promise<boolean>`, `true` = quét tiếp sau 1,2 giây, `false` = dừng cho xem lỗi. Tem vừa nhận đọc lại thì bỏ qua (`utils/scanRepeat.ts`); lỗi "đã quét rồi" từ máy chủ cũng trả `true`, đừng bắt người quét bấm giữa mỗi tem

## QRScanner component
`frontend/src/components/shared/QRScanner.tsx` — `forwardRef<QRScannerHandle>` với method `resume()`.
Sau mỗi scan: tự `pause(true)` rồi gọi `onScan(text)`. Parent tự resume.

## Camera keep-alive (quan trọng)
Mount một lần, dùng CSS `hidden` thay vì unmount (giữ state phiên quét: đếm, card kết quả):
```tsx
{hasOpenedScan && <ScanDialog open={showScan} ... />}
// Bên trong ScanDialog:
<div className={`fixed inset-0 z-50 ${open ? '' : 'hidden'}`}>
```
Khi re-open: `useEffect([open]) → setTimeout(() => scannerRef.current?.resume(), 50)`
**Flow KHÔNG auto-resume (vd Fill — quét xong còn thao tác dài) → thêm `stopOnScan`:** bắt được mã = chụp khung cuối làm ảnh đóng băng rồi TẮT HẲN camera (đèn tắt, 0 pin); `resume()` tự bật lại (~0,5s, không hỏi quyền). Flow auto-resume 1,5s (Xuất/Nhập) ĐỪNG bật cờ này — tắt/bật liên tục chỉ thêm trễ.
**Truyền `<QRScanner active={open} />` khi overlay keep-mounted** — không truyền là camera CHẠY NGẦM sau khi user đóng (đèn sáng, tốn pin — user bắt 05/08 ở màn quét Fill). `active=false` tắt hẳn stream; mở lại tự bật, KHÔNG hỏi quyền lại (trình duyệt nhớ quyền theo origin). Ratchet `qrscanner_keepmounted_without_active` gác. Màn quét unmount khi đóng thì không cần `active`.

## Confirm Flow — state cốt lõi
```tsx
const [pendingQR, setPendingQR] = useState<string | null>(null)
// handleScan: setPendingQR + validate client-side
// handleSave: gọi API → onSuccess: resume sau 1.5s / onError: KHÔNG resume
// dismissPending ("Quét tiếp"): clear state + resume ngay
```
UI: nút "Quét tiếp" top-center (`top-[8%]`) khi `pendingQR` set; nút "Lưu" center khi validation.ok.

## Instant Flow — template
```tsx
function handleScan(raw: string) {
  playBeep()
  doAction({ qr_code: raw }, {
    onSuccess: () => { setFeedback('success'); setTimeout(() => scannerRef.current?.resume(), 1500) },
    onError:   () => { setFeedback('error') },  // không auto-resume
  })
}
```

## Audio
```ts
unlockAudio()  // trên gesture mở scanner
playBeep()     // trong handleScan
```

## QR string format (Inbound)
`ddmmyy_MATERIAL_CYCLE_MACHINE_SEQUENCE_...` — split by `_`, min 5 parts. Sau parse ngày: `isNaN(date.getTime())` trước khi dùng.

## Checklist implement QR mới (kiểu ĐƠN)
- [ ] Mount camera một lần (CSS hidden)
- [ ] `unlockAudio()` khi mở, `playBeep()` khi scan
- [ ] Lỗi: banner đỏ inline, không auto-resume
- [ ] Thành công: auto-resume 1500ms
- [ ] Nút "Quét tiếp" để manual resume khi lỗi

---

# Multi-QR batch scan (quét HÀNG LOẠT nhiều QR/khung — kiểu Scandit MatrixScan)

> Dùng khi cần bắt **nhiều tem QR cùng lúc** trong 1 khung camera (vd 1 pallet 140 thùng, mỗi thùng 1 QR 2cm) — không confirm/ghi DB từng mã mà **gom + dedupe client** rồi xử lý cả lô.
> **Implement mẫu (copy được cho app sau): `frontend/src/pages/wms/MultiScanTest.tsx`** — trang độc lập, không gọi API, đủ engine + overlay + dedupe + ống kính + lịch sử phiên. Đây là nguồn chuẩn, đọc file này khi làm tính năng multi-scan mới.

## Kiến trúc engine — 2 tầng (bắt buộc để chạy được trên MỌI máy)
1. **BarcodeDetector native** (`window.BarcodeDetector`) — Android Chrome: nhanh, đa mã, decode thẳng từ `<video>`. Kiểm hỗ trợ QR: `getSupportedFormats()` phải include `'qr_code'`.
2. **Fallback zxing-wasm** (`zxing-wasm/reader`) — iPhone/Safari + desktop (KHÔNG có BarcodeDetector). Vẽ frame vào canvas → `readBarcodes(imageData, { formats:['QRCode'], maxNumberOfSymbols: 64, tryHarder, tryRotate:true })`.
   - Load wasm nội bộ (không CDN): `import('zxing-wasm/reader/zxing_reader.wasm?url')` + `prepareZXingModule({ overrides:{ locateFile } })`.
```ts
async function detectFrame(video) {
  if (engineRef.current === 'native' && detectorRef.current) {
    const found = await detectorRef.current.detect(video)          // đa mã, tọa độ cornerPoints
    return found.map(b => ({ text: b.rawValue, points: b.cornerPoints }))
  }
  // WASM: downscale về wasmWidth rồi decode ImageData, quy tọa độ về pixel video gốc (nhân 1/scale)
}
```

## Vòng quét (loop) — không dùng requestVideoFrameCallback
`setTimeout(loop, native ? 50 : 15)`. Bỏ frame khi `pausedRef | video.readyState<2 | document.hidden`. Đo `decode ms` bằng EMA (`ema*0.8 + ms*0.2`) để hiện tốc độ ổn định + so máy.

## Dedupe client + chống "bóng ma" (cốt lõi độ chính xác)
- `Map<text, { valid, at, hits }>` — key = nội dung QR. Mỗi frame thấy lại → `hits++`.
- **Mã ĐÚNG định dạng: nhận NGAY lần đầu** (hits≥1). QR có mã sửa lỗi Reed-Solomon → gần như KHÔNG thể decode nhầm ra đúng cấu trúc → không cần chờ 2 lần (chờ 2 lần chỉ làm chậm, user từ chối).
- **Mã SAI định dạng: cần ≥`INVALID_MIN_HITS` (=2) lần** mới hiện → diệt "bóng ma" (giải rác 1 frame lúc lia máy/mờ). Bộ lọc hiển thị + lưu: `c.valid || c.hits >= INVALID_MIN_HITS`.
- **Validate theo định dạng nghiệp vụ** (regex riêng từng app) để tách hợp lệ/sai — đây là phần app-specific, thay theo tem của bạn.
- Feedback: `playBeep()` + `navigator.vibrate?.(40)` khi có mã hợp lệ MỚI; beep khác tần số khi mã sai mới.

## Overlay khung màu (phản hồi tức thì)
(Riêng trang Quét loạt từ 25/12, user chốt: quét liên tục, **đỏ** = bắt được kể cả mã trùng, kêu tít lại mỗi 350 ms khi mã còn trong khung; vàng = đang xác nhận. Bộ màu dưới đây dùng cho luồng thật.)
Vẽ đa giác 4 góc lên `<canvas>` phủ trên video: **xanh**=mã mới nhận · **xám**=đã quét (dup) · **vàng**=đang xác nhận (pending, chưa đủ hits) · **đỏ**=sai định dạng. Map tọa độ video→element theo **object-contain** (`scale = Math.min(W/vw, H/vh)` + offset canh giữa) — phải khớp CSS video (`object-contain` hiện TRỌN khung = đúng vùng đang quét; đừng `object-cover` sẽ crop cạnh gây hiểu nhầm "chưa bao trùm").

## Quang học tem nhỏ — GIỚI HẠN VẬT LÝ phải biết trước khi hứa
- QR 2cm cần **~64–100px** trong ảnh mới decode. Video **cap ~4K** kể cả điện thoại 48MP (chỉ ImageCapture/Android cho still 48MP). ⇒ khoảng cách làm việc thực tế **~20–60cm** cho tem 2cm ở 4K.
- **Độ phân giải xử lý WASM = đòn bẩy khoảng cách**: mặc định phải để **GỐC (native res, đừng downscale về 1920)** — downscale làm giảm khoảng cách quét. Cho user nút chọn 1280/1920/2560/Gốc để cân tốc độ↔xa.
- `tryHarder` = quét được xa/mờ hơn nhưng chậm hơn → để user bật khi cần.
- **Ống kính**: dò ống góc siêu rộng qua `enumerateDevices()` (label regex `/ultra|siêu r|0\.5|wide angle/i`, chỉ có nhãn SAU khi đã cấp quyền camera). 0.5× bao trùm hơn nhưng QR nhỏ đi (đánh đổi). Zoom quang + torch qua `track.getCapabilities()/applyConstraints({ advanced:[{zoom}|{torch}] })` (đọc caps thẳng từ track, state có thể chưa kịp cập nhật).
- **iOS Safari = trần cứng**: không BarcodeDetector, không ImageCapture → chỉ WASM + video ≤4K. Đừng hứa 48MP still trên iPhone.
- **Che khuất**: chỉ QR bề mặt + chìa ra ngoài mới quét được; pallet đặc ~23% thùng khuất hẳn → multi-scan KHÔNG thay được quét từng mặt nếu cần đủ 100%.

## Nhớ setup + lịch sử phiên (localStorage)
- Setup nhớ giữa các lần quét: `{ wasmWidth, lens, zoom, tryHarder }` (`saveSettings` mỗi khi đổi; khôi phục trong `start()`).
- **Dừng = LƯU phiên + XÓA data** (sẵn sàng pallet kế tiếp); **Tạm dừng = GIỮ data**. Rời trang khi đang quét vẫn chốt phiên (cleanup effect). Lưu ≤20 phiên gần nhất kèm engine/res/decode-ms/danh sách mã → xuất JSON để phân tích trên máy thật.

## Checklist implement multi-scan mới
- [ ] Engine 2 tầng: BarcodeDetector native → fallback zxing-wasm (load wasm nội bộ, không CDN)
- [ ] `maxNumberOfSymbols` đủ lớn (vd 64); quy tọa độ WASM về pixel video gốc
- [ ] Dedupe `Map<text>`; hợp lệ nhận ngay, sai định dạng cần ≥2 hits (lọc bóng ma)
- [ ] Overlay khung màu new/dup/pending/invalid, map theo object-contain (khớp CSS video)
- [ ] Độ phân giải xử lý mặc định GỐC; nút chọn res + `tryHarder`; ống kính 0.5×/zoom/torch nếu máy hỗ trợ
- [ ] Nhớ setup (localStorage) + phiên: Dừng=lưu+xóa, Tạm dừng=giữ
- [ ] Biết trước giới hạn quang học (khoảng cách ~20–60cm tem 2cm, iOS không native, che khuất) — đừng hứa quá

---

# Camera gắn xe nâng (thử nghiệm 2/12/2026)

Tab **"Camera xe nâng"** của trang Quét loạt (`/wms/multi-scan`, chỉ superadmin). Chưa nối luồng thật, không ghi dữ liệu.
- UI: `frontend/src/components/wms/ForkliftCamTest.tsx` — nguồn hình là camera của máy hoặc MỘT CLIP quay sẵn (mốc thời gian = thời gian clip, chạy lại ra cùng kết quả). Dùng chung `createScanEngine('QR')` + `drawBoxes`.
- Luật (hàm thuần, test `backend/tests/unit/forkliftCam.test.ts` — mỗi ca là một dòng bảng "tình huống → app làm gì" đã gửi user): `frontend/src/utils/forkliftCam.ts`. **Chỉ tính ở lúc CÀNG ĐỔI TRẠNG THÁI** (tham số `loaded` của `camStep`, phải giữ ≥ 1 s): trống → có hàng = LẤY (tem to nhất, gần giữa khung, trong số tem thấy SAU CÙNG trước lúc mất hình — `camBest(…, lastMs)`; ngang nhau thì giữ nhóm ứng viên, chốt bằng tem thấy lại khi lùi ra) · có hàng → trống = ĐẶT (nhãn to nhất trong ±`dropWindowMs`; hai nhãn ngang nhau ⇒ lái xe chạm chọn `camChooseLoc`; không có ⇒ không thấy nhãn) · nhấc lại tại chỗ trong `readjustMs` ⇒ gộp. Ngoài hai lúc đó tem / nhãn chỉ vào nhật ký. Mã đúng định dạng tem = pallet, mã khác = nhãn vị trí.
- **Vì sao không dùng "thấy rồi mất tem = đã lấy" (luật đầu tiên, bỏ 2/12 tối):** camera bật suốt trên xe chạy khắp kho ⇒ tem xuất hiện / biến mất liên tục mà càng không động. Luật đó sai cả 6 tình huống: lướt qua kệ, nhiều tem trong khung, đổi ý không nhấc, xe khác chạy ngang, đặt chỗ không nhãn rồi quay đầu thấy nhãn khác, chạy ngang nhãn rồi mới đặt — và một lần đoán sai khoá nhầm pallet, bỏ qua mọi lần lấy thật sau đó.
- **Tín hiệu càng (user chốt 2/12: chỉ có camera):** đoán từ độ nét ảnh — `frameSharpness` (khung vẽ cao 136×4 px rồi lấy trung bình ô 4×4 — `boxLuma`; để trình duyệt thu thẳng về 136 px thì vân thùng thành nhiễu, không tách được — bỏ dải đen) + `blurLoadStep` (trung vị 2 s < ngưỡng ⇒ có hàng; về trống khi > ngưỡng × 1,1). Clip mẫu: chở ≤ ~750, càng trống ≥ ~790 kể cả lúc áp sát để xúc ⇒ khe hẹp, màn thử có nút "Đo lúc càng trống / có hàng" để hiệu chỉnh theo camera; có chế độ "Bấm tay" giả lập. Ô giữa khung KHÔNG tách được (lúc áp sát để xúc trông y như lúc chở) — phải đo cả khung. Cảm biến ở giá càng: user để ngỏ — lắp được thì đưa tín hiệu vào đúng tham số `loaded`, không sửa luật.
- Số đo trên clip mẫu của user (camera trên giá nâng, khung 608 px ngang): tem pallet cạnh ~52–62 px đọc được lúc tiến tới và lúc lùi ra; trong lúc chở camera áp sát hàng nên không thấy tem; nhãn vị trí trên trụ kệ quá nhỏ, KHÔNG đọc được ⇒ muốn chạy thật phải in nhãn vị trí to hơn.
- **Mô phỏng luồng Nhập (2/12, user: "mô phỏng trước, chưa áp dụng gì quá mạnh"):** khối `ForkliftCamSim.tsx` trong tab hỏi `POST /wms/forklift-cam/simulate-inbound` (quyền `inbound.view`, CHỈ ĐỌC — test khoá không có lệnh ghi) cho từng cặp "pallet X đặt ở Y" (camera suy ra hoặc gõ tay). Luật trả lời "sổ đang ghi gì · nhắc tại xe · khi tự ghi" ở hàm thuần `backend/src/utils/forkliftCamSim.ts`, mỗi nhánh ứng với một trong 20 quyết định user tích 2/12 (ghi ở đầu file + memory `forklift-camera-plan-2026-12-02`). Chưa có cửa nào ghi tồn từ camera.
- **Rà soát tình huống 2/12 (Claude + Gemini 4 Hydrogen):** `docs/plans/FORKLIFT_CAM_REVIEW_2026-12-02.md`. 39 ca chạy thật ở `backend/tests/unit/forkliftCamScenarios.test.ts` — ca đúng chạy bằng `it`, ca còn sai (LỖ ĐÃ BIẾT) chạy bằng `it.fails`; sửa luật làm ca nào đúng thì bỏ cờ `gap` của ca đó. Lỗ lớn nhất: mọi QR không phải tem đều thành "nhãn vị trí" (QR vỏ thùng, biển PCCC, tem in lỗi) ⇒ phải tách ba loại mã theo danh mục vị trí của kho. Sửa luật nào thì chạy lại file này trước.

---

# Đầu đọc Cognex DataMan làm camera (16/12/2026)

Nút **Cognex** ở cả hai tab của `/wms/multi-scan`. Trình duyệt không nói chuyện được với đầu đọc (TCP 23) nên cần cầu nối chạy trên CÙNG máy tính: `scripts/cognex/noi-cognex.cmd` (hoặc `node scripts/cognex/bridge.mjs`, đổi địa chỉ bằng `COGNEX_HOST`, cho thêm trang web bằng `COGNEX_ORIGINS`).
- `frontend/src/utils/cognexCam.ts` vẽ hình lên canvas rồi `captureStream()` ⇒ ra một `MediaStream` như webcam: engine, khung màu, gom mã, luật xe nâng dùng nguyên. Màn khác muốn có Cognex thì gọi `openCognexCam()`, đừng viết đường thứ hai.
- **Phải hỏi `hasNewFrame(video)` trước khi giải:** Cognex chỉ ~6 khung/s, vòng quét chạy nhanh hơn nhiều ⇒ một khung bị giải nhiều lần và mã rác đủ `MIN_HITS_1D` để được nhận.
- **Phóng 2× trước khi tìm mã** (đo bằng khung mô phỏng rộng 1,2 m, tem 88 mm 33 ô ≈ 2,8 px/ô, hơi nhòe: nguyên cỡ 1/12, phóng 2× 12/12). Hình xin bằng BMP vì đầu đọc nén JPEG mất ~150 ms (3 → 6 khung/s).
- Sáng tự chỉnh ở app (`nextLight` + `lightToCamera`), không dùng auto của đầu đọc. Đo sáng ở giữa khung, giữ giấy trắng không cháy rồi nâng vùng tối khi vẽ (`GAMMA`) — đừng phơi theo vùng tối, tem sẽ cháy trắng. Số "Độ nét" (cần ≥ `FOCUS_OK` khi có tem giữa khung) để vặn ống kính, đã trừ hạt nhiễu. Cấu hình chỉ nằm ở bộ nhớ tạm, không `CONFIG.SAVE`.
- **Quang học:** cảm biến 1280×1024, tem 88 mm cần khung ngang ≤ ~1,2 m. Khung 1,2 × 0,96 m ở khoảng cách: ống 6 mm ≈ 1,06 m · 8 mm ≈ 1,4 m · 12 mm ≈ 2,1 m.
- **Tem chạy qua (20/12, pallet 5–10 km/h):** đầu đọc TỰ GIẢI mỗi lần chụp, cầu nối đẩy mã qua `/codes` ⇒ `cam.onHits()` đưa vào cùng sổ mã (Quét loạt). Hình cho màn xem chỉ ~3 tấm/s cỡ nửa; đo không có mã trong khung ≈ 13 lần giải/s. Phơi giữ 1 ms, tăng khuếch đại trước (`lightToCamera`) — phơi 15 ms làm mã đưa qua nhòe vệt. Tem giấy chạy nhanh cần đèn LED rọi.
- **Bẫy DMCC:** đầu đọc bị kẹt (IMAGE.SEND trả mãi một ảnh cũ, đổi phơi sáng không đổi gì) ⇒ `||>REBOOT` (cấu hình chưa CONFIG.SAVE nên về gốc, cầu nối tự nạp lại). Kết quả giải có khung `||[1]<mã>` khi `COM.DMCC-RESPONSE 1`, không mã thì `NoReading`.
- Test: `backend/tests/unit/cognexCam.test.ts`. Chưa ghi dữ liệu, chưa nối luồng thật.

# Camera Sentech USB3 Vision (25/12/2026)

Nút **Sentech** cạnh nút Cognex ở cả hai tab của `/wms/multi-scan`. Chạy `scripts/sentech/noi-sentech.cmd` trên máy cắm camera (cần Sentech SDK x64 v2 kèm driver USB3 Vision).
- **Chạy trên máy khác (laptop, máy ở cửa):** `node scripts/sentech/pack.mjs <thư mục>` ra thư mục `Noi-camera-Sentech` kèm `node.exe`, chép sang là chạy; máy đích chỉ cần cài Sentech SDK. Mở app bản trên mạng thì Chrome hỏi quyền mạng cục bộ — phải bấm Cho phép, từ chối thì app báo nhầm là "chưa chạy cầu nối".
- **Một giao thức cho mọi camera nối máy tính:** phần HTTP ở `scripts/cognex/bridge-server.mjs` (`/state` `/frame` `/codes` `/camera`); app khai thông số từng camera ở `LINKED_CAMS` (`cognexCam.ts`: cổng, khuếch đại tối đa, phơi gốc, bề ngang khung). Thêm camera mới = một cầu nối dùng `startBridge` + một dòng `LINKED_CAMS`, không viết đường thứ hai.
- Camera không tự giải mã: cầu nối giải mọi hình cỡ đủ bằng zxing-wasm trên tối đa 6 luồng rồi đẩy qua `/codes`. Đo thật STC-MBS500U3V: camera 35,6 hình/s, giải 23–29 lần/s, app nhận ~5 hình/s để xem.
- **Hình để xem và hình để tìm mã là hai luồng (29/12):** màn lấy mã qua `onHits` (Quét loạt) mở camera với `viaHits` ⇒ cầu nối gửi hình cỡ nửa ~20 hình/s (`/frame?half=1`) và trình duyệt không tìm mã lại; màn tự tìm mã trong hình (Camera xe nâng) vẫn xin cỡ đủ ~5 hình/s. Trước đó Quét loạt trên laptop chỉ 2 hình/s: vẽ 5 MP, tìm mã lần hai, sắp xếp 150 nghìn số mỗi hình để ra số độ nét. Ở nguồn Sentech, Quét loạt chỉ đọc QR / DataMatrix (cầu nối không đọc mã vạch 1D).
- **Cách ghi kết quả của Quét loạt:** mỗi hình giải ra mã = một lần đọc; các lần đọc cùng mã cách nhau ≤ 0,7 giây (`PASS_GAP_MS`) = một lượt. `utils/cognexPasses.ts` tính, `ScanResultTables.tsx` vẽ hai bảng Từng lượt và Theo tem. Tốc độ lấy từ quãng tâm tem đi trong hình (cầu nối gửi 4 góc) với giả định khung rộng 1,58 m; Cognex không gửi góc nên vẫn ước theo thời gian trong khung.
- **Trạm máy quấn (tab Máy quấn):** theo dõi 24/7 nằm TRONG cầu nối (`scripts/sentech/wrap-*.mjs`), app chỉ xem qua `/wrap/*`; sổ và ảnh trên đĩa máy cắm camera, không database, không Vercel. Trạm đang bật thì nó giữ camera và mức sáng (lệnh `/camera` của màn khác bị bỏ qua). Luật và cách thử bằng camera giả: `docs/plans/WRAP_STATION_PLAN.md`. Lệnh đĩa trong cầu nối không được ném lỗi ra ngoài: Windows giữ file vài mili giây là EPERM.
- **Trạm xe nâng (tab Ghi vị trí, 31/12):** cũng nằm trong cầu nối (`fork-*.mjs`), dùng chung hình trực tiếp và chỉnh sáng với máy quấn qua `live-view.mjs`; một camera một trạm. Biết đang chở hàng nhờ hình nhòe hẳn khi pallet áp ống kính, không dùng cảm biến. Ghi tồn là việc của app (`automationForkController.ts`), trạm chỉ nói điều nó thấy. Thử bằng `fake-fork.mjs`. Luật: `docs/plans/FORK_STATION_PLAN.md`.
- `SentechGrab.cs` biên dịch bằng `csc` có sẵn trong Windows, chỉ gửi hình khi được xin (hình mới nhất). Biến `GENICAM_GENTL64_PATH` phải có, thiếu thì báo "StGenTL_x64.cti not found" (cầu nối tự đặt).
- Khuếch đại 0–208, mỗi nấc 0,1 dB (đo: +60 nấc sáng gấp đôi) ⇒ tối đa ~11 lần. Phơi giữ 0,5 ms trước (tem 10 km/h), hết khuếch đại mới phơi dài.
- Không màn nào xin hình quá 3 giây thì nhả camera cho StViewer; StViewer đang mở thì app báo không lấy được hình.
- **Tem chạy nhanh = phơi ngắn, không phải nhiều hình hơn:** app giữ phơi ≤ 1 ms (`maxMs`), cầu nối khử hạt + kéo sáng theo vùng (`scripts/sentech/enhance.mjs`) rồi mới giải; hình trên màn kéo sáng bằng số (`maxDigital`). Đừng để tự phơi theo vùng tối: áo đen giữa khung từng kéo phơi lên 57 ms, tem nhòe. Mô phỏng nhiễu thật ở 1 ms, phòng tối: đọc 0% → 97% (5 km/h), 90% (10 km/h) mỗi hình; 2 ms thì hỏng ở 10 km/h.
- **Khẩu độ ống kính quyết định nhiều nhất:** để f/2–2.8. Đo tem giấy thật ở f/2.8, phơi 1 ms: giấy trắng ~90–130 mức xám, 963 lần đọc trong 40 giây (tem cầm tay, chậm).
