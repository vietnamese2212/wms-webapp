// Số thứ tự lớn nhất của các mã cùng tiền tố (`${prefix}NN`) — MỘT chỗ cho mọi cửa cấp số phiếu (phiếu nhập,
// phiếu nhập nhóm, phiếu trả). Đua nhau thì người sau dính unique ⇒ caller tự thử lại.
//
// Vì sao phân trang (10/12, rà Gemini IN-05): bản cũ đọc `.ilike(prefix%)` trần ⇒ PostgREST cắt ÂM THẦM ở 1.000 dòng.
// Staging đã có kho 555 phiếu / ngày; ngày gấp đôi là `maxSeq` không thấy số > 1.000 ⇒ mọi lần tạo trùng mã,
// hết lượt thử ⇒ kho kẹt 409 cả ngày. Giữ NGUYÊN luật đọc số (parseInt phần sau tiền tố, bỏ mã không phải số).
import { db } from '../lib/supabase'
import { fetchAllRowsParallel } from './pagination'

export function maxSeqOf(codes: (string | null | undefined)[], prefix: string): number {
  return codes.reduce((max: number, c) => {
    const n = parseInt(String(c ?? '').slice(prefix.length), 10)
    return isNaN(n) ? max : Math.max(max, n)
  }, 0)
}

// Mỗi sổ đánh số khai MỘT dòng ở đây (client có kiểu ⇒ sai tên bảng / cột là lỗi tsc).
const READERS = {
  ProductionImport: (p: string) => fetchAllRowsParallel(() => db.from('ProductionImport').select('id, import_code').ilike('import_code', `${p}%`).order('id')).then(r => r.map(x => x.import_code as string | null)),
  inbound_receipts: (p: string) => fetchAllRowsParallel(() => db.from('inbound_receipts').select('id, receipt_code').ilike('receipt_code', `${p}%`).order('id')).then(r => r.map(x => x.receipt_code as string | null)),
  inbound_return: (p: string) => fetchAllRowsParallel(() => db.from('inbound_return').select('id, return_code').ilike('return_code', `${p}%`).order('id')).then(r => r.map(x => x.return_code as string | null)),
} as const
const COLS = { ProductionImport: 'import_code', inbound_receipts: 'receipt_code', inbound_return: 'return_code' } as const
export type SeqTable = keyof typeof READERS

export async function maxSeqFor<T extends SeqTable>(table: T, _col: (typeof COLS)[T], prefix: string): Promise<number> {
  return maxSeqOf(await READERS[table](prefix), prefix)
}
