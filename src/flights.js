// Find flight: looks up one flight's schedule (airports, times, terminals, aircraft) by flight # and
// date through OAG's Flight Info API. The key never leaves the Worker.
// Secret: OAG_API_KEY. OAG_BASE_URL (optional) points at a stand-in server for local testing.
//
// OAG's free tier is 1,000 calls per 30 days. One lookup = one call.
// Checked against real v2 responses (2026-12-07): fields sit at carrier.iata, flightNumber,
// departure/arrival.{airport.iata, terminal, date.local, time.local}, aircraftType.iata, elapsedTime,
// segmentInfo.numberOfStops, codeshare.operatingFlight. A few fallbacks are kept in case of variants.

const DEFAULT_BASE = 'https://api.oag.com';

/** "UA1234", "ua 1234", "B6 0123" -> { carrier: 'UA', number: '1234' }. Two-letter (IATA) airline codes only. */
export function parseFlightNumber(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  const m = s.match(/^([A-Z0-9]{2})(\d{1,4})[A-Z]?$/);
  if (!m || /^\d{2}$/.test(m[1])) return null;
  return { carrier: m[1], number: String(Number(m[2])) };
}

/**
 * The airline code for what's typed in the Airline field: "United", "United Airlines", "Delta Air Lines",
 * "United Express", or a code like "UA". Null when it isn't recognised.
 */
export function resolveAirline(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^[A-Z0-9]{2}$/i.test(s) && !/^\d{2}$/.test(s)) return s.toUpperCase();
  const n = normName(s);
  if (!n) return null;
  if (AIRLINE_BY_NAME.has(n)) return AIRLINE_BY_NAME.get(n);
  // "United Express", "American Eagle", "Delta Connection": the longest known name it starts with.
  for (const [name, c] of AIRLINE_BY_NAME) if (n.startsWith(`${name} `)) return c;
  return null;
}
function normName(s) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(air ?lines|airways|inc|co)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Flight # as typed, plus the Airline field for when the number has no code: "UA2079", or "2079" + "United".
 * Returns { carrier, number } or { error }.
 */
export function flightQuery(flightNumber, airline) {
  const typed = String(flightNumber ?? '').toUpperCase().replace(/[\s-]/g, '');
  const digits = typed.match(/^(\d{1,4})[A-Z]?$/);
  if (digits) {
    const carrier = resolveAirline(airline);
    if (!carrier) {
      return {
        error: String(airline ?? '').trim()
          ? `Couldn't tell the code for “${String(airline).trim()}”. Type the flight # with the airline code, like UA2079.`
          : 'Add the airline, or type the flight # with the airline code, like UA2079.',
      };
    }
    return { carrier, number: String(Number(digits[1])) };
  }
  return parseFlightNumber(typed) || { error: 'Enter the flight # with its airline code, like UA2079, or the number and the airline.' };
}

/** "0805", "08:05", "08:05:00", "2027-02-28T08:05:00" -> "08:05". */
function hhmm(v) {
  if (v === null || v === undefined) return null;
  const s = String(v);
  const m = s.match(/(?:T|^)(\d{2}):?(\d{2})(?::\d{2})?/);
  return m ? `${m[1]}:${m[2]}` : null;
}
function ymd(v) {
  const m = String(v ?? '').match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}
const first = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '') ?? null;
const code = (v) => (v && typeof v === 'object' ? first(v.iata, v.icao, v.code) : v) || null;

function endpointSide(side = {}) {
  const local = side.local && typeof side.local === 'object' ? side.local : {};
  return {
    airport: code(side.airport) || code(side.airportCode) || null,
    terminal: first(side.terminal, side.actualTerminal) || null,
    date: ymd(first(side.date?.local, local.date, side.localDate, side.date, side.dateTime?.local, local.dateTime)),
    time: hhmm(first(side.time?.local, local.time, side.localTime, side.time, side.dateTime?.local, local.dateTime)),
  };
}

