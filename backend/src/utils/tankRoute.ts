// QUY TRÌNH BỒN (29/11 — user: "tạo ra các quy trình giữa các bồn theo hướng kéo thả … đặt tên cho các loại sơ đồ đó").
// Sơ đồ = các Ô (chặng bồn) nối bằng MŨI TÊN (đường chuyển; máy như UHT nằm TRÊN mũi tên), kết thúc ở ô "Rót" (máy rót = Sổ đóng gói).
// File này là MỘT chỗ kiểm sơ đồ + tính NHÁNH của từng ô (Base · Dịch · hoà chung) — màn kéo thả gửi sơ đồ thô, backend chuẩn hoá rồi lưu;
// các hàm DB (mes_route_match …) chỉ ĐỌC sơ đồ đã chuẩn hoá. Thuần, không I/O — có test backend/tests/unit/tankRoute.test.ts.

export type RouteBranch = 'BASE' | 'DICH' | 'MIX'
export type RouteNode = {
  id: string
  kind: 'tank' | 'fill'
  name: string
  /** mã loại bồn (production_tank_type.code) — ô "Rót" không có */
  type: string | null
  /** ô đầu nhánh: người vẽ chọn Base / Dịch; ô khác: tính từ các ô đứng trước */
  branch: RouteBranch | null
  /** ghim bồn cụ thể được dùng ở chặng này; rỗng = bồn nào đúng loại cũng được */
  tank_ids: string[]
  /** chặng cần QA đạt mới chuyển tiếp */
  qa: boolean
  x: number
  y: number
}
export type RouteEdge = { from: string; to: string; machine: string | null }
export type RouteGraph = { nodes: RouteNode[]; edges: RouteEdge[] }
export type RouteError = { message: string; node_ids: string[] }

export const ROUTE_MAX_NODES = 40
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(20000, Math.round(v))) : 0)

/** Đọc sơ đồ thô từ màn hình thành dạng chuẩn (bỏ trường lạ, cắt độ dài). Sai cấu trúc ⇒ null. */
export function parseRouteGraph(raw: unknown): RouteGraph | null {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!o || !Array.isArray(o.nodes) || !Array.isArray(o.edges)) return null
  const nodes: RouteNode[] = []
  for (const n of o.nodes) {
    const r = n && typeof n === 'object' ? (n as Record<string, unknown>) : null
    if (!r || typeof r.id !== 'string' || !ID_RE.test(r.id)) return null
    const kind = r.kind === 'fill' ? 'fill' : 'tank'
    nodes.push({
      id: r.id, kind, name: str(r.name, 40), type: kind === 'fill' ? null : str(r.type, 20) || null,
      // 'MIX' chỉ có ở sơ đồ ĐÃ LƯU (backend tính); màn kéo thả gửi lên thì normalizeRoute tính lại, không tin giá trị gửi
      branch: r.branch === 'DICH' ? 'DICH' : r.branch === 'BASE' ? 'BASE' : r.branch === 'MIX' ? 'MIX' : null,
      tank_ids: kind === 'fill' || !Array.isArray(r.tank_ids) ? [] : [...new Set(r.tank_ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64))].slice(0, 30),
      qa: kind === 'tank' && r.qa === true, x: num(r.x), y: num(r.y),
    })
  }
  const edges: RouteEdge[] = []
  for (const e of o.edges) {
    const r = e && typeof e === 'object' ? (e as Record<string, unknown>) : null
    if (!r || typeof r.from !== 'string' || typeof r.to !== 'string') return null
    edges.push({ from: r.from, to: r.to, machine: str(r.machine, 20).toUpperCase() || null })
  }
  return { nodes, edges }
}

