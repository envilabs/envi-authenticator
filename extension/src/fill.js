// Finds the code field on a page and fills it. The browser copies this function into the page, so everything it
// needs must be inside it.
export function fillCode(digits, expectedOrigin) {
  if (location.origin !== expectedOrigin) return "moved";

  const codeWords =
    /one.?time|otp|2fa|mfa|two.?(factor|step)|second.?factor|auth\w*.?code|verif\w*.?code|security.?code|sign.?in.?code|login.?code|pass.?code|\d.?digit/i;
  // Fields that ask for a code of another kind, or for something else entirely.
  const otherWords =
    /search|coupon|promo|discount|voucher|gift|referral|invite|postal|zip|country|area.?code|phone|mobile|e-?mail|user.?name|cvc|cvv|card|recovery|backup/i;

  const fields = findFields(document).filter(usable);
  const boxes = findBoxes(fields);
  if (boxes) {
    boxes.forEach((box, index) => type(box, digits[index]));
    boxes.at(-1).focus();
    return "filled";
  }

  const ranked = fields
    .map((field) => ({ field, score: rate(field) }))
    .filter((entry) => entry.score > 0)
    .sort((first, second) => second.score - first.score);
  if (!ranked.length) return "not_found";
  type(ranked[0].field, digits);
  ranked[0].field.focus();
  return "filled";

  function findFields(root) {
    const found = [];
    for (const element of root.querySelectorAll("*")) {
      if (element instanceof HTMLInputElement) found.push(element);
      if (element.shadowRoot) found.push(...findFields(element.shadowRoot));
    }
    return found;
  }

  function usable(field) {
    if (field.disabled || field.readOnly) return false;
    if (!["text", "tel", "number", "password"].includes(field.type)) return false;
    return field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || isCodeField(field);
  }

  // Some sites draw their own boxes over a see-through field, so a field that says what it is counts even then.
  function isCodeField(field) {
    return field.autocomplete === "one-time-code" && field.getClientRects().length > 0;
  }

  // One box for each digit. A form with more or fewer boxes wants something else.
  function findBoxes(all) {
    const groups = Map.groupBy(all.filter((field) => field.maxLength === 1), (field) => field.form);
    return [...groups.values()].find((group) => group.length === digits.length);
  }

  function rate(field) {
    if (field.maxLength > 0 && field.maxLength < digits.length) return 0;
    if (field.autocomplete === "one-time-code") return 100;
    const own = [field.name, field.id, field.placeholder, field.ariaLabel, labelOf(field)].join(" ");
    if (otherWords.test(own)) return 0;
    if (/current-password|new-password/.test(field.autocomplete)) return 0;
    if (codeWords.test(own)) return field.type === "password" ? 40 : 60;
    if (field.type === "password") return 0;
    // A plain "code" field is too vague alone. It counts when it takes numbers of the right length.
    const numeric = field.inputMode === "numeric" || field.type === "tel" || /\d/.test(field.pattern);
    if (/\b(code|token|pin)\b/i.test(own) && (numeric || field.maxLength === digits.length)) return 30;
    return 0;
  }

  function labelOf(field) {
    const named = (field.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => id && field.getRootNode().getElementById?.(id)?.textContent);
    return [...(field.labels ?? [])].map((label) => label.textContent).concat(named).join(" ");
  }

  // React and similar libraries replace a field's own setter, so we use the browser's and then announce the change.
  function type(field, text) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    field.focus();
    setter.call(field, text);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
}
