import { useState, useEffect, useRef, Fragment } from 'react'
import { useParams, useNavigate, useSearchParams, useLocation, Link } from 'react-router-dom'
import { format, parseISO } from 'date-fns'
import { vi } from 'date-fns/locale'
import { ArrowLeft, Package, ChevronRight, ChevronDown, Scissors, Truck, Search, Bookmark, Info, PenSquare, CalendarClock, MapPin } from 'lucide-react'
import { isQaHeld } from '@/utils/qaHold'
import { backTarget } from '@/lib/returnTo'
import { ScanIcon } from '@/components/shared/ScanIcon'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useGDO, useItemInventory, useOutboundShortages, useGdoPickSuggestions, useLooseRoute, usePctBands, type ItemInventoryEntry } from '@/api/hooks'
import { pctDateCls } from '@/utils/pctDateBands'
import { scanRotationOf } from '@/utils/rotation'
import { ShortageBadge } from '@/components/shared/ShortageBadge'
// NHẶT LẺ = XUẤT, chỉ khác màn (user chốt 10/09 "bản chất nó là 1"): cùng dòng OutboundItem, cùng
// kho hàng ⇒ dùng CHUNG badge + màn chốt %Date của trang chuyến, đừng dựng bản riêng cho màn này.
import { SetDateRuleSheet, dateRuleLabel, dateRuleCols, type DateRuleTarget } from '@/components/wms/SetDateRuleSheet'
import { GdoScanSheet } from '@/components/wms/GdoScanSheet'
import { LooseRouteSheet } from '@/components/wms/LooseRouteSheet'
import { useActiveLoosePickingStore } from '@/stores/activeLoosePickingStore'
import { PalletDetailDialog } from '@/components/shared/PalletDetailDialog'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { useAuthStore } from '@/stores/authStore'
import { can, type ModulePermissions } from '@/config/permissions'
import { useWedgeScanner } from '@/hooks/useWedgeScanner'
import { unlockAudio } from '@/utils/audio'
import { qtyLabel, qtyEntryText, qtyUnitLabel, qtyEntryDecimal, qtySplit, hasEntry, type MatUnits } from '@/utils/qtyUnits'
import type { OutboundItem, OutboundDelivery, DateRule } from '@/types'
import { OutboundStatusBadge } from '@/lib/statusMaps'

function ProgressBar({ scanned, target, compact = false }: { scanned: number; target: number; compact?: boolean }) {
  const pct = target > 0 ? Math.min(100, (scanned / target) * 100) : 0
  const cls = pct >= 100 ? 'bg-green-500' : pct > 0 ? 'bg-amber-500' : 'bg-slate-200'
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
        <div className={`h-full rounded-full transition-all ${cls}`} style={{ width: `${pct}%` }} />
      </div>
      <span className={`${compact ? 'text-xs' : 'text-lg'} tabular-nums font-medium ${pct >= 100 ? 'text-green-700 font-semibold' : 'text-slate-600'}`}>
        {scanned.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}/{target.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}
      </span>
    </div>
  )
}

function itemLooseProgress(item: OutboundItem) {
  const looseScanned = (item.scan_entries ?? [])
    .filter(s => s.is_loose_picking)
    .reduce((sum, s) => sum + Number(s.cartons_scanned), 0)
  const ov       = Math.max(0, (item.cartons_scanned - looseScanned) - (item.cartons_ordered - item.loose_picking))
  const effective = Math.max(0, item.loose_picking - ov)
  const done      = Math.min(looseScanned, effective)
  return { effective, done, remaining: Math.max(0, effective - done), looseScanned }
}

// ─── Inventory modal per item ──────────────────────────────────

