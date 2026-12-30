# Trạm "Đọc pallet trên máy quấn" (29/12/2026)

Camera Sentech cố định nhìn bàn quấn màng co. Gần như mọi pallet nhập kho đều qua đây, nên mỗi lượt lên bàn là bằng chứng pallet có thật, thay cho việc nhân viên đi đếm hằng ngày.

Hai chỗ xem: tab thử **Máy quấn** ở `/wms/multi-scan` (superadmin, trên đúng máy cắm camera: hình trực tiếp, ảnh, cài đặt) và menu **Automation** (mọi người có quyền, máy nào cũng xem được: số pallet và số hàng theo chu kỳ, `docs/modules/automation.md`). Từ 30/12 mỗi pallet gửi một dòng chữ lên database; hình và ảnh vẫn chỉ ở máy cắm camera. Không tự nâng lên ghi tồn khi người dùng chưa bảo.

## Cách chạy
- Việc theo dõi nằm trong cầu nối Sentech (`scripts/sentech/bridge.mjs`) trên máy cắm camera, chạy 24/7. Đóng trình duyệt vẫn ghi. Bật một lần thì lần sau mở cầu nối là tự chạy tiếp.
- Tab trên app chỉ để cài đặt, xem trực tiếp, tra sổ, xem ảnh, xuất Excel.
- Sổ và ảnh ở `<thư mục người dùng Windows>\WMS-may-quan` (đổi bằng biến `SENTECH_WRAP_DIR`). Sổ giữ mãi. Ảnh giữ 30 ngày và tối đa 20 GB, cũ nhất xoá trước.
- Máy tính phải tắt chế độ ngủ. Đang bật thì StViewer không mở được camera.

## Lắp lần đầu
1. Mở cầu nối, vào tab Máy quấn, bấm **Bắt đầu theo dõi**.
2. Xoay hình cho đứng nếu muốn dễ xem. Hết: không vẽ vùng, không chụp bàn trống.
3. Camera chỉ cần thấy trọn pallet khi quay; bị xê dịch thì cứ để chạy tiếp.

## Máy nhận ra pallet bằng cách nào
Người dùng chốt 29/12: không được phụ thuộc hình bàn trống, vì ở xưởng không giữ camera và khung cố định tuyệt đối được. Cách cũ (so với hình bàn trống) đã bỏ hẳn.
- **Một pallet = từ lúc vào tới lúc ra** (người dùng chốt 29/12). Mọi tem thấy trong khoảng đó là tem trên pallet đó, kể cả khi bàn dừng, nhích góc, quấn tiếp nhiều lần.
- **Máy tự học bàn trống trông thế nào**, không ai phải chụp: sau mỗi lần quấn, cảnh yên khác hẳn pallet vừa đứng đó mà lặp lại ở hai lần nghỉ của hai pallet khác nhau là bàn trống. Mỗi lần gặp lại thì nhớ hình mới nhất, nên trời tối dần, đồ đạc đổi chỗ vẫn theo kịp. Bàn trống 0,7 giây ⇒ pallet đã ra.
- **Dấu hiệu thứ hai, không cần học: khe thùng lặp đều** (thêm 30/12). Pallet thùng thì lúc nào cũng thấy khe ngang cách đều, bàn trống thì không. Hết thấy khe 3 giây (hình có lúc yên) là pallet đã ra; còn thấy khe thì không bao giờ là bàn trống. Đo trên hình thật ở xưởng, chia khung thành 24 dải: có pallet 7–24 dải thấy khe, trống 2–5 dải; 5 ms mỗi hình. Code: `scripts/sentech/layers.mjs`.
  - Vì sao cần: sáng 30/12 hai pallet `U_30` và `R_32` bị ghi chung một dòng. Sau khi pallet ra, pallet kế đã đứng chờ sát mép trái, bàn xoay tự quay không và có người đi qua, nên cảnh trống lần nào cũng khác, máy không khớp được với cảnh đã học.
  - Hàng không có khe đều (bao, thùng to một khối): vẫn dựa vào cảnh trống như cũ.