/** Kiểm sơ đồ + tính nhánh. Trả sơ đồ đã chuẩn hoá (branch của MỌI ô bồn đã điền) hoặc danh sách lỗi kèm ô sai để màn hình tô đỏ. */
export function normalizeRoute(g: RouteGraph): { graph: RouteGraph; errors: RouteError[] } {
  const errors: RouteError[] = []
  const err = (message: string, node_ids: string[] = []) => errors.push({ message, node_ids })
  const byId = new Map(g.nodes.map(n => [n.id, n]))
  if (byId.size !== g.nodes.length) err('Hai ô trùng mã')
  if (g.nodes.length > ROUTE_MAX_NODES) err(`Sơ đồ tối đa ${ROUTE_MAX_NODES} ô`)
  const tanks = g.nodes.filter(n => n.kind === 'tank')
  const fills = g.nodes.filter(n => n.kind === 'fill')
  if (!tanks.length) err('Sơ đồ chưa có chặng bồn nào')
  if (fills.length !== 1) err(fills.length ? 'Sơ đồ chỉ có MỘT ô Rót' : 'Sơ đồ chưa có ô Rót (điểm cuối — máy rót)', fills.map(f => f.id))
  for (const n of tanks) if (!n.type) err(`Ô "${n.name || n.id}" chưa chọn loại bồn`, [n.id])

  // mũi tên: hai đầu phải là ô có thật, không tự nối, không trùng
  const seen = new Set<string>()
  const edges: RouteEdge[] = []
  for (const e of g.edges) {
    const a = byId.get(e.from), b = byId.get(e.to)
    if (!a || !b) { err('Có mũi tên nối tới ô đã xoá'); continue }
    if (a.id === b.id) { err(`Ô "${a.name || a.id}" tự nối vào chính nó`, [a.id]); continue }
    if (a.kind === 'fill') { err('Ô Rót là điểm cuối — không có mũi tên đi ra', [a.id]); continue }
    const k = `${a.id}>${b.id}`
    if (seen.has(k)) continue
    seen.add(k)
    edges.push({ from: a.id, to: b.id, machine: e.machine })
  }
  const outs = new Map<string, string[]>(), ins = new Map<string, string[]>()
  for (const e of edges) {
    outs.set(e.from, [...(outs.get(e.from) ?? []), e.to])
    ins.set(e.to, [...(ins.get(e.to) ?? []), e.from])
  }
  const starts = tanks.filter(n => !(ins.get(n.id)?.length))
  if (tanks.length && !starts.length) err('Sơ đồ không có chặng đầu (ô nào cũng có mũi tên đi vào ⇒ vòng lặp)')

  // thứ tự tô-pô (Kahn) — còn ô chưa xếp được ⇒ có vòng lặp
  const indeg = new Map(g.nodes.map(n => [n.id, ins.get(n.id)?.length ?? 0]))
  const queue = g.nodes.filter(n => !indeg.get(n.id)).map(n => n.id)
  const order: string[] = []
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const to of outs.get(id) ?? []) {
      indeg.set(to, (indeg.get(to) ?? 0) - 1)
      if (indeg.get(to) === 0) queue.push(to)
    }
  }
  const looped = g.nodes.filter(n => !order.includes(n.id))
  if (looped.length) err('Sơ đồ có vòng lặp — dịch chỉ đi một chiều tới ô Rót', looped.map(n => n.id))

  // nhánh: ô đầu = Base (mặc định) / Dịch do người vẽ chọn; ô sau = nhánh của các ô đứng trước, hai nhánh gặp nhau ⇒ hoà chung
  const branch = new Map<string, RouteBranch>()
  for (const s of starts) branch.set(s.id, s.branch === 'DICH' ? 'DICH' : 'BASE')
  for (const id of order) {
    const n = byId.get(id)!
    if (n.kind !== 'tank' || branch.has(id)) continue
    const from = [...new Set((ins.get(id) ?? []).map(p => branch.get(p)).filter((x): x is RouteBranch => !!x))]
    if (from.length) branch.set(id, from.length > 1 || from[0] === 'MIX' ? 'MIX' : from[0])
  }
  if (starts.length && !starts.some(s => branch.get(s.id) === 'BASE')) err('Sơ đồ phải có chặng đầu của nhánh Base', starts.map(s => s.id))

  // mọi ô bồn phải dẫn được tới ô Rót (không ô cụt, không ô lẻ)
  const fill = fills[0]
  if (fill && !looped.length) {
    const reach = new Set<string>([fill.id])
    for (const id of [...order].reverse()) if ((outs.get(id) ?? []).some(to => reach.has(to))) reach.add(id)
    const dead = tanks.filter(n => !reach.has(n.id))
    if (dead.length) err(`${dead.length} ô chưa nối tới ô Rót`, dead.map(n => n.id))
    if (!(ins.get(fill.id)?.length)) err('Chưa có chặng nào nối vào ô Rót', [fill.id])
  }

  const graph: RouteGraph = {
    nodes: g.nodes.map(n => (n.kind === 'fill'
      ? { ...n, name: n.name || 'Rót', type: null, branch: null, tank_ids: [], qa: false }
      : { ...n, branch: branch.get(n.id) ?? 'BASE' })),
    edges,
  }
  return { graph, errors }
}

