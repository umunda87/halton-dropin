#!/usr/bin/env node
// Pulls Town of Milton drop-in sports + swimming from the PerfectMind BookMe4 API
// and writes data.json. No browser needed: the page's own XHR endpoint is used.

/* Each city is its own PerfectMind tenant. They differ in host, org id, widget
   and the path segment ("Clients" vs "Reports"), but the API shape is identical,
   so one pull() serves them all. IDs were read off each city's booking widget. */
const CITIES = [
  {
    key: 'milton', name: 'Milton',
    origin: 'https://townofmilton.perfectmind.com', org: '23453', path: 'Clients',
    widget: '15f6af07-39c5-473e-b053-96653f77a406',
    calendars: [
      { key: 'sports', id: '609b9164-19cb-4055-83e7-cb43fa6cbda9', label: 'Drop-in Sports' },
      { key: 'swim',   id: 'ee623f9d-91e7-4cdf-a62a-27b7bf50bad0', label: 'Drop-in Swimming' },
      { key: 'skate',  id: '2fc0bc8c-1356-4570-a4f4-7bb50468f502', label: 'Drop-in Hockey/Skating' },
    ],
  },
  {
    key: 'oakville', name: 'Oakville',
    origin: 'https://townofoakville.perfectmind.com', org: '24974', path: 'Clients',
    widget: 'acf798a6-9321-41b7-aa41-92cbb8c1b485',
    calendars: [
      { key: 'sports', id: 'a329c8f4-5900-6638-d4a8-2831ac747306', label: 'Sports Drop-in' },
      { key: 'sports', id: 'cf064103-e96b-45f2-a48b-dd004801c021', label: 'Youth Drop-in' },
      { key: 'swim',   id: 'be3ea5f4-ef36-101d-d685-729ff55fe6b0', label: 'Recreational Swimming' },
      { key: 'skate',  id: '332fd288-9a60-4b8f-9b7b-373c4e1bed5d', label: 'Recreational Skating and Shinny Hockey' },
      // Seasonal kid drop-ins. Empty most of the year, which is exactly why they
      // are listed here: they fill without warning and would otherwise be missed.
      { key: 'other',  id: 'd77f2e55-b3eb-46e4-b414-c2619441cd5b', label: 'Super Playgrounds' },
      { key: 'other',  id: '2a8f7a83-a657-4d76-a62c-17040a53918b', label: 'Family Day' },
    ],
  },
  {
    key: 'burlington', name: 'Burlington',
    origin: 'https://cityofburlington.perfectmind.com', org: '22818', path: 'Reports',
    widget: 'a5b21c07-15df-4aee-9505-42bd58803cdf',
    calendars: [
      { key: 'sports', id: '0a815e84-ce12-4164-877a-e0e09fb3d39a', label: 'Child, Youth and Family' },
      { key: 'swim',   id: '598fc12b-1445-4708-8de3-4a997690a6a3', label: 'Swimming and Aquatic Fitness' },
      { key: 'skate',  id: '517e0420-1478-458e-8a6f-ad813e278ec0', label: 'Skating and Recreational Hockey' },
    ],
  },
];

// Flat list of every calendar across every city, so a session can point at its
// booking template by index instead of repeating the GUIDs 1,400 times.
const CALENDAR_INDEX = [];
for (const c of CITIES) {
  for (const cal of c.calendars) {
    CALENDAR_INDEX.push({
      city: c.key, origin: c.origin, org: c.org, path: c.path,
      widgetId: c.widget, calendarId: cal.id,
    });
  }
}
const calIndexOf = (cityKey, calendarId) =>
  CALENDAR_INDEX.findIndex(c => c.city === cityKey && c.calendarId === calendarId);

const DAYS_AHEAD = 21;          // how far forward to pull
const MAX_PAGES  = 40;          // pagination safety stop
const UA = 'gta-dropin-schedule/1.0 (static site generator)';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ymd = d => d.toISOString().slice(0, 10);

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}
function absorb(res, jar) {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const line of raw) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
}

