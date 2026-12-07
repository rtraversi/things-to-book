// Reports (#/reports): flights, United status, hotels, rental cars, cruises and trips, per year.
// Everything is worked out here from the trips the app already loads (GET /api/trips), plus
// GET /api/reports/extras for the people, United accruals per flight (from forwarded receipts)
// and status targets. Costs and PQP count in the year the travel happens (a booking's cost goes
// to the year of its first flight). Only booked entries count.

export function makeReports({ api, esc, shell, state, viewSwitch, loadTrips, app }) {
  let year = String(new Date().getFullYear());
  let extras = null;

  // ---------- helpers ----------
  const todayIso = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
  const num = (n) => Math.round(n).toLocaleString('en-US');
  const fmtMoney = (n, currency = 'USD') => {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
    } catch {
      return `${num(n)} ${currency}`;
    }
  };
  const CURRENCY_MARKS = [
    ['JPY', /[¥￥円]|\bJPY\b|\byen\b/i],
    ['MXN', /\bMXN\b|\bMX\$|\bpesos?\b/i],
    ['CAD', /\bCAD\b|\bC\$/i],
    ['AUD', /\bAUD\b|\bA\$/i],
    ['EUR', /€|\bEUR\b/i],
    ['GBP', /£|\bGBP\b/i],
    ['USD', /\$|\bUSD\b/i],
  ];
  /** "$612.40" / "35,000 miles + $5.60" / "60,000 points" / "¥30,240" -> { cash, currency, points }. */
  function parsePrice(text, paidWith) {
    const s = String(text ?? '').trim();
    if (!s) return null;
    let points = null;
    let rest = s;
    const pts = s.match(/(\d[\d,.]*)\s*(k\b)?\s*(miles?|points?|pts|avios)\b/i);
    if (pts) {
      points = Math.round(parseFloat(pts[1].replace(/,/g, '')) * (pts[2] ? 1000 : 1));
      rest = s.replace(pts[0], '');
    }
    const m = rest.match(/\d[\d,]*(\.\d+)?/);
    let cash = m ? parseFloat(m[0].replace(/,/g, '')) : null;
    if (paidWith === 'points' && points === null && cash !== null && !/[$¥€£]|USD|JPY|MXN|EUR|GBP/i.test(rest)) {
      points = Math.round(cash); // "60,000" on a points stay
      cash = null;
    }
    const currency = (CURRENCY_MARKS.find(([, re]) => re.test(rest)) || ['USD'])[0];
    return { cash, currency, points };
  }
  /** Adds money into a { USD: n, JPY: n } bag. */
  const addMoney = (bag, p) => {
    if (p?.cash) bag[p.currency] = (bag[p.currency] || 0) + p.cash;
  };
  const moneyText = (bag) => {
    const parts = Object.entries(bag)
      .sort(([a], [b]) => (a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b)))
      .map(([c, n]) => fmtMoney(n, c));
    return parts.length ? parts.join(' + ') : '—';
  };
  const usd = (bag) => bag.USD || 0;
  const tally = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
  const parseJson = (s) => {
    try {
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  };
  const code3 = (v) => {
    const s = String(v ?? '').trim().toUpperCase();
    return /^[A-Z]{3}$/.test(s) ? s : null;
  };
  const inYear = (date) => !!date && (year === 'all' || date.startsWith(year));

  // ---------- gather ----------
  function gather() {
    const users = extras.users;
    const everyone = users.map((u) => u.id);
    const accrualsByEntry = new Map();
    for (const a of extras.accruals) {
      if (!accrualsByEntry.has(a.entry_id)) accrualsByEntry.set(a.entry_id, []);
      accrualsByEntry.get(a.entry_id).push(a);
    }
    const today = todayIso();
    const legs = [];
    const bookings = []; // { trip, b, legs }
    const hotels = [];
    const cars = [];
    const sailings = [];
    for (const trip of state.trips) {
      for (const item of trip.items) {
        const booked = item.entries.filter((e) => e.status === 'booked' && e.start_date);
        if (item.type === 'airfare') {
          const groups = new Map();
          for (const e of booked) {
            const info = parseJson(e.info)?.flight;
            const fn = String(e.flight_number || '').toUpperCase().replace(/\s+/g, '');
            const m = fn.match(/^([A-Z][A-Z0-9]|[0-9][A-Z])?(\d{1,4})$/);
            const code = m?.[1] || null;
            const pnr = (e.pnr || '').trim().toUpperCase();
            const b = pnr ? item.bookings.find((x) => x.pnr === pnr) : null;
            const leg = {
              trip,
              e,
              date: e.start_date,
              time: e.depart_time || info?.depart_time || '',
              carrierKey: code || (e.provider || '').trim() || 'Unknown',
              carrierName: (e.provider || '').trim(),
              isUnited: code === 'UA' || /^united/i.test(e.provider || ''),
              from: info?.from || code3(e.from_place) || (e.from_place || '').trim(),
              to: info?.to || code3(e.to_place) || (e.to_place || '').trim(),
              booking: b,
              who: b?.who?.length ? b.who : everyone,
              flown: e.start_date < today,
              accruals: accrualsByEntry.get(e.id) || [],
            };
            legs.push(leg);
            const gk = pnr || `item-${item.id}`;
            if (!groups.has(gk)) groups.set(gk, []);
            groups.get(gk).push(leg);
          }
          for (const [gk, g] of groups) {
            g.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
            // A connection: the next flight leaves from where this one lands within a day.
            g.forEach((leg, i) => {
              const next = g[i + 1];
              leg.connection = !!next && next.from && next.from === leg.to && days(leg.date, next.date) <= 1;
            });
            const b = g[0].booking;
            if (b) bookings.push({ trip, b, legs: g, year: g[0].date.slice(0, 4), date: g[0].date });
            else if (!gk.startsWith('item-')) bookings.push({ trip, b: null, legs: g, year: g[0].date.slice(0, 4), date: g[0].date });
          }
        } else if (item.type === 'hotel') {
          for (const e of booked) hotels.push({ trip, e, nights: e.end_date ? Math.max(days(e.start_date, e.end_date), 0) : null, price: parsePrice(e.price, e.paid_with) });
        } else if (item.type === 'rental_car') {
          for (const e of booked) cars.push({ trip, e, days: e.end_date ? Math.max(days(e.start_date, e.end_date), 1) : null, price: parsePrice(e.price) });
        } else if (item.type === 'cruise') {
          for (const e of booked) sailings.push({ trip, e, nights: e.end_date ? Math.max(days(e.start_date, e.end_date), 0) : null, price: parsePrice(e.price) });
        }
      }
    }
    // "7" + airline "United" is the same carrier as "UA7": fold names into codes seen elsewhere.
    const KNOWN = { united: 'UA', 'united airlines': 'UA', american: 'AA', 'american airlines': 'AA', delta: 'DL', 'delta air lines': 'DL', aeromexico: 'AM', 'aeroméxico': 'AM', 'japan airlines': 'JL', jal: 'JL', ana: 'NH', 'all nippon airways': 'NH', 'air canada': 'AC', lufthansa: 'LH', 'british airways': 'BA', 'air france': 'AF', klm: 'KL', southwest: 'WN', alaska: 'AS', jetblue: 'B6', volaris: 'Y4', 'viva aerobus': 'VB', copa: 'CM', 'copa airlines': 'CM' };
    const nameToCode = new Map();
    for (const l of legs) if (/^[A-Z0-9]{2}$/.test(l.carrierKey) && l.carrierName) nameToCode.set(l.carrierName.toLowerCase(), l.carrierKey);
    for (const l of legs) {
      if (/^[A-Z0-9]{2}$/.test(l.carrierKey)) continue;
      const n = l.carrierName.toLowerCase();
      const code = nameToCode.get(n) || KNOWN[n];
      if (code) {
        l.carrierKey = code;
        if (code === 'UA') l.isUnited = true;
      }
    }
    return { users, legs, bookings, hotels, cars, sailings, today };
  }

  /** The hotel's "Near / location" (what you typed: "Sapporo"), else a guess from its Google address. */
  function cityOf(e) {
    const near = (e.to_place || '').trim();
    if (near) return near;
    const parts = String(e.address || '').split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      parts.pop(); // country
      for (let i = parts.length - 1; i >= 0; i--) {
        const raw = parts[i];
        const p = raw.split(/\s+/).filter((w) => w && !/\d/.test(w) && w !== '〒').join(' '); // drop postcodes
        if (!p || /^[A-Z]{2,3}$/.test(p) || /^[A-Za-z]{2,5}\.$/.test(p)) continue; // state codes "NC", "Qro."
        if (i === 0 && parts.length > 1) break; // the street line
        // "Hokkaido 060-0808" after "Sapporo": a region with its postcode; the city is the part before,
        // unless that is a ward ("Shinjuku City, Tokyo 163-1055" stays Tokyo).
        const prev = parts[i - 1];
        const regionWithPostcode = /^[^\d]+\s[\d〒]/.test(raw);
        if (regionWithPostcode && i >= 2 && prev && !/\d/.test(prev) && !/(City|Ward|District|-ku)$/i.test(prev)) return prev;
        return p;
      }
    }
    return (e.to_place || '').trim() || 'Unknown';
  }

  // ---------- small views ----------
  const tile = (label, value, sub = '') =>
    `<div class="rp-tile"><div class="rp-tile-label">${esc(label)}</div><div class="rp-tile-value">${value}</div>${sub ? `<div class="rp-tile-sub">${sub}</div>` : ''}</div>`;

  /** Ranked bars, one hue; the value is written beside each bar. rows: [label, n, valueText?, title?] */
  function bars(title, rows, { limit = 8, empty = 'Nothing yet.' } = {}) {
    if (!rows.length) return `<div class="rp-block"><h4>${esc(title)}</h4><p class="muted">${esc(empty)}</p></div>`;
    rows.sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    const shown = rows.slice(0, limit);
    const rest = rows.slice(limit);
    if (rest.length) shown.push([`${rest.length} more`, rest.reduce((s, r) => s + r[1], 0), null, rest.map((r) => r[0]).join(', ')]);
    const max = Math.max(...shown.map((r) => r[1]), 1);
    return `<div class="rp-block"><h4>${esc(title)}</h4><ul class="rp-bars">${shown
      .map(
        ([label, n, text, tip]) => `
        <li title="${esc(tip || `${label}: ${text ?? num(n)}`)}">
          <span class="rp-bar-label">${esc(label)}</span>
          <span class="rp-bar-track"><span class="rp-bar" style="width:${Math.max((n / max) * 100, 2)}%"></span></span>
          <span class="rp-bar-value">${esc(text ?? num(n))}</span>
        </li>`,
      )
      .join('')}</ul></div>`;
  }
  const mapRows = (map, fmt) => [...map].map(([k, n]) => [k, n, fmt ? fmt(n) : null]);
  const gaps = (list) => {
    const items = list.filter(Boolean);
    return items.length ? `<ul class="rp-gaps">${items.map((t) => `<li>${t}</li>`).join('')}</ul>` : '';
  };
  const section = (icon, title, body) => `<section class="card rp-section"><h3><span aria-hidden="true">${icon}</span> ${esc(title)}</h3>${body}</section>`;

  // ---------- sections ----------
  function flightsSection(d) {
    const legs = d.legs.filter((l) => inYear(l.date));
    const flown = legs.filter((l) => l.flown).length;
    const perPerson = d.users.map((u) => [u.name, legs.filter((l) => l.who.includes(u.id)).length]);
    const books = d.bookings.filter((bk) => inYear(bk.date));
    const cash = {};
    let points = 0;
    let priced = 0;
    let pricedLegs = 0;
    for (const bk of books) {
      const p = parsePrice(bk.b?.price_paid, bk.b?.paid_with);
      if (!p) continue;
      priced++;
      if (bk.b.paid_with === 'points') points += p.points || 0;
      else pricedLegs += bk.legs.length;
      addMoney(cash, p);
    }
    const unpriced = books.length - priced;
    const noPnr = legs.filter((l) => !(l.e.pnr || '').trim()).length;

    const carriers = new Map();
    const carrierNames = new Map();
    for (const l of legs) {
      tally(carriers, l.carrierKey);
      if (l.carrierName && !carrierNames.has(l.carrierKey)) carrierNames.set(l.carrierKey, l.carrierName);
    }
    const carrierRows = [...carriers].map(([k, n]) => [carrierNames.get(k) ? `${carrierNames.get(k)}${k.length === 2 ? ` (${k})` : ''}` : k, n]);
    const dests = new Map();
    for (const l of legs) if (!l.connection && l.to) tally(dests, l.to);
    const cabins = new Map();
    const CABIN = { economy: 'Economy', premium_economy: 'Premium Economy', front: 'First / Business' };
    for (const l of legs) {
      const c = l.booking?.cabin;
      tally(cabins, c ? (l.booking.plus_points ? `${CABIN[c]} (upgraded)` : CABIN[c]) : 'Not set');
    }
    const avg = pricedLegs && usd(cash) ? fmtMoney(usd(cash) / pricedLegs) : '—';
    return section(
      '✈',
      'Flights',
      `<div class="rp-tiles">
        ${tile('Flights', num(legs.length), `${num(flown)} flown · ${num(legs.length - flown)} booked ahead`)}
        ${perPerson.map(([n, c]) => tile(n, num(c), 'flights')).join('')}
        ${tile('Cash spent', esc(moneyText(cash)), `${priced} of ${books.length} bookings priced`)}
        ${tile('Average per flight', avg, 'cash bookings, USD')}
        ${points ? tile('Miles spent', num(points), 'award bookings') : ''}
      </div>
      <div class="rp-grid">
        ${bars('By airline', carrierRows)}
        ${bars('Top destinations', mapRows(dests), { empty: 'No flights.' })}
        ${bars('Cabin', mapRows(cabins))}
      </div>
      ${gaps([
        unpriced ? `${unpriced} booking${unpriced === 1 ? ' has' : 's have'} no price paid yet (forward the receipt, or add it on the booking).` : '',
        noPnr ? `${noPnr} flight${noPnr === 1 ? ' has' : 's have'} no confirmation #, so ${noPnr === 1 ? 'its' : 'their'} cost can't be counted.` : '',
      ])}
      <p class="rp-note">Destinations leave out connections. Costs count in the year of each booking's first flight.</p>`,
    );
  }

  function statusSection(d) {
    if (year === 'all') return section('🏅', 'United status', '<p class="muted">Pick a year to see PQP and PQF toward status.</p>');
    const legs = d.legs.filter((l) => inYear(l.date) && (l.isUnited || l.accruals.length));
    const cards = d.users.map((u) => {
      const t = { flownPqp: 0, aheadPqp: 0, flownPqf: 0, aheadPqf: 0, miles: 0, missing: 0 };
      for (const l of legs) {
        const a = l.accruals.find((x) => x.user_id === u.id);
        if (!a && !l.who.includes(u.id)) continue;
        const pqp = a ? a.pqp : 0;
        const pqf = a ? a.pqf : l.isUnited ? 1 : 0;
        if (!a) t.missing++;
        if (l.flown) {
          t.flownPqp += pqp;
          t.flownPqf += pqf;
        } else {
          t.aheadPqp += pqp;
          t.aheadPqf += pqf;
        }
        t.miles += a?.miles || 0;
      }
      const target = extras.targets.find((x) => x.user_id === u.id);
      const meter = (label, flown, ahead, goal) => {
        const total = flown + ahead;
        const scale = Math.max(goal || 0, total, 1);
        const left = goal ? Math.max(goal - total, 0) : null;
        return `<div class="rp-meter">
          <div class="rp-meter-head"><span>${label}</span><span><strong>${num(total)}</strong>${goal ? ` of ${num(goal)}` : ''}</span></div>
          <div class="rp-meter-track" title="${esc(`${label}: ${num(flown)} flown, ${num(ahead)} booked ahead${goal ? `, target ${num(goal)}` : ''}`)}">
            <span class="rp-meter-flown" style="width:${(flown / scale) * 100}%"></span><span class="rp-meter-ahead" style="width:${(ahead / scale) * 100}%"></span>
          </div>
          <div class="rp-meter-sub">${num(flown)} flown · ${num(ahead)} booked ahead${left !== null ? (left ? ` · <strong>${num(left)} to go</strong>` : ' · <strong>reached ✓</strong>') : ''}</div>
        </div>`;
      };
      const paths = [];
      if (target?.pqf || target?.pqp) paths.push(`${target.pqf ? `${num(target.pqf)} PQF` : ''}${target.pqf && target.pqp ? ' + ' : ''}${target.pqp ? `${num(target.pqp)} PQP` : ''}`);
      if (target?.pqp_only) paths.push(`${num(target.pqp_only)} PQP alone`);
      return `<div class="rp-person" data-user="${u.id}">
        <div class="rp-person-head">
          <h4>${esc(u.name)}</h4>
          <button type="button" class="link-btn" data-target-edit="${u.id}">${target ? 'Edit target' : 'Set a target'}</button>
        </div>
        ${target ? `<p class="rp-target">Aiming for <strong>${esc(target.label)}</strong>: ${esc(paths.join(' or '))}</p>` : ''}
        ${meter('PQP', t.flownPqp, t.aheadPqp, target?.pqp_only && !target?.pqf ? target.pqp_only : target?.pqp)}
        ${meter('PQF', t.flownPqf, t.aheadPqf, target?.pqf)}
        ${target?.pqp_only && target?.pqf ? meter('PQP (no PQF minimum)', t.flownPqp, t.aheadPqp, target.pqp_only) : ''}
        <div class="rp-meter-sub">${num(t.miles)} award miles earned</div>
        ${t.missing ? `<p class="rp-gap-line">${t.missing} United flight${t.missing === 1 ? ' has' : 's have'} no PQP yet: forward the receipt${t.missing === 1 ? '' : 's'}. (Each still counts as 1 PQF.)</p>` : ''}
        <form class="rp-target-form" data-target-form="${u.id}" hidden>
          <label class="field"><span>Status name</span><input name="label" maxlength="30" value="${esc(target?.label || '1K')}" /></label>
          <div class="date-row">
            <label class="field"><span>PQF needed</span><input name="pqf" inputmode="numeric" value="${esc(target?.pqf ?? '')}" placeholder="54" /></label>
            <label class="field"><span>+ PQP needed</span><input name="pqp" inputmode="numeric" value="${esc(target?.pqp ?? '')}" placeholder="18,000" /></label>
          </div>
          <label class="field"><span>Or PQP alone (optional)</span><input name="pqp_only" inputmode="numeric" value="${esc(target?.pqp_only ?? '')}" placeholder="22,000" /></label>
          <p class="hint">Use United's numbers for ${esc(year)}. Leave everything empty to remove the target.</p>
          <div class="error" role="alert" hidden></div>
          <div class="cc-actions">
            <button type="submit" class="btn btn-primary btn-sm">Save target</button>
            <button type="button" class="btn btn-secondary btn-sm" data-target-cancel="${u.id}">Cancel</button>
          </div>
        </form>
      </div>`;
    });
    return section(
      '🏅',
      `United status ${year}`,
      `<div class="rp-legend"><span><i class="rp-key rp-key-flown"></i> Flown</span><span><i class="rp-key rp-key-ahead"></i> Booked ahead</span></div>
       <div class="rp-people">${cards.join('')}</div>
       <p class="rp-note">PQP and PQF come from United's receipts. Flights booked ahead count once they're flown.</p>`,
    );
  }

  function hotelsSection(d) {
    const stays = d.hotels.filter((s) => inYear(s.e.start_date));
    const nights = stays.reduce((n, s) => n + (s.nights || 0), 0);
    const cash = {};
    let points = 0;
    let cashNightsUsd = 0;
    let unpriced = 0;
    const cities = new Map();
    const hotelsByName = new Map();
    for (const s of stays) {
      if (!s.price) unpriced++;
      else if (s.price.points) points += s.price.points;
      addMoney(cash, s.price);
      if (s.price?.cash && s.price.currency === 'USD' && s.nights) cashNightsUsd += s.nights;
      tally(cities, cityOf(s.e), s.nights || 1);
      tally(hotelsByName, (s.e.provider || 'Unnamed').trim(), s.nights || 1);
    }
    const perNight = cashNightsUsd && usd(cash) ? fmtMoney(usd(cash) / cashNightsUsd) : '—';
    const n = (v) => `${num(v)} night${v === 1 ? '' : 's'}`;
    return section(
      '🏨',
      'Hotels',
      `<div class="rp-tiles">
        ${tile('Stays', num(stays.length))}
        ${tile('Nights', num(nights))}
        ${tile('Cash spent', esc(moneyText(cash)))}
        ${tile('Average per night', perNight, 'cash stays, USD')}
        ${points ? tile('Points spent', num(points)) : ''}
      </div>
      <div class="rp-grid">
        ${bars('Top cities (nights)', mapRows(cities, n), { empty: 'No stays.' })}
        ${bars('Hotels (nights)', mapRows(hotelsByName, n), { empty: 'No stays.' })}
      </div>
      ${gaps([unpriced ? `${unpriced} stay${unpriced === 1 ? ' has' : 's have'} no price.` : ''])}`,
    );
  }

  function carsSection(d) {
    const list = d.cars.filter((c) => inYear(c.e.start_date));
    const cash = {};
    let unpriced = 0;
    const companies = new Map();
    let totalDays = 0;
    for (const c of list) {
      if (!c.price) unpriced++;
      addMoney(cash, c.price);
      totalDays += c.days || 0;
      tally(companies, (c.e.provider || 'Unnamed').trim());
    }
    return section(
      '🚗',
      'Rental cars',
      `<div class="rp-tiles">
        ${tile('Rentals', num(list.length))}
        ${tile('Days', num(totalDays))}
        ${tile('Cash spent', esc(moneyText(cash)))}
      </div>
      ${bars('By company', mapRows(companies), { empty: 'No rentals.' })}
      ${gaps([unpriced ? `${unpriced} rental${unpriced === 1 ? ' has' : 's have'} no price.` : ''])}`,
    );
  }

  function cruisesSection(d) {
    const list = d.sailings.filter((s) => inYear(s.e.start_date));
    const cash = {};
    let unpriced = 0;
    let nights = 0;
    const lines = new Map();
    const ports = new Map();
    for (const s of list) {
      if (!s.price) unpriced++;
      addMoney(cash, s.price);
      nights += s.nights || 0;
      tally(lines, [s.e.provider, s.e.ship].filter(Boolean).join(' · ') || 'Unnamed', s.nights || 1);
      if (s.e.from_place) tally(ports, s.e.from_place.trim());
    }
    return section(
      '🚢',
      'Cruises',
      `<div class="rp-tiles">
        ${tile('Sailings', num(list.length))}
        ${tile('Nights at sea', num(nights))}
        ${tile('Cash spent', esc(moneyText(cash)), 'price on each sailing')}
      </div>
      <div class="rp-grid">
        ${bars('Lines and ships (nights)', mapRows(lines, (v) => `${num(v)} nights`), { empty: 'No sailings.' })}
        ${bars('Departure ports', mapRows(ports), { empty: 'No sailings.' })}
      </div>
      ${gaps([unpriced ? `${unpriced} sailing${unpriced === 1 ? ' has' : 's have'} no price.` : ''])}`,
    );
  }

  function tripsSection(d) {
    const trips = state.trips.filter((t) => inYear(t.start_date));
    const rows = new Map(trips.map((t) => [t.id, { t, flights: {}, hotels: {}, cars: {}, cruise: {}, points: 0 }]));
    for (const bk of d.bookings) {
      const r = rows.get(bk.trip.id);
      if (!r || !bk.b) continue;
      const p = parsePrice(bk.b.price_paid, bk.b.paid_with);
      addMoney(r.flights, p);
      if (bk.b.paid_with === 'points') r.points += p?.points || 0;
    }
    for (const s of d.hotels) {
      const r = rows.get(s.trip.id);
      if (!r) continue;
      addMoney(r.hotels, s.price);
      r.points += s.price?.points || 0;
    }
    for (const c of d.cars) rows.has(c.trip.id) && addMoney(rows.get(c.trip.id).cars, c.price);
    for (const s of d.sailings) rows.has(s.trip.id) && addMoney(rows.get(s.trip.id).cruise, s.price);
    const all = {};
    let points = 0;
    let away = 0;
    const list = [...rows.values()].map((r) => {
      const total = {};
      for (const bag of [r.flights, r.hotels, r.cars, r.cruise]) for (const [c, n] of Object.entries(bag)) total[c] = (total[c] || 0) + n;
      for (const [c, n] of Object.entries(total)) all[c] = (all[c] || 0) + n;
      points += r.points;
      const len = r.t.end_date ? days(r.t.start_date, r.t.end_date) + 1 : null;
      away += len || 0;
      return { ...r, total, len };
    });
    list.sort((a, b) => usd(b.total) - usd(a.total) || a.t.start_date.localeCompare(b.t.start_date));
    const cell = (bag) => (Object.keys(bag).length ? esc(moneyText(bag)) : '<span class="muted">—</span>');
    // On a phone each row becomes a card: the labels come from data-label, empty amounts are hidden.
    const money = (label, bag) =>
      `<td class="num rp-c-money${Object.keys(bag).length ? '' : ' is-empty'}" data-label="${label}">${cell(bag)}</td>`;
    const fmtDay = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const flightPts = d.bookings.filter((bk) => inYear(bk.date) && bk.b?.paid_with === 'points').reduce((n, bk) => n + (parsePrice(bk.b.price_paid, 'points')?.points || 0), 0);
    const hotelPts = d.hotels.filter((s) => inYear(s.e.start_date)).reduce((n, s) => n + (s.price?.points || 0), 0);
    return section(
      '🧳',
      'Trips',
      `<div class="rp-tiles">
        ${tile('Trips', num(list.length))}
        ${tile('Days away', num(away))}
        ${tile('Spent', esc(moneyText(all)), 'flights, hotels, cars and cruises')}
        ${list.length && usd(all) ? tile('Average per trip', fmtMoney(usd(all) / list.length), 'USD') : ''}
        ${tile('Points & miles spent', num(flightPts + hotelPts), `${num(flightPts)} on flights · ${num(hotelPts)} on hotels`)}
      </div>
      ${
        list.length
          ? `<div class="rp-table-wrap"><table class="rp-table">
        <thead><tr><th>Trip</th><th>Dates</th><th class="num">Days</th><th class="num">Flights</th><th class="num">Hotels</th><th class="num">Cars</th><th class="num">Cruise</th><th class="num">Total</th></tr></thead>
        <tbody>${list
          .map(
            (r) => `<tr>
          <td class="rp-c-trip">${esc(r.t.title)}</td>
          <td class="rp-c-dates">${esc(fmtDay(r.t.start_date))}${r.t.end_date ? ` – ${esc(fmtDay(r.t.end_date))}` : ''}${year === 'all' ? ` ${r.t.start_date.slice(0, 4)}` : ''}${r.len ? `<span class="rp-days-m"> · ${r.len} days</span>` : ''}</td>
          <td class="num rp-c-days">${r.len ?? '—'}</td>
          ${money('Flights', r.flights)}${money('Hotels', r.hotels)}${money('Cars', r.cars)}${money('Cruise', r.cruise)}
          <td class="num rp-c-total"><strong>${cell(r.total)}</strong></td>
        </tr>`,
          )
          .join('')}</tbody></table></div>`
          : '<p class="muted">No trips this year.</p>'
      }
      <p class="rp-note">Trips count in the year they start. A flight booking's cost goes to the trip its flights are on.</p>`,
    );
  }

  // ---------- page ----------
  function yearsAvailable(d) {
    const ys = new Set([String(new Date().getFullYear())]);
    for (const l of d.legs) ys.add(l.date.slice(0, 4));
    for (const s of [...d.hotels, ...d.cars, ...d.sailings]) ys.add(s.e.start_date.slice(0, 4));
    for (const t of state.trips) if (t.start_date) ys.add(t.start_date.slice(0, 4));
    return [...ys].sort();
  }

  function draw() {
    const d = gather();
    const years = yearsAvailable(d);
    if (year !== 'all' && !years.includes(year)) year = years[years.length - 1];
    const chip = (v, label) => `<button type="button" class="rp-chip${year === v ? ' on' : ''}" data-year="${v}" aria-pressed="${year === v}">${label}</button>`;
    const partial = year === '2026' ? '<p class="rp-note">2026 is partial: tracking started late in the year.</p>' : '';
    shell(
      'Things to Book',
      `<div class="rp-col">
        ${viewSwitch('reports')}
        <div class="rp-head">
          <h2>Reports</h2>
          <div class="rp-chips" role="group" aria-label="Year">${years.map((y) => chip(y, y)).join('')}${chip('all', 'All years')}</div>
        </div>
        ${partial}
        ${tripsSection(d)}
        ${flightsSection(d)}
        ${statusSection(d)}
        ${hotelsSection(d)}
        ${carsSection(d)}
        ${cruisesSection(d)}
      </div>`,
    );
    const main = app.querySelector('main');
    main.classList.add('wide');
    main.addEventListener('click', (ev) => {
      const y = ev.target.closest('[data-year]');
      if (y) {
        year = y.dataset.year;
        draw();
        return;
      }
      const edit = ev.target.closest('[data-target-edit]');
      if (edit) {
        const f = main.querySelector(`[data-target-form="${edit.dataset.targetEdit}"]`);
        f.hidden = false;
        edit.hidden = true;
        f.label.focus();
        return;
      }
      const cancel = ev.target.closest('[data-target-cancel]');
      if (cancel) draw();
    });
    main.querySelectorAll('[data-target-form]').forEach((f) =>
      f.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const err = f.querySelector('.error');
        err.hidden = true;
        const btn = f.querySelector('[type="submit"]');
        btn.disabled = true;
        try {
          await api('/api/status-targets', {
            method: 'PUT',
            body: { user_id: Number(f.dataset.targetForm), label: f.label.value, pqf: f.pqf.value, pqp: f.pqp.value, pqp_only: f.pqp_only.value },
          });
          extras = await api('/api/reports/extras');
          draw();
        } catch (e) {
          err.textContent = e.message;
          err.hidden = false;
          btn.disabled = false;
        }
      }),
    );
  }

  return async function renderReports() {
    shell('Things to Book', `<div class="rp-col">${viewSwitch('reports')}<p class="muted center">Loading reports…</p></div>`);
    try {
      const [ex] = await Promise.all([api('/api/reports/extras'), loadTrips()]);
      extras = ex;
    } catch (err) {
      if (err.status === 401) return;
      shell('Things to Book', `<div class="rp-col">${viewSwitch('reports')}<div class="error">${esc(err.message)}</div></div>`);
      return;
    }
    if (location.hash !== '#/reports') return;
    draw();
  };
}
