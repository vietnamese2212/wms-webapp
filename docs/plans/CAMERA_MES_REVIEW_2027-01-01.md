# Kiểm hai phần camera và MES (01/01/2027, chạy tại máy, camera giả)

Đã làm 01/01/2027: mục 1 đến 6, 10, 12. Chưa làm: 7, 8, 9, 11 (mục 11 chuyển sang `MES_UX_REVIEW_2027-01-01.md`).

## Camera xe nâng
1. **Lượt chở dưới 15 giây, đặt ở chỗ không thấy nhãn: bỏ im lặng.** `fork-logic.mjs` `finish()`: `known && !loc && !choices && seen.length && took < idleMs`. Đo: 5, 8, 12, 14 giây không ghi gì; từ 16 giây mới ghi "Không thấy nhãn vị trí". Đề xuất: lúc lấy có thấy nhãn mà lúc đặt không thấy thì vẫn ghi để người xử lý; giữ luật "cắm càng rồi rút, cùng nhãn thì không ghi".
2. **Lỗi tạm thời khi Tự ghi bị lưu như từ chối hẳn.** `applyFork` lưu `error_code` cho mọi kết quả lỗi, kể cả BUSY và lỗi máy chủ; `forkAuto` bỏ qua dòng có `error_code`. Đề xuất: lỗi tạm thời không lưu, trạm thử lại vài lần.
3. **Qua 0 giờ.** Trạm chỉ đọc `from: st.today`, lượt hạ 23:59 gửi sau 0 giờ không hiện ở trạm và không tự ghi. Đề xuất: đọc 12 giờ gần nhất (đọc code, chưa dựng ca thử).
4. **Mất mạng rồi có lại.** `WAIT_MAX` 5 phút: mất mạng 10 phút thì có mạng lại còn chờ tới 165 giây. Đề xuất: trần 30 giây.
5. Lối vào: Automation luôn mở tab Máy quấn; trạm nằm trong trang "Quét loạt (test)", tiêu đề còn "(thử nghiệm)". Đề xuất: nhớ tab lần trước, bỏ chữ thử.
6. Cột Mã tem ở trạm bị cắt mất số pallet ở màn 1280; ở điện thoại hình camera chiếm hết màn, danh sách việc nằm dưới.
7. Đồng hồ máy trên xe lệch thì luật "còn mới", "đã chuyển sau đó" sai. Đề xuất: so giờ với máy chủ và cảnh báo (đọc code).
8. Tự ghi nhớ theo trạm, không theo người; người sau mở trang là ghi dưới tên mình (đọc code).

## Máy quấn
9. Chưa nối với Sổ đóng gói, pallet lẻ vẫn tính đủ quy cách. Chương trình nối chưa tự chạy cùng Windows.

## MES
10. Danh sách mẻ: Xuất Excel chỉ ra trang đang xem. Chuẩn của app là mọi dòng khớp bộ lọc.
11. Người đổ bồn trên điện thoại thấy cùng một việc ba lần (nhãn, nút, dải bước).
12. Tooltip mật độ dòng viết sai chính tả "thóang" ở 23 file.
