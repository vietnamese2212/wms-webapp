// Luật THUẦN của màn QUÉT NHẬP (InboundScanSheet + lớp bọc "Quét cả nhóm") — tách khỏi component để test được.
import { isValidDMY, isValidTem, normalizeQR } from '@/utils/qr'

export type TemCheck = { ok: true; msg: string } | { ok: false; msg: string }

type TemOrder = {
  material?: { material_code?: string | null } | null
  inventory_entries?: readonly { pallet_code: string }[] | null
}

/**
 * Kiểm tem trên máy quét TRƯỚC khi bấm Lưu: "Hợp lệ · mã" hay lỗi cụ thể.
 * Cấu trúc tem chốt bằng `isValidTem` (utils/qr.ts — phép kiểm mirror buộc khớp BE `parseInboundQR`), các câu báo cụ thể đứng
 * trước chỉ để người quét biết sai ở đâu. Bản cũ tự kiểm ngày tem `_` và CHỈ kiểm khi đoạn ngày đủ 6 ký tự ⇒ tem ngày 5 / 7 ký tự
 * hoặc có chữ báo "Hợp lệ", máy chủ trả lỗi lúc Lưu. Tem trùng so theo `normalizeQR` (súng PDA thêm CR/LF, đệm space) — bản cũ
 * so chuỗi thô nên tem đã nhập vẫn báo "Hợp lệ".
 */
export function validateInboundTem(raw: string, order: TemOrder): TemCheck {
  const s = normalizeQR(raw)
  const code = order.material?.material_code ?? ''
  const orderMat = code.trim().toUpperCase()
  const already = () => order.inventory_entries?.some(e => e.pallet_code === s) === true

  if (s.includes(';')) {   // Tem `;`: Mã hàng;QA;Mã lô;NSX;HSD;Mẻ;Giờ:Phút
    const parts = s.split(';').map(p => p.trim())
    if (parts.length < 5) {
      return { ok: false, msg: `Định dạng QR không hợp lệ (${parts.length} phần, cần ≥5: Mã hàng;QA;Mã lô;NSX;HSD)` }
    }
    const [qrMatRaw, qaStr, batch, nsx, hsd] = parts
    if (!batch) return { ok: false, msg: 'QR thiếu mã lô (phần 3)' }
    if (!isValidDMY(nsx ?? '')) return { ok: false, msg: `NSX không hợp lệ — cần dd/mm/yyyy (nhận được: "${nsx ?? ''}")` }
    if (!isValidDMY(hsd ?? '')) return { ok: false, msg: `HSD không hợp lệ — cần dd/mm/yyyy (nhận được: "${hsd ?? ''}")` }
    if (!isValidTem(s)) return { ok: false, msg: 'QR không đúng cấu trúc tem (thiếu mã hàng ở phần 1)' }
    if (orderMat && (qrMatRaw ?? '').toUpperCase() !== orderMat) {
      return { ok: false, msg: `Sai mã hàng — QR: "${qrMatRaw}", phiếu: "${code}"` }
    }
    if (already()) return { ok: false, msg: 'Pallet này đã được nhập trong phiếu' }
    return { ok: true, msg: `Hợp lệ · ${code} · QA ${qaStr === '1' ? 'OK' : 'X'} · HSD ${hsd}` }
  }

  // Tem `_`: ddmmyy_Mã_ChuKỳ_Máy_STT_NMSX
  const parts = s.split('_')
  if (parts.length < 6) {
    return { ok: false, msg: `Định dạng QR không hợp lệ (${parts.length} phần, cần ≥6: ddmmyy_Hàng_CK_Máy_STT_NMSX)` }
  }
  if (!isValidTem(s)) {
    return { ok: false, msg: `Ngày trên tem không hợp lệ — đoạn đầu phải là 6 chữ số ddmmyy của một ngày có thật (nhận được: "${parts[0]}")` }
  }
  const qrMat = (parts[1] ?? '').trim().toUpperCase()
  if (orderMat && qrMat !== orderMat) {
    return { ok: false, msg: `Sai mã hàng — QR: "${parts[1]}", phiếu: "${code}"` }
  }
  if (already()) return { ok: false, msg: 'Pallet này đã được nhập trong phiếu' }
  return { ok: true, msg: `Hợp lệ · ${code}` }
}

type LocOrder = { warehouse_id?: string | null; warehouse_type?: string | null; material_id?: string | null }

/**
 * Tham số ô chọn vị trí của màn quét — theo ĐÚNG phiếu đang quét. Loại kho = `warehouse_type` của chính phiếu đó (máy chủ chặn vị
 * trí khác loại theo đúng cột này). "Quét cả nhóm" trước đây lấy loại kho của dòng ĐẦU nhóm cho mọi mã, mà nhóm nạp Excel mang
 * loại kho theo từng mã ⇒ tem mã bao bì chỉ thấy vị trí nguyên liệu, chọn vào thì máy chủ từ chối.
 * `withMaterial` = gửi kèm mã để máy chủ chấm ★ "đang để dở cùng mã" (màn quét một phiếu). Phiếu chưa có kho ⇒ undefined (chưa hỏi).
 */
export function scanLocParams(order: LocOrder | null | undefined, search: string | undefined, limit: number, withMaterial = false) {
  if (!order?.warehouse_id) return undefined
  return {
    warehouse_id: order.warehouse_id,
    ...(order.warehouse_type ? { category: order.warehouse_type } : {}),
    ...(withMaterial && order.material_id ? { material_id: order.material_id } : {}),
    // 300 (17/08): kho cỡ thường thấy TRỌN danh sách — ★ trên đầu, ô chặn cuối (BE sort)
    search: search || undefined, limit,
  }
}
