import test from 'node:test';
import assert from 'node:assert/strict';
import { listEmbeds, validateEmbed, getEmbed } from '../src/index.js';
import { widgetFont, widgetImage, widgetText } from '../src/widget-transport.js';

test('every packaged embed is installable and its editor fields have defaults', () => {
  const all = listEmbeds();
  assert.deepEqual(all.map((e) => e.key), ['announcement_bar','announcement_modal','contact_form','customer_billing','form_inline','form_popup','newsletter_subscribe','newsletter_modal','store_chat','grow_capture']);
  for (const e of all) assert.deepEqual(validateEmbed(e), [], e.key);
});

test('every embed exposes a complete editor schema and only supported field types', () => {
  const supported = new Set(['text','textarea','number','select','radio','toggle','range','color','image','product_picker','multiselect','campaign_picker','url']);
  for (const embed of listEmbeds()) {
    assert.ok(embed.editor_fields.length, embed.key + ' editor fields');
    for (const field of embed.editor_fields) {
      assert.ok(supported.has(field.type), embed.key + '.' + field.key + ' type ' + field.type);
      assert.ok(field.group, embed.key + '.' + field.key + ' group');
    }
  }
});

test('new marketing embeds do not ship with placeholder campaign copy or fixed colors', () => {
  for (const embed of listEmbeds().filter(item => ['announcement_bar','announcement_modal','contact_form','newsletter_subscribe','newsletter_modal','form_inline','form_popup','grow_capture'].includes(item.key))) {
    for (const key of ['heading','subtitle','success_message','consent_text']) if (key in embed.default_config) assert.equal(embed.default_config[key], '', embed.key + '.' + key);
    for (const key of ['accent','background','font_color','icon_color','icon_background']) assert.equal(embed.default_config[key] ?? '', '', embed.key + '.' + key);
  }
});

test('signup embeds explicitly select signup behavior so the shared form widget renders consent', () => {
  for (const key of ['newsletter_subscribe', 'newsletter_modal', 'grow_capture']) {
    const embed = getEmbed(key);
    assert.equal(embed.default_config.kind, 'signup', key + ' must render the consent checkbox and signup payload');
  }
});

test('store chat exposes the left-panel fields', () => {
  const keys = getEmbed('store_chat').editor_fields.map((f) => f.key);
  for (const k of ['greeting', 'show_featured_products', 'accent', 'style', 'icon', 'label', 'horizontal_position', 'vertical_position', 'font_size', 'border_radius']) assert.ok(keys.includes(k), k);
});

test('no baked-in color presets', () => {
  for (const e of listEmbeds()) for (const k of ['accent', 'background', 'font_color', 'icon_color', 'icon_background']) assert.equal(e.default_config[k] ?? '', '', e.key + '.' + k);
});

test('store chat is templatable: image, icon colors, labels and typography are editable', () => {
  const chat = getEmbed('store_chat');
  const byKey = Object.fromEntries(chat.editor_fields.map((f) => [f.key, f]));
  assert.equal(byKey.image.type, 'image');
  for (const k of ['icon_color', 'icon_background']) assert.equal(byKey[k].theme_token, true, k);
  for (const k of ['header_label', 'greeting', 'placeholder', 'email_label', 'message_label', 'send_label', 'success_message']) assert.equal(byKey[k].type === 'text' || byKey[k].type === 'textarea', true, k);
  assert.deepEqual(byKey.font_family.options, ['inherit', 'system', 'serif', 'rounded', 'mono']);
  assert.ok(byKey.icon.options.includes('image'));
  for (const f of chat.editor_fields) assert.ok(f.group, 'group: ' + f.key);
});

test('widget helpers only accept safe images, bounded text and known fonts', () => {
  assert.equal(widgetImage('/media/logo.png'), '/media/logo.png');
  assert.equal(widgetImage('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
  for (const bad of ['javascript:alert(1)', 'http://example.com/a.png', '//evil.test/a.png', 'data:image/png;base64,AAAA', '', null]) assert.equal(widgetImage(bad), '', String(bad));
  assert.equal(widgetText('  Ask us  ', 'Chat'), 'Ask us');
  assert.equal(widgetText('   ', 'Chat'), 'Chat');
  assert.equal(widgetText('x'.repeat(500), 'Chat', 24).length, 24);
  assert.equal(widgetFont('inherit'), 'inherit');
  assert.match(widgetFont('serif'), /Georgia/);
  assert.match(widgetFont('inherit', false), /system-ui/);
  assert.equal(widgetFont('url(evil)'), 'inherit');
});
