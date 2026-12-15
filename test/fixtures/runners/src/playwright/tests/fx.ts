import { test as base, expect } from "@playwright/test";
export const test = base.extend<{ broken: void; slowfix: void; aftbroken: void }>({
  broken: async ({}, use) => {
    expect(1, "fixture in another file").toBe(2);
    await use();
  },
  slowfix: async ({}, use) => {
    await new Promise((r) => setTimeout(r, 6000));
    await use();
  },
  aftbroken: async ({}, use) => {
    await use();
    throw new Error("teardown of fixture in another file");
  },
});
export { expect };
export async function helperExpect() {
  expect(1, "helper in another file").toBe(2);
}
export class Page1 {
  async open() {
    expect("a").toBe("b");
  }
}
