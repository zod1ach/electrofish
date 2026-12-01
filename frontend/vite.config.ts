import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig(({ mode }) => {
  // DEV_API_TARGET lets the dev server talk to a backend on another port — for example
  // when the installed desktop app already owns 127.0.0.1:8000. Set it in
  // frontend/.env.local (gitignored). It is deliberately NOT VITE_-prefixed, so it is
  // read here at config time and never inlined into the client bundle.
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.DEV_API_TARGET || "http://localhost:8000";

  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
  };
});
