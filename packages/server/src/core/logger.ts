type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = LEVEL_WEIGHT[(process.env.FM_LOG_LEVEL as Level) || 'info'] ?? 20;

const COLOR: Record<Level, string> = {
  debug: '\u001b[90m',
  info: '\u001b[36m',
  warn: '\u001b[33m',
  error: '\u001b[31m',
};
const RESET = '\u001b[0m';

function ts(): string {
  return new Date().toTimeString().slice(0, 8);
}

function emit(level: Level, scope: string, args: unknown[]): void {
  if (LEVEL_WEIGHT[level] < MIN) return;
  const head = `${COLOR[level]}${ts()} ${level.padEnd(5)}${RESET} ${scope}`;
  if (level === 'error' || level === 'warn') console.error(head, ...args);
  else console.log(head, ...args);
}

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  child(scope: string): Logger;
}

export function createLogger(scope = 'app'): Logger {
  return {
    debug: (...a) => emit('debug', scope, a),
    info: (...a) => emit('info', scope, a),
    warn: (...a) => emit('warn', scope, a),
    error: (...a) => emit('error', scope, a),
    child: (sub) => createLogger(`${scope}:${sub}`),
  };
}

export const log = createLogger('fm');
