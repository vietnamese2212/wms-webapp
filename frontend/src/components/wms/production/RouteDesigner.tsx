// SƠ ĐỒ QUY TRÌNH BỒN — kéo thả (29/11, user: "tạo ra các quy trình giữa các bồn theo hướng kéo thả, tương tự bố trí của sơ đồ tổ chức").
// Ô = một CHẶNG bồn (loại bồn · tên · có thể ghim bồn cụ thể · cần QA); mũi tên = đường chuyển, MÁY (UHT) nằm trên mũi tên; ô "Rót" = điểm cuối.
// 30/11 (user xem màn): sơ đồ chia CỘT "Bước 1, Bước 2, Bước 3…" — ô thả vào đâu cũng tự GIÓNG vào ô lưới của cột (không còn lệch khi kéo ra
// kéo vào), luôn có sẵn một cột trống ở cuối để thả ô sang bước mới; nút "+" ở đầu cột thêm ô ngay trong bước đó.
// Nối: kéo CHẤM TRÒN bên phải ô sang ô khác (ô đích sáng lên khi dây tới gần) — hoặc chạm chấm tròn rồi chạm ô đích.
// LỖI ĐÃ SỬA (30/11): "kéo dây thấy nét đứt mà không gắn được" — cờ "đã kéo" nằm trong state nên lúc nhả chuột nhanh vẫn đọc bản cũ (chưa kéo)
// ⇒ coi là một cú chạm. Nay trạng thái kéo dây giữ bằng ref, "đã kéo" tính từ khoảng cách điểm bấm → điểm nhả, ô đích nhận trong biên 16 px.
// Kiểm sơ đồ + tính nhánh là việc của backend (utils/tankRoute) — màu nhánh ở đây chỉ là XEM TRƯỚC; ô sai do backend trả về tô đỏ qua `bad`.
import { TipNote } from '@/components/shared/TipNote'
import { useMemo, useRef, useState } from 'react'
import { Plus, Trash2, Flag, ShieldCheck, Pin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SingleSelect } from '@/components/shared/SingleSelect'
import type { RouteGraph, RouteNode, RouteBranch, TankType } from '@/api/productionHooks'
import { NODE_W, NODE_H, COL_W, PAD_X, HEAD, colX, rowY, colOf, rowOf, freeRow, alignNodes, nodeNear, linkDrop } from '@/utils/routeGrid'

// LƯỚI (cột Bước, gióng hàng, quyết định lúc nhả dây) là hàm thuần ở utils/routeGrid.ts — có test.
const W = NODE_W, H = NODE_H
export { colX, rowY }
const newId = () => `n${Math.random().toString(36).slice(2, 8)}`
export interface PinTank { id: string; code: string; tank_type: string | null; warehouse_name?: string | null }

/** Đưa sơ đồ cũ (ô đặt tự do) về lưới cột Bước; sơ đồ đã đúng lưới ⇒ trả lại nguyên vẹn (không làm sơ đồ thành "đã sửa"). */
export function alignGraph(g: RouteGraph): RouteGraph {
  const nodes = alignNodes(g.nodes)
  return nodes === g.nodes ? g : { ...g, nodes }
}

const BRANCH_UI: Record<RouteBranch, { label: string; box: string; chip: string; line: string }> = {
  BASE: { label: 'Base', box: 'border-sky-400 bg-sky-50', chip: 'bg-sky-600 text-white', line: '#0284c7' },
  DICH: { label: 'Dịch', box: 'border-amber-400 bg-amber-50', chip: 'bg-amber-600 text-white', line: '#d97706' },
  MIX: { label: 'Hoà chung', box: 'border-violet-400 bg-violet-50', chip: 'bg-violet-600 text-white', line: '#7c3aed' },
}

