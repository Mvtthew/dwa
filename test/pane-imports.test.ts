import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** Every module a file loads when it is imported, through static imports, and the packages. */
function graph(entry: string): { files: string[]; packages: string[] } {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (path: string) => {
    if (files.has(path)) return;
    files.add(path);
    if (!path.endsWith(".ts")) return;
    // Imports of types alone are gone once the file is transpiled, as they are when it runs.
    for (const found of transpiler.scanImports(readFileSync(path, "utf8"))) {
      if (found.kind !== "import-statement") continue;
      if (found.path.startsWith(".")) visit(join(dirname(path), found.path));
      else packages.add(found.path);
    }
  };
  visit(join(ROOT, entry));
  return { files: [...files].map((file) => relative(ROOT, file)).sort(), packages: [...packages] };
}

test("a pane of the workspace window loads OpenTUI and little else", () => {
  // A pane runs as long as the workspace, and each module it loads is memory it keeps
  // (docs/spikes.md, S23): the schema library alone is 7 MB a pane.
  const { files, packages } = graph("src/ui/panes.ts");
  expect(packages.filter((name) => !name.startsWith("node:")).sort()).toEqual(["@opentui/core"]);
  // Nothing of the popups, the config, the roles or the daemon.
  expect(
    files.filter((file) => !/^(src\/(ui|shared|cli|tmux)\/|package\.json$)/.test(file)),
  ).toEqual([]);
  for (const heavy of [
    "src/shared/roles.ts",
    "src/shared/config.ts",
    "src/shared/capabilities.ts",
    "src/shared/tools.ts",
    "src/shared/tool-usage.ts",
    "src/ui/main.ts",
    "src/ui/wizard.ts",
    "src/ui/wizards.ts",
    "src/ui/designer.ts",
  ]) {
    expect(files).not.toContain(heavy);
  }
  expect(files).toContain("src/ui/columns.ts");
});

test("the popups' entry is where the schemas are loaded", () => {
  // The check above would pass on a walk that finds nothing: this one has to find them.
  const { files, packages } = graph("src/ui/main.ts");
  expect(packages).toContain("zod");
  expect(files).toContain("src/shared/roles.ts");
});
