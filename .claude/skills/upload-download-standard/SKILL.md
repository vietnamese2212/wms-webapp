# Chuẩn Upload / Download (Excel & bulk data)

> Theo khi thêm/sửa BẤT KỲ tính năng upload file (Excel/bulk) hoặc download/export dữ liệu.
> Sinh từ sự cố thật 25/07: file KH nhập 8.6k dòng / 3.7k nhóm timeout 60s Vercel (ghi tuần tự),
> + yêu cầu user: "nhiều người cùng upload các kế hoạch của các kho họ" + dữ liệu lớn.
> Mẫu chuẩn ĐẦY ĐỦ NHẤT: `inboundPlanController.bulkCreatePlanLines` (parse→validate→upsert→race-safe→recalc lô).

## 0. KIỂM TRƯỚC KHI GHI — 2 PHA (mọi upload, user chốt 29/07)
> "Upload xong file thì hiện lên các vấn đề của file đó với view 80% màn hình, và cho nút xác nhận
> trước khi upload dữ liệu lên." KHÔNG được ghi thẳng rồi mới báo kết quả.

**Luồng:** chọn file → gửi `?preflight=1` (BE parse + validate, **KHÔNG ghi gì**) → `<UploadPreflightPanel>`
80% màn hình → bấm "Xác nhận nhập N …" → FE gửi **LẠI CÙNG File** để ghi thật.
- **BE**: `backend/src/utils/uploadPreflight.ts` — `isPreflight(req)` + `buildPreflight({unit,total,toInsert,toUpdate,skipped,errors,warnings,mode,extra})`.
  Chèn **ĐÚNG 1 dòng** `if (isPreflight(req)) return ok(res, buildPreflight(...))` vào **GIỮA pha kiểm và pha ghi** —
  **Không viết logic kiểm riêng cho preflight** (báo cáo phải sinh từ chính code lúc ghi, kẻo lệch).
  Đếm `toInsert/toUpdate` lấy từ **chính mảng sắp ghi** (không đoán).
- **Gửi file 2 lần** là chủ đích: serverless không có chỗ lưu file tạm giữa 2 request.
- **FE**: `components/shared/UploadPreflightPanel.tsx` (dải ô đếm + chip lọc Lỗi/Cảnh báo + bảng dòng có
  vấn đề + nút Tải danh sách lỗi ra Excel + nút Xác nhận). `UploadExcelDialog` đã 2 pha sẵn — trang mới chỉ cần
  `onUpload={(file, preflight) => hook.mutateAsync({ file, preflight })}`. Hook: `?preflight=1` + **KHÔNG
  invalidateQueries khi preflight** (DB không đổi).
- **Chỉ hiện DÒNG CÓ VẤN ĐỀ + số đếm phần hợp lệ** (không dump mọi dòng) → file 8.600 dòng vẫn không chạm trần 4,5MB.
- **Nói RÕ ngữ nghĩa trên dialog**: all-or-nothing → "File còn N lỗi nên sẽ KHÔNG ghi gì" + `will_write=0` (nút tắt);
  per-row → "N dòng lỗi sẽ bị BỎ QUA".
- **RÀ TỪNG NHÁNH GHI TRƯỚC ĐIỂM RETURN** — 29/07 tìm được 2 chỗ "kiểm trước mà vẫn ghi": nhánh chuyến TẠM DỪNG
  gọi `mergePausedGDO` (ghi ngay trong pha build → preflight phải `continue` + chỉ đếm) và `khvc_lines` upsert tầng raw
  (bọc `if (!isPreflight(req))`). Cách rà: `grep -nE "\.insert\(|\.update\(|\.upsert\(|\.delete\(|\.rpc\("` trong
  KHOẢNG từ đầu hàm tới điểm return preflight — phải RỖNG.
- File hỏng toàn bộ (thiếu cột bắt buộc / không đọc được / 0 dòng dùng được) vẫn trả **400 + banner đỏ** như cũ (đúng
  chuẩn: không có gì để báo cáo).
- **Cổng tự động**: luật ratchet `upload_without_preflight` (`scripts/qa/09-static-gate.mjs`, baseline 0) soi TỪNG route
  `upload.single('file')` → thân hàm controller phải có `isPreflight`. Thêm upload mới mà quên = **cổng ĐỎ**.

