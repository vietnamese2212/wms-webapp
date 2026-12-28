// CÀI ĐẶT MES HAI TẦNG: CHUNG MỌI KHO → RIÊNG TỪNG KHO (28/12/2026; user: "Chung trước, rồi mới tới kho sau — muốn theo từng kho thì filter mà setting").
// Gọi thật cửa của màn, đối chiếu cột trên Warehouse (mọi hàm MES đọc cột đó):
//   · kho chế biến mới tạo từ app đi theo Chung; đổi Chung ⇒ mọi ô chưa khai riêng đổi theo, ô khai riêng đứng yên; trả về theo chung ⇒ lấy lại giá trị Chung;
//   · hai người cùng lúc lưu Chung và lưu kho ⇒ cuối cùng ô không khai riêng luôn bằng Chung;
//   · cặp tỷ lệ: kho đọc được bản chung + phần mình khai; khai riêng thắng theo từng mã đích; vòng tỷ lệ xét xuyên hai tầng, kể cả khi hai người khai cùng lúc.
// Bản Chung là số của cả đơn vị nên gói này CHỈ chạy trên DB tại máy; chạy xong trả lại đúng như cũ. Chạy: node scripts/localdb/qa.mjs 95-mes-two-tier.mjs
import { login, api, check, finish, restAll, restWrite, MES_KEYS } from './lib.mjs'

if (process.env.QA_LOCALDB !== '1') { console.log('⏭  chỉ chạy tại máy (scripts/localdb/qa.mjs)'); process.exit(0) }
const T = 'QA95', SP = '/wms/production/settings', RP = '/wms/production/material-ratios', ts = () => new Date().toISOString()
const MAT = ['BTP', 'BTP2', 'A', 'B', 'C'].map(x => `${T}_${x}`), [BTP, BTP2, A, B, C] = MAT
const pick = o => JSON.stringify(MES_KEYS.map(k => (o?.[k] == null ? null : k.endsWith('_pct') ? Number(o[k]) : o[k])))
const COLS = `id,mes_own_keys,${MES_KEYS.join(',')}`
const row = async id => (await restAll('Warehouse', `select=${COLS}&id=eq.${id}`))[0]
const real = async () => JSON.stringify((await restAll('Warehouse', `select=${COLS}&code=not.like.${T}*&order=id`)).map(w => [w.id, w.mes_own_keys, pick(w)]))
const common = async () => (await api(SP)).j?.data
const put = (wh, o) => api(SP, 'PUT', { warehouse_id: wh, ...o })

async function cleanup() {
  await restWrite('production_material_ratio', 'DELETE', `source_id=in.(${MAT})`)
  await restWrite('Material', 'DELETE', `id=in.(${MAT})`)
  for (const w of await restAll('Warehouse', `select=id&code=like.${T}*&parent_warehouse_id=not.is.null`)) await restWrite('Warehouse', 'DELETE', `id=eq.${w.id}`)
  await restWrite('Warehouse', 'DELETE', `code=like.${T}*`)
}

