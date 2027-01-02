import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { temSegLabels } from '@/utils/cargoCategory'
import { PrintArea } from '@/components/shared/PrintArea'
import { toDisplayDate, temQtyText } from '@/utils/palletLabelCode'
import type { MatUnits } from '@/utils/qtyUnits'

// ─── Dữ liệu 1 tem ────────────────────────────────────────────
export type LabelData = {
  key: string
  qr: string            // chuỗi QR — mã hóa NGUYÊN VĂN pallet_code (V1 `_` hoặc V2 `;`)
  dateDisplay: string   // NSX dd/MM/yyyy
  materialCode: string
  materialId?: string
  nmsx: string
  category: string      // Loại hàng (Thành phẩm / POSM / Thùng / Giấy…)
  fullName: string
  shortName: string
  qty: number | ''      // số theo đơn vị GỐC; chữ in trên tem qua temQtyText(qty, units)
  units?: MatUnits | null   // đơn vị của mã — thiếu thì tem in số trần
  cycle: string
  machine: string
  seq: string
  batch?: string          // tem V2 (`;`): mã lô (khớp kế toán); rỗng với V1
  expiryDisplay?: string  // tem V2: HSD dd/MM/yyyy; rỗng với V1
  /** hàng NCC (cờ is_ncc_goods của Loại kho tại kho giữ pallet, vd RM01): ô lớn in "Lot" · "NCC" thay "Chu kỳ" · "Máy" (user 18/11).
   *  Chỗ dựng dữ liệu tự tra cờ theo kho (useIsNccAt) — component tem không biết kho. */
  isNcc?: boolean
  nccName?: string        // tên NCC để HIỂN THỊ (QR vẫn mang mã NCC ở đoạn 4)
}

// Dựng chuỗi QR / mã lô khi sinh tem: MỘT nguồn ở utils/palletLabelCode.ts (hàm thuần, có test đối chiếu parseInboundQR).
export { toDdmmyy, toDisplayDate, toYymmdd, clean, buildQR, buildBatchV2, buildQRv2 } from '@/utils/palletLabelCode'
/**
 * Số MẺ tối đa trong 1 ca sản xuất (đoạn 6 của tem V2). Khai ở đây làm MỘT NGUỒN cho ô chọn Mẻ
 * bên trang In tem — trước 14/08 con số 10 nằm thẳng trong JSX của form, sửa phải mò trong UI.
 */
export const MAX_BATCH_NO = 10
export const batchNoOptions = (): string[] => Array.from({ length: MAX_BATCH_NO }, (_, i) => String(i + 1))

// Bóc các trường hiển thị từ 1 mã pallet, đúng cả 2 format (khớp backend qrParser).
// QR ảnh luôn mã hóa nguyên văn pallet_code nên scan không phụ thuộc hàm này — đây chỉ để in phần CHỮ.
export interface CodeFields {
  format: 'v1' | 'v2'
  dateDisplay: string    // NSX dd/MM/yyyy
  materialCode: string
  batch: string          // '' với V1
  expiryDisplay: string  // '' với V1
  nmsx: string           // '' với V2
  cycle: string          // '' với V2
  machine: string
  seq: string
}
const V2_BATCH_RE = /^[A-Z0-9]{2}\d{6}([A-Z])(\d{3})(\.\d+)?$/i
export function parseCodeFields(code: string): CodeFields {
  const s = String(code ?? '').trim()
  if (s.includes(';')) {
    const p = s.split(';').map(x => x.trim())   // Mã hàng;QA;Mã lô;NSX;HSD;Mẻ;Giờ:Phút
    const batch = p[2] ?? ''
    const m = V2_BATCH_RE.exec(batch)
    return {
      format: 'v2',
      dateDisplay: p[3] ?? '',                  // NSX đã là dd/mm/yyyy
      materialCode: p[0] ?? '',
      batch,
      expiryDisplay: p[4] ?? '',
      nmsx: '',
      cycle: '',
      machine: m ? m[1].toUpperCase() : '',
      seq: m ? m[2] : '',
    }
  }
  const parts = s.split('_')
  const ddmmyy = parts[0] ?? ''
  const iso = ddmmyy.length === 6 ? `20${ddmmyy.slice(4, 6)}-${ddmmyy.slice(2, 4)}-${ddmmyy.slice(0, 2)}` : ''
  return {
    format: 'v1',
    dateDisplay: iso ? toDisplayDate(iso) : (ddmmyy ? '—' : ''),
    materialCode: parts[1] ?? '',
    batch: '',
    expiryDisplay: '',
    nmsx: parts[5] ?? '',
    cycle: parts[2] ?? '',
    machine: parts[3] ?? '',
    seq: parts[4] ?? '',
  }
}

