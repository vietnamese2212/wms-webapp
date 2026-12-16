// R3-03: Kiểm lại ST-39 (commit 60298fe6) — Sơ đồ kho chặn đặt kệ lên tường (ON_WALL), nhưng cửa lưu khung
// PUT /wms/warehouse-map/:wh (saveWarehouseMapFrame) có kiểm tường mới vẽ đè lên vị trí đang đặt trên bản vẽ không?
import { login, api, check, finish, restAll, restWrite, FIX } from '../lib.mjs'
import { randomUUID } from 'crypto'

console.log('── R3-03: SƠ ĐỒ KHO — VẼ TƯỜNG ĐÈ LÊN KỆ ĐANG ĐẶT (ST-39) ──')
await login()

const TAG = `GEMR3M${Math.floor(Math.random() * 1e5)}`
const nowIso = new Date().toISOString()
const whId = FIX.WH_QR.id
let oldMap = null
let createdMap = false
const locIds = []

try {
  // Chụp nguyên trạng warehouse_maps của kho
  const [m0] = await restAll('warehouse_maps', `select=warehouse_id,width,height,cell_m,blocked,notes&warehouse_id=eq.${whId}`)
  if (m0) {
    oldMap = m0
  } else {
    const init = await api(`/wms/warehouse-map/${whId}`, 'PUT', { width: 20, height: 20, cell_m: 1.2, blocked: [] })
    check('[0a] Khởi tạo khung bản vẽ 20x20', init.s === 200, `s=${init.s}`)
    createdMap = true
  }

  const curMap = oldMap ?? { width: 20, height: 20, cell_m: 1.2, blocked: [], notes: null }
  const W = Number(curMap.width), H = Number(curMap.height)
  const blockedSet = new Set((Array.isArray(curMap.blocked) ? curMap.blocked : []).map(p => `${p[0]},${p[1]}`))
  const placed = await restAll('Location', `select=grid_x,grid_y,grid_w,grid_h&warehouse_id=eq.${whId}&is_active=eq.true&grid_x=not.is.null`)
  const occSet = new Set()
  for (const l of placed) {
    for (let dx = 0; dx < (l.grid_w ?? 1); dx++)
      for (let dy = 0; dy < (l.grid_h ?? 1); dy++)
        occSet.add(`${l.grid_x + dx},${l.grid_y + dy}`)
  }

  // Tìm 1 ô trống hoàn toàn trong khung
  let tx = -1, ty = -1
  for (let x = 0; x < W && tx < 0; x++) {
    for (let y = 0; y < H && tx < 0; y++) {
      if (!blockedSet.has(`${x},${y}`) && !occSet.has(`${x},${y}`)) { tx = x; ty = y }
    }
  }
  if (tx < 0) throw new Error('Không tìm thấy ô trống trên bản vẽ')

  // Tạo 1 vị trí tạm mang tag GEM và đặt lên (tx, ty)
  const locId = randomUUID()
  await restWrite('Location', 'POST', '', [{
    id: locId, warehouse_id: whId, location_code: `${TAG}_A1`, sub_code: TAG, row: '1', shelf: '1',
    kind: 'STORAGE', max_pallets: 1, is_active: true, is_rack: false, level_no: 1,
    created_at: nowIso, updated_at: nowIso,
  }])
  locIds.push(locId)

  const assign = await api(`/wms/warehouse-map/${whId}/cells`, 'PATCH', {
    items: [{ location_id: locId, grid_x: tx, grid_y: ty, grid_w: 1, grid_h: 1 }],
  })
  check('[1] Đặt vị trí tạm lên ô trống thành công', assign.s === 200, `s=${assign.s} cell=(${tx},${ty})`)

  // Thử vẽ tường ĐÈ ĐÚNG lên ô (tx, ty) qua PUT /wms/warehouse-map/:wh
  const nextBlocked = [...(Array.isArray(curMap.blocked) ? curMap.blocked : []), [tx, ty]]
  const saveWall = await api(`/wms/warehouse-map/${whId}`, 'PUT', {
    width: W, height: H, cell_m: Number(curMap.cell_m ?? 1.2), blocked: nextBlocked, notes: curMap.notes ?? null,
  })
  const [dbMapAfter] = await restAll('warehouse_maps', `select=blocked&warehouse_id=eq.${whId}`)
  const [dbLocAfter] = await restAll('Location', `select=id,location_code,grid_x,grid_y&id=eq.${locId}`)
  const hasWallOnLoc = (Array.isArray(dbMapAfter?.blocked) ? dbMapAfter.blocked : []).some(p => p[0] === tx && p[1] === ty)
  console.log('[2] PUT saveWarehouseMapFrame tường đè kệ:', { s: saveWall.s, err: saveWall.j?.error, hasWallOnLoc, dbLocAfter })
  check('[2] Vẽ tường đè lên vị trí đang đặt: kỳ vọng chặn 409, thực tế đo được',
    saveWall.s === 409 && !hasWallOnLoc,
    `THỰC TẾ: http=${saveWall.s}, DB blocked có [${tx},${ty}]=${hasWallOnLoc}, Location vẫn ở (${dbLocAfter?.grid_x},${dbLocAfter?.grid_y})`)
} finally {
  for (const id of locIds) await restWrite('Location', 'DELETE', `id=eq.${id}`).catch(() => {})
  if (oldMap) {
    await restWrite('warehouse_maps', 'PATCH', `warehouse_id=eq.${whId}`, {
      width: oldMap.width, height: oldMap.height, cell_m: oldMap.cell_m, blocked: oldMap.blocked, notes: oldMap.notes,
    }).catch(() => {})
  } else if (createdMap) {
    await restWrite('warehouse_maps', 'DELETE', `warehouse_id=eq.${whId}`).catch(() => {})
  }
  const left = await restAll('Location', `select=id&location_code=like.${TAG}*`)
  check('[9] Dọn sạch vị trí GEM & khôi phục bản vẽ 0 sót', left.length === 0, `locs=${left.length}`)
}
finish('R3-MAP-WALL')
