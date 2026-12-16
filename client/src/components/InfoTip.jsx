/**
 * InfoTip — a small "?" badge that reveals a help popover on hover or keyboard
 * focus. Use it to explain *how to use* something (what a tab is for, where a
 * pasted value comes from) rather than to restate a label.
 *
 *   <InfoTip title="How to get the JSON">Run <Code>/organic-add --json</Code> …</InfoTip>
 *
 * Props:
 *   title   optional bold heading inside the popover
 *   align   'left' (default) | 'right' — which edge of the badge the popover
 *           lines up with; use 'right' near the right edge of the screen
 *   width   Tailwind width class for the popover (default 'w-80')
 *   label   accessible name for the badge (defaults to title or 'More info')
 *   className  extra classes for the wrapper (spacing)
 *
 * Children are plain JSX. Use <Code> for commands and <TipP> for extra
 * paragraphs so styling stays consistent across the app.
 */
export function Code({ children }) {
  return <code className="text-orange-300">{children}</code>;
}

export function TipP({ children }) {
  return <span className="block mt-1.5">{children}</span>;
}

export default function InfoTip({ title, children, align = 'left', width = 'w-80', label, className = 'ml-1.5' }) {
  return (
    <span className={`relative inline-block align-middle group ${className}`}>
      <button
        type="button"
        aria-label={label || title || 'More info'}
        className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-neutral-400 text-neutral-500 text-[10px] font-semibold leading-none hover:text-neutral-800 hover:border-neutral-600 focus:outline-none focus:ring-2 focus:ring-neutral-400"
      >
        ?
      </button>
      <span
        role="tooltip"
        className={`invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 transition-opacity absolute ${align === 'right' ? 'right-0' : 'left-0'} top-6 z-30 ${width} rounded-md bg-neutral-900 text-white text-xs font-normal normal-case tracking-normal text-left leading-snug p-3 shadow-lg`}
      >
        {title && <strong className="block mb-1">{title}</strong>}
        {children}
      </span>
    </span>
  );
}
