import { describe, expect, test } from "bun:test";
import {
  guideEntries,
  roleGuideList,
  roleGuidePrompt,
  workflowGuidePrompt,
} from "../src/shared/role-guide.ts";
import type { RoleContext, RoleFiles } from "../src/shared/roles.ts";

const ROOT = "/p";
const ROLES = `${ROOT}/.dwa/roles`;
const USER_ROLES = "/home/.config/dwa/roles";

function context(entries: Record<string, string>): RoleContext {
  const paths = Object.keys(entries);
  const files: RoleFiles = {
    read: (path) => entries[path] ?? null,
    exists: (path) => paths.some((known) => known === path || known.startsWith(`${path}/`)),
    list: (dir) => [
      ...new Set(
        paths
          .filter((known) => known.startsWith(`${dir}/`))
          .map((known) => known.slice(dir.length + 1).split("/")[0] as string),
      ),
    ],
    which: () => null,
  };
  return { projectRoot: ROOT, env: { XDG_CONFIG_HOME: "/home/.config" }, files };
}

const FILES = {
  [`${ROLES}/main.toml`]: 'description = "Leads."\nrole_list = true\nin_role_list = false',
  [`${ROLES}/developer.toml`]: 'description = "Implements a scoped change."',
  [`${ROLES}/explore.toml`]:
    'description = "Reads the code."\nwhen_to_use = """\nUse for questions about the code.\nNot for changes.\n"""',
  [`${ROLES}/bare.toml`]: 'model = "sonnet"',
  [`${USER_ROLES}/runner.toml`]: 'when_to_use = "Runs tests and builds."',
  [`${USER_ROLES}/developer.toml`]: 'description = "Hidden by the project."',
};

describe("the roles a session can hand work to", () => {
  test("takes when_to_use, then the description, from project and personal roles", () => {
    expect(guideEntries(context(FILES))).toEqual([
      { name: "bare", guidance: "", model: "sonnet" },
      { name: "developer", guidance: "Implements a scoped change." },
      { name: "explore", guidance: "Use for questions about the code.\nNot for changes." },
      { name: "runner", guidance: "Runs tests and builds." },
    ]);
  });

  test("leaves out the session's own role and the roles that keep themselves out", () => {
    const names = (except?: string) =>
      guideEntries(context(FILES), { except }).map((entry) => entry.name);
    expect(names()).not.toContain("main");
    expect(names("developer")).toEqual(["bare", "explore", "runner"]);
  });

  test("a role that leads a part is listed for the main leader only", () => {
    const files = {
      ...FILES,
      [`${ROLES}/part.toml`]: 'description = "Leads a part."\nlead = true',
    };
    const names = (leads?: boolean) =>
      guideEntries(context(files), { leads }).map((entry) => entry.name);
    expect(names()).not.toContain("part");
    expect(names(true)).toContain("part");
  });

  test("the prompt has one line per role, its first sentence; list_roles has the whole text", () => {
    expect(roleGuidePrompt(guideEntries(context(FILES)))).toBe(
      [
        "# Roles you can hand work to",
        "",
        "Start one with spawn_agent (role, task). After a name is the model and effort its sessions run with. This list is from the start of your session and says of each role only the first line; list_roles gives the current one in full.",
        "",
        "- bare (sonnet)",
        "- developer: Implements a scoped change.",
        "- explore: Use for questions about the code.",
        "- runner: Runs tests and builds.",
      ].join("\n"),
    );
    expect(roleGuideList(guideEntries(context(FILES)))).toContain(
      "- explore:\n  Use for questions about the code.\n  Not for changes.",
    );
    const long = roleGuidePrompt([{ name: "wordy", guidance: `${"very ".repeat(60)}long.` }]);
    expect(long.split("\n").at(-1)?.length).toBeLessThan(180);
    expect(long).toEndWith("…");
  });

  test("a file that does not parse is left out of the prompt and named by the list", () => {
    const entries = guideEntries(context({ ...FILES, [`${ROLES}/broken.toml`]: "colour = 1" }));
    expect(roleGuidePrompt(entries)).not.toContain("broken");
    expect(roleGuideList(entries)).toMatch(/^- broken: cannot be used, its file has an error \(/m);
    expect(roleGuideList(entries)).toContain("- developer: Implements a scoped change.");
  });

  test("without a role to offer there is no prompt part, and the list says so", () => {
    const only = context({ [`${ROLES}/main.toml`]: FILES[`${ROLES}/main.toml`] as string });
    expect(roleGuidePrompt(guideEntries(only))).toBe("");
    expect(roleGuideList(guideEntries(only))).toBe("No roles to hand work to (.dwa/roles/*.toml).");
    const broken = context({ [`${ROLES}/broken.toml`]: "colour = 1" });
    expect(roleGuidePrompt(guideEntries(broken))).toBe("");
  });
});

describe("the workflows a leader can start", () => {
  test("are listed by name and description, without the ones that do not parse", () => {
    expect(
      workflowGuidePrompt([
        { name: "feature", description: "Plan, build, review.", error: null },
        { name: "bare", description: null, error: null },
        { name: "broken", description: null, error: "bad" },
      ]),
    ).toBe(
      [
        "# Workflows you can start",
        "",
        "Start one with run_workflow (name, input) when it fits the job. This list is from the start of your session; list_workflows gives the current one.",
        "",
        "- feature: Plan, build, review.",
        "- bare",
      ].join("\n"),
    );
    expect(workflowGuidePrompt([])).toBe("");
    expect(workflowGuidePrompt([{ name: "broken", description: null, error: "bad" }])).toBe("");
  });

  test("a role whose profile the config does not define is marked", () => {
    const files = {
      [`${ROLES}/browser.toml`]: 'description = "Looks."\nprofile = "chrome"',
      [`${ROLES}/child.toml`]: 'extends = "browser"',
    };
    const lines = (profiles?: string[]) =>
      roleGuideList(guideEntries(context(files), { profiles }));
    expect(lines(["chrome"])).toBe("- browser: Looks.\n- child");
    expect(lines()).toBe("- browser: Looks.\n- child");
    expect(lines([])).toContain(
      '- child: cannot be started here, it runs with the profile "chrome"',
    );
    expect(roleGuidePrompt(guideEntries(context(files), { profiles: [] }))).toBe("");
  });

  test("a role is listed with the model and effort its sessions run with", () => {
    const files = {
      [`${ROLES}/planner.toml`]: 'description = "Plans."\nmodel = "opus"\neffort = "high"',
      [`${ROLES}/child.toml`]: 'extends = "planner"\neffort = "low"',
      [`${ROLES}/plain.toml`]: 'description = "Works."',
    };
    const defaults = { model: "sonnet", effort: "medium" };
    expect(roleGuideList(guideEntries(context(files), { defaults }))).toBe(
      "- child (opus, low)\n- plain (sonnet, medium): Works.\n- planner (opus, high): Plans.",
    );
    expect(roleGuideList(guideEntries(context(files)))).toBe(
      "- child (opus, low)\n- plain: Works.\n- planner (opus, high): Plans.",
    );
  });
});
