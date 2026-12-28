'use strict';
const $ = (id) => document.getElementById(id);
const store = {
  get token() { return localStorage.getItem('genesis-token') || ''; },
  set token(v) { if (v) localStorage.setItem('genesis-token', v); else localStorage.removeItem('genesis-token'); },
};
let currentChatId = '';
let pollTimer = null;
let confirmTimer = null;
let pcTimer = null;
let meInfo = null;
let pcInfo = null;
let currentProject = null;
let currentParent = '';
let currentFileText = '';

// Arriving from the PC's QR code: ?pc=<address>&pair=<code>
(function readLinkParams() {
  const q = new URLSearchParams(location.search);
  const pc = (q.get('pc') || '').replace(/\/+$/, '');
  if (pc && pc !== location.origin) localStorage.setItem('genesis-pc', pc);
  const pair = (q.get('pair') || '').replace(/\D/g, '').slice(0, 6);
  if (pair) { const el = document.getElementById('pairCode'); if (el) el.value = pair; }
})();
function pcBase() {
  const saved = (localStorage.getItem('genesis-pc') || '').replace(/\/+$/, '');
  return saved && saved !== location.origin ? saved : '';
}

async function api(path, opts = {}) {
  const res = await fetch(pcBase() + path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(store.token ? { Authorization: 'Bearer ' + store.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Error ' + res.status));
  return data;
}
function esc(s) { const d = document.createElement('div'); d.textContent = String(s || ''); return d.innerHTML; }
async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function speak(text) {
  try {
    const clean = String(text || '').replace(/[#>*_`-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200);
    if (!clean || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(clean);
    u.rate = 1.02;
    speechSynthesis.speak(u);
  } catch (_) { /* ignore */ }
}

// ── Navigation ────────────────────────────────────────────────────────────
function goto(tab) {
  document.querySelectorAll('.tabbar button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tabpane').forEach((p) => p.classList.add('hidden'));
  const pane = $('tab-' + tab);
  if (pane) pane.classList.remove('hidden');
  closeDrawer();
  if (tab === 'projects') refreshProjects();
  if (tab === 'pc') { refreshPc(); }
  if (tab === 'connection') refreshConnection();
  if (tab === 'chat') loadChat();
}
document.querySelectorAll('.tabbar button[data-tab]').forEach((b) => b.addEventListener('click', () => goto(b.dataset.tab)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => goto(b.dataset.goto)));
function openDrawer() { $('drawer').classList.remove('hidden'); void refreshThreads(); }
function closeDrawer() { $('drawer').classList.add('hidden'); }
$('menuBtn').addEventListener('click', openDrawer);
$('threadsBtn').addEventListener('click', openDrawer);
$('drawerClose').addEventListener('click', closeDrawer);
$('drawerBackdrop').addEventListener('click', closeDrawer);
$('voiceQuickBtn').addEventListener('click', () => goto('voice'));

// ── Pairing / boot ────────────────────────────────────────────────────────
function showApp(on) {
  $('pairView').classList.toggle('hidden', on);
  $('appView').classList.toggle('hidden', !on);
  if (!on) $('connState').textContent = 'Not paired';
}
async function boot() {
  clearInterval(pcTimer);
  if (!store.token) { showApp(false); return; }
  try {
    meInfo = await api('/api/me');
    showApp(true);
    const name = meInfo.pcName || 'your PC';
    $('connState').textContent = 'Connected to ' + name;
    $('drawerPcName').textContent = '🖥 ' + name;
    await refreshThreads();
    await refreshPcStatusLight();
    startConfirmPolling();
  } catch (_) { store.token = ''; showApp(false); }
}
async function refreshPcStatusLight() {
  try {
    pcInfo = await api('/api/pc/status');
    const name = pcInfo.pcName || 'your PC';
    $('connState').textContent = 'Connected to ' + name;
    $('drawerPcName').textContent = '🖥 ' + name;
  } catch (_) { $('connState').textContent = 'PC link lost — check Wi-Fi'; }
}
$('pairBtn').addEventListener('click', async () => {
  $('pairError').textContent = '';
  try {
    const data = await api('/api/pair', {
      method: 'POST',
      body: { code: $('pairCode').value, username: $('pairUser').value, password: $('pairPass').value, deviceName: $('pairName').value || navigator.userAgent.slice(0, 40) },
    });
    store.token = data.token;
    await boot();
  } catch (e) { $('pairError').textContent = e.message; }
});
function unpair() { store.token = ''; localStorage.removeItem('genesis-pc'); stopVoice(); location.reload(); }
$('unpairBtn').addEventListener('click', unpair);
$('unpairBtn2').addEventListener('click', unpair);

// ── Threads ───────────────────────────────────────────────────────────────
async function refreshThreads() {
  try {
    const data = await api('/api/chats');
    const chats = data.chats || [];
    const sel = $('chatSelect');
    sel.innerHTML = chats.length
      ? chats.map((c) => `<option value="${esc(c.id)}">${esc(c.title || 'Thread')}</option>`).join('')
      : '<option value="">No chats yet</option>';
    if (currentChatId && chats.some((c) => c.id === currentChatId)) sel.value = currentChatId;
    else if (chats.length) currentChatId = chats[0].id;
    $('threadList').innerHTML = chats.length ? chats.map((c) => `
      <div class="thread-row ${c.id === currentChatId ? 'active' : ''}">
        <button type="button" class="thread-open" data-thread="${esc(c.id)}"><strong>${esc(c.title || 'Thread')}</strong><small>${esc(c.preview || '')}</small></button>
        <button type="button" class="thread-act" data-rename="${esc(c.id)}" aria-label="Rename">✎</button>
        <button type="button" class="thread-act danger" data-del="${esc(c.id)}" aria-label="Delete">🗑</button>
      </div>`).join('') : '<p class="hint">No chats yet. Start one below.</p>';
    $('threadList').querySelectorAll('[data-thread]').forEach((b) => b.addEventListener('click', () => { currentChatId = b.dataset.thread; closeDrawer(); void loadChat(); }));
    $('threadList').querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', async () => {
      const title = prompt('Rename this chat:');
      if (!title) return;
      try { await api('/api/chats/' + encodeURIComponent(b.dataset.rename), { method: 'PATCH', body: { title } }); await refreshThreads(); }
      catch (e) { alert(e.message); }
    }));
    $('threadList').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Delete this chat?')) return;
      try {
        await api('/api/chats/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' });
        if (currentChatId === b.dataset.del) currentChatId = '';
        await refreshThreads(); await loadChat();
      } catch (e) { alert(e.message); }
    }));
    if (currentChatId) await loadChat();
  } catch (_) { /* ignore */ }
}
async function loadChat() {
  if (!currentChatId) { $('messages').innerHTML = '<div class="msg assistant">Hi, I’m Genesis. Ask me anything — or tap 🎙 in Voice to talk.</div>'; return; }
  try {
    const chat = await api('/api/chats/' + encodeURIComponent(currentChatId));
    const box = $('messages');
    const msgs = (chat.messages || []).filter((m) => m.content || m.streaming);
    box.innerHTML = msgs.length ? msgs.map((m) => {
      const copy = m.role === 'assistant' && m.content && !m.streaming
        ? `<button type="button" class="msg-copy" data-copy="${esc(m.content)}">Copy</button>` : '';
      return `<div class="msg ${esc(m.role)} ${m.streaming ? 'streaming' : ''}">${esc(m.content || '…')}${copy}</div>`;
    }).join('') : '<div class="msg assistant">Hi, I’m Genesis. Ask me anything.</div>';
    box.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }
      catch (_) { b.textContent = 'Select text to copy'; }
    }));
    box.scrollTop = box.scrollHeight;
    const last = msgs[msgs.length - 1];
    clearTimeout(pollTimer);
    if (last && last.role === 'assistant' && last.streaming) pollTimer = setTimeout(loadChat, 1500);
  } catch (_) { /* ignore */ }
}
async function newChat() {
  const c = await api('/api/chats', { method: 'POST', body: {} });
  currentChatId = c.chat ? c.chat.id : c.id;
  await refreshThreads();
  closeDrawer();
  goto('chat');
}
$('newChatBtn').addEventListener('click', () => newChat().catch((e) => alert(e.message)));
$('newChatBtn2').addEventListener('click', () => newChat().catch((e) => alert(e.message)));
$('chatSelect').addEventListener('change', () => { currentChatId = $('chatSelect').value; loadChat(); });

