import { Router } from 'express'
import * as skill from '../controllers/hr/skillController'
import * as leave from '../controllers/hr/leaveController'
import * as asg from '../controllers/hr/assignmentController'
import * as layout from '../controllers/hr/layoutController'
import * as att from '../controllers/hr/attendanceController'
import * as shiftRule from '../controllers/hr/shiftRuleController'
import * as kpi from '../controllers/hr/staffKpiController'
import * as rules from '../controllers/hr/hrRulesController'
import { FACT_KINDS } from '../utils/ruleQuiz'
import { requirePerm, requireAnyPerm } from '../middlewares/auth'
import { sharedCompany } from '../middlewares/sharedSetting'
import { validate, z, zText, zId, zIdParam, zDay, zBool } from '../middlewares/validate'

const router = Router()

// ─── Skill (Vị trí phân công) ───────────────────────────────────────────────
router.get('/skills',        requirePerm('work_skill', 'view'),   skill.listSkills)
router.post('/skills',       requirePerm('work_skill', 'create'), skill.createSkill)
router.put('/skills/:id',    requirePerm('work_skill', 'edit'),   skill.updateSkill)
router.delete('/skills/:id', requirePerm('work_skill', 'delete'), skill.deleteSkill)

// ─── EmployeeSkill (NV pick skill từ chức danh) ─────────────────────────────
router.get('/employees/:id/skills',     requirePerm('work_skill', 'view'),   skill.getEmployeeSkills)
router.put('/employees/:id/skills',     requirePerm('work_skill', 'assign'), skill.setEmployeeSkills)

// ─── Nghỉ phép ──────────────────────────────────────────────────────────────
router.get('/leaves',            requirePerm('leave', 'view'),    leave.listLeaves)
router.post('/leaves',           requirePerm('leave', 'request'), leave.createLeave)
router.put('/leaves/:id',        requirePerm('leave', 'request'), leave.updateLeave)
router.patch('/leaves/:id/decide', requirePerm('leave', 'approve'), leave.decideLeave)
router.delete('/leaves/:id',     requirePerm('leave', 'delete'),  leave.deleteLeave)

// ─── Layout (mẫu gom skill theo Kho) ─────────────────────────────────────────
router.get('/layouts',               requirePerm('work_assignment', 'view'),   layout.listLayouts)
router.get('/layouts/:id',           requirePerm('work_assignment', 'view'),   layout.getLayout)
router.post('/layouts',              requirePerm('work_assignment', 'manage_layout'), layout.createLayout)
router.put('/layouts/:id',           requirePerm('work_assignment', 'manage_layout'), layout.updateLayout)
router.put('/layouts/:id/skills',    requirePerm('work_assignment', 'manage_layout'), layout.setLayoutSkills)
router.put('/layouts/:id/job-titles', requirePerm('work_assignment', 'manage_layout'), layout.setLayoutJobTitles)
router.delete('/layouts/:id',        requirePerm('work_assignment', 'manage_layout'), layout.deleteLayout)

// ─── Phân công lịch làm việc ─────────────────────────────────────────────────
router.get('/sheets',                 requirePerm('work_assignment', 'view'),    asg.listSheets)
router.get('/sheets/:id',             requirePerm('work_assignment', 'view'),    asg.getSheet)
router.post('/sheets',                requirePerm('work_assignment', 'create'),  asg.upsertSheet)
router.post('/sheets/:id/auto-assign',requirePerm('work_assignment', 'create'),  asg.autoAssign)
router.post('/sheets/:id/assign-one', requirePerm('work_assignment', 'edit'),    asg.assignOne)
router.post('/sheets/:id/assign-positions', requirePerm('work_assignment', 'edit'), asg.setPositions)
router.post('/sheets/:id/publish',    requirePerm('work_assignment', 'publish'), asg.publishSheet)
router.delete('/sheets/:id',          requirePerm('work_assignment', 'delete'),  asg.deleteSheet)

