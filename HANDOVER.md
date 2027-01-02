# HANDOVER.md — NYNM Quant (Binance USD-M Futures M15 Pro Scalping Desk)

> **Dokumen Serah Terima Teknis & Operasional Lengkap**  
> Ditulis agar AI agent berikutnya (Antigravity, Claude Code, Codex, Cursor, dll.) maupun developer manusia dapat melanjutkan proyek ini dengan cepat, akurat, tanpa mengulang riset, dan **tanpa merusak invariant quant maupun UX yang sudah tervalidasi**.

---

## 1. Ringkasan Eksekutif & Identitas Proyek

- **Nama Aplikasi:** **NYNM Quant** (`nynm-binance-m15-scanner` v1.0.0)
- **Tujuan Utama:** Dashboard analitik kuantitatif, *Paper Trading Desk* real-time, dan *Walk-Forward M15 Backtester* untuk memilih dan mengeksekusi pair **Binance USD-M Perpetual Futures** terbaik pada timeframe **M15** secara mekanis dan tanpa emosi.
- **Batasan Keamanan Ketat:**
  - **TIDAK ADA eksekusi order uang asli** dan **TIDAK ADA API key / secret Binance**.
  - 100% memakai **endpoint publik** Binance USD-M Futures (`fapi.binance.com` REST + `fstream.binance.com` WebSocket).
- **Workspace Lokal:** `c:\Projects\NYNM`
- **Repository GitHub:** `https://github.com/kireilagi98/nynm-quant` (branch utama: `main`)
- **Live Production (Netlify Auto-Deploy dari `main`):** `https://nynm-quant.netlify.app`
- **Server Lokal:**
  - Produksi (Express serving `dist/` + `/api/*`): `http://127.0.0.1:4150` (akses LAN Wi-Fi: `http://<LAN-IP>:4150`)
  - Development (Vite HMR + proxy `/api` ke `4150`): `http://localhost:5173`
- **Baseline Commit Terakhir sebelum Handover:** Diperbarui bersama fix background-tab scheduler & intra-batch WS high/low (lihat Section 10) (`main` sinkron dengan `origin/main`)
- **Lingkungan Pengembangan:**
  - OS: Windows, Shell default: **Windows PowerShell 5.1** *(hindari sintaks bash seperti `&&`, `||`, `rm -rf`, `grep`; gunakan `;` + cek `$LASTEXITCODE`)*.
  - Runtime: Node.js `v24.7.0`, npm `11.5.1`, TypeScript `5.8.3`, React `19.1.0`, Vite `6.3.2` (bundled 6.4.6), Tailwind CSS `v4.1.4`, Vitest `3.1.2`, Express `5.1.0`, TradingView `lightweight-charts` `v5.0.7`.
- **Preferensi Komunikasi Pengguna:**
  - Berkomunikasi dalam **Bahasa Indonesia** yang jelas, ringkas, dan praktis.
  - Sangat mementingkan **realisme eksekusi Binance Futures** (fee Maker/Taker, slippage SL, funding 8 jam, isolated liquidation), **transparansi sinyal** (tahu persis kenapa pair lolos atau ditahan), dan **tampilan bersih responsif** (PC + HP/PWA).

---

## 2. Arsitektur Sistem & Mode Hybrid

NYNM Quant dirancang dengan **arsitektur isomorfik (*pure TypeScript shared core*)** sehingga mesin quant 6 pilar, scanner, paper trading, dan backtester yang sama persis dapat berjalan baik di **Node.js (Express lokal)** maupun **langsung di browser (Netlify statis HTTPS)**.

```text
                  ┌──────────────────────────────────────────────┐
                  │         React 19 + Vite + Tailwind v4        │
                  │  App.tsx · ScannerTable · AnalystDrawer ·    │
                  │  PairChart · PaperTerminal · TopBar · PWA    │
                  └──────────────┬──────────────────┬────────────┘
                                 │                  │
        REST (Scan / Chart / BT) │                  │ Live 1s Ticks (0 REST weight)
                                 ▼                  ▼
                  ┌──────────────────────┐   ┌───────────────────────────────┐
                  │ src/services/        │   │ src/hooks/                    │
                  │   dataClient.ts      │   │   useBinanceDynamicStream.ts  │
                  └───┬──────────────┬───┘   └───────────────┬───────────────┘
          Local/LAN   │              │ Static Host           │ 1 Combined WS
      (auto-detect)   ▼              ▼ (Netlify/?mode=direct)│ (Top-N+BTC+Paper)
      ┌────────────────────┐  ┌─────────────────────────┐    ▼
      │ Express Backend    │  │ Browser Direct Scanner  │  wss://fstream.binance.com
      │ server/index.ts    │  │ shared/scannerCore.ts   │    /market/stream?streams=
      │ server/scanner.ts  │  │ shared/binanceClient.ts │    @markPrice@1s + @kline_15m
      │ server/binance.ts  │  │ (Plain CORS, 0 preflight│
      │ (IPv4-first Agent) │  │  no US AWS 451 block)   │
      └─────────┬──────────┘  └────────────┬────────────┘
                │                          │
                └────────────┬─────────────┘
                             ▼
                https://fapi.binance.com/fapi/v1/* & /futures/data/*
```

