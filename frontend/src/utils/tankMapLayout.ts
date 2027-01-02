// XẾP BỒN TRÊN SƠ ĐỒ 2D (MES 18/11 g) — hàm thuần, có test (backend/tests/unit/tankMapLayout.test.ts).
// • Mỗi KHO CHẾ BIẾN là một KHU (khung có tên) — giống "khu vực" của phần mềm MES; bồn nằm trong khu của kho mình.
// • Chỗ của bồn = toạ độ ĐÃ ĐẶT (production_tank.map_x / map_y, tính trong khu) nếu có; chưa đặt thì TỰ XẾP thành lưới, số cột chọn sao cho
//   cả khu vừa khung nhìn to nhất. Khu có bồn đã đặt ⇒ bồn chưa đặt xếp thành hàng NGAY DƯỚI các bồn đã đặt.
// • Nhiều khu: khung nhìn ngang ⇒ các khu đứng cạnh nhau; khung dọc (điện thoại) ⇒ chồng lên nhau.

export const NODE_W = 260
export const NODE_H = 380
export const GAP_X = 48
export const GAP_Y = 56
export const GRID = 20
export const AREA_PAD = 36
export const AREA_HEAD = 56
export const AREA_GAP = 120

/** stage_rank = thứ tự chặng của LOẠI BỒN trong các quy trình đang dùng (server tính) — null = loại bồn không nằm trong quy trình nào */
export interface LayoutTank { id: string; warehouse_id: string; map_x: number | null; map_y: number | null; stage_rank?: number | null; tank_type_name?: string | null }
/** một HÀNG CHẶNG của khu (1/12): nhãn = tên loại bồn, bồn của hàng nằm ngay dưới nhãn */
export interface MapRow { area: string; label: string; x: number; y: number; w: number }
export const ROW_HEAD = 48
export const ROW_MAX_COLS = 8
/** điện thoại: ít bồn một hàng để bản vẽ vừa BỀ NGANG ở cỡ còn đọc được mã bồn (8 cột ⇒ tỉ lệ 0,13, đo 02/01/2027) — xem tiếp bằng cách kéo dọc */
export const PHONE_MAX_COLS = 3
export interface MapArea { id: string; name: string; x: number; y: number; w: number; h: number; count: number }
export interface PlacedNode { id: string; area: string; x: number; y: number; lx: number; ly: number; pinned: boolean }
export interface MapLayout { nodes: Map<string, PlacedNode>; areas: MapArea[]; rows: MapRow[]; width: number; height: number }
/** chỗ đặt đang sửa (chế độ Sắp xếp): không có khoá = theo DB · null = tự xếp · {x,y} = đặt tại đó (trong khu) */
export type LayoutDraft = Map<string, { x: number; y: number } | null>

/** làm tròn về lưới GRID, không âm */
export const snap = (v: number) => Math.max(0, Math.round(v / GRID) * GRID)

/** số cột cho n bồn sao cho lưới vừa khung W × H với tỉ lệ to nhất (hoà ⇒ ít cột hơn) */
export function bestColumns(n: number, W: number, H: number): number {
  if (n <= 1 || W <= 0 || H <= 0) return 1
  let best = 1, bestS = -1
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c)
    const s = Math.min(W / (c * NODE_W + (c - 1) * GAP_X), H / (r * NODE_H + (r - 1) * GAP_Y))
    if (s > bestS + 1e-9) { best = c; bestS = s }
  }
  return best
}

/** chỗ đặt hiệu lực của một bồn: bản đang sửa (nếu có khoá) rồi tới DB */
export function effectivePos(t: LayoutTank, draft?: LayoutDraft): { x: number; y: number } | null {
  if (draft?.has(t.id)) return draft.get(t.id) ?? null
  return t.map_x != null && t.map_y != null ? { x: t.map_x, y: t.map_y } : null
}

/**
 * Dựng sơ đồ: `tanks` theo thứ tự hiển thị (kho → mã), `names` = tên kho chế biến, khung nhìn W × H (để chọn số cột khi tự xếp và
 * hướng xếp các khu). Trả toạ độ tuyệt đối (lx / ly = toạ độ trong khu — giá trị ghi xuống DB khi Lưu).
 */
