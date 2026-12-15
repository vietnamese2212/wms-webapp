-- 15/12/2026 (e) — Kiểm kê luân phiên (rà Gemini ST-30).
-- material_abc: tồn của mã tính cả pallet LOOSE_PICKING (pallet ở ô nhặt lẻ đã soạn dở). Bản cũ chỉ IN_STOCK / PARTIAL / QUARANTINE ⇒ mã chỉ còn
-- hàng ở ô nhặt lẻ (thường là mã nhặt nhiều — hạng A) có stock_pallets = 0 và RỚT khỏi danh sách đến hạn kiểm. Cùng tập trạng thái với
-- cycle_count_info (danh sách ô của mã). Hàm chỉ dùng để hiển thị (Slotting, Kiểm kê luân phiên) — không cửa ghi nào đọc số tồn này.
-- cycle_count_info: trả thêm loc_count (số ô thật) — loc_ids vẫn cắt 200 ô / mã, màn hiện "+N" theo số thật.
-- Thân hàm lấy từ staging 15/12 (đã so khớp DB tại máy), chỉ đổi đúng các dòng có chú thích ST-30.

BEGIN;

CREATE OR REPLACE FUNCTION public.material_abc(p_warehouse_id text, p_categories text[] DEFAULT NULL::text[], p_days integer DEFAULT 30)
 RETURNS TABLE(material_id text, material_code text, short_name text, category text, picks integer, cartons_out numeric, pallets_touched integer, stock_pallets integer, stock_cartons numeric, abc text, cum_picks numeric, total_picks numeric)
 LANGUAGE sql
 STABLE
AS $function$
WITH win AS (
  SELECT (now() AT TIME ZONE 'UTC') - make_interval(days => GREATEST(COALESCE(p_days, 30), 1)) AS t0
),
picks AS (
  SELECT ie.material_id,
         count(*)::int                              AS picks,
         COALESCE(sum(ose.cartons_scanned), 0)      AS cartons_out_base,
         count(DISTINCT ose.inventory_entry_id)::int AS pallets_touched
  FROM "OutboundScanEntry" ose
  JOIN "InventoryEntry" ie ON ie.id = ose.inventory_entry_id
  WHERE ie.warehouse_id::text = p_warehouse_id
    AND ose.scanned_at >= (SELECT t0 FROM win)
  GROUP BY ie.material_id
),
stock AS (
  SELECT ie.material_id,
         count(*)::int                          AS pallets,
         COALESCE(sum(ie.cartons_remaining), 0) AS cartons_base
  FROM "InventoryEntry" ie
  WHERE ie.warehouse_id::text = p_warehouse_id
    AND ie.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')   -- ST-30: pallet ô nhặt lẻ đang soạn dở cũng là tồn
    AND ie.cartons_remaining > 0
  GROUP BY ie.material_id
),
mats AS (
  SELECT mu.material_id, m.material_code, m.short_name, m.category,
         COALESCE(p.picks, 0)           AS picks,
         COALESCE(p.cartons_out_base, 0) / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end) AS cartons_out,
         COALESCE(p.pallets_touched, 0) AS pallets_touched,
         COALESCE(st.pallets, 0)        AS stock_pallets,
         COALESCE(st.cartons_base, 0) / (case when m.entry_unit is not null and coalesce(m.units_per_carton,0) > 0 then m.units_per_carton else 1 end) AS stock_cartons
  FROM (SELECT material_id FROM picks UNION SELECT material_id FROM stock) mu
  JOIN "Material" m ON m.id = mu.material_id
  LEFT JOIN picks p  ON p.material_id  = mu.material_id
  LEFT JOIN stock st ON st.material_id = mu.material_id
  WHERE p_categories IS NULL OR m.category IS NULL OR m.category = ANY(p_categories)
)
SELECT material_id, material_code, short_name, category,
       picks, cartons_out, pallets_touched, stock_pallets, stock_cartons,
       CASE
         WHEN picks = 0 OR sum(picks) OVER () = 0 THEN 'C'
         WHEN (sum(picks) OVER (ORDER BY picks DESC, material_code) - picks)::numeric
              / NULLIF(sum(picks) OVER (), 0) < 0.80 THEN 'A'
         WHEN (sum(picks) OVER (ORDER BY picks DESC, material_code) - picks)::numeric
              / NULLIF(sum(picks) OVER (), 0) < 0.95 THEN 'B'
         ELSE 'C'
       END AS abc,
       sum(picks) OVER (ORDER BY picks DESC, material_code) AS cum_picks,
       sum(picks) OVER ()                                   AS total_picks
FROM mats
$function$;

CREATE OR REPLACE FUNCTION public.cycle_count_info(p_warehouse_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE v jsonb;
BEGIN
  SELECT jsonb_build_object(
    'last_counted', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('material_id', material_id, 'last_at', last_at))
      FROM (
        SELECT material_id, MAX(counted_at) AS last_at
        FROM "StocktakeLog"
        WHERE warehouse_id::text = p_warehouse_id AND material_id IS NOT NULL AND is_count
        GROUP BY material_id
        LIMIT 10000   -- cầu chì: nhiều hơn 10k mã từng kiểm trong 1 kho là bất thường
      ) t
    ), '[]'::jsonb),
    'material_locs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('material_id', material_id, 'loc_ids', loc_ids, 'loc_codes', loc_codes, 'loc_count', loc_count))
      FROM (
        SELECT e.material_id,
               (array_agg(DISTINCT l.id::text))[1:200]           AS loc_ids,   -- cap 200 vị trí/mã
               count(DISTINCT l.id)::int                         AS loc_count, -- ST-30: số ô THẬT để màn báo khi bị cắt
               (array_agg(DISTINCT l.location_code))[1:5]        AS loc_codes  -- mẫu hiển thị
        FROM "InventoryEntry" e
        JOIN "Location" l ON l.id = e.location_id
        WHERE e.warehouse_id::text = p_warehouse_id
          AND e.cartons_remaining > 0
          AND e.status IN ('IN_STOCK', 'PARTIAL', 'QUARANTINE', 'LOOSE_PICKING')
        GROUP BY e.material_id
        LIMIT 10000
      ) t
    ), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $function$;

COMMIT;
NOTIFY pgrst, 'reload schema';
