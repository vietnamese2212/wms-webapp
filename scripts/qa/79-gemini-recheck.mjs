// GÓI 79 — Gemini kiểm lại bản sửa của Claude (16/12): chạy lại các bài tái hiện Gemini viết, kỳ vọng đã đảo thành hành vi ĐÚNG.
// Mỗi bài tự dựng + tự dọn dữ liệu tag GEM. Chạy riêng một bài: node scripts/localdb/qa.mjs gemini/<tên>.mjs
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { check, finish } from './lib.mjs'

const SCRIPTS = [
  ['r1-inbound-search-page', 'Nhập kho: phiếu chung dài hơn cỡ trang · vị trí sai kho · đầu phiếu · dòng tồn chung'],
  ['r1-pallet-print-and-return', 'In tem số lẻ · sổ nhận trả theo tồn · tìm đúng mã bán chạy'],
  ['r1-plan-and-materials', 'Cửa sửa dòng kế hoạch nhập cùng luật mã hàng · lọc mã theo loại kho ghép'],
  ['r2-directed-scope', 'Việc cần làm: giám sát, hộp việc, hồ sơ chuyến cắt loại kho'],
  ['r2-outbound-edges', 'Chuyến đã đóng không hồi sinh / không đổi vết duyệt · phiếu Cân Nhập'],
  ['r2-split-race', 'Hai người quét cùng lúc dòng chia phần %Date'],
  ['r3-map-wall', 'Sơ đồ kho: tường không đè vị trí'],
  ['r3-slotting-wt', 'Tối ưu vị trí: xoá loại kho đang dùng · mã khai sai pallet'],
  ['r3-stocktake-guard', 'Kiểm kê pallet đã hết tồn'],
  ['r4-loose-rpc-and-zone', 'Tính lại nhặt lẻ bỏ dòng huỷ · xoá khu còn hàng'],
  ['r4-merge-and-locations', 'Dồn pallet trùng mã khác kho · đổi dãy theo ô đang dùng'],
  ['r4-group-move-stocktake', 'Chuyển cả nhóm pallet · kiểm kê hàng QA giữ'],
  ['s1-fleet-heal-resync', 'Điều vận: đổi ĐVVT xe đã chốt · Thử lại dội xuống · đổi số DO đang chia hai xe'],
  ['s1-renumber-remove-edit', 'Điều vận: Ngoài app trong lúc Sửa · nạp khung chờ khi xe đang mở khoá · gỡ DO song song'],
  ['s2-customers-and-facets', 'Khách hàng: đặt mức hàng loạt · ô lọc DO SAP · đếm định vị'],
  ['t1-cancel-booking-report', 'Huỷ lệnh: nhả khung · Báo cáo nhập · tách nhóm chạy chung · biển số trống ở cổng'],
  ['t1-gate-order-review', 'Cổng hai lượt một lệnh · đua đổi kho / huỷ lệnh với đặt khung'],
  ['t2-freight-veh', 'Đua tỷ trọng ĐVVT · nạp bảng cước ngày sai · tính lại cước'],
  ['t2-slots', 'Khung giờ mẫu: phạm vi loại hàng · hai người cùng thêm · thêm lẻ áp ngay'],
  ['m1-tank-update-races', 'Sản xuất: hai người ngừng hai bồn cuối của một chặng · quy trình chỉ định bồn đã ngừng · bồn có trang sổ mở'],
  ['m1-qa-sync-races', 'Sản xuất: hai người chấm QA hai bồn của một mẻ · chấm đua với xả'],
  ['m1-packing-and-unfill', 'Sổ đóng gói: trang chốt tay · đổi máy đua với quét · huỷ nạp đua với nạp thêm'],
  ['s2-sap-line-added', 'SAP thêm dòng: Áp SAP chỉ đóng việc khi chuyến thật sự nhận dòng'],
]
for (const [name, label] of SCRIPTS) {
  const r = spawnSync(process.execPath, [...process.execArgv, path.join(import.meta.dirname, 'gemini', `${name}.mjs`)], { encoding: 'utf8', env: process.env, timeout: 240_000 })
  const bad = (r.stdout ?? '').split('\n').filter(l => l.includes('❌'))
  check(`${label} (${name})`, r.status === 0 && bad.length === 0, r.status === 0 ? '' : (bad.join(' | ') || (r.stderr ?? '').slice(-300)).slice(0, 500))
}
finish('GEMINI-RECHECK')
