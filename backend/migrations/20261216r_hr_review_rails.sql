-- 16/12 — rà logic Nhân sự: nghỉ phép, chấm công, phân công lịch, kỹ năng, phạm vi kho của tài khoản.
--
-- 1. Nghỉ phép: hai đơn cùng người chồng ngày bị chặn ở DB (trước chỉ kiểm lúc tạo, không khoá: bấm đúp ra hai đơn, và duyệt lại đơn đã Từ chối
--    vẫn chồng lên đơn mới). Duyệt / từ chối / sửa / xoá đơn và bảng công đi MỘT giao dịch.
-- 2. Đơn nghỉ được duyệt đè lên ngày đã chấm công ⇒ giữ bản cũ ở Attendance.replaced; gỡ duyệt thì trả lại đúng ca + giờ tăng ca
--    (trước đây gỡ duyệt là xoá trắng, mất luôn công thật).
-- 3. Phiếu phân công: tạo phiếu, sửa yêu cầu, xếp tay, ghi kết quả xếp tự động đều khoá phiếu và kiểm "chưa phát hành" trong cùng giao dịch;
--    trước đây xoá-rồi-ghi qua nhiều lượt gọi, lỗi giữa chừng bị nuốt.
-- 4. Kỹ năng nhân viên · vị trí / chức danh của layout · kho của tài khoản: thay trọn danh sách trong một giao dịch.
-- 5. Bảng công: người nghỉ việc giữa kỳ vẫn hiện nếu có công trong khoảng lọc (không tính "thiếu công").
-- 5b. Kho của dòng công: máy tự suy khi người chấm không khai kho, hoặc khai kho không còn được giao. Tài khoản tạo từ form không có
--    "kho chính" cũ ⇒ công của họ rơi khỏi bảng Năng suất kho (Tấn / công tính thiếu người); người đổi kho thì công vẫn tính cho kho cũ.
-- 6. Lọc đơn nghỉ theo Kho đọc theo kho được giao của nhân viên (đơn không khai kho từng biến mất khỏi bộ lọc).
BEGIN;

-- ── 1 + 2. Nghỉ phép ─────────────────────────────────────────────────────────
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS replaced jsonb;
COMMENT ON COLUMN "Attendance".replaced IS 'Công đã chấm trước khi bị đơn nghỉ được duyệt đè lên {kind, ot_hours, early_leave_hours, note, warehouse_id} — gỡ duyệt thì trả lại';

CREATE OR REPLACE FUNCTION public.leave_no_overlap() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE d record;
BEGIN
  IF NEW.status = 'REJECTED' THEN RETURN NEW; END IF;
  -- sửa lý do / duyệt một đơn đang có hiệu lực: khoảng ngày không đổi thì không xét lại
  IF TG_OP = 'UPDATE' AND OLD.status <> 'REJECTED' AND (OLD.employee_id, OLD.date_from, OLD.date_to) = (NEW.employee_id, NEW.date_from, NEW.date_to) THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('leave:' || NEW.employee_id, 0));
  SELECT date_from, date_to INTO d FROM "LeaveRequest"
   WHERE employee_id = NEW.employee_id AND id <> NEW.id AND status <> 'REJECTED'
     AND date_from <= NEW.date_to AND date_to >= NEW.date_from ORDER BY date_from LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'LEAVE_OVERLAP: Nhân viên đã có đơn nghỉ khác trùng ngày (% → %)', to_char(d.date_from, 'DD/MM/YYYY'), to_char(d.date_to, 'DD/MM/YYYY') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_leave_no_overlap ON "LeaveRequest";
CREATE TRIGGER trg_leave_no_overlap BEFORE INSERT OR UPDATE OF employee_id, date_from, date_to, status ON "LeaveRequest"
  FOR EACH ROW EXECUTE FUNCTION public.leave_no_overlap();

-- Gỡ ngày công nghỉ của một đơn, trừ ngày còn đơn ĐÃ DUYỆT khác phủ; ngày từng chấm ca thì trả lại ca cũ
CREATE OR REPLACE FUNCTION public.leave_clear_attendance(p_leave text, p_employee text, p_from date, p_to date) RETURNS void LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  UPDATE "Attendance" a SET kind = a.replaced->>'kind', ot_hours = coalesce((a.replaced->>'ot_hours')::numeric, 0),
         early_leave_hours = coalesce((a.replaced->>'early_leave_hours')::numeric, 0), note = a.replaced->>'note',
         warehouse_id = a.replaced->>'warehouse_id', replaced = NULL, updated_at = now()
   WHERE a.employee_id = p_employee AND a.work_date BETWEEN p_from AND p_to AND a.kind = 'LEAVE' AND a.replaced IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "LeaveRequest" o WHERE o.employee_id = p_employee AND o.id <> p_leave AND o.status = 'APPROVED' AND a.work_date BETWEEN o.date_from AND o.date_to);
  DELETE FROM "Attendance" a
   WHERE a.employee_id = p_employee AND a.work_date BETWEEN p_from AND p_to AND a.kind = 'LEAVE'
     AND NOT EXISTS (SELECT 1 FROM "LeaveRequest" o WHERE o.employee_id = p_employee AND o.id <> p_leave AND o.status = 'APPROVED' AND a.work_date BETWEEN o.date_from AND o.date_to);
