-- 27/12/2026 — NHẬP UPLOAD (Nhập kho › tab "Nhập upload"). User: "user có thể dựa vào số liệu đã nhập ở thực tế (quy ra excel) - đẩy lên
-- thay thế cho việc phải đi quét tay, user chỉ việc in tem ra và đi dán lên sản phẩm là xong. Có thể mở lại để in lại, hoặc mở lại để
-- quyết định có nhập hay không nhập."
--
-- Ba bảng: LÔ (một kho nhận + một kho xuất + một ngày + một phiếu xuất) → DÒNG (đúng một dòng file Excel, giữ nguyên văn để truy vết)
-- → PALLET (đúng một tem). Trạng thái lô KHÔNG lưu: suy từ pallet (view inbound_upload_batch_v) nên không bao giờ lệch với tồn.
-- Pallet nối với tồn bằng `entry_id`, do TRIGGER trên InventoryEntry đặt ⇒ tem vào tồn bằng cửa nào (nút Nhập kho của lô, quét tay,
-- upload tồn) thì lô cũng thấy, không cộng hai lần; pallet bị xoá khỏi tồn thì tự về "chưa nhập".
BEGIN;

CREATE TABLE IF NOT EXISTS public.inbound_upload_batches (
  id                  text PRIMARY KEY,
  batch_code          text NOT NULL,                                                   -- <KHO>_UP_<ddmmyy>_<seq>
  warehouse_id        text NOT NULL REFERENCES public."Warehouse"(id),                 -- kho nhận
  source_warehouse_id text REFERENCES public."Warehouse"(id),                          -- kho xuất: CHỈ GHI LẠI, không trừ tồn (user chốt 27/12)
  import_date         date NOT NULL,                                                   -- ngày hàng vào kho = import_date của tồn (FIFO)
  issue_no            text NOT NULL,                                                   -- Phieu_xuat
  nmsx                text NOT NULL,                                                   -- đoạn 6 của tem
  file_name           text,
  receipt_id          text REFERENCES public.inbound_receipts(id) ON DELETE SET NULL,  -- phiếu nhập chung sinh ra khi nhập kho
  confirmed_at        timestamptz,
  confirmed_by        text,
  cancelled_at        timestamptz,
  cancelled_by        text,
  cancel_reason       text,
  created_by          text,
  updated_by          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbound_upload_batches_code ON public.inbound_upload_batches (batch_code);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_batches_wh ON public.inbound_upload_batches (warehouse_id, import_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_batches_date ON public.inbound_upload_batches (import_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_batches_issue ON public.inbound_upload_batches (upper(issue_no));
CREATE INDEX IF NOT EXISTS idx_inbound_upload_batches_receipt ON public.inbound_upload_batches (receipt_id) WHERE receipt_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.inbound_upload_lines (
  id              text PRIMARY KEY,
  batch_id        text NOT NULL REFERENCES public.inbound_upload_batches(id) ON DELETE CASCADE,
  line_no         integer NOT NULL,                                                    -- số dòng trong file Excel
  material_id     text NOT NULL REFERENCES public."Material"(id),
  qty             numeric NOT NULL CHECK (qty > 0),                                    -- đơn vị gốc
  lot             text NOT NULL,                                                       -- Lot quy đổi = đoạn 3 của tem
  lot_raw         text,                                                                -- cột Lot trong file
  production_date date NOT NULL,                                                       -- cột Date = đoạn 1 của tem
  ncc_id          uuid NOT NULL REFERENCES public."TransportCompany"(id),
  ncc_code        text NOT NULL,                                                       -- đoạn 4 của tem
  location_id     text NOT NULL REFERENCES public."Location"(id),
  doc_header      text,                                                                -- cột Doc.Header Text
  per_pallet      numeric,                                                             -- số / pallet lúc chia; NULL = mã chưa khai quy cách
  pallet_qtys     numeric[] NOT NULL DEFAULT '{}',                                     -- số của từng pallet (bản nháp sửa ở đây)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_lines_batch ON public.inbound_upload_lines (batch_id, line_no);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_lines_mat ON public.inbound_upload_lines (material_id, production_date);

CREATE TABLE IF NOT EXISTS public.inbound_upload_pallets (
  id           text PRIMARY KEY,
  batch_id     text NOT NULL REFERENCES public.inbound_upload_batches(id) ON DELETE CASCADE,
  line_id      text NOT NULL REFERENCES public.inbound_upload_lines(id) ON DELETE CASCADE,
  seq          integer NOT NULL,                                                       -- đoạn 5 của tem
  qr_code      text NOT NULL,
  qty          numeric NOT NULL CHECK (qty > 0),
  entry_id     text REFERENCES public."InventoryEntry"(id) ON DELETE SET NULL,
  received_at  timestamptz,
  cancelled_at timestamptz,                                                            -- "Không nhập"
  cancelled_by text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL
);
-- Số tem đã cấp không bao giờ cấp lại, kể cả tem của lô đã huỷ (tờ giấy có thể đã in ra)
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbound_upload_pallets_qr ON public.inbound_upload_pallets (upper(qr_code));
CREATE INDEX IF NOT EXISTS idx_inbound_upload_pallets_qr_prefix ON public.inbound_upload_pallets (qr_code text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_pallets_batch ON public.inbound_upload_pallets (batch_id) INCLUDE (entry_id, cancelled_at, qty);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_pallets_line ON public.inbound_upload_pallets (line_id, seq);
CREATE INDEX IF NOT EXISTS idx_inbound_upload_pallets_entry ON public.inbound_upload_pallets (entry_id) WHERE entry_id IS NOT NULL;

ALTER TABLE public.inbound_upload_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inbound_upload_lines   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inbound_upload_pallets ENABLE ROW LEVEL SECURITY;

-- STT tem đã in: max theo tiền tố đọc bằng khoảng chỉ mục (text_pattern_ops), không quét cả sổ in
CREATE INDEX IF NOT EXISTS idx_pallet_print_qr_prefix ON public."PalletLabelPrint" (qr_code text_pattern_ops);

-- ── Nối tem của lô với tồn ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- Tìm TRƯỚC rồi mới UPDATE: UPDATE 0 dòng vẫn phát tín hiệu realtime của bảng ⇒ mọi lượt nhập của cả app sẽ phát tín hiệu thừa.
CREATE OR REPLACE FUNCTION public.inbound_upload_link_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_id text;
BEGIN
  SELECT p.id INTO v_id
    FROM inbound_upload_pallets p JOIN inbound_upload_batches b ON b.id = p.batch_id
   WHERE upper(p.qr_code) = upper(NEW.pallet_code) AND p.entry_id IS NULL AND b.warehouse_id = NEW.warehouse_id;
  IF FOUND THEN
    UPDATE inbound_upload_pallets
       SET entry_id = NEW.id, received_at = now(), cancelled_at = NULL, cancelled_by = NULL, updated_at = now()
     WHERE id = v_id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_inbound_upload_link ON public."InventoryEntry";
CREATE TRIGGER trg_inbound_upload_link AFTER INSERT ON public."InventoryEntry"
  FOR EACH ROW WHEN (NEW.pallet_code IS NOT NULL) EXECUTE FUNCTION public.inbound_upload_link_entry();

-- ── Trạng thái lô: MỘT chỗ tính (danh sách · dải tổng · trang chi tiết đọc cùng view) ───────────────────────────────────────────
CREATE OR REPLACE VIEW public.inbound_upload_batch_v AS
SELECT b.*,
       l.n_lines, l.n_materials, l.plan_pallets, l.cats, l.nccs, l.missing_split,
       COALESCE(p.pallets, 0)   AS pallets,
       COALESCE(p.received, 0)  AS received,
       COALESCE(p.cancelled, 0) AS skipped,
       COALESCE(p.open, 0)      AS open,
       CASE WHEN b.cancelled_at IS NOT NULL   THEN 'CANCELLED'
            WHEN b.confirmed_at IS NULL       THEN 'DRAFT'
            WHEN COALESCE(p.open, 0) = 0      THEN CASE WHEN COALESCE(p.received, 0) = 0 THEN 'CANCELLED' ELSE 'RECEIVED' END
            WHEN COALESCE(p.received, 0) = 0  THEN 'LABELED'
            ELSE 'PARTIAL' END  AS status
FROM public.inbound_upload_batches b
LEFT JOIN LATERAL (
  SELECT count(*)::int AS n_lines, count(DISTINCT li.material_id)::int AS n_materials,
         COALESCE(sum(cardinality(li.pallet_qtys)), 0)::int AS plan_pallets,
         count(*) FILTER (WHERE cardinality(li.pallet_qtys) = 0)::int AS missing_split,
         array_remove(array_agg(DISTINCT m.category), NULL) AS cats,
         array_agg(DISTINCT li.ncc_id) AS nccs
  FROM public.inbound_upload_lines li JOIN public."Material" m ON m.id = li.material_id WHERE li.batch_id = b.id
) l ON true
LEFT JOIN LATERAL (
  SELECT count(*)::int AS pallets,
         count(*) FILTER (WHERE pa.entry_id IS NOT NULL)::int AS received,
         count(*) FILTER (WHERE pa.entry_id IS NULL AND pa.cancelled_at IS NOT NULL)::int AS cancelled,
         count(*) FILTER (WHERE pa.entry_id IS NULL AND pa.cancelled_at IS NULL)::int AS open
  FROM public.inbound_upload_pallets pa WHERE pa.batch_id = b.id
) p ON true;
REVOKE ALL ON public.inbound_upload_batch_v FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inbound_upload_batch_v TO service_role;

-- ── Danh sách lô: trang + dải tổng trong MỘT lời gọi ────────────────────────────────────────────────────────────────────────────
-- Loại kho: người được giao ít nhất một loại có trong lô thì thấy lô (luật chung của app).
CREATE OR REPLACE FUNCTION public.inbound_upload_page(
  p_wh_scope text[], p_cat_scope text[], p_from date, p_to date, p_search text, p_statuses text[], p_warehouse_ids text[],
  p_source_ids text[], p_cats text[], p_nccs uuid[], p_offset int, p_limit int)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan' AS $$
DECLARE r jsonb;
BEGIN
  WITH f AS MATERIALIZED (
    SELECT v.* FROM inbound_upload_batch_v v
    WHERE (p_wh_scope IS NULL OR v.warehouse_id = ANY (p_wh_scope))
      AND (p_warehouse_ids IS NULL OR v.warehouse_id = ANY (p_warehouse_ids))
      AND (p_source_ids IS NULL OR v.source_warehouse_id = ANY (p_source_ids))
      AND (p_from IS NULL OR v.import_date >= p_from) AND (p_to IS NULL OR v.import_date <= p_to)
      AND (p_cat_scope IS NULL OR v.cats IS NULL OR v.cats && p_cat_scope)
      AND (p_cats IS NULL OR v.cats && p_cats)
      AND (p_nccs IS NULL OR v.nccs && p_nccs)
      AND (p_statuses IS NULL OR v.status = ANY (p_statuses))
      AND (p_search IS NULL OR v.batch_code ILIKE '%' || p_search || '%' OR v.issue_no ILIKE '%' || p_search || '%' OR v.file_name ILIKE '%' || p_search || '%'
           OR EXISTS (SELECT 1 FROM inbound_receipts r1 WHERE r1.id = v.receipt_id AND r1.receipt_code ILIKE '%' || p_search || '%')
           OR EXISTS (SELECT 1 FROM inbound_upload_lines l JOIN "Material" m ON m.id = l.material_id WHERE l.batch_id = v.id
                        AND (m.material_code ILIKE '%' || p_search || '%' OR m.short_name ILIKE '%' || p_search || '%' OR l.lot ILIKE p_search))
           OR EXISTS (SELECT 1 FROM inbound_upload_pallets q WHERE q.batch_id = v.id AND upper(q.qr_code) = upper(regexp_replace(p_search, '\\([%_\\])', '\1', 'g'))))   -- p_search đã thoát ký tự LIKE
  ), pg AS (SELECT * FROM f ORDER BY import_date DESC, created_at DESC, id OFFSET p_offset LIMIT p_limit)
  SELECT jsonb_build_object(
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(x) - 'nccs' || jsonb_build_object(
        'warehouse', (SELECT jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name) FROM "Warehouse" w WHERE w.id = x.warehouse_id),
        'source_warehouse', (SELECT jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name) FROM "Warehouse" w WHERE w.id = x.source_warehouse_id),
        'ncc_names', (SELECT jsonb_agg(c.name ORDER BY c.name) FROM "TransportCompany" c WHERE c.id = ANY (x.nccs)),
        'receipt_code', (SELECT rc.receipt_code FROM inbound_receipts rc WHERE rc.id = x.receipt_id),
        'printed', (SELECT count(*) FROM inbound_upload_pallets q WHERE q.batch_id = x.id
                      AND EXISTS (SELECT 1 FROM "PalletLabelPrint" pl WHERE pl.qr_code = q.qr_code)),
        'created_by_name', (SELECT e.name FROM "Employee" e WHERE e.id::text = x.created_by)
      ) ORDER BY x.import_date DESC, x.created_at DESC, x.id) FROM pg x), '[]'::jsonb),
    'total',    (SELECT count(*) FROM f),
    'draft',    (SELECT count(*) FROM f WHERE status = 'DRAFT'),
    'labeled',  (SELECT count(*) FROM f WHERE status = 'LABELED'),
    'partial',  (SELECT count(*) FROM f WHERE status = 'PARTIAL'),
    'done',     (SELECT count(*) FROM f WHERE status = 'RECEIVED'),
    'pallets',  (SELECT COALESCE(sum(CASE WHEN status = 'DRAFT' THEN plan_pallets ELSE pallets - skipped END), 0) FROM f WHERE status <> 'CANCELLED'),
    'received', (SELECT COALESCE(sum(received), 0) FROM f),
    'waiting',  (SELECT COALESCE(sum(open), 0) FROM f WHERE status <> 'CANCELLED')
  ) INTO r;
  RETURN r;
