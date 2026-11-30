# Vendored dependencies

These files are byte-for-byte copies of the published npm tarballs. They are
committed so the page has **no runtime third-party dependency**: it works when
a CDN is down, when the visitor is offline after first load, and it cannot
change behaviour without a commit to this repository.

| Package | Version | File |
| --- | --- | --- |
| `@tensorflow/tfjs` | 4.22.0 | `tf.min.js` |
| `@teachablemachine/image` | 0.8.5 | `teachablemachine-image.min.js` |

Exact SHA-384 hashes and download URLs are in [`versions.json`](./versions.json);
`test/vendor.test.js` fails if a file no longer matches its recorded hash.

Load order matters: `tf.min.js` must run first, because
`teachablemachine-image.min.js` is a webpack bundle whose `tf` import is
external and resolves to `window.tf`.

## Refreshing

```bash
npm pack @tensorflow/tfjs@4.22.0 @teachablemachine/image@0.8.5
tar xzf tfjs-4.22.0.tgz -C /tmp/tf --strip-components=1
cp /tmp/tf/dist/tf.min.js vendor/tf.min.js
# repeat for teachablemachine-image, then update versions.json
sha384sum vendor/*.min.js
npm test
```

## Known version caveat

`@teachablemachine/image@0.8.5` declares `peerDependencies: { "@tensorflow/tfjs": "1.3.1" }`
— an exact pin to the 1.x line. The pairing above (tm 0.8.5 + tfjs 4.22.0) is
what this page has been running in production, so it is frozen deliberately:
behaviour is unchanged, but the combination is not an officially supported one.
If you want the configuration Google's own Teachable Machine export snippet
uses, downgrade to `@tensorflow/tfjs@1.3.1`. Either way, pin — never `@latest`,
which is what this repo originally shipped.

## Licenses

Both packages are Apache-2.0. Their npm tarballs do not ship a standalone
LICENSE file, so the notices live where the publishers put them:

- TensorFlow.js — Apache-2.0 header at the top of `tf.min.js`.
- Teachable Machine image library — `LICENSE.teachablemachine-image.txt`,
  copied from the tarball's `dist/` directory.
