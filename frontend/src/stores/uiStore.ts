import { create } from 'zustand'
import { persist } from 'zustand/middleware'

type Theme = 'light' | 'dark' | 'system'

interface UIState {
  theme: Theme
  sidebarCollapsed: boolean
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
  toggleSidebar: () => void
  setSidebarCollapsed: (collapsed: boolean) => void
}

function applyTheme(_theme: Theme) {
  // Hiến pháp UI v2 (09/12/2026): toàn app chạy Light Mode duy nhất (tránh chế độ tối dang dở làm chữ trắng trên nền trắng).
  const root = document.documentElement
  root.classList.remove('dark')
  root.classList.add('light')
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      theme: 'light',
      sidebarCollapsed: false,
      setTheme: (theme) => {
        set({ theme })
        applyTheme(theme)
      },
      toggleTheme: () => {
        const next = get().theme === 'dark' ? 'light' : 'dark'
        set({ theme: next })
        applyTheme(next)
      },
      toggleSidebar: () =>
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
    }),
    { name: 'wms-ui' }
  )
)

// Initialize theme on app load — luôn ép Light Mode để máy từng bật dark trước đây không bị kẹt nền lỗi
export function initTheme() {
  applyTheme('light')
}