/** One OAG flight instance -> the shape the app uses. */
function normalize(leg) {
  const dep = endpointSide(leg.departure);
  const arr = endpointSide(leg.arrival);
  const status = first(leg.statusDetails?.[0]?.state, leg.status?.state, leg.state);
  // Searching a codeshare number (BA1511) returns that record, naming the real operating flight (AA 100).
  const opFlight = leg.codeshare?.operatingFlight;
  const opCode = opFlight?.code;
  const operatedBy = opCode && opCode !== code(leg.carrier)
    ? `${AIRLINES[opCode] || opCode} (${opCode} ${Number(opFlight.serviceNumber) || opFlight.serviceNumber || ''})`.replace(' )', ')')
    : null;
  return {
    carrier: code(leg.carrier) || leg.carrierCode || null,
    flight_number: first(leg.flightNumber, leg.FlightNumber) !== null ? String(first(leg.flightNumber, leg.FlightNumber)) : null,
    from: dep.airport,
    to: arr.airport,
    depart_date: dep.date,
    depart_time: dep.time,
    depart_terminal: dep.terminal,
    arrive_date: arr.date,
    arrive_time: arr.time,
    arrive_terminal: arr.terminal,
    aircraft: AIRCRAFT[code(leg.aircraftType)] || code(leg.aircraftType) || null,
    duration_min: Number.isFinite(Number(leg.elapsedTime)) ? Number(leg.elapsedTime) : null,
    stops: Number.isFinite(Number(first(leg.segmentInfo?.numberOfStops, leg.numberOfStops))) ? Number(first(leg.segmentInfo?.numberOfStops, leg.numberOfStops)) : null,
    operated_by: operatedBy,
    status: status || null, // only present if OAG includes status content
  };
}

/**
 * Asks OAG for a flight on a date. Returns { flights } (one per leg; usually one) or { error, status }.
 * Shared with the schedule-change checker.
 */
