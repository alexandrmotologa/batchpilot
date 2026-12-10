import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, "../.."),
  transpilePackages: [
    "@batchpilot/core",
    "@batchpilot/providers",
    "@batchpilot/repair",
    "@batchpilot/scheduler",
  ],
};

export default nextConfig;
