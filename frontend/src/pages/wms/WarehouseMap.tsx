// SƠ ĐỒ KHO bản một (08/09/2026) — bản vẽ 2D nhìn từ trên xuống, 1 ô lưới = 1 chân pallet.
// User chốt sau 8 vòng brainstorm: 2D là CHÍNH (vẽ, mọi lớp phủ, PDA), 3D chỉ là góc nhìn phụ (đợt sau).
// Các TẦNG của cùng chân kệ (A12_T1..T4) dùng CHUNG một ô — bấm ô mở "cột tầng" ở pane phải.
// VỊ TRÍ KÉO DÀI THEO SỨC CHỨA (user 08/09, theo bản vẽ Excel của kho: dãy 43 pallet = vệt 43 ô, mỗi ô một dấu ×):
// khi đặt/rải, khối mặc định = max_pallets × 1 theo hướng chọn; lớp phủ Tồn tô từng ô pallet có hàng.
// Ô có vị trí chứa hàng hoặc tường = chắn; ô trống/cửa/bãi/điểm đầu dãy = lối đi ⇒ đường đi = BFS
// (utils/warehouseGrid — cùng bản với backend). Không lưu khoảng cách: bản vẽ là nguồn duy nhất.
//
// Ba lớp phủ: Tồn theo ô · Đường đi (từ một cửa tới ô đang chọn) · Không.
// Trình vẽ (quyền warehouse_map.edit, chỉ desktop): dựng khung, rải dãy bằng một vệt kéo, đặt lẻ, tô tường
// (bấm hoặc kéo vệt), chấm cửa/bãi/điểm đầu dãy, gợi ý điểm đầu dãy, gỡ, đánh Kệ/Sàn cả chân kệ.
// Chọn nhiều (Ctrl+bấm · Shift+kéo khung · Ctrl+A) · dời bằng mũi tên · Delete gỡ · Hoàn tác/Làm lại (Ctrl+Z/Y,
// 50 bước): mọi thao tác ghi máy chủ đều kèm bước ngược; gỡ cửa hoàn tác được vì BE hồi sinh dòng mềm cùng mã.
// Khung + tường là NHÁP cục bộ tới khi "Lưu khung" — chỉ reset khi bản khung đã lưu trên máy chủ đổi, KHÔNG reset
// theo mỗi lần refetch (đặt một chân kệ xong mà mất tường đang tô là bẫy bản đầu).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { zoomAt, fitView, pinchView } from '@/utils/panZoom'
import { useNavigate } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { Map as MapIcon, Pencil, Eye, Save, Maximize2, MousePointer2, Hand, Grid3x3, Brush, DoorOpen, Eraser, Sparkles, Trash2, X, Package, BookOpen, Undo2, Redo2, Box } from 'lucide-react'
import { WarehouseMap3D } from '@/components/wms/WarehouseMap3D'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SummaryBand, type BandTile } from '@/components/shared/SummaryBand'
import { SearchInput } from '@/components/shared/SearchInput'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { WarehouseMapGuide } from '@/components/wms/WarehouseMapGuide'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useScopedWarehouses } from '@/hooks/useUserScope'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useAuthStore } from '@/stores/authStore'
import { can, isAdmin, type ModulePermissions } from '@/config/permissions'
import { toast } from '@/components/ui/use-toast'
import { formatDateTime, formatTimestampTime } from '@/utils/formatters'
import { useWarehouseDocks, useWarehouseTypes } from '@/api/hooks'
import type { DockStatus } from '@/types'
import {
  useWarehouseMap, useWarehouseMapOccupancy, useWarehouseMapFind,
  useSaveMapFrame, useAssignCells, useSetFootprintRack, useCreateMapObject, useRenameMapObject, useDeleteMapObject,
  type MapLoc, type MapKind, type MapOccupancy, type CellAssign,
} from '@/api/warehouseMap'
import {
  buildBlockedMask, bfsFrom, pathToCells, distanceToCells, lineCells, naturalCompare, inFrame,
  type GridFrame, type GridCell,
} from '@/utils/warehouseGrid'
import { groupFootprints, KIND_LABEL, KIND_COLOR, ZONE_PALETTE, type Footprint } from '@/utils/warehouseFootprint'

const nf = new Intl.NumberFormat('vi-VN')
function apiMsg(err: unknown) {
  return (err as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? String(err)
}

// ─── Kiểu dữ liệu dẫn xuất ──────────────────────────────────────────────────────────────────────
// Chân kệ (Footprint) + groupFootprints + bảng màu nằm ở utils/warehouseFootprint.ts — dùng chung với góc nhìn 3D.
type Tool = 'select' | 'pan' | 'place' | 'line' | 'wall' | 'object' | 'erase'
type Overlay = 'stock' | 'path' | 'none'
type Dir = 'R' | 'L' | 'D' | 'U'
interface Rect { x: number; y: number; w: number; h: number }
interface HistEntry { label: string; undo: () => Promise<unknown>; redo: () => Promise<unknown> }
type ClickMods = { ctrl: boolean }

const DIRS: { d: Dir; label: string; tip: string }[] = [
  { d: 'R', label: '→', tip: 'Dãy kéo dài sang phải từ ô đầu' }, { d: 'L', label: '←', tip: 'Dãy kéo dài sang trái' },
  { d: 'D', label: '↓', tip: 'Dãy kéo dài xuống dưới' }, { d: 'U', label: '↑', tip: 'Dãy kéo dài lên trên' },
]
const DIR_VEC: Record<Dir, GridCell> = { R: { x: 1, y: 0 }, L: { x: -1, y: 0 }, D: { x: 0, y: 1 }, U: { x: 0, y: -1 } }
const HIST_MAX = 50

// Tô theo % đầy (lớp Tồn theo ô khi thu nhỏ — không còn nhìn ra từng ô pallet): 0 → trắng, tăng dần tông sky
function stockColor(ratio: number): string {
  if (ratio <= 0) return '#ffffff'
  if (ratio < 0.25) return '#e0f2fe'
  if (ratio < 0.5) return '#bae6fd'
  if (ratio < 0.75) return '#7dd3fc'
  if (ratio < 1) return '#38bdf8'
  return '#0284c7'
}
function rectCells(r: Rect): GridCell[] {
  const out: GridCell[] = []
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) out.push({ x, y })
  return out
}
// Sức chứa vẽ = số pallet tối đa lớn nhất trong các tầng của chân kệ (ô kệ 1 pallet/tầng → 1 ô; sàn 43 → 43 ô)
function capLen(f: Footprint): number {
  return Math.min(100, Math.max(1, ...f.locs.map(l => (l.max_pallets > 0 ? l.max_pallets : 0))))
}
// Khối pallet theo sức chứa từ ô đầu: kéo dài theo hướng `dir`, xếp thành `rows` hàng (hàng thứ 2.. nằm về phía
// dưới/phải của ô đầu). 100 pallet · 1 hàng = vệt 100 ô; 100 pallet · 10 hàng = khối 10×10 (vị trí GỘP lớn, user 08/09:
// "vị trí Lẻ cả cụm 100 pallet, không muốn tách, chạy một hàng dài không hợp lý"). Chạm mép / ô không trống → cắt
// ngắn theo chiều dài; xếp nhiều hàng mà không vừa thì rơi về 1 hàng. null = chính ô đầu không trống.
function blockFrom(head: GridCell, cap: number, dir: Dir, rows: number, frame: GridFrame, isFree: (c: GridCell) => boolean): Rect | null {
  const v = DIR_VEC[dir], horiz = v.y === 0
  const depth = Math.max(1, Math.min(rows, cap))
  const rectOf = (n: number, d: number): Rect => {
    const end = { x: head.x + v.x * (n - 1), y: head.y + v.y * (n - 1) }
    const x0 = Math.min(head.x, end.x), y0 = Math.min(head.y, end.y)
    return horiz ? { x: x0, y: y0, w: n, h: d } : { x: x0, y: y0, w: d, h: n }
  }
  const ok = (r: Rect) => r.x >= 0 && r.y >= 0 && r.x + r.w <= frame.width && r.y + r.h <= frame.height && rectCells(r).every(isFree)
  for (const d of depth > 1 ? [depth, 1] : [1]) {
    const len = Math.ceil(cap / d)
    let n = 0
    while (n < len && ok(rectOf(n + 1, d))) n++
    if (n > 0) return rectOf(n, d)
  }
  return null
}
// Khối gần vuông chứa đủ sức chứa (gợi ý cho pane "Khối")
function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every(x => b.includes(x))
}
function squareFor(cap: number): { w: number; h: number } {
  const w = Math.max(1, Math.ceil(Math.sqrt(cap)))
  return { w, h: Math.max(1, Math.ceil(cap / w)) }
}
// Khối cố định w×h neo tại ô đầu — chỉ đặt khi trọn khối trống và nằm trong khung
function blockAt(head: GridCell, w: number, h: number, frame: GridFrame, isFree: (c: GridCell) => boolean): Rect | null {
  const r = { x: head.x, y: head.y, w, h }
  if (r.x + w > frame.width || r.y + h > frame.height) return null
  return rectCells(r).every(isFree) ? r : null
}

