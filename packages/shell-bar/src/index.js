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
  <link rel="stylesheet" href="/assets/lib/shell-bar.css" />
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