END $function$;

-- Duyệt / từ chối. p_expect = trạng thái người bấm đang nhìn (NULL = không kiểm). Trả ngày công bị đè + phiếu phân công đang xếp người này.
CREATE OR REPLACE FUNCTION public.leave_decide(p_id text, p_status text, p_expect text, p_actor text) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE l "LeaveRequest"%ROWTYPE; v_conf jsonb := '[]'; v_sched jsonb := '[]';
BEGIN
  IF p_status NOT IN ('APPROVED', 'REJECTED') THEN RAISE EXCEPTION 'LEAVE_STATUS: Trạng thái duyệt không hợp lệ'; END IF;
  SELECT * INTO l FROM "LeaveRequest" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_expect IS NOT NULL AND l.status <> p_expect AND l.status <> p_status THEN
    RAISE EXCEPTION 'LEAVE_DECIDED: Đơn này vừa được % % — tải lại rồi xem trước khi đổi', coalesce(l.approved_by, 'người khác'), CASE l.status WHEN 'APPROVED' THEN 'duyệt' WHEN 'REJECTED' THEN 'từ chối' ELSE 'đưa về chờ duyệt' END;
  END IF;
  IF l.status = p_status THEN RETURN jsonb_build_object('changed', false, 'conflicts', v_conf, 'scheduled', v_sched); END IF;
  UPDATE "LeaveRequest" SET status = p_status, approved_by = p_actor, approved_at = now(), updated_at = now(), updated_by = p_actor WHERE id = p_id;
  IF p_status = 'APPROVED' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('work_date', a.work_date, 'prev_kind', a.kind) ORDER BY a.work_date), '[]') INTO v_conf
      FROM "Attendance" a WHERE a.employee_id = l.employee_id AND a.work_date BETWEEN l.date_from AND l.date_to AND a.kind <> 'LEAVE';
    INSERT INTO "Attendance" AS a (id, employee_id, warehouse_id, work_date, kind, ot_hours, early_leave_hours, note, created_at, updated_at)
    SELECT gen_random_uuid()::text, l.employee_id, l.warehouse_id, d::date, 'LEAVE', 0, 0, 'Tự động từ nghỉ phép đã duyệt', now(), now()
      FROM generate_series(l.date_from::timestamp, l.date_to::timestamp, interval '1 day') d
    ON CONFLICT (employee_id, work_date) DO UPDATE SET
      replaced = CASE WHEN a.kind = 'LEAVE' THEN a.replaced
                      ELSE jsonb_build_object('kind', a.kind, 'ot_hours', a.ot_hours, 'early_leave_hours', a.early_leave_hours, 'note', a.note, 'warehouse_id', a.warehouse_id) END,
      kind = 'LEAVE', ot_hours = 0, early_leave_hours = 0, warehouse_id = coalesce(excluded.warehouse_id, a.warehouse_id), updated_at = now();
    SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('work_date', s.work_date, 'layout', y.name, 'published', s.status = 'PUBLISHED')), '[]') INTO v_sched
      FROM "WorkAssignment" w JOIN "WorkAssignmentSheet" s ON s.id = w.sheet_id LEFT JOIN "WorkLayout" y ON y.id = s.layout_id
     WHERE w.employee_id = l.employee_id AND w.status = 'ASSIGNED' AND s.work_date BETWEEN l.date_from AND l.date_to;
  ELSIF l.status = 'APPROVED' THEN
    PERFORM leave_clear_attendance(l.id, l.employee_id, l.date_from, l.date_to);
  END IF;
  RETURN jsonb_build_object('changed', true, 'conflicts', v_conf, 'scheduled', v_sched);
END $function$;

