// KHO CLIP MINH HỌA QUY ĐỊNH — mỗi mã có một clip 3D ngắn ở frontend/public/rule-clips/<mã>-<bản>.mp4 (800×600, 4–5 giây, không tiếng, dưới 1,2 MB) và ảnh bìa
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
  ['An toàn, đi lại', {
    baoho_du: 'Đủ bảo hộ', baoho_thieuao: 'Không mặc áo phản quang', baoho_dep: 'Đi dép trong kho', baoho_giay: 'Giày bảo hộ', baoho_laixe: 'Lái xe tải đủ bảo hộ', baoho_laixethieu: 'Lái xe tải thiếu bảo hộ', dibo_dung: 'Đi đúng đường đi bộ', dibo_tat: 'Đi tắt qua đường xe nâng', dibo_gannhat: 'Đi lối gần nhất',
    thuoc_guitu: 'Gửi thuốc lá vào tủ', thuoc_mangnguoi: 'Mang thuốc lá trong người', thuoc_hutkho: 'Hút thuốc trong kho', thuoc_dungnoi: 'Khu vực hút thuốc', thuoc_ngoainoi: 'Hút thuốc ngoài nơi quy định', an_ngoai: 'Khu ăn uống', an_trongkho: 'Ăn trong kho', an_doankho: 'Đồ ăn để trong kho',
    lo_benkia: 'Lối đi bên kia đường', lo_hanhchinh: 'Tòa nhà Hành chính', cong_ra: 'Ra cổng', gio_vao: 'Giờ vào cổng', gio_ra: 'Giờ ra cổng',
  }],
]
const VERSIONS: Record<string, number> = { loidi_tam: 2, xn_checktruoc: 2 }
const CLIP_VERSIONS: Record<string, number> = {}
/** Mã mới chỉ có ảnh, chưa dựng clip */
const STILL: string[] = []
export type RulePic = { key: string; label: string; src: string; clip: string | null }
export const PIC_GROUPS: { name: string; pics: RulePic[] }[] = GROUPS_RAW.map(([name, m]) => ({ name, pics: Object.entries(m).map(([key, label]) => ({ key, label, src: `/rule-pics/${key}-${VERSIONS[key] ?? 1}.jpg`, clip: STILL.includes(key) ? null : `/rule-clips/${key}-${CLIP_VERSIONS[key] ?? 1}.mp4` })) }))
const BY_KEY = new Map(PIC_GROUPS.flatMap(g => g.pics).map(p => [p.key, p]))
export const picOf = (key: string | null | undefined): RulePic | null => (key ? BY_KEY.get(key) ?? null : null)
