// Spike S24: writes the fixture project of the measurement, the same every time: 36 modules
// over one util file and a `bun test` suite. With "bugs" it plants three bugs that make tests
// fail. The right answer of the search task goes to <dir>.expected.json, outside the project.
// Usage: bun fixture.ts <dir> [bugs]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, variant] = process.argv.slice(2) as [string, string | undefined];
const bugs = variant === "bugs";
mkdirSync(join(dir, "src"), { recursive: true });
mkdirSync(join(dir, "test"), { recursive: true });
const two = (n: number) => String(n).padStart(2, "0");

writeFileSync(
  join(dir, "src/util.ts"),
  `export function formatLabel(name: string, n: number): string {
  return \`\${name}#\${n}\`;
}

export function logEvent(kind: string): string {
  return \`event:\${kind}\`;
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export function sum(values: number[]): number {
  let total = ${bugs ? 1 : 0};
  for (const value of values) total += value;
  return total;
}
`,
);

const expected: string[] = [];
for (let n = 1; n <= 36; n++) {
  const id = two(n);
  const a = (n * 37) % 90;
  const b = (n * 53) % 70;
  const factor = (n % 5) + 2;
  const labels = n % 3 === 0;
  const logs = n % 4 === 1 || n % 7 === 0;
  if (a + b > 100 && logs) expected.push(`mod${id}.ts`);
  const imports = [
    "clamp",
    ...(labels ? ["formatLabel"] : []),
    ...(logs ? ["logEvent"] : []),
    "sum",
  ];
  const op = bugs && n === 20 ? "*" : "+";
  const name = bugs && n === 12 ? "mod21" : `mod${id}`;
  writeFileSync(
    join(dir, `src/mod${id}.ts`),
    `import { ${imports.join(", ")} } from "./util.ts";

export const weight = ${a} + ${b};

export function compute${id}(values: number[]): number {
  return clamp(sum(values) * ${factor} ${op} weight, 0, 10000);
}
${labels ? `\nexport function describe${id}(): string {\n  return formatLabel("${name}", weight);\n}\n` : ""}${logs ? `\nexport function note${id}(): string {\n  return logEvent("mod${id}");\n}\n` : ""}`,
  );
  if (n % 4 === 0) {
    const weight = a + b;
    writeFileSync(
      join(dir, `test/mod${id}.test.ts`),
      `import { expect, test } from "bun:test";
import * as mod from "../src/mod${id}.ts";

test("mod${id} computes", () => {
  expect(mod.compute${id}([1, 2, 3])).toBe(${Math.min(10000, 6 * factor + weight)});
  expect(mod.compute${id}([])).toBe(${weight});
});
${labels ? `\ntest("mod${id} describes itself", () => {\n  expect(mod.describe${id}()).toBe("mod${id}#${weight}");\n});\n` : ""}`,
    );
  }
}
writeFileSync(
  join(dir, "test/util.test.ts"),
  `import { expect, test } from "bun:test";
import { clamp, formatLabel, logEvent, sum } from "../src/util.ts";

test("util", () => {
  expect(sum([4, 5])).toBe(9);
  expect(clamp(12, 0, 10)).toBe(10);
  expect(formatLabel("a", 2)).toBe("a#2");
  expect(logEvent("x")).toBe("event:x");
});
`,
);
writeFileSync(
  join(dir, "package.json"),
  `${JSON.stringify({ name: "s24-fixture", type: "module" }, null, 2)}\n`,
);
writeFileSync(
  join(dir, "README.md"),
  "# fixture\n\nModules in `src/`, tests in `test/` (`bun test`).\n",
);
writeFileSync(`${dir}.expected.json`, JSON.stringify(expected.sort()));
