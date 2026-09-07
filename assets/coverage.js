export function choose(n, k) {
  if (k < 0 || k > n) return 0n;
  let result = 1n;
  for (let j = 1; j <= k; j++) result = result * BigInt(n - j + 1) / BigInt(j);
  return result;
}
export function placementWeight(f, faultyScouts) {
  let guards = 0n;
  for (let g = 0; g <= f - faultyScouts; g++) guards += choose(f + 1, g);
  return choose(f + 1, faultyScouts) * guards;
}
export function placementCount(f) {
  let result = 0n;
  for (let b = 0; b <= f; b++) result += placementWeight(f, b);
  return result;
}
export function executionCount(result) {
  return placementWeight(result.fault_bound, result.faulty_scouts)
    * (2n ** BigInt(result.binary_choices)) * (3n ** BigInt(result.ternary_choices));
}
export function formatCount(value) {
  const s = value.toString();
  return s.length <= 15 ? value.toLocaleString('en-US') : `≈ ${s[0]}.${s.slice(1, 4)} × 10^${s.length - 1}`;
}