### Aturan Arsitektur Wajib Dijaga
1. **`shared/*` dan `server/engine/*` HARUS bebas `node:*` imports.** Semua fungsi analitik, indikator, scanner, paper engine, dan backtester harus tetap pure TypeScript browser-safe agar build Netlify (`vite build`) selalu berhasil.
2. **Mode Hybrid di `src/services/dataClient.ts`:**
   - Pada host lokal/LAN (`localhost`, `127.0.0.1`, `192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`), aplikasi memanggil Express backend (`/api/scan`, `/api/pair/:symbol/chart`).
   - Pada host statis publik (seperti Netlify) atau bila URL diberi `?mode=direct` (atau jika `/api/*` mengembalikan 404/HTML), aplikasi otomatis beralih ke `browserScanner` yang memanggil `https://fapi.binance.com` langsung dari browser pengguna.
   - **Alasan kritis tidak memakai Netlify Functions:** AWS `us-east-1` terkena geo-block `HTTP 451` dari Binance, sedangkan browser pengguna di Indonesia/SG dapat mengakses `fapi.binance.com` langsung karena seluruh endpoint publik Binance mengembalikan `Access-Control-Allow-Origin: *`.
   - **Jangan tambah header kustom** di `browserTransport` (`src/services/dataClient.ts`) agar request tetap berupa CORS *Simple Request* (0 `OPTIONS` preflight).
3. **Binance Futures WebSocket Route Split (`/market/stream`):**
   - Binance USD-M Futures telah memecah WebSocket menjadi 3 rute: `/public` (orderbook/bookTicker), `/market` (`markPrice@1s`, `kline`, `ticker`, `aggTrade`), dan `/private`.
   - Endpoint lama `wss://fstream.binance.com/stream?streams=...` **masih membuka TCP/WS (`onopen` sukses) tetapi diam-diam mengirim 0 pesan untuk `markPrice@1s`!**
   - **WAJIB tetap memakai:** `wss://fstream.binance.com/market/stream?streams=<sym1>@markPrice@1s/...`.

---

## 3. Peta Lengkap File Proyek (File Inventory)

### A. Core Shared Engine (`shared/` & `server/engine/`) — Browser & Node Safe
| File | Tanggung Jawab |
| :--- | :--- |
| `shared/types.ts` | Tipe domain utama: `Candle`, `Direction`, `Grade`, `SetupArchetype`, `SignalProvenance`, `QualityGate`, `PillarScore`, `PairAnalysis` (termasuk `latestBar`), `TradePlan`, `LockedTradePlan`, `ScanResponse`, `PairDetailChartResponse`. |
| `shared/binanceClient.ts` | Client Binance USD-M transport-agnostik (`createBinanceClient`, `BinanceHttpError`, `mapWithConcurrency`). Mendukung 9 endpoint publik: `exchangeInfo`, `ticker/24hr`, `premiumIndex`, `bookTicker`, `klines`, `depth`, `openInterestHist`, `takerlongshortRatio`, dan `fundingRate` historis. |
| `shared/scannerCore.ts` | Orkestrator scanner pure TypeScript (`createScanner`): cache TTL `20s`, selalu scan `BTCUSDT` dulu sebagai benchmark, concurrency terkontrol, analisis multi-TF, peringkat skor/grade, market breadth, serta endpoint detail chart M15 + Delta/CVD + key levels. |
| `shared/paperTypes.ts` | Semua tipe Paper Trading & Walk-Forward Backtest (`PaperConfig`, `PaperOrder`, `PaperPosition`, `PaperTradeRecord`, `PaperAccountState`, `PaperAccountMetrics`, `LiveQuoteFallback`, `BacktestConfig`, `BacktestResult`). |
| `shared/paperEngine.ts` | **Single source of truth** seluruh mekanika Paper Trading & Auto-Entry: `DEFAULT_PAPER_CONFIG`, `sanitizePaperConfig`, `passesAutoEntryFilter`, `getAutoEntryStatus` (dengan `checks[]` & `failedMetrics`), `passesDirectionalExposureCap`, `computeOrderSizing` (Auto-Leverage & Manual 1–125x), `placeLimitOrder`, `cancelPendingOrder`, `closePositionMarket`, `evaluatePositionAgainstBar` (Funding 8j, Liq vs SL ordering, SL slippage, TP1 50%+BE, TP2 50%), `evaluatePendingOrderAgainstBar` (TTL, runaway TP1 miss, Maker vs Taker), `processRealtimePriceTicks` (tick WS 1 detik), dan `processLiveScanTick` (tick scan M15 + stale-HTTP guard + anti-phantom-wick). |
| `shared/backtestEngine.ts` | Mesin **Walk-Forward Historical M15 Backtest** (`runHistoricalBacktest`): mengunduh candle historis M15/H1/H4 + real `/fapi/v1/fundingRate` asli Binance, melakukan simulasi ketat bar-demi-bar tanpa *future leakage*, memakai fungsi `analyzePair`, `passesAutoEntryFilter`, `evaluatePositionAgainstBar`, dan `evaluatePendingOrderAgainstBar` yang **100% identik** dengan Live Paper Trading. |
| `server/engine/indicators.ts` | Indikator teknikal & order flow pure math: EMA, ATR(14), ADX(14), RSI(14), Kaufman Efficiency Ratio (ER), Session VWAP (reset UTC 00:00), Bollinger Band Width Percentile, Wick Noise Ratio, RVOL, Real Taker Quote Delta & CVD + deteksi *Absorption/Distribution*, OI 4-Kuadran, Orderbook Depth/OBI/Slippage `$10k`, Struktur Swing (`left=3, right=3`), BOS/CHoCH/Liquidity Sweep, Relative Strength & Korelasi/Beta vs BTC. |
| `server/engine/analyzer.ts` | Mesin skoring 6 pilar (`analyzePair`, `buildBtcBenchmark`), klasifikasi 5 arketipe setup, pembentukan Trade Plan mekanis (Limit Zone, SL struktural, TP1, TP2, Net R:R pasca fee+spread), 6 Hard Quality Gates (`evaluateQualityGates`), Signal Provenance (`FRESH`/`CONTINUATION`/`LATE`), dan generasi narasi Bahasa Indonesia. |