async function sendText(text) {
  if (!currentChatId) { const c = await api('/api/chats', { method: 'POST', body: {} }); currentChatId = c.chat ? c.chat.id : c.id; await refreshThreads(); }
  const r = await api('/api/chats/' + encodeURIComponent(currentChatId) + '/messages', { method: 'POST', body: { text } });
  if (r.error) throw new Error(r.error);
  await loadChat();
  return r;
}
$('sendForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('msgInput').value.trim();
  if (!text) return;
  $('msgInput').value = '';
  try { await sendText(text); } catch (err) { alert(err.message); }
});

// Confirmations (tool approvals requested by chats sent from this phone)
function startConfirmPolling() {
  clearInterval(confirmTimer);
  confirmTimer = setInterval(async () => {
    try {
      const data = await api('/api/confirms');
      const bar = $('confirmBar');
      const c = (data.confirms || [])[0];
      if (!c) { bar.classList.add('hidden'); return; }
      bar.classList.remove('hidden');
      bar.innerHTML = `<strong>Genesis wants to:</strong> ${esc(c.label || c.name)}<br><span>${esc(c.summary || '')}</span><div class="row"><button type="button" id="confYes">Approve</button><button type="button" id="confNo">Deny</button></div>`;
      $('confYes').onclick = () => resolveConfirm(c.key, true);
      $('confNo').onclick = () => resolveConfirm(c.key, false);
    } catch (_) { /* ignore */ }
  }, 2000);
}
async function resolveConfirm(key, approved) {
  try { await api('/api/confirms/' + encodeURIComponent(key), { method: 'POST', body: { approved } }); }
  catch (e) { alert(e.message); }
  $('confirmBar').classList.add('hidden');
}

