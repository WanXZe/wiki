"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { API_BASE } from "@/lib/api";

function resolveApiUrl(url?: string): string | undefined {
  if (!url) return url;
  if (API_BASE && url.startsWith("/api/")) {
    return `${API_BASE}${url}`;
  }
  return url;
}

export function MarkdownView({ content }: { content: string }) {
  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => resolveApiUrl(url) || ""}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
