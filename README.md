# DROPZONE

**Move anything. Anywhere.**

DROPZONE is a free, privacy-focused, peer-to-peer wireless file-sharing web app & PWA. Files transfer directly between devices over an encrypted WebRTC `RTCDataChannel`—no cloud storage, no accounts, no ads, and no file-size limits in the protocol.

## Features

- **Direct P2P Transfer**: Encrypted WebRTC `RTCDataChannel` with 64 KB chunking and `bufferedAmountLowThreshold` backpressure.
- **Dual-Mode Pairing**:
  - **Local Hotspot (Offline)**: Zero-internet pairing using compressed `DZ1:` QR codes / pairing codes and local host ICE candidates.
  - **Standard P2P (STUN + Optional Signaling)**: 1-step 6-digit room code pairing via a lightweight WebSocket signaling server, with automatic fallback to manual QR.
- **Integrity & Safety**: SHA-256 checksum verification (`crypto.subtle`), explicit Accept/Reject approval for incoming transfers, and live progress/speed/ETA.
- **PWA Ready**: Offline asset precaching via `vite-plugin-pwa`.

## Local Setup

### 1. Frontend
```bash
npm install
npm run dev
```

### 2. Optional Signaling Server (for 1-step 6-digit pairing)
```bash
cd server
npm install
npm start
```
By default, the frontend connects to `ws://localhost:8080` in local development, or `VITE_SIGNALING_URL` in production.

## Known Browser & OS Limitations

- **HTTPS Requirement**: iOS Safari and Android Chrome require HTTPS (or `localhost`) for WebRTC, camera QR scanning, and `crypto.subtle` SHA-256 verification.
- **Offline Hotspot Usage**: A web app cannot be loaded fresh without internet unless it has been opened once online so the PWA Service Worker can cache it.
- **iOS Safari Memory & Backgrounding**: iOS Safari does not support `showSaveFilePicker`, so received files are assembled in memory as a `Blob` before downloading. Locking the screen or switching apps on iOS suspends WebRTC DataChannels (Wake Lock is requested automatically during transfers where supported).

## Deployment

- **Frontend**: Deploy the root Vite app to **Netlify** (`npm run build`, publish directory `dist`).
- **Signaling Server** (optional): Deploy `server/` to any free-tier Node host (Render, Fly.io, Railway) and set `VITE_SIGNALING_URL=wss://your-signaling-host` in Netlify environment variables.
