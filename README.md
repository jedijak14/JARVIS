<div align="center">

<img src="docs/art/jarvis-orb.gif" width="180" alt="JARVIS, a glowing orb of light that ripples as it speaks">

<h1>Jarvis</h1>

<p><strong>Talk to your computer like Jarvis.</strong></p>

<p>It sees your screen, points, draws, clicks and calls tools, all grounded in your second brain.</p>

<p>
<img alt="Platforms" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-desktop-1f883d?style=flat-square">
<img alt="Models" src="https://img.shields.io/badge/Gemini%20%C2%B7%20Claude%20%C2%B7%20ChatGPT%20%C2%B7%20local-models-d97757?style=flat-square">
<img alt="License" src="https://img.shields.io/badge/license-AGPL--3.0-0969da?style=flat-square">
</p>

<p>⭐ Star it · <a href="https://github.com/jedijak14/JARVIS/issues">Report a bug →</a></p>

<p><a href="#install">Install</a> · <a href="#how-it-works">How it works</a> · <a href="#second-brain">Second brain</a> · <a href="#models">Models</a> · <a href="#safety">Safety</a></p>

</div>

## Install

macOS and Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/jedijak14/JARVIS/main/get.sh | bash
```

Windows (PowerShell 5.1 or 7):

```powershell
irm https://raw.githubusercontent.com/jedijak14/JARVIS/main/get.ps1 | iex
```

In a Command Prompt, the same script runs through curl.exe:

```bat
curl.exe -fsSL https://raw.githubusercontent.com/jedijak14/JARVIS/main/get.ps1 | powershell -NoProfile -ExecutionPolicy Bypass -Command -
```

Each one downloads the newest published release from **this** repo and installs it silently, per user, no admin
prompt. [v0.2.12](https://github.com/jedijak14/JARVIS/releases/latest) has the Windows installer, the Mac DMGs (Apple
silicon and Intel) and the Linux AppImage. If the newest release is missing an asset, the scripts say so and print the
build-from-source steps below instead of stopping on a 404.

Build from source instead:

```bash
git clone https://github.com/jedijak14/JARVIS.git
cd JARVIS/showcase/tauri
(cd sidecar && npm ci && npm test)
./build.sh
```

- Needs Rust, Node.js 22+, [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

## How it works

```md
# how-it-works.md

1. Hold ⌃ + ⌥ and talk
2. Jarvis reads your notes
3. It answers out loud
4. It points, draws or clicks
```

<p align="center"><img src="docs/art/jarvis-shows-you-how.gif" width="49%" alt="Jarvis rings the button to click"> <img src="docs/art/jarvis-explains.gif" width="49%" alt="Jarvis sketches an answer on screen"></p>

## Second brain

Your notes folder is the memory.

```
your-notes/
├── AGENTS.md
├── _context/
│   └── index.md
├── _raw/
├── _research/
├── projects/
│   └── index.md
└── .agents/
```

```md
# AGENTS.md

- Read _context first
- Cite _raw, never edit it
- Put outputs in _research
```

- Every chat starts with your `AGENTS.md`

## Shortcuts

```md
# shortcuts.md

talk       ⌃ + ⌥        Ctrl + Alt
highlight  ⌃ + ⌘        (Mac: hold and circle)
type       ⌥ + ⌘        Ctrl + Shift
show       ⌃ + ⌥ + S    Ctrl + Shift + S
```

## Models

```md
# models.md

- Gemini    free key, AI Studio
- Claude    subscription
- ChatGPT   subscription
- Local     Ollama, LM Studio
- Any key   NVIDIA NIM, Groq, Mistral, Together, Cerebras, SiliconFlow, Ollama Cloud, any OpenAI-compatible server
```

- Free Gemini key: [AI Studio](https://aistudio.google.com/apikey)
- Local models need tool calling and **32k+ context** for Jarvis's full toolset. Text-only models get the same
  non-visual tools as cloud models; screenshots and photo analysis are available only to vision-capable models.
- **NVIDIA NIM** is a provider of its own: pick it in the setup guide's key cards, paste a key from
  [build.nvidia.com](https://build.nvidia.com/) (free credits to start), and its models appear beside Claude's and
  Gemini's. One key covers Llama, Nemotron, DeepSeek, Qwen and the rest of its catalog.
- **Any provider with an API key**: the Model page's *Add service* takes a key for the services above, or any
  OpenAI-compatible address, and each one shows up beside Claude and Gemini with the models it serves.

## Setup, any time

First launch opens the setup guide by itself: permissions, a brain, a voice, keys, a first conversation, a second
brain. Afterwards it's a page of the panel, **Get set up**, with a checklist read from what's actually there (a model
picked, a voice installed, a key stored) and two buttons: walk the whole guide again, or jump to the step this
version added. Home offers it once per launch while a brain or a voice is still missing — "not now" quiets it for
the rest of the launch, "never ask again" for good.

## Voice

```md
# voice.md

