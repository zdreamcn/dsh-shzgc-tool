# Changelog

## 1.8.0 (2026-11-30)

The new-conversation homepage is now a wall of college navigation entries; the 「今日已打卡上班」 headline and the composer are untouched.

### Homepage = navigation

- The four AI suggestion cards (explore / build / review / fix) are gone, replaced by the 60 entries of `nav.nobody.icu`: 学生管理 4, 教务管理 15, 竞赛 10, 实用工具 16, 学历&科研&论文 13, 北十二路1号大院 2.
- All 60 entries are laid out by default, grouped by category; the tabs filter to one category and the search box filters across all of them.
- The navigation block scrolls inside itself (capped at `min(56vh,520px)`) so 60 entries never push the host composer off-screen; when the content overflows, the bottom edge fades instead of cutting a card in half.
- A card shows icon + short name + domain, with the original title, description and URL in the tooltip; entries without an icon fall back to a coloured initial.
- Title, emblem and composer stay host-rendered — the plugin only portals its own block into the hero stack, so disabling it restores the original page.

### Where the data comes from

- `scripts/build-nav-links.ts` scrapes once (index page + one interstitial per entry + icons) and emits the bundled snapshot `src/client/nav-links-data.ts` (~155 KB, icons inlined as data URLs, so the first paint issues no external request).
- Interstitials come in two shapes: a 200 「about to redirect」 page listing the target, or a plain 302. Following the 302 made us parse the target site's own promo links (中国知网 came out as `study.cnki.net`), hence `redirect: 'manual'` and two separate paths.
- Address ranking prefers https over http and public over campus. The college treats `172.51.254.x` as campus-internal (it is outside RFC1918), so bare IPs starting with `10. / 172. / 192.` count as campus — that is why 头歌 correctly lands on the public `117.146.72.51:8068` while the campus address moves to the 「内」 button.
- Refresh goes through the Host route `POST /api/dsh-codex-ui/nav-links`: re-scrape, write `~/.dsh/shzgczyjsxy-nav-links.json`, inherit icons by URL; on failure the previous data stays and only the timestamp turns red.

### Interaction

- With a draft present the block collapses via `grid-template-rows: 1fr → 0fr` instead of the old `visibility:hidden` cut, and the composer does not move.
- Links are plain `<a target="_blank">`: the host's main window hands http(s) to the system browser. 教务系统 sends `X-Frame-Options: SAMEORIGIN`, so an in-app iframe would only ever show a blank page — no in-app browser.
- The hero container widens from 768px to 1080px for the navigation only; the composer width is still driven by the host's `--dsh-composer-card-max-width`.

### Verified

tsc clean; vitest 80 files / 628 passed / 1 skipped; the new-conversation layout suite passes across dark/light × 5 viewports; bundle smoke passes. `verify-sidebar-expand-control` fails on this machine at HEAD too, unrelated to this change.

## 1.7.0 (2026-11-03)

Unified date picker, new "current grade" field, generic "save to local", and clickable local photos.

### Date picker (4 places replaced)

The native `<input type="date">` popup is drawn by the browser and cannot be styled, and its input did not match the form controls. Replaced with **flatpickr** (date-only, framework-free, ships a Chinese locale) in 4 places: league join date, party join date, enrolment month (month-only), and lesson-design write date. Values stay `YYYY-MM-DD` / `YYYY-MM`, so no migration is needed.

### New "当前年级" (current grade) field

Sits right after 入学年级, uses the same dictionary (2022级–2033级), required but manually editable. Selecting 入学年级 auto-fills it and flashes the border for 0.6s; it only syncs at that moment and never overwrites a user-edited value.

### Fixed "save to local" always failing

Root cause: `ImageLightbox` hard-coded the Yiban proxy (`studentYiban?mode=image`), so local student photos (`studentLocal?mode=photo`) and leave-approval attachments failed to save. The lightbox no longer references any business endpoint — each caller supplies the same-origin `downloadUrl` for fetching bytes.

### Local photos are clickable

Local student list thumbnails and photos in the edit dialog (including the pending one) open in the shared `ImageLightbox`.

### Verified

Date picker: source-level render tests (popup opens), 14 runtime checks, 11 assertions (including the two CSS bugs hit: position/display toggle and the 7-column flex layout). Current grade: 13 backend checks. Save-to-local: 6 assertions. Local photo preview: 6 assertions.

tsc clean, vitest 81 files / 642 passed / 1 skipped, 78 assertion scripts pass, build and bundle smoke pass.

## 1.6.1 (2026-11-03)

School-wide base data is now built in, the database no longer stores dictionaries, and student ownership can be synced after collection.

### Colleges / majors / classes are present out of the box

Previously campuses, colleges, majors and classes only appeared after running collection, so a fresh install showed a blank dictionary.

Now `src/data/school-tree.json` (**10 KB**) ships with the plugin:

```
1 campus, 6 colleges, 51 majors, 219 classes
```

On first start it is combined with the built-in major codes, dorms and ethnicities to generate `data/dict.json` — **usable straight after install**.

This is a **factory snapshot**, not live data — later changes at the academic-affairs system are applied by running collection.

### The database no longer stores dictionaries at all

`openDatabase()` used to seed dorms and major codes into the `node` table, duplicating `dict.json`. One odd consequence: deleting `dict.json` made it grow back from the database.

Now `openDatabase()` only creates `student` and `meta`, and **drops the legacy `node`/`dict` tables**.

The drop is guarded: it only happens **after confirming `dict.json` already holds data**; otherwise the data is left for the migration path to move over.

### Ownership changes are reported, student records are not touched

When academic affairs moves a class to another college, the dictionary follows, but **the strings stored in student records do not** (they are snapshots, not foreign keys).

The preview now lists these separately:

```
1 class changed ownership (the dictionary follows academic affairs,
but student records are not changed automatically)

  大数据高25-1班
  人工智能学院/大数据技术 → 计算机学院/大数据技术   2 students

  [Sync these students' college and major]
  You can save without syncing; student records will just disagree
  with the dictionary.
```

**Collection itself never touches the student table** — changing students only happens through that button, via a separate `student-sync-owner` endpoint.

### Two fixes

- `migrateFromDb` threw `no such table` once the `node` table had been dropped, breaking startup. Existence checks added.
- `dict.json` gained six empty categories (`college: 0` etc.) from empty arrays in `SEED_DICTS`. Empty values are now filtered out.

### Verified

- fresh install: built-in data yields 1 campus / 6 colleges / 51 majors / 219 classes / 1518 major codes / 911 dorm rooms
- ownership change: detected "人工智能学院 → 计算机学院" affecting 2 students; student data untouched during collection, changed only after pressing sync (7 checks)
- database cleanup: `node`/`dict` dropped, `student`/`meta` kept, idempotent on re-run

tsc clean, vitest 80 files / 641 passed / 1 skipped, 74 assertion scripts pass, build and bundle smoke pass.

**Host-side change, so DSH must be restarted.**

## 1.6.0 (2026-11-03)

Dictionary data moved from the database into a **JSON file inside the plugin directory**, collection became "preview first, replace only after confirmation", and dictionary management is now read-only. Collection ranges are derived from the current date, using national time.

### Dictionaries live with the plugin

By request: dictionaries (colleges / majors / classes / major codes / dorms / ethnicities / enrolment years) must **travel with the plugin** — surviving a reinstall or a new machine.

```
shzgczyjsxy-tool/data/dict.json     ← dictionaries (travels with the plugin)
C:\shzgczyjsxy_tool\students.db     ← student data (unchanged)
```

Student data stays in the database: it keeps growing and carries photos, so bundling it would bloat the plugin and complicate backups.

**If the plugin directory is not writable it falls back** to `C:\shzgczyjsxy_tool\dict.json` — so a future `.asar` (read-only archive) build will not break, and the UI shows which location is in use.

Writes use "temp file + atomic rename", so a crash never leaves a half-written file behind.

### Three-tier fallback on first start

`loadDictStore()` tries, in order:

1. `dict.json` exists → read it
2. **File missing but the database `node` table still holds dictionaries** → migrate from there (users upgrading from older versions keep their collected data)
3. Neither → seed from built-in data (major codes, dorms, ethnicities, enrolment years)

Step 2 is why renaming the file makes it reappear — it is **intentional**, because older installs still have their dictionaries in the database.

### Collection is now two-phase

By request: "after collecting, let the user browse the data and only clear after they confirm — don't lose the old data if collection failed".

```
previewCollect()   fetch + diff, **writes nothing**
       ↓ user reviews the preview and confirms
applyCollect()     backup → clear four kinds → write
```

If anything fails (network, academic-affairs timeout), the old dictionary is **untouched** and no preview appears.

**The preview shows**:

- what was collected (campuses / colleges / majors / classes)
- how much will be replaced (current counts)
- **which classes will be kept** (absent from the new data but still referenced by students)
- which will be dropped (unreferenced; expandable)
- terms that failed
- whether network time or the local fallback was used

### Classes in use are never wiped

Before clearing, classes are classified by usage:

| Case | Action |
|---|---|
| Absent from new data, **referenced by students** | **Keep**, re-attached to its original major |
| Absent from new data, **unreferenced** | Drop (keeps the dictionary tidy) |

Measured: new data was 新班X/新班Y while local data had 老班A (1 student) and 老班B (none) — both new classes arrived, 老班A stayed, 老班B went.

### Dictionaries are read-only

By request: every dictionary may be viewed but not edited.

- add/delete buttons removed
- drill-down browsing kept (campus → college → major → class)
- each category shows: "read-only; to update these, use 『从教务采集』"
- collection covers only four kinds (campus/college/major/class); the rest is baked in

### Collection range derived from the date

By request: "first half 2-7, second half 8-next January" — **August starts a new academic year**:

| Month | Academic year |
|---|---|
| 8 ~ 12 | the one starting this year |
| 1 ~ 7 | the one starting last year |

The range runs from a fixed 2025-2026 up to the **current academic year**, two terms each. Previously four terms were hard-coded, which would break next year.

### Time from the national time service

By request: fetch time over the network each run, and avoid commercial APIs.

It reads the HTTP `Date` header from the **National Time Service Centre, Chinese Academy of Sciences** (`www.ntsc.ac.cn`) — China's official time source, which will not shut down or change its interface.

**Why not the local clock**: machine clocks in labs are often hours off, and the range depends on the date — too early only fetches extra terms, but **too late silently misses an entire academic year**.

On network failure it falls back to local time +8h, and the preview says so explicitly.

**A timezone bug was fixed**: the `Date` header is GMT; after adding 8 hours to get Beijing time, the year/month **must be read with UTC methods**. Local getters add another 8 hours on a UTC+8 machine — collecting at 23:00 on 31 August would read as 1 September, a whole academic year off. Eight boundary tests cover this.

### Verified

- migration: 3050 real rows → dict.json, colleges 6 / majors 51 / classes 219 / major codes 1518 / dorm rooms 911 all matched, zero orphans
- read path: 16 checks (by kind, cascade, flat dictionaries, major-code matching, dorm ordering)
- write path: 14 checks (new data imported, classes in use kept, unused dropped, dorms and major codes untouched, file actually written, student data intact)
- timezone boundaries: 8 checks (GMT conversion, August boundary, year rollover)

tsc clean, vitest 80 files / 641 passed / 1 skipped, 74 assertion scripts pass, build and bundle smoke pass.

**Host-side change, so DSH must be restarted. On first start the dictionaries in the database are migrated into dict.json.**

## 1.5.0 (2026-11-03)

Field rules for the create-student form now follow the school's list item by item, plus uniqueness constraints. The central change is **when validation happens**: it moved from "you only find out on save" to **checked when a field loses focus**, with a full pass again before saving.

### Validation timing

**Validate on blur** (by request): the moment an input loses focus it is judged, and the error appears directly beneath it.

Rules live in `local-student-schema.ts` as `pattern` / `patternHint` / `extraCheck`, and both the frontend (`field-check.ts`) and the backend (`local-store.ts`) **read the same copy**:

- the blur-time message and the save-time error are **identical**
- a new field is one edit, never "the UI lets it through but the backend rejects it"

The check runs in the frontend without a request — the rules are pure string tests, and a request per blur would make typing feel sluggish and break offline. The backend still validates (the frontend can be bypassed); the frontend is only an early warning.

**A full re-check before saving**: blur alone is not enough — when the user fills the last box and clicks Save directly, that box **still has focus and never fired `onBlur`**, so its error was never recorded and bad data went straight in. `save()` therefore recomputes every field and refuses before issuing any request.

### Field rules (item by item)

Expressed as `pattern` + `patternHint` instead of scattered across a switch:

| Field | Rule | Required |
|---|---|---|
| Student number | `^[A-Za-z0-9]+$` | yes |
| Name / former name / counsellor / head teacher / parents / village officer | ≥2 Han characters, only Han and `·` | name, counsellor, head teacher |
| ID card | `^\d{17}[\dXx]$` (18 digits) | yes |
| Personal phone | `^1[3-9]\d{9}$` (current numbering plan) | yes |
| WeChat | `^[a-zA-Z][a-zA-Z0-9_-]{5,19}$` | no |
| QQ | `^[1-9]\d{4,10}$` | no |
| Douyin | `^[a-z0-9_]{4,20}$` | no |
| Xiaohongshu | `^[a-zA-Z0-9_]{6,15}$` | no |
| Middle school | ≥4 Han characters | no |
| Admission score | integer or decimal | no |
| Exam number / notice number | alphanumeric | no |
| Police station | **must contain** 公安局 / 派出所 / 分局 | no |
| Bank card | `^\d{16,19}$` | no |
| Bank branch code | `^\d{12}$` | no |
| Bank name | ≥6 Han characters | no |

**Political status became optional** (it was required).

Rules a regex cannot express (the police-station keyword) use an `extraCheck` function.

### Uniqueness

Student number, ID card, personal phone, WeChat, QQ, Douyin, Xiaohongshu, exam number, notice number and bank card — **10 fields must not repeat**.

Two easy mistakes:

**1. Empty values must not collide.** A plain unique index treats the empty string as a value, so "the second student without a WeChat id" cannot be saved. Hence a **partial index**:

```sql
CREATE UNIQUE INDEX uniq_wechat ON student (wechat) WHERE wechat <> ''
```

**2. Editing must exclude itself.** When updating a record its own student number is already in the table; without excluding it, "change only the name" reports "student number already in use".

**Two layers**: the application checks first and produces a readable message (「学号「2025001」已被 张三（学号 2025001） 使用」, positioned on the offending field), and the database index is the last line of defence (concurrency, writes that bypass the app). The index alone is not enough — `UNIQUE constraint failed: student.studentNo` means nothing to a user.

If historical data already contains duplicates the index cannot be created; that case is caught and skipped (deleting data automatically would be destructive) and the application check still applies.

### Household registration

**Southern Xinjiang** (南疆四地州) became a **two-level test** (by request):

```
prefecture ∈ {Kashgar, Hotan, Aksu, Kizilsu}                                   → yes
or prefecture == 自治区直辖县级行政区划 and county ∈ {阿拉尔, 图木舒克, 昆玉, 草湖} → yes
```

The difficulty: Aral, Tumxuk, Kunyu and Caohu are **geographically southern Xinjiang but administratively sit under 自治区直辖县级行政区划** — the second segment (prefecture) does not reveal it, so the third segment (county-level city) must be consulted.

**Bingtuan household is now computed automatically** (by request): all **13 cities** under 自治区直辖县级行政区划 count as "yes":

```
石河子, 阿拉尔, 图木舒克, 五家渠, 北屯, 铁门关, 双河,
可克达拉, 昆玉, 胡杨河, 新星, 白杨, 草湖
```

The field changed from a manual choice to `computed`.

**Correcting an earlier conclusion of mine**: a code comment claimed "bingtuan and civilian areas interleave, division names cannot tell them apart" — that was about **prefectures** (Aksu prefecture contains both bingtuan farms and civilian counties). The 自治区直辖县级行政区划 layer itself consists of the bingtuan's city-farm units, with an explicit list, so it can be judged directly. Comment corrected.

### Empty campus dropdown (bug fix)

Two inconsistencies:

1. **Schema and dictionary management read different tables** — the form read the flat dictionary (`dictCategory: 'campus'`) while dictionary management had already moved campuses to the hierarchy node table. The user added to `node`, the form read `dict`, so it was always empty.
2. **The migration deleted `campus` from `dict` without creating it in `node`**.

Fix: campuses read `nodeKind: 'campus'`; the database seeds 「本校区」; a new form pre-fills campus and class duty.

### Verified

- field rules: 67 checks against the list
- blur validation: 43 rules plus wiring checks
- pre-save full validation: 18 checks (including "several bad fields are all reported")
- uniqueness: 17 checks (10 fields tried for duplicates, empties do not collide, editing excludes itself, all 10 indexes created)
- household rules: 41 checks (4 prefectures, 4 southern-Xinjiang county-level cities, 13 bingtuan cities, 9 non-southern county-level cities, other prefectures, other provinces, empty)
- campus: old database gains 本校区 automatically, existing students and colleges untouched

tsc clean, vitest 80 files / 641 passed / 1 skipped, 74 assertion scripts pass, build and bundle smoke pass.

**Host-side change, so DSH must be restarted.**

## 1.4.0 (2026-11-02)

Dictionary management grew from "a list of names" into **hierarchical trees**, and three real datasets were brought in: the academic-affairs scrape, the dorm spreadsheet, and the national major catalogue. The UI was reworked too — creating a student opens a modal, and save validation now reports both in a dialog and inline.

### Hierarchical dictionaries

New `node` table (name + parent + external id + source + sort order), shared by three trees:

```
College tree: college → major → class
Dorm tree:    dormBuilding → dormRoom
Catalogue:    section → category → class → majorCode
```

One table rather than three because the shape is identical, so the cascade logic, idempotent import and delete protection are all reused.

**Each level cascades**: a major needs a college; a class needs a **college and then a major** (with dozens of majors, a flat list is unusable). Changing a parent clears the stale child selection.

**Deletion is refused while children exist** — removing a college would orphan dozens of majors. Cascading deletes are dangerous, orphans are worse, so the user must clear the children first.

### Academic-affairs collection (manual trigger)

A "collect from academic affairs" button pulls both 2025-2026 and 2026-2027 academic years, every term, and derives colleges / majors / classes from the class roster.

Measured: **1 campus / 6 colleges / 51 majors / 219 classes** in 6.8 s.

The data comes from the class-timetable roster endpoint — each class row already carries its full hierarchy (`bhId` / `major` / `college` / `campus`), so one query per term reveals the whole school; no per-college major lookups needed.

**Majors have no academic-affairs id**: that endpoint returns only the major name. So the external id is "college name/major name" — colleges are not bound to campuses (by request), so college names are unique school-wide, and prefixing avoids merging same-named majors across colleges. The cost: renaming a major upstream looks like a new major.

**Each term is independent**: one failing term is recorded, not fatal — academic-affairs timeouts are routine and should not waste the whole run.

### Dorm spreadsheet

Imported from the school's 《学校宿舍信息.xlsx》: **7 buildings / 911 rooms** (including the staff development centre).

**Non-residential rooms are all kept** (by request): duty rooms, reading rooms, converted bathrooms, utility rooms — they exist, and dropping them makes the data look incomplete.

**Rooms sort by number** (by request): the spreadsheet groups by floor column (101/201/301/401), so a naive import yields `101 201 301 401 102 202…`, which is awkward to scan. It is now `101 102 103 … 201 202 …`:

- pure number (`101室`) → numeric
- number + note (`102室（已改浴室）`) → **extract the number**, place it in sequence
- no number (`1楼设备间`) → by floor, **all at the end of the building**

### Major catalogue

《职业教育专业目录（2021年）》, **1518 majors**:

```
section (secondary / higher-vocational / vocational-bachelor)
  └─ category (61 Agriculture)
       └─ class (6101 Agricultural sciences)
            └─ major (610101 Seed production technology)
```

368 / 811 / 339 per section.

**Fixed a parsing bug**: the first regex was `^\d{6}$`, matching only six bare digits, which **dropped all 49 state-controlled majors** (`K` suffix, e.g. `570102K 学前教育`). With `^\d{6}[A-Z]*$` the count went 1469 → 1518.

**A+B design**:

- **A (reference table)**: browse the four levels in dictionary management and pick
- **B (auto-match)**: picking a major in the student form fills in the code

Order: **exact → strip parentheses → alias table → higher-vocational first, vocational-bachelor fallback → never secondary**.

**Stripping parentheses matters**: academic affairs says 「计算机网络技术(黄冈教育)」/「机电一体化(五)」, the catalogue says 「计算机网络技术」. **12 of the 51** matched only after stripping.

**The alias table is deliberate and has exactly one entry** (`机电一体化 → 机电一体化技术`). There is no "append 技术" heuristic — appending is easy to get wrong: it works for 机电一体化, but 电子商务 would become 电子商务技术, a different major. Better to miss than to mislabel: an unmatched name stays empty for the user to pick.

Measured: **all 51 majors matched**.

### Source markers

`node` gained a `source` column (`manual` / `jw` / `excel` / `catalog`).

**Judging "academic affairs" by a non-empty `externalId` was wrong** — dorms carry an `externalId` too (written during the Excel import) and were mislabelled. Now academic affairs says 教务, dorms say Excel, the catalogue says 目录.

### Interface

**Creating a student is a modal**: full-screen scrim, centred panel, scrollable body, fixed header and footer. The 71 fields are split across 7 tabs (basic / social / admissions / household & address / family / aid & fees / notes).

**Save validation**:

- on failure a **dialog** lists every problem and names the tab it lives on (71 fields over 7 pages — "student number missing" alone leaves the user hunting)
- the offending inputs are also **marked inline**
- editing a field clears its error immediately

The backend moved from "return the first error" to **per-field validation** (`validateFields`) — previously fixing one error and saving surfaced the next, which was frustrating.

**Layer order centralised**: a `Z` table (`combo` 60 / `dialog` 1200 / `dialogNested` 1260 / `lightbox` 1400 / `alert` 1500) is now the only source of z-index values.

Previously each component picked its own number, so "save failed inside the create modal" put the error dialog *behind* the modal and the click looked ignored. An assertion now rejects any hard-coded z-index ≥ 50.

