-- 30/12/2026 — MODULE AUTOMATION, tab "Máy quấn". User: "tạo cho tôi 1 module riêng là Automation, mỗi tab là nơi chứa kết quả của 1 module
-- dùng tới camera. Kết quả của Máy quấn vào tab máy quấn, phân rã tem QR để ra được Mã, date, thời gian…, có bộ filter để tra cứu.
-- Mục đích là xem được các chu kỳ ra được bao nhiêu hàng mà không cần phải đi đếm nữa."
--
-- Máy tính cắm camera gửi mỗi lượt quấn MỘT dòng qua cổng tích hợp (khoá riêng, scope automation:write). Dòng đã ghi thì không sửa (gửi lại vô hại).
-- Ảnh KHÔNG lên đây, chỉ nằm ở máy cắm camera. Bảng này chỉ GHI NHẬN: không đụng tồn kho, phiếu nhập, sổ đóng gói.
-- codes = mảng tem của lượt, đã tách sẵn: {t: nguyên văn, r: own|other|unsure, v: đúng mẫu tem, n: số lần đọc, prev: lần trước qua bàn,
--          mat, nsx, exp, cyc, mc, seq, no, nm, lot}. Khoá để ngắn vì mỗi năm có thể tới vài trăm nghìn dòng.
BEGIN;

