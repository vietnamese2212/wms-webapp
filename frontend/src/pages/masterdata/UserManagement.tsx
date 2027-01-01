import { useState, useEffect, useRef, useMemo } from 'react'
import type { AxiosError } from 'axios'
import { Plus, Pencil, ShieldCheck, Building2, User2, KeyRound, Check, Briefcase, Copy, CheckCheck, Trash2, RotateCcw, X, Warehouse, Rows3, AlignJustify, Unlock, History } from 'lucide-react'
import { passwordError, PASSWORD_HINT } from '@/utils/passwordPolicy'
import { toast } from '@/components/ui/use-toast'
import { WarehouseMultiSelect } from '@/components/shared/WarehouseMultiSelect'
import { formatDateTime, normalizePhone } from '@/utils/formatters'
import { SearchInput } from '@/components/shared/SearchInput'
import { FilterBar, FilterSheetButton, type FilterDef } from '@/components/shared/FilterBar'
import { SavedViews } from '@/components/shared/SavedViews'
import { SummaryBand } from '@/components/shared/SummaryBand'
import { PagerNav, ListFooter } from '@/components/shared/ListPager'
import { useColumnResize } from '@/components/shared/useColumnResize'
import { useWmsFilterStore } from '@/stores/wmsFilterStore'
import { useSavedViewsStore } from '@/stores/savedViewsStore'
import { Button }   from '@/components/ui/button'
import { Input }    from '@/components/ui/input'
import { Label }    from '@/components/ui/label'
import { Card }     from '@/components/ui/card'
import { Badge }    from '@/components/ui/badge'
import { StatusBadge, type BadgeTone } from '@/components/shared/StatusBadge'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { FormSheet } from '@/components/shared/FormSheet'
import { SingleSelect } from '@/components/shared/SingleSelect'
import { ActionCluster, type ActionItem } from '@/components/shared/ActionBtn'
import { useMobileTabs } from '@/hooks/useMobileSurface'
import {
  useDepartments, useJobTitles, useEmployeesPaged,
  useCreateEmployee, useUpdateEmployee, useDeleteEmployee, useRestoreEmployee, useUnlockAccount, useAdminAudit, useWarehouses, useWarehouseTypes,
  useCreateDepartment, useUpdateDepartment,
  useCreateJobTitle, useUpdateJobTitle,
  useTransportCompanies, useTmsVehicles,
} from '@/api/hooks'
import { apiClient } from '@/api/client'
import { MODULES, can, isAdmin, type ModuleKey, type ModulePermissions } from '@/config/permissions'
import { LANDING_PAGES, LANDING_DEFAULT_LABEL } from '@/config/landing'
import { PERMISSION_PAGES } from '@/config/navigation'
import { useAuthStore } from '@/stores/authStore'
import type { EmployeeRecord, Department, JobTitle, TmsVehicle } from '@/types'
import { JobTitleSkillSection, EmployeeSkillSection } from './hrSkillSections'
import { useWhTypeMetaMap } from '@/hooks/useWhTypeMeta'
import { whTypeBadgeCls } from '@/utils/cargoCategory'

// Màu badge Loại kho theo cờ per-loại (LookupValue.meta) — whTypeBadgeCls từ utils/cargoCategory

// Nhãn hành động sổ quản trị (khớp ADMIN_AUDIT_ACTIONS ở backend/src/services/adminAudit.ts)
const AUDIT_ACTION_LABEL: Record<string, string> = {
  EMPLOYEE_CREATE: 'Tạo tài khoản', EMPLOYEE_UPDATE: 'Sửa hồ sơ', PASSWORD_SET: 'Đặt mật khẩu', ACCOUNT_UNLOCK: 'Mở khóa đăng nhập',
  EMPLOYEE_DELETE: 'Xóa / ẩn tài khoản', EMPLOYEE_RESTORE: 'Khôi phục tài khoản', WAREHOUSE_ACCESS: 'Đổi phạm vi kho', MANAGER_SET: 'Đổi quản lý',
  JOBTITLE_CREATE: 'Tạo chức danh', JOBTITLE_UPDATE: 'Sửa chức danh / QUYỀN', JOBTITLE_PARENT: 'Đổi cấp trên chức danh',
  DEPARTMENT_CREATE: 'Tạo phòng ban', DEPARTMENT_UPDATE: 'Sửa phòng ban', SETTING_UPDATE: 'Đổi cờ hệ thống', VISION_CONFIG: 'Cấu hình AI Vision',
  APIKEY_CREATE: 'Tạo API key', APIKEY_REVOKE: 'Thu hồi API key', APIKEY_DELETE: 'Xóa API key',
  // 27/11 bảo mật công thức MES: mở công thức có số lượng · xuất file có số định mức
  RECIPE_VIEW: 'Xem công thức (MES)', RECIPE_EXPORT: 'Xuất dữ liệu định mức (MES)', BATCH_CLOSED_VIEW: 'Mở phiếu mẻ đã đóng (MES)',
  ROLE_SIM_START: 'Bắt đầu giả lập vai trò', ROLE_SIM_STOP: 'Thoát giả lập vai trò',
}
const AUDIT_ACTION_TONE = (a: string): BadgeTone =>
  /PASSWORD|UNLOCK|APIKEY|JOBTITLE_UPDATE|WAREHOUSE_ACCESS/.test(a) ? 'red' : /RECIPE/.test(a) ? 'amber' : /CREATE|RESTORE/.test(a) ? 'green' : /DELETE/.test(a) ? 'slate' : 'sky'
// Hiện jsonb gọn: {a: 1, b: [..]} → "a: 1 · b: [..]" (cắt 400 ký tự, tooltip có bản đầy đủ)
const compactJson = (o: Record<string, unknown> | null | undefined): string =>
  o && Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' · ') : ''

// ─── Set password dialog ──────────────────────────────────────────────────────

