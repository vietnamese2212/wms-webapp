-- 31/12/2026 — MODULE AUTOMATION, tab "Xe nâng". User: "gắn camera ở trên xe nâng, quét qr code và quét vị trí tìm thấy, để hệ thống ghi nhận pallet theo
-- đúng vị trí của nó ở thực tế. Giải quyết điểm đau là user hay quên quét vị trí" · "pallet mới có hàng thì nhập vào, nhập vị trí. Tồn kho đã có thì chuyển vị trí".
--
-- automation_fork_moves: mỗi dòng là một điều camera thấy (move = xe hạ pallet X ở Y · seen = lướt qua thấy X ở Y · gap = quãng không theo dõi).
-- Bảng này là SỔ CỦA CAMERA. Tồn kho chỉ đổi khi dòng được "Ghi vào tồn" qua đúng cửa Nhập kho / Chuyển vị trí của app, dưới tên người đăng nhập.
-- Kết luận (khớp / cần chuyển / cần nhập…) không lưu mà tính lúc đọc, vì tồn đổi liên tục.
BEGIN;

CREATE TABLE IF NOT EXISTS public.automation_fork_moves (
  id            uuid PRIMARY KEY,
  station_code  text NOT NULL,
  source_key    text NOT NULL,
  warehouse_id  text NOT NULL REFERENCES public."Warehouse"(id),
  day           date NOT NULL,                                         -- ngày Việt Nam của lúc hạ hàng
  kind          text NOT NULL CHECK (kind IN ('move', 'seen', 'gap')),
  start_at      timestamptz NOT NULL,
  end_at        timestamptz NOT NULL,                                  -- lúc hạ hàng / lúc nhìn thấy
  codes         jsonb NOT NULL DEFAULT '[]',                           -- mọi tem camera đọc được, đã tách (cùng khoá với automation_wrap_passes.codes)
  pallet_code   text,                                                  -- tem của pallet; NULL = không đọc được, hoặc nhiều tem chưa rõ tem nào
  material_code text,
  tem_ok        boolean NOT NULL DEFAULT false,
  from_code     text,                                                  -- ô lúc lấy hàng, theo camera
  loc_code      text,                                                  -- ô lúc hạ hàng, theo camera; người chọn lại thì thay (by_hand)
  choices       text[],                                                -- hai nhãn sát ngang nhau: để người chọn
  sure          boolean NOT NULL DEFAULT false,                        -- thấy lại đúng một tem và đúng một nhãn sát nó
  why           text,
  by_hand       boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skip')),
  action        text CHECK (action IN ('RECEIVE', 'MOVE', 'SAME')),
  action_note   text,
  order_id      text,                                                  -- phiếu nhập đã ghi vào
  book_code     text,                                                  -- ô app ghi trước khi sửa
  acted_at      timestamptz,
  acted_by      text,
  acted_name    text,
  auto          boolean NOT NULL DEFAULT false,                        -- app tự ghi, không ai bấm
  error_code    text,
  error         text,                                                  -- lần ghi gần nhất bị từ chối vì sao
  claimed_at    timestamptz,                                           -- đang có người / máy ghi dòng này
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL,
  CONSTRAINT uq_automation_fork_source UNIQUE (station_code, source_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_fork_day    ON public.automation_fork_moves (day DESC, end_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_fork_pallet ON public.automation_fork_moves (pallet_code, end_at DESC) WHERE pallet_code IS NOT NULL;
ALTER TABLE public.automation_fork_moves ENABLE ROW LEVEL SECURITY;

-- Phiếu nhập do camera tự mở: mỗi mã mỗi kho mỗi ngày MỘT phiếu. Khoá chính là chỗ hai xe cùng lúc giành nhau: ai ghi được dòng thì người đó mở phiếu.
CREATE TABLE IF NOT EXISTS public.automation_fork_orders (
  warehouse_id text NOT NULL REFERENCES public."Warehouse"(id) ON DELETE CASCADE,
  material_id  text NOT NULL REFERENCES public."Material"(id) ON DELETE CASCADE,
  day          date NOT NULL,
  order_id     text,
  updated_at   timestamptz NOT NULL,
  PRIMARY KEY (warehouse_id, material_id, day)
);
ALTER TABLE public.automation_fork_orders ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS trg_wms_notify ON public.automation_fork_orders;

-- Dòng của camera + app đang ghi gì + kết luận. p_id: chỉ một dòng (cửa ghi dùng chung đúng luật này với màn hình).
--   verdict: GAP · DONE · SKIP · OLD (đã có lần thấy sau) · PICK (nhiều tem) · NOTEM · BADTEM · NOMAT · NOLOC · BADLOC · SAME (app ghi đúng) · CHANGED (người khác chuyển sau đó)
--            MOVE (app ghi chỗ khác) · OTHER_WH (tồn của kho khác) · GONE (đã hết tồn mà lại thấy đặt vào một ô) · OUT (đã hết tồn, đặt ở chỗ không phải ô kho: đem lên xe) · NEW (chưa từng nhập)
CREATE OR REPLACE FUNCTION public.automation_fork_report(
  p_wh_scope text[], p_warehouse_ids text[], p_from date, p_to date, p_verdicts text[], p_stations text[], p_search text, p_id uuid, p_offset int, p_limit int)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan' AS $$
DECLARE
  v_out jsonb;
  s text := NULLIF(btrim(p_search), '');
  v_like text := '%' || like_esc(s) || '%';
BEGIN
  WITH f AS MATERIALIZED (
    SELECT m.*, mt.id AS material_id, mt.short_name FROM automation_fork_moves m
      LEFT JOIN "Material" mt ON mt.material_code = m.material_code
     WHERE (p_id IS NULL OR m.id = p_id)
       AND (p_wh_scope IS NULL OR m.warehouse_id = ANY (p_wh_scope))
       AND (p_warehouse_ids IS NULL OR m.warehouse_id = ANY (p_warehouse_ids))
       AND (p_from IS NULL OR m.day >= p_from) AND (p_to IS NULL OR m.day <= p_to)
       AND (p_stations IS NULL OR m.station_code = ANY (p_stations))
       AND (s IS NULL OR m.pallet_code ILIKE v_like OR m.loc_code ILIKE v_like OR m.from_code ILIKE v_like OR mt.short_name ILIKE v_like)
  ), v AS MATERIALIZED (
    SELECT f.id, f.station_code, f.source_key, f.warehouse_id, f.kind, f.start_at, f.end_at, f.codes, f.pallet_code, f.material_code, f.material_id, f.short_name, f.from_code, f.loc_code, f.choices, f.sure, f.why,
           f.by_hand, f.status, f.action, f.action_note, f.order_id, f.acted_at, f.acted_name, f.auto, f.error_code, f.error,
           l.id AS location_id, CASE WHEN f.status = 'done' THEN f.book_code ELSE e.location_code END AS book_code, e.id AS entry_id, e.qty, o.warehouse_id AS other_wh,
           CASE WHEN f.kind = 'gap' THEN 'GAP'
                WHEN f.status = 'done' THEN 'DONE'
                WHEN f.status = 'skip' THEN 'SKIP'
                WHEN newer.hit THEN 'OLD'
                WHEN f.pallet_code IS NULL THEN CASE WHEN jsonb_array_length(f.codes) > 1 THEN 'PICK' ELSE 'NOTEM' END
                WHEN NOT f.tem_ok THEN 'BADTEM'
                WHEN f.material_id IS NULL THEN 'NOMAT'
                WHEN l.id IS NULL AND e.id IS NULL AND o.id IS NULL AND past.hit THEN 'OUT'
                WHEN f.loc_code IS NULL THEN 'NOLOC'
                WHEN l.id IS NULL THEN 'BADLOC'
                WHEN e.id IS NOT NULL THEN CASE WHEN e.location_id = l.id THEN 'SAME' WHEN moved.hit THEN 'CHANGED' ELSE 'MOVE' END
                WHEN o.id IS NOT NULL THEN 'OTHER_WH'
                WHEN past.hit THEN 'GONE'
                ELSE 'NEW' END AS verdict
      FROM f
      LEFT JOIN "Location" l ON upper(l.location_code) = upper(f.loc_code) AND l.warehouse_id = f.warehouse_id
      LEFT JOIN LATERAL (SELECT i.id, i.location_id, i.cartons_remaining AS qty, il.location_code FROM "InventoryEntry" i LEFT JOIN "Location" il ON il.id = i.location_id
                          WHERE i.pallet_code = f.pallet_code AND i.warehouse_id = f.warehouse_id AND i.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING') ORDER BY i.created_at DESC LIMIT 1) e ON f.pallet_code IS NOT NULL
      LEFT JOIN LATERAL (SELECT i.id, i.warehouse_id FROM "InventoryEntry" i
                          WHERE e.id IS NULL AND i.pallet_code = f.pallet_code AND i.warehouse_id <> f.warehouse_id AND i.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING') LIMIT 1) o ON f.pallet_code IS NOT NULL
      LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM "InventoryEntry" i WHERE i.pallet_code = f.pallet_code) AS hit) past ON f.status = 'open' AND f.pallet_code IS NOT NULL
      LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM automation_fork_moves n WHERE n.pallet_code = f.pallet_code AND n.warehouse_id = f.warehouse_id AND n.end_at > f.end_at AND n.status <> 'skip') AS hit) newer ON f.status = 'open' AND f.pallet_code IS NOT NULL
      LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM "StocktakeLog" g WHERE g.pallet_code = f.pallet_code AND g.warehouse_id = f.warehouse_id AND g.location_changed_to IS NOT NULL AND g.counted_at > f.end_at) AS hit) moved ON f.status = 'open' AND f.pallet_code IS NOT NULL
  ), p AS MATERIALIZED (
    SELECT * FROM v WHERE p_verdicts IS NULL OR verdict = ANY (p_verdicts)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM p),
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.end_at DESC, x.id) FROM (SELECT * FROM p ORDER BY end_at DESC, id OFFSET p_offset LIMIT p_limit) x), '[]'::jsonb),
    'counts', COALESCE((SELECT jsonb_object_agg(verdict, n) FROM (SELECT verdict, count(*) AS n FROM v GROUP BY 1) z), '{}'::jsonb),
    'received', (SELECT count(*) FROM v WHERE action = 'RECEIVE'), 'moved', (SELECT count(*) FROM v WHERE action = 'MOVE'),
    'stations', COALESCE((SELECT jsonb_agg(d.station_code ORDER BY d.station_code) FROM (SELECT DISTINCT station_code FROM f) d), '[]'::jsonb)
  ) INTO v_out;
  RETURN v_out;
END $$;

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
    WHEN 'automation_fork_moves'  THEN time_col := 'created_at'; cond := 'true';
    ELSE RAISE EXCEPTION 'ARCHIVE_TABLE_NOT_ALLOWED: %', p_table;
  END CASE;
END $$;

-- Quyền: "Ghi vào tồn" (automation.apply) cho chức danh đang được chuyển vị trí pallet, vì đó là cùng một việc. Cửa ghi vẫn kiểm thêm quyền chuyển vị trí / quét nhập / tạo phiếu.
UPDATE public."JobTitle" j
   SET module_permissions = jsonb_set(j.module_permissions, '{automation}', COALESCE(j.module_permissions->'automation', '["view"]'::jsonb) || '["apply"]'::jsonb, true),
       updated_at = now()
 WHERE j.module_permissions->'inventory' ? 'move_location' AND NOT COALESCE(j.module_permissions->'automation' ? 'apply', false);

COMMIT;
