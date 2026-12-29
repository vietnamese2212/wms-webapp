/**
 * Mở camera của thiết bị (webcam, camera điện thoại). MỌI màn mở camera đi qua đây.
 *
 * Mở camera mất từ nửa giây tới vài giây. Trong lúc chờ, người dùng có thể đã đổi tab hay đóng form: phần dọn dẹp của màn chạy
 * khi chưa có gì để tắt, rồi camera mới mở xong và không còn ai tắt nữa, đèn webcam sáng mãi (29/12/2026).
 * `wanted()` = màn còn cần camera không. Hết cần thì tắt ngay tại đây và trả null.
 */
export async function openCameraStream(video: MediaTrackConstraints, wanted: () => boolean): Promise<MediaStream | null> {
  const stream = await navigator.mediaDevices.getUserMedia({ video })
  if (wanted()) return stream
  stream.getTracks().forEach(t => t.stop())
  return null
}
/** Camera sau, nét nhất có thể. */
export const BACK_CAMERA: MediaTrackConstraints = { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } }
