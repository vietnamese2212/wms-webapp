# Rà soát camera xe nâng — tình huống xe chạy quanh kho (2/12/2026)

> **Cách làm.**
> - Claude viết 39 tình huống thành chuỗi khung hình (giây nào camera đọc được mã nào, càng có hàng hay trống) và chạy thật qua `camStep` ở HEAD `6bf304fd`.
> - Gemini 4 Hydrogen (Antigravity CLI, chỉ đọc, bản sao repo không có `.env`) tự lập 72 tình huống, chưa xem danh sách của Claude.
> - Claude chạy lại các ca của Gemini, hạ mức những ca bị thổi, rồi gửi thiết kế sửa cho Gemini công kích ở vòng 2.
>
> **Chưa sửa luật.** Các ca sai được ghi thành test "lỗ đã biết" (`backend/tests/unit/forkliftCamScenarios.test.ts`, dùng `it.fails`). Sửa xong ca nào thì test ca đó đỏ, phải bỏ cờ `gap`.
>
> Phạm vi vẫn là MÔ PHỎNG, chỉ có camera (người dùng chốt 2/12). Cảm biến giá càng để ngỏ.

## Kết luận

- **39 tình huống chạy thật: 14 đúng, 25 sai.**
  - Gemini nêu 72 tình huống ở vòng 1 và 12 tình huống nữa ở vòng 2.
  - Claude chạy lại 12 ca lỗi của Gemini: cả 12 đúng là lỗi. 7 ca khác bị thổi mức; ở vòng 2 Gemini đồng ý 6 trong 7.
- **Nguy nhất là ghi sai mà trông như chắc** (tem đã thấy lại, nhãn đã đọc):
  - QR không phải tem đều bị coi là nhãn vị trí: QR truy xuất trên vỏ thùng, biển QR kiểm định PCCC, tem pallet in lỗi ngày (S03–S05, S38).
  - Lùi ra quay đầu nhanh, nhãn dãy đối diện lọt vào trong 5 giây (S16).
  - Pallet còn tem cũ chưa gỡ ⇒ ghi thành 2 pallet (S06).
  - Pallet không đọc được tem, lùi ra thấy tem pallet ô bên ⇒ ghi pallet ô bên bị chuyển (S19, S33).
- **10 ca sai còn lại là lượt "chưa thấy lại tem".** Một luật ba mức tin chặn được phần ghi sai này: chỉ lượt chắc mới tự ghi, lượt vừa hỏi lái xe, lượt thấp vào hàng chờ (F3 dưới đây — đụng quyết định 17 "camera thắng", cần bạn chốt).
- **Có một ca cả Claude lẫn Gemini kết luận không gỡ được chỉ bằng camera.** "Ảnh chợt nét lúc đang chở" và "đặt xong xúc ngay pallet khác mà tem quay vào trong" cho cùng chuỗi khung hình. Cách chịu được: ca mập mờ không bao giờ tự ghi.
- **Đoán càng có hàng bằng độ nét có ba điểm mù gốc:**
  - pallet thấp không che ống kính ⇒ không bao giờ thấy LẤY (S11);
  - xe xóc, hoặc người đứng sát ống kính ⇒ LẤY / ĐẶT ma (S21, S39);
  - ống kính bẩn, đọng hơi nước ⇒ app im lặng cả ca (S20).
- **Mô phỏng luồng Nhập (backend) có 2 lỗi:**
  - lái xe chỉ có quyền một kho thì nhánh "pallet đang thuộc kho khác" không bao giờ chạy ⇒ báo nhầm "quên quét nhập";
  - pallet đã xuất bị báo "quên quét nhập". Luồng nhập thật có chặn trùng, nên chỉ sai lời báo.
- **Nút hiệu chỉnh độ nét có lỗi số học.** Khi số đo lúc trống và lúc có hàng gần nhau (có hàng / trống > 0,83), ngưỡng ra cao hơn số đo lúc trống ⇒ kẹt "có hàng".

## Bảng tình huống (chạy thật)

Ký hiệu: `P>L2` = pallet P đặt ở L2 · `?` = chưa rõ mã · `-` = không thấy nhãn · `[a/b]` = hỏi lái xe · "(chưa thấy lại tem)" = không xác nhận.

### Tem / QR trên pallet

