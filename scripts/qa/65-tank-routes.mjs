// GÓI 65 — MES: LOẠI BỒN · QUY TRÌNH BỒN THEO MÃ BTP · MẺ NHIỀU BỒN (chia đều) · PHIẾU BASE / DỊCH (29/11 — user chốt qua ảnh viết tay
// + bảng 19 tình huống; migration 20261129_mes_tank_routes, docs/modules/production.md mục "Quy trình bồn").
// Điều phải giữ (số trong ngoặc = dòng của bảng tình huống user duyệt):
//   [1] Loại bồn là danh mục tự thêm; loại đang có bồn / đang nằm trong quy trình không ngừng dùng được
//   [2] Sơ đồ sai (thiếu Rót · ô lẻ · vòng lặp) ⇒ 422 kèm ĐÚNG ô sai (1); bồn ghim sai loại ⇒ chặn; trùng tên ⇒ 409
//   [3] Sơ đồ có nhánh Dịch ⇔ mã có mã dịch kèm theo (2); đúng MỘT quy trình mặc định; sửa sơ đồ đang gán làm lệch ⇒ chặn; xoá khi đang gán ⇒ chặn
//   [4] Mở mẻ: quy trình mặc định tự chọn (5) · mã có dịch ⇒ 2 phiếu cùng số mẻ, mã lô Dịch = mã lô Base + "-D" (6) · bồn đúng chặng đầu của nhánh,
//       một bồn không nhận cả Base lẫn Dịch (7) · chia đều, bồn thiếu chỗ ⇒ chặn (8) · mã lô = mã bồn Base ĐẦU TIÊN · mã chưa khai quy trình chạy như cũ (4)
//   [5] Đổi bồn khi chưa nạp ⇒ mã lô cả hai phiếu đổi theo (9) · mẻ giữ bản sơ đồ lúc mở (3)
//   [6] Tem theo phiếu: quét ở bất kỳ bồn nào phiếu khai; bồn của phiếu kia ⇒ sai bồn (11)
//   [7] Nạp: một số tổng chia đều, phần lẻ dồn bồn đầu (12); đã nạp ⇒ không đổi bồn (9)
//   [8] Chuyển chặng: chặng cần QA mà lô chưa đạt ⇒ chặn; QA theo TỪNG bồn (18) · bỏ chặng ⇒ chặn (15) · đường có máy ⇒ bắt khai máy (14) ·
//       ngoài quy trình: thiếu lý do 422, có lý do thì ghi vết (15)
//   [9] Hoà chung: lô Dịch vào bồn hoà chung mang mã BTP, bồn vẫn một mã; mã khác ⇒ chặn (16); rút khi mới có một nhánh ⇒ CẢNH BÁO, vẫn rút (user chọn)
//   [10] Máy rót chỉ rút ở chặng cuối: bồn trộn / đệm / Asep nhánh không hiện ở Sổ đóng gói, hàm rút chặn (17)
//   [11] Truy xuất: tra phiếu nào cũng ra cả mẻ (Base + Dịch) kèm đường đi qua bồn + máy (19)
//   [12] Huỷ: phiếu Base còn phiếu Dịch mở ⇒ huỷ phiếu Dịch trước
// Fixture QA65: kho cha QA65_PARENT + kho phụ QA65_CB · mã QA65* · bồn QA65-* · quy trình tên "QA65 …" — dọn bằng PostgREST.
import { login, api, restAll, restWrite, restRpc, check, finish } from './lib.mjs'

const PACK = '65-tank-routes'
await login()
const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ts = () => new Date().toISOString()
const WP = 'QA65_PARENT', WC = 'QA65_CB'
const M_BTP = 'QA65_BTP', M_DICH = 'QA65_DICH', M_PLAIN = 'QA65_PLAIN', M_OLD = 'QA65_OLD', M_RM = 'QA65_RM'
const num = (v) => Number(v ?? 0)
const code = (r) => r.j?.error?.code
const msg = (r) => String(r.j?.error?.message ?? '').slice(0, 160)