### B. Backend Express Lokal (`server/`)
| File | Tanggung Jawab |
| :--- | :--- |
| `server/binance.ts` | Wrapper transport Node.js untuk `shared/binanceClient.ts` dengan `dns.setDefaultResultOrder('ipv4first')` dan `https.Agent({ keepAlive: true, family: 4, maxSockets: 24 })` agar koneksi Windows ke Binance cepat & stabil. |
| `server/scanner.ts` | Binding `createScanner(serverBinanceClient, 8)`. |
| `server/index.ts` | Express server port `4150` (`HOST=0.0.0.0`): `/api/health`, `/api/scan`, `/api/pair/:symbol/chart`, JSON 404 untuk unknown `/api/*`, static serving `dist/` dengan header PWA ketat (`sw.js` `no-store`, `.webmanifest` MIME type tepat, `/assets/*` immutable 1 tahun, SPA fallback). |

### C. Frontend React UI & Hooks (`src/` & `public/`)
| File | Tanggung Jawab |
| :--- | :--- |
| `src/App.tsx` | State utama aplikasi: auto-scan (`120d`), Top-N (`16`), Vol (`$25M+`), `paperAccount` + `paperAccountRef` (atomic mutation tanpa race condition), smart `localStorage` persistence (instan untuk perubahan struktural, throttle 5d + `beforeunload` untuk markPrice), koneksi `useBinanceMarkStream`, local TTL sweep 15d, `lockedPlans`, dual-pane responsive layout, dan toast/PWA modal. |
| `src/services/dataClient.ts` | Client data hybrid (`fetchMarketScan`, `fetchPairChart`, `fetchFallbackQuotes` anti-zombie-position dengan `fetchedAt`). |
| `src/hooks/useBinanceDynamicStream.ts` | Hook WebSocket **Full Dinamis** aman rate-limit (`wss://fstream.binance.com/market/stream`, `@markPrice@1s` + `@kline_15m` untuk seluruh Top-N + BTC + Paper + Locked): 0 REST weight, 1 koneksi gabungan, 0 frame keluar, flush langsung dari `onmessage` (`~850ms`, kebal background throttling), pelacakan `high`/`low` intra-batch, event `onCandleClose` (`k.x === true`, debounced `1.8d`) untuk auto re-eval tepat saat candle M15 tutup, backoff `2d–30d` (reset hanya di `onmessage`), offline/online handler, & watchdog `25d`. |
| `src/hooks/usePwa.ts` | Lifecycle PWA: deteksi standalone/iOS/LAN HTTP, `beforeinstallprompt`, registrasi `/sw.js`, deteksi update SW & 1-click `applyUpdate()`, status online/offline. |
| `src/components/TopBar.tsx` | Header sticky: ikon aplikasi, BTC regime pill, kontrol Top (`16/20/30/40`), Vol (`$15M/$25M/$50M/$100M`), Auto-refresh, tombol `Scan Live`, dan tombol Install PWA. |
| `src/components/RegimeStrip.tsx` | 4 kartu ringkasan pasar: Setup Layak (`Prime A+/A`, `B+`), Breadth M15 (Bull/Bear bar), Volatilitas & Biaya rata-rata, serta BTC MTF + bobot API `x/2400`. |
| `src/components/LockedPlansBar.tsx` | Bilah pelacak **Plan Terkunci** (status live: `WAIT LIMIT`, `AKTIF`, `HIT TP1`, `HIT TP2`, `HIT SL`). |
| `src/components/ScannerTable.tsx` | Tabel scanner desktop (`md+`) & kartu mobile (`< md`): filter `Semua`, **`● Siap Auto (N)`**, `Prime`, `B+`, arah `LONG/SHORT`, search, sort; kolom kanan **`GATE / ENTRY`** dengan **2 baris kotak LED (`G` = 6 Gates, `E` = Syarat Entry)** + status pill (`SIAP ENTRY`, `AKTIF`, `PENDING`, `⊘ ATR<0.7%`, `⊘ ADX<20`, dll.); highlight metrik hijau/amber pada baris Prime; background gradasi hijau/biru + garis kiri tebal untuk baris `SIAP ENTRY`/`AKTIF`/`PENDING`. |
| `src/components/AnalystDrawer.tsx` | Panel analisa kanan: header pair + tombol `Order Paper`, `Kunci Plan`, `Salin`, `Binance ↗`; `PairChart`; 3 tab (**Trade Plan**, **6 Pilar & Gate**, **Order Flow**). Di tab Trade Plan terdapat kartu **Syarat Auto-Entry (`x/y`)** berisi chip `✓`/`✗` tiap syarat, Trade Plan Entry/SL/TP1/TP2, Kalkulator Position Size (default Fixed SL `\$10`), dan Checklist Disiplin Pre-Entry. |
| `src/components/PairChart.tsx` | Chart TradingView `lightweight-charts` v5: candlestick M15, EMA20, EMA50, Session VWAP, panel bawah Delta/CVD, kolom spotlight vertikal + panah **`AWAL SINYAL` / `AWAL · BOS` / `AWAL · SWEEP`**, tombol fokus `▲/▼ Awal HH.mm (Xb)`, marker `SL REF` (anti-overlap 6-bar guard), garis Entry/SL/TP1/TP2 (atau Locked), dan key levels H1/PDH. |
| `src/components/PaperTerminal.tsx` | Panel bawah ala Binance Futures: header + toggle `Auto A/A+`, `Slot X/10`, pill live **`● WS Live 1d (N)` / `WS Standby`**, 6 KPI cards, panel pengaturan lipat (`Modal`, `Auto/1-125x Lev`, `Risk $`, `Max Posisi 1-30`, `TTL`, 5 pill filter disiplin Auto-Entry, skema fee `VIP0` vs `BNB -10%`), serta 4 tab (`Posisi Aktif`, `Pending Order`, `Riwayat Trade`, `Backtest Historis (M15)` + kurva Equity SVG + breakdown per pair). |
| `src/utils/format.ts` | Utilitas format harga presisi, persen, USD ringkas, jam lokal, countdown funding, dan kelas warna badge/gate. |
| `src/index.css` | Styling Tailwind v4 + font self-hosted (`IBM Plex Sans`, `JetBrains Mono`) + utilitas `.num` (`tabular-nums`), `.surface-card`, `.surface-well`. |
| `public/sw.js` | Service Worker trading-safe (`/api/*` strict network-only, HTML/manifest network-first, `/assets/*` & `/icons/*` cache-first). Versi cache & daftar precache di-stamp otomatis saat `vite build` oleh plugin di `vite.config.ts`. |
| `public/manifest.webmanifest` & `public/icons/*` | Manifest PWA (2 shortcuts: Prime & Semua) + 4 ikon PNG supersampled (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) + `favicon.svg`. |

