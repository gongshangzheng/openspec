export interface SeededRng {
  next(): number;
  int(min: number, maxInclusive: number): number;
  bool(probability?: number): boolean;
  pick<T>(items: readonly T[]): T;
  string(alphabet: string, maxLength: number): string;
}

/** Deterministic mulberry32 generator so every property failure is replayable by seed. */
export function createRng(seed: number): SeededRng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, maxInclusive) => min + Math.floor(next() * (maxInclusive - min + 1)),
    bool: (probability = 0.5) => next() < probability,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
    string: (alphabet, maxLength) => {
      const length = Math.floor(next() * (maxLength + 1));
      let result = '';
      for (let index = 0; index < length; index += 1) {
        result += alphabet[Math.floor(next() * alphabet.length)];
      }
      return result;
    },
  };
}

export const BOUNDARY_STRINGS: readonly string[] = [
  '',
  ' ',
  '\n',
  '\r',
  '\r\n',
  '\0',
  '\u0001\u001f',
  '\u007f\u0080\u009f',
  '\u2028\u2029',
  '\uFEFF',
  '"',
  "'",
  '\\',
  '`',
  '```',
  '$&',
  "$'",
  '$`',
  '$$',
  '$1',
  '__TASK_GRAPH_DATA__',
  '__TASK_GRAPH_TITLE__',
  '中文测试',
  '😀🚀',
  'line one\nline two\r\nline three',
  'true',
  'null',
  '123',
];

export const YAML_ALPHABET =
  'abcXYZ019 _-:#[]{},&*!|>\'"`\\//\t\n\r' +
  '\u0000\u0001\u0007\u0008\u000b\u000c\u000e\u001f\u007f\u0080\u009f\u2028\u2029\uFEFF中文😀';
