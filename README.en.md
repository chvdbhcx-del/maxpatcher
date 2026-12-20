<p align="right"><a href="README.md">Русский</a> · <b>English</b></p>

<p align="center"><img src="hivomax/docs/screens/icon.png" width="96" alt=""></p>

<h1 align="center">Hivo Max</h1>

<p align="center"><b>All your Max accounts in one window.</b><br>
5, 10, 20 accounts: all incoming chats in one list, auto-repeat for silent clients, auto-replies, broadcasts, statuses, labels and templates.</p>

<p align="center">
<a href="https://github.com/chvdbhcx-del/maxpatcher/releases/latest"><img src="https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=version&color=2f7cf6&labelColor=3a3f47" alt="Version"></a>
<img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?labelColor=3a3f47" alt="Windows 10 and 11">
<img src="https://img.shields.io/badge/Android-8%2B-3ddc84?labelColor=3a3f47" alt="Android 8+">
<img src="https://img.shields.io/badge/iPhone-Safari-999999?labelColor=3a3f47" alt="iPhone, Safari">
<img src="https://img.shields.io/badge/license-not%20specified-6e7681?labelColor=3a3f47" alt="License not specified">
</p>

<p align="center">
<a href="#download"><b>Download: Windows, Android, iPhone</b></a>
</p>

<p align="center">
<a href="#who-it-is-for">Who it is for</a> · <a href="#what-hivo-max-adds-to-max">Features</a> · <a href="#versions">Versions</a> · <a href="#limitations">Limitations</a> · <a href="#license">License</a>
</p>

## Download

Windows and Android are on the same release page, the links always lead to the latest build.

