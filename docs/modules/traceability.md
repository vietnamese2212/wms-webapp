# Truy xuất lô (`traceability`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Truy xuất lô (menu Báo cáo)

**Quyền (BE `ALL_PERMISSIONS`):** view · export · investigate

## Giao thoa với
<!-- giao-thoa:start -->
- [`inventory`](inventory.md) — Tồn kho (file này nhắc tới)
- [`packing`](packing.md) — Sổ đóng gói (file này nhắc tới)
- [`inbound`](inbound.md) — Nhập kho (sổ nhận trả `inbound_return_scan` ⇒ cột "Trả về", trừ khỏi đã giao khách — 26/10)
- [`production`](production.md) — Sản xuất (gia phả NVL → mẻ → bồn → trang sổ → pallet TP — 14/11)
- [`help`](help.md) — Hỗ trợ (bài hướng dẫn `frontend/src/help/guides/truyXuat.ts` + ảnh `public/guide/truy-xuat/` — đổi giao diện / tên nút thì chụp lại ảnh + sửa chữ bài)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

**Truy xuất lô** (menu Báo cáo) — hồ sơ THU HỒI 2 chiều: xuôi (mã pallet/tiền tố · mã hàng + ngày SX · mã lô) → đã giao NPP nào, xe nào, ngày nào + còn bao nhiêu trong kho; ngược (NPP · chuyến · biển số) → đã nhận lô nào. Một RPC `lot_trace` trả cả danh sách lẫn ô tổng. **Quyền RIÊNG, không đi ké `inventory.view`**: màn này ghép tồn + xuất + khách hàng nên rộng hơn mọi trang lẻ. Tối ưu đo thật 1.839ms → 59–141ms: index `OutboundScanEntry(pallet_code)` (trước đó KHÔNG có — mọi truy xuất Seq Scan bảng giao dịch lớn nhất) · `text_pattern_ops` cho LIKE tiền tố · join `unnest(mảng)` thay `= ANY(mảng)` (999→113ms) · SQL ĐỘNG bỏ mẫu `(tham số IS NULL OR …)` làm planner bỏ index. Hai khoảng ngày TÁCH BẠCH: Ngày SX (truy từ lô) ≠ Ngày giao (truy từ khách). **FILTER CHUẨN TỔ HỢP (01/09, user chốt 3 vòng): switch chiều Xuôi/Ngược, mỗi tiêu chí = 1 chip dropdown tìm-trên-server (RPC trace_suggest), điền ô nào lọc ô đó KẾT HỢP AND, KHÔNG gì bắt buộc — Xuôi (kind=fwd trên tồn): Tem pallet tiền tố · Mã hàng · Chu kỳ · Máy · Kho SX ký hiệu (đoạn 3/4/6 tem V1, index biểu thức idx_ie_tem_* nên không cần ngày) · Ngày SX · Ngày giao; Ngược (kind=rev trên đường giao): NPP · Số xe · Biển số · Ngày giao; tập mã kẹp 5000; 'Mã lô' CHỈ hiện khi label_format=semicolon (đơn vị tem V1 batch luôn NULL); kind cũ 1-giá-trị giữ cho bundle PWA cũ**

## 15/12 — rà Gemini ST-40…42

- **Chiều ngược chỉ hiện dòng giao khớp câu hỏi** (NPP / chuyến / xe / ngày giao): pallet nhặt lẻ chia cho hai khách thì tra NPP A chỉ ra phần của NPP A. Muốn biết lô còn đi đâu nữa ⇒ tra chiều xuôi theo tem / mã lô. Tồn còn lại của các lô vẫn hiện như cũ.
- **Nhánh giao cắt Loại kho** theo mã của dòng đơn (mã chưa gán loại vẫn hiện), như nhánh tồn.
- **Mọi kiểu tra trần 5.000 tem**, chạm trần báo `codes_truncated` (màn đã hiện dòng nhắc thu hẹp từ ST-21). Quá hạn truy vấn trả 503 "thu hẹp bộ lọc" qua `fail` chung, không còn bản `fail` riêng trong controller.
- **Ảnh hồ sơ**: kiểm hết ảnh rồi mới tải; tải hỏng giữa chừng hoặc ghi hồ sơ hỏng thì gỡ các tệp đã tải (`services/storageUpload.ts`).
- User chốt 16/12: bảng hồ sơ Truy xuất theo thùng (danh sách + chi tiết) chỉ cho quyền `investigate` — hồ sơ ghi hành trình toàn công ty. Route `GET /trace/investigations[/:id]` đòi `investigate`, màn ẩn tab với người thiếu quyền. Gói 39 [12g], test `traceCaseFilePerm`.
- Lưới: gói 39 [12a]–[12d] · test `traceInvestigationPhotos`.

