-- NHẬP UPLOAD — TRẠNG THÁI IN TEM (27/12/2026, user: "phải thể hiện ra lệnh nào đã in xong, lệnh nào đang in dở, chưa in (ở trạng thái nhé) - và cần
-- xem được tem pallet đã được in mấy lần rồi"). Nhập kho và in tem là hai việc rời nhau (nhập xong vẫn có thể chưa in tem nào) nên là hai trạng thái.
-- Suy từ sổ in PalletLabelPrint, không lưu cột: gỡ lần in "chưa ra giấy" hay in lại ở trang In tem pallet đều tự đúng. Pallet Không nhập không tính.
-- Chạy lại nhiều lần được. Bản code cũ gọi vẫn chạy (p_prints có mặc định).
BEGIN;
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
            ELSE 'PARTIAL' END  AS status,
       COALESCE(p.printed, 0) AS printed,
       CASE WHEN b.cancelled_at IS NOT NULL OR b.confirmed_at IS NULL OR COALESCE(p.received + p.open, 0) = 0 THEN NULL
            WHEN p.printed = 0                    THEN 'NONE'
            WHEN p.printed < p.received + p.open  THEN 'PARTIAL'
            ELSE 'DONE' END  AS print_status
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
         count(*) FILTER (WHERE pa.entry_id IS NULL AND pa.cancelled_at IS NULL)::int AS open,
         count(*) FILTER (WHERE (pa.entry_id IS NOT NULL OR pa.cancelled_at IS NULL)
                            AND EXISTS (SELECT 1 FROM public."PalletLabelPrint" pl WHERE pl.qr_code = pa.qr_code))::int AS printed
  FROM public.inbound_upload_pallets pa WHERE pa.batch_id = b.id
) p ON true;

DROP FUNCTION IF EXISTS public.inbound_upload_page(text[], text[], date, date, text, text[], text[], text[], text[], uuid[], int, int);
CREATE OR REPLACE FUNCTION public.inbound_upload_page(
  p_wh_scope text[], p_cat_scope text[], p_from date, p_to date, p_search text, p_statuses text[], p_warehouse_ids text[],
  p_source_ids text[], p_cats text[], p_nccs uuid[], p_offset int, p_limit int, p_prints text[] DEFAULT NULL)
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
      AND (p_prints IS NULL OR v.print_status = ANY (p_prints))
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
        'created_by_name', (SELECT e.name FROM "Employee" e WHERE e.id::text = x.created_by)
      ) ORDER BY x.import_date DESC, x.created_at DESC, x.id) FROM pg x), '[]'::jsonb),
    'total',    (SELECT count(*) FROM f),
    'draft',    (SELECT count(*) FROM f WHERE status = 'DRAFT'),
    'labeled',  (SELECT count(*) FROM f WHERE status = 'LABELED'),
    'partial',  (SELECT count(*) FROM f WHERE status = 'PARTIAL'),
    'done',     (SELECT count(*) FROM f WHERE status = 'RECEIVED'),
    'print_none', (SELECT count(*) FROM f WHERE print_status = 'NONE'),
    'print_part', (SELECT count(*) FROM f WHERE print_status = 'PARTIAL'),
    'print_done', (SELECT count(*) FROM f WHERE print_status = 'DONE'),
    'pallets',  (SELECT COALESCE(sum(CASE WHEN status = 'DRAFT' THEN plan_pallets ELSE pallets - skipped END), 0) FROM f WHERE status <> 'CANCELLED'),
    'received', (SELECT COALESCE(sum(received), 0) FROM f),
    'waiting',  (SELECT COALESCE(sum(open), 0) FROM f WHERE status <> 'CANCELLED')
  ) INTO r;
  RETURN r;
END $$;

-- ── Lịch sử in từng tem của lô: ai in, lúc nào, lần thứ mấy ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.inbound_upload_prints(p_batch_id text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'pallet_id', x.pallet_id, 'nth', x.nth, 'at', x.created_at, 'by', x.printed_by_name) ORDER BY x.pallet_id, x.nth), '[]'::jsonb)
  FROM (SELECT pl.id, p.id AS pallet_id, pl.created_at, pl.printed_by_name, row_number() OVER (PARTITION BY p.id ORDER BY pl.created_at, pl.id) AS nth
          FROM inbound_upload_pallets p JOIN "PalletLabelPrint" pl ON pl.qr_code = p.qr_code WHERE p.batch_id = p_batch_id) x
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['inbound_upload_page(text[], text[], date, date, text, text[], text[], text[], text[], uuid[], int, int, text[])', 'inbound_upload_prints(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
REVOKE ALL ON public.inbound_upload_batch_v FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inbound_upload_batch_v TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