- **Camera bị xê dịch:** máy dò phần nền lúc nào cũng thấy (ống gió, cột) đang nằm ở đâu rồi dời hình bàn trống theo (tới khoảng 1/7 khung). Lệch quá xa thì sau 20 giây máy quên và học lại; trong lúc đó dùng cách nhìn chuyển động bên dưới. Lỡ dính hai pallet làm một mà sau đó máy nhận ra bàn trống thì tách lại thành hai dòng.
- Bốn ý dưới là **cách nhìn chuyển động**: dùng để mở lượt, và để chốt lượt khi chưa học được bàn trống (thường chỉ pallet đầu tiên sau khi bật máy).
- **Pallet là thứ quay.** Phần lớn khung hình đổi hoa văn liên tục từ 4 giây ⇒ mở lượt. Người, xe nâng chỉ làm đổi một phần, trong chốc lát.
- **Bàn vừa dừng** ⇒ nhớ hình pallet của chính lượt đó. Hình yên mà khác hẳn từ 2,5 giây ⇒ pallet đã đi, chốt lượt. Quay tiếp từ đúng hình đó ⇒ vẫn lượt cũ.
- **Không gộp theo mã** (người dùng chốt 29/12). Khi chưa học được bàn trống mà nhích sang góc khác rồi quấn tiếp thì thành dòng thứ hai "Trùng mã". Bản trước nối hai lần quấn cùng mã trong 2 phút, nên hai pallet in trùng mã đi liền nhau bị mất một dòng.
- **Chỗ quay** tự tính lại mỗi lần bắt đầu quay; tem chỉ tính khi nằm ở chỗ quay (sát mép thì phải thấy nó chạy theo).
- So hoa văn từng ô, không so sáng tối: đèn xưởng nhấp nháy theo điện lưới làm cách so sáng tối báo có chuyển động cả khi đứng yên, máy không nghỉ được.
- Luôn so với hình cách đó khoảng 0,6 giây, không so với hình liền trước: hai hình liền nhau (60 ms) chỉ đổi 0,31, nên nhìn càng dày số càng tụt.
- Đo trên hình thật, hai hình cách nhau 0,5–0,7 giây: đứng yên 0,02–0,15 · người đi qua tới 0,4 trong 1–2 giây · pallet quay thường 0,41–0,57. Ngưỡng ở `WRAP_RULES`, `scripts/sentech/wrap-logic.mjs`.

Đã thử trên 21 ca dựng từ hình thật của 9 pallet (29/12): đúng hết 17 ca, gồm nhích bàn, hai tem, trùng mã, không tem, camera lệch, đèn đổi, pallet sau lên sau 1,5 giây. Bốn ca còn sai đều cần pallet đi trong vòng 1 giây sau khi bàn dừng **ngay từ lúc mới bật máy**, hoặc kèm bàn trống chỉ 1,5 giây; ở xưởng bàn trống khoảng 20 giây. Hình thật chỉ có một đoạn pallet ra và vào trọn vẹn, nên vẫn phải thử tại máy.

## Bảng luật (người dùng chốt 29/12)
Nguyên tắc: **máy chỉ ghi nhận cái nó thấy, người đối chiếu mới kết luận.** Mỗi lần quấn một dòng, mang đúng một trong bốn kết quả: Đọc được, Không có mã, Trùng mã, Nhiều mã; bốn ô cộng lại bằng "Lượt quấn".