### D. Pengujian & Konfigurasi (`tests/` & root)
| File | Tanggung Jawab |
| :--- | :--- |
| `tests/quant-engine.test.ts` | **14 unit test** indikator, order flow CVD, OI 4-kuadran, struktur market, 6 gates, dan skoring 6 pilar. |
| `tests/paper-engine.test.ts` | **14 unit test** paper engine: defaults `$150`/Auto-Lev/Max-10, sizing aman `Liq >= 1.35x SL`, konservasi saldo TP1/TP2/BE, likuidasi, cancel/manual close, Maker vs Taker, funding 8j, guard 125x/phantom-wick/zombie-pos, 5 filter disiplin + cap searah, urutan `SL_HIT` sebelum `LIQUIDATED` pada flash wick, `getAutoEntryStatus`, tick WS 1 detik, dan guard anti-stale HTTP vs WS. |
| `vite.config.ts` | Konfigurasi Vite + Tailwind + custom plugin `nynmPwaSwPlugin` (auto-stamp `dist/sw.js`). |
| `netlify.toml` | Build command `npm run build`, publish `dist`, header cache PWA/assets, SPA redirect `/* -> /index.html`. |
| `start-scanner.ps1` | Launcher cepat PowerShell untuk `npm run dev`. |

---

## 4. Metodologi Quant Engine (Ringkasan Teknis)

### 6 Pilar Skor (`server/engine/analyzer.ts`)
Semua indikator struktur dihitung pada **candle tertutup (*closed-candle discipline*)** untuk mencegah *repainting*.
1. **Struktur Multi-TF & Kualitas Tren (`22%`):** Bias H4/H1/M15, pivot swing (`3,3`), BOS/CHoCH/Sweep, Kaufman ER, ADX(14).
2. **Order Flow (Real CVD) & Derivatif (`22%`):** Real Taker Quote Delta/CVD (`takerBuyQuoteVol`), *Bullish Absorption / Bearish Distribution*, OI 4-Kuadran (`NEW_LONGS`, `NEW_SHORTS`, `SHORT_COVERING`, `LONG_LIQUIDATION`), Taker Buy/Sell Ratio, Funding crowding.
3. **Likuiditas & Mikrostruktur Orderbook (`18%`):** Bid-ask spread (bps), kedalaman ±0.25% (`Bid/Ask Depth`), OBI, slippage sweep `$10k`, volume 24j, RVOL M15.
4. **Volatilitas & Efisiensi Fee (`16%`):** ATR(14)% M15, Fee+Spread Drag % terhadap 1R, Wick Stop-Hunt Ratio, BB Squeeze Percentile.
5. **Timing Entry, Session VWAP & Anti-Chase (`12%`):** Jarak ke EMA20 & Session VWAP (UTC 00:00) dalam ATR, headroom RSI(14).
6. **Relative Strength & Rezim BTC (`10%`):** RS 1h/4h vs `BTCUSDT`, korelasi, beta, dan penyesuaian rezim BTC (`TRENDING_UP`, `TRENDING_DOWN`, `VOLATILE_CHOP`, `CALM_RANGE`).