function useIsLg() {
  const [lg, setLg] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1024px)')
    const on = () => setLg(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return lg
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════
// `embedded` (21/09): Sơ đồ kho là TAB "Sơ đồ" của trang Vị trí kho — trang cha đã có khung card + dải tab
// nên bản nhúng bỏ đệm/card/tiêu đề riêng, chỉ giữ toolbar + band + canvas. Route cũ /wms/warehouse-map
// chuyển hướng về /wms/locations?tab=map (link trong thông báo/hướng dẫn cũ vẫn mở đúng chỗ).
export default function WarehouseMap({ embedded = false }: { embedded?: boolean } = {}) {
  const navigate = useNavigate()
  const isLg = useIsLg()
  const user = useAuthStore(s => s.user)
  const perms = (user?.module_permissions as ModulePermissions | null) ?? null
  const canEdit = isAdmin(user) || can(perms, 'warehouse_map', 'edit')

  const { warehouseId, zones, overlay } = useWmsFilterStore(s => s.warehouseMap)
  const setWM = useWmsFilterStore(s => s.setWarehouseMap)
  const setInventory = useWmsFilterStore(s => s.setInventory)
  const { data: rawWarehouses = [] } = useScopedWarehouses(true)
  const warehouses = rawWarehouses as { id: string; name: string }[]
  const effectiveWhId = warehouseId && warehouses.some(w => w.id === warehouseId) ? warehouseId : (warehouses[0]?.id ?? '')
  useEffect(() => { if (effectiveWhId && effectiveWhId !== warehouseId) setWM({ warehouseId: effectiveWhId }) }, [effectiveWhId, warehouseId, setWM])

  const mapQ = useWarehouseMap(effectiveWhId)
  const data = mapQ.data
  const dataRef = useRef(data); dataRef.current = data
  const locsRef = useRef<MapLoc[]>([]); locsRef.current = data?.locations ?? []
  const occQ = useWarehouseMapOccupancy(effectiveWhId, !!data)
  const occByLoc = useMemo(() => new Map((occQ.data ?? []).map(o => [o.location_id, o])), [occQ.data])
  // Xe đang ở cửa (09/09): 1 RPC, realtime theo GroupDeliveryOrder → ô cửa trên bản vẽ hiện "n/m xe", pane cửa liệt kê chuyến
  const docksQ = useWarehouseDocks(effectiveWhId, !!data)
  const dockByLoc = useMemo(() => new Map((docksQ.data ?? []).map(d => [d.id, d])), [docksQ.data])

  const [search, setSearch] = useState('')
  const searchDeb = useDebouncedValue(search, 300)
  const findQ = useWarehouseMapFind(effectiveWhId, searchDeb)
  const hitLocIds = useMemo(() => new Set((findQ.data ?? []).map(h => h.location_id)), [findQ.data])

  const [editing, setEditing] = useState(false)
  useEffect(() => { if (!canEdit || !isLg) setEditing(false) }, [canEdit, isLg])
  // Góc nhìn 3D CHỈ XEM (09/09): dựng từ cùng dữ liệu, chỉ desktop (PDA yếu WebGL); mở 3D là thóat trình vẽ
  const [view3d, setView3d] = useState(false)
  useEffect(() => { if (!isLg) setView3d(false) }, [isLg])
  const [tool, setTool] = useState<Tool>('select')
  const [placingKey, setPlacingKey] = useState<string | null>(null)
  const [lineZone, setLineZone] = useState<string | null>(null)
  const [byCapacity, setByCapacity] = useState(true)
  const [dir, setDir] = useState<Dir>('R')
  const [rows, setRows] = useState(1)      // xếp sức chứa thành N hàng (1 = vệt; 10 → 100 pallet = 10×10)
  const [span, setSpan] = useState({ w: 1, h: 1 })
  const [err, setErr] = useState<string | null>(null)
  const [guideOpen, setGuideOpen] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)   // giữ Space = rê bản vẽ tạm (như trình vẽ)

  // Khung NHÁP khi sửa (kích thước + tường) — lưu một lần bằng nút Lưu khung. Chỉ đồng bộ lại từ máy chủ khi
  // BẢN ĐÃ LƯU đổi (đổi kho / người khác lưu), không theo mỗi refetch do đặt vị trí.
  const [draft, setDraft] = useState<{ width: number; height: number; cell_m: number; blocked: [number, number][] } | null>(null)
  const savedKey = data ? `${data.warehouse.id}|${data.map ? JSON.stringify([data.map.width, data.map.height, Number(data.map.cell_m), data.map.blocked ?? []]) : 'none'}` : ''
  useEffect(() => {
    const d = dataRef.current
    if (!d) return
    setDraft(d.map ? { width: d.map.width, height: d.map.height, cell_m: Number(d.map.cell_m), blocked: d.map.blocked ?? [] }
                   : { width: 60, height: 40, cell_m: 1.2, blocked: [] })
  }, [savedKey])
  const frame: GridFrame | null = draft ? { width: draft.width, height: draft.height } : null
  const hasSavedFrame = !!data?.map
  const frameDirty = !!(data && draft && (!data.map || data.map.width !== draft.width || data.map.height !== draft.height
    || Number(data.map.cell_m) !== draft.cell_m || JSON.stringify(data.map.blocked ?? []) !== JSON.stringify(draft.blocked)))

  const footprints = useMemo(() => groupFootprints(data?.locations ?? []), [data])
  const fpByKey = useMemo(() => new Map(footprints.map(f => [f.key, f])), [footprints])
  const zoneList = useMemo(() => [...new Set(footprints.filter(f => f.kind === 'STORAGE').map(f => f.sub_code))].sort(naturalCompare), [footprints])
  const zoneColor = useMemo(() => new Map(zoneList.map((z, i) => [z, ZONE_PALETTE[i % ZONE_PALETTE.length]])), [zoneList])
  const placed = useMemo(() => footprints.filter(f => f.anchor), [footprints])
  const unplaced = useMemo(() => footprints.filter(f => !f.anchor && f.kind === 'STORAGE').sort((a, b) => naturalCompare(a.sub_code, b.sub_code) || naturalCompare(a.label, b.label)), [footprints])
  const objects = useMemo(() => footprints.filter(f => f.kind !== 'STORAGE'), [footprints])
  // Ô → chân kệ (tra khi bấm)
  const cellOwner = useMemo(() => {
    const m = new Map<string, Footprint>()
    for (const f of placed) for (const c of f.cells) m.set(`${c.x},${c.y}`, f)
    return m
  }, [placed])
  const blockedSet = useMemo(() => new Set((draft?.blocked ?? []).map(([x, y]) => `${x},${y}`)), [draft?.blocked])
  const mask = useMemo(() => frame ? buildBlockedMask(frame, draft?.blocked ?? [], data?.locations ?? []) : null, [frame, draft?.blocked, data?.locations])

  // Chọn (một hoặc nhiều chân kệ) + đường đi từ cửa (chỉ khi chọn đúng một)
  const [selKeys, setSelKeys] = useState<string[]>([])
  const selectedMany = useMemo(() => selKeys.map(k => fpByKey.get(k)).filter((f): f is Footprint => !!f), [selKeys, fpByKey])
  const selected = selectedMany.length === 1 ? selectedMany[0] : null
  const selKeySet = useMemo(() => new Set(selectedMany.map(f => f.key)), [selectedMany])
  // Ô TƯỜNG cũng chọn được (bấm / Ctrl+bấm / quét khung) → kéo dời, Delete xóa — user 08/09 "tường không target được để kéo thả, xóa"
  const [selWalls, setSelWalls] = useState<string[]>([])
  const selWallSet = useMemo(() => new Set(selWalls.filter(k => blockedSet.has(k))), [selWalls, blockedSet])
  const cellKey = (c: GridCell) => `${c.x},${c.y}`
  const keyCell = (k: string): GridCell => { const [x, y] = k.split(',').map(Number); return { x, y } }
  const doors = useMemo(() => objects.filter(o => o.anchor && (o.kind === 'DOCK_OUT' || o.kind === 'DOCK_IN')), [objects])
  const [doorKey, setDoorKey] = useState<string>('')
  const door = (doorKey && fpByKey.get(doorKey)) || doors.find(d => d.kind === 'DOCK_OUT') || doors[0] || null
  const bfs = useMemo(() => (frame && mask && door?.anchor) ? bfsFrom(frame, mask, door.anchor) : null, [frame, mask, door])
  const path = useMemo(() => (frame && mask && bfs && selected?.anchor && overlay === 'path') ? pathToCells(frame, mask, bfs, selected.cells) : [], [frame, mask, bfs, selected, overlay])
  const selDist = (frame && mask && bfs && selected?.anchor) ? distanceToCells(frame, mask, bfs.dist, selected.cells) : -1

  // Mutations
  const saveFrame = useSaveMapFrame(effectiveWhId)
  const assign = useAssignCells(effectiveWhId)
  const setRack = useSetFootprintRack(effectiveWhId)
  const createObj = useCreateMapObject(effectiveWhId)
  const renameObj = useRenameMapObject(effectiveWhId)
  const whTypesQ = useWarehouseTypes()
  const whTypes = useMemo(() => [...(whTypesQ.data ?? [])].sort((a, b) => a.sort_order - b.sort_order).map(t => t.value), [whTypesQ.data])
  const deleteObj = useDeleteMapObject(effectiveWhId)
  // Tường là NHÁP (ghi khi Lưu khung), kệ / cửa ghi ngay ⇒ ô tường ĐÃ LƯU mà nháp đã gỡ / dời đi phải báo BE bỏ qua khi chặn
  // đặt lên tường (ST-39, 15/12). `walls` = tập tường của bản vẽ sau thao tác (mặc định: nháp hiện tại).
  const vacatedOf = (walls: [number, number][] | undefined): [number, number][] => {
    const keep = new Set((walls ?? []).map(([x, y]) => `${x},${y}`))
    return (data?.map?.blocked ?? []).filter(([x, y]) => !keep.has(`${x},${y}`))
  }
  const [histBusy, setHistBusy] = useState(false)
  const busy = saveFrame.isPending || assign.isPending || setRack.isPending || createObj.isPending || deleteObj.isPending || histBusy

  // ── Lịch sử Hoàn tác / Làm lại: mỗi thao tác ghi máy chủ (hoặc sửa nháp) đẩy một cặp undo/redo ──
  const undoRef = useRef<HistEntry[]>([])
  const redoRef = useRef<HistEntry[]>([])
  const [hist, setHist] = useState<{ undo: string | null; redo: string | null }>({ undo: null, redo: null })
  const bumpHist = () => setHist({ undo: undoRef.current[undoRef.current.length - 1]?.label ?? null, redo: redoRef.current[redoRef.current.length - 1]?.label ?? null })
  function pushHist(e: HistEntry) {
    undoRef.current.push(e)
    if (undoRef.current.length > HIST_MAX) undoRef.current.shift()
    redoRef.current = []
    bumpHist()
  }
  useEffect(() => { undoRef.current = []; redoRef.current = []; setHist({ undo: null, redo: null }); setSelKeys([]) }, [effectiveWhId])
  async function runHist(kind: 'undo' | 'redo') {
    const from = kind === 'undo' ? undoRef.current : redoRef.current
    const to = kind === 'undo' ? redoRef.current : undoRef.current
    const e = from.pop()
    if (!e) return
    setErr(null); setHistBusy(true)
    try {
      await (kind === 'undo' ? e.undo() : e.redo())
      to.push(e)
      toast({ title: `${kind === 'undo' ? 'Đã hoàn tác' : 'Đã làm lại'}: ${e.label}` })
    } catch (er) {
      from.push(e)
      setErr(`${kind === 'undo' ? 'Không hoàn tác được' : 'Không làm lại được'} "${e.label}": ${apiMsg(er)}`)
    } finally { setHistBusy(false); bumpHist() }
  }

  // Gán ô theo lô — ghi nhớ toạ độ CŨ của đúng các dòng bị đụng để hoàn tác. `also` = thay đổi nháp cục bộ (tường) đi
  // kèm cùng một bước (dời nhóm gồm cả chân kệ lẫn tường → một lần Ctrl+Z trả cả hai).
  async function runAssign(items: CellAssign[], okMsg: string, label: string,
    also?: { apply: () => void; revert: () => void; wallsBefore: [number, number][]; wallsAfter: [number, number][] }) {
    setErr(null)
    const vacAfter = vacatedOf(also?.wallsAfter ?? draft?.blocked), vacBefore = vacatedOf(also?.wallsBefore ?? draft?.blocked)
    const byId = new Map(locsRef.current.map(l => [l.id, l]))
    const before: CellAssign[] = items.map(i => {
      const l = byId.get(i.location_id)
      return { location_id: i.location_id, grid_x: l?.grid_x ?? null, grid_y: l?.grid_y ?? null, grid_w: l?.grid_w ?? 1, grid_h: l?.grid_h ?? 1 }
    })
    try {
      const r = await assign.mutateAsync({ items, vacated_walls: vacAfter })
      also?.apply()
      toast({ title: okMsg, description: `${nf.format(r.updated)} dòng vị trí đã cập nhật` })
      pushHist({ label, undo: () => assign.mutateAsync({ items: before, vacated_walls: vacBefore }).then(() => also?.revert()),
        redo: () => assign.mutateAsync({ items, vacated_walls: vacAfter }).then(() => also?.apply()) })
    } catch (e) { setErr(apiMsg(e)) }
  }
  const isFreeCell = (c: GridCell) => { const k = `${c.x},${c.y}`; return !cellOwner.has(k) && !blockedSet.has(k) }
  function placeFootprint(f: Footprint, at: GridCell) {
    if (!frame) return
    const cap = capLen(f)
    const rect = f.kind === 'STORAGE' && !byCapacity ? blockAt(at, span.w, span.h, frame, isFreeCell)
      : blockFrom(at, f.kind === 'STORAGE' ? cap : 1, dir, rows, frame, isFreeCell)
    if (!rect) { setErr(byCapacity ? 'Ô này không trống' : `Khối ${span.w}×${span.h} tại ô này chạm mép khung hoặc ô đã có — chọn ô khác hay đổi khối`); return }
    const cut = byCapacity && f.kind === 'STORAGE' && rect.w * rect.h < cap ? ` (cắt ngắn còn ${rect.w * rect.h}/${cap} ô — chạm mép hoặc ô đã có)` : ''
    void runAssign(f.locs.map(l => ({ location_id: l.id, grid_x: rect.x, grid_y: rect.y, grid_w: rect.w, grid_h: rect.h })), `Đã đặt ${f.label}${cut}`, `Đặt ${f.label}`)
  }
  function unplaceMany(fs: Footprint[]) {
    const storage = fs.filter(f => f.kind === 'STORAGE' && f.anchor)
    const objs = fs.filter(f => f.kind !== 'STORAGE')
    if (fs.length === 1 && objs.length === 1) { deleteObject(objs[0]); return }
    if (!storage.length) { setErr('Cửa / bãi gỡ từng cái: chọn một cửa rồi bấm Gỡ, hoặc dùng công cụ Gỡ'); return }
    void runAssign(storage.flatMap(f => f.locs.map(l => ({ location_id: l.id, grid_x: null, grid_y: null }))),
      storage.length === 1 ? `Đã gỡ ${storage[0].label} khỏi bản vẽ` : `Đã gỡ ${storage.length} chân kệ khỏi bản vẽ${objs.length ? ` · ${objs.length} cửa/bãi giữ nguyên` : ''}`,
      storage.length === 1 ? `Gỡ ${storage[0].label}` : `Gỡ ${storage.length} chân kệ`)
    setSelKeys([])
  }
  // Dời cả nhóm đang chọn (mũi tên / kéo chuột) — chân kệ qua RPC (kiểm trùng với chân kệ NGOÀI nhóm, trong nhóm dời cùng nhau
  // nên không tự đè nhau); ô tường dời trong nháp (Lưu khung mới ghi). Một bước lịch sử cho cả hai.
  function moveSelected(dx: number, dy: number) {
    if (!frame) return
    const fs = selectedMany.filter(f => f.anchor)
    const walls = [...selWallSet].map(keyCell)
    if (!fs.length && !walls.length) return
    for (const f of fs) {
      const a = f.anchor as GridCell
      if (a.x + dx < 0 || a.y + dy < 0 || a.x + dx + f.w > frame.width || a.y + dy + f.h > frame.height) { setErr('Chạm mép khung — không dời được nhóm này'); return }
    }
    const movingKeys = new Set(fs.map(f => f.key))
    const shifted = walls.map(c => ({ x: c.x + dx, y: c.y + dy }))
    for (const c of shifted) {
      if (!inFrame(frame, c.x, c.y)) { setErr('Chạm mép khung — không dời được nhóm này'); return }
      const o = cellOwner.get(cellKey(c))
      if (o && !movingKeys.has(o.key)) { setErr(`Ô (${c.x}, ${c.y}) đang là ${o.label} — không đặt tường lên vị trí`); return }
    }
    const prevBlocked = draft?.blocked ?? []
    const nextBlocked: [number, number][] = walls.length
      ? [...prevBlocked.filter(([x, y]) => !selWallSet.has(`${x},${y}`)), ...shifted.map(c => [c.x, c.y] as [number, number])]
      : prevBlocked
    // Kệ không rơi lên tường của bản vẽ SAU khi dời (tường đứng yên + tường dời cùng nhóm) — BE cũng chặn (ON_WALL), chặn sớm ở đây
    // để báo đúng ô thay vì một lượt gọi hỏng (ST-39, 15/12)
    const wallAfter = new Set(nextBlocked.map(([x, y]) => `${x},${y}`))
    for (const f of fs) {
      const a = f.anchor as GridCell
      for (let ix = 0; ix < f.w; ix++) for (let iy = 0; iy < f.h; iy++) {
        const x = a.x + dx + ix, y = a.y + dy + iy
        if (wallAfter.has(`${x},${y}`)) { setErr(`Ô (${x}, ${y}) là tường — không dời ${f.label} lên đó`); return }
      }
    }
    const applyWalls = () => { setDraft(dr => dr ? { ...dr, blocked: nextBlocked } : dr); setSelWalls(shifted.map(cellKey)) }
    const revertWalls = () => { setDraft(dr => dr ? { ...dr, blocked: prevBlocked } : dr); setSelWalls(walls.map(cellKey)) }
    const who = fs.length + walls.length === 1 ? (fs[0]?.label ?? 'ô tường') : `${fs.length ? `${fs.length} chân kệ` : ''}${fs.length && walls.length ? ' + ' : ''}${walls.length ? `${walls.length} ô tường` : ''}`
    if (!fs.length) {
      applyWalls()
      pushHist({ label: `Dời ${who}`, undo: async () => revertWalls(), redo: async () => applyWalls() })
      return
    }
    const items = fs.flatMap(f => f.locs.map(l => ({ location_id: l.id, grid_x: (f.anchor as GridCell).x + dx, grid_y: (f.anchor as GridCell).y + dy, grid_w: f.w, grid_h: f.h })))
    void runAssign(items, `Đã dời ${who}`, `Dời ${who}`, walls.length ? { apply: applyWalls, revert: revertWalls, wallsBefore: prevBlocked, wallsAfter: nextBlocked } : undefined)
  }
  // Delete: gỡ chân kệ đang chọn (RPC) + xóa ô tường đang chọn (nháp)
  function removeSelection() {
    const walls = [...selWallSet]
    if (walls.length) {
      const cur = draft?.blocked ?? []
      setBlocked(cur.filter(([x, y]) => !selWallSet.has(`${x},${y}`)), `Xóa tường ${walls.length} ô`)
      setSelWalls([])
    }
    if (selectedMany.length) unplaceMany(selectedMany)
  }
  // Rải dãy: mỗi ô của vệt là ĐẦU một dãy; dãy kéo dài theo sức chứa, VUÔNG GÓC với vệt (vệt dọc → dãy ngang)
  function spreadLine(zone: string, a: GridCell, b: GridCell) {
    if (!frame) return
    const group = unplaced.filter(f => f.sub_code === zone)
    if (!group.length) { setErr(`Khu ${zone} không còn chân kệ nào chưa đặt`); return }
    const heads = lineCells(a, b)
    const vertical = Math.abs(b.y - a.y) >= Math.abs(b.x - a.x)
    let d: Dir = dir
    if (byCapacity) { if (vertical && (d === 'D' || d === 'U')) d = 'R'; if (!vertical && (d === 'R' || d === 'L')) d = 'D' }
    const taken = new Set<string>()
    const isFree = (c: GridCell) => isFreeCell(c) && !taken.has(`${c.x},${c.y}`)
    const items: CellAssign[] = []
    let n = 0, cut = 0, gi = 0
    for (const head of heads) {
      if (gi >= group.length) break
      const f = group[gi]
      const cap = capLen(f)
      const rect = byCapacity ? blockFrom(head, cap, d, rows, frame, isFree) : blockAt(head, span.w, span.h, frame, isFree)
      if (!rect) continue                       // ô đầu không trống (hoặc khối không vừa) → thử ô kế tiếp trên vệt
      if (byCapacity && rect.w * rect.h < cap) cut++
      for (const c of rectCells(rect)) taken.add(`${c.x},${c.y}`)
      for (const l of f.locs) items.push({ location_id: l.id, grid_x: rect.x, grid_y: rect.y, grid_w: rect.w, grid_h: rect.h })
      n++; gi++
    }
    if (!n) { setErr('Vệt kéo không đi qua ô trống nào'); return }
    const left = group.length - n
    void runAssign(items,
      `Đã rải ${n} chân kệ khu ${zone}${left ? ` (còn ${left} chưa đặt — kéo vệt tiếp)` : ''}${cut ? ` · ${cut} dãy bị cắt ngắn vì chạm mép/ô đã có` : ''}`,
      `Rải ${n} chân kệ khu ${zone}`)
  }
  // Tường là nháp cục bộ — vẫn có hoàn tác (đổi mảng ô chắn)
  function setBlocked(next: [number, number][], label: string) {
    const prev = draft?.blocked ?? []
    setDraft(dr => dr ? { ...dr, blocked: next } : dr)
    pushHist({ label, undo: async () => setDraft(dr => dr ? { ...dr, blocked: prev } : dr), redo: async () => setDraft(dr => dr ? { ...dr, blocked: next } : dr) })
  }
  function toggleWall(c: GridCell) {
    const cur = draft?.blocked ?? []
    const has = cur.some(([x, y]) => x === c.x && y === c.y)
    setBlocked(has ? cur.filter(([x, y]) => !(x === c.x && y === c.y)) : [...cur, [c.x, c.y]], has ? `Xóa tường ô (${c.x}, ${c.y})` : `Tô tường ô (${c.x}, ${c.y})`)
  }
  function paintWallLine(a: GridCell, b: GridCell) {
    const cur = draft?.blocked ?? []
    const has = (c: GridCell) => cur.some(([x, y]) => x === c.x && y === c.y)
    const erase = has(a)                         // bắt đầu trên tường = vệt xóa; bắt đầu ở ô trống = vệt tô
    const cells = lineCells(a, b).filter(c => !cellOwner.has(`${c.x},${c.y}`))
    if (!cells.length) { setErr('Vệt đi qua toàn ô đang có vị trí — gỡ vị trí trước khi tô tường'); return }
    const next: [number, number][] = erase
      ? cur.filter(([x, y]) => !cells.some(c => c.x === x && c.y === y))
      : [...cur, ...cells.filter(c => !has(c)).map(c => [c.x, c.y] as [number, number])]
    setBlocked(next, erase ? `Xóa tường ${cells.length} ô` : `Tô tường ${cells.length} ô`)
  }
  function toggleRack(fs: Footprint[], v: boolean) {
    const ids = fs.flatMap(f => f.kind === 'STORAGE' ? f.locs.map(l => l.id) : [])
    if (!ids.length) { setErr('Chỉ ô chứa hàng mới có Kệ / Sàn'); return }
    setErr(null)
    const who = fs.length === 1 ? fs[0].label : `${fs.length} chân kệ`
    setRack.mutateAsync({ location_ids: ids, is_rack: v }).then(() => {
      toast({ title: `${who}: đánh là ${v ? 'KỆ' : 'SÀN'}` })
      pushHist({ label: `Đánh ${v ? 'KỆ' : 'SÀN'} ${who}`, undo: () => setRack.mutateAsync({ location_ids: ids, is_rack: !v }), redo: () => setRack.mutateAsync({ location_ids: ids, is_rack: v }) })
    }).catch(e => setErr(apiMsg(e)))
  }
  function renameObject(f: Footprint, name: string) {
    const id = f.locs[0].id, old = f.label
    setErr(null)
    renameObj.mutateAsync({ id, name }).then(() => {
      toast({ title: 'Đã đổi tên' })
      pushHist({ label: `Đổi tên ${old} → ${name}`, undo: () => renameObj.mutateAsync({ id, name: old }), redo: () => renameObj.mutateAsync({ id, name }) })
    }).catch(e => setErr(apiMsg(e)))
  }
  // Số xe tối đa của cửa (null = không giới hạn) / pallet chờ ở điểm đầu dãy (0 = không giới hạn) — có hoàn tác
  function setDockCapacity(f: Footprint, cap: number | null) {
    const id = f.locs[0].id, old = f.locs[0].dock_capacity ?? null
    setErr(null)
    renameObj.mutateAsync({ id, dock_capacity: cap }).then(() => {
      toast({ title: `${f.label}: tối đa ${cap ?? 'không giới hạn'} xe` })
      pushHist({ label: `Sức chứa xe ${f.label} → ${cap ?? '∞'}`, undo: () => renameObj.mutateAsync({ id, dock_capacity: old }), redo: () => renameObj.mutateAsync({ id, dock_capacity: cap }) })
    }).catch(e => setErr(apiMsg(e)))
  }
  // Loại kho cửa / điểm đầu dãy nhận (ST-37, 15/12): máy chủ nhận trường này từ 10/09 mà màn chưa có ô sửa ⇒ chỉ sửa được bằng SQL.
  function setServeCategories(f: Footprint, cats: string[]) {
    const id = f.locs[0].id, old = f.locs[0].serve_categories ?? []
    const label = (c: string[]) => c.length ? c.join(', ') : 'mọi loại'
    setErr(null)
    renameObj.mutateAsync({ id, serve_categories: cats }).then(() => {
      toast({ title: `${f.label}: nhận ${label(cats)}` })
      pushHist({ label: `Loại kho ${f.label} → ${label(cats)}`, undo: () => renameObj.mutateAsync({ id, serve_categories: old }), redo: () => renameObj.mutateAsync({ id, serve_categories: cats }) })
    }).catch(e => setErr(apiMsg(e)))
  }
  function setDropCapacity(f: Footprint, mp: number) {
    const id = f.locs[0].id, old = f.locs[0].max_pallets
    setErr(null)
    renameObj.mutateAsync({ id, max_pallets: mp }).then(() => {
      toast({ title: `${f.label}: chờ tối đa ${mp || 'không giới hạn'} pallet` })
      pushHist({ label: `Pallet chờ ${f.label} → ${mp || '∞'}`, undo: () => renameObj.mutateAsync({ id, max_pallets: old }), redo: () => renameObj.mutateAsync({ id, max_pallets: mp }) })
    }).catch(e => setErr(apiMsg(e)))
  }
  // Gỡ cửa/bãi (mềm ở BE). Hoàn tác = tạo lại cùng tên tại cùng ô → BE hồi sinh dòng cũ.
  function deleteObject(f: Footprint) {
    const kind = f.kind
    if (kind === 'STORAGE') return
    const l = f.locs[0], a = f.anchor
    setErr(null)
    deleteObj.mutateAsync(l.id).then(() => {
      toast({ title: `Đã gỡ ${f.label}` })
      if (a) {
        const body = { kind, name: f.label, grid_x: a.x, grid_y: a.y, grid_w: f.w, grid_h: f.h, vacated_walls: vacatedOf(draft?.blocked) }
        let curId = l.id
        pushHist({ label: `Gỡ ${f.label}`, undo: () => createObj.mutateAsync(body).then(r => { curId = r.id }), redo: () => deleteObj.mutateAsync(curId) })
      }
      setSelKeys(s => s.filter(k => k !== f.key))
    }).catch(e => setErr(apiMsg(e)))
  }
  function viewStock(fs: Footprint[]) {
    const codes = fs.flatMap(f => f.kind === 'STORAGE' ? f.locs.map(l => l.location_code) : []).slice(0, 300)
    if (!codes.length) { setErr('Chọn ô chứa hàng để xem tồn'); return }
    setInventory({ warehouseIds: [effectiveWhId], filterLocations: codes, page: 1 })
    navigate('/wms/inventory')
  }

  // ── Sheet tạo cửa/bãi/điểm hạ ──
  const [objSheet, setObjSheet] = useState<{ at: GridCell } | null>(null)
  const [objForm, setObjForm] = useState<{ kind: Exclude<MapKind, 'STORAGE'>; name: string; w: number; h: number }>({ kind: 'DOCK_OUT', name: '', w: 1, h: 1 })
  async function submitObject() {
    if (!objSheet) return
    setErr(null)
    const body = { kind: objForm.kind, name: objForm.name.trim(), grid_x: objSheet.at.x, grid_y: objSheet.at.y, grid_w: objForm.w, grid_h: objForm.h, vacated_walls: vacatedOf(draft?.blocked) }
    try {
      const created = await createObj.mutateAsync(body)
      toast({ title: `Đã tạo ${KIND_LABEL[objForm.kind].toLowerCase()} "${body.name}"` })
      let curId = created.id
      pushHist({ label: `Tạo ${KIND_LABEL[objForm.kind].toLowerCase()} ${body.name}`, undo: () => deleteObj.mutateAsync(curId), redo: () => createObj.mutateAsync(body).then(r => { curId = r.id }) })
      setObjSheet(null); setObjForm(f => ({ ...f, name: '' }))
    } catch (e) { setErr(apiMsg(e)) }
  }

  // ── Gợi ý điểm đầu dãy: dãy = vệt ≥3 chân kệ liên tiếp theo hàng/cột; đầu dãy = ô trống kề đầu vệt
  //    gần cửa xuất hơn. Người dùng tick rồi tạo — hệ thống không tự tạo.
  const [dropSuggest, setDropSuggest] = useState<{ at: GridCell; name: string; pick: boolean }[] | null>(null)
  function suggestDrops() {
    if (!frame || !mask) return
    const occ = new Map<string, Footprint>()
    for (const f of placed) if (f.kind === 'STORAGE') for (const c of f.cells) occ.set(`${c.x},${c.y}`, f)
    const existingDrops = new Set(objects.filter(o => o.kind === 'DROP' && o.anchor).map(o => `${o.anchor!.x},${o.anchor!.y}`))
    const distFromDoor = bfs?.dist ?? null
    const runs: { cells: GridCell[]; label: string }[] = []
    const scan = (horizontal: boolean) => {
      const outer = horizontal ? frame.height : frame.width, inner = horizontal ? frame.width : frame.height
      for (let o = 0; o < outer; o++) {
        let run: GridCell[] = []
        const flush = () => { if (run.length >= 3) runs.push({ cells: run, label: occ.get(`${run[0].x},${run[0].y}`)?.label ?? '' }); run = [] }
        for (let i = 0; i <= inner; i++) {
          const c = horizontal ? { x: i, y: o } : { x: o, y: i }
          if (i < inner && occ.has(`${c.x},${c.y}`)) run.push(c); else flush()
        }
      }
    }
    scan(true); scan(false)
    const seen = new Set<string>()
    const out: { at: GridCell; name: string; pick: boolean }[] = []
    for (const r of runs) {
      const a = r.cells[0], b = r.cells[r.cells.length - 1]
      const dd = a.x === b.x ? { x: 0, y: 1 } : { x: 1, y: 0 }
      const ends = [{ x: a.x - dd.x, y: a.y - dd.y }, { x: b.x + dd.x, y: b.y + dd.y }]
        .filter(c => inFrame(frame, c.x, c.y) && !mask[c.y * frame.width + c.x])
      if (!ends.length) continue
      ends.sort((p, q) => (distFromDoor ? (distFromDoor[p.y * frame.width + p.x] ?? 1e9) - (distFromDoor[q.y * frame.width + q.x] ?? 1e9) : 0))
      const head = ends[0]
      const k = `${head.x},${head.y}`
      if (seen.has(k) || existingDrops.has(k)) continue
      seen.add(k)
      out.push({ at: head, name: `Đầu dãy ${r.label}`.slice(0, 60), pick: true })
    }
    if (!out.length) setErr('Chưa nhận ra dãy nào (cần ≥3 chân kệ liên tiếp trên một hàng hoặc một cột, có ô trống ở đầu)')
    else setDropSuggest(out)
  }
  async function createDrops() {
    const picks = (dropSuggest ?? []).filter(s => s.pick)
    if (!picks.length) return
    setErr(null)
    const vac = vacatedOf(draft?.blocked)
    const results = await Promise.allSettled(picks.map(s => createObj.mutateAsync({ kind: 'DROP', name: s.name, grid_x: s.at.x, grid_y: s.at.y, vacated_walls: vac })))
    const okN = results.filter(r => r.status === 'fulfilled').length
    const fails = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    toast({ title: `Đã tạo ${okN}/${picks.length} điểm đầu dãy` })
    if (fails.length) setErr(`Không tạo được ${fails.length} điểm: ${apiMsg(fails[0].reason)}`)
    const made = results.flatMap((r, i) => r.status === 'fulfilled' ? [{ id: r.value.id, body: { kind: 'DROP' as const, name: picks[i].name, grid_x: picks[i].at.x, grid_y: picks[i].at.y, vacated_walls: vac } }] : [])
    if (made.length) {
      const ids = made.map(m => m.id)
      pushHist({ label: `Tạo ${made.length} điểm đầu dãy`,
        undo: () => Promise.all(ids.map(id => deleteObj.mutateAsync(id))),
        redo: () => Promise.all(made.map((m, i) => createObj.mutateAsync(m.body).then(r => { ids[i] = r.id }))) })
    }
    setDropSuggest(null)
  }

  async function doSaveFrame() {
    if (!draft) return
    setErr(null)
    const before = data?.map ? { width: data.map.width, height: data.map.height, cell_m: Number(data.map.cell_m), blocked: data.map.blocked ?? [] } : null
    // Thu khung: ô tường rơi ra ngoài khung mới thì tự bỏ (chúng vốn không còn trên bản vẽ) — vị trí ngoài khung thì BE 409
    const inside = draft.blocked.filter(([x, y]) => x < draft.width && y < draft.height)
    const dropped = draft.blocked.length - inside.length
    const next = { ...draft, blocked: inside }
    try {
      await saveFrame.mutateAsync(next)
      toast({ title: 'Đã lưu khung bản vẽ', description: dropped ? `Đã bỏ ${nf.format(dropped)} ô tường nằm ngoài khung mới` : undefined })
      if (before) pushHist({ label: 'Lưu khung', undo: () => saveFrame.mutateAsync(before), redo: () => saveFrame.mutateAsync(next) })
    } catch (e) { setErr(apiMsg(e)) }
  }

  // Canvas: bấm ô theo công cụ (Ctrl+bấm = thêm/bớt vào nhóm chọn)
  const fitRef = useRef<() => void>(() => {})
  function onCellClick(c: GridCell, mods: ClickMods) {
    const owner = cellOwner.get(`${c.x},${c.y}`)
    if (!editing || tool === 'select' || tool === 'pan') {
      const k = cellKey(c)
      const isWall = !owner && blockedSet.has(k)
      if (mods.ctrl) {
        if (owner) setSelKeys(s => s.includes(owner.key) ? s.filter(x => x !== owner.key) : [...s, owner.key])
        else if (isWall) setSelWalls(s => s.includes(k) ? s.filter(x => x !== k) : [...s, k])
      } else { setSelKeys(owner ? [owner.key] : []); setSelWalls(isWall ? [k] : []) }
      return
    }
    if (tool === 'place') {
      const f = placingKey ? fpByKey.get(placingKey) : null
      if (!f) { setErr('Chọn một chân kệ ở danh sách "Chưa đặt" trước'); return }
      if (owner) { setErr(`Ô này đang là ${owner.label}`); return }
      placeFootprint(f, c)
      // đặt xong tự nhảy sang chân kệ kế tiếp cùng khu (đặt lẻ liên tiếp cho nhanh)
      const next = unplaced.find(u => u.key !== f.key && u.sub_code === f.sub_code)
      setPlacingKey(next?.key ?? null)
      return
    }
    if (tool === 'wall') {
      if (owner) { setErr('Ô này đang có vị trí — gỡ vị trí trước khi tô tường'); return }
      toggleWall(c)
      return
    }
    if (tool === 'object') {
      if (owner) { setErr(`Ô này đang là ${owner.label}`); return }
      setObjSheet({ at: c })
      return
    }
    if (tool === 'erase') {
      if (owner) { unplaceMany([owner]); return }
      if (blockedSet.has(`${c.x},${c.y}`)) toggleWall(c)
    }
  }
  // Gỡ kéo vệt = xóa mọi ô tường trên vệt (ô 2 px khó nhắm từng ô — user 08/09 "không target được để xóa")
  function eraseWallLine(a: GridCell, b: GridCell) {
    const cur = draft?.blocked ?? []
    const cells = lineCells(a, b)
    const next = cur.filter(([x, y]) => !cells.some(c => c.x === x && c.y === y))
    if (next.length === cur.length) { setErr('Vệt không đi qua ô tường nào. Gỡ kéo vệt chỉ xóa tường; chân kệ thì bấm từng ô, hoặc chọn nhiều rồi Delete.'); return }
    setBlocked(next, `Xóa tường ${cur.length - next.length} ô`)
  }
  // Đặt lẻ bằng KÉO KHUNG: vị trí nhận đúng hình khung vừa kéo (Kho 3 Lẻ 100 pallet = 4 ngang × 25 dọc — user 08/09 kèm ảnh)
  function placeByRect(a: GridCell, b: GridCell) {
    if (!frame) return
    const f = placingKey ? fpByKey.get(placingKey) : null
    if (!f) { setErr('Chọn một chân kệ ở danh sách "Chưa đặt" trước rồi kéo khung'); return }
    const rect: Rect = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x) + 1, h: Math.abs(b.y - a.y) + 1 }
    if (rect.w > 100 || rect.h > 100) { setErr('Khối tối đa 100 × 100 ô'); return }
    const busyCells = rectCells(rect).filter(c => !isFreeCell(c))
    if (busyCells.length) { setErr(`Khung đè lên ${busyCells.length} ô đã có (vị trí/tường) — kéo khung khác hoặc gỡ trước`); return }
    const cap = capLen(f)
    void runAssign(f.locs.map(l => ({ location_id: l.id, grid_x: rect.x, grid_y: rect.y, grid_w: rect.w, grid_h: rect.h })),
      `Đã đặt ${f.label} khối ${rect.w}×${rect.h} ô${f.kind === 'STORAGE' && rect.w * rect.h < cap ? ` (${rect.w * rect.h}/${cap} chỗ pallet)` : ''}`, `Đặt ${f.label} ${rect.w}×${rect.h}`)
    const next = unplaced.find(u => u.key !== f.key && u.sub_code === f.sub_code)
    setPlacingKey(next?.key ?? null)
  }
  function onLineDrag(a: GridCell, b: GridCell) {
    if (tool === 'wall') { paintWallLine(a, b); return }
    if (tool === 'erase') { eraseWallLine(a, b); return }
    if (tool === 'place') { placeByRect(a, b); return }
    if (!lineZone) { setErr('Chọn khu cần rải ở bảng bên trái trước'); return }
    spreadLine(lineZone, a, b)
  }
  function onMarquee(a: GridCell, b: GridCell, additive: boolean) {
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y)
    const keys = placed.filter(f => f.anchor && f.anchor.x <= x1 && f.anchor.x + f.w - 1 >= x0 && f.anchor.y <= y1 && f.anchor.y + f.h - 1 >= y0).map(f => f.key)
    const walls = (draft?.blocked ?? []).filter(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1).map(([x, y]) => `${x},${y}`)
    setSelKeys(s => additive ? [...new Set([...s, ...keys])] : keys)
    setSelWalls(s => additive ? [...new Set([...s, ...walls])] : walls)
  }

  // Phím tắt (bỏ qua khi đang gõ trong ô nhập hoặc đang mở sheet)
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
    if (objSheet || dropSuggest || guideOpen) return
    if (e.key === ' ' && editing && t && (t.tagName === 'BODY' || t.tagName === 'CANVAS')) { e.preventDefault(); setSpaceHeld(true); return }
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if (mod && k === 'z') { e.preventDefault(); if (editing && !busy) void runHist(e.shiftKey ? 'redo' : 'undo'); return }
    if (mod && k === 'y') { e.preventDefault(); if (editing && !busy) void runHist('redo'); return }
    if (e.key === 'Escape') { setSelKeys([]); setSelWalls([]); setTool('select'); setPlacingKey(null); setLineZone(null); return }
    if (mod && k === 'a' && editing) { e.preventDefault(); setSelKeys(placed.map(f => f.key)); setSelWalls([...blockedSet]); return }
    if (!editing || busy) return
    const anySel = selectedMany.length > 0 || selWallSet.size > 0
    if (e.key === 'Delete' || e.key === 'Backspace') { if (anySel) { e.preventDefault(); removeSelection() } return }
    const step = e.shiftKey ? 5 : 1
    const mv: Record<string, [number, number]> = { ArrowRight: [step, 0], ArrowLeft: [-step, 0], ArrowDown: [0, step], ArrowUp: [0, -step] }
    const m = mv[e.key]
    if (m && anySel) { e.preventDefault(); moveSelected(m[0], m[1]) }
  }
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e)
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setSpaceHeld(false) }
    const blur = () => setSpaceHeld(false)
    window.addEventListener('keydown', h); window.addEventListener('keyup', up); window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', h); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [])

  // Bộ lọc
  const filterDefs: FilterDef[] = [
    { key: 'wh', label: 'Kho', type: 'single', value: effectiveWhId, pinned: true,
      onChange: v => { setWM({ warehouseId: v, zones: [] }); setSelKeys([]); setSelWalls([]) }, allLabel: '— Chọn kho',
      options: warehouses.map(w => ({ value: w.id, label: w.name })) },
    { key: 'zone', label: 'Khu', type: 'multi', selected: zones, onChange: (v: string[]) => setWM({ zones: v }),
      options: zoneList.map(z => ({ value: z, label: z })) },
    { key: 'overlay', label: 'Lớp phủ', type: 'single', value: overlay, pinned: true,
      onChange: v => setWM({ overlay: (v === 'path' || v === 'none') ? v : 'stock' }), allLabel: 'Tồn theo ô',
      options: [{ value: 'stock', label: 'Tồn theo ô' }, { value: 'path', label: 'Đường đi từ cửa' }, { value: 'none', label: 'Chỉ bản vẽ' }] },
  ]

  const nStorage = footprints.filter(f => f.kind === 'STORAGE').length
  const nPlaced = placed.filter(f => f.kind === 'STORAGE').length
  const nWithStock = useMemo(() => placed.filter(f => f.locs.some(l => (occByLoc.get(l.id)?.pallets ?? 0) > 0)).length, [placed, occByLoc])
  const tiles: BandTile[] = [
    { label: 'Chân kệ đã đặt', value: `${nf.format(nPlaced)} / ${nf.format(nStorage)}`, tip: 'Số chân kệ (ô sàn) đã có toạ độ trên bản vẽ / tổng số chân kệ của kho' },
    { label: 'Chưa đặt', value: nf.format(nStorage - nPlaced), danger: nStorage - nPlaced > 0 },
    { label: 'Cửa · bãi · đầu dãy', value: nf.format(objects.length) },
    { label: 'Ô có hàng', value: occQ.data ? nf.format(nWithStock) : '…' },
    ...(draft ? [{ label: 'Kích thước', value: `${draft.width} × ${draft.height} ô · ${draft.cell_m} m/ô` }] : []),
  ]

  const actions: ActionItem[] = []
  if (canEdit && isLg && !view3d) actions.push({
    key: 'edit', icon: editing ? Eye : Pencil, label: editing ? 'Xem' : 'Chỉnh sửa', primary: true,
    tip: editing ? 'Thóat trình vẽ, về chế độ xem' : 'Mở trình vẽ: khung, rải dãy, tường, cửa/bãi',
    onClick: () => { setEditing(v => !v); setTool('select'); setPlacingKey(null); setLineZone(null) },
  })
  if (isLg && hasSavedFrame && !editing) actions.push({
    key: '3d', icon: view3d ? MapIcon : Box, label: view3d ? '2D' : '3D',
    tip: view3d ? 'Về bản vẽ 2D' : 'Góc nhìn 3D chỉ xem: kệ cao theo số tầng, pallet tô theo tầng, xe đang ở cửa — dựng từ chính bản vẽ này',
    onClick: () => { setView3d(v => !v); setTool('select') },
  })
  if (editing) {
    actions.push({ key: 'undo', icon: Undo2, label: 'Hoàn tác', tip: hist.undo ? `Hoàn tác: ${hist.undo} (Ctrl+Z)` : 'Chưa có gì để hoàn tác (Ctrl+Z)', onClick: () => void runHist('undo'), disabled: !hist.undo || busy })
    actions.push({ key: 'redo', icon: Redo2, label: 'Làm lại', tip: hist.redo ? `Làm lại: ${hist.redo} (Ctrl+Y)` : 'Chưa có gì để làm lại (Ctrl+Y)', onClick: () => void runHist('redo'), disabled: !hist.redo || busy })
    actions.push({ key: 'save', icon: Save, label: 'Lưu khung', tip: frameDirty ? 'Lưu kích thước lưới, mét/ô và tường' : 'Khung chưa thay đổi', onClick: () => void doSaveFrame(), disabled: !frameDirty, busy: saveFrame.isPending, primary: true })
    actions.push({ key: 'drops', icon: Sparkles, label: 'Gợi ý đầu dãy', tip: 'Tìm các dãy kệ đã đặt và đề xuất điểm đầu dãy phía cửa xuất', onClick: suggestDrops, disabled: !placed.length })
  }
  actions.push({ key: 'fit', icon: Maximize2, label: 'Vừa màn', tip: 'Thu bản vẽ vừa khung nhìn', onClick: () => fitRef.current() })
  actions.push({ key: 'help', icon: BookOpen, label: 'Hướng dẫn', tip: 'Cách đọc bản vẽ, dựng khung, rải dãy, chọn nhiều, phím tắt', onClick: () => setGuideOpen(true) })

  const noFrame = !!data && !data.map

  return (
    <div className={embedded ? 'flex flex-col flex-1 min-h-0' : 'flex flex-col h-full sm:p-3'}>
      <div className={embedded ? 'flex flex-col flex-1 min-h-0' : 'flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm'}>
        {/* Toolbar */}
        <div className={`border-b bg-white px-3 py-1.5 shrink-0 space-y-1 sm:py-2 sm:space-y-1.5 ${embedded ? '' : 'sm:rounded-t-xl'}`}>
          <div className="flex items-center gap-2 flex-wrap">
            {!embedded && (
              <h1 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5 shrink-0">
                <MapIcon className="h-4 w-4 text-sky-600" /> Sơ đồ kho
              </h1>
            )}
            <SearchInput value={search} onChange={setSearch} placeholder="Tìm tem pallet / mã hàng → nháy ô…" className="flex-1 min-w-[160px]" />
            <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
              <span className="sm:hidden"><FilterSheetButton defs={filterDefs} /></span>
              <ActionCluster items={actions} mobileInline />
            </div>
          </div>
          <div className="hidden sm:flex"><FilterBar defs={filterDefs} /></div>
        </div>
        <SummaryBand tiles={tiles} />

        {/* Thân: [trình vẽ] · canvas · pane. Banner lỗi NỔI trên canvas (không chen vào layout — chen vào là canvas tụt
            xuống vài ô, cú bấm kế tiếp rơi sai ô đúng lúc người vẽ đang nhắm). */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
          {editing && draft && (
            <EditorPanel draft={draft} setDraft={setDraft} tool={tool} setTool={setTool}
              unplaced={unplaced} placingKey={placingKey} setPlacingKey={setPlacingKey}
              lineZone={lineZone} setLineZone={setLineZone} span={span} setSpan={setSpan} zoneColor={zoneColor}
              byCapacity={byCapacity} setByCapacity={setByCapacity} dir={dir} setDir={setDir} rows={rows} setRows={setRows}
              onClearWalls={() => setBlocked([], `Xóa hết tường (${draft.blocked.length} ô)`)} />
          )}
          <div className="flex-1 min-h-[45vh] lg:min-h-0 relative bg-slate-100">
            {err && (
              <div className="absolute top-2 left-3 right-3 z-10 flex items-start gap-2 rounded-md border border-red-200 bg-red-50/95 px-3 py-2 text-[11px] text-red-700 shadow-sm">
                <span className="flex-1">{err}</span>
                <button className="text-red-500 hover:text-red-700" onClick={() => setErr(null)} aria-label="Đóng"><X className="h-3.5 w-3.5" /></button>
              </div>
            )}
            {mapQ.isLoading && <div className="absolute inset-0 grid place-items-center text-xs text-slate-400">Đang tải bản vẽ…</div>}
            {mapQ.isError && <div className="absolute inset-0 grid place-items-center text-xs text-red-600 px-4 text-center">{apiMsg(mapQ.error)}</div>}
            {noFrame && !editing && (
              <div className="absolute inset-0 grid place-items-center p-6 text-center">
                <div className="max-w-sm space-y-2">
                  <p className="text-sm font-medium text-slate-700">Kho này chưa có bản vẽ</p>
                  <p className="text-xs text-slate-500">Dựng khung lưới (kích thước kho theo ô hoặc mét), rải dãy kệ lên lưới, chấm cửa xuất và cửa nhập. Khi đó tồn kho, đường đi, tìm pallet sẽ hiện trên sơ đồ.</p>
                  {canEdit && isLg
                    ? <Button size="sm" className="h-7 text-[11px]" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5 mr-1" />Dựng bản vẽ</Button>
                    : <p className="text-[11px] text-slate-400">{canEdit ? 'Dựng bản vẽ trên máy tính (màn rộng).' : 'Liên hệ người có quyền "Sơ đồ kho → Chỉnh sửa".'}</p>}
                  <button className="block mx-auto text-[11px] text-sky-600 hover:underline" onClick={() => setGuideOpen(true)}>Xem hướng dẫn</button>
                </div>
              </div>
            )}
            {frame && view3d && data?.map && !editing && (
              <WarehouseMap3D frame={frame} cellM={draft?.cell_m ?? 1.2} blocked={draft?.blocked ?? []} footprints={placed}
                zoneColor={zoneColor} occByLoc={occByLoc} dockByLoc={dockByLoc} selectedKey={selected?.key ?? null}
                onPick={f => { setSelKeys(f ? [f.key] : []); setSelWalls([]) }} className="absolute inset-0" />
            )}
            {frame && mask && (data?.map || editing) && !(view3d && !editing) && (
              <MapCanvas frame={frame} blocked={draft?.blocked ?? []} footprints={placed} zoneColor={zoneColor} zonesFilter={zones}
                overlay={overlay} occByLoc={occByLoc} dockByLoc={dockByLoc} hitLocIds={hitLocIds} selectedKeys={selKeySet} selectedWalls={selWallSet} path={path} door={door}
                tool={editing ? tool : 'select'} editing={editing} panHeld={spaceHeld} onCellClick={onCellClick} onLineDrag={onLineDrag} onMarquee={onMarquee}
                onMoveSelected={moveSelected} fitRef={fitRef} />
            )}
          </div>
          <SidePane many={selectedMany} wallCount={selWallSet.size} onDeleteWalls={removeSelection} occByLoc={occByLoc} canEdit={canEdit && editing}
            door={door} doors={doors} setDoorKey={setDoorKey} selDist={selDist} cellM={draft?.cell_m ?? 1.2} overlay={overlay}
            hits={findQ.data ?? []} locByIdLabel={(id) => data?.locations.find(l => l.id === id)} onPickHit={(locId) => { const f = footprints.find(x => x.locs.some(l => l.id === locId)); if (f) setSelKeys([f.key]) }}
            busy={busy} zoneColor={zoneColor} updatedAt={data?.map?.updated_at ?? null} updatedBy={data?.map?.updated_by ?? null} hasSavedFrame={hasSavedFrame}
            onToggleRack={toggleRack}
            onResize={(f, w, h) => void runAssign(f.locs.map(l => ({ location_id: l.id, grid_x: f.anchor!.x, grid_y: f.anchor!.y, grid_w: w, grid_h: h })), `Đã đổi kích thước ${f.label}`, `Đổi khối ${f.label} → ${w}×${h}`)}
            onUnplace={unplaceMany}
            onRename={renameObject}
            onDeleteObj={deleteObject}
            onViewStock={viewStock}
            dockByLoc={dockByLoc} onSetDockCapacity={setDockCapacity} onSetDropCapacity={setDropCapacity}
            whTypes={whTypes} onSetServeCats={setServeCategories}
          />
        </div>
      </div>

      {/* Sheet tạo cửa/bãi/điểm hạ */}
      <FormSheet open={!!objSheet} onClose={() => setObjSheet(null)} title="Thêm cửa / bãi / điểm đầu dãy"
        description={objSheet ? `Tại ô (${objSheet.at.x}, ${objSheet.at.y}). Cửa và bãi là lối đi, không phải chỗ chứa hàng.` : undefined}
        footer={<>
          <Button variant="outline" size="sm" onClick={() => setObjSheet(null)}>Hủy</Button>
          <Button size="sm" disabled={createObj.isPending || !objForm.name.trim()} onClick={() => void submitObject()}>{createObj.isPending ? 'Đang lưu…' : 'Tạo'}</Button>
        </>}>
        <div className="space-y-3 p-1">
          <div className="space-y-1">
            <Label className="text-xs">Loại</Label>
            <SingleSelect searchable={false} value={objForm.kind} onChange={v => setObjForm(f => ({ ...f, kind: v as Exclude<MapKind, 'STORAGE'> }))}
              options={[{ value: 'DOCK_OUT', label: 'Cửa / bãi xuất' }, { value: 'DOCK_IN', label: 'Cửa / bãi nhập' }, { value: 'DROP', label: 'Điểm đầu dãy (xe hạ đặt pallet)' }]} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Tên</Label>
            <Input value={objForm.name} onChange={e => setObjForm(f => ({ ...f, name: e.target.value }))} placeholder='vd "Cửa xuất 2", "Đầu dãy A"' className="h-8 text-sm" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label className="text-xs">Rộng (ô)</Label><Input type="number" min={1} max={100} value={objForm.w} onChange={e => setObjForm(f => ({ ...f, w: Math.max(1, Number(e.target.value) || 1) }))} className="h-8 text-sm" /></div>
            <div className="space-y-1"><Label className="text-xs">Cao (ô)</Label><Input type="number" min={1} max={100} value={objForm.h} onChange={e => setObjForm(f => ({ ...f, h: Math.max(1, Number(e.target.value) || 1) }))} className="h-8 text-sm" /></div>
          </div>
        </div>
      </FormSheet>

      {/* Sheet gợi ý điểm đầu dãy */}
      <FormSheet open={!!dropSuggest} onClose={() => setDropSuggest(null)} title="Gợi ý điểm đầu dãy"
        description="Mỗi dãy kệ đã đặt (≥3 chân kệ liên tiếp) được đề xuất một điểm hạ ở đầu dãy phía cửa xuất. Bỏ tick dòng không muốn, đổi tên nếu cần."
        footer={<>
          <Button variant="outline" size="sm" onClick={() => setDropSuggest(null)}>Hủy</Button>
          <Button size="sm" disabled={createObj.isPending || !(dropSuggest ?? []).some(s => s.pick)} onClick={() => void createDrops()}>
            {createObj.isPending ? 'Đang tạo…' : `Tạo ${(dropSuggest ?? []).filter(s => s.pick).length} điểm`}
          </Button>
        </>}>
        <div className="space-y-1.5 p-1">
          {(dropSuggest ?? []).map((s, i) => (
            <div key={`${s.at.x},${s.at.y}`} className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={s.pick} onChange={e => setDropSuggest(d => d ? d.map((x, j) => j === i ? { ...x, pick: e.target.checked } : x) : d)} className="h-4 w-4 accent-sky-600" />
              <Input value={s.name} onChange={e => setDropSuggest(d => d ? d.map((x, j) => j === i ? { ...x, name: e.target.value } : x) : d)} className="h-7 text-xs flex-1" />
              <span className="font-mono text-slate-400 w-16 text-right">({s.at.x}, {s.at.y})</span>
            </div>
          ))}
        </div>
      </FormSheet>

      <WarehouseMapGuide open={guideOpen} onClose={() => setGuideOpen(false)} canEdit={canEdit} />
    </div>
  )
}