CREATE TABLE IF NOT EXISTS public.automation_wrap_passes (
  id           uuid PRIMARY KEY,
  station_code text NOT NULL,
  source_key   text NOT NULL,                                          -- số lượt ở máy cắm camera
  warehouse_id text NOT NULL REFERENCES public."Warehouse"(id),
  day          date NOT NULL,                                          -- ngày Việt Nam của giờ vào
  start_at     timestamptz NOT NULL,
  end_at       timestamptz NOT NULL,
  result       text NOT NULL CHECK (result IN ('ok', 'none', 'again', 'multi', 'gap')),   -- gap = quãng máy không theo dõi
  codes        jsonb NOT NULL DEFAULT '[]',
  spin_ms      integer,
  n_photos     smallint,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL,
  CONSTRAINT uq_automation_wrap_source UNIQUE (station_code, source_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_wrap_day ON public.automation_wrap_passes (day DESC, start_at DESC);
ALTER TABLE public.automation_wrap_passes ENABLE ROW LEVEL SECURITY;

-- Một lời gọi cho cả màn: dòng của trang + dải tổng + lựa chọn của bộ lọc.
--   p_view 'cycles': mỗi (kho · NSX · mã · chu kỳ) một dòng, kèm từng máy · 'passes': mỗi lượt quấn một dòng.
--   Số pallet = số TEM KHÁC NHAU là tem của pallet: quấn lại không tính hai lần, tem dính thêm không tính.
--   unsure = tem trên pallet nhiều tem mà máy không biết tem nào đúng, và mã đó chưa có lượt nào rõ ràng.
--   Số pallet nhảy cóc (missing) tính theo từng máy, giữa số nhỏ nhất và lớn nhất đã thấy trong khoảng ngày lọc.
CREATE OR REPLACE FUNCTION public.automation_wrap_report(
  p_view text, p_wh_scope text[], p_warehouse_ids text[], p_from date, p_to date, p_nsx_from date, p_nsx_to date,
  p_materials text[], p_cycles text[], p_machines text[], p_results text[], p_search text, p_offset int, p_limit int)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan' AS $$
DECLARE
  v_out jsonb;
  s text := NULLIF(btrim(p_search), '');
  v_like text := '%' || like_esc(s) || '%';
  by_code boolean := s IS NOT NULL OR p_materials IS NOT NULL OR p_cycles IS NOT NULL OR p_machines IS NOT NULL OR p_nsx_from IS NOT NULL OR p_nsx_to IS NOT NULL;
BEGIN
  WITH f AS MATERIALIZED (
    SELECT w.* FROM automation_wrap_passes w
     WHERE (p_wh_scope IS NULL OR w.warehouse_id = ANY (p_wh_scope))
       AND (p_warehouse_ids IS NULL OR w.warehouse_id = ANY (p_warehouse_ids))
       AND (p_from IS NULL OR w.day >= p_from) AND (p_to IS NULL OR w.day <= p_to)
  ), allc AS MATERIALIZED (
    SELECT f.id, f.warehouse_id, f.start_at, f.end_at, c->>'t' AS t, c->>'r' AS r, COALESCE((c->>'v')::boolean, false) AS v,
           c->>'mat' AS mat, (c->>'nsx')::date AS nsx, COALESCE(c->>'cyc', '') AS cyc, COALESCE(c->>'mc', '') AS mc, (c->>'no')::int AS no
      FROM f CROSS JOIN LATERAL jsonb_array_elements(f.codes) c
  ), names AS MATERIALIZED (
    SELECT m.material_code, m.short_name FROM "Material" m WHERE m.material_code IN (SELECT DISTINCT mat FROM allc WHERE v)
  ), c AS MATERIALIZED (
    SELECT a.* FROM allc a LEFT JOIN names n ON n.material_code = a.mat
     WHERE (p_materials IS NULL OR a.mat = ANY (p_materials)) AND (p_cycles IS NULL OR a.cyc = ANY (p_cycles)) AND (p_machines IS NULL OR a.mc = ANY (p_machines))
       AND (p_nsx_from IS NULL OR a.nsx >= p_nsx_from) AND (p_nsx_to IS NULL OR a.nsx <= p_nsx_to)
       AND (s IS NULL OR a.mat ILIKE v_like OR n.short_name ILIKE v_like OR (p_view = 'passes' AND a.t ILIKE v_like))
  ), own AS MATERIALIZED (
    SELECT DISTINCT t FROM c WHERE v AND r = 'own'
  ), mach AS (                                                         -- một máy của một chu kỳ
    SELECT warehouse_id, nsx, mat, cyc, mc,
           count(DISTINCT t) FILTER (WHERE r = 'own')::int AS pallets,
           count(DISTINCT t) FILTER (WHERE r = 'unsure' AND t NOT IN (SELECT t FROM own))::int AS unsure,
           min(no) FILTER (WHERE r <> 'other') AS lo, max(no) FILTER (WHERE r <> 'other') AS hi, array_agg(DISTINCT no) FILTER (WHERE no IS NOT NULL) AS seen,
           min(start_at) FILTER (WHERE r <> 'other') AS first_at, max(end_at) FILTER (WHERE r <> 'other') AS last_at
      FROM c WHERE v GROUP BY 1, 2, 3, 4, 5 HAVING bool_or(r <> 'other')
  ), mach2 AS (
    SELECT m.*, g.miss FROM mach m
      LEFT JOIN LATERAL (SELECT array_agg(x ORDER BY x) AS miss FROM generate_series(m.lo, CASE WHEN m.hi - m.lo < 2000 THEN m.hi ELSE m.lo END) x WHERE NOT x = ANY (m.seen)) g ON true
  ), cyc AS MATERIALIZED (
    SELECT warehouse_id, nsx, mat, cyc, sum(pallets)::int AS pallets, sum(unsure)::int AS unsure, sum(COALESCE(cardinality(miss), 0))::int AS missing,
           min(first_at) AS first_at, max(last_at) AS last_at,
           jsonb_agg(jsonb_build_object('mc', mc, 'pallets', pallets, 'unsure', unsure, 'lo', lo, 'hi', hi, 'missing', COALESCE(cardinality(miss), 0),
                                        'miss', to_jsonb(miss[1:60]), 'first_at', first_at, 'last_at', last_at) ORDER BY mc) AS machines
      FROM mach2 GROUP BY 1, 2, 3, 4
  ), p AS MATERIALIZED (
    SELECT f.* FROM f
     WHERE p_view = 'passes' AND (p_results IS NULL OR f.result = ANY (p_results)) AND (NOT by_code OR f.id IN (SELECT id FROM c))
  )
  SELECT jsonb_build_object(
    'total', CASE WHEN p_view = 'passes' THEN (SELECT count(*) FROM p) ELSE (SELECT count(*) FROM cyc) END,
    'rows', COALESCE(CASE WHEN p_view = 'passes' THEN
        (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.start_at DESC, x.id) FROM (
          SELECT id, station_code, source_key, warehouse_id, start_at, end_at, result, codes, spin_ms, n_photos, note FROM p ORDER BY start_at DESC, id OFFSET p_offset LIMIT p_limit) x)
      ELSE
        (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.last_at DESC, x.warehouse_id, x.nsx, x.mat, x.cyc) FROM (
          SELECT * FROM cyc ORDER BY last_at DESC, warehouse_id, nsx, mat, cyc OFFSET p_offset LIMIT p_limit) x)
      END, '[]'::jsonb),
    'cycles',  (SELECT count(*) FROM cyc),
    'pallets', (SELECT COALESCE(sum(pallets), 0) FROM cyc),
    'missing', (SELECT COALESCE(sum(missing), 0) FROM cyc),
    'by_mat',  COALESCE((SELECT jsonb_agg(jsonb_build_object('warehouse_id', warehouse_id, 'mat', mat, 'pallets', n)) FROM (SELECT warehouse_id, mat, sum(pallets)::int AS n FROM cyc GROUP BY 1, 2) z), '[]'::jsonb),
    -- Lượt không quy được về chu kỳ nào: không đọc được tem, tem sai mẫu, hoặc nhiều tem mà chưa rõ tem nào đúng. Không theo bộ lọc mã / chu kỳ vì máy không biết.
    'turns',   (SELECT count(*) FROM f WHERE result <> 'gap'),
    'none',    (SELECT count(*) FROM f WHERE result = 'none'),
    'unsure',  (SELECT count(*) FROM f WHERE result NOT IN ('gap', 'none') AND NOT EXISTS (SELECT 1 FROM allc a WHERE a.id = f.id AND a.v AND a.r = 'own')),
    'blind_ms', (SELECT COALESCE(sum(extract(epoch FROM end_at - start_at) * 1000), 0)::bigint FROM f WHERE result = 'gap'),
    'facets',  jsonb_build_object(
      'materials', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', d.mat, 'name', n.short_name) ORDER BY d.mat) FROM (SELECT DISTINCT mat FROM allc WHERE v) d LEFT JOIN names n ON n.material_code = d.mat), '[]'::jsonb),
      'cycles',    COALESCE((SELECT jsonb_agg(d.cyc ORDER BY length(d.cyc), d.cyc) FROM (SELECT DISTINCT cyc FROM allc WHERE v AND cyc <> '') d), '[]'::jsonb),
      'machines',  COALESCE((SELECT jsonb_agg(d.mc ORDER BY d.mc) FROM (SELECT DISTINCT mc FROM allc WHERE v AND mc <> '') d), '[]'::jsonb))
  ) INTO v_out;
  RETURN v_out;
