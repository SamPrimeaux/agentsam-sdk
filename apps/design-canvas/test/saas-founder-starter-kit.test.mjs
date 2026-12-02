import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const templateRoot = new URL('../templates/creative/design-canvas/', import.meta.url);
const documentSlugs = [
  'lean-canvas',
  'standard-operating-procedure',
  'customer-discovery-interview',
  'prd-feature-brief',
  'release-notes-changelog',
  'architecture-decision-record',
  'api-data-contract-spec',
  'launch-deployment-runbook',
  'sales-demo-discovery-proposal',
  'customer-onboarding-help-center',
];
const spreadsheetSlugs = ['pricing-packaging-matrix', 'saas-financial-unit-economics'];

async function loadModule(relativePath) {
  const entry = new URL(relativePath, import.meta.url);
  const result = await build({ entryPoints: [entry.pathname], bundle: true, platform: 'node', format: 'esm', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

const model = await loadModule('../src/creative-model.ts');
const formulas = await loadModule('../src/spreadsheet-formulas.ts');

function loadPayload(kind, slug) {
  const filename = kind === 'document' ? 'document.json' : 'spreadsheet.json';
  const relative = kind === 'document'
    ? 'documents/saas-founder-starter-kit/' + slug + '/v1/' + filename
    : 'spreadsheets/saas-founder-starter-kit/' + slug + '/v1/' + filename;
  return JSON.parse(fs.readFileSync(new URL(relative, templateRoot), 'utf8'));
}

function setCell(sheet, rowIndex, columnId, value) {
  sheet.rows[rowIndex].cells[columnId] = String(value);
}

function cell(sheet, rowIndex, columnId) {
  return sheet.rows[rowIndex].cells[columnId] || '';
}

test('starter kit contains ten valid editable documents and two editable workbooks', () => {
  assert.equal(documentSlugs.length + spreadsheetSlugs.length, 12);
  for (const slug of documentSlugs) {
    const payload = loadPayload('document', slug);
    assert.equal(payload.type, 'document', slug);
    assert.equal(model.isTextDocument(payload.data), true, slug);
    assert.ok(payload.data.blocks.length >= 4, slug);
  }
  for (const slug of spreadsheetSlugs) {
    const payload = loadPayload('spreadsheet', slug);
    assert.equal(payload.type, 'spreadsheet', slug);
    assert.equal(model.isSpreadsheetDocument(payload.data), true, slug);
  }
});

test('pricing workbook preserves tier, billing and add-on structure', () => {
  const workbook = loadPayload('spreadsheet', 'pricing-packaging-matrix').data;
  assert.deepEqual(workbook.sheets.map(item => item.name), ['Pricing Matrix', 'Billing & Add-ons']);
  assert.deepEqual(workbook.sheets[0].rows.map(item => item.cells.tier), ['Starter', 'Growth / Pro', 'Custom / Scale']);
});

test('financial workbook has the four requested tabs and working formulas', () => {
  const workbook = loadPayload('spreadsheet', 'saas-financial-unit-economics').data;
  assert.deepEqual(workbook.sheets.map(item => item.name), ['Actuals_Monthly', 'Costs_Fixed_Var', 'Unit_Economics', 'Scenarios']);

  const actuals = structuredClone(workbook.sheets[0]);
  setCell(actuals, 0, 'cash_in', 1000);
  setCell(actuals, 0, 'cash_out', 600);
  setCell(actuals, 0, 'new_mrr', 200);
  setCell(actuals, 0, 'churned_mrr', 50);
  setCell(actuals, 1, 'cash_in', 500);
  setCell(actuals, 1, 'cash_out', 300);
  setCell(actuals, 1, 'new_mrr', 100);
  setCell(actuals, 1, 'churned_mrr', 20);
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(actuals, 0, 'ending_cash'), actuals), '400');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(actuals, 1, 'ending_cash'), actuals), '600');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(actuals, 0, 'mrr'), actuals), '150');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(actuals, 1, 'mrr'), actuals), '230');

  const costs = structuredClone(workbook.sheets[1]);
  setCell(costs, 0, 'fixed', 100);
  setCell(costs, 0, 'unit', 2);
  setCell(costs, 0, 'usage', 10);
  setCell(costs, 1, 'fixed', 50);
  setCell(costs, 1, 'unit', 1);
  setCell(costs, 1, 'usage', 10);
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(costs, 0, 'estimate'), costs), '120');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(costs, 1, 'estimate'), costs), '60');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(costs, 6, 'estimate'), costs), '180');

  const blankUnit = structuredClone(workbook.sheets[2]);
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(blankUnit, 2, 'calculation'), blankUnit), '');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(blankUnit, 14, 'calculation'), blankUnit), '');

  const unit = structuredClone(workbook.sheets[2]);
  for (const [rowIndex, value] of [[0,1000],[1,10],[3,1000],[4,300],[6,2],[7,500],[9,100],[10,5],[12,12000],[13,3000]]) {
    setCell(unit, rowIndex, 'input', value);
  }
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(unit, 2, 'calculation'), unit), '100');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(unit, 5, 'calculation'), unit), '0.7');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(unit, 8, 'calculation'), unit), '250');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(unit, 11, 'calculation'), unit), '0.05');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(unit, 14, 'calculation'), unit), '4');

  const blankScenarios = structuredClone(workbook.sheets[3]);
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(blankScenarios, 0, 'runway'), blankScenarios), '');

  const scenarios = structuredClone(workbook.sheets[3]);
  for (const [columnId, value] of Object.entries({
    growth:0.1, churn:0.05, price:50, starting_customers:10, new_customers:2, starting_cash:10000, fixed_costs:3000,
  })) setCell(scenarios, 0, columnId, value);
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(scenarios, 0, 'mrr_1'), scenarios), '500');
  assert.equal(formulas.evaluateSpreadsheetFormula(cell(scenarios, 0, 'mrr_2'), scenarios), '625');
  const month12 = Number(formulas.evaluateSpreadsheetFormula(cell(scenarios, 0, 'mrr_12'), scenarios));
  const burn = Number(formulas.evaluateSpreadsheetFormula(cell(scenarios, 0, 'net_burn'), scenarios));
  const runway = Number(formulas.evaluateSpreadsheetFormula(cell(scenarios, 0, 'runway'), scenarios));
  assert.ok(month12 > 500);
  assert.ok(Math.abs(burn - (3000 - month12)) < 1e-8);
  assert.ok(Math.abs(runway - (10000 / burn)) < 1e-8);
});