### 6 Hard Quality Gates (`evaluateQualityGates`)
1. **Likuiditas & Spread:** `PASS` bila spread `≤ 4.0 bps`, vol `≥ $25M`, depth `≥ $25k`, slip `$10k ≤ 10 bps` (`FAIL` jika `> 7.5 bps` atau slip `> 18 bps`).
2. **Volatilitas & Fee Edge:** `PASS` bila `ATR 0.30%–2.50%` & `Drag ≤ 16%` (`FAIL` jika `< 0.22%` / `> 3.2%` / `Drag > 24%`).
3. **Anti-Chase / Jarak Nilai:** `PASS` bila `≤ +1.65 ATR` dari EMA20 (`FAIL` jika `> +2.35 ATR`).
4. **Kebersihan Candle (Anti Stop-Hunt):** `PASS` bila `Wick ≤ 60%` & `ER ≥ 0.18` (`FAIL` jika `> 72%` atau `ER < 0.10`).
5. **Keamanan Funding & Basis:** `PASS` bila adverse funding `≤ +3.5 bps` & `|Basis| ≤ 18 bps` (`FAIL` jika `> +7.0 bps` atau `|Basis| > 30 bps`).
6. **Konfluensi Higher Timeframe:** `PASS` bila H1 searah & H4 tidak melawan (`FAIL` jika melawan H4+H1 tanpa absorpsi order flow).

**Aturan Grading:**
- `1 FAIL` → skor dikunci maks `61`, grade mentok `C`/`AVOID` (`cappedByGate = true`).
- `≥ 2 FAIL` → skor dikunci maks `46`, grade `AVOID`.
- **`A+`:** `0 FAIL`, `≤ 1 WARN` (`≥ 5/6 PASS`), skor `≥ 81`, `Net R:R ≥ 1.65`.
- **`A`:** `0 FAIL`, `≤ 2 WARN` (`≥ 4/6 PASS`), skor `≥ 72`, `Net R:R ≥ 1.50`.
- **`B`:** `0 FAIL`, skor `≥ 62`. **`C`:** skor `≥ 50`.

---

## 5. Strategi Paper Trading, Backtest & Temuan Empiris (JANGAN DIREGRESI!)

### Default Konfigurasi Aktif (`DEFAULT_PAPER_CONFIG`)
- **Universe Scanner:** `Top 16 Pair` likuid, `Vol ≥ $25M`, Mode default **`Live WS` (Full Dinamis)** — 1× bootstrap awal lalu 100% live 1 detik via WebSocket dan auto re-eval senyap tepat saat candle M15 tutup (`:00/:15/:30/:45`), dengan opsi polling opsional `60d/120d/Manual`.
- **Modal Awal:** `150 USDT`
- **Leverage:** Mode **`AUTO`** (memilih leverage minimum per trade agar 10 slot muat di `$150`, dengan batas aman **`Liq Price >= 1.35×` jarak SL**), atau `MANUAL` bebas `1–125x`.
- **Max Posisi (Open + Pending):** `10` (bisa diketik bebas `1–30`).
- **Risiko per Trade:** `5 USDT` (sizing otomatis memperhitungkan jarak SL + fee Maker/Taker + estimasi slippage SL).
- **Grade Auto-Entry:** `A+ & A` (bisa diubah ke `A+ Saja`).
- **TTL Pending Limit:** `60 menit` (4 bar M15).
- **Skema Fee Binance USD-M:** Default `Regular VIP0` (`0.02%` Maker / `0.05%` Taker), opsi `Diskon BNB -10%` (`0.018%` / `0.045%`), `Isolated MMR = 0.5%`.

### 5 Filter Disiplin Auto-Entry (Identik 1:1 di Live Paper, Backtest, & UI `getAutoEntryStatus`)
1. `excludeBtc: true` — `BTCUSDT` dipakai sebagai kompas pasar, tidak auto-entry.
2. `requireH4Alignment: true` — wajib `h4Bias === direction` (full MTF `H4 = H1 = M15`).
3. `requireTrendEnergy: true` — wajib **`ADX(14) M15 ≥ 20`** DAN **`ATR(14) M15 ≥ 0.70%`**.
4. `requireCoreSetup: true` — hanya **`VWAP_PULLBACK`** dan **`HTF_BREAK_RETEST`** (melewati `LIQUIDITY_SWEEP`, `SQUEEZE_EXPANSION`, `MEAN_REVERSION`).
5. `maxSameDirection: 3` — maksimal 3 posisi/order searah (`LONG` atau `SHORT`) bersamaan untuk mencegah risiko korelasi BTC (*cycles* `3 / 2 / 0`).

