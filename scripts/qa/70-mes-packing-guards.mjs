// GÓI 70 — CHỐT SỔ BỒN / SỔ ĐÓNG GÓI (rà Gemini nhóm 6, 14/12 — docs/plans/gemini-test-2026-12-14/g6.md):
// [1] G6-01: sửa giảm lượng rút của trang đã đóng KHÔNG trả dịch về bồn đã ngừng sử dụng
// [2] MES-05: mở dòng sổ đóng gói đua với đóng trang ⇒ số chốt trang (pallet / thùng) khớp dòng thật, không dòng nào lọt vào trang đã đóng
// [3] MES-07: phần "Nạp bồn" của báo cáo NVL ghi ĐVT của sổ bồn (L) cạnh số lít, ĐVT kế hoạch mẻ ở cột riêng
// [4] MES-03 (user 15/12 "làm theo bạn"): mẻ nạp nhiều bồn ⇒ kết luận QA của mẻ = kết luận xấu nhất trong các bồn còn dịch
// [5] 22/12: sửa giảm lượng rút SAU "Rót xong" ⇒ phần trả lại cộng vào xả bỏ, bồn đã trống không được đổ lại dịch
// Kho / mã / bồn dựng riêng (tiền tố QA70), dọn 0 sót.
import { login, api, check, finish, restAll, restWrite, blankRecipe } from './lib.mjs'