**Dictionary fields use a custom ComboSelect**: `<datalist>` renders its popup outside the document flow, so browser-controlled scrolling meant the 56-entry ethnicity list could not be scrolled at all (CSS cannot reach it). A hand-built panel can.

### Region data replaced

From `china-division` (2023, 31 provinces) to `province-city-china` (explicitly built on **GB/T 2260**, published 2026-10):

| | old | new |
|---|---|---|
| province level | 31 (no HK/Macau/Taiwan) | **34** |
| districts | 2978 | 2847 |

### Also

- dorms and the catalogue use **version numbers**: bump one and an existing database rebuilds just that tree, leaving the others untouched
- a tree the user deleted entirely is not silently re-seeded (an "imported" marker distinguishes never-imported from deliberately removed)

### An honest caveat

The backend was measured for real: 26 hierarchy checks, 12 cascade checks, 911 rooms plus 7 sort checks, all 51 major matches, 4 legacy-migration checks.

**The rendered UI was not verified** — jsdom performs no layout. This round changed a lot of interface (modal, 7 tabs, four-level cascade, ComboSelect), so **it needs a visual check**. This project has been burned before by green tests over a wrong screen.

tsc clean, vitest 80 files / 641 passed / 1 skipped, 71 assertion scripts pass, build and bundle smoke pass.

**Host-side change, so DSH must be restarted.**

## 1.3.0 (2026-11-01)

"Local self-built data" moved from a 7-field JSON file to **71 fields in SQLite plus a photo directory**. A full rebuild, hence 1.2.x → 1.3.0.

### Storage

Data lives in **`C:\shzgczyjsxy_tool\`** (a fixed path, as requested):

```
C:\shzgczyjsxy_tool\
  students.db    SQLite (74 columns = 3 system + 71 business fields)
  photos\        Student photos (file name = student number)
```

A fixed path rather than the profile directory: this is the school's business data, and it should survive a DSH reinstall or a profile switch; backing it up is a folder copy.

**Uses Node 24's built-in `node:sqlite`** (`DatabaseSync`) — **no native dependency**. better-sqlite3 needs compilation and ABI matching, which breaks easily inside a host like DSH.

### The 71 fields

Each item from the school's list was implemented with a type, required flag, enum dictionary and validation rule:

- **7 groups**: basic / admissions & enrolment / department & class / address & household / family / aid & fees / contact & notes
- **Validation**: student number alphanumeric and required, ID card 18 or 15 digits (trailing X allowed), dates `yyyy-MM-dd`, months `yyyy年MM月`, scores to 2 decimals, phones accepting landlines, fixed enums restricted to their options
- **ID card auto-fill**: gender (parity of digit 17/15) and birth date (chars 7–14 for 18-digit, `19xx` prefix for 15-digit)
- **Insert-· button** on every name field, so minority names need no IME hunting

Validation lives in the **data layer, not the UI** — bulk import goes through the same rules, otherwise the UI blocks bad input while imported rows sail straight in.

### Province / city / district cascade

`src/data/region-3.json` comes from `china-division`, which scrapes the **National Bureau of Statistics "statistical division codes"** — the same coding the civil affairs ministry and household-registration systems use. Trimmed of township/street level it is 131 KB: **31 provinces / 342 cities / 2978 districts**.

Several sources were tested: direct access to the ministry and statistics sites returned 404 or failed DNS, jsdelivr returned 403, and **unpkg worked**.

**Hong Kong, Macau and Taiwan are not included** — the statistical codes only cover the 31 mainland province-level divisions, and inventing their sub-divisions would make the data non-authoritative. Such students can be described in the free-text address field.

Values store the **joined full names** (`新疆维吾尔自治区/乌鲁木齐市/天山区/幸福路1号`) rather than codes: exports stay human-readable, and a future division reshuffle cannot blank out historical rows through a code mismatch.

### Photos

Pick a file → read as base64 → Host writes it to `photos\` → returns a **relative path** (as requested), so it survives a machine or drive change.

**Uploading writes only the file, never the record**: the path is persisted when the user clicks Save. Otherwise cancelling halfway leaves a swapped photo pointing at an untouched record.

**Photos are named by student number**, so uploading is refused until the number is filled in.

### Zip export

```
学生数据-2026-11-01.zip
  ├─ 学生数据.csv      71 columns, Chinese headers
  └─ photos/
       ├─ 2025001.jpg
       └─ 2025002.jpg
```

**The zip is assembled by hand**: the project has no zip library, so `zlib`'s `deflateRawSync` plus a hand-written zip structure keeps it dependency-free.

**CSV rather than xlsx**: xlsx would need a third-party library; CSV opens on a double-click in Excel. It **must carry a UTF-8 BOM** or the Chinese text is mojibake.

**Missing photos do not fail the export**: a path without a file (new machine, manual cleanup) is routine, so it is skipped and counted so the user learns how many were left out.

**Verified with an actual system tool**: `Expand-Archive` extracts it cleanly, the BOM is correct, and both headers and content are readable.

### Dictionary management

Eight maintainable dictionaries (college / major / major code / class / campus / dorm building / dorm room / ethnicity), categories on the left and values on the right, with add and delete.

Entry fields use `datalist` (**typeable and selectable**) rather than a plain `select`: teachers routinely meet values missing from the dictionary, and a plain select would block them. The two entry points split the work — free typing never interrupts the workflow, and the dictionary screen is where common values get promoted.

### Legacy migration

`.dsh-student-local.json` (7 fields) migrates automatically: field mapping (`address → hukouAddress`), parent phone preserved in the notes, per-row validation, a marker so it never runs twice, the old file kept, and a migration report written.

### Also

- The list shows 8 key columns plus a thumbnail — 71 columns would scroll sideways for screens and hide the point
- Student numbers are **not forced unique**: historical data has duplicates from major changes and grade retention, and a unique constraint would block entry
- Columns are added with idempotent `ALTER TABLE ADD COLUMN`, so future fields appear in existing databases without a migration script

### An honest caveat

The backend was measured for real (74 columns created, all 71 fields round-tripped, photo storage, 14 migration checks, zip extraction, CSV encoding).

**The rendered UI was not verified** — jsdom performs no layout. This project has already been burned three times that way (a lightbox whose tests were green but which rendered black or clipped), so the interface parts **need a visual check**.

tsc clean, vitest 80 files / 641 passed / 1 skipped, 65 assertion scripts pass, build and bundle smoke pass.

**Host-side change, so DSH must be restarted.**

## 1.2.6 (2026-10-31)

Photo zoom, saving, password reuse, mandatory terms — and one revert after getting it wrong.

### The lightbox became a shared component

New `src/client/ImageLightbox.tsx` serves both the student-photo viewer and the leave-attachment preview, so zoom/rotate/pan/multi-image behave identically. The ~400-line implementation in the leave page (plus 53 lines of CSS) was removed; the component carries its own styles.

Two capabilities lost during that extraction were restored (caught by the existing 96 tests): keyboard shortcuts (`+ - R 0`) and the `data-pan-x/y` attributes.

### Small images could not be fully shown when zoomed — took three attempts

The user reported that zooming a small photo left only a middle strip visible, even though the container had plenty of room.

**Cause**: `transform: scale` only scales *visually* and does not change layout size. The image still occupies its original box, so the enlarged content is clipped by the parent's `overflow`.

Two dead ends, both documented in the code:

| Attempt | Outcome |
|---|---|
| Measure the stage, set layout width/height to `fit × zoom` | Image grew the stage → ResizeObserver recomputed → feedback loop, image vanished at some ratios |
| Switch to `position: absolute` to break the loop | Stage only had `flex:1` with nothing to give it height → collapsed to 0 and the **whole stage went black** |

**Final fix**: the CSS `zoom` property. It changes layout size and triggers reflow, **without any JS measurement**, so neither failure mode can occur. The stage now uses `overflow:auto`, so over-sized images can be scrolled.

### Save to device

The Yiban image server **sends no CORS headers** (verified: `content-type: image/jpeg`, no `access-control-*`), so `<img>` renders while `fetch` is blocked — the photo is visible but cannot be saved.

Solution: a **same-origin proxy in Host** (`mode=image`) that fetches with the Yiban cookie and returns the bytes, restricted by a hostname allowlist (`yiban.shzvce.cn` only).

Two bugs fixed along the way:

- **`.gnd` extension**: the extension was scraped from the URL, so `...jpg?sign=xx.gnd` yielded `.gnd`. It now comes from the response `content-type` only.
- **Saves failing**: `revokeObjectURL` ran via `setTimeout(..., 0)`, revoking immediately while the browser's download is asynchronous — the data was gone before it was read. Now delayed by 60 seconds.

### "Remember password" did not actually spare the typing

The password **was** stored, but the login flow never used it: the dialog started empty and Host only honoured the request body. When the field is blank, Host now falls back to the saved password (username must match), and the dialog allows an empty submission with a hint.

The captcha still has to be typed — that is a hard limitation of Yiban, which is why the 正方-style silent re-login is impossible here.

### Academic terms are mandatory, and end ≥ start

Both terms are required with no "all" option, and the end dropdown only lists terms not earlier than the start.

The upstream dictionary turned out to be **descending** (51 entries, `203316` first and `201703` last), which would render the range upside down, so the UI sorts ascending.

### Also

- Student grades: removed "graduated only" and its "graduation year" companion; both are forced empty on submit so a stale cached value cannot keep affecting queries.
- Student grades: the loading bar no longer reappears — the role and readiness flags are persisted, so an already-probed account skips the ~6s "identify role → load campuses/colleges" pass.
- Tests: new `tests/lightbox-layout.assert.ts` (guards against CSS combinations that make the image invisible), plus `tests/grades-terms.assert.ts` and `tests/login-and-lightbox.assert.ts`.

tsc clean, vitest 80 files / 641 passed / 1 skipped, 65 assertion scripts pass, build and bundle smoke pass.

**Host-side change (image proxy) — DSH must be restarted.**

## 1.2.5 (2026-10-31)

Two UI-consistency fixes.

### The same login dialog looked different on two pages

The user noticed that the **same** `YibanLoginDialog` rendered differently in the student-profile page and the leave-approval page.

The cause was **duplicated CSS**, not props (my first guess blamed `hasSavedPassword`, which was wrong):

| class | Defined in | Difference |
|---|---|---|
| `.dcu-exp-mask/panel/head/close` | `BatchExportDialog` **and** `StudentProfileView` | z-index 80 vs 1200, radius 12px vs 14px |
| `.dcu-yiban-*` (login-dialog only) | **only** `LeaveApprovalView` | nothing at all in the student-profile page |

CSS is global, so:

- opened from **leave approval** → `.dcu-yiban-panel{width:460px}` applies → **460px wide**
- opened from **student profile** → that rule is absent → **720px wide**, 14px radius, half the styles missing

Fix: a new `dialog-style.ts` holds `DIALOG_SHARED_STYLE` and `YIBAN_LOGIN_STYLE`, and **the dialog component injects its own styles** instead of relying on whichever page happens to be mounted. All three duplicated blocks were removed.

Also fixed a latent issue: the export dialog's mask used `z-index:80` while the login dialog used `1200`, so layering broke when both appeared. Unified now.

### Timetable and lesson-design pages no longer leave side gutters

Two width caps:

- `WorkspaceContainer`: `.dcu-ws-timetable{max-width:1080px;margin:0 auto}`
- `LessonDesignView`: `.dcu-ld{...max-width:920px;margin:0 auto}`

The student-work pages (`.dcu-sp-page`) have no such cap, which is why they filled the width. Both are now `width:100%`.

Remaining `max-width` occurrences are `@media` breakpoints (single column on narrow screens) and were left alone.

Tests: new `tests/dialog-style.assert.ts` (one definition only, dialog injects its own styles, pages do not redefine) and `tests/layout-fullwidth.assert.ts` (both pages fill the width and keep their breakpoints).

tsc clean, vitest 80 files / 641 passed / 1 skipped, 62 assertion scripts pass, build and bundle smoke pass.

Client-only change, so a **page refresh** is enough.

## 1.2.4 (2026-10-31)

Fixes the contradiction where the page said "logged in" while the list below reported an expired session.

**Root cause**: the status endpoint only checked whether a local file existed:

```js
loggedIn: session !== undefined    // merely means "a session file was saved once"
```

The session had long expired on the server while the file remained, so the two places disagreed and the user had no way to tell which to trust.

**Fix**: actually ask the server. The session cookie is used against the smallest endpoint (the department dictionary, `getGxqtDeptAllForStu.do`); being bounced to the login page means the session is dead.

Verified against a real session: the local one was 2021011 (signed in the previous evening at 18:40), the probe reported "expired", matching the screenshot; a forged cookie is also correctly rejected.

Three safeguards:

- **Results cached for 60s** so opening pages does not hammer the endpoint (measured: 235ms first, 0ms after)
- **Cache cleared on login/logout**, otherwise stale verdicts linger for a minute
- **Network errors never mark the session dead**, so a flaky connection is not reported as being logged out

**On automatic re-login**: not possible, because of the captcha. The 正方 system needs no captcha, so `jw-session` silently re-authenticates with the stored password and the user never notices. Yiban login **requires a human to type a captcha**, so the only honest option is to report the real state and let the UI pop the login dialog (captcha already loaded, one glance and a few keystrokes).

Tests: new `tests/yiban-session-probe.assert.ts` pinning "hit a real endpoint", "recognise all three expiry signals", "network errors are not misjudged", and "the status endpoint uses the probe rather than file existence".

tsc clean, vitest 80 files / 641 passed / 1 skipped, 60 assertion scripts pass, build and bundle smoke pass.

**Host-side change, so DSH must be restarted.**

## 1.2.3 (2026-10-31)

Persistence rolled out to **all seven pages**.

| Page | Persisted |
|---|---|
| Student profile | Whole screen (filters, rows, page, active tab) |
| Student grades | Filters, applied filters, rows, page, page size, searched flag |
| **Class timetable** | Filter, applied filter, cascade options, result |
| **Room timetable** | Filter, applied filter, selected room, result |
| **Teacher timetable** | Term, teacher id, timetable being viewed, result |
| **My-classes timetable** | The whole-week timetable result |
| **Leave approval** | Filter, applied filter, page, page size, list |

Every page follows the same three-step recipe, which is now stable:

1. `useState` → `usePersistentState`
2. Seed the `ready` flag from the cache (start "ready" when results exist)
3. **Skip the first run of the initial-load effect when a cache is present**

Steps 2 and 3 are the important ones. Without them the data is restored and then immediately overwritten by a re-query — which is exactly what the earlier "still reloading" rounds looked like.

**Teacher timetable needed one extra case**: it dedupes roster fetches through a `fetchedRosterKey` ref. After a remount the ref is empty, so the roster was refetched and `teachers` overwritten. Cached teachers are now treated as "already fetched".

**Two real problems the tests caught** (both fixed):

- The list-query effect re-queried right after restore, flipping the status to `loading` and making the rows disappear. Fixed with a `firstListRun` ref that skips the first run.
- jsdom's `localStorage` is shared within a test file, so one case's "already loaded" state leaked into the next and made it skip the initial load, leaving no rows from the mocks. Fixed with `beforeEach(() => window.localStorage.clear())`.

Tests: `tests/persist-state.assert.ts` pins **every page and every cache key**, so a page that forgets will fail.

tsc clean, vitest 80 files / 641 passed / 1 skipped, 59 assertion scripts pass, build and bundle smoke pass.

Client-only change, so a **page refresh** is enough.

## 1.2.2 (2026-10-31)

Turned the "coming back reloads everything" fix into a shared utility — and found the actual bug behind last round's failure.

- **Why the previous round did not work.** To make "requests only fire on Search", this was added:

  ```js
  useEffect(() => {
    setStudents([])       // clear the list
    setListState('idle')
  }, [className, college, major])
  ```

  **An effect always runs once right after mount**, so the sequence became: `mount → restore list from cache → effect clears it → blank`. The cache read and write were correct the whole time; the freshly restored data was wiped by this effect. The previous rounds investigated "why is the cache not hit", "is localStorage available", "how does the host unmount" — all wrong directions.

  `useResetOnChange` (which skips the first run) now solves it properly.
- **New `src/client/persist-state.ts`:**

  - `usePersistentState(key, initial)` — same call shape as `useState`; the value is written to localStorage (prefix `dcu-keepalive/v1/`, 30-minute expiry) and survives a host unmount/remount.
  - `useResetOnChange(reset, deps)` — resets on dependency change but **skips the first run**. This is the formal fix for the bug above, so the trap is not re-introduced.

  localStorage rather than a module-level variable because the latter dies on page refresh, DSH restart, and plugin HMR module reload.
- **Wired into two pages:**

  | Page | Persisted |
  |---|---|
  | Student profile | Whole screen (filters, rows, page, active tab) |
  | Student grades | Filters, rows, totals, page, page size, searched flag |

  Grades gain the most — leaving and returning used to require a re-query costing 13–29s.
- **Fixed an edge case**: if the user leaves mid-query, the persisted state stays at `loading`, so returning would spin forever. It is now corrected to `ready` (when rows exist) or `idle` on mount.
- Cache reads and writes now log diagnostics (`[keepalive]` / `[student-cache]`). Failures used to be silent, which is part of why the earlier rounds were so hard to diagnose.
- Removed the unused intermediate `keep-alive.ts` and its test so two competing approaches do not coexist.
- Tests: new `tests/persist-state.assert.ts` pinning "first run must be skipped", "read the cache only in a lazy initialiser", and **which pages are wired and which keys they persist** (a new page that forgets will fail).
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 59 assertion scripts pass, build and bundle smoke pass.
- Client-only change, so a **page refresh** is enough.

## 1.2.1 (2026-10-31)

Student-profile UI work, a richer list, and the root cause of "switching back reloads everything" — after several rounds of wrong guesses.

- **Found the real cause of "coming back to the workspace reloads the data".** From the host's `dsh-client-ui-layout`:

  ```js
  function MainPanel({ usePanelInfo, renderSlot }) {
    return renderSlot('main', {}, {
      entryKey: usePanelInfo(info => info.activePanelId) ?? 'conversation',
    })
  }
  ```

  `selectPanel(null)` merely sets `activePanelId` to `null`, so **`entryKey` switches from our panel id to `'conversation'`** — `renderSlot` renders a **different slot entry**, and React unmounts the whole workspace subtree. Coming back is a **fresh mount**, not unhiding.

  So "the tab was never closed" only preserves the **tab list** (kept in localStorage); the **page's data** has to live outside the component. Two earlier attempts missed: a module-level variable covered one page only and died on page refresh / DSH restart / plugin module reload; and it was read through an expression recomputed on every render, which made the effect re-run.

  Student profile now caches the whole screen in **localStorage** (filters, enriched rows, page, active tab) for 30 minutes; returning restores it without running the load chain.
- **List now shows 10 columns**: photo, name, student no., gender, ethnicity, political status, class, major, ID card, phone.

  The upstream roster endpoint returns only `id` + name; everything else lives in the detail endpoint, which has **no batch form** (multiple ids return an empty object) and is **processed serially upstream** (2 concurrent requests take as long as 24: 22s for 46 students either way). Hence pagination plus per-row enrichment: **15 rows per page load in ~7.5s, with the first row visible at 0.6s**.
- **Opening "details" no longer issues a second request.** Enrichment already produces the detail groups and family data, so the dialog renders straight from that — **zero requests**. Measured: 134ms reused vs 661ms refetching the main record, identical data.

  Two regressions came from this: ① groups were passed without the photo, so the reuse path skipped the main record, had no `xjimg` and showed no photo; ② groups and photo were passed but family data was not, so the "ready" check failed, fell back to the request path — which reuses groups and therefore still skips the main record — losing the photo again. All three are now passed together.
- **Requests only fire on "Search".** Changing the class used to auto-fetch, so tweaking a filter kicked off a 20-second per-row enrichment. Changing conditions now just invalidates the previous result; "Clear" no longer refetches either. The college → major → class cascade still loads automatically — that fetches options, not students.
- **UI details**: Yiban tab moved to second position; "filter this list" removed; empty selects no longer tinted grey (same colour as inputs); "Search" stays enabled and pops a dialog when no condition is set ("fill in at least one of class, student no., name or ID card"); primary/secondary buttons now use the shared `TIMETABLE_SHARED_STYLE`.
- Tests: new `tests/keep-alive.assert.ts` and `tests/student-cache.assert.ts` (simulating unmount→mount cache round-trips); `tests/student-profile.assert.ts` grew to 16 groups.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 59 assertion scripts pass, build and bundle smoke pass.
- Client-only change, so a **page refresh** is enough.

## 1.2.0 (2026-10-31)

**When you are not signed in, a sign-in dialog now opens instead of a line of text asking you to go somewhere else.**

Every page used to do its own thing: student profile showed an amber "sign in to Yiban under Leave approval first", student grades showed a red "not configured yet", and the timetable pages `return`ed a whole page of explanatory text, replacing the feature entirely. All of them now open a dialog so you can sign in on the spot.

| Page | Dialog |
|---|---|
| Student profile, Leave approval | Yiban sign-in |
| Student grades, teacher/class/room/my-classes timetables | Academic system sign-in |

Details:

- **Student profile** checks the Yiban session on entry and opens the dialog **immediately** when signed out. A mid-session "expired" response reopens it too — not just the first load. Closing the dialog leaves a "Sign in to Yiban" button in the filter bar.
- **The five academic-system pages** call `openJwDialog()` as soon as `needsCredentials` becomes true.
- **When credentials are already saved, the Host signs in automatically** and the dialog never appears — that behaviour predates this change and was confirmed to still hold.
- The old `if (needsCredentials) return <notice>` pattern is gone. **The page renders normally** and only the dialog opens, so closing it leaves the page skeleton visible and "Reload" reopens it.
- **Student grades now raises a dedicated `GradesNeedCredentialsError` for 428.** All four request paths previously wrapped 428 in a generic `Error('not configured')`, which the UI could only render as red text — it had no way to tell "not signed in" from any other failure.
- Removed three now-unused locale keys: `school.timetable.needLoginTitle`, `student.needLoginTitle`, `student.needLoginHint`.
- Tests: new `tests/login-prompt.assert.ts` pinning the two rules — sign-in must be a dialog, and no page may explain the situation in text instead.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 57 assertion scripts pass, build and bundle smoke pass.
- Client-only change, so a **page refresh** is enough.

## 1.1.99 (2026-10-30)

Student work → Student profile. Two tabs: "From Yiban" reads the school's Yiban student system; "Local data" lives on this machine and is yours to maintain.

- **New "Student profile" page.** Both tabs stay mounted, so switching back does not refetch.
- **Yiban tab: college → major → class cascade, picking a class lists its students automatically** (one request per class, no paging). A name filter narrows the current list locally.

  **One nasty trap**: sending only `xy/zy/bj` returns **200 with an empty body**, which looks exactly like "this class has nobody". Adding the four empty parameters `xnj/xm/xh/sfzh` makes it return 38 students — the school's own `yz()` sends them all, and the server decides validity by whether the parameters are present. All seven are now sent.

  Also, copying `X-Requested-With: XMLHttpRequest` from the HAR caused **403 on every call**; dropping it fixes it (the browser gets away with it because it sends a full fetch context).
- **Exact lookup by student number, name or ID card**, without having to fill the cascade first, and across classes. The name parameter must be `encodeURI`'d **twice** (the school writes `encodeURI(encodeURI(xm))`); one pass finds nothing.
- **A "Graduated" option appears when a major has no classes.** The upstream class endpoint omits graduated classes, so some majors list zero classes (measured: E-commerce). Querying by major alone still returns 45 students, in classes like "电商高23班" — those students were previously invisible. Selecting "Graduated" clears the class parameter and queries by major.
- **SSO hand-off.** Yiban's `/xj/` is a separate SSO application; the leave-system cookie alone is not enough (you get bounced to the unified login page). The portal's redirect chain is now followed manually:
  `loginssotoken` → `sras/logingxqtsso` → `/xj` → `/xj/MianApplication.do`
  which yields the `gaut_sras_login` and `xj` cookies the endpoints require. The result is written back to the session file and cached in-process for 10 minutes.
- **Student detail fields rewritten to match the mobile page.** Six fields teachers actually use were missing and are now included: political status (`zzmm`), college name (`xymc`), major name (`zymc`), native place (`jg`), postal code (`yzbm`), and dormitory (`xq`/`ssl`/`ssdy`/`ssh` joined into one line).
  Two mislabelled fields corrected: `shequganbu` is "**干部姓名**" and `ganbuphone` is "**干部联系电话**" (previously mislabelled as "社区干部"/"干部电话", with the officer's phone pointing at the wrong field).
- **Student photo.** The top-level `xjimg` is a relative path whose base is **`/xj`**, not the site root (`config.js` has `BASE_URL = "https://yiban.shzvce.cn/xj"`). Missing `/xj` produced 404s. After the fix, photos for 大数据高25-1班 load (35–55KB JPEGs).
  One student's photo file is **0 bytes** (200 with empty content); failed loads now fall back to a "No photo" placeholder instead of a broken image.
- **Local tab.** Stored at `<profile>/.dsh-student-local.json`; add, edit, delete and bulk-import CSV. Chinese CSV headers are understood, unknown columns are ignored, rows without a name are skipped. Writes use temp-file plus atomic rename, falling back to a direct overwrite if rename fails.
- Tests: new `tests/student-profile.assert.ts` (13 checks, including a real round-trip of the local store with CRUD and CSV import); two routes added to `tests/business-rest-auth.assert.ts`; `student-profile` added to the implemented set in `tests/student-work-view.spec.ts`.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 56 assertion scripts pass, build and bundle smoke pass.
- Includes Host-side changes (two new routes, SSO hand-off, parameter passthrough), so **DSH must be restarted**.

## 1.1.98 (2026-10-30)

- **Fixed: switching tabs reloaded the whole page.** The tab was still open, yet going back to it triggered a full reload — student grades re-ran role detection and the filter dictionary (~9s), leave approval re-logged in and refetched its list, timetables refetched terms and classes. The cause was `WorkspaceContainer` rendering only the **active** tab: switching away unmounted it, switching back remounted it, and every `useEffect` ran again from scratch.

  All opened tabs now **stay mounted**; only visibility changes (`hidden`). Returning to a page that has already loaded is instant, and scroll position, entered filters and results are preserved. None of these pages run `setInterval`/`setTimeout` background work and their event listeners already clean up, so keeping them alive costs nothing.

  Along the way, the "only one page in the DOM" assertion in `tests/student-work-view.spec.ts` now checks the **visible pane** instead (same intent, updated to match the new implementation).
- **Leave approval: the approve button is now amber.** The previous green `#15a93c` is reused heavily on this page (sidebar primary, table headers, status badges, scrollbar), so action buttons blended in and it was hard to tell which pill was clickable. Approve-style buttons are now amber `#e8912d`; together with the orange-red `#e4572e` of "return" they sit in the same warm family but ~20° apart and brighter, so approve and reject are unambiguous.
- **"Teacher revoke" keeps its original green.** It shared the `dcu-leave-action-pass` class with the approve button, so a colour change repainted both. Although both submit `verdict=Y`, they mean very different things — approving a new request versus revoking one already granted. Revoke now has its own `dcu-leave-action-revoke` / `dcu-leave-review-revoke` classes, still `#15a93c`. The dialog's confirm button distinguishes them by `rowAction === 'revoke'` for consistency.
- Tests: new `tests/workspace-keepalive.assert.ts` (4 checks); colour assertions added to `tests/student-work.assert.ts`; `tests/student-work-view.spec.ts` adjusted.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 55 assertion scripts pass, build and bundle smoke pass.
- Client-only change, so a **page refresh** is enough — no DSH restart needed.

