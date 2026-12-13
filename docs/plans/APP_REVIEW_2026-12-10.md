# Rà soát logic toàn app cùng Gemini — 10/12/2026

Sổ theo dõi đợt rà soát: Gemini 4 Neon đọc code theo 6 nhóm module, Claude kiểm lại từng phát hiện trên code và DB staging rồi mới sửa. Gemini hay xếp mức nặng quá tay và đôi khi gắn nhầm dòng code, nên **mã nào chưa kiểm thì chưa được coi là lỗi**.

Tổng: **161 mã** (lỗi + nghi ngờ), đã sửa **18**. Hai nhóm "Nhân sự / bảo mật" và "Nền tảng" chưa chạy vì Gemini hết hạn mức giữa chừng.

## 1. Đã sửa (mỗi bản sửa kèm một lưới máy, ghi ở `docs/qa/BUG_CLASSES.md`)

| Commit | Nội dung | Lưới |
|---|---|---|
| 4fd4e67e | Đọc danh sách id lớn chạy tối đa 4 lượt cùng lúc (trước đây 20, Supabase chỉ có ~10 khe); DB giả mô phỏng trần 1.000 dòng / 300 id | `bigDataPagination.test.ts` (205.000 pallet, 6.000 id, 50.000 dòng) |
| f766b0e9 | IN-01 sửa / xoá pallet lấy người thao tác từ vé đăng nhập · IN-05 cấp số phiếu đọc trọn mọi mã (kho > 1.000 phiếu / ngày) · ST-11 gỡ nhặt lẻ đã xác nhận không trừ giữ chỗ lần hai · ST-06 hoàn tác tách pallet tìm gốc trước khi xoá con · ST-08 Kiểm kê tách dòng "chỉ chuyển vị trí" | C31 · C154 · C155 · C156 · C157 + ratchet `seq_code_read_unpaged` |
| a8fe4158 | ST-04 phạm vi kho trống không còn là toàn quốc · OUT-01 / OUT-08 hoàn thành chuyến chặn nhặt lẻ chưa xác nhận | C3 · C158 |
| d0e910d4 | OUT-03 / OUT-04 chuyến đã hoàn thành / huỷ không sửa số qua cửa phụ | C159 |
| f5a6966e | SAP-01 "DO đã xuất trong app" nối Kế hoạch xuất với chuyến theo Số xe (cột `gdo_id` không cửa nào ghi) | C160 · gói 59 52/52 |
| 1ae85945 | TMS-01 ĐVVT không chuyển xe sang hãng khác · TMS-02 / 03 đặt khung giờ đúng kho, ngày, sức chứa · TMS-04 gom 6 bản phạm vi kho về `utils/tmsScope` · TMS-05 xoá ĐVVT trong một giao dịch | C3 · C161 · C60 + ratchet `tms_scope_copy` · gói 50 / 15 / 17 / 41 131/131 |
| 517b8025 | MES-01 "Check trước khi đổ bồn" nạp theo lít · MES-02 "Rót xong" giữ luật chặng cuối và không xả phần máy khác đang rót | C2 · C162 · gói 65 138/138 · gói 22 95/95 |

Migration đã áp staging, chờ production: `20261210_stocktake_log_is_count`, `20261210b_khvc_shipped_by_group_code`, `20261210c_transport_company_delete_atomic`, `20261210d_mes_tank_finish_gates` (ghi chú ở `SCHEMA_REVIEW.md`).

## 2. Việc còn mở

- Kiểm tiếp các mã ⏳ ở mục 3, ưu tiên Gemini xếp "Nghiêm trọng" / "Cao". Mỗi mã: đọc code + soi DB → thật thì sửa kèm lưới, sai thì ghi "không phải lỗi" kèm lý do vào bảng này.
- Chạy Gemini cho hai nhóm còn lại (`g6_people`, `g7_platform`) khi có hạn mức — bản tóm tắt code đã dựng sẵn ở `_ctx/`.
- Gói QA 63 (MES) đỏ 20 phép ngày 10/12 vì staging **không còn mẫu phiếu theo dõi nào** (`production_process_form` = 0 dòng; mẫu MIX / JELLY vốn do migration 14–17/11 tạo). Không có cửa nào trong app xoá bảng này. Chờ người dùng xác nhận có chủ ý xoá hay cần nạp lại.

## 3. Trạng thái từng mã

| Nhóm | Mã | Gemini xếp | Nội dung | Trạng thái |
|---|---|---|---|---|
| Nhập kho | IN-01 | Nghiêm trọng | Sửa/xoá pallet tin `req.body.employee_id` nên bỏ qua kiểm chính chủ & cửa sổ 2 ngày (và chặn oan superadmin) | ✅ Đã sửa (f766b0e9) |
| Nhập kho | IN-02 | Nghiêm trọng | Thêm dòng Kế hoạch nhập thủ công gửi thẳng số Thùng thay vì BASE (sai 48×) và 3 cửa BE thiếu `requireBaseQty` / `qtyIntegerError` | ✅ Một phần thật, đã sửa: màn đã gửi số gốc (không phải lỗi); `updatePlanLine` thiếu `qtyIntegerError` + `requireBaseQty`, `bulkCreateForOrder` thiếu `requireBaseQty` — đã thêm (C2, gói 50 [48a]) |
| Nhập kho | IN-03 | Nghiêm trọng | Lọt phạm vi kho & loại hàng ở cửa đọc/ghi Nhập kho (`warehouse_ids = []` thấy toàn quốc; `?material_category` vượt rào loại; 10 cửa ghi bỏ qua `allowed_categories`; `checkScanQR` bỏ qua phạm vi kho) | ◐ phần "phạm vi kho trống = toàn quốc" đã vá chung ở a8fe4158; phần lọc loại hàng chưa kiểm |
| Nhập kho | IN-04 | Nghiêm trọng | Vượt rào `OVER_PLAN` qua Sửa pallet + `receivedOfOrder` đếm sai pool no-QR/merge + `scan_insert_pallet` không khoá phiếu nhập | ⏳ Chưa kiểm |
| Nhập kho | IN-05 | Nghiêm trọng | Tạo phiếu nhập kẹt vĩnh viễn (`409 DUPLICATE`) khi một kho vượt 1.000 phiếu/ngày vì đếm `maxSeq` dính trần PostgREST 1.000 dòng | ✅ Đã sửa (f766b0e9) |
| Nhập kho | IN-06 | Cao | Sửa/xoá pallet ở phiếu Hàng trả về không đồng bộ `inbound_return_scan` (lệch báo cáo trả về & truy xuất lô, no-QR bị nhân đôi) | ⏳ Chưa kiểm |
| Nhập kho | IN-07 | Cao | Lệch quyền giữa FE và BE (lớp C115): 4 luồng thật bị `403`, trong đó Sửa đơn TMS INBOUND xoá mất dòng cũ rồi chết `403` | ⏳ Chưa kiểm |
| Nhập kho | IN-08 | Cao | `GET /masterdata/manufacturers/:id` hở quyền đọc toàn bộ danh mục `Material` và không cắt phạm vi loại hàng / không phân trang | ⏳ Chưa kiểm |
| Nhập kho | IN-09 | Cao | Toàn vẹn đơn vị đo & mã dịch bị hở ở trigger DB và Upload Excel Mã hàng | ⏳ Chưa kiểm |
| Nhập kho | IN-10 | Cao | Cột `PalletLabelPrint.qty` là `integer` nổ `500` với mã cân/đong số lẻ; `palletPrintController` biến mọi lỗi thành `500`, vỡ `PGRST100` khi scope rỗng, URL `qr_codes` quá dài chết `414` | ⏳ Chưa kiểm |
| Nhập kho | IN-11 | Cao | Kế hoạch nhập (`inboundPlanController`): `findOrCreateTmsOrder` gắn dòng mới vào lệnh `CANCELLED`, `bulkCreatePlanLines` huỷ lệnh mà không nhả khung giờ, cắt 1.000 dòng và `catch` biến mọi lỗi thành `500` | ⏳ Chưa kiểm |
| Nhập kho | IN-12 | Cao | Cắt âm thầm 1.000 pallet ở chi tiết phiếu nhập, hỏng URL `.in()` khi xoá > 300 pallet hoặc list > 300 chuyến chuyển kho, và bắn 200 UPDATE song song ở `patchOrderGroup` | ⏳ Chưa kiểm |
| Nhập kho | IN-13 | Trung bình | Phiếu nhập chung bị xẻ đôi ở ranh giới trang, huỷ lẻ không xoá đầu phiếu, và tổng bảng Vị trí tính sai pallet POSM dùng chung | ⏳ Chưa kiểm |
| Nhập kho | IN-14 | Trung bình | Sửa Mã hàng trên form không xoá trắng được 8 trường; tạo mã Phi hàng hoá ghi `cartons_per_pallet = 0`; bảng tô đỏ "Thiếu thông tin" sai cho BTP/Phi HH/Pallet | ⏳ Chưa kiểm |
| Nhập kho | IN-15 | Trung bình | In tem pallet: ô `SL/pallet` hiện số BASE thô không đơn vị (dễ gõ nhầm 48×), máy V2 nhận chữ số nhưng regex chỉ nhận chữ, và `pallet_prints_page` rớt tem nếu `created_at` lệch trong batch | ⏳ Chưa kiểm |
| Nhập kho | IN-16 | Trung bình | Lỗi quét & thao tác trên màn Nhập kho: `validateQR` V1 bỏ sót ngày ≠ 6 ký tự / thiếu `normalizeQR`; `InboundGroupScanSheet` lỗi vị trí khi phiếu trộn loại kho; thiếu UI vượt rào putaway ở "Nhận hàng lẻ" & "Tạo phiếu nhóm" | ⏳ Chưa kiểm |
| Nhập kho | IN-17 | Trung bình | Thiếu `invalidateQueries` ở gần như mọi mutation Nhập kho & In tem và đốt egress Supabase Free (4 query Tồn kho khi mở In tem, poll 60s cứng, prefetch 500 phiếu ở Shell) | ⏳ Chưa kiểm |
| Nhập kho | IN-18 | Trung bình | Nhiều controller ném lỗi Postgres thành `500` thay vì `4xx` và `recall_breakdown` thiếu lọc phạm vi loại kho | ⏳ Chưa kiểm |
| Nhập kho | IN-19 | Thấp | Các lỗi hiển thị & lọc nhỏ: mất gợi ý `50 bao` ở form Tạo phiếu nhóm, nhãn `"thùng"` cứng cho tổng cross-mã, `MatPicker` In tem không lọc mã Phi HH/BTP, `inbound_return_create` tin `p_limits` từ caller | ⏳ Chưa kiểm |
| Nhập kho | IN-N1 | Cao | Hai lời gọi `.or(...)` nối tiếp trong `palletPrintController.listPrints` có thể ghi đè nhau hoặc sinh sai logic lọc trên phiên bản PostgREST hiện tại | ⏳ Chưa kiểm |
| Nhập kho | IN-N2 | Trung bình | `trg_material_expiry_recalc` khoá hàng loạt dòng `InventoryEntry` lịch sử khi sửa hạn sử dụng của mã hàng lớn trong giờ cao điểm | ⏳ Chưa kiểm |
| Nhập kho | IN-N3 | Trung bình | `omni_narrow_import_material_ids` có thể bị PostgREST cắt âm thầm ở 1.000 mã khi từ khoá tìm kiếm ngắn trên kho dữ liệu lớn | ⏳ Chưa kiểm |
| Xuất kho | OUT-01 | Nghiêm trọng | Hoàn thành chuyến không chặn nhặt lẻ chưa xác nhận → xuất hàng mà không trừ tồn | ✅ Đã sửa (a8fe4158) |
| Xuất kho | OUT-02 | Nghiêm trọng | Đua giữ chỗ nhặt lẻ vượt tồn & thiếu kiểm tra trạng thái/QA trong khóa `FOR UPDATE` | ⏳ Chưa kiểm |
| Xuất kho | OUT-03 | Nghiêm trọng | Hủy lượt quét có đua hoàn tồn 2 lần và cho phép hủy quét / đảo ngược chuyến đã `COMPLETED` | ✅ Đã sửa (d0e910d4) |
| Xuất kho | OUT-04 | Nghiêm trọng | `unstartGDO` và các cửa ghi tay không chặn chuyến `COMPLETED`/`CANCELLED` và cho gỡ bắt đầu chuyến đã trừ tồn pool | ✅ Đã sửa (d0e910d4) |
| Xuất kho | OUT-05 | Nghiêm trọng | `outbound_pool_apply` hỏng sổ tồn & lịch sử khi trừ qua nhiều dòng tồn hoặc hoàn trả | ⏳ Chưa kiểm |
| Xuất kho | OUT-06 | Nghiêm trọng | Lọt phạm vi kho và ngành hàng (IDOR) trên 21 endpoint xuất kho & đối soát | ⏳ Chưa kiểm |
| Xuất kho | OUT-07 | Cao | Đơn vị đo thập phân (`KG`, `L`) bị làm tròn, cắt lẻ hoặc nhân 10× ở nhiều cửa xuất | ⏳ Chưa kiểm |
| Xuất kho | OUT-08 | Cao | Đếm ĐÔI nhặt lẻ chưa xác nhận trong `keepIssuesForGroups` và `mergePausedGDO` → chặn sai gộp kế hoạch | ✅ Đã sửa (a8fe4158) |
| Xuất kho | OUT-09 | Cao | Lệch trạng thái hoàn thành / bỏ hoàn thành giữa Xuất kho, Trả hàng NPP, Cửa xuất và Đối soát SAP | ⏳ Chưa kiểm |
| Xuất kho | OUT-10 | Cao | Cửa ghi tay (`manualCompleteItem`, `manualLooseItem`) bỏ qua luật %Date, QA giữ và trạng thái pallet hợp lệ | ⏳ Chưa kiểm |
| Xuất kho | OUT-11 | Cao | `palletMeetsDateRule` cho phép lách quy định `SPLIT` khi quét và dùng `toISOString()` lệch múi giờ | ⏳ Chưa kiểm |
| Xuất kho | OUT-12 | Cao | Phiếu cân tự ghép chéo kho / nhầm chiều `Cân Nhập`, và `gdo_weight_estimates` bỏ sót toàn bộ mã đơn vị đo (`KG`/`L`) | ⏳ Chưa kiểm |
| Xuất kho | OUT-13 | Cao | Lịch sử quét: lọc 1 mã hàng luôn trả 0 dòng, sai tổng phân trang khi lọc luân chuyển, và khóa xuất Excel ở chế độ tìm tổng | ⏳ Chưa kiểm |
| Xuất kho | OUT-14 | Cao | 6 điểm nóng vỡ quy mô 10× (quét toàn bảng 5 triệu dòng / N+1 chạm trần 60s Vercel & disk IO Supabase Free) | ⏳ Chưa kiểm |
| Xuất kho | OUT-15 | Cao | `GdoScanSheet` bỏ quên `loose_picking_mode: true` khi gọi `checkScan` → hỏng nhặt lẻ trước giờ bắt đầu & ngày tương lai | ⏳ Chưa kiểm |
| Xuất kho | OUT-16 | Cao | `resolveReconcileTask` so sánh trên số quét cũ (`task.scanned`), không chặn chuyến `COMPLETED`, và bỏ qua `replanGdoTasks` | ⏳ Chưa kiểm |
| Xuất kho | OUT-17 | Cao | "Áp lại theo master" (`applyMasterToOpenOrders`) không bao giờ xóa cờ `review: 'NO_STOCK'` khi hàng về kho | ⏳ Chưa kiểm |
| Xuất kho | OUT-18 | Trung bình | `EditTransportDialog` / `updateTransport` quên `isInSiteTrip`, không chặn chuyến `COMPLETED`, và đổi biển số lách sức chứa cửa | ⏳ Chưa kiểm |
| Xuất kho | OUT-19 | Trung bình | Rò rỉ cửa xuất, phiếu cân, tác vụ kho khi gặp lỗi giữa chừng hoặc sửa/bỏ chuyến | ⏳ Chưa kiểm |
| Xuất kho | OUT-20 | Trung bình | Thiếu kiểm trạng thái chuyến ở `patchGDO` (đổi ngày), `assignGDO`, và ghi đè `shipto_party` khi gộp chuyến bị skip | ⏳ Chưa kiểm |
| Xuất kho | OUT-21 | Trung bình | Sai số liệu trên báo thiếu hàng, danh sách chốt %Date/nhặt lẻ, dòng tổng Xuất kho và KPI Phiếu cân | ⏳ Chưa kiểm |
| Xuất kho | OUT-22 | Trung bình | Lỗi thao tác hàng loạt & hiển thị trên `DateRules`, `SetDateRuleSheet` và `OutboundPrepare` | ⏳ Chưa kiểm |
| Xuất kho | OUT-23 | Trung bình | Hai cửa đọc danh sách lái xe nâng dùng 2 quy tắc phạm vi kho khác nhau | ⏳ Chưa kiểm |
| Xuất kho | OUT-24 | Trung bình | Lỗi parse tham số trả 500, `.in()` không cắt lô 300, trần 1.000 dòng PostgREST, và hàm SQL `IMMUTABLE` gọi `now()` | ⏳ Chưa kiểm |
| Xuất kho | OUT-25 | Thấp | Gọi thừa & bắn đồng loạt không giới hạn trên FE gây lãng phí egress và khe PostgREST | ⏳ Chưa kiểm |
| Xuất kho | OUT-N1 | Cao | Hiệu năng chỉ mục `OutboundScanEntry` trên 5 triệu dòng cho ScanLog và tìm tổng | ⏳ Chưa kiểm |
| Xuất kho | OUT-N2 | Trung bình | Dữ liệu lịch sử `WeighTicket` có `warehouse_id IS NULL` trên production | ⏳ Chưa kiểm |
| Xuất kho | OUT-N3 | Trung bình | Hoàn tồn dở dang khi `releaseScansForItems` gặp lỗi giữa chừng | ⏳ Chưa kiểm |
| Xuất kho | OUT-N4 | Cao | Tổng thời gian request `uploadVl06o` / `uploadKhvc` khi gộp đồng bộ `outboundReconcile` + `syncTmsPlanFromKhvc` trên file 10.000 dòng / 4.000 nhóm | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-01 | Nghiêm trọng | `stocktakeEntry` dịch chuyển pallet XUYÊN KHO và bỏ qua toàn bộ rào vị trí/sức chứa/cất hàng | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-02 | Nghiêm trọng | `uploadExcel` Tồn kho đua ghi đè `cartons_reserved`, bỏ qua `inventory_entry_status`, cho nhập số âm và vỡ `locMap` trùng mã giữa các kho | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-03 | Nghiêm trọng | Lệch định nghĩa "pallet đang chiếm ô" giữa 5 cửa/RPC (`move_pallets_to_location` & `putaway_slot_facts` bỏ qua `LOOSE_PICKING` và mất đồng bộ `warehouse_id`) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-04 | Nghiêm trọng | Rò rỉ phạm vi kho khi `ASSIGNED` có `warehouse_ids = []` ở 6 cửa + `beforeDemand` xả hàng đợi ngoài phạm vi | ✅ Đã sửa (a8fe4158) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-05 | Nghiêm trọng | `splitPallet` không nguyên tử (dễ sinh tồn ma), phá vỡ `inventory_entry_status` (launder hàng `QUARANTINE`, đè `LOOSE_PICKING`, để gốc 0 là `PARTIAL`) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-06 | Nghiêm trọng | `undoOp` cho `SPLIT` xoá pallet con trước khi cộng trả gốc (mất tồn vĩnh viễn + đua TOCTOU) | ✅ Đã sửa (f766b0e9) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-07 | Nghiêm trọng | `mergePallets` cho dồn xuyên kho làm hỏng `warehouse_id ≠ location.warehouse_id`; `undoOp` (`MERGE`/`UNGROUP`) ghi đè pallet đã xuất và bỏ qua `logPalletMoves` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-08 | Nghiêm trọng | `cycle_count_info` & `stocktake_log_page` không lọc dòng "chỉ chuyển vị trí" → mọi thao tác di chuyển đều xoá hạn Kiểm kê ABC | ✅ Đã sửa (f766b0e9) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-09 | Nghiêm trọng | Phép trừ "đã có người lo" cộng trùng `LOOSE_FEED` đã bấm `✓ Xong` → `autoFill` thu hồi/hạ nhầm lệnh Fill đang cần | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-10 | Nghiêm trọng | Pallet bị QA giữ (`qa_status_id ≠ OK`) lọt trọn quy trình Fill (Đề xuất · Đổi date · Quét thực hiện) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-11 | Nghiêm trọng | Xoá dòng quét nhặt lẻ ĐÃ xác nhận trừ `cartons_reserved` LẦN THỨ HAI, ăn cắp phần giữ chỗ của chuyến khác | ✅ Đã sửa (f766b0e9) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-12 | Nghiêm trọng | `confirmTasks` chuyển pallet `LOOSE_FEED` HAI LẦN (ở `BOTH` và `LOWER→MOVE`) và hỏng dở dang giữa lô khi ô đầy | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-13 | Nghiêm trọng | Nghẽn chết 10 khe PostgREST ở 300 người dùng đồng thời (Hộp việc toàn app + broadcast `wms_replan_queue` + khoá hàng đợi Fill) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-14 | Nghiêm trọng | Slotting `createPlan` + `scanMovePlanPallet` cho dịch chuyển pallet XUYÊN KHO và bỏ qua giữ chỗ, QA giữ, `inventory_block`, `wms_tasks`, luật cất hàng | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-15 | Nghiêm trọng | `locations_page` & `locations_summary` không lọc `kind = 'STORAGE'` → Cửa xuất / Điểm đầu dãy lọt vào màn Vị trí kho & bị gắn cờ / xoá nhầm | ✅ Đã sửa (migration 20261210f, gói 00) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-16 | Nghiêm trọng | Vô hiệu hoá vị trí còn tồn & xoá Cửa xuất / Điểm đầu dãy đang có chuyến hoặc việc xe nâng | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-17 | Nghiêm trọng | Vị trí mới tạo / sửa / upload Excel không bao giờ được tính `level_no` và `is_rack` → hỏng Việc cần làm & Sơ đồ 3D | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-18 | Nghiêm trọng | `locationController.uploadExcel` ghi đè vị trí KHO KHÁC ngoài phạm vi; `createLocation` biến `max_pallets = 0` thành `1` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-19 | Nghiêm trọng | `saveWarehouseMapFrame` cắt kiểm tra `LOCATIONS_OUTSIDE` ở `.limit(1000)` → thu khung kho lớn làm mất chân kệ ngoài khung | ✅ Đã sửa (ratchet `limit_1000_silent_cap`, gói 54) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-20 | Nghiêm trọng | Đứt chuỗi truy xuất với pallet TÁCH / TRẢ LẺ (`.N`) ở cả `lot_trace`, `runInvestigation` và `mes_genealogy` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-21 | Nghiêm trọng | `lot_trace` cắt ngầm ở `LIMIT 5000` (không báo `truncated`) & `runInvestigation` cắt ngầm 200 pallet → xuất Excel thu hồi thiếu khách hàng | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-22 | Nghiêm trọng | `lot_trace` lọc Ngày SX ≤ 92 ngày bằng tiền tố `DDMMYY_%` → trả về 0 kết quả cho tem V2 (`;`), hàng không tem và pallet đã sửa NSX | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-23 | Nghiêm trọng | `trace_suggest` bỏ qua toàn bộ phạm vi Kho & Loại kho và không escape ký tự `%` | ✅ Thật, đã sửa: `trace_suggest` nhận phạm vi kho / loại kho + `like_esc` (migration 20261214, C3, gói 41) |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-24 | Cao | `adjustInventory` fallback sang vòng CAS cũ trên MỌI lỗi RPC, bỏ qua chốt `RESERVED` và `inventory_entry_status` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-25 | Cao | Tồn kho vỡ quy mô 10×: `exportInventory` vượt trần 4,5 MB Vercel, `%Date` nổ URL khi `limit > 300` & bão `Promise.all`, `uploadExcel` chunk 400 tem V2 | ◐ Một phần 13/12: `exportInventory` THẬT (đo DB tại máy: kho 25.000 pallet = 31 MB) → đã sửa xuất từng lô (C166, gói 53 [3f]); `%Date` URL / `Promise.all` / `uploadExcel` chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-26 | Cao | `bulkTransferMaterial` và `uploadExcel` lọt phạm vi Loại kho, hỏng đơn vị/giữ chỗ/`inventory_block` và lách quyền | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-27 | Cao | `dataArchive.ts` dễ lặp vô hạn tạo tệp rác trên Storage khi `archive_delete` timeout, vượt 60s Vercel và bỏ sót `wms_task_events` / `StocktakeLog` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-28 | Cao | Toàn bộ module `pallet_ops` thiếu kiểm tra phạm vi Loại kho (`allowed_categories`) ở cả 4 cửa ghi lẫn 2 cửa đọc | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-29 | Cao | Kiểm kê đua với xuất/MES (mất dấu thiếu hụt thật hoặc gắn cờ pallet `EXPORTED`), bẫy UI nhập `0` thành "khớp" và lệch `QUARANTINE` / cờ hôm qua | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-30 | Cao | `cycleCountController` gây quá tải ở 200k pallet / 5 triệu dòng `StocktakeLog`, cắt ngầm 200 vị trí/mã và bỏ sót mã đang ở `LOOSE_PICKING` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-31 | Cao | 5 lỗi đồng bộ nhu cầu trong `planGdoTasks` (Việc cần làm ⇄ Fill ⇄ Nhặt lẻ) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-32 | Cao | `withLotCheck` gộp phép HỢP nhiều mức `%Date` gây thiếu hàng cho đơn đòi date cao; `fill_task_topup` thổi phồng `required_pallets` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-33 | Cao | Đua giữ chỗ nhặt lẻ (`reserved > remaining`), `scanFill` cho hạ pallet đang `LOOSE_PICKING` và hở TOCTOU `take_over` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-34 | Cao | `drainReplanQueue` không có ổ khoá & làm rơi hàng đợi khi lỗi; `replanGdoTasks` huỷ nhầm việc vừa bấm `✓ Xong` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-35 | Cao | `work_inbox` ép `AT TIME ZONE` lên cột `DATE` làm báo động sớm 1 ngày & phá chỉ mục; giữ chip "Đang cầm" ảo 10 phút sau khi đã `✓ Xong` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-36 | Cao | `checkScanItem` bỏ qua luật `LOOSE_PICK_FACE_REQUIRED` (tạo ngõ cụt vượt rào) và `getLooseRoute` lệch luật với `fill_demand` / `loose_picking_page` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-37 | Cao | `rename_warehouse_type` & `warehouseTypeUsage` bỏ sót `Location.serve_categories` (và FE chưa có UI xem/sửa) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-38 | Cao | Slotting mất thứ tự `pass`/`dateIn` sau khi lưu, `previewPlan` trộn cache cũ & đẩy hàng vào ô nhặt lẻ, `deriveLineStatuses` nuốt lỗi thành "100% GONE", `material_abc` nguy cơ timeout 30s | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-39 | Cao | `warehouse_map_assign_cells` đua không khoá, cho phép đè tường, lọt phạm vi Loại kho và `updateLocation` đổi `sub_code/row` làm chồng toạ độ 2 chân kệ | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-40 | Cao | `lot_trace` bỏ sót `p_categories` trên nhánh giao hàng và `GET /trace/investigations/:id` lộ dữ liệu toàn công ty cho quyền `view` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-41 | Cao | Truy xuất NGƯỢC (`rev`/`npp`/`trip`/`plate`) kéo nhầm chuyến giao của KHÁCH HÀNG & CHUYẾN KHÁC dùng chung pallet | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-42 | Cao | `traceController` trả 500 thay vì 503 khi quá hạn truy vấn, chỉ mục `idx_ie_tem_cycle` đã bị xoá, kind cũ không giới hạn 5.000 và rò rỉ file ảnh trên Storage | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-43 | Trung bình | `palletMoveLog.ts` bỏ qua tra `InventoryEntry`/`Material` khi caller truyền `pallet_code` → `mergePallets` và Slotting luôn ghi `app_qty = 0` và thiếu thông tin mã hàng | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-44 | Trung bình | Lỗi đầu vào thành 500 trên hàng loạt cửa Tồn kho / Kiểm kê / Vị trí / Khu vực / Dồn tách và lệch `escapeLike` trên SummaryBand | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-45 | Trung bình | Lỗi đồng bộ & hiển thị trên Fill / Việc cần làm / Nhặt lẻ / Dồn tách / Sổ pallet | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-46 | Trung bình | Các lỗ hổng phụ trên Vị trí kho, Khu vực, Sơ đồ kho, Dồn/Tách và Truy xuất lô | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-47 | Thấp | Trần cắt ngầm 1.000 dòng & `warehouse_map` vượt tải ở quy mô lớn | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-N01 | Cao | `recalcLoosePicking` upsert nguyên bản chụp `OutboundItem` có thể ghi đè `cartons_scanned` / `date_rule` đang chạy song song | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-N02 | Trung bình | `adjust_inventory_atomic` không lấy khoá chia sẻ `mes_shift:<wh>` khi chốt ca MES | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-N03 | Trung bình | Chồng 2 lệnh `.or(...)` trong `moveLog`, `stocktakeEntries`, và `listLocations` trên phiên bản `@supabase/postgrest-js` hiện tại | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-N04 | Trung bình | `fill_enqueue_from_entry` bỏ qua biến động trên kệ lưu trữ (không phải ô nhặt lẻ) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-C01 | Gom 1 helper phạm vi Kho + Loại kho duy nhất cho toàn bộ backend (`resolveAccessScope`)
- **Lợi ích:** Chặn tận gốc lớp lỗi lặp "empty `warehouse_ids = []` thành quyền toàn quốc" và "quên cắt `allowed_categories`" đang xuất hiện ở 8 controller khác nhau (`inventory`, `palletOps`, `cycleCount`, `autoFill`, `zone`, `slotting`, `warehouseMap`, `trace`).
- **Công sức:** M
- **Vị trí:** [categoryScope.ts](backend/src/utils/categoryScope.ts) và 8 controller trong phạm vi ST.

