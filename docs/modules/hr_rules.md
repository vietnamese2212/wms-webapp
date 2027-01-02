# Quy định & ôn đầu ca (`hr_rules`)

> **Trước khi sửa module này: đọc file này + mọi file ở mục "Giao thoa với".**
> Bảng tình huống B1–B10, C1–C12: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc

**Trang:** Nhân sự → Quy định & ôn ca (`/hr/rules`, `pages/hr/HrRules.tsx`: Quy định · Báo cáo ôn) · thẻ Ôn đầu ca + Quy định trong Chấm công → Của tôi (`components/hr/SelfKpiPanel.tsx`) · dòng nhắc ở màn làm việc gắn một chỗ trong `Shell.tsx` (`components/hr/RuleReminder.tsx`, danh sách màn `RULE_SCREENS` là khung cố định) · dấu ✓ / ! trên ô bảng chấm công (ma trận).

**Quyền (BE `ALL_PERMISSIONS`):** manage (viết / sửa quy định + câu ôn) · report (ai đã xác nhận, báo cáo ôn). Đọc quy định của mình, xác nhận, ôn đầu ca chỉ cần đăng nhập.

## Giao thoa với
<!-- giao-thoa:start -->
- [`staff_kpi`](staff_kpi.md) — tiêu chí KPI gắn quy định; ghi lỗi ⇒ câu của quy định lên đầu buổi ôn (hai chiều)
- [`attendance`](attendance.md) — cột "Ôn quy định" trên bảng công (hai chiều)
- [`work_assignment`](work_assignment.md) — câu ôn chọn theo vị trí được phân công hôm đó (hai chiều)
<!-- giao-thoa:end -->

## Phạm vi một quy định

- Kho: `warehouse_ids` (rỗng = mọi kho đã bật module). Kho chưa bật `Warehouse.kpi_enabled` ⇒ nhân viên không thấy gì.
- Đối tượng: chức danh `job_title_ids` ∪ vị trí công việc `skill_ids` (cả hai rỗng = mọi người). Đọc / xác nhận / dòng nhắc: khớp chức danh hoặc một vị trí trong hồ sơ skill hoặc vị trí được phân công hôm nay.
- Người quản lý một kho chỉ viết quy định cho kho trong phạm vi, không viết quy định "mọi kho".

## Phiên bản

- Đổi cách làm: `bump_version` ⇒ phiên bản mới, mọi người xác nhận lại; xác nhận cũ giữ trong `hr_rule_acks`; câu ôn của quy định tới hạn ngay (C7).
- Sửa chính tả: giữ phiên bản.
- Gỡ quy định (`is_active=false`): hết câu ôn, không chọn được khi ghi lỗi mới; lỗi cũ gắn quy định vẫn tính.

## Trạng thái và ngày hiệu lực

- Nhân viên chỉ thấy quy định: đang áp dụng, không còn là nháp, trong khoảng `active_from`–`active_to` (`isLive`).
- `review_note` (Cần làm rõ) còn chữ ⇒ không phát hành được (`RULE_NEEDS_REVIEW`): đáp án sai đem hỏi mỗi ngày thì cả kho học sai.
- Sửa bản nháp không tăng phiên bản.
- Loại quy định (`hr_rule_categories`): thêm, đổi tên, tắt ở nút Loại quy định; `weight` = tỷ lệ câu trong một buổi ôn; `daily_min` = số câu ít nhất của loại đó mỗi buổi, giữ chỗ trước khi chia tỷ lệ. Hết câu tới hạn thì lấy câu lâu chưa hỏi nhất, nên ngày nào cũng có. Người không thuộc đối tượng của loại thì không bị hỏi. Loại "An toàn xe nâng" đặt 2, chỉ chứa quy định dành riêng lái xe nâng; quy định an toàn mà thủ kho cũng nhận thì để ở An toàn lao động.

## Ý của quy định và bộ sinh câu (user chốt 23/12: khai cấu hình, app sinh câu, không viết cứng, không dùng AI)

- Một ý = một dòng `hr_rule_questions`; lịch ôn, độ thuộc, ưu tiên khi vi phạm tính theo ý. Logic: `backend/src/utils/ruleQuiz.ts` (thuần, test `tests/unit/ruleQuiz.test.ts`). Màn hình không tự sinh câu, xem trước gọi `POST /hr/rules/preview`.

