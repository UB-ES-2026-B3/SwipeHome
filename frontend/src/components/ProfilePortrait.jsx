export function ProfilePortrait({ src, name, className = '', decorative = false }) {
  const initial = Array.from(name?.trim() || '?')[0]?.toLocaleUpperCase('es') || '?'
  return (
    <div
      className={`profile-portrait ${className}`}
      aria-label={decorative ? undefined : name || 'Usuario'}
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : 'img'}
    >
      {src ? <img src={src} alt="" /> : <span aria-hidden="true">{initial}</span>}
    </div>
  )
}
