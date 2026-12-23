-- CẢNH HOẠT HÌNH + ĐIỂM ÔN THEO THÁNG (23/12/2026) — docs/modules/hr_rules.md mục "Đánh giá kết quả ôn". Chạy lại được.
BEGIN;

-- 1. Cảnh vẽ sẵn của quy định (mã cảnh trong components/hr/RuleScene.tsx); trống = chỉ clip chữ tự sinh
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS clip_scene text CHECK (clip_scene IS NULL OR clip_scene ~ '^[a-z_]{1,40}$');

CREATE OR REPLACE FUNCTION public.hr_save_rule(p jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := p->>'id'; v_ver int; q jsonb; v_qids text[]; v_i int := 0;
BEGIN
  IF v_id IS NULL OR btrim(coalesce(p->>'title', '')) = '' OR btrim(coalesce(p->>'body', '')) = '' THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Thiếu tiêu đề hoặc nội dung quy định' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO hr_rules (id, title, body, version, warehouse_ids, job_title_ids, skill_ids, screen_key, reminder, is_active,
                        category_id, is_draft, active_from, active_to, clip_url, clip_scene, review_note, created_by_name, updated_by_name, updated_at)
  VALUES (v_id, btrim(p->>'title'), p->>'body', 1,
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'warehouse_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'job_title_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'skill_ids', '[]'::jsonb))),
          nullif(p->>'screen_key', ''), nullif(btrim(coalesce(p->>'reminder', '')), ''), coalesce((p->>'is_active')::boolean, true),
          nullif(p->>'category_id', ''), coalesce((p->>'is_draft')::boolean, false), nullif(p->>'active_from', '')::date, nullif(p->>'active_to', '')::date,
          nullif(btrim(coalesce(p->>'clip_url', '')), ''), nullif(p->>'clip_scene', ''), nullif(btrim(coalesce(p->>'review_note', '')), ''),
          p->>'by', p->>'by', now())
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, body = EXCLUDED.body, warehouse_ids = EXCLUDED.warehouse_ids, job_title_ids = EXCLUDED.job_title_ids, skill_ids = EXCLUDED.skill_ids,
    screen_key = EXCLUDED.screen_key, reminder = EXCLUDED.reminder, is_active = EXCLUDED.is_active, updated_by_name = EXCLUDED.updated_by_name,
    -- Khoá vắng trong p ⇒ giữ giá trị cũ (bản máy chủ cũ gọi hàm này trong lúc triển khai không xoá mất cấu hình mới)
    category_id = CASE WHEN p ? 'category_id' THEN EXCLUDED.category_id ELSE hr_rules.category_id END,
    is_draft    = CASE WHEN p ? 'is_draft'    THEN EXCLUDED.is_draft    ELSE hr_rules.is_draft END,
    active_from = CASE WHEN p ? 'active_from' THEN EXCLUDED.active_from ELSE hr_rules.active_from END,
    active_to   = CASE WHEN p ? 'active_to'   THEN EXCLUDED.active_to   ELSE hr_rules.active_to END,
    clip_url    = CASE WHEN p ? 'clip_url'    THEN EXCLUDED.clip_url    ELSE hr_rules.clip_url END,
    clip_scene  = CASE WHEN p ? 'clip_scene'  THEN EXCLUDED.clip_scene  ELSE hr_rules.clip_scene END,
    review_note = CASE WHEN p ? 'review_note' THEN EXCLUDED.review_note ELSE hr_rules.review_note END,
    -- B4: đổi cách làm ⇒ phiên bản mới, mọi người xác nhận lại; B5: sửa chính tả ⇒ giữ phiên bản
    version = hr_rules.version + CASE WHEN coalesce((p->>'bump_version')::boolean, false) THEN 1 ELSE 0 END,
    updated_at = now()
  RETURNING version INTO v_ver;

  IF p ? 'questions' THEN
    SELECT coalesce(array_agg(x->>'id'), '{}') INTO v_qids FROM jsonb_array_elements(p->'questions') x;
    DELETE FROM hr_rule_questions WHERE rule_id = v_id AND NOT (id = ANY (v_qids));
    FOR q IN SELECT * FROM jsonb_array_elements(p->'questions') LOOP
      v_i := v_i + 1;
      INSERT INTO hr_rule_questions (id, rule_id, kind, data, question, options, correct_index, is_active, sort_order, updated_at)
      VALUES (q->>'id', v_id, coalesce(q->>'kind', 'manual'), coalesce(q->'data', '{}'::jsonb), btrim(q->>'question'), coalesce(q->'options', '[]'::jsonb),
              coalesce((q->>'correct_index')::int, 0), coalesce((q->>'is_active')::boolean, true), v_i, now())
      ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, data = EXCLUDED.data, question = EXCLUDED.question, options = EXCLUDED.options,
        correct_index = EXCLUDED.correct_index, is_active = EXCLUDED.is_active, sort_order = EXCLUDED.sort_order, updated_at = now()
      WHERE hr_rule_questions.rule_id = v_id;
    END LOOP;
  END IF;
  -- C7: đổi cách làm ⇒ câu của quy định tới hạn ngay, để buổi ôn những ngày tới hỏi lại
  IF coalesce((p->>'bump_version')::boolean, false) THEN
    UPDATE hr_quiz_state s SET next_due = LEAST(s.next_due, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date), streak = 0, updated_at = now()
      FROM hr_rule_questions q WHERE q.id = s.question_id AND q.rule_id = v_id;
  END IF;
  RETURN v_ver;
