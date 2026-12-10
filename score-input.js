(function () {
  "use strict";

  function patchScoreCards(list, markup, scope) {
    const template = list.ownerDocument.createElement("template");
    template.innerHTML = markup;
    if (list.dataset.scoreScope !== scope) {
      list.dataset.scoreScope = scope;
      list.replaceChildren(template.content);
      return;
    }
    const nextCards = [...template.content.children];
    const nextIds = new Set(nextCards.map((card) => card.dataset.playerId));
    const previousCards = new Map();
    for (const card of [...list.children]) {
      if (nextIds.has(card.dataset.playerId)) previousCards.set(card.dataset.playerId, card);
      else card.remove();
    }
    nextCards.forEach((next, index) => {
      const card = previousCards.get(next.dataset.playerId);
      if (!card) { list.insertBefore(next, list.children[index] || null); return; }
      if (card !== list.children[index]) list.insertBefore(card, list.children[index] || null);
      card.className = next.className;
      // Keep the native score picker attached during live updates to this hole.
      const select = card.querySelector(".score-select");
      const incoming = next.querySelector(".score-select");
      if (select.dataset.scoreOptions !== incoming.dataset.scoreOptions) {
        select.innerHTML = incoming.innerHTML;
        select.dataset.scoreOptions = incoming.dataset.scoreOptions;
      }
      if (select.value !== incoming.value) select.value = incoming.value;
      if (select.disabled !== incoming.disabled) select.disabled = incoming.disabled;
      if (select.getAttribute("aria-label") !== incoming.getAttribute("aria-label")) select.setAttribute("aria-label", incoming.getAttribute("aria-label"));
      const controls = card.querySelector(".score-card-controls");
      for (const selector of [".score-card-header", ".net-box", ".kp-toggle", ".sandy-toggle", ".score-write-note", ".touch-confirmation"]) {
        const oldPart = card.querySelector(selector);
        const newPart = next.querySelector(selector);
        if (!newPart) oldPart?.remove();
        else if (oldPart) { if (oldPart.outerHTML !== newPart.outerHTML) oldPart.replaceWith(newPart); }
        else if (selector === ".kp-toggle" || selector === ".sandy-toggle") controls.insertBefore(newPart, controls.querySelector(".net-box"));
        else card.append(newPart);
      }
    });
  }

  function bindScoreInputs(list, onScore, onToggle) {
    list.addEventListener("change", (event) => {
      const input = event.target;
      const playerId = input.closest(".group-score-card")?.dataset.playerId;
      if (!playerId) return;
      if (input.matches(".score-select")) onScore(playerId, input.value);
      else if (input.dataset.kind) onToggle(input.dataset.kind, playerId, input.checked);
    });
  }

  window.BerryCreekScoreInput = { patchScoreCards, bindScoreInputs };
})();