export const routeHasDich = (g: RouteGraph) => g.nodes.some(n => n.kind === 'tank' && n.branch === 'DICH')
/** Các ô đầu của một nhánh (form mở mẻ: chọn bồn cho phiếu Base / phiếu Dịch). */
export const routeStarts = (g: RouteGraph, part: 'BASE' | 'DICH') =>
  g.nodes.filter(n => n.kind === 'tank' && n.branch === part && !g.edges.some(e => e.to === n.id))
/** Chặng CUỐI = ô có mũi tên tới ô "Rót" (cùng luật hàm DB mes_route_final — hàm DB là cửa chặn lúc ghi, đây chỉ để hiển thị / lọc). */
export function routeIsFinal(g: RouteGraph | null, nodeId: string | null | undefined): boolean {
  if (!g || !nodeId) return false
  const fills = new Set(g.nodes.filter(n => n.kind === 'fill').map(n => n.id))
  return g.edges.some(e => e.from === nodeId && fills.has(e.to))
}
export function routeNodeName(g: RouteGraph | null, nodeId: string | null | undefined): string | null {
  if (!g || !nodeId) return null
  return g.nodes.find(n => n.id === nodeId)?.name || null
}

/**
 * THỨ TỰ CHẶNG của từng LOẠI BỒN (1/12 — sơ đồ bồn xếp hàng từ trên xuống theo quy trình): độ sâu của ô trong sơ đồ (đường dài nhất từ ô đầu),
 * một loại bồn xuất hiện ở nhiều chỗ / nhiều quy trình thì lấy độ sâu LỚN NHẤT (bồn đứng sau trong một quy trình thì nằm hàng dưới).
 * Sơ đồ có vòng (không nên có — kiểm lúc lưu) thì dừng sau số ô lần lặp.
 */
export function routeTypeRanks(graphs: (RouteGraph | null)[]): Map<string, number> {
  const rank = new Map<string, number>()
  for (const g of graphs) {
    if (!g) continue
    const depth = new Map<string, number>(g.nodes.map(n => [n.id, 0]))
    for (let i = 0; i < g.nodes.length; i++) {
      let moved = false
      for (const e of g.edges) {
        const d = (depth.get(e.from) ?? 0) + 1
        if (depth.has(e.to) && d > (depth.get(e.to) ?? 0)) { depth.set(e.to, d); moved = true }
      }
      if (!moved) break
    }
    for (const n of g.nodes) if (n.kind === 'tank' && n.type) rank.set(n.type, Math.max(rank.get(n.type) ?? 0, depth.get(n.id) ?? 0))
  }
  return rank
}

