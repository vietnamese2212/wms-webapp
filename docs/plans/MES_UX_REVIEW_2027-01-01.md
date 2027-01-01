# Đi thử MES theo từng vai (01/01/2027, chạy tại máy)

Một mẻ 4.000 KG, 6 nguyên liệu, 9 tem, kho "QA nhập số", 6 chức danh, màn 1280 và 390. Người dùng duyệt "làm đi": đã làm mục 1, 4–12 trong ngày. Mục 2 và 3 theo bảng phân quyền (người dùng tự tích), chỉ đổi tên quyền xuất Excel cho dễ hiểu.

## Số đo
| Việc | Vai | Thao tác |
|---|---|---|
| Lập mẻ | QA | 8 chạm, 10 ô (6 ô là số nguyên liệu) |
| Cấp đủ 6 mã, 9 tem | Công nhân trộn | súng quét: 9 lần quét + 9 chạm; camera điện thoại: thêm 9 lần mở camera |
| Gắn bồn đệm + in 4 tem | QA | 6 chạm, 1 ô |
| Quét 4 tem + nạp bồn | Công nhân đổ bồn | súng: 4 lần quét + 2 chạm; camera: thêm 4 lần mở |
| QA bồn · chuyển bồn | QA · đổ bồn | 2 chạm mỗi việc |

## Chặn việc thật
1. **Chế biến trả hàng về kho chính: kho chính không nhận được.** `confirmTransferReceipt` chỉ miễn biển số, SĐT lái xe, giờ xe tới cho chiều kho chính → chế biến. Chiều ngược lại trả 400. Lệnh treo "đang giao". Cần sửa trước khi Kho Ba Vì chạy.
2. **Cấp nhầm không ai ở xưởng hủy được.** Quyền `production.reverse` chỉ có ở Phó phòng QA (DB tại máy). Hủy mẻ đã cấp cũng cần quyền này.
3. **Người chốt ca không xuất được Excel báo cáo ca.** `production.export` chỉ có ở Phó phòng QA.
4. **Mở ca luôn điền sẵn Ca 1, không xem giờ.** `OpenShiftSheet` lấy ca đầu danh sách. Mở ca 2, ca 3 mà không để ý là báo cáo sai ca.

## Bớt thao tác
5. Bốn vai xưởng mở app ra trang Thông báo trống; thanh dưới điện thoại không có mục MES. Ô "Trang mở đầu" của chức danh chưa có Mẻ chế biến.
6. Camera đóng lại sau mỗi tem (cấp nguyên liệu, check đổ bồn).
7. Form cấp không cho biết còn thiếu mã nào, lấy ở ô nào; phải đóng form để xem bảng.
8. Xuất tiêu hao và trả hàng ở kho chế biến dùng form xe tải: 20 dòng trống, bắt Tên khách hàng, Số DO. Đề xuất form ngắn: mã, số lượng, lý do; nút "Trả về kho chính" điền sẵn nơi nhận.
9. Nhập nguyên liệu và lập mẻ không điền sẵn ca.

## Dễ đọc hơn
10. Danh sách mẻ trên điện thoại: 7 ô số chiếm ba hàng, cột tình trạng nằm ngoài màn.
11. Một việc tới lượt hiện hai, ba lần trên trang mẻ điện thoại (nhãn, nút, dải bước).
12. Mã đã cấp đủ vẫn còn nút "Cấp" sáng, bấm vào thì không cấp thêm được.