## A. PARSE file — map theo TÊN cột
- `sheet_to_json(ws)` mặc định (object theo header) hoặc helper `parseSheetByHeader` (`backend/src/utils/excelHeader.ts`) — alias = {key snake_case + nhãn tiếng Việt}, chuẩn hóa trim/lowercase/bỏ dấu → chịu ĐẢO thứ tự cột + đổi tên nhãn. **KHÔNG map theo vị trí cột** (`header: 1` + mảng KEYS — đảo cột là lệch dữ liệu âm thầm).
- Lấy **sheet ĐẦU TIÊN** (chốt user). Guard cột bắt buộc thiếu → 400 báo tên cột (đừng nuốt).
- **Ô sai kiểu phải BÁO, không đoán (C209).** Một luật `utils/excelCellRules` (BE + mirror FE). Cột số / ngày khai `kind` ở `FieldDef`: `num` (số) · `dec` (số lẻ nhỏ: pallet, tấn một xe, %) · `day` (ngày); `parseSheetByHeader` trả `badCells` (chỉ số dòng → câu lỗi) — cửa phải đẩy vào `errors` rồi bỏ qua dòng đó. Bộ đọc không dùng FieldDef thì gọi `rowCellProblems` / `numberCellProblem` / `dayCellProblem`. Đọc ngày bằng `parseExcelDate` (serial + d/m/yyyy + yyyy-m-d, năm 2000–2099), đọc số bằng `parseVnNumber` / `excelNumber` (phẩy = thập phân). KHÔNG `replace(/[^0-9]/g, '')`: bỏ dấu là 2,5 thành 25. File SAP giữ `cellNum` (phẩy = nghìn), ô ngày hỏng thì cảnh báo. Cửa mới thêm một dòng vào `backend/tests/unit/uploadWrongType.test.ts`; cổng tĩnh `excel_cells_unchecked` nhắc.
- **Dán Excel vào form** đi qua `utils/excelPaste` (`pasteNum` / `pasteCell` + `pasteProblems` hiện câu báo ngay trên form): cột đếm nguyên (thùng, đồng) truyền `{ whole: true }`.
- Template tải về: dấu `*` CHỈ ở cột bắt buộc thực sự (khớp validation BE) — chỉ thêm `*` khi bộ đọc map theo tên đã chuẩn hoá (bộ đọc so tên cột nguyên văn như Xuất kho thì ghi "Bắt buộc: …" ở sheet Hướng dẫn).
- **File mẫu dựng qua `downloadTemplate({ file, sheet, header, title, notes, examples })`** (`utils/excelTemplate.ts`): sheet dữ liệu CHỈ có dòng tên cột, ví dụ nằm ở sheet "Hướng dẫn". Ví dụ trên sheet dữ liệu = người dùng quên xoá là GHI THẬT (C125, đo 20/11: sửa đè vị trí, thêm cước, tạo chuyến). Giá trị danh mục trong ví dụ (loại kho, loại xe, ĐVVT) lấy từ danh mục thật, không viết cứng. Ratchet `template_not_via_helper` gác.
- **Cập nhật bản ghi có sẵn: ô trống GIỮ giá trị đang lưu** — mặc định ("Sức chứa trống = 1") chỉ áp cho dòng MỚI; đổi vị trí theo file vẫn đi `logPalletMoves` như cửa sửa (C128).

## B. VALIDATE
- Số lượng theo BASE UNIT: cột "Thùng" = entry (mã có entry → SỐ NGUYÊN; mã không entry = base, thập phân OK); cột "Hộp"/lẻ = base. Convert 1 lần tại rìa bằng `qtyFromEntryBase`; BE chốt `qtyIntegerError` (422 theo dòng kèm gợi ý quy đổi).
- Chọn ngữ nghĩa rõ: **all-or-nothing** (Tồn kho · Mã hàng · Vị trí kho — 1 dòng lỗi là KHÔNG ghi gì) hoặc **per-row** (KH nhập — dòng lỗi bị loại, trả list lỗi). Ghi rõ trong response VÀ trong hint dialog. **Mặc định nên all-or-nothing với UPLOAD DANH MỤC** (Mã hàng/Vị trí/Tồn): per-row để lại DB NỬA VỜI — sự cố thật 27/07: file Mã hàng có vài dòng khai Entry Unit mà thiếu Đv/Thùng, per-row ghi 2.662 mã rồi liệt kê lỗi ⇒ user phải xoá tay 2.662 mã mới up lại được. Per-row chỉ hợp khi mỗi dòng là 1 GIAO DỊCH độc lập (KH nhập), không phải khi cả file là 1 bộ danh mục.
- Scope kho + loại hàng: guard TRƯỚC khi ghi (all-or-nothing với scope).

