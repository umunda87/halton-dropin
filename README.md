# Halton kids drop-in schedule

Drop-in sports and swimming across **Milton, Oakville and Burlington**, filtered to
the ages that can actually attend, as one page you can bookmark.

**Live page:** https://umunda87.github.io/halton-dropin/

## Why this exists

Each municipality's booking system shows one long list across every age group, and
the availability only loads after JavaScript runs. Working out which sessions a
10-year-old can join means reading every entry, on three separate sites. This page
does that filtering once, across all three.

## How it stays current

All three cities run the same PerfectMind booking platform, so one scraper serves
them all. They differ only in host, org id, widget id and a path segment
(`Clients` for Milton and Oakville, `Reports` for Burlington); those live in the
`CITIES` array at the top of `scrape.js`.

`scrape.js` calls each tenant's own data endpoint (`BookMe4BookingPagesV2/ClassesV2`)
for every calendar, pulls 21 days ahead, keeps the sessions an 8–13 year old is
eligible for, and writes `data.json`. One city failing does not stop the others; the
failure is recorded in the file's `problems` array. A GitHub Actions cron runs it
every morning, commits the generated files if they changed, and redeploys the page.

### Adding another city

Find the city's PerfectMind tenant (most are `<cityname>.perfectmind.com`, often
prefixed `cityof`/`townof`), open its public BookMe4 widget, click into each drop-in
calendar and read `calendarId` out of the URL. Add an entry to `CITIES`. No other
code should need to change.

The page cannot fetch the booking systems directly. Each host sends
`access-control-allow-origin` naming only itself, so a browser on any other domain is
blocked from reading the response. The scrape therefore has to happen server-side,
which is what the Action is for. The page's **Refresh** button re-fetches `data.json`
from this site — it picks up a newer build, it does not re-scrape the cities.

## Which calendars are pulled, and which are not

Each city splits its programs across many calendars. All 36 were audited on
2026-12-28; the list of every calendar per city comes from:

    POST {origin}/{org}/{path}/BookMe4V2/GetCategoriesDataV2?embed=False
    body: widgetId={widget}

**Pulled (12).** Sports, swimming and skating for each city, plus Oakville's
Youth Drop-in and two seasonal calendars described below.

**Deliberately excluded**, with the reason, so this does not get re-checked
from scratch:

| City | Calendar | Why not |
|---|---|---|
| Milton | Drop-in 55+ | 55+ only |
| Milton | Drop-in Aquafit | 14+, adult aquafit |
| Milton | Drop-in Fitness | 14+, adult fitness classes |
| Milton | Drop-in Equipment Lending | not sessions |
| Milton | 10 × Registered | registered courses, not drop-in |
| Oakville | Fitness Drop-in | 14+ |
| Oakville | Seniors Services | 50+ |
| Oakville | Preschool Drop-in | ages 0–5, below this page's band |
| Oakville | Culture Drop-in | 18+ woodworking and ceramics |
| Oakville | Court Bookings | squash/racquetball court *rentals*, not drop-in play |
| Oakville | Oakville Museum | guided tours, not physical activity |
| Burlington | Drop-in / Adult | 19+ and 55+ |
| Burlington | 11 × other groups | registered programs, empty year-round here |

**Seasonal, and why they are in the config while empty.** Oakville's
Super Playgrounds and Family Day are kid drop-in programs that are empty for
most of the year and fill without warning. They are pulled so that nothing is
silently missed when they do. An empty calendar costs two requests and adds
nothing to `data.json`.

A calendar returning zero is genuinely zero, not a query-shape mismatch: the
registered calendars return the same `{classes: []}` envelope over a 6-month
window as they do over 21 days.

## Pages

One build writes four pages from the same `index.html`:

| URL | What it is |
|---|---|
| `/` | all three towns, city filter shown |
| `/milton/` `/oakville/` `/burlington/` | one town, city filter removed |

A city page is the same app with `var ONLY_CITY` baked in, its own title,
description, canonical, `h1` and JSON-LD, rows baked for that town only, and
`../data.json` as the data path. All four share one `data.json`.

This exists for search: a single URL whose `h1` names no town cannot rank for
"milton drop in swimming". Each town now has a page that does.

`og.png` is the social preview card, built once from `og.svg` and committed,
because the CI runner has no rasterizer. To redo it on a Mac:

    qlmanage -t -s 1200 -o . og.svg && sips -c 630 1200 og.svg.png --out og.png

The SVG canvas is square on purpose: `qlmanage` fits the long edge, so a
1200x630 source renders scaled and clipped.

## Moving to a custom domain

The domain is **sportsdropin.ca**, chosen to be region-neutral so that Peel,
York and Durham can be added to the same site later rather than each getting
their own. City pages stay at the top level (`/milton/`, `/brampton/`) because
the city is what people search; region hubs (`/halton/`, `/peel/`) group them.

