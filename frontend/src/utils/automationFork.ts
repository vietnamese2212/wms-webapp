// AUTOMATION › Xe nâng (31/12): camera thấy pallet ở đâu, app đang ghi ở đâu, và việc cần làm. Kết luận do máy chủ tính (20261231_automation_fork.sql), ở đây chỉ đặt tên và bày ra Excel.
import type { ForkRow, ForkVerdict } from '@/api/automationFork'
import type { WrapMat } from '@/api/automationWrap'
import type { BadgeTone } from '@/components/shared/StatusBadge'
import { formatDate, formatTimestampDate, formatTimestampTime, utcMs } from './formatters'
import { wrapPassTem } from './automationWrap'

export const FORK_VERDICT: Record<ForkVerdict, { label: string; tone: BadgeTone; tip: string }> = {
  NEW: { label: 'Chưa nhập', tone: 'amber', tip: 'Pallet chưa có trong tồn kho, cần nhập vào đúng ô camera thấy' },
  MOVE: { label: 'Khác vị trí', tone: 'amber', tip: 'App đang ghi pallet ở ô khác với ô camera thấy' },
  NOLOC: { label: 'Chưa rõ vị trí', tone: 'amber', tip: 'Camera không thấy nhãn vị trí, hoặc thấy hai nhãn sát ngang nhau' },
  PICK: { label: 'Nhiều tem', tone: 'amber', tip: 'Trên pallet có từ hai tem khác nhau, cần chọn đúng tem' },
  NOTEM: { label: 'Không đọc được tem', tone: 'red', tip: 'Có pallet được hạ xuống mà camera không đọc được tem' },
  BADTEM: { label: 'Tem sai mẫu', tone: 'red', tip: 'Mã đọc được không đúng mẫu tem pallet' },
  NOMAT: { label: 'Mã hàng lạ', tone: 'red', tip: 'Mã hàng trên tem chưa có trong danh mục Mã hàng' },
  BADLOC: { label: 'Nhãn vị trí lạ', tone: 'red', tip: 'Nhãn này không có trong danh mục vị trí của kho' },
  OTHER_WH: { label: 'Tồn của kho khác', tone: 'red', tip: 'Pallet đang là tồn của kho khác, phải nhận qua phiếu chuyển kho' },
  GONE: { label: 'Đã xuất mà còn trong kho', tone: 'red', tip: 'App ghi pallet đã xuất hết, nhưng camera thấy nó đang nằm ở một ô' },
  OUT: { label: 'Đã xuất', tone: 'slate', tip: 'Pallet đã xuất hết khỏi tồn, đặt ở chỗ không phải ô kho (đem lên xe)' },
  SAME: { label: 'Khớp', tone: 'green', tip: 'App đang ghi đúng ô camera thấy' },
  DONE: { label: 'Đã ghi', tone: 'blue', tip: 'Đã ghi vào tồn' },
  OLD: { label: 'Có lượt sau', tone: 'slate', tip: 'Camera đã thấy pallet này ở lần khác sau đó, xem lần mới nhất' },
  CHANGED: { label: 'Đã chuyển sau đó', tone: 'slate', tip: 'Sau khi camera thấy, có người đã chuyển pallet sang ô khác' },
  SKIP: { label: 'Bỏ qua', tone: 'slate', tip: 'Người dùng đã bỏ qua dòng này' },
  GAP: { label: 'Không theo dõi', tone: 'slate', tip: 'Camera tắt hoặc mất hình trong quãng này' },
}
/** Các kết luận còn chờ người làm. */
export const FORK_TODO: ForkVerdict[] = ['NEW', 'MOVE', 'NOLOC', 'PICK', 'NOTEM', 'BADTEM', 'NOMAT', 'BADLOC', 'OTHER_WH', 'GONE']
export const FORK_ACTION = { RECEIVE: 'Đã nhập', MOVE: 'Đã chuyển', SAME: 'Khớp' } as const
export const forkLabel = (r: Pick<ForkRow, 'verdict' | 'action'>) => (r.verdict === 'DONE' && r.action ? FORK_ACTION[r.action] : FORK_VERDICT[r.verdict].label)
/** Nút của dòng: ghi thẳng một chạm (`go`), mở ra chọn thêm (`fix`), hoặc không có gì để ghi. */
export const forkButton = (v: ForkVerdict): { kind: 'go' | 'fix'; label: string } | null =>
  v === 'NEW' ? { kind: 'go', label: 'Nhập kho' } : v === 'MOVE' ? { kind: 'go', label: 'Chuyển' } : v === 'NOLOC' || v === 'BADLOC' ? { kind: 'fix', label: 'Chọn vị trí' } : v === 'PICK' || v === 'NOTEM' ? { kind: 'fix', label: 'Chọn tem' } : null
/** Lượt mà máy được tự ghi: đặt pallet thật, đọc chắc, chưa từng bị từ chối, còn mới (máy chủ kiểm lại đúng luật này). */
export const forkAuto = (r: ForkRow, now: number) => r.kind === 'move' && r.sure && (r.verdict === 'NEW' || r.verdict === 'MOVE') && !r.error_code && now - utcMs(r.end_at) < 25 * 60_000

/** Tự ghi bị lỗi: lỗi tự hết (mất mạng, đang bận, máy chủ trục trặc) thì thử lại sau 5, 15, 45 giây; bị từ chối thật hoặc hết lượt thử thì thôi, chờ người (null). */
export const forkRetryMs = (tries: number, err: { status?: number; code?: string }) => {
  const passing = !err.status || err.status >= 500 || err.status === 429 || err.code === 'BUSY' || err.code === 'DUPLICATE'
  return passing && tries <= 3 ? 5_000 * 3 ** (tries - 1) : null
}
/** Trạm đọc từ ngày nào: trước 12 giờ trưa thì lấy cả hôm qua, để lượt hạ sát 0 giờ của ca đêm không biến mất. */
export const forkFromDay = (now: number) => new Date(now + (7 - 12) * 3600_000).toISOString().slice(0, 10)

const at = (iso: string) => `${formatTimestampDate(iso)} ${formatTimestampTime(iso)}`
export function forkSheet(rows: ForkRow[], mats: Record<string, WrapMat | null>) {
  return rows.map(r => {
    const { shared } = wrapPassTem(r.codes)
    return {
      'Kho': r.warehouse_name ?? '', 'Camera': r.station_code, 'Giờ': at(r.end_at), 'Loại': r.kind === 'move' ? 'Đặt pallet' : r.kind === 'seen' ? 'Thấy khi đi qua' : 'Không theo dõi', 'Kết luận': forkLabel(r),
      'Mã tem': r.pallet_code ?? r.codes.map(c => c.t).join(' + '), 'Mã hàng': r.material_code ?? '', 'Tên hàng': (r.material_code && mats[r.material_code]?.short_name) || '', 'NSX': shared.nsx ? formatDate(shared.nsx) : '', 'Chu kỳ': shared.cyc ?? '',
      'Lấy ở': r.from_code ?? '', 'Camera thấy ở': r.loc_code ?? (r.choices ?? []).join(' hoặc '), 'App ghi trước đó': r.book_code ?? '', 'Đọc chắc': r.sure ? 'Có' : 'Không', 'Ghi chú của máy': r.why ?? '',
      'Người ghi': r.acted_name ? r.acted_name + (r.auto ? ' (tự ghi)' : '') : '', 'Giờ ghi': r.acted_at ? at(r.acted_at) : '', 'Kết quả ghi': r.action_note ?? '', 'Lý do chưa ghi được': r.error ?? '',
    }
  })
}