function SetPasswordDialog({ emp, open, onClose }: { emp: EmployeeRecord; open: boolean; onClose: () => void }) {
  const [password, setPassword] = useState('')
  const [confirm,  setConfirm]  = useState('')
  const [saving,   setSaving]   = useState(false)
  const [error,    setError]    = useState('')
  const [success,  setSuccess]  = useState(false)

  function reset() { setPassword(''); setConfirm(''); setError(''); setSuccess(false) }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    const policyErr = passwordError(password, { email: emp.email, employee_code: emp.employee_code })
    if (policyErr) { setError(policyErr); return }
    if (password !== confirm) { setError('Xác nhận mật khẩu không khớp'); return }
    setSaving(true)
    try {
      await apiClient.patch(`/masterdata/employees/${emp.id}/set-password`, { password })
      setSuccess(true)
    } catch (err) {
      const msg = (err as AxiosError<{ error: { message: string } }>)
        ?.response?.data?.error?.message ?? 'Lỗi đặt mật khẩu'
      setError(msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { reset(); onClose() } }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-slate-500" />
            Đặt mật khẩu — {emp.name}
          </DialogTitle>
        </DialogHeader>
        {success ? (
          <div className="py-4 text-center space-y-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-green-100 mx-auto">
              <Check className="h-6 w-6 text-green-600" />
            </div>
            <p className="text-sm text-slate-700">Đặt mật khẩu thành công!</p>
            <p className="text-xs text-slate-500">Nhân viên có thể đăng nhập bằng tên đăng nhập và mật khẩu mới.</p>
            <Button size="sm" onClick={() => { reset(); onClose() }}>Đóng</Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3 py-1">
            <div className="space-y-1">
              <Label className="text-xs">Mật khẩu mới</Label>
              <Input type="password" value={password} onChange={e => setPassword(e.target.value)}
                placeholder={PASSWORD_HINT} autoComplete="new-password" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Xác nhận mật khẩu</Label>
              <Input type="password" value={confirm} onChange={e => setConfirm(e.target.value)}
                placeholder="Nhập lại mật khẩu" autoComplete="new-password" />
            </div>
            {error && (
              <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{error}</p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => { reset(); onClose() }}>Hủy</Button>
              <Button type="submit" size="sm" disabled={saving || !password || !confirm}>
                {saving ? 'Đang lưu…' : 'Đặt mật khẩu'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ─── Confirm delete dialog ────────────────────────────────────────────────────

function ConfirmDeleteDialog({ emp, open, onClose }: { emp: EmployeeRecord; open: boolean; onClose: () => void }) {
  const { mutate: del, isPending } = useDeleteEmployee()
  const [error, setError] = useState<string | null>(null)
  const [softDeleted, setSoftDeleted] = useState(false)

  function handleDelete() {
    setError(null)
    del(emp.id, {
      onSuccess: (res) => {
        if (res?.deleted === 'soft') { setSoftDeleted(true) } else { onClose() }
      },
      onError: (err) => {
        const msg = (err as AxiosError<{ error: { message: string } }>)
          ?.response?.data?.error?.message ?? 'Lỗi xóa nhân viên'
        setError(msg)
      },
    })
  }

  if (softDeleted) {
    return (
      <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <Trash2 className="h-4 w-4" /> Đã ẩn nhân viên
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-600 py-2">
            <span className="font-semibold">{emp.name}</span> có lịch sử hoạt động trong hệ thống nên được ẩn khỏi danh sách thay vì xóa hẳn. Dữ liệu lịch sử vẫn được giữ lại.
          </p>
          <DialogFooter>
            <Button size="sm" onClick={onClose}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700">
            <Trash2 className="h-4 w-4" /> Xóa nhân viên
          </DialogTitle>
        </DialogHeader>
        <div className="py-2 space-y-3">
          <p className="text-sm text-slate-700">
            Bạn có chắc muốn xóa <span className="font-semibold">{emp.name}</span> ({emp.employee_code})?
            Hành động này không thể hoàn tác.
          </p>
          {error && (
            <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">{error}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={isPending}>Hủy</Button>
          <Button variant="destructive" size="sm" onClick={handleDelete} disabled={isPending}>
            {isPending ? 'Đang xóa…' : 'Xóa'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Employee form dialog ─────────────────────────────────────────────────────

function EmployeeFormDialog({ emp, open, onClose }: { emp: EmployeeRecord | null; open: boolean; onClose: () => void }) {
  const isEdit = !!emp
  const me = useAuthStore(s => s.user)
  const fullEdit = isAdmin(me)          // chỉ Admin được sửa toàn bộ hồ sơ
  const skillOnly = isEdit && !fullEdit        // non-admin: chỉ chỉnh Kỹ năng / Vị trí

  const { data: departments = [] } = useDepartments()
  const [deptId, setDeptId]   = useState(emp?.department_id ?? '')
  const { data: jobTitles = [] } = useJobTitles(deptId || undefined)
  const { data: warehouses = [] }     = useWarehouses()
  const { data: whTypes = [] }        = useWarehouseTypes()
  const categoryOptions                = whTypes.map(t => t.value)
  const whTypeMeta                     = useWhTypeMetaMap()
  const { data: transportCompanies = [] } = useTransportCompanies(true)

  const [name,         setName]         = useState(emp?.name          ?? '')
  const [empCode,      setEmpCode]      = useState(emp?.employee_code ?? '')
  const [email,        setEmail]        = useState(emp?.email         ?? '')
  const [phone,        setPhone]        = useState(emp?.phone         ?? '')
  const [jobTitleId,   setJobTitleId]   = useState(emp?.job_title_id  ?? '')
  const [categories,   setCategories]   = useState<string[]>(emp?.allowed_categories ?? [])
  const [scope,        setScope]        = useState<'NATIONAL'|'ASSIGNED'>(emp?.warehouse_scope ?? 'ASSIGNED')
  const [warehouseIds, setWarehouseIds] = useState<string[]>(
    emp?.warehouse_access?.map(w => w.warehouse_id) ?? []
  )
  const [isActive, setIsActive] = useState(emp?.is_active ?? true)
  const [nccId,    setNccId]    = useState(emp?.ncc_id ?? '')
  const [driverVehicleId, setDriverVehicleId] = useState<string>('')

  // Vai trò đọc theo CỜ của danh mục (JobTitle.is_driver · Department.is_carrier), KHÔNG so tên
  // tiếng Việt — đổi tên chức danh/phòng ban từng làm luồng gán xe biến mất âm thầm (audit 14/08).
  const selectedDept     = departments.find(d => d.id === deptId)
  const selectedJt       = jobTitles.find(jt => jt.id === jobTitleId)
  const isCarrierDept    = selectedDept?.is_carrier === true
  const isDriverRole     = isCarrierDept && selectedJt?.is_driver === true
  const isDispatcherRole = isCarrierDept && !!jobTitleId && !isDriverRole

  // Chỉ gọi khi thực sự cần gán xe cho tài khoản Lái xe — trước đây các trường hợp còn lại
  // truyền params `undefined` nên vẫn tải TOÀN BỘ đội xe (953 xe ≈ 439KB) mà không dùng đến.
  const { data: allVehicles = [] } = useTmsVehicles(
    isDriverRole && nccId && !isEdit ? { ncc_id: nccId, is_active: 'true', unassigned: 'true' } : undefined,
    !!(isDriverRole && nccId && !isEdit),
  )
  const selectedVehicle = isDriverRole && !isEdit ? (allVehicles as TmsVehicle[]).find(v => v.id === driverVehicleId) ?? null : null

  const deptIdMounted      = useRef(false)
  const defaultCatApplied  = useRef(false)

  useEffect(() => {
    if (!deptIdMounted.current) { deptIdMounted.current = true; return }
    setJobTitleId('')
  }, [deptId])

  // Khi tạo mới (không có emp), mặc định chọn tất cả loại kho
  useEffect(() => {
    if (!isEdit && !defaultCatApplied.current && categoryOptions.length > 0) {
      defaultCatApplied.current = true
      setCategories(categoryOptions)
    }
  }, [categoryOptions, isEdit])

  const { mutate: create, isPending: creating, error: createErr } = useCreateEmployee()
  const { mutate: update, isPending: updating, error: updateErr } = useUpdateEmployee()
  const isPending = creating || updating

  const apiError = ((createErr ?? updateErr) as AxiosError<{ error: { message: string } }>)
    ?.response?.data?.error?.message

  const [createdInfo, setCreatedInfo] = useState<{ name: string; login: string; password: string } | null>(null)
  const [copied, setCopied] = useState(false)

  const lockIdentity    = isEdit
  const lockDriverPlate = isEdit && isDriverRole
  const showRestOfForm  = isEdit || (!!deptId && !!jobTitleId)

  function copyPassword(pwd: string) {
    navigator.clipboard.writeText(pwd)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  function toggleCategory(cat: string) {
    setCategories(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat])
  }

  const noWarehousePicked = scope === 'ASSIGNED' && warehouseIds.length === 0
  // Bỏ tick HẾT loại hàng cũng bị BE từ chối (422) vì mảng rỗng bị đọc là "không giới hạn" —
  // tức tài khoản đọc được MỌI loại. Chỉ áp khi SỬA: lúc tạo mà để trống thì BE tự điền cả danh mục.
  const noCategoryPicked = isEdit && scope === 'ASSIGNED' && categories.length === 0

  function handleSubmit() {
    const payload: Record<string, unknown> = {
      name,
      // Sửa: xoá trắng ô là muốn BỎ giá trị (null); gửi undefined thì máy chủ giữ giá trị cũ mà vẫn báo đã lưu
      email: email.trim() || (isEdit ? null : undefined),
      phone: phone.trim() || (isEdit ? null : undefined),
      department_id: deptId || null,
      job_title_id: jobTitleId || null,
      // Dọn giá trị ngoài danh mục hiện hành (taxonomy cũ NVL/Bao bì còn sót trong DB)
      allowed_categories: categoryOptions.length > 0
        ? categories.filter(c => categoryOptions.includes(c))
        : categories,
      warehouse_scope: scope,
      warehouse_ids: scope === 'ASSIGNED' ? warehouseIds : [],
      ncc_id: (isDriverRole || isDispatcherRole) ? (nccId || null) : null,
      is_driver: isDriverRole,
    }
    // Biển số khóa khi edit driver — không gửi employee_code (đổi qua TMS Settings)
    if (!lockDriverPlate) {
      payload.employee_code = isDriverRole ? (selectedVehicle?.license_plate ?? empCode) : empCode
    }
    if (isEdit) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      update({ id: emp.id, ...(payload as any), is_active: isActive }, { onSuccess: onClose })
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      create(payload as any, {
        onSuccess: (result: EmployeeRecord & { temp_password?: string }) => {
          setCreatedInfo({
            name: result.name,
            login: result.email ?? result.employee_code,
            password: result.temp_password ?? '',
          })
        },
      })
    }
  }

  if (createdInfo) {
    return (
      <FormSheet
        open={open} onClose={onClose}
        title={<span className="flex items-center gap-2 text-green-700"><Check className="h-5 w-5" /> Tạo tài khoản thành công</span>}
        footer={<Button onClick={onClose}>Đóng</Button>}
      >
          <div className="space-y-4">
            <p className="text-sm text-slate-600">
              Tài khoản <span className="font-semibold text-slate-800">{createdInfo.name}</span> đã được tạo.
              Cấp thông tin đăng nhập dưới đây cho nhân viên:
            </p>
            <div className="rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200">
              <div className="flex items-center justify-between px-3 py-2.5">
                <span className="text-xs text-slate-500">Tên đăng nhập</span>
                <span className="text-sm font-mono font-semibold text-slate-800">{createdInfo.login}</span>
              </div>
              <div className="flex items-center justify-between px-3 py-2.5">
                <span className="text-xs text-slate-500">Mật khẩu tạm</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-mono font-semibold text-slate-800 tracking-widest">
                    {createdInfo.password}
                  </span>
                  <button
                    onClick={() => copyPassword(createdInfo.password)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700 transition-colors"
                  >
                    {copied ? <CheckCheck className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              Nhân viên nên đổi mật khẩu sau lần đăng nhập đầu tiên.
            </p>
          </div>
      </FormSheet>
    )
  }

  // Non-admin: chỉ cho chỉnh Kỹ năng / Vị trí, không sửa hồ sơ
  if (skillOnly && emp) {
    return (
      <FormSheet
        open={open} onClose={onClose}
        title={`Kỹ năng / Vị trí — ${emp.name}`}
        footer={<Button variant="outline" onClick={onClose}>Đóng</Button>}
      >
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <p className="font-medium text-slate-800">{emp.name}</p>
              <p className="text-xs text-slate-500">{emp.employee_code} · {emp.dept?.name ?? '—'} · {emp.job_title?.name ?? '—'}</p>
            </div>
            {emp.job_title_id
              ? <EmployeeSkillSection employeeId={emp.id} />
              : <p className="text-xs text-amber-600">Nhân viên chưa có chức danh — không thể gán kỹ năng.</p>}
            <p className="text-[11px] text-slate-400">Chỉ Admin mới sửa được hồ sơ. Bạn chỉ chỉnh Kỹ năng / Vị trí.</p>
          </div>
      </FormSheet>
    )
  }

  return (
    <FormSheet
      open={open} onClose={onClose}
      title={isEdit ? 'Sửa nhân viên' : 'Thêm nhân viên'}
      footer={<>
        <Button variant="outline" onClick={onClose}>Hủy</Button>
        {/* Phạm vi "kho được gán" mà không gán kho nào thì BE từ chối (422) — tài khoản đó vừa không
            thao tác được gì, vừa đọc được dữ liệu của mọi kho. Chặn ngay tại nút để người quản trị
            biết phải làm gì, thay vì bấm Lưu rồi mới nhận banner đỏ. */}
        <Button onClick={handleSubmit}
          title={noWarehousePicked ? 'Chọn ít nhất 1 kho cho phạm vi "Kho được chỉ định"'
               : noCategoryPicked ? 'Chọn ít nhất 1 loại hàng' : undefined}
          disabled={isPending || !showRestOfForm || !name || noWarehousePicked || noCategoryPicked || (isDriverRole ? (!isEdit && !driverVehicleId) : !empCode)}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo nhân viên'}
        </Button>
      </>}
    >
        <div className="space-y-4">
          {apiError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{apiError}</div>
          )}

          {/* Phòng ban + Chức danh — luôn hiển thị đầu tiên */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Phòng ban</Label>
              <SingleSelect
                value={deptId || '__none__'}
                onChange={v => setDeptId(v === '__none__' ? '' : v)}
                placeholder="Chọn phòng ban"
                searchPlaceholder="Tìm phòng ban…"
                options={[{ value: '__none__', label: '— Không chọn —' }, ...departments.map(d => ({ value: d.id, label: d.name }))]}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Chức danh (mẫu)</Label>
              <SingleSelect
                value={jobTitleId || '__none__'}
                onChange={v => setJobTitleId(v === '__none__' ? '' : v)}
                disabled={!deptId && !jobTitleId}
                placeholder="Chọn chức danh"
                searchPlaceholder="Tìm chức danh…"
                options={[{ value: '__none__', label: '— Không chọn —' }, ...jobTitles.map(jt => ({ value: jt.id, label: jt.name }))]}
              />
            </div>
          </div>

          {!isEdit && !showRestOfForm && (
            <p className="text-xs text-center text-slate-400 py-2">Chọn phòng ban và chức danh để tiếp tục</p>
          )}

          {showRestOfForm && (
            <>
              {(isDriverRole || isDispatcherRole) && (
                <div className="space-y-1">
                  <Label className="text-xs">Công ty vận tải (ĐVVT) *</Label>
                  <SingleSelect
                    value={nccId || '__none__'}
                    onChange={v => {
                      const next = v === '__none__' ? '' : v
                      setNccId(next)
                      if (isDriverRole) setDriverVehicleId('')
                    }}
                    disabled={lockDriverPlate}
                    placeholder="— Chọn công ty —"
                    searchPlaceholder="Tìm ĐVVT…"
                    options={[{ value: '__none__', label: '— Chọn công ty —' }, ...(transportCompanies as { id: string; name: string }[]).map(tc => ({ value: tc.id, label: tc.name }))]}
                  />
                  {lockDriverPlate && (
                    <p className="text-[10px] text-slate-400">Đổi biển số qua Cài đặt TMS → thông tin sẽ tự cập nhật</p>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Họ tên *</Label>
                  <Input value={name} onChange={e => setName(e.target.value)} placeholder="Nguyễn Văn A" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{isDriverRole ? 'Biển số xe *' : 'Mã NV *'}</Label>
                  {isDriverRole && lockDriverPlate ? (
                    <Input value={emp?.employee_code ?? ''} disabled className="bg-slate-50 cursor-not-allowed" />
                  ) : isDriverRole ? (
                    <SingleSelect
                      value={driverVehicleId || '__none__'}
                      onChange={v => setDriverVehicleId(v === '__none__' ? '' : v)}
                      disabled={!nccId}
                      placeholder={nccId ? 'Chọn biển số xe' : 'Chọn ĐVVT trước'}
                      searchPlaceholder="Tìm biển số…"
                      options={[{ value: '__none__', label: '— Chọn biển số xe —' }, ...(allVehicles as TmsVehicle[]).map(v => ({ value: v.id, label: v.license_plate }))]}
                    />
                  ) : (
                    <Input value={empCode} onChange={e => setEmpCode(e.target.value)} placeholder="NV001" />
                  )}
                  {lockDriverPlate && (
                    <p className="text-[10px] text-slate-400">Đổi qua Cài đặt TMS</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Tên đăng nhập</Label>
                  <Input type="text" value={email} onChange={e => setEmail(e.target.value)}
                    placeholder="Email hoặc tên bất kỳ"
                    disabled={lockIdentity} className={lockIdentity ? 'bg-slate-50 cursor-not-allowed' : ''} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">SĐT</Label>
                  <Input value={phone} onChange={e => setPhone(normalizePhone(e.target.value))} inputMode="numeric" placeholder="09xxxxxxxx" />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-3 bg-slate-50">
                <div className="space-y-1">
                  <Label className="text-xs">
                    Loại hàng được phép{scope === 'ASSIGNED' && <span className="text-red-500"> *</span>}
                  </Label>
                  {noCategoryPicked && (
                    <p className="text-[11px] text-red-600">
                      Phải chọn ít nhất 1 loại — bỏ tick hết là tài khoản đọc được MỌI loại hàng.
                    </p>
                  )}
                  <div className="flex gap-2 flex-wrap">
                    {categoryOptions.map(cat => (
                      <button key={cat} type="button" onClick={() => toggleCategory(cat)}
                        className={`px-3 py-1 rounded-full text-xs font-medium border transition-all
                          ${categories.includes(cat)
                            ? whTypeBadgeCls(cat, whTypeMeta) + ' border-transparent'
                            : 'bg-white text-slate-400 border-slate-200 hover:border-slate-300'}`}>
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">Phạm vi kho</Label>
                  <SingleSelect
                    value={scope}
                    onChange={v => setScope(v as 'NATIONAL'|'ASSIGNED')}
                    searchable={false}
                    options={[
                      { value: 'NATIONAL', label: 'Toàn quốc (tất cả kho)' },
                      { value: 'ASSIGNED', label: 'Kho được chỉ định' },
                    ]}
                  />
                </div>

                {scope === 'ASSIGNED' && (
                  <div className="space-y-1">
                    <Label className="text-xs">Kho được phép <span className="text-red-500">*</span></Label>
                    <WarehouseMultiSelect
                      warehouses={warehouses as { id: string; code: string; name: string }[]}
                      selected={warehouseIds}
                      onChange={setWarehouseIds}
                      dropUp
                      showTags
                    />
                    {noWarehousePicked && (
                      <p className="text-[11px] text-red-600">
                        Phải chọn ít nhất 1 kho — để trống thì tài khoản vừa không thao tác được, vừa đọc được dữ liệu của mọi kho.
                      </p>
                    )}
                  </div>
                )}
              </div>

              {isEdit && jobTitleId && (
                <div className="border-t border-slate-200 pt-3">
                  <EmployeeSkillSection employeeId={emp.id} />
                </div>
              )}

              {isEdit && (
                <div className="flex items-center gap-2">
                  <input id="is-active" type="checkbox" checked={isActive}
                    onChange={e => setIsActive(e.target.checked)}
                    className="h-4 w-4 rounded accent-blue-600" />
                  <Label htmlFor="is-active" className="text-sm cursor-pointer">Tài khoản đang hoạt động</Label>
                </div>
              )}
            </>
          )}
        </div>
    </FormSheet>
  )
}

// ─── Department form dialog ───────────────────────────────────────────────────

function DepartmentFormDialog({ dept, open, onClose }: { dept: Department | null; open: boolean; onClose: () => void }) {
  const isEdit = !!dept
  const [name, setName] = useState(dept?.name ?? '')
  const [code, setCode] = useState(dept?.code ?? '')
  const [isActive, setIsActive] = useState(dept?.is_active ?? true)
  const [isCarrier, setIsCarrier] = useState(dept?.is_carrier ?? false)

  const { mutate: create, isPending: creating, error: createErr } = useCreateDepartment()
  const { mutate: update, isPending: updating, error: updateErr } = useUpdateDepartment()
  const isPending = creating || updating

  const apiError = ((createErr ?? updateErr) as AxiosError<{ error: { message: string } }>)
    ?.response?.data?.error?.message

  function handleSubmit() {
    if (isEdit) {
      update({ id: dept.id, name, code, is_active: isActive, is_carrier: isCarrier }, { onSuccess: onClose })
    } else {
      create({ name, code, is_carrier: isCarrier }, { onSuccess: onClose })
    }
  }

  return (
    <FormSheet
      open={open} onClose={onClose}
      title={isEdit ? 'Sửa phòng ban' : 'Thêm phòng ban'}
      footer={<>
        <Button variant="outline" onClick={onClose}>Hủy</Button>
        <Button onClick={handleSubmit} disabled={isPending || !name || !code}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
        </Button>
      </>}
    >
        <div className="space-y-3">
          {apiError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{apiError}</div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Tên phòng ban *</Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Kho, Bảo vệ, QA…" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Mã *</Label>
            <Input value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="KHO, BV, QA…" />
          </div>
          {/* Cờ vai trò — app đọc cờ này thay vì so tên phòng ban (đổi tên không làm hỏng luồng) */}
          <div className="flex items-start gap-2">
            <input id="dept-carrier" type="checkbox" checked={isCarrier}
              onChange={e => setIsCarrier(e.target.checked)}
              className="h-4 w-4 rounded accent-blue-600 mt-0.5" />
            <Label htmlFor="dept-carrier" className="text-sm cursor-pointer leading-snug">
              Là đơn vị vận tải (nhà xe)
              <span className="block text-[11px] font-normal text-slate-500">Tài khoản thuộc phòng ban này đi luồng nhà xe: gán xe cho tài xế, xem lịch xe của mình.</span>
            </Label>
          </div>
          {isEdit && (
            <div className="flex items-center gap-2">
              <input id="dept-active" type="checkbox" checked={isActive}
                onChange={e => setIsActive(e.target.checked)}
                className="h-4 w-4 rounded accent-blue-600" />
              <Label htmlFor="dept-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
            </div>
          )}
        </div>
    </FormSheet>
  )
}

// ─── Job title form dialog ────────────────────────────────────────────────────

// Tìm không dấu trong trình phân quyền ("xuat excel" khớp "Xuất Excel")
const normVn = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
type PermModDef = { page: string; tab?: string; actions: Record<string, string> }

function JobTitleFormDialog({ jt, open, onClose }: { jt: JobTitle | null; open: boolean; onClose: () => void }) {
  const isEdit = !!jt
  const me = useAuthStore(s => s.user)
  const fullEdit = isAdmin(me)            // chỉ Admin sửa tên/phòng ban/phân quyền
  const skillOnly = isEdit && !fullEdit          // non-admin: chỉ Danh mục Vị trí/Skill (chức danh cấp dưới)
  const { data: departments = [] } = useDepartments()

  const [name,       setName]       = useState(jt?.name          ?? '')
  const [deptId,     setDeptId]     = useState(jt?.department_id ?? '')
  const [isActive,   setIsActive]   = useState(jt?.is_active     ?? true)
  const [isDriver,   setIsDriver]   = useState(jt?.is_driver     ?? false)
  const [isForklift, setIsForklift] = useState(jt?.is_forklift_driver ?? false)
  const [landing,    setLanding]    = useState<string>(jt?.landing_page ?? '')   // '' = Tổng quan
  const [modulePerms, setModulePerms] = useState<ModulePermissions>(jt?.module_permissions ?? {})

  // Ô tìm trang/tab/action trong bảng phân quyền (user 19/08 "đang kéo nhiều quá"):
  // khớp TÊN TRANG → giữ nguyên cả trang; khớp tab/module → giữ nguyên tab; khớp nhãn
  // action → chỉ hiện action đó. Không dấu vẫn khớp (normVn).
  const [permSearch, setPermSearch] = useState('')
  const permPages = useMemo(() => {
    const q = normVn(permSearch.trim())
    const out: { page: string; mods: [ModuleKey, PermModDef][] }[] = []
    for (const { page, modules } of PERMISSION_PAGES) {
      const pageHit = !q || normVn(page).includes(q)
      const mods: [ModuleKey, PermModDef][] = []
      for (const k of modules) {
        const d = MODULES[k] as PermModDef
        if (pageHit || normVn(`${k} ${d.tab ?? ''}`).includes(q)) { mods.push([k, d]); continue }
        const acts = Object.fromEntries(Object.entries(d.actions).filter(([ak, al]) => normVn(`${ak} ${al}`).includes(q)))
        if (Object.keys(acts).length > 0) mods.push([k, { ...d, actions: acts }])
      }
      if (mods.length > 0) out.push({ page, mods })
    }
    return out
  }, [permSearch])

  const { mutate: create, isPending: creating, error: createErr } = useCreateJobTitle()
  const { mutate: update, isPending: updating, error: updateErr } = useUpdateJobTitle()
  const isPending = creating || updating

  const apiError = ((createErr ?? updateErr) as AxiosError<{ error: { message: string } }>)
    ?.response?.data?.error?.message

  function toggleAction(mod: ModuleKey, action: string) {
    setModulePerms(prev => {
      const current = (prev[mod] ?? []) as string[]
      const next = current.includes(action)
        ? current.filter(a => a !== action)
        : [...current, action]
      if (next.length === 0) {
        const { [mod]: _, ...rest } = prev
        return rest
      }
      return { ...prev, [mod]: next }
    })
  }

  function handleSubmit() {
    const cleanPerms = Object.fromEntries(
      Object.entries(modulePerms).filter((e): e is [string, string[]] => e[1] !== undefined)
    )
    const payload = { name, department_id: deptId, module_permissions: cleanPerms, is_driver: isDriver, is_forklift_driver: isForklift, landing_page: landing || null }
    if (isEdit) {
      update({ id: jt.id, ...payload, is_active: isActive }, { onSuccess: onClose })
    } else {
      create(payload, { onSuccess: onClose })
    }
  }

  // Non-admin: chỉ cho sửa Danh mục Vị trí/Skill (BE đã chặn chỉ chức danh cấp dưới)
  if (skillOnly && jt) {
    return (
      <FormSheet
        open={open} onClose={onClose}
        title={`Vị trí / Skill — ${jt.name}`}
        footer={<Button variant="outline" onClick={onClose}>Đóng</Button>}
      >
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <p className="font-medium text-slate-800">{jt.name}</p>
              <p className="text-xs text-slate-500">{jt.department?.name ?? '—'}</p>
            </div>
            <JobTitleSkillSection jobTitleId={jt.id} />
            <p className="text-[11px] text-slate-400">Chỉ Admin mới sửa tên/phòng ban/phân quyền. Bạn chỉ chỉnh Danh mục Vị trí/Skill của chức danh cấp dưới.</p>
          </div>
      </FormSheet>
    )
  }

  return (
    <FormSheet
      open={open} onClose={onClose}
      title={isEdit ? 'Sửa chức danh' : 'Thêm chức danh'}
      footer={<>
        <Button variant="outline" onClick={onClose}>Hủy</Button>
        <Button onClick={handleSubmit} disabled={isPending || !name || !deptId}>
          {isPending ? 'Đang lưu…' : isEdit ? 'Lưu' : 'Tạo'}
        </Button>
      </>}
    >
        <div className="space-y-4">
          {apiError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{apiError}</div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Tên chức danh *</Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Thủ kho, Lái xe nâng…" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Phòng ban *</Label>
            <SingleSelect
              value={deptId || '__none__'}
              onChange={v => setDeptId(v === '__none__' ? '' : v)}
              placeholder="Chọn phòng ban"
              searchPlaceholder="Tìm phòng ban…"
              options={[{ value: '__none__', label: '— Chọn phòng ban —' }, ...departments.map(d => ({ value: d.id, label: d.name }))]}
            />
            {isEdit && deptId && deptId !== jt?.department_id && (
              <p className="text-[11px] text-amber-700" data-testid="jt-dept-move-hint">
                Nhân viên đang mang chức danh này ở phòng ban {jt?.department?.name ?? 'cũ'} sẽ chuyển sang phòng ban mới khi Lưu.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-600 flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5" /> Phân quyền module
            </p>
            {/* Ô TÌM trang/tab/action (user 19/08 "đang kéo nhiều quá") — không dấu vẫn khớp */}
            <Input value={permSearch} onChange={e => setPermSearch(e.target.value)}
              placeholder="Tìm trang / tab / action… (vd: dashboard, thông báo, xuất excel)" className="h-8 text-xs" />
            <div className="space-y-3 max-h-[400px] overflow-y-auto">
              {permPages.length === 0 && (
                <p className="text-xs text-slate-400 text-center py-4">Không có quyền nào khớp "{permSearch}"</p>
              )}
              {permPages.map(({ page, mods }) => {
                const multi = mods.length > 1                                            // trang nhiều tab
                const pageHasAny = mods.some(([k]) => (modulePerms[k]?.length ?? 0) > 0)
                const isAll = mods.every(([k, d]) => Object.keys(d.actions).every(a => (modulePerms[k] ?? []).includes(a)))
                return (
                  <div key={page} className={`rounded-lg border p-3 ${pageHasAny ? 'border-blue-200 bg-blue-50/50' : 'border-slate-200'}`}>
                    <div className="flex items-center justify-between mb-2">
                      <p className={`text-xs font-semibold ${pageHasAny ? 'text-blue-700' : 'text-slate-500'}`}>
                        {page}
                      </p>
                      <button
                        type="button"
                        onClick={() => setModulePerms(prev => {
                          // Khi đang TÌM, d.actions chỉ là phần đang hiện → gán/gỡ đúng phần đó,
                          // KHÔNG đè nguyên module (đè = gỡ nhầm cả action đang bị ẩn bởi từ khóa)
                          const next = { ...prev }
                          for (const [k, d] of mods) {
                            const vis = Object.keys(d.actions)
                            const cur = (prev[k] ?? []) as string[]
                            const merged = isAll ? cur.filter(a => !vis.includes(a)) : Array.from(new Set([...cur, ...vis]))
                            next[k] = merged.length ? merged : undefined
                          }
                          return next
                        })}
                        className={`text-[10px] px-2 py-0.5 rounded font-medium transition-colors ${
                          isAll
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                        }`}
                      >
                        Tất cả
                      </button>
                    </div>
                    <div className={multi ? 'space-y-2' : ''}>
                      {mods.map(([modKey, modDef]) => {
                        const grantedActions = (modulePerms[modKey] ?? []) as string[]
                        const tab = (modDef as { tab?: string }).tab
                        const tabActions = Object.keys(modDef.actions)
                        const tabAll = tabActions.every(a => grantedActions.includes(a))
                        const actionsGrid = (
                          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                            {(Object.entries(modDef.actions) as [string, string][]).map(([actionKey, actionLabel]) => {
                              const checked = grantedActions.includes(actionKey)
                              return (
                                <label key={actionKey} className="flex items-center gap-1.5 cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleAction(modKey, actionKey)}
                                    className="h-3.5 w-3.5 rounded accent-blue-600"
                                  />
                                  <span className={`text-xs ${checked ? 'text-slate-700 font-medium' : 'text-slate-400'}`}>
                                    {actionLabel}
                                  </span>
                                </label>
                              )
                            })}
                          </div>
                        )
                        // Trang đơn (1 module): hiện thẳng lưới action.
                        if (!multi) return <div key={modKey}>{actionsGrid}</div>
                        // Trang nhiều tab: mỗi tab = card riêng có băng tiêu đề (accent sky) để tách bạch.
                        return (
                          <div key={modKey} className="rounded-md border border-slate-200 bg-white overflow-hidden">
                            <div className="flex items-center justify-between border-l-[3px] border-sky-500 bg-slate-100 px-2 py-1">
                              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">{tab}</span>
                              <button
                                type="button"
                                onClick={() => setModulePerms(prev => {
                                  // tabActions = phần ĐANG HIỆN (khi tìm) — merge/trừ thay vì đè module
                                  const cur = (prev[modKey] ?? []) as string[]
                                  const merged = tabAll ? cur.filter(a => !tabActions.includes(a)) : Array.from(new Set([...cur, ...tabActions]))
                                  return { ...prev, [modKey]: merged.length ? merged : undefined }
                                })}
                                className={`text-[10px] px-1.5 py-0.5 rounded font-medium transition-colors ${
                                  tabAll ? 'bg-sky-600 text-white hover:bg-sky-700' : 'bg-white text-slate-400 border border-slate-200 hover:bg-slate-50'
                                }`}
                              >
                                Tất cả
                              </button>
                            </div>
                            <div className="px-2.5 py-2">{actionsGrid}</div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {isEdit && (
            <div className="border-t border-slate-200 pt-3">
              <JobTitleSkillSection jobTitleId={jt.id} />
            </div>
          )}

          {/* Cờ vai trò — thay việc so tên 'Lái xe'; đổi tên chức danh không làm mất luồng tài xế */}
          <div className="flex items-start gap-2">
            <input id="jt-driver" type="checkbox" checked={isDriver}
              onChange={e => setIsDriver(e.target.checked)}
              className="h-4 w-4 rounded accent-blue-600 mt-0.5" />
            <Label htmlFor="jt-driver" className="text-sm cursor-pointer leading-snug">
              Là chức danh tài xế
              <span className="block text-[11px] font-normal text-slate-500">Tài khoản mang chức danh này được gán xe và mở màn hình tài xế (chỉ có tác dụng khi phòng ban là đơn vị vận tải).</span>
            </Label>
          </div>
          {/* Cờ lái xe nâng (18/09) — thay việc so tên chức danh chứa "lái xe nâng". Cờ này quyết định
              CẢ ô chọn lúc Bắt đầu chuyến LẪN cửa gác của máy chủ, nên bỏ tick là người đó không nhận
              được việc xe nâng nữa. */}
          <div className="flex items-start gap-2">
            <input id="jt-forklift" type="checkbox" checked={isForklift}
              onChange={e => setIsForklift(e.target.checked)}
              className="h-4 w-4 rounded accent-blue-600 mt-0.5" />
            <Label htmlFor="jt-forklift" className="text-sm cursor-pointer leading-snug">
              Là chức danh lái xe nâng
              <span className="block text-[11px] font-normal text-slate-500">Chỉ người mang chức danh có tick này mới chọn được vào ô “Lái xe nâng” lúc Bắt đầu chuyến, và mới nhận việc ở bảng “Cần đưa ra”.</span>
            </Label>
          </div>
          {/* Trang mở đầu theo chức danh (12/09): lái xe nâng đăng nhập là thấy việc của mình, không đi
              qua Dashboard KPI toàn công ty rồi mới lần vào menu. Chỉ có tác dụng khi có quyền vào trang đó. */}
          <div className="space-y-1">
            <Label className="text-xs">Trang mở đầu sau đăng nhập</Label>
            <SingleSelect
              value={landing || '__default__'}
              onChange={v => setLanding(v === '__default__' ? '' : v)}
              options={[{ value: '__default__', label: LANDING_DEFAULT_LABEL }, ...LANDING_PAGES.map(l => ({ value: l.to, label: l.label }))]}
            />
            <p className="text-[11px] text-slate-500">Chỉ áp khi chức danh có quyền vào trang đó; không thì vẫn mở Tổng quan.</p>
          </div>
          {isEdit && (
            <div className="flex items-center gap-2">
              <input id="jt-active" type="checkbox" checked={isActive}
                onChange={e => setIsActive(e.target.checked)}
                className="h-4 w-4 rounded accent-blue-600" />
              <Label htmlFor="jt-active" className="text-sm cursor-pointer">Đang hoạt động</Label>
            </div>
          )}
        </div>
    </FormSheet>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function UserManagement() {
  const user = useAuthStore(s => s.user)
  const whTypeMeta = useWhTypeMetaMap()
  const perms = user?.module_permissions as ModulePermissions | null ?? null
  const canCreateEmp = can(perms, 'user_admin', 'create')
  const canEditEmp   = can(perms, 'user_admin', 'edit')
  const canSetPwd    = can(perms, 'user_admin', 'set_password')
  const canUnlock    = can(perms, 'user_admin', 'unlock')
  const canDeleteEmp = can(perms, 'user_admin', 'delete')
  const { mutate: unlockAccount, isPending: unlocking } = useUnlockAccount()
  // Khóa đăng nhập (gõ sai 10 lần/15') — chỉ tính khi locked_until còn ở tương lai
  const isLocked = (emp: EmployeeRecord) => !!emp.locked_until && new Date(emp.locked_until).getTime() > Date.now()
  const doUnlock = (emp: EmployeeRecord) => unlockAccount(emp.id, {
    onSuccess: () => toast({ title: 'Đã mở khóa đăng nhập', description: `${emp.name} có thể đăng nhập lại ngay.`, variant: 'success' }),
    onError: (err) => toast({ title: 'Không mở khóa được', description: (err as AxiosError<{ error: { message: string } }>)?.response?.data?.error?.message ?? String(err), variant: 'destructive' }),
  })
  // Cấu trúc phòng ban/chức danh & phân quyền: chỉ Admin. Danh mục Vị trí/Skill: Admin hoặc người có
  // work_skill.manage cho chức danh CẤP DƯỚI mình (theo sơ đồ chức danh).
  const isAdminUser    = isAdmin(user)
  // "Quản lý skill" = có bất kỳ quyền ghi danh mục Vị trí/Skill (create/edit/delete)
  const canManageSkill = can(perms, 'work_skill', 'create') || can(perms, 'work_skill', 'edit') || can(perms, 'work_skill', 'delete')
  const { data: allJts = [] } = useJobTitles()
  const { data: allWarehouses = [] } = useWarehouses()   // ô chọn Kho lấy từ danh mục gốc
  const subordinateJtIds = (() => {
    const set = new Set<string>()
    const myJt = user?.job_title_id
    if (!myJt) return set
    const childrenOf = new Map<string, string[]>()
    for (const j of allJts) if (j.parent_id) { const a = childrenOf.get(j.parent_id) ?? []; a.push(j.id); childrenOf.set(j.parent_id, a) }
    const stack = [...(childrenOf.get(myJt) ?? [])]
    while (stack.length) { const c = stack.pop() as string; if (!set.has(c)) { set.add(c); for (const k of childrenOf.get(c) ?? []) stack.push(k) } }
    return set
  })()
  const canEditJt = (jtId: string) => isAdminUser || (canManageSkill && subordinateJtIds.has(jtId))

  const ua = useWmsFilterStore(s => s.userAdmin)
  const setUserAdmin = useWmsFilterStore(s => s.setUserAdmin)
  const { search, deptId: filterDept, jtId: filterJt, warehouseId: filterWh, status: statusFilter, jtDept: filterDeptJt } = ua
  const setSearch       = (v: string) => setUserAdmin({ search: v, page: 1 })
  const setFilterDept   = (v: string) => setUserAdmin({ deptId: v })
  const setFilterJt     = (v: string) => setUserAdmin({ jtId: v })
  const setFilterWh     = (v: string) => setUserAdmin({ warehouseId: v })
  const setStatusFilter = (v: 'active' | 'hidden' | 'all') => setUserAdmin({ status: v })
  const setFilterDeptJt = (v: string) => setUserAdmin({ jtDept: v })
  const [dense, setDense] = useState(() => localStorage.getItem('user_admin_density') === '1')
  const toggleDense = () => setDense(d => { localStorage.setItem('user_admin_density', d ? '0' : '1'); return !d })
  // Cột tab Nhân viên: mỗi giá trị 1 cột (không xếp chồng 2 dòng) — gọn, không wrap
  const EMP_COL_DEFAULTS = [170, 110, 150, 110, 130, 140, 150, 180, 95, 90]
  const { widths: empColW, startResize: empStartResize, totalWidth: empTotalWidth } = useColumnResize('user_admin_col_widths', EMP_COL_DEFAULTS)
  const empViewSnapshot = { search, deptId: filterDept, jtId: filterJt, warehouseId: filterWh, status: statusFilter }
  const empSavedViews = useSavedViewsStore(s => s.views['user_admin'] ?? [])
  const empActiveViewId = empSavedViews.find(v => JSON.stringify(v.filters) === JSON.stringify(empViewSnapshot))?.id ?? null
  const [editingEmp,   setEditingEmp]   = useState<EmployeeRecord | null>(null)
  const [showEmpDlg,   setShowEmpDlg]   = useState(false)
  const [pwdEmp,       setPwdEmp]       = useState<EmployeeRecord | null>(null)
  const [confirmDeleteEmp, setConfirmDeleteEmp] = useState<EmployeeRecord | null>(null)
  const { mutate: restore, isPending: restoring } = useRestoreEmployee()

  const [editingDept, setEditingDept] = useState<Department | null>(null)
  const [showDeptDlg, setShowDeptDlg] = useState(false)

  const [editingJt,  setEditingJt]  = useState<JobTitle | null>(null)
  const [showJtDlg,  setShowJtDlg]  = useState(false)

  const [selectedEmp,  setSelectedEmp]  = useState<EmployeeRecord | null>(null)
  const [selectedDept, setSelectedDept] = useState<Department | null>(null)
  const [selectedJt,   setSelectedJt]   = useState<JobTitle | null>(null)

  const { data: departments = [] } = useDepartments()
  const { data: jobTitles = [] }   = useJobTitles(filterDeptJt === '__all__' ? undefined : filterDeptJt)
  // Tab Chức danh: chỉ hiện chức danh được phép sửa (Admin: tất cả · non-admin: chỉ cấp dưới mình)
  const visibleJobTitles = jobTitles.filter(jt => canEditJt(jt.id))
  // Phân trang SERVER + MỌI bộ lọc xuống server. Đo thật 28/07: trả cả bảng thì 3.000 nhân sự
  // = 2.495KB/lần gọi, và lọc trên tập đã tải sau phân trang = lọc trong 1 trang (ra thiếu).
  const { data: empPage, isLoading, isError, error } = useEmployeesPaged({
    department_id:   filterDept === '__all__' ? undefined : filterDept,
    job_title_id:    filterJt   === '__all__' ? undefined : filterJt,
    warehouse_id:    filterWh   === '__all__' ? undefined : filterWh,
    search:          search || undefined,
    include_deleted: statusFilter !== 'active' ? true : undefined,
    status:          statusFilter,
    page:            ua.page,
    page_size:       ua.pageSize,
  })
  const employees   = empPage?.rows ?? []
  const empTotal    = empPage?.total ?? 0
  const empPages    = Math.max(1, Math.ceil(empTotal / ua.pageSize))
  // Ô chọn lấy từ DANH MỤC gốc (chức danh / kho), KHÔNG dẫn xuất từ trang đang xem — sau khi
  // phân trang thì tập đang tải chỉ còn 100 dòng, dẫn xuất ra là mất phần lớn lựa chọn.
  const jtOptions = allJts.map(j => ({ id: j.id, label: j.name }))
    .sort((a, b) => a.label.localeCompare(b.label))
  const whOptions = (allWarehouses as { id: string; name: string; code?: string }[])
    .map(w => ({ id: w.id, label: w.name, sub: w.code }))
    .sort((a, b) => a.label.localeCompare(b.label))

  // Filter danh sách nhân viên — FilterBar chuẩn (Kho · Phòng ban · Chức danh · Tình trạng)
  const empFilterDefs: FilterDef[] = [
    { key: 'warehouse', label: 'Kho', type: 'single', allLabel: 'Tất cả kho',
      value: filterWh === '__all__' ? '' : filterWh, onChange: v => { setFilterWh(v || '__all__'); setUserAdmin({ page: 1 }) },
      options: whOptions.map(o => ({ value: o.id, label: o.label })) },
    { key: 'dept', label: 'Phòng ban', type: 'single', allLabel: 'Tất cả phòng ban',
      value: filterDept === '__all__' ? '' : filterDept,
      onChange: v => { setFilterDept(v || '__all__'); setFilterJt('__all__'); setFilterWh('__all__'); setUserAdmin({ page: 1 }) },
      options: departments.map(d => ({ value: d.id, label: d.name })) },
    { key: 'jt', label: 'Chức danh', type: 'single', allLabel: 'Tất cả chức danh',
      value: filterJt === '__all__' ? '' : filterJt, onChange: v => { setFilterJt(v || '__all__'); setUserAdmin({ page: 1 }) },
      options: jtOptions.map(o => ({ value: o.id, label: o.label })) },
    { key: 'status', label: 'Tình trạng', type: 'single', allLabel: 'Đang hoạt động',
      value: statusFilter === 'active' ? '' : statusFilter,
      onChange: v => { setStatusFilter((v || 'active') as 'active' | 'hidden' | 'all'); setUserAdmin({ page: 1 }) },
      options: [{ value: 'hidden', label: 'Đang ẩn' }, { value: 'all', label: 'Toàn bộ' }] },
  ]

  // Filter tab Chức danh — FilterBar chuẩn (Phòng ban), state lưu store thay cho useState
  const jtFilterDefs: FilterDef[] = [
    { key: 'jtDept', label: 'Phòng ban', type: 'single', allLabel: 'Tất cả phòng ban',
      value: filterDeptJt === '__all__' ? '' : filterDeptJt, onChange: v => setFilterDeptJt(v || '__all__'),
      options: departments.map(d => ({ value: d.id, label: d.name })) },
  ]

  // ── Tab Nhật ký quản trị (03/09) — ai đổi quyền / kho / mật khẩu / API key / cờ hệ thống ──
  const canAudit = can(perms, 'user_admin', 'audit_log')
  const AUDIT_PAGE_SIZE = ua.auditPageSize || 50
  const { data: auditPage, isLoading: auditLoading, isError: auditError } = useAdminAudit(
    { page: ua.auditPage, page_size: AUDIT_PAGE_SIZE, action: ua.auditAction, search: ua.auditSearch, from: ua.auditFrom, to: ua.auditTo }, canAudit)
  const auditFilterDefs: FilterDef[] = [
    { key: 'auditAction', label: 'Hành động', type: 'single', allLabel: 'Mọi hành động',
      value: ua.auditAction, onChange: v => setUserAdmin({ auditAction: v, auditPage: 1 }),
      options: (auditPage?.actions ?? Object.keys(AUDIT_ACTION_LABEL)).map(a => ({ value: a, label: AUDIT_ACTION_LABEL[a] ?? a })) },
    { key: 'auditRange', label: 'Khoảng ngày', type: 'daterange', from: ua.auditFrom, to: ua.auditTo,
      onChange: (from, to) => setUserAdmin({ auditFrom: from, auditTo: to, auditPage: 1 }) },
  ]
  const auditTotal = auditPage?.total ?? 0
  const auditPages = Math.max(1, Math.ceil(auditTotal / AUDIT_PAGE_SIZE))

  // Dải tab đã lọc theo quyền (Nhật ký cần user_admin.audit_log) — key khớp PAGE_TABS['/masterdata/users']
  const [tab, setTab] = useState('employees')
  const permTabs = useMemo(() => [
    { key: 'employees',   label: 'Nhân viên', icon: User2 },
    { key: 'departments', label: 'Phòng ban', icon: Building2 },
    { key: 'job-titles',  label: 'Chức danh', icon: Briefcase },
    ...(canAudit ? [{ key: 'audit', label: 'Nhật ký', icon: History }] : []),
  ], [canAudit])
  // Lớp thứ hai sau quyền: superadmin ẩn tab khỏi điện thoại (cờ mobile_surface, 21/09)
  const tabs = useMobileTabs('/masterdata/users', permTabs, tab, setTab)

  return (
    // Full-width như các module chuẩn (bỏ max-w-7xl mx-auto — user 19/08 "fit màn hình")
    <div className="flex flex-col h-full p-2 sm:p-3 gap-1.5 w-full">
      <Tabs value={tab} onValueChange={setTab} className="flex flex-col flex-1 min-h-0">
        {/* Tiêu đề + tab trên CÙNG 1 hàng để tối ưu chiều cao, dành đất cho bảng */}
        <div className="shrink-0 flex items-center gap-3 mb-1.5">
          <h1 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5 shrink-0">
            <User2 className="h-4 w-4 text-slate-500" />
            <span className="hidden md:inline">Quản lý nhân sự &amp; phân quyền</span>
          </h1>
          {/* 23/10 (đo 360 / 390: dải 4 tab rộng 447 px ⇒ CẢ TRANG trượt ngang 93–123 px): co + cuộn có mép mờ như mọi dải tab */}
          <TabsList className="min-w-0 max-w-full overflow-x-auto">
            {tabs.map(t => (
              <TabsTrigger key={t.key} value={t.key} className="gap-1.5">
                <t.icon className="h-3.5 w-3.5" /> {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {/* ── Tab: Nhân viên ── */}
        <TabsContent value="employees" className="flex-1 min-h-0 data-[state=active]:flex flex-col space-y-2">
          <div className="shrink-0 flex gap-2 flex-wrap items-center">
            <SearchInput value={search} onChange={setSearch} placeholder="Tìm tên, mã, đăng nhập…" className="flex-1 min-w-[200px]" />
            <FilterSheetButton defs={empFilterDefs} className="sm:hidden" />
            {/* Mobile: SavedViews + action GOM 1 hàng (PDA); desktop sm:contents → như cũ */}
            <div className="flex items-center gap-1.5 flex-wrap w-full min-w-0 sm:contents">
            <SavedViews module="user_admin" currentFilters={empViewSnapshot} activeId={empActiveViewId}
              onApply={(fl) => setUserAdmin(fl as Partial<typeof ua>)} />
            <button type="button" onClick={toggleDense}
              className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-50 shrink-0"
              title={dense ? 'Đang: dày · bấm để thoáng' : 'Đang: thoáng · bấm để dày'}>
              {dense ? <AlignJustify className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
            </button>
            <ActionCluster className="shrink-0" mobileInline items={[
              ...(canCreateEmp ? [{
                key: 'create', icon: Plus, label: 'Thêm nhân viên', tip: 'Tạo tài khoản nhân viên mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingEmp(null); setShowEmpDlg(true) },
              } satisfies ActionItem] : []),
            ]} />
            </div>
          </div>
          <FilterBar defs={empFilterDefs} className="shrink-0 hidden sm:flex" />

          {/* 3 ô đếm trên TOÀN BỘ bộ lọc (BE trả) — đếm ở FE là đếm trang đang xem */}
          <SummaryBand compact className="shrink-0 rounded-lg" tiles={[
            { label: 'Đang hoạt động', value: empPage?.active ?? 0, accent: true },
            { label: 'Tạm dừng', value: empPage?.paused ?? 0 },
            { label: 'Đã ẩn', value: empPage?.hidden ?? 0 },
          ]} />

          {isError && (
            <div className="shrink-0 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              Lỗi tải dữ liệu: {(error as { message?: string })?.message ?? 'Không kết nối được backend'}
            </div>
          )}

          <div className="flex gap-3 items-stretch flex-1 min-h-0">
            <Card className="flex-1 min-w-0 flex flex-col">
              {isLoading ? (
                <div className="p-8 text-center text-sm text-slate-400">Đang tải…</div>
              ) : employees.length === 0 ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <User2 className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Chưa có nhân viên nào</p>
                  {canCreateEmp && (
                    <Button size="sm" variant="outline" onClick={() => { setEditingEmp(null); setShowEmpDlg(true) }}>
                      <Plus className="h-4 w-4 mr-1" /> Thêm nhân viên đầu tiên
                    </Button>
                  )}
                </div>
              ) : (
                <div className="overflow-auto flex-1 min-h-0">
                  <Table className={`table-fixed [&_td]:overflow-hidden [&_th]:overflow-hidden [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap [&_td]:text-[10px] [&_td]:border-r [&_td]:border-slate-100 [&_th]:border-r [&_th]:border-slate-200 ${dense ? '[&_td]:!py-1' : '[&_td]:!py-2'}`} style={{ width: empTotalWidth, minWidth: '100%' }}>
                    <colgroup>{empColW.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
                    <TableHeader>
                      <TableRow>
                        {['Họ tên', 'Mã NV', 'Đăng nhập', 'SĐT', 'Phòng ban', 'Chức danh', 'Loại hàng', 'Kho', 'Trạng thái', ''].map((lbl, i) => (
                          <TableHead key={i} className={`px-2 py-1.5 text-[10px] font-medium text-slate-500 ${i === 0 ? 'sticky left-0 z-20 bg-slate-50' : ''}`}>
                            {lbl}
                            {i < 9 && (
                              <span onPointerDown={e => empStartResize(i, e)} onClick={e => e.stopPropagation()}
                                className="absolute top-0 right-0 z-30 h-full w-1.5 cursor-col-resize touch-none hover:bg-sky-400/70" title="Kéo để chỉnh độ rộng cột" />
                            )}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {employees.map(emp => {
                        const isDeleted = !!emp.deleted_at
                        const cats = emp.allowed_categories ?? []
                        const whList = emp.warehouse_access ?? []
                        return (
                        <TableRow key={emp.id}
                          className={`cursor-pointer ${isDeleted ? 'opacity-50 bg-slate-50' : ''} ${selectedEmp?.id === emp.id ? 'bg-slate-100' : isDeleted ? '' : 'hover:bg-slate-50'}`}
                          onClick={() => setSelectedEmp(prev => prev?.id === emp.id ? null : emp)}>
                          <TableCell className={`px-2 sticky left-0 z-10 ${selectedEmp?.id === emp.id ? 'bg-slate-100' : isDeleted ? 'bg-slate-50' : 'bg-white'}`}>
                            <span className={`font-medium block truncate ${isDeleted ? 'line-through text-slate-400' : 'text-slate-800'}`} title={emp.name}>{emp.name}</span>
                          </TableCell>
                          <TableCell className="px-2 font-mono font-semibold text-slate-600 truncate" title={emp.employee_code}>{emp.employee_code}</TableCell>
                          <TableCell className="px-2 text-slate-600 truncate" title={emp.email ?? '—'}>{emp.email ?? <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2 text-slate-600 truncate" title={emp.phone ?? '—'}>{emp.phone ?? <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2 text-slate-700 truncate" title={emp.dept?.name ?? '—'}>{emp.dept?.name ?? <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2 text-slate-600 truncate" title={emp.job_title?.name ?? '—'}>{emp.job_title?.name ?? <span className="text-slate-300">—</span>}</TableCell>
                          <TableCell className="px-2" title={cats.join(', ')}>
                            <div className="flex gap-1 overflow-hidden">
                              {cats.length === 0 ? <span className="text-slate-300">—</span> : cats.map(cat => (
                                <span key={cat} className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium
                                  ${whTypeBadgeCls(cat, whTypeMeta)}`}>{cat}</span>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell className="px-2"
                            title={emp.warehouse_scope === 'NATIONAL' ? 'Toàn quốc' : whList.map(wa => wa.warehouse?.name ?? wa.warehouse_id).join(', ')}>
                            {emp.warehouse_scope === 'NATIONAL' ? (
                              <span className="text-blue-600 font-medium">Toàn quốc</span>
                            ) : whList.length === 0 ? (
                              <span className="text-amber-600">Chưa gán kho</span>
                            ) : (
                              <div className="flex gap-1 overflow-hidden">
                                {whList.map(wa => (
                                  <span key={wa.warehouse_id} className="shrink-0 text-slate-600 bg-slate-100 rounded px-1.5 py-0.5">
                                    {wa.warehouse?.name ?? wa.warehouse_id}
                                  </span>
                                ))}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="px-2">
                            {isDeleted ? (
                              <Badge variant="secondary" className="text-[10px] text-amber-700 bg-amber-50">Đã ẩn</Badge>
                            ) : isLocked(emp) ? (
                              <StatusBadge tone="red" title={`Khóa đăng nhập do gõ sai mật khẩu nhiều lần — tự mở lúc ${formatDateTime(emp.locked_until as string)}`}>
                                Khóa tới {formatDateTime(emp.locked_until as string).slice(-5)}
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone={emp.is_active ? 'green' : 'slate'}>
                                {emp.is_active ? 'Hoạt động' : 'Tạm dừng'}
                              </StatusBadge>
                            )}
                          </TableCell>
                          <TableCell className="px-2 py-2">
                            {isDeleted ? (
                              canDeleteEmp && (
                                <button title="Khôi phục"
                                  disabled={restoring}
                                  className="text-slate-400 hover:text-green-600 transition-colors p-1 disabled:opacity-50"
                                  onClick={e => { e.stopPropagation(); restore(emp.id) }}>
                                  <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                              )
                            ) : (
                              <div className="flex items-center gap-1">
                                {canUnlock && isLocked(emp) && (
                                  <button title="Mở khóa đăng nhập"
                                    disabled={unlocking}
                                    className="text-red-500 hover:text-green-600 transition-colors p-1 disabled:opacity-50"
                                    onClick={e => { e.stopPropagation(); doUnlock(emp) }}>
                                    <Unlock className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {canSetPwd && (
                                  <button title="Đặt mật khẩu"
                                    className="text-slate-400 hover:text-amber-500 transition-colors p-1"
                                    onClick={e => { e.stopPropagation(); setPwdEmp(emp) }}>
                                    <KeyRound className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {canEditEmp && (
                                  <button title="Sửa thông tin"
                                    className="text-slate-400 hover:text-blue-500 transition-colors p-1"
                                    onClick={e => { e.stopPropagation(); setEditingEmp(emp); setShowEmpDlg(true) }}>
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {canDeleteEmp && emp.id !== user?.id && (
                                  <button title="Xóa nhân viên"
                                    className="text-slate-400 hover:text-red-500 transition-colors p-1"
                                    onClick={e => { e.stopPropagation(); setConfirmDeleteEmp(emp) }}>
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                  <PagerNav page={ua.page} totalPages={empPages} onPage={p => { setUserAdmin({ page: p }); setSelectedEmp(null) }} />
                </div>
              )}
              <ListFooter page={ua.page} pageSize={ua.pageSize} total={empTotal} unit="nhân viên"
                onPageSize={n => setUserAdmin({ pageSize: n, page: 1 })} />
            </Card>
            {selectedEmp && (
              <Card className="w-56 shrink-0 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{selectedEmp.name}</span>
                  <button onClick={() => setSelectedEmp(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                {/* Thao tác nhanh — khỏi phải kéo ngang bảng để thấy cột action */}
                {(selectedEmp.deleted_at
                  ? canDeleteEmp
                  : (canSetPwd || canEditEmp || (canUnlock && isLocked(selectedEmp)) || (canDeleteEmp && selectedEmp.id !== user?.id))) && (
                  <div className="border-b pb-2">
                    <ActionCluster className="justify-start" items={selectedEmp.deleted_at
                      ? (canDeleteEmp ? [{
                          key: 'restore', icon: RotateCcw, label: 'Khôi phục', tip: 'Khôi phục nhân viên đã ẩn về danh sách',
                          primary: true, busy: restoring,
                          className: 'border-green-300 text-green-700 hover:bg-green-50',
                          onClick: () => restore(selectedEmp.id),
                        } satisfies ActionItem] : [])
                      : [
                          ...(canEditEmp ? [{
                            key: 'edit', icon: Pencil, label: 'Sửa', tip: 'Sửa thông tin nhân viên',
                            primary: true, variant: 'default',
                            onClick: () => { setEditingEmp(selectedEmp); setShowEmpDlg(true) },
                          } satisfies ActionItem] : []),
                          ...(canUnlock && isLocked(selectedEmp) ? [{
                            key: 'unlock', icon: Unlock, label: 'Mở khóa', tip: 'Mở khóa đăng nhập (đang khóa do gõ sai mật khẩu nhiều lần)',
                            primary: true, busy: unlocking, className: 'border-green-300 text-green-700 hover:bg-green-50',
                            onClick: () => doUnlock(selectedEmp),
                          } satisfies ActionItem] : []),
                          ...(canSetPwd ? [{
                            key: 'password', icon: KeyRound, label: 'Mật khẩu', tip: 'Đặt mật khẩu đăng nhập mới',
                            onClick: () => setPwdEmp(selectedEmp),
                          } satisfies ActionItem] : []),
                          ...(canDeleteEmp && selectedEmp.id !== user?.id ? [{
                            key: 'delete', icon: Trash2, label: 'Xóa', tip: 'Xóa nhân viên (không hoàn tác được)',
                            danger: true, className: 'border-red-200 text-red-600 hover:bg-red-50',
                            onClick: () => setConfirmDeleteEmp(selectedEmp),
                          } satisfies ActionItem] : []),
                        ]
                    } />
                  </div>
                )}
                <div><span className="text-slate-400">Mã NV:</span> <span className="font-mono font-medium">{selectedEmp.employee_code}</span></div>
                <div><span className="text-slate-400">Đăng nhập:</span> <span className="font-medium">{selectedEmp.email ?? '—'}</span></div>
                <div><span className="text-slate-400">SĐT:</span> <span className="font-medium">{selectedEmp.phone ?? '—'}</span></div>
                <div><span className="text-slate-400">Phòng ban:</span> <span className="font-medium">{selectedEmp.dept?.name ?? '—'}</span></div>
                <div><span className="text-slate-400">Chức danh:</span> <span className="font-medium">{selectedEmp.job_title?.name ?? '—'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{selectedEmp.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                {isLocked(selectedEmp) && (
                  <div className="text-red-600">Khóa đăng nhập tới {formatDateTime(selectedEmp.locked_until as string)} (gõ sai mật khẩu nhiều lần)</div>
                )}
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{selectedEmp.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{selectedEmp.created_at ? formatDateTime(selectedEmp.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{selectedEmp.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{selectedEmp.updated_at ? formatDateTime(selectedEmp.updated_at) : '—'}</span></div>
                </div>
              </Card>
            )}
          </div>
        </TabsContent>

        {/* ── Tab: Phòng ban ── */}
        <TabsContent value="departments" className="flex-1 min-h-0 data-[state=active]:flex flex-col space-y-2">
          <div className="shrink-0 flex items-center justify-between flex-wrap gap-1.5">
            <p className="text-xs text-slate-500">{departments.length} phòng ban</p>
            <ActionCluster className="shrink-0 justify-end" items={[
              ...(isAdminUser ? [{
                key: 'create', icon: Plus, label: 'Thêm phòng ban', tip: 'Tạo phòng ban mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingDept(null); setShowDeptDlg(true) },
              } satisfies ActionItem] : []),
            ]} />
          </div>
          <div className="flex gap-3 items-stretch flex-1 min-h-0">
            <Card className="flex-1 min-w-0 flex flex-col">
              {departments.length === 0 ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <Building2 className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Chưa có phòng ban nào</p>
                  {isAdminUser && (
                    <Button size="sm" variant="outline" onClick={() => { setEditingDept(null); setShowDeptDlg(true) }}>
                      <Plus className="h-4 w-4 mr-1" /> Thêm phòng ban đầu tiên
                    </Button>
                  )}
                </div>
              ) : (
                <div className="overflow-auto flex-1 min-h-0">
                  <Table className="[&_td]:whitespace-nowrap [&_th]:whitespace-nowrap [&_td]:text-[10px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Mã</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Tên phòng ban</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trạng thái</TableHead>
                        <TableHead className="px-2 py-1.5 w-12" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {departments.map(d => (
                        <TableRow key={d.id}
                          className={`cursor-pointer ${selectedDept?.id === d.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                          onClick={() => setSelectedDept(prev => prev?.id === d.id ? null : d)}>
                          <TableCell className="px-2 py-1.5 font-mono font-semibold text-slate-600">{d.code}</TableCell>
                          <TableCell className="px-2 py-1.5 font-medium text-slate-800 truncate" title={d.name}>{d.name}</TableCell>
                          <TableCell className="px-2 py-1.5">
                            <StatusBadge tone={d.is_active ? 'green' : 'slate'}>
                              {d.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="px-2 py-1.5">
                            {isAdminUser && (
                              <button title="Sửa" className="text-slate-400 hover:text-blue-500 transition-colors p-1"
                                onClick={e => { e.stopPropagation(); setEditingDept(d); setShowDeptDlg(true) }}>
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Card>
            {selectedDept && (
              <Card className="w-56 shrink-0 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{selectedDept.code} — {selectedDept.name}</span>
                  <button onClick={() => setSelectedDept(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{selectedDept.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{selectedDept.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{selectedDept.created_at ? formatDateTime(selectedDept.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{selectedDept.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{selectedDept.updated_at ? formatDateTime(selectedDept.updated_at) : '—'}</span></div>
                </div>
              </Card>
            )}
          </div>
        </TabsContent>

        {/* ── Tab: Chức danh ── */}
        <TabsContent value="job-titles" className="flex-1 min-h-0 data-[state=active]:flex flex-col space-y-2">
          <div className="shrink-0 flex gap-2 flex-wrap items-center">
            <FilterSheetButton defs={jtFilterDefs} className="sm:hidden" />
            <span className="text-xs text-slate-500 mr-auto">{visibleJobTitles.length} chức danh</span>
            {/* Mobile: cluster chia sẻ hàng với nút Lọc (PDA) — mobileInline */}
            <ActionCluster className="shrink-0 justify-end" mobileInline items={[
              ...(isAdminUser ? [{
                key: 'create', icon: Plus, label: 'Thêm chức danh', tip: 'Tạo chức danh mới',
                primary: true, variant: 'default',
                onClick: () => { setEditingJt(null); setShowJtDlg(true) },
              } satisfies ActionItem] : []),
            ]} />
          </div>
          <FilterBar defs={jtFilterDefs} className="shrink-0 hidden sm:flex" />
          <div className="flex gap-3 items-stretch flex-1 min-h-0">
            <Card className="flex-1 min-w-0 flex flex-col">
              {visibleJobTitles.length === 0 ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <Briefcase className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Chưa có chức danh nào</p>
                  {isAdminUser && (
                    <Button size="sm" variant="outline" onClick={() => { setEditingJt(null); setShowJtDlg(true) }}>
                      <Plus className="h-4 w-4 mr-1" /> Thêm chức danh đầu tiên
                    </Button>
                  )}
                </div>
              ) : (
                <div className="overflow-auto flex-1 min-h-0">
                  <Table className="[&_td]:whitespace-nowrap [&_th]:whitespace-nowrap [&_td]:text-[10px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Chức danh</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Phòng ban</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trạng thái</TableHead>
                        <TableHead className="px-2 py-1.5 w-12" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleJobTitles.map(jt => (
                        <TableRow key={jt.id}
                          className={`cursor-pointer ${selectedJt?.id === jt.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                          onClick={() => setSelectedJt(prev => prev?.id === jt.id ? null : jt)}>
                          <TableCell className="px-2 py-1.5 font-medium text-slate-800 truncate" title={jt.name}>{jt.name}</TableCell>
                          <TableCell className="px-2 py-1.5 text-slate-600 truncate" title={jt.department?.name ?? '—'}>{jt.department?.name ?? '—'}</TableCell>
                          <TableCell className="px-2 py-1.5">
                            <StatusBadge tone={jt.is_active ? 'green' : 'slate'}>
                              {jt.is_active ? 'Hoạt động' : 'Tạm dừng'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="px-2 py-1.5">
                            {canEditJt(jt.id) && (
                              <button title="Sửa" className="text-slate-400 hover:text-blue-500 transition-colors p-1"
                                onClick={e => { e.stopPropagation(); setEditingJt(jt); setShowJtDlg(true) }}>
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Card>
            {selectedJt && (
              <Card className="w-56 shrink-0 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">{selectedJt.name}</span>
                  <button onClick={() => setSelectedJt(null)} className="text-slate-400 hover:text-slate-600"><X className="h-3.5 w-3.5" /></button>
                </div>
                <div><span className="text-slate-400">Phòng ban:</span> <span className="font-medium">{selectedJt.department?.name ?? '—'}</span></div>
                <div><span className="text-slate-400">Trạng thái:</span> <span className="font-medium">{selectedJt.is_active ? 'Hoạt động' : 'Tạm dừng'}</span></div>
                <div className="border-t pt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Tạo / Sửa</p>
                  <div><span className="text-slate-400">Người tạo:</span> <span className="font-medium">{selectedJt.created_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ tạo:</span> <span className="font-medium">{selectedJt.created_at ? formatDateTime(selectedJt.created_at) : '—'}</span></div>
                  <div><span className="text-slate-400">Người sửa:</span> <span className="font-medium">{selectedJt.updated_by ?? '—'}</span></div>
                  <div><span className="text-slate-400">Ngày giờ sửa:</span> <span className="font-medium">{selectedJt.updated_at ? formatDateTime(selectedJt.updated_at) : '—'}</span></div>
                </div>
              </Card>
            )}
          </div>
        </TabsContent>

        {/* ── Tab: Nhật ký quản trị (03/09) — ai đổi quyền / kho / mật khẩu / API key / cờ hệ thống ── */}
        {canAudit && (
          <TabsContent value="audit" className="flex-1 min-h-0 data-[state=active]:flex flex-col space-y-2">
            <div className="shrink-0 flex gap-2 flex-wrap items-center">
              <SearchInput value={ua.auditSearch} onChange={v => setUserAdmin({ auditSearch: v, auditPage: 1 })}
                placeholder="Tìm người thao tác, đối tượng…" className="flex-1 min-w-[200px]" />
              <FilterSheetButton defs={auditFilterDefs} className="sm:hidden" />
              <FilterBar defs={auditFilterDefs} className="hidden sm:flex" />
            </div>
            <Card className="flex-1 min-h-0 flex flex-col">
              {auditError ? (
                <p className="m-3 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">Không tải được nhật ký quản trị.</p>
              ) : auditLoading && !auditPage ? (
                <p className="p-6 text-center text-xs text-slate-400">Đang tải…</p>
              ) : !auditPage?.rows.length ? (
                <div className="p-12 text-center text-slate-400 space-y-2">
                  <History className="h-10 w-10 mx-auto opacity-30" />
                  <p className="text-sm">Chưa có thao tác quản trị nào khớp bộ lọc</p>
                </div>
              ) : (
                <div className="overflow-auto flex-1 min-h-0">
                  <Table className="[&_td]:text-[10px] [&_th]:whitespace-nowrap">
                    <TableHeader className="sticky top-0 bg-white z-10">
                      <TableRow>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Lúc</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Người thao tác</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Hành động</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Đối tượng</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Trước</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500">Sau</TableHead>
                        <TableHead className="px-2 py-1.5 text-[10px] font-medium text-slate-500 whitespace-nowrap">IP</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {auditPage.rows.map(r => (
                        <TableRow key={r.id}>
                          <TableCell className="px-2 py-1.5 whitespace-nowrap text-slate-600">{formatDateTime(r.created_at)}</TableCell>
                          <TableCell className="px-2 py-1.5 whitespace-nowrap font-medium text-slate-800">{r.actor_name ?? '—'}</TableCell>
                          <TableCell className="px-2 py-1.5 whitespace-nowrap">
                            <StatusBadge tone={AUDIT_ACTION_TONE(r.action)} title={r.action}>{AUDIT_ACTION_LABEL[r.action] ?? r.action}</StatusBadge>
                          </TableCell>
                          <TableCell className="px-2 py-1.5 max-w-[220px] truncate" title={`${r.target_type} ${r.target_id ?? ''}`}>
                            <span className="text-slate-400 mr-1">{r.target_type}</span>{r.target_label ?? r.target_id ?? '—'}
                          </TableCell>
                          <TableCell className="px-2 py-1.5 max-w-[260px] truncate text-slate-500" title={JSON.stringify(r.before ?? {}, null, 1)}>{compactJson(r.before) || '—'}</TableCell>
                          <TableCell className="px-2 py-1.5 max-w-[260px] truncate text-slate-800" title={JSON.stringify(r.after ?? {}, null, 1)}>{compactJson(r.after) || '—'}</TableCell>
                          <TableCell className="px-2 py-1.5 whitespace-nowrap font-mono text-slate-400">{r.ip ?? '—'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <PagerNav page={ua.auditPage} totalPages={auditPages} onPage={p => setUserAdmin({ auditPage: p })} />
                </div>
              )}
              <ListFooter page={ua.auditPage} pageSize={AUDIT_PAGE_SIZE} total={auditTotal} unit="thao tác"
                onPageSize={n => setUserAdmin({ auditPageSize: n, auditPage: 1 })} />
            </Card>
          </TabsContent>
        )}
      </Tabs>

      {showEmpDlg && (
        <EmployeeFormDialog emp={editingEmp} open={showEmpDlg} onClose={() => setShowEmpDlg(false)} />
      )}
      {pwdEmp && (
        <SetPasswordDialog emp={pwdEmp} open={!!pwdEmp} onClose={() => setPwdEmp(null)} />
      )}
      {showDeptDlg && (
        <DepartmentFormDialog dept={editingDept} open={showDeptDlg} onClose={() => setShowDeptDlg(false)} />
      )}
      {showJtDlg && (
        <JobTitleFormDialog jt={editingJt} open={showJtDlg} onClose={() => setShowJtDlg(false)} />
      )}
      {confirmDeleteEmp && (
        <ConfirmDeleteDialog emp={confirmDeleteEmp} open={!!confirmDeleteEmp} onClose={() => setConfirmDeleteEmp(null)} />
      )}
    </div>
  )
}