export function layoutTanks(tanks: LayoutTank[], names: Record<string, string>, W: number, H: number, draft?: LayoutDraft, maxCols = ROW_MAX_COLS): MapLayout {
  const order: string[] = []
  const byArea = new Map<string, LayoutTank[]>()
  for (const t of tanks) {
    if (!byArea.has(t.warehouse_id)) { byArea.set(t.warehouse_id, []); order.push(t.warehouse_id) }
    byArea.get(t.warehouse_id)!.push(t)
  }
  const landscape = W >= H
  const n = order.length || 1
  // mỗi khu được một phần khung khi chọn số cột (ngang: chia bề ngang; dọc: chia bề cao)
  const aw = landscape ? Math.max(W / n, 1) : W, ah = landscape ? H : Math.max(H / n, 1)
  const local = new Map<string, { area: string; lx: number; ly: number; pinned: boolean }>()
  const sizes = new Map<string, { w: number; h: number }>()
  const localRows: { area: string; label: string; ly: number }[] = []
  for (const a of order) {
    const list = byArea.get(a)!
    const fixed: { t: LayoutTank; p: { x: number; y: number } }[] = []
    const autos: LayoutTank[] = []
    for (const t of list) { const p = effectivePos(t, draft); if (p) fixed.push({ t, p }); else autos.push(t) }
    let cw = 0, ch = 0
    for (const { t, p } of fixed) {
      local.set(t.id, { area: a, lx: p.x, ly: p.y, pinned: true })
      cw = Math.max(cw, p.x + NODE_W); ch = Math.max(ch, p.y + NODE_H)
    }
    // 1/12 — XẾP THEO QUY TRÌNH: khu chưa ai kéo tay và có bồn thuộc quy trình ⇒ mỗi CHẶNG một hàng, từ trên xuống theo thứ tự chặng;
    // bồn của loại không nằm trong quy trình nào đứng hàng cuối. Khu đã kéo tay (có bồn ghim) giữ nguyên bản vẽ của người sắp xếp.
    if (!fixed.length && autos.some(t => t.stage_rank != null)) {
      const groups = new Map<number, LayoutTank[]>()
      for (const t of autos) { const k = t.stage_rank ?? Number.MAX_SAFE_INTEGER; const a2 = groups.get(k); if (a2) a2.push(t); else groups.set(k, [t]) }
      let y = 0
      for (const k of [...groups.keys()].sort((p, q) => p - q)) {
        const g = groups.get(k)!
        const label = k === Number.MAX_SAFE_INTEGER ? 'Chưa thuộc quy trình nào' : [...new Set(g.map(t => t.tank_type_name).filter((x): x is string => !!x))].join(' · ') || 'Chặng'
        localRows.push({ area: a, label, ly: y })
        g.forEach((t, i) => {
          const lx = (i % maxCols) * (NODE_W + GAP_X), ly = y + ROW_HEAD + Math.floor(i / maxCols) * (NODE_H + GAP_Y)
          local.set(t.id, { area: a, lx, ly, pinned: false })
          cw = Math.max(cw, lx + NODE_W); ch = Math.max(ch, ly + NODE_H)
        })
        y = ch + GAP_Y
      }
    } else if (autos.length) {
      const cols = fixed.length
        ? Math.max(1, Math.floor((cw + GAP_X) / (NODE_W + GAP_X)))
        : Math.min(maxCols === ROW_MAX_COLS ? Infinity : maxCols, bestColumns(autos.length, aw - 2 * AREA_PAD, ah - 2 * AREA_PAD - AREA_HEAD))
      const y0 = fixed.length ? snap(ch + GAP_Y) : 0
      autos.forEach((t, i) => {
        const lx = (i % cols) * (NODE_W + GAP_X), ly = y0 + Math.floor(i / cols) * (NODE_H + GAP_Y)
        local.set(t.id, { area: a, lx, ly, pinned: false })
        cw = Math.max(cw, lx + NODE_W); ch = Math.max(ch, ly + NODE_H)
      })
    }
    sizes.set(a, { w: cw + 2 * AREA_PAD, h: ch + 2 * AREA_PAD + AREA_HEAD + 24 })   // +24: chỗ cho ống cùng hàng chạy dưới hàng bồn cuối
  }
  const areas: MapArea[] = []
  let cx = 0, cy = 0
  for (const a of order) {
    const s = sizes.get(a)!
    areas.push({ id: a, name: names[a] ?? '', x: cx, y: cy, w: s.w, h: s.h, count: byArea.get(a)!.length })
    if (landscape) cx += s.w + AREA_GAP; else cy += s.h + AREA_GAP
  }
  const at = new Map(areas.map(x => [x.id, x]))
  const nodes = new Map<string, PlacedNode>()
  for (const [id, l] of local) {
    const ar = at.get(l.area)!
    nodes.set(id, { id, area: l.area, lx: l.lx, ly: l.ly, x: ar.x + AREA_PAD + l.lx, y: ar.y + AREA_HEAD + AREA_PAD + l.ly, pinned: l.pinned })
  }
  const rows: MapRow[] = localRows.map(r => { const ar = at.get(r.area)!; return { area: r.area, label: r.label, x: ar.x + AREA_PAD, y: ar.y + AREA_HEAD + AREA_PAD + r.ly, w: ar.w - 2 * AREA_PAD } })
  const width = areas.reduce((m, x) => Math.max(m, x.x + x.w), 0)
  const height = areas.reduce((m, x) => Math.max(m, x.y + x.h), 0)
  return { nodes, areas, rows, width, height }
}