// ─── Quy tắc nghỉ giữa ca ────────────────────────────────────────────────────
router.get('/shift-rules',        requirePerm('work_assignment', 'view'),   shiftRule.listShiftRules)
router.post('/shift-rules',       requirePerm('work_assignment', 'manage_shift_rules'), sharedCompany, shiftRule.createShiftRule)
router.delete('/shift-rules/:id', requirePerm('work_assignment', 'manage_shift_rules'), sharedCompany, shiftRule.deleteShiftRule)

// ─── Chấm công ───────────────────────────────────────────────────────────────
router.get('/attendance/report', requirePerm('attendance', 'report'), att.reportAttendance)
// Bảng công ma trận — phân trang theo NGƯỜI (phải khai trước '/attendance' để không bị nuốt)
router.get('/attendance/matrix', requireAnyPerm(['attendance', 'view'], ['attendance', 'report']), att.getAttendanceMatrix)
router.get('/attendance',     requireAnyPerm(['attendance', 'view'], ['attendance', 'self_log']), att.listAttendance)
router.post('/attendance',    requireAnyPerm(['attendance', 'self_log'], ['attendance', 'edit']),  att.upsertAttendance)
router.delete('/attendance/:id', requireAnyPerm(['attendance', 'self_log'], ['attendance', 'edit']), att.deleteAttendance)

// ─── KPI nhân viên (19/12/2026) — docs/modules/staff_kpi.md ─────────────────
const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'tháng phải theo dạng NĂM-THÁNG (2027-01)')
const zWhMonthQ = z.object({ warehouse_id: zId, month: zMonth })
const zLevel = zText(1, 10)
const zIds = (max = 500) => z.array(zId).max(max)
router.get('/kpi/config',                   requireAnyPerm(['staff_kpi', 'view'], ['staff_kpi', 'configure']), kpi.getConfig)
router.put('/kpi/warehouses/:id/enabled',   requirePerm('staff_kpi', 'configure'), validate({ params: zIdParam, body: z.object({ enabled: z.boolean() }) }), kpi.setWarehouseEnabled)
const zRuleset = z.object({ name: zText(1, 120), effective_from: zMonth, params: z.unknown() })
router.post('/kpi/rulesets',                requirePerm('staff_kpi', 'configure'), sharedCompany, validate({ body: zRuleset }), kpi.saveRuleset)
router.put('/kpi/rulesets/:id',             requirePerm('staff_kpi', 'configure'), sharedCompany, validate({ params: zIdParam, body: zRuleset }), kpi.saveRuleset)
router.delete('/kpi/rulesets/:id',          requirePerm('staff_kpi', 'configure'), sharedCompany, validate({ params: zIdParam }), kpi.deleteRuleset)
const zCriteriaSet = z.object({
  name: zText(1, 120), is_active: z.boolean().optional(), title_ids: zIds(200),
  groups: z.array(z.object({
    id: zId.optional(), name: zText(1, 120), weight: z.number().finite().min(0).max(1),
    criteria: z.array(z.object({ id: zId.optional(), name: zText(1, 300), default_level: zLevel, rule_id: zId.nullish(), is_other: z.boolean().optional(), is_active: z.boolean().optional() })).max(100),
  })).min(1).max(20),
})
router.post('/kpi/criteria-sets',           requirePerm('staff_kpi', 'configure'), sharedCompany, validate({ body: zCriteriaSet }), kpi.saveCriteriaSet)
router.put('/kpi/criteria-sets/:id',        requirePerm('staff_kpi', 'configure'), sharedCompany, validate({ params: zIdParam, body: zCriteriaSet }), kpi.saveCriteriaSet)
router.delete('/kpi/criteria-sets/:id',     requirePerm('staff_kpi', 'configure'), sharedCompany, validate({ params: zIdParam }), kpi.deleteCriteriaSet)
const zTeam = z.object({
  warehouse_id: zId, name: zText(1, 120), is_active: z.boolean().optional(), title_ids: zIds(200),
  metrics: z.array(z.object({ id: zId.optional(), name: zText(1, 200), unit: zText(0, 30).nullish(), op: z.enum(['le', 'lt', 'ge', 'gt']), threshold: z.number().finite() })).min(1).max(20),
})
router.post('/kpi/teams',                   requirePerm('staff_kpi', 'configure'), validate({ body: zTeam }), kpi.saveTeam)
router.put('/kpi/teams/:id',                requirePerm('staff_kpi', 'configure'), validate({ params: zIdParam, body: zTeam }), kpi.saveTeam)
router.delete('/kpi/teams/:id',             requirePerm('staff_kpi', 'configure'), validate({ params: zIdParam }), kpi.deleteTeam)