| Kiểu (`kind`) | Khai trong `data` | Cách hỏi sinh ra |
|---|---|---|
| `number` | value, unit, op (đúng bằng / tối đa / tối thiểu / dưới / trên / từ … trở lên), wrong | bao nhiêu · câu nào đúng · thực tế là X đạt hay không (không hỏi đúng ngay con số giới hạn; "từ … trở lên" là mốc phải xử lý nên không hỏi đạt hay không) |
| `cases` | rows (when, then, examples), wrong | trường hợp → cách làm · cách làm → trường hợp · tình huống ví dụ |
| `steps` | steps, wrong | việc đầu tiên · bước kế tiếp · thứ tự nào đúng (3–5 bước) |
| `dos` | dos, donts | việc nào cấm · việc nào đúng · được hay không |
| `who` | who, others | báo ai · đúng hay sai |
| `manual` | question, options (2–12), correct_index | câu tự viết |

- Mỗi lần phát: chọn cách hỏi chưa gặp gần đây (`hr_quiz_state.recent`), rút đáp án sai từ kho của ý (A-B-C-D rồi A-D-E-F), đảo vị trí. Số đáp án: `quiz.options`.
- `data.off` = cách hỏi bị tắt, `data.text` = lời câu người quản lý sửa; ý đang dùng phải còn ít nhất một cách hỏi.
- Minh họa sinh từ chính ý (`clipOf` → `components/hr/RuleClip.tsx`), chỉ hiện sau khi nộp; `clip_url` = link video tự quay. Dòng câu vừa hỏi nói tới (`hit`) là clip đứng đầu; các bước giữ thứ tự và đánh số; dòng "trường hợp → cách làm" không mang dấu ✓ / ✗ (hình pallet hỏng mà có dấu ✓ xanh thì dễ hiểu ngược); mọi trường hợp chung một cách làm thì nói một lần ở đầu.
- **Khung quy trình** (`boardOf` → `components/hr/RuleBoard.tsx`, user chốt 25/12): cả quy định trên một hình bằng chữ, máy chủ gom từ mọi ý đang dùng: các bước → phải làm / không được làm → trường hợp → "Cần nhớ" (con số, người phụ trách, câu tự viết). Dòng trùng nguyên chữ chỉ hiện một lần; dòng câu vừa hỏi được tô xanh nhạt. Quy định chưa khai ý thì lấy nguyên văn. Dùng ở: hình tổng kết khi phim hết (thay chỗ phim, có "Xem lại phim") · ngay dưới clip khi clip hết · nút **Xem luôn quy trình** (không chờ phim, clip chạy hết) · sổ quy định của nhân viên (`GET /hr/rules/mine/:id/board`, đọc khi mở từng quy định). Clip xem lớn hết thì phủ chữ của dòng đó lên khung cuối.
- **Khi nào không dùng 3D:** quy định nói về chỗ thật của kho (lối đi, cổng, khu tập kết, máy quấn, cửa kho lạnh…) thì để khung chữ, vì hình 3D đoán sai hiện trường. Quy định thêm mới cũng mặc định khung chữ, tới khi có người chọn clip cho dòng đó. Dòng chưa có clip nằm chung với các dòng có clip thì là một ô chữ cùng cỡ (`TextTile`); cả ý không có clip nào thì chỉ có khung quy trình. Lưới: `ruleQuiz.test.ts` (khung quy trình), `scripts/qa/ui-rule-board.mjs`.
- Clip từng dòng: `data.pics` = chữ của dòng (trường hợp lấy vế "khi nào", ý một dòng lấy `'*'`) → mã trong `components/hr/rulePics.ts`. Mỗi mã có một clip 3D ngắn (`frontend/public/rule-clips/<mã>-<bản>.mp4`, 960×720 (bản 1: 800×600), 3–5 giây, không tiếng, dưới 1,2 MB, thường khoảng 400 KB) và ảnh bìa (`frontend/public/rule-pics/<mã>-<bản>.jpg`, dưới 200 KB). Ưu tiên clip; ảnh bìa hiện khi clip chưa tải, hỏng, hoặc mã chưa có clip (`STILL`). Người quản lý bấm ô hình cạnh mỗi dòng trong form để chọn (`PicPicker.tsx`, rê chuột thì chạy thử); dòng chưa chọn (ô chữ T) thì dùng khung chữ. Đổi clip không làm câu đã phát bị coi là cũ (`factHash` bỏ qua `pics`). Hình không tự đổi theo quy định ⇒ không ghi con số lên hình, trừ số đếm được. Ảnh để `.jpg`: `.png` bị PWA tải sẵn cả kho về máy. Trình duyệt giữ tệp một năm ⇒ dựng lại thì tăng số bản.
- **Minh họa ở màn đáp án** (`components/hr/AnswerMedia.tsx`): mỗi lúc một hình. Mở đầu bằng clip của dòng vừa hỏi; không có thì phim; không có nữa thì khung quy trình. Các dòng khác nằm sau nút lật (1/7); chuỗi bước tự sang bước kế; clip hết thì khung quy trình mở bên dưới. Nhãn trên hình là chữ trên nền tối (Làm đúng / Không được làm / Bước 2/4), không dùng xanh / đỏ, vì câu "việc nào KHÔNG được làm" có đáp án đúng là một việc cấm. Form khai ý vẫn dùng `RuleClip.tsx` (mọi dòng cùng lúc).
- Lượt chạy clip (`components/hr/clipTurn.ts`): cả màn mỗi lúc một clip, theo thứ tự từ trên xuống, chỉ clip đang nằm trong khung nhìn, mỗi clip một lần rồi đứng ở hình cuối cho người học đọc; phim nhiều bước đang chạy hoặc đang xem lớn thì clip nhỏ chờ. Máy đặt "giảm chuyển động" hoặc tiết kiệm dữ liệu thì không tự chạy, bấm vào để xem lớn (có nút Xem lại). Lưới: `ruleFilms.test.ts` (danh sách và tệp khớp hai chiều, cỡ, không tiếng), `ui-rule-quiz.mjs` [4b] [26] [27] [28].
- Người lái ngồi trên xe nâng trong mọi clip đều cài dây an toàn, trừ cảnh tả việc không cài: hình không được trái quy định khác của kho.
- Hình pallet theo hướng dẫn phân loại của Loscam: RFI dùng ngay · TBR trả Loscam sửa · BER lập biên bản.
- Phim minh họa: `hr_rules.clip_scene` chọn một cảnh trong `SCENES` (`components/hr/RuleScene.tsx`): rút sạc, làm rơi hàng, quét tem khi dồn, hàng SCA lên xe, cân lệch, đỗ xe nâng. Ở màn đáp án, câu có clip của dòng vừa hỏi thì phim nằm sau nút Xem phim; cũng hiện trong thẻ Quy định. Lời của phim không ghi con số (số lấy từ ý đã khai) và không thêm chi tiết ngoài nguyên văn quy định, vì phim không tự đổi theo quy định. Thêm cảnh = thêm một mục vào `SCENES`; kiểm bằng `scripts/qa/ui-rule-scenes.mjs`.
- Phim 3D (`components/hr/RuleFilm.tsx`, tệp ở `frontend/public/rule-films/`): không tiếng, dưới 5 MB, chia bước theo giây, người xem dừng / lùi / tới từng bước và đổi tốc độ. Phim phải có đủ mọi bước của quy định, đúng thứ tự. Trình duyệt giữ tệp một năm ⇒ dựng lại phim thì đổi tên tệp (`-2.mp4`). Lưới: `backend/tests/unit/ruleFilms.test.ts`.
- Lý do từng đáp án (`whyOf`): suy từ ý đã khai (bước mấy, dành cho trường hợp nào, được hay không được làm); đáp án sai người quản lý tự gõ thì chỉ nói không nằm trong quy định, không bịa lý do.

