export function ProfilePortrait({ src, name, className = '' }) {
  const initial = Array.from(name?.trim() || '?')[0]?.toLocaleUpperCase('es') || '?'
  return (
    <div className={`profile-portrait ${className}`} aria-label={name || 'Usuario'} role="img">
      {src ? <img src={src} alt="" /> : <span aria-hidden="true">{initial}</span>}
    </div>
  )
}
