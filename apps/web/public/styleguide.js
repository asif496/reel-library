// Styleguide (T26): print each token's current value next to its swatch, and keep demo links inert.
import { platformIcon } from "./icons.js";

for (const box of document.querySelectorAll("[data-logo]")) box.append(platformIcon(box.dataset.logo));
const css = getComputedStyle(document.documentElement);
for (const li of document.querySelectorAll("#swatches li")) {
  const name = li.querySelector("code").textContent;
  const hex = Object.assign(document.createElement("span"), { className: "hex" });
  hex.textContent = css.getPropertyValue(name).trim();
  li.append(hex);
}
for (const a of document.querySelectorAll('main a[href="#"]')) a.addEventListener("click", (e) => e.preventDefault());
