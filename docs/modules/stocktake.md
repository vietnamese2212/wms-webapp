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
- **Còn mở (chờ user):** tra tem / `stocktake_entries_page` bỏ qua pallet QUARANTINE, trong khi lịch kiểm vòng tính có. Hàng đang giữ QA có phải kiểm kê không?

## Actions

view (gồm tab Luân phiên ABC), create, scan, complete, **export**=Xuất Excel (cả tab Kiểm kê + Lịch sử kiểm) 
