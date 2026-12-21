export function price(cents, code) {
  return code === "SAVE10" ? Math.round(cents * 0.9) : cents;
}