### Temuan Forensik Empiris Kritis (DO NOT UNDO!)
- **JANGAN tambahkan blokir untuk sinyal `LATE`!** Uji forensik walk-forward membuktikan sinyal `LATE` (kelanjutan tren matang) justru memiliki WR `~50%`, sedangkan `FRESH 1–3b` hanya `16.7%` karena banyak *fakeout* M15.
- **JANGAN turunkan ambang default `ATR >= 0.70%`!** Zona `ATR 0.40%–0.65%` terbukti secara empiris sebagai *dead-chop trap* (WR `21.6%`, PF `0.48`, rugi `-$73.62`). Setelah kombinasi 5 filter di atas diterapkan pada konfigurasi `Top 16 · Max 10 · Auto Lev`, hasil backtest membaik dari DD `-40.5%` / PF `1.20` menjadi **`+$96` (+64%), WR ~50%, PF `1.90–2.02`, DD `-13.5% s/d -15.5%`, `0` likuidasi**.
- **Aturan Exit TP1 → BE → TP2:**
  - Saat menyentuh **TP1**: tutup **50%** posisi di harga TP1 (Limit/Maker `0.02%`, 0 slip), lepas 50% margin, dan geser SL sisa 50% ke **Break-Even+ (`BE`)** yang menutup `entryFee + takerFee + estimasi slippage + 0.02%` (dibatasi maksimal 25% jarak menuju TP1).
  - Sisa 50% *runner* berjalan ke **TP2** (Limit/Maker) atau pulang di **BE** (`TP1_BE`, tetap profit bersih). Guard konservatif: jika TP1 & TP2 tersentuh di candle yang sama, TP2 hanya dianggap tercapai jika `bar.close` juga bertahan melewati TP2.
- **Urutan Eksekusi Fisik Binance (`evaluatePositionAgainstBar`):**
  1. Settlement **Funding 8 jam** (`00:00 / 08:00 / 16:00 UTC`)
  2. **Liquidation vs Stop Loss** (Liq hanya mendahului SL jika `liqBeforeSl || gappedPastLiq || !hitSl`; pada flash wick, jika SL lebih dekat daripada Liq maka **SL_HIT** dieksekusi dulu!)
  3. **Stop Loss / BE** (dengan adverse slippage Stop-Market `1.5–12 bps` + fee Taker)
  4. **TP1 (50% + BE)** → **TP2 (50%)**
- **Cooldown pasca-tutup:** `30 menit` (`COOLDOWN_AFTER_CLOSE_MS`) per simbol setelah posisi ditutup (`SL_HIT`, `TP1_BE`, `TP2_HIT`, `MANUAL_CLOSE`, `LIQUIDATED`). Order `EXPIRED` / `CANCELLED` tidak memicu cooldown.

---

## 6. Mekanisme Real-Time WebSocket & Penjaga Stabilitas

1. **Stream WebSocket (`src/hooks/useBinanceMarkStream.ts`):**
   - URL: `wss://fstream.binance.com/market/stream?streams=<sym1>@markPrice@1s/...`
   - Hanya berlangganan simbol di `openPositions` + `pendingOrders` (di-memoize via primitive sorted string `paperStreamSymbolsKey` agar tick harga tiap detik **tidak pernah memicu reconnect**).
   - **0 REST API weight**, maksimal **1 koneksi gabungan**, **0 frame kontrol keluar**, langsung tutup (`WS Standby`) bila kosong.
   - Debounce perubahan simbol `600ms`, flush batch terkoalesensi `750ms` **langsung dari `socket.onmessage`** (kebal throttling `setInterval` pada tab background Brave/Chrome!), pelacakan `high`/`low` intra-batch agar sentuhan Limit/TP/SL singkat tidak pernah tertimpa, backoff reconnect `2s → 4s → 8s → 16s → 30s` (+ jitter) yang hanya di-reset saat pesan `markPriceUpdate` valid benar-benar masuk, watchdog soket hening `20s`, serta listener `online` & `offline`.
   - **Wall-Clock Auto-Refresh (`src/App.tsx`):** Menggunakan `nextRefreshAtRef` berbasis `Date.now()` (bukan `prev - 1` yang melar jadi 2 jam di tab background) + trigger otomatis pada `visibilitychange` maupun saat tick WS masuk.
2. **Anti-Race Condition & Clock-Skew Guard:**
   - Semua mutasi `paperAccount` di `src/App.tsx` memperbarui `paperAccountRef.current` secara sinkron agar tick WS, HTTP scan, dan aksi manual pengguna tidak pernah saling menimpa.
   - Semua timestamp evaluasi (`bar.time`) memakai `Date.now()` lokal (bukan `msg.data.E` Binance) agar perbedaan jam OS tidak merusak TTL/funding.
   - `processLiveScanTick` memeriksa `snapshotTime`, `analyzedAt`, `fetchedAt`, dan `lastUpdatedAt` sehingga respons HTTP scan yang lambat/ter-cache **tidak pernah menimpa tick WS yang lebih baru** atau memicu SL palsu.
   - `localStorage` disimpan instan setiap ada perubahan struktural (fill/close/order/config/wallet), sedangkan update markPrice-only di-throttle tiap `5 detik` + `beforeunload` flush.

---

## 7. Daftar Kunci `localStorage` & Perilaku Multi-Browser

| Key | Isi |
| :--- | :--- |
| `nynm_paper_account_v1` | State penuh akun Paper Trading (`config`, `walletBalance`, `openPositions`, `pendingOrders`, `history`, `symbolCooldownUntil`, `peakEquity`, `maxDrawdownPct`). |
| `nynm_paper_cfg_v2` | Flag migrasi satu kali (`'1'`) agar akun lama otomatis bermigrasi ke default `maxPositions: 10` & `leverageMode: 'AUTO'`. |
| `nynm_locked_plans_v1` | Record Plan Terkunci (`LockedTradePlan`) per simbol. |
| `nynm_risk_mode` | `'USD'` (default) atau `'PCT'`. |
| `nynm_risk_usd` | Default SL tetap di kalkulator kanan (`10`). |
| `nynm_equity_usdt` | Modal kalkulator kanan (`1000`). |
| `nynm_risk_pct` | Risiko persen kalkulator kanan (`1`). |
| `nynm_leverage` | Leverage kalkulator kanan (`5`). |

