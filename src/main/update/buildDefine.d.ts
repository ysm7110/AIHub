/** Injected at build time by electron.vite.config.ts (main.define). Missing when the config did not run (tests). */
declare const __BUILD_INFO__:
  | { commit: string; commitDate: string; dirty: boolean; sourceDir: string }
  | undefined
