-- QUY ĐỊNH & KPI NHÂN VIÊN (19/12) — module Nhân sự mới, thay file Excel "KPI Kho BV 2026.xlsm".
--
-- User 18/12: nhân viên quên / sót / vi phạm quy định dù đã có trong nhóm chat và được đào tạo → sổ quy định + xác nhận đã đọc,
-- ôn đầu ca (chỉ nhắc, hiện trên chấm công), ghi lỗi / khen gắn quy định, KPI tháng · quý · năm trong app. User 19/12: "config dễ
-- dàng khi kpi thay đổi, chỉ hard code cái khung thôi" ⇒ KHUNG tính điểm nằm trong code (services/kpi/engine.ts, có test); MỌI con số
-- (mức lỗi và %, điểm khen, thưởng năng lực, KPI nhóm, khoản trừ quý/năm, mốc xếp loại, kỳ xếp loại chính thức, tái phạm, cố ý)
-- nằm trong `kpi_rulesets.params` theo tháng hiệu lực; tiêu chí + trọng số theo chức danh, nhóm + chỉ tiêu theo kho là bảng cấu hình.
-- Bảng tình huống user duyệt: https://claude.ai/artifact/HyAXbymurjXE4GezHxLoDc (mục A–H) · luật 2027: docs/modules/staff_kpi.md.
--
-- Khoá tháng là RÀO DB (trigger), không chỉ ở route: tháng đã chốt thì không ghi / sửa / xoá sự việc, thưởng, kết quả nhóm, loại trừ
-- của tháng đó — kể cả hai người bấm cùng lúc (chốt trong RPC khoá dòng tháng).
-- Bảng nghiệp vụ: realtime qua trg_wms_notify (event trigger tự gắn khi CREATE TABLE); RLS bật, 0 policy, anon/authenticated 0 quyền.

BEGIN;

-- ═══ 0. CÔNG TẮC THEO KHO ══════════════════════════════════════════════════════════════════════════════════════════
ALTER TABLE public."Warehouse" ADD COLUMN IF NOT EXISTS kpi_enabled boolean NOT NULL DEFAULT false;

-- ═══ 1. SỔ QUY ĐỊNH ════════════════════════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.hr_rules (
  id              text PRIMARY KEY,
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  warehouse_ids   text[] NOT NULL DEFAULT '{}',     -- rỗng = mọi kho đã bật module
  job_title_ids   text[] NOT NULL DEFAULT '{}',     -- rỗng = mọi chức danh
  screen_key      text CHECK (screen_key IS NULL OR length(screen_key) <= 60),   -- màn làm việc hiện dòng nhắc (B8)
  reminder        text CHECK (reminder IS NULL OR length(reminder) <= 160),
  is_active       boolean NOT NULL DEFAULT true,
  created_by_name text,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.hr_rules ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.hr_rule_acks (
  id          text PRIMARY KEY,
  rule_id     text NOT NULL REFERENCES public.hr_rules(id) ON DELETE CASCADE,
  version     integer NOT NULL,
  employee_id text NOT NULL REFERENCES public."Employee"(id) ON DELETE CASCADE,
  acked_at    timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, version, employee_id)
);
CREATE INDEX IF NOT EXISTS ix_hr_rule_acks_emp ON public.hr_rule_acks (employee_id);
ALTER TABLE public.hr_rule_acks ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.hr_rule_questions (
  id            text PRIMARY KEY,
  rule_id       text NOT NULL REFERENCES public.hr_rules(id) ON DELETE CASCADE,
  question      text NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 500),
  options       jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 6),
  correct_index integer NOT NULL CHECK (correct_index >= 0),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (correct_index < jsonb_array_length(options))
);
CREATE INDEX IF NOT EXISTS ix_hr_rule_questions_rule ON public.hr_rule_questions (rule_id);
ALTER TABLE public.hr_rule_questions ENABLE ROW LEVEL SECURITY;