## 1.1.97 (2026-10-29)

This round is about actually being able to find the student you want, and about making long loads visible.

- **Query by student number or name alone**, when you do not know which class they are in. Making campus/college/grade/major/class all required had blocked the most common case. There are now two ways to search: ① pick college + grade (major and class may be left as "all"); ② enter just a student number or name. Typing either relieves the required fields automatically (asterisk gone, no red, button enabled) and shows "querying by student no./name".

  Measured with the teacher role: student number alone 696–2056ms, name + term 1347ms, no conditions at all times out — so person-only lookups are fast and only the empty case needs blocking.
- **Filters now unlock step by step: college → grade → major → class.** Until the previous level is chosen, the next one says "choose the level above first" and is disabled; a level with genuinely no options says "no matches". Changing a level clears everything below it, so no stale value survives that is no longer in the list.

  - **College:** the upstream `comm_cxJgdmList` returns 26 organisations, **19 of them administrative** (party office, finance, library, youth league…), with no classes at all. The list is now derived from the `jg_id` values present in class data, leaving only the **7 that actually teach**.
  - **Grade:** there is no dedicated endpoint, so it is derived from the distinct `njdm_id` values in that college's class data, newest first.
  - **Major:** upstream `comm_cxZydmList` **ignores `njdm_id`** (passing a grade returns the same count), so majors are filtered from class data by grade and de-duplicated on `zyh_id`. Measured: 12 majors college-wide, but 6 for the 2026 intake, 8 for 2025, and just 1 for 2022 — that is what "grade narrows major" actually means.
  - **Class:** upstream `comm_cxBjdmList` accepts `jg_id + njdm_id + zyh_id`, but the list is filtered from the already-fetched college classes instead, saving a round trip.
- **Major and class accept "all"; only college and grade are required.** Picking college + grade is enough to query a whole year, without choosing a major. Measured: 2023 + major(all) → 16 classes; choosing "Big Data Technology" narrows it to 3.
- **The campus level is gone.** The school has a single campus, and although the college endpoint accepts `xqh_id`, choosing it changes nothing — it was one pointless click at the front of the chain. The `xqh_id` parameter is still passed through to upstream for compatibility.
- **Added a shared loading progress bar.** Two styles used to coexist: `.dcu-ttv-loading` (spinning inline block) for timetables and a separate green strip in student grades. Both now use `LoadingBar`: a progress bar plus a stage label, and student grades advances through "confirming account role (~6s) → loading filter options (~2.2s)". It carries `role="status"` / `aria-live` and honours reduced motion. Class, room and my-classes timetables were switched over too.
- **No more blank screen while loading.** Entering student grades runs role detection, the filter dictionary and the cascade serially — nearly 9s — and that used to be a row of **empty dropdowns**, easily mistaken for "this feature has no data". The filter area now dims and stops taking input, with a progress bar above it.
- Tests: `tests/grades.assert.ts` grew to 16 assertion groups (step-by-step unlocking, filtering administrative colleges, grade narrowing major, major may be all, the two search modes, loading state, unified progress bar); `tests/timetable.assert.ts` switched to `LoadingBar`.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 54 assertion scripts pass, build and bundle smoke pass.
- Includes Host-side changes (cascade params, college filtering), so **DSH must be restarted**.

## 1.1.96 (2026-10-29)

Another round on student grades driven by real usage, plus a fix for a credential-save failure that only shows up on real Windows.

- **Fixed academic credentials failing to save (`EPERM: operation not permitted, rename ...`).** Saving wrote a temp file and renamed it into place, but the temp name was built as `.${basename(path)}...`. The target itself starts with a dot (`.dsh-jw-credentials.json`), so the temp name became `..dsh-jw-credentials.json.xxx.tmp` — **starting with `..`**, which Windows refuses to rename. "Save and sign in" therefore failed every time. The name is now a fixed prefix `.dsh-tmp-<pid>-<uuid>.json`, and the rename has a fallback (drop the temp file and write the target directly; it is a tiny file, so an overwrite cannot leave half-written content).
- **Added tests for academic credentials** (the module had none, which is exactly why the bug slipped through): write and read back with a dot-prefixed filename, no leftover temp files, repeated overwrites succeed, clearing works, plus a source check that `temporaryPath` never uses `basename`.
- **Student grades now always query with the teacher role.** Measured class visibility per role on one account:

  | Role | Classes visible |
  |---|---|
  | Teacher `js` | **227, across all 7 colleges (including graduated)** |
  | College counsellor | 54 (own college) |
  | Counsellor `fdy` | 54 (own college) |
  | Head teacher `bzr` | 1 (own class) |

  The teacher role is the only one that can query any class, so when it exists it is used silently and no role control appears in the UI.
- **A dialog asks the user when there is no teacher role.** Accounts that are only head teachers or counsellors get a "choose a query role" dialog listing each usable role with how many classes it can see; the choice is remembered (localStorage). No prompt when only one role is usable or a choice was already stored.
- **Corrected a judgement error:** role eligibility was decided by whether the menu contains `N309003`, which wrongly marked the teacher role as unusable. The teacher menu genuinely lacks that entry, yet the endpoint works. It is now decided by whether the class endpoint returns any rows.
- **Campus, college, grade, major and class are now five required fields.** The search button is disabled until all are set; clicking it anyway is blocked, the offending dropdowns **flash red three times** (once per click), and the message names the missing field. Required labels carry a red asterisk.
- **Choosing a major now narrows the class list.** `fetchGradeCascade` never accepted `major`, so the class list did not follow. Measured that the class endpoint honours `zyh_id`; `major` is now passed through all four layers (view dependency → client → host route → data), and changing the major clears the selected class.
- **Class selection is single-choice.** The upstream `bh_id` accepts only one value (`A,B` returns zero rows), and one class takes 21–29s to query, so querying several serially is unacceptable (two classes took 53s). Only one class can be selected; the trade-off is "one class at a time" in exchange for tolerable latency.
- **Fixed cascade performance.** Filling in graduated classes used to fetch grade data on every dropdown open — 12–16s, independent of page size (20 rows still took 15.6s, because the bottleneck is the upstream's COUNT table scan). It is now off by default. After the fix the class dropdown went from 15929ms to **224ms** for head teachers, and from timing out to **251ms** for college counsellors.
- **Timeouts now return 504 with an actionable message** instead of a generic 503 "service unavailable": "the current role can see too much data — narrow it down with college, grade or major first".
- Tests: new `tests/jw-credentials.assert.ts` (5 checks); `tests/grades.assert.ts` grew to 14 assertion groups (`isTeacher` detection, teacher role preferred, dialog only when no teacher role, single-class selection, required fields and flashing, `major` passthrough, graduated fill off by default); `tests/grades-stats.spec.ts` updated.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 54 assertion scripts pass, build and bundle smoke pass.
- Includes Host-side changes (credential persistence, role probing, cascade params), so **DSH must be restarted**.

## 1.1.95 (2026-10-28)

Reworked the student-grades page against the upstream's actual behaviour. All four changes were verified against upstream's own raw data, and two of them correct earlier mistakes of mine.

- **Removed duplicate rows.** The page always sent `cxfkxskz=1` ("show retakes separately"), which makes the upstream expand retake records into extra rows, so one student's course appeared 2–3 times. Measured: the failing filter went from 15 rows to 22 (5 duplicated groups), and the whole set from 2893 to 2995. With `cxfkxskz=0` (what upstream's own HAR sends) there are no duplicates, and **`cxcj` still carries the retake score**, so nothing is lost.
- **Restored the "Retake score" column, read straight from `cxcj`.** I had wrongly concluded the field was unusable (one sample happened to show it equal to `cj`) and replaced the column with "Exam type". Checking upstream's raw JSON against its rendered HTML settled it: for 孙卫泽 / 大学英语Ⅰ the record is `cj=29 / bkcj=60 / cxcj=90.4`, and upstream's retake column renders exactly 90.4. The table now has 15 columns with `cxcj` shown directly, while "Exam type" stays to surface information like "graduation make-up exam" that the retake column cannot express.
- **Sorting is now "by student, then year and term": `xh,xnmmc,xqmmc`.** Upstream *looks* grouped by name but does no grouping at all (its HTML has no grouping, rowspan, or merged cells — every row is independent); it simply keeps one student's courses contiguous. Three field sets were measured:
  - `xh` alone → students cluster, but year order breaks (3/7 in order)
  - `xh,xnm,xqm` → year codes come out wrong (5/7)
  - **`xh,xnmmc,xqmmc`** → 7/7 in order, zero scattering

  It must be `xnmmc` ("2021-2022"), not `xnm` ("2021"). Sorting also turned out 2.4× faster (2.2s → 0.9s).
- **Corrected the "graduated only" wording.** It was labelled "graduated?", which implies that leaving it unchecked should show only non-graduates. Measured: upstream's `sfbys` only checks *whether* the parameter is present — `bys`, `1`, `0` and `否` all return the same 2080 rows, and omitting it returns 2667 — so there is **no "not graduated" filter**. It is now "Graduated only" with a tooltip explaining that unchecked means all students, matching the phrasing of "Failing only".
- **Fixed a real boolean-passing bug.** Unchecking "Failing only" still returned failing rows: the client sent the off state as an empty string (`? '1' : ''`), `queryString` drops empty values, and the Host therefore never received the parameter and fell back to "on by default". The client now sends `'1'` / `'0'`, and the Host's default applies only when the parameter is entirely absent.
- Tests: `tests/grades.assert.ts` grew to 12 assertions (`tjcjjs` not `tjcjls`, the failing range must be `0 ≤ x < 60`, gender from `xb`, all 17 filters and 15 columns, `cxfkxskz=0`, the three sort fields, the boolean contract, the graduation-year linkage); `tests/grades-stats.spec.ts` updated to match.
- tsc clean, vitest 80 files / 641 passed / 1 skipped, 53 assertion scripts pass, build and bundle smoke pass.
- Includes Host-side changes (parameter assembly and sorting), so **DSH must be restarted**.

## 1.1.94 (2026-10-28)

- **Fixed an academic-system login failure (a regression introduced in 1.1.93).** The account and password were correct and the browser could sign in, yet the plugin reported "incorrect username or password".
- Root cause: the previous release changed `encodeForm` to keep a literal `+` so that the grade query could send `queryModel.sortName=+`. **But the academic system's password is RSA-encrypted and submitted as Base64, whose alphabet already contains `+`** — a literal `+` is decoded as a space server-side, which corrupts the ciphertext and makes the server reject the password.
- Measured: standard encoding `%2B` → HTTP 302, login succeeds; literal `+` → "incorrect username or password"; the broken `JwClient` failed 3 out of 3 attempts, and 3 out of 3 succeeded after restoring standard encoding.
- Fix: `encodeForm` is back to standard percent-encoding, and the grade query's `sortName` now sends a space instead (encoded as `%20`, which the server also treats as "no sorting" — the grade query still works: 100 rows of 2893 in 17.4s). The lesson is recorded in a comment: **an encoding function must obey the standard; per-endpoint quirks belong in the caller, not in the global encoder.**
- Two assertions guard against recurrence: a source scan forbids `replaceAll('%2B', ...)` inside `encodeForm`, and a behavioural check requires `encodeURIComponent('a+b c')` to equal `'a%2Bb%20c'`.
- **The "All" option is removed from the Year and Term dropdowns in both the class timetable and the room timetable.** Both fields are required: sending an empty value makes the academic system return zero rows, so the user would think the class simply has no lessons. Campus / college / major / grade / building keep "All" since they are optional filters.
- Related fix: the fallback for an out-of-range dropdown value used to always fall back to the empty string; it now depends on the field — fields with "All" fall back to it, fields without fall back to the first real option (the current year/term), avoiding a silent zero-row result.
- Assertions added: Year/Term must be marked `allowAll: false`, the "All" option must be rendered conditionally on `allowAll`, and the fallback must branch on `allowAll` — one set for the class timetable, one for the room timetable.
- Note: `encodeForm` is Host-side, so **DSH must be restarted**; the timetable dropdowns are client-side and only need a refresh.

## 1.1.93 (2026-10-27)

- "Student work → Student grades" is now a real page instead of an "under construction" placeholder. The data source is the academic system's `N309003` (query student grades), reusing the existing academic-system credentials, read-only.
- Columns follow the requirement: student number, name, gender, class, major, course, credits, best score, GPA, grade, voided.
- **Gender is not in the endpoint.** All 42 response fields were checked; none is `xb`/`xbmc`. All 214 requests across the two HAR files were also scanned — only JS dictionaries and column definitions mention gender, no data response carries a value. It is therefore **inferred from the 17th digit of the ID number** (odd = male, even = female). The UI marks it with a dashed border and a tooltip reading "inferred from the 17th digit of the ID number; not returned by the academic system", so it never passes as official data.
- **On-demand querying only**: the page does not query on open and shows guidance instead. With no conditions it fetches just the first 100 rows and says "N rows in total; showing the first 100 — add conditions to narrow it down".
- Statistics are computed locally per the requested definitions:
  - Per student: failed courses, total score
  - Per class: pass rate, failing students (de-duplicated by student number, so one student failing several courses counts once)
  - Scope: all / by year / by term
  - Pass mark is 60; **graded results ("excellent", "pass") are excluded** — counting them as 0 would invent failures and understate the pass rate
- Three pitfalls found by measurement, all fixed:
  1. **`sortName` must be a literal `+`.** jqGrid uses it to mean "no sorting", but our `encodeForm` runs `encodeURIComponent` and turns it into `%2B`, which the server cannot parse and answers with a "system error" page. Measured: `+` works, `%2B` errors, a space makes the server actually sort and time out. Fixed by keeping a literal `+` in `encodeForm` (per the standard, `+` already means space in a URL, so not encoding it is correct).
  2. **A wrong role hangs until timeout.** `ensure()` always switches to `js` (teacher), but grade queries need `bzr` (counsellor); with the wrong role the server neither errors nor returns data and the request sits for 60 seconds. Added `switchRole()`, which remembers the active role, switches when needed, and skips when already correct.
  3. **One page takes 16–20 seconds, so a full pull is impractical.** 29 pages would take over 8 minutes. Statistics cap at 3 pages and set a `truncated` flag, with the UI stating plainly that "statistics cover only the rows fetched; narrow the conditions".
- Verified: querying student `650105200308011916` returned 27 rows, aggregating to "27 courses / 3 failed / total 1938 / pass rate 88.9% / 1 failing student", gender inferred as male, all field mappings correct.
- Tests: new `tests/grades-stats.spec.ts` with 15 cases (gender inference edge cases including 15-digit and invalid characters, graded results excluded, the 60 mark, pass-rate denominator, failing-student de-duplication, scope filtering, sort order); `tests/student-work-view.spec.ts` grew to 4 cases (student grades renders the real UI rather than a placeholder).
- Also updated: the `/grades` endpoint is registered in the REST auth assertion list, and `student-grade` is removed from the "under construction" assertions.
- Note: includes a Host-side change (a new `/grades` route plus role switching), so **DSH must be restarted**.

## 1.1.92 (2026-10-27)

- Fixed "**the timetable keeps saying 'academic session expired, please sign in again' even though the account and password are saved, and refresh does not help**".
- Root cause: `ensure()` contained `if (this.client !== undefined) return this.client` — it **reused the in-memory client unconditionally**. Once the academic session timed out that client was dead, but it stayed in memory and kept being returned. So "Refresh" merely failed again with the same dead session, and restarting DSH did not help either.
- Verified: the on-disk session was indeed expired (`isSessionValid()` returned false), yet **signing in with the saved password succeeded**. The credentials were never the problem; the recovery logic was.
- Fixed in three layers:
  1. **Probe before reuse**: an in-memory client idle for more than 5 minutes is checked with `isSessionValid()` first; if invalid it is discarded and a fresh login happens. Clients used within 5 minutes skip the probe to save a round trip.
  2. **Re-login automatically when the session expires mid-request**: a new `withRelogin()` wrapper catches "session expired", drops the dead client, signs in again with the saved password, and retries once. The user never notices.
  3. **Retry only on session expiry, and only once**: wrong password or network failure is not retried (pointless, and repeated attempts risk locking the account); a still-expired session after re-login is surfaced, since that is not a plain timeout.
