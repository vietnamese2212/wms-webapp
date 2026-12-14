-- Sổ Dồn/Tách cắt theo PHẠM VI LOẠI KHO của người xem (ST-28, 14/12 — Gemini đo).
-- Bản cũ chỉ cắt theo kho: người được giao FG01 vẫn đọc trọn thao tác trên pallet PM01 cùng kho, trong khi 4 cửa ghi
-- (dồn / tách / gỡ nhóm / hoàn tác) nay đã chặn loại ngoài phạm vi. Đọc phải cắt giống ghi.
--
-- Thêm tham số MẢNG p_categories (phạm vi của người xem; NULL = không giới hạn). p_category (bộ lọc trên màn) giữ nguyên.
-- Luật như categoryAllowed ở backend: chỉ ẩn thao tác khi mã hàng của tem CÓ loại và loại đó ngoài phạm vi;
-- tem không suy được mã hàng / mã chưa khai loại vẫn hiện (null-inclusive, quy ước toàn app).
--
-- Thêm tham số = chữ ký mới ⇒ phải DROP bản 8 tham số, nếu không PostgREST thấy hai hàm cùng tên và báo mơ hồ.

BEGIN;

DROP FUNCTION IF EXISTS public.pallet_ops_page(text, text, text, text, timestamptz, timestamptz, integer, integer);

CREATE FUNCTION public.pallet_ops_page(
  p_wh text, p_type text, p_category text, p_search text,
  p_from timestamp with time zone, p_to timestamp with time zone,
  p_offset integer, p_limit integer,
  p_categories text[] DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE r jsonb;
BEGIN
  WITH f AS (
    SELECT o.id, o.created_at, o.type, o.undone_at
    FROM "PalletOperation" o
    WHERE (p_wh     IS NULL OR o.warehouse_id = p_wh)
      AND (p_type   IS NULL OR o.type = p_type)
      AND (p_from   IS NULL OR o.created_at >= p_from)
      AND (p_to     IS NULL OR o.created_at <= p_to)
      AND (p_search IS NULL OR o.source_codes @> ARRAY[p_search] OR o.target_codes @> ARRAY[p_search])
      -- null-inclusive: thao tác không suy được mã hàng vẫn hiện (quy ước toàn app)
      AND (p_category IS NULL OR EXISTS (
            SELECT 1 FROM "Material" m
            WHERE m.material_code = pallet_op_material_code(o.target_codes, o.source_codes)
              AND m.category = p_category)
           OR pallet_op_material_code(o.target_codes, o.source_codes) IS NULL)
      -- phạm vi loại kho của người xem
      AND (p_categories IS NULL OR NOT EXISTS (
            SELECT 1 FROM "Material" m
            WHERE m.material_code = pallet_op_material_code(o.target_codes, o.source_codes)
              AND m.category IS NOT NULL
              AND NOT (m.category = ANY (p_categories))))
  )
  SELECT jsonb_build_object(
    'ids',      COALESCE((SELECT jsonb_agg(id ORDER BY created_at DESC, id)
                          FROM (SELECT id, created_at FROM f
                                ORDER BY created_at DESC, id OFFSET p_offset LIMIT p_limit) pg), '[]'::jsonb),
    -- 4 ô SummaryBand đếm trên TOÀN BỘ bộ lọc (đếm ở FE = chỉ đếm trang đang xem)
    'total',    (SELECT count(*) FROM f),
    'merge_n',  (SELECT count(*) FROM f WHERE type = 'MERGE'),
    'split_n',  (SELECT count(*) FROM f WHERE type = 'SPLIT'),
    'undone_n', (SELECT count(*) FROM f WHERE undone_at IS NOT NULL)
  ) INTO r;
  RETURN r;
END $function$;

REVOKE ALL ON FUNCTION public.pallet_ops_page(text, text, text, text, timestamptz, timestamptz, integer, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pallet_ops_page(text, text, text, text, timestamptz, timestamptz, integer, integer, text[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
