# Tồn kho (`inventory`)

> Tách từ CLAUDE.md (bảng "Bản đồ module → trang") ngày 28/09/2026 — nội dung bên dưới giữ NGUYÊN VĂN. Luật riêng của module này sửa Ở ĐÂY; luật dùng chung nhiều module ở CLAUDE.md (mục "Giao thoa giữa các module").
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**

**Trang:** Tồn kho (+ Sổ pallet)

**Quyền (BE `ALL_PERMISSIONS`):** view · adjust · move_location · recode · qa_update · update_ncc · update_prod_date · export · import

## Giao thoa với
<!-- giao-thoa:start -->
- [`automation`](automation.md) — Automation (tab Xe nâng chuyển vị trí pallet theo ô camera thấy)
- [`directed_work`](directed_work.md) — Việc cần làm (hai chiều)
- [`fill`](fill.md) — Fill hàng (nhặt lẻ) (hai chiều)
- [`inbound`](inbound.md) — Nhập kho (hai chiều)
- [`loosepicking`](loosepicking.md) — Nhặt lẻ (hai chiều)
- [`outbound`](outbound.md) — Xuất kho (hai chiều)
- [`packing`](packing.md) — Sổ đóng gói (được nhắc tới từ đó)
- [`pallet_ops`](pallet_ops.md) — Dồn / Tách pallet (hai chiều)
- [`slotting`](slotting.md) — Tối ưu vị trí (Slotting) (hai chiều)
- [`stocktake`](stocktake.md) — Kiểm kho (hai chiều)
- [`traceability`](traceability.md) — Truy xuất lô (được nhắc tới từ đó)
- [`production`](production.md) — Sản xuất (rút NVL vào mẻ trừ tồn kho chế biến; sổ pallet nguồn 10 "Rút vào mẻ" — 14/11; 25/11 HÀNG CHẶN: huỷ cấp mà NVL không tái dùng được ⇒ phần chặn ra khỏi `cartons_remaining` của đúng lô, nằm ở sổ `inventory_block` — mọi cửa cấp / xuất / nhặt / fill tự không lấy được; xoá / bỏ chặn = quyền `inventory.adjust`; sổ pallet nguồn 11 Chặn · Bỏ chặn · Xoá hàng chặn; Kiểm kho chưa biết phần chặn ⇒ xử lý chặn trước khi kiểm kho chế biến)
- [`help`](help.md) — Hỗ trợ (bài hướng dẫn `frontend/src/help/guides/tonKho.ts` + ảnh `public/guide/ton-kho/` — đổi giao diện / tên nút thì chụp lại ảnh + sửa chữ bài)
<!-- giao-thoa:end -->

## Điều chỉnh tồn không xuống dưới phần đang giữ (25/11)

`adjust_inventory_atomic` trả `RESERVED` (409) khi hạ tồn xuống dưới `cartons_reserved` (phần đang giữ cho nhặt lẻ — người nhặt sẽ xác nhận trừ phần đó). Trạng thái tính lại qua `inventory_entry_status` (một luật cho mọi cửa ghi InventoryEntry — xem outbound.md "Cửa tồn gộp").

## Trang / nghiệp vụ

