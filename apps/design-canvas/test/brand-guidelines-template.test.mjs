import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const deckUrl = new URL('../templates/creative/design-canvas/presentations/brand-guidelines/v1/presentation.json', import.meta.url);
const photoUrl = new URL('../templates/creative/design-canvas/slides/brand-guidelines/v2/06-photo-gallery.json', import.meta.url);
const applicationsUrl = new URL('../templates/creative/design-canvas/slides/brand-guidelines/v1/07-applications.json', import.meta.url);

async function readJson(url) {
  return JSON.parse(await readFile(url, 'utf8'));
}

test('Brand Guidelines deck contains the complete seven-part identity system', async () => {
  const [deck, photo, applications] = await Promise.all([readJson(deckUrl), readJson(photoUrl), readJson(applicationsUrl)]);
  assert.equal(deck.type, 'slides');
  assert.equal(deck.data.slides.length, 7);
  assert.deepEqual(deck.data.slides.map(slide => slide.name), [
    'Brand Cover', 'Logo System', 'Color Palette', 'Typography', 'Iconography', 'Photo Gallery', 'Applications',
  ]);
  assert.deepEqual(deck.data.slides[5], photo.data.slides[0]);
  assert.deepEqual(deck.data.slides[6], applications.data.slides[0]);
  assert.match(deck.data.slides[6].notes, /approved brand applications/i);
  assert.match(deck.data.slides[6].notes, /not approved brand assets/i);
});

test('Applications slide is a bounded, editable, non-stock layout scaffold', async () => {
  const payload = await readJson(applicationsUrl);
  const slide = payload.data.slides[0];
  assert.equal(payload.type, 'slides');
  assert.equal(slide.id, 'bg-applications');
  assert.ok(slide.objects.some(object => object.name === 'Digital / website frame'));
  assert.ok(slide.objects.some(object => object.name === 'Social application frame'));
  assert.ok(slide.objects.some(object => object.name === 'Print application frame'));
  assert.ok(slide.objects.some(object => object.name === 'Application checks panel'));
  assert.equal(new Set(slide.objects.map(object => object.id)).size, slide.objects.length);
  for (const object of slide.objects) {
    assert.ok(object.x >= 0 && object.y >= 0, `${object.id} begins outside the canvas`);
    assert.ok(object.x + object.w <= 1200, `${object.id} exceeds canvas width`);
    assert.ok(object.y + object.h <= 675, `${object.id} exceeds canvas height`);
    assert.ok(['shape', 'text'].includes(object.type), `${object.id} is not an editable shape or text object`);
  }
});
