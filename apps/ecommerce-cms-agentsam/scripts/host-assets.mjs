/** Host-owned legacy assets injected only after Ecommerce's SPA bundle is built. */
export const HOST_ADMIN_STYLES = [
  '<link rel="stylesheet" href="/admin/css/admin.css" />',
  '<link rel="stylesheet" href="/admin/css/console.css" />',
].join('\n');

export const HOST_ADMIN_SCRIPTS = [
  '<script src="/admin/js/shell.js"></script>',
  '<script src="/admin/js/inspector.js"></script>',
].join('\n');

export function renderHostAdminAssets(html) {
  const stylesMarker = '<!-- AGENTSAM_HOST_ADMIN_STYLES -->';
  const scriptsMarker = '<!-- AGENTSAM_HOST_ADMIN_SCRIPTS -->';
  if (!html.includes(stylesMarker) || !html.includes(scriptsMarker)) {
    throw new Error('Ecommerce SPA index is missing host-admin asset placeholders');
  }
  return html
    .replace(stylesMarker, HOST_ADMIN_STYLES)
    .replace(scriptsMarker, HOST_ADMIN_SCRIPTS);
}