| Tình huống | Kết quả |
|---|---|
| Một tem đọc nhiều vòng, có lúc bàn dừng, nhích bàn sang góc khác rồi quấn tiếp | Một pallet, tới khi máy thấy bàn trống |
| Tem thứ hai chỉ hiện ở lần quấn sau, pallet chưa rời bàn | Hai tem trên một pallet ("Nhiều mã") |
| Đọc được một mã mới (khi tab đang mở) | Bíp ngắn một tiếng |
| Không đọc được tem | Quay từ 15 giây là vẫn ghi lượt "Không có mã" kèm ảnh; đủ 20 giây quay mà chưa có mã thì kêu (khi tab đang mở) |
| Hai tem giống nhau | Một pallet |
| Hai tem khác mã | "Nhiều mã": một lượt, **ghi đủ cả hai mã**, mã nào đã qua bàn thì kèm giờ lần trước; không bắt ai xử lý vì máy chạy 24/7; tìm mã nào cũng ra lượt đó |
| Pallet A mà trên đó còn dính tem B | Vẫn là **pallet A**. Tem cùng lô (ngày SX, mã hàng, chu kỳ, máy) với 30 pallet gần nhất là tem của pallet, tem kia ghi "Tem khác trên pallet". Không đủ căn cứ (pallet đầu tiên của lô, hai tem cùng lô, tem cùng lô đã qua bàn còn tem kia chưa) thì ghi "Chưa rõ tem nào đúng" |
| Mã đã qua bàn trước đó (quấn lại, hoặc hai pallet in trùng mã) | Dòng riêng "Trùng mã" kèm ảnh và giờ lần trước; đếm ở ô riêng, không lẫn vào "Đọc được" |
| Người, xe nâng đi qua; pallet đặt lên lấy đi ngay không quay, không mã | Không ghi |
| Tem của pallet xếp chờ bên cạnh, không quay | Không tính |
| Camera bị xê dịch giữa các lượt hoặc ngay lúc đang quấn, đồ đạc đổi chỗ, đèn nhấp nháy | Không ảnh hưởng |
| Pallet sau lên ngay, máy không kịp thấy bàn trống | Vẫn là hai pallet; chưa học được bàn trống mà bàn không dừng lần nào thì tách khi mã cũ đã quay 25 giây không thấy |
| Dừng lâu để vá màng, có người đứng trước pallet, rồi quấn tiếp | Vẫn một pallet |
| Bàn trống, pallet đứng yên | Nghỉ giải mã; có chuyển động là đọc lại |
| Mất camera, tắt cầu nối, người tắt | Chốt lượt dở, ghi khoảng "Không theo dõi" kèm lý do |
| Đang mở tab mà đưa tem vào, chưa có pallet quay | Đọc và hiện mã để thử máy, không ghi sổ |

Test: `backend/tests/unit/wrapStation.test.ts`.

Hình trực tiếp: có người mở tab thì cầu nối lấy hình nhanh (xin gối đầu, đo 26 hình/giây trên màn với camera giả 30 hình/giây; chưa đo lại trên camera thật), đóng tab thì về 4 hình/giây.

Vì sao trước đó giật: xin từng hình một, chung hàng đợi với việc giải mã (12 hình/giây khi đang đọc) · nén ảnh chụp ngay trên luồng chính (khựng tới 450 ms) · trình duyệt bọc mỗi hình thành Blob nên bộ nhớ tăng ~30 MB/giây rồi sập trang. Đang có người xem thì giải mã bớt 2 luồng.

## Máy cần dùng (một camera)
- Đo trên laptop i7-1355U cắm sạc: khoảng 12 lần giải/giây, đủ để thử. Chạy pin và mở nhiều phần mềm thì tụt còn vài lần/giây.
- Chạy 24/7: máy riêng, luôn cắm điện, Core i5-13400 hoặc tương đương trở lên, RAM 16 GB, SSD còn 30 GB, USB 3.0 cắm thẳng (ước theo số đo trên, chưa thử). Card đồ họa chỉ cần khi làm phần đếm thùng bằng YOLO.

