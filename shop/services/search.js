/** Same rules as the Mac version: capitals don't matter, also in names such as Ñañez. */
export const fold = (text) => (text ?? '').toLocaleLowerCase('en');

export function matcher(search) {
  const wanted = fold(search.trim());
  return (...texts) => texts.some((text) => fold(text).includes(wanted));
}

/** Compares by each value in turn. */
export const by =
  (...valuesOf) =>
  (a, b) => {
    for (const valueOf of valuesOf) {
      const [x, y] = [valueOf(a), valueOf(b)];
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };
