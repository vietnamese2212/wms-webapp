# Trạm "Xe nâng ghi vị trí" (31/12/2026)

Camera Sentech gắn trên giá càng. Điểm đau: lái xe đem hàng đi mà quên quét vị trí, nên app và kho lệch nhau. Camera đọc tem lúc xúc, đọc nhãn vị trí lúc hạ, app làm thay bước quét: pallet mới thì nhập kho, đã có tồn thì chuyển vị trí.

Hai chỗ xem: tab **Ghi vị trí** ở `/wms/multi-scan` (trên đúng máy cắm camera: hình trực tiếp, cài đặt, tự ghi) và tab **Xe nâng** ở menu Automation (máy nào cũng xem và xử lý được, `docs/modules/automation.md`).

## Người dùng đã chốt
- Đọc rõ cả tem lẫn nhãn thì app tự ghi; thiếu một thứ thì chờ một chạm. Có công tắc tắt tự ghi.
- Không có phiếu nhập nào cho mã đó, hoặc có từ hai phiếu: app tự mở phiếu. Đúng một phiếu người mở: nhập vào phiếu đó. **Cách người mở phiếu hiện nay giữ nguyên**; ý định đổi cách nhập (ít phiếu hơn, ca sau dùng tiếp) để sau.
- Số lượng theo quy cách ở Mã hàng, mã chưa khai thì chờ gõ (tạm thời, sẽ sửa).
- Mỗi lần chở một pallet. Hai tem khác nhau trên pallet là còn dính tem cũ, chờ người chọn.
- Không lưu ảnh. Trên giá càng chỉ gắn camera, không gắn PDA, không cảm biến. Camera lắp nằm ngang như ở máy quấn.
- Phần Xuất, tự hoàn thành việc Fill: để sau.

## Máy hiểu "lấy" và "đặt" bằng cách nào
- Pallet áp sát ống kính thì hình nhòe hẳn; lùi ra thì nét lại. Độ nét tính sao cho không đổi theo sáng tối (`detailOf`). Mốc mặc định 15, nên bấm **Đo lúc trống** và **Đo có hàng** một lần cho từng xe.
- Đang nét rồi bị che = lấy: pallet là tem ở gần, ngay trước mũi càng, thấy sau cùng.
- Đang bị che rồi nét lại = đặt: phải thấy lại đúng tem đó, vị trí là nhãn sát tem.
- Khoảng cách tính ra mét từ cỡ tem trong hình, nhờ vậy loại được tem pallet bên và nhãn dãy đối diện. Tem pallet tính 7 cm, nhãn vị trí tính 10 cm (`FORK_RULES.tagM`, `locM`); in nhãn cỡ khác thì sửa hai số này.
- **Chắc** = thấy lại đúng một tem đã lấy và đúng một nhãn sát nó.

## Tình huống → kết quả
Đủ 46 tình huống nằm trong `backend/tests/unit/forkStation.test.ts`. Các nhóm chính:

| Ở hiện trường | Máy ghi |
|---|---|
| Lấy, chở, hạ, lùi ra thấy tem và nhãn | pallet → ô, chắc |
| Xúc rồi trả lại đúng ô, hoặc cắm càng rồi rút | không ghi gì |
| Tem pallet bên cạnh, nhãn ô bên, mã trên thùng, biển PCCC cùng lọt hình | bỏ qua, vẫn chắc |
| Hai nhãn gần ngang nhau (hai ô kề, hai tầng thẳng hàng) | hỏi người, đưa hai ô để chọn |
| Hai tem khác nhau trên pallet | hỏi người |
| Lùi nhanh, không thấy lại tem | có pallet và ô, chưa chắc |
| Hạ ở chỗ không có nhãn | có pallet, chưa rõ vị trí |
| Không đọc được tem | có ô, người quét tem |
| Xe xóc, người đứng chắn vài giây, bụi mờ ống kính | không ghi; che quá 10 phút thì báo kiểm camera |
| Rút dây hoặc tắt lúc đang chở | có pallet, chưa rõ vị trí |
| Chạy dọc kệ không xúc gì | dòng "thấy khi đi qua" để dò pallet lệch chỗ, không tự ghi |

## App làm gì với một lượt

| App đang ghi | Kết luận | Tự ghi được | Việc làm |
|---|---|---|---|
| Chưa từng có pallet này | Chưa nhập | có | nhập vào phiếu (luật chọn phiếu ở trên) |
| Có tồn ở ô khác | Khác vị trí | có | chuyển vị trí, có dòng nhật ký |
| Có tồn đúng ô | Khớp | | không làm gì |
| Có tồn ở kho khác | Tồn của kho khác | không | nhận qua phiếu chuyển kho |
| Đã xuất hết, lại thấy ở một ô | Đã xuất mà còn trong kho | không | người kiểm |
| Đã xuất hết, đặt ở chỗ không phải ô | Đã xuất | | không cần xử lý (đem lên xe) |
| Camera thấy lại sau đó | Có lượt sau | | lượt cũ thôi chờ |

