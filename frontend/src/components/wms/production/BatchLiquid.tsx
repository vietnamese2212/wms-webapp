// "DỊCH CỦA MẺ" trên trang mẻ (2/12 — user: "thao tác trên mẻ làm được mọi việc: QA, nạp bồn trộn, chuyển bồn đệm, Asep, xác nhận rót, xả, rót xong").
// Mỗi dòng một BỒN đang giữ dịch của mẻ: chặng · lượng của mẻ · QA · nút VIỆC KẾ TIẾP · nút QUAY LẠI · việc khác — cùng bộ luật và cùng form
// với màn Bồn (useTankOps). Mẻ nạp xong không còn phải sang màn Bồn tìm bồn của mình.
// Kèm form "QUAY LẠI BƯỚC TRƯỚC" của mẻ (user: "việc tìm thao tác gỡ đang hơi khó"): liệt kê mọi bước gỡ được, bước chưa gỡ được ghi rõ vì sao.
import type { ComponentType } from 'react'
import { Check, Undo2 } from 'lucide-react'
import { FormSheet } from '@/components/shared/FormSheet'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { TankActButtons, type TankAct } from '@/components/wms/production/TankOps'
import { nfQty } from '@/components/wms/production/TankSheets'
import type { TankRow } from '@/api/productionHooks'

export interface LiquidRow { tank: TankRow; mine: number; /** chặng lô của MẺ NÀY đang đứng trong bồn */ step: string | null; acts: TankAct[] }

/** dải chặng của quy trình: chặng đã qua ✓ · chặng đang giữ dịch (đậm, kèm lít) · chặng chưa tới · Rót */
function StageChips({ steps, rows, done }: { steps: string[]; rows: LiquidRow[]; done: boolean }) {
  if (!steps.length) return null
  const at = new Map<string, number>()
  for (const r of rows) if (r.step) at.set(r.step, (at.get(r.step) ?? 0) + r.mine)
  const firstNow = steps.findIndex(s => at.has(s))
  return (
    <div className="flex flex-wrap items-center gap-1 text-[10px]" data-testid="liquid-steps">
      {steps.map((s, i) => {
        const now = at.has(s), past = done || (firstNow >= 0 && i < firstNow)
        return (
          <span key={s + i} data-state={now ? 'now' : past ? 'done' : 'todo'}
            className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-px font-semibold whitespace-nowrap ${now ? 'border-blue-600 bg-blue-600 text-white' : past ? 'border-green-200 bg-green-50 text-green-700' : 'border-slate-200 bg-white text-slate-400'}`}>
            {past && !now && <Check className="h-2.5 w-2.5" />}{s}{now && <span className="font-normal tabular-nums"> {nfQty(at.get(s))} L</span>}
          </span>
        )
      })}
      <span data-state={done ? 'done' : 'todo'} className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-px font-semibold ${done ? 'border-green-200 bg-green-50 text-green-700' : 'border-slate-200 bg-white text-slate-400'}`}>{done && <Check className="h-2.5 w-2.5" />}Rót</span>
    </div>
  )
}

export function BatchLiquid({ rows, steps, loading, done, onOpenTanks }: {
  rows: LiquidRow[]; steps: string[]; loading: boolean
  /** mẻ đã nạp mà dịch ở mọi bồn đã về 0 (rót xong / xả) */
  done: boolean
  onOpenTanks?: () => void
}) {
  const qaBadge = (t: TankRow) => t.qa_state === 'REJECTED' ? <StatusBadge tone="red">Không đạt</StatusBadge> : t.qa_state === 'HOLD' ? <StatusBadge tone="amber">Chờ QA</StatusBadge> : <StatusBadge tone="green">Đạt</StatusBadge>
  const grp = (r: LiquidRow, g: TankAct['group']) => r.acts.filter(a => a.group === g)
  return (
    <div data-testid="batch-liquid" className="border-b border-slate-200">
      <div className="px-3 sm:px-4 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center gap-x-2 gap-y-1 py-1">
        <span className="h-3.5 w-1 rounded-full bg-sky-500" />
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-600 whitespace-nowrap">Dịch của mẻ</h2>
        <StageChips steps={steps} rows={rows} done={done} />
        {onOpenTanks && <button type="button" onClick={onOpenTanks} className="ml-auto text-[11px] font-semibold text-sky-700 hover:underline whitespace-nowrap">Sơ đồ bồn →</button>}
      </div>
      {loading && !rows.length && <p className="px-3 sm:px-4 py-2 text-xs text-slate-400">Đang tải bồn…</p>}
      {!loading && !rows.length && (
        <p className="px-3 sm:px-4 py-2 text-xs text-slate-600" data-testid="liquid-empty">{done ? 'Dịch của mẻ đã ra khỏi bồn hết (rót xong / xả bỏ) — các bồn đã trống.' : 'Chưa có dịch trong bồn.'}</p>
      )}
      {rows.length > 0 && (
        <div className="divide-y divide-slate-100">
          <div className="hidden lg:grid grid-cols-[80px_130px_130px_64px_minmax(0,1.2fr)_minmax(0,1.3fr)_minmax(0,1fr)] gap-x-3 px-4 py-1 text-[10px] font-semibold text-slate-700">
            <span>Bồn</span><span>Chặng</span><span className="text-right">Của mẻ / cả bồn</span><span>QA</span><span>Việc kế tiếp</span><span>Quay lại</span><span>Khác</span>
          </div>
          {rows.map(r => {
            const t = r.tank
            const stepText = r.step ?? ''
            return (
              <div key={t.id} data-tank={t.code} className="grid grid-cols-[auto_1fr_auto] lg:grid-cols-[80px_130px_130px_64px_minmax(0,1.2fr)_minmax(0,1.3fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-3 sm:px-4 py-1.5 text-xs">
                <span className="font-mono font-semibold">{t.code}</span>
                <span className="min-w-0 break-words text-slate-600">{stepText || <span className="text-slate-300">—</span>}{t.can_draw && !!stepText && <span className="text-emerald-700"> · chặng cuối</span>}</span>
                <span className="text-right tabular-nums font-semibold whitespace-nowrap">{nfQty(r.mine)}{Math.abs(Number(t.content) - r.mine) > 0.0005 && <span className="font-normal text-slate-400"> / {nfQty(t.content)}</span>} <span className="font-normal text-slate-400">L</span></span>
                <span className="max-lg:col-span-3">{qaBadge(t)}</span>
                <div className="max-lg:col-span-3" data-group="next"><TankActButtons acts={grp(r, 'next')} size="sm" /></div>
                <div className="max-lg:col-span-3 empty:hidden" data-group="back"><TankActButtons acts={grp(r, 'back')} size="sm" /></div>
                <div className="max-lg:col-span-3" data-group="more"><TankActButtons acts={grp(r, 'more')} size="sm" /></div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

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
