// CÁC BƯỚC Ở BỒN CỦA MẺ (2/12). Lượt đầu dựng một khối "Dịch của mẻ" riêng dưới dải số — user bác ngay: "phiếu nào vào phiếu đó, theo các
// bước công đoạn của quy trình bồn của mã BTP, bổ sung thêm các bồn phía sau là xong; sao lại tách thành mảng bên dưới rối rắm". Nay: dải bước
// của mẻ nối thêm các chặng sau + Rót, nút của bước nằm ở đầu trang như mọi bước khác (ProductionBatchDetail). File này chỉ còn kiểu dòng
// "bồn đang giữ dịch của mẻ" và form "QUAY LẠI BƯỚC TRƯỚC" (user: "việc tìm thao tác gỡ đang hơi khó"): mọi bước gỡ được, bước chưa gỡ được ghi lý do.
import type { ComponentType } from 'react'
import { Undo2 } from 'lucide-react'
import { FormSheet } from '@/components/shared/FormSheet'
import { Button } from '@/components/ui/button'
import type { TankAct } from '@/components/wms/production/TankOps'
import type { TankRow } from '@/api/productionHooks'

export interface LiquidRow { tank: TankRow; mine: number; /** chặng lô của MẺ NÀY đang đứng trong bồn */ step: string | null; acts: TankAct[] }

export interface BackItem {
  key: string; label: string; icon?: ComponentType<{ className?: string }>
  /** dòng giải thích ngắn: gỡ xong thì mẻ về đâu */
  detail?: string
  /** chưa gỡ được — vì sao (thường là "gỡ bước sau trước") */
  blocked?: string
  onClick?: () => void
}

/** QUAY LẠI BƯỚC TRƯỚC — mọi bước gỡ được của mẻ, mới nhất ở trên; bước bị chặn in lý do thay cho nút */
export function BatchBackSheet({ open, onClose, batchCode, items }: { open: boolean; onClose: () => void; batchCode: string; items: BackItem[] }) {
  return (
    <FormSheet open={open} onClose={onClose} title={`Quay lại bước trước — mẻ ${batchCode}`}
      description="Gỡ từng bước, từ bước làm sau cùng. Mỗi lần gỡ đều ghi lý do và người gỡ. Xả bỏ không gỡ được."
      footer={<Button variant="outline" size="sm" className="h-8" onClick={onClose}>Đóng</Button>}>
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200" data-testid="back-sheet">
        {!items.length && <p className="px-3 py-2 text-xs text-slate-500">Mẻ chưa có bước nào để gỡ.</p>}
        {items.map((it, i) => {
          const Icon = it.icon ?? Undo2
          return (
            <div key={it.key} className="flex items-start gap-2 px-3 py-2" data-back={it.key} data-blocked={it.blocked ? '1' : undefined}>
              <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-bold text-slate-600 tabular-nums">{i + 1}</span>
              <div className="min-w-0 flex-1 text-xs">
                <p className="font-semibold text-slate-800 break-words">{it.label}</p>
                {it.blocked ? <p className="text-amber-800 break-words">Chưa gỡ được: {it.blocked}</p> : it.detail ? <p className="text-slate-500 break-words">{it.detail}</p> : null}
              </div>
              {it.onClick && !it.blocked && (
                <Button size="sm" variant="outline" className="h-8 shrink-0 gap-1 border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100" onClick={() => { onClose(); it.onClick!() }}>
                  <Icon className="h-3.5 w-3.5" />Gỡ
                </Button>
              )}
            </div>
          )
        })}
      </div>
    </FormSheet>
  )
}
