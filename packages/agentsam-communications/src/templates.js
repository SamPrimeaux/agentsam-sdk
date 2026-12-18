const TOKEN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ESCAPES[ch]);
const fail = code => { throw Object.assign(new Error(code), { code }); };

/**
 * Render a stored email template. Strict by design: every {{token}} must be a declared
 * variable and must be supplied. HTML values are escaped, except variables whose name ends
 * in `_html`, which are caller-rendered fragments inserted as-is.
 * @param {{subject:string,html_content?:string,text_content?:string,variables?:string|string[]}} template
 * @param {Record<string,unknown>} data
 */
export function renderEmailTemplate(template, data) {
  if (!template || typeof template.subject !== 'string') fail('email_template_invalid');
  let declared = template.variables ?? [];
  if (typeof declared === 'string') { try { declared = JSON.parse(declared || '[]'); } catch { fail('email_template_invalid'); } }
  if (!Array.isArray(declared)) fail('email_template_invalid');
  const allowed = new Set(declared);
  const supplied = data == null ? {} : data;
  if (typeof supplied !== 'object' || Array.isArray(supplied)) fail('email_template_data_invalid');
  const fill = (source, html) => String(source ?? '').replace(TOKEN, (_, name) => {
    if (!allowed.has(name)) fail('email_template_variable_undeclared');
    const value = supplied[name];
    if (value == null || value === '') fail('email_template_variable_missing');
    return html && !name.endsWith('_html') ? escapeHtml(value) : String(value);
  });
  return {
    subject: fill(template.subject, false).replace(/[\r\n]+/g, ' ').trim(),
    html: fill(template.html_content, true),
    text: template.text_content ? fill(template.text_content, false) : '',
  };
}
