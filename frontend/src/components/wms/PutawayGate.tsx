// Cảnh báo + hỏi lý do CẤT HÀNG cho VỊ TRÍ ĐẶT PHẦN DƯ — dùng CHUNG cho cả 3 màn quét xuất:
// GdoScanSheet (quét cấp đơn) · OutboundItemDetail (quét theo mã) · LoosePickingItemDetail (nhặt lẻ).
// Song sinh với `useRotationGate`: rotation hỏi "lấy pallet nào", cái này hỏi "đặt phần dư ở đâu".
//
// Kết luận (ô có vi phạm luật gì · kho có chặn cứng luật đó không) do BE trả trong khối `putaway`
// của từng dòng vị trí — FE KHÔNG tự suy từ cấu hình kho (đó là bản luật chép tay thứ N).
import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { blockLabel, PUTAWAY_OVERRIDE_REASONS, type PutawayHint } from '@/utils/putaway'

/**
 * Máy chủ TỪ CHỐI cất (422 PUTAWAY_VIOLATION — `putawayViolationOf(err)`): kho bắt buộc cất đúng quy tắc mà vị trí vi phạm.
 * Hai lối thoát: chọn vị trí khác (ai cũng làm được) hoặc — người có quyền `inbound.putaway_override` — chọn lý do, màn gửi lại
 * kèm `putaway_override_reason`. KHÔNG có lối "cứ Lưu đại", không thì công tắc bắt buộc thành trang trí.
 * Dùng chung: màn quét nhập · nhận hàng lẻ trả về · Nhập nhiều mã (tạo / sửa nhóm). Lý do truyền THẲNG vào `onReason` rồi gửi
 * luôn — đừng đọc lại từ state trong cùng lượt render (bẫy gửi lý do rỗng đã gặp ở màn quét).
 */
export function PutawayViolationBox({ message, canOverride, onReason, onPickOther, pickOtherLabel = 'Chọn vị trí khác', busy }: {
  message: string
  canOverride: boolean
  onReason: (code: string) => void
  onPickOther?: () => void        // vắng = màn không đổi được vị trí tại chỗ (vd nhận hàng lẻ đặt ở vị trí của phiếu)
  pickOtherLabel?: string
  busy?: boolean
}) {
  return (
    <div className="rounded-lg bg-red-50 border border-red-300 px-3 py-2.5 space-y-2" data-testid="putaway-violation">
      <div className="flex items-start gap-2">
        <AlertTriangle className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-red-800">Không cất được vào vị trí này</p>
          <p className="text-xs text-red-700 mt-0.5">{message}</p>
        </div>
      </div>
      {onPickOther && (
        <button type="button" onClick={onPickOther} disabled={busy}
          className="w-full h-9 rounded-md border border-red-300 bg-white text-xs font-medium text-red-700 disabled:opacity-50">
          {pickOtherLabel}
        </button>
      )}
      {canOverride && (
        <div className="pt-1 border-t border-red-200">
          <p className="text-[11px] text-red-700 mb-1">Hoặc duyệt cất khác quy tắc — chọn lý do:</p>
          <div className="grid grid-cols-2 gap-1">
            {PUTAWAY_OVERRIDE_REASONS.map(r => (
              <button key={r.code} type="button" disabled={busy}
                onClick={() => onReason(r.code)}
                className="h-9 px-2 rounded-md border border-red-300 bg-white text-[11px] text-red-700 text-left disabled:opacity-50">
                {r.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export interface PutawayGate {
  blocked: boolean                                  // kho BẮT BUỘC + ô vi phạm → khóa Lưu tới khi có lý do
  ok:      boolean                                  // đủ điều kiện Lưu
  arg:     { putaway_override_reason?: string }     // spread thẳng vào body scan
  reset:   () => void                               // gọi khi quét tem mới / đổi vị trí
  box:     React.ReactNode                          // khối cảnh báo + chọn lý do (null nếu ô sạch)
}

export function usePutawayGate(hint: PutawayHint | null | undefined): PutawayGate {
  const [reason, setReason] = useState('')
  const [note,   setNote]   = useState('')

  const violation = hint?.blocked ?? null
  const blocked   = !!violation && hint?.enforced === true
  // Chọn "Khác" mà bỏ trống ghi chú thì lý do vô nghĩa → chưa cho Lưu
  const ok = !blocked || (!!reason && (reason !== 'OTHER' || !!note.trim()))

  return {
    blocked, ok,
    arg: blocked ? { putaway_override_reason: reason === 'OTHER' ? `OTHER: ${note.trim()}` : reason } : {},
    reset: () => { setReason(''); setNote('') },
    box: violation ? (
      <div className={`rounded-lg border px-3 py-2.5 space-y-1.5 ${blocked ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}>
        <p className={`text-[11px] font-semibold ${blocked ? 'text-red-700' : 'text-amber-800'}`}>
          ⚠ {blockLabel(violation)}
          {!blocked && ' — vẫn đặt được, kho chỉ nhắc'}
        </p>
        {blocked && (
          <>
            <p className="text-[11px] font-semibold text-red-700">Lý do đặt khác quy tắc (bắt buộc)</p>
            {PUTAWAY_OVERRIDE_REASONS.map(r => (
              <label key={r.code} className="flex items-center gap-2 text-[12px] text-slate-700 py-0.5">
                <input type="radio" name="put-reason" className="h-3.5 w-3.5"
                  checked={reason === r.code} onChange={() => setReason(r.code)} />
                {r.label}
              </label>
            ))}
            {reason === 'OTHER' && (
              <Input className="h-9 text-[12px]" placeholder="Ghi rõ lý do…"
                value={note} onChange={e => setNote(e.target.value)} maxLength={150} />
            )}
          </>
        )}
      </div>
    ) : null,
  }
}
