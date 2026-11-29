/** Narrow CORS bridge for authenticated installs initiated by the public App Store. */
export const APP_STORE_INSTALL_ORIGIN = 'https://apps.inneranimalmedia.com';

export function isAllowedMarketplaceInstallOrigin(origin, requestOrigin) {
  return !origin || origin === requestOrigin || origin === APP_STORE_INSTALL_ORIGIN;
}

export function marketplaceInstallCorsHeaders(origin) {
  if (origin !== APP_STORE_INSTALL_ORIGIN) return {};
  return {
    'access-control-allow-origin': APP_STORE_INSTALL_ORIGIN,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'accept, content-type',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}
