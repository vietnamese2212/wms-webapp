import { afterEach } from 'vitest'

// Chạy trước MỌI file test. Test không đụng mạng, nhưng vài module (utils/response → lib/supabase) tạo client
// Supabase lúc import và ném lỗi nếu thiếu env — CI không có backend/.env nên đặt giá trị giả ở đây.
// ⚠️ supabase-js v2.105 còn ném "Node.js 20 detected without native WebSocket support" ngay lúc createClient
// ⇒ test PHẢI chạy Node ≥ 22 (ci.yml / qa-nightly.yml đặt node-version 22; máy dev đang Node 24).
process.env.SUPABASE_URL ??= 'http://localhost:54321'
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-service-key'
process.env.JWT_SECRET ??= 'test-jwt-secret'

// Nhường một nhịp cho tiến trình test sau mỗi bài. File gọi git bằng execFileSync / spawnSync liên tục (checksLock, syncDev) giữ
// tiến trình bận hơn 60 giây trên laptop ⇒ không nhận được trả lời của vitest ⇒ 'Timeout calling "onTaskUpdate"': mọi bài đều đạt mà cả lượt đỏ.
// 29/12: chỉ nhường một nhịp setImmediate vẫn đỏ 2/2 lượt trọn bộ (thư trả lời của tiến trình chính tới muộn hơn một nhịp khi máy bận). Bài chạy lâu thì nghỉ hẳn 50 ms.
const realImmediate = setImmediate, realTimeout = setTimeout, clock = process.hrtime.bigint   // giữ bản thật: bài dùng đồng hồ giả thay mất
let rested = clock()
afterEach(() => new Promise<void>(done => {
  const go = () => { rested = clock(); done() }
  if (clock() - rested > 500_000_000n) realTimeout(go, 50); else realImmediate(go)
}))
