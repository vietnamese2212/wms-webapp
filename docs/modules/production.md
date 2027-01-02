# Sản xuất — MES giai đoạn 1 (`production`)

> Tạo 14/11/2026 cùng giai đoạn 1 MES (kế hoạch `docs/plans/MES_PHASE1_PLAN.md`, memory `mes-phase1-design-2026-11-14`).
> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**
> **Lỗi đã biết, chưa sửa (rà soát 25/11):** `docs/plans/MES_REVIEW_2026-11-25.md` — bảng từng mục, 7 đợt sửa, câu hỏi nghiệp vụ chờ chốt.

**Trang:** Mẻ chế biến (bàn làm việc của mẻ) · Bồn · Báo cáo NVL · Định mức · Cài đặt MES — nhóm menu CẤP 1 "Sản xuất (MES)" đứng TRÊN Kho (WMS) (user chốt 14/11 tối: "cho MES lên phía trên của WMS") (user chốt 14/11 "tách MES riêng": chỉ tách menu, vẫn chung app + chung DB; Sổ đóng gói giữ ở Kho (WMS) → Nhập hàng; đường dẫn `/wms/production…` không đổi)

**Quyền (BE `ALL_PERMISSIONS`):** view · open_batch · consume · reverse · qa_release · manage_tank · tank_ops · export · configure · manage_recipe · shift_report · process_log · edit_requirement · approve_lead · approve_qa · print_label · pour · approve_expired · manage_dich (30/11 — khai mã dịch · quy đổi lít · "mã yêu cầu mẻ dịch"; chỉ Phó phòng QA + Trưởng phòng QA, xem mục 30/11 b) · off_route (29/11 — chuyển bồn NGOÀI quy trình khi có sự cố, bắt buộc lý do; cấp cho chức danh đang có manage_tank)

## Luật cốt lõi (chuyển từ CLAUDE.md 13/12)

kho chế biến là kho phụ nội bộ; nguyên liệu → mẻ → bồn → Sổ đóng gói → pallet thành phẩm. Rút nguyên liệu vào mẻ và "xuất tiêu hao" ở kho phụ là hai cửa trừ cùng một sổ, nên cùng luật giữ QA và FEFO. Hàng có tem QR phải quét. Sổ bồn chỉ ghi thêm; hai ngoại lệ là "Huỷ nạp bồn" (nạp nhầm, dịch còn nguyên, QA bồn chưa kết luận) và "Huỷ chuyển bồn" (chỉ lần chuyển cuối, sau nó chưa có thao tác nào): dòng bị gỡ chuyển sang sổ `tank_fill_void`, mẻ quay về bước trước; xả bỏ không gỡ được. Mọi thao tác bồn làm được ở cả trang mẻ lẫn màn Bồn qua MỘT bộ `useTankOps`; máy rót (Sổ đóng gói) và "Xác nhận rót" ở mẻ / bồn là hai cửa trừ cùng một bồn nên cùng rút qua `mes_tank_take`, bồn có trang sổ đang mở thì chỉ cửa trang sổ được rút. Mẻ "Xong" khi QA bồn đạt, phiếu đã đóng và dịch ở mọi bồn về 0. Mỗi mã bán thành phẩm có QUY TRÌNH BỒN (sơ đồ các chặng theo loại bồn, máy như UHT nằm trên đường chuyển, kết thúc ở Rót): dịch chỉ chuyển sang chặng kế (`mes_route_match`), máy rót chỉ rút ở chặng cuối. Mở mẻ chỉ chọn bồn chặng đầu; bồn các chặng SAU chọn trên mẻ (nhiều bồn / chặng, không giữ chỗ), phải xong trước khi in tem, đã đổ vào bồn thì khoá, và chuyển bồn chỉ tới bồn đã chọn. Mã DỊCH là mã con của mã BTP (`Material.dich_parent_id`, nhiều mã dịch / mã BTP, một mặc định); MẺ DỊCH là một dòng `production_batch` riêng (part DICH, số mẻ + mã lô riêng thêm "-D", gắn được vào một mẻ BTP; một mẻ BTP nhiều mẻ dịch; mã yêu cầu mẻ dịch mà mẻ chưa có mẻ dịch thì chưa nạp bồn được) nên duyệt / cấp / tem / nạp dùng chung một bộ hàm với mẻ BTP; một mẻ khai nhiều bồn, lượng chia đều; mã lô tự ghép (chữ nhà máy + chu kỳ + số mẻ + mã bồn ĐẦU TIÊN). Mỗi mẻ mang THÁNG SX (`prod_period`, lấy sẵn theo ngày sản xuất, chọn lại được): chu kỳ, số mẻ và mã lô chỉ duy nhất trong một tháng SX, tháng sau đếm lại từ 1 và mã lô lặp lại được (không mang tháng, theo SAP) — cửa nào tìm mẻ theo chu kỳ / số mẻ / mã lô phải kèm tháng SX. Bồn nào cũng tính LÍT: lượng của mã tính KG đổi ra lít ở một chỗ (`mes_to_liters`, tỷ lệ `1 KG = ? L` của mẻ, lấy sẵn theo mã); hạn lưu là của mẻ, tính từ lúc nạp; QA đạt / không đạt bấm ở bồn và gắn với lượng dịch trong bồn đó; điều kiện của mẻ chỉ tính ở hàm `mes_batch_gate`. Chuỗi gia phả mẻ không lưu trữ ra ngoài.

## Giao thoa với
<!-- giao-thoa:start -->
- [`inventory`](inventory.md) — Tồn kho (rút NVL vào mẻ TRỪ tồn kho chế biến; sổ pallet có nguồn 10 "Rút vào mẻ")
- [`packing`](packing.md) — Sổ đóng gói (trang sổ gắn bồn, đóng trang khai lượng rút — một giao dịch)
- [`traceability`](traceability.md) — Truy xuất lô (gia phả sản xuất: NVL → mẻ → bồn → trang sổ → pallet TP)
- [`outbound`](outbound.md) — Xuất kho ("xuất tiêu hao" ở kho phụ cũng trừ tồn kho chế biến — hai cửa cùng một sổ)
- [`wms_settings`](wms_settings.md) — Cài đặt WMS (chữ nhà máy trong mã lô = "Mã NMSX" của kho chế biến, trống thì của kho cha; kho chế biến = kho phụ nội bộ; cột `production_qa_gate` nằm ở Kho / Loại kho nhưng CỬA GHI là Cài đặt MES — cửa Loại kho của Cài đặt WMS không được đè)
- [`pallet_print`](pallet_print.md) — In tem pallet (tem pallet CỦA MẺ dùng chung khổ tem 1/4 A4 + CSS in `PALLET_PRINT_CSS` + `QRImg` của `components/shared/palletLabel.tsx`; QR tiền tố `MEB;` để không lẫn tem pallet nhập kho)
- [`materials`](materials.md) — Mã hàng (`tank_hold_hours` hạn lưu bồn — sửa ở Cài đặt MES, form Mã hàng chỉ hiển thị; `batch_prefix` làm tiền tố mã lô gợi ý)
- [`help`](help.md) — Hỗ trợ (bài hướng dẫn MES `frontend/src/help/guides/mes.ts` + ảnh `public/guide/mes/` — đổi giao diện / tên nút MES thì chụp lại ảnh + sửa chữ bài)
<!-- giao-thoa:end -->

## LUẬT CHỐT DƯỚI KHOÁ · KẾT LUẬN QA CỦA MẺ · SỬA BỒN (16/12 — rà Gemini 13 mục; migration `20261216k_mes_review_rails`)

| Tình huống | Kết quả |
|---|---|
| Huỷ nạp khi bồn có trang Sổ đóng gói mở | 409 `MES_RUN_OPEN` |
| Huỷ chuyển khi bồn nguồn đã ngừng / đã đặt cho mẻ mã khác, hoặc bồn đích có trang mở | 409 `MES_TANK_INACTIVE` / `MES_MIX_MATERIAL` / `MES_RUN_OPEN` |
| Sửa giảm lượng rút mà bồn đã đặt cho mẻ mã khác | 409 `MES_MIX_MATERIAL` |
| Đổi loại bồn còn dịch / đã đặt cho mẻ chưa nạp | 409 `TANK_NOT_EMPTY` |
| Đổi loại bồn mà quy trình đang chỉ định, hoặc mẻ đang chạy còn phải tới | 409 `MES_TANK_IN_USE` nêu tên quy trình / mẻ |
| Ngừng dùng bồn như trên | Chặn khi đó là bồn DUY NHẤT của chặng; chặng còn bồn khác thì cho (bồn hỏng phải ngừng được) |
| Ngừng / đổi loại bồn đang có trang Sổ đóng gói mở | 409 `MES_RUN_OPEN` |
| Lưu quy trình đang dùng mà mọi bồn chỉ định của một ô đều đã ngừng | 422 `MES_ROUTE_INVALID` |
| Đổi bồn chặng đầu sang bồn đang là chặng sau của chính mẻ | 422 `MES_DUPLICATE`; form Gắn bồn gửi cả hai phần trong một lệnh (`PATCH /batches/:id` kèm `stages`) nên hoán hai bồn cho nhau được |
| Nạp THÊM vào lô đã Đạt | Lô và mẻ về Chờ QA |
| Chuyển sang chặng cần QA · xả hết bồn còn chờ QA | Kết luận của mẻ tính lại ngay theo các bồn còn dịch (`mes_batch_sync_qa`). Mẻ Không đạt thì chỉ QA đổi được |
| Dịch ra hết khi QA chưa chấm (kho không chặn rút, hoặc xả bỏ) | Tình trạng **Xong** (còn phiếu thì Chờ đóng phiếu), kèm nhãn "Chưa chấm QA" (`gate.empty_no_qa`) |
| Mẻ Không đạt đã xả hết | Vẫn ghi QA loại; không đòi QA chấm bồn trống |
| Một trong hai mẻ BTP / dịch đã đổ bồn | Ô Hoà chung của mẻ kia (kể cả mẻ dịch anh em) theo đúng bồn mẻ đó đã chọn. Form tự điền; máy chủ chặn chọn khác (409 `MES_MIX_TANK`). Hai mẻ đã lỡ chọn lệch từ trước ⇒ mẻ đổ sau chưa nạp được, báo đúng bồn phải chọn (`mes_batch_gate.fill_blockers`). Một chỗ tính: `mes_mix_tank_conflict` |
| Không có mẫu phiếu theo dõi "mẻ nào cũng có" đang dùng | Không chặn: mẻ chạy không có bước Mở / Đóng phiếu. Form Mở mẻ, trang mẻ và tab Mẫu phiếu báo vàng (`NoProcessFormNotice`, `hasMainForm`); dải bước của mẻ bỏ hai bước đó |

- **Mức chặn QA khi rút** (Kho + Loại kho) tính trong `mes_tank_take` bằng `mes_tank_qa_gate`, sau khi khoá bồn. Máy chủ không đọc trước và không gửi vào nữa (đã bỏ `services/productionGate.ts`). Bồn có lô của nhiều mã thì lấy mức chặt nhất.
- **Thứ tự khoá:** mọi bồn liên quan một lượt theo id → mẻ → lô. Kết luận QA của mẻ tổng hợp từ nhiều bồn nên khoá mẻ ở câu riêng trước câu tổng hợp; đổi loại / ngừng bồn giữ thêm khoá chung `mes_tank_config` (migration `20261216l_mes_review_locks`). Mở kèm mẻ dịch khoá bồn của cả hai mẻ ngay đầu hàm.
- **Gia phả:** tra từ một mẻ dịch ra mẻ BTP và mọi mẻ dịch chưa huỷ cùng gắn vào nó; lượng rót khai thẳng ở bồn hiện thành khối riêng vì không nối được tới tem thành phẩm.
- Test: `scripts/qa/82-mes-review.mjs` (37 phép, 29 đỏ trên bản cũ) · `backend/tests/unit/mesReviewGuards.test.ts`.

## MÃ DỊCH TỰ ĐẶT <mã BTP>.1, .2 · FORM CỦA MÃ BTP CHỈ CÒN Ô CẦN KHAI (30/11 e — user)

- **Mã dịch tự đặt** (user: "mã dịch mới là mã dùng mã của BTP và thêm ký tự .1, .2"): `POST /wms/production/btp/:id/dich-codes` không gửi `material_code` ⇒ server đặt `<mã BTP>.<n>`, n = số lớn nhất đang có + 1 (`utils/dichCode.nextDichCode`, bản FE cùng tên để in trước — test mirror). Màn hình không còn ô gõ mã dịch. Mã dịch đã có từ trước giữ nguyên mã; API / Excel vẫn nhận mã đặt tay.
- **Tick "Bán thành phẩm"** ⇒ Base Unit tự là KG (nếu đang trống hoặc không phải KG / L), ô Base Unit chỉ còn KG / L; form ẨN các ô không dùng cho hàng vào bồn: Thùng/pallet · ngoại lệ kho · Entry Unit · Đv/thùng · Pallet/EA · KG · kích thước thùng · luật xếp chồng · HSD · mã tắt lô · HSD theo NCC · Quản tồn (server vốn không bắt các ô này với mã BTP — `materialMissingFields`). Nhãn form canh trái.
- **Ô "Mở mẻ mã này bắt buộc có mẻ dịch"** (tên cũ "Mã yêu cầu mẻ dịch" — user đọc nhầm thành phiếu theo dõi "Dịch thạch"): cờ `Material.dich_required`. Ý nghĩa: mã luôn sản xuất cùng dịch ⇒ form Mở mẻ bật sẵn phần mở kèm mẻ dịch, mẻ BTP chưa có mẻ dịch thì chưa nạp bồn được, QA tắt được trên từng mẻ. KHÔNG liên quan phiếu theo dõi bổ sung (phiếu chọn ở form Mở mẻ, mẫu ở Cài đặt MES). Ô chỉ hiện khi mã đã có mã dịch.

## MÃ BTP BẮT BUỘC CÓ QUY ĐỔI LÍT · FORM MÃ HÀNG GỌN LẠI (30/11 d — user xem form Thêm mã hàng)

- **"Mã BTP bắt buộc phải khai quy đổi lít kg"**: mã bán thành phẩm tính KG (kể cả mã dịch) phải có `liters_per_kg`. Kiểm ở server (`BTP_RATIO_MSG`, 400) khi TẠO mã BTP · BẬT cờ BTP · xoá trống quy đổi · đổi đơn vị L → KG · thêm mã dịch — ở form, cửa Sản xuất và Excel (mã mới / mã vừa được bật cờ). Mã BTP cũ chưa có quy đổi vẫn sửa được ô khác. Hệ quả: tạo mã BTP tính KG cần quyền `manage_dich`.
- **Ô chọn quy trình bồn** (`BtpRoutePicker`): form chỉ in các quy trình ĐÃ CHỌN (★ mặc định · ✕ bỏ); danh sách đầy đủ nằm trong ô chọn chuẩn `SingleSelect` — bấm mới xổ ra, hơn 6 quy trình thì có ô tìm. User: "quy trình bồn có rất nhiều… để ở form thì dài lắm".
- **Form Mã hàng**: Mã hàng · Mô tả · Tên rút gọn đứng đầu (trước các khối cờ). Khối bán thành phẩm dùng lưới nhãn-trái như cả form: 1 KG = ? L * (hiện khi ô Base Unit của form không phải L) → Quy trình bồn * → Mã dịch → "Mã yêu cầu mẻ dịch" (diễn giải vào ⓘ).
- **Khai mã dịch NGAY lúc tạo mã BTP** (user: "khi tạo k tạo thẳng đc hả"): `DichCodesBox` có chế độ nháp (`drafts` / `onDrafts`) — bấm Lưu thì tạo mã BTP rồi tạo lần lượt các mã dịch nháp qua cửa Sản xuất (mã đầu là mặc định). Mã dịch nào hỏng: mã BTP vẫn lưu, báo rõ mã nào chưa tạo được.

## LÀM MỌI VIỆC TRÊN MẺ · QUAY LẠI MỘT BƯỚC · MẺ "XONG" (2/12 — user chốt; migration `20261202a_mes_work_on_batch`)

User: "Thao tác trên mẻ có thể làm được mọi việc — QA, nạp bồn trộn, chuyển bồn đệm, Asep, xác nhận rót, xả, rót xong" · "Khi xác nhận rót xong hoặc xả thì bồn trống — coi như xong" · "Thao tác ở Bồn cũng làm được … mở detail thì hiện các lựa chọn tiếp theo, hoặc lựa chọn ngược trở lại (hiện tất cả đang dấu trong ⋮)" · "việc tìm thao tác gỡ đang hơi khó". Bốn điểm user chốt: rót xong mà bồn còn dư ⇒ phần dư ghi xả bỏ sau một lần xác nhận · xả bỏ KHÔNG gỡ được · ai làm được bước nào thì gỡ được bước đó (kèm lý do) · rót trên trang mẻ: CẢ HAI — người có quyền Sổ đóng gói mở trang sổ, người có quyền thao tác bồn xác nhận rót thẳng.

**Một bộ thao tác cho hai màn** — `useTankOps` (`components/wms/production/TankOps.tsx`): `actsFor(bồn)` trả ba nhóm việc theo quyền + tình trạng bồn; `node` là các form. Trang mẻ (dải bước + nút đầu trang) và màn Bồn (⋮ của bồn + khung chi tiết) đều gọi hàm này, không màn nào tự dựng luật.

| Nhóm | Nút | Hiện khi | Quyền |
|---|---|---|---|
| Kế tiếp | QA bồn | bồn có lô, chưa "đạt" | `qa_release` |
| Kế tiếp | Chuyển sang chặng kế | bồn còn dịch, chưa ở chặng cuối | `tank_ops` |
| Kế tiếp | Xác nhận rót | bồn ở chặng cuối (hoặc mẻ không quy trình), KHÔNG có trang sổ đang mở | `tank_ops` |
| Kế tiếp | Đang rót — trang sổ máy X | bồn có trang Sổ đóng gói đang mở (không vào được Sổ đóng gói thì nút khoá, chỉ để biết vì sao) | xem được Sổ đóng gói |
| Kế tiếp | Xả bỏ | bồn còn dịch | `tank_ops` |
| Quay lại | Gỡ QA bồn | bồn đã có kết luận (đạt / không đạt) | `qa_release` |
| Quay lại | Huỷ chuyển X → Y | dịch trong bồn tới bằng một lần chuyển | `tank_ops` |
| Khác | Điều chỉnh mức · Sổ bồn · Sổ đóng gói · (màn Bồn) Nạp từ mẻ · Sửa bồn | — | như cũ |

| Tình huống | Kết quả |
|---|---|
| Xác nhận rót 0 mà không chọn "Rót xong" | 422 `MES_QTY` |
| Xác nhận rót ở bồn chưa tới chặng cuối / bồn có lô QA loại / kho đặt chặn lô chưa QA | Chặn như cửa Sổ đóng gói — hai cửa rút qua CÙNG `mes_tank_take` kind `DRAW` (`MES_NOT_FINAL` · `MES_QA_REJECTED` · `MES_QA_BLOCK`) |
| Xác nhận rót khi bồn đang có trang Sổ đóng gói mở | 409 `MES_RUN_OPEN` — lượng rót khai lúc đóng trang sổ đó (không rút hai cửa một lúc) |
| "Rót xong" (ở mẻ / bồn, hoặc ô tick lúc đóng trang sổ) mà bồn còn dư | Phần dư ghi `DISCARD` lý do "Rót xong — phần còn lại trong bồn", bồn về trống (`mes_tank_finish` — một hàm cho cả hai cửa) |
| Dịch của mẻ ở mọi bồn về 0, QA bồn đạt, phiếu đã đóng | Tình trạng `done` "Xong" (`mes_batch_stage` thêm tham số `p_empty`; phiếu chưa đóng vẫn là "Chờ đóng phiếu") |
| Gỡ QA bồn không ghi lý do | 422 `MES_REASON`; có lý do ⇒ lô về "Chờ QA", mẻ về "Chờ QA bồn" |
| Huỷ chuyển — sau lần chuyển chưa có thao tác nào | Dịch về đúng lô cũ ở bồn nguồn (giữ lúc nạp · hạn lưu · chặng · QA); lô ở bồn đích do lần chuyển tạo ra bị xoá; hai dòng chuyển rời sổ bồn sang `tank_fill_void` (`kind = 'TRANSFER'`, kèm bồn nguồn) |
| Huỷ chuyển — dịch đã chuyển tiếp / rót / xả / điều chỉnh | 409 `MES_NOT_LAST` (chỉ gỡ bước cuối) |
| Huỷ chuyển — chặng đích cần QA và QA đã kết luận ở đó | 409 `MES_QA_DONE` — gỡ QA bồn trước |
| Huỷ chuyển — bồn nguồn nay chứa mã khác / hết chỗ | 409 `MES_MIX_MATERIAL` / `MES_OVER_CAPACITY` |
| Xả bỏ bấm nhầm | Không có lối gỡ (user chốt) — Điều chỉnh mức kèm lý do |

**Trang mẻ — bước bồn nằm trên DẢI BƯỚC + NÚT ĐẦU TRANG (2/12 chiều, user bác bản đầu).** Bản đầu dựng một khối "Dịch của mẻ" riêng dưới dải số (bảng bồn + ba cột nút); user: "dịch của mẻ là cái gì? Phiếu nào thì vào phiếu đó — theo các bước công đoạn của quy trình bồn của mã BTP đó thôi, bổ sung thêm các bồn phía sau nữa là xong, sao lại tách thành mảng bên dưới rối rắm". Nay KHÔNG có khối riêng:
- **Dải bước** của mẻ nối thêm các chặng sau của quy trình (của đúng phiếu: Base hoặc Dịch) rồi **Rót**: … QA bồn · Đóng phiếu · Đệm · Asep · Asep hoà chung · Rót. Chặng dịch đã tới = ✓ (đang giữ dịch thì kèm số lít); chặng phải chuyển tới = đang tới (sau khi QA bồn đạt); dịch ra khỏi bồn hết ⇒ mọi chặng + Rót ✓. Dải cho xuống dòng; dải trên 9 bước thì bước đã xong chỉ còn dấu ✓ ở màn dưới 1536 px.
- **Nút đầu trang**: việc TỚI LƯỢT ở bồn đang giữ dịch của mẻ — "QA bồn", "Chuyển sang <tên chặng kế>", "Xác nhận rót" — đứng ngoài như mọi bước khác (dịch ở nhiều bồn thì kèm mã bồn). Việc chưa tới lượt, Xả bỏ, Điều chỉnh mức, Sổ bồn và In lại tem (mẻ đã nạp) nằm trong ⋮. Người xem đang có nút "Đóng phiếu" tới lượt thì nút đó giữ vai nút chính (một nút nền xanh; điện thoại chỉ một nút ngoài ⋮).
- **Nút "Quay lại"** (ngoài ⋮ trên máy tính) mở form liệt kê mọi bước gỡ được, bước làm sau cùng ở trên: mở lại phiếu · gỡ QA bồn · huỷ chuyển · huỷ nạp bồn · bỏ duyệt QA · bỏ duyệt · huỷ dòng cấp; bước chưa gỡ được in lý do ("gỡ … trước") thay cho nút.
- Dải "Mẻ dịch / Mẻ BTP" đứng một hàng riêng dưới 1536 px (trước: 1280) — hàng đầu trang nhường chỗ cho nút.

**Màn Bồn.** Khung chi tiết của bồn bày ba hàng nút có chữ: Việc kế tiếp · Quay lại · Khác (trước: giấu trong ⋮).

**Sổ đóng gói.** Form Giờ kết thúc của trang gắn bồn có ô "Rót xong" (`finish` ⇒ `mes_close_run` gọi `mes_tank_finish`).

Lưới: `backend/tests/unit/mesWorkOnBatch.test.ts` (8 ca) · gói 65 [18a–18f] (gỡ QA · huỷ chuyển + chuyển lại · không huỷ được khi đã chuyển tiếp · rót chưa tới chặng cuối · xác nhận rót · rót xong · tình trạng done). Nghiệm thu tại máy bằng vai Phó phòng QA + QA chế biến (16 phép, 1280 + 390). Chưa có phép DB cho `MES_RUN_OPEN` và `MES_QA_DONE` (test đơn vị khoá chữ trong hàm).

## KỊCH BẢN THỬ TRÊN KHO CBBV + 4 CHỖ SỬA (1/12 tối — user: "chạy test với dữ liệu và tất cả các tình huống… giữ lại kết quả các giai đoạn")

Chạy bằng vai thật (QA chế biến · Giám sát kho NVL · Trưởng ca · Phó phòng QA) trên đúng cấu hình hai mẻ user đang làm (BTP 4112321412 + dịch 4112321412.1, quy trình "3 Bồn Asep", kho không định mức, chặn theo bước). 60 phép "tình huống → kết quả", đối chiếu số bằng cách tính lại (tồn tem = nhập − Σ cấp · mức bồn = Σ sổ bồn).

| Tình huống | Kết quả |
|---|---|
| Chọn bồn chặng sau đang ĐẶT làm bồn chặng đầu cho mẻ chưa nạp mang mã khác | **409 `MES_MIX_MATERIAL` ngay lúc chọn** (migration `20261201d_mes_stage_tank_reserved`) — trước đó chọn được, tới lúc chuyển bồn mới bị chặn, khi đó bồn các chặng sau đã khoá ⇒ dịch kẹt. Ô chọn của form Gắn bồn khoá sẵn bồn đó ("đã đặt cho mã …"). Lưới: gói 65 [15b2] · `tests/unit/mesStageTankReserved.test.ts` |
| Nạp bồn | Ô lượng gõ theo **LÍT** (3.000 KG × 0,97 = 2.910 L). Không có chặn "nạp quá lượng mẻ" — chỉ chặn sức chứa bồn (tính cả phần mẻ khác đã đặt) |
| Sổ đóng gói rút dịch | Khai lượng rút khi **đóng** trang sổ; trang đang mở không sửa lượng rút. Bồn hoà chung chứa hai mã ⇒ rút chia theo tỷ lệ lượng còn |
| Mẻ sau QA bồn | Bước của mẻ là "Chờ đóng phiếu" dù dịch đang ở bồn đệm / Asep / hoà chung / đang rót. Trang mẻ nay in **"Đang ở <bồn> <lít>"** ở ô Bồn; danh sách mẻ chưa có cột này |
| Mẻ đã nạp bồn | Nút "Nạp BTP vào bồn" đổi thành "Nạp thêm vào bồn" trong ⋮ (không còn đứng cạnh nút của bước đang tới) |
| Trang mẻ dịch | Dải chỉ còn nhãn **MẺ DỊCH** + link "Mẻ BTP <mã lô> →"; **Gắn vào / Gỡ khỏi mẻ BTP nằm trong ⋮** (user: "muốn gỡ liên kết thì dùng action"). Mã lô ở đầu trang không còn bị cắt "…" trên máy tính |
| Màn Bồn trên điện thoại | Mặc định **bản vẽ 2D thu vừa màn** (user xem rồi chốt "trên điện thoại tôi cần giao diện như thế này thôi"): thấy hết bồn không phải rê, bản vẽ sát mép trên, "Vừa màn" chừa cột nút bên phải, bỏ ô "Đến bồn". Nút ở dải lọc đổi sang **lưới thẻ hai cột** (`TankTile`: chữ cỡ thường, nút việc trên thẻ) cho ai cần đọc số |
| Đường nối hai bồn CÙNG HÀNG (Asep 1 / Asep 2 → Asep hoà chung) | Ống ra ở đáy bồn nguồn, chạy ngang ngay DƯỚI hàng bồn, đi lên mép dưới bồn đích; nhiều bồn đổ về một bồn thì nhập làm một ống; nhãn mẻ nằm trên ống sát bồn nguồn (`linkPath`, test `tankFlow.test.ts`). Trước đó đường ngang đâm xuyên bồn đứng giữa, nhãn đè lên bồn |
| Danh sách mẻ — mẻ dịch đi với mẻ BTP nào | Mẻ dịch xếp NGAY DƯỚI mẻ BTP nó gắn vào (khoá xếp ở `mes_batch_page`: mẻ dịch mượn ngày + mã của mẻ BTP — migration `20261201f`); cả cụm có vạch cam bên trái, dòng mẻ dịch có nét gấp ↳ + nền nhạt. Mẻ BTP nằm ở trang khác hoặc bị lọc mất thì mẻ dịch đứng như dòng thường (vẫn có nhãn "Dịch") |
| Đầu mũi tên của ống trên sơ đồ bồn | Tam giác nhỏ góc bo, rộng 2,6 lần nét ống, đặt nối tiếp đầu ống; ống dừng cách bồn đích `LINK_TIP` để mũi không đè thẻ bồn (trước là tam giác đặc rộng 5 lần nét — user: "thô quá"); test khoá ≤ 3 lần |
| Danh sách mẻ — dịch đang ở đâu | Ô "Còn trong bồn" in thêm mã bồn đang giữ dịch (`mes_batch_page.now_tanks`, migration `20261201e`); Excel có cột "Đang ở bồn" |
| Sổ đóng gói — ô chọn bồn | Bồn TRỐNG mà các mẻ đang mở chỉ chọn cho chặng chưa phải cuối (Asep 1, Asep 2) không hiện nữa; bồn mẻ nào đó chọn cho chặng cuối, và bồn chưa mẻ nào chọn, hiện như cũ (`tanksNotDrawable`) |
| Nạp bồn nhiều hơn phần còn lại của mẻ | Form nhắc màu vàng "Nhiều hơn phần còn lại của mẻ … L", vẫn cho nạp (số đo thật ở bồn có thể lệch) |
| Quét tem đã cấp hết | 409 `PALLET_EMPTY` "Tem … đã cấp hết, không còn tồn — lấy tem khác" (trước: "Không tìm thấy tồn của tem") |

**Dữ liệu thử để lại ở CBBV (staging)** — xoá bằng `cycle in ('101','109')` của tháng 12/2026 + tem NVL chu kỳ 99: bồn mới TRON3 · TRON4 · TRON5 · BD66 · ASEP1 · ASEP2 · ASEP3 (kho trước đó KHÔNG có bồn Asep nào nên hai mẻ của user không đi quá bước in tem được); 10 tem NVL (3 mã của mẻ dịch trước đó tồn 0); chu kỳ 101: mẻ 1 đang rót ở bồn hoà chung · mẻ 2 ở Asep 1 / Asep 2 · mẻ 3 ở bồn đệm (dịch chia hai bồn) · mẻ 4 chờ QA bồn · mẻ 5 cấp NVL dở / check đổ bồn 1/2 · mẻ 6 vừa lập, thiếu mẻ dịch; chu kỳ 109: mẻ 1 QA loại · mẻ 2 đã huỷ.

**Bốn mục đề xuất user đồng ý (1/12 tối) đã làm** — xem bốn dòng cuối của bảng. Chưa có phép kiểm DB thật cho ô chọn bồn của Sổ đóng gói với bồn trống (gói 65 [15b2] và phần này chưa chạy vì hạn mức ngày).