> **Catatan Penting:** Karena `localStorage` terisolasi per browser dan per origin (`http://127.0.0.1:4150` ≠ `https://nynm-quant.netlify.app`, dan Brave ≠ Chrome ≠ browser bawaan IDE), akun Paper Trading di tiap browser berjalan independen.

---

## 8. Cara Menjalankan, Menguji, Build & Deploy

```powershell
# 1. Install dependensi (jika lingkungan baru)
npm install

# 2. Mode development (Express API :4150 + Vite HMR :5173)
npm run dev
# atau: .\start-scanner.ps1

# 3. Validasi lengkap wajib sebelum commit/push
npm run typecheck
npm test
npm run build

# 4. Mode produksi lokal (1 server tunggal serving dist/ + /api/*)
npm start
# Buka http://127.0.0.1:4150

# 5. Deploy ke Netlify (auto-deploy dari branch main)
git push origin main
```

### Invariant UI yang Wajib Dijaga Saat Mengubah Tampilan
- **Desktop `1280×820`:** `0px` horizontal overflow baik pada tabel scanner (`table.scrollWidth <= container.clientWidth`) maupun halaman (`documentElement.scrollWidth <= innerWidth`).
- **Mobile `390×844`:** `0px` horizontal overflow pada tampilan Scanner (kartu) maupun Analisa (`AnalystDrawer`).
- **Zero console errors & zero failed network requests (`status >= 400`).**
- **PWA Update:** Setiap `npm run build` otomatis men-stamp versi cache baru di `dist/sw.js`; pengguna cukup klik tombol **Perbarui** di pojok kiri bawah atau hard-reload untuk memuat bundel terbaru.

---

## 9. Bukti Validasi Terakhir (Commit `f7af4dc`)

- **`npm run typecheck` (`tsc --noEmit`):** Lulus (`0` error).
- **`npm test` (`vitest run`):** **29/29 tests passed** (`tests/quant-engine.test.ts` 14/14, `tests/paper-engine.test.ts` 15/15).
- **Fuzz & Accounting Conservation Audit (1.200 langkah acak):** Menguji kombinasi `AUTO`, `5x`, `25x`, `125x`, *flash wick* 6%, lintas funding 8 jam, tick WS 1d + scan HTTP + manual close/cancel → **`0` pelanggaran invariant**, konservasi saldo **`$0.000000` drift** pada semua mode, dan uji regresi stale-HTTP vs WS lulus.
- **`npm run build`:** Lulus (`dist/` bersih + `dist/sw.js` ter-stamp).
- **Live Browser Verification (`1280×820` & `390×844`):**
  - `WS Live 1d (4)` terverifikasi mendorong perubahan `Mark Price`, `Unrealized PnL`, dan `Equity` secara real-time dengan **`0` request REST tambahan**.
  - Kolom `GATE / ENTRY` (`G` + `E` LEDs), tab `Siap Auto (N)`, background gradasi `SIAP ENTRY`/`AKTIF`/`PENDING`, dan kartu `SYARAT AUTO-ENTRY (x/y)` terverifikasi dengan **`0px` overflow**, **`0` console error**, dan **`0` failed HTTP request**.

---

## 10. Riwayat Commit Kronologis

