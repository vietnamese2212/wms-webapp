// FILE MẪU NẠP EXCEL — một cửa dựng cho mọi nút "Tải mẫu" (20/11, C125 LẶP).
// Luật: sheet DỮ LIỆU (sheet đầu — mọi bộ đọc chỉ đọc sheet đầu) CHỈ có dòng tên cột. Dòng VÍ DỤ nằm ở sheet "Hướng dẫn".
// Vì sao: 19/11 mẫu Mã hàng để ví dụ mã thật ngay dòng 3 (C125) — sửa riêng mẫu đó, còn 7 mẫu khác vẫn để ví dụ trên sheet
// dữ liệu: nạp nguyên file mẫu là sửa đè vị trí thật (Vị trí kho), thêm dòng cước 250.000đ (Cước), tạo chuyến (KH điều vận),
// ghi dòng SO/OD giả (ZSD02/VL06O), cộng 45 triệu chi phí (Chi phí kho) — đều qua kiểm, không báo lỗi gì (đo trên Preview 20/11).
// Mẫu mới gọi `downloadTemplate({...})`; cổng tĩnh `template_not_via_helper` gác mẫu tự dựng.
import * as XLSX from 'xlsx'
import { sanitizeAoa } from '@/utils/excelSafe'
import { saveWorkbook, type SaveResult } from '@/utils/saveExcel'
import type { ListValidation } from '@/utils/xlsxValidation'

type Cell = string | number
export type TemplateSpec = {
  /** tên file tải về, vd 'mau_vi_tri_kho.xlsx' */
  file: string
  /** tên sheet dữ liệu (sheet đầu) */
  sheet: string
  /** 1–2 dòng tên cột (nhãn, rồi dòng key nếu bộ đọc dùng) — chỉ những dòng này nằm trên sheet dữ liệu */
  header: Cell[][]
  /** dòng đầu sheet Hướng dẫn, vd 'NẠP VỊ TRÍ KHO TỪ EXCEL' */
  title: string
  /** các ý giải thích riêng của mẫu (không cần ghi lại luật chung: sheet đầu, giữ dòng tên cột, bảng kiểm trước khi ghi) */
  notes?: string[]
  /** dòng ví dụ — cùng cột với header[0]; chỉ nằm ở sheet Hướng dẫn */
  examples?: Cell[][]
  /** XUẤT danh mục theo đúng mẫu: dữ liệu đang có đặt ngay dưới dòng tên cột, sửa xong nhập lại được */
  data?: Cell[][]
  /** độ rộng cột của sheet dữ liệu (ký tự); bỏ trống = theo độ dài nhãn */
  colWidths?: number[]
  /** cột chọn từ danh mục: mỗi mục thêm một sheet danh mục (cột A = giá trị hợp lệ, cột sau = tên) và ô chọn cho cột `col` của sheet dữ liệu */
  /** `also`: giá trị gõ tay cũng nhận (vd mã trần khi ô chọn ghi "Mã - Tên"), nối dưới danh sách nên ô chọn vẫn hiện `rows` trước */
  lists?: { col: number; sheet: string; title: string; header: Cell[]; rows: Cell[][]; also?: string[] }[]
}

/** Mã toàn số ghi dạng SỐ: người dùng gõ 10008728 vào ô thì Excel hiểu là số, danh sách để dạng chữ sẽ chặn oan. Mã có số 0 đầu / quá 15 số giữ chữ. */
export const catalogCell = (code: string): Cell => (/^[1-9]\d{0,14}$/.test(code) ? Number(code) : code)

const LIST_ROWS = 2000   // số dòng dữ liệu được gắn ô chọn
export function templateValidations(spec: TemplateSpec): ListValidation[] {
  const first = spec.header.length + 1
  return (spec.lists ?? []).filter(l => l.rows.length).map(l => {
    const c = XLSX.utils.encode_col(l.col)
    return { sheetIndex: 0, sqref: `${c}${first}:${c}${first + LIST_ROWS}`, source: `'${l.sheet}'!$A$2:$A$${l.rows.length + (l.also?.length ?? 0) + 1}`, title: l.title, error: `Chọn trong danh sách${l.also?.length ? ', hoặc gõ đúng mã' : ''} (sheet "${l.sheet}" của file mẫu)` }
  })
}

export function buildTemplateWorkbook(spec: TemplateSpec): XLSX.WorkBook {
  const labels = spec.header[0] ?? []
  const ws = XLSX.utils.aoa_to_sheet([...spec.header, ...sanitizeAoa(spec.data ?? [])])
  ws['!cols'] = labels.map((l, i) => ({ wch: spec.colWidths?.[i] ?? Math.max(12, Math.min(30, String(l).length + 2)) }))
  const firstDataRow = spec.header.length + 1
  const guideRows: Cell[][] = [
    [`${spec.title} — app chỉ đọc sheet ĐẦU TIÊN ("${spec.sheet}"), theo TÊN cột ở dòng 1${spec.header.length > 1 ? ' / dòng 2 (giữ nguyên 2 dòng này)' : ' (giữ nguyên dòng này)'}`],
    [],
    ...(labels.some(l => String(l).includes('*')) ? [['• Cột có dấu * là bắt buộc.']] : []),
    ...(spec.notes ?? []).map(n => [`• ${n}`]),
    ['• Điền dữ liệu từ dòng ' + firstDataRow + ' của sheet "' + spec.sheet + '". Chọn file xong app hiện bảng kiểm các vấn đề của file — chưa ghi gì cho tới khi bạn bấm Xác nhận.'],
  ]
  if (spec.examples?.length) {
    guideRows.push([], [`VÍ DỤ (chỉ để tham khảo — chép sang sheet "${spec.sheet}" từ dòng ${firstDataRow} rồi thay bằng dữ liệu thật):`], labels, ...spec.examples)
  }
  const guide = XLSX.utils.aoa_to_sheet(guideRows)
  guide['!cols'] = labels.map(() => ({ wch: 16 }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, spec.sheet)
  XLSX.utils.book_append_sheet(wb, guide, 'Hướng dẫn')
  for (const l of spec.lists ?? []) if (l.rows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([l.header, ...l.rows, ...(l.also ?? []).map(v => [catalogCell(v)])]), l.sheet)
  return wb
}

export function downloadTemplate(spec: TemplateSpec): Promise<SaveResult> {
  const validations = templateValidations(spec)
  return saveWorkbook(buildTemplateWorkbook(spec), spec.file, validations.length ? { validations } : undefined)
}