END $$;

-- ── Trang chi tiết lô: đầu lô + dòng + pallet (số lần in, vị trí thật trong tồn) trong MỘT lời gọi ──────────────────────────────
CREATE OR REPLACE FUNCTION public.inbound_upload_detail(p_batch_id text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'batch', to_jsonb(v) - 'nccs' || jsonb_build_object(
      'warehouse', (SELECT jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name) FROM "Warehouse" w WHERE w.id = v.warehouse_id),
      'source_warehouse', (SELECT jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name) FROM "Warehouse" w WHERE w.id = v.source_warehouse_id),
      'receipt_code', (SELECT rc.receipt_code FROM inbound_receipts rc WHERE rc.id = v.receipt_id),
      'created_by_name', (SELECT e.name FROM "Employee" e WHERE e.id::text = v.created_by),
      'confirmed_by_name', (SELECT e.name FROM "Employee" e WHERE e.id::text = v.confirmed_by),
      'cancelled_by_name', (SELECT e.name FROM "Employee" e WHERE e.id::text = v.cancelled_by)),
    'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l) - 'batch_id' || jsonb_build_object(
        'material', jsonb_build_object('id', m.id, 'material_code', m.material_code, 'short_name', m.short_name, 'material_description', m.material_description,
           'category', m.category, 'base_unit', m.base_unit, 'entry_unit', m.entry_unit, 'units_per_carton', m.units_per_carton,
           'pack_unit', m.pack_unit, 'pack_size', m.pack_size, 'cartons_per_pallet', m.cartons_per_pallet, 'warehouse_pallet_overrides', m.warehouse_pallet_overrides),
        'ncc_name', c.name, 'location_code', lo.location_code) ORDER BY l.line_no)
      FROM inbound_upload_lines l JOIN "Material" m ON m.id = l.material_id JOIN "TransportCompany" c ON c.id = l.ncc_id JOIN "Location" lo ON lo.id = l.location_id
      WHERE l.batch_id = v.id), '[]'::jsonb),
    'pallets', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'line_id', p.line_id, 'seq', p.seq, 'qr_code', p.qr_code, 'qty', p.qty,
        'cancelled_at', p.cancelled_at, 'received_at', p.received_at, 'entry_id', p.entry_id, 'prints', pr.n, 'last_print_at', pr.at,
        'entry', CASE WHEN e.id IS NULL THEN NULL ELSE jsonb_build_object('status', e.status, 'remaining', e.cartons_remaining,
           'location_code', el.location_code, 'import_order_id', e.import_order_id, 'by', emp.name) END) ORDER BY l.line_no, p.seq)
      FROM inbound_upload_pallets p JOIN inbound_upload_lines l ON l.id = p.line_id
      LEFT JOIN "InventoryEntry" e ON e.id = p.entry_id LEFT JOIN "Location" el ON el.id = e.location_id LEFT JOIN "Employee" emp ON emp.id::text = e.created_by
      LEFT JOIN LATERAL (SELECT count(*)::int AS n, max(x.created_at) AS at FROM "PalletLabelPrint" x WHERE x.qr_code = p.qr_code) pr ON true
      WHERE p.batch_id = v.id), '[]'::jsonb))
  FROM inbound_upload_batch_v v WHERE v.id = p_batch_id
