// NHÃN PHẠM VI của mục cài đặt — một cách làm cho toàn app (28/12, luật ở skill wms-ui-standard mục 5.3):
//   xám  + quả địa cầu "Dùng chung mọi kho"   · xanh + nhà kho "Riêng từng kho", hoặc "Riêng: <tên kho>" khi đã biết kho.
// Mục dùng chung mà phạm vi người xem không cho sửa: nhãn tự thêm "· chỉ xem" kèm ⓘ nói vì sao (28/12) — màn chỉ việc ẩn / khoá nút bằng useSharedEdit.
// Chỗ đứng: đầu thanh công cụ của tab (<ScopeLead>); tab trộn cả hai thì mỗi nhóm một nhãn (SettingsGroup scope=…). Phạm vi khai ở config/settingScopes.
import type { ReactNode } from 'react'
import { Globe2, Warehouse } from 'lucide-react'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { InfoTip } from '@/components/shared/InfoTip'
import { useSharedEdit } from '@/hooks/useSharedEdit'
import { SETTING_SCOPES, scopeLockNote, type ScopeKey } from '@/config/settingScopes'

export function ScopeBadge({ of, name, className, inRow }: { of: ScopeKey; /** tên kho đang cài (chỉ với mục riêng từng kho) */ name?: string | null; className?: string
  /** nhãn trong từng dòng bảng: không lặp "chỉ xem" + ⓘ ở mỗi dòng */ inRow?: boolean }) {
  const shared = SETTING_SCOPES[of].scope === 'shared'
  const noEdit = !useSharedEdit()(of), locked = noEdit && !inRow
  const Icon = shared ? Globe2 : Warehouse
  const text = shared ? `Dùng chung mọi kho${locked ? ' · chỉ xem' : ''}` : name ? `Riêng: ${name}` : 'Riêng từng kho'
  const title = noEdit ? scopeLockNote(of) : shared ? 'Sửa ở đây là đổi cho mọi kho.' : name ? `Chỉ áp cho ${name}. Kho khác không đổi theo.` : 'Mỗi kho khai một bản. Sửa kho này, kho khác không đổi theo.'
  const badge = (
    <StatusBadge tone={shared ? 'slate' : 'sky'} title={title} className={`max-w-full ${className ?? ''}`}>
      <span className="flex items-center gap-1 min-w-0" data-scope={SETTING_SCOPES[of].scope} data-scope-of={of} data-locked={locked || undefined}><Icon className="h-3 w-3 shrink-0" /><span className="truncate">{text}</span></span>
    </StatusBadge>
  )
  return locked ? <span className="flex items-center gap-1 min-w-0">{badge}<InfoTip tip={scopeLockNote(of)} noFocus /></span> : badge
}

/** Nhãn đứng ĐẦU thanh công cụ của tab. Điện thoại: chiếm trọn một dòng mỏng để không đẩy ô tìm / nút xuống lệch hàng. */
export function ScopeLead(p: { of: ScopeKey; name?: string | null }) {
  return <span className="flex min-w-0 basis-full sm:basis-auto sm:shrink-0"><ScopeBadge {...p} className="sm:max-w-[260px]" /></span>
}

/** Mục riêng từng kho mà chưa chọn kho */
export function PickWarehouse({ children }: { children?: ReactNode }) {
  return (
    <div className="p-12 text-center text-slate-400 space-y-2" data-testid="pick-warehouse">
      <Warehouse className="h-10 w-10 mx-auto opacity-30" />
      <p className="text-sm">Chọn kho để cài đặt</p>
      <p className="text-xs">{children ?? 'Phần này mỗi kho khai một bản.'}</p>
    </div>
  )
}

/** Dấu "riêng" cạnh một ô đang khai khác mặc định của cấp trên (Loại kho ← Kho, Kho ← Chung) */
export function OwnChip() {
  return <span className="ml-1 rounded bg-sky-100 px-1 text-[10px] font-medium text-sky-700" title="Đang khai riêng, không theo mặc định">riêng</span>
}
