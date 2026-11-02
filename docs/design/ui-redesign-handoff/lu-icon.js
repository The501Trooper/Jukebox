// <lu-icon name="skip-forward" size="16"> — Lucide icon at stroke-width 1.5, colored by currentColor (rendered in shadow DOM).
(function () {
  const toPascal = (n) => n.split('-').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');
  class LuIcon extends HTMLElement {
    static get observedAttributes() { return ['name', 'size']; }
    constructor() { super(); this._root = this.attachShadow({ mode: 'open' }); }
    connectedCallback() { this.render(); }
    attributeChangedCallback() { this.render(); }
    render() {
      const L = window.lucide;
      if (!L || !L.icons) {
        if (!this._t) this._t = setTimeout(() => { this._t = null; this.render(); }, 60);
        return;
      }
      const size = this.getAttribute('size') || '16';
      let node = L.icons[toPascal(this.getAttribute('name') || '')];
      const css = '<style>:host{display:inline-flex;flex:none;width:' + size + 'px;height:' + size + 'px}svg{display:block}</style>';
      if (!node) { this._root.innerHTML = css; return; }
      if (node[0] === 'svg') node = node[2];
      const kids = node.map(([tag, attrs]) =>
        '<' + tag + ' ' + Object.entries(attrs).map(([k, v]) => k + '="' + v + '"').join(' ') + '/>').join('');
      this._root.innerHTML = css + '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size +
        '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        kids + '</svg>';
    }
  }
  if (!customElements.get('lu-icon')) customElements.define('lu-icon', LuIcon);
})();
