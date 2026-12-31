// NHÀ CUNG CẤP · ĐƠN VỊ VẬN TẢI — hai danh mục đứng riêng trong menu Cấu hình (user 30/12: "tách Mã DVVT và mã NCC ra đứng module riêng
// trong cấu hình, tương tự Mã hàng, khách hàng"). Trước đó là một tab chung trong Cài đặt TMS.
// Hai trang, hai quyền (`suppliers` · `tms_companies`) nhưng MỘT màn này và một bảng TransportCompany (khác cột type): mã của hai loại không
// được trùng nhau và phiếu nhập, tồn, lệnh vận chuyển, cước đều trỏ vào cùng bảng.
import { useMemo, useState } from 'react'
import type { AxiosError } from 'axios'
import { Building2, Contact, Download, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { toast } from '@/components/ui/use-toast'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { confirmDialog } from '@/components/shared/ConfirmDialog'
import { DetailSheet } from '@/components/shared/DetailSheet'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { FormSheet } from '@/components/shared/FormSheet'
import { InfoTip } from '@/components/shared/InfoTip'
import { ListFooter, PagerNav } from '@/components/shared/ListPager'
import { ResizableTable, type RtColDef } from '@/components/shared/ResizableTable'
import { SearchInput } from '@/components/shared/SearchInput'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { TableEmptyRow } from '@/components/shared/TableEmptyRow'
import { UploadExcelDialog } from '@/components/shared/UploadExcelDialog'
import { useCreateTransportCompany, useDeleteTransportCompany, useTransportCompanies, useUpdateTransportCompany, useUploadTransportCompanies } from '@/api/hooks'
import { can, type ModulePermissions } from '@/config/permissions'
import { useAuthStore } from '@/stores/authStore'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import type { TransportCompany } from '@/types'
import { downloadTemplate } from '@/utils/excelTemplate'
import { formatDateTime, formatTimestampDate, normalizePhone } from '@/utils/formatters'

export type CompanyKind = 'NCC' | 'ĐVVT'
const KIND = {
  NCC:    { slice: 'suppliers', module: 'suppliers',     title: 'Nhà cung cấp',    file: 'nha_cung_cap',   icon: Contact, codeHint: '10009281',  nameHint: 'Công ty bao bì A' },
  'ĐVVT': { slice: 'carriers',  module: 'tms_companies', title: 'Đơn vị vận tải',  file: 'don_vi_van_tai', icon: Building2, codeHint: 'DVVT01',    nameHint: 'Công ty vận tải A' },
} as const

const apiMsg = (e: unknown) => (e as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? 'Không lưu được, vui lòng thử lại'
const kindOf = (c: TransportCompany): CompanyKind => (c.type === 'NCC' ? 'NCC' : 'ĐVVT')
const nf = (n: number) => n.toLocaleString('vi-VN')

function Audit({ by, at }: { by?: string | null; at?: string }) {
  return (
    <div className="leading-tight">
      <div className="text-[10px] text-slate-600 truncate">{by || <span className="text-slate-300">—</span>}</div>
      <div className="text-[9px] text-slate-400">{at ? formatTimestampDate(at, true) : ''}</div>
    </div>
  )
}

export function CompanyCatalog({ kind }: { kind: CompanyKind }) {
  const K = KIND[kind], noun = K.title.toLowerCase()
  const user = useAuthStore(s => s.user)
  const perms = (user?.module_permissions as ModulePermissions | null) ?? null
  const canCreate = can(perms, K.module, 'create'), canEdit = can(perms, K.module, 'edit')
  const canDelete = can(perms, K.module, 'delete') && !user?.ncc_id   // tài khoản nhà xe không tự xóa mình
  const canImport = can(perms, K.module, 'import') && !user?.ncc_id, canExport = can(perms, K.module, 'export') && !user?.ncc_id
  const f = useWmsFilterStore(s => s[K.slice])
  const setBoth = { suppliers: useWmsFilterStore(s => s.setSuppliers), carriers: useWmsFilterStore(s => s.setCarriers) }
  const setF = setBoth[K.slice]

  const { data: all, isLoading, isError } = useTransportCompanies(false, kind)
  const del = useDeleteTransportCompany()
  const [form, setForm] = useState<{ row: TransportCompany | null } | null>(null)
  const [detail, setDetail] = useState<TransportCompany | null>(null)
  const [uploading, setUploading] = useState(false)
  const upload = useUploadTransportCompanies(kind)

  const rows = useMemo(() => {
    const q = f.search.trim().toLowerCase()
    return (all ?? []).filter(c => (!f.active || (f.active === '1') === c.is_active)
      && (!q || `${c.code} ${(c.alias_codes ?? []).join(' ')} ${c.name} ${c.contact_name ?? ''} ${c.contact_phone ?? ''}`.toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
  }, [all, f.search, f.active])
  const totalPages = Math.max(1, Math.ceil(rows.length / f.pageSize)), page = Math.min(f.page, totalPages)
  const shown = rows.slice((page - 1) * f.pageSize, page * f.pageSize)

  const filterDefs: FilterDef[] = [{ key: 'act', label: 'Trạng thái', type: 'single', pinned: true, value: f.active, allLabel: 'Tất cả',
    options: [{ value: '1', label: 'Hoạt động' }, { value: '0', label: 'Tạm dừng' }], onChange: v => setF({ active: v as '' | '1' | '0', page: 1 }) }]
  const tools: ActionItem[] = [
    ...(canCreate ? [{ key: 'add', icon: Plus, label: `Thêm ${noun}`, tip: `Thêm ${noun} mới`, primary: true, variant: 'default' as const, onClick: () => setForm({ row: null }) }] : []),
    ...(canImport ? [{ key: 'upload', icon: Upload, label: 'Nhập Excel', tip: `Nhập danh sách ${noun} từ Excel`, mobileHidden: true, onClick: () => setUploading(true) }] : []),
    ...(canExport ? [{ key: 'excel', icon: Download, label: 'Xuất Excel', tip: 'Tải các dòng khớp bộ lọc theo đúng file mẫu; sửa xong nhập lại được', mobileHidden: true, disabled: !rows.length, onClick: exportExcel }] : []),
  ]
  const cols: RtColDef[] = [
    { id: 'code', label: 'Mã', w: 90 }, { id: 'name', label: `Tên ${noun}`, w: kind === 'NCC' ? 210 : 180 }, { id: 'alias', label: 'Mã phụ', w: kind === 'NCC' ? 140 : 100 },
    { id: 'contact', label: 'Người liên hệ', w: 105 }, { id: 'phone', label: 'SĐT', w: 95 },
    ...(kind === 'ĐVVT' ? [{ id: 'tender', label: 'Chào chuyến', w: 95 }] : []),
    { id: 'act', label: 'Trạng thái', w: 90 }, { id: 'created', label: 'Tạo', w: 96 }, { id: 'updated', label: 'Sửa', w: 96 },
    ...(canEdit || canDelete ? [{ id: 'ops', label: '', w: 64, stickyRight: true }] : []),
  ]

  // Xuất = file mẫu đã điền sẵn các dòng khớp bộ lọc: sửa, thêm trên đó rồi nhập lại
  function exportExcel() {
    template(rows.map(c => [c.code, c.name, (c.alias_codes ?? []).join(', '), c.contact_name ?? '', c.contact_phone ?? '', c.is_active ? 'Hoạt động' : 'Tạm dừng']))
  }

  function template(data?: string[][]) {
    void downloadTemplate({
      file: data ? `${K.file}_${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })}.xlsx` : `mau_${K.file}.xlsx`, data, sheet: K.title, header: [['Mã *', 'Tên *', 'Mã phụ', 'Người liên hệ', 'SĐT', 'Trạng thái']], title: `NHẬP ${K.title.toUpperCase()} TỪ EXCEL`, colWidths: [14, 44, 24, 20, 14, 14],
      notes: [
        'Mã đã có thì cập nhật ô có chữ, ô trống giữ nguyên. Mã chưa có thì thêm mới.',
        `Mã phụ: các mã SAP khác của cùng một ${noun}, cách nhau dấu phẩy.`,
        kind === 'NCC' ? 'Trạng thái: Hoạt động hoặc Tạm dừng. Để trống thì giữ nguyên, dòng mới là Hoạt động.' : 'Trạng thái để trống: tạm dừng đơn vị vận tải kéo theo xe và tài khoản lái xe nên chỉ làm trên màn hình.',
        'Mã vắng trong file không bị tạm dừng, bảng kiểm sẽ kể ra. File còn một dòng lỗi thì không ghi gì.',
      ],
      examples: [[K.codeHint, K.nameHint, '', 'Nguyễn Văn A', '0912345678', '']],
    })
  }

  async function remove(c: TransportCompany) {
    const okd = await confirmDialog({ title: `Xóa ${noun} "${c.name}"?`, danger: true,
      body: kind === 'NCC' ? 'Nhà cung cấp đã có phiếu nhập hoặc tồn kho thì không xóa được, hãy chuyển sang Tạm dừng.' : 'Tất cả xe và tài khoản lái xe liên kết sẽ bị xóa vĩnh viễn.' })
    if (okd === null) return
    del.mutate(c.id, { onSuccess: () => setDetail(null), onError: e => toast({ variant: 'destructive', title: `Không xóa được ${noun}`, description: apiMsg(e) }) })
  }

  return (
    <div className="flex flex-col h-full sm:p-3">
      <div className="flex flex-col flex-1 min-h-0 bg-white sm:rounded-xl sm:border sm:border-slate-200 sm:shadow-sm">
        <div className="border-b bg-white px-3 py-1.5 sm:py-2 shrink-0 sm:rounded-t-xl flex items-center gap-2 flex-wrap xl:flex-nowrap">
          <h1 className="hidden sm:flex text-sm font-semibold text-slate-800 items-center gap-1.5 shrink-0"><K.icon className="h-4 w-4 text-sky-600" /> {K.title}</h1>
          <SearchInput noScan value={f.search} onChange={v => setF({ search: v, page: 1 })} placeholder="Tìm mã, mã phụ, tên, người liên hệ…" className="flex-1 min-w-[160px]" />
          <FilterBar defs={filterDefs} />
          <FilterSheetButton defs={filterDefs} className="sm:hidden" />
          {tools.length > 0 && <ActionCluster items={tools} mobileInline className="shrink-0" />}
        </div>
        <SummaryBand tiles={[
          { label: K.title, value: nf(rows.length) },
          { label: 'Hoạt động', value: nf(rows.filter(c => c.is_active).length) },
          { label: 'Tạm dừng', value: nf(rows.filter(c => !c.is_active).length) },
          { label: 'Có mã phụ', value: nf(rows.filter(c => c.alias_codes?.length).length) },
          ...(totalPages > 1 ? [{ label: 'Trang', value: `${page}/${totalPages}` }] : []),
        ]} />
        {isError && <p className="text-xs text-red-600 bg-red-50 border-b border-red-200 px-3 py-1.5">Không tải được danh mục. Tải lại trang để thử lại.</p>}
        <div className="flex-1 min-h-0 overflow-auto pb-20 lg:pb-4">
          <ResizableTable key={`${kind}-${cols.length}`} storageKey={`${K.slice}_col_widths_${cols.length}`} cols={cols}>
            <TableBody>
              {isLoading && <TableEmptyRow colSpan={cols.length}>Đang tải…</TableEmptyRow>}
              {!isLoading && !rows.length && <TableEmptyRow colSpan={cols.length}>{all?.length ? `Không có ${noun} khớp bộ lọc` : `Chưa có ${noun} nào`}</TableEmptyRow>}
              {shown.map(c => (
                <TableRow key={c.id} data-testid="company-row" className={`cursor-pointer hover:bg-slate-50 ${c.is_active ? '' : 'text-slate-400'}`} onClick={() => setDetail(c)}>
                  <TableCell className="px-2 py-1 font-mono font-semibold text-[11px] whitespace-nowrap sticky left-0 bg-white z-10">{c.code}</TableCell>
                  <TableCell className="px-2 py-1 text-[11px] whitespace-nowrap truncate" title={c.name}>{c.name}</TableCell>
                  <TableCell className="px-2 py-1 font-mono text-[11px] whitespace-nowrap truncate" title={(c.alias_codes ?? []).join(', ')}>{c.alias_codes?.length ? c.alias_codes.join(', ') : '—'}</TableCell>
                  <TableCell className="px-2 py-1 text-[11px] whitespace-nowrap truncate">{c.contact_name || '—'}</TableCell>
                  <TableCell className="px-2 py-1 text-[11px] whitespace-nowrap">{c.contact_phone || '—'}</TableCell>
                  {kind === 'ĐVVT' && <TableCell className="px-2 py-1 text-[11px] whitespace-nowrap">{c.tender_required ? 'Chờ phản hồi' : 'Tự chốt'}</TableCell>}
                  <TableCell className="px-2 py-1 whitespace-nowrap"><StatusBadge tone={c.is_active ? 'green' : 'slate'}>{c.is_active ? 'Hoạt động' : 'Tạm dừng'}</StatusBadge></TableCell>
                  <TableCell className="px-2 py-1 whitespace-nowrap"><Audit by={c.created_by} at={c.created_at} /></TableCell>
                  <TableCell className="px-2 py-1 whitespace-nowrap"><Audit by={c.updated_by} at={c.updated_at} /></TableCell>
                  {(canEdit || canDelete) && (
                    <TableCell className="px-1 py-1 whitespace-nowrap sticky right-0 z-10 bg-white">
                      {canEdit && <button className="px-1.5 py-1 rounded text-slate-400 hover:text-blue-600" title="Sửa" aria-label={`Sửa ${c.code}`} onClick={e => { e.stopPropagation(); setForm({ row: c }) }}><Pencil className="h-3.5 w-3.5" /></button>}
                      {canDelete && <button className="px-1.5 py-1 rounded text-slate-400 hover:text-red-600" title="Xóa" aria-label={`Xóa ${c.code}`} disabled={del.isPending} onClick={e => { e.stopPropagation(); void remove(c) }}><Trash2 className="h-3.5 w-3.5" /></button>}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </ResizableTable>
          <PagerNav page={page} totalPages={totalPages} onPage={p => setF({ page: p })} />
        </div>
        <ListFooter page={page} pageSize={f.pageSize} total={rows.length} unit={noun} onPageSize={n => setF({ pageSize: n, page: 1 })} />
      </div>

      <DetailSheet open={!!detail} onClose={() => setDetail(null)} title={detail?.name} description={detail?.code}
        footer={detail && canEdit ? <Button size="sm" className="h-11 sm:h-9" onClick={() => { setForm({ row: detail }); setDetail(null) }}>Sửa</Button> : undefined}>
        {detail && (
          <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-xs">
            {([
              ['Mã', detail.code], ['Mã phụ', detail.alias_codes?.join(', ')], ['Người liên hệ', detail.contact_name], ['SĐT', detail.contact_phone],
              ...(kind === 'ĐVVT' ? [['Chào chuyến', detail.tender_required ? 'Chờ đơn vị vận tải phản hồi' : 'Điều vận tự chốt']] : []),
              ['Trạng thái', detail.is_active ? 'Hoạt động' : 'Tạm dừng'],
              ['Tạo', [detail.created_by, detail.created_at && formatDateTime(detail.created_at)].filter(Boolean).join(' · ')],
              ['Sửa', [detail.updated_by, detail.updated_at && formatDateTime(detail.updated_at)].filter(Boolean).join(' · ')],
            ] as [string, string | null | undefined][]).map(([k, v]) => [<dt key={k} className="text-slate-500">{k}</dt>, <dd key={`${k}-v`} className="font-medium text-slate-800 break-words min-w-0">{v || '—'}</dd>])}
          </dl>
        )}
      </DetailSheet>

      {uploading && (
        <UploadExcelDialog title={`Nhập Excel ${noun}`} onClose={() => setUploading(false)} onDownloadTemplate={() => template()}
          hint="Cần cột Mã và Tên. Mã đã có thì cập nhật ô có chữ, ô trống giữ nguyên; mã chưa có thì thêm mới. Còn một dòng lỗi thì không ghi gì."
          onUpload={(file, preflight) => upload.mutateAsync({ file, preflight })} />
      )}
      {form && <CompanyForm kind={kind} row={form.row} canMove={can(perms, 'suppliers', 'edit') && can(perms, 'tms_companies', 'edit')} onClose={() => setForm(null)} />}
    </div>
  )
}

function CompanyForm({ kind, row, canMove, onClose }: { kind: CompanyKind; row: TransportCompany | null; canMove: boolean; onClose: () => void }) {
  const K = KIND[kind], noun = K.title.toLowerCase()
  const [code, setCode] = useState(row?.code ?? '')
  const [name, setName] = useState(row?.name ?? '')
  const [type, setType] = useState<CompanyKind>(row ? kindOf(row) : kind)
  const [alias, setAlias] = useState((row?.alias_codes ?? []).join(', '))
  const [contact, setContact] = useState(row?.contact_name ?? '')
  const [phone, setPhone] = useState(row?.contact_phone ?? '')
  const [active, setActive] = useState(row?.is_active ?? true)
  const [tender, setTender] = useState(row?.tender_required === true)
  const [err, setErr] = useState('')
  const create = useCreateTransportCompany(), update = useUpdateTransportCompany()
  const saving = create.isPending || update.isPending

  function save() {
    setErr('')
    const body = { name: name.trim(), type, contact_name: contact.trim(), contact_phone: phone.trim(), alias_codes: alias, tender_required: type === 'ĐVVT' && tender }
    const done = { onSuccess: onClose, onError: (e: unknown) => setErr(apiMsg(e)) }
    if (row) update.mutate({ id: row.id, ...body, is_active: active }, done)
    else create.mutate({ code: code.trim(), ...body }, done)
  }
  const inputCls = 'h-11 sm:h-9'
  return (
    <FormSheet open onClose={onClose} size="sm" title={`${row ? 'Sửa' : 'Thêm'} ${noun}`}
      footer={<>
        <Button variant="outline" size="sm" onClick={onClose}>Hủy</Button>
        <Button size="sm" onClick={save} disabled={saving || !code.trim() || !name.trim()}>{saving ? 'Đang lưu…' : 'Lưu'}</Button>
      </>}>
      <div className="space-y-3">
        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{err}</p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">Mã <span className="text-red-500">*</span></Label>
            <Input value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder={`VD: ${K.codeHint}`} disabled={!!row} className={`${inputCls} ${row ? 'bg-slate-50' : ''}`} /></div>
          <div className="space-y-1"><Label className="text-xs">Tên <span className="text-red-500">*</span></Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder={`VD: ${K.nameHint}`} className={inputCls} /></div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs inline-flex items-center gap-1">Mã phụ <InfoTip tip={`Mã SAP khác của cùng một ${noun}, cách nhau dấu phẩy. File nạp lên dùng mã nào cũng về đúng ${noun} này, báo cáo gộp chung.`} /></Label>
          <Input value={alias} onChange={e => setAlias(e.target.value.toUpperCase())} placeholder="VD: 10009281, 10009290" className={inputCls} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">Người liên hệ</Label><Input value={contact} onChange={e => setContact(e.target.value)} className={inputCls} /></div>
          <div className="space-y-1"><Label className="text-xs">SĐT liên hệ</Label><Input value={phone} onChange={e => setPhone(normalizePhone(e.target.value))} inputMode="numeric" placeholder="09xxxxxxxx" className={inputCls} /></div>
        </div>
        {/* Khai nhầm danh mục thì chuyển sang bên kia; cần quyền sửa ở cả hai (máy chủ cũng xét) */}
        {row && canMove && (
          <div className="space-y-1">
            <Label className="text-xs inline-flex items-center gap-1">Thuộc danh mục <InfoTip tip="Đổi khi khai nhầm chỗ. Lưu xong, dòng này chuyển sang danh mục kia." /></Label>
            <SingleSelect value={type} onChange={v => setType(v as CompanyKind)} options={(Object.keys(KIND) as CompanyKind[]).map(k => ({ value: k, label: KIND[k].title }))} />
          </div>
        )}
        {type === 'ĐVVT' && (
          <div className="flex items-center gap-2">
            <Switch id="co-tender" checked={tender} onCheckedChange={setTender} />
            <Label htmlFor="co-tender" className="text-sm cursor-pointer">Chờ phản hồi khi chào chuyến</Label>
            <InfoTip tip="Bật: xe ghép cho đơn vị này chờ họ nhận hoặc từ chối rồi mới vào Kế hoạch xuất; từ chối thì điều vận đổi đơn vị và chốt lại. Tắt (mặc định): điều vận xác nhận là vào Kế hoạch xuất ngay, muốn đổi thì sửa ở tab Kế hoạch xuất." />
          </div>
        )}
        {row && (
          <div className="flex items-center gap-2">
            <Switch id="co-active" checked={active} onCheckedChange={setActive} />
            <Label htmlFor="co-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
          </div>
        )}
      </div>
    </FormSheet>
  )
}
