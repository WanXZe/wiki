"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { apiFetch, clearToken, getToken, type AuthUser } from "@/lib/api";
import { MODULE_ROUTES, type ModuleRouteDef } from "@/generated/module-routes";

function matchRoute(
  pathname: string,
  routes: ModuleRouteDef[]
): { route: ModuleRouteDef; params: Record<string, string> } | null {
  const pathSegs = pathname.split("/").filter(Boolean);

  const sorted = [...routes].sort((a, b) => {
    const aDyn = a.pattern.includes(":") ? 1 : 0;
    const bDyn = b.pattern.includes(":") ? 1 : 0;
    return aDyn - bDyn;
  });

  for (const route of sorted) {
    const patternSegs = route.pattern.split("/").filter(Boolean);
    if (patternSegs.length !== pathSegs.length) continue;

    const extracted: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < patternSegs.length; i++) {
      const pSeg = patternSegs[i];
      const uSeg = pathSegs[i];
      if (pSeg.startsWith(":")) {
        extracted[pSeg.slice(1)] = decodeURIComponent(uSeg);
      } else if (pSeg !== uSeg) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { route, params: extracted };
    }
  }
  return null;
}

export default function ModuleCatchAllPage() {
  const router = useRouter();
  const routeParams = useParams<{ slug?: string[] }>();
  const pathname = "/" + (routeParams?.slug?.join("/") ?? "");

  const matched = useMemo(() => matchRoute(pathname, MODULE_ROUTES), [pathname]);
  const [authState, setAuthState] = useState<"idle" | "checking" | "ok" | "forbidden">("idle");

  useEffect(() => {
    if (!matched) return;
    if (!matched.route.requireAuth && !matched.route.requireRole) {
      setAuthState("ok");
      return;
    }
    const token = getToken();
    if (!token) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      return;
    }
    setAuthState("checking");
    apiFetch<{ user: AuthUser }>("/api/auth/me")
      .then((res) => {
        if (matched.route.requireRole && res.user?.role !== matched.route.requireRole) {
          setAuthState("forbidden");
          return;
        }
        setAuthState("ok");
      })
      .catch(() => {
        clearToken();
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      });
  }, [matched, pathname, router]);

  if (!matched) {
    return (
      <div className="mx-auto mt-16 max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
        <p className="font-mono text-xs text-[var(--muted)]">404 · MODULE NOT FOUND</p>
        <h1 className="mt-2 text-lg font-bold text-[var(--text-strong)]">未找到对应模块路由</h1>
        <p className="mt-2 font-mono text-xs text-[var(--muted)]">{pathname}</p>
        <Link
          href="/blog"
          className="mt-5 inline-block rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)]"
        >
          返回博客主页
        </Link>
      </div>
    );
  }

  if (authState === "forbidden") {
    return (
      <div className="mx-auto mt-16 max-w-md rounded-2xl border border-rose-500/40 bg-[var(--surface)] p-8 text-center">
        <p className="font-mono text-xs text-rose-500">403 · FORBIDDEN</p>
        <h1 className="mt-2 text-lg font-bold text-[var(--text-strong)]">无权访问此页面</h1>
        <p className="mt-2 text-xs text-[var(--muted)]">
          当前页面仅限管理员（admin）访问，请联系站长或切换管理员账号。
        </p>
        <Link
          href="/blog"
          className="mt-5 inline-block rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)]"
        >
          返回博客
        </Link>
      </div>
    );
  }

  if ((matched.route.requireAuth || matched.route.requireRole) && authState !== "ok") {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--muted)]">
        校验登录身份中...
      </div>
    );
  }

  const PageComponent = matched.route.Component;
  return <PageComponent params={matched.params} />;
}
