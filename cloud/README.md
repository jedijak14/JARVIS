# Jarvis Relay (Vercel app)

This folder is an optional, self-hosted Vercel preview of **Secure Jarvis Relay**. The UI currently uses “Jarvis Relay” as a working label; the final product name and domain have not been selected. It contains a web workspace for cloud chat, Mermaid/HTML artifacts, and desktop task submission. No matching Vercel project or live deployment has been created for this repository yet.

## Deploy to your own Vercel project

1. Create a Vercel project linked to this repository and set **Root Directory** to `cloud` (framework preset: **Other**; Node.js 22).
2. Connect an Upstash Redis database with its REST API enabled. In that Vercel project's Environment Variables, set either:
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or
   - the Vercel KV aliases `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Add the NVIDIA NIM key in Vercel Project Settings → Environment Variables as `NVIDIA_NIM_API_KEY`. The key is used only by the server-side chat function; it is never sent to the browser or desktop. Optionally set `JARVIS_CLOUD_MODEL` to a model available to that NIM key. The default is `meta/llama-3.3-70b-instruct`.
4. Deploy. Copy the resulting HTTPS origin into the desktop panel's **General → Secure Jarvis Relay** section, then select **Pair this computer**.
5. Open the deployed site, choose **Pair a desktop**, and enter the 12-character code shown by Jarvis before its 10-minute expiry. Pairing is one-time. The desktop token is a bearer credential saved in the operating system's protected secret store (macOS Keychain, Windows DPAPI, or Linux Secret Service keyring). Protect the computer's OS account and unpair the desktop promptly if you suspect that credential was exposed.
6. In the desktop's General page, explicitly **Unlock Relay** when you are ready for queued work. Jarvis starts locked after each app restart. It only polls while open and unlocked; queued prompts wait in Redis while the computer/app is offline or locked.

Do not paste a NIM key, Redis credential, or desktop pairing token into chat or commit it to the repository. Use Vercel's encrypted Environment Variables for cloud credentials. **Unpair this desktop** in Jarvis or remove it from the paired-desktop list in the web workspace; queued cloud tasks are canceled and in-flight task records are marked failed. A task already delivered to the desktop may continue locally until its run finishes or you stop it there.

## What runs where

- **Web chat and artifacts:** `api/chat.js` calls NVIDIA NIM. The cloud chat does not control the desktop or receive desktop provider keys. Fenced `mermaid` blocks are saved as diagram artifacts; the built-in preview currently renders simple flowcharts (other Mermaid syntax remains available through View source/download). Fenced `html` blocks are previewed in a sandboxed frame with scripts and network access disabled.
- **Queued desktop work:** `api/tasks.js` stores text prompts against a paired device. The official desktop retrieves them only after its explicit unlock, then passes each prompt through the normal local sidecar/model/tools. The desktop's `Allow File Edits and Commands` setting still applies, and remote turns never inherit `Skip Allow prompts`; existing local confirmations and blocking safety rules remain in force. Unlock is held in desktop-process memory, not attested by the cloud: the API authenticates the paired device credential, so anyone who steals that bearer credential can poll as that desktop even when its UI is locked. Keep it in the OS secret store and unpair if exposed. Results and status return to the web task list.
- **Pairing/auth:** one-use codes expire after 10 minutes. Web sessions use an HttpOnly, SameSite=Strict cookie; desktop credentials are hashed server-side and held locally in the OS secret store. Same-origin checks protect browser writes; device routes require the paired bearer credential.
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