## C. GHI — theo LÔ, idempotent, chống đua
1. **Không ghi tuần tự từng dòng/nhóm** (`for...await` per-row): file 8.6k dòng / 3.7k nhóm = hàng nghìn roundtrip nối tiếp → quá `maxDuration=60s`. Mọi thao tác phải LÔ:
   - INSERT: `insert(chunk 500)`.
   - UPDATE nhiều dòng giá trị khác nhau: `upsert(chunk 500, { onConflict: 'id' })` với **FULL RECORD merge trong JS** — upsert thiếu cột NOT NULL bị **23502: Postgres kiểm NOT NULL trên tuple insert TRƯỚC khi xét conflict** (mẫu: materialController).
   - **"FULL RECORD" nghĩa là ĐỦ MỌI CỘT file có thể đắp — không phải chỉ cột thường dùng.** PostgREST dựng INSERT từ **HỢP các key của CẢ LÔ**, nên cột chỉ có mặt ở VÀI dòng sẽ bị **ghi NULL đè** ở những dòng còn lại → **mất dữ liệu ÂM THẦM** (không lỗi, không warning), phá đúng cam kết "ô trống giữ giá trị cũ". Tái hiện thật 27/07: 1 file sửa `entry_unit` cho 3 mã + `category` cho 25 mã → 25 mã kia MẤT `entry_unit='CAR'`. **Luật: mỗi field trong `FieldDef[]` phải có mặt trong (a) select nạp record cũ, (b) type, (c) bản ghi `base` khởi tạo từ record cũ.** Thêm cột mới vào mẫu upload = phải sửa đủ 3 chỗ đó. An toàn hơn nữa: nạp bằng `select('*')` rồi `{...ex, ...ô_có_giá_trị}` (mẫu: `inventoryController.uploadExcel` — không dính lỗi này).
   - Find-or-create hàng loạt: fetch ứng viên 1 lượt (phân trang) → khớp trong JS → insert lô phần thiếu. KHÔNG gọi helper find-or-create per-item.
   - Recalc/cache: fetch dòng liên quan 1 lượt (`fetchAllByIdChunks`) → tính trong JS → upsert lô. KHÔNG `Promise.all(ids.map(recalcX))` không giới hạn.
2. **Idempotent theo KEY nghiệp vụ** (user chốt: KH nhập = Ngày+Kho+NCC+Mã hàng): trùng key → UPDATE (last-write-wins), key mới → INSERT, trùng trong file → tự GỘP + warning. Re-upload sau timeout/lỗi mạng = tự vá, không double.
3. **Chống đua đa-user = UNIQUE INDEX ở DB** (JS check không đỡ được 2 người ghi cùng mili-giây):
   - Partial unique index trên key nghiệp vụ, `NULLS NOT DISTINCT` (PG17) cho cột nullable, `WHERE status <> 'CANCELLED'` (vd `uq_inbound_plan_line_active_key`, `uq_tms_order_inbound_group` — migration `20260725_upload_concurrency.sql`).
   - BE bắt **23505** → jitter (100–400ms) → re-fetch dòng/lệnh người thắng → chuyển insert thành UPDATE (hoặc dùng chung lệnh); tối đa 3 vòng rồi 409 "vui lòng upload lại". KHÔNG trả 500.
   - Trước khi tạo index: DỌN di sản trùng trong CHÍNH migration (backup bảng `x_bak_*` + gộp giữ dòng cũ nhất) + `DO $$ RAISE EXCEPTION` nếu còn trùng — production apply nguyên trạng.
4. Giới hạn hạ tầng: payload > 4.5MB → Vercel 413 text thô (FE phải catch báo "tách file"); response phải xong < 60s (đã lô hóa thì 8.6k dòng ≈ 12s, 12 upload đồng thời ≈ 3s).

## D. FE upload dialog
- **File > 4 MB (29/09):** hook upload gọi `excelUploadBody(file, extra?)` (hooks.ts) — nhỏ = multipart, lớn = vé ký + đẩy lên bucket `excel-uploads` + thân `{ storage_path }`; route BE nối `excelFromStorage` sau multer. KHÔNG tự `new FormData()` trong hook mới. Gói 59 [6a–6c] gác.
- Dialog CÓ preview bảng → **chip lọc `Tất cả / ✓ Hợp lệ / Lỗi`** (`components/shared/RowFilterChips.tsx` — component dùng chung, mẫu TMSBookings); file có lỗi → mở sẵn tab Lỗi. Preview lớn → dialog 80% màn hình (`w-[80vw] h-[80vh]`, mobile 95vw/90dvh, bảng `flex-1 min-h-0 overflow-auto`).
- Dialog upload-THẲNG (không preview — validate ở server, vd Mã hàng/Tồn kho/KH xuất/VL06O): kết quả phải PHÂN VÙNG rõ (banner xanh OK · vàng cảnh báo nhóm theo lý do · đỏ lỗi) + **tự nới dialog ~80% màn hình khi danh sách dài** (mẫu `UploadExcelDialog` big + 2 modal Outbound), KHÔNG bắt user đọc list trăm dòng trong khung max-w-lg.
- Nút Lưu `disabled={saving}` + spinner; lỗi API = banner đỏ inline; ghi rõ hành vi upsert trong hint ("dòng trùng key … sẽ được cập nhật").
- Resolver danh mục nhận **cả MÃ lẫn TÊN** (kho, NCC — normalize trim+lower/upper).

