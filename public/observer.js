/*
 * Runs in the page's own world, on sites the person allowed, before the page's scripts: describes the JSON requests the
 * page itself makes. It sends no request, changes none, and reads no header value: it reports structure (names and
 * types), the status, and whether the page signed the request with a header of its own. Values stay in this page: the
 * only ones handed on are short samples the page script compares with what is on screen and drops (extension/page.ts).
 */
(() => {
  if (window.__everywhereObserver) return;
  Object.defineProperty(window, "__everywhereObserver", { value: true });
  const EVENT = "everywhere:request", MAX = 400000;
  const PRIVATE = /(^|\/)(auth|oauth2?|login|logout|signin|sign-in|signup|sign-up|sessions?|tokens?|refresh|password|2fa|mfa|otp|sso|saml|oidc|csrf)(\/|$)/i;
  const say = (detail) => {
    let u; try { u = new URL(detail.url, location.href); } catch { return; }
    if (!/^https?:$/.test(u.protocol) || PRIVATE.test(u.pathname)) return;
    document.dispatchEvent(new CustomEvent(EVENT, { detail: JSON.stringify({ ...detail, url: u.origin + u.pathname + u.search }) }));
  };
  const parse = (text) => { try { return text && text.length < MAX ? JSON.parse(text) : undefined; } catch { return undefined; } };
  const headerNames = (h) => { try { return [...new Headers(h || {}).keys()]; } catch { return []; } };
  const signed = (names) => names.some((n) => /^(authorization|x-api-key|x-auth-token|x-access-token|x-csrf-?token|x-csrftoken|x-xsrf-token)$/i.test(n));
  function report(method, url, status, names, requestText, responseText, type, started) {
    if (!/json/i.test(type || "")) return;
    const response = parse(responseText);
    if (response === undefined) return;
    say({ method: method.toUpperCase(), url: String(url), status, signed: signed(names), started, request: parse(requestText), response });
  }
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const started = Date.now(), promise = realFetch.apply(this, arguments);
    promise.then((res) => {
      const req = input instanceof Request ? input : null, body = init && typeof init.body === "string" ? init.body : null;
      const names = [...(req ? headerNames(req.headers) : []), ...headerNames(init && init.headers)], type = res.headers.get("content-type");
      if (!/json/i.test(type || "") || Number(res.headers.get("content-length") || 0) > MAX) {
        if (res.status === 204) say({ method: ((init && init.method) || (req && req.method) || "GET").toUpperCase(), url: res.url || String(req ? req.url : input), status: 204, signed: signed(names), started, request: parse(body) });
        return;
      }
      res.clone().text().then((text) => report((init && init.method) || (req && req.method) || "GET", res.url || (req ? req.url : input), res.status, names, body, text, type, started)).catch(() => {});
    }).catch(() => {});
    return promise;
  };
  const X = XMLHttpRequest.prototype, open = X.open, send = X.send, setHeader = X.setRequestHeader, state = new WeakMap();
  X.open = function (method, url) { state.set(this, { method, url: String(url), names: [] }); return open.apply(this, arguments); };
  X.setRequestHeader = function (name) { const s = state.get(this); if (s) s.names.push(String(name)); return setHeader.apply(this, arguments); };
  X.send = function (body) {
    const s = state.get(this);
    if (s) {
      const started = Date.now();
      this.addEventListener("load", () => {
        let text = null;
        try { text = this.responseType === "" || this.responseType === "text" ? this.responseText : this.responseType === "json" ? JSON.stringify(this.response) : null; } catch { /* not readable */ }
        if (this.status === 204) say({ method: s.method.toUpperCase(), url: this.responseURL || s.url, status: 204, signed: signed(s.names), started, request: parse(typeof body === "string" ? body : null) });
        else report(s.method, this.responseURL || s.url, this.status, s.names, typeof body === "string" ? body : null, text, this.getResponseHeader("content-type"), started);
      });
    }
    return send.apply(this, arguments);
  };
})();
