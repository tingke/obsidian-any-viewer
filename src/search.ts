import { getIcon } from "obsidian";
import type { Dict } from "./i18n";

/**
 * Tab-view in-document search (v0.6 M2): TreeWalker highlight + count + jump.
 * Scope decision (promo/v0.6-tasks.md T2.1): tabs only, embeds don't provide
 * a search bar. html files are excluded by the caller — their text lives
 * inside a same-origin iframe we don't walk.
 */

const HIT_CLASS = "any-viewer-search-hit";
const CURRENT_CLASS = "is-current";

/**
 * Highlight cap (v0.6.1 T10). Benchmark (headless Chrome, real clock, a full
 * 2000×80 sheet = 160k text nodes): the TreeWalker walk alone costs ~70ms,
 * but replacing a wide query's 32k–51k hits costs ~450–890ms — far over a
 * reasonable frame budget. ~12µs per replaced hit ⇒ 2000 hits ≈ 100ms total,
 * which is also plenty for jump navigation. Overflow shows a note in the bar.
 */
const MAX_HITS = 2000;

export interface HighlightResult {
  hits: HTMLElement[];
  /** true when the cap cut the run short (more matches exist than MAX_HITS). */
  overflow: boolean;
}

/** Highlight case-insensitive occurrences of `query` inside `root`, capped at MAX_HITS. */
function highlightMatches(root: HTMLElement, query: string): HighlightResult {
  const needle = query.toLowerCase();
  if (!needle) return { hits: [], overflow: false };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      // skip our own chrome, already-highlighted runs and clipped-away pages
      if (parent.closest("script, style, mark, .any-viewer-hidden")) return NodeFilter.FILTER_REJECT;
      const value = node.nodeValue ?? "";
      if (!value.trim() || !value.toLowerCase().includes(needle)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const hits: HTMLElement[] = [];
  let overflow = false;
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const textNode of nodes) {
    // check before starting a node: one text node (a cell) is small, so the
    // cap overshoot per node is negligible and the fragment stays consistent
    if (hits.length >= MAX_HITS) {
      overflow = true;
      break;
    }
    const value = textNode.nodeValue ?? "";
    const lower = value.toLowerCase(); // hoisted — indexOf re-queries it per hit
    const frag = createFragment();
    let last = 0;
    let idx = lower.indexOf(needle);
    while (idx >= 0) {
      if (hits.length >= MAX_HITS) {
        overflow = true;
        break;
      }
      if (idx > last) frag.appendChild(document.createTextNode(value.slice(last, idx)));
      const mark = createEl("mark");
      mark.className = HIT_CLASS;
      mark.textContent = value.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      hits.push(mark);
      last = idx + needle.length;
      idx = lower.indexOf(needle, last);
    }
    if (last < value.length) frag.appendChild(document.createTextNode(value.slice(last)));
    textNode.parentNode?.replaceChild(frag, textNode);
  }
  return { hits, overflow };
}

/** Unwrap every highlight under `root` and normalize the text nodes back. */
function clearMatches(root: HTMLElement): void {
  root.querySelectorAll(`mark.${HIT_CLASS}`).forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    mark.replaceWith(document.createTextNode(mark.textContent ?? ""));
    parent.normalize();
  });
}

export interface SearchBarController {
  el: HTMLElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
  /** Current query text (used to carry search state across re-renders). */
  getQuery(): string;
  /** Replace the query text without running; open() re-runs when set. */
  setQuery(query: string): void;
  /** Re-run against the current stage root: clear, re-highlight, first hit. */
  rerun(): void;
}

/**
 * Build the search bar. `resolveRoot` is re-evaluated on every run — the stage
 * node is recreated on each re-render, so closures over it would go stale.
 */