### ST-C02 | Tách sổ di chuyển pallet khỏi `StocktakeLog` (hoặc thêm cờ `is_stocktake` + bảng tóm tắt `material_last_stocktake`) | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-C03 | Hợp nhất luồng kiểm kê → điều chỉnh tồn & hiển thị phần hàng chặn MES (`inventory_block`) trên màn Kiểm kê
- **Lợi ích:** Giảm thao tác thừa và sai lệch số liệu: (1) ở kho chế biến, thủ kho kiểm kê hiện chỉ thấy `cartons_remaining` (không thấy phần `inventory_block` đang nằm vật lý trên pallet) nên dễ báo thừa giả; (2) sau khi điều chỉnh tồn (`adjustInventory`), tự cho tuỳ chọn gỡ cờ lệch kiểm kê (`stocktake_flagged`) kèm lý do (thay vì `unflagEntry` xoá trắng không dấu vết làm méo KPI chính xác); (3) Luân phiên ABC cho lọc thẳng theo `material_ids` trên Tổng hợp KK thay vì nhồi tối đa 500 `location_ids` (gây kiểm thừa toàn bộ mã khác đứng chung ô).
- **Công sức:** M
- **Vị trí:** [Stocktake.tsx](frontend/src/pages/wms/Stocktake.tsx), [StocktakeCycle.tsx](frontend/src/pages/wms/StocktakeCycle.tsx), [StocktakeDashboard.tsx](frontend/src/pages/wms/StocktakeDashboard.tsx), [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L1608-L1616).