router.get('/kpi/month',                    requirePerm('staff_kpi', 'view'), validate({ query: zWhMonthQ }), kpi.getMonth)
router.get('/kpi/period',                   requirePerm('staff_kpi', 'view'), validate({ query: z.object({ warehouse_id: zId, year: z.coerce.number().int().min(2020).max(2100), quarter: z.coerce.number().int().min(1).max(4).optional() }) }), kpi.getPeriod)
router.post('/kpi/months/close',            requirePerm('staff_kpi', 'close_month'), validate({ body: z.object({ warehouse_id: zId, month: zMonth, confirm_unscored: z.boolean().optional() }) }), kpi.closeMonth)
router.post('/kpi/months/reopen',           requirePerm('staff_kpi', 'reopen_month'), validate({ body: z.object({ warehouse_id: zId, month: zMonth, reason: zText(3, 500) }) }), kpi.reopenMonth)

router.get('/kpi/events',                   requirePerm('staff_kpi', 'view'), validate({ query: z.object({ warehouse_id: zId, month: zMonth.optional(), status: z.enum(['pending', 'approved', 'rejected']).optional(), employee_id: zId.optional(), from: zDay.optional(), to: zDay.optional() }) }), kpi.listEvents)
router.get('/kpi/events/suggest',           requirePerm('staff_kpi', 'log'), validate({ query: z.object({ employee_id: zId, criterion_id: zId, event_date: zDay, intentional: zBool.optional() }) }), kpi.suggestEvent)
router.post('/kpi/events',                  requirePerm('staff_kpi', 'log'), validate({ body: z.object({
  employee_ids: zIds(200).min(1), event_date: zDay, kind: z.enum(['violation', 'commend']), criterion_id: zId.nullish(), level_code: zLevel.nullish(),
  intentional: z.boolean().optional(), override_reason: zText(0, 500).nullish(), description: zText(0, 2000).nullish(), photo_path: zText(0, 500).nullish(),
}).refine(b => b.kind === 'commend' || !!b.criterion_id, { message: 'lỗi phải chọn tiêu chí', path: ['criterion_id'] }) }), kpi.createEvents)
router.patch('/kpi/events/:id/decide',      requirePerm('staff_kpi', 'approve'), validate({ params: zIdParam, body: z.object({ decision: z.enum(['approve', 'reject']), level_code: zLevel.nullish(), note: zText(0, 500).nullish() }) }), kpi.decideEvent)
router.delete('/kpi/events/:id',            requirePerm('staff_kpi', 'log'), validate({ params: zIdParam }), kpi.deleteEvent)
router.post('/kpi/events/:id/feedback',     validate({ params: zIdParam, body: z.object({ feedback: zText(1, 2000) }) }), kpi.feedbackEvent)   // của chính mình — chỉ cần đăng nhập

router.put('/kpi/bonus',                    requirePerm('staff_kpi', 'score_bonus'), validate({ body: z.object({ employee_id: zId, month: zMonth, items: z.array(z.object({ code: zText(1, 30), example: zText(0, 500) })).max(20) }) }), kpi.putBonus)
router.put('/kpi/team-results',             requirePerm('staff_kpi', 'team_result'), validate({ body: z.object({ team_id: zId, month: zMonth, values: z.record(z.string(), z.number().finite()), note: zText(0, 500).nullish() }) }), kpi.putTeamResult)
router.put('/kpi/exclusions',               requirePerm('staff_kpi', 'close_month'), validate({ body: z.object({ employee_id: zId, month: zMonth, reason: zText(3, 300) }) }), kpi.putExclusion)
router.delete('/kpi/exclusions',            requirePerm('staff_kpi', 'close_month'), validate({ query: z.object({ employee_id: zId, month: zMonth }) }), kpi.deleteExclusion)
router.get('/kpi/me',                       validate({ query: z.object({ year: z.coerce.number().int().min(2020).max(2100).optional() }) }), kpi.getMine)   // chỉ dữ liệu của chính mình

