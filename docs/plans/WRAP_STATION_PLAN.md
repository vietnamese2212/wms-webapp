# Trạm "Đọc pallet trên máy quấn" (29/12/2026)

Camera Sentech cố định nhìn bàn quấn màng co. Gần như mọi pallet nhập kho đều qua đây, nên mỗi lượt lên bàn là bằng chứng pallet có thật, thay cho việc nhân viên đi đếm hằng ngày.

Đang là **bản thử**: tab **Máy quấn** ở `/wms/multi-scan` (superadmin). Không ghi database, không qua Vercel. Không tự nâng lên ghi tồn khi người dùng chưa bảo.

## Cách chạy
- Việc theo dõi nằm trong cầu nối Sentech (`scripts/sentech/bridge.mjs`) trên máy cắm camera, chạy 24/7. Đóng trình duyệt vẫn ghi. Bật một lần thì lần sau mở cầu nối là tự chạy tiếp.
- Tab trên app chỉ để cài đặt, xem trực tiếp, tra sổ, xem ảnh, xuất Excel.
- Sổ và ảnh ở `<thư mục người dùng Windows>\WMS-may-quan` (đổi bằng biến `SENTECH_WRAP_DIR`). Sổ giữ mãi. Ảnh giữ 30 ngày và tối đa 20 GB, cũ nhất xoá trước.
- Máy tính phải tắt chế độ ngủ. Đang bật thì StViewer không mở được camera.

## Lắp lần đầu
1. Mở cầu nối, vào tab Máy quấn, bấm **Bắt đầu theo dõi**.
2. Xoay hình cho đứng, **vẽ vùng bàn** ôm trọn pallet khi nằm trên bàn.
3. Lúc bàn trống, không có người: **Chụp bàn trống**.
4. Đặt một pallet lên, xem số "Vật trên bàn", để ngưỡng khoảng một nửa số đó.

## Bảng luật (người dùng chốt 29/12)

| Tình huống | Kết quả |
|---|---|
| Một tem đọc nhiều vòng, có lúc bàn dừng | Một pallet |
| Không đọc được tem | Vẫn ghi lượt "Không có mã" kèm ảnh; đủ 20 giây quay mà chưa có mã thì kêu (khi tab đang mở) |
| Hai tem giống nhau | Một pallet |
| Hai tem khác mã | Một lượt, **ghi đủ cả hai mã**, không bắt ai xử lý vì máy chạy 24/7; tìm mã nào cũng ra lượt đó |
| Mã đã qua bàn trước đó | "Quấn lại", không đếm thêm |
| Người, xe nâng đi qua; pallet đặt lên lấy đi ngay không quay, không mã | Không ghi |
| Tem của pallet xếp ngoài vùng bàn | Không tính |
| Camera lệch, đồ đạc đổi chỗ sau khi chụp bàn trống | Pallet vẫn tách riêng: mã mới xuất hiện sau khi vùng bàn vừa vơi đi (hoặc mã cũ quay 25 giây không thấy) là pallet khác. Máy tự học thêm hình bàn trống, giữ tối đa 4 hình |
| Bàn trống, pallet đứng yên | Nghỉ giải mã; có chuyển động là đọc lại |
| Mất camera, tắt cầu nối, người tắt | Chốt lượt dở, ghi khoảng "Không theo dõi" kèm lý do |

| Đang mở tab mà đưa tem vào, chưa có pallet hoặc chưa chụp bàn trống | Đọc và hiện mã để thử máy, không ghi sổ |

Test: `backend/tests/unit/wrapStation.test.ts`.

Hình trực tiếp: có người mở tab thì cầu nối lấy hình nhanh (đo 16 hình/giây trên camera thật), đóng tab thì về 4 hình/giây.