-- Sửa đơn. Đổi ngày / loại nghỉ của đơn ĐÃ DUYỆT = đổi thứ đã được duyệt ⇒ chỉ người duyệt được, và đơn về Chờ duyệt, gỡ công nghỉ đã sinh.
CREATE OR REPLACE FUNCTION public.leave_update(p_id text, p_patch jsonb, p_may_approve boolean, p_actor text) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE l "LeaveRequest"%ROWTYPE; v_from date; v_to date; v_type text; v_reset boolean;
BEGIN
  SELECT * INTO l FROM "LeaveRequest" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_from := coalesce((p_patch->>'date_from')::date, l.date_from);
  v_to   := coalesce((p_patch->>'date_to')::date, l.date_to);
  v_type := coalesce(p_patch->>'leave_type', l.leave_type);
  IF v_to < v_from THEN RETURN jsonb_build_object('error', 'RANGE'); END IF;
  v_reset := l.status = 'APPROVED' AND (v_from, v_to, v_type) IS DISTINCT FROM (l.date_from, l.date_to, l.leave_type);
  IF v_reset AND NOT p_may_approve THEN RETURN jsonb_build_object('error', 'APPROVED'); END IF;
  UPDATE "LeaveRequest" SET date_from = v_from, date_to = v_to, leave_type = v_type,
         reason = CASE WHEN p_patch ? 'reason' THEN nullif(p_patch->>'reason', '') ELSE reason END,
         status = CASE WHEN v_reset THEN 'PENDING' ELSE status END,
         approved_by = CASE WHEN v_reset THEN NULL ELSE approved_by END, approved_at = CASE WHEN v_reset THEN NULL ELSE approved_at END,
         updated_at = now(), updated_by = p_actor
   WHERE id = p_id;
  IF v_reset THEN PERFORM leave_clear_attendance(l.id, l.employee_id, l.date_from, l.date_to); END IF;
  RETURN jsonb_build_object('ok', true);
END $function$;

CREATE OR REPLACE FUNCTION public.leave_delete(p_id text) RETURNS boolean LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE l "LeaveRequest"%ROWTYPE;
BEGIN
  DELETE FROM "LeaveRequest" WHERE id = p_id RETURNING * INTO l;
  IF NOT FOUND THEN RETURN false; END IF;
  IF l.status = 'APPROVED' THEN PERFORM leave_clear_attendance(l.id, l.employee_id, l.date_from, l.date_to); END IF;
  RETURN true;
END $function$;

-- ── 3. Phiếu phân công ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_sheet_lock_draft(p_sheet text) RETURNS "WorkAssignmentSheet" LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE s "WorkAssignmentSheet"%ROWTYPE;
BEGIN
  SELECT * INTO s FROM "WorkAssignmentSheet" WHERE id = p_sheet FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHEET_GONE: Phiếu phân công không còn — tải lại danh sách'; END IF;
  IF s.status = 'PUBLISHED' THEN RAISE EXCEPTION 'SHEET_PUBLISHED: Phiếu đã phát hành — Hoàn tác trước khi sửa'; END IF;
  RETURN s;
END $function$;

CREATE OR REPLACE FUNCTION public.hr_sheet_put_demands(p_sheet text, p_demands jsonb) RETURNS void LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  DELETE FROM "WorkAssignmentDemand" WHERE sheet_id = p_sheet;
  INSERT INTO "WorkAssignmentDemand" (id, sheet_id, skill_id, required_count, note, created_at, updated_at)
  SELECT gen_random_uuid()::text, p_sheet, d->>'skill_id', max((d->>'required_count')::int), max(nullif(d->>'note', '')), now(), now()
    FROM jsonb_array_elements(p_demands) d WHERE nullif(d->>'skill_id', '') IS NOT NULL AND (d->>'required_count')::int > 0 GROUP BY d->>'skill_id';
END $function$;

-- Tạo (p_demands NULL ⇒ đổ từ layout) hoặc sửa yêu cầu của phiếu theo (ngày + layout)
CREATE OR REPLACE FUNCTION public.hr_sheet_upsert(p_layout text, p_date date, p_create_only boolean, p_set_note boolean, p_note text, p_demands jsonb, p_actor text) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_id text := gen_random_uuid()::text; v_new boolean; s "WorkAssignmentSheet"%ROWTYPE;
BEGIN
  INSERT INTO "WorkAssignmentSheet" (id, work_date, warehouse_id, layout_id, status, note, created_at, updated_at, created_by, updated_by)
  SELECT v_id, p_date, y.warehouse_id, y.id, 'DRAFT', p_note, now(), now(), p_actor, p_actor FROM "WorkLayout" y WHERE y.id = p_layout
  ON CONFLICT (work_date, layout_id) DO NOTHING;
  v_new := FOUND;
  IF NOT v_new THEN
    SELECT id INTO v_id FROM "WorkAssignmentSheet" WHERE work_date = p_date AND layout_id = p_layout;
    IF v_id IS NULL THEN RETURN NULL; END IF;
    IF p_create_only THEN RAISE EXCEPTION 'SHEET_EXISTS: Ngày này đã có phiếu cho layout đã chọn — không thể tạo trùng'; END IF;
    s := hr_sheet_lock_draft(v_id);
    UPDATE "WorkAssignmentSheet" SET note = CASE WHEN p_set_note THEN p_note ELSE note END, updated_at = clock_timestamp(), updated_by = p_actor WHERE id = v_id;
  END IF;
  IF p_demands IS NOT NULL THEN
    PERFORM hr_sheet_put_demands(v_id, p_demands);
  ELSIF v_new THEN
    PERFORM hr_sheet_put_demands(v_id, (SELECT coalesce(jsonb_agg(jsonb_build_object('skill_id', x.skill_id, 'required_count', x.required_count, 'note', x.note)), '[]')
                                          FROM "WorkLayoutSkill" x JOIN "Skill" k ON k.id = x.skill_id AND k.is_active WHERE x.layout_id = p_layout));
  END IF;
  RETURN jsonb_build_object('id', v_id, 'is_new', v_new);