- Kokoro       free, offline, on this computer (recommended)
- eSpeak NG    free, offline, every language
- VoiceStudio  the VoiceStudio app
- Fish Audio   key, billed per character
- Gemini       key or your Gemini sign-in
```

- **Kokoro** is the local voice Jarvis recommends: natural speech, nothing leaves the computer. The Speaking page (or
  the setup guide) sets it up in one click: jarvis fetches it from the npm registry itself, so there's no Node.js or
  npm to install first, and the model comes down once (about 90 MB). When something does stop it, the panel says
  what, not "check your internet".
- **eSpeak NG** is the fallback: tiny, offline, every language. Jarvis finds it if it's installed and shows the command
  to install it if not.
- The Model page's *Scan* finds local servers already running (Ollama, LM Studio, llama.cpp), models already on disk
  and the speech engines on this computer, and offers each one.

### Live: hands-free, on your own voice

Live is a conversation: talk, get an answer out loud, and the mic opens again by itself, so you never press a key
between turns. It runs on what you already set up, and there are two ways to do it (Speaking page, or the setup guide):

- **This voice** (default, free and unlimited): your own model and your own voice. What you say goes through the same
  brain, tools and memory as Classic, and the answer is read out in whichever voice you picked above (Kokoro runs on
  this computer). Any provider, any key, nothing metered per call and no Gemini Live quota to run out of.
- **Gemini Live**: speech to speech over one connection in one of Gemini's 30 voices. Needs a Gemini API key and its
  own quota.

Tap `⌃⌥` (Ctrl + Alt on Windows) to talk, and again to talk over the answer. Esc hangs up.

## Safety

Risky things start off. Defaults:

```jsonc
// Change them in the panel. Fixed rules can't be turned off.
{
  "allowActions": false, // file edits, commands, app control
  "skipAllow":    false, // risky steps ask you first
  "rawReadOnly":  true,  // fixed: _raw is never written
  "telemetry":    false  // fixed: nothing goes to the developer
}
```

- Desktop data goes only to the services you choose; Relay adds optional Vercel/Upstash/NVIDIA cloud handling when you self-host it ([PRIVACY.md](PRIVACY.md))

## Secure Jarvis Relay (self-hosted preview)

[`cloud/`](cloud/README.md) contains an optional Vercel web app for cloud chat, diagram/HTML artifacts, and tasks
queued for a paired desktop. A `jarvis-relay` Vercel project is linked to this repository with `cloud` as its root, and a PR preview is deployed.
No production deployment or environment credentials are configured yet, so cloud chat and task APIs need the Upstash
and NVIDIA NIM values that will be added later in Vercel Settings. The cloud model key is not stored in Jarvis or pasted into chat. The desktop's
own provider keys stay in its local protected secret store.

Pairing uses a one-time code and separate desktop task and lock-attestation credentials. A computer starts Relay locked,
and remote tasks require both the in-app Relay switch to be unlocked and a native OS session check reporting unlocked
and awake. The cloud requires a fresh short-lived unlock lease; locked, stale, or unknown session state fails closed.
Prompts wait in the cloud queue while the computer is offline or locked. This app-reported signal is not hardware-backed
and does not prove application integrity or resist a fully compromised desktop. Risky remote actions still go through
the desktop's existing permissions and local confirmation/safety gates.

## Settings

- Starters to copy into `~/Jarvis/Data/settings.json` (keys stay in the keychain): [Classic](docs/settings.classic.example.json), [Live](docs/settings.live.example.json)

---

## Credits and project lineage

Jarvis is built on top of Ken Kai's [Roamies](https://github.com/KenKaiii/Roamies) and its
[gg-framework](https://github.com/KenKaiii/gg-framework) agent framework. Roamies and gg-framework provide the
upstream foundation; they are not Jarvis's original creation, and this repository is not a ground-up reimplementation.

This project extends that foundation into the Jarvis desktop product: the Tauri application, cross-platform interface
and helpers, setup flow, provider integrations (including Claude Code and NVIDIA NIM), local-model support, safe
computer-action gates, specialist agents, scheduled jobs, skills, and connected-app integrations are developed here.
The upstream projects and their authors remain credited. Jarvis is a derivative work under [AGPL-3.0](LICENSE); keep
that license and the applicable upstream notices with redistributed copies.

- Jarvis: [jedijak14/JARVIS](https://github.com/jedijak14/JARVIS), AGPL-3.0
- Upstream foundation: Ken Kai's [Roamies](https://github.com/KenKaiii/Roamies) and
  [gg-framework](https://github.com/KenKaiii/gg-framework), AGPL-3.0
- Other licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

<sub>Art by Ken Kai. Not affiliated with Marvel, Disney or Valve. [Takedown request](https://github.com/jedijak14/JARVIS/issues)</sub>