- Ghi qua đúng cửa quét nhập và cửa chuyển vị trí có sẵn, nên ô đầy, ô cấm, quyền, phạm vi kho vẫn chặn. Bị chặn thì dòng ở lại kèm lý do, máy không thử lại.
- Lỗi tạm thời (máy chủ quá tải, mất mạng, lượt khác đang ghi cùng pallet) không phải bị chặn: không lưu vào dòng, trạm tự thử lại sau 5, 15, 45 giây rồi mới để người bấm (`forkRetryMs`).
- Trạm hiện 12 giờ gần nhất, không cắt ở 0 giờ (`forkFromDay`). Mất mạng rồi có lại thì sổ gửi bù trong tối đa 30 giây.
- Chở dưới 15 giây rồi đặt ở chỗ không thấy nhãn: ghi "Cần xử lý" nếu lúc lấy có thấy nhãn. Cả hai đầu đều không thấy nhãn thì vẫn bỏ, vì không phân biệt được với cắm càng rồi rút.
- Loại hàng bắt buộc nhà cung cấp: camera không tự mở phiếu, phải có phiếu nhập NCC.
- Phiếu do camera mở: mỗi mã mỗi kho mỗi ngày một phiếu, ghi chú "Camera xe nâng tự mở phiếu", người vẫn bấm Hoàn thành như thường.
- Tự ghi chạy trong trang đang mở, dưới tên người đang đăng nhập; chỉ nhận lượt trong 30 phút. Đóng trang thì sổ vẫn ghi và gửi, các lượt nằm chờ ở menu Automation.

## Cách chạy
- Cầu nối `scripts/sentech/bridge.mjs` như máy quấn. Một camera chỉ phục vụ một trạm: bật trạm này thì trạm kia tự dừng.
- Sổ ở `<thư mục người dùng Windows>\WMS-xe-nang` (đổi bằng `SENTECH_FORK_DIR`). Muốn gửi lên app thì có `gui-len-app.json` như máy quấn, mã trạm riêng (`warehouse_id` không bắt buộc). Danh mục vị trí của kho tự tải về, 6 giờ một lần, đổi kho thì tải lại ngay.

## Ghi vào kho nào (user chốt 31/12)

| Tình huống | Kết quả |
|---|---|
| Kho chưa khai model camera (Cài đặt WMS → Kho → Camera công nghiệp) | không hiện trong ô "Ghi vào kho" |
| Người được giao nhiều kho có khai camera | chọn ở ô "Ghi vào kho"; trạm nhớ kho đã chọn, tắt máy mở lại vẫn còn |
| Chỉ có một kho hợp lệ, trạm đang tắt | tự chọn kho đó |
| Admin, người phạm vi Toàn quốc | chọn mọi kho có khai camera |
| Trạm đang để ở kho người mở không được giao | báo đỏ, khoá Bắt đầu và Tự ghi, không hiện lượt của kho đó; phải chọn kho của mình |
| Đổi kho giữa lúc đang chở | lượt dở chốt về kho cũ, lượt sau vào kho mới |
| Đổi kho khi còn dòng chưa gửi (mất mạng) | mỗi dòng sổ mang kho lúc ghi (`wh`), gửi về đúng kho đó |
| Chưa chọn kho lần nào | theo `warehouse_id` trong file nếu có |

Máy chủ vẫn kiểm phạm vi kho khi ghi vào tồn, không dựa vào ô chọn. Máy quấn đứng một chỗ nên vẫn theo kho khai trong file.
- Camera này là loại USB nên máy tính phải đi cùng xe.

## Thử không cần xe
`scripts/sentech/fake-fork.mjs`: camera giả vẽ cảnh tiến tới, xúc, chở, hạ, lùi. Cách bật ghi ở đầu file. Gói kiểm phần app: `scripts/qa/98-automation-fork.mjs`.

## Chưa kiểm trên xe thật
- Camera lắp lên giá càng, pallet thật áp vào có che kín ống kính không (pallet thấp, nửa pallet thì không che).
- Đọc tem lúc xe chạy, nhãn vị trí ở độ cao thật.
- Nhãn vị trí đủ to ở mọi nơi đặt hàng. Người dùng đã chốt dán nhãn to ở cửa xuất và khu chờ.
