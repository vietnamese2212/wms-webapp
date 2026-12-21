import { Request, Response } from 'express'
import { randomUUID } from 'crypto'
import { supabase } from '../../lib/supabase'
import { ok, fail } from '../../utils/response'
import { scopeWarehouseIdsOf } from '../../utils/categoryScope'

// Quy tắc nghỉ giữa ca dùng CHUNG mọi kho (xếp tự động của mọi kho đọc): chỉ người phạm vi toàn quốc thêm / xoá.
// 22/12 (đóng vai vận hành): quản lý chỉ có Bàu Bàng thêm được quy tắc áp ngay cho xếp lịch Ba Vì.
const GLOBAL_ONLY = 'Quy tắc ca dùng chung mọi kho — chỉ người quản lý toàn quốc thêm / xoá được'

const SEL = 'id, from_shift, to_shift'
const SHIFTS = ['CA1', 'CA2', 'CA3', 'HC']

export async function listShiftRules(_req: Request, res: Response) {
  try {
    const { data, error } = await supabase.from('ShiftRestRule').select(SEL).order('from_shift').order('to_shift')
    if (error) return fail(res, error)
    return ok(res, data ?? [])
  } catch (e) { return fail(res, String(e)) }
}

export async function createShiftRule(req: Request, res: Response) {
  try {
    const { from_shift, to_shift } = req.body as { from_shift?: string; to_shift?: string }
    if (scopeWarehouseIdsOf(req) !== null) return fail(res, 403, 'FORBIDDEN', GLOBAL_ONLY)
    if (!from_shift || !to_shift) return fail(res, 'from_shift, to_shift là bắt buộc', 400)
    const bad = [from_shift, to_shift].find(s => !SHIFTS.includes(s))
    if (bad) return fail(res, `Ca không hợp lệ: ${bad} (chỉ nhận: ${SHIFTS.join(', ')})`, 400)
    if (from_shift === to_shift) return fail(res, 'Ca trước và ca sau không được trùng', 400)
    const { data, error } = await supabase.from('ShiftRestRule')
      .insert({ id: randomUUID(), from_shift, to_shift, created_at: new Date().toISOString() }).select(SEL).single()
    if (error) return fail(res, error)
    return ok(res, data, 201)
  } catch (e) { return fail(res, String(e)) }
}

export async function deleteShiftRule(req: Request, res: Response) {
  try {
    if (scopeWarehouseIdsOf(req) !== null) return fail(res, 403, 'FORBIDDEN', GLOBAL_ONLY)
    const { data, error } = await supabase.from('ShiftRestRule').delete().eq('id', req.params.id).select('id')
    if (error) return fail(res, error)
    if (!data?.length) return fail(res, 404, 'NOT_FOUND', 'Không tìm thấy quy tắc ca')
    return ok(res, { deleted: true })
  } catch (e) { return fail(res, String(e)) }
}

// Map quy tắc: from_shift -> Set(to_shift bị cấm). Dùng trong autoAssign.
export async function loadShiftRuleMap(): Promise<Map<string, Set<string>>> {
  const { data, error } = await supabase.from('ShiftRestRule').select('from_shift, to_shift')
  if (error) throw new Error(error.message)   // đọc hỏng mà coi là "không có luật" ⇒ xếp người vào ca bị cấm
  const m = new Map<string, Set<string>>()
  for (const r of (data ?? []) as { from_shift: string; to_shift: string }[]) {
    const s = m.get(r.from_shift) ?? new Set<string>()
    s.add(r.to_shift); m.set(r.from_shift, s)
  }
  return m
}