| Mã | Tình huống | App ra | Đúng phải là | Mức | Sửa bằng |
|---|---|---|---|---|---|
| S01 | Lấy P ở L1, đặt L2, lùi ra thấy nhãn + tem | P>L2 | P>L2 | ✓ | |
| S02 | Pallet dán 2 tem giống hệt | P>L2 | P>L2 | ✓ | |
| S03 | QR truy xuất trên vỏ thùng, to hơn nhãn L2 | hỏi chọn giữa 2 QR thùng | P>L2 | Cao | F1 |
| S04 | Như S03, ô không có nhãn | P > "https://truyxuat…" | P>- (bắt quét tay) | Cao | F1 |
| S05 | Biển QR kiểm định PCCC to hơn nhãn | P>PCCC-KT-… | P>L2 | Cao | F1 |
| S38 | Tem pallet in lỗi ngày (tháng 13) | ? > "301326_…" (tem thành vị trí) | ?>L2 | Cao | F1 |
| S06 | Tem cũ chưa gỡ cạnh tem mới | P>L2 **và** O>L2 | P>L2 | Cao | F5 (chờ câu 1) |
| S27 | Tem đọc lúc lấy, lúc đặt không thấy lại | P>L2 (chưa thấy lại tem) | như vậy | ✓ | |
| S28 | Tem rách cả lúc lấy lẫn lúc đặt | ?>L2 | như vậy (quyết định 6) | ✓ | |

### Lúc lấy

| Mã | Tình huống | App ra | Đúng phải là | Mức | Sửa bằng |
|---|---|---|---|---|---|
| S07 | Vào xiên, tem pallet ô bên to hơn | N>L2 (chưa thấy lại tem) | P>L2 | Vừa | F2, F3 |
| S08 | Xe khác chở X lướt sát ống kính ngay trước lúc xúc | X>L2 (chưa thấy lại tem) | P>L2 | Vừa | F2, F3 |
| S37 | Tem P đã khuất, tem nhỏ X ở xa lọt khung ngay trước lúc có hàng | X>L2 (chưa thấy lại tem) | P>L2 | Vừa | F2 |
| S09 | Cắm càng rồi đổi ý rút ra, ô có nhãn | P>L1 (trùng sổ, vô hại) | không ghi | Thấp | F11 |
| S10 | Như S09, ô không có nhãn | P>- ⇒ bắt quét tay oan | không ghi | Vừa | F11 (chờ câu 3) |
| S29 | Lấy từ thùng xe tải ở cửa nhập | P>L2 | P>L2 | ✓ | |
| S31 | Chạy dọc kệ lướt qua 5 tem + 3 nhãn | không ghi | không ghi | ✓ | |
| S32 | Nâng hạ nhấp nhả dưới 1 s | không ghi | không ghi | ✓ | |

### Lúc chở

| Mã | Tình huống | App ra | Đúng phải là | Mức | Sửa bằng |
|---|---|---|---|---|---|
| S11 | Pallet thấp không che ống kính | không ghi gì | P>L2 | Cao | không sửa được bằng độ nét; xem mục "Điểm mù" |
| S12 | Ảnh chợt nét 6 s lúc ngang nhãn L5 | P>L7 (đúng), nhưng giữa chừng phát "đặt ở L5" rồi mới huỷ | P>L7, không phát giữa chừng | Thấp | F6 |
| S13 | Ảnh chợt nét 2 s, đọc được tem R trên kệ | P>- **và** R>L7 | P>L7 | Cao | F2, F6 |
| S22 | App chạy nền 60 s giữa lúc chở, mở lại ở chỗ khác | P>L8 (chưa thấy lại tem) | "mất dấu P" | Cao | F8 |

### Lúc đặt

