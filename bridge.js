(() => {
  'use strict';

  const REQ_EVENT = '__wf_css_req__';
  const RES_EVENT = '__wf_css_res__';
  const STYLE_EVENT = '__wf_inject_css__';

  window.addEventListener(REQ_EVENT, async (event) => {
    const detail = event?.detail;
    if (!detail || !Array.isArray(detail.urls) || detail.urls.length === 0) return;

    let results = [];
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'wf-fetch-css', urls: detail.urls });
      if (resp && Array.isArray(resp.results)) {
        results = resp.results;
      }
    } catch {
      results = [];
    }

    window.dispatchEvent(
      new CustomEvent(RES_EVENT, {
        detail: { id: detail.id, results },
      })
    );
  });

  window.addEventListener(STYLE_EVENT, (event) => {
    const css = event?.detail?.css;
    if (typeof css !== 'string' || !css) return;
    const style = document.createElement('style');
    style.setAttribute('data-wf-mirrored', '');
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  });
})();
