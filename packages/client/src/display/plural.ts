/** Polska forma „kilka” (2–4, 22–24…, ale nie 12–14). */
export function isPolishFew(count: number): boolean {
  const lastDigit = count % 10;
  const lastTwo = count % 100;
  return lastDigit >= 2 && lastDigit <= 4 && (lastTwo < 12 || lastTwo > 14);
}
