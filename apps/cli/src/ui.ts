/**
 * Minimal terminal output helpers — no dependencies. Colors are only used
 * when stdout is a TTY and NO_COLOR is unset.
 */

const useColor = process.stdout.isTTY === true && process.env.NO_COLOR === undefined;

function paint(code: number) {
  return (s: string): string => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
}

export const bold = paint(1);
export const dim = paint(2);
export const red = paint(31);
export const green = paint(32);
export const yellow = paint(33);
export const cyan = paint(36);

export function section(title: string): void {
  console.log(`\n${bold(title)}`);
}

export function ok(label: string, detail?: string): void {
  console.log(`  ${green("✓")} ${label}${detail ? ` ${dim(detail)}` : ""}`);
}

export function warn(label: string, detail?: string): void {
  console.log(`  ${yellow("▲")} ${label}${detail ? ` ${dim(detail)}` : ""}`);
}

export function fail(label: string, detail?: string): void {
  console.log(`  ${red("✗")} ${label}${detail ? ` ${dim(detail)}` : ""}`);
}

export function info(label: string, detail?: string): void {
  console.log(`  ${cyan("•")} ${label}${detail ? ` ${dim(detail)}` : ""}`);
}

/** Two-column output for key/value summary blocks. */
export function kv(pairs: Array<[string, string]>): void {
  const width = Math.max(...pairs.map(([key]) => key.length));
  for (const [key, value] of pairs) {
    console.log(`  ${key.padEnd(width)}  ${value}`);
  }
}
