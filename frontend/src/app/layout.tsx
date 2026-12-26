import type { Metadata } from "next";
import "./globals.css";
import { Sidebar } from "@/components/Sidebar";
import { TopModuleNav } from "@/components/TopModuleNav";
import { WallpaperLayer } from "@/components/WallpaperLayer";
import { WorkspaceProvider } from "@/lib/workspace-context";

export const metadata: Metadata = {
  title: "DevHub · 博客 / DevOps / 个人Skill",
  description:
    "模块化个人工程站点：博客（个人中心/随机主页/壁纸）、DevOps（设备总览/SSH三栏远控/智能防火墙）与个人Skill仓库。",
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var t = localStorage.getItem('devhub_theme');
    if (t && t !== 'custom') {
      document.documentElement.setAttribute('data-theme', t);
    } else if (t === 'custom') {
      var raw = localStorage.getItem('devhub_custom_rgb');
      if (raw) {
        var c = JSON.parse(raw);
        document.documentElement.setAttribute('data-theme', c.mode === 'light' ? 'light-custom' : 'dark-custom');
      }
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" data-theme="dark-sky" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[var(--bg)] text-[var(--text)] antialiased transition-colors duration-200">
        <WorkspaceProvider>
          <WallpaperLayer />
          <div className="relative z-10 flex min-h-screen flex-col lg:flex-row">
            <Sidebar />
            <div className="flex min-w-0 flex-1 flex-col">
              <TopModuleNav />
              <main className="min-w-0 flex-1 px-3 py-3.5 sm:px-5 sm:py-4">
                <div className="w-full">{children}</div>
              </main>
            </div>
          </div>
        </WorkspaceProvider>
      </body>
    </html>
  );
}
