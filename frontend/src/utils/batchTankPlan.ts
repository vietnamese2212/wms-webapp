// SƠ ĐỒ GẮN BỒN CỦA MẺ (1/12 — user: "bấm Gắn bồn hiện luôn quy trình bồn để gắn trực tiếp cho trực quan; gắn luôn bồn cho mẻ dịch liên quan").
// Hàm thuần: xếp các ô của quy trình thành TẦNG từ trên xuống (tầng = số chặng tính từ ô đầu nhánh), mỗi tầng chia cột Base / Dịch / Hoà chung.
// Test: backend/tests/unit/batchTankPlan.test.ts
export type PlanBranch = 'BASE' | 'DICH' | 'MIX'
export interface PlanNode { id: string; kind: 'tank' | 'fill'; name: string; type: string | null; branch: PlanBranch | null; pinned?: string[] }
export interface PlanEdge { from: string; to: string; machine: string | null }
export interface PlanView { nodes: PlanNode[]; edges: PlanEdge[] }
export interface PlanBand { rank: number; base: PlanNode[]; dich: PlanNode[]; mix: PlanNode[]; fill: PlanNode[] }

/** tầng của từng ô: ô không có mũi tên vào = 0; còn lại = tầng lớn nhất của ô đứng trước + 1 (sơ đồ lỗi có vòng ⇒ dừng sau số ô lần lặp) */
export function planRanks(v: PlanView): Map<string, number> {
  const rank = new Map<string, number>(v.nodes.map(n => [n.id, 0]))
  for (let i = 0; i < v.nodes.length; i++) {
    let moved = false
    for (const e of v.edges) {
      const a = rank.get(e.from), b = rank.get(e.to)
      if (a == null || b == null) continue
      if (b < a + 1) { rank.set(e.to, a + 1); moved = true }
    }
    if (!moved) break
  }
  return rank
}

export function planBands(v: PlanView): PlanBand[] {
  const rank = planRanks(v)
  const bands = new Map<number, PlanBand>()
  for (const n of v.nodes) {
    const r = rank.get(n.id) ?? 0
    let b = bands.get(r); if (!b) { b = { rank: r, base: [], dich: [], mix: [], fill: [] }; bands.set(r, b) }
    if (n.kind === 'fill') b.fill.push(n)
    else if (n.branch === 'DICH') b.dich.push(n)
    else if (n.branch === 'MIX') b.mix.push(n)
    else b.base.push(n)
  }
  return [...bands.values()].sort((a, b) => a.rank - b.rank)
}

/** ô ĐẦU của một nhánh (bồn chọn lúc mở mẻ): ô bồn thuộc nhánh, không có mũi tên vào */
export function planStart(v: PlanView, part: 'BASE' | 'DICH'): PlanNode | undefined {
  const into = new Set(v.edges.map(e => e.to))
  return v.nodes.find(n => n.kind === 'tank' && (n.branch ?? 'BASE') === part && !into.has(n.id))
}

/** máy trên các đường đi VÀO một ô (vd UHT) — in cạnh mũi tên */
export const planMachinesInto = (v: PlanView, nodeId: string): string[] => [...new Set(v.edges.filter(e => e.to === nodeId && e.machine).map(e => e.machine as string))]

/** mẻ không có quy trình: một ô duy nhất */
export const singleStepView = (part: 'BASE' | 'DICH', type: string | null): PlanView => ({ nodes: [{ id: '_first', kind: 'tank', name: 'Bồn', type, branch: part }], edges: [] })

/** Một mẻ trên form "Bồn của mẻ": bồn chặng đầu + bồn các chặng sau đã lưu; locked = đã đổ vào bồn (chỉ xem). */
export interface MatePlan { id: string; locked: boolean; startNode: string | null; firstTanks: string[]; plan: { node_id: string; tanks: string[] }[] }

/** Mẻ GIỮ ô Hoà chung: ô đó là MỘT bồn cho cả cặp mẻ BTP + mẻ dịch, nên mẻ nào đã đổ bồn thì mẻ kia theo đúng bồn mẻ đó đã chọn (16/12). */
export const mixOwner = (view: PlanView, mates: MatePlan[]): string | null => {
  const mix = new Set(view.nodes.filter(n => n.branch === 'MIX').map(n => n.id))
  return mates.find(d => d.locked && d.plan.some(s => mix.has(s.node_id) && s.tanks.length))?.id ?? null
}

/** Bồn điền sẵn vào từng ô. Ô hai mẻ cùng có (Hoà chung): mẻ đã đổ bồn thắng, rồi tới mẻ đang mở form. Ô người dùng ĐÃ chọn (touched) giữ nguyên
 *  khi mẻ liên quan tải xong sau — trừ ô Hoà chung đã bị mẻ kia giữ. */
export function stagePicks(view: PlanView, mates: MatePlan[], selfId: string, cur: Record<string, string[]>, touched: ReadonlySet<string>): Record<string, string[]> {
  const owner = mixOwner(view, mates)
  const rank = (d: MatePlan) => (d.id === owner ? 2 : d.id === selfId ? 1 : 0)
  const out: Record<string, string[]> = {}
  for (const d of [...mates].sort((a, b) => rank(a) - rank(b))) {
    if (d.startNode) out[d.startNode] = d.firstTanks
    for (const s of d.plan) out[s.node_id] = s.tanks
  }
  const held = new Set(owner ? view.nodes.filter(n => n.branch === 'MIX').map(n => n.id) : [])
  for (const k of touched) if (k in cur && !held.has(k)) out[k] = cur[k]
  return out
}
