// BÀI HƯỚNG DẪN: Sản xuất (MES) — từ cài đặt danh mục tới vận hành một mẻ, báo cáo, truy xuất (19/11).
// Ảnh chụp trên Preview bằng tài khoản mang chức danh "Phó phòng QA" (không phải superadmin), dữ liệu Chế biến Ba Vì;
// mẻ mẫu B260003BD66 + bồn BD66 đã xoá sau khi chụp. Ảnh ở public/guide/mes/.
// Khi đổi giao diện MES: chụp lại ảnh liên quan + sửa chữ ở đây (tên nút trong bài phải khớp tên nút trên app).
import type { Guide, GuideImage } from '../types'

const d = (file: string, alt: string): GuideImage => ({ src: `/guide/mes/${file}.jpg`, alt })
const m = (file: string, alt: string): GuideImage => ({ src: `/guide/mes/${file}.jpg`, alt, phone: true })
// ảnh chụp khác khổ chuẩn 1280×800 thì khai kích thước thật (giữ chỗ đúng tỷ lệ khi ảnh chưa tải)
const dSize = (file: string, alt: string, w: number, h: number): GuideImage => ({ ...d(file, alt), w, h })

export const MES_GUIDE: Guide = {
  id: 'mes',
  title: 'Sản xuất (MES): cài đặt và vận hành mẻ',
  category: 'Sản xuất (MES)',
  module: 'production',
  updated: '19-11-2026',
  summary: 'Từ khai mã bán thành phẩm, bồn, định mức tới mở mẻ, duyệt, quét cấp nguyên liệu, phiếu theo dõi, in tem, đổ bồn, QA ở bồn, báo cáo NVL và truy xuất lô.',
  sections: [
    {
      id: 'bat-dau',
      title: 'Bắt đầu',
      intro: 'Một mẻ đi qua 9 bước, mỗi bước do một người có quyền làm. App luôn cho biết mẻ đang ở bước nào và đang chờ ai.',
      steps: [
        {
          title: 'Luồng của một mẻ',
          text: [
            '- **1. Trưởng ca duyệt** phiếu nguyên liệu của mẻ.',
            '- **2. QA duyệt** phiếu.',
            '- **3. Mở phiếu theo dõi**: bấm **Bắt đầu phiếu** — app ghi giờ bắt đầu của mẻ. Đủ hai duyệt và đã mở phiếu mới được cấp nguyên liệu. Phiếu ghi tiếp suốt quá trình (bấm từng ô, ô giờ tự lấy giờ hiện tại).',
            '- **4. Cấp nguyên liệu**: công nhân trộn quét tem từng bao / pallet nguyên liệu.',
            '- **5. In tem pallet của mẻ**: mỗi pallet nguyên liệu đã cấp dán một tem.',
            '- **6. Check trước khi đổ bồn trộn**: đứng ở bồn quét từng tem — đúng mẻ, đúng bồn mới đổ.',
            '- **7. Nạp BTP vào bồn**.',
            '- **8. QA ở bồn**: QA kết luận Đạt / Không đạt cho cả bồn.',
            '- **9. Đóng phiếu**: sau QA bồn, QA kiểm phiếu đã ghi đủ ô bắt buộc rồi bấm **Đóng phiếu** — mẻ xong.',
            'Phần cài đặt (mã bán thành phẩm, bồn, định mức, mẫu phiếu) chỉ làm một lần, sửa khi có thay đổi.',
          ],
        },
        {
          title: 'Đăng nhập, đổi mật khẩu, chọn kho',
          text: ['Người mới: đọc bài **1. Bắt đầu** trước (đăng nhập trên máy tính và điện thoại, đổi mật khẩu được cấp, chọn kho làm việc, cài app lên điện thoại).'],
        },
        {
          title: 'Menu Sản xuất (MES)',
          text: [
            'Nhóm menu **Sản xuất (MES)** gồm: Mẻ chế biến · Bồn · Báo cáo NVL · Định mức · Cài đặt MES.',
            'Trên điện thoại bấm ☰ ở góc trái trên để mở menu. Mỗi người chỉ thấy các mục mình có quyền.',
            'Ô **kho** ở thanh trên cùng (vd "Chế biến Ba Vì") chọn kho đang làm việc.',
          ],
          images: [d('03-menu-mes', 'Menu Sản xuất (MES) trên máy tính'), m('04-m-menu', 'Menu trên điện thoại')],
        },
      ],
    },
    {
      id: 'cai-dat',
      title: 'A. Cài đặt danh mục (làm một lần)',
      intro: 'Làm theo thứ tự: mã bán thành phẩm → Cài đặt MES → bồn → định mức.',
      steps: [
        {
          title: 'A1. Đánh dấu mã bán thành phẩm (BTP)',
          who: ['Quản lý danh mục'],
          text: [
            'Bán thành phẩm là dịch trộn từ nhiều nguyên liệu theo định mức, vào bồn chờ chiết rót. Chỉ mã đã đánh dấu mới chọn được khi Mở mẻ, khai Định mức, Hạn lưu bồn.',
            '- Vào **Cấu hình → Mã hàng**, gõ mã vào ô tìm, bấm vào dòng để mở chi tiết, bấm **Sửa** (chi tiết: bài "Mã hàng").',
            '- Tick **"Mã là BÁN THÀNH PHẨM (dịch trộn, vào bồn)"**. Base Unit phải là **L** hoặc **KG**.',
            '- Bấm **Lưu**.',
          ],
          images: [d('10-ma-hang-btp', 'Chi tiết mã BTP-SCCDLT: Loại mã = Bán thành phẩm'), d('11-ma-hang-form', 'Form sửa mã: ô tick Mã là bán thành phẩm')],
        },
        {
          title: 'A2. Cài đặt MES',
          who: ['Quản lý xưởng', 'QA'],
          text: [
            'Vào **Cài đặt MES**. Mỗi phần có một nhãn: **Dùng chung mọi kho** (xám) là sửa một lần, kho nào cũng đổi theo; **Riêng: tên kho** (xanh) là chỉ đổi kho đó.',
            '- Tab **Vận hành** và **Cặp tỷ lệ** mở ra là bản **chung mọi kho**: khai ở đây trước. Kho nào khác thì chọn kho ở ô lọc **Cấu hình** rồi khai riêng đúng ô cần khác; ô nào để **Theo chung (…)** thì tự đổi theo bản chung. Muốn bỏ khai riêng: chọn lại **Theo chung**.',
            '- **Mẫu phiếu theo dõi**, **Quy trình theo mã** và trang **Định mức** chỉ có bản dùng chung.',
            'Tab **Vận hành** có một nút **Lưu** ở góc phải, gồm:',
            '- **Đóng gói rút bán thành phẩm khỏi bồn**: bồn còn lô chờ QA thì *Cảnh báo* (vẫn cho rút, báo người đóng trang) hoặc *Chặn* (không rút được tới khi QA thả). Bồn có lô QA loại thì luôn chặn.',
            '- **Luồng làm việc của mẻ → Định mức**: *Có số lượng* (mặc định) — trưởng ca mở mẻ, phiếu có số lượng, hai bước duyệt, app tính đủ / thiếu / lệch. *QA nhập số* — công thức cho danh sách mã, QA lập mẻ và gõ số lượng từng mã (xem B2c). *Chỉ danh sách mã* — kho chạy **không định mức**: QA lập mẻ theo phiếu chế biến giấy (xem B2b). Đổi chế độ chỉ áp cho mẻ lập sau đó.',
            '- **Luồng làm việc của mẻ → Chặn theo từng bước**: bật thì chưa đủ hai duyệt hoặc chưa mở phiếu theo dõi thì chưa cấp được nguyên liệu; chưa nạp bồn được khi còn thiếu nguyên liệu, chưa quét đủ tem tại đúng bồn; phiếu chỉ đóng được sau QA bồn và khi đã ghi đủ ô bắt buộc.',
            '- Tab **Cặp tỷ lệ** (kho đặt *QA nhập số*): khai tỷ lệ "1 mã gốc → 0,9 mã đích" (hoặc chép thẳng công thức 1.000 → 900, app tự ra cùng tỷ lệ). Một mã gốc ra nhiều mã đích thì bấm **Thêm mã đích** trong cùng form. Lúc lập mẻ gõ số mã gốc, app gợi ý số mã đích theo tỷ lệ; người lập mẻ bấm thì mới dùng. **Áp cho** chọn *Mọi mã bán thành phẩm* hoặc *Riêng một mã*; khai càng cụ thể càng được ưu tiên: kho khai riêng thắng bản chung, riêng một mã thắng mọi mã. Sửa cặp tỷ lệ chỉ áp cho mẻ lập sau. Khai được khi có quyền **Khai định mức**.',
            '- **Bảo mật phiếu mẻ → Ẩn hẳn phiếu đã đóng sau**: số giờ (mặc định 12). Phiếu vừa đóng thì mã và số lượng nguyên liệu ẩn ngay; quá số giờ này cả phiếu biến mất với người không có quyền **Xem phiếu mẻ đã đóng**.',
            '- **Hạn lưu bồn theo mã bán thành phẩm**: số giờ BTP được nằm trong bồn; quá hạn bồn tô đỏ. Chỉ khai ở bản chung.',
            'Tab **Mẫu phiếu theo dõi**: sửa danh sách ô của từng phiếu (Phối trộn, Dịch thạch…), ô nào bắt buộc ghi trước khi đóng phiếu, ngưỡng tô đỏ. Bấm **Xem thử** để thấy đúng phiếu người ghi sẽ thấy.',
          ],
          images: [d('12-cai-dat-mes', 'Cài đặt MES — tab Vận hành, bản chung mọi kho; ô lọc Cấu hình để khai riêng cho một kho'), d('13-mau-phieu', 'Cài đặt MES — tab Mẫu phiếu theo dõi')],
        },
        {
          title: 'A3. Khai bồn',
          who: ['Quản lý xưởng'],
          text: [
            'Vào **Bồn** → **Thêm bồn**: chọn kho chế biến, nhập **Mã bồn** (vd BD70), tên, **Sức chứa**, **Đơn vị** (Lít hoặc Kg — phải trùng đơn vị gốc của mã BTP sẽ nạp vào; app chọn sẵn đơn vị của các bồn đang có) → **Lưu**.',
            'Bồn khác đơn vị với mã BTP vẫn hiện ở ô **Bồn** khi mở mẻ nhưng bị khoá ("bồn L ≠ mã KG"); dòng dưới ô Bồn ghi rõ bồn nào không dùng được. Khai nhầm đơn vị thì sửa bồn (khi bồn trống).',
            'Trang Bồn hiện **sơ đồ 2D**: lăn chuột / chụm hai ngón để phóng to thu nhỏ, kéo để di chuyển, nút ⤢ để xem vừa màn. Nút ✥ (Sắp xếp) cho kéo thả bồn đúng vị trí thực tế trong xưởng.',
            'Tab **Quy trình bồn** (cạnh tab Bồn) khai đường đi của dịch qua các loại bồn và máy UHT, dùng chung mọi kho. Khai xong thì gắn cho từng mã ở **Cài đặt MES → Quy trình theo mã**.',
            'Màu thân bồn: xanh dương = chờ QA bồn · xanh lá = QA đạt · đỏ = QA loại / quá hạn lưu · gạch chéo = mẻ đã đặt bồn mà chưa nạp.',
          ],
          images: [d('14-bon-so-do', 'Trang Bồn — tab Bồn (sơ đồ 2D) và tab Quy trình bồn'), d('14b-quy-trinh-bon', 'Tab Quy trình bồn: quy trình đã lưu, loại bồn'), d('15-khai-bon', 'Form Khai bồn')],
        },
        {
          title: 'A4. Định mức (công thức) của mã BTP',
          who: ['QA', 'Quản lý xưởng'],
          text: [
            'Chỉ người có quyền **Xem công thức** (QA, người khai định mức) thấy trang Định mức và số lượng trong công thức; người khác khi mở mẻ chỉ thấy tên công thức và danh sách mã.',
            'Trang **Định mức** liệt kê mỗi dòng một mã BTP (mã dịch ngay dưới mã cha); bấm dòng để mở các công thức của mã. Chip **Chưa có công thức** lọc ra mã chưa khai — mã chưa có công thức đang dùng thì chưa mở mẻ được. Bấm **Thêm công thức** trên dòng của mã (hoặc nút trên cùng). Một mã BTP có thể có nhiều công thức (vd "Chuẩn", "Mùa hè"), đúng một công thức **Mặc định** — form Mở mẻ chọn sẵn công thức này.',
            '- **Cỡ mẻ chuẩn**: số lượng BTP của một mẻ chuẩn (vd 6.000 KG). Mẻ có kế hoạch khác thì app tự nhân theo tỷ lệ.',
            '- Bảng nguyên liệu: mã, **Số lượng** cho một mẻ cỡ chuẩn (theo đơn vị gốc của mã), cột **± %** = mức lệch cho phép (cấp ngoài mức này dòng tô đỏ, vẫn cho cấp; để trống = không kiểm).',
            '- Muốn làm công thức gần giống: mở công thức cũ → **Chép thành công thức mới** → sửa vài dòng → Lưu.',
            '- Kho chạy **không định mức**: tắt **Có số lượng** — công thức chỉ là danh sách mã nguyên liệu (không cỡ mẻ, không số lượng). Kho có định mức không mở mẻ được bằng công thức chỉ mã.',
          ],
          images: [d('16-dinh-muc', 'Danh sách định mức'), d('17-cong-thuc', 'Form công thức: cỡ mẻ chuẩn, nguyên liệu, ± %')],
        },
        {
          title: 'A5. Nạp định mức từ Excel',
          who: ['QA', 'Quản lý xưởng'],
          text: [
            'Trang **Định mức** → **Nạp Excel** (chỉ trên máy tính) → **Tải mẫu**. Sheet "Hướng dẫn" trong file mẫu giải thích từng cột và có ví dụ.',
            '- **Mỗi dòng một nguyên liệu.** Các dòng cùng Mã BTP + Tên công thức gộp thành một công thức. Cỡ mẻ chuẩn ghi ở dòng đầu là đủ.',
            '- File mẫu có sẵn **danh sách mã**: cột Mã BTP và Mã NVL chỉ nhận mã có trong Mã hàng (gõ mã sai là Excel chặn); cột Tên và ĐVT tự hiện theo mã. Dán bằng Ctrl+V thì Excel không chặn: cột Tên hiện "⚠ Không có mã này" là mã sai.',
            '- Công thức **đã có** (cùng mã + tên) sẽ được **thay toàn bộ** danh sách nguyên liệu; chưa có thì thêm mới.',
            '- Chọn file → app **kiểm trước** và hiện lỗi theo **số dòng Excel** (vd "Dòng 4 — ĐVT L khác đơn vị gốc KG"). Sửa file rồi chọn lại.',
            '- File còn một lỗi thì **không ghi gì**. Hết lỗi thì bấm **Xác nhận nhập**.',
          ],
          images: [d('18-nap-excel', 'Hộp Nạp định mức từ Excel'), d('18b-kiem-file', 'Kiểm file: lỗi báo theo số dòng, chưa ghi gì')],
          note: 'Số lượng luôn theo đơn vị gốc của mã nguyên liệu (cột ĐVT tự điền theo mã). Ghi tay sai đơn vị là báo lỗi, tránh nhầm kg với g.',
        },
      ],
    },
    {
      id: 'van-hanh',
      title: 'B. Vận hành một mẻ',
      intro: 'Ví dụ trong ảnh: mẻ B260003BD66 — SC CĐ Long Thành, công thức Chuẩn (SMP-MH), kế hoạch 3.000 kg, chu kỳ 26, bồn BD66.',
      steps: [
        {
          title: 'B1. Danh sách mẻ',
          text: [
            'Trang **Mẻ chế biến**: mỗi dòng một mẻ. Cột **Tình trạng** cho biết mẻ đang ở bước nào: Chờ duyệt (xám) · Chờ QA duyệt (tím) · đang làm, ghi đúng bước đang tới (cam) · Chờ QA bồn (xanh dương) · QA đạt (xanh lá) · QA loại (đỏ).',
            'Dải số xanh ở trên đếm mẻ theo tình trạng. Bấm 🔖 cạnh mã lô để ghim mẻ thành tab "Đang làm" — làm nhiều mẻ cùng lúc thì bấm tab để chuyển.',
          ],
          images: [d('19-ds-me-tinh-trang', 'Danh sách mẻ với tình trạng từng mẻ')],
        },
        {
          title: 'B2. Mở mẻ',
          who: ['Trưởng ca'],
          text: [
            'Bấm **Mở mẻ**, điền:',
            '- **Mã bán thành phẩm** (gõ mã hoặc tên dịch để tìm) → **Công thức** (chọn sẵn công thức mặc định).',
            '- **Chu kỳ** · **Số mẻ** (app gợi ý số kế tiếp) · **Bồn** (danh sách ghi chỗ trống của từng bồn).',
            '- **Tháng SX**: lấy sẵn theo ngày sản xuất, chọn lại được. Chu kỳ và số mẻ đếm lại mỗi tháng — sang tháng mới dùng lại chu kỳ cũ thì số mẻ về 1, mã lô được trùng mã lô tháng trước.',
            '- **Lượng kế hoạch**, **Ngày sản xuất**, **Ca*** (bắt buộc — báo cáo NVL chia lệch định mức theo ca), máy trộn (tuỳ chọn), phiếu theo dõi bổ sung nếu có.',
            '**Mã lô tự ghép**, không gõ tay: chữ nhà máy + chu kỳ + số mẻ 4 số + mã bồn (vd **B260003BD66**). Bấm **Mở mẻ** — app vào thẳng trang của mẻ.',
          ],
          images: [d('20-ds-me', 'Nút Mở mẻ'), d('21-form-mo-me', 'Form Mở mẻ — mã lô tự ghép')],
          note: 'Kế hoạch vượt chỗ trống của bồn, hoặc bồn đang chứa mã BTP khác, app báo đỏ ngay tại ô.',
        },
        {
          title: 'B2b. Lập mẻ ở kho không định mức',
          who: ['QA'],
          text: [
            'Kho đặt **Định mức: Chỉ danh sách mã** (Cài đặt MES) thì trưởng ca ghi phiếu chế biến trên giấy (có số lượng), **QA lập mẻ** trong app. Không có hai bước duyệt — QA lập là đã duyệt.',
            '- Bấm **Lập mẻ**: chọn mã BTP + công thức, điền chu kỳ · số mẻ · bồn · ca và **Lượng mẻ** theo phiếu (vd 8.000 KG).',
            '- Ô **Danh sách nguyên liệu theo phiếu chế biến** hiện sẵn các mã của công thức: đối chiếu từng mã với phiếu giấy, bỏ / thêm cho khớp. Không có số lượng.',
            '- Lúc cấp: quét tem **mã không có trong danh sách** thì app chặn (sai mã). Phiếu giấy có mã đó thì QA vào **⋮ → Sửa danh sách NVL** thêm mã rồi quét lại. Lượng cấp người cấp tự nhập — app không điền sẵn, không báo đủ / thiếu: **đối chiếu số đã cấp với phiếu giấy**.',
            '- Nạp BTP vào bồn bị chặn khi còn mã trong danh sách **chưa cấp lần nào** (mẻ không dùng mã đó thì bỏ khỏi danh sách). Mã đã cấp không bỏ khỏi danh sách được.',
            '- Báo cáo NVL: mẻ không định mức chỉ có **thực cấp**; các cột định mức / lệch hiện "—" và không vào số "mẻ đạt".',
          ],
          note: 'Một tháng sau chuyển sang có định mức: điền số lượng cho các công thức ở Định mức (Cài đặt MES báo còn bao nhiêu công thức chỉ mã), rồi đổi công tắc. Mẻ đang chạy đi hết theo chế độ cũ.',
        },
        {
          title: 'B2c. Lập mẻ ở kho QA nhập số',
          who: ['QA'],
          text: [
            'Kho đặt **Định mức: QA nhập số** (Cài đặt MES): QA lập mẻ trong app và gõ luôn số lượng phải cấp. Không có hai bước duyệt.',
            '- Bấm **Lập mẻ**: chọn mã BTP + công thức, điền ca · chu kỳ · bồn · lượng mẻ. Bảng **Nguyên liệu + số lượng phải cấp** hiện sẵn các mã, ô số để trống — gõ số cho từng mã. Còn mã chưa có số thì chưa lưu được.',
            '- Mã có khai **Cặp tỷ lệ** (Cài đặt MES): ô số vẫn để trống, app gợi ý số ngay cạnh. Gõ mã gốc 2.000 thì mã đích gợi ý 1.800; bấm **Số tỷ lệ** để dùng số đó, không dùng thì tự gõ số bạn muốn. Đã bấm **Số tỷ lệ** mà sửa lại mã gốc thì số đổi theo; số tự gõ thì app giữ nguyên.',
            '- Ở trang mẻ, mã nào đang khác tỷ lệ thì số ở cột **Cần** có dấu **≠** nền vàng, kèm nút **Số tỷ lệ** ngay trên dòng. Bấm nút, xem số cũ → số mới, bấm **Đổi** là phiếu sửa luôn. Nhiều mã lệch thì bấm **Lấy hết số tỷ lệ** ở tiêu đề bảng để đổi một lượt. Mã đã cấp nhiều hơn số tỷ lệ thì app giữ nguyên và nói lý do. Mã có trong cặp tỷ lệ mà phiếu chưa có là dòng mờ cuối bảng, bấm **Thêm** để đưa vào phiếu. Nút **… mã lệch tỷ lệ** cạnh tiêu đề bảng để chỉ xem các mã đó. App chỉ nhắc, vẫn lưu được.',
            '- Số QA gõ là số **phải cấp đúng**: người cấp quét vượt là app chặn ngay; cấp chưa đủ thì chưa nạp bồn được.',
            '- Cần đổi số: QA vào **⋮ → Sửa số lượng NVL**, ghi lý do. Không giảm thấp hơn phần đã cấp.',
          ],
        },
        {
          title: 'B3. Trang của mẻ',
          text: [
            'Đầu trang: mã lô, tình trạng, thông tin mẻ và **dải 8 bước** — bước xanh đã xong, bước đậm là bước đang tới: **bấm vào bước đậm là làm luôn** (giống nút chính ở góc phải). Bước chờ người khác hiện "Chờ …" và không bấm được.',
            '**Nút chính ở góc phải là việc tiếp theo** của mẻ (Duyệt phiếu → QA duyệt → Quét cấp NVL → …). Việc quản trị (Sửa mẻ, Sửa định mức, Bỏ duyệt, Mở mẻ giống, Huỷ mẻ) nằm trong nút **⋮**. Trên **điện thoại** chỉ nút của bước đang tới nằm ngoài, các nút khác (Bắt đầu phiếu, In tem…) nằm trong **⋮** để bảng có nhiều chỗ hơn.',
            'Bảng **Nguyên liệu của mẻ**: Cần · Đã cấp · Thiếu · Tồn kho của từng nguyên liệu (tính từ định mức × kế hoạch). Nguyên liệu tính theo kg có quy cách bao (vd đường 1 bao = 20 kg) thì dưới mỗi số có dòng nhỏ **số bao** ("2 bao + 5 kg") để đối chiếu với định mức.',
          ],
          images: [d('22-trang-me', 'Trang mẻ vừa mở: chờ trưởng ca duyệt')],
        },
        {
          title: 'B4. Sửa định mức của riêng mẻ (khi cần)',
          who: ['Trưởng ca', 'QA'],
          text: [
            'Bấm **⋮ → Sửa định mức**: sửa số lượng, thêm nguyên liệu, bỏ dòng (✕), đổi mã (⇄). Phải ghi **Lý do sửa**. Định mức gốc vẫn được giữ để đối chiếu.',
            'Ví dụ: bỏ dòng BTP sữa nền vì rút thẳng từ bồn. Dòng bỏ vẫn hiện trên bảng, gạch ngang, ghi "Đã bỏ".',
            'Chỉ áp cho mẻ này, không đổi công thức.',
          ],
          images: [d('23-menu-quan-tri', 'Nút ⋮ → Sửa định mức'), d('25-sua-dinh-muc-ly-do', 'Bỏ một dòng và ghi lý do')],
          note: 'Sửa định mức phải làm TRƯỚC khi QA duyệt. QA đã duyệt thì phải "Bỏ duyệt QA" (trong ⋮) mới sửa được.',
        },
        {
          title: 'B5. Hai bước duyệt',
          who: ['Trưởng ca', 'QA'],
          text: [
            '- Trưởng ca bấm **Duyệt phiếu** (duyệt 1).',
            '- QA bấm **QA duyệt** (duyệt 2). Duyệt xong phiếu khoá, mẻ chuyển sang bước **Cấp nguyên liệu**; nút chính đổi thành **Quét cấp NVL**.',
            'Muốn sửa lại: QA **Bỏ duyệt QA**, trưởng ca **Bỏ duyệt** (trong ⋮).',
          ],
          images: [d('26-duyet-truong-ca', 'Trưởng ca bấm Duyệt phiếu'), d('27-qa-duyet', 'QA bấm QA duyệt'), d('28-da-duyet', 'Đủ hai duyệt: nút chính là Quét cấp NVL')],
        },
        {
          title: 'B6. Quét cấp nguyên liệu (điện thoại / súng PDA)',
          who: ['Công nhân trộn'],
          text: [
            'Mở mẻ trên điện thoại → **Quét cấp NVL** (hoặc nút **Cấp** ở từng dòng).',
            '- Bắn súng PDA, bấm biểu tượng quét để dùng camera, hoặc gõ mã tem rồi Enter.',
            '- App hiện tem: mã, nguyên liệu, NSX · HSD · ngày nhập · vị trí · %Date, **đúng thứ tự FIFO hay không**, trên tem còn bao nhiêu, mẻ còn thiếu bao nhiêu.',
            '- **Lượng cấp** điền sẵn phần mẻ còn thiếu (không vượt lượng trên tem). Sửa nếu cấp ít hơn, hoặc bấm **Lấy hết**.',
            '- Bấm **Xác nhận cấp**. Form để mở để quét tem tiếp; xong bấm **Xong**.',
            '**Lấy ở đâu** (cuối form, bấm để mở): danh sách tem / lô gom theo date, đúng thứ tự luân chuyển — lấy hàng theo thứ tự này.',
            'Hàng không có tem QR (tồn gộp): chuyển sang tab **Không có tem** → chọn lô → nhập lượng.',
          ],
          images: [m('30-m-trang-me', 'Trang mẻ trên điện thoại: nút Quét cấp NVL'), m('32-m-tem-da-quet', 'Đã quét tem: kiểm thông tin, lượng cấp, Xác nhận cấp')],
          note: 'Tem QA đang giữ hoặc tem ở kho khác (chưa chuyển sang kho chế biến) không cấp được — app báo rõ lý do.',
        },
        {
          title: 'B7. Nguyên liệu hết hạn — QA duyệt',
          who: ['Công nhân trộn', 'QA'],
          text: [
            'Quét phải tem đã quá HSD, app báo **Hết hạn** và khoá nút cấp. Bấm **Gửi QA duyệt**.',
            'QA mở trang mẻ, khung đỏ **"NVL hết hạn — QA duyệt cho mẻ này"**: ghi căn cứ, bấm **Duyệt cho dùng** hoặc **Từ chối** (QA cũng duyệt được ngay trong form cấp).',
            'Duyệt rồi thì quét lại tem đó để cấp. Duyệt chỉ có hiệu lực cho đúng mẻ này.',
          ],
          images: [m('35-m-tem-het-han', 'Tem hết hạn: nút Gửi QA duyệt'), d('37-qa-tu-choi', 'QA duyệt / từ chối trên trang mẻ')],
        },
        {
          title: 'B8. Kiểm tra nguyên liệu đã cấp',
          text: [
            'Đủ mọi nguyên liệu thì ô **NVL đã đủ** = 10/10, cột Tình trạng ghi **Đủ**.',
            'Bấm **Xem tem đã cấp** (điện thoại: **Tem**) để mở mọi dòng: mỗi tem đã cấp một dòng (lượng, %Date, NSX, HSD). Bấm **Thu gọn** để đóng.',
            'Bấm **Mở rộng** (cạnh nút xem tem) để xem **toàn cảnh mẻ**: thông số cơ bản của mẻ, rồi mỗi mã một dòng với số đã cấp (kèm số bao) và tổng — dùng để so với phiếu chế biến cầm trên tay.',
            'Cấp nhầm: dòng cấp có nút huỷ (cần quyền huỷ dòng cấp, bắt buộc ghi lý do) — hàng trả về đúng tem. Mẻ đã nạp bồn thì sổ nguyên liệu khoá.',
            'Phần đã đổ vào mẻ / hỏng, **không dùng lại được**: nhập ở ô **Chặn** khi huỷ. Phần chặn vẫn nằm trong tồn sổ nhưng không cấp / xuất được, chờ người có quyền Điều chỉnh tồn xoá.',
            '**Mẻ hỏng trước khi nạp bồn**: ⋮ → **Huỷ mẻ** → mỗi dòng NVL đã cấp một ô Chặn (mặc định hoàn hết; có nút Chặn hết), ghi lý do → Huỷ mẻ.',
          ],
          images: [d('34-da-cap-du', 'Đã cấp đủ: mở xem tem đã cấp')],
        },
        {
          title: 'B9. Phiếu theo dõi (phối trộn…)',
          who: ['Công nhân trộn', 'QA'],
          text: [
            'Bấm **Bắt đầu phiếu** NGAY SAU hai bước duyệt, trước khi cấp nguyên liệu: app tạo phiếu, điền sẵn số lượng mẻ và ghi **giờ bắt đầu**. Chưa bắt đầu phiếu thì nút **Quét cấp NVL** khoá (kho chặn theo bước).',
            '- Mỗi ô là một nút: **ô giờ** bấm là ghi giờ hiện tại; ô khác bấm để hiện khung nhập → gõ → **Lưu**. Ghi tới đâu lưu tới đó, không có nút "Lưu phiếu".',
            '- Số vượt ngưỡng tiêu chuẩn tô đỏ nhưng vẫn lưu — phiếu ghi đúng thực tế.',
            '- Cần thêm lần / thêm ô cho riêng mẻ này: **+ Thêm ô cho mẻ này**.',
            '- Phiếu ghi được suốt quá trình, kể cả sau khi nạp bồn.',
            '**Đóng phiếu** là bước cuối của mẻ: sau khi QA kết luận ở bồn, mẻ hiện **Chờ đóng phiếu** — QA bấm **Đóng phiếu** trên trang mẻ (hoặc trong phiếu). Còn ô bắt buộc chưa ghi thì chưa đóng được. Đóng xong phiếu khoá; **Mở lại phiếu** mới sửa được.',
          ],
          images: [m('41-m-phieu', 'Phiếu phối trộn vừa bắt đầu'), m('42-m-nhap-o', 'Bấm ô để nhập'), m('43-m-phieu-da-ghi', 'Phiếu đã ghi')],
        },
        {
          title: 'B10. In tem pallet của mẻ',
          who: ['QA'],
          text: [
            'Bấm **In tem pallet** → nhập **mẻ để trên mấy pallet** → **In tem**. Mỗi pallet nguyên liệu đã cấp dán một tem (1/3, 2/3, 3/3).',
            'Tem khổ 1/4 A4: QR, mã lô, BTP, ngày SX, ô lớn Chu kỳ · Mẻ · Bồn · Pallet.',
            'Đổi số pallet = bộ tem mới, tem cũ hết hiệu lực. In lại cùng số pallet thì tem cũ vẫn dùng được.',
          ],
          images: [d('47-tem-da-in', 'Bộ tem đang hiệu lực'), dSize('48-mau-tem', 'Mẫu tem khi in', 795, 562)],
        },
        {
          title: 'B11. Check trước khi đổ bồn trộn (điện thoại / súng PDA)',
          who: ['Công nhân đổ bồn'],
          text: [
            'Mang pallet tới **đúng bồn của mẻ** (vd BD66). Trên trang mẻ bấm **Check trước khi đổ bồn trộn** — hoặc ở trang Bồn bấm **Check** trên thẻ bồn.',
            '- **Chỉ quét**, không gõ: bắn súng vào từng tem pallet, hoặc bấm **Camera**.',
            '- Tem đúng mẻ, đúng bồn: ô tem chuyển xanh ✓. Tem của mẻ khác / bồn khác / tem cũ: báo đỏ, nói đúng bồn phải đổ.',
            '- Quét đủ n/n tem thì hiện ô **Lượng nạp** và mở khoá nút **Nạp BTP vào bồn**.',
          ],
          images: [m('50-m-nut-check-bon', 'Nút Check trước khi đổ bồn trộn'), m('52-m-quet-tem-1', 'Đã quét 1/3 tem'), m('53-m-quet-du', 'Đủ 3/3 tem: nạp vào bồn')],
        },
        {
          title: 'B12. Nạp BTP vào bồn',
          who: ['Công nhân đổ bồn'],
          text: [
            'Kiểm **Lượng nạp** (điền sẵn = kế hoạch − đã nạp) → **Nạp BTP vào bồn**. Mẻ chuyển sang **Chờ QA bồn**.',
            'Nút bị khoá thì mở ⋮ để xem lý do còn thiếu (chưa đủ duyệt, nguyên liệu thiếu, chưa in tem, chưa quét đủ tem). Phiếu theo dõi không chặn nạp bồn — phiếu đóng sau QA bồn.',
            'Đã nạp thì không đổi bồn của mẻ được nữa; muốn đưa sang bồn khác dùng **Chuyển** ở trang Bồn.',
          ],
          images: [m('54-m-nap-bon', 'Nạp BTP vào bồn'), d('55-me-cho-qa-bon', 'Mẻ đã nạp: chờ QA bồn, nút Tới bồn')],
        },
        {
          title: 'B13. QA kết luận ở bồn',
          who: ['QA'],
          text: [
            'Trang **Bồn** → bấm **QA bồn** trên thẻ bồn (hoặc **Tới bồn** từ trang mẻ).',
            '- Ghi chú (bắt buộc khi Không đạt) → bấm **Đạt**, **Không đạt** hoặc **Chờ QA**. Bấm là ghi ngay.',
            '- Kết luận áp cho **mọi mẻ đang có trong bồn**. Nạp thêm mẻ mới thì bồn về "Chờ QA".',
            'Bồn QA đạt hiện xanh lá; đóng gói rút BTP từ bồn ở Sổ đóng gói.',
            'Mẻ QA đạt mà phiếu theo dõi chưa đóng hiện **Chờ đóng phiếu** (màu hồng) — QA mở trang mẻ, bấm **Đóng phiếu** (xem B9).',
          ],
          images: [d('58-nut-qa-bon', 'Nút QA bồn trên thẻ bồn'), d('59-qa-bon-form', 'QA bồn: ghi chú rồi bấm Đạt'), d('60-bon-qa-dat', 'Bồn QA đạt')],
        },
      ],
    },
    {
      id: 'bao-cao',
      title: 'C. Báo cáo và truy xuất',
      steps: [
        {
          title: 'C1. Báo cáo NVL theo chu kỳ',
          text: [
            'Vào **Báo cáo NVL**. Tab **Tổng quan** (mở sẵn) là dashboard theo lịch: chọn kỳ **1 ngày · 7 ngày** (tuần Thứ Hai → Chủ nhật) **· 1 tháng · 3 tháng** (tháng trước · tháng chọn · tháng sau) **· 1 năm** (12 tháng) **· 3 năm** (năm trước · năm chọn · năm sau) **· Tự chọn**, rồi chọn **mốc** (ngày / tháng / năm) ngay bên cạnh, ‹ › để lùi tiến một kỳ. Có thẻ số (so với kỳ liền trước cùng kiểu), xu hướng lệch, bản đồ nhiệt theo ca, NVL gây lệch nhiều nhất, biểu đồ kiểm soát từng mẻ. **Bấm vào bất kỳ con số / ô / cột nào** để xem dữ liệu đứng sau; bấm một năm / tháng / ngày trên xu hướng để đi sâu một bậc.',
            'Mục tiêu (lệch cho phép ± %, % mẻ đạt) đặt ở **Cài đặt MES → Mục tiêu Báo cáo NVL**.',
            'Số định mức và lệch (KG, %) chỉ hiện với người có quyền **Xem công thức**; người khác thấy thực cấp và các số đếm. Mỗi lần mở công thức hoặc xuất báo cáo có số định mức đều được ghi vào **Nhật ký** (Quản lý người dùng → Nhật ký).',
            'Tab **Theo chu kỳ** → chọn chu kỳ: báo cáo cuối của một chu kỳ. Báo cáo chạy trực tiếp, tự cập nhật.',
            'Mọi con số so với **định mức gốc** (công thức × kế hoạch), không phải phiếu đã sửa. Lệch tách hai phần: **Sửa phiếu** (trưởng ca sửa định mức của mẻ, có lý do) và **Cấp lệch** (cấp khác phiếu). Chỉ dòng đã cấp xong mới có số lệch.',
            '- **Lệch ca · mẻ**: biểu đồ lệch của từng mẻ trong chu kỳ xếp theo ca (đỏ = có nguyên liệu lệch), danh sách **NVL lệch nhiều nhất**, bảng **Theo ca · mẻ** (định mức, thực cấp, lệch theo KG và số NVL lệch). Bấm một mẻ để xem từng nguyên liệu và lý do sửa.',
            '- **NVL × ca**: mỗi nguyên liệu một dòng — định mức, phiếu, thực cấp, lệch của cả chu kỳ, mỗi ca một cột, cột **Mẻ lệch**. Bấm dòng nguyên liệu ▸ để xem từng mẻ xếp dọc; bấm một mẻ để mở mẻ đó.',
            '- **Ca · Mẻ**: từng mẻ thuộc ca nào, đã nạp bồn chưa. **Nhân sự**: mỗi người đã làm bao nhiêu việc trong chu kỳ.',
            'Ca là ca của một ngày: chu kỳ kéo qua nhiều ngày thì ghi "Ca 1 · 17/11", "Ca 1 · 18/11".',
            '**Xuất Excel** = báo cáo cuối chu kỳ: Lệch theo ca · mẻ / NVL theo ca / NVL từng mẻ / Ca – Mẻ / Nhân sự / Tiêu hao NVL (thô).',
          ],
          images: [d('70b-dashboard', 'Tổng quan — chọn kỳ xem, thẻ số, xu hướng lệch, lệch đến từ đâu'), d('70c-bam-xem-du-lieu', 'Bấm một con số ⇒ bảng dữ liệu đứng sau; bấm một dòng để mở mẻ'), d('70a-tong-quan', 'Theo chu kỳ → Lệch ca · mẻ, một mẻ mở từng nguyên liệu'), d('70-bao-cao-chu-ky', 'NVL × ca, một dòng mở ▸ từng mẻ'), d('72-bao-cao-nhan-su', 'Tab Nhân sự')],
        },
        {
          title: 'C2. Dữ liệu thô tiêu hao NVL (cho SAP)',
          text: [
            'Tab **Dữ liệu thô**: mỗi dòng **một lần cấp** (+ số lượng) hoặc **một lần huỷ cấp** (− số lượng, ghi ngày huỷ), đủ cột Plant / SLoc / mã NVL / lô / mẻ / người làm.',
            'Lọc theo ngày phát sinh, tìm theo mã NVL / mã lô / tem. **Xuất Excel** để làm việc với SAP.',
          ],
          images: [d('73-du-lieu-tho', 'Dữ liệu thô tiêu hao NVL')],
        },
        {
          title: 'C3. Đếm tồn theo ca',
          who: ['Trưởng ca'],
          text: [
            'Tab **Đếm tồn theo ca** → **Mở ca** (ngày, ca). Mỗi kho chỉ một ca đang mở.',
            '- Bảng tự tính: Tồn đầu (số đếm ca trước) · Nhập · Dùng theo từng mẻ · Tồn cuối sổ sách.',
            '- Cuối ca nhập **Tồn cuối thực tế** vào ô "đếm" → **Lưu số đếm** (lưu nháp lúc nào cũng được).',
            '- **Chốt ca**: chụp mọi con số, không sửa được nữa. Ca sau lấy số đếm ca này làm tồn đầu.',
            '- Huỷ cấp một lần cấp của ca **đã chốt** ⇒ lượng hoàn hiện ở cột **Hoàn từ ca trước** của ca đang mở. Muốn chặn hẳn (NVL thường đã dùng / mất): bật **Chặn huỷ cấp của ca đã chốt** ở Cài đặt MES.',
            '- Tồn cuối sổ sách **gồm phần đang chặn** (NVL hoàn về khi huỷ cấp nhưng không tái dùng được).',
            '- Ca đã chốt mới nhất có mã đếm thiếu: người có quyền **Điều chỉnh tồn** bấm **Điều chỉnh tồn theo số đếm** → xem trước từng lô chặn sẽ xoá → xác nhận. Phần thiếu không có lô chặn, hoặc đếm thừa: điều chỉnh từng lô ở Tồn kho.',
          ],
          images: [d('75-mo-ca', 'Mở báo cáo ca'), d('75b-bao-cao-ca', 'Báo cáo ca đang mở: nhập số đếm')],
        },
        {
          title: 'C3b. Chênh lệch tồn (kiểm kê đối chiếu SAP)',
          text: [
            'Tab **Chênh lệch tồn**, chọn kỳ. **Theo mã**: tồn sổ · đang chặn · trong kỳ: chặn / bỏ chặn / xoá hàng chặn / điều chỉnh khác · **Chênh lệch so SAP**. Bấm một mã để xem từng lần.',
            '**Đang chặn**: từng lô chặn chưa điều chỉnh — người có quyền Điều chỉnh tồn bấm **Xoá khỏi tồn** hoặc **Bỏ chặn** (dùng lại được).',
            '**Xuất Excel** khi kiểm kê để kế toán đối chiếu với SAP.',
          ],
        },
        {
          title: 'C4. Truy xuất lô sản xuất',
          text: [
            'Vào **Báo cáo → Truy xuất lô** → nút **Sản xuất**. Tra theo **Tem thành phẩm**, **Tem nguyên liệu** hoặc **Mã lô bán thành phẩm**.',
            'Kết quả: mẻ, QA, mọi tem nguyên liệu đã vào mẻ (NSX, nhà cung cấp, lượng), bồn và các trang Sổ đóng gói đã rút BTP. Bấm tem thành phẩm để truy tiếp tới khách / xe.',
          ],
          images: [d('76-truy-xuat', 'Trang Truy xuất lô — nút Sản xuất'), d('77-gia-pha-san-xuat', 'Gia phả của mẻ B260003BD66')],
        },
      ],
    },
    {
      id: 'hoi-dap',
      title: 'D. Lỗi hay gặp',
      steps: [
        {
          title: '"Phiếu chưa đủ hai bước duyệt — chưa cấp nguyên liệu được"',
          text: ['Kho đang bật "Chặn theo từng bước". Nhờ trưởng ca bấm **Duyệt phiếu**, rồi QA bấm **QA duyệt**.'],
        },
        {
          title: '"Tem đang ở kho …, không ở kho của mẻ"',
          text: ['Pallet chưa chuyển sang kho chế biến. Chuyển hàng sang kho chế biến trước (phiếu chuyển kho / nhập kho), rồi quét lại.'],
        },
        {
          title: 'Quét tem bị báo "sai thứ tự FIFO"',
          text: ['Có tem nhập kho sớm hơn phải lấy trước. Mở **Lấy ở đâu** trong form cấp để biết tem / vị trí đúng.'],
        },
        {
          title: 'Nút "Nạp BTP vào bồn" bị khoá',
          text: ['Mở **⋮** trên trang mẻ, nút khoá ghi rõ còn thiếu gì: duyệt, nguyên liệu dưới mức lệch, chưa in tem, chưa quét đủ tem tại đúng bồn.'],
        },
        {
          title: '"Mã … không có trong danh sách NVL của mẻ"',
          text: ['Mẻ không định mức chỉ nhận mã có trong danh sách. Kiểm lại tem (sai mã?). Phiếu chế biến có mã đó thì QA vào **⋮ → Sửa danh sách NVL** thêm mã rồi quét lại.'],
        },
        {
          title: 'Nút "Quét cấp NVL" bị khoá',
          text: ['Đủ hai duyệt mà chưa bấm **Bắt đầu phiếu** thì chưa cấp được — app cần giờ bắt đầu của mẻ. Người có quyền ghi phiếu bấm **Bắt đầu phiếu** trên trang mẻ.'],
        },
        {
          title: 'Muốn đổi bồn của mẻ',
          text: ['Chưa nạp: bấm **Gắn bồn** ở đầu trang mẻ — một form cho bồn của mọi chặng (Trộn, Đệm, Asep…). Form vẽ theo quy trình từ trên xuống, chọn bồn ngay trong từng ô; mẻ có mẻ dịch thì cột bên phải là bồn của mẻ dịch. Đổi bồn đầu tiên của chặng Trộn thì mã lô đổi theo, phải in lại tem. Đã nạp: dùng **Chuyển** ở trang Bồn. Nạp nhầm mà dịch còn nguyên, QA bồn chưa kết luận: **⋮ → Huỷ nạp bồn** (ghi lý do) — mẻ quay về bước trước, quét lại tem rồi nạp lại.'],
        },
        {
          title: 'App tự về trang đăng nhập, báo "Mật khẩu tài khoản đã được đổi"',
          text: ['Mật khẩu tài khoản vừa được đổi (bởi quản trị hoặc chính bạn trên máy khác). Đăng nhập lại bằng mật khẩu mới.'],
        },
      ],
    },
  ],
}
