// GÓI 09 — CỔNG TĨNH (không cần server, không dependency — chạy được cả trong CI).
// Nguyên tắc RATCHET (bánh răng một chiều): mỗi luật có BASELINE trong static-baseline.json.
//   - Vi phạm TĂNG so với baseline → ĐỎ (code mới vi phạm luật đã chốt).
//   - Vi phạm GIẢM → nhắc hạ baseline (đã dọn được thì khoá thành quả, không cho phình lại).
// Nợ cũ không chặn (không ép mass-rewrite — CLAUDE.md cấm churn), nhưng KHÔNG được tăng thêm.
// usage: node scripts/qa/09-static-gate.mjs [--update-baseline]
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'fs'
import { dirname, join, sep } from 'path'
import { fileURLToPath } from 'url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BASELINE_FILE = join(dirname(fileURLToPath(import.meta.url)), 'static-baseline.json')
const UPDATE = process.argv.includes('--update-baseline')

function* walk(dir, exts) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (name === 'node_modules' || name === 'dist' || name === '.git') continue
    if (statSync(p).isDirectory()) yield* walk(p, exts)
    else if (exts.some(e => name.endsWith(e))) yield p
  }
}
// roots = thư mục HOẶC đường dẫn file cụ thể (luật chỉ áp cho vài trang tổng gộp)
function filesOf(root, exts) {
  const p = join(ROOT, root)
  return statSync(p).isFile() ? [p] : [...walk(p, exts)]
}
function countMatches(roots, exts, test, sampleOut) {
  let n = 0
  for (const root of roots) {
    for (const f of filesOf(root, exts)) {
      const lines = readFileSync(f, 'utf8').split(/\r?\n/)
      lines.forEach((line, i) => {
        // truyền cả đường dẫn: có luật cần MIỄN chính file chứa luật (vd utils/putaway.ts)
        if (test(line, f)) { n++; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`) }
      })
    }
  }
  return n
}

// Lệnh ghi lọc theo `x.slice(0, N)` (luật write_in_sliced_cap). Câu lệnh nhiều dòng: lùi qua các dòng nối `.xxx(` để thấy `.update(`
// / `.delete(` của CHÍNH câu đó; ghi chú `≤N` trên dòng ngay trên hoặc trong câu = người viết đã khai đầu vào bị chặn.
function countSlicedWriteIn(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src', ['.ts'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line) || !/\.in\('[^']+',.*\.slice\(0,\s*\d+\)/.test(line)) return
      let st = line, j = i
      while (j > 0 && /^\s*\./.test(lines[j])) { j--; st = lines[j] + st }
      if (!/\.(update|delete|upsert)\(/.test(st)) return
      if (/≤\s*\d+/.test(st) || (j > 0 && /^\s*\/\/.*≤\s*\d+/.test(lines[j - 1]))) return
      n++; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
    })
  }
  return n
}

// `as never` trên lời gọi `.rpc(` (luật rpc_call_as_never): cùng dòng, hoặc dòng đóng `} as never)` của một `.rpc(` mở ≤ 6 dòng trước.
function countRpcAsNever(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src', ['.ts'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return
      let hit = /\.rpc\(/.test(line) && /as never/.test(line)
      if (!hit && /^\s*\}\s*as never\)/.test(line)) {
        for (let j = i - 1; j >= Math.max(0, i - 6); j--) { if (/\.rpc\(/.test(lines[j])) { hit = true; break }; if (/\.(from|insert|update|upsert|delete)\(/.test(lines[j])) break }
      }
      if (hit) { n++; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`) }
    })
  }
  return n
}

// Link literal tới trang module trong file KHÔNG hỏi quyền chỗ nào (luật page_link_without_perm_guard). File có hỏi quyền (can / canAccess
// / canSeePath…) coi như đã gác — phép đếm thô, chỉ để code MỚI không đẻ thêm lối tắt mù quyền.
function countUnguardedPageLinks(sampleOut) {
  const ROUTE = /(<Link\b[^>]*\bto=["'{`]+\/(wms|tms|hr|masterdata|external)\/|\bto:\s*['"`]\/(wms|tms|hr|masterdata|external)\/)/g
  const SKIP = /config[\\/]navigation\.ts$|config[\\/]mobileSurface\.ts$|layout[\\/](Sidebar|MobileNav|BottomNav)\.tsx$/
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    if (SKIP.test(f)) continue
    const src = readFileSync(f, 'utf8')
    if (/\b(can|canAccess|canAccessAny|canSeePath|useCanSeePath|canSeeNavItem|visibleEntries)\(/.test(src)) continue
    const lines = src.split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return
      const k = (line.match(ROUTE) ?? []).length
      if (k) { n += k; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`) }
    })
  }
  return n
}

// Đếm lời gọi hook DANH MỤC LỚN mà không khai `limit` (= kéo cả danh mục về trình duyệt).
// Chiến dịch 27/07 dọn Mã hàng nhưng bỏ sót VỊ TRÍ: 15/08 đo lại còn 6 màn nạp trọn vị trí của
// kho (Bàu Bàng 1.517 = 616KB/lần + BE quét InventoryEntry chunk 300 để tính used_slots).
// Hợp lệ khi có `limit` (typeahead) hoặc `ids` (tra nhãn giá trị đang chọn).
// Bỏ qua chính file định nghĩa hook; đọc cả khối tham số nhiều dòng (ngoặc cân bằng).
// MỘT symbol quét cho toàn app (components/shared/ScanIcon.tsx). Hai kiểu vi phạm:
//   a) dùng lại lucide `ScanLine`/`ScanBarcode`/`ScanQrCode` (3 tên này KHÔNG có nghĩa nào khác)
//   b) `QrCode` trên dòng nói về việc QUÉT (`Quét…`, `onScan`) — QrCode chỉ dành cho TEM QR
function countScanIconDivergence(sampleOut) {
  let n = 0
  for (const f of filesOf('frontend/src', ['.ts', '.tsx'])) {
    if (f.endsWith(`shared${sep}ScanIcon.tsx`)) continue
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\{\/\*)/.test(line)) return   // ghi chú (kể cả ghi chú JSX) không tính
      const raw = /\b(ScanLine|ScanBarcode|ScanQrCode)\b/.test(line)
      const qrAsScan = /\bQrCode\b/.test(line) && /Quét|onScan|handleScan/.test(line)
      if (raw || qrAsScan) { n++; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`) }
    })
  }
  return n
}

/**
 * Trang chi tiết mở bằng id KHÔNG CÒN (link cũ / bản ghi vừa bị xoá) phải cho người dùng lối ra.
 *
 * Bắt khối `return` sớm có câu "không tìm thấy / đã bị xoá / link đã cũ" mà TRỌN khối không chứa
 * `<Link` (mẫu chuẩn: câu tiếng Việt + `<Link to="/…">← Về …</Link>`). Chỉ soi `frontend/src/pages`
 * — form/dialog báo lỗi tại chỗ thì đã có nút Đóng của chính nó, không phải ngõ cụt.
 * `navigate(...)` trong cùng khối cũng được chấp nhận (trang tự quay về danh sách).
 */
function countDeadEndReturns(sampleOut) {
  const MSG = /không tìm thấy|đã bị xóa|đã bị xoá|link đã cũ|không tồn tại/i
  // CHỈ xét lối thoát sớm "không có bản ghi": `if (isError …) return` / `if (!order) return` …
  // (không đụng dropdown "Không tìm thấy", banner lỗi trong form, hay nhánh xử lý ảnh).
  // `return` phải TRẢ VỀ GIAO DIỆN ngay trên dòng guard (`return (` hoặc `return <div…>`) — đó mới
  // là màn hình người dùng nhìn thấy; `if (!order) return` trần bên trong một hàm xử lý không tính.
  const GUARD = /\bif\s*\([^)]*(isError|isNotFound|notFound|![A-Za-z_$]*(order|gdo|data|plan|sheet|entry|record|voucher|run|task)\b)[^)]*\)\s*return\s*(\(|<)/i
  let n = 0
  for (const f of filesOf('frontend/src/pages', ['.tsx'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
      if (!GUARD.test(line)) return
      // Khối = ĐÚNG câu trả về này: một dòng nếu JSX đóng ngay trên dòng đó, ngược lại gom tới khi
      // ngoặc cân bằng (tối đa 14 dòng). Gom bừa 14 dòng sẽ lấn sang thân trang bên dưới — nơi
      // gần như luôn có `navigate(` — và luật tự vô hiệu hoá chính nó (đo 06/09 khi nghiệm thu).
      let block = line
      if (!/<\/\w[^>]*>\s*$/.test(line)) {
        let depth = 0
        for (let k = i; k < Math.min(i + 14, lines.length); k++) {
          if (k > i) block += '\n' + lines[k]
          for (const c of lines[k]) { if (c === '(') depth++; else if (c === ')') depth-- }
          if (k > i && depth <= 0) break
        }
      }
      if (!MSG.test(block)) return
      if (/<Link\b|navigate\s*\(|<a\s+href|to=["'`]\//.test(block)) return
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
    })
  }
  return n
}

// HOOK GỌI SAU LỆNH RETURN SỚM — luật React lúc CHẠY, tsc và eslint hiện tại KHÔNG bắt.
// Đo thật 10/09: `useDirectedBoard` + `useMemo` của trang chuyến bị đặt DƯỚI `if (isLoading || !gdo)
// return <skeleton/>`. Lần render đầu chuyến chưa về nên hàm thoát sớm; lần sau chạy tiếp và gọi
// THÊM hook ⇒ "Rendered more hooks than during the previous render" ⇒ TOÀN BỘ trang chuyến TRẮNG
// (mọi chuyến, không riêng chuyến nào), trong khi tsc/build/QA API đều xanh — chỉ mở trang mới thấy.
// Nhận diện theo lối viết 2-space của repo: thân hàm ở 2 space, `return` trong nhánh `if` top-level
// (thụt ≥4) là return SỚM; sau đó bất kỳ lời gọi `useXxx(` nào cũng là vi phạm.
/**
 * VIỆC NỀN ghi lỗi với status 500 CỨNG — quá tải bị xử như app hỏng ⇒ digest dựng cờ đỏ và GỬI EMAIL
 * trong khi app vẫn chạy. Đo thật 15/09: rule EXPIRY chạm trần câu lệnh lúc bộ kiểm chạy ⇒ 2 dòng
 * `ALERT_RULE_FAILED` 500. Đường đi qua `fail()` đã dịch 57014 → 503 từ 07/09; đường NỀN thì chưa,
 * nên luật phải gác riêng: dùng `recordBackgroundFailure(...)` (tự phân biệt quá tải/hỏng thật).
 * Miễn trừ: chính `utils/response.ts` (nơi định nghĩa) và lưới cuối `app.ts` (UNCAUGHT = hỏng thật).
 */
/**
 * NHÓM CẤU HÌNH CÙNG KHU VỰC PHẢI ĐỨNG LIỀN NHAU, KHU VỰC THEO THỨ TỰ CỐ ĐỊNH XUẤT → NHẬP (user chốt 16/09:
 * "đưa các hạng mục setting giống nhau về 1 khu vực — rule phải là theo khu vực kể cả khi xoá, thêm mới").
 * Đo 16/09: form Kho có XUẤT · XUẤT · [XUẤT×3 · NHẬP×2 trong StrategyFields] · XUẤT (Quy định date theo
 * khách hàng) — nhóm XUẤT mới thêm 11/09 rơi xuống dưới hai nhóm NHẬP vì ai viết sau cứ nối vào cuối.
 * Quét theo TỪNG FILE .tsx: chuỗi khu vực theo thứ tự xuất hiện của `area="XUẤT"|"NHẬP"` (SettingsGroup)
 * và của hai component chiến thuật (`<OutboundStrategyFields` = XUẤT · `<InboundStrategyFields` = NHẬP ·
 * `<StrategyFields` = XUẤT rồi NHẬP). Vi phạm = một khu vực xuất hiện lại sau khi đã sang khu vực khác,
 * hoặc NHẬP đứng trước XUẤT. Mỗi FORM một chuỗi: hai form trong cùng file được tách bằng dòng `</FormSheet>`.
 */
function countSettingsAreaInterleaved(sampleOut) {
  const ORDER = ['XUẤT', 'NHẬP']
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const rel = f.slice(ROOT.length + 1).replace(/\\/g, '/')
    const src = readFileSync(f, 'utf8')
    if (!/area="(XUẤT|NHẬP)"|StrategyFields/.test(src)) continue
    for (const [fi, form] of src.split(/<\/FormSheet>/).entries()) {
      const seq = []
      const re = /area="(XUẤT|NHẬP)"|<(Outbound|Inbound)?StrategyFields\b/g
      let m
      while ((m = re.exec(form)) !== null) {
        if (m[1]) seq.push(m[1])
        else if (m[2] === 'Outbound') seq.push('XUẤT')
        else if (m[2] === 'Inbound') seq.push('NHẬP')
        else seq.push('XUẤT', 'NHẬP')
      }
      const compact = seq.filter((a, i) => a !== seq[i - 1])   // gộp liền kề cùng khu
      const bad = compact.some((a, i) => compact.indexOf(a) !== i)                 // khu quay lại
        || compact.some((a, i) => i > 0 && ORDER.indexOf(a) < ORDER.indexOf(compact[i - 1]))  // NHẬP trước XUẤT
      if (bad) {
        n++
        if (sampleOut && sampleOut.length < 5) sampleOut.push(`${rel} (form #${fi + 1}): ${seq.join(' → ')}`)
      }
    }
  }
  return n
}

