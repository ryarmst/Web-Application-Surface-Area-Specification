import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    // ajv and the bundled schemas make one large chunk; fine for a static tool.
    chunkSizeWarningLimit: 800,
  },
});