| Commit | Ringkasan |
| :--- | :--- |
| `f309621` | Initial commit: NYNM Quant Binance Futures M15 Scanner, 6 pilar, 6 gates, TradingView chart + awal sinyal marker, Kunci Plan, kalkulator default SL `$10`, responsive mobile, & PWA lengkap. |
| `b2d162b` | Dukungan deploy statis HTTPS (Netlify) via client Binance hybrid (`shared/binanceClient.ts`, `shared/scannerCore.ts`, `src/services/dataClient.ts`, `netlify.toml`). |
| `67c9561` | Penambahan Binance-style Paper Trading & Walk-Forward M15 Backtest Desk (`shared/paperTypes.ts`, `shared/paperEngine.ts`, `shared/backtestEngine.ts`, `PaperTerminal.tsx`). |
| `fb63093` | Deep audit #1 (9 bug): real Binance 8h funding (`/fapi/v1/fundingRate`), SL/Market adverse slippage, Maker vs Taker fill, cap margin 125x, guard phantom wick, anti-zombie fallback quotes, BE+ dinamis, history cap terpisah. |
| `717ad09` | Penambahan filter disiplin Auto-Entry awal (Altcoin-only, H4 MTF, ADX≥20 & ATR≥0.4%). |
| `eb8c0bf` | Penambahan opsi filter grade `A+ Saja` untuk Live Auto-Entry & Backtest. |
| `531823d` | Input ketik bebas untuk `Max Posisi` (`1–30`) di `PaperTerminal.tsx`. |
| `9d21845` | Peningkatan edge strategi pada `Max 10` (In-Play `ATR≥0.70%`, Core Setups `Pullback/Break`, `Maks 3 Searah`) & perbaikan urutan `SL_HIT` vs `LIQUIDATED` pada flash wick. |
| `0625d2f` | Set default ke `Top 16 Pair`, `Max Posisi 10`, dan **`Auto Leverage`** aman sesuai size (`Liq >= 1.35× SL`). |
| `91e6ad1` | Badge status Auto-Entry & alasan skip (`getAutoEntryStatus`) di tabel scanner dan drawer. |
| `40c2c23` | Filter toolbar `Siap Auto (N)`, highlight warna metrik ATR/ADX/Setup pada Prime, dan kartu checklist `SYARAT AUTO-ENTRY (x/y)` di `AnalystDrawer`. |
| `80ddb77` | Baris kotak indikator LED **`E`** (Syarat Entry) berpasangan dengan **`G`** (6 Gates) di kolom `GATE / ENTRY`, serta background gradasi baris/kartu berbeda untuk pair `SIAP ENTRY`, `AKTIF`, & `PENDING`. |
| `5db43ce` | WebSocket real-time 1 detik Binance Futures (`/market/stream`, `@markPrice@1s`) aman rate-limit + pill `WS Live 1d (N)` di Paper Desk. |
| `f7af4dc` | Deep scan #2 (6 bug): stale-HTTP vs WS 1d guard, reset backoff WS hanya di `onmessage` + listener `offline`, perbaikan `fundingPnlUsd` kartu mobile, fallback `Max Posisi 10`, sinkronisasi nominal Reset, & perbaikan JSX `<em>future leakage</em>` + countdown `<1m`. |
| `72fde1f` | Penambahan dokumen serah terima teknis lengkap `HANDOVER.md`. |
| `a55a5cb` | Perbaikan eksekusi tab background (Brave/Chrome): wall-clock `nextRefreshAt` + `visibilitychange` catch-up scan, flush WS langsung di `onmessage`, & pelacakan `high`/`low` intra-batch agar sentuhan Limit/TP/SL di tab background tidak terlewat. |
| `d349a22` | **Mode Full Dinamis WebSocket (`useBinanceDynamicStream`):** 1 soket gabungan `@markPrice@1s` + `@kline_15m` untuk Top-N + BTC + Paper + Locked; live harga BTC/tabel/drawer, live candlestick & Delta/CVD in-place di `PairChart` (`● LIVE`, 0 flicker), TopBar default `Live WS · M15 MM:SS`, serta auto re-eval senyap tepat saat candle M15 tutup (`k.x === true` + wall-clock fallback). |
| *(latest)* | Perbaikan keandalan auto-sync mode `Live WS`: tunda close M15 ke `4d` (tunggu propagasi REST Binance), update `lastScannedM15BucketRef` hanya pasca-sukses (auto-retry 30d jika gagal), silent background sync tiap 3 menit (`~2%` kuota REST) untuk menangkap OI/Taker yang rilis terlambat & pair baru masuk Top 16 (mis. `1000PEPEUSDT`) tanpa mereset `PairChart`. |

---

## 11. Keterbatasan yang Diketahui & Backlog Pengembangan Lanjutan

### Keterbatasan Jujur Saat Ini
1. **Paper Trading berbasis browser (`localStorage`):** Tidak mengevaluasi harga saat tab ditutup / komputer sleep, dan akun tidak tersinkronisasi otomatis lintas perangkat atau lintas browser.
2. **Data historis publik Binance pada Backtest:** Harga, struktur, EMA/VWAP/ATR/ADX/ER, Wick Noise, RVOL, Real Taker CVD, dan Funding Rate 8j 100% historis asli Binance; namun *orderbook depth* memakai baseline spread saat ini dan *Open Interest* historis memakai baseline netral karena batasan API publik Binance.
3. **Granularitas WebSocket:** Menggunakan `@markPrice@1s` (1 detik, Mark Price + Funding Rate) demi efisiensi CPU dan keamanan rate-limit — bukan tick milidetik `@aggTrade`.
4. **`README.md` minor drift:** Baris deskripsi Paper Desk di `README.md` masih menyebut `maksimal 3 posisi` dari versi awal (perlu disinkronkan ke `Top 16`, `Max 10`, `Auto Leverage`, dan `WS Live 1d` bila merapikan dokumentasi publik).

### Ide Pengembangan Lanjutan (Kerjakan Hanya Jika Diminta Pengguna)
- **Asisten Eksekusi Manual di Kalkulator Kanan:** Tampilkan langsung `50% Qty TP1`, `50% Qty TP2`, dan estimasi harga geser SL **`BE+`** agar pengguna yang eksekusi manual di Binance tinggal salin angka.
- **Transparansi Parsial di Riwayat Trade:** Tambahkan keterangan kecil `50% TP1 · 50% TP2` pada baris `TP2 HIT`.
- **Export / Import Akun Paper (JSON):** Memudahkan backup atau pemindahan state Paper Trading antar Brave / Chrome / HP.
- **Notifikasi Audio / Browser Notification:** Opsional bunyi halus ketika muncul pair `SIAP ENTRY`, `Limit terisi`, `TP1`, atau `TP2`.
- **Server-Side Persistence (SQLite / Backend Worker):** Jika suatu hari pengguna ingin Paper Trading tetap berjalan 24/7 meski browser ditutup (memerlukan server aktif terus-menerus, tidak bisa di Netlify statis).
- **Uji A/B Exit Mode di Backtest:** Perbandingan langsung strategi *50% TP1 + BE + 50% TP2* vs *100% langsung TP2*.
