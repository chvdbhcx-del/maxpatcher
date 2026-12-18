<p align="right"><b>Русский</b> · <a href="README.en.md">English</a></p>

<p align="center"><img src="hivomax/docs/screens/icon.png" width="96" alt=""></p>

<h1 align="center">Hivo Max</h1>

<p align="center"><b>Все ваши аккаунты Max в одном окне.</b><br>
Несколько аккаунтов на базе веб-версии web.max.ru: ИИ-автоответчик, рассылки, прокси и пул VPN.</p>

<p align="center">
<a href="https://github.com/chvdbhcx-del/maxpatcher/releases/latest"><img src="https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=%D0%B2%D0%B5%D1%80%D1%81%D0%B8%D1%8F&color=2f7cf6&labelColor=3a3f47" alt="Версия"></a>
<img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?labelColor=3a3f47" alt="Windows 10 и 11">
<img src="https://img.shields.io/badge/Android-8%2B-3ddc84?labelColor=3a3f47" alt="Android 8+">
<img src="https://img.shields.io/badge/%D0%BB%D0%B8%D1%86%D0%B5%D0%BD%D0%B7%D0%B8%D1%8F-%D0%BD%D0%B5%20%D1%83%D0%BA%D0%B0%D0%B7%D0%B0%D0%BD%D0%B0-6e7681?labelColor=3a3f47" alt="Лицензия не указана">
</p>

<p align="center">
<a href="#скачать"><b>Скачать: Windows, Android</b></a>
</p>

<p align="center">
<a href="#возможности">Возможности</a> · <a href="#ограничения">Ограничения</a> · <a href="#лицензия">Лицензия</a>
</p>

## Скачать

Оба приложения лежат на одной странице выпуска, ссылки ведут на самую свежую сборку.

