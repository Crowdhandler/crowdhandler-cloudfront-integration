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

**Upgrading a single-site install.** The repository's `sites.json` ships one `"*"` site with the same two placeholders the handler used to carry (`CROWDHANDLER_PUBLIC_KEY`, `CROWDHANDLER_API_DOMAIN`), so the quick-launch flow and `generateLaunch.js` keep working unchanged from the customer's side. If you edited the constants in `handlerViewerRequest.js` by hand, move those values into `sites.json`: `publicKey` onto the site, the rest either on the site or under `defaults`.

**Not changed.** The viewer-response, origin-response and origin-override functions take their values from the headers the viewer-request function sets per request, so they were already per-site. The CloudFormation template and the bundle layout on S3 are unchanged.