$$;

-- ── Đối chiếu trùng: lô cùng phiếu xuất · hàng đã quét tay vào kho nhận · kho xuất còn tồn trong app ───────────────────────────
CREATE OR REPLACE FUNCTION public.inbound_upload_conflicts(p_lines jsonb, p_exclude_batch text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', x.key,
    'lots', (SELECT jsonb_agg(DISTINCT b.batch_code) FROM inbound_upload_lines l JOIN inbound_upload_batches b ON b.id = l.batch_id
              WHERE l.material_id = x.material_id AND l.production_date = x.production_date AND upper(l.lot) = upper(x.lot) AND l.ncc_id = x.ncc_id
                AND upper(b.issue_no) = upper(x.issue_no) AND b.warehouse_id = x.warehouse_id AND b.cancelled_at IS NULL AND b.id IS DISTINCT FROM p_exclude_batch),
    'stock_pallets', (SELECT count(*)::int FROM "InventoryEntry" e WHERE e.material_id = x.material_id AND e.warehouse_id = x.warehouse_id
                        AND e.production_date >= x.production_date AND e.production_date < x.production_date + 1 AND upper(e.cycle) = upper(x.lot) AND e.ncc_id = x.ncc_id
                        AND NOT EXISTS (SELECT 1 FROM inbound_upload_pallets p WHERE p.entry_id = e.id)),
    'source_qty', (SELECT sum(e.cartons_remaining) FROM "InventoryEntry" e WHERE x.source_warehouse_id IS NOT NULL AND e.material_id = x.material_id
                     AND e.warehouse_id = x.source_warehouse_id AND e.cartons_remaining > 0))), '[]'::jsonb)
  FROM jsonb_to_recordset(p_lines) AS x(key text, warehouse_id text, source_warehouse_id text, issue_no text, material_id text, production_date date, lot text, ncc_id uuid)