| Mã | Tình huống | App ra | Đúng phải là | Mức | Sửa bằng |
|---|---|---|---|---|---|
| S16 | Lùi ra quay đầu nhanh, 3 s sau thấy nhãn dãy đối diện | **P>L9 (trông như chắc)** | P>- | Cao | F4 |
| S17 | Đặt P, trong 15 s xúc ngay Q (tem Q bẩn) | P>L5, mất lượt P>L2 | P>L2 · ?>L5 | Cao | F6 |
| S36 | Đặt P, lùi ra thấy P, 3 s sau xúc Q tem quay vào trong | P>L5, mất lượt P>L2 | P>L2 · ?>L5 | Cao | F6 |
| S18 | Chở pallet chưa rõ mã, đặt L2, 3 s sau xúc Q đọc được tem | Q>L5, mất lượt ?>L2 | ?>L2 · Q>L5 | Vừa | F6 |
| S19 | Chở pallet chưa rõ mã, đặt L2, lùi ra thấy tem Q ô bên | Q>L5, mất lượt ?>L2 | ?>L2 · Q>L5 | Vừa | F6 |
| S33 | Như S19 nhưng 20 s sau mới xúc Q | **Q>L2 (trông như chắc)** · Q>L5 | ?>L2 · Q>L5 | Cao | F6 |
| S14 | Kệ 2 sâu: hạ tạm P xuống sàn, lấy Q phía sau, rồi cất lại P | P>L1 · Q>DOCK1 · P>L2 (P>L1 là nhãn của lượt sau) | Q>DOCK1 · P>L2 | Thấp | F7 |
| S15 | Xếp lên xe tải, nhãn cửa xuất thấy sau 6 s | P>- ⇒ mỗi pallet bắt quét tay | P>DOCK3 | Vừa | chờ câu 4 |
| S23 | Chở chồng 2 pallet | A>L2 · B>L2 | như vậy (nếu kho có chở chồng) | ✓ | |
| S24 | Hai nhãn ô kề nhau cùng cỡ | hỏi lái xe | như vậy | ✓ | |
| S25 | Đặt nhầm L2, nhấc lại ngay dời sang L3 | P>L3 | P>L3 | ✓ | |
| S26 | 20 s sau quay lại đẩy sâu thêm | P>L2 hai lần | một lần | Thấp | để nguyên |
| S30 | Đặt P chồng lên pallet R ở sàn | P>L6 | P>L6 | ✓ | |
| S34 | Tầng 3: nhãn tầng 2 và 3 thẳng hàng dọc | hỏi lái xe mọi lần | P>K1-T3 | Vừa | F4 (thêm `dy`) |
| S35 | Đặt P, trong 5 s xúc luôn Q đọc được tem | P>L2 · Q>L5 | như vậy | ✓ | |

### Môi trường, người, hệ thống

| Mã | Tình huống | App ra | Đúng phải là | Mức | Sửa bằng |
|---|---|---|---|---|---|
| S20 | Ống kính bẩn / đọng hơi nước 5 phút | không ghi, **không báo** | không ghi + báo camera hỏng | Cao | F8 |
| S21 | Càng trống, xe xóc, ảnh nhoè 3 s ngay sau khi lướt tem R | R>L4 (chưa thấy lại tem) | không ghi | Cao | F2, F3 |
| S39 | Người mặc áo trơn đứng sát ống kính 3 s | R>L4 (chưa thấy lại tem) | không ghi | Cao | F3 |

## Lỗi ngoài `camStep` (đọc code, đã kiểm)

| Chỗ | Lỗi | Mức |
|---|---|---|
| `forkliftCamController.ts` — lọc `inScope` trên tồn | Lái xe chỉ có quyền một kho thì không thấy tồn ở kho khác ⇒ nhánh OTHER_WH không bao giờ chạy, báo "quên quét nhập" | Cao (khi làm thật) |
| `forkliftCamController.ts` — tồn chỉ đọc `PICKABLE_STATUSES` | Pallet đã xuất đặt lại lên kệ bị báo "quên quét nhập, tự nhập vào phiếu". Luồng nhập thật chặn trùng (`DUPLICATE_PALLET`), nên chỉ sai lời báo | Vừa |
| `ForkliftCamTest.tsx` — nút hiệu chỉnh | Ngưỡng = √(trống × có hàng), ra khi > ngưỡng × 1,1. Trống 900, có hàng 760 ⇒ ra khi > 910 ⇒ kẹt "có hàng" | Cao |
| `ForkliftCamTest.tsx` — `document.hidden` dừng vòng quét | Màn tắt / app chạy nền thì camera ngừng, mở lại suy ra lượt đặt sai chỗ (S22) | Cao (khi làm thật) |
| `frameSharpness` — khung rất tối | Khung tối hẳn bị cắt hết, trả độ nét 0 ⇒ "có hàng" | Vừa |
| `forkliftCamSim.ts` — tem QA = 0 | Không gắn cờ tem hàng chờ xử lý | Thấp |
| `CamState.events` / `tracks` | Tăng mãi suốt ca; màn thử vẽ hết danh sách | Thấp (màn thử) |

## Gemini nêu, Claude hạ mức hoặc không đồng ý