/** Ghim mọi bồn của một khu tại chỗ đang thấy (lần kéo đầu tiên trong khu) — bồn tự xếp không bị dồn chỗ khi một bồn rời lưới. */
export function pinArea(layout: MapLayout, area: string, draft: LayoutDraft): LayoutDraft {
  const out: LayoutDraft = new Map(draft)
  for (const n of layout.nodes.values()) if (n.area === area && !n.pinned) out.set(n.id, { x: n.lx, y: n.ly })
  return out
}

/** Bồn có chỗ đặt khác DB (để bật nút Lưu và gửi đúng phần đổi). */
export function changedItems(tanks: LayoutTank[], draft: LayoutDraft): { id: string; x: number | null; y: number | null }[] {
  const out: { id: string; x: number | null; y: number | null }[] = []
  for (const t of tanks) {
    if (!draft.has(t.id)) continue
    const p = draft.get(t.id) ?? null
    const was = t.map_x != null && t.map_y != null ? { x: t.map_x, y: t.map_y } : null
    if ((p?.x ?? null) !== (was?.x ?? null) || (p?.y ?? null) !== (was?.y ?? null)) out.push({ id: t.id, x: p?.x ?? null, y: p?.y ?? null })
  }
  return out
}

/** Mức chi tiết theo tỉ lệ thu phóng (bảng hiển thị nhiều tầng của MES / ISA-101): 1 = toàn cảnh · 2 = vận hành · 3 = chi tiết */
export type Lod = 1 | 2 | 3
export const LOD2_AT = 0.6
export const LOD3_AT = 1.1
export const lodOf = (scale: number): Lod => (scale >= LOD3_AT ? 3 : scale >= LOD2_AT ? 2 : 1)

