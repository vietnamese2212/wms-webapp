-- 15/12/2026 — rà Gemini ST-45 (7): pallet_ledger (Sổ pallet).
--   · Dòng "vào sổ tồn" ghi "tách từ <tem gốc>" theo sổ thao tác PalletOperation (SPLIT, chưa hoàn tác) — bản cũ đọc
--     parent_pallet_code (cột của nhóm DỒN) nên tem đã dồn bị kể là tách, tem tách thật thì trống.
--   · Dòng "điều chỉnh tồn" ghi trước→sau của chính lần đó (InventoryAdjustmentLog.cartons_before / cartons_after) — bản cũ in
--     tồn hiện tại của pallet.
-- Thân hàm lấy từ bản đang chạy (staging = DB tại máy, so 15/12). Chữ ký giữ nguyên.

BEGIN;

CREATE OR REPLACE FUNCTION public.pallet_ledger(p_pallet_code text, p_warehouse_ids text[] DEFAULT NULL::text[], p_limit integer DEFAULT 400)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_events jsonb;
  v_pallet jsonb;
BEGIN
  WITH ev AS (
    -- 1. SX GHI SỔ ĐÓNG GÓI — pallet ra đời
    SELECT COALESCE(pl.close_scan_at, pl.open_scan_at, pl.created_at) AS at,
           'PACKED'::text            AS kind,
           pl.packed_by_name         AS actor,
           NULL::text                AS from_code,
           NULL::text                AS to_code,
           pl.qty_cartons            AS qty_base,   -- cột tên "cartons" nhưng GIÁ TRỊ là base (xem đầu file)
           NULL::numeric             AS qty_cartons, -- giữ ô này rỗng: không nguồn nào ghi theo thùng
           pl.warehouse_id           AS warehouse_id,
           NULLIF(pl.machine_code,'') AS ref,
           pl.note                   AS note
      FROM public.packing_logs pl
     WHERE pl.pallet_code = p_pallet_code AND pl.status <> 'CANCELLED'

    UNION ALL
    -- 2. VÀO SỔ TỒN (nhập kho / tách ra pallet con / NHẬN HÀNG TRẢ VỀ — 26/10) — dòng InventoryEntry được tạo
    SELECT ie.created_at,
           CASE WHEN pi.source_type = 'RETURN' THEN 'RETURNED' ELSE 'RECEIVED' END,
           emp.name,
           NULL, loc.location_code, ie.cartons_imported, NULL,
           ie.warehouse_id,
           -- ST-45 (15/12): "tách từ" theo SỔ THAO TÁC (PalletOperation SPLIT có tem này là kết quả) — bản cũ đọc
           -- parent_pallet_code, cột của nhóm DỒN, nên tem đã dồn bị kể là "tách từ <đích>" còn tem tách thật thì trống
           CASE WHEN sp.src IS NOT NULL THEN 'tách từ ' || sp.src
                WHEN pi.source_type = 'RETURN' THEN COALESCE('chuyến ' || r.group_code, r.return_code) END,
           CASE WHEN pi.source_type = 'RETURN' THEN r.reason END
      FROM public."InventoryEntry" ie
      LEFT JOIN public."Location" loc ON loc.id = ie.location_id
      LEFT JOIN public."Employee" emp ON emp.id = ie.created_by
      LEFT JOIN public."ProductionImport" pi ON pi.id = ie.import_order_id
      LEFT JOIN public.inbound_return r ON r.id = pi.return_id
      LEFT JOIN LATERAL (
        SELECT po.source_codes[1] AS src FROM public."PalletOperation" po
         WHERE po.type = 'SPLIT' AND po.target_codes @> ARRAY[ie.pallet_code] AND po.undone_at IS NULL
         ORDER BY po.created_at LIMIT 1
      ) sp ON true
     WHERE ie.pallet_code = p_pallet_code

    UNION ALL
    -- 3. CHUYỂN VỊ TRÍ / KIỂM KÊ — một sổ, phân biệt bằng location_changed_to
    SELECT sl.counted_at,
           CASE WHEN sl.location_changed_to IS NOT NULL THEN 'MOVED' ELSE 'COUNTED' END,
           sl.counted_by_name, sl.location_from_code, sl.location_code,
           sl.physical_qty, NULL, sl.warehouse_id, NULL, sl.note
      FROM public."StocktakeLog" sl
     WHERE sl.pallet_code = p_pallet_code
       -- KHÔNG KỂ HAI LẦN MỘT VIỆC (18/09): bỏ dòng MOVED nào đã có vết quét fill khớp (nguồn 6 kể giàu hơn)
       AND NOT (
         sl.location_changed_to IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM public."FillTaskScan" fs
            WHERE fs.pallet_code     = sl.pallet_code
              AND fs.to_location_id  = sl.location_changed_to
              AND fs.created_at BETWEEN sl.counted_at - interval '2 minutes'
                                    AND sl.counted_at + interval '2 minutes'
         )
       )

    UNION ALL
    -- 4. ĐIỀU CHỈNH TỒN (+/-)
    SELECT al.adjusted_at, 'ADJUSTED', al.actor_name, NULL, NULL,
           al.delta, NULL, ie.warehouse_id,
           -- ST-45 (15/12): trước→sau của CHÍNH lần điều chỉnh này (bản cũ in tồn hiện tại của pallet)
           CASE WHEN al.cartons_before IS NOT NULL AND al.cartons_after IS NOT NULL
                THEN trim_scale(al.cartons_before)::text || '→' || trim_scale(al.cartons_after)::text END,
           al.note
      FROM public."InventoryAdjustmentLog" al
      JOIN public."InventoryEntry" ie ON ie.id = al.entry_id
     WHERE ie.pallet_code = p_pallet_code

    UNION ALL
    -- 5. DỒN / TÁCH PALLET — tem có thể là NGUỒN hoặc ĐÍCH của thao tác
    SELECT po.created_at,
           CASE WHEN po.type = 'MERGE' THEN 'MERGED'
                WHEN po.type = 'SPLIT' THEN 'SPLIT'
                ELSE 'UNGROUPED' END,
           po.operated_by_name, NULL, NULL, NULL, NULL, po.warehouse_id,
           NULL,
           CASE WHEN p_pallet_code = ANY(po.source_codes) THEN 'tem này là NGUỒN'
                ELSE 'tem này là KẾT QUẢ' END
      FROM public."PalletOperation" po
     WHERE (po.source_codes @> ARRAY[p_pallet_code] OR po.target_codes @> ARRAY[p_pallet_code])
       AND po.undone_at IS NULL

    UNION ALL
    -- 5b. …và lần HOÀN TÁC thao tác đó (nếu có) là một tác động riêng
    SELECT po.undone_at, 'UNDONE', po.undone_by_name, NULL, NULL, NULL, NULL, po.warehouse_id,
           NULL, 'hoàn tác ' || po.type
      FROM public."PalletOperation" po
     WHERE (po.source_codes @> ARRAY[p_pallet_code] OR po.target_codes @> ARRAY[p_pallet_code])
       AND po.undone_at IS NOT NULL

    UNION ALL
    -- 6. HẠ XUỐNG KHO LẺ (quét lệnh fill)
    SELECT fs.created_at, 'FILLED', fs.scanned_by_name,
           fs.from_location_code, fs.to_location_code, fs.qty_base, NULL,
           loc.warehouse_id, fo.order_code, NULL
      FROM public."FillTaskScan" fs
      LEFT JOIN public."Location"  loc ON loc.id = fs.to_location_id
      LEFT JOIN public."FillOrder" fo  ON fo.id  = fs.fill_order_id
     WHERE fs.pallet_code = p_pallet_code

    UNION ALL
    -- 7. XUẤT HÀNG (quét tem ở cửa) — chứng từ = Số xe của chuyến
    SELECT ose.scanned_at AT TIME ZONE 'UTC', 'PICKED', emp.name, NULL, NULL,
           ose.cartons_scanned, NULL, g.warehouse_id,
           COALESCE(g.group_code, g.license_plate),
           CASE WHEN ose.is_loose_picking THEN 'nhặt lẻ' END
      FROM public."OutboundScanEntry" ose
      LEFT JOIN public."Employee"          emp ON emp.id = ose.scanned_by
      LEFT JOIN public."OutboundItem"      oi  ON oi.id  = ose.item_id
      LEFT JOIN public."OutboundDelivery"  od  ON od.id  = oi.do_id
      LEFT JOIN public."GroupDeliveryOrder" g  ON g.id   = od.gdo_id
     WHERE ose.pallet_code = p_pallet_code

    UNION ALL
    -- 8. NHẬT KÝ VIỆC (Việc cần làm) — giao việc, nhận, hạ, đưa ra, hệ thống huỷ.
    SELECT e.at, 'TASK_' || e.event, e.actor,
           t.from_location_code, COALESCE(dl.location_code, tl.location_code),
           NULL, NULL, t.warehouse_id,
           COALESCE(g.group_code, g.license_plate), e.note
      FROM public.wms_task_events e
      JOIN public.wms_tasks t ON t.id = e.task_id
      LEFT JOIN public."Location" dl ON dl.id = t.drop_location_id
      LEFT JOIN public."Location" tl ON tl.id = t.to_location_id
      LEFT JOIN public."GroupDeliveryOrder" g ON g.id = t.gdo_id
     WHERE t.pallet_code = p_pallet_code

    UNION ALL
    -- 9. HÀNG LẺ CỦA TEM NÀY QUAY VỀ thành tem con ".N" (26/10, sổ nhận trả). Cộng dồn vào chính tem này đã có dòng
    --    ĐIỀU CHỈNH (nguồn 4) ⇒ chỉ kể lần nhận vào tem KHÁC.
    SELECT rs.created_at, 'RETURNED', emp.name, NULL, loc.location_code,
           rs.qty_base, NULL, r.warehouse_id,
           COALESCE('chuyến ' || r.group_code, r.return_code),
           'vào tem con ' || ie.pallet_code
      FROM public.inbound_return_scan rs
      JOIN public.inbound_return r ON r.id = rs.return_id
      JOIN public."InventoryEntry" ie ON ie.id = rs.entry_id
      LEFT JOIN public."Location" loc ON loc.id = ie.location_id
      LEFT JOIN public."Employee" emp ON emp.id = rs.created_by
     WHERE rs.source_pallet_code = p_pallet_code AND NOT rs.merged AND ie.pallet_code <> p_pallet_code

    UNION ALL
    -- 10. RÚT VÀO MẺ CHẾ BIẾN (MES 14/11) — mỗi dòng sổ tiêu hao; lần huỷ dòng rút (hoàn tồn) là một tác động riêng
    SELECT bc.created_at, 'CONSUMED', bc.created_by_name, NULL, NULL,
           bc.qty, NULL, b.warehouse_id, b.batch_code,
           CASE WHEN bc.source = 'LOT' THEN 'rút theo lô (không quét tem)' END
      FROM public.batch_consumption bc
      JOIN public.production_batch b ON b.id = bc.batch_id
     WHERE bc.pallet_code = p_pallet_code

    UNION ALL
    SELECT bc.reversed_at, 'CONSUME_REVERSED', bc.reversed_by_name, NULL, NULL,
           bc.qty, NULL, b.warehouse_id, b.batch_code, bc.reverse_reason
      FROM public.batch_consumption bc
      JOIN public.production_batch b ON b.id = bc.batch_id
     WHERE bc.pallet_code = p_pallet_code AND bc.reversed_at IS NOT NULL

    UNION ALL
    -- 11. HÀNG CHẶN (25/11 — huỷ cấp mà phần NVL không tái dùng được): chặn đúng tem · bỏ chặn (trả về dùng được) · xoá khỏi tồn (điều chỉnh)
    SELECT k.created_at, 'BLOCKED', k.created_by_name, NULL, NULL, k.qty, NULL, k.warehouse_id, b.batch_code, k.reason
      FROM public.inventory_block k LEFT JOIN public.production_batch b ON b.id = k.batch_id
     WHERE k.pallet_code = p_pallet_code

    UNION ALL
    SELECT ev.created_at, CASE ev.kind WHEN 'RELEASE' THEN 'BLOCK_RELEASED' ELSE 'BLOCK_WRITTEN_OFF' END, ev.actor_name, NULL, NULL,
           ev.qty, NULL, ev.warehouse_id, NULL, COALESCE(ev.note || ' · ', '') || 'chặn vì: ' || k.reason
      FROM public.inventory_block_event ev JOIN public.inventory_block k ON k.id = ev.block_id
     WHERE k.pallet_code = p_pallet_code
  )
  -- HAI NHÓM, KHÔNG TRỘN: `grp='STOCK'` = hàng thật sự bị động vào; `grp='TASK'` = việc được giao/nhận/huỷ.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'grp', CASE WHEN x.kind LIKE 'TASK\_%' THEN 'TASK' ELSE 'STOCK' END,
           'at', x.at, 'kind', x.kind, 'actor', x.actor,
           'from_code', x.from_code, 'to_code', x.to_code,
           'qty_base', x.qty_base, 'qty_cartons', x.qty_cartons,
           'warehouse_id', x.warehouse_id, 'ref', x.ref, 'note', x.note
         ) ORDER BY x.at), '[]'::jsonb)
    INTO v_events
    FROM (
      -- Trần áp cho TỪNG NHÓM, không áp cho cả danh sách
      SELECT * FROM (
        SELECT ev.*,
               row_number() OVER (
                 PARTITION BY (CASE WHEN ev.kind LIKE 'TASK\_%' THEN 'TASK' ELSE 'STOCK' END)
                 ORDER BY ev.at DESC
               ) AS rn
          FROM ev
         WHERE ev.at IS NOT NULL
           AND (p_warehouse_ids IS NULL OR ev.warehouse_id IS NULL OR ev.warehouse_id = ANY(p_warehouse_ids))
      ) z
      WHERE z.rn <= GREATEST(1, LEAST(p_limit, 2000))
    ) x;

  -- Ảnh hiện tại của tem (có thể nhiều dòng nếu tem từng được dùng lại sau khi xuất hết)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'entry_id', ie.id, 'status', ie.status, 'warehouse_id', ie.warehouse_id,
           'warehouse_name', w.name, 'location_code', loc.location_code,
           'material_code', m.material_code, 'material_name', m.short_name, 'category', m.category,
           'entry_unit', m.entry_unit, 'base_unit', m.base_unit, 'units_per_carton', m.units_per_carton,
           'cartons_imported', ie.cartons_imported, 'cartons_remaining', ie.cartons_remaining,
           'production_date', ie.production_date, 'expiry_date', ie.expiry_date, 'batch', ie.batch,
           'import_date', ie.import_date
         ) ORDER BY ie.created_at), '[]'::jsonb)
    INTO v_pallet
    FROM public."InventoryEntry" ie
    LEFT JOIN public."Location"  loc ON loc.id = ie.location_id
    LEFT JOIN public."Warehouse" w   ON w.id   = ie.warehouse_id
    LEFT JOIN public."Material"  m   ON m.id   = ie.material_id
   WHERE ie.pallet_code = p_pallet_code
     AND (p_warehouse_ids IS NULL OR ie.warehouse_id IS NULL OR ie.warehouse_id = ANY(p_warehouse_ids));

  RETURN jsonb_build_object('pallet_code', p_pallet_code, 'entries', v_pallet, 'events', v_events);
END $function$
;

REVOKE ALL ON FUNCTION public.pallet_ledger(text, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pallet_ledger(text, text[], integer) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
