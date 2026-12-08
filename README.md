# Buoy Commander

A phone web app that replaces the Bluefruit Connect "Control Pad" for Baker Creations
"Fleet Solution" GPS buoys (firmware 9.07). Static files only: everything is in `public/`.

- iPhone/iPad: open the page in the **Bluefy** browser (Safari has no Web Bluetooth). Android: Chrome.
- Needs HTTPS (or http://localhost) for Bluetooth and GPS.

## Layout
- `public/index.html`, `public/styles.css`: UI (tabs: Map, Drive, Fleet, Pad, Log, Setup)
- `public/js/protocol.js`: Adafruit Bluefruit packets (`!B` buttons, `!L` location), line assembly, status parsing
- `public/js/ble.js`: Web Bluetooth link to the Nordic UART service, auto-reconnect
- `public/js/hub.js`: write queue + macros (Program Mode navigation confirmed by the hub's echoed text)
- `public/js/menu.js`: Program Mode option list (FW 9.07 order and the older CSMYC order)
- `public/js/sim.js`: simulated hub + 2 spokes (Connect → Simulator)
- `public/js/geo.js`: range/bearing math, declination (bundled NOAA WMM2025 via `vendor/geomagnetism.js`)
- `public/vendor/`: Leaflet 1.9.4 (BSD-2), geomagnetism 0.2.0 (Apache-2.0)

## Test
    npm install            # puppeteer-core, for the browser test only
    npm run serve          # http://localhost:8088
    node test/macros.test.mjs      # macro engine vs simulator (Node)
    node test/browser.test.mjs     # headless Chrome, simulator mode, screenshots in test/shots/

## Host
Any static host works (GitHub Pages, Netlify, Cloudflare Pages, Vercel). All paths are relative,
so it can live in a subfolder. `buoy-commander-site.zip` is `public/` zipped for drag-and-drop hosts.
