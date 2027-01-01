# NYNM — Binance Futures M15 Pro Quant Scalping Scanner

Dashboard analitik kuantitatif untuk memindai dan menyeleksi pair **Binance USD-M Perpetual Futures** terbaik untuk scalping & intraday di timeframe **M15**, dilengkapi **6 pilar skor institusional**, **6 hard quality gates**, **chart TradingView M15 + real Taker Delta/CVD**, serta **rencana eksekusi mekanis tanpa emosi**.

## Menjalankan Dashboard

```powershell
# Opsi 1 (langsung via npm)
npm run dev

# Opsi 2 (via script PowerShell)
.\start-scanner.ps1
```

Buka browser di **`http://localhost:5173`** (API backend berjalan di `http://127.0.0.1:4150`).

Untuk mode produksi (1 server tunggal):

```powershell
npm run build
npm start
# Buka http://127.0.0.1:4150
```

## Metodologi Analitik Kuantitatif (6 Pilar)

Semua indikator struktur (Swing High/Low, BOS/CHoCH, ATR, ADX, EMA, Kaufman ER, BB Squeeze, Wick Noise) dihitung pada **candle M15/H1/H4 yang sudah tertutup (*closed-candle discipline*)** untuk menghindari sinyal *repainting*, sementara harga live & orderbook digunakan untuk spread, slippage, dan jarak zona entry.

1. **Struktur Multi-TF & Kualitas Tren (22%)**
   - Keselarasan bias H4 / H1 / M15, deteksi pivot swing (`left=3, right=3`), event BOS / CHoCH / Liquidity Sweep, ADX(14), dan **Kaufman Efficiency Ratio (ER)** untuk memisahkan tren bersih dari *chop*.
2. **Order Flow (Real CVD) & Derivatif (22%)**
   - **Taker Quote Delta & Cumulative Volume Delta (CVD)** asli dari data *taker buy quote volume* Binance Futures (termasuk deteksi *Bullish Absorption* & *Bearish Distribution*), **Taker Buy/Sell Ratio**, **Matriks Open Interest 4-Kuadran** (`New Longs`, `New Shorts`, `Short Covering`, `Long Liquidation`), serta kondisi **Funding Rate**.
3. **Likuiditas & Mikrostruktur Orderbook (18%)**
   - Live **Bid-Ask Spread (bps)**, kedalaman orderbook ±0.25% (`Bid/Ask Depth USD`), **Orderbook Imbalance (OBI)**, estimasi **Slippage Sweep \$10k (bps)**, volume 24 jam, dan **Relative Volume (RVOL M15)**.
4. **Volatilitas & Efisiensi Fee (16%)**
   - **M15 ATR(14)%** dalam zona ideal scalping (`0.30% – 2.50%`), **Fee + Spread Drag % terhadap 1R**, **Stop-Hunt Wick Noise Ratio**, serta **Bollinger Band Width Percentile (Squeeze Detector)**.
5. **Timing Entry, Session VWAP & Anti-Chase (12%)**
   - Jarak harga terhadap **Session VWAP (UTC 00:00)** dan **EMA20** dalam satuan ATR untuk mencegah FOMO mengejar candle overextended (`> 2.2 ATR`).
6. **Relative Strength & Rezim BTC (10%)**
   - **BTCUSDT** selalu dipindai lebih dulu sebagai benchmark pasar: menghitung **RS 1h/4h**, **Korelasi**, **Beta**, serta peringatan otomatis jika BTC sedang dalam rezim *Volatile Chop*.

## 6 Hard Institutional Quality Gates

Pair tidak bisa masuk grade **Prime (`A+` / `A`)** jika melanggar gerbang kualitas berikut:
- **Likuiditas & Spread**: spread ≤ 7.5 bps & slippage \$10k ≤ 18 bps.
- **Volatilitas & Fee Edge**: ATR M15 dalam rentang tradable & fee drag tidak menggerus > 24% dari 1R.
- **Anti-Chase**: tidak mengejar harga yang sudah melesat > 2.35 ATR dari EMA20.
- **Kebersihan Candle**: wick stop-hunt & Kaufman ER tidak ekstrem *choppy*.
- **Keamanan Funding**: tidak masuk searah kerumunan funding ekstrem (rawan squeeze).
- **Konfluensi HTF**: tidak melawan tren H4+H1 bersamaan tanpa konfirmasi absorpsi order flow.

