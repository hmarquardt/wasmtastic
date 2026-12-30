/**
 * Independently styleable zero-dependency <wt-ai-config> Web Component.
 * Styling is controlled exclusively through CSS custom properties (--wt-ai-*)
 * and ::part() hooks so every federated laboratory preserves its own visual identity.
 */
import { formatMicrosUsd } from '../cost.js';
import { createConfigController } from './controller.js';

const BaseHTMLElement = typeof globalThis.HTMLElement === 'function' ? globalThis.HTMLElement : class {};

export class WtAiConfig extends BaseHTMLElement {
  controller = null;
  #unsub = null;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback() {
    const labSlug = this.getAttribute('lab') || null;
    if (!this.controller) this.controller = createConfigController({ labSlug });
    this.#renderShell();
    this.#unsub = this.controller.subscribe((s) => this.#update(s));
    this.controller.handleOAuthCallbackIfPresent();
  }

  disconnectedCallback() {
    this.#unsub?.();
  }

  #renderShell() {
    const sr = this.shadowRoot;
    sr.innerHTML = `
      <link rel="stylesheet" href="/assets/lib/ai-runtime/ui/wt-ai-config.css" />
      <div class="wrap" part="panel">
        <div class="head" part="header">
          <p class="title">OpenRouter Configuration (Session-Only &middot; Experimental)</p>
          <span class="badge" id="fp" part="fingerprint">Not configured</span>
        </div>
        <div class="grid">
          <label>
            Manual OpenRouter API Key (BYOK &middot; stays in this browser tab only)
            <input id="key-input" part="input" type="password" autocomplete="off" spellcheck="false" placeholder="sk-or-v1-…" />
          </label>
          <div class="actions">
            <button type="button" class="primary" id="save-btn" part="button">Save Session Key</button>
            <button type="button" id="validate-btn" part="button">Validate (/api/v1/key)</button>
            <button type="button" id="pkce-btn" part="button">Connect via OAuth PKCE</button>
            <button type="button" id="signout-btn" part="button">Sign Out / Forget Key</button>
          </div>
          <label>
            Selected Model
            <select id="model-select" part="select"></select>
          </label>
          <div class="actions">
            <button type="button" id="models-btn" part="button">Refresh Live Models</button>
            <button type="button" id="mock-btn" part="button">Load Mock Catalog</button>
          </div>
          <label>
            Client-side Budget Estimate (USD, not a guaranteed spend cap)
            <input id="budget-input" part="input" type="number" min="0" step="0.05" />
          </label>
          <p class="note">
            Blocks requests whose request-specific token estimate exceeds this client-side threshold. Provider billing may
            differ (unknown/dynamic pricing, reasoning, routing, or price changes).
          </p>
          <p class="status" id="status" role="status" aria-live="polite" part="status"></p>
          <p class="note">
            <strong>Public alpha:</strong> authenticated OpenRouter calls are experimental and not yet live-verified.
            Deterministic local workflow execution and zero-cost mock checks are the verified paths.
          </p>
          <p class="note">
            Persistent <code>localStorage</code> key storage is deferred. Manage or revoke keys remotely at
            <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener noreferrer">openrouter.ai/settings/keys</a>.
          </p>
        </div>
      </div>
    `;

    sr.getElementById('save-btn').addEventListener('click', () => {
      const input = sr.getElementById('key-input');
      if (input.value.trim()) {
        this.controller.saveManualKey(input.value);
        input.value = '';
      }
    });
    sr.getElementById('validate-btn').addEventListener('click', () => this.controller.validateKey());
    sr.getElementById('models-btn').addEventListener('click', () => this.controller.loadModels({ forceRefresh: true }));
    sr.getElementById('mock-btn').addEventListener('click', () => this.controller.loadMockCatalog());
    sr.getElementById('signout-btn').addEventListener('click', () => this.controller.signOut());
    sr.getElementById('model-select').addEventListener('change', (e) => this.controller.setModel(e.target.value));
    sr.getElementById('budget-input').addEventListener('change', (e) => this.controller.setBudgetUsd(e.target.value));
    sr.getElementById('pkce-btn').addEventListener('click', async () => {
      const url = await this.controller.startOAuthPkce();
      if (this.hasAttribute('dry-run-pkce')) {
        this.dispatchEvent(new CustomEvent('wt-pkce-url', { detail: { authUrl: url }, bubbles: true }));
      } else {
        window.location.assign(url);
      }
    });
  }

  #update(state) {
    const sr = this.shadowRoot;
    sr.getElementById('fp').textContent = state.credential.configured
      ? `${state.keyFingerprint} (${state.credential.lastStatus})`
      : 'Not configured';
    sr.getElementById('status').textContent =
      `${state.statusMessage} · Spent: ${formatMicrosUsd(state.budget.spentMicros)} / ${formatMicrosUsd(state.budget.limitMicros)}`;

    const budgetInput = sr.getElementById('budget-input');
    if (document.activeElement !== budgetInput && sr.activeElement !== budgetInput) {
      budgetInput.value = (state.budget.limitMicros / 1_000_000).toFixed(2);
    }

    const select = sr.getElementById('model-select');
    const active = this.controller.activeModel();
    const groups = new Map();
    for (const m of state.models) {
      if (!groups.has(m.provider)) groups.set(m.provider, []);
      groups.get(m.provider).push(m);
    }
    select.innerHTML = '';
    let found = false;
    for (const [prov, list] of groups.entries()) {
      const og = document.createElement('optgroup');
      og.label = prov;
      for (const m of list) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name;
        if (m.id === active) { opt.selected = true; found = true; }
        og.appendChild(opt);
      }
      select.appendChild(og);
    }
    if (!found && active) {
      const opt = document.createElement('option');
      opt.value = active;
      opt.textContent = `${active} (saved)`;
      opt.selected = true;
      select.appendChild(opt);
    }
  }
}

export function defineWtAiConfig(tagName = 'wt-ai-config') {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, WtAiConfig);
  }
}

if (typeof customElements !== 'undefined') {
  defineWtAiConfig();
}
