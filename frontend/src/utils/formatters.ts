import { format, formatDistanceToNow, parseISO } from 'date-fns'
import { vi } from 'date-fns/locale'
import type { TransactionType, TransactionStatus, VehicleStatus, EmployeeStatus, StockStatus } from '@/types'

// Intl-based helpers — always display in Vietnam timezone (UTC+7) regardless of browser OS
const VN_TZ = 'Asia/Ho_Chi_Minh'

// Supabase TIMESTAMP columns return strings without TZ suffix (e.g. "2026-05-11T06:36:06.123").
// Without Z, new Date() treats them as LOCAL time — must force UTC by appending Z.
function toUtcDate(isoStr: string): Date {
  if (isoStr && !isoStr.endsWith('Z') && !/[+\-]\d{2}:?\d{2}$/.test(isoStr)) {
    return new Date(isoStr + 'Z')
  }
  return new Date(isoStr)
}

/**
 * MỐC DB → ms (UTC), khớp `utcMs()` của backend (utils/dates.ts). Chuỗi không offset là UTC (nghĩa đã ghi); ngày thuần
 * 'YYYY-MM-DD' theo chuẩn ES cũng là UTC nên đọc nguyên văn — KHÔNG đắp 'Z' (Safari / iOS trả NaN với "2026-12-07Z").
 * Dùng cho mọi phép TÍNH trên cột thời gian của DB (`production_date`, `import_date`, `*_at`); `new Date(chuỗi)` đọc theo
 * giờ máy ⇒ trình duyệt ở VN lệch 7 giờ (C45). NaN khi không đọc được.
 */
export function utcMs(v: string | Date | null | undefined): number {
  if (v instanceof Date) return v.getTime()
  if (!v) return NaN
  const s = String(v).trim().replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(s)
  return toUtcDate(s).getTime()
}

// ⚠️ WebKit/Safari (iOS: cả Safari LẪN Chrome iOS) NÉM `RangeError: date value is not finite`
// khi Intl.DateTimeFormat.format/formatToParts nhận Date NaN — Chromium thì trả "Invalid Date" im lặng.
// → MỌI formatter ngày PHẢI chặn ngày không hợp lệ trước khi gọi Intl/date-fns, nếu không 1 ô ngày
// null/rỗng làm SẬP CẢ TRANG trên iOS (đã dính trang Tồn kho). Trả '—' thay vì ném.
const INVALID = '—'
function vnParts(isoStr: string, opts: Intl.DateTimeFormatOptions): Record<string, string> | null {
  if (!isoStr) return null
  const d = toUtcDate(isoStr)
  if (isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat('en', { timeZone: VN_TZ, ...opts })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, p) => { acc[p.type] = p.value; return acc }, {})
}

// date-only strings (YYYY-MM-DD) — timezone-safe, use date-fns as usual
export function formatDate(dateStr: string, fmt = 'dd-MM-yyyy') {
  if (!dateStr) return INVALID
  const d = parseISO(dateStr)
  if (isNaN(d.getTime())) return INVALID
  return format(d, fmt, { locale: vi })
}

