// Hotel lookup through Google Places API (New) Text Search. The key never leaves the Worker.
// Secret: GOOGLE_PLACES_API_KEY (wrangler secret put / .env for local dev).

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = 'places.id,places.displayName.text,places.formattedAddress';

export async function searchHotels(env, url) {
  if (!env.GOOGLE_PLACES_API_KEY) {
    return { status: 503, data: { error: "Hotel search isn't set up yet. You can still type the details in." } };
  }
  const q = (url.searchParams.get('q') || '').trim();
  const near = (url.searchParams.get('near') || '').trim();
  if (q.length < 2) return { status: 400, data: { error: 'Type at least part of the hotel name.' } };
  if (q.length > 200 || near.length > 200) return { status: 400, data: { error: 'That search is too long.' } };

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY,
      'X-Goog-FieldMask': FIELDS,
    },
    body: JSON.stringify({
      textQuery: near ? `${q} near ${near}` : q,
      includedType: 'lodging',
      strictTypeFiltering: true,
      pageSize: 6,
      languageCode: 'en',
    }),
  });

  if (!res.ok) {
    console.error('Places search failed', res.status, await res.text());
    return { status: 502, data: { error: 'Hotel search is not responding right now. Try again, or type the details in.' } };
  }
  const data = await res.json();
  const results = (data.places || []).map((p) => ({
    place_id: p.id,
    name: p.displayName?.text || '',
    address: p.formattedAddress || '',
  }));
  return { status: 200, data: { results } };
}