// Dựng LabelData từ 1 mã pallet (QR) + tra cứu tên/loại nếu có
export function qrToLabel(qr: string, mat?: { id?: string; material_description?: string | null; short_name?: string | null; category?: string | null } & MatUnits | null, qty?: number | null,
  ncc?: { isNcc: boolean; nccName?: string }): LabelData {
  const f = parseCodeFields(qr)
  return {
    isNcc: ncc?.isNcc ?? false,
    nccName: ncc?.nccName ?? '',
    key: qr, qr,
    dateDisplay: f.dateDisplay || '—',
    materialCode: f.materialCode,
    materialId: mat?.id,
    nmsx: f.nmsx,
    category: mat?.category ?? '',
    fullName: mat?.material_description ?? '',
    shortName: mat?.short_name ?? '',
    qty: qty ?? '',
    units: mat,
    cycle: f.cycle,
    machine: f.machine,
    seq: f.seq,
    batch: f.batch || undefined,
    expiryDisplay: f.expiryDisplay || undefined,
  }
}

// ─── QR ảnh (dataURL — in ổn định) ────────────────────────────
export function QRImg({ value, px = 320 }: { value: string; px?: number }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let alive = true
    QRCode.toDataURL(value, { margin: 0, width: px, errorCorrectionLevel: 'M' })
      .then(d => { if (alive) setSrc(d) })
      .catch(() => { if (alive) setSrc('') })
    return () => { alive = false }
  }, [value, px])
  return src ? <img src={src} alt={value} className="h-full w-full object-contain" /> : <div className="h-full w-full bg-slate-100" />
}

// ─── 1 tem (1/4 A4 = 105mm × 148.5mm) ─────────────────────────
export function PalletLabel({ d }: { d: LabelData }) {
  return (
    <div className="pl-label flex flex-col border border-dashed border-slate-300 p-[3.5mm] overflow-hidden">
      {/* QR — chiếm phần lớn (hút khoảng trống thừa), căn giữa */}
      <div className="flex-1 min-h-0 flex items-center justify-center">
        <div className="h-[88mm] w-[88mm] max-h-full max-w-full"><QRImg value={d.qr} px={520} /></div>
      </div>

      {/* Thông tin — 2 cột, gọn sát (không stretch) */}
      <div className="mt-[1mm] shrink-0 flex flex-col text-[9.5pt] leading-[1.25] text-black border-t border-black pt-[1mm]">
        <div className="grid grid-cols-2 gap-x-[3mm]">
          <div className="space-y-[0.8mm] min-w-0">
            <p className="truncate"><span className="font-semibold">Ngày</span>: {d.dateDisplay}</p>
            <p className="truncate"><span className="font-semibold">Mã</span>: {d.materialCode}</p>
            {d.batch
              ? <p className="truncate"><span className="font-semibold">Mã lô</span>: {d.batch}</p>
              : <p className="truncate"><span className="font-semibold">NMSX</span>: {d.nmsx || '—'}</p>}
            <p className="break-words"><span className="font-semibold">Số lượng</span>: {temQtyText(d.qty, d.units)}</p>
          </div>
          <div className="space-y-[0.8mm] min-w-0">
            <p className="truncate"><span className="font-semibold">Loại hàng</span>: {d.category || '—'}</p>
            {d.expiryDisplay && <p className="truncate"><span className="font-semibold">HSD</span>: {d.expiryDisplay}</p>}
            <p className="line-clamp-3"><span className="font-semibold">Tên gọi tắt</span>: {d.shortName || '—'}</p>
          </div>
        </div>
        {/* Thời gian — chừa chỗ viết tay */}
        <div className="mt-[1mm] border-t border-dashed border-slate-400 pt-[1.2mm] text-[10pt]">
          <p className="flex items-end gap-1">Thời gian từ
            <span className="inline-block flex-1 border-b border-black" />đến
            <span className="inline-block flex-1 border-b border-black" />
          </p>
          <p className="mt-[2mm] flex items-end gap-1"><span className="font-semibold">Kiểm tra</span>:
            <span className="inline-block flex-1 border-b border-black" />
          </p>
        </div>
      </div>

      {/* Footer lớn — 3 cột tiêu đề + giá trị. Ô giá trị CHIỀU CAO CỐ ĐỊNH → mọi tem cùng cỡ (không resize) */}
      {d.batch ? (
        // Tem V2 (`;`) không có Chu kỳ/NCC → 2 ô lớn: Máy · Số pallet
        <div className="mt-[1.5mm] grid grid-cols-2 shrink-0 border-t-2 border-black text-center">
          <div className="border-r border-black flex flex-col">
            <div className="text-[8pt] font-semibold leading-tight">Máy</div>
            <div className="h-[9mm] flex items-center justify-center overflow-hidden text-[24pt] font-bold leading-none">{d.machine || '—'}</div>
          </div>
          <div className="flex flex-col">
            <div className="text-[8pt] font-semibold leading-tight">Số pallet</div>
            <div className="h-[9mm] flex items-center justify-center overflow-hidden text-[24pt] font-bold leading-none">{Number(d.seq) || d.seq || '—'}</div>
          </div>
        </div>
      ) : (
      <div className="mt-[1.5mm] grid grid-cols-3 shrink-0 border-t-2 border-black text-center">
        <div className="border-r border-black flex flex-col">
          <div className="text-[8pt] font-semibold leading-tight">{temSegLabels(!!d.isNcc).cycle}</div>
          <div className="h-[9mm] flex items-center justify-center overflow-hidden text-[24pt] font-bold leading-none">{d.cycle || '—'}</div>
        </div>
        {d.isNcc ? (
          <div className="border-r border-black flex flex-col">
            {/* kèm MÃ NCC: tên dài bị cắt ở 2 dòng, hai công ty cùng mở đầu "CÔNG TY TNHH…" + cùng "Số pallet 1" thì nhìn y nhau */}
            <div className="text-[8pt] font-semibold leading-tight truncate px-0.5">{temSegLabels(true).machine}{d.nccName && d.machine ? ` ${d.machine}` : ''}</div>
            <div className="h-[9mm] flex items-center justify-center overflow-hidden px-0.5">
              <span className="text-[11pt] font-bold leading-[1.05] line-clamp-2" title={d.nccName || d.machine || undefined}>{d.nccName || d.machine || '—'}</span>
            </div>
          </div>
        ) : (
          <div className="border-r border-black flex flex-col">
            <div className="text-[8pt] font-semibold leading-tight">Máy</div>
            <div className="h-[9mm] flex items-center justify-center overflow-hidden text-[24pt] font-bold leading-none">{d.machine || '—'}</div>
          </div>
        )}
        <div className="flex flex-col">
          <div className="text-[8pt] font-semibold leading-tight">Số pallet</div>
          <div className="h-[9mm] flex items-center justify-center overflow-hidden text-[24pt] font-bold leading-none">{Number(d.seq) || d.seq}</div>
        </div>
      </div>
      )}
    </div>
  )
}

