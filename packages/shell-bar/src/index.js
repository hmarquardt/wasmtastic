/**
 * @wasmtastic/shell-bar
 * Minimal, CSS-variable-styled navigation bar connecting federated laboratories
 * back to the parent WASMtastic portal without forcing visual uniformity.
 *
 * Styleable tokens:
 *   --wt-bar-bg, --wt-bar-fg, --wt-bar-accent, --wt-bar-border, --wt-bar-font
 */

const TEMPLATE = document.createElement('template');
TEMPLATE.innerHTML = `
  <style>
    :host {
      display: block;
      background: var(--wt-bar-bg, #0e0f11);
      color: var(--wt-bar-fg, #f2efe9);
      border-bottom: 1.5px solid var(--wt-bar-border, #34383f);
      font-family: var(--wt-bar-font, ui-monospace, SFMono-Regular, Menlo, monospace);
      font-size: 0.78rem;
    }
    .bar {
      max-width: 1280px;
      margin: 0 auto;
      padding: 0 16px;
      min-height: 44px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    a {
      color: var(--wt-bar-accent, #c6ff00);
      text-decoration: none;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      min-height: 44px;
      letter-spacing: 0.03em;
    }
    a:hover { text-decoration: underline; text-underline-offset: 3px; }
    a:focus-visible { outline: 3px solid var(--wt-bar-accent, #c6ff00); outline-offset: -3px; }
    .meta {
      color: var(--wt-bar-fg, #f2efe9);
      opacity: 0.85;
      display: inline-flex;
      align-items: center;
      gap: 12px;
    }
  </style>
  <nav class="bar" aria-label="WASMtastic parent navigation">
    <a id="parent-link" href="/">&larr; WASM//TASTIC</a>
    <div class="meta">
      <span id="lab-label"></span>
      <span id="egress-label"></span>
    </div>
  </nav>
`;

export class WtShellBar extends HTMLElement {
  static observedAttributes = ['parent-href', 'lab', 'egress'];

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).appendChild(TEMPLATE.content.cloneNode(true));
  }

  connectedCallback() {
    this.#render();
  }

  attributeChangedCallback() {
    this.#render();
  }

  #render() {
    const link = this.shadowRoot?.getElementById('parent-link');
    const lab = this.shadowRoot?.getElementById('lab-label');
    const egress = this.shadowRoot?.getElementById('egress-label');
    if (link) link.setAttribute('href', this.getAttribute('parent-href') || '/');
    if (lab) lab.textContent = this.getAttribute('lab') || '';
    if (egress) egress.textContent = this.getAttribute('egress') || '';
  }
}

export function defineShellBar(tagName = 'wt-shell-bar') {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, WtShellBar);
  }
}

if (typeof customElements !== 'undefined') {
  defineShellBar();
}