END $function$;

-- Xếp tay: thay trọn vị trí của một người trong phiếu (p_skills rỗng = bỏ người này). Người có đơn nghỉ đã duyệt không xếp được.
CREATE OR REPLACE FUNCTION public.hr_sheet_set_positions(p_sheet text, p_employee text, p_skills text[], p_actor text) RETURNS int LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE s "WorkAssignmentSheet"%ROWTYPE; v_ids text[]; v_bad text;
BEGIN
  s := hr_sheet_lock_draft(p_sheet);
  SELECT coalesce(array_agg(DISTINCT x), '{}') INTO v_ids FROM unnest(p_skills) x WHERE nullif(x, '') IS NOT NULL;
  IF cardinality(v_ids) > 0 THEN
    IF EXISTS (SELECT 1 FROM "LeaveRequest" l WHERE l.employee_id = p_employee AND l.status = 'APPROVED' AND s.work_date BETWEEN l.date_from AND l.date_to) THEN
      RAISE EXCEPTION 'EMPLOYEE_ON_LEAVE: Nhân viên này có đơn nghỉ đã duyệt ngày % — không xếp việc được', to_char(s.work_date, 'DD/MM/YYYY');
    END IF;
    SELECT x INTO v_bad FROM unnest(v_ids) x
     WHERE NOT EXISTS (SELECT 1 FROM "WorkLayoutSkill" y WHERE y.layout_id = s.layout_id AND y.skill_id = x)
       AND NOT EXISTS (SELECT 1 FROM "WorkAssignment" a WHERE a.sheet_id = p_sheet AND a.employee_id = p_employee AND a.skill_id = x) LIMIT 1;
    IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'SKILL_NOT_IN_LAYOUT: Có vị trí không thuộc layout của phiếu — tải lại rồi chọn lại'; END IF;
  END IF;
  DELETE FROM "WorkAssignment" WHERE sheet_id = p_sheet AND employee_id = p_employee;
  IF cardinality(v_ids) > 0 THEN
    INSERT INTO "WorkAssignment" (id, sheet_id, employee_id, skill_id, status, is_manual, created_at, updated_at)
    SELECT gen_random_uuid()::text, p_sheet, p_employee, x, 'ASSIGNED', true, now(), now() FROM unnest(v_ids) x;
  ELSE
    INSERT INTO "WorkAssignment" (id, sheet_id, employee_id, skill_id, status, is_manual, created_at, updated_at)
    VALUES (gen_random_uuid()::text, p_sheet, p_employee, NULL, 'UNASSIGNED', true, now(), now());
  END IF;
  UPDATE "WorkAssignmentSheet" SET updated_at = clock_timestamp(), updated_by = p_actor WHERE id = p_sheet;
  RETURN cardinality(v_ids);
END $function$;

-- Ghi kết quả xếp tự động. p_claim = updated_at lúc chiếm phiếu: ai đã sửa phiếu trong lúc máy tính thì lượt này bỏ, không đè.
CREATE OR REPLACE FUNCTION public.hr_sheet_apply_auto(p_sheet text, p_claim timestamptz, p_rows jsonb, p_drop_manual text[], p_actor text) RETURNS void LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE s "WorkAssignmentSheet"%ROWTYPE;
BEGIN
  s := hr_sheet_lock_draft(p_sheet);
  IF s.updated_at IS DISTINCT FROM p_claim THEN RAISE EXCEPTION 'SHEET_BUSY: Phiếu vừa được người khác sửa trong lúc xếp — bấm Tự xếp người lại'; END IF;
  DELETE FROM "WorkAssignment" WHERE sheet_id = p_sheet AND (NOT is_manual OR employee_id = ANY(p_drop_manual));
  INSERT INTO "WorkAssignment" (id, sheet_id, employee_id, skill_id, status, is_manual, created_at, updated_at)
  SELECT gen_random_uuid()::text, p_sheet, r->>'employee_id', r->>'skill_id', r->>'status', false, now(), now() FROM jsonb_array_elements(p_rows) r;
  UPDATE "WorkAssignmentSheet" SET updated_at = clock_timestamp(), updated_by = p_actor WHERE id = p_sheet;
END $function$;