## E. DOWNLOAD / EXPORT
- Server đọc: `fetchAllRowsParallel` / `fetchAllByIdChunks` (chunk `.in` 300) — **KHÔNG** query trần (cap ~1000 cắt âm thầm), không `.limit(N>1000)`.
- FE xuất: `sanitizeRows` + `saveWorkbook` — **tải thường của trình duyệt** (user chốt 20/11; KHÔNG dùng hộp chọn riêng `showSaveFilePicker`: hỏng trên máy user ở Chrome + Edge, C124). File MẪU có cột mã danh mục ⇒ gắn danh sách hợp lệ: `saveWorkbook(wb, tên, { validations })` (`utils/xlsxValidation.ts`), danh mục lấy từ server bằng CHÍNH hàm kiểm của lần nạp (mẫu: Định mức `recipeTemplate.ts` + `import-catalog`); số theo chuẩn VN; ngày date-only `YYYY-MM-DD`/`dd-mm-yyyy` nhất quán với parser upload (round-trip: file export phải upload lại được — vd export Tồn kho 2 cột Thùng+Hộp nguyên).
- **Danh mục: file xuất = file MẪU đã điền sẵn** (`downloadTemplate({ …, data })`, cùng một danh sách cột cho mẫu và xuất, mẫu `utils/materialExcel.ts`), có cột Trạng thái; cửa nạp so với DB và chỉ ghi dòng thật sự đổi (`uploadCatalog.ts`: `activeCell`, `missingFromFile`). Test đi vòng xuất → nạp: 0 dòng đổi (`catalogRoundTrip.test.ts`).
- Export tôn trọng filter đang áp trên list; dữ liệu lớn → nút hiện trạng thái đang tải.
- **File xuất = MỌI dòng khớp bộ lọc, không phải trang đang xem**: list phân trang ở server thì duyệt trang bằng `fetchAllPages(load, { pageSize, maxRows })` (`frontend/src/api/fetchAllPages.ts`) — vượt trần ném `ExportTooLargeError`, màn hiện lời nhắn qua `exportErrorMessage`; KHÔNG viết vòng lặp riêng, KHÔNG `rows.map` của trang. Đang ô TÌM thì xuất đúng kết quả tìm. API chỉ trả phần đầu (cờ `truncated`, "1.000 mới nhất") ⇒ xin trần lớn hơn hoặc TỪ CHỐI xuất kèm lời nhắn thu hẹp — file cụt là sai âm thầm (C7, 20/11: hồ sơ thu hồi lô từng chỉ có 500 dòng đầu). Lỗi lúc tải trang phải hiện (toast/băng đỏ), không `catch {}`.
- Mỗi file xuất: `sanitizeRows` cho chữ người nhập; cột số đi kèm cột ĐVT (`qtyUnitLabel`) khi một cột trộn mã thùng và mã KG.

## Checklist
- [ ] **2 PHA: `isPreflight` giữa pha kiểm & pha ghi · 0 lệnh ghi trước điểm return · dialog 80% + nút Xác nhận**
- [ ] Parse theo TÊN cột (sheet đầu, guard cột bắt buộc, ngày/số VN-safe)
- [ ] Validate base-unit + số nguyên; ngữ nghĩa all-or-nothing/per-row rõ
- [ ] Ghi LÔ 500 (insert/upsert full-record/find-or-create lô/recalc lô) — 0 vòng `for...await` per-row
- [ ] Key nghiệp vụ + upsert idempotent (re-upload không double)
- [ ] Unique index DB + bắt 23505 retry/jitter → 201/409, không 500, không dup
- [ ] FE: chip lọc hợp lệ/lỗi, dialog lớn khi preview lớn, disabled saving, hint upsert
- [ ] Download: phân trang đầy đủ + chunk .in + round-trip với template upload
- [ ] Test: file lớn (≥ file thật) đo thời gian < 55s + test đua (N request cùng key đồng thời → 0 dup) + dọn sạch
