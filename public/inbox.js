// Email inbox (#/inbox): receipts forwarded to the app's address, newest first (server: src/inbox.js).
// Each shows what was read, what was filled in on its own, and the changes waiting for approval,
// as ticked boxes. When no trip covers the dates, a trip picker comes first.

export function makeInbox({ api, esc, shell, state, viewSwitch, loadTrips, app }) {
  const STATUS = {
    new: ['Reading…', 'st-new'],
    review: ['Needs a look', 'st-review'],
    failed: ["Couldn't read", 'st-failed'],
    applied: ['Filed', 'st-ok'],
    done: ['Approved', 'st-ok'],
    ignored: ['Dismissed', 'st-off'],
  };
  const KIND = { flight: '✈️', hotel: '🏨', rental_car: '🚗', cruise: '🚢', other: '✉️' };
  let data = null;

  const when = (s) => {
    if (!s) return '';
    const d = new Date(`${s.replace(' ', 'T')}Z`);
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const tripLabel = (t) => {
    const d = t.start_date ? new Date(`${t.start_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'no date';
    return `${t.title} (${d})`;
  };

  function tripPicker(m) {
    const trips = [...(state.trips || [])].sort((a, b) => (b.start_date || '').localeCompare(a.start_date || ''));
    const plan = m.plan || {};
    return `
      <label class="ib-trip">
        <span>${plan.needs_trip ? '<strong>Which trip is this for?</strong>' : 'Trip'}</span>
        <select data-trip="${m.id}">
          ${plan.needs_trip || !m.trip_id ? '<option value="">Choose a trip…</option>' : ''}
          ${trips.map((t) => `<option value="${t.id}"${t.id === m.trip_id ? ' selected' : ''}>${esc(tripLabel(t))}</option>`).join('')}
        </select>
      </label>`;
  }

  function card(m) {
    const [label, cls] = STATUS[m.status] || [m.status, ''];
    const ops = m.plan?.ops || [];
    const done = ops.filter((o) => o.done);
    const open = m.status === 'review' ? ops.filter((o) => !o.done) : [];
    const skipped = m.status !== 'review' ? ops.filter((o) => !o.done && o.checked !== false && (m.status === 'done' || o.error)) : [];
    const canPickTrip = m.status === 'review' && ops.some((o) => !o.done && o.needs_trip);
    return `
      <article class="card ib-card" data-id="${m.id}">
        <div class="ib-head">
          <span class="ib-status ${cls}">${esc(label)}</span>
          <span class="muted">${esc(when(m.received_at))}${m.from_name ? ` · from ${esc(m.from_name)}` : ''}</span>
        </div>
        <h3 class="ib-title"><span aria-hidden="true">${KIND[m.kind] || '✉️'}</span> ${esc(m.summary || m.subject)}</h3>
        ${m.summary ? `<p class="ib-subject muted">${esc(m.subject)}</p>` : ''}
        ${m.trip_title && !canPickTrip ? `<p class="ib-for">Trip: <strong>${esc(m.trip_title)}</strong></p>` : ''}
        ${canPickTrip ? tripPicker(m) : ''}
        ${m.note ? `<p class="ib-note">${esc(m.note)}</p>` : ''}
        ${done.length ? `<ul class="ib-done">${done.map((o) => `<li><span aria-hidden="true">✓</span> ${esc(o.label)}</li>`).join('')}</ul>` : ''}
        ${
          open.length
            ? `<fieldset class="ib-ops"><legend>Waiting for you</legend>${open
                .map(
                  (o) => `
              <label class="ib-op">
                <input type="checkbox" value="${esc(o.key)}"${o.checked !== false ? ' checked' : ''}${o.needs_trip && !m.trip_id ? ' disabled' : ''} />
                <span>${esc(o.label)}${o.error ? `<span class="ib-err">${esc(o.error)}</span>` : ''}</span>
              </label>`,
                )
                .join('')}</fieldset>`
            : ''
        }
        ${skipped.length ? `<ul class="ib-skipped">${skipped.map((o) => `<li>${esc(o.label)}${o.error ? ` <span class="ib-err">${esc(o.error)}</span>` : ' <span class="muted">(left out)</span>'}</li>`).join('')}</ul>` : ''}
        <div class="ib-actions">
          ${m.status === 'review' && open.length ? `<button type="button" class="btn btn-primary btn-sm" data-apply="${m.id}">Apply ticked</button>` : ''}
          ${m.status === 'review' || m.status === 'failed' ? `<button type="button" class="btn btn-ghost btn-sm" data-dismiss="${m.id}">Dismiss</button>` : ''}
          ${['failed', 'ignored', 'new'].includes(m.status) ? `<button type="button" class="link-btn" data-retry="${m.id}">Read it again</button>` : ''}
          <span class="ib-msg" role="status"></span>
        </div>
      </article>`;
  }

  function draw() {
    const addr = data.address;
    const intro = state.demo
      ? `<p class="ib-intro">In the real app you forward airline, hotel, rental car and cruise emails to your own address. Claude reads each one, fills in what's safe, and keeps new bookings and changes here for a tap.</p>
         <p class="demo-note">Demo: these are sample emails, already read. Try approving one. Reading real emails needs an Anthropic API account, plus an email domain that forwards to the app.</p>`
      : addr
      ? `<p class="ib-intro">Forward airline, hotel, rental car and cruise emails to <strong class="ib-addr">${esc(addr)}</strong> <button type="button" class="link-btn" data-copy>Copy</button></p>
         <p class="muted ib-how">Only email from your own addresses is accepted. Confirmation numbers, prices, seats and PQP are filled in on bookings already in the app. New bookings, changes and cancellations wait here for a tap.</p>`
      : `<p class="ib-intro muted">The forwarding address isn't set up yet. Emails that arrive will still show here.</p>`;
    const list = data.emails.length
      ? data.emails.map(card).join('')
      : '<div class="card empty"><p><strong>No emails yet.</strong></p><p class="muted">Forward a booking confirmation and it will show up here in a minute or two.</p></div>';
    shell(`<div class="ib-col">${viewSwitch('inbox')}<h2 class="ib-h">📥 Email inbox</h2>${intro}${list}</div>`);
    app.querySelector('main').classList.add('wide');
  }

  async function act(btn, path, body) {
    const article = btn.closest('.ib-card');
    const msg = article.querySelector('.ib-msg');
    article.querySelectorAll('button, input, select').forEach((el) => (el.disabled = true));
    msg.textContent = 'Working…';
    try {
      const res = await api(path, { method: 'POST', body: body || {} });
      if (res?.errors?.length) msg.textContent = res.errors.join(' · ');
      await refresh();
    } catch (err) {
      msg.textContent = err.message;
      article.querySelectorAll('button, input, select').forEach((el) => (el.disabled = false));
    }
  }

  async function refresh() {
    const [inbox] = await Promise.all([api('/api/inbox'), loadTrips()]);
    data = inbox;
    if (location.hash === '#/inbox') draw();
  }

  function wire() {
    // Delegated once on #app; the handlers only act while the inbox is showing.
    app.addEventListener('click', async (e) => {
      if (location.hash !== '#/inbox') return;
      const apply = e.target.closest('[data-apply]');
      if (apply) {
        const article = apply.closest('.ib-card');
        const keys = [...article.querySelectorAll('.ib-ops input:checked')].map((i) => i.value);
        if (!keys.length) {
          article.querySelector('.ib-msg').textContent = 'Tick at least one change, or Dismiss.';
          return;
        }
        const trip = article.querySelector('select[data-trip]')?.value;
        return act(apply, `/api/inbox/${apply.dataset.apply}/apply`, { keys, trip_id: trip ? Number(trip) : null });
      }
      const dismiss = e.target.closest('[data-dismiss]');
      if (dismiss) return act(dismiss, `/api/inbox/${dismiss.dataset.dismiss}/dismiss`);
      const retry = e.target.closest('[data-retry]');
      if (retry) {
        retry.closest('.ib-card').querySelector('.ib-msg').textContent = 'Reading… this can take a minute.';
        return act(retry, `/api/inbox/${retry.dataset.retry}/retry`);
      }
      if (e.target.closest('[data-copy]')) {
        try {
          await navigator.clipboard.writeText(data.address);
          e.target.textContent = 'Copied';
        } catch {
          e.target.textContent = 'Select and copy it';
        }
      }
    });
    app.addEventListener('change', (e) => {
      if (location.hash !== '#/inbox') return;
      const sel = e.target.closest('select[data-trip]');
      if (sel && sel.value) act(sel, `/api/inbox/${sel.dataset.trip}/replan`, { trip_id: Number(sel.value) });
    });
  }
  let wired = false;

  return async function renderInbox() {
    if (!wired) {
      wire();
      wired = true;
    }
    shell(`<div class="ib-col">${viewSwitch('inbox')}<p class="muted center">Loading the inbox…</p></div>`);
    try {
      await refresh();
    } catch (err) {
      if (err.status === 401) return;
      shell(`<div class="ib-col">${viewSwitch('inbox')}<div class="error">${esc(err.message)}</div></div>`);
    }
  };
}
