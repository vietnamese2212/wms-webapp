// MÔ PHỎNG camera xe nâng cho luồng NHẬP (2/12 — user: "làm mô phỏng trước ở module Nhập + Quét loạt, chưa áp dụng gì quá mạnh").
// Hàm THUẦN: nhận sự thật đọc từ sổ (tồn · phiếu nhập đang mở · vị trí) + cặp "pallet X đặt ở vị trí Y" camera thấy ⇒ trả lời
// "sổ đang ghi gì · app SẼ làm gì". KHÔNG ghi gì. Các nhánh theo đúng 20 quyết định user tích 2/12 (số trong ngoặc = số quyết định):
//   (5) đặt mà không đọc được nhãn vị trí ⇒ bắt quét tay ngay · (13) đặt tạm cho 10 phút · (6) không đọc được tem ⇒ "pallet không rõ mã ở Y"
//   (9) quên quét nhập ⇒ báo trước, sau này tự nhập vào phiếu mở khớp mã (0 hoặc ≥ 2 phiếu ⇒ hàng chờ) · (10) lệch vị trí ⇒ báo lái xe tại chỗ
//   (17) người quét vs camera ⇒ camera thắng · (11) vị trí vi phạm luật kho ⇒ sổ vẫn ghi vị trí THẬT + cờ vi phạm.

export type CamSimCode = 'MATCH' | 'WRONG_LOC' | 'FORGOT_SCAN' | 'FORGOT_SCAN_PICK' | 'UNKNOWN_PALLET' | 'NO_LOC' | 'BAD_TEM' | 'LOC_UNKNOWN' | 'OTHER_WH'
export interface CamSimLoc { code: string; warehouse_id: string; warehouse_name: string | null; is_active: boolean; categories: string[] | null; max_pallets: number | null; used: number; is_pick_face: boolean }
export interface CamSimFacts {
  pallet: string | null
  tem_valid: boolean; tem_error?: string | null
  material_code: string | null; material_found: boolean; material_category: string | null
  loc_code: string | null
  /** vị trí khớp mã trong phạm vi kho của người xem (0 = không có · ≥ 2 = trùng mã ở nhiều kho) */
  locs: CamSimLoc[]
  /** tồn đang hoạt động của tem này */
  stock: { location_code: string | null; warehouse_id: string | null; warehouse_name: string | null }[]
  /** phiếu nhập ĐANG MỞ có đúng mã hàng của tem, ở kho của vị trí camera thấy */
  open_orders: { import_code: string; location_code: string | null }[]
}
export interface CamSimVerdict {
  code: CamSimCode; tone: 'ok' | 'warn' | 'bad'
  title: string
  /** sổ đang ghi gì về pallet này */
  book: string
  /** giai đoạn nhắc tại xe: app làm gì NGAY */
  now: string
  /** giai đoạn tự ghi: app sẽ tự làm gì */
  later: string
  /** vị trí thật vi phạm luật kho (11) — sổ vẫn ghi vị trí thật, kèm các cờ này */
  flags: string[]
}

export const CAM_TEMP_DROP_MINUTES = 10

function locFlags(l: CamSimLoc, cat: string | null, alreadyHere: boolean): string[] {
  const f: string[] = []
  if (!l.is_active) f.push(`Vị trí ${l.code} đã ngừng dùng`)
  const cats = l.categories ?? []
  if (cat && cats.length > 0 && !cats.includes(cat)) f.push(`Vị trí ${l.code} chỉ nhận loại ${cats.join(', ')} — hàng này thuộc loại ${cat}`)
  if (!alreadyHere && l.max_pallets != null && l.max_pallets > 0 && l.used >= l.max_pallets) f.push(`Vị trí ${l.code} đã đầy (${l.used}/${l.max_pallets} pallet)`)
  if (l.is_pick_face) f.push(`Vị trí ${l.code} là ô nhặt lẻ`)
  return f
}