## Lắp thật lần đầu (29/12/2026, chiều)
- Camera lắp nghiêng, app xoay **270°** thì chữ trên thùng đọc xuôi. Phơi sáng tối đa đặt 2 ms.
- Chu trình thấy trên hình: pallet quấn xong đi ra bên phải theo con lăn, bàn trống khoảng 15 giây, pallet sau (chờ sẵn bên trái, tem ở góc trên) đi vào. Có khoảng trống nên hai pallet không dính nhau.
- Đọc được tem thật khi pallet đang đi vào. Đếm tay trên hình pallet KUN Thạch: ít nhất 15 lớp, trong khi danh mục ghi 14 lớp × 10 thùng = 140. Cần hỏi lại kho trước khi dùng số danh mục để báo thiếu.
- Nút "Xóa dữ liệu": cất sổ và ảnh của mọi ngày vào `da-xoa` (chỉ giữ lần gần nhất), đếm lại từ đầu; giữ cài đặt và mẫu. Pallet đang quấn hiện ngay ở đầu bảng, rời bàn mới cộng vào ô tổng.
- Khung xanh bám mã kiểu Zalo (người dùng yêu cầu 29/12): cầu nối tự bám tem trên từng hình (`track.mjs`) và gửi khung kèm chính hình đó (`X-Marks`), màn chỉ vẽ (`utils/qrLock.ts`). Đo trên một đoạn hình thật có 50 hình lúc tem đang đọc được: có khung đủ 50, lệch thường 0,6 điểm, nhiều nhất 4 điểm trên tem rộng 25 điểm. Chỉ để vẽ, không dính tới sổ. Mới làm cho tab Máy quấn.
- Cầu nối chạy ở máy, app chạy trên mạng, hai bên lên bản không cùng lúc: `/wrap/state` chỉ được thêm mục, không bỏ mục bản app cũ còn đọc.
- Đọc tem lúc quay: một vòng khoảng 8,5 giây, tem quay về camera được khoảng 2 giây, một phần bị màng lóa. Trên 45 hình gốc (hai vòng), khoảng 10 hình thấy được tem: giải một bước ra 4, giải hai bước (`zoomTag`) ra 5. Phần còn lại do hình tối, nhiều hạt (khuếch đại đã kịch trần). Muốn đọc tốt hơn hẳn thì thêm đèn rọi vào mặt pallet.
- Lần chạy 16:22 không ghi gì: xoay hình làm mất hình bàn trống, máy chỉ hiện một dòng nhắc. Đây là lý do bỏ hẳn cách so với bàn trống.

## Ghi mẫu (để chỉnh máy khi không đứng ở máy quấn)
- Nút **Ghi mẫu** trong khối cài đặt của tab. Mỗi lần có pallet quay, máy lưu hình cỡ gốc của chỗ quay: 15 giây quay, 3 hình mỗi giây. Đủ 20 pallet hoặc 500 MB thì tự dừng (người dùng chốt: luôn dưới 1 GB). Số giới hạn ở `SAMPLE_LIMITS` trong `scripts/sentech/wrap-sample.mjs`.
- Lưu ở `<thư mục sổ>\mau`: `nen.jpg` là bàn trống, mỗi pallet một thư mục hình kèm `tin.json`.
- Phát lại qua đúng cầu nối thật: `SENTECH_GRAB_SCRIPT=scripts/sentech/replay-wrap.mjs`, `SENTECH_SAMPLE=<thư mục mau>`, `SENTECH_BRIDGE_PORT=8399`, `SENTECH_WRAP_DIR=<thư mục tạm>`, chạy `node scripts/sentech/bridge.mjs`, rồi bật trạm. `REPLAY_ONLY=<mã lượt>` chỉ phát một pallet.
- Hình có thể dính người đi qua: dùng xong bấm **Xóa mẫu**, không commit.

## Quang học (ống 8 mm)
- Tem QR 7 × 7 cm. Cách 2 m thì khung rộng 2,1 × 1,8 m, ô QR khoảng 80 điểm ảnh (mức đọc được khoảng 79% mỗi hình khi thử tay); cách 2,5 m còn khoảng 65 điểm. Bàn quay nên có nhiều hình, vẫn nên đứng gần nhất có thể.
- Pallet cao hơn 1,5 m thì lắp camera xoay dọc.

