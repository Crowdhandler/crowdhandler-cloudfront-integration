# :vertical_traffic_light: `AWS CloudFront CrowdHandler Integration`

## See our integration guide for installation instructions.

https://support.crowdhandler.com/support/solutions/articles/80000833957-cloudfront-integration-getting-started

## Configuration: `sites.json`

All per-site settings live in `sites.json` at the repository root. webpack inlines it into the bundles, and the viewer-request function looks the request's `Host` up in it, so one build can serve any number of distributions:

```json
{
  "apiDomain": "api.crowdhandler.com",
  "unknownHost": "block",
  "defaults": { "failTrust": true, "whitelabel": true, "safetyNetSlug": null, "trustedClientIPHeader": null },
  "sites": [
    { "hosts": ["tickets.example.com", "www.example.com"], "publicKey": "<your 64-character public key>" },
    { "hosts": ["shop.example.org"], "publicKey": "<another public key>", "failTrust": false, "safetyNetSlug": "busy" }
  ]
}
```

| Field | Meaning |
|---|---|
| `apiDomain` | The CrowdHandler API host, shared by every site. Normally `api.crowdhandler.com`. |
| `unknownHost` | What happens to a request whose `Host` is in no site and there is no `"*"` site. `block` (the default) answers 403 and logs it: a visitor reaching the distribution by its bare `*.cloudfront.net` name, or a host left out by mistake, can never skip the waiting room. `pass` sends it to the origin untouched and logs it; use it only if you knowingly serve unprotected hosts from the same distribution. |
| `defaults` | Settings applied to every site unless the site overrides them. |
| `sites[].hosts` | Host names this site serves. Matching ignores case and port. `"*"` makes the site the fallback for any host not listed elsewhere. |
| `sites[].publicKey` | The CrowdHandler public key for the account these hosts belong to. |
| `failTrust` | `true` lets visitors through when CrowdHandler cannot be reached; `false` sends them to the safety net. |
| `whitelabel` | `true` serves the waiting room on the site's own domain under `/ch`. |
| `safetyNetSlug` | The waiting room used when CrowdHandler cannot answer; `null` for the generic one. |
| `trustedClientIPHeader` | Lowercase name of the header carrying the visitor's IP when another proxy sits in front of CloudFront, e.g. `cf-connecting-ip`. Leave `null` unless visitors cannot reach the distribution directly. |

A host may appear in one site only. Without a `"*"` site, a request for a host that is not listed is blocked with a 403 (or passed through, with `unknownHost: "pass"`) and logged either way. `npm test` and `npm run validate-sites` check the file; `npm run package` refuses a malformed one.

The repository ships a single `"*"` site with the placeholders `CROWDHANDLER_PUBLIC_KEY` and `CROWDHANDLER_API_DOMAIN`, which the quick-launch flow replaces. See `CHANGELOG.md` for how to move an existing hand-edited install over.
