// CẢNH BÁO CHƯA CÓ MẪU PHIẾU THEO DÕI (17/12 — MES-S5): không có mẫu "mẻ nào cũng có" đang dùng ⇒ mẻ bỏ hẳn bước Bắt đầu / Đóng phiếu,
// trước đây không màn nào báo. Ba nơi dùng chung câu này: form Mở mẻ · trang mẻ · tab Mẫu phiếu của Cài đặt MES. Chỉ báo, không chặn.
import { AlertTriangle } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useCanSeePath } from '@/hooks/useCanSeePath'

const SETTINGS = '/wms/production/settings'
/** canConfigure = người xem khai được mẫu phiếu ⇒ kèm nút mở thẳng tab (form Mở mẻ không kèm: rời đi là mất nháp) */
export function NoProcessFormNotice({ text, canConfigure = false }: { text: string; canConfigure?: boolean }) {
  const navigate = useNavigate()
  const canOpen = useCanSeePath()(SETTINGS)
  return (
    <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-1.5 text-xs text-amber-800 flex items-center gap-1.5 flex-wrap" data-testid="no-process-form">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1">{text}</span>
      {canConfigure && canOpen && <button type="button" className="underline font-semibold" onClick={() => navigate(SETTINGS, { state: { tab: 'forms' } })}>Khai mẫu phiếu</button>}
    </div>
  )
}
