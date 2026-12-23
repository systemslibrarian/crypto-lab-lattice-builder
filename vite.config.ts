import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Relative assets work on both a custom domain and a GitHub project page.
  base: "./",
  // A static page, not a single-page app: `vite preview` answers 404 for a path that is not
  // in dist/ instead of serving index.html there. With the relative base, index.html served
  // under /crypto-lab-lattice-builder/ would ask for /crypto-lab-lattice-builder/assets/… and
  // get the page again instead of the script, so a checker that tries that path first saw an
  // unstyled page with no lab. The build is unchanged.
  appType: "mpa",
  build: {
    sourcemap: true,
  },
});