## THÁNG SX — CHU KỲ · SỐ MẺ · MÃ LÔ ĐẾM LẠI MỖI THÁNG (1/12 — user: "mỗi tháng sẽ reset về chu kỳ cũ" · "tháng dương lịch ngày SX, nhưng có thể tự gõ, thêm thông tin tháng năm SX để chọn" · "chấp nhận mã lô trùng giữa các tháng, không thêm vào mã lô vì SAP là như thế" · số mẻ dịch GIỮ đếm riêng; migration `20261201c_mes_month_period`)

Mỗi mẻ mang **tháng SX** `production_batch.prod_period` dạng `YYYY-MM`. Chu kỳ, số mẻ và mã lô chỉ duy nhất **trong một tháng SX** của một kho (trước 1/12: duy nhất mãi mãi trong kho ⇒ tháng sau dùng lại chu kỳ thì số mẻ nối tiếp và mã lô bị chặn trùng).

| Tình huống | Kết quả |
|---|---|
| Mở mẻ, không đụng ô Tháng SX | Tháng SX = tháng dương lịch của ngày sản xuất; đổi ngày sang tháng khác thì ô đi theo |
| Người mở mẻ tự chọn Tháng SX (vd ngày 01/01 nhưng tính vào tháng 12) | Lưu đúng tháng đã chọn; từ đó ô không đi theo ngày nữa. Danh sách và trang mẻ in "T12/2026" cạnh ngày vì khác tháng của ngày |
| Tháng mới, dùng lại chu kỳ cũ | Số mẻ kế tiếp về 1 (mẻ BTP và mẻ dịch mỗi loại một dãy như cũ) |
| Mã lô tháng này trùng mã lô tháng trước (cùng chu kỳ + số mẻ + bồn đầu) | Nhận. Mã lô KHÔNG mang tháng (theo SAP); hai mẻ phân biệt bằng tháng SX / ngày SX |
| Cùng tháng SX + chu kỳ + số mẻ + loại mẻ | 409 `BATCH_NO_DUP` (thông báo nêu tháng) |
| Cùng tháng SX, trùng mã lô (kể cả mẻ đã huỷ) | Chặn `MES_CODE_USED` |
| Sửa Tháng SX của mẻ chưa nạp bồn | Được nếu tháng đích chưa có mã lô / số mẻ đó. Mã lô không đổi nên tem đã in còn dùng. Đã nạp bồn ⇒ khoá như chu kỳ / số mẻ |
| Mẻ dịch mở từ một mẻ BTP, không khai tháng | Đi theo tháng SX của mẻ BTP |
| Quét tem pallet tại bồn (không biết mẻ) mà có hơn một mẻ đang mở cùng mã lô | Lấy mẻ CHƯA nạp bồn trước, rồi tháng SX mới nhất |
| Báo cáo NVL → Theo chu kỳ | Một dòng chọn / (chu kỳ, tháng SX). Lối tắt không kèm tháng (từ sơ đồ bồn) ⇒ tháng mới nhất có chu kỳ đó |
| Dữ liệu thô lọc theo chu kỳ | Kèm `prod_period` thì chỉ lấy tháng đó (sheet thô của báo cáo chu kỳ gửi kèm); màn Dữ liệu thô vốn có khoảng ngày |

- **Một chỗ chốt tháng:** hàm DB `mes_period(tháng, ngày)` (vắng tháng ⇒ tháng của ngày; sai dạng ⇒ `MESERR:PERIOD`). Trigger `trg_production_batch_period` điền tháng cho cửa ghi nào quên. FE chỉ lấy sẵn + in: `utils/prodPeriod.ts`.
- **Chỉ mục:** `production_batch_period_code_uq (warehouse_id, prod_period, batch_code)` thay ràng buộc `(warehouse_id, batch_code)`; `production_batch_cycle_no_uq` thêm `prod_period`.
- **Hàm đổi theo:** `mes_next_batch_no` (thêm `p_period`) · `mes_batch_create` · `mes_batch_identity` · `mes_batch_update` · `mes_batch_set_stage_tanks` (cặp "cùng chu kỳ + số mẻ" chỉ tính trong cùng tháng) · `mes_cycle_list` · `mes_cycle_report(p_wh, p_cycle, p_period)` · `mes_consumption_raw` · `mes_batch_page`.
- **API:** `prod_period` ở mở mẻ / sửa mẻ / `next-code` / `cycles/report` / `consumption-raw` (tuỳ chọn, dạng `YYYY-MM`).
- **Cửa mới đụng tới chu kỳ / số mẻ / mã lô phải lọc kèm `prod_period`** — tìm mẻ theo mã lô không còn ra một mẻ duy nhất.
- Lưới: gói 65 mục [17] (7 phép) · `backend/tests/unit/prodPeriod.test.ts` (hàm thuần + khoá từng cửa: migration, API, form, báo cáo).
- Chưa làm: màn Dữ liệu thô chưa có ô chọn tháng SX riêng (đang dựa khoảng ngày); thẻ bồn / sơ đồ bồn in "CK · Mẻ" không kèm tháng.

## HUỶ NẠP BỒN + GẮN BỒN TRÊN SƠ ĐỒ (1/12 đêm — user: "muốn sửa gỡ lại bước trước" · "ok làm theo đề xuất" · "bấm Gắn bồn hiện luôn quy trình bồn để gắn trực tiếp; gắn luôn bồn cho mẻ dịch liên quan"; migration `20261201b_mes_unfill`)

**Huỷ nạp bồn** = huỷ GHI NHẬN nạp khi nạp nhầm / sai bồn (không phải đổ dịch — đổ dịch là "Xả bỏ").

| Tình huống | Kết quả |
|---|---|
| Mẻ chỉ có dòng nạp, lô còn đủ lượng đã nạp, QA bồn chưa kết luận | Huỷ được (bắt buộc lý do ≥ 3 ký tự). Dòng nạp + lô rời sổ bồn, chép sang `tank_fill_void` (ai nạp, lúc nào, bao nhiêu, ai huỷ, lý do) |
| Dịch đã chuyển / rút / điều chỉnh / xả | Chặn `MES_NOT_INTACT` |
| QA bồn đã kết luận (đạt / không đạt) | Chặn `MES_QA_DONE` — QA đổi về "Chờ QA" rồi mới huỷ |
| Mẻ chưa nạp | `MES_NOT_FILLED` |
| Sau khi huỷ | Mẻ như chưa nạp: sửa được bồn mọi chặng, sổ nguyên liệu mở lại (cấp thêm / huỷ dòng cấp), tem pallet đã quét bị xoá — quét lại rồi mới nạp |

- Quyền riêng `production.unfill` (cấp cho chức danh có `approve_lead` hoặc `off_route`: Trưởng ca, Giám sát kho, Quản lý kho toàn quốc, Phó phòng QA). API `POST /wms/production/batches/:id/unfill { reason }`; hàm `mes_batch_unfill`. Nút trong ⋮ của trang mẻ; khối "Sổ nạp / rút" in lịch sử huỷ nạp (`fill_voids`).
- **Ngoại lệ của "sổ bồn chỉ ghi thêm":** dòng nạp bị huỷ được CHUYỂN sang sổ `tank_fill_void` (chỉ ghi thêm) thay vì ghi dòng đảo, vì ~20 hàm / báo cáo hiểu "mẻ có dòng FILL = đã nạp" — giữ một nghĩa đó. Không có lối sửa / xoá nào khác trên sổ bồn.

**Form "Bồn của mẻ" vẽ theo quy trình** (`StageTanksSheet` + `utils/batchTankPlan.ts`): các ô xếp từ trên xuống theo tầng (tầng = quãng đường dài nhất từ ô đầu), cột Base = mẻ BTP, cột Dịch = mẻ dịch gắn với nó, ô Hoà chung một ô cho cả cặp, mũi tên kèm tên máy. Chọn bồn ngay trong ô. Lưu một lần: mỗi mẻ ghi qua cửa của chính nó (bồn chặng đầu `mes_batch_update`, chặng sau `mes_batch_set_stage_tanks`); ô Hoà chung ghi cho cả hai mẻ. Mẻ BTP có nhiều mẻ dịch ⇒ chọn mẻ dịch đang xem bằng nhãn ở đầu form. Mẻ dịch có số mẻ + mã lô RIÊNG (thêm "-D"); cặp nối nhau bằng `parent_batch_id`, chỉ ghép khi cùng `route_id`. API chi tiết mẻ trả `route_view` (ô + mũi tên + bồn ghim).
- Lưới: gói 65 mục [16] (6 phép) · `backend/tests/unit/batchTankPlan.test.ts`.

## TRANG MẺ GỌN LẠI + MỘT NÚT "GẮN BỒN" (1/12 tối — user: "từ phiếu theo dõi trở xuống thể hiện dạng expand, mặc định đóng"; "nút gắn bồn đem ra ngoài, gom chọn bồn trộn trong đó luôn, bỏ action sửa bồn"; "diễn giải đưa vào tooltip")

- **Khối phụ đóng sẵn:** Phiếu theo dõi · Nhật ký cấp nguyên liệu · Ra bồn · Sổ nạp / rút là `CollapseSection defaultOpen={false}` ở mọi cỡ màn; thanh tiêu đề in số tóm tắt ("1/2 đã đóng", "5 dòng"). Bảng Nguyên liệu của mẻ luôn mở.
- **Nút "Gắn bồn"** (`batch-stage-open` trong ô Bồn của hàng thông số; điện thoại `batch-stage-open-m` cạnh dòng tóm tắt — không nằm trong khối thu gọn). Mở form **Bồn của mẻ** (`StageTanksSheet`): dòng đầu là chặng ĐẦU (bồn trộn — ghi qua `mes_batch_update`, quyền sửa mẻ, tới khi mẻ có dòng sổ bồn), các dòng sau là bồn chặng sau (`mes_batch_set_stage_tanks`). Lưu: chặng đầu trước rồi chặng sau; lỗi ở bước sau thì form báo đỏ, bấm Lưu lại chỉ ghi phần còn lại.
- **Bỏ action "Sửa / đổi bồn"** → "Sửa mẻ" (ngày · máy · ca · kế hoạch · chu kỳ · số mẻ); form Sửa mẻ không còn ô bồn.
- **Diễn giải vào ⓘ:** `FormSheet` — mô tả dài hơn 60 ký tự vào nút ⓘ cạnh tiêu đề (cả app); `TipNote` (nhãn ngắn + ⓘ) thay đoạn chữ xám dưới ô nhập; Cài đặt MES dùng `SettingRow.tip`; trang mẻ: "không định mức" / "Đã khoá" là nhãn nhỏ có tooltip.
- Lưới: `backend/tests/unit/batchDetailLayout.test.ts`.

## BỒN CÁC CHẶNG SAU CHỌN TRÊN MẺ (1/12 — user: "phải xử lý ở Mẻ … tại bước in tem QR là phải chọn xong bồn rồi. Không cho sửa nếu đã đổ vào bồn"; migration `20261201_mes_stage_tanks`)

| Tình huống | Kết quả |
|---|---|
| Mở mẻ | Chỉ chọn bồn chặng ĐẦU (Trộn) — như cũ (`production_batch_tank`, giữ chỗ, ghép mã lô) |
| Trang mẻ, trước khi in tem | Nút "Gắn bồn" → form "Bồn của mẻ": chọn bồn cho TỪNG chặng sau (Đệm, Asep…); một chặng nhiều bồn; chỉ bồn đúng loại / đúng ô ghim. Quyền: Mở mẻ hoặc QA duyệt phiếu |
| In tem khi còn chặng chưa có bồn | Chặn `MES_STAGE_TANKS` (nút In tem khoá, ghi rõ chặng thiếu). In LẠI tem cũ không xét — mẻ đang chạy dở không kẹt |
| Một bồn chọn hai lần trong CÙNG mẻ (hai chặng, lặp, trùng bồn chặng đầu) | Chặn `MES_DUPLICATE` |
| Mẻ KHÁC đang mở cũng chọn bồn đó | Lưu được, chỉ BÁO (không giữ chỗ; sức chứa kiểm lúc chuyển). Cặp mẻ BTP ⇄ mẻ dịch của nhau dùng chung bồn hoà chung thì không báo |
| Chuyển bồn tới bồn đúng chặng nhưng không nằm trong bồn đã chọn | Chặn `MES_NOT_PLANNED`; form Chuyển chỉ đưa ra bồn đã chọn. Lối thoát khi bồn đã chọn hỏng: quyền "Ngoài quy trình" + lý do (ghi `off_route`) |
| Mẻ đã đổ vào bồn (có dòng sổ bồn) | Không sửa bồn các chặng sau (`MES_FILLED`); form chỉ xem |
| Mẻ chưa khai bồn chặng sau nào (mở trước 1/12 / kho không in tem) | Chuyển bồn theo luật cũ (bồn nào đúng chặng cũng được) |

- Bảng `production_batch_stage_tank (batch_id, node_id, tank_id)`; hàm `mes_batch_stage_nodes` · `mes_batch_stage_missing` · `mes_batch_set_stage_tanks`; cổng `mes_batch_gate.stage_missing`; `mes_batch_labels` + `mes_tank_transfer` kiểm. JS cùng luật: `routeStageNodes` (`backend/src/utils/tankRoute.ts`).
- API: `POST /wms/production/batches/:id/stage-tanks`; chi tiết mẻ trả `stage_plan` + `stage_locked`; `GET /tanks/:id/targets` trả `planned` + `source.plan_enforced`.
- FE: `components/wms/production/StageTanksSheet.tsx`; nút "Gắn bồn" trong ô Bồn của hàng thông số.
- Lưới: gói 65 mục [15] (6 phép) · `backend/tests/unit/stageNodes.test.ts`.

## SƠ ĐỒ BỒN THEO QUY TRÌNH · ĐƯỜNG NỐI · GỐC TÍCH (1/12 — user: "sắp xếp bồn từ trên xuống theo quy trình, bồn được chọn có đường nối tới lúc hoàn thành thì ngắt; nhìn vào bồn biết trạng thái, biết gốc tích đường đi của BTP realtime")

- **Xếp hàng theo chặng:** `GET /wms/production/tanks` trả thêm `stage_rank` cho từng bồn = độ sâu của LOẠI BỒN trong các quy trình đang dùng (`routeTypeRanks`, lấy độ sâu lớn nhất). Sơ đồ (`utils/tankMapLayout.ts` → `layoutTanks`) xếp mỗi chặng một hàng từ trên xuống, có nhãn tên loại bồn; loại bồn không thuộc quy trình nào đứng hàng cuối. Khu đã có người kéo tay (bồn có `map_x`) GIỮ bản vẽ tay — muốn về xếp theo quy trình thì bỏ ghim.
- **Đường nối:** mỗi lô đang trong bồn mang `path` = các lần Nạp + Chuyển tới của MẺ đó (đọc sổ bồn `tank_movement`, hàm thuần `batchTankPaths`; nạp / chuyển nhiều đợt gộp một bước). Sơ đồ vẽ một đường cho mỗi cặp bồn nguồn → đích (`tankLinks`), có nhãn mẻ + máy trên đường chuyển. Chỉ tính mẻ CÒN lô đang hoạt động ⇒ mẻ rút hết (đóng gói / xả bỏ) thì mọi đường của mẻ tự mất.
- **Sơ đồ là REALTIME (2/12, user chốt):** hình bồn chỉ vẽ dịch đang có thật. Mẻ sắp vào (kế hoạch) chỉ hiện khi bật nút "Sắp vào N". Mặc định KHÔNG vẽ đường nào. Bấm một bồn (hoặc rê chuột) ⇒ vẽ đường của NHÓM MẺ đang có dịch trong bồn đó — mẻ BTP + các mẻ dịch gắn vào nó (`parent_batch_id`), nên bấm bồn nào của nhóm cũng ra cả quy trình. Đường đi là QUÁ KHỨ: nét đứt xám, đứng yên, nhãn viền đứt (không còn ống xanh có dòng chảy). Các bồn LÚC NÀY đang giữ dịch của nhóm thì sáng, bồn khác mờ — kể cả bồn nguồn nay đã chứa mẻ khác. Luật ở hàm thuần `focusTanks` (`tankMapLayout.ts`, test `tankFlow.test.ts`). Đường giữ tới khi bấm bồn khác hoặc "Ẩn đường đi". THAO TÁC: bấm một lần = làm sáng bồn + vẽ đường; bấm LẦN NỮA vào chính bồn đó (nháy đúp) mới mở chi tiết. Cùng lúc vẽ ĐƯỜNG SẮP ĐI (kế hoạch) bằng nét chấm màu hổ phách: từ bồn đang giữ dịch tới các bồn đã chọn trên mẻ cho những chặng sau (BE `routeAhead` đọc `production_batch_stage_tank` + sơ đồ quy trình của mẻ, trả `ahead` trên từng lô); đoạn dịch đã đi rồi không lặp lại.
- **Form Chuyển bồn (2/12):** lượng điền sẵn = cả bồn; bồn đích đã khai trên mẻ cho ĐÚNG CHẶNG KẾ thì tự chọn (`tankTargets` tính `planned` theo chặng kế của từng lô, không gộp mọi chặng sau). Nhãn bước kiểm: "Check trước khi đổ bồn trộn".
- **Gốc tích:** thẻ bồn (từ mức phóng 60%) và khung chi tiết bồn in `TR-01 + TR-02 → BD-01 → AS-01` (`pathText`): các bồn nạp đầu nối bằng " + ", rồi các bồn chuyển tới; tính tới bồn đang xem.
- **Realtime:** không thêm kênh — dữ liệu nằm trong danh sách bồn (`prod-tanks`, đã nghe `tank_lot` / `production_batch` / `production_tank`).
- Test: `backend/tests/unit/tankFlow.test.ts` (12 phép).

## TRANG ĐỊNH MỨC GOM THEO MÃ (1/12 — user: "hiển thị Mã BTP, expand thì thấy các công thức; lọc nhanh mã chưa có định mức")

- Mỗi dòng một MÃ (mã BTP, mã dịch ngay dưới mã cha), kể cả mã CHƯA có công thức; bấm dòng mở các công thức của mã; nút "Thêm công thức" trên dòng mở form sẵn đúng mã.
- Chip lọc Tất cả / Chưa có công thức / Đã có. "Chưa có" = không có công thức ĐANG DÙNG — cùng điều kiện form Mở mẻ chặn.
- Gom + lọc ở hàm thuần `frontend/src/utils/recipeCoverage.ts` (test `backend/tests/unit/recipeCoverage.test.ts`). Danh sách mã lấy từ `GET /wms/production/btp-routes` (không thêm route).

## KHÔNG CÓ CÔNG THỨC ⇒ KHÔNG MỞ MẺ · FORM IN "CÒN THIẾU GÌ" (30/11 f — user chốt)

- Mã (BTP hoặc dịch) chưa có công thức đang dùng ⇒ form Mở mẻ chặn: băng đỏ `batch-no-recipe` chỉ chỗ khai (Sản xuất (MES) → Định mức). Kho không định mức cũng cần công thức (chỉ danh sách mã). Sửa mẻ không xét lại.
- Mọi điều kiện của nút lưu nằm ở MỘT hàm thuần `frontend/src/utils/batchOpenBlockers.ts`; form in danh sách đó (`batch-blockers`, "còn N việc"). Thêm điều kiện mới ⇒ thêm vào hàm này, không thêm vào `canSave`.
- Lúc mở mẻ chỉ chọn bồn của CHẶNG ĐẦU (vd Trộn); bồn Đệm / Asep chọn lúc chuyển bồn — form ghi rõ (`batch-first-step-only`).
- Máy chủ chặn cùng luật từ 16/12: `mes_batch_create` trả 409 `MES_NO_RECIPE`. Gói QA không kiểm về công thức thì gắn công thức không dòng cho mã của mình (`blankRecipe` trong `scripts/qa/lib.mjs`).

## THIẾU MẺ DỊCH ⇒ CHẶN NẠP BỒN · MỘT MẺ BTP NHIỀU MẺ DỊCH (30/11 c — user chốt 5 lựa chọn; migration `20261130c_mes_dich_block_multi`)

Năm lựa chọn mình tự đặt hôm 30/11, user trả lời từng cái — **đây là luật đang hiệu lực, thay các dòng trái ý ở hai mục 30/11 bên dưới**:

| # | Tình huống | Kết quả (user chốt) |
|---|---|---|
| 1 | Mã BTP có cờ "yêu cầu mẻ dịch", mẻ BTP chưa có mẻ dịch nào đang mở | **CHẶN NẠP BỒN**: `mes_tank_fill` ⇒ 409 `MES_NOT_READY` kèm lý do; nút Nạp bồn khoá, dòng "Mẻ dịch" đỏ ghi "chưa nạp bồn được". Điều kiện nằm ở `mes_batch_gate.fill_blockers`, áp MỌI kho (không phụ thuộc cờ luồng chặt). Gỡ chặn: mở / gắn mẻ dịch, hoặc QA tắt yêu cầu trên mẻ |
| 2 | Ai tắt "mẻ này không cần dịch" | giữ: quyền `approve_qa` |
| 3 | Một mẻ BTP gắn mấy mẻ dịch | **NHIỀU** — bỏ `MES_HAS_DICH` ở `mes_batch_create` và `mes_batch_link_parent`; trang mẻ BTP liệt kê mọi mẻ dịch + nút "Mở thêm mẻ dịch"; ô "Thuộc mẻ BTP" / "Gắn vào mẻ BTP" hiện cả mẻ BTP đã có mẻ dịch. Lúc mở kèm vẫn mở một mẻ dịch, các mẻ sau mở từ trang mẻ |
| 4 | Huỷ mẻ BTP đang có mẻ dịch | giữ: mọi mẻ dịch được gỡ ra đứng riêng, vẫn mở |
| 5 | Số mẻ trong một chu kỳ | giữ: mẻ BTP và mẻ dịch đánh số riêng |

Chưa hỏi lại: chặn ở NẠP BỒN của mẻ BTP (mình chọn điểm sớm nhất; phương án kia là chỉ chặn lúc rót). Gói 65 [4c] [4f] [12a] [14i0]–[14k].

## QUYỀN "KHAI MÃ DỊCH" · EXCEL · GẮN MẺ DỊCH RỜI (30/11 b — user: "chức năng ở MES này thì có admin và Phó phòng QA, Trưởng phòng QA làm được thôi"; migration `20261130b_mes_dich_perm_link`)

- **Quyền `production.manage_dich`** gác 4 trường MES của mã hàng: `liters_per_kg` · `dich_parent_id` · `dich_default` · `dich_required`. Cấp cho **Phó phòng QA** và **Trưởng phòng QA** (chức danh hiện tên "QA Manager"); superadmin có sẵn. Chức danh khác (kể cả Quản lý kho toàn quốc có Cài đặt MES, NV SAP có quyền Mã hàng) chỉ XEM.
- **Mọi cửa ghi cùng một luật** — cả ba cuối cùng đều chạy `createMaterial` / `updateMaterial` + `mesFieldsOf` + trigger `material_dich_guard`:
  1. Form Mã hàng (`POST/PUT /masterdata/materials`): thân có một trong 4 trường mà thiếu quyền ⇒ 403. Form không gửi 4 trường khi người dùng thiếu quyền (ô khoá, có dòng nói cần quyền nào).
  2. Cửa của Sản xuất — người khai KHÔNG cần quyền Mã hàng: `POST /wms/production/btp/:materialId/dich-codes` (thêm mã dịch; loại hàng · đơn vị · nhà sản xuất chép theo mã BTP) · `PUT /wms/production/dich-codes/:id` (tên · quy đổi · đặt mặc định) · `PUT /wms/production/btp/:materialId/mes` (quy đổi + cờ yêu cầu). Ba hàm chỉ dựng thân yêu cầu rồi gọi lại hai hàm của Mã hàng. Màn: Cài đặt MES → "Quy trình theo mã" → bút ở cuối dòng (form "Mã bán thành phẩm — …": quy đổi · mã dịch · cờ · quy trình; phần quy trình vẫn theo quyền `configure`), và khối "Mã dịch" trong form Mã hàng.
  3. Excel Mã hàng: 4 cột `1 KG = ? L` · `Mã dịch của mã BTP` (khai bằng MÃ của mã cha) · `Mã dịch mặc định (1/0)` · `Yêu cầu mẻ dịch (1/0)`. File có ô nào trong 4 cột mà người nạp thiếu quyền ⇒ cả file không ghi. Mẫu tải về chỉ có 4 cột này khi người tải có quyền. Mã dịch MỚI ghi sau cùng (sau lượt cập nhật) để trigger thấy mã cha đã là BTP.
- **Gắn / gỡ mẻ dịch rời** — `POST /wms/production/batches/:id/dich-parent { parent_batch_id | null }` (quyền `open_batch`), hàm DB `mes_batch_link_parent`. Luật gắn = luật lúc mở kèm: cùng kho · mã dịch thuộc mã BTP của mẻ · **cùng quy trình bồn** (khác quy trình ⇒ 422, huỷ mẻ dịch rồi mở lại từ mẻ BTP). Màn: trang mẻ dịch, dòng "MẺ DỊCH …" có nút "Gắn vào mẻ BTP" (liệt kê mẻ BTP đang mở của mã cha chưa có mẻ dịch) hoặc "Gỡ khỏi mẻ BTP".

| # | Tình huống | Kết quả |
|---|---|---|
| 1 | Trưởng phòng QA (không có quyền sửa Mã hàng, không có Cài đặt MES) mở mã BTP ở Cài đặt MES | thêm mã dịch, sửa quy đổi, tick cờ được; phần quy trình bồn chỉ xem |
| 2 | Quản lý kho toàn quốc (có Cài đặt MES) mở cùng form | quy đổi + cờ khoá, không có khối thêm mã dịch, có dòng "cần quyền Khai mã dịch"; quy trình bồn sửa được |
| 3 | Người có quyền Mã hàng nhưng thiếu `manage_dich` gửi quy đổi lít / mã dịch qua API hoặc Excel | 403 (API) · cả file không ghi (Excel); sửa ô khác của mã vẫn được |
| 4 | Excel: mã cha là NVL · mã cha là một mã dịch · quy đổi ngoài 0–100 | nêu từng dòng, cả file không ghi |
| 5 | Excel đặt một mã dịch là mặc định | mã đang mặc định của cùng mã cha nhường (dù có mặt trong file hay không) |
| 6 | Gắn mẻ dịch rời vào mẻ BTP đã có mẻ dịch | gắn được (30/11 c: một mẻ BTP nhiều mẻ dịch) |
| 7 | Gắn mẻ dịch vào mẻ BTP của mã khác / vào một mẻ dịch / gắn một mẻ BTP | 422 `MES_DICH` · 404 · 422 `MES_KIND` |
| 8 | Gỡ mẻ dịch | đứng riêng, mẻ BTP nhận được mẻ dịch khác |

Gói 65 mục [14] (11 phép). Dữ liệu staging 30/11: 4 mã BTP đang có khai tạm 1 KG = 0,9 L; 3 bồn CBBV "BD…" nhận loại Đệm.

## MÃ DỊCH CON · MẺ DỊCH ĐỨNG RIÊNG · BỒN TÍNH LÍT · HẠN LƯU THEO MẺ (30/11 — user xem màn 29/11 rồi chốt lại; migration `20261130_mes_dich_child_liters`)

**Đọc mục này TRƯỚC mục 29/11 bên dưới — nó THAY các phần: "mã dịch kèm theo của mã khác", "một mẻ hai PHIẾU cùng số mẻ", "mã lô phiếu Dịch = mã lô Base + -D",
"sơ đồ có nhánh Dịch ⇔ mã có mã dịch", "huỷ phiếu Dịch trước", "bồn tính theo đơn vị của mã".** Phần còn lại của mục 29/11 (loại bồn, sơ đồ, chặng, máy trên
đường chuyển, QA theo bồn, chặng cuối, mẻ nhiều bồn chia đều) giữ nguyên.

User 30/11: "Tôi muốn mã Dịch sẽ là mã con của Mã BTP … có thể tồn tại nhiều mã dịch cho mã BTP đó, có thiết lập mặc định" · mẻ dịch "đứng riêng, nhưng có
thể mở từ mẻ BTP nếu nó có — tránh nhầm lẫn" · mã yêu cầu mẻ dịch: "config sẵn trong mã, tới lúc tạo tự bật lên để người dùng ko quên, nếu k cần thì tắt đi
(theo quyền sửa qa)" · "mã btp yêu cầu khai quy đổi 1 KG = bao nhiêu lít … quy đổi khi mở Mẻ (có thể sửa được khi mở mẻ) ⇒ Chuyển toàn bộ bồn về Lít" ·
"mã dịch và mã btp có tỷ lệ riêng, config trong Mã hàng" · "Hạn lưu theo mở mẻ … chuyển bồn k tính lại" · "Ủ: gọi là đệm rồi mà" · "Loại bồn là bắt buộc khi khai bồn".