END $$;

-- Sổ ghi nhận, lớn dần theo năm ⇒ đăng ký hạn giữ (cờ retention_days.logs, mặc định giữ mãi)
CREATE OR REPLACE FUNCTION public.archive_spec(p_table text, OUT time_col text, OUT cond text)
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE p_table
    WHEN 'outbound_events'     THEN time_col := 'created_at';  cond := $c$event_type NOT IN ('QTY_REDUCED', 'QTY_REDUCED_TO_ACTUAL')$c$;  -- service_level dựng nhu cầu gốc từ đây
    WHEN 'admin_audit_events'  THEN time_col := 'created_at';  cond := 'true';
    WHEN 'alert_events'        THEN time_col := 'resolved_at'; cond := 'resolved_at IS NOT NULL';                                     -- chỉ cảnh báo đã đóng
    WHEN 'erp_outbound_orders' THEN time_col := 'created_at';  cond := 'true';
    WHEN 'erp_so_lines'        THEN time_col := 'created_at';  cond := 'true';
    WHEN 'erp_od_versions'     THEN time_col := 'created_at';  cond := 'true';
    WHEN 'automation_wrap_passes' THEN time_col := 'created_at'; cond := 'true';
    ELSE RAISE EXCEPTION 'ARCHIVE_TABLE_NOT_ALLOWED: %', p_table;
  END CASE;
END $$;

-- Quyền: ai đang xem được Sổ đóng gói thì xem được (cùng việc: biết xưởng ra bao nhiêu pallet), ai xuất được Sổ đóng gói ra Excel thì xuất được.
-- Chỉ điền cho chức danh chưa có key, admin đã tự cấp thì không đè.
UPDATE public."JobTitle" j
   SET module_permissions = jsonb_set(j.module_permissions, '{automation}',
         to_jsonb(ARRAY['view'] || CASE WHEN j.module_permissions->'packing' ? 'export' THEN ARRAY['export'] ELSE ARRAY[]::text[] END), true),
       updated_at = now()
 WHERE j.module_permissions->'packing' ? 'view' AND j.module_permissions->'automation' IS NULL;

COMMIT;
