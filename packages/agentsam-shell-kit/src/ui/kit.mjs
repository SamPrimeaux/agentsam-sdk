/* @ds-bundle: {"format":4,"namespace":"AgentSamUI","components":[{"name":"NavRail"},{"name":"MobileNav"},{"name":"Menu"},{"name":"Dialog"},{"name":"Select"},{"name":"Companion"},{"name":"Controls"},{"name":"MobileSurface"},{"name":"CodeSurface"},{"name":"HomeSurface"},{"name":"Icons"}]} */
/* Ported unchanged from the AgentSam design system export (components/bundle.js): IIFE and window globals replaced by an ES module. */
import React from 'react';
var h = React.createElement;
var useState = React.useState, useRef = React.useRef, useEffect = React.useEffect, useCallback = React.useCallback;

/* ---------- Icons: AgentSam UI glyph set, 24 grid, round caps, single ink (currentColor) ---------- */
var ICON_PATHS = {
  chats: 'M21 11.5c0 3.6-4 6.5-9 6.5-1 0-2-.1-2.9-.4L5 19.5l1.2-3.2C4.4 15.1 3 13.4 3 11.5 3 7.9 7 5 12 5s9 2.9 9 6.5z',
  cms: 'M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4z M4 9h16 M9.5 9v11',
  sites: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c2.5 2.4 3.8 5.4 3.8 9s-1.3 6.6-3.8 9c-2.5-2.4-3.8-5.4-3.8-9S9.5 5.4 12 3z',
  library: 'M7 4h11.5A1.5 1.5 0 0 1 20 5.5V17 M5.5 7h10A1.5 1.5 0 0 1 17 8.5v10a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7z M4 16l3.5-3.5 3 3 2-2L17 17',
  growth: 'M4 16l5-5 3.5 3.5L20 7 M15 7h5v5',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  work: 'M5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5z M4 10h16 M8 3v4 M16 3v4 M9 15l2 2 4-4',
  projects: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z',
  analytics: 'M5 20V11 M12 20V5 M19 20v-6',
  terminal: 'M4 8l6 4-6 4 M14 16h6',
  apps: 'M5.5 4h4A1.5 1.5 0 0 1 11 5.5v4A1.5 1.5 0 0 1 9.5 11h-4A1.5 1.5 0 0 1 4 9.5v-4A1.5 1.5 0 0 1 5.5 4z M5.5 13h4a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 9.5 20h-4A1.5 1.5 0 0 1 4 18.5v-4A1.5 1.5 0 0 1 5.5 13z M14.5 4h4A1.5 1.5 0 0 1 20 5.5v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 13 9.5v-4A1.5 1.5 0 0 1 14.5 4z M16.5 13.5v6 M13.5 16.5h6',
  settings: 'M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 4.5v5 M9 14.5v5',
  themes: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 3v18 M12 12h9',
  plus: 'M12 5v14 M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4',
  menu: 'M4 8h16 M4 16h10',
  close: 'M6 6l12 12 M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  'chevron-right': 'M9 6l6 6-6 6',
  'chevron-left': 'M15 6l-6 6 6 6',
  'chevron-down': 'M6 9l6 6 6-6',
  pin: 'M9 4h6l-1 5 3 3H7l3-3z M12 12v8',
  trash: 'M5 7h14 M10 7V5h4v2 M7 7l1 12h8l1-12',
  edit: 'M4 20l4-1 11-11-3-3L5 16z M14 7l3 3',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4.5 20a7.5 7.5 0 0 1 15 0',
  mail: 'M5 6h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z M4 7l8 6 8-6',
  tasks: 'M9 7h11 M9 12h11 M9 17h11 M4 7l1.2 1.2L7.5 6 M4 12l1.2 1.2L7.5 11 M4 17l1.2 1.2L7.5 16',
  file: 'M7 3.5h7l4.5 4.5V19a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z M14 3.5V8h4.5',
  form: 'M6 4h12a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M8.5 9h7 M8.5 13h4',
  key: 'M8.5 14a4 4 0 1 1 3.4-6H20v3h-2v2h-3v-2h-3.1A4 4 0 0 1 8.5 14z',
  storage: 'M4 8l8-4 8 4-8 4z M4 12l8 4 8-4 M4 16l8 4 8-4',
  machine: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M9 20h6 M12 16v4',
  network: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3v18',
  plugin: 'M9 4v4 M15 4v4 M7 8h10v4a5 5 0 0 1-10 0z M12 17v3',
  campaign: 'M4 13v-2a1 1 0 0 1 1-1h3l8-4v12l-8-4H5a1 1 0 0 1-1-1z M8 14l1 5h2l-1-4.5',
  sql: 'M4 7l4 5-4 5 M11 17h9',
  folder: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z',
  image: 'M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4z M4 16l4-4 3 3 3-3 6 5',
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  logout: 'M10 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4 M14 8l4 4-4 4 M18 12H9',
  home: 'M4 11l8-7 8 7 M6 9.5V19a1 1 0 0 0 1 1h3.5v-5.5h3V20H17a1 1 0 0 0 1-1V9.5',
  mic: 'M12 3.5a3 3 0 0 0-3 3V12a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3z M6 11.5a6 6 0 0 0 12 0 M12 17.5V21',
  upload: 'M12 16V5 M7.5 9.5L12 5l4.5 4.5 M5 19h14',
  page: 'M7 3.5h10A1.5 1.5 0 0 1 18.5 5v14a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z M9 9h6 M9 13h4',
  layout: 'M4 4h6.5v7H4z M13.5 4H20v4h-6.5z M13.5 12H20v8h-6.5z M4 15h6.5v5H4z',
  space: 'M8 6.5h9.5A2.5 2.5 0 0 1 20 9v8 M6.5 9.5h8A2.5 2.5 0 0 1 17 12v6a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 4 18v-6a2.5 2.5 0 0 1 2.5-2.5z',
  code: 'M9 7l-5 5 5 5 M15 7l5 5-5 5',
  health: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.4A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  finance: 'M12 3v18 M16 7.5c-.8-1-2.2-1.5-4-1.5-2.3 0-4 1-4 2.8 0 4 8 1.8 8 5.7 0 1.8-1.8 2.8-4 2.8-1.9 0-3.4-.6-4.2-1.7',
  filter: 'M4 7h16 M7 12h10 M10 17h4',
  store: 'M4 9l1.5-5h13L20 9 M5 9v11h14V9 M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0A2.7 2.7 0 0 0 20 9 M10 20v-5h4v5',
  video: 'M4 7h11v10H4z M15 11l5-3v8l-5-3',
  ticket: 'M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z M14 7v10',
  users: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M3.5 19a5.5 5.5 0 0 1 11 0 M16 6.2a3 3 0 0 1 0 5.6 M17.5 14a5 5 0 0 1 3 5',
  refresh: 'M19 8a8 8 0 0 0-14-1.5 M5 3.5v3h3 M5 16a8 8 0 0 0 14 1.5 M19 20.5v-3h-3',
  'arrow-up-right': 'M7 17L17 7 M9 7h8v8',
  layers: 'M12 4l8 4-8 4-8-4z M4 12l8 4 8-4 M4 16l8 4 8-4',
  sliders: 'M4 8h9 M17 8h3 M4 16h3 M11 16h9 M15 5.5v5 M9 13.5v5',
  'arrow-up': 'M12 19V6 M6.5 11.5L12 6l5.5 5.5',
  gear: 'M10.3 4.3c.4-1.8 2.9-1.8 3.4 0a1.7 1.7 0 0 0 2.6 1.1c1.5-.9 3.3.8 2.4 2.4a1.7 1.7 0 0 0 1.1 2.6c1.8.4 1.8 2.9 0 3.4a1.7 1.7 0 0 0-1.1 2.6c.9 1.5-.8 3.3-2.4 2.4a1.7 1.7 0 0 0-2.6 1.1c-.4 1.8-2.9 1.8-3.4 0a1.7 1.7 0 0 0-2.6-1.1c-1.5.9-3.3-.8-2.4-2.4a1.7 1.7 0 0 0-1.1-2.6c-1.8-.4-1.8-2.9 0-3.4a1.7 1.7 0 0 0 1.1-2.6c-.9-1.5.8-3.3 2.4-2.4 1 .6 2.3.1 2.6-1.1z M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
  camera: 'M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z M12 10a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z',
  attach: 'M20 11.5l-7.8 7.8a4.5 4.5 0 0 1-6.4-6.4l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.4-7.4',
  plan: 'M5.5 5.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z M5.5 15a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z M11 7h8 M11 16.5h8',
  goal: 'M12 4a8 8 0 1 0 8 8 M12 8a4 4 0 1 0 4 4 M12 12l7-7 M16 4.5V8h3.5',
  hand: 'M8 12V6.5a1.5 1.5 0 0 1 3 0V11 M11 10V4.5a1.5 1.5 0 0 1 3 0V10 M14 10V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-.5a5 5 0 0 1-4-2L4.5 14a1.5 1.5 0 0 1 2.4-1.8L8 13.5',
  'shield-code': 'M12 3l7 3v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z M10 10l2 2-2 2 M13.5 14h2',
  'shield-alert': 'M12 3l7 3v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z M12 8.5v4 M12 15.5h.01',
  laptop: 'M5.5 6h13a.5.5 0 0 1 .5.5V15H5V6.5a.5.5 0 0 1 .5-.5z M3 18.5h18',
  'cloud-line': 'M7 18a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 9.5a4.2 4.2 0 0 1 0 8.5z',
  'chevrons-updown': 'M8 9l4-4 4 4 M8 15l4 4 4-4'
};
ICON_PATHS.cloud = '';
var ICON_NAMES = Object.keys(ICON_PATHS);