// ── Voice (record → transcribe on the PC → chat → spoken reply) ───────────
let voiceStream = null;
let voiceRecorder = null;
let voiceChunks = [];
let voiceBusy = false;
let handsFree = true;
function voiceState(text, hint) {
  $('voicePhase').textContent = text;
  if (hint !== undefined) $('voiceHint').textContent = hint;
  $('voiceOrb').className = 'voice-orb-big' + (voiceRecorder ? ' live' : '');
  $('voiceTalkBtn').textContent = voiceRecorder ? 'Stop & send' : 'Start talking';
}
function addVoiceTurn(role, text) {
  const host = $('voiceTranscript');
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  el.textContent = text;
  host.appendChild(el);
  host.scrollTop = host.scrollHeight;
}
async function startRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Voice recording is not supported in this browser.');
  }
  voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  voiceChunks = [];
  voiceRecorder = new MediaRecorder(voiceStream);
  voiceRecorder.ondataavailable = (e) => { if (e.data.size) voiceChunks.push(e.data); };
  voiceRecorder.onstop = () => finishVoiceTurn();
  voiceRecorder.start();
  voiceState('Listening…', 'Speak now, then tap Stop & send.');
}
async function finishVoiceTurn() {
  if (voiceStream) { voiceStream.getTracks().forEach((t) => t.stop()); voiceStream = null; }
  const rec = voiceRecorder; voiceRecorder = null;
  if (!rec) return;
  const mimeType = rec.mimeType || 'audio/webm';
  const blob = new Blob(voiceChunks, { type: mimeType });
  voiceChunks = [];
  voiceState('Thinking…', 'Transcribing on your PC and answering…');
  try {
    const data = await api('/api/voice/transcribe', { method: 'POST', body: { audio: await blobToBase64(blob), mimeType } });
    const heard = (data.text || '').trim();
    if (!heard) { voiceState('I didn’t catch that', 'Tap Start talking and try again.'); return; }
    addVoiceTurn('user', heard);
    await sendText(heard);
    // Speak the newest assistant reply, then keep listening hands-free.
    let reply = '';
    for (let i = 0; i < 20 && !reply; i++) {
      await new Promise((r) => setTimeout(r, 1200));
      const chat = await api('/api/chats/' + encodeURIComponent(currentChatId));
      const last = [...(chat.messages || [])].reverse().find((m) => m.role === 'assistant');
      if (last && !last.streaming && last.content) reply = last.content;
    }
    if (reply) { addVoiceTurn('assistant', reply); speak(reply); $('voiceInterruptBtn').disabled = false; voiceState('Genesis is speaking', 'Tap Interrupt to speak over the reply.'); }
    else voiceState('Ready', 'Tap Start talking to continue the conversation.');
  } catch (e) {
    voiceState('Voice needs attention', e.message);
  }
  if (handsFree && !voiceRecorder && !voiceBusy) {
    voiceBusy = true;
    setTimeout(async () => { voiceBusy = false; if (!voiceRecorder && !$('tab-voice').classList.contains('hidden')) startRecording().catch(() => {}); }, 2600);
  }
}
function stopVoice() {
  if (voiceRecorder) { const r = voiceRecorder; voiceRecorder = null; r.onstop = null; try { r.stop(); } catch (_) { /* ignore */ } }
  if (voiceStream) { voiceStream.getTracks().forEach((t) => t.stop()); voiceStream = null; }
  try { speechSynthesis.cancel(); } catch (_) { /* ignore */ }
  $('voiceInterruptBtn').disabled = true;
}
$('voiceTalkBtn').addEventListener('click', async () => {
  try {
    if (voiceRecorder) { voiceRecorder.stop(); return; }
    try { speechSynthesis.cancel(); } catch (_) { /* ignore */ }
    await startRecording();
  } catch (e) { voiceState('Voice needs attention', e.message); }
});
$('voiceInterruptBtn').addEventListener('click', async () => {
  try { speechSynthesis.cancel(); } catch (_) { /* ignore */ }
  $('voiceInterruptBtn').disabled = true;
  voiceState('Listening…', 'You interrupted — speak now.');
  await startRecording().catch(() => {});
});

