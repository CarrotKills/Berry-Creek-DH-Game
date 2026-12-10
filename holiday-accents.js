(function (browser) {
  "use strict";

  // One season only. Georgetown, Texas is on Central Standard Time in December.
  const startsAt = Date.parse("2026-12-01T00:00:00-06:00");
  const endsAt = Date.parse("2026-12-26T00:00:00-06:00");
  const maxTimeout = 2147483647;

  function install(window) {
    let timer;
    function sync() {
      window.clearTimeout(timer);
      const now = window.Date.now();
      const active = now >= startsAt && now < endsAt;
      window.document.documentElement.classList.toggle("christmas-active", active);
      if (now < endsAt) {
        const nextBoundary = active ? endsAt : startsAt;
        timer = window.setTimeout(sync, Math.min(maxTimeout, nextBoundary - now));
      }
    }
    window.addEventListener("pageshow", sync);
    window.addEventListener("focus", sync);
    window.document.addEventListener("visibilitychange", sync);
    sync();
  }

  if (typeof module === "object" && module.exports) module.exports = { install };
  else install(browser);
})(globalThis);