/* InnerAnimal cloud-code symbol (agentsam-brand, inneranimal-cloud v1, custom-cloud-code-si): a solid cloud with code brackets cut out; filled, so it ignores strokeWidth */
function CloudGlyph(p) {
  var id = 'as-cloud-cut-' + (React.useId ? React.useId().replace(/:/g, '') : 'x');
  return h('svg', { width: p.size || 20, height: p.size || 20, viewBox: '255 230 540 540', fill: 'currentColor', 'aria-hidden': 'true', className: p.className },
    h('defs', null, h('mask', { id: id, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 1024, height: 1024 },
      h('rect', { width: 1024, height: 1024, fill: '#fff' }),
      h('g', { fill: 'none', stroke: '#000', strokeWidth: 40, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M450 480 L400 530 L450 580' }), h('path', { d: 'M574 480 L624 530 L574 580' }), h('path', { d: 'M540 465 L484 595' })))),
    h('g', { mask: 'url(#' + id + ')' }, h('rect', { x: 290, y: 560, width: 460, height: 100, rx: 50 }), h('circle', { cx: 400, cy: 500, r: 100 }), h('circle', { cx: 540, cy: 455, r: 125 }), h('circle', { cx: 660, cy: 520, r: 90 })));
}
function Icon(p) {
  if (p.name === 'cloud') return h(CloudGlyph, p);
  var size = p.size || 20;
  var d = ICON_PATHS[p.name] || ICON_PATHS.plus;
  var sw = p.name === 'terminal' ? 2.2 : p.name === 'more' ? 3.2 : (p.strokeWidth || 1.75);
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: sw, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', className: p.className, style: p.style, focusable: 'false' },
    d.split(' M').map(function (seg, i) { return h('path', { key: i, d: (i ? 'M' : '') + seg }); }));
}

/* Official AgentSam "AS" mark (assets/brand/AgentSam-Mark.svg), single ink = currentColor */
var MARK_VIEW = '0 0 691.728 489.792';
var MARK_PATHS = null;
function Mark(p) {
  var size = p.size || 28;
  return h('svg', { width: size * 1.414, height: size, viewBox: MARK_VIEW, fill: 'currentColor', role: p.title ? 'img' : undefined, 'aria-label': p.title, 'aria-hidden': p.title ? undefined : 'true', className: p.className, style: p.style },
    MARK_PATHS.map(function (d, i) { return h('path', { key: i, d: d }); }));
}

/* ---------- Routes: the AgentSam Local Studio route map and each route's menu ---------- */
function it(id, label, icon, extra) { var o = { id: id, label: label, icon: icon }; if (extra) for (var k in extra) o[k] = extra[k]; return o; }
/* the real AgentSam tree, in the order it is in the app today. Pinned and Recents are sample titles; the app feeds its own. */
var ROUTES = [
  { id: 'code', label: 'Code', icon: 'cloud', menu: [
    { label: '', items: [it('new-session', 'New code session', 'plus'), it('sessions', 'Sessions', 'code')] }] },
  { id: 'primetech', label: 'PrimeTech', icon: 'cube', menu: [
    { label: '', items: [it('primetech-home', 'PrimeTech', 'cube')] }] },
  { id: 'home', label: 'Home', icon: 'home', menu: [
    { label: '', items: [it('home', 'Home', 'home'), it('new-chat', 'New chat', 'plus', { shortcut: 'N' })] },
    { label: 'Pinned', items: [it('chat-theme', 'Theme editor polish', 'pin'), it('chat-terminal', 'Local Studio terminal', 'pin')] },
    { label: 'Recents', items: [it('chat-brand', 'Brand pipeline', 'chats'), it('chat-keys', 'Keys and secrets', 'chats')] }] },
  { id: 'library', label: 'Library', icon: 'library', menu: [
    { label: '', items: [it('images', 'Images', 'image'), it('videos', 'Videos', 'video'), it('models', 'Models', 'cube'), it('files', 'All files', 'folder')] }] },
  { id: 'analytics', label: 'Analytics', icon: 'analytics', menu: [
    { label: '', items: [it('finance', 'Finance', 'finance'), it('health', 'Health', 'health')] }] },
  { id: 'work', label: 'Work', icon: 'folder', menu: [
    { label: '', items: [it('projects', 'Projects', 'projects'), it('tickets', 'Tickets', 'ticket')] }] },
  { id: 'sales', label: 'Sales channels', icon: 'store', menu: [
    { label: '', items: [it('online-store', 'Online Store', 'store'), it('products', 'Products', 'cube'), it('audience', 'Audience', 'users')] }] },
  { id: 'apps', label: 'Apps', icon: 'layers', menu: [
    { label: '', items: [it('app-agentsam', 'AgentSam', 'cloud'), it('app-database', 'Database Editor', 'database'), it('app-primetech', 'PrimeTech', 'cube'), it('app-forms', 'Forms', 'form'), it('app-samsketch', 'SamSketch', 'edit'), it('app-moviemode', 'MovieMode', 'video'), it('app-goalguru', 'GoalGuru', 'goal')] },
    { label: '', items: [it('install-app', 'Add an app', 'plus')] }] }
];

function findRoute(routes, id) { for (var i = 0; i < routes.length; i++) if (routes[i].id === id) return routes[i]; return routes[0]; }
function firstItem(route) { for (var g = 0; g < route.menu.length; g++) if (route.menu[g].items.length) return route.menu[g].items[0]; return null; }
function itemLabel(route, itemId) { for (var g = 0; g < route.menu.length; g++) for (var i = 0; i < route.menu[g].items.length; i++) if (route.menu[g].items[i].id === itemId) return route.menu[g].items[i].label; return route.label; }
function cx() { return Array.prototype.filter.call(arguments, Boolean).join(' '); }

/* ---------- RouteMenu: the menu list shared by the hover preview, the docked panel and the mobile drill-in ---------- */
function RouteMenu(p) {
  var route = p.route;
  return h('div', { className: cx('as-menu-list', p.glass && 'as-glass-list') },
    route.menu.map(function (g, gi) {
      return h('div', { className: 'as-group', key: gi },
        g.label ? h('div', { className: 'as-group-label' }, g.label) : null,
        g.items.map(function (item) {
          var active = p.activeItem === item.id;
          return h('button', { type: 'button', key: item.id, className: cx('as-row', active && 'is-active'), 'aria-current': active ? 'page' : undefined,
            onClick: function () { p.onPick && p.onPick(item); } },
            h(Icon, { name: item.icon, size: 18 }),
            h('span', { className: 'as-row-label' }, item.label),
            item.shortcut ? h('kbd', { className: 'as-kbd' }, item.shortcut) : null);
        }));
    }));
}

/* ---------- NavRail: desktop icon rail. Hover = slide-out preview, click = docks that route's menu ---------- */
function NavRail(p) {
  var routes = p.routes || ROUTES;
  var ctl = p.activeRoute !== undefined;
  var _a = useState(p.defaultRoute || routes[0].id), innerRoute = _a[0], setInnerRoute = _a[1];
  var _i = useState(p.defaultItem || null), innerItem = _i[0], setInnerItem = _i[1];
  var _d = useState(p.defaultDocked !== false), docked = _d[0], setDocked = _d[1];
  var _h = useState(null), hover = _h[0], setHover = _h[1];
  var timer = useRef(null);
  var activeRoute = ctl ? p.activeRoute : innerRoute;
  var route = findRoute(routes, activeRoute);
  var activeItem = (ctl ? p.activeItem : innerItem) || (firstItem(route) && firstItem(route).id);

  function schedule(id, delay) { clearTimeout(timer.current); timer.current = setTimeout(function () { setHover(id); }, delay); }
  useEffect(function () { return function () { clearTimeout(timer.current); }; }, []);
  function select(routeId, itemId) {
    var r = findRoute(routes, routeId);
    var item = itemId || (firstItem(r) && firstItem(r).id);
    if (!ctl) { setInnerRoute(routeId); setInnerItem(item); }
    p.onSelect && p.onSelect(routeId, item);
  }
  function clickRail(r) {
    if (r.id === activeRoute) { setDocked(!docked); } else { setDocked(true); select(r.id); }
    setHover(null);
  }
  var preview = hover && (hover !== activeRoute || !docked) ? findRoute(routes, hover) : null;
  var panelTitle = route.label;

  var rail = h('nav', { className: 'as-rail', 'aria-label': 'Primary', onMouseLeave: function () { schedule(null, 220); } },
    h('div', { className: 'as-rail-brand', title: 'AgentSam' }, h(Mark, { size: 18 })),
    h('div', { className: 'as-rail-list' },
      routes.map(function (r) {
        var on = r.id === activeRoute;
        return h('button', { key: r.id, type: 'button', className: cx('as-rail-btn', on && 'is-active'), 'aria-label': r.label, 'aria-current': on ? 'page' : undefined,
          'aria-expanded': (preview && preview.id === r.id) || (on && docked) ? 'true' : 'false',
          onMouseEnter: function () { schedule(r.id, hover ? 0 : 110); },
          onFocus: function () { schedule(r.id, 0); },
          onClick: function () { clickRail(r); },
          onKeyDown: function (e) { if (e.key === 'Escape') setHover(null); } },
          h(Icon, { name: r.icon, size: 20 }));
      })),
    h('div', { className: 'as-rail-foot' }, p.footer || h('div', { className: 'as-avatar', 'aria-label': 'Account' }, 'S')));

  var dockedPanel = docked ? h('aside', { className: 'as-panel', 'aria-label': panelTitle + ' menu' },
    h('div', { className: 'as-panel-head' }, h('span', { className: 'as-panel-title' }, panelTitle)),
    h(RouteMenu, { route: route, activeItem: activeItem, onPick: function (item) { select(route.id, item.id); } })) : null;

  var flyout = preview ? h('div', { className: 'as-flyout', key: preview.id, role: 'region', 'aria-label': preview.label + ' preview',
    onMouseEnter: function () { schedule(hover, 0); }, onMouseLeave: function () { schedule(null, 220); } },
    h('div', { className: 'as-panel-head' }, h('span', { className: 'as-panel-title' }, preview.label), h('span', { className: 'as-hint' }, 'Click icon to open')),
    h(RouteMenu, { route: preview, glass: true, activeItem: preview.id === activeRoute ? activeItem : null, onPick: function (item) { setDocked(true); select(preview.id, item.id); setHover(null); } })) : null;

  return h('div', { className: cx('as-shell', p.className), style: p.style },
    rail, dockedPanel, flyout,
    h('main', { className: 'as-main' }, typeof p.children === 'function' ? p.children({ route: route, itemId: activeItem, itemLabel: itemLabel(route, activeItem) }) : p.children));
}

/* ---------- MobileNav: one glass bubble opens a full glass slideover, with drill-in route menus ---------- */
function MobileNav(p) {
  var routes = p.routes || ROUTES;
  var _o = useState(!!p.defaultOpen), open = _o[0], setOpen = _o[1];
  var _s = useState(p.defaultDrill || null), drill = _s[0], setDrill = _s[1];
  var _r = useState(p.defaultRoute || routes[0].id), route = _r[0], setRoute = _r[1];
  var _i = useState(null), item = _i[0], setItem = _i[1];
  var ref = useRef(null);
  function close() { setOpen(false); setTimeout(function () { setDrill(null); }, 300); }
  useEffect(function () {
    if (!open) return;
    function k(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', k); return function () { document.removeEventListener('keydown', k); };
  }, [open]);
  useEffect(function () { if (open && ref.current) { var b = ref.current.querySelector('button'); b && b.focus(); } }, [open]);
  var cur = findRoute(routes, route);
  var drillRoute = drill ? findRoute(routes, drill) : null;
  function pick(routeId, itemId) { setRoute(routeId); setItem(itemId); p.onSelect && p.onSelect(routeId, itemId); close(); }

  return h('div', { className: cx('as-mshell', p.className), style: p.style },
    h('main', { className: 'as-mmain' }, typeof p.children === 'function' ? p.children({ route: cur, itemId: item, itemLabel: itemLabel(cur, item) }) : p.children),
    h('button', { type: 'button', className: 'as-bubble', 'aria-label': 'Open menu', 'aria-expanded': open ? 'true' : 'false', onClick: function () { setOpen(true); } }, h(Icon, { name: 'menu', size: 22 })),
    h('div', { className: cx('as-scrim', open && 'is-open'), onClick: close, 'aria-hidden': 'true' }),
    h('div', { className: cx('as-slideover', open && 'is-open'), role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu', 'aria-hidden': open ? undefined : 'true', ref: ref },
      h('div', { className: 'as-so-track', style: { transform: drill ? 'translateX(-50%)' : 'translateX(0)' } },
        h('section', { className: 'as-so-view' },
          h('header', { className: 'as-so-head' }, h('span', { className: 'as-so-brand' }, h(Mark, { size: 20 })), h('span', { className: 'as-so-name' }, 'AgentSam'),
            h('button', { type: 'button', className: 'as-so-close', 'aria-label': 'Close menu', onClick: close }, h(Icon, { name: 'close', size: 20 }))),
          h('div', { className: 'as-so-search' }, h(Icon, { name: 'search', size: 18 }), h('span', null, 'Search')),
          h('div', { className: 'as-so-list' },
            routes.map(function (r) {
              var on = r.id === route;
              return h('button', { type: 'button', key: r.id, className: cx('as-so-row', on && 'is-active'), onClick: function () { setDrill(r.id); } },
                h(Icon, { name: r.icon, size: 22 }), h('span', { className: 'as-so-label' }, r.label), h(Icon, { name: 'chevron-right', size: 18, className: 'as-so-chev' }));
            })),
          h('footer', { className: 'as-so-foot' }, h('div', { className: 'as-avatar' }, 'S'), h('div', { className: 'as-so-user' }, h('strong', null, 'Sam Primeaux'), h('span', null, 'Local Studio')), h(Icon, { name: 'more', size: 20 }))),
        h('section', { className: 'as-so-view', 'aria-hidden': drill ? undefined : 'true' },
          drillRoute ? [
            h('header', { className: 'as-so-head', key: 'h' },
              h('button', { type: 'button', className: 'as-so-back', onClick: function () { setDrill(null); } }, h(Icon, { name: 'chevron-left', size: 20 }), h('span', null, 'Menu')),
              h('span', { className: 'as-so-name as-so-center' }, drillRoute.label),
              h('button', { type: 'button', className: 'as-so-close', 'aria-label': 'Close menu', onClick: close }, h(Icon, { name: 'close', size: 20 }))),
            h('div', { className: 'as-so-list', key: 'l' }, h(RouteMenu, { route: drillRoute, glass: true, activeItem: drill === route ? item : null, onPick: function (it2) { pick(drillRoute.id, it2.id); } }))
          ] : null))));
}

/* ---------- ScrollList: every dropdown shows `menu-rows` rows, then scrolls ---------- */
function ScrollList(p) {
  var ref = useRef(null);
  var _m = useState(false), more = _m[0], setMore = _m[1];
  function measure() { var el = ref.current; if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4); }
  useEffect(function () { measure(); }, [p.children]);
  return h('div', { className: cx('as-scroll', more && 'has-more', p.className), role: p.role, style: (p.rows || p.extra) ? { '--menu-rows': p.rows || undefined, '--menu-extra': p.extra ? p.extra + 'px' : undefined } : null, onScroll: measure,
    ref: function (el) { ref.current = el; if (p.innerRef) p.innerRef.current = el; } }, p.children);
}

function useDismiss(open, setOpen, box, itemSel) {
  useEffect(function () {
    if (!open) return;
    function away(e) { if (box.current && !box.current.contains(e.target)) setOpen(false); }
    function key(e) {
      if (e.key === 'Escape') { setOpen(false); var t = box.current && box.current.querySelector('button'); t && t.focus(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var els = box.current ? Array.prototype.slice.call(box.current.querySelectorAll(itemSel)) : [];
        if (!els.length) return;
        var i = els.indexOf(document.activeElement); i = e.key === 'ArrowDown' ? (i + 1) % els.length : (i - 1 + els.length) % els.length; els[i].focus();
      }
    }
    document.addEventListener('mousedown', away); document.addEventListener('keydown', key);
    return function () { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [open]);
}

/* ---------- Menu: dropdown / context menu ---------- */
function Menu(p) {
  var _o = useState(!!p.defaultOpen), open = _o[0], setOpen = _o[1];
  var box = useRef(null);
  var items = p.items || [];
  useDismiss(open, setOpen, box, '[role="menuitem"]');
  useEffect(function () {
    if (!open || !box.current) return;
    var f = box.current.querySelector('[role="menuitem"].is-active') || box.current.querySelector('[role="menuitem"]');
    if (!f) return;
    var sc = box.current.querySelector('.as-scroll');
    if (sc && f.classList.contains('is-active')) sc.scrollTop = Math.max(0, f.offsetTop - sc.clientHeight / 2 + f.offsetHeight / 2);
    f.focus({ preventScroll: true });
  }, [open]);
  var trigger = p.trigger || h('button', { type: 'button', className: 'as-btn' }, p.label || 'Menu', h(Icon, { name: 'chevron-down', size: 16 }));
  return h('div', { className: cx('as-menu-wrap', p.className), ref: box, style: p.style },
    React.cloneElement(trigger, { 'aria-haspopup': 'menu', 'aria-expanded': open ? 'true' : 'false', onClick: function (e) { trigger.props.onClick && trigger.props.onClick(e); setOpen(!open); } }),
    open ? h('div', { className: cx('as-popover', p.glass && 'is-glass', p.align === 'end' && 'is-end', p.direction === 'up' && 'is-up', p.chips && 'is-chips', p.dense && 'is-dense'), role: 'menu', style: p.width ? { width: p.width, minWidth: p.width } : null },
      p.title ? h('div', { className: 'as-pop-title' }, p.title) : null,
      h(ScrollList, { rows: p.rows, extra: items.reduce(function (n, m) { return n + (m.type === 'separator' ? 13 : m.type === 'label' ? 34 : 0); }, 0) },
      items.map(function (m, i) {
        if (m.type === 'separator') return h('div', { className: 'as-sep', role: 'separator', key: i });
        if (m.type === 'label') return h('div', { className: 'as-group-label', key: i }, m.label);
        return h('button', { type: 'button', role: 'menuitem', key: i, className: cx('as-row', m.danger && 'is-danger', m.checked && 'is-active'), disabled: m.disabled,
          onClick: function () { m.onSelect && m.onSelect(m); setOpen(false); } },
          m.icon ? (p.chips ? h('span', { className: 'as-row-chip' }, h(Icon, { name: m.icon, size: 24 })) : h(Icon, { name: m.icon, size: p.dense ? 16 : 18, className: m.tone ? 'tone-' + m.tone : undefined })) : (p.noIconGap ? null : h('span', { className: 'as-row-gap' })),
          h('span', { className: 'as-row-label' }, m.label),
          m.shortcut ? h('kbd', { className: 'as-kbd' }, m.shortcut) : null,
          m.checked ? h(Icon, { name: 'check', size: 18, className: 'as-row-check' }) : null);
      }))) : null);
}

/* ---------- Select: a setting row or field that opens the same scrolling list ---------- */
function Select(p) {
  var _o = useState(false), open = _o[0], setOpen = _o[1];
  var box = useRef(null), list = useRef(null);
  var opts = p.options || [];
  var cur = null; for (var i = 0; i < opts.length; i++) if (opts[i].value === p.value) cur = opts[i];
  useDismiss(open, setOpen, box, '[role="option"]');
  useEffect(function () {
    if (!open || !list.current) return;
    var sel = list.current.querySelector('[aria-selected="true"]');
    if (sel) { list.current.scrollTop = Math.max(0, sel.offsetTop - list.current.clientHeight / 2 + sel.offsetHeight / 2); sel.focus({ preventScroll: true }); }
  }, [open]);
  var variant = p.variant || 'row';
  return h('div', { className: cx('as-select', 'v-' + variant, p.className), ref: box },
    h('button', { type: 'button', className: 'as-select-btn', 'aria-haspopup': 'listbox', 'aria-expanded': open ? 'true' : 'false', 'aria-label': p.label ? p.label + ': ' + (cur ? cur.label : '') : undefined, disabled: p.disabled, onClick: function () { setOpen(!open); } },
      p.label && variant === 'row' ? h('span', { className: 'as-select-label' }, p.label) : null,
      h('span', { className: 'as-select-value' }, cur ? cur.label : (p.placeholder || 'Select')),
      h(Icon, { name: 'chevron-down', size: 16, className: 'as-select-chev' })),
    open ? h('div', { className: cx('as-popover', 'as-select-pop', p.glass && 'is-glass'), role: 'presentation' },
      h(ScrollList, { rows: p.rows, role: 'listbox', innerRef: list },
        opts.map(function (o) {
          var on = o.value === p.value;
          return h('button', { type: 'button', role: 'option', key: String(o.value), 'aria-selected': on ? 'true' : 'false', className: cx('as-row', on && 'is-active'),
            onClick: function () { p.onChange && p.onChange(o.value, o); setOpen(false); } },
            h('span', { className: 'as-row-label' }, o.label),
            o.hint ? h('span', { className: 'as-hint' }, o.hint) : null,
            on ? h(Icon, { name: 'check', size: 18, className: 'as-row-check' }) : null);
        }))) : null);
}

function Switch(p) {
  return h('button', { type: 'button', role: 'switch', 'aria-checked': p.checked ? 'true' : 'false', 'aria-label': p.label, disabled: p.disabled,
    className: cx('as-switch', p.checked && 'is-on', p.className), onClick: function () { p.onChange && p.onChange(!p.checked); } }, h('span', { className: 'as-switch-knob' }));
}
function SettingsCard(p) { return h('div', { className: cx('as-setting-card', p.className) }, p.children); }
function SettingRow(p) { return h('div', { className: 'as-setting-row' }, h('span', { className: 'as-setting-label' }, p.label), p.children); }

/* ---------- Companions: the pet that sits where other apps put their floating mascot ---------- */
/* Companion art lives in the InnerAnimal kit at <assetBase><id>/{avatars,animations}/. Call configureKit({ assetBase }) once at startup if it is served elsewhere. */
var ASSET_BASE = '/brand/inneranimal-companions/v1/';
function configureKit(o) { if (o && typeof o.assetBase === 'string') ASSET_BASE = o.assetBase.replace(/\/?$/, '/'); }
function companionSpec(id, name, animal, role) {
  var states = {};
  ["idle","thinking","working","waiting","attention","success","error","resting"].forEach(function (st) { Object.defineProperty(states, st, { enumerable: true, get: function () { return ASSET_BASE + id + '/animations/' + id + '-' + st + '.png'; } }); });
  var spec = { id: id, name: name, animal: animal, role: role, states: states };
  Object.defineProperty(spec, 'icon', { enumerable: true, get: function () { return ASSET_BASE + id + '/avatars/' + id + '-icon-64.png'; } });
  Object.defineProperty(spec, 'avatar', { enumerable: true, get: function () { return ASSET_BASE + id + '/avatars/' + id + '-avatar-128.png'; } });
  return spec;
}
var COMPANIONS = {
  "geaux": companionSpec("geaux", "Geaux", "silverback gorilla", "The Original: founder, leadership and review."),
  "meaux": companionSpec("meaux", "Meaux", "raccoon", "The creative coworker: ideas and prototypes.")
};
var COMPANION_STATES = ['idle', 'thinking', 'working', 'waiting', 'attention', 'success', 'error', 'resting'];
var STATE_LABEL = { idle: 'is here', thinking: 'is thinking', working: 'is working', waiting: 'is waiting for you', attention: 'needs your attention', success: 'finished', error: 'hit a problem', resting: 'is resting' };
function useReducedMotion() {
  var _s = useState(false), v = _s[0], set = _s[1];
  useEffect(function () {
    if (!window.matchMedia) return;
    var m = window.matchMedia('(prefers-reduced-motion: reduce)'); set(m.matches);
    function f(e) { set(e.matches); }
    if (m.addEventListener) m.addEventListener('change', f); else m.addListener(f);
    return function () { if (m.removeEventListener) m.removeEventListener('change', f); else m.removeListener(f); };
  }, []);
  return v;
}
/* the animation: official APNG per state; a still avatar under reduced motion or if an image fails */
function Companion(p) {
  var c = p.companion || COMPANIONS[p.id] || COMPANIONS.geaux;
  var state = COMPANION_STATES.indexOf(p.state) >= 0 ? p.state : 'idle';
  var reduce = useReducedMotion();
  var _f = useState(null), failed = _f[0], setFailed = _f[1];
  var still = reduce || failed === c.id + state;
  var src = still ? c.avatar : (c.states[state] || c.states.idle);
  return h('img', { className: cx('as-companion', p.className), src: src + (p.nonce ? '#' + p.nonce : ''), alt: p.decorative ? '' : c.name + ', ' + c.animal,
    draggable: false, width: 256, height: 256, style: p.size ? { height: p.size, width: p.size } : null, onError: function () { setFailed(c.id + state); } });
}
/* the slot: floating, top centre of the thread, name under the character, size from --companion-size */
function CompanionSlot(p) {
  var c = p.companion || COMPANIONS[p.id] || COMPANIONS.geaux;
  var state = p.state || 'idle';
  var stage = h(Companion, { companion: c, state: state, nonce: p.nonce, decorative: true, size: p.size });
  return h('div', { className: cx('as-companion-slot', p.className), style: p.style },
    p.onClick ? h('button', { type: 'button', className: 'as-companion-stage is-button', 'aria-label': c.name + ': change companion', onClick: p.onClick }, stage) : h('div', { className: 'as-companion-stage' }, stage),
    p.showName === false ? null : h('span', { className: 'as-companion-name' }, c.name),
    h('span', { className: 'as-sr', role: 'status', 'aria-live': 'polite' }, c.name + ' ' + (STATE_LABEL[state] || '')));
}

/* ---------- Dialog: modal. default | glass | sheet (bottom sheet on mobile) ---------- */
function Dialog(p) {
  var ref = useRef(null);
  useEffect(function () {
    if (!p.open) return;
    var prev = document.activeElement;
    var f = ref.current && ref.current.querySelector('input, textarea, button:not([data-skip])'); f && f.focus();
    function key(e) {
      if (e.key === 'Escape') { p.onClose && p.onClose(); return; }
      if (e.key === 'Tab' && ref.current) {
        var els = Array.prototype.slice.call(ref.current.querySelectorAll('input, textarea, select, button:not([disabled]), a[href]'));
        if (!els.length) return;
        var a = els[0], z = els[els.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    }
    document.addEventListener('keydown', key);
    return function () { document.removeEventListener('keydown', key); prev && prev.focus && prev.focus(); };
  }, [p.open]);
  if (!p.open) return null;
  var variant = p.variant || 'default';
  var titleId = 'as-dlg-' + (p.id || 't');
  return h('div', { className: cx('as-dialog-layer', p.contained && 'is-contained', 'v-' + variant), onMouseDown: function (e) { if (e.target === e.currentTarget && p.onClose) p.onClose(); } },
    h('div', { className: 'as-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, ref: ref, style: p.width ? { width: 'min(' + p.width + 'px, 100%)' } : null },
      variant === 'sheet' ? h('div', { className: 'as-grab', 'aria-hidden': 'true' }) : null,
      h('div', { className: 'as-dialog-head' },
        h('h2', { id: titleId, className: 'as-dialog-title' }, p.title),
        p.onClose ? h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Close', onClick: p.onClose }, h(Icon, { name: 'close', size: 18 })) : null),
      p.description ? h('p', { className: 'as-dialog-desc' }, p.description) : null,
      p.children ? h('div', { className: 'as-dialog-body' }, p.children) : null,
      p.actions ? h('div', { className: 'as-dialog-actions' }, p.actions.map(function (a, i) {
        return h('button', { type: 'button', key: i, className: cx('as-btn', a.variant === 'primary' && 'is-primary', a.variant === 'danger' && 'is-danger'), onClick: a.onClick }, a.label);
      })) : null));
}

/* ---------- Icons: specimen grid ---------- */
function Icons(p) {
  var names = p.names || ICON_NAMES;
  return h('div', { className: 'as-icon-grid' }, names.map(function (n) {
    return h('div', { className: 'as-icon-cell', key: n }, h(Icon, { name: n, size: p.size || 24 }), h('span', null, n));
  }));
}

/* full AS mark paths (official asset, copied verbatim from assets/brand/AgentSam-Mark-White.svg) */
MARK_PATHS = ["M296.163.807c-2.3.4-5.3 1.3-6.6 2.2-1.4.9-5.9 7.2-10 14-32.8 53.9-67 110.4-76.3 125.8-27.8 46.2-79.2 131.2-89.2 147.5-30.8 50.5-44.4 73-70.8 116.5-15.8 26.1-31.9 52.7-35.8 59-7.8 12.9-9 17.2-5.9 21l2 2.5 48.2.3c54.2.3 52.7.5 57.9-7.2 1.5-2.2 31.1-51.4 65.8-109.1 56.8-94.6 78-130.3 132.1-222 15.7-26.7 58-97.9 74-124.5 4.4-7.4 7.7-14 8-16.2.6-5.1-1.7-8.4-6.8-9.8-4.1-1.1-78.3-1.1-86.6 0m145.8.1c-4.6.4-6.9 1.2-8.8 3-1.4 1.3-11.8 17.9-23.2 36.9-11.3 19-25.6 43-31.9 53.5-9.7 16.4-11.3 19.6-11.3 23.3 0 3.5.6 4.9 2.9 7.3l2.9 2.9 96.9.1c144.7.1 173.5-.1 175.6-1.3 1-.5 2.5-2.5 3.3-4.4 1.9-4.5 2.1-4.1-17.7-37.9-45.1-76.8-47.2-80.2-50.3-82.1-2.8-1.6-7.4-1.8-67.5-1.9-35.6 0-67.4.2-70.9.6m-108.3 167.8c-7.2 2.3-10.4 6.7-9.7 13.5.6 4.9 6 12.7 88.3 127.1 26.2 36.4 25.5 35.3 25.5 38 0 1.2-.9 3-2.1 4.1-2 1.8-5.2 1.9-102.3 1.9-94.8 0-100.3.1-103.4 1.8-4.1 2.2-6.6 7.7-5.9 12.7.3 2.3 3.4 8 8.9 16.1 4.6 6.8 16.9 25 27.3 40.4 42.3 62.9 40.6 60.7 47 63.6 3.8 1.8 11.1 1.9 189.8 1.9 199.4 0 190.9.2 193.6-4.8 2.4-4.6 1.2-7.8-9.7-25.8-39.8-65.5-151.3-243.3-172.7-275.4-6-8.9-11.6-13.4-18.5-14.9-5.9-1.3-151.9-1.4-156.1-.2"];

/* ---------- Mobile surface: buttons, glass controls, dock, destinations, tabs, files, search, composer ---------- */
var TONES = { primary: 'var(--color-primary)', accent: 'var(--accent)', success: 'var(--accent-success)', warning: 'var(--accent-warning)', danger: 'var(--accent-danger)', info: 'var(--accent-info)' };
function toneVar(t) { return TONES[t] || TONES.accent; }

/* More: the real top-level groups (Home and Code live in the dock). A tile opens its group. */
var DESTINATIONS = [
  { id: 'primetech', label: 'PrimeTech', icon: 'cube', tone: 'info' },
  { id: 'library', label: 'Library', icon: 'library', tone: 'accent', hint: 'Images, Videos, Models, All files' },
  { id: 'analytics', label: 'Analytics', icon: 'analytics', tone: 'success', hint: 'Finance, Health' },
  { id: 'work', label: 'Work', icon: 'folder', tone: 'primary', hint: 'Projects, Tickets' },
  { id: 'sales', label: 'Sales channels', icon: 'store', tone: 'warning', hint: 'Online Store, Products, Audience' },
  { id: 'apps', label: 'Apps', icon: 'layers', tone: 'primary', hint: 'AgentSam, Database Editor, Forms and more' }
];
var DOCK_ITEMS = [{ id: 'home', label: 'Home', icon: 'home' }, { id: 'code', label: 'Code', icon: 'cloud' }, { id: 'more', label: 'More', icon: 'apps' }];

function Button(p) {
  var size = p.size || 'md';
  return h('button', { type: p.type || 'button', className: cx('as-btn', p.variant && 'is-' + p.variant, 'is-' + size, p.block && 'is-block', p.className), disabled: p.disabled, onClick: p.onClick, 'aria-label': p['aria-label'], 'aria-pressed': p['aria-pressed'] },
    p.icon ? h(Icon, { name: p.icon, size: size === 'lg' ? 20 : 18 }) : null, p.children);
}
/* round or pill glass button over content; `dot` is a small unread marker */
function GlassButton(p) {
  return h('button', { type: 'button', className: cx('as-gbtn', p.primary && 'is-primary', p.className), 'aria-label': p.label, onClick: p.onClick, 'aria-expanded': p['aria-expanded'], 'aria-haspopup': p['aria-haspopup'] },
    h(Icon, { name: p.icon, size: p.iconSize || 22 }), p.dot ? h('span', { className: 'as-gbtn-dot', 'aria-hidden': 'true' }) : null);
}
/* one glass pill holding two or more actions; an action with `menu` opens a glass Menu */
function GlassPill(p) {
  return h('div', { className: cx('as-gpill', p.className), role: 'group', 'aria-label': p.label },
    (p.actions || []).map(function (a, i) {
      var btn = h('button', { type: 'button', className: 'as-gpill-btn', 'aria-label': a.label, onClick: a.onClick }, h(Icon, { name: a.icon, size: 22 }));
      return a.menu ? h(Menu, { key: i, glass: true, align: 'end', items: a.menu, trigger: btn, rows: a.rows, width: a.width, defaultOpen: a.defaultOpen }) : React.cloneElement(btn, { key: i });
    }));
}
function TopBar(p) {
  return h('header', { className: cx('as-topbar', p.className) },
    h('div', { className: 'as-topbar-lead' }, p.leading),
    p.title ? h('h1', { className: 'as-topbar-title' }, p.title) : h('span'),
    h('div', { className: 'as-topbar-trail' }, p.trailing));
}
function Dock(p) {
  var items = p.items || DOCK_ITEMS;
  return h('nav', { className: cx('as-dock', p.className), 'aria-label': 'Primary' },
    items.map(function (it) {
      var on = it.id === p.value;
      return h('button', { type: 'button', key: it.id, className: cx('as-dock-item', on && 'is-active'), 'aria-label': it.label, 'aria-current': on ? 'page' : undefined, onClick: function () { p.onChange && p.onChange(it.id); } },
        h(Icon, { name: it.icon, size: 26 }));
    }));
}
function DestinationGrid(p) {
  return h('div', { className: cx('as-dgrid', p.className), role: 'list' },
    (p.destinations || DESTINATIONS).map(function (d) {
      return h('button', { type: 'button', role: 'listitem', key: d.id, className: 'as-dtile', style: { '--tone': toneVar(d.tone) }, onClick: function () { p.onOpen && p.onOpen(d); } },
        h('span', { className: 'as-dtile-text' }, h('span', { className: 'as-dtile-label' }, d.label), d.hint ? h('span', { className: 'as-dtile-hint' }, d.hint) : null),
        h('span', { className: 'as-dtile-icon', 'aria-hidden': 'true' }, h(Icon, { name: d.icon, size: 26 })));
    }));
}
/* scrollable pill tabs: the active one is a filled pill and scrolls into view */
function PillTabs(p) {
  var ref = useRef(null);
  useEffect(function () {
    var el = ref.current && ref.current.querySelector('[aria-selected="true"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [p.value]);
  return h('div', { className: cx('as-ptabs', p.className), role: 'tablist', ref: ref },
    (p.tabs || []).map(function (t) {
      var on = t.id === p.value;
      return h('button', { type: 'button', role: 'tab', key: t.id, 'aria-selected': on ? 'true' : 'false', className: cx('as-ptab', on && 'is-active'), onClick: function () { p.onChange && p.onChange(t.id); } }, t.dot ? h('span', { className: 'as-gbtn-dot is-inline is-ok', 'aria-hidden': 'true' }) : null, t.icon ? h(Icon, { name: t.icon, size: 22 }) : null, t.label);
    }));
}
/* two-column masonry of files: image cards are all preview, others get a name and kind footer */
function FileGrid(p) {
  return h('div', { className: cx('as-fgrid', p.className) },
    (p.items || []).map(function (f) {
      var media = f.thumb ? h('img', { className: 'as-fcard-img', src: f.thumb, alt: '', draggable: false }) : h('span', { className: 'as-fcard-icon', style: f.tone ? { color: toneVar(f.tone) } : null }, h(Icon, { name: f.icon || 'file', size: 44, strokeWidth: 1.6 }));
      return h('button', { type: 'button', key: f.id, className: cx('as-fcard', f.name && 'has-foot', f.thumb && 'is-image'), style: { '--fh': (f.height || 150) + 'px' }, onClick: function () { p.onOpen && p.onOpen(f); } },
        h('span', { className: 'as-fcard-media' }, media),
        f.name ? h('span', { className: 'as-fcard-foot' }, h('span', { className: 'as-fcard-name' }, f.name), f.kind ? h('span', { className: 'as-fcard-kind' }, f.kind) : null) : null);
    }));
}
function ListRow(p) {
  return h('button', { type: 'button', className: cx('as-lrow', p.className), onClick: p.onClick },
    h('span', { className: 'as-lrow-text' }, h('span', { className: 'as-lrow-title' }, p.title), p.meta ? h('span', { className: 'as-lrow-meta' }, p.meta) : null),
    p.icon ? h('span', { className: 'as-lrow-chip', style: { '--tone': toneVar(p.tone) } }, h(Icon, { name: p.icon, size: 20 })) : null);
}
/* the floating search pill that sits above the dock */
function FloatingSearch(p) {
  return h('form', { className: cx('as-fsearch', p.className), role: 'search', onSubmit: function (e) { e.preventDefault(); p.onSubmit && p.onSubmit(p.value); } },
    h(Icon, { name: 'search', size: 24 }),
    h('input', { type: 'search', value: p.value == null ? undefined : p.value, defaultValue: p.value == null ? '' : undefined, onChange: function (e) { p.onChange && p.onChange(e.target.value); }, placeholder: p.placeholder || 'Search', 'aria-label': p.placeholder || 'Search' }),
    h('button', { type: 'button', className: 'as-fsearch-mic', 'aria-label': 'Dictate', onClick: p.onMic }, h(Icon, { name: 'mic', size: 24 })));
}
/* the composer: add menu, text, and mic that becomes send once there is text; lit edge while focused.
   `chip` (a workspace selector) and `onSettings` (a gear) switch it to the stacked layout: text on top, tools underneath. */
function Composer(p) {
  var _v = useState(''), v = _v[0], setV = _v[1];
  var val = p.value == null ? v : p.value;
  var stacked = !!(p.chip || p.onSettings || p.stacked || p.approval || p.model);
  function set(x) { if (p.value == null) setV(x); p.onChange && p.onChange(x); }
  function submit(e) { e.preventDefault(); if (!val.trim()) return; p.onSubmit && p.onSubmit(val); set(''); }
  var add = h('button', { type: 'button', className: 'as-icon-btn as-composer-add', 'aria-label': 'Add' }, h(Icon, { name: 'plus', size: 24 }));
  var addEl = p.addMenu ? h(Menu, { items: p.addMenu, glass: true, chips: true, width: 304, trigger: add, direction: 'up' }) : add;
  var input = h('input', { value: val, onChange: function (e) { set(e.target.value); }, placeholder: p.placeholder || 'Ask anything', 'aria-label': p.placeholder || 'Ask anything' });
  var end = val.trim() ? h('button', { type: 'submit', className: 'as-send', 'aria-label': 'Send' }, h(Icon, { name: 'arrow-up', size: 18 }))
    : h('button', { type: 'button', className: 'as-icon-btn as-composer-mic', 'aria-label': 'Dictate', onClick: p.onMic }, h(Icon, { name: 'mic', size: 22 }));
  var atts = p.attachments && p.attachments.length ? h('div', { className: cx('as-attach', p.attachmentSize === 'large' && 'is-large'), role: 'list', 'aria-label': 'Attachments' }, p.attachments.map(function (a) {
    return h('div', { className: 'as-attach-item', role: 'listitem', key: a.id }, a.src ? h('img', { src: a.src, alt: a.name || '' }) : h('span', { className: 'as-attach-file' }, h(Icon, { name: a.icon || 'file', size: 22 })),
      h('button', { type: 'button', className: 'as-attach-x', 'aria-label': 'Remove ' + (a.name || 'attachment'), onClick: function () { p.onRemoveAttachment && p.onRemoveAttachment(a); } }, h(Icon, { name: 'close', size: 12 })));
  })) : null;
  var hint = p.hint ? h('div', { className: 'as-composer-hint' }, p.hint) : null;
  if (!stacked && !atts) return h('form', { className: cx('as-composer as-composer-m', p.lit && 'is-lit', p.className), onSubmit: submit }, addEl, input, end);
  if (!stacked) stacked = true;
  return h('form', { className: cx('as-composer as-composer-m is-stacked', p.lit && 'is-lit', p.className), onSubmit: submit }, atts, input,
    h('div', { className: 'as-composer-bar' }, addEl,
      p.approval ? h('button', { type: 'button', className: 'as-composer-chip is-approval', onClick: p.approval.onClick, 'aria-haspopup': 'dialog' }, h(Icon, { name: p.approval.icon || 'shield-code', size: 22 }), h('span', null, p.approval.label)) : null,
      p.chip ? h('button', { type: 'button', className: 'as-composer-chip', onClick: p.chip.onClick, 'aria-haspopup': 'dialog' }, h('span', null, p.chip.label), h(Icon, { name: 'chevrons-updown', size: 18 })) : null,
      h('span', { className: 'as-drawer-grow' }),
      p.model ? h('button', { type: 'button', className: 'as-composer-chip is-model', onClick: p.model.onClick }, h('span', null, p.model.label), p.model.effort ? h('span', { className: 'as-effort' }, p.model.effort) : null) : null,
      p.onSettings ? h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': p.settingsLabel || 'Approvals', onClick: p.onSettings }, h(Icon, { name: 'gear', size: 22 })) : null, end), hint);
}
/* the flat phone drawer: top destinations, grouped lists, then New + search + settings */
function SideDrawer(p) {
  var ref = useRef(null);
  useEffect(function () {
    if (!p.open) return;
    function k(e) { if (e.key === 'Escape') p.onClose && p.onClose(); }
    document.addEventListener('keydown', k); var b = ref.current && ref.current.querySelector('button'); b && b.focus();
    return function () { document.removeEventListener('keydown', k); };
  }, [p.open]);
  return h('div', { className: cx('as-drawer', p.open && 'is-open', p.className) },
    h('div', { className: 'as-scrim', onClick: p.onClose, 'aria-hidden': 'true' }),
    h('div', { className: 'as-drawer-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu', 'aria-hidden': p.open ? undefined : 'true', ref: ref },
      h('nav', { className: 'as-drawer-top' }, (p.primary || []).map(function (it) {
        return h('button', { type: 'button', key: it.id, className: cx('as-drawer-main', it.id === p.value && 'is-active'), onClick: function () { p.onPick && p.onPick(it); } }, h(Icon, { name: it.icon, size: 26 }), it.label);
      })),
      h('div', { className: 'as-drawer-scroll' }, (p.sections || []).map(function (s) {
        return h('section', { key: s.label, className: 'as-drawer-sec' }, h('h2', { className: 'as-drawer-h' }, s.label),
          s.items.map(function (it) {
            return h('button', { type: 'button', key: it.id, className: 'as-drawer-item', onClick: function () { p.onPick && p.onPick(it); } },
              it.icon ? h(Icon, { name: it.icon, size: 20 }) : null, h('span', { className: 'as-drawer-label' }, it.label), it.dot ? h('span', { className: 'as-gbtn-dot is-inline', 'aria-label': 'New' }) : null);
          }));
      })),
      h('footer', { className: 'as-drawer-foot' },
        h(Button, { variant: 'primary', size: 'lg', icon: 'edit', onClick: p.onNew }, p.newLabel || 'New'),
        h('span', { className: 'as-drawer-grow' }),
        h(GlassButton, { icon: 'search', label: 'Search', onClick: p.onSearch, iconSize: 22 }),
        h(GlassButton, { icon: 'settings', label: 'Settings', onClick: p.onSettings, iconSize: 22 }))));
}
/* a device-sized frame (iPhone 13 Pro, 390 x 844) to lay screens out against */
function PhoneFrame(p) {
  return h('div', { className: cx('as-phone', p.className), style: p.style, 'data-label': p.label },
    p.statusBar === false ? null : h('div', { className: 'as-phone-status', 'aria-hidden': 'true' }, h('span', null, p.time || '9:41'), h('span', { className: 'as-phone-status-r' }, h('i'), h('i'), h('i'), h('b'))),
    h('div', { className: 'as-phone-screen' }, p.children));
}

/* ---------- Sheet (slide-up, phone) and ChoiceList (icon, title, description, check) ---------- */
function Sheet(p) {
  var ref = useRef(null);
  useEffect(function () {
    if (!p.open) return;
    function k(e) { if (e.key === 'Escape') p.onClose && p.onClose(); }
    document.addEventListener('keydown', k);
    ref.current && ref.current.focus({ preventScroll: true });
    return function () { document.removeEventListener('keydown', k); };
  }, [p.open]);
  var head = (p.leading || p.trailing)
    ? h('header', { className: 'as-sheet-bar' }, h('div', { className: 'as-sheet-lead' }, p.leading), p.title ? h('h2', { className: 'as-sheet-title is-bar' }, p.title) : h('span'), h('div', { className: 'as-sheet-trail' }, p.trailing))
    : (p.title ? h('div', { className: 'as-sheet-headline' }, h('h2', { className: 'as-sheet-title' }, p.title), p.link ? h('button', { type: 'button', className: 'as-link', onClick: p.link.onClick }, p.link.label) : null) : null);
  return h('div', { className: cx('as-sheet', p.open && 'is-open', p.full && 'is-full', p.className) },
    h('div', { className: 'as-sheet-scrim', onClick: p.onClose, 'aria-hidden': 'true' }),
    h('div', { className: 'as-sheet-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': p['aria-label'] || p.title, 'aria-hidden': p.open ? undefined : 'true', tabIndex: -1, ref: ref },
      h('button', { type: 'button', className: 'as-sheet-grab', 'aria-label': 'Close', onClick: p.onClose, tabIndex: -1 }, h('span')),
      head, h('div', { className: 'as-sheet-body' }, p.description ? h('p', { className: 'as-sheet-desc' }, p.description) : null, p.children)));
}
function ChoiceList(p) {
  return h('div', { className: cx('as-choice', p.className), role: 'radiogroup', 'aria-label': p.label },
    (p.options || []).map(function (o) {
      var on = o.id === p.value;
      return h('button', { type: 'button', key: o.id, role: 'radio', 'aria-checked': on ? 'true' : 'false', className: cx('as-choice-row', o.tone && 'is-' + o.tone, on && 'is-on'), onClick: function () { p.onChange && p.onChange(o.id, o); } },
        o.icon ? h(Icon, { name: o.icon, size: 28, className: 'as-choice-icon' }) : null,
        h('span', { className: 'as-choice-text' }, h('span', { className: 'as-choice-title' }, o.title), o.description ? h('span', { className: 'as-choice-desc' }, o.description) : null),
        on ? h(Icon, { name: 'check', size: 24, className: 'as-choice-check' }) : null);
    }));
}
/* the real approval choices; the sheet's one-line note is APPROVAL_NOTE */
var APPROVAL_NOTE = 'Existing tool authorization and confirmation requirements remain enforced.';
var APPROVAL_OPTIONS = [
  { id: 'ask', title: 'Ask for approval', description: 'Confirm actions that require permission.', icon: 'hand' },
  { id: 'auto', title: 'Approve for me', description: 'Save the account default for allowlisted actions. Required confirmations remain enforced.', icon: 'shield-code' },
  { id: 'full', title: 'Full access', description: 'Run actions without asking for approval.', icon: 'shield-alert', tone: 'warning' },
  { id: 'custom', title: 'Custom', description: 'Use configured agent policies.', icon: 'sliders' }
];
var ADD_OPTIONS = [{ label: 'Camera', icon: 'camera' }, { label: 'Photos', icon: 'image' }, { label: 'Files', icon: 'attach' }, { label: 'Plugins', icon: 'plugin' }, { label: 'Plan mode', icon: 'plan' }, { label: 'Pursue goal', icon: 'goal' }];

/* ---------- Home surface: site status, resume, quick access, templates, categories, wide composer, co-worker panel ---------- */
function SiteStatus(p) {
  var thumb = p.thumb ? h('img', { src: p.thumb, alt: '', draggable: false }) : h('div', { className: 'as-site-skel', 'aria-hidden': 'true' }, h('i'), h('b'), h('b'), h('b'));
  return h('section', { className: cx('as-hx as-site', p.className), 'aria-label': 'Your website' },
    h('div', { className: 'as-site-thumb' }, h('div', { className: 'as-site-chrome', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), thumb),
    h('div', { className: 'as-site-info' },
      h('span', { className: 'as-site-status' }, h('i', { 'aria-hidden': 'true' }), p.status || 'Live'),
      h('strong', { className: 'as-site-name' }, p.name),
      h('a', { className: 'as-site-url', href: p.href || '#', onClick: function (e) { if (!p.href) e.preventDefault(); } }, p.url, h(Icon, { name: 'arrow-up-right', size: 14 })),
      h('div', { className: 'as-site-actions' }, (p.actions || []).map(function (a, i) { return h(Button, { key: i, size: 'sm', variant: a.variant, icon: a.icon, onClick: a.onClick }, a.label); }))));
}
function QuickAccess(p) {
  return h('section', { className: cx('as-hx as-quick', p.className), 'aria-label': p.title || 'Quick access' },
    p.title ? h('h2', { className: 'as-hx-h' }, p.title) : null,
    h('div', { className: 'as-quick-grid' }, (p.items || []).map(function (it) {
      return h('button', { type: 'button', key: it.id, className: 'as-quick-card', style: { '--tone': toneVar(it.tone) }, onClick: function () { p.onOpen && p.onOpen(it); } },
        h('span', { className: 'as-quick-top' }, h('span', { className: 'as-quick-chip', 'aria-hidden': 'true' }, h(Icon, { name: it.icon, size: 20 })), h(Icon, { name: 'arrow-up-right', size: 16, className: 'as-quick-go' })),
        h('span', { className: 'as-quick-title' }, it.title), h('span', { className: 'as-quick-desc' }, it.description));
    })));
}
function ResumeList(p) {
  return h('section', { className: cx('as-hx as-resume', p.className), 'aria-label': p.title || 'Continue where you left off' },
    h('h2', { className: 'as-hx-h' }, p.title || 'Continue where you left off'),
    h('div', { className: 'as-resume-grid' }, (p.items || []).map(function (it) {
      return h('button', { type: 'button', key: it.id, className: 'as-resume-card', style: { '--tone': toneVar(it.tone) }, onClick: function () { p.onOpen && p.onOpen(it); } },
        h('span', { className: 'as-quick-chip', 'aria-hidden': 'true' }, h(Icon, { name: it.icon, size: 18 })),
        h('span', { className: 'as-resume-text' }, h('span', { className: 'as-resume-title' }, it.title), h('span', { className: 'as-resume-meta' }, it.meta)),
        h(Icon, { name: 'chevron-right', size: 16, className: 'as-quick-go' }));
    })));
}
function TemplateRail(p) {
  var ref = useRef(null);
  var _s = useState({ prev: false, next: true }), st = _s[0], setSt = _s[1];
  function measure() { var el = ref.current; if (!el) return; setSt({ prev: el.scrollLeft > 4, next: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 }); }
  useEffect(function () { measure(); window.addEventListener('resize', measure); return function () { window.removeEventListener('resize', measure); }; }, []);
  function go(dir) { var el = ref.current; if (el) el.scrollBy({ left: dir * (el.clientWidth - 80), behavior: 'smooth' }); }
  return h('section', { className: cx('as-hx as-trail', p.className), 'aria-label': p.title || 'Templates' },
    h('div', { className: 'as-trail-head' },
      h('div', null, h('h2', { className: 'as-hx-h' }, p.title || 'Templates'), p.subtitle ? h('p', { className: 'as-hx-sub' }, p.subtitle) : null),
      h('div', { className: 'as-trail-arrows' },
        h('button', { type: 'button', className: 'as-trail-btn', 'aria-label': 'Previous', disabled: !st.prev, onClick: function () { go(-1); } }, h(Icon, { name: 'chevron-left', size: 18 })),
        h('button', { type: 'button', className: 'as-trail-btn', 'aria-label': 'Next', disabled: !st.next, onClick: function () { go(1); } }, h(Icon, { name: 'chevron-right', size: 18 })))),
    h('div', { className: 'as-trail-track', ref: ref, onScroll: measure, tabIndex: 0, 'aria-label': (p.title || 'Templates') + ' list' }, (p.items || []).map(function (it) {
      return h('article', { key: it.id, className: 'as-tcard', style: { '--tone': toneVar(it.tone) } },
        h('div', { className: 'as-tcard-pv' }, it.preview ? h('img', { src: it.preview, alt: '', draggable: false }) : h('span', { className: 'as-tcard-chip', 'aria-hidden': 'true' }, h(Icon, { name: it.icon, size: 26 }))),
        h('div', { className: 'as-tcard-body' }, h('span', { className: 'as-tcard-cat' }, it.category), h('strong', { className: 'as-tcard-title' }, it.title), h('span', { className: 'as-tcard-desc' }, it.description),
          h(Button, { size: 'sm', onClick: function () { p.onCreate && p.onCreate(it); } }, p.actionLabel || 'Create')));
    })));
}
function CategoryRow(p) {
  return h('section', { className: cx('as-hx as-cats', p.className), 'aria-label': p.title || 'Explore products' },
    h('div', { className: 'as-trail-head' }, h('div', null, h('h2', { className: 'as-hx-h' }, p.title || 'Explore products'), p.subtitle ? h('p', { className: 'as-hx-sub' }, p.subtitle) : null),
      p.link ? h('button', { type: 'button', className: 'as-link', onClick: p.link.onClick }, p.link.label, ' ', h(Icon, { name: 'arrow-up-right', size: 14 })) : null),
    h('div', { className: 'as-cats-grid' }, (p.items || []).map(function (it, i) {
      return h('button', { type: 'button', key: it.id, className: 'as-cat', onClick: function () { p.onOpen && p.onOpen(it); } },
        h('span', { className: 'as-cat-n' }, ('0' + (i + 1)).slice(-2)), h('span', { className: 'as-cat-t' }, it.title), h('span', { className: 'as-cat-d' }, it.description));
    })));
}
/* the wide desktop composer: optional label, text, then agent, link, add menu, model and send. */
function HomeComposer(p) {
  var _v = useState(''), v = _v[0], setV = _v[1];
  var val = p.value == null ? v : p.value;
  function set(x) { if (p.value == null) setV(x); p.onChange && p.onChange(x); }
  function submit(e) { e.preventDefault(); if (!val.trim()) return; p.onSubmit && p.onSubmit(val); set(''); }
  var add = h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Add' }, h(Icon, { name: 'plus', size: 20 }));
  return h('form', { className: cx('as-hx as-hcomposer', p.compact && 'is-compact', p.className), onSubmit: submit },
    p.label ? h('span', { className: 'as-hcomposer-label' }, p.label) : null,
    h('input', { value: val, onChange: function (e) { set(e.target.value); }, placeholder: p.placeholder || 'Ask anything', 'aria-label': p.placeholder || 'Ask anything' }),
    h('div', { className: 'as-hcomposer-bar' },
      p.addMenu ? h(Menu, { items: p.addMenu, glass: true, chips: true, width: 304, trigger: add, direction: 'up' }) : add,
      p.agent ? h('span', { className: 'as-hcomposer-agent' }, h(Mark, { size: 14 }), p.agent) : null,
      h('span', { className: 'as-drawer-grow' }),
      p.link ? h('button', { type: 'button', className: 'as-hcomposer-link', onClick: p.link.onClick }, p.link.label) : null,
      p.model ? h('button', { type: 'button', className: 'as-hcomposer-model', onClick: p.model.onClick }, h('span', null, p.model.label), p.model.effort ? h('span', { className: 'as-effort' }, p.model.effort) : null, h(Icon, { name: 'chevron-down', size: 14 })) : null,
      val.trim() ? h('button', { type: 'submit', className: 'as-send', 'aria-label': 'Send' }, h(Icon, { name: 'arrow-up', size: 18 }))
        : h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Dictate', onClick: p.onMic }, h(Icon, { name: 'mic', size: 20 }))));
}
/* the co-worker panel: the active pet / agent. Empty state is the companion, a prompt and starters; a thread replaces it. */
function CoworkerPanel(p) {
  var c = p.companion || COMPANIONS[p.id] || COMPANIONS.geaux;
  var state = p.state || 'idle';
  return h('aside', { className: cx('as-hx as-cw', p.className), 'aria-label': 'Co-worker' },
    h('header', { className: 'as-cw-head' },
      h('span', { className: 'as-cw-who' }, h('i', { className: 'as-cw-dot is-' + state, 'aria-hidden': 'true' }), h('strong', null, c.name), h('span', null, STATE_LABEL[state] || '')),
      h('span', { className: 'as-cw-tools' }, h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Co-worker options' }, h(Icon, { name: 'more', size: 18 })), h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Close co-worker', onClick: p.onClose }, h(Icon, { name: 'close', size: 18 })))),
    h('div', { className: 'as-cw-body' }, p.children || [
      h(CompanionSlot, { key: 's', companion: c, state: state, showName: false }),
      h('h2', { key: 't', className: 'as-cw-title' }, p.title || 'What should we work on?'),
      h('div', { key: 'c', className: 'as-cw-chips' }, (p.suggestions || []).map(function (s) { return h('button', { type: 'button', key: s, className: 'as-cw-chip', onClick: function () { p.onSuggest && p.onSuggest(s); } }, s); }))]),
    h(HomeComposer, { compact: true, placeholder: p.placeholder || 'Ask AgentSam', model: p.model, addMenu: p.addMenu, onSubmit: p.onSubmit }));
}
/* trusted actions row and session approvals, shown under the approval choices */
function ApprovalExtras(p) {
  return h('div', { className: 'as-approval-extra' },
    h('button', { type: 'button', className: 'as-choice-row', onClick: p.onTrusted },
      h(Icon, { name: 'shield-code', size: 28, className: 'as-choice-icon' }),
      h('span', { className: 'as-choice-text' }, h('span', { className: 'as-choice-title' }, p.trustedTitle || 'Trusted actions'), h('span', { className: 'as-choice-desc' }, p.trustedDescription || 'Manage eligible low-risk read-only actions.')),
      h(Icon, { name: 'chevron-right', size: 22, className: 'as-choice-check' })),
    h('div', { className: 'as-session' },
      h('span', { className: 'as-session-text' }, h('strong', null, 'Session approvals'), h('span', null, p.sessionNote || 'No pending approvals for this session.')),
      h('button', { type: 'button', className: 'as-icon-btn as-session-refresh', 'aria-label': 'Refresh session approvals', onClick: p.onRefresh }, h(Icon, { name: 'refresh', size: 20 }))));
}


/* ---------- @ mention list: plugin tiles with a right-hand type tag ---------- */
var PLUGINS = [
  { id: 'design-system', name: 'Design System', tag: 'Plugin', src: '/brand/agentsam-plugins/design-system.svg' },
  { id: 'design-in-code', name: 'Design in Code', tag: 'Plugin', src: '/brand/agentsam-plugins/design-in-code.svg' },
  { id: 'browser-tabs', name: 'Browser Tabs', tag: 'Plugin', src: '/brand/agentsam-plugins/agentsam-browser-tabs-512.png' },
  { id: 'sketch', name: 'Sketch', tag: 'Plugin', src: '/brand/agentsam-plugins/agentsam-sketch-512.png' },
  { id: 'create-image', name: 'Create Image', tag: 'Plugin', src: '/brand/agentsam-plugins/agentsam-create-image-512.png' },
  { id: 'deep-research', name: 'Deep Research', tag: 'Plugin', src: '/brand/agentsam-plugins/agentsam-deep-research-512.png' }
];
function MentionList(p) {
  var items = p.items || PLUGINS;
  var _a = useState(p.activeIndex || 0), act = _a[0], setAct = _a[1];
  function key(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAct((act + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAct((act - 1 + items.length) % items.length); }
    else if (e.key === 'Enter' && items[act] && p.onSelect) { e.preventDefault(); p.onSelect(items[act]); }
  }
  return React.createElement('div', { className: 'as-mention', role: 'listbox', 'aria-label': p.label || 'Mention a plugin', tabIndex: 0, onKeyDown: key },
    items.map(function (it, i) {
      return React.createElement('button', { key: it.id, type: 'button', role: 'option', 'aria-selected': i === act ? 'true' : 'false',
        className: 'as-mention-row' + (i === act ? ' is-active' : ''), onMouseEnter: function () { setAct(i); }, onClick: function () { p.onSelect && p.onSelect(it); } },
        React.createElement('img', { className: 'as-mention-icon', src: p.base ? p.base + it.src : it.src, alt: '', width: 32, height: 32 }),
        React.createElement('span', { className: 'as-mention-name' }, it.name),
        React.createElement('span', { className: 'as-mention-tag' }, it.tag || 'Plugin'));
    }));
}


/* ---------- details panel: Progress, Outputs and Used in this session, one open at a time ---------- */
function OutputsPanel(p) {
  var _o = useState(p.open || 'outputs'), open = _o[0], setOpen = _o[1];
  function head(id, label, count) {
    var on = open === id;
    return h('button', { type: 'button', className: cx('as-details-head', on && 'is-open'), 'aria-expanded': on ? 'true' : 'false', onClick: function () { setOpen(on ? '' : id); } },
      h('span', null, label), count ? h('span', { className: 'as-details-count' }, count) : null, h(Icon, { name: on ? 'chevron-down' : 'chevron-right', size: 16 }));
  }
  var progress = p.progress || [], outputs = p.outputs || [], used = p.used || [];
  return h('div', { className: cx('as-details', p.className), role: 'group', 'aria-label': 'Thread details' },
    h('section', null, head('progress', 'Progress'),
      open === 'progress' ? h('ol', { className: 'as-steps' }, progress.map(function (s) {
        return h('li', { key: s.id, className: cx('as-step', s.done && 'is-done') }, h('span', { className: 'as-step-dot' }, s.done ? h(Icon, { name: 'check', size: 12 }) : null), h('span', null, s.label));
      })) : null),
    h('section', null, head('outputs', 'Outputs', outputs.length ? String(outputs.length) : ''),
      open === 'outputs' ? h('div', { className: 'as-outs' }, outputs.map(function (o) {
        if (o.thumb) return h('button', { type: 'button', key: o.id, className: 'as-out-card', onClick: function () { p.onOpenOutput && p.onOpenOutput(o); } },
          h('span', { className: 'as-out-thumb' }, h('img', { src: o.thumb, alt: '' })), h('span', { className: 'as-out-name' }, o.title), h('span', { className: 'as-out-kind' }, o.kind || 'Artifact'));
        return h('button', { type: 'button', key: o.id, className: 'as-out-row', onClick: function () { p.onOpenOutput && p.onOpenOutput(o); } },
          h(Icon, { name: o.icon || 'file', size: 18 }), h('span', { className: 'as-out-name' }, o.title), h('span', { className: 'as-out-kind' }, o.kind || 'File'));
      })) : null),
    h('section', null, head('used', 'Used in this session'),
      open === 'used' ? h('div', { className: 'as-used' }, used.map(function (u) {
        return h('div', { key: u.id, className: 'as-used-row' }, h(Icon, { name: u.icon || 'file', size: 18 }), h('span', { className: 'as-used-label' }, u.label), h('span', { className: 'as-used-value' }, u.value));
      })) : null));
}
/* ---------- flexfit split: chat on one side, the output docked beside it; the output becomes a sheet when the container is narrow ---------- */
function ArtifactSplit(p) {
  var _d = useState(false), details = _d[0], setDetails = _d[1];
  var _p = useState(p.paneOpen !== false), pane = _p[0], setPane = _p[1];
  return h('div', { className: cx('as-split', p.className) },
    h('div', { className: 'as-split-chat' },
      h('header', { className: 'as-split-bar' },
        h('button', { type: 'button', className: 'as-split-title' }, h('span', null, p.title || 'New thread'), h(Icon, { name: 'chevron-down', size: 16 })),
        h('span', { className: 'as-drawer-grow' }),
        p.details ? h('button', { type: 'button', className: cx('as-icon-btn', details && 'is-on'), 'aria-label': 'Progress, outputs and context', 'aria-expanded': details ? 'true' : 'false', onClick: function () { setDetails(!details); } }, h(Icon, { name: 'tasks', size: 20 })) : null,
        !pane ? h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Show output', onClick: function () { setPane(true); } }, h(Icon, { name: 'layout', size: 20 })) : null,
        details && p.details ? h('div', { className: 'as-split-details' }, p.details) : null),
      h('div', { className: 'as-split-scroll' }, h('div', { className: 'as-split-col' }, p.chat)),
      h('div', { className: 'as-split-composer' }, h('div', { className: 'as-split-col' }, p.composer))),
    pane ? h('aside', { className: 'as-split-pane', 'aria-label': p.paneLabel || 'Output' },
      h('header', { className: 'as-pane-bar' },
        h('button', { type: 'button', className: 'as-split-title' }, p.paneIcon ? h(Icon, { name: p.paneIcon, size: 18 }) : null, h('span', null, p.paneTitle || 'Output'), h(Icon, { name: 'chevron-down', size: 16 })),
        h('span', { className: 'as-drawer-grow' }),
        h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Share' }, h(Icon, { name: 'upload', size: 18 })),
        h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'New' }, h(Icon, { name: 'plus', size: 18 })),
        h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Expand' }, h(Icon, { name: 'arrow-up-right', size: 18 })),
        h('button', { type: 'button', className: 'as-icon-btn', 'aria-label': 'Close output', onClick: function () { setPane(false); p.onClosePane && p.onClosePane(); } }, h(Icon, { name: 'layout', size: 18 }))),
      h('div', { className: 'as-pane-body' }, p.pane),
      h('div', { className: 'as-pane-ask' }, h('button', { type: 'button', className: 'as-ask-pill' }, h(Icon, { name: 'edit', size: 16 }), h('span', null, p.askLabel || 'Ask AgentSam')))) : null);
}

export { OutputsPanel, ArtifactSplit, MentionList, PLUGINS, Sheet, ChoiceList, APPROVAL_OPTIONS, APPROVAL_NOTE, ApprovalExtras, SiteStatus, QuickAccess, ResumeList, TemplateRail, CategoryRow, HomeComposer, CoworkerPanel, ADD_OPTIONS, Button, GlassButton, GlassPill, TopBar, Dock, DestinationGrid, PillTabs, FileGrid, ListRow, FloatingSearch, Composer, SideDrawer, PhoneFrame, DESTINATIONS, DOCK_ITEMS, NavRail, MobileNav, Menu, Dialog, Select, Switch, SettingsCard, SettingRow, Companion, CompanionSlot, COMPANIONS, COMPANION_STATES, ScrollList, Icons, Icon, Mark, RouteMenu, ROUTES, ICON_NAMES, configureKit };

