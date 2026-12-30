"use strict";

// Per-site configuration, read from sites.json at build time (webpack inlines
// the file into each bundle) and looked up per request by the Host header.
//
// One set of edge functions can therefore serve any number of distributions:
// each host maps to a CrowdHandler public key and its own settings, with
// account-wide defaults filled in for anything a site does not override.
// CloudFront forwards a request only when its Host is one of the
// distribution's aliases OR the distribution's own *.cloudfront.net name, so
// an unlisted Host is either a misconfiguration or a visitor reaching the
// distribution directly, around the alias. Neither may skip the queue.
//
//   {
//     "apiDomain": "api.crowdhandler.com",
//     "unknownHost": "block",
//     "defaults": { "failTrust": true, "whitelabel": true, "safetyNetSlug": null, "trustedClientIPHeader": null },
//     "sites": [
//       { "hosts": ["tickets.example.com", "www.example.com"], "publicKey": "<64 hex>" },
//       { "hosts": ["shop.example.org"], "publicKey": "<64 hex>", "failTrust": false, "safetyNetSlug": "busy" }
//     ]
//   }
//
// A host may appear in one site only. A site whose hosts include "*" is the
// fallback for any host not listed elsewhere. Without one, a request for an
// unknown host is answered according to unknownHost: "block" (the default)
// returns 403 and logs it, so a request for the bare cloudfront.net name or
// for a host left out of the file by mistake can never bypass the waiting
// room; "pass" sends it to the origin untouched and logs it, for operators
// who knowingly serve unprotected hosts from the same distribution.
//
// The whole file is validated when the module loads. A malformed file fails
// the build's tests and, if it somehow shipped, fails every invocation loudly
// rather than silently running the queue with the wrong settings.

const PUBLIC_KEY_RE = /^[0-9a-f]{64}$/;
const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const HOST_RE = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
const SLUG_RE = /^[A-Za-z0-9_-]+$/;
const HEADER_RE = /^[a-z0-9-]+$/;
const WILDCARD = "*";
const UNKNOWN_HOST_POLICIES = ["block", "pass"];
const DEFAULT_UNKNOWN_HOST = "block";
// The repository's sites.json ships these two placeholders. They are replaced
// with the customer's values either before packaging (generateLaunch.js) or
// AFTER it, inside the built viewerRequest bundle, by the hosted quick-launch
// service and the update script, both of which replace the FIRST occurrence
// of each placeholder in the bundled file. The bundle must therefore contain
// each placeholder text exactly once: in the inlined sites.json. So the
// strings are assembled here rather than written out, and test/edge.test.js
// pins the count in a built bundle.
const PLACEHOLDERS = { publicKey: ["CROWDHANDLER", "PUBLIC", "KEY"].join("_"), apiDomain: ["CROWDHANDLER", "API", "DOMAIN"].join("_") };

// Every setting a site may carry, with how it is checked. Anything else in a
// site or in defaults is a typo and is refused.
const SETTINGS = {
  // false sends visitors who could not check in to the safety net; true lets them through.
  failTrust: (v) => (v === true || v === false ? null : "must be true or false"),
  // true serves the waiting room on the site's own domain under /ch.
  whitelabel: (v) => (v === true || v === false ? null : "must be true or false"),
  // The waiting room to use when CrowdHandler cannot answer; null for the generic one.
  safetyNetSlug: (v) => (v === null || (typeof v === "string" && SLUG_RE.test(v)) ? null : "must be null or letters, digits, _ and -"),
  // Lowercase name of the header carrying the visitor's IP when another proxy sits in front.
  trustedClientIPHeader: (v) => (v === null || (typeof v === "string" && HEADER_RE.test(v)) ? null : "must be null or a lowercase header name"),
};
const BUILTIN_DEFAULTS = { failTrust: true, whitelabel: true, safetyNetSlug: null, trustedClientIPHeader: null };

class SitesConfigError extends Error {}

function fail(path, message) {
  throw new SitesConfigError(`sites.json: ${path} ${message}`);
}

/** The Host header as a lookup key: lowercase, without port or trailing dot. */
function normaliseHost(host) {
  if (typeof host !== "string") return null;
  let h = host.trim().toLowerCase();
  // Only a trailing :port comes off. Anything else with a colon in it (a
  // URL, an unbracketed IPv6 literal) is left alone and fails the host check.
  h = h.replace(/:\d+$/, "");
  if (h.endsWith(".")) h = h.slice(0, -1);
  return h || null;
}

const hasOwn = (obj, name) => Object.prototype.hasOwnProperty.call(obj, name);
const isSetting = (name) => hasOwn(SETTINGS, name);

/** A configured host name (apiDomain, site hosts): lowercased, trailing dot removed; null if not a bare host name. */
function normaliseHostName(value) {
  if (typeof value !== "string") return null;
  let h = value.trim().toLowerCase();
  if (h.endsWith(".")) h = h.slice(0, -1);
  return HOST_RE.test(h) ? h : null;
}