-- Ca đã xếp của một nhóm người trong khoảng ngày, mọi phiếu trừ phiếu đang xếp. Trả MỘT jsonb (không dính trần 1.000 dòng, id đi qua body).
CREATE OR REPLACE FUNCTION public.hr_shift_history(p_employees text[], p_from date, p_to date, p_exclude text) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object('e', t.employee_id, 'd', t.work_date, 'w', t.warehouse_id, 's', t.shift_tag, 'n', t.n)), '[]') FROM (
    SELECT a.employee_id, s.work_date, s.warehouse_id, k.shift_tag, count(*) AS n
      FROM "WorkAssignmentSheet" s JOIN "WorkAssignment" a ON a.sheet_id = s.id AND a.status = 'ASSIGNED' LEFT JOIN "Skill" k ON k.id = a.skill_id
     WHERE s.work_date BETWEEN p_from AND p_to AND s.id <> p_exclude AND a.employee_id = ANY(p_employees)
     GROUP BY 1, 2, 3, 4) t
$function$;
CREATE INDEX IF NOT EXISTS idx_sheet_work_date ON "WorkAssignmentSheet" (work_date);

-- ── 4. Thay trọn danh sách trong một giao dịch ───────────────────────────────
-- p_keep_others = lưu từ phiếu của MỘT ngày: chỉ cập nhật vị trí có số, không gỡ vị trí ngày đó để 0 ra khỏi layout mẫu
CREATE OR REPLACE FUNCTION public.hr_layout_set_skills(p_layout text, p_skills jsonb, p_keep_others boolean, p_actor text) RETURNS int LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_n int;
BEGIN
  PERFORM 1 FROM "WorkLayout" WHERE id = p_layout FOR UPDATE;
  IF NOT p_keep_others THEN
    DELETE FROM "WorkLayoutSkill" WHERE layout_id = p_layout
       AND skill_id NOT IN (SELECT d->>'skill_id' FROM jsonb_array_elements(p_skills) d WHERE nullif(d->>'skill_id', '') IS NOT NULL AND (d->>'required_count')::int > 0);
  END IF;
  INSERT INTO "WorkLayoutSkill" (id, layout_id, skill_id, required_count, sort_order, note, created_at, updated_at)
  SELECT gen_random_uuid()::text, p_layout, d->>'skill_id', max((d->>'required_count')::int), min(coalesce((d->>'sort_order')::int, o::int - 1)), max(nullif(d->>'note', '')), now(), now()
    FROM jsonb_array_elements(p_skills) WITH ORDINALITY t(d, o)
   WHERE nullif(d->>'skill_id', '') IS NOT NULL AND (d->>'required_count')::int > 0 GROUP BY d->>'skill_id'
  ON CONFLICT (layout_id, skill_id) DO UPDATE SET required_count = excluded.required_count,
     sort_order = CASE WHEN p_keep_others THEN "WorkLayoutSkill".sort_order ELSE excluded.sort_order END, note = excluded.note, updated_at = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE "WorkLayout" SET updated_at = now(), updated_by = p_actor WHERE id = p_layout;
  RETURN v_n;
END $function$;

CREATE OR REPLACE FUNCTION public.hr_layout_set_job_titles(p_layout text, p_job_titles text[], p_actor text) RETURNS int LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_n int;
BEGIN
  PERFORM 1 FROM "WorkLayout" WHERE id = p_layout FOR UPDATE;
  DELETE FROM "WorkLayoutJobTitle" WHERE layout_id = p_layout;
  INSERT INTO "WorkLayoutJobTitle" (id, layout_id, job_title_id, created_at)
  SELECT gen_random_uuid()::text, p_layout, x, now() FROM (SELECT DISTINCT x FROM unnest(p_job_titles) x WHERE nullif(x, '') IS NOT NULL) q;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE "WorkLayout" SET updated_at = now(), updated_by = p_actor WHERE id = p_layout;
  RETURN v_n;
END $function$;

-- Kỹ năng của nhân viên: thay mọi vị trí nằm trong p_scope (chức danh của người đó + cấp dưới), vị trí ngoài phạm vi giữ nguyên
CREATE OR REPLACE FUNCTION public.hr_employee_set_skills(p_employee text, p_scope text[], p_skills jsonb) RETURNS int LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_n int;
BEGIN
  PERFORM 1 FROM "Employee" WHERE id = p_employee FOR NO KEY UPDATE;
  DELETE FROM "EmployeeSkill" WHERE employee_id = p_employee AND skill_id = ANY(p_scope);
  INSERT INTO "EmployeeSkill" (id, employee_id, skill_id, priority, created_at, updated_at)
  SELECT gen_random_uuid()::text, p_employee, d->>'skill_id', min((d->>'priority')::int), now(), now()
    FROM jsonb_array_elements(p_skills) d WHERE d->>'skill_id' = ANY(p_scope) GROUP BY d->>'skill_id';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;

