import { PRIMETECH, colorwayFor, type PrimeColorway } from './primetech-brand';

type Props = {
  /** Entry point (design, slides, document, ...) that picks the colorway. */
  entry?: string;
  /** Explicit colorway; wins over `entry`. */
  colorway?: PrimeColorway;
  size?: number;
  /** Draw the rounded app tile behind the mark. */
  tile?: boolean;
  title?: string;
  className?: string;
};

/** The PrimeTech "P": one master geometry, five facets, eight controlled colorways. */
export function PrimeMark({ entry, colorway, size = 20, tile = false, title, className }: Props) {
  const key = colorway || colorwayFor(entry);
  const way = PRIMETECH.colorways[key] as Record<string, string>;
  const [w, h] = PRIMETECH.viewBox;
  const t = PRIMETECH.tile;
  const facets = PRIMETECH.facets.map((facet) => <path key={facet} d={(PRIMETECH.geometry as Record<string, string>)[facet]} fill={way[facet]} />);
  const label = title || PRIMETECH.name;
  if (tile) {
    return (
      <svg className={className} width={size} height={size} viewBox={'0 0 ' + t.size + ' ' + t.size} role="img" aria-label={label}>
        <rect width={t.size} height={t.size} rx={t.radius} fill={way.tile} />
        <g transform={'translate(' + t.translate[0] + ' ' + t.translate[1] + ') scale(' + t.scale + ')'}>{facets}</g>
      </svg>
    );
  }
  return (
    <svg className={className} width={Math.round(size * (w / h))} height={size} viewBox={'0 0 ' + w + ' ' + h} role="img" aria-label={label}>{facets}</svg>
  );
}
