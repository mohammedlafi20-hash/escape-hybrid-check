# CTO review of "Car costs" (plan v1). Plan only, nothing built

Paths are relative to `prius_2.8_rc2/app/src/com/hybriddiag/`. Statements marked (M) are from memory of Android, not checked on the phone.

## Decisions in one view
| Question | Decision |
|---|---|
| Where the log lives | Own folder `costs/`, file `costs/car_1.txt`. NOT in the car's diagnosis folder, NOT named `car_log.csv` |
| Format | One line per entry, fields separated by a bar, line breaks escaped. One file for everything the owner typed |
| Backup | Must be in the FIRST release: automatic copy in Downloads + "Send a copy" + Restore. Google backup as an extra |
| Share data | Money stays out by default, in both kinds of zip. A tick adds it |
| km/L | Full tank to full tank, only with believable odometers; no number rather than a wrong number |
| Distance for reminders | Typed odometer + his own average per day. 01 31 is not needed at first |
| Reminders | One daily JobScheduler job + check at every app start. No exact alarms |
| Charts | New small view. BlockBarsView cannot be reused |
| Place | Two tiles on Home under the existing four + long-press shortcut on the app icon. Bottom bar unchanged |
| Import | Same file format and same screen as Restore. One reader, not two |
| Releases | 3.0 log + backup + import, 3.1 reminders, 3.2 dashboard, 3.3 car data |

## 1. Data format
**Name.** `car_log.csv` is a bad name: the folder already holds `trip_*_data.csv`, `trip_*_raw.csv`, `readall_*_raw.csv`, and "log" means recordings of the car. Nothing would break (trips are found by strict name, `core/Report.java:537`), but people and helpers would mix them up. Use `car_1.txt` in `costs/`.

**Why not CSV.** `Files.csv` (`core/Files.java:45-55`) puts real line breaks inside quotes and does not quote a lone carriage return. A reader for quoted CSV exists (`core/Report.java:74`), but it was made for our own recordings; with free notes, one lost quote can spoil the entries after it. So: the CarNotes style (`CarNotes.java:122-129`), plus escaping. A CSV export for Excel can come later.