async function getToken(city, calendarId, jar) {
  const url = `${city.origin}/${city.org}/${city.path}/BookMe4BookingPages/Classes`
    + `?calendarId=${calendarId}&widgetId=${city.widget}&embed=False`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html' } });
  if (!res.ok) throw new Error(`token page ${res.status} for ${calendarId}`);
  absorb(res, jar);
  const html = await res.text();
  const m = html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)
         || html.match(/value="([^"]+)"[^>]*name="__RequestVerificationToken"/);
  if (!m) throw new Error('no anti-forgery token in page HTML');
  return m[1];
}

function body({ calendarId, widget, token, dateString, after, from, to }) {
  const p = new URLSearchParams();
  p.set('calendarId', calendarId);
  p.set('widgetId', widget);
  p.set('page', '0');
  p.set('dateString', dateString);
  const vals = [
    ['Keyword', '', '', '9'],
    ['Date Range', `${from}T00:00:00.000Z`, `${to}T00:00:00.000Z`, '6'],
    ['Time Range', '', '', '7'],
    ['Age', '0', '1188', '0'],
  ];
  vals.forEach(([name, v1, v2, kind], i) => {
    p.set(`values[${i}][Name]`, name);
    p.set(`values[${i}][Value]`, v1);
    p.set(`values[${i}][Value2]`, v2);
    p.set(`values[${i}][ValueKind]`, kind);
  });
  if (after) p.set('after', after);
  p.set('__RequestVerificationToken', token);
  return p.toString();
}

