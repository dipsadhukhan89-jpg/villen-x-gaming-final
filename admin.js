
const $ = s => document.querySelector(s);

const toast = m => {
  const t = $('#toast');
  t.textContent = m;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3200);
};

async function api(url, data) {
  const r = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: 'same-origin'
  });

  const j = await r.json().catch(() => ({
    message: 'Server response error'
  }));

  if (!r.ok || !j.ok) throw new Error(j.message || 'Request failed');
  return j;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function setupResetButton() {
  const toolbar = document.querySelector('.admin-toolbar');
  if (!toolbar || $('#resetTestData')) return;

  const button = document.createElement('button');
  button.id = 'resetTestData';
  button.className = 'btn outline';
  button.textContent = 'RESET TEST DATA';
  toolbar.appendChild(button);

  button.addEventListener('click', async () => {
    const firstConfirm = confirm(
      'সতর্কতা! সব Player Registration এবং OTP মুছে যাবে। তুমি কি নিশ্চিত?'
    );

    if (!firstConfirm) return;

    const phrase = prompt(
      'নিশ্চিত করতে নিচের লেখাটি হুবহু Paste করো:\nRESET VILLEN X GAMING TEST DATA'
    );

    if (phrase !== 'RESET VILLEN X GAMING TEST DATA') {
      toast('Confirmation মেলেনি। কোনো ডেটা মোছা হয়নি।');
      return;
    }

    try {
      button.disabled = true;

      const result = await api('/api/admin/reset-test-data', {
        confirm: phrase
      });

      toast(result.message);
      await load();

    } catch (err) {
      toast(err.message);
    } finally {
      button.disabled = false;
    }
  });
}

async function load() {
  try {
    const d = await api('/api/admin/players');

    $('#adminLoginPanel').classList.add('hidden');
    $('#dashboard').classList.remove('hidden');

    setupResetButton();

    $('#regStateText').textContent = d.registrationOpen
      ? 'REGISTRATION IS OPEN'
      : 'REGISTRATION IS CLOSED';

    $('#regStateText').style.color = d.registrationOpen
      ? '#75dfa4'
      : '#ff5369';

    const ps = d.players;

    $('#stats').innerHTML = [
      ['TOTAL PLAYERS', ps.length],
      ['PAYMENT REVIEW', ps.filter(p => p.status === 'payment_review').length],
      ['APPROVED', ps.filter(p => p.status === 'approved').length],
      ['REJECTED', ps.filter(p => p.status === 'rejected').length]
    ].map(([a, b]) =>
      `<div class="stat"><span>${a}</span><b>${b}</b></div>`
    ).join('');

    $('#playersBody').innerHTML = ps.length
      ? ps.map(p => `
        <tr>
          <td><b>${esc(p.realName)}</b><br><small>${esc(p.email)}</small></td>
          <td>${esc(p.whatsapp)}</td>
          <td>${esc(p.ffUid)}<br>${esc(p.ign)}</td>
          <td>${esc(p.utr || '—')}</td>
          <td><span class="pill ${p.status}">${p.status.replaceAll('_', ' ')}</span></td>
          <td><b>${esc(p.registrationId || '—')}</b></td>
          <td>
            ${p.status !== 'approved'
              ? `<button class="action-btn approve" data-id="${p._id}" data-decision="approve">APPROVE</button>`
              : ''}
            <button class="action-btn reject" data-id="${p._id}" data-decision="reject">REJECT</button>
          </td>
        </tr>
      `).join('')
      : '<tr><td colspan="7">No registrations yet.</td></tr>';

  } catch (e) {
    if (e.message.includes('Admin login')) {
      $('#adminLoginPanel').classList.remove('hidden');
    } else {
      toast(e.message);
    }
  }
}

$('#adminLogin').addEventListener('submit', async e => {
  e.preventDefault();

  const d = Object.fromEntries(new FormData(e.target));

  try {
    await api('/api/admin/login', d);
    toast('Admin login successful');
    await load();
  } catch (err) {
    toast(err.message);
  }
});

$('#refreshPlayers').addEventListener('click', load);

$('#toggleRegistration').addEventListener('click', async () => {
  try {
    const current = $('#regStateText').textContent.includes('OPEN');

    await api('/api/admin/registration-toggle', {
      open: !current
    });

    toast('Registration setting updated');
    await load();
  } catch (e) {
    toast(e.message);
  }
});

$('#playersBody').addEventListener('click', async e => {
  const b = e.target.closest('button[data-id]');
  if (!b) return;

  let note = '';

  if (b.dataset.decision === 'reject') {
    note = prompt('Rejection note (optional):') || 'Payment not verified';
  }

  if (
    b.dataset.decision === 'approve' &&
    !confirm('Have you checked this UTR against the actual incoming payment? Approve this player?')
  ) return;

  try {
    const r = await api(
      `/api/admin/player/${b.dataset.id}/decision`,
      {
        decision: b.dataset.decision,
        note
      }
    );

    toast(r.message);
    await load();

  } catch (err) {
    toast(err.message);
  }
});

(async () => {
  try {
    const s = await api('/api/admin/session');
    if (s.admin) await load();
  } catch {}
})();
