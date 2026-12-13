import { useRef, useState } from 'react'
import { Upload, Download, CheckCircle2, AlertTriangle, Info, Loader2 } from 'lucide-react'
import type { AxiosError } from 'axios'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { UploadPreflightPanel } from '@/components/shared/UploadPreflightPanel'
import { UPLOAD_TOO_LARGE_MSG, type UploadResult, type UploadPreflight } from '@/api/hooks'

/**
 * Dialog upload Excel DÙNG CHUNG (Mã hàng / Tồn kho / Vị trí kho) — CHUẨN 2 PHA (user chốt 29/07):
 *
 *   chọn file → KIỂM TRƯỚC trên server (không ghi gì) → báo cáo 80% màn hình
 *   → bấm "Xác nhận nhập N …" → ghi thật → banner kết quả.
 *
 * Cùng 1 File được gửi 2 lần (kiểm rồi ghi) — xem backend/src/utils/uploadPreflight.ts để biết vì sao.
 * `onUpload(file, preflight)`: preflight=true phải trả UploadPreflight, false trả UploadResult.
 */
export function UploadExcelDialog({ title, hint, onClose, onDownloadTemplate, onUpload }: {
  title: string
  hint?: string
  onClose: () => void
  /** trả Promise (vd file mẫu cần tải danh mục từ server) ⇒ nút khóa + quay trong lúc chờ, lỗi hiện băng đỏ */
  onDownloadTemplate: () => void | Promise<void>
  onUpload: (file: File, preflight: boolean) => Promise<UploadResult & Partial<UploadPreflight>>
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [tplBusy, setTplBusy] = useState(false)
  const [pending, setPending] = useState<{ file: File; report: UploadPreflight } | null>(null)
  const [result, setResult] = useState<UploadResult | null>(null)
  const [err, setErr] = useState<string | null>(null)

  function errMsg(ex: unknown): string {
    const ax = ex as AxiosError<{ error?: { message?: string } }>
    // 413 = Vercel chặn body >4.5MB, trả text thô (không phải JSON app)
    return ax?.response?.data?.error?.message ?? (ax?.response?.status === 413 ? UPLOAD_TOO_LARGE_MSG : 'Lỗi upload file')
  }

  // PHA 1 — kiểm trước, KHÔNG ghi
  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true); setErr(null); setResult(null); setPending(null)
    try {
      const r = await onUpload(file, true)
      if (r?.preflight) setPending({ file, report: r as UploadPreflight })
      // Server chưa hỗ trợ kiểm trước (bản cũ) → giữ hành vi cũ: đó là kết quả ghi thật
      else setResult(r as UploadResult)
    } catch (ex) { setErr(errMsg(ex)) } finally { setBusy(false) }
  }

  // PHA 2 — user đã xem báo cáo và xác nhận → ghi thật
  async function confirmWrite() {
    if (!pending) return
    setBusy(true); setErr(null)
    try {
      setResult(await onUpload(pending.file, false) as UploadResult)
      setPending(null)
    } catch (ex) { setErr(errMsg(ex)) } finally { setBusy(false) }
  }

  const okParts = result
    ? [
        result.inserted > 0 && `Thêm ${result.inserted}`,
        (result.updated ?? 0) > 0 && `Cập nhật ${result.updated}`,
        (result.skipped ?? 0) > 0 && `Bỏ qua ${result.skipped}`,
      ].filter(Boolean).join(' · ')
    : ''
  const hasErrors = (result?.errors?.length ?? 0) > 0
  // Báo cáo kiểm-trước & danh sách lỗi dài → 80% màn hình (chuẩn upload-download mục D)
  const big = !!pending || (result?.errors?.length ?? 0) > 12

  return (
    <Dialog open onOpenChange={v => !v && !busy && onClose()}>
      <DialogContent className={big
        ? 'w-[95vw] max-w-[95vw] h-[90dvh] max-h-[90dvh] sm:w-[80vw] sm:max-w-[80vw] sm:h-[80vh] sm:max-h-[80vh] flex flex-col'
        : 'max-w-lg'}>
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-sm">{pending ? `Kiểm file trước khi nhập — ${title}` : title}</DialogTitle>
        </DialogHeader>

        {pending ? (
          <UploadPreflightPanel report={pending.report} fileName={pending.file.name} busy={busy}
            onCancel={() => setPending(null)} onConfirm={confirmWrite} />
        ) : (
          <div className="space-y-3 py-1">
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={tplBusy} className="h-8 text-xs gap-1"
                onClick={async () => {
                  setTplBusy(true); setErr(null)
                  try { await onDownloadTemplate() } catch (e) { setErr(`Không tạo được file mẫu: ${(e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message ?? (e as Error)?.message ?? 'lỗi'}`) }
                  finally { setTplBusy(false) }
                }}>
                {tplBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}{tplBusy ? 'Đang tạo mẫu…' : 'Tải mẫu'}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => fileRef.current?.click()} className="h-8 text-xs gap-1">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                {busy ? 'Đang kiểm file…' : 'Chọn file Excel'}
              </Button>
              <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={handleFile} />
            </div>
            <p className="text-[11px] text-slate-500">
              Chọn file xong sẽ <b>kiểm trước</b> và hiện các vấn đề của file — chưa ghi gì cho tới khi bạn bấm Xác nhận.
            </p>
            {hint && <p className="text-[11px] text-slate-500">{hint}</p>}

            {result && okParts && (
              <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />{okParts}
              </div>
            )}
            {result && !okParts && !hasErrors && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-600 flex items-center gap-2">
                <Info className="h-4 w-4 shrink-0" />Không có dòng nào được nhập.
              </div>
            )}
            {hasErrors && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800 space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Info className="h-4 w-4 shrink-0" />
                  {/* nạp theo từng dòng có thể chỉ CẬP NHẬT (inserted 0, updated > 0) — đó không phải "chưa nhập gì" */}
                  {result!.inserted + (result!.updated ?? 0) === 0
                    ? `${result!.errors.length} dòng lỗi — CHƯA NHẬP GÌ, sửa rồi tải lên lại:`
                    : `${result!.errors.length} dòng lỗi (đã nhập các dòng hợp lệ):`}
                </div>
                <pre className="whitespace-pre-wrap font-sans overflow-auto max-h-60">
                  {result!.errors.map(e => `• ${e}`).join('\n')}
                </pre>
              </div>
            )}
            {err && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700 flex gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <pre className="whitespace-pre-wrap font-sans">{err}</pre>
              </div>
            )}
          </div>
        )}

        {/* Lỗi hạ tầng khi đang ở màn báo cáo (vd 413 lúc ghi thật) */}
        {pending && err && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 flex gap-2 shrink-0">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <pre className="whitespace-pre-wrap font-sans">{err}</pre>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
