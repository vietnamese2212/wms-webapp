import type { ReactNode } from 'react'

/**
 * THÔNG SỐ của một bản ghi trên trang chi tiết: chia NHÓM có tiêu đề, mỗi thông số là một ô "nhãn nhỏ ở trên · giá trị ở dưới" trên lưới thẳng cột.
 * Thay kiểu xếp "Nhãn: giá trị" nối đuôi nhau trên một dòng (user 1/12: "các trường thông tin dính vào nhau, rối mắt") — cùng tinh thần khối
 * DetailSec của app Quản lý vận tải. Giá trị dài thì xuống dòng, không cắt "…".
 */
export function FactGroup({ title, children, className = '', cols = 'grid-cols-2 sm:grid-cols-3', testid }: { title: string; children: ReactNode; className?: string; cols?: string; testid?: string }) {
  return (
    <section className={`rounded-lg border border-slate-200 bg-white px-3 py-2 ${className}`} data-testid={testid}>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500"><span className="h-3 w-0.5 rounded bg-sky-500" />{title}</h3>
      <dl className={`grid gap-x-4 gap-y-2 ${cols}`}>{children}</dl>
    </section>
  )
}

export function Fact({ label, children, className = '', testid }: { label: string; children: ReactNode; className?: string; testid?: string }) {
  return (
    <div className={`min-w-0 ${className}`} data-testid={testid}>
      <dt className="text-[10px] leading-tight text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-xs font-medium leading-snug text-slate-900 break-words">{children}</dd>
    </div>
  )
}
