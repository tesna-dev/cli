import { test, expect } from "@playwright/test";
import * as lib from "./fx";
test("tes-1.c missing export", async () => {
  (lib as any).notThere();
});