// ─── Quy định & ôn đầu ca (19/12/2026) — docs/modules/hr_rules.md ───────────
router.get('/self/flags',                   rules.selfFlags)   // chỉ cần đăng nhập
router.get('/rules/mine',                   rules.myRules)
router.get('/rules/mine/:id/board',         rules.myRuleBoard)
router.get('/rules/reminders',              validate({ query: z.object({ screen: zText(1, 60) }) }), rules.reminders)
router.post('/rules/:id/ack',               validate({ params: zIdParam }), rules.ackRule)
router.get('/rules',                        requireAnyPerm(['hr_rules', 'manage'], ['hr_rules', 'report'], ['staff_kpi', 'configure']), rules.listRules)
router.get('/rules/:id',                    requireAnyPerm(['hr_rules', 'manage'], ['hr_rules', 'report']), validate({ params: zIdParam }), rules.getRule)
router.get('/rules/:id/acks',               requireAnyPerm(['hr_rules', 'manage'], ['hr_rules', 'report']), validate({ params: zIdParam }), rules.ruleAcks)
// Nội dung từng kiểu ý kiểm ở utils/ruleQuiz.parseFact (báo lỗi theo tên ý)
const zFacts = z.array(z.object({
  id: zId.optional(), kind: z.enum(FACT_KINDS).optional(), question: zText(1, 500), data: z.record(z.string(), z.unknown()).optional(),
  options: z.array(zText(1, 300)).max(12).optional(), correct_index: z.number().int().min(0).max(11).optional(), is_active: z.boolean().optional(),
})).max(50)
const zRule = z.object({
  title: zText(1, 200), body: zText(1, 20000), warehouse_ids: zIds(), job_title_ids: zIds(), skill_ids: zIds(),
  screen_key: zText(0, 60).nullish(), reminder: zText(0, 160).nullish(), is_active: z.boolean().optional(), bump_version: z.boolean().optional(),
  category_id: zId.nullish(), is_draft: z.boolean().optional(), active_from: zDay.nullish(), active_to: zDay.nullish(),
  clip_url: z.string().trim().max(500).regex(/^https:\/\//, 'Link clip phải bắt đầu bằng https://').nullish(), clip_scene: z.string().regex(/^[a-z_]{1,40}$/, 'mã cảnh không hợp lệ').nullish(), review_note: zText(0, 1000).nullish(),
  questions: zFacts.optional(),
})
router.get('/rule-categories',              requireAnyPerm(['hr_rules', 'manage'], ['hr_rules', 'report']), rules.listCategories)
router.put('/rule-categories',              requirePerm('hr_rules', 'manage'), sharedCompany, validate({ body: z.object({ items: z.array(z.object({ id: zId.optional(), name: zText(1, 60), weight: z.number().int().min(0).max(100), daily_min: z.number().int().min(0).max(20).optional(), is_active: z.boolean() })).min(1).max(30) }) }), rules.saveCategories)
router.post('/rules/preview',               requirePerm('hr_rules', 'manage'), validate({ body: z.object({ questions: zFacts }) }), rules.previewFacts)
router.post('/rules',                       requirePerm('hr_rules', 'manage'), validate({ body: zRule }), rules.saveRule)
router.put('/rules/:id',                    requirePerm('hr_rules', 'manage'), validate({ params: zIdParam, body: zRule }), rules.saveRule)
router.get('/quiz/today',                   rules.quizToday)
router.post('/quiz/answer',                 validate({ body: z.object({ question_id: zId, choice: z.number().int().min(0).max(9) }) }), rules.quizAnswer)
// Trang mở từ trước 23/12 còn nộp cả bài qua cửa cũ: nói rõ phải tải lại, không để 404 trơ
router.post('/quiz/today',                  rules.quizOldPage)
router.get('/quiz/practice',                rules.quizPractice)
router.get('/quiz/report',                  requirePerm('hr_rules', 'report'), validate({ query: z.object({ warehouse_id: zId, from: zDay, to: zDay }) }), rules.quizReport)

export default router
