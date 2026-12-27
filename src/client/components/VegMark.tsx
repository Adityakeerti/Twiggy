import type { VegType } from '../../shared/types';

/**
 * Authentic Indian FSSAI-style dietary marker:
 * Green square+dot (veg), amber square+dot (egg), chili-red square+triangle (nonveg).
 */
export function VegMark({
  type,
  jain = false,
  size = 13,
}: {
  type: VegType;
  jain?: boolean;
  size?: number;
}) {
  const color = type === 'veg' ? '#15803D' : type === 'egg' ? '#B45309' : '#B91C1C';
  const label = jain ? 'Jain vegetarian' : type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';

  return (
    <span
      title={label}
      aria-label={label}
      className="inline-flex items-center justify-center rounded-[3px] shrink-0"
      style={{
        width: size,
        height: size,
        border: `1.5px solid ${color}`,
      }}
    >
      {type === 'nonveg' ? (
        <span
          style={{
            width: 0,
            height: 0,
            borderLeft: `${size * 0.26}px solid transparent`,
            borderRight: `${size * 0.26}px solid transparent`,
            borderBottom: `${size * 0.44}px solid ${color}`,
          }}
        />
      ) : (
        <span
          className="rounded-full"
          style={{
            width: size * 0.44,
            height: size * 0.44,
            backgroundColor: color,
          }}
        />
      )}
    </span>
  );
}
