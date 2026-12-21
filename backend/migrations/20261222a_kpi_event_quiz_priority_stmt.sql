-- 22/12/2026 — trigger "ghi lỗi gắn quy định ⇒ câu hỏi lên đầu buổi ôn" (C6, migration 20261219b) chạy THEO LÔ.
-- Bản 19/12 là FOR EACH ROW ghi sang hr_quiz_state: nạp N sự kiện KPI một lần (nạp dữ liệu năm, Excel) = N câu con.
-- Gói QA 00 (mục 14d, lớp C79) bắt được khi chạy trên DB tại máy. Bản này: FOR EACH STATEMENT + bảng chuyển tiếp (mẫu 20261011c).
-- Cùng hành vi: chỉ sự kiện vi phạm có quy định, chưa bị bác; câu hỏi đang dùng của quy định đó lên đầu, chuỗi đúng về 0,
-- hạn ôn lấy ngày sớm nhất. DISTINCT ON: một câu chỉ ghi một lần mỗi câu lệnh (ON CONFLICT không cho chạm cùng dòng hai lần).
CREATE OR REPLACE FUNCTION public.kpi_event_quiz_priority_stmt() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  INSERT INTO hr_quiz_state (employee_id, question_id, streak, next_due, priority, updated_at)
  SELECT DISTINCT ON (n.employee_id, q.id) n.employee_id, q.id, 0, n.event_date, true, now()
    FROM new_events n
    JOIN hr_rule_questions q ON q.rule_id = n.rule_id AND q.is_active
   WHERE n.kind = 'violation' AND n.rule_id IS NOT NULL AND n.status <> 'rejected'
   ORDER BY n.employee_id, q.id, n.event_date
  ON CONFLICT (employee_id, question_id) DO UPDATE SET priority = true, streak = 0,
    next_due = LEAST(hr_quiz_state.next_due, EXCLUDED.next_due), updated_at = now();
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_kpi_event_quiz_priority ON public.kpi_events;
CREATE TRIGGER trg_kpi_event_quiz_priority AFTER INSERT ON public.kpi_events
  REFERENCING NEW TABLE AS new_events FOR EACH STATEMENT EXECUTE FUNCTION public.kpi_event_quiz_priority_stmt();
DROP FUNCTION IF EXISTS public.kpi_event_quiz_priority();

REVOKE ALL ON FUNCTION public.kpi_event_quiz_priority_stmt() FROM PUBLIC, anon, authenticated;