## Ôn đầu ca (chỉ nhắc, không chặn)

- Chọn ý (`pickQuestions`): ý ưu tiên (vừa bị ghi lỗi theo quy định đó, trigger `kpi_event_quiz_priority`) → ý chưa hỏi, quy định mới trước → ý tới hạn → (`quiz.always_fill`) ý gần hạn nhất. Trong mỗi bậc giữ tỷ lệ loại, mỗi quy định một ý trước; ngang nhau thì mỗi người một thứ tự. Số câu `quiz.per_shift` (5).
- Câu chọn theo chức danh, hoặc theo vị trí được phân công hôm đó (`WorkAssignment.skill_id`); hôm đó chưa có phân công thì lấy các vị trí trong hồ sơ (`EmployeeSkill`), cùng cách `quizApplicable` tính ai phải ôn. Một quy định chọn được nhiều chức danh và nhiều vị trí; không chọn gì = quy định chung.
- **Luyện thêm** (`GET /hr/quiz/practice`): chỉ mở khi đã xong bài trong ngày; mỗi lượt một bộ câu ngẫu nhiên mới, máy tự chấm, không ghi gì (kết quả, độ thuộc, lịch ôn giữ nguyên). Bài chính vẫn mỗi ngày một lần.
- Màn ôn (`components/hr/QuizSheet.tsx`): màn riêng (điện thoại phủ kín, máy tính hộp giữa màn), mỗi lần một câu, chạm đáp án là chấm ngay (không có nút Trả lời riêng), chấm xong đứng yên cho người học đọc và xem phim, chỉ sang câu mới khi bấm "Câu tiếp theo" (không tự nhảy; 0,4 giây đầu của câu mới không nhận chạm, vì cú chạm đó nhắm vào câu cũ). App để mở qua đêm: bài khác ngày hôm nay bị coi là cũ, quay lại app hoặc mở bài là hỏi lại máy chủ (`quizFromPast` trong `api/staffKpi.ts`), nút "Câu tiếp theo" luôn hiện, mờ tới khi chấm xong, không đổi chỗ, làm được bằng phím 1–9 và Enter; trang bản cũ nộp qua `POST /hr/quiz/today` nhận `APP_OUTDATED`; nhãn "Chung cả kho" / "Theo vị trí của bạn" đọc từ `items[].common`.
- **Sau khi chấm, mỗi thông tin nói một lần, ở một chỗ:** dải đáy chỉ nói Chính xác / Chưa đúng. Các đáp án đứng yên tại chỗ: chỉ đáp án đúng tô nền xanh, ghi "Đáp án đúng" (hoặc "Bạn chọn đúng") + lý do; đáp án chọn sai giữ nền trắng, dấu ✗ đỏ, ghi "Bạn chọn" + lý do; các đáp án khác mờ đi, không có lý do. Thanh tiến độ một màu. Màn kết quả: câu sai ghi sẵn mình chọn gì và đáp án, minh họa chỉ mở khi bấm. Lưới: `ui-rule-quiz.mjs` [10] [25] [27] [29] [30] [31].
- Sai ⇒ hỏi lại sau `wrong_retry_days` ngày lịch; đúng ⇒ giãn `spacing_days` (7, 30); ôn sớm mà đúng ⇒ giữ lịch cũ; ý ưu tiên hết ưu tiên khi đúng `priority_correct_needed` lần liên tiếp.
- Câu đã phát lưu nguyên văn ở `hr_quiz_days.items` (câu, đáp án đã đảo, phiên bản quy định): mở lại / máy thứ hai ⇒ đúng bộ đó, chấm theo bộ đó, là căn cứ đối chiếu khi đánh giá. Ý bị sửa trong lúc làm bài ⇒ `QUIZ_STALE`, tải lại chỉ phát lại câu đó.
- Trả lời từng câu: `POST /hr/quiz/answer` chấm ngay và trả đáp án + giải thích. RPC `hr_quiz_answer` khoá dòng ngày, giữ lựa chọn đầu tiên trong `items[].choice` (đã thấy đáp án thì không đổi được), khớp `hash` để không nhận lựa chọn của câu cũ. `GET /hr/quiz/today` chỉ kèm đáp án cho câu đã trả lời.
- Đủ câu mới chốt bài (`finishDay` → `hr_quiz_submit`, chỉ lần đầu được tính); làm dở không tính là đã ôn, mở lại thì làm tiếp. Realtime của `hr_quiz_days` chỉ phát khi `completed_at` được ghi, không phát theo từng câu.
- Ca đêm qua 0 giờ: trước 6 giờ sáng, người có phân công hôm qua mà chưa có phân công hôm nay ⇒ tính cho ngày hôm qua.
- Không có câu nào ⇒ không tạo dòng ngày; bảng công để trống, không hiện "Chưa ôn" (C9).
- Báo cáo ôn gồm cả người chưa mở bài lần nào ("Chưa mở").