| # | Tình huống | Kết quả |
|---|---|---|
| 1 | Tạo mã dịch | Trong form Mã hàng của mã BTP, khối "Mã dịch của mã này": nhập mã + tên + "1 KG = ? L" ⇒ một MÃ HÀNG mới (cờ BTP, `dich_parent_id` = mã BTP), đơn vị / loại hàng chép theo mã cha. Ghi qua đúng cửa Mã hàng. |
| 2 | Mã BTP có nhiều mã dịch | Đúng MỘT mã mặc định (mã đầu tiên tự là mặc định; đặt mã khác thì mã cũ nhường). |
| 3 | Lồng hai tầng / cha không phải BTP / mã dịch bỏ cờ BTP / mã còn mã dịch con bỏ cờ BTP | Chặn (trigger `material_dich_guard`, câu tiếng Việt). |
| 4 | Tìm mã dịch ở Mã hàng | Có, nhãn "Dịch" (mã BTP nhãn "BTP"); mở ra thấy "mã con của …". Sửa được ở đó hoặc trong mã BTP. |
| 5 | Mã dịch khai quy trình bồn | Không — mẻ dịch đi theo NHÁNH DỊCH trong quy trình của mã BTP cha (422 nếu cố gán). |
| 6 | Form Mở mẻ | Chọn ngay đầu: **Mẻ BTP** hay **Mẻ dịch**; ô mã chỉ hiện đúng loại mã, in cả tên; 3 cột. |
| 7 | Mã BTP có mã dịch | Dưới ô mã có "Mở kèm mẻ dịch". Mã có cờ "yêu cầu mẻ dịch" ⇒ BẬT SẴN. Bật ⇒ tạo HAI mẻ trong một giao dịch. |
| 8 | Mã yêu cầu mẻ dịch mà chỉ mở mẻ BTP | Được (mở mẻ dịch sau). Mẻ mang cờ `dich_required` ⇒ trang mẻ nhắc đỏ "chưa có mẻ dịch" + nút "Mở mẻ dịch". |
| 9 | Mẻ không cần dịch | Người có quyền QA duyệt phiếu (`approve_qa`) tắt yêu cầu — trên form hoặc trên trang mẻ; bật lại được. |
| 10 | Mở kèm mà mã có hơn một mã dịch | Phải CHỌN mã dịch (422 nếu không chọn). |
| 11 | Mẻ dịch | Mẻ RIÊNG: dãy số mẻ riêng trong chu kỳ, mã lô riêng = chữ nhà máy + chu kỳ + số mẻ + bồn dịch đầu + "-D"; duyệt / cấp NVL / tem / nạp riêng. |
| 12 | Mở mẻ dịch từ mẻ BTP | Gắn vào mẻ đó (`parent_batch_id`), đi theo bản quy trình mẻ BTP giữ. Mỗi mẻ BTP gắn MỘT mẻ dịch đang mở. |
| 13 | Mở mẻ dịch rời | Chọn "Mẻ dịch" + mã dịch; ô "Thuộc mẻ BTP" tuỳ chọn (các mẻ BTP đang mở của mã cha chưa có mẻ dịch). Không gắn ⇒ theo quy trình có nhánh Dịch của mã cha (mặc định trước). |
| 14 | Mã cha có quy trình nhưng không quy trình nào vẽ nhánh Dịch | Mẻ dịch không mở được — form báo ngay. Mã cha chưa khai quy trình nào ⇒ mẻ dịch chạy không quy trình. |
| 15 | Đổi chu kỳ / số mẻ / bồn của một mẻ | Chỉ mã lô của mẻ đó đổi (mẻ dịch không còn đi theo mẻ BTP). |
| 16 | Huỷ mẻ BTP đang gắn mẻ dịch | Được; mẻ dịch được GỠ ra đứng riêng, vẫn mở. |
| 17 | Lô của mẻ dịch vào bồn hoà chung | Mang mã BTP CHA của mã dịch (không cần gắn mẻ BTP). |
| 18 | Đơn vị của bồn | Chỉ LÍT (`production_tank.unit` = 'L', CHECK). Form bồn không còn chọn đơn vị. |
| 19 | Mã tính KG vào bồn | Lít = KG × `production_batch.liters_per_kg` (lấy sẵn từ `Material.liters_per_kg`, sửa được trên mẻ tới khi nạp). Mã tính L: giữ nguyên. Chưa có tỷ lệ ⇒ 422 `MES_RATIO`. |
| 20 | Giữ chỗ / kiểm sức chứa bồn | Theo LÍT (`mes_tank_incoming`, `mes_tank_room_check`). Đổi tỷ lệ làm vượt bồn ⇒ chặn. |
| 21 | Nạp · chuyển · rút cho Sổ đóng gói | Số nhập là LÍT; sổ bồn ghi lít. Lượng kế hoạch + định mức NVL vẫn theo đơn vị của mã. |
| 22 | Hạn lưu | `production_batch.hold_hours` nhập lúc mở mẻ (lấy sẵn `Material.tank_hold_hours`), tính từ lúc nạp; chuyển bồn giữ nguyên; đã nạp ⇒ không sửa. |
| 23 | Loại bồn "Ủ" | Bỏ (bồn / ô sơ đồ đang dùng chuyển sang Đệm). |
| 24 | Khai bồn không chọn loại | Chặn (422); bồn đã có loại không bỏ trống được. Bồn cũ chưa có loại vẫn chạy tới khi được sửa. |

**Một chỗ đổi KG → lít:** hàm DB `mes_to_liters(mã, tỷ lệ, lượng)`; form chỉ tính để HIỆN ("≈ 970 L vào bồn"). Báo cáo đọc lượng nạp (`tank_movement`) nay là lít —
danh sách mẻ, trang mẻ, báo cáo chu kỳ in "L".
**Sơ đồ quy trình (30/11):** chia cột "Bước 1, 2, 3…" — ô tự gióng vào ô lưới, luôn dư một cột trống, nút "+" ở đầu cột; sơ đồ cũ tự đưa về lưới khi mở
(`alignGraph`). Kéo dây: trạng thái giữ bằng ref (lỗi "thấy nét đứt mà không gắn" do đọc state cũ lúc nhả chuột nhanh — C146 ở sổ lớp lỗi). Danh sách quy
trình: nút tạo ở trên, các quy trình đã lưu ở dưới (khoảng 10 dòng rồi cuộn, hơn 10 có ô tìm).
**Chưa làm:** cột mã dịch / tỷ lệ lít trong file Excel nạp Mã hàng · gắn một mẻ dịch rời vào mẻ BTP sau khi đã mở · chặn rót khi mẻ cần dịch mà chưa có (hiện chỉ nhắc).
**Gói QA:** 65 (`scripts/qa/65-tank-routes.mjs`) viết lại theo bảng này.

## QUY TRÌNH BỒN · MẺ NHIỀU BỒN · PHIẾU BASE / DỊCH (29/11 — user chốt qua ảnh viết tay + bảng 19 tình huống; migration `20261129_mes_tank_routes`)

**Đọc mục này trước các mục cũ về bồn — nó THAY: "mẻ gắn MỘT bồn", "Chuyển bồn tự do", "Sổ đóng gói rút từ bồn nào cũng được", "QA ghi trên mẻ".**
User: "Bồn ko chỉ đơn giản là kê khai, nó sẽ có loại bồn — và mỗi mã bán thành phẩm sẽ có quy trình sử dụng bồn khác nhau" · "Mã dịch là mã kèm theo
của BTP nếu BTP đó có dịch … QA sẽ nhận được tối đa 2 phiếu chế biến cho 1 mẻ" · "1 Mẻ chế biến sẽ được phép khai nhiều bồn, số lượng đưa vào các bồn
tính là chia đều" · "tạo ra các quy trình giữa các bồn theo hướng kéo thả … đặt tên … 1 mã có thể có nhiều quy trình, thiết lập quy trình nào là mặc định".
Ba câu user chọn 29/11: mã lô mẻ nhiều bồn = mã bồn trộn Base ĐẦU TIÊN · hai phiếu DUYỆT RIÊNG · bồn hoà chung thiếu một nhánh mà rót = CẢNH BÁO.

**Mô hình (một chỗ cho mỗi luật):**
- **Loại bồn** = danh mục tự thêm (`production_tank_type`; có sẵn Trộn · Đệm · Ủ · Lên men · Sau lên men · Asep). Mỗi bồn chọn một loại (`production_tank.tank_type`).
- **Quy trình bồn** (`production_route`) = sơ đồ có tên: Ô = một CHẶNG (loại bồn · tên · ghim được bồn cụ thể · ô "cần QA đạt mới chuyển tiếp"), MŨI TÊN = đường chuyển — **máy (UHT) nằm TRÊN mũi tên**, không phải bồn; ô **Rót** = máy rót (Sổ đóng gói). Chặng nối vào Rót = **chặng cuối**.
  Kiểm sơ đồ + tính NHÁNH của từng ô (Base · Dịch · hoà chung) ở MỘT hàm thuần `backend/src/utils/tankRoute.ts` (`normalizeRoute`, có test); các hàm DB chỉ ĐỌC sơ đồ đã chuẩn hoá: `mes_route_match` (bồn này có đúng chặng đầu / chặng kế không) · `mes_route_final` · `mes_route_machine` · `mes_route_any`.
- **Mã BTP ⇄ quy trình** (`production_material_route`, một mặc định) + **mã dịch kèm theo** (`Material.companion_material_id`). Cửa ghi duy nhất: `mes_material_routes_save`.
- **MỘT PHIẾU = MỘT dòng `production_batch`** (`part` BASE / DICH). Phiếu Dịch trỏ `parent_batch_id` về phiếu Base, cùng chu kỳ + số mẻ, mã BTP = mã dịch, mã lô = mã lô Base + `-D`. Nhờ vậy duyệt · cấp NVL · tem pallet · check đổ bồn · nạp của TỪNG phiếu dùng lại nguyên các hàm đang có — đừng viết bản thứ hai.
- **Các bồn của phiếu**: `production_batch_tank` (đọc qua `mes_batch_tanks`); `production_batch.tank_id` = bồn ĐẦU TIÊN (nuôi mã lô + báo cáo cũ).
- **Lô trong bồn** (`tank_lot`): `node_id` = chặng đang đứng · `material_id` = mã HIỆU LỰC (vào chặng hoà chung thì lô Dịch mang mã BTP ⇒ luật "một bồn một mã" giữ ở MỌI bồn) · `qa_status` = kết luận QA của lượng dịch TRONG BỒN ĐÓ. `production_batch.qa_status` = kết luận gần nhất của mẻ (nuôi tình trạng mẻ + báo cáo).
- **Mẻ giữ BẢN SƠ ĐỒ lúc mở** (`production_batch.route_graph` + `route_name`) — sửa quy trình không đụng mẻ đang chạy.

| # | Tình huống | Kết quả |
|---|---|---|
| 1 | Lưu sơ đồ có ô lẻ / vòng lặp / chặng cuối không tới Rót / thiếu ô Rót | 422 `MES_ROUTE_INVALID` kèm `details[].node_ids` — màn kéo thả tô đỏ đúng ô |
| 2 | Sơ đồ có nhánh Dịch gán cho mã KHÔNG có mã dịch (hoặc ngược lại); sửa sơ đồ đang gán làm lệch | 422 `MES_ROUTE_MISMATCH` · 409 `MES_ROUTE_IN_USE`; form khoá sẵn quy trình không hợp |
| 3 | Sửa sơ đồ khi đang có mẻ chạy theo nó | Mẻ đang chạy giữ bản lúc mở; mẻ mở sau theo bản mới |
| 4 | Mã BTP chưa khai quy trình | Mở mẻ như trước (một bồn rồi rót, không quy trình); Cài đặt MES → Quy trình theo mã hiện nhãn đỏ "Chưa khai quy trình" |
| 5 | Mở mẻ | Quy trình mặc định chọn sẵn, đổi được sang quy trình khác của mã (vd xưởng 1 / xưởng 2) |
| 6 | Mã có mã dịch | Mẻ có 2 phiếu trong MỘT giao dịch (`mes_batch_create` tự gọi lại cho phiếu Dịch); thiếu phần phiếu Dịch ⇒ 422 `MES_DICH` |
| 7 | Chọn bồn cho từng phiếu | Một hoặc nhiều bồn ở CHẶNG ĐẦU của nhánh (đúng loại / đúng bồn ghim — `mes_batch_tanks_check`); sai chặng ⇒ 422 `MES_ROUTE_TANK`; một bồn cho cả Base lẫn Dịch ⇒ 409 `MES_MIX_MATERIAL`, không tạo phiếu nào |
| 8 | Chia đều | Mỗi bồn giữ chỗ lượng kế hoạch / số bồn (`mes_tank_incoming`); bồn nào không đủ chỗ ⇒ 409 `MES_OVER_CAPACITY` nêu tên bồn |
| 9 | Đổi / thêm / bớt bồn | Được khi phiếu chưa nạp (đổi bồn ĐẦU ⇒ mã lô cả hai phiếu đổi theo, tem mất hiệu lực; tem đã quét ở bồn bị bỏ thì xoá lượt quét); đã nạp ⇒ 409 `MES_FILLED`. Chu kỳ / số mẻ của phiếu Dịch đi theo phiếu Base (422 `MES_DICH`). Mẻ đã gắn quy trình không đổi mã BTP |
| 10 | Cấp NVL | Mỗi phiếu một trang mẻ — mở từ phiếu nào ghi vào phiếu đó |
| 11 | Tem + Check đổ bồn | Tem in theo phiếu (mã lô phiếu Dịch có `-D`). Tem quét được ở BẤT KỲ bồn nào phiếu khai; bồn của phiếu kia / mẻ khác ⇒ 409 `MES_WRONG_TANK` |
| 12 | Nạp BTP vào bồn | Nhập MỘT số tổng của phiếu ⇒ `mes_tank_fill` chia đều các bồn (3 số lẻ), phần lẻ dồn bồn ĐẦU |
| 13 | Phiếu Base xong trước phiếu Dịch | Mỗi phiếu đi tiếp theo nhánh của mình tới chặng hoà chung |
| 14 | Chuyển sang chặng kế | `mes_tank_transfer`: bồn đích phải khớp ô ngay SAU chặng lô đang đứng; mũi tên có máy ⇒ bắt khai máy (422 `MES_MACHINE`), ghi `tank_movement.machine_code`. Form đọc bồn đích từ `mes_tank_targets` (cùng hàm khớp) |
| 15 | Bỏ chặng / đi ngược / sai loại | 409 `MES_OFF_ROUTE`. Sự cố: quyền `production.off_route` + lý do bắt buộc ⇒ chuyển được, sổ bồn ghi `off_route` |
| 16 | Bồn hoà chung (ô nhận cả hai nhánh) | Nhận Base + Dịch của cùng mã BTP, lô Dịch đổi mã hiệu lực sang mã BTP; mã khác ⇒ 409 `MES_MIX_MATERIAL`. Rút khi mới có MỘT nhánh ⇒ CẢNH BÁO (ghi `tank_movement.warning`), vẫn rút |
| 17 | Sổ đóng gói | Chỉ thấy / gắn được bồn ở chặng cuối (`tanksNotDrawable`); hàm rút chặn lại lúc ghi: 409 `MES_NOT_FINAL` |
| 18 | QA bồn | Bấm ở bồn: ghi `tank_lot.qa_status` của lô TRONG BỒN ĐÓ. Chặng có ô "cần QA" mà lô chưa đạt ⇒ không chuyển tiếp (409 `MES_QA_STEP`); lô tới chặng cần QA về "chờ QA". Mặc định mẫu sơ đồ: chỉ chặng đầu cần QA |
| 19 | Truy xuất | Tra phiếu nào cũng ra CẢ mẻ (Base + Dịch); mỗi phiếu kèm `tank_path` (nạp · chuyển, bồn, chặng, máy, ngoài quy trình) |

**Màn hình:** trang Bồn → tab **Quy trình bồn** (chuyển từ Cài đặt MES sang 28/12; `TankRouteSettings` + `RouteDesigner`: kéo ô để xếp · kéo chấm tròn bên phải ô sang ô khác để nối — điện thoại: chạm chấm tròn rồi chạm ô đích · hai sơ đồ mẫu · danh mục Loại bồn) và Cài đặt MES → tab **Quy trình theo mã** (`BtpRouteSettings`). Form Mã hàng: tích "Bán thành phẩm" ⇒ hiện ngay phần khai quy trình (mã MỚI thành BTP phải chọn quy trình hoặc "Mã dịch kèm theo của mã khác" — chặn ở FORM; nạp Excel / API không chặn, mã hiện đỏ ở Quy trình theo mã). Form Mở mẻ (`BatchFormSheet`): chọn quy trình · ô Bồn nhiều bồn (`TankPicker`, chỉ bồn đúng chặng đầu, in phần chia đều) · khối "Phiếu Dịch". Trang mẻ: dải "Phiếu Base | Phiếu Dịch", cột Chặng + QA ở bồn của bảng Ra bồn. Trang Bồn: cột "Loại · chặng", nút "Chuyển sang chặng kế" (việc tới lượt khi dịch đã QA đạt mà chưa ở chặng cuối), form chuyển chỉ liệt kê bồn của chặng kế + ô máy + công tắc "Chuyển ngoài quy trình" (chỉ người có quyền).

**Bẫy:** số mẻ của chu kỳ nay duy nhất theo (kho, chu kỳ, số mẻ, **part**). Danh sách mẻ / báo cáo đếm theo PHIẾU (mẻ có dịch = 2 dòng, dòng Dịch có nhãn). Huỷ phiếu Base khi phiếu Dịch còn mở ⇒ 409 `MES_HAS_DICH`. Hạn lưu bồn giữ như cũ (từ lúc nạp, đi theo dịch).

**Chưa làm (chờ user):** bồn tính lít theo tỷ lệ của mã BTP · hạn lưu / thời gian tối thiểu theo từng chặng (lên men) · X1 / X2 là kho riêng hay khu (hiện xử lý bằng nhiều quy trình / mã) · thêm lại phiếu Dịch sau khi đã huỷ.

## LUỒNG LÀM VIỆC CỦA MẺ (17/11 đêm — user chốt 10 điểm; migration `20261117b_mes_workflow`)

**Đọc mục này trước — nó THAY các luật cũ: "mã lô app gợi ý, sửa được" và "QA thả / giữ / loại ở trang mẻ".**

Luồng: **trưởng ca** tạo mẻ + duyệt → **QA** duyệt → **công nhân trộn** quét tem QR nguyên liệu để cấp → **QA** bấm các mốc trên phiếu → **QA** in tem pallet của mẻ → **công nhân đổ bồn** khai chu kỳ · số mẻ · bồn đang đứng, quét tem khớp mới đổ → **Nạp bồn** → **QA đạt / không đạt ở BỒN**.

| Tình huống | Kết quả |
|---|---|
| Tạo mẻ thiếu chu kỳ / bồn | 400 — chu kỳ (1–6 chữ số), bồn bắt buộc; số mẻ trống ⇒ số kế tiếp của chu kỳ (1–9999) |
| Mã lô | Không gõ tay. `<chữ nhà máy><chu kỳ><số mẻ 4 số><mã bồn>` (vd `B300001BD62`) — hàm `mes_batch_code`; chữ nhà máy = `Warehouse.nmsx_code` của kho chế biến, trống thì của kho cha; cả hai trống ⇒ 422 `MES_NO_PLANT` |
| Hai mẻ cùng chu kỳ cùng số | 409 `BATCH_NO_DUP` (chỉ mục duy nhất `(warehouse_id, cycle, batch_no)` trừ mẻ đã huỷ); mã lô trùng mẻ ĐÃ HUỶ ⇒ 409 `MES_CODE_USED` (khi GÕ số). Để trống số ⇒ số kế tiếp = lớn nhất (bỏ mẻ huỷ) + 1, nhảy qua số mà mã lô ghép ra trùng mẻ đã huỷ trên CÙNG bồn — một hàm `mes_next_batch_no` cho cả gợi ý ở form lẫn hàm tạo mẻ (25/11 B2) |
| Bồn đang chứa / đã đặt cho mã BTP khác | 409 `MES_MIX_MATERIAL` ngay lúc tạo mẻ / đổi bồn / **chuyển bồn** (25/11 B6: chuyển vào bồn đã đặt cho mẻ chưa nạp mang mã khác cũng chặn; đủ chỗ khi nạp / chuyển vẫn theo lượng THỰC chứa — user chốt) |
| Sửa mẻ (25/11 B4) | MỘT giao dịch `mes_batch_update`: khoá bồn cũ + mới rồi mẻ, kiểm, ghi, ghép lại mã lô, tính lại bàn NVL, đặt phiếu bổ sung (PATCH nhận `extra_forms`). Lỗi ở bất kỳ bước nào ⇒ không ghi gì. Tạo mẻ cũng vậy: áp công thức + phiếu bổ sung nằm trong `mes_batch_create` (lỗi ⇒ không có mẻ) |
| Mẻ giữ chỗ của bồn (25/11 B1) | Mẻ OPEN đã đặt bồn mà CHƯA nạp lần nào (`production_batch.first_filled_at IS NULL` — trigger đặt khi có dòng FILL) — MỘT hàm `mes_tank_incoming` cho kiểm chỗ lúc mở / sửa mẻ, chuyển bồn, sửa bồn và sơ đồ bồn (chỉ mục một phần ⇒ đọc theo số mẻ đang chờ, không theo lịch sử) |
| Sửa bồn (25/11 B8) | `mes_tank_update` khoá bồn: còn hàng HOẶC đã đặt cho mẻ chưa nạp ⇒ không đổi đơn vị, không ngừng dùng (409 `TANK_NOT_EMPTY`); sức chứa không nhỏ hơn lượng đang chứa |
| Kế hoạch > chỗ trống của bồn | 409 `MES_OVER_CAPACITY`. Chỗ trống = sức chứa − đang chứa − Σ (kế hoạch − đã nạp) của các mẻ ĐANG MỞ khác đã đặt bồn đó (`mes_tank_room_check`, gọi sau khi khoá dòng bồn). Sửa kế hoạch cũng kiểm lại |
| Đổi chu kỳ / số mẻ / bồn TRƯỚC khi nạp | Được (`mes_batch_identity`): mã lô ghép lại; tem đã in mất hiệu lực (`label_ver` +1, `label_at` = null), PATCH trả `relabel: true`, trang mẻ hiện băng "in lại tem" |
| Đổi bồn SAU khi nạp | 409 `MES_FILLED` — mã lô đứng yên; đưa sang bồn khác = Chuyển bồn ở trang Bồn |
| Nạp mẻ vào bồn khác bồn đã đặt | 409 `MES_WRONG_TANK` (luôn áp, không cần cờ) |
| QA đạt / không đạt | Bấm ở BỒN: `POST /tanks/:id/qa` (`mes_tank_qa`, quyền `qa_release`) ghi `production_batch.qa_status` của MỌI mẻ đang có lô trong bồn. Mẻ mới nạp thêm mang HOLD ⇒ bồn về "chờ QA". Bồn trống ⇒ 409 `MES_TANK_EMPTY`; không đạt thiếu lý do ⇒ 422. Cửa `POST /batches/:id/qa` ĐÃ GỠ. Luật "lô QA loại luôn chặn rút đóng gói" + công tắc lô chờ QA giữ nguyên |
| Hai bước duyệt | `approve-lead` (quyền `approve_lead`) rồi `approve-qa` (`approve_qa`). QA duyệt cần trưởng ca đã duyệt; trưởng ca bỏ duyệt cần QA chưa duyệt; QA bỏ duyệt chỉ khi mẻ chưa nạp bồn. Trưởng ca duyệt cần phiếu có ít nhất một nguyên liệu |
| QA đã duyệt mà sửa định mức / kế hoạch / mã / đổi công thức | 409 `MES_APPROVED` — bỏ duyệt rồi mới sửa (áp cho mọi kho, vì chỉ xảy ra khi đã có người duyệt) |
| Tem pallet của mẻ | `POST /batches/:id/labels {count}` (quyền `print_label`): QR `MEB;<mã lô>;<i>;<n>;<bản tem>` (`utils/batchLabel.ts`, có test). Cùng số pallet + tem còn hiệu lực = in lại; đổi số pallet = bản tem mới, tem cũ bị từ chối. Đã nạp bồn thì không đổi số pallet. App KHÔNG ghi nguyên liệu nào nằm trên pallet nào |
| Check trước khi đổ bồn — **CHỈ QUÉT** (18/11 — user: "cái này chỉ quét, ko điền nhé") | Không còn khai bồn đang đứng · chu kỳ · số mẻ, không còn ô gõ mã tem: súng PDA bắn thẳng (máy đọc nghe cả trang, như màn quét Xuất kho) hoặc bấm Camera. Mở từ **trang mẻ** ⇒ `GET /pour-status?batch_id=` (biết mẻ + bồn của mẻ). Mở từ **thẻ bồn** ⇒ bồn đang đứng = bồn đó, `POST /pour-scan` KHÔNG gửi `batch_id` ⇒ server lấy mẻ từ mã lô in trong tem (`MEB;<mã lô>;i;n;bản`, mẻ đang mở cùng kho với bồn; không có ⇒ 404 `MES_LABEL_NO_BATCH` "tem cũ thì in lại"); tem của mẻ bồn khác ⇒ 409 `MES_WRONG_TANK` nói đúng bồn phải đổ. Các tem sau gửi kèm mẻ đã biết. `POST /pour-scan` (quyền `pour`, `mes_pour_scan`, bảng `batch_pour_scan`): tem nguyên liệu ⇒ 422 `NOT_BATCH_LABEL`; tem mẻ khác ⇒ `MES_WRONG_LABEL`; tem bản cũ ⇒ `MES_LABEL_VOID`; quét lại ⇒ `MES_ALREADY`. Tem hỏng không đọc được ⇒ QA in lại tem (không có đường gõ tay) |
| Phiếu: ghi TỪNG Ô (18/11 — user: "chỉ để 1 nút mở phiếu ghi nhận tình trạng Bắt đầu, và cho nút ở các input, bấm vào sẽ hiện lên yêu cầu Input, nếu thời gian thì tự lấy thời gian") | Một hàm `mes_log_cell` (thay `mes_log_stamp`), khoá tư vấn theo (mẻ, phiếu), gộp đúng MỘT khoá vào `batch_process_log.data` ⇒ nhiều người ghi các ô khác nhau không đè nhau. `POST …/process-log/:form/start` = BẮT ĐẦU: tạo phiếu (điền sẵn máy / kế hoạch) + giờ máy chủ vào mốc giờ đầu tiên của phiếu (đã có thì không ghi gì). `POST …/process-log/:form/cell {key, value?}` — ô của nhóm ô HOẶC ô của bảng theo dõi: không gửi value + ô Giờ ⇒ giờ máy chủ + người bấm (ô đã có giờ ⇒ 409 `MES_ALREADY`); gửi value ⇒ ghi ('' = xoá ô; ô Giờ phải HH:MM ⇒ 422 `MES_TIME`; ô lạ ⇒ 422 `MES_KEY`), ô đã có ⇒ giữ người ghi đầu + thêm `edited_by` / `edited_at`. PUT trọn phiếu vẫn còn (gói QA, sửa cấu trúc); `data` vắng = chỉ lưu cấu trúc, giữ nguyên giá trị. Trước đây PUT `edited_by` / `edited_at` |
| Ô "bắt buộc" của mẫu phiếu | Cờ `required` trên ô (Cài đặt MES → Mẫu phiếu → ⋯ "Bắt buộc ghi trước khi nạp bồn"). Kiểm trên các phiếu mẻ ĐÃ MỞ; mẻ chưa mở phiếu nào mà có mẫu đang dùng mang ô bắt buộc ⇒ "Chưa ghi phiếu theo dõi" |

**QUYỀN "XEM CÔNG THỨC" (27/11 — user chốt bảo mật công thức: "ẩn số lượng với người không phải QA / quản lý").** Quyền `production.view_recipe`. Không có quyền này và không có `manage_recipe`: mọi cửa đọc công thức (`GET /recipes` · `/recipes/:id` · công thức gắn trên mẻ) bỏ cỡ mẻ chuẩn + số lượng + mức lệch (`utils/recipeView.ts`, cờ `qty_hidden`), vẫn có tên công thức + danh sách mã (form Mở / Lập mẻ cần); cờ `list_only` (công thức chỉ mã) tính trên dữ liệu thật — FE đọc `recipeListOnly()`, không suy từ base_qty null. Trang Định mức (menu + route) chỉ hiện với view_recipe / manage_recipe. Cấp sẵn (migration `20261127b`) cho chức danh có approve_qa hoặc manage_recipe. **Báo cáo NVL (27/12 — user chốt "Khóa, giữ phần cần để làm")**: Tổng quan · Theo chu kỳ · Dữ liệu thô chỉ mở cho view_recipe / manage_recipe (route `SEE_FORMULA`, thiếu ⇒ 403); thực cấp theo từng mẻ cũng là công thức nên không còn bản "ẩn cột". Người khác vẫn dùng Đếm tồn theo ca (tổng theo mã của ca) và Chênh lệch tồn. Ai thấy số của MẺ trên trang mẻ: xem mục "Bảo mật phiếu mẻ". **Nhật ký (27/11 — user chốt)**: Nhật ký quản trị ghi `RECIPE_VIEW` khi người CÓ quyền mở một công thức (một dòng / người / công thức / 10 phút — `logAdminOnce`) và `RECIPE_EXPORT` khi xuất báo cáo chu kỳ (`?for=export`, cần quyền export) hoặc sheet định mức của dữ liệu thô. Quản lý kho NPP vẫn giữ quyền xem MES (user 27/11: không gỡ). Gói 63 [16x] [16y] [16z].

**Ô BỒN CỦA FORM MỞ / LẬP MẺ (27/11, lỗi C143).** Mọi bồn của kho đều hiện; bồn khác đơn vị với mã BTP KHOÁ kèm lý do ngắn "bồn L ≠ mã KG" (`utils/tankOptions.ts`) + dòng dưới ô Bồn kể tên bồn không dùng được; đơn vị của mã nhớ theo mã đã chọn. Form Khai bồn: đơn vị mặc định = đơn vị nhiều nhất của bồn trong kho (chưa có bồn ⇒ của mã BTP), nhắc khi chưa mã BTP nào cùng đơn vị.

**KHÔNG ĐỊNH MỨC — CÔNG TẮC THEO KHO CHẾ BIẾN (27/11 — user chốt; migration `20261127_mes_no_norm`).** User: "có định mức thì như hiện tại, còn không có định mức nghĩa là định mức không có số lượng: mã BTP A được cấu tạo bởi các mã NVL 1, 2, 3… thôi" · "bỏ qua bước trưởng ca tạo, duyệt; QA nhận phiếu có số lượng bên ngoài của trưởng ca, lập mẻ — đảm bảo mọi NVL trong phiếu khớp NVL trong app" · "khi công nhân lấy hàng chỉ xác định được quét sai mã; thiếu, đủ so tay với phiếu bên ngoài" · "các báo cáo liên quan báo số liệu không có" · "hôm nay không định mức, 1 tháng sau chuyển thành có định mức vẫn vận hành được". Chốt thêm: lượng mẻ vẫn điền (vd 8.000 kg) · "Lấy ở đâu" liệt kê lô theo FEFO, không chia, không tự điền lượng · Q1 chặn mã lạ · Q2 chặn nạp khi còn mã chưa cấp · Q3 kho có định mức + công thức chỉ mã ⇒ chặn.

