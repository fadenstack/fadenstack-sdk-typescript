/** The panel's browser behaviours, for any framework: a skin calls them from its own lifecycle. */

/**
 * Keeps a scroll box at the bottom while its content (its first child) grows -- unless the user scrolled up to
 * read; then it stays where they are until they scroll back down. Call `stop` when the box goes.
 */
export function stickToBottom(box: HTMLElement, threshold = 48): { readonly stuck: boolean; stop(): void } {
  let stuck = true;
  const onScroll = () => {
    stuck = box.scrollHeight - box.scrollTop - box.clientHeight < threshold;
  };
  box.addEventListener("scroll", onScroll, { passive: true });
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
    if (stuck) box.scrollTop = box.scrollHeight;
  });
  const content = box.firstElementChild;
  if (observer && content) observer.observe(content);
  return {
    get stuck() {
      return stuck;
    },
    stop() {
      box.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    },
  };
}

/** Calls `close` on a press outside `anchor` (a menu and its button) or on Escape. Returns the stop. */
export function dismissOnOutside(anchor: HTMLElement, close: () => void): () => void {
  const onPointer = (e: PointerEvent) => {
    if (!anchor.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  anchor.ownerDocument.addEventListener("pointerdown", onPointer);
  anchor.ownerDocument.addEventListener("keydown", onKey);
  return () => {
    anchor.ownerDocument.removeEventListener("pointerdown", onPointer);
    anchor.ownerDocument.removeEventListener("keydown", onKey);
  };
}

/**
 * Keeps an open menu (or "Stop everything"'s line, which shows below its button the same way) inside its panel. A menu opens towards the start edge from its anchor (`inset-inline-end: 0`); a button near the
 * panel's start edge (the tool mode in a narrow panel) would push it out. This measures the menu against the nearest `.fdn-chat` (or
 * the window) and, if it does not fit, opens it towards the other side, caps its width to the panel's, and as a last resort shifts it.
 * It sets inline styles only, so a host's own rule for the menu is the fallback, and calling it again re-measures from the start.
 */
export function keepMenuInside(menu: HTMLElement, margin = 8): void {
  const style = menu.style;
  style.insetInlineStart = "";
  style.insetInlineEnd = "";
  style.maxWidth = "";
  style.minWidth = "";
  style.transform = "";
  // "Stop everything"'s own root carries .fdn-chat only for the theme tokens: the panel is the one around it, if any.
  const panel = menu.closest<HTMLElement>(".fdn-chat:not(.fdn-stop-everything)");
  const view = menu.ownerDocument.defaultView;
  const area = panel ? panel.getBoundingClientRect() : { left: 0, right: view?.innerWidth ?? 0, width: view?.innerWidth ?? 0 };
  const room = area.width - 2 * margin;
  if (!(room > 0)) return; // nothing is laid out (a hidden panel)
  if (room < 340) {
    style.maxWidth = `${room}px`;
    if (room < 260) style.minWidth = `${room}px`;
  }
  const low = area.left + margin;
  const high = area.right - margin;
  const fits = (): boolean => {
    const r = menu.getBoundingClientRect();
    return r.left >= low - 0.5 && r.right <= high + 0.5;
  };
  if (fits()) return;
  style.insetInlineStart = "0";
  style.insetInlineEnd = "auto";
  if (fits()) return;
  // Neither side has room (the anchor is mid-panel and the menu is wide): shift it.
  const r = menu.getBoundingClientRect();
  const dx = r.left < low ? low - r.left : high - r.right;
  style.transform = `translateX(${dx}px)`;
}

/**
 * Calls `shown` at once and again each time `element` is shown: the tab comes back to the front (`visibilitychange`), or the element
 * scrolls or opens into view. A skin of a control that reads something that changes meanwhile (the "Your data" control's record
 * of tool calls) calls its view model's `refresh()` from it. Returns the stop.
 */
export function whenShown(element: Element, shown: () => void): () => void {
  const doc = element.ownerDocument;
  const onVisible = () => {
    if (doc.visibilityState === "visible") shown();
  };
  doc.addEventListener("visibilitychange", onVisible);
  let observer: IntersectionObserver | undefined;
  if (typeof IntersectionObserver !== "undefined") {
    let first = true; // the observer reports the state it starts in; the first call below covers that
    observer = new IntersectionObserver((entries) => {
      if (first) {
        first = false;
        return;
      }
      if (entries.some((e) => e.isIntersecting)) shown();
    });
    observer.observe(element);
  }
  shown();
  return () => {
    doc.removeEventListener("visibilitychange", onVisible);
    observer?.disconnect();
  };
}

const ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)';

/**
 * Puts the focus in a menu that just opened: on its checked item, else its first. A skin calls it when the menu appears, so a
 * keyboard user who opened it with Enter or Space can move at once.
 */
export function focusCurrentItem(menu: HTMLElement): void {
  const items = Array.from(menu.querySelectorAll<HTMLElement>(ITEMS));
  (items.find((i) => i.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
}

/**
 * What a key does in an open menu: the arrows move the focus between its items (wrapping; Home and End jump), and Escape asks
 * to close, so the skin returns the focus to the button that opened it. Returns "close" for Escape, nothing otherwise.
 */
export function menuKey(menu: HTMLElement, e: Pick<KeyboardEvent, "key" | "preventDefault">): "close" | undefined {
  if (e.key === "Escape") return "close";
  const items = Array.from(menu.querySelectorAll<HTMLElement>(ITEMS));
  if (items.length === 0) return undefined;
  const at = items.indexOf(menu.ownerDocument.activeElement as HTMLElement);
  let next: number;
  switch (e.key) {
    case "ArrowDown": next = at < 0 ? 0 : (at + 1) % items.length; break;
    case "ArrowUp": next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length; break;
    case "Home": next = 0; break;
    case "End": next = items.length - 1; break;
    default: return undefined;
  }
  e.preventDefault();
  items[next]!.focus();
  return undefined;
}

/** Grows a text box with its text, up to a third of the window (at least 120 px). */
export function fitToContent(box: HTMLTextAreaElement): void {
  const view = box.ownerDocument.defaultView;
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, Math.max(120, (view?.innerHeight ?? 360) / 3))}px`;
}

/** Focuses a text box with the caret after its text (after "Edit", or the host attached something). */
export function focusAtEnd(box: HTMLTextAreaElement): void {
  box.focus();
  const end = box.value.length;
  box.setSelectionRange(end, end);
}

/** What a key in the composer does (`composerKey`). */
export type ComposerAction = "send" | "stop" | "pick" | "next" | "previous" | "close";

/**
 * What a key in the composer does: Enter sends (Shift+Enter is a new line, and an input method that is still
 * composing keeps its Enter), Escape stops the running answer. While the skill picker is open (`pickerOpen`), the
 * arrows move in it, Enter and Tab pick, and Escape closes it.
 */
export function composerKey(e: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing">, busy: boolean, pickerOpen = false): ComposerAction | undefined {
  if (pickerOpen && !e.isComposing) {
    if (e.key === "ArrowDown") return "next";
    if (e.key === "ArrowUp") return "previous";
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") return "pick";
    if (e.key === "Escape") return "close";
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) return "send";
  if (e.key === "Escape" && busy) return "stop";
  return undefined;
}

/** The pictures among pasted or dropped files. */
export function picturesIn(transfer: DataTransfer | null | undefined): File[] {
  return Array.from(transfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
}

/** A picture made ready for a message: a `data:` URL, and its size in pixels. */
export interface ReadPicture {
  dataUrl: string;
  width: number;
  height: number;
}

/**
 * A picture as a message takes it: at most `maxSide` pixels on its longer side (models scale larger ones down
 * anyway, and the transcript keeps it), as JPEG on white (transparent parts of a screenshot stay readable).
 * Throws when the browser cannot read it as a picture.
 */
export async function readPicture(picture: Blob, options: { maxSide?: number; quality?: number } = {}): Promise<ReadPicture> {
  const maxSide = options.maxSide ?? 1600;
  const bitmap = await createImageBitmap(picture);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas to draw the picture on.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return { dataUrl: canvas.toDataURL("image/jpeg", options.quality ?? 0.85), width, height };
  } finally {
    bitmap.close();
  }
}

/** How long a copy button shows its tick. */
export const COPIED_MS = 1500;

/**
 * @deprecated Since 0.3.4 the SDK's panels keep a refusal or a note until the person closes it or acts again (WCAG 2.2.1), so they no
 * longer use this time. Kept for apps that import it.
 */
export const UNMARKED_NOTE_MS = 12_000;