## Đánh giá kết quả ôn

- Một cửa đếm: RPC `hr_quiz_scores` (qua `quizStatsOf`), dùng cho báo cáo ôn, bảng điểm KPI và "Của tôi". Quy ra % và điểm: `quizScoreOf` (`utils/staffKpi.ts`).
- **Chuyên cần** = ngày đi làm có ôn / ngày đi làm. Ngày đi làm lấy từ chấm công, bỏ nghỉ phép, tính từ ngày kho có bài ôn đầu tiên; hôm nay chưa ôn thì chưa tính là thiếu. Không có chấm công ⇒ để trống, không phải 0%.
- **Độ thuộc** = ý đúng liên tiếp đủ `streak` lần / ý đã hỏi đủ `streak` lần (180 ngày gần nhất, chỉ quy định đang áp dụng). Dưới `min_facts` ý ⇒ để trống. Chuỗi đúng lưu trong `hr_quiz_days.answers[].streak` nên tính lại tháng cũ vẫn đúng số lúc đó.
- Mốc và điểm là cấu hình ở bộ luật KPI (`quiz.score`: KPI nhân viên → Cấu hình → Đánh giá kết quả ôn). Mặc định `count=false`: chỉ ghi nhận. Bật thì cộng `points` khi đạt cả hai mốc; không bao giờ trừ, để không ai phải chép đáp án. Muốn tính từ tháng nào thì tạo bộ luật hiệu lực từ tháng đó.

## Bảng công

`GET /api/hr/attendance/matrix` trả thêm `quiz = { days, applicable }`. Ngày có công + người thuộc `applicable` + không có dòng ôn hoàn thành ⇒ "Chưa ôn". Lỗi đọc phần ôn không làm hỏng bảng công (ghi `recordBackgroundFailure`). Chưa kho nào bật module ⇒ chỉ tốn một lời gọi.
