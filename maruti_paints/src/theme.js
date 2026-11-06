// Light, dark, or follow the phone/computer ("system"). Chosen in Settings →
// Appearance and kept on this device; light by default. Loaded in <head> so
// the first paint already has the right colours.
(function () {
  let theme = 'light';
  try { theme = localStorage.getItem('maruti.theme') || 'light'; } catch {}
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
})();
