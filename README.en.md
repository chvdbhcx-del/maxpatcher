<p align="right"><a href="README.md">Русский</a> · <b>English</b></p>

<p align="center"><img src="hivomax/docs/screens/icon.png" width="96" alt=""></p>

<h1 align="center">Hivo Max</h1>

<p align="center"><b>All your Max accounts in one window.</b><br>
Several accounts on top of the web version web.max.ru: an AI auto-responder, broadcasts, proxy and a VPN pool.</p>

<p align="center">
<a href="https://github.com/chvdbhcx-del/maxpatcher/releases/latest"><img src="https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=version&color=2f7cf6&labelColor=3a3f47" alt="Version"></a>
<img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?labelColor=3a3f47" alt="Windows 10 and 11">
<img src="https://img.shields.io/badge/Android-8%2B-3ddc84?labelColor=3a3f47" alt="Android 8+">
<img src="https://img.shields.io/badge/license-not%20specified-6e7681?labelColor=3a3f47" alt="License not specified">
</p>

<p align="center">
<a href="#download"><b>Download: Windows, Android</b></a>
</p>

<p align="center">
<a href="#features">Features</a> · <a href="#limitations">Limitations</a> · <a href="#license">License</a>
</p>

## Download

Both apps sit on the same release page. The links lead to the latest build.

| | What | File | Version |
|---|---|---|---|
| **Windows** | Windows 10/11 x64, installer without administrator rights | [Download](https://github.com/chvdbhcx-del/maxpatcher/releases/latest) | ![version](https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=&color=2f7cf6) |
| **Android** | Android 8+, APK | [Download](https://github.com/chvdbhcx-del/maxpatcher/releases/latest) | ![version](https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=&color=2f7cf6) |

- **Windows** — the installer is not signed, so SmartScreen may show a warning: "More info" → "Run anyway". If the PC has no WebView2 Runtime, the installer downloads it on its own.
- **Android** — on the first install, Android asks you to allow installs from the browser or the file manager.

After that, the apps update themselves and check the release signature and the checksum. Older builds: [all releases](https://github.com/chvdbhcx-del/maxpatcher/releases).

<p align="center"><img src="hivomax/docs/screens/desktop-main.png" width="100%" alt="Hivo Max on Windows: accounts on the left, 'Work' open"></p>

<p align="center"><img src="hivomax/docs/screens/grid-desktop-main.png" width="100%" alt="PC: broadcast to a number base, AI auto-responder, VPN pool and proxy, night auto-reply"></p>

<p align="center"><img src="hivomax/docs/screens/grid-phone.png" width="100%" alt="Android: accounts, account menu, settings, update"></p>

<sub>Screenshots are in demo mode, accounts and chats are made up.</sub>

## Who it is for

People who run several Max accounts: work and personal numbers, support and sales. Instead of switching between logins, you get one window where the accounts do not get in each other's way.

## Features

The login of each account is kept after a restart, and Max pages have no access to the files and folders of the device.

| Many accounts | Sleep mode | Calls |
|---|---|---|
| Each account has its own profile, accounts do not see each other. Account strip: color, initials, counters, order by drag and drop | Inactive accounts are unloaded from memory and checked for new messages from time to time | Max calls in the window, microphone and camera set separately for each account |

| AI auto-responder | Broadcast to a base | Proxy and VPN |
|---|---|---|
| Based on your knowledge base (OpenAI, Claude, Gemini and others), the service is detected from the key | One message to each person on the list who contacted you first: text variants, photos, documents, a CSV report | Proxy and WireGuard for the whole app or for any account, each account has its own exit |

| Inbox | Working with clients | Auto-repeat |
|---|---|---|
| Unread chats and chats with a status from all accounts in one list, filtered by status and label. `Ctrl+K` jumps to an account | Statuses «New», «In progress», «Waiting for client», «Done», colour labels and a note about the contact; reply templates with `/`; «Private messages only» per account; backup to a file | You wrote to a new client and they are silent: after the set time the message goes once more. Not at night, a daily limit, off by default |

As in [Hivo WA](https://github.com/chvdbhcx-del/whatsaihelper) and [Hivogram](https://github.com/chvdbhcx-del/hivogram-builds). Max has no page data to read, so the inbox and auto-repeat see the chats Max shows in its list.

Windows version only: inbox, statuses, labels, templates and auto-repeat (for now), broadcast to a base, auto-reply outside working hours (a ready text once per night, 19:00–09:00 Kyiv time by default, no AI and no key), proxy and WireGuard without a driver and administrator rights, a VPN and proxy pool with the exit changing once a week.

## Limitations

<details>
<summary>What to know before you start</summary>

- Hivo Max is an unofficial client built on the Max web version. Max is a VK product, and this project is not affiliated with VK. Use it at your own risk.
- Broadcast, auto-reply, proxy, WireGuard and the VPN pool exist only in the Windows version.
- If Max changes the web version, some features may stop working until a fix.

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
