(() => {
  'use strict';

  const INSTALLED_KEY = Symbol.for('windowed-fullscreen.installed');
  if (globalThis[INSTALLED_KEY]) return;
  Object.defineProperty(globalThis, INSTALLED_KEY, { value: true });

  const ATTR_FS = 'data-wf-fs';
  const ATTR_ROOT_ACTIVE = 'data-wf-fs-active';
  const ATTR_ANCESTOR = 'data-wf-fs-ancestor';
  const MSG_TAG = '__WF_MSG_V1__';
  const CSS_REQ_EVENT = '__wf_css_req__';
  const CSS_RES_EVENT = '__wf_css_res__';
  const CSS_INJECT_EVENT = '__wf_inject_css__';
  const FULLSCREEN_PSEUDO_RE = /:(?:-webkit-full-screen|-moz-full-screen|fullscreen)(?![\w-])/;
  const FULLSCREEN_PSEUDO_GLOBAL_RE = /:(?:-webkit-full-screen|-moz-full-screen|fullscreen)(?![\w-])/g;

  const apply = Reflect.apply;
  const defineProperty = Object.defineProperty;
  const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;

  const elemProto = Element.prototype;
  const htmlElemProto = HTMLElement.prototype;
  const docProto = Document.prototype;
  const shadowProto = ShadowRoot.prototype;
  const nodeProto = Node.prototype;
  const eventTargetProto = EventTarget.prototype;
  const eventProto = Event.prototype;

  const origAttachShadow = elemProto.attachShadow;
  const origMatches = elemProto.matches;
  const origWebkitMatchesSelector = elemProto.webkitMatchesSelector;
  const origElemQuerySelector = elemProto.querySelector;
  const origElemQuerySelectorAll = elemProto.querySelectorAll;
  const origDocQuerySelector = docProto.querySelector;
  const origDocQuerySelectorAll = docProto.querySelectorAll;
  const origShadowQuerySelector = shadowProto.querySelector;
  const origShadowQuerySelectorAll = shadowProto.querySelectorAll;
  const origSetAttribute = elemProto.setAttribute;
  const origRemoveAttribute = elemProto.removeAttribute;
  const origGetAttribute = elemProto.getAttribute;
  const origHasAttribute = elemProto.hasAttribute;
  const origGetRootNode = nodeProto.getRootNode;
  const origContains = nodeProto.contains;
  const origAddEventListener = eventTargetProto.addEventListener;
  const origDispatchEvent = eventTargetProto.dispatchEvent;
  const origStopImmediatePropagation = eventProto.stopImmediatePropagation;
  const origPreventDefault = eventProto.preventDefault;

  const origShowPopover = htmlElemProto.showPopover;
  const origHidePopover = htmlElemProto.hidePopover;

  const origExitFullscreen = docProto.exitFullscreen;
  const origDocFullscreenElementDesc = getOwnPropertyDescriptor(docProto, 'fullscreenElement');
  const origDocFullscreenEnabledDesc = getOwnPropertyDescriptor(docProto, 'fullscreenEnabled');
  const origShadowFullscreenElementDesc = getOwnPropertyDescriptor(shadowProto, 'fullscreenElement');

  const SHADOW_CSS = `
[data-wf-fs]:not([data-wf-fs="root"]) {
  position: fixed !important;
  inset: 0 !important;
  width: 100% !important;
  height: 100% !important;
  min-width: 0 !important;
  max-width: none !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  transform: none !important;
  translate: none !important;
  rotate: none !important;
  scale: none !important;
}
:where([data-wf-fs="popover"][popover]:popover-open) {
  border: 0;
  padding: 0;
  color: inherit;
  background-color: transparent;
  overflow: hidden;
  overscroll-behavior: contain;
}
:where([data-wf-fs="popover"], [data-wf-fs="modal"])::backdrop {
  background: #000;
  overflow: hidden;
  overscroll-behavior: contain;
}
[data-wf-fs="fallback"] {
  z-index: 2147483647 !important;
}
:where([data-wf-fs="fallback"]) {
  background-color: #000;
  overflow: hidden;
  overscroll-behavior: contain;
}
iframe[data-wf-fs]:not([data-wf-fs="root"]) {
  border: 0 !important;
  padding: 0 !important;
}
:where(img[data-wf-fs], video[data-wf-fs]) {
  object-fit: contain;
}
[data-wf-fs-ancestor] {
  transform: none !important;
  translate: none !important;
  rotate: none !important;
  scale: none !important;
  filter: none !important;
  backdrop-filter: none !important;
  perspective: none !important;
  contain: none !important;
  will-change: auto !important;
  clip-path: none !important;
  mask: none !important;
  overflow: visible !important;
  isolation: auto !important;
  z-index: auto !important;
}
`;

  const LAYOUT_INLINE_PROPS = [
    ['position', 'fixed'],
    ['top', '0'],
    ['right', '0'],
    ['bottom', '0'],
    ['left', '0'],
    ['inset', '0'],
    ['width', '100%'],
    ['height', '100%'],
    ['min-width', '0'],
    ['max-width', 'none'],
    ['min-height', '0'],
    ['max-height', 'none'],
    ['margin', '0'],
    ['box-sizing', 'border-box'],
    ['transform', 'none'],
    ['translate', 'none'],
    ['rotate', 'none'],
    ['scale', 'none'],
  ];

  // Active fullscreen stack for this document: top-most entry is stack[stack.length - 1].
  const stack = [];
  let pendingEnters = 0;
  let opQueue = Promise.resolve();
  let isDispatchingSynthetic = false;
  let suppressBeforeToggleDepth = 0;

  const suppressToggleState = new WeakMap(); // Element -> Array<'open'|'closed'>
  const knownShadowRoots = new Set(); // Set<WeakRef<ShadowRoot>>
  const hostToShadow = new WeakMap(); // Element -> ShadowRoot (supports closed shadow roots)
  const wiredShadowRoots = new WeakSet();
  const styledShadowRoots = new WeakSet();
  const rewrittenSheets = new WeakMap(); // CSSStyleSheet -> number (last cssRules.length)
  const fetchedCrossOriginUrls = new Set();
  const pendingCssFetches = new Map(); // id -> resolve
  const pendingEnterAcks = new Map(); // id -> resolve
  let nextReqId = 1;
  let nextCssReqId = 1;
  let shadowBaseSheet = null;
  let disconnectObserver = null;

  function topEntry() {
    return stack.length > 0 ? stack[stack.length - 1] : null;
  }

  function getNativeFullscreenElement() {
    if (!origDocFullscreenElementDesc || !origDocFullscreenElementDesc.get) return null;
    try {
      return apply(origDocFullscreenElementDesc.get, document, []);
    } catch {
      return null;
    }
  }

  function isFullscreenAllowedByPolicy() {
    if (!origDocFullscreenEnabledDesc || !origDocFullscreenEnabledDesc.get) return true;
    try {
      return Boolean(apply(origDocFullscreenEnabledDesc.get, document, []));
    } catch {
      return true;
    }
  }

  function retarget(target, root) {
    if (!target || !target.isConnected) return null;
    let node = target;
    while (node) {
      const nodeRoot = apply(origGetRootNode, node, []);
      if (nodeRoot === root) return node;
      if (nodeRoot instanceof ShadowRoot) {
        node = nodeRoot.host;
      } else {
        return null;
      }
    }
    return null;
  }

  function getShadowAdjustedTargets(target) {
    if (!target || !target.isConnected) return [document];
    const targets = [];
    let node = target;
    while (node) {
      targets.push(node);
      const root = apply(origGetRootNode, node, []);
      if (root instanceof ShadowRoot) {
        node = root.host;
      } else {
        break;
      }
    }
    return targets;
  }

  function dispatchFullscreenEvents(target, eventName, webkitEventName) {
    const targets = getShadowAdjustedTargets(target);
    isDispatchingSynthetic = true;
    try {
      for (const t of targets) {
        apply(origDispatchEvent, t, [new Event(eventName, { bubbles: true })]);
        apply(origDispatchEvent, t, [new Event(webkitEventName, { bubbles: true })]);
      }
    } finally {
      isDispatchingSynthetic = false;
    }
  }

  function rewriteFullscreenSelector(selector) {
    if (selector.includes(ATTR_FS)) return selector;
    // Avoid matching inside quoted attribute selectors like [data-x=":fullscreen"].
    let out = '';
    let quote = '';
    let lastIdx = 0;
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i];
      if (quote) {
        if (ch === '\\') {
          i++;
        } else if (ch === quote) {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === ':') {
        FULLSCREEN_PSEUDO_GLOBAL_RE.lastIndex = i;
        const m = FULLSCREEN_PSEUDO_GLOBAL_RE.exec(selector);
        if (m && m.index === i) {
          out += selector.slice(lastIdx, i);
          out += `:is(${m[0]}, [${ATTR_FS}])`;
          i += m[0].length - 1;
          lastIdx = i + 1;
        }
      }
    }
    if (lastIdx === 0) return selector;
    return out + selector.slice(lastIdx);
  }

  function rewriteRuleList(rules) {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (rule.selectorText && FULLSCREEN_PSEUDO_RE.test(rule.selectorText)) {
        const nextSelector = rewriteFullscreenSelector(rule.selectorText);
        if (nextSelector !== rule.selectorText) {
          try {
            rule.selectorText = nextSelector;
          } catch {
            // Read-only or unsupported selector context; skip safely.
          }
        }
      }
      if (rule.cssRules && rule.cssRules.length > 0) {
        rewriteRuleList(rule.cssRules);
      }
    }
  }

  function resolveRelativeCssUrls(cssText, baseUrl) {
    if (!baseUrl || !cssText.includes('url(')) return cssText;
    return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawUrl) => {
      const trimmed = rawUrl.trim();
      if (!trimmed || /^(?:data:|blob:|https?:|\/\/|#)/i.test(trimmed)) return full;
      try {
        const resolved = new URL(trimmed, baseUrl).href;
        return `url(${quote || '"'}${resolved}${quote || '"'})`;
      } catch {
        return full;
      }
    });
  }

  function extractMirroredCssFromRules(rules, baseUrl) {
    if (!rules) return '';
    let out = '';
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (typeof rule.selectorText === 'string') {
        const hasSelfMatch = FULLSCREEN_PSEUDO_RE.test(rule.selectorText);
        const childCss = rule.cssRules && rule.cssRules.length > 0
          ? extractMirroredCssFromRules(rule.cssRules, baseUrl)
          : '';
        if (hasSelfMatch || childCss) {
          const sel = hasSelfMatch ? rewriteFullscreenSelector(rule.selectorText) : rule.selectorText;
          const ownDecls = hasSelfMatch && rule.style ? resolveRelativeCssUrls(rule.style.cssText, baseUrl) : '';
          out += `${sel} { ${ownDecls}${childCss} }\n`;
        }
      } else if (rule.cssRules && rule.cssRules.length > 0) {
        const childCss = extractMirroredCssFromRules(rule.cssRules, baseUrl);
        if (childCss) {
          const raw = rule.cssText;
          const braceIdx = raw.indexOf('{');
          if (braceIdx !== -1) {
            out += `${raw.slice(0, braceIdx + 1)}\n${childCss}}\n`;
          }
        }
      }
    }
    return out;
  }

  function applyCssStringToRoot(root, cssText) {
    if (!cssText) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(cssText);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    } catch {
      if (root === document) {
        apply(origDispatchEvent, window, [
          new CustomEvent(CSS_INJECT_EVENT, { detail: { css: cssText } }),
        ]);
      }
    }
  }

  function fetchCrossOriginCssForRoot(root, urls) {
    if (urls.length === 0) return Promise.resolve();
    const id = nextCssReqId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pendingCssFetches.delete(id)) resolve();
      }, 2000);
      pendingCssFetches.set(id, (results) => {
        clearTimeout(timer);
        if (Array.isArray(results)) {
          let combined = '';
          for (const item of results) {
            if (!item || typeof item.text !== 'string') continue;
            try {
              const tmp = new CSSStyleSheet();
              tmp.replaceSync(item.text);
              combined += extractMirroredCssFromRules(tmp.cssRules, item.url);
            } catch {
              // Ignore malformed external stylesheet.
            }
          }
          if (combined) applyCssStringToRoot(root, combined);
        }
        resolve();
      });
      apply(origDispatchEvent, window, [
        new CustomEvent(CSS_REQ_EVENT, { detail: { id, urls } }),
      ]);
    });
  }

  function mirrorFullscreenRulesInRoot(root) {
    const listSets = [];
    if (root.styleSheets) listSets.push(root.styleSheets);
    if (root.adoptedStyleSheets) listSets.push(root.adoptedStyleSheets);

    const blockedUrls = [];
    for (const sheets of listSets) {
      for (let i = 0; i < sheets.length; i++) {
        const sheet = sheets[i];
        let rules;
        try {
          rules = sheet.cssRules;
        } catch {
          if (sheet.href && /^https?:\/\//i.test(sheet.href) && !fetchedCrossOriginUrls.has(sheet.href)) {
            fetchedCrossOriginUrls.add(sheet.href);
            blockedUrls.push(sheet.href);
          }
          continue;
        }
        if (!rules) continue;
        if (rewrittenSheets.get(sheet) === rules.length) continue;
        rewriteRuleList(rules);
        rewrittenSheets.set(sheet, rules.length);
      }
    }
    return blockedUrls.length > 0 ? fetchCrossOriginCssForRoot(root, blockedUrls) : Promise.resolve();
  }

  function ensureShadowRootPrepared(shadowRoot) {
    if (!wiredShadowRoots.has(shadowRoot)) {
      wiredShadowRoots.add(shadowRoot);
      knownShadowRoots.add(new WeakRef(shadowRoot));
      apply(origAddEventListener, shadowRoot, ['beforetoggle', onBeforeToggleCapture, true]);
      apply(origAddEventListener, shadowRoot, ['toggle', onToggleCapture, true]);
    }
    if (!styledShadowRoots.has(shadowRoot)) {
      styledShadowRoots.add(shadowRoot);
      try {
        if (!shadowBaseSheet) {
          shadowBaseSheet = new CSSStyleSheet();
          shadowBaseSheet.replaceSync(SHADOW_CSS);
        }
        shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, shadowBaseSheet];
        return true;
      } catch {
        return false; // Strict CSP may block constructable stylesheet in MAIN world.
      }
    }
    return true;
  }

  function saveAndApplyInlineOverrides(el, forceAll, includeZIndex = false) {
    const saved = [];
    for (const [prop, val] of LAYOUT_INLINE_PROPS) {
      const priority = el.style.getPropertyPriority(prop);
      if (forceAll || priority === 'important') {
        saved.push([prop, el.style.getPropertyValue(prop), priority]);
        el.style.setProperty(prop, val, 'important');
      }
    }
    if (forceAll && includeZIndex) {
      saved.push(['z-index', el.style.getPropertyValue('z-index'), el.style.getPropertyPriority('z-index')]);
      el.style.setProperty('z-index', '2147483647', 'important');
    }
    return saved.length > 0 ? saved : null;
  }

  function restoreInlineOverrides(el, saved) {
    if (!saved) return;
    for (const [prop, val, priority] of saved) {
      if (val) {
        el.style.setProperty(prop, val, priority);
      } else {
        el.style.removeProperty(prop);
      }
    }
  }

  function pushToggleSuppress(el, expectedState) {
    let q = suppressToggleState.get(el);
    if (!q) {
      q = [];
      suppressToggleState.set(el, q);
    }
    q.push(expectedState);
    // Clean up if browser coalesces rapid open/close toggle events.
    setTimeout(() => {
      const idx = q.indexOf(expectedState);
      if (idx !== -1) q.splice(idx, 1);
    }, 100);
  }

  function callPopoverMethod(el, fn, expectedState) {
    suppressBeforeToggleDepth++;
    pushToggleSuppress(el, expectedState);
    try {
      apply(fn, el, []);
    } catch (err) {
      const q = suppressToggleState.get(el);
      if (q) {
        const idx = q.lastIndexOf(expectedState);
        if (idx !== -1) q.splice(idx, 1);
      }
      throw err;
    } finally {
      suppressBeforeToggleDepth--;
    }
  }

  function collectAncestors(el) {
    const ancestors = [];
    let cur = el.parentElement;
    if (!cur) {
      const r = apply(origGetRootNode, el, []);
      if (r instanceof ShadowRoot) cur = r.host;
    }
    while (cur && cur !== document.documentElement) {
      ancestors.push(cur);
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const r = apply(origGetRootNode, cur, []);
        cur = r instanceof ShadowRoot ? r.host : null;
      }
    }
    return ancestors;
  }

  function applyFallbackAncestors(ancestors) {
    for (const anc of ancestors) {
      apply(origSetAttribute, anc, [ATTR_ANCESTOR, '']);
    }
  }

  function clearFallbackAncestors(ancestors) {
    if (!ancestors || ancestors.length === 0) return;
    const stillNeeded = new Set();
    for (const entry of stack) {
      if (entry.mode === 'fallback' && entry.ancestors) {
        for (const a of entry.ancestors) stillNeeded.add(a);
      }
    }
    for (const anc of ancestors) {
      if (!stillNeeded.has(anc)) {
        apply(origRemoveAttribute, anc, [ATTR_ANCESTOR]);
      }
    }
  }

  function ensureDisconnectObserver() {
    if (disconnectObserver) return;
    disconnectObserver = new MutationObserver(() => {
      let changed = false;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (!stack[i].el.isConnected) {
          changed = true;
          break;
        }
      }
      if (changed) {
        pruneDisconnectedEntries();
      }
    });
    const observeTarget = document.documentElement || document;
    disconnectObserver.observe(observeTarget, { childList: true, subtree: true });
  }

  function maybeStopDisconnectObserver() {
    if (disconnectObserver && stack.length === 0) {
      disconnectObserver.disconnect();
      disconnectObserver = null;
    }
  }

  function syncRootActiveAttr() {
    const rootEl = document.documentElement;
    if (!rootEl) return;
    const needsLock = stack.some((item) => item.mode !== 'root');
    if (needsLock) {
      apply(origSetAttribute, rootEl, [ATTR_ROOT_ACTIVE, '']);
    } else {
      apply(origRemoveAttribute, rootEl, [ATTR_ROOT_ACTIVE]);
    }
  }

  function applyPresentation(el) {
    const root = apply(origGetRootNode, el, []);
    let shadowStyled = true;
    const cssPromises = [];
    if (root instanceof ShadowRoot) {
      shadowStyled = ensureShadowRootPrepared(root);
      cssPromises.push(mirrorFullscreenRulesInRoot(root));
    }
    cssPromises.push(mirrorFullscreenRulesInRoot(document));
    const cssPromise = Promise.all(cssPromises);

    const entry = {
      el,
      mode: 'fallback',
      hadPopover: false,
      prevPopover: null,
      wasPopoverOpen: false,
      ancestors: null,
      inlineSaved: null,
    };

    if (el === document.documentElement) {
      entry.mode = 'root';
      apply(origSetAttribute, el, [ATTR_FS, 'root']);
      return { entry, cssPromise };
    }

    if (el instanceof HTMLDialogElement && apply(origMatches, el, [':modal'])) {
      entry.mode = 'modal';
      apply(origSetAttribute, el, [ATTR_FS, 'modal']);
      entry.inlineSaved = saveAndApplyInlineOverrides(el, !shadowStyled, false);
      return { entry, cssPromise };
    }

    if (el instanceof HTMLElement && typeof origShowPopover === 'function') {
      entry.hadPopover = apply(origHasAttribute, el, ['popover']);
      entry.prevPopover = entry.hadPopover ? apply(origGetAttribute, el, ['popover']) : null;
      entry.wasPopoverOpen = apply(origMatches, el, [':popover-open']);
      try {
        if (!entry.hadPopover || entry.prevPopover !== 'manual') {
          if (entry.wasPopoverOpen && typeof origHidePopover === 'function') {
            callPopoverMethod(el, origHidePopover, 'closed');
          }
          apply(origSetAttribute, el, ['popover', 'manual']);
        }
        apply(origSetAttribute, el, [ATTR_FS, 'popover']);
        if (!apply(origMatches, el, [':popover-open'])) {
          callPopoverMethod(el, origShowPopover, 'open');
        }
        entry.mode = 'popover';
        entry.inlineSaved = saveAndApplyInlineOverrides(el, !shadowStyled, false);
        return { entry, cssPromise };
      } catch {
        apply(origRemoveAttribute, el, [ATTR_FS]);
        if (entry.hadPopover) {
          apply(origSetAttribute, el, ['popover', entry.prevPopover]);
          if (entry.wasPopoverOpen && !apply(origMatches, el, [':popover-open'])) {
            try {
              callPopoverMethod(el, origShowPopover, 'open');
            } catch {
              // Ignore restore error.
            }
          }
        } else {
          apply(origRemoveAttribute, el, ['popover']);
        }
      }
    }

    entry.mode = 'fallback';
    apply(origSetAttribute, el, [ATTR_FS, 'fallback']);
    entry.ancestors = collectAncestors(el);
    applyFallbackAncestors(entry.ancestors);
    entry.inlineSaved = saveAndApplyInlineOverrides(el, !shadowStyled, true);
    return { entry, cssPromise };
  }

  function clearPresentation(entry) {
    const { el } = entry;
    if (entry.inlineSaved) {
      restoreInlineOverrides(el, entry.inlineSaved);
    }
    if (apply(origGetAttribute, el, [ATTR_FS]) === entry.mode) {
      apply(origRemoveAttribute, el, [ATTR_FS]);
    }

    if (entry.mode === 'popover') {
      if (apply(origMatches, el, [':popover-open']) && !entry.wasPopoverOpen && typeof origHidePopover === 'function') {
        try {
          callPopoverMethod(el, origHidePopover, 'closed');
        } catch {
          // Element may already be disconnected.
        }
      }
      if (entry.hadPopover) {
        apply(origSetAttribute, el, ['popover', entry.prevPopover]);
        if (entry.wasPopoverOpen && !apply(origMatches, el, [':popover-open']) && typeof origShowPopover === 'function') {
          try {
            callPopoverMethod(el, origShowPopover, 'open');
          } catch {
            // Ignore restore error.
          }
        }
      } else {
        apply(origRemoveAttribute, el, ['popover']);
      }
    } else if (entry.mode === 'fallback') {
      clearFallbackAncestors(entry.ancestors);
    }
  }

  function isFrameElement(el) {
    return el instanceof HTMLIFrameElement || el instanceof HTMLFrameElement;
  }

  function postToWindow(targetWin, msg) {
    try {
      targetWin.postMessage(msg, '*');
    } catch {
      // Target window may be detached or restricted.
    }
  }

  function nextFrameOrTimeout(ms = 50) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        finish();
      });
    });
  }

  function notifyParentEnter() {
    if (window === window.parent) return Promise.resolve();
    const id = nextReqId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pendingEnterAcks.delete(id)) resolve();
      }, 200);
      pendingEnterAcks.set(id, () => {
        clearTimeout(timer);
        nextFrameOrTimeout(50).then(resolve);
      });
      postToWindow(window.parent, { [MSG_TAG]: true, action: 'enter', id });
    });
  }

  function notifyParentExit() {
    if (window === window.parent) return;
    postToWindow(window.parent, { [MSG_TAG]: true, action: 'exit' });
  }

  function notifyChildExit(el) {
    if (isFrameElement(el) && el.contentWindow) {
      postToWindow(el.contentWindow, { [MSG_TAG]: true, action: 'exitDown' });
    }
  }

  function findIframeForWindow(sourceWin) {
    if (!sourceWin) return null;
    const lightFrames = document.querySelectorAll('iframe, frame');
    for (let i = 0; i < lightFrames.length; i++) {
      if (lightFrames[i].contentWindow === sourceWin) return lightFrames[i];
    }
    for (const ref of knownShadowRoots) {
      const sr = ref.deref();
      if (!sr) {
        knownShadowRoots.delete(ref);
        continue;
      }
      const srFrames = sr.querySelectorAll('iframe, frame');
      for (let i = 0; i < srFrames.length; i++) {
        if (srFrames[i].contentWindow === sourceWin) return srFrames[i];
      }
    }
    return null;
  }

  function nodeContainsAcrossShadow(container, target) {
    let cur = target;
    while (cur) {
      if (cur === container) return true;
      if (apply(origContains, container, [cur])) return true;
      const root = apply(origGetRootNode, cur, []);
      cur = root instanceof ShadowRoot ? root.host : null;
    }
    return false;
  }

  function pruneDisconnectedEntries() {
    let removedTop = null;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!stack[i].el.isConnected) {
        const [removed] = stack.splice(i, 1);
        clearPresentation(removed);
        if (i === stack.length) {
          removedTop = removed;
        }
      }
    }
    maybeStopDisconnectObserver();
    syncRootActiveAttr();
    if (removedTop) {
      dispatchFullscreenEvents(document, 'fullscreenchange', 'webkitfullscreenchange');
    }
    if (stack.length === 0) {
      notifyParentExit();
    }
  }

  function enqueueOp(fn) {
    const next = opQueue.then(fn, fn);
    opQueue = next.catch(() => {});
    return next;
  }

  function enterWindowedFullscreen(el, { notifyParent = true } = {}) {
    if (!(el instanceof Element)) {
      return Promise.reject(new TypeError("Failed to execute 'requestFullscreen' on 'Element': Illegal invocation"));
    }
    if (el.ownerDocument !== document) {
      const win = el.ownerDocument && el.ownerDocument.defaultView;
      if (win && win !== window && typeof win.Element?.prototype?.requestFullscreen === 'function') {
        return win.Element.prototype.requestFullscreen.call(el);
      }
      return Promise.reject(new TypeError('Element does not belong to an active document'));
    }
    if (!el.isConnected) {
      dispatchFullscreenEvents(el, 'fullscreenerror', 'webkitfullscreenerror');
      return Promise.reject(new TypeError('Element is not connected'));
    }
    if (window !== window.top && !isFullscreenAllowedByPolicy() && !navigator.userActivation?.isActive) {
      dispatchFullscreenEvents(el, 'fullscreenerror', 'webkitfullscreenerror');
      return Promise.reject(new TypeError('Permissions check failed'));
    }

    pendingEnters++;
    return enqueueOp(async () => {
      try {
        if (!el.isConnected) {
          dispatchFullscreenEvents(el, 'fullscreenerror', 'webkitfullscreenerror');
          throw new TypeError('Element is not connected');
        }

        const currentTop = topEntry();
        if (currentTop && currentTop.el === el) {
          if (notifyParent && window !== window.parent) {
            await notifyParentEnter();
          }
          return;
        }

        // If el is already deeper in the stack, pop entries above it cleanly.
        const existingIdx = stack.findIndex((item) => item.el === el);
        if (existingIdx !== -1) {
          while (stack.length - 1 > existingIdx) {
            const popped = stack.pop();
            clearPresentation(popped);
            notifyChildExit(popped.el);
          }
          dispatchFullscreenEvents(el, 'fullscreenchange', 'webkitfullscreenchange');
          return;
        }

        const { entry, cssPromise } = applyPresentation(el);
        stack.push(entry);
        syncRootActiveAttr();
        ensureDisconnectObserver();

        await Promise.race([
          cssPromise,
          new Promise((resolve) => setTimeout(resolve, 100)),
        ]);

        if (notifyParent && window !== window.parent) {
          await notifyParentEnter();
        }

        dispatchFullscreenEvents(el, 'fullscreenchange', 'webkitfullscreenchange');
        apply(origDispatchEvent, window, [new Event('resize')]);
      } finally {
        pendingEnters--;
      }
    });
  }

  function exitWindowedFullscreen({ notifyParent = true, cascadeDown = true, all = false } = {}) {
    if (stack.length === 0 && pendingEnters === 0) {
      return Promise.reject(new TypeError("Failed to execute 'exitFullscreen' on 'Document': Document not active"));
    }
    return enqueueOp(async () => {
      if (stack.length === 0) return;

      const count = all ? stack.length : 1;
      let lastEl = null;
      for (let i = 0; i < count; i++) {
        const popped = stack.pop();
        if (!popped) break;
        lastEl = popped.el;
        clearPresentation(popped);
        if (cascadeDown) notifyChildExit(popped.el);
      }

      maybeStopDisconnectObserver();
      syncRootActiveAttr();

      if (notifyParent && stack.length === 0 && window !== window.parent) {
        notifyParentExit();
      }

      const evtTarget = lastEl && lastEl.isConnected ? lastEl : document;
      dispatchFullscreenEvents(evtTarget, 'fullscreenchange', 'webkitfullscreenchange');
      apply(origDispatchEvent, window, [new Event('resize')]);
    });
  }

  function hasBlockingTopLayerAboveFullscreen(fsEl) {
    const checkList = (nodes) => {
      for (let i = 0; i < nodes.length; i++) {
        const m = nodes[i];
        if (m === fsEl) continue;
        if (apply(origGetAttribute, m, [ATTR_FS])) continue;
        if (nodeContainsAcrossShadow(fsEl, m)) {
          if (m instanceof HTMLDialogElement || m.popover !== 'manual') {
            return true;
          }
        }
      }
      return false;
    };
    if (checkList(document.querySelectorAll('dialog:modal, [popover]:popover-open'))) {
      return true;
    }
    for (const ref of knownShadowRoots) {
      const sr = ref.deref();
      if (!sr) {
        knownShadowRoots.delete(ref);
        continue;
      }
      if (checkList(sr.querySelectorAll('dialog:modal, [popover]:popover-open'))) {
        return true;
      }
    }
    return false;
  }

  function onBeforeToggleCapture(e) {
    if (suppressBeforeToggleDepth > 0) {
      apply(origStopImmediatePropagation, e, []);
    }
  }

  function onToggleCapture(e) {
    const target = e.target;
    if (target instanceof Element) {
      const q = suppressToggleState.get(target);
      if (q && q.length > 0) {
        const idx = q.indexOf(e.newState);
        if (idx !== -1) {
          q.splice(idx, 1);
          apply(origStopImmediatePropagation, e, []);
          return;
        }
      }

      // If browser closed our popover (e.g. disconnected or reparented via appendChild), sync stack.
      if (e.newState === 'closed') {
        const idx = stack.findIndex((item) => item.el === target && item.mode === 'popover');
        if (idx !== -1) {
          enqueueOp(async () => {
            const curIdx = stack.findIndex((item) => item.el === target && item.mode === 'popover');
            if (curIdx === -1) return;
            while (stack.length > curIdx) {
              const popped = stack.pop();
              clearPresentation(popped);
              notifyChildExit(popped.el);
            }
            maybeStopDisconnectObserver();
            syncRootActiveAttr();
            if (stack.length === 0 && window !== window.parent) {
              notifyParentExit();
            }
            const evtTarget = target.isConnected ? target : document;
            dispatchFullscreenEvents(evtTarget, 'fullscreenchange', 'webkitfullscreenchange');
          });
        }
      }
    }
  }

  function onKeyDownCapture(e) {
    if (e.key !== 'Escape' || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;

    const top = topEntry();
    if (top) {
      if (hasBlockingTopLayerAboveFullscreen(top.el)) return;
      apply(origPreventDefault, e, []);
      apply(origStopImmediatePropagation, e, []);
      exitWindowedFullscreen().catch(() => {});
      return;
    }

    if (window !== window.top) {
      postToWindow(window.parent, { [MSG_TAG]: true, action: 'escapeFromChild' });
    }
  }

  function onMessageCapture(e) {
    const data = e.data;
    if (!data || typeof data !== 'object' || data[MSG_TAG] !== true) return;
    apply(origStopImmediatePropagation, e, []);

    if (data.action === 'enterAck') {
      const resolve = pendingEnterAcks.get(data.id);
      if (resolve) {
        pendingEnterAcks.delete(data.id);
        resolve();
      }
      return;
    }

    if (data.action === 'exitDown') {
      if (e.source === window.parent && stack.length > 0) {
        exitWindowedFullscreen({ notifyParent: false, cascadeDown: true, all: true }).catch(() => {});
      }
      return;
    }

    if (data.action === 'enter') {
      const iframe = findIframeForWindow(e.source);
      if (iframe) {
        enterWindowedFullscreen(iframe, { notifyParent: true })
          .then(() => {
            iframe.getBoundingClientRect();
            return nextFrameOrTimeout(50);
          })
          .catch(() => {})
          .finally(() => {
            postToWindow(e.source, { [MSG_TAG]: true, action: 'enterAck', id: data.id });
          });
      } else {
        postToWindow(e.source, { [MSG_TAG]: true, action: 'enterAck', id: data.id });
      }
      return;
    }

    if (data.action === 'exit') {
      const iframe = findIframeForWindow(e.source);
      if (!iframe) return;
      enqueueOp(async () => {
        const idx = stack.findIndex((item) => item.el === iframe);
        if (idx === -1) return;
        while (stack.length > idx) {
          const popped = stack.pop();
          clearPresentation(popped);
          if (popped.el !== iframe) notifyChildExit(popped.el);
        }
        maybeStopDisconnectObserver();
        syncRootActiveAttr();
        if (stack.length === 0 && window !== window.parent) {
          notifyParentExit();
        }
        dispatchFullscreenEvents(iframe.isConnected ? iframe : document, 'fullscreenchange', 'webkitfullscreenchange');
        apply(origDispatchEvent, window, [new Event('resize')]);
      }).catch(() => {});
      return;
    }

    if (data.action === 'escapeFromChild') {
      const iframe = findIframeForWindow(e.source);
      if (!iframe) return;
      const top = topEntry();
      if (top) {
        if (nodeContainsAcrossShadow(top.el, iframe)) {
          exitWindowedFullscreen().catch(() => {});
        }
      } else if (window !== window.top) {
        postToWindow(window.parent, { [MSG_TAG]: true, action: 'escapeFromChild' });
      }
    }
  }

  let handlingNativeFs = false;
  function resolveDeepestNativeTarget(nativeEl) {
    let cur = nativeEl;
    while (cur && origShadowFullscreenElementDesc && origShadowFullscreenElementDesc.get) {
      const sr = cur.shadowRoot || hostToShadow.get(cur);
      if (!sr) break;
      try {
        const inner = apply(origShadowFullscreenElementDesc.get, sr, []);
        if (!inner || inner === cur) break;
        cur = inner;
      } catch {
        break;
      }
    }
    return cur;
  }

  function onNativeFullscreenCapture(e) {
    if (isDispatchingSynthetic) return;
    apply(origStopImmediatePropagation, e, []);

    const nativeEl = getNativeFullscreenElement();
    if (!nativeEl || handlingNativeFs) return;
    const targetEl = resolveDeepestNativeTarget(nativeEl);

    handlingNativeFs = true;
    const exitPromise = origExitFullscreen
      ? apply(origExitFullscreen, document, []).catch(() => {})
      : Promise.resolve();

    exitPromise.finally(() => {
      handlingNativeFs = false;
      // Only let the leaf frame (not a parent iframe wrapper) coordinate enter/toggle.
      if (isFrameElement(targetEl)) return;
      const top = topEntry();
      if (top && top.el === targetEl) {
        exitWindowedFullscreen().catch(() => {});
      } else {
        enterWindowedFullscreen(targetEl).catch(() => {});
      }
    });
  }

  function onNativeFullscreenErrorCapture(e) {
    if (isDispatchingSynthetic) return;
    apply(origStopImmediatePropagation, e, []);
    const top = topEntry();
    if (top && top.mode === 'popover' && retarget(top.el, document) === e.target) {
      exitWindowedFullscreen().catch(() => {});
    }
  }

  function onCssFetchResponse(e) {
    const detail = e?.detail;
    if (!detail) return;
    const resolve = pendingCssFetches.get(detail.id);
    if (resolve) {
      pendingCssFetches.delete(detail.id);
      resolve(detail.results);
    }
  }

  // Register capture listeners at document_start before page scripts run.
  apply(origAddEventListener, window, [CSS_RES_EVENT, onCssFetchResponse, true]);
  apply(origAddEventListener, window, ['message', onMessageCapture, true]);
  apply(origAddEventListener, window, ['keydown', onKeyDownCapture, true]);
  apply(origAddEventListener, window, ['beforetoggle', onBeforeToggleCapture, true]);
  apply(origAddEventListener, window, ['toggle', onToggleCapture, true]);
  apply(origAddEventListener, window, ['fullscreenchange', onNativeFullscreenCapture, true]);
  apply(origAddEventListener, window, ['webkitfullscreenchange', onNativeFullscreenCapture, true]);
  apply(origAddEventListener, window, ['fullscreenerror', onNativeFullscreenErrorCapture, true]);
  apply(origAddEventListener, window, ['webkitfullscreenerror', onNativeFullscreenErrorCapture, true]);

  // Track closed and open ShadowRoots created via attachShadow.
  defineProperty(elemProto, 'attachShadow', {
    configurable: true,
    writable: true,
    value: function attachShadow(init) {
      const sr = apply(origAttachShadow, this, [init]);
      hostToShadow.set(this, sr);
      ensureShadowRootPrepared(sr);
      return sr;
    },
  });

  function overrideMethod(proto, names, value) {
    for (const name of names) {
      if (name in proto) {
        defineProperty(proto, name, { configurable: true, writable: true, value });
      }
    }
  }

  function overrideGetter(proto, names, get) {
    for (const name of names) {
      if (name in proto) {
        defineProperty(proto, name, { configurable: true, enumerable: true, get });
      }
    }
  }

  function webkitRequestFs() {
    enterWindowedFullscreen(this).catch(() => {});
  }

  overrideMethod(elemProto, ['requestFullscreen'], function requestFullscreen(_options) {
    return enterWindowedFullscreen(this);
  });
  overrideMethod(elemProto, ['webkitRequestFullscreen', 'webkitRequestFullScreen'], webkitRequestFs);

  // Override HTMLVideoElement legacy fullscreen methods if present.
  const videoProto = typeof HTMLVideoElement !== 'undefined' ? HTMLVideoElement.prototype : null;
  if (videoProto) {
    overrideMethod(videoProto, ['webkitEnterFullscreen', 'webkitEnterFullScreen'], webkitRequestFs);
    overrideMethod(videoProto, ['webkitExitFullscreen', 'webkitExitFullScreen'], function webkitExitVideoFs() {
      if (topEntry()?.el === this) exitWindowedFullscreen().catch(() => {});
    });
    overrideGetter(videoProto, ['webkitDisplayingFullscreen'], function webkitDisplayingFullscreen() {
      return topEntry()?.el === this;
    });
    overrideGetter(videoProto, ['webkitSupportsFullscreen'], () => true);
  }

  // Override Document.prototype exit and state getters.
  overrideMethod(docProto, ['exitFullscreen'], function exitFullscreen() {
    if (this !== document) {
      return this.defaultView?.Document?.prototype?.exitFullscreen
        ? this.defaultView.Document.prototype.exitFullscreen.call(this)
        : Promise.reject(new TypeError('Document not active'));
    }
    return exitWindowedFullscreen();
  });

  overrideMethod(docProto, ['webkitExitFullscreen', 'webkitCancelFullScreen'], function webkitExitFs() {
    if (this === document) {
      exitWindowedFullscreen().catch(() => {});
    } else {
      this.defaultView?.Document?.prototype?.webkitExitFullscreen?.call(this);
    }
  });

  function getDocFullscreenElement() {
    if (this !== document) {
      const desc = this.defaultView
        ? getOwnPropertyDescriptor(this.defaultView.Document.prototype, 'fullscreenElement')
        : null;
      return desc && desc.get ? desc.get.call(this) : null;
    }
    const top = topEntry();
    return top ? retarget(top.el, document) : null;
  }

  overrideGetter(docProto, ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement'], getDocFullscreenElement);
  overrideGetter(docProto, ['fullscreenEnabled', 'webkitFullscreenEnabled', 'webkitFullScreenKeyboardInputAllowed'], () => true);
  overrideGetter(docProto, ['fullscreen', 'webkitIsFullScreen'], function isFullscreen() {
    return Boolean(getDocFullscreenElement.call(this));
  });

  function rewriteQueryArg(selector) {
    if (typeof selector === 'string' && FULLSCREEN_PSEUDO_RE.test(selector)) {
      return rewriteFullscreenSelector(selector);
    }
    return selector;
  }

  overrideMethod(elemProto, ['matches'], function matches(selector) {
    return apply(origMatches, this, [rewriteQueryArg(selector)]);
  });
  if (origWebkitMatchesSelector) {
    overrideMethod(elemProto, ['webkitMatchesSelector'], function webkitMatchesSelector(selector) {
      return apply(origWebkitMatchesSelector, this, [rewriteQueryArg(selector)]);
    });
  }
  overrideMethod(elemProto, ['querySelector'], function querySelector(selector) {
    return apply(origElemQuerySelector, this, [rewriteQueryArg(selector)]);
  });
  overrideMethod(elemProto, ['querySelectorAll'], function querySelectorAll(selector) {
    return apply(origElemQuerySelectorAll, this, [rewriteQueryArg(selector)]);
  });
  overrideMethod(docProto, ['querySelector'], function querySelector(selector) {
    return apply(origDocQuerySelector, this, [rewriteQueryArg(selector)]);
  });
  overrideMethod(docProto, ['querySelectorAll'], function querySelectorAll(selector) {
    return apply(origDocQuerySelectorAll, this, [rewriteQueryArg(selector)]);
  });
  if (origShadowQuerySelector && origShadowQuerySelectorAll) {
    overrideMethod(shadowProto, ['querySelector'], function querySelector(selector) {
      return apply(origShadowQuerySelector, this, [rewriteQueryArg(selector)]);
    });
    overrideMethod(shadowProto, ['querySelectorAll'], function querySelectorAll(selector) {
      return apply(origShadowQuerySelectorAll, this, [rewriteQueryArg(selector)]);
    });
  }

  // Override ShadowRoot.prototype.fullscreenElement.
  if (origShadowFullscreenElementDesc || 'fullscreenElement' in shadowProto) {
    overrideGetter(shadowProto, ['fullscreenElement'], function fullscreenElement() {
      const top = topEntry();
      return top ? retarget(top.el, this) : null;
    });
  }
})();