| Tình huống | Kết quả |
|---|---|
| Cài đặt MES → Luồng làm việc của mẻ → **Định mức** | `Warehouse.mes_norm_mode`: `FULL` *Có số lượng* (mặc định) / `QA_QTY` *QA nhập số* (27/12, mục dưới) / `LIST` *Chỉ danh sách mã*. `mes_no_norm` nay là cột SINH TỰ ĐỘNG (= LIST), chỉ đọc. Quyền `configure`. Hai tầng Chung → kho chế biến (mục "28/12 — Cài đặt MES"); không có tầng Loại kho |
| Công thức chỉ danh sách mã | Trang Định mức tắt "Có số lượng": `base_qty` + mọi `qty` = NULL. Có số ở một dòng thì mọi dòng + cỡ mẻ phải có (`mes_recipe_save` + nạp Excel cùng luật — `planRecipeImport`) |
| Lập mẻ ở kho không định mức | Quyền `approve_qa` (lập = lần duyệt của QA; trưởng ca `open_batch` không lập được). Lượng mẻ bắt buộc. `items` = danh sách mã QA đối chiếu (thay danh sách công thức); trống ⇒ MESERR:EMPTY_SHEET. `production_batch.no_norm = true`, dòng phiếu `qty_required` NULL (trigger `mes_req_qty_guard`) |
| Duyệt / bỏ duyệt mẻ không định mức | 409 `MES_NO_NORM`. Tình trạng không có wait_lead / wait_qa; dải bước "Lập mẻ (QA) · Mở phiếu · Cấp NVL · In tem · Check · Nạp · QA bồn · Đóng phiếu" |
| Cấp (quét tem · chọn lô · tra tem) mã KHÔNG có trong danh sách | 409 `MES_NOT_ON_LIST` (`mes_no_norm_code_check`) — QA thêm mã bằng "Sửa danh sách NVL" (`edit_requirement` hoặc `approve_qa`, bắt buộc lý do) |
| Cấp mã trong danh sách | Cấp bình thường, không điền sẵn lượng, không đủ / thiếu / vượt. Bảng NVL chỉ "Đã cấp" + tồn; "Lấy ở đâu" theo FEFO, không chia |
| Bỏ mã đã cấp khỏi danh sách · sửa danh sách sau nạp bồn · đổi công thức khi đã cấp | 409 `MES_CONSUMED` / `MES_FILLED` / `MES_CONSUMED` |
| Nạp bồn khi còn mã trong danh sách chưa cấp lần nào (kho chặn theo bước) | Chặn — `fill_blockers` "n mã trong danh sách chưa cấp (…)" |
| Báo cáo | `mes_batch_cells` trạng thái 'nonorm': không vào số dòng / lệch / KG lệch / NVL lệch / "mẻ đạt" (dashboard `filled_norm` là mẫu số); thực cấp vẫn cộng (`rowSum.norm` = false ⇒ "—" ở định mức / lệch). Dữ liệu thô SAP, báo cáo ca, chênh lệch tồn như cũ |
| Đổi công tắc | Mẻ nhớ chế độ lúc lập (`no_norm`) — mẻ đang chạy đi hết luồng cũ; mẻ lập lúc không định mức không bao giờ có số so (không tính lại theo định mức điền sau) |
| Kho có định mức lập mẻ bằng công thức chỉ mã | 409 `MES_RECIPE_NO_QTY` (form báo đỏ trước). Cài đặt MES báo "n công thức đang dùng chưa có số lượng" khi kho đang ở *Có số lượng* |

Một chỗ cho mỗi luật: mã lạ = `mes_no_norm_code_check` · số lượng dòng phiếu theo chế độ = trigger `mes_req_qty_guard` · quyền lập / sửa theo chế độ = `batchEditPermError` / `batchListPermError` (route `requireAnyPerm`) · báo cáo = `mes_batch_cells` ('nonorm') + `utils/cycleReport.ts` (ô `nn`). Gói 63 [16r]–[16v]. Kho con mới (vd Chế biến Bàu Bàng) chạy MES như Chế biến Ba Vì: khai kho phụ "Trực thuộc kho" — chữ nhà máy lấy Mã NMSX của kho cha; công tắc MES, bồn, phạm vi người dùng đặt riêng; công thức + mẫu phiếu dùng chung.

**QA NHẬP SỐ LÚC LẬP MẺ (27/12 — user chốt: "vẫn hiện danh sách mã lên, nhưng… user sẽ nhập tay số lượng cần vào" · "là số phải cấp — không được cấp thiếu, cấp dư"; migration `20261227c`).** Chế độ giữa của Định mức, `production_batch.qa_qty`.

| Tình huống | Kết quả |
|---|---|
| Lập mẻ | Quyền `approve_qa` (như không định mức; trưởng ca 403). Chọn công thức ⇒ app liệt kê mã, ô số TRỐNG (không điền sẵn, không so với số của công thức). Mã nào chưa có số > 0 ⇒ 422 `MES_QTY`; lập là đã duyệt |
| Cấp vượt số QA nhập | Chặn ngay: 409 `MES_OVER` kèm phần còn cấp được. Một hàm `mes_qa_qty_over_check` cho cả hai cửa (quét tem · không tem), khoá dòng phiếu nên nhiều người cấp cùng lúc không vượt |
| Cấp thiếu | Chưa nạp bồn được, KỂ CẢ kho tắt "Chặn theo từng bước". Câu chặn nói MẤY nguyên liệu, không nêu mã |
| Sửa số | QA (hoặc `edit_requirement`) sửa ở ⋮ → "Sửa số lượng NVL", bắt lý do; không thấp hơn phần đã cấp. Đổi công thức ⇒ chép lại danh sách, số đã gõ bỏ. Đổi lượng mẻ KHÔNG nhân lại số QA |
| Mã ngoài danh sách · duyệt / bỏ duyệt | Như không định mức: 409 `MES_NOT_ON_LIST` · 409 `MES_NO_NORM` |
| Báo cáo | So thực cấp với số QA nhập (`qty_standard` = số QA nhập, không có mức lệch) |
| Kho *Có số lượng* | Giữ nguyên: cấp vượt chỉ tô đỏ |

**BẢO MẬT PHIẾU MẺ (27/12 — user chốt; cùng migration).** Phiếu của mẻ là công thức đã nhân ra. Luật "ai thấy gì" ở MỘT hàm `backend/src/utils/batchSecrecy.ts` (`batchView`), mọi cửa theo mẻ đi qua `batchFor`, cửa chạm vào nguyên liệu (tra chỗ lấy, quét thử, cấp, sửa danh sách) đi qua `batchNvlFor` ở `productionController.ts`; danh sách mẻ lọc trong SQL (`mes_batch_page.see_closed`).

| Lúc | Có quyền `view_closed` | Người làm việc với nguyên liệu (cấp · lập · duyệt · sửa) | Chỉ xem MES |
|---|---|---|---|
| Mẻ đang chạy | hết | mã + số lượng | mẻ, bồn, bước; không thấy nguyên liệu, tên công thức |
| Vừa đóng phiếu | hết | mất mã + số lượng ngay | như trên |
| Quá `Warehouse.mes_closed_hide_hours` giờ (Cài đặt MES, mặc định 12, 0 = ẩn ngay) | hết, ghi nhật ký `BATCH_CLOSED_VIEW` | không còn trong danh sách, mở link ⇒ 403 `MES_BATCH_HIDDEN` | như bên trái |

- Mốc đóng `production_batch.closed_at` do trigger hoãn tới cuối giao dịch giữ (`mes_batch_close_sync`), không ghi tay: mẻ hủy · QA đạt + đóng đủ phiếu · rót hết · QA loại và không còn phiếu phải đóng. Mở lại phiếu ⇒ mốc bị gỡ.
- Cửa khác cùng luật: Truy xuất lô (người không có quyền thấy mã + lô để thu hồi, không thấy số lượng) · Sổ pallet (`hideBatchQty`) · câu báo chặn không nêu mã nguyên liệu.
- Trigger mốc đóng sửa dòng mẻ lần thứ hai trong cùng giao dịch ⇒ Postgres kiểm lại khoá ngoại tới bồn. Hàm SQL khoá dòng bồn bằng `FOR NO KEY UPDATE`, không `FOR UPDATE` (test `mesTankLockMode`).
- Giới hạn đã biết: tổng theo mã của ca vẫn suy được tỷ lệ khi cả ca chỉ làm một loại BTP; sổ pallet vẫn suy được từ tồn còn lại.
- Lưới: gói 63 [25a]–[25s] · `ui-mes-qa-qty.mjs` (năm chức danh thật trên trình duyệt) · `batchSecrecy.test.ts`.

**CẶP TỶ LỆ NGUYÊN LIỆU (28/12 — user chốt; migration `20261228`, bảng `production_material_ratio`).** User: "mã 410000001 nhập vào là 1000 thì mã 210000281 ra 900 luôn… config trong MES cài đặt theo kiểu cặp tỷ lệ, và có thể chỉnh tự do theo phiếu". Khai ở Cài đặt MES → Cặp tỷ lệ, chỉ dùng cho kho *QA nhập số*. **28/12 (`20261228b`):** một mã gốc ra một hoặc nhiều mã đích trong cùng một lần khai (user: "Tỷ lệ có thể từ 1 ra 1 hoặc nhiều mã"), và có bản Chung mọi kho cộng bản riêng từng kho. Phép tính nằm ở MỘT hàm `frontend/src/utils/mesRatio.ts` (form lập mẻ và form sửa số đều gọi); máy chủ chỉ giữ cặp, mẻ lưu số thật.

| Tình huống | Kết quả |
|---|---|
| Khai 1000 → 900, QA gõ mã gốc 2000 | Ô mã đích VẪN TRỐNG, app gợi ý 1.800 ngay cạnh ô. Bấm "Số tỷ lệ" thì ô nhận 1.800; không bấm thì phải tự gõ số, còn ô trống là chưa lập mẻ được. (User chốt lại chiều 28/12, thay luật tự điền buổi sáng: "bấm vào chọn - xác nhận thì dùng số tỷ lệ, nếu ko thì phải điền số muốn cho vào") |
| Đã bấm "Số tỷ lệ" rồi sửa số mã gốc | Ô đó đi theo tỷ lệ mới (cờ `follow`). Ô gõ tay đúng bằng số tỷ lệ cũng vậy |
| Khai 1 → 0,9 · 100 → 90 · 1000 → 900 | Cùng một tỷ lệ. Màn khai hiện TỶ LỆ "1 KG → 0,9 KG" (`ratioText`), số đã khai chỉ là dòng phụ; form thêm điền sẵn 1 ở mã gốc (user 28/12: nhìn "1.000 → 900" tưởng cặp số cố định) |
| QA gõ thẳng ô đích 880 | Giữ 880, vẫn hiện gợi ý 900 kèm nút "Số tỷ lệ"; đổi mã gốc không ghi đè; mã gốc không đổi theo (một chiều) |
| Nhiều cặp cùng mã đích | Cộng các phần. Mã gốc không có trong phiếu hoặc chưa có số ⇒ phần đó bằng 0 |
| Một mã gốc ra 3 mã đích | Khai một form, lưu trọn hoặc không lưu gì (`mes_material_ratio_group_save`). Hai người sửa cùng nhóm: người sau nhận lỗi, không ghi đè (422 / 409) |
| Nhiều cấp cùng khai một mã đích | Chỉ cấp cụ thể nhất được dùng, xét theo TỪNG mã đích: kho + riêng mã BTP → kho + mọi mã → chung + riêng mã BTP → chung + mọi mã. Kho khai riêng một mã đích thì các mã đích khác của cùng mã gốc vẫn theo Chung |
| Mã gốc chính là mã BTP của mẻ | Lấy lượng mẻ làm số gốc |
| Phiếu không có mã đích | Không tự thêm mã. Form và trang phiếu có một dòng mờ cuối bảng "chưa có trong phiếu" kèm số theo tỷ lệ và nút Thêm (form: dòng mới có sẵn số; trang phiếu: hỏi xác nhận rồi thêm luôn). "Lấy hết số tỷ lệ" không thêm mã. Muốn cặp chỉ áp cho vài mã BTP thì khai "Áp cho" đúng mã đó |
| Số trên phiếu khác số theo tỷ lệ | Nhắc NGAY TRÊN DÒNG của mã (`RatioNotes.tsx`), không dựng khung riêng: máy tính ở cột *Theo tỷ lệ*, điện thoại ở dòng mã (trang phiếu) hoặc dưới ô số (form). Trang phiếu có thêm nút đếm "2 mã lệch tỷ lệ" trên dòng tiêu đề bảng, bấm thì bảng chỉ còn các mã đó. Số ở cột *Cần* đang lệch có dấu ≠ trên nền vàng (`OffQty`), mã không lệch thì không có dấu. Chỉ nhắc, không chặn lưu. (User 28/12 nhìn khung vàng: "trên đt nó sẽ chiếm chỗ đấy") |
| Bấm "Số tỷ lệ" ở mã đã có số | Trong form: thay số của đúng mã đó (từ hai mã thì có thêm một nút chung dưới bảng: còn ô trống thì chỉ điền ô trống, không đè số QA tự gõ). Ở trang phiếu: hộp xác nhận ghi rõ "900 → 950", bấm Đổi là ghi luôn, không mở form (user tối 28/12: "xác nhận lấy số tỷ lệ -> ok là sửa luôn k mở detail nữa"); nút "Lấy hết số tỷ lệ (n)" ở dòng tiêu đề bảng làm y vậy cho mọi mã đang lệch, một lần ghi. Hai đường cùng tính ở `takePlan` (`mesRatio.ts`). Chỉ đổi theo tỷ lệ thì lý do tự điền "Lấy số theo tỷ lệ" (`onlyTookRatio`); đổi thêm thứ khác thì phải tự gõ lý do |
| Trang phiếu: mã đã cấp nhiều hơn số tỷ lệ | Giữ nguyên mã đó và nói lý do trong hộp xác nhận ("đã cấp 1.100, nhiều hơn số tỷ lệ 950"); các mã khác vẫn đổi. Không mã nào đổi được thì hộp chỉ có nút Đã hiểu |
| Trang phiếu: đang hỏi xác nhận mà người khác vừa sửa phiếu | Đọc lại phiếu trước khi ghi; danh sách khác lúc hỏi thì dừng, báo xem lại số mới. Lý do: cửa lưu ghi cả danh sách một lần, không so lại là đè số của người kia. Còn một khe rất hẹp giữa lúc đọc lại và lúc ghi, form sửa cũng vậy |
| Mã đích đếm theo hộp / chai… | Làm tròn số nguyên (cùng luật `qtyIntegerError`) |
| Khai thành vòng (A → B → A), trùng cặp, "áp cho" mã không phải BTP | Hàm DB chặn dưới một khóa chung cả bảng; đổi bản Chung thì xét lại vòng ở mọi kho có khai riêng |
| Sửa / xóa cặp tỷ lệ | Chỉ áp cho mẻ lập sau. Mở lại phiếu cũ không tự đổi số nào; mẻ đang mở, chưa nạp bồn thì được nhắc theo cặp ĐANG khai |
| Trang mẻ hiện tỷ lệ cho ai, tới lúc nào | Người đọc được tỷ lệ (dòng quyền bên dưới), khi mẻ QA nhập số còn sửa được số (đang mở, chưa nạp bồn). Cùng phép tính với form (`savedRatio` trong `utils/mesRatio.ts`), không có bản tính thứ hai ở DB |

- Quyền: khai = `manage_recipe`; đọc = `view_recipe` / `manage_recipe` / `approve_qa` (người lập mẻ). Tỷ lệ cũng là công thức nên không đi chung `GET /production/settings`.
- Lưới: `mesRatio.test.ts` (phép tính) · gói 63 [25t]–[25x] và gói 95 (quyền, phạm vi kho và loại hàng, bốn cấp, nhóm nhiều mã, vòng, đua) · `ui-mes-ratio.mjs` (bốn chức danh thật trên trình duyệt).

**PHIẾU THEO DÕI: MỞ TRƯỚC KHI CẤP NVL · ĐÓNG SAU QA BỒN (26/11 — user chốt; migration `20261126g`).** User: "Bắt buộc phải mở phiếu mới có thể cấp NVL được, để lấy được thời gian bắt đầu, còn đóng phiếu thì sau QA bồn"; ô bắt buộc thôi chặn nạp bồn, thành điều kiện đóng phiếu; phiếu vẫn ghi suốt quá trình; QA bồn đạt mà phiếu chưa đóng ⇒ "Chờ đóng phiếu". Áp cho kho bật cờ chặn theo bước.

| Tình huống | Kết quả |
|---|---|
| Đủ hai duyệt, phiếu CHÍNH (mẫu đang dùng, không phải phiếu bổ sung) chưa bấm "Bắt đầu" ⇒ cấp NVL (quét tem · chọn lô) | 409 `MES_LOG_NOT_STARTED` nêu tên phiếu; `gate.can_consume = false`, `need_open`, bước đang tới `log` (Mở phiếu); nút Quét cấp NVL khoá kèm lý do trong ⋮ |
| Bấm "Bắt đầu phiếu" | Phiếu mở + giờ bắt đầu (như cũ) ⇒ cấp được; bước `rm` |
| Phiếu còn ô bắt buộc trống khi nạp BTP vào bồn | KHÔNG chặn (trước 26/11 chặn) — `fill_blockers` không còn dòng phiếu |
| Đóng phiếu (`POST …/process-log/:form/confirm {confirm:true}`, quyền `qa_release`) trước QA bồn | 409 `MES_LOG_CLOSE_EARLY` |
| Đóng phiếu sau QA bồn mà phiếu còn ô bắt buộc trống | 409 `MES_LOG_REQUIRED` nêu ô |
| QA bồn ĐẠT, còn phiếu của mẻ chưa đóng (phiếu chính · phiếu bổ sung đã chọn · mọi phiếu đã mở) | Tình trạng `closing` "Chờ đóng phiếu" (hồng), bước `close`; đóng hết ⇒ `released` "QA đạt"; mở lại (bỏ xác nhận) ⇒ về `closing` |
| QA bồn KHÔNG ĐẠT | Vẫn "QA loại"; phiếu đóng được (cùng điều kiện ô bắt buộc) |
| Kho không bật cờ | Không chặn gì mới; bước đang tới vẫn xếp Mở phiếu trước Cấp NVL |

Một chỗ cho mỗi luật: phiếu chưa mở = `mes_log_unopened` (cổng cấp + cổng của mẻ) · phiếu chưa đóng = `mes_log_pending` (tình trạng — truyền vào `mes_batch_stage` ở cả ba nơi gọi) · đóng phiếu đọc `mes_batch_gate` (`confirmProcessLog`). Dải bước trang mẻ 9 bước: Trưởng ca duyệt · QA duyệt · **Mở phiếu** · Cấp nguyên liệu · In tem pallet · Check trước khi đổ bồn · Nạp BTP vào bồn · QA bồn · **Đóng phiếu**. Nút: Duyệt → QA duyệt → Bắt đầu phiếu / Phiếu theo dõi → Quét cấp NVL → … → Tới bồn → **Đóng phiếu** (QA, mở phiếu chưa đóng). Trong phiếu: nút "QA xác nhận" đổi tên **Đóng phiếu** (khoá kèm lý do khi chưa tới bước), "Bỏ xác nhận" ⇒ **Mở lại phiếu**. Gói 63 [16d2] [16j] [16m3] [16o] [16p] [16q].

**Cờ `Warehouse.mes_flow_gate`** (Cài đặt MES → "Luồng làm việc của mẻ" → "Chặn theo từng bước"; mặc định TẮT = như trước; staging bật cho Chế biến Ba Vì). Chỉ cờ này gác HAI chỗ chặn (25/11 N1: chặn cấp NVL kiểm trong DB — hàm `mes_consume_flow_gate` gọi trong `mes_consume_scan` / `mes_consume_lot` sau khoá mẻ; controller gọi CÙNG hàm sớm chỉ để báo lỗi trước. Huỷ cấp và xin / duyệt NVL hết hạn KHÔNG bị chặn):
- **cấp nguyên liệu** khi chưa đủ hai duyệt ⇒ 409 `MES_NOT_APPROVED` — `consumeGateError` dùng ở CẢ HAI cửa cấp (quét tem · chọn lô);
- **nạp bồn** ⇒ 409 `MES_NOT_READY` kèm danh sách còn thiếu: hai duyệt · nguyên liệu dưới cận dưới mức lệch (cấp vượt vẫn chỉ tô đỏ) · chưa in tem · chưa quét đủ n/n tem tại đúng bồn (26/11: ô bắt buộc của phiếu KHÔNG còn chặn nạp — thành điều kiện đóng phiếu; cấp NVL thêm điều kiện phiếu chính đã mở).
Một hàm `mes_batch_gate(batch_id)` cho cả màn hình (`getBatch` trả `gate`) lẫn hàm nạp bồn — đừng tự tính điều kiện ở chỗ khác. Mã lô mới, chu kỳ / số mẻ / bồn bắt buộc, QA ở bồn, đúng bồn mới nạp: áp cho MỌI kho, không cần cờ.

**Màn hình:**
- Form Mở / Sửa mẻ (`BatchFormSheet`): Chu kỳ · Số mẻ (gợi ý) · Bồn (in chỗ trống từng bồn) · ô Mã lô chỉ đọc; kế hoạch vượt chỗ ⇒ đỏ tại ô.
- **TÌNH TRẠNG MẺ (18/11 — user: "màu sắc của Mẻ thay đổi theo tình trạng: Duyệt 1 một màu, Chờ QA duyệt một màu, QA block có symbol, đang làm, đã làm xong"):** MỘT hàm DB `mes_batch_stage` (dòng danh sách `stage` · ô tổng · lọc `?stage=` của `mes_batch_page` · trang mẻ `gate.stage` qua `mes_batch_gate`) — trình duyệt không tự tính. Thứ tự: **Chờ duyệt** (xám — chờ trưởng ca, duyệt 1) → **Chờ QA duyệt** (tím — trưởng ca đã duyệt) → **Đang làm** (cam) → **Chờ QA bồn** (xanh dương — đã nạp BTP vào bồn = xong phần sản xuất) → **QA đạt** (xanh lá) / **QA loại** (đỏ + khiên ⛔); **Đã huỷ** (xám gạch). Kho không chặn theo bước: **Mới mở** (chưa cấp NVL) thay cho hai bậc chờ duyệt. Bảng màu: `components/wms/production/BatchStage.tsx` (nhãn · chữ của dòng / mã lô · chấm tab). Danh sách mẻ: cột "Tình trạng" thay hai cột Trạng thái + QA; lọc "Tình trạng"; ô tổng đếm theo tình trạng.
- **TÌNH TRẠNG GHI ĐÚNG BƯỚC (18/11 d — user: "Tình trạng: thể hiện chính xác đang ở bước nào nhé"):** mẻ "Đang làm" ghi **bước đang tới** thay chữ chung: Cấp nguyên liệu · Ghi phiếu · In tem pallet · Check trước khi đổ bồn · Nạp BTP vào bồn (màu cam như Đang làm). Bước đang tới tính ở MỘT chỗ — `mes_batch_gate.step` (migration `20261118d`): bước đầu tiên chưa xong theo đúng thứ tự dải bước (Cấp NVL xong = mẻ có phiếu và không còn mã thiếu dưới mức lệch · Ghi phiếu xong = không còn phiếu bắt buộc chưa mở / ô bắt buộc trống · In tem xong = bộ tem còn hiệu lực · Check xong = đủ n/n tem tại bồn của mẻ); `mes_batch_page` trả `step` cho dòng đang làm (gọi cùng hàm cổng — chỉ dòng của trang đang xem). Dải bước của trang mẻ, nhãn cạnh mã lô và cột Tình trạng đọc CÙNG giá trị; tên bước ở `BATCH_STEP_LABEL`. Ô tổng và lọc vẫn theo `stage` (ô "Đang làm" = tổng các bước). Kho không chặn theo bước: mẻ đã làm thì hai bước duyệt không giữ chân, bước đang tới tính từ Cấp nguyên liệu. Cột Tình trạng rộng 150 px. **Thứ tự cột danh sách (18/11 — user: "Mã lô cho ra sau cùng cũng được: Ngày, Chu kỳ · mẻ, bồn, Bán thành phẩm … cho các ký tự Symbol sau Chu kỳ - mẻ (trong cái ô) kết hợp với chuyển màu sắc"):** Ngày SX (cột ghim, kèm 🔖) · Chu kỳ · Mẻ **+ ký hiệu tình trạng** · Bồn · Bán thành phẩm · Tình trạng · … · Mã lô CUỐI (mã lô ghép từ chu kỳ + mẻ + bồn). Ký hiệu = biểu tượng NÚT của bước đó ở trang mẻ (quét = Cấp NVL · tờ phiếu = Ghi phiếu · máy in = In tem · mũi tên xuống = Check trước khi đổ bồn · thùng = Nạp BTP vào bồn), người = Chờ duyệt, khiên ? = Chờ QA duyệt, bình thí nghiệm = Chờ QA bồn, khiên ✓ / ✗ = QA đạt / loại, cấm = Đã huỷ; màu theo tình trạng; ⓘ ở tiêu đề cột mở chú giải. Một bảng ký hiệu: `StageSymbol` / `StageLegend` (`BatchStage.tsx`). Điện thoại thấy ký hiệu ngay ở cột thứ hai. Khoá độ rộng cột `production_batches_cols_v5` (đổi thứ tự cột ⇒ đổi khoá, vì độ rộng lưu theo vị trí).
- **BỎ "ĐÓNG MẺ" (18/11 — user: "Đóng mẻ không phải bước cần thiết để đổ bồn … nếu đã có Bỏ duyệt QA chặn không cho làm tiếp thì cũng không cần"):** mẻ chỉ còn `OPEN` · `CANCELLED` (CHECK của bảng đã siết; đường /close · /reopen đã gỡ). "Xong" = đã nạp BTP vào bồn (tình trạng). Hệ quả đổi CÙNG lúc: mẻ **giữ chỗ trong bồn tới lần nạp đầu tiên** (`mes_tank_room_check` + phần "sắp vào" của trang Bồn — trước đây đóng mẻ mới nhả phần kế hoạch chưa nạp); dòng của bàn tô đỏ phần còn thiếu khi mẻ đã nạp bồn (thay "mẻ đã đóng"). **Sau khi nạp, sổ NVL của mẻ KHOÁ** (user 18/11 "ok" — câu hỏi "có khoá cấp / huỷ NVL sau khi mẻ đã nạp bồn không"): cấp thêm (quét tem · chọn lô), huỷ dòng cấp, xin / duyệt NVL hết hạn ⇒ 409 `MES_BATCH_FILLED`. Luật nằm ở MỘT chỗ — `mes_open_batch_wh`, cửa chung của năm hàm ghi NVL vào mẻ; `mes_tank_fill` khoá dòng mẻ FOR NO KEY UPDATE để không lọt dòng cấp đúng lúc nạp. Trang mẻ ẩn nút cấp / huỷ / duyệt hết hạn và in dòng "sổ nguyên liệu đã khoá". Cấp nhầm phát hiện sau khi nạp ⇒ sửa tồn ở Tồn kho. "Check trước khi đổ bồn" KHÔNG chờ cấp đủ NVL (user 18/11: "một số NVL sẽ đổ trực tiếp tại bồn") — các NVL đó cấp trước khi bấm "Nạp BTP vào bồn". Cột `closed_at` / `closed_by` / `closed_by_name` để nguyên, không còn ghi.
- **BƯỚC ĐANG SÁNG BẤM ĐƯỢC (28/12 — user: "phần hướng dẫn trạng thái này tương tác vào đó thì hành động được luôn, áp dụng cho cái nào đang sáng thôi"):** bấm bước = bấm đúng nút của bước đó ở đầu trang (`utils/mesStepAction.ts` nối khóa bước với khóa nút; quyền và điều kiện chỉ nằm ở nút). Dịch nằm ở nhiều bồn ⇒ hiện danh sách để chọn bồn. "In tem pallet" khi chưa chọn đủ bồn ⇒ mở "Gắn bồn". Nút đang khóa ⇒ bấm bước thì hiện lý do. Bước đã xong, bước sau, bước "Chờ …" của người khác không bấm được. Thêm bước mới vào dải thì thêm vào `mesStepAction.ts`. Lưới: `mesStepAction.test.ts`, `ui-mes-steps.mjs` (bốn chức danh, hết luồng).
- **NÚT CỦA MẺ (18/11 — user: "cái nào liên quan tới VẬN HÀNH đưa ra ngoài theo tuần tự công việc, cái nào liên quan tới QUẢN TRỊ (sửa, đóng, duplicate…) thì để trong 3 chấm"):** vận hành (`ops`) xếp ĐÚNG thứ tự dải bước, luôn ngoài ⋮ kể cả điện thoại, có chữ: Duyệt phiếu → QA duyệt → Quét cấp NVL → Bắt đầu phiếu / Phiếu theo dõi → In tem pallet → Check trước khi đổ bồn → Nạp BTP vào bồn → Tới bồn (QA). Nạp BTP vào bồn còn bị cổng chặn ⇒ nút khoá nằm trong ⋮ kèm lý do (không chiếm chỗ ngoài). Quản trị (`admin`) luôn trong ⋮, kể cả máy tính: Sửa / đổi bồn · Sửa định mức · Bỏ duyệt · Bỏ duyệt QA · Mở mẻ giống · Huỷ mẻ. Mở mẻ / Mở mẻ giống xong vào trang mẻ, **không tự bật form cấp** (user: "mở mẻ xong đừng tự động vào scan").
- **Điện thoại: chỉ nút TỚI LƯỢT ngoài ⋮ (27/11 — user: "trên điện thoại xem được càng nhiều thông tin table càng tốt. Đưa action tới lượt ra ngoài thôi, còn lại vào ba chấm hết").** `ActionCluster mobilePrimaryOnly`: điện thoại chỉ để nút `primary` (bước đang tới của luồng chặt; luồng không chặt: Cấp NVL / Nạp bồn) ngoài ⋮, cụm chung hàng với mã mẻ; mọi nút vận hành khác vào ⋮ theo đúng thứ tự công việc. Máy tính giữ nguyên.
- **Phiếu theo dõi:** mỗi thẻ phiếu MỘT nút — chưa ghi ⇒ "Bắt đầu" (ghi giờ bắt đầu + mở phiếu), đã ghi ⇒ "Mở phiếu" (người không có quyền ghi: "Xem phiếu"). Trong phiếu mỗi ô là một NÚT (`ProcessLogBody`): ô giờ trống bấm là ghi giờ máy chủ ngay; ô khác (hoặc ô giờ muốn sửa) hiện khung nhập `CellPrompt` (ô số bàn phím số, sai dạng chặn, vượt ngưỡng tô đỏ vẫn lưu; ô giờ có "Giờ hiện tại"; "Xoá ô"). Không còn nút "Lưu phiếu"; "+ Thêm lần" / "+ Thêm ô" / "Về theo mẫu chung" lưu cấu trúc NGAY; "Sửa cấu trúc" có "Lưu cấu trúc" riêng. "Xem thử" ở Cài đặt MES vẽ đúng kiểu bấm ô.
- Trang mẻ: dải 8 bước `FlowStrip` (chỉ hiện khi kho bật cờ); **nút chính = đúng bước đang tới** (bước trước xong mới tới bước sau). **Dải chỉ để XEM, ai cũng thấy đủ 8 bước** (18/11 — user hỏi "có nên cho họ thấy không": thấy để biết mẻ đang ở đâu, đang chờ ai); mọi thao tác ở nút đầu trang, nút chỉ hiện cho chức danh có quyền của bước đó. Bước đang tới KHÔNG phải việc của người xem (thiếu quyền: duyệt trưởng ca `approve_lead` · QA duyệt `approve_qa` · cấp `consume` · ghi phiếu `process_log` · in tem `print_label` · đổ bồn `pour`/`tank_ops` · nạp `tank_ops` · QA bồn `qa_release`) ⇒ chip nền nhạt + đồng hồ cát + **"Chờ …"** đứng đầu nhãn (điện thoại cắt đuôi nhãn). "Tới bồn" chỉ hiện cho người có `qa_release`; "Nạp bồn" KHOÁ kèm lý do (`gate.fill_blockers`) khi cổng của mẻ chưa cho nạp — trước đây mở được form rồi mới thấy bị chặn. Bồn trên header bấm được để đổi. Nhãn QA chỉ hiện. Thẻ phiếu: dấu hiệu Chưa ghi / Đang ghi / Đã ghi đủ / QA đã xác nhận (màu viền), MỘT nút mốc kế tiếp (`formProgress` ở `config/processForms.ts`: mốc = các ô kiểu Giờ của nhóm ô, theo thứ tự mẫu), nút "Mở phiếu" để xem / sửa.
- **Điện thoại (18/11 — user: "xanh dương làm nhỏ lại lấy không gian cho nội dung phía dưới … các số cùng 1 hàng, gốc không cho xuống hàng"):** dải tổng hợp `SummaryBand mobilePairs` ("NHÃN số" nối nhau, đủ 6 ô — 42 px thay lưới ô 81 px); hàng số Cần · Đã cấp · Thiếu · Tồn kho MỘT hàng (cột Cần rộng 1,6 phần để "gốc …" đứng cạnh số; ô số của `MobileNumRow` gỡ sàn chạm 44 px — trước đó số Tồn kho bấm được cao 44 px làm cả hàng cao ra và số tụt xuống, C121).
- **Xem tem đã cấp / Thu gọn** cho CẢ mẻ (18/11 — user: "nút expand cho cả đơn đâu?", rồi "cho nút mở rộng này ra khỏi ba chấm"): nút ở thanh "NGUYÊN LIỆU CỦA MẺ" (mọi cỡ màn, kèm số tem), mở / thu mọi dòng đã cấp cùng lúc. Khi mở (user: "nhìn rõ được các tem pallet được quét thuộc mã nào — tương tự như phần xuất"): dòng nguyên liệu tô nền xanh nhạt, khối tem thụt vào có vạch trái xanh, nhãn cột một lần (Tem / lô · Lượng · %Date · HSD), MỖI tem MỘT dòng — điện thoại cũng là bảng nhỏ như "Mã pallet" của Xuất kho.
- **Mở rộng — toàn cảnh mẻ (27/11 — user: "ở nơi đó chỉ xem được thông số cơ bản của mẻ, còn lại là Mã và số lượng đã cấp … để so sánh được với phiếu chế biến cầm trên tay").** Nút "Mở rộng" cạnh nút xem tem (mọi cỡ màn) mở `BatchOverviewSheet`: thông số mẻ (BTP · công thức · ngày SX · chu kỳ · mẻ · bồn · máy · ca · lượng mẻ) rồi MỖI MÃ MỘT DÒNG: mã · tên · đã cấp (+ gợi ý bao) · ĐVT, dòng tổng theo từng đơn vị (`qtyTotalsByUnit`). Chỉ đọc, chữ to hơn bàn; không in định mức (người không có quyền Xem công thức vẫn mở được).
- **Tab "Đang làm:" nhiều mẻ** (18/11 — user: "giống như xuất, cho lựa chọn tab để làm nhiều mẻ 1 lúc"): 🔖 cạnh mã lô trên trang mẻ và ở ô mã lô của danh sách mẻ ⇒ mẻ thành tab trong dải "Đang làm:" trên trang mẻ, bấm tab để chuyển. Lưu theo tab trình duyệt (sessionStorage, `stores/activeBatchesStore.ts`), tải lại vẫn còn; mã lô / tình trạng của tab cập nhật mỗi lần mở mẻ đó; mẻ không còn (404) tự gỡ. Mỗi tab có nút ✕ (user 18/11: "cho nút X ở trên tab để tắt đi khi cần") = bỏ đánh dấu, đang đứng ở tab đó thì vẫn ở lại trang; chấm tab theo màu tình trạng, QA loại thay chấm bằng khiên đỏ. Khuôn dải dùng chung với Xuất kho: `components/shared/PinnedTabs.tsx`.
- **Đổi tên (18/11, user):** "Đổ bồn" ⇒ **"Check trước khi đổ bồn"** (đứng ở bồn quét từng tem pallet của mẻ — đúng mẻ, đúng bồn mới đổ) · "Nạp bồn" ⇒ **"Nạp BTP vào bồn"** — áp cho nút đầu trang, dải bước, tiêu đề form và nút trên trang Bồn ("Nạp từ mẻ" ở menu bồn giữ nguyên: chọn mẻ từ phía bồn).
- `components/wms/production/BatchFlow.tsx`: `BatchLabelSheet` (in tem 1/4 A4: QR + mã lô + ô lớn Chu kỳ / Mẻ / Bồn / Pallet i/n; vùng in vẽ qua `PrintArea` vào `<body>` và mở hộp in khi ảnh QR vẽ xong — 18/11 bản in từng lệch phải, cắt cột tem, mất trang 2 vì vùng in nằm trong khung trượt, C120) · `PourSheet` (khai bồn · chu kỳ · số mẻ → quét bằng súng / camera / gõ; sai thì băng đỏ; đủ thì Nạp bồn) · `TankQaSheet`.
- Trang Bồn (18/11 g: mặc định là **sơ đồ 2D đầy đủ** `TankMap2D` — thu phóng, vừa màn, bản đồ thu nhỏ, sắp xếp; 18/11 f: sơ đồ gọn `TankBoard` — xem mục "Sơ đồ bồn gọn + báo cáo NVL theo chu kỳ"; thẻ `TankMimic` dưới đây nằm trong khung chi tiết khi bấm một bồn, màu theo tình trạng mẻ): mặc định **SƠ ĐỒ BỒN 2D** (`TankMimic`, nút đổi sang Bảng; nhớ ở `useWmsFilterStore.productionTanks.view`). Theo lối màn hình điều khiển nhà máy: thân bồn trung tính, mực tỷ lệ đúng sức chứa, thang chia 25 / 50 / 75 / 100 %, mỗi mẻ một lớp, màu chỉ nói tình trạng (QA đạt xanh · chờ QA vàng · không đạt / quá hạn lưu đỏ), phần gạch chéo = mẻ đã đặt bồn mà chưa nạp. Realtime qua `production_tank` / `production_batch` (mọi hàm ghi đều chạm `production_tank.updated_at`). `GET /tanks` trả thêm `incoming` · `reserved` · `qa_state`.