async function cleanup() {
  const tanks = await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)
  const batches = await restAll('production_batch', `select=id,parent_batch_id&warehouse_id=eq.${WC}`)
  const tIn = tanks.map(t => t.id).join(','), bIn = batches.map(b => b.id).join(',')
  if (tanks.length) { await restWrite('tank_movement', 'DELETE', `tank_id=in.(${tIn})`); await restWrite('tank_lot', 'DELETE', `tank_id=in.(${tIn})`) }
  if (batches.length) {
    for (const t of ['batch_consumption', 'batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank']) await restWrite(t, 'DELETE', `batch_id=in.(${bIn})`)
    const kids = batches.filter(b => b.parent_batch_id)
    if (kids.length) await restWrite('production_batch', 'DELETE', `id=in.(${kids.map(b => b.id).join(',')})`)   // phiếu Dịch trước (trỏ về phiếu Base)
    await restWrite('production_batch', 'DELETE', `warehouse_id=eq.${WC}`)
  }
  const mats = [M_BTP, M_DICH, M_PLAIN, M_OLD, M_RM].join(',')
  await restWrite('production_material_route', 'DELETE', `material_id=in.(${mats})`)
  await restWrite('production_route', 'DELETE', 'name=like.QA65*')
  if (tanks.length) await restWrite('production_tank', 'DELETE', `id=in.(${tIn})`)
  await restWrite('production_tank_type', 'DELETE', 'code=like.QA65*')
  await restWrite('Material', 'PATCH', `id=in.(${mats})`, { companion_material_id: null, updated_at: ts() })
  await restWrite('production_recipe', 'DELETE', `material_id=in.(${mats})`)
  await restWrite('Material', 'DELETE', `id=in.(${mats})`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QA65PARENT', name: 'QA65 — nhà máy (bộ kiểm tự dùng)', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'Z', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'QA65CB', name: 'QA65 — kho chế biến', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  const MAT = (id, c, desc, btp) => ({ id, material_code: c, material_description: desc, short_name: desc, base_unit: 'KG', is_semi_finished: btp, updated_at: ts() })
  await restWrite('Material', 'POST', null, [
    MAT(M_BTP, 'QA65BTP', 'QA65 SP thạch (base)', true), MAT(M_DICH, 'QA65DICH', 'QA65 dịch thạch', true),
    MAT(M_PLAIN, 'QA65PLAIN', 'QA65 sữa tươi', true), MAT(M_OLD, 'QA65OLD', 'QA65 mã chưa khai quy trình', true), MAT(M_RM, 'QA65RM', 'QA65 NVL', false),
  ])

  // ── [1] LOẠI BỒN ──
  const types = await api('/wms/production/tank-types')
  check('[1a] danh mục loại bồn có sẵn Trộn · Đệm · Asep', ['TRON', 'DEM', 'ASEP'].every(c => (types.j?.data ?? []).some(t => t.code === c && t.is_active)), `${(types.j?.data ?? []).length} loại`)
  const ty1 = await api('/wms/production/tank-types', 'POST', { name: 'QA65 thử nghiệm' })
  check('[1b] thêm loại bồn bằng TÊN ⇒ mã tự ghép không dấu', ty1.s === 201 && ty1.j?.data?.code === 'QA65_THU_NGHIEM', `${ty1.s} ${ty1.j?.data?.code ?? msg(ty1)}`)
  const ty1dup = await api('/wms/production/tank-types', 'POST', { name: 'qa65 Thử Nghiệm' })
  check('[1c] trùng loại bồn ⇒ 409', ty1dup.s === 409, `${ty1dup.s} ${code(ty1dup)}`)

  const TANK = async (c, type, capacity = 1000) => (await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: c, capacity, unit: 'KG', ...(type ? { tank_type: type } : {}) })).j?.data
  const [TR1, TR2, TR3, TR4, DE1, DE2, AS1, AS2, ASM, X1, TX] = [
    await TANK('QA65-TR1', 'TRON'), await TANK('QA65-TR2', 'TRON'), await TANK('QA65-TR3', 'TRON'), await TANK('QA65-TR4', 'TRON'),
    await TANK('QA65-DE1', 'DEM', 3000), await TANK('QA65-DE2', 'DEM', 3000),
    await TANK('QA65-AS1', 'ASEP', 5000), await TANK('QA65-AS2', 'ASEP', 5000), await TANK('QA65-ASM', 'ASEP', 5000),
    await TANK('QA65-X1', null, 2000), await TANK('QA65-TX', 'QA65_THU_NGHIEM'),
  ]
  check('[1d] bồn khai loại lúc tạo', TR1?.tank_type === 'TRON' && X1?.tank_type == null && TX?.tank_type === 'QA65_THU_NGHIEM', `${TR1?.tank_type} / ${X1?.tank_type} / ${TX?.tank_type}`)
  const tyBad = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'QA65-BAD', capacity: 10, unit: 'KG', tank_type: 'KHONGCO' })
  check('[1e] loại bồn không có trong danh mục ⇒ 422', tyBad.s === 422, `${tyBad.s} ${code(tyBad)}`)
  const tyOff = await api('/wms/production/tank-types/QA65_THU_NGHIEM', 'PATCH', { is_active: false })
  check('[1f] loại đang có bồn ⇒ không ngừng dùng được', tyOff.s === 409 && code(tyOff) === 'TANK_TYPE_IN_USE', `${tyOff.s} ${msg(tyOff)}`)
  const tx2 = await api(`/wms/production/tanks/${TX.id}`, 'PATCH', { tank_type: 'DEM' })
  check('[1g] đổi loại của bồn', tx2.s === 200 && tx2.j?.data?.tank_type === 'DEM', `${tx2.s} ${tx2.j?.data?.tank_type}`)

  // ── [2] SƠ ĐỒ ──
  const N = (id, name, type, extra = {}) => ({ id, kind: 'tank', name, type, x: 0, y: 0, ...extra })
  const ROT = { id: 'rot', kind: 'fill', name: 'Rót', x: 0, y: 0 }
  const G_UHT = { nodes: [N('tron', 'Trộn', 'TRON', { qa: true }), N('dem', 'Đệm', 'DEM'), N('asep', 'Asep', 'ASEP'), ROT],
    edges: [{ from: 'tron', to: 'dem' }, { from: 'dem', to: 'asep', machine: 'uht' }, { from: 'asep', to: 'rot' }] }
  const G_DICH = {
    nodes: [N('tb', 'Trộn Base', 'TRON', { qa: true }), N('db', 'Đệm Base', 'DEM'), N('ab', 'Asep 1', 'ASEP', { tank_ids: [AS1.id] }),
      N('td', 'Trộn Dịch', 'TRON', { branch: 'DICH', qa: true }), N('dd', 'Đệm Dịch', 'DEM'), N('ad', 'Asep 2', 'ASEP', { tank_ids: [AS2.id] }),
      N('mix', 'Asep hoà chung', 'ASEP', { tank_ids: [ASM.id] }), ROT],
    edges: [{ from: 'tb', to: 'db' }, { from: 'db', to: 'ab', machine: 'UHT' }, { from: 'td', to: 'dd' }, { from: 'dd', to: 'ad', machine: 'UHT' },
      { from: 'ab', to: 'mix' }, { from: 'ad', to: 'mix' }, { from: 'mix', to: 'rot' }],
  }
  const rBad = await api('/wms/production/routes', 'POST', { name: 'QA65 sai', graph: { nodes: [N('a', 'A', 'TRON'), N('le', 'Ô lẻ', 'DEM'), ROT], edges: [{ from: 'a', to: 'rot' }] } })
  check('[2a] sơ đồ có ô lẻ ⇒ 422 kèm ĐÚNG ô sai để tô đỏ', rBad.s === 422 && code(rBad) === 'MES_ROUTE_INVALID' && (rBad.j?.error?.details ?? []).some(d => (d.node_ids ?? []).includes('le')),
    `${rBad.s} ${JSON.stringify(rBad.j?.error?.details ?? null).slice(0, 120)}`)
  const rNoFill = await api('/wms/production/routes', 'POST', { name: 'QA65 sai 2', graph: { nodes: [N('a', 'A', 'TRON')], edges: [] } })
  const rLoop = await api('/wms/production/routes', 'POST', { name: 'QA65 sai 3', graph: { nodes: [N('a', 'A', 'TRON'), N('b', 'B', 'DEM'), N('c', 'C', 'ASEP'), ROT],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'b' }, { from: 'c', to: 'rot' }] } })
  check('[2b] thiếu ô Rót · vòng lặp ⇒ 422', rNoFill.s === 422 && rLoop.s === 422, `${rNoFill.s} / ${rLoop.s}`)
  const rPin = await api('/wms/production/routes', 'POST', { name: 'QA65 ghim sai', graph: { nodes: [N('a', 'Trộn', 'TRON', { tank_ids: [DE1.id] }), ROT], edges: [{ from: 'a', to: 'rot' }] } })
  check('[2c] ghim bồn Đệm vào ô loại Trộn ⇒ chặn', rPin.s === 422 && code(rPin) === 'MES_ROUTE_INVALID', `${rPin.s} ${msg(rPin)}`)
  const r1 = await api('/wms/production/routes', 'POST', { name: 'QA65 UHT', graph: G_UHT })
  const R_UHT = r1.j?.data
  check('[2d] lưu sơ đồ một nhánh: không có nhánh Dịch, một ô đầu Base, máy viết hoa', r1.s === 201 && R_UHT?.has_dich === false && R_UHT?.starts?.BASE?.length === 1
    && R_UHT?.starts?.DICH?.length === 0 && (R_UHT?.machines ?? []).join() === 'UHT', `${r1.s} ${JSON.stringify(R_UHT?.starts ?? msg(r1)).slice(0, 120)}`)
  const r2 = await api('/wms/production/routes', 'POST', { name: 'QA65 Base + Dịch', graph: G_DICH })
  const R_DICH = r2.j?.data
  const br = Object.fromEntries((R_DICH?.graph?.nodes ?? []).filter(n => n.kind === 'tank').map(n => [n.id, n.branch]))
  check('[2e] sơ đồ Base + Dịch: nhánh tự tính, ô nhận cả hai = hoà chung', r2.s === 201 && R_DICH?.has_dich === true && br.tb === 'BASE' && br.ab === 'BASE' && br.dd === 'DICH' && br.ad === 'DICH' && br.mix === 'MIX',
    `${r2.s} ${JSON.stringify(br)}`)
  const rDup = await api('/wms/production/routes', 'POST', { name: ' qa65 uht ', graph: G_UHT })
  check('[2f] trùng tên quy trình (khác hoa thường / khoảng trắng) ⇒ chặn', rDup.s === 422 && code(rDup) === 'MES_DUPLICATE', `${rDup.s} ${code(rDup)}`)
  const tyUsed = await api('/wms/production/tank-types/ASEP', 'PATCH', { is_active: false })
  check('[2g] loại bồn đang nằm trong quy trình ⇒ không ngừng dùng được', tyUsed.s === 409, `${tyUsed.s} ${msg(tyUsed)}`)

  // ── [3] MÃ BTP ⇄ QUY TRÌNH + MÃ DỊCH ──
  const a1 = await api(`/wms/production/btp-routes/${M_PLAIN}`, 'PUT', { companion_material_id: null, routes: [{ route_id: R_DICH.id, is_default: true }] })
  check('[3a] sơ đồ có nhánh Dịch gán cho mã KHÔNG có mã dịch ⇒ 422', a1.s === 422 && code(a1) === 'MES_ROUTE_MISMATCH', `${a1.s} ${msg(a1)}`)
  const a2 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { companion_material_id: M_DICH, routes: [{ route_id: R_UHT.id, is_default: true }] })
  check('[3b] sơ đồ một nhánh gán cho mã CÓ mã dịch ⇒ 422', a2.s === 422 && code(a2) === 'MES_ROUTE_MISMATCH', `${a2.s} ${msg(a2)}`)
  const a3 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { companion_material_id: M_DICH, routes: [{ route_id: R_DICH.id, is_default: false }] })
  check('[3c] không có quy trình mặc định ⇒ 422', a3.s === 422 && code(a3) === 'MES_DEFAULT', `${a3.s} ${code(a3)}`)
  const a4 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { companion_material_id: M_BTP, routes: [] })
  const a5 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { companion_material_id: M_RM, routes: [] })
  check('[3d] mã dịch là chính nó / mã không phải BTP ⇒ 422', a4.s === 422 && a5.s === 422, `${a4.s} ${code(a4)} / ${a5.s} ${code(a5)}`)
  const a6 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { companion_material_id: M_DICH, routes: [{ route_id: R_DICH.id, is_default: true }] })
  const a7 = await api(`/wms/production/btp-routes/${M_PLAIN}`, 'PUT', { routes: [{ route_id: R_UHT.id, is_default: true }] })
  check('[3e] gán đúng: mã có dịch ⇄ sơ đồ Base + Dịch · mã thường ⇄ sơ đồ một nhánh', a6.s === 200 && a7.s === 200, `${a6.s} ${msg(a6)} / ${a7.s} ${msg(a7)}`)
  const g1 = await api(`/wms/production/btp-routes/${M_BTP}`)
  check('[3f] form mở mẻ đọc được quy trình của mã: mặc định · ô đầu từng nhánh · mã dịch', g1.s === 200 && g1.j?.data?.companion?.material_code === 'QA65DICH'
    && g1.j?.data?.routes?.[0]?.is_default === true && g1.j?.data?.routes?.[0]?.starts?.DICH?.[0]?.type === 'TRON', JSON.stringify(g1.j?.data?.routes?.[0]?.starts ?? msg(g1)).slice(0, 140))
  const e1 = await api(`/wms/production/routes/${R_UHT.id}`, 'PUT', { name: 'QA65 UHT', graph: G_DICH })
  check('[3g] sửa sơ đồ đang gán thành có nhánh Dịch (mã đang gán không có dịch) ⇒ chặn', e1.s === 409 && code(e1) === 'MES_ROUTE_IN_USE', `${e1.s} ${msg(e1)}`)
  const d1 = await api(`/wms/production/routes/${R_UHT.id}`, 'DELETE')
  check('[3h] xoá quy trình đang gán cho mã ⇒ chặn', d1.s === 409, `${d1.s} ${code(d1)}`)
  const lst = await api('/wms/production/btp-routes')
  const rowBtp = (lst.j?.data ?? []).find(m => m.material_id === M_BTP), rowDich = (lst.j?.data ?? []).find(m => m.material_id === M_DICH)
  check('[3i] bảng "quy trình theo mã": mã BTP thấy mã dịch, mã dịch thấy nó đang kèm mã nào', rowBtp?.companion?.id === M_DICH && rowBtp?.routes?.length === 1 && (rowDich?.companion_of ?? []).includes('QA65BTP'),
    JSON.stringify({ c: rowBtp?.companion?.material_code, of: rowDich?.companion_of }))

  // ── [4] MỞ MẺ ──
  const NEW = (o) => ({ warehouse_id: WC, prod_date: todayVN, cycle: 'Q5', shift: 'Ca 1', ...o })
  const b0 = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 600 }))
  check('[4a] mã có dịch mà không khai phiếu Dịch ⇒ 422', b0.s === 422 && code(b0) === 'MES_DICH', `${b0.s} ${msg(b0)}`)
  const bWrong = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [DE1.id], planned_qty: 600, dich: { tank_ids: [TR3.id], planned_qty: 200 } }))
  check('[4b] bồn Đệm khai cho chặng đầu (Trộn) ⇒ 422', bWrong.s === 422 && code(bWrong) === 'MES_ROUTE_TANK', `${bWrong.s} ${msg(bWrong)}`)
  const bSame = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 600, dich: { tank_ids: [TR1.id], planned_qty: 200 } }))
  check('[4c] một bồn khai cho cả Base lẫn Dịch ⇒ chặn, không tạo phiếu nào', bSame.s === 409 && code(bSame) === 'MES_MIX_MATERIAL'
    && (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`)).length === 0, `${bSame.s} ${msg(bSame)}`)
  const bBig = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 2500, dich: { tank_ids: [TR3.id], planned_qty: 200 } }))
  check('[4d] chia đều 2.500 / 2 bồn = 1.250 > sức chứa 1.000 ⇒ chặn, nêu tên bồn', bBig.s === 409 && code(bBig) === 'MES_OVER_CAPACITY' && /QA65-TR/.test(msg(bBig)), `${bBig.s} ${msg(bBig)}`)
  const bDup = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR1.id], planned_qty: 600, dich: { tank_ids: [TR3.id], planned_qty: 200 } }))
  check('[4e] một bồn chọn hai lần ⇒ chặn', bDup.s === 409 || bDup.s === 422, `${bDup.s} ${code(bDup)}`)
  const b1 = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 600, dich: { tank_ids: [TR3.id], planned_qty: 200 } }))
  const B = b1.j?.data
  const D = B?.dich_id ? (await restAll('production_batch', `select=*&id=eq.${B.dich_id}`))[0] : null
  check('[4f] mẻ có dịch ⇒ HAI phiếu cùng chu kỳ + số mẻ; mã lô = bồn Base ĐẦU TIÊN, phiếu Dịch = mã lô Base + "-D"', b1.s === 201 && B?.batch_code === 'ZQ50001QA65-TR1'
    && D?.batch_code === 'ZQ50001QA65-TR1-D' && D?.part === 'DICH' && D?.material_id === M_DICH && D?.batch_no === B?.batch_no && D?.parent_batch_id === B?.id,
    `${b1.s} ${B?.batch_code ?? msg(b1)} / ${D?.batch_code}`)
  check('[4g] mẻ giữ quy trình lúc mở (tên + bản sơ đồ), quy trình mặc định tự chọn', B?.route_id === R_DICH.id && B?.route_name === 'QA65 Base + Dịch' && D?.route_id === R_DICH.id && !!D?.route_graph, `${B?.route_name}`)
  const tk1 = await api(`/wms/production/tanks?warehouse_id=${WC}`)
  const tv = (id) => (tk1.j?.data ?? []).find(t => t.id === id)
  check('[4h] mỗi bồn giữ chỗ phần CHIA ĐỀU của kế hoạch (600 / 2 = 300 · Dịch 200)', num(tv(TR1.id)?.reserved) === 300 && num(tv(TR2.id)?.reserved) === 300 && num(tv(TR3.id)?.reserved) === 200,
    `${tv(TR1.id)?.reserved} / ${tv(TR2.id)?.reserved} / ${tv(TR3.id)?.reserved}`)
  const bP = await api('/wms/production/batches', 'POST', NEW({ material_id: M_PLAIN, tank_ids: [TR4.id], planned_qty: 400 }))
  const P = bP.j?.data
  check('[4i] mã một nhánh: một phiếu, quy trình mặc định', bP.s === 201 && P?.route_name === 'QA65 UHT' && P?.dich_id == null && P?.part === 'BASE', `${bP.s} ${P?.route_name ?? msg(bP)}`)
  const bO = await api('/wms/production/batches', 'POST', NEW({ material_id: M_OLD, tank_id: X1.id, planned_qty: 100 }))
  const O = bO.j?.data
  check('[4j] mã CHƯA khai quy trình mở mẻ như cũ (một bồn, không quy trình)', bO.s === 201 && O?.route_id == null && O?.batch_code === 'ZQ50003QA65-X1', `${bO.s} ${O?.batch_code ?? msg(bO)}`)
  const detail = await api(`/wms/production/batches/${B.id}`)
  check('[4k] trang mẻ: đủ các bồn phiếu khai + phiếu còn lại của mẻ; sơ đồ đầy đủ không trả về', detail.j?.data?.tanks?.length === 2 && detail.j?.data?.siblings?.[0]?.id === D?.id
    && detail.j?.data?.route_graph === undefined && (detail.j?.data?.route_steps ?? []).join(' > ') === 'Trộn Base > Đệm Base > Asep 1 > Asep hoà chung',
    `${detail.j?.data?.tanks?.length} bồn · ${(detail.j?.data?.route_steps ?? []).join(' > ')}`)
  const page = await api(`/wms/production/batches?warehouse_id=${WC}`)
  const rowB = (page.j?.data?.rows ?? []).find(r => r.id === B.id), rowD = (page.j?.data?.rows ?? []).find(r => r.id === D?.id)
  check('[4l] danh sách mẻ: phiếu Base / Dịch + mọi bồn của phiếu', rowB?.part === 'BASE' && (rowB?.tank_codes ?? []).join() === 'QA65-TR1,QA65-TR2' && rowD?.part === 'DICH' && rowD?.parent_batch_id === B.id,
    `${rowB?.part} ${JSON.stringify(rowB?.tank_codes)} · ${rowD?.part}`)

  // ── [5] ĐỔI BỒN KHI CHƯA NẠP · MẺ GIỮ SƠ ĐỒ LÚC MỞ ──
  const u1 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { tank_ids: [TR2.id, TR1.id] })
  const D2 = (await restAll('production_batch', `select=batch_code&id=eq.${D.id}`))[0]
  check('[5a] đổi bồn đầu ⇒ mã lô Base đổi, phiếu Dịch đổi theo', u1.s === 200 && u1.j?.data?.batch_code === 'ZQ50001QA65-TR2' && D2?.batch_code === 'ZQ50001QA65-TR2-D', `${u1.s} ${u1.j?.data?.batch_code ?? msg(u1)} / ${D2?.batch_code}`)
  const u2 = await api(`/wms/production/batches/${D.id}`, 'PATCH', { cycle: 'Q9' })
  check('[5b] chu kỳ của phiếu Dịch đi theo phiếu Base ⇒ không sửa riêng', u2.s === 422 && code(u2) === 'MES_DICH', `${u2.s} ${msg(u2)}`)
  const u3 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { tank_ids: [TR1.id, TR2.id] })
  check('[5c] đổi lại bồn đầu', u3.s === 200 && u3.j?.data?.batch_code === 'ZQ50001QA65-TR1', `${u3.s} ${u3.j?.data?.batch_code}`)
  const u4 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { material_id: M_PLAIN })
  check('[5d] mẻ đã gắn quy trình ⇒ không đổi mã BTP', u4.s === 409 && code(u4) === 'BATCH_LOCKED', `${u4.s} ${msg(u4)}`)
  const G_UHT2 = { ...G_UHT, nodes: G_UHT.nodes.map(n => (n.id === 'dem' ? { ...n, name: 'Đệm (bản sửa)' } : n)) }
  const e2 = await api(`/wms/production/routes/${R_UHT.id}`, 'PUT', { name: 'QA65 UHT', graph: G_UHT2 })
  const Pdb = (await restAll('production_batch', `select=route_graph&id=eq.${P.id}`))[0]
  check('[5e] sửa sơ đồ sau khi mở mẻ ⇒ mẻ đang chạy giữ bản lúc mở', e2.s === 200 && (Pdb?.route_graph?.nodes ?? []).find(n => n.id === 'dem')?.name === 'Đệm',
    `${e2.s} ${(Pdb?.route_graph?.nodes ?? []).find(n => n.id === 'dem')?.name}`)

  // ── [6] TEM THEO PHIẾU · CHECK ĐỔ BỒN ──
  const lb = await api(`/wms/production/batches/${B.id}/labels`, 'POST', { count: 2 })
  const ld = await api(`/wms/production/batches/${D.id}/labels`, 'POST', { count: 1 })
  const qrB = (i) => `MEB;ZQ50001QA65-TR1;${i};2;${lb.j?.data?.ver}`, qrD = `MEB;ZQ50001QA65-TR1-D;1;1;${ld.j?.data?.ver}`
  const s1 = await api('/wms/production/pour-scan', 'POST', { batch_id: B.id, tank_id: TR2.id, code: qrB(1) })
  const s2 = await api('/wms/production/pour-scan', 'POST', { batch_id: B.id, tank_id: TR3.id, code: qrB(2) })
  const s3 = await api('/wms/production/pour-scan', 'POST', { batch_id: B.id, tank_id: TR1.id, code: qrB(2) })
  check('[6a] tem Base quét được ở BẤT KỲ bồn nào phiếu khai; ở bồn của phiếu Dịch ⇒ SAI BỒN', lb.s === 200 && s1.s === 200 && s2.s === 409 && code(s2) === 'MES_WRONG_TANK' && s3.s === 200
    && s3.j?.data?.gate?.scanned === 2, `${s1.s} / ${s2.s} ${code(s2)} / ${s3.s} quét ${s3.j?.data?.gate?.scanned}`)
  const s4 = await api('/wms/production/pour-scan', 'POST', { tank_id: TR3.id, code: qrD })
  const s5 = await api('/wms/production/pour-scan', 'POST', { tank_id: TR1.id, code: qrD })
  check('[6b] tem Dịch (mã lô có "-D") quét từ thẻ bồn: bồn Dịch nhận, bồn Base ⇒ SAI BỒN', s4.s === 200 && s5.s === 409, `${s4.s} ${msg(s4)} / ${s5.s} ${code(s5)}`)

  // ── [7] NẠP CHIA ĐỀU ──
  const f0 = await api(`/wms/production/tanks/${DE1.id}/fill`, 'POST', { batch_id: B.id, qty: 100 })
  check('[7a] nạp vào bồn phiếu không khai ⇒ 409', f0.s === 409 && code(f0) === 'MES_WRONG_TANK', `${f0.s} ${code(f0)}`)
  const f1 = await api(`/wms/production/tanks/${TR2.id}/fill`, 'POST', { batch_id: B.id, qty: 600.001 })
  const lotsB = await restAll('tank_lot', `select=tank_id,qty_remaining,node_id,material_id,qa_status&batch_id=eq.${B.id}&status=eq.ACTIVE`)
  const lotAt = (ls, t) => ls.find(l => l.tank_id === t)
  check('[7b] nạp MỘT số tổng ⇒ chia đều các bồn, phần lẻ do làm tròn dồn vào bồn ĐẦU, Σ đúng bằng số nhập', f1.s === 200 && num(lotAt(lotsB, TR1.id)?.qty_remaining) === 300
    && num(lotAt(lotsB, TR2.id)?.qty_remaining) === 300.001 && lotsB.length === 2, `${f1.s} ${msg(f1)} TR1 ${lotAt(lotsB, TR1.id)?.qty_remaining} · TR2 ${lotAt(lotsB, TR2.id)?.qty_remaining}`)
  check('[7c] lô vào bồn mang chặng đầu của nhánh + mã của phiếu + chờ QA', lotsB.every(l => l.node_id === 'tb' && l.material_id === M_BTP && l.qa_status === 'HOLD'), JSON.stringify(lotsB.map(l => [l.node_id, l.qa_status])))
  const f2 = await api(`/wms/production/tanks/${TR3.id}/fill`, 'POST', { batch_id: D.id, qty: 200 })
  const lotsD = await restAll('tank_lot', `select=tank_id,qty_remaining,node_id,material_id&batch_id=eq.${D.id}&status=eq.ACTIVE`)
  check('[7d] phiếu Dịch nạp bồn trộn dịch: chặng đầu nhánh Dịch, mã DỊCH', f2.s === 200 && lotsD[0]?.node_id === 'td' && lotsD[0]?.material_id === M_DICH, `${f2.s} ${lotsD[0]?.node_id} ${lotsD[0]?.material_id}`)
  const u5 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { tank_ids: [TR1.id] })
  check('[7e] đã nạp ⇒ không đổi bồn của phiếu', u5.s === 409 && code(u5) === 'MES_FILLED', `${u5.s} ${code(u5)}`)
  await api(`/wms/production/tanks/${TR4.id}/fill`, 'POST', { batch_id: P.id, qty: 400 })
  await api(`/wms/production/tanks/${X1.id}/fill`, 'POST', { batch_id: O.id, qty: 100 })

  // ── [8] CHUYỂN CHẶNG ──
  const move = (from, to, qty, extra = {}) => api(`/wms/production/tanks/${from.id}/transfer`, 'POST', { to_tank_id: to.id, qty, ...extra })
  const m0 = await move(TR1, DE1, 300)
  check('[8a] chặng cần QA mà lô chưa có kết luận ⇒ không chuyển tiếp', m0.s === 409 && code(m0) === 'MES_QA_STEP', `${m0.s} ${msg(m0)}`)
  const q1 = await api(`/wms/production/tanks/${TR1.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  const lotsQ = await restAll('tank_lot', `select=tank_id,qa_status&batch_id=eq.${B.id}&status=eq.ACTIVE`)
  check('[8b] QA theo TỪNG BỒN: đạt ở bồn 1, bồn 2 của cùng mẻ vẫn chờ', q1.s === 200 && lotAt(lotsQ, TR1.id)?.qa_status === 'RELEASED' && lotAt(lotsQ, TR2.id)?.qa_status === 'HOLD', JSON.stringify(lotsQ.map(l => l.qa_status)))
  const m1 = await move(TR2, DE1, 300.001)
  check('[8c] bồn chưa QA đạt vẫn bị giữ dù bồn kia của mẻ đã đạt', m1.s === 409 && code(m1) === 'MES_QA_STEP', `${m1.s} ${code(m1)}`)
  const m2 = await move(TR1, AS1, 300)
  check('[8d] bỏ chặng (Trộn → Asep) ⇒ chặn', m2.s === 409 && code(m2) === 'MES_OFF_ROUTE', `${m2.s} ${msg(m2)}`)
  const tg = await api(`/wms/production/tanks/${TR1.id}/targets`)
  const tgOn = (tg.j?.data?.targets ?? []).filter(t => t.on_route).map(t => t.code).sort()
  check('[8e] form Chuyển bồn: chỉ bồn Đệm là "đúng chặng kế"', tg.s === 200 && tgOn.join() === 'QA65-DE1,QA65-DE2,QA65-TX' && (tg.j?.data?.source?.steps ?? []).join() === 'Trộn Base', `${tgOn.join()} · ${JSON.stringify(tg.j?.data?.source?.steps)}`)
  const m3 = await move(TR1, DE1, 300)
  await api(`/wms/production/tanks/${TR2.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  const m4 = await move(TR2, DE1, 300.001)
  const de1 = (await restAll('tank_lot', `select=qty_remaining,node_id,qa_status&tank_id=eq.${DE1.id}&status=eq.ACTIVE`))
  check('[8f] hai bồn trộn dồn về một bồn đệm: một lô của mẻ, sang chặng kế, kết luận QA đi theo', m3.s === 200 && m4.s === 200 && de1.length === 1 && num(de1[0].qty_remaining) === 600.001
    && de1[0].node_id === 'db' && de1[0].qa_status === 'RELEASED', `${m3.s} ${m4.s} ${JSON.stringify(de1)}`)
  const tg2 = await api(`/wms/production/tanks/${DE1.id}/targets`)
  const tAs1 = (tg2.j?.data?.targets ?? []).find(t => t.code === 'QA65-AS1'), tAs2 = (tg2.j?.data?.targets ?? []).find(t => t.code === 'QA65-AS2')
  check('[8g] chặng kế ghim bồn: chỉ Asep 1 đúng đường (Asep 2 là của nhánh Dịch), báo máy UHT trên đường', tAs1?.on_route === true && tAs1?.machine === 'UHT' && tAs1?.step === 'Asep 1' && tAs2?.on_route === false,
    JSON.stringify({ as1: [tAs1?.on_route, tAs1?.machine], as2: tAs2?.on_route }))
  const m5 = await move(DE1, AS1, 600.001)
  check('[8h] đường có máy UHT mà không khai máy ⇒ 422', m5.s === 422 && code(m5) === 'MES_MACHINE', `${m5.s} ${msg(m5)}`)
  const m6 = await move(DE1, AS1, 600.001, { machine_code: 'uht-01' })
  const mvU = await restAll('tank_movement', `select=kind,machine_code,off_route&batch_id=eq.${B.id}&tank_id=eq.${AS1.id}`)
  check('[8i] khai máy ⇒ chuyển được, sổ bồn ghi máy', m6.s === 200 && mvU[0]?.machine_code === 'UHT-01' && mvU[0]?.off_route === false, `${m6.s} ${msg(m6)} ${JSON.stringify(mvU[0])}`)
  await api(`/wms/production/tanks/${TR3.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  const m7 = await move(TR3, DE1, 200)
  check('[8j] dịch đổ nhầm bồn đệm của Base đang trống ⇒ được (đúng loại chặng kế); đổ sang Asep 1 (ghim cho Base) ⇒ chặn', m7.s === 200, `${m7.s} ${msg(m7)}`)
  const m8 = await move(DE1, AS1, 200, { machine_code: 'UHT-01' })
  check('[8k] nhánh Dịch không vào được Asep 1 (ghim cho nhánh Base) — vừa lệch đường vừa khác mã', m8.s === 409 && ['MES_OFF_ROUTE', 'MES_MIX_MATERIAL'].includes(code(m8)), `${m8.s} ${code(m8)}`)
  const m9 = await move(DE1, AS2, 200, { machine_code: 'UHT-02' })
  check('[8l] nhánh Dịch qua UHT vào Asep 2', m9.s === 200, `${m9.s} ${msg(m9)}`)
  // ngoài quy trình
  await api(`/wms/production/tanks/${TR4.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  const o1 = await move(TR4, ASM, 100, { off_route: true })
  const o2 = await move(TR4, ASM, 100)
  check('[8m] chuyển ngoài quy trình: thiếu lý do ⇒ 422; không bật "ngoài quy trình" ⇒ chặn', o1.s === 422 && o2.s === 409 && code(o2) === 'MES_OFF_ROUTE', `${o1.s} ${code(o1)} / ${o2.s} ${code(o2)}`)
  const o3 = await move(TR4, DE2, 100, { off_route: true, reason: 'QA65 thử — bật cờ nhưng vẫn đúng đường' })
  const mvO3 = await restAll('tank_movement', `select=off_route&batch_id=eq.${P.id}&tank_id=eq.${DE2.id}&kind=eq.TRANSFER_IN`)
  check('[8n] bật cờ mà bồn đích vẫn đúng chặng kế ⇒ ghi là chuyển ĐÚNG đường', o3.s === 200 && mvO3[0]?.off_route === false, `${o3.s} ${JSON.stringify(mvO3[0])}`)

  // ── [10] MÁY RÓT CHỈ RÚT Ở CHẶNG CUỐI (trước khi hoà chung) ──
  const fr = await api(`/wms/production/tanks-for-run?warehouse_id=${WP}`)
  const frCodes = (fr.j?.data ?? []).map(t => t.code).filter(c => c.startsWith('QA65')).sort()
  check('[10a] Sổ đóng gói: bồn trộn / đệm / Asep của nhánh KHÔNG hiện; bồn hoà chung + bồn chưa khai loại hiện', fr.s === 200 && frCodes.join() === 'QA65-ASM,QA65-X1', frCodes.join())
  let nf = ''
  try { await restRpc('mes_tank_take', { p: { tank_id: AS1.id, qty: 10, kind: 'DRAW' } }) } catch (e) { nf = String(e.message) }
  check('[10b] hàm rút chặn bồn chưa ở chặng cuối (Asep 1 → còn phải qua bồn hoà chung)', /MESERR:NOT_FINAL/.test(nf), nf.slice(0, 140))

  // ── [9] HOÀ CHUNG ──
  const h1 = await move(AS1, ASM, 600.001)
  const take1 = await restRpc('mes_tank_take', { p: { tank_id: ASM.id, qty: 10, kind: 'DRAW' } })
  check('[9a] bồn hoà chung mới có Base mà rút ⇒ CẢNH BÁO, vẫn rút (user chọn 29/11)', h1.s === 200 && (take1?.warnings ?? []).some(w => /mới có Base, chưa có Dịch/.test(w)) && num(take1?.content) === 590.001,
    `${h1.s} ${msg(h1)} ${JSON.stringify(take1?.warnings)}`)
  const h2 = await move(X1, ASM, 50)
  check('[9b] mã khác đổ vào bồn hoà chung ⇒ chặn (một bồn vẫn một mã)', h2.s === 409 && code(h2) === 'MES_MIX_MATERIAL', `${h2.s} ${msg(h2)}`)
  const h3 = await move(AS2, ASM, 200)
  const asm = await restAll('tank_lot', `select=batch_id,qty_remaining,material_id,node_id&tank_id=eq.${ASM.id}&status=eq.ACTIVE`)
  check('[9c] Dịch vào bồn hoà chung: hai lô (Base + Dịch) cùng mang mã BTP, lượng cộng lại', h3.s === 200 && asm.length === 2 && asm.every(l => l.material_id === M_BTP && l.node_id === 'mix')
    && Math.abs(asm.reduce((s, l) => s + num(l.qty_remaining), 0) - 790.001) < 0.0005, `${h3.s} ${msg(h3)} ${JSON.stringify(asm.map(l => [l.material_id, l.qty_remaining]))}`)
  const take2 = await restRpc('mes_tank_take', { p: { tank_id: ASM.id, qty: 79, kind: 'DRAW' } })
  const parts = Object.fromEntries((take2?.parts ?? []).map(p => [p.batch_id, num(p.qty)]))
  check('[9d] đủ hai nhánh ⇒ hết cảnh báo; rút chia theo tỷ lệ Base : Dịch', !(take2?.warnings ?? []).some(w => /hoà chung/.test(w)) && Math.abs(num(parts[B.id]) + num(parts[D.id]) - 79) < 0.0005 && num(parts[D.id]) > 19 && num(parts[D.id]) < 21,
    JSON.stringify({ w: take2?.warnings, parts }))
  const tk2 = await api(`/wms/production/tanks?warehouse_id=${WC}`)
  const vAsm = (tk2.j?.data ?? []).find(t => t.id === ASM.id), vDe2 = (tk2.j?.data ?? []).find(t => t.id === DE2.id)
  check('[9e] trang Bồn: bồn hoà chung hiện MỘT mã (mã BTP) cho cả hai lô, ghi tên chặng, rút được; bồn đệm thì chưa rút được', (vAsm?.lots ?? []).every(l => l.batch?.material?.material_code === 'QA65BTP')
    && (vAsm?.steps ?? []).join() === 'Asep hoà chung' && vAsm?.can_draw === true && vDe2?.can_draw === false && vAsm?.lots?.[0]?.batch?.route_graph === undefined,
    `${JSON.stringify(vAsm?.steps)} rút ${vAsm?.can_draw} · đệm ${vDe2?.can_draw}`)
  const qa2 = await api(`/wms/production/tanks/${ASM.id}/qa`, 'POST', { qa_status: 'REJECTED', note: 'QA65 thử loại' })
  let rj = ''
  try { await restRpc('mes_tank_take', { p: { tank_id: ASM.id, qty: 1, kind: 'DRAW' } }) } catch (e) { rj = String(e.message) }
  check('[9f] QA loại ở bồn hoà chung ⇒ không rút cho máy rót', qa2.s === 200 && /MESERR:QA_REJECTED/.test(rj), `${qa2.s} ${rj.slice(0, 100)}`)

  // ── [11] TRUY XUẤT ──
  const gen = await api(`/wms/production/genealogy?kind=BATCH&value=${encodeURIComponent('ZQ50001QA65-TR1-D')}`)
  const gb = (gen.j?.data?.batches ?? []).find(x => x.id === B.id), gd = (gen.j?.data?.batches ?? []).find(x => x.id === D.id)
  const path = (gb?.tank_path ?? []).map(p => `${p.tank_code}${p.machine_code ? '(' + p.machine_code + ')' : ''}`)
  check('[11a] tra mã lô phiếu Dịch ⇒ ra CẢ mẻ (Base + Dịch)', gen.s === 200 && gb?.part === 'BASE' && gd?.part === 'DICH', `${gen.s} ${(gen.j?.data?.batches ?? []).map(x => x.part).join()}`)
  check('[11b] đường đi qua bồn của phiếu Base: 2 bồn trộn → đệm → Asep 1 (máy UHT) → hoà chung', ['QA65-TR1', 'QA65-TR2', 'QA65-DE1', 'QA65-AS1(UHT-01)', 'QA65-ASM'].every(x => path.includes(x)), path.join(' → '))

  // ── [12] HUỶ ──
  const b3 = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id], planned_qty: 100, dich: { tank_ids: [TR3.id], planned_qty: 50 } }))
  const c1 = await api(`/wms/production/batches/${b3.j?.data?.id}/cancel`, 'POST', { lines: [] })
  const c2 = await api(`/wms/production/batches/${b3.j?.data?.dich_id}/cancel`, 'POST', { lines: [] })
  const c3 = await api(`/wms/production/batches/${b3.j?.data?.id}/cancel`, 'POST', { lines: [] })
  check('[12a] huỷ phiếu Base khi phiếu Dịch còn mở ⇒ chặn; huỷ Dịch trước rồi huỷ Base', b3.s === 201 && c1.s === 409 && code(c1) === 'MES_HAS_DICH' && c2.s === 200 && c3.s === 200,
    `${b3.s} ${msg(b3)} / ${c1.s} ${code(c1)} / ${c2.s} / ${c3.s}`)
  const tk3 = await api(`/wms/production/tanks?warehouse_id=${WC}`)
  check('[12b] mẻ huỷ nhả chỗ đã giữ ở các bồn', num((tk3.j?.data ?? []).find(t => t.id === TR1.id)?.reserved) === 0 && num((tk3.j?.data ?? []).find(t => t.id === TR3.id)?.reserved) === 0,
    `${(tk3.j?.data ?? []).find(t => t.id === TR1.id)?.reserved} / ${(tk3.j?.data ?? []).find(t => t.id === TR3.id)?.reserved}`)
} catch (e) {
  check('chạy kịch bản', false, String(e?.stack ?? e).slice(0, 500))
} finally {
  await cleanup()
  const left = (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`)).length + (await restAll('production_route', 'select=id&name=like.QA65*')).length
    + (await restAll('production_tank_type', 'select=code&code=like.QA65*')).length
  check('dọn sạch fixture QA65', left === 0, `${left} dòng sót`)
}
finish(PACK)
