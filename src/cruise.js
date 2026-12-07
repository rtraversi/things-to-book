// "Find cruise info": Claude searches the web for one specific sailing (line + ship + date) and
// reports its real itinerary and a few ship basics. It must find the actual sailing, so web search is required and
// Claude is told to say when it can't confirm the sailing rather than guess.
// Secret: ANTHROPIC_API_KEY (wrangler secret put ANTHROPIC_API_KEY; ANTHROPIC_API_KEY=... in .env for local dev).
import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-opus-5-5';

// Claude hands its findings to this tool; strict: true guarantees the input matches the schema.
const REPORT_TOOL = {
  name: 'report_sailing',
  description:
    'Report what you found about the sailing. Call this exactly once, after searching. ' +
    'Leave a field empty ("" or []) when the sources do not say; never fill it with a guess.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['found', 'confidence_note', 'cruise_name', 'nights', 'start_date', 'end_date',
      'embark_port', 'disembark_port', 'itinerary', 'ship_facts', 'sources'],
    properties: {
      found: { type: 'boolean', description: 'True only if you found this specific sailing (this ship on this date).' },
      confidence_note: { type: 'string', description: 'One short sentence: how sure you are and why, or what could not be confirmed.' },
      cruise_name: { type: 'string', description: 'The cruise line\'s name for this itinerary, e.g. "7 Night Western Caribbean".' },
      nights: { type: 'integer', description: '0 if unknown.' },
      start_date: { type: 'string', description: 'Sail date YYYY-MM-DD, or "".' },
      end_date: { type: 'string', description: 'Return date YYYY-MM-DD, or "".' },
      embark_port: { type: 'string', description: 'City of the departure port, e.g. "Galveston, Texas".' },
      disembark_port: { type: 'string', description: 'City where the cruise ends.' },
      itinerary: {
        type: 'array',
        description: 'One entry per day, in order.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['date', 'port'],
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD' },
            port: { type: 'string', description: 'Port as "City, Country", or "At Sea".' },
          },
        },
      },
      ship_facts: {
        type: 'array',
        description: 'Up to 4 short facts about the ship (class, year built or refurbished, guests, a signature feature).',
        items: { type: 'string' },
      },
      sources: { type: 'array', description: 'URLs you relied on (up to 3).', items: { type: 'string' } },
    },
  },
};

const clean = (v, max) => String(v ?? '').trim().slice(0, max);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function lookupCruise(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return { status: 503, data: { error: "Cruise lookup isn't set up yet. You can still type the details in." } };
  }
  let body;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const line = clean(body.line, 80);
  const ship = clean(body.ship, 80);
  const start = clean(body.start_date, 10);
  const end = clean(body.end_date, 10);
  const port = clean(body.from_place, 120);
  if (!ship || !isDate(start)) {
    return { status: 400, data: { error: 'Add at least the ship and the sail date, then try again.' } };
  }

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const sailing = [
    line && `Cruise line: ${line}`,
    `Ship: ${ship}`,
    `Sail date: ${start}`,
    isDate(end) && `Return date: ${end}`,
    port && `Departs from: ${port}`,
  ].filter(Boolean).join('\n');

  const messages = [{
    role: 'user',
    content:
      `Find this specific cruise sailing and its day-by-day itinerary.\n\n${sailing}\n\n` +
      'Search the web (the cruise line\'s site, cruise booking sites, or cruise-tracking sites). Ship names ' +
      'are sometimes reused or ships change lines, so match the line, ship and date together. Then call ' +
      'report_sailing once. Set found to false if you could not find this exact sailing, and leave anything ' +
      'you could not confirm empty instead of guessing.',
  }];

  try {
    for (let turn = 0; turn < 4; turn++) {
      const response = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: 'medium' },
        // If a safety check declines, the API retries the same request on a fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 5 }, REPORT_TOOL],
        messages,
      });

      const report = response.content.find((b) => b.type === 'tool_use' && b.name === 'report_sailing');
      if (report) return { status: 200, data: { result: tidy(report.input) } };

      if (response.stop_reason === 'refusal') break;
      messages.push({ role: 'assistant', content: response.content });
      if (response.stop_reason !== 'pause_turn') {
        // Finished without the report: ask once more for it.
        messages.push({ role: 'user', content: 'Please call report_sailing now with what you found.' });
      }
    }
    return { status: 502, data: { error: "Couldn't find details for that sailing. Check the ship and date, or type them in." } };
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      return { status: 503, data: { error: 'The lookup is busy right now. Try again in a minute.' } };
    }
    if (err instanceof Anthropic.AuthenticationError) {
      console.error('Cruise lookup: bad API key');
      return { status: 503, data: { error: "Cruise lookup isn't set up correctly yet." } };
    }
    if (err instanceof Anthropic.APIError) {
      console.error('Cruise lookup failed', err.status, err.message);
      return { status: 502, data: { error: 'The cruise lookup is not responding right now. Try again later.' } };
    }
    throw err;
  }
}

/** Trims what comes back to sane sizes before it reaches the browser (and, if accepted, the database). */
function tidy(r) {
  return {
    found: !!r.found,
    confidence_note: clean(r.confidence_note, 300),
    cruise_name: clean(r.cruise_name, 120),
    nights: Number.isInteger(r.nights) && r.nights > 0 && r.nights < 200 ? r.nights : null,
    start_date: isDate(r.start_date) ? r.start_date : '',
    end_date: isDate(r.end_date) ? r.end_date : '',
    embark_port: clean(r.embark_port, 120),
    disembark_port: clean(r.disembark_port, 120),
    itinerary: (Array.isArray(r.itinerary) ? r.itinerary : [])
      .slice(0, 120)
      .map((d) => ({ date: isDate(d?.date) ? d.date : '', port: clean(d?.port, 100) }))
      .filter((d) => d.port),
    ship_facts: (Array.isArray(r.ship_facts) ? r.ship_facts : []).slice(0, 4).map((f) => clean(f, 200)).filter(Boolean),
    sources: (Array.isArray(r.sources) ? r.sources : [])
      .slice(0, 3)
      .map((u) => clean(u, 500))
      .filter((u) => /^https:\/\//.test(u)),
  };
}
