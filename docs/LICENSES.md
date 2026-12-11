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
| ECB euro reference rates, via Frankfurter (daily FX fallback) | ECB: free reuse with the ECB cited as source, changes stated; rates are for information only. Frankfurter: MIT code, commercial use allowed | Credits the ECB under the seasonality table, says cross rates are derived, used only when the user's broker sends none. ⚠ The ECB terms page was only read in part: confirm before launch |
| Your broker's daily prices (MetaTrader connector) | The user's own broker data | Kept per user, never shared between users |
| TradingView chart widget | TradingView's free widget terms; attribution link required | Shows "Chart by TradingView". ⚠ Paid-product use of the free widget not confirmed in writing |
| DBnomics (inflation, euro-area unemployment) | Each series keeps its original provider's licence (DBnomics legal terms; the aggregate is ODbL) | See "Macro readings via DBnomics" below |
| Forex Factory | Not licensed for commercial use | Removed |

## Macro readings via DBnomics

`src/lib/server/market/dbnomics.ts` fetches these through api.db.nomics.world (no key). DBnomics' legal terms say
each series is "subject to the same license and terms of use as its original source provider", so the licence that
counts is the originator's. Checked 2026-12-11. ✓ = read on the provider's own page that day; ⚠ = the page couldn't be
fetched (403, login redirect or language selector), so the entry is from the provider's published licence as known,
**not re-read**: confirm before launch. Show each credit wherever the inflation figure is shown.

| Economy | Series (DBnomics id) | Originator | Licence | Commercial display | Required credit | Licence page |
|---|---|---|---|---|---|---|
| USD | `BEA/NIPA-T20804/DPCERG-M`: PCE price index, turned into % y/y | U.S. Bureau of Economic Analysis | ⚠ US federal government work, public domain | Yes | "Source: U.S. Bureau of Economic Analysis" (requested, not required) | https://www.bea.gov/help/guidelines-for-citing-bea |
| EUR | `ECB/HICP/M.U2.N.000000.4D0.ANR`: euro-area HICP, % y/y | Eurostat (republished by the ECB) | ⚠ Eurostat: CC BY 4.0 (Commission Decision 2011/833/EU). ✓ The ECB's reuse policy allows free commercial reuse if the source is quoted and the figures unmodified, but not for third-party data; HICP is Eurostat's, so Eurostat's terms apply | Yes | "Source: Eurostat" | https://ec.europa.eu/eurostat/about/policies/copyright, https://www.ecb.europa.eu/stats/ecb_statistics/governance_and_quality_framework/html/usage_policy.en.html |
| GBP | `ONS/MM23/D7G7.M`: CPI annual rate, all items | Office for National Statistics | ✓ Open Government Licence v3.0 (ONS terms page); ⚠ OGL text itself not re-read | Yes | "Source: Office for National Statistics licensed under the Open Government Licence v3.0" | https://www.ons.gov.uk/help/termsandconditions |
| JPY | `STATJP/CPIm/001`: CPI all items (2020=100), turned into % y/y | Statistics Bureau of Japan (MIC) | ✓ Public Data License 1.0, compatible with CC BY 4.0; commercial use allowed; plain numbers aren't copyrighted at all | Yes | "Source: Consumer Price Index (Statistics Bureau, Ministry of Internal Affairs and Communications)", plus a note that it was edited (we compute y/y) | https://www.stat.go.jp/english/info/riyou.html |
| CHF | `OECD/DSD_PRICES@DF_PRICES_ALL/CHE.M.N.CPI.PA._T.N.GY` | Swiss FSO via the OECD | ⚠ OECD: CC BY 4.0 for its data since 2024; ⚠ FSO: free use incl. commercial, source required | Yes | "Source: OECD; Swiss Federal Statistical Office" | https://www.oecd.org/en/about/terms-conditions.html, https://www.bfs.admin.ch/bfs/en/home/fso/swiss-federal-statistical-office/terms-of-use.html |
| CAD | `OECD/DSD_PRICES@DF_PRICES_ALL/CAN.M.N.CPI.PA._T.N.GY` | Statistics Canada via the OECD | ✓ Statistics Canada Open Licence: use, publish and sell allowed; ⚠ OECD as above | Yes | "Source: Statistics Canada, Consumer Price Index, <reference date>. Reproduced and distributed on an \"as is\" basis with the permission of Statistics Canada." and "OECD" | https://www.statcan.gc.ca/en/terms-conditions/open-licence |
| AUD | `RBA/G1/GCPIAGYP`: CPI year-ended inflation | Australian Bureau of Statistics (republished by the RBA) | ✓ ABS: CC BY 4.0. ✓ The RBA's own material is CC BY 4.0 but excludes third-party data, which ABS's CC BY covers | Yes | "Source: Australian Bureau of Statistics" (and "RBA") | https://www.abs.gov.au/website-privacy-copyright-and-disclaimer, https://www.rba.gov.au/copyright/ |
| NZD | `OECD/DSD_PRICES@DF_PRICES_ALL/NZL.Q.N.CPI.PA._T.N.GY` | Stats NZ via the OECD | ⚠ Stats NZ: CC BY 4.0; ⚠ OECD as above | Yes | "Source: Stats NZ; OECD" | https://www.stats.govt.nz/about-us/copyright/ |
| EUR unemployment | `Eurostat/une_rt_m/M.SA.TOTAL.PC_ACT.T.EA21` | Eurostat | ⚠ CC BY 4.0 | Yes | "Source: Eurostat" | as Eurostat above |

Gaps found on 2026-12-11: BLS's CPI on DBnomics stopped at 2025-01 (hence BEA's PCE for the US); DBnomics' Eurostat
copies stopped in January 2026 (hence the ECB's copy of the HICP; the euro-area unemployment series is stale until
DBnomics resumes and is left out of the score until then); DBnomics has no SNB, FSO, StatCan CPI or Stats NZ, so CHF,
CAD and NZD come through the OECD, whose DBnomics copy lags months behind: CHF (to 2025-12) and NZD (to 2026-Q1) are
already too old to score, and CAD (to 2026-04) will be soon. Readings over 270 days old are never scored.

### FRED series that are OECD's (in `MACRO_SERIES`, unchanged)

`IRSTCI01{GB,JP,CH,CA,AU}M156N` (interest rates), `IR3TIB01NZM156N`, `NAEXKP01{US,GB,JP,CH,CA,AU,NZ}Q657S` (real GDP
growth) and `LRHUTTTT{GB,JP,CA}M156S` / `LRUNTTTT{CH,AU,NZ}Q156S` (unemployment) are OECD Main Economic Indicators
data that FRED republishes. ✓ FRED's own terms forbid commercial use of the FRED Services without the Bank's written
consent, allow commercial use only for series marked "Public Domain: Citation requested" or "Copyrighted: Citation
required", and keep "Copyrighted: Pre-approval required" series to non-commercial use. ⚠ The OECD has licensed its
data CC BY 4.0 since 2024, which would allow commercial display with "Source: OECD"; whether FRED tags these series
"Citation required" (fine) or "Pre-approval required" (not fine) wasn't verified, because FRED's series pages refused
the fetch. **Check each series' copyright line on FRED before launch;** if it's pre-approval, fetch the same OECD data
from the OECD (or DBnomics' OECD copy) instead. Nothing was changed.

## Images and text

The site's screenshots are of this product. No stock photos, third-party logos, testimonials or invented figures are used.
