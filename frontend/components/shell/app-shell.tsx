import { MobileNav } from './mobile-nav'
import { Sidebar } from './sidebar'
import { TopHeader } from './top-header'

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopHeader />
        <main className="min-w-0 flex-1 px-4 pb-24 pt-4 md:px-6 md:pt-6 lg:pb-10">{children}</main>
      </div>
      <MobileNav />
    </div>
  )
}