$$;

-- ── Sửa chia pallet của một dòng (chỉ khi còn nháp) — khoá đầu lô nên không chen được vào giữa lúc đang tạo tem ─────────────────
CREATE OR REPLACE FUNCTION public.inbound_upload_set_split(p_line_id text, p_qtys numeric[], p_per numeric, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_batch text; b inbound_upload_batches; v_qty numeric;
BEGIN
  SELECT batch_id, qty INTO v_batch, v_qty FROM inbound_upload_lines WHERE id = p_line_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  SELECT * INTO b FROM inbound_upload_batches WHERE id = v_batch FOR UPDATE;
  IF b.cancelled_at IS NOT NULL OR b.confirmed_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'CONFIRMED'); END IF;
  IF (SELECT COALESCE(sum(q), 0) FROM unnest(p_qtys) q) <> v_qty OR EXISTS (SELECT 1 FROM unnest(p_qtys) q WHERE q IS NULL OR q <= 0)
  THEN RETURN jsonb_build_object('ok', false, 'code', 'SPLIT'); END IF;
  UPDATE inbound_upload_lines SET pallet_qtys = p_qtys, per_pallet = p_per, updated_at = now() WHERE id = p_line_id;
  UPDATE inbound_upload_batches SET updated_by = p_actor, updated_at = now() WHERE id = v_batch;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── Tạo lô từ file: mọi lô của một file trong một giao dịch, số lô cấp dưới khoá ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.inbound_upload_create(p_batches jsonb, p_lines jsonb, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE b jsonb; v_prefix text; v_seq int; out_ids jsonb := '[]'::jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('inbound_upload'));
  FOR b IN SELECT * FROM jsonb_array_elements(p_batches) LOOP
    v_prefix := b->>'code_prefix';
    SELECT COALESCE(max(substr(batch_code, length(v_prefix) + 1)::int), 0) INTO v_seq FROM inbound_upload_batches
     WHERE batch_code LIKE replace(v_prefix, '_', '\_') || '%' AND substr(batch_code, length(v_prefix) + 1) ~ '^\d{1,6}$';
    INSERT INTO inbound_upload_batches (id, batch_code, warehouse_id, source_warehouse_id, import_date, issue_no, nmsx, file_name, created_by, updated_by, created_at, updated_at)
    VALUES (b->>'id', v_prefix || lpad((v_seq + 1)::text, 3, '0'), b->>'warehouse_id', b->>'source_warehouse_id', (b->>'import_date')::date,
            b->>'issue_no', b->>'nmsx', b->>'file_name', p_actor, p_actor, now(), now());
    out_ids := out_ids || jsonb_build_object('id', b->>'id', 'batch_code', v_prefix || lpad((v_seq + 1)::text, 3, '0'));
  END LOOP;
  INSERT INTO inbound_upload_lines (id, batch_id, line_no, material_id, qty, lot, lot_raw, production_date, ncc_id, ncc_code, location_id, doc_header, per_pallet, pallet_qtys, created_at, updated_at)
  SELECT x->>'id', x->>'batch_id', (x->>'line_no')::int, x->>'material_id', (x->>'qty')::numeric, x->>'lot', x->>'lot_raw', (x->>'production_date')::date,
         (x->>'ncc_id')::uuid, x->>'ncc_code', x->>'location_id', x->>'doc_header', (x->>'per_pallet')::numeric,
         ARRAY(SELECT q::numeric FROM jsonb_array_elements_text(x->'pallet_qtys') WITH ORDINALITY t(q, o) ORDER BY o), now(), now()
  FROM jsonb_array_elements(p_lines) x;
  RETURN out_ids;
