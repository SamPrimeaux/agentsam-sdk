import brand from './primetech-brand.json';

export type PrimeColorway = keyof typeof brand.colorways;
export type PrimeEntryPoint = keyof typeof brand.entryPoints;
export type PrimeFacet = (typeof brand.facets)[number];

export const PRIMETECH = brand;
export const PRIME_COLORWAYS = Object.keys(brand.colorways) as PrimeColorway[];

/** The colorway that identifies one entry point (app, gallery, or an artifact surface). */
export function colorwayFor(entry: string | undefined | null): PrimeColorway {
  const map = brand.entryPoints as Record<string, PrimeColorway>;
  return (entry && map[entry]) || map.app;
}

/** Relative URL of the generated static icon, resolved against the app's own base. */
export function primeIconUrl(entry: string | undefined | null, kind: 'symbol' | 'tile' = 'tile', base = './'): string {
  return base + 'brand/primetech/icons/p-prime-' + colorwayFor(entry).replace(/^prime-/, '') + (kind === 'tile' ? '-tile' : '') + '.svg';
}
