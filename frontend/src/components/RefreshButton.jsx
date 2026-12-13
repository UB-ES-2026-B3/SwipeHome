export function RefreshButton({ label = 'Actualizar', onClick, disabled = false, className = '' }) {
  return (
    <button
      type="button"
      className={`refresh-button btn btn--ghost${className ? ` ${className}` : ''}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 11a8 8 0 1 0-2.34 5.66" />
        <path d="M20 4v7h-7" transform="rotate(2 20 11)" />
      </svg>
    </button>
  )
}