export function inboundCamVerdict(x: CamSimFacts): CamSimVerdict {
  const v = (code: CamSimCode, tone: CamSimVerdict['tone'], title: string, book: string, now: string, later: string, flags: string[] = []): CamSimVerdict => ({ code, tone, title, book, now, later, flags })
  const loc = x.locs.length === 1 ? x.locs[0] : null

  if (!x.loc_code) {
    return v('NO_LOC', 'bad', 'Đặt pallet nhưng không đọc được nhãn vị trí', x.stock.length ? `Sổ ghi ${x.stock.map(s => s.location_code ?? '?').join(', ')}` : 'Chưa có trong tồn',
      `Xe kêu báo, lái xe phải quét tay nhãn vị trí. Đặt tạm rồi lấy lại trong ${CAM_TEMP_DROP_MINUTES} phút thì không kêu.`, 'Như trên — vị trí luôn phải có nhãn hoặc quét tay.')
  }
  if (!loc) {
    return x.locs.length === 0
      ? v('LOC_UNKNOWN', 'bad', `Nhãn "${x.loc_code}" không có trong danh mục vị trí`, '—', 'Báo lái xe: nhãn lạ, quét tay vị trí đúng.', 'Như trên.')
      : v('LOC_UNKNOWN', 'warn', `Mã vị trí "${x.loc_code}" trùng ở ${x.locs.length} kho`, '—', 'Cần biết xe đang ở kho nào (lái xe đăng nhập theo kho) mới xác định được.', 'Như trên.')
  }
  if (!x.pallet) {
    return v('UNKNOWN_PALLET', 'warn', `Có pallet không rõ mã được đặt vào ${loc.code}`, '—', `Ghi "pallet không rõ mã ở ${loc.code}" vào danh sách cho thủ kho xác minh.`, 'Như trên.')
  }
  if (!x.tem_valid || !x.material_found) {
    return v('BAD_TEM', 'bad', !x.tem_valid ? 'Tem không đúng định dạng' : `Mã hàng "${x.material_code}" trên tem không có trong danh mục`, '—',
      x.tem_error || 'Chặn như quét tay hiện nay: tem mã lạ không nhập được.', 'Không tự nhập — vào danh sách cho thủ kho.')
  }

  const here = x.stock.find(s => s.warehouse_id === loc.warehouse_id && s.location_code === loc.code)
  const sameWh = x.stock.filter(s => s.warehouse_id === loc.warehouse_id)
  const flags = locFlags(loc, x.material_category, !!here)
  const flagNote = flags.length ? ' Sổ vẫn ghi vị trí thật, kèm cờ vi phạm cho thủ kho.' : ''

  if (here) return v('MATCH', flags.length ? 'warn' : 'ok', `Khớp sổ: pallet đang ở ${loc.code}`, `Sổ ghi ${loc.code}`, 'Không làm gì.' + (flags.length ? ' Báo thủ kho vì vị trí vi phạm luật kho.' : ''), 'Không làm gì.', flags)

  if (sameWh.length) {
    const a = sameWh.map(s => s.location_code ?? '?').join(', ')
    return v('WRONG_LOC', 'bad', `Lệch vị trí: sổ ghi ${a}, camera thấy ${loc.code}`, `Sổ ghi ${a}`,
      `Báo lái xe tại chỗ: dời pallet về ${a}, hoặc bấm "đúng là ${loc.code}" để sửa sổ.`,
      `Lái xe không xử lý thì camera thắng: sổ đổi sang ${loc.code}.` + flagNote, flags)
  }
  if (x.stock.length) {
    const w = x.stock.map(s => `${s.warehouse_name ?? 'kho khác'} · ${s.location_code ?? '?'}`).join(', ')
    return v('OTHER_WH', 'bad', `Pallet đang thuộc kho khác (${w})`, `Sổ ghi ${w}`, 'Báo thủ kho: pallet của kho khác xuất hiện ở đây (chuyển kho chưa nhận?).', 'Không tự ghi — phải nhận qua phiếu chuyển kho.', flags)
  }

  // chưa có trong tồn ⇒ quên quét nhập
  if (x.open_orders.length === 1) {
    const o = x.open_orders[0]
    const diff = o.location_code && o.location_code !== loc.code ? ` (vị trí mặc định của phiếu là ${o.location_code})` : ''
    return v('FORGOT_SCAN', 'warn', `Quên quét nhập: pallet chưa có trong tồn, khớp phiếu ${o.import_code}`, 'Chưa có trong tồn',
      `Báo lái xe quay lại quét nhập vào phiếu ${o.import_code}.`, `Tự nhập vào phiếu ${o.import_code} tại ${loc.code}${diff}.` + flagNote, flags)
  }
  return v('FORGOT_SCAN_PICK', 'warn',
    x.open_orders.length === 0 ? 'Pallet chưa có trong tồn, không có phiếu nhập đang mở nào khớp mã hàng' : `Pallet chưa có trong tồn, có ${x.open_orders.length} phiếu nhập đang mở khớp mã hàng`,
    'Chưa có trong tồn', 'Báo lái xe: pallet chưa được nhập.',
    x.open_orders.length === 0 ? 'Vào hàng chờ: thủ kho tạo / chọn phiếu nhập.' : `Vào hàng chờ: thủ kho chọn một trong ${x.open_orders.map(o => o.import_code).join(', ')}.`, flags)
}
