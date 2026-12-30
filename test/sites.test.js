"use strict";
// helpers/sites.js: validation of sites.json and the per-request host lookup.
// Pure, no bundling. Run: node test/sites.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { compile, resolveIn, normaliseHost, SitesConfigError } = require("../helpers/sites");

let passed = 0;
function ok(name) { passed++; console.log(`  ok ${name}`); }
const PK_A = "a".repeat(64);
const PK_B = "b".repeat(64);
const rejects = (config, pattern) =>
  assert.throws(() => compile(config), (e) => e instanceof SitesConfigError && pattern.test(e.message), `expected a config error matching ${pattern}`);

// ---- the root file and the template -----------------------------------------
// sites.json at the repository root is the operator's to edit, so the only
// thing asserted about it is that it compiles. The quick-launch template
// (one "*" site carrying the two placeholders) is a fixture here.
{
  compile(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "sites.json"), "utf8")));
  ok("the root sites.json compiles");
}
const TEMPLATE = {
  apiDomain: "CROWDHANDLER_API_DOMAIN",
  unknownHost: "block",
  defaults: { failTrust: true, whitelabel: true, safetyNetSlug: null, trustedClientIPHeader: null },
  sites: [{ hosts: ["*"], publicKey: "CROWDHANDLER_PUBLIC_KEY" }],
};
{
  const t = compile(TEMPLATE);
  assert.strictEqual(t.apiDomain, "CROWDHANDLER_API_DOMAIN", "the placeholder is accepted as an apiDomain");
  assert.strictEqual(t.wildcard.publicKey, "CROWDHANDLER_PUBLIC_KEY", "and as a publicKey");
  assert.deepStrictEqual(
    { failTrust: t.wildcard.failTrust, whitelabel: t.wildcard.whitelabel, safetyNetSlug: t.wildcard.safetyNetSlug, trustedClientIPHeader: t.wildcard.trustedClientIPHeader },
    { failTrust: true, whitelabel: true, safetyNetSlug: null, trustedClientIPHeader: null }
  );
  // What generateLaunch.js does to the template must yield a valid single-site config.
  const garnished = JSON.parse(JSON.stringify(TEMPLATE).replace("CROWDHANDLER_PUBLIC_KEY", PK_A).replace("CROWDHANDLER_API_DOMAIN", "api.crowdhandler.com"));
  const g = compile(garnished);
  assert.strictEqual(resolveIn(g, "anything.example.com").publicKey, PK_A);
  assert.strictEqual(g.apiDomain, "api.crowdhandler.com");
  // And a half-garnished one (a placeholder left behind) is still rejected downstream of the replace.
  rejects(JSON.parse(JSON.stringify(TEMPLATE).replace("CROWDHANDLER_API_DOMAIN", "https://api.crowdhandler.com")), /apiDomain must be a bare host name/);
  ok("quick-launch template: placeholders accepted; placeholder replacement yields a valid single-site config");
}

// ---- host normalisation ---------------------------------------------------
assert.strictEqual(normaliseHost("Tickets.Example.COM"), "tickets.example.com");
assert.strictEqual(normaliseHost("tickets.example.com:443"), "tickets.example.com");
assert.strictEqual(normaliseHost("tickets.example.com."), "tickets.example.com");
assert.strictEqual(normaliseHost("  tickets.example.com "), "tickets.example.com");
assert.strictEqual(normaliseHost("[2001:db8::1]:443"), "[2001:db8::1]", "only a trailing port comes off");
assert.strictEqual(normaliseHost("https://a.example.com"), "https://a.example.com", "a URL is not shortened into a host");
assert.strictEqual(normaliseHost(""), null);
assert.strictEqual(normaliseHost(undefined), null);
ok("normaliseHost: lowercase, no port, no trailing dot");