## Fitur Transparansi Sinyal & Disiplin Tanpa Emosi

- **Signal Provenance & Freshness:** Menampilkan jam candle M15 acuan (`Close M15 HH:mm` beserta masa berlaku), jam & jenis pemicu struktur (`BOS`, `Liquidity Sweep`, atau `Cross EMA20`), klasifikasi kesegaran (`FRESH`, `PULLBACK`, `LATE`), serta status jarak live ke Limit Entry (`Harga di Zona Limit Entry` / `Tunggu Pullback ±X%`).
- **Marker Visual di Chart M15:** Panah penanda tepat pada candle pemicu sinyal serta titik `SL REF` pada candle swing acuan Stop Loss.
- **Kunci Plan (Active Plan Tracker):** Klik **Kunci Plan** untuk membekukan angka Entry, SL, TP1, TP2 dari scan pilihan agar tidak ikut berubah saat auto-scan berjalan, sekaligus memantau status live (*WAIT LIMIT / AKTIF / HIT TP1 / HIT TP2 / HIT SL*) di *localStorage*.
- **Kalkulator Position Size Default SL `\$10`:** Mode default *Fixed SL* (`\$5 / \$10 / \$25 / \$50`) lengkap dengan sakelar ke mode `% Modal` dan pengaman jarak likuidasi (`≤ 25x`).
- **Progressive Web App (PWA):** Dilengkapi `manifest.webmanifest`, ikon PNG lengkap (`192px`, `512px`, `maskable`, `apple-touch-icon`), serta **Service Worker** (*network-only* untuk `/api/*` agar harga live tidak pernah basi, *cache-first* untuk aset statis, fallback offline untuk shell & Plan Terkunci, dan notifikasi update otomatis).
- **Paper Trading & Backtest Desk (Layout Binance Futures):** Panel bawah khusus dengan modal default `\$150`, leverage bebas `1x–125x` (Isolated Margin + perhitungan harga likuidasi realistis), maksimal `3` posisi/order simultan, **Auto-Order Limit + TP1 (50% + geser SL ke BE) + TP2 + SL** otomatis saat muncul sinyal **Grade A / A+**, tab **Posisi Aktif / Pending Order / Riwayat Trade**, serta **Backtest Historis Walk-Forward M15** lengkap dengan kurva Equity.

## Memasang sebagai Aplikasi (PWA)

- **PC / Laptop (Chrome / Edge):** Buka `http://127.0.0.1:4150` lalu klik tombol **Install** di pojok kanan atas (atau ikon Install di bilah alamat).
- **iPhone / iPad (Safari):** Buka halaman di Safari → ketuk **Share** → **Add to Home Screen**.
- **Android (Chrome):** Jika diakses via HTTPS (mis. Tailscale / Cloudflare Tunnel / domain sendiri), tombol **Install** akan muncul otomatis sebagai aplikasi PWA penuh. Pada IP LAN HTTP lokal (`http://192.168.x.x:4150`), gunakan menu **⋮ → Tambahkan ke layar utama**.

## Deploy Statis (Netlify / Vercel / Cloudflare Pages)

NYNM mendukung **mode hybrid otomatis**:
- Saat dijalankan di PC/LAN lokal (`npm start` / `npm run dev`), aplikasi memakai backend Express lokal (`/api/scan`, `/api/pair/:symbol/chart`).
- Saat di-deploy ke host statis HTTPS seperti **Netlify** (konfigurasi siap pakai di `netlify.toml`), aplikasi otomatis menjalankan seluruh mesin analitik 6 pilar langsung dari browser ke API publik `fapi.binance.com` (CORS *simple request*, tanpa *serverless timeout*, tanpa geo-block US, sekaligus mengaktifkan PWA penuh HTTPS di Android & iOS).

## Verifikasi & Pengujian

```powershell
npm run typecheck
npm test
npm run build
```
