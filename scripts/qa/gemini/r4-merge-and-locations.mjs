// Kiểm lại nhóm 4 (16/12/2026) — script 1:
// [1] Commit 00945c12 (palletOpsController.ts:123-128): mergePallets kiểm CHILD_IS_GROUP_HEAD không lọc kho
//     ⇒ pallet trùng mã ở kho B bị chặn oan 422 CHILD_IS_GROUP_HEAD khi kho A có nhóm mang cùng mã đầu nhóm.
// [2] Commit 3375fccc (locationController.ts:724-734): updateLocation placedOf không lọc is_active=true
//     ⇒ (a) xoá mềm 1 tầng (vẫn giữ grid_x), đổi dãy tầng đang dùng duy nhất còn lại bị xoá mất toạ độ;
//       (b) đổi dãy sang dãy chỉ có ô đã xoá mềm thì bị kéo theo toạ độ ma của ô đã xoá.
import { login, api, check, finish, restAll, restWrite, resolveFixtures } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── R4-1: Dồn pallet trùng mã 2 kho (00945c12) & Đổi Khu/Dãy vị trí có ô đã xoá mềm (3375fccc) ──')
await login()
await resolveFixtures()

const TAG = `GEMR4A${Math.floor(Math.random() * 1e5)}`
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const nowIso = new Date().toISOString()

const createdEntryIds = []
const createdOpIds = []
const createdLocIds = []
const createdZoneIds = []