| Mục Gemini | Gemini nói | Claude kiểm |
|---|---|---|
| 6.1 | 873 lúc chở > 814 ⇒ nhận nhầm là trống | 873 là mẫu lẻ theo giây; luật dùng trung vị 2 s. Clip thật trên Preview ra đúng một lượt sau bản vá 6bf304fd. Biên mỏng vẫn là rủi ro |
| 2.6 | Lookback 4 s hụt ⇒ Cao | Hậu quả là "chưa rõ mã", được điền bằng tem thấy lại lúc đặt. Không ghi sai âm thầm ⇒ Vừa |
| 3.5 | Nhãn thấy 3 s trước lúc hạ ⇒ gán nhầm | Đúng trên code. Nhưng lúc chở pallet che kín ống kính, nên chỉ xảy ra khi ảnh chợt nét giả. Vẫn sửa trong F4 |
| 4.5 | Hai ứng viên lúc lấy, thấy lại cả hai lúc đặt | Cần pallet R ở gần cả chỗ lấy lẫn chỗ đặt — hiếm. Ca thật hơn là tem cũ (S06) |
| 8.3 | Pallet đã xuất ⇒ tự nhập lại | Luồng thật chặn trùng; chỉ sai lời báo ⇒ Vừa |
| 8.6 / 8.7 | Chưa có Chuyển, Xuất ⇒ SAI | Theo quyết định 19 (Nhập → Chuyển → Xuất) là "chưa làm", không phải lỗi |
| 9.4 | Bộ nhớ tăng ⇒ Cao | Màn thử; khi làm thật mới cần vòng đệm ⇒ Thấp |

## Vòng 2 — Gemini công kích thiết kế sửa của Claude

Câu trả lời cuối của Gemini ở vòng 2 bị lỗi xuất (rỗng). Các ý dưới đây lấy từ nhật ký lập luận của nó, và Claude đã kiểm từng ý.

**Gemini đồng ý với phần lớn mục hạ mức.** Lookback 4 s hạ xuống Vừa. Chuyển và Xuất là "chưa làm". Hai tem cùng thấy lại thì ca thật là tem cũ. Phải bỏ nhãn thấy trước lúc hạ.

**Gemini không đồng ý ở 6.1.** Thùng in nhiều chữ hoặc màng co bóng có thể nét hơn cả lúc càng trống. Biên mỏng là rủi ro CAO của cả phương pháp, không chỉ của clip. Claude đồng ý và giữ mức Cao.

**Các phản biện làm Claude sửa thiết kế:**

| Mục | Gemini chỉ ra | Claude sửa lại |
|---|---|---|
| F1 | Vị trí mới tạo giữa ca chưa có trong bộ nhớ của xe ⇒ nhãn thật bị coi là QR lạ. Mã vị trí cũng có dấu "_" như tem, nên luật "giống tem mà sai" có thể nuốt nhầm nhãn | Xét danh mục vị trí TRƯỚC, rồi mới xét dạng tem. Mã lạ thì hỏi máy chủ một lần khi có sóng. Nhãn của kho khác thì báo "nhãn kho khác" |
| F2 | Ngưỡng điểm ảnh cố định sai khi đổi độ phân giải. Tem ở tầng cao trông nhỏ. Xe khác chạy ngang vẫn có thể to | Ngưỡng tính theo tỉ lệ chiều cao khung, cạnh lấy trung bình 4 cạnh. Bỏ tem đang trượt ngang nhanh qua khung. Mốc lấy là lúc tem khuất, không phải lúc trung vị độ nét vượt ngưỡng |
| F3 | Chỉ có "chắc / không chắc" thì pallet có tem một mặt quay vào trong sẽ dồn hàng chờ | Ba mức: CHẮC (thấy lại tem + đọc nhãn ngay sau lúc hạ) tự ghi · VỪA (một trong hai) hỏi lái xe một chạm · THẤP vào hàng chờ. Cần bạn chốt (câu 2) |
| F4 | Cửa sổ 2 s quá chặt: lùi chậm, nhãn trên dầm cao, pallet che nhãn vài giây ⇒ báo "không thấy nhãn" oan | Cửa sổ 3–4 s sau lúc hạ, nhãn càng muộn càng ít điểm. Ưu tiên nhãn thấy cùng khung với tem vừa đặt. `dy` chỉ dùng để tách hai nhãn thẳng hàng dọc, không lọc cứng |
| F5 | Chọn tem theo "có tồn" sẽ ĐẢO NGƯỢC khi pallet mới chưa quét nhập: tem cũ còn tồn thắng tem mới | Không tự chọn theo tồn. Giữ cả hai làm ứng viên, hỏi lái xe một chạm hoặc vào hàng chờ |
| F6 | Gom tới 15 s thì xe đã chạy qua ô khác, dính nhãn lạ, báo động cũng trễ | Bỏ ý kéo dài. Chỉ huỷ lượt hạ khi càng có hàng lại trong ~3 s, chưa thấy nhãn ổn định và không có tem mới đủ gần. Ngoài ra giữ lượt hạ; không thấy lại tem thì ghi mức THẤP |
| F7 | Chờ 10 phút mới bắt quét thì lái xe đã đi xa, không nhớ chỗ đặt | Giữ quyết định 13 của bạn, nhưng nhắc nhẹ ngay lúc đặt ("đặt tạm? không thì quét nhãn"). Hết 10 phút mới bắt quét. Nhấc lại đúng pallet trong 10 phút thì xoá |
| F8 | Máy tính bảng yếu có lúc khựng 3–4 s; xe chờ ở cửa xuất với pallet trên càng hơn 10 phút là bình thường | Đứt khung > 5 s mới tính là mất dấu. "Có hàng > 10 phút" chỉ là cảnh báo vàng, không chặn |
| F9 | Hiệu chỉnh khi hai số đo quá gần cho ra ngưỡng vô nghĩa. Bỏ khung loá thì có thể kẹt trạng thái | Hai số đo phải cách nhau tối thiểu, không thì báo hiệu chỉnh hỏng và giữ ngưỡng cũ. Khung tối / loá: giữ trạng thái cũ có hạn giờ, kèm cảnh báo |

