/** Page-range helpers: "1-3, 5" <-> Set{1,2,3,5} (1-based). */
export function parseSpec(spec: string | undefined | null, count: number): Set<number> {
  const out = new Set<number>();
  const s = (spec ?? "").toLowerCase().replace(/\s+/g, "");
  if (!s) return out;
  if (s === "all") {
    for (let i = 1; i <= count; i++) out.add(i);
    return out;
  }
  for (const part of s.split(/[,;]/)) {
    const m = part.match(/^(\d*)-(\d*)$/);
    if (m) {
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? +m[2] : count;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= count) out.add(i);
    } else if (/^\d+$/.test(part)) {
      const n = +part;
      if (n >= 1 && n <= count) out.add(n);
    }
  }
  return out;
}

export function toSpec(sel: Set<number>, count: number): string {
  const arr = [...sel].sort((a, b) => a - b);
  if (count > 0 && arr.length === count) return "all";
  const parts: string[] = [];
  for (let i = 0; i < arr.length; i++) {
    let j = i;
    while (j + 1 < arr.length && arr[j + 1] === arr[j] + 1) j++;
    parts.push(j > i ? `${arr[i]}-${arr[j]}` : `${arr[i]}`);
    i = j;
  }
  return parts.join(", ");
}