-- Kho của tài khoản: xoá rồi ghi lại qua hai lượt gọi thì ghi hỏng giữa chừng = tài khoản mất sạch kho
CREATE OR REPLACE FUNCTION public.employee_set_warehouses(p_employee text, p_warehouses text[]) RETURNS int LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v_n int;
BEGIN
  PERFORM 1 FROM "Employee" WHERE id = p_employee FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EMPLOYEE_GONE: Không tìm thấy nhân viên — có thể đã bị xoá, hãy tải lại trang'; END IF;
  DELETE FROM "UserWarehouseAccess" WHERE employee_id = p_employee AND NOT (warehouse_id = ANY(p_warehouses));
  INSERT INTO "UserWarehouseAccess" (id, employee_id, warehouse_id)
  SELECT gen_random_uuid()::text, p_employee, x FROM (SELECT DISTINCT x FROM unnest(p_warehouses) x) q ON CONFLICT (employee_id, warehouse_id) DO NOTHING;
  SELECT count(*) INTO v_n FROM "UserWarehouseAccess" WHERE employee_id = p_employee;
  RETURN v_n;
END $function$;

-- Tên đăng nhập so KHÔNG phân biệt hoa thường ⇒ hai tài khoản chỉ khác hoa thường là một người không bao giờ vào được
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM "Employee" WHERE email IS NOT NULL GROUP BY lower(btrim(email)) HAVING count(*) > 1) THEN
    RAISE WARNING 'Còn tài khoản trùng tên đăng nhập (khác hoa thường / khoảng trắng) — chưa tạo được chỉ mục Employee_email_lower_key';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "Employee_email_lower_key" ON "Employee" (lower(btrim(email)));
  END IF;
END $do$;

