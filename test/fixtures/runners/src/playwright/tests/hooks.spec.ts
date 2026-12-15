import { test, expect } from "@playwright/test";
import assert from "node:assert";

test.describe("h1", () => {
  test.beforeEach(() => {
    throw new Error("h1");
  });
  test("tes-1.h1 beforeEach throw", async () => {});
});
test.describe("h2", () => {
  test.beforeEach(async ({ page }) => {
    await page.setContent("<p>x</p>");
    await page.click("#nope", { timeout: 300 });
  });
  test("tes-1.h2 beforeEach click timeout", async () => {});
});
test.describe("h3", () => {
  test.beforeEach(() => {
    expect(1).toBe(2);
  });
  test("tes-1.h3 beforeEach expect", async () => {});
});
test.describe("h4", () => {
  test.beforeEach(() => {
    assert.strictEqual(1, 2);
  });
  test("tes-1.h4 beforeEach node assert", async () => {});
});
test.describe("h5", () => {
  test.beforeEach(async () => {
    await new Promise((r) => setTimeout(r, 6000));
  });
  test("tes-1.h5 beforeEach test timeout", async () => {});
});
test.describe("h6", () => {
  test.beforeAll(() => {
    throw new Error("h6");
  });
  test("tes-1.h6 beforeAll throw", async () => {});
  test("tes-1.h6b beforeAll throw second", async () => {});
});
test.describe("h7", () => {
  test.beforeAll(async ({ browser }) => {
    const p = await browser.newPage();
    await p.setContent("<p>x</p>");
    await p.click("#nope", { timeout: 300 });
  });
  test("tes-1.h7 beforeAll click timeout", async () => {});
});
test.describe("h8", () => {
  test.beforeAll(() => {
    expect(1).toBe(2);
  });
  test("tes-1.h8 beforeAll expect", async () => {});
});

const fx = test.extend<{ f: void }>({
  f: async ({}, use) => {
    await use();
  },
});
const f1 = test.extend<{ f: void }>({
  f: async ({}, use) => {
    throw new Error("f1");
    await use();
  },
});
f1("tes-1.f1 fixture throw", async ({ f }) => {});
const f2 = test.extend<{ f: void }>({
  f: async ({ page }, use) => {
    await page.setContent("<p>x</p>");
    await page.click("#nope", { timeout: 300 });
    await use();
  },
});
f2("tes-1.f2 fixture click timeout", async ({ f }) => {});
const f3 = test.extend<{ f: void }>({
  f: async ({}, use) => {
    expect(1).toBe(2);
    await use();
  },
});
f3("tes-1.f3 fixture expect", async ({ f }) => {});
const f4 = test.extend<{ f: void }>({
  f: async ({}, use) => {
    await new Promise((r) => setTimeout(r, 6000));
    await use();
  },
});
f4("tes-1.f4 fixture test timeout", async ({ f }) => {});
const f5 = test.extend<{ f: void }>({
  f: async ({}, use) => {
    assert.strictEqual(1, 2);
    await use();
  },
});
f5("tes-1.f5 fixture node assert", async ({ f }) => {});

const f7 = test.extend<{ f: void }>({ f: hoisted });
f7("tes-1.f7 hoisted fixture function", async ({ f }) => {});
async function hoisted({}: {}, use: () => Promise<void>) {
  expect(1, "hoisted fixture").toBe(2);
  await use();
}

test.describe("a1", () => {
  test.afterEach(() => {
    throw new Error("a1");
  });
  test("tes-1.a1 afterEach throw", async () => {});
});
test.describe("a3", () => {
  test.afterAll(() => {
    throw new Error("a3");
  });
  test("tes-1.a3 afterAll throw", async () => {});
});
const a4 = test.extend<{ f: void }>({
  f: async ({}, use) => {
    await use();
    throw new Error("a4");
  },
});
a4("tes-1.a4 fixture teardown throw", async ({ f }) => {});
test.describe("a5", () => {
  test.afterEach(async () => {
    await new Promise((r) => setTimeout(r, 6000));
  });
  test("tes-1.a5 afterEach timeout", async () => {});
});
test.describe("a6", () => {
  test.afterEach(() => {
    expect(1).toBe(2);
  });
  test("tes-1.a6 afterEach expect", async () => {});
});

test.describe("c1", () => {
  test.beforeEach(() => {
    throw new Error("c1 before");
  });
  test.afterEach(() => {
    throw new Error("c1 after");
  });
  test("tes-1.c1 beforeEach and afterEach both fail", async () => {});
});
test.describe("c3", () => {
  test.afterEach(() => {
    throw new Error("c3 after");
  });
  test("tes-1.c3 body fails and afterEach fails", async () => {
    expect(1).toBe(2);
  });
});
test.describe("c4", () => {
  test.afterEach(() => {
    throw new Error("c4 after");
  });
  test("tes-1.c4 body passes and afterEach fails", async () => {
    expect(1).toBe(1);
  });
});
test.describe("c5", () => {
  test.beforeEach(() => {
    throw new Error("c5 before");
  });
  test("tes-1.c5 beforeEach fails and afterEach below fails", async () => {});
  test.afterEach(() => {
    throw new Error("c5 after below");
  });
});
test.describe("c6", () => {
  test.beforeEach(() => {
    throw new Error("c6 before");
  });
  test.afterEach(async () => {
    expect(1).toBe(2);
  });
  test("tes-1.c6 beforeEach throws and afterEach asserts", async () => {});
});
test.describe("c7", () => {
  test.beforeEach(() => {
    throw new Error("c7 before 1");
  });
  test.beforeEach(() => {
    throw new Error("c7 before 2");
  });
  test("tes-1.c7 two beforeEach", async () => {});
});

