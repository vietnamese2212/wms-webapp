// Ô chọn ảnh minh họa cho một dòng của ý: bấm hình nhỏ → bảng ảnh có ô tìm (không phân biệt dấu).
import { useMemo, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { SearchInput } from '@/components/shared/SearchInput'
import { PIC_GROUPS, picOf } from './rulePics'

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()

export function PicPicker({ value, onChange, name }: { value?: string; onChange: (key: string) => void; name: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const cur = picOf(value)
  const groups = useMemo(() => {
    const words = plain(q).split(/\s+/).filter(Boolean)
    return PIC_GROUPS.map(g => ({ ...g, pics: g.pics.filter(p => { const t = plain(`${g.name} ${p.label}`); return words.every(w => t.includes(w)) }) })).filter(g => g.pics.length)
  }, [q])
  const pick = (k: string) => { onChange(k); setOpen(false) }
  return (
    <>
      <button type="button" onClick={() => { setQ(''); setOpen(true) }} aria-label={cur ? `Đổi ảnh: ${cur.label}` : `Chọn ảnh cho ${name || 'dòng này'}`} title={cur?.label ?? 'Chọn ảnh minh họa'} data-testid="pic-pick"
        className="inline-flex h-11 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-300 bg-slate-50 text-slate-400 hover:border-sky-500 hover:text-sky-600 sm:h-9 sm:w-12">
        {cur ? <img src={cur.src} alt="" loading="lazy" className="h-full w-full object-cover" /> : <ImagePlus className="h-4 w-4" />}
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined} data-testid="pic-dialog" className="flex h-[min(760px,calc(100dvh-2rem))] w-[calc(100vw-1rem)] max-w-4xl flex-col gap-3 overflow-hidden rounded-xl p-4">
            <DialogTitle className="pr-10 text-base font-semibold text-slate-800">Chọn ảnh minh họa</DialogTitle>
            <div className="flex items-center gap-2">
              <SearchInput noScan className="flex-1 min-w-0" value={q} onChange={setQ} placeholder="Tìm ảnh, ví dụ: pallet, checklist" />
              {cur && <Button type="button" variant="outline" className="h-9 sm:h-7 shrink-0" onClick={() => pick('')}>Bỏ ảnh</Button>}
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
              {groups.map(g => (
                <section key={g.name} className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-slate-600">{g.name}</h4>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
                    {g.pics.map(p => (
                      <button key={p.key} type="button" onClick={() => pick(p.key)} aria-pressed={p.key === value}
                        className={`overflow-hidden rounded-lg border bg-white text-left ${p.key === value ? 'border-blue-600 ring-2 ring-blue-600' : 'border-slate-200 hover:border-sky-500'}`}>
                        <img src={p.src} alt="" width={800} height={600} loading="lazy" decoding="async" className="aspect-[4/3] w-full bg-slate-200 object-cover" />
                        <span className="block px-2 py-1.5 text-xs leading-snug text-slate-700">{p.label}</span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
              {!groups.length && <p className="py-10 text-center text-sm text-slate-500">Không có ảnh nào khớp.</p>}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
