import { defineConfig } from "vite";
import { createApi } from "./src/server.ts";

export default defineConfig({
  preview: { host: "127.0.0.1" },
  plugins: [{ name: "api", configurePreviewServer: (server) => void server.middlewares.use(createApi()) }],
});