## 15/12 — rà Gemini ST-46
- Phần NHẬN TRẢ VỀ (`lot_trace`): phiếu trả có ship-to ⇒ gán vào dòng đầu của (tem, chuyến, ship-to); phiếu không có ship-to (lập tay / nhiều khách) ⇒ dòng đầu của (tem, chuyến) như cũ. Migration 20261215o, gói 39 [12e][12f].
- Gợi ý sổ đóng gói (`GET /wms/trace/runs`): bỏ sổ đã huỷ, sắp theo ngày, đọc đủ khung ±3 ngày của một máy (`fetchAllRowsParallel`) rồi mới lọc chu kỳ. Gói 39 [1f].
- `buildJourney` (LotTrace) đọc mốc qua `utcMs` từ 14/12 — ý "lệch 7 giờ" của Gemini không còn đúng.

## 17/12 — số lượng luôn kèm đơn vị

- Ô tổng cộng theo TỪNG đơn vị chính ("55.700 thùng", dòng nhỏ dưới là túi · cái · kg; ⓘ xem đủ), không cộng thùng với kg. Nguồn: `summary.*_by_unit` của `lot_trace`.
- Cột SL xuất / Trả về / Còn lại in "N thùng + M hộp"; file Excel giữ số gốc, thêm cột ĐVT và cột quy đổi.
- Hồ sơ lưu trước 17/12 không mang đơn vị ⇒ in số trơn như lúc lưu. Lưới: gói 39 [16a][16b] · test `mesReviewGuards`.

## Actions

view (KHÔNG gồm bảng hồ sơ Truy xuất theo thùng — từ 16/12 thuộc investigate), **export**=Xuất Excel hồ sơ truy xuất (2 sheet), **investigate**=TRUY XUẤT THEO THÙNG (01/09, v2 cùng ngày): tab = BẢNG HỒ SƠ + nút "Truy xuất mới" mở FormSheet — bắt buộc Ngày·Giờ·MÁY·CHU KỲ, tùy chọn Mã hàng + Kho SX theo KÝ HIỆU NMSX (`Warehouse.nmsx_code` B/D…) + ≤6 ảnh (AI đọc giờ tái dùng `/packing/vision-ocr`, route `requireAnyPerm(packing.record, traceability.investigate)`). **Tem pallet lệch được ±1–3 ngày so chữ in phun** ⇒ KHÔNG bám ngày: `GET /trace/runs` gợi ý SỔ ĐÓNG GÓI theo Máy+Chu kỳ (norm `normCycleCode`) cửa sổ **±3 ngày**, user xem pallet từng sổ rồi BUỘC CHỌN 1 sổ (`run_id` lưu trên hồ sơ); giờ chỉ đánh dấu ★ pallet nghi vấn (dò ±3 ngày). Kết quả = HÀNH TRÌNH TOÀN CÔNG TY (lot_trace kind='codes' KHÔNG cắt scope + lịch sử nhập mọi kho từ InventoryEntry kể cả dòng đã xuất hết): SX kho nào → nhập → xuất → kho nhận → xuất tiếp → còn ở đâu. Hồ sơ = `trace_investigations` (material_code nullable, run_id — migration 20260901b) + ảnh bucket `trace-photos`. Gói QA 39 (15 mục) gác 