END $$;
REVOKE ALL ON FUNCTION public.hr_save_rule(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_save_rule(jsonb) TO service_role;

-- 2. Chuyên cần + độ thuộc của một nhóm người trong khoảng ngày. MỘT chỗ tính cho báo cáo ôn, bảng điểm KPI và "Của tôi".
--    Ngày đi làm = có chấm công khác nghỉ phép, tính từ ngày kho có bài ôn đầu tiên; hôm nay chưa ôn thì chưa tính là thiếu.
--    Độ thuộc: ý (đang áp dụng) đã hỏi đủ p_streak lần trong 180 ngày ⇒ thuộc khi lần trả lời cuối đạt chuỗi đúng p_streak.
--    Chuỗi đúng lưu ngay trong câu trả lời (answers[].streak) nên tính lại tháng cũ vẫn ra đúng số của tháng đó.
CREATE INDEX IF NOT EXISTS ix_hr_quiz_days_wh_date ON public.hr_quiz_days (warehouse_id, work_date);
CREATE OR REPLACE FUNCTION public.hr_quiz_scores(p_emps text[], p_from date, p_to date, p_streak int)
RETURNS TABLE (employee_id text, work_days int, done_days int, tested int, mastered int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH t AS (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today),
  e AS (SELECT x.id, x.warehouse_id FROM "Employee" x WHERE x.id = ANY (p_emps)),
  st AS (SELECT w.warehouse_id, (SELECT min(d.work_date) FROM hr_quiz_days d WHERE d.warehouse_id = w.warehouse_id) AS first_day
           FROM (SELECT DISTINCT warehouse_id FROM e WHERE warehouse_id IS NOT NULL) w),
  dil AS (
    SELECT e.id, count(*)::int AS work_days, count(*) FILTER (WHERE d.completed_at IS NOT NULL)::int AS done_days
      FROM e JOIN st ON st.warehouse_id = e.warehouse_id CROSS JOIN t
      JOIN "Attendance" a ON a.employee_id = e.id AND a.kind <> 'LEAVE' AND a.work_date BETWEEN greatest(p_from, st.first_day) AND least(p_to, t.today)
      LEFT JOIN hr_quiz_days d ON d.employee_id = e.id AND d.work_date = a.work_date
     WHERE a.work_date < t.today OR d.completed_at IS NOT NULL
     GROUP BY e.id),
  ans AS (
    SELECT d.employee_id AS emp, x->>'question_id' AS qid, count(*) AS n,
           (array_agg(coalesce((x->>'streak')::int, CASE WHEN (x->>'correct')::boolean THEN 1 ELSE 0 END) ORDER BY d.work_date DESC))[1] AS streak
      FROM hr_quiz_days d CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.answers) = 'array' THEN d.answers ELSE '[]'::jsonb END) x
     WHERE d.employee_id = ANY (p_emps) AND d.completed_at IS NOT NULL AND d.work_date BETWEEN p_to - 180 AND p_to
     GROUP BY 1, 2),
  mas AS (
    SELECT ans.emp, count(*)::int AS tested, count(*) FILTER (WHERE ans.streak >= p_streak)::int AS mastered
      FROM ans JOIN hr_rule_questions q ON q.id = ans.qid AND q.is_active
      JOIN hr_rules r ON r.id = q.rule_id AND r.is_active AND NOT r.is_draft
       AND (r.active_from IS NULL OR r.active_from <= p_to) AND (r.active_to IS NULL OR r.active_to >= least(p_to, (SELECT today FROM t)))
     WHERE ans.n >= p_streak OR ans.streak >= p_streak
     GROUP BY ans.emp)
  SELECT e.id, coalesce(dil.work_days, 0), coalesce(dil.done_days, 0), coalesce(mas.tested, 0), coalesce(mas.mastered, 0)
    FROM e LEFT JOIN dil ON dil.id = e.id LEFT JOIN mas ON mas.emp = e.id
   ORDER BY e.id
$$;
REVOKE ALL ON FUNCTION public.hr_quiz_scores(text[], date, date, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_quiz_scores(text[], date, date, int) TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