/** Chia tem theo tờ A4: 4 tem / tờ */
export const chunkLabels = (labels: LabelData[]): LabelData[][] =>
  Array.from({ length: Math.ceil(labels.length / 4) }, (_, i) => labels.slice(i * 4, i * 4 + 4))

// CSS in — chỉ in vùng .pl-print-area, mỗi tem 1/4 A4, 4 tem/A4
export const PALLET_PRINT_CSS = `
  .pl-label { width: 105mm; height: 148.5mm; box-sizing: border-box; }
  .pl-sheet { box-sizing: border-box; }
  .pl-print-area { position: fixed; left: -99999px; top: 0; }   /* fixed: giấu ngoài màn mà không làm trang dài ra (vùng in ở <body>, C120) */
  @media print {
    html, body { margin: 0 !important; padding: 0 !important; }
    body * { visibility: hidden !important; }
    .pl-print-area, .pl-print-area * { visibility: visible !important; }
    .pl-print-area { position: absolute !important; left: 0 !important; top: 0 !important; width: 210mm; margin: 0 !important; padding: 0 !important; }
    .pl-print-area > * { margin: 0 !important; }
    .pl-sheet { width: 210mm; height: 297mm; box-shadow: none !important; overflow: hidden; page-break-after: always; break-after: page; }
    .pl-sheet:last-child { page-break-after: auto; break-after: auto; }
    .pl-label { border-style: solid !important; }
    @page { size: A4 portrait; margin: 0; }
  }
`

// Vùng IN ẩn off-screen — đặt 1 lần trong trang, đổ `labels` rồi printWhenReady(labels.length). Vẽ qua PrintArea (portal vào <body>, C120).
export function PalletPrintArea({ labels }: { labels: LabelData[] }) {
  const sheets = useMemo(() => chunkLabels(labels), [labels])
  return (
    <PrintArea>
      {sheets.map((sheet, si) => (
        <div key={si} className="pl-sheet grid grid-cols-2 grid-rows-2 overflow-hidden bg-white" style={{ width: '210mm', height: '297mm' }}>
          {sheet.map(d => <PalletLabel key={d.key} d={d} />)}
        </div>
      ))}
    </PrintArea>
  )
}