async function pull(city, cal) {
  const jar = {};
  const token = await getToken(city, cal.id, jar);
  const today = new Date();
  const from = ymd(today);
  const to = ymd(new Date(today.getTime() + DAYS_AHEAD * 864e5));

  const seen = new Map();          // EventId+date -> record
  let cursorDate = from;
  let after = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(`${city.origin}/${city.org}/${city.path}/BookMe4BookingPagesV2/ClassesV2`, {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Referer': `${city.origin}/${city.org}/${city.path}/BookMe4BookingPages/Classes?calendarId=${cal.id}&widgetId=${city.widget}&embed=False`,
        'Origin': city.origin,
        'Cookie': cookieHeader(jar),
      },
      body: body({ calendarId: cal.id, widget: city.widget, token, dateString: cursorDate, after, from, to }),
    });
    if (!res.ok) throw new Error(`${city.key}/${cal.key} page ${page}: HTTP ${res.status}`);
    absorb(res, jar);

    const json = await res.json();
    const list = Array.isArray(json.classes) ? json.classes : [];
    if (!list.length) break;

    let maxDate = null, fresh = 0;
    for (const c of list) {
      const d = String(c.OccurrenceDate || '');
      if (d.length !== 8) continue;
      const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
      if (iso > to) { maxDate = maxDate && maxDate > iso ? maxDate : iso; continue; }
      const k = `${c.EventId}|${iso}`;
      if (!seen.has(k)) {
        fresh++;
        seen.set(k, {
          id: c.CourseIdTrimmed || c.CourseId || '',
          city: city.key,
          cityName: city.name,
          eventId: c.EventId || '',
          calIndex: calIndexOf(city.key, cal.id),
          date: iso,
          name: (c.EventName || '').trim(),
          start: c.FormattedStartTime || '',
          end: c.FormattedEndTime || '',
          time: c.EventTimeDescription || '',
          minutes: c.DurationInMinutes || null,
          location: (c.Location || '').trim(),
          facility: (c.Facility || '').trim(),
          price: (c.PriceRange || '').trim(),
          spots: (c.Spots || '').trim(),
          status: (c.BookButtonText || '').trim(),
          minAge: c.MinAge === null || c.MinAge === undefined ? null : Number(c.MinAge),
          maxAge: c.MaxAge === null || c.MaxAge === undefined ? null : Number(c.MaxAge),
          ages: (c.AgeRestrictions || '').trim(),
          kind: cal.key,
          details: (c.Details || '').replace(/\r\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600),
        });
      }
      if (!maxDate || iso > maxDate) maxDate = iso;
    }

    if (!maxDate || maxDate > to) break;
    if (fresh === 0 && after === maxDate) break;   // no forward progress
    after = maxDate;
    const next = new Date(`${maxDate}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    cursorDate = ymd(next);
    if (cursorDate > to) break;
    await sleep(350);                               // be polite
  }

  return [...seen.values()];
}

/* ---- classification ---------------------------------------------------- */

const SPORTS = [
  [/basketball/i, 'Basketball'], [/volleyball/i, 'Volleyball'], [/badminton/i, 'Badminton'],
  [/pickleball/i, 'Pickleball'], [/table tennis/i, 'Table tennis'], [/soccer/i, 'Soccer'],
  [/floor hockey/i, 'Floor hockey'], [/disc golf/i, 'Disc golf'],
  // Oakville and Burlington use their own wording for these.
  // "Stick 'N Puck", "Stick & Puck" and "Stick and Puck" are all the same thing.
  [/shinny|stick.{0,6}puck|hockey/i, 'Hockey'], [/skat/i, 'Skating'],
  [/open gym|gymnasium|gym time/i, 'Open gym'], [/walking|track/i, 'Indoor walking'],
  [/climb/i, 'Climbing'], [/dodgeball/i, 'Dodgeball'], [/cricket/i, 'Cricket'],
];
function sportOf(r) {
  if (r.kind === 'swim') return 'Swimming';
  for (const [re, name] of SPORTS) if (re.test(r.name)) return name;
  return 'Other';
}
// The API's MinAge/MaxAge are not always complete: "Basketball (12 & under with
// Adult)" reports 6+ with no max. Fall back to the age written into the name.
function ageBounds(r) {
  let min = r.minAge, max = r.maxAge;
  const n = r.name;
  let m;
  if ((m = /\((\d{1,2})\s*&\s*under/i.exec(n))) max = Math.min(max ?? 99, Number(m[1]));
  else if ((m = /\((\d{1,2})\s*-\s*(\d{1,2})\s*years?\)/i.exec(n))) {
    min = Math.max(min ?? 0, Number(m[1])); max = Math.min(max ?? 99, Number(m[2]));
  } else if ((m = /\((\d{1,2})\+\s*years?\)/i.exec(n))) min = Math.max(min ?? 0, Number(m[1]));
  // "Adult Shinny" and friends rarely carry a MinAge. Anchored so that
  // "Basketball (12 & under with Adult)" is not caught by it.
  if (/adult leisure|adult only|^adult\b|\badult (shinny|skate|skating|hockey)\b/i.test(n))
    min = Math.max(min ?? 0, 18);
  return { min: min ?? null, max: max ?? null };
}
// Almost no swim in any of the three cities carries an age restriction (0% Milton,
// 1% Oakville, 46% Burlington), so the age filter alone cannot tell a family swim
// from adult aquafit. These are the adult fitness and therapeutic programs that
// would otherwise slip through untagged.
const ADULT_PROGRAM = /healing waters|water ?walking|aqua ?fit|water ?fit|aqua ?cise|endurance training|stronger together|masters|arthriti/i;
const REAL_SWIM     = /length swim|leisure swim|combo swim|fun swim|family swim|public swim|sensory/i;
function adultProgram(r) {
  // "Length Swim & Healing Waters" is a shared slot: the lanes are still open.
  return ADULT_PROGRAM.test(r.name) && !REAL_SWIM.test(r.name);
}

// Does an 8-13 year old qualify, going by the Town's own age fields plus the name?
function fitsKid(r, lo = 8, hi = 13) {
  const { min, max } = ageBounds(r);
  if (min !== null && min > hi) return false;      // 18+, 14+, youth-and-adult for an 8yo
  if (max !== null && max < lo) return false;      // toddler-only
  return true;
}
function adultPlays(r) {
  return /with adult|\(family\)/i.test(r.name)
      || /active adult participation is required/i.test(r.details);
}
// The Town's own naming is inconsistent (en dash vs hyphen, "Pre-Registration"
// glued on). Normalise the venue prefix and lift the suffixes into their own fields.
function tidy(name, cityKey) {
  let n = name.replace(/[–—]/g, '-');          // en/em dash -> hyphen
  // Milton prefixes its venue codes inconsistently; the other cities do not.
  if (cityKey === 'milton') n = n.replace(/^(MSC|MLC|SCC)\s*-?\s*/, '$1 - ');
  n = n.replace(/\s*-?\s*Holiday Addition\s*/i, ' ');
  n = n.replace(/\s*-?\s*Pre-?\s*registration\s+(only|required|recommended)\s*/i, ' ');
  n = n.replace(/\s*-\s*$/, '');
  return n.replace(/\s{2,}/g, ' ').trim();
}
function regNote(name) {
  if (/pre-?\s*registration\s+only/i.test(name)) return 'Pre-registration only';
  if (/pre-?\s*registration\s+required/i.test(name)) return 'Pre-registration required';
  return '';   // "recommended" is true of nearly everything, so it's in the key instead
}
function genderOnly(r) {
  if (/male only|male-only/i.test(r.name) && !/female/i.test(r.name)) return 'Boys and men only';
  if (/female only|female-only/i.test(r.name)) return 'Girls and women only';
  return '';
}

/* ---- main -------------------------------------------------------------- */

(async () => {
  const all = [];
  const problems = [];
  for (const city of CITIES) {
    for (const cal of city.calendars) {
      try {
        const rows = await pull(city, cal);
        console.error(`${city.key}/${cal.label}: ${rows.length} sessions`);
        all.push(...rows);
      } catch (e) {
        // One city failing must not take the others down with it.
        problems.push(`${city.name} \u2014 ${cal.label}: ${e.message}`);
        console.error(`${city.key}/${cal.label} FAILED: ${e.message}`);
      }
      await sleep(400);
    }
  }
  if (!all.length) {
    console.error('No sessions pulled; leaving existing data.json untouched.');
    process.exit(1);
  }

  const kept = all
    .filter(r => fitsKid(r) && !adultProgram(r))
    // Emit only the fields the page renders: the descriptions are long and unused,
    // and this file is fetched by every visitor.
    .map(r => {
      const b = ageBounds(r);
      // The city never restricted this one. Blank fields and Burlington's 0-110
      // both mean the same thing: nobody is excluded, so nothing was really said.
      const ageOpen = (b.min === null || b.min <= 2) && (b.max === null || b.max >= 99);
      return {
        city: r.city,
        date: r.date,
        ev: r.eventId || '',
        ci: r.calIndex,
        name: tidy(r.name, r.city),
        time: r.time,
        start: r.start,
        location: r.location,
        facility: r.facility,
        price: r.price,
        spots: r.spots,
        kind: r.kind,
        sport: sportOf(r),
        adult: adultPlays(r),
        gender: genderOnly(r),
        note: regNote(r.name),
        holiday: /holiday addition/i.test(r.name),
        ageMin: b.min,
        ageMax: b.max,
        ageOpen,
        ageLabel: ageOpen ? 'Not specified'
                : b.min !== null && b.max !== null ? `${b.min}–${b.max}`
                : b.max !== null ? `${b.max} & under`
                : b.min !== null ? `${b.min}+`
                : 'Not specified',
        // "Full" means the session is booked out; "Closed" means booking has shut
        // (normally because the session has already started). They read differently.
        full: /^full$/i.test(r.spots),
        closed: /^closed$/i.test(r.status) && !/^full$/i.test(r.spots),
        free: /^no fee$/i.test(r.price) || /^free /i.test(r.name),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date)
      || toMin(a.start) - toMin(b.start)
      || a.city.localeCompare(b.city)
      || a.name.localeCompare(b.name));

  const byDate = {};
  for (const r of kept) (byDate[r.date] ||= []).push(r);

  const out = {
    generatedAt: new Date().toISOString(),
    source: 'Municipal PerfectMind booking systems (Milton, Oakville, Burlington)',
    ageBand: '8-13',
    cities: CITIES.map(c => ({ key: c.key, name: c.name })),
    // Booking-link templates: sessions carry only `ci` (an index into this list)
    // and `ev`, which keeps ~165 bytes per session out of the payload.
    calendars: CALENDAR_INDEX.map(c => ({
      city: c.city, base: `${c.origin}/${c.org}/${c.path}/BookMe4LandingPages/Class`,
      calendarId: c.calendarId, widgetId: c.widgetId,
    })),
    counts: {
      pulled: all.length,
      kept: kept.length,
      days: Object.keys(byDate).length,
      byCity: CITIES.reduce((acc, c) => {
        acc[c.key] = kept.filter(r => r.city === c.key).length;
        return acc;
      }, {}),
    },
    problems,
    days: Object.keys(byDate).sort().map(d => ({ date: d, sessions: byDate[d] })),
  };

  const fs = require('fs');
  fs.writeFileSync(`${__dirname}/data.json`, JSON.stringify(out));
  console.error(`wrote data.json: ${kept.length} kid-eligible of ${all.length} across ${out.counts.days} days`);

  writeSite(out);
})();

/* ---- static output for crawlers ---------------------------------------
   The page renders from data.json in the browser, which search engines index
   unreliably. So at build time we also bake the next week of sessions and a
   JSON-LD block straight into index.html, between marker comments. The script
   replaces the baked rows on load; crawlers and no-JS visitors keep them.     */

// Where this site lives. Put a domain in the CNAME file and everything
// downstream follows: canonical, og:url, og:image, the JSON-LD @ids, the town
// nav, sitemap and robots. Note that because we publish through a custom
// Actions workflow, GitHub itself IGNORES the CNAME file; the domain must also
// be set on the repo's Pages settings. The file is this build's config.
const SITE = (() => {
  try {
    const d = require('fs').readFileSync(`${__dirname}/CNAME`, 'utf8').trim();
    if (d) return `https://${d.replace(/^https?:\/\//, '').replace(/\/$/, '')}/`;
  } catch (e) { /* no CNAME: fall back to the GitHub Pages URL */ }
  return 'https://umunda87.github.io/halton-dropin/';
})();

