import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/authStore'
import { reloginDone, setReloginHost } from '@/lib/relogin'

/** Hết phiên khi đang nhập dở: đăng nhập lại đúng tài khoản đó, form phía dưới giữ nguyên (xem lib/relogin.ts). Không có nút xem mật khẩu (luật trang đăng nhập). */
export function ReloginHost() {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const user = useAuthStore(s => s.user)
  useEffect(() => { setReloginHost(() => { setPassword(''); setErr(''); setOpen(true) }); return () => setReloginHost(null) }, [])

  async function submit(e: React.FormEvent) {
    e.preventDefault(); e.stopPropagation()   // hộp nằm trong cây React của trang: không để form ngoài nhận submit
    if (!user || busy) return
    setBusy(true); setErr('')
    try {
      await useAuthStore.getState().login(user.email, password)
      reloginDone(); setOpen(false); setPassword('')
      void qc.invalidateQueries()
    } catch (x) {
      setErr((x as AxiosError<{ error?: { message?: string } }>)?.response?.data?.error?.message ?? 'Chưa đăng nhập được. Kiểm tra mạng rồi thử lại.')
    } finally { setBusy(false) }
  }
  return (
    <Dialog open={open}>
      <DialogContent data-back-plain data-testid="relogin" className="sm:max-w-sm [&>[data-back-close]]:hidden">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader><DialogTitle className="text-sm">Hết phiên đăng nhập</DialogTitle></DialogHeader>
          <p className="text-xs text-slate-600">Phần đang nhập vẫn còn. Đăng nhập lại rồi bấm lưu lần nữa.</p>
          <Input readOnly tabIndex={-1} aria-label="Tên đăng nhập" autoComplete="username" value={user?.email ?? ''} className="h-11 sm:h-9 bg-slate-50 text-slate-600" />
          <Input type="password" autoFocus aria-label="Mật khẩu" placeholder="Mật khẩu" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} className="h-11 sm:h-9" />
          {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={busy} onClick={() => { useAuthStore.getState().logout(); window.location.href = '/login' }}>Thoát</Button>
            <Button type="submit" className="h-11 sm:h-9" disabled={busy || !password}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập lại'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