/** XEM TRƯỚC nhánh của từng ô (backend tính lại lúc lưu): ô đầu = Base / Dịch người vẽ chọn; ô sau theo các ô đứng trước; hai nhánh gặp nhau = hoà chung. */
function previewBranches(g: RouteGraph): Map<string, RouteBranch> {
  const out = new Map<string, RouteBranch>()
  const ins = (id: string) => g.edges.filter(e => e.to === id).map(e => e.from)
  for (const n of g.nodes) if (n.kind === 'tank' && !ins(n.id).length) out.set(n.id, n.branch === 'DICH' ? 'DICH' : 'BASE')
  for (let pass = 0; pass < g.nodes.length; pass++) {
    let changed = false
    for (const n of g.nodes) {
      if (n.kind !== 'tank' || out.has(n.id)) continue
      const from = ins(n.id)
      if (!from.length || !from.every(p => out.has(p))) continue
      const set = [...new Set(from.map(p => out.get(p)!))]
      out.set(n.id, set.length > 1 || set[0] === 'MIX' ? 'MIX' : set[0]); changed = true
    }
    if (!changed) break
  }
  return out
}

/** Hai sơ đồ mẫu theo hình user vẽ — bấm là có khung, sửa tiếp. Ô đặt theo (bước, hàng). */
export function routeTemplate(kind: 'single' | 'dich', types: TankType[]): RouteGraph {
  const has = (c: string) => (types.some(t => t.code === c) ? c : types[0]?.code ?? null)
  const N = (id: string, name: string, type: string | null, c: number, r: number, extra: Partial<RouteNode> = {}): RouteNode =>
    ({ id, kind: 'tank', name, type, branch: null, tank_ids: [], qa: false, x: colX(c), y: rowY(r), ...extra })
  const rot = (c: number, r: number): RouteNode => ({ id: 'rot', kind: 'fill', name: 'Rót', type: null, branch: null, tank_ids: [], qa: false, x: colX(c), y: rowY(r) })
  if (kind === 'single') return {
    nodes: [N('tron', 'Trộn', has('TRON'), 0, 0, { qa: true }), N('dem', 'Đệm', has('DEM'), 1, 0), N('asep', 'Asep', has('ASEP'), 2, 0), rot(3, 0)],
    edges: [{ from: 'tron', to: 'dem', machine: null }, { from: 'dem', to: 'asep', machine: 'UHT' }, { from: 'asep', to: 'rot', machine: null }],
  }
  return {
    nodes: [N('tb', 'Trộn Base', has('TRON'), 0, 0, { qa: true }), N('db', 'Đệm Base', has('DEM'), 1, 0), N('ab', 'Asep 1', has('ASEP'), 2, 0),
      N('td', 'Trộn Dịch', has('TRON'), 0, 2, { branch: 'DICH', qa: true }), N('dd', 'Đệm Dịch', has('DEM'), 1, 2), N('ad', 'Asep 2', has('ASEP'), 2, 2),
      N('mix', 'Asep hoà chung', has('ASEP'), 3, 1), rot(4, 1)],
    edges: [{ from: 'tb', to: 'db', machine: null }, { from: 'db', to: 'ab', machine: 'UHT' }, { from: 'td', to: 'dd', machine: null }, { from: 'dd', to: 'ad', machine: 'UHT' },
      { from: 'ab', to: 'mix', machine: null }, { from: 'ad', to: 'mix', machine: null }, { from: 'mix', to: 'rot', machine: null }],
  }
}