END $$;

-- ── Cấp số tem ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- STT nối tiếp số lớn nhất của cùng (ngày _ mã _ lot _ NCC) ở CẢ BA sổ: tồn (mọi kho, kể cả đã xuất hết), lịch sử in, tem của lô khác.
-- p_lines: [{line_id, prefix:'ddmmyy_mã_lot_ncc_'}] — chuỗi tiền tố do backend dựng (một nguồn: utils/palletLabelCode).
CREATE OR REPLACE FUNCTION public.inbound_upload_confirm(p_batch_id text, p_lines jsonb, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan' AS $$
DECLARE b inbound_upload_batches; g record; ln record; v_max int; v_n int := 0; v_like text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('inbound_upload'));
  SELECT * INTO b FROM inbound_upload_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF b.cancelled_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'CANCELLED'); END IF;
  IF b.confirmed_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'ALREADY'); END IF;
  SELECT line_no INTO v_max FROM inbound_upload_lines l WHERE l.batch_id = p_batch_id
     AND (cardinality(l.pallet_qtys) = 0 OR (SELECT sum(q) FROM unnest(l.pallet_qtys) q) <> l.qty) ORDER BY line_no LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'SPLIT', 'line_no', v_max); END IF;
  IF (SELECT count(*) FROM inbound_upload_lines WHERE batch_id = p_batch_id)
     <> (SELECT count(*) FROM jsonb_array_elements(p_lines) x JOIN inbound_upload_lines l ON l.id = x->>'line_id' AND l.batch_id = p_batch_id)
  THEN RETURN jsonb_build_object('ok', false, 'code', 'CHANGED'); END IF;

  FOR g IN SELECT DISTINCT x->>'prefix' AS prefix FROM jsonb_array_elements(p_lines) x ORDER BY 1 LOOP
    v_like := replace(g.prefix, '_', '\_') || '%';
    SELECT COALESCE(max(split_part(q, '_', 5)::numeric), 0)::int INTO v_max FROM (
      SELECT pallet_code AS q FROM "InventoryEntry"   WHERE pallet_code LIKE v_like
      UNION ALL SELECT qr_code FROM "PalletLabelPrint"       WHERE qr_code LIKE v_like
      UNION ALL SELECT qr_code FROM inbound_upload_pallets   WHERE qr_code LIKE v_like
    ) s WHERE split_part(q, '_', 5) ~ '^\d{1,6}$';
    FOR ln IN SELECT l.id, l.pallet_qtys FROM jsonb_array_elements(p_lines) x JOIN inbound_upload_lines l ON l.id = x->>'line_id'
               WHERE x->>'prefix' = g.prefix ORDER BY l.line_no LOOP
      INSERT INTO inbound_upload_pallets (id, batch_id, line_id, seq, qr_code, qty, created_at, updated_at)
      SELECT gen_random_uuid()::text, p_batch_id, ln.id, v_max + o::int, g.prefix || (v_max + o)::text || '_' || b.nmsx, q, now(), now()
      FROM unnest(ln.pallet_qtys) WITH ORDINALITY t(q, o);
      v_max := v_max + cardinality(ln.pallet_qtys);
      v_n := v_n + cardinality(ln.pallet_qtys);
    END LOOP;
  END LOOP;
  UPDATE inbound_upload_batches SET confirmed_at = now(), confirmed_by = p_actor, updated_by = p_actor, updated_at = now() WHERE id = p_batch_id;
  RETURN jsonb_build_object('ok', true, 'pallets', v_n);