### ST-C04 | Thống nhất cơ chế "Chuyển vị trí nhóm pallet đã dồn" & cảnh báo khi đổi cờ/xóa Khu vực, Vị trí | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-C05 | Ghi dấu vết đầy đủ vào `pallet_ledger` cho các thao tác sửa hàng loạt (`QA`, `Đổi mã`, `Sửa NSX`, `Sửa NCC`)
- **Lợi ích:** Sổ pallet (MB51) hiện mù hoàn toàn trước 4 thao tác ảnh hưởng trực tiếp tới khả năng xuất và hạn sử dụng của lô sữa; thêm 1 bảng sự kiện gọn (hoặc mở rộng `InventoryAdjustmentLog` với `delta = 0` và `event_type`) giúp QA/thủ kho truy ngược ngay ai đã mở khoá QA hoặc sửa NSX một pallet.
- **Công sức:** M
- **Vị trí:** [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L963-L1010), [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L1618-L1642), [20261125h_mes_block_stock.sql](backend/migrations/20261125h_mes_block_stock.sql#L632-L760).

### ST-C06 | Bỏ tính toán thừa giữa SQL `fill_demand` và TS `withLotCheck`, chuẩn hoá cấu trúc lệnh Fill theo `(mã × mức %Date)` | ⏳ Chưa kiểm |
| Tồn kho · Kiểm kê · Dồn/Tách · Fill | ST-C07 | Khai mở UI sửa `serve_categories` cho Cửa xuất và tinh chỉnh UX Slotting / WarehouseMap
- **Lợi ích:** Người quản trị kho có thể nhìn và chỉnh trực tiếp loại hàng phục vụ của từng Cửa xuất trên Sơ đồ kho; sửa chip lọc `"Xong"` trên `SlottingPlanDetail.tsx` (hiện đếm `DONE + GONE` nhưng bấm vào chỉ lọc `DONE`), sửa link chết `"khai ở tab Cài đặt"` ở `Slotting.tsx:274`, và hiển thị đúng `"không giới hạn"` cho ô `max_pallets = 0` trên Sơ đồ 2D/3D thay vì `"sức chứa 1"`.
- **Công sức:** S
- **Vị trí:** [WarehouseMap.tsx](frontend/src/pages/wms/WarehouseMap.tsx#L975), [SlottingPlanDetail.tsx](frontend/src/pages/wms/SlottingPlanDetail.tsx#L165-L170), [Slotting.tsx](frontend/src/pages/wms/Slotting.tsx#L274).

---

## Ca kiểm đề xuất

*(Chỉ liệt kê các ca **chưa được phủ** bởi `backend/tests/` và `scripts/qa/` hiện có; ưu tiên tầng kiểm rẻ nhất.)*

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm (1–4) | Ước lượng MB / dòng ghi nếu chạm DB | File nên đặt test |
|---|---|---|---|---|---|
| **ST-T01** | Giả lập kho **200.000 pallet tồn** (PostgREST mock cắt đúng **1.000 dòng/trang**): gọi `fetchAllRowsParallel` / `planGdoTasks` (`takenRaw` 2.500 việc treo) / `buildPickFaceIdx` (1.500 pallet trên 300 ô lẻ) / `warehouse_type_configs` (1.200 dòng) → nạp đủ 100% dòng, không ghim trùng pallet, không đếm thiếu chỗ | PostgREST cắt ngầm ~1.000 dòng | **(2)** Test đơn vị (không DB) | 0 MB / 0 dòng | `backend/tests/unit/stPaginationCap1000.test.ts` |
| **ST-T02** | Giả lập file Excel **10.000 dòng / 4.000 nhóm** gồm 600 tem V2 (`;`, dài 90 ký tự), 2 kho trùng mã vị trí `A1-01`, và dòng `KG` có `cartons=null, boxes_base=-5` → chia lô ≤ 150–300 id (URL < 10 KB), khớp đúng kho cho `A1-01`, chặn số âm 400, không sinh ghi đè `cartons_reserved` | Trần URL `.in()` ~300 id | Vercel 60s · Logic số âm / **(2)** Test đơn vị (không DB) / 0 MB / 0 dòng / `backend/tests/unit/inventoryUploadScale.test.ts` / | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-01 | Nghiêm trọng | 4 hàm SQL ZSD02 và rào ngày xuất join `khvc_lines.gdo_id` (cột luôn NULL) nên coi 100% chuyến đã xuất là chưa xuất | ✅ Đã sửa (f5a6966e) |
| SAP · Điều vận · Kế hoạch xuất | SAP-02 | Nghiêm trọng | `confirmPlan` / `settleTrip` / `discardPlan` nhận vơ Số xe của kế hoạch khác làm của mình, ghi đè hoặc xoá sạch `khvc_lines` | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-03 | Nghiêm trọng | `tripGuards` gọi `odFlags` với `ownGroupCodes = []` làm lọt toàn bộ cờ `CHANGED` và `KIN_SHIPPED` khi Lưu xe đã chốt đang sửa | ✅ Đã sửa (ratchet `odflags_without_own_trips`) |
| SAP · Điều vận · Kế hoạch xuất | SAP-04 | Nghiêm trọng | Trigger `erp_od_version_capture_stmt` quên loại cột `in_khvc` → ghi hàng triệu phiên bản giả vào `erp_od_versions` | ✅ Đã sửa (migration 20261210e, gói 59 [7d0]) |
| SAP · Điều vận · Kế hoạch xuất | SAP-05 | Cao | Lọt phạm vi kho (IDOR) ở 5 cửa đọc Dữ liệu bên ngoài (`khvc`, `khvcFacets`, `doSapFacets`, `so-lines summary`, `do-sap/versions`) | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-06 | Cao | `doSapFacets`, `khvcFacets` và nhánh `in_plan`/`used` của `listDoSap` kéo cả bảng hàng triệu dòng vào RAM; `listDoSap` đếm cả `khvc_lines` đã `OBSOLETE` | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-07 | Cao | Thao tác hàng loạt theo bộ lọc ở trang Khách hàng bỏ qua `has_rule` (ghi đè nhầm) và dính trần 1.000 dòng PostgREST (cùng 2 cửa đếm khách) | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-08 | Cao | `khvc/renumber` tách 1→N chỉ cập nhật DO đầu lên `dispatch_trip_od` + không đồng bộ `dispatch_plan_edit` → Lưu sau đó xoá âm thầm DO tách thêm | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-09 | Cao | SAP tách DO 1→N (`SPLIT`) chỉ lưu 1 DO vào `replaced_by_od` → DO tách thứ 2..N lọt qua chặn `REDO_DISPATCHED` và mất dấu "Không điều" | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-10 | Cao | Hai cửa cùng sổ `khvc_lines`: `PUT /external/khvc/:id` lách gác `classifyKhvcDelete`, `notLoadableDos`, và cho sửa cột hệ thống `source`/`sync_status` | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-11 | Cao | Đua ghi đồng thời do thiếu khoá ở `createPlan`, `takeSegment`, `moveTripsDate` (kế hoạch đích) và `upsert(..., onConflict: 'id')` cho bảng dấu | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-12 | Cao | `vercel.json` đặt `Permissions-Policy: geolocation=()` làm hỏng hoàn toàn nút "Lấy vị trí điện thoại (GPS)" ở Khách hàng và Kho | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-13 | Cao | `PATCH /dispatch/trips/:id` trên xe đã chốt ghi 4 bảng rời không giao dịch, quên `rebaseEdit`, để lệch `freight_estimated` bên Xuất kho | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-14 | Trung bình | `uploadZsd02`: thêm dòng mới vào DO đang xuất/đã xong không được `reconcileFromSap` soi; preflight và reconcile gặp nút thắt quy mô lớn | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-15 | Trung bình | Nhiều khe hở ở Khách hàng & DO SAP: đua ghi đè ghim GPS/tay, thiếu áp %Date khi tạo/ngừng khách, `updateDoSap` lọt `plant: null` và trả 500 ngày rác | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-N1 | Cao | `GET /dispatch/plans/:id/sync` chạy RPC ghi `dispatch_trip_khvc_heal` không có `leasePlan` có thể đua với `confirmPlan`/`settleTrip` | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-N2 | Trung bình | `leasedRun` monkey-patch `res.json` bất đồng bộ và trả hàm trước khi `releasePlan` hoàn tất trên Vercel serverless | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-N3 | Trung bình | `resyncOutbound` gọi `replanSafe` không truyền `keepWork` và đẩy cả xe `DRAFT` vào `replanKhvcGroups` | ⏳ Chưa kiểm |
| SAP · Điều vận · Kế hoạch xuất | SAP-N4 | Trung bình | `Dispatch.tsx` gác nút Đổi số DO bằng `external_khvc.delete` thay vì `external_khvc.edit` | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-01 | Nghiêm trọng | ĐVVT có thể tự chuyển xe và tài khoản tài xế sang ĐVVT khác (leo quyền chéo công ty) | ✅ Đã sửa (1ae85945) |
| TMS · Cổng · Cước | TMS-02 | Nghiêm trọng | Overbooking & nổ 500 CHECK `delivery_slot_booked_count_max` khi gom đơn không biển số hoặc đổi `status` bỏ qua RPC | ✅ Đã sửa (1ae85945) |
| TMS · Cổng · Cước | TMS-03 | Nghiêm trọng | Đặt khung giờ không kiểm `warehouse_id` và `date` của `DeliverySlot` — xe kho A chiếm chỗ kho B | ✅ Đã sửa (1ae85945) |
| TMS · Cổng · Cước | TMS-04 | Nghiêm trọng | User chưa gán kho (`warehouse_ids = []`) đọc được toàn bộ đăng ký cổng toàn quốc; `listSlots` và `suggestBooking` bỏ qua phạm vi kho | ✅ Đã sửa (1ae85945) |
| TMS · Cổng · Cước | TMS-05 | Nghiêm trọng | Xoá ĐVVT đang có bảng cước/phụ phí/phân tuyến xoá cứng sạch đội xe và tài xế rồi mới lỗi FK | ✅ Đã sửa (1ae85945) |
| TMS · Cổng · Cước | TMS-06 | Cao | Sai cước thực xuất (`ACTUAL`) khi mã hàng không quét thùng nào (`0`), im lặng khi phường thiếu cước và cộng đúp phụ phí | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-07 | Cao | Tài khoản ĐVVT lọt kiểm phạm vi công ty ở nhiều cửa `orderController` và `tripFlowController` | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-08 | Cao | Kho xuất/ĐVVT bấm "Nhận hàng" hộ kho nhận; `confirmTransferReceipt` không nhả CAS khi lỗi và `createOneInbound` tắc 409 sau khi huỷ phiếu | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-09 | Cao | Hành động cổng (`call`/`entry`/`revert-*`) thiếu kiểm trạng thái/CAS, hở phạm vi loại kho, và `gate_tree`/`gate_leaves_page` ẩn xe chở lẫn | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-10 | Cao | Tạo tay `TmsOrder` tự sinh mã bị tắc 409 vĩnh viễn khi kho đạt ≥ 10 đơn/ngày | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-11 | Cao | Hai cửa ghi/đọc cùng sổ khác luật trên `TmsOrder`, `SlotTemplate`, `TmsVehicleSlot` và Báo cáo nhập | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-12 | Cao | Lọt giới hạn tổng tỷ trọng ĐVVT > 100% khi bật lại, đổi ngày hoặc khai khoảng hiệu lực chồng lấn | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-13 | Cao | `recomputeFreight` ghi lẻ 2.000 chuyến (vượt 60s Vercel) và `uploadTariffs` kéo toàn bộ bảng cước lịch sử + ghi không nguyên tử | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-14 | Trung bình | `reapplyFutureSlots` đua xoá slot đang book + ảnh hưởng chéo loại hàng, và `POST /slot-templates/batch` sai quyền | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-15 | Trung bình | `suggestBooking` không chuẩn hoá biển số, `updateGateRegistration` sót relink nhóm cũ, và `LIKE '%uuid%'` quét toàn bảng `gate_registrations` | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-Q1 | Trung bình | `bookingController.ts` và RPC `try_book_slot` còn tồn tại ngoài `routes/tms.ts` | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-Q2 | Trung bình | Nhân viên kho nhận có thể bị lọc mất chuỗi `TripFlow` của lệnh chuyển kho | ⏳ Chưa kiểm |
| TMS · Cổng · Cước | TMS-Q3 | Thấp | Xoá `VehicleType` / `vehicle_model` chưa đếm đủ tham chiếu sang bảng Điều vận và mảng `extra_vehicle_model_ids` | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-01 | Nghiêm trọng | `PourSheet` (Check trước khi đổ bồn) trộn đơn vị KG và LÍT khi gợi ý và nạp bồn | ✅ Đã sửa (517b8025) |
| Sản xuất (MES) · Sổ đóng gói | MES-02 | Nghiêm trọng | "Rót xong" (`finish: true`) với lượng rút = 0 vượt mọi cổng `DRAW` và xả trắng bồn đang có máy rót khác chạy | ✅ Đã sửa (517b8025) |
| Sản xuất (MES) · Sổ đóng gói | MES-03 | Cao | Hai nguồn sự thật QA (`production_batch.qa_status` ↔ `tank_lot.qa_status`) lệch nhau ở mẻ nhiều bồn / nhiều chặng QA / nạp thêm | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-04 | Cao | Đua ở `mes_batch_unfill` (không khoá đủ bồn ở mẻ nhiều bồn và không kiểm trang Sổ đóng gói đang mở) | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-05 | Cao | Đua `openLog` ↔ `closeRun` ở Sổ đóng gói gây lệch `pallet_count`/`qty_total` và lọt pallet vào trang đã đóng | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-06 | Cao | `mes_tank_transfer_undo` thiếu kiểm bồn nguồn (ngừng dùng / đã đặt mẻ mã khác) và trang Sổ đóng gói đang mở ở bồn đích | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-07 | Cao | `mes_consumption_raw` (sheet Nạp bồn BTP) xuất lượng LÍT nhưng ghi cột ĐVT là KG | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-08 | Cao | `updateTank` ghi `tank_type` ngoài RPC và không chặn đổi loại / ngừng bồn đang ghim quy trình hoặc đã chọn ở chặng sau | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-09 | Cao | `updateRun` (Sổ đóng gói) bỏ qua `error` khi đếm pallet/rút bồn và không khoá dòng `packing_runs` | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-10 | Trung bình | `CloseRunSheet` và `RunEditSheet` dán nhãn "(quy đổi)" lên số đơn vị gốc `qty_total` (tái phát lớp C2) | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-11 | Trung bình | `mes_batch_identity` không chặn trùng bồn với chặng sau và `mes_batch_set_stage_tanks` không khoá bồn khi kiểm `mes_tank_incoming` | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-12 | Trung bình | `btp-routes` lọt phạm vi Loại hàng (`categoryScope`); `getBatch` cắt `siblings` ở `.limit(5)` kể cả mẻ dịch đã huỷ | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-13 | Trung bình | Mẻ chưa QA (`HOLD`) bị rút hết (chế độ `WARN`/`OFF`) hoặc xả bỏ toàn bộ bị kẹt vĩnh viễn ở trạng thái "Chờ QA bồn" | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-14 | Trung bình | Nút cổ chai quy mô & cắt âm thầm 1.000 dòng ở `aggRuns` (Sổ đóng gói) và `tanksNotDrawable`/`listTanks` (MES) | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-15 | Thấp | Hai bảng mới thiếu trigger realtime dù đã khai `TABLE_QUERY_MAP`; `qa_gate` khi rút bồn vẫn đọc ngoài khoá giao dịch | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-S1 | Trung bình | `StageTanksSheet` mất chọn dở khi mẻ liên quan tải chậm & lệch bồn Hoà chung khi chỉ một trong hai mẻ đã nạp bồn | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-S2 | Trung bình | Deadlock khi mở đồng thời 2 cặp mẻ BTP + Dịch dùng chung tập bồn chặng đầu; `mes_batch_create` chưa chặn mẻ không công thức ở server | ⏳ Chưa kiểm |
| Sản xuất (MES) · Sổ đóng gói | MES-S3 | Thấp | Gia phả `mes_genealogy` không hiện lần "Xác nhận rót" trực tiếp và tra từ 1 mẻ dịch bỏ sót mẻ dịch anh em | ⏳ Chưa kiểm |

## 4. Hướng cải tiến (Gemini đề xuất, chưa kiểm)

### Nhập kho

1. **Gom một helper/RPC duy nhất cho vòng đời phiếu nhập & cấp số phiếu** · Triệt tiêu triệt để 4 lỗi lặp lớn nhất của module: trần 1.000 khi sinh `import_code`/`receipt_code`/`return_code`, race `23505`, lệch luật giữa `cancelOrder` vs `cancelOrderGroup`, và `receivedOfOrder` lệch với `computeOrderStats`. Giảm 50–70% số round-trip PostgREST mỗi lượt tạo phiếu nhóm · **Công sức:** M · **Vị trí:** [inboundController.ts](backend/src/controllers/wms/inboundController.ts), [inboundReturnController.ts](backend/src/controllers/wms/inboundReturnController.ts), [inboundOverPlan.ts](backend/src/services/inboundOverPlan.ts).
2. **Gom bộ lọc phạm vi kho + loại hàng của Nhập kho về `utils/categoryScope.ts` và 1 hàm `guardOrderAccess(req, res, order, mode)`** · Xoá hẳn lớp lỗi "đọc một luật, ghi một luật, `warehouse_ids=[]` lọt toàn quốc, `TRANSFER` vượt scope" trên toàn bộ 15 endpoint Nhập kho · **Công sức:** S · **Vị trí:** [inboundController.ts](backend/src/controllers/wms/inboundController.ts#L57-L82), [inboundController.ts](backend/src/controllers/wms/inboundController.ts#L303-L329).
3. **Thay luồng "Sửa đơn INBOUND + dòng KH" ở TMS Bookings bằng 1 RPC nguyên tử (giống `transfer_plan_lines_replace`)** · Loại bỏ tình huống xoá dòng cũ xong rồi lỗi mạng/403 ở bước thêm dòng mới gây mất kế hoạch, đồng thời giảm từ N+2 request xuống 1 request · **Công sức:** M · **Vị trí:** [TMSBookings.tsx](frontend/src/pages/tms/TMSBookings.tsx#L863-L904), [inboundPlanController.ts](backend/src/controllers/wms/inboundPlanController.ts#L706-L833).
4. **Cắt giảm egress Supabase Free trên Nhập kho & In tem** · Gác `enabled` theo tab đang mở ở `PalletLabels.tsx`, chuyển `refetchInterval: 60_000` sang `pollUnlessRealtime`, không mount `useInboundOrder` riêng cho từng tab ghim trong `PinnedInboundBtn` (chỉ đọc nhẹ danh sách hoặc trạng thái tóm tắt), và bỏ tải đôi ở `InboundReceipt.tsx` / `InboundDetail.tsx` / `Shell.tsx` → dự kiến giảm > 60% request nền và egress hàng ngày · **Công sức:** S · **Vị trí:** [PalletLabels.tsx](frontend/src/pages/wms/PalletLabels.tsx#L511-L588), [hooks.ts](frontend/src/api/hooks.ts#L1049-L1171), [InboundReceipt.tsx](frontend/src/pages/wms/InboundReceipt.tsx#L83-L85), [InboundDetail.tsx](frontend/src/pages/wms/InboundDetail.tsx#L120), [Shell.tsx](frontend/src/components/layout/Shell.tsx#L72-L82).
5. **Xoá trùng lặp ~170 dòng dựng tem in giữa `PalletLabels.tsx` và `components/shared/palletLabel.tsx`** · Hiện hai bản đã bắt đầu lệch chiều cao footer (`h-[9mm]`) và logic `clean()`; gom về duy nhất `palletLabel.tsx` để sửa khổ tem hay định dạng V1/V2 một lần ăn cả *In tem*, *Dồn/Tách*, *Sổ đóng gói* và *MES* · **Công sức:** S · **Vị trí:** [PalletLabels.tsx](frontend/src/pages/wms/PalletLabels.tsx#L41-L201), [palletLabel.tsx](frontend/src/components/shared/palletLabel.tsx).
6. **Gom phiếu trả về nhiều mã (`return_id`) thành phiếu nhóm có tab chuyển mã giống Phiếu nhập chung** · Hiện bấm phiếu trả nhiều mã ở trang *Hàng trả về* chỉ mở mã đầu tiên (`first_import`), thủ kho phải quay ra danh sách tìm từng mã còn lại — thừa nhiều bước và dễ quên quét mã sau · **Công sức:** M · **Vị trí:** [Inbound.tsx](frontend/src/pages/wms/Inbound.tsx#L1466-L1474), [InboundReturns.tsx](frontend/src/pages/wms/InboundReturns.tsx#L155), [InboundDetail.tsx](frontend/src/pages/wms/InboundDetail.tsx#L187-L190).
7. **Chuẩn hoá `validate({...})` cho toàn bộ route ghi cũ trong 4 module & sửa tiêu đề cột `"Thùng"` ở `InboundDetail`** · Bắt lỗi input ngay rìa Express trước khi chạm Postgres (giảm 257 baseline `write_route_without_validate` và tránh lỗi 500 oan); đổi tiêu đề cột `"Thùng"` (`InboundDetail.tsx:1073`) sang nhãn động theo ĐVT của mã và cho phép sửa inline `planned_cartons` trên phiếu `FACTORY` thuộc phiếu chung · **Công sức:** S · **Vị trí:** [wms.ts](backend/src/routes/wms.ts#L165-L232), [masterdata.ts](backend/src/routes/masterdata.ts#L118-L139), [InboundDetail.tsx](frontend/src/pages/wms/InboundDetail.tsx#L895-L944), [InboundDetail.tsx](frontend/src/pages/wms/InboundDetail.tsx#L1073).

---

### Xuất kho

1. **Gom 1 guard chuẩn `guardGdoAccess(req, gdo, { allowStatuses, allowInert })` cho toàn bộ Xuất kho & Đối soát**
   - **Lợi ích:** Chấm dứt triệt để lớp lỗi "hai cửa cùng ghi một sổ mà khác luật" (hiện rải 14 chỗ thiếu `categoryAllowed`, 5 chỗ quên chặn `COMPLETED`/`CANCELLED`, 4 chỗ ở `reconcileController` không kiểm kho).
   - **Công sức:** M
   - **Vị trí:** [outboundController.ts](backend/src/controllers/wms/outboundController.ts), [reconcileController.ts](backend/src/controllers/wms/reconcileController.ts)

2. **Chuyển mọi thao tác đổi tồn xuất kho (`deleteScanEntry`, `confirmLoosePickingItem`, `releaseScansForItems`, `outbound_pool_apply`) sang RPC nguyên tử set-based**
   - **Lợi ích:** Triệt tiêu hoàn toàn các lỗi đua hoàn tồn 2 lần (`OUT-03`), đua vượt tồn nhặt lẻ (`OUT-02`), hoàn tồn dở dang khi timeout (`OUT-N3`), mất dấu vết phân bổ nhiều dòng pool (`OUT-05`), đồng thời giảm 10× số round-trip PostgREST khi hủy chuyến lớn.
   - **Công sức:** L
   - **Vị trí:** [20261125e_inventory_status_pool.sql](backend/migrations/20261125e_inventory_status_pool.sql), [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L455-L495), [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L6998-L7160)

3. **Tách rõ nghĩa cột/trạng thái nhặt lẻ chưa xác nhận và dùng 1 helper kiểm điều kiện hoàn thành / gộp / gỡ bắt đầu**
   - **Lợi ích:** Hiện `cartons_scanned` cộng cả nhặt lẻ chưa xác nhận, khiến `patchGDO` cho hoàn thành khi chưa trừ tồn (`OUT-01`), `keepIssuesForGroups` cộng đôi (`OUT-08`), và `unstartGDO` bị nhầm lẫn (`OUT-04`). Một helper chung tính `{ committed, unconfirmedLoose }` sẽ làm sạch toàn bộ 4 luồng.
   - **Công sức:** M
   - **Vị trí:** [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L515-L580), [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L2850-L2876), [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L3489-L3544)

4. **Hợp nhất nguồn sự thật cho đơn vị đo thập phân (`KG`/`L`) giữa FE, BE và SQL**
   - **Lợi ích:** Sửa đồng bộ `OUT-07` và `OUT-12(c)`: không mất số lẻ khi nhập tay/dán Excel/quét lẻ/đối soát SAP, và trang Phiếu cân tính đúng khối lượng cho chuyến NVL/BTP.
   - **Công sức:** M
   - **Vị trí:** [outboundController.ts](backend/src/controllers/wms/outboundController.ts), [outboundReconcile.ts](backend/src/services/outboundReconcile.ts), [20260801_weigh_gate.sql](backend/migrations/20260801_weigh_gate.sql), [Outbound.tsx](frontend/src/pages/wms/Outbound.tsx), [OutboundItemDetail.tsx](frontend/src/pages/wms/OutboundItemDetail.tsx), [GdoScanSheet.tsx](frontend/src/components/wms/GdoScanSheet.tsx)

5. **Gom chính sách 4 rule Bắt đầu & Sửa xe + nhân sự nâng về 1 cặp helper dùng chung**
   - **Lợi ích:** Loại bỏ mâu thuẫn giữa `startGDO` và `updateTransport` (`isInSiteTrip`, sức chứa cửa, danh sách lái nâng), giảm thao tác phải "Gỡ bắt đầu" rồi "Bắt đầu lại" chỉ để đổi tài xế trên chuyến kho phụ.
   - **Công sức:** S
   - **Vị trí:** [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L3120-L3630), [OutboundDetail.tsx](frontend/src/pages/wms/OutboundDetail.tsx#L366-L755)

6. **Kiến trúc chịu tải 10× trên Supabase Free cho Upload lớn & Lịch sử quét**
   - **Lợi ích:** Chuyển `syncTmsPlanFromKhvc` update sang bulk RPC (`UPDATE ... FROM jsonb_to_recordset`), chuyển `flagNoStock` sang 1 câu update theo lô, thêm cột `do_number_norm` có index thay `OR ilike.%DO%`, và giới hạn cửa sổ ngày + `pg_trgm` cho `get_scan_log_facets` / `search_outbound_scan_log` → giữ vững thời gian phản hồi < 3s và tiết kiệm Disk IO/egress Supabase Free.
   - **Công sức:** L
   - **Vị trí:** [tmsPlanSync.ts](backend/src/services/tmsPlanSync.ts), [dateRulePolicy.ts](backend/src/services/dateRulePolicy.ts), [outboundReconcile.ts](backend/src/services/outboundReconcile.ts), [20260724_scanlog_facets_category_scope.sql](backend/migrations/20260724_scanlog_facets_category_scope.sql), [20260810b_scanlog_search_perf.sql](backend/migrations/20260810b_scanlog_search_perf.sql)

7. **Bổ sung endpoint bulk lưu hàng không tem (`POST /outbound/:id/items/manual-complete-bulk`)**
   - **Lợi ích:** Thay vì FE bắn 30 request song song (`bulkManualSave`) dễ gây nghẽn khe PostgREST và lỗi nửa chừng, 1 request duy nhất xử lý gọn trong 1 lượt kiểm tra, báo lỗi chính xác từng mã thiếu tồn.
   - **Công sức:** S
   - **Vị trí:** [OutboundDetail.tsx](frontend/src/pages/wms/OutboundDetail.tsx#L1727-L1742), [outboundController.ts](backend/src/controllers/wms/outboundController.ts#L7650)

8. **Tách `outboundController.ts` (7.931 dòng) theo 5 nhóm nghiệp vụ rõ ràng**
   - **Lợi ích:** File gần 8.000 dòng là nguyên nhân trực tiếp khiến luật mới sửa ở 1 cửa (như C133, `isInSiteTrip`, `date_rule_policy`, `categoryAllowed`) liên tục bị bỏ sót ở các cửa khác trong cùng file. Tách thành `outboundCrud`, `outboundLifecycle` (assign/start/transport/complete/uncomplete), `outboundScan` (scan/loose/manual), `outboundPlan` (upload/replan/merge/dateRules), và `outboundScanLog`.
   - **Công sức:** M
   - **Vị trí:** [outboundController.ts](backend/src/controllers/wms/outboundController.ts)

---

### Tồn kho · Kiểm kê · Dồn/Tách · Fill

### ST-C01 · Gom 1 helper phạm vi Kho + Loại kho duy nhất cho toàn bộ backend (`resolveAccessScope`)
- **Lợi ích:** Chặn tận gốc lớp lỗi lặp "empty `warehouse_ids = []` thành quyền toàn quốc" và "quên cắt `allowed_categories`" đang xuất hiện ở 8 controller khác nhau (`inventory`, `palletOps`, `cycleCount`, `autoFill`, `zone`, `slotting`, `warehouseMap`, `trace`).
- **Công sức:** M
- **Vị trí:** [categoryScope.ts](backend/src/utils/categoryScope.ts) và 8 controller trong phạm vi ST.

### ST-C02 · Tách sổ di chuyển pallet khỏi `StocktakeLog` (hoặc thêm cờ `is_stocktake` + bảng tóm tắt `material_last_stocktake`)
- **Lợi ích:** Giữ đúng ranh giới nghiệp vụ "di chuyển ≠ kiểm kê" cho Luân phiên ABC và Lịch sử kiểm, đồng thời loại bỏ câu `GROUP BY` quét 5 triệu dòng `StocktakeLog` ở `cycle_count_info` (tốc độ từ nhiều giây xuống < 20 ms).
- **Công sức:** M
- **Vị trí:** [palletMoveLog.ts](backend/src/services/palletMoveLog.ts), [20260806c_cycle_count.sql](backend/migrations/20260806c_cycle_count.sql), [20260728_stocktake_paged_rpc.sql](backend/migrations/20260728_stocktake_paged_rpc.sql).

### ST-C03 · Hợp nhất luồng kiểm kê → điều chỉnh tồn & hiển thị phần hàng chặn MES (`inventory_block`) trên màn Kiểm kê
- **Lợi ích:** Giảm thao tác thừa và sai lệch số liệu: (1) ở kho chế biến, thủ kho kiểm kê hiện chỉ thấy `cartons_remaining` (không thấy phần `inventory_block` đang nằm vật lý trên pallet) nên dễ báo thừa giả; (2) sau khi điều chỉnh tồn (`adjustInventory`), tự cho tuỳ chọn gỡ cờ lệch kiểm kê (`stocktake_flagged`) kèm lý do (thay vì `unflagEntry` xoá trắng không dấu vết làm méo KPI chính xác); (3) Luân phiên ABC cho lọc thẳng theo `material_ids` trên Tổng hợp KK thay vì nhồi tối đa 500 `location_ids` (gây kiểm thừa toàn bộ mã khác đứng chung ô).
- **Công sức:** M
- **Vị trí:** [Stocktake.tsx](frontend/src/pages/wms/Stocktake.tsx), [StocktakeCycle.tsx](frontend/src/pages/wms/StocktakeCycle.tsx), [StocktakeDashboard.tsx](frontend/src/pages/wms/StocktakeDashboard.tsx), [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L1608-L1616).

### ST-C04 · Thống nhất cơ chế "Chuyển vị trí nhóm pallet đã dồn" & cảnh báo khi đổi cờ/xóa Khu vực, Vị trí
- **Lợi ích:** Tránh gãy tính chất vật lý ngoài kho: khi chuyển vị trí pallet cha (qua `bulkTransferLocation` hay `stocktakeEntry`), tự hỏi/kéo theo các pallet con đang dồn (`parent_pallet_code = cha`) hoặc buộc gỡ nhóm trước; khi tắt `is_pick_face` / hạ `max_pallets` dưới `used_slots` / tắt khu vực, cảnh báo ngay các lệnh `FillTask` hoặc tồn đang nằm tại đó; cải thiện thông báo xoá khu vực (`zoneController.deleteZone` đang đếm cả vị trí đã xoá mềm nên không bao giờ xoá được khu).
- **Công sức:** M
- **Vị trí:** [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L1035-L1142), [locationController.ts](backend/src/controllers/masterdata/locationController.ts#L715-L750), [zoneController.ts](backend/src/controllers/wms/zoneController.ts#L216-L225).

### ST-C05 · Ghi dấu vết đầy đủ vào `pallet_ledger` cho các thao tác sửa hàng loạt (`QA`, `Đổi mã`, `Sửa NSX`, `Sửa NCC`)
- **Lợi ích:** Sổ pallet (MB51) hiện mù hoàn toàn trước 4 thao tác ảnh hưởng trực tiếp tới khả năng xuất và hạn sử dụng của lô sữa; thêm 1 bảng sự kiện gọn (hoặc mở rộng `InventoryAdjustmentLog` với `delta = 0` và `event_type`) giúp QA/thủ kho truy ngược ngay ai đã mở khoá QA hoặc sửa NSX một pallet.
- **Công sức:** M
- **Vị trí:** [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L963-L1010), [inventoryController.ts](backend/src/controllers/wms/inventoryController.ts#L1618-L1642), [20261125h_mes_block_stock.sql](backend/migrations/20261125h_mes_block_stock.sql#L632-L760).

### ST-C06 · Bỏ tính toán thừa giữa SQL `fill_demand` và TS `withLotCheck`, chuẩn hoá cấu trúc lệnh Fill theo `(mã × mức %Date)`
- **Lợi ích:** `fill_demand` đang tốn phần lớn thời gian DB để dựng `cand0`/`cand`/`suggestions` rồi `withLotCheck` vứt sạch để tính lại bằng `rotation.ts` — bỏ CTE gợi ý dư trong SQL giúp cắt ~40–50% chi phí DB mỗi lần mở Fill và chạy `autoFill`; đồng thời giải quyết dứt điểm bài toán 2 khách đòi 2 mức `%Date` khác nhau trong cùng ngày.
- **Công sức:** L
- **Vị trí:** [20260916a_fill_demand_excluded_quiet.sql](backend/migrations/20260916a_fill_demand_excluded_quiet.sql#L130-L210), [fillController.ts](backend/src/controllers/wms/fillController.ts#L236-L308).

### ST-C07 · Khai mở UI sửa `serve_categories` cho Cửa xuất và tinh chỉnh UX Slotting / WarehouseMap
- **Lợi ích:** Người quản trị kho có thể nhìn và chỉnh trực tiếp loại hàng phục vụ của từng Cửa xuất trên Sơ đồ kho; sửa chip lọc `"Xong"` trên `SlottingPlanDetail.tsx` (hiện đếm `DONE + GONE` nhưng bấm vào chỉ lọc `DONE`), sửa link chết `"khai ở tab Cài đặt"` ở `Slotting.tsx:274`, và hiển thị đúng `"không giới hạn"` cho ô `max_pallets = 0` trên Sơ đồ 2D/3D thay vì `"sức chứa 1"`.
- **Công sức:** S
- **Vị trí:** [WarehouseMap.tsx](frontend/src/pages/wms/WarehouseMap.tsx#L975), [SlottingPlanDetail.tsx](frontend/src/pages/wms/SlottingPlanDetail.tsx#L165-L170), [Slotting.tsx](frontend/src/pages/wms/Slotting.tsx#L274).

---

### SAP · Điều vận · Kế hoạch xuất

1. **Tách payload lớn của Điều vận khỏi trần 4,5 MB Vercel và giảm áp lực PostgREST 10 khe khi tăng quy mô 10×**
   - *Lợi ích:* Hiện tại `getPlan`, `reoptimizePlan`, `refreshPool`, `holdOds`, `unholdOds`, `outsideOds`, `reopenPlan`, `moveTripsDate` đều trả trọn `readPlan(plan.id)` (~3,9 MB ở 709 xe / 2.457 OD), còn `getPlanReview` trả trọn mọi OD không phân trang (~4–5 MB ở 5.000 OD) và mỗi đợt ZSD02 làm hàng chục bàn đang mở đồng loạt bắn `planSync` (mỗi lần ~40–50 câu PostgREST). Áp dụng kiểu phản hồi `delta` (đã làm tốt cho `moveOds`) cho mọi cửa ghi, phân trang/lọc server cho `getPlanReview` và gom `planSync` vào 1–2 RPC SQL sẽ tránh vỡ 4,5 MB và tránh nghẽn 10 khe PostgREST.
   - *Công sức:* L · *Vị trí:* [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L651-L663), [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L2098-L2154), [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L3949-L4031)

2. **Chuẩn hoá một nguồn sự thật duy nhất cho liên kết `khvc_lines ↔ GroupDeliveryOrder` và loại bỏ cột chết `khvc_lines.gdo_id`**
   - *Lợi ích:* Đã 2 lần gây lỗi nghiêm trọng (`20261003j` cho `dispatch_decisions` và SAP-01 ở 4 hàm SQL `20261024c`/`20261003d`) vì tồn tại cột `khvc_lines.gdo_id` nhưng không ai ghi. Nên bỏ cột chết (hoặc tạo view/hàm SQL duy nhất `v_khvc_active_gdo` join theo `group_code` + chỉ mục `(group_code, status)`) và cấm join `k.gdo_id` trong `09-static-gate.mjs`.
   - *Công sức:* M · *Vị trí:* [20261024c_zsd02_so_scope.sql](backend/migrations/20261024c_zsd02_so_scope.sql#L76-L119), [20261003d_dispatch_od_rails.sql](backend/migrations/20261003d_dispatch_od_rails.sql#L75)

3. **Tách `dispatchController.ts` (4.132 dòng) theo miền con và gom các cửa ghi trùng lặp thành helper dùng chung**
   - *Lợi ích:* File 4.132 dòng khiến sửa 1 cửa dễ quên cửa anh em (bằng chứng: `holdOds` có `syncPlanStatus` + log nhưng `outsideOds` quên; `planSync` truyền `ownGcs` nhưng `tripGuards` quên; `confirmPlan`/`settleTrip`/`discardPlan` tự tính `saved` khác nhau). Tách thành `dispatchPlan.ts`, `dispatchBoardOps.ts`, `dispatchCommit.ts`, `dispatchMarks.ts`, `dispatchKhvcOps.ts` và gom chung helper `markOdsAndCleanTrips` (cho `hold` & `outside`), `planOwnedSavedGcs`, `leaseMultiplePlans`.
   - *Công sức:* M · *Vị trí:* [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L1-L4131)

4. **Phân trang server cho `GET /tms/dispatch/plans` và bỏ trần cứng `.limit(200)` / `.limit(1000)`**
   - *Lợi ích:* Hiện `listPlans:915` cắt cứng 200 kế hoạch (với 10 kho × 2 mảng/ngày chỉ xem được 10 ngày là mất lịch sử mà không cảnh báo), `dispatch_od_hidden` cắt cứng 1.000 dòng (`getPlan:1041`, `refreshPool:2197`). Phân trang server + trả `total` giúp quản lý tra cứu cả quý không bị mất bản ghi âm thầm.
   - *Công sức:* S · *Vị trí:* [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L912-L934), [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L1041)

5. **Bọc `validate()` cho toàn bộ [routes/external.ts](backend/src/routes/external.ts#L13-L38) và các route khách hàng còn thiếu trong [routes/masterdata.ts](backend/src/routes/masterdata.ts#L51-L76)**
   - *Lợi ích:* Chặn ngay đầu vào ngày/UUID/số sai dạng thành 400 thống nhất thay vì nổ 500 `RangeError` hoặc `22P02` ở controller; đồng thời bỏ hẳn việc người dùng gửi lọt trường hệ thống (`source`, `sync_status`).
   - *Công sức:* S · *Vị trí:* [routes/external.ts](backend/src/routes/external.ts#L13-L38), [routes/masterdata.ts](backend/src/routes/masterdata.ts#L51-L76)

6. **Thêm khoá theo plant khi nạp ZSD02 và xử lý không tốn `runDispatch` thừa lúc `createPlan`**
   - *Lợi ích:* (a) Hai nhân viên nạp ZSD02 cùng plant đồng thời hiện không có khoá → có thể đan xen `upsert` và `OBSOLETE`. Thêm advisory/lease nhẹ theo plant tránh xung đột. (b) Ở `createPlan:880`, mọi OD đều vào khung chờ (0 xe được lưu), nhưng server vẫn tải `engineGeo` + `loadRefs` + `loadShareActual` và chạy toàn bộ `runDispatch` chỉ để lọc `unplannedReal` (mã thiếu tải/không đo được) — tốn 3–8 giây và nhiều truy vấn PostgREST vô ích mỗi lần điều vận bấm "Xem đơn". Chỉ cần hàm kiểm tra thuần `findUnloadableOds` ở bước Xem đơn; chỉ chạy `runDispatch` khi bấm Ghép xe.
   - *Công sức:* M · *Vị trí:* [zsd02Controller.ts](backend/src/controllers/external/zsd02Controller.ts#L88-L382), [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L853-L885)

7. **Gom luật "Đổi số / Gỡ DO đã vào Kế hoạch xuất" thành 1 luồng thống nhất, giảm thao tác dư thừa khi điều vận xử lý SAP đổi đơn**
   - *Lợi ích:* Hiện tại khi xe đã chốt có DO bị SAP tách/bỏ, điều vận phải nhảy giữa Cần xử lý (`khvc/renumber`, `khvc/remove`) và Bàn ghép xe (`edit` → `reopen` → `resync-od` → Lưu) với hai cơ chế đồng bộ khác nhau (dễ gây lệch như SAP-08). Nên cho `khvc/renumber` / `khvc/remove` cập nhật trọn vẹn cả bàn lẫn Xuất kho trong cùng chuẩn, và khi ở chế độ Sửa mà kéo hết đơn khỏi xe đã chốt, hiển thị rõ xe ở trạng thái "Chờ xoá khi Lưu" thay vì `holdOds` lật sớm `plan.status` thành `CONFIRMED`.
   - *Công sức:* M · *Vị trí:* [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L3229-L3239), [dispatchController.ts](backend/src/controllers/tms/dispatchController.ts#L3762-L3895)

8. **Ngừng chạy `reconcileFromSap` đồng bộ trên đường request nạp file ZSD02 lớn & bổ sung chia lô `parseDispatchVehicles`**
   - *Lợi ích:* Với file ZSD02 10.000 dòng có 1.500 DO đổi SL, chạy `reconcileFromSap` tuần tự + `replanKhvcGroups` 150 xe nối tiếp trong cùng HTTP request rất sát ngưỡng timeout Vercel. Chuyển bước đối chiếu sang RPC lô (hoặc gom theo lô 300 OD) và chia lô 300 ở `parseDispatchVehicles:91` (khi payload có >300 UUID qua nhiều Loại kho) giúp nạp file lớn ổn định <15 giây.
   - *Công sức:* M · *Vị trí:* [outboundReconcile.ts](backend/src/services/outboundReconcile.ts#L37-L95), [customerController.ts](backend/src/controllers/masterdata/customerController.ts#L90-L96)

---

### TMS · Cổng · Cước

1. **Chống ghi đè âm thầm cấu hình riêng theo thứ trong hộp "Sửa cả cụm khung giờ"** · Lợi ích: Hiện kho chỉnh riêng CN = 2 xe, T2–T7 = 4 xe, nhưng lần sau mở "Sửa cả cụm" hộp thoại chỉ lấy số của thứ nhỏ nhất (CN = 2) rồi đè sạch T2–T7 xuống 2 xe không cảnh báo — cảnh báo khi cụm có khác biệt theo thứ (hoặc cho sửa bảng thứ × giờ) giúp tránh mất 50% năng lực kho chỉ sau 1 cú bấm · Công sức: **S** · Vị trí: [TMSSettings.tsx](frontend/src/pages/tms/TMSSettings.tsx#L165-L174).

2. **Đưa nút "Tính lại cước" và "Xuất Excel bảng cước" lên giao diện `Freight.tsx`** · Lợi ích: Backend đã có `POST /tms/freight/recompute` và quyền `freight.export` đã cấp cho chức danh nhưng màn hình chưa có nút — người vận hành nạp bảng cước mới không phải nhờ kỹ thuật gọi API tay để cập nhật cước chuyến và xuất đối chiếu được ngay · Công sức: **S** · Vị trí: [Freight.tsx](frontend/src/pages/tms/Freight.tsx#L409-L419), [tms.ts](backend/src/routes/tms.ts#L77).

3. **Gom 6 bản `scopeWhIds` rải rác về một helper `utils/tmsScope.ts` dùng chung** · Lợi ích: Xoá triệt để lớp lỗi lặp nhiều nhất ở nhóm TMS (chỗ quên `is_superadmin` như `freightController`/`slotTemplateController`/`gateRegistrationController`, chỗ cho `ncc_id` thành toàn quyền như `orderController`, chỗ kiểm ngược mảng rỗng) · Công sức: **M** · Vị trí: [orderController.ts](backend/src/controllers/tms/orderController.ts#L86-L125), [freightController.ts](backend/src/controllers/tms/freightController.ts#L41-L56), [gateRegistrationController.ts](backend/src/controllers/tms/gateRegistrationController.ts#L19-L39).

4. **Trả thẳng DÒNG từ RPC `tms_orders_page` và `gate_leaves_page` thay vì trả `ids` rồi nạp lại** · Lợi ích: Giảm một nửa số lượt gọi vào 10 khe PostgREST giờ cao điểm, giảm độ trễ và tránh vỡ khi quy mô tăng 10× (đúng chuẩn `tms_vehicles_page` trong CLAUDE.md) · Công sức: **M** · Vị trí: [orderController.ts](backend/src/controllers/tms/orderController.ts#L356-L370), [gateRegistrationController.ts](backend/src/controllers/tms/gateRegistrationController.ts#L175-L188), [20260803e_tms_multi_category.sql](backend/migrations/20260803e_tms_multi_category.sql#L16-L163), [20260728_gate_tree_lazy_rpc.sql](backend/migrations/20260728_gate_tree_lazy_rpc.sql#L77-L145).

5. **Phân trang server cho `listOrders(TRANSFER)`, `listSurcharges`, `listAllocations` và bắt lỗi 416 ở `listTariffs`** · Lợi ích: Lệnh chuyển kho tích luỹ vô hạn và bảng phụ phí/phân tuyến đang `.limit(1000)` cứng hoặc kéo toàn bộ → sẽ cắt âm thầm / vượt 4,5 MB Vercel khi quy mô tăng 10×; `listTariffs` vượt số trang cần trả trang rỗng thay vì lỗi · Công sức: **M** · Vị trí: [orderController.ts](backend/src/controllers/tms/orderController.ts#L137-L234), [freightController.ts](backend/src/controllers/tms/freightController.ts#L150-L155), [freightController.ts](backend/src/controllers/tms/freightController.ts#L412), [freightController.ts](backend/src/controllers/tms/freightController.ts#L485).

6. **Khoá cứng `VehicleType.code` ở API sửa và bổ sung key realtime thiếu** · Lợi ích: Ngăn đổi mã loại xe cha qua API (lệch dữ liệu snapshot `TmsOrder.vehicle_type`/`gate_registrations.vehicle_type` dù docs đã chốt mã cố định); thêm `['vehicle-models']` vào `TABLE_QUERY_MAP.VehicleType` và `['tms-slot-apply-info']` vào `SlotTemplate` để tab Mã dòng xe / Sửa khung tự nhảy số không cần F5 · Công sức: **S** · Vị trí: [vehicleTypeController.ts](backend/src/controllers/tms/vehicleTypeController.ts#L102), [realtimeEvents.ts](frontend/src/api/realtimeEvents.ts#L49-L50).

7. **Xác thực đủ 2 chân xe kết hợp trước khi insert + chuẩn hoá biển số & escape wildcard khi tìm kiếm** · Lợi ích: Tránh sinh 1 chân cổng mồ côi khi chân 2 thiếu hướng/lỗi DB; tránh gõ `29E-09404` không ra `29E09404` hoặc gõ `%`/`_` khớp nhầm mọi dòng trong `tms_orders_page`, `tms_orders_summary`, `tms_vehicles_page`; và kiểm số hợp lệ cho `load_capacity` ở `doExit` để không nổ 500 `NaN` · Công sức: **S** · Vị trí: [gateRegistrationController.ts](backend/src/controllers/tms/gateRegistrationController.ts#L448-L469), [gateRegistrationController.ts](backend/src/controllers/tms/gateRegistrationController.ts#L788), [20260803e_tms_multi_category.sql](backend/migrations/20260803e_tms_multi_category.sql#L110-L116).

8. **Tối ưu `tripFlowOf` tránh kéo hàng nghìn dòng `khvc_lines` và lọc `listConsolidatable` khớp đủ luật gom** · Lợi ích: Khi gọi `trip-flow` cho 200 xe (mỗi xe 30 DO = 6.000 dòng `khvc_lines`), đổi sang RPC lấy 1 dòng đại diện mỗi `group_code` giúp giảm ~95% egress; lọc sẵn `plan_dropped`, `booking_category`, `warehouse_type` ở `listConsolidatable` để người dùng không bấm gom rồi mới bị 422 · Công sức: **S** · Vị trí: [tripFlow.ts](backend/src/services/tripFlow.ts#L65), [orderController.ts](backend/src/controllers/tms/orderController.ts#L443-L459).

---

### Sản xuất (MES) · Sổ đóng gói

1. **Gom toàn bộ quy đổi `KG ↔ L` về một helper dùng chung BE/FE (mirror `mes_to_liters`)** · Chặn tận gốc lỗi trộn KG/L như MES-01 và MES-07 mỗi khi thêm màn hình nạp/báo cáo bồn mới · Công sức: **S** · [productionController.ts](backend/src/controllers/wms/productionController.ts#L1751-L1765), [BatchFlow.tsx](frontend/src/components/wms/production/BatchFlow.tsx#L176-L278), [BatchFormSheet.tsx](frontend/src/components/wms/production/BatchFormSheet.tsx#L329-L335).
2. **Bổ sung ô chọn/đổi bồn ngay trong `RunEditSheet` (Sổ đóng gói)** · Hiện BE (`packingController.ts:760,833`) đã hỗ trợ gắn bồn khi sửa trang sổ và chính câu lỗi cũng bảo người dùng "gắn bồn (Sửa trang sổ) rồi mới khai lượng rút", nhưng UI không có ô chọn bồn ⇒ trang lỡ mở quên chọn bồn bị kẹt không khai bù lượng rút được · Công sức: **S** · [Packing.tsx](frontend/src/pages/wms/Packing.tsx#L1412-L1537).
3. **Chuyển `aggRuns` sang RPC `packing_runs_agg` và gộp `openLog`/`closeRun` dưới khoá `packing_runs`** · Giảm từ ~20–50 request PostgREST xuống 1 request mỗi lần mở danh sách Sổ đóng gói (tiết kiệm đáng kể egress & khe kết nối Supabase Free), đồng thời loại bỏ hoàn toàn đua pallet/tổng sản lượng · Công sức: **M** · [packingController.ts](backend/src/controllers/wms/packingController.ts#L462-L748).
4. **Hàm đồng bộ QA mẻ `mes_batch_sync_qa` duy nhất trong DB** · Thay kiểu ghi đè scalar `production_batch.qa_status` bằng tổng hợp chuẩn `REJECTED > HOLD > RELEASED` từ `tank_lot`, giúp trang mẻ, danh sách mẻ, báo cáo chu kỳ và sơ đồ bồn luôn nhất quán trên mẻ nhiều bồn / nhiều chặng · Công sức: **S–M** · [20261202a_mes_work_on_batch.sql](backend/migrations/20261202a_mes_work_on_batch.sql#L343-L366).
5. **Xác nhận 2 bước khi "Rót xong" có phần dư xả bỏ lớn** · Xả bỏ là thao tác KHÔNG gỡ được (luật đã chốt); hiện tick nhầm "Rót xong" trên `TankDrawSheet` / `CloseRunSheet` sẽ xả vĩnh viễn hàng nghìn lít chỉ bằng 1 cú bấm. Bắt hộp xác nhận rõ số lít sắp xả (vd khi phần dư > 0) giúp chống thao tác nhầm · Công sức: **S** · [TankOps.tsx](frontend/src/components/wms/production/TankOps.tsx#L133-L181), [Packing.tsx](frontend/src/pages/wms/Packing.tsx#L1328-L1409).
6. **Chuyển `tanksNotDrawable` thành 1 RPC đọc theo mẻ còn sống (không quét `status = 'OPEN'` lịch sử)** · Tránh vỡ khi quy mô tăng 10× (hàng chục nghìn mẻ `OPEN` lịch sử vượt trần 1.000 dòng PostgREST) và giảm từ 4 round-trip xuống 1 round-trip mỗi lần mở form Sổ đóng gói · Công sức: **M** · [productionController.ts](backend/src/controllers/wms/productionController.ts#L2247-L2285).
7. **Keyset pagination cho `mes_consumption_raw` + gom logic `exportExcel` ở `ProductionBatches` sang `fetchAllPages`** · Ở quy mô 5 triệu dòng nhật ký, `OFFSET` + `MATERIALIZED` CTE trong `mes_consumption_raw` sẽ chậm dần tới quá 60s Vercel khi xuất nhiều trang; đồng thời nút Xuất Excel của `ProductionBatches` hiện chỉ xuất 1 trang đang xem · Công sức: **M** · [20261201c_mes_month_period.sql](backend/migrations/20261201c_mes_month_period.sql#L661-L748), [ProductionBatches.tsx](frontend/src/pages/wms/ProductionBatches.tsx#L88-L98).
8. **Chuyển bộ kiểm "bồn đang dùng / ghim quy trình" vào `mes_tank_update` và gộp cùng `tank_type`** · Đảm bảo tính nguyên tử khi sửa bồn, bảo vệ vẹn toàn quy trình bồn và các mẻ đang mở đã chọn bồn chặng sau · Công sức: **S** · [productionController.ts](backend/src/controllers/wms/productionController.ts#L1538-L1570).

---

## 5. Ca kiểm đề xuất (Gemini, kèm ước lượng MB)

> Ca "Dữ liệu lớn" chạy bằng DB giả trên máy (`backend/tests/helpers/fakeDb.ts` mô phỏng trần 1.000 dòng và 300 id) trước khi chạm staging. Ca ước trên 20 MB phải hỏi trước.

### Nhập kho

*(Chỉ liệt kê các ca CHƯA được phủ bởi `scripts/qa/*` và `backend/tests/*` hiện có.)*

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm (1–4) | Ước lượng MB / dòng ghi nếu chạm DB | File nên đặt test |
|---|---|---|---|---|---|
| **IN-T01** | Thủ kho chỉ có `delete_pallet`/`edit_pallet` gửi `PATCH`/`DELETE /entries/:entryId` không truyền `employee_id` hoặc giả mạo `employee_id = creatorId` trên pallet người khác / quá 2 ngày → **`403 FORBIDDEN`**; superadmin không khai `force_*` trong `module_permissions` → **`200`** | Phân quyền & cửa sổ sửa | 2 (mock `fakeDb`) + 4 (gói 48) | < 0,1 MB · 3 dòng | `backend/tests/unit/inboundPalletPerm.test.ts` · `scripts/qa/48-location-inbound-edits.mjs` |
| **IN-T02** | Tài khoản `ASSIGNED` với `warehouse_ids = []` gọi `GET /inbound-orders`, `/summary`, `/facets`, `/pallet-prints` → trả mảng rỗng `200` (không lọt kho khác, không `500 PGRST100`); tài khoản chỉ có loại `FG01` truyền `?material_category=RM01` hoặc ghi vào phiếu `RM01` cùng kho hoặc gọi `check-scan` sang kho khác hoặc gọi `/recalls/:id/breakdown` → rỗng / `403` | Scope kho & loại hàng (C35 + IDOR) | 4 (gói 41) | ~0,3 MB · 4 dòng | `scripts/qa/41-idor-scope.mjs` |
| **IN-T03** | Vai thật chỉ có `inbound.create` xin `/uploads/sign` và nạp `GET /inbound-plan`; vai chỉ có `pallet_print.generate` chọn mã hàng & gọi `POST /pallet-prints` với `mode=REPRINT` → `403` (và `GENERATE` → `200`); vai chỉ có `tms_plan.edit` sửa đơn INBOUND (xoá + thêm dòng qua `bulk-for-order`) → `200` không mất dòng cũ | Cross-module RBAC (C115) | 2 (unit `materialLookupPerms`) + 4 (gói 50/52) | ~0,2 MB · 5 dòng | `backend/tests/unit/materialLookupPerms.test.ts` · `scripts/qa/50-tms-catalog-booking.mjs` · `scripts/qa/52-wms-ops.mjs` |
| **IN-T04** | **Dữ liệu lớn (sinh trong bộ nhớ):** Kho có **1.500 phiếu nhập trong cùng 1 ngày** (30 chứng từ × 50 mã) với fake PostgREST cắt cứng 1.000 dòng/trang → tạo phiếu thứ 1.501 cấp đúng số `1501`, không vòng lặp `23505` / `409 DUPLICATE` | PostgREST cap 1.000 dòng | 2 (unit không cần DB) | 0 MB · 0 dòng | `backend/tests/unit/inboundSeqScale.test.ts` |
| **IN-T05** | **Dữ liệu lớn (sinh trong bộ nhớ):** 1 phiếu nhập chứa **3.000 pallet** (giả lập PostgREST 1.000 dòng/trang) → `getOrder` và `attachCount` trả đủ 3.000 pallet & tổng chính xác; xoá hàng loạt **1.200 pallet** (`removeEntries`) chia lô 300 id, không vượt độ dài URL | PostgREST cap 1.000 + `.in()` trần 300 id | 2 (unit không cần DB) | 0 MB · 0 dòng | `backend/tests/unit/inboundLargeOrder.test.ts` |
| **IN-T06** | **Dữ liệu lớn (sinh trong bộ nhớ):** File Excel Kế hoạch nhập **10.000 dòng / 4.000 nhóm** và file Upload Mã hàng **5.000 dòng** (có ô gộp, mã đo `KG` đổi `Base Unit = BAO`, trùng mã trong file) → kiểm tra số lượt gọi DB bị chặn bởi batch 500/300, không N+1, chặn `base_unit === entry_unit` qua `declaredEntry` | Vercel 60s + PostgREST ~10 khe + `.in()` 300 | 2 (unit không cần DB) | 0 MB · 0 dòng | `backend/tests/unit/materialUpload.test.ts` · `backend/tests/unit/inboundPlanBulkScale.test.ts` |
| **IN-T07** | Kho bật `inbound_over_plan = 'BLOCK'`: (a) `updateEntry` tăng SL vượt kế hoạch → `422 OVER_PLAN`; (b) phiếu B góp vào pool no-QR của phiếu A rồi tăng SL → đếm đúng đóng góp từng phiếu; (c) 20 luồng đồng thời quét cùng lúc vào phiếu còn chỗ cho 1 pallet hoặc quét đúng lúc `completeOrder` chạy → tổng không vượt kế hoạch và không chèn vào phiếu đã đóng | Đua ghi đa người (300 người cao điểm) + row-lock | 4 (gói 46 / 63) | ~0,4 MB · ~30 dòng | `scripts/qa/46-scan-rowlock.mjs` · `scripts/qa/63-production.mjs` |
| **IN-T08** | Phiếu `RETURN`: (a) `updateEntry` đổi SL pallet từ 100 → 40 → `inbound_return_scan.qty_base` và `inbound_return_report` cập nhật về 40; (b) mã no-QR lưu `50 kg`, xoá đóng góp rồi lưu lại `50 kg` → `inbound_return_report` là `50 kg` (không thành `100 kg`) | Đồng bộ 2 sổ (`InventoryEntry` ⇄ `inbound_return_scan`) | 4 (gói 62) | ~0,2 MB · 6 dòng | `scripts/qa/62-inbound-return.mjs` |
| **IN-T09** | **Dữ liệu lớn:** In lại / Truy cứu **500 mã pallet V2** (~28 KB danh sách mã) qua endpoint POST lookup; ghi log `POST /pallet-prints` với **1.500 tem** và mã cân/đong có **`qty = 12.5`** → `200` (chia lô 500, cột `numeric`); `DELETE /pallet-prints/batch/:id` quá 30 phút → `404`; phân trang `pallet_prints_page` với batch có 2 mốc `created_at` lệch nhau → không rớt tem | URL limit (414) + Vercel 4,5 MB + kiểu cột DB | 2 (unit) + 4 (gói 52) | ~1,2 MB · ~1.500 dòng (gói 52 chỉ cần mẫu 20 tem; ca 1.500 tem chạy unit tầng 2) | `backend/tests/unit/palletPrintScale.test.ts` · `scripts/qa/52-wms-ops.mjs` |
| **IN-T10** | Gửi `10` vào ô thêm dòng KH nhập (mã `1 thùng = 48 hộp`) → payload gửi `480` kèm `qty_semantics: 'base'`; `PATCH /inbound-plan/:id` gửi `12.5` cho mã có thùng → `422`; tạo dòng mới trên nhóm từng có `TmsOrder CANCELLED` → tạo lệnh `PENDING` mới; `bulkCreatePlanLines` tự huỷ lệnh rỗng → nhả khung giờ (`booked_count = 0`) | Luật BASE unit + khung giờ TMS | 2 (unit) + 4 (gói 50) | ~0,2 MB · 8 dòng | `backend/tests/unit/inboundPlanQty.test.ts` · `scripts/qa/50-tms-catalog-booking.mjs` |
| **IN-T11** | Cổng tĩnh: (a) cấm `req.body.employee_id` làm đầu vào kiểm quyền; (b) cấm `inbound_orders` / `pallet_prints` mutation quên invalidate `*-paged`/`*-summary`; (c) mọi cửa có `excelFromStorage` phải có quyền tương ứng trong `/uploads/sign`; (d) `validateQR` FE phải đi qua `isValidTem`/`normalizeQR` | Chống lỗi lặp chi phí 0 | 3 (`09-static-gate.mjs`) | 0 MB · 0 dòng | `scripts/qa/09-static-gate.mjs` |
| **IN-T12** | **Dữ liệu lớn (cần hỏi trước nếu đo thật trên staging):** Sửa `shelf_life_days` trên mã có **3.000+ pallet tồn / 200.000 pallet toàn kho** và đo `inbound_orders_page` / `pallet_prints_page` trên **sổ 5 triệu dòng** → **cần hỏi trước** nếu sinh dữ liệu trên staging; **cách thu nhỏ rẻ nhất:** chạy `EXPLAIN (ANALYZE, BUFFERS)` trong `BEGIN ... ROLLBACK` trên dữ liệu thật hiện có của staging (0 dòng ghi, < 1 MB egress) rồi ngoại suy chi phí trang đơn × hệ số quy mô | Supabase Free Disk IO + `statement_timeout` 8s + `max_connections` 60 | 4 (chỉ đọc `EXPLAIN`, cần hỏi trước nếu benchmark ghi) | < 1 MB đọc · 0 dòng ghi (nếu dùng `EXPLAIN` + `ROLLBACK`) | `scripts/qa/03-scale.mjs` (hoặc script đo riêng) |

---

### Xuất kho

*(Chỉ đề xuất các ca **chưa được phủ** trong `backend/tests/` và `scripts/qa/` hiện tại; ưu tiên tầng kiểm rẻ nhất.)*

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm | Ước lượng MB / dòng ghi nếu chạm DB | File nên đặt test |
|---|---|---|---|---|---|
| `T-OUT-01` | Chuyến 100 hộp POSM đã quét nhặt lẻ 100 hộp nhưng `loose_confirmed=false` → gọi `PATCH /outbound/:id` (`COMPLETED`) → phải bị chặn `422 LOOSE_UNCONFIRMED`, không đổi trạng thái, không tạo `TmsOrder` | Toàn vẹn tồn kho | Tầng 2 (giả lập DB) + Tầng 4 (1 chuyến) | < 0,05 MB · 4 dòng ghi | `backend/tests/unit/outboundLifecycle.test.ts` + `scripts/qa/52-wms-ops.mjs` |
| `T-OUT-02` | Đua 300 người quét cùng lúc (mô phỏng 20 luồng đồng thời vào 1 pallet còn 50 hộp: 10 xuất thường + 10 nhặt lẻ) → tổng `deducted + reserved ≤ 50`, không bao giờ xảy ra `reserved > remaining` hay `STOCK_CLAMPED`, không lọt pallet vừa bị QA chuyển `HOLD` | ~10 khe PostgREST · max_connections 60 · khóa hàng `FOR UPDATE` | Tầng 4 (staging, 20 request đồng thời — đại diện cho cao điểm 300 người) | ~0,2 MB · ~40 dòng ghi | `scripts/qa/46-scan-rowlock.mjs` |
| `T-OUT-03` | Đua 2 lệnh `DELETE /outbound/scans/:id` đồng thời trên 1 dòng quét 30 hộp → chỉ 1 lệnh trả 200 (hoàn đúng 30), lệnh thứ 2 trả 404, bất biến `remaining ≤ imported` giữ nguyên; gọi `DELETE` trên chuyến `COMPLETED` → 409 | Đua ghi đồng thời · phân quyền `uncomplete` | Tầng 4 (staging) | < 0,05 MB · 3 dòng ghi | `scripts/qa/46-scan-rowlock.mjs` |
| `T-OUT-04` | Gọi `unstart`, `manual-complete (cartons=0)`, `manual-loose`, `confirm-loose`, `transport`, `patch delivery_date`, `assign` trên chuyến `COMPLETED` (và chuyến `QTY` đang `IN_PROGRESS` đã trừ pool) → tất cả bị chặn `409`, không đổi trạng thái hay tồn | Máy trạng thái chuyến & bất biến tồn | Tầng 2 (unit) + Tầng 4 (1 chuyến QR + 1 chuyến QTY) | < 0,1 MB · 10 dòng ghi | `backend/tests/unit/outboundLifecycle.test.ts` + `scripts/qa/52-wms-ops.mjs` |
| `T-OUT-05` | `outbound_pool_apply` trừ 60 hộp xuyên qua 2 dòng tồn pool (30 + 30) rồi hủy/giảm về 0 → ghi 2 dòng `OutboundScanEntry` (mỗi dòng 30, có `scanned_by`), hoàn lại đúng 30 vào mỗi dòng (không dồn 60 vào dòng 1, không hoàn vào dòng QA giữ) | Bất biến tồn đa dòng pool | Tầng 4 (staging) | < 0,05 MB · 6 dòng ghi | `scripts/qa/64-pool-door.mjs` |
| `T-OUT-06` | Ma trận IDOR kho & ngành hàng trên toàn bộ 21 endpoint (`reconcileController`, `lookupPalletGdos`, `getOutboundShortages`, `getInventoryByMaterial`, và 14 endpoint xuất thiếu `categoryAllowed`) với user giới hạn Kho A / Ngành `KHO_LANH` → 100% trả `403` hoặc lọc đúng phạm vi | Phân quyền kho + ngành hàng | Tầng 3 (cổng tĩnh kiểm mọi route `outbound`/`reconcile` gọi `guardGdoScope`) + Tầng 4 | < 0,1 MB · 2 dòng ghi | `scripts/qa/09-static-gate.mjs` + `scripts/qa/41-idor-scope.mjs` |
| `T-OUT-07` | Đơn vị đo thập phân (`12,5 kg`, `0,5 L`): dán Excel `12.5` vào form Tạo chuyến, quét lẻ `0.5 kg`, lưu `manual-complete` `12.5 kg`, đối soát SAP đổi `12.1 → 12.4 kg`, và tính `gdo_weight_estimates` cho chuyến `KG`/`L` (không rơi vào `items_missing`) → số khớp chính xác 3 chữ số thập phân | Quy đổi đơn vị gốc & đơn vị đo | Tầng 1–2 (unit FE+BE không cần DB) + Tầng 4 (1 chuyến KG) | < 0,05 MB · 4 dòng ghi | `backend/tests/unit/outboundDecimalUnit.test.ts` + `scripts/qa/24-weigh-station.mjs` |
| `T-OUT-08` | `keepIssuesForGroups` / `mergePausedGDO` trên chuyến POSM `mode=ALL` 100 hộp đã nhặt lẻ 60 hộp (chưa confirm) khi kế hoạch mới giữ 100 hoặc giảm còn 80 → phải cho phép gộp (không báo `120 > 100`); giảm xuống 50 → mới chặn | Đếm nhặt lẻ hai cửa | Tầng 2 (unit không cần DB) | 0 MB · 0 dòng | `backend/tests/unit/outboundMergeKeep.test.ts` |
| `T-OUT-09` | Chuyến `SPLIT` (250 thùng `≥ 60%` + 30 thùng `≥ 90%`) quét liên tiếp 260 thùng ở 65% → thùng thứ 251 phải bị chặn `422 DATE_RULE_BELOW` vì nhánh 60% đã đủ 250, còn lại 30 phải đạt 90% | Hạn mức từng nhánh `SPLIT` | Tầng 2 (unit không cần DB) | 0 MB · 0 dòng | `backend/tests/unit/dateRuleSplit.test.ts` |
| `T-OUT-10` | `applyMasterToOpenOrders` trên 1.200 dòng đang có `review: 'NO_STOCK'` khi kho vừa nhập hàng mới đủ chuẩn → gỡ sạch `NO_STOCK` trên cả 1.200 dòng trong ≤ 5 request lô (không 1.200 UPDATE nối tiếp), không reset task dòng không đổi rule | Trần 60s Vercel · số request PostgREST | Tầng 2 (giả lập 1.200 dòng trong bộ nhớ, đếm số call `update`) | 0 MB · 0 dòng | `backend/tests/unit/dateRuleApplyScale.test.ts` |
| `T-OUT-11` | `uncompleteGDO` trên chuyến đã có `inbound_return` → chặn 409; trên chuyến mà cửa xuất cũ đã có xe khác chiếm → không vượt sức chứa 2/1; chuyến hoàn thành qua `patchGDO` rồi nạp lại VL06O → `outboundReconcile` nhận diện `closed=true`, không tự sửa `cartons_ordered` | Toàn vẹn liên module (Trả hàng · Cửa xuất · Đối soát) | Tầng 4 (staging) | < 0,1 MB · 8 dòng ghi | `scripts/qa/62-inbound-return.mjs` + `scripts/qa/56-dock-capacity.mjs` |
| `T-OUT-12` | Phiếu cân `Cân Nhập` ở Kho A và phiếu `Cân Xuất` ở Kho B cùng biển số với chuyến xuất Kho A → `ingestWeighTickets` KHÔNG tự ghép; `PATCH /match` gắn chéo kho → chặn 422; user Kho A gỡ phiếu `warehouse_id=NULL` đang gắn chuyến Kho B → chặn 403 | Cách ly kho & chiều cân | Tầng 4 (staging) | < 0,05 MB · 4 dòng ghi | `scripts/qa/24-weigh-station.mjs` |
| `T-OUT-13` | Lịch sử quét lọc đúng 1 mã hàng (gửi 1 UUID không dấu phẩy) → trả đúng dòng của mã đó; lọc `p_rotation='BAD'` trên 2.500 dòng (12 dòng vi phạm) → `total_count = 12` (không phải 2.500); `searchMode` mở khóa nút Excel và hiện phân trang | Cắt trang PostgREST ~1.000 dòng · egress xuất Excel | Tầng 2 (unit giả lập trang 1.000 dòng) + Tầng 4 (staging) | ~0,5 MB · 0 dòng ghi | `backend/tests/unit/scanLogFilter.test.ts` + `scripts/qa/25-rotation.mjs` |
| `T-OUT-14` | **Dữ liệu lớn — 1 mã hàng 3.000 pallet & kho 200.000 pallet tồn:** giả lập `fetchAllRows` trả đúng 1.000 dòng/trang cho `getInventoryByMaterial`, `getItemInventory`, `manualLooseItem`, `dateRulePolicy` (nhiều kho, 200k pallet tổng, 3k pallet/mã) → không mất dòng sau mốc 1.000, không vượt trần `.in()` 300, thời gian xử lý bộ nhớ < 1s | PostgREST cắt âm thầm 1.000 dòng · `.in()` 300 id · phản hồi 4,5 MB | Tầng 2 (sinh 200.000 dòng in-memory với `fakeDb` cắt đúng 1.000 dòng/trang) | 0 MB · 0 dòng | `backend/tests/unit/outboundScalePagination.test.ts` |
| `T-OUT-15` | **Dữ liệu lớn — Danh sách 5.000 chuyến/ngày & chuyến 400 DO / 1.500 `wms_tasks`:** gọi `outbound_gdos_page`, `outbound_gdos_summary`, `patchGDO`, `unstartGDO`, `fetchGDOFull`, `insertGdoNextCode` → không vỡ URL `.in()`, không đứt `wms_tasks` ở 1.000, không trùng mã `OUT_YYYYMMDD_1001`, payload trang 200 dòng < 1 MB | `.in()` 300 · cắt 1.000 dòng · Vercel 4,5 MB | Tầng 2 (mock 5.000 chuyến + 400 DO + 1.500 task) + đo 1 trang trên staging rồi nhân lên | ~0,3 MB · 0 dòng ghi | `backend/tests/unit/outboundScalePagination.test.ts` |
| `T-OUT-16` | **Dữ liệu lớn — Sổ nhật ký quét 5 triệu dòng:** chạy `EXPLAIN (ANALYZE, BUFFERS)` cho `get_scan_log_facets`, `get_outbound_scan_log`, `search_outbound_scan_log` → không có `Seq Scan` trên toàn bảng `OutboundScanEntry`, thời gian thực thi < 1,5s | Disk IO staging · Vercel 60s | Tầng 4 — **KHÔNG bơm 5 triệu dòng lên staging (cần hỏi trước nếu muốn tạo mẫu > 50.000 dòng)**; thu nhỏ bằng `EXPLAIN` trên bảng hiện có + kiểm tra plan dùng Index Scan | < 0,1 MB · 0 dòng ghi | `scripts/qa/06-readload.mjs` (mục kiểm `EXPLAIN` / ngưỡng thời gian) |
| `T-OUT-17` | **Dữ liệu lớn — Upload Excel 10.000 dòng / 4.000 nhóm (KHVC + VL06O + `outboundReconcile` + `syncTmsPlanFromKhvc`):** kiểm tra cắt lô 300, không `OR ilike.%DO%`, không N+1 nối tiếp, thời gian ngoại suy < 45s và payload trả về < 4,5 MB | Vercel 60s & 4,5 MB · `.in()` 300 · ~10 khe PostgREST | Tầng 2 (10.000 dòng / 4.000 nhóm in-memory, đếm số round-trip ≤ 80) + Tầng 4 thu nhỏ (200 nhóm trên staging rồi nhân 20×; **cần hỏi trước** nếu muốn chạy thẳng 10.000 dòng trên staging vì ghi > 50.000 dòng & > 20 MB egress) | Thu nhỏ: ~2 MB · ~1.000 dòng ghi | `backend/tests/unit/outboundUploadScale.test.ts` + `scripts/qa/03-scale.mjs` |
| `T-OUT-18` | Cổng tĩnh phát hiện: (a) `parseInt` trên trường SL ở `Outbound*.tsx` / `GdoScanSheet.tsx`; (b) gọi `.in(...)` không cắt lô ở `outboundController`/`outboundReconcile`/`tmsPlanSync`; (c) route ghi trong `wms.ts` không gọi `guardGdoScope`; (d) hàm SQL khai `IMMUTABLE` mà thân gọi `now()` | Ngăn tái phạm vĩnh viễn (0 chi phí DB) | Tầng 3 (cổng tĩnh) | 0 MB · 0 dòng | `scripts/qa/09-static-gate.mjs` |

---

### Tồn kho · Kiểm kê · Dồn/Tách · Fill

*(Chỉ liệt kê các ca **chưa được phủ** bởi `backend/tests/` và `scripts/qa/` hiện có; ưu tiên tầng kiểm rẻ nhất.)*

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm (1–4) | Ước lượng MB / dòng ghi nếu chạm DB | File nên đặt test |
|---|---|---|---|---|---|
| **ST-T01** | Giả lập kho **200.000 pallet tồn** (PostgREST mock cắt đúng **1.000 dòng/trang**): gọi `fetchAllRowsParallel` / `planGdoTasks` (`takenRaw` 2.500 việc treo) / `buildPickFaceIdx` (1.500 pallet trên 300 ô lẻ) / `warehouse_type_configs` (1.200 dòng) → nạp đủ 100% dòng, không ghim trùng pallet, không đếm thiếu chỗ | PostgREST cắt ngầm ~1.000 dòng | **(2)** Test đơn vị (không DB) | 0 MB / 0 dòng | `backend/tests/unit/stPaginationCap1000.test.ts` |
| **ST-T02** | Giả lập file Excel **10.000 dòng / 4.000 nhóm** gồm 600 tem V2 (`;`, dài 90 ký tự), 2 kho trùng mã vị trí `A1-01`, và dòng `KG` có `cartons=null, boxes_base=-5` → chia lô ≤ 150–300 id (URL < 10 KB), khớp đúng kho cho `A1-01`, chặn số âm 400, không sinh ghi đè `cartons_reserved` | Trần URL `.in()` ~300 id · Vercel 60s · Logic số âm | **(2)** Test đơn vị (không DB) | 0 MB / 0 dòng | `backend/tests/unit/inventoryUploadScale.test.ts` |
| **ST-T03** | Giả lập `listInventory` lọc `%Date` với `pageSize = 500 / 1000` trên tập **50.000 pallet** (1 mã hàng **3.000 pallet**) → không bắn `.in()` > 300 id, concurrency ≤ 4 (không xả 167+ request cùng lúc vào 10 khe PostgREST), tổng `by_unit` khớp từng đơn vị | URL `.in()` ~300 id · 10 khe PostgREST | **(2)** Test đơn vị (không DB) | 0 MB / 0 dòng | `backend/tests/unit/inventoryPctDateScale.test.ts` |
| **ST-T04** | Giả lập `exportInventory` với **20.000 pallet** (hoặc đo 1 trang 1.000 dòng ≈ 1,3 MB rồi nhân lên) → xuất phân trang theo từng lô ≤ 2 MB/request, tổng payload mỗi phản hồi luôn < 4,5 MB | Trần 4,5 MB Vercel · 60s | **(2)** Test đơn vị + **(4)** đo 1 trang trên staging (~1,5 MB, không cần xuất cả 20k) | ~1,5 MB tải / 0 dòng ghi | `backend/tests/unit/inventoryExportChunk.test.ts` |
| **ST-T05** | Giả lập `dataArchive.archivePart` trên bảng **5 triệu dòng** (mock `archive_delete` ném `57014` timeout sau khi upload Storage thành công, và ca ngân sách còn 2s trước trần 60s) → tự gỡ tệp Storage vừa tạo (0 tệp rác nhân bản), không bắt đầu phần mới khi sát trần 60s, không đóng dấu `last_run_at` khi thất bại | 8s PostgREST timeout · 60s Vercel · 1 GB Storage | **(2)** Test đơn vị (mock `db.rpc` & `db.storage`) | 0 MB / 0 dòng | `backend/tests/unit/dataArchiveResilience.test.ts` |
| **ST-T06** | Giả lập bản đồ lưới **400×400** với 60 điểm ghé nhặt lẻ (`orderByNearest`) và 100 việc `reorderCrossTripPickup` → chạy < 150 ms, bộ nhớ cấp phát không tạo mảng `parent` khi không cần đường đi, và `FILL` có `from_location_id` được ghép dọc đường | CPU / RAM serverless · Vercel 60s | **(2)** Test đơn vị (không DB) | 0 MB / 0 dòng | `backend/tests/unit/warehouseGridLarge400.test.ts` |
| **ST-T07** | Giả lập **5.000 chuyến/ngày** / **8.000 pallet** qua `lot_trace` (`fwd`, `rev`, `codes`) + kiểm `buildJourney` ở múi giờ `Asia/Ho_Chi_Minh` → cờ `truncated = true` khi vượt 5.000 pallet (chặn xuất Excel thiếu), `buildJourney` xếp đúng thứ tự Đóng gói → Nhập → Xuất dù lẫn `timestamptz` và `timestamp` | Trần 5.000 pallet · Múi giờ VN | **(2)** Test đơn vị (`buildJourney` + export guard) + **(4)** QA `39` trên staging | ~0,5 MB / ~15 dòng | `backend/tests/unit/traceJourneyAndTruncate.test.ts` · `scripts/qa/39-trace-investigate.mjs` |
| **ST-T08** | Quét tĩnh cấm các mẫu lỗi lặp mới tìm ra: (a) `warehouse_ids.length > 0` không fail-closed cho `ASSIGNED`; (b) `status IN ('IN_STOCK','PARTIAL','QUARANTINE')` thiếu `'LOOSE_PICKING'` ở cửa đếm sức chứa; (c) `fail(res, ...)` cục bộ không xử lý `57014`; (d) `.update({ ... location_id ... })` trong `undoOp`/`stocktakeEntry` bỏ qua `move_pallets_to_location` | Chống hồi quy mọi lớp lỗi ST | **(3)** Cổng tĩnh ratchet | 0 MB / 0 dòng | `scripts/qa/09-static-gate.mjs` |
| **ST-T09** | Kiểm `splitPallet` & `undoOp(SPLIT)` dưới 5 luồng đua + trạng thái `LOOSE_PICKING` / `QUARANTINE` / tách hết về 0 → bảo toàn tuyệt đối tổng tồn (0 tồn ma, 0 mất tồn), giữ nguyên `LOOSE_PICKING` & `QUARANTINE`, tách hết về 0 thành `EXPORTED`, không lọt IDOR kho/loại khi `mergePallets` | Đua ghi nhiều người · Toàn vẹn số lượng | **(4)** Gói QA staging | ~0,3 MB / ~40 dòng | `scripts/qa/27-pallet-ops.mjs` |
| **ST-T10** | Kiểm `stocktakeEntry` (quét không gửi `warehouse_id` khi mã trùng 2 kho; gửi `new_location_id` khác kho/đầy/ngưng; đếm `0` thùng trên UI; đua với xuất trừ 10 thùng giữa T0–T1) + kiểm `cycle_count_info` sau khi chạy `LOOSE_FEED` / Fill / Merge → không dịch chuyển xuyên kho, đếm `0` gắn cờ lệch, đua T0–T1 trả 409, di chuyển pallet **không** xoá hạn kiểm kê ABC | Đua kiểm kê ⇄ xuất · Ranh giới sổ chuyển ≠ kiểm kê | **(4)** Gói QA staging | ~0,4 MB / ~30 dòng | `scripts/qa/47-inventory-edits.mjs` · `scripts/qa/21-cycle-count.mjs` |
| **ST-T11** | Kiểm Fill ⇄ Việc cần làm ⇄ Nhặt lẻ: (a) `✓ Xong` `LOOSE_FEED` không làm `autoFill` thu hồi nhầm `FillTask`; (b) pallet QA giữ (`X`) bị chặn ở cả đề xuất & `scanFill`; (c) xoá dòng quét nhặt lẻ đã xác nhận của Chuyến A **không** trừ `cartons_reserved` của Chuyến B; (d) `confirmTasks('BOTH')` chỉ dời pallet & ghi `StocktakeLog` đúng 1 lần; (e) 2 đơn đòi 80% và 50% cùng mã trong ngày đều có hàng đúng mức; (f) `fill_task_topup` 4 lần × 10 thùng (< 1 pallet) giữ `required_pallets = 1` | Đồng bộ 3 module · Đua giữ chỗ | **(4)** Gói QA staging | ~0,8 MB / ~80 dòng | `scripts/qa/18-fill-replenish.mjs` · `scripts/qa/57-directed-work.mjs` · `scripts/qa/64-pool-door.mjs` |
| **ST-T12** | Kiểm Vị trí kho, Slotting & Sơ đồ kho: (a) tạo vị trí `shelf='T4'` & `max_pallets=0` → lưu đúng `is_rack=true, level_no=4, max_pallets=0`; (b) `locations_page` & `bulk-flag` không chạm `DOCK_OUT`/`DROP`; (c) `updateLocation(is_active:false)` & `deleteLocation` chặn khi có `QUARANTINE`/`IN_STOCK`; (d) `deleteMapObject` chặn xoá cửa có chuyến đang giữ; (e) `createPlan` chặn `to_location_id` khác kho & `getPlan` giữ đúng thứ tự `pass 0 → pass 1`; (f) `rename_warehouse_type` cập nhật cả `Location.serve_categories` | Tính toàn vẹn danh mục & bản vẽ | **(4)** Gói QA staging | ~0,6 MB / ~60 dòng | `scripts/qa/48-location-inbound-edits.mjs` · `scripts/qa/52-wms-ops.mjs` · `scripts/qa/54-warehouse-map.mjs` |
| **ST-T13** | Kiểm Truy xuất lô bằng **tài khoản phạm vi 1 kho + 1 loại kho (không có `investigate`)**: (a) `trace_suggest` không lộ dữ liệu kho/loại khác và `search=%` không quét toàn bảng; (b) `lot_trace` `rev` cắt đúng `p_categories` và không kéo dòng giao của NPP khác dùng chung pallet; (c) `lot_trace` lọc Ngày SX ≤ 92 ngày trên tem V2 (`;`) & pallet sửa NSX trả đủ kết quả; (d) truy xuất pallet gốc tìm thấy cả tem con tách `.1` ở `lot_trace`, `runInvestigation`, `mes_genealogy`; (e) `GET /trace/investigations/:id` trả 403 với người thiếu `investigate` | Phân quyền phạm vi · Chuỗi thu hồi sản phẩm | **(4)** Gói QA staging | ~0,5 MB / ~40 dòng | `scripts/qa/39-trace-investigate.mjs` |
| **ST-T14** | **Kiểm chịu tải 300 người quét/đọc cùng lúc** (`getBoard` + `getInbox` + `listLoosePickingItems` + `lot_trace` + `cycle_count_info` trên dữ liệu thật ~200k pallet / 5 triệu dòng log) → 0 lỗi 500, độ trễ p95 < 3s, không cạn 10 khe PostgREST | 10 khe PostgREST · `max_connections` 60 · Disk IO staging | **(4)** Gói tải staging — **CẦN HỎI TRƯỚC** (ước lượng **> 30–60 MB tải về**, nguy cơ cạn Disk IO staging). **Cách thu nhỏ rẻ:** chạy `EXPLAIN (ANALYZE, BUFFERS)` chỉ đọc 1 lần cho từng RPC (`directed_board`, `work_inbox`, `cycle_count_info`, `lot_trace`, `material_abc`) (< 0,2 MB) và chạy thử tải nhỏ **20 luồng × 15 giây** (~3–5 MB) rồi ngoại suy | **Cần hỏi trước** (bản đầy đủ ~40 MB; bản thu nhỏ EXPLAIN + 20 luồng ~4 MB / 0 dòng ghi mới) | `scripts/qa/06-readload.mjs` (mở rộng nhánh ST) |

---

### SAP · Điều vận · Kế hoạch xuất

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm | Ước lượng MB / dòng ghi (nếu chạm DB) | File nên đặt test |
|---|---|---|---|---|---|
| **SAP-T1** | DO A đã xuất hoàn thành (`GroupDeliveryOrder.status='COMPLETED'`, `khvc_lines.gdo_id = NULL` đúng dữ liệu thật); nạp ZSD02 xoá A, thêm B + C cùng SO → `ods_shipped_in_app` trả `[A]`, A giữ `ACTIVE`, sinh 2 cạnh `AFTER_POST`, `zsd02_coverage` loại A, `zsd02_cover_gone` giữ A | Rào DB & đồng nhất dữ liệu | 4 | < 0,2 MB / ~15 dòng (không cần hỏi) | `scripts/qa/59-zsd02-source.mjs` (sửa [7d] bỏ gán `gdo_id`) |
| **SAP-T2** | 2 mảng `SALES` và `TRANSFER` cùng kho/ngày đều có xe nháp trùng `group_code`; `SALES` chốt trước → `TRANSFER` bấm Xác nhận / Chốt lẻ / Xoá nháp bị 409 `GROUP_CODE_TAKEN`, `khvc_lines` của `SALES` nguyên vẹn | Toàn vẹn đa mảng / đua ghi | 2 (fakeDb) + 4 | < 0,3 MB / ~20 dòng (không cần hỏi) | `backend/tests/unit/dispatchConfirmOwn.test.ts` · `scripts/qa/61-dispatch.mjs` |
| **SAP-T3** | Xe đã chốt chứa DO `800001` mở khoá sửa; SAP đổi SL/ship-to của `800001`; bấm Lưu mà chưa "Cập nhật theo SAP" → 409 `OD_CHANGED_IN_SAP` (không bị nuốt bởi `IN_PLAN`) | Luật 2 cửa đọc cùng sổ | 2 (fakeDb) + 4 | < 0,2 MB / ~15 dòng | `backend/tests/unit/dispatchGuards.test.ts` · `scripts/qa/61-dispatch.mjs` |
| **SAP-T4** | Chốt 50 xe (200 dòng `erp_outbound_orders` lật `in_khvc = true`) → `erp_od_versions` tăng **0 dòng**; chỉ khi SAP sửa SL mới tăng 1 dòng | Dung lượng DB Free & trigger | 4 | < 0,5 MB / ~250 dòng | `scripts/qa/59-zsd02-source.mjs` |
| **SAP-T5** | User phạm vi kho A gọi `GET /external/khvc`, `/khvc/facets`, `/do-sap/facets`, `/so-lines?plant=B`, `/do-sap/versions?od_number=<DO kho B đã xoá>` → chỉ thấy kho A hoặc 403, không rò tổng/khách/phiên bản kho B | Phạm vi kho (IDOR) | 4 | < 0,2 MB / ~10 dòng | `scripts/qa/41-idor-scope.mjs` |
| **SAP-T6** | Sinh 50.000 dòng `erp_outbound_orders` và 50.000 dòng `khvc_lines` (giả lập PostgREST 1.000 dòng/trang); gọi `doSapFacets`, `khvcFacets`, `listDoSap?in_plan=1&delivery_from=...` → không gọi `fetchAllRowsParallel` kéo bảng, phản hồi ≤ 3 truy vấn DB và < 100 KB; dòng `khvc_lines` `OBSOLETE` trả `in_plan=false` | PostgREST 1.000 dòng, 10 khe, 60s Vercel, 165 MB egress | 2 (mock 1.000 dòng) + 3 | 0 MB (chạy RAM + static gate); nếu đo staging: chỉ chạy `EXPLAIN ANALYZE` RPC (< 0,1 MB) | `backend/tests/unit/externalScale.test.ts` · `scripts/qa/09-static-gate.mjs` |
| **SAP-T7** | Danh mục 3.500 khách hàng (giả lập PostgREST 1.000 dòng/trang): (a) bulk theo filter `has_rule=0` chỉ sửa đúng 1.200 khách chưa có mức, không đụng 2.300 khách đã có mức và không dừng ở 1.000; (b) `listCustomerChannels` và `customerGeoStatus` đếm đủ 3.500 khách | PostgREST cắt âm thầm 1.000 dòng | 2 (mock 1.000 dòng) | 0 MB (chạy RAM); không seed 3.500 dòng lên staging | `backend/tests/unit/customerBulkScale.test.ts` |
| **SAP-T8** | SAP tách DO A (đã chốt trên xe X) → B + C; gọi `khvc/renumber` chọn `[B, C]`, sau đó mở khoá xe X đổi ĐVVT và bấm Lưu → cả B và C còn nguyên trong `khvc_lines`, `dispatch_trip_od` và chuyến Xuất kho | Chuỗi SAP → Điều vận → KHVC → Xuất | 4 | < 0,3 MB / ~20 dòng | `scripts/qa/59-zsd02-source.mjs` |
| **SAP-T9** | SAP tách DO A → B + C trong 2 ca: (a) A đã ở `khvc_lines` → cả B và C đều bị loại `REDO_DISPATCHED` (không lọt C vào Điều); (b) A đang `HELD` → cả B và C kế thừa dấu `HELD` | Phả hệ `od_lineage` 1→N | 2 + 4 | < 0,2 MB / ~15 dòng | `backend/tests/unit/dispatchPool.test.ts` · `scripts/qa/59-zsd02-source.mjs` |
| **SAP-T10** | Gọi `PUT /external/khvc/:id` trên chuyến `COMPLETED` / đã quét với `do_no` là DO `RETURN`, hoặc đổi `group_code`, hoặc gửi `source:'DISPATCH'`/`sync_status:'OBSOLETE'` → bị chặn 400/409 đúng như `createKhvc`/`deleteKhvc` | Luật 2 cửa ghi cùng sổ | 4 | < 0,2 MB / ~10 dòng | `scripts/qa/12-derived-lock.mjs` |
| **SAP-T11** | Bắn đồng thời 20 request: `createPlan` cùng ngày×mảng; `holdOds` trên 2 kế hoạch khác ngày cho cùng 1 OD; `moveTripsDate` song song sửa kế hoạch ngày đích → tối đa 1 plan sống, không có 23505 ở bảng dấu, không trùng `seq` | Đua đồng thời (300 user), 10 khe PostgREST | 2 + 4 | < 0,5 MB / ~60 dòng | `scripts/qa/02-race.mjs` |
| **SAP-T12** | Nạp file ZSD02 10.000 dòng / 3.000 DO (1.000 DO sửa SL + 200 DO thêm dòng mới trên chuyến đang xuất) trong bộ nhớ mock DB (PostgREST 1.000 dòng/trang, URL `.in()` chặn > 300 id) → 0 lỗi URL > 300, preflight & reconcile không lặp 1.000 câu tuần tự, DO thêm dòng sinh việc đối chiếu | Vercel 60s, URL `.in()` 300 id, 10 khe | 2 (in-memory) | 0 MB (**cần hỏi trước** nếu muốn chạy file thật 10.000 dòng trên staging vì > 20 MB egress / > 10.000 dòng ghi; thu nhỏ: đo 1 lô 500 dòng + `EXPLAIN` rồi nhân lên) | `backend/tests/unit/zsd02Scale.test.ts` |
| **SAP-T13** | Kế hoạch lớn 1.200 xe / 4.000 OD + bảng `carrier_allocation` 1.500 dòng (mock 1.000 dòng/trang): đo dung lượng JSON trả về của `getPlan`, `getPlanReview`, `moveOds(delta)` và xác nhận `loadRefs` nạp đủ 1.500 dòng phân tuyến | Trần 4,5 MB Vercel, PostgREST 1.000 dòng | 2 (in-memory) | 0 MB (**cần hỏi trước** nếu dựng 4.000 OD trên staging; thu nhỏ: đo 100 xe thật trên staging rồi ngoại suy byte/xe) | `backend/tests/unit/dispatchScalePayload.test.ts` |
| **SAP-T14** | Giả lập `geocodeCustomers` đang chạy (chờ giữa vòng lặp), đồng thời gọi `PATCH /customers/:id/location` ghi ghim `MANUAL`/`GPS` → kết thúc lượt geocode, ghim `MANUAL`/`GPS` không bị ghi đè | Đua ghi 2 cửa định vị | 2 (fakeDb) | 0 MB | `backend/tests/unit/customerGeoRace.test.ts` |
| **SAP-T15** | Cổng tĩnh kiểm: (1) cấm `JOIN.*GroupDeliveryOrder.*k\.gdo_id` trong migration mới; (2) cấm `.limit(5000)` / `fetchAllRowsParallel` không filter trong `*Facets`; (3) cấm `onConflict:\s*'id'` trên bảng dấu khoá tự nhiên; (4) `vercel.json` phải cho `geolocation=(self)` khi FE dùng `navigator.geolocation` | Chống lỗi lặp chi phí gần 0 | 3 | 0 MB | `scripts/qa/09-static-gate.mjs` |

---

### TMS · Cổng · Cước

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm | Ước lượng MB / dòng ghi | File nên đặt test |
|---|---|---|---|---|---|
| TC-TMS-01 | ĐVVT A gọi `PUT /tms/vehicles/:id` gửi `ncc_id` của ĐVVT B (1 xe + 1 tài xế) → trả 403; cả `Vehicle.ncc_id` lẫn `Employee.ncc_id` không đổi | Phạm vi ĐVVT / chống leo quyền | 4 | < 0,05 MB / 2 dòng | `scripts/qa/41-idor-scope.mjs` |
| TC-TMS-02 | **(Dữ liệu lớn)** 300 ĐVVT đồng thời đặt 1 khung (`max_vehicles = 10`) + gửi gom 5 đơn với `license_plate: null` + gửi `PATCH` chỉ đổi `status` → đúng 10 xe đậu, `booked_count = 10`, gom không biển 400, không 500 CHECK | 10 khe PostgREST, 60 connections, row-lock | 2 + 4 | Tầng 2: 0 MB; Tầng 4 bản 30 luồng: ~0,2 MB / 30 dòng *(bản 300 luồng: cần hỏi trước)* | `backend/tests/unit/slotBookingGuards.test.ts` + `scripts/qa/02-race.mjs` |
| TC-TMS-03 | Đặt khung giờ chéo kho (`TmsOrder` kho A, `slot_id` kho B) và chéo ngày (`order.date ≠ slot.date`) → 403/422, `booked_count` kho B giữ 0 | Phạm vi kho + toàn vẹn đặt lịch | 4 | < 0,05 MB / 3 dòng | `scripts/qa/50-tms-catalog-booking.mjs` |
| TC-TMS-04 | User `ASSIGNED` có `warehouse_ids = []` gọi `GET /gate-registrations`; user kho A gọi `GET /slots?warehouse_id=B`, `suggest-booking?warehouse_id=B`, `vehicle-models?warehouse_id=B` → `[]` hoặc 403, 0 dòng kho B | Rò rỉ phạm vi kho đường đọc | 4 | < 0,05 MB / 0 dòng | `scripts/qa/35-scope-empty.mjs` |
| TC-TMS-05 | Xoá ĐVVT có 5 xe, 5 tài xế và 1 dòng `freight_tariff` (0 `TmsOrder`) → 409 nêu rõ còn bảng cước, giữ nguyên 5/5 xe và 5/5 tài xế | Toàn vẹn FK + chống mất dữ liệu | 4 | < 0,05 MB / 12 dòng | `scripts/qa/50-tms-catalog-booking.mjs` |
| TC-TMS-06 | Tính cước `ACTUAL` chuyến có 1 mã `cartons_scanned = 0`, 2 phường (1 phường thiếu cước), 2 phụ phí cùng `kind` (chung + riêng xe), thẻ 2 xe 3 điểm → tính đúng 0 cho mã không quét, báo `missing_wards`, không cộng đúp phụ phí | Tính đúng số tiền cước | 2 | 0 MB / 0 dòng | `backend/tests/unit/freight.test.ts` |
| TC-TMS-07 | Tỷ trọng ĐVVT: (a) bật lại dòng tắt không gửi `share_pct` làm Σ = 110% → 400; (b) tạo dòng `2026-10-01..null` (60%) chồng lên dòng `2026-11-01..null` (60%) → 400 | Ràng buộc tổng tỷ trọng ≤ 100% | 2 + 4 | Tầng 2: 0 MB; Tầng 4: < 0,05 MB / 3 dòng | `backend/tests/unit/freight.test.ts` + `scripts/qa/60-freight.mjs` |
| TC-TMS-08 | ĐVVT A gọi `consolidatable`, `material-summary` (`order_ids` hãng B), `bulk-date` (lệnh hãng B), `confirmDelivered` (lệnh bán hàng `ncc_id = null` và lệnh chuyển kho) → 403/409/rỗng theo `carrierMayTouch` | Phạm vi ĐVVT đa cửa | 2 + 4 | Tầng 2: 0 MB; Tầng 4: < 0,05 MB / 3 dòng | `backend/tests/unit/carrierScope.test.ts` + `scripts/qa/41-idor-scope.mjs` |
| TC-TMS-09 | Kho xuất bấm `confirm-receipt` hộ kho nhận → 403; `confirm-receipt` GDO 0 DO → 400 và `transfer_status` về `IN_TRANSIT`; huỷ phiếu chuyển kho rồi gọi `create-one-inbound` → 201 | Quyền kho nhận + hoàn tác CAS | 4 | < 0,1 MB / 5 dòng | `scripts/qa/28-transfer-receive.mjs` |
| TC-TMS-10 | Cổng: `revert-exit` trên `REGISTERED` → 409; `doCall` trên `COMPLETED` → 409; `doRevertEntry` khi gắn chuyến xuất → 422; user `FG01` xoá/vào lượt `PM01` → 403; `gate_tree`/`gate_leaves_page` thấy `FG01+PM01` | Máy trạng thái cổng + scope loại kho | 4 | < 0,1 MB / 6 dòng | `scripts/qa/11-gate-rules.mjs` |
| TC-TMS-11 | Tạo tay 12 đơn tự sinh mã cùng ngày, xoá `_5`, tạo thêm 3 đơn đồng thời → sinh `_11.._13` không tắc 409; `getInboundReport` mã no-QR (`posm_cartons = 50`) trả `actual_boxes = 50` | Sinh mã > 10 đơn/ngày + đồng nhất no-QR | 2 + 4 | Tầng 2: 0 MB; Tầng 4: < 0,1 MB / 15 dòng | `backend/tests/unit/tmsOrderSeq.test.ts` + `scripts/qa/50-tms-catalog-booking.mjs` |
| TC-TMS-12 | **(Dữ liệu lớn)** Upload Excel **10.000 dòng cước (4.000 phường)** vào kho đã có **50.000 dòng lịch sử**, giả lập lỗi ở dòng 9.999 → preflight chỉ đọc kỳ khớp ngày (< 5 MB), lỗi 1 dòng rollback 0 dòng ghi, hoàn tất < 20s | 60s Vercel, 4,5 MB, cap 1.000, egress 165 MB/ngày | 2 + 4 | Tầng 2: 0 MB (in-memory 10k dòng, mock 1.000/trang); Tầng 4 thu nhỏ 500 dòng: ~0,5 MB / 500 dòng *(50k dòng thật: cần hỏi trước)* | `backend/tests/unit/freightUploadScale.test.ts` + `scripts/qa/60-freight.mjs` |
| TC-TMS-13 | **(Dữ liệu lớn)** `POST /tms/freight/recompute` cho **2.000 chuyến** (và 5.000 chuyến vượt trần) → 2.000 chuyến gọi RPC theo lô 500 (≤ 15 lượt DB, < 15s), 5.000 chuyến trả 400 `TOO_MANY_TRIPS` | 60s Vercel, 10 khe PostgREST, `.in()` 300 | 2 + 4 | Tầng 2: 0 MB (mock 2.000 GDO); Tầng 4 đo 100 chuyến rồi nhân lên: ~0,8 MB / 100 dòng *(2.000 chuyến thật: cần hỏi trước)* | `backend/tests/unit/freightEstimateScale.test.ts` |
| TC-TMS-14 | **(Dữ liệu lớn)** Bảng `gate_registrations` **500.000 dòng / 5.000 lượt một ngày**: sửa/xoá lượt cổng + cuộn `gate_leaves_page` → `EXPLAIN` không `Seq Scan` (cấm `LIKE '%uuid%'`), 1 trang 200 dòng < 300 KB | Disk IO Supabase Free, 4,5 MB Vercel | 3 + 4 | Tầng 3: 0 MB; Tầng 4 `EXPLAIN` chỉ đọc staging: < 0,05 MB / 0 dòng *(bơm 500k dòng: cần hỏi trước)* | `scripts/qa/09-static-gate.mjs` + `scripts/qa/11-gate-rules.mjs` |
| TC-TMS-15 | **(Dữ liệu lớn)** `bulkCreateOrders` **4.000 lệnh**, `bulkUpdateOrderDate` **1.500 lệnh**, `generateSlotsForDates` **400 ngày** (gọi 2 lần song song) & `reapplyFutureSlots` 400 ngày → chia lô `.in()` ≤ 300, `.insert()` ≤ 500, idempotent 200, không sót `TmsVehicleSlot` | URL `.in()` ~300, cap 1.000, 60s Vercel | 2 + 3 | 0 MB / 0 dòng (giả lập giới hạn URL 300 & trang 1.000 dòng) | `backend/tests/unit/tmsScaleGuards.test.ts` + `scripts/qa/09-static-gate.mjs` |

---

### Sản xuất (MES) · Sổ đóng gói

| Mã | Tình huống (kèm cỡ dữ liệu) → Kết quả mong muốn | Giới hạn bị thử | Tầng kiểm | Ước lượng MB / dòng ghi (nếu chạm DB) | File nên đặt test |
|---|---|---|---|---|---|
| MES-T01 | `PourSheet` mở mẻ BTP `3.000 KG`, `liters_per_kg = 0,97`, đã nạp `1.000 L` → gợi ý `1.910 L` (không phải `2.000`), nhãn `(L)`, gửi `1910` lên API | Đồng bộ 2 cửa ghi + đơn vị KG↔L | 2 | 0 (không chạm DB) | `backend/tests/unit/pourLiters.test.ts` |
| MES-T02 | Gọi `POST /tanks/:id/draw` `{ qty: 0, finish: true }` trên bồn chặng Trộn (chưa cuối) và trên bồn có lô QA `HOLD` (kho `BLOCK`) → đều 409 (`MES_NOT_FINAL` / `MES_QA_BLOCK`), bồn giữ nguyên lượng | Logic 2 cửa rút/xả | 4 | < 0,1 MB / ~15 dòng | `scripts/qa/65-tank-routes.mjs` |
| MES-T03 | 2 trang `packing_runs` cùng `OPEN` (máy M1, M2) trên 1 bồn Asep; M1 đóng với `finish: true` → chặn 409 `MES_RUN_OPEN`, không xả dịch của M2 | Đua 2 máy rót / 1 bồn | 4 | < 0,1 MB / ~15 dòng | `scripts/qa/65-tank-routes.mjs` |
| MES-T04 | Mẻ chia 2 bồn `TR-1`, `TR-2`: QA loại `TR-1`, QA đạt `TR-2` → `production_batch.qa_status` vẫn `REJECTED`; chuyển dịch sang chặng `qa: true` → `HOLD`; nạp thêm vào lô `RELEASED` → về `HOLD` | Đồng bộ 2 nguồn QA | 4 | < 0,1 MB / ~20 dòng | `scripts/qa/65-tank-routes.mjs` |
| MES-T05 | Đua 10 cặp lệnh song song `mes_batch_unfill` ↔ `mes_tank_fill` (mẻ 2 bồn) và `mes_batch_unfill` khi có `packing_runs OPEN` → không mất khoá bồn 2, không để dòng mồ côi, chặn `MES_RUN_OPEN` | Concurrency / khoá chéo | 4 | < 0,2 MB / ~30 dòng | `scripts/qa/65-tank-routes.mjs` |
| MES-T06 | Đua 30 luồng `openLog` song song với `closeRun` trên cùng 1 trang `packing_runs` → mọi pallet commit trước `closeRun` đều vào `pallet_count`/`qty_total`, pallet sau bị 409 `RUN_NOT_OPEN` | Concurrency + 10 khe PostgREST | 4 | < 0,3 MB / ~40 dòng | `scripts/qa/22-packing.mjs` |
| MES-T07 | `mes_tank_transfer_undo` khi bồn nguồn bị đặt cho mẻ mã khác (`mes_tank_incoming`) hoặc ngừng dùng, hoặc bồn đích có `packing_runs OPEN` → chặn 409 đúng mã lỗi | Logic đảo ngược chuyển bồn | 4 | < 0,1 MB / ~20 dòng | `scripts/qa/65-tank-routes.mjs` |
| MES-T08 | `mes_consumption_raw` (`part='fill'`) cho mẻ BTP đơn vị `KG` nạp `2.910 L` → cột `unit` trả `'L'`, không phải `'KG'`; `RAW_FILL_COLS` khớp đơn vị | Xuất SAP đúng ĐVT | 2 + 4 | < 0,05 MB / ~5 dòng | `backend/tests/unit/consumptionRaw.test.ts` + `scripts/qa/63-production.mjs` |
| MES-T09 | `PATCH /tanks/:id` đổi `tank_type` hoặc `is_active = false` khi bồn đang nằm trong `production_batch_stage_tank` (mẻ mở) hoặc ghim ở `production_route` → 409, không ghi một nửa | Nguyên tử sửa bồn | 4 | < 0,1 MB / ~10 dòng | `scripts/qa/65-tank-routes.mjs` |
| MES-T10 | Luật cổng tĩnh bắt: (a) `supabase.from(...).select(..., { count: 'exact' })` không đọc `error` trong `packingController.ts`; (b) bảng trong `TABLE_QUERY_MAP` thiếu trigger; (c) in `qty_total` cạnh `QTY_CONVERTED` | Chống lỗi lặp B9, C2, realtime | 3 | 0 (quét mã nguồn) | `scripts/qa/09-static-gate.mjs` |
| MES-T11 | Giả lập danh sách **5.000 trang Sổ đóng gói/ngày** (`pageSize=200`, 100 pallet/trang = 20.000 dòng `packing_logs`, PostgREST cắt đúng 1.000 dòng/trang) → `packing_runs_agg` trả đủ trong 1 RPC, payload < 1 MB (< 4,5 MB Vercel), < 2s | Trần 1.000 dòng PostgREST · 10 khe · 4,5 MB · 60s | 2 (mock 1.000 dòng) + 4 (EXPLAIN) | **Cần hỏi trước** nếu sinh 20.000 dòng thật (~8 MB, 20k ghi); thu nhỏ: test unit giả lập 20k dòng + `EXPLAIN` trên dữ liệu thật | `backend/tests/unit/packingScale.test.ts` |
| MES-T12 | Giả lập **3.000 mẻ `OPEN`** có `production_batch_stage_tank` (6.000 dòng, PostgREST cắt đúng 1.000 dòng) → `tanksNotDrawable` và `listTanks` không sót bồn chặng giữa của mẻ mới nhất | Trần cắt 1.000 dòng PostgREST · `.in()` 300 id | 2 (mock 1.000 dòng) | 0 (không chạm DB; nếu chạy DB > 6k dòng thì đo 1 trang + EXPLAIN) | `backend/tests/unit/tanksScale.test.ts` |
| MES-T13 | File Excel **10.000 dòng / 4.000 nhóm** công thức nạp vào `planRecipeImport` (mock 3.000 mã hàng, `.in()` chia lô 300) → chặn sạch vượt trần với thông báo rõ, không tràn URL `.in()`, không quá 60s | Trần `.in()` 300 id · 4,5 MB · 60s Vercel | 2 | 0 (chạy in-memory) | `backend/tests/unit/recipeImportScale.test.ts` |
| MES-T14 | Mô phỏng **300 người quét/mở mẻ đồng thời** trên cùng 1 chu kỳ (khác bồn) và cùng 1 bồn: `mes_batch_create` retry jitter không tạo trùng mã lô, không deadlock; `mes_consume_scan` trên **1 mã hàng 3.000 pallet** giữ đúng thứ tự luân chuyển | Max connections 60 · 10 khe PostgREST · khoá dòng | 2 (mô phỏng 3.000 pallet) + 4 (10 luồng thật) | < 0,5 MB / ~50 dòng (thu nhỏ từ 300 xuống 10 luồng trên staging; 300 luồng **cần hỏi trước**) | `backend/tests/unit/mesPickScale.test.ts` + `scripts/qa/02-race.mjs` |
| MES-T15 | Sổ nhật ký `batch_consumption` / `tank_movement` giả định **5 triệu dòng**: kiểm kế hoạch thực thi (`EXPLAIN (COSTS, BUFFERS)`) cho `mes_consumption_raw` trang 1 và trang 200, `mes_batch_page`, `mes_tank_incoming` → dùng Index Scan, không Seq Scan | Disk IO staging · 60s Vercel · egress | 4 (chỉ đọc EXPLAIN) | < 0,05 MB / 0 dòng ghi (**cần hỏi trước** nếu định seed > 50k dòng; chỉ chạy `EXPLAIN` trên bảng sẵn có + ngoại suy theo số trang) | `scripts/qa/63-production.mjs` (hoặc script EXPLAIN riêng) |

---
