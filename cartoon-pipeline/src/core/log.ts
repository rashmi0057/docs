const C = {
  dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m',
  yellow: '\x1b[33m', blue: '\x1b[34m', bold: '\x1b[1m', reset: '\x1b[0m',
};

let indent = 0;
const pad = () => '  '.repeat(indent);

export const log = {
  step(msg: string) { console.log(`\n${C.bold}${C.blue}▸ ${msg}${C.reset}`); },
  info(msg: string) { console.log(`${pad()}${msg}`); },
  dim(msg: string) { console.log(`${pad()}${C.dim}${msg}${C.reset}`); },
  ok(msg: string) { console.log(`${pad()}${C.green}✓${C.reset} ${msg}`); },
  warn(msg: string) { console.log(`${pad()}${C.yellow}!${C.reset} ${msg}`); },
  err(msg: string) { console.error(`${pad()}${C.red}✗${C.reset} ${msg}`); },
  group(msg: string) { log.info(msg); indent++; },
  end() { indent = Math.max(0, indent - 1); },
};

/** Single-line progress counter for long batch jobs. */
export function progress(label: string, total: number) {
  let n = 0;
  return {
    tick(detail = '') {
      n++;
      const bar = '█'.repeat(Math.round((n / total) * 20)).padEnd(20, '░');
      process.stdout.write(`\r  ${bar} ${n}/${total} ${label} ${C.dim}${detail.slice(0, 40)}${C.reset}   `);
      if (n === total) process.stdout.write('\n');
    },
  };
}

export function fail(msg: string): never {
  log.err(msg);
  process.exit(1);
}