**Staging (17/11):** dữ liệu cũ của Chế biến Ba Vì đã xoá theo lệnh user; kho chuyển sang chế độ QR + bật cờ; 20 pallet tồn thử đều có tem (dạng `ddmmyy_mãhàng_1_N_stt_B`, ghi chú "Demo MES — tồn thử có tem QR (17/11)"); bốn chức danh thử `jt-mes-lead` · `jt-mes-qa` · `jt-mes-mixer` · `jt-mes-pour`.

## SƠ ĐỒ BỒN GỌN + BÁO CÁO NVL THEO CHU KỲ (18/11 f — migration `20261118f_mes_cycle_report`)

User 18/11: "vẽ cho tôi bồn, dự kiến 20–30 cái bồn. Hãy tiết kiệm vị trí. Bồn nằm sau khâu của mẻ, vậy mẻ cũng hiện lên trên sơ đồ. Liên kết sơ đồ này với tình trạng để xem real time. Từ đây đi ra được báo cáo NVL — xem real time và lấy được các báo cáo cuối." Hỏi lại, user trả lời: **"theo chu kỳ, chu kỳ là lớn hơn ca, mẻ"** · báo cáo cuối = **"cuối chu kỳ, nhưng tách ra ca, mẻ — từ đó ra được các chỉ số của nhân sự, số liệu"**.

**Sơ đồ bồn gọn** (`TankBoard.tsx` — 18/11 g: đã thay bằng sơ đồ 2D đầy đủ `TankMap2D`, xem mục trên; các luật dưới đây giữ nguyên trong sơ đồ 2D):
- Mỗi bồn MỘT ô ~90–100 px, lưới tự co (`repeat(auto-fill, minmax(88px, 1fr))`): 28 bồn = 3 hàng ở 1280, 4 ô mỗi hàng ở 390. Trên đầu ô là các **mẻ đang làm cho bồn đó** (mẻ gắn bồn từ lúc mở — `incoming`), mỗi mẻ một thẻ "Mẻ n" + ký hiệu + bước ngắn (`BATCH_STEP_SHORT`: Cấp NVL · Ghi phiếu · In tem · Check đổ bồn · Nạp bồn), màu khung `STAGE_CHIP` = màu tình trạng của danh sách mẻ; tối đa 2 thẻ + "+n mẻ"; mũi tên xuống rồi thân bồn: mực theo sức chứa, mỗi mẻ đã nạp một lớp, gạch chéo = mẻ đang làm sẽ vào, % trong bồn, "đang chứa / sức chứa", ĐVT · mã BTP.
- **Màu liên kết tình trạng:** lớp trong bồn tô theo tình trạng CỦA CHÍNH MẺ đó (`STAGE_LIQUID` + `lotStage`): Chờ QA bồn xanh dương · QA đạt xanh lá · QA loại / quá hạn lưu đỏ — trước đây thẻ bồn tô "chờ QA" vàng, "đạt" xanh trời, lệch với danh sách mẻ (vàng = Đang làm). `TankMimic` đổi theo cùng bảng màu; nhãn bồn = "Chờ QA bồn" / "QA đạt" / "QA loại".
- **Dải lọc theo bước** trên sơ đồ: đếm mẻ theo bước (Mới mở · Chờ duyệt · Chờ QA duyệt · Cấp NVL · … · Chờ QA bồn · QA đạt · QA loại — chỉ hiện nút có mẻ); bấm một bước ⇒ chỉ sáng bồn có mẻ ở bước đó (còn lại mờ), bấm lại bỏ lọc.
- **Việc chính để ngoài, ngay trên ô** (luật nút 18/11 k): bồn có mẻ ĐANG LÀM (đã đủ duyệt) ⇒ "Check đổ bồn" (điện thoại ghi "Check"; người có `pour` / `tank_ops`; không chờ cấp đủ NVL như luật 18/11 c); bồn còn lô chưa kết luận ⇒ "QA bồn" (`qa_release`). Bấm ô ⇒ **khung chi tiết** bên phải: thẻ bồn đầy đủ (`TankMimic` + ⋮ thao tác như cũ) · "Mẻ của bồn" (tình trạng · bước, bấm mở mẻ) · nút **"Báo cáo NVL · chu kỳ X"** cho từng chu kỳ của các mẻ trong / sắp vào bồn. Mở một thao tác (form chồng) thì khung chi tiết tự đóng.
- Dữ liệu: `GET /tanks` — `incoming` mang thêm `stage` · `step` · `shift` · `created_at` (MỘT lời gọi `mes_batch_steps(ids)` cho mọi mẻ, cùng hàm cổng `mes_batch_gate` với danh sách mẻ / trang mẻ); lô trong bồn mang `batch_no` · `cycle` · `shift`. Realtime: `prod-tanks` thêm vào `batch_consumption` · `batch_requirement` · `batch_process_log` · `batch_pour_scan` (bảng mới trong `TABLE_QUERY_MAP`) — mọi sổ đổi bước của mẻ làm mới sơ đồ. Dải số trang Bồn trên điện thoại dạng `mobilePairs`.

**Báo cáo NVL — TỔNG QUAN theo thời gian** (22/11, tab MẶC ĐỊNH của trang Báo cáo NVL — `components/wms/production/MesDashboard.tsx`; bộ lọc `productionReport.rtab` (đổi tên từ `tab` để ai cũng mở vào Tổng quan một lần) · `dRange` · `dFrom` · `dTo`). User 21–22/11: "báo cáo chưa chuyên nghiệp, học hỏi MES hiện đại" · "1 ngày 36 mẻ, nhiều tháng, nhiều năm thì sao" · "từ dashboard click vào thì ra dữ liệu xem được". Đã chốt: khuôn "trung tâm điều hành" (`.kpi-console`, `StatCard`, `KpiPanel` — trước chỉ Dashboard + Giám sát vận hành) · không thẻ giá trị ₫ (chưa có giá chuẩn) · không hiệu suất thu hồi (chưa ghi nước) · mục tiêu là cấu hình.

| Tình huống | Kết quả |
|---|---|
| Kỳ xem (23/11 — THEO LỊCH quanh MỐC; user: "3 năm = năm hiện tại, năm trước, năm sau · 1 năm = các tháng của năm · dữ liệu gom luôn · phải có mục chọn theo mốc thời gian") | 1 ngày = ngày mốc, từng mẻ · 7 ngày = tuần **Thứ Hai → Chủ nhật** chứa mốc, theo ngày · 1 tháng = tháng của mốc, theo ngày · 3 tháng = **tháng trước · tháng mốc · tháng sau**, theo tháng · 1 năm = **12 tháng** của năm mốc · 3 năm = **năm trước · năm mốc · năm sau**, theo năm (grain `year`, migration 20261123) · Tự chọn = Từ / Đến, gom theo độ dài (≤ 92 ngày theo ngày · ≤ 400 theo tuần · dài hơn theo tháng). Mốc: ô ngày (1 ngày / 7 ngày) · tháng + năm (1 tháng / 3 tháng) · năm (1 năm / 3 năm), ‹ › lùi tiến một kỳ, "Hôm nay" khi kỳ đang xem không chứa hôm nay; nhớ trong bộ lọc `productionReport.dRange` / `dAnchor`; **mặc định 1 tháng** (tháng này — tuần lịch sáng thứ Hai gần như luôn trống), giá trị cũ '7d' cũng đọc thành 1 tháng. Kỳ so ▲▼ = kỳ liền trước CÙNG kiểu (hôm trước · tuần trước · tháng trước · 3 tháng trước đó · năm trước · 3 năm trước đó) — màn gửi `prev_from` / `prev_to`. Mẻ / ngày chia cho số ngày ĐÃ QUA (kỳ có thể gồm ngày tương lai). Luật kỳ: `utils/mesDash.ts` (periodOf · stepAnchor · drillOf), test `mesDash.test.ts`; trục luôn đủ mọi kỳ (C131) |
| Số lấy từ đâu | MỘT lời gọi `GET /production/dashboard` → `mes_dashboard`. Mẻ đã nạp bồn đọc **sổ tổng hợp** `production_batch_fact` / `production_batch_dev_line` (dựng lúc nạp đầu bằng trigger, dựng lại khi phiếu / lần cấp / ca / ngày / QA của mẻ đổi); mẻ chưa nạp tính trực tiếp. Sổ dòng giữ dòng LỆCH (over / under / extra) VÀ dòng trong dung sai có sửa phiếu hoặc cấp khác phiếu (25/11 B7 — luật `mes_dev_line_keep`; bấm "Sửa phiếu" / "Cấp lệch" ra đủ dòng cộng nên thẻ) — chỗ nào đọc sổ như "dòng lệch" (pareto, ngoại lệ, bảng chi tiết không lọc) phải lọc lại `state IN (over, under, extra)`. Lọc ngày theo `prod_date` thẳng (B5 — cột NOT NULL, bọc COALESCE làm mất chỉ mục). Luật dòng = `mes_line_state` (bản SQL của `cellState`, cùng bảng ca `mesLineStateCases.json`) ⇒ số khớp tab Theo chu kỳ |
| Thẻ số | Mẻ hoàn thành (đã nạp / tổng, mẻ/ngày, đang làm) · Mẻ đạt định mức (% mẻ đã nạp không NVL nào lệch; màu so mục tiêu) · Lệch NVL KG (+ %; mục tiêu ±) · Dòng NVL lệch (vượt · dưới · ngoài định mức · chưa xong) · Thời gian mẻ TB (mở → nạp) · QA bồn đạt. Mỗi thẻ so kỳ trước cùng độ dài (▲▼ màu theo hướng tốt) |
| Khối | Xu hướng lệch % (dải mục tiêu, điểm ngoài dải đỏ) + dải số mẻ có NVL lệch (trục riêng) · 1 ngày: mỗi mẻ một cột · Lệch đến từ đâu (KG sửa phiếu / cấp lệch + số dòng vượt / dưới / ngoài) · Bản đồ nhiệt ca × kỳ (xanh = cấp ít hơn, cam = cấp nhiều hơn, đậm nhất = 2 lần mục tiêu) + bảng theo ca · NVL gây lệch nhiều nhất (số lần lệch, lũy kế, nhóm 80%) · Biểu đồ kiểm soát 300 mẻ gần nhất (trung bình ± 3σ, cần ≥ 10 mẻ) · Theo BTP · Mẻ cần xem (10 mẻ lệch % lớn nhất, NVL lệch chính, nguyên nhân) |
| Bấm vào | Thẻ số · cột "số mẻ có NVL lệch" · ô bản đồ nhiệt · dòng ca / BTP · NVL · Sửa phiếu / Cấp lệch / chip vượt-dưới-ngoài ⇒ hộp **Dữ liệu** (`GET /production/dashboard/detail` → `mes_dashboard_detail`: từng mẻ hoặc từng NVL lệch, tối đa 500 dòng mới nhất kèm tổng, bấm dòng ⇒ trang mẻ) · bấm một kỳ trên đường xu hướng ⇒ **đi sâu đúng một bậc** (năm → 1 năm → 1 tháng → 1 ngày; tuần → 7 ngày), nút ‹ Quay lại về cách xem trước · bấm cột mẻ / chấm kiểm soát / dòng Mẻ cần xem ⇒ trang mẻ |
| Mục tiêu | Cài đặt MES → "Mục tiêu Báo cáo NVL" theo kho chế biến: lệch cho phép ± % (trống = 0,5) · % mẻ đạt (trống = 95). Quyền `configure` |
| Quy mô (đo 22/11, 3 năm × 36 mẻ/ngày) | 3 năm 0,42 s / 72 KB · 1 năm 0,18 s · 3 tháng 0,05 s · 1 ngày 0,007 s; bảng chi tiết 0,08–0,2 s |
| Trong tab Theo chu kỳ | cách xem "Tổng quan" (21/11) đổi tên **"Lệch ca · mẻ"** để không trùng tab Tổng quan của trang |

**Báo cáo NVL theo chu kỳ** (tab thứ hai của trang Báo cáo NVL — `components/wms/production/CycleReport.tsx`; tab thứ hai "Đếm tồn theo ca" = báo cáo theo ca đã có, giữ nguyên; `PAGE_TABS['/wms/production/usage-report']`; bộ lọc `useWmsFilterStore.productionReport` {tab · kho · chu kỳ · cách xem}):

| Tình huống | Kết quả |
|---|---|
| Chu kỳ là gì | (kho chế biến, `production_batch.cycle`) — cùng khoá với số mẻ. Ca của mẻ = ca khai lúc mở mẻ (`production_batch.shift`) — **bắt buộc từ 21/11** (route `zBatchCreate` / `zBatchUpdate`, form Mở mẻ / Sửa mẻ); mẻ cũ chưa khai ca ⇒ nhóm "Chưa ghi ca" |
| Ca trong báo cáo (21/11 — user chốt "Ca 1 là khung giờ, tách theo ngày") | Một nhóm = CA CỦA MỘT NGÀY: cùng tên ca mà mẻ sau cách mẻ trước quá 10 giờ (`SHIFT_GAP_HOURS`) ⇒ ca mới; ca đêm qua nửa đêm vẫn một ca (app chưa có giờ bắt đầu / kết thúc ca). Ngày của ca = Ngày SX của mẻ đầu tiên. Chu kỳ trải nhiều ngày ⇒ nhãn "Ca 1 · 17/11"; một ngày ⇒ "Ca 1". Trước 21/11 gom theo tên ⇒ Ca 1 của hai ngày dồn một cột (C130) |
| So với gì (21/11 — user chốt) | **Định mức = định mức GỐC** theo công thức × kế hoạch (`batch_requirement.qty_standard`), không phải phiếu đã sửa. Lệch = thực cấp − định mức = **Sửa phiếu** (phiếu − định mức: trưởng ca sửa / thêm / bỏ dòng, có lý do) + **Cấp lệch** (thực cấp − phiếu). Dòng bỏ khỏi phiếu vẫn tính (định mức gốc của nó); dòng thêm tay / cấp ngoài phiếu = "ngoài định mức". Trang mẻ (phiếu = lệnh cấp) vẫn so với PHIẾU — chỉ báo cáo đổi mốc |
| Dòng nào có số lệch | Chỉ dòng **đã cấp xong**: cấp tới mức của phiếu hoặc vượt, phiếu không đòi cấp (đã bỏ / ngoài phiếu), hoặc mẻ đã nạp bồn (`cellSettled`). Dòng đang cấp dở ⇒ "Chưa xong", chưa tính (phiếu nâng 90 → 150 mà mới cấp 100 ⇒ chưa xong, dù đã quá định mức) |
| Lệch của mẻ / ca (21/11 — user chốt "KG cộng dồn + số NVL lệch") | **KG**: cộng định mức / phiếu / thực cấp / lệch của các dòng đã xong của NVL tính KG (không cộng KG với BAG) + % = lệch / định mức. **NVL lệch**: số dòng (mẻ × mã, mọi đơn vị) vượt / dưới mức lệch cho phép của công thức hoặc ngoài định mức. Một hàm `devAgg` cho dashboard, dải số, Excel |
| Tổng quan (21/11 — user: "báo cáo đã có dữ liệu thô rồi, vậy cần xem được dashboard ở đây — người ta quan tâm định mức và sự chênh lệch của từng ca, từng mẻ") | Cách xem MẶC ĐỊNH của tab Theo chu kỳ (`CycleDashboard.tsx`; bộ lọc `productionReport.cview`, đổi tên từ `view` để mọi người mở vào Tổng quan một lần). (1) Biểu đồ "Lệch so định mức theo mẻ": mỗi mẻ một cột lệch % KG, xếp theo ca; đỏ = có NVL lệch, xám = trong mức, nhạt = chưa nạp bồn; rê / chạm xem định mức · thực cấp · sửa phiếu · cấp lệch · NVL lệch; bấm ⇒ mở mẻ đó ở bảng dưới. (2) "NVL lệch nhiều nhất" (`materialDevs`, 6 mã, xếp theo số mẻ lệch rồi |lệch %|) — bấm ⇒ sang NVL × ca, mở sẵn dòng đó. (3) Bảng "Theo ca · mẻ": dòng ca (tổng) → từng mẻ (Định mức · Thực cấp · Lệch · Lệch % · Sửa phiếu · Cấp lệch theo KG · NVL lệch · Chưa xong) → bấm mẻ ⇒ từng NVL (định mức ± mức lệch · thực cấp · lệch · sửa phiếu kèm lý do · cấp lệch · tình trạng) + "Mở mẻ ›"; dòng cuối Cả chu kỳ. Điện thoại: lưới số cùng nội dung |
| Chọn chu kỳ | Ô chọn liệt kê chu kỳ mới nhất trước (`mes_cycle_list` — chu kỳ có mẻ ngày SX trong 400 ngày, tối đa 200; gõ tìm ⇒ mọi chu kỳ khớp), mỗi dòng ghi số mẻ · đã nạp bồn · "đang chạy". Mặc định = chu kỳ mới nhất. Từ sơ đồ bồn ⇒ `?wh=&cycle=` mở đúng chu kỳ (rồi gỡ khỏi địa chỉ) |
| Đang chạy / đã xong | Còn mẻ (không tính mẻ huỷ) chưa nạp bồn ⇒ "Đang chạy"; mọi mẻ đã nạp ⇒ "Đã xong". Không có nút chốt: cấp / huỷ NVL đã khoá sau khi nạp bồn (18/11 c) nên số của chu kỳ đã xong không đổi |
| Xem trực tiếp | Số tự làm mới khi có người cấp NVL / sửa phiếu / ghi phiếu / quét đổ bồn / nạp bồn / QA bồn (`prod-cycle` trong `TABLE_QUERY_MAP`), đèn "Trực tiếp · giờ cập nhật" ở đầu trang |
| NVL × ca (20/11 — user: "1 ngày có tới 36 mẻ thì số cột sẽ là nhiều lắm"; trước đó mỗi mẻ một cột) | Mỗi NVL một dòng, CỘT CỐ ĐỊNH: Định mức (gốc) · Phiếu (tô cam khi khác định mức) · Thực cấp · Lệch · Lệch % của CẢ chu kỳ, rồi mỗi CA một cột (thực cấp trên · định mức dưới), cuối là **Mẻ lệch** (số mẻ vượt / dưới định mức hoặc ngoài định mức — `rowDeviations`; 21/11 so với định mức gốc). Bấm dòng NVL (▸) ⇒ từng MẺ xếp dọc ngay dưới (`rowBatchLines`, thứ tự ca → mẻ): Ca · Mẻ · mã lô · định mức (±mức lệch) · thực cấp · lệch · lệch % · tình trạng (`LINE_STATE_LABEL`), tô theo `reqLineState` của phiếu mẻ (thiếu cam · vượt / dưới mức của mẻ đã nạp đỏ); bấm dòng mẻ ⇒ mở mẻ. Định mức = dòng phiếu còn hiệu lực (bỏ dòng đã gỡ); thực cấp = lần cấp chưa huỷ; mẻ huỷ không vào bảng. Điện thoại: mỗi NVL một dòng số (Định mức · Thực cấp · Lệch), bấm mở từng mẻ |
| Ca · Mẻ | Mỗi ca một dải chỉ số (số mẻ · đã nạp · kế hoạch · nạp bồn theo ĐVT · NVL đủ x/y · thiếu · vượt · ngoài phiếu · TB mở → nạp), rồi mỗi mẻ một dòng: ký hiệu · mã lô · BTP · bồn · tình trạng · kế hoạch · nạp bồn · NVL đủ / thiếu / vượt / ngoài phiếu · sai thứ tự · hết hạn QA duyệt · huỷ cấp · mở mẻ (giờ · người) · cấp NVL (giờ đầu–cuối) · nạp bồn (giờ · người) · mở → nạp · QA bồn; dòng cuối "Cả chu kỳ". Ca xếp theo thời gian (ca đêm trước ca sáng hôm sau) |
| Nhân sự | Mỗi người (theo tên) một dòng: ca · số mẻ · mở mẻ · TC duyệt · QA duyệt · lần cấp · mẻ đã cấp · sai thứ tự · hết hạn QA duyệt · cấp phải huỷ · ghi phiếu (số mốc / ô — từ `stamps`) · xác nhận phiếu · in tem · quét đổ bồn · nạp bồn · QA bồn · việc đầu → việc cuối. Chỉ đếm việc trong chu kỳ đang xem |
| Báo cáo cuối | "Xuất Excel" (quyền `export`): **Lệch theo ca · mẻ** (21/11 — giống Tổng quan: dòng ca rồi từng mẻ, cột KG định mức · phiếu · thực cấp · lệch · % · sửa phiếu · cấp lệch + số NVL lệch / vượt / dưới / ngoài định mức / chưa xong, cuối là cả chu kỳ) · **NVL theo ca** (giống màn hình: cả chu kỳ + mỗi ca cặp Định mức · Thực cấp + Mẻ lệch) · **NVL từng mẻ** (mỗi dòng một mẻ × NVL: ca · mẻ · mã lô · BTP · định mức gốc · mức lệch · phiếu · lý do sửa · thực cấp · lệch · sửa phiếu · cấp lệch · tình trạng — 20/11 thay sheet "NVL theo mẻ" mỗi mẻ một cặp cột, user chọn "đổi giống màn hình") · **Ca · Mẻ** · **Nhân sự** · **Tiêu hao NVL (thô)** (18/11 g — cùng khuôn cột với tab Dữ liệu thô: mỗi dòng một phát sinh Cấp / Huỷ cấp, đủ cột cho SAP; đọc `GET /consumption-raw/export?cycle=`, quyền `export`; trước đây sheet "Chi tiết cấp" qua `GET /cycles/lines` — đã gỡ). Tên file `bao_cao_nvl_chu_ky_<chu kỳ>[_dang_chay].xlsx` |
| Dải số (21/11) | Lệch so định mức gốc của cả chu kỳ: Đã nạp bồn x/y · Định mức (KG) · Thực cấp (KG) · Lệch (KG · %) · Sửa phiếu · Cấp lệch · NVL lệch (ⓘ vượt · dưới · ngoài định mức) · Chưa xong · Sai thứ tự (ⓘ kèm số lần hết hạn QA duyệt / cấp phải huỷ). TB mở → nạp và BTP nạp nay ở dòng ca của "Ca · Mẻ"; điện thoại dạng `mobilePairs` |
| Chu kỳ sai dạng | `400 BAD_CYCLE` (cùng luật ô Chu kỳ của form Mở mẻ: chữ + số, tối đa 6) |

- RPC (chỉ đọc, service_role): `mes_cycle_list(p)` · `mes_cycle_report(wh, cycle)` (mẻ · NVL × mẻ · nhân sự) · `mes_batch_steps(ids)` (`mes_cycle_lines` gỡ ở 18/11 g); chỉ mục `idx_prod_batch_wh_cycle`. Migration tự kiểm: Σ thực cấp của bảng NVL × mẻ = Σ lần cấp chưa huỷ, số mẻ khớp, mẻ đang làm có bước.
- Route: `GET /production/cycles` · `GET /production/cycles/report` (quyền `view`); sheet thô đọc `GET /production/consumption-raw/export` (quyền `export`). Phép gom (chia ca theo thời gian, cộng dòng, đếm trạng thái dòng, cộng theo ĐVT — không cộng KG với L) ở `utils/cycleReport.ts`, test `backend/tests/unit/cycleReport.test.ts`.
- Chạy tại máy: `backend/.env` không có `SUPABASE_JWT_SECRET` ⇒ vé realtime rỗng, kênh realtime bị từ chối ⇒ phần "tự làm mới" chỉ nghiệm thu được trên Preview.

## SƠ ĐỒ BỒN 2D ĐẦY ĐỦ + DỮ LIỆU THÔ TIÊU HAO NVL (18/11 g — migration `20261118g_mes_raw_consumption_tank_map`)

User 18/11: "bản đồ 2D làm đầy đủ lên cho tôi, tham khảo các phần mềm tiên tiến về MES để học hỏi và áp dụng. Có thể zoom in zoom out, scroll chứ không nhất thiết phải nằm trong 1 khoang. Ở chế độ fit — bấm nút thì xem được bao quát." và "Báo cáo NVL: về tiêu hao NVL phải làm dạng raw data, có đầy đủ thông tin hết — để còn làm việc với ERP SAP."

**Sơ đồ bồn 2D** (`components/wms/production/TankMap2D.tsx`, thay sơ đồ gọn `TankBoard` đã gỡ; nút Bảng giữ nguyên). Học từ màn tổng quan nhà máy của MES / SCADA (Siemens Opcenter · AVEVA · Ignition; ISA-101 màn vận hành hiệu năng cao, ISA-88 mẻ → thiết bị, ISA-95 khu vực):