await login(); await cleanup()
const before = await common(), real0 = await real()
const keep = Object.fromEntries(MES_KEYS.map(k => [k, before[k]]))
try {
  const mkWh = async (code, name, parent) => { const r = await api('/masterdata/warehouses', 'POST', { code, name, warehouse_type: 'CENTRAL', inventory_mode: 'QR', parent_warehouse_id: parent ?? null }); if (!r.j?.data?.id) throw new Error(`tạo kho ${code}: ${r.s} ${JSON.stringify(r.j)}`); return r.j.data.id }
  // ── [1] đọc ──
  check('[1] Không chọn kho ⇒ bản Chung: đủ bảy ô, không có phần khai riêng, không có Loại kho', before && before.warehouse_id === null && before.common === null && before.own.length === 0 && before.types.length === 0 && MES_KEYS.every(k => k in before), JSON.stringify(before).slice(0, 200))

  const C1 = { production_qa_gate: 'BLOCK', mes_flow_gate: true, mes_norm_mode: 'QA_QTY', mes_closed_hide_hours: 7, mes_block_reverse_closed: true, mes_dev_target_pct: 0.8, mes_pass_target_pct: 90 }
  const c1 = await put(null, C1), WP = await mkWh(`${T}P`, 'Nhà máy thử hai tầng'), K1 = await mkWh(`${T}K1`, 'Chế biến thử hai tầng 1', WP), K2 = await mkWh(`${T}K2`, 'Chế biến thử hai tầng 2', WP)
  const g1 = (await api(`${SP}?warehouse_id=${K1}`)).j?.data
  check('[2] Lưu bản Chung cả bảy ô ⇒ kho chế biến mới tạo từ app đi theo Chung ngay, không có ô nào khai riêng; kho thường (nhà máy) không đụng tới',
    c1.s === 200 && pick(c1.j?.data) === pick(C1) && pick(g1) === pick(C1) && g1.own.length === 0 && pick(g1.common) === pick(C1) && pick(await row(K1)) === pick(C1) && (await row(WP)).mes_norm_mode === 'FULL', `${c1.s} ${c1.j?.error?.message ?? ''} ${pick(g1)}`)

  // ── [3] khai riêng từng ô ──
  const o1 = await put(K2, { mes_closed_hide_hours: 3, mes_flow_gate: true })   // chặn theo từng bước: trùng giá trị Chung nhưng nói rõ là riêng
  const C2 = { production_qa_gate: 'OFF', mes_flow_gate: false, mes_norm_mode: 'LIST', mes_closed_hide_hours: 48, mes_block_reverse_closed: false, mes_dev_target_pct: 1.5, mes_pass_target_pct: 80 }
  const c2 = await put(null, C2), [r1, r2] = [await row(K1), await row(K2)]
  check('[3] Khai riêng hai ô cho kho 2 rồi đổi cả bảy ô của Chung ⇒ kho 1 đổi hết; kho 2 giữ đúng hai ô riêng (kể cả ô lúc khai trùng giá trị Chung), năm ô còn lại đổi theo',
    o1.s === 200 && [...o1.j.data.own].sort().join() === 'mes_closed_hide_hours,mes_flow_gate' && c2.s === 200 && pick(r1) === pick(C2) && r1.mes_own_keys.length === 0 && pick(r2) === pick({ ...C2, mes_closed_hide_hours: 3, mes_flow_gate: true }), `${pick(r1)} / ${pick(r2)} ${r2.mes_own_keys}`)

  const back = await put(K2, { inherit: ['mes_closed_hide_hours'], mes_dev_target_pct: 2 }), cl = await put(K2, { mes_dev_target_pct: null }), r3 = await row(K2)
  check('[4] Trả một ô về theo chung ⇒ lấy lại đúng giá trị Chung, ô riêng khác còn nguyên; xóa trống mục tiêu ở kho ⇒ theo Chung, không phải về mặc định gốc',
    back.s === 200 && back.j.data.mes_closed_hide_hours === 48 && [...back.j.data.own].sort().join() === 'mes_dev_target_pct,mes_flow_gate' && cl.s === 200 && Number(r3.mes_dev_target_pct) === 1.5 && r3.mes_own_keys.join() === 'mes_flow_gate' && r3.mes_flow_gate === true, `${back.s} ${JSON.stringify(r3)}`)

  const bad = await Promise.all([put(null, { inherit: ['mes_flow_gate'] }), put(null, { types: [{ type_code: 'FG02', production_qa_gate: 'OFF' }] }), put(K1, { inherit: ['mes_flow_gate'], mes_flow_gate: true }), put(WP, { mes_flow_gate: true }), put(K1, { inherit: ['xyz'] }), put(null, { mes_norm_mode: 'ABC' })])
  check('[5] Bản Chung không nhận "trả về theo chung" và Loại kho; một ô vừa riêng vừa chung; kho thường ⇒ 422; ô lạ, chế độ lạ ⇒ 400; không ghi gì', bad.map(x => x.s).join() === '422,422,422,422,400,400' && pick(await common()) === pick(C2) && pick(await row(K1)) === pick(C2), bad.map(x => x.s).join())

  // kho thường chuyển thành kho chế biến · cửa khác ghi thẳng cột
  const K3 = await mkWh(`${T}K3`, 'Kho thường rồi thành chế biến'); await restWrite('Warehouse', 'PATCH', `id=eq.${K3}`, { parent_warehouse_id: WP, mes_own_keys: [] })
  const r4 = await row(K3); await restWrite('Warehouse', 'PATCH', `id=eq.${K1}`, { mes_closed_hide_hours: 5 }); const r5 = await row(K1); await put(null, { mes_closed_hide_hours: 50 }); const r6 = await row(K1)
  check('[6] Kho thường gắn vào nhà máy ⇒ theo Chung; ghi thẳng một giá trị khác vào cột ⇒ thành khai riêng, đổi Chung không đè', pick(r4) === pick(C2) && r5.mes_own_keys.join() === 'mes_closed_hide_hours' && r6.mes_closed_hide_hours === 5, `${pick(r4)} ${JSON.stringify(r5.mes_own_keys)} ${r6.mes_closed_hide_hours}`)

  // ── [7] nhiều người cùng lưu ──
  const jobs = Array.from({ length: 36 }, (_, i) => () => (i % 3 === 0 ? put(null, { mes_closed_hide_hours: 100 + i, mes_pass_target_pct: 50 + i }) : i % 3 === 1 ? put(K1, { inherit: ['mes_closed_hide_hours'], mes_dev_target_pct: 1 + i / 100 }) : put(K2, i % 2 ? { mes_norm_mode: 'FULL' } : { inherit: ['mes_norm_mode'] })))
  const race = []; for (let i = 0; i < jobs.length; i += 12) race.push(...await Promise.all(jobs.slice(i, i + 12).map(f => f())))
  const cN = await common(), off = []
  for (const id of [K1, K2, K3]) { const w = await row(id); for (const k of MES_KEYS) if (!w.mes_own_keys.includes(k) && pick({ [k]: w[k] }) !== pick({ [k]: cN[k] })) off.push(`${id}.${k}`) }
  check('[7] 36 lượt lưu chen nhau (Chung, kho 1, kho 2): không lượt nào lỗi; cuối cùng mọi ô không khai riêng đều bằng Chung', race.every(x => x.s === 200) && !off.length, `${race.filter(x => x.s !== 200).map(x => `${x.s} ${x.j?.error?.message ?? ''}`).slice(0, 3)} ${off}`)

  // ── [8] cặp tỷ lệ hai tầng ──
  const M = (id, btp) => ({ id, material_code: id, material_description: `Mã thử ${id}`, short_name: `Mã thử ${id}`, base_unit: 'KG', is_semi_finished: btp, updated_at: ts() })
  await restWrite('Material', 'POST', null, [M(BTP, true), M(BTP2, true), M(A, false), M(B, false), M(C, false)])
  const G = (wh, src, tg, o) => api(RP, 'POST', { warehouse_id: wh, source_id: src, source_qty: 1, targets: Object.entries(tg).map(([target_id, target_qty]) => ({ target_id, target_qty })), ...o })
  const list = async wh => ((await api(wh ? `${RP}?warehouse_id=${wh}` : RP)).j?.data ?? []).filter(x => MAT.includes(x.source_id)), sig = l => l.map(x => `${x.warehouse_id ? 'kho' : 'chung'}:${x.source_id.slice(5)}>${x.target_id.slice(5)}=${x.target_qty}`).sort().join(' ')
  const p1 = await G(null, A, { [B]: 0.9, [C]: 0.1 }), p2 = await G(K1, A, { [B]: 0.8 })
  const [lc, l1, l2] = [await list(), await list(K1), await list(K2)]
  check('[8] Khai chung một mã gốc ra hai mã đích, kho 1 khai riêng một mã đích của CÙNG mã gốc ⇒ được; bản Chung chỉ có dòng chung, kho 1 thấy cả hai phần, kho 2 không thấy phần của kho 1',
    p1.s === 201 && p2.s === 201 && sig(lc) === 'chung:A>B=0.9 chung:A>C=0.1' && sig(l1) === 'chung:A>B=0.9 chung:A>C=0.1 kho:A>B=0.8' && sig(l2) === sig(lc), `${p1.s}/${p2.s} ${p2.j?.error?.message ?? ''} | ${sig(l1)} | ${sig(l2)}`)
  const loopK = await G(K1, C, { [A]: 1 }), loopC = await G(null, C, { [A]: 1 }), okK = await G(K2, C, { [B]: 1 }), loopVia = await G(null, B, { [C]: 1 })
  check('[9] Vòng xuyên hai tầng: kho khai C→A khi chung có A→C ⇒ 422; chung khai C→A ⇒ 422; kho 2 khai C→B rồi chung khai B→C ⇒ 422 vì kho 2 thành vòng',
    [loopK, loopC, loopVia].every(x => x.s === 422 && /vòng/.test(x.j?.error?.message ?? '')) && okK.s === 201, `${loopK.s} ${loopC.s} ${okK.s} ${loopVia.s}`)
  const cross = await api(`${RP}/${l1.find(x => x.warehouse_id)?.id}`, 'DELETE'), cross2 = await api(`${RP}/${lc[0]?.id}?warehouse_id=${K1}`, 'DELETE')
  const cross3 = await api(RP, 'PUT', { warehouse_id: null, ids: [l1.find(x => x.warehouse_id)?.id], source_id: A, source_qty: 1, targets: [{ target_id: B, target_qty: 5 }] })
  check('[10] Lẫn tầng: xóa dòng của kho ở bản Chung, xóa dòng chung ở kho ⇒ 404; sửa dòng của kho ở bản Chung ⇒ 409; dữ liệu còn nguyên', cross.s === 404 && cross2.s === 404 && cross3.s === 409 && sig(await list(K1)) === sig(l1), `${cross.s} ${cross2.s} ${cross3.s}`)
  // xóa phần riêng làm dòng chung áp trở lại thành vòng: kho 1 B lấy từ A; chung B lấy từ C, kho 1 C lấy từ B ⇒ bỏ dòng riêng là vòng
  await restWrite('production_material_ratio', 'DELETE', `source_id=in.(${MAT})`)
  const s1 = await G(null, C, { [B]: 1 }), s2 = await G(K1, A, { [B]: 1 }), s3 = await G(K1, B, { [C]: 1 }), id2 = (await list(K1)).find(x => x.warehouse_id && x.source_id === A)?.id, dl = await api(`${RP}/${id2}?warehouse_id=${K1}`, 'DELETE')
  check('[11] Khai riêng làm mất vòng thì khai được; xóa chính dòng riêng đó làm dòng chung áp trở lại thành vòng ⇒ 422, dòng còn nguyên', [s1, s2, s3].every(x => x.s === 201) && dl.s === 422 && (await list(K1)).some(x => x.id === id2), `${s1.s} ${s2.s} ${s3.s} ${dl.s}`)
  await restWrite('production_material_ratio', 'DELETE', `source_id=in.(${MAT})`)
  const both = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? G(null, A, { [B]: 1 }) : G(K1, B, { [A]: 1 })))), end = sig(await list(K1))
  check('[12] Cùng lúc: người khai chung A→B, người khai kho 1 B→A ⇒ chỉ một chiều còn', both.filter(x => x.s === 201).length === 1 && both.every(x => [201, 422].includes(x.s)) && ['chung:A>B=1', 'kho:B>A=1'].includes(end), `${both.map(x => x.s)} ${end}`)
} finally {
  await cleanup(); await put(null, keep)
}
check('[13] Trả lại bản Chung như cũ, kho thật không đổi gì, dọn 0 sót', pick(await common()) === pick(before) && await real() === real0
  && (await restAll('Warehouse', `select=id&code=like.${T}*`)).length + (await restAll('Material', `select=id&id=in.(${MAT})`)).length === 0, '')
finish('95-MES-TWO-TIER')
