"use strict";
/* Talks to the Node server over HTTP. (The local-storage version replaces this file with local-api.js.) */
const Backend = {
  local: false,
  async call(method, url, body, token) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    let res;
    try {
      res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      const err = new Error("Cannot reach the server. Is it running?");
      err.status = 0;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty body */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || "Request failed (" + res.status + ").");
      err.status = res.status;
      throw err;
    }
    return data;
  }
};