// Rebuild a session's booking URL from the envelope's calendar templates. The
// page does exactly the same thing; keep the two in step.
function bookUrlOf(out, s) {
  const c = out.calendars[s.ci];
  if (!c || !s.ev) return '';
  return `${c.base}?calendarId=${c.calendarId}&widgetId=${c.widgetId}&embed=False`
    + `&classId=${s.ev}&occurrenceDate=${s.date.replace(/-/g, '')}`;
}
const cityNameOf = (out, s) =>
  (out.cities.find(c => c.key === s.city) || {}).name || s.city;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function longDate(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA',
    { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
// "03:45 pm" on 2026-12-28 -> 2026-12-28T15:45:00-05:00
function isoDateTime(date, clock) {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec((clock || '').trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/pm/i.test(m[3])) h += 12;
  const month = Number(date.slice(5, 7));
  const offset = month >= 4 && month <= 10 ? '-04:00' : '-05:00';   // rough EDT/EST
  return `${date}T${String(h).padStart(2, '0')}:${m[2]}:00${offset}`;
}

function bakedRows(out, days = 7, cityKey = null) {
  const parts = [];
  for (const d of out.days.slice(0, days)) {
    const sessions = cityKey ? d.sessions.filter(s => s.city === cityKey) : d.sessions;
    if (!sessions.length) continue;
    parts.push(`<section class="day"><h2 class="dayhead">`
      + `<span class="dow">${esc(longDate(d.date))}</span></h2><ul class="rows">`);
    for (const s of sessions) {
      const bits = [s.adult ? 'adult plays' : '', s.gender, s.note].filter(Boolean).join(' \u00b7 ');
      const state = s.full ? 'Full' : s.closed ? 'Closed' : (s.spots || s.ageLabel);
      const url = bookUrlOf(out, s);
      parts.push(
        `<li><span class="t">${esc(s.time)}</span>`
        + `<span class="n">${esc(s.name)}`
        + `<span class="where">${esc(cityNameOf(out, s))} \u00b7 ${esc(s.location)}`
        + `${s.facility ? ' \u00b7 ' + esc(s.facility) : ''} \u00b7 ${esc(s.ageLabel)}</span>`
        + (bits ? `<span class="note">${esc(bits)}</span>` : '')
        + `</span><span class="tag">${esc(state)}</span>`
        + (url ? `<a class="book" href="${esc(url)}" rel="noopener">Book</a>` : '')
        + `</li>`);
    }
    parts.push('</ul></section>');
  }
  return parts.join('\n');
}

// "$0.00 - $5.71" -> an AggregateOffer; "No fee" -> a free Offer. Anything we
// cannot parse gets no offers at all rather than an invented price.
function offersOf(s) {
  if (s.free || /^no fee$/i.test(s.price || '')) {
    return { '@type': 'Offer', price: '0', priceCurrency: 'CAD',
             availability: 'https://schema.org/InStock' };
  }
  const m = /\$([\d.]+)\s*-\s*\$([\d.]+)/.exec(s.price || '');
  if (!m) return null;
  return { '@type': 'AggregateOffer', lowPrice: m[1], highPrice: m[2], priceCurrency: 'CAD',
           availability: s.full || s.closed ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock' };
}

function schemaBlock(out, cityKey = null) {
  const events = [];
  for (const d of out.days.slice(0, 14)) {
    for (const s of d.sessions) {
      if (cityKey && s.city !== cityKey) continue;
      const start = isoDateTime(d.date, s.start);
      if (!start || events.length >= 150) continue;
      const cityName = cityNameOf(out, s);
      // s.time is "09:00 am - 10:55 am"; the half after the dash is the end.
      const endPart = (s.time || '').split('-')[1];
      const end = endPart ? isoDateTime(d.date, endPart.trim()) : null;
      const offers = offersOf(s);
      events.push({
        '@type': 'SportsEvent',
        name: `${s.name} \u2014 drop-in, ${cityName}`,
        startDate: start,
        ...(end ? { endDate: end } : {}),
        eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
        eventStatus: 'https://schema.org/EventScheduled',
        location: {
          '@type': 'Place',
          name: s.location,
          address: { '@type': 'PostalAddress', addressLocality: cityName, addressRegion: 'ON', addressCountry: 'CA' },
        },
        organizer: { '@type': 'Organization', name: `${cityName} Parks and Recreation` },
        isAccessibleForFree: !!s.free,
        ...(offers ? { offers } : {}),
        url: bookUrlOf(out, s) || SITE,
      });
    }
  }
  // Keep these in step with the visible FAQ in index.html: Google treats a
  // mismatch between marked-up and on-page answers as a reason to drop the rich
  // result, and it is a fair rule — the markup should be what the reader sees.
  const faq = [
    ['What drop-in sports can kids do in Milton, Oakville and Burlington?',
     'All three municipalities run drop-in basketball, volleyball, badminton, table tennis, pickleball and indoor soccer, plus drop-in swimming. Oakville adds skating and climbing; Burlington runs open family gym and youth nights. Sessions are split by age, typically 12 and under with an adult, 13-17, Family, and 18+, so what a child can join depends on their exact age.'],
    ['Do I have to book a drop-in session ahead?',
     'It is recommended everywhere and required for some sessions. Milton and Burlington open booking about seven days ahead; Oakville lets residents book eight days ahead and non-residents seven. Popular slots fill, so booking beats showing up.'],
    ['How much does a drop-in session cost?',
     'It varies by city, age and residency, and many sessions are free. Milton runs up to about $6.53 and its swims about $5.71. Oakville charges about $4.31 plus tax for a child, and under-2s are free. Burlington prices by session. Memberships cover drop-ins instead of paying each visit.'],
    ['Can I drop my child off and leave?',
     'Generally only for 13-17 sessions. Anything labelled 12 and under or Family needs an adult registered and playing. For swims each city sets its own supervision ratios by age and swimming ability, so check the session page.'],
    ['Why do so many drop-in swims have no age listed?',
     'The cities do not publish an age restriction on them. Every drop-in sport in all three carries one, but almost no swim does: none in Milton, about one percent in Oakville, just under half in Burlington. Those are tagged Not specified rather than guessed at.'],
    ['How current is the schedule?',
     'It rebuilds automatically every morning from each city booking system. It is a convenience, not an authority, so confirm on the city site before travelling.'],
  ];
  if (cityKey) {
    const cn = (out.cities.find(c => c.key === cityKey) || {}).name || cityKey;
    const url = `${SITE}${cityKey}/`;
    return '<script type="application/ld+json">'
      + JSON.stringify({ '@context': 'https://schema.org', '@graph': [
          { '@type': 'WebPage', '@id': url + '#page', url,
            name: `${cn} drop-in sports, swim and skate schedule for kids`,
            description: `Every drop-in sport, swim and skate session for kids in ${cn}, Ontario, filtered by age, day and time.`,
            inLanguage: 'en-CA', isPartOf: { '@id': SITE + '#site' },
            about: { '@type': 'City', name: cn,
                     address: { '@type': 'PostalAddress', addressLocality: cn,
                                addressRegion: 'ON', addressCountry: 'CA' } } },
          { '@type': 'ItemList', '@id': url + '#sessions',
            name: `Upcoming ${cn} drop-in sessions for kids`,
            numberOfItems: events.length,
            itemListElement: events.map((e, i) => ({ '@type': 'ListItem', position: i + 1, item: e })) },
        ] }).replace(/</g, '\\u003c')
      + '<\/script>';
  }

  const graph = [
    { '@type': 'WebSite', '@id': SITE + '#site', url: SITE,
      name: 'Halton Drop-In Sports & Swim Schedule for Kids',
      description: "Drop-in sports and swimming in Milton, Oakville and Burlington, filtered by a child's age, with live spot counts and direct booking links.",
      inLanguage: 'en-CA' },
    { '@type': 'FAQPage', '@id': SITE + '#faq',
      mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q,
        acceptedAnswer: { '@type': 'Answer', text: a } })) },
    { '@type': 'ItemList', '@id': SITE + '#sessions',
      name: 'Upcoming Halton drop-in sessions for kids',
      numberOfItems: events.length,
      itemListElement: events.map((e, i) => ({ '@type': 'ListItem', position: i + 1, item: e })) },
  ];
  return '<script type="application/ld+json">'
    + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })
        .replace(/</g, '\\u003c')
    + '<\/script>';
}

