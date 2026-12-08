// Saved choice from the header switch, else light. Loaded as a plain blocking script in <head>, so it
// runs before paint and there's no flash. Kept out of index.html so the CSP (public/_headers) can
// forbid inline scripts.
(function () {
  var t = null;
  try { t = localStorage.getItem('ttb-theme'); } catch (e) {}
  if (t !== 'dark') t = 'light';
  document.documentElement.dataset.theme = t;
})();
