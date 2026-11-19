// Light/dark (T55, T57): light by default on every device; the round header button switches light/dark in
// one tap and the choice is kept per device in localStorage. The page background is always Warm stone
// (owner's choice, 20 Nov 2026). Classic script loaded in <head>, so the theme is set before the page paints.
(function () {
  var KEY = "reel-theme";
  var root = document.documentElement;

  function saved() {
    try {
      return localStorage.getItem(KEY) === "dark" ? "dark" : "light";
    } catch (e) {
      return "light"; // storage blocked: stay light
    }
  }

  function apply(theme) {
    root.dataset.theme = theme;
    var buttons = document.querySelectorAll(".theme-btn");
    for (var i = 0; i < buttons.length; i++)
      buttons[i].setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
    var set = document.querySelectorAll("[data-theme-set]");
    for (var j = 0; j < set.length; j++)
      set[j].setAttribute("aria-pressed", String(set[j].getAttribute("data-theme-set") === theme));
  }

  function choose(theme) {
    try {
      localStorage.setItem(KEY, theme);
    } catch (e) {
      // not saved; it still switches for this visit
    }
    apply(theme);
  }

  apply(saved());
  document.addEventListener("DOMContentLoaded", function () {
    apply(root.dataset.theme);
    document.addEventListener("click", function (e) {
      var t = e.target.closest && e.target.closest(".theme-btn, [data-theme-set]");
      if (!t) return;
      if (t.hasAttribute("data-theme-set")) choose(t.getAttribute("data-theme-set"));
      else choose(root.dataset.theme === "dark" ? "light" : "dark");
    });
  });
})();