/** Lần chuyển cuối vào bồn còn huỷ được không: sau nó, bồn và các mẻ trong lần chuyển chưa có thao tác nào khác (luật mes_tank_transfer_undo — ở đây chỉ để ẨN nút). */
export function transferUndoable(moves: TankMove[], tankId: string): boolean {
  const ins = moves.filter(m => m.tank_id === tankId && m.kind === 'TRANSFER_IN')
  if (!ins.length) return false
  const at = ins.reduce((a, m) => (m.created_at > a ? m.created_at : a), '')
  const ids = new Set(ins.filter(m => m.created_at === at).map(m => m.batch_id))
  return !moves.some(m => m.created_at > at && (m.tank_id === tankId || ids.has(m.batch_id)))
}
export type TankMove = { batch_id: string; tank_id: string; ref_tank_id: string | null; kind: string; qty: number | string | null; machine_code: string | null; off_route: boolean | null; created_at: string }
export type TankPathStep = { tank_id: string; code: string | null; from_tank_id: string | null; from_code: string | null; at: string; kind: 'FILL' | 'TRANSFER_IN'; qty: number; machine: string | null; off_route: boolean }
/** ĐƯỜNG ĐI của từng mẻ qua các bồn: các lần NẠP + CHUYỂN TỚI theo thời gian (sổ bồn chỉ ghi thêm ⇒ đọc thẳng từ sổ) */
export function batchTankPaths(moves: TankMove[], codeOf: (id: string | null) => string | null): Map<string, TankPathStep[]> {
  const out = new Map<string, TankPathStep[]>()
  const sorted = [...moves].filter(m => m.kind === 'FILL' || m.kind === 'TRANSFER_IN').sort((a, b) => a.created_at.localeCompare(b.created_at))
  for (const m of sorted) {
    const step: TankPathStep = { tank_id: m.tank_id, code: codeOf(m.tank_id), from_tank_id: m.kind === 'TRANSFER_IN' ? m.ref_tank_id : null,
      from_code: m.kind === 'TRANSFER_IN' ? codeOf(m.ref_tank_id) : null, at: m.created_at, kind: m.kind as 'FILL' | 'TRANSFER_IN', qty: Number(m.qty ?? 0), machine: m.machine_code, off_route: !!m.off_route }
    const a = out.get(m.batch_id)
    if (!a) { out.set(m.batch_id, [step]); continue }
    // cùng một chặng đi nhiều lần (nạp / chuyển làm nhiều đợt) ⇒ MỘT bước, cộng lượng, giữ giờ đầu
    const same = a.find(x => x.kind === step.kind && x.tank_id === step.tank_id && x.from_tank_id === step.from_tank_id)
    if (same) { same.qty += step.qty; same.machine = same.machine ?? step.machine; same.off_route = same.off_route || step.off_route } else a.push(step)
  }
  return out
}

/**
 * Các CHẶNG SAU của một nhánh (1/12 — mẻ khai bồn cho từng chặng trước khi in tem): ô bồn thuộc nhánh của mẻ hoặc ô hoà chung, CÓ mũi tên đi vào
 * (ô đầu nhánh đã chọn lúc mở mẻ). Xếp theo thứ tự chặng. Cùng luật với hàm DB `mes_batch_stage_nodes`.
 */
export function routeStageNodes(g: RouteGraph | null, part: string): RouteNode[] {
  if (!g) return []
  const depth = new Map<string, number>(g.nodes.map(n => [n.id, 0]))
  for (let i = 0; i < g.nodes.length; i++) {
    let moved = false
    for (const e of g.edges) { const d = (depth.get(e.from) ?? 0) + 1; if (depth.has(e.to) && d > (depth.get(e.to) ?? 0)) { depth.set(e.to, d); moved = true } }
    if (!moved) break
  }
  const hasIn = new Set(g.edges.map(e => e.to))
  return g.nodes.filter(n => n.kind === 'tank' && (n.branch === part || n.branch === 'MIX') && hasIn.has(n.id))
    .sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0) || a.name.localeCompare(b.name, 'vi'))
}

/** ĐƯỜNG SẮP ĐI của một lô (2/12 — user: "click vào Đệm sẽ ra đường quá khứ tới Trộn và đường tương lai ở các Asep"): từ chặng lô đang đứng,
 *  đi theo các cạnh của quy trình tới hết; mỗi chặng lấy các bồn ĐÃ CHỌN trên mẻ cho chặng đó (chặng chưa chọn bồn / chặng Rót ⇒ dừng nhánh).
 *  Trả các đoạn bồn → bồn. Là KẾ HOẠCH, không phải thực tế. */
export function routeAhead(g: RouteGraph | null, nodeId: string | null, tankId: string, tanksOf: (nodeId: string) => string[]): { from: string; to: string }[] {
  if (!g || !nodeId) return []
  const out: { from: string; to: string }[] = [], seen = new Set<string>(), done = new Set<string>()
  const walk = (node: string, froms: string[]) => {
    for (const e of g.edges) {
      if (e.from !== node) continue
      const tos = tanksOf(e.to)
      for (const a of froms) for (const b of tos) { const k = a + '>' + b; if (a !== b && !seen.has(k)) { seen.add(k); out.push({ from: a, to: b }) } }
      const mark = e.to + '|' + froms.join(',')
      if (tos.length && !done.has(mark)) { done.add(mark); walk(e.to, tos) }
    }
  }
  walk(nodeId, [tankId])
  return out
}
