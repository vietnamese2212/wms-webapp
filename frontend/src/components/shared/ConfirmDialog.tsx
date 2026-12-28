// HỘP THOẠI XÁC NHẬN DÙNG CHUNG — thay cho window.confirm / window.prompt / window.alert (25/09).
//
// Vì sao: hộp thoại của trình duyệt là khung xám không theo giao diện app, không xuống dòng được
// cho có hệ thống, trên PWA điện thoại hiện kèm tên miền, và một số trình duyệt cho người dùng
// tích "chặn hộp thoại của trang này" — từ đó mọi confirm() trả false âm thầm, nút bấm không làm
// gì cả. Màn Điều vận (24/09) dùng 6 cái cho đúng những bước không quay lại được (Xác nhận kế hoạch,
// ghi ĐVVT từ chối kèm lý do). Ratchet `native_dialog_call` gác không cho tăng.
//
// Dùng:
//   const [ask, confirmNode] = useConfirmDialog()
//   if (await ask({ title: 'Xóa dòng cước?', danger: true }) === null) return
//   const reason = await ask({ title: '…', input: { label: 'Lý do' } })   // null = hủy, chuỗi = đã bấm OK
//   await ask({ title: 'Không xác nhận được', body: '…', cancelLabel: null })  // chỉ thông báo
//   … và render {confirmNode} một lần trong component.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { setBackAsk } from '@/lib/backStack'

export interface ConfirmOptions {
  title: string
  /** Dạng hàm `close => …` khi trong thân có nút điều hướng (bấm là đóng hộp, `ask` trả null — như Hủy) */
  body?: ReactNode | ((close: () => void) => ReactNode)
  confirmLabel?: string
  /** null = không có nút Hủy (hộp thoại chỉ để thông báo) */
  cancelLabel?: string | null
  /** Hành động phá hủy / không quay lại được ⇒ nút đỏ */
  danger?: boolean
  /** Có ô nhập (thay window.prompt) — giá trị trả về là nội dung ô */
  input?: { label: string; placeholder?: string; required?: boolean }
}

export function useConfirmDialog() {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null)
  const [text, setText] = useState('')
  const resolver = useRef<((v: string | null) => void) | null>(null)

  const ask = useCallback((o: ConfirmOptions) => new Promise<string | null>(resolve => {
    resolver.current?.(null)          // hộp thoại cũ còn treo thì coi như hủy
    resolver.current = resolve
    setText('')
    setOpts(o)
  }), [])
  const close = (v: string | null) => { resolver.current?.(v); resolver.current = null; setOpts(null) }

  const blocked = !!opts?.input?.required && !text.trim()
  const node = (
    <Dialog open={!!opts} onOpenChange={o => { if (!o) close(null) }}>
      <DialogContent data-back-plain className="sm:max-w-md">
        {opts && (<>
          <DialogHeader>
            <DialogTitle className="text-sm flex items-start gap-2">
              {opts.danger && <AlertTriangle className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />}
              <span>{opts.title}</span>
            </DialogTitle>
          </DialogHeader>
          {opts.body && <div className="text-xs text-slate-600 whitespace-pre-line leading-relaxed">{typeof opts.body === 'function' ? opts.body(() => close(null)) : opts.body}</div>}
          {opts.input && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">{opts.input.label}</span>
              <textarea autoFocus rows={3} value={text} placeholder={opts.input.placeholder} onChange={e => setText(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            </label>
          )}
          <DialogFooter className="gap-2">
            {opts.cancelLabel !== null && <Button variant="outline" size="sm" className="h-10 sm:h-8" onClick={() => close(null)}>{opts.cancelLabel ?? 'Hủy'}</Button>}
            <Button size="sm" disabled={blocked} onClick={() => close(opts.input ? text.trim() : '')}
              className={`h-10 sm:h-8 ${opts.danger ? 'bg-red-600 hover:bg-red-700 text-white' : 'bg-primary hover:bg-primary/90 text-white'}`}>
              {opts.confirmLabel ?? (opts.cancelLabel === null ? 'Đã hiểu' : 'Đồng ý')}
            </Button>
          </DialogFooter>
        </>)}
      </DialogContent>
    </Dialog>
  )
  return [ask, node] as const
}

// ── Imperative global confirm (mounted một lần trong Shell.tsx) ────────────────
// Giúp mọi sub-component / tab cài đặt gọi `await confirmDialog({ title, body, danger })`
// mà không phải nối prop hoặc lặp `{confirmNode}` ở 15 chỗ khác nhau.
type GlobalAskFn = (o: ConfirmOptions) => Promise<string | null>
let globalAsk: GlobalAskFn | null = null

/** Bảng nổi nằm TRÊN hộp thoại (chọn kho ở thanh trên) nghe tín hiệu này để tự đóng, không che câu hỏi */
export const CONFIRM_OPEN = 'wms:confirm-open'

export function confirmDialog(opts: ConfirmOptions): Promise<string | null> {
  if (!globalAsk) return Promise.resolve(null)
  window.dispatchEvent(new Event(CONFIRM_OPEN))
  return globalAsk(opts)
}

export function GlobalConfirmHost() {
  const [ask, node] = useConfirmDialog()
  useEffect(() => {
    globalAsk = ask
    setBackAsk(async () => (await ask({ title: 'Bỏ phần đang nhập?', body: 'Form chưa lưu. Đóng lại thì phần vừa nhập sẽ mất.', confirmLabel: 'Bỏ và đóng', cancelLabel: 'Nhập tiếp', danger: true })) !== null)
    return () => { if (globalAsk === ask) globalAsk = null }
  }, [ask])
  return node
}
