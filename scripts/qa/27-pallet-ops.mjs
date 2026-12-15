// GÓI 27 — DỒN / TÁCH / GỠ NHÓM PALLET (19/08). Lấp lỗ kiểm pre-go-live: pallet-ops đụng TRỰC TIẾP
// tồn kho (INSERT dòng mới + trừ nguồn bằng CAS) mà trước gói này KHÔNG có phép kiểm máy nào canh —
// mọi lần kiểm trước đều là test tay.
//
// Bất biến cốt tử của module: TÁCH/DỒN KHÔNG ĐƯỢC LÀM ĐỔI TỔNG TỒN (Σ cartons_remaining của nguồn
// + các con = số ban đầu, ở MỌI thời điểm, kể cả khi 2 người tách cùng lúc hay khi hoàn tác).
//
// 14 phép kiểm: dồn ghi parent+dời vị trí con · đích-là-con bị chặn · gỡ nhóm · hoàn tác MERGE khôi
// phục parent + chặn hoàn tác lần 2 · tách V1 đặt `.N` vào ĐOẠN SEQ (đoạn 5) + bảo toàn tổng ·
// thiếu qty_semantics → 409 APP_OUTDATED · hoàn tác SPLIT xóa con + trả đủ nguồn · reserved chặn
// tách (khả dụng = remaining − reserved) · ĐUA 2 người tách 60+60 từ 100 → đúng 1 người thắng +
// tổng vẫn 100 · tách V2 đặt `.N` vào ĐUÔI MÃ LÔ (đoạn 3) + cột batch DB giữ mã lô GỐC ·
// mã trùng 2 kho không khai kho → 400, khai kho → chạy.
// usage: node scripts/qa/27-pallet-ops.mjs
import { login, api, check, finish, restAll, restWrite, resolveFixtures, FIX } from './lib.mjs'
import { randomUUID } from 'crypto'

const TAG = 'QAPOPS'
console.log('── GÓI PALLET-OPS (dồn/tách/gỡ nhóm) ──')
await login()
await resolveFixtures()

