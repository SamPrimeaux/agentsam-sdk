// Render the actual shared row and site-card styles at contract viewports.
// Run after Local Studio dependencies and Playwright browsers are installed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { QUALITY_VIEWPORTS, BOUNDARY_VIEWPORTS } from './viewports.mjs';

const require = createRequire(new URL('../../apps/local-studio/package.json', import.meta.url));
const { transform } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { chromium, webkit } = require('playwright');
const resource = '../../packages/agentsam-workbench/src/resources/';
const media = '../../apps/local-studio/frontend/src/components/media/media-library.css';
const read = (file) => readFile(new URL(file, import.meta.url), 'utf8');
const { code } = await transform(await read(resource + 'ResourceRow.tsx'), { loader: 'tsx', jsx: 'automatic', format: 'cjs' });
const mod = { exports: {} };
new Function('require', 'module', 'exports', code)(require, mod, mod.exports);
const { ResourceRow } = mod.exports;
const h = React.createElement;
const row = renderToStaticMarkup(h(ResourceRow, {
  metadata: h('time', {className: 'truncate'}, '12 hours ago'),
  actions: h('button', {'aria-label': 'Conversation options'}, '···'),
}, h('button', {className: 'title truncate'}, 'A very long conversation name that must never crush the timestamp or overflow menu')));
const domain = 'agentsam-very-long-example-domain-with-no-breaks.example.com';
const site = '<a href="#site" class="agentsam-files-site-card"><strong>AgentSam SDK (Local Studio)</strong><small>' + domain + '</small><span class="agentsam-files-site-card__foot">10 pages</span></a>';
const css = (await read(resource + 'resource-row.css')) + '\n' + (await read(media));
const viewports = [...QUALITY_VIEWPORTS, ...BOUNDARY_VIEWPORTS].filter(v => v.width <= 1440);
const browser = process.env.UI_QUALITY_BROWSER === 'webkit' ? await webkit.launch() : await chromium.launch(process.env.UI_QUALITY_CHROME_CHANNEL ? {channel: process.env.UI_QUALITY_CHROME_CHANNEL} : {});
try {
  for (const viewport of viewports) {
    const page = await browser.newPage({viewport: {width: viewport.width, height: viewport.height}, hasTouch: viewport.width <= 820});
    try {
      for (const theme of ['light','dark']) {
        await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><style>' + css + `
          body {margin: 0; padding: 12px; font: 14px system-ui; background: ${theme === 'light' ? '#fff' : '#171c20'}; color: ${theme === 'light' ? '#16181d' : '#fff'};}
          .title {flex: 1; min-width: 0; text-align: left;} .truncate {display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
          .as-resource-row__actions button {width: 44px; height: 44px;}
          .agentsam-files-grid {margin-top: 12px;} .agentsam-files-site-card {--files-border: #aaa; --files-muted: inherit; --foreground: inherit;}
          </style>` + row + '<section class="agentsam-files-grid">' + site + site + '</section>');
        const result = await page.evaluate(() => {
          const main = document.querySelector('.as-resource-row__main').getBoundingClientRect();
          const metadata = document.querySelector('.as-resource-row__metadata').getBoundingClientRect();
          const actions = document.querySelector('.as-resource-row__actions').getBoundingClientRect();
          const cards = [...document.querySelectorAll('.agentsam-files-site-card')];
          return {
            contained: document.documentElement.scrollWidth <= window.innerWidth,
            rowSlots: main.right <= metadata.left + 1 && metadata.right <= actions.left + 1 && actions.right <= window.innerWidth,
            touchTarget: actions.width >= 44 && actions.height >= 44,
            cards: cards.every(card => card.scrollWidth <= card.clientWidth + 1 && card.querySelector('small').scrollWidth <= card.querySelector('small').clientWidth + 1),
          };
        });
        assert.deepEqual(result, {contained: true, rowSlots: true, touchTarget: true, cards: true}, viewport.name + ' ' + theme);
      }
      console.log('PASS', viewport.name, viewport.width + 'x' + viewport.height, 'light/dark');
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
