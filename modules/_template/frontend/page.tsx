"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

export default function DemoModulePage() {
  const [msg, setMsg] = useState("加载中...");

  useEffect(() => {
    apiFetch<{ message: string }>("/api/demo/ping")
      .then((res) => setMsg(res.message))
      .catch((err) => setMsg(err.message));
  }, []);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold text-white">示例模块页面</h1>
      <p className="rounded-xl border border-slate-800 bg-[#111520] p-5 font-mono text-sm text-sky-300">
        后端响应：{msg}
      </p>
    </div>
  );
}