| Tình huống | Kết quả |
|---|---|
| Bản vẽ | Lớn, không nhồi vào một khung. Mỗi KHO CHẾ BIẾN là một KHU (khung có tên + số bồn); nhiều kho: màn ngang đứng cạnh nhau, màn dọc chồng lên nhau. Mỗi bồn một ô 260 × 380 điểm: mẻ đang tới (trên) → ống vào → bồn → ống ra → máy đóng gói |
| Thu phóng / rê | Lăn chuột (quanh con trỏ) · chụm hai ngón (quanh điểm giữa hai ngón) · nút + / − · nhãn % (bấm = 100%) · kéo để rê (kéo bắt đầu trên bồn cũng chỉ rê, nhả tay không mở bồn) · phím + − 0 (vừa màn) 1 (100%) ←↑→↓. Không rê trôi hẳn khỏi khung (`keepInView`) |
| Vừa màn | Nút "Vừa màn" (⤢) = cả sơ đồ trong khung, chừa đáy cho chú giải / bản đồ thu nhỏ đang mở. Mở màn: vừa màn nếu tỉ lệ ≥ 40%, còn không mở ở 60% từ góc trái trên (điện thoại với 28 bồn) — kéo / thu phóng để xem tiếp |
| Tầng chi tiết theo tỉ lệ | < 60% TOÀN CẢNH: mã bồn chữ to, mực + %, viên "n mẻ" màu bước xa nhất, dấu ! đỏ. 60–110% VẬN HÀNH: thẻ mẻ "Mẻ n · bước" (tối đa 3, hơn ⇒ 2 + "+n mẻ nữa"), mã · tình trạng · đang chứa / sức chứa · BTP, nút Check / QA bồn. ≥ 110% CHI TIẾT: thẻ mẻ ghi chu kỳ + ca + tên bước đủ, nhãn từng lớp trong bồn (Mẻ n · lượng), tên BTP, hạn lưu |
| Dòng chảy | Ống vào sáng xanh trời + chạy khi có mẻ ở bước Check đổ bồn / Nạp bồn; ống ra xanh lá + chạy khi có Sổ đóng gói ĐANG MỞ rút từ bồn (`packing_runs.tank_id`, `GET /tanks` trả `runs`), viên "▶ Máy X". Nền xám trung tính, màu chỉ cho tình trạng (cùng `STAGE_LIQUID` / `STAGE_CHIP`) |
| Cảnh báo | Bồn quá hạn lưu / QA loại: viền đỏ + dấu !; dải lọc có nút "n bồn cần xử lý" — bấm nhảy lần lượt tới từng bồn |
| Chữ trên thẻ bồn (27/11, user "ko chấp nhận dạng ...") | KHÔNG cắt "…" ở bất kỳ tầng nào (mã bồn, tình trạng, tồn / sức chứa, mã BTP, tên, hạn lưu, chip mẻ, ống ra máy, tên khu). Dòng dài ⇒ `FitText` co cỡ chữ cho vừa (số tồn co tới 85%, còn lại 70%), quá nữa ⇒ xuống dòng ở cỡ lớn nhất cùng số dòng; số tồn chỉ ngắt ở dấu "/", mã ngắt ở dấu "-". Nút việc chính (Check / QA bồn) nằm chung cột thông số, đứng sát đáy bồn — chữ dài đẩy nút xuống, không đè. Khung bồn đang chọn (`TankMimic`) cho xuống dòng. Ratchet `ellipsis_on_tank_card` (C144) |
| Tìm | Ô "Đến bồn…" ⇒ bồn ra giữa khung (≥ 100%), nhấp nháy viền. Dải lọc theo bước như cũ (bồn không khớp mờ đi) |
| Bản đồ thu nhỏ | Góc phải dưới: khu + bồn (màu theo QA) + khung đang xem; bấm / kéo để nhảy. Máy tính mở sẵn, điện thoại tắt sẵn (nút 🗺) |
| Toàn màn hình | Nút ⛶: sơ đồ phủ cả cửa sổ + xin trình duyệt toàn màn hình (màn TV phòng điều hành); khung chi tiết / form vẫn mở được trên đó |
| Trực tiếp | Dải lọc ghi "● Trực tiếp · giờ"; dữ liệu vẫn là `prod-tanks` (thêm `packing_runs` ⇒ `prod-tanks` trong `TABLE_QUERY_MAP`) |
| Sắp xếp sơ đồ | Người có `manage_tank` (Giám sát kho NVL / TP, Quản lý kho toàn quốc) bấm "Sắp xếp" (máy tính) ⇒ kéo bồn tới đúng chỗ ngoài xưởng (bắt lưới 20 điểm). Lần kéo đầu trong một khu GHIM cả khu tại chỗ đang thấy (bồn khác không nhảy). "Lưu chỗ đặt (n bồn)" chỉ gửi bồn khác DB; "Xếp tự động" trả về lưới tự xếp (lưu null); "Huỷ" bỏ nháp. Mọi người thấy cùng bản vẽ (realtime `production_tank`). Bồn chưa đặt trong khu đã có bồn đặt ⇒ xếp hàng ngay dưới |
| Lưu chỗ đặt — luật | `PUT /production/tank-layout {items:[{id,x,y}]}` quyền `manage_tank`; x, y nguyên 0–100000, cùng có hoặc cùng trống (400); trùng bồn 422; bồn không có 404; bồn thuộc kho ngoài phạm vi 403. Ghi một lượt `mes_tank_layout_save` (chỉ dòng đổi thật, đếm số dòng). Cột `production_tank.map_x/map_y` (CHECK cùng null / 0–100000) |

Phép toán thu phóng chung `utils/panZoom.ts` (zoomAt · fitView · pinchView · keepInView · centerOn) — Sơ đồ kho (`WarehouseMap.tsx`) dùng cùng hàm (vừa màn + lăn y hệt cũ; hai ngón nay phóng quanh điểm giữa hai ngón thay vì góc trái trên). Xếp bồn `utils/tankMapLayout.ts` (bestColumns · layoutTanks · pinArea · changedItems · lodOf). Test `backend/tests/unit/panZoom.test.ts` · `tankMapLayout.test.ts`.

**Dữ liệu thô tiêu hao NVL** (tab "Dữ liệu thô" giữa "Theo chu kỳ" và "Đếm tồn theo ca" — `components/wms/production/ConsumptionRaw.tsx`):

| Tình huống | Kết quả |
|---|---|
| Một dòng là gì | MỘT PHÁT SINH như chứng từ kho SAP: **Cấp** (+SL, thời điểm cấp) · **Huỷ cấp** (−SL, thời điểm huỷ — để hạch toán đảo; lần cấp gốc vẫn còn dòng Cấp, ghi "Đã huỷ lúc"). Σ SL có dấu = lượng tiêu hao thực (= Σ lần cấp còn hiệu lực) |
| Lọc | Ngày phát sinh (giờ VN, mặc định 7 ngày gần nhất; tối đa 367 ngày; Đến < Từ ⇒ 400 `DATE_RANGE`) hoặc chu kỳ (khi đó ngày không bắt buộc) · tìm mã NVL / mã lô BTP / tem / lô NCC · Phát sinh (Cấp / Huỷ cấp) · Cờ (sai thứ tự · hết hạn QA duyệt · lần cấp đã huỷ). Phân trang server (50…1000 dòng) — sổ cấp lớn lên theo năm |
| Cột | Phát sinh · Ngày · Giờ · Plant (SAP) · SLoc (SAP) · Kho chế biến · Mã NVL · Tên · Mô tả · SL có dấu · ĐVT (mã app = mã SAP) · Lô NCC · NSX · HSD · Mã NCC (mã SAP) · Tên NCC · Nhà SX · Tem / pallet · Cách cấp · Ngày nhập kho · Chu kỳ · Mẻ · Mã lô BTP · Ca · Ngày SX · Mã BTP · Tên BTP · Bồn · Máy · Tình trạng mẻ · QA mẻ · Người làm · Mã NV · Sai thứ tự · Nguyên tắc · Date nên lấy · Lý do · Hết hạn — QA duyệt · QA duyệt (người · lúc · ghi chú) · Lần cấp lúc · Người cấp · Đã huỷ lúc · Người huỷ · Lý do huỷ · ĐVT nhập · Quy cách · Nhóm NVL · Nhà máy · Mã NMSX · **Mã dòng cấp** (duy nhất — đối chiếu, chống nạp trùng sang SAP) |
| Mã SAP | Plant = `Warehouse.sap_plant` của kho chế biến, không khai thì của NHÀ MÁY cha (CB Ba Vì ⇒ 1102 của Kho Ba Vì); SLoc = `sap_storage_locations` tương tự. Khai ở Cài đặt WMS → Kho |
| Dải số | Phát sinh · Cấp · Huỷ cấp · Tiêu hao <ĐVT> (mỗi ĐVT một ô — không cộng KG với BAG) · Mẻ · Mã NVL · Sai thứ tự · NVL hết hạn |
| Xuất Excel (quyền `export`) | File THÔ: dòng 1 là tên cột, không dòng tiêu đề / gộp ô; ngày YYYY-MM-DD, giờ HH:mm:ss (giờ VN), số là số. 4 sheet: **Tiêu hao NVL** (phát sinh, cũ → mới) · **Định mức – thực cấp** (mỗi dòng mẻ × NVL: định mức chuẩn / của mẻ · mức lệch cho phép · thực cấp còn hiệu lực · lệch · số lần cấp / huỷ / sai thứ tự · cấp đầu–cuối; mẻ có ngày SX trong khoảng hoặc có phát sinh trong khoảng) · **Nạp bồn (BTP)** (sản lượng: mỗi lần nạp bồn) · **Thông tin** (bộ lọc, giờ xuất, ghi chú). Tên `tieu_hao_nvl_tho_<từ>_<đến>[_ck<chu kỳ>].xlsx`. Lật trang 2.000 dòng / lần tới hết (≤ 4,5 MB mỗi phản hồi) |
| Báo cáo chu kỳ | Sheet thứ 4 nay là **Tiêu hao NVL (thô)** — CÙNG khuôn cột (`utils/consumptionRaw.ts` `RAW_EVENT_COLS`) và cùng hàm DB; route `GET /cycles/lines` + hàm `mes_cycle_lines` đã gỡ |

- RPC `mes_consumption_raw(p)` (plpgsql, `force_custom_plan`): `part` events | req | fill · `mode` page (dòng + tổng + dải số) | rows. Chỉ mục `idx_batch_cons_reversed` (huỷ theo ngày) · `idx_tank_mv_fill_at` · `idx_batch_cons_created` (đã có). Migration tự kiểm mọi chu kỳ: số phát sinh = lần cấp + lần huỷ · Σ SL có dấu = sổ · Σ thực cấp của sheet định mức = sổ · số dòng nạp = số lần FILL.
- Route: `GET /production/consumption-raw` (quyền `view`, ≤ 1000 dòng / trang) · `GET /production/consumption-raw/export?part=` (quyền `export`, ≤ 2000 / trang, mặc định cũ → mới). Kho ngoài phạm vi 403; chu kỳ sai dạng 400 `BAD_CYCLE`; ngày không có thật 400.
- Realtime: `prod-consumption-raw` trong `batch_consumption` · `production_batch` · `mes_expiry_approval`. Bộ lọc ở `useWmsFilterStore.productionReport` (raw*). Test khuôn cột `backend/tests/unit/consumptionRaw.test.ts`.

## PHIẾU BỔ SUNG theo mã bán thành phẩm (17/11 — migration `20261117c_mes_extra_forms`)

User: *"BTP dịch thạch chính là 1 phiếu bổ sung thêm của các BTP có tính chất liên quan tới thạch, nếu không có thì bỏ đi. Khi tạo mẻ cũng có thể chỉnh … có thể thêm vào bởi trưởng ca, QA trong chức năng sửa."*

- `production_process_form.optional` = phiếu **bổ sung** (chỉ có ở mẻ được chọn); tắt = phiếu thường, mẻ nào cũng có (MIX). JELLY bật sẵn.
- `production_process_form.material_ids` = mã BTP **mặc định** có phiếu bổ sung đó (Cài đặt MES → Mẫu phiếu → công tắc "Phiếu bổ sung" + chọn mã; chỉ nhận mã có cờ Bán thành phẩm).
- `production_batch.extra_forms` = phiếu bổ sung của MẺ. Một hàm đặt: `mes_batch_set_forms` (mở mẻ · đổi mã BTP · thêm / bớt). Một hàm cho mọi cửa ghi phiếu: `mes_batch_form_error` (PUT phiếu + ghi từng ô `mes_log_cell`). Cổng nạp bồn chỉ đòi phiếu CỦA MẺ. FE: `formsOfBatch` / `defaultExtraForms` (`config/processForms.ts`, cùng luật với `mes_default_forms`).

| Tình huống | Kết quả |
|---|---|
| Mở mẻ mã BTP có trong danh sách mặc định của phiếu bổ sung | Phiếu tick sẵn ở form; mẻ có phiếu đó |
| Mở mẻ mã BTP KHÔNG có trong danh sách | Phiếu không tick; trang mẻ không hiện thẻ phiếu đó |
| Người mở tick / bỏ tick ở form | Theo lựa chọn (gửi `extra_forms`; vắng = mặc định theo mã) |
| Trưởng ca / QA thêm phiếu trên trang mẻ | Nút "Thêm phiếu …" dưới các thẻ phiếu — `PUT /batches/:id/forms` (quyền `open_batch` hoặc `approve_lead` hoặc `approve_qa`); trưởng ca còn chỉnh được trong form Sửa mẻ |
| Bỏ phiếu bổ sung chưa ghi | Được (nút "Bỏ" trên thẻ, hỏi xác nhận) |
| Bỏ phiếu bổ sung ĐÃ ghi | 409 `MES_FORM_HAS_LOG` — dữ liệu của lô; ô tick trong form Sửa mẻ khoá |
| Ghi / bấm giờ phiếu bổ sung mà mẻ chưa có | 409 `MES_FORM_NOT_ON_BATCH` |
| Thêm phiếu thường (MIX) hoặc phiếu lạ vào danh sách bổ sung | 422 `MES_FORM_INVALID` |
| Đổi mã BTP của mẻ | Phiếu bổ sung về mặc định của mã mới; phiếu đã ghi giữ nguyên |
| Mẻ không còn mở | 409 `MES_BATCH_STATUS` — không đổi phiếu |

Gói QA 63 mục [13x1–13x3]. Mẻ cũ có phiếu bổ sung đã ghi được migration giữ phiếu đó trên mẻ.

## CẤP NVL = MỘT LOẠI XUẤT (17/11 — migration `20261117d_mes_consume_rotation`)

User: *"Khi quét tem trong Mẻ thì cũng phải có các chức năng như bên xuất hàng — xem được tồn kho hàng đang ở đâu, date là gì, tình hình FIFO đã phù hợp chưa. Bản chất nó cũng là 1 loại xuất hàng thôi mà?"*

**Một luật với quét xuất:** nguyên tắc FEFO / FIFO / LIFO + "bắt buộc" lấy theo cấu hình 2 tầng Kho → Loại kho (`rotationConfigOf`), khoá xếp `rotationSortKey`, vi phạm `isRotationViolation`, pallet so được `isPickEligible`, lý do vượt rào `ROTATION_REASONS`, quyền `outbound.rotation_override` (một năng lực "được lấy khác thứ tự"). Khác duy nhất: **tập so sánh** = tồn của KHO CHẾ BIẾN theo cột `warehouse_id`, trạng thái IN_STOCK / PARTIAL (đúng tập `mes_consume_scan` cho rút) — pallet kho chế biến thường chưa xếp ô. Code: `mesPickContext` · `mesRotationCheck` (`productionController.ts`). Bản nhắc FEFO tự tính ở màn hình (chỉ biết HSD ghi trên tem) đã gỡ.

| Tình huống | Kết quả |
|---|---|
| Mở cấp một nguyên liệu (nút "Cấp …" trên bàn của mẻ) | Bảng **Lấy ở đâu** (`GET /batches/:id/pick-list?material_id=`) **GOM THEO DATE** như "Tồn kho theo %Date" của Xuất kho (sửa 17/11 khuya — user: "1 mã có 200 pallet thì có 200 dòng ư?"): mỗi dòng một nhóm = ngày luân chuyển · vị trí · tình trạng; cột # · {HSD / NSX} (hạng gộp vào ô ngày) · %Date · Vị trí · Còn (ĐVT in một lần ở nhãn cột) · ▸; bấm ▸ thấy từng tem, bấm mã tem mở chi tiết pallet. Hạng 1★ = lấy trước, tính CHUNG cả có tem lẫn không tem; nhóm hết hạn chưa duyệt và nhóm QA giữ xuống cuối, không xếp hạng. **Cửa Quét tem (18/11 — user: "cho xuống dưới cùng … mặc định là thu gọn hết, bấm vào mới hiện ra"):** bảng nằm DƯỚI CÙNG form (sau ô lượng), mặc định THU GỌN thành một thanh "📍 Lấy ở đâu · FEFO · n tem · m nhóm ▾" — bấm mới mở, các nhóm bên trong cũng đóng sẵn; mỗi lần mở form lại thu gọn. Dòng nhắc "nên lấy hàng KHÔNG tem trước" vẫn luôn hiện. Cửa Không có tem giữ bảng lô ngay dưới ô Nguyên liệu vì đó là chỗ CHỌN lô. **18/11 d (user: "thể hiện cả tem lô nữa … trong sx họ dùng FEFO"):** bảng của cửa Quét tem GỘP hàng có tem + lô không tem, đúng thứ tự chung server xếp (`pos` của từng nhóm — hạng 1★ có thể là lô không tem; FE không tự so ngày); thanh ghi "FEFO · n tem · m lô · k nhóm"; nhóm có tem và từng tem ghi **số lô in trên tem** (`InventoryEntry.batch`, dòng riêng dưới mã tem). Nguyên tắc FEFO lấy từ Cài đặt WMS → Kho (mục Lấy hàng: nguyên tắc + "Bắt buộc lấy đúng thứ tự"), Loại kho khai riêng được. **18/11 tối: kho Chế biến Ba Vì đặt FIFO — FIFO nay so NGÀY NHẬP KHO** (luật chung, xem `docs/modules/outbound.md` mục FIFO / LIFO): cột ngày của bảng ghi "Ngày nhập", thẻ tem vừa quét ghi thêm "nhập dd-mm-yyyy" |
| Kính lúp cột Tồn kho trên bàn của mẻ | Hộp "Tồn kho chế biến theo %Date" — cùng bảng nhóm, hai phần Có tem / Không có tem (như kính lúp cột Kho của Xuất kho) |
| Dòng của bàn đã có lần cấp (18/11 — user: "expand sau khi quét xong tương tự bên xuất") | Dưới tên nguyên liệu: **▸ n tem · m lô** (đếm tem / lô khác nhau); bấm mở **từng tem / lô đã cấp** — cùng khuôn "pallet đã quét" của Xuất kho: Tem / lô · Lượng (ĐVT ở nhãn cột) · **%Date lúc cấp** · NSX · HSD · **Date cũ nhất** (hàng nên lấy trước lúc cấp). Tem sai thứ tự: mã đỏ + "⚠ Date cũ nhất"; hàng hết hạn đã duyệt: HSD đỏ "QA duyệt". %Date và HSD do server tính ở `GET /batches/:id` (`consumption[].pct_date` theo giờ ghi dòng, cùng `computePctDate` của "Lấy ở đâu"; `expiry_date` = `expiry_calc`). Điện thoại: mỗi tem hai dòng. Component `ConsumedTems` |
| Quét tem | Dòng tem thêm %Date; băng **Đúng thứ tự** (xanh) hoặc **Sai thứ tự** chỉ đúng tem phải dùng trước + ô của nó |
| Sai thứ tự, kho / loại kho KHÔNG bắt buộc (Chế biến Ba Vì hôm nay: FEFO, không bắt buộc) | Băng vàng, vẫn cấp được — đúng quyết định 14/11 "nhắc thôi"; dòng cấp ghi `rotation_violation = true`, nhật ký cấp NVL hiện nhãn "Sai thứ tự" |
| Sai thứ tự, kho BẮT BUỘC, người có quyền `outbound.rotation_override` | Chọn lý do trong danh sách (pallet bị chắn / hỏng / …) rồi mới cấp; lý do lưu ở `rotation_override_reason` |
| Sai thứ tự, kho BẮT BUỘC, người KHÔNG có quyền | Băng đỏ "Cần người có quyền duyệt lấy khác thứ tự", nút Xác nhận khoá; gọi thẳng API ⇒ 422 `ROTATION_VIOLATION` |
| Thiếu lý do khi kho bắt buộc | 422 `ROTATION_REASON_REQUIRED` |
| Hàng hết hạn | **CHẶN, cho qua khi QA duyệt** (user chốt 17/11) — xem mục dưới |
| "Không có tem" (chọn lô) | **CÙNG khuôn và CÙNG luật** với quét tem (17/11 — user: "đồng bộ luôn phần không có tem"): bảng lô gom theo LÔ (NSX + mã lô) có hạng · HSD · %Date · Vị trí · Còn · ▸ (mở thấy từng dòng tồn: vị trí · ngày nhập); chọn sẵn lô hạng nhỏ nhất; chọn lô sai thứ tự ⇒ băng vàng / đỏ như quét tem; kho bắt buộc ⇒ lý do + quyền, dòng cấp LOT ghi đủ vết luân chuyển. Trước đó cửa này chỉ có câu nhắc tự so ở màn hình — hai cửa cùng một sổ khác luật (C20 LẶP) |

Sổ cấp: `batch_consumption` + `rotation_violation` · `rotation_principle` · `rotation_best_date` · `rotation_override_reason` (cùng bộ cột `OutboundScanEntry`) — CẢ hai cửa `mes_consume_scan` / `mes_consume_lot`. Chặn "bắt buộc" một hàm `rotationGate` cho cả hai cửa. Hàng nên lấy trước là hàng KHÔNG tem ⇒ form quét tem nhắc "cấp ở 'Không có tem'". Gói QA 63 mục [2r1–2r4] · [2g1–2g2] · [2l1].

## NVL HẾT HẠN — CHẶN, CHO QUA KHI QA DUYỆT (17/11 khuya — migration `20261117e_mes_expiry_qa`)

User chốt: *"Chặn và cho qua khi QA duyệt"*. Chỉ áp ở HAI cửa cấp NVL vào mẻ. **Xuất kho không đổi** (user chốt 20/09 cho xuất hàng hết hạn — xuất huỷ), kể cả "xuất tiêu hao" ở kho chế biến.

- **Hết hạn** = HSD hiệu lực `InventoryEntry.expiry_calc` (trigger `inventory_expiry_calc`: HSD trên tem → NSX + hạn dùng của lô / NCC / mã) **< hôm nay giờ VN** (`mes_vn_today()`). Ngày HSD còn dùng được. Không biết HSD ⇒ không chặn.
- **Duyệt theo TỪNG MẺ, TỪNG TEM (entry) hoặc TỪNG LÔ không tem** — sổ `mes_expiry_approval`, một dòng / (mẻ, đối tượng) — khoá `E:<entry>` hoặc `L:<mã>|<NSX>|<mã lô>` (`mes_lot_subject`).
- Cửa ghi `mes_consume_scan` / `mes_consume_lot` tự kiểm trong CÙNG giao dịch trừ tồn, ghi id dòng duyệt lên `batch_consumption.expiry_approval_id`.
- Quyền `production.approve_expired` — CHỈ chức danh QA: Nhân viên QA NVL · Nhân viên QA TP · QA Manager · QA chế biến (user 18/11 "Bỏ" ở Quản lý kho NPP / site / toàn quốc — migration `20261118_mes_expiry_perm_qa_only`; gói 63 [2e7] gác). Duyệt vẫn theo TỪNG MẺ (user 18/11: "duyệt từng mẻ đi, tính sau"); không thêm thông báo chuông cho QA (user 18/11: "ko cần").

| Tình huống | Kết quả |
|---|---|
| Quét tem / chọn lô HẾT HẠN, chưa có QA duyệt cho mẻ này | Băng đỏ "Tem / Lô này đã hết hạn (HSD …, quá N ngày) — chỉ cấp vào mẻ khi QA duyệt" + nút **Gửi QA duyệt**; nút Xác nhận cấp khoá; gọi thẳng API ⇒ 422 `MES_EXPIRED` |
| Bấm "Gửi QA duyệt" (`POST /batches/:id/expiry-approvals`, quyền consume) | Dòng duyệt CHỜ; băng đổi "Đã gửi QA duyệt — chờ QA"; vẫn 422 `MES_EXPIRED` tới khi duyệt |
| QA mở trang mẻ | Mục **"NVL hết hạn — QA duyệt cho mẻ này · n chờ duyệt"** dưới tiêu đề Nguyên liệu: tem / lô · HSD · người gửi · lúc gửi; ô căn cứ + **Duyệt cho dùng** / **Từ chối** (`POST /batches/:id/expiry-approvals/decide`, quyền `approve_expired`, căn cứ BẮT BUỘC) |
| QA duyệt | Form của người cấp (đang mở) tự mở khoá (realtime `mes_expiry_approval`) — băng xanh "QA … đã duyệt cho mẻ này: <căn cứ>"; hàng đó vào lại thứ tự (FEFO ⇒ thường hạng 1); dòng cấp mang nhãn **"Hết hạn · QA duyệt"** trong nhật ký |
| QA từ chối | Cấp ⇒ 422 `MES_EXPIRED_REJECTED`; người cấp gửi lại được (về CHỜ) |
| QA đứng tại bàn (người có cả consume lẫn approve_expired) | Ô căn cứ + nút "QA duyệt cho dùng" / "Từ chối" ngay trong form cấp — chưa có yêu cầu vẫn duyệt thẳng được |
| Người không có quyền gọi API duyệt | 403 |
| Gửi / duyệt hàng CÒN hạn | 422 `MES_NOT_EXPIRED` |
| "Lấy ở đâu" | Nhóm hết hạn chưa duyệt nhãn đỏ "Hết hạn", KHÔNG xếp hạng (FEFO không bắt lấy hàng hết hạn trước); đã duyệt ⇒ vào lại thứ tự, ghi "hết hạn · QA đã duyệt" |

Code: migration `20261117e` (`mes_expiry_subject` · `mes_expiry_request` · `mes_expiry_decide` · cổng trong `mes_consume_scan` / `mes_consume_lot`); `productionController.ts` (`mesPickContext` đọc sổ duyệt của mẻ · `expiryView` · `expiryRequest` / `expiryDecide`); FE `ConsumeSheet` (`ExpiryLine`) · `ProductionBatchDetail` (`ExpiryApprovalsBlock`) · `MesStockGroups`. Gói QA 63 [2e1–2e6] · [14c]. Chưa có: thông báo đẩy cho QA khi có yêu cầu mới (QA thấy ở trang mẻ).

## HÀNG CHẶN — NVL ĐÃ MẤT (25/11 — rà soát MES, user chốt; migration `20261125h_mes_block_stock`)

User: "Về nguyên lý tồn phải về làm tồn ảo trước, nhưng nếu nó đã sử dụng hoặc không tái dùng được phần nào thì phải được ghi nhận (block toàn bộ hoặc phần nào, có lý do)" · "Huỷ lô nào thì tồn lô đó hồi về, block đúng lô. Điều chỉnh thì làm đúng lô block" · "Phần mềm chạy riêng biệt, khi kiểm kê thực tế đối chiếu với SAP ⇒ cần show ra được phần chênh lệch là gì". Chốt: quyền **Điều chỉnh tồn** (`inventory.adjust`); sổ chênh lệch là **tab riêng**; **chỉ kho chế biến**.

Mô hình = **hàng chặn** (như tồn bị chặn của SAP), sổ `inventory_block` (mỗi dòng một lô bị chặn: tem · mã · lượng · đã xoá · đã bỏ chặn · lý do · nguồn · mẻ · dòng cấp) + `inventory_block_event` (mỗi lần xoá / bỏ chặn). Phần chặn RA KHỎI `cartons_remaining` của lô ⇒ không cửa cấp / xuất / nhặt / fill nào lấy được mà **không cửa nào phải sửa**; nhưng vẫn nằm trong **tồn sổ** của kho (một hàm `mes_block_open`).

| Tình huống | Kết quả |
|---|---|
| Huỷ cấp một dòng, không chặn | Như cũ: hoàn đủ về đúng tem / lô, dùng lại được |
| Huỷ cấp 50, chặn 20 (lý do bắt buộc) | Lô +30 dùng được; 20 thành hàng chặn của ĐÚNG lô đó. Tồn sổ của kho +50 (30 + 20 chặn). Dữ liệu thô vẫn là Huỷ cấp −50 (SAP hạch toán đảo đủ) |
| Chặn âm / lớn hơn lượng đã cấp | 422 `MES_BLOCK_QTY` · mã có đơn vị thùng mà chặn lẻ ⇒ 422 (số gốc phải nguyên) |
| Huỷ mẻ chưa cấp NVL | Như cũ (hỏi xác nhận) |
| Huỷ mẻ đã cấp NVL (mẻ hỏng trước khi nạp bồn) | Form liệt kê mọi dòng cấp, mặc định hoàn hết, nút Hoàn hết / Chặn hết, mỗi dòng một ô Chặn, một lý do. MỘT giao dịch (hàm `mes_batch_cancel`): hoàn từng dòng + chặn đúng lô + mẻ Huỷ (ghi `cancel_reason` · người · lúc) |
| Huỷ mẻ gửi không đủ / sai tập dòng cấp (màn mở lâu, có người cấp thêm) | 409 `MES_LINES_CHANGED` — tải lại; không huỷ theo bản cũ. Không gửi dòng mà mẻ còn cấp ⇒ 409 `BATCH_HAS_CONSUMPTION` |
| Huỷ mẻ đã cấp mà thiếu quyền Huỷ dòng cấp (`production.reverse`) | 403 (nút Huỷ mẻ khoá kèm lý do) |
| Kho bật "Chặn huỷ cấp của ca đã chốt", dòng cấp thuộc ca đã chốt | Huỷ cấp dòng đó: 409 như cũ. Huỷ mẻ: dòng đó GIỮ là cấp cho mẻ huỷ (hao hụt của mẻ), các dòng khác hoàn / chặn bình thường |
| Mẻ đã nạp bồn | Không huỷ được (như cũ) |
| Báo cáo ca | **Tồn sổ = dùng được + đang chặn** ("tồn về làm tồn ảo trước"), dòng ghi "gồm X chặn" · cột **Điều chỉnh** (tay / kiểm kê / nạp Excel / xoá hàng chặn trong ca) chỉ hiện khi có · sổ cân: đầu + nhập − dùng + hoàn + điều chỉnh = sổ |
| Ca đã chốt MỚI NHẤT, mã đếm thiếu, có lô chặn trước lúc chốt | Nút **Điều chỉnh tồn theo số đếm** (quyền Điều chỉnh tồn): xem trước từng lô sẽ xoá (lô chặn cũ trước, tối đa bằng phần thiếu), chọn mã, xác nhận ⇒ xoá khỏi tồn sổ đúng lô chặn; báo cáo ghi "đã xoá X chặn" + người / lúc |
| Thiếu nhiều hơn hàng chặn · hoặc đếm thừa | KHÔNG tự trừ / cộng (không biết lô) — "điều chỉnh từng lô ở Tồn kho" |
| Ca cũ hơn (đã có ca chốt sau) · đã điều chỉnh rồi · ca chưa chốt | Không cho (409 `MES_ADJUST_NOT_ALLOWED`) — phần lệch của ca cũ đã nằm trong số của ca sau; điều chỉnh hai lần là trừ hai lần |
| Xoá / bỏ chặn từng lô ngoài báo cáo ca | Tab **Chênh lệch tồn** → Đang chặn: **Xoá khỏi tồn** / **Bỏ chặn** (trả về dùng được) một phần hoặc hết — quyền Điều chỉnh tồn; quá phần đang chặn ⇒ 422 |
| Kiểm kê đối chiếu SAP | Tab **Chênh lệch tồn** (Báo cáo NVL, chọn kỳ): theo mã — tồn sổ hiện tại · đang chặn · chặn / bỏ chặn / xoá hàng chặn / điều chỉnh khác trong kỳ · **chênh lệch so SAP = điều chỉnh khác − xoá hàng chặn** (SAP nhận Cấp / Huỷ cấp qua Dữ liệu thô); bấm mã ⇒ từng tác động; Excel 4 sheet |

