// "Vị trí đang được dùng" — MỘT luật cho mọi cửa gỡ / tắt / đổi mã một Location (ST-16, C20).
// Trước 14/12 mỗi cửa tự đếm theo luật riêng: đổi mã đếm pallet còn hàng + việc PENDING; xoá vị trí chỉ
// đếm 3 status (bỏ sót pallet QUARANTINE / HOLD còn hàng); tắt vị trí ở form Sửa không đếm gì; gỡ cửa ở
// Sơ đồ kho không đếm việc xe nâng lẫn chuyến đang đậu cửa. Hệ quả: tồn mồ côi trên ô đã tắt, việc
// xe nâng trỏ tới ô không còn, chuyến đang xếp mất cửa.
import { db } from '../lib/supabase'

export type LocationInUse = { pallets: number; tasks: number; trips: number; fills?: number; plans?: number }

/** Đếm thứ còn trỏ vào vị trí: pallet còn hàng (mọi status), việc xe nâng PENDING, chuyến đang chiếm cửa,
 *  dòng lệnh fill còn chờ và dòng kế hoạch Tối ưu vị trí đang làm (ST-39, 15/12 — hai sổ này cũng dẫn người tới ô theo MÃ in sẵn). */
export async function countLocationInUse(locationId: string, opts: { trips?: boolean } = {}): Promise<LocationInUse> {
  const [pal, task, trip, fill, plan] = await Promise.all([
    db.from('InventoryEntry').select('id', { count: 'exact', head: true })
      .eq('location_id', locationId).gt('cartons_remaining', 0),
    db.from('wms_tasks').select('id', { count: 'exact', head: true }).eq('status', 'PENDING')
      .or(`from_location_id.eq.${locationId},to_location_id.eq.${locationId},drop_location_id.eq.${locationId}`),
    // Suất cửa tính theo IN_PROGRESS / PAUSED (cùng luật gdo_assign_dock); chuyến chưa bắt đầu đã nhả cửa.
    opts.trips
      ? db.from('GroupDeliveryOrder').select('id', { count: 'exact', head: true })
          .eq('dock_location_id', locationId).in('status', ['IN_PROGRESS', 'PAUSED'])
      : Promise.resolve({ count: 0, error: null }),
    db.from('FillTask').select('id', { count: 'exact', head: true }).eq('status', 'PENDING')
      .or(`from_location_id.eq.${locationId},to_location_id.eq.${locationId}`),
    db.from('SlottingPlanLine').select('id, SlottingPlan!inner(status)', { count: 'exact', head: true })
      .eq('SlottingPlan.status', 'ACTIVE')
      .or(`from_location_id.eq.${locationId},to_location_id.eq.${locationId}`),
  ])
  for (const r of [pal, task, trip, fill, plan]) if (r.error) throw r.error
  return { pallets: pal.count ?? 0, tasks: task.count ?? 0, trips: trip.count ?? 0, fills: fill.count ?? 0, plans: plan.count ?? 0 }
}

/** Lời từ chối 409 cho người dùng, hoặc null nếu vị trí rảnh. `action` = "xoá" / "tắt" / "đổi mã" / "gỡ". */
export function locationInUseError(u: LocationInUse, action: string): { status: 409; code: string; message: string } | null {
  if (u.pallets > 0) return { status: 409, code: 'LOCATION_NOT_EMPTY', message: `Vị trí đang có ${u.pallets} pallet còn hàng — chuyển hết hàng đi rồi mới ${action}` }
  if (u.tasks > 0) return { status: 409, code: 'LOCATION_HAS_TASKS', message: `Còn ${u.tasks} việc xe nâng đang trỏ tới vị trí này — chờ xong hoặc sắp lại kế hoạch rồi mới ${action}` }
  if (u.trips > 0) return { status: 409, code: 'DOCK_HAS_TRIPS', message: `Còn ${u.trips} chuyến đang xếp hàng tại cửa này — hoàn thành hoặc đổi cửa cho chuyến rồi mới ${action}` }
  if ((u.fills ?? 0) > 0) return { status: 409, code: 'LOCATION_HAS_FILL', message: `Còn ${u.fills} dòng lệnh fill đang chờ hạ hàng tới / từ vị trí này — xong hoặc đổi vị trí đến rồi mới ${action}` }
  if ((u.plans ?? 0) > 0) return { status: 409, code: 'LOCATION_IN_PLAN', message: `Vị trí nằm trong ${u.plans} dòng kế hoạch Tối ưu vị trí đang làm — hoàn thành hoặc huỷ kế hoạch rồi mới ${action}` }
  return null
}
