import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase, db } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { hasPerm } from '../../middlewares/auth'
import { fetchAllRowsParallel } from '../../utils/pagination'
import { parseListParam } from '../../utils/httpQuery'
import { BAD_EXCEL_MSG, expandMergedCells, parseSheetByHeader, readWorkbookSafe } from '../../utils/excelHeader'
import { buildPreflight, isPreflight } from '../../utils/uploadPreflight'
import { COMPANY_FIELDS, planCompanyUpload, type CompanyKind, type CompanyRow } from '../../services/companyUpload'

// ĐVVT và NCC chung bảng này (mã không được trùng nhau) nhưng là hai danh mục, hai quyền (user 30/12): mọi cửa hỏi quyền theo LOẠI của dòng.
export const companyModule = (type: string | null | undefined) => (type === 'NCC' ? 'suppliers' : 'tms_companies')
const NO_PERM = (type: string | null | undefined) => `Bạn không có quyền này ở danh mục ${type === 'NCC' ? 'Nhà cung cấp' : 'Đơn vị vận tải'}`
const validType = (t: unknown) => t === 'NCC' || t === 'ĐVVT'

// "A, B" → ['A','B'] (UPPER, bỏ trùng/rỗng)
function normAlias(input: unknown): string[] {
  return [...new Set((parseListParam(input) ?? []).map(s => s.toUpperCase()))]
}

// Chặn 1 mã (code/alias) thuộc >1 NCC/ĐVVT (gây mơ hồ khi upload khớp theo mã). Trả mã đụng (nếu có).
async function findCodeClash(codes: string[], excludeId?: string): Promise<string | null> {
  const all = [...new Set(codes.filter(Boolean))]
  if (!all.length) return null
  // Phân trang (>1000 công ty thì kiểm trùng mã sót → cho tạo mã đụng)
  const data = await fetchAllRowsParallel(() =>
    supabase.from('TransportCompany').select('id, code, alias_codes').order('id'))
  for (const c of (data ?? []) as { id: string; code: string; alias_codes: string[] | null }[]) {
    if (excludeId && c.id === excludeId) continue
    const owned = new Set([String(c.code).toUpperCase().trim(), ...(c.alias_codes ?? []).map(s => String(s).toUpperCase().trim())])
    const hit = all.find(x => owned.has(x))
    if (hit) return hit
  }
  return null
}

export async function listTransportCompanies(req: Request, res: Response) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userNccId: string | null = req.user?.ncc_id ?? null
    const { is_active, type } = req.query as Record<string, string>
    // Phân trang né cap ~1000 (danh mục NCC/ĐVVT tăng dần)
    const data = await fetchAllRowsParallel(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q = supabase.from('TransportCompany').select('*').order('name').order('id')
      // ĐVVT user: chỉ thấy công ty của mình
      if (userNccId) q = q.eq('id', userNccId)
      if (is_active !== undefined) q = q.eq('is_active', is_active === 'true')
      if (type) q = q.eq('type', type)   // 'NCC' | 'ĐVVT' — chỗ chỉ cần NCC (vd Sửa NCC tồn kho) khỏi kéo cả ĐVVT
      return q
    })
    // Danh mục là nguồn của mọi ô chọn nên cửa đọc mở cho mọi người; SĐT liên hệ chỉ cho người có quyền ở danh mục của dòng đó (ĐVVT / NCC) và chính nhà xe đó (user duyệt 22/12)
    const sees = (type: string) => !!userNccId || ['view', 'create', 'edit'].some(a => hasPerm(req, companyModule(type), a))
    const phone: Record<string, boolean> = { NCC: sees('NCC'), 'ĐVVT': sees('ĐVVT') }
    const rows = (data ?? []) as Record<string, unknown>[]
    return ok(res, rows.map(r => (phone[r.type === 'NCC' ? 'NCC' : 'ĐVVT'] ? r : { ...r, contact_phone: null })))
  } catch (e) { return fail(res, String(e)) }
}

