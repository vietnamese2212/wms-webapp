# Kiểm kho (`stocktake`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Kiểm kho (4 tab, Luân phiên ABC)

**Quyền (BE `ALL_PERMISSIONS`):** view · scan · complete · export

## Giao thoa với
<!-- giao-thoa:start -->
- [`inventory`](inventory.md) — Tồn kho (hai chiều)
- [`slotting`](slotting.md) — Tối ưu vị trí (Slotting) (file này nhắc tới)
- [`help`](help.md) — Hỗ trợ (bài hướng dẫn `frontend/src/help/guides/kiemKe.ts` + ảnh `public/guide/kiem-ke/` — đổi giao diện / tên nút thì chụp lại ảnh + sửa chữ bài)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Kiểm kho (4 tab: Check vị trí · Tổng hợp KK · Lịch sử kiểm · **Luân phiên ABC** — 06/08: kiểm kê luân phiên thay kiểm full, hạng A 7 ngày/B 30/C 90 từ engine Slotting `slotting_stats` MỘT nguồn + lần kiểm gần nhất từ `StocktakeLog` qua RPC `cycle_count_info`; chọn mã đến hạn → nút "Kiểm N mã" chỉ PREFILL bộ lọc Tổng hợp KK rồi điều hướng — KHÔNG API write mới nên cả tab dùng `view`, trần LOC_ID_CAP 500 vị trí chặn có hướng dẫn)

## 15/12 — rà Gemini ST-29 / ST-30
- **Lưu kiểm kê so lại số app lúc quét:** màn gửi `expected_app_qty`; tồn đổi trong lúc đếm (xuất, MES) ⇒ 409 `STOCK_CHANGED`, quét lại để lấy số mới. Pallet không còn đếm được (đã xuất…) ⇒ chặn, không gắn cờ, không ghi sổ (gói 47 [18c]).
- Ô số để trống không còn bị hiểu là 0 = khớp; dòng Dashboard kiểm kê hiện trạng thái của lần kiểm hôm nay.
- **Luân phiên ABC:** hạng ABC đọc thẳng `material_abc` (không qua `slotting_stats`); tồn tính cả pallet `LOOSE_PICKING` (mã chỉ còn hàng ở ô lẻ vẫn phải kiểm); danh sách ô cắt 200 / mã nhưng `loc_count` là số thật, màn hiện "+N" (gói 21 [5], migration 20261215e).
- **Tốc độ Luân phiên ABC (ST-C02):** "lần kiểm gần nhất" đọc chỉ mục một phần `idx_stocktakelog_count_wh_mat … WHERE is_count` (migration 20261215r). Đo tại máy 2 triệu dòng: 511 ms → 11 ms. Test `stocktakeLogCountIndex` giữ câu SQL và chỉ mục đi cặp — đổi điều kiện lọc của `cycle_count_info` thì đổi chỉ mục theo.
- **Còn mở (chờ user):** tra tem / `stocktake_entries_page` bỏ qua pallet QUARANTINE, trong khi lịch kiểm vòng tính có. Hàng đang giữ QA có phải kiểm kê không?

## 15/12 — kiểm cả pallet QA giữ (user chốt)
- Pallet đang bị QA giữ (QUARANTINE) cũng kiểm kê: tra tem, lưu kết quả (`STOCKTAKE_COUNTABLE`) và danh sách đợt kiểm (`stocktake_entries_page`, migration 20261215t) cùng tập IN_STOCK / PARTIAL / QUARANTINE / LOOSE_PICKING như lịch kiểm luân phiên. Gói 47 [18d], test `moveGroupRidesAlong`.
- Đổi ô khi kiểm kê tem đầu nhóm đã dồn ⇒ cả nhóm đi theo (xem pallet_ops.md).

## Actions

view (gồm tab Luân phiên ABC), create, scan, complete, **export**=Xuất Excel (cả tab Kiểm kê + Lịch sử kiểm) 
