/** Show the error in the element in place of what it holds */
export const showError = (el: Element, error: unknown): void => {
  const message = document.createElement("p");
  message.className = "queria-error";
  message.style.cssText = "margin:0;white-space:pre-wrap";
  message.textContent = error instanceof Error ? error.message : String(error);
  el.replaceChildren(message);
};
