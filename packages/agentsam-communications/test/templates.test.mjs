import assert from 'node:assert/strict';
import test from 'node:test';
import { renderEmailTemplate } from '../src/index.js';

const template = {
  subject: 'Hi {{name}}',
  html_content: '<p>{{name}}</p>{{rows_html}}',
  text_content: '{{name}} {{rows_html}}',
  variables: '["name","rows_html"]',
};
test('renders subject/html/text, escapes html values, keeps *_html fragments raw', () => {
  const out = renderEmailTemplate(template, { name: '<b>Sam</b>\r\nX', rows_html: '<i>ok</i>' });
  assert.equal(out.subject, 'Hi <b>Sam</b> X');
  assert.equal(out.html, '<p>&lt;b&gt;Sam&lt;/b&gt;\r\nX</p><i>ok</i>');
});
test('fails closed on missing, empty, undeclared variables and bad input', () => {
  assert.throws(() => renderEmailTemplate(template, { name: 'a' }), { code: 'email_template_variable_missing' });
  assert.throws(() => renderEmailTemplate(template, { name: '', rows_html: 'x' }), { code: 'email_template_variable_missing' });
  assert.throws(() => renderEmailTemplate({ ...template, variables: '["name"]' }, { name: 'a', rows_html: 'x' }), { code: 'email_template_variable_undeclared' });
  assert.throws(() => renderEmailTemplate(template, [1]), { code: 'email_template_data_invalid' });
  assert.throws(() => renderEmailTemplate({ subject: 'x', variables: 'nope' }, {}), { code: 'email_template_invalid' });
});
