import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    externalDir: true,
  },
  webpack: (config) => {
    config.resolve = config.resolve || {};
    const existing = config.resolve.modules || ["node_modules"];
    const fallbackNodeModules = path.resolve(
      config.context || __dirname,
      "node_modules"
    );
    config.resolve.modules = [...existing, fallbackNodeModules];
    return config;
  },
};

export default nextConfig;