| | What | File | Version |
|---|---|---|---|
| **Windows** | Windows 10/11 x64 | [Download](https://github.com/chvdbhcx-del/maxpatcher/releases/latest) | ![version](https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=&color=2f7cf6) |
| **Android** | Android 8+ | [Download](https://github.com/chvdbhcx-del/maxpatcher/releases/latest) | ![version](https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=&color=2f7cf6) |
| **iPhone** | iPhone and iPad, Safari | [Your own site on Cloudflare](#iphone) | always up to date |

- **Windows** — file `HivoMax-<version>-windows-x64-setup.exe`. If SmartScreen complains: "More info" → "Run anyway". Installs without administrator rights, WebView2 Runtime is downloaded if it is missing.
- **Android** — file `HivoMax-<version>-android.apk`, allow installs from your browser or file manager. Several accounts need Android System WebView from 2024 or newer (updated in Google Play); with an older one, one account works.
- **iPhone** — Hivo Max for iPhone runs as your own site on Cloudflare. Open it in Safari → "Share" → "Add to Home Screen".

After that, Windows and Android update themselves, checking the release signature and checksum. Older builds: [all releases](https://github.com/chvdbhcx-del/maxpatcher/releases).

<p align="center"><img src="hivomax/docs/screens/desktop-main.png" width="100%" alt="Hivo Max on Windows: the Hivo rail on the left, Max chats with labels and statuses"></p>

<p align="center"><img src="hivomax/docs/screens/grid-desktop-main.png" width="100%" alt="Windows: Inbox, All chats, Broadcast, Auto-replies"></p>

<p align="center"><img src="hivomax/docs/screens/grid-phone-main.png" width="100%" alt="Android: chat, Auto-replies, Auto-repeat, Broadcast"></p>

<sub>Screenshots are in demo mode, the accounts and chats are made up. Where Max appears, it is a demo copy of its web version with made-up chats; in the app, the real one opens there. PC: 1440×900 window. Phone: 390×844 screen. Updated 20.12.2026.</sub>

## Who it is for

People who run several Max accounts at once: work and personal numbers, sales and support, shops, managers. Instead of switching between logins, you get one app where all accounts sit side by side, each already signed in.

Inside is the regular Max web version, [web.max.ru](https://web.max.ru/): chats, files, voice messages and calls work as in a browser. Hivo Max keeps several copies of it side by side, each with its own storage, and adds its own modules. You sign in as usual: with a QR code or a phone number.

## What Hivo Max adds to Max

Everything the Max web version lacks, in one list. Where a feature is not in every version, the brackets say which: **Windows**, **Android**, **iPhone**. No mark means all of them. The same modules as in [Hivo WA](https://github.com/chvdbhcx-del/whatsaihelper) and [Hivogram](https://github.com/chvdbhcx-del/hivogram-builds).

### Many accounts

- **All accounts in one window.** The account rail: color, initials, name and unread counter, order by drag and drop. Switching is instant, without reloading or signing in again. `Ctrl+K` jumps to an account by name (Windows).
- **"All chats"**: chats of all open accounts in one list, newest first; tapping opens the chat in its own account.
- **"Inbox"**: unread chats and chats with a status from all accounts in one list, filtered by status and label.
- **Sleep mode**: only the last opened accounts are loaded, the others sleep and take no memory but keep their counters. Sleeping accounts wake up briefly in turn to fetch new messages. The open account and those marked "Keep awake" never sleep.
- **Accounts do not get in each other's way**: each has its own storage and login, as if they were different browsers. A frozen account reloads by itself, the others keep working.
- **"Private messages only"** in the account menu: counter and notifications only from private chats, without groups and channels.
- **Backup** of accounts and settings to a file, one format for Windows, Android and iPhone.

### Auto-repeat

- **A reminder to a silent client.** You wrote to a new client first and they did not reply: after the set time (a day by default) your message goes once more, or your reminder text goes.
- **Only where it makes sense**: private chats with one message from you and no reply. If the client replies or you write yourself, the repeat is cancelled.
- **Carefully**: "Do not send at night", a daily limit, one repeat only. The "Waiting to repeat" list with "Repeat now" and "Don't repeat" buttons, a journal. Off by default.

<p align="center"><img src="hivomax/docs/screens/grid-desktop-repeat.png" width="100%" alt="Auto-repeat: settings, 'Waiting to repeat', repeat in a chat; auto-reply outside working hours"></p>

### Working with clients

- **"Auto-replies"** (off by default): a bot answers people in private chats from your knowledge base with your own key (OpenAI, Claude, Gemini, OpenRouter, Groq, DeepSeek and others, the service is detected from the key). What it does not know, it hands over to you and goes quiet. Pause per account and chat, a journal, a daily reply limit.
- **Auto-reply outside working hours**: for example, from 19:00 to 09:00 a client gets your text while you are offline.
- **Broadcast to a base**: one message to each person on the list who contacted you first, with text variants, pauses and limits, a CSV report. Photos and documents (Windows, Android).
- **Statuses, labels and notes** for chats: "New", "In progress", "Waiting for client", "Done", colour labels, a note about the contact and "Remind" per chat, visible only to you.
- **Templates**: type `/` in the input field, pick a template; name, date and time are filled in.

<p align="center"><img src="hivomax/docs/screens/grid-desktop-clients.png" width="100%" alt="Working with clients: chat status and labels, templates via '/', Auto-reply chats, quick jump with Ctrl+K"></p>

### Proxy, calls and privacy

- **Proxy**: SOCKS5 or HTTP with a login, on Windows also WireGuard without a driver or administrator rights — for the whole app or for any account, even before signing in to Max. On Android, one proxy for the whole app.
- **VPN and proxy pool** (Windows): load many WireGuard configs or a proxy list, each account in the pool gets its own exit and changes it by itself after the set number of days.
- **Max calls** right in the window, microphone and camera per account: "Ask", "Allow" or "Block" (Windows, Android).
- **No access to device storage**: Max pages do not see folders and files, only the files you picked yourself (Windows, Android).
- **Signed updates**: the app checks for them by itself and installs only those signed with the Hivo Max key (Windows, Android).

<p align="center"><img src="hivomax/docs/screens/grid-desktop-accounts.png" width="100%" alt="Settings, a new account with a proxy, proxy and WireGuard, calls and microphone"></p>

## Versions

### Windows

A Tauri 2 and WebView2 app: each account is a separate browser profile, the login survives a PC restart. Modules work while the app is open (it can be minimized, autostart is available). More: [hivomax/README.md](hivomax/README.md).

### Android

A Kotlin app, each account is a separate WebView profile. Works in the background, notifications about new messages per account. More: [hivomax-android/README.md](hivomax-android/README.md).

<p align="center"><img src="hivomax/docs/screens/grid-phone-android.png" width="100%" alt="Android: auto-repeat, repeat in a chat, auto-replies, broadcast, non-working hours, proxy, settings, dark theme"></p>

### iPhone

An iPhone cannot install a custom app for the Max web version, so Hivo Max for iPhone is your own site on Cloudflare Workers (the free plan is enough), protected with a password. It shows the real web.max.ru fitted to the phone screen, with the same shell and modules as Hivo WA for iPhone. More: [hivomax-ios/README.md](hivomax-ios/README.md).

## Limitations

<details>
<summary>What to know before you start</summary>

- **All clients:** Hivo Max is an unofficial client built on the Max web version. Max is a VK product, and this project is not affiliated with VK. Automatic replies, repeats and broadcasts can get an account blocked, start with small limits. If Max changes the web version, some modules may stop working until a fix.
- **Reading the screen:** unlike WhatsApp, Max has no page data to read, so the inbox, "All chats" and auto-repeat see the chats Max shows in its list. There is no chat list sorting and no broadcast "From your chats": the Max list has no phone numbers.
- **Windows:** modules work while the app is open (it can be minimized, autostart is available).
- **iPhone:** sites do not run in the background, so repeats, auto-replies and broadcasts run while Hivo Max is open. All traffic goes through Cloudflare (no proxy per account). If iOS clears the site data, you will have to sign in again.

</details>

## The Hivo family

All Hivo clients share one look: a honeycomb hexagon with the messenger’s symbol.

<table><tr>
<td align="center" width="25%"><a href="https://github.com/chvdbhcx-del/hivogram-builds"><img src="docs/brand/hivogram.png" width="72" alt="Hivogram"><br><b>Hivogram</b></a><br><sub>Telegram client</sub></td>
<td align="center" width="25%"><a href="https://github.com/chvdbhcx-del/gemspaceallinone"><img src="docs/brand/hovi.png" width="72" alt="Hivo Space"><br><b>Hivo Space</b></a><br><sub>GemSpace client</sub></td>
<td align="center" width="25%"><a href="#"><img src="docs/brand/hivomax.png" width="72" alt="Hivo Max"><br><b>Hivo Max</b></a><br><sub>Max client · <b>this one</b></sub></td>
<td align="center" width="25%"><a href="https://github.com/chvdbhcx-del/whatsaihelper"><img src="docs/brand/hivowa.png" width="72" alt="Hivo WA"><br><b>Hivo WA</b></a><br><sub>WhatsApp client</sub></td>
</tr></table>

## License

The license is not specified yet.

## Archive

Before Hivo Max, this repository held the Max patcher — unofficial scripts for the Max desktop messenger on Windows. They made a separate copy of Max, disabled its file pickers and ran it in Windows isolation (AppContainer), so the process had no access to Documents, Downloads and the Desktop. It was tested only on Max 26.41.1, and the signature of the patched files is invalid. Hivo Max replaces the patcher: the login of each account is kept, and Max pages have no access to the files of the device.