export async function createTransportCompany(req: Request, res: Response) {
  try {
    const { code, name, type, contact_name, contact_phone, alias_codes, tender_required } = req.body as {
      code: string; name: string; type?: string; contact_name?: string; contact_phone?: string; alias_codes?: unknown; tender_required?: unknown
    }
    if (!code || !name) return fail(res, 'code và name là bắt buộc', 400)
    if (type !== undefined && !validType(type)) return fail(res, 'type phải là NCC hoặc ĐVVT', 400)
    if (!hasPerm(req, companyModule(type), 'create')) return fail(res, NO_PERM(type), 403)
    if (tender_required !== undefined && typeof tender_required !== 'boolean') return fail(res, 'tender_required phải là true/false', 400)
    const codeU = code.toUpperCase().trim()
    const aliasArr = normAlias(alias_codes).filter(c => c !== codeU)
    const clash = await findCodeClash([codeU, ...aliasArr])
    if (clash) return fail(res, `Mã "${clash}" đã thuộc NCC/ĐVVT khác`, 409)
    const now = new Date().toISOString()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actor = req.user?.name || null
    const { data, error } = await supabase.from('TransportCompany')
      .insert({
        id: randomUUID(), code: codeU, name: name.trim(),
        type: type ?? 'ĐVVT', alias_codes: aliasArr,
        tender_required: tender_required === true,   // ĐVVT cần phản hồi khi chào chuyến (Điều vận) — mặc định không
        contact_name: contact_name?.trim() || null,
        contact_phone: contact_phone?.trim() || null,
        is_active: true, created_at: now, updated_at: now,
        created_by: actor, updated_by: actor,
      })
      .select().single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

/** Nhập Excel một danh mục (?type=NCC | ĐVVT). Luật ghép dòng ở services/companyUpload; còn một lỗi là không ghi gì. */
export async function uploadTransportCompanies(req: Request, res: Response) {
  try {
    const kind = req.query.type as CompanyKind
    if (req.user?.ncc_id || !hasPerm(req, companyModule(kind), 'import')) return fail(res, NO_PERM(kind), 403)
    if (!req.file) return fail(res, 'Không có file', 400)
    const wb = readWorkbookSafe(req.file.buffer)
    if (!wb) return fail(res, BAD_EXCEL_MSG, 400)
    const ws = wb.Sheets[wb.SheetNames[0]]
    expandMergedCells(ws)
    const { rows, missingRequired, rowNums, badCells } = parseSheetByHeader(ws, COMPANY_FIELDS)
    if (missingRequired.length) return fail(res, `File thiếu cột bắt buộc: ${missingRequired.join(', ')}`, 400)
    if (!rows.length) return fail(res, 'Không có dòng dữ liệu nào', 400)

    const existing = await fetchAllRowsParallel(() => db.from('TransportCompany').select('*').order('id')) as CompanyRow[]
    const plan = planCompanyUpload({ rows, rowNums, badCells, existing, kind, actor: req.user?.name || null, now: new Date().toISOString() })
    const { inserts, updates, errors, same, missing } = plan
    const warnings = [...plan.warnings, ...missing.map(m => `Đang hoạt động trong app nhưng không có trong file: ${m}. Giữ nguyên, không tự tạm dừng`)]
    if (isPreflight(req)) return ok(res, buildPreflight({
      unit: 'dòng', total: rows.length, toInsert: inserts.length, toUpdate: updates.length, skipped: plan.warnings.length, errors, warnings,
      extra: [{ label: 'Giống hệt trong app', value: same }, ...(missing.length ? [{ label: 'Có trong app, vắng trong file', value: missing.length, warn: true }] : [])],
    }))
    if (errors.length) return ok(res, { inserted: 0, updated: 0, errors })

    for (let i = 0; i < inserts.length; i += 500) {
      const { error } = await db.from('TransportCompany').insert(inserts.slice(i, i + 500))
      if (error?.code === '23505') return fail(res, 'Có người vừa thêm mã trùng với file. Nhập lại file này để cập nhật tiếp', 409)
      if (error) return fail(res, error)
    }
    for (let i = 0; i < updates.length; i += 500) {   // dòng đủ mọi cột: upsert lấy hợp các cột của cả lô
      const { error } = await db.from('TransportCompany').upsert(updates.slice(i, i + 500), { onConflict: 'id' })
      if (error) return fail(res, error)
    }
    return ok(res, { inserted: inserts.length, updated: updates.length, errors: [] })
  } catch (e) { return fail(res, String(e)) }
}

export async function updateTransportCompany(req: Request, res: Response) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userNccId: string | null = req.user?.ncc_id ?? null
    const { id } = req.params
    // ĐVVT user: chỉ được sửa công ty của mình
    if (userNccId && id !== userNccId)
      return fail(res, 'Bạn không có quyền chỉnh sửa ĐVVT này', 403)
    const { name, type, contact_name, contact_phone, is_active, alias_codes, tender_required } = req.body as {
      name?: string; type?: string; contact_name?: string; contact_phone?: string; is_active?: boolean; alias_codes?: unknown; tender_required?: unknown
    }
    if (tender_required !== undefined && typeof tender_required !== 'boolean') return fail(res, 'tender_required phải là true/false', 400)
    if (type !== undefined && !validType(type)) return fail(res, 'type phải là NCC hoặc ĐVVT', 400)
    const { data: own, error: ownErr } = await db.from('TransportCompany').select('type').eq('id', id).maybeSingle()
    if (ownErr) return fail(res, ownErr)
    if (!own) return fail(res, 'Không tìm thấy ĐVVT/NCC', 404)
    // đổi loại = chuyển dòng sang danh mục kia ⇒ cần quyền sửa ở cả hai
    for (const t of [own.type, type ?? own.type]) if (!hasPerm(req, companyModule(t), 'edit')) return fail(res, NO_PERM(t), 403)
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: req.user?.name || null }
    if (tender_required !== undefined) updates.tender_required = tender_required
    if (name          !== undefined) updates.name          = name.trim()
    if (type          !== undefined) updates.type          = type
    if (contact_name  !== undefined) updates.contact_name  = contact_name?.trim() || null
    if (contact_phone !== undefined) updates.contact_phone = contact_phone?.trim() || null
    if (is_active     !== undefined) updates.is_active     = is_active
    if (alias_codes   !== undefined) {
      const { data: cur } = await supabase.from('TransportCompany').select('code').eq('id', id).maybeSingle()
      const codeU = String((cur as { code?: string } | null)?.code ?? '').toUpperCase().trim()
      const aliasArr = normAlias(alias_codes).filter(c => c !== codeU)
      const clash = await findCodeClash([codeU, ...aliasArr], id)
      if (clash) return fail(res, `Mã "${clash}" đã thuộc NCC/ĐVVT khác`, 409)
      updates.alias_codes = aliasArr
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await supabase.from('TransportCompany')
      .update(updates).eq('id', id).select().maybeSingle()
    if (error) return fail(res, error)
    if (!data) return fail(res, 'Không tìm thấy ĐVVT/NCC', 404)

    // Cascade is_active → tất cả xe → tất cả driver employee của ĐVVT
    if (is_active !== undefined) {
      const now = new Date().toISOString()
      // Lấy biển số xe của ĐVVT để cascade sang employee — phân trang (đội xe >1000 → cascade sót driver)
      const vehicles = await fetchAllRowsParallel(() =>
        supabase.from('Vehicle').select('license_plate').eq('ncc_id', id).order('id'))
      // Cập nhật tất cả xe
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await supabase.from('Vehicle')
        .update({ is_active, updated_at: now }).eq('ncc_id', id)
      // Cập nhật tất cả driver employee (via plate) — chunk 300 tránh URL dài
      if (vehicles?.length) {
        const plates = (vehicles as { license_plate: string }[]).map(v => v.license_plate)
        const empUpdate = is_active
          ? { is_active: true,  deleted_at: null, updated_at: now }
          : { is_active: false, deleted_at: now,  updated_at: now }
        for (let i = 0; i < plates.length; i += 300) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await supabase.from('Employee')
            .update(empUpdate)
            .in('employee_code', plates.slice(i, i + 300))
            .eq('ncc_id', id)
            .eq('is_driver', true)
        }
      }
    }

    return ok(res, data)
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteTransportCompany(req: Request, res: Response) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userNccId: string | null = req.user?.ncc_id ?? null
    // ĐVVT user không được xóa công ty (kể cả của mình)
    if (userNccId) return fail(res, 'Không có quyền xóa ĐVVT', 403)
    const { id } = req.params

    // ── ĐẾM THAM CHIẾU TRƯỚC KHI ĐỘNG VÀO BẤT CỨ THỨ GÌ ────────────────────────
    // Bản cũ xoá cứng tài khoản tài xế → xoá cứng xe → rồi mới DELETE công ty và ĐỂ POSTGRES
    // báo khoá ngoại. Công ty còn được lệnh vận chuyển / kế hoạch nhập / tồn kho / phiếu nhập /
    // nhân sự tham chiếu ⇒ bước cuối 23503 → 500 "Lỗi hệ thống", NHƯNG ĐỘI XE VÀ TÀI KHOẢN TÀI XẾ
    // ĐÃ MẤT VĨNH VIỄN. Người dùng đọc "Lỗi hệ thống" thì hiểu là chưa có gì xảy ra — sai hoàn toàn.
    // (đo 06/09, gói QA 50 phép [9]: xe còn 0/1 sau một lượt xoá thất bại.)
    // Nay hỏi trước, từ chối tử tế, và chỉ xoá khi chắc chắn xoá được — như deleteVehicleType.
    // Kiểm id CÓ THẬT trước tiên. Không chỉ để trả 404 đúng: id sai dạng làm mọi câu đếm dưới đây
    // ném 22P02 từ trong `fetchAllRowsParallel`, rơi vào `catch` và biến thành 500 "Lỗi hệ thống"
    // (đo 07/09, gói QA 50 phép [64] — cửa duy nhất của nhóm này còn đỏ sau đợt vá).
    const { data: cur, error: curErr } = await supabase.from('TransportCompany')
      .select('id, type').eq('id', id).maybeSingle()
    if (curErr) return fail(res, curErr)
    if (!cur) return fail(res, 'Không tìm thấy ĐVVT/NCC — có thể đã bị xoá trước đó', 404)
    if (!hasPerm(req, companyModule(cur.type), 'delete')) return fail(res, NO_PERM(cur.type), 403)

    const [orders, planLines, entries, imports, staff, tariffs, surcharges, allocs, shares, trips] = await Promise.all([
      supabase.from('TmsOrder').select('id', { count: 'exact', head: true }).eq('ncc_id', id),
      supabase.from('inbound_plan_lines').select('id', { count: 'exact', head: true }).eq('ncc_id', id),
      supabase.from('InventoryEntry').select('id', { count: 'exact', head: true }).eq('ncc_id', id),
      supabase.from('ProductionImport').select('id', { count: 'exact', head: true }).eq('ncc_id', id),
      supabase.from('Employee').select('id', { count: 'exact', head: true }).eq('ncc_id', id).eq('is_driver', false),
      // 10/12 (rà Gemini TMS-05): các bảng Cước / Điều vận thêm sau 06/09 — thiếu chúng thì bước xoá cuối vấp khoá ngoại
      db.from('freight_tariff').select('id', { count: 'exact', head: true }).eq('transport_company_id', id),
      db.from('freight_surcharge').select('id', { count: 'exact', head: true }).eq('transport_company_id', id),
      db.from('carrier_allocation').select('id', { count: 'exact', head: true }).eq('transport_company_id', id),
      db.from('carrier_share_target').select('id', { count: 'exact', head: true }).eq('transport_company_id', id),
      db.from('dispatch_trip').select('id', { count: 'exact', head: true }).eq('transport_company_id', id),
    ])
    const used: string[] = []
    if (orders.count) used.push(`${orders.count} lệnh vận chuyển`)
    if (planLines.count) used.push(`${planLines.count} dòng kế hoạch nhập`)
    if (entries.count) used.push(`${entries.count} pallet tồn kho`)
    if (imports.count) used.push(`${imports.count} phiếu nhập`)
    if (staff.count) used.push(`${staff.count} nhân sự`)
    if (tariffs.count) used.push(`${tariffs.count} dòng bảng cước`)
    if (surcharges.count) used.push(`${surcharges.count} phụ phí`)
    if (allocs.count) used.push(`${allocs.count} dòng phân tuyến`)
    if (shares.count) used.push(`${shares.count} dòng tỷ trọng`)
    if (trips.count) used.push(`${trips.count} chuyến điều vận`)
    if (used.length) {
      return fail(res, `Không thể xóa: ĐVVT/NCC này đang được dùng bởi ${used.join(', ')}. `
        + 'Hãy gỡ liên kết trước, hoặc đặt Tạm dừng để ẩn khỏi danh sách chọn.', 409)
    }

    // Xoá tài xế + xe + công ty trong MỘT giao dịch (RPC transport_company_delete): còn khoá ngoại nào sót khỏi
    // danh sách đếm ở trên thì cả hàm hoàn lại — đội xe và tài khoản tài xế không mất (rà Gemini TMS-05).
    const { data: rpcRes, error } = await db.rpc('transport_company_delete', { p_id: id })
    if (error) return fail(res, error)
    if (rpcRes === 'NOT_FOUND') return fail(res, 'Không tìm thấy ĐVVT/NCC — có thể đã bị xoá trước đó', 404)
    return ok(res, { deleted: true })
  } catch (e) { return fail(res, String(e)) }
}
