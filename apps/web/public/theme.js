// Light/dark theme (T55): light by default on every device, the owner's choice kept per device in
// localStorage. Classic script loaded in <head>, so the theme is set before the page paints (no flash).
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
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
    }
  }

  apply(saved());
  document.addEventListener("DOMContentLoaded", function () {
    apply(root.dataset.theme);
    var buttons = document.querySelectorAll(".theme-btn");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function () {
        var next = root.dataset.theme === "dark" ? "light" : "dark";
        try {
          localStorage.setItem(KEY, next);
        } catch (e) {
          // not saved; it still switches for this visit
        }
        apply(next);
      });
    }
  });
})();
