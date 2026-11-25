import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "食刻 · 好好吃饭，顺路采购",
  description: "从用餐计划、食材清单到高德地图附近超市，安排好每一餐。支持 Mealie 导入与可选 AI 规划。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};
export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
