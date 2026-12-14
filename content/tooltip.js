// content/tooltip.js
// Shadow DOM floating tooltip styled with Tailwind CSS, displaying original text on hover.

(function (globalScope) {
  'use strict';

  const HOST_ID = 'gt-ai-translator-tooltip-host';

  class OriginalTextTooltip {
    constructor() {
      this.enabled = true;
      this.active = false;
      this.host = null;
      this.shadow = null;
      this.box = null;
      this.bodyEl = null;
      this.arrowEl = null;
      this.currentTarget = null;
      this.savedBg = null;
      this.savedRadius = null;
      this.showTimer = null;

      this._onMouseOver = this._onMouseOver.bind(this);
      this._onMouseOut = this._onMouseOut.bind(this);
      this._onScroll = this._onScroll.bind(this);
      this._onKeyDown = this._onKeyDown.bind(this);
    }

    _ensureHost() {
      if (this.host && document.documentElement.contains(this.host)) return;

      const existing = document.getElementById(HOST_ID);
      if (existing) existing.remove();

      this.host = document.createElement('div');
      this.host.id = HOST_ID;
      this.host.setAttribute('data-gt-ignore', 'true');
      this.host.style.cssText =
        'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';

      this.shadow = this.host.attachShadow({ mode: 'open' });

      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = chrome.runtime.getURL('dist/tailwind.css');
      this.shadow.appendChild(link);

      const wrapper = document.createElement('div');
      wrapper.innerHTML = `
        <div
          role="tooltip"
          class="gt-tooltip fixed top-0 left-0 max-w-[440px] min-w-[140px] bg-[#111111] text-white border border-white/15 rounded-[6px] px-3.5 py-2.5 shadow-lg font-sans text-[14px] leading-relaxed pointer-events-none opacity-0 translate-y-1 invisible transition-all duration-150 box-border break-words"
        >
          <div class="mb-1 text-[13px] font-medium text-[#a3a3a3]">원문</div>
          <div class="gt-body text-white max-h-[220px] overflow-hidden whitespace-pre-wrap"></div>
          <div class="gt-arrow absolute w-2.5 h-2.5 bg-[#111111] rotate-45 -bottom-[6px] -ml-[5px] border-r border-b border-white/15"></div>
        </div>
      `;

      this.box = wrapper.firstElementChild;
      this.bodyEl = this.box.querySelector('.gt-body');
      this.arrowEl = this.box.querySelector('.gt-arrow');
      this.shadow.appendChild(this.box);
      document.documentElement.appendChild(this.host);
    }

    attach() {
      if (this.active) return;
      this._ensureHost();
      document.addEventListener('mouseover', this._onMouseOver, true);
      document.addEventListener('mouseout', this._onMouseOut, true);
      window.addEventListener('scroll', this._onScroll, true);
      document.addEventListener('keydown', this._onKeyDown, true);
      this.active = true;
    }

    setEnabled(flag) {
      this.enabled = Boolean(flag);
      if (!this.enabled) {
        this.hide();
      }
    }

    _findTranslatedTarget(node) {
      if (!node || node.nodeType !== 1) return null;
      return node.closest('[data-gt-translated="true"]');
    }

    _onMouseOver(event) {
      if (!this.enabled) return;
      const target = this._findTranslatedTarget(event.target);
      if (!target) return;
      if (target === this.currentTarget) return;

      const origText = target.getAttribute('data-gt-orig');
      if (!origText || !origText.trim()) return;

      this._clearCurrentHighlight();
      this.currentTarget = target;
      this.savedBg = target.style.backgroundColor;
      this.savedRadius = target.style.borderRadius;
      target.style.backgroundColor = 'rgba(26, 75, 224, 0.10)';
      target.style.borderRadius = '2px';

      if (this.showTimer) clearTimeout(this.showTimer);
      const pointerX = event.clientX;
      this.showTimer = setTimeout(() => {
        if (this.currentTarget === target && this.enabled) {
          this.show(target, origText, pointerX);
        }
      }, 110);
    }

    _onMouseOut(event) {
      if (!this.currentTarget) return;
      const related = event.relatedTarget;
      if (related && related.nodeType === 1 && this.currentTarget.contains(related)) {
        return;
      }
      this.hide();
    }

    _onScroll() {
      if (this.currentTarget) {
        this.hide();
      }
    }

    _onKeyDown(event) {
      if (event.key === 'Escape') {
        this.hide();
      }
    }

    _clearCurrentHighlight() {
      if (this.currentTarget) {
        this.currentTarget.style.backgroundColor = this.savedBg || '';
        this.currentTarget.style.borderRadius = this.savedRadius || '';
        this.currentTarget = null;
        this.savedBg = null;
        this.savedRadius = null;
      }
    }

    show(targetEl, origText, pointerX) {
      this._ensureHost();
      const trimmed = origText.trim();
      const display = trimmed.length > 900 ? `${trimmed.slice(0, 900)}…` : trimmed;
      this.bodyEl.textContent = display;

      this.box.style.left = '0px';
      this.box.style.top = '0px';

      const targetRect = targetEl.getBoundingClientRect();
      const boxRect = this.box.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 10;
      const gap = 10;

      let top = targetRect.top - boxRect.height - gap;
      let placeBelow = false;
      if (top < margin) {
        top = targetRect.bottom + gap;
        placeBelow = true;
        if (top + boxRect.height > vh - margin) {
          top = Math.max(margin, vh - boxRect.height - margin);
        }
      }

      const anchorX = Number.isFinite(pointerX)
        ? Math.min(Math.max(pointerX, targetRect.left + 16), targetRect.right - 16)
        : targetRect.left + targetRect.width / 2;

      let left = anchorX - boxRect.width / 2;
      left = Math.max(margin, Math.min(left, vw - boxRect.width - margin));

      const arrowLeft = Math.max(16, Math.min(anchorX - left, boxRect.width - 16));
      this.arrowEl.style.left = `${arrowLeft}px`;

      if (placeBelow) {
        this.arrowEl.classList.remove('-bottom-[6px]', 'border-r', 'border-b');
        this.arrowEl.classList.add('-top-[6px]', 'border-l', 'border-t');
      } else {
        this.arrowEl.classList.remove('-top-[6px]', 'border-l', 'border-t');
        this.arrowEl.classList.add('-bottom-[6px]', 'border-r', 'border-b');
      }

      this.box.style.left = `${Math.round(left)}px`;
      this.box.style.top = `${Math.round(top)}px`;
      this.box.classList.remove('opacity-0', 'translate-y-1', 'invisible');
      this.box.classList.add('opacity-100', 'translate-y-0', 'visible');
    }

    hide() {
      if (this.showTimer) {
        clearTimeout(this.showTimer);
        this.showTimer = null;
      }
      this._clearCurrentHighlight();
      if (this.box) {
        this.box.classList.remove('opacity-100', 'translate-y-0', 'visible');
        this.box.classList.add('opacity-0', 'translate-y-1', 'invisible');
      }
    }

    destroy() {
      this.hide();
      if (this.active) {
        document.removeEventListener('mouseover', this._onMouseOver, true);
        document.removeEventListener('mouseout', this._onMouseOut, true);
        window.removeEventListener('scroll', this._onScroll, true);
        document.removeEventListener('keydown', this._onKeyDown, true);
        this.active = false;
      }
      if (this.host) {
        this.host.remove();
        this.host = null;
        this.shadow = null;
        this.box = null;
      }
    }
  }

  globalScope.__GT_Tooltip = new OriginalTextTooltip();
})(typeof globalThis !== 'undefined' ? globalThis : window);
