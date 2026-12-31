// Parser-blocking local script: apply the saved preference before the first body paint.
// Keep the storage key/values aligned with theme/preference.ts (covered by tests).
;(function () {
  let preference = 'system'
  try {
    const saved = localStorage.getItem('lingo-craft.theme')
    if (saved === 'light' || saved === 'dark') preference = saved
  } catch {
    // Storage may be unavailable; the same system fallback is used by ThemeProvider.
  }
  const dark =
    preference === 'dark' ||
    (preference === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  const root = document.documentElement
  root.dataset.startupTheme = dark ? 'dark' : 'light'
  root.classList.toggle('dark', dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
})()