Tồn kho. **SỔ PALLET (17/09, user hỏi "có giống sổ cái MB51 của SAP cho pallet ID không?"):** app KHÔNG có sổ hợp nhất — mỗi nghiệp vụ một bảng (đo 17/09: `packing_logs` 1.055 · `OutboundScanEntry` 288 · `InventoryAdjustmentLog` 181 · `PalletOperation` 27 · `StocktakeLog` 7 · `FillTaskScan` 1 · `wms_task_events` 1.248), muốn biết một pallet đi qua những gì phải ghép tay 7 nguồn ⇒ thực tế không ai tra. Nay **RPC `pallet_ledger`** (migration `20260917b`) hợp nhất ở tầng ĐỌC về một hình dạng chung (thời điểm · loại tác động · ai · từ ô → tới ô · số lượng · chứng từ); route `GET /wms/inventory/pallet-ledger?pallet_code=` (`requireAnyPerm` inventory.view · directed_work.view · stocktake.view, cắt phạm vi kho + loại như mọi đường đọc), UI = `components/wms/PalletLedgerDialog.tsx` mở từ pane chi tiết Tồn kho và từ chính tem trong panel chi tiết việc. **KHÔNG dựng bảng sổ cái riêng** — thêm nơi ghi là thêm nguồn sự thật phải giữ đồng bộ (lớp lỗi đắt nhất của dự án); thêm đường ghi mới thì thêm một nhánh UNION vào RPC. **HAI NHÓM KHÔNG TRỘN** (`grp`): `STOCK` = hàng thật sự bị động vào · `TASK` = nhật ký việc; đo thật một pallet Ba Vì có **105 dòng việc / 2 dòng hàng** nên trộn chung là chôn mất thứ cần đọc — trần `p_limit` cũng áp theo TỪNG nhóm, cắt phẳng theo thời gian sẽ hất văng đúng mấy dòng hàng. Khác MB51 ở hai chỗ phải nói rõ với người dùng: đây là sổ **hiện vật** (không có giá trị tiền, không sinh chứng từ kế toán) và khoá theo **TEM PALLET** (mịn hơn MB51 một bậc — SAP chỉ xuống tới pallet khi dùng Handling Unit). ⚠️ **ĐƠN VỊ ĐỌC Ở CHỖ GHI, KHÔNG ĐỌC Ở TÊN CỘT** (vấp ngay bản đầu 17/09, lớp C2 tái phát): `packing_logs.qty_cartons` tên là "cartons" nhưng giá trị là **BASE** ⇒ in "6.720 thùng" cho pallet 140 thùng. Gói 47 [12b–12g] + gói 22 [7b] gác. **AI QUÉT XUẤT:** `OutboundScanEntry.scanned_by` lấy từ `employee_id` do CLIENT gửi nên rỗng 288/288 dòng (script/bundle cũ không gửi) — nay thiếu thì rơi về người đang đăng nhập (`actorUuid(req)`), và cửa ghi số TAY (hàng không tem) trước nay không ghi ai cả thì nay có; gói 10 `[ai-quét]` gác

**Khung Chuyển vị trí (17/11 khuya, lớp C119 — user: "mục này bị che đi nhiều … nhìn khó chịu quá"):** khung rộng 320 px; đầu + chân CỐ ĐỊNH, chỉ danh sách vị trí cuộn (trước: khung cuộn chồng danh sách cuộn, nút Huỷ / Chuyển bị đẩy khỏi màn); nhãn ★ "đang để dở cùng mã" không cắt "…" nữa — thiếu chỗ thì xuống dòng (`PutawayOption` dùng chung ở mọi ô chọn vị trí); điện thoại: khung mở toàn màn ⇒ thanh thao tác nổi ẩn đi (trước đè lên danh sách). Lưới: `scripts/qa/ui-mobile-sweep.mjs` bước `ACTION_PANES`.

**Chuyển vị trí (17/11, lớp C118):** kho của lô đang chọn = `selectionWarehouses` (`utils/entryWarehouse.ts`, mirror BE `moveSourceWarehouse` — cùng hàm server dùng để chặn `CROSS_WAREHOUSE`): cột `warehouse_id` trước, trống thì kho của ô. Lô trải 2 kho ⇒ ô báo "thuộc nhiều kho", không liệt kê vị trí; ô ghi "· kho X" để người dùng biết phạm vi; kho chưa có vị trí ⇒ "Kho X chưa có vị trí nào". `useLocationsReal(undefined)` KHÔNG gọi API nữa.

**Hàng NCC (cờ "Hàng NCC" của Loại kho, vd RM01) — nhãn tem (17/11):** đoạn 3 = **Lot**, đoạn 4 = **NCC** (mã NCC trên tem) thay Chu kỳ · Máy — chi tiết pallet (pane + `PalletDetailDialog`), bộ lọc "Chu kỳ / Lot" (toàn hàng NCC ⇒ "Lot" và bỏ ô Máy), phiếu nhập (cột Lot · NCC), Lịch sử quét (cột + file Excel). Helper `temSegLabels` / `temCycleHeader` / `temSeg4` (`utils/cargoCategory.ts`); dữ liệu không đổi (cột `cycle` giữ Lot; hàng NCC không ghi `machine_code`).

