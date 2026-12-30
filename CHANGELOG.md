# Changelog

Releases of the CrowdHandler CloudFront integration (the four Lambda@Edge functions and the CloudFormation template). Dates are when the change reached `master`.

## Unreleased

### Per-site configuration in `sites.json` (multi-tenant builds)

The viewer-request function no longer carries its settings as constants. They live in `sites.json` at the repository root, which webpack inlines into the bundles at build time, and are looked up per request by the `Host` header. One set of functions can now serve any number of distributions, each with its own CrowdHandler public key and settings.

```json
{
  "apiDomain": "api.crowdhandler.com",
  "unknownHost": "block",
  "defaults": { "failTrust": true, "whitelabel": true, "safetyNetSlug": null, "trustedClientIPHeader": null },
  "sites": [
    { "hosts": ["tickets.example.com", "www.example.com"], "publicKey": "<64 hex>" },
    { "hosts": ["shop.example.org"], "publicKey": "<64 hex>", "failTrust": false, "safetyNetSlug": "busy" }
  ]
}
```

- `apiDomain` is shared by every site. `defaults` apply to every site; a site may override any of them.
- A host may appear in one site only. Host matching ignores case and port.
- A site whose `hosts` include `"*"` catches every host not listed elsewhere. Without one, a request for an unknown host is handled per `unknownHost`: `block` (the default) answers 403 and logs `no site configured for this host | action:block`, so a visitor reaching the distribution by its bare `*.cloudfront.net` name, or a host left out of the file by mistake, can never skip the waiting room and is never queued under another site's key; `pass` sends it to the origin untouched and logs it, for operators who knowingly serve unprotected hosts from the same distribution.
- The file is validated when the function loads and by `npm test` / `npm run validate-sites` (also run before `npm run package`). A malformed file fails the build rather than shipping.

**Upgrading a single-site install.** The repository's `sites.json` ships one `"*"` site with the same two placeholders the handler used to carry (`CROWDHANDLER_PUBLIC_KEY`, `CROWDHANDLER_API_DOMAIN`), so the quick-launch flow and `generateLaunch.js` keep working unchanged from the customer's side. If you edited the constants in `handlerViewerRequest.js` by hand, copy each value into `sites.json` as below, then run `npm test` (or `npm run validate-sites`), which names any field it cannot accept.

| Was in `handlerViewerRequest.js` | Goes in `sites.json` | Accepted values |
|---|---|---|
| `const publicKey = "…"` | `sites[0].publicKey` | the 64-character lowercase hex key |
| `const APIDomain = "…"` | `apiDomain` | a bare host name, e.g. `api.crowdhandler.com` (no `https://`, path or port) |
| `const failTrust = true/false` | `defaults.failTrust` (or on the site) | `true` or `false` |
| `const whitelabel = true/false` | `defaults.whitelabel` (or on the site) | `true` or `false` |
| `let safetyNetSlug;` or `= "…"` | `defaults.safetyNetSlug` (or on the site) | `null` when it was unset; otherwise the slug: letters, digits, `_`, `-` |
| `let trustedClientIPHeader;` or `= "…"` | `defaults.trustedClientIPHeader` (or on the site) | `null` when it was unset; otherwise the header name in lowercase, e.g. `cf-connecting-ip` |

Keep `"hosts": ["*"]` on the single site unless you want the function to refuse hosts you have not listed (see `unknownHost`). Leave the `defaults` block in place even if every value is the built-in default; an empty object is also fine. Any other field name is refused as a typo.

**Post-bundle substitution still works.** The hosted quick-launch service and the update bundle's configure script replace the two placeholders inside the already-built `viewerRequest.zip` (first occurrence of each). The built bundle carries each placeholder exactly once, in the inlined `sites.json`, and `npm test` pins that count and exercises the substituted bundle, so those flows need no change for this release.

**Not changed.** The viewer-response, origin-response and origin-override functions take their values from the headers the viewer-request function sets per request, so they were already per-site. The CloudFormation template and the bundle layout on S3 are unchanged.