- Added a dedicated `JwSessionExpiredError`. Session expiry used to be a plain `Error`, so upper layers could not distinguish "should re-login" from "re-login will not help".
- Covers every fetch entry point: `terms` / `classCascade` / `classTimetable` / `roomTimetable` / `timetable` / `teacherTimetable` — all six go through `withRelogin` (missing one would reproduce the bug).
- Verified against a genuinely expired session: before the fix all three endpoints errored; after it `terms` took 8.4s (probe plus re-login), `teacherTimetable` returned 277 teachers in 1.26s, `classTimetable` returned 119 classes in 0.98s. A second run reused the session and `terms` dropped to 2.98s. The session file was rewritten with fresh cookies automatically.
- Assertions added: `PROBE_AFTER_MS` / `lastSuccessAt` / `withRelogin` / `JwSessionExpiredError` must exist, and `withRelogin` must be used in at least 6 places.
- Note: includes a Host-side change, so **DSH must be restarted**.

## 1.1.91 (2026-10-27)

- The leave list gained an "**out of campus**" badge, shown next to the travel type.
- **This field is not in the list endpoint.** All 38 fields returned by `listjsonGxqtQingJia.do` were checked and none relate to campus; the detail page's 14 fields have none either. It exists only in a separate school application — the **GBI "leave list" report** (`gbi/report/list.htm`, column 8 of 19).
- Implementation: a new Host-side `mode=outofcampus` fetches the full report and aligns it to the main list by **student number + start time + end time**. Measured over 529 records: **100% matched, zero misses**, about 1.6s for a full pull (100 rows per page × 6 pages).
- The report needs three steps (the token is single-use, so all three run every time): `gbireportinfo.do` → `<report page>.ghtml` → `/gbi/report/list.htm`.
- Measured values are **`校内` / `校外`** (not "not leaving campus" / "leaving campus"). Distribution: 485 out, 15 in, 3 empty.
- Colours: in-campus = grey-green 🏫 (staying inside, lower risk), out-of-campus = orange 🚪 (leaving, worth more attention). **Deliberately not reusing the travel type's blue/red** — this is a different axis (leaving the gate vs how far), and sharing colours would suggest they are the same thing.
- **An empty value renders nothing**: no guessing "in campus", and no "—" either, since that would read as "not leaving campus", equally wrong. Values outside the known set render as plain text without a coloured chip.
- A failed report fetch is skipped silently: the list still renders and the column simply does not appear, with no error — it is supplementary information and must not break the main flow.
- Tests: `tests/yiban-leave.spec.ts` grew to 35 cases (key composition with whitespace trimming, report table parsing, empty cells parsing to an empty string rather than undefined, rows defaulting to empty instead of guessing); `tests/yiban-leave-view.spec.ts` grew to 96 cases (badges for known values with distinct colours, nothing rendered for empty, endpoint failure not affecting the list, plain text for unknown values).
- Verified end-to-end against real data: 503 report keys and 100 list rows, all matched; Chromium rendering confirmed the two colour tiers are distinguishable and empty values take no space.
- Note: includes a Host-side change (a new `mode=outofcampus`), so **DSH must be restarted**.

## 1.1.90 (2026-10-27)

- Leave approval now supports **single-record review** — the first and only write operation in this plugin. Action buttons sit directly in the Actions column:
  - First submission → "Approve" and "Send back"
  - Final approval → "Teacher revoke" and "Send back"
  - Returned for leave / Rejected / Student withdrawn / Withdrawn after teacher approval → only "View"
- Whether a button appears is **not hard-coded from the status**; it is parsed from the list endpoint's `samplewfcode`. That field is not an encoding but a server-rendered **button HTML fragment** (`<a ...>审核</a>` / `<a ...>教师撤销</a>`) produced from "current account + record status". Using it is authoritative: it follows role changes, account changes and school workflow changes automatically. Measured: the `showbtn` field is `null` for all 526 records; only this field carries content.
- Clicking an action button opens only a small **"Review comment" modal** (480×261) rather than the detail dialog: the title is the action just clicked, one line of "name · class" guards against hitting the wrong row, one comment box, and Cancel / Submit. To see the record itself, use "View".
- Comment rules match the school's: **required when sending back** (red asterisk, explanatory placeholder, front-end blocks empty submits, Host re-checks), **optional when approving or revoking**.
- "Teacher revoke" also submits `approvestatus=Y`. The basis is the extra entry that appears in the approval history after a revoke, whose status column reads "通过" (approved) rather than "退回" (sent back) — **this is a measured inference, not verified by an actual write**.
- Measured parsing over 526 real records: 1 first-submission → `review`, 31 final-approval → `revoke`, the other 494 (322 returned / 96 student-withdrawn / 46 rejected / 30 withdrawn-after-approval) → no action. This matches the school's own page row by row.
- **Still not implemented**: batch review, delete (`delGxqtQingJia`), edit (`editGxqtQingJia`), the revoke endpoint (`chexiaoGxqtQingJia`), and attachment upload. The Host has no routes or fetch functions for them, and a source-scanning assertion catches any accidental reintroduction.
- Detail always goes through the **`approveFlag`-free** read-only page; the server's review form page is never fetched, since that page carries its own review buttons and would become a second write path.
- The "Read-only" badge at the top of the page became "Single reviews allowed" — claiming read-only while offering a write operation would be wrong.
- Tests: `tests/yiban-leave.spec.ts` grew to 31 cases (real-HTML parsing of `parseRowAction`, empty/unknown labels, same text in an attribute not misleading the parser, `rowAction` attached to the row); `tests/yiban-leave-view.spec.ts` grew to 92 cases (action buttons in the Actions column, clicking them does not fetch detail, send-back modal title and required hint, empty comment blocked, approve/revoke submit Y, send-back submits N with the comment, batch/delete/edit/revoke endpoints never touched).
- Layout measured in real Chromium: all three action rows stay on one line at 21px height, buttons 43/66/43px wide, modal 480×261px.
- Note: includes a Host-side change (a new `mode=approve` POST route), so **DSH must be restarted**.

## 1.1.89 (2026-10-27)

- The "leave reason" and "destination" columns now show **at most two lines**, with an ellipsis beyond that and the full text available on hover via `title`.
  - The previous release let the destination wrap freely, so a long address pushed the row height to three or four lines and only a handful of rows fit on screen. Both columns are now capped at two lines.
  - Single-line `text-overflow:ellipsis` cannot be used here (it only applies under `nowrap`), so this uses `-webkit-line-clamp:2`, with `max-height:2.9em` as a fallback so the row cannot grow unbounded in an environment that does not support clamp.
- Width moved from the `td` to an inner `span`: in auto table layout the browser largely ignores `max-width` on a `td` (column width follows content), so setting it there had no effect.
- The wrapping rule has to be written as `.dcu-leave-table td.dcu-leave-x`: the base table style `.dcu-leave-table td{white-space:nowrap}` is a class-plus-element selector, and a single class selector loses to it, leaving wrapping inactive.
- Verified in real Chromium (not just by asserting on CSS text): long text has `clientHeight` 35px = 2 lines (line height 17.4px) with `scrollHeight` 52px clipped away; short text occupies a single 17px line and takes no extra height.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 84 cases, adding "the full destination text is in the DOM and clamped to two lines" and "the reason column is likewise two lines with the width on the inner span".
- Note: client-only change, so a page refresh is enough.

## 1.1.88 (2026-10-27)

- Fixed "the leave destination is incomplete: province, city and county are missing". The school stores the destination in **four separate fields**: `gxqt_qingjia_sheng` (province), `gxqt_qingjia_shi` (city), `gxqt_qingjia_quxian` (county) and `gxqt_qingjia_qjqx` (street address). Only `qjqx` was being used, so the list showed nothing but a house number.
  - Measured example (Zhou Yaona): province=`Xinjiang Uygur Autonomous Region`, city=`Urumqi`, county=`Saybagh District`, address=`No. 403, Unit 4, Building 1, Tianhai Residential Area, Hongmiaozi Road`; the detail page joins all four with spaces.
- Added `composeDestination()`, which joins the four parts in the detail page's order as `province city county address`, skipping empty parts (an intra-city leave has empty province/city/county and keeps only the address) and without de-duplicating (if a student writes the province and city into the address, the result matches the school's own page).
- `LeaveRow` gained `province` / `city` / `county` / `address`; `destination` is now the fully composed string and the UI renders it directly.
- The list's "destination" column **no longer truncates with an ellipsis**; it is width-limited and wraps instead (`white-space:normal`). The column is inherently long, and truncating it would drop the province/city/county a second time. The full text is also in `title` for hover.
- Tests: `tests/yiban-leave.spec.ts` grew to 27 cases, adding the composition rule against three real records, empty-part skipping, no de-duplication, the four fields being preserved separately, and legacy rows with missing fields; `tests/yiban-leave-view.spec.ts` grew to 83 cases, adding "the destination shows the full province/city/county plus address and is not ellipsised".
- Note: includes a Host-side change, so **DSH must be restarted**; otherwise the destination still shows only the street address.

## 1.1.87 (2026-10-27)

- Fixed "the Attachments column shows — for everything". The root cause was **conflated semantics**: when the `mode=attachments` request failed (most commonly because the Host had not been restarted and the route did not exist), the result was treated as "no attachments", so the whole column read "—" and looked like data loss.
- Three states are now distinguished: `…` = loading, `?` = **failed to load** (orange, tooltip "the plugin backend may not have been restarted"), `—` = genuinely no attachments. A failure no longer masquerades as "no attachments".
- The default page size is back to **20** (`[20, 50, 100]`, with the Host fallback matching at 20).
- The list gained a **visibly larger vertical scrollbar**: 14px wide, brand-green thumb, track always visible (not only on hover), plus Firefox's `scrollbar-color`. The default scrollbar is thin and only obvious on hover, so users often could not tell there was more content below and assumed the list ended there.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 82 cases, adding "a failed attachment request shows '?' rather than '—'" (directly covering this production issue), "the container must have a custom-width scrollbar with clearly coloured thumb and track", and "the default page size is 20".
- Note: includes a Host-side change, so **DSH must be restarted**; otherwise the Attachments column will show "?" instead of real counts.

## 1.1.86 (2026-10-27)

- The leave list now **lazy-loads attachment counts** (option B) and **defaults to 10 rows per page**.
- Previously, to show "📷 ×1" in the Attachments column, the Host had to read 20 extra detail pages on every page turn, adding 0.6–0.8s to the first screen — that was the real cause of the perceived slowness (nothing to do with images; the list never loaded any).
- It is now split in two steps: the list returns and **renders immediately**; attachment counts are filled in by the background `mode=attachments` request. While pending the column shows "…", then becomes "📷 ×N" or "—".
- Measured speedup: with the default 10 rows the first screen appears in **113ms** (down from 653ms), about **83%** faster. Attachments fill in roughly 540ms later, which users barely notice.
- 10 rows per page: `PAGE_SIZE_OPTIONS` is now `[10, 20, 50, 100]`, and the Host fallback default matches at 10, keeping the first screen light.
- Also fixed a latent issue: the server-returned `pageSize` could override the user's choice. The test stub now echoes the requested value, which is what the real endpoint does anyway.
- Attachments remain a nice-to-have: if `mode=attachments` fails the list still renders, the column falls back to "—", and no error is shown.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 81 cases, adding "the list request does not wait for attachments and they are fetched separately (asserting list → attachments ordering)", "a '…' placeholder appears before they arrive instead of falsely reporting no attachments", "badges appear once filled in", "an attachment endpoint failure does not break the list", and "the default page size is 10".
- Note: includes a Host-side change (new `mode=attachments`), so DSH needs a restart.

## 1.1.85 (2026-10-27)

- Fixed "after zooming in you cannot reach the image's corners". The previous release only applied `transform: scale()`, and scale **only enlarges visually without changing the element's layout size**, so the outer `overflow:auto` never produced a scrollable area — anything beyond the viewport was simply clipped, with no way to see or drag it.
- **Drag-to-pan** is now supported: once zoomed in, press and drag the image to reach any corner.
  - Panning is only enabled when zoomed in; at 100% the image is fully visible, so dragging would be meaningless and would make the image seem to drift
  - The pointer is captured while dragging, so it keeps tracking even outside the image area
  - The cursor switches from `grab` to `grabbing` and the transition is disabled while dragging, avoiding lag behind the pointer
  - Dragging never closes the lightbox by accident (the image area stops event propagation)
- Also added **wheel zoom**: scroll up to zoom in, down to zoom out. When inspecting a detail, the wheel is far handier than repeatedly clicking "＋"; zooming back to 100% or below resets the pan so the image cannot drift out of view.
- The reset button and the `0` key both clear the pan too; switching images resets zoom, rotation, and pan together.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 76 cases, adding "dragging works when zoomed in and the pan matches the pointer delta", "dragging is ignored when not zoomed in", "reset also clears the pan", "switching images clears the pan", and "wheel zoom".
- Note: client-only, so a page refresh is enough.

## 1.1.84 (2026-10-27)

- The image lightbox now supports **zooming** and **rotating**. Screenshots students upload are often crooked or have tiny text, and previously you could only view them at original size.
- The toolbar offers: zoom in (×1.25 per step), zoom out, a live percentage readout, rotate 90° left, rotate 90° right, and reset.
- Keyboard works too: `+` / `=` zooms in, `-` / `_` zooms out, `R` rotates, `0` resets (the existing `←`/`→` paging and `Esc` close are unchanged).
- Implementation notes:
  - Uses CSS `transform: scale() rotate()`, so the original image is untouched and no extra requests are made.
  - Zoom is bounded to 0.25×–8× and clamped; angles are normalized to 0–359° so repeated clicks cannot accumulate negatives or grow unbounded.
  - Once zoomed in, the image area scrolls, so nothing is hidden.
  - **Switching images resets** the view to 100% / 0°, so one image's framing never carries over to the next.
- The decision helpers (`clampZoom` / `normalizeAngle` and the bounds constants) live in `leave-list-style.ts` so their edges are directly testable.
- Tests: `tests/leave-list-style.spec.ts` grew to 21 cases, adding zoom clamping, invalid values falling back, repeated clicks stopping at the bounds, angle normalization including negatives, and four rotations returning to zero; `tests/yiban-leave-view.spec.ts` grew to 71 cases, adding zoom in/out with the percentage synced, left/right rotation accumulating, left rotation showing 270° rather than -90°, reset after combined zoom and rotation, reset on image switch, and keyboard control.
- Note: client-only, so a page refresh is enough.

## 1.1.83 (2026-10-27)

- The leave list now **never loads images in the list itself**. Previously in-flight records (first submission, awaiting approval) rendered thumbnails directly while settled ones showed only a badge; now every row shows just a "📷 ×N" badge, and the image is loaded only when the lightbox opens.
- The list page therefore makes **zero image requests**: a page of 20 rows has about ten with attachments at roughly 168KB each, so paging could previously pull several MB — now it is 0, and the cost is paid only when someone actually opens one.
- Simplified along the way: the list no longer needs the "first two thumbnails + N" expansion, so multiple images just show a total count and the lightbox lets you page through all of them.
- Cleanup: removed the now-unused thumbnail and "+N" styles in the list (`.dcu-leave-row-thumb` / `.dcu-leave-row-more` / `.dcu-leave-row-thumbs`).
- The detail dialog's attachment area is unchanged: in-flight records still render thumbnails, settled ones load only after clicking "📷 N image(s)".
- Tests: `tests/yiban-leave-view.spec.ts` adjusted to 65 cases, adding "the list never loads images, only a count badge", "the image loads only after clicking the badge (zero img in the whole table beforehand)", "multiple images show one total badge and open at 1 / 3", and "mixed image and file attachments show both badges and still no images".
- Note: client-only, so a page refresh is enough.

## 1.1.82 (2026-10-27)

- Fixed "the collapsed attachment badge is not clickable". For settled records the "📷 ×1" badge was a plain `<span>` styled with `cursor:default`, so clicking did nothing and it looked broken.
- The badge is now a **button**: clicking it opens the in-app lightbox at the first image, and it supports **paging through all of them**:
  - The lightbox gained "‹ / ›" navigation buttons and shows a group index like "2 / 3" in the corner
  - The ←/→ arrow keys also switch, and Esc closes
  - With only one image the navigation buttons and index are hidden, avoiding needless controls
- The list's "+N" (shown when more than two images are collapsed) also changed from plain text to a button; clicking it jumps straight to image N+1 and the rest remain browsable in the lightbox.
- The lightbox needs to know which images belong to the row, so the preview callback now also takes an image group; opening records the whole group and switching cycles within it. Both the list and the detail use the same logic.
- The file badge (📎 ×N) stays display-only with no clickable affordance — PDFs cannot be previewed in-app, so clicking would achieve nothing.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 66 cases, adding "the collapsed badge must be a button and opens the lightbox", "multiple images can be browsed and wrap around", "a single image shows no navigation buttons or index", and "+N is a button that jumps to the corresponding image".
- Note: client-only, so a page refresh is enough.

## 1.1.81 (2026-10-27)

- The "Attachments" column now **shows the attachments themselves** instead of being a "View" link. Previously the column was just a button, so you had to open the detail to see the screenshots students uploaded, which did not match what the column is supposed to mean.
- Data source: the list endpoint's `frameGxqtUploads` is always null (measured across all 525 rows), and attachments exist only on the detail page. The Host therefore **fetches each row's detail page concurrently** before returning the list, bringing a whole page of attachments back in one request — no more opening rows one by one.
- Concurrency is capped at 3: measured on 20 detail pages, serial takes 2.2s, concurrency 3 about 0.8s, concurrency 5 about 0.5s; higher risks rate limiting from the school's API, so 3 is the compromise between speed and load. A single failure only affects that row (treated as no attachments) and never breaks the list.
- Display rules match the detail view, so paging does not pull dozens of images:
  - In-flight statuses → thumbnails (40×40, `lazy`), at most two, the rest collapsed into "+N"
  - The 5 settled statuses → only a "📷 ×N" badge, no images loaded
  - PDFs and other non-images → an extra "📎 ×N" badge whose `title` lists the file names
  - No attachments at all → a muted "—" placeholder rather than blank space
- Clicking a thumbnail in the list also opens the **in-app lightbox**, never the browser.
- Measured on the first page of 20 rows: 1 with thumbnails, 9 with badges only, 10 with no attachments; the whole page takes about 1.08s.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 62 cases, adding "in-flight rows show thumbnails and are no longer a link button", "settled rows show only a badge with zero img", "no attachments shows a placeholder", "more than two images collapse into +N", "non-images get their own file badge", and "clicking a list thumbnail opens the lightbox".
- Note: includes a Host-side change (the list endpoint now reads detail pages concurrently), so DSH needs a restart.

## 1.1.80 (2026-10-27)

- Travel-type colours now align with the leave-type colours, as specified:
  - City (市内) = the personal-leave blue (`#3b7dd8`)
  - Out-of-province (省外) = the sick-leave red (`#d9534f`)
  - Within-province (省内) = a lighter red (`#ee7d78`), one step softer than out-of-province
- The three still differ from each other: within-province (light red) → out-of-province (red) form a depth ramp, while city stays a separate blue, so they are distinguishable at a glance.
- Because the shared-colour relationship is a hard requirement, a **relationship assertion** was added: it reads the rendered `<style>` CSS and checks "city === personal", "out-of-province === sick", "within-province ≠ out-of-province", and "all three differ". Adjusting the actual hex values later still passes as long as the relationship holds; if someone changes only one side, it fails immediately.
- The relationship is preserved in dark theme too (city/personal and out-of-province/sick brighten together).
- Note: client-only, so a page refresh is enough.

## 1.1.79 (2026-10-27)

- Fixed the misaligned header. The previous release mistook "Start - End (days)" for a header label and turned it into a two-row header (with the first row spanning two columns), which left the header at 12 columns while data rows had 11 — so every column was off by one.
- That string is actually a **cell data-format sample**, not a header. "Leave period" is back to a single column with a single-row header, and the format sample is conveyed by the cell content itself (`2026-10-27 15:30 - 2026-10-27 18:30` plus a second line `(1 day)`).
- Removed the two sticky offset rules that the two-row header needed (`thead tr:first-child` / `tr:last-child`); a single-row header only needs `top:0`.
- Added a regression guard: **the header column count must equal the number of cells in a data row**, so any future column-structure change fails immediately instead of waiting for someone to notice visually.
- Cleanup: removed the now-unused `yiban.colTimeRangeSub` string.
- Note: client-only, so a page refresh is enough.

## 1.1.78 (2026-10-27)

- The leave list now follows the requested header layout, 11 columns: Name | Class | Leave type | Travel type | Reason | Destination | Leave period | Attachments | Status | Submitted | Action. "Leave period" uses a **two-row header** (the first row spans two columns, the second reads "Start - End (days)"), with both rows sticky so neither covers the other while scrolling. The student number is no longer its own column; it remains in the data and on the detail page.
- The leave period is colour-coded by day count, with the thresholds exactly as specified:
  - ≤1 day → green
  - >1 and ≤3 days → bold orange
  - >3 and ≤7 days → bold red
  - >7 days → bold purple
  The unit "days" is appended automatically, rendering as "(3 days)".
- Travel type renders as white text on a rounded coloured pill with an icon: city = teal 🏙️, within-province = orange 🚌, out-of-province = deep purple ✈️. **Values outside that list get no background and no icon**, rendered in the normal text colour.
- Leave type works the same way: personal = blue 📝, sick = red 🏥, exam/interview = purple 🎓, other = slate 📌, with out-of-list values rendered in the normal text colour. The real data contains one "课程冲突" (course conflict) record, which falls into that case and is covered by a test.
- The "Attachments" column: the list endpoint cannot provide attachment info (`frameGxqtUploads` is always null), so the column offers a "View" entry that opens the detail page.
- New `src/client/leave-list-style.ts` turns the day tiers and both badge colour/icon decisions into pure functions. Keeping them in a separate module makes the boundary values (1/3/7 days) directly testable — those are the easiest to get wrong.
- Writing the tests surfaced a real defect: `Number('')` returns `0`, not `NaN`, so an empty day count was classified as "≤1 day" and wrongly shown in green. `daysLevel` now rejects the empty string first.
- Tests: new `tests/leave-list-style.spec.ts` with 14 cases (each day tier, the 1/1.1/3/3.1/7/7.1 boundaries, invalid counts staying uncoloured, the day unit, three distinct travel icons, out-of-list values getting no colour, and the real "课程冲突" case); `tests/yiban-leave-view.spec.ts` grew to 55 cases, adding header order with row/col spans, cell content order, both badges, and the day-tier colouring.
- Cleanup: removed the now-unused `yiban.colStudentNo` / `colDays` / `colStart` / `colEnd` strings (the assertion suite checks for unused locale keys).
- Note: client-only, so a page refresh is enough.

