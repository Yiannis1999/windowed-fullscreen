chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'wf-fetch-css' || !Array.isArray(msg.urls)) {
    return false;
  }

  (async () => {
    const results = await Promise.all(
      msg.urls.map(async (url) => {
        try {
          if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
          const res = await fetch(url, { cache: 'force-cache', credentials: 'omit' });
          if (!res.ok) return null;
          const text = await res.text();
          if (!/full-?screen/i.test(text)) return null;
          return { url, text };
        } catch {
          return null;
        }
      })
    );
    sendResponse({ results: results.filter(Boolean) });
  })();

  return true;
});
