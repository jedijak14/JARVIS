# Jarvis Relay (Vercel app)

This folder is an optional, self-hosted Vercel preview of **Secure Jarvis Relay**. The UI currently uses “Jarvis Relay” as a working label; the final product name and domain have not been selected. It contains a web workspace for cloud chat, Mermaid/HTML artifacts, and desktop task submission. A Vercel project named `jarvis-relay` is linked to this repository with `cloud` as its root directory, and the PR branch has a ready preview deployment. No production deployment or environment credentials are configured yet, so chat and task APIs need the Upstash/NVIDIA values that will be added later in Vercel Settings.

## Deploy to Vercel

1. Open the existing `jarvis-relay` project, or create a separate Vercel project linked to this repository with **Root Directory** set to `cloud` (framework preset: **Other**; Node.js 22 or newer).
2. Connect an Upstash Redis database with its REST API enabled. In that Vercel project's Environment Variables, set either:
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or
   - the Vercel KV aliases `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Add the NVIDIA NIM key in Vercel Project Settings → Environment Variables as `NVIDIA_NIM_API_KEY`. The key is used only by the server-side chat function; it is never sent to the browser or desktop. Optionally set `JARVIS_CLOUD_MODEL` to a model available to that NIM key. The default is `meta/llama-3.3-70b-instruct`.
4. Deploy. Copy the resulting HTTPS origin into the desktop panel's **General → Secure Jarvis Relay** section, then select **Pair this computer**.
5. Open the deployed site, choose **Pair a desktop**, and enter the 12-character code shown by Jarvis before its 10-minute expiry. Pairing is one-time. The desktop stores two separate random credentials—the task bearer and a lock-attestation credential—in the operating system's protected secret store (macOS Keychain, Windows DPAPI, or Linux Secret Service keyring). The cloud stores only their hashes. Protect the computer's OS account and unpair promptly if you suspect either credential was exposed.
6. In the desktop's General page, explicitly **Unlock Relay** when you are ready for queued work. Jarvis starts locked after each app restart. The native host checks the OS session state; Relay also requires a fresh server-side unlock lease renewed every six seconds and expiring after 20 seconds. OS lock or sleep locks Relay and aborts a running remote task; after signing back in, explicitly unlock Relay again. If the OS lock state cannot be verified, Relay fails closed and stays locked. Queued prompts wait in Redis while the computer/app is offline or locked.

Do not paste a NIM key, Redis credential, or desktop pairing token into chat or commit it to the repository. Use Vercel's encrypted Environment Variables for cloud credentials. **Unpair this desktop** in Jarvis or remove it from the paired-desktop list in the web workspace; queued cloud tasks are canceled and in-flight task records are marked failed. A task already delivered can finish after a manual Relay lock, but an OS session lock or sleep aborts the official client's current remote task. A tool action already handed to another application may have completed before the abort; review local activity before retrying.

## What runs where

- **Web chat and artifacts:** `lib/routes/chat.js` calls NVIDIA NIM through the single catch-all Vercel function, `api/[...route].js`. That keeps the deployment under the Hobby plan's 12-serverless-function limit. The cloud chat does not control the desktop or receive desktop provider keys. Fenced `mermaid` blocks are saved as diagram artifacts; the built-in preview currently renders simple flowcharts (other Mermaid syntax remains available through View source/download). Fenced `html` blocks are previewed in a sandboxed frame with scripts and network access disabled.
- **Queued desktop work:** `lib/routes/tasks.js` stores text prompts against a paired device. The official desktop retrieves them only after its explicit Relay unlock and a native host report that the OS session is unlocked, then passes each prompt through the normal local sidecar/model/tools. The desktop's `Allow File Edits and Commands` setting still applies, and remote turns never inherit `Skip Allow prompts`; existing local confirmations and blocking safety rules remain in force. An OS lock or detected sleep stops new delivery and aborts the active remote task. Results and status return to the web task list.
- **Pairing/auth and lock lease:** one-use codes expire after 10 minutes. Web sessions use an HttpOnly, SameSite=Strict cookie. A desktop stores a task bearer and separate lock-attestation credential in the OS secret store; the cloud stores only hashes. Task polling requires both credentials and an atomic Redis check that a monotonically versioned `unlocked` assertion is fresh (20-second lease); missing, stale, locked, or out-of-order state fails closed. The native Rust host samples the OS session (CoreGraphics on macOS, the input desktop on Windows, logind `LockedHint` on Linux) and the sidecar reports its Relay switch state separately. This is app-reported attestation, not hardware-backed proof: it prevents a stolen task bearer by itself from polling, but a fully compromised desktop or theft of both credentials can forge unlock state. Older pairings must be forgotten and re-paired to add the attestation credential. Same-origin checks protect browser writes; device routes require the paired credentials.
- **Queue reliability:** tasks are leased and retried if a client disappears. Jarvis keeps a small owner-only receipt journal so it will not silently repeat a remote task after a local process restart; interrupted tasks are marked failed for review and can be queued again.

## Retention and limits

Conversations, artifacts, tasks, and paired web sessions expire after 30 days; an unused pairing code expires after 10 minutes; desktop credentials expire after one year unless the desktop is unpaired. Removing a desktop cancels its queued/in-flight tasks. This is a private single-user pairing design, not an organization/team account system. The Relay API currently accepts text tasks only; it does not send images, local files, API keys, or desktop memory to the cloud.

Web chat is an NVIDIA NIM-backed cloud model and is separate from the desktop's selected model/conversation. The desktop executes queued prompts with the provider/model already configured locally. The cloud app currently has no public signup, password login, billing, streaming responses, or cross-device transcript sync.

## Local checks

From this directory:

```bash
npm test
```

The test suite exercises the API with an in-memory Redis-compatible mock and fake model response; it does not need cloud credentials or deploy anything.