/** ĐƯỜNG NỐI giữa hai bồn (1/12): một lần chuyển bồn của mẻ CÒN DỊCH trong bồn. Gom theo cặp bồn; mẻ rút hết ⇒ lô không còn ⇒ đường tự mất. */
export interface PathStepLike { tank_id: string; from_tank_id: string | null; kind: string; at: string; machine: string | null }
export interface LotLike { batch_id: string; qty_remaining?: number; batch?: { batch_code?: string | null; batch_no?: number | null; parent_batch_id?: string | null } | null; path?: PathStepLike[]; ahead?: { from: string; to: string }[] }
export interface TankLink { key: string; from: string; to: string; batches: { id: string; code: string; no: number | null }[]; machine: string | null; at: string }
export function tankLinks(tanks: { id: string; lots: LotLike[] }[]): TankLink[] {
  const out = new Map<string, TankLink>()
  const seen = new Set<string>()
  for (const t of tanks) for (const l of t.lots) {
    if (seen.has(l.batch_id)) continue
    seen.add(l.batch_id)
    for (const p of l.path ?? []) {
      if (p.kind !== 'TRANSFER_IN' || !p.from_tank_id || p.from_tank_id === p.tank_id) continue
      const key = p.from_tank_id + '>' + p.tank_id
      const k = out.get(key) ?? { key, from: p.from_tank_id, to: p.tank_id, batches: [], machine: p.machine, at: p.at }
      if (!k.batches.some(b => b.id === l.batch_id)) k.batches.push({ id: l.batch_id, code: l.batch?.batch_code ?? '', no: l.batch?.batch_no ?? null })
      if (p.at > k.at) { k.at = p.at; k.machine = p.machine ?? k.machine }
      out.set(key, k)
    }
  }
  return [...out.values()]
}
/** ĐƯỜNG ĐI KHI BẤM MỘT BỒN (2/12 — user: "click vào Asep 2 thì cũng phải thấy được hết cả quy trình … nhưng nếu Trộn 3, Trộn 4 đã chứa mẻ khác
 *  không liên quan rồi thì nó không được hiện lên chung với quy trình này nữa, realtime là xem tại thời điểm xem"):
 *  (1) NHÓM MẺ = các mẻ đang có dịch trong bồn được bấm + mẻ đi cùng (mẻ BTP và các mẻ dịch gắn vào nó) ⇒ bấm bồn nào của nhóm cũng ra cả quy trình;
 *  (2) chỉ giữ mẻ thuộc nhóm trên từng đoạn ống; (3) đường đi là QUÁ KHỨ (user: "muốn cho biết nó đi từ bồn nào thì đường vẽ phải thể hiện nó là
 *  quá khứ") ⇒ sơ đồ vẽ nét đứt xám, không có dòng chảy; cái ĐANG CÓ THẬT là `holders` — các bồn lúc này giữ dịch của nhóm (bồn khác mờ đi,
 *  kể cả bồn nguồn nay đã chứa mẻ khác). */
export interface TankFocus { links: TankLink[]; /** bồn LÚC NÀY đang giữ dịch của nhóm mẻ */ holders: Set<string>
  /** ĐƯỜNG SẮP ĐI (kế hoạch) của nhóm mẻ: từ các bồn đang giữ dịch tới bồn đã chọn cho những chặng sau; đoạn nào dịch ĐÃ đi rồi thì không lặp lại */
  future: TankLink[] }
export function focusTanks(tanks: { id: string; lots: LotLike[] }[], links: TankLink[], focusId: string | null): TankFocus {
  const focus = focusId ? tanks.find(t => t.id === focusId) : undefined
  if (!focus?.lots.length) return { links: [], holders: new Set(), future: [] }
  const rootOf = (l: LotLike) => l.batch?.parent_batch_id || l.batch_id
  const roots = new Set(focus.lots.map(rootOf))
  const family = new Set<string>()
  for (const t of tanks) for (const l of t.lots) if (roots.has(rootOf(l))) family.add(l.batch_id)
  const holders = new Set<string>()
  for (const t of tanks) if (t.lots.some(l => family.has(l.batch_id) && (l.qty_remaining == null || Number(l.qty_remaining) > 0))) holders.add(t.id)
  const past = links.map(l => ({ ...l, batches: l.batches.filter(b => family.has(b.id)) })).filter(l => l.batches.length > 0)
  const pastKeys = new Set(past.map(l => l.key)), fut = new Map<string, TankLink>()
  for (const t of tanks) for (const l of t.lots) {
    if (!family.has(l.batch_id)) continue
    for (const a of l.ahead ?? []) {
      const key = a.from + '>' + a.to
      if (pastKeys.has(key)) continue
      const k = fut.get(key) ?? { key, from: a.from, to: a.to, batches: [], machine: null, at: '' }
      if (!k.batches.some(b => b.id === l.batch_id)) k.batches.push({ id: l.batch_id, code: l.batch?.batch_code ?? '', no: l.batch?.batch_no ?? null })
      fut.set(key, k)
    }
  }
  return { holders, links: past, future: [...fut.values()] }
}
export const focusTankLinks = (tanks: { id: string; lots: LotLike[] }[], links: TankLink[], focusId: string | null): TankLink[] => focusTanks(tanks, links, focusId).links
/** đường cong nối đáy bồn nguồn tới đỉnh bồn đích (bồn đích nằm hàng dưới).
 *  CÙNG HÀNG (1/12 — user: "đường đi Asep 1, 2, 3 vẽ tệ quá": đường ngang giữa thân bồn đâm xuyên bồn đứng giữa, nhãn đè lên bồn): ống ra ở
 *  ĐÁY bồn nguồn (cửa xả thật), chạy ngang ở dải trống NGAY DƯỚI hàng rồi đi lên mép dưới bồn đích, lệch về phía bồn nguồn — không cắt qua
 *  bồn nào, không chen vào dải phía trên (nơi các mũi tên từ hàng trên đổ xuống); nhiều bồn cùng đổ về một bồn thì các ống nhập làm một.
 *  Nhãn nằm trên đoạn ngang, sát bồn nguồn. Ngược lên hàng trên: vòng qua bên hông. */
