-- BỘ QUY ĐỊNH SINH CÂU HỎI ÔN (23/12/2026) — docs/modules/hr_rules.md mục "Ý của quy định và bộ sinh câu".
-- Người quản lý khai Ý của quy định theo kiểu (con số / trường hợp / các bước / được–không được / ai phụ trách / câu tự viết); app sinh câu.
-- Một ý = một dòng hr_rule_questions (giữ nguyên lịch ôn từng ý, ưu tiên khi vi phạm); câu cụ thể đã phát lưu nguyên văn ở hr_quiz_days.items.
BEGIN;

-- 1. Phân loại quy định, kèm tỷ lệ câu trong một buổi ôn
CREATE TABLE IF NOT EXISTS public.hr_rule_categories (
  id              text PRIMARY KEY,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  weight          integer NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 100),   -- tỷ lệ câu; 0 = không giữ chỗ riêng
  sort_order      integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_rule_categories_name ON public.hr_rule_categories (lower(btrim(name)));
ALTER TABLE public.hr_rule_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hr_rule_categories FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.hr_rule_categories TO service_role;
INSERT INTO public.hr_rule_categories (id, name, weight, sort_order) VALUES
  ('hrc-an-toan', 'An toàn lao động', 2, 1), ('hrc-chuyen-mon', 'Chuyên môn', 2, 2), ('hrc-luu-y', 'Lưu ý quan trọng', 1, 3)
ON CONFLICT DO NOTHING;

-- 2. Quy định: loại, nháp, ngày hiệu lực, clip, chỗ còn chưa rõ
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS category_id text REFERENCES public.hr_rule_categories(id) ON DELETE SET NULL;
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS is_draft boolean NOT NULL DEFAULT false;
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS active_from date;
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS active_to date;
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS clip_url text CHECK (clip_url IS NULL OR (length(clip_url) <= 500 AND clip_url ~ '^https://'));
ALTER TABLE public.hr_rules ADD COLUMN IF NOT EXISTS review_note text CHECK (review_note IS NULL OR length(review_note) <= 1000);

-- 3. Ý của quy định. kind='manual' = câu tự viết (cột question/options/correct_index như cũ, nay tới 12 đáp án để rút).
ALTER TABLE public.hr_rule_questions ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'manual';
ALTER TABLE public.hr_rule_questions ADD COLUMN IF NOT EXISTS data jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.hr_rule_questions ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0;
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.hr_rule_questions'::regclass AND contype = 'c' AND conname NOT LIKE '%question_check%' LOOP
    IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid = 'public.hr_rule_questions'::regclass AND conname = c.conname)) LIKE '%options%' THEN
      EXECUTE format('ALTER TABLE public.hr_rule_questions DROP CONSTRAINT %I', c.conname);
    END IF;
  END LOOP;
END $$;
ALTER TABLE public.hr_rule_questions DROP CONSTRAINT IF EXISTS hr_rule_questions_kind_ok;
ALTER TABLE public.hr_rule_questions ADD CONSTRAINT hr_rule_questions_kind_ok CHECK (kind IN ('manual', 'number', 'cases', 'steps', 'dos', 'who'));
ALTER TABLE public.hr_rule_questions ADD CONSTRAINT hr_rule_questions_options_ok CHECK (
  jsonb_typeof(options) = 'array' AND (kind <> 'manual' OR (jsonb_array_length(options) BETWEEN 2 AND 12 AND correct_index < jsonb_array_length(options))));