END $$;

-- ── Kế hoạch + trạng thái phiếu nhập của lô ────────────────────────────────────────────────────────────────────────────────────
-- Kế hoạch của phiếu = pallet của lô còn chờ + pallet đã vào tồn QUA CHÍNH phiếu đó (tem đã quét tay ở phiếu khác thì không tính,
-- nếu không phiếu của lô hiện thiếu hàng oan). Hết pallet chờ của mã nào thì phiếu mã đó hoàn thành.
CREATE OR REPLACE FUNCTION public.inbound_upload_sync_orders(p_batch_id text, p_receipt_id text, p_materials text[], p_actor text)
RETURNS void LANGUAGE sql SET search_path TO 'public' AS $$
  UPDATE "ProductionImport" o SET planned_cartons = s.plan, planned_pallets = s.n, updated_by = p_actor, updated_at = now(),
         status = CASE WHEN s.open = 0 THEN 'COMPLETED' ELSE 'OPEN' END
    FROM (SELECT o2.id, sum(p.qty) AS plan, count(*)::int AS n, count(*) FILTER (WHERE p.entry_id IS NULL) AS open
            FROM "ProductionImport" o2
            JOIN inbound_upload_lines l ON l.batch_id = p_batch_id AND l.material_id = o2.material_id
            JOIN inbound_upload_pallets p ON p.line_id = l.id AND p.cancelled_at IS NULL
            LEFT JOIN "InventoryEntry" e ON e.id = p.entry_id
           WHERE o2.receipt_group = p_receipt_id AND o2.status <> 'CANCELLED' AND o2.material_id = ANY (p_materials)
             AND (p.entry_id IS NULL OR e.import_order_id = o2.id)
           GROUP BY o2.id HAVING count(e.id) > 0) s
   WHERE o.id = s.id
$$;

