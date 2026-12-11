# Third-party licences

BluePeak Terminal is original work. This file records every upstream project whose
**license permits code reuse**, what we took, and how it is attributed.

Projects whose licence is **AGPL-3.0 / GPL-3.0 / unlicensed** are *not* copied from in any
form. For those we studied the idea only and wrote our own implementation. They are listed
in the "Studied, not copied" section so the provenance of the *ideas* is honest.

---

## Code actually reused

| Upstream | Licence | What we use | Where it lives |
|---|---|---|---|
| **TradingView Lightweight Charts™ v5.4.0** — https://github.com/tradingview/lightweight-charts | Apache-2.0 | The charting engine, vendored unmodified | `vendor/lightweight-charts/lightweight-charts.standalone.production.js` (licence header preserved), `vendor/lightweight-charts/LICENSE` |

Full licence texts for vendored code are kept next to the code:

- `vendor/lightweight-charts/LICENSE` — Apache License 2.0, Copyright (c) 2026 TradingView, Inc.
- `IBMPlex-OFL.txt`, `Inter-OFL.txt`, `JetBrainsMono-OFL.txt` — SIL Open Font License 1.1 for the shipped fonts.

---

## Licence audit of every repository studied

`SPDX` is the value GitHub reports; where GitHub reported `NOASSERTION` or nothing we read the
LICENSE file itself and recorded what it actually says.

| # | Repository | Licence (verified) | Copy code? | Notes |
|---|---|---|---|---|
| 1 | [OpenBB](https://github.com/OpenBB-finance/OpenBB) | Apache-2.0 (`LICENSE`: *"All files in this repository are licensed under the Apache License, Version 2.0"*) | **Yes** | Provider-abstraction idea studied; no code copied |
| 2 | [OpenTerminal](https://github.com/ErTasselli/OpenTerminal) | MIT | **Yes** | Fallback-chain + stale-while-revalidate design reimplemented from scratch |
| 3 | [SignalAtlas](https://github.com/nemo-crypto/SignalAtlas) | **None** (no LICENSE file; `package.json` has no `license` field ⇒ all rights reserved) | **No** | Ideas only: Web Worker + IndexedDB structure |
| 4 | [tradoor](https://github.com/tradoor-terminal/tradoor) | **AGPL-3.0** | **No** | Ideas only: journal metrics, server-side alerts |
| 5 | [OpenTerminalUI](https://github.com/Hitheshkaranth/OpenTerminalUI) | MIT | **Yes** | Provenance-label idea (live/delayed/cached) reimplemented |
| 6 | [profitmaker](https://github.com/suenot/profitmaker) | **MIT + Commons Clause** (`LICENSE`) | **No** | Commons Clause forbids selling/hosting the software; we do not copy it. Widget-layout idea only |
| 7 | [HyperData Terminal](https://github.com/Co-Messi/HyperData-Terminal) | Apache-2.0 | **Yes** | STALE/DRIFT self-verification idea reimplemented |
| 8 | [TradeBobbyTerminal](https://github.com/SoCloseSociety/TradeBobbyTerminal) | MIT | **Yes** | Derivatives-ribbon concept (funding/OI/liquidation layout) reimplemented |
| 9 | [open-screener](https://github.com/dalejullien/open-screener) | **AGPL-3.0** | **No** | Ideas only: forward journal, average R, profit factor |
| 10 | [CCXT](https://github.com/ccxt/ccxt) | MIT | **Yes** | Reference for exchange endpoint shapes; not bundled |
| 11 | [lightweight-charts](https://github.com/tradingview/lightweight-charts) | Apache-2.0 | **Yes** | **Vendored and used** (see above) |
| 12 | [cryptofeed](https://github.com/bmoscon/cryptofeed) | **AGPL-3.0** (verified in `LICENSE`) | **No** | Ideas only: reconnect/backfill discipline |
| 13 | [freqtrade](https://github.com/freqtrade/freqtrade) | **GPL-3.0** | **No** | Ideas only: profit-factor / drawdown reporting |
| 14 | [Crypto-Signal](https://github.com/CryptoSignal/Crypto-Signal) | MIT | **Yes** | Alert-delivery concept; no code copied |
| 15 | [ticker](https://github.com/achannarasappa/ticker) | **GPL-3.0** | **No** | Ideas only: compact watchlist |
| 16 | [cointop](https://github.com/cointop-sh/cointop) | Apache-2.0 | **Yes** | Keyboard-navigation idea; no code copied |
| 17 | [OpenTrader](https://github.com/Open-Trader/opentrader) | Apache-2.0 | **Yes** | Paper-trading concept; no code copied |
| 18 | [Ghostfolio](https://github.com/ghostfolio/ghostfolio) | **AGPL-3.0** | **No** | Ideas only: benchmark comparison |
| 19 | [rotki](https://github.com/rotki/rotki) | **AGPL-3.0** (verified `LICENSE.md`) | **No** | Ideas only: local-first privacy |
| 20 | [Jesse](https://github.com/jesse-ai/jesse) | MIT | **Yes** | Backtest metrics naming; no code copied |
| 21 | [Hummingbot](https://github.com/hummingbot/hummingbot) | Apache-2.0 | **Yes** | Nothing adopted (execution-only domain) |
| 22 | [nofx](https://github.com/NoFxAiOS/nofx) | **AGPL-3.0** | **No** | Nothing adopted |

### Copy — yes (8)
OpenBB, OpenTerminal, OpenTerminalUI, HyperData Terminal, TradeBobbyTerminal, CCXT,
lightweight-charts, Crypto-Signal, cointop, OpenTrader, Jesse, Hummingbot.

### Copy — no (10)
SignalAtlas (unlicensed), tradoor (AGPL), profitmaker (MIT + Commons Clause), open-screener
(AGPL), cryptofeed (AGPL), freqtrade (GPL), ticker (GPL), Ghostfolio (AGPL), rotki (AGPL),
nofx (AGPL).

---

## License of BluePeak Terminal itself

BluePeak Terminal remains **proprietary — all rights reserved**. Nothing in this file changes
that. Reused Apache-2.0 code keeps its own licence and notice; the combination does not
relicense the rest of the project.
