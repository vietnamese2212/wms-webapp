// GÓI 65 — MES: LOẠI BỒN · QUY TRÌNH BỒN THEO MÃ BTP · MẺ NHIỀU BỒN (chia đều) · MÃ DỊCH CON + MẺ DỊCH ĐỨNG RIÊNG · BỒN TÍNH LÍT
// (29/11 user chốt qua ảnh viết tay + bảng 19 tình huống; 30/11 user xem màn rồi chốt lại phần dịch + lít — migration 20261129_mes_tank_routes
// + 20261130_mes_dich_child_liters, docs/modules/production.md mục "Quy trình bồn").
// Điều phải giữ:
//   [1] Loại bồn là danh mục tự thêm; loại đang có bồn / đang nằm trong quy trình không ngừng dùng được
//   [2] Sơ đồ sai (thiếu Rót · ô lẻ · vòng lặp) ⇒ 422 kèm ĐÚNG ô sai; bồn ghim sai loại ⇒ chặn; trùng tên ⇒ chặn
//   [3] MÃ DỊCH là mã CON của mã BTP, tạo qua cửa Mã hàng: nhiều mã dịch / mã BTP, đúng MỘT mặc định; không lồng hai tầng; mã dịch không khai
//       quy trình riêng; ô chọn "Mẻ BTP" / "Mẻ dịch" không lẫn nhau; đúng MỘT quy trình mặc định; xoá quy trình đang gán ⇒ chặn
//   [4] Mở mẻ: mã YÊU CẦU mẻ dịch vẫn mở riêng mẻ BTP được (mẻ mang cờ để nhắc, QA tắt / bật) · mẻ dịch ĐỨNG RIÊNG — số mẻ + mã lô riêng (thêm "-D"),
//       mở từ mẻ BTP (gắn, mỗi mẻ BTP một mẻ dịch) hoặc mở rời · mã BTP có hơn một mã dịch ⇒ mở kèm phải CHỌN mã · bồn đúng chặng đầu của nhánh,
//       một bồn không nhận cả hai mẻ · chia đều, bồn thiếu chỗ ⇒ chặn · mã lô = mã bồn ĐẦU TIÊN · mã chưa khai quy trình chạy như cũ
//   [5] Đổi bồn / chu kỳ khi chưa nạp: mẻ nào đổi mã lô mẻ đó (mẻ dịch không còn đi theo mẻ BTP) · mẻ giữ bản sơ đồ lúc mở
//   [6] Tem theo mẻ: quét ở bất kỳ bồn nào mẻ khai; bồn của mẻ kia ⇒ sai bồn
//   [7] Nạp: một số tổng chia đều, phần lẻ dồn bồn đầu; đã nạp ⇒ không đổi bồn
//   [8] Chuyển chặng: chặng cần QA mà lô chưa đạt ⇒ chặn; QA theo TỪNG bồn · bỏ chặng ⇒ chặn · đường có máy ⇒ bắt khai máy ·
//       ngoài quy trình: thiếu lý do 422, có lý do thì ghi vết
//   [9] Hoà chung: lô của mẻ dịch vào bồn hoà chung mang mã BTP CHA, bồn vẫn một mã; mã khác ⇒ chặn; rút khi mới có một nhánh ⇒ CẢNH BÁO, vẫn rút
//   [10] Máy rót chỉ rút ở chặng cuối: bồn trộn / đệm / Asep nhánh không hiện ở Sổ đóng gói, hàm rút chặn
//   [11] Truy xuất: tra mẻ nào cũng ra cả mẻ BTP + mẻ dịch đang gắn, kèm đường đi qua bồn + máy
//   [12] Huỷ mẻ BTP: mẻ dịch đang gắn được GỠ ra đứng riêng (không còn bắt huỷ mẻ dịch trước)
//   [13] BỒN TÍNH LÍT: bồn chỉ có đơn vị L; mã tính KG phải có "1 KG = ? L" (của mã, sửa được trên mẻ tới khi nạp); giữ chỗ / kiểm sức chứa theo lít;
//        hạn lưu của MẺ tính từ lúc nạp
//   [14] QUYỀN "Khai mã dịch" (production.manage_dich — admin · Phó phòng QA · Trưởng phòng QA): quy đổi lít / mã dịch / cờ yêu cầu chỉ người có quyền
//        ghi được, ở MỌI cửa (form Mã hàng · cửa Sản xuất · Excel); Excel có 4 cột MES, sai một dòng là cả file không ghi; mẻ dịch đứng riêng GẮN / GỠ
//        được vào mẻ BTP sau khi mở, cùng luật với lúc mở kèm
// Fixture QA65: kho cha QA65_PARENT + kho phụ QA65_CB · mã QA65* · bồn QA65-* · quy trình tên "QA65 …" — dọn bằng PostgREST.
import { login, api, restAll, restWrite, blankRecipe, restRpc, check, finish, BASE, authToken } from './lib.mjs'
import { createRequire } from 'module'
import { randomUUID } from 'crypto'
const XLSX = createRequire(new URL('../../backend/package.json', import.meta.url))('xlsx')

const PACK = '65-tank-routes'
await login()
const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ts = () => new Date().toISOString()
const WP = 'QA65_PARENT', WC = 'QA65_CB'
const JT_NODICH = 'QA65_JT_NODICH'   // [14] chức danh có quyền Mã hàng + Cài đặt MES nhưng không có "Khai mã dịch"
const M_BTP = 'QA65_BTP', M_PLAIN = 'QA65_PLAIN', M_OLD = 'QA65_OLD', M_RM = 'QA65_RM', M_L = 'QA65_L'
const num = (v) => Number(v ?? 0)
const code = (r) => r.j?.error?.code
const msg = (r) => String(r.j?.error?.message ?? '').slice(0, 160)