-- ── Nhập kho ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Một giao dịch: đầu phiếu + phiếu theo mã + tồn từng pallet. Mỗi pallet đi qua CHÍNH `scan_insert_pallet` (sức chứa, số mã / ô dưới khoá)
-- nên cùng luật với quét tay. Một pallet không vào được ⇒ không pallet nào vào (không để lô nhập dở vì hết chỗ).
-- p_receipt: đầu phiếu cần tạo (NULL = lô đã có phiếu) · p_orders: phiếu theo mã cần tạo · p_entries: [{pallet_id, material_id, max_materials, entry:{…}}]
CREATE OR REPLACE FUNCTION public.inbound_upload_receive(p_batch_id text, p_receipt jsonb, p_orders jsonb, p_entries jsonb, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE b inbound_upload_batches; e jsonb; v_receipt text; v_order text; v_res text; v_n int := 0; v_ids text[]; v_bad int; v_detail text; v_con text;
BEGIN
  SELECT * INTO b FROM inbound_upload_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF b.cancelled_at IS NOT NULL OR b.confirmed_at IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'STATE'); END IF;
  SELECT array_agg(x->>'pallet_id') INTO v_ids FROM jsonb_array_elements(p_entries) x;
  PERFORM 1 FROM inbound_upload_pallets WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  SELECT count(*) INTO v_bad FROM unnest(v_ids) i
   WHERE NOT EXISTS (SELECT 1 FROM inbound_upload_pallets p WHERE p.id = i AND p.batch_id = p_batch_id AND p.entry_id IS NULL AND p.cancelled_at IS NULL);
  IF v_bad > 0 THEN RETURN jsonb_build_object('ok', false, 'code', 'CHANGED', 'count', v_bad); END IF;
  -- cùng thứ tự khoá ô cho mọi lượt nhập upload chạy song song (scan_insert_pallet khoá từng ô theo thứ tự pallet)
  PERFORM 1 FROM "Location" WHERE id IN (SELECT DISTINCT x->'entry'->>'location_id' FROM jsonb_array_elements(p_entries) x) ORDER BY id FOR UPDATE;

  BEGIN   -- khối con: lỗi giữa chừng thì gỡ hết phần đã ghi rồi trả mã lỗi cho backend dịch ra câu tiếng Việt
    v_receipt := b.receipt_id;
    IF v_receipt IS NULL THEN
      INSERT INTO inbound_receipts (id, receipt_code, doc_no, warehouse_id, source_type, created_by, created_at, updated_at)
      VALUES (p_receipt->>'id', p_receipt->>'receipt_code', p_receipt->>'doc_no', b.warehouse_id, 'FACTORY', p_actor, now(), now()) RETURNING id INTO v_receipt;
      UPDATE inbound_upload_batches SET receipt_id = v_receipt WHERE id = p_batch_id;
    END IF;
    INSERT INTO "ProductionImport" (id, import_code, warehouse_id, material_id, location_id, import_date, notes, imported_by, created_by, status, source_type,
                                    warehouse_type, planned_cartons, ncc_id, receipt_group, created_at, updated_at)
    SELECT o->>'id', o->>'import_code', b.warehouse_id, o->>'material_id', o->>'location_id', b.import_date, o->>'notes', p_actor, p_actor, 'OPEN', 'FACTORY',
           o->>'warehouse_type', 0, NULLIF(o->>'ncc_id', '')::uuid, v_receipt, now(), now()
    FROM jsonb_array_elements(p_orders) o
    WHERE NOT EXISTS (SELECT 1 FROM "ProductionImport" p WHERE p.receipt_group = v_receipt AND p.material_id = o->>'material_id' AND p.status <> 'CANCELLED');

    FOR e IN SELECT x FROM jsonb_array_elements(p_entries) WITH ORDINALITY t(x, o) ORDER BY o LOOP
      SELECT id INTO v_order FROM "ProductionImport" WHERE receipt_group = v_receipt AND material_id = e->>'material_id' AND status <> 'CANCELLED' ORDER BY created_at, id LIMIT 1;
      IF v_order IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'WU001', MESSAGE = 'NO_ORDER', DETAIL = e->>'pallet_id'; END IF;
      v_res := scan_insert_pallet((e->'entry') || jsonb_build_object('import_order_id', v_order), e->'entry'->>'location_id', 1, NULLIF(e->>'max_materials', '')::int, NULL);
      IF v_res NOT LIKE 'OK|%' THEN RAISE EXCEPTION USING ERRCODE = 'WU001', MESSAGE = v_res, DETAIL = e->>'pallet_id'; END IF;
      v_n := v_n + 1;
    END LOOP;

    PERFORM inbound_upload_sync_orders(p_batch_id, v_receipt, ARRAY(SELECT DISTINCT x->>'material_id' FROM jsonb_array_elements(p_entries) x), p_actor);
    UPDATE inbound_upload_batches SET updated_by = p_actor, updated_at = now() WHERE id = p_batch_id;
  EXCEPTION
    WHEN SQLSTATE 'WU001' THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      RETURN jsonb_build_object('ok', false, 'code', split_part(SQLERRM, '|', 1), 'a', split_part(SQLERRM, '|', 2), 'b', split_part(SQLERRM, '|', 3), 'pallet_id', v_detail);
    WHEN unique_violation THEN   -- đua cấp số phiếu với cửa tạo phiếu khác ⇒ backend đếm lại rồi thử lại
      GET STACKED DIAGNOSTICS v_con = CONSTRAINT_NAME;
      RETURN jsonb_build_object('ok', false, 'code', 'DUP_CODE', 'constraint', v_con);
  END;
  RETURN jsonb_build_object('ok', true, 'received', v_n, 'receipt_id', v_receipt);