**Upload tồn (20/11):** pallet ĐÃ CÓ ⇒ ô NCC / HSD / QA trống GIỮ giá trị cũ (ghi "OK" ở cột QA mới nhả cờ giữ hàng — và ĐỔI QA pallet đã có qua file cần thêm quyền `inventory.qa_update`, user chốt 20/11; pallet mới khai QA lúc tạo thì không cần); đổi vị trí theo file ghi vào sổ chuyển vị trí (`logPalletMoves`). File XUẤT chi tiết pallet của trang nạp lại được (alias "Tồn (thùng)/(hộp)", QA theo mã). Số kiểu VN "1.000" qua `utils/excelNumber`. Xuất chi tiết pallet đo 20/11: Ba Vì 9.220 pallet = 15 MB JSON, 7 giây, chạy được (nén gzip).

## 15/12 — rà Gemini ST-43 / ST-44

- **Từ khoá tìm**: bảng, ô tổng (Pallet / Thùng), trang Tổng hợp theo mã và Lịch sử kiểm dùng chung `likeTerm` (`inventoryController`) — "_" và "%" là ký tự thật. Thêm ô tổng mới đọc `p_search` thì truyền qua `likeTerm`.
- **Ô lọc Chu kỳ / Máy / NCC** (`inventory_facet_values`) đọc đúng tập của bảng mặc định: IN_STOCK + PARTIAL + LOOSE_PICKING còn tồn.
- **Sửa hàng loạt** (NCC / QA / mã hàng / NSX) trả lỗi Postgres qua `fail(res, error)` ⇒ đầu vào sai là 400, không 500.
- **Sổ chuyển vị trí** (`logPalletMoves`): thiếu bất kỳ cột mô tả nào thì tự tra; số caller gửi vẫn thắng.
- Lưới: gói 37 [2] · gói 47 [25b][28] · test `palletMoveLogIsCount`.

## 15/12 — rà Gemini ST-46
- Ô Điều chỉnh tồn đọc bằng `parseVnNumber` ("1.000" là nghìn, "1,5" là một rưỡi). Ô theo thùng (hoặc đơn vị gốc đếm được) nhận số nguyên — số lẻ báo lỗi, không cắt.
- Cập nhật tạm sau Điều chỉnh: dòng cộng số GỐC, ô tổng Thùng và tách theo đơn vị cộng số QUY ĐỔI (`qtyEntryDecimal`) — cùng thước với `inventory_band_totals`. Test `inventoryAdjustFe`, ratchet `parseint_qty_state`.

## 15/12 — rà Gemini ST-47
- Upload tồn đọc đủ cờ "bắt NCC" khai riêng theo kho (`warehouse_type_configs`, trước `.limit(5000)` mà PostgREST vẫn cắt 1.000). Cửa In tem đọc cùng bảng cũng đã sửa. Ratchet `limit_over_cap_lie`.

## 15/12 — rà Gemini ST-N02 / ST-N03
- Sổ `InventoryAdjustmentLog`: trigger `trg_inventory_adjust_log_stamp` lấy khoá chia sẻ `mes_shift:<kho>` rồi đặt `adjusted_at = clock_timestamp()` cho MỌI cửa ghi (Điều chỉnh tồn, Nhập trả gộp, Upload tồn) — chốt ca MES đếm sổ này theo giờ, giờ phía gọi làm dòng rơi khỏi cả hai ca. Cửa mới ghi sổ không cần tự lấy khoá; RPC nào khoá dòng pallet rồi mới ghi sổ thì phải lấy khoá ca TRƯỚC khoá dòng (như `adjust_inventory_atomic`). Gói 47 [25c].
- Hai `.or()` liên tiếp (phạm vi Loại kho + ô tìm) là đúng: postgrest-js nối thêm tham số, PostgREST AND hai cây. Test `postgrestDoubleOr` gác bản nâng cấp thư viện.

## 15/12 — rà Gemini ST-T02 (upload Excel cỡ lớn)
- Tra pallet đã có theo mã trong file chia lô theo độ dài URL (`chunkForIn`, utils/pagination.ts — `fetchAllByIdChunks` dùng chung): lô 400 mã tem V2 từng thành ~60 KB URL ⇒ 414.
- Vị trí khớp theo (kho, mã): mã vị trí trùng giữa các kho (A1-01) không còn báo oan "vị trí không thuộc kho".
- Cột Hộp âm bị chặn với mọi mã (trước chỉ mã có thùng — mã KG để trống Số thùng + Hộp = -5 ghi tồn âm).
- Test `inventoryUploadScale` (10.000 dòng, 600 tem V2, A1-01 hai kho, 1.000 pallet đã có đang giữ chỗ).

