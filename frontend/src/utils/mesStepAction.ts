// BƯỚC ĐANG SÁNG TRÊN DẢI BƯỚC CỦA MẺ ⇒ NÚT NÀO CỦA TRANG LÀM BƯỚC ĐÓ (28/12, user: "tương tác vào đó thì hành động được luôn, áp dụng cho cái
// nào đang sáng thôi"). Dải không có thao tác riêng: bấm bước = bấm đúng nút đang có ở đầu trang, nên quyền, điều kiện và luật chỉ nằm một chỗ.
const STEP_ACTION: Record<string, string> = { lead: 'ok-lead', qa: 'ok-qa', log: 'log', rm: 'consume', label: 'label', pour: 'pour', fill: 'fill', close: 'close' }
/** Bước ở bồn: khóa nút là "tank-<việc>-<bồn>" (useTankOps); dịch nằm ở nhiều bồn thì mỗi bồn một nút */
const tankOpsOf = (step: string): string[] => (step === 'tankqa' ? ['qa'] : step.startsWith('stage-') ? ['move'] : step === 'draw' ? ['draw', 'run'] : [])

/** Các nút làm được bước này, theo thứ tự nút trên trang. Nút quản trị (trong ⋮: nạp thêm, chấm lại QA…) không phải việc của bước đang tới.
 *  `tankIds` = các bồn đang đứng ở chặng ngay trước (bước chuyển chặng / rót chỉ tính các bồn đó). */
export function actionsOfStep<T extends { key: string; admin?: boolean }>(step: string, actions: T[], tankIds?: Set<string>): T[] {
  const ops = tankOpsOf(step)
  return actions.filter(a => {
    if (a.admin) return false
    if (!ops.length) return a.key === STEP_ACTION[step]
    const op = ops.find(o => a.key.startsWith(`tank-${o}-`))
    return !!op && (!tankIds || tankIds.has(a.key.slice(`tank-${op}-`.length)))
  })
}
