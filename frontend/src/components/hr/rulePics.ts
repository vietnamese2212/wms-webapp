// KHO CLIP MINH HỌA QUY ĐỊNH — mỗi mã có một clip 3D ngắn ở frontend/public/rule-clips/<mã>-<bản>.mp4 (960×720, bản 1 là 800×600, 4–5 giây, không tiếng, dưới 1,2 MB) và ảnh bìa
// ở frontend/public/rule-pics/<mã>-<bản>.jpg (dưới 200 KB) = khung cuối của clip. Mỗi dòng của ý chọn một mã
// (hr_rule_questions.data.pics). Hình KHÔNG ghi con số của quy định, trừ số đếm được trong hình (3 gù, 6 nan, 10 lớp).
// Thêm mã: thêm hai tệp + một dòng ở đây (chỉ có ảnh thì khai thêm vào STILL). Dựng lại: tăng số bản trong VERSIONS (ảnh) / CLIP_VERSIONS (clip), đặt tên tệp mới (trình duyệt giữ tệp một năm).
const GROUPS_RAW: [string, Record<string, string>][] = [
  ['Pallet', {
    pallet_tot: 'Pallet tốt', rfi: 'Pallet dùng ngay (RFI): chỉ sứt nhẹ', tbr: 'Pallet cần sửa (TBR): nứt, vỡ một phần', tbr_gu: 'Pallet cần sửa (TBR): một gù vỡ', ber: 'Pallet BER: hỏng nặng, không sửa',
    ber_ganh: 'Hỏng thanh gánh', ber_moi: 'Mối mọt', ber_gu: 'Mất 3 gù', ber_nan: 'Mất 6 nan mặt trên', ber_day: 'Mất hết nan đáy', ber_25pt: 'Mất nhiều bộ phận', ber_muc: 'Mục, nấm mốc', ber_ban: 'Quá bẩn', ber_son: 'Tự ý sơn sửa', ber_gia: 'Pallet giả và pallet thật',
    ber_phanloai: 'Phân loại pallet khi nhận', ber_bienban: 'Lập biên bản pallet BER', ber_tron: 'Để lẫn pallet hỏng, không phân loại', ber_traxe: 'Trả pallet lên xe', pallet_hong: 'Pallet hỏng trong kho', pallet_baonhom: 'Chụp pallet hỏng báo nhóm', pallet_goc: 'Pallet hỏng dồn một góc',
    chong_tapket: 'Chồng pallet 20 lớp ở nơi tập kết', chong_mayquan: 'Chồng pallet 10 lớp ở máy quấn',
  }],
  ['Quét tem, dồn hàng', { don_haipallet: 'Pallet đi và pallet đến', don_quetdi: 'Quét tem pallet đi', don_quetden: 'Quét tem pallet đến', don_duoc: 'Dồn hàng hai pallet', don_hold: 'App báo HOLD, dừng lại', don_kiemtra: 'Kiểm tra pallet HOLD' }],
  ['Xử lý hàng', {
    roi_chup: 'Chụp ảnh hàng rơi', roi_don: 'Thu dọn chỗ rơi', roi_derieng: 'Để riêng hàng móp', roi_bu: 'Bao gói bù hàng', roi_tulay: 'Tự lấy hàng của bao gói', roi_lan: 'Để lẫn hàng móp với hàng đã bàn giao', roi_delai: 'Để hàng móp lại khu bao gói', roi_bodi: 'Thấy hàng hỏng mà bỏ đi', ai_lamroi: 'Người làm rơi hàng', nhap_du: 'Pallet đủ và một thùng móp', khu_mop: 'Khu hàng móp méo',
    hang_le: 'Hàng lẻ để dưới đất', ke_hetcho: 'Rack đã hết chỗ', ke_dualen: 'Đưa pallet lên rack', vitri_dung: 'Đưa pallet vào đúng vị trí', cua_un: 'Pallet ùn ở cửa', loidi_tam: 'Pallet để tạm ở lối đi', kiemtra_khu: 'Kiểm tra hàng ở khu mình',
  }],
  ['App, giấy tờ, báo tin', {
    app_vitri: 'Cập nhật vị trí trên app', app_mop: 'Cập nhật hàng móp trên app', app_chan: 'App chặn pallet lỗi', app_duocxuat: 'App báo được xuất', app_2don: 'Hai đơn PO-STO và SO trên app', sap_moi: 'Tồn kho theo date trên SAP', ghi_giay: 'Ghi tạm ra giấy',
    giay_nhap: 'Phiếu nhập hàng', giay_qdxk: 'Quyết định xuất kho', giay_donhang: 'Đơn hàng có ghi chú', giay_antoan: 'Quy định an toàn trong quyển checklist', giay_checklist: 'Checklist xe nâng', giay_cong: 'Bảng chấm công', giay_congthieu: 'Bảng chấm công bị thiếu', giay_vesom: 'Phiếu về sớm', giay_bienban: 'Biên bản sai lệch hàng hóa',
    vp_nop: 'Chuyển giấy tờ về văn phòng', giu_giay: 'Giữ phiếu ở kho', cong_nhom: 'Bảng công trên nhóm chung', bao_nhom: 'Báo lên nhóm chung', bao_mieng: 'Chỉ báo miệng', bao_truongca: 'Báo trưởng ca', bao_quanlykho: 'Báo quản lý kho', goi_quanly: 'Gọi quản lý', goi_vanphong: 'Gọi hỏi văn phòng',
    nhan_quanly: 'Nhắn tin cho quản lý', nhan_nhom_ve: 'Nhắn nhóm lúc về', nhan_baove: 'Nhắn nhóm để bảo vệ nắm', nhan_sca: 'Báo nhóm ngày gửi hàng SCA', hoi_qa: 'Hỏi QA', ky_thay: 'Giám sát kho xác nhận',
  }],
  ['Người phụ trách', { ai_thukho: 'Thủ kho', ai_xenang: 'Lái xe nâng', ai_qa: 'QA' }],
  ['Date, loại hàng', {
    date_moi: 'Lấy date mới nhất', date_cu: 'Lấy nhầm date cũ', date_tren: 'Date trên mức tối thiểu', date_dungmuc: 'Date vừa đúng mức', date_theoso: 'Làm tròn theo pallet', date_tuoi: 'Hàng để đã lâu', sca_ngay: 'Hàng SCA tính theo ngày còn lại',
    sx_chuachidinh: 'Hàng đang sản xuất, chưa chỉ định', sx_chidinh: 'Hàng đang sản xuất, đã chỉ định', sx_batat: 'Tự lấy hàng vừa ra dây chuyền',
  }],
  ['Kho lạnh', { lanh_he: 'Cửa kho lạnh hé nhỏ', lanh_mohet: 'Cửa kho lạnh mở hết', lanh_ha: 'Hạ nhiệt độ', lanh_tang: 'Tăng nhiệt độ', lanh_sca: 'Hàng SCA gửi kho lạnh nhỏ', lanh_het: 'Kho lạnh đã lấy hết hàng', lanh_3loai: 'Thứ tự ưu tiên trong kho lạnh', lanh_uutien: 'Ưu tiên sữa chua ăn' }],
  ['Xe tải, nơi giao', {
    sca_lenxe: 'Mang hàng thẳng lên xe tải', sca_ngoaiduong: 'Để hàng ngoài đường', sca_duoixe: 'Để hàng ở đuôi xe', sca_choxe: 'Mang hàng ra trước rồi chờ', xe_khongchungtu: 'Xe chưa có chứng từ', xeban_qa: 'QA kiểm tra xe bẩn', xeban_bienban: 'Lái xe ký biên bản', xeban_rua: 'Lái xe rửa xe', xesach_qa: 'QA kiểm tra lại xe', xeban_boc: 'Bốc hàng lên xe bẩn',
    cont_dem: 'Đếm chân hàng trên xe cont', can_lech: 'Cân báo lệch', can_baonhom: 'Đưa biên bản cho thủ kho', can_kiemtra: 'Kiểm hàng tại xe', can_ky: 'Các bên ký biên bản', can_xedi: 'Cho xe đi',
    noi_npp: 'Nhà phân phối', noi_sieuthi: 'Siêu thị', noi_giaoho: 'NPP giao hộ siêu thị', noi_ka: 'Khách KA', noi_samsung: 'Khách Samsung', noi_trungchuyen: 'Kho trung chuyển', di_cuchi: 'Xe đi Củ Chi', di_danang: 'Xe đi Đà Nẵng', di_baubang: 'Xe đi Bàu Bàng',
    sto_rieng: 'PO-STO đi riêng', sto_chung: 'PO-STO đi chung SO', sto_tach: 'Tách riêng hai lô date',
  }],
  ['Xe nâng, máy cuốn', {
    sac_stop: 'Bấm Stop trên tủ sạc', sac_chot: 'Tháo hết chốt', sac_rut: 'Rút sạc thẳng', sac_cam: 'Đầu sạc cắm thẳng', sac_nuachung: 'Mới tháo một chốt', sac_chuastop: 'Tủ sạc còn đang sạc', sac_lac: 'Lắc đầu sạc', xn_15tan: 'Xe 1,5 tấn kèm bình dự phòng', xn_25tan: 'Xe 2,5 tấn', xn_khongbinh: 'Không có bình dự phòng', xn_checklist: 'Làm checklist xe nâng', xn_checktruoc: 'Lái xe khi chưa làm checklist',
    mayquan_ca: 'Bàn giao hai bệ và máy cuốn', mayquan_hong: 'Phát hiện máy cuốn hỏng', mayquan_2xenang: 'Xe nâng ca trước và ca sau',
  }],
  ['Lái xe nâng an toàn', {
    goc_giam: 'Giảm tốc trước góc khuất', goc_coi: 'Bấm còi trước góc khuất', goc_quansat: 'Quan sát hai bên rồi mới qua', goc_nhanh: 'Giữ nguyên tốc độ qua góc khuất', goc_coisau: 'Qua góc khuất rồi mới bấm còi', goc_cua: 'Cua gấp khi chở hàng',
    nb_nhuong: 'Nhường đường người đi bộ', nb_dung: 'Dừng chờ người đi bộ', nb_lach: 'Lách sát người đi bộ', nb_coi: 'Bấm còi rồi chạy tiếp', xe_cach: 'Giữ khoảng cách với xe trước', xe_cho: 'Chờ xe kia qua lối hẹp', xe_bam: 'Bám sát đuôi xe trước', xe_vuot: 'Vượt xe ở lối hẹp',
    lui_che: 'Hàng che tầm nhìn thì chạy lùi', tien_ro: 'Nhìn rõ phía trước thì chạy tiến', lui_nhin: 'Quay đầu nhìn trước khi lùi', lui_suot: 'Nhìn phía sau suốt quãng lùi', lui_mattruoc: 'Lùi mà mắt nhìn phía trước', lui_liec: 'Chỉ liếc phía sau một lần', lui_coi: 'Chỉ nghe còi lùi',
    nang_can: 'Hàng nằm cân giữa hai càng', nang_chinh: 'Hạ xuống chỉnh lại hàng lệch', nang_chia: 'Chia hàng ra nhiều lượt', nang_qua: 'Nâng hàng quá tải', nang_lech: 'Nâng hàng lệch một bên', nang_motcang: 'Nâng pallet bằng một càng', nang_dungduoi: 'Người đứng lên đuôi xe', bien_taitrong: 'Biển tải trọng trên xe',
    ng_motlai: 'Trên xe chỉ có người lái', ng_tranhxa: 'Đứng xa khi càng đang nâng', ng_cho: 'Chờ mọi người tránh ra', ng_dinho: 'Đi nhờ trên xe nâng', ng_lencang: 'Đứng lên pallet để nâng người', ng_quaduoi: 'Đi qua dưới càng', ng_dungduoi: 'Đứng dưới càng không có hàng',
    do_dung: 'Dừng xe ở chỗ không chắn lối', do_hacang: 'Hạ càng sát đất', do_phanh: 'Kéo phanh tay', do_chia: 'Tắt máy, rút chìa khóa', do_camchia: 'Để chìa khóa trên xe', do_treohang: 'Rời xe khi càng còn nâng hàng', do_chancua: 'Đỗ xe chắn cửa thoát hiểm',
    day_that: 'Thắt dây an toàn', day_bo: 'Không thắt dây an toàn', dt_dung: 'Dừng xe rồi mới nghe điện thoại', dt_lai: 'Vừa lái vừa dùng điện thoại', ruou_bao: 'Đã uống rượu bia thì báo trưởng nhóm', ruou_lai: 'Uống rượu bia rồi lái xe',
  }],
  ['An toàn, đi lại', {
    baoho_du: 'Đủ bảo hộ', baoho_thieuao: 'Không mặc áo phản quang', baoho_dep: 'Đi dép trong kho', baoho_giay: 'Giày bảo hộ', baoho_laixe: 'Lái xe tải đủ bảo hộ', baoho_laixethieu: 'Lái xe tải thiếu bảo hộ', dibo_dung: 'Đi đúng đường đi bộ', dibo_tat: 'Đi tắt qua đường xe nâng', dibo_gannhat: 'Đi lối gần nhất',
    thuoc_guitu: 'Gửi thuốc lá vào tủ', thuoc_mangnguoi: 'Mang thuốc lá trong người', thuoc_hutkho: 'Hút thuốc trong kho', thuoc_dungnoi: 'Khu vực hút thuốc', thuoc_ngoainoi: 'Hút thuốc ngoài nơi quy định', an_ngoai: 'Khu ăn uống', an_trongkho: 'Ăn trong kho', an_doankho: 'Đồ ăn để trong kho',
    lo_benkia: 'Lối đi bên kia đường', lo_hanhchinh: 'Tòa nhà Hành chính', cong_ra: 'Ra cổng', gio_vao: 'Giờ vào cổng', gio_ra: 'Giờ ra cổng',
  }],
]
const VERSIONS: Record<string, number> = { ai_xenang: 2, bien_taitrong: 2, day_bo: 2, day_that: 2, dibo_dung: 2, dibo_gannhat: 2, dibo_tat: 2, do_camchia: 2, do_chancua: 2, do_chia: 2, do_dung: 2, do_hacang: 2, do_phanh: 2, do_treohang: 2, dt_dung: 2, dt_lai: 2, goc_coi: 2, goc_coisau: 2, goc_cua: 2, goc_giam: 2, goc_nhanh: 2, goc_quansat: 2, ke_dualen: 2, loidi_tam: 3, lui_che: 2, lui_coi: 2, lui_liec: 2, lui_mattruoc: 2, lui_nhin: 2, lui_suot: 2, mayquan_2xenang: 2, nang_can: 2, nang_chia: 2, nang_chinh: 2, nang_dungduoi: 2, nang_lech: 2, nang_motcang: 2, nang_qua: 2, nb_coi: 2, nb_dung: 2, nb_lach: 2, nb_nhuong: 2, ng_cho: 2, ng_dinho: 2, ng_dungduoi: 2, ng_lencang: 2, ng_motlai: 2, ng_quaduoi: 2, ng_tranhxa: 2, ruou_bao: 2, ruou_lai: 2, sx_batat: 2, tien_ro: 2, vitri_dung: 2, xe_bam: 2, xe_cach: 2, xe_cho: 2, xe_vuot: 2, xn_15tan: 2, xn_25tan: 2, xn_checklist: 2, xn_checktruoc: 3, xn_khongbinh: 2 }
const CLIP_VERSIONS: Record<string, number> = { ai_xenang: 2, bien_taitrong: 2, day_bo: 2, day_that: 2, dibo_dung: 2, dibo_gannhat: 2, dibo_tat: 2, do_camchia: 2, do_chancua: 2, do_chia: 2, do_dung: 2, do_hacang: 2, do_phanh: 2, do_treohang: 2, dt_dung: 2, dt_lai: 2, goc_coi: 2, goc_coisau: 2, goc_cua: 2, goc_giam: 2, goc_nhanh: 2, goc_quansat: 2, ke_dualen: 2, loidi_tam: 2, lui_che: 2, lui_coi: 2, lui_liec: 2, lui_mattruoc: 2, lui_nhin: 2, lui_suot: 2, mayquan_2xenang: 2, nang_can: 2, nang_chia: 2, nang_chinh: 2, nang_dungduoi: 2, nang_lech: 2, nang_motcang: 2, nang_qua: 2, nb_coi: 2, nb_dung: 2, nb_lach: 2, nb_nhuong: 2, ng_cho: 2, ng_dinho: 2, ng_dungduoi: 2, ng_lencang: 2, ng_motlai: 2, ng_quaduoi: 2, ng_tranhxa: 2, ruou_bao: 2, ruou_lai: 2, sx_batat: 2, tien_ro: 2, vitri_dung: 2, xe_bam: 2, xe_cach: 2, xe_cho: 2, xe_vuot: 2, xn_15tan: 2, xn_25tan: 2, xn_checklist: 2, xn_checktruoc: 2, xn_khongbinh: 2 }
/** Mã mới chỉ có ảnh, chưa dựng clip */
const STILL: string[] = []
export type RulePic = { key: string; label: string; src: string; clip: string | null }
export const PIC_GROUPS: { name: string; pics: RulePic[] }[] = GROUPS_RAW.map(([name, m]) => ({ name, pics: Object.entries(m).map(([key, label]) => ({ key, label, src: `/rule-pics/${key}-${VERSIONS[key] ?? 1}.jpg`, clip: STILL.includes(key) ? null : `/rule-clips/${key}-${CLIP_VERSIONS[key] ?? 1}.mp4` })) }))
const BY_KEY = new Map(PIC_GROUPS.flatMap(g => g.pics).map(p => [p.key, p]))
export const picOf = (key: string | null | undefined): RulePic | null => (key ? BY_KEY.get(key) ?? null : null)