/** ống cùng hàng chạy ngang cách mép dưới của hàng bồn bấy nhiêu điểm (nằm trong khoảng trống giữa hai hàng) */
export const LINK_BAND = 34
/** ống dừng cách bồn đích bấy nhiêu điểm — chỗ cho ĐẦU MŨI TÊN (nối tiếp sau đầu ống) không đè lên thẻ bồn */
export const LINK_TIP = 16
/** điểm ống cùng hàng đi vào bồn đích: lệch khỏi tim bồn bấy nhiêu điểm về phía bồn nguồn (tim đáy bồn dành cho ống ra máy đóng gói) */
export const LINK_IN_DX = 80
export function linkPath(a: { x: number; y: number }, b: { x: number; y: number }): { d: string; mx: number; my: number } {
  const ax = a.x + NODE_W / 2, bx = b.x + NODE_W / 2
  if (b.y >= a.y + NODE_H) {
    const y1 = a.y + NODE_H, y2 = b.y - LINK_TIP, my = (y1 + y2) / 2
    return { d: `M${ax},${y1} C${ax},${my} ${bx},${my} ${bx},${y2}`, mx: (ax + bx) / 2, my }
  }
  const right = b.x >= a.x, x1 = right ? a.x + NODE_W : a.x, x2 = right ? b.x : b.x + NODE_W
  if (Math.abs(b.y - a.y) < NODE_H && Math.abs(bx - ax) >= NODE_W) {
    const s = right ? 1 : -1, r = 14, yU = Math.max(a.y, b.y) + NODE_H + LINK_BAND, ex = bx - s * LINK_IN_DX
    return { d: `M${ax},${a.y + NODE_H} V${yU - r} Q${ax},${yU} ${ax + s * r},${yU} H${ex - s * r} Q${ex},${yU} ${ex},${yU - r} V${b.y + NODE_H + LINK_TIP}`,
      mx: ax + s * 78, my: yU }
  }
  const y1 = a.y + NODE_H / 2, y2 = b.y + NODE_H / 2, bend = right ? Math.max(40, (x2 - x1) / 2) : -Math.max(40, (x1 - x2) / 2)
  return { d: `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 }
}
/** đường đi của một mẻ in thành chữ: các bồn NẠP đầu tiên nối bằng " + " (một mẻ chia nhiều bồn trộn), rồi các bồn chuyển tới: "TR-01 + TR-02 → BD-02 → AS-01" */
export function pathText(path: { code: string | null; kind: string; tank_id?: string }[] | undefined, uptoTankId?: string): string {
  const fills: string[] = [], next: string[] = []
  // GỐC TÍCH của dịch đang nằm ở bồn `uptoTankId`: chỉ tính tới lần CUỐI dịch về bồn đó (phần mẻ đã đi tiếp sang bồn sau không thuộc gốc tích của bồn này)
  const all = path ?? []
  let end = all.length
  if (uptoTankId) { for (let i = all.length - 1; i >= 0; i--) if (all[i].tank_id === uptoTankId) { end = i + 1; break } }
  for (const p of all.slice(0, end)) {
    const c = p.code ?? '?'
    if (p.kind === 'FILL') { if (!fills.includes(c) && !next.includes(c)) fills.push(c) }
    else if (next[next.length - 1] !== c) next.push(c)
  }
  // các bồn nạp đầu là SONG SONG (một mẻ chia nhiều bồn) ⇒ xếp theo mã cho ổn định, không theo mili-giây ghi sổ
  return [fills.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(' + '), ...next].filter(Boolean).join(' → ')
}