-- Lịch ôn từng câu của từng người (giãn cách: sai → hỏi lại sớm, đúng liên tiếp → giãn dần; số ngày ở params.quiz)
CREATE TABLE IF NOT EXISTS public.hr_quiz_state (
  employee_id text NOT NULL REFERENCES public."Employee"(id) ON DELETE CASCADE,
  question_id text NOT NULL REFERENCES public.hr_rule_questions(id) ON DELETE CASCADE,
  streak      integer NOT NULL DEFAULT 0,
  next_due    date NOT NULL,
  priority    boolean NOT NULL DEFAULT false,      -- vừa bị ghi lỗi theo quy định này (C6): lên đầu tới khi đúng đủ số lần
  last_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, question_id)
);
CREATE INDEX IF NOT EXISTS ix_hr_quiz_state_due ON public.hr_quiz_state (employee_id, next_due);
ALTER TABLE public.hr_quiz_state ENABLE ROW LEVEL SECURITY;

-- Một buổi ôn của một người trong một ngày ca (cột "Ôn quy định" của bảng chấm công đọc bảng này)
CREATE TABLE IF NOT EXISTS public.hr_quiz_days (
  id           text PRIMARY KEY,
  employee_id  text NOT NULL REFERENCES public."Employee"(id) ON DELETE CASCADE,
  work_date    date NOT NULL,
  warehouse_id text,
  question_ids text[] NOT NULL DEFAULT '{}',
  answers      jsonb NOT NULL DEFAULT '{}'::jsonb,  -- { question_id: chosen_index }
  asked        integer NOT NULL DEFAULT 0,
  correct      integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS ix_hr_quiz_days_date ON public.hr_quiz_days (work_date);
ALTER TABLE public.hr_quiz_days ENABLE ROW LEVEL SECURITY;

-- ═══ 2. CẤU HÌNH KPI ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Bộ luật theo THÁNG HIỆU LỰC: tháng M dùng bộ có effective_from lớn nhất ≤ M. Tháng đã chốt giữ bản chụp ⇒ sửa luật không đổi quá khứ.
CREATE TABLE IF NOT EXISTS public.kpi_rulesets (
  id              text PRIMARY KEY,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  effective_from  text NOT NULL UNIQUE CHECK (effective_from ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  params          jsonb NOT NULL CHECK (jsonb_typeof(params) = 'object'),
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.kpi_rulesets ENABLE ROW LEVEL SECURITY;

-- Bảng tiêu chí: một bộ dùng chung cho nhiều chức danh (Thủ kho POSM chấm theo bộ Thủ kho TP — A4)
CREATE TABLE IF NOT EXISTS public.kpi_criteria_sets (
  id              text PRIMARY KEY,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  is_active       boolean NOT NULL DEFAULT true,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_kpi_criteria_sets_name ON public.kpi_criteria_sets (lower(btrim(name)));
ALTER TABLE public.kpi_criteria_sets ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.kpi_criteria_set_titles (
  job_title_id text PRIMARY KEY REFERENCES public."JobTitle"(id) ON DELETE CASCADE,
  set_id       text NOT NULL REFERENCES public.kpi_criteria_sets(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.kpi_criteria_set_titles ENABLE ROW LEVEL SECURITY;

-- Nhóm tiêu chí (Phối hợp · Quy trình · An toàn · 5S…) — trọng số TƯƠNG ĐỐI trong bộ; máy chia lại theo phần Tuân thủ (100 hoặc 100 − KPI nhóm)
CREATE TABLE IF NOT EXISTS public.kpi_criteria_groups (
  id          text PRIMARY KEY,
  set_id      text NOT NULL REFERENCES public.kpi_criteria_sets(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  weight      numeric NOT NULL CHECK (weight > 0 AND weight <= 100),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_kpi_criteria_groups_set ON public.kpi_criteria_groups (set_id);
ALTER TABLE public.kpi_criteria_groups ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.kpi_criteria (
  id            text PRIMARY KEY,
  group_id      text NOT NULL REFERENCES public.kpi_criteria_groups(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 400),
  default_level text NOT NULL CHECK (length(default_level) BETWEEN 1 AND 20),   -- mã mức cho lỗi VÔ Ý (D2), thuộc params.levels
  rule_id       text REFERENCES public.hr_rules(id) ON DELETE SET NULL,         -- B9: ghi lỗi → giao ôn lại đúng quy định này
  is_other      boolean NOT NULL DEFAULT false,                                 -- "khác": bắt buộc mô tả (D7)
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_kpi_criteria_group ON public.kpi_criteria (group_id);
ALTER TABLE public.kpi_criteria ENABLE ROW LEVEL SECURITY;

-- KPI nhóm theo kho: nhóm nào gồm chức danh nào, chỉ tiêu và mốc Đạt — chỉ tính cho người trong nhóm (E1–E9)
CREATE TABLE IF NOT EXISTS public.kpi_teams (
  id              text PRIMARY KEY,
  warehouse_id    text NOT NULL REFERENCES public."Warehouse"(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  is_active       boolean NOT NULL DEFAULT true,
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_kpi_teams_name ON public.kpi_teams (warehouse_id, lower(btrim(name)));
ALTER TABLE public.kpi_teams ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.kpi_team_titles (
  warehouse_id text NOT NULL,
  job_title_id text NOT NULL REFERENCES public."JobTitle"(id) ON DELETE CASCADE,
  team_id      text NOT NULL REFERENCES public.kpi_teams(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (warehouse_id, job_title_id)          -- một chức danh chỉ thuộc MỘT nhóm trong một kho (E1)
);
CREATE INDEX IF NOT EXISTS ix_kpi_team_titles_team ON public.kpi_team_titles (team_id);
ALTER TABLE public.kpi_team_titles ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.kpi_team_metrics (
  id          text PRIMARY KEY,
  team_id     text NOT NULL REFERENCES public.kpi_teams(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  unit        text CHECK (unit IS NULL OR length(unit) <= 20),
  op          text NOT NULL CHECK (op IN ('le', 'lt', 'ge', 'gt')),
  threshold   numeric NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_kpi_team_metrics_team ON public.kpi_team_metrics (team_id);
ALTER TABLE public.kpi_team_metrics ENABLE ROW LEVEL SECURITY;

-- ═══ 3. SỐ LIỆU THÁNG ══════════════════════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.kpi_months (
  id              text PRIMARY KEY,
  warehouse_id    text NOT NULL REFERENCES public."Warehouse"(id) ON DELETE CASCADE,
  month           text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by_name  text,
  closed_at       timestamptz,
  reopen_log      jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{at, by, reason}] — F10: ai mở lại, lúc nào, vì sao
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (warehouse_id, month)
);
ALTER TABLE public.kpi_months ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.kpi_team_results (
  id              text PRIMARY KEY,
  team_id         text NOT NULL REFERENCES public.kpi_teams(id) ON DELETE CASCADE,
  warehouse_id    text NOT NULL,
  month           text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  "values"        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { metric_id: số đã nhập }
  met             boolean NOT NULL,
  note            text CHECK (note IS NULL OR length(note) <= 500),
  entered_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, month)
);
CREATE INDEX IF NOT EXISTS ix_kpi_team_results_wh ON public.kpi_team_results (warehouse_id, month);
ALTER TABLE public.kpi_team_results ENABLE ROW LEVEL SECURITY;

-- Sổ sự việc: lỗi và khen. Ảnh chụp tên tiêu chí / nhóm lúc ghi để sửa danh mục sau này không đổi lịch sử.
CREATE TABLE IF NOT EXISTS public.kpi_events (
  id               text PRIMARY KEY,
  employee_id      text NOT NULL REFERENCES public."Employee"(id),
  warehouse_id     text NOT NULL,
  event_date       date NOT NULL,
  month            text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  kind             text NOT NULL CHECK (kind IN ('violation', 'commend')),
  criterion_id     text REFERENCES public.kpi_criteria(id) ON DELETE SET NULL,
  criterion_name   text,
  group_id         text,
  group_name       text,
  rule_id          text REFERENCES public.hr_rules(id) ON DELETE SET NULL,
  level_code       text,                                   -- violation: mã mức trong params.levels
  suggested_level  text,
  intentional      boolean NOT NULL DEFAULT false,
  repeat_index     integer NOT NULL DEFAULT 1 CHECK (repeat_index >= 1),
  override_reason  text CHECK (override_reason IS NULL OR length(override_reason) <= 500),
  description      text CHECK (description IS NULL OR length(description) <= 2000),
  photo_path       text CHECK (photo_path IS NULL OR length(photo_path) <= 300),
  status           text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by_name  text,
  decided_at       timestamptz,
  decision_note    text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  feedback         text CHECK (feedback IS NULL OR length(feedback) <= 2000),
  feedback_at      timestamptz,
  batch_id         text,                                   -- D8: một sự việc nhiều người
  source           text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'import')),
  created_by       text,
  created_by_name  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (month = to_char(event_date, 'YYYY-MM')),
  CHECK (kind = 'commend' OR level_code IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_kpi_events_wh_month ON public.kpi_events (warehouse_id, month);
CREATE INDEX IF NOT EXISTS ix_kpi_events_emp_date ON public.kpi_events (employee_id, event_date);
CREATE INDEX IF NOT EXISTS ix_kpi_events_pending ON public.kpi_events (warehouse_id) WHERE status = 'pending';
ALTER TABLE public.kpi_events ENABLE ROW LEVEL SECURITY;

-- Thưởng năng lực tháng: items = [{code, example}] theo params.bonus.criteria; points do máy tính lúc lưu (E10–E14)
CREATE TABLE IF NOT EXISTS public.kpi_bonus (
  id             text PRIMARY KEY,
  employee_id    text NOT NULL REFERENCES public."Employee"(id) ON DELETE CASCADE,
  warehouse_id   text NOT NULL,
  month          text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  items          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(items) = 'array'),
  points         numeric NOT NULL DEFAULT 0 CHECK (points >= 0 AND points <= 100),
  scored_by_name text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, month)
);
CREATE INDEX IF NOT EXISTS ix_kpi_bonus_wh_month ON public.kpi_bonus (warehouse_id, month);
ALTER TABLE public.kpi_bonus ENABLE ROW LEVEL SECURITY;

-- Không chấm tháng này (A6: nghỉ trọn tháng) — tháng đó không có điểm, không vào trung bình quý / năm
CREATE TABLE IF NOT EXISTS public.kpi_month_exclusions (
  employee_id     text NOT NULL REFERENCES public."Employee"(id) ON DELETE CASCADE,
  month           text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  warehouse_id    text NOT NULL,
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, month)
);
ALTER TABLE public.kpi_month_exclusions ENABLE ROW LEVEL SECURITY;

-- Bản chụp điểm lúc chốt tháng (F9) — nguồn duy nhất của điểm quý / năm / xếp hạng chính thức
CREATE TABLE IF NOT EXISTS public.kpi_month_scores (
  id              text PRIMARY KEY,
  warehouse_id    text NOT NULL,
  month           text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  employee_id     text NOT NULL REFERENCES public."Employee"(id),
  job_title_id    text,
  criteria_set_id text,
  team_id         text,
  ruleset_id      text,
  total           numeric NOT NULL,
  breakdown       jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, month)
);
CREATE INDEX IF NOT EXISTS ix_kpi_month_scores_wh ON public.kpi_month_scores (warehouse_id, month);
ALTER TABLE public.kpi_month_scores ENABLE ROW LEVEL SECURITY;

-- ═══ 4. RÀO THÁNG ĐÃ CHỐT ═════════════════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.kpi_month_closed(p_wh text, p_month text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM kpi_months WHERE warehouse_id = p_wh AND month = p_month AND status = 'closed')
$$;

CREATE OR REPLACE FUNCTION public.kpi_guard_closed_month() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP <> 'DELETE' AND kpi_month_closed(NEW.warehouse_id, NEW.month) THEN
    RAISE EXCEPTION 'KPI_MONTH_CLOSED: Tháng % đã chốt — mở lại tháng đó trước khi sửa', NEW.month USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP <> 'INSERT' AND kpi_month_closed(OLD.warehouse_id, OLD.month) THEN
    RAISE EXCEPTION 'KPI_MONTH_CLOSED: Tháng % đã chốt — mở lại tháng đó trước khi sửa', OLD.month USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_kpi_guard_events ON public.kpi_events;
CREATE TRIGGER trg_kpi_guard_events BEFORE INSERT OR UPDATE OR DELETE ON public.kpi_events
  FOR EACH ROW EXECUTE FUNCTION public.kpi_guard_closed_month();
DROP TRIGGER IF EXISTS trg_kpi_guard_bonus ON public.kpi_bonus;
CREATE TRIGGER trg_kpi_guard_bonus BEFORE INSERT OR UPDATE OR DELETE ON public.kpi_bonus
  FOR EACH ROW EXECUTE FUNCTION public.kpi_guard_closed_month();
DROP TRIGGER IF EXISTS trg_kpi_guard_team_results ON public.kpi_team_results;
CREATE TRIGGER trg_kpi_guard_team_results BEFORE INSERT OR UPDATE OR DELETE ON public.kpi_team_results
  FOR EACH ROW EXECUTE FUNCTION public.kpi_guard_closed_month();
DROP TRIGGER IF EXISTS trg_kpi_guard_exclusions ON public.kpi_month_exclusions;
CREATE TRIGGER trg_kpi_guard_exclusions BEFORE INSERT OR UPDATE OR DELETE ON public.kpi_month_exclusions
  FOR EACH ROW EXECUTE FUNCTION public.kpi_guard_closed_month();

-- ═══ 5. CHỐT / MỞ LẠI THÁNG — MỘT GIAO DỊCH, KHOÁ DÒNG THÁNG ═══════════════════════════════════════════════════════
-- Backend tính điểm bằng engine (khung trong code) rồi gửi bản chụp; RPC kiểm lại các điều kiện chặn TRONG khoá: còn lỗi chờ duyệt (E13)
-- hay còn nhóm thiếu kết quả (E6) thì không chốt. Hai người bấm chốt cùng lúc: người sau nhận ALREADY_CLOSED.
CREATE OR REPLACE FUNCTION public.kpi_close_month(p_wh text, p_month text, p_scores jsonb, p_by text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; v_n int; v_missing text;
BEGIN
  INSERT INTO kpi_months (id, warehouse_id, month, status, updated_at)
  VALUES (gen_random_uuid()::text, p_wh, p_month, 'open', now())
  ON CONFLICT (warehouse_id, month) DO NOTHING;
  SELECT status INTO v_status FROM kpi_months WHERE warehouse_id = p_wh AND month = p_month FOR UPDATE;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'KPI_ALREADY_CLOSED: Tháng % đã được chốt', p_month USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM kpi_events WHERE warehouse_id = p_wh AND month = p_month AND status = 'pending') THEN
    RAISE EXCEPTION 'KPI_PENDING_EVENTS: Còn lỗi / khen chờ duyệt trong tháng % — duyệt hoặc từ chối hết rồi chốt', p_month USING ERRCODE = 'P0001';
  END IF;
  SELECT string_agg(t.name, ', ' ORDER BY t.name) INTO v_missing
    FROM kpi_teams t
   WHERE t.warehouse_id = p_wh AND t.is_active
     AND EXISTS (SELECT 1 FROM kpi_team_titles tt WHERE tt.team_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM kpi_team_results r WHERE r.team_id = t.id AND r.month = p_month);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'KPI_TEAM_RESULT_MISSING: Chưa nhập kết quả KPI nhóm tháng %: %', p_month, v_missing USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM kpi_month_scores WHERE warehouse_id = p_wh AND month = p_month;
  INSERT INTO kpi_month_scores (id, warehouse_id, month, employee_id, job_title_id, criteria_set_id, team_id, ruleset_id, total, breakdown, updated_at)
  SELECT gen_random_uuid()::text, p_wh, p_month, s->>'employee_id', s->>'job_title_id', s->>'criteria_set_id', s->>'team_id', s->>'ruleset_id',
         (s->>'total')::numeric, s->'breakdown', now()
    FROM jsonb_array_elements(p_scores) s;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE kpi_months SET status = 'closed', closed_by_name = p_by, closed_at = now(), updated_at = now()
   WHERE warehouse_id = p_wh AND month = p_month;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION public.kpi_reopen_month(p_wh text, p_month text, p_reason text, p_by text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM kpi_months WHERE warehouse_id = p_wh AND month = p_month FOR UPDATE;
  IF v_status IS DISTINCT FROM 'closed' THEN
    RAISE EXCEPTION 'KPI_NOT_CLOSED: Tháng % chưa chốt', p_month USING ERRCODE = 'P0001';
  END IF;
  UPDATE kpi_months
     SET status = 'open', closed_by_name = NULL, closed_at = NULL, updated_at = now(),
         reopen_log = reopen_log || jsonb_build_array(jsonb_build_object('at', now(), 'by', p_by, 'reason', p_reason))
   WHERE warehouse_id = p_wh AND month = p_month;
  -- Bản chụp cũ giữ tới khi chốt lại (quý / năm vẫn đọc được, đánh dấu tạm tính ở backend vì tháng đang mở)
END $$;

REVOKE ALL ON FUNCTION public.kpi_close_month(text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kpi_close_month(text, text, jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.kpi_reopen_month(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kpi_reopen_month(text, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.kpi_guard_closed_month() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kpi_month_closed(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kpi_month_closed(text, text) TO service_role;

-- ═══ 6. QUYỀN TRÊN BẢNG ═══════════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_rules','hr_rule_acks','hr_rule_questions','hr_quiz_state','hr_quiz_days','kpi_rulesets','kpi_criteria_sets',
    'kpi_criteria_set_titles','kpi_criteria_groups','kpi_criteria','kpi_teams','kpi_team_titles','kpi_team_metrics','kpi_months',
    'kpi_team_results','kpi_events','kpi_bonus','kpi_month_exclusions','kpi_month_scores'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END $$;
-- Bảng nội bộ (lịch ôn từng câu) không cần tín hiệu realtime
DROP TRIGGER IF EXISTS trg_wms_notify ON public.hr_quiz_state;

-- ═══ 7. BỘ LUẬT MẶC ĐỊNH — số liệu theo file 2026 và tài liệu KPI 2027 user chốt 18/12 (sửa được trong app) ═══════════
INSERT INTO public.kpi_rulesets (id, name, effective_from, params, updated_at) VALUES
('kpi-rs-2026', 'Luật 2026 (file Excel)', '2026-01', $j${
  "levels": [
    {"code": "NN", "name": "Nhắc nhở", "pct": 10, "needs_approval": false},
    {"code": "PB", "name": "Phê bình", "pct": 20, "needs_approval": false},
    {"code": "HB", "name": "Xem xét hạ B", "pct": 50, "needs_approval": true},
    {"code": "HC", "name": "Xem xét hạ C", "pct": 100, "needs_approval": true}
  ],
  "escalation": {"intentional_steps": 0, "repeat_window_days": 0, "repeat_steps": 0},
  "commend": {"points": 10, "max_per_month": 99, "needs_approval": true, "reasons": []},
  "team_points": 10,
  "bonus": {"mode": "flat", "flat_points": 0.5, "criteria": [], "points_each": 1, "max_points": 0.5,
            "requires_no_violation": true, "requires_team_met": true, "allow_with_commend": false},
  "period": {"deduction_mode": "tiers", "per_occurrence": {"HB": 8, "HC": 16},
             "tiers": [{"requires": ["HB", "HC"], "amount": 16}, {"requires": ["HB"], "amount": 8}],
             "commend_offset": 8},
  "rating": [{"grade": 5, "min": 105, "inclusive": false}, {"grade": 4, "min": 100, "inclusive": false},
             {"grade": 3, "min": 90, "inclusive": true}, {"grade": 2, "min": 80, "inclusive": true}],
  "official_period": "year",
  "feedback_days": 3,
  "quiz": {"per_shift": 3, "wrong_retry_days": 2, "spacing_days": [7, 30], "priority_correct_needed": 2}
}$j$::jsonb, now()),
('kpi-rs-2027', 'Luật 2027', '2027-01', $j${
  "levels": [
    {"code": "NN", "name": "Nhắc nhở", "pct": 10, "needs_approval": false},
    {"code": "PB", "name": "Phê bình", "pct": 20, "needs_approval": false},
    {"code": "HB", "name": "Xem xét hạ B", "pct": 50, "needs_approval": true},
    {"code": "HC", "name": "Xem xét hạ C", "pct": 100, "needs_approval": true}
  ],
  "escalation": {"intentional_steps": 1, "repeat_window_days": 90, "repeat_steps": 1},
  "commend": {"points": 10, "max_per_month": 1, "needs_approval": true, "reasons": []},
  "team_points": 10,
  "bonus": {"mode": "criteria", "flat_points": 0.5, "points_each": 1, "max_points": 5,
            "criteria": [
              {"code": "FAST", "name": "Nhanh"}, {"code": "ACCURATE", "name": "Chính xác"}, {"code": "MULTI", "name": "Đa năng"},
              {"code": "COACH", "name": "Kèm cặp"}, {"code": "PROACTIVE", "name": "Chủ động"}
            ],
            "requires_no_violation": true, "requires_team_met": true, "allow_with_commend": true},
  "period": {"deduction_mode": "per_occurrence", "per_occurrence": {"HB": 8, "HC": 16},
             "tiers": [{"requires": ["HB", "HC"], "amount": 16}, {"requires": ["HB"], "amount": 8}],
             "commend_offset": 8},
  "rating": [{"grade": 5, "min": 105, "inclusive": false}, {"grade": 4, "min": 100, "inclusive": false},
             {"grade": 3, "min": 90, "inclusive": true}, {"grade": 2, "min": 80, "inclusive": true}],
  "official_period": "year",
  "feedback_days": 3,
  "quiz": {"per_shift": 3, "wrong_retry_days": 2, "spacing_days": [7, 30], "priority_correct_needed": 2}
}$j$::jsonb, now())
ON CONFLICT (id) DO NOTHING;

-- ═══ 8. CẤP QUYỀN CHO CHỨC DANH — theo năng lực sẵn có, không so tên tiếng Việt ═════════════════════════════════════
-- Người đang duyệt nghỉ phép (tổ trưởng, giám sát, quản lý): xem KPI kho, ghi lỗi / khen, xem báo cáo quy định.
-- Thêm "sửa công" (quản lý trực tiếp bảng công): duyệt, chấm thưởng năng lực, nhập KPI nhóm, chốt tháng, xuất Excel, viết quy định.
-- Thêm "phân quyền" (quản lý cấp trên): mở lại tháng, cấu hình luật / tiêu chí / nhóm. User chỉnh tiếp ở Quản lý người dùng.
CREATE OR REPLACE FUNCTION pg_temp.kpi_add_perm(p_jt text, p_module text, p_actions text[]) RETURNS void LANGUAGE sql AS $f$
  UPDATE "JobTitle"
     SET module_permissions = jsonb_set(COALESCE(module_permissions, '{}'::jsonb), ARRAY[p_module],
           (SELECT to_jsonb(array_agg(DISTINCT a ORDER BY a)) FROM (
              SELECT jsonb_array_elements_text(COALESCE(module_permissions->p_module, '[]'::jsonb)) AS a
              UNION SELECT unnest(p_actions)) x)),
         updated_at = now()
   WHERE id = p_jt
$f$;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, module_permissions mp FROM "JobTitle" WHERE is_active AND module_permissions->'leave' ? 'approve' LOOP
    PERFORM pg_temp.kpi_add_perm(r.id, 'staff_kpi', ARRAY['view', 'log']);
    PERFORM pg_temp.kpi_add_perm(r.id, 'hr_rules', ARRAY['report']);
    IF r.mp->'attendance' ? 'edit' THEN
      PERFORM pg_temp.kpi_add_perm(r.id, 'staff_kpi', ARRAY['approve', 'score_bonus', 'team_result', 'close_month', 'export']);
      PERFORM pg_temp.kpi_add_perm(r.id, 'hr_rules', ARRAY['manage']);
    END IF;
    IF r.mp->'user_admin' ? 'manage_roles' THEN
      PERFORM pg_temp.kpi_add_perm(r.id, 'staff_kpi', ARRAY['reopen_month', 'configure']);
    END IF;
  END LOOP;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';