## Lắp thật lần đầu (29/12/2026, chiều)
- Camera lắp nghiêng, app xoay **270°** thì chữ trên thùng đọc xuôi. Phơi sáng tối đa đặt 2 ms.
- Chu trình thấy trên hình: pallet quấn xong đi ra bên phải theo con lăn, bàn trống khoảng 15 giây, pallet sau (chờ sẵn bên trái, tem ở góc trên) đi vào. Có khoảng trống nên hai pallet không dính nhau.
- Pallet chờ bên trái có tem nhìn thấy được, nên mép trái vùng bàn phải chừa nó ra.
- Đọc được tem thật khi pallet đang đi vào. Đếm tay trên hình pallet KUN Thạch: ít nhất 15 lớp, trong khi danh mục ghi 14 lớp × 10 thùng = 140. Cần hỏi lại kho trước khi dùng số danh mục để báo thiếu.
- Camera dịch hướng nhiều thì phải vẽ lại vùng bàn và chụp lại bàn trống; lệch nhẹ thì máy tự học.
- Nút "Xóa dữ liệu": cất sổ và ảnh của mọi ngày vào `da-xoa` (chỉ giữ lần gần nhất), đếm lại từ đầu; giữ vùng bàn, hình bàn trống, mẫu. Pallet đang quấn hiện ngay ở đầu bảng, rời bàn mới cộng vào ô tổng.
- Khung xanh bám mã kiểu Zalo (người dùng yêu cầu 29/12): cầu nối tự bám tem trên từng hình (`track.mjs`) và gửi khung kèm chính hình đó (`X-Marks`), màn chỉ vẽ (`utils/qrLock.ts`). Đo trên một đoạn hình thật có 50 hình lúc tem đang đọc được: có khung đủ 50, lệch thường 0,6 điểm, nhiều nhất 4 điểm trên tem rộng 25 điểm. Chỉ để vẽ, không dính tới sổ. Mới làm cho tab Máy quấn.
- Cầu nối chạy ở máy, app chạy trên mạng, hai bên lên bản không cùng lúc: `/wrap/state` chỉ được thêm mục, không bỏ mục bản app cũ còn đọc.
- Đọc tem lúc quay: một vòng khoảng 8,5 giây, tem quay về camera được khoảng 2 giây, một phần bị màng lóa. Trên 45 hình gốc (hai vòng), khoảng 10 hình thấy được tem: giải một bước ra 4, giải hai bước (`zoomTag`) ra 5. Phần còn lại do hình tối, nhiều hạt (khuếch đại đã kịch trần). Muốn đọc tốt hơn hẳn thì thêm đèn rọi vào mặt pallet.
- Chưa đo xong: pallet đứng yên thì máy có nghỉ giải mã đúng không (nghi đèn xưởng nhấp nháy làm máy tưởng có chuyển động).

## Ghi mẫu (để chỉnh máy khi không đứng ở máy quấn)
- Nút **Ghi mẫu** trong khối cài đặt của tab, bấm được sau khi đã chụp bàn trống. Mỗi lần có pallet lên bàn, máy lưu hình cỡ gốc của vùng bàn: 15 giây quay, 3 hình mỗi giây. Đủ 20 pallet hoặc 500 MB thì tự dừng (người dùng chốt: luôn dưới 1 GB). Số giới hạn ở `SAMPLE_LIMITS` trong `scripts/sentech/wrap-sample.mjs`.
- Lưu ở `<thư mục sổ>\mau`: `nen.jpg` là bàn trống, mỗi pallet một thư mục hình kèm `tin.json`.
- Phát lại qua đúng cầu nối thật: `SENTECH_GRAB_SCRIPT=scripts/sentech/replay-wrap.mjs`, `SENTECH_SAMPLE=<thư mục mau>`, `SENTECH_BRIDGE_PORT=8399`, `SENTECH_WRAP_DIR=<thư mục tạm>`, chạy `node scripts/sentech/bridge.mjs`, bật trạm rồi chụp bàn trống như thường. `REPLAY_ONLY=<mã lượt>` chỉ phát một pallet.
- Hình có thể dính người đi qua: dùng xong bấm **Xóa mẫu**, không commit.

## Quang học (ống 8 mm)
- Tem QR 7 × 7 cm. Cách 2 m thì khung rộng 2,1 × 1,8 m, ô QR khoảng 80 điểm ảnh (mức đọc được khoảng 79% mỗi hình khi thử tay); cách 2,5 m còn khoảng 65 điểm. Bàn quay nên có nhiều hình, vẫn nên đứng gần nhất có thể.
- Pallet cao hơn 1,5 m thì lắp camera xoay dọc.

## Chưa làm
- **Đếm lớp, đếm thùng.** Người dùng: sẽ dễ hơn khi có hình thật, vì vạch giữa các thùng thấy rõ. Ảnh mỗi lượt đã lưu (lúc vào bàn, lúc thấy tem, tối đa 6 góc quay) để làm bước này. So với số thùng/pallet và số lớp của mã hàng; 29/12 staging mới 315/2.757 mã đủ ba số (thùng/pallet, số lớp, chiều cao thùng).
- Hai pallet nối nhau mà camera không thấy bàn trống ở giữa (băng tải đẩy sát) sẽ thành một lượt nhiều mã. Xem thực tế rồi tính.
- Tự mở cầu nối khi bật máy.

## Thử không cần camera
`scripts/sentech/fake-wrap.mjs`: vẽ bàn quấn, pallet 14 lớp, tem QR thật quay 8 vòng/phút, chạy qua đúng cầu nối thật.
