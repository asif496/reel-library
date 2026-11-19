// Look (T55, T56): light by default on every device, dark on request, and in light mode one of three page
// backgrounds (cool grey, warm stone, misty blue) for the owner to try. Choices are kept per device in
// localStorage. Classic script loaded in <head>, so the look is set before the page paints (no flash).
(function () {
  var THEME_KEY = "reel-theme";
  var BG_KEY = "reel-bg";
  var BGS = ["grey", "stone", "mist"];
  var root = document.documentElement;

  function get(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null; // storage blocked: defaults
    }
  }
  function put(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      // not saved; it still applies for this visit
    }
  }

  function apply(theme, bg) {
    root.dataset.theme = theme === "dark" ? "dark" : "light";
    root.dataset.bg = BGS.indexOf(bg) >= 0 ? bg : "grey";
    var b = document.querySelectorAll("[data-theme-set]");
    for (var i = 0; i < b.length; i++)
      b[i].setAttribute("aria-pressed", String(b[i].getAttribute("data-theme-set") === root.dataset.theme));
    var s = document.querySelectorAll("[data-bg-set]");
    for (var j = 0; j < s.length; j++)
      s[j].setAttribute("aria-pressed", String(s[j].getAttribute("data-bg-set") === root.dataset.bg));
  }

  apply(get(THEME_KEY), get(BG_KEY));
  document.addEventListener("DOMContentLoaded", function () {
    apply(root.dataset.theme, root.dataset.bg);
    document.addEventListener("click", function (e) {
      var t = e.target.closest && e.target.closest("[data-theme-set], [data-bg-set]");
      if (t && t.hasAttribute("data-theme-set")) {
        put(THEME_KEY, t.getAttribute("data-theme-set"));
        apply(t.getAttribute("data-theme-set"), root.dataset.bg);
      } else if (t) {
        put(BG_KEY, t.getAttribute("data-bg-set"));
        if (root.dataset.theme === "dark") put(THEME_KEY, "light"); // a background is a light-mode choice
        apply(root.dataset.theme === "dark" ? "light" : root.dataset.theme, t.getAttribute("data-bg-set"));
      }
      // Close the Look menu when tapping outside it.
      var look = document.querySelectorAll("details.look[open]");
      for (var k = 0; k < look.length; k++) if (!look[k].contains(e.target)) look[k].open = false;
    });
  });
})();