// ── Dictation into the composer ───────────────────────────────────────────
$('dictateBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try {
    if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined') throw new Error('Dictation is not supported in this browser.');
    btn.textContent = '⏹';
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      btn.textContent = '🎙';
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const data = await api('/api/voice/transcribe', { method: 'POST', body: { audio: await blobToBase64(blob), mimeType: rec.mimeType || 'audio/webm' } });
        $('msgInput').value = (($('msgInput').value + ' ' + (data.text || '')).trim());
        $('msgInput').focus();
      } catch (err) { alert(err.message); }
    };
    rec.start();
    setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, 6000);
    btn.onclick = () => { if (rec.state !== 'inactive') rec.stop(); };
  } catch (err) { btn.textContent = '🎙'; alert(err.message); }
});

// ── Projects ──────────────────────────────────────────────────────────────
async function refreshProjects() {
  $('projectFiles').classList.add('hidden');
  $('fileViewer').classList.add('hidden');
  $('projectList').classList.remove('hidden');
  const box = $('projectList');
  box.innerHTML = '<p class="hint">Loading projects…</p>';
  try {
    const data = await api('/api/projects');
    const projects = data.projects || [];
    box.innerHTML = projects.length ? projects.map((p) =>
      `<button type="button" class="item project-item" data-project="${esc(p.id)}" data-name="${esc(p.name)}"><strong>📁 ${esc(p.name)}</strong><small>${esc(p.location || '')}</small></button>`).join('')
      : '<p class="hint">No Code Studio projects yet. Add one on the PC in Genesis → Projects.</p>';
    box.querySelectorAll('[data-project]').forEach((b) => b.addEventListener('click', () => openProject(b.dataset.project, b.dataset.name)));
  } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}
async function openProject(id, name, parent = '') {
  currentProject = { id, name };
  currentParent = parent;
  $('projectList').classList.add('hidden');
  $('fileViewer').classList.add('hidden');
  $('projectFiles').classList.remove('hidden');
  $('projTitle').textContent = name;
  const box = $('fileList');
  box.innerHTML = '<p class="hint">Loading files…</p>';
  try {
    const data = await api('/api/projects/' + encodeURIComponent(id) + '/files' + (parent ? '?parent=' + encodeURIComponent(parent) : ''));
    const files = data.files || [];
    box.innerHTML = (parent ? `<button type="button" class="item" id="upBtn">⬆ Parent folder</button>` : '')
      + (files.length ? files.map((f) =>
        `<button type="button" class="item file-item" data-entry="${esc(f.id)}" data-kind="${esc(f.kind)}" data-name="${esc(f.name)}"><strong>${f.kind === 'directory' ? '📁' : '📄'} ${esc(f.name)}</strong>${f.relative ? `<small>${esc(f.relative)}</small>` : ''}</button>`).join('')
        : '<p class="hint">This folder is empty.</p>');
    const up = $('upBtn');
    if (up) up.addEventListener('click', async () => {
      // Parent navigation is handled by re-opening with no parent (top level).
      await openProject(id, name, '');
    });
    box.querySelectorAll('[data-entry]').forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.kind === 'directory') await openProject(id, name, b.dataset.entry);
      else await openFile(id, b.dataset.entry, b.dataset.name);
    }));
  } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}
