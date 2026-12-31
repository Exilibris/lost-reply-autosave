import { test as base, defineConfig } from "@playwright/test";
import { preview } from "vite";

// Every test gets its own server on a free port, so its own records and its own budget.
export const test = base.extend({
  baseURL: async ({}, use) => {
    const server = await preview({ logLevel: "error", preview: { port: 0 } });
    await use(server.resolvedUrls!.local[0]!);
    await server.close();
  },
});

export default defineConfig({ testDir: "test", fullyParallel: true, reporter: "list" });