-- ── 5. Bảng công + báo cáo công ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_attendance_matrix(p_scope_ids text[], p_wh text, p_dept text, p_jt_name text, p_search text, p_from date, p_to date, p_work_dates date[], p_status text, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE s text;
BEGIN
  s := CASE WHEN p_search IS NULL OR btrim(p_search) = '' THEN NULL
            ELSE lower(immutable_unaccent(btrim(p_search))) END;
  RETURN (
    WITH emp AS (
      SELECT e.id, e.name, (e.deleted_at IS NULL AND e.is_active) AS working
      FROM "Employee" e
      LEFT JOIN "JobTitle" j ON j.id = e.job_title_id
      -- người đã nghỉ việc / tạm dừng: vẫn hiện khi CÓ CÔNG trong khoảng lọc (chốt công tháng không mất người)
      WHERE ((e.deleted_at IS NULL AND e.is_active) OR EXISTS (
              SELECT 1 FROM "Attendance" x WHERE x.employee_id = e.id AND x.work_date >= p_from AND x.work_date <= p_to))
        AND (p_scope_ids IS NULL OR e.id = ANY (p_scope_ids))
        AND (p_dept    IS NULL OR e.department_id = p_dept)
        AND (p_jt_name IS NULL OR j.name = p_jt_name)
        AND (p_wh IS NULL OR EXISTS (
              SELECT 1 FROM "UserWarehouseAccess" w
              WHERE w.employee_id = e.id AND w.warehouse_id = p_wh))
        AND (s IS NULL OR lower(immutable_unaccent(
              concat_ws(' ', e.name, e.employee_code))) LIKE '%' || s || '%')
    ),
    att AS (
      SELECT a.employee_id, a.work_date, a.kind, a.ot_hours, a.early_leave_hours
      FROM "Attendance" a
      WHERE a.work_date >= p_from AND a.work_date <= p_to
        AND a.employee_id IN (SELECT id FROM emp)
    ),
    miss AS (
      SELECT e.id, CASE WHEN e.working THEN COALESCE(cardinality(p_work_dates), 0) - count(a.work_date) ELSE 0 END AS n
      FROM emp e
      LEFT JOIN att a ON a.employee_id = e.id
                     AND a.work_date = ANY (COALESCE(p_work_dates, '{}'::date[]))
      GROUP BY e.id, e.working
    ),
    e2 AS (
      SELECT emp.id, emp.name, GREATEST(0, miss.n) AS missing
      FROM emp JOIN miss ON miss.id = emp.id
    ),
    f AS (
      SELECT * FROM e2
      WHERE CASE p_status WHEN 'done' THEN missing = 0
                          WHEN 'missing' THEN missing > 0
                          ELSE TRUE END
    ),
    pg AS (
      SELECT id, row_number() OVER (ORDER BY name, id) rn
      FROM f ORDER BY name, id OFFSET p_offset LIMIT p_limit
    )
    SELECT jsonb_build_object(
      'emp_ids',       COALESCE((SELECT jsonb_agg(id ORDER BY rn) FROM pg), '[]'::jsonb),
      'employees',     COALESCE((SELECT jsonb_agg(jsonb_build_object(
                          'id', e.id, 'name', e.name, 'code', e.employee_code,
                          'job', jt.name, 'left', NOT (e.deleted_at IS NULL AND e.is_active)) ORDER BY pg.rn)
                        FROM pg JOIN "Employee" e ON e.id = pg.id
                        LEFT JOIN "JobTitle" jt ON jt.id = e.job_title_id), '[]'::jsonb),
      'rows',          COALESCE((SELECT jsonb_agg(jsonb_build_object(
                          'id', a.id, 'employee_id', a.employee_id, 'warehouse_id', a.warehouse_id,
                          'work_date', a.work_date, 'kind', a.kind, 'ot_hours', a.ot_hours,
                          'early_leave_hours', a.early_leave_hours, 'note', a.note,
                          'created_at', a.created_at, 'updated_at', a.updated_at)
                          ORDER BY a.work_date DESC, a.id)
                        FROM "Attendance" a
                        WHERE a.employee_id IN (SELECT id FROM pg)
                          AND a.work_date >= p_from AND a.work_date <= p_to), '[]'::jsonb),
      'total',         (SELECT count(*) FROM f),
      'roster_total',  (SELECT count(*) FROM e2),
      'missing_total', (SELECT COALESCE(sum(missing), 0) FROM e2),
      'work_days',     (SELECT count(*)                     FROM att WHERE kind <> 'LEAVE'),
      'leave_days',    (SELECT count(*)                     FROM att WHERE kind  = 'LEAVE'),
      'ot',            (SELECT COALESCE(sum(ot_hours), 0)   FROM att WHERE kind <> 'LEAVE'),
      'early',         (SELECT COALESCE(sum(early_leave_hours), 0) FROM att WHERE kind <> 'LEAVE')
    )
  );
END $function$;

-- Kho tính công: kho của phiếu phân công ngày đó → kho chính cũ nếu còn được giao → kho được giao sớm nhất
CREATE OR REPLACE FUNCTION public.attendance_default_warehouse() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE v text;
BEGIN
  IF NEW.warehouse_id IS NOT NULL AND (EXISTS (SELECT 1 FROM "UserWarehouseAccess" u WHERE u.employee_id = NEW.employee_id AND u.warehouse_id = NEW.warehouse_id)
     OR NOT EXISTS (SELECT 1 FROM "UserWarehouseAccess" u WHERE u.employee_id = NEW.employee_id)) THEN RETURN NEW; END IF;
  SELECT s.warehouse_id INTO v FROM "WorkAssignment" a JOIN "WorkAssignmentSheet" s ON s.id = a.sheet_id
   WHERE a.employee_id = NEW.employee_id AND a.status = 'ASSIGNED' AND s.work_date = NEW.work_date ORDER BY (s.status = 'PUBLISHED') DESC, s.id LIMIT 1;
  IF v IS NULL THEN
    SELECT u.warehouse_id INTO v FROM "UserWarehouseAccess" u JOIN "Employee" e ON e.id = u.employee_id
     WHERE u.employee_id = NEW.employee_id ORDER BY (u.warehouse_id = e.warehouse_id) DESC NULLS LAST, u.created_at, u.id LIMIT 1;
  END IF;
  NEW.warehouse_id := coalesce(v, NEW.warehouse_id);
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_attendance_default_warehouse ON "Attendance";
CREATE TRIGGER trg_attendance_default_warehouse BEFORE INSERT OR UPDATE OF warehouse_id ON "Attendance" FOR EACH ROW EXECUTE FUNCTION public.attendance_default_warehouse();
CREATE INDEX IF NOT EXISTS idx_assignment_employee ON "WorkAssignment" (employee_id);
UPDATE "Attendance" SET warehouse_id = NULL WHERE warehouse_id IS NULL;   -- dòng cũ không có kho: trigger điền lại

-- Báo cáo công: cộng ở DB, không kéo từng dòng công về (3.000 người × 1 năm ≈ 1 triệu dòng)
CREATE OR REPLACE FUNCTION public.hr_attendance_report(p_scope_ids text[], p_dept text, p_from date, p_to date) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'employee_id', t.employee_id, 'ca1', t.ca1, 'ca2', t.ca2, 'ca3', t.ca3, 'hc', t.hc, 'leave', t.lv, 'ot_hours', t.ot, 'early_hours', t.early,
    'employee', jsonb_build_object('id', e.id, 'name', e.name, 'employee_code', e.employee_code, 'department_id', e.department_id, 'job_title_id', e.job_title_id, 'job_title', j.name))), '[]')
  FROM (
    SELECT a.employee_id, count(*) FILTER (WHERE a.kind = 'CA1') AS ca1, count(*) FILTER (WHERE a.kind = 'CA2') AS ca2, count(*) FILTER (WHERE a.kind = 'CA3') AS ca3,
           count(*) FILTER (WHERE a.kind = 'HC') AS hc, count(*) FILTER (WHERE a.kind = 'LEAVE') AS lv, sum(a.ot_hours) AS ot, sum(a.early_leave_hours) AS early
      FROM "Attendance" a WHERE a.work_date BETWEEN p_from AND p_to AND (p_scope_ids IS NULL OR a.employee_id = ANY(p_scope_ids)) GROUP BY a.employee_id) t
  JOIN "Employee" e ON e.id = t.employee_id LEFT JOIN "JobTitle" j ON j.id = e.job_title_id
  WHERE p_dept IS NULL OR e.department_id = p_dept