## Actions

view, adjust, move_location, recode, qa_update, **update_ncc**=Sửa NCC hàng loạt (gán NCC cho pallet → áp HSD ngoại lệ theo NCC), update_prod_date, export

## 28/11 — danh sách chờ áp bộ lọc mặc định rồi mới gọi (đo hạn mức)

Danh sách + facets từng bắn ngay lượt vẽ đầu, lúc Loại kho còn rỗng (= tồn MỌI loại, câu nặng nhất), rồi effect gán Kho / Loại kho
mặc định đổi khoá ⇒ gọi lần hai — mỗi lần mở Tồn kho tốn gấp đôi (~86 KB + một câu đọc tồn trọn kho). Nay `filtersReady` =
effect gán Kho đã chạy + (effect gán Loại kho đã chạy, hoặc danh mục Loại kho đã xong mà rỗng / lỗi). Đọc danh mục bằng
**`isPending`, không `isLoading`** — hai lượt vẽ đầu query chưa kịp bắt đầu nên `isLoading = false` dù chưa có gì. Lưới:
`scripts/qa/ui-mobile-sweep.mjs` báo `tải-trùng-lúc-mở` khi cùng một GET ≥ 20 KB đi với ≥ 2 bộ tham số khác nhau trong một lần mở.

## Loại kho của ô và vết sửa thông tin (22/12/2026)
- Mọi cửa đưa hàng vào ô (quét nhập, nhận trả, chuyển vị trí, dồn, tách, upload tồn, đổi mã hàng, Fill, Việc cần làm) hỏi `utils/locationCategory.ts`: ô có khai loại chỉ nhận đúng loại; ô hoặc mã chưa khai loại thì cho qua. Upload không xét lại pallet đứng yên ở ô cũ và giữ nguyên mã.
- Đổi mã hàng, QA, NSX, NCC, bỏ cờ kiểm kê, sửa số nhập đều ghi một dòng vết "Đổi thông tin" ở Sổ pallet (`services/entryChangeLog.ts`). Pallet đã xuất hết không đổi mã được. NSX không được ở tương lai.
- Dồn pallet chạy trong hàm DB `pallet_merge_apply`; hai người dồn ngược chiều cùng lúc thì một người nhận 409.

## Upload vượt sức chứa · %Date · tem khác chữ hoa (22/12/2026)
- Bước kiểm trước của upload tồn cảnh báo ô sẽ vượt sức chứa; không chặn.
- %Date hiển thị và lọc đều làm tròn XUỐNG qua `pctDateShown`, để 69,9% không hiện thành 70%.
- Trong một kho, tem còn tồn chỉ khác chữ hoa / thường bị chặn ở DB (`uq_inventory_active_wh_pallet_ci`). Lưới: gói 86 [1g] [1h].

## Điện thoại: ẩn cột Kho khi chỉ xem một kho (02/01/2027)

Đang lọc đúng một kho thì cột Kho lặp cùng một giá trị ở mọi dòng, nên trên điện thoại cột này ẩn đi. Máy tính và lúc xem nhiều kho giữ nguyên.

## 03/01/2027 — Điều chỉnh tồn hỏi lại khi ghi trùng

- Đúng pallet, đúng số điều chỉnh, trong 60 giây (người khác hoặc chính tài khoản đó) ⇒ 409 `JUST_DONE`, màn hỏi "Ghi thêm một lần nữa?". Chọn Ghi thêm ⇒ gửi lại `again: true` và ghi bình thường; Không ghi ⇒ tồn giữ nguyên. Số khác, dấu khác, pallet khác ⇒ không hỏi.
- Kiểm trong `adjust_inventory_atomic` sau khi khoá dòng nên hai người bấm cùng lúc cũng bắt được. `p_again` trống (phía gọi cũ) ⇒ không hỏi. Hộp hỏi dùng chung với MES: `frontend/src/api/justDone.ts`. Gói 101.
