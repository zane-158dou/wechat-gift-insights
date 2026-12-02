import { Outlet } from "react-router-dom"
import { Sidebar } from "./Sidebar"
import { MobileNav } from "./MobileNav"
import { useAppStore } from "@/stores/app"
import { cn } from "@/lib/utils"

export function MainLayout() {
  const isMobile = useAppStore((state) => state.isMobile)

  return (
    <div className={cn("flex h-screen w-full bg-background overflow-hidden text-foreground", isMobile && "flex-col")}>
      {!isMobile && <Sidebar />}
      <main className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <Outlet />
      </main>
      {isMobile && <MobileNav />}
    </div>
  )
}