END $$;

-- ── "Không nhập" / mở lại các pallet đã đánh dấu ────────────────────────────────────────────────────────────────────────────────
-- Hết pallet chờ của một mã thì phiếu nhập của mã đó hoàn thành luôn (không để phiếu treo Đang nhập mãi).
CREATE OR REPLACE FUNCTION public.inbound_upload_skip(p_batch_id text, p_pallet_ids text[], p_skip boolean, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE b inbound_upload_batches; v_n int;
BEGIN
  SELECT * INTO b FROM inbound_upload_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF b.cancelled_at IS NOT NULL OR b.confirmed_at IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'STATE'); END IF;
  UPDATE inbound_upload_pallets SET cancelled_at = CASE WHEN p_skip THEN now() END, cancelled_by = CASE WHEN p_skip THEN p_actor END, updated_at = now()
   WHERE batch_id = p_batch_id AND id = ANY (p_pallet_ids) AND entry_id IS NULL AND (cancelled_at IS NULL) = p_skip;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'code', 'CHANGED'); END IF;
  IF b.receipt_id IS NOT NULL THEN
    PERFORM inbound_upload_sync_orders(p_batch_id, b.receipt_id, ARRAY(SELECT DISTINCT l.material_id FROM inbound_upload_pallets p JOIN inbound_upload_lines l ON l.id = p.line_id WHERE p.id = ANY (p_pallet_ids)), p_actor);
  END IF;
  UPDATE inbound_upload_batches SET updated_by = p_actor, updated_at = now() WHERE id = p_batch_id;
  RETURN jsonb_build_object('ok', true, 'count', v_n);
END $$;

-- ── Hủy lô: chỉ khi chưa pallet nào vào tồn ─────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.inbound_upload_cancel(p_batch_id text, p_reason text, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE b inbound_upload_batches; v_got int;
BEGIN
  SELECT * INTO b FROM inbound_upload_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF b.cancelled_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'CANCELLED'); END IF;
  SELECT count(entry_id) INTO v_got FROM inbound_upload_pallets WHERE batch_id = p_batch_id;
  IF v_got > 0 THEN RETURN jsonb_build_object('ok', false, 'code', 'RECEIVED', 'count', v_got); END IF;
  UPDATE inbound_upload_pallets SET cancelled_at = now(), cancelled_by = p_actor, updated_at = now() WHERE batch_id = p_batch_id AND cancelled_at IS NULL;
  UPDATE inbound_upload_batches SET cancelled_at = now(), cancelled_by = p_actor, cancel_reason = p_reason, updated_by = p_actor, updated_at = now() WHERE id = p_batch_id;
  RETURN jsonb_build_object('ok', true);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'inbound_upload_link_entry()', 'inbound_upload_page(text[], text[], date, date, text, text[], text[], text[], text[], uuid[], int, int)',
    'inbound_upload_detail(text)', 'inbound_upload_conflicts(jsonb, text)', 'inbound_upload_set_split(text, numeric[], numeric, text)',
    'inbound_upload_create(jsonb, jsonb, text)', 'inbound_upload_confirm(text, jsonb, text)', 'inbound_upload_receive(text, jsonb, jsonb, jsonb, text)',
    'inbound_upload_sync_orders(text, text, text[], text)', 'inbound_upload_skip(text, text[], boolean, text)', 'inbound_upload_cancel(text, text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- ── Quyền ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- `upload` (nạp file, chia pallet, tạo / in tem, hủy lô): chức danh đang tạo phiếu nhập VÀ được soi lịch sử in tem.
-- `upload_receive` (nhập kho từ lô — ghi tồn không qua quét): trong số đó, chức danh vốn được quét nhập.
UPDATE public."JobTitle" j SET module_permissions = jsonb_set(j.module_permissions, '{inbound}',
         (j.module_permissions->'inbound') || '["upload"]'::jsonb), updated_at = now()
 WHERE j.module_permissions->'inbound' ? 'create' AND j.module_permissions->'pallet_print' ? 'audit' AND NOT (j.module_permissions->'inbound' ? 'upload');
UPDATE public."JobTitle" j SET module_permissions = jsonb_set(j.module_permissions, '{inbound}',
         (j.module_permissions->'inbound') || '["upload_receive"]'::jsonb), updated_at = now()
 WHERE j.module_permissions->'inbound' ? 'upload' AND j.module_permissions->'inbound' ? 'scan' AND NOT (j.module_permissions->'inbound' ? 'upload_receive');

-- tự kiểm
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_wms_notify' AND tgrelid IN ('public.inbound_upload_batches'::regclass, 'public.inbound_upload_lines'::regclass, 'public.inbound_upload_pallets'::regclass)) <> 3
  THEN RAISE EXCEPTION 'bảng nhập upload thiếu trigger realtime trg_wms_notify'; END IF;
END $$;
COMMIT;
