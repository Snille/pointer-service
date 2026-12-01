/* Snille's WebUI Kit: theme and accent colour. Load it in <head>, before the
   stylesheet paints, so the page never flashes the wrong colours.
   - Theme: dark is the default, whatever the system setting. Any element with
     data-theme-toggle switches it when clicked.
   - Accent: the skin's colour by default. SnilleTheme.setAccent("#4aa3c7") picks
     another one; setAccent(null) goes back to the skin's. Text on the accent turns
     black or white, whichever reads better.
   Each browser keeps its own choices. An app that keeps them on its server (like
   Mimers Brain) calls set() and setAccent() when its settings arrive. */
(function () {
  var THEME_KEY = "snille-theme", ACCENT_KEY = "snille-accent";
  var HEX = /^#[0-9a-f]{6}$/i;
  var root = document.documentElement;

  function load(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function keep(key, value) {
    try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch (e) { /* applied, not kept */ }
  }
  function emit(name, detail) { document.dispatchEvent(new CustomEvent(name, { detail: detail })); }

  // Black or white text on a colour, whichever reads better.
  function onAccent(hex) {
    var c = [1, 3, 5].map(function (i) {
      var v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    var lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return lum > 0.18 ? "#0b0e0b" : "#ffffff";
  }

  function applyTheme(theme) { root.setAttribute("data-theme", theme === "light" ? "light" : "dark"); }
  function applyAccent(hex) {
    if (hex && HEX.test(hex)) {
      root.setAttribute("data-accent", "custom");
      root.style.setProperty("--accent", hex);
      root.style.setProperty("--on-accent", onAccent(hex));
    } else {
      root.removeAttribute("data-accent");
      root.style.removeProperty("--accent");
      root.style.removeProperty("--on-accent");
    }
  }

  applyTheme(load(THEME_KEY));
  applyAccent(load(ACCENT_KEY));

  window.SnilleTheme = {
    get: function () { return root.getAttribute("data-theme"); },
    set: function (theme) {
      applyTheme(theme); keep(THEME_KEY, this.get()); emit("snille:theme", this.get());
    },
    toggle: function () { this.set(this.get() === "light" ? "dark" : "light"); },
    getAccent: function () { var a = load(ACCENT_KEY); return a && HEX.test(a) ? a.toLowerCase() : null; },
    setAccent: function (hex) {
      hex = hex && HEX.test(hex) ? hex.toLowerCase() : null;
      applyAccent(hex); keep(ACCENT_KEY, hex); emit("snille:accent", hex);
    },
    onAccent: onAccent
  };

  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest("[data-theme-toggle]");
    if (el) window.SnilleTheme.toggle();
  });
})();
