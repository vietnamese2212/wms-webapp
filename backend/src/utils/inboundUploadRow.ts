// ĐỌC MỘT DÒNG FILE "NHẬP UPLOAD" (27/12) — hàm thuần: ô Excel → giá trị đã chuẩn hoá + câu lỗi. Tra danh mục nằm ở services/inboundUpload.ts.
import type { FieldDef } from './excelHeader'
import { parseVnNumber } from './vnNumber'
import { parseExcelDate } from './excelCells'
import { isDay } from './dates'

// Bí danh gồm đúng tên cột trong bảng Excel người dùng đang dùng (Material · Lot quy đổi · Date · Phieu_xuat …)
export const UPLOAD_FIELDS: FieldDef[] = [
  { key: 'material_code',    label: 'Material',        aliases: ['ma hang', 'ma', 'ma nvl', 'material code'], required: true },
  { key: 'short_name',       label: 'Tên gọi tắt',     aliases: ['ten hang', 'ten goi tat', 'ten'] },
  { key: 'qty',              label: 'Số lượng',        aliases: ['so luong', 'sl', 'qty', 'quantity'], required: true },
  { key: 'lot_conv',         label: 'Lot quy đổi',     aliases: ['lot quy doi'] },
  { key: 'production_date',  label: 'Date',            aliases: ['nsx', 'ngay san xuat'], required: true },
  { key: 'doc_header',       label: 'Doc.Header Text', aliases: ['doc header text', 'header text'] },
  { key: 'issue_no',         label: 'Phieu_xuat',      aliases: ['phieu xuat', 'so phieu xuat'], required: true },
  { key: 'lot',              label: 'Lot',             aliases: ['lo', 'so lot'] },
  { key: 'ncc',              label: 'NCC',             aliases: ['ma ncc', 'nha cung cap', 'vendor'], required: true },
  { key: 'source_warehouse', label: 'Kho xuất',        aliases: ['kho xuat'] },
  { key: 'warehouse',        label: 'Kho nhận',        aliases: ['kho nhan', 'kho nhap'], required: true },
  { key: 'location',         label: 'Vị trí nhập',     aliases: ['vi tri nhap', 'vi tri'], required: true },
  { key: 'import_date',      label: 'Ngày',            aliases: ['ngay', 'ngay nhap', 'ngay nhap kho'] },
]

/** Lot trên tem: "4" ⇒ "04" (Excel hay nuốt số 0 đầu); chữ in hoa. Ký tự ngoài [A-Z0-9.-] ⇒ null (dấu _ ; và khoảng trắng phá cấu trúc tem). */
export function normLot(v: unknown): string | null {
  const s = String(v ?? '').trim().toUpperCase()
  if (!s || s.length > 12 || !/^[A-Z0-9.-]+$/.test(s)) return null
  return /^\d$/.test(s) ? `0${s}` : s
}

/** Ngày trong file: ô ngày Excel, dd.mm.yyyy, dd/mm/yyyy, dd-mm-yyyy hoặc yyyy-mm-dd. Dạng khác (07/12/26, "tháng 12") hoặc năm trước 2000
 *  (ô chỉ gõ 2026 thì Excel hiểu là một ngày năm 1905) ⇒ null, không đoán. */
export function uploadDay(v: unknown): string | null {
  if (typeof v !== 'number' && !/^(\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})$/.test(String(v ?? '').trim())) return null
  const d = parseExcelDate(v)
  return d && isDay(d) && d >= '2000-01-01' ? d : null
}

/** Số gõ dạng CHỮ kiểu Mỹ "1,900" / "1,900.50": bộ đọc chung hiểu phẩy là thập phân (1,9), ghi sai cả nghìn lần mà không báo ⇒ ở cửa này chặn, không đoán. */
const usStyleQty = (v: unknown): boolean => typeof v !== 'number' && /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(String(v ?? '').replace(/\s/g, ''))

export type UploadRow = {
  row: number; material_code: string; qty: number; lot: string; lot_raw: string | null; production_date: string
  doc_header: string | null; issue_no: string; ncc: string; source_warehouse: string; warehouse: string; location: string; import_date: string
}
const txt = (v: unknown) => String(v ?? '').trim()

/** `today` = ngày Việt Nam hiện tại — cột Ngày trống thì là hôm nay (user chốt 27/12). */
export function readUploadRow(r: Record<string, unknown>, row: number, today: string): { value: UploadRow | null; errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = []
  const at = (m: string) => errors.push(`Dòng ${row} — ${m}`)
  const material_code = txt(r.material_code)
  if (!material_code) at('thiếu mã hàng (Material)')
  const qty = parseVnNumber(r.qty)
  if (txt(r.qty) === '') at('thiếu Số lượng')
  else if (usStyleQty(r.qty)) at(`Số lượng "${txt(r.qty)}" không rõ là hàng nghìn hay số lẻ — gõ 1900 hoặc 1.900, số lẻ gõ 1,9`)
  else if (qty == null || !(qty > 0)) at(`Số lượng "${txt(r.qty)}" không hợp lệ`)
  const rawConv = txt(r.lot_conv), rawLot = txt(r.lot)
  const lot = normLot(rawConv || rawLot), fromLot = normLot(rawLot)
  if (!rawConv && !rawLot) at('thiếu Lot quy đổi')
  else if (!lot) at(`Lot "${rawConv || rawLot}" không in được lên tem — chỉ dùng chữ, số, dấu chấm, gạch ngang (tối đa 12 ký tự)`)
  else if (rawConv && rawLot && fromLot !== lot) warnings.push(`Dòng ${row} — Lot quy đổi "${rawConv}" khác Lot "${rawLot}" — tem dùng "${lot}"`)
  const production_date = uploadDay(r.production_date)
  if (!txt(r.production_date)) at('thiếu Date (ngày sản xuất)')
  else if (!production_date) at(`Date "${txt(r.production_date)}" không đọc được — ghi dạng 07.12.2026`)
  const import_date = txt(r.import_date) ? uploadDay(r.import_date) : today
  if (!import_date) at(`Ngày "${txt(r.import_date)}" không đọc được — ghi dạng 27.12.2026`)
  else if (import_date > today) at(`Ngày ${vnDay(import_date)} là ngày tương lai`)
  if (production_date && import_date && production_date > import_date) at(`Date ${vnDay(production_date)} sau ngày nhập kho ${vnDay(import_date)}`)
  const issue_no = txt(r.issue_no).replace(/\s+/g, ' ')
  if (!issue_no) at('thiếu Phieu_xuat')
  else if (issue_no.length > 60) at('Phieu_xuat dài quá 60 ký tự')
  const ncc = txt(r.ncc), warehouse = txt(r.warehouse), location = txt(r.location)
  if (!ncc) at('thiếu NCC — bắt buộc để tạo tem')
  if (!warehouse) at('thiếu Kho nhận')
  if (!location) at('thiếu Vị trí nhập')
  const doc_header = txt(r.doc_header).slice(0, 200) || null
  if (errors.length || qty == null || !lot || !production_date || !import_date) return { value: null, errors, warnings }
  return { value: { row, material_code, qty: Math.round(qty * 1000) / 1000, lot, lot_raw: rawLot || null, production_date, doc_header, issue_no, ncc,
    source_warehouse: txt(r.source_warehouse), warehouse, location, import_date }, errors, warnings }
}

export const vnDay = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/')