## Dữ liệu thô để đối chiếu
- Nút **Xuất Excel** ra hai bảng: "Máy quấn" (mỗi pallet một dòng, để đọc) và "Dữ liệu thô" (mỗi mã một dòng, để lọc và dò mã). Cột: số lượt, giờ vào / ra đủ ngày, kết quả, mã tem, vai trò tem (của pallet / tem khác / chưa rõ), mã hàng, đúng mẫu tem, số mã của lượt, lần đọc, lần trước qua bàn, giây quay, giây trên bàn, số ảnh, ghi chú.
- Sổ gốc trên máy: `so/<ngày>.jsonl`, mỗi dòng một lượt.

## Đối chiếu ba bên (người dùng chốt 29/12: so với cả phiếu nhập kho và Sổ đóng gói)
Nút **Đối chiếu** cạnh ô ngày. Mỗi mã tem một dòng, ba cột giờ. Sổ máy quấn vẫn nằm trên laptop; app chỉ gửi danh sách mã lên để tra (`POST /wms/wrap-compare`, chỉ đọc, cần quyền xem cả Sổ đóng gói lẫn Nhập kho). Luật: `frontend/src/utils/wrapCompare.ts`, test `wrapCompare.test.ts`.

| Máy quấn | Đóng gói | Nhập kho | Kết quả |
|---|---|---|---|
| có | có | có | Khớp cả ba |
| có | có | — | Chưa nhập kho |
| có | — | có | Chưa ghi đóng gói |
| có | — | — | Chưa có ở hai sổ |
| — | có một trong hai sổ, trong ngày | | Máy không thấy |

- Mã máy đọc được thì tra hai sổ ở **mọi ngày**. Chiều ngược (sổ có, máy không thấy) lấy theo kho chọn ở thanh trên cùng, trong ngày đang xem, chỉ hàng sản xuất (`FACTORY`); chưa chọn kho thì màn nhắc chọn.
- "Máy không thấy" so với sổ máy của cả ngày trước và ngày sau (đóng gói 23:50, quấn 00:10). Quãng pallet có thể lên bàn mà dính lúc mất camera, tắt máy, hoặc chưa bật thì ghi "Có lúc máy không theo dõi".
- Tem khác còn dính trên pallet không tra (không phải một pallet). Pallet chưa rõ tem nào đúng thì tra cả hai mã, có ghi chú. Mã quấn nhiều lần: một dòng, ghi số lần.
- Lượt không đọc được tem không tra được theo mã, màn in riêng số lượt đó.
- Chưa so số lượng thùng.

## Chưa làm
- **Đếm lớp, đếm thùng** (kết quả thử ở mục dưới). Người dùng: sẽ dễ hơn khi có hình thật, vì vạch giữa các thùng thấy rõ. Ảnh mỗi lượt đã lưu (lúc vào bàn, lúc thấy tem, tối đa 6 góc quay) để làm bước này. So với số thùng/pallet và số lớp của mã hàng; 29/12 staging mới 315/2.757 mã đủ ba số (thùng/pallet, số lớp, chiều cao thùng).
- Tự mở cầu nối khi bật máy: người dùng bảo chưa làm.
- So số thùng: chưa làm. Người dùng: ra được dữ liệu thô để nhìn đã, vì Sổ đóng gói và Nhập kho chưa chạy thật.
- YOLOX: chưa thử, laptop không có card NVIDIA.
- Đèn rọi vào mặt pallet: chưa có.

## Thử đếm lớp bằng vạch ngang (29/12, 10 pallet mẫu)
Cách thử: tìm khe tối hẹp chạy ngang giữa các thùng, rồi nối thành chuỗi vạch cách đều.
Kết quả 30/12 với cách khác, đáng tin hơn: đo bề cao cả pallet lúc nó đang trượt vào bàn (đỉnh và chân lấy từ chỗ khác với hình bàn trống) rồi chia cho bề cao một lớp. Ba pallet KUN 11 lớp ra 12,07 · 11,96 · 12,14, tức 11 lớp cộng khoảng một chân gỗ, khớp số đếm bằng mắt. **Không cần đèn** như kết luận đêm 29/12. Chưa thử trên hàng khác số lớp, chưa đưa vào app. Lúc pallet đứng giữa bàn thì chân và lớp dưới bị cắt khỏi khung, nên chúc camera xuống một chút.

