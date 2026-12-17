import type { Generated } from "./types.ts";

export const ERRORS = ["raise", "raiseBare", "assert", "fail", "importError"] as const;
type Error_ = (typeof ERRORS)[number];

const STYLES = {
  function: ["fixture", "yieldTeardown", "decorator", "module"],
  class: ["setup_method", "teardown_method"],
  unittest: ["setUp", "setUpClass", "tearDown", "addCleanup"],
  async: ["asyncSetUp", "asyncTearDown"],
  param: [],
  patched: [],
} as const;
type Style = keyof typeof STYLES;
type Site = (typeof STYLES)[Style][number];

const statement = (kind: Error_) =>
  ({
    raise: `raise Exception("boom")`,
    raiseBare: `raise Exception()`,
    assert: `assert 1 == 2`,
    fail: `pytest.fail("nope")`,
    importError: `import nonexistent_module_for_tesna`,
  })[kind];

export type PythonSpec = { n: number; style: Style; inject?: { site: Site; kind: Error_ }; check: Error_ | "pass"; where: "body" | "helper" };

export function pythonCase(spec: PythonSpec): Generated {
  const id = `c${String(spec.n).padStart(3, "0")}`;
  const name = `test_tes_1_${id}`;
  const key = spec.style === "param" ? `${name}[a]` : name;
  const { style, inject, check, where } = spec;
  const at = (site: Site) => (inject?.site === site ? statement(inject.kind) : "pass");
  const stmt = check === "pass" ? "assert 1 == 1" : statement(check);
  const mark = (kind: string) => `mark("${kind}")`;
  const helper = where === "helper" ? `def helper():\n    ${mark("check")}\n    ${stmt}\n\n` : "";
  const bodyLines = [mark("start"), ...(where === "helper" ? ["helper()"] : [mark("check"), stmt])];
  const indent = (lines: string[], n: number) => lines.map((l) => `${" ".repeat(n)}${l}`).join("\n");
  const head = `import os\nimport unittest\nimport pytest\n\ndef mark(kind):\n    open(os.environ["MARK"] + "/${id}.log", "a").write(kind + "\\n")\n\n`;
  let text: string;
  if (style === "function") {
    text = `${head}${inject?.site === "module" ? `${statement(inject.kind)}\n\n` : ""}${helper}@pytest.fixture\ndef fx():\n    ${at("fixture")}\n    yield 1\n    ${at("yieldTeardown")}\n\n${inject?.site === "decorator" ? `def deco(f):\n    def w(*a, **k):\n        ${statement(inject.kind)}\n        return f(*a, **k)\n    w.__name__ = f.__name__\n    return w\n\n@deco\n` : ""}def ${name}(fx):\n${indent(bodyLines, 4)}\n`;
  } else if (style === "param") {
    text = `${head}${helper}@pytest.mark.parametrize("x", ["a"])\ndef ${name}(x):\n${indent(bodyLines, 4)}\n`;
  } else if (style === "patched") {
    text = `${head}from unittest import mock\n\n${helper}@mock.patch("os.getcwd")\ndef ${name}(m):\n${indent(bodyLines, 4)}\n`;
  } else if (style === "async") {
    text = `${head}${helper}class TestC${id.slice(1)}(unittest.IsolatedAsyncioTestCase):\n    async def asyncSetUp(self):\n        ${at("asyncSetUp")}\n\n    async def asyncTearDown(self):\n        ${at("asyncTearDown")}\n\n    async def ${name}(self):\n${indent(bodyLines, 8)}\n`;
  } else if (style === "class") {
    text = `${head}${helper}class TestC${id.slice(1)}:\n    def setup_method(self, method):\n        ${at("setup_method")}\n\n    def teardown_method(self, method):\n        ${at("teardown_method")}\n\n    def ${name}(self):\n${indent(bodyLines, 8)}\n`;
  } else {
    text = `${head}${helper}def cleanup():\n    ${at("addCleanup")}\n\nclass TestC${id.slice(1)}(unittest.TestCase):\n    @classmethod\n    def setUpClass(cls):\n        ${at("setUpClass")}\n\n    def setUp(self):\n        ${at("setUp")}\n\n    def tearDown(self):\n        ${at("tearDown")}\n\n    def ${name}(self):\n        self.addCleanup(cleanup)\n${indent(bodyLines, 8)}\n`;
  }
  const description = [inject ? `${inject.site} ${inject.kind}` : "", `check ${check}${check === "pass" ? "" : ` in ${where}`}`].filter(Boolean).join(" and ");
  return { id, key, title: key, files: { [`tests/test_${id}.py`]: text }, browser: false, designedFail: check !== "pass" || !!inject, failsAtCheck: check !== "pass", description: `${style} ${description}` };
}

export function pytestCases(): Generated[] {
  const specs: Omit<PythonSpec, "n">[] = [{ style: "function", check: "pass", where: "body" }];
  for (const style of Object.keys(STYLES) as Style[]) {
    for (const check of ERRORS) for (const where of ["body", "helper"] as const) specs.push({ style, check, where });
    for (const site of STYLES[style]) {
      for (const kind of ERRORS) specs.push({ style, inject: { site, kind } as never, check: "pass", where: "body" });
      for (const kind of ["raise", "assert"] as const) for (const check of ["assert", "raise"] as const) specs.push({ style, inject: { site, kind } as never, check, where: "body" });
    }
  }
  return specs.map((s, i) => pythonCase({ ...s, n: i + 1 }));
}