// CỬA CHUYỂN Ô PALLET MÀ KHÔNG GHI SỔ (18/09) — lớp lỗi "hai cửa cùng một sổ mà khác luật".
// 17/09 dựng `services/palletMoveLog.ts` với lời hứa "MỌI cửa đổi ô của pallet gọi CHUNG hàm này",
// nhưng chỉ nối 3 cửa. Đo 18/09: 5 cửa gọi RPC chuyển ô, 2 cửa KHÔNG ghi dòng nào —
//   · outboundController — chỗ đặt PHẦN DƯ khi quét xuất (pallet bị "mổ" rồi mang sang ô khác)
//   · fillController     — quét thực hiện lệnh fill (hạ pallet từ kệ xuống ô nhặt lẻ)
// tức đúng hai lần chuyển ô THƯỜNG XUYÊN NHẤT trong ca lại vắng mặt khỏi sổ. Ratchet cũ
// `location_write_without_move_rpc` chỉ hỏi "có đi qua RPC không", KHÔNG hỏi "có để lại vết không"
// ⇒ lưới thủng đúng chỗ có bug. Cả hai RPC đều KHÔNG tự ghi `StocktakeLog` (đã soi prosrc).
// Baseline 0: file nào gọi RPC chuyển ô thì phải gọi `logPalletMoves` trong CHÍNH file đó.
// Cửa THỨ SÁU lộ ra ngay sau khi vá 5 cửa đầu: `palletOpsController` DỒN pallet kéo tem con sang ô
// của tem đích bằng cách ghi THẲNG `location_id` (không qua RPC) ⇒ bản ratchet đầu, vốn chỉ soi lời
// gọi RPC, không nhìn thấy. Nên câu hỏi phải là "cửa này có ĐỔI Ô pallet không", không phải "cửa này
// có gọi RPC không" — bắt cả hai hình dạng.
function countMoveWithoutLedger(sampleOut) {
  let n = 0
  // `movePalletsChecked(` (services/palletMove, 14/12) cũng là một lần đổi ô: helper chỉ KIỂM + CHUYỂN, sổ do cửa gọi ghi.
  const MOVE_RPC = /rpc\(\s*['"](move_pallets_to_location|fill_scan_apply)['"]|\bmovePalletsChecked\s*\(/
  // ghi thẳng cột: `.update({ … location_id: … })` trên InventoryEntry
  const RAW_WRITE = /\.update\(\s*\{[^}]*\blocation_id\s*:/
  // dòng ghi RÕ bảng khác InventoryEntry thì không phải đổi ô pallet (27/12: vị trí DỰ KIẾN của dòng lô Nhập upload, pallet chưa vào tồn)
  const OTHER_TABLE = /\.from\(\s*['"](?!InventoryEntry['"])/
  for (const f of filesOf('backend/src', ['.ts'])) {
    const rel = f.slice(ROOT.length + 1).replace(/\\/g, '/')
    if (rel === 'backend/src/services/palletMoveLog.ts' || rel === 'backend/src/services/palletMove.ts') continue
    const src = readFileSync(f, 'utf8')
    const lines = src.split(/\r?\n/)
    const hit = lines.findIndex(l => !/^\s*(\/\/|\*|\/\*)/.test(l) && (MOVE_RPC.test(l) || (RAW_WRITE.test(l) && !OTHER_TABLE.test(l))))
    if (hit < 0) continue
    if (/\blogPalletMoves\s*\(/.test(src)) continue
    n++
    if (sampleOut && sampleOut.length < 5) sampleOut.push(`${rel}:${hit + 1}`)
  }
  return n
}

// Hook đọc nhận tham số TUỲ CHỌN (`params?:`) mà không có `enabled` ⇒ người gọi truyền `undefined` với nghĩa "chưa cần" thì
// hook vẫn gọi, và gọi KHÔNG bộ lọc = tải cả bảng. Lỗi thật 15/12: `useGDOs(undefined)` ở trang chi tiết chuyến tải toàn bộ chuyến mọi kho.
// Còn lại (baseline) là hook danh mục nhỏ mà "không tham số = lấy hết" là chủ ý (useVehicleModels ở Cài đặt) hoặc luôn được truyền bộ lọc.
function countOptionalParamsQueryAlwaysOn(sampleOut) {
  const f = join(ROOT, 'frontend', 'src', 'api', 'hooks.ts')
  const src = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
  const re = /export function (use\w+)\(params\?:[^\n]*\n([\s\S]*?)\n}\n/g
  let n = 0, m
  while ((m = re.exec(src)) !== null) {
    if (!/useQuery\(/.test(m[2]) || /enabled\s*[:,]/.test(m[2])) continue
    n++
    if (sampleOut && sampleOut.length < 5) sampleOut.push(`frontend/src/api/hooks.ts: ${m[1]}`)
  }
  return n
}

function countBackgroundError500(sampleOut) {
  let n = 0
  const SKIP = ['backend/src/utils/response.ts', 'backend/src/app.ts']
  for (const f of filesOf('backend/src', ['.ts'])) {
    const rel = f.slice(ROOT.length + 1).replace(/\\/g, '/')
    if (SKIP.includes(rel)) continue
    const src = readFileSync(f, 'utf8')
    // gọi recordServerError(...) mà đối số status là literal 500 (có thể xuống dòng)
    const re = /recordServerError\s*\(\s*'be'\s*,[\s\S]{0,400}?,\s*500\s*,/g
    let m
    while ((m = re.exec(src)) !== null) {
      n++
      if (sampleOut && sampleOut.length < 5)
        sampleOut.push(`${rel}:${src.slice(0, m.index).split(/\r?\n/).length}`)
    }
  }
  return n
}

/** Phần đứng SAU `if (…)` trên cùng dòng, ở mức thụt 2 dấu cách của thân hàm component.
 *  null = dòng này không phải mở đầu một `if` · '(' = điều kiện chưa đóng (thân ở dòng sau)
 *  '' = đóng rồi mà không có gì theo sau (thân ở dòng sau) · '{' = mở khối · còn lại = câu lệnh MỘT DÒNG. */
function ifTailOf(line) {
  const m = line.match(/^ {2}if\s*\(/)
  if (!m) return null
  let d = 0, i = m[0].length - 1
  for (; i < line.length; i++) {
    if (line[i] === '(') d++
    else if (line[i] === ')' && --d === 0) break
  }
  return d !== 0 ? '(' : line.slice(i + 1).trim()
}

function countHookAfterEarlyReturn(sampleOut) {
  const HOOK = /(?:^|[\s=({,])use[A-Z]\w*\s*\(/
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    let inFn = false, earlyAt = 0, inIf = false
    lines.forEach((line, i) => {
      if (/^(export default function|export function|function)\s+[A-Z]/.test(line)) { inFn = true; earlyAt = 0; inIf = false; return }
      if (!inFn) return
      if (/^\}/.test(line)) { inFn = false; return }
      // ⚠ `if (cond) foo()` MỘT DÒNG không mở khối nào. Bản cũ bật `inIf` cho MỌI dòng bắt đầu bằng
      // `  if (`, mà cờ đó chỉ tắt khi gặp `  }` — thứ một-dòng không bao giờ có ⇒ cờ kẹt bật tới hết
      // hàm, rồi `return` thụt ≥4 dấu cách của một callback (useMemo, map, sort…) bị đọc thành RETURN
      // SỚM và mọi hook sau đó đều đỏ. Đo 24/09 ở Dispatch.tsx: 5 vi phạm ma, 0 cái là lỗi thật —
      // cổng kêu oan thì người ta học cách bỏ qua cổng. Nay chỉ bật `inIf` khi thân if nằm ở DÒNG SAU.
      if (!earlyAt) {
        const tail = ifTailOf(line)
        // mở khối, hoặc điều kiện/thân còn ở dòng sau ⇒ vẫn theo dõi; CÓ câu lệnh ngay sau `)` ⇒ hết.
        if (tail !== null) inIf = tail === '' || tail === '{' || tail === '('
      }
      if (inIf && /^\s{4,}return\b/.test(line)) { earlyAt = i + 1; inIf = false }
      if (inIf && /^ {2}\}/.test(line)) inIf = false
      if (!earlyAt && /^ {2}if\s*\(.*\)\s*return\b/.test(line)) earlyAt = i + 1
      if (earlyAt && HOOK.test(line) && !/^\s*(\/\/|\*)/.test(line)) {
        n++
        if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1} (return sớm dòng ${earlyAt})`)
      }
    })
  }
  return n
}

/**
 * Badge %Date phải luôn nhận CẢ mức kế thừa từ SAP (`date_required`).
 *
 * Bug 10/09: dòng có `date_required` (cột "Date (%)" của VL06O) được bộ sinh việc coi là ĐÃ CHỐT và
 * chia hàng theo mức đó, ô tổng/bộ lọc cũng đếm là "Đã chốt" — nhưng badge trên bảng vẫn ghi "Chưa
 * chốt" vì `date_rule` là null. Một màn hình kể hai câu chuyện trái ngược. Gọi `dateRuleLabel` mà
 * quên tham số thứ ba là dựng lại đúng mâu thuẫn đó.
 */
function countDateRuleLabelMissingSap(sampleOut) {
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/export function dateRuleLabel/.test(line)) return
      for (const m of line.matchAll(/dateRuleLabel\(([^)]*)\)/g)) {
        let depth = 0, commas = 0
        for (const ch of m[1]) {
          if ('([{'.includes(ch)) depth++
          else if (')]}'.includes(ch)) depth--
          else if (ch === ',' && depth === 0) commas++
        }
        if (commas < 2) {
          n++
          if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
        }
      }
    })
  }
  return n
}

/**
 * ĐỘNG CƠ KHÔNG CÓ CÔNG TẮC — hook MUTATION khai trong `api/hooks.ts` mà KHÔNG màn nào gọi.
 *
 * Đường ghi đủ cả route + quyền + hook nhưng người dùng KHÔNG có nút nào bấm ⇒ tính năng chỉ mở
 * được bằng cách gọi API tay. Dính HAI LẦN trong hai ngày: cờ `work_mode` (đợt 1c ra máy mà quên ô
 * chọn — user hỏi mới lộ) và `useReplanGdo` (chuyến đang xuất 0 việc, không có cửa phục hồi nào).
 * tsc không bắt được vì hook được EXPORT nên "có người dùng" về mặt kiểu.
 * Chỉ đếm hook MUTATION (nút bấm); hook đọc có thể dùng gián tiếp qua queryKey nên bỏ qua.
 */
function countMutationHookWithoutButton(sampleOut) {
  const HOOKS_FILE = join(ROOT, 'frontend/src/api/hooks.ts')
  let src = ''
  try { src = readFileSync(HOOKS_FILE, 'utf8') } catch { return 0 }
  const names = [...src.matchAll(/export function (use[A-Za-z0-9_]+)/g)].map(m => m[1])
  const muts = names.filter(n => {
    const i = src.indexOf(`export function ${n}`)
    const end = src.indexOf('\nexport ', i + 10)
    return /useMutation\(/.test(src.slice(i, end < 0 ? undefined : end))
  })
  const all = filesOf('frontend/src', ['.ts', '.tsx'])
    .filter(f => f !== HOOKS_FILE)
    .map(f => readFileSync(f, 'utf8')).join('\n')
  let n = 0
  for (const name of muts) {
    if (new RegExp(`\\b${name}\\b`).test(all)) continue
    n++
    if (sampleOut && sampleOut.length < 8) sampleOut.push(`api/hooks.ts: ${name} — không màn nào gọi`)
  }
  return n
}

// Màn nào ĐỌC danh mục vị trí (bất kể để chọn hay để lọc) thì phải có nút quét tem vị trí.
// Đếm theo FILE, không theo dòng: 1 file thiếu = 1 vi phạm, đủ để CI chặn mà không nhiễu.
function countLocPickerWithoutScan(sampleOut) {
  const HOOKS = /\b(useLocationsReal|usePickFaceLocations|useLocationsByFlag|useLocationsFull|useLocationsPaged)\s*\(/
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const src = readFileSync(f, 'utf8')
    if (!HOOKS.test(src)) continue
    if (src.includes('LocationScanButton')) continue
    n++
    if (sampleOut && sampleOut.length < 5) sampleOut.push(f.slice(ROOT.length + 1))
  }
  return n
}

function countCatalogueFullLoad(sampleOut) {
  // [mẫu gọi, chữ nào trong đối số chứng tỏ đã thu hẹp]. 28/11 (đo hạn mức): thêm danh mục XE (~950 xe ≈ 330 KB) và lời gọi
  // THẲNG `apiClient.get('<danh mục>')` — trang Đăng ký cổng tự gọi `apiClient.get('/tms/vehicles')` không tham số, đi vòng qua
  // hook nên luật cũ (chỉ soi useLocationsReal / useMaterials) không thấy, và mỗi lần mở trang tải cả đội xe chỉ để dựng ô chọn.
  const PATTERNS = [
    ['useLocationsReal\\s*\\(', /\b(limit|ids)\b/],
    ['useMaterials\\s*\\(', /\b(limit|ids)\b/],
    ['useTmsVehicles\\s*\\(', /\b(limit|ncc_id)\b/],          // xe của MỘT ĐVVT là tập nhỏ; không lọc ĐVVT = cả đội xe
    ["apiClient\\.get\\(\\s*['\"`]/(tms/vehicles|masterdata/materials|masterdata/locations)['\"`]", /\b(limit|ids|search|page|ncc_id|ncc_ids)\b/],
  ]
  let n = 0
  for (const f of filesOf('frontend/src', ['.ts', '.tsx'])) {
    if (f.endsWith(`api${sep}hooks.ts`)) continue
    const src = readFileSync(f, 'utf8')
    for (const [pat, narrowed] of PATTERNS) {
      const re = new RegExp(`\\b${pat}`, 'g')
      let m
      while ((m = re.exec(src))) {
        // đối số = từ dấu "(" mở của lời gọi tới dấu ")" khớp
        let i = src.indexOf('(', m.index) + 1, depth = 1
        while (i < src.length && depth > 0) {
          if (src[i] === '(') depth++
          else if (src[i] === ')') depth--
          i++
        }
        const args = src.slice(m.index, i)
        if (narrowed.test(args)) continue
        n++
        if (sampleOut && sampleOut.length < 5)
          sampleOut.push(`${f.slice(ROOT.length + 1)}:${src.slice(0, m.index).split('\n').length}`)
      }
    }
  }
  return n
}

// Đếm cặp `X_COLS` (mảng cột) ↔ `X_COL_DEFAULTS` (mảng độ rộng) LỆCH SỐ PHẦN TỬ.
// Bảng Manhattan dùng <colgroup> + table-fixed: thiếu 1 số thì MỌI cột từ đó trở đi ăn nhầm độ rộng
// của cột bên cạnh, cột cuối rộng `undefined` (bóp về 0) và totalWidth cộng thiếu → kéo giãn cột
// cuối ra NaN. Không có lỗi biên dịch, không có cảnh báo — chỉ nhìn mới thấy (bug thật 03/08: thêm
// cột "Cửa booking" mà quên thêm số). Đếm bằng cách so số phần tử, không heuristics mờ.
function countColWidthMismatch(roots, sampleOut) {
  let n = 0
  for (const root of roots) {
    for (const f of filesOf(root, ['.tsx', '.ts'])) {
      const src = readFileSync(f, 'utf8')
      for (const m of src.matchAll(/const (\w+)_COLS\b[^=]*=\s*\[([\s\S]*?)\n\]/g)) {
        const cols = (m[2].match(/\bid:\s*['"]/g) ?? []).length
        if (!cols) continue
        const dm = src.match(new RegExp(`const ${m[1]}_COL_DEFAULTS\\s*=\\s*\\[([^\\]]*)\\]`))
        if (!dm) continue
        const widths = dm[1].split(',').map(x => x.trim()).filter(Boolean).length
        if (cols !== widths) {
          n++
          if (sampleOut && sampleOut.length < 5)
            sampleOut.push(`${f.slice(ROOT.length + 1)} — ${m[1]}_COLS có ${cols} cột nhưng ${m[1]}_COL_DEFAULTS có ${widths} số`)
        }
      }
    }
  }
  return n
}

// ── Các luật — mỗi luật là 1 phép đếm thuần văn bản, KHÔNG heuristics mờ (mờ = báo oan = bị tắt) ──
/**
 * `round(<biểu thức>, n) / <mẫu số>` — LÀM TRÒN TỬ SỐ RỒI MỚI CHIA.
 * Đặt lệch một dấu ngoặc là phép làm tròn mất tác dụng hoàn toàn: tử số thường đã là số nguyên nên
 * `round(…, 1)` không đổi gì, rồi chia xong ra 16-18 chữ số thập phân. Bắt được 30/08 ở 5 ô phần
 * trăm của `service_level` (2/3 chuyến đúng hạn trả `66.6666666666666667` thay vì `66.7`).
 * Giao diện che được bằng `.toFixed(1)` nên lỗi sống rất lâu — phải bắt ở NGUỒN.
 * Khớp ngoặc thật (không phải regex thuần) để `round(a / b, 3)` — chia BÊN TRONG, hoàn toàn đúng —
 * không bị báo oan.
 */
function roundBeforeDivide(line) {
  if (/^\s*--/.test(line)) return false             // dòng chú thích: bản vá cần TRÍCH lại dạng sai để giải thích
  for (let i = line.search(/\bround\s*\(/i); i >= 0;) {
    let d = 0, j = line.indexOf('(', i)
    for (; j < line.length; j++) {
      if (line[j] === '(') d++
      else if (line[j] === ')' && --d === 0) break
    }
    if (d !== 0) return false                       // ngoặc vắt sang dòng khác — bỏ qua, không đoán
    if (/^\s*\//.test(line.slice(j + 1))) return true
    const rest = line.slice(j + 1)
    const k = rest.search(/\bround\s*\(/i)
    i = k < 0 ? -1 : j + 1 + k
  }
  return false
}

const RULES = [
  // 25/11 (dọn secret): repo PUBLIC ⇒ không file nào được ghi thẳng mật khẩu / chuỗi kết nối DB có mật khẩu / mật khẩu đăng nhập làm giá trị
  // dự phòng. Lần lộ thật: 8 script QA để sẵn mật khẩu admin staging dạng `QA_ADMIN_PASSWORD || '…'` (nằm trong lịch sử từ 07/2026).
  // Secret đọc từ biến môi trường / backend/.env (gitignored); MCP postgres đi qua scripts/mcp/postgres-mcp.mjs. Baseline 0.
  {
    key: 'secret_literal_in_repo',
    label: 'mật khẩu / chuỗi kết nối DB có mật khẩu / mật khẩu đăng nhập dự phòng ghi thẳng trong file của repo (repo PUBLIC) — đọc từ biến môi trường hoặc .env',
    count: (s) => countMatches(['backend/src', 'frontend/src', 'scripts', 'api'], ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml'],
      (line) => /postgres(ql)?:\/\/[^:/\s"'`]+:(?!\[|\$\{|<|\*)[^@\s"'`]{6,}@/.test(line)
        || /\b[A-Z_]*(PASSWORD|SECRET|SERVICE_ROLE_KEY)\b[^=]*\|\|\s*['"`][^'"`\s]{4,}['"`]/.test(line), s),
  },
  // Chuyến sang "Đang xuất" CHỈ qua startGDO / 2 đường Xuất luôn / uncomplete — vì startGDO là nơi duy nhất
  // chấp hành 3 rule (cổng · cân · CỬA có sức chứa xe, 09/09). Viết thêm một chỗ `status: 'IN_PROGRESS'` là
  // mở đường "Đang xuất" không qua rule nào (bug 01/08 PATCH status tự do đã bịt; ratchet gác không tái sinh).
  // Baseline 8 (đều trong outboundController): 4 điểm CHUYẾN = quickExportGDO · quickExportExistingGDO · startGDO ·
  // uncompleteGDO, + 4 điểm dòng hàng/DO đi kèm (item/DO status theo chuyến). Mẫu bắt rộng có chủ đích: thêm bất kỳ
  // chỗ nào là phải giải thích trước khi nâng baseline.
  // 10/12 (rà Gemini IN-05): cấp số phiếu bằng cách đọc TRẦN mọi mã cùng tiền tố rồi tự lấy max ⇒ PostgREST cắt 1.000 dòng
  // ⇒ kho > 1.000 phiếu / ngày trùng mã mãi, kẹt 409 (staging đã 555 phiếu / ngày). Có 6 bản chép tay. Đọc max số qua
  // utils/codeSeq (maxSeqFor) hoặc fetchAllRowsParallel trên cùng dòng. Baseline 0.
  {
    key: 'seq_code_read_unpaged',
    label: 'đọc mọi mã cùng tiền tố `.ilike(\'…_code\', `${prefix}%`)` không phân trang để cấp số kế tiếp — dùng maxSeqFor (utils/codeSeq)',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\.ilike\('\w*_code',\s*`\$\{\w+\}%`\)/.test(line) && !/fetchAllRowsParallel|fetchUpTo|\.limit\(|\.maybeSingle\(/.test(line), s),
  },
  {
    key: 'tms_scope_copy',
    label: 'controller TMS tự viết lại phạm vi kho (`function scopeWhIds` / `req.user?.warehouse_scope === \'NATIONAL\' ? null`) — dùng tmsScopeWhIds / tmsWhAllowed (utils/tmsScope)',
    count: (s) => countMatches(['backend/src/controllers/tms'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && (/function scopeWhIds\(/.test(line) || /warehouse_scope === 'NATIONAL' \? null/.test(line)), s),
  },
  {
    key: 'limit_1000_silent_cap',
    label: '`.limit(1000)` trong backend — đúng bằng trần PostgREST ⇒ tập lớn hơn bị cắt ngầm, code tưởng đã đủ (rà Gemini ST-19: thu khung sơ đồ kho bỏ sót vị trí tràn khung). Cần đủ tập thì fetchAllRowsParallel / RPC; chỉ cần mẫu thì đặt trần nhỏ có chủ đích',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\.limit\(1000\)/.test(line), s),
  },
  {
    key: 'limit_over_cap_lie',
    label: '`.limit(N)` với N > 1000 trong backend — PostgREST vẫn cắt ngầm ở ~1.000 dòng nên con số ghi trong code là lời nói dối: tưởng đọc tới N mà chỉ nhận 1.000 (rà Gemini ST-47: cờ requires_ncc khai riêng theo kho 765 dòng, sắp vượt). Cần đủ tập thì fetchAllRowsParallel / fetchAllByIdChunks / RPC',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\.limit\((1[0-9]{3}|[2-9][0-9]{3}|[1-9][0-9]{4,})\)/.test(line) && !/\.limit\(1000\)/.test(line), s),
  },
  {
    key: 'odflags_without_own_trips',
    label: 'gọi odFlags(…, [] , …) — bỏ trống Số xe của mình ⇒ OD của chính xe bị coi là "đã ở Kế hoạch xuất" và bỏ qua cờ SAP sửa (rà Gemini SAP-03)',
    count: (s) => countMatches(['backend/src/controllers/tms'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /odFlags\([^,()]+,\s*\[\]/.test(line), s),
  },
  {
    key: 'settings_area_interleaved',
    label: 'form cấu hình có nhóm cùng KHU VỰC (XUẤT/NHẬP) không đứng liền nhau hoặc NHẬP đứng trước XUẤT — nhóm mới nối vào cuối làm rối khu vực',
    count: countSettingsAreaInterleaved,
  },
  {
    key: 'optional_params_query_always_on',
    label: 'hook đọc có tham số tuỳ chọn mà không có `enabled` — người gọi truyền undefined ("chưa cần") thì hook vẫn gọi KHÔNG bộ lọc = tải cả bảng (useGDOs 15/12). Thêm enabled: params !== undefined',
    count: countOptionalParamsQueryAlwaysOn,
  },
  {
    key: 'background_error_500_hardcoded',
    label: 'việc NỀN ghi error_logs với status 500 cứng — quá tải bị xử như app hỏng ⇒ cờ đỏ + email báo oan; dùng recordBackgroundFailure()',
    count: countBackgroundError500,
  },
  {
    key: 'actor_column_from_body',
    label: 'cột vết (*_by / actor_id / counted_by) gán THẲNG từ trường của thân request — phải qua resolveActorId() để rơi về người đăng nhập khi client không gửi',
    // Lớp C31 đã nổ BỐN lần: `scanned_by` (17/09) · `actor_name` điều chỉnh tồn (18/09) ·
    // `ProductionImport.updated_by` (18/09, còn GHI NULL ĐÈ) · và 7 cửa còn lại của Tồn kho/Nhập kho
    // chỉ lộ ra khi user hỏi "còn gì chưa fix". Ba lần đầu đều vá thủ công rồi quên quét phần còn
    // lại — đúng lý do phải máy hoá. Form luôn gửi nên THỬ TAY KHÔNG BAO GIỜ THẤY; chỉ bundle cũ,
    // script, tích hợp mới lộ. Baseline 0.
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /\b(updated_by|created_by|actor_id|counted_by|scanned_by|stocktake_by|operated_by)\b\s*[:=]\s*(employee_id|req\.body|body)\b/.test(line), s),
  },
  {
    key: 'entry_decimal_beside_unit_label',
    label: 'số THÙNG THẬP PHÂN (qtyEntryText) in kèm nhãn đơn vị của MỘT mã — luật base-unit đòi qtyLabel "N thùng + M hộp"',
    // Lớp C2 tái phát 19/09 khi soi màn bằng vai thủ kho: cột "Vị trí lấy" in "76,438th" cho pallet
    // mà bảng Tối ưu tuyến in "76 thùng + 21 hộp"; dialog tra tồn in "16.345,667 thùng". 0,438 thùng
    // là 21 hộp — người kho không đọc ra được, và hai màn nói hai số cho cùng một pallet. qtyEntryText
    // CHỈ dành cho cột số hẹp có tiêu đề "Thùng" hoặc ô tổng cross-mã "SL (quy đổi)"; hễ đứng cạnh
    // nhãn đơn vị (qtyUnitLabel / chữ "th"/"thùng") là đang in số của một mã ⇒ phải qtyLabel. Baseline 0.
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && (/qtyEntryText\([^)]*\)[^\n]*qtyUnitLabel\(/.test(line) || /qtyEntryText\([^)]*\)\}\s*(th|thùng)\b/.test(line)), s),
  },
  {
    key: 'empty_row_centered_in_wide_td',
    label: 'dòng "trống" viết tay trong <td colSpan> — bảng rộng cuộn ngang thì câu chữ căn giữa nằm NGOÀI màn 360 px; dùng <TableEmptyRow>',
    // Đo 19/09 (vai thủ kho, 360 px): Fill hàng td rỗng rộng 1.646 px, Lịch sử chuyển vị trí 1.170 px ⇒
    // "Không mã nào thiếu…" đứng ở x≈820, người dùng thấy bảng TRẮNG. 12 trang cùng khuôn đã chuyển
    // sang components/shared/TableEmptyRow.tsx (sticky-left) — lượt 2 cùng ngày quét hết 56 dòng (kể cả
    // "Đang tải…" và khối nhiều dòng) nên baseline 0.
    // Bắt theo THẺ MỞ (`colSpan` + `text-center`), KHÔNG theo câu chữ: bản đầu bắt "Không/Chưa" trên cùng
    // dòng nên mù với khối viết nhiều dòng (tab Đề xuất Fill hàng, Quy định date, Cảnh báo) và cả dòng
    // "Đang tải…" — cùng bệnh "phép kiểm mù theo chiều" (07/09).
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line, f) => !/TableEmptyRow\.tsx$/.test(f) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /<(TableCell|td)\b[^>]*colSpan=\{[^}]+\}[^>]*\btext-center\b/.test(line), s),
  },
  {
    key: 'print_area_outside_portal',
    label: 'vùng in tem (.pl-print-area / .lc-print-area) viết tay — đặt trong khung trượt / hộp thoại thì bản in lệch phải và mất cột tem; dùng <PrintArea> (portal vào <body>)',
    // Lớp C120 (18/11): tem pallet của mẻ in từ khung trượt bên phải — CSS in đặt vùng in ở "left:0; top:0" của khối chứa gần
    // nhất, mà khung trượt (fixed + transform + overflow) LÀ khối chứa ⇒ bản in bắt đầu ở mép trái khung (giữa trang) và cột tem
    // bên phải bị cắt. components/shared/PrintArea.tsx vẽ vùng in thẳng vào <body> dù màn gọi in ở đâu. Baseline 0.
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line, f) => !/PrintArea\.tsx$/.test(f) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /<(?!PrintArea\b)\w+\b[^>]*className=[^>]*\b(pl|lc)-print-area\b/.test(line), s),
  },
  // ── ĐỒNG BỘ GIAO DIỆN module MỚI (25/09, user: "các module mới giao diện chưa đồng bộ, nút action khác các
  //    giao diện khác — xem skill có chưa, chưa có thì đồng bộ lại cả skill để từ nay không mắc"). Skill
  //    table-format ĐÃ có luật ActionCluster/StatusBadge/SettingsGroup mà Điều vận · Cước (23–24/09) vẫn lệch ⇒
  //    luật văn xuôi không tự thi hành. Ba chỗ lệch đếm được bằng máy thì khoá ratchet (nợ cũ dọn dần).
  {
    key: 'timed_server_poll',
    label: 'hỏi máy chủ theo giờ (refetchInterval / setInterval) — tab bỏ quên vẫn gọi Vercel cả đêm; dữ liệu mới đến qua realtime hoặc F5',
    // 10/12: Vercel gói Hobby khoá cả nhóm dự án lần hai. Chuông quét cảnh báo 10 phút / lần (~2 giây CPU), tải lại quyền
    // 5 phút / lần, và 14 danh sách tự làm mới 1–2 phút ⇒ một tab mở qua đêm tốn hàng nghìn lượt gọi. User chốt: chỉ cập nhật
    // khi F5 (cộng realtime). Được phép: đồng hồ trên màn (không gọi mạng) và dò bản mới (file tĩnh, bỏ qua khi tab ẩn).
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (line, f) => !/(ControlTower|Packing|AppUpdateButton)\.tsx$|[\\/]main\.tsx$/.test(f) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /\brefetchInterval\s*:|\bsetInterval\(/.test(line), s),
  },
  {
    key: 'shared_badge_fast_refetch',
    label: 'khoá "work-inbox" (số Việc trên thanh dưới, gắn ở MỌI trang) phải nằm trong SLOW_SHARED_KEYS của realtimeEvents.ts — gộp 1 giây là 300 máy gọi lại mỗi giây',
    // ST-13 (14/12): badge Hộp việc nhận tín hiệu từ 8 bảng nóng; gộp 1 giây ⇒ giờ cao điểm mỗi máy gọi lại ~mỗi giây.
    // Khoá chung của mọi máy phải gộp dài + lệch ngẫu nhiên (realtimeEvents.ts SLOW_SHARED_KEYS).
    count: () => {
      const src = readFileSync(join(ROOT, 'frontend', 'src', 'api', 'realtimeEvents.ts'), 'utf8')
      const m = src.match(/SLOW_SHARED_KEYS[^=]*=\s*\{([\s\S]*?)\n\}/)
      return m && /'work-inbox'\s*:/.test(m[1]) ? 0 : 1
    },
  },
  {
    key: 'raw_get_user_media',
    label: 'gọi getUserMedia thẳng — dùng openCameraStream (utils/cameraStream.ts), kẻo đổi tab lúc camera đang mở thì đèn webcam sáng mãi',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (line, f) => !/cameraStream\.ts$/.test(f) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) && /\.getUserMedia\(/.test(line), s),
  },
  {
    key: 'native_browser_dialog',
    label: 'gọi confirm()/alert()/prompt() của TRÌNH DUYỆT — dùng useConfirmDialog (components/shared/ConfirmDialog.tsx)',
    // Khung xám không theo giao diện app, PWA điện thoại kèm tên miền, và trình duyệt cho tích "chặn hộp
    // thoại của trang này" ⇒ từ đó confirm() trả false ÂM THẦM, nút bấm không làm gì. Điều vận dùng 6 cái
    // cho đúng bước không quay lại được (Xác nhận kế hoạch, ghi ĐVVT từ chối kèm lý do).
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line, f) => !/ConfirmDialog\.tsx$/.test(f) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /(^|[^.\w])(window\.)?(confirm|alert|prompt)\(/.test(line), s),
  },
  {
    key: 'mutate_call_swallows_error',
    label: 'gọi `mutate(x)` TRẦN (không onError / handlers, component không đọc `error`) — lỗi BE (422 chốt nghiệp vụ…) bị NUỐT IM LẶNG, phải hiện banner đỏ',
    // C108 (26/10): Hoàn thành phiếu nhập ở màn chi tiết gọi completeOrder(order.id) — chốt "hàng NPP chuyển về phải gắn lý do"
    // (422) và chốt chấm sao không hiện gì, phiếu cứ nằm nguyên. queryClient không có onError toàn cục. Đếm: bí danh
    // `const { mutate: X … } = useY()` (bỏ qua nếu cùng destructure `error`/`isError`), lời gọi X(…) MỘT đối số không chữ onError/onSettled.
    count: (s) => {
      let n = 0
      for (const f of filesOf('frontend/src', ['.tsx'])) {
        const src = readFileSync(f, 'utf8')
        const re = /const \{\s*mutate:\s*(\w+)([^}]*)\}\s*=\s*use\w+\(/g
        let m
        while ((m = re.exec(src))) {
          if (/\b(error|isError)\b/.test(m[2])) continue
          const name = m[1]
          for (let i = src.indexOf(name + '('); i >= 0; i = src.indexOf(name + '(', i + 1)) {
            if (/[\w.]/.test(src[i - 1])) continue
            let d = 0, j = i + name.length, twoArgs = false
            for (; j < src.length; j++) {
              const c = src[j]
              if ('({['.includes(c)) d++
              else if (')}]'.includes(c)) { d--; if (d === 0) break }
              else if (c === ',' && d === 1) twoArgs = true
            }
            if (twoArgs || /onError|onSettled/.test(src.slice(i, j))) continue
            n++
            if (s && s.length < 5) s.push(`${f.slice(ROOT.length + 1)}:${src.slice(0, i).split('\n').length}`)
          }
        }
      }
      return n
    },
  },
  {
    key: 'action_item_custom_fill',
    label: 'ActionItem tự tô NỀN MÀU riêng (className bg-*-600…) — nút chính dùng variant, không chế màu; một cụm một nút chính',
    // Điều vận 24/09: "Lập lại" xanh dương + "Xác nhận" xanh lá tự chế = màn duy nhất có hai nút chính hai màu.
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        // `.*` chứ không `[^}]*`: bản đầu dừng ở dấu } của ${…} trong tip template ⇒ mù đúng dòng Xác nhận cũ
        && /key: '[^']+'.*className: '[^']*\bbg-(green|blue|red|sky|amber|emerald|indigo|violet|orange)-[5-7]00/.test(line), s),
  },
  {
    key: 'list_table_not_resizable',
    label: 'bảng <Table> trong trang KHÔNG table-fixed — bảng nghiệp vụ dùng ResizableTable (kéo giãn cột + cột đầu sticky)',
    // Cước 23/09: 3.363 dòng cước trên <Table className="min-w-full"> — không kéo cột được, cột đầu trôi mất
    // khi cuộn ngang trên điện thoại, trong khi Điều vận làm cùng ngày thì đúng chuẩn. Bảng nhỏ trong dialog /
    // form nằm ở components/ nên không bị đếm.
    count: (s) => countMatches(['frontend/src/pages'], ['.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) && /<Table\b/.test(line) && !/table-fixed/.test(line), s),
  },
  {
    key: 'raw_table_outside_resizable',
    label: 'bảng <Table> thô (tự kéo cột / tự vẽ tiêu đề) ngoài ResizableTable.tsx — bảng nghiệp vụ MỚI phải dùng ResizableTable + ListFooter (luật C40); luật trên chỉ bắt thiếu table-fixed nên tab Mã dòng xe (components/) lọt lưới tới 03/10',
    // 03/10 (user: "khi tạo cái gì mới phải tuân thủ nguyên tắc CLAUDE.md về tạo bảng — tab Mã dòng xe không có"): tab viết 23/09 tự
    // kéo cột bằng useColumnResize + chân bảng tự vẽ, qua được `list_table_not_resizable` vì có table-fixed và vì luật đó chỉ quét
    // pages/. Đếm CẢ pages/ lẫn components/ (trừ chính ResizableTable); baseline = nợ cũ, code mới không được tăng.
    count: (s) => countMatches(['frontend/src/pages', 'frontend/src/components'], ['.tsx'],
      (line, file) => !/ResizableTable\.tsx$/.test(file ?? '') && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) && /<Table\b/.test(line), s),
  },
  {
    key: 'move_without_ledger',
    label: 'cửa ĐỔI Ô pallet (rpc move_pallets_to_location / fill_scan_apply, hoặc ghi thẳng location_id) mà không gọi logPalletMoves — pallet đổi chỗ không để lại vết trong sổ Chuyển vị trí',
    count: countMoveWithoutLedger,
  },
  {
    key: 'naive_db_timestamp_parse',
    // DB TRỘN HAI KIỂU CỘT: `Employee.created_at` · `GroupDeliveryOrder.started_at` ·
    // `InventoryEntry.import_date` là `timestamp WITHOUT time zone` (PostgREST trả chuỗi KHÔNG có
    // offset), còn `gate_registrations.entry_at` · `wms_tasks.claimed_at` thì CÓ. `new Date(chuỗi
    // không offset)` hiểu là GIỜ MÁY ⇒ đúng trên Vercel/runner (UTC), LỆCH 7 GIỜ trên máy ở VN.
    // Đo 27/09: chính chỗ này giết CI — tài khoản QA vừa cấp 0,6 giây bị đọc thành 7 giờ tuổi nên
    // `purgeOld()` xoá tài khoản của lượt CI ĐANG CHẠY mỗi khi có người chạy bộ QA tại máy ⇒
    // 401 "Tên đăng nhập hoặc mật khẩu không đúng" ⇒ job đỏ ⇒ email. Đi qua `utcMs()` là đúng cho
    // CẢ HAI kiểu cột (chỉ đắp `Z` khi chuỗi chưa có offset).
    key_note: 'dùng utcMs() của backend/src/utils/dates.ts (BE) hoặc scripts/qa/ci-account.mjs (script)',
    label: 'new Date() đọc thẳng cột thời gian của DB — cột `timestamp without time zone` không có offset nên bị hiểu theo GIỜ MÁY (lệch 7h ngoài UTC); dùng utcMs()',
    // backend/src + scripts/qa đã dọn về 0. Phần còn lại của baseline là NỢ CŨ bên frontend
    // (`InboundDetail` cửa sổ sửa pallet · `LotTrace` sắp xếp · `OutboundScanLog`) — trình duyệt của
    // kho cũng ở UTC+7 nên đọc lệch y hệt, nhưng đổi giờ ĐANG HIỂN THỊ là việc phải báo user trước,
    // không lặng lẽ sửa. Ratchet chặn ĐẺ THÊM; dọn dần khi đụng vào từng file.
    count: (s) => countMatches(['backend/src', 'scripts/qa', 'frontend/src'], ['.ts', '.tsx', '.mjs'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && !/utcMs\(/.test(line)
        && /new Date\(\s*[^)]*\.(created_at|updated_at|started_at|import_date|entry_at|exit_at|claimed_at|checked_at|scanned_at|lowered_at|moved_at|done_at|production_date)\b/.test(line), s),
  },
  {
    key: 'utc_slice_as_vn_day',
    // Cắt 10 ký tự đầu của một MỐC (ISO/timestamptz) là lấy ngày theo ĐỒNG HỒ UTC; đem so với
    // `todayVN()` (đồng hồ VN) thì từ 00:00 đến 07:00 giờ VN hai bên lệch nhau MỘT NGÀY.
    // Đo 27/09: `PATCH /tms/orders/:id` chặn `eta` kiểu này ⇒ bậc full chạy đêm đỏ hai đêm liền,
    // và điều vận ca đêm đặt ETA vài giờ tới bị báo "ngày quá khứ". Dùng `vnDayOf()` của utils/dates.
    label: 'so NGÀY UTC (slice(0,10) của một mốc) với ngày VN (todayVN) — lệch nhau 1 ngày trong khoảng 00:00–07:00 giờ VN; dùng vnDayOf()',
    // Bắt theo TOÁN HẠNG BỊ CẮT, không bắt theo phép so — vì bug hay viết thành hai bước
    // (`const d = String(eta).slice(0,10)` rồi dòng sau mới so). Tên mốc thời gian trong schema này
    // là `eta` hoặc đuôi `_at`; `delivery_date`/`export_date`… là NGÀY NGHIỆP VỤ, cắt 10 ký tự trên
    // chúng là vô hại nên KHÔNG bắt (bắt vào là lưới kêu oan rồi bị bỏ qua).
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /\b(?:eta|[A-Za-z]+_at)\b[^;]{0,40}?\.slice\(\s*0\s*,\s*10\s*\)/.test(line), s),
  },
  {
    key: 'hook_after_early_return',
    label: 'hook React gọi SAU lệnh return sớm — render đầu thoát sớm, render sau gọi thêm hook ⇒ TRẮNG TRANG (tsc không bắt được)',
    count: countHookAfterEarlyReturn,
  },
  // Baseline = 14 hook mutation cũ chưa nối nút (phần lớn là bản lẻ đã bị bản HÀNG LOẠT thay thế —
  // dead code có sẵn, luật CLAUDE.md #3 nói ghi chú chứ không tự xoá). Ratchet chặn ĐẺ THÊM:
  // viết route + quyền + hook rồi quên nút là CI đỏ ngay, không chờ user hỏi "cái này ở đâu?".
  {
    key: 'daterule_label_without_sap_level',
    label: 'gọi dateRuleLabel() thiếu mức kế thừa từ SAP (date_required) — badge ghi "Chưa chốt" trong khi bộ lọc/ô tổng đếm là ĐÃ CHỐT',
    count: countDateRuleLabelMissingSap,
  },
  {
    key: 'mutation_hook_without_button',
    label: 'hook MUTATION không màn nào gọi — đường ghi có route+quyền+hook nhưng người dùng KHÔNG có nút nào bấm (đã dính work_mode + useReplanGdo)',
    count: countMutationHookWithoutButton,
  },
  // Bảng Việc cần làm sắp xếp theo đường đi (xe đứng bãi → gần cửa → tầng cao), còn `seq` là số thứ
  // tự đếm theo TỪNG chuyến và một dòng bảng gom nhiều việc cùng ô (lấy min). In thẳng `seq` ra cột
  // STT ⇒ người đi theo thứ tự đọc ra 1, 2, 3, 5, 6 rồi lại 1, 2 của chuyến khác. Số thứ tự trên màn
  // phải đánh lại theo đúng trình tự dòng đang hiện (user nêu 10/09).
  {
    key: 'directed_seq_rendered_raw',
    label: 'in thẳng seq của việc ra cột STT — số nhảy cóc và lặp giữa các chuyến, người đi theo thứ tự hết tin vào thứ tự',
    count: (s) => countMatches(['frontend/src'], ['.tsx'], l => /\{\s*r\.seq\s*\}/.test(l) && !/^\s*\/\//.test(l), s),
  },
  {
    key: 'gdo_in_progress_written_directly',
    // Điểm thứ 9 (14/12, OUT-16): Cần xử lý → Áp SAP mở lại DO (không phải chuyến) khi SAP nâng số trên dòng đã xong — không phải Bắt đầu chuyến.
    label: "ghi status:'IN_PROGRESS' ngoài 9 điểm đã biết — Bắt đầu chuyến phải đi qua startGDO (rule cổng/cân/cửa)",
    count: (s) => countMatches(['backend/src'], ['.ts'], l => /status:\s*'IN_PROGRESS'/.test(l) && !/^\s*\/\//.test(l), s),
  },
  // Baseline 5 = 5 dòng trong `20260828d_service_level.sql`. File migration ĐÃ APPLY là lịch sử,
  // không sửa lại — bản vá nằm ở `20260830_service_level_fix.sql`. Ratchet gác code MỚI: viết thêm
  // một chỗ nữa là 6 → CI đỏ.
  {
    key: 'sql_round_before_divide',
    label: 'làm tròn TỬ SỐ rồi mới chia — round(x, n) / y khiến phép làm tròn vô tác dụng (ý định là round(x / y, n))',
    count: (s) => countMatches(['backend/migrations'], ['.sql'], roundBeforeDivide, s),
  },
  // `format('… LIKE %L', <giá trị người dùng>)` — %L chống TIÊM SQL nhưng KHÔNG đụng tới '%' và '_'
  // của chính LIKE: gõ '%%%%' là quét TRỌN kho, '_' (có khắp mã pallet V1) thành "1 ký tự bất kỳ" ⇒
  // gom nhầm lô trong hồ sơ THU HỒI. Vá 30/08 (20260830b) rồi 01/09 viết lại lot_trace ĐÁNH RƠI
  // escape — gói QA 07 đỏ lại trên CI đêm 01/09 (email báo lỗi tới user). Bug chết hai lần = ratchet:
  // giá trị ghép vào LIKE/ILIKE phải qua `like_esc(...)` (hàm SQL, 20260902) hoặc biến `v_like`.
  // Miễn: dòng chú thích; mẫu `to_char(…) || '_%'` (ký tự đại diện CÓ CHỦ ĐÍCH, không phải input).
  // Baseline 14 = các file migration cũ (lịch sử, không sửa) — chỉ cấm TĂNG.
  {
    key: 'sql_like_unescaped',
    label: "ghép giá trị vào LIKE/ILIKE qua format(%L) mà KHÔNG escape '%' '_' — phải dùng like_esc(...) / v_like (bug '%%%%' quét trọn kho, tái phát 01/09)",
    count: (s) => countMatches(['backend/migrations'], ['.sql'],
      l => /I?LIKE %L/.test(l) && !/^\s*--/.test(l) && !/like_esc\(|\bv_like\b|to_char\(/.test(l), s),
  },
  // `booked_count` là CACHE và DB KHÔNG có trigger nào — xoá dòng xe mà quên `recount_slot` là khung
  // giờ kẹt "Đầy" vĩnh viễn (đo thật 04/08). Mọi chỗ xoá mới PHẢI đi qua `deleteVehicleSlotsAndRecount`.
  // Baseline = 2: bookingGuards (chính helper) + vehicleSlotController.deleteVehicleSlot (đã recount tại chỗ).
  {
    key: 'vslot_delete_without_recount',
    label: 'xoá TmsVehicleSlot trực tiếp — phải dùng deleteVehicleSlotsAndRecount (không đếm lại = khung giờ kẹt "Đầy")',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      l => /from\('TmsVehicleSlot'\)[\s\S]*\.delete\(/.test(l), s),
  },
  // Tab Hệ thống (WMSSettings): mỗi ô cấu hình là 1 state `draftX`, nút Lưu sáng theo `const dirty = …`.
  // Thêm ô mới mà quên đưa `xDirty` vào dòng dirty ⇒ đổi riêng ô đó nút Lưu vẫn MỜ, người dùng
  // tưởng "không lưu được" (bug thật 02/09: cờ Chấm sao chuyến giao). Không lỗi biên dịch, tsc xanh.
  // Đếm số `draftX` không có `xDirty` trong dòng dirty. Baseline 0.
  {
    key: 'settings_draft_not_in_dirty',
    label: 'WMSSettings: state draftX có ô nhập nhưng xDirty KHÔNG nằm trong `const dirty =` — nút Lưu mờ khi chỉ đổi ô đó',
    count: (s) => {
      const f = join(ROOT, 'frontend/src/pages/wms/WMSSettings.tsx')
      const src = readFileSync(f, 'utf8')
      const dirtyLine = (src.match(/const dirty\s*=\s*([^\n]+)/) || [])[1] || ''
      let n = 0
      for (const m of src.matchAll(/const \[(draft(\w+)),\s*setDraft\w+\]/g)) {
        const low = m[2][0].toLowerCase() + m[2].slice(1)
        if (!new RegExp(`\\b${low}Dirty\\b`).test(dirtyLine)) {
          n++
          if (s && s.length < 5) s.push(`frontend/src/pages/wms/WMSSettings.tsx — ${m[1]} thiếu ${low}Dirty trong const dirty`)
        }
      }
      return n
    },
  },
  // Trang nhập thẳng trên màn mà không khai usePageDraft ⇒ hết phiên là mất phần đang gõ (C204, 23/12). Form trượt / hộp thoại tự đo rồi.
  {
    key: 'page_draft_not_held',
    label: 'trang có thay đổi chưa lưu (dirty) nhưng không khai usePageDraft / SettingSaveBar — hết phiên là mất phần đang gõ',
    count: (s) => {
      // GeoPicker nằm trong form; bàn Điều vận giữ bản sửa dở trên máy chủ
      const skip = /(GeoPicker|Dispatch)\.tsx$/
      let n = 0
      for (const f of walk(join(ROOT, 'frontend/src'), ['.tsx'])) {
        const src = readFileSync(f, 'utf8')
        if (skip.test(f) || !/const dirty\s*=|const \[dirty,/.test(src)) continue
        if (/usePageDraft\(|<SettingSaveBar|<(FormSheet|SheetContent|DialogContent|DetailSheet)\b/.test(src)) continue
        n++
        if (s && s.length < 5) s.push(f)
      }
      return n
    },
  },
  {
    key: 'col_defaults_length_mismatch',
    label: 'mảng cột và mảng độ rộng LỆCH số phần tử — cột lệch nhãn + cột cuối bóp về 0 (thêm cột phải thêm số)',
    count: (s) => countColWidthMismatch(['frontend/src'], s),
  },
  // Ngày xuất của chuyến SAP là dữ liệu BỊ ĐỘNG (user chốt 02/08): ô tích "chuyển ngày hàng loạt"
  // trên list Xuất phải loại chuyến SAP NGAY TỪ FE (BE đã chặn 422, nhưng để user tick rồi mới
  // báo lỗi là trải nghiệm sai). Quay lại `gdo.status === 'PENDING'` trần = mở lại cửa đó.
  {
    key: 'outbound_movedate_checkbox_ignores_origin',
    label: 'ô tích Chuyển ngày (list Xuất) bỏ qua origin — phải dùng canMoveDateOf để loại chuyến SAP',
    count: (s) => countMatches(['frontend/src/pages/wms/Outbound.tsx'], ['.tsx'],
      l => /checkable=\{canEditGdo && gdo\.status === 'PENDING'\}/.test(l), s),
  },
  // Kế hoạch xuất bị xóa ⇒ chuyến NGỪNG HOẠT ĐỘNG, KHÔNG xóa (user chốt 03/08: "chuyến hàng đó bên
  // Xuất sẽ không bị xóa mà vào trạng thái không hoạt động, chỉ xem được info — từ đó xem được lịch sử").
  // Nhánh emptyGcs của replanKhvcGroups từng DELETE thẳng GroupDeliveryOrder; quay lại là mất vết vĩnh viễn.
  {
    key: 'replan_hard_deletes_gdo',
    label: 'replan XÓA CỨNG chuyến khi kế hoạch hết dòng — phải đánh dấu plan_dropped (giữ chuyến để tra lịch sử)',
    count: (s) => countMatches(['backend/src/controllers/wms/outboundController.ts'], ['.ts'],
      l => /from\('GroupDeliveryOrder'\)\s*\.delete\(\)\s*\.eq\('id', g\.id\)/.test(l), s),
  },
  {
    key: 'as_any',
    label: '`as any` (BE+FE) — nợ cũ dọn dần khi đụng file, code MỚI cấm (CLAUDE.md)',
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'], l => l.includes('as any'), s),
  },
  {
    key: 'split_comma_controllers',
    label: "tự `.split(',')` trong controller — phải dùng parseListParam (utils/httpQuery); bug 29/07: `?codes=` rỗng dump cả danh mục 2,5MB",
    count: (s) => countMatches(['backend/src/controllers'], ['.ts'], l => l.includes(".split(',')") && !l.includes('parseListParam'), s),
  },
  {
    key: 'tolocaledatestring_no_tz',
    label: 'toLocaleDateString thiếu timeZone — ngày lệch theo giờ MÁY, phải Asia/Ho_Chi_Minh (CLAUDE.md)',
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'], l => l.includes('toLocaleDateString(') && !l.includes('timeZone'), s),
  },
  {
    key: 'band_label_thung_ton',
    label: `nhãn ô tổng cross-mã ghi "Thùng tồn"/"Tổng thùng" — phải QTY_CONVERTED_LABEL "SL (quy đổi)". Baseline 2 = cột per-MÃ ở OutboundDetail/LoosePickingDetail (tách Thùng/Hộp đúng luật base-unit, KHÔNG phải bug — đừng "dọn")`,
    count: (s) => countMatches(['frontend/src'], ['.tsx'], l => /label:\s*['"](Thùng tồn|Tổng thùng)['"]/.test(l), s),
  },
  // QUY CÁCH `cartons_per_pallet` LÀ SỐ **THÙNG** — mọi cột/biến số lượng trong app là **BASE**.
  // Điền quy cách thẳng vào chỗ base mà quên × units_per_carton là lỗi ÂM THẦM (không exception,
  // chỉ sai đúng bằng hệ số). Đo 06/09: Sổ đóng gói ghi 140 thay 6.720 với pallet không có tem in,
  // tab Sinh tem ghi 140 còn tab In lại ghi 6.720 ⇒ cùng một cột hai đơn vị, tổng sản lượng trang
  // thành phép cộng lẫn đơn vị và cờ "lệch SL sổ ↔ kho" báo oan pallet kho nhận ĐÚNG.
  // Mẫu đúng: `InboundScanSheet` (× qtyFactor) · `inboundController.suggested_cartons` (× qtyFactorOf).
  {
    key: 'cpp_used_as_base_qty',
    label: 'dùng quy cách `cartons_per_pallet` (THÙNG) làm số lượng BASE mà không × units_per_carton — ' +
           'phải nhân hệ số tại rìa (qtyFactor/qtyFactorOf/upc) như InboundScanSheet',
    // Chỉ bắt GÁN TRỰC TIẾP quy cách vào field mang nghĩa BASE — gán vào biến trung gian (`const cpp
    // = effCartonsPerPallet(...)`) rồi nhân sau là hợp lệ, bắt cả nó thì ratchet báo oan và bị vô hiệu.
    count: (s) => countMatches(['frontend/src', 'backend/src'], ['.ts', '.tsx'],
      l => /\b(cartons_imported|cartons_override|qty_cartons|suggested_cartons)\s*:[^;]*\bcartons_per_pallet\b/.test(l)
        && !/units_per_carton|qtyFactor|\bupc\b|qtyFromEntryBase/.test(l)
        && !/^\s*(\/\/|\*)/.test(l), s),
  },
  // 503 = quá tải / chưa sẵn sàng. Từ 06/09 message của 503 ĐI THẲNG tới người dùng (không bị che
  // như 500) — nhờ vậy câu "thu hẹp KHOẢNG NGÀY / chọn 1 Kho" mới tới nơi. Cái giá: nếu ai đó nhét
  // message THÔ của Supabase vào một 503 thì tên bảng/cột/constraint lộ ra client. 26 chỗ trả 503
  // hiện đều là chuỗi tự soạn — luật này giữ nguyên trạng đó.
  {
    key: 'raw_error_in_soft_5xx',
    label: 'trả 503 kèm message THÔ của lỗi (err.message) — 503 KHÔNG bị che nên sẽ lộ schema; ' +
           'hãy soạn câu tiếng Việt cho người dùng (mẫu QUERY_TIMEOUT_MSG)',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      l => /\b503\b/.test(l) && /\b(err|error|e)\d*\??\.message\b/.test(l) && !/^\s*(\/\/|\*)/.test(l), s),
  },
  // 03/10: `fail(res, String(e))` CHUỖI HOÁ đối tượng lỗi ⇒ mất mã Postgres: rào DB 23505 "OD_ALREADY_PLANNED: …" thành 500,
  // statement timeout thành 500 thay vì 503 QUERY_TIMEOUT (error_logs 02–03/10: 11 ca ở /external; test app 03/10 bắt).
  // Luật CLAUDE.md "fail(res, error) với CẢ đối tượng" có từ lâu mà 248 chỗ vẫn chuỗi hoá ⇒ ratchet; chỗ mới dùng failAny(res, e).
  {
    key: 'fail_stringified_error',
    label: '`fail(res, String(e))` chuỗi hoá lỗi — mất mã PG (23505 rào DB → 500 thay vì 409 · statement timeout → 500 thay vì 503); ' +
           'dùng `failAny(res, e)` (utils/response) để fail() dịch mã',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      l => /\bfail\(res, String\(e\)\)/.test(l) && !/^\s*(\/\/|\*)/.test(l), s),
  },
  {
    // 16/12 (rà Gemini 10/12, Nhập kho): catch chung `fail(res, 500, 'SERVER_ERROR', 'Lỗi server')` biến MỌI lỗi thành 500 — lỗi Postgres do
    // đầu vào (ngày rác 22007, id rác 22P02, rào DB "MÃ: câu") không thành 400/409. Nhập kho đã dọn 22 chỗ; chỗ mới dùng failAny(res, e).
    key: 'fail_generic_server_error_catch',
    label: "catch trả cứng `fail(res, 500, 'SERVER_ERROR', 'Lỗi server')` — lỗi do đầu vào thành 500; dùng `failAny(res, e)` (utils/response) để fail() dịch mã PG + quá hạn 503",
    count: (s) => countMatches(['backend/src'], ['.ts'],
      l => /fail\(res, 500, 'SERVER_ERROR', 'Lỗi server'\)/.test(l) && !/^\s*(\/\/|\*)/.test(l), s),
  },
  {
    key: 'fail_db_error_message',
    // 13/10 (C54 lặp dạng chị em): lượt QA đêm gặp statement timeout ở /inventory/stocktake-entries ⇒ 500 DB_ERROR thay vì 503 — 41 chỗ
    // `fail(res, 500, 'DB_ERROR', err.message)` không qua được `fail_stringified_error`. Hàm `fail` cục bộ 4 đối số trong controller
    // (không ghi error_logs, không dịch mã) cũng là cùng lớp.
    label: '`fail(res, 500, \'DB_ERROR\', err.message)` / hàm `fail` cục bộ trong controller — mất mã PG (timeout → 500 thay vì 503, rào DB → 500 thay vì 409); gọi `fail(res, err)` của utils/response',
    count: (s) => countMatches(['backend/src/controllers'], ['.ts'],
      l => (/\bfail\(res, 500, 'DB_ERROR', \w+\.message\)/.test(l) || /^function fail\(res: Response, status: number/.test(l)) && !/^\s*(\/\/|\*)/.test(l), s),
  },
  {
    key: 'thung_unit_on_aggregate_pages',
    label: 'nhãn đơn vị "thùng" trên TRANG TỔNG GỘP CROSS-MÃ (Dashboard/Giám sát vận hành/Báo cáo nhập/Slotting) — ' +
           'ô & cột ở đây cộng cả mã KG/cái nên KHÔNG được gọi là "thùng" (bug 29/07: khối "Hàng nhập theo mã" ' +
           'hiện 2.816.800 "thùng" cho 22 pallet — thực chất là CÁI). Dùng QTY_CONVERTED_LABEL / in ĐVT theo dòng',
    count: (s) => countMatches(
      ['frontend/src/pages/Dashboard.tsx', 'frontend/src/pages/wms/ControlTower.tsx',
       'frontend/src/pages/tms/TMSReport.tsx', 'frontend/src/pages/wms/Slotting.tsx'],
      [''],   // đường dẫn FILE (không phải thư mục) — walk() nhận qua exts rỗng khớp mọi tên
      l => /\((thùng|Thùng)\)|>\s*Thùng\s*<|['"]Thùng['"]\s*[,:\]]|\{['"]Thùng['"]\}/.test(l), s),
  },
  {
    key: 'gdo_category_exact_match',
    label: 'so khớp NGUYÊN CHUỖI Loại kho của CHUYẾN (GroupDeliveryOrder) trong migration — chuyến chở lẫn ' +
           'lưu "FG01+PM01" nên `g.warehouse_type = ANY(...)` ẨN MẤT chuyến với mọi user có scope loại ' +
           '(bug 30/07: 67/122 chuyến biến mất). RPC mới phải dùng `wt_cats(g.warehouse_type) && mảng`. ' +
           'Baseline = số lần còn trong các migration CŨ (file lịch sử, không sửa) — chỉ cấm TĂNG',
    count: (s) => countMatches(['backend/migrations'], ['.sql'],
      l => /\b(g|gd)\.warehouse_type\s*=\s*any\s*\(/i.test(l), s),
  },
  // Bản TypeScript của CÙNG lớp lỗi trên: cắt list bằng `warehouse_type.in.(...)` của PostgREST cũng
  // là so khớp NGUYÊN CHUỖI. Vá cho GroupDeliveryOrder 30/07 nhưng TÁI SINH ở TmsOrder khi lệnh VC
  // tự sinh (03/08) sao chép chuỗi ghép từ chuyến — đo staging 04/08: user scope FG01 thấy 50/117
  // lệnh, scope PM01 thấy 1/68. Cách đúng: `categoryTextOrScopeFilter()` (utils/categoryScope).
  {
    key: 'category_text_exact_match_ts',
    label: 'cắt list theo Loại kho bằng `warehouse_type.in.(...)` — cột này có thể là CHUỖI GHÉP ' +
           '("FG01+PM01") nên so khớp nguyên chuỗi ẨN MẤT bản ghi chở lẫn với mọi user có scope loại. ' +
           'Dùng `categoryTextOrScopeFilter(col, scope)` (giao ≥1, null-inclusive)',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      l => /warehouse_type\.in\.\(/.test(l), s),
  },
  // Danh sách field LƯU bị dùng luôn làm danh sách CỘT render: thêm 1 field cấp-xe vào mảng là
  // lặng lẽ đẻ thêm 1 <input> cho MỖI DÒNG mà hàng <th> không có cột tương ứng ⇒ lệch cột + có ô
  // nhập cho thứ đáng lẽ 1 xe 1 giá trị + khối dán Excel lệch 1 cột. Đã xảy ra thật với
  // `booking_category` (bắt bằng Playwright 04/08). Ô nhập theo dòng phải lấy từ KHVC_ROW_FIELDS.
  {
    key: 'khvc_save_fields_used_as_columns',
    label: 'KHVC_FIELDS (danh sách field LƯU) bị dùng để render cột/dán Excel — phải dùng KHVC_ROW_FIELDS',
    count: (s) => countMatches(['frontend/src/pages/external'], ['.tsx'],
      l => /KHVC_FIELDS\.map\(|KHVC_FIELDS\[/.test(l), s),
  },
  // Lý do chuyến KHÔNG thao tác được phải hiện trên MỌI cỡ màn. Công nhân dùng điện thoại/PDA là
  // chính; khối `orderInfoJSX` của trang chi tiết Xuất chỉ hiện từ `sm:` trở lên, nên nhét banner
  // giải thích vào đó = trên điện thoại chỉ thấy nút mờ, không biết vì sao (đã sửa 02/08 cho rule
  // cổng/cân, tái phạm 03/08 với banner "chờ dữ liệu SAP" — bắt ở đợt kiểm vòng 2).
  {
    key: 'inert_banner_desktop_only',
    label: 'banner lý do chuyến bất động nằm trong khối chỉ-hiện-desktop (orderInfoJSX) — mobile mất lý do',
    count: (s) => countInertBannerInDesktopOnly(s),
  },
  // Ô TÌM CHẾT: khai state `search` trong store + viết logic lọc nhưng QUÊN render `<SearchInput>`
  // → user không có chỗ gõ, filter vĩnh viễn rỗng, và lỗi này KHÔNG lộ ra ở tsc/build vì mọi biến
  // đều "được dùng". Bắt thật 03/08: tab Chuyển kho có tSearch + lọc mà không có ô input nào.
  {
    key: 'search_state_without_input',
    label: 'trang khai state tìm (const x = <filter>.search) nhiều hơn số ô <SearchInput> render — ô tìm chết, user không có chỗ gõ',
    count: (s) => countDeadSearchState(s),
  },
  // MÃ LOẠI KHO VIẾT CỨNG: taxonomy Loại kho là DỮ LIỆU (LookupValue, mỗi đơn vị mỗi bộ) — luật
  // multi-tenant trong CLAUDE.md: "hành vi mới theo loại = thêm key meta, KHÔNG if tên loại".
  // Viết `=== 'FG01'` vào logic là khoá app vào 1 đơn vị. Bỏ qua dòng comment; baseline hiện tại là
  // dòng VÍ DỤ trong mẫu Excel tải về (dữ liệu mẫu, không phải logic).
  // Ô "Loại kho" lưới Kế hoạch VC phải nhắc `booking_category`: chuyến CHỜ dữ liệu SAP có
  // warehouse_type NULL (loại hàng suy từ mã hàng VL06O) nên ô sẽ TRỐNG TRƠN dù cửa đã khai ở kế
  // hoạch — đúng thứ trang booking cần (user báo 03/08 "loại kho lại k hiện lên trong booking tms").
  {
    key: 'tms_cargo_cell_ignores_booking_category',
    label: 'ô "Loại kho" lưới Kế hoạch VC KHÔNG dùng booking_category — chuyến chờ dữ liệu SAP sẽ hiện ô trống',
    count: (s) => countCargoCellWithoutDoor(s),
  },
  // FIXTURE QA TỰ HỎNG THEO GIỜ: khung giờ (DeliverySlot) tạo với `date: today` — app chặn đặt
  // khung ĐÃ QUA, nên chạy bộ QA vào cuối ngày là gói TỰ ĐỎ dù code không sai (đo 03/08 lúc 23:08:
  // gói 14 và 15 cùng đỏ vì khung 22:00/23:00 hôm nay). Cổng gác mà tự hỏng thì hoặc bị bỏ qua,
  // hoặc chặn oan — cả hai đều nguy hiểm hơn không có cổng. Fixture khung giờ phải đặt ở NGÀY MAI.
  // `.in(cột, <danh sách>)` KHÔNG qua helper phân trang: 1 khóa có thể khớp NHIỀU dòng nên tập 200
  // khóa đã cho >1.000 dòng → PostgREST cắt ÂM THẦM ở db-max-rows. Đây là lớp lỗi tái phát nhiều
  // nhất của dự án (chiến dịch 03/07 dọn ~40 chỗ, 03/08 vẫn đẻ chỗ mới). Chỉ đếm dạng RỦI RO:
  // tham số KHÔNG phải biến chunk (`chunk`/`c`) — tức không nằm trong callback của fetchAllByIdChunks.
  // Nợ cũ không chặn (baseline), nhưng code MỚI không được làm tăng.
  {
    key: 'unpaginated_in_query',
    label: '`.in()` với danh sách khóa mà KHÔNG qua fetchAllByIdChunks/fetchAllRowsParallel/limit — cap 1000 cắt âm thầm',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => /\.in\('[^']+',\s*[A-Za-z_$][\w$.]*/.test(line)
        && !/\.in\('[^']+',\s*(chunk|c)\b/.test(line)
        // cột `status` với HẰNG trạng thái viết hoa (IN_SLOT_STATUSES, ACTIVE_PALLET_STATUSES…) là bộ lọc, không phải danh sách khoá
        && !/\.in\('status',\s*[A-Z][A-Z0-9_]*\b/.test(line)
        && !/\.(limit|range|single|maybeSingle)\(/.test(line)
        && !/\.slice\(/.test(line)
        && !/^\s*(\/\/|\*)/.test(line), s),
  },
  // `.slice(0, N)` TRÊN LỆNH GHI = CẮT ÂM THẦM (08/10, C7 lặp). Luật trên coi mọi `.slice(` là "đã chặn trần" — đúng cho câu ĐỌC
  // có đầu vào nhỏ, nhưng `.update(…).in('id', ids.slice(0, 300))` thì bỏ phần còn lại không lời nào: Xác nhận kế hoạch Ba Vì 04/10
  // (819 xe) ghi Kế hoạch xuất đủ 819 xe mà chỉ 300 xe đổi CONFIRMED. Tập có thể vượt 300 ⇒ chia lô `for (i += 300) … slice(i, i + 300)`;
  // tập đã chặn ở đầu vào (zod `max(300)`, một OD) ⇒ ghi chú `≤300: <lý do>` ngay trên câu để người đọc sau biết vì sao được cắt.
  {
    key: 'write_in_sliced_cap',
    label: 'lệnh GHI (update/delete/upsert) lọc `.in(cột, x.slice(0, N))` — phần vượt N bị bỏ ÂM THẦM; chia lô, hoặc ghi chú `≤N: lý do` nếu đầu vào đã chặn',
    count: (s) => countSlicedWriteIn(s),
  },
  // LỐI TẮT NGOÀI MENU KHÔNG HỎI QUYỀN (08/10, C66): "Thao tác nhanh" của Dashboard hiện Nhập kho / Xuất kho / Tồn kho cho vai Nhân
  // viên điều vận — bấm là trang gác đẩy về Dashboard, không một lời. Lối tắt tới trang module phải qua `canSeePath` (cùng luật menu).
  {
    key: 'page_link_without_perm_guard',
    label: 'link literal tới trang module (/wms, /tms, /hr…) trong file không hỏi quyền chỗ nào — người không có quyền thấy nút chết; lọc qua canSeePath',
    count: (s) => countUnguardedPageLinks(s),
  },
  // SỐ TẢI / SỨC CHỨA IN THÔ (08/10, C2): cột Tải của Xuất kho in "16,06/16.5 t" — số dùng đã qua vi-VN, sức chứa `{load.cap}` in thẳng
  // nên ra dấu chấm thập phân kiểu Anh ngay cạnh dấu phẩy. Số thập phân lên màn phải qua nf / toLocaleString('vi-VN').
  {
    key: 'raw_capacity_number_in_ui',
    label: 'in thẳng `{x.cap}` / `${x.used}` / max_tons / max_pallets ra màn — số thập phân hiện dấu chấm kiểu Anh; bọc nf() / toLocaleString("vi-VN")',
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line) => !/^\s*(\/\/|\*)/.test(line) && /(\$\{|\{)\s*[\w.?!]+\.(cap|used|max_tons|max_pallets)\s*\}/.test(line), s),
  },
  // ÉP `as never` LÊN LỜI GỌI RPC = TẮT LƯỚI KIỂU (09/10, C73): bộ sinh kiểu từng đọc sai tên tham số hàm SQL (driver pg trả name[]
  // thành CHUỖI) nên 20 lời gọi db.rpc ép `as never` để qua tsc — gọi sai tên tham số rơi vào bản hàm cũ mà không ai biết. Đã chữa bộ
  // sinh; từ nay lời gọi rpc phải để tsc kiểm, sai kiểu thì sửa bộ sinh / hàm, không ép.
  {
    key: 'rpc_call_as_never',
    label: 'lời gọi `.rpc(…)` ép `as never` — tắt kiểm tên/kiểu tham số RPC; sửa gen-db-types hoặc hàm SQL, không ép kiểu',
    count: (s) => countRpcAsNever(s),
  },
  {
    key: 'qa_slot_fixture_on_today',
    label: 'fixture QA tạo DeliverySlot với `date: today` — chạy cuối ngày sẽ tự đỏ ("khung giờ đã qua"), phải dùng ngày mai',
    count: (s) => countQaSlotFixtureOnToday(s),
  },
  {
    key: 'hardcoded_warehouse_type_code',
    label: 'mã Loại kho viết CỨNG trong code (FG0x/PM0x/RM0x/PK0x) — phải đọc từ danh mục LookupValue, không so tên loại',
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /['"](FG0\d|PM0\d|RM0\d|PK0\d)['"]/.test(line), s),
  },
  // MOJIBAKE — tiếng Việt UTF-8 bị double-encode (bug thật 13/08 đêm: PowerShell 5.1 Get-Content
  // đọc file UTF-8 không BOM bằng codepage ANSI rồi ghi lại → 10 file nát font, tsc/build VẪN XANH
  // nên không tự lộ, user nhìn màn hình mới thấy). Dấu vết = 'á' theo sau bởi U+00BA/U+00BB
  // (byte 0xE1 0xBA/0xBB của khối chữ Việt bị đọc nhầm) — tiếng Việt thật KHÔNG BAO GIỜ có cặp này.
  // Pattern dựng bằng escape để chính file này không tự khớp. Rewrite text hàng loạt: dùng Node utf8.
  {
    key: 'mojibake_double_utf8',
    label: 'chuỗi mojibake (UTF-8 tiếng Việt bị đọc nhầm ANSI rồi ghi đè) — font nát mà build vẫn xanh',
    count: (s) => countMatches(['backend/src', 'frontend/src', 'scripts'], ['.ts', '.tsx', '.mjs'],
      (line) => new RegExp('á[º»]').test(line), s),
  },
  // SUPERADMIN = CỜ is_superadmin (cột Employee → JWT, migration 20260813f) — audit hardcode 13/08
  // dọn ~18 chỗ BE + FE isAdmin từng so TÊN 'Admin'/'ADMIN': đổi tên hiển thị tài khoản là mất quyền
  // âm thầm, và tên là dữ liệu người dùng sửa được — không bao giờ là căn cứ quyền. Baseline 0.
  // (employeeController còn 1 guard chặn ĐẶT TÊN tài khoản mới = 'Admin' — so biến trần, không khớp mẫu này.)
  {
    key: 'superadmin_by_name',
    label: "nhận diện superadmin bằng so TÊN (.name === 'Admin' / .employee_code === 'ADMIN' / name.eq.Admin) — phải đọc cờ is_superadmin",
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /\.name\s*[!=]==\s*'Admin'|\.employee_code\s*[!=]==\s*'ADMIN'|name\.eq\.Admin/.test(line), s),
  },
  // BẢNG MỚI PHẢI TỰ KHAI `ENABLE ROW LEVEL SECURITY` — gói `00-invariant` đã gác việc này, nhưng nó
  // chỉ đo được SAU khi migration đã apply + CI chạy xong, tức sau khi email đỏ đã gửi. Đo thật:
  // `geo_distance` (01/10) và `warehouse_vehicle_model` (02/10) — hai bảng trong hai ngày, riêng cái
  // thứ hai làm ĐỎ NĂM lượt CI liên tiếp cho đúng MỘT dòng thiếu. Luật này bắt ngay ở `git push`.
  // Ranh giới theo NGÀY, không theo đếm mò: migration `20260805c_rls_close_remaining.sql` đã quét bật
  // RLS cho mọi bảng có trước nó bằng vòng lặp `DO` (nên chúng không có dòng `ALTER TABLE … ENABLE`
  // nào để tìm). Từ sau mốc đó, bảng mới phải tự khai — 46 bảng đã tạo, chỉ 2 thiếu.
  // Baseline 1 = `bak_20260815` (bảng sao lưu của một migration dữ liệu, đã DROP khỏi DB — soi
  // `pg_class` 02/10 không còn bảng `bak%` nào). KHÔNG miễn trừ theo tiền tố `bak_`: đúng cảnh báo
  // Supabase 03/08 là "StocktakeLog + 10 bảng BACKUP hở" — bảng sao lưu chứa dữ liệu thật y như bảng
  // gốc, miễn nó là miễn đúng chỗ nguy hiểm nhất.
  {
    key: 'new_table_without_rls',
    label: 'bảng TẠO MỚI trong migration (sau đợt quét 20260805c) mà không có `ALTER TABLE … ENABLE ROW LEVEL SECURITY`',
    count: (s) => {
      const SWEEP = '20260805c'
      const created = new Map(), rlsOn = new Set()
      for (const f of filesOf('backend/migrations', ['.sql'])) {
        const name = f.slice(f.lastIndexOf('/') + 1).replace(/^.*[\\]/, '')
        const code = readFileSync(f, 'utf8').split(/\r?\n/).filter(l => !/^\s*--/.test(l)).join('\n')
        for (const m of code.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?/gi))
          if (!created.has(m[1])) created.set(m[1], name)
        for (const m of code.matchAll(/ALTER\s+TABLE\s+(?:public\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi))
          rlsOn.add(m[1])
      }
      let n = 0
      for (const [table, file] of created) {
        if (file <= SWEEP || rlsOn.has(table)) continue
        n++
        if (s && s.length < 5) s.push(`${file}: bảng ${table}`)
      }
      return n
    },
  },
  // Đổi VỊ TRÍ pallet phải đi qua RPC `move_pallets_to_location` — RPC khoá dòng Location rồi mới
  // đếm sức chứa DƯỚI LOCK. Ghi thẳng `location_id` bằng UPDATE là bỏ qua hàng rào đó: hai người
  // cùng dồn vào một ô 1 slot thì cả hai cùng "thành công", và tồn kho ghi 2 pallet ở chỗ chỉ chứa
  // được 1 — sai câm, chỉ ra kho mới biết. Luật này gác cả 3 đường đang ghi vị trí (slotting quét
  // thực hiện · leftover khi xuất · fill hàng). Baseline = số chỗ ghi hợp lệ hiện có (RPC + seed).
  {
    key: 'location_write_without_move_rpc',
    label: 'ghi thẳng location_id vào InventoryEntry — phải qua RPC move_pallets_to_location (khoá sức chứa dưới lock)',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => /\.update\(\s*\{[^}]*\blocation_id\s*:/.test(line) && !/^\s*(\/\/|\*)/.test(line), s),
  },
  {
    key: 'putaway_door_unreviewed',
    label: 'cửa ghi MỚI đặt pallet vào vị trí (gọi move_pallets_to_location) ngoài 4 cửa ĐÃ soi quy tắc cất hàng',
    // Bài học 15/08 (đợt D): đợt B gác luật cất hàng ở 4 cửa của Nhập kho rồi coi như xong, trong
    // khi "Chuyển vị trí hàng loạt" (Tồn kho) vẫn đẩy pallet vào ô CẤM NHẬN HÀNG mà không hỏi luật
    // câu nào — công tắc "bắt buộc" của kho chỉ gác được một nửa số cửa. Không mechanize được
    // "đã liệt kê đủ cửa chưa", nhưng mechanize được "có cửa THỨ 5 xuất hiện":
    //   • inventoryController  — Chuyển vị trí hàng loạt: CÓ gác (guardPutawayBatch)
    //   • outboundController   — chỗ đặt phần dư khi quét xuất: CÓ gác từ 18/08 (guardPutaway).
    //     Mang phần dư sang ô KHÁC là một lần cất hàng thật. Ngõ cụt tránh bằng cách khác: "Giữ
    //     chỗ cũ" KHÔNG bị chấm, nên người quét luôn còn một lối lưu được lượt quét.
    //   • services/palletMove  — (14/12, ST-01 / ST-14) hàm KIỂM + CHUYỂN dùng chung: chặn khác kho + guardPutawayBatch +
    //     RPC khoá sức chứa. Chuyển vị trí hàng loạt · đổi ô khi kiểm kê · quét kế hoạch Tối ưu vị trí đều đi qua đây.
    //   • slottingController   — (trước 14/12 gọi thẳng RPC, bỏ qua luật cất hàng; nay đi services/palletMove)
    //   • fillController       — đích BẮT BUỘC là vị trí nhặt lẻ ⇒ luật block_pick_face mà áp vào
    //     đây thì tự chặn chính mình; Fill có validate riêng
    // Thêm cửa mới = phải trả lời câu hỏi đó rồi mới thêm file vào danh sách. Baseline 0.
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line, file) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /rpc\(\s*['"]move_pallets_to_location['"]/.test(line)
    //   • directedTasks.ts     — "✓ Xong" của việc LOOSE_FEED (10/09): đích BẮT BUỘC là vị trí nhặt
    //     lẻ do CHÍNH bộ sinh việc chọn (đã lọc theo Loại kho phục vụ + còn sức chứa), y hệt Fill ⇒
    //     áp `block_pick_face` vào đây là tự chặn chính mình. Sức chứa vẫn được gác: RPC trả FULL thì
    //     việc VẪN TREO và người bấm được báo đổi chỗ — không có ngõ cụt.
        && !/(inventoryController|outboundController|slottingController|fillController|directedTasks|palletMove)\.ts$/.test(file), s),
  },
  // Overlay quét KEEP-MOUNTED (ẩn bằng CSS `${open ? '' : 'hidden'}`) mà <QRScanner> không truyền
  // `active={open}` = camera CHẠY NGẦM sau khi user đóng (đèn camera sáng, tốn pin, lo ngại riêng
  // tư — user bắt 05/08 ở màn quét Fill). Màn quét unmount khi đóng thì không cần active.
  // TRẠNG THÁI VIỆC bị đổi từ 6 chỗ (Bắt đầu · quét · bỏ Bắt đầu · huỷ · hoàn thành · nút ✓ Xong).
  // Mỗi chỗ một bản luật là ĐÚNG khuôn lỗi "4 bản chép tay" của luật luân chuyển (14/08) — nên mọi
  // đường ghi phải đi qua services/directedTasks.ts. Baseline 0.
  {
    key: 'task_status_written_outside_service',
    label: 'ghi/sửa `wms_tasks` NGOÀI services/directedTasks.ts — trạng thái việc phải có MỘT đường ghi',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line, file) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /from\(\s*['"]wms_tasks['"]\s*\)/.test(line)
        && /\.(update|insert|upsert|delete)\(/.test(line)
        && !/services[\\/]directedTasks\.ts$/.test(file), s),
  },
  // %DATE TỰ ĐỘNG PHẢI CÓ MỘT ĐƯỜNG GHI (11/09). Dòng hàng sinh ở 4 chỗ (upload Kế hoạch xuất,
  // merge chuyến tạm dừng, tạo đơn tay, thêm dòng tay) — mỗi chỗ tự viết thang ưu tiên là đúng khuôn
  // "4 bản chép tay" của luật luân chuyển. Mọi giá trị `date_rule` máy đặt phải đến từ
  // services/dateRulePolicy.ts; chỉ `setItemsDateRule` (người chốt tay) được ghi thẳng.
  // Dấu hiệu người ta TỰ DỰNG một quy tắc %Date ở chỗ mới: gõ thẳng `{ kind: 'MIN_PCT', value: 60 }`.
  // Nơi hợp lệ chỉ có 2: `dateRulePolicy.ts` (máy áp theo Khách/Kênh) và `directedTasks.ts` (đọc
  // tương thích mức cũ của VL06O); `parseDateRuleBody` trong outboundController là bộ đọc payload
  // người chốt tay — baseline giữ đúng số hiện có, không được tăng.
  {
    key: 'date_rule_hand_rolled',
    label: "tự dựng quy tắc %Date ({ kind: 'MIN_PCT'… }) ngoài dateRulePolicy/directedTasks — phải gọi resolveDateRule",
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line, file) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /\{\s*kind\s*:\s*['"](FEFO|MIN_PCT|EXACT|SPLIT)['"]/.test(line)
        && !/services[\\/](dateRulePolicy|directedTasks)\.ts$/.test(file), s),
  },
  // THỨ TỰ LUÂN CHUYỂN KHÔNG PHẢI QUY ĐỊNH DATE (chốt plan đợt 2 §2, dựng lưới 12/09).
  // Hai khái niệm khác hẳn nhau mà rất dễ lẫn vì cùng họ chữ viết tắt:
  //   • `date_rule.kind` = YÊU CẦU VỀ DATE của khách — FEFO · MIN_PCT · MIN_DAYS · EXACT · SPLIT.
  //   • FIFO / LIFO = THỨ TỰ LẤY HÀNG của kho — sống ở `Warehouse.rotation_principle` và
  //     `warehouse_type_configs`, do `utils/rotation.ts` quyết, KHÔNG phải thứ khách đặt ra.
  // Nhét FIFO/LIFO vào ô quy định date là hỏng ÂM THẦM: `matchesRule` không có nhánh nào cho chúng
  // nên dòng hàng đó thành "không pallet nào đạt" ⇒ không sinh việc lấy hàng, hoặc lọt qua cửa gác
  // như thể đã khai xong. CHECK `date_rule_valid()` ở DB chặn được đường GHI, nhưng lưới này chặn
  // sớm hơn một nhịp: ngay lúc ai đó gõ ra dòng code. Baseline 0 — chưa từng có chỗ nào.
  {
    key: 'rotation_kind_in_date_rule',
    label: "nhét FIFO/LIFO vào ô quy định date (kind) — đó là THỨ TỰ LẤY HÀNG của kho, không phải yêu cầu date của khách",
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && (/\{\s*kind\s*:\s*['"](FIFO|LIFO)['"]/.test(line)
            || (/kind/.test(line) && /['"]FEFO['"]/.test(line) && /['"](FIFO|LIFO)['"]/.test(line))), s),
  },
  // Dò bản ghi theo TÊN là luật hỏng ÂM THẦM khi ai đó đổi tên (cùng họ với `role_by_vietnamese_name`).
  // Kho đích của ship-to nay khai tường minh ở `Customer.warehouse_id`; baseline = 2 nhánh dự phòng
  // còn lại (chuyển kho + tra NCC khi nhập), không được đẻ thêm chỗ nào.
  {
    key: 'record_resolved_by_name_ilike',
    label: 'dò bản ghi theo TÊN (.ilike("name", …)) — đổi tên danh mục là luồng hỏng không báo',
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\.ilike\(\s*['"]name['"]/.test(line), s),
  },
  // C139 (26/11): /me làm mới mỗi 5' + mỗi lần quay lại cửa sổ. (a) refreshUser phải giữ tham chiếu phần không đổi
  // (replaceEqualDeep) — trả object mới dù nội dung y hệt là mọi effect / memo phụ thuộc user.* chạy lại; (b) effect KHỞI TẠO
  // form (deps có `open`) không được phụ thuộc user / mảng-object của user (warehouse_ids…; trường chuỗi so theo giá trị nên vô hại) — bug thật: form Tạo phiếu nhập nhảy về tab đầu, mất mọi dòng đang khai.
  {
    key: 'form_reset_on_user_refresh',
    label: 'effect khởi tạo form phụ thuộc user.* (deps có `open`) hoặc refreshUser thay user không qua replaceEqualDeep — form đang khai tự xoá khi /me làm mới',
    count: (s) => {
      let n = countMatches(['frontend/src'], ['.ts', '.tsx'],
        (line) => { const d = /\}, \[([^\]]*)\]\)/.exec(line)?.[1]; return !!d && /\bopen\b/.test(d) && /\buser\b(?!\??\.)|\buser\??\.(warehouse_ids|allowed_categories|allowed_modules|module_permissions)\b/.test(d) }, s)
      const auth = readFileSync(join(ROOT, 'frontend/src/stores/authStore.ts'), 'utf8')
      if (!/set\(\{\s*user:\s*replaceEqualDeep\(/.test(auth)) { n++; if (s && s.length < 5) s.push('frontend/src/stores/authStore.ts (refreshUser)') }
      return n
    },
  },
  {
    key: 'qrscanner_keepmounted_without_active',
    label: 'overlay quét ẩn bằng CSS nhưng <QRScanner> thiếu `active` — camera chạy ngầm sau khi đóng',
    count: (s) => countKeepMountedScannerWithoutActive(s),
  },
  // Thẻ bồn của Sơ đồ bồn (MES) cắt "…" — user 27/11 chụp "800/10.00…", "đặt BTP-SCCD…" và chốt
  // "ko chấp nhận dạng ...": số tồn / sức chứa / mã BTP trên bồn là số người vận hành đọc để quyết.
  // Cách đúng: <FitText> (components/shared/FitText.tsx — co chữ cho vừa, quá nữa thì xuống dòng)
  // hoặc cho xuống dòng ([overflow-wrap:anywhere]). Baseline 0 (C144).
  {
    key: 'ellipsis_on_tank_card',
    label: 'thẻ bồn MES (Sơ đồ bồn / khung bồn) cắt chữ "…" (truncate / text-ellipsis) — dùng <FitText> hoặc cho xuống dòng',
    count: (s) => countEllipsisOnTankCard(s),
  },
  // `relative` đặt THẲNG lên <TableHead> đè mất `sticky top-0 z-10` của base (tailwind-merge giữ
  // class position CUỐI) → header hết freeze khi cuộn — bẫy đã ghi memory sticky-header-relative-trap
  // mà các module mới 04–06/08 vẫn đẻ 7 chỗ (Alerts/Fill×4/StocktakeCycle/TMSBookings — user bắt
  // 10/08). Tay kéo cột KHÔNG cần relative: th sticky tự là containing block cho span absolute
  // (mẫu đúng: Inbound đặt trần, Slotting bọc <span className="relative"> bên trong).
  {
    key: 'tablehead_relative_kills_sticky',
    label: 'class `relative` trên <TableHead> — đè mất sticky top-0 của base, header hết freeze khi cuộn (relative đặt vào span con)',
    count: (s) => countTableHeadRelative(s),
  },
  // Component con khai TRONG body component cha (`function Tab(){ const Field = (...) => (...) }`)
  // là TYPE MỚI mỗi lần render → React unmount/remount cả cụm. Cụm chỉ hiển thị thì vô hại, nhưng
  // cụm có Ô NHẬP thì gõ 1 ký tự là focus văng về <body>, ký tự thứ 2 rơi mất — không lỗi biên dịch,
  // không cảnh báo, tsc/build đều xanh (bug thật 13/08 ở tab Hệ thống: đo trên Preview
  // document.activeElement = BODY ngay sau ký tự đầu). Cách đúng: đưa ra module-level và truyền props
  // (mẫu: components/shared/SettingsForm.tsx). Baseline 0 — luật chỉ đếm ca CÓ ô nhập.
  // Quyết định HÀNH VI bằng cách so TÊN danh mục tiếng Việt ('Lái xe', 'Đơn vị vận tải'): đổi tên
  // chức danh/phòng ban là việc quản trị hoàn toàn hợp lệ, nhưng luồng gán xe / màn hình tài xế
  // biến mất ÂM THẦM — không lỗi, không cảnh báo. Nay đọc CỜ danh mục (JobTitle.is_driver ·
  // Department.is_carrier, migration 20260814_role_flags). Baseline 0.
  {
    key: 'role_by_vietnamese_name',
    label: "quyết định vai trò bằng so TÊN tiếng Việt ('Lái xe' / 'Đơn vị vận tải' / 'lái xe nâng') — phải đọc cờ is_driver / is_carrier / is_forklift_driver",
    // 18/09 mở rộng bắt 'lái xe nâng': ô chọn lúc Bắt đầu chuyến lọc bằng
    // `job_title.toLowerCase().includes('lái xe nâng')` suốt từ đợt 1c — đúng lớp lỗi 14/08 nhưng
    // lưới cũ chỉ liệt kê 2 chuỗi nên nó sống thêm 8 ngày. Nay đọc cờ `JobTitle.is_forklift_driver`.
    // CHỈ bắt dạng SO SÁNH (=== / .includes), KHÔNG bắt chữ hiển thị (nhãn, placeholder) — cùng một
    // cụm từ nhưng một bên là luật, một bên là tiếng Việt cho người đọc.
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && (/[=!]==\s*'(Lái xe|Đơn vị vận tải)'|'(Lái xe|Đơn vị vận tải)'\s*===/.test(line)
            || /\.includes\(\s*['"]lái xe nâng['"]/i.test(line)
            || /[=!]==\s*['"]lái xe nâng['"]/i.test(line)), s),
  },
  {
    key: 'rotation_rule_hand_rolled',
    label: 'tự so ngày để đoán "pallet nào nên lấy trước" — phải đi qua utils/rotation (BE) / khối `rotation` do BE trả (FE)',
    // Bug thật 14/08: luật này từng có 4 BẢN chép tay (cột "Vị trí lấy" sắp theo %Date · 3 màn quét
    // so production_date) nên gợi ý và cảnh báo chỉ vào 2 pallet khác nhau. Bắt đúng mẫu so-sánh
    // giữa 2 mốc ngày của tồn kho; file utils/rotation.ts được miễn (nó LÀ luật).
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && /\b(production_date|expiry_date)\b\s*[<>]=?\s*\w*\.?\b(best_available_date|production_date|expiry_date)\b/.test(line), s),
    // Baseline 1 = phép so DUY NHẤT còn được phép: nhánh đọc dữ liệu LỊCH SỬ trước 14/08 trong
    // frontend/src/utils/rotation.ts (dòng cũ không có cột rotation_*). Code mới không được tăng.
  },
  {
    key: 'qa_hold_rule_hand_rolled',
    label: 'tự viết "pallet có bị QA giữ không" bằng qa_status_id null/not-null — phải qua services/qaStatus.ts (BE) / public.qa_is_hold() (SQL)',
    // Bug thật 13/09: danh mục QAStatus có mã `OK` = ĐÃ DUYỆT, và cửa QUÉT XUẤT vốn hiểu đúng
    // (`qa_status.code !== 'OK'`), nhưng 5 chỗ chỉ-đường + 3 RPC thống kê lại coi "có giá trị =
    // đang giữ" ⇒ cùng một pallet: quét thì xuất được mà kế hoạch bảo "hết hàng". Đo Ba Vì:
    // Giám sát vận hành đếm 8.760 pallet "kẹt" trong khi chỉ 5 bị giữ thật; 83 mã không chốt
    // được bất kỳ mức %Date nào. Quét nhập tem V2 TỰ đóng dấu OK nên đơn vị tem `;` mất 100 % tồn.
    // Miễn 1 file: services/qaStatus.ts (nó LÀ luật). Baseline 0.
    // 14/09 bắt thêm dạng FE: `!!e.qa_status` / `qa_status !== null` — 5 màn tra tồn dùng nó làm
    // nhãn "QA giữ" nên pallet đã duyệt OK cũng tím. Miễn thêm utils/qaHold.ts (bản FE của luật).
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line, file) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && !/services[\\/]qaStatus\.ts$/.test(file)
        && !/utils[\\/]qaHold\.ts$/.test(file)
        && (/qa_status_id['"]?\s*,\s*null\s*\)|qa_status_id\b[^\n]*\bIS\s+(NOT\s+)?NULL\b|\bqa_status_id\s*(\?\?\s*null\s*\)\s*)?(!==?|===?)\s*null\b/i.test(line)
          || /!!\s*[\w.]*\.qa_status\b(?!_id)|\.qa_status\s*(!==?|===?)\s*null\b/.test(line)), s),
  },
  {
    key: 'inventory_status_hand_rolled',
    label: 'tự viết công thức trạng thái dòng tồn (… ? "EXPORTED" : …) — phải qua utils/inventoryStatus.ts (BE) / public.inventory_entry_status() (SQL)',
    // 25/11 rà soát MES: 6 chỗ tự tính InventoryEntry.status khác nhau — có chỗ bỏ qua phần GIỮ cho nhặt lẻ (đè mất LOOSE_PICKING),
    // có chỗ không tính lại (dòng EXPORTED được cộng thêm vẫn EXPORTED ⇒ cửa cấp NVL không thấy). Một luật + bảng ca chung
    // (backend/tests/unit/inventoryStatusCases.json chạy cả bản TS lẫn khối DO của migration 20261125e). Miễn chính file luật. Baseline 0.
    count: (s) => countMatches(['backend/src'], ['.ts'],
      (line, file) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && !/utils[\\/]inventoryStatus\.ts$/.test(file)
        && /\?\s*'EXPORTED'|'EXPORTED'\s*:/.test(line), s),
  },
  {
    key: 'putaway_rule_hand_rolled',
    label: 'tự đoán "cất pallet vào ô nào" (has_same_material / slot_no_in / so sức chứa để gợi ý) — phải đi qua utils/putaway (BE) / khối `putaway` do BE trả (FE)',
    // Cùng họ bug với rotation_rule_hand_rolled, đo 15/08: luật ★ có 3 bản chép tay (BE
    // sameMaterialLocIds · Inbound.tsx isRecommended · InboundDetail.tsx locRec) và màn quét PDA
    // thì KHÔNG hiển thị gì, còn cờ Location.slot_no_in ("cấm đưa hàng vào") chỉ Slotting đọc —
    // luồng nhập vẫn gợi ý cất vào đúng ô bị cấm. Bắt việc ĐỌC has_same_material/slot_no_in ngoài
    // 2 file luật (utils/putaway.ts BE+FE, services/putawayContext.ts) để chấm ★/chặn.
    // Bắt việc ĐỌC cờ (`x.has_same_material` / `x.slot_no_in`) để tự kết luận — khai báo kiểu,
    // danh sách cột, `useLocationsByFlag('slot_no_in')`, `.eq('slot_no_in', …)` và phép GÁN đều
    // không tính. Miễn 5 file: 2 file luật, putawayContext (đường nạp chung), slottingController
    // + locationController (nơi DUY NHẤT dựng PutawayLoc rồi gọi luật), và trang danh mục
    // pages/wms/Locations.tsx (17/08 — nơi KHAI/HIỂN THỊ cờ: cột bảng, pane, form sửa, export;
    // đọc cờ để in ra chứ không đoán "cất vào đâu"). Baseline 0.
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'],
      (line, file) => !/^\s*(\/\/|\*|\/\*)/.test(line)
        && !/utils[\\/]putaway\.ts$|services[\\/]putawayContext\.ts$|slottingController\.ts$|locationController\.ts$|pages[\\/]wms[\\/]Locations\.tsx$/.test(file)
        && /\.\s*(has_same_material|slot_no_in)\b(?!\s*=[^=])/.test(line), s),
  },
  {
    key: 'n_plus_1_supabase_in_map',
    label: 'gọi supabase TRONG .map(async …) không chia lô = N+1 round-trip (pool PostgREST ~10 khe → nghẽn cả app)',
    count: (s) => countNPlus1SupabaseInMap(s),
  },
  {
    key: 'detail_dead_end_no_way_back',
    label: 'trang chi tiết báo "không tìm thấy" mà KHÔNG có lối quay lại — người dùng kẹt giữa màn, chỉ còn nút Back trình duyệt',
    // LỚP LỖI TÁI PHÁT. Vòng 31/08 bắt 3 trang chi tiết đứng SKELETON VĨNH VIỄN khi mở bằng id đã
    // xoá (link cũ, bookmark, chuyến vừa bị dọn) — đã vá bằng mẫu "câu tiếng Việt + <Link> quay
    // lại". Vòng 06/09 đo lại 8 trang: 6 trang theo mẫu, riêng Lệnh fill in mỗi dòng chữ giữa màn
    // trắng, không đường nào đi tiếp. Luật văn xuôi không tự thi hành ⇒ đưa vào ratchet.
    // Bắt: câu báo "không tìm thấy / đã bị xoá / link đã cũ" nằm trong khối `return (…)` sớm của
    // trang mà TRỌN khối đó không có <Link…> nào. Chỉ soi thư mục pages (trang, không phải form).
    count: (s) => countDeadEndReturns(s),
  },
  {
    // axios `post(url, null)` gửi CHUỖI JSON "null" kèm Content-Type: application/json, mà
    // `express.json()` mặc định strict TỪ CHỐI null ở cấp cao nhất ⇒ **400**. Nguy ở chỗ triệu
    // chứng CÂM: mutation vẫn onSettled nên list vẫn refetch, nhìn như chạy bình thường — chỉ có
    // việc thật (vd lượt quét cảnh báo) là KHÔNG BAO GIỜ chạy. Bug thật 21/08 ở
    // `POST /wms/alerts/scan`, phát hiện nhờ soi console trên Preview chứ không phải qua test
    // (helper QA `api()` tự đắp body nên nó CHE mất). Không có body thì truyền `{}`.
    // Nới `strict:false` ở server KHÔNG phải cách sửa: controller nào destructure req.body sẽ nổ 500.
    key: 'axios_post_null_body',
    label: 'axios .post(url, null) — express.json strict trả 400 mà FE thường nuốt im (dùng {} thay null)',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (line) => /\.(post|put|patch)\(\s*[^,)]+,\s*null\s*[,)]/.test(line), s),
  },
  {
    // Trang DETAIL (đọc :id từ URL) đỡ loading bằng `if (isLoading || !x)` mà KHÔNG đỡ isError:
    // deep-link cũ / bản ghi đã xóa → 404 → data mãi undefined → SKELETON VĨNH VIỄN, không thông
    // báo, không lối về (đo 31/08: 3 màn Nhặt lẻ/Item xuất trắng trang). Trang detail dùng
    // useParams + guard kiểu đó PHẢI destructure isError và render khối "Không tìm thấy".
    key: 'detail_blank_on_404',
    label: 'trang detail có `if (isLoading || !…)` nhưng KHÔNG đỡ isError — id ma/deep-link cũ = skeleton vĩnh viễn',
    count: (s) => {
      let n = 0
      for (const f of filesOf('frontend/src/pages', ['.tsx'])) {
        const src = readFileSync(f, 'utf8')
        if (/useParams\s*[<(]/.test(src) && /if \(isLoading \|\| !/.test(src) && !/isError/.test(src)) {
          n++
          if (s && s.length < 5) s.push(f.slice(ROOT.length + 1))
        }
      }
      return n
    },
  },
  {
    key: 'inherit_label_without_value',
    label: 'nhãn "Theo kênh / Theo chung / Theo kho / Theo Loại kho / Mặc định chung" ĐỨNG TRẦN (không in giá trị đang hiệu lực) — người xem phải mở bảng cha ra tra; viết `Theo kênh GT: 3` / `— Theo kho (FEFO) —`',
    // 29/09 (user: "theo mức của kênh là bao nhiêu ghi rõ, khi người ta xem người ta hiểu luôn chứ ghi mỗi theo kênh
    // lại phải quay sang bên kênh để xem — nội dung lấy từ bảng cha cũng phải như vậy, không chỉ case này"). Khuôn
    // đã có ở StrategyFields (`— Theo kho (${label}) —`) và DispatchVehiclesEditor (in danh sách của kênh) nhưng form
    // Khách vẫn ghi "khách này đang theo mức của kênh" + placeholder "Không giới hạn" cho ô số khách. Bắt nhãn là
    // CHUỖI TĨNH kết thúc ngay sau cụm "Theo X" (chuỗi mẫu `${…}` có giá trị thì không khớp). Nút HÀNH ĐỘNG "về theo
    // kênh" (hàng loạt) đặt chữ "Về theo …" để khỏi nhầm với nhãn trạng thái. Đỏ 8 trên bản cũ. Baseline 3 = bộ lọc
    // nguồn ở Quy định date (giá trị của cột nguồn, không phải ô kế thừa) + nút chọn "Theo kênh" của bảng dòng xe (giá
    // trị in ở dòng dưới) + badge "Theo chung" bảng KPI kho (ô mục tiêu chung in mờ ngay cạnh).
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /(['"]|>\s*)(Theo (kênh|chung|kiểu chung|Loại kho|loại kho|kho|mục tiêu chung)|Mặc định chung)(\s*\(mặc định\))?\s*(['"]|<)/.test(line), s),
  },
  {
    key: 'today_frozen_at_import',
    label: 'NGÀY HÔM NAY chốt bằng hằng module (tính 1 lần lúc mở app) — PDA/màn kho mở qua đêm sẽ dùng ngày HÔM QUA (min= chặn oan, filter "Hôm nay" sai). Khai dạng HÀM: const TODAY = () => …',
    // CHỈ bắt khai báo CẤP MODULE (không thụt lề) — khai trong thân component thì mỗi lần render
    // tính lại, hoàn toàn đúng; bắt luôn cả hai là báo oan, mà báo oan thì cổng sẽ bị bỏ qua.
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (line) => /^const\s+\w*(TODAY|Today)\w*\s*(:[^=]+)?=\s*new Date\(\)/.test(line), s),
  },
  // Cửa ghi ĐIỀU VẬN đọc cả kế hoạch (nháp Ba Vì 1.890 đơn) chạy quá 30 s lúc staging bận; axios mặc định 30 s cắt chờ thì máy chủ
  // VẪN ghi xong mà màn hình báo "không chuyển được" và dừng cả loạt lô (04/10 kiểm UI: hoãn 443 đơn, lô 1 ghi xong, lô 2 không gửi).
  // Lệnh ghi `/tms/dispatch/plans/…` MỚI phải khai `timeout` (mẫu `{ timeout: 120_000 }`); các lệnh nhẹ cũ nằm trong baseline.
  {
    key: 'dispatch_plan_write_default_timeout',
    label: 'lệnh ghi `/tms/dispatch/plans/…` dùng thời gian chờ mặc định 30 s của axios — cửa đọc cả kế hoạch lúc máy bận chạy lâu hơn, ' +
           'client cắt chờ trong khi máy chủ vẫn ghi xong ⇒ báo lỗi sai + dừng loạt lô. Khai `{ timeout: 120_000 }` như reoptimize / confirm',
    count: (s) => countMatches(['frontend/src/api'], ['.ts'],
      (line) => /apiClient\.(post|patch|put|delete)\(`\/tms\/dispatch\/plans\//.test(line) && !/timeout:/.test(line), s),
  },
  // Lớp C62 (06/10): tín hiệu realtime chỉ mang {table, op}, KHÔNG mang kho ⇒ ánh xạ thẳng một bảng vào khoá NẶNG của bàn điều vận
  // (cả kế hoạch · sync · Xem đơn · dấu tay · chi tiết OD · hàng chờ) là ghi ở kho nào cũng làm mọi bàn đang mở tải lại. Đo 06/10: gói 61
  // ở kho QA61 10 phút ⇒ bàn Ba Vì tải lại review 36 · decisions 42 · marks 38 lần, PostgREST kín 10 khe, lập nháp kho kia 503.
  // Bảng mới là đầu vào của bàn ⇒ thêm vào DISPATCH_INPUT_TABLES (hỏi dấu đầu vào của kho) hoặc DISPATCH_PLAN_TABLES (dấu kế hoạch).
  // Baseline 1 = reconcile_tasks → dispatch-decisions (hàng chờ đối chiếu không mang kho, rất hiếm ghi).
  {
    key: 'dispatch_heavy_key_in_table_map',
    label: 'bảng trong TABLE_QUERY_MAP tải THẲNG khoá nặng của bàn điều vận (dispatch-plan/sync/review/marks/od/decisions) — tín hiệu không mang kho ' +
           'nên ghi ở kho nào mọi bàn cũng tải lại. Đưa bảng vào DISPATCH_INPUT_TABLES / DISPATCH_PLAN_TABLES (hỏi dấu trước)',
    count: (s) => countMatches(['frontend/src/api'], ['.ts'],
      (line) => /^\s*\w+:\s*\[\[/.test(line) && /'dispatch-(plan|sync|review|marks|od|decisions)'\]/.test(line), s),
  },
  // Bộ lọc nhiều-chọn: FilterBar coi `selected=[]` là "Tất cả" (chip không active, "Xóa tất cả" đưa về []),
  // còn BE `parseListParam` coi `?x=` RỖNG là "KHÔNG giá trị nào" (hợp đồng gói 07). Gửi thẳng
  // `x: arr.join(',')` là hai đầu hiểu ngược nhau ⇒ bỏ tick hết = bảng TRỐNG với câu "không khớp bộ lọc".
  // Đo 16/09: tab Lệnh fill mất sạch lệnh sau khi bỏ tick "Chờ làm" (user: "Lệnh fill ko có dữ liệu?").
  // Luật: mảng lọc lên query phải qua `arr.length ? arr.join(',') : undefined` hoặc `arr.join(',') || undefined`.
  {
    key: 'list_param_join_without_empty_guard',
    label: 'tham số lọc dạng mảng gửi thẳng `key: arr.join(\',\')` không có guard rỗng — bỏ tick hết là bảng TRỐNG (FE coi rỗng = Tất cả, BE coi rỗng = không gì). Dùng `arr.join(\',\') || undefined`',
    count: (s) => countMatches(['frontend/src/pages'], ['.tsx'],
      (line) => /^\s*\w+:\s*[\w.]+\.join\(','\),?\s*$/.test(line), s),
  },
  // Thanh thao tác CHỌN-NHIỀU chèn một <div> vào luồng (giữa toolbar/band và bảng) ⇒ tick dòng đầu là bảng
  // co lại, dòng nhảy dưới con trỏ (user 16/09: "tick multi là hiện action lên, table không được resize").
  // Chuẩn: pill NỔI `fixed` (FloatingActionBar / Tồn kho) hoặc nút h-7 đặt sẵn TRÊN HEADER (Xuất kho, DO SAP).
  // Bắt: khối `<X>.size > 0 && (` với X là tên tập chọn, mà thẻ mở đầu ngay sau là <div> KHÔNG có `fixed`.
  {
    key: 'bulk_bar_inline_reflows_table',
    label: 'thao tác chọn-nhiều đặt ngoài pill nổi (div chèn vào luồng, hoặc nút/Button hiện theo `.size > 0` trên header) — dùng FloatingActionBar (user 29/09: một lối duy nhất, "như Tồn kho, action ở giữa")',
    // 29/09: mở rộng — trước chỉ bắt <div> chèn luồng; lối "nút h-7 trên header" (22/07) từng được coi là hợp lệ nên Xuất kho ·
    // DO SAP · Cảnh báo · Luân phiên ABC… mỗi trang một kiểu, Khách hàng thì có pill nhưng thao tác vẫn trên header. Nay mọi
    // nút/Button hiện theo điều kiện `.size > 0` (hoặc `.length > 0` của tập chọn) mà không nằm trong pill `fixed` đều đỏ.
    // Bên trong FloatingActionBar, điều kiện hiện nút là quyền/tình trạng (canEdit, isOpen…) chứ không phải `.size > 0`.
    count: (s) => {
      let n = 0
      for (const f of filesOf('frontend/src/pages', ['.tsx'])) {
        const lines = readFileSync(f, 'utf8').split(/\r?\n/)
        let inPill = false   // đang ở trong <FloatingActionBar …>…</FloatingActionBar> — nút hiện theo tập chọn ở đó là đúng chỗ
        lines.forEach((line, i) => {
          if (/<FloatingActionBar\b/.test(line)) inPill = true
          if (/<\/FloatingActionBar>/.test(line)) inPill = false
          if (inPill) return
          // chỉ TẬP CHỌN (`Set.size`) — `.length` của mảng chip trong form (Sổ đóng gói) hay danh sách trong hộp thoại không phải thanh thao tác
          if (!/\b(sel|selected|picked|checked|checkedIds|selectedIds|selectedOrderIds|selection)\w*\.size > 0\b.*&& \($/.test(line)) return
          for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
            const t = lines[j].trim()
            if (!t || t.startsWith('//') || t.startsWith('{/*') || t.startsWith('/*') || t.startsWith('*')) continue
            if ((/^<div\b/.test(t) && !/\bfixed\b/.test(t)) || /^<(button|Button)\b/.test(t)) { n++; if (s && s.length < 5) s.push(`${f.slice(ROOT.length + 1)}:${j + 1}`) }
            break
          }
        })
      }
      return n
    },
  },
  // ÁP THAM SỐ URL (?tab= ?trip= ?route=) phải khoá theo `useLocation().key` — MỘT lần cho mỗi LƯỢT
  // ĐIỀU HƯỚNG. Hai cách khoá sai đều đã nổ trên tay người dùng, cả hai đều không sinh lỗi nào:
  //  · khoá theo state đang hiển thị (`t !== f.tab`) ⇒ bấm tab khác bị kéo ngược (12/09);
  //  · khoá theo GIÁ TRỊ tham số ⇒ bấm lại chính link đang mở thì React Router replace về cùng URL,
  //    tham số không đổi, effect bỏ qua ⇒ link chết (16/09: Hộp việc → tab → bấm lại "Cần đưa ra").
  {
    key: 'url_param_applied_by_value',
    label: 'ref "đã áp tham số URL" khoá theo GIÁ TRỊ tham số thay vì useLocation().key — bấm lại đúng link đang mở sẽ không có tác dụng',
    count: (s) => {
      let n = 0
      for (const f of filesOf('frontend/src', ['.tsx'])) {
        const src = readFileSync(f, 'utf8')
        if (!/useSearchParams\s*\(/.test(src)) continue
        if (!/\w*[Aa]pplied\w*\s*=\s*useRef/.test(src)) continue
        if (/useLocation\s*\(\s*\)/.test(src)) continue
        n++
        if (s && s.length < 5) s.push(f.slice(ROOT.length + 1))
      }
      return n
    },
  },
  // "Mọi view mới phải có mặt trong phân quyền" (user chốt 19/08): route trang mới trong App.tsx
  // PHẢI bọc PermissionRoute/ExternalRoute/DashboardRoute. Baseline 3 = 3 route MỞ CHỦ ĐÍCH:
  // /wms/alerts (tab Cá nhân = feed của mình) · /settings (tài khoản cá nhân) · /wms/multi-scan
  // (trang test). Thêm route KHÔNG gate mới → tăng số → CI đỏ, buộc khai quyền đủ 5 việc.
  {
    key: 'route_without_permission',
    label: 'route trang trong App.tsx KHÔNG bọc PermissionRoute — view mới phải được phân quyền (5 route mở là chủ đích: Thông báo · Quét loạt thử · Cài đặt tài khoản · Hỗ trợ /help + /help/:id — 19/11, từng bài tự lọc theo quyền module ở help/registry.ts)',
    count: (s) => countMatches(['frontend/src/App.tsx'], ['.tsx'],
      l => /<Route path=/.test(l) && /element=\{/.test(l)
        && !/(PermissionRoute|ExternalRoute|DashboardRoute|<Login|Navigate)/.test(l), s),
  },
  // Cửa CÔNG KHAI (khai trong app.ts, trước verifyToken) mà chạm DB phải có van theo IP (11/10, user duyệt TODO 12/09):
  // health · telemetry/digest · telemetry/client-error từng mở không van — ai gõ dồn là máy chủ bận theo. Cửa mới không
  // bọc `publicLimiter` ⇒ tăng số ⇒ CI đỏ. /api/version chỉ trả SHA, không chạm DB — miễn.
  {
    key: 'public_route_without_rate_limit',
    label: 'route công khai trong app.ts (app.get/post /api/…) không bọc publicLimiter — cửa không đăng nhập mà chạm DB phải có van theo IP',
    count: (s) => countMatches(['backend/src/app.ts'], ['.ts'],
      l => /^app\.(get|post|put|patch|delete)\('\/api\//.test(l) && !/Limiter/.test(l) && !/'\/api\/version'/.test(l), s),
  },
  // Tập mã camera đọc được khai MỘT CHỖ (utils/scanEngine). Khai literal ở màn quét mới = màn đó
  // lệch với luồng thật (21/08: cả app từng chỉ khai QR nên mã vạch 1D bị bỏ qua ÂM THẦM).
  {
    key: 'scan_formats_declared_outside_engine',
    label: 'khai formats quét bằng literal ngoài utils/scanEngine.ts — dùng NATIVE_FORMATS/ZXING_FORMATS thay vì chép danh sách',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (line, file) => /formats:\s*\[\s*'/.test(line) && !file.endsWith('scanEngine.ts'), s),
  },
  // Tablist cuộn ngang + justify-center = TAB ĐẦU KHÔNG BẤM ĐƯỢC trên phone (đo 21/08: Cài đặt WMS
  // 390px, scrollLeft đã 0 mà tab "Kho"/"Loại kho" vẫn ở x âm ⇒ không cuộn tới). Lỗi chỉ hiện khi
  // số tab đủ nhiều nên rất dễ tái sinh lúc thêm tab.
  {
    key: 'tablist_center_blocks_scroll',
    label: 'TabsList căn giữa (justify-center) — tablist tràn thì tab ĐẦU nằm ngoài vùng cuộn, phone không bấm được (dùng justify-start)',
    count: (s) => countMatches(['frontend/src/components/ui/tabs.tsx'], ['.tsx'],
      l => /justify-center/.test(l) && /inline-flex h-10/.test(l), s),
  },
  // Cùng họ với luật trên, nhưng là dải tab TỰ CHẾ (không qua TabsList): hàng flex CO ĐƯỢC
  // (`flex-1 min-w-0`) render một danh sách nút `whitespace-nowrap`. Container co lại, nút thì
  // không ⇒ nút cuối TRÀN RA NGOÀI MÀN và nằm dưới phần tử bên cạnh (thường là nút Lọc). KHÔNG
  // lỗi nào nổ, tsc/build/QA đều xanh, chỉ người cầm điện thoại mới thấy. Đo 12/09 ở Việc cần làm:
  // 4 tab cần 351 px trong khung 248 px ⇒ thủ kho không bấm nổi tab "Sắp quét" của chính mình.
  // Hàng như vậy phải khai một trong: flex-wrap · overflow-x-auto · grid-cols-* · sm:flex (mobile
  // đi lối khác). Luật đã thử ngược trên bản lỗi (cd5752de) = ĐỎ 1, bản vá = 0.
  {
    key: 'shrinking_flex_row_of_nowrap_chips',
    label: 'hàng flex CO ĐƯỢC (flex-1 min-w-0) render danh sách nút — nút cuối tràn ra ngoài màn điện thoại và bị phần tử bên cạnh đè; khai flex-wrap / overflow-x-auto / grid-cols-* / sm:flex',
    count: (s) => {
      const re = /className=(?:"|\{`)([^"`]*\bflex\b[^"`]*\bflex-1\b[^"`]*\bmin-w-0\b[^"`]*|[^"`]*\bflex-1\b[^"`]*\bmin-w-0\b[^"`]*\bflex\b[^"`]*)(?:"|`\})\s*>\s*\{?\s*[\w.]+\.map\(/g
      let n = 0
      for (const f of filesOf('frontend/src', ['.tsx'])) {
        const src = readFileSync(f, 'utf8')
        let m
        while ((m = re.exec(src))) {
          if (/flex-wrap|overflow-x-auto|overflow-auto|grid-cols|sm:flex/.test(m[1])) continue
          n++
          if (s && s.length < 5) s.push(f.slice(ROOT.length + 1))
        }
      }
      return n
    },
  },
  // Gửi PHẦN TỬ ĐẦU của một mảng vào trường số ít = cắt danh sách còn 1 người mà không báo gì.
  // Đo 12/09: màn "Bắt đầu chuyến" và "Sửa thông tin xe" cho tick NHIỀU lái xe nâng, tên vẫn hiện
  // đủ trên chuyến (chuỗi `..._names` lưu riêng) nhưng chỉ một người thật sự được giao việc —
  // những người còn lại mở "Việc cần làm" thấy bảng trống, chuông cũng không tới. Không lỗi nào nổ.
  // Cột số ít là dạng CŨ giữ cho tương thích; đường ghi mới phải gửi MẢNG (BE tự lo dạng cũ).
  // Bỏ qua dòng chú thích — chính luật này từng tự bắt câu ghi chú của mình (bẫy `as_any`).
  {
    key: 'first_of_list_sent_as_singular',
    label: 'gửi `<x>_id: <x>Ids[0]` — cắt danh sách nhiều người/nhiều mục còn MỘT mà giao diện vẫn hiện đủ; gửi cả mảng',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\b\w+_id\s*:\s*\w*[Ii]ds\s*\[\s*0\s*\]/.test(line), s),
  },
  {
    key: 'component_defined_inside_component',
    label: 'component con có Ô NHẬP khai trong body component cha — remount mỗi lần state đổi, ô mất focus sau 1 ký tự (đưa ra module-level)',
    count: (s) => countInnerComponentWithInput(s),
  },
  {
    key: 'catalogue_full_load',
    label: 'ô chọn nạp CẢ DANH MỤC về trình duyệt (useLocationsReal/useMaterials thiếu `limit` · useTmsVehicles không lọc ĐVVT · gọi thẳng apiClient.get danh mục không tham số) — ' +
           'đo 15/08: 1 kho 1.517 vị trí = 616KB + hàng chục round-trip MỖI LẦN mở màn; phải `search` + `limit: 50` ' +
           '(+ hook by-ids giữ nhãn giá trị đang chọn). Chỉ trang CẤU HÌNH/danh mục gốc mới được lấy cả danh sách',
    count: (s) => countCatalogueFullLoad(s),
  },
  // Sơ đồ xếp xe: cỡ khối phải đi qua `cartonBoxOf` (loadPlan.ts). Tự `hasDims ? … : assumedCarton.l`
  // ở màn nào là màn đó vẽ 1 CÁI = 1 THÙNG giả định — 200 quạt (4.000 cái/pallet) thành 2m³ phủ kín
  // nóc xe, mọi pallet trông cao bằng nhau (user báo 27/08). Nhánh suy cỡ từ quy cách nằm 1 chỗ.
  {
    key: 'assumed_carton_used_directly',
    label: 'lấy cỡ thùng GIẢ ĐỊNH làm giá trị dự phòng tại chỗ (`? … : assumedCarton.x` / `?? assumedCarton.x`) — ' +
           'phải gọi `cartonBoxOf` trong utils/loadPlan.ts để mã bán theo cái suy cỡ từ quy cách cái/pallet',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      l => /(:|\?\?)\s*assumedCarton\s*\./.test(l) && !/^\s*(\/\/|\*)/.test(l), s),
  },
  {
    key: 'scan_icon_not_unified',
    label: 'nút/nhãn HÀNH ĐỘNG QUÉT dùng icon riêng thay vì `ScanIcon` — user chốt 21/08 "mỗi chỗ 1 icon là k đc"; ' +
           '`QrCode` chỉ còn để nói về TEM QR (trang In tem, cờ không-theo-dõi-QR), `Camera` cho CHỤP ẢNH',
    count: (s) => countScanIconDivergence(s),
  },
  {
    key: 'location_picker_without_scan',
    label: 'màn có ô chọn/lọc VỊ TRÍ mà KHÔNG có nút quét tem vị trí (thiếu `LocationScanButton`) — ' +
           'user chốt 21/08 "tất cả chức năng liên quan tới chọn vị trí" phải quét được; mã vị trí dài ' +
           '(D_TP1_A81_T4) nên gõ tay là nguồn sai chỗ. Màn mới dùng hook vị trí thì gắn nút quét luôn',
    count: (s) => countLocPickerWithoutScan(s),
  },
  {
    key: 'wedge_ime_path_missing',
    label: 'useWedgeScanner mất đường đọc IME (listener `input`) — DataWedge tắt "Send Characters as Events" thì ' +
           'keydown ra key="Unidentified" (229) và MỌI màn quét chết câm, chữ vẫn vào ô nên nhìn như "phải bấm Enter ' +
           'mới ra kết quả" (user báo 22/08, tái hiện được). Không được rút về chỉ nghe keydown',
    count: () => {
      const src = readFileSync(join(ROOT, 'frontend/src/hooks/useWedgeScanner.ts'), 'utf8')
      return /addEventListener\('input'/.test(src) && /insertCompositionText/.test(src) ? 0 : 1
    },
  },
  {
    key: 'wedge_always_enabled',
    label: 'useWedgeScanner đăng ký với enabled=true CỨNG — máy đọc súng là MODULE-LEVEL: bắt chuỗi phím nhanh/IME ' +
           'ở MỌI ô nhập rồi TRẢ LẠI giá trị cũ, nên form/dialog mở mà máy còn armed thì bàn phím điện thoại (chèn ' +
           'cả cụm ký tự) bị xoá trắng chữ đang gõ (bug biển số vãng lai 25/08). Điều kiện "màn đang cần súng / form ' +
           'đang mở" phải nằm ở THAM SỐ enabled, không phải return sớm trong callback. Chỉ scan sheet mount-có-điều-kiện ' +
           'mới được để true — baseline khoá đúng số đó',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (l, f) => !f.endsWith(`hooks${sep}useWedgeScanner.ts`)
        && (/useWedgeScanner\(.*,\s*true\s*\)/.test(l) || /^\s*\},\s*true\s*\)/.test(l)), s),
  },
  {
    key: 'filterbar_without_sheetbutton',
    label: 'trang render <FilterBar> mà KHÔNG có <FilterSheetButton> — FilterBar gốc là `hidden sm:flex` nên ' +
           'trên điện thoại nó BIẾN MẤT hoàn toàn: browser lọc được, mobile không (bắt 25/08 ở WMSSettings + ' +
           'TMSSettings, 6 tab). Mỗi chỗ <FilterBar defs={X}/> phải kèm <FilterSheetButton defs={X} className="sm:hidden"/>',
    count: (s) => {
      let n = 0
      for (const f of filesOf('frontend/src/pages', ['.tsx'])) {
        const src = readFileSync(f, 'utf8')
        if (/<FilterBar[\s>]/.test(src) && !/FilterSheetButton/.test(src)) {
          n++
          if (s && s.length < 5) s.push(f.slice(ROOT.length + 1))
        }
      }
      return n
    },
  },
  {
    key: 'scan_input_disabled_drops_focus',
    label: 'ô nhập mã của màn QUÉT dùng `disabled` lúc đang tra — trình duyệt GỠ focus khỏi ô, mà focus là thứ ' +
           'duy nhất giữ cho súng PDA chế độ IME bắn được ⇒ phát bắn kế tiếp rơi vào hư không, KHÔNG báo gì ' +
           '(user báo 22/08). Dùng `readOnly` + lấy lại focus trong `finally` của lượt tra',
    count: (s) => countScanInputDisabled(s),
  },
  {
    key: 'upload_without_preflight',
    label: 'route upload file KHÔNG có "kiểm trước khi ghi" — mọi upload phải chèn `isPreflight(req)` giữa pha kiểm và pha ghi ' +
           '(utils/uploadPreflight; chuẩn user chốt 29/07: xem vấn đề của file + bấm Xác nhận mới ghi)',
    count: (s) => countUploadsMissingPreflight(s),
  },
  // FILE MẪU nạp Excel MỘT cửa dựng: `downloadTemplate` (utils/excelTemplate) — sheet dữ liệu chỉ có dòng tên cột, ví dụ ở sheet
  // "Hướng dẫn". 19/11 sửa riêng mẫu Mã hàng (C125) mà 7 mẫu khác vẫn để ví dụ trên sheet dữ liệu ⇒ nạp nguyên file mẫu là ghi thật
  // (sửa đè vị trí, thêm cước, tạo chuyến…) — C125 LẶP 20/11. Mẫu tự `saveWorkbook(wb, 'mau_…')` = đỏ.
  // Ngoại lệ: mẫu Định mức (buildRecipeTemplate — sheet dữ liệu chỉ có công thức tra tên, ví dụ ở Hướng dẫn; test recipeTemplate.test.ts).
  {
    key: 'template_not_via_helper',
    label: 'file mẫu nạp Excel tự dựng (`saveWorkbook(wb, \'mau_…\')`) — dùng `downloadTemplate({ header, examples, … })` của utils/excelTemplate (ví dụ KHÔNG được nằm trên sheet dữ liệu)',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (l, f) => /saveWorkbook\([^,]+,\s*[`'"](mau_|template_|Mau-)/i.test(l) && !f.endsWith(`ProductionRecipes.tsx`), s),
  },
  // Thân request nạp Excel MỘT cửa: `excelUploadBody` (api/hooks.ts) — file > 4 MB tự đi qua kho tạm vì Vercel chặn thân
  // > 4,5 MB (413 thô). Hook tự `new FormData()` + `.append('file', …)` thì file lớn chết ở Vercel — 20/11 hook Chi phí kho
  // còn tự dựng. File KHÔNG phải Excel (ảnh…) mà cần append 'file' thì thêm ngoại lệ có lý do ở đây.
  {
    key: 'upload_body_without_helper',
    label: 'hook nạp file tự `.append(\'file\', …)` — dùng `excelUploadBody(file, { …ô kèm })` (file > 4 MB đi kho tạm, Vercel chặn > 4,5 MB)',
    count: (s) => countMatches(['frontend/src'], ['.ts', '.tsx'],
      (l, f) => /\.append\(\s*['"]file['"]/.test(l) && !(f.endsWith(`${sep}api${sep}hooks.ts`) && /^\s*form\.append\('file', file\)/.test(l)), s),
  },
  // Ô EXCEL SAI KIỂU (C209, 27/12): "1,900" gõ chữ đọc thành 1,9 · ô ngày chỉ gõ 2026 đọc thành năm 1905 — ghi êm vào sổ. Luật MỘT nguồn
  // utils/excelCellRules (BE + mirror FE). Cửa đọc sheet mới phải soi ô: khai `kind` ở FieldDef rồi báo `badCells`, hoặc gọi numberCellProblem /
  // dayCellProblem. Đếm theo FILE có đọc sheet mà không chạm luật nào. Test hành vi từng cửa: backend/tests/unit/uploadWrongType.test.ts.
  {
    key: 'excel_cells_unchecked',
    label: 'file đọc sheet Excel mà không soi ô sai kiểu — khai `kind: num | dec | day` ở FieldDef và báo `badCells`, hoặc gọi numberCellProblem / dayCellProblem (utils/excelCellRules), rồi thêm cửa vào uploadWrongType.test.ts',
    count: (s) => {
      let n = 0
      for (const f of [...filesOf('backend/src', ['.ts']), ...filesOf('frontend/src', ['.ts', '.tsx'])]) {
        if (f.endsWith(`${sep}excelHeader.ts`)) continue
        const t = readFileSync(f, 'utf8').split(/\r?\n/).filter(l => !/^\s*(\/\/|\*|import )/.test(l)).join('\n')
        if (!/parseSheetByHeader\(|sheet_to_json/.test(t)) continue
        if (/badCells|numberCellProblem\(|dayCellProblem\(|rowCellProblems\(|planRecipeImport\(|readUploadRow\(/.test(t)) continue
        n++; if (s && s.length < 5) s.push(f.slice(ROOT.length + 1))
      }
      return n
    },
  },
  {
    key: 'excel_date_parsed_by_hand',
    label: 'tự đọc ngày của ô Excel (`SSF.parse_date_code` / mốc 25569) — dùng `parseExcelDate` của utils/excelCellRules (năm 2000–2099, ngày trước tháng sau, có trên lịch)',
    count: (s) => countMatches(['backend/src', 'frontend/src'], ['.ts', '.tsx'], (l) => /SSF\.parse_date_code|\b25569\b/.test(l) && !/^\s*(\/\/|\*)/.test(l), s),
  },
  // Chính sách mật khẩu MỘT nguồn (utils/passwordPolicy BE + mirror FE). Trước 03/09 có 4 bản `length < 6|8` rải
  // ở controller/form ⇒ "12345678" đặt được. Tự viết `password.length <` / `pwd.length <` ngoài file policy = đỏ.
  {
    key: 'password_rule_hand_rolled',
    label: 'kiểm độ dài/độ mạnh mật khẩu tự viết (`*password*.length <`, `pwd.length <`) — phải gọi passwordError() của utils/passwordPolicy',
    count: (s) => countMatches(['backend/src', 'frontend/src', 'backend/prisma'], ['.ts', '.tsx'],
      (l, f) => !f.endsWith(`passwordPolicy.ts`) && /\b\w*(password|passwd|pwd)\w*\.length\s*<\s*\d/i.test(l), s),
  },
  // Ô GỘP trong file Excel: `sheet_to_json` đọc mọi ô của vùng gộp trừ ô trái-trên là RỖNG, nên dòng
  // dưới mất giá trị và bị vòng parse bỏ ÂM THẦM (hoặc làm hỏng cả file khi cửa đó all-or-nothing).
  // Luật có sẵn từ 27/08 (`expandMergedCells`) nhưng chỉ 2/6 cửa gọi — 07/09 phải đi vá 4 cửa còn
  // lại. Cửa upload MỚI quên gọi = đỏ ngay, không chờ ai đó gửi file gộp ô rồi mới biết.
  {
    key: 'upload_without_merge_expand',
    label: 'cửa upload Excel KHÔNG trải ô gộp — mọi chỗ đọc workbook phải gọi `expandMergedCells(ws)` trước khi parse (utils/excelHeader)',
    count: (s) => countUploadsMissingMergeExpand(s),
  },
  // Ô số lượng (QtyInput) nhận value = SỐ BASE; mã không entry (KG/L/BAG) là THẬP PHÂN. `parseInt(state)` cắt phần lẻ rồi
  // ô vẽ lại theo số đã cắt ⇒ gõ 995,5 kg ô quay về 995 — không nhập được số lẻ (19/11, C123b: 9 chỗ — quét nhập, xuất,
  // nhặt lẻ, tách pallet…). Dùng Number(state).
  {
    key: 'qtyinput_value_parseint',
    label: 'ô số lượng `value={…parseInt(…)}` — cắt phần lẻ hàng KG/L ⇒ không gõ được số lẻ; dùng Number(…)',
    count: (s) => countMatches(['frontend/src'], ['.tsx'], (l) => /value=\{[^}]*\bparseInt\(/.test(l), s),
  },
  {
    // ST-45 (15/12): Nhặt lẻ + hai cửa quét Xuất kho đọc ô số lượng bằng parseInt ⇒ 12,5 KG thành 12 âm thầm (mã có thùng
    // thì BE đã chặn số lẻ bằng qtyIntegerError — cắt ở FE là che lỗi đó). Ô số lượng đọc qua parseVnNumber.
    // ST-46 (15/12, LẶP): ô Điều chỉnh tồn đọc `parseInt(adjInput)` / `parseFloat(adjInput)` — lọt vì tên biến không chứa qty ⇒
    // mở rộng: parseFloat + ô nhập tên `…Input` ("1.000" thành 1, "1,5" thành 1).
    key: 'parseint_qty_state',
    label: 'đọc ô số lượng bằng `parseInt/parseFloat(…cartons|qty|…Input)` — sai số VN "1.000" / "1,5"; dùng parseVnNumber',
    count: (s) => countMatches(['frontend/src'], ['.tsx', '.ts'], (l) => /\bparse(Int|Float)\([^)]*([Cc]arton|[Qq]ty|[Qq]uantity|[a-z]Input\b)/.test(l), s),
  },
  {
    // ST-45 (15/12): bắn lại đúng tem để Lưu — chuỗi súng đọc là thô (tem V2 ";"), mã BE trả đã chuẩn hoá ⇒ so thẳng không bao
    // giờ khớp. Mọi điểm so tem với mã pallet đi qua normalizeQR (CLAUDE.md "Mọi điểm quét gọi normalizeQR").
    key: 'wedge_compare_without_normalize',
    label: "so tem súng quét (`src === 'wedge'`) với pallet_code mà không qua normalizeQR",
    count: (s) => countMatches(['frontend/src'], ['.tsx'], (l) => /src === 'wedge'.*pallet_code/.test(l) && !/normalizeQR\(/.test(l), s),
  },
]

// Vi phạm = hàm có `readWorkbookSafe(`/`XLSX.read(` mà trong 40 dòng kế KHÔNG có `expandMergedCells`.
// Cắt theo hàm (`export async function`) để không tính lây sang cửa upload kế bên trong cùng file.
function countUploadsMissingMergeExpand(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src', ['.ts'])) {
    if (f.endsWith('excelHeader.ts')) continue   // chính nơi định nghĩa helper, không phải cửa upload
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!/\b(readWorkbookSafe|XLSX\.read)\s*\(/.test(line)) return
      const end = lines.findIndex((l, j) => j > i && /^(export )?(async )?function /.test(l))
      const block = lines.slice(i, end > i ? Math.min(end, i + 40) : i + 40).join('\n')
      if (/expandMergedCells\s*\(/.test(block)) return
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
    })
  }
  return n
}

// Ô nhập của màn quét = `<Input ref={inputRef}` trong file có `useWedgeScanner`. Vi phạm khi khối
// khai báo ô đó (8 dòng kế) có `disabled=` — `disabled` gỡ focus, súng chế độ IME hết đích chèn chữ.
function countScanInputDisabled(sampleOut) {
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const src = readFileSync(f, 'utf8')
    if (!src.includes('useWedgeScanner')) continue
    const lines = src.split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!/ref=\{inputRef\}/.test(line)) return
      if (!/disabled=\{/.test(lines.slice(i, i + 8).join('\n'))) return
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
    })
  }
  return n
}

// Khai báo component trong body hàm khác = dòng thụt lề ≥2 space, `const <TênHoa> = (`. Chỉ tính vi
// phạm khi thân nó (≤16 dòng đầu) có ô nhập — đó là ca làm mất focus. Cụm thuần hiển thị (Tile/Row/
// Info) không đếm: remount vô hại, ép sửa chỉ tạo churn.
function countInnerComponentWithInput(sampleOut) {
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!/^\s{2,}(const [A-Z][A-Za-z0-9]*\s*=\s*\(|function [A-Z][A-Za-z0-9]*\s*\()/.test(line)) return
      const body = lines.slice(i, i + 16).join('\n')
      if (!/<Input\b|<input\b|<textarea\b|<Textarea\b|onChange=/.test(body)) return
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
    })
  }
  return n
}

// Đếm số lần `inertReason` xuất hiện BÊN TRONG khai báo `const orderInfoJSX = (…)` của trang chi
// tiết Xuất (khối đó bọc `hidden sm:block` nên mobile không thấy). Banner phải render ngoài khối.
function countInertBannerInDesktopOnly(sampleOut) {
  const f = 'frontend/src/pages/wms/OutboundDetail.tsx'
  let src = ''
  try { src = readFileSync(join(ROOT, f), 'utf8') } catch { return 0 }
  const lines = src.split(/\r?\n/)
  const start = lines.findIndex(l => /const orderInfoJSX\s*=\s*\(/.test(l))
  if (start < 0) return 0
  let n = 0
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s{0,2}\)\s*$/.test(lines[i])) break            // hết khối JSX
    if (lines[i].includes('inertReason')) {
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f}:${i + 1}: ${lines[i].trim().slice(0, 100)}`)
    }
  }
  return n
}

// Mỗi khối tạo DeliverySlot trong bộ QA: quét 8 dòng sau đó, gặp `date: today` = vi phạm.
function countQaSlotFixtureOnToday(sampleOut) {
  let n = 0
  for (const f of filesOf('scripts/qa', ['.mjs'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!/'DeliverySlot'\s*,\s*'POST'/.test(line)) return
      const vung = lines.slice(i, i + 8).join('\n')
      if (/\bdate:\s*today\b/.test(vung)) {
        n++
        if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
      }
    })
  }
  return n
}

// Từ dòng đánh dấu ô "Loại kho" của lưới Kế hoạch VC, quét 30 dòng tiếp: phải có booking_category.
// 1 = vi phạm (ô sẽ trống với chuyến chờ dữ liệu SAP), 0 = đạt.
function countCargoCellWithoutDoor(sampleOut) {
  const f = 'frontend/src/pages/tms/TMSBookings.tsx'
  let src = ''
  try { src = readFileSync(join(ROOT, f), 'utf8') } catch { return 0 }
  const lines = src.split(/\r?\n/)
  const at = lines.findIndex(l => /\{\/\* Loại kho — merge qua tất cả rows/.test(l))
  if (at < 0) return 0                       // đổi cấu trúc thì luật này không còn neo được
  const vung = lines.slice(at, at + 30).join('\n')
  if (vung.includes('booking_category')) return 0
  sampleOut?.push(`${f}:${at + 1}: ô Loại kho không tham chiếu booking_category`)
  return 1
}

// Mỗi state tìm lấy từ filter store (`const search = tf.search`) phải có 1 ô `<SearchInput` tương
// ứng trong CÙNG file. Thiếu = ô tìm chết (state + logic lọc có, chỗ gõ không có).
function countDeadSearchState(sampleOut) {
  let miss = 0
  for (const f of filesOf('frontend/src/pages', ['.tsx'])) {
    const src = readFileSync(f, 'utf8')
    const declared = [...src.matchAll(/const\s+\w+\s*=\s*\w+\.search\b/g)].length
    if (!declared) continue
    const rendered = [...src.matchAll(/<SearchInput\b/g)].length
    if (rendered < declared) {
      miss += declared - rendered
      if (sampleOut && sampleOut.length < 5)
        sampleOut.push(`${f.slice(ROOT.length + 1)} — khai ${declared} state tìm nhưng chỉ render ${rendered} ô SearchInput`)
    }
  }
  return miss
}

// File có overlay ẩn-bằng-CSS (`${open ? '' : 'hidden'}`) thì mọi thẻ <QRScanner …> trong file
// phải mang prop `active` (thường active={open}) — thiếu = camera vẫn giữ stream khi overlay đóng.
// N+1 PostgREST: `.map(async …)` mà trong thân có gọi supabase và KHÔNG chia lô.
// Gốc rễ (đo 14/08): gợi ý vị trí nhập chạy 1 truy vấn / 1 VỊ TRÍ — kho Bàu Bàng 1.517 vị trí =
// 1.517 request mỗi lần tạo phiếu nhập, trong khi pool PostgREST chỉ ~10 khe ⇒ nghẽn CẢ APP.
// Loại lỗi này KHÔNG có triệu chứng trên màn hình (không lỗi, không cảnh báo) nên sống sót rất lâu.
// Chia lô (`.slice(i, i + N)`) thì không tính — đó là cách xử ĐÚNG khi buộc phải gọi từng dòng.
function countNPlus1SupabaseInMap(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src', ['.ts'])) {
    const src = readFileSync(f, 'utf8')
    const lines = src.split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!/\.map\(\s*async\b/.test(line)) return
      // Đã chia lô — trên chính dòng đó (`arr.slice(i, i+8).map(async …)`) hoặc ở dòng ngay trên
      // (`const batch = arr.slice(i, i+8)` rồi `batch.map(async …)`). Chia lô là cách xử ĐÚNG khi
      // buộc phải gọi từng dòng, không tính là vi phạm.
      if (/\.slice\(/.test(line) || /\.slice\(/.test(lines[i - 1] ?? '')) return
      const body = lines.slice(i, i + 12).join('\n')        // thân callback (đủ để thấy lời gọi)
      if (!/\bsupabase\s*\.\s*(from|rpc)\b/.test(body)) return
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
    })
  }
  return n
}

function countKeepMountedScannerWithoutActive(sampleOut) {
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const src = readFileSync(f, 'utf8')
    if (!src.includes("? '' : 'hidden'")) continue
    for (const m of src.matchAll(/<QRScanner\b[^>]*>/g)) {
      if (!/\bactive=/.test(m[0])) {
        n++
        if (sampleOut && sampleOut.length < 5)
          sampleOut.push(`${f.slice(ROOT.length + 1)} — <QRScanner> trong overlay keep-mounted thiếu active=`)
      }
    }
  }
  return n
}

// Thẻ bồn MES không cắt "…": đếm class truncate / text-ellipsis / textOverflow trong các file vẽ bồn.
const TANK_CARD_FILES = ['frontend/src/components/wms/production/TankMap2D.tsx', 'frontend/src/components/wms/production/TankMimic.tsx']
function countEllipsisOnTankCard(sampleOut) {
  let n = 0
  for (const rel of TANK_CARD_FILES) {
    const f = join(ROOT, rel)
    if (!existsSync(f)) continue
    readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return
      const hits = line.match(/(?<![\w-])(truncate|text-ellipsis)(?![\w-])|textOverflow/g)
      if (!hits) return
      n += hits.length
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${rel}:${i + 1} — ${hits.join(', ')}`)
    })
  }
  return n
}

// Bắt className của <TableHead> (kể cả xuống dòng) chứa từ `relative` — position class truyền vào
// đè `sticky` của base qua tailwind-merge nên header không còn dính khi cuộn.
function countTableHeadRelative(sampleOut) {
  let n = 0
  for (const f of filesOf('frontend/src', ['.tsx'])) {
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/<TableHead\b[\s\S]{0,200}?className=\{?[`"]([^`"]*)[`"]/g)) {
      if (/\brelative\b/.test(m[1])) {
        n++
        if (sampleOut && sampleOut.length < 5)
          sampleOut.push(`${f.slice(ROOT.length + 1)}:${src.slice(0, m.index).split('\n').length}`)
      }
    }
  }
  return n
}

// Soi TỪNG route `upload.single('file'), <ns>.<fn>` → mở controller của <ns> → thân hàm <fn> có
// `isPreflight` không. Bắt được cả upload MỚI thêm sau này (không phải danh sách cứng).
function countUploadsMissingPreflight(sampleOut) {
  let miss = 0
  for (const routeFile of ['backend/src/routes/wms.ts', 'backend/src/routes/masterdata.ts', 'backend/src/routes/tms.ts', 'backend/src/routes/hr.ts']) {
    let src
    try { src = readFileSync(join(ROOT, routeFile), 'utf8') } catch { continue }
    // \s+ chứ không phải 1 space: masterdata.ts canh cột import bằng nhiều space
    const imports = new Map([...src.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+)'/g)].map(m => [m[1], m[2]]))
    for (const m of src.matchAll(/upload\.single\('file'\),\s*(\w+)\.(\w+)/g)) {
      const [, ns, fn] = m
      const rel = imports.get(ns)
      if (!rel) { miss++; sampleOut?.push(`${routeFile}: không tra được controller của "${ns}"`); continue }
      let ctrl
      try { ctrl = readFileSync(join(ROOT, 'backend/src/routes', rel + '.ts'), 'utf8') } catch { miss++; sampleOut?.push(`${routeFile}: không đọc được ${rel}`); continue }
      // thân hàm = từ "export async function fn(" tới "export " tiếp theo
      const start = ctrl.indexOf(`export async function ${fn}(`)
      if (start < 0) { miss++; sampleOut?.push(`${rel}: không thấy hàm ${fn}`); continue }
      const next = ctrl.indexOf('\nexport ', start + 10)
      const body = ctrl.slice(start, next < 0 ? undefined : next)
      // uploadKhvc gọi processVehicleGroups (hàm dùng chung) — nhánh preflight nằm ở đó, chấp nhận cả 2 dấu hiệu
      if (!/isPreflight\(/.test(body) && !/processVehicleGroups\(/.test(body)) {
        miss++
        if (sampleOut && sampleOut.length < 5) sampleOut.push(`${rel}.${fn} — thiếu isPreflight (route ${routeFile})`)
      }
    }
  }
  return miss
}

// ── 11/09: TẦNG MÁY của hệ "lỗi chết hai lần" (docs/qa/BUG_CLASSES.md) ─────────────────────────
// File import client supabase KHÔNG kiểu. File MỚI phải dùng `db` (createClient<Database>) để tên
// bảng/cột sai, INSERT thiếu id/updated_at, trạng thái ngoài enum → lỗi tsc chứ không phải 23502/22P02 lúc chạy.
function countUntypedSupabaseFiles(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src', ['.ts'])) {
    if (f.endsWith(`lib${sep}supabase.ts`)) continue
    const src = readFileSync(f, 'utf8')
    if (/import\s*\{[^}]*\bsupabase\b[^}]*\}\s*from\s*'[^']*lib\/supabase'/.test(src)) {
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(f.slice(ROOT.length + 1))
    }
  }
  return n
}
// NGÀY: kiểm bằng regex `^\d{4}-\d{2}-\d{2}$` là kiểm DẠNG chứ không kiểm LỊCH — '2026-13-99' /
// '2026-02-31' khớp regex rồi nổ 22008 ở Postgres ⇒ 500 rác (làm rule "lỗi BE 24h" kêu oan).
// `utils/dates.ts` đã nhận là có ratchet này từ 30/08 nhưng CHƯA AI VIẾT, nên 15/09 một file mới lại
// chép regex và vấp đúng lỗi cũ. Đếm mọi chỗ tự viết regex ngày trong controller/service mà KHÔNG
// nằm cùng dòng/khối với `isDay` — dùng `isDay` của utils/dates là đường đúng duy nhất.
function countDateRegexWithoutCalendarCheck(sampleOut) {
  let n = 0
  const RE = /\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//
  for (const dir of ['backend/src/controllers', 'backend/src/services', 'backend/src/routes']) {
    for (const f of filesOf(dir, ['.ts'])) {
      const lines = readFileSync(f, 'utf8').split(/\r?\n/)
      lines.forEach((ln, i) => {
        if (!RE.test(ln)) return
        // Cho qua nếu chính dòng đó (hoặc 2 dòng kề) đã gọi kiểm LỊCH
        const near = lines.slice(Math.max(0, i - 2), i + 3).join('\n')
        if (/isDay|dayOrNull|Date\.parse|Date\.UTC/.test(near)) return
        n++
        if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`)
      })
    }
  }
  return n
}
// Helper BE tự nhận là MIRROR của FE (đầu file có chữ "mirror") thì phải có phép kiểm so hai bản trên cùng
// input: backend/tests/mirror/<tên file>.mirror.test.ts. "Phải khớp nhau" chỉ là ghi chú cho tới khi có máy so.
function countMirrorHelpersWithoutTest(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src/utils', ['.ts'])) {
    const head = readFileSync(f, 'utf8').split(/\r?\n/).slice(0, 40).join('\n')
    if (!/mirror/i.test(head)) continue
    const name = f.split(sep).pop().replace(/\.ts$/, '')
    try { statSync(join(ROOT, 'backend/tests/mirror', `${name}.mirror.test.ts`)) }
    catch {
      n++
      if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)} → thiếu backend/tests/mirror/${name}.mirror.test.ts`)
    }
  }
  return n
}
// Tên bảng code gọi `.from('X')` mà file kiểu sinh từ DB không có → hoặc gõ sai tên bảng, hoặc migration
// đã apply mà chưa chạy `npm run db:types`. Bỏ qua storage bucket (`storage.from(...)`).
function countUnknownTablesInCode(sampleOut) {
  let types
  try { types = readFileSync(join(ROOT, 'backend/src/types/database.ts'), 'utf8') } catch { return 0 }
  const known = new Set([...types.matchAll(/^      ("?[\w-]+"?): \{$/gm)].map(m => m[1].replace(/"/g, '')))
  let n = 0
  for (const f of filesOf('backend/src', ['.ts'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/storage\s*\.\s*from\(|^\s*\/\//.test(line)) return
      for (const m of line.matchAll(/\.from\('([^']+)'\)/g)) {
        if (!known.has(m[1])) { n++; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1} .from('${m[1]}')`) }
      }
    })
  }
  return n
}
// Route write không có validate({…}). Đọc TRỌN câu lệnh (route dài thường xuống dòng sau requirePerm),
// không chỉ dòng đầu — kẻo route đã khai validate ở dòng 2 vẫn bị đếm.
function countWriteRoutesWithoutValidate(sampleOut) {
  let n = 0
  for (const f of filesOf('backend/src/routes', ['.ts'])) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (/^\s*\/\//.test(l) || !/\brouter\.(post|put|patch|delete)\s*\(/.test(l)) continue
      let stmt = l, depth = 0, j = i
      for (;;) {
        for (const ch of lines[j]) { if (ch === '(') depth++; else if (ch === ')') depth-- }
        if (depth <= 0 || j - i >= 6) break
        j++; if (j >= lines.length) break
        stmt += '\n' + lines[j]
      }
      if (!/\bvalidate\(/.test(stmt)) { n++; if (sampleOut && sampleOut.length < 5) sampleOut.push(`${f.slice(ROOT.length + 1)}:${i + 1}`) }
    }
  }
  return n
}
// Gói QA kết thúc mà KHÔNG qua `finish()` hoặc `tally()` thì khi đỏ chỉ để lại "exit code 1" trên hồ sơ
// công khai của lượt chạy — log đầy đủ đòi đăng nhập, nên người nhận email biết ĐỎ mà không biết ĐỎ Ở ĐÂU
// (đo 14–15/09: gói 07 đỏ hai lượt liền, không một dòng nào nói phép kiểm nào hỏng). Baseline = các gói
// tự đếm còn lại (chỉ chạy ở bậc full); gói MỚI bắt buộc dùng một trong hai.
function countSilentQaPacks(sampleOut) {
  let n = 0
  for (const f of filesOf('scripts/qa', ['.mjs'])) {
    const name = f.split(sep).pop()
    if (!/^\d\d-/.test(name)) continue           // chỉ xét gói đánh số, bỏ lib/runner/công cụ
    const src = readFileSync(f, 'utf8')
    if (/\b(finish|tally)\s*\(/.test(src)) continue
    n++
    if (sampleOut && sampleOut.length < 5) sampleOut.push(name)
  }
  return n
}
RULES.unshift(
  {
    key: 'qa_pack_without_annotated_finish',
    label: 'gói QA không gọi finish()/tally() — đỏ thì KHÔNG in ::error nêu phép kiểm nào hỏng, người nhận email phải đăng nhập tải log mới biết',
    count: countSilentQaPacks,
  },
  {
    key: 'write_route_without_validate',
    label: 'route write (post/put/patch/delete) không khai validate({…}) — input sai kiểu đi thẳng xuống controller/Postgres → 500 thay 400 (lớp lỗi lặp nhiều nhất 08–09/2026); route MỚI bắt buộc dùng middlewares/validate.ts',
    count: countWriteRoutesWithoutValidate,
  },
  {
    key: 'date_regex_without_calendar_check',
    label: 'tự viết regex ngày ^\\d{4}-\\d{2}-\\d{2}$ mà không kiểm LỊCH — "2026-13-99"/"2026-02-31" khớp dạng rồi nổ 22008 ⇒ 500; dùng isDay/dayOrNull của utils/dates.ts',
    count: countDateRegexWithoutCalendarCheck,
  },
  {
    key: 'untyped_supabase_import_files',
    label: 'file import { supabase } không kiểu — file MỚI dùng `db` (lib/supabase.ts) để tên bảng/cột/INSERT thiếu id+updated_at thành lỗi tsc',
    count: countUntypedSupabaseFiles,
  },
  {
    key: 'mirror_helper_without_test',
    label: 'helper BE tự nhận MIRROR của FE mà không có backend/tests/mirror/<tên>.mirror.test.ts',
    count: countMirrorHelpersWithoutTest,
  },
  {
    key: 'db_types_unknown_table',
    label: "code gọi .from('X') mà kiểu DB sinh ra không có bảng X — gõ sai tên bảng hoặc quên `npm run db:types` sau migration",
    count: countUnknownTablesInCode,
  },
  {
    key: 'responsive_hidden_table_col',
    label: 'cột bảng dùng `hidden sm/md/lg/xl:table-cell` — cấm giấu cột trên mobile (skill wms-ui-standard §3.3); phải giữ đủ cột và cuộn ngang',
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /\bhidden\s+(sm|md|lg|xl):table-cell\b/.test(line), s),
  },
  {
    key: 'formsheet_custom_width',
    label: '<FormSheet> truyền `widthClass=` tự chế — phải dùng đúng 4 bậc rộng chuẩn `size="sm" | "md" | "lg" | "xl"` (skill wms-ui-standard §5.1)',
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line, f) => !/FormSheet\.tsx$/.test(f) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /\bwidthClass=/.test(line), s),
  },
  {
    key: 'raw_detail_sheet',
    label: 'dùng `<SheetContent>` thô ngoài Header/FormSheet/DetailSheet — panel xem chi tiết phải dùng `<DetailSheet size="sm|md|lg">` đồng bộ kích thước & nhịp trượt (skill wms-ui-standard §4)',
    count: (s) => countMatches(['frontend/src'], ['.tsx'],
      (line, f) => !/(sheet|FormSheet|DetailSheet|Header)\.tsx$/.test(f)
        && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)
        && /<SheetContent\b/.test(line), s),
  },
)

let baseline = {}
try { baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) } catch { /* lần đầu */ }

console.log('── GÓI STATIC-GATE (ratchet) ──')
// Chú thích cho GitHub Actions: luật nào ĐỎ phải hiện ngay trên trang lượt chạy + email, đừng bắt người
// nhận email đăng nhập tải log mới biết (cùng lý do với finish() trong lib.mjs).
const GH = process.env.GITHUB_ACTIONS === 'true'
const ghEsc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
// title là THUỘC TÍNH của lệnh workflow — `:` và `,` là ký tự phân cách, phải mã hoá thêm
const ghProp = (s) => ghEsc(s).replace(/:/g, '%3A').replace(/,/g, '%2C')
let fail = 0
const next = {}
for (const r of RULES) {
  const samples = []
  const n = r.count(samples)
  next[r.key] = n
  const base = baseline[r.key]
  if (base === undefined) {
    console.log(`  🆕 ${r.key}: ${n} (chưa có baseline — sẽ ghi)`)
  } else if (n > base) {
    fail++
    console.log(`  ❌ ${r.key}: ${n} > baseline ${base} — CODE MỚI VI PHẠM: ${r.label}`)
    samples.forEach(x => console.log(`       ${x}`))
    if (GH) console.log(`::error title=${ghProp(`Cổng tĩnh: ${r.key}`)}::${ghEsc(`${n} > baseline ${base} — ${r.label}${samples.length ? ` | vd: ${samples.slice(0, 3).join(' ; ')}` : ''}`)}`)
  } else if (n < base) {
    console.log(`  📉 ${r.key}: ${n} < baseline ${base} — đã dọn bớt, chạy --update-baseline để KHOÁ thành quả`)
  } else {
    console.log(`  ✅ ${r.key}: ${n} (= baseline)`)
  }
}

if (UPDATE || Object.keys(baseline).length === 0) {
  writeFileSync(BASELINE_FILE, JSON.stringify(next, null, 2) + '\n')
  console.log(`  💾 đã ghi baseline: ${JSON.stringify(next)}`)
}

console.log(`\n[STATIC-GATE] ${fail === 0 ? 'XANH' : fail + ' luật ĐỎ'}`)
process.exitCode = fail ? 1 : 0