// Full UTC timestamp → date + time in Vietnam timezone
export function formatDateTime(isoStr: string) {
  const p = vnParts(isoStr, { day: '2-digit', month: '2-digit', year: 'numeric', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  if (!p) return INVALID
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}:${p.second}`
}

// Date portion of a UTC timestamp in Vietnam timezone (twoDigitYear for compact table cells)
export function formatTimestampDate(isoStr: string, twoDigitYear = false) {
  const p = vnParts(isoStr, { day: '2-digit', month: '2-digit', year: twoDigitYear ? '2-digit' : 'numeric' })
  if (!p) return INVALID
  return `${p.day}-${p.month}-${p.year}`
}

/** "từ lúc nào" gọn: hôm nay thì giờ:phút, ngày khác thì ngày/tháng — chỉ in giờ thì xe giữ cửa từ tháng trước trông như vừa vào. */
export function formatSince(isoStr: string) {
  const d = formatTimestampDate(isoStr)
  return d === formatTimestampDate(new Date().toISOString()) ? formatTimestampTime(isoStr, false) : d.slice(0, 5).replace('-', '/')
}

// Time portion of a UTC timestamp in Vietnam timezone
export function formatTimestampTime(isoStr: string, showSeconds = true) {
  const p = vnParts(isoStr, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', ...(showSeconds ? { second: '2-digit' } : {}) })
  if (!p) return INVALID
  return showSeconds ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`
}

export function formatTimeAgo(dateStr: string) {
  if (!dateStr) return INVALID
  const d = parseISO(dateStr)
  if (isNaN(d.getTime())) return INVALID
  return formatDistanceToNow(d, { addSuffix: true, locale: vi })
}

export function formatNumber(n: number) {
  return new Intl.NumberFormat('vi-VN').format(n)
}

export function formatWeight(kg: number) {
  if (kg >= 1000) return `${(kg / 1000).toFixed(1)}T`
  return `${kg}kg`
}

export function formatPercent(n: number, decimals = 1) {
  return `${n.toFixed(decimals)}%`
}

export const transactionTypeLabel: Record<TransactionType, string> = {
  INBOUND: 'Nhập kho',
  OUTBOUND: 'Xuất kho',
  TRANSFER: 'Chuyển vị trí',
  ADJUSTMENT: 'Điều chỉnh',
  CYCLE_COUNT: 'Kiểm kho',
}

export const transactionStatusLabel: Record<TransactionStatus, string> = {
  PENDING: 'Chờ xử lý',
  IN_PROGRESS: 'Đang thực hiện',
  COMPLETED: 'Hoàn thành',
  CANCELLED: 'Đã huỷ',
}

export const vehicleStatusLabel: Record<VehicleStatus, string> = {
  AVAILABLE: 'Khả dụng',
  IN_USE: 'Đang sử dụng',
  MAINTENANCE: 'Bảo dưỡng',
  EXPIRED: 'Hết hạn ĐK',
}

export const employeeStatusLabel: Record<EmployeeStatus, string> = {
  ACTIVE: 'Đang làm việc',
  INACTIVE: 'Nghỉ việc',
  ON_LEAVE: 'Đang nghỉ phép',
}

export const stockStatusLabel: Record<StockStatus, string> = {
  IN_STOCK: 'Đủ hàng',
  LOW_STOCK: 'Sắp hết',
  OUT_OF_STOCK: 'Hết hàng',
}

export function getLocationCode(location: { zone: string; row: string; shelf: string; bin: string }) {
  return `${location.zone}-${location.row}.${location.shelf}.${location.bin}`
}

export const inboundOrderStatusLabel: Record<string, string> = {
  OPEN:      'Đang mở',
  COMPLETED: 'Hoàn thành',
}

export const palletStatusLabel: Record<string, string> = {
  IN_STOCK:    'Trong kho',
  EXPORTED:    'Đã xuất',
  TRANSFERRED: 'Đã chuyển',
  PARTIAL:     'Xuất một phần',
}

// ─── Biển số xe & SĐT (chuẩn hóa + validate dùng chung toàn app) ───────────────
// Biển số: viết hoa, CHỈ chữ+số (bỏ mọi ký tự đặc biệt/khoảng trắng). VD: 30H1234, 30H12345, CD1234.
export function normalizeLicensePlate(s: string): string {
  return (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}
export function isValidLicensePlate(s: string): boolean {
  return /^[A-Z0-9]+$/.test((s ?? '').trim())
}
// SĐT: chỉ chữ số, tối đa 10 (chuẩn hóa khi gõ); hợp lệ = đúng 10 chữ số.
export function normalizePhone(s: string): string {
  return (s ?? '').replace(/\D/g, '').slice(0, 10)
}
export function isValidPhone(s: string): boolean {
  return /^\d{10}$/.test((s ?? '').trim())
}
