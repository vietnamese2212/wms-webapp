// Đổi tab / đóng form trong lúc camera còn đang mở ⇒ camera mở xong phải tự tắt (đèn webcam sáng mãi, 29/12/2026).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { openCameraStream } from '../../../frontend/src/utils/cameraStream'

afterEach(() => vi.unstubAllGlobals())
function fakeCamera() {
  const track = { stop: vi.fn() }; let ready = () => {}
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(r => { ready = () => r({ getTracks: () => [track] }) }) } })
  return { track, ready: () => ready() }
}
describe('mở camera của thiết bị', () => {
  it('màn còn mở ⇒ trả camera, không tắt', async () => {
    const c = fakeCamera(), p = openCameraStream({}, () => true); c.ready()
    expect(await p).not.toBeNull(); expect(c.track.stop).not.toHaveBeenCalled()
  })
  it('màn đã đóng trong lúc chờ ⇒ tắt ngay, trả null', async () => {
    let open = true
    const c = fakeCamera(), p = openCameraStream({}, () => open); open = false; c.ready()
    expect(await p).toBeNull(); expect(c.track.stop).toHaveBeenCalledOnce()
  })
})
