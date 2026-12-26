"use client";

import { BlogWorkspace } from "./blog-workspace";

export default function BlogPersonalCenterPage({
  params,
}: {
  params?: Record<string, string>;
}) {
  return (
    <BlogWorkspace
      initialSpace="admin"
      initialSlug={params?.slug || ""}
      preferUserSpace
    />
  );
}