// ---- lookup -----------------------------------------------------------------
{
  const t = compile({
    apiDomain: "api.crowdhandler.com",
    defaults: { failTrust: true, safetyNetSlug: "account-wide" },
    sites: [
      { hosts: ["tickets.example.com", "WWW.Example.com"], publicKey: PK_A },
      { hosts: ["shop.example.org"], publicKey: PK_B, failTrust: false, whitelabel: false, safetyNetSlug: null, trustedClientIPHeader: "cf-connecting-ip" },
    ],
  });
  const a = resolveIn(t, "tickets.example.com");
  assert.strictEqual(a.publicKey, PK_A);
  assert.strictEqual(resolveIn(t, "www.example.com"), a, "both hosts resolve to the same site object");
  assert.strictEqual(resolveIn(t, "TICKETS.EXAMPLE.COM:443"), a, "case and port do not matter");
  assert.deepStrictEqual({ f: a.failTrust, w: a.whitelabel, s: a.safetyNetSlug, h: a.trustedClientIPHeader }, { f: true, w: true, s: "account-wide", h: null }, "defaults fill in; built-ins behind them");
  const b = resolveIn(t, "shop.example.org");
  assert.deepStrictEqual({ f: b.failTrust, w: b.whitelabel, s: b.safetyNetSlug, h: b.trustedClientIPHeader, k: b.publicKey }, { f: false, w: false, s: null, h: "cf-connecting-ip", k: PK_B }, "a site overrides any default, including back to null");
  assert.strictEqual(resolveIn(t, "unknown.example.net"), null, "no wildcard: unknown host has no site");
  assert.strictEqual(resolveIn(t, undefined), null);
  assert.strictEqual(t.sites.length, 2);
  ok("resolve: exact host match with defaults and overrides; unknown host is null without a wildcard");
}
{
  const t = compile({ apiDomain: "api.crowdhandler.com", sites: [{ hosts: ["*"], publicKey: PK_A }, { hosts: ["special.example.com"], publicKey: PK_B }] });
  assert.strictEqual(resolveIn(t, "anything.example.com").publicKey, PK_A);
  assert.strictEqual(resolveIn(t, "special.example.com").publicKey, PK_B, "an exact entry beats the wildcard");
  assert.strictEqual(resolveIn(t, undefined).publicKey, PK_A, "no host at all falls to the wildcard");
  ok("resolve: wildcard catches everything not listed");
}