/**
 * Check every own key of `obj` other than those in `allowed` as a setting.
 * Own keys via Object.keys, which lists a JSON "__proto__" key like any
 * other; nothing here copies operator input with Object.assign or spread,
 * as both would turn that key into a prototype assignment and lose it
 * before it could be refused. "hasOwnProperty" or "constructor" as a field
 * name is refused like any other typo, not resolved on Object.prototype.
 */
function checkSettings(obj, path, allowed = []) {
  for (const name of Object.keys(obj)) {
    if (allowed.includes(name)) continue;
    if (!isSetting(name)) {
      fail(`${path}.${name}`, `is not a setting (known: ${Object.keys(SETTINGS).join(", ")})`);
    }
    const problem = SETTINGS[name](obj[name]);
    if (problem) fail(`${path}.${name}`, problem);
  }
}

/** A fresh settings object: each known setting from `overrides` when it has it, else from `base`. */
function mergeSettings(base, overrides) {
  const out = {};
  for (const name of Object.keys(SETTINGS)) {
    out[name] = hasOwn(overrides, name) ? overrides[name] : base[name];
  }
  return out;
}

/**
 * Validate a parsed sites.json and return the lookup table:
 * { apiDomain, unknownHost, byHost: Map<host, site>, wildcard: site|null, sites: [site] }.
 * Each site is { hosts, publicKey, failTrust, whitelabel, safetyNetSlug, trustedClientIPHeader }.
 */
function compile(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) fail("", "must be a JSON object");
  for (const key of Object.keys(config)) {
    if (!["apiDomain", "unknownHost", "defaults", "sites"].includes(key)) fail(key, "is not a top-level field (known: apiDomain, unknownHost, defaults, sites)");
  }
  const unknownHost = config.unknownHost === undefined ? DEFAULT_UNKNOWN_HOST : config.unknownHost;
  if (!UNKNOWN_HOST_POLICIES.includes(unknownHost)) fail("unknownHost", `must be ${UNKNOWN_HOST_POLICIES.map((p) => `"${p}"`).join(" or ")}`);
  // A bare host name: case and a trailing dot are normalised away, but a
  // scheme, path or port is refused (the functions dial it on 443 as is).
  const apiDomain = config.apiDomain === PLACEHOLDERS.apiDomain ? config.apiDomain : normaliseHostName(config.apiDomain);
  if (apiDomain === null) {
    fail("apiDomain", "must be a bare host name such as api.crowdhandler.com (no scheme, path or port)");
  }
  const defaults = config.defaults === undefined ? {} : config.defaults;
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) fail("defaults", "must be an object");
  checkSettings(defaults, "defaults");
  const base = mergeSettings(BUILTIN_DEFAULTS, defaults);

  if (!Array.isArray(config.sites) || config.sites.length === 0) fail("sites", "must be a non-empty array");
  const byHost = new Map();
  let wildcard = null;
  const sites = config.sites.map((entry, i) => {
    const path = `sites[${i}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(path, "must be an object");
    const { hosts, publicKey } = entry;
    if (!Array.isArray(hosts) || hosts.length === 0) fail(`${path}.hosts`, "must be a non-empty array of host names");
    if (typeof publicKey !== "string" || !(publicKey === PLACEHOLDERS.publicKey || PUBLIC_KEY_RE.test(publicKey))) {
      fail(`${path}.publicKey`, "must be the 64-character CrowdHandler public key");
    }
    checkSettings(entry, path, ["hosts", "publicKey"]);
    const site = mergeSettings(base, entry);
    site.hosts = [];
    site.publicKey = publicKey;
    hosts.forEach((raw, j) => {
      if (typeof raw !== "string") fail(`${path}.hosts[${j}]`, "must be a string");
      const host = raw === WILDCARD ? WILDCARD : normaliseHost(raw);
      if (host === null || (host !== WILDCARD && !HOST_RE.test(host))) fail(`${path}.hosts[${j}]`, `"${raw}" is not a valid host name`);
      if (host === WILDCARD) {
        if (wildcard) fail(`${path}.hosts[${j}]`, 'only one site may list "*"');
        wildcard = site;
      } else {
        if (byHost.has(host)) fail(`${path}.hosts[${j}]`, `"${host}" is already listed in another site`);
        byHost.set(host, site);
      }
      site.hosts.push(host);
    });
    return site;
  });
  return { apiDomain, unknownHost, byHost, wildcard, sites };
}

/** The site for a request's Host header, or null when none is configured for it. */
function resolve(table, host) {
  const key = normaliseHost(host);
  if (key === null) return table.wildcard;
  return table.byHost.get(key) || table.wildcard;
}

// The table every handler uses. Inlined by webpack from sites.json; a bad
// file throws here, at module load.
const table = compile(require("../sites.json"));

module.exports = {
  apiDomain: table.apiDomain,
  unknownHost: table.unknownHost,
  resolve: (host) => resolve(table, host),
  // For tests and tooling.
  compile,
  resolveIn: resolve,
  normaliseHost,
  SitesConfigError,
  PLACEHOLDERS,
};