-- 4. Câu đã phát (nguyên văn, đáp án đã đảo) + các cách hỏi gần đây của từng người
ALTER TABLE public.hr_quiz_days ADD COLUMN IF NOT EXISTS items jsonb;
ALTER TABLE public.hr_quiz_state ADD COLUMN IF NOT EXISTS recent text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.hr_save_rule(p jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := p->>'id'; v_ver int; q jsonb; v_qids text[]; v_i int := 0;
BEGIN
  IF v_id IS NULL OR btrim(coalesce(p->>'title', '')) = '' OR btrim(coalesce(p->>'body', '')) = '' THEN
    RAISE EXCEPTION 'KPI_BAD_INPUT: Thiếu tiêu đề hoặc nội dung quy định' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO hr_rules (id, title, body, version, warehouse_ids, job_title_ids, skill_ids, screen_key, reminder, is_active,
                        category_id, is_draft, active_from, active_to, clip_url, review_note, created_by_name, updated_by_name, updated_at)
  VALUES (v_id, btrim(p->>'title'), p->>'body', 1,
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'warehouse_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'job_title_ids', '[]'::jsonb))),
          ARRAY(SELECT jsonb_array_elements_text(coalesce(p->'skill_ids', '[]'::jsonb))),
          nullif(p->>'screen_key', ''), nullif(btrim(coalesce(p->>'reminder', '')), ''), coalesce((p->>'is_active')::boolean, true),
          nullif(p->>'category_id', ''), coalesce((p->>'is_draft')::boolean, false), nullif(p->>'active_from', '')::date, nullif(p->>'active_to', '')::date,
          nullif(btrim(coalesce(p->>'clip_url', '')), ''), nullif(btrim(coalesce(p->>'review_note', '')), ''),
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

CREATE OR REPLACE FUNCTION public.hr_quiz_submit(p_emp text, p_day date, p_wh text, p_qids text[], p_answers jsonb, p_correct int, p_states jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_done timestamptz; s jsonb;
BEGIN
  INSERT INTO hr_quiz_days (id, employee_id, work_date, warehouse_id, question_ids, updated_at)
  VALUES (gen_random_uuid()::text, p_emp, p_day, p_wh, p_qids, now())
  ON CONFLICT (employee_id, work_date) DO NOTHING;
  SELECT completed_at INTO v_done FROM hr_quiz_days WHERE employee_id = p_emp AND work_date = p_day FOR UPDATE;
  IF v_done IS NOT NULL THEN RETURN false; END IF;
  UPDATE hr_quiz_days SET question_ids = p_qids, answers = p_answers, asked = coalesce(array_length(p_qids, 1), 0), correct = p_correct,
         completed_at = now(), warehouse_id = coalesce(warehouse_id, p_wh), updated_at = now()
   WHERE employee_id = p_emp AND work_date = p_day;
  FOR s IN SELECT * FROM jsonb_array_elements(p_states) LOOP
    -- Ý vừa bị xoá khỏi quy định trong lúc nhân viên làm bài ⇒ bài vẫn được nhận, chỉ không còn lịch ôn để ghi
    INSERT INTO hr_quiz_state (employee_id, question_id, streak, next_due, priority, recent, last_at, updated_at)
    SELECT p_emp, q.id, (s->>'streak')::int, (s->>'next_due')::date, (s->>'priority')::boolean,
           ARRAY(SELECT jsonb_array_elements_text(coalesce(s->'recent', '[]'::jsonb))), now(), now()
      FROM hr_rule_questions q WHERE q.id = s->>'question_id'
    ON CONFLICT (employee_id, question_id) DO UPDATE SET streak = EXCLUDED.streak, next_due = EXCLUDED.next_due, priority = EXCLUDED.priority,
      recent = EXCLUDED.recent, last_at = now(), updated_at = now();
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.hr_quiz_submit(text, date, text, text[], jsonb, int, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_quiz_submit(text, date, text, text[], jsonb, int, jsonb) TO service_role;

-- 5. Mỗi buổi 5 câu (user duyệt 23/12), chỉ đổi bộ luật còn để mức mặc định cũ; sửa được ở KPI nhân viên → Cấu hình
UPDATE public.kpi_rulesets SET params = jsonb_set(params, '{quiz,per_shift}', '5'), updated_at = now() WHERE id IN ('kpi-rs-2026', 'kpi-rs-2027') AND params->'quiz'->>'per_shift' = '3';

COMMIT;
NOTIFY pgrst, 'reload schema';
