import { useId, type SVGProps } from 'react';

export interface MarkProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  /** Width and height in px (the mark is square). Default 24. */
  size?: number | string;
  /** Accessible name. Without it the mark is decorative (aria-hidden). */
  title?: string;
}

/**
 * The Swaraloka mark, inlined from docs/brand/swaraloka-mark.svg, in one colour: every stroke
 * uses currentColor, so it renders black on white and white on black (set the colour with a
 * text-* class; it inherits --ink by default). The mask id is unique per instance so several
 * marks can share a page.
 */
export function Mark({ size = 24, title, className, ...rest }: MarkProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const cutId = `sw-${uid}-cut`;
  const a11y = title
    ? { role: 'img' as const, 'aria-label': title }
    : { 'aria-hidden': true as const, focusable: 'false' as const };

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="752 210 496 496"
      width={size}
      height={size}
      className={className}
      {...a11y}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <mask id={cutId} maskUnits="userSpaceOnUse" x="752" y="210" width="496" height="496">
          <rect x="752" y="210" width="496" height="496" fill="#fff" />
          <path
            d="M772.1 450C774 496 828 550 880 545C940 540 960 500 1000 458C1040 416 1060 376 1120 371C1172 366 1226 420 1227.9 466"
            fill="none"
            stroke="#000"
            strokeWidth="52"
            strokeLinecap="round"
          />
        </mask>
      </defs>
      <g mask={`url(#${cutId})`} stroke="currentColor" strokeWidth="23" strokeLinecap="round" fill="none">
        <path d="M818 446V459M864 416V478M909 374V496M955 334V585M1000 292V624M1045 331V582M1091 420V542M1136 438V500M1182 458V470" />
      </g>
      <g fill="none" stroke="currentColor" strokeWidth="24" strokeLinecap="round">
        <path d="M1212.9 376.3A228 228 0 0 0 772.1 450" />
        <path d="M1227.9 466A228 228 0 0 1 787.1 539.7" />
        <path d="M772.1 450C774 496 828 550 880 545C940 540 960 500 1000 458C1040 416 1060 376 1120 371C1172 366 1226 420 1227.9 466" />
      </g>
    </svg>
  );
}

export default Mark;