export function RouteDesigner({ graph, onChange, types, tanks, bad, readOnly = false }: {
  graph: RouteGraph; onChange: (g: RouteGraph) => void; types: TankType[]; tanks: PinTank[]
  /** ô backend báo sai — tô đỏ */
  bad?: Set<string>; readOnly?: boolean
}) {
  const wrap = useRef<HTMLDivElement>(null)
  // sơ đồ MỚI NHẤT cho các tay cầm con trỏ (sự kiện nhả chuột có thể tới trước lượt vẽ lại)
  const gref = useRef(graph); gref.current = graph
  const [sel, setSel] = useState<{ kind: 'node' | 'edge'; id: string } | null>(null)
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null)
  const linkRef = useRef<{ from: string; sx: number; sy: number } | null>(null)
  const [link, setLink] = useState<{ from: string; x: number; y: number } | null>(null)   // chỉ để VẼ dây đang kéo
  const [over, setOver] = useState<string | null>(null)   // ô đích dây đang tới gần
  const [tapFrom, setTapFrom] = useState<string | null>(null)   // chạm chấm tròn rồi chạm ô đích
  const branches = useMemo(() => previewBranches(graph), [graph])
  const typeName = (c: string | null) => types.find(t => t.code === c)?.name ?? (c ? c : 'chưa chọn loại')
  const byId = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph.nodes])
  // luôn dư MỘT cột trống + một hàng trống để thả ô sang bước mới / hàng mới
  const cols = Math.max(4, ...graph.nodes.map(n => colOf(n.x) + 2))
  const rows = Math.max(3, ...graph.nodes.map(n => rowOf(n.y) + 2))
  const size = { w: PAD_X * 2 + cols * COL_W - (COL_W - W), h: rowY(rows) }

  const pt = (e: { clientX: number; clientY: number }) => {
    const r = wrap.current!.getBoundingClientRect()
    return { x: e.clientX - r.left + wrap.current!.scrollLeft, y: e.clientY - r.top + wrap.current!.scrollTop }
  }
  const patchNode = (id: string, p: Partial<RouteNode>) => onChange({ ...gref.current, nodes: gref.current.nodes.map(n => (n.id === id ? { ...n, ...p } : n)) })
  const addEdge = (from: string, to: string) => {
    const g = gref.current, a = g.nodes.find(n => n.id === from), b = g.nodes.find(n => n.id === to)
    if (!a || !b || from === to || a.kind === 'fill' || g.edges.some(e => e.from === from && e.to === to)) return
    onChange({ ...g, edges: [...g.edges, { from, to, machine: null }] })
    setSel({ kind: 'edge', id: `${from}>${to}` })
  }
  const hitNear = (x: number, y: number, skip: string) => nodeNear(gref.current.nodes, x, y, skip)
  function addNode(kind: 'tank' | 'fill', col?: number) {
    const g = gref.current
    const c = col ?? (g.nodes.length ? Math.max(...g.nodes.map(n => colOf(n.x))) + 1 : 0)
    const type = kind === 'tank' ? types.find(t => t.is_active)?.code ?? null : null
    const n: RouteNode = { id: kind === 'fill' ? 'rot' : newId(), kind, name: kind === 'fill' ? 'Rót' : typeName(type), type, branch: null, tank_ids: [], qa: false, x: colX(c), y: rowY(freeRow(g.nodes, c, 0)) }
    onChange({ ...g, nodes: [...g.nodes, n] }); setSel({ kind: 'node', id: n.id })
  }
  function removeNode(id: string) {
    onChange({ nodes: graph.nodes.filter(n => n.id !== id), edges: graph.edges.filter(e => e.from !== id && e.to !== id) }); setSel(null)
  }
  function removeEdge(key: string) { onChange({ ...graph, edges: graph.edges.filter(e => `${e.from}>${e.to}` !== key) }); setSel(null) }

  const selNode = sel?.kind === 'node' ? byId.get(sel.id) : undefined
  const selEdge = sel?.kind === 'edge' ? graph.edges.find(e => `${e.from}>${e.to}` === sel.id) : undefined
  const isStart = (id: string) => !graph.edges.some(e => e.to === id)
  const hasFill = graph.nodes.some(n => n.kind === 'fill')
  const pinnable = selNode ? tanks.filter(t => t.tank_type === selNode.type) : []
  const endLink = () => { linkRef.current = null; setLink(null); setOver(null) }

  return (
    <div className="space-y-2" data-testid="route-designer">
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" className="h-9 sm:h-7 text-xs" onClick={() => addNode('tank')} disabled={!types.length}><Plus className="h-3.5 w-3.5 mr-1" />Chặng bồn</Button>
          {!hasFill && <Button type="button" variant="outline" size="sm" className="h-9 sm:h-7 text-xs" onClick={() => addNode('fill')}><Flag className="h-3.5 w-3.5 mr-1" />Ô Rót</Button>}
          <span className="text-[11px] text-slate-500 min-w-0">Kéo ô sang cột <b>Bước</b> khác — ô tự gióng hàng · kéo <b>chấm tròn</b> bên phải ô sang ô khác để nối (hoặc chạm chấm tròn rồi chạm ô đích) · bấm ô / mũi tên để sửa.</span>
        </div>
      )}
      {tapFrom && <div className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-800" data-testid="route-tap-hint">Đang nối từ <b>{byId.get(tapFrom)?.name}</b> — chạm ô đích.{' '}
        <button type="button" className="underline touch-target" onClick={() => setTapFrom(null)}>Thôi</button></div>}
      <div ref={wrap} className="relative overflow-auto rounded-lg border border-slate-200 bg-white"
        style={{ height: Math.min(size.h + 14, 520) }} onClick={() => { setSel(null) }}>
        <div className="relative" style={{ width: size.w, height: size.h }}>
          {/* CỘT BƯỚC: nền so le + nhãn "Bước n" dính trên cùng; cột cuối luôn trống để thả ô sang bước mới */}
          {Array.from({ length: cols }, (_, c) => {
            const used = graph.nodes.some(n => colOf(n.x) === c)
            return (
              <div key={c} data-step={c + 1} className={`absolute top-0 bottom-0 border-l border-dashed border-slate-200 ${c % 2 ? 'bg-slate-50/70' : ''}`}
                style={{ left: colX(c) - (COL_W - W) / 2, width: COL_W }}>
                <div className="sticky top-0 z-[1] flex items-center justify-between gap-1 border-b border-slate-200 bg-white/95 px-2" style={{ height: HEAD - 8 }}>
                  <span className={`text-[11px] font-bold ${used ? 'text-slate-700' : 'text-slate-300'}`}>Bước {c + 1}</span>
                  {!readOnly && <button type="button" onClick={ev => { ev.stopPropagation(); addNode('tank', c) }} disabled={!types.length} title={`Thêm chặng bồn vào Bước ${c + 1}`} aria-label={`Thêm chặng bồn vào Bước ${c + 1}`}
                    className="touch-target inline-flex h-5 w-5 items-center justify-center rounded border border-slate-200 text-slate-500 hover:bg-sky-50 hover:text-sky-700 disabled:opacity-40"><Plus className="h-3 w-3" /></button>}
                </div>
              </div>
            )
          })}
          <svg className="absolute inset-0 pointer-events-none" width={size.w} height={size.h}>
            <defs>
              {(['BASE', 'DICH', 'MIX'] as const).map(b => (
                <marker key={b} id={`arr-${b}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill={BRANCH_UI[b].line} />
                </marker>
              ))}
            </defs>
            {graph.edges.map(e => {
              const a = byId.get(e.from), b = byId.get(e.to)
              if (!a || !b) return null
              const key = `${e.from}>${e.to}`
              const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2
              const mx = (x1 + x2) / 2, c = Math.max(26, Math.abs(x2 - x1) / 2)
              const d = `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2 - 2},${y2}`
              const br = branches.get(e.from) ?? 'BASE'
              const on = sel?.kind === 'edge' && sel.id === key
              return (
                <g key={key} className="cursor-pointer pointer-events-auto" data-edge={key} onClick={ev => { ev.stopPropagation(); setSel({ kind: 'edge', id: key }) }}>
                  <path d={d} fill="none" stroke="transparent" strokeWidth={16} />
                  <path d={d} fill="none" stroke={BRANCH_UI[br].line} strokeWidth={on ? 3 : 1.8} markerEnd={`url(#arr-${br})`} />
                  {e.machine && (
                    <g>
                      <rect x={mx - 26} y={(y1 + y2) / 2 - 9} width={52} height={18} rx={4} fill="#fff" stroke={BRANCH_UI[br].line} strokeWidth={1} />
                      <text x={mx} y={(y1 + y2) / 2 + 4} textAnchor="middle" fontSize={10} fontWeight={700} fill="#0f172a">{e.machine}</text>
                    </g>
                  )}
                </g>
              )
            })}
            {link && (() => { const a = byId.get(link.from); return a ? <line x1={a.x + W} y1={a.y + H / 2} x2={link.x} y2={link.y} stroke={over ? '#059669' : '#0284c7'} strokeWidth={2.5} strokeDasharray={over ? undefined : '5 4'} /> : null })()}
          </svg>
          {graph.nodes.map(n => {
            const br = n.kind === 'tank' ? branches.get(n.id) ?? 'BASE' : null
            const on = sel?.kind === 'node' && sel.id === n.id
            const isBad = bad?.has(n.id)
            return (
              <div key={n.id} data-node={n.id} role="button" tabIndex={0} aria-label={`Ô ${n.name}`}
                className={`absolute z-[2] select-none rounded-lg border-2 px-2 py-1 shadow-sm ${readOnly ? '' : 'cursor-grab active:cursor-grabbing'} ${n.kind === 'fill' ? 'border-emerald-500 bg-emerald-50 rounded-full flex items-center justify-center' : br ? BRANCH_UI[br].box : ''} ${on ? 'ring-2 ring-offset-1 ring-sky-500' : ''} ${isBad ? '!border-red-500 !bg-red-50' : ''} ${over === n.id ? 'ring-4 ring-emerald-400' : tapFrom && tapFrom !== n.id ? 'ring-2 ring-sky-300' : ''}`}
                style={{ left: n.x, top: n.y, width: W, height: H, touchAction: 'none' }}
                onClick={ev => {
                  ev.stopPropagation()
                  if (tapFrom && tapFrom !== n.id) { addEdge(tapFrom, n.id); setTapFrom(null); return }
                  if (!drag.current?.moved) setSel({ kind: 'node', id: n.id })
                }}
                onPointerDown={ev => {
                  if (readOnly || (ev.target as HTMLElement).dataset.handle) return
                  const p = pt(ev); drag.current = { id: n.id, dx: p.x - n.x, dy: p.y - n.y, moved: false }
                  ev.currentTarget.setPointerCapture(ev.pointerId)
                }}
                onPointerMove={ev => {
                  const d = drag.current
                  if (!d || d.id !== n.id) return
                  // gióng NGAY vào ô lưới của cột / hàng gần nhất — ô nhảy từng ô lưới, không bao giờ lệch
                  const p = pt(ev), x = colX(colOf(p.x - d.dx)), y = rowY(rowOf(p.y - d.dy))
                  const cur = gref.current.nodes.find(k => k.id === n.id)
                  if (cur && (x !== cur.x || y !== cur.y)) { d.moved = true; patchNode(n.id, { x, y }) }
                }}
                onPointerUp={() => {
                  const d = drag.current
                  // thả trùng ô lưới đang có ô khác ⇒ xuống hàng trống kế tiếp của cột đó
                  const cur = gref.current.nodes.find(k => k.id === n.id)
                  if (d?.moved && cur && gref.current.nodes.some(k => k.id !== n.id && k.x === cur.x && k.y === cur.y))
                    patchNode(n.id, { y: rowY(freeRow(gref.current.nodes, colOf(cur.x), rowOf(cur.y), n.id)) })
                  setTimeout(() => { if (drag.current === d) drag.current = null }, 0)
                }}>
                {n.kind === 'fill' ? <span className="text-xs font-bold text-emerald-800 flex items-center gap-1"><Flag className="h-3.5 w-3.5" />Rót</span> : <>
                  <div className="flex items-center gap-1 min-w-0">
                    {br && <span className={`shrink-0 rounded px-1 text-[9px] font-bold leading-4 ${BRANCH_UI[br].chip}`}>{BRANCH_UI[br].label}</span>}
                    {n.qa && <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-700" aria-label="Cần QA" />}
                    {n.tank_ids.length > 0 && <span className="shrink-0 inline-flex items-center text-[9px] text-slate-600"><Pin className="h-2.5 w-2.5" />{n.tank_ids.length}</span>}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-900 leading-tight break-words line-clamp-2">{n.name || typeName(n.type)}</div>
                  <div className={`text-[10px] leading-tight ${n.type ? 'text-slate-500' : 'text-red-600'}`}>{typeName(n.type)}</div>
                </>}
                {!readOnly && n.kind === 'tank' && (
                  <span data-handle="1" title="Kéo sang ô khác để nối" aria-label={`Nối từ ${n.name}`}
                    className={`absolute -right-3 top-1/2 -translate-y-1/2 h-6 w-6 rounded-full border-2 border-white shadow ${tapFrom === n.id || link?.from === n.id ? 'bg-sky-600' : 'bg-slate-500 hover:bg-sky-600'} cursor-crosshair`}
                    style={{ touchAction: 'none' }}
                    onClick={ev => ev.stopPropagation()}
                    onPointerDown={ev => {
                      ev.stopPropagation(); ev.preventDefault()
                      const p = pt(ev); linkRef.current = { from: n.id, sx: ev.clientX, sy: ev.clientY }; setLink({ from: n.id, x: p.x, y: p.y })
                      ev.currentTarget.setPointerCapture(ev.pointerId)
                    }}
                    onPointerMove={ev => {
                      const l = linkRef.current
                      if (!l || l.from !== n.id) return
                      const p = pt(ev); setLink({ from: n.id, x: p.x, y: p.y }); setOver(hitNear(p.x, p.y, n.id)?.id ?? null)
                    }}
                    onPointerUp={ev => {
                      const l = linkRef.current
                      if (!l || l.from !== n.id) return
                      endLink()
                      // quyết định tính từ TOẠ ĐỘ điểm bấm → điểm nhả (không đọc state — nhả nhanh thì state còn bản cũ; C148)
                      const d = linkDrop(gref.current.nodes, n.id, { x: l.sx, y: l.sy }, { x: ev.clientX, y: ev.clientY }, pt(ev))
                      if (d.kind === 'link') addEdge(n.id, d.to)
                      else if (d.kind === 'tap') setTapFrom(f => (f === n.id ? null : n.id))
                    }}
                    onPointerCancel={endLink} />
                )}
              </div>
            )
          })}
          {!graph.nodes.length && <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-400 pointer-events-none">Chưa có ô nào — bấm "+" ở đầu cột Bước 1, hoặc chọn một sơ đồ mẫu.</div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        {(['BASE', 'DICH', 'MIX'] as const).map(b => <span key={b} className="inline-flex items-center gap-1"><span className={`rounded px-1 font-bold leading-4 ${BRANCH_UI[b].chip}`}>{BRANCH_UI[b].label}</span>{b === 'BASE' ? 'mẻ BTP' : b === 'DICH' ? 'mẻ dịch' : 'hai nhánh gặp nhau'}</span>)}
        <span className="inline-flex items-center gap-1"><ShieldCheck className="h-3 w-3 text-emerald-700" />cần QA đạt mới chuyển tiếp</span>
        <span className="inline-flex items-center gap-1"><Pin className="h-3 w-3" />ghim bồn cụ thể</span>
      </div>

      {selNode && selNode.kind === 'tank' && !readOnly && (
        <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2" data-testid="route-node-editor" onClick={e => e.stopPropagation()}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div><Label className="text-xs">Tên chặng</Label>
              <Input value={selNode.name} maxLength={40} onChange={e => patchNode(selNode.id, { name: e.target.value })} className="h-9 sm:h-8 text-xs mt-0.5" aria-label="Tên chặng" /></div>
            <div><Label className="text-xs">Loại bồn <span className="text-red-500">*</span></Label>
              <SingleSelect value={selNode.type ?? ''} searchable={false} triggerClassName="h-9 sm:h-8 text-xs mt-0.5" placeholder="Chọn loại bồn"
                onChange={v => patchNode(selNode.id, { type: v, tank_ids: [], ...(selNode.name === typeName(selNode.type) || !selNode.name ? { name: typeName(v) } : {}) })}
                options={types.filter(t => t.is_active || t.code === selNode.type).map(t => ({ value: t.code, label: t.name }))} /></div>
          </div>
          {isStart(selNode.id) && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs"><span className="font-semibold">Chặng đầu của mẻ nào</span><br /><span className="text-[11px] text-slate-500">Base = mẻ BTP khai bồn ở chặng này · Dịch = mẻ dịch khai bồn ở chặng này.</span></span>
              <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-medium shrink-0" role="radiogroup" aria-label="Nhánh của chặng đầu">
                {(['BASE', 'DICH'] as const).map((b, i) => (
                  <button key={b} type="button" role="radio" aria-checked={(selNode.branch ?? 'BASE') === b} onClick={() => patchNode(selNode.id, { branch: b })}
                    className={`h-9 sm:h-7 px-3 ${i > 0 ? 'border-l border-slate-200 ' : ''}${(selNode.branch ?? 'BASE') === b ? BRANCH_UI[b].chip : 'text-slate-600 hover:bg-slate-50'}`}>{BRANCH_UI[b].label}</button>
                ))}
              </div>
            </div>
          )}
          <label htmlFor="route-node-qa" className="flex items-center justify-between gap-2">
            <span className="text-xs"><span className="font-semibold">Cần QA đạt mới chuyển tiếp</span><br /><span className="text-[11px] text-slate-500">Dịch tới chặng này về "chờ QA"; QA bấm đạt ở bồn rồi mới chuyển sang chặng kế.</span></span>
            <Switch id="route-node-qa" checked={selNode.qa} onCheckedChange={v => patchNode(selNode.id, { qa: v })} />
          </label>
          <div>
            <Label className="text-xs">Ghim bồn được dùng ở chặng này</Label>
            <p className="text-[11px] text-slate-500">Không ghim = bồn nào thuộc loại "{typeName(selNode.type)}" cũng được.</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {!pinnable.length && <span className="text-[11px] text-slate-400">Chưa có bồn nào thuộc loại này — khai loại bồn cho bồn ở trang Bồn.</span>}
              {pinnable.map(t => {
                const on = selNode.tank_ids.includes(t.id)
                return <button key={t.id} type="button" aria-pressed={on} title={t.warehouse_name ?? undefined}
                  onClick={() => patchNode(selNode.id, { tank_ids: on ? selNode.tank_ids.filter(x => x !== t.id) : [...selNode.tank_ids, t.id] })}
                  className={`touch-target rounded-md border px-2 py-1 text-xs font-mono ${on ? 'border-sky-500 bg-sky-50 text-sky-900 font-semibold' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{t.code}</button>
              })}
            </div>
          </div>
          <div className="flex justify-end"><Button type="button" variant="outline" size="sm" className="h-9 sm:h-7 text-xs text-red-600" onClick={() => removeNode(selNode.id)}><Trash2 className="h-3.5 w-3.5 mr-1" />Xoá ô</Button></div>
        </div>
      )}
      {selNode && selNode.kind === 'fill' && !readOnly && (
        <div className="rounded-lg border border-slate-200 bg-white p-2.5 flex items-center justify-between gap-2" onClick={e => e.stopPropagation()}>
          <span className="text-xs text-slate-600">Ô <b>Rót</b> = máy rót (Sổ đóng gói). Chặng nối vào ô này là <b>chặng cuối</b> — máy rót chỉ rút từ bồn ở chặng đó.</span>
          <Button type="button" variant="outline" size="sm" className="h-9 sm:h-7 text-xs text-red-600 shrink-0" onClick={() => removeNode(selNode.id)}><Trash2 className="h-3.5 w-3.5 mr-1" />Xoá ô</Button>
        </div>
      )}
      {selEdge && !readOnly && (
        <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2" data-testid="route-edge-editor" onClick={e => e.stopPropagation()}>
          <p className="text-xs font-semibold">Đường chuyển {byId.get(selEdge.from)?.name} → {byId.get(selEdge.to)?.name}</p>
          <div><Label className="text-xs">Máy trên đường chuyển</Label>
            <Input value={selEdge.machine ?? ''} maxLength={20} placeholder="vd UHT — để trống nếu chuyển thẳng" className="h-9 sm:h-8 text-xs mt-0.5" aria-label="Máy trên đường chuyển"
              onChange={e => onChange({ ...graph, edges: graph.edges.map(x => (x === selEdge ? { ...x, machine: e.target.value.toUpperCase() || null } : x)) })} />
            <TipNote className="mt-0.5" label="Có máy ⇒ phải khai máy lúc chuyển" tip="Lúc chuyển chặng người làm phải khai máy đã dùng (vd UHT-01); máy ghi vào sổ bồn để truy xuất." /></div>
          <div className="flex justify-end"><Button type="button" variant="outline" size="sm" className="h-9 sm:h-7 text-xs text-red-600" onClick={() => removeEdge(`${selEdge.from}>${selEdge.to}`)}><Trash2 className="h-3.5 w-3.5 mr-1" />Xoá mũi tên</Button></div>
        </div>
      )}
    </div>
  )
}
