// File mẫu "Nhập upload" (27/12): 13 cột theo bảng của người dùng + Kho xuất · Kho nhận · Vị trí nhập · Ngày. Ví dụ và danh sách chọn lấy từ danh mục thật.
import { apiClient } from '@/api/client'
import { downloadTemplate } from '@/utils/excelTemplate'
import type { TransportCompany } from '@/types'

const HEADER = ['Material *', 'Tên gọi tắt', 'Số lượng *', 'Lot quy đổi *', 'Date *', 'Doc.Header Text', 'Phieu_xuat *', 'Lot', 'NCC *', 'Kho xuất', 'Kho nhận *', 'Vị trí nhập *', 'Ngày']
const COL = { ncc: 8, source: 9, wh: 10, loc: 11 }
const LOC_MAX = 1000   // danh sách chọn bị cắt thì khoá luôn ô hợp lệ ngoài danh sách ⇒ kho quá nhiều ô thì không gắn
const vnDay = (shift = 0) => new Date(Date.now() + shift * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).split('-').reverse().join('.')

type Wh = { id: string; code?: string | null; name: string }
export async function downloadInboundUploadTemplate(o: { warehouse?: Wh; /** kho được nhận hàng */ warehouses: Wh[]; /** mọi kho, cho cột Kho xuất */ sources: Wh[]; nccs: TransportCompany[]; category?: string }) {
  const get = async <T,>(url: string, params: Record<string, unknown>) => (await apiClient.get(url, { params })).data.data as T
  const wh = o.warehouse
  const [locs, mats] = await Promise.all([
    wh ? get<{ location_code: string; categories: string[] | null }[]>('/masterdata/locations', { warehouse_id: wh.id, view: 'lite', limit: LOC_MAX }) : Promise.resolve([]),
    o.category ? get<{ material_code: string; short_name: string | null }[]>('/masterdata/materials', { category: o.category, goods_only: 1, limit: 2 }) : Promise.resolve([]),
  ])
  const nccs = o.nccs.filter(c => c.code)
  // danh sách chọn = mọi ô của kho (một file trộn được nhiều loại hàng); ví dụ thì lấy ô nhận đúng loại của mã ví dụ
  const fit = locs.filter(l => !!o.category && !!l.categories?.includes(o.category))
  const rowsOf = (a: Wh[]) => ({ rows: a.map(w => [w.name, w.code ?? '']), also: a.flatMap(w => (w.code && w.code !== w.name ? [w.code] : [])) })
  const nccLabel = (c: TransportCompany) => `${c.code} - ${c.name}`   // máy chủ đọc lại đúng dạng này (utils/nameResolver)
  const source = o.sources.find(w => w.id !== wh?.id)
  const issue = vnDay().replace(/^(\d\d)\.(\d\d)\.\d\d(\d\d)$/, '$1$2$3')
  const example = (i: number) => [mats[i]?.material_code ?? 'Mã hàng', mats[i]?.short_name ?? 'Tên hàng', [2780, 1200][i], ['04', '12'][i], vnDay(-20 - i), '', `${issue}_NVL`, ['4', '12'][i],
    nccs.length ? nccLabel(nccs[i] ?? nccs[0]) : 'Mã NCC', source?.name ?? '', wh?.name ?? 'Tên kho nhận', (fit[i] ?? fit[0] ?? locs[0])?.location_code ?? 'Mã vị trí', vnDay()]
  return downloadTemplate({
    file: 'mau_nhap_upload.xlsx', sheet: 'Nhập upload', header: [HEADER], title: 'NHẬP UPLOAD — tạo tem và nhập kho từ file Excel',
    notes: [
      'Mỗi dòng là một mã + một lot + một ngày sản xuất. App tự chia pallet theo quy cách của mã; sửa lại được trước khi tạo tem.',
      'Số lượng theo đơn vị gốc của mã (KG, cái…), không phải số thùng / bao.',
      'Lot quy đổi là lot in trên tem (4 được hiểu là 04). Date là ngày sản xuất, dạng 11.12.2026 hoặc ô ngày của Excel.',
      'NCC: chọn "Mã - Tên" trong ô, hoặc gõ mã. Kho xuất, Kho nhận: chọn tên, hoặc gõ mã. Kho xuất chỉ để tra cứu, app không trừ tồn kho xuất.',
      'Vị trí nhập phải thuộc kho nhận, đúng loại hàng và còn chỗ. Sai ở bất kỳ dòng nào thì cả file không được ghi.',
      'Ngày là ngày hàng vào kho; để trống là hôm nay, không nhận ngày tương lai.',
      'Các dòng cùng Phieu_xuat, Kho xuất, Kho nhận và Ngày thành một lô.',
    ],
    examples: [example(0), example(1)],
    colWidths: [14, 30, 12, 12, 13, 18, 18, 8, 30, 22, 22, 18, 13],
    lists: [
      { col: COL.ncc, sheet: 'NCC', title: 'NCC', header: ['NCC (Mã - Tên)', 'Mã NCC', 'Tên NCC'], rows: nccs.map(c => [nccLabel(c), c.code ?? '', c.name]), also: nccs.map(c => c.code ?? '') },
      { col: COL.source, sheet: 'Kho xuất', title: 'Kho xuất', header: ['Tên kho', 'Mã kho'], ...rowsOf(o.sources) },
      { col: COL.wh, sheet: 'Kho nhận', title: 'Kho nhận', header: ['Tên kho', 'Mã kho'], ...rowsOf(o.warehouses) },
      ...(wh && locs.length < LOC_MAX ? [{ col: COL.loc, sheet: 'Vị trí', title: 'Vị trí nhập', header: [`Vị trí của ${wh.name}`], rows: locs.map(l => [l.location_code]) }] : []),
    ],
  })
}
