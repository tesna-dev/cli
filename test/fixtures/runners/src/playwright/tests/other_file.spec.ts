import { test, expect, helperExpect, Page1 } from "./fx";
import { chromium } from "@playwright/test";
async function helperAbove() {
  expect(1, "helper above").toBe(2);
}
test("tes-1.o1 assertion in a fixture in another file", async ({ broken }) => {});
test("tes-1.o2 assertion in a helper in another file", async () => {
  await helperExpect();
});
test("tes-1.o3 assertion in a helper above in the same file", async () => {
  await helperAbove();
});
test("tes-1.o4 timeout in a fixture in another file", async ({ slowfix }) => {});
test("tes-1.o5 teardown throw in a fixture in another file", async ({ aftbroken }) => {});
test("tes-1.o6 page object in another file", async () => {
  await new Page1().open();
});
const named = async () => {
  expect(1, "named callback").toBe(2);
};
test("tes-1.o8 named callback above the test", named);
async function namedDecl() {
  expect(1, "named decl").toBe(2);
}
test("tes-1.o9 named function declaration", namedDecl);
