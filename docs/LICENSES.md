# Licences

Everything the product ships or depends on, and whether it may be used in a commercial service. Checked 2026-11-30
from each package's own metadata (npm `package.json`, PyPI) and the model cards. Re-check when adding a dependency:
CI doesn't do it for you. This is an engineering inventory, not legal advice: have your lawyer confirm the items marked ⚠.

## The app (npm, shipped to servers and browsers)

| Package | Licence | Notes |
|---|---|---|
| next, react, react-dom, pg, zod, clsx, tailwind-merge, three, @react-three/fiber, @react-three/drei, lenis, motion, fflate, server-only | MIT | |
| @anthropic-ai/sdk, @aws-sdk/client-s3, @electric-sql/pglite, @huggingface/transformers, @mlc-ai/web-llm, lightweight-charts | Apache-2.0 | lightweight-charts asks for a link to TradingView on pages that show its charts: keep its attribution logo on |
| gsap, @gsap/react | GSAP Standard License ("no charge") | Free for commercial use since Webflow made it free for everyone; doesn't allow building a tool that competes with Webflow's visual animation builder |
| sharp's libvips binaries (pulled in by Next for images) | LGPL-3.0-or-later | Loaded as a separate library, as LGPL allows: fine unmodified |
| Fonts via `next/font/google`: Geist, Bricolage Grotesque, Manrope, Unbounded, JetBrains Mono | SIL Open Font License 1.1 | Downloaded at build time and served from the site itself |

The full tree (`node_modules`) has no GPL, AGPL, SSPL, BUSL or non-commercial licence apart from libvips above.
Development-only tools (TypeScript, ESLint, Playwright, Puppeteer, Tailwind's build) are Apache-2.0 or MIT and never shipped.

## AI models

| Model | Where it runs | Licence |
|---|---|---|
| Qwen 2.5 1.5B Instruct (WebLLM build) | The user's browser | Apache-2.0 |
| Phi-3.5 mini Instruct (WebLLM build) | The user's browser | MIT |
| all-MiniLM-L6-v2 (`npm run models`) | The server, for the coach's search | Apache-2.0 |
| Claude (Anthropic API) | Anthropic | Anthropic's commercial terms; your own API account |
| Gemini, Groq | Their services | Each user's own key under that provider's terms; nothing the product redistributes |
| OpenVoice v2 checkpoints | Voice service | MIT |
| MeloTTS English voice | Voice service | MIT |

Removed for their licences: Qwen 2.5 3B (Qwen research licence, non-commercial) and Llama 3.2 3B (Meta's community
licence, with its own attribution and usage rules). A browser choice saved before then falls back to the default.

## The voice service (Python, `services/voice`)

| Package | Licence |
|---|---|
| OpenVoice (myshell-ai, pinned commit), MeloTTS (pinned commit), FastAPI, PyTorch | MIT / MIT / MIT / BSD-3-Clause |
| uvicorn, soundfile, librosa | BSD-3-Clause / BSD-3-Clause / ISC |
| wavmark, inflect, pypinyin, cn2an, jieba, loguru, unidic, unidic-lite, fugashi, gruut | MIT |
| transformers, g2p-en, g2pkk, jamo, txtsplit, cached-path, boto3 | Apache-2.0 |
| mecab-python3 | BSD (one of its three licence options) |
| tqdm | MPL-2.0 and MIT |
| num2words | LGPL: used unmodified as a library |
| ⚠ **unidecode** | **GPL-2.0-or-later**, required by OpenVoice's and MeloTTS's text code |
| ⚠ **pykakasi** | **GPL-3.0-or-later**, required by MeloTTS's Japanese text code |

**What the two GPL packages mean.** The GPL's conditions apply when software is *distributed*. Running it on your own
server and letting people hear its output isn't distribution (the GPL isn't the AGPL), so the hosted service is
allowed. Two things would change that: giving the voice image or its code to anyone else (a customer, a reseller,
an on-premise install), or a future change to an AGPL package. If you'd rather have no copyleft at all, the fix is
small: replace `unidecode` with `anyascii` (ISC, already installed) and drop MeloTTS's unused Japanese module. Ask your lawyer.

No longer used: OpenVoice's `se_extractor` and with it `whisper-timestamped` (GPL-3.0), `openai-whisper` and
`faster-whisper`; the two projects' demos and MeloTTS's training (`gradio`, `langid`, `tensorboard`). `services/voice/tone.py` finds the speech in a recording with librosa instead.

## Data

| Source | Terms | What the product does |
|---|---|---|
| Financial Modeling Prep (prices, calendar) | ⚠ Standard plans are personal use only | **Needs FMP's commercial/display licence before launch** |
| FRED (St. Louis Fed) | FRED terms; some series belong to third parties | Shows FRED's notice; third-party series dropped, OECD and Eurostat series cited as their terms require |
| CFTC Commitments of Traders | US government work, public domain | |
| TradingView chart widget | TradingView's free widget terms; attribution link required | Shows "Chart by TradingView". ⚠ Paid-product use of the free widget not confirmed in writing |
| Forex Factory | Not licensed for commercial use | Removed |

## Images and text

The site's screenshots are of this product. No stock photos, third-party logos, testimonials or invented figures are used.