$function$;

-- ── 6. Đơn nghỉ: lọc Kho theo kho được giao của nhân viên ────────────────────
CREATE OR REPLACE FUNCTION public.hr_leaves_page(p_scope_emp_ids text[], p_warehouse text, p_dept text, p_employee text, p_jt_name text, p_status text, p_from date, p_to date, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE r jsonb;
BEGIN
  WITH f AS (
    SELECT l.id, l.date_from, l.status
    FROM "LeaveRequest" l
    JOIN "Employee" e ON e.id = l.employee_id
    LEFT JOIN "JobTitle" j ON j.id = e.job_title_id
    WHERE (p_scope_emp_ids IS NULL OR l.employee_id = ANY (p_scope_emp_ids))
      -- đơn nộp cho chính mình thường không khai kho ⇒ so cả kho ghi trên đơn lẫn kho được giao của người nghỉ
      AND (p_warehouse IS NULL OR l.warehouse_id = p_warehouse OR EXISTS (
            SELECT 1 FROM "UserWarehouseAccess" w WHERE w.employee_id = l.employee_id AND w.warehouse_id = p_warehouse))
      AND (p_dept      IS NULL OR e.department_id   = p_dept)
      AND (p_employee  IS NULL OR l.employee_id     = p_employee)
      AND (p_jt_name   IS NULL OR j.name            = p_jt_name)
      AND (p_status     IS NULL OR l.status          = p_status)
      AND (p_to        IS NULL OR l.date_from <= p_to)
      AND (p_from      IS NULL OR l.date_to   >= p_from)
  ),
  pg AS (
    SELECT id, row_number() OVER (ORDER BY date_from DESC, id) rn
    FROM f ORDER BY date_from DESC, id OFFSET p_offset LIMIT p_limit
  )
  SELECT jsonb_build_object(
    'ids', COALESCE((SELECT jsonb_agg(id ORDER BY rn) FROM pg), '[]'::jsonb),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'id', l.id, 'employee_id', l.employee_id, 'warehouse_id', l.warehouse_id,
              'date_from', l.date_from, 'date_to', l.date_to, 'leave_type', l.leave_type,
              'reason', l.reason, 'status', l.status, 'approved_by', l.approved_by,
              'approved_at', l.approved_at, 'created_at', l.created_at, 'updated_at', l.updated_at,
              'employee', CASE WHEN e.id IS NULL THEN NULL ELSE jsonb_build_object(
                'id', e.id, 'name', e.name, 'employee_code', e.employee_code,
                'department_id', e.department_id, 'job_title_id', e.job_title_id,
                'warehouse_scope', e.warehouse_scope, 'job_title', jt.name) END)
              ORDER BY pg.rn)
            FROM pg JOIN "LeaveRequest" l ON l.id = pg.id
            LEFT JOIN "Employee" e ON e.id = l.employee_id
            LEFT JOIN "JobTitle" jt ON jt.id = e.job_title_id), '[]'::jsonb),
    'total',    (SELECT count(*) FROM f),
    'pending',  (SELECT count(*) FROM f WHERE status = 'PENDING'),
    'approved', (SELECT count(*) FROM f WHERE status = 'APPROVED'),
    'rejected', (SELECT count(*) FROM f WHERE status = 'REJECTED')
  ) INTO r;
  RETURN r;
END $function$;

-- chỉ backend (service_role) gọi được
DO $do$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('leave_no_overlap', 'leave_clear_attendance', 'leave_decide', 'leave_update', 'leave_delete', 'hr_sheet_lock_draft', 'hr_sheet_put_demands',
              'hr_sheet_upsert', 'hr_sheet_set_positions', 'hr_sheet_apply_auto', 'hr_shift_history', 'hr_layout_set_skills', 'hr_layout_set_job_titles', 'hr_employee_set_skills', 'employee_set_warehouses', 'hr_attendance_report', 'attendance_default_warehouse')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $do$;

NOTIFY pgrst, 'reload schema';

COMMIT;
