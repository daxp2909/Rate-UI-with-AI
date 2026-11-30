# Rate UI with AI

Upload a screenshot of a user interface and get an instant rating from an image
classifier trained in [Teachable Machine](https://teachablemachine.withgoogle.com/).

Everything runs in the browser with TensorFlow.js — there is no backend and
**your image is never uploaded anywhere**. The model is fetched once from
Google's model host and then cached by the browser.

## Running it locally

The page loads `app.js` as an ES module, which browsers refuse to do over
`file://`, so use the bundled static server:

```bash
npm start        # http://localhost:4173
```

`npm start` needs no dependencies and no network — it is a ~60-line Node server
in `scripts/serve.mjs`. (Opening `index.html` directly from disk will not work.)

The deployed copy lives at https://daxp2909.github.io/Rate-UI-with-AI/, served
by GitHub Pages from the repository root of `main`.

## Tests

```bash
npm install
npm test
```

71 tests across four files:

| File | Covers |
| --- | --- |
| `test/logic.test.js` | Pure helpers — argmax, ranking, size/type validation, dimension fitting, confidence wording |
| `test/ui.test.js` | The real `index.html` driven through jsdom — model lifecycle, error states, result rendering, a11y affordances, dependency hygiene |
| `test/bootstrap.test.js` | The browser auto-start path, including a `tmImage` that failed to load |
| `test/vendor.test.js` | The committed libraries load in the page's order and match their recorded SHA-384 |

The tests never touch the network and never load a real model: `createApp()`
takes `loadModel`, `decodeFile` and `toInput` as injected dependencies.

## How it works

| Path | Purpose |
| --- | --- |
| `index.html` | Markup and styles. Loads the two vendored scripts, then `app.js`. |
| `app.js` | Model lifecycle state machine, upload validation, prediction, rendering. |
| `vendor/` | Pinned TensorFlow.js + Teachable Machine bundles. See `vendor/README.md`. |
| `scripts/serve.mjs` | Zero-dependency development server. |

Behaviour worth knowing:

- **The model loads asynchronously.** The Rate button stays disabled until it
  is ready, and a failed load shows a message plus a retry button instead of
  failing silently.
- **Uploads are validated** before decoding: PNG/JPEG/WebP only, 10 MB max,
  and anything that decodes to a 0×0 image is rejected.
- **Images are downscaled** to a 1024 px longest edge before prediction, so a
  12 MP screenshot does not blow up memory on a phone.
- **All class scores are shown**, not just the winner, with a warning when the
  top class is under 60% — the rating is a hint, not a verdict.
- Class names from the model are rendered as text, verbatim.

## Using your own model

Train a model on Teachable Machine, export it, and change `MODEL_URL` at the
top of `app.js` to your model's share URL. The export must stay publicly
readable, or the app will show its "couldn't load the model" state.

## Known limitations

- This is a demo classifier, not a design review. Class balance, lighting and
  screenshot framing all move the score.
- The page requires JavaScript; there is no server-rendered fallback.
- `@teachablemachine/image@0.8.5` declares a peer dependency on
  `@tensorflow/tfjs@1.3.1`, while `vendor/` pins tfjs 4.22.0. That pairing is
  what this app has shipped with and is frozen deliberately — see
  `vendor/README.md` for the trade-off and how to switch.