**Escaping (all text fields):** `\` -> `\\`, bar -> `\p`, line feed -> `\n`, carriage return -> `\r`. UTF-8. Commas, quotes, Arabic and emoji need nothing. A line break never appears in the file, so one damaged line can only harm one entry.

```
#HDCOSTS|1                                  schema number
C|1|Prius|JOD|mi|unknown_vehicle            car: number, name, currency, odometer unit, linked diagnosis folder
E|id|rev|type|when|amount|cur|odo|odoUnit|litres|price|typed|full|missed|what|codes|src|created|changed|deleted|note
R|id|rev|what|everyKm|everyMonths|fromEntry|on|changed|deleted
END|59                                      number of E lines, so a cut-off copy is noticed
```

| Field | Rule |
|---|---|
| id | Made once, never changed: time in ms + 4 random letters. Imported: `drv-0001`... |
| rev | +1 at every edit |
| type | FUEL, OIL, SERVICE (tyres, filters, 12 V battery, coolant...), REPAIR, WASH, PAPERS (insurance, licence), OTHER |
| when | Local date and time as text `2026-12-18 14:05`. Not a time number: a time-zone change must not move an entry to another month |
| amount | `long`, thousandths. Always typed, never computed. 0 allowed (free wash), negative not |
| cur | Per entry. Different currencies are totalled separately, never converted |
| odo, odoUnit | Whole number exactly as typed, `mi` or `km`; empty = not typed. km only computed for display (x 1.609344) |
| litres, price | ml, and thousandths of a dinar per litre |
| typed | `L` or `P`: which one he typed. The other is computed again at an edit, so nothing drifts by rounding |
| full, missed | 1 / 0. `missed` = "there was a fill-up between the previous entry and this one that I did not enter" |
| what, codes | Short label; fault codes, if any |
| src | `app` or the import batch, so an import can be undone |
| created, changed, deleted | ms. Delete = a date in `deleted`, the line stays: allows Undo, and an old backup cannot bring the entry back |

**One or two files.** One for what he typed (entries + reminders + car), so "Done" on a reminder writes the service and the next start in one step, and one file is the whole backup. Later (3.3) readings from the car go to a second file, `costs/km_1.txt`. It is replaceable; the money file must not be rewritten each time the adapter connects.

**Safe writing.** As `CarNotes.save` (`CarNotes.java:203-233`): temp file, `sync`, then rename; never write over a file that is there but unreadable. Additions:
- ATOMIC_MOVE (CarNotes only uses REPLACE_EXISTING, line 225), and keep the previous version as `car_1.old`.
- CarNotes keeps a failed write in memory and goes on. For money that is not enough: the form stays open and says "NOT saved: phone storage full". "Saved" appears only after the rename.
- Own worker thread. `Engine.io` is a single thread (`app/Engine.java:27`) also used for zips; a save must not wait behind a zip.

**Damaged line:** kept as it is and written back (`CarNotes.java:101, 221`), all others load, screen says "1 line could not be read; it is not in the totals". `END` missing or wrong: "file may be incomplete", offer `car_1.old`. Higher schema number than the app knows: show, but do not write.

**Typing numbers:** accept Arabic digits and the Arabic decimal sign. JOD has 3 decimals, so "1,250" is ambiguous: refuse a comma and show the result under the field ("1 dinar 250 fils").

## 2. Car without VIN
- `core/Car.java:68` puts every car without VIN in `unknown_vehicle`. When a VIN is typed in Settings, the next connection opens a NEW folder (`Car.java:58-60`). A log in the car's folder would seem to vanish at that moment. CarNotes needs special code for this (`scanOld`, `CarNotes.java:428-467`).
- So do not tie money to the adapter. The log belongs to "my car", number 1, with a name he can change. It works before any connection and does not change when another car is plugged in.
- **VIN typed later:** nothing moves. Only the link in the `C` line changes, and only 3.3 uses it.
- **Second car:** `car_2.txt`. The file design allows it; no car chooser in 3.0. The car's name is on the form and in the title.

## 3. Backup, restore, privacy
**Now:** `AndroidManifest.xml:30` has `allowBackup="false"`: no Google backup. All data is in `getExternalFilesDir` (`app/ShareProvider.java:19-24`), which Android deletes on uninstall. Line 31 `hasFragileUserData="true"` only makes Android offer "keep app data" at uninstall, normally not ticked (M). Until now a loss meant some trips; now it would mean years of entries.

There is also a danger we make ourselves: the project bundle leaves the signing key out (`tools/make_bundle.py:15`). A build on another machine gets a new key, will not install over the old app, and forces an uninstall (`build_apk.sh`, section 4 warns about it).

| Layer | What it saves from | Size | When |
|---|---|---|---|
| A. Automatic copy to `Downloads/HybridDiag/car_costs_YYYY-MM.txt` after changes. Whole log each time, same file within a month. Code base: `MainActivity.saveToDownloads` (1562-1587) | Uninstall, wrong signing key, app fault | S | 3.0 |
| B. "Send a copy" (Drive, e-mail, WhatsApp to himself), and a line "Last copy outside this phone: 34 days ago" | Lost or broken phone | S | 3.0 |
| C. Google backup of `costs/` only: `allowBackup="true"` + rules that include just that folder. The limit is 25 MB per app (M), and four days of trips are already 6 MB, so trips must stay out | Lost phone, without him doing anything | S + real test | 3.1, only if he agrees that his costs go to his Google account |

A alone does NOT protect against a lost phone. The screen must say so.

**Restore:** "Restore or import" -> Android's file picker (no permission needed) -> preview (entries, sum per type, first and last date) -> Merge. Same id: higher `rev` wins, then later `changed`; deleted stays deleted. Never "replace all". After a reinstall the app cannot see its old Downloads file by itself (M), so the picker is necessary. Code needed: `onActivityResult`, which MainActivity does not have, and one more file name in ShareProvider, which now serves only `share_*.zip` (line 32).

**Privacy: change the plan.** v1 says "included in Share data". The app itself tells him to send that zip to others (`MainActivity.java:1513-1517`). Amounts and free notes are nobody's business there.
- The normal zip uses a fixed list (`core/Share.java:44-76`): costs stay out by themselves.
- "Everything saved" takes every file (`Share.java:40-42`): it WOULD include money. Exclude `costs/` there.
- One tick, off by default, not remembered: "Add my car costs (amounts and notes)".

## 4. km/L rule
**Order.** By date; same day: by odometer if both have one, else by time, then by `created`. The order of typing never matters. Nothing is stored: every edit or delete recalculates all.

**Odometer check.** From all entries of all types with an odometer, keep the longest chain in which the odometer never goes down. Entries outside the chain are marked "odometer does not fit" and not used for km; their money and litres still count. One digit too many (1,271,860) then removes that one entry, not all later ones. When saving, also ask "Is this right?" if it is lower than an earlier-dated entry, higher than a later-dated one, or more than 1,500 km per day since the last. He may still save.

**Interval.** From full fill A to the next full fill B, both with a fitting odometer:

    km/L = (odometer B - odometer A) x 1.609344 / litres of all fuel entries after A, up to and including B

- First full tank: only a start. Its litres are not used.
- Partial fill, or a full fill without odometer: litres count, the interval goes on.
- Any fuel entry after A up to and including B with `missed`, or without litres: no number for this interval. B starts the next one.
- Non-fuel entries never matter. Below 5 or above 40 km/L: show "check these entries", leave out of the average.
- **Average = sum of km / sum of litres** over valid intervals. Not the average of the averages.

**Worked example**
| Date | Entry | Odometer | Litres | Result |
|---|---|---|---|---|
| 18 Dec | full | 127,186 mi | 30.0 | start |
| 27 Dec | partial | none | 10.0 | counted later |
| 29 Dec | wash | none | - | nothing |
| 2 Jan | full | 127,560 | 28.5 | 374 mi = 601.9 km; / 38.5 L = **15.6 km/L** |
| 10 Jan | full, "missed one" | 127,900 | 35.0 | no number, new start |
| 19 Jan | full | 128,220 | 33.0 | 320 mi = 515.0 km; / 33 L = **15.6 km/L** |
| | | | Average | 1,116.9 km / 71.5 L = **15.6 km/L** |

**Trap:** if the partial fill of 27 Dec is deleted, 2 Jan becomes 601.9 / 28.5 = 21.1 km/L: wrong but believable for a Prius. So deleting a fuel entry asks: "Did this fill-up happen?" Yes -> the next fuel entry gets `missed`. No -> plain delete.

**Cost per km (v1 does not define it):** money in the period / km in the period; km = odometer at the end minus at the start, on a straight line between typed values. All time: last minus first, as Drivvo does. Under 500 km: "not enough km yet".

## 5. Distance
**01 31 works on this car.** I compared it with the recordings: 28 km (22 Dec 19:06) to 63 km (23 Dec 16:31) = 35 km; the three trips in between add up to 35.25 km from the speed signal.
**But resets happen that we do not log.** The app's only clear was 21 Dec 15:03. Trips recorded from then to 22 Dec 19:06 add up to 38.9 km, yet the counter said 28. So it was reset once more, by another tool or a 12 V disconnect (or it lost km another way). A reset must be recognised by a falling value, never from our audit log.

**Decision: leave 01 31 out of 3.0 and 3.1.** He types the odometer at fill-ups, and drives about 27 mi (43 km) a day. Estimate = last typed odometer + own average per day x days since. If he fills up about every 10 days and is totally wrong about those days, the error is about 430 km of 8,000, and the next fill-up removes it. Unrecorded trips cannot spoil anything, because recordings are not used at all.
- Average: typed values of the last 90 days, at least 14 days apart; else whole history; else no estimate, only the date counts.
- Label: "about" whenever today's odometer was not typed today. After 45 days without an odometer: "Type the odometer", no km figure.
- Show the due point in miles, because that is what his dashboard shows: "at 132,157 mi, about 1,240 km left".

**Rule for 3.3, if we add 01 31** (read today only by What's wrong?, Self-tests and Full read; `core/Diag.java:634, 714-725`; trips leave it out, `core/TripLog.java:539`):
1. Store time + value only when the app reads it anyway. Prius profile and linked folder only.
2. Between two readings: higher -> the difference; lower -> a reset, count the new value. Both are a safe minimum.
3. Ignore 65,535 (it stops there), and rises above 1,500 km per day (another car).
4. Never ADD trip km: the counter already has them.
5. km since the last typed odometer = own average x days, but not below the minimum from step 2, and not above (last reading - last reading before that odometer) if there was no reset.
6. The next typed odometer always wins. Never used for km/L or cost per km.

What stays unsolved: another Prius without VIN on the same adapter cannot be told apart for sure. The harm is limited to an "about" figure until the next fill-up.

## 6. Reminders
**JobScheduler, not AlarmManager.** One job per day, `setPersisted(true)`. It needs the permission RECEIVE_BOOT_COMPLETED (no question to the user) and one JobService. AlarmManager forgets everything at reboot and would need a receiver of our own. The hour does not matter for an oil change. The same check runs at every app start and after every saved entry.

| Case | What happens |
|---|---|
| Reboot | Job stays (M) |
| Samsung "sleeping apps" | Job may come late or never. The Home card is right the next time the app opens |
| "Force stop" | Job is gone until the app is opened; every start sets it again |
| Notifications refused | Now asked only as an optional extra when connecting (`MainActivity.java:576`). Ask when he switches on the first reminder. Refused: "Notifications are off. You will see this only inside the app", with a button to the phone's settings |

- Own notification channel; the existing one is silent and for the connection (`DiagService.java:62`). Notify at 500 km or 14 days before, when due, then at most weekly.
- Text on the screen: "The phone may delay or drop the notification. The card on Home is always right when you open the app, as far as your last odometer is right."
- Optional and cheap: "Put the date in my calendar" opens the phone's calendar filled in. It works even if Samsung puts our app to sleep.
- **Before any oil change is entered:** never "due", never count from zero. Show "When was the last oil change?" with [Date and miles] [I don't know]. "I don't know" -> "Look for the sticker, or enter the next oil change". With a date only, just the 6 months count.
- Oil default 8,000 km / 6 months, editable. In 3.1 only oil and licence / insurance (date). The other US intervals as a list that is OFF, or he gets five "unknown" cards at once.
- The card says "Oil change due", in blue. Amber and red mean car faults here.

## 7. Charts
- `BlockBarsView` is fixed to 14 blocks (lines 14-15, 44, 65), colours by lowest block, and does NOT start at zero (line 64). For money that would exaggerate. Its text ignores the phone's text size (lines 53, 74, 77 use dp). New `CostBarsView`, about 130 lines: stacked bars, zero line, 12 months, tap a month to open its list.
- Text in sp. With large text label every 2nd or 3rd month, never shrink. In Drivvo's picture two month labels already overlap.
- Split bar by type: plain coloured views with weights, no drawing code, amounts written under it. No donut.
- Dark mode: the app is always dark (`Ui.java:25-31`). Nothing to do.
- Colours: 4 groups (Fuel; Oil and service; Repair; Other). No green, amber or red. Every colour also has its name and amount.
- Arabic notes: own text line, direction "first strong", never joined with numbers in one string. The screen stays left to right (no `supportsRtl` in the manifest).

## 8. Navigation
- Bottom bar: full with 5 (`MainActivity.java:90-91`). Leave it.
- Home: a third row under "Record a trip" (after line 352): **"Add fill-up"** and **"Car costs"**. The order connection, safety card, tiles stays (lines 338-352). A due reminder is one line BELOW the safety card.
- The red card and connection card may push this row off the screen, so also a long-press shortcut on the app icon: "Add fill-up". It needs an `onNewIntent` (missing today; the activity is singleTask) and a check before `showTrip()` / `showHome()` in onCreate (lines 167-168).
- **Taps:** shortcut 2 (long press, tap), or icon + tile 2. Then: amount (keypad is open), Next, litres, Next, odometer, [Tank full] [Not full], Save = 4 more. **6 taps plus the digits.** Buttons at the bottom, no Bluetooth, no waiting. Date, price, note, "missed" lie under it and need not be touched.
- "Tank full" has no default: two large buttons, one must be chosen. A wrong default silently spoils km/L.
- **Draft:** Back goes Home and drops the screen (lines 202-210), and a rebuilt app starts at Home (line 168). Half-typed entries must be kept and offered again. The bottom bar is one thumb away from Save.
- Block Save after the first tap, or a double tap makes two entries.

## 9 to 11
Left out of this copy: importing his Drivvo history, the code size table, and the review of plan v1. They are about the Prius app. Full text: project doc `team/car_costs_cto.md`.
