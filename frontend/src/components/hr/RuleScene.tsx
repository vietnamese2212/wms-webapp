// CẢNH MINH HOẠ của quy định — phim 3D dựng sẵn, phát bằng RuleFilm.tsx. Quy định chọn cảnh qua `hr_rules.clip_scene`.
// Lời dưới phim chỉ tả hình đang chiếu, KHÔNG ghi con số của quy định (số nằm ở clip chữ, lấy từ ý đã khai) ⇒ sửa số trong quy định thì phim không nói sai.
// Thêm cảnh: thêm một mục vào SCENES. Dựng lại phim thì đặt tên tệp mới (trình duyệt giữ tệp một năm).
import { RuleFilm, type Film } from './RuleFilm'

export const SCENES: { value: string; label: string; film: Film }[] = [
  { value: 'charger', label: 'Rút sạc xe nâng', film: { src: '/rule-films/rut-sac-2.mp4', poster: '/rule-films/rut-sac-2.jpg', seconds: 30.5, steps: [
    { at: 0, text: 'Xe đang sạc', note: 'Tủ sạc còn cấp điện. Chưa chạm vào đầu sạc.' },
    { at: 4, ok: true, text: 'Bước 1: Bấm Stop', note: 'Dừng sạc trên tủ trước khi làm việc khác.' },
    { at: 10, ok: true, text: 'Bước 2: Tháo hết chốt trên và chốt dưới', note: 'Tháo nửa chừng rồi kéo sẽ làm hỏng đầu khóa.' },
    { at: 17.5, ok: true, text: 'Bước 3: Rút thẳng, dứt khoát', note: 'Kéo theo một đường thẳng ra khỏi ổ.' },
    { at: 23.5, ok: false, text: 'Không lắc đầu sạc', note: 'Lắc làm tụt chân sạc, xe báo lỗi sạc.' },
  ] } },
  { value: 'drop', label: 'Làm rơi hàng', film: { src: '/rule-films/roi-hang-2.mp4', poster: '/rule-films/roi-hang-2.jpg', seconds: 46, steps: [
    { at: 0, text: 'Hàng rơi khỏi xe nâng', note: 'Hàng đã lên xe nâng là hàng của kho, rơi hay đổ đều phải xử lý đủ các bước.' },
    { at: 6.5, ok: true, text: 'Bước 1: Chụp ảnh, báo lên nhóm', note: 'Chụp rõ thùng bị móp rồi gửi ngay vào nhóm, bất kể giờ nào.' },
    { at: 17.5, ok: true, text: 'Bước 2: Thu dọn, vệ sinh chỗ rơi', note: 'Ai làm rơi thì người đó dọn.' },
    { at: 24.5, ok: true, text: 'Bước 3: Để riêng hàng móp lên pallet', note: 'Đưa sang khu móp méo. Không để lẫn với hàng đã bàn giao, không để lại cho bao gói.' },
    { at: 32, ok: true, text: 'Bước 4: Báo bao gói bù hàng', note: 'Bao gói bù vào pallet bị thiếu rồi mới lên tiếp.' },
    { at: 39.5, ok: false, text: 'Không tự vào lấy hàng của bao gói', note: 'Phải báo để bao gói mang hàng bù.' },
  ] } },
  { value: 'merge', label: 'Quét tem khi dồn hàng', film: { src: '/rule-films/don-hang-1.mp4', poster: '/rule-films/don-hang-1.jpg', seconds: 43, steps: [
    { at: 0, text: 'Hai pallet sắp dồn vào nhau', note: 'Bên trái là pallet đi, bên phải là pallet đến.' },
    { at: 4.5, ok: true, text: 'Bước 1: Quét tem pallet đi', note: 'Xem app báo pallet này dùng được hay đang HOLD.' },
    { at: 12.5, ok: true, text: 'Bước 2: Quét tem pallet đến', note: 'Quét cả hai pallet, không chỉ quét một bên.' },
    { at: 20, ok: true, text: 'Cả hai không HOLD thì được dồn', note: 'Dồn xong hàng nằm trên một pallet.' },
    { at: 29, ok: true, text: 'Có pallet báo HOLD thì dừng lại', note: 'Không dồn. Kiểm tra pallet đó ngay.' },
    { at: 36.5, ok: false, text: 'Không dồn khi có pallet đang HOLD', note: 'Kể cả khi pallet còn lại dùng được.' },
  ] } },
  { value: 'cold_load', label: 'Hàng SCA lên xe tải', film: { src: '/rule-films/hang-sca-1.mp4', poster: '/rule-films/hang-sca-1.jpg', seconds: 33, steps: [
    { at: 0, text: 'Hàng SCA còn trong kho', note: 'Hàng sạch, khô, để trong kho kín.' },
    { at: 5, ok: true, text: 'Mang thẳng từ trong kho lên xe tải', note: 'Hàng không dừng lại ở ngoài đường.' },
    { at: 15.5, ok: false, text: 'Không để hàng ngoài đường chờ xe', note: 'Xe chạy qua bắn nước bẩn lên thùng hàng.' },
    { at: 24, ok: false, text: 'Không để hàng ở đuôi xe tải', note: 'Khói xe làm hàng bị bẩn và ám mùi dầu.' },
  ] } },
  { value: 'weigh', label: 'Cân xe bị lệch', film: { src: '/rule-films/can-lech-1.mp4', poster: '/rule-films/can-lech-1.jpg', seconds: 46, steps: [
    { at: 0, text: 'Cân báo lệch', note: 'Xe còn trên bàn cân. Chưa cho xe đi.' },
    { at: 5, ok: true, text: 'Bước 1: NV SAP báo lên nhóm, đưa biên bản', note: 'NV SAP đưa biên bản cho thủ kho.' },
    { at: 16, ok: true, text: 'Bước 2: Kiểm tra thực tế tại xe', note: 'Xe chở pallet thì mở xe kiểm hàng. Xe cont thì đếm chân hàng. Chưa rõ thì cân lại, xem tồn kho và camera.' },
    { at: 25, ok: true, text: 'Bước 3: Các bên ký biên bản', note: 'NV SAP, lái xe, thủ kho và giám sát kho cùng ký. Ngoài giờ hành chính thì chụp ảnh lên nhóm để giám sát kho xác nhận, quản lý kho ký hôm sau.' },
    { at: 34, ok: true, text: 'Bước 4: Cho xe đi, lưu giấy tờ', note: 'Lưu biên bản cùng với phiếu cân.' },
    { at: 40, ok: false, text: 'Không cho xe đi khi chưa xử lý xong', note: 'Xe đi rồi mới kiểm thì không còn hàng trên xe để đối chiếu.' },
  ] } },
  { value: 'park', label: 'Đỗ xe nâng', film: { src: '/rule-films/do-xe-1.mp4', poster: '/rule-films/do-xe-1.jpg', seconds: 25, steps: [
    { at: 0, ok: true, text: 'Bước 1: Dừng hẳn xe ở chỗ không chắn lối đi', note: 'Xe nằm gọn trong chỗ đỗ, lối đi còn trống.' },
    { at: 5, ok: true, text: 'Bước 2: Hạ càng sát đất', note: 'Không để càng lơ lửng.' },
    { at: 10, ok: true, text: 'Bước 3: Kéo phanh tay', note: 'Chỉ rời xe một lát cũng phải kéo phanh.' },
    { at: 15, ok: true, text: 'Bước 4: Tắt máy, rút chìa khóa', note: 'Không cắm sẵn chìa khóa trên xe.' },
    { at: 20, ok: false, text: 'Không rời xe khi càng còn nâng hàng', note: 'Hạ hàng xuống trước rồi mới rời xe.' },
  ] } },
]
export const sceneOf = (code: string | null | undefined) => SCENES.find(x => x.value === code) ?? null

export function RuleScene({ code, autoPlay, onEnd }: { code: string | null | undefined; autoPlay?: boolean; onEnd?: () => void }) {
  const sc = sceneOf(code)
  return sc && <RuleFilm film={sc.film} label={sc.label} autoPlay={autoPlay} onEnd={onEnd} />
}
