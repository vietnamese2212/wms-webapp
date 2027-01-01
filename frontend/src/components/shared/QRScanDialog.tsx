import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { ScanIcon } from '@/components/shared/ScanIcon'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { QRScanner, type QRScannerHandle } from './QRScanner'
import { playBeep, unlockAudio } from '@/utils/audio'
import { scanRepeat } from '@/utils/scanRepeat'
import { Button } from '@/components/ui/button'
import { useScanCodeTypes } from '@/hooks/useScanCodeTypes'

interface QRScanDialogProps {
  open: boolean
  onClose: () => void
  /** `continuous`: trả Promise<boolean> — true = nhận rồi, tự quét tiếp; false = dừng lại cho xem lỗi, bấm "Quét tiếp" */
  onScan: (text: string) => void | Promise<boolean>
  /** Quét nhiều tem một lượt: camera GIỮ MỞ tới khi người dùng đóng (hoặc trang cha đóng khi đủ) */
  continuous?: boolean
  /** dòng tình trạng dưới khung camera: đếm tem, lỗi của lần quét vừa rồi */
  status?: ReactNode
  title?: string
  // Kho của nghiệp vụ (nếu biết) → quyết loại mã camera giải; không truyền thì theo bối cảnh Kho toàn cục
  warehouseId?: string | null
}

// Dialog quét QR 1-phát (ô search / điền mã vào form) — dùng chung mọi module.
// Khung camera CAO ~62% màn hình (gần bằng sheet quét đơn, thay hộp 4:3 bé max-w-sm cũ khó canh tem)
// + nút X 36px dễ bấm (X mặc định của DialogContent quá nhỏ → ẩn bằng [&>button]:hidden, X đó là
// button con trực tiếp duy nhất của DialogContent — các nút khác đều nằm trong div nên không bị ẩn).
// Nhãn mặc định nói CẢ HAI loại mã (từ 21/08 camera đọc luôn mã vạch 1D) — người quét cần biết là
// đưa barcode vào cũng được; chỗ nào chỉ nhận tem pallet thì truyền `title` riêng.
export function QRScanDialog({ open, onClose, onScan, title = 'Quét mã QR / mã vạch', warehouseId, continuous, status }: QRScanDialogProps) {
  const codeTypes = useScanCodeTypes(warehouseId)
  const scanner = useRef<QRScannerHandle>(null)
  const [stuck, setStuck] = useState(false)
  const [again, setAgain] = useState(false)
  const accepted = useRef<string[]>([])
  // vòng quét của QRScanner giữ hàm onScan của lần vẽ ĐẦU ⇒ đi qua ref để lần quét sau thấy dữ liệu mới nhất của trang cha
  const cb = useRef(onScan); cb.current = onScan
  const timer = useRef<number>(0)
  useEffect(() => { if (open && continuous) { setStuck(false); setAgain(false); accepted.current = []; unlockAudio() } return () => window.clearTimeout(timer.current) }, [open, continuous])
  async function handle(text: string) {
    if (!continuous) { void cb.current(text); return }
    const next = (ms: number) => { timer.current = window.setTimeout(() => scanner.current?.resume(), ms) }
    const rep = scanRepeat(text, accepted.current)
    setAgain(rep === 'again')
    if (rep !== 'new') { next(rep === 'same' ? 300 : 1200); return }
    playBeep()
    const good = await cb.current(text)
    if (good) { accepted.current.push(text); next(1200) }
    else { playBeep(300, 0.25); setStuck(true) }
  }
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="w-[calc(100vw-0.75rem)] max-w-md p-2 gap-2 [&>button]:hidden">
        <div className="flex items-center justify-between pl-1">
          <DialogTitle className="text-sm font-semibold flex items-center gap-2">
            <ScanIcon className="h-4 w-4" />{title}
          </DialogTitle>
          <button
            type="button"
            onClick={onClose}
            title="Đóng"
            className="h-9 w-9 flex items-center justify-center rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className={continuous ? 'h-[54dvh]' : 'h-[62dvh]'}>
          <QRScanner ref={scanner} onScan={t => void handle(t)} onClose={onClose} fill codeTypes={codeTypes} />
        </div>
        {(status || stuck || again) && (
          <div className="space-y-2 px-1 pb-1 text-sm" data-testid="scan-status">
            {again ? <p className="font-semibold text-amber-700">Tem này đã quét rồi — đưa tem khác vào</p> : status}
            {stuck && <Button type="button" className="h-11 w-full" onClick={() => { setStuck(false); scanner.current?.resume() }}>Quét tiếp</Button>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
