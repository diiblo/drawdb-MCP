const isArrayOfObjects = (arr: unknown): arr is Record<string, unknown>[] =>
  Array.isArray(arr) &&
  arr.every((item) => typeof item === "object" && item !== null);

const isEmptyObject = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  !Array.isArray(val) &&
  Object.keys(val).length === 0;

export interface DiffEntry {
  from: unknown;
  to: unknown;
}

export type DiagramDiff = Record<string, DiffEntry>;

/**
 * Compute a structural diff between two diagram objects, matching array
 * elements by `id` and recording path-keyed `{ from, to }` changes in `acc`.
 */
export function deepDiff(
  original: Record<string, unknown> = {},
  modified: Record<string, unknown> = {},
  acc: DiagramDiff = {},
  keysToIgnore: readonly string[] = [],
  path = "",
): DiagramDiff {
  const keys = new Set([...Object.keys(original), ...Object.keys(modified)]);

  for (const key of keys) {
    if (keysToIgnore.includes(key)) continue;

    const newPath = path ? `${path}#${key}` : key;
    const origVal = original[key];
    const modVal = modified[key];

    if (isArrayOfObjects(origVal) || isArrayOfObjects(modVal)) {
      const origArr = Array.isArray(origVal) ? origVal : [];
      const modArr = Array.isArray(modVal) ? modVal : [];

      for (const o of origArr) {
        const m = modArr.find((x) => x.id === o.id);
        const label = `${newPath}[id=${String(o.id)},name=${String(o.name ?? "")}${o.type ? `,type=${String(o.type)}` : ""}]`;
        if (m) {
          deepDiff(o, m, acc, keysToIgnore, label);
        } else {
          acc[label] = { from: o, to: null };
        }
      }

      for (const m of modArr) {
        const o = origArr.find((x) => x.id === m.id);
        if (!o) {
          const label = `${newPath}[id=${String(m.id)},name=${String(m.name ?? "")}${m.type ? `,type=${String(m.type)}` : ""}]`;
          acc[label] = { from: null, to: m };
        }
      }

      continue;
    }

    if (Array.isArray(origVal) || Array.isArray(modVal)) {
      if (JSON.stringify(origVal) !== JSON.stringify(modVal)) {
        acc[newPath] = { from: origVal ?? null, to: modVal ?? null };
      }
      continue;
    }

    const isOrigObject = typeof origVal === "object" && origVal !== null;
    const isModObject = typeof modVal === "object" && modVal !== null;

    if (!isOrigObject && !isModObject) {
      if (origVal !== modVal) {
        acc[newPath] = { from: origVal ?? null, to: modVal ?? null };
      }
      continue;
    }

    if (isOrigObject && isModObject) {
      if (isEmptyObject(origVal) && isEmptyObject(modVal)) {
        continue;
      }
      deepDiff(
        origVal as Record<string, unknown>,
        modVal as Record<string, unknown>,
        acc,
        keysToIgnore,
        newPath,
      );
      continue;
    }

    acc[newPath] = { from: origVal ?? null, to: modVal ?? null };
  }

  return acc;
}
