import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

// Nested SDK sessions, process deadlines and worktree cleanup need an idle host.
const serialFiles = [
  "test/**/*e2e*.test.ts",
  "test/**/*worktree*.test.ts",
  "test/**/{goals,background-bash,agent-runner,bulk-reader-virtual}.test.ts",
];

export default defineConfig({
  // Native SDK imports share Pi's provider registry with recursively loaded
  // child sessions without repeatedly transforming the entire SDK in Vitest.
  test: {
    // Limit simultaneous SDK imports; retain the serial Windows baseline.
    maxWorkers: process.platform === "win32" ? 1 : Math.min(4, availableParallelism()),
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          exclude: [...configDefaults.exclude, ...serialFiles],
          // Bench mode ignores test globs; discover benchmarks only in serial.
          benchmark: { exclude: ["**/*"] },
        },
      },
      {
        extends: true,
        test: {
          name: "serial",
          include: serialFiles,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    server: { deps: { inline: [], external: [/@earendil-works\/pi-/] } },
    coverage: {
      provider: "istanbul",
      reporter: ["text", "html"],
      include: ["index.ts", "pi-toolkit-lib/**/*.ts"],
    },
  },
  resolve: { dedupe: ["@earendil-works/pi-ai"] },
});