const nowIso = () => new Date().toISOString()
const vnDate = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const created = { locs: [], entries: [] }
const allCodes = []
// KHO RIÊNG CỦA GÓI (08/10, C49 lặp). Bản cũ dồn / tách trong Kho Ba Vì THẬT và ở khối "luật cất khi dồn / tách" bật luật cất
// "bắt buộc" của Ba Vì rồi trả bản sao lưu — trong lúc chạy người dùng thật bị chặn cất oan, lượt bị ngắt là Ba Vì kẹt "bắt buộc".
const WH_CODE = 'QAPOPSWH'
let WHQ = null
async function sweepWarehouse() {
  for (const w of await restAll('Warehouse', `select=id&code=eq.${WH_CODE}`)) {
    await restWrite('PalletOperation', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('StocktakeLog', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('InventoryEntry', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('Location', 'DELETE', `warehouse_id=eq.${w.id}`).catch(() => {})
    await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`).catch(() => {})
  }
}

// Mã V1: đoạn 3 (chu kỳ) mang TAG để nhận diện/dọn; đoạn 5 = seq (nơi split gắn .N)
const v1 = (seq) => `190826_${FIX.MAT_POOL}_${TAG}_M1_${seq}_B`
// Mã V2: mã lô (đoạn 3) mang TAG; 7 đoạn, QA + giờ đệm space như tem nhà máy
const v2 = (lot) => `${FIX.MAT_POOL};      1;${TAG}${lot};19/08/2026;19/02/2027;      1;05:26`

async function cleanup() {
  // PalletOperation log của gói (lọc theo overlap mảng mã) — dọn để lịch sử thao tác không rác
  if (allCodes.length) {
    const list = `{${allCodes.map(c => `"${c}"`).join(',')}}`
    await restWrite('PalletOperation', 'DELETE', `source_codes=ov.${encodeURIComponent(list)}`).catch(() => {})
    await restWrite('PalletOperation', 'DELETE', `target_codes=ov.${encodeURIComponent(list)}`).catch(() => {})
  }
  // Sổ chuyển vị trí: DỒN pallet kéo tem con sang ô của tem đích ⇒ ghi `StocktakeLog` (từ 18/09).
  // FK entry_id là ON DELETE SET NULL nên xoá pallet KHÔNG hỏng, dòng sổ chỉ ở lại thành bản ghi ma.
  // Quét theo TAG trong pallet_code (cột được ghi thẳng vào sổ) để bắt cả pallet con API tự tạo.
  await restWrite('StocktakeLog', 'DELETE', `pallet_code=like.*${TAG}*`).catch(() => {})
  // Entry: quét theo TAG trong mã (bắt luôn pallet CON do API tạo mà gói không track được id)
  await restWrite('InventoryEntry', 'DELETE', `pallet_code=like.*${TAG}*`).catch(() => {})
  for (const id of created.locs) await restWrite('Location', 'DELETE', `id=eq.${id}`).catch(() => {})
  await sweepWarehouse()
}
// Tàn dư lần chạy hỏng giữa chừng → dọn trước (fixture tự hồi phục)
await restWrite('StocktakeLog', 'DELETE', `pallet_code=like.*${TAG}*`).catch(() => {})
await restWrite('InventoryEntry', 'DELETE', `pallet_code=like.*${TAG}*`).catch(() => {})
for (const o of await restAll('Location', `select=id&location_code=like.${TAG}-*`))
  await restWrite('Location', 'DELETE', `id=eq.${o.id}`)
await sweepWarehouse()

try {
  // ── Fixture: kho QA (QR) + 1 vị trí SIM + các pallet V1/V2 ─────────────────────
  WHQ = (await restWrite('Warehouse', 'POST', null, {
    id: randomUUID(), code: WH_CODE, name: 'QA Dồn / Tách pallet (bộ kiểm tự dùng)', warehouse_type: 'CENTRAL', inventory_mode: 'QR',
    require_gate_on_start: false, require_weigh_on_start: false, is_active: true, work_mode: 'MANUAL', updated_at: nowIso(),
  }))[0].id
  const mkLoc = async (whId, code, extra = {}) => {
    const [row] = await restWrite('Location', 'POST', null, {
      id: randomUUID(), location_code: `${TAG}-${code}`, warehouse_id: whId, max_pallets: 30,
      is_active: true, row: 'QA', shelf: '1', sub_code: `${TAG}-${code}`,
      created_at: nowIso(), updated_at: nowIso(), ...extra,
    })
    created.locs.push(row.id)
    return row.id
  }
  const mkPallet = async (code, qty, whId, locId, extra = {}) => {
    const [row] = await restWrite('InventoryEntry', 'POST', null, {
      id: randomUUID(), pallet_code: code, material_id: FIX.MAT_POOL_ID, warehouse_id: whId,
      location_id: locId, cartons_imported: qty, cartons_remaining: qty, cartons_reserved: 0,
      status: 'IN_STOCK', production_date: '2026-06-01', import_date: vnDate(),
      created_at: nowIso(), updated_at: nowIso(), ...extra,
    })
    created.entries.push(row.id)
    allCodes.push(code)
    return row.id
  }
  const entryOf = async (code, whId = WHQ) => (await restAll('InventoryEntry',
    `select=id,pallet_code,parent_pallet_code,location_id,cartons_imported,cartons_remaining,cartons_reserved,status,batch,origin&pallet_code=eq.${encodeURIComponent(code)}&warehouse_id=eq.${whId}`))[0]
  // Tổng tồn của "gia đình" 1 pallet nguồn (nguồn + mọi con .N) — bất biến bảo toàn
  const familySum = async (prefixLike) => {
    const rows = await restAll('InventoryEntry',
      `select=cartons_remaining&pallet_code=like.${encodeURIComponent(prefixLike)}&warehouse_id=eq.${WHQ}`)
    return rows.reduce((s, r) => s + Number(r.cartons_remaining), 0)
  }

  const locA = await mkLoc(WHQ, 'A')
  const locB = await mkLoc(WHQ, 'B')
  const P1 = v1('901'), P2 = v1('902'), P3 = v1('903')
  await mkPallet(P1, 100, WHQ, locA)
  await mkPallet(P2, 50, WHQ, locB)
  await mkPallet(P3, 30, WHQ, locB)

  // ── [1] DỒN: con nhận parent + DỜI về vị trí đích ──────────────────────────
  {
    const r = await api('/wms/pallet-ops/merge', 'POST', {
      target_pallet_code: P1, child_pallet_codes: [P2, P3], warehouse_id: WHQ,
    })
    const [e2, e3] = [await entryOf(P2), await entryOf(P3)]
    check('[1] Dồn 2 pallet: parent ghi đúng + con DỜI về vị trí pallet đích',
      r.s === 200 && r.j?.data?.merged === 2
      && e2?.parent_pallet_code === P1 && e3?.parent_pallet_code === P1
      && e2?.location_id === locA && e3?.location_id === locA,
      `http=${r.s} merged=${r.j?.data?.merged} p2=${e2?.parent_pallet_code}@${e2?.location_id === locA ? 'A' : '?'}`)
  }

  // ── [2] Đích đang là CON của nhóm khác → chặn ─────────────────────────────
  {
    const r = await api('/wms/pallet-ops/merge', 'POST', {
      target_pallet_code: P2, child_pallet_codes: [P3], warehouse_id: WHQ,
    })
    check('[2] Dồn vào pallet đang là con → 400 (phải chọn pallet đầu nhóm)',
      r.s === 400, `http=${r.s} msg=${r.j?.error?.message}`)
  }

  // ── [2b] ST-46 (15/12): pallet CON đang là ĐẦU nhóm (P1 có P2, P3) → không cho dồn vào pallet khác (nhóm chỉ một tầng) ──
  {
    const P0 = v1('900'); await mkPallet(P0, 10, WHQ, locB)
    const r = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: P0, child_pallet_codes: [P1], warehouse_id: WHQ })
    const e1 = await entryOf(P1)
    check('[2b] Dồn pallet đang là ĐẦU nhóm vào pallet khác → 422 CHILD_IS_GROUP_HEAD, nhóm cũ giữ nguyên (không thành C→B→A)',
      r.s === 422 && r.j?.error?.code === 'CHILD_IS_GROUP_HEAD' && !e1?.parent_pallet_code && e1?.location_id === locA,
      `http=${r.s} code=${r.j?.error?.code} P1.parent=${e1?.parent_pallet_code ?? 'null'}`)
  }

  // Tra op id trực tiếp từ bảng log (đừng qua GET search — V1 code chứa `_` làm ilike lệch)
  const findOp = async (type, code) => (await restAll('PalletOperation',
    `select=id,type,undone_at&type=eq.${type}&undone_at=is.null&target_codes=cs.{${encodeURIComponent(code)}}&order=created_at.desc&limit=1`))[0]
    ?? (await restAll('PalletOperation',
      `select=id,type,undone_at&type=eq.${type}&undone_at=is.null&source_codes=cs.{${encodeURIComponent(code)}}&order=created_at.desc&limit=1`))[0]

  // ── [3] HOÀN TÁC MERGE: khôi phục parent + vị trí; hoàn tác lần 2 bị chặn ──
  {
    const mergeOp = await findOp('MERGE', P1)
    const u = await api(`/wms/pallet-ops/${mergeOp?.id}/undo`, 'POST')
    const [e2, e3] = [await entryOf(P2), await entryOf(P3)]
    check('[3] Hoàn tác DỒN: con về lại parent=null + vị trí cũ',
      u.s === 200 && !e2?.parent_pallet_code && !e3?.parent_pallet_code
      && e2?.location_id === locB && e3?.location_id === locB,
      `http=${u.s} p2loc=${e2?.location_id === locB ? 'B' : '?'}`)
    const u2 = await api(`/wms/pallet-ops/${mergeOp?.id}/undo`, 'POST')
    check('[3b] Hoàn tác LẦN 2 cùng thao tác → 400 (không nhân đôi việc khôi phục)',
      u2.s === 400, `http=${u2.s}`)
  }

  // ── [3c] ST-07 (14/12): dồn KHÔNG gửi Kho thì pallet con lấy theo mã ở mọi kho — pallet kho khác bị kéo
  // về ô kho này (cột warehouse_id vẫn kho cũ). Cùng luật Chuyển vị trí: khác kho → 422.
  {
    const locX = await mkLoc(FIX.WH_QTY.id, 'XM')
    const XK = v1('911'); await mkPallet(XK, 10, FIX.WH_QTY.id, locX)
    const r = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: P1, child_pallet_codes: [XK] })
    const ex = await entryOf(XK, FIX.WH_QTY.id)
    check('[3c] Dồn pallet của KHO KHÁC vào pallet đích (không gửi Kho) → 422 CROSS_WAREHOUSE, pallet con đứng yên',
      r.s === 422 && r.j?.error?.code === 'CROSS_WAREHOUSE' && ex?.location_id === locX && !ex?.parent_pallet_code,
      `http=${r.s} code=${r.j?.error?.code} · con ở ${ex?.location_id === locX ? 'ô cũ' : 'ô KHÁC'} parent=${ex?.parent_pallet_code}`)
  }

  // ── [3d] ST-07: hoàn tác DỒN sau khi 1 pallet con đã XUẤT → pallet đã xuất giữ nguyên (không bị kéo về ô
  // cũ, không gắn lại vào sổ), pallet còn lại trả ô cũ QUA cửa chuyển vị trí và có dòng Sổ chuyển vị trí.
  {
    await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: P1, child_pallet_codes: [P2, P3], warehouse_id: WHQ })
    const op = await findOp('MERGE', P1)
    const e3 = await entryOf(P3)
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${e3.id}`, { status: 'EXPORTED', cartons_remaining: 0, updated_at: nowIso() })
    const t0 = nowIso()
    const u = await api(`/wms/pallet-ops/${op?.id}/undo`, 'POST')
    const [a2, a3] = [await entryOf(P2), await entryOf(P3)]
    const e2 = await entryOf(P2)
    const logs = await restAll('StocktakeLog', `select=id&entry_id=eq.${e2?.id}&location_changed_to=eq.${locB}&created_at=gte.${encodeURIComponent(t0)}`).catch(() => [])
    check('[3d] Hoàn tác DỒN khi 1 con đã xuất: con đã xuất GIỮ ô + parent, con còn tồn về ô cũ, có Sổ chuyển vị trí, báo partial',
      u.s === 200 && u.j?.data?.partial === true
        && a3?.location_id === locA && a3?.parent_pallet_code === P1
        && a2?.location_id === locB && !a2?.parent_pallet_code && logs.length >= 1,
      `http=${u.s} partial=${u.j?.data?.partial} · đã xuất: ô ${a3?.location_id === locA ? 'A (giữ)' : 'ĐỔI'} parent=${a3?.parent_pallet_code} · còn tồn: ô ${a2?.location_id === locB ? 'B' : '?'} parent=${a2?.parent_pallet_code} · sổ=${logs.length}`)
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${e3.id}`, { status: 'IN_STOCK', cartons_remaining: 30, parent_pallet_code: null, location_id: locB, updated_at: nowIso() })
  }

  // ── [4] TÁCH V1: `.N` vào đoạn SEQ + bảo toàn tổng ────────────────────────
  {
    const r = await api('/wms/pallet-ops/split', 'POST', {
      source_pallet_code: P1, children: [{ qty: 30 }], warehouse_id: WHQ,
    })
    const childCode = r.j?.data?.children?.[0]?.pallet_code
    if (childCode) allCodes.push(childCode)
    const sum = await familySum(`190826_${FIX.MAT_POOL}_${TAG}_M1_901*`)
    check('[4] Tách V1 30/100: mã con = đoạn seq "901.1" + nguồn còn 70 + TỔNG GIA ĐÌNH vẫn 100',
      r.s === 200 && childCode === `190826_${FIX.MAT_POOL}_${TAG}_M1_901.1_B`
      && Number(r.j?.data?.source_remaining) === 70 && sum === 100,
      `http=${r.s} child=${childCode} remain=${r.j?.data?.source_remaining} sum=${sum}`)
    // [4s] ST-45 (15/12): Sổ pallet — tem con tách ra kể "tách từ <tem gốc>"; tem đã DỒN (P2 có parent = P1) không bị kể là tách
    const lc = childCode ? await api(`/wms/inventory/pallet-ledger?pallet_code=${encodeURIComponent(childCode)}`) : null
    const lm = await api(`/wms/inventory/pallet-ledger?pallet_code=${encodeURIComponent(P2)}`)
    const recC = (lc?.j?.data?.events ?? []).find(x => x.kind === 'RECEIVED')
    const recM = (lm.j?.data?.events ?? []).find(x => x.kind === 'RECEIVED')
    check('[4s] Sổ pallet: tem con ghi "tách từ <gốc>", tem đã dồn KHÔNG bị ghi "tách từ"',
      recC?.ref === `tách từ ${P1}` && !String(recM?.ref ?? '').startsWith('tách từ'),
      `con=${recC?.ref ?? 'TRỐNG'} · tem dồn=${recM?.ref ?? 'TRỐNG'}`)
  }

  // ── [4b] TÁCH phải GIỮ ngày hàng vào kho của pallet gốc ───────────────────
  // `import_date` = NGÀY HÀNG THỰC TẾ VÀO KHO (user chốt 09/09/2026). Tách là xử lý NỘI BỘ, không có
  // hàng mới nào vào kho ⇒ pallet con giữ nguyên ngày của gốc. Trước đây đóng dấu hôm nay: pallet
  // tồn 6 tháng chỉ cần tách một lần là "trẻ" lại và rơi khỏi Hàng chậm / Không luân chuyển / tuổi
  // tồn — che số liệu mà không để lại dấu vết nào. NSX/HSD/mã lô/QA vốn đã kế thừa, chỉ sót ngày nhập.
  {
    const CU = '2026-05-10'
    const OLD = v1('909')          // 901–908 đã dùng ở các mục khác của gói
    await mkPallet(OLD, 40, WHQ, locA, { import_date: CU })
    const r = await api('/wms/pallet-ops/split', 'POST', {
      source_pallet_code: OLD, children: [{ qty: 15 }], warehouse_id: WHQ,
    })
    const childCode = r.j?.data?.children?.[0]?.pallet_code
    if (childCode) allCodes.push(childCode)
    const [child] = childCode ? await restAll('InventoryEntry',
      `select=import_date,update_date&pallet_code=eq.${encodeURIComponent(childCode)}&warehouse_id=eq.${WHQ}`) : []
    const ngayCon = String(child?.import_date ?? '').slice(0, 10)
    check('[4b] Tách pallet cũ: con GIỮ ngày hàng vào kho của gốc, không đóng dấu hôm nay',
      r.s === 200 && ngayCon === CU,
      `http=${r.s} gốc=${CU} con=${ngayCon || '(trống)'} hôm-nay=${vnDate()}`)
  }

  // ── [4c] TÁCH phải GIỮ NCC · nơi nhận (NMSX) · HSD theo NCC của pallet gốc (19/11, C123) ──
  // Hàng NVL của NCC: NCC quyết định HSD (ngoại lệ theo NCC) ⇒ %Date. Trước đây con mất cả ba ⇒ HSD con tính theo
  // HSD mặc định của mã, tem con in trống ô NCC. Cửa sinh tem con còn lại (nhận hàng lẻ trả về) vốn đã chép đủ.
  {
    const [ncc] = await restAll('TransportCompany', 'select=id&limit=1')
    const SRCN = v1('910')
    await mkPallet(SRCN, 40, WHQ, locA, { ncc_id: ncc?.id ?? null, nmsx: 'B', shelf_life_days: 200 })
    const r = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SRCN, children: [{ qty: 10 }], warehouse_id: WHQ })
    const childCode = r.j?.data?.children?.[0]?.pallet_code
    if (childCode) allCodes.push(childCode)
    const [child] = childCode ? await restAll('InventoryEntry',
      `select=ncc_id,nmsx,shelf_life_days&pallet_code=eq.${encodeURIComponent(childCode)}&warehouse_id=eq.${WHQ}`) : []
    check('[4c] Tách: pallet con GIỮ NCC + NMSX + HSD theo NCC của gốc',
      r.s === 200 && !!ncc?.id && child?.ncc_id === ncc.id && child?.nmsx === 'B' && Number(child?.shelf_life_days) === 200,
      `http=${r.s} ncc=${child?.ncc_id === ncc?.id ? 'giữ' : child?.ncc_id ?? 'MẤT'} nmsx=${child?.nmsx ?? 'MẤT'} hsd=${child?.shelf_life_days ?? 'MẤT'}`)
  }

  // ── [4d] ST-05 (14/12): trạng thái sau khi tách đi MỘT luật (inventory_entry_status) ─────────────
  //  · gốc CÁCH LY → con cũng cách ly (trước: con cứng IN_STOCK = "rửa" hàng cách ly thành hàng xuất được)
  //  · gốc đang NHẶT LẺ (có giữ chỗ) → gốc vẫn LOOSE_PICKING (trước: đè thành PARTIAL)
  //  · tách HẾT gốc → gốc EXPORTED (trước: PARTIAL với tồn 0)
  {
    const SQ = v1('921'); await mkPallet(SQ, 40, WHQ, locA, { status: 'QUARANTINE' })
    const rq = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SQ, children: [{ qty: 10 }], warehouse_id: WHQ })
    const kq = rq.j?.data?.children?.[0]
    for (const c of rq.j?.data?.children ?? []) allCodes.push(c.pallet_code)
    const SL = v1('922'); await mkPallet(SL, 100, WHQ, locA, { status: 'LOOSE_PICKING', cartons_reserved: 20 })
    const rl = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SL, children: [{ qty: 30 }], warehouse_id: WHQ })
    for (const c of rl.j?.data?.children ?? []) allCodes.push(c.pallet_code)
    const SA = v1('923'); await mkPallet(SA, 25, WHQ, locA)
    const ra = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SA, children: [{ qty: 25 }], warehouse_id: WHQ })
    for (const c of ra.j?.data?.children ?? []) allCodes.push(c.pallet_code)
    const [gq, gl, ga] = [await entryOf(SQ), await entryOf(SL), await entryOf(SA)]
    const kqRow = kq ? (await restAll('InventoryEntry', `select=status&id=eq.${kq.id}`))[0] : null
    check('[4d] Tách giữ đúng trạng thái: con của hàng cách ly vẫn cách ly · gốc đang nhặt lẻ giữ LOOSE_PICKING · tách hết gốc → EXPORTED',
      rq.s === 200 && kqRow?.status === 'QUARANTINE' && Number(gq?.cartons_remaining) === 30
        && rl.s === 200 && gl?.status === 'LOOSE_PICKING' && Number(gl?.cartons_remaining) === 70
        && ra.s === 200 && ga?.status === 'EXPORTED' && Number(ga?.cartons_remaining) === 0,
      `cách ly: http=${rq.s} con=${kqRow?.status} gốc còn ${gq?.cartons_remaining} · nhặt lẻ: http=${rl.s} gốc=${gl?.status} còn ${gl?.cartons_remaining} · tách hết: http=${ra.s} gốc=${ga?.status} còn ${ga?.cartons_remaining}`)
  }

  // ── [5] Thiếu qty_semantics → 409 APP_OUTDATED (chặn bundle cũ) ────────────
  {
    // api() tự gắn qty_semantics — gọi fetch trần qua api() với body mảng? Không: gửi cờ SAI giá trị
    const r = await api('/wms/pallet-ops/split', 'POST', {
      qty_semantics: 'carton', source_pallet_code: P1, children: [{ qty: 5 }], warehouse_id: WHQ,
    })
    check('[5] qty_semantics ≠ base → 409 APP_OUTDATED (không ghi gì)',
      r.s === 409, `http=${r.s} code=${r.j?.error?.code}`)
  }

  // ── [6] HOÀN TÁC SPLIT: xóa con + trả đủ nguồn về 100 ─────────────────────
  {
    const splitOp = await findOp('SPLIT', P1)
    const u = await api(`/wms/pallet-ops/${splitOp?.id}/undo`, 'POST')
    const src = await entryOf(P1)
    const child = await entryOf(`190826_${FIX.MAT_POOL}_${TAG}_M1_901.1_B`)
    check('[6] Hoàn tác TÁCH: pallet con biến mất + nguồn về đủ 100 + status IN_STOCK',
      u.s === 200 && !child && Number(src?.cartons_remaining) === 100 && src?.status === 'IN_STOCK',
      `http=${u.s} remain=${src?.cartons_remaining} child=${child ? 'CÒN' : 'đã xóa'}`)
  }

  // ── [7] RESERVED chặn tách: khả dụng = remaining − reserved ────────────────
  {
    const src = await entryOf(P1)
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${src.id}`, { cartons_reserved: 80, updated_at: nowIso() })
    const r = await api('/wms/pallet-ops/split', 'POST', {
      source_pallet_code: P1, children: [{ qty: 30 }], warehouse_id: WHQ,
    })
    await restWrite('InventoryEntry', 'PATCH', `id=eq.${src.id}`, { cartons_reserved: 0, updated_at: nowIso() })
    check('[7] Đang giữ chỗ 80/100 → tách 30 bị chặn (khả dụng chỉ 20 — không cắn vào hàng đã soạn)',
      r.s === 400 && (await familySum(`190826_${FIX.MAT_POOL}_${TAG}_M1_901*`)) === 100,
      `http=${r.s} msg=${(r.j?.error?.message ?? '').slice(0, 60)}`)
  }

  // ── [8] ĐUA: 2 người cùng tách 60 từ 100 → đúng 1 thắng, tổng vẫn 100 ──────
  {
    const [ra, rb] = await Promise.all([
      api('/wms/pallet-ops/split', 'POST', { source_pallet_code: P1, children: [{ qty: 60 }], warehouse_id: WHQ }),
      api('/wms/pallet-ops/split', 'POST', { source_pallet_code: P1, children: [{ qty: 60 }], warehouse_id: WHQ }),
    ])
    for (const r of [ra, rb]) for (const c of r.j?.data?.children ?? []) allCodes.push(c.pallet_code)
    const wins = [ra, rb].filter(r => r.s === 200).length
    const loserOk = [ra, rb].every(r => [200, 400, 409].includes(r.s))   // 500 = bug đua đặt tên (23505 thô)
    const sum = await familySum(`190826_${FIX.MAT_POOL}_${TAG}_M1_901*`)
    check('[8] Đua 60+60/100: đúng 1 người thắng, người thua nhận 400/409 SẠCH (không 500) + tổng vẫn 100',
      wins === 1 && loserOk && sum === 100, `wins=${wins} http=[${ra.s},${rb.s}] sum=${sum}`)
  }

  // ── [9] TÁCH V2: `.N` vào ĐUÔI MÃ LÔ (đoạn 3), cột batch giữ mã lô GỐC ─────
  {
    const V2SRC = v2('260819A01')
    await mkPallet(V2SRC, 40, WHQ, locA, { batch: `${TAG}260819A01`, expiry_date: '2027-02-19' })
    const r = await api('/wms/pallet-ops/split', 'POST', {
      source_pallet_code: V2SRC, children: [{ qty: 10 }], warehouse_id: WHQ,
    })
    const childCode = r.j?.data?.children?.[0]?.pallet_code
    if (childCode) allCodes.push(childCode)
    const child = childCode ? await entryOf(childCode) : null
    check('[9] Tách V2: `.1` gắn vào đuôi MÃ LÔ (đoạn 3, KHÔNG phải cuối chuỗi) + cột batch giữ mã lô gốc',
      r.s === 200 && childCode === v2('260819A01.1')
      && child?.batch === `${TAG}260819A01` && Number(r.j?.data?.source_remaining) === 30,
      `http=${r.s} child=${childCode} batch=${child?.batch}`)
  }

  // ── [10] Mã trùng 2 KHO: không khai kho → 400; khai kho → chạy ─────────────
  {
    const DUP = v1('904')
    await mkPallet(DUP, 20, WHQ, locA)
    const [qtyLoc] = await restAll('Location', `select=id&warehouse_id=eq.${FIX.WH_QTY.id}&is_active=is.true&limit=1`)
    await mkPallet(DUP, 20, FIX.WH_QTY.id, qtyLoc?.id ?? null)
    const r1 = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: DUP, children: [{ qty: 5 }] })
    const r2 = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: DUP, children: [{ qty: 5 }], warehouse_id: WHQ })
    for (const c of r2.j?.data?.children ?? []) allCodes.push(c.pallet_code)
    check('[10] Mã có ở 2 kho: thiếu warehouse_id → 400 bắt chọn kho; khai kho → tách đúng kho đó',
      r1.s === 400 && r2.s === 200
      && Number((await entryOf(DUP, WHQ))?.cartons_remaining) === 15
      && Number((await entryOf(DUP, FIX.WH_QTY.id))?.cartons_remaining) === 20,
      `noWh=${r1.s} wh=${r2.s}`)
  }

  // ── [11] GỠ NHÓM: dồn lại rồi ungroup → parent sạch ───────────────────────
  {
    await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: P1, child_pallet_codes: [P2], warehouse_id: WHQ })
    const r = await api('/wms/pallet-ops/ungroup', 'POST', { pallet_codes: [P2], warehouse_id: WHQ })
    const e2 = await entryOf(P2)
    check('[11] Gỡ nhóm: ungrouped=1 + parent về null',
      r.s === 200 && r.j?.data?.ungrouped === 1 && !e2?.parent_pallet_code,
      `http=${r.s} n=${r.j?.data?.ungrouped}`)
  }
  // ── [12] LUẬT CẤT BẮT BUỘC áp cho Dồn/Tách (bịt lỗ 25/08) ─────────────────
  // Trước fix: tách đặt con vào Ô BẤT KỲ + dồn kéo con về ô đích mà KHÔNG qua luật cất, không
  // kiểm cùng kho, không sức chứa — kho bật "bắt buộc" vẫn bị lách qua 2 cửa này. Đích do người
  // chọn = một lần CẤT HÀNG; giữ chỗ pallet nguồn thì miễn (hàng không di chuyển).
  {
    const [whRow] = await restAll('Warehouse', `select=putaway_enforced&id=eq.${WHQ}`)
    const putBackup = whRow?.putaway_enforced ?? []
    const setPut = (enforced) => api(`/masterdata/warehouses/${WHQ}`, 'PUT', { putaway_enforced: enforced })
    const waitCfg = () => new Promise(r => setTimeout(r, 31_000))   // cache cấu hình 30s/instance
    const locNoIn = await mkLoc(WHQ, 'NOIN', { slot_no_in: true })
    const locCap  = await mkLoc(WHQ, 'CAP1', { max_pallets: 1 })
    const SRC3 = v1('905'); await mkPallet(SRC3, 100, WHQ, locA)
    const OCC  = v1('906'); await mkPallet(OCC, 10, WHQ, locCap)
    try {
      await setPut(['NO_IN']); await waitCfg()
      const a = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SRC3, children: [{ qty: 10 }], warehouse_id: WHQ, location_id: locNoIn })
      check('[12a] Kho BẮT BUỘC NO_IN: tách sang ô cấm → 422 PUTAWAY_VIOLATION, không sinh con, nguồn nguyên 100',
        a.s === 422 && a.j?.error?.code === 'PUTAWAY_VIOLATION' && a.j?.error?.blocked === 'NO_IN'
        && Number((await entryOf(SRC3))?.cartons_remaining) === 100,
        `http=${a.s} code=${a.j?.error?.code}`)
      const b = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SRC3, children: [{ qty: 10 }], warehouse_id: WHQ })
      for (const c of b.j?.data?.children ?? []) allCodes.push(c.pallet_code)
      check('[12b] Giữ chỗ pallet nguồn (không truyền vị trí) → tách vẫn chạy, không ngõ cụt', b.s === 200, `http=${b.s}`)
      const TGN = v1('907'); await mkPallet(TGN, 10, WHQ, locNoIn)
      const KID = v1('908'); await mkPallet(KID, 10, WHQ, locA)
      const cM = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: TGN, child_pallet_codes: [KID], warehouse_id: WHQ })
      check('[12c] Dồn về pallet đích đang đứng trong ô cấm → 422, pallet con đứng yên',
        cM.s === 422 && cM.j?.error?.code === 'PUTAWAY_VIOLATION' && (await entryOf(KID))?.location_id === locA,
        `http=${cM.s} code=${cM.j?.error?.code}`)
      // [12c2] ST-46: lỗi mang MÃ vi phạm để màn Dồn / Tách dựng hộp lý do; gửi lại kèm lý do (người có quyền duyệt) → dồn chạy
      const cM2 = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: TGN, child_pallet_codes: [KID], warehouse_id: WHQ, putaway_override_reason: 'NO_SPACE' })
      check('[12c2] Lỗi 422 kèm blocked=NO_IN; gửi lại kèm lý do vượt luật → dồn chạy, con về ô của đích',
        cM.j?.error?.blocked === 'NO_IN' && cM2.s === 200 && (await entryOf(KID))?.location_id === locNoIn,
        `blocked=${cM.j?.error?.blocked} lần 2 http=${cM2.s} ${cM2.j?.error?.code ?? ''}`)
      if (cM2.s === 200) await api(`/wms/pallet-ops/${(await findOp('MERGE', TGN))?.id}/undo`, 'POST')
      await setPut([]); await waitCfg()
      const dM = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: TGN, child_pallet_codes: [KID], warehouse_id: WHQ })
      check('[12d] Mức CẢNH BÁO: dồn chạy + response nói ra vi phạm (putaway_warning, không im lặng)',
        dM.s === 200 && /không đưa hàng vào/i.test(dM.j?.data?.putaway_warning ?? ''),
        `http=${dM.s} warn=${dM.j?.data?.putaway_warning ?? 'KHÔNG'}`)
      // Kho QTY không có vị trí sẵn (pool không vị trí) → tự tạo 1 ô ở kho khác để thử guard cùng-kho
      const locOtherWh = await mkLoc(FIX.WH_QTY.id, 'XWH')
      const eS = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SRC3, children: [{ qty: 5 }], warehouse_id: WHQ, location_id: locOtherWh })
      check('[12e] Tách sang vị trí của KHO KHÁC → 400 (trước fix: pallet con "dịch chuyển" sang kho khác)',
        eS.s === 400, `http=${eS.s}`)
      const fS = await api('/wms/pallet-ops/split', 'POST', { source_pallet_code: SRC3, children: [{ qty: 5 }], warehouse_id: WHQ, location_id: locCap })
      check('[12f] Ô đã kín chỗ → tách vào đó 400 LOCATION_FULL (trước fix: vượt sức chứa âm thầm)',
        fS.s === 400 && fS.j?.error?.code === 'LOCATION_FULL', `http=${fS.s} code=${fS.j?.error?.code}`)
    } finally {
      await api(`/masterdata/warehouses/${WHQ}`, 'PUT', { putaway_enforced: putBackup })
    }
  }

  // ── [13] ST-C04c (15/12, user để Claude chọn): chuyển pallet ĐẦU NHÓM đã dồn ⇒ cả nhóm đi theo. Tem con đã bị chuyển
  // riêng sang ô khác thì không bị kéo về; ô 1 chỗ vẫn nhận (con chồng trên đầu nhóm, cùng luật lúc Dồn); Sổ chuyển vị trí có
  // dòng cho tem con, và tem con KHÔNG bị tính đã kiểm (người quét tem đầu nhóm). Bản cũ: chỉ tem đầu nhóm đổi ô, con ở lại ô cũ.
  {
    const locG  = await mkLoc(WHQ, 'G')
    const locG1 = await mkLoc(WHQ, 'G1', { max_pallets: 1 })
    const locG2 = await mkLoc(WHQ, 'G2')
    const H = v1('951'), K1 = v1('952'), K2 = v1('953')
    await mkPallet(H, 20, WHQ, locG); await mkPallet(K1, 5, WHQ, locG); await mkPallet(K2, 5, WHQ, locG)
    const m = await api('/wms/pallet-ops/merge', 'POST', { target_pallet_code: H, child_pallet_codes: [K1, K2], warehouse_id: WHQ })
    const s = await api('/wms/inventory/bulk-location', 'PATCH', { ids: [(await entryOf(K2)).id], location_id: locG2 })
    const r = await api('/wms/inventory/bulk-location', 'PATCH', { ids: [(await entryOf(H)).id], location_id: locG1, count_as_stocktake: true })
    const [aH, aK1, aK2] = [await entryOf(H), await entryOf(K1), await entryOf(K2)]
    const logK1 = await restAll('StocktakeLog', `select=id,note,is_count,location_from_id&entry_id=eq.${aK1?.id}&location_changed_to=eq.${locG1}`)
    const k1 = (await restAll('InventoryEntry', `select=stocktake_at&id=eq.${aK1?.id}`))[0]
    const where = (l) => l === locG1 ? 'G1' : l === locG2 ? 'G2' : l === locG ? 'Ô CŨ' : '?'
    check('[13] Chuyển pallet ĐẦU NHÓM ⇒ tem con cùng ô đi theo (ô 1 chỗ vẫn nhận), con đã chuyển riêng ở yên, sổ có dòng tem con, con không bị tính đã kiểm',
      m.s === 200 && s.s === 200 && r.s === 200 && aH?.location_id === locG1 && aK1?.location_id === locG1 && aK2?.location_id === locG2
      && logK1.length === 1 && /đầu nhóm/.test(logK1[0].note ?? '') && logK1[0].location_from_id === locG
      && logK1[0].is_count !== true && !k1?.stocktake_at,
      `http dồn=${m.s} riêng=${s.s} chuyển=${r.s} ${r.j?.error?.code ?? ''} · đầu=${where(aH?.location_id)} con1=${where(aK1?.location_id)} con2=${where(aK2?.location_id)} · sổ=${logK1.length} "${logK1[0]?.note ?? ''}" kiểm=${k1?.stocktake_at ? 'CÓ' : 'không'}`)
  }
} catch (e) {
  check('gói chạy không nổ', false, String(e))
} finally {
  await cleanup()
  // Verify dọn 0 sót
  const left = await restAll('InventoryEntry', `select=id&pallet_code=like.*${TAG}*`)
  check('[dọn] 0 tàn dư InventoryEntry sau cleanup', left.length === 0, `còn ${left.length}`)
}

finish('PALLET-OPS')