Cách cũ (29/12), nối các vạch ngang:
- **Được:** ở 9/10 pallet vạch rơi đúng khe thùng, đo được chiều cao một lớp trên hình (KUN 61–70 điểm, Bắp Non 84–92 điểm ở hình cỡ nửa).
- **Chưa được:** chưa ra tổng số lớp. Ba tới năm lớp dưới cùng tối, bị cần gạt và màng che; mép trên lẫn với mái xưởng nên có khi thừa một hai vạch. Cùng một pallet mà hình này ra 9, hình kia ra 14. Một pallet bị người đứng che.
- Chưa đưa vào app, vì đưa số hay sai lên màn thì người đối chiếu hết tin.

## Buổi thử 30/12
Kết quả: 14 lượt trong 45 phút (15 pallet), lượt nào cũng đọc được tem. Dòng 10:53 là hai pallet dính làm một (R_32 và U_30), đã sửa cách tách lúc 11:16; bốn pallet sau đó tách đúng. Lượt 11:31 có tem `P_109_D` do người dùng cầm trên tay để thử. Kế hoạch lúc đầu:
Chạy khoảng 1 giờ ở máy quấn, có người đếm tay số pallet. Cắm sạc, đóng Zalo và UltraViewer. Bật theo dõi lúc bàn đang trống hoặc đang quấn đều được. So số "Lượt quấn" với số đếm tay, rồi xem các dòng "Trùng mã" và "Nhiều mã" có đúng với hiện trường không.

## Thử không cần camera
`scripts/sentech/fake-wrap.mjs`: vẽ bàn quấn, pallet 14 lớp, tem QR thật quay 8 vòng/phút, chạy qua đúng cầu nối thật.

## Cách các hệ thống băng chuyền phân biệt vật (tra 29/12, người dùng gợi ý)
- Khuôn chung trên GitHub: mô hình nhận vật (YOLO…) khoanh từng vật trên mỗi hình → bộ bám (ByteTrack) giữ một số cho vật đó khi nó di chuyển → vật qua vạch thì đếm. Số chỉ có nghĩa **khi vật còn trong khung hình**; đi khỏi rồi quay lại là số mới.
- Trạm này đã có phần tương đương (một lần lên bàn = một pallet) nhờ pallet quay. YOLO + bám giúp thêm: thấy pallet từ lúc đang vào tới lúc rời bàn, hai pallet sát nhau vẫn là hai khung, tem gắn đúng khung pallet, đếm lớp / thùng.
- YOLO **không** cho biết tem nào đúng, cũng không nhận ra pallet cũ quay lại (thùng cùng mã trông như nhau): vẫn cần mã tem và lô.
- Mô hình pallet có sẵn chưa dùng ngay được (một bản công khai tự ghi mAP@0,5 khoảng 0,57): phải tự dạy bằng hình ở máy quấn. Giấy phép: Ultralytics YOLO là AGPL-3.0 (phải công khai mã nguồn hoặc mua bản quyền); YOLOX và RF-DETR cỡ Nano–Large là Apache 2.0. Người dùng chốt 29/12: không dùng YOLO của Ultralytics. Chọn **YOLOX** cỡ Nano / Tiny (Apache 2.0), xuất ONNX và chạy bằng ONNX Runtime trong cầu nối; bộ bám tự viết, vì trạm chỉ có vài pallet trong khung.
- Cần hình **cả khung** lúc pallet vào và ra, nhiều loại hàng. Mẫu đang có (10 pallet) chỉ cắt quanh chỗ quay nên chưa đủ.
