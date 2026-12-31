-- MÃ HÀNG: lọc bán thành phẩm theo quy đổi "1 KG = ? L" (31/12/2026, người dùng: "muốn nhìn thấy dữ liệu btp có tỷ lệ như nào … k filter").
--   p_ratios: 'none' = mã BTP tính KG chưa khai quy đổi · còn lại là số dạng chữ không đuôi 0 ('0.9').
--   materials_summary trả thêm 'ratios' = các mức đang dùng trong phạm vi loại hàng của người xem (không theo bộ lọc), để dựng ô chọn.
-- Thêm tham số là đổi chữ ký nên phải bỏ hàm cũ trước (để lại thì PostgREST thấy hai hàm trùng tên). Tham số mới có mặc định: bản code cũ gọi vẫn chạy.
BEGIN;
DROP FUNCTION public.materials_page(p_offset integer, p_limit integer, p_tokens text[], p_categories text[], p_scope_cats text[], p_status text[], p_qr text[], p_dq text[], p_cat_rules jsonb, p_legacy_no_sl text[], p_legacy_pe text[], p_dims text[], p_flags text[]);
CREATE OR REPLACE FUNCTION public.materials_page(p_offset integer, p_limit integer, p_tokens text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_scope_cats text[] DEFAULT NULL::text[], p_status text[] DEFAULT NULL::text[], p_qr text[] DEFAULT NULL::text[], p_dq text[] DEFAULT NULL::text[], p_cat_rules jsonb DEFAULT '[]'::jsonb, p_legacy_no_sl text[] DEFAULT NULL::text[], p_legacy_pe text[] DEFAULT NULL::text[], p_dims text[] DEFAULT NULL::text[], p_flags text[] DEFAULT NULL::text[], p_ratios text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH rules AS (
    SELECT r->>'c' AS c, (r->>'sl')::boolean AS sl, (r->>'pe')::boolean AS pe
    FROM jsonb_array_elements(COALESCE(p_cat_rules, '[]'::jsonb)) r
  ),
  base AS (
    SELECT m.id, m.material_code, m.material_description, m.short_name, m.old_code, m.category,
           m.base_unit, m.entry_unit, m.is_active, m.no_qr_tracking,
           m.cartons_per_pallet, m.shelf_life_days, m.pallet_per_ea, m.search_norm,
           (COALESCE(m.carton_length_mm, 0) > 0 AND COALESCE(m.carton_width_mm, 0) > 0
            AND COALESCE(m.carton_height_mm, 0) > 0) AS has_dims,
           COALESCE(m.is_non_stock, false)     AS f_non_stock,
           COALESCE(m.is_pallet_carrier, false) AS f_pallet,
           COALESCE(m.stack_on_top, false)      AS f_on_top,
           COALESCE(m.is_semi_finished, false)  AS f_semi,
           CASE WHEN NOT COALESCE(m.is_semi_finished, false) OR upper(btrim(COALESCE(m.base_unit, ''))) = 'L' THEN NULL
                ELSE COALESCE(trim_scale(m.liters_per_kg)::text, 'none') END AS ratio
    FROM "Material" m
    WHERE (p_scope_cats IS NULL OR m.category IS NULL OR m.category = ANY (p_scope_cats))
  ),
  dup AS (
    SELECT lower(btrim(material_description)) AS k
    FROM base WHERE btrim(COALESCE(material_description, '')) <> ''
    GROUP BY 1 HAVING count(*) > 1
  ),
  flagged AS (
    SELECT b.*,
           (lower(btrim(COALESCE(b.material_description, ''))) IN (SELECT k FROM dup)) AS is_dup,
           -- 16/12: cùng luật materialMissingFields (BE + FE utils/materialRequired.ts): mã phi hàng hoá / bán thành phẩm không
           -- thiếu gì; mã pallet mang hàng không cần HSD / Pallet-EA; Base Unit toàn khoảng trắng = thiếu
           (NOT (b.f_non_stock OR b.f_semi) AND (
               b.category IS NULL OR b.category = ''
            OR btrim(COALESCE(b.base_unit, '')) = ''
            OR b.cartons_per_pallet IS NULL OR b.cartons_per_pallet <= 0
            OR (NOT b.f_pallet
                AND COALESCE(r.sl, b.category IS NOT NULL AND NOT (b.category = ANY (COALESCE(p_legacy_no_sl, '{}'))))
                AND b.shelf_life_days IS NULL)
            OR (NOT b.f_pallet
                AND COALESCE(r.pe, b.category IS NOT NULL AND (b.category = ANY (COALESCE(p_legacy_pe, '{}'))))
                AND b.pallet_per_ea IS NULL))) AS is_incomplete
    FROM base b LEFT JOIN rules r ON r.c = b.category
  ),
  f AS (
    SELECT * FROM flagged x
    WHERE (p_status IS NULL OR (x.is_active AND 'active' = ANY (p_status)) OR (NOT x.is_active AND 'inactive' = ANY (p_status)))
      AND (p_qr IS NULL OR (x.no_qr_tracking AND 'no_qr' = ANY (p_qr)) OR (NOT x.no_qr_tracking AND 'has_qr' = ANY (p_qr)))
      AND (p_categories IS NULL OR COALESCE(x.category, '') = ANY (p_categories))
      AND (p_dq IS NULL OR (x.is_incomplete AND 'incomplete' = ANY (p_dq)) OR (x.is_dup AND 'dup' = ANY (p_dq)))
      AND (p_dims IS NULL OR (x.has_dims AND 'has_dims' = ANY (p_dims)) OR (NOT x.has_dims AND 'no_dims' = ANY (p_dims)))
      AND (p_flags IS NULL
           OR (x.f_non_stock AND 'non_stock' = ANY (p_flags))
           OR (x.f_pallet    AND 'pallet_carrier' = ANY (p_flags))
           OR (x.f_on_top    AND 'stack_on_top' = ANY (p_flags))
           OR (x.f_semi      AND 'semi_finished' = ANY (p_flags)))
      AND (p_ratios IS NULL OR x.ratio = ANY (p_ratios))
      -- tìm kiếm: MỌI token phải có mặt (giống omniMatch ở FE), gộp cột chuẩn hoá + loại/ĐVT
      AND (p_tokens IS NULL OR NOT EXISTS (
            SELECT 1 FROM unnest(p_tokens) t
            WHERE position(t IN (COALESCE(x.search_norm, '') || ' ' ||
                   lower(COALESCE(x.category, '') || ' ' || COALESCE(x.base_unit, '') || ' ' || COALESCE(x.entry_unit, '')))) = 0))
  )
  , pg AS (
    SELECT id, material_code, is_dup FROM f ORDER BY material_code
    LIMIT GREATEST(p_limit, 0) OFFSET GREATEST(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'ids',     COALESCE((SELECT jsonb_agg(id ORDER BY material_code) FROM pg), '[]'::jsonb),
    'dup_ids', COALESCE((SELECT jsonb_agg(id) FROM pg WHERE is_dup), '[]'::jsonb),
    'total',   (SELECT count(*) FROM f)
  ) INTO result;
  RETURN result;
END $function$;

DROP FUNCTION public.materials_summary(p_tokens text[], p_categories text[], p_scope_cats text[], p_status text[], p_qr text[], p_dq text[], p_cat_rules jsonb, p_legacy_no_sl text[], p_legacy_pe text[], p_dims text[], p_flags text[]);
CREATE OR REPLACE FUNCTION public.materials_summary(p_tokens text[] DEFAULT NULL::text[], p_categories text[] DEFAULT NULL::text[], p_scope_cats text[] DEFAULT NULL::text[], p_status text[] DEFAULT NULL::text[], p_qr text[] DEFAULT NULL::text[], p_dq text[] DEFAULT NULL::text[], p_cat_rules jsonb DEFAULT '[]'::jsonb, p_legacy_no_sl text[] DEFAULT NULL::text[], p_legacy_pe text[] DEFAULT NULL::text[], p_dims text[] DEFAULT NULL::text[], p_flags text[] DEFAULT NULL::text[], p_ratios text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH rules AS (
    SELECT r->>'c' AS c, (r->>'sl')::boolean AS sl, (r->>'pe')::boolean AS pe
    FROM jsonb_array_elements(COALESCE(p_cat_rules, '[]'::jsonb)) r
  ),
  base AS (
    SELECT m.id, m.material_code, m.material_description, m.category,
           m.base_unit, m.entry_unit, m.is_active, m.no_qr_tracking,
           m.cartons_per_pallet, m.shelf_life_days, m.pallet_per_ea, m.search_norm,
           (COALESCE(m.carton_length_mm, 0) > 0 AND COALESCE(m.carton_width_mm, 0) > 0
            AND COALESCE(m.carton_height_mm, 0) > 0) AS has_dims,
           COALESCE(m.is_non_stock, false)      AS f_non_stock,
           COALESCE(m.is_pallet_carrier, false) AS f_pallet,
           COALESCE(m.stack_on_top, false)      AS f_on_top,
           COALESCE(m.is_semi_finished, false)  AS f_semi,
           CASE WHEN NOT COALESCE(m.is_semi_finished, false) OR upper(btrim(COALESCE(m.base_unit, ''))) = 'L' THEN NULL
                ELSE COALESCE(trim_scale(m.liters_per_kg)::text, 'none') END AS ratio
    FROM "Material" m
    WHERE (p_scope_cats IS NULL OR m.category IS NULL OR m.category = ANY (p_scope_cats))
  ),
  dup AS (
    SELECT lower(btrim(material_description)) AS k
    FROM base WHERE btrim(COALESCE(material_description, '')) <> ''
    GROUP BY 1 HAVING count(*) > 1
  ),
  flagged AS (
    SELECT b.*,
           (lower(btrim(COALESCE(b.material_description, ''))) IN (SELECT k FROM dup)) AS is_dup,
           -- 16/12: cùng luật materialMissingFields (BE + FE utils/materialRequired.ts): mã phi hàng hoá / bán thành phẩm không
           -- thiếu gì; mã pallet mang hàng không cần HSD / Pallet-EA; Base Unit toàn khoảng trắng = thiếu
           (NOT (b.f_non_stock OR b.f_semi) AND (
               b.category IS NULL OR b.category = ''
            OR btrim(COALESCE(b.base_unit, '')) = ''
            OR b.cartons_per_pallet IS NULL OR b.cartons_per_pallet <= 0
            OR (NOT b.f_pallet
                AND COALESCE(r.sl, b.category IS NOT NULL AND NOT (b.category = ANY (COALESCE(p_legacy_no_sl, '{}'))))
                AND b.shelf_life_days IS NULL)
            OR (NOT b.f_pallet
                AND COALESCE(r.pe, b.category IS NOT NULL AND (b.category = ANY (COALESCE(p_legacy_pe, '{}'))))
                AND b.pallet_per_ea IS NULL))) AS is_incomplete
    FROM base b LEFT JOIN rules r ON r.c = b.category
  ),
  f AS (
    SELECT * FROM flagged x
    WHERE (p_status IS NULL OR (x.is_active AND 'active' = ANY (p_status)) OR (NOT x.is_active AND 'inactive' = ANY (p_status)))
      AND (p_qr IS NULL OR (x.no_qr_tracking AND 'no_qr' = ANY (p_qr)) OR (NOT x.no_qr_tracking AND 'has_qr' = ANY (p_qr)))
      AND (p_categories IS NULL OR COALESCE(x.category, '') = ANY (p_categories))
      AND (p_dq IS NULL OR (x.is_incomplete AND 'incomplete' = ANY (p_dq)) OR (x.is_dup AND 'dup' = ANY (p_dq)))
      AND (p_dims IS NULL OR (x.has_dims AND 'has_dims' = ANY (p_dims)) OR (NOT x.has_dims AND 'no_dims' = ANY (p_dims)))
      AND (p_flags IS NULL
           OR (x.f_non_stock AND 'non_stock' = ANY (p_flags))
           OR (x.f_pallet    AND 'pallet_carrier' = ANY (p_flags))
           OR (x.f_on_top    AND 'stack_on_top' = ANY (p_flags))
           OR (x.f_semi      AND 'semi_finished' = ANY (p_flags)))
      AND (p_ratios IS NULL OR x.ratio = ANY (p_ratios))
      AND (p_tokens IS NULL OR NOT EXISTS (
            SELECT 1 FROM unnest(p_tokens) t
            WHERE position(t IN (COALESCE(x.search_norm, '') || ' ' ||
                   lower(COALESCE(x.category, '') || ' ' || COALESCE(x.base_unit, '') || ' ' || COALESCE(x.entry_unit, '')))) = 0))
  )
  SELECT jsonb_build_object(
    'total',      (SELECT count(*) FROM f),
    'active',     (SELECT count(*) FROM f WHERE is_active),
    'inactive',   (SELECT count(*) FROM f WHERE NOT is_active),
    'no_qr',      (SELECT count(*) FROM f WHERE no_qr_tracking),
    'incomplete', (SELECT count(*) FROM f WHERE is_incomplete),
    'dup',        (SELECT count(*) FROM f WHERE is_dup),
    'no_dims',    (SELECT count(*) FROM f WHERE NOT has_dims),
    'ratios',     COALESCE((SELECT jsonb_agg(jsonb_build_object('v', t.ratio, 'n', t.n) ORDER BY t.ratio)
                            FROM (SELECT ratio, count(*) AS n FROM base WHERE ratio IS NOT NULL AND is_active GROUP BY ratio) t), '[]'::jsonb)
  ) INTO result;
  RETURN result;
END $function$;

COMMIT;
NOTIFY pgrst, 'reload schema';