**Thế kẹt F6: cả hai cùng kết luận không gỡ được chỉ bằng camera.** Hai ca "ảnh chợt nét lúc đang chở" và "đặt xong xúc ngay pallet khác tem quay vào trong" cho cùng một chuỗi khung. Gemini thử luồng quang học, nhưng mặt thùng đứng yên cũng cho luồng quang học như lúc đứng yên. Cách chịu được: không bao giờ tự ghi ca mập mờ. Ca đó luôn vào mức THẤP (hàng chờ), không âm thầm ghi đè.

### Tình huống Gemini thêm ở vòng 2 (chưa chạy, cần clip thật)

| Mã | Tình huống | Rủi ro |
|---|---|---|
| G1 | Dầm kệ, xà ngang cắt qua khung khi nâng lên tầng cao | Độ nét vọt ⇒ tưởng đã hạ giữa lúc nâng |
| G2 | Màng co đen bóng, bao jumbo phản quang | Loá làm độ nét cao lúc chở ⇒ hạ giả |
| G3 | Tem dán mặt bên pallet, chỉ đọc được khi xe xoay chéo | Lúc lấy và lúc đặt đều không đọc được tem |
| G4 | Đẩy pallet sâu vào làn drive-in, không nhấc | Ống kính bị che ⇒ LẤY / ĐẶT. Cùng làn thì vô hại (quyết định 1) |
| G5 | Hạ pallet hỏng tại chỗ, không lùi qua nhãn | Báo "không thấy nhãn" |
| G6 | Cùng pallet có tem V1 ("_") và tem in lại V2 (";") | Thành hai mã khác nhau ⇒ như S06 |
| G7 | Máy tính bảng nóng, giảm khung hình | Ít mẫu, trung vị 2 s lệch |
| G8 | Giọt nước trên kính | Độ nét nhấp nháy mỗi 1–2 s |
| G9 | Đèn xoay cảnh báo, đèn nhấp nháy | Độ nét dao động quanh ngưỡng lúc đứng yên |
| G10 | Nhãn QR dán cố định trên khung xe lọt vào khung hình | Lúc đặt nào cũng "thấy" nhãn đó. F1 lọc được nếu nó không phải mã vị trí |
| G11 | Camera quay vào tường trơn lúc xe đứng chờ lâu | Ảnh trơn ⇒ "có hàng" giả ⇒ LẤY ma (giống S39) |
| G12 | Tải lại trang giữa lúc chở | Mất trạng thái, suy lại từ đầu |

## Thiết kế sửa (sau vòng 2, chưa làm)

**Nhóm A — làm được ngay ở bản mô phỏng, không đổi luật bạn đã chốt:**

- **F1. Ba loại mã:** tem / nhãn vị trí / QR khác.
  - Xét danh mục vị trí của kho xe đang đăng nhập trước, rồi mới xét dạng tem.
  - Một kho khoảng 1.500 mã, chừng 25 KB; tải lúc đăng nhập, dùng được khi mất sóng. Mã lạ thì hỏi máy chủ một lần khi có sóng.
  - Mã vị trí thật có dấu cách và tiếng Việt (vd "D_TP1_SX CHỜ XỬ LÝ"), nên không đoán bằng mẫu chữ.
  - CLAUDE.md có luật "danh mục lớn không nạp cả vào trình duyệt". Ở đây chỉ tải một kho cho một thiết bị xe, nên Claude đề xuất ngoại lệ này.