async function openFile(projectId, entryId, name) {
  try {
    const file = await api('/api/projects/' + encodeURIComponent(projectId) + '/file?entry=' + encodeURIComponent(entryId));
    $('projectFiles').classList.add('hidden');
    $('fileViewer').classList.remove('hidden');
    $('fileTitle').textContent = name;
    currentFileText = file.text || '';
    $('fileContent').textContent = currentFileText;
  } catch (e) { alert(e.message); }
}
$('projBackBtn').addEventListener('click', () => refreshProjects());
$('fileBackBtn').addEventListener('click', () => { $('fileViewer').classList.add('hidden'); $('projectFiles').classList.remove('hidden'); });
$('fileCopyBtn').addEventListener('click', async (e) => {
  try { await navigator.clipboard.writeText(currentFileText); e.currentTarget.textContent = 'Copied ✓'; setTimeout(() => { e.currentTarget.textContent = 'Copy'; }, 1500); }
  catch (_) { e.currentTarget.textContent = 'Select text'; }
});

// ── This PC ───────────────────────────────────────────────────────────────
async function refreshPc() {
  clearInterval(pcTimer);
  const render = async () => {
    try {
      pcInfo = await api('/api/pc/status');
      const t = pcInfo.telemetry || {};
      const name = pcInfo.pcName || (t.system && t.system.hostname) || 'This PC';
      $('pcNameTitle').textContent = name;
      $('pcSub').textContent = 'Live from your computer · Genesis AI v' + (pcInfo.version || '');
      const cpu = t.cpu ? Math.round(t.cpu.load) + '%' : '—';
      const mem = t.memory ? Math.round(t.memory.percent) + '%' : '—';
      const bat = t.battery && t.battery.has ? t.battery.percent + '%' : 'Plugged in';
      const net = t.network ? (t.network.ssid || t.network.iface || 'Network') : '—';
      const netSub = t.network ? '↓ ' + fmtRate(t.network.down) + ' · ↑ ' + fmtRate(t.network.up) : '';
      $('pcStats').innerHTML = `<div><b>${cpu}</b><span>CPU</span></div><div><b>${mem}</b><span>Memory</span></div><div><b>${esc(String(bat))}</b><span>Battery</span></div><div><b>${esc(String(net))}</b><span>${esc(netSub || 'Network')}</span></div>`;
    } catch (_) { /* keep last */ }
  };
  await render();
  pcTimer = setInterval(render, 6000);
}
function fmtRate(n) {
  n = Number(n) || 0;
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB/s';
  if (n >= 1024) return Math.round(n / 1024) + ' KB/s';
  return n + ' B/s';
}
document.querySelectorAll('[data-pc]').forEach((b) => b.addEventListener('click', async () => {
  const action = b.dataset.pc;
  const danger = ['shutdown', 'restart', 'sleep', 'lock'].includes(action);
  if (danger && !confirm('Are you sure you want to ' + action + ' the PC?')) return;
  $('pcMsg').textContent = 'Working…';
  try {
    const r = await api('/api/pc/power', { method: 'POST', body: { action, confirm: true } });
    $('pcMsg').textContent = r.summary || (r.ok ? 'Done.' : (r.error || 'Done.'));
  } catch (e) { $('pcMsg').textContent = e.message; }
}));
$('screenshotBtn').addEventListener('click', async () => {
  try {
    const r = await api('/api/pc/screenshot');
    const img = $('screenshotImg');
    img.src = r.image || '';
    img.classList.toggle('hidden', !r.image);
  } catch (e) { $('pcMsg').textContent = e.message; }
});
$('cmdBtn').addEventListener('click', async () => {
  const command = $('cmdInput').value.trim();
  if (!command) return;
  if (!confirm('Run this command on the PC?\n' + command)) return;
  $('pcMsg').textContent = 'Running…';
  try {
    const r = await api('/api/pc/command', { method: 'POST', body: { command, confirm: true } });
    $('pcMsg').textContent = (r.stdout || r.stderr || (r.ok ? 'Done.' : 'Failed.')).slice(0, 600);
  } catch (e) { $('pcMsg').textContent = e.message; }
});
$('clipFromPc').addEventListener('click', async () => {
  try {
    const data = await api('/api/clipboard');
    $('clipText').value = data.text || '';
    try { await navigator.clipboard.writeText(data.text || ''); $('pcMsg').textContent = 'Copied the PC clipboard to this phone.'; }
    catch (_) { $('pcMsg').textContent = 'PC clipboard is in the box above — copy it manually.'; }
  } catch (e) { $('pcMsg').textContent = e.message; }
});
$('clipToPc').addEventListener('click', async () => {
  try {
    await api('/api/clipboard', { method: 'POST', body: { text: $('clipText').value } });
    $('pcMsg').textContent = 'Sent to the PC clipboard — paste it anywhere on the PC.';
  } catch (e) { $('pcMsg').textContent = e.message; }
});