function InventoryModal({ gdoId, itemId, matCode, matName, mat, onClose }: {
  gdoId: string; itemId: string; matCode: string; matName: string; mat?: MatUnits | null; onClose: () => void
}) {
  const { data: inventoryData = [], isLoading } = useItemInventory(gdoId, itemId)
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const [detailId, setDetailId] = useState<string | null>(null)
  const pctBands = usePctBands()

  const sorted = [...inventoryData].sort((a: ItemInventoryEntry, b: ItemInventoryEntry) => {
    if (a.pct_date === null && b.pct_date === null) return 0
    if (a.pct_date === null) return 1
    if (b.pct_date === null) return -1
    return a.pct_date - b.pct_date
  })

  type AggRow = { key: string; pct_date: number | null; location_code: string | null; is_qa: boolean; cartons: number; entries: ItemInventoryEntry[] }
  const aggRows: AggRow[] = (() => {
    const map = new Map<string, AggRow>()
    for (const e of sorted) {
      const q = isQaHeld(e.qa_status)
      const k = `${e.pct_date ?? 'n'}|${e.location_code ?? ''}|${q}`
      const r = map.get(k)
      if (r) { r.cartons += e.cartons_remaining ?? e.cartons_imported ?? 0; r.entries.push(e) }
      else map.set(k, { key: k, pct_date: e.pct_date, location_code: e.location_code, is_qa: q, cartons: e.cartons_remaining ?? e.cartons_imported ?? 0, entries: [e] })
    }
    // Hòa %Date → hàng thường trước QA giữ → vị trí ÍT hàng nhất trước (dọn hàng lẻ) → tên vị trí
    return [...map.values()].sort((a, b) => {
      const pa = a.pct_date ?? Infinity, pb = b.pct_date ?? Infinity
      if (pa !== pb) return pa - pb
      if (a.is_qa !== b.is_qa) return a.is_qa ? 1 : -1
      if (a.cartons !== b.cartons) return a.cartons - b.cartons
      return (a.location_code ?? '').localeCompare(b.location_code ?? '')
    })
  })()

  function toggle(key: string) {
    setExpandedKeys(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n })
  }

  return (
    <>
      {detailId && <PalletDetailDialog entryId={detailId} onClose={() => setDetailId(null)} />}
      <Dialog open onOpenChange={v => { if (!v) onClose() }}>
        <DialogContent className="max-w-sm sm:max-w-md p-0">
          <DialogHeader className="px-4 pt-4 pb-2 border-b">
            <DialogTitle className="text-sm font-semibold">
              <span className="font-mono">{matCode}</span> · {matName}
            </DialogTitle>
            <p className="text-xs text-slate-500 mt-0.5">
              Tồn kho theo %Date · lấy thấp trước · {sorted.length} pallet
            </p>
          </DialogHeader>
          <div className="overflow-auto" style={{ maxHeight: '60vh' }}>
            {isLoading ? (
              <div className="p-4 space-y-2">
                {[1,2,3].map(i => <div key={i} className="h-8 bg-slate-100 rounded animate-pulse" />)}
              </div>
            ) : sorted.length === 0 ? (
              <div className="py-10 text-center text-slate-400 text-sm">Không còn tồn kho trong kho này</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50">
                    <TableHead className="text-[10px] font-medium text-slate-500 px-3 py-1.5">%Date</TableHead>
                    <TableHead className="text-[10px] font-medium text-slate-500 px-3 py-1.5">Vị trí</TableHead>
                    <TableHead className="text-[10px] font-medium text-slate-500 px-3 py-1.5 text-right">Thùng</TableHead>
                    <TableHead className="w-6 px-2 py-1.5" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {aggRows.map(row => {
                    const expanded = expandedKeys.has(row.key)
                    return (
                      <Fragment key={row.key}>
                        <TableRow
                          className={`cursor-pointer ${row.is_qa ? 'bg-purple-50 hover:bg-purple-100' : 'hover:bg-slate-50'}`}
                          onClick={() => toggle(row.key)}
                        >
                          <TableCell className="px-3 py-1.5">
                            <div className="flex items-center gap-1.5">
                              {row.pct_date !== null ? (
                                <span className={`text-xs font-bold tabular-nums ${pctDateCls(row.pct_date, pctBands)}`}>{row.pct_date}%</span>
                              ) : <span className="text-[10px] text-slate-400">Chưa có</span>}
                              {row.is_qa && (
                                <span className="text-[10px] font-medium text-purple-700 bg-purple-100 rounded px-1.5 py-0.5">QA giữ</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="px-3 py-1.5">
                            <span className="text-[10px] font-mono text-slate-600">{row.location_code ?? '—'}</span>
                          </TableCell>
                          <TableCell className="px-3 py-1.5 text-right whitespace-nowrap">
                            <span className={`text-[10px] font-semibold tabular-nums ${row.is_qa ? 'text-purple-700' : ''}`}>{qtyEntryText(row.cartons, mat)}</span>
                            <span className="text-[10px] text-slate-400 ml-0.5">{qtyUnitLabel(mat)}</span>
                            <div className="text-[10px] text-slate-400">{row.entries.length} pl</div>
                          </TableCell>
                          <TableCell className="px-2 py-1.5 text-slate-400">
                            {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          </TableCell>
                        </TableRow>
                        {expanded && row.entries.map(e => (
                          <TableRow key={e.id} className={row.is_qa ? 'bg-purple-50/60' : 'bg-slate-50'}>
                            <TableCell className="px-3 py-1 pl-7" colSpan={2}>
                              <button
                                className="font-mono text-[10px] font-semibold text-blue-600 hover:underline text-left"
                                onClick={ev => { ev.stopPropagation(); setDetailId(e.id) }}
                              >
                                {e.pallet_code}
                              </button>
                            </TableCell>
                            <TableCell className="px-3 py-1 text-right whitespace-nowrap">
                              <span className="text-[10px] font-semibold tabular-nums">{qtyEntryText(e.cartons_remaining ?? e.cartons_imported ?? 0, mat)}</span>
                              <span className="text-[10px] text-slate-400 ml-0.5">{qtyUnitLabel(mat)}</span>
                            </TableCell>
                            <TableCell className="px-2 py-1" />
                          </TableRow>
                        ))}
                      </Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ─── Items table ───────────────────────────────────────────────

function ItemsTable({ doRecords, gdoId, expandedItemIds, toggleExpand, warehouseId, deliveryDate }: {
  doRecords: OutboundDelivery[]
  gdoId: string
  expandedItemIds: Set<string>
  toggleExpand: (id: string) => void
  warehouseId?: string | null
  deliveryDate?: string | null
}) {
  const navigate = useNavigate()
  const pctBands = usePctBands()
  // Cảnh báo thiếu tồn theo (kho, ngày giao) — badge cuối cột Mã hàng (đồng bộ Xuất)
  const { data: shortages = [] } = useOutboundShortages(warehouseId, deliveryDate)
  const shortageByMat = new Map(shortages.map(s => [s.material_id, s]))
  // Cột "Vị trí lấy" — top 2 vị trí FEFO trên màn (đồng bộ trang Xuất)
  const { data: pickSug } = useGdoPickSuggestions(gdoId, true)   // màn nhặt lẻ → ưu tiên vị trí nhặt lẻ
  // ĐƯỜNG ĐI NHẶT Lẻ (user 14/09 "A → B → C sao cho hợp lý"): thứ tự ghé vị trí lấy từ cửa của chuyến,
  // BFS trên Sơ đồ kho — cùng phép đo với vòng đi xe nâng. Dòng hàng xếp theo thứ tự ghé; chưa có bản vẽ
  // thì giữ thứ tự cũ và dải đường đi nói thẳng "chưa có bản vẽ".
  const { data: route } = useLooseRoute(gdoId)
  const seqOfItem = new Map<string, number>()
  for (const s of route?.stops ?? []) for (const m of s.materials) seqOfItem.set(m.item_id, s.seq)
  const [inventoryItemId, setInventoryItemId] = useState<string | null>(null)

  const allItems = doRecords.flatMap(d =>
    d.items
      .filter(i => i.loose_picking > 0)
      .map(i => ({ ...i, delivery_code: d.delivery_code, distributor_name: d.distributor_name }))
  ).sort((a, b) => (seqOfItem.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (seqOfItem.get(b.id) ?? Number.MAX_SAFE_INTEGER))
  // 3 cột CUỐI riêng biệt (user 19/07, đồng bộ Xuất): Batch yêu cầu · %Date yêu cầu · Header text — style đỏ như detail mã
  const hasBatchRequired = allItems.some(i => i.batch_required)
  const hasDateRequired  = allItems.some(i => i.date_required != null && i.date_required > 0)
  const hasHeaderText    = allItems.some(i => i.header_text)
  const hasPickSug       = !!pickSug && Object.values(pickSug).some(v => v.length > 0)

  // Cột text dài NỚI RỘNG vừa đủ để chuỗi dài nhất gói trong ≤3 dòng — KHÔNG cắt dữ liệu (đồng bộ Xuất)
  const maxNameLen   = Math.max(0, ...allItems.map(i => (i.material?.short_name ?? i.material_code_raw ?? '').length))
  const nameMinW     = Math.min(400, Math.max(150, Math.ceil((maxNameLen / 3) * 5.4)))
  const maxHeaderLen = Math.max(0, ...allItems.map(i => (i.header_text ?? '').length))
  const headerMinW   = Math.min(420, Math.max(180, Math.ceil((maxHeaderLen / 3) * 5)))
  // Cột Số DO ra CUỐI + hiện ĐỦ mọi DO trên 1 DÒNG (user 21/07, đồng bộ Xuất) — rộng theo chuỗi DO dài nhất, nowrap giữ chiều cao dòng, kéo giãn được
  const maxDoLen     = Math.max(0, ...allItems.map(i => (i.delivery_code ?? '').split(',').map(s => s.trim()).filter(Boolean).join(', ').length))
  const doMinW       = Math.min(640, Math.max(110, Math.ceil(maxDoLen * 6.6) + 16))   // +16 padding cell; cap 640 (~9-10 DO), dài hơn thì kéo giãn/hover

  // Bộ cột ĐỘNG — chuẩn table-format (table-fixed + kéo giãn + sticky), đồng bộ Xuất
  const cols: RtColDef[] = [
    // Cột VIỆC PHẢI LÀM (Lẻ đã/cần + nút Quét/Lưu SL) đứng NGAY SAU mã — phone 390px thấy đủ
    // không kéo ngang (user bắt 24/08: "Nhặt lẻ thậm chí còn không xem được hết")
    { id: 'mat',  label: 'Mã hàng', w: 92 },
    { id: 'le_c',   label: 'Lẻ thùng', w: 84, align: 'right' },
    { id: 'le_b',   label: 'Lẻ hộp', w: 54, align: 'right' },
    { id: 'name', label: 'Tên hàng', w: nameMinW },
    { id: 'tong_c', label: 'Tổng thùng', w: 74, align: 'right' },
    { id: 'tong_b', label: 'Tổng hộp', w: 62, align: 'right' },
    { id: 'kho',  label: 'Kho', w: 46, align: 'center' },
    ...(hasPickSug ? [{ id: 'pick', label: 'Vị trí lấy', w: 175 }] : []),
    // Quy tắc ĐÃ CHỐT — cột LUÔN CÓ, y như bảng dòng hàng của chuyến: nhặt lẻ cũng bị chặn khi
    // chưa chốt (kho Hướng dẫn) nên người nhặt phải thấy dòng nào còn thiếu
    // HAI CỘT RIÊNG (user chốt 11/09): đã đòi % thì thôi đòi ngày
    { id: 'datepct',  label: '% date yêu cầu', w: 110 },
    { id: 'datedays', label: 'Ngày date còn yêu cầu', w: 130 },
    ...(hasBatchRequired ? [{ id: 'batch', label: 'Batch yêu cầu', w: 100 }] : []),
    ...(hasDateRequired ? [{ id: 'datereq', label: '%Date yêu cầu', w: 100 }] : []),
    ...(hasHeaderText ? [{ id: 'header', label: 'Header text', w: headerMinW }] : []),
    { id: 'do',   label: 'Số DO', w: doMinW },
    { id: 'exp',  label: '', w: 30 },
  ]
  const colSig = cols.map(c => c.id).join('.')

  const inventoryItem = inventoryItemId ? allItems.find(i => i.id === inventoryItemId) : null

  if (allItems.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-slate-400">
        <Scissors className="h-10 w-10 opacity-30" />
        <p className="text-sm">Không có mặt hàng nhặt lẻ</p>
      </div>
    )
  }

  return (
    <>
      {inventoryItem && (
        <InventoryModal
          gdoId={gdoId}
          itemId={inventoryItem.id}
          matCode={inventoryItem.material?.material_code ?? inventoryItem.material_code_raw ?? '—'}
          matName={inventoryItem.material?.short_name ?? inventoryItem.material_code_raw ?? '—'}
          mat={inventoryItem.material}
          onClose={() => setInventoryItemId(null)}
        />
      )}
      {/* Dải ĐƯỜNG ĐI = TÓM TẮT một dòng (user 14/09 "cả chục mã thì làm sao?"): số điểm ghé + xuất phát;
          thứ tự chi tiết nằm ở SỐ GHÉ trên từng dòng bảng (đã xếp theo đường). Danh sách điểm ghé chỉ in
          khi ≤ 4 điểm, còn không thì cuộn ngang được (hàng nowrap trong khung co phải cuộn — luật 12/09). */}
      {route && route.stops.length > 0 && (
        <div className={`shrink-0 border-b px-3 py-1.5 text-[11px] flex items-center gap-2 overflow-x-auto whitespace-nowrap ${route.routed ? 'bg-sky-50/70 text-slate-700' : 'bg-slate-50 text-slate-500'}`}>
          <span className="font-semibold text-sky-800 shrink-0">Đường đi nhặt lẻ</span>
          <span className="shrink-0">
            <b>{route.stops.length}</b> điểm ghé{route.start_code ? <> từ <b>{route.start_code}</b></> : null}
            {route.stops.length > 4 && <span className="text-slate-500"> — thứ tự ghé ghi ở số tròn đầu mỗi dòng, bảng đã xếp theo đường</span>}
          </span>
          {!route.routed && <span className="text-amber-700 shrink-0">(kho chưa có bản vẽ / chuyến chưa gắn cửa — chưa xếp theo đường)</span>}
          {route.stops.length <= 4 && route.stops.map((s, i) => (
            <span key={s.location_id} className="shrink-0">
              {i > 0 && <span className="text-slate-400 mx-1">→</span>}
              <span className="inline-flex items-center justify-center h-4 min-w-4 rounded-full bg-sky-600 text-white text-[10px] font-semibold px-1 mr-1">{s.seq}</span>
              <span className="font-mono font-semibold">{s.location_code}</span>
              <span className="text-slate-500"> ({s.materials.map(m => m.material_code ?? '?').join(', ')})</span>
            </span>
          ))}
          {route.unlocated.length > 0 && <span className="text-amber-700 shrink-0">· {route.unlocated.length} mã chưa có tồn để chỉ chỗ</span>}
        </div>
      )}
      <ResizableTable key={colSig} storageKey={`loosepicking_items_w:${colSig}`} cols={cols}>
        <TableBody>
          {allItems.map(item => {
            const { effective, done: looseDone, looseScanned } = itemLooseProgress(item)
            // BASE UNIT (4 số): tách Tổng + Nhặt lẻ thành Thùng/Hộp (mã KG không entry → giữ base ở cột thùng)
            const hasEnt     = hasEntry(item.material)
            const ordSplit   = qtySplit(item.cartons_ordered, item.material)
            const effSplit   = qtySplit(effective, item.material)
            const doneSplit  = qtySplit(looseDone, item.material)
            const tHop       = ordSplit.base > 0 ? String(ordSplit.base) : null
            const leThung    = effSplit.entry > 0 || doneSplit.entry > 0 ? `${doneSplit.entry}/${effSplit.entry}` : null
            const leHop      = effSplit.base > 0 || doneSplit.base > 0 ? `${doneSplit.base}/${effSplit.base}` : null
            const isDone   = looseDone >= effective
            const textCls  = isDone ? 'text-blue-700' : looseScanned > 0 ? 'text-amber-700' : 'text-slate-700'
            const bgCls    = isDone ? 'bg-blue-50 hover:bg-blue-100' : looseScanned > 0 ? 'bg-amber-50 hover:bg-amber-100' : 'hover:bg-slate-50'
            const matCode  = item.material?.material_code ?? item.material_code_raw ?? '—'
            const matName  = item.material?.short_name ?? item.material_code_raw ?? '—'
            const looseScanEntries = (item.scan_entries ?? []).filter(s => s.is_loose_picking)
            const expanded = expandedItemIds.has(item.id)

            // Cột đầu sticky-left cần NỀN ĐẶC theo trạng thái (đồng bộ Xuất)
            const stickyBg = isDone ? 'bg-blue-50' : looseScanned > 0 ? 'bg-amber-50' : 'bg-white'
            return (
              <Fragment key={item.id}>
                <TableRow
                  className={`cursor-pointer transition-colors ${bgCls}`}
                  onClick={() => navigate(`/wms/loosepicking/${gdoId}/items/${item.id}`)}
                >
                  <TableCell className={`px-2 py-1 align-top whitespace-nowrap sticky left-0 z-10 ${stickyBg}`}>
                    <div className={`text-[10px] font-mono font-semibold ${textCls} flex items-center gap-1`}>
                      {/* SỐ GHÉ trên từng dòng (user 14/09 "cả chục mã thì làm sao?") — dải trên chỉ tóm tắt, thứ tự đi đọc ở đây */}
                      {seqOfItem.has(item.id) && (
                        <span className="inline-flex items-center justify-center h-4 min-w-4 rounded-full bg-sky-600 text-white text-[10px] font-semibold px-1 shrink-0"
                          title={`Điểm ghé thứ ${seqOfItem.get(item.id)} trên đường đi nhặt lẻ`}>{seqOfItem.get(item.id)}</span>
                      )}
                      {matCode}
                      <ShortageBadge s={item.material_id ? shortageByMat.get(item.material_id) : undefined} mat={item.material} />
                    </div>
                  </TableCell>
                  {/* Nhặt lẻ THÙNG (đã/cần) + nút Quét — đứng NGAY SAU mã (thứ tự khớp cols) */}
                  <TableCell className="px-2 py-1 align-top text-right whitespace-nowrap">
                    <div className="flex flex-col items-end gap-0.5">
                      <span className={`text-[10px] font-semibold tabular-nums ${textCls}`}>
                        {leThung ?? (!hasEnt && effective > 0 ? `${qtyEntryText(looseDone, item.material)}/${qtyEntryText(effective, item.material)}` : '—')}
                      </span>
                      {!isDone && (
                        // Hàng no-QR (POSM/Loscam) = LƯU SỐ LƯỢNG tay, không đòi tem — icon PenSquare
                        // thống nhất với "Lưu thủ công" bên Xuất (?scan=1 tự mở đúng dialog theo loại hàng)
                        <button
                          onClick={e => { e.stopPropagation(); navigate(`/wms/loosepicking/${gdoId}/items/${item.id}?scan=1`) }}
                          className="flex items-center gap-0.5 text-[10px] font-medium text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 rounded px-1.5 py-0.5 transition-colors"
                        >
                          {item.material?.no_qr_tracking === true
                            ? <><PenSquare className="h-2.5 w-2.5" /> Lưu SL</>
                            : <><ScanIcon className="h-2.5 w-2.5" /> Quét</>}
                        </button>
                      )}
                    </div>
                  </TableCell>
                  {/* Nhặt lẻ HỘP (đã/cần) — 0 → "—" */}
                  <TableCell className="px-2 py-1 align-top text-right whitespace-nowrap">
                    {leHop
                      ? <span className={`text-[10px] font-semibold tabular-nums ${textCls}`}>{leHop}</span>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                  <TableCell className="px-2 py-1 align-top">
                    {/* Mobile: tên 1 DÒNG (cắt …) — bấm dòng mở chi tiết. Desktop: xuống dòng bình thường. */}
                    <div className={`text-[10px] font-medium leading-tight truncate sm:whitespace-normal ${textCls}`}>{matName}</div>
                    {looseScanEntries.length > 0 && (
                      <div className="hidden sm:block text-[10px] text-slate-400 mt-0.5">{looseScanEntries.length} pallet đã quét</div>
                    )}
                  </TableCell>
                  {/* BASE UNIT: Tổng thùng (kế hoạch) — mã KG giữ số base */}
                  <TableCell className="px-2 py-1 align-top text-right whitespace-nowrap">
                    <span className={`text-[10px] tabular-nums ${textCls}`}>{hasEnt ? ordSplit.entry : qtyEntryText(item.cartons_ordered, item.material)}</span>
                  </TableCell>
                  {/* Tổng hộp lẻ — 0 → "—" */}
                  <TableCell className="px-2 py-1 align-top text-right whitespace-nowrap">
                    {hasEnt && tHop
                      ? <span className={`text-[10px] tabular-nums ${textCls}`}>{tHop}</span>
                      : <span className="text-[10px] text-slate-300">—</span>}
                  </TableCell>
                  <TableCell className="px-1 py-1 align-middle text-center">
                    <button
                      onClick={e => { e.stopPropagation(); setInventoryItemId(item.id) }}
                      className="flex items-center justify-center h-7 w-7 mx-auto rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                      title="Xem tồn kho"
                    >
                      <Search className="h-5 w-5" />
                    </button>
                  </TableCell>
                  {hasPickSug && (
                    <TableCell
                      className="px-2 py-1 align-top whitespace-nowrap cursor-pointer"
                      title="Vị trí nên lấy (FEFO — %Date thấp trước) · bấm xem đầy đủ tồn kho"
                      onClick={e => { e.stopPropagation(); setInventoryItemId(item.id) }}
                    >
                      {(() => {
                        if (isDone) return <span className="text-[10px] text-slate-300">—</span>
                        // Dòng đã chốt mức %Date có khóa riêng theo ID DÒNG (đã lọc đúng mức);
                        // chưa chốt thì rơi về khóa theo MÃ. Mức thuộc về dòng, không thuộc về mã.
                        const sugs = pickSug?.[item.id] ?? (item.material_id ? pickSug?.[item.material_id] ?? [] : [])
                        if (sugs.length === 0) return <span className="text-[10px] text-slate-300">—</span>
                        return (
                          <div className="leading-tight">
                            {sugs.map((s, si) => (
                              <div key={si} className="text-[10px]">
                                <span className={`font-mono font-semibold ${si === 0 ? 'text-sky-700' : 'text-slate-500'}`}>{s.location_code ?? '—'}</span>
                                {s.pct_date != null && (
                                  <span className={`ml-1 font-bold tabular-nums ${pctDateCls(s.pct_date, pctBands)}`}>{s.pct_date}%</span>
                                )}
                                <span className="ml-1 text-slate-400 tabular-nums">{qtyLabel(s.available, item.material)}</span>
                              </div>
                            ))}
                          </div>
                        )
                      })()}
                    </TableCell>
                  )}
                  {/* Quy định date đã khai — HAI CỘT RIÊNG, nhãn dùng chung với trang chuyến */}
                  {(() => {
                    const c = dateRuleCols(item.date_rule, item.date_required)
                    const b = dateRuleLabel(item.date_rule, item.material, item.date_required)
                    const numeric = c.pct != null || c.days != null
                    return <>
                      <TableCell className="px-2 py-1 align-top whitespace-nowrap text-right">
                        {c.pct
                          ? <span className="text-[10px] font-semibold tabular-nums text-sky-700">{c.pct}</span>
                          : c.days ? <span className="text-[10px] text-slate-300">—</span>
                          : <span className={`text-[10px] font-semibold rounded px-1 py-0.5 ${b.cls}`}>{b.text}</span>}
                      </TableCell>
                      <TableCell className="px-2 py-1 align-top whitespace-nowrap text-right">
                        {c.days
                          ? <span className="text-[10px] font-semibold tabular-nums text-teal-700">{c.days}</span>
                          : <span className="text-[10px] text-slate-300">{numeric ? '—' : ''}</span>}
                      </TableCell>
                    </>
                  })()}
                  {hasBatchRequired && (
                    <TableCell className="px-2 py-1 align-top whitespace-nowrap">
                      {item.batch_required
                        ? <span className="text-[10px] font-semibold text-red-600 bg-red-50 border border-red-200 rounded px-1 py-0.5">{item.batch_required}</span>
                        : <span className="text-[10px] text-slate-300">—</span>}
                    </TableCell>
                  )}
                  {hasDateRequired && (
                    <TableCell className="px-2 py-1 align-top whitespace-nowrap">
                      {item.date_required != null && item.date_required > 0
                        ? <span className="text-[10px] font-semibold text-red-600 bg-red-50 border border-red-200 rounded px-1 py-0.5">≥ {item.date_required}%</span>
                        : <span className="text-[10px] text-slate-300">—</span>}
                    </TableCell>
                  )}
                  {hasHeaderText && (
                    <TableCell className="px-2 py-1 align-top whitespace-normal">
                      {item.header_text
                        ? <p className="text-[10px] font-medium text-red-600 leading-snug break-words">{item.header_text}</p>
                        : <span className="text-[10px] text-slate-300">—</span>}
                    </TableCell>
                  )}
                  <TableCell className="px-2 py-1 align-top whitespace-nowrap">
                    {/* Số DO — cột CUỐI, hiện ĐẦY ĐỦ mọi DO trên 1 dòng (nowrap giữ chiều cao dòng; kéo giãn được) */}
                    {(() => {
                      const codes = (item.delivery_code ?? '').split(',').map(s => s.trim()).filter(Boolean)
                      if (codes.length === 0) return <span className="text-[10px] text-slate-300">—</span>
                      return <span className="text-[10px] text-slate-500 font-mono whitespace-nowrap" title={codes.join(', ')}>{codes.join(', ')}</span>
                    })()}
                  </TableCell>
                  <TableCell className="px-1 py-1 align-top">
                    {looseScanEntries.length > 0 && (
                      <button
                        onClick={e => { e.stopPropagation(); toggleExpand(item.id) }}
                        className="p-0.5 rounded text-slate-300 hover:text-slate-600 transition-colors"
                        title={expanded ? 'Thu gọn' : 'Xem pallet đã quét'}
                      >
                        {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      </button>
                    )}
                  </TableCell>
                </TableRow>

                {expanded && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={cols.length} className="px-0 py-0 border-b border-slate-100">
                      <div className="ml-3 pl-3 pr-3 py-1.5 border-l-2 border-slate-200">
                        <table className="w-full border-collapse whitespace-nowrap">
                          <thead>
                            <tr>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5 pr-3">Mã pallet</th>
                              <th className="text-right text-[10px] text-slate-400 font-medium pb-0.5 pr-3">Thùng</th>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5 pr-3">%Date</th>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5 pr-3">Date</th>
                              <th className="text-left text-[10px] text-slate-400 font-medium pb-0.5">Date cũ nhất</th>
                            </tr>
                          </thead>
                          <tbody>
                            {looseScanEntries.map(se => {
                              const { bad: isSubOptimal, bestDate: rotBest } = scanRotationOf(se)
                              const fmtDate = (d: string) => { try { return format(parseISO(d), 'dd-MM-yyyy') } catch { return d } }
                              return (
                                <tr key={se.id}>
                                  <td className="pr-3 py-0.5">
                                    <span className={`font-mono text-[10px] font-semibold ${isSubOptimal ? 'text-red-600' : 'text-slate-400'}`}>
                                      {se.pallet_code}
                                    </span>
                                  </td>
                                  <td className="pr-3 py-0.5 text-right">
                                    <span className="text-[10px] tabular-nums text-slate-400">{qtyLabel(se.cartons_scanned, item.material)}</span>
                                  </td>
                                  <td className="pr-3 py-0.5">
                                    {se.pct_date !== null && se.pct_date !== undefined ? (
                                      <span className={`text-[10px] font-bold tabular-nums ${pctDateCls(se.pct_date, pctBands)}`}>{se.pct_date}%</span>
                                    ) : <span className="text-[10px] text-slate-300">—</span>}
                                  </td>
                                  <td className="pr-3 py-0.5">
                                    <span className="text-[10px] font-mono text-slate-400">{se.production_date ? fmtDate(se.production_date) : '—'}</span>
                                  </td>
                                  <td className="py-0.5">
                                    {rotBest ? (
                                      <span className={`text-[10px] font-mono ${isSubOptimal ? 'text-orange-600 font-semibold' : 'text-slate-300'}`}>
                                        {isSubOptimal ? '⚠ ' : ''}{fmtDate(rotBest)}
                                      </span>
                                    ) : <span className="text-[10px] text-slate-300">—</span>}
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            )
          })}
        </TableBody>
      </ResizableTable>
    </>
  )
}

// ─── Main page ─────────────────────────────────────────────────

export default function LoosePickingDetail() {
  const { id }   = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { vehicles, pin, unpin, isPinned, update } = useActiveLoosePickingStore()
  const pinned = isPinned(id ?? '')
  const user  = useAuthStore(s => s.user)
  const perms = user?.module_permissions as ModulePermissions | null ?? null

  const { data: gdo, isLoading, isError } = useGDO(id)
  const [expandedItemIds, setExpandedItemIds] = useState<Set<string>>(new Set())
  const [showOrderScan,   setShowOrderScan]   = useState(false)   // quét QR cấp ĐƠN — tự nhận mã hàng từ tem
  const [showDateRule,    setShowDateRule]    = useState(false)   // chốt %Date cho chính các dòng nhặt lẻ
  const [hdrOpen,         setHdrOpen]         = useState(false)   // mobile: popup thông tin đơn (thanh mảnh + nút Info)
  const [pdaScan,         setPdaScan]         = useState<string | null>(null)   // tem bắn bằng cò súng tại trang → mở màn quét chế độ súng
  // THEO VỊ TRÍ CÔNG VIỆC (user 14/09): đường đi từ cửa qua từng ô + quét ngay tại đó. `?route=1` (link từ
  // Việc cần làm) mở sẵn MỘT lần cho mỗi LƯỢT ĐIỀU HƯỚNG — không ghi đè khi người dùng đã đóng, nhưng bấm
  // lại chính link đó thì phải mở lại (khóa theo giá trị tham số = link chết ở lần bấm thứ hai, 16/09).
  const [showRoute,       setShowRoute]       = useState(false)
  const [searchParams] = useSearchParams()
  const routeNavKey = useLocation().key
  const routeParamApplied = useRef<string | null>(null)
  useEffect(() => {
    if (routeParamApplied.current === routeNavKey) return
    routeParamApplied.current = routeNavKey
    if (searchParams.get('route') === '1') setShowRoute(true)
  }, [routeNavKey, searchParams])

  function toggleExpand(itemId: string) {
    setExpandedItemIds(prev => { const n = new Set(prev); n.has(itemId) ? n.delete(itemId) : n.add(itemId); return n })
  }

  // PDA: bóp cò ngay tại trang → tự mở màn quét chế độ SÚNG (không camera) — điều kiện = nút Quét QR.
  // Màn Tối ưu tuyến đang mở thì panel quét trong đó đã nghe súng — trang không mở thêm màn thứ hai.
  useWedgeScanner(code => {
    if (!gdo || showOrderScan || showRoute) return
    if (gdo.status === 'COMPLETED' || gdo.status === 'CANCELLED') return
    if (!can(perms, 'loosepicking', 'scan')) return
    const anyLoose = (gdo.delivery_orders ?? []).some(d => d.items.some(i =>
      i.loose_picking > 0 && i.material?.no_qr_tracking !== true && itemLooseProgress(i).remaining > 0))
    if (!anyLoose) return
    unlockAudio()
    setPdaScan(code)
    setShowOrderScan(true)
  }, true)

  useEffect(() => {
    if (gdo) update(gdo.id, gdo.status)
  }, [gdo?.status, gdo?.id])

  // Deep-link cũ / chuyến đã xóa: 404 → gdo mãi undefined → trước đây SKELETON VĨNH VIỄN
  // (trang "trắng" không thông báo, không lối về — đo 31/08). Báo tử tế + link quay lại.
  if (isError || (!isLoading && !gdo)) {
    return (
      <div className="p-6 text-center space-y-2">
        <p className="text-sm text-red-600">Không tìm thấy chuyến — có thể đã bị xóa hoặc đường link đã cũ</p>
        <Link to="/wms/loosepicking" className="text-xs text-sky-600 underline">← Về Nhặt lẻ</Link>
      </div>
    )
  }
  if (isLoading || !gdo) {
    return (
      <div className="p-4 space-y-3">
        {[1, 2, 3].map(i => <div key={i} className="h-16 rounded-xl bg-slate-100 animate-pulse" />)}
      </div>
    )
  }

  const allDOs        = gdo.delivery_orders ?? []
  const allLooseItems = allDOs.flatMap(d => d.items.filter(i => i.loose_picking > 0))
  // BASE UNIT: quy đổi THÙNG per-mã trước khi cộng cross-mã (loose_picking lưu base)
  const totalLoose    = allLooseItems.reduce((s, i) => s + qtyEntryDecimal(itemLooseProgress(i).effective, i.material), 0)
  const totalLooseDone = allLooseItems.reduce((s, i) => s + qtyEntryDecimal(itemLooseProgress(i).done, i.material), 0)
  // Nhãn đơn vị tổng: mọi mã cùng đơn vị → in đúng đơn vị; trộn (POSM CÁI + FG thùng, từ 24/08
  // POSM mode ALL vào nhặt lẻ) → "SL quy đổi" — đừng in "thùng" lên con số có CÁI/KG bên trong
  const looseUnitSet  = new Set(allLooseItems.map(i => qtyUnitLabel(i.material)))
  const looseUnitLabel = looseUnitSet.size === 1 ? ([...looseUnitSet][0] || 'thùng') : 'SL quy đổi'

  const npp = [...new Set(allDOs.map(d => d.distributor_name).filter(Boolean))].join(', ')

  const hasScanEntries = allLooseItems.some(i => (i.scan_entries ?? []).some(s => s.is_loose_picking))
  const hasAnyExpanded = expandedItemIds.size > 0
  function toggleExpandAll() {
    if (hasAnyExpanded) {
      setExpandedItemIds(new Set())
    } else {
      setExpandedItemIds(new Set(
        allLooseItems
          .filter(i => (i.scan_entries ?? []).some(s => s.is_loose_picking))
          .map(i => i.id)
      ))
    }
  }

  // Dòng nhặt lẻ để CHỐT %DATE — cùng khuôn với trang chuyến (kho Hướng dẫn CHẶN nhặt lẻ khi
  // dòng chưa chốt, nên người nhặt lẻ phải chốt được ngay tại màn của mình)
  const dateTargets: DateRuleTarget[] = allDOs.flatMap(d =>
    (d.items ?? [])
      .filter(i => i.loose_picking > 0 && Number(i.cartons_ordered ?? 0) > Number(i.cartons_scanned ?? 0))
      .map(i => ({
        item_id: i.id,
        material_id: i.material_id ?? null,
        material_code: i.material_code_raw ?? null,
        material_name: i.material?.short_name ?? null,
        trip_label: d.delivery_code ?? null,
        remaining: Number(i.cartons_ordered ?? 0) - Number(i.cartons_scanned ?? 0),
        units: i.material ?? null,
        note: i.header_text ?? null,
        current: (i.date_rule as DateRule | null)
          ?? (Number(i.date_required) > 0 ? ({ kind: 'MIN_PCT', value: Number(i.date_required) } as DateRule) : null),
      })))
  const nUnsetDate = dateTargets.filter(t => !t.current).length

  // ── Cụm action header (ActionCluster) — đồng bộ nút "Xem pallet" với OutboundDetail ──
  const actionItems: ActionItem[] = []
  if (dateTargets.length > 0 && can(perms, 'outbound', 'set_date'))
    actionItems.push({
      key: 'date-rule', icon: CalendarClock, label: 'Quy định date',
      tip: nUnsetDate > 0
        ? `${nUnsetDate} dòng chưa chốt — kho Hướng dẫn chưa cho nhặt lẻ dòng chưa chốt`
        : 'Sửa quy tắc lấy hàng theo date của từng dòng',
      primary: nUnsetDate > 0,
      onClick: () => setShowDateRule(true),
    })
  // Quét QR cấp ĐƠN (user 19/07): quét tem pallet bất kỳ, tự nhận mã hàng — khỏi vào từng mã.
  // Rule chặn giữ nguyên (BE kiểm theo item): sai mã, không vượt số nhặt lẻ, tạm dừng…
  const hasLooseRemaining = allLooseItems.some(i =>
    i.material?.no_qr_tracking !== true && itemLooseProgress(i).remaining > 0)
  const tripOpen = gdo.status !== 'COMPLETED' && gdo.status !== 'CANCELLED'
  // TỐI ƯU TUYẾN (user 14/09 "mở 1 nút và hiện lên con đường đi lấy, và quét được luôn ở đó"; đổi tên
  // từ "Theo vị trí" 15/09 — tên cũ nói CHỖ, việc thật của màn là sắp THỨ TỰ đi sao cho ngắn nhất):
  // nút CHÍNH của người nhặt lẻ — đường đi từ cửa qua từng ô, mã phải lấy ở mỗi ô, quét ngay dưới.
  if (allLooseItems.some(i => itemLooseProgress(i).remaining > 0) && tripOpen)
    actionItems.push({
      key: 'route', icon: MapPin, label: 'Tối ưu tuyến',
      tip: 'Tối ưu tuyến — đường đi ngắn nhất từ cửa qua từng ô lấy hàng, quét ngay tại đó',
      primary: true, variant: 'default',
      onClick: () => { unlockAudio(); setShowRoute(true) },
    })
  if (hasLooseRemaining && tripOpen && can(perms, 'loosepicking', 'scan'))
    actionItems.push({
      key: 'scan-order', icon: ScanIcon, label: 'Quét QR',
      tip: 'Quét tem pallet bất kỳ của đơn — tự nhận mã hàng, hiện ghi chú/điều kiện của mã đó',
      primary: true, variant: 'default',
      onClick: () => { unlockAudio(); setShowOrderScan(true) },
    })
  if (hasScanEntries)
    actionItems.push({
      key: 'expand', icon: ChevronDown, label: hasAnyExpanded ? 'Thu gọn' : 'Xem pallet', ops: true,
      tip: hasAnyExpanded ? 'Thu gọn danh sách pallet đã quét' : 'Mở danh sách pallet đã quét của mọi mã hàng',
      className: `text-slate-500 ${hasAnyExpanded ? '[&_svg]:rotate-180' : ''}`,
      onClick: toggleExpandAll,
    })

  // Dải tile tổng hợp (đồng bộ Xuất) — LUÔN hiện ngay trên bảng.
  const bandTiles = [
    { label: 'DO',       value: allDOs.length },
    { label: 'Mã hàng',  value: allLooseItems.length },
    { label: 'Đã nhặt',  value: `${totalLooseDone.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} ${looseUnitLabel}`, accent: totalLooseDone > 0 },
    { label: 'Cần nhặt', value: `${totalLoose.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} ${looseUnitLabel}` },
  ]
  // Khối thông tin đơn — desktop hiện inline; mobile mở POPUP (nút Info trên thanh mảnh).
  const orderInfoJSX = (
    <div className="space-y-1">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
      <span className="flex items-center gap-1">
        <Truck className="h-3 w-3 text-slate-400 shrink-0" />
        <span className="font-medium">{format(parseISO(gdo.delivery_date), 'dd-MM-yy', { locale: vi })}</span>
      </span>
      {gdo.dvvt && <span className="text-slate-500">{gdo.dvvt}</span>}
      {npp && <span className="text-slate-500 break-words">{npp}</span>}
      <span className="flex items-center gap-1">
        <Package className="h-3 w-3 text-slate-400 shrink-0" />
        Nhặt lẻ <span className="font-medium ml-1">{totalLooseDone.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}/{totalLoose.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}</span>
        <span className="text-slate-400 ml-0.5">{looseUnitLabel}</span>
      </span>
    </div>
    <ProgressBar scanned={totalLooseDone} target={totalLoose} />
    </div>
  )

  return (
    /* Khung card chuẩn như OutboundDetail (user 19/08 "fit màn hình đồng nhất") */
    <div className="flex flex-col h-full min-h-0 sm:p-3">
     <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
      {showOrderScan && (
        <GdoScanSheet gdo={gdo} mode="loose" pdaMode={!!pdaScan} initialScan={pdaScan ?? undefined}
          onClose={() => { setShowOrderScan(false); setPdaScan(null) }} />
      )}
      {showRoute && !showOrderScan && (
        <LooseRouteSheet gdo={gdo} canScan={can(perms, 'loosepicking', 'scan')} onClose={() => setShowRoute(false)} />
      )}
      <SetDateRuleSheet open={showDateRule} onClose={() => setShowDateRule(false)}
        targets={dateTargets} warehouseId={gdo.warehouse_id ?? null} />

      {/* Mobile: popup thông tin đơn (desktop hiện inline) */}
      <Dialog open={hdrOpen} onOpenChange={setHdrOpen}>
        <DialogContent className="max-w-[94vw] sm:max-w-md p-3 gap-2">
          <DialogHeader><DialogTitle className="text-sm font-semibold">Thông tin đơn · {gdo.group_code}</DialogTitle></DialogHeader>
          {orderInfoJSX}
        </DialogContent>
      </Dialog>

      {/* ── Header: KHÔNG scroll nội bộ (user 19/07) — nội dung gọn, cao theo thực tế ── */}
      <div className="border-b bg-white px-3 py-2 shrink-0 space-y-1.5">

        {/* Row 1: back + code + status + ⓘ + cụm action. Mobile: mã chuyến chiếm NGUYÊN hàng, cụm nút
            xuống hàng riêng — trang này có HAI nút primary (Tối ưu tuyến + Quét QR) nên hàng không wrap
            ép mã còn 0 px và bẻ DỌC 20 ký tự, header cao 300 px (đo 360/390 ngày 21/09; Xuất kho đã
            chữa cùng bệnh 02/09 bằng đúng khuôn này). */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 max-sm:w-full max-sm:flex-none">
            <button onClick={() => navigate(backTarget('/wms/loosepicking'))}
              className="p-1 rounded hover:bg-slate-100 text-slate-500 shrink-0">
              <ArrowLeft className="h-4 w-4" />
            </button>
            <Scissors className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            {/* Mã đơn = ĐỊNH DANH — mobile xuống dòng hiện đủ, không che "…" (đồng bộ Xuất 24/08) */}
            <span className="font-mono font-semibold text-xs sm:text-sm leading-tight break-all whitespace-normal sm:truncate min-w-0">{gdo.group_code}</span>
            <OutboundStatusBadge status={gdo.status} />
            <button
              onClick={() => pinned
                ? unpin(gdo.id)
                : pin({ id: gdo.id, group_code: gdo.group_code, status: gdo.status })
              }
              className={`p-1 rounded transition-colors shrink-0 ${pinned ? 'text-amber-500' : 'text-slate-300 hover:text-slate-500'}`}
              title={pinned ? 'Bỏ đánh dấu đang làm' : 'Đánh dấu đang làm xe này'}
            >
              <Bookmark className="h-3.5 w-3.5" fill={pinned ? 'currentColor' : 'none'} />
            </button>
            <button
              onClick={() => setHdrOpen(true)}
              className="sm:hidden p-1 rounded hover:bg-slate-100 text-slate-400 shrink-0"
              title="Xem thông tin đơn"
            >
              <Info className="h-4 w-4" />
            </button>
          </div>
          {actionItems.length > 0 && (
            <div className="flex items-center gap-1.5 shrink-0"><ActionCluster items={actionItems} /></div>
          )}
        </div>

        {/* Mobile: 1 dòng meta chủ chốt (ĐVVT · NPP) — phần còn lại xem qua popup ⓘ. Desktop: khối info đầy đủ inline. */}
        {(gdo.dvvt || npp) && (
          <div className="sm:hidden flex items-center gap-x-1.5 text-[11px] min-w-0 text-slate-500">
            {gdo.dvvt && <span className="truncate">{gdo.dvvt}</span>}
            {gdo.dvvt && npp && <span className="text-slate-400 shrink-0">·</span>}
            {npp && <span className="truncate">{npp}</span>}
          </div>
        )}
        {/* Row 2: GDO info — desktop inline; mobile xem qua popup Info */}
        <div className="hidden sm:block">{orderInfoJSX}</div>
      </div>

      {/* Dải tile tổng hợp (đồng bộ Xuất) — LUÔN hiện ngay trên bảng */}
      <div className="shrink-0"><SummaryBand mobilePairs tiles={bandTiles} /></div>

      {/* ── Quick-switch bar ── */}
      {vehicles.length > 0 && (
        <div className="border-b bg-white px-3 py-1.5 shrink-0 flex flex-wrap items-center gap-1">
          <span className="text-[10px] text-slate-400 shrink-0">Đang làm:</span>
          {vehicles.map(v => (
            <button
              key={v.id}
              onClick={() => navigate(`/wms/loosepicking/${v.id}`)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap border transition-colors ${
                v.id === id
                  ? 'bg-amber-100 text-amber-800 border-amber-300'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                v.status === 'IN_PROGRESS' ? 'bg-amber-500'
                : v.status === 'COMPLETED'  ? 'bg-blue-500'
                : v.status === 'PAUSED'     ? 'bg-red-500'
                : 'bg-slate-300'
              }`} />
              {v.group_code}
            </button>
          ))}
        </div>
      )}

      {/* ── Items table ── */}
      <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
        {/* Băng "Hàng hóa · N mã · N DO" BỎ — đã có ở SummaryBand (tile DO + Mã hàng) phía trên */}
        <ItemsTable doRecords={allDOs} gdoId={id!} expandedItemIds={expandedItemIds} toggleExpand={toggleExpand}
          warehouseId={gdo.warehouse_id} deliveryDate={gdo.delivery_date} />
      </div>
     </div>
    </div>
  )
}
