import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { clsx } from 'clsx';
import { Slot } from './slot';

/*
 * Buttons (Apple style):
 *   primary      pill, --brand fill (black in light, white in dark). One per screen at most.
 *   secondary    pill, subtle fill (--fill), --ink text.
 *   ghost        text only, --ink, subtle hover (toolbars, icon buttons).
 *   plain        text only, --ink, subtle hover, pill shape (inline text buttons: "Edit", "Change").
 *   danger       text in --rec, hover tint (destructive action that is not the final confirm).
 *   destructive  pill filled with --rec: the final confirm in a destructive dialog.
 *   link         inline text link in --ink, underline on hover.
 * Heights: sm 28px, md 32px, lg 44px (lg only for onboarding and empty-state calls to action).
 */
export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'plain'
  | 'danger'
  | 'destructive'
  | 'link'
  // Older names, kept so existing screens compile:
  | 'default' // = primary
  | 'outline'; // = secondary

export type ButtonSize =
  | 'sm'
  | 'md'
  | 'lg'
  | 'icon'
  | 'icon-sm'
  | 'icon-lg'
  // Older name:
  | 'default'; // = md

const PILL = 'rounded-full';
const SOFT = 'rounded-control';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: `${PILL} bg-brand text-on-brand hover:bg-brand-2`,
  default: `${PILL} bg-brand text-on-brand hover:bg-brand-2`,
  // bg-fill looks like --subtle on the page and stays visible on --subtle rows and dark --raised.
  secondary: `${PILL} bg-fill text-ink hover:bg-fill-strong`,
  outline: `${PILL} bg-fill text-ink hover:bg-fill-strong`,
  ghost: `${SOFT} bg-transparent text-ink hover:bg-fill`,
  plain: `${PILL} bg-transparent text-ink hover:bg-fill`,
  danger: `${PILL} bg-transparent text-rec hover:bg-rec/10`,
  destructive: `${PILL} bg-[rgb(var(--rec-text))] text-on-rec hover:opacity-90`,
  link: 'rounded-sm bg-transparent text-ink underline-offset-4 hover:underline !h-auto !px-0',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-7 px-3 text-footnote gap-1.5 [&_svg]:size-3.5',
  md: 'h-8 px-4 text-body gap-1.5 [&_svg]:size-4',
  default: 'h-8 px-4 text-body gap-1.5 [&_svg]:size-4',
  lg: 'h-11 px-6 text-[15px] leading-5 gap-2 [&_svg]:size-[18px]',
  icon: 'size-8 p-0 [&_svg]:size-4',
  'icon-sm': 'size-7 p-0 [&_svg]:size-3.5',
  'icon-lg': 'size-11 p-0 [&_svg]:size-5',
};

const BASE =
  'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium ' +
  'transition-colors duration-150 ease-out active:opacity-80 ' +
  'disabled:pointer-events-none disabled:opacity-40 [&_svg]:shrink-0 [&_svg]:pointer-events-none';

/**
 * Inline text action inside a sentence or a quiet meta line ("Open Settings", "Change", "Try
 * again"): --ink, medium weight, underline on hover. The one style for these across screens.
 */
export const textLinkClasses =
  'rounded-sm font-medium text-ink underline-offset-4 transition-colors duration-150 ease-out hover:underline ' +
  'disabled:pointer-events-none disabled:opacity-40';

/** Class string for a button look (also usable on links). */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}): string {
  return clsx(BASE, VARIANTS[variant] ?? VARIANTS.primary, SIZES[size] ?? SIZES.md, className);
}

/** @deprecated Older name for buttonClasses. */
export const buttonVariants = buttonClasses;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Render the single child element with the button styling instead of a <button>. */
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', asChild = false, className, ...props },
  ref,
) {
  const classes = buttonClasses({ variant, size, className });
  if (asChild) return <Slot ref={ref} className={classes} {...props} />;
  return <button ref={ref} data-variant={variant} className={classes} {...props} />;
});

export default Button;
