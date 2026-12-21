import assert from "node:assert/strict";
import test from "node:test";
import { price } from "./price.mjs";

test("demo-1.save10 takes 10% off", () => {
  assert.equal(price(2000, "SAVE10"), 1800);
});

test("demo-1.no-code keeps the price", () => {
  assert.equal(price(2000), 2000);
});

test("demo-1.never-negative is never below zero", () => {
  assert.ok(price(0, "SAVE10") >= 0);
});

test("demo-1.save10 rounds to whole cents", () => {
  assert.equal(price(1999, "SAVE10"), 1799);
});
