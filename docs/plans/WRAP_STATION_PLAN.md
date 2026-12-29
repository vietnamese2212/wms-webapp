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
| Bàn trống, pallet đứng yên | Nghỉ giải mã; có chuyển động là đọc lại |
| Mất camera, tắt cầu nối, người tắt | Chốt lượt dở, ghi khoảng "Không theo dõi" kèm lý do |

Test: `backend/tests/unit/wrapStation.test.ts`.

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
