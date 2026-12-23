-- ============================================================================
-- CHỐNG GHI HAI LẦN KHI BẤM LẠI SAU RỚT MẠNG (23/12/2026, đợt "mất mạng và bấm lặp")
-- Máy chủ ghi xong mà điện thoại không nhận được trả lời ⇒ người dùng bấm lại ⇒ phiếu thứ hai / số lượng cộng hai lần.
-- Mỗi lệnh ghi mang một mã lượt gửi (header X-Idem-Key); gửi lại cùng mã thì nhận lại trả lời cũ, không chạy lần hai.
-- api_retry_begin: 'new' = được chạy · 'done' = đã xong, kèm trả lời cũ · 'running' = lượt trước đang chạy ·
--                  'unknown' = lượt trước bỏ dở quá 90 giây (máy chủ bị cắt giữa chừng) · 'mismatch' = mã của người / cửa khác.
-- api_retry_end:   2xx ⇒ giữ trả lời để phát lại; còn lại ⇒ xoá dòng để lượt gửi lại được chạy thật.
-- Bảng phụ trợ, tự dọn sau 1 ngày; không có trigger realtime. RLS bật, không policy: chỉ service role.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.api_retry_guard (
  key        uuid        PRIMARY KEY,
  user_id    text        NOT NULL,
  route      text        NOT NULL,
  status     integer,
  response   jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_api_retry_guard_created ON public.api_retry_guard (created_at);
ALTER TABLE public.api_retry_guard ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_retry_guard FROM anon, authenticated;
DROP TRIGGER IF EXISTS trg_wms_notify ON public.api_retry_guard;

CREATE OR REPLACE FUNCTION public.api_retry_begin(p_key uuid, p_user text, p_route text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r public.api_retry_guard;
BEGIN
  IF random() < 0.01 THEN
    DELETE FROM public.api_retry_guard WHERE created_at < now() - interval '1 day';
  END IF;
  INSERT INTO public.api_retry_guard(key, user_id, route) VALUES (p_key, p_user, p_route) ON CONFLICT (key) DO NOTHING;
  IF FOUND THEN RETURN jsonb_build_object('state', 'new'); END IF;
  SELECT * INTO r FROM public.api_retry_guard WHERE key = p_key;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'running'); END IF;   -- lượt trước vừa bị từ chối và xoá dòng: chờ gửi lại
  IF r.user_id <> p_user OR r.route <> p_route THEN RETURN jsonb_build_object('state', 'mismatch'); END IF;
  IF r.status IS NOT NULL THEN RETURN jsonb_build_object('state', 'done', 'status', r.status, 'response', r.response); END IF;
  RETURN jsonb_build_object('state', CASE WHEN r.created_at < now() - interval '90 seconds' THEN 'unknown' ELSE 'running' END);
END $$;

CREATE OR REPLACE FUNCTION public.api_retry_end(p_key uuid, p_user text, p_status integer, p_response jsonb)
RETURNS void LANGUAGE sql SET search_path = public AS $$
  WITH del AS (DELETE FROM public.api_retry_guard WHERE key = p_key AND user_id = p_user AND p_status >= 300)
  UPDATE public.api_retry_guard SET status = p_status, response = p_response WHERE key = p_key AND user_id = p_user AND p_status < 300;
$$;
REVOKE ALL ON FUNCTION public.api_retry_begin(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.api_retry_end(uuid, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_retry_begin(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.api_retry_end(uuid, text, integer, jsonb) TO service_role;
GRANT ALL ON public.api_retry_guard TO service_role;