try {
  // ── [1] Dồn pallet: cùng mã pallet ở 2 kho khác nhau (commit 00945c12) ──
  const whs = await restAll('Warehouse', 'select=id,code,name&is_active=eq.true&order=id&limit=10')
  const [mat] = await restAll('Material', 'select=id,material_code,category&is_active=eq.true&category=not.is.null&limit=1')
  const twoWh = []
  for (const w of whs) {
    const locs = await restAll('Location', `select=id,location_code,warehouse_id,categories&warehouse_id=eq.${w.id}&is_active=eq.true&kind=eq.STORAGE&slot_no_in=eq.false&is_pick_face=eq.false&limit=5`)
    const okLoc = locs.find(l => !l.categories || l.categories.includes(mat.category))
    if (okLoc) twoWh.push({ wh: w, loc: okLoc })
    if (twoWh.length === 2) break
  }
  check('[1a] Tìm được 2 kho hoạt động cùng nhận mã hàng', twoWh.length === 2, `found=${twoWh.length}`)

  if (twoWh.length === 2) {
    const [{ wh: whA, loc: locA }, { wh: whB, loc: locB }] = twoWh
    const dupCode = `${TAG}-DUP`
    const kidACode = `${TAG}-KIDA`
    const tgtBCode = `${TAG}-TGTB`
    const mkEntry = (whId, locId, code) => ({
      id: randomUUID(), pallet_code: code, material_id: mat.id,
      warehouse_id: whId, location_id: locId, status: 'IN_STOCK',
      cartons_imported: 10, cartons_remaining: 10, cartons_reserved: 0,
      stack_layer: 1, production_date: '2026-01-01', import_date: vnToday,
      notes: TAG, created_at: nowIso, updated_at: nowIso,
    })
    const ins = await restWrite('InventoryEntry', 'POST', null, [
      mkEntry(whA.id, locA.id, dupCode),   // đầu nhóm ở kho A
      mkEntry(whA.id, locA.id, kidACode),  // con ở kho A
      mkEntry(whB.id, locB.id, dupCode),   // pallet độc lập TRÙNG MÃ ở kho B
      mkEntry(whB.id, locB.id, tgtBCode),  // pallet đích ở kho B
    ])
    for (const r of ins ?? []) createdEntryIds.push(r.id)

    // Bước 1: Dồn kidA vào dupCode ở kho A → dupCode thành đầu nhóm ở kho A
    const mA = await api('/wms/pallet-ops/merge', 'POST', {
      target_pallet_code: dupCode, child_pallet_codes: [kidACode], warehouse_id: whA.id,
    })
    check('[1b] Dồn kidA vào dupCode ở kho A thành công', mA.s === 200, `s=${mA.s} ${JSON.stringify(mA.j?.error ?? '')}`)

    // Bước 2: Dồn dupCode (độc lập ở kho B!) vào tgtB ở kho B
    const mB = await api('/wms/pallet-ops/merge', 'POST', {
      target_pallet_code: tgtBCode, child_pallet_codes: [dupCode], warehouse_id: whB.id,
    })
    const dbDupB = await restAll('InventoryEntry', `select=id,pallet_code,warehouse_id,parent_pallet_code&id=eq.${ins[2].id}`)
    console.log('  [1c] merge kho B:', mB.s, JSON.stringify(mB.j), 'DB dupB:', JSON.stringify(dbDupB))
    check('[1c] BUG 00945c12: Dồn pallet độc lập trùng mã ở kho B KHÔNG bị chặn oan CHILD_IS_GROUP_HEAD',
      mB.s === 200 && dbDupB[0]?.parent_pallet_code === tgtBCode,
      `http=${mB.s} code=${mB.j?.error?.code} msg=${mB.j?.error?.message} db_parent=${dbDupB[0]?.parent_pallet_code}`)
  }

  // ── [2] Vị trí: đổi Khu/Dãy khi chân kệ cũ hoặc mới có ô đã xoá mềm (commit 3375fccc) ──
  const wh1 = twoWh[0]?.wh
  if (wh1) {
    const zCode = `GZ${TAG.slice(-4)}`
    const zRes = await api('/wms/zones', 'POST', {
      warehouse_id: wh1.id, code: zCode, name: `Zone ${TAG}`, categories: [mat.category],
    })
    const zId = zRes.j?.data?.id
    if (zId) createdZoneIds.push(zId)
    check('[2a] Tạo khu thử nghiệm', zRes.s === 200 && !!zId, `s=${zRes.s} ${JSON.stringify(zRes.j?.error ?? '')}`)

    if (zId) {
      const mkLoc = async (row, shelf) => {
        const r = await api('/masterdata/locations', 'POST', {
          warehouse_id: wh1.id, sub_code: zCode, row, shelf, max_pallets: 4,
        })
        if (r.j?.data?.id) createdLocIds.push(r.j.data.id)
        return r.j?.data
      }
      const l1 = await mkLoc('R1', '1')
      const l2 = await mkLoc('R1', '2')
      const lGhost = await mkLoc('R3', '1')
      check('[2b] Tạo 3 vị trí thử (R1-1, R1-2, R3-1)', !!(l1 && l2 && lGhost), `${l1?.id} ${l2?.id} ${lGhost?.id}`)

      if (l1 && l2 && lGhost) {
        // Đặt R1-1 & R1-2 lên bản vẽ tại (10, 20), và R3-1 tại (5, 5)
        await restWrite('Location', 'PATCH', `id=in.(${l1.id},${l2.id})`, { grid_x: 10, grid_y: 20, grid_w: 2, grid_h: 1 })
        await restWrite('Location', 'PATCH', `id=eq.${lGhost.id}`, { grid_x: 5, grid_y: 5, grid_w: 1, grid_h: 1 })

        // Xoá mềm R1-2 và R3-1 qua API chuẩn
        const del2 = await api(`/masterdata/locations/${l2.id}`, 'DELETE')
        const delG = await api(`/masterdata/locations/${lGhost.id}`, 'DELETE')
        const [dbL2] = await restAll('Location', `select=id,is_active,grid_x,grid_y&id=eq.${l2.id}`)
        check('[2c] Xoá mềm R1-2 & R3-1 (is_active=false, vẫn còn grid_x)',
          del2.s === 200 && delG.s === 200 && dbL2?.is_active === false && dbL2?.grid_x === 10,
          `del2=${del2.s} delG=${delG.s} dbL2=${JSON.stringify(dbL2)}`)

        // Ca (a): R1-1 giờ là ô ĐANG DÙNG duy nhất của chân kệ (zCode, R1). Đổi sang R2 (chưa đặt trên bản vẽ) → phải GIỮ (10, 20)
        const updA = await api(`/masterdata/locations/${l1.id}`, 'PUT', { sub_code: zCode, row: 'R2', shelf: '1' })
        const [dbAfterA] = await restAll('Location', `select=id,row,grid_x,grid_y,grid_w,grid_h&id=eq.${l1.id}`)
        console.log('  [2d] rename R1->R2 (chỉ còn ô xoá mềm ở R1):', updA.s, JSON.stringify(dbAfterA))
        check('[2d] BUG 3375fccc (a): Đổi dãy ô duy nhất đang dùng của chân kệ phải GIỮ toạ độ (10,20)',
          updA.s === 200 && dbAfterA?.grid_x === 10 && dbAfterA?.grid_y === 20,
          `http=${updA.s} db=${JSON.stringify(dbAfterA)}`)

        // Ca (b): đặt lại R2-1 tại (30, 40), đổi sang R3 (chỉ có ô ĐÃ XOÁ MỀM ở (5, 5)) → phải GIỮ (30, 40), KHÔNG hút theo toạ độ ma (5, 5)
        await restWrite('Location', 'PATCH', `id=eq.${l1.id}`, { grid_x: 30, grid_y: 40, grid_w: 2, grid_h: 1 })
        const updB = await api(`/masterdata/locations/${l1.id}`, 'PUT', { sub_code: zCode, row: 'R3', shelf: '2' })
        const [dbAfterB] = await restAll('Location', `select=id,row,grid_x,grid_y,grid_w,grid_h&id=eq.${l1.id}`)
        console.log('  [2e] rename R2->R3 (R3 chỉ có ô xoá mềm ở 5,5):', updB.s, JSON.stringify(dbAfterB))
        check('[2e] BUG 3375fccc (b): Đổi sang dãy chỉ có ô đã xoá mềm KHÔNG bị hút toạ độ ma (5,5)',
          updB.s === 200 && dbAfterB?.grid_x === 30 && dbAfterB?.grid_y === 40,
          `http=${updB.s} db=${JSON.stringify(dbAfterB)}`)
      }
    }
  }
} finally {
  // Dọn sạch 0 sót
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

finish('R4-MERGE-LOC')