- **F2. Lúc lấy chỉ nhận tem đủ gần.** Ngưỡng tính theo tỉ lệ chiều cao khung. Bỏ tem đang trượt ngang. Mốc lấy là lúc tem khuất. Không có tem như vậy ⇒ "chưa rõ mã".
- **F4. Nhãn lúc đặt:** 3–4 s sau lúc hạ, nhãn càng muộn càng ít điểm, ưu tiên nhãn cùng khung với tem vừa đặt. Bỏ nhãn thấy trước lúc hạ. `dy` chỉ để tách nhãn thẳng hàng dọc.
- **F6. Gộp và huỷ lượt hạ dựa trên bằng chứng.**
  - Gộp "nhấc lại tại chỗ" chỉ khi thấy lại đúng tem.
  - Huỷ lượt hạ chỉ khi càng có hàng lại trong ~3 s, chưa có nhãn ổn định và không có tem mới đủ gần.
- **F7. Đặt tạm (quyết định 13):**
  - nhắc nhẹ ngay lúc đặt;
  - hết 10 phút mới bắt quét;
  - nhấc lại đúng pallet trong 10 phút ⇒ xoá lượt tạm.
- **F8. Canh gác camera:**
  - đứt khung > 5 s ⇒ "mất dấu pallet X", không suy ra lượt đặt qua khoảng đứt;
  - "có hàng" > 10 phút ⇒ cảnh báo vàng.
- **F9. Hiệu chỉnh:** ngưỡng vào / ra nằm giữa hai số đo; hai số đo quá gần ⇒ báo hỏng, giữ ngưỡng cũ; khung tối hoặc loá ⇒ giữ trạng thái có hạn giờ.
- **F10. Mô phỏng Nhập:** kiểm tồn ở kho khác mà không lộ chi tiết; pallet đã xuất có lời báo riêng.

**Nhóm B — chờ bạn chốt (đụng luật nghiệp vụ):**

- **F3. Ba mức tin** (đụng quyết định 17 "camera thắng"): câu 2.
- **F5. Hai tem cùng thấy lại:** chở chồng hay tem cũ: câu 1.
- **F11. Cắm càng rồi rút ra (S09 / S10):** lấy rồi đặt lại trong vài giây, cùng chỗ, thấy lại đúng tem ⇒ không phải lượt chuyển: câu 3.
- **Xếp lên xe tải (S15):** câu 4.

## Câu hỏi cho bạn

1. Kho có xúc chồng 2 pallet một lần không? Nếu không, hai tem cùng thấy lại luôn được hiểu là "một pallet, một tem thừa".
2. Chỉ lượt CHẮC mới tự ghi sổ (camera thắng). Lượt VỪA hỏi lái xe một chạm, lượt THẤP vào hàng chờ cho thủ kho. Đồng ý không?
3. Cắm càng vào rồi rút ra trong vài giây, ở chỗ không nhãn: bỏ qua, không bắt quét tay?
4. Xếp lên xe tải: nhãn cửa xuất thấy trong vài giây sau ⇒ gán vào cửa đó, hay lấy theo chuyến đang chạy trên xe?

## Điểm mù chỉ có camera không gỡ được

- **Pallet thấp hoặc nửa pallet (S11):** ảnh không mờ ⇒ không biết đang chở. Hàng chờ "nghi lệch" (quyết định 18: thấy P ở chỗ khác sổ) sẽ bắt lại sau, nhưng trễ.
- **Người hoặc vật che sát ống kính (S39):** ảnh mờ y như lúc chở. F2 và F3 giảm hại, không gỡ hẳn.
- **Cách thử không tốn tiền (Gemini gợi ý):** gắn camera thấp, sát mặt càng, để pallet nào cũng che ống kính khi xúc. Đổi lại, tem dán cao có thể khó đọc hơn. Cần thử bằng clip thật.
- Hai ca này là chỗ cảm biến giá càng (để ngỏ) gỡ được. Khi có cảm biến, chỉ cần đưa tín hiệu vào tham số `loaded`.

## Cách chạy lại

`cd backend && npx vitest run tests/unit/forkliftCamScenarios.test.ts` — 14 ca đúng chạy bằng `it`, 25 ca sai chạy bằng `it.fails`.
