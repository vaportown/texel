# Texel

Run the offline instrument in headless Chromium and WebKit with synthetic audio.

```sh
npm ci --ignore-scripts
npx --no-install playwright-core install chromium webkit
vlint map play-texel
vlint walk play-texel
```

Use vlint 0.9.4 and Node.js 22 or later. `npm run test:browser` runs the same assertions directly. Use the Playwright browser builds. The test refuses to open a personal browser. Keep local recordings and presets outside the checkout.

Test the embedded Mac editor on macOS with the SDK and build steps in [plugin/README.md](plugin/README.md). The offscreen host test needs a graphical login session. It opens no window and sends no audio to a device.