## 1.1.77 (2026-10-27)

- Fixed a wording defect in the attachment badge: **not every leave request has attachment images**. Measured across 525 records, 37% (192) have no attachments at all, 63% have images, and there are currently no PDF-only records. The badge previously always read "📷 N image(s)", so a record with only non-image attachments would have shown the self-contradictory "0 image(s)".
- It now picks one of three labels based on what is actually there:
  - Has images → "📷 N image(s)" (when mixed with other files, an extra "{count} other file(s)" line is shown)
  - Only non-images → "📎 N attachment(s)"
  - No attachments at all → an explicit "No attachments were uploaded for this request", with neither a badge nor an empty attachment area
- The badge also gained a `title` of "Click to expand and view attachments" so it is not mistaken for a link that opens an image directly.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 50 cases, adding "a record with no attachments shows no badge and no images", "a non-image-only record shows 'N attachment(s)' and never '0 image(s)'", and "a mixed record shows the image count plus the other-file count".
- Note: client-only, so a page refresh is enough.

## 1.1.76 (2026-10-27)

- Attachment thumbnails are now handled differently by **approval status**, to reduce load on the school's server:
  - **The 5 settled statuses** (rejected, final-approved, checked-in, student-cancelled, cancelled-after-teacher-approval) → show only a "📷 N image(s)" badge and load **no images at all**. Clicking the badge expands them.
  - **In-flight statuses** (first submission, resubmission, awaiting each approval level) → load thumbnails directly, still with `loading="lazy"`, so they download only when scrolled into view. These are the items that need action, and a glance at the screenshot helps.
- Measured effect: on the default first page of 20 rows, **only 1 needs a thumbnail**; the other 19 show just the badge. At roughly 168KB per image, image traffic per page drops from about 3MB to nearly zero — the cost is paid only when someone actually opens one.
- The decision logic lives in its own module, `src/client/leave-attachment-policy.ts` (`shouldLoadThumbnail` / `SETTLED_STATUS_KEYS`), rather than inside rendering code, so it is directly testable and easy to adjust later. When the status key is empty (no dictionary match) it **loads conservatively** — better to load one extra image than to make the user think there are no attachments.
- Interaction details: the expanded state resets when switching records so it does not leak onto a different row; closing the detail also closes the lightbox.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 47 cases, covering all 5 settled statuses deciding not to load, all 5 in-flight statuses deciding to load, conservative loading for an empty key, the settled badge with zero `img` elements, images appearing only after clicking the badge with `lazy` preserved, in-flight rows rendering thumbnails with no badge, and the expanded state resetting when switching records.
- Note: client-only, so a page refresh is enough.

## 1.1.75 (2026-10-27)

- Attachment images now preview **in-app** instead of jumping to the browser. The previous release opened a new tab on thumbnail click, kicking the user out of the app and forcing them to navigate back and find the same record again.
- Interaction: clicking the thumbnail or file name opens a lightbox; the full image scales to fit the viewport (`object-fit:contain`, no cropping, so tall screenshots stay complete). Three ways to close — the × in the corner, clicking the backdrop, or pressing Esc. The lightbox still offers "Open original in a new tab" for when you want to save the file.
- Implementation notes:
  - Thumbnail and file name changed from `<a>` to `<button>`. This does not navigate, only zooms, and a link would suggest a new page while also being treated as a link by middle-click and the context menu; the cost is explicitly resetting the button's default border and padding, otherwise an extra grey frame appears (handled).
  - The lightbox uses `z-index:120`, above the detail dialog's 80, so it is never hidden behind it.
  - Closing the detail dialog also closes the lightbox, leaving no orphan overlay.
  - The Esc listener mounts only while the lightbox is open and unmounts with it, so nothing lingers on other pages.
  - Clicking the image itself does not close the lightbox (`stopPropagation`); only the backdrop does, to avoid accidental dismissal.
- Non-image attachments (PDF and so on) cannot be previewed in the browser, so they still open externally — the only remaining case that leaves the app.
- Tests: `tests/yiban-leave-view.spec.ts` grew to 32 cases, adding "clicking the thumbnail opens a lightbox without leaving the app (asserting the thumbnail is a button and not inside an `a`)", "the lightbox image src points at the attachment", "all three ways to close", and "closing the detail also closes the lightbox"; the earlier "thumbnail is an external link" assertion now asserts it is a button.
- Note: client-only, so a page refresh is enough.

## 1.1.74 (2026-10-27)

- Fixed "the screenshots students uploaded do not show in the detail view". This was an oversight from 1.1.69: the detail view parsed the "label: value" fields and the approval-history table, but never touched the attachment section.
- Attachments live in the detail page's `<div id="gxqtupload" gxqt-value="[...]">` attribute, and its quotes are encoded as **`&#034;`** (a decimal numeric entity), not the usual `&quot;`. Handling only named entities cannot decode it, so `decodeHtmlEntities` now covers numeric, hex, and named entities.
- The detail endpoint now returns an `attachments` array with file name, MIME, extension, URL, image flag, and upload time. The detail dialog gained an "Attachments" section: images render as 88×88 thumbnails (`object-fit:cover`, so tall screenshots cannot stretch the dialog) that open the original in a new tab; non-images (PDF and so on) show an icon, file name, and download link. With no attachments it says so explicitly rather than leaving a blank area.
- Also verified and documented a counter-intuitive fact: **the list endpoint's `frameGxqtUploads` is always null** (measured across all 525 rows), so attachments exist only in the detail page. The `hasUploads` field therefore cannot be used to decide whether a request has attachments; the type comment says so and the UI does not rely on it.
- Verified that attachment URLs are **public static paths** (`/gxqtcs/filedump/xxx.gnd`) reachable without a cookie, so `<img src>` can render them directly and no Host-side proxy is needed. A spot check returned 200 / 107KB with a valid JPEG header (`FF D8 FF`).
- Full measurement: scanned 300 detail pages — **225 have attachments, 374 files total, all images**, zero parse failures.
- Tests: `tests/yiban-leave.spec.ts` grew to 22 cases, adding numeric-entity decoding, image/PDF detection, tolerance for empty attributes and corrupt JSON, dropping entries without a URL, a placeholder for a missing file name, attachments carried on the detail, and "hasUploads is not a reliable signal"; `tests/yiban-leave-view.spec.ts` grew to 29 cases, adding the thumbnail `src` pointing at the attachment URL, the original opening via an external link, no `img` for non-images, all attachments listed, and an explicit note when there are none.
- Note: includes a Host-side parsing change, so DSH needs a restart.

## 1.1.73 (2026-10-27)

- Added tests that pin down whether the in-flight statuses render correctly once an account with broader permissions signs in. Background: in the current account's visible scope, `1 重新提交` (resubmitted), `2 班主任/辅导员通过，系部分管领导待审核`, `3 系部分管领导已审核，学生处待审核`, and `4 学生处已审核，校领导待审核` all have zero rows (the server does not expose them to this role), so they cannot be verified from real data — the rendering path is exercised with constructed data instead.
- Conclusion: all four display correctly; no code change was needed. New `tests/leave-status-middle.spec.ts` with 4 cases covering: records render as rows, badge text shows verbatim (the long 2/3/4 labels are not truncated), badges get distinct tones (1 → pending, 2/3/4 → progress, never the grey `plain` fallback), and the dropdown contains all four options and sends `status=3` when selected.
- Also verified that the `statusKey` back-fill is reliable on the real path: badge colouring depends on "status text → key", which the Host resolves by exact match against the live dictionary. Measured 104 rows with zero misses, and a character-level check of the dictionary labels found no hidden characters (the full-width comma `ff0c` is consistent, no leading/trailing spaces), so long labels containing punctuation like 2/3/4 cannot fail to match.
- Note: tests and version only — no business logic changed; a page refresh is enough.

## 1.1.72 (2026-10-26)

- The leave-approval pager went from "previous/next only" to a full pager: numbered page buttons (current page highlighted), first/last page, **jump to page** (input plus a Go button, Enter also works), page-size selector, and the total count.
- Page numbers collapse automatically: 7 pages or fewer show all; beyond that the first and last pages always show, the current page expands two siblings each side, and gaps become "…". Near either end the window shifts inward so layouts like "1 … 2 3 4 5 … 20" (an empty left side) cannot occur.
- The page-number algorithm is a pure module, `src/client/leave-pager.ts` (`buildPageList` / `clampPageInput`), so its edges are directly testable. `buildPageList` returns `(number | null)[]`, where `null` is the ellipsis slot.
- The jump input keeps a draft value instead of binding the page number directly: typing "12" passes through "1", and jumping on every keystroke would fire a request per digit and reset the field. Now it applies on Enter or Go; out-of-range values (like 999) clamp to the last page, invalid input (letters, decimals, negatives) does not navigate and clears the field, and the draft clears after any successful page change.
- Removed the now-unused `yiban.pageInfo` string ("Page X of Y"), since the numbered buttons and the total count cover it.
- Tests: new `tests/leave-pager.spec.ts` with 9 cases (all pages shown when few, first/last kept when many, no empty gap when the current page is at either end, ascending and unique, invalid input clamped, button-count cap, jump input valid/invalid); `tests/yiban-leave-view.spec.ts` grew to 25 cases, adding page rendering and highlight, clicking a page, ellipsis collapse with many pages, first/last buttons, jump on Enter, jump clamping, and invalid input not navigating.
- Note: client-only, so a page refresh is enough — no DSH restart needed.

## 1.1.71 (2026-10-26)

- The leave-approval time range now defaults to "last 15 days" (`fifteenDays=Y`). The previous release defaulted to all time, so the first screen pulled 525 rows at once — over 300 of them already checked in ("已销假") — pushing the records that actually matter far down the list. With the 15-day window the first screen is 113 rows, which matches day-to-day invigilation and approval work.
- All three places that define the default were changed together, so the UI and the request cannot disagree: the client's `EMPTY_LEAVE_FILTER`, the Host fallback (an empty value becomes `Y`), and the dropdown order ("Last 15 days" first).
- Values are still always sent explicitly: even though omitting `fifteenDays` makes the server filter to the last 15 days, that is implicit behaviour and must not be relied on, so requests always carry a concrete value and the dropdown has no empty option. Switching to "All time" shows the full history at any point.
- Tests: the 31 cases across `tests/yiban-leave.spec.ts` and `tests/yiban-leave-view.spec.ts` were updated for the new default — asserting the default request carries `fifteenDays=Y`, the dropdown defaults to `Y`, its first option is "Last 15 days", and switching to "All time" sends `N`.
- Measured: the default returns 113 rows (earliest 2026-10-24); all time returns 525 (earliest 2026-10-01).
- Note: includes a Host-side fallback change, so DSH needs a restart.

## 1.1.70 (2026-10-26)

- Fixed a "the filter says All but is not actually all" defect. The root cause is two **implicit server-side defaults** that apply when a parameter is omitted:
  - **Omitting `status` does not mean all statuses — it is equivalent to `status=5` (final approval).** Measured: omitting it returns 37 rows, all final-approved; passing `status=5` returns the same 37; explicitly listing all 10 keys returns 524.
  - **Omitting `fifteenDays` does not mean unlimited time — it defaults to the last 15 days.** Measured: omitted returns 20 rows (earliest 2026-10-11), `fifteenDays=N` returns 37 (earliest 2026-09-29).
  - Stacked together, "Status = All" plus "Last 15 days = All" actually executed as "final-approved + last 15 days" — 20 rows. After the fix the same page reaches **524 rows**.
- Defaults adjusted as requested: status "All" now explicitly lists every key in the dictionary; the time filter defaults to `fifteenDays=N` (unlimited) with a "Last 15 days" option to switch back; the first screen stays sorted newest-submitted-first.
- **The status list is no longer hard-coded.** A new Host mode `mode=status` fetches the dictionary live from `getGxqtSampleWfStatus.do?menuobject=GxqtQingJia` (note: POST only, GET returns 405), cached for 10 minutes. Both the status dropdown and the "All" value are driven by that dictionary — when the school adds a status (say "extended") it shows up automatically in the dropdown and in "All" without a code change. The 10-entry constant in the code is demoted to a **fallback**, used only when the endpoint is temporarily unavailable so "All" never degrades to an empty string.
- Related details: `status` accepts comma-separated values (measured: `5,6` returns 355 rows), so "All" is every key joined by commas; an empty value is always expanded server-side by the Host into the full list, and the client never assembles it itself (doing so would hard-code the status list again). The time dropdown no longer has an "All" empty option — only "All time (N)" and "Last 15 days (Y)" — so the time scope is never handed back to the server default.
- Tests: `tests/yiban-leave.spec.ts` grew to 14 cases, adding "All" assembly, "a newly added school status is included automatically", empty-dictionary fallback, and "default filter has fifteenDays=N"; `tests/yiban-leave-view.spec.ts` grew to 17 cases, adding "the default request must carry fifteenDays=N and the dropdown has no empty option", "switching to last-15-days sends Y", "status options come from the upstream dictionary (including a simulated future status 已延期/7)", and "selecting All does not make the client assemble status".
- Also fixed a subtle bug in the test stub: `const options` shadowed the `options` parameter, so the `mode=status` branch threw a TDZ error that was swallowed by the catch and left the dropdown with only "All". Renamed to `statusList`.
- Note: includes Host-side changes (new `mode=status`), so DSH needs a restart.

## 1.1.69 (2026-10-26)

- The leave-approval page now has real functionality: once signed in it lists the leave requests you are allowed to see, with paging, filters, detail view, and approval history. Before this release the page only managed to sign in; the business part was a placeholder.
- **This release is read-only.** Approve/reject, batch approval, the teacher revoke action, attachment upload/delete, and leave check-in are all absent: the Host registers no route for them, so the constraint holds at the code level and the UI cannot trip it by accident. The page header carries a "Read-only" badge.
- The detail view deliberately uses the URL **without `approveFlag`** (`viewGxqtQingJia.do?gxqt_qingjia_id=…`). That page is purely read-only and the server renders only a "Close" button; the `approveFlag=Y` variant adds a "review comment" textarea plus "Approve / Send back" buttons, and the list's "teacher revoke" action points at that same variant (the server only swaps the label by status). Using the read-only URL means even a parsing bug cannot submit a review.
- Three query endpoints: `listjsonGxqtQingJia.do` (list), `viewGxqtQingJia.do` (detail, HTML parsing), and `getGxqtDeptAllForStu.do` (college/major/class cascade). The existing Yiban session cookie is reused, so no second sign-in is needed.
- Filters: student number, name, college, major, class, travel type, approval status, days, and "last 15 days only". Changing a parent clears its children so combinations like "college A + a major from college B" cannot be built; changing a dropdown does not fire a request — pressing Search applies it, with a "filters changed" hint.
- Three pitfalls found by testing, all handled: (1) filter keys must carry the `gxqtQingJia.` prefix or the server ignores them; (2) the status filter takes the **key** (0/5/9) — passing the label "终审通过" returns zero rows; (3) student number and name are **exact match** — the school API itself does not support fuzzy search (its `dynamicCondition` simple mode only sends "field = value"), so the UI says "full value required".
- Expired sessions are detected separately: on timeout the list endpoint still returns HTTP 200 with `{"code":"301","data":"<SSO URL>"}`, while the detail endpoint returns the SSO login page HTML. Both become `session-expired` and reopen the login dialog rather than showing "no data". `code:9999` ("nothing found") is treated as an empty state, not an error.
- The server does not support sorting: `sortField`/`sortOrder` are ignored and the order is fixed to newest-submitted-first, so the UI offers no sort control rather than a dead one.
- Tests: `tests/yiban-leave.spec.ts` with 10 cases (filter prefix and empty-value omission, status/travel values must be keys, row mapping and missing-field fallbacks, detail parsing per form item, structured approval history, HTML entity cleanup); `tests/yiban-leave-view.spec.ts` with 13 cases (list rendering and status tones, empty state, paging, when filters apply, cascade reset, detail dialog, session expiry, no request while signed out, and three read-only assertions: no approve/reject/revoke buttons, never calls `saveapprove`/`batchApprove`, and the page is marked read-only). Verified that switching the detail call to `approveFlag=Y` makes the read-only assertions fail immediately.
- Cleanup: removed the now-unused `yiban.featurePending` string; in `student-work.assert.ts` the "feature not implemented" assertion became "must render the list + must be marked read-only + must contain no approval entry", and the source is stripped of comments before scanning (the comments explain why `approveFlag` is avoided and must not be flagged as a violation).
- Note: this change includes Host-side code (new `src/yiban-leave.ts` and the `/yiban-leave` route), so DSH needs a restart.

## 1.1.68 (2026-10-26)

- The my-classes view drops the "room differs" hint (option D from 1.1.61 is removed entirely): the red badge, the red left bar, and the "rooms differ: 301 / 302" tooltip line are gone, and a cell now shows only the course, teacher, room, and weeks. The reason is that the hint fired far too often on real scheduling data (the same course changing rooms across classes or week ranges is common), and the red marks made a normal timetable look alarming — more noise than signal.
- Related cleanup: `conflictingRoomKeys`, `isRoomConflict`, `roomsOf`, and the "unscheduled room" check are deleted from `my-classes-colors.ts`, which now only exports the color key `courseColorKey`; the `.dcu-my-room-flag` and `.dcu-my-cell[data-room-conflict=true]` styles and the `data-room-conflict` attribute are no longer emitted.
- Coloring is unchanged: the same color still requires the same course **and** the same teacher.
- Tests: `tests/my-classes-colors.spec.ts` goes from 7 cases to 3 — the color-key cases and the "same course, different teacher, different color" case stay, the 4 conflict-detection/badge assertions are removed, and one inverse assertion is added (a course spanning rooms 301/302 must no longer produce `data-dcu-room-flag`, `data-room-conflict`, or the "room differs" text), so the marker cannot be reintroduced by accident.

## 1.1.67 (2026-10-26)

