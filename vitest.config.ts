import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@batchpilot/core/node": resolve(__dirname, "packages/core/src/node.ts"),
      "@batchpilot/core": resolve(__dirname, "packages/core/src/index.ts"),
      "@batchpilot/providers": resolve(__dirname, "packages/providers/src/index.ts"),
      "@batchpilot/repair": resolve(__dirname, "packages/repair/src/index.ts"),
      "@batchpilot/scheduler": resolve(__dirname, "packages/scheduler/src/index.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