// ---- validation -------------------------------------------------------------
const base = (over) => Object.assign({ apiDomain: "api.crowdhandler.com", sites: [{ hosts: ["a.example.com"], publicKey: PK_A }] }, over);
rejects(null, /must be a JSON object/);
rejects([], /must be a JSON object/);
rejects(base({ apiDomain: "https://api.crowdhandler.com" }), /apiDomain must be a bare host name/);
rejects(base({ apiDomain: "api.crowdhandler.com/v1" }), /apiDomain must be a bare host name/);
rejects(base({ apiDomain: "api.crowdhandler.com:443" }), /apiDomain must be a bare host name/, "the functions dial 443 themselves");
rejects(base({ apiDomain: undefined }), /apiDomain/);
assert.strictEqual(compile(base({ apiDomain: "Api.CrowdHandler.COM." })).apiDomain, "api.crowdhandler.com", "case and a trailing dot are normalised, not refused");
assert.strictEqual(compile(base({ apiDomain: "api-dev.crowdhandler.com" })).apiDomain, "api-dev.crowdhandler.com");
assert.strictEqual(compile(base({ apiDomain: "10.0.0.5" })).apiDomain, "10.0.0.5", "an IP literal is a valid endpoint");
rejects(base({ sites: [] }), /sites must be a non-empty array/);
rejects(base({ sites: {} }), /sites must be a non-empty array/);
rejects(base({ extra: 1 }), /extra is not a top-level field/);
rejects(base({ unknownHost: "allow" }), /unknownHost must be "block" or "pass"/);
assert.strictEqual(compile(base({})).unknownHost, "block", "blocking unknown hosts is the default");
assert.strictEqual(compile(base({ unknownHost: "pass" })).unknownHost, "pass");
rejects(base({ defaults: [] }), /defaults must be an object/);
rejects(base({ defaults: { failtrust: true } }), /defaults\.failtrust is not a setting/);
rejects(base({ defaults: { hasOwnProperty: "missing" } }), /defaults\.hasOwnProperty is not a setting/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A, constructor: true }] }), /sites\[0\]\.constructor is not a setting/);
rejects(base({ defaults: { failTrust: "auto" } }), /defaults\.failTrust must be true or false/);
rejects(base({ sites: [{ hosts: [], publicKey: PK_A }] }), /sites\[0\]\.hosts must be a non-empty array/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: "short" }] }), /sites\[0\]\.publicKey must be the 64-character/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A, failTrust: "yes" }] }), /sites\[0\]\.failTrust must be true or false/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A, safetyNetSlug: "has space" }] }), /sites\[0\]\.safetyNetSlug/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A, trustedClientIPHeader: "CF-Connecting-IP" }] }), /sites\[0\]\.trustedClientIPHeader must be null or a lowercase header name/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A, apiDomain: "x" }] }), /sites\[0\]\.apiDomain is not a setting/);
rejects(base({ sites: [{ hosts: ["https://a.example.com"], publicKey: PK_A }] }), /sites\[0\]\.hosts\[0\] "https:\/\/a.example.com" is not a valid host name/);
rejects(base({ sites: [{ hosts: ["a.example.com", "A.EXAMPLE.COM"], publicKey: PK_A }] }), /already listed/);
rejects(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A }, { hosts: ["a.example.com"], publicKey: PK_B }] }), /sites\[1\]\.hosts\[0\] "a.example.com" is already listed in another site/);
rejects(base({ sites: [{ hosts: ["*"], publicKey: PK_A }, { hosts: ["*"], publicKey: PK_B }] }), /only one site may list "\*"/);
rejects(base({ sites: [null] }), /sites\[0\] must be an object/);
// A JSON "__proto__" key is an own property after JSON.parse; it must be refused
// at every level, not swallowed as a prototype assignment by a copy.
rejects(JSON.parse(`{"apiDomain":"api.crowdhandler.com","sites":[{"hosts":["a.example.com"],"publicKey":"${PK_A}","__proto__":{"failTrust":false}}]}`), /sites\[0\]\.__proto__ is not a setting/);
rejects(JSON.parse(`{"apiDomain":"api.crowdhandler.com","defaults":{"__proto__":{"failTrust":false}},"sites":[{"hosts":["a.example.com"],"publicKey":"${PK_A}"}]}`), /defaults\.__proto__ is not a setting/);
rejects(JSON.parse(`{"apiDomain":"api.crowdhandler.com","__proto__":{"unknownHost":"pass"},"sites":[{"hosts":["a.example.com"],"publicKey":"${PK_A}"}]}`), /__proto__ is not a top-level field/);
{
  // And a compiled site has its own copy of every setting, with no inherited surprises.
  const t = compile(base({}));
  const site = resolveIn(t, "a.example.com");
  assert.strictEqual(Object.getPrototypeOf(site), Object.prototype);
  assert.deepStrictEqual(Object.keys(site).sort(), ["failTrust", "hosts", "publicKey", "safetyNetSlug", "trustedClientIPHeader", "whitelabel"]);
}
ok("compile: every malformed shape is refused with the path to the problem");

// The same key on two sites is fine (two distributions of one account); the
// same host on two sites is not.
compile(base({ sites: [{ hosts: ["a.example.com"], publicKey: PK_A }, { hosts: ["b.example.com"], publicKey: PK_A, failTrust: false }] }));
ok("compile: one public key may back several sites");

console.log(`sites: ${passed} groups passed`);