async function cleanup() {
  for (const e of await restAll('Employee', 'select=id&email=like.qa65role*')) { await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('auth_login_events', 'DELETE', 'email=like.qa65role*').catch(() => {})
  await restWrite('JobTitle', 'DELETE', `id=eq.${JT_NODICH}`)
  const tanks = await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`)
  const batches = await restAll('production_batch', `select=id,parent_batch_id&warehouse_id=eq.${WC}`)
  const tIn = tanks.map(t => t.id).join(','), bIn = batches.map(b => b.id).join(',')
  if (tanks.length) { await restWrite('tank_movement', 'DELETE', `tank_id=in.(${tIn})`); await restWrite('tank_lot', 'DELETE', `tank_id=in.(${tIn})`) }
  if (batches.length) {
    for (const t of ['batch_consumption', 'batch_pour_scan', 'batch_process_log', 'batch_requirement', 'production_batch_tank']) await restWrite(t, 'DELETE', `batch_id=in.(${bIn})`)
    const kids = batches.filter(b => b.parent_batch_id)
    if (kids.length) await restWrite('production_batch', 'DELETE', `id=in.(${kids.map(b => b.id).join(',')})`)   // mẻ dịch đang gắn trước (trỏ về mẻ BTP)
    await restWrite('production_batch', 'DELETE', `warehouse_id=eq.${WC}`)
  }
  // mã QA65*: kể cả mã dịch tạo qua API (id do server sinh) — mã con xoá trước mã cha
  const mats = (await restAll('Material', 'select=id,dich_parent_id&material_code=like.QA65*'))
  const mIn = mats.map(m => m.id).join(',')
  if (mats.length) await restWrite('production_material_route', 'DELETE', `material_id=in.(${mIn})`)
  await restWrite('production_route', 'DELETE', 'name=like.QA65*')
  if (tanks.length) await restWrite('production_tank', 'DELETE', `id=in.(${tIn})`)
  await restWrite('production_tank_type', 'DELETE', 'code=like.QA65*')
  if (mats.length) {
    await restWrite('production_recipe', 'DELETE', `material_id=in.(${mIn})`)
    const kids = mats.filter(m => m.dich_parent_id)
    if (kids.length) await restWrite('Material', 'DELETE', `id=in.(${kids.map(m => m.id).join(',')})`)
    await restWrite('Material', 'DELETE', 'material_code=like.QA65*')
  }
  await restWrite('Warehouse', 'DELETE', `id=eq.${WC}`)
  await restWrite('Warehouse', 'DELETE', `id=eq.${WP}`)
}

await cleanup()
try {
  await restWrite('Warehouse', 'POST', null, { id: WP, code: 'QA65PARENT', name: 'QA65 — nhà máy (bộ kiểm tự dùng)', warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'Z', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: 'QA65CB', name: 'QA65 — kho chế biến', warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  // mã BTP tính KG, quy đổi 1 KG = 1 L (số trong gói giữ nguyên); QA65LIT cố ý CHƯA khai quy đổi (mục [13]); mã dịch tạo qua API ở mục [3]
  const MAT = (id, c, desc, btp, ratio = null) => ({ id, material_code: c, material_description: desc, short_name: desc, base_unit: 'KG', is_semi_finished: btp, liters_per_kg: ratio, updated_at: ts() })
  await restWrite('Material', 'POST', null, [
    MAT(M_BTP, 'QA65BTP', 'QA65 SP thạch (base)', true, 1), MAT(M_PLAIN, 'QA65PLAIN', 'QA65 sữa tươi', true, 1), MAT(M_OLD, 'QA65OLD', 'QA65 mã chưa khai quy trình', true, 1),
    MAT(M_L, 'QA65LIT', 'QA65 mã chưa khai quy đổi lít', true), MAT(M_RM, 'QA65RM', 'QA65 NVL', false),
  ])
  await blankRecipe(M_BTP, M_PLAIN, M_OLD, M_L)

  // ── [1] LOẠI BỒN ──
  const types = await api('/wms/production/tank-types')
  check('[1a] danh mục loại bồn có sẵn Trộn · Đệm · Asep', ['TRON', 'DEM', 'ASEP'].every(c => (types.j?.data ?? []).some(t => t.code === c && t.is_active)), `${(types.j?.data ?? []).length} loại`)
  const ty1 = await api('/wms/production/tank-types', 'POST', { name: 'QA65 thử nghiệm' })
  check('[1b] thêm loại bồn bằng TÊN ⇒ mã tự ghép không dấu', ty1.s === 201 && ty1.j?.data?.code === 'QA65_THU_NGHIEM', `${ty1.s} ${ty1.j?.data?.code ?? msg(ty1)}`)
  const ty1dup = await api('/wms/production/tank-types', 'POST', { name: 'qa65 Thử Nghiệm' })
  check('[1c] trùng loại bồn ⇒ 409', ty1dup.s === 409, `${ty1dup.s} ${code(ty1dup)}`)

  const TANK = async (c, type, capacity = 1000) => (await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: c, capacity, ...(type ? { tank_type: type } : {}) })).j?.data
  const [TR1, TR2, TR3, TR4, DE1, DE2, AS1, AS2, ASM, X1, TX] = [
    await TANK('QA65-TR1', 'TRON'), await TANK('QA65-TR2', 'TRON'), await TANK('QA65-TR3', 'TRON'), await TANK('QA65-TR4', 'TRON'),
    await TANK('QA65-DE1', 'DEM', 3000), await TANK('QA65-DE2', 'DEM', 3000),
    await TANK('QA65-AS1', 'ASEP', 5000), await TANK('QA65-AS2', 'ASEP', 5000), await TANK('QA65-ASM', 'ASEP', 5000),
    await TANK('QA65-X1', 'LENMEN', 2000), await TANK('QA65-TX', 'QA65_THU_NGHIEM'),
  ]
  const tNoType = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'QA65-NOTYPE', capacity: 10 })
  const tClear = await api(`/wms/production/tanks/${TR1.id}`, 'PATCH', { tank_type: null })
  check('[1d] loại bồn BẮT BUỘC khi khai bồn: thiếu loại ⇒ 422; bồn đã có loại không bỏ trống được', TR1?.tank_type === 'TRON' && TX?.tank_type === 'QA65_THU_NGHIEM' && tNoType.s === 422 && code(tNoType) === 'TANK_TYPE' && tClear.s === 422,
    `${TR1?.tank_type} / ${TX?.tank_type} / ${tNoType.s} ${code(tNoType)} / ${tClear.s}`)
  const tyBad = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'QA65-BAD', capacity: 10, tank_type: 'KHONGCO' })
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

// ── [3] MÃ DỊCH = MÃ CON CỦA MÃ BTP (cửa Mã hàng) · QUY TRÌNH THEO MÃ ──
  const mk = (c, desc, extra) => api('/masterdata/materials', 'POST', { material_code: c, material_description: desc, base_unit: 'KG', is_semi_finished: true, liters_per_kg: 1, ...extra })
  const okS = (r) => r.s === 200 || r.s === 201, bad4 = (r) => r.s >= 400 && r.s < 500
  const d1c = await mk('QA65DICH', 'QA65 dịch thạch', { dich_parent_id: M_BTP })
  const d2c = await mk('QA65DICH2', 'QA65 dịch nha đam', { dich_parent_id: M_BTP })
  const M_DICH = d1c.j?.data?.id, M_DICH2 = d2c.j?.data?.id
  await blankRecipe(M_DICH, M_DICH2)
  check('[3a] tạo mã dịch NGAY TRONG mã BTP qua cửa Mã hàng: mã đầu tiên tự là mặc định, mã sau thì không', okS(d1c) && d1c.j?.data?.dich_parent_id === M_BTP && d1c.j?.data?.dich_default === true
    && okS(d2c) && d2c.j?.data?.dich_default === false, `${d1c.s} ${msg(d1c)} / ${d2c.s} ${msg(d2c)}`)
  const sd = await api(`/masterdata/materials/${M_DICH2}`, 'PUT', { dich_default: true })
  const afterSd = await restAll('Material', `select=id,dich_default&dich_parent_id=eq.${M_BTP}`)
  check('[3b] đặt mặc định mới ⇒ mã đang mặc định nhường (luôn đúng MỘT mặc định)', sd.s === 200 && afterSd.filter(x => x.dich_default).length === 1 && afterSd.find(x => x.dich_default)?.id === M_DICH2,
    `${sd.s} ${msg(sd)} ${JSON.stringify(afterSd.map(x => x.dich_default))}`)
  await api(`/masterdata/materials/${M_DICH}`, 'PUT', { dich_default: true })
  const n1 = await mk('QA65DICH3', 'QA65 dịch của dịch', { dich_parent_id: M_DICH })
  const n2 = await mk('QA65DICH4', 'QA65 dịch của NVL', { dich_parent_id: M_RM })
  const n3 = await api(`/masterdata/materials/${M_DICH}`, 'PUT', { is_semi_finished: false })
  const n4 = await api(`/masterdata/materials/${M_BTP}`, 'PUT', { is_semi_finished: false })
  const n5 = await api(`/masterdata/materials/${M_BTP}`, 'PUT', { dich_parent_id: M_PLAIN })
  check('[3c] luật cha / con: không lồng hai tầng · cha phải là mã BTP · mã dịch giữ cờ BTP · mã còn mã dịch con không bỏ cờ, không thành mã dịch', [n1, n2, n3, n4, n5].every(bad4)
    && (await restAll('Material', 'select=id&material_code=in.(QA65DICH3,QA65DICH4)')).length === 0, [n1, n2, n3, n4, n5].map(r => `${r.s} ${msg(r).slice(0, 50)}`).join(' | '))
  const pick = async (q) => ((await api(`/masterdata/materials?view=lite&semi_finished=1&limit=50&${q}`)).j?.data ?? []).map(m => m.material_code).filter(c => c.startsWith('QA65')).sort().join()
  const l1 = await pick('semi_kind=btp&search=QA65'), l2 = await pick('semi_kind=dich&search=QA65'), l3 = await pick(`dich_parent_id=${M_BTP}`)
  check('[3d] ô chọn: "Mẻ BTP" không lẫn mã dịch · "Mẻ dịch" chỉ mã dịch · mã dịch con của một mã BTP', l1 === 'QA65BTP,QA65LIT,QA65OLD,QA65PLAIN' && l2 === 'QA65DICH,QA65DICH2' && l3 === 'QA65DICH,QA65DICH2', `${l1} | ${l2} | ${l3}`)
  const a3 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { routes: [{ route_id: R_DICH.id, is_default: false }] })
  check('[3e] không có quy trình mặc định ⇒ 422', a3.s === 422 && code(a3) === 'MES_DEFAULT', `${a3.s} ${code(a3)}`)
  const a5 = await api(`/wms/production/btp-routes/${M_DICH}`, 'PUT', { routes: [{ route_id: R_DICH.id, is_default: true }] })
  check('[3f] mã dịch không khai quy trình riêng (đi theo nhánh Dịch của mã cha) ⇒ 422', a5.s === 422 && code(a5) === 'MES_KIND', `${a5.s} ${msg(a5)}`)
  const a6 = await api(`/wms/production/btp-routes/${M_BTP}`, 'PUT', { routes: [{ route_id: R_DICH.id, is_default: true }, { route_id: R_UHT.id, is_default: false }] })
  const a7 = await api(`/wms/production/btp-routes/${M_PLAIN}`, 'PUT', { routes: [{ route_id: R_UHT.id, is_default: true }] })
  check('[3g] gán quy trình: mã có mã dịch nhận sơ đồ có nhánh Dịch (mặc định) và cả sơ đồ một nhánh; mã thường ⇄ sơ đồ một nhánh', a6.s === 200 && a7.s === 200, `${a6.s} ${msg(a6)} / ${a7.s} ${msg(a7)}`)
  const rq = await api(`/masterdata/materials/${M_BTP}`, 'PUT', { dich_required: true })
  const g1 = await api(`/wms/production/btp-routes/${M_BTP}`), g2 = await api(`/wms/production/btp-routes/${M_DICH}`)
  check('[3h] form mở mẻ — mã BTP: quy trình (mặc định trước) + 2 mã dịch (một mặc định) + cờ "yêu cầu mẻ dịch" + quy đổi lít', rq.s === 200 && g1.s === 200 && g1.j?.data?.kind === 'BTP'
    && g1.j?.data?.dich_codes?.length === 2 && g1.j?.data?.dich_codes?.find(d => d.is_default)?.material_code === 'QA65DICH' && g1.j?.data?.dich_required === true
    && num(g1.j?.data?.liters_per_kg) === 1 && g1.j?.data?.routes?.length === 2 && g1.j?.data?.routes?.[0]?.is_default === true && g1.j?.data?.routes?.[0]?.starts?.DICH?.[0]?.type === 'TRON',
    JSON.stringify({ k: g1.j?.data?.kind, d: g1.j?.data?.dich_codes?.map(d => [d.material_code, d.is_default]), rq: g1.j?.data?.dich_required, r: g1.j?.data?.routes?.length }).slice(0, 200))
  check('[3i] form mở mẻ — mã dịch: mã BTP cha + CHỈ quy trình có nhánh Dịch của mã cha', g2.s === 200 && g2.j?.data?.kind === 'DICH' && g2.j?.data?.parent?.material_code === 'QA65BTP'
    && g2.j?.data?.routes?.length === 1 && g2.j?.data?.routes?.[0]?.has_dich === true, JSON.stringify({ k: g2.j?.data?.kind, p: g2.j?.data?.parent?.material_code, r: g2.j?.data?.routes?.map(r => r.name) }))
  const d1 = await api(`/wms/production/routes/${R_UHT.id}`, 'DELETE')
  check('[3j] xoá quy trình đang gán cho mã ⇒ chặn', d1.s === 409, `${d1.s} ${code(d1)}`)
  const lst = await api('/wms/production/btp-routes')
  const rowBtp = (lst.j?.data ?? []).find(m => m.material_id === M_BTP)
  check('[3k] bảng "quy trình theo mã": mỗi mã BTP một dòng kèm các mã dịch con; mã dịch không thành dòng riêng', rowBtp?.dich_codes?.length === 2 && rowBtp?.routes?.length === 2
    && !(lst.j?.data ?? []).some(m => m.material_id === M_DICH), JSON.stringify({ d: rowBtp?.dich_codes?.map(d => d.material_code), r: rowBtp?.routes?.length }))

  
// ── [4] MỞ MẺ ──
  const NEW = (o) => ({ warehouse_id: WC, prod_date: todayVN, cycle: 'Q5', shift: 'Ca 1', ...o })
  const stop = (id) => api(`/wms/production/batches/${id}/cancel`, 'POST', { lines: [] })
  // mã YÊU CẦU mẻ dịch (chu kỳ Q4 — các mẻ thử này huỷ ngay, không đụng dãy số của Q5)
  const r0 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', material_id: M_BTP, tank_ids: [TR1.id], planned_qty: 100 }))
  const R0 = r0.j?.data
  check('[4a] mã yêu cầu mẻ dịch: mở riêng mẻ BTP vẫn được (mở mẻ dịch sau) — mẻ mang cờ "cần mẻ dịch" để trang mẻ nhắc', r0.s === 201 && R0?.dich_required === true && R0?.dich_id == null && R0?.part === 'BASE',
    `${r0.s} ${msg(r0)} cần dịch=${R0?.dich_required}`)
  const k0 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', part: 'DICH', material_id: M_DICH, parent_batch_id: R0.id, tank_ids: [TR3.id], planned_qty: 50 }))
  const K0 = k0.j?.data
  check('[4b] mở mẻ dịch TỪ mẻ BTP: số mẻ + mã lô RIÊNG (thêm "-D"), gắn mẻ BTP, đi theo quy trình mẻ BTP đã giữ', k0.s === 201 && K0?.part === 'DICH' && K0?.parent_batch_id === R0.id
    && K0?.batch_code === 'ZQ40001QA65-TR3-D' && K0?.batch_no === 1 && K0?.route_id === R_DICH.id, `${k0.s} ${K0?.batch_code ?? msg(k0)}`)
  const k1 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', part: 'DICH', material_id: M_DICH2, parent_batch_id: R0.id, tank_ids: [TR4.id], planned_qty: 30 }))
  const K1 = k1.j?.data
  check('[4c] một mẻ BTP gắn được NHIỀU mẻ dịch (30/11 c): mẻ dịch thứ hai, mã dịch khác, số mẻ kế tiếp', k1.s === 201 && K1?.parent_batch_id === R0.id && K1?.batch_code === 'ZQ40002QA65-TR4-D', `${k1.s} ${K1?.batch_code ?? msg(k1)}`)
  const TR5 = await TANK('QA65-TR5', 'TRON')
  const kb1 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', part: 'DICH', material_id: M_PLAIN, tank_ids: [TR4.id], planned_qty: 30 }))
  const kb2 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', material_id: M_DICH2, tank_ids: [TR4.id], planned_qty: 30 }))
  check('[4d] chọn sai loại mẻ: "Mẻ dịch" với mã BTP · "Mẻ BTP" với mã dịch ⇒ 422', kb1.s === 422 && code(kb1) === 'MES_KIND' && kb2.s === 422 && code(kb2) === 'MES_KIND', `${kb1.s} ${code(kb1)} / ${kb2.s} ${code(kb2)}`)
  const k2 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', part: 'DICH', material_id: M_DICH2, tank_ids: [TR5.id], planned_qty: 30 }))
  const K2 = k2.j?.data
  check('[4e] mẻ dịch mở RỜI (không gắn mẻ BTP): theo quy trình có nhánh Dịch của mã cha, số mẻ kế tiếp của dãy mẻ dịch', k2.s === 201 && K2?.parent_batch_id == null && K2?.route_id === R_DICH.id
    && K2?.batch_code === 'ZQ40003QA65-TR5-D', `${k2.s} ${K2?.batch_code ?? msg(k2)}`)
  const dt0 = await api(`/wms/production/batches/${R0.id}`), dt1 = await api(`/wms/production/batches/${K0?.id}`)
  const dps = await api(`/wms/production/batches/dich-parents?warehouse_id=${WC}&material_id=${M_DICH}`)
  check('[4f] trang mẻ nối hai chiều: mẻ BTP thấy mẻ dịch + các mã dịch của mã; mẻ dịch thấy mã BTP cha + mẻ BTP; mẻ BTP đã có mẻ dịch VẪN hiện trong ô "Thuộc mẻ BTP" (gắn thêm được)',
    (dt0.j?.data?.siblings ?? []).map(s => s.id).sort().join() === [K0?.id, K1?.id].sort().join() && dt0.j?.data?.dich_codes?.length === 2 && dt1.j?.data?.btp?.material_code === 'QA65BTP' && dt1.j?.data?.siblings?.[0]?.id === R0.id
    && dps.s === 200 && (dps.j?.data ?? []).some(x => x.id === R0.id), `${dt0.j?.data?.siblings?.length} · ${dt1.j?.data?.btp?.material_code} · ${dps.s} ${(dps.j?.data ?? []).length}`)
  const rqOff = await api(`/wms/production/batches/${R0.id}/dich-required`, 'POST', { required: false })
  const rqOn = await api(`/wms/production/batches/${R0.id}/dich-required`, 'POST', { required: true })
  check('[4g0] QA tắt "mẻ này cần mẻ dịch", bật lại được khi tắt nhầm', rqOff.s === 200 && rqOff.j?.data?.dich_required === false && rqOn.s === 200 && rqOn.j?.data?.dich_required === true, `${rqOff.s} ${msg(rqOff)} / ${rqOn.s}`)
  const rNo = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q4', material_id: M_BTP, tank_ids: [TR2.id], planned_qty: 100, dich_required: false }))
  check('[4g1] tắt yêu cầu ngay lúc mở mẻ ⇒ mẻ không mang cờ', rNo.s === 201 && rNo.j?.data?.dich_required === false, `${rNo.s} ${msg(rNo)}`)
  const cR0 = await stop(R0.id)
  const K0b = (await restAll('production_batch', `select=status,parent_batch_id&id=eq.${K0?.id}`))[0]
  const K1b = (await restAll('production_batch', `select=status,parent_batch_id&id=eq.${K1?.id}`))[0]
  check('[12a] huỷ mẻ BTP không còn bắt huỷ mẻ dịch trước: MỌI mẻ dịch đang gắn được GỠ ra đứng riêng, vẫn mở', cR0.s === 200 && K0b?.status === 'OPEN' && K0b?.parent_batch_id === null
    && K1b?.status === 'OPEN' && K1b?.parent_batch_id === null, `${cR0.s} ${msg(cR0)} ${JSON.stringify([K0b, K1b])}`)
  await stop(K0.id); await stop(K1.id); await stop(K2.id); await stop(rNo.j?.data?.id)

  const DI = (o) => ({ material_id: M_DICH, ...o })
  const bPick = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 600, dich: { tank_ids: [TR3.id], planned_qty: 200 } }))
  check('[4h0] mã BTP có HƠN MỘT mã dịch: mở kèm mẻ dịch mà không chọn mã ⇒ 422', bPick.s === 422 && code(bPick) === 'MES_DICH', `${bPick.s} ${msg(bPick)}`)
  const bNoBr = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, route_id: R_UHT.id, tank_ids: [TR1.id], planned_qty: 100, dich: DI({ tank_ids: [TR3.id], planned_qty: 50 }) }))
  check('[4h1] mẻ BTP chọn quy trình KHÔNG có nhánh Dịch mà mở kèm mẻ dịch ⇒ 422, không tạo mẻ nào', bNoBr.s === 422 && code(bNoBr) === 'MES_ROUTE_MISMATCH', `${bNoBr.s} ${msg(bNoBr)}`)
  const bWrong = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [DE1.id], planned_qty: 600, dich: DI({ tank_ids: [TR3.id], planned_qty: 200 }) }))
  check('[4h2] bồn Đệm khai cho chặng đầu (Trộn) ⇒ 422', bWrong.s === 422 && code(bWrong) === 'MES_ROUTE_TANK', `${bWrong.s} ${msg(bWrong)}`)
  const bSame = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 600, dich: DI({ tank_ids: [TR1.id], planned_qty: 200 }) }))
  check('[4h3] một bồn khai cho cả mẻ BTP lẫn mẻ dịch ⇒ chặn, không tạo mẻ nào', bSame.s === 409 && code(bSame) === 'MES_MIX_MATERIAL'
    && (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}&status=eq.OPEN`)).length === 0, `${bSame.s} ${msg(bSame)}`)
  const bBig = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 2500, dich: DI({ tank_ids: [TR3.id], planned_qty: 200 }) }))
  check('[4h4] chia đều 2.500 / 2 bồn = 1.250 L > sức chứa 1.000 L ⇒ chặn, nêu tên bồn', bBig.s === 409 && code(bBig) === 'MES_OVER_CAPACITY' && /QA65-TR/.test(msg(bBig)), `${bBig.s} ${msg(bBig)}`)
  const bDup = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR1.id], planned_qty: 600, dich: DI({ tank_ids: [TR3.id], planned_qty: 200 }) }))
  check('[4h5] một bồn chọn hai lần ⇒ chặn', bDup.s === 409 || bDup.s === 422, `${bDup.s} ${code(bDup)}`)
  const b1 = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id, TR2.id], planned_qty: 600, dich: DI({ tank_ids: [TR3.id], planned_qty: 200 }) }))
  const B = b1.j?.data
  const D = B?.dich_id ? (await restAll('production_batch', `select=*&id=eq.${B.dich_id}`))[0] : null
  check('[4i0] mở KÈM mẻ dịch ⇒ HAI mẻ trong một giao dịch: mã lô mẻ BTP = bồn ĐẦU TIÊN; mẻ dịch số mẻ + mã lô riêng (bồn dịch, thêm "-D"), gắn vào mẻ BTP', b1.s === 201 && B?.batch_code === 'ZQ50001QA65-TR1'
    && D?.batch_code === 'ZQ50001QA65-TR3-D' && B?.dich_code === 'ZQ50001QA65-TR3-D' && D?.part === 'DICH' && D?.material_id === M_DICH && D?.batch_no === 1 && D?.parent_batch_id === B?.id,
    `${b1.s} ${B?.batch_code ?? msg(b1)} / ${D?.batch_code}`)

  check('[4g] mẻ giữ quy trình lúc mở (tên + bản sơ đồ), quy trình mặc định tự chọn', B?.route_id === R_DICH.id && B?.route_name === 'QA65 Base + Dịch' && D?.route_id === R_DICH.id && !!D?.route_graph, `${B?.route_name}`)
  const tk1 = await api(`/wms/production/tanks?warehouse_id=${WC}`)
  const tv = (id) => (tk1.j?.data ?? []).find(t => t.id === id)
  check('[4h] mỗi bồn giữ chỗ phần CHIA ĐỀU của kế hoạch (600 / 2 = 300 · Dịch 200)', num(tv(TR1.id)?.reserved) === 300 && num(tv(TR2.id)?.reserved) === 300 && num(tv(TR3.id)?.reserved) === 200,
    `${tv(TR1.id)?.reserved} / ${tv(TR2.id)?.reserved} / ${tv(TR3.id)?.reserved}`)
  const bP = await api('/wms/production/batches', 'POST', NEW({ material_id: M_PLAIN, tank_ids: [TR4.id], planned_qty: 400 }))
  const P = bP.j?.data
  check('[4i] mã một nhánh: một mẻ, quy trình mặc định', bP.s === 201 && P?.route_name === 'QA65 UHT' && P?.dich_id == null && P?.part === 'BASE', `${bP.s} ${P?.route_name ?? msg(bP)}`)
  const bO = await api('/wms/production/batches', 'POST', NEW({ material_id: M_OLD, tank_id: X1.id, planned_qty: 100 }))
  const O = bO.j?.data
  check('[4j] mã CHƯA khai quy trình mở mẻ như cũ (một bồn, không quy trình)', bO.s === 201 && O?.route_id == null && O?.batch_code === 'ZQ50003QA65-X1', `${bO.s} ${O?.batch_code ?? msg(bO)}`)
  const detail = await api(`/wms/production/batches/${B.id}`)
  check('[4k] trang mẻ: đủ các bồn mẻ khai + mẻ dịch đang gắn; sơ đồ đầy đủ không trả về', detail.j?.data?.tanks?.length === 2 && detail.j?.data?.siblings?.[0]?.id === D?.id
    && detail.j?.data?.route_graph === undefined && (detail.j?.data?.route_steps ?? []).join(' > ') === 'Trộn Base > Đệm Base > Asep 1 > Asep hoà chung' && num(detail.j?.data?.liters_per_kg) === 1,
    `${detail.j?.data?.tanks?.length} bồn · ${(detail.j?.data?.route_steps ?? []).join(' > ')}`)
  const page = await api(`/wms/production/batches?warehouse_id=${WC}`)
  const rowB = (page.j?.data?.rows ?? []).find(r => r.id === B.id), rowD = (page.j?.data?.rows ?? []).find(r => r.id === D?.id)
  check('[4l] danh sách mẻ: mẻ BTP / mẻ dịch + mọi bồn của mẻ', rowB?.part === 'BASE' && (rowB?.tank_codes ?? []).join() === 'QA65-TR1,QA65-TR2' && rowD?.part === 'DICH' && rowD?.parent_batch_id === B.id,
    `${rowB?.part} ${JSON.stringify(rowB?.tank_codes)} · ${rowD?.part}`)

  // ── [5] ĐỔI BỒN KHI CHƯA NẠP · MẺ GIỮ SƠ ĐỒ LÚC MỞ ──
  const u1 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { tank_ids: [TR2.id, TR1.id] })
  const D2 = (await restAll('production_batch', `select=batch_code&id=eq.${D.id}`))[0]
  check('[5a] đổi bồn đầu của mẻ BTP ⇒ mã lô mẻ BTP đổi; mẻ dịch đứng riêng nên GIỮ mã lô của nó', u1.s === 200 && u1.j?.data?.batch_code === 'ZQ50001QA65-TR2' && D2?.batch_code === 'ZQ50001QA65-TR3-D',
    `${u1.s} ${u1.j?.data?.batch_code ?? msg(u1)} / ${D2?.batch_code}`)
  const u2 = await api(`/wms/production/batches/${D.id}`, 'PATCH', { cycle: 'Q9' })
  const u2b = await api(`/wms/production/batches/${D.id}`, 'PATCH', { cycle: 'Q5' })
  check('[5b] mẻ dịch tự đổi chu kỳ được (mã lô ghép lại, vẫn mang "-D")', u2.s === 200 && u2.j?.data?.batch_code === 'ZQ90001QA65-TR3-D' && u2b.s === 200 && u2b.j?.data?.batch_code === 'ZQ50001QA65-TR3-D',
    `${u2.s} ${u2.j?.data?.batch_code ?? msg(u2)} / ${u2b.s} ${u2b.j?.data?.batch_code}`)
  const u3 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { tank_ids: [TR1.id, TR2.id] })
  check('[5c] đổi lại bồn đầu', u3.s === 200 && u3.j?.data?.batch_code === 'ZQ50001QA65-TR1', `${u3.s} ${u3.j?.data?.batch_code}`)
  const u4 = await api(`/wms/production/batches/${B.id}`, 'PATCH', { material_id: M_PLAIN })
  check('[5d] mẻ đã gắn quy trình ⇒ không đổi mã BTP', u4.s === 409 && code(u4) === 'BATCH_LOCKED', `${u4.s} ${msg(u4)}`)
  const G_UHT2 = { ...G_UHT, nodes: G_UHT.nodes.map(n => (n.id === 'dem' ? { ...n, name: 'Đệm (bản sửa)' } : n)) }
  const e2 = await api(`/wms/production/routes/${R_UHT.id}`, 'PUT', { name: 'QA65 UHT', graph: G_UHT2 })
  const Pdb = (await restAll('production_batch', `select=route_graph&id=eq.${P.id}`))[0]
  check('[5e] sửa sơ đồ sau khi mở mẻ ⇒ mẻ đang chạy giữ bản lúc mở', e2.s === 200 && (Pdb?.route_graph?.nodes ?? []).find(n => n.id === 'dem')?.name === 'Đệm',
    `${e2.s} ${(Pdb?.route_graph?.nodes ?? []).find(n => n.id === 'dem')?.name}`)

  // ── [15] BỒN CÁC CHẶNG SAU CỦA MẺ (1/12 — chọn trên mẻ, xong trước khi in tem; chuyển bồn chỉ tới bồn đã chọn) ──
  const tkAll = (await api(`/wms/production/tanks?warehouse_id=${WC}`)).j?.data ?? []
  const dB15 = (await api(`/wms/production/batches/${B.id}`)).j?.data
  const lb0 = await api(`/wms/production/batches/${B.id}/labels`, 'POST', { count: 2 })
  check('[15a] mẻ BTP của quy trình Base + Dịch có 3 chặng sau (Đệm Base → Asep 1 → Asep hoà chung), chưa chọn bồn ⇒ cổng báo thiếu cả 3 và CHƯA in tem được',
    (dB15?.stage_plan ?? []).map(x => x.name).join() === 'Đệm Base,Asep 1,Asep hoà chung' && (dB15?.gate?.stage_missing ?? []).length === 3 && dB15?.stage_locked === false
    && lb0.s === 409 && code(lb0) === 'MES_STAGE_TANKS', `${(dB15?.stage_plan ?? []).map(x => x.name).join()} · thiếu ${(dB15?.gate?.stage_missing ?? []).length} · in tem ${lb0.s} ${code(lb0)}`)
  const STG = (id, stages) => api(`/wms/production/batches/${id}/stage-tanks`, 'POST', { stages })
  const st1 = await STG(B.id, [{ node_id: 'db', tank_ids: [AS1.id] }])
  const st2 = await STG(B.id, [{ node_id: 'tb', tank_ids: [TR4.id] }])
  const st3 = await STG(B.id, [{ node_id: 'db', tank_ids: [DE1.id, DE1.id] }])
  const st4 = await STG(B.id, [{ node_id: 'ab', tank_ids: [AS2.id] }])
  const st5 = await STG(B.id, [{ node_id: 'dd', tank_ids: [DE1.id] }])
  const st6 = await STG(B.id, [{ node_id: 'db', tank_ids: [TR1.id] }])
  const none15 = (await restAll('production_batch_stage_tank', `select=tank_id&batch_id=eq.${B.id}`)).length
  check('[15b] chọn sai bị chặn và KHÔNG ghi gì: sai loại bồn · chặng đầu · một bồn hai lần · ô ghim bồn khác · chặng của nhánh Dịch · trùng bồn chặng đầu của mẻ',
    code(st1) === 'MES_ROUTE_MISMATCH' && code(st2) === 'MES_STAGE' && code(st3) === 'MES_DUPLICATE' && code(st4) === 'MES_ROUTE_MISMATCH' && code(st5) === 'MES_STAGE'
    && [st1, st2, st3, st4, st5, st6].every(r => r.s >= 400 && r.s < 500) && none15 === 0, [st1, st2, st3, st4, st5, st6].map(r => `${r.s} ${code(r)}`).join(' | '))
  // [15b2] 1/12 (d) — bồn đã ĐẶT làm bồn chặng đầu cho một mẻ CHƯA NẠP mang mã khác ⇒ chặn ngay lúc chọn (cùng luật với mở mẻ + chuyển bồn).
  // Lỗi thật ở kho CBBV: chọn được bồn đệm như vậy, tới lúc chuyển bồn mới bị MIX_MATERIAL — khi đó bồn các chặng sau đã khoá, dịch kẹt ở bồn trộn.
  // Bồn tạo SAU khi đọc tkAll ⇒ planAll ở dưới không đụng tới nó.
  const RSV = await TANK('QA65-RSV', 'DEM', 3000)
  const bRsv = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q6', material_id: M_OLD, tank_id: RSV.id, planned_qty: 100 }))
  const stRsv = await STG(B.id, [{ node_id: 'db', tank_ids: [RSV.id] }])
  const noneRsv = (await restAll('production_batch_stage_tank', `select=tank_id&batch_id=eq.${B.id}`)).length
  if (bRsv.j?.data?.id) await stop(bRsv.j.data.id)
  const stRsv2 = await STG(B.id, [{ node_id: 'db', tank_ids: [RSV.id] }])
  await STG(B.id, [{ node_id: 'db', tank_ids: [] }])
  check('[15b2] chọn bồn đang đặt cho mẻ CHƯA NẠP mang mã khác ⇒ 409 MES_MIX_MATERIAL, không ghi gì; mẻ kia huỷ rồi thì chọn được',
    bRsv.s === 201 && stRsv.s === 409 && code(stRsv) === 'MES_MIX_MATERIAL' && noneRsv === 0 && stRsv2.s === 200, `mở ${bRsv.s} ${msg(bRsv)} · chọn ${stRsv.s} ${code(stRsv)} · ghi ${noneRsv} · sau huỷ ${stRsv2.s} ${msg(stRsv2)}`)
  // chọn MỌI bồn hợp lệ cho từng chặng (một chặng nhiều bồn) — các bước chuyển bồn ở mục [8] trở đi vẫn đi được như trước
  const planAll = async (bt, only = {}) => {
    const d = (await api(`/wms/production/batches/${bt.id}`)).j?.data
    const first = (d?.tanks ?? []).map(t => t.id), used = new Set()
    return STG(bt.id, (d?.stage_plan ?? []).map(x => {
      const ids = only[x.node_id] ?? tkAll.filter(t => (t.tank_type ?? null) === x.type && (!x.pinned.length || x.pinned.includes(t.id)) && !first.includes(t.id) && !used.has(t.id)).map(t => t.id)
      ids.forEach(i => used.add(i)); return { node_id: x.node_id, tank_ids: ids }
    }))
  }
  const pa = await STG(B.id, [{ node_id: 'db', tank_ids: [DE1.id] }])
  const lb1 = await api(`/wms/production/batches/${B.id}/labels`, 'POST', { count: 2 })
  const pb = await planAll(B), pd = await planAll(D)
  const dB15b = (await api(`/wms/production/batches/${B.id}`)).j?.data
  check('[15c] chọn dần được (còn thiếu chặng thì vẫn chưa in tem); chọn đủ ⇒ không còn chặng thiếu; một chặng nhận NHIỀU bồn',
    pa.s === 200 && (pa.j?.data?.missing ?? []).length === 2 && code(lb1) === 'MES_STAGE_TANKS' && pb.s === 200 && (pb.j?.data?.missing ?? []).length === 0 && pd.s === 200
    && (dB15b?.gate?.stage_missing ?? []).length === 0 && ((dB15b?.stage_plan ?? []).find(x => x.node_id === 'db')?.tanks ?? []).length >= 2,
    `${pa.s} thiếu ${(pa.j?.data?.missing ?? []).length} / in tem ${code(lb1)} / ${pb.s} ${msg(pb)} / ${pd.s} ${msg(pd)}`)
  // mẻ KHÁC (mẻ P) chọn trùng bồn ⇒ vẫn lưu, chỉ BÁO; cặp mẻ BTP ⇄ mẻ dịch dùng chung bồn hoà chung thì không báo
  const pp = await planAll(P, { dem: [DE2.id] })
  check('[15d] bồn đã chọn KHÔNG giữ chỗ: mẻ khác đang mở chọn trùng ⇒ lưu được + trả cảnh báo; mẻ dịch dùng chung bồn hoà chung với mẻ BTP của nó ⇒ không báo',
    pp.s === 200 && (pp.j?.data?.warnings ?? []).some(w => w.batch === B.batch_code) && (pd.j?.data?.warnings ?? []).every(w => w.batch !== B.batch_code),
    `${pp.s} ${msg(pp)} · ${JSON.stringify(pp.j?.data?.warnings ?? []).slice(0, 160)} · ${JSON.stringify(pd.j?.data?.warnings ?? []).slice(0, 80)}`)

  // ── [6] TEM THEO PHIẾU · CHECK ĐỔ BỒN ──
  const lb = await api(`/wms/production/batches/${B.id}/labels`, 'POST', { count: 2 })
  const ld = await api(`/wms/production/batches/${D.id}/labels`, 'POST', { count: 1 })
  const qrB = (i) => `MEB;ZQ50001QA65-TR1;${i};2;${lb.j?.data?.ver}`, qrD = `MEB;ZQ50001QA65-TR3-D;1;1;${ld.j?.data?.ver}`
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
  // ── [16] HUỶ NẠP BỒN (1/12 — nạp nhầm: huỷ ghi nhận nạp khi dịch còn nguyên; mẻ quay về bước trước) ──
  const UNF = (id, reason) => api(`/wms/production/batches/${id}/unfill`, 'POST', { reason })
  const un0 = await UNF(B.id, 'x')
  const un1 = await UNF(B.id, 'QA-SUITE nạp nhầm bồn')
  const lots16 = await restAll('tank_lot', `select=id&batch_id=eq.${B.id}`)
  const mv16 = await restAll('tank_movement', `select=id&batch_id=eq.${B.id}`)
  const void16 = await restAll('tank_fill_void', `select=qty,reason,tank_id&batch_id=eq.${B.id}`)
  const scan16 = await restAll('batch_pour_scan', `select=id&batch_id=eq.${B.id}`)
  const d16 = (await api(`/wms/production/batches/${B.id}`)).j?.data
  check('[16a] huỷ nạp thiếu lý do ⇒ từ chối, không ghi gì', un0.s >= 400 && un0.s < 500, `${un0.s} ${code(un0)}`)
  check('[16b] dịch còn nguyên ⇒ huỷ nạp được: lô + dòng nạp rời sổ bồn, sổ huỷ nạp giữ đủ 2 dòng (Σ = lượng đã nạp), tem đã quét bị xoá để quét lại',
    un1.s === 200 && lots16.length === 0 && mv16.length === 0 && void16.length === 2 && Math.abs(void16.reduce((a, v) => a + num(v.qty), 0) - 600.001) < 0.0005 && scan16.length === 0,
    `${un1.s} ${msg(un1)} · lô ${lots16.length} · sổ ${mv16.length} · huỷ ${void16.length} · quét ${scan16.length}`)
  check('[16c] sau huỷ nạp mẻ quay về bước trước: bồn các chặng mở khoá, trang mẻ kèm lịch sử huỷ nạp + sơ đồ quy trình',
    d16?.stage_locked === false && (d16?.fill_voids ?? []).length === 2 && (d16?.route_view?.nodes ?? []).length > 0 && (d16?.gate?.scanned ?? 0) === 0,
    `khoá ${d16?.stage_locked} · huỷ ${(d16?.fill_voids ?? []).length} · ô ${(d16?.route_view?.nodes ?? []).length} · đã quét ${d16?.gate?.scanned}`)
  const un2 = await UNF(B.id, 'QA-SUITE huỷ lần hai')
  check('[16d] mẻ chưa nạp ⇒ huỷ nạp báo 409 MES_NOT_FILLED', un2.s === 409 && code(un2) === 'MES_NOT_FILLED', `${un2.s} ${code(un2)}`)
  // quét lại tem rồi nạp lại như cũ — các mục sau chạy tiếp trên đúng trạng thái trước khi huỷ
  const rs1 = await api('/wms/production/pour-scan', 'POST', { batch_id: B.id, tank_id: TR2.id, code: qrB(1) })
  const rs2 = await api('/wms/production/pour-scan', 'POST', { batch_id: B.id, tank_id: TR1.id, code: qrB(2) })
  const f1b = await api(`/wms/production/tanks/${TR2.id}/fill`, 'POST', { batch_id: B.id, qty: 600.001 })
  const lots16b = await restAll('tank_lot', `select=tank_id,qty_remaining&batch_id=eq.${B.id}&status=eq.ACTIVE`)
  check('[16e] quét lại tem + nạp lại được như lần đầu', f1b.s === 200 && lots16b.length === 2 && num(lotAt(lots16b, TR1.id)?.qty_remaining) === 300,
    `quét ${rs1.s}/${rs2.s} ${msg(rs1)} · nạp ${f1b.s} ${msg(f1b)} · ${lots16b.length} lô`)
  await api(`/wms/production/tanks/${TR4.id}/fill`, 'POST', { batch_id: P.id, qty: 400 })
  await api(`/wms/production/tanks/${X1.id}/fill`, 'POST', { batch_id: O.id, qty: 100 })

  // ── [8] CHUYỂN CHẶNG ──
  const move = (from, to, qty, extra = {}) => api(`/wms/production/tanks/${from.id}/transfer`, 'POST', { to_tank_id: to.id, qty, ...extra })
  // [15] tiếp: mẻ đã đổ vào bồn ⇒ khoá sửa; chuyển bồn chỉ tới bồn ĐÃ CHỌN (mẻ P chỉ chọn DE2 cho chặng Đệm)
  const stF = await STG(B.id, [{ node_id: 'db', tank_ids: [DE2.id] }])
  const dB15c = (await api(`/wms/production/batches/${B.id}`)).j?.data
  const np1 = await move(TR4, DE1, 50)
  const tgP = (await api(`/wms/production/tanks/${TR4.id}/targets`)).j?.data
  const tgOf = (t) => (tgP?.targets ?? []).find(x => x.id === t.id)
  check('[15e] mẻ đã đổ vào bồn ⇒ không sửa bồn các chặng sau (409 MES_FILLED), trang mẻ báo đã khoá', stF.s === 409 && code(stF) === 'MES_FILLED' && dB15c?.stage_locked === true, `${stF.s} ${code(stF)} · khoá ${dB15c?.stage_locked}`)
  check('[15f] chuyển bồn tới bồn đúng chặng nhưng KHÔNG nằm trong bồn đã chọn ⇒ 409 MES_NOT_PLANNED; form Chuyển đánh dấu bồn đã chọn',
    np1.s === 409 && code(np1) === 'MES_NOT_PLANNED' && tgP?.source?.plan_enforced === true && tgOf(DE2)?.planned === true && tgOf(DE1)?.planned === false && tgOf(DE1)?.on_route === true,
    `${np1.s} ${code(np1)} ${msg(np1)} · DE2 ${tgOf(DE2)?.planned} · DE1 ${tgOf(DE1)?.planned}`)
  const m0 = await move(TR1, DE1, 300)
  check('[8a] chặng cần QA mà lô chưa có kết luận ⇒ không chuyển tiếp', m0.s === 409 && code(m0) === 'MES_QA_STEP', `${m0.s} ${msg(m0)}`)
  const q1 = await api(`/wms/production/tanks/${TR1.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  const lotsQ = await restAll('tank_lot', `select=tank_id,qa_status&batch_id=eq.${B.id}&status=eq.ACTIVE`)
  check('[8b] QA theo TỪNG BỒN: đạt ở bồn 1, bồn 2 của cùng mẻ vẫn chờ', q1.s === 200 && lotAt(lotsQ, TR1.id)?.qa_status === 'RELEASED' && lotAt(lotsQ, TR2.id)?.qa_status === 'HOLD', JSON.stringify(lotsQ.map(l => l.qa_status)))
  // [18a] 2/12 QUAY LẠI MỘT BƯỚC — gỡ kết luận QA bồn (về "Chờ QA") bắt buộc lý do; gỡ xong kết luận lại được
  const uq0 = await api(`/wms/production/tanks/${TR1.id}/qa`, 'POST', { qa_status: 'HOLD' })
  const uq1 = await api(`/wms/production/tanks/${TR1.id}/qa`, 'POST', { qa_status: 'HOLD', note: 'QA-SUITE bấm nhầm bồn' })
  const lotsU = await restAll('tank_lot', `select=tank_id,qa_status&batch_id=eq.${B.id}&status=eq.ACTIVE`)
  const uq2 = await api(`/wms/production/tanks/${TR1.id}/qa`, 'POST', { qa_status: 'RELEASED' })
  check('[18a] gỡ QA bồn: thiếu lý do ⇒ 422 MES_REASON, không đổi gì; có lý do ⇒ bồn về "Chờ QA"; kết luận lại được', uq0.s === 422 && code(uq0) === 'MES_REASON' && uq1.s === 200
    && lotAt(lotsU, TR1.id)?.qa_status === 'HOLD' && uq2.s === 200, `${uq0.s} ${code(uq0)} / ${uq1.s} ${msg(uq1)} / ${lotAt(lotsU, TR1.id)?.qa_status} / ${uq2.s}`)
  const m1 = await move(TR2, DE1, 300.001)
  check('[8c] bồn chưa QA đạt vẫn bị giữ dù bồn kia của mẻ đã đạt', m1.s === 409 && code(m1) === 'MES_QA_STEP', `${m1.s} ${code(m1)}`)
  const m2 = await move(TR1, AS1, 300)
  check('[8d] bỏ chặng (Trộn → Asep) ⇒ chặn', m2.s === 409 && code(m2) === 'MES_OFF_ROUTE', `${m2.s} ${msg(m2)}`)
  const tg = await api(`/wms/production/tanks/${TR1.id}/targets`)
  const tgOn = (tg.j?.data?.targets ?? []).filter(t => t.on_route).map(t => t.code).sort()
  check('[8e] form Chuyển bồn: chỉ bồn Đệm là "đúng chặng kế"', tg.s === 200 && tgOn.join() === 'QA65-DE1,QA65-DE2,QA65-RSV,QA65-TX' && (tg.j?.data?.source?.steps ?? []).join() === 'Trộn Base', `${tgOn.join()} · ${JSON.stringify(tg.j?.data?.source?.steps)}`)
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
  // [18b] 2/12 HUỶ LẦN CHUYỂN CUỐI: dịch về lại bồn trước, dòng chuyển rời sổ bồn sang sổ huỷ; làm lại được như lần đầu
  const ut0 = await api(`/wms/production/tanks/${AS1.id}/transfer-undo`, 'POST', { reason: '' })
  const ut1 = await api(`/wms/production/tanks/${AS1.id}/transfer-undo`, 'POST', { reason: 'QA-SUITE chuyển nhầm bồn' })
  const deU = await restAll('tank_lot', `select=qty_remaining,node_id,qa_status&tank_id=eq.${DE1.id}&status=eq.ACTIVE`)
  const asU = await restAll('tank_lot', `select=id&tank_id=eq.${AS1.id}`)
  const mvA = await restAll('tank_movement', `select=id&batch_id=eq.${B.id}&or=(tank_id.eq.${AS1.id},ref_tank_id.eq.${AS1.id})`)
  const vdU = await restAll('tank_fill_void', `select=qty,kind,tank_id,from_tank_id&batch_id=eq.${B.id}&kind=eq.TRANSFER`)
  check('[18b] huỷ chuyển Đệm → Asep 1: thiếu lý do ⇒ từ chối; có lý do ⇒ bồn đệm nhận lại đủ (chặng + QA của lô cũ), Asep 1 không còn lô, sổ bồn hết dòng chuyển, sổ huỷ giữ 1 dòng',
    ut0.s >= 400 && ut0.s < 500 && ut1.s === 200 && deU.length === 1 && num(deU[0].qty_remaining) === 600.001 && deU[0].node_id === 'db' && deU[0].qa_status === 'RELEASED'
    && asU.length === 0 && mvA.length === 0 && vdU.length === 1 && num(vdU[0].qty) === 600.001 && vdU[0].tank_id === AS1.id && vdU[0].from_tank_id === DE1.id,
    `${ut0.s} / ${ut1.s} ${msg(ut1)} · đệm ${JSON.stringify(deU)} · asep ${asU.length} · sổ ${mvA.length} · huỷ ${JSON.stringify(vdU)}`)
  const m6b = await move(DE1, AS1, 600.001, { machine_code: 'UHT-01' })
  check('[18b2] huỷ chuyển xong chuyển lại được như lần đầu', m6b.s === 200, `${m6b.s} ${msg(m6b)}`)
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

  const un9 = await UNF(B.id, 'QA-SUITE sau khi chuyển')
  check('[16f] dịch đã chuyển bồn ⇒ không huỷ nạp được (409 MES_NOT_INTACT)', un9.s === 409 && code(un9) === 'MES_NOT_INTACT', `${un9.s} ${code(un9)}`)

  // ── [10] MÁY RÓT CHỈ RÚT Ở CHẶNG CUỐI (trước khi hoà chung) ──
  const fr = await api(`/wms/production/tanks-for-run?warehouse_id=${WP}`)
  const frCodes = (fr.j?.data ?? []).map(t => t.code).filter(c => c.startsWith('QA65')).sort()
  check('[10a] Sổ đóng gói: bồn trộn / đệm / Asep của nhánh KHÔNG hiện; bồn hoà chung + bồn của mẻ không quy trình hiện', fr.s === 200 && frCodes.join() === 'QA65-ASM,QA65-X1', frCodes.join())
  let nf = ''
  try { await restRpc('mes_tank_take', { p: { tank_id: AS1.id, qty: 10, kind: 'DRAW' } }) } catch (e) { nf = String(e.message) }
  check('[10b] hàm rút chặn bồn chưa ở chặng cuối (Asep 1 → còn phải qua bồn hoà chung)', /MESERR:NOT_FINAL/.test(nf), nf.slice(0, 140))
  // [18c] cửa "Xác nhận rót" ở mẻ / bồn dùng CÙNG luật với Sổ đóng gói: bồn chưa ở chặng cuối ⇒ chặn
  const dr0 = await api(`/wms/production/tanks/${AS1.id}/draw`, 'POST', { qty: 10 })
  check('[18c] xác nhận rót ở bồn chưa tới chặng cuối ⇒ 409 MES_NOT_FINAL (cùng luật với Sổ đóng gói)', dr0.s === 409 && code(dr0) === 'MES_NOT_FINAL', `${dr0.s} ${code(dr0)}`)

  // ── [9] HOÀ CHUNG ──
  const h1 = await move(AS1, ASM, 600.001)
  const ut2 = await api(`/wms/production/tanks/${AS1.id}/transfer-undo`, 'POST', { reason: 'QA-SUITE sau khi đã chuyển tiếp' })
  check('[18b3] dịch đã chuyển tiếp sang chặng sau ⇒ không huỷ lần chuyển trước được (409 MES_NOT_LAST) — chỉ gỡ bước cuối', ut2.s === 409 && code(ut2) === 'MES_NOT_LAST', `${ut2.s} ${code(ut2)}`)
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

  // ── [18] XÁC NHẬN RÓT · RÓT XONG · tình trạng "Xong" (2/12) ──
  const dw0 = await api(`/wms/production/tanks/${X1.id}/draw`, 'POST', { qty: 0 })
  const dw1 = await api(`/wms/production/tanks/${X1.id}/draw`, 'POST', { qty: 20, machine_code: 'rot-01' })
  const x1a = await restAll('tank_lot', `select=qty_remaining&tank_id=eq.${X1.id}&status=eq.ACTIVE`)
  const x1m = await restAll('tank_movement', `select=qty,packing_run_id,machine_code&tank_id=eq.${X1.id}&kind=eq.DRAW`)
  check('[18d] xác nhận rót ở bồn (không cần trang Sổ đóng gói): lượng 0 mà không "Rót xong" ⇒ 422; rót 20 ⇒ bồn còn 80, sổ bồn ghi dòng rút kèm máy',
    dw0.s === 422 && dw1.s === 200 && num(x1a[0]?.qty_remaining) === 80 && x1m.length === 1 && num(x1m[0].qty) === -20 && x1m[0].packing_run_id == null && x1m[0].machine_code === 'ROT-01',
    `${dw0.s} ${code(dw0)} / ${dw1.s} ${msg(dw1)} · còn ${x1a[0]?.qty_remaining} · ${JSON.stringify(x1m)}`)
  // 10/12 (rà Gemini MES-02): "Rót xong" giữ luật chặng cuối như lượt rót — trước đây lượng 0 + Rót xong xả trắng cả bồn ĐỆM.
  const dw2 = await api(`/wms/production/tanks/${ASM.id}/draw`, 'POST', { qty: 0, finish: true, reason: 'QA-SUITE' })
  const asmA = await restAll('tank_lot', `select=id&tank_id=eq.${ASM.id}&status=eq.ACTIVE`)
  const asmM = await restAll('tank_movement', `select=qty,reason&tank_id=eq.${ASM.id}&kind=eq.DISCARD`)
  check('[18e] Rót xong ở bồn chặng cuối: phần còn lại ghi xả bỏ (kèm chữ "Rót xong"), bồn về trống', dw2.s === 200 && asmA.length === 0 && asmM.some(m => /^Rót xong/.test(m.reason ?? '')),
    `${dw2.s} ${msg(dw2)} · lô ${asmA.length} · ${JSON.stringify(asmM)}`)
  const dw3 = await api(`/wms/production/tanks/${DE2.id}/draw`, 'POST', { qty: 0, finish: true, reason: 'QA-SUITE' })
  const de2a = await restAll('tank_lot', `select=qty_remaining&tank_id=eq.${DE2.id}&status=eq.ACTIVE`)
  check('[18e2] Rót xong ở bồn ĐỆM (chưa chặng cuối) ⇒ 409 NOT_FINAL, dịch còn nguyên', dw3.s === 409 && /NOT_FINAL/.test(code(dw3) + msg(dw3)) && de2a.reduce((a, l) => a + num(l.qty_remaining), 0) > 0,
    `${dw3.s} ${code(dw3)} ${msg(dw3)} · còn ${JSON.stringify(de2a)}`)
  const stg = (empty) => restRpc('mes_batch_stage', { p_status: 'OPEN', p_qa: 'RELEASED', p_lead: null, p_qa_ok: null, p_filled: true, p_consumed: true, p_gate: true, p_log_pending: false, p_no_norm: false, p_empty: empty })
  const stgP = await restRpc('mes_batch_stage', { p_status: 'OPEN', p_qa: 'RELEASED', p_lead: null, p_qa_ok: null, p_filled: true, p_consumed: true, p_gate: true, p_log_pending: true, p_no_norm: false, p_empty: true })
  const [stD, stR] = [await stg(true), await stg(false)]
  check('[18f] tình trạng mẻ: QA đạt + phiếu đóng + dịch ở mọi bồn về 0 ⇒ "done"; còn dịch ⇒ "released"; phiếu chưa đóng ⇒ vẫn "closing"', stD === 'done' && stR === 'released' && stgP === 'closing', `${stD} / ${stR} / ${stgP}`)

  // ── [11] TRUY XUẤT ──
  const gen = await api(`/wms/production/genealogy?kind=BATCH&value=${encodeURIComponent('ZQ50001QA65-TR3-D')}`)
  const gb = (gen.j?.data?.batches ?? []).find(x => x.id === B.id), gd = (gen.j?.data?.batches ?? []).find(x => x.id === D.id)
  const path = (gb?.tank_path ?? []).map(p => `${p.tank_code}${p.machine_code ? '(' + p.machine_code + ')' : ''}`)
  check('[11a] tra mã lô phiếu Dịch ⇒ ra CẢ mẻ (Base + Dịch)', gen.s === 200 && gb?.part === 'BASE' && gd?.part === 'DICH', `${gen.s} ${(gen.j?.data?.batches ?? []).map(x => x.part).join()}`)
  check('[11b] đường đi qua bồn của phiếu Base: 2 bồn trộn → đệm → Asep 1 (máy UHT) → hoà chung', ['QA65-TR1', 'QA65-TR2', 'QA65-DE1', 'QA65-AS1(UHT-01)', 'QA65-ASM'].every(x => path.includes(x)), path.join(' → '))

// ── [12] HUỶ ──
  const b3 = await api('/wms/production/batches', 'POST', NEW({ material_id: M_BTP, tank_ids: [TR1.id], planned_qty: 100, dich: DI({ tank_ids: [TR3.id], planned_qty: 50 }) }))
  const c1 = await stop(b3.j?.data?.id)
  const c2 = await stop(b3.j?.data?.dich_id)
  check('[12b] mở kèm rồi huỷ: huỷ mẻ BTP trước được, huỷ mẻ dịch sau', b3.s === 201 && c1.s === 200 && c2.s === 200, `${b3.s} ${msg(b3)} / ${c1.s} ${code(c1)} / ${c2.s}`)
  const tk3 = await api(`/wms/production/tanks?warehouse_id=${WC}`)
  check('[12c] mẻ huỷ nhả chỗ đã giữ ở các bồn', num((tk3.j?.data ?? []).find(t => t.id === TR1.id)?.reserved) === 0 && num((tk3.j?.data ?? []).find(t => t.id === TR3.id)?.reserved) === 0,
    `${(tk3.j?.data ?? []).find(t => t.id === TR1.id)?.reserved} / ${(tk3.j?.data ?? []).find(t => t.id === TR3.id)?.reserved}`)

  // ── [13] BỒN TÍNH LÍT · HẠN LƯU THEO MẺ ──
  const tKg = await api('/wms/production/tanks', 'POST', { warehouse_id: WC, code: 'QA65-KG', capacity: 10, unit: 'KG' })
  check('[13a] bồn nào cũng tính lít: khai bồn KG ⇒ từ chối; bồn đã khai đều là L', tKg.s >= 400 && tKg.s < 500 && TR1.unit === 'L' && X1.unit === 'L', `${tKg.s} ${TR1.unit}/${X1.unit}`)
  const NL = (o) => NEW({ cycle: 'Q6', material_id: M_L, tank_ids: [TX.id], ...o })
  const resTX = async () => num(((await api(`/wms/production/tanks?warehouse_id=${WC}`)).j?.data ?? []).find(t => t.id === TX.id)?.reserved)
  const lt0 = await api('/wms/production/batches', 'POST', NL({ planned_qty: 1000 }))
  check('[13b] mã tính KG chưa khai "1 KG = ? L" ⇒ 422, nói rõ khai ở đâu', lt0.s === 422 && code(lt0) === 'MES_RATIO' && /Mã hàng/.test(msg(lt0)), `${lt0.s} ${msg(lt0)}`)
  const lt1 = await api('/wms/production/batches', 'POST', NL({ planned_qty: 1300, liters_per_kg: 0.8 }))
  check('[13c] kiểm sức chứa theo LÍT: 1.300 KG × 0,8 = 1.040 L > bồn 1.000 L ⇒ chặn', lt1.s === 409 && code(lt1) === 'MES_OVER_CAPACITY', `${lt1.s} ${msg(lt1)}`)
  const lt2 = await api('/wms/production/batches', 'POST', NL({ planned_qty: 1000, liters_per_kg: 0.8, hold_hours: 5 }))
  const LB = lt2.j?.data
  check('[13d] nhập quy đổi + hạn lưu ngay lúc mở mẻ: mẻ giữ số của mình, bồn giữ chỗ 1.000 KG × 0,8 = 800 L', lt2.s === 201 && num(LB?.liters_per_kg) === 0.8 && LB?.hold_hours === 5 && await resTX() === 800,
    `${lt2.s} ${msg(lt2)} tỷ lệ ${LB?.liters_per_kg} · giữ ${await resTX()}`)
  const lt3 = await api(`/wms/production/batches/${LB.id}`, 'PATCH', { liters_per_kg: 0.9 })
  const res3 = await resTX()
  const lt4 = await api(`/wms/production/batches/${LB.id}`, 'PATCH', { liters_per_kg: 1.2 })
  check('[13e] sửa quy đổi trên mẻ (chưa nạp): chỗ giữ tính lại 900 L; quy đổi làm vượt bồn (1.200 L) ⇒ chặn', lt3.s === 200 && res3 === 900 && lt4.s === 409 && code(lt4) === 'MES_OVER_CAPACITY', `${lt3.s} ${res3} / ${lt4.s} ${code(lt4)}`)
  const lt5 = await api(`/wms/production/tanks/${TX.id}/fill`, 'POST', { batch_id: LB.id, qty: 900 })
  const lotL = (await restAll('tank_lot', `select=qty_remaining,filled_at,expires_at&batch_id=eq.${LB.id}&status=eq.ACTIVE`))[0]
  const holdH = lotL ? (Date.parse(lotL.expires_at) - Date.parse(lotL.filled_at)) / 3600000 : null
  check('[13f] nạp theo LÍT; hạn lưu = hạn của MẺ (5 giờ) tính từ lúc nạp', lt5.s === 200 && num(lotL?.qty_remaining) === 900 && holdH != null && Math.abs(holdH - 5) < 0.01, `${lt5.s} ${msg(lt5)} ${lotL?.qty_remaining} L · ${holdH} giờ`)
  const lt6 = await api(`/wms/production/batches/${LB.id}`, 'PATCH', { liters_per_kg: 0.7 })
  const lt6b = await api(`/wms/production/batches/${LB.id}`, 'PATCH', { hold_hours: 9 })
  check('[13g] đã nạp ⇒ không đổi quy đổi lít / hạn lưu của mẻ', lt6.s === 409 && code(lt6) === 'MES_FILLED' && lt6b.s === 409, `${lt6.s} ${code(lt6)} / ${lt6b.s} ${code(lt6b)}`)
  const mv1 = await api(`/wms/production/tanks/${TX.id}/transfer`, 'POST', { to_tank_id: X1.id, qty: 100 })
  const lotX = (await restAll('tank_lot', `select=expires_at&batch_id=eq.${LB.id}&tank_id=eq.${TX.id}&status=eq.ACTIVE`))[0]
  check('[13h] chuyển bồn không tính lại hạn lưu (mã khác đang ở bồn đích ⇒ chặn, hạn của lô giữ nguyên)', mv1.s === 409 && lotX?.expires_at === lotL?.expires_at, `${mv1.s} ${code(mv1)}`)
  const mm1 = await api(`/masterdata/materials/${M_L}`, 'PUT', { liters_per_kg: 0.95 })
  const mm2 = await api(`/masterdata/materials/${M_L}`, 'PUT', { liters_per_kg: 0 })
  const gg3 = await api(`/wms/production/btp-routes/${M_L}`)
  check('[13i] khai "1 KG = ? L" ở Mã hàng: lưu được, form mở mẻ đọc ra; số không hợp lệ ⇒ 400', mm1.s === 200 && mm2.s === 400 && num(gg3.j?.data?.liters_per_kg) === 0.95, `${mm1.s} ${msg(mm1)} / ${mm2.s} / ${gg3.j?.data?.liters_per_kg}`)

// ── [14] QUYỀN "KHAI MÃ DỊCH" (production.manage_dich) · CỬA GHI CỦA SẢN XUẤT · CỘT EXCEL · GẮN MẺ DỊCH RỜI VÀO MẺ BTP (30/11 b) ──
  {
  const dc1 = await api(`/wms/production/btp/${M_PLAIN}/dich-codes`, 'POST', { material_code: 'qa65pd1', name: 'QA65 dịch sữa', liters_per_kg: 0.9 })
  const PD1 = dc1.j?.data
  check('[14a] thêm mã dịch qua cửa Sản xuất: mã IN HOA, chép đơn vị của mã BTP cha, là mã bán thành phẩm, mã đầu tự là mặc định', okS(dc1) && PD1?.material_code === 'QA65PD1' && PD1?.dich_parent_id === M_PLAIN
    && PD1?.dich_default === true && PD1?.base_unit === 'KG' && PD1?.is_semi_finished === true && num(PD1?.liters_per_kg) === 0.9, `${dc1.s} ${msg(dc1)} ${JSON.stringify({ c: PD1?.material_code, d: PD1?.dich_default, u: PD1?.base_unit })}`)
  const dc2 = await api(`/wms/production/dich-codes/${PD1?.id}`, 'PUT', { name: 'QA65 dịch sữa (sửa)', liters_per_kg: 0.85 })
  const dc2b = await api(`/wms/production/btp/${M_PLAIN}/dich-codes`, 'POST', { material_code: 'QA65PD2', name: 'QA65 dịch sữa 2', liters_per_kg: 1 })
  const PD2 = dc2b.j?.data
  const dc2c = await api(`/wms/production/dich-codes/${PD2?.id}`, 'PUT', { dich_default: true })
  const kidsP = await restAll('Material', `select=material_code,material_description,liters_per_kg,dich_default&dich_parent_id=eq.${M_PLAIN}&order=material_code`)
  check('[14b] sửa tên + quy đổi của mã dịch; đặt mã dịch thứ hai làm mặc định ⇒ mã kia nhường', dc2.s === 200 && okS(dc2b) && dc2c.s === 200 && kidsP.length === 2 && kidsP[0].material_description === 'QA65 dịch sữa (sửa)'
    && num(kidsP[0].liters_per_kg) === 0.85 && kidsP[0].dich_default === false && kidsP[1].dich_default === true, `${dc2.s} ${msg(dc2)} / ${dc2b.s} / ${dc2c.s} ${JSON.stringify(kidsP)}`)
  // 30/11 e — user: "mã dịch mới là mã dùng mã của BTP và thêm ký tự .1, .2": không gửi mã ⇒ server tự đặt <mã BTP>.<số kế tiếp>
  const au1 = await api(`/wms/production/btp/${M_OLD}/dich-codes`, 'POST', { name: 'QA65 dịch tự đặt mã 1', liters_per_kg: 1 })
  const au2 = await api(`/wms/production/btp/${M_OLD}/dich-codes`, 'POST', { name: 'QA65 dịch tự đặt mã 2', liters_per_kg: 1 })
  check('[14b2] thêm mã dịch không gửi mã ⇒ tự đặt <mã BTP>.1 rồi .2, gắn đúng mã cha', okS(au1) && au1.j?.data?.material_code === 'QA65OLD.1' && au1.j?.data?.dich_parent_id === M_OLD && okS(au2) && au2.j?.data?.material_code === 'QA65OLD.2',
    `${au1.s} ${au1.j?.data?.material_code ?? msg(au1)} / ${au2.s} ${au2.j?.data?.material_code ?? msg(au2)}`)
  const dc3 = await api(`/wms/production/btp/${M_DICH}/dich-codes`, 'POST', { material_code: 'QA65PD9', name: 'QA65 dịch của dịch' })
  const dc4 = await api(`/wms/production/btp/${M_RM}/dich-codes`, 'POST', { material_code: 'QA65PD9', name: 'QA65 dịch của NVL' })
  const dc5 = await api(`/wms/production/dich-codes/${M_PLAIN}`, 'PUT', { name: 'QA65 không phải mã dịch' })
  const dc6 = await api(`/wms/production/btp/${PD1?.id}/mes`, 'PUT', { dich_required: true })
  const dc7 = await api(`/wms/production/btp/${M_PLAIN}/dich-codes`, 'POST', { material_code: 'QA65PD1', name: 'QA65 trùng mã', liters_per_kg: 1 })
  check('[14c] cửa Sản xuất giữ luật cha / con: mã dịch không có mã dịch con · NVL không nhận mã dịch · mã BTP không sửa qua cửa mã dịch · cờ yêu cầu không khai ở mã dịch · trùng mã ⇒ 409',
    dc3.s === 422 && dc4.s === 422 && dc5.s === 404 && dc6.s === 422 && dc7.s === 409 && (await restAll('Material', 'select=id&material_code=eq.QA65PD9')).length === 0, [dc3, dc4, dc5, dc6, dc7].map(r => `${r.s} ${code(r)}`).join(' | '))
  // 30/11 d — user: "Mã BTP bắt buộc phải khai quy đổi lít kg"
  const rq1 = await api('/masterdata/materials', 'POST', { material_code: 'QA65NR1', material_description: 'QA65 BTP thiếu quy đổi', base_unit: 'KG', is_semi_finished: true })
  const rq2 = await api('/masterdata/materials', 'POST', { material_code: 'QA65NR2', material_description: 'QA65 BTP tính lít', base_unit: 'L', is_semi_finished: true })
  const rq3 = await api(`/masterdata/materials/${M_RM}`, 'PUT', { is_semi_finished: true })
  const rq4 = await api(`/wms/production/btp/${M_PLAIN}/mes`, 'PUT', { liters_per_kg: null })
  const rq5 = await api(`/wms/production/btp/${M_PLAIN}/dich-codes`, 'POST', { material_code: 'QA65NR3', name: 'QA65 dịch thiếu quy đổi' })
  const rq6 = await api(`/masterdata/materials/${M_L}`, 'PUT', { notes: 'QA65 mã BTP cũ chưa có quy đổi vẫn sửa ô khác được' })
  check('[14c2] mã bán thành phẩm tính KG BẮT BUỘC có "1 KG = ? L": tạo mã BTP · bật cờ BTP · xoá trống quy đổi · thêm mã dịch mà thiếu ⇒ 400, không ghi; mã tính lít không cần',
    rq1.s === 400 && okS(rq2) && rq3.s === 400 && rq4.s === 400 && rq5.s === 400 && rq6.s === 200 && (await restAll('Material', 'select=id&material_code=in.(QA65NR1,QA65NR3)')).length === 0
    && (await restAll('Material', `select=is_semi_finished&id=eq.${M_RM}`))[0]?.is_semi_finished === false, [rq1, rq2, rq3, rq4, rq5, rq6].map(r => r.s).join('/') + ' ' + msg(rq1).slice(0, 60))
  const ms1 = await api(`/wms/production/btp/${M_PLAIN}/mes`, 'PUT', { liters_per_kg: 0.9, dich_required: true })
  const ms2 = await api(`/wms/production/btp/${M_PLAIN}/mes`, 'PUT', { liters_per_kg: 0 })
  const rowP = (await restAll('Material', `select=liters_per_kg,dich_required&id=eq.${M_PLAIN}`))[0]
  check('[14d] khai "1 KG = ? L" + "mã yêu cầu mẻ dịch" của mã BTP qua cửa Sản xuất; số không hợp lệ ⇒ 400, không ghi', ms1.s === 200 && ms2.s === 400 && num(rowP?.liters_per_kg) === 0.9 && rowP?.dich_required === true, `${ms1.s} ${msg(ms1)} / ${ms2.s} ${JSON.stringify(rowP)}`)

  // chức danh có ĐỦ quyền Mã hàng + Cài đặt MES nhưng KHÔNG có "Khai mã dịch" (vd Quản lý kho) ⇒ 4 trường MES bị chặn ở mọi cửa, việc khác vẫn làm được
  let bcrypt = null
  try { bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m) } catch { /* chưa npm i backend */ }
  const xlsxOf = (rows) => { const ws = XLSX.utils.aoa_to_sheet(rows), wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1'); return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) }
  const upload = async (tk, rows, preflight = false) => {
    const fd = new FormData(); fd.append('file', new Blob([xlsxOf(rows)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'qa65.xlsx')
    const r = await fetch(`${BASE}/api/masterdata/materials/upload${preflight ? '?preflight=1' : ''}`, { method: 'POST', headers: { Authorization: `Bearer ${tk}` }, body: fd })
    let j = null; try { j = JSON.parse(await r.text()) } catch { /* không JSON */ }
    return { s: r.status, j }
  }
  const XH = ['Mã hàng', '1 KG = ? L', 'Mã dịch của mã BTP', 'Mã dịch mặc định (1/0)', 'Yêu cầu mẻ dịch (1/0)']
  if (!bcrypt) console.log('  ⏭  [14e–14f] không load được bcrypt của backend — bỏ qua phần chức danh')
  else {
    const pw = 'Qa' + randomUUID().slice(0, 10) + '!'   // dùng một lần, không in
    await restWrite('JobTitle', 'POST', '', [{ id: JT_NODICH, name: 'QA65 quản lý không khai mã dịch', updated_at: ts(),
      module_permissions: { materials: ['view', 'create', 'edit', 'import'], production: ['view', 'configure', 'open_batch', 'manage_recipe'] } }])
    const eid = randomUUID()
    await restWrite('Employee', 'POST', '', [{ id: eid, employee_code: 'QA65R1', name: 'QA65 vai 1', email: 'qa65role1@test.local', password: await bcrypt.hash(pw, 10), is_active: true,
      job_title_id: JT_NODICH, warehouse_id: WC, warehouse_scope: 'ASSIGNED', updated_at: ts() }])
    await restWrite('UserWarehouseAccess', 'POST', '', [{ id: randomUUID(), employee_id: eid, warehouse_id: WC }])
    const lg = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'qa65role1@test.local', password: pw }) })
    const tk = (await lg.json().catch(() => null))?.data?.token ?? null
    const as = async (path, method, body) => { const r = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { s: r.status, j: await r.json().catch(() => null) } }
    const p1 = await as(`/masterdata/materials/${M_PLAIN}`, 'PUT', { liters_per_kg: 0.5 })
    const p2 = await as(`/masterdata/materials/${M_PLAIN}`, 'PUT', { dich_required: false })
    const p3 = await as('/masterdata/materials', 'POST', { material_code: 'QA65PD8', material_description: 'QA65 dịch lậu', base_unit: 'KG', is_semi_finished: true, dich_parent_id: M_PLAIN })
    const p4 = await as(`/wms/production/btp/${M_PLAIN}/dich-codes`, 'POST', { material_code: 'QA65PD8', name: 'QA65 dịch lậu' })
    const p5 = await as(`/wms/production/btp/${M_PLAIN}/mes`, 'PUT', { liters_per_kg: 0.5 })
    const p6 = await as(`/wms/production/dich-codes/${PD1?.id}`, 'PUT', { dich_default: true })
    const p7 = await as(`/masterdata/materials/${M_PLAIN}`, 'PUT', { notes: 'QA65 sửa ghi chú' })
    const rowP2 = (await restAll('Material', `select=liters_per_kg,dich_required,notes&id=eq.${M_PLAIN}`))[0]
    check('[14e] chức danh có quyền Mã hàng + Cài đặt MES nhưng KHÔNG có "Khai mã dịch": 6 cửa ghi quy đổi lít / mã dịch / cờ yêu cầu đều 403, không ghi gì; sửa ô khác của mã vẫn được',
      !!tk && [p1, p2, p3, p4, p5, p6].every(r => r.s === 403) && p7.s === 200 && num(rowP2?.liters_per_kg) === 0.9 && rowP2?.dich_required === true && rowP2?.notes === 'QA65 sửa ghi chú'
      && (await restAll('Material', 'select=id&material_code=eq.QA65PD8')).length === 0, `tk=${!!tk} ${[p1, p2, p3, p4, p5, p6, p7].map(r => r.s).join('/')} ${JSON.stringify(rowP2)}`)
    const u1 = await upload(tk, [XH, ['QA65PLAIN', 0.5, '', '', '']])
    const u1b = await upload(tk, [['Mã hàng', 'Ghi chú'], ['QA65PLAIN', 'QA65 ghi chú qua Excel']])
    const rowP3 = (await restAll('Material', `select=liters_per_kg,notes&id=eq.${M_PLAIN}`))[0]
    check('[14f] Excel Mã hàng: chức danh thiếu quyền nạp file có cột quy đổi lít ⇒ cả file không ghi, báo đúng quyền; file không có cột MES vẫn nạp được', u1.s === 200 && u1.j?.data?.updated === 0
      && (u1.j?.data?.errors ?? []).some(e => /Khai mã dịch/.test(e)) && u1b.s === 200 && u1b.j?.data?.updated === 1 && num(rowP3?.liters_per_kg) === 0.9 && rowP3?.notes === 'QA65 ghi chú qua Excel',
      `${u1.s} ${JSON.stringify(u1.j?.data ?? u1.j?.error).slice(0, 160)} / ${u1b.s} ${JSON.stringify(u1b.j?.data ?? u1b.j?.error).slice(0, 100)}`)
  }
  // Excel bằng tài khoản có quyền: quy đổi lít · gán mã BTP cha bằng MÃ · đặt mặc định · cờ yêu cầu — ô trống giữ giá trị cũ
  await restWrite('Material', 'POST', null, [{ id: 'QA65_XD', material_code: 'QA65XD', material_description: 'QA65 dịch gán qua Excel', short_name: 'QA65 dịch gán qua Excel', base_unit: 'KG', is_semi_finished: true, updated_at: ts() }])
  const u2 = await upload(authToken(), [XH, ['QA65PLAIN', 0.8, '', '', 0], ['QA65XD', 1.1, 'QA65PLAIN', 1, ''], ['QA65PD1', '', '', '', '']])
  const kidsX = await restAll('Material', `select=material_code,liters_per_kg,dich_default&dich_parent_id=eq.${M_PLAIN}&order=material_code`)
  const rowP4 = (await restAll('Material', `select=liters_per_kg,dich_required&id=eq.${M_PLAIN}`))[0]
  check('[14g] Excel Mã hàng (có quyền): quy đổi lít + cờ yêu cầu của mã BTP; mã có sẵn thành mã dịch của mã BTP khai bằng MÃ và là mặc định (mã đang mặc định nhường); ô trống giữ giá trị cũ',
    u2.s === 200 && !(u2.j?.data?.errors ?? []).length && num(rowP4?.liters_per_kg) === 0.8 && rowP4?.dich_required === false && kidsX.map(k => k.material_code).join() === 'QA65PD1,QA65PD2,QA65XD'
    && kidsX.filter(k => k.dich_default).map(k => k.material_code).join() === 'QA65XD' && num(kidsX[0].liters_per_kg) === 0.85 && num(kidsX[2].liters_per_kg) === 1.1,
    `${u2.s} ${JSON.stringify(u2.j?.data ?? u2.j?.error).slice(0, 200)} ${JSON.stringify(kidsX)} ${JSON.stringify(rowP4)}`)
  const u3 = await upload(authToken(), [XH, ['QA65PLAIN', 0.7, '', '', ''], ['QA65OLD', '', 'QA65RM', '', ''], ['QA65PD2', 500, '', '', ''], ['QA65LIT', '', 'QA65XD', '', '']])
  const rowP5 = (await restAll('Material', `select=liters_per_kg&id=eq.${M_PLAIN}`))[0]
  const er3 = (u3.j?.data?.errors ?? []).join(' | ')
  check('[14h] Excel có dòng sai (mã cha là NVL · mã cha là mã dịch · quy đổi 500) ⇒ nêu từng dòng, CẢ FILE không ghi (dòng đúng cũng không)', u3.s === 200 && u3.j?.data?.updated === 0 && /QA65OLD/.test(er3) && /QA65PD2/.test(er3)
    && /QA65LIT/.test(er3) && num(rowP5?.liters_per_kg) === 0.8, `${u3.s} ${er3.slice(0, 260)} ${rowP5?.liters_per_kg}`)

  // gắn mẻ dịch đang đứng riêng vào mẻ BTP — cùng luật với lúc mở kèm
  const [LK1, LK2, LK3, LK4] = [await TANK('QA65-LK1', 'TRON'), await TANK('QA65-LK2', 'TRON'), await TANK('QA65-LK3', 'TRON'), await TANK('QA65-LK4', 'TRON')]
  const lb = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q9', material_id: M_BTP, tank_ids: [LK1.id], planned_qty: 100 }))
  const ld = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q9', part: 'DICH', material_id: M_DICH, tank_ids: [LK2.id], planned_qty: 50 }))
  const ld2 = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q9', part: 'DICH', material_id: M_DICH2, tank_ids: [LK3.id], planned_qty: 50 }))
  const lp = await api('/wms/production/batches', 'POST', NEW({ cycle: 'Q9', material_id: M_PLAIN, tank_ids: [LK4.id], planned_qty: 100, dich_required: false }))
  const LB2 = lb.j?.data, LD = ld.j?.data, LD2 = ld2.j?.data, LP = lp.j?.data
  // 30/11 c — mã YÊU CẦU mẻ dịch mà mẻ BTP chưa có mẻ dịch ⇒ CHẶN NẠP BỒN (trước: chỉ nhắc). Gỡ chặn: gắn / mở mẻ dịch, hoặc QA tắt yêu cầu.
  const blockers = async (id) => ((await restRpc('mes_batch_gate', { p_batch_id: id }))?.fill_blockers ?? [])
  const fl0 = await api(`/wms/production/tanks/${LK1.id}/fill`, 'POST', { batch_id: LB2.id, qty: 10 })
  const g0 = await blockers(LB2.id)
  const offR = await api(`/wms/production/batches/${LB2.id}/dich-required`, 'POST', { required: false }); const g0off = await blockers(LB2.id)
  await api(`/wms/production/batches/${LB2.id}/dich-required`, 'POST', { required: true })
  const gP = await blockers(LP.id), gD = await blockers(LD.id)
  check('[14i0] mã yêu cầu mẻ dịch, mẻ BTP chưa có mẻ dịch ⇒ nạp bồn 409 MES_NOT_READY nêu rõ lý do, không ghi sổ bồn; QA tắt yêu cầu ⇒ hết chặn; mẻ của mã không yêu cầu / mẻ dịch không bị chặn',
    fl0.s === 409 && code(fl0) === 'MES_NOT_READY' && /mẻ dịch/.test(msg(fl0)) && g0.some(x => /mẻ dịch/.test(x)) && offR.s === 200 && !g0off.some(x => /mẻ dịch/.test(x))
    && !gP.some(x => /mẻ dịch/.test(x)) && !gD.some(x => /mẻ dịch/.test(x)) && (await restAll('tank_movement', `select=id&batch_id=eq.${LB2.id}`)).length === 0,
    `${fl0.s} ${code(fl0)} ${msg(fl0).slice(0, 90)} · tắt=${g0off.length} · mã thường=${gP.length} · mẻ dịch=${gD.length}`)
  const cand = await api(`/wms/production/batches/dich-parents?warehouse_id=${WC}&material_id=${M_DICH}`)
  const ln1 = await api(`/wms/production/batches/${LD.id}/dich-parent`, 'POST', { parent_batch_id: LB2?.id })
  const dLB = await api(`/wms/production/batches/${LB2?.id}`)
  const g1b = await blockers(LB2.id)
  check('[14i] gắn mẻ dịch rời vào mẻ BTP sau khi mở: mẻ BTP hiện trong danh sách chọn; gắn xong trang mẻ BTP thấy mẻ dịch và HẾT bị chặn nạp bồn', [lb, ld, ld2, lp].every(r => r.s === 201) && LD?.parent_batch_id == null
    && (cand.j?.data ?? []).some(c => c.id === LB2?.id) && ln1.s === 200 && ln1.j?.data?.parent_code === LB2?.batch_code && (dLB.j?.data?.siblings ?? []).some(s => s.id === LD?.id) && !g1b.some(x => /mẻ dịch/.test(x)),
    `${[lb, ld, ld2, lp].map(r => `${r.s} ${msg(r)}`).join(' / ')} · ${ln1.s} ${msg(ln1)}`)
  const ln2 = await api(`/wms/production/batches/${LD2.id}/dich-parent`, 'POST', { parent_batch_id: LB2?.id })
  const ln3 = await api(`/wms/production/batches/${LB2.id}/dich-parent`, 'POST', { parent_batch_id: LP?.id })
  const ln4 = await api(`/wms/production/batches/${LD2.id}/dich-parent`, 'POST', { parent_batch_id: LP?.id })
  const ln5 = await api(`/wms/production/batches/${LD2.id}/dich-parent`, 'POST', { parent_batch_id: LD?.id })
  check('[14j] mẻ BTP đã có mẻ dịch vẫn gắn thêm được mẻ dịch thứ hai (30/11 c); gắn sai bị chặn: mẻ BTP không phải mẻ dịch ⇒ 422 · mã dịch không thuộc mã BTP của mẻ ⇒ 422 · gắn vào một mẻ dịch ⇒ 404', ln2.s === 200
    && ln3.s === 422 && code(ln3) === 'MES_KIND' && ln4.s === 422 && code(ln4) === 'MES_DICH' && ln5.s === 404, [ln2, ln3, ln4, ln5].map(r => `${r.s} ${code(r)}`).join(' | '))
  const un1 = await api(`/wms/production/batches/${LD.id}/dich-parent`, 'POST', { parent_batch_id: null })
  const ln6 = await api(`/wms/production/batches/${LD2.id}/dich-parent`, 'POST', { parent_batch_id: null })
  const g2b = await blockers(LB2.id)
  const linkRows = await restAll('production_batch', `select=id,parent_batch_id&id=in.(${LD?.id},${LD2?.id})`)
  check('[14k] gỡ hết mẻ dịch ra đứng riêng ⇒ mẻ BTP lại bị chặn nạp bồn', un1.s === 200 && ln6.s === 200 && linkRows.every(r => r.parent_batch_id === null) && linkRows.length === 2
    && g2b.some(x => /mẻ dịch/.test(x)), `${un1.s} ${msg(un1)} / ${ln6.s} ${msg(ln6)}`)
  for (const x of [LB2, LD, LD2, LP]) if (x?.id) await stop(x.id)

  // ── [17] THÁNG SX (1/12 — user: "mỗi tháng sẽ reset về chu kỳ cũ" · "tháng dương lịch ngày SX, có thể tự gõ" · "chấp nhận mã lô trùng giữa các
  //    tháng, không thêm tháng vào mã lô"): chu kỳ · số mẻ · mã lô chỉ duy nhất TRONG một tháng SX ──
  const [PM1, PM2] = [await TANK('QA65-PM1', 'TRON'), await TANK('QA65-PM2', 'TRON')]
  const MON = (o) => NEW({ cycle: 'Q7', material_id: M_PLAIN, tank_ids: [PM1.id], planned_qty: 100, dich_required: false, ...o })
  const thisP = todayVN.slice(0, 7)
  const [py, pm] = thisP.split('-').map(Number)
  const nextDay = pm === 12 ? `${py + 1}-01-05` : `${py}-${String(pm + 1).padStart(2, '0')}-05`
  const nextP = nextDay.slice(0, 7)
  const NX = (p) => api(`/wms/production/batches/next-code?warehouse_id=${WC}&cycle=Q7&tank_id=${PM1.id}&prod_period=${p}`)
  const pa = await api('/wms/production/batches', 'POST', MON({}))
  const pa2 = await api('/wms/production/batches', 'POST', MON({ tank_ids: [PM2.id] }))
  const PA = pa.j?.data, PA2 = pa2.j?.data
  const nx0 = await NX(thisP), nx1 = await NX(nextP)
  check('[17a] mẻ mới mang tháng SX = tháng của ngày sản xuất; số mẻ kế tiếp tính TRONG tháng: tháng này đã có 2 mẻ ⇒ 3, tháng sau cùng chu kỳ ⇒ về 1',
    pa.s === 201 && pa2.s === 201 && PA?.prod_period === thisP && PA?.batch_no === 1 && PA2?.batch_no === 2 && nx0.j?.data?.next_no === 3 && nx1.j?.data?.next_no === 1,
    `${pa.s} ${msg(pa)} / ${pa2.s} ${msg(pa2)} · tháng ${PA?.prod_period} · kế ${nx0.j?.data?.next_no} / ${nx1.j?.data?.next_no}`)
  const pb = await api('/wms/production/batches', 'POST', MON({ prod_date: nextDay }))
  const PB = pb.j?.data
  check('[17b] tháng sau dùng lại chu kỳ cũ: số mẻ về 1, mã lô TRÙNG mã lô tháng trước (mã lô không mang tháng)',
    pb.s === 201 && PB?.prod_period === nextP && PB?.batch_no === 1 && !!PA?.batch_code && PB?.batch_code === PA?.batch_code, `${pb.s} ${msg(pb)} · ${PB?.batch_code} ↔ ${PA?.batch_code}`)
  const pc = await api('/wms/production/batches', 'POST', MON({ prod_date: nextDay, batch_no: 1 }))
  const pc2 = await api('/wms/production/batches', 'POST', MON({ prod_date: nextDay, batch_no: 1, tank_ids: [PM2.id] }))
  check('[17c] trong CÙNG tháng SX: trùng mã lô ⇒ chặn; cùng chu kỳ + số mẻ khác bồn ⇒ 409 BATCH_NO_DUP nêu tháng', pc.s === 409 && pc2.s === 409 && code(pc2) === 'BATCH_NO_DUP' && /Tháng \d\d\/\d{4}/.test(msg(pc2)),
    `${pc.s} ${code(pc)} / ${pc2.s} ${code(pc2)} ${msg(pc2)}`)
  const pd = await api('/wms/production/batches', 'POST', MON({ prod_date: nextDay, prod_period: thisP, tank_ids: [PM2.id] }))
  const PD = pd.j?.data
  const pe = await api('/wms/production/batches', 'POST', MON({ prod_period: '2026-13' }))
  check('[17d] tự chọn tháng SX khác tháng của ngày sản xuất ⇒ số mẻ đếm theo tháng ĐÃ CHỌN (3); tháng sai dạng ⇒ từ chối',
    pd.s === 201 && PD?.prod_period === thisP && PD?.batch_no === 3 && pe.s >= 400 && pe.s < 500, `${pd.s} ${msg(pd)} · tháng ${PD?.prod_period} số ${PD?.batch_no} · sai dạng ${pe.s}`)
  const up1 = await api(`/wms/production/batches/${PB?.id}`, 'PATCH', { prod_period: thisP })
  const up2 = await api(`/wms/production/batches/${PD?.id}`, 'PATCH', { prod_period: nextP })
  check('[17e] sửa tháng SX: sang tháng đã có mã lô đó ⇒ 409 MES_CODE_USED, không ghi; sang tháng trống ⇒ được, mã lô giữ nguyên nên tem không phải in lại',
    up1.s === 409 && code(up1) === 'MES_CODE_USED' && up2.s === 200 && up2.j?.data?.prod_period === nextP && up2.j?.data?.batch_code === PD?.batch_code && up2.j?.data?.relabel === false
    && (await restAll('production_batch', `select=prod_period&id=eq.${PB?.id}`))[0]?.prod_period === nextP,
    `${up1.s} ${code(up1)} ${msg(up1)} / ${up2.s} ${msg(up2)}`)
  const cl = await api(`/wms/production/cycles?warehouse_id=${WC}&search=Q7`)
  const q7 = (cl.j?.data ?? []).filter(x => x.cycle === 'Q7')
  const crN = await api(`/wms/production/cycles/report?warehouse_id=${WC}&cycle=Q7&prod_period=${nextP}`)
  const crT = await api(`/wms/production/cycles/report?warehouse_id=${WC}&cycle=Q7&prod_period=${thisP}`)
  const cr0 = await api(`/wms/production/cycles/report?warehouse_id=${WC}&cycle=Q7`)
  const ids = (r) => (r.j?.data?.batches ?? []).map(b => b.id).sort().join()
  check('[17f] báo cáo theo chu kỳ tách theo tháng SX: danh sách có một dòng / (tháng, chu kỳ); báo cáo của tháng nào chỉ gồm mẻ tháng đó; không gửi tháng ⇒ tháng mới nhất',
    q7.length === 2 && q7.find(x => x.prod_period === thisP)?.batches === 2 && q7.find(x => x.prod_period === nextP)?.batches === 2
    && ids(crN) === [PB?.id, PD?.id].sort().join() && ids(crT) === [PA?.id, PA2?.id].sort().join() && cr0.j?.data?.prod_period === nextP,
    `${q7.map(x => `${x.prod_period}:${x.batches}`).join(' ')} · ${crN.s}/${crT.s}/${cr0.s} · mặc định ${cr0.j?.data?.prod_period}`)
  const pg = await api(`/wms/production/batches?warehouse_id=${WC}&search=${PA?.batch_code}`)
  check('[17g] danh sách mẻ trả tháng SX của từng dòng (hai mẻ cùng mã lô phân biệt bằng tháng)',
    new Set((pg.j?.data?.rows ?? pg.j?.data ?? []).filter(r => r.batch_code === PA?.batch_code).map(r => r.prod_period)).size === 2, `${pg.s} ${msg(pg)}`)
  for (const x of [PA, PA2, PB, PD]) if (x?.id) await stop(x.id)
  }

} catch (e) {
  check('chạy kịch bản', false, String(e?.stack ?? e).slice(0, 500))
} finally {
  await cleanup()
  const left = (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`)).length + (await restAll('production_route', 'select=id&name=like.QA65*')).length
    + (await restAll('production_tank_type', 'select=code&code=like.QA65*')).length
  check('dọn sạch fixture QA65', left === 0, `${left} dòng sót`)
}
finish(PACK)
