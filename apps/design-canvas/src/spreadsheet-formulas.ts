import type { SpreadsheetSheet } from './creative-model';

type CellReference = { row: number; column: number };

function parseCellReference(value: string): CellReference | null {
  const match = /^([A-Z]+)([1-9]\d*)$/i.exec(value.trim());
  if (!match) return null;
  let column = 0;
  for (const char of match[1].toUpperCase()) column = column * 26 + char.charCodeAt(0) - 64;
  return { row: Number(match[2]) - 1, column: column - 1 };
}

function rawCell(sheet: SpreadsheetSheet, row: number, column: number): string {
  return sheet.rows[row]?.cells[sheet.columns[column]?.id] || '';
}

function formatResult(value: number): string {
  if (!Number.isFinite(value)) return '#ERROR';
  const normalized = Math.abs(value) < 1e-10 ? 0 : value;
  return Number(normalized.toPrecision(10)).toString();
}

function numericCell(sheet: SpreadsheetSheet, row: number, column: number, depth: number, stack: Set<string>): number {
  const raw = rawCell(sheet, row, column).trim();
  if (!raw) return 0;
  let value = raw;
  if (raw.startsWith('=')) {
    const key = row + ':' + column;
    if (stack.has(key)) throw new Error('#CYCLE');
    const nextStack = new Set(stack);
    nextStack.add(key);
    value = evaluateSpreadsheetFormula(raw, sheet, depth + 1, nextStack);
  }
  if (value.startsWith('#')) throw new Error(value);
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error('#VALUE');
  return number;
}

function evaluateRange(
  name: string,
  start: CellReference,
  end: CellReference,
  sheet: SpreadsheetSheet,
  depth: number,
  stack: Set<string>,
): number {
  const values: number[] = [];
  let count = 0;
  for (let row = Math.min(start.row, end.row); row <= Math.max(start.row, end.row); row++) {
    for (let column = Math.min(start.column, end.column); column <= Math.max(start.column, end.column); column++) {
      const raw = rawCell(sheet, row, column).trim();
      if (name === 'COUNTA') {
        if (raw !== '') count++;
        continue;
      }
      if (!raw) continue;
      try {
        values.push(numericCell(sheet, row, column, depth, stack));
      } catch {
        continue;
      }
      if (name === 'COUNT') count++;
    }
  }
  if (name === 'COUNTA' || name === 'COUNT') return count;
  if (name === 'SUM') return values.reduce((sum, value) => sum + value, 0);
  if (name === 'AVERAGE') return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  if (name === 'MIN') return values.length ? Math.min(...values) : 0;
  if (name === 'MAX') return values.length ? Math.max(...values) : 0;
  throw new Error('#NAME');
}

function parseIfError(raw: string): { expression: string; fallback: string } | null {
  if (!/^=IFERROR\(/i.test(raw.trim()) || !raw.trim().endsWith(')')) return null;
  const source = raw.trim();
  const start = source.indexOf('(') + 1;
  let depth = 0;
  let quoted = false;
  let comma = -1;
  for (let index = start; index < source.length - 1; index++) {
    const char = source[index];
    if (char === '"') {
      if (quoted && source[index + 1] === '"') { index++; continue; }
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === ',' && depth === 0) { comma = index; break; }
  }
  if (comma < 0) return null;
  const expression = source.slice(start, comma).trim();
  const fallbackSource = source.slice(comma + 1, -1).trim();
  if (fallbackSource.startsWith('"') && fallbackSource.endsWith('"')) {
    return { expression, fallback: fallbackSource.slice(1, -1).replaceAll('""', '"') };
  }
  const fallbackNumber = Number(fallbackSource);
  if (Number.isFinite(fallbackNumber)) return { expression, fallback: String(fallbackNumber) };
  return null;
}

/**
 * Evaluates safe, same-sheet spreadsheet formulas without dynamic code execution.
 * Supported operators: +, -, *, / and parentheses.
 * Supported functions: SUM, AVERAGE, COUNT, COUNTA, MIN and MAX over a cell or range, plus IFERROR.
 */
export function evaluateSpreadsheetFormula(raw: string, sheet: SpreadsheetSheet, depth = 0, stack = new Set<string>()): string {
  if (!raw.startsWith('=')) return raw;
  if (depth > 128) return '#CYCLE';
  const guarded = parseIfError(raw);
  if (guarded) {
    const value = evaluateSpreadsheetFormula('=' + guarded.expression, sheet, depth + 1, stack);
    return value.startsWith('#') ? guarded.fallback : value;
  }

  const source = raw.slice(1);
  let index = 0;
  const skipWhitespace = () => { while (/\s/.test(source[index] || '')) index++; };
  const readReference = (): CellReference | null => {
    skipWhitespace();
    const match = /^([A-Z]+[1-9]\d*)/i.exec(source.slice(index));
    if (!match) return null;
    index += match[0].length;
    return parseCellReference(match[0]);
  };
  const parseExpression = (): number => {
    let value = parseTerm();
    while (true) {
      skipWhitespace();
      const operator = source[index];
      if (operator !== '+' && operator !== '-') break;
      index++;
      const right = parseTerm();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };
  const parseTerm = (): number => {
    let value = parseUnary();
    while (true) {
      skipWhitespace();
      const operator = source[index];
      if (operator !== '*' && operator !== '/') break;
      index++;
      const right = parseUnary();
      if (operator === '/' && right === 0) throw new Error('#DIV/0');
      value = operator === '*' ? value * right : value / right;
    }
    return value;
  };
  const parseUnary = (): number => {
    skipWhitespace();
    if (source[index] === '+') { index++; return parseUnary(); }
    if (source[index] === '-') { index++; return -parseUnary(); }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    skipWhitespace();
    if (source[index] === '(') {
      index++;
      const value = parseExpression();
      skipWhitespace();
      if (source[index] !== ')') throw new Error('#ERROR');
      index++;
      return value;
    }

    const numberMatch = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(source.slice(index));
    if (numberMatch) {
      index += numberMatch[0].length;
      return Number(numberMatch[0]);
    }

    const reference = readReference();
    if (reference) return numericCell(sheet, reference.row, reference.column, depth, stack);

    const identifier = /^[A-Z_]+/i.exec(source.slice(index));
    if (identifier) {
      const name = identifier[0].toUpperCase();
      index += identifier[0].length;
      skipWhitespace();
      if (source[index] !== '(') throw new Error('#ERROR');
      index++;
      const start = readReference();
      if (!start) throw new Error('#REF');
      skipWhitespace();
      let end = start;
      if (source[index] === ':') {
        index++;
        const rangeEnd = readReference();
        if (!rangeEnd) throw new Error('#REF');
        end = rangeEnd;
      }
      skipWhitespace();
      if (source[index] !== ')') throw new Error('#ERROR');
      index++;
      return evaluateRange(name, start, end, sheet, depth, stack);
    }

    throw new Error('#ERROR');
  };

  try {
    const value = parseExpression();
    skipWhitespace();
    if (index !== source.length) return '#ERROR';
    return formatResult(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return /^#(?:CYCLE|DIV\/0|ERROR|NAME|REF|VALUE)$/.test(message) ? message : '#ERROR';
  }
}