function swap(html, tag, body) {
  const re = new RegExp(`<!-- BUILD:${tag} -->[\\s\\S]*?<!-- /BUILD:${tag} -->`);
  if (!re.test(html)) throw new Error(`index.html is missing the BUILD:${tag} markers`);
  return html.replace(re, `<!-- BUILD:${tag} -->\n${body}\n<!-- /BUILD:${tag} -->`);
}

// One page per city, so each can rank for "<city> drop in swimming" instead of
// all three competing through a single URL whose h1 names no city.
function cityPage(html, out, city) {
  const cn = city.name;
  const url = `${SITE}${city.key}/`;
  let h = html;
  const set = (re, to, what) => {
    if (!re.test(h)) throw new Error(`city page: could not set ${what} for ${city.key}`);
    h = h.replace(re, to);
  };
  set(/<title>[^<]*<\/title>/,
      `<title>${cn} Drop-In Sports, Swim &amp; Skate Schedule for Kids</title>`, 'title');
  set(/(<meta name="description" content=")[^"]*(">)/,
      `$1Every drop-in sport, swim and skate session for kids in ${cn}, Ontario. Filter by age, day and time, see live spots, and book in one tap.$2`, 'description');
  set(/(<link rel="canonical" href=")[^"]*(">)/, `$1${url}$2`, 'canonical');
  set(/(<meta property="og:url" content=")[^"]*(">)/, `$1${url}$2`, 'og:url');
  set(/(<meta property="og:title" content=")[^"]*(">)/,
      `$1${cn} Drop-In Schedule for Kids$2`, 'og:title');
  set(/(<meta property="og:description" content=")[^"]*(">)/,
      `$1Drop-in sports, swimming and skating for kids in ${cn}, filtered by age, with live spots and direct booking.$2`, 'og:description');
  set(/(<meta name="twitter:title" content=")[^"]*(">)/,
      `$1${cn} Drop-In Schedule for Kids$2`, 'twitter:title');
  set(/(<meta name="twitter:description" content=")[^"]*(">)/,
      `$1Drop-in sports, swimming and skating for kids in ${cn}, filtered by age.$2`, 'twitter:description');
  set(/(<meta name="geo.placename" content=")[^"]*(">)/, `$1${cn}, Ontario$2`, 'geo.placename');
  set(/<h1>[^<]*<\/h1>/, `<h1>${cn} drop-in schedule</h1>`, 'h1');
  set(/(<p class="sub">)[\s\S]*?(<\/p>)/,
      `$1Kids' sports, swimming and skating in ${cn} &mdash; <b>made simple</b>.$2`, 'sub');
  // The app itself: pin it to this city, and reach the shared data one level up.
  set(/var ONLY_CITY = null;/, `var ONLY_CITY = '${city.key}';`, 'ONLY_CITY');
  set(/fetch\('data\.json'/, "fetch('../data.json'", 'data path');
  h = swap(h, 'SCHEMA', schemaBlock(out, city.key));
  h = swap(h, 'ROWS', bakedRows(out, 7, city.key));
  return h;
}

// The page's absolute URLs are whatever the last build wrote. Discover that
// base from its own canonical and swap every occurrence for the current SITE,
// so moving domains is one edit to CNAME rather than a hunt through the HTML.
function retarget(html) {
  const m = html.match(/<link rel="canonical" href="(https?:\/\/[^"]+\/)"/);
  if (!m) throw new Error('index.html has no canonical link to retarget from');
  const current = m[1];
  if (current === SITE) return html;
  console.error(`retargeting ${current} -> ${SITE}`);
  return html.split(current).join(SITE);
}

function writeSite(out) {
  const fs = require('fs');
  const path = `${__dirname}/index.html`;
  let html = retarget(fs.readFileSync(path, 'utf8'));
  html = swap(html, 'SCHEMA', schemaBlock(out));
  html = swap(html, 'ROWS', bakedRows(out));
  fs.writeFileSync(path, html);

  for (const city of out.cities) {
    const dir = `${__dirname}/${city.key}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${dir}/index.html`, cityPage(html, out, city));
  }

  const today = out.generatedAt.slice(0, 10);
  const url = (loc, pri) =>
    `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${today}</lastmod>\n`
    + `    <changefreq>daily</changefreq>\n    <priority>${pri}</priority>\n  </url>\n`;
  fs.writeFileSync(`${__dirname}/sitemap.xml`,
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + url(SITE, '1.0')
    + out.cities.map(c => url(`${SITE}${c.key}/`, '0.8')).join('')
    + '</urlset>\n');

  fs.writeFileSync(`${__dirname}/robots.txt`,
    `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);

  console.error(`baked index.html, ${out.cities.length} city pages, sitemap.xml and robots.txt`);
}

function toMin(t) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec((t || '').trim());
  if (!m) return 0;
  let h = Number(m[1]) % 12;
  if (/pm/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}