- Hàm: `mes_consume_reverse_line` (lõi dùng chung huỷ cấp + huỷ mẻ; khoá mẻ trước dòng cấp — cùng thứ tự với huỷ mẻ, không khoá chéo) · `mes_consume_reverse` (thêm `qty_block`) · `mes_batch_cancel` · `mes_block_act` (WRITE_OFF / RELEASE, khoá chia sẻ theo kho như mọi cửa đổi tồn) · `mes_shift_adjust_plan` (MỘT hàm kế hoạch cho xem trước lẫn thực hiện) · `mes_shift_adjust` (khoá độc quyền như chốt ca) · `mes_stock_variance` (summary · events · blocks) · `mes_wh_adjust` · `mes_block_open`. `mes_shift_calc` đổi kiểu trả về (+ `blocked`, `adjusted`).
- Route: `POST /production/consumption/:id/reverse` nhận `qty_block` · `POST /production/batches/:id/cancel` nhận `reason` + `lines` · `GET /production/shift-reports/:id/adjust-plan` · `POST …/adjust` · `POST /production/blocks/:id/write-off` · `…/release` (4 route này `inventory.adjust`) · `GET /production/stock-variance` (`view`) · `…/export` (`export`).
- Realtime: `inventory_block` · `inventory_block_event` ⇒ sổ chênh lệch, sổ ca, kế hoạch điều chỉnh, chi tiết mẻ, sổ pallet; `InventoryAdjustmentLog` thêm sổ chênh lệch + sổ ca. Sổ pallet thêm Chặn · Bỏ chặn · Xoá hàng chặn.
- Màn: `components/wms/production/BlockSheets.tsx` (huỷ dòng cấp · huỷ mẻ · điều chỉnh theo số đếm · xoá / bỏ chặn) · `StockVariance.tsx` (tab). Gói QA 63 mục [20] + [14g]; khối DO tự kiểm của migration.
- Còn để ý: hàng chặn mà vẫn nằm nguyên trong kho (bao hỏng để riêng) thì phải xoá / bỏ chặn trước khi Kiểm kho đếm kho chế biến — Kiểm kho chỉ so với tồn dùng được, chưa biết phần chặn.

## Trang / nghiệp vụ

Nhà máy sữa: NVL → **mẻ chế biến** → bán thành phẩm (BTP) trong **bồn** → **Sổ đóng gói** → pallet thành phẩm. User chốt 14/11: thiết kế trước khi có kết quả phiếu khảo sát; giai đoạn 1 = nối lô + tồn theo bồn; rút NVL = quét tem HOẶC chọn lô + số lượng; mẻ tạo tay trong app; mã lô tự ghép từ chu kỳ + số mẻ + bồn (17/11 — xem mục Luồng làm việc của mẻ); bồn chưa QA thả = cho rót, chỉ cảnh báo (công tắc); quá hạn lưu bồn = chỉ cảnh báo; lượng rút khai khi đóng trang sổ.

- **Kho chế biến = KHO PHỤ NỘI BỘ** (`Warehouse.parent_warehouse_id`, có từ 10/07) — mẻ và bồn chỉ mở / khai ở kho phụ (422 `NOT_PRODUCTION_WAREHOUSE`). KHÔNG thêm loại kho mới (32 chỗ so `CENTRAL`/`NPP`). NVL sang kho chế biến bằng chuyển kho / Xuất luôn có sẵn, pallet giữ tem gốc — **hoặc kho chế biến tự tạo phiếu nhập** (Nhập SX, có ô NCC tuỳ chọn) như kho thường (user chốt 19/11 "cứ cho nhập đi thôi, không sao"; trước đó kho phụ bị chặn tạo phiếu, chỉ nhận chuyển kho). Tab Nhập NCC bắt chọn xe đăng ký cổng ⇒ kho chế biến không dùng Đăng ký cổng thì dùng Nhập SX.
- **Rút NVL vào mẻ** — hai đường, cùng sổ `batch_consumption`, cùng luật trừ tồn (kho của mẻ · không QA giữ qua `qa_is_hold` · còn > 0 sau giữ chỗ · mã có đơn vị nhập phải số nguyên base):
  - quét tem ⇒ `scan-check` (tem ở kho khác nói tên kho; mã tồn gộp nhiều lô ⇒ 409 `POOLED_CODE`) ⇒ `consume-scan` (hàm `mes_consume_scan`, khoá dòng);
  - "Không có tem" ⇒ chọn mã + lô (NSX / mã lô tem, hàm `mes_stock`) ⇒ `consume-lot` (hàm `mes_consume_lot`, FEFO trong lô, thiếu thì KHÔNG trừ dở).
  - Hai đường CÙNG luật trạng thái (chỉ IN_STOCK / PARTIAL); đường lô khớp ĐÚNG (NSX, mã lô) đã chọn — lô không mã lô không ăn sang lô có mã lô cùng NSX (14/11, `20261114d`, C110).
  - Huỷ dòng rút = hoàn đúng dòng tồn + giữ vết (quyền `reverse` riêng — chưa tự cấp cho chức danh nào). 25/11: phần không tái dùng được ⇒ hàng chặn của đúng lô (mục HÀNG CHẶN).
  - Dòng tồn đã vào mẻ không xoá được (FK RESTRICT — chuỗi truy xuất).
- **Bồn** (`production_tank` + `tank_lot` + `tank_movement`): một bồn một mã BTP (chặn trộn mã), đơn vị bồn = base của mã BTP (L/KG), chặn vượt sức chứa (khoá dòng bồn). Nhiều mẻ chung một bồn được ⇒ mọi lần lấy ra (`mes_tank_take`: rút cho trang sổ · xả · điều chỉnh giảm · chuyển đi) **chia theo tỷ lệ lượng còn của từng mẻ**, làm tròn 3 số lẻ, phần dư vào lô lớn nhất. Chuyển bồn giữ lúc nạp + hạn lưu gốc (trộn thì hạn theo phần cũ nhất). Điều chỉnh mức bắt buộc lý do.
- **Sổ đóng gói rút từ bồn:** trang sổ chọn bồn của chính kho hoặc kho phụ trực thuộc (`tanks-for-run`); đóng trang khai lượng rút ⇒ hàm `mes_close_run` đóng trang + rút bồn trong MỘT giao dịch. Rút gặp lô chưa QA thả ⇒ công tắc 2 tầng Kho + Loại kho `production_qa_gate` (OFF / WARN mặc định / BLOCK — hàm DB `mes_tank_qa_gate`); quá hạn lưu ⇒ chỉ cảnh báo; cảnh báo lưu vào `tank_movement.warning`. **Lô QA LOẠI (REJECTED) khác lô CHỜ QA (14/11, C111):** không nạp vào bồn, bồn đang chứa nó không rút cho đóng gói được BẤT KỂ công tắc (409 `MES_QA_REJECTED`) — công tắc chỉ nói về lô HOLD; xả bỏ / chuyển / điều chỉnh vẫn làm được. Lượng bồn giữ tối đa 3 số lẻ (`round3` ở controller + lưới tổng phần chia trong `mes_tank_take`). Form Giờ kết thúc của trang GẮN BỒN bắt khai lượng rút (0 = không rút) — để trống từng đóng trang âm thầm, mất đường truy xuất.
- **Sửa / khai bù lượng rút SAU khi trang đã đóng (14/11 tối, user chốt "Sửa được"):** `POST /wms/packing-runs/:id/tank-draw` `{ tank_qty (TỔNG mới, 0 = không rút), reason }` — quyền `packing.edit`, hàm `mes_run_redraw`. Sổ bồn CHỈ GHI THÊM: tăng ⇒ rút thêm phần chênh qua `mes_tank_take` (cùng luật QA, chia theo tỷ lệ các mẻ ĐANG trong bồn); giảm ⇒ trả phần chênh về bồn chia theo tỷ lệ lượng thuần trang đã rút của từng mẻ (dòng DRAW dấu +, kèm lý do; lô đã cạn thì mở lại, giữ lúc nạp + hạn lưu gốc). Chặn: trang đang mở (409 `MES_RUN_NOT_CLOSED`) · chưa gắn bồn · bồn nay đã chứa mã khác (cả rút thêm lẫn trả về — 25/11 X4; trước chỉ chặn trả về) · vượt sức chứa · rút thêm quá lượng bồn có. Mọi chỗ đọc "trang rút bao nhiêu từ mẻ nào" phải cộng ĐẠI SỐ các dòng DRAW (`mes_genealogy` chỉ nối cặp có lượng thuần > 0 và trang chưa hủy; FE `runDrawn`). **Hủy trang sổ (25/11, X3 — user chốt):** chỉ khi 0 pallet VÀ lượng rút bồn thuần = 0 — còn rút ⇒ 409 `RUN_HAS_TANK_DRAW` "sửa lượng rút về 0 trước" (hàm `packing_run_cancel` khoá trang, cùng khoá với `mes_run_redraw`); trước đây trang đã đóng có rút mà 0 pallet vẫn hủy được ⇒ bồn hụt vĩnh viễn.
- **Lô QA loại ⇒ muốn dùng lại (kể cả hạ cấp) thì QA đổi kết luận ở trang Bồn (17/11; trước đó ở trang mẻ)** — không có đường vòng nào khác (user xác nhận 14/11 tối). Hạ cấp (KPH) KHÔNG có trạng thái riêng — user chốt 14/11: "không cần, bấm Thả là được"; đừng đề xuất lại.
- **Truy xuất sản xuất:** `GET /wms/production/genealogy?kind=BATCH|FG_PALLET|RM_PALLET` (hàm `mes_genealogy`) — phạm vi = kho được giao + kho phụ trực thuộc (chỉ đọc). Đi tiếp từ pallet TP tới NPP / xe = `lot_trace` sẵn có.
- **Danh sách mẻ:** hàm `mes_batch_page` trả dòng + tổng + ô band trong MỘT lời gọi.
- Lỗi nghiệp vụ từ hàm DB: `MESERR:<MÃ>|<câu>` ⇒ controller dịch 404 / 422 / 409 `MES_<MÃ>`.
- Chuỗi truy xuất lô ⇒ KHÔNG đăng ký lưu trữ / xoá theo hạn.

## Bỏ giấy ở xưởng (14/11 đêm — user: "khi cho NVL vào mẻ, user viết tay vào giấy rồi lại nhập vào Excel. Mục tiêu của tôi là bỏ các tờ giấy này đi")

Ba biểu mẫu giấy trong `Du lieu mau/NB-QA-BM-CB.01 BÁO CÁO SỬ DỤNG NGUYÊN VẬT LIỆU.xlsx` được thay bằng ba thứ dưới đây. User chốt: ghi trên CẢ điện thoại lẫn máy tính; làm cả ba một lượt.

- **BÀN LÀM VIỆC CỦA MẺ** (user: "hình dung có 1 bàn làm việc của mẻ đó — mẻ yêu cầu NVL như thế nào, số lượng bao nhiêu thì user thao tác với bàn làm việc đó phải input thông tin vào đầy đủ"). Trang chi tiết mẻ mở đầu bằng khối "Nguyên liệu của mẻ": mỗi nguyên liệu một dòng — yêu cầu · đã cấp · còn thiếu · tồn kho chế biến · cách cấp · tình trạng · nút **Cấp** (điện thoại: danh sách gọn, không cuộn ngang). Một lời gọi `mes_batch_board`.
  - **Định mức** (`production_recipe` + `_line`, trang Định mức, quyền `manage_recipe`): mỗi mã BTP MỘT định mức cho một cỡ mẻ chuẩn. Mở mẻ ⇒ `mes_batch_apply_recipe` chép định mức × (kế hoạch / cỡ chuẩn) thành `batch_requirement`; mã chưa khai định mức ⇒ bàn trống, người mở tự thêm.
  - **Yêu cầu sửa được theo mẻ** ("Sửa yêu cầu", quyền `open_batch`, mẻ đang mở): `PUT …/requirements` thay trọn danh sách; bỏ một dòng KHÔNG đụng phần đã cấp (dòng đó hiện "Ngoài yêu cầu"); "Chép lại theo định mức" = `POST …/apply-recipe`.
  - **CÓ TEM QR THÌ PHẢI QUÉT** (user: "nếu có QR code thì phải quét QR code và điền số lượng"): "có tem" = mã tem khác mã hàng (tồn gộp của kho theo NSX lưu `pallet_code` = mã hàng, mỗi NSX một dòng). `mes_consume_lot` chỉ trừ dòng KHÔNG tem; lô còn hàng trên tem ⇒ 409 `MES_MUST_SCAN`. `mes_stock` trả thêm `available_no_tem` / `tem_pallets` để màn hình biết dòng nào phải quét. Kho chế biến chế độ QR ⇒ mọi nguyên liệu đều phải quét.
  - **Form Cấp** (`ConsumeSheet`, mở từ một dòng của bàn với `focusId`): tem khác mã đang cấp bị từ chối; lượng điền sẵn = phần còn thiếu (không vượt lượng trên tem / lô); nút "Quét cấp NVL" ở đầu trang = quét tự do, app tự khớp tem vào dòng của bàn; mã không có trong yêu cầu vẫn cấp được (báo trước, hiện "Ngoài yêu cầu").
  - **Sửa mẻ thì bàn tính lại** (16/11, C114 — `mes_batch_requirements_refresh`): đổi kế hoạch ⇒ mọi dòng yêu cầu nhân theo tỷ lệ kế hoạch mới / cũ (kế hoạch trống = cỡ mẻ chuẩn của định mức); đổi mã BTP ⇒ bỏ yêu cầu cũ, chép định mức mã mới (chưa có ⇒ bàn trống). Mẻ đã đóng không tính lại.
  - Thêm `production_batch.cycle` (Chu kỳ — biểu mẫu ghi BTP / chu kỳ / mẻ).
- **BÁO CÁO SỬ DỤNG NVL THEO CA** (trang Báo cáo NVL, thay tờ "Báo cáo sử dụng nguyên vật liệu"). Một báo cáo = một ca của một kho chế biến (`production_shift_report` + `production_shift_count`), mỗi kho MỘT ca đang mở. Khoảng thời gian của ca = từ lúc chốt ca trước tới lúc chốt ca này (các ca nối nhau, không hở không trùng; kho chưa từng chốt ⇒ từ đầu ngày giờ VN).
  - Cột đúng thứ tự tờ giấy: **Tồn đầu thực tế** (số đếm lúc chốt ca trước; mã ca trước không đếm ⇒ tồn sổ chụp lúc chốt ca trước, in kèm "(sổ)"; riêng ca ĐẦU TIÊN của kho mới dựng ngược tồn nay + dùng − nhập) · **Nhập** (chênh bộ đếm nhập cộng dồn của kho — Σ `cartons_imported` mọi dòng trừ dòng tách pallet — giữa lúc chốt ca trước và bây giờ; bắt cả hàng nhận GỘP vào dòng tồn đã có của kho QTY_DATE (16/11, C113). Ca đầu tiên chưa có bộ đếm ⇒ dòng tồn tạo mới trong ca) · **dùng theo TỪNG MẺ** (`batch_consumption` sống ghi trong ca) · **Tổng sử dụng** · **Tồn cuối thực tế** (người nhập) · **Tồn cuối sổ sách** (tồn kho chế biến trên app) · **Chênh lệch** = thực tế − sổ.
  - Lưu nháp số đếm lúc nào cũng được; **Chốt ca** (`mes_shift_save` close) chụp mọi con số vào `production_shift_count` ⇒ báo cáo đã chốt không đổi khi tồn về sau đổi, không sửa lại được. Quyền `shift_report`.
  - **Báo cáo KHÔNG tự sửa tồn** — chênh lệch chỉ để thấy; muốn khớp sổ thì kiểm kê / điều chỉnh tồn như mọi kho.
  - **Hoàn từ ca trước (25/11 — user chốt):** lần cấp của ca ĐÃ CHỐT bị huỷ trong ca đang mở ⇒ cột "Hoàn từ ca trước" (chỉ hiện khi có; sổ cân: đầu + nhập − dùng + hoàn = sổ; `mes_shift_calc.returned`, chụp vào `production_shift_count.qty_returned` lúc chốt). Công tắc **Chặn huỷ cấp của ca đã chốt** (`Warehouse.mes_block_reverse_closed`, Cài đặt MES → Luồng làm việc của mẻ, mặc định TẮT) ⇒ `mes_consume_reverse` 409 `MES_SHIFT_CLOSED` ("NVL thường đã dùng / mất"). Báo cáo đã chốt không đổi khi lần cấp của nó bị huỷ về sau (dùng theo mẻ đếm lần cấp chưa huỷ TẠI LÚC CHỐT).
  - **Chốt ca lúc xưởng đang quét (25/11 B15):** mọi cửa cấp / huỷ cấp lấy khoá CHIA SẺ theo kho (`mes_open_batch_wh`), chốt ca lấy khoá ĐỘC QUYỀN trước khi chụp; thời điểm cấp / huỷ = lúc GHI (`clock_timestamp`) ⇒ không lần cấp nào lọt giữa hai ca.
  - Xuất Excel theo bố cục biểu mẫu (BTP / Chu kỳ / Mẻ ba dòng tiêu đề) — quyền `export`.
- **PHIẾU THEO DÕI của mẻ** (khối "Phiếu theo dõi" trên bàn làm việc; thay "Phiếu theo dõi quá trình phối trộn" và "Phiếu theo dõi bán thành phẩm dịch thạch"). `batch_process_log` (mỗi mẻ tối đa một phiếu mỗi mẫu phiếu), nội dung `data` jsonb `{ mã_ô: giá_trị }`. **Danh sách ô là CẤU HÌNH** (xem mục dưới). Ô giờ có nút điền giờ hiện tại; ô số vượt ngưỡng tiêu chuẩn tô đỏ nhưng vẫn lưu được — phiếu ghi đúng thực tế. Ghi = quyền `process_log`; **QA xác nhận** (quyền `qa_release`) ⇒ phiếu khoá, bỏ xác nhận mới sửa được. Xuất Excel từng phiếu.
- **MẪU PHIẾU = CẤU HÌNH + SỬA RIÊNG TỪNG LẦN TẠI BÀN** (14/11 khuya — user: "các nội dung trong phiếu đó được in sẵn mã, nhưng khi lên app không có mã. Mẻ trộn cái gì thì mã đó mới vào bàn làm việc, theo định lượng quy định trước đó. Những cái khác bạn cho nó là số liệu config được đi" + "cài đặt và cho phép sửa theo từng lần nếu muốn tại bàn. UI UX phải thuận tiện là ưu tiên"):
  - Danh sách NVL in sẵn trên giấy KHÔNG đưa lên app — bàn của mẻ chỉ có mã theo Định mức của BTP đang trộn (đã vậy từ đợt bàn làm việc); báo cáo ca chỉ có mã có tồn / có cấp.
  - Mẫu phiếu ở bảng `production_process_form` (code · title · short · blocks · is_active), sửa ở **Cài đặt MES → tab "Mẫu phiếu theo dõi"** (quyền `configure`, MỘT nút "Lưu mẫu" của tab): danh sách mẫu bên trái + "Thêm mẫu phiếu"; mỗi khối là "Nhóm ô" (mỗi ô: tên · Số / Giờ / Chữ · đơn vị · ngưỡng ≥ / ≤ · ⋯ ô rộng / điền sẵn từ mẻ) hoặc "Bảng theo dõi" (số lần ± · cột · ô mỗi cột); "Xem thử" vẽ đúng form người ghi sẽ thấy. Ngưng mẫu = tắt "Đang dùng" (không xoá — phiếu đã ghi khoá ngoại tới mẫu).
  - **Mã ô** sinh từ tên khi ô còn mới, ô đã lưu giữ nguyên mã (phiếu bám vào mã); ô bảng = `<bảng>_<lần>_<cột>_<ô>` (bảng rửa thạch `wash_…` giữ như cũ). Ô bị gỡ khỏi mẫu: giá trị cũ vẫn trong phiếu, form hiện ở khối "Ô không còn trong mẫu" (và ra Excel).
  - **Tại bàn** (form phiếu của mẻ): "+ Thêm lần N" dưới bảng, "+ Thêm ô cho mẻ này" trong nhóm (gõ tên, Enter) — bấm là có; "Sửa cấu trúc" mở cùng trình sửa của Cài đặt; "Về theo mẫu chung" bỏ bản riêng. Bản riêng lưu ở `batch_process_log.blocks` (PUT phiếu: `blocks` mảng = lưu riêng · `null` = về mẫu chung · bỏ trống = giữ), mẫu chung không đổi.
  - QA xác nhận ⇒ chụp mẫu đang áp vào `blocks` (hồ sơ lô không đổi khi mẫu chung sửa sau); bỏ xác nhận mà bản chụp y hệt mẫu ⇒ gỡ lại thành "theo mẫu chung". Phiếu MỚI chỉ mở theo mẫu đang dùng (409 `PROCESS_FORM_INACTIVE`), phiếu đã có vẫn sửa được.
  - Luật hình dạng chung BE `processBlocksError` ⇄ FE `blocksError` (trùng mã ô · ngưỡng trên ô không phải số · ngưỡng ngược · tối đa 300 ô / phiếu) — sửa một bên thì sửa cả hai.
- **CHƯA làm trong đợt này:** mix VTM theo chu kỳ (bảng nhỏ cuối sheet VTM) · cột "Lô – HSD" in sẵn trên báo cáo ca (lô đã nằm ở Nhật ký cấp nguyên liệu và Truy xuất lô) · mở lại ca đã chốt · các ô "CBNL đến / đã có phiếu đến" của phần giao ca (hiện gộp vào một ô Ghi chú giao ca).

## NẠP ĐỊNH MỨC TỪ EXCEL (19/11 — user: "cho tôi việc thêm định mức từ excel"; migration `20261119b_mes_recipe_import`)

Trang Định mức → nút **Nạp Excel** (máy tính; điện thoại ẩn như mọi cửa upload) → dialog dùng chung `UploadExcelDialog`: Tải mẫu · chọn file ⇒ **kiểm trước** (`?preflight=1`, không ghi) ⇒ báo cáo 80% màn hình ⇒ **Xác nhận** mới ghi. Cửa `POST /wms/production/recipes/import` quyền `manage_recipe` (cùng quyền Thêm / Sửa công thức — nạp file chỉ là thêm / sửa nhiều công thức một lần); file > 4 MB đi qua vé Storage như mọi cửa Excel (`/uploads/sign` nhận thêm `production.manage_recipe`).

**File mẫu có DANH SÁCH MÃ (20/11 — user: "validate file excel tải về ở Định mức, đảm bảo mã hàng").** Bấm Tải mẫu ⇒ `GET /wms/production/recipes/import-catalog` (quyền `manage_recipe`): Mã BTP = mã qua CHÍNH hàm kiểm của lần nạp `btpImportError` (Bán thành phẩm · đơn vị L/KG · loại hàng được giao), Mã NVL = mọi mã của Mã hàng (lần nạp nhận mọi mã có trong danh mục). File mẫu dựng ở `components/wms/production/recipeTemplate.ts`: sheet "Mã BTP" / "Mã NVL" + Data Validation kiểu list cho cột A / E dòng 2 → 20.001 (= trần `RECIPE_IMPORT_MAX_ROWS`) ⇒ gõ mã ngoài danh mục là Excel chặn; cột Tên BTP / Tên nguyên liệu / ĐVT có công thức tra theo mã (1.000 dòng đầu). Dán Ctrl+V thì Excel không chặn ⇒ cột Tên hiện "⚠ Không có mã này"; server vẫn là lưới cuối. Mã toàn chữ số ghi dạng số trong danh mục (ô gõ số khớp danh sách). SheetJS bản cộng đồng không ghi Data Validation ⇒ `utils/xlsxValidation.ts` chèn XML vào zip (CFB đi kèm SheetJS), gọi qua `saveWorkbook(wb, tên, { validations })`. Test `backend/tests/unit/recipeTemplate.test.ts` (mẫu → điền → `parseSheetByHeader` + `planRecipeImport` đi qua) · gói 63 [10s2] + [14e].

- **File:** sheet ĐẦU, đọc theo TÊN cột (đảo cột được): Mã BTP* · Tên công thức* · Cỡ mẻ chuẩn* · Mã NVL* · Số lượng* · ĐVT · Mức lệch ± % · Mặc định · Ghi chú (cột "Tên BTP" / "Tên nguyên liệu" chỉ để người đọc). Mỗi dòng MỘT nguyên liệu. Nhận cả nhãn kiểu SAP (Material · Alternative BOM · Base Quantity · Component · Component Quantity). File mẫu: sheet 1 chỉ có tiêu đề, ví dụ nằm ở sheet "Hướng dẫn" (quên xoá ví dụ cũng không nạp nhầm).
- **Luật kiểm ở MỘT hàm thuần** `backend/src/utils/recipeImport.ts` (`planRecipeImport`, test `backend/tests/unit/recipeImport.test.ts`) — preflight và lần ghi chạy cùng đoạn này. Ghi = hàm DB `mes_recipe_import` gọi lần lượt **chính `mes_recipe_save` của form** trong MỘT giao dịch (cùng luật tên trùng / tự chứa / NVL hai lần / một mặc định). Công thức sắp theo mã ⇒ hai lượt nạp cùng lúc khoá cùng thứ tự; đua trùng tên (chỉ mục `production_recipe_mat_name_uq`) hoặc kẹt chéo ⇒ 409 `MES_RECIPE_RACE`, cả lượt không ghi.
- Lỗi báo theo **số dòng Excel** ("Dòng 12 — …"; `parseSheetByHeader` trả thêm `rowNums`).

| Tình huống | Kết quả |
|---|---|
| Nhiều dòng cùng Mã BTP + Tên công thức (khác hoa thường) | Gộp thành MỘT công thức, giữ thứ tự dòng |
| Mã + tên trùng công thức đã có | THAY TRỌN danh sách nguyên liệu (như bấm Lưu ở form); báo trước "đã có N nguyên liệu, sẽ thay bằng M" |
| Mã + tên chưa có | Tạo công thức mới (Đang dùng); mã chưa có mặc định thì hàm DB tự đặt mặc định |
| Cỡ mẻ chuẩn chỉ ghi ở dòng đầu | Được; các dòng có ghi phải bằng nhau, lệch ⇒ lỗi |
| Mặc định = "Có" (x / 1 / yes) | Công thức đó thành mặc định, công thức khác của mã thôi mặc định; hai công thức một mã cùng "Có" ⇒ lỗi; trống ⇒ giữ như cũ |
| "Có" cho công thức đang Ngừng | Lỗi (bật Đang dùng ở trang trước) |
| Ghi chú trống | Giữ ghi chú cũ. Trạng thái Đang dùng / Ngừng luôn giữ như cũ |
| ĐVT ghi khác đơn vị gốc của mã NVL (kg / Kilogram / Bao / Lít quy về mã) | Lỗi — số lượng luôn theo đơn vị gốc |
| Mã BTP không có cờ Bán thành phẩm / không tính L, KG | Lỗi như form (`btpUseError`); mã BTP đã ngừng vẫn nạp được (như form) |
| Mã NVL không có · là chính mã BTP · khai hai lần trong một công thức | Lỗi (không tự cộng) |
| Mã NVL đang ngừng dùng | Chỉ cảnh báo, vẫn nạp |
| Mã BTP thuộc loại hàng người nạp không được giao | Lỗi |
| Số lượng ≤ 0 / chữ / làm tròn 3 số lẻ thành 0 · mức lệch ngoài 0–100 · tên > 80 ký tự | Lỗi |
| Còn một lỗi bất kỳ | KHÔNG ghi gì (tất cả hoặc không gì); nút Xác nhận tắt |
| Thiếu cột bắt buộc · sheet đầu trống · quá 20.000 dòng | 400 + băng đỏ |
| Quá 500 công thức một file | Lỗi — tách file |

Lưới: test đơn vị `recipeImport.test.ts` (28 ca) · gói 63 [10q][10r][10s] (kiểm trước không ghi · ghi đúng · file lỗi báo số dòng, không ghi gì · thiếu cột 400) + [14e] (chức danh không có `manage_recipe` ⇒ 403).

**Chức danh "Phó phòng QA" (19/11, dữ liệu staging — user: "chức danh đó có thêm việc duyệt (như trưởng ca), bổ sung định mức"):** phòng QA, dưới QA Manager trên sơ đồ tổ chức; quyền = quyền "QA chế biến" (view · approve_qa · qa_release · approve_expired · print_label · process_log · edit_requirement) + `approve_lead` (duyệt bước trưởng ca) + `manage_recipe` (khai / nạp định mức). Gán cho Hà Thị Thu Hương (QA0001). App KHÔNG chặn một người duyệt cả hai bước của cùng một mẻ — người này nay làm được cả hai.

