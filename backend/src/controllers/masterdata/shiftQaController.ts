import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'

/**
 * Cửa THÊM và cửa SỬA phải cùng một luật (chốt 07/09).
 *
 * Bản cũ: THÊM có kiểm mã trùng (409) và bắt buộc mã/tên, còn SỬA thì `throw error` → rơi vào
 * catch → **500 "Lỗi hệ thống"** khi đổi sang mã đã có (đo 07/09, gói QA 49 phép [29][33]), và
 * SỬA cũng nhận tên RỖNG — ca không tên thì không ai chọn được nữa (phép [30]).
 * `patchText` trả undefined khi ô không gửi lên, ném lỗi khi gửi lên mà rỗng.
 */
const BLANK = Symbol('blank')
function patchText(v: unknown): string | undefined | typeof BLANK {
  if (v === undefined) return undefined
  const s = v == null ? '' : String(v).trim()
  return s === '' ? BLANK : s
}

// ─── ImportShift (Ca nhập) ────────────────────────────────────

/** Giờ bắt đầu ca "HH:MM" (tuỳ chọn) — app điền sẵn ca theo giờ hiện tại. undefined = không gửi · null = bỏ trống · false = sai dạng */
function startTimeOf(v: unknown): string | null | undefined | false {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : false
}
const START_TIME_MSG = 'Giờ bắt đầu ca phải dạng HH:MM (00:00–23:59)'

export async function listImportShifts(_req: Request, res: Response) {
  try {
    const { data, error } = await supabase
      .from('ImportShift')
      .select('id, code, name, display_order, is_active, start_time')
      .order('display_order')
    if (error) throw error
    ok(res, data ?? [])
  } catch (e) { console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server') }
}

export async function createImportShift(req: Request, res: Response) {
  try {
    const { code, name, display_order } = req.body
    const start_time = startTimeOf(req.body.start_time)
    if (start_time === false) return fail(res, 400, 'VALIDATION_ERROR', START_TIME_MSG)
    if (!code) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu code')
    if (!name) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu name')
    const { data, error } = await supabase
      .from('ImportShift')
      .insert({ id: randomUUID(), code, name, display_order: display_order ?? 0, start_time: start_time ?? null, updated_at: new Date().toISOString() })
      .select('id, code, name, display_order, is_active, start_time')
      .single()
    if (error) {
      if (error.code === '23505') return fail(res, 409, 'DUPLICATE', 'Mã ca đã tồn tại')
      throw error
    }
    ok(res, data)
  } catch (e) { console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server') }
}

export async function updateImportShift(req: Request, res: Response) {
  try {
    const { code, name, display_order, is_active } = req.body
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    const codeVal = patchText(code), nameVal = patchText(name)
    if (codeVal === BLANK) return fail(res, 400, 'VALIDATION_ERROR', 'Mã ca không được để trống')
    if (nameVal === BLANK) return fail(res, 400, 'VALIDATION_ERROR', 'Tên ca không được để trống')
    if (codeVal !== undefined) patch.code = codeVal
    if (nameVal !== undefined) patch.name = nameVal
    if (display_order !== undefined) patch.display_order = display_order
    if (is_active     !== undefined) patch.is_active = is_active
    const start_time = startTimeOf(req.body.start_time)
    if (start_time === false) return fail(res, 400, 'VALIDATION_ERROR', START_TIME_MSG)
    if (start_time !== undefined) patch.start_time = start_time
    const { data, error } = await supabase
      .from('ImportShift').update(patch).eq('id', req.params.id)
      .select('id, code, name, display_order, is_active, start_time').maybeSingle()
    if (error?.code === '23505') return fail(res, 409, 'DUPLICATE', 'Mã ca đã tồn tại')
    if (error) throw error
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy ca nhập')
    ok(res, data)
  } catch (e) { console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server') }
}

// ─── QAStatus (Tình trạng QA) ─────────────────────────────────

export async function listQAStatuses(_req: Request, res: Response) {
  try {
    const { data, error } = await supabase
      .from('QAStatus')
      .select('id, code, name, display_order, is_active')
      .order('display_order')
    if (error) throw error
    ok(res, data ?? [])
  } catch (e) { console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server') }
}

export async function createQAStatus(req: Request, res: Response) {
  try {
    const { code, name, display_order } = req.body
    if (!code) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu code')
    if (!name) return fail(res, 400, 'VALIDATION_ERROR', 'Thiếu name')
    const { data, error } = await supabase
      .from('QAStatus')
      .insert({ id: randomUUID(), code, name, display_order: display_order ?? 0, updated_at: new Date().toISOString() })
      .select('id, code, name, display_order, is_active')
      .single()
    if (error) {
      if (error.code === '23505') return fail(res, 409, 'DUPLICATE', 'Mã QA đã tồn tại')
      throw error
    }
    ok(res, data)
  } catch (e) { console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server') }
}

export async function updateQAStatus(req: Request, res: Response) {
  try {
    const { code, name, display_order, is_active } = req.body
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    const codeVal = patchText(code), nameVal = patchText(name)
    if (codeVal === BLANK) return fail(res, 400, 'VALIDATION_ERROR', 'Mã QA không được để trống')
    if (nameVal === BLANK) return fail(res, 400, 'VALIDATION_ERROR', 'Tên trạng thái QA không được để trống')
    if (codeVal !== undefined) patch.code = codeVal
    if (nameVal !== undefined) patch.name = nameVal
    if (display_order !== undefined) patch.display_order = display_order
    if (is_active     !== undefined) patch.is_active = is_active
    const { data, error } = await supabase
      .from('QAStatus').update(patch).eq('id', req.params.id)
      .select('id, code, name, display_order, is_active').maybeSingle()
    if (error?.code === '23505') return fail(res, 409, 'DUPLICATE', 'Mã QA đã tồn tại')
    if (error) throw error
    if (!data) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy trạng thái QA')
    ok(res, data)
  } catch (e) { console.error(e); fail(res, 500, 'SERVER_ERROR', 'Lỗi server') }
}