| | Что | Файл | Версия |
|---|---|---|---|
| **Windows** | Windows 10/11 x64, установщик без прав администратора | [Скачать](https://github.com/chvdbhcx-del/maxpatcher/releases/latest) | ![версия](https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=&color=2f7cf6) |
| **Android** | Android 8+, APK | [Скачать](https://github.com/chvdbhcx-del/maxpatcher/releases/latest) | ![версия](https://img.shields.io/github/v/release/chvdbhcx-del/maxpatcher?label=&color=2f7cf6) |

- **Windows** — установщик не подписан, поэтому SmartScreen может предупредить: «Подробнее» → «Выполнить в любом случае». Если на ПК нет WebView2 Runtime, установщик скачает его сам.
- **Android** — при первой установке Android попросит разрешить установку из браузера или файлового менеджера.

Дальше приложения обновляются сами, проверяя подпись выпуска и контрольную сумму. Старые сборки: [все релизы](https://github.com/chvdbhcx-del/maxpatcher/releases).

<p align="center"><img src="hivomax/docs/screens/desktop-main.png" width="100%" alt="Hivo Max на Windows: аккаунты слева, открыт «Работа»"></p>

<p align="center"><img src="hivomax/docs/screens/grid-desktop-main.png" width="100%" alt="ПК: рассылка по базе, ИИ-автоответчик, пул VPN и прокси, автоответ ночью"></p>

<p align="center"><img src="hivomax/docs/screens/grid-phone.png" width="100%" alt="Android: аккаунты, меню аккаунта, настройки, обновление"></p>

<sub>Скриншоты в демо-режиме, аккаунты и чаты выдуманные.</sub>

## Кому это нужно

Тем, кто ведёт несколько аккаунтов Max: работа и личные номера, поддержка и продажи. Вместо переключения между входами — одно окно, где аккаунты не мешают друг другу.

## Возможности

Вход в каждый аккаунт сохраняется после перезагрузки, а у страниц Max нет доступа к файлам и папкам устройства.

| Много аккаунтов | Спящий режим | Звонки |
|---|---|---|
| Каждый аккаунт в своём профиле, аккаунты не видят друг друга. Полоса аккаунтов: цвет, инициалы, счётчики, порядок перетаскиванием | Неактивные аккаунты выгружаются из памяти и периодически проверяются на новые сообщения | Звонки Max в окне, микрофон и камера отдельно для каждого аккаунта |

| ИИ-автоответчик | Рассылка по базе | Прокси и VPN |
|---|---|---|
| По вашей базе знаний (OpenAI, Claude, Gemini и другие), сервис определяется по ключу | Одно сообщение каждому из списка тех, кто сам обращался: варианты текста, фото, документы, отчёт CSV | Прокси и WireGuard на всё приложение или на любой аккаунт, у каждого аккаунта свой выход |

| Входящие | Работа с клиентами | Авто-повтор |
|---|---|---|
| Непрочитанные и чаты со статусом со всех аккаунтов одним списком, с фильтрами по статусам и меткам. `Ctrl+K` — быстрый переход к аккаунту | Статусы «Новый», «В работе», «Ждёт клиента», «Готово», цветные метки и заметка о собеседнике; шаблоны ответов через `/`; «Только личные сообщения» для аккаунта; резервная копия в файл | Написали новому клиенту, а он молчит: через заданное время сообщение уходит ещё раз. Ночью не отправляет, лимит в сутки, по умолчанию выключен |

Как в [Hivo WA](https://github.com/chvdbhcx-del/whatsaihelper) и [Hivogram](https://github.com/chvdbhcx-del/hivogram-builds). У Max нет данных страницы, которые можно прочитать, поэтому «Входящие» и авто-повтор видят чаты, которые Max показывает в списке.

Только в версии для Windows: «Входящие», статусы, метки, шаблоны и авто-повтор (пока), рассылка по базе, автоответ в нерабочее время (готовый текст один раз за ночь, по умолчанию 19:00–09:00 по Киеву, без ИИ и ключа), прокси и WireGuard без драйвера и прав администратора, пул VPN и прокси со сменой выхода раз в неделю.

## Ограничения

<details>
<summary>Что важно знать до начала работы</summary>

- Hivo Max — неофициальный клиент на веб-версии Max. Max — продукт VK, проект с VK не связан. Используйте на свой риск.
- Рассылка, автоответ, прокси, WireGuard и пул VPN есть только в версии для Windows.
- Если Max изменит веб-версию, отдельные функции могут перестать работать до исправления.

</details>

## Семейство Hivo

Все клиенты Hivo в одном стиле: шестиугольник-соты и символ мессенджера.

<table><tr>
<td align="center" width="25%"><a href="https://github.com/chvdbhcx-del/hivogram-builds"><img src="docs/brand/hivogram.png" width="72" alt="Hivogram"><br><b>Hivogram</b></a><br><sub>клиент Telegram</sub></td>
<td align="center" width="25%"><a href="https://github.com/chvdbhcx-del/gemspaceallinone"><img src="docs/brand/hovi.png" width="72" alt="Hivo Space"><br><b>Hivo Space</b></a><br><sub>клиент GemSpace</sub></td>
<td align="center" width="25%"><a href="#"><img src="docs/brand/hivomax.png" width="72" alt="Hivo Max"><br><b>Hivo Max</b></a><br><sub>клиент Max · <b>этот</b></sub></td>
<td align="center" width="25%"><a href="https://github.com/chvdbhcx-del/whatsaihelper"><img src="docs/brand/hivowa.png" width="72" alt="Hivo WA"><br><b>Hivo WA</b></a><br><sub>клиент WhatsApp</sub></td>
</tr></table>

## Лицензия

Лицензия пока не указана.

## Архив

До Hivo Max в этом репозитории жил патчер Max — неофициальные скрипты для десктопного мессенджера Max под Windows. Они делали отдельную копию Max, отключали в ней окна выбора файлов и запускали её в изоляции Windows (AppContainer), так что у процесса не было доступа к Документам, Загрузкам и Рабочему столу. Проверен только на Max 26.41.1, подпись исправленных файлов недействительна. Hivo Max заменяет патчер: вход в каждый аккаунт сохраняется, а у страниц Max нет доступа к файлам устройства.