console.log('── GÓI 70 · CHỐT SỔ BỒN / SỔ ĐÓNG GÓI ──')
const todayVN = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const ddmmyy = todayVN.slice(8, 10) + todayVN.slice(5, 7) + todayVN.slice(2, 4)
const iso = (h, m = 0) => new Date(`${todayVN}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+07:00`).toISOString()
const ts = () => new Date().toISOString()
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function cleanup(WP, WC, MAT) {
  await restWrite('packing_logs', 'DELETE', `warehouse_id=eq.${WP}`).catch(() => {})
  await restWrite('packing_runs', 'DELETE', `warehouse_id=eq.${WP}`).catch(() => {})
  if (WC) {
    const bIds = (await restAll('production_batch', `select=id&warehouse_id=eq.${WC}`).catch(() => [])).map(b => b.id)
    const tIds = (await restAll('production_tank', `select=id&warehouse_id=eq.${WC}`).catch(() => [])).map(t => t.id)
    if (bIds.length) {
      for (const t of ['tank_movement', 'tank_lot', 'production_batch_tank']) await restWrite(t, 'DELETE', `batch_id=in.(${bIds.join(',')})`).catch(() => {})
      await restWrite('production_batch', 'DELETE', `id=in.(${bIds.join(',')})`).catch(() => {})
    }
    if (tIds.length) await restWrite('production_tank', 'DELETE', `id=in.(${tIds.join(',')})`).catch(() => {})
  }
  if (MAT) await restWrite('production_recipe', 'DELETE', `material_id=eq.${MAT}`).catch(() => {})
  if (MAT) await restWrite('Material', 'DELETE', `id=eq.${MAT}`).catch(() => {})
  await restWrite('Warehouse', 'DELETE', `id=in.(${[WC, WP].filter(Boolean).join(',')})`).catch(() => {})
}
async function mkSite(tag, matUnit, extra = {}) {
  const WP = `QA70_${tag}_P`, WC = `QA70_${tag}_CB`, MAT = `QA70_${tag}_BTP`
  await cleanup(WP, WC, MAT)
  await restWrite('Warehouse', 'POST', null, { id: WP, code: `QA70${tag}P`, name: `QA70 ${tag} Parent`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', nmsx_code: 'G', updated_at: ts() })
  await restWrite('Warehouse', 'POST', null, { id: WC, code: `QA70${tag}CB`, name: `QA70 ${tag} CB`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: WP, updated_at: ts() })
  await restWrite('Material', 'POST', null, { id: MAT, material_code: `QA70${tag}BTP`, material_description: `QA70 BTP ${tag}`, short_name: `QA70 BTP ${tag}`,
    base_unit: matUnit, is_semi_finished: true, tank_hold_hours: 48, updated_at: ts(), ...extra })
  await blankRecipe(MAT)
  return { WP, WC, MAT }
}

await login()

// ── [1] G6-01 ──
{
  const site = await mkSite('G1', 'L')
  try {
    const rT = await api('/wms/production/tanks', 'POST', { warehouse_id: site.WC, code: 'QA70-T8', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
    const T = rT.j?.data
    const rB = await api('/wms/production/batches', 'POST', { warehouse_id: site.WC, material_id: site.MAT, tank_id: T?.id, prod_date: todayVN, cycle: 'G8', shift: 'Ca 1', planned_qty: 200 })
    const rF = await api(`/wms/production/tanks/${T?.id}/fill`, 'POST', { batch_id: rB.j?.data?.id, qty: 200 })
    const rQ = await api(`/wms/production/tanks/${T?.id}/qa`, 'POST', { qa_status: 'RELEASED' })
    const rOpen = await api('/wms/packing-runs', 'POST', { warehouse_id: site.WP, material_code: 'QA70FG1', machine_code: 'M8', run_date: todayVN, start_at: iso(7, 0), shift: 'Ca 1', cycle: 'G8', tank_id: T?.id })
    const run = rOpen.j?.data
    const rClose = await api(`/wms/packing-runs/${run?.id}/close`, 'POST', { end_at: iso(8, 0), tank_qty: 200 })
    const rDeact = await api(`/wms/production/tanks/${T?.id}`, 'PATCH', { is_active: false })
    check('[1] Dựng: bồn + mẻ + nạp 200 L + QA đạt + trang rút hết + ngừng bồn',
      [rT.s, rB.s].every(s => s === 201) && [rF.s, rQ.s, rOpen.s, rClose.s, rDeact.s].every(s => s === 200), `T=${rT.s} B=${rB.s} F=${rF.s} Q=${rQ.s} open=${rOpen.s} close=${rClose.s} off=${rDeact.s}`)
    const r = await api(`/wms/packing-runs/${run?.id}/tank-draw`, 'POST', { tank_qty: 100, reason: 'QA70 trả về bồn đã ngừng' })
    const lots = await restAll('tank_lot', `select=qty_remaining&tank_id=eq.${T?.id}&status=eq.ACTIVE`)
    const live = lots.reduce((s, l) => s + Number(l.qty_remaining ?? 0), 0)
    check('[1a] Sửa giảm lượng rút (200 → 100) về bồn đã ngừng ⇒ 409, bồn không có dịch sống (cũ: 200, 100 L nằm trong bồn bị ẩn)',
      r.s === 409 && live === 0, `http=${r.s} ${r.j?.error?.code ?? ''} dịch sống=${live}`)
  } finally { await cleanup(site.WP, site.WC, site.MAT) }
}

// ── [2] MES-05 ──
{
  const WH = 'QA70_M5_WH', MAT = 'QA70M5'
  const tem = (round, i) => `${ddmmyy}_${MAT}_55_M9_${String(round * 100 + i).padStart(3, '0')}_B`
  await cleanup(WH)
  try {
    const bad = []
    let rounds = 0
    for (const [idx, delayMs] of [0, 15, 35, 60].entries()) {
      const rOpen = await api('/wms/packing-runs', 'POST', { warehouse_id: WH, material_code: MAT, machine_code: 'M9', run_date: todayVN, start_at: iso(7, 0), shift: 'Ca 1', cycle: '55' })
      const run = rOpen.j?.data
      if (rOpen.s !== 200 || !run?.id) { bad.push(`vòng ${idx + 1}: mở trang ${rOpen.s}`); continue }
      const opens = Array.from({ length: 12 }, (_, i) => api('/wms/packing-logs/open', 'POST', { qr_code: tem(idx + 1, i + 1), run_id: run.id, complete: true, qty_cartons: 100 }))
      const closer = (async () => { if (delayMs) await sleep(delayMs); return api(`/wms/packing-runs/${run.id}/close`, 'POST', { end_at: iso(8, 0) }) })()
      const res = await Promise.all([...opens, closer])
      const [row] = await restAll('packing_runs', `select=status,pallet_count,qty_total&id=eq.${run.id}`)
      const logs = await restAll('packing_logs', `select=qty_cartons&run_id=eq.${run.id}&status=neq.CANCELLED`)
      const qty = logs.reduce((s, l) => s + Number(l.qty_cartons ?? 0), 0)
      rounds++
      if (row?.status !== 'CLOSED' || logs.length !== Number(row.pallet_count) || qty !== Number(row.qty_total) || res.some(r => r.s >= 500))
        bad.push(`vòng ${idx + 1}: trang ${row?.status} chốt ${row?.pallet_count} pallet / ${row?.qty_total} — thật ${logs.length} / ${qty}; ${res.filter(r => r.s >= 500).length} lỗi 5xx`)
    }
    check('[2a] 12 lượt mở dòng đua với đóng trang (4 vòng) ⇒ số chốt trang khớp dòng thật, không 5xx (cũ: trang chốt 0 pallet, 3 pallet lọt vào sau)',
      rounds === 4 && bad.length === 0, bad.join(' · ') || `${rounds} vòng khớp`)
  } finally { await cleanup(WH) }
}

// ── [3] MES-07 ──
{
  const site = await mkSite('M7', 'KG', { liters_per_kg: 1.5 })
  try {
    const rT = await api('/wms/production/tanks', 'POST', { warehouse_id: site.WC, code: 'QA70-T7', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
    const T = rT.j?.data
    const rB = await api('/wms/production/batches', 'POST', { warehouse_id: site.WC, material_id: site.MAT, tank_id: T?.id, prod_date: todayVN, cycle: 'G7', shift: 'Ca 1', planned_qty: 200 })
    const B = rB.j?.data
    const rF = await api(`/wms/production/tanks/${T?.id}/fill`, 'POST', { batch_id: B?.id, qty: 300 })
    const rExp = await api(`/wms/production/consumption-raw/export?warehouse_id=${site.WC}&cycle=G7&part=fill`)
    const row = (rExp.j?.data?.rows ?? []).find(r => r.batch_id === B?.id)
    check('[3a] "Nạp bồn": 300 ghi ĐVT L (sổ bồn), kế hoạch mẻ ghi ĐVT KG ở cột riêng (cũ: 300 ghi KG)',
      rF.s === 200 && Number(row?.qty) === 300 && row?.unit === 'L' && row?.btp_unit === 'KG', `nạp=${rF.s} qty=${row?.qty} unit=${row?.unit} btp_unit=${row?.btp_unit}`)
  } finally { await cleanup(site.WP, site.WC, site.MAT) }
}

// ── [4] MES-03 ──
{
  const site = await mkSite('M3', 'L')
  try {
    const rT1 = await api('/wms/production/tanks', 'POST', { warehouse_id: site.WC, code: 'QA70-T31', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
    const rT2 = await api('/wms/production/tanks', 'POST', { warehouse_id: site.WC, code: 'QA70-T32', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
    const T1 = rT1.j?.data, T2 = rT2.j?.data
    const rB = await api('/wms/production/batches', 'POST', { warehouse_id: site.WC, material_id: site.MAT, tank_ids: [T1?.id, T2?.id], prod_date: todayVN, cycle: 'G3', shift: 'Ca 1', planned_qty: 400 })
    const B = rB.j?.data
    const f1 = await api(`/wms/production/tanks/${T1?.id}/fill`, 'POST', { batch_id: B?.id, qty: 200 })
    const f2 = await api(`/wms/production/tanks/${T2?.id}/fill`, 'POST', { batch_id: B?.id, qty: 200, again: true })
    const q2 = await api(`/wms/production/tanks/${T2?.id}/qa`, 'POST', { qa_status: 'REJECTED', note: 'QA70 bồn 2 không đạt' })
    const q1 = await api(`/wms/production/tanks/${T1?.id}/qa`, 'POST', { qa_status: 'RELEASED' })
    const [b] = await restAll('production_batch', `select=qa_status,qa_note&id=eq.${B?.id}`)
    const lots = await restAll('tank_lot', `select=tank_id,qa_status&batch_id=eq.${B?.id}&status=eq.ACTIVE`)
    const t1 = lots.find(l => l.tank_id === T1?.id)?.qa_status
    check('[4a] Mẻ 2 bồn: bồn 2 Không đạt rồi bồn 1 Đạt ⇒ mẻ Không đạt, giữ lý do; bồn 1 vẫn Đạt (cũ: mẻ hiện Đạt, mất lý do)',
      [rT1.s, rT2.s, rB.s].every(s => s === 201) && [f1.s, f2.s, q1.s, q2.s].every(s => s === 200) && b?.qa_status === 'REJECTED' && b?.qa_note === 'QA70 bồn 2 không đạt' && t1 === 'RELEASED',
      `mẻ=${b?.qa_status} lý do=${b?.qa_note} bồn1=${t1} (T=${rT1.s}/${rT2.s} B=${rB.s} nạp=${f1.s}/${f2.s} QA=${q2.s}/${q1.s})`)
    // [4b] (user chốt 22/12) mẻ Không đạt ⇒ dịch của mẻ ở MỌI bồn chỉ được xả bỏ, kể cả bồn đang ghi Đạt
    const T3 = (await api('/wms/production/tanks', 'POST', { warehouse_id: site.WC, code: 'QA70-T33', capacity: 1000, unit: 'L', tank_type: 'ASEP' })).j?.data
    const dr = await api(`/wms/production/tanks/${T1?.id}/draw`, 'POST', { qty: 10 })
    const tf = await api(`/wms/production/tanks/${T1?.id}/transfer`, 'POST', { to_tank_id: T3?.id, qty: 10, off_route: true, reason: 'QA70 thử chuyển' })
    const row = ((await api(`/wms/production/tanks?warehouse_id=${site.WC}`)).j?.data ?? []); const list = Array.isArray(row) ? row : (row.items ?? row.tanks ?? [])
    const flag = list.find(t => t.id === T1?.id)?.batch_rejected
    const dc = await api(`/wms/production/tanks/${T2?.id}/discard`, 'POST', { qty: 200, reason: 'QA70 xả bồn không đạt' })
    const q3 = await api(`/wms/production/tanks/${T1?.id}/qa`, 'POST', { qa_status: 'RELEASED' })
    const dr2 = await api(`/wms/production/tanks/${T1?.id}/draw`, 'POST', { qty: 10 })
    check('[4b] Mẻ Không đạt: rút / chuyển bồn còn lại ⇒ 409 MES_QA_REJECTED (cũ: rút được), màn Bồn biết để khoá nút; xả bồn hỏng rồi QA kết luận lại Đạt ⇒ rút được',
      dr.s === 409 && dr.j?.error?.code === 'MES_QA_REJECTED' && tf.s === 409 && tf.j?.error?.code === 'MES_QA_REJECTED' && flag === true && dc.s === 200 && q3.s === 200 && dr2.s === 200,
      `rút=${dr.s}/${dr.j?.error?.code} chuyển=${tf.s}/${tf.j?.error?.code} cờ=${flag} xả=${dc.s} QA=${q3.s} rút lại=${dr2.s}/${dr2.j?.error?.code}`)
  } finally { await cleanup(site.WP, site.WC, site.MAT) }
}

// ── [5] Sửa giảm lượng rút SAU "Rót xong" (22/12): bồn đã xả trống ⇒ phần trả lại cộng vào xả bỏ, KHÔNG đổ lại vào bồn ──
{
  const site = await mkSite('RX', 'L')
  try {
    const rT = await api('/wms/production/tanks', 'POST', { warehouse_id: site.WC, code: 'QA70-T5', capacity: 1000, unit: 'L', tank_type: 'ASEP' })
    const T = rT.j?.data
    const rB = await api('/wms/production/batches', 'POST', { warehouse_id: site.WC, material_id: site.MAT, tank_id: T?.id, prod_date: todayVN, cycle: 'G5', shift: 'Ca 1', planned_qty: 200 })
    const B = rB.j?.data
    const rF = await api(`/wms/production/tanks/${T?.id}/fill`, 'POST', { batch_id: B?.id, qty: 200 })
    const rQ = await api(`/wms/production/tanks/${T?.id}/qa`, 'POST', { qa_status: 'RELEASED' })
    const rOpen = await api('/wms/packing-runs', 'POST', { warehouse_id: site.WP, material_code: 'QA70FG5', machine_code: 'M5', run_date: todayVN, start_at: iso(7, 0), shift: 'Ca 1', cycle: 'G5', tank_id: T?.id })
    const run = rOpen.j?.data
    const rClose = await api(`/wms/packing-runs/${run?.id}/close`, 'POST', { end_at: iso(8, 0), tank_qty: 150, finish: true })
    check('[5] Dựng: nạp 200 L + QA đạt + trang rút 150 kèm "Rót xong" (50 L xả bỏ)',
      [rT.s, rB.s].every(s => s === 201) && [rF.s, rQ.s, rOpen.s, rClose.s].every(s => s === 200), `T=${rT.s} B=${rB.s} F=${rF.s} Q=${rQ.s} open=${rOpen.s} close=${rClose.s} ${rClose.j?.error?.message ?? ''}`)
    const state = async () => {
      const lots = await restAll('tank_lot', `select=qty_remaining,status&tank_id=eq.${T?.id}`)
      const mv = await restAll('tank_movement', `select=kind,qty&tank_id=eq.${T?.id}`)
      const sum = k => mv.filter(m => m.kind === k).reduce((s, m) => s + Number(m.qty), 0)
      return { live: lots.filter(l => l.status === 'ACTIVE').reduce((s, l) => s + Number(l.qty_remaining ?? 0), 0), draw: -sum('DRAW'), discard: -sum('DISCARD') }
    }
    const stage = async () => (await api(`/wms/production/batches/${B?.id}`)).j?.data?.gate?.stage
    const st0 = await stage()
    const r1 = await api(`/wms/packing-runs/${run?.id}/tank-draw`, 'POST', { tank_qty: 100, reason: 'QA70 khai lại sau rót xong' })
    const s1 = await state()
    const r2 = await api(`/wms/packing-runs/${run?.id}/tank-draw`, 'POST', { tank_qty: 80, reason: 'QA70 khai lại lần hai' })
    const s2 = await state()
    const st2 = await stage()
    check('[5a] Sau "Rót xong", sửa lượng rút 150 → 100 → 80 ⇒ bồn vẫn trống, phần trả lại cộng vào xả bỏ (50 → 100 → 120), mẻ giữ tình trạng (cũ: 50 L đổ lại vào bồn, mẻ mở lại)',
      r1.s === 200 && r2.s === 200 && s1.live === 0 && s1.draw === 100 && s1.discard === 100 && s2.live === 0 && s2.draw === 80 && s2.discard === 120 && st0 === 'done' && st2 === 'done',
      `http=${r1.s}/${r2.s} ${r1.j?.error?.message ?? ''} lần 1: bồn=${s1.live} rút=${s1.draw} xả=${s1.discard} · lần 2: bồn=${s2.live} rút=${s2.draw} xả=${s2.discard} · mẻ ${st0} → ${st2}`)
  } finally { await cleanup(site.WP, site.WC, site.MAT) }
}

const left = [
  ...await restAll('Warehouse', 'select=id&id=like.QA70_*'),
  ...await restAll('packing_runs', 'select=id&warehouse_id=like.QA70_*'),
  ...await restAll('Material', 'select=id&id=like.QA70_*'),
]
check('[9] Dọn 0 sót', left.length === 0, `còn ${left.length}`)
finish('MES-PACKING-GUARDS')