- Faster timetables: all four views (teacher / class / room / my classes) used to re-query the academic system on every entry, and the my-classes view issued "2 + number of classes" sequential requests. The Host now keeps an in-process cache, so reopening is effectively instant.
- Cache policy (as agreed): **5-minute** TTL, memory only with **no disk persistence** (timetables change through rescheduling and room swaps, and a persisted copy could show yesterday's arrangement), LRU capped at 400 entries to bound memory, and **only successful results are cached** (caching failures would let one network hiccup pin an error for five minutes).
- The "Refresh" button now sends `bypass=1`, skipping the cache to fetch fresh data; `bypass` and timestamp parameters are excluded from the cache key, otherwise every refresh would create a new key and defeat the cache.
- Cache keys are "view + parameters" with parameters sorted, so the same conditions in a different order hit the same entry, while different views stay isolated.
- Preload: eight seconds after startup the plugin warms the teacher roster, class list, and room list sequentially in the background, so opening a view hits the cache. It deliberately does **not** preload per-class weekly timetables — which classes a teacher has lives in the browser, the Host cannot know, and preloading each class would hammer the academic API. Preload failures log at debug level only.
- The my-classes view still fetches sequentially rather than concurrently: the academic API is sensitive to concurrency and gets rate-limited, and with the cache the sequential cost is acceptable.
- Tests: new `tests/timetable-cache.spec.ts` with 8 cases covering TTL boundaries, expiry cleanup, LRU eviction, the capacity range, key normalization (order-independent, view-isolated, bypass excluded), hit statistics, clearing, and an end-to-end replay of the route's decision order (second call hits without loading, bypass forces a refetch, different parameters load separately).

## 1.1.66 (2026-10-26)

- Move the Yiban sign-in entry to Settings → Campus account → Yiban account, as its own section right after the campus account. The leave approval system and the academic system have separate credentials, so keeping them in separate sections avoids interference; the section shows status and allows signing in and out.
- The leave approval page now checks the sign-in state on entry: when signed out it opens the login modal immediately, because everything on that page depends on being signed in and showing an empty shell first would only cost an extra click. After the user closes it manually it does not reopen automatically, including on refresh, so it does not behave like a dialog that cannot be dismissed; an explicit sign-out re-arms the automatic prompt.
- The page notes where account management lives, so the entry is easy to find.
- Tests: `tests/yiban-login-view.spec.ts` gains 4 cases covering the automatic modal when signed out, no modal when signed in, no reopening after closing (including a refresh), and the on-page note; `tests/student-work.assert.ts` gains settings-section assertions (the `yiban-account` section exists, renders `YibanAccountSection`, the original `jw-account` is preserved, and ordering follows it). Verified that removing the auto-open logic makes 2 tests fail immediately.

## 1.1.65 (2026-10-26)

- Add a startup safety net around the Yiban login route: if registration fails, it only logs a warning and leaves that endpoint unavailable instead of letting the exception bubble into the host's startup path. The other 15 existing routes are untouched.
- Background: there was one incident where "DSH failed to start and only a reinstall recovered it". The reported error was `desktop welcome: Web authentication failed`, which is the host's own web-authentication stage rather than a plugin load failure, and the same code started normally afterwards — so it was judged unrelated to the plugin. But a startup failure is too costly to leave unguarded, and the crash log was removed by the uninstall, so the stack could not be inspected to confirm. Hence a safety net rather than a conclusion.
- Tests: `tests/route-registration-safety.spec.ts` makes `webServer.register` throw for one route and asserts that `apply()` does not throw, the remaining routes still register, and the failure is logged; it also asserts that a missing `webServer` fails loudly rather than silently succeeding. Verified the test fails immediately if the route reverts to a bare registration.

## 1.1.64 (2026-10-26)

- Student work → "Leave approval" can now sign in to the school's leave approval system (Yiban, yiban.shzvce.cn) and keep the session. The approval features themselves (inbox, submitting requests) are not implemented yet; the page says so explicitly rather than showing an empty list.
- The flow mirrors the school's own `loginsso.js`: fetch the RSA public key → fetch the image captcha → post the encrypted username/password plus the captcha in plain text.
- **The captcha is entered by the user.** Testing confirmed validation happens server-side (posting without a `captcha` field still returns "captcha incorrect"), so commenting out the frontend format check cannot bypass it. There is no auto-recognition; instead the captcha image is shown in the UI. The original is only 75×30, so it is scaled to 260×104 with `pixelated` rendering to stay legible, and a "New image" button refetches within the same session (invalidating the previous code).
- The username and password can be remembered, using the same profile-directory mechanism as the academic-system credentials with 0600 permissions; nothing is uploaded or synced. The session (`JSESSIONID`) is stored in its own file, and an expired session requires signing in again.
- Fix a critical implementation error: **the RSA encryption initially did not match the school's frontend**, so the server could not decrypt the credentials. The school uses chunked raw RSA (`chunkSize = 2 × biHighIndex(modulus)`, which is 127 for a 1024-bit modulus): the plaintext is split into UTF-16 low bytes, zero-padded to a multiple of the chunk size, each chunk is `powMod`-ed and joined with spaces. After adding the chunking, the output is byte-for-byte identical to the browser's `encryptedString`, including a 200-byte string spanning two chunks.
- Also fix an interaction bug: after a failed sign-in the automatic captcha refresh also wiped the server's failure reason (e.g. "captcha incorrect"), leaving the user unable to see why it failed.
- Tests: `tests/yiban-login.assert.ts` covers RSA determinism/length/chunking, a **byte-for-byte comparison against 4 browser ciphertext vectors captured from the real site**, credential parsing and storage, session storage, and corrupt-data tolerance; `tests/yiban-login-view.spec.ts` covers the dialog fetching a captcha on open, refreshing within the same session, required-field validation, submitted fields, showing the failure reason plus auto-refresh, status switching, and the not-yet-implemented notice. Verified that reverting RSA to the unchunked version makes all 4 real vectors mismatch and the tests fail immediately.
- Note: this change includes Host-side code, so DSH must be restarted.

## 1.1.63 (2026-10-25)

- The My class timetables container is taller: the `max-height:min(72vh,760px)` cap is gone, replaced by `height:100%` on the panel plus `flex:1; min-height:0` on the scroll container, so the grid fills the remaining height of the workspace content area and ends exactly 20px above the window bottom (measured in a 900px-tall window: container 824px, bottom gap 20px).
- Where the 20px comes from: the workspace content area `.dcu-ws-body` has a 24px bottom padding shared by every workspace page, so it cannot be changed for this one page. The scroll container therefore carries `margin-bottom:-4px` to cancel the difference, landing at 20px visually; the negative margin is scoped to this page and does not leak into shared styles.
- Assertions added: the panel must use `height:100%`, and the scroll container must use `flex:1` with no `max-height:min(72vh...)` remaining. Verified this case fails when the old rule is restored.

## 1.1.62 (2026-10-25)

- The My class timetables grid now scrolls in both directions. Vertically it used `overflow-y:hidden`, which simply cut off periods 5–10; the scroll container now has a capped height (`min(72vh,760px)`) with `overflow:auto`, so extra content scrolls inside it.
- Freeze the header row and the period column: the class-name row uses `position:sticky; top:0` and the periods 1–10 column uses `position:sticky; left:0`. The top-left corner freezes both axes and sits above everything else (z-index 5) so scrolled content cannot show through the header. Frozen cells keep opaque backgrounds.
- Hold the left mouse button to pan the grid like dragging a sheet of paper, in both directions. Details: movement must exceed 3px before it counts as a drag, so a light click on a cell still works; text selection is suppressed while dragging and the cursor switches to `grabbing`; listeners live on `window` so dragging outside the container still tracks; Esc cancels; presses on the scrollbars are left to the browser.
- Only the My class timetables page changed; the teacher-side class and room timetables are untouched.
- Tests: new `tests/my-classes-scroll.spec.ts` with 7 cases covering the drag threshold, direction (grab-style inverted scrolling), clamping at bounds, the two-way scroll rule, sticky freezing and z-order, a real pointerdown/move/up sequence changing `scrollLeft`/`scrollTop`, and right-click not starting a drag. Verified 2 of them fail when the old styling is restored.

## 1.1.61 (2026-10-25)

- The My class timetables coloring rule is now "same color only when both the course name and the teacher match". Previously only the course name was considered, so the same course taught by a different teacher looked identical. Different teachers now get different colors, still using the same palette rules.
- Add a room-conflict marker (option D): when the same course with the same teacher appears in two or more different rooms, the affected cells get a red "room differs" badge, the left bar turns red, and the hover tooltip lists every room used by that course (for example "rooms differ: 301 / 302"), so the right place is easy to find. It stays out of the way otherwise.
- Conflict detection spans classes: the same course in room 301 for class A and 302 for class B means "two places to be", so it must be flagged. Empty or "room not scheduled" values do not count as a room change, avoiding false positives.
- Tests: `tests/my-classes-colors.spec.ts` has 7 cases covering the color key (same course with different teachers yields different keys, undefined and empty teacher are equivalent), conflict detection (same course and teacher in different rooms only, different teachers are not a conflict, same room is not a conflict, cross-class conflicts are caught, unscheduled rooms are ignored), and the view layer (differing colors, the badge appearing and not appearing, and the tooltip listing all rooms). Verified that 3 of them fail when the code is reverted to course-name-only coloring without the marker.
- Note: while writing the tests it turned out the fixtures only placed classes on Monday while the view defaults to "today", so on any other weekday the table looked empty. The fixtures now derive from `todayWeekday()` instead of assuming the test runs on a Monday.

## 1.1.60 (2026-10-25)

- Fix the "ugly, chunky" buttons on the My class timetables page. The cause: those buttons used the `dcu-ttv-reload` / `dcu-ttv-apply` / `dcu-ttv-notice` classes, but the styles defining them lived only in the teacher timetable component's `VIEW_STYLE`, which this view never included — so the buttons fell back to browser defaults (no rounding, heavy border, wrong padding).
- Extract the base styles shared by the timetable views into a standalone module, `timetable-shared-style.ts` (`TIMETABLE_SHARED_STYLE`): buttons, notice bar, loading state, spacing, and the horizontal scroll container. The rule is now "styles travel with their classes — whoever uses them imports them", instead of depending on another component happening to render that CSS.
- Unified button appearance: 6px radius, 1px neutral border, white background, 12px type at 18px line height, with hover feedback and a dark variant; "Refresh" and "Manage my classes" now match the teacher timetable's buttons.
- Assertions added: `TIMETABLE_SHARED_STYLE` must be imported, all three render branches must inject it, and the shared module must define each class with radius/hover/dark-mode. Verified these fail when the import is removed.

## 1.1.59 (2026-10-25)

- The "My class timetables" UI now matches the teacher timetable grid exactly: the same `--kt-bg` / `--kt-bg-dark` / `--kt-bar` color variables, the same `COURSE_PALETTE`, the same 40px header and type scale, and the same period-divider and empty-cell colors. Previously it defined its own light-only variables (`--my-bg` etc.) with no dark variant, so it looked unrelated to the teacher timetable and text became washed out in dark mode.
- Fix a real defect: the class-picker modal relies on the `dcu-exp-*` styles defined in `EXPORT_STYLE`, but this view never included them, so the dialog lost its overlay and panel styling and looked like loose text floating over the page. All three branches now render both `MY_CLASSES_STYLE` and `EXPORT_STYLE`.
- "Manage my classes" is confirmed to be a modal: it shares the same `MyClassesDialog` (`role="dialog"` + `aria-modal` + full-screen overlay) as the first-run picker, not an inline expansion.
- The date bar was strengthened: today carries a "today" badge, plus a "Back to today" button to jump back after browsing other days.
- Header columns now show the major as a subtitle, making same-named classes easier to tell apart.
- Assertions added: must use `--kt-bg`/`--kt-bg-dark`/`--kt-bar`, must not retain the self-invented variables, must import and render `EXPORT_STYLE`, and must keep the period dividers and scroll container consistent with the teacher timetable. Verified these fail when the old styling is restored.

## 1.1.58 (2026-10-25)

- The "My class timetables" page is now a per-day, multi-class grid rather than a reuse of the class timetable list. The first visit opens a modal to pick the classes you teach; after confirming it shows **today's** timetable directly. Arrows at the top switch the weekday, defaulting to today and marking it "(today)".
- Layout is "period × class": the first column holds periods 1–10, each selected class takes one column, and each cell shows the course, teacher, room and weeks. With many classes the whole grid scrolls horizontally instead of squeezing each column.
- The same course name gets the same color in every class, so it is obvious when several classes share a course in the same period.
- Timetables are fetched one class at a time, sequentially: the academic system only offers a per-`bhId` query with no multi-class merge, and concurrent requests tend to be rate-limited. If some classes fail, the successful columns still render and the failures are listed explicitly rather than silently dropping a column.
- Weekday conversion fixed: JavaScript treats Sunday as 0, which is mapped to 7 here so Sunday is not mistaken for Monday.
- Tests: `tests/my-classes.spec.ts` was rewritten with 7 cases covering weekday conversion and wrap-around, the mandatory first selection, showing today's data after selection, switching days via the arrows with content following, persistence across remounts, the missing-classes notice, and re-selecting from the header. `tests/student-work.assert.ts` now asserts the new view.
- Teacher work → School timetable → Class timetable is entirely unaffected and keeps the original single-class weekly view.

## 1.1.57 (2026-10-25)

- Rename the Student work entry "Class timetable" to "My class timetables". It only shows the classes the teacher selected, which is a different meaning from Teacher work → School timetable → Class timetable (every class in the school), so sharing a name was confusing.
- The two entries use different locale keys: `sidebar.classTimetable` is used only by the Student work menu, while the teacher-side `school.timetable.class` is untouched and still reads "Class timetable".
- Add assertions locking this down: both keys must hold their own correct, distinct labels, so a future rename of one cannot bleed into the other. Verified that mis-editing the teacher-side key makes both the Student work and timetable assertion suites fail.

## 1.1.56 (2026-10-25)

- Student work → Class timetable now has real content: it reuses the existing class timetable component but shows only the classes the teacher actually teaches. The first visit requires picking them (it cannot be skipped); afterwards the list shows only those, and a "Manage my classes" button in the header allows changing the selection at any time.
- The picker lists every class the academic system returns, with college/grade filters and a class-name/major search, plus select-all and per-item checkboxes. The academic API has no "is this mine" field, so the teacher has to select once.
- The selection is stored in the local browser (key `dsh-codex-ui.my-classes.v1`, versioned). It distinguishes "never configured" from "configured but empty": the former triggers the picker, the latter does not — otherwise clearing the selection would block the page on every visit.
- Matching is by `bhId`, not class name, so same-named classes in different grades or colleges stay separate. If the selected classes are not in the current term (term switch, class restructuring), the page states how many are missing instead of showing an empty list.
- Teacher work → School timetable → Class timetable is unaffected: without `scopeToMyClasses` it still lists every class, and a stored selection is not applied there.
- Tests: `tests/my-classes.spec.ts` covers the mandatory first selection, filtering after selection, persistence across remounts, the missing-classes notice, re-selecting from the header, and the teacher-work entry staying unfiltered; four of them fail once the filtering logic is removed. `tests/student-work.assert.ts` is updated accordingly: Class timetable must use the real component with scope enabled, while the other seven remain "under construction".

## 1.1.55 (2026-10-25)

- Add eight entries under Student work in the sidebar: Student profile, Student grades, Leave approval, Enrollment certificate, Dormitory, Class timetable, Key students, Internship & employment. The group was previously an empty placeholder showing "no entries yet".
- Each entry gets its own icon (IdCard / ClipboardList / FileBadge / FileCheck2 / BedDouble / CalendarDays / Star / Briefcase) at stroke width 1.6, so they are distinguishable at a glance.
- This round only builds the entries; the pages themselves are not implemented. Opening one shows a workspace tab that states "this feature is under construction" — no blank page and no fake empty table, since a blank page reads as a loading failure and a fake table reads as "there genuinely is no data".
- The Student work entries deliberately skip the academic-system login guard: these pages do not read academic data, so prompting for credentials first would only block the entry. Login handling will be added inside the specific views once grades and class timetables are implemented.
- "Class timetable" is a separate implementation as requested, independent of Teacher work → School timetable → Class timetable; its content will be filled in when it is wired to the academic system.
- Tests: `tests/student-work.assert.ts` locks the eight entries, their order, labels, distinct icons, matching ids between sidebar and workspace, and the absence of an accidental login guard; `tests/student-work-view.spec.ts` clicks each entry in the real sidebar and asserts the tab opens, shows "under construction", and does not bleed into the others. All three of the latter failed before the change.

## 1.1.54 (2026-10-25)

- Fix single-sheet export from the class and room timetables giving no feedback at all. Those two views have two levels (list / timetable); the export button sits in the "timetable" branch while the result dialog was mounted only in the "list" branch, so it never rendered while exporting — success or failure happened silently. The teacher view has a single branch and was unaffected. The dialog now lives in the same branch as the export button.
- Failures also raise the dialog now, listing the failed items and reasons (for example "Chrome or Edge not found"), instead of only a small line next to the button.
- Cancelling the folder picker shows no dialog and no error, returning to the previous state.
- New view-level test `tests/timetable-export-view.spec.ts`: inside the real components it enters a timetable view, clicks "Export PDF", and asserts the result dialog appears with the destination folder; it also covers the failure dialog and the no-dialog-on-cancel case. All three failed before the fix and pass after it.
- Lesson learned: earlier only the result-dialog component had unit tests, which never checked whether it was mounted on the branch users actually see; the view-level test closes that gap.

## 1.1.53 (2026-10-25)

- Fix clipped text in exported PDFs. The previous version forced a single page with a fixed row height plus `overflow:hidden`, which silently cut off whatever did not fit — invisible in the printout, worse than an extra page. It now lets cells grow naturally and scales the whole sheet down with a `transform`: an injected script measures how much the sheet overflows the usable height and scales it proportionally (0.70× in the worst case measured), keeping it strictly one page without losing a single character. All truncation rules (line-clamp, nowrap, ellipsis) are gone, and line heights were raised so multi-line details no longer touch.
- Batch export gains an "Output" choice: **merge everything into one PDF** (default) or **one PDF per item**. When merged, all timetables go into one PDF with each teacher/class/room on its own page, page numbers "X / Y" in the footer, and a name like `教师课表-全部3份-2026-2027第1学期-20261025.pdf`; when separate, each item gets its own file named after it.
- Measured: the worst case (all 70 cells filled, long course names, three classes) needs about 1000px against the 733px usable height of A4 landscape, so it scales to 0.70× and fits one page with zero clipped cells.
- Tests: `tests/timetable-pdf.assert.ts` adds reverse assertions that no truncation rules exist, row-height constraints, and real PDF page counts for both modes (merged = one 3-page file, separate = three 1-page files); `tests/batch-export.spec.ts` covers the default and toggling of the output mode.

## 1.1.52 (2026-10-25)

- Fix batch export reporting "the timetable content is too large". The export route inherited the preferences endpoint's default **32 KB** body limit, while one timetable's print HTML is already 7–22 KB, so a few dozen inevitably exceeded it (40 sheets measured about 0.27 MB). The route now has its own 16 MB limit, enough for well over a hundred sheets.
- Fix a single sheet being split across two pages. The course cell used `min-height:54px`, so on a full timetable (all 7 days × 10 periods occupied) each row grew with its text and ten rows plus the header overflowed one A4 landscape page. It now uses a fixed `--row:46px` with clipping: course names clamp to two lines and metadata truncates to one, keeping even a full timetable on one page (measured content height 544px against a 794px page).
- Show a dialog after a successful export with the count, the destination folder (with an "Open folder" action), and the file list; on failure it lists the failed items and reasons. Previously only a small line next to the button appeared, easy to miss, leaving users unsure where the files went.
- Tests: `tests/timetable-pdf.assert.ts` gains fixed-row-height constraints and real PDF page-count assertions (single and a full 70-cell sheet must both be one page); `tests/business-rest-auth.assert.ts` gains "the export route must not reject bodies over 32 KB", verified to fail against the previous code; new `tests/export-result.spec.ts` covers the result dialog.
- Note: single and batch export share the same Host route, and both problems were on the Host side, so DSH must be restarted for them to take effect.

## 1.1.51 (2026-10-25)

- Fix batch export ignoring the filter: after choosing a college or building it still exported everything. The export range was computed from the whole selection set; because the dialog starts with everything selected, narrowing the college to one left the other colleges' entries selected, so all of them were exported. It now uses "visible under the current filter ∩ selected", and the count and Start button follow the filter.
- Two regression tests lock this down: filtering by college must only fetch that college's teachers, and filtering by building must only export that building. Both were confirmed to fail against the previous code.
- A 404 from the export service now explains itself: with the plugin mounted as a link, client artifacts refresh immediately, but Host routes load once at DSH startup, so DSH must be restarted. It used to say only "returned 404", which reads like a broken feature.
- Note: single and batch export share the same Host route, so the 404 had one cause (the running DSH started before this build); restarting restores both buttons.

## 1.1.50 (2026-10-25)

- Add two buttons to the teacher, class, and room timetables: "Export PDF" exports the one currently open, and "Batch PDF" opens a dialog to filter and select several.
- Batch filters: teacher by college → teacher (the college comes from the roster's `jgmc` field, grouped client-side with no extra request); class by college → class; room by campus → building (rooms are not divided by college, per the requirement).
- The dialog selects every current match by default, with a master toggle, per-item checkboxes, and a local search box. Changing a parent filter clears its children so combinations like "campus A + a building on campus B" cannot be submitted.
- Above 20 items it asks for confirmation with an estimated duration rather than imposing a hard limit. Export shows "n / N" progress; failed items are listed separately so one failure does not void the batch.
- "Save as" uses the host's native folder picker (`uiWorkspace.pickDirectory`). File names are generated as `kind-subject-term-date.pdf`, and a duplicate name gets `(2)(3)` instead of overwriting.
- PDFs are produced on the Host: the print HTML goes to a temp file and the local Chrome / Edge renders it via `--print-to-pdf` — about 1.1 s per sheet, with Chinese fonts embedded correctly. Playwright is not used, avoiding a ~150 MB Chromium for one feature.
- Exported PDFs keep their colors (`print-color-adjust:exact`) matching the UI. Each sheet is A4 landscape with a header carrying the school name, timetable kind, subject, term, and export time; multi-page output numbers "page X / Y"; an empty timetable is labeled "no classes this academic year".
- When no Chrome or Edge is installed, the plugin says so and falls back to opening the browser print dialog so the user can save as PDF themselves, rather than pretending to succeed.
- Tests: new `tests/timetable-pdf.assert.ts` (print HTML structure, escaping, page numbering, naming, filename sanitizing, directory validation, and a real PDF whose header and duplicate-name suffix are checked) and `tests/batch-export.spec.ts` (default select-all, college filtering, search, over-threshold confirmation, two-level room filtering); `tests/timetable.assert.ts` now requires all three views to expose the export entries and per-item fetch functions.

## 1.1.49 (2026-10-25)

- Fix different courses sharing a background color in the teacher, class, and room timetables. The cause was hashing each course name and taking it modulo an 8-entry palette: with more than eight courses in one timetable, a collision is guaranteed by the pigeonhole principle, regardless of how different the names are. All three timetables render the same `TimetableGrid`, so one fix covers them.
- Colors are now assigned per table. `assignCourseColors` gives each course its hashed preferred index and, if that is taken, probes forward to the next free one, so no two courses in one timetable share a color. Courses are sorted by name before placement, so the same set always yields the same assignment. Keeping the hash as the preference means adding one course only moves the few that collide, instead of reshuffling the whole table.
- The color space no longer caps at eight. The first eight reuse the hand-tuned palette; beyond that, hues are generated along the golden angle (137.5°) with the same saturation and lightness as the base entries. Light background against dark text stays at 12.3–13.5 contrast (WCAG AA asks ≥4.5).
- Tests: new `tests/timetable-colors.spec.ts` asserts the rendered output directly (16 courses → 16 distinct backgrounds, same course same color, empty timetable renders), and `tests/timetable.assert.ts` now locks 9/12/20/40/60 courses to that many distinct colors.
- Fix a long-standing failing test: `tests/timetable-window.spec.ts` expected 5 days × 8 periods while the grid renders 7 × 10. It also depended on hard-coded sample data that no longer exists; it now injects a controlled academic-system response and asserts "12 courses must be 12 colors" instead of merely "more than 3 color variants".
- `tests/vitest-setup.ts` sets `IS_REACT_ACT_ENVIRONMENT`, silencing the act-environment warning every spec printed.

## 1.1.48 (2026-10-25)

- Replace the enumerated peer range with an open lower bound: all eleven `@deepseek-ai/dsh-*` peers are now `>=0.2.1-rc.2` instead of a list of release candidates. Listing each RC meant the plugin was declared incompatible on every new host release until this file was edited again; the open range ends that. `satisfies()` runs with `includePrerelease`, so `>=0.2.1-rc.2` covers `0.2.1-rc.3` and later prereleases as well as plain releases.
- This also raises the floor: `0.2.0-rc.1`, `0.2.0-rc.2`, and `0.2.1-rc.1` are no longer declared supported. The client API surface this plugin compiles against was only verified for rc.2 onward.
- The range has no upper bound, so a future `0.3.0` also satisfies it. Adding `<0.3.0` would require editing the range again at the next minor release, which is the maintenance cost this change removes; the compatibility checker script exists to catch a real break when one arrives.
- `devDependencies` stay pinned at `0.2.1-rc.2`, the version actually installed and compiled against here.

## 1.1.47 (2026-10-25)

- Support DSH `0.2.1-rc.3`: add `0.2.1-rc.3` to the peer range of all eleven client packages. The range stopped at `rc.2`, so after the host upgraded to rc.3 the plugin manager reported an incompatibility warning; the cause was the narrow range, not a broken plugin.
- Before widening, rc.3 was checked for breaking changes to the APIs this plugin relies on: the type definitions of `dsh-client-ui-slots` and `dsh-client-ui-layout` are byte-for-byte identical to rc.2; `ui-sidebar` only adds the `sidebar.panellist.actions` slot and panel pinning, removing or changing no existing slot; the `ui-conversation` input interfaces differ only in comment wording; host icons grow from 280 to 282 with all 30 preferred icons this plugin uses still present; the Host-side skill, tool-guard, system-prompt, and web-route signatures are unchanged.
- `devDependencies` stay pinned at `0.2.1-rc.2`, the version actually installed and compiled against here. Widening the peer range so an rc.3 host accepts the plugin is a separate concern from upgrading the local dev dependencies.

## 1.1.46 (2026-10-23)

- Bundle the college lesson-plan skill `shzgczyjsxy-teaching-plan-zmx` into the plugin: its template (`assets/石河子工程职业技术学院教案模板.docx`), fill script (`scripts/fill_lesson_plan.py`), `references/` docs, and SKILL.md now ship with the package, so no separate skill install is needed.
- The Host registers that skill as a bundled provider (`source: bundled`, resource directory pointing at the plugin's `skills/` folder), so loading it by name yields the full workflow plus the template and script locations.
- Lesson design generation now goes through that skill: the generated prompt names the skill and `fill_lesson_plan.py` at both ends and requires loading the skill before producing the document.
- Add a tool guard: in a session started from Lesson design, running `fill_lesson_plan.py` or writing a lesson-plan .docx is refused until the skill has been loaded successfully, so the model cannot lay the document out itself with python-docx. The guard is scoped to those sessions — an ordinary chat request to write a lesson plan is unaffected.
- The client registers the session with the Host after writing the draft (`POST /api/dsh-codex-ui/lesson-design-session`); the guard uses that to decide its scope. A failed registration only logs and never undoes the draft.
- Fix three pre-existing issues: complete the business route list in `business-rest-auth.assert.ts` (it listed 5 while 14 existed), whitelist the dynamic week-error locale keys in `locales.assert.ts`, and delete five genuinely unreferenced locale keys (`school.timetable.pending`, `teacherSelf`, `noCollege`, `jw.guard.checking`, `jw.guard.loginRequired`).

## 1.1.45 (2026-10-23)

- Add a Lesson design entry under Teacher work in the sidebar. It opens a fifteen-item basics form in the workspace (course name, teacher, classes, majors, date written, teaching weeks, sessions per week, hours per session, location, prerequisite courses, student level, student profile, chapters and topics, academic year, semester), numbered in the original order and grouped into Basics / Schedule / Students / Course content.
- Teaching weeks, sessions per week, and hours per session offer the fixed options the requirement lists (18/16/12 weeks, 2/1 sessions, 4/2/6 hours) plus a custom entry; the date written is today or a picked date shown as YYYY年MM月DD日; the academic year is validated as 2026-2027 with consecutive years; location may be left empty as requested.
- Everything typed is saved on this device immediately and survives a reload. A missing required item blocks generation and moves focus to the first problem.
- Generate lesson design turns the fifteen items into a prompt, opens a new conversation, and writes the draft there, so the built-in teaching-plan skill can produce the document in the school template. It shares the connector example-prompt path for opening a session and writing its draft.
- Lesson design reads only what the teacher types, so it skips the academic-system sign-in prompt that the timetable entry shows first.

## 1.1.44 (2026-10-20)

- Restructure the sidebar's first level into three groups: Teacher work, Student work, and General; the former "Extensions" label becomes "Teacher work".
- Move Experts, Skills, Plugin manager, Connectors, Scheduled tasks, IM Assistant, plus plugin-registered sidebar panels into General.
- Teacher work and Student work are placeholders for now and show "No entries yet" when expanded. The three groups behave as an accordion: only one can be open at a time, opening another collapses the previous one, and re-clicking the open group collapses it entirely. Legacy multi-open state is reduced to the first group on load, and groups added to `SIDEBAR_GROUPS` inherit the rule.
- The compact icon rail keeps the same order and still reaches every entry after the sidebar is expanded.
- Rename the last group heading in the settings navigation from "Records and app" to "Technical support"; the archived sessions and about entries under it are unchanged.
- Remove the archived sessions, scheduled tasks, BTW, Simplify, PUA, and code review quick-install entries from the About page; only the UI, experts, skills, IM, pet, and marketplace entries remain, and Update all no longer reinstalls the six removed plugins.
- Add an account balance card above the avatar in the sidebar footer showing "DeepSeek official account balance: xx.xx", sourced from the host `remote.account.getBalance` and refreshed every 30 seconds. The displayed amount is the **recharged balance plus bonus credit** (same currency); if the bonus data is unavailable or malformed it falls back to the recharged balance alone. The amount is colored by tier: green at ≥10, yellow at ≥3, red below 3, gray when negative; the card has a bordered, frosted-glass background with a solid fallback. It shows "Unavailable" when signed out or when the recharged balance itself cannot be read.

## 1.1.43 (2026-10-19)

- Guard archived and released session references before opening, so clicking an archived conversation no longer blanks the renderer or triggers a reload loop. Archived deep links are cleaned up before they can be retried.
- Forward the official `plugins.tab` and `plugins.add.actions` slots so the plugin market's Discover page and add-plugin actions render in the copied Plugin manager section.
- Render settings navigation icons with standalone mask elements instead of rewriting the host svg, and only decorate buttons with a direct host icon.
- Add icons and shorter labels to the schedule view tabs.
- Remove the injected navigation icon stylesheet when the observer is disposed.

## 1.1.42 (2026-10-18)

- **Support DSH 0.2.1-rc.2**: Adapt to the latest official DeepSeek Harness host, pinning dev dependencies to `0.2.1-rc.2` and Cordis to `4.0.5`.
- **Drop obsolete pre-0.2.0 & alpha hosts**: Align with in-house plugin standards, dropping 0.1.x and alpha versions, focusing on DSH `0.2.0-rc.1`, `0.2.0-rc.2`, `0.2.1-rc.1`, and `0.2.1-rc.2`.
- **Clean legacy compat shims**: Remove 0.1.5 onboarding settings schema fallbacks and `settingsScope` branches.
- **Plugin Manager navigation in sidebar**: Clicking the plugin entry in the sidebar now opens the official Plugin Management section in Settings directly instead of taking over the main workspace.
- **Sidebar SegmentedTabs unification**: Unify both primary (Tasks/Channels/Schedule) and secondary (Runs/Overview) tabs to official `SegmentedTabs` with transparent containers and subtle pill indicators; resolve tablist suppression bugs.
- **About page alignment**: Adopt standard trio actions (GitHub, Feedback, Check Updates) and aligned typography.

[简体中文](CHANGELOG.zh-CN.md)

This changelog records recent releases of DSH Codex UI. Earlier changes remain available in the [Git history](https://github.com/zdreamcn/dsh-shzgc-tool/commits/main).

## 1.1.41 - 2026-10-17

- Support DSH `0.2.1-rc.1` and `0.2.1-rc.2` while retaining all existing supported versions. Development dependencies are pinned to host `0.2.1-rc.2`.
- The sidebar Extensions plugin entry is now Plugin manager and opens the official plugin manager instead of the plugin market.
- The settings entry formerly called Plugin configuration is now Plugin manager. Built-in plugins remains the read-only list.

## 1.1.40 - 2026-10-15

- The Tasks tab shows workspace projects again. Channel conversations stay on the Channels tab.
- Settings keeps a stable section order: Account, General; Models, Agent presets, Built-in plugins, Plugin configuration, Experts, Skills, Pet, Connectors, Scheduled tasks, IM assistant; Archive, About. Unknown sections follow the known items in the same group.

## 1.1.39 - 2026-10-15

- Plugin sidebar panels now appear inside Extensions, after Experts, Skills, Plugins, Connectors, Scheduled tasks, and the IM assistant. They keep each plugin's own order, including on the compact rail. Unknown panels are no longer dropped, and they no longer sit above New task (#44).
- The footer still skips dsh-context's old `context-overview` button. The per-session Context tab is unchanged. The official Plugins panel stays hidden because Extensions already has Plugins. Context Insights from dsh-context 0.64.0 or newer shows up in Extensions.

## 1.1.38 - 2026-10-15

- Support DSH `0.2.1-alpha.3` while retaining all existing supported versions; pin development `@deepseek-ai/dsh*` dependencies to host `0.2.1-alpha.3` and Cordis to `4.0.5-alpha.2`.

## 1.1.37 - 2026-10-13

- Add an Add workspace button to the Projects header, reusing the official directory picker and shortcuts (#42).
- Restore the official sidebar, settings, and automatic titles when Codex UI is disabled; handle repeated toggles and delayed official UI loading without conflicting shared slots (#42).
- Improve automatic session-title generation and recovery, and remove the routine provider-takeover warning.
- Restore standard context-menu text size, use an opaque global-search background, and correct the Connectors settings order.
- Document that Codex UI and `ds-bot` are mutually exclusive full-interface skins (#43).

## 1.1.36 - 2026-10-13

- Restored the "Show Code Workspace" (`developerTools`) setting toggle in General Settings and aligned its Switch control with native specifications (#41).
- Maintained a compact single-line layout for the conversation header when "Show Code Workspace" is disabled (single view without inline tabs).

## 1.1.35 - 2026-10-12

- Support DSH `0.2.1-alpha.2` while retaining all existing supported versions.

## 1.1.34 - 2026-10-10

- Enabling official Automation tasks no longer adds an extra Tasks item above New task (#39).
- Automation tasks, Scheduled tasks, and the IM assistant now sit inside Extensions. Extensions start collapsed, and each item keeps its icon.

## 1.1.33 - 2026-10-08

- Discord and Slack groups in the sidebar now show their brand marks instead of a gray placeholder.

## 1.1.32 - 2026-10-08

- Creating a session from the sidebar returns to the Tasks tab first. This covers a new task, search, and adding a workspace, so Channels and Schedule no longer stay selected.

## 1.1.31 - 2026-10-08

- On macOS, the main sidebar stays below the traffic lights in a normal window, including the brand, search, collapse controls, and the compact rail (#38). Fullscreen, Windows, and the browser are unchanged.

## 1.1.30 - 2026-10-07

- On macOS, the settings Back button and search stay below the traffic lights in a normal window (#37). Fullscreen, Windows, and the browser are unchanged.
- The Model Pro settings page uses the available column width instead of the 864px reading width. Other settings pages stay the same. Model Pro's own cards still have a width limit until that plugin is updated.

## 1.1.29 - 2026-10-06

- Account-launcher settings navigation reports missing sections immediately, supports late launcher registration, and reads Settings shortcut hints when the shortcuts service becomes ready.
- Desktop settings shortcuts open the requested section directly while keeping the official account launcher. Closing Settings restores keyboard focus.
- Installing from GitHub now includes the compiled runtime, so no manual build is required.
- The installed-plugin list shows “Codex UI” and a localized description instead of only the package name. The session-title component shows “Codex session titles”. Titles and descriptions come from `meta.title` and `meta.description` in `locale/zh.json`, `locale/en.json`, and `locale/session-title/`.
- Desktop keeps the official avatar and sign-in control at the bottom of the sidebar. Web still uses the plugin settings button when that account launcher is absent.
- While this plugin is installed, the patch disables official `ui-sidebar` and `ui-settings-general` so Desktop 0.2 does not fail activation on duplicate child slots. Disabling or uninstalling drops those rows with the bundle and restores the official shells. Official `session-title-llm` stays disabled while this plugin is composed, because the host accepts only one title provider. Remove leftover `disabled: true` rows for those ids from the profile `cordis.patch.yml`, then reload.
- Disabling or uninstalling restores the host sidebar column width. The official sidebar is no longer left at 240px, and the plugin removes its width variables and conversation-header style.

## 1.1.28 - 2026-10-05

- Restore the official session-search and add-workspace shortcuts when Codex replaces the workspace sidebar (#35). Preserve command IDs and custom key bindings, reuse the host directory picker, and keep both actions available in the collapsed rail.
- Keep the same 56px icon rail on Desktop and Web when the sidebar collapses, with back/forward session navigation in the Windows caption instead of duplicate sidebar/new-task controls.

## 1.1.27 - 2026-10-05

- Retain glass styling for the wallpaper plugin. The wallpaper plugin enables and configures this effect; it does not activate independently in Codex UI.
- Match the settings navigation width to the expanded main sidebar, including after resizing the sidebar.
- Align the sidebar and conversation header on a shared 34px control band. Use a 28px expand button at the top of the compact rail, retaining its center alignment during collapse transitions and keeping other rail navigation buttons at 36px.
- Fix the missing expand button after collapsing the desktop sidebar (#34). Windows retains a titlebar entry through the host overlay, and macOS uses the host window leading slot. Both work on settings pages while preserving the Web icon rail.
- Supply the required unique ID for the window overlay registration to prevent client activation failure. Add startup and disposal checks using the real host slot registry.

## 1.1.26 - 2026-10-04

- Fix the invisible send arrow when wallpapers or skins make surface color tokens transparent. Preserve the Codex monochrome style: black with a white arrow in light mode, white with a dark arrow in dark mode, with matching hover states.
- Add send-button regression checks for light/dark themes and skin color-token overrides.

## 1.1.25 - 2026-09-30

- Official Desktop no longer fails to start when an old `dsh-client-ui-settings-general` package remains above the profile. The plugin no longer imports that package by name.

## 1.1.24 - 2026-09-30

- About-page installs on official Desktop now use the host's bundled pnpm instead of launching the dsh command inside the app archive.
- Host support includes DSH `0.2.0-rc.2`. The sidebar, layout, and slot contracts match `0.2.0-rc.1`; without this declaration the new Desktop disables the plugin. Development dependencies are pinned to `0.2.0-rc.2`.

## 1.1.23 - 2026-09-29

- Installing or updating other plugins from the About page in official DeepSeek Harness Desktop no longer crashes the desktop host.
- Those installs are written to the current desktop profile. Restart the app once afterward so the new plugin can load.

## 1.1.22 - 2026-09-29

- Host support now starts at DSH `0.1.2-rc.1` and lists every release candidate through `0.2.0-rc.1`: `0.1.2-rc.1`, `0.1.5-rc.1`, `0.1.5-rc.2`, `0.1.5-rc.3`, `0.1.7-rc.1`, `0.1.7-rc.2`, and `0.2.0-rc.1`. This adds the previously missing `0.1.5-rc.3` and matches the other first-party plugins; `0.1.0-rc.8` and `0.1.1-rc.2` are no longer declared.
- Development dependencies are pinned to DSH `0.2.0-rc.1`, so the plugin installs on the newest release candidate instead of being disabled by the host compatibility check.
- Dropped the abandoned `@deepseek-ai/dsh-client-runtime` development dependency. The settings lifecycle spec now mounts the production `SlotRegistry` from the official `@deepseek-ai/dsh-client-ui-renderer/client` bundle, so the package is gone from peers, client inject, and tests alike.

## 1.1.21 - 2026-09-27

- Updating or installing on DSH `0.1.7-rc.2` is no longer rejected by the compatibility check.

## 1.1.20 - 2026-09-27

- Opening Plugin configuration in Settings no longer removes that sidebar item, and the official plugin manager page opens.

## 1.1.19 - 2026-09-27

- Lists supported DSH release candidates explicitly, including `0.1.7-rc.2`.

## 1.1.18 - 2026-09-25

- Aligns development and documentation with the current DSH `0.1.7-rc.2`. Installation requirements are unchanged.

## 1.1.17 - 2026-09-24

- Adds support for DSH `0.1.7-rc.1` and no longer includes `0.1.6-alpha`.
- Settings no longer includes a billing panel. The billing button at the bottom of the sidebar opens the billing plugin's own window.

## 1.1.16 - 2026-09-22

- Follow the host `--dsw-font-family` in the sidebar, settings page, workspace tree, and composer filter instead of a hardcoded Inter stack.

## 1.1.15 - 2026-09-22

- Cap project session lists at 5 items like Codex Desktop. Show more reveals 10 more at a time, and collapsing the folder restores the 5-item window.
- Paint only the hovered session's after-line when the next insert anchor is folded.

## 1.1.14 - 2026-09-19

- Keep official header actions beside the session title and conversation tabs on the right. Long titles stay on one 34px row instead of wrapping the corner slot down.
- Settings isolation leaves official body-level plugin toasts visible and inside the focus trap. Only `body > [role=alert]` skips isolation.

## 1.1.13 - 2026-09-18

- Adapt sessions, settings, and connector prompts to DSH 0.1.6-alpha.2 dual-path hosts. Older hosts stay supported. Peer range now includes alpha.2.
- Settings keeps official Built-in plugins and adds Plugin configuration that forwards the official manager cards.
- Running and completion-unread indicators prefer host SessionStatus. A selected row still shows a user-toggled unread mark.
- Connector example prompts open a workspace once so they do not leave a leftover blank session.
- Pinned drop lines stay between rows and no longer shove the Projects heading down.

## 1.1.12 - 2026-09-17

- Session rows show compact relative time on the right (now, minutes, hours, days, weeks, months, years). Hover or the action menu yields to the archive shortcut; a pending label hides the inline time.
- Truncated session titles scroll on hover or when the menu is open. Reduced motion keeps the ellipsis.
- Relative times refresh every minute. Inline English uses now; hover cards use Just now.

## 1.1.11 - 2026-09-16

- Open the settings page (and usage statistics) through a `document.body` portal so a collapsed 56px rail cannot trap the overlay in a transform containing block.
- Skip the dsh-context `context-overview` footer action by slot id and render the remaining footer actions one by one. Usage statistics stays visible. Footer actions without an id are dropped. The per-session Context tab is unchanged.
- Pin a dragged project into an empty pinned section even when dragleave clears the insertion target.

## 1.1.10 - 2026-09-16

- Cold start registers session titles through a dedicated `@michengai/dsh-codex-ui/session-title` plugin after `sessionTitle` and `llm` are ready, and recycles the provider on unload.
- Type words follow the host settings locale. The theme follows the user message; a language mismatch falls back to the message text.
- Peer range now includes DSH `0.1.6-alpha.1`. Development dependencies are pinned to that host, except `dsh-client-runtime`, which stays on `0.1.1-rc.2`.

## 1.1.9 - 2026-09-16

- Session title type words follow the Chinese or English UI locale.
- Hide Delete conversation when archive delete is unavailable.
- Changing the current session expands its project folder or Recent.
- The workspace tree uses official open and closed folder glyphs, and the running indicator aligns with project titles.
- Moving a session to another project works on DSH 0.1.6. A missing artifact is reported as not found, and leftover generation files get their working directory rewritten.

## 1.1.8 - 2026-09-15

- After the first user message, new chats are titled once as emoji, type, and theme, for example `⚡ 优化｜批次文字显示`. Dates are not written.
- A manual rename is pinned by the host and later messages do not overwrite it.

## 1.1.7 - 2026-09-14

- Restore the billing plugin's native sidebar entry styles by removing Codex UI overrides for its card, icons, text, and expanded/collapsed appearance. Clicking the entry still opens the existing usage statistics settings page.

## 1.1.6 - 2026-09-14

- Fix the Web page freezing on initial load or refresh in a narrow window when the sidebar starts collapsed.

## 1.1.5 - 2026-09-14

- Click a plugin title or full package name on the About page to open its project homepage in a new tab; App Market opens its official website.

## 1.1.4 - 2026-09-14

- Manage companion plugins in Settings → About, with PUA, Code Review, and Codex Pet included in a consistent order.
- Show total npm downloads beside each plugin name using a compact icon and text.

## 1.1.3 - 2026-09-12

- With Pet 0.1.5 or later, keep the pet visible and accessible by mouse and keyboard on settings pages while other background content remains isolated.

## 1.1.2 - 2026-09-11

- Support attachment drafts and global panels in DSH 0.1.5-rc.1 / rc.2, fix prefill and history recall, and support compact-sidebar navigation and returning to existing conversations. Later release candidates still require separate validation.
- Preserve Codex menu styling with native adaptive widths, correct attachment spacing and left-side turn previews, and restore native message bubbles, Session log controls, and translations. Untranslated text on older hosts remains in English.
- Unify connector pages with a neutral palette while preserving warning and error colors, and align usage statistics with the standard 864px settings width.
- Hide archived channel conversations immediately and prevent stale polling responses from restoring them; failed archival keeps the conversation visible and shows an error.

## 1.1.1 - 2026-09-09

- Add Codex Pet below scheduled tasks in About, with version checks and installation/update actions.
- Enlarge the welcome logo to 46px and the headline to 34px.
- Hide descendants of isolated branches beneath transparent Desktop settings, preventing explicit `visibility:visible` rules from showing conversation text through the page. Restore normal visibility when settings close.
- Hide background portals explicitly isolated by settings, including those mounted under body, and restore their original isolation state on exit while preserving onboarding dialogs.

## 1.1.0 - 2026-09-09

- Update product screenshots and remove temporary design previews and QA records; settings exit checks now target an actual DSH host via `test:host`.

- Preserve billing failure feedback after a ready dashboard crashes, until the user retries.

- Embed the original billing component in a same-origin usage statistics frame, preserving its statistics and configuration behavior.
- Rework the new conversation page with centered branding and task suggestions above a separate bottom toolbar and composer, preserving drafts and footer metrics.
- Refine composer corners, shadows, spacing, and controls; unify settings headings and spacing, move the configuration action into General advanced settings, and fill host localization gaps.
- Add companion Desktop material support with an opaque browser fallback; full Desktop material combinations still require acceptance testing.
- Harden the production billing frame with post-handshake loading, immediate resource errors, separate panel and settings close semantics, and layered Escape and cross-frame Tab handling.
- Scope text translation observers to settings and menus and verify mirrored width constants against the host.
- Add draggable width handles to new conversations with shared width preferences and a 640px default; keep guide cards independent of composer resizing.
- Hide the task sidebar scrollbar while preserving scrolling, and fix downward Git menus and first-frame style changes.

## 1.0.0 - 2026-09-08

- Release 1.0.0, bringing project and conversation navigation, plugin entry points, and standalone settings together in a cohesive Codex-style experience.
- Fix flashing when returning to the app or pressing Escape; let menus handle Escape first and preserve the current settings form while filtering navigation.
- Upgrade notes: the standalone settings view requires the bundle patch that disables ui-settings-general. If an existing settings shell is detected, its entry is retained. Replacing client files alone is not a complete upgrade; reload DSH after upgrading. Existing business configuration and conversations require no migration.
- Fix global settings search, onboarding and keyboard focus isolation, Escape handling for hidden dialogs, and configuration-file error feedback; retain the host settings shell when it is already active.
- Replace the settings dialog with a Codex-style standalone view, category search, grouped preferences, and focus restoration when returning to the app.
- Fix duplicate settings-shell registration, settings entry alignment and transitions, search focus, repeated headings, and content spacing.
- Give the plugin marketplace and side cards distinct store and sidebar-layout icons instead of the generic box.
- Preserve host configuration, onboarding, connection recovery, and installed plugin functionality; community plugin internal styling remains outside this change.

## 0.2.113 - 2026-09-08

### Fixed

- Fixed Chinese text wrapping into vertical columns and misaligned menu and footer text while collapsing the sidebar.
- Restored sidebar expand and collapse transitions when used alongside `dsh-better-sidebar`, while preserving right-panel animations.
- Synchronized sidebar width and content fades, removed redundant width updates, and kept rapid toggling and dragging responsive.

## 0.2.112 - 2026-09-08

### Release automation

- Fixed Chromium installation steps in release workflows and added YAML structure and prerequisite validation.
- Installer releases now generate and commit bilingual CHANGELOG entries before extracting release notes; missing either language blocks publication.

### Breaking changes

- Removed the public `crossSiteRequest` export. Consumers must use the host connection’s `requestRejection()` contract. Business GET routes now require authentication, including loopback requests (401 when signed out); missing authentication services return 503. The old REST paths have no compatibility aliases. Requires `@deepseek-ai/dsh-client-connection >=0.1.2-rc.1` and Cordis `>=4.0.2`.

### Fixed

- Added localized 401/403/503 feedback for business requests and an explicit local-cache notice when workspace preferences cannot sync.
- Consolidated empty-chat padding and ignored stale invisible drop markers; conflicting distinct drop positions now emit a deduplicated diagnostic.

- Stopped applying custom-group spacing between projects in an ungrouped project list, keeping the empty-conversation label vertically centered between project rows.
- Centered empty-group text between adjacent group headers, accounting for the external group gap, and unified both empty-state labels at 13px/18px with the same muted color.
- Standardized the Chinese empty-conversation label to "暂无聊天".
- Aligned empty-group text with the group title without changing project or conversation indentation.
- Matched the Codex sidebar reorder marker's 8px hollow ring and 2px rounded stroke, extending the line toward its start and removing the ring-to-line gap.
- Unified group, project, and conversation reorder indicators around the midpoint between visible rows, including scrolling and collapsed content, instead of fixed offsets from wrapper elements.
- Added 4px below each project's conversation list, matching its top gap so the last conversation no longer touches the next project row; the spacing collapses with the list.
- Prevented the group reorder indicator above the first sidebar group from being clipped by the expanded Projects section.

### Changed

- Increased group labels to 14px/600 with 32px rows and 12px spacing; project folders now switch between equally sized open and closed icons according to expansion state.
- Strengthened sidebar groups with persistent disclosure indicators, medium-weight labels, subtle backgrounds, and spacing while preserving existing project and conversation indentation and row widths. Expansion uses the arrow state without resembling a selected conversation; improved group touch targets and keyboard focus styling.
- Moved Codex UI's business REST routes from `/api/michengai/codex-ui/*` to `/api/dsh-codex-ui/*`, aligning their naming with the Skills Manager and IM Connect business endpoints; the old routes are no longer registered. The host baseline now requires `@deepseek-ai/dsh-client-connection >=0.1.2-rc.1` and Cordis `>=4.0.2`.

### Security

- Delegated all five business REST routes to the DSH host's `requestRejection()` checks for trusted hosts, origins, and login cookies. Requests now fail closed when authentication is unavailable without blocking legitimate reverse-proxy origins through a loopback-only check.

### Tests

- Run Chromium layout checks in `pnpm test` and CI without screenshots, including exact tertiary colors and empty-state padding. Added cross-section drag cleanup and pinned-host-package trust-boundary regression coverage with login stubbed as authenticated.

- Added business-route registration and authentication regression coverage for the new and removed paths, 401, 403, unavailable authentication, unchanged request-header forwarding, and an external-origin write authorized by the host boundary.

## 0.2.111 - 2026-09-08

### Fixed

- Updated the channel sidebar to use `/api/dsh-im-connect/channels`, matching IM Connect `0.1.38` after removal of the old management endpoint.

## 0.2.110 - 2026-09-08

### Fixed

- Distinguished standalone DSH Web installation failures from Desktop errors, directing users to stop and restart the current Web host instead of quitting DSH Desktop.
- Added localized recovery guidance for locked plugin files, pnpm store conflicts, and otherwise unrecognized DSH Web installation failures.

### Tests

- Added regression coverage for Web-specific installer errors and their Simplified Chinese and English localization.

## 0.2.108 - 2026-09-07

- Added rename and delete actions to each custom workspace group; the Projects header now keeps only the create-group button. Renaming preserves group membership, ordering, and expansion.
- Aligned custom-group and Ungrouped counts, kept long names from crowding menu buttons, and improved keyboard focus recovery after renaming.
- Prevented IME confirmation from submitting new groups and kept rejected names from interfering with preference synchronization.
- Made case-insensitive name checks independent of system locale while preserving legacy stored group names and memberships.

## 0.2.107 - 2026-09-07

- Displayed the running Codex UI version beside the About title and aligned Channel and Schedule session-group layout with Tasks.
- Restricted dependency update requests to loopback same-origin callers and avoided redundant Desktop reload IPC while preserving independent Web reloads.
- Standardized the package contract on Node.js 22.19.0+ and pnpm 11.22.0.

## 0.2.106 — 2026-09-07

- Added Wallpaper Engine sidebar glass support while keeping settings and search dialogs correctly positioned and clickable.
- Integrated the billing plugin entry into the sidebar, aligning icon size, colors, typography, and spacing with Settings while preserving billing details and the collapsed entry.

## 0.2.105 — 2026-09-06

- Added Simplify directly below BTW on the About page, with version status, install, update, and bulk-update support.

## 0.2.104 — 2026-09-06

- Added input history: press Up/Down in an empty composer to recall previously sent text. Each project keeps its own history.
- Added BTW to the About page, with version information and install/update actions.
- Shortened the archive plugin label to "Archived conversations".

## 0.2.103 — 2026-09-04

### Fixed

- Limited conversation DOM processing to affected message roots during streaming updates, avoiding repeated full-document decoration scans.
- Corrected blank-language fallback, cyclic remote-error handling, workspace-preference response versioning, About-page refresh warnings, and connector marketplace probing compatibility.
- Hardened Suite Installer YAML build-policy normalization across indentation styles and rejected Windows command-expansion characters.
- Preserved existing third-party bundle order during Suite migration, expanded managed members at the prior Suite anchor, and rejected profiles with missing or reversed base/web prerequisites instead of silently rewriting them.

### Tests

- Added behavior coverage for cross-site dependency-route rejection, error redaction, localized refresh failures, connector probing, observer scope, cyclic errors, installer ordering, invalid bundle baselines, and Windows command quoting.

## 0.2.102 — 2026-09-03

### Added

- Added persistent, reorderable workspace groups with a collapsible ungrouped collection, while preserving the flat project list when no custom groups exist.
- Added Codex-style session and project menus, project-wide session archiving, and confirmed cross-project session moves that migrate the session working directory with rollback protection.
- Added Codex-aligned drag previews, exact insertion indicators, group ordering, project-to-group movement, and session movement between projects.
- Added GitHub and Issues actions to the Codex UI settings page.

### Changed

- Removed session pinning and kept project pinning as the single pinning model.
- Published runtime files from `lib` and aligned the client bundle contract with the current DSH module loader.
- Upgraded supported DSH development dependencies to `0.1.2-rc.1`; `dsh-client-runtime` remains on its highest published version, `0.1.1-rc.2`.

### Fixed

- Matched Codex sidebar spacing, typography, controls, hover cards, folder treatments, animations, and drag feedback across pinned, project, recent, channel, schedule, and extension sections.
- Stabilized sidebar resizing at a 240px minimum without persisting width, retained the 50% collapse threshold, and removed the initial resize animation and first-drag rebound.
- Hardened workspace-group hydration and persistence, host compatibility fallbacks, structured user-facing errors, unread state updates, and move rollback failure messaging.
- Completed Simplified Chinese and English coverage for the updated sidebar, menus, confirmations, errors, and settings actions.

## 0.2.101 — 2026-09-01

### Fixed

- Restored the host pending-interaction store as a fallback for workspace, channel, and scheduled-task trees when `SessionSummary.pendingInteraction` is absent, so approvals, questions, and plan reviews remain visible in Web and Desktop sidebars.
- Kept valid `SessionSummary.pendingInteraction` values authoritative while preserving a stable empty-store fallback for older hosts that do not inject the hook.

### Tests

- Added DOM integration coverage for all three trees using the real pending-interaction store path, alongside the existing `SessionSummary` snapshot coverage.

## 0.2.100 — 2026-09-01

### Fixed

- Added pending-interaction indicators to workspace, channel, and scheduled-task trees for questions, approvals, and plan reviews, with the warning state taking precedence over unread and running indicators.
- Aligned all three trees with the official `SessionSummary.pendingInteraction` contract, removed the unused host-store abstraction, and matched the official English status labels.
- Removed the package release-age guard from About-page companion installs and updates so explicitly requested versions can be installed immediately.

### Tests

- Added DOM rendering coverage for pending-interaction states in all three trees using fully typed `SessionListState` and `SessionSummary` snapshots.

## 0.2.99 — 2026-09-01

### Fixed

- Restored full rendering for user question bubbles in the main conversation body so long prompts are not hidden by overflow, max-height, or multi-line clamp rules.
- Kept the official DSH user bubble DOM intact while applying a stable compatibility marker to newly mounted user bubbles.

## 0.2.98 — 2026-09-01

### Fixed

- Kept the segmented conversation-tab slider aligned with the host-selected view by recognizing the tab list itself as a synchronization root, preventing the highlight from remaining on Chat after selecting Trace or Context.

## 0.2.97 — 2026-09-01

### Compatibility

- Adopted the official DSH alpha turn navigator while preserving the legacy navigator on older runtimes, with runtime capability gating and resilient left-side mirroring that no longer depends on private stylesheet names or host DOM nesting.
- Preserved upstream conversation width dragging, adaptive transcript sizing, and turn navigation while retaining the Codex composer treatment.

### Fixed

- Reworked About-page companion installs with live pnpm progress, accurate Profile mount verification, bulk installation of missing or outdated plugins, stale junction cleanup, and correct Desktop versus standalone Web restart guidance.
- Hardened pnpm discovery for GUI environments without trusting unrelated package-manager entry points or leaking the inferred entry into later child processes.
- Added strict progress payload validation and extended slow Desktop bundle reconciliation tolerance.
- Filtered and frame-coalesced navigator DOM observation so streaming responses do not trigger repeated document-wide scans.

## 0.2.96 — 2026-09-01

### Fixed

- Opened About immediately when the IM companion is not installed instead of showing General settings while waiting for a missing section to time out; the installed IM settings route is unchanged.
- Predeclared the nonessential `protobufjs` and `koffi` install scripts as disabled before About-page plugin installs, preventing pnpm's ignored-build placeholder from blocking an otherwise safe install.

## 0.2.95 — 2026-09-01

### Fixed

- Matched the sidebar background to the Host workspace background in both light and dark themes.
- Replaced the clipped white-tile WeCom channel icon with a compact multicolor brand mark that remains legible at sidebar size.

## 0.2.94 — 2026-08-30

### Safety

- Completed symmetric validation of the public Desktop services: if either `desktopProfiles` or `desktopPnpm` is exposed without the other, dependency management now fails safely instead of falling back to an ambient CLI that could mutate another profile.

## 0.2.93 — 2026-08-30

### Compatibility

- Resolved the active DSH Desktop profile through the public `desktopProfiles` service and delegated installs and updates to the public `desktopPnpm` package manager instead of hard-coding the `web` profile.
- Preserved the ordinary Web/CLI profile fallback while recognizing Desktop-provided runtime and companion-package state across restarts.
- Routed new-session actions through Archive Manager's optional `uiWorkspace.startSession()` service, with the standard workspace service retained as the fallback.

### Safety

- Removed the dependency on the launcher-private `desktopPnpmBootstrap` implementation detail.
- Failed safely when a Desktop generation exposes incomplete public services instead of falling back to an ambient CLI that could mutate another profile.
- Reported the running Desktop DSH runtime as installed without fabricating a version or update when the Host exposes no supported runtime path.

## 0.2.92 — 2026-08-28

### Security

- Updated the legacy Suite and its installer manifest to `@michengai/dsh-im-connect@0.1.26`.
- Pinned the workspace dependency graph to the compatible patched `ansi-regex@5.0.1`, resolving CVE-2021-3807 in both the Suite and test dependency paths.

## 0.2.91 — 2026-08-28

### Release process

- Replaced manual npm publication with tag-triggered GitHub Actions npm Trusted Publishing (OIDC).
- Added a full-test and tag/package-version gate before `npm publish`; npm credentials are no longer stored in the repository or Actions secrets.

## 0.2.90 — 2026-08-27

### Changed

- Matched the expandable sidebar to the installed Codex desktop client: 275px default width, 240px minimum, and 520px maximum, capped by available viewport width.
- Mapped the DSH host's narrower persisted drag range to the Codex visual range while preserving the 275px default anchor.

### Fixed

- Replaced the previous coordinate-based collapse gesture with Codex behavior: dragging below 240px collapses the sidebar.
- Prevented the DOM width adapter from reapplying its own mapped output during host drag and rerender cycles.

## 0.2.89 — 2026-08-27

### Added

- Persisted workspace, channel, and scheduled-task folder expansion independently across refreshes with versioned, failure-safe browser storage.
- Added scheduled-task list/overview switching, direct task-settings navigation, and group archive actions.
- Added Node.js 22/24 CI for pushes and pull requests, and made the tag Release workflow run the full test suite before creating a release.

### Fixed

- Stopped classifying ordinary conversations as scheduled tasks from an editable timestamp-shaped title; automation ownership now requires the stable session ID prefix.
- Made group archive continue after individual failures, clean local pin/unread state only for successful items, and leave failures selected for retry.
- Validated scheduled-task settings requests at runtime, guarded browser storage access, and extended lazy Settings navigation to four seconds.
- Restricted the Windows Explorer Host endpoint to exact registered workspace roots, rejecting drive roots, UNC paths, relative paths, children, and unrelated absolute paths.
- Reduced compatibility observer work by filtering unrelated conversation, permission, and Settings DOM mutations before scheduling scans.

### Release process

- Aligned the root package, lightweight installer, private legacy Suite snapshot, member pins, and version-contract assertions; the aggregate Suite remains retired.
- Corrected the installer command and executable name in local-verification help and READMEs, and added a build contract for the client bundle's static runtime modules.
- Tracked and refreshed the current handoff documentation under `docs/00-交接入口/` while leaving historical documentation ignored.
- Hardened the Windows installer against shell metacharacters in `DSH_BIN`.

## 0.2.88 — 2026-08-26

### Changed

- Replaced the lightweight **Settings → Connectors** tool list with the complete `dsh-mcp-connector` marketplace and connection manager whenever that optional external plugin is installed.
- Kept the existing **Connectors** home/sidebar action as the single entry point and suppressed the external plugin's separate launcher in both expanded and compact Codex sidebar layouts.
- Preserved the original current-session MCP tool directory as an automatic fallback when `dsh-mcp-connector` is absent or its Web UI is unavailable.

### Compatibility

- Added a same-origin, source-validated Prompt bridge that creates or reuses a workspace session and places the selected marketplace Prompt into its draft.
- Synchronized the embedded marketplace with the DSH-selected light or dark theme without modifying the externally maintained plugin or making it a required dependency.
- Updated the lightweight installer to pin Codex UI `0.2.88`; the legacy aggregate Suite remains private and unpublished.

Published packages: [`@michengai/dsh-codex-ui@0.2.88`](https://www.npmjs.com/package/@michengai/dsh-codex-ui/v/0.2.88).

## 0.2.87 — 2026-08-26

### Fixed

- Restored Chinese labels for the built-in permission presets in Settings and Chat with an exact-match compatibility adapter that leaves custom presets, prose, icons, and Host menu layout untouched.
- Made **Open in File Explorer** bypass in-app file previews, close its menu immediately, and open Windows Explorer in the foreground and maximized.
- Restyled conversation and workspace rename fields to match the native settings form, including helper copy, accessible labels, and a visible focus state.
- Kept the Codex UI **About** section at the bottom of Settings even when third-party plugins add later sections.

### Compatibility

- Updated the lightweight installer to pin Codex UI `0.2.87`, IM Connect `0.1.24`, and Automation `0.1.15`; the legacy aggregate Suite remains private and unpublished.

Published packages: [`@michengai/dsh-codex-ui@0.2.87`](https://www.npmjs.com/package/@michengai/dsh-codex-ui/v/0.2.87).

## 0.2.86 — 2026-08-25

### Changed

- Reworked **Conversation / Trajectory / Context** into a compact three-part segmented control while preserving the Host-managed tab DOM and behavior.
- Replaced the wide **Session log** capsule with an accessible 28 px download icon that retains its original text for assistive technology.
- Removed the conversation-header divider and placed all controls in a compact 34 px band with symmetric 3 px spacing.

### Compatibility

- Aligned the 28 px mode and utility controls with `DSH-better-sidebar` in both expanded and collapsed layouts without moving the external plugin's persistent buttons.
- Added regression coverage for stable DOM ownership, exact border-box sizing, accessible labels, and header spacing.
- Updated the lightweight installer to pin Codex UI `0.2.86`; the legacy aggregate Suite remains private and is not released.

Published packages: [`@michengai/dsh-codex-ui@0.2.86`](https://www.npmjs.com/package/@michengai/dsh-codex-ui/v/0.2.86).

## 0.2.85 — 2026-08-25

### Changed

- Removed the poorly performing `dsh-find-plugin` integration from **Settings → About → Companion management plugins**, including its status, install, and update entry points.
- Removed the related bilingual copy, README guidance, and regression assertions.

### Release process

- Made `@michengai/dsh-codex-suite-installer` the only supported one-click installation path. The legacy `@michengai/dsh-codex-suite` workspace package is now private and retained only as migration source; it will no longer be packed or released.

Published packages: [`@michengai/dsh-codex-ui@0.2.85`](https://www.npmjs.com/package/@michengai/dsh-codex-ui/v/0.2.85).

## 0.2.84 — 2026-08-25

### Added

- Added `dsh-find-plugin` to **Settings → About → Companion management plugins** as **Plugin Discovery**, with independent status checks, installation, updates, and **Update all** support.

### Documentation

- Clarified that `dshmarket` and `dsh-find-plugin` are optional standalone plugins outside the Suite and can be installed or updated separately from About.

Published packages: [`@michengai/dsh-codex-ui@0.2.84`](https://www.npmjs.com/package/@michengai/dsh-codex-ui/v/0.2.84).

## 0.2.83 — 2026-08-24

### Fixed

- Split the direct-member CLI into a dependency-free installer package so `npx` does not resolve the aggregate Suite's full DSH runtime tree before it can start.
- Kept `@michengai/dsh-codex-suite` as the compatibility package for the old `dsh plugin add` path, while all recommended commands now use `@michengai/dsh-codex-suite-installer`.

Published packages: [`@michengai/dsh-codex-ui@0.2.83`](https://www.npmjs.com/package/@michengai/dsh-codex-ui/v/0.2.83).

## 0.2.82 — 2026-08-24

### Fixed

- Replaced the Suite's recommended aggregate install with an installer that records all six members as direct profile dependencies, allowing **Settings → About** to detect and update each plugin independently.
- Made clean custom Web profiles reuse the same `DSH_HOME` while placing DSH's built-in `dsh-web-app` before the member bundles.
- When About encounters a legacy aggregate Suite, it now promotes all six members before removing the aggregate package instead of retaining only the clicked plugin.

## 0.2.81 — 2026-08-24

### Added

- Added an **Update all** action beside Companion management plugins whenever installed plugins have updates available.
- Kept missing plugins on their existing per-row install path instead of installing them implicitly during a bulk update.

### Reliability and accessibility

- Staged every selected package in one Host request and sent a single Desktop hot-update signal after the complete batch, so updating several plugins now reloads the window only once.
- Preserved individual install and update actions while preventing overlapping requests.
- Added visible loading feedback, keyboard focus treatment, accessible busy/status announcements, bilingual copy, and regression coverage for the batch selection and endpoint contract.

## 0.2.80 — 2026-08-23

### Documentation

- Added bilingual changelogs covering the five most recent UI releases.
- Linked the release history from both README editions and included it in the npm package.

## 0.2.79 — 2026-08-23

### Fixed

- Removed the delayed expanded state that could stretch compact navigation icons across an already-wide sidebar.
- Made expansion reveal the fixed-width wide layout immediately while the host column clips it during motion.
- Made collapse fade the wide layout for 140 ms before switching to the compact rail.
- Anchored the 56 px compact rail to the left so its icons no longer drift while the host column changes width.

### Performance and accessibility

- Kept the workspace tree at its target width during the host transition, avoiding per-frame list reflow or remounting.
- Preserved the reduced-motion path for users who disable interface motion.
- Added regression coverage for both collapse and re-expansion without workspace-tree rerenders.

## 0.2.78 — 2026-08-23

### Changed

- Restored the host sidebar-width transition after the performance hardening in `0.2.77`.
- Added compositor-only reveal motion for expanded and compact shells, search, and workspace sections.
- Kept the large workspace tree mounted while switching sidebar modes.

## 0.2.77 — 2026-08-23

### Added

- Persisted pinned workspaces in the DSH Host profile so they survive Desktop tray reloads and dynamic-port changes.
- Added safe client hydration, legacy local-storage migration, serialized writes, and protection against clearing pins from incomplete startup data.

### Fixed

- Improved workspace and session drag-and-drop reliability and drop-target handling.
- Isolated search state and deferred filtering so typing does not rerender the workspace tree.
- Kept the workspace slot mounted across compact and expanded sidebar modes.

Release commit: [`b96d5a8`](https://github.com/MichengAI/dsh-codex-ui/commit/b96d5a8).