## Công thức nhiều bản + phiếu của mẻ giữ định mức gốc (17/11 — theo phiếu chế biến giấy HN-…-QT-01-BM-01 "SC CĐ Long Thành")
User 16–17/11: "mẻ chọn SC CĐ Long Thành ⇒ ra NVL và định mức theo công thức lên trước ⇒ tạo phiếu của mẻ là tạo yêu cầu cho nhân viên hoàn thành" · "ở nhiều thời điểm công thức khác nhau ⇒ tạo được nhiều để chọn, thay đổi được trên giao diện mẻ: thêm, xoá, sửa, đổi" · cấp vượt mức lệch: **chỉ tô đỏ** · ai sửa định mức của mẻ: **người được phân quyền (trưởng ca)** · công thức / định mức **dạng bảng, đồng bộ UI/UX của app**. Migration `20261117_mes_recipe_versions`.
- **Nhiều công thức / mã BTP:** `production_recipe.name` (duy nhất trong mã, không phân biệt hoa thường) + `is_default` (mã có công thức đang dùng thì đúng MỘT mặc định; ngừng công thức mặc định ⇒ công thức đang dùng sửa gần nhất thành mặc định). API: `GET /recipes[?material_id=&active=1]` · `GET /recipes/:id` · `POST /recipes` (tạo) · `PUT /recipes/:id` (quyền `manage_recipe`). Trang Định mức: mỗi dòng một công thức, form có bảng nguyên liệu + cột "± %" + nút "Chép thành công thức mới".
- **Mở mẻ chọn công thức** (`recipe_id`, mặc định = công thức mặc định; Mở mẻ giống = công thức của mẻ gốc) — kiểm công thức thuộc đúng mã + đang dùng TRƯỚC khi tạo mẻ (422 `MES_RECIPE_MISMATCH` / `MES_RECIPE_INACTIVE`). `production_batch.recipe_id` ghi công thức đã dùng; header trang mẻ in tên công thức.
- **Phiếu của mẻ giữ ĐỊNH MỨC GỐC:** `batch_requirement.qty_standard` = công thức × kế hoạch (sửa kế hoạch ⇒ nhân cả số gốc). Sửa trên mẻ (quyền RIÊNG `edit_requirement` "Sửa định mức của mẻ" — chưa cấp cho chức danh nào vì staging chưa có chức danh trưởng ca; open_batch không còn sửa được): có thay đổi ⇒ BẮT BUỘC lý do (`MESERR:REASON`), ghi `change_reason` / `changed_by_name` / `changed_at`; về đúng gốc ⇒ thôi dấu sửa. Bỏ dòng của công thức = **bỏ mềm** (`removed_at`, bàn hiện "Đã bỏ" + gốc); dòng tự thêm thì xoá hẳn; thêm lại mã đã bỏ ⇒ dòng cũ sống lại, gốc giữ nguyên. **Đổi mã** = dòng mới `replaces_material_id` ("thay cho …"), dòng cũ bỏ mềm ("Đã bỏ → mã mới"). **Đổi công thức** trên mẻ = `apply-recipe {recipe_id, replace:true}`.
- **Mức lệch cho phép** `tol_pct` từng dòng công thức (chép sang phiếu). Trạng thái dòng: một hàm FE `utils/reqTolerance.ts` (`reqLineState`, test `backend/tests/unit/reqTolerance.test.ts`) cho bảng máy tính, danh sách điện thoại, ô "NVL đã đủ" / "Lệch mức": cấp trong [yêu cầu × (1 ± t)] = Đủ; vượt ⇒ đỏ "Lệch +x%" (vẫn cho cấp); mẻ đã đóng mà dưới cận dưới ⇒ đỏ "Thiếu". Dòng không khai mức lệch giữ luật cũ (vượt = "Vượt yêu cầu").
- Bảng nguyên liệu dùng chung `MatLinesEditor` (công thức + phiếu của mẻ) = `ResizableTable` (STT · Mã · Nguyên liệu · Gốc · Số lượng · ĐVT · ± % · ⇄ / ✕), khung cuộn ngang trên điện thoại.
- **Ít chữ, ĐVT bằng mã của app (user 17/11 tối, ảnh màn mẻ trên điện thoại: "hạn chế dùng văn viết, và dùng đơn vị tính của app").** Mọi màn MES in ĐVT bằng MÃ trong danh mục Đơn vị tính (KG · L · BAG — như cột Base Unit ở Mã hàng, SAP, màn Bồn), không in nhãn dài ("kilogram") sau mỗi con số. Helper FE `utils/unitCode.ts` (test `backend/tests/unit/unitCode.test.ts`): ô bảng = con số trần `qtyNum` + ĐVT một lần (cột ĐVT `matUnitCode`, nhãn ô tổng "Kế hoạch (KG)" `unitCode`); câu báo / gợi ý ô chọn = `qtyCode` ("50 KG"); mã có quy cách thùng vẫn "N thùng + M hộp". Danh sách ĐIỆN THOẠI không còn dạng câu ("Cần … · đã cấp … · kho còn …"): `components/wms/production/MobileNumGrid.tsx` — hàng nhãn cột in MỘT lần (dính đầu khi cuộn), mỗi dòng mã · tên · ĐVT rồi chỉ con số thẳng cột; trạng thái bằng màu số (thiếu cam · đủ ✓ xanh · ngoài mức lệch đỏ "+x%"). Áp ở bàn của mẻ (Cần · Đã cấp · Thiếu · Tồn kho), Báo cáo NVL theo ca (Đầu · Nhập · Dùng · Sổ còn · Lệch · Thực tế) và khối đầu form Cấp (ba ô số). Form Cấp tính "Thiếu" bằng cùng `reqLineState` với bàn (trong mức lệch = đủ ✓). Các module khác vẫn in nhãn danh mục qua `unitLabel` — đổi app-wide là việc riêng.
- **Gợi ý bao dưới số (27/11 — user: "chưa thấy mấy bao được hiển thị ở đây — phải nhìn được để đối chiếu với định mức").** Mã cân / đong có quy cách gợi ý (đường 1 bao = 20 kg, `pack_unit` / `pack_size` — xem `materials.md`): mọi ô số của mã đó trên bàn mẻ (Cần · Đã cấp · Thiếu · Tồn kho, máy tính + điện thoại), khối tem đã cấp, nhật ký cấp, khối đầu form Cấp và bản toàn cảnh in con số trần như cũ + dòng nhỏ "2 bao + 5 kg" ngay dưới — component `components/wms/production/MesQty.tsx` (ô có nút bọc số thì đặt `QtyPackHintLine` ngoài nút). Ô nhập lượng cấp (`QtyInput`) hiện "= 2 bao + 5 kg".
- **Demo staging 17/11** (phiếu SC CĐ Long Thành, mẻ 2 ngày 16/11): mã dịch `BTP-SCCDLT` (SC CĐ Long Thành) + `BTP-SUANEN` (BTP sữa nền), 2 công thức "Chuẩn (SMP-MH)" (mặc định) / "Dùng SMP-LH" cỡ 6.000 kg, 18 dòng tồn ở Chế biến Ba Vì (ghi chú "Demo phiếu chế biến SC CĐ Long Thành (17/11)"; lô dầu cọ NSX 30/10/2025 QA giữ), bồn đệm BD62 / BD65. Chưa có: dòng Nước 4.591 kg (nguyên liệu không trừ tồn), rút BTP sữa nền từ BỒN vào mẻ (demo tạm để BTP sữa nền trong tồn kho chế biến).

## Rà 16/11 (C113 · C114 + 17 lỗi màn hình)
- **Mã bán thành phẩm = mã có cờ "Bán thành phẩm" ở Mã hàng (C117, user chốt 16/11).** BTP là dịch trộn từ nhiều NVL theo định mức, vào bồn chờ chiết rót (vd Dịch sữa chua uống dâu) — mỗi loại dịch một mã riêng (lấy từ SAP nếu có, không thì nhà máy tự tạo), đơn vị gốc L / KG. Trước đây "mọi mã L / KG" ⇒ ô chọn chỉ toàn NVL. Nay: ô chọn Mở mẻ · Định mức · Hạn lưu bồn gọi `useSemiFinishedSearch` (`semi_finished=1`, form Mở mẻ chỉ mã đang dùng); danh mục chưa có BTP ⇒ dòng nhắc lối sang Mã hàng (`NoSemiFinishedHint`). BE: `btpUseError` ở `createBatch` · `updateBatch` (đổi mã) · `putRecipe` · `putSettings` (KHAI hạn; GỠ hạn thì mã nào cũng được) — lỗi 422 `NOT_SEMI_FINISHED` / `BTP_UNIT` / `MATERIAL_INACTIVE`. Danh sách NVL của mẻ / định mức vẫn nhận mọi mã (chưa chốt: BTP có làm nguyên liệu cho mẻ khác không, vd dịch thạch).
- Báo cáo NVL: chỉ hiện số của ĐÚNG báo cáo đang chọn (đổi kho mà bảng cũ còn hiện thì "Chốt ca" chốt nhầm ca của kho kia) · tên kho trong hộp xác nhận chốt · tải lại (người khác lưu) không xoá ô số đếm đang gõ.
- Ca của mẻ / báo cáo ca lấy từ danh mục ca dùng chung (`useShiftNames` ← Cài đặt WMS → Ca, cùng nguồn Sổ đóng gói); giá trị cũ không có trong danh mục vẫn giữ.
- "Mở mẻ giống" dựng lại trang (key theo id) ⇒ form Cấp tự mở cho mẻ mới. Form Định mức: đổi mã thì bỏ định mức đã nạp của mã cũ (trước đây lưu được định mức mã A dưới mã B).
- Mẫu phiếu: "Thêm bảng theo dõi" lần 3 sinh trùng mã `bang2` ⇒ kẹt — nay `gridKeyFor`; luật hình dạng BE ⇄ FE gom về `backend/src/utils/processBlocks.ts` + test mirror `processBlocks.mirror.test.ts`. Phiếu đang gõ dở mà người khác lưu ⇒ nạp ô họ đổi, giữ ô mình gõ, báo một dòng.
- Form Nạp / Chuyển bồn chỉ tải danh sách khi mở (trước đây trang Bồn và mỗi trang mẻ ngầm tải mọi mẻ / mọi bồn trong phạm vi). Form thao tác bồn đọc bồn từ danh sách đang sống.
- Bàn của mẻ KHÔNG nghe sổ tồn của cả app (mỗi lần quét toàn hệ thống sẽ kéo lại bàn) — dòng "kho hết" vẫn bấm Cấp được: tải lại bàn rồi mở form (form tra tồn sống). `InventoryEntry` → `prod-stock` (chỉ khi form Cấp mở).
- Danh sách mẻ: mốc "đến ngày" mặc định để trống (= tới nay); mốc đã qua nhớ từ hôm trước tự bỏ khi mở lại. Bộ lọc kho chỉ liệt kê kho nhà máy người dùng được giao.
- Đóng trang sổ có khai lượng rút ⇒ tải lại bồn / mẻ ngay (như Sửa lượng rút).

## Màn hình (14/11)
- **Mẻ chế biến** `/wms/production` (`ProductionBatches.tsx`): phân trang server, lọc ngày SX · kho · trạng thái · QA; lọc theo kho NHÀ MÁY gồm các kho chế biến trực thuộc. Nút chính "Mở mẻ" (`BatchFormSheet`: chu kỳ · số mẻ · bồn bắt buộc, mã lô tự ghép — 17/11).
- **Chi tiết mẻ** `/wms/production/:id`: nút chính "Rút NVL" (`ConsumeSheet`: Quét tem — súng PDA chỉ nghe khi đang chờ quét / camera / gõ; Không có tem — chọn mã đang có tồn → bảng lô HSD sớm lên đầu); Nạp bồn · Sửa (QA đạt / không đạt: ở trang Bồn từ 17/11) · Đóng / Mở lại / Huỷ mẻ; bảng NVL đã rút (huỷ dòng có lý do), Ra bồn, Sổ nạp / rút.
- **Bồn** `/wms/production/tanks`: mỗi dòng một bồn (% đầy là con số có màu, mẻ trong bồn bấm mở mẻ, hạn lưu, QA); thao tác gom một nút ⋮ (Nạp · Chuyển · Điều chỉnh · Xả · Sổ bồn · Sửa).
- **Sổ đóng gói:** form Mở trang sổ có ô "Rút bán thành phẩm từ bồn" (chỉ hiện khi kho có bồn); Giờ kết thúc có ô "Lượng đã rút từ bồn"; chi tiết trang hiện bồn + lượng rút theo mẻ.
- **Truy xuất lô:** nút "Sản xuất" → `GenealogySheet` (tem thành phẩm / tem NVL / mã lô BTP); bấm tem thành phẩm ⇒ điền bộ lọc Xuôi để truy tiếp tới khách / xe.
- **Cài đặt MES** `/wms/production/settings` (`ProductionSettings.tsx`, 14/11 tối — user: "setting nào liên quan thì chuyển sang Cài đặt MES"): mở ra là bản Chung, chọn kho ở ô lọc *Cấu hình* để khai riêng (28/12, mục cuối file), MỘT nút Lưu cho tab Vận hành. Nhóm "Đóng gói rút bán thành phẩm khỏi bồn" = công tắc lô CHỜ QA tầng Kho + khai riêng từng Loại kho (nhãn "Theo kho (giá trị đang áp)") + dòng nói rõ lô QA LOẠI luôn chặn. Nhóm "Hạn lưu bồn theo mã bán thành phẩm" = bảng mã đã khai giờ + ô thêm mã (tìm trên server, chỉ mã L / KG), để trống = gỡ hạn; áp cho mọi kho. Cửa `GET / PUT /wms/production/settings` (PUT quyền `configure`, kiểm hết rồi mới ghi). Cột vẫn nằm ở `Warehouse` / `warehouse_type_configs` / `Material` — hai cửa cũ đã thôi ghi: `applyPutawayBody` bỏ nhận `production_qa_gate`, `putWarehouseTypeConfigs` không đụng cột này (trước đó mỗi lần lưu Loại kho ở Cài đặt WMS sẽ ghi NULL đè — gói 63 [6w]), form Mã hàng bỏ ô nhập (pane chi tiết vẫn hiện). Danh mục bồn vẫn ở trang Bồn. **Thêm cấu hình MES mới ⇒ đặt ở trang này, không quay lại Cài đặt WMS.** **Sổ pallet:** nhãn "Rút vào mẻ chế biến" / "Huỷ rút vào mẻ".
- **Phạm vi module:** kho được giao HOẶC kho cha của nó được giao (kho chế biến là tổ nội bộ của nhà máy) — `inScope` async trong controller, FE `useProductionWarehouses` cùng luật.
- **Thao tác nhanh (rà 14/11):** mở mẻ xong vào thẳng form Rút NVL · form Cấp: dòng chỉ có hàng không tem thì vào thẳng "Không có tem", còn lại bắt đầu bằng quét; nút "Lấy hết"; Enter ở ô lượng = Xác nhận cấp; súng PDA nghe cả khi đang hiện một tem (bắn tem khác là thay); lượng điền sẵn của mã tính theo bao / thùng làm tròn lên số nguyên; tem QA giữ hiện lý do và không cho xác nhận (16/11) · Nạp bồn là nút có chữ, chọn sẵn bồn đang chứa mẻ / bồn duy nhất, điền sẵn lượng = kế hoạch − đã nạp, chỉ hiện bồn nhận được (cùng đơn vị, trống hoặc cùng mã) · thao tác bồn báo vượt chỗ / vượt lượng ngay tại ô nhập, nút "Hết bồn", Enter = xác nhận · "Mở mẻ giống" (cùng kho · mã · máy · ca · kế hoạch) · sửa mẻ xoá được máy / ca / ghi chú · ô nhập điền sẵn số qua `vnNumberInput` (C112).
- Đã đo 1280 / 390 / 360: console 0 lỗi, `<main>` không tràn ngang (chi tiết mẻ từng tràn 4 px do ⓘ ở ô cuối dải tổng — vá ở `SummaryBand`, C4 LẶP 14/11).

## Actions

**approve_expired** = QA duyệt / từ chối cấp NVL HẾT HẠN vào mẻ (từng tem / lô, kèm căn cứ — chỉ chức danh QA: migration `20261117e` cấp theo approve_qa, `20261118` gỡ ở ba chức danh quản lý kho) · **approve_lead** = trưởng ca duyệt / bỏ duyệt phiếu · **approve_qa** = QA duyệt / bỏ duyệt phiếu · **print_label** = in tem pallet của mẻ · **pour** = quét tem đổ bồn (cấp theo năng lực, migration `20261117b`: open_batch ⇒ approve_lead · qa_release ⇒ approve_qa + print_label · tank_ops ⇒ pour) · **qa_release** nay = QA đạt / không đạt ở BỒN + xác nhận phiếu.

view · **configure** = sửa Cài đặt MES (cấp theo năng lực: `wms_settings.manage_warehouse` + `production.view`, migration `20261114e`) · **open_batch** = mở / sửa / đóng / mở lại / huỷ mẻ · **consume** = rút NVL vào mẻ · **reverse** = huỷ dòng rút · **qa_release** = QA giữ / thả / loại lô BTP · **manage_tank** = danh mục bồn · **tank_ops** = nạp / chuyển / điều chỉnh / xả bồn · **export** = Xuất Excel danh sách mẻ (FE) · **edit_requirement** = sửa định mức trên phiếu của mẻ (thêm / bỏ / sửa / đổi mã / đổi công thức, bắt buộc lý do) — vd trưởng ca; không tự cấp cho chức danh nào. Cấp quyền theo năng lực (migration `20261114`): `packing.open_run` ⇒ view/open_batch/consume/tank_ops · `packing.record` ⇒ view/consume · `inventory.qa_update` ⇒ view/qa_release · `wms_settings.manage_machine` ⇒ view/manage_tank.

## Gói QA

`scripts/qa/63-production.mjs` (170 phép — 19/11: [10q][10r][10s] nạp định mức từ Excel (kiểm trước không ghi · ghi đúng, thay trọn công thức đã có · file lỗi báo số dòng, không ghi gì · thiếu cột 400) + [14e] cần quyền manage_recipe; 18/11 g: [18] dữ liệu thô (số phát sinh = cấp + huỷ, Σ SL có dấu = sổ, lọc ngày VN + chặn khoảng sai, file 3 phần, phân trang) + sơ đồ 2D (lưu chỗ đặt, chặn dữ liệu sai, máy đóng gói đang rút) · [14d] quyền view / export / manage_tank + phạm vi kho của hai cửa mới; 18/11 f: [17] báo cáo NVL theo chu kỳ (danh sách chu kỳ · Σ thực cấp NVL × mẻ = sổ · nhân sự · chi tiết cấp kể cả lần huỷ · chu kỳ sai dạng 400) + mẻ trên sơ đồ bồn mang tình trạng / bước; 18/11 d: [16c2] [16m2] bước đang tới lead → qa → rm → fill → tankqa + dòng danh sách cùng bước · [16g] [16h] Check trước khi đổ bồn chỉ quét (tình trạng theo batch_id · quét ở thẻ bồn không gửi mẻ); thêm [2g] gom theo date · [2e] NVL hết hạn chờ QA duyệt · [2l] cửa Không có tem cùng luật luân chuyển · [14c] quyền duyệt hàng hết hạn (17/11 khuya); thêm [16] luồng của mẻ 17/11: mã lô tự ghép · bồn thiếu chỗ / khác mã · nạp sai bồn · hai duyệt chặn cả hai cửa cấp · tem pallet · đổ bồn sai bồn / sai tem / tem cũ · đổi bồn đổi mã lô · ô bắt buộc · bấm mốc giờ · QA ở bồn; thêm [10] bàn làm việc của mẻ / định mức / có tem phải quét · [11] báo cáo ca · [12] phiếu theo dõi · [13] mẫu phiếu cấu hình + sửa riêng tại bàn): mẻ ở kho phụ · mã lô gợi ý · tra tem · rút theo tem / theo lô · 5 người cùng rút một tem · bất biến nhập − còn = Σ rút sống · bồn (sức chứa, trộn, cặp id chéo kho, sửa bồn còn hàng) · trang sổ khai rút + công tắc QA · điều chỉnh / chuyển / xả · sửa / khai bù lượng rút của trang đã đóng (tăng · về 0 · trang mở · quá bồn · gia phả) · Cài đặt MES (đọc · ghi một lần · kho không phải chế biến · cửa Loại kho của Cài đặt WMS không đè) · lô QA loại chặn rút + nạp · đúng mã lô · dòng tồn không còn trong kho · gia phả ba chiều · sổ pallet · vòng đời mẻ.

`scripts/qa/65-tank-routes.mjs` (109 phép — 30/11 e: [14b2] mã dịch tự đặt <mã BTP>.1, .2; 30/11 d: [14c2] mã BTP tính KG bắt buộc có quy đổi lít; 30/11 c: thiếu mẻ dịch chặn nạp bồn · nhiều mẻ dịch / mẻ BTP; 30/11 b thêm mục [14]: quyền "Khai mã dịch" ở mọi cửa ghi · cột Excel · gắn / gỡ mẻ dịch rời; 29/11): loại bồn · kiểm sơ đồ (ô sai trả kèm id) · mã BTP ⇄ quy trình + mã dịch · mẻ 2 phiếu / nhiều bồn chia đều · tem theo phiếu · chuyển chặng (QA theo bồn, bỏ chặng, máy UHT, ngoài quy trình) · hoà chung (một mã, cảnh báo thiếu nhánh) · máy rót chỉ rút chặng cuối · truy xuất cả mẻ + đường đi qua bồn · huỷ. Fixture `QA65*`.

## Ngoài giai đoạn 1

Định mức nhiều phiên bản / theo kho · lệnh sản xuất từ SAP · yield & hao hụt · tự trừ bao bì · hạn sau khi mở bao · OEE · check list CCP / CIP.

## Mẻ bị QA loại: dịch ở mọi bồn chỉ được xả bỏ (user chốt 22/12/2026, `20261222u`)
- `mes_tank_take` từ chối rút và chuyển khi mẻ REJECTED, kể cả bồn đang ghi Đạt (`MES_QA_REJECTED`). Xả bỏ và chỉnh số vẫn được.
- Lối ra: xả hết bồn không đạt, rồi QA kết luận lại ở bồn còn dịch.
- Danh sách bồn trả `batch_rejected` (khoá nút) và `can_undo_transfer` (chỉ hiện "Hủy chuyển" khi còn huỷ được). Lưới: gói 70 [4b], gói 82 [06b].

## 28/12 — Cài đặt MES: bản Chung trước, kho khai riêng sau

User: "Chung trước, rồi mới tới kho sau chứ — nếu muốn theo từng kho thì filter mà setting chứ?" ⇒ cùng cách với Dòng xe (Cài đặt TMS). Migration `20261228b`.

| Phần | Phạm vi |
|---|---|
| Cài đặt MES → **Vận hành**: đóng gói rút bồn · luồng mẻ / định mức · bảo mật phiếu · mục tiêu Báo cáo NVL | Chung → từng kho chế biến, theo TỪNG Ô |
| Vận hành → Hạn lưu bồn theo mã (`Material.tank_hold_hours`) | Dùng chung mọi kho, chỉ hiện ở bản Chung |
| Vận hành → Bồn chờ QA theo Loại kho | Chỉ hiện ở bản của kho (Loại kho ← Kho ← Chung) |
| Cài đặt MES → **Cặp tỷ lệ** (`production_material_ratio`, `warehouse_id` trống = chung) | Chung → từng kho, theo từng mã đích |
| Mẫu phiếu theo dõi · Quy trình theo mã · trang Định mức · trang Bồn → **Quy trình bồn** (kèm Loại bồn) | Dùng chung mọi kho |

| Tình huống | Kết quả |
|---|---|
| Mở Cài đặt MES, chưa lọc kho | Bản Chung; có dòng cho biết bao nhiêu kho đang khai riêng |
| Chọn kho ở ô lọc *Cấu hình*, hoặc ở thanh trên | Bản của kho: ô chưa khai hiện "Theo chung (giá trị)", ô khai riêng có nhãn "riêng" và ghi giá trị Chung bên cạnh |
| Sửa một ô ở bản Chung | Mọi kho không khai riêng ô đó đổi theo ngay trong cùng giao dịch; kho có khai riêng giữ nguyên |
| Khai riêng trùng giá trị Chung | Vẫn là khai riêng: sau này Chung đổi thì kho đó không đổi theo |
| Trả ô về "Theo chung" | Kho nhận ngay giá trị Chung |
| Tạo kho chế biến mới (vd Bàu Bàng) | Tự theo bản Chung, không phải khai gì |
| Đang sửa dở mà đổi kho | Hỏi trước, Hủy thì ở lại |
| Người chỉ được giao một kho, không sửa được bản Chung | Vào thẳng bản của kho mình; vẫn mở được bản Chung để xem |

- **Lưu ở đâu:** bản Chung ở `SystemSetting.mes_common`; cột trên `Warehouse` vẫn là giá trị ĐANG ÁP nên mọi hàm MES đọc như cũ; `Warehouse.mes_own_keys` = các ô kho khai riêng. Trigger `trg_mes_wh_inherit` giữ ô không khai riêng luôn bằng Chung. Cửa ghi duy nhất: `mes_settings_save`. Ghi thẳng cột bằng giá trị khác Chung thì trigger hiểu là khai riêng.
- **Bản Chung ban đầu** lấy đúng giá trị đang chạy của Chế biến Ba Vì (kho chế biến duy nhất), nên cách chạy không đổi.
- **Ai sửa phần dùng chung:** người Toàn quốc, hoặc người được giao đủ mọi kho chế biến. Hiện chỉ có Chế biến Ba Vì nên Phó phòng QA vẫn sửa được; tạo Chế biến Bàu Bàng thì phải giao QA cả hai kho. Bảng đầy đủ: [rbac.md](../rules/rbac.md) mục 28/12.
- Phiếu mẻ đã đóng ẩn hẳn sau 12 giờ: user xác nhận giữ nguyên 28/12.
- Luật chung của app: skill `wms-ui-standard` mục 5.3. Kiểm: gói 95 (hai tầng, đua), gói 94 (ai sửa được), `ui-settings-scope.mjs`, `ui-mes-ratio.mjs`, `mesSettingsDraft.test.ts`.

## Xuất Excel danh sách mẻ (01/01/2027)
File có mọi mẻ khớp bộ lọc (duyệt trang bằng `fetchAllPages`, trần 20.000), không phải trang đang xem. Lưới: `ui-mes-steps.mjs` [9b]. Đề xuất cải tiến MES có số đo: `docs/plans/MES_UX_REVIEW_2027-01-01.md`.

## Bớt thao tác cho người xưởng (01/01/2027, đi thử theo vai — user "làm đi")
- **Ca điền sẵn theo giờ:** `ImportShift.start_time` (khai ở Cài đặt WMS → Ca nhập, dùng chung) → `utils/shiftNow.ts`. Mở ca, Lập mẻ, Nhập kho dùng chung hook `useShiftNow`. Chưa khai giờ cho ít nhất hai ca thì KHÔNG đoán: Mở ca để trống bắt chọn. Sau 0 giờ, trước ca sớm nhất = ca đêm của hôm qua.
- **Trang mở đầu:** người có quyền LÀM trong Sản xuất mà không có Dashboard và chức danh chưa khai trang mở đầu ⇒ vào Mẻ chế biến (`noDashboardLanding`). Thanh dưới điện thoại có Mẻ, Bồn (mặc định; cấu hình riêng ở Cài đặt WMS → Hệ thống thắng).
- **Camera giữ mở:** `QRScanDialog continuous`. Check đổ bồn quét liền các tem, đủ thì tự đóng; cấp NVL tự mở lại camera sau mỗi lần cấp khi mẻ còn thiếu. Đọc lại tem vừa nhận ⇒ bỏ qua, không dừng (`utils/scanRepeat.ts`).
- **Form cấp mở từ "Quét cấp NVL"** liệt kê mã còn thiếu + ô nên lấy: `GET /production/batches/:id/pick-next`, cùng thứ tự luân chuyển với "Lấy ở đâu".
- **Phiếu xuất ngắn của kho chế biến:** xem `outbound.md`. `GET /production/stock` nhận thêm quyền `outbound.create`.
- **Điện thoại:** danh sách mẻ để Tình trạng ở cột thứ ba; trang mẻ không in tên bước hai lần; mã đã cấp đủ không còn nút Cấp (mẻ QA nhập số) hoặc nút xám (mẻ định mức).
- Hủy dòng cấp nhầm và Xuất Excel đi theo bảng phân quyền (user chốt 01/01/2027): không tự cấp cho chức danh nào.

## HAI MẺ ĐI CHUNG BỒN, BỒN KẾ TIẾP KHÁC NHAU (02/01/2027, `20270102e`)

- Hai mẻ cùng vào một bồn thì dịch hoà vào nhau, chỉ chuyển tiếp được sang một bồn. Trước đây chọn lệch vẫn im, tới lúc chuyển mới bị chặn. Nay lúc Lưu bồn máy chủ trả `next_conflicts` (hàm `mes_batch_next_tank_conflicts`) và form hiện khối đỏ nêu bồn chung, mẻ kia, hai bồn kế; chọn lại được ngay tại form.
- **Bồn kẹt (C244):** lô chờ rót (chặng cuối) và lô còn phải chuyển tiếp không đổ chung một bồn. Nạp và Chuyển bồn chặn `MES_STAGE_CLASH`, form Chuyển bồn báo ngay khi chọn bồn đích (`targets[].clash`), form Gắn bồn báo sớm (`mine_final` / `theirs_final`). Chuyển ngoài quy trình kèm lý do vẫn được: đó là lối gỡ cho bồn đã kẹt từ trước.
- **Hai người cùng ghi một việc (C243):** người khác, hoặc chính tài khoản đó (xưởng có chỗ dùng chung tài khoản), vừa ghi đúng việc, đúng lượng trong 60 giây ⇒ 409 `MES_JUST_DONE`, màn hỏi "Ghi thêm một lần nữa?", đồng ý thì gửi lại `again: true`. Áp cho cấp NVL (tem, không tem), nạp, chuyển, rót, xả. Lượng khác thì không hỏi. Nạp tính theo mẻ (một lượt nạp tự chia cho mọi bồn của mẻ), nên nạp tiếp ở bồn kia cũng hỏi. Hủy chuyển gửi `seen_at` là lần chuyển đang nhìn; đã đổi thì `MES_NOT_LAST`.
- Chỉ báo, không chặn: mẻ kia có thể đã rời bồn trước. Không báo giữa mẻ BTP và mẻ dịch của nó, và khi mẻ kia đã đi qua hẳn bồn chung. Lưới: gói 82 [15].
- Sơ đồ bồn trên điện thoại: tối đa 3 bồn mỗi hàng, vừa bề ngang, kéo dọc để xem tiếp. Nút "Vừa màn" cho toàn cảnh.

## 03/01/2027 — báo sớm ở bồn

| Tình huống | Kết quả |
|---|---|
| Nạp bồn làm tổng đã nạp vượt lượng mẻ | Chỉ báo, không chặn: form nạp / rót ghi đỏ "Vượt kế hoạch N L"; trang mẻ ô Đã nạp đỏ "1.400 · vượt 700" (`fillOverPlan`, utils/mesLiters.ts) |
| Chuyển bồn, chọn bồn đích đang chứa hoặc đã đặt cho mã khác | Câu đỏ hiện ngay lúc chọn, khoá Xác nhận; danh sách bồn ghi sẵn "đang chứa <mã> · khác mã" |

Luật khác mã nằm ở một hàm `mes_tank_mix_clash`; `mes_tank_targets` (form) và `mes_tank_transfer` (lúc ghi) cùng gọi nên hai câu luôn trùng nhau. Gói 82 [17], `ui-early-warn` [A] [B].
