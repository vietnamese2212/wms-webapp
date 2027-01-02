// GÓI 91 — MẤT MẠNG RỒI BẤM LẠI, BẤM LẶP (23/12/2026, đợt 4 của docs/plans/TEST_PLAN_2026-12-22.md).
// Máy chủ ghi xong mà người dùng không nhận được trả lời ⇒ bấm lại y hệt. Mỗi cửa: gửi lần đầu (bỏ trả lời), gửi lại cùng mã
// lượt gửi như trình duyệt làm (frontend/src/api/retryGuard.ts) ⇒ sổ chỉ được đổi MỘT lần. Đọc thẳng DB làm chuẩn.
// QA91_NOKEY=1: gửi lại KHÔNG kèm mã (hành vi trước 23/12) — các phép [1] [3] [4] [5] phải ĐỎ ([2] vốn có chốt riêng), chứng tỏ phép kiểm bắt được lỗi.
// Chỉ chạy DB tại máy (cần dữ liệu riêng, dọn 0 sót).
import { randomUUID } from 'crypto'
import { isDeepStrictEqual } from 'util'
import { login, rawFetch, check, finish, restAll, restWrite, restRpc, FIX } from './lib.mjs'

console.log('── GÓI 91 · MẤT MẠNG RỒI BẤM LẠI ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const NOKEY = process.env.QA91_NOKEY === '1', T = `QA91${Date.now() % 1e7}`, now = () => new Date().toISOString()
const send = async (path, method, body, key, retry) => {
  const r = await rawFetch(path, { method, body: JSON.stringify({ qty_semantics: 'base', ...body }), headers: NOKEY || !key ? {} : { 'X-Idem-Key': key, ...(retry ? { 'X-Idem-Retry': '1' } : {}) } })
  let j = null; try { j = JSON.parse(r.text) } catch { /* không phải JSON */ } return { s: r.s, j }
}
/** Gửi, coi như không nhận được trả lời, rồi bấm lại. */
const resend = async (path, method, body) => { const k = randomUUID(); const a = await send(path, method, body, k); const b = await send(path, method, body, k, true); return { a, b, k } }
const one = async (t, f) => (await restAll(t, f))[0], say = r => `lần 1=${r.a.s} ${r.a.j?.error?.message ?? ''} · lần 2=${r.b.s} ${r.b.j?.error?.message ?? ''}`
const keys = []

const WH = randomUUID(), MAT = randomUUID(), LOC = randomUUID(), PAL = randomUUID(), code = `231226_${T}_${T}_M1_901_B`
/** Dọn theo tiền tố kho QA91 — cả phần sót của lượt chết giữa chừng. */
async function cleanup() {
  for (const { id } of await restAll('Warehouse', 'select=id&code=like.QA91*')) {
    const es = (await restAll('InventoryEntry', `select=id&warehouse_id=eq.${id}`)).map(e => e.id).join(',')
    if (es) for (const t of ['StocktakeLog', 'InventoryAdjustmentLog']) await restWrite(t, 'DELETE', `entry_id=in.(${es})`)
    for (const t of ['PalletOperation', 'gate_registrations', 'InventoryEntry', 'ProductionImport', 'Location']) await restWrite(t, 'DELETE', `warehouse_id=eq.${id}`)
    await restWrite('Warehouse', 'DELETE', `id=eq.${id}`)
  }
  await restWrite('Material', 'DELETE', 'material_code=like.QA91*')
}
try {
  const w0 = await one('Warehouse', `select=*&id=eq.${FIX.WH_QTY.id}`), m0 = await one('Material', `select=*&material_code=eq.${FIX.MAT_POOL}`)
  delete w0.mes_no_norm   // cột DB tự sinh, không chép được
  await restWrite('Warehouse', 'POST', null, { ...w0, id: WH, code: T, name: `${T} kho thử`, created_at: now(), updated_at: now() })
  await restWrite('Material', 'POST', null, { ...m0, search_norm: undefined, id: MAT, material_code: T, short_name: `${T} mã thử`, created_at: now(), updated_at: now() })
  await restWrite('Location', 'POST', null, { id: LOC, warehouse_id: WH, location_code: `${T}-A1`, sub_code: `${T}-A1`, row: 'QA', shelf: '1', max_pallets: 9, is_active: true, created_at: now(), updated_at: now() })
  await restWrite('InventoryEntry', 'POST', null, { id: PAL, pallet_code: code, material_id: MAT, warehouse_id: WH, location_id: LOC, cartons_imported: 100, cartons_remaining: 100, status: 'IN_STOCK', production_date: '2026-12-01', import_date: '2026-12-02', updated_at: now() })

  // [1] tạo phiếu nhập
  const inb = { warehouse_id: WH, material_id: MAT, planned_cartons: 30, source_type: 'FACTORY', notes: T }
  const r1 = await resend('/wms/inbound-orders', 'POST', inb), orders = await restAll('ProductionImport', `select=id&warehouse_id=eq.${WH}`)
  check('[1] Tạo phiếu nhập, mất trả lời, bấm lại ⇒ một phiếu', r1.a.s < 300 && orders.length === 1, `${say(r1)} · số phiếu=${orders.length}`)
  check('[1b] Lần bấm lại nhận đúng phiếu đã tạo', r1.b.s === r1.a.s && isDeepStrictEqual(r1.b.j, r1.a.j), say(r1))
  // [2] nhập tay số lượng (cộng dồn)
  const oid = orders[0]?.id, r2 = await resend(`/wms/inbound-orders/${oid}/scan-manual`, 'POST', { cartons: 10 })
  const pool = (await restAll('InventoryEntry', `select=cartons_remaining&warehouse_id=eq.${WH}&id=neq.${PAL}`)).reduce((a, x) => a + Number(x.cartons_remaining), 0)
  check('[2] Nhập tay 10, mất trả lời, bấm lại ⇒ tồn cộng 10, không phải 20', r2.a.s < 300 && pool === 10, `${say(r2)} · tồn=${pool}`)
  // [3] điều chỉnh tồn (cộng trừ)
  const r3 = await resend(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -5, note: T }), left = Number((await one('InventoryEntry', `select=cartons_remaining&id=eq.${PAL}`)).cartons_remaining)
  check('[3] Điều chỉnh −5, bấm lại ⇒ còn 95, không phải 90', r3.a.s < 300 && left === 95, `${say(r3)} · còn=${left}`)
  // [4] tách pallet
  const r4 = await resend('/wms/pallet-ops/split', 'POST', { source_pallet_code: code, children: [{ qty: 20 }], warehouse_id: WH }), kids = await restAll('InventoryEntry', `select=id&warehouse_id=eq.${WH}&pallet_code=like.*901.*&id=neq.${PAL}`)
  check('[4] Tách 20 khỏi pallet, bấm lại ⇒ một pallet con', r4.a.s < 300 && kids.length === 1, `${say(r4)} · con=${kids.length}`)
  // [5] đăng ký cổng
  const r5 = await resend('/tms/gate-registrations', 'POST', { date: FIX.EXEC_DATE, warehouse_id: WH, license_plate: `29C${String(Date.now()).slice(-5)}`, direction: 'OUTBOUND', driver_name: T, vehicle_type: 'XEPALLET' }), gates = await restAll('gate_registrations', `select=id&warehouse_id=eq.${WH}`)
  check('[5] Đăng ký cổng, bấm lại ⇒ một lượt, và lần bấm lại không báo lỗi trùng', r5.a.s < 300 && r5.b.s < 300 && gates.length === 1, `${say(r5)} · lượt=${gates.length}`)

  if (!NOKEY) {
    // [6] gửi lại khi lượt đầu còn đang chạy
    const k6 = randomUUID(); keys.push(k6); const f6 = send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -1, note: T }, k6)
    const burst = await Promise.all([1, 2, 3].map(() => send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -1, note: T }, k6, true))); const a6 = await f6
    const last = await send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -1, note: T }, k6, true), q6 = Number((await one('InventoryEntry', `select=cartons_remaining&id=eq.${PAL}`)).cartons_remaining)
    check('[6] Bấm lại dồn dập khi lượt đầu còn chạy ⇒ vẫn trừ một lần', q6 === 74 && last.s < 300, `đầu=${a6.s} · dồn=${burst.map(x => x.s)} · cuối=${last.s} · còn=${q6}`)
    // [7] lượt đầu bị từ chối ⇒ bấm lại được chạy thật
    const k7 = randomUUID(), b7 = { adjustment: 0 }; const x = await send(`/wms/inventory/${PAL}/adjust`, 'PATCH', b7, k7), y = await send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -4, note: T }, k7, true)
    const q7 = Number((await one('InventoryEntry', `select=cartons_remaining&id=eq.${PAL}`)).cartons_remaining)
    check('[7] Lượt đầu bị từ chối thì không nhớ lỗi: bấm lại chạy thật', x.s >= 400 && x.s < 500 && y.s < 300 && q7 === 70, `đầu=${x.s} · lại=${y.s} · còn=${q7}`)
    // [8] máy chủ bị cắt giữa chừng
    const k8 = randomUUID(); keys.push(k8); const me = (await one('api_retry_guard', `select=user_id&key=eq.${r3.k}`)).user_id
    await restWrite('api_retry_guard', 'POST', null, { key: k8, user_id: me, route: `PATCH /api/wms/inventory/${PAL}/adjust`, created_at: new Date(Date.now() - 120_000).toISOString() })
    const z = await send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -4, note: T }, k8, true)
    check('[8] Lượt trước bỏ dở quá 90 giây ⇒ 409 bảo kiểm lại, không tự ghi thêm', z.s === 409 && z.j?.error?.code === 'RETRY_UNKNOWN', `http=${z.s} ${z.j?.error?.code}`)
    // [9] mã của cửa khác / người khác
    const v = await send(`/wms/inventory/${PAL}/adjustment-log`, 'POST', {}, r3.k, true), o = await restRpc('api_retry_begin', { p_key: r3.k, p_user: 'nguoi-khac', p_route: `PATCH /api/wms/inventory/${PAL}/adjust` })
    check('[9] Mã của người khác hoặc cửa khác ⇒ không phát lại dữ liệu', v.s === 409 && (o?.data ?? o)?.state === 'mismatch', `http=${v.s} · ${JSON.stringify(o).slice(0, 80)}`)
    // [10] không gắn mã ⇒ như cũ
    const p1 = await send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -2, note: T }), p2 = await send(`/wms/inventory/${PAL}/adjust`, 'PATCH', { adjustment: -2, note: T, again: true })   // again: cùng số trong 60 giây thì app hỏi (gói 101)
    const q10 = Number((await one('InventoryEntry', `select=cartons_remaining&id=eq.${PAL}`)).cartons_remaining)
    check('[10] Hai lệnh thật giống nhau, không phải gửi lại ⇒ ghi đủ hai lần', p1.s < 300 && p2.s < 300 && q10 === 66, `còn=${q10}`)
  }
  for (const r of [r1, r2, r3, r4, r5]) keys.push(r.k)
} finally {
  await cleanup(); if (keys.length) await restWrite('api_retry_guard', 'DELETE', `key=in.(${keys.join(',')})`)
  check('Dọn sạch', (await restAll('Warehouse', `select=id&id=eq.${WH}`)).length === 0)
}
finish('RESEND')