The build takes its base URL from the `CNAME` file, falling back to the GitHub
Pages URL when there is none. Everything downstream follows: canonical,
`og:url`, `og:image`, the JSON-LD `@id`s, the town nav, `sitemap.xml` and
`robots.txt`. `retarget()` rewrites whatever base the page was last built with,
so no hand-editing of `index.html` is needed.

To switch, once the domain is registered:

    echo sportsdropin.ca > CNAME && node scrape.js

**GitHub ignores this file.** Because this repo publishes through a custom
Actions workflow rather than from a branch, GitHub Pages does not read `CNAME`;
the domain must also be set on the repository's Pages settings:

    gh api -X PUT repos/umunda87/halton-dropin/pages -f cname=sportsdropin.ca

Set that only after DNS resolves, or the call is rejected.

### DNS records

From GitHub's docs, for an apex domain (`sportsdropin.ca`):

| Type | Name | Value |
|---|---|---|
| A | `@` | `185.199.108.153` |
| A | `@` | `185.199.109.153` |
| A | `@` | `185.199.110.153` |
| A | `@` | `185.199.111.153` |
| AAAA | `@` | `2606:50c0:8000::153` |
| AAAA | `@` | `2606:50c0:8001::153` |
| AAAA | `@` | `2606:50c0:8002::153` |
| AAAA | `@` | `2606:50c0:8003::153` |
| CNAME | `www` | `umunda87.github.io` |

GitHub recommends apex plus `www` and redirects one to the other automatically.
The `www` CNAME points at `umunda87.github.io` with no repository name. Keep the
A records alongside the AAAA records. Avoid wildcard records. DNS can take up to
24 hours, and "Enforce HTTPS" may not be selectable for the first 24 hours.

### Order of operations

1. Register the domain.
2. Add the DNS records above.
3. Wait for `dig sportsdropin.ca +short` to return the GitHub IPs.
4. Set the Pages cname (command above).
5. Write `CNAME`, rebuild, commit, push.
6. Turn on Enforce HTTPS once GitHub offers it.

Note that `umunda87.github.io/milton-dropin-schedule/` does **not** redirect
after the rename: GitHub Pages returns 404 for a renamed project's old path.
Expect the same if this moves again.

## Known limitation: uneven age data

The split is by activity, not by city. **Every drop-in sport in all three cities
carries a real age restriction (100%), and almost no swim does** — 0% in Milton, 1%
in Oakville, 46% in Burlington. Overall only 485 of 1,230 sessions (39%) have a bound
that actually excludes anyone.

`fitsKid()` is therefore deliberately permissive: a session is kept unless its
published bounds prove an 8–13 year old cannot attend. A session with no bounds is
kept, and on the page it passes every age filter. So picking "age 10" returns the
sessions genuinely checked against age 10 *plus* every unbounded session — which is
most of the swims.

Those appear as "All ages". That is an inference from the program type (a municipal
leisure or combo swim really is all-ages, subject to supervision ratios), not a
published fact. Burlington muddies this further by reporting `0-110` instead of
leaving the fields empty, which is the same thing said differently.

Because the age fields alone cannot distinguish a family swim from adult aquafit,
`adultProgram()` excludes the adult fitness and therapeutic programs by name
(aquafit, water walking, Healing Waters, masters). Sessions that name both, such as
"Length Swim & Healing Waters", are kept: the lanes are still open to everyone.

## Age handling

The API's `MinAge` / `MaxAge` are incomplete: `Basketball (12 & under with Adult)`
reports `6+` with no upper bound. `ageBounds()` in `scrape.js` therefore also parses
the age written into the session name, so a 13-year-old is correctly excluded from
"12 & under" sessions and a 12-year-old from "Youth & Adult" ones (which the API
confirms are 13+).

## Running it locally

```bash
node scrape.js && python3 -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` as a `file://` URL will not
work, because `fetch` of `data.json` needs an HTTP origin.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page. No build step, no dependencies. |
| `data.json` | Generated. Do not hand-edit; the Action overwrites it. |
| `scrape.js` | The scraper. Node 20+, no npm dependencies. |
| `.github/workflows/refresh.yml` | Daily cron, commit, and Pages deploy. |

## Caveats

- Spot counts are only published by the Town a few days out, so later dates show
  times but no availability.
- Every "12 & under" and "Family" session needs an adult to register and actively
  play; unregistered parents wait outside the gym.
- If the Town changes its booking platform or the endpoint's parameters, the scrape
  fails and the Action exits non-zero rather than publishing an empty schedule. The
  last good `data.json` stays live.

Schedule data belongs to the Town of Milton. Always confirm on the Town's own
booking pages before heading out.
