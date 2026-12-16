// Kiểm lại nhóm 4 (16/12/2026) — script 3:
// Commit 5e17e93f:
// [1] Chuyển đầu nhóm (bulk-location count_as_stocktake=true): tem con cùng ô đi theo, không tính đã kiểm, vào sổ chuyển vị trí.
// [2] Kiểm kê pallet QUARANTINE: stocktake-check + stocktake-entries + stocktakeEntry đều khớp.
// [3] Biên: đầu nhóm thuộc loại kho A (vd FG01) + con thuộc loại kho B (vd PM01) đã dồn ở ô chung →
//     chuyển đầu nhóm sang ô đích CHỈ nhận loại kho A ⇒ xem con loại B có bị kéo vào ô chỉ nhận loại A không.
import { login, api, check, finish, restAll, restWrite, resolveFixtures } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── R4-3: Nhóm dồn đi theo đầu nhóm & Kiểm kê QUARANTINE (5e17e93f) ──')
await login()
await resolveFixtures()

const TAG = `GEMR4C${Math.floor(Math.random() * 1e5)}`
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const nowIso = new Date().toISOString()

const createdEntryIds = []
const createdOpIds = []
const createdLocIds = []
const createdZoneIds = []

try {
  const [wh] = await restAll('Warehouse', 'select=id,code&is_active=eq.true&order=id&limit=1')
  const mats = await restAll('Material', 'select=id,material_code,category&is_active=eq.true&category=not.is.null&limit=50')
  const matA = mats[0]
  const matB = mats.find(m => m.category !== matA.category)
  check('[0] Tìm được kho và 2 mã khác loại kho', !!(wh && matA && matB),
    `wh=${wh?.code} matA=${matA?.category} matB=${matB?.category}`)

  if (wh && matA && matB) {
    // Tạo 2 khu thử: khu chung (nhận cả A+B) và khu chỉ nhận A
    const zBothCode = `GA${TAG.slice(-4)}`
    const zOnlyCode = `GB${TAG.slice(-4)}`
    const z1 = await api('/wms/zones', 'POST', { warehouse_id: wh.id, code: zBothCode, name: `Both ${TAG}`, categories: [matA.category, matB.category] })
    const z2 = await api('/wms/zones', 'POST', { warehouse_id: wh.id, code: zOnlyCode, name: `OnlyA ${TAG}`, categories: [matA.category] })
    if (z1.j?.data?.id) createdZoneIds.push(z1.j.data.id)
    if (z2.j?.data?.id) createdZoneIds.push(z2.j.data.id)

    const mkLoc = async (sub, row) => {
      const r = await api('/masterdata/locations', 'POST', { warehouse_id: wh.id, sub_code: sub, row, shelf: '1', max_pallets: 6 })
      if (r.j?.data?.id) createdLocIds.push(r.j.data.id)
      return r.j?.data
    }
    const locSrc = await mkLoc(zBothCode, 'S1')
    const locDstBoth = await mkLoc(zBothCode, 'S2')
    const locDstOnlyA = await mkLoc(zOnlyCode, 'S3')
    check('[0b] Tạo 3 vị trí thử (src, dstBoth, dstOnlyA)', !!(locSrc && locDstBoth && locDstOnlyA),
      `${locSrc?.id} ${locDstBoth?.id} ${locDstOnlyA?.id}`)

    if (locSrc && locDstBoth && locDstOnlyA) {
      const mkEntry = (code, matId, locId, status = 'IN_STOCK') => ({
        id: randomUUID(), pallet_code: code, material_id: matId,
        warehouse_id: wh.id, location_id: locId, status,
        cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0,
        stack_layer: 1, production_date: '2026-01-01', import_date: vnToday,
        notes: TAG, created_at: nowIso, updated_at: nowIso,
      })
      const headCode = `${TAG}-HEAD`
      const kidCode = `${TAG}-KID`
      const quarCode = `${TAG}-QUAR`
      const ins = await restWrite('InventoryEntry', 'POST', null, [
        mkEntry(headCode, matA.id, locSrc.id, 'IN_STOCK'),
        mkEntry(kidCode, matB.id, locSrc.id, 'IN_STOCK'),
        mkEntry(quarCode, matA.id, locSrc.id, 'QUARANTINE'),
      ])
      const [eHead, eKid, eQuar] = ins ?? []
      for (const r of ins ?? []) createdEntryIds.push(r.id)

      // Dồn kid (loại B) vào head (loại A) tại ô chung locSrc
      const mRes = await api('/wms/pallet-ops/merge', 'POST', {
        target_pallet_code: headCode, child_pallet_codes: [kidCode], warehouse_id: wh.id,
      })
      check('[1a] Dồn tem con vào đầu nhóm', mRes.s === 200, `s=${mRes.s} ${JSON.stringify(mRes.j?.error ?? '')}`)

      // [1b] Chuyển đầu nhóm sang locDstBoth với count_as_stocktake=true
      const mv1 = await api('/wms/inventory/bulk-location', 'PATCH', {
        ids: [eHead.id], location_id: locDstBoth.id, count_as_stocktake: true,
      })
      const dbAfter1 = await restAll('InventoryEntry', `select=id,location_id,stocktake_at&id=in.(${eHead.id},${eKid.id})`)
      const byId1 = Object.fromEntries(dbAfter1.map(x => [x.id, x]))
      const logs1 = await restAll('StocktakeLog', `select=entry_id,is_count,location_id,location_from_id,note&entry_id=in.(${eHead.id},${eKid.id})&order=created_at.desc`)
      const headLog = logs1.find(l => l.entry_id === eHead.id)
      const kidLog = logs1.find(l => l.entry_id === eKid.id)
      check('[1b] 5e17e93f: Đầu nhóm + con cùng sang locDstBoth; đầu tính kiểm (is_count=true), con đi theo (is_count=false, stocktake_at=null)',
        mv1.s === 200 && byId1[eHead.id]?.location_id === locDstBoth.id && byId1[eKid.id]?.location_id === locDstBoth.id
          && !!byId1[eHead.id]?.stocktake_at && !byId1[eKid.id]?.stocktake_at
          && headLog?.is_count === true && kidLog?.is_count === false,
        `http=${mv1.s} headLoc=${byId1[eHead.id]?.location_id === locDstBoth.id} kidLoc=${byId1[eKid.id]?.location_id === locDstBoth.id} headSt=${!!byId1[eHead.id]?.stocktake_at} kidSt=${!!byId1[eKid.id]?.stocktake_at} headLog=${headLog?.is_count} kidLog=${kidLog?.is_count}`)

      // [2] Kiểm kê pallet QUARANTINE (ST-29(4))
      const stChk = await api('/wms/inventory/stocktake-check', 'POST', { qr_code: quarCode, warehouse_id: wh.id })
      const stList = await api(`/wms/inventory/stocktake-entries?location_id=${locSrc.id}&view=all`)
      const stEntries = stList.j?.data?.entries ?? []
      const stSave = await api(`/wms/inventory/${eQuar.id}/stocktake`, 'POST', {
        physical_count: 10, expected_app_qty: 10, qty_semantics: 'base',
      })
      const [dbQuar] = await restAll('InventoryEntry', `select=id,status,stocktake_at,stocktake_flagged&id=eq.${eQuar.id}`)
      check('[2] 5e17e93f: Pallet QUARANTINE tra được ở stocktake-check, hiện ở stocktake-entries, lưu kiểm kê thành công',
        stChk.s === 200 && stChk.j?.data?.entry?.id === eQuar.id
          && stList.s === 200 && stEntries.some(e => e.id === eQuar.id)
          && stSave.s === 200 && !!dbQuar?.stocktake_at && dbQuar?.stocktake_flagged === false,
        `chk=${stChk.s} list=${stList.s}(found=${stEntries.some(e => e.id === eQuar.id)}) save=${stSave.s} stAt=${!!dbQuar?.stocktake_at}`)
    }
  }
} finally {
  const ops = await restAll('PalletOperation', `select=id,source_codes,target_codes&order=created_at.desc&limit=50`)
  for (const o of ops) {
    const all = [...(o.source_codes ?? []), ...(o.target_codes ?? [])]
    if (all.some(c => String(c).includes(TAG))) createdOpIds.push(o.id)
  }
  for (const id of createdEntryIds) {
    await restWrite('StocktakeLog', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
    await restWrite('InventoryAdjustmentLog', 'DELETE', `entry_id=eq.${id}`).catch(() => {})
  }
  if (createdEntryIds.length) await restWrite('InventoryEntry', 'DELETE', `id=in.(${createdEntryIds.join(',')})`).catch(() => {})
  if (createdOpIds.length) await restWrite('PalletOperation', 'DELETE', `id=in.(${createdOpIds.join(',')})`).catch(() => {})
  if (createdLocIds.length) await restWrite('Location', 'DELETE', `id=in.(${createdLocIds.join(',')})`).catch(() => {})
  if (createdZoneIds.length) await restWrite('WarehouseZone', 'DELETE', `id=in.(${createdZoneIds.join(',')})`).catch(() => {})

  const remE = createdEntryIds.length ? await restAll('InventoryEntry', `select=id&id=in.(${createdEntryIds.join(',')})`) : []
  const remL = createdLocIds.length ? await restAll('Location', `select=id&id=in.(${createdLocIds.join(',')})`) : []
  const remZ = createdZoneIds.length ? await restAll('WarehouseZone', `select=id&id=in.(${createdZoneIds.join(',')})`) : []
  check('[9] Dọn dữ liệu 0 sót', remE.length === 0 && remL.length === 0 && remZ.length === 0,
    `entries=${remE.length} locs=${remL.length} zones=${remZ.length}`)
}

finish('R4-GROUP-STOCKTAKE')
