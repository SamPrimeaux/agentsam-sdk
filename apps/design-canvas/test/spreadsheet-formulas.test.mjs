import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const entry = new URL('../src/spreadsheet-formulas.ts', import.meta.url);

async function loadEvaluator() {
  const result = await build({
    entryPoints: [entry.pathname],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

function sheet(values) {
  const columns = values[0].map((_, index) => ({ id: 'c' + index, label: 'Column ' + index }));
  return {
    id: 'sheet',
    name: 'Test',
    columns,
    rows: values.map((row, index) => ({
      id: 'r' + index,
      cells: Object.fromEntries(row.map((value, column) => ['c' + column, value])),
    })),
  };
}

test('evaluates arithmetic with standard precedence and parentheses', async () => {
  const { evaluateSpreadsheetFormula } = await loadEvaluator();
  const current = sheet([['10', '4', '', '']]);
  assert.equal(evaluateSpreadsheetFormula('=2+3*4', current), '14');
  assert.equal(evaluateSpreadsheetFormula('=(A1-B1)/A1', current), '0.6');
  assert.equal(evaluateSpreadsheetFormula('=A1/B1', current), '2.5');
});

test('evaluates chained formulas and treats blank input cells as zero', async () => {
  const { evaluateSpreadsheetFormula } = await loadEvaluator();
  const current = sheet([['', '', '=A1+B1', '=C1*3']]);
  assert.equal(evaluateSpreadsheetFormula('=C1', current), '0');
  assert.equal(evaluateSpreadsheetFormula('=D1+5', current), '5');
});

test('preserves aggregate functions used by existing workbooks', async () => {
  const { evaluateSpreadsheetFormula } = await loadEvaluator();
  const current = sheet([['2', '4'], ['6', ''], ['8', 'label']]);
  assert.equal(evaluateSpreadsheetFormula('=SUM(A1:A3)', current), '16');
  assert.equal(evaluateSpreadsheetFormula('=AVERAGE(A1:A3)', current), '5.333333333');
  assert.equal(evaluateSpreadsheetFormula('=COUNT(A1:B3)', current), '4');
  assert.equal(evaluateSpreadsheetFormula('=COUNTA(A1:B3)', current), '5');
  assert.equal(evaluateSpreadsheetFormula('=MIN(A1:A3)', current), '2');
  assert.equal(evaluateSpreadsheetFormula('=MAX(A1:A3)', current), '8');
});

test('returns safe spreadsheet errors for division by zero, invalid values and cycles', async () => {
  const { evaluateSpreadsheetFormula } = await loadEvaluator();
  const current = sheet([['0', '=B1', '=A1/0', 'not numeric']]);
  assert.equal(evaluateSpreadsheetFormula('=A1/0', current), '#DIV/0');
  assert.equal(evaluateSpreadsheetFormula('=D1+1', current), '#VALUE');
  assert.equal(evaluateSpreadsheetFormula('=B1', current), '#CYCLE');
});

test('IFERROR keeps empty template inputs from showing division errors', async () => {
  const { evaluateSpreadsheetFormula } = await loadEvaluator();
  const current = sheet([['100', '0']]);
  assert.equal(evaluateSpreadsheetFormula('=IFERROR(A1/B1,"")', current), '');
  assert.equal(evaluateSpreadsheetFormula('=IFERROR(A1/B1,0)', current), '0');
  assert.equal(evaluateSpreadsheetFormula('=IFERROR((A1-B1)/A1,"")', current), '1');
});