// ═══ Trình vẽ (panel trái, chỉ desktop) ═════════════════════════════════════════════════════════
function EditorPanel({ draft, setDraft, tool, setTool, unplaced, placingKey, setPlacingKey, lineZone, setLineZone, span, setSpan, zoneColor, byCapacity, setByCapacity, dir, setDir, rows, setRows, onClearWalls }: {
  draft: { width: number; height: number; cell_m: number; blocked: [number, number][] }
  setDraft: React.Dispatch<React.SetStateAction<{ width: number; height: number; cell_m: number; blocked: [number, number][] } | null>>
  tool: Tool; setTool: (t: Tool) => void
  unplaced: Footprint[]; placingKey: string | null; setPlacingKey: (k: string | null) => void
  lineZone: string | null; setLineZone: (z: string | null) => void
  span: { w: number; h: number }; setSpan: (s: { w: number; h: number }) => void
  zoneColor: Map<string, string>
  byCapacity: boolean; setByCapacity: (v: boolean) => void
  dir: Dir; setDir: (d: Dir) => void
  rows: number; setRows: (n: number) => void
  onClearWalls: () => void
}) {
  const [meters, setMeters] = useState<{ w: string; h: string }>({ w: '', h: '' })
  const groups = useMemo(() => {
    const m = new Map<string, Footprint[]>()
    for (const f of unplaced) { const a = m.get(f.sub_code); if (a) a.push(f); else m.set(f.sub_code, [f]) }
    return [...m.entries()]
  }, [unplaced])
  const [openZone, setOpenZone] = useState<string | null>(null)
  const TOOLS: { t: Tool; icon: typeof MousePointer2; label: string; tip: string }[] = [
    { t: 'select', icon: MousePointer2, label: 'Chọn', tip: 'Bấm ô để xem cột tầng · Ctrl+bấm thêm/bớt · kéo trên ô trống = chọn vùng · kéo trên ô đang chọn = dời cả mảng' },
    { t: 'pan',    icon: Hand,          label: 'Rê', tip: 'Kéo để rê bản vẽ. Ở công cụ khác: giữ Space + kéo, hoặc chuột giữa / chuột phải; lăn để thu phóng' },
    { t: 'place',  icon: Grid3x3,       label: 'Đặt lẻ', tip: 'Chọn chân kệ ở danh sách rồi BẤM ô đầu (khối theo sức chứa/N hàng) hoặc KÉO một khung (vị trí nhận đúng hình khung, vd 4×25)' },
    { t: 'line',   icon: Pencil,        label: 'Rải dãy', tip: 'Chọn khu rồi KÉO một vệt dọc lối đi: mỗi ô của vệt là đầu một dãy, dãy kéo dài theo sức chứa' },
    { t: 'wall',   icon: Brush,         label: 'Tường', tip: 'Bấm ô hoặc kéo một vệt để tô/xóa tường, cột (ô chắn) — nhớ Lưu khung' },
    { t: 'object', icon: DoorOpen,      label: 'Cửa/bãi', tip: 'Bấm ô trống để tạo cửa xuất, cửa nhập hoặc điểm đầu dãy' },
    { t: 'erase',  icon: Eraser,        label: 'Gỡ', tip: 'Bấm ô để gỡ vị trí khỏi bản vẽ / xóa tường / gỡ cửa · KÉO một vệt để xóa mọi ô tường trên vệt' },
  ]
  const placingLabel = placingKey ? unplaced.find(u => u.key === placingKey) : null
  return (
    <div className="w-64 shrink-0 border-r bg-white flex flex-col min-h-0">
      <div className="p-2 border-b space-y-2">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Khung lưới</div>
        <div className="grid grid-cols-3 gap-1.5">
          <div><Label className="text-[10px]">Rộng (ô)</Label><Input type="number" min={5} max={400} value={draft.width} onChange={e => setDraft(d => d ? { ...d, width: Math.min(400, Math.max(5, Number(e.target.value) || 5)) } : d)} className="h-7 text-xs" /></div>
          <div><Label className="text-[10px]">Cao (ô)</Label><Input type="number" min={5} max={400} value={draft.height} onChange={e => setDraft(d => d ? { ...d, height: Math.min(400, Math.max(5, Number(e.target.value) || 5)) } : d)} className="h-7 text-xs" /></div>
          <div><Label className="text-[10px]">m / ô</Label><Input type="number" step={0.1} min={0.5} max={10} value={draft.cell_m} onChange={e => setDraft(d => d ? { ...d, cell_m: Math.max(0.1, Number(e.target.value) || 1.2) } : d)} className="h-7 text-xs" /></div>
        </div>
        <div className="flex items-end gap-1.5">
          <div className="flex-1"><Label className="text-[10px]">Kho dài (m)</Label><Input type="number" value={meters.w} onChange={e => setMeters(m => ({ ...m, w: e.target.value }))} placeholder="vd 70" className="h-7 text-xs" /></div>
          <div className="flex-1"><Label className="text-[10px]">Kho rộng (m)</Label><Input type="number" value={meters.h} onChange={e => setMeters(m => ({ ...m, h: e.target.value }))} placeholder="vd 45" className="h-7 text-xs" /></div>
          <Button size="sm" variant="outline" className="h-7 text-[10px] px-2" disabled={!Number(meters.w) || !Number(meters.h)}
            onClick={() => setDraft(d => d ? { ...d, width: Math.min(400, Math.max(5, Math.ceil(Number(meters.w) / d.cell_m))), height: Math.min(400, Math.max(5, Math.ceil(Number(meters.h) / d.cell_m))) } : d)}>Chia ô</Button>
        </div>
        <p className="text-[10px] text-slate-400 flex items-center gap-1.5 flex-wrap">
          <span>Tường đã tô: {draft.blocked.length} ô. Đổi khung xong bấm <b>Lưu khung</b> ở toolbar.</span>
          {draft.blocked.length > 0 && <button className="text-red-600 hover:underline" onClick={onClearWalls}>Xóa hết tường</button>}
        </p>
      </div>
      <div className="p-2 border-b">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">Công cụ</div>
        <div className="grid grid-cols-4 gap-1">
          {TOOLS.map(({ t, icon: Icon, label, tip }) => (
            <button key={t} title={tip} onClick={() => setTool(t)}
              className={`flex flex-col items-center gap-0.5 rounded border px-1 py-1.5 text-[10px] ${tool === t ? 'border-sky-500 bg-sky-50 text-sky-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
              <Icon className="h-3.5 w-3.5" />{label}
            </button>
          ))}
        </div>
        {(tool === 'place' || tool === 'line') && (
          <div className="mt-2 space-y-1.5 rounded border border-slate-200 bg-slate-50 p-1.5 text-[10px] text-slate-600">
            <label className="flex items-start gap-1.5 cursor-pointer">
              <input type="checkbox" checked={byCapacity} onChange={e => setByCapacity(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 accent-sky-600" />
              <span>Theo sức chứa <span className="text-slate-400">— 1 ô = 1 pallet (vị trí 43 pallet → vệt 43 ô)</span></span>
            </label>
            {byCapacity ? (
              <>
                <div className="flex items-center gap-1">
                  <span className="mr-0.5">Kéo dài về</span>
                  {DIRS.map(d => (
                    <button key={d.d} title={d.tip} onClick={() => setDir(d.d)}
                      className={`h-6 w-7 rounded border font-mono text-xs ${dir === d.d ? 'border-sky-500 bg-sky-600 text-white' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'}`}>{d.label}</button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <span>Xếp thành</span>
                  <Input type="number" min={1} max={100} value={rows} onChange={e => setRows(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} className="h-6 w-12 text-[10px] px-1" />
                  <span>hàng</span>
                  <span className="text-slate-400">{placingLabel ? (() => { const c = capLen(placingLabel), d = Math.min(rows, c); return `→ ${Math.ceil(c / d)}×${d} ô` })() : '(1 = một vệt · 10 hàng: 100 pallet = 10×10)'}</span>
                </div>
                {tool === 'line' && <p className="text-slate-400">Vệt dọc → dãy nằm ngang (→/←) · vệt ngang → dãy nằm dọc (↓/↑). Nhiều hàng thì hàng 2.. nằm phía dưới/phải ô đầu.</p>}
              </>
            ) : (
              <div className="flex items-center gap-1.5">
                <span>Khối</span>
                <Input type="number" min={1} max={100} value={span.w} onChange={e => setSpan({ ...span, w: Math.max(1, Number(e.target.value) || 1) })} className="h-6 w-12 text-[10px] px-1" />
                <span>×</span>
                <Input type="number" min={1} max={100} value={span.h} onChange={e => setSpan({ ...span, h: Math.max(1, Number(e.target.value) || 1) })} className="h-6 w-12 text-[10px] px-1" />
                <span>ô (ô sàn xếp khối)</span>
              </div>
            )}
          </div>
        )}
        {tool === 'line' && <p className="mt-1.5 text-[10px] text-sky-700">Đang rải khu: <b>{lineZone ?? '— chọn khu bên dưới'}</b>. Kéo một vệt trên bản vẽ.</p>}
        {tool === 'place' && <p className="mt-1.5 text-[10px] text-sky-700">Đang đặt: <b>{placingLabel ? `${placingLabel.label}${byCapacity ? ` · ${capLen(placingLabel)} ô` : ''}` : '— chọn chân kệ bên dưới'}</b></p>}
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-2">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">Chưa đặt lên bản vẽ · {nf.format(unplaced.length)}</div>
        {groups.length === 0 && <p className="text-[11px] text-slate-400">Mọi chân kệ đã có toạ độ.</p>}
        {groups.map(([zone, fps]) => (
          <div key={zone} className="mb-1.5 rounded border border-slate-200">
            <div className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 rounded-t">
              <span className="inline-block h-3 w-3 rounded-sm border border-slate-300" style={{ background: zoneColor.get(zone) ?? '#e2e8f0' }} />
              <button className="text-[11px] font-medium text-slate-700 flex-1 text-left" onClick={() => setOpenZone(z => z === zone ? null : zone)}>{zone} <span className="text-slate-400">· {fps.length}</span></button>
              <button className={`text-[10px] px-1.5 py-0.5 rounded border ${lineZone === zone && tool === 'line' ? 'bg-sky-600 text-white border-sky-600' : 'border-slate-300 text-slate-600 hover:bg-white'}`}
                onClick={() => { setLineZone(zone); setTool('line') }}>Rải dãy</button>
            </div>
            {openZone === zone && (
              <div className="max-h-48 overflow-auto p-1 grid grid-cols-3 gap-0.5">
                {fps.map(f => (
                  <button key={f.key} onClick={() => { setPlacingKey(f.key); setTool('place') }}
                    className={`truncate rounded px-1 py-0.5 text-[10px] font-mono border ${placingKey === f.key ? 'bg-sky-600 text-white border-sky-600' : 'border-slate-200 hover:bg-slate-50'}`}
                    title={`${f.code} · ${f.locs.length} tầng · sức chứa ${capLen(f)} pallet`}>{f.label}</button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

// ═══ Pane phải: cột tầng / nhóm đang chọn / cửa / kết quả tìm / chú giải ═══════════════════════════
function SidePane(p: {
  many: Footprint[]; wallCount: number; onDeleteWalls: () => void; occByLoc: Map<string, MapOccupancy>; canEdit: boolean
  door: Footprint | null; doors: Footprint[]; setDoorKey: (k: string) => void; selDist: number; cellM: number; overlay: Overlay
  hits: { location_id: string; pallet_code: string; material_code: string | null }[]
  locByIdLabel: (id: string) => MapLoc | undefined; onPickHit: (locId: string) => void
  busy: boolean; zoneColor: Map<string, string>; updatedAt: string | null; updatedBy: string | null; hasSavedFrame: boolean
  onToggleRack: (fs: Footprint[], v: boolean) => void; onResize: (f: Footprint, w: number, h: number) => void; onUnplace: (fs: Footprint[]) => void
  onRename: (f: Footprint, name: string) => void; onDeleteObj: (f: Footprint) => void; onViewStock: (fs: Footprint[]) => void
  dockByLoc: Map<string, DockStatus>; onSetDockCapacity: (f: Footprint, cap: number | null) => void; onSetDropCapacity: (f: Footprint, mp: number) => void
  whTypes: string[]; onSetServeCats: (f: Footprint, cats: string[]) => void
}) {
  const f = p.many.length === 1 ? p.many[0] : null
  const many = p.many.length > 1 ? p.many : null
  const [sizeDraft, setSizeDraft] = useState<{ w: number; h: number } | null>(null)
  const [nameDraft, setNameDraft] = useState<string>('')
  const [capDraft, setCapDraft] = useState<string>('')   // '' = không giới hạn
  const [serveDraft, setServeDraft] = useState<string[]>([])   // rỗng = mọi loại
  useEffect(() => {
    setSizeDraft(f ? { w: f.w, h: f.h } : null); setNameDraft(f && f.kind !== 'STORAGE' ? f.label : '')
    setCapDraft(f && f.kind !== 'STORAGE' ? (f.kind === 'DROP' ? String(f.locs[0].max_pallets ?? 0) : (f.locs[0].dock_capacity == null ? '' : String(f.locs[0].dock_capacity))) : '')
    setServeDraft(f && f.kind !== 'STORAGE' ? [...(f.locs[0].serve_categories ?? [])] : [])
  }, [f])
  const dock = f && (f.kind === 'DOCK_OUT' || f.kind === 'DOCK_IN') ? p.dockByLoc.get(f.locs[0].id) ?? null : null
  const palletsOf = (fs: Footprint[]) => fs.reduce((s, x) => s + x.locs.reduce((t, l) => t + (p.occByLoc.get(l.id)?.pallets ?? 0), 0), 0)
  const capOf = (fs: Footprint[]) => fs.reduce((s, x) => s + (x.kind === 'STORAGE' ? x.locs.reduce((t, l) => t + (l.max_pallets > 0 ? l.max_pallets : 1), 0) : 0), 0)
  const hitGroups = useMemo(() => {
    const m = new Map<string, { code: string; n: number }>()
    for (const h of p.hits) { const l = p.locByIdLabel(h.location_id); const k = h.location_id; const cur = m.get(k); if (cur) cur.n++; else m.set(k, { code: l?.location_code ?? '(ô chưa vẽ)', n: 1 }) }
    return [...m.entries()].slice(0, 50)
  }, [p.hits, p.locByIdLabel])

  return (
    <div className="lg:w-80 shrink-0 border-t lg:border-t-0 lg:border-l bg-white overflow-auto max-h-[45vh] lg:max-h-none">
      {/* Đường đi: chọn cửa xuất phát */}
      <div className="px-3 py-2 border-b flex items-center gap-2 text-[11px]">
        <span className="text-slate-500 shrink-0">Đi từ</span>
        {p.doors.length
          ? <SingleSelect searchable={false} value={p.door?.key ?? ''} onChange={p.setDoorKey} triggerClassName="h-7 text-[11px] flex-1"
              options={p.doors.map(d => ({ value: d.key, label: d.label, sub: KIND_LABEL[d.kind] }))} />
          : <span className="text-slate-400">chưa có cửa xuất / nhập trên bản vẽ</span>}
      </div>

      {p.wallCount > 0 && (
        <div className="px-3 py-2 border-b flex items-center gap-2 text-[11px] bg-slate-50">
          <span className="h-3 w-3 rounded-sm bg-slate-400 border-2 border-sky-600 shrink-0" />
          <span className="flex-1"><b>{nf.format(p.wallCount)} ô tường</b> đang chọn{p.canEdit ? ' · kéo để dời · Delete để xóa' : ''}</span>
          {p.canEdit && <Button size="sm" variant="ghost" className="h-6 text-[11px] text-red-600 px-1.5" disabled={p.busy} onClick={p.onDeleteWalls}><Trash2 className="h-3 w-3 mr-1" />Xóa</Button>}
        </div>
      )}

      {!f && !many && (
        <div className="p-3 space-y-3 text-[11px]">
          {hitGroups.length > 0 && (
            <div>
              <div className="font-semibold text-slate-700 mb-1">Kết quả tìm · {nf.format(p.hits.length)} pallet</div>
              <div className="space-y-0.5 max-h-52 overflow-auto">
                {hitGroups.map(([id, g]) => (
                  <button key={id} onClick={() => p.onPickHit(id)} className="w-full flex items-center justify-between rounded px-2 py-1 hover:bg-sky-50 text-left">
                    <span className="font-mono text-slate-700 truncate">{g.code}</span><span className="text-slate-400 shrink-0 ml-2">{g.n} pallet</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div>
            <div className="font-semibold text-slate-700 mb-1">Chú giải</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              {[...p.zoneColor.entries()].map(([z, c]) => <div key={z} className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-slate-300" style={{ background: c }} />Khu {z}</div>)}
              <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm" style={{ background: KIND_COLOR.DOCK_OUT }} />Cửa / bãi xuất</div>
              <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm" style={{ background: KIND_COLOR.DOCK_IN }} />Cửa / bãi nhập</div>
              <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm" style={{ background: KIND_COLOR.DROP }} />Điểm đầu dãy</div>
              <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-slate-400" />Tường / cột</div>
              <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border-2 border-red-500" />Ô khớp tìm kiếm</div>
              {p.overlay === 'stock' && <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm" style={{ background: '#38bdf8' }} />Ô có pallet</div>}
              {p.overlay === 'stock' && <div className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-slate-300 bg-white text-[8px] leading-3 text-center text-slate-400">×</span>Chỗ trống</div>}
            </div>
          </div>
          <p className="text-slate-400">Bấm một ô để xem cột tầng · mỗi ô nhỏ trong vệt = một chỗ pallet · số góc ô = số tầng. {p.hasSavedFrame && p.updatedAt ? `Bản vẽ sửa lần cuối ${formatDateTime(p.updatedAt)}${p.updatedBy ? ` bởi ${p.updatedBy}` : ''}.` : ''}</p>
        </div>
      )}

      {many && (
        <div className="p-3 space-y-3 text-[11px]">
          <div>
            <div className="text-sm font-semibold text-slate-800">{nf.format(many.length)} ô đang chọn</div>
            <div className="text-slate-500">
              {nf.format(many.filter(x => x.kind === 'STORAGE').length)} chân kệ · {nf.format(many.filter(x => x.kind !== 'STORAGE').length)} cửa/bãi
              · {nf.format(palletsOf(many))} pallet / sức chứa {nf.format(capOf(many))}
            </div>
          </div>
          <div className="flex flex-wrap gap-1 max-h-40 overflow-auto">
            {many.slice(0, 60).map(x => (
              <span key={x.key} className="rounded border border-slate-200 px-1 font-mono text-[10px] text-slate-700" style={{ background: x.kind === 'STORAGE' ? (p.zoneColor.get(x.sub_code) ?? '#f1f5f9') : KIND_COLOR[x.kind] }}>{x.label}</span>
            ))}
            {many.length > 60 && <span className="text-slate-400">+{nf.format(many.length - 60)}</span>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.onViewStock(many)}><Package className="h-3.5 w-3.5 mr-1" />Tồn kho ở các ô này</Button>
            {p.canEdit && (
              <>
                <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={p.busy} onClick={() => p.onToggleRack(many, true)}>Đánh KỆ</Button>
                <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={p.busy} onClick={() => p.onToggleRack(many, false)}>Đánh SÀN</Button>
                <Button size="sm" variant="ghost" className="h-7 text-[11px] text-red-600" disabled={p.busy} onClick={() => p.onUnplace(many)}><Trash2 className="h-3.5 w-3.5 mr-1" />Gỡ khỏi bản vẽ</Button>
              </>
            )}
          </div>
          {p.canEdit && <p className="text-slate-400">Kéo mảng bằng chuột hoặc mũi tên (Shift = 5 ô) · Delete: gỡ · Esc: bỏ chọn · Ctrl+bấm: thêm/bớt · kéo trên ô trống: chọn vùng.</p>}
        </div>
      )}

      {f && (
        <div className="p-3 space-y-3 text-[11px]">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 h-3.5 w-3.5 rounded-sm border border-slate-300 shrink-0" style={{ background: f.kind === 'STORAGE' ? (p.zoneColor.get(f.sub_code) ?? '#e2e8f0') : KIND_COLOR[f.kind] }} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-slate-800 font-mono truncate">{f.label}</div>
              <div className="text-slate-500">{KIND_LABEL[f.kind]}{f.kind === 'STORAGE' ? ` · khu ${f.sub_code} · ${f.is_rack ? 'KỆ' : 'SÀN'} · ${f.locs.length} tầng` : ''}</div>
              {f.anchor && <div className="text-slate-400 font-mono">ô ({f.anchor.x}, {f.anchor.y}) · {f.w}×{f.h} ô ≈ {(f.w * p.cellM).toFixed(1)}×{(f.h * p.cellM).toFixed(1)} m{f.kind === 'STORAGE' ? ` · sức chứa ${nf.format(capOf([f]))} pallet` : ''}</div>}
            </div>
          </div>

          {p.door && f.anchor && f.key !== p.door.key && (
            <div className={`rounded-md px-2.5 py-1.5 ${p.selDist >= 0 ? 'bg-sky-50 text-sky-800' : 'bg-amber-50 text-amber-800'}`}>
              {p.selDist >= 0
                ? <>Từ <b>{p.door.label}</b>: <b>{nf.format(p.selDist)} ô</b> ≈ {nf.format(Math.round(p.selDist * p.cellM))} m{p.overlay !== 'path' && <span className="text-sky-600"> · chọn lớp phủ "Đường đi" để vẽ</span>}</>
                : <>Không có lối đi từ <b>{p.door.label}</b> tới ô này — kiểm tra tường/kệ chắn.</>}
            </div>
          )}

          {f.kind === 'STORAGE' && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="font-semibold text-slate-700">Cột tầng</span>
                <span className="text-slate-500">{nf.format(palletsOf([f]))} pallet</span>
              </div>
              <div className="rounded border border-slate-200 divide-y">
                {[...f.locs].reverse().map(l => {
                  const o = p.occByLoc.get(l.id)
                  return (
                    <div key={l.id} className="flex items-center gap-2 px-2 py-1">
                      <span className="w-8 font-mono font-semibold text-slate-700">{l.level_no != null ? `T${l.level_no}` : '—'}</span>
                      <span className="flex-1 font-mono text-slate-500 truncate" title={l.location_code}>{l.location_code}</span>
                      <span className={`tabular-nums ${o?.pallets ? 'font-semibold text-slate-800' : 'text-slate-300'}`}>{o?.pallets ?? 0}<span className="text-slate-400 font-normal">/{l.max_pallets > 0 ? l.max_pallets : '∞'} pl</span></span>
                      <span className={`tabular-nums w-10 text-right ${o?.materials ? 'text-slate-700' : 'text-slate-300'}`}>{o?.materials ?? 0} <span className="text-slate-400">mã</span></span>
                      {!!o?.quarantine && <span className="text-[9px] px-1 rounded bg-amber-100 text-amber-700">QA</span>}
                      {l.is_pick_face && <span className="text-[9px] px-1 rounded bg-violet-100 text-violet-700">nhặt lẻ</span>}
                    </div>
                  )
                })}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => p.onViewStock([f])}><Package className="h-3.5 w-3.5 mr-1" />Tồn kho ở ô này</Button>
                {p.canEdit && (
                  <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={p.busy} onClick={() => p.onToggleRack([f], !f.is_rack)}>
                    Đánh là {f.is_rack ? 'SÀN' : 'KỆ'}
                  </Button>
                )}
              </div>
              {p.canEdit && f.anchor && sizeDraft && (
                <div className="mt-2 flex items-center gap-1.5">
                  <span className="text-slate-500">Khối</span>
                  <Input type="number" min={1} max={100} value={sizeDraft.w} onChange={e => setSizeDraft(s => s ? { ...s, w: Math.max(1, Number(e.target.value) || 1) } : s)} className="h-6 w-12 text-[10px] px-1" />
                  <span>×</span>
                  <Input type="number" min={1} max={100} value={sizeDraft.h} onChange={e => setSizeDraft(s => s ? { ...s, h: Math.max(1, Number(e.target.value) || 1) } : s)} className="h-6 w-12 text-[10px] px-1" />
                  <Button size="sm" variant="outline" className="h-6 text-[10px] px-2" disabled={p.busy || (sizeDraft.w === f.w && sizeDraft.h === f.h)} onClick={() => p.onResize(f, sizeDraft.w, sizeDraft.h)}>Áp</Button>
                  <Button size="sm" variant="ghost" className="h-6 text-[10px] px-1.5 text-sky-700" title="Gợi ý khối gần vuông chứa đủ sức chứa (vị trí gộp lớn) — bấm Áp để ghi"
                    onClick={() => setSizeDraft(squareFor(capOf([f])))}>Vuông</Button>
                  <Button size="sm" variant="ghost" className="h-6 text-[10px] px-2 text-red-600 ml-auto" disabled={p.busy} onClick={() => p.onUnplace([f])}><Trash2 className="h-3 w-3 mr-1" />Gỡ khỏi bản vẽ</Button>
                </div>
              )}
              {p.canEdit && f.anchor && <p className="mt-1.5 text-slate-400">Kéo ô này bằng chuột hoặc mũi tên để dời · Delete: gỡ · Ctrl+bấm ô khác: chọn thêm.</p>}
            </div>
          )}

          {/* CỬA: xe đang đậu (09/09) — ai cũng xem được; sức chứa xe sửa khi vẽ */}
          {f.kind !== 'STORAGE' && f.kind !== 'DROP' && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="font-semibold text-slate-700">Xe đang ở cửa</span>
                <span className={`tabular-nums ${dock && dock.capacity != null && dock.occupied >= dock.capacity ? 'font-semibold text-red-600' : 'text-slate-500'}`}>
                  {dock ? `${dock.occupied}/${dock.capacity ?? '∞'} xe` : `—/${f.locs[0].dock_capacity ?? '∞'} xe`}
                </span>
              </div>
              {dock && dock.vehicles.length > 0 ? (
                <div className="rounded border border-slate-200 divide-y">
                  {dock.vehicles.map(v => (
                    <div key={v.gdo_id} className="flex items-center gap-2 px-2 py-1">
                      <span className="font-mono font-semibold text-slate-800">{v.license_plate ?? '(không biển)'}</span>
                      <span className="flex-1 font-mono text-slate-500 truncate" title={v.group_code}>{v.group_code}</span>
                      <span className="text-slate-400 shrink-0">{v.dock_assigned_at ? `từ ${formatTimestampTime(v.dock_assigned_at)}` : ''}</span>
                      {v.status === 'PAUSED' && <span className="text-[9px] px-1 rounded bg-amber-100 text-amber-700">tạm dừng</span>}
                    </div>
                  ))}
                </div>
              ) : <p className="text-slate-400">Chưa có xe nào — chuyến Bắt đầu ở kho này sẽ chọn cửa và hiện ở đây; xe rời cửa khi chuyến Hoàn thành.</p>}
              <p className="mt-1 text-slate-500">Nhận loại kho: <span className="font-mono text-slate-700">{(f.locs[0].serve_categories ?? []).length ? (f.locs[0].serve_categories ?? []).join(', ') : 'mọi loại'}</span></p>
            </div>
          )}

          {f.kind !== 'STORAGE' && p.canEdit && (
            <div className="space-y-1.5">
              <Label className="text-[10px]">Tên</Label>
              <div className="flex gap-1.5">
                <Input value={nameDraft} onChange={e => setNameDraft(e.target.value)} className="h-7 text-xs" />
                <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={p.busy || !nameDraft.trim() || nameDraft.trim() === f.label} onClick={() => p.onRename(f, nameDraft.trim())}>Đổi</Button>
              </div>
              {f.kind === 'DROP' ? (
                <>
                  <Label className="text-[10px]">Pallet chờ tối đa (0 = không giới hạn)</Label>
                  <div className="flex gap-1.5">
                    <Input type="number" min={0} max={1000} value={capDraft} onChange={e => setCapDraft(e.target.value)} className="h-7 text-xs w-24" />
                    <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={p.busy || capDraft === '' || Number(capDraft) === (f.locs[0].max_pallets ?? 0)} onClick={() => p.onSetDropCapacity(f, Math.max(0, Math.floor(Number(capDraft) || 0)))}>Áp</Button>
                  </div>
                </>
              ) : (
                <>
                  <Label className="text-[10px]">Số xe tối đa cùng lúc (trống = không giới hạn)</Label>
                  <div className="flex gap-1.5">
                    <Input type="number" min={1} max={50} value={capDraft} onChange={e => setCapDraft(e.target.value)} placeholder="∞" className="h-7 text-xs w-24" />
                    <Button size="sm" variant="outline" className="h-7 text-[11px]"
                      disabled={p.busy || (capDraft === '' ? f.locs[0].dock_capacity == null : Number(capDraft) === f.locs[0].dock_capacity)}
                      onClick={() => p.onSetDockCapacity(f, capDraft === '' ? null : Math.min(50, Math.max(1, Math.floor(Number(capDraft) || 1))))}>Áp</Button>
                  </div>
                  <p className="text-slate-400">Chuyến Bắt đầu ở kho có cửa phải chọn cửa; cửa đủ xe thì xe sau chờ xe trước Hoàn thành. Cùng biển số bốc thêm đơn không tính thêm xe.</p>
                </>
              )}
              <Label className="text-[10px]">Loại kho nhận (không chọn = mọi loại)</Label>
              <div className="flex flex-wrap gap-1">
                {p.whTypes.map(c => {
                  const on = serveDraft.includes(c)
                  return (
                    <button key={c} type="button" disabled={p.busy}
                      onClick={() => setServeDraft(d => on ? d.filter(x => x !== c) : [...d, c])}
                      className={`h-7 px-2 rounded border text-[11px] font-mono ${on ? 'border-blue-600 bg-blue-50 text-blue-700 font-semibold' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}`}>{c}</button>
                  )
                })}
                <Button size="sm" variant="outline" className="h-7 text-[11px]"
                  disabled={p.busy || sameSet(serveDraft, f.locs[0].serve_categories ?? [])}
                  onClick={() => p.onSetServeCats(f, serveDraft)}>Áp</Button>
              </div>
              <Button size="sm" variant="ghost" className="h-7 text-[11px] text-red-600" disabled={p.busy} onClick={() => p.onDeleteObj(f)}><Trash2 className="h-3.5 w-3.5 mr-1" />Gỡ {KIND_LABEL[f.kind].toLowerCase()}</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ═══ Canvas ═══════════════════════════════════════════════════════════════════════════════════════
function MapCanvas({ frame, blocked, footprints, zoneColor, zonesFilter, overlay, occByLoc, dockByLoc, hitLocIds, selectedKeys, selectedWalls, path, door, tool, editing, panHeld, onCellClick, onLineDrag, onMarquee, onMoveSelected, fitRef }: {
  frame: GridFrame; blocked: [number, number][]; footprints: Footprint[]; zoneColor: Map<string, string>; zonesFilter: string[]
  overlay: Overlay; occByLoc: Map<string, MapOccupancy>; dockByLoc: Map<string, DockStatus>; hitLocIds: Set<string>; selectedKeys: Set<string>; selectedWalls: Set<string>; path: GridCell[]; door: Footprint | null
  tool: Tool; editing: boolean; panHeld: boolean
  onCellClick: (c: GridCell, mods: ClickMods) => void; onLineDrag: (a: GridCell, b: GridCell) => void; onMarquee: (a: GridCell, b: GridCell, additive: boolean) => void
  onMoveSelected: (dx: number, dy: number) => void
  fitRef: React.MutableRefObject<() => void>
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 300, h: 300 })
  const [view, setView] = useState({ scale: 12, ox: 8, oy: 8 })
  const viewRef = useRef(view); viewRef.current = view
  const ptr = useRef<{ id: number; x: number; y: number; moved: boolean; startCell: GridCell | null; pan: boolean } | null>(null)
  const pinch = useRef<{ d: number; v0: { scale: number; ox: number; oy: number }; m0: { x: number; y: number } } | null>(null)
  const [hover, setHover] = useState<GridCell | null>(null)
  const [lineStart, setLineStart] = useState<GridCell | null>(null)       // vệt Rải dãy / Tường
  const [marqueeStart, setMarqueeStart] = useState<GridCell | null>(null) // kéo chọn vùng (Shift+kéo ở chế độ xem; kéo thường trên ô trống ở chế độ vẽ)
  const [dragMove, setDragMove] = useState<{ start: GridCell; cur: GridCell } | null>(null) // kéo mảng đang chọn theo chuột (chế độ vẽ)
  const dragsLine = tool === 'line' || tool === 'wall' || tool === 'erase' || tool === 'place'
  const ownerAt = useMemo(() => {
    const m = new Map<string, Footprint>()
    for (const f of footprints) for (const c of f.cells) m.set(`${c.x},${c.y}`, f)
    return (c: GridCell) => m.get(`${c.x},${c.y}`)
  }, [footprints])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el); setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])
  const fit = useCallback(() => {
    setView(fitView(frame.width, frame.height, size.w, size.h, 8, 2, Infinity))   // phép toán chung utils/panZoom (cùng Sơ đồ bồn 2D)
  }, [size, frame.width, frame.height])
  useEffect(() => { fitRef.current = fit }, [fit, fitRef])
  const fittedFor = useRef('')
  useEffect(() => {
    const k = `${frame.width}x${frame.height}@${size.w}x${size.h}`
    if (fittedFor.current !== k && size.w > 50) { fittedFor.current = k; fit() }
  }, [frame.width, frame.height, size, fit])

  const toCell = (clientX: number, clientY: number): GridCell | null => {
    const el = canvasRef.current
    if (!el) return null
    const r = el.getBoundingClientRect()
    const v = viewRef.current
    const x = Math.floor((clientX - r.left - v.ox) / v.scale), y = Math.floor((clientY - r.top - v.oy) / v.scale)
    return inFrame(frame, x, y) ? { x, y } : null
  }

  // Vẽ
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.floor(size.w * dpr); cv.height = Math.floor(size.h * dpr)
    cv.style.width = `${size.w}px`; cv.style.height = `${size.h}px`
    const g = cv.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, size.w, size.h)
    const { scale: s, ox, oy } = view
    const px = (x: number) => ox + x * s, py = (y: number) => oy + y * s
    // nền + khung
    g.fillStyle = '#f8fafc'; g.fillRect(px(0), py(0), frame.width * s, frame.height * s)
    if (s >= 7) {
      g.strokeStyle = '#e2e8f0'; g.lineWidth = 1; g.beginPath()
      for (let x = 0; x <= frame.width; x++) { g.moveTo(px(x) + 0.5, py(0)); g.lineTo(px(x) + 0.5, py(frame.height)) }
      for (let y = 0; y <= frame.height; y++) { g.moveTo(px(0), py(y) + 0.5); g.lineTo(px(frame.width), py(y) + 0.5) }
      g.stroke()
    }
    // tường (ô đang chọn: viền xanh)
    g.fillStyle = '#94a3b8'
    for (const [x, y] of blocked) if (inFrame(frame, x, y)) g.fillRect(px(x), py(y), s, s)
    if (selectedWalls.size) {
      g.strokeStyle = '#0284c7'; g.lineWidth = Math.max(1.5, s * 0.15)
      for (const [x, y] of blocked) if (selectedWalls.has(`${x},${y}`)) g.strokeRect(px(x) + 1, py(y) + 1, s - 2, s - 2)
    }
    // dấu × trong một ô pallet (như bản vẽ tay của kho)
    const cross = (x0: number, y0: number, color: string) => {
      const m = s * 0.3
      g.strokeStyle = color; g.lineWidth = Math.max(1, s * 0.06)
      g.beginPath(); g.moveTo(x0 + m, y0 + m); g.lineTo(x0 + s - m, y0 + s - m); g.moveTo(x0 + s - m, y0 + m); g.lineTo(x0 + m, y0 + s - m); g.stroke()
    }
    // Xuống dòng theo từ trong bề rộng maxW, tối đa maxLines dòng; từ quá dài cắt theo ký tự; còn chữ chưa hiện → "…"
    const wrapText = (text: string, maxW: number, maxLines: number): string[] => {
      const fits = (t: string) => g.measureText(t).width <= maxW
      const out: string[] = []
      let cur = ''
      for (const w of text.split(/\s+/).filter(Boolean)) {
        if (out.length >= maxLines) break
        const t = cur ? `${cur} ${w}` : w
        if (fits(t)) { cur = t; continue }
        if (cur) out.push(cur)
        let piece = w
        while (!fits(piece) && piece.length > 1 && out.length < maxLines) {
          let k = piece.length
          while (k > 1 && !fits(piece.slice(0, k))) k--
          out.push(piece.slice(0, k)); piece = piece.slice(k)
        }
        cur = piece
      }
      if (cur && out.length < maxLines) out.push(cur)
      if (out.join('').replace(/\s/g, '') !== text.replace(/\s/g, '') && out.length) {
        let last = out[out.length - 1]
        while (last.length > 1 && !fits(last + '…')) last = last.slice(0, -1)
        out[out.length - 1] = last + '…'
      }
      return out
    }
    const drawLabel = (text: string, X: number, Y: number, W: number, H: number, color: string, bg: string | null, weight: number) => {
      const vertical = H > W * 1.6 && W < 40          // vệt dọc hẹp → chữ chạy dọc
      const bw = (vertical ? H : W) - 4, bh = (vertical ? W : H) - 2
      if (bw < 8 || bh < 7) return
      let fs = Math.min(13, Math.max(7, Math.floor(bh * 0.72)))
      let lines: string[] = []
      for (; fs >= 7; fs--) {
        g.font = `${weight} ${fs}px ui-monospace, monospace`
        lines = wrapText(text, bw, Math.max(1, Math.floor(bh / (fs * 1.15))))
        if (lines.length && lines.every(l => g.measureText(l).width <= bw) && !lines[lines.length - 1].endsWith('…')) break
      }
      if (!lines.length) return
      const lh = fs * 1.15
      g.save()
      g.translate(X + W / 2, Y + H / 2)
      if (vertical) g.rotate(-Math.PI / 2)
      g.textAlign = 'center'; g.textBaseline = 'middle'
      if (bg) {
        const tw = Math.max(...lines.map(l => g.measureText(l).width))
        g.fillStyle = bg; g.fillRect(-tw / 2 - 2, -(lines.length * lh) / 2 - 1, tw + 4, lines.length * lh + 2)
      }
      g.fillStyle = color
      lines.forEach((l, i) => g.fillText(l, 0, (i - (lines.length - 1) / 2) * lh))
      g.restore()
    }
    // vạch chia ô trong một khối nhiều ô
    const innerGrid = (X: number, Y: number, w: number, h: number, color: string) => {
      if (w * h <= 1) return
      g.strokeStyle = color; g.lineWidth = 1; g.beginPath()
      for (let cx = 1; cx < w; cx++) { g.moveTo(X + cx * s + 0.5, Y); g.lineTo(X + cx * s + 0.5, Y + h * s) }
      for (let cy = 1; cy < h; cy++) { g.moveTo(X, Y + cy * s + 0.5); g.lineTo(X + w * s, Y + cy * s + 0.5) }
      g.stroke()
    }
    // chân kệ / cửa
    const dim = zonesFilter.length > 0
    for (const f of footprints) {
      if (!f.anchor) continue
      const X = px(f.anchor.x), Y = py(f.anchor.y), W = f.w * s, H = f.h * s
      const faded = dim && f.kind === 'STORAGE' && !zonesFilter.includes(f.sub_code)
      g.globalAlpha = faded ? 0.25 : 1
      let hasQA = false
      if (f.kind !== 'STORAGE') {
        // Cửa có xe đang đậu (09/09): tô đậm hơn, đủ xe = viền đỏ; số "n/m" ở góc dưới phải khi đủ to
        const dk = dockByLoc.get(f.locs[0].id)
        const full = !!dk && dk.capacity != null && dk.occupied >= dk.capacity
        g.fillStyle = dk && dk.occupied > 0 ? (f.kind === 'DOCK_OUT' ? '#15803d' : '#1d4ed8') : KIND_COLOR[f.kind]; g.fillRect(X, Y, W, H)
        g.strokeStyle = full ? '#ef4444' : '#ffffff'; g.lineWidth = full ? Math.max(2, s * 0.15) : 0.75; g.strokeRect(X + 0.5, Y + 0.5, W - 1, H - 1)
        if (dk && s >= 9 && W >= 24) {
          const fs = Math.max(8, Math.min(12, Math.min(W, H) * 0.35))
          g.font = `700 ${fs}px ui-sans-serif, system-ui`; g.fillStyle = '#ffffff'; g.textAlign = 'right'; g.textBaseline = 'bottom'
          g.fillText(`${dk.occupied}/${dk.capacity ?? '∞'} xe`, X + W - 3, Y + H - 2)
        }
      } else {
        const zc = zoneColor.get(f.sub_code) ?? '#e2e8f0'
        let used = 0, cap = 0
        for (const l of f.locs) { const o = occByLoc.get(l.id); used += o?.pallets ?? 0; cap += l.max_pallets > 0 ? l.max_pallets : 1; if ((o?.quarantine ?? 0) > 0) hasQA = true }
        const ratio = cap ? used / cap : 0
        const cellsN = f.w * f.h
        if (overlay === 'stock') {
          if (s >= 5) {
            // Từng ô pallet: có hàng = tô sky, trống = trắng có dấu × nhạt; tô từ góc neo theo hàng
            g.fillStyle = '#ffffff'; g.fillRect(X, Y, W, H)
            const filled = used > 0 ? Math.max(1, Math.min(cellsN, Math.round(cellsN * ratio))) : 0
            let i = 0
            for (let cy = 0; cy < f.h; cy++) for (let cx = 0; cx < f.w; cx++, i++) {
              const x0 = X + cx * s, y0 = Y + cy * s
              if (i < filled) { g.fillStyle = ratio >= 1 ? '#0284c7' : '#38bdf8'; g.fillRect(x0, y0, s, s) }
              if (s >= 9) cross(x0, y0, i < filled ? 'rgba(255,255,255,0.85)' : '#cbd5e1')
            }
            innerGrid(X, Y, f.w, f.h, '#e2e8f0')
            g.strokeStyle = zc; g.lineWidth = 2; g.strokeRect(X + 1, Y + 1, W - 2, H - 2)   // viền màu khu để vẫn nhận ra khu
          } else { g.fillStyle = stockColor(ratio); g.fillRect(X, Y, W, H) }
        } else {
          g.fillStyle = zc; g.fillRect(X, Y, W, H)
          if (s >= 5) innerGrid(X, Y, f.w, f.h, 'rgba(255,255,255,0.7)')
          if (s >= 9) for (let cy = 0; cy < f.h; cy++) for (let cx = 0; cx < f.w; cx++) cross(X + cx * s, Y + cy * s, 'rgba(15,23,42,0.18)')
        }
        g.strokeStyle = f.is_rack ? '#64748b' : '#94a3b8'; g.lineWidth = f.is_rack ? 1 : 0.75
        g.strokeRect(X + 0.5, Y + 0.5, W - 1, H - 1)
        if (overlay === 'stock' && hasQA) { g.strokeStyle = '#d97706'; g.lineWidth = 2; g.strokeRect(X + 1, Y + 1, W - 2, H - 2) }
      }
      // nhãn: xuống dòng theo từ + thu cỡ chữ tới khi vừa khối; khối cao-hẹp (vệt dọc) → xoay chữ dọc theo vệt (user 08/09: "cần wrap text để đủ chữ")
      if (s >= 5) {
        drawLabel(f.label, X, Y, W, H, f.kind === 'STORAGE' ? '#0f172a' : '#ffffff', f.kind === 'STORAGE' && overlay === 'stock' ? 'rgba(255,255,255,0.82)' : null, f.kind === 'STORAGE' ? 500 : 600)
        if (f.kind === 'STORAGE' && f.locs.length > 1 && s >= 22) {
          const fs = Math.max(8, Math.min(13, Math.min(W, H) * 0.42))
          g.font = `600 ${Math.max(7, fs * 0.7)}px ui-sans-serif, system-ui`; g.fillStyle = '#475569'; g.textAlign = 'right'; g.textBaseline = 'bottom'
          g.fillText(`${f.locs.length}`, X + W - 2, Y + H - 1)
        }
      }
      g.globalAlpha = 1
      // khớp tìm kiếm
      if (f.locs.some(l => hitLocIds.has(l.id))) { g.strokeStyle = '#ef4444'; g.lineWidth = Math.max(2, s * 0.15); g.strokeRect(X + 1, Y + 1, W - 2, H - 2) }
      if (selectedKeys.has(f.key)) { g.strokeStyle = '#0284c7'; g.lineWidth = Math.max(2.5, s * 0.2); g.strokeRect(X + 1, Y + 1, W - 2, H - 2) }
    }
    // đường đi
    if (path.length > 1) {
      g.strokeStyle = '#0284c7'; g.lineWidth = Math.max(2, s * 0.25); g.lineJoin = 'round'; g.lineCap = 'round'; g.setLineDash([Math.max(3, s * 0.4), Math.max(3, s * 0.3)])
      g.beginPath()
      path.forEach((c, i) => { const cx = px(c.x) + s / 2, cy = py(c.y) + s / 2; if (i === 0) g.moveTo(cx, cy); else g.lineTo(cx, cy) })
      g.stroke(); g.setLineDash([])
      const end = path[path.length - 1]
      g.fillStyle = '#0284c7'; g.beginPath(); g.arc(px(end.x) + s / 2, py(end.y) + s / 2, Math.max(3, s * 0.25), 0, Math.PI * 2); g.fill()
    }
    if (door?.anchor && overlay === 'path') { g.fillStyle = '#16a34a'; g.beginPath(); g.arc(px(door.anchor.x) + s / 2, py(door.anchor.y) + s / 2, Math.max(3, s * 0.3), 0, Math.PI * 2); g.fill() }
    // bóng mờ của mảng đang kéo theo chuột (thả xuống mới ghi)
    if (dragMove && (dragMove.cur.x !== dragMove.start.x || dragMove.cur.y !== dragMove.start.y)) {
      const dx = dragMove.cur.x - dragMove.start.x, dy = dragMove.cur.y - dragMove.start.y
      g.setLineDash([4, 3]); g.lineWidth = 1.5
      for (const f of footprints) {
        if (!f.anchor || !selectedKeys.has(f.key)) continue
        const X = px(f.anchor.x + dx), Y = py(f.anchor.y + dy), W = f.w * s, H = f.h * s
        g.fillStyle = 'rgba(2,132,199,0.3)'; g.fillRect(X, Y, W, H)
        g.strokeStyle = '#0284c7'; g.strokeRect(X + 0.5, Y + 0.5, W - 1, H - 1)
      }
      for (const [x, y] of blocked) if (selectedWalls.has(`${x},${y}`)) { g.fillStyle = 'rgba(100,116,139,0.45)'; g.fillRect(px(x + dx), py(y + dy), s, s); g.strokeStyle = '#0284c7'; g.strokeRect(px(x + dx) + 0.5, py(y + dy) + 0.5, s - 1, s - 1) }
      g.setLineDash([])
    }
    // vệt đang kéo (rải dãy / tường) · khung chọn vùng · ô đang trỏ
    if (lineStart && hover && tool === 'place') {
      // Đặt lẻ kéo khung: xem trước KHỐI (không phải vệt) + kích thước
      const x0 = Math.min(lineStart.x, hover.x), y0 = Math.min(lineStart.y, hover.y), w = Math.abs(hover.x - lineStart.x) + 1, h = Math.abs(hover.y - lineStart.y) + 1
      g.fillStyle = 'rgba(2,132,199,0.3)'; g.fillRect(px(x0), py(y0), w * s, h * s)
      g.strokeStyle = '#0284c7'; g.lineWidth = 1.5; g.setLineDash([4, 3]); g.strokeRect(px(x0) + 0.5, py(y0) + 0.5, w * s - 1, h * s - 1); g.setLineDash([])
      g.fillStyle = '#0f172a'; g.font = '600 11px ui-sans-serif, system-ui'; g.textAlign = 'left'; g.textBaseline = 'bottom'
      g.fillText(`${w}×${h} = ${w * h} ô`, px(x0) + 2, py(y0) - 2)
    } else if (lineStart && hover) {
      g.fillStyle = tool === 'wall' ? 'rgba(100,116,139,0.45)' : tool === 'erase' ? 'rgba(239,68,68,0.35)' : 'rgba(2,132,199,0.35)'
      for (const c of lineCells(lineStart, hover)) g.fillRect(px(c.x), py(c.y), s, s)
    } else if (marqueeStart && hover) {
      const x0 = Math.min(marqueeStart.x, hover.x), y0 = Math.min(marqueeStart.y, hover.y)
      const x1 = Math.max(marqueeStart.x, hover.x), y1 = Math.max(marqueeStart.y, hover.y)
      g.fillStyle = 'rgba(2,132,199,0.12)'; g.fillRect(px(x0), py(y0), (x1 - x0 + 1) * s, (y1 - y0 + 1) * s)
      g.strokeStyle = '#0284c7'; g.lineWidth = 1.5; g.setLineDash([4, 3]); g.strokeRect(px(x0) + 0.5, py(y0) + 0.5, (x1 - x0 + 1) * s - 1, (y1 - y0 + 1) * s - 1); g.setLineDash([])
    } else if (hover && tool !== 'select') {
      g.strokeStyle = '#0ea5e9'; g.lineWidth = 2; g.strokeRect(px(hover.x) + 1, py(hover.y) + 1, s - 2, s - 2)
    }
  }, [size, view, frame, blocked, footprints, zoneColor, zonesFilter, overlay, occByLoc, dockByLoc, hitLocIds, selectedKeys, selectedWalls, path, door, hover, lineStart, marqueeStart, dragMove, tool])

  // Tương tác. Chế độ XEM: kéo = rê bản vẽ, Shift+kéo = chọn vùng. Chế độ VẼ + công cụ Chọn: kéo trên ô trống = chọn vùng,
  // kéo trên ô ĐANG CHỌN = dời cả mảng theo chuột; rê bản vẽ bằng chuột giữa / chuột phải. Công cụ Rải dãy / Tường: kéo = vệt.
  // Bấm = chọn ô · lăn = zoom · hai ngón = zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  function onPointerDown(e: React.PointerEvent) {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      const r = canvasRef.current?.getBoundingClientRect()
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), v0: viewRef.current, m0: { x: (a.x + b.x) / 2 - (r?.left ?? 0), y: (a.y + b.y) / 2 - (r?.top ?? 0) } }
      ptr.current = null
      return
    }
    const cell = toCell(e.clientX, e.clientY)
    const panBtn = e.button === 1 || e.button === 2 || panHeld || tool === 'pan'
    ptr.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, startCell: cell, pan: panBtn || (!editing && tool === 'select' && !e.shiftKey) }
    if (panBtn || !cell) return
    if (dragsLine) setLineStart(cell)
    else if (tool === 'select' && editing) {
      const owner = ownerAt(cell)
      const onSelected = owner ? selectedKeys.has(owner.key) : selectedWalls.has(`${cell.x},${cell.y}`)
      if (onSelected && !e.ctrlKey && !e.metaKey && !e.shiftKey) setDragMove({ start: cell, cur: cell })
      else setMarqueeStart(cell)
    } else if (tool === 'select' && e.shiftKey) setMarqueeStart(cell)
  }
  function onPointerMove(e: React.PointerEvent) {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      const r = canvasRef.current?.getBoundingClientRect()
      const p = pinch.current
      // hai ngón: phóng quanh điểm giữa hai ngón + rê theo ngón (trước đây phóng quanh góc trái trên — bản vẽ trôi khỏi tay)
      setView(pinchView(p.v0, p.m0, p.d, { x: (a.x + b.x) / 2 - (r?.left ?? 0), y: (a.y + b.y) / 2 - (r?.top ?? 0) }, d, 2, 80))
      return
    }
    const here = toCell(e.clientX, e.clientY)
    setHover(here)
    const p = ptr.current
    if (!p || p.id !== e.pointerId || e.buttons === 0) return
    const dx = e.clientX - p.x, dy = e.clientY - p.y
    if (!p.moved && Math.hypot(dx, dy) < 4) return
    p.moved = true
    if (dragMove) { if (here) setDragMove(d => d ? { ...d, cur: here } : d); return }
    if (lineStart || marqueeStart) return   // đang kéo vệt / khung chọn: không pan
    if (!p.pan) return
    setView(v => ({ ...v, ox: v.ox + dx, oy: v.oy + dy })); p.x = e.clientX; p.y = e.clientY
  }
  function onPointerUp(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = null
    const p = ptr.current
    if (!p || p.id !== e.pointerId) return
    ptr.current = null
    const cell = toCell(e.clientX, e.clientY)
    const mods: ClickMods = { ctrl: e.ctrlKey || e.metaKey }
    if (dragMove) {
      const end = cell ?? dragMove.cur
      const dx = end.x - dragMove.start.x, dy = end.y - dragMove.start.y
      setDragMove(null)
      if (p.moved && (dx || dy)) onMoveSelected(dx, dy)
      else if (!p.moved && cell) onCellClick(cell, mods)
      return
    }
    if (marqueeStart) {
      setMarqueeStart(null)
      if (!p.moved) { if (cell) onCellClick(cell, mods); return }   // không kéo = bấm chọn thường
      onMarquee(marqueeStart, cell ?? hover ?? marqueeStart, mods.ctrl)
      return
    }
    // Nhánh rê (chế độ Xem kéo trái · công cụ Rê · Space · chuột giữa/phải): BẤM không kéo vẫn là chọn ô → mở cột tầng.
    // Bản đầu chỉ cho công cụ Rê → chế độ Xem bấm không ra gì (user 08/09: "chế độ xem click không có detail").
    if (p.pan) { if (!p.moved && cell && e.button === 0) onCellClick(cell, mods); return }
    if (lineStart) {
      if (tool !== 'line' && !p.moved) { if (cell) onCellClick(cell, mods) }   // tường/gỡ: bấm = một ô, kéo = vệt
      else if (cell) onLineDrag(lineStart, cell)
      setLineStart(null)
      return
    }
    if (!p.moved && cell) onCellClick(cell, mods)
  }
  // Lăn = thu phóng quanh con trỏ. Listener native non-passive (React gắn wheel dạng passive → preventDefault bị Chrome
  // từ chối kèm lỗi console); preventDefault để trang không cuộn theo.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const mx = e.clientX - r.left, my = e.clientY - r.top
      setView(v => zoomAt(v, mx, my, e.deltaY < 0 ? 1.15 : 1 / 1.15, 2, 80))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  const panning = tool === 'pan' || panHeld || !editing
  const cursor = dragMove ? 'cursor-grabbing' : panning ? 'cursor-grab active:cursor-grabbing' : tool === 'select' ? 'cursor-default' : 'cursor-crosshair'

  return (
    <div ref={wrapRef} className="absolute inset-0 overflow-hidden select-none touch-none">
      <canvas ref={canvasRef} className={`block ${cursor}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onPointerLeave={() => setHover(null)} onContextMenu={e => e.preventDefault()} />
      {hover && (
        <div className="pointer-events-none absolute left-2 bottom-2 rounded bg-slate-900/80 px-2 py-0.5 text-[10px] font-mono text-white">
          ô ({hover.x}, {hover.y}) · {Math.round(view.scale)} px/ô
        </div>
      )}
    </div>
  )
}
