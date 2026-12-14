// G1-01: undoOp (POST /wms/pallet-ops/:id/undo) nhánh UNGROUP bỏ sót toàn bộ chốt của ST-07
// (ST-07 chỉ vá nhánh MERGE, quên nhánh UNGROUP ở palletOpsController.ts:568-576):
// [1] Pallet con đã EXPORTED (cartons_remaining=0) sau khi gỡ nhóm vẫn bị ghi đè lại parent_pallet_code = P1
// [2] Pallet con đã dồn sang nhóm mới (parent_pallet_code = P_NEW) vẫn bị ghi đè ngược về P1, làm gãy nhóm mới
import { randomUUID } from 'crypto'
import { login, api, check, finish, FIX, restAll, restWrite, resolveFixtures } from '../lib.mjs'

await login()
await resolveFixtures()

const TAG = `GEM-G101-${Math.floor(Math.random() * 1e6)}`
const nowIso = new Date().toISOString()
const vnToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
const [p1Id, p2Id, p3Id, pNewId] = ids
const [p1Code, p2Code, p3Code, pNewCode] = [`${TAG}-P1`, `${TAG}-P2`, `${TAG}-P3`, `${TAG}-PNEW`]
const opIds = []

try {
  // Dựng 4 pallet trong WH_QTY (location_id=null để tránh putaway rules)
  await restWrite('InventoryEntry', 'POST', null, ids.map((id, idx) => ({
    id,
    material_id: FIX.MAT_POOL_ID,
    pallet_code: [p1Code, p2Code, p3Code, pNewCode][idx],
    warehouse_id: FIX.WH_QTY.id,
    location_id: null,
    stack_layer: 1,
    cartons_imported: 10,
    cartons_remaining: 10,
    cartons_reserved: 0,
    status: 'IN_STOCK',
    import_date: vnToday,
    production_date: `2001-04-0${idx + 1}`,
    notes: TAG,
    created_at: nowIso,
    updated_at: nowIso,
  })))

  // Bước 1: Dồn P2, P3 về P1
  const m1 = await api('/wms/pallet-ops/merge', 'POST', {
    target_pallet_code: p1Code, child_pallet_codes: [p2Code, p3Code], warehouse_id: FIX.WH_QTY.id,
  })
  check('[0] Dồn P2, P3 về P1', m1.s === 200, `http=${m1.s} ${m1.j?.error?.message ?? ''}`)

  // Bước 2: Gỡ nhóm P2, P3
  const ug = await api('/wms/pallet-ops/ungroup', 'POST', {
    pallet_codes: [p2Code, p3Code], warehouse_id: FIX.WH_QTY.id,
  })
  check('[0] Gỡ nhóm P2, P3', ug.s === 200, `http=${ug.s} ${ug.j?.error?.message ?? ''}`)

  // Lấy id của op UNGROUP vừa tạo
  const ops = await restAll('PalletOperation', `select=id,type,source_codes&type=eq.UNGROUP&order=created_at.desc&limit=20`)
  const ugOp = ops.find(o => (o.source_codes ?? []).includes(p2Code))
  if (ugOp) opIds.push(ugOp.id)
  const mOps = await restAll('PalletOperation', `select=id,target_codes&type=eq.MERGE&order=created_at.desc&limit=20`)
  for (const o of mOps) if ((o.target_codes ?? []).includes(p1Code)) opIds.push(o.id)
  check('[0] Tìm được op UNGROUP vừa ghi', !!ugOp?.id, `opId=${ugOp?.id ?? 'null'}`)

  // Bước 3: P2 bị xuất hết (EXPORTED, remaining=0); P3 được dồn sang nhóm mới P_NEW
  await restWrite('InventoryEntry', 'PATCH', `id=eq.${p2Id}`, {
    status: 'EXPORTED', cartons_remaining: 0, updated_at: new Date().toISOString(),
  })
  const m2 = await api('/wms/pallet-ops/merge', 'POST', {
    target_pallet_code: pNewCode, child_pallet_codes: [p3Code], warehouse_id: FIX.WH_QTY.id,
  })
  check('[0] Dồn P3 sang nhóm mới P_NEW', m2.s === 200, `http=${m2.s} ${m2.j?.error?.message ?? ''}`)
  const mOps2 = await restAll('PalletOperation', `select=id,target_codes&type=eq.MERGE&order=created_at.desc&limit=10`)
  for (const o of mOps2) if ((o.target_codes ?? []).includes(pNewCode)) opIds.push(o.id)

  // Bước 4: Gọi hoàn tác op UNGROUP
  const un = await api(`/wms/pallet-ops/${ugOp.id}/undo`, 'POST', {})
  const after = await restAll('InventoryEntry', `select=id,pallet_code,status,cartons_remaining,parent_pallet_code&id=in.(${p2Id},${p3Id})`)
  const p2After = after.find(r => r.id === p2Id)
  const p3After = after.find(r => r.id === p3Id)
  console.log('G1-01 undo UNGROUP HTTP:', un.s, 'P2:', JSON.stringify(p2After), 'P3:', JSON.stringify(p3After))

  check('[1] LỖI THẬT: undo UNGROUP ghi đè parent_pallet_code=P1 lên pallet P2 đã EXPORTED (rem=0)',
    un.s === 200 && p2After?.status === 'EXPORTED' && Number(p2After?.cartons_remaining) === 0 && p2After?.parent_pallet_code === p1Code,
    `http=${un.s} status=${p2After?.status} rem=${p2After?.cartons_remaining} parent=${p2After?.parent_pallet_code}`)

  check('[2] LỖI THẬT: undo UNGROUP ghi đè ngược parent_pallet_code của P3 từ P_NEW về P1 (làm gãy nhóm mới)',
    un.s === 200 && p3After?.parent_pallet_code === p1Code,
    `http=${un.s} parent=${p3After?.parent_pallet_code} (đáng lẽ giữ ${pNewCode})`)
} finally {
  for (const id of [...new Set(opIds)]) await restWrite('PalletOperation', 'DELETE', `id=eq.${id}`).catch(() => {})
  for (const id of ids) await restWrite('InventoryEntry', 'DELETE', `id=eq.${id}`).catch(() => {})
  const leftE = await restAll('InventoryEntry', `select=id&id=in.(${ids.join(',')})`)
  const leftOp = opIds.length ? await restAll('PalletOperation', `select=id&id=in.(${[...new Set(opIds)].join(',')})`) : []
  check('[9] Dọn GEM-G101 0 sót', leftE.length === 0 && leftOp.length === 0, `entries=${leftE.length} ops=${leftOp.length}`)
}
finish('GEM-G101')