export async function fetchFlight(env, { carrier, number, date }) {
  const params = new URLSearchParams({
    CarrierCode: carrier,
    FlightNumber: number,
    DepartureDateTime: date,
    CodeType: 'IATA',
    version: 'v2',
  });
  const res = await fetch(`${env.OAG_BASE_URL || DEFAULT_BASE}/flight-instances/?${params}`, {
    headers: { 'Subscription-Key': env.OAG_API_KEY, Accept: 'application/json' },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error('OAG lookup failed', res.status, detail.slice(0, 500));
    if (res.status === 401 || res.status === 403) return { status: 502, error: 'The flight lookup key was not accepted. Check OAG_API_KEY.' };
    if (res.status === 429) return { status: 429, error: 'The flight lookup has hit its monthly limit. Type the details in for now.' };
    if (res.status === 404) return { flights: [] };
    return { status: 502, error: 'The flight lookup is not responding right now. Try again, or type the details in.' };
  }
  const data = await res.json().catch(() => null);
  const legs = Array.isArray(data) ? data : data?.data || data?.flightInstances || [];
  const seen = new Set();
  const flights = legs
    .map(normalize)
    // Codeshares can come back too: keep the flight that was asked for, one row per leg.
    .filter((f) => (!f.carrier || f.carrier === carrier) && (!f.flight_number || String(Number(f.flight_number)) === number))
    .filter((f) => {
      const k = `${f.from}-${f.to}-${f.depart_date}-${f.depart_time}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  return { flights };
}

export async function lookupFlight(request, env) {
  if (!env.OAG_API_KEY) {
    return { status: 503, data: { error: "Flight lookup isn't set up yet. You can still type the details in." } };
  }
  let body;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = flightQuery(body?.flight_number, body?.airline);
  if (parsed.error) return { status: 400, data: { error: parsed.error } };
  const date = ymd(body?.date);
  if (!date) return { status: 400, data: { error: 'Pick the flight date first.' } };

  const result = await fetchFlight(env, { ...parsed, date });
  if (result.error) return { status: result.status, data: { error: result.error } };
  return {
    status: 200,
    data: {
      query: { ...parsed, date },
      airline: AIRLINES[parsed.carrier] || null,
      flights: result.flights,
      checked_at: new Date().toISOString(),
    },
  };
}

// Airline names for the codes OAG returns (it gives codes, not names). Unknown codes stay as typed.
const AIRLINES = {
  AA: 'American Airlines', AC: 'Air Canada', AF: 'Air France', AM: 'Aeroméxico', AS: 'Alaska Airlines',
  AV: 'Avianca', AY: 'Finnair', AZ: 'ITA Airways', B6: 'JetBlue', BA: 'British Airways', CM: 'Copa Airlines',
  CX: 'Cathay Pacific', DL: 'Delta', EI: 'Aer Lingus', EK: 'Emirates', EY: 'Etihad', F9: 'Frontier',
  G4: 'Allegiant', HA: 'Hawaiian Airlines', IB: 'Iberia', JL: 'Japan Airlines', KE: 'Korean Air',
  KL: 'KLM', LA: 'LATAM', LH: 'Lufthansa', LX: 'SWISS', NH: 'ANA', NK: 'Spirit', NZ: 'Air New Zealand',
  OS: 'Austrian', PD: 'Porter', QF: 'Qantas', QR: 'Qatar Airways', SK: 'SAS', SQ: 'Singapore Airlines',
  SY: 'Sun Country', TK: 'Turkish Airlines', TP: 'TAP Air Portugal', UA: 'United', UX: 'Air Europa',
  VS: 'Virgin Atlantic', WN: 'Southwest', WS: 'WestJet', XP: 'Avelo', '4N': 'Air North', MX: 'Breeze',
  VN: 'Vietnam Airlines', VB: 'Viva Aerobus', Y4: 'Volaris', '9K': 'Cape Air', DE: 'Condor', EW: 'Eurowings', FI: 'Icelandair',
  U2: 'easyJet', FR: 'Ryanair', VY: 'Vueling', LO: 'LOT', OU: 'Croatia Airlines', A3: 'Aegean',
};

// Common aircraft codes (IATA) -> names. Unknown codes are shown as they come.
const AIRCRAFT = {
  319: 'Airbus A319', 320: 'Airbus A320', 321: 'Airbus A321', '32N': 'Airbus A320neo', '32Q': 'Airbus A321neo',
  '32A': 'Airbus A320', '32B': 'Airbus A321', 221: 'Airbus A220-100', 223: 'Airbus A220-300',
  332: 'Airbus A330-200', 333: 'Airbus A330-300', 339: 'Airbus A330-900neo', 359: 'Airbus A350-900',
  351: 'Airbus A350-1000', 388: 'Airbus A380',
  737: 'Boeing 737', 738: 'Boeing 737-800', 739: 'Boeing 737-900', '73H': 'Boeing 737-800', '73J': 'Boeing 737-900',
  '7M8': 'Boeing 737 MAX 8', '7M9': 'Boeing 737 MAX 9', '7M7': 'Boeing 737 MAX 7', '7XJ': 'Boeing 737 MAX 10',
  752: 'Boeing 757-200', 753: 'Boeing 757-300', 763: 'Boeing 767-300', 764: 'Boeing 767-400',
  772: 'Boeing 777-200', '77W': 'Boeing 777-300ER', '77L': 'Boeing 777-200LR', 788: 'Boeing 787-8',
  789: 'Boeing 787-9', '78X': 'Boeing 787-10', 744: 'Boeing 747-400', '74H': 'Boeing 747-8',
  E75: 'Embraer 175', E7W: 'Embraer 175', E90: 'Embraer 190', E95: 'Embraer 195', E70: 'Embraer 170',
  CR9: 'Bombardier CRJ-900', CR7: 'Bombardier CRJ-700', CR2: 'Bombardier CRJ-200', CRJ: 'Bombardier CRJ',
  DH4: 'De Havilland Dash 8-400', AT7: 'ATR 72', AT5: 'ATR 42',
};

// Extra names people type, on top of the AIRLINES table.
const AIRLINE_ALIASES = {
  jal: 'JL', ana: 'NH', 'all nippon': 'NH', scandinavian: 'SK', aeromexico: 'AM', vietnam: 'VN',
  'american eagle': 'AA', 'delta connection': 'DL', horizon: 'QX', skywest: 'OO', 'virgin australia': 'VA',
  philippine: 'PR', eva: 'BR', 'eva air': 'BR', 'china airlines': 'CI', thai: 'TG', asiana: 'OZ',
  'south african': 'SA', ethiopian: 'ET', 'royal air maroc': 'AT', 'air india': 'AI', saudia: 'SV',
  'el al': 'LY', brussels: 'SN', bahamasair: 'UP', caribbean: 'BW', cayman: 'KX', silver: '3M',
};
// Longest names first, so "air canada" is tried before shorter names.
const AIRLINE_BY_NAME = new Map(
  [...Object.entries(AIRLINES).map(([c, name]) => [normName(name), c]), ...Object.entries(AIRLINE_ALIASES)].sort(
    (a, b) => b[0].length - a[0].length,
  ),
);
