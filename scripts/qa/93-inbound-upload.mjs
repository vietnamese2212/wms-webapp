// GÓI 93 — NHẬP UPLOAD (27/12/2026): file số đã nhập thực tế → lô → chia pallet → tem → in → nhập kho không quét.
// Mỗi mục là một dòng bảng "tình huống → app xử lý" đã trình bày với user. Gọi bằng tài khoản THƯỜNG (không superadmin), kho + mã + NCC riêng của gói.
//   node scripts/localdb/qa.mjs 93-inbound-upload.mjs     (chỉ chạy tại máy; tag QA93, dọn 0 sót)
import { randomUUID } from 'crypto'
import * as XLSX from '../../backend/node_modules/xlsx/xlsx.mjs'
import { login, check, finish, BASE, restAll, restWrite } from './lib.mjs'

console.log('── GÓI 93 · NHẬP UPLOAD ──')
if (process.env.QA_LOCALDB !== '1') { console.log('  ⏭  chỉ chạy trên DB tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
await login()
const bcrypt = await import('../../backend/node_modules/bcrypt/bcrypt.js').then(m => m.default ?? m)
const T = 'QA93', now = () => new Date().toISOString()
const day = (o = 0) => new Date(Date.now() + o * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const dot = iso => iso.split('-').reverse().join('.'), ddmmyy = iso => { const [y, m, d] = iso.split('-'); return d + m + y.slice(2) }
const WH = randomUUID(), WHS = randomUUID(), WHX = randomUUID(), NCC = randomUUID(), NCC2 = randomUUID()
const err = r => `${r.s} ${r.j?.error?.code ?? ''} ${r.j?.error?.message ?? ''}`.slice(0, 220)

async function cleanup() {
  const whs = await restAll('Warehouse', `select=id&code=like.${T}*`)
  for (const w of whs) await restWrite('inbound_upload_batches', 'DELETE', `warehouse_id=eq.${w.id}`)
  for (const w of whs) {
    for (const e of await restAll('InventoryEntry', `select=id&warehouse_id=eq.${w.id}`)) await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${e.id}`)
    for (const t of ['InventoryEntry', 'ProductionImport', 'inbound_receipts', 'Location', 'UserWarehouseAccess']) await restWrite(t, 'DELETE', `warehouse_id=eq.${w.id}`)
  }
  await restWrite('PalletLabelPrint', 'DELETE', `material_code=like.${T}*`)
  for (const e of await restAll('Employee', `select=id&employee_code=like.${T}*`)) { await restWrite('auth_login_events', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('UserWarehouseAccess', 'DELETE', `employee_id=eq.${e.id}`); await restWrite('Employee', 'DELETE', `id=eq.${e.id}`) }
  await restWrite('JobTitle', 'DELETE', `name=like.${T}*`)
  await restWrite('Material', 'DELETE', `material_code=like.${T}*`)
  await restWrite('TransportCompany', 'DELETE', `code=like.${T}*`)
  await restWrite('Warehouse', 'DELETE', `code=like.${T}*`)
}
await cleanup()

// Gọi dạng asA('/wms/…', 'POST', body): coverage-surface.mjs chỉ nhận ra lời gọi có đường dẫn đủ và method đứng ngay sau.
const as = (tk) => async (path, method = 'GET', body) => {
  const r = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify({ ...body, qty_semantics: 'base' }) } : {}) })   // như axios của giao diện: mọi body mang cờ này
  const j = await r.json().catch(() => null); return { s: r.status, j, d: j?.data }
}
const HEAD = ['Material', 'Tên gọi tắt', 'Số lượng', 'Lot quy đổi', 'Date', 'Doc.Header Text', 'Phieu_xuat', 'Lot', 'NCC', 'Kho xuất', 'Kho nhận', 'Vị trí nhập', 'Ngày']
const upload = async (tk, rows, preflight = false, head = HEAD) => {
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...rows]), 'Nhap')
  const fd = new FormData(); fd.append('file', new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })]), 'qa93.xlsx')
  const r = await fetch(BASE + '/api/wms/inbound-uploads/upload' + (preflight ? '?preflight=1' : ''), { method: 'POST', headers: { Authorization: `Bearer ${tk}` }, body: fd })
  const j = await r.json().catch(() => null); return { s: r.status, j, d: j?.data }
}
const lots = async () => (await restAll('inbound_upload_batches', `select=id&warehouse_id=eq.${WH}`)).length
const stock = async () => restAll('InventoryEntry', `select=*&warehouse_id=eq.${WH}`)

try {
  // ── Dựng ──
  const wh = (id, code, x = {}) => restWrite('Warehouse', 'POST', null, { id, code: T + code, name: `${T} ${code}`, warehouse_type: 'CENTRAL', inventory_mode: 'QR', is_active: true, updated_at: now(), ...x })
  await wh(WH, 'NHAN', { nmsx_code: 'QN', putaway_enforced: ['MAX_MATERIALS'] }); await wh(WHS, 'XUAT', { nmsx_code: 'QX' }); await wh(WHX, 'LA')
  const mat = async (code, x = {}) => { const id = randomUUID(); await restWrite('Material', 'POST', null, { id, material_code: T + code, material_description: T + code, short_name: `Tên ${code}`, category: 'RM01', base_unit: 'KG', cartons_per_pallet: 1200, is_active: true, updated_at: now(), ...x }); return id }
  const M1 = await mat('A'), M2 = await mat('B', { cartons_per_pallet: null }), M3 = await mat('C', { base_unit: 'EA', entry_unit: 'CAR', units_per_carton: 10, cartons_per_pallet: 5 })
  const MFG = await mat('FG', { category: 'FG01' }), MOFF = await mat('OFF', { is_active: false }), MNQ = await mat('NQ', { no_qr_tracking: true }), MOTHER = await mat('PK', { category: 'PK01' })
  await restWrite('TransportCompany', 'POST', null, { id: NCC, code: `${T}N1`, name: `${T} Nhà cung cấp một`, type: 'NCC', is_active: true })
  await restWrite('TransportCompany', 'POST', null, { id: NCC2, code: `${T}_N 2`, name: `${T} Mã có dấu cách`, type: 'NCC', is_active: true })
  const loc = async (code, x = {}) => { const id = randomUUID(); await restWrite('Location', 'POST', null, { id, location_code: `${T}-${code}`, warehouse_id: WH, row: T, shelf: code, sub_code: T, max_pallets: 400, is_active: true, categories: ['RM01'], created_at: now(), updated_at: now(), ...x }); return id }
  const L1 = await loc('L1'); await loc('L3', { max_pallets: 3 }); await loc('PK', { categories: ['PK01'] }); await loc('OFF', { is_active: false }); await loc('LA', { warehouse_id: WHX })
  await loc('L1M', { max_materials: 1 })
  const PW = 'Upload' + randomUUID().slice(0, 8) + '9!', hash = await bcrypt.hash(PW, 4)
  const user = async (n, inbound, pallet_print = ['view', 'audit']) => {
    const jid = `${T}-${n}`, eid = randomUUID(), email = `qa93-${n}@test.local`
    await restWrite('JobTitle', 'POST', null, { id: jid, name: `${T} ${n}`, module_permissions: { inbound, pallet_print }, updated_at: now() })
    await restWrite('Employee', 'POST', null, { id: eid, employee_code: `${T}${n}`, name: `${T} người ${n}`, email, password: hash, is_active: true, warehouse_scope: 'ASSIGNED', warehouse_id: WH, allowed_categories: ['RM01'], job_title_id: jid, updated_at: now() })
    await restWrite('UserWarehouseAccess', 'POST', null, { id: randomUUID(), employee_id: eid, warehouse_id: WH })
    const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) }).then(x => x.json())
    if (!r?.data?.token) throw new Error('login ' + n + JSON.stringify(r)); return { tk: r.data.token, id: eid }
  }
  const { tk: A, id: AID } = await user('A', ['view', 'create', 'scan', 'delete_pallet', 'force_delete_pallet', 'uncomplete', 'upload', 'upload_receive'], ['view', 'audit', 'generate'])
  const { tk: B } = await user('B', ['view', 'upload']), { tk: V } = await user('V', ['view'])
  const asA = as(A), asB = as(B), asV = as(V)
  const P1 = day(-20)
  // dòng file: [mã, tên, SL, lot quy đổi, date, header, phiếu xuất, lot, ncc, kho xuất, kho nhận, vị trí, ngày]
  const row = (code, qty, x = {}) => [T + code, 'Tên', qty, x.conv ?? '04', dot(x.date ?? P1), x.head ?? '', x.issue ?? 'PX-01', x.lot ?? 4, x.ncc ?? `${T}N1`, x.src ?? `${T}XUAT`, x.wh ?? `${T}NHAN`, x.loc ?? `${T}-L1`, x.day ?? '']

  // ── [1] File sai ⇒ chặn, không ghi gì ──
  const bad = [
    ['mã lạ', row('ZZ', 10), 'không có trong danh mục Mã hàng'], ['mã ngừng dùng', row('OFF', 10), 'ngừng dùng'], ['mã không theo tem', row('NQ', 10), 'không quản lý theo tem'],
    ['mã loại kho ngoài phạm vi', row('PK', 10), 'ngoài loại hàng'], ['hàng sản xuất', row('FG', 10), 'ngoài loại hàng'], ['thiếu NCC', row('A', 10, { ncc: ' ' }), 'thiếu NCC'],
    ['NCC lạ', row('A', 10, { ncc: 'KHONGCO' }), 'NCC "KHONGCO"'], ['mã NCC không in được lên tem', row('A', 10, { ncc: `${T}_N 2` }), 'không in được lên tem'], ['ngày tương lai', row('A', 10, { day: dot(day(1)) }), 'ngày tương lai'],
    ['Date sau ngày nhập', row('A', 10, { date: day(0), day: dot(day(-1)) }), 'sau ngày nhập kho'], ['Date đọc không ra', [...row('A', 10).slice(0, 4), '31.02.2026', ...row('A', 10).slice(5)], 'không đọc được'],
    ['kho nhận lạ', row('A', 10, { wh: 'KHO?' }), 'Kho nhận "KHO?"'], ['kho nhận ngoài phạm vi', row('A', 10, { wh: `${T}LA`, loc: `${T}-LA` }), 'ngoài phạm vi kho'], ['kho xuất trùng kho nhận', row('A', 10, { src: `${T}NHAN` }), 'Kho xuất trùng'],
    ['vị trí lạ', row('A', 10, { loc: 'KHONGCO' }), 'Vị trí nhập "KHONGCO"'], ['vị trí kho khác', row('A', 10, { loc: `${T}-LA` }), 'không thuộc kho nhận'], ['vị trí sai loại kho', row('A', 10, { loc: `${T}-PK` }), 'PK01'],
    ['vị trí ngừng', row('A', 10, { loc: `${T}-OFF` }), 'không hoạt động'], ['vị trí không đủ chỗ', row('A', 1200 * 4, { loc: `${T}-L3` }), 'cần 4'], ['lot phá tem', row('A', 10, { conv: 'A_1', lot: 'A_1' }), 'không in được lên tem'],
    ['số lượng chữ', row('A', 'mười'), 'không hợp lệ'], ['số kiểu Mỹ dạng chữ (1,900 từng thành 1,9)', row('A', '1,900'), 'không rõ là hàng nghìn'], ['Date chỉ gõ năm (từng thành 1905)', [...row('A', 10).slice(0, 4), 2026, ...row('A', 10).slice(5)], 'không đọc được'],
    ['mã thùng số lẻ', row('C', 10.5), 'SỐ NGUYÊN'], ['thiếu phiếu xuất', row('A', 10, { issue: ' ' }), 'thiếu Phieu_xuat'], ['quá 500 pallet', row('C', 50 * 501), 'tối đa 500'],
  ]
  const pfs = await Promise.all(bad.map(b => upload(A, [row('A', 5), b[1]], true)))
  const miss = bad.filter((b, i) => !(pfs[i].s === 200 && pfs[i].d.will_write === 0 && pfs[i].d.errors.some(e => e.includes(b[2])))).map(b => `${b[0]} → ${JSON.stringify(pfs[bad.indexOf(b)].d?.errors ?? err(pfs[bad.indexOf(b)])).slice(0, 200)}`)
  check(`[1a] ${bad.length} kiểu dòng sai đều bị chặn, báo đúng lý do`, !miss.length, miss.join(' ‖ '))
  const w1 = await upload(A, [row('A', 5), bad[14][1]])
  check('[1b] Gửi thật file còn một dòng sai ⇒ không lô nào được ghi', w1.d?.inserted === 0 && w1.d.errors.length === 1 && await lots() === 0, err(w1))
  const noCol = await upload(A, [['x', 1]], true, ['Material', 'Số lượng'])
  check('[1c] File thiếu cột bắt buộc ⇒ 400 nêu tên cột', noCol.s === 400 && /Date|NCC/.test(noCol.j.error.message), err(noCol))
  const odd = await upload(A, [row('A', 5)], true, HEAD.map(h => h === 'Ngày' ? 'Ngày hàng về' : h))
  check('[1d] Cột gõ sai tên ⇒ cảnh báo nêu tên cột, không bỏ êm', odd.s === 200 && odd.d.warnings.some(w => w.includes('"Ngày hàng về"')), JSON.stringify(odd.d?.warnings ?? err(odd)).slice(0, 200))

  // ── [2] File đúng ──
  const file = [row('A', 2780), row('B', 500, { conv: '', lot: '7' }), row('C', 120), row('A', 1200, { issue: 'PX-02', conv: '12', lot: 12, src: '' })]
  const pf = await upload(A, file, true)
  check('[2a] Kiểm trước: 4 dòng, 2 lô, không ghi gì; mã chưa khai quy cách chỉ cảnh báo', pf.s === 200 && pf.d.errors.length === 0 && pf.d.will_write === 4 && pf.d.extra[0].value === 2 && pf.d.warnings.some(w => w.includes(`${T}B`) && w.includes('chưa khai quy cách')) && await lots() === 0, JSON.stringify(pf.d ?? err(pf)).slice(0, 400))
  const up = await upload(A, file)
  check('[2b] Nạp ⇒ mỗi phiếu xuất một lô, mã lô theo kho + ngày', up.s === 201 && up.d.batches.length === 2 && up.d.batches[0].batch_code === `${T}NHAN_UP_${ddmmyy(day())}_001`, JSON.stringify(up.d ?? err(up)).slice(0, 300))
  const id1 = up.d.batches[0].id, id2 = up.d.batches[1].id
  let d = (await asA(`/wms/inbound-uploads/${id1}`)).d
  const L = c => d.lines.find(l => l.material.material_code === T + c)
  check('[2c] Chia đầy theo quy cách, phần lẻ ở pallet cuối (2.780 ⇒ 1.200 + 1.200 + 380; 120 EA, 5 thùng × 10 ⇒ 50 + 50 + 20)', L('A').pallet_qtys.join() === '1200,1200,380' && L('C').pallet_qtys.join() === '50,50,20' && L('B').pallet_qtys.length === 0, JSON.stringify(d.lines.map(l => l.pallet_qtys)))
  check('[2d] Lot "7" thành "07"; giữ nguyên Lot gốc để truy vết', L('B').lot === '07' && L('B').lot_raw === '7' && d.batch.status === 'DRAFT' && d.batch.import_date === day())

  // ── [3] Sửa chia pallet ──
  const patch = (id, l, b, by = asA) => by(`/wms/inbound-uploads/${id}/lines/${l}`, 'PATCH', b)
  const c0 = await asA(`/wms/inbound-uploads/${id1}/confirm`, 'POST', {})
  check('[3a] Còn dòng chưa chia pallet ⇒ không tạo tem', c0.s === 422 && c0.j.error.code === 'SPLIT', err(c0))
  d = (await patch(id1, L('B').id, { per_pallet: 200 })).d
  check('[3b] Gõ số / pallet ⇒ chia đầy (500 / 200 ⇒ 200 + 200 + 100)', L('B').pallet_qtys.join() === '200,200,100')
  d = (await patch(id1, L('A').id, { pallet_count: 7 })).d
  check('[3c] Sửa số pallet ⇒ chia đều, tổng không đổi', L('A').pallet_qtys.length === 7 && L('A').pallet_qtys.reduce((a, b) => a + b, 0) === 2780 && Math.max(...L('A').pallet_qtys) - Math.min(...L('A').pallet_qtys) <= 1, L('A').pallet_qtys.join())
  const e1 = await patch(id1, L('A').id, { pallet_qtys: [1000, 1000] }), e2 = await patch(id1, L('C').id, { pallet_qtys: [60.5, 59.5] }), e3 = await patch(id1, L('A').id, { pallet_count: 3, x: 1 })
  check('[3d] Tổng pallet khác số lượng, mã thùng số lẻ, trường lạ ⇒ chặn', e1.s === 422 && e2.s === 422 && e3.s === 400, [e1, e2, e3].map(err).join(' | '))
  d = (await patch(id1, L('A').id, { pallet_qtys: [1200, 1000, 580] })).d
  const lcBad = await patch(id1, L('A').id, { location_id: (await restAll('Location', `select=id&location_code=eq.${T}-PK`))[0].id })
  check('[3e] Đổi vị trí sang ô không nhận loại hàng ⇒ chặn', lcBad.s === 422, err(lcBad))

  // ── [4] Tạo tem: STT nối tiếp, không trùng ──
  const pre = `${ddmmyy(P1)}_${T}A_04_${T}N1_`
  await restWrite('InventoryEntry', 'POST', null, { id: randomUUID(), pallet_code: `${pre}5_QN`, material_id: M1, warehouse_id: WHX, location_id: (await restAll('Location', `select=id&location_code=eq.${T}-LA`))[0].id, cartons_imported: 1, cartons_remaining: 0, cartons_reserved: 0, adjustment_qty: 0, stack_layer: 1, status: 'EXPORTED', origin: 'IMPORT', cycle: '04', ncc_id: NCC, production_date: `${P1}T00:00:00`, import_date: day(-5), created_at: now(), updated_at: now() })
  await restWrite('PalletLabelPrint', 'POST', null, { id: randomUUID(), batch_id: randomUUID(), qr_code: `${pre}9_QN`, material_code: `${T}A`, mode: 'GENERATE', created_at: now(), updated_at: now() })
  const cc = await Promise.all([1, 2, 3].map(() => asA(`/wms/inbound-uploads/${id1}/confirm`, 'POST', {})))
  d = (await asA(`/wms/inbound-uploads/${id1}`)).d
  check('[4a] Ba người bấm Tạo tem cùng lúc ⇒ đúng một lượt được, 9 tem', cc.filter(r => r.s === 200).length === 1 && cc.filter(r => r.s === 409).length === 2 && d.pallets.length === 9 && d.batch.status === 'LABELED', cc.map(err).join(' | '))
  const qA = d.pallets.filter(p => p.line_id === L('A').id).map(p => p.qr_code)
  check('[4b] STT nối tiếp số lớn nhất của tồn (5) và tem đã in (9) ⇒ 10, 11, 12; NMSX lấy của kho xuất', qA.join() === [10, 11, 12].map(n => `${pre}${n}_QX`).join(), qA.join())
  // hai lô khác nhau, cùng mã + lot + ngày + NCC, tạo tem cùng lúc
  const twin = (await upload(A, ['PX-03', 'PX-04', 'PX-05', 'PX-06'].map(i => row('A', 2400, { issue: i, src: '' })))).d.batches.map(b => b.id)
  await Promise.all(twin.map(i => asA(`/wms/inbound-uploads/${i}/confirm`, 'POST', { ack_conflicts: true })))
  const all = (await restAll('inbound_upload_pallets', `select=qr_code,batch_id&qr_code=like.${pre}*`)).map(p => p.qr_code)
  check('[4c] Bốn lô cùng mã, lot, ngày, NCC tạo tem cùng lúc ⇒ 11 tem không tem nào trùng', all.length === 11 && new Set(all).size === 11, `${all.length}/${new Set(all).size}`)

  // ── [5] Nạp trùng ──
  const pf2 = await upload(A, [row('A', 2780)], true)
  check('[5a] Nạp lại đúng phiếu xuất, mã, lot ⇒ cảnh báo nêu tên lô cũ', pf2.d.errors.length === 0 && pf2.d.warnings.some(w => w.includes(d.batch.batch_code)), JSON.stringify(pf2.d.warnings))
  const dup = (await upload(A, [row('A', 2780)])).d.batches[0].id
  const cx = await asA(`/wms/inbound-uploads/${dup}/confirm`, 'POST', {}), dd = (await asA(`/wms/inbound-uploads/${dup}`)).d
  check('[5b] Lô nghi trùng: chưa tích xác nhận ⇒ không tạo tem; màn hình có danh sách dòng nghi trùng', cx.s === 409 && cx.j.error.code === 'CONFLICT' && dd.conflicts.length === 1, err(cx))
  const can = await asA(`/wms/inbound-uploads/${dup}/cancel`, 'POST', { reason: 'nạp nhầm hai lần' })
  check('[5c] Hủy lô nháp ⇒ Đã hủy, không tạo tem được nữa', can.d?.batch.status === 'CANCELLED' && (await asA(`/wms/inbound-uploads/${dup}/confirm`, 'POST', { ack_conflicts: true })).s === 409, err(can))

  // ── [6] In tem ──
  const some = d.pallets.slice(0, 2).map(p => p.id)
  const pr1 = await asB(`/wms/inbound-uploads/${id1}/prints`, 'POST', { pallet_ids: some }), pr2 = await asB(`/wms/inbound-uploads/${id1}/prints`, 'POST', { pallet_ids: d.pallets.map(p => p.id) })
  d = (await asA(`/wms/inbound-uploads/${id1}`)).d
  const logs = await restAll('PalletLabelPrint', `select=mode,batch_id,cycle,machine,seq,qty,warehouse_id&batch_id=in.(${pr1.d?.batch_id},${pr2.d?.batch_id})`)
  check('[6a] In 2 tem rồi in cả lô ⇒ 2 tem đầu ghi In lại, 7 tem ghi In mới; đếm đúng số lần in', pr1.s === 201 && logs.length === 11 && logs.filter(l => l.mode === 'REPRINT').length === 2 && d.pallets.filter(p => p.prints === 2).length === 2 && d.pallets.filter(p => p.prints === 1).length === 7, err(pr1))
  const lotIn = async k => ((await asA(`/wms/inbound-uploads?prints=${k}`)).d?.rows ?? []).find(r => r.id === id1)
  const inDone = await lotIn('DONE'), hist = (await asA(`/wms/inbound-uploads/${id1}/prints`)).d ?? []
  check('[6d] In đủ mọi tem ⇒ lô "In xong"; lịch sử in kể từng lần của từng tem, có người in', inDone?.printed === 9 && hist.length === 11 && some.every(p => hist.filter(h => h.pallet_id === p).map(h => h.nth).join() === '1,2') && hist.every(h => h.by && h.at), JSON.stringify([inDone?.print_status, hist.length]))
  const undo = await asB(`/wms/pallet-prints/batch/${pr2.d.batch_id}`, 'DELETE')
  check('[6b] Báo "chưa in ra giấy" ⇒ gỡ lần in, đếm lại đúng', undo.s === 200 && (await asA(`/wms/inbound-uploads/${id1}`)).d.pallets.filter(p => p.prints > 0).length === 2, err(undo))
  const inPart = await lotIn('PARTIAL'), rest = (await asA(`/wms/inbound-uploads/${id1}`)).d.pallets.filter(p => !p.prints).map(p => p.id)
  await asA(`/wms/inbound-uploads/${id1}/skip`, 'POST', { pallet_ids: rest, skip: true }); const skipDone = await lotIn('DONE')
  await asA(`/wms/inbound-uploads/${id1}/skip`, 'POST', { pallet_ids: rest, skip: false }); const backPart = await lotIn('PARTIAL'), none = (await asA('/wms/inbound-uploads?prints=NONE')).d
  check('[6e] Gỡ lần in ⇒ "In dở" 2/9; pallet Không nhập không tính, mở lại thì tính; lọc và dải tổng khớp', inPart?.printed === 2 && skipDone?.printed === 2 && !!backPart && !none.rows.some(r => r.id === id1) && none.rows.every(r => r.print_status === 'NONE' && r.printed === 0) && none.print_none === none.total, JSON.stringify([inPart?.printed, skipDone?.print_status, backPart?.print_status, none?.total, none?.print_none]))
  const codes = await asA(`/wms/pallet-prints/upload-codes?prefix=${encodeURIComponent(pre)}`), codesV = await asV(`/wms/pallet-prints/upload-codes?prefix=${encodeURIComponent(pre)}`)
  check('[6c] Trang In tem pallet hỏi được tem của lô chưa vào kho để khỏi sinh trùng; thiếu quyền Sinh tem ⇒ 403', codes.s === 200 && codes.d.length === 11 && codes.d.some(c => c.qr_code === qA[0] && c.batch_code === d.batch.batch_code) && codesV.s === 403, `${codes.d?.length} ${err(codesV)}`)

  // ── [7] Nhập kho ──
  const noPerm = await asB(`/wms/inbound-uploads/${id1}/receive`, 'POST', {})
  check('[7a] Không có quyền Nhập kho từ lô ⇒ 403, tồn không đổi', noPerm.s === 403 && (await stock()).length === 0, err(noPerm))
  const first = d.pallets.filter(p => p.line_id === L('A').id)
  const rc1 = await asA(`/wms/inbound-uploads/${id1}/receive`, 'POST', { pallet_ids: [first[0].id] })
  let st = await stock()
  const en = st[0] ?? {}
  check('[7b] Nhập một pallet ⇒ lô Nhập một phần, tồn đúng số, NCC, lot, ngày vào kho, vị trí, người làm', rc1.d?.batch.status === 'PARTIAL' && st.length === 1 && en.pallet_code === first[0].qr_code && Number(en.cartons_remaining) === 1200 && en.ncc_id === NCC && en.cycle === '04' && en.machine_code === null && en.nmsx === 'QX' && en.location_id === L1 && en.import_date.slice(0, 10) === day() && en.production_date.slice(0, 10) === P1 && en.created_by === AID && en.pallet_sequence_no === 10 && en.putaway_checked === true, err(rc1) + JSON.stringify(en).slice(0, 300))
  // một tem khác cùng lô được quét tay trên phiếu thường ⇒ dòng tồn cùng khuôn, lô tự thấy
  const hand = await asA('/wms/inbound-orders', 'POST', { warehouse_id: WH, material_id: M1, location_id: L1, source_type: 'NCC', ncc_id: NCC, import_date: day(), planned_pallets: 1, qty_semantics: 'base' })
  const sc = await asA(`/wms/inbound-orders/${hand.d?.order?.id}/scan`, 'POST', { qr_code: first[1].qr_code, location_id: L1, cartons_override: 1000, qty_semantics: 'base' })
  st = await stock()
  const h = st.find(e => e.pallet_code === first[1].qr_code) ?? {}, SKIP = ['id', 'pallet_code', 'import_order_id', 'created_at', 'updated_at', 'cartons_imported', 'cartons_remaining', 'pallet_sequence_no', 'search_norm']
  const lech = Object.keys(en).filter(k => !SKIP.includes(k) && JSON.stringify(en[k]) !== JSON.stringify(h[k])).map(k => `${k}: ${en[k]} ≠ ${h[k]}`)
  check('[7c] Dòng tồn từ upload giống hệt dòng tồn của quét tay (mọi cột)', sc.s === 200 && !lech.length, err(hand) + err(sc) + lech.join(', '))
  d = (await asA(`/wms/inbound-uploads/${id1}`)).d
  check('[7d] Tem đã được quét tay ⇒ lô ghi nhận đã nhập, không cộng lại', d.batch.received === 2 && !!d.pallets.find(p => p.id === first[1].id).entry_id)
  // không nhập một pallet
  const lastC = d.pallets.filter(p => p.line_id === L('C').id).at(-1)
  const sk = await asA(`/wms/inbound-uploads/${id1}/skip`, 'POST', { pallet_ids: [lastC.id], skip: true })
  const prSkip = await asA(`/wms/inbound-uploads/${id1}/prints`, 'POST', { pallet_ids: [lastC.id] })
  check('[7e] Đánh dấu Không nhập ⇒ không in được tem đó', sk.d?.batch.skipped === 1 && prSkip.s === 409, err(sk) + err(prSkip))
  const rcAll = await Promise.all([1, 2, 3, 4, 5].map(() => asA(`/wms/inbound-uploads/${id1}/receive`, 'POST', {})))
  st = await stock(); d = (await asA(`/wms/inbound-uploads/${id1}`)).d
  const sum = c => st.filter(e => e.material_id === c).reduce((s, e) => s + Number(e.cartons_remaining), 0)
  check('[7f] Năm người bấm Nhập kho cùng lúc ⇒ mỗi pallet vào tồn đúng một lần', rcAll.filter(r => r.s === 200).length === 1 && st.length === 8 && sum(M1) === 2780 && sum(M2) === 500 && sum(M3) === 100 && d.batch.status === 'RECEIVED', rcAll.map(err).join(' | ') + ` ${st.length} ${sum(M1)} ${sum(M2)} ${sum(M3)} ${d.batch.status}`)
  const ords = await restAll('ProductionImport', `select=*&receipt_group=eq.${d.batch.receipt_id}`)
  const rec = (await asA(`/wms/inbound-receipts/${d.batch.receipt_id}`)).d
  check('[7g] Sinh một phiếu nhập: mỗi mã một dòng, đã hoàn thành, kế hoạch bằng đúng số đã vào qua phiếu này (không tính tem quét tay ở phiếu khác), số chứng từ = phiếu xuất, nối về lô', ords.length === 3 && ords.every(o => o.status === 'COMPLETED' && Number(o.planned_cartons) === st.filter(e => e.import_order_id === o.id).reduce((s, e) => s + Number(e.cartons_imported), 0)) && rec?.receipt.doc_no === 'PX-01' && rec.head.upload_batch?.batch_code === d.batch.batch_code && rec.head.upload_batch.source_warehouse?.id === WHS, JSON.stringify(ords.map(o => [o.import_code, o.status, o.planned_cartons])))
  const cR = await asA(`/wms/inbound-uploads/${id1}/cancel`, 'POST', { reason: 'thử hủy' })
  check('[7h] Lô đã có pallet trong tồn ⇒ không hủy được', cR.s === 409 && cR.j.error.code === 'RECEIVED', err(cR))
  // gỡ một pallet ở phiếu ⇒ về lại chờ nhập, nhập lại được vào đúng phiếu cũ
  const pB = d.pallets.find(p => p.line_id === L('B').id), oB = ords.find(o => o.material_id === M2)
  await asA(`/wms/inbound-orders/${oB.id}/uncomplete`, 'POST', {})
  const rm = await asA(`/wms/inbound-orders/${oB.id}/entries/${pB.entry_id}`, 'DELETE')
  const back = (await asA(`/wms/inbound-uploads/${id1}`)).d
  const re = await asA(`/wms/inbound-uploads/${id1}/receive`, 'POST', {})
  check('[7i] Gỡ pallet ở phiếu ⇒ lô về Nhập một phần; nhập lại vào đúng phiếu cũ', rm.s === 200 && back.batch.status === 'PARTIAL' && re.d?.batch.status === 'RECEIVED' && (await restAll('ProductionImport', `select=id&receipt_group=eq.${d.batch.receipt_id}`)).length === 3 && (await stock()).length === 8, err(rm) + back.batch.status + err(re))

  // ── [8] Chỗ cất đổi sau khi nạp file ──
  const f8 = (await upload(A, [row('A', 3600, { issue: 'PX-08', loc: `${T}-L3` })])).d.batches[0].id
  await asA(`/wms/inbound-uploads/${f8}/confirm`, 'POST', { ack_conflicts: true })
  await restWrite('InventoryEntry', 'POST', null, { id: randomUUID(), pallet_code: `${T}CHIEM`, material_id: M1, warehouse_id: WH, location_id: (await restAll('Location', `select=id&location_code=eq.${T}-L3`))[0].id, cartons_imported: 1, cartons_remaining: 1, cartons_reserved: 0, adjustment_qty: 0, stack_layer: 1, status: 'IN_STOCK', origin: 'IMPORT', import_date: day(), created_at: now(), updated_at: now() })
  const n0 = (await stock()).length, full = await asA(`/wms/inbound-uploads/${f8}/receive`, 'POST', {})
  check('[8a] Ô đầy sau khi nạp file ⇒ không pallet nào vào, nói rõ ô nào', full.s === 422 && full.j.error.message.includes(`${T}-L3`) && (await stock()).length === n0, err(full))
  const l8 = (await asA(`/wms/inbound-uploads/${f8}`)).d.lines[0], mv = await patch(f8, l8.id, { location_id: L1 }), ok8 = await asA(`/wms/inbound-uploads/${f8}/receive`, 'POST', {})
  check('[8b] Đổi vị trí của dòng rồi nhập được', mv.s === 200 && ok8.d?.batch.status === 'RECEIVED', err(mv) + err(ok8))
  const mm = await upload(A, [row('A', 10, { issue: 'PX-09', loc: `${T}-L1M` }), row('B', 10, { issue: 'PX-09', loc: `${T}-L1M` })], true)
  check('[8c] Quy tắc cất bắt buộc (một mã / ô) ⇒ chặn ngay lúc nạp file', mm.d?.errors.length > 0 && mm.d.will_write === 0, JSON.stringify(mm.d?.errors ?? err(mm)))

  // ── [9] Hủy lô đã có tem ⇒ số tem không cấp lại ──
  const cz = await asA(`/wms/inbound-uploads/${twin[3]}/cancel`, 'POST', { reason: 'không dùng nữa' }), next = (await upload(A, [row('A', 100, { issue: 'PX-10' })])).d.batches[0].id
  const nx = (await asA(`/wms/inbound-uploads/${next}/confirm`, 'POST', { ack_conflicts: true })).d
  const maxOld = Math.max(...(await restAll('inbound_upload_pallets', `select=seq&qr_code=like.${pre}*&batch_id=neq.${next}`)).map(p => p.seq))
  check('[9] Tem của lô đã hủy không được cấp lại cho lô mới', cz.d?.batch.status === 'CANCELLED' && nx?.pallets[0].seq === maxOld + 1, `${nx?.pallets[0].seq} / ${maxOld}`)

  // ── [10] Danh sách + quyền + phạm vi ──
  const ls = (await asA(`/wms/inbound-uploads?date_from=${day()}&date_to=${day()}`)).d
  const byQr = (await asA(`/wms/inbound-uploads?search=${encodeURIComponent(first[0].qr_code)}`)).d, byIssue = (await asA('/wms/inbound-uploads?search=px-02')).d, st2 = (await asA('/wms/inbound-uploads?statuses=RECEIVED&page_size=1')).d
  check('[10a] Danh sách: đếm trạng thái đúng, tìm theo tem và theo phiếu xuất ra đúng lô, phân trang', ls.total === await lots() && ls.done === 2 && byQr.total === 1 && byQr.rows[0].id === id1 && byIssue.total === 1 && byIssue.rows[0].id === id2 && st2.total === 2 && st2.rows.length === 1, JSON.stringify({ t: ls.total, done: ls.done, q: byQr.total, i: byIssue.total, s: st2.total }))
  const den = await Promise.all([upload(V, file, true), asV(`/wms/inbound-uploads/${id2}/confirm`, 'POST', {}), asV(`/wms/inbound-uploads/${id2}/cancel`, 'POST', { reason: 'abc' }), asV(`/wms/inbound-uploads/${id2}/prints`, 'POST', { pallet_ids: some }), patch(id2, randomUUID(), { pallet_count: 2 }, asV)])
  check('[10b] Người chỉ xem ⇒ mọi thao tác 403', den.every(r => r.s === 403), den.map(r => r.s).join())
  await restWrite('inbound_upload_batches', 'PATCH', `id=eq.${id2}`, { warehouse_id: WHX })
  const out = await asA(`/wms/inbound-uploads/${id2}`), outL = (await asA('/wms/inbound-uploads?search=px-02')).d
  check('[10c] Lô của kho ngoài phạm vi ⇒ không thấy, mở thẳng bị chặn', out.s === 403 && outL.total === 0, err(out))
  await restWrite('inbound_upload_batches', 'PATCH', `id=eq.${id2}`, { warehouse_id: WH })

  // ── [11] Lô lớn ──
  await restWrite('Location', 'PATCH', `id=eq.${L1}`, { max_pallets: 2000 })
  const big = (await upload(A, [row('C', 50 * 400, { issue: 'PX-BIG' })])).d.batches[0].id
  await asA(`/wms/inbound-uploads/${big}/confirm`, 'POST', { ack_conflicts: true })
  const t0 = Date.now(), rb = await asA(`/wms/inbound-uploads/${big}/receive`, 'POST', {}), ms = Date.now() - t0
  check('[11] Nhập một lúc 400 pallet dưới 6 giây (trần một câu lệnh của máy chủ dữ liệu là 8 giây)', rb.d?.batch.received === 400 && ms < 6000, `${ms} ms ${err(rb)}`)
} finally { await cleanup() }
finish('93-inbound-upload')
