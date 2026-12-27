# Dồn / Tách pallet (`pallet_ops`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Dồn / Tách pallet

**Quyền (BE `ALL_PERMISSIONS`):** view · merge · ungroup · split

## Giao thoa với
<!-- giao-thoa:start -->
- [`inventory`](inventory.md) — Tồn kho (hai chiều)
- [`pallet_print`](pallet_print.md) — In tem pallet (tem con dùng cùng khuôn `PalletLabel` + `PalletPrintArea` — đổi khuôn ở đó thì xem lại tem con)
- [`help`](help.md) — Hỗ trợ (bài hướng dẫn `frontend/src/help/guides/donTach.ts` + ảnh `public/guide/don-tach/` — đổi giao diện / tên nút thì chụp lại ảnh + sửa chữ bài)
<!-- giao-thoa:end -->

## Trang / nghiệp vụ

Dồn / Tách pallet

- In tem pallet con (sau Tách / từ Lịch sử): hàng NCC (cờ Loại kho tại kho đang thao tác) in ô **Lot · NCC (tên NCC)** như trang In tem pallet (18/11); hộp in mở khi ảnh QR vẽ xong (`printWhenReady`).

**Tách — pallet con kế thừa lý lịch lô (19/11, C123):** mã hàng · NCC · NMSX · lô / chu kỳ · máy · NSX · HSD · HSD theo NCC · QA chép nguyên từ tem gốc qua MỘT danh sách `CHILD_INHERITED_COLS` (`utils/palletChild.ts`); số lượng = số tách, ngày nhập = ngày nhập của gốc. Trước 19/11 con mất NCC / NMSX / HSD theo NCC (gói 27 [4c] gác). Ô số lượng tách giữ phần lẻ (hàng tính KG).

**Hoàn tác hỏi lại (19/11, C128):** nút "Hoàn tác" ở tab Lịch sử mở hộp xác nhận nêu rõ hệ quả (xoá pallet con + cộng lại gốc / trả pallet về như trước dồn). In tem con đi chung luật ghi Lịch sử in của In tem pallet (C127).

## 15/12 — rà Gemini ST-43 / ST-44

- Ba cửa Dồn / Gỡ nhóm / Tách có `validate` kiểu từng trường (`.passthrough()` giữ các trường khác) — mã tem là số, danh sách là chuỗi trả 400.
- Dồn pallet ghi sổ chuyển vị trí đủ mã hàng / đơn vị (trước chỉ có SL).

## 15/12 — rà Gemini ST-45 (Sổ pallet)
- `pallet_ledger`: pallet TÁCH hiện "tách từ <tem gốc>" theo `PalletOperation` (SPLIT, chưa hoàn tác). `parent_pallet_code` là "dồn vào" — đừng đọc nó thành nguồn tách. Dòng Điều chỉnh in "trước→sau" (`cartons_before→cartons_after`). Migration 20261215n, gói 27 [4s] · gói 47 [12i].

## 15/12 — rà Gemini ST-46
- Nhóm chỉ MỘT tầng: pallet con đang là đầu nhóm khác ⇒ 422 `CHILD_IS_GROUP_HEAD` (pallet đích là con của nhóm khác thì vốn đã chặn). Gói 27 [2b].
- Luật cất hàng chặn (kho bắt buộc): Dồn / Tách trả 422 kèm `blocked` (mã vi phạm); màn dựng hộp chọn lý do (`usePutawayGate`) và gửi lại kèm `putaway_override_reason`. Người không có quyền `inbound.putaway_override` gửi lại thì 403. Gói 27 [12a][12c2], test `palletOpsFe`.
- Dồn / Gỡ nhóm / Tách / Hoàn tác làm mới cả `pallet-ops-log` và `pallet-ops-paged` qua một hàm `invalidatePalletOps` (`api/hooks.ts`).

## 15/12 — chuyển pallet đầu nhóm kéo cả nhóm (rà Gemini ST-C04c, user để Claude chọn)
- Nhóm đã dồn là MỘT pallet thật. Mọi cửa đổi ô đi qua RPC `move_pallets_to_location`, nên chuyển tem đầu nhóm (chuyển hàng loạt, quét chuyển vị trí, đổi ô khi kiểm kê, tối ưu vị trí, Fill, ✓ Xong ở Việc cần làm, đặt phần dư khi quét xuất) thì các tem con còn tồn, đang đứng CÙNG ô với đầu nhóm, đổi ô theo (migration 20261215u).
- Tem con đã bị chuyển riêng sang ô khác thì không bị kéo về. Sức chứa đếm theo số pallet người dùng chọn (con chồng trên đầu nhóm), trần số mã của ô tính cả mã con.
- Sổ chuyển vị trí ghi mỗi con một dòng "Đi theo tem đầu nhóm …" (`logRideAlong`, services/palletMove.ts); con KHÔNG được tính là đã kiểm kê. Bộ lọc con ở backend (`groupChildrenOf`) phải khớp RPC — test `moveGroupRidesAlong`. Gói 27 [13].
- Chưa đổi: tải Excel tồn đổi ô theo từng dòng của file. Luật chiếm ô vẫn đếm tem con như một chân pallet (lệch với "Dồn không chiếm thêm chân") — ghi nhận, chưa sửa.

## Actions

view, merge, ungroup, split

## Nhóm dồn không để tem mồ côi, không hai tầng (22/12/2026, gói QA 88)
- **Xoá pallet khỏi tồn** (xoá pallet vừa nhập, xoá hàng loạt, hoàn tác tách) đi qua `groupHeadBlock` ở `services/palletMove.ts`: tem đang là đầu nhóm của pallet còn tồn ⇒ 409 `GROUP_HEAD`, gỡ nhóm trước. Xoá xong gọi `detachKidsOf` để pallet con đã xuất hết không trỏ tới tem đã mất.
- **Hoàn tác dồn** chỉ trả pallet về nhóm cũ khi tem đầu nhóm cũ còn tồn, đứng riêng và cùng ô; không thì pallet đứng riêng.
- **Dồn một tem từng là đầu nhóm** (`20261222v`): pallet con đã xuất hết của nó được gỡ liên kết. Không gỡ thì xoá lượt quét là pallet đó sống lại dưới một tem đã thành con.
- Tem con chuyển riêng sang ô khác vẫn được phép.