export function createSearchBar(resolveRoot: () => HTMLElement | null, T: Dict): SearchBarController {
  let open = false;
  let marks: HTMLElement[] = [];
  let current = -1;
  let overflow = false;
  let debounce = 0;

  const el = createDiv({ cls: "any-viewer-search-bar any-viewer-hidden" });
  // mirror Obsidian's native editor search: magnifier icon inside the field,
  // arrow navigation + close outside (2026-11-19 验收反馈)
  const field = el.createDiv({ cls: "any-viewer-search-field" });
  const fieldIcon = getIcon("search");
  if (fieldIcon) field.appendChild(fieldIcon);
  const input = field.createEl("input", {
    cls: "any-viewer-search-input",
    attr: { type: "text", spellcheck: false, placeholder: T.searchPlaceholder, "aria-label": T.searchPlaceholder },
  });
  const count = el.createSpan({ cls: "any-viewer-search-count" });
  // "too many results" note (v0.6.1 T10) — only visible while the cap is hit
  const overflowNote = el.createSpan({
    cls: "any-viewer-search-overflow any-viewer-hidden",
    text: T.searchOverflow(MAX_HITS),
    attr: { role: "status" },
  });
  const prevBtn = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": T.searchPrev } });
  prevBtn.appendChild(getIcon("arrow-up") as unknown as HTMLElement);
  const nextBtn = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": T.searchNext } });
  nextBtn.appendChild(getIcon("arrow-down") as unknown as HTMLElement);
  const closeBtn = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": T.searchClose } });
  closeBtn.appendChild(getIcon("x") as unknown as HTMLElement);

  const updateCount = () => {
    // native-style: stay silent until there is a query; "2000+" while capped
    const total = overflow ? `${MAX_HITS}+` : String(marks.length);
    count.setText(!marks.length && !input.value.trim() ? "" : marks.length ? `${current + 1} / ${total}` : "0 / 0");
    overflowNote.toggleClass("any-viewer-hidden", !overflow);
  };

  const setCurrent = (index: number) => {
    marks[current]?.removeClass(CURRENT_CLASS);
    current = index;
    if (current < 0 || !marks.length) {
      updateCount();
      return;
    }
    const mark = marks[current];
    mark.addClass(CURRENT_CLASS);
    mark.scrollIntoView({ block: "center" });
    // Announce the jump (FR 122246: 搜索命中应更新大纲高亮) — the navigator
    // listens on the stage and re-highlights the outline for the new position,
    // even when the follow-current toggle is off.
    mark.dispatchEvent(new CustomEvent("any-viewer-search-jump", { bubbles: true }));
    updateCount();
  };

  const run = () => {
    const root = resolveRoot();
    if (marks.length) {
      const oldRoot = marks[0].closest(".any-viewer-stage");
      if (oldRoot) clearMatches(oldRoot as HTMLElement);
      marks = [];
    }
    const query = input.value.trim();
    if (!root || !query) {
      overflow = false;
      setCurrent(-1);
      return;
    }
    const result = highlightMatches(root, query);
    marks = result.hits;
    overflow = result.overflow;
    setCurrent(marks.length ? 0 : -1);
  };

  const navigate = (dir: 1 | -1) => {
    if (!marks.length) return;
    setCurrent((current + dir + marks.length) % marks.length);
  };

  input.addEventListener("input", () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(run, 200);
  });
  input.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      navigate(ev.shiftKey ? -1 : 1);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      closeBar();
    }
  });
  prevBtn.addEventListener("click", () => navigate(-1));
  nextBtn.addEventListener("click", () => navigate(1));
  // NB: call closeBar() — an unqualified close() here would resolve to
  // window.close() and take down the whole app (the "crash on close click").
  closeBtn.addEventListener("click", () => closeBar());

  function openBar(): void {
    if (open) {
      input.focus();
      input.select();
      return;
    }
    open = true;
    el.removeClass("any-viewer-hidden");
    input.focus();
    if (input.value) run();
  }

  function closeBar(): void {
    if (!open) return;
    open = false;
    window.clearTimeout(debounce);
    const root = resolveRoot();
    if (root) clearMatches(root);
    marks = [];
    current = -1;
    overflow = false;
    el.addClass("any-viewer-hidden");
  }

  return {
    el,
    open: openBar,
    close: closeBar,
    isOpen: () => open,
    getQuery: () => input.value,
    setQuery: (query: string) => {
      input.value = query;
    },
    rerun: () => run(),
  };
}