// Screen mirroring
$('watchPcBtn').addEventListener('click', () => {
  const img = $('pcScreen');
  if (!img.classList.contains('hidden')) { img.src = ''; img.classList.add('hidden'); $('watchPcBtn').textContent = 'Watch PC screen'; return; }
  img.src = pcBase() + '/api/screen/stream?token=' + encodeURIComponent(store.token);
  img.classList.remove('hidden');
  $('watchPcBtn').textContent = 'Stop watching';
});
let mirrorStream = null;
let mirrorTimer = null;
$('mirrorBtn').addEventListener('click', async () => {
  if (mirrorStream) {
    mirrorStream.getTracks().forEach((t) => t.stop());
    mirrorStream = null; clearInterval(mirrorTimer);
    $('mirrorBtn').textContent = 'Mirror this phone screen';
    $('mirrorState').textContent = 'Phone screen mirroring stopped.';
    return;
  }
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('Screen sharing is not available in this browser.');
    mirrorStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const video = document.createElement('video');
    video.srcObject = mirrorStream; video.muted = true;
    await video.play();
    const canvas = document.createElement('canvas');
    const sendFrame = async () => {
      if (!mirrorStream || !video.videoWidth) return;
      const scale = Math.min(1, 720 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      try { await api('/api/screen/phone-frame', { method: 'POST', body: { image: canvas.toDataURL('image/jpeg', 0.62) } }); } catch (_) { /* retry */ }
    };
    await sendFrame();
    mirrorTimer = setInterval(sendFrame, 1200);
    mirrorStream.getVideoTracks()[0].addEventListener('ended', () => { if (mirrorStream) $('mirrorBtn').click(); });
    $('mirrorBtn').textContent = 'Stop mirroring this phone';
    $('mirrorState').textContent = 'Your phone screen is live on the PC (Settings → Connection).';
  } catch (e) { $('mirrorState').textContent = e.message; }
});

// ── Connection ────────────────────────────────────────────────────────────
async function refreshConnection() {
  try {
    meInfo = await api('/api/me');
    pcInfo = await api('/api/pc/status');
    $('connPcName').textContent = pcInfo.pcName || 'Your PC';
    $('connStatus').textContent = 'Connected — this phone is linked to ' + (pcInfo.pcName || 'your PC') + ' over your home Wi-Fi.';
    $('connDeviceName').textContent = (meInfo.device && meInfo.device.name) || 'This phone';
    $('connVersion').textContent = pcInfo.version ? 'v' + pcInfo.version : '—';
    $('connUser').textContent = (meInfo.user && (meInfo.user.displayName || meInfo.user.username)) || '—';
    $('connSince').textContent = 'Paired ✓';
  } catch (e) {
    $('connStatus').textContent = 'Cannot reach your PC right now: ' + e.message;
  }
}
$('connCheckBtn').addEventListener('click', async () => {
  $('connMsg').textContent = 'Checking link…';
  try {
    const h = await api('/api/health');
    $('connMsg').textContent = 'Link OK — ' + (h.app || 'Genesis AI') + (h.version ? ' v' + h.version : '') + ' is reachable.';
    await refreshConnection();
  } catch (e) { $('connMsg').textContent = 'Link failed: ' + e.message; }
});
$('connRefreshBtn').addEventListener('click', () => { refreshConnection().then(() => { $('connMsg').textContent = 'Status refreshed.'; }); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
boot();
