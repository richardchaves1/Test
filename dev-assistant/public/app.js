'use strict';

(() => {
  const STORE_KEY = 'devguide:v1';
  const CODE_KEY = 'devguide:access-code';

  const $ = (id) => document.getElementById(id);
  const messagesEl = $('messages');
  const emptyState = $('emptyState');
  const input = $('input');
  const sendBtn = $('sendBtn');
  const composer = $('composer');
  const profileForm = $('profileForm');
  const profilePanel = $('profilePanel');
  const profileToggle = $('profileToggle');

  // api: exact message objects exchanged with the API (needed to continue the conversation)
  // display: what the user sees, one entry per turn
  let state = load();
  let busy = false;
  let requiresAccessCode = false;

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY));
      if (saved && Array.isArray(saved.api) && Array.isArray(saved.display)) {
        return { api: saved.api, display: saved.display, profile: saved.profile || {} };
      }
    } catch { /* ignore */ }
    return { api: [], display: [], profile: {} };
  }
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch {
      // Storage full (long research chats can be large): keep the profile, drop old turns.
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({ api: [], display: [], profile: state.profile }));
      } catch { /* ignore */ }
    }
  }

  // ---------- rendering ----------
  function renderMarkdown(md) {
    if (window.marked && window.DOMPurify) {
      return window.DOMPurify.sanitize(window.marked.parse(md, { gfm: true, breaks: false }));
    }
    const div = document.createElement('div');
    div.textContent = md;
    return `<p style="white-space:pre-wrap">${div.innerHTML}</p>`;
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  function addMessage(entry) {
    emptyState.hidden = true;
    const wrap = document.createElement('div');
    wrap.className = `msg ${entry.role}`;
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    wrap.appendChild(bubble);
    messagesEl.appendChild(wrap);
    const view = { bubble, body: null, statusEl: null, sourcesEl: null };
    if (entry.role === 'user') {
      bubble.textContent = entry.text;
    } else {
      view.statusEl = document.createElement('div');
      view.statusEl.className = 'status idle';
      view.statusEl.hidden = true;
      view.body = document.createElement('div');
      view.body.className = 'body';
      bubble.append(view.statusEl, view.body);
      updateAssistant(view, entry);
    }
    return view;
  }

  function updateAssistant(view, entry) {
    view.body.innerHTML = renderMarkdown(entry.text || '');
    for (const a of view.body.querySelectorAll('a[href]')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    if (entry.sources && entry.sources.length) {
      if (!view.sourcesEl) {
        view.sourcesEl = document.createElement('div');
        view.sourcesEl.className = 'sources';
        view.bubble.appendChild(view.sourcesEl);
      }
      view.sourcesEl.innerHTML = '<h4>Sources</h4>';
      const ol = document.createElement('ol');
      for (const s of entry.sources) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = s.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = s.title || s.url;
        const host = document.createElement('span');
        host.className = 'host';
        host.textContent = ` — ${hostOf(s.url)}`;
        li.append(a, host);
        ol.appendChild(li);
      }
      view.sourcesEl.appendChild(ol);
    }
    for (const old of view.bubble.querySelectorAll('.notice')) old.remove();
    for (const n of entry.notices || []) {
      const p = document.createElement('p');
      p.className = `notice${n.error ? ' error' : ''}`;
      p.textContent = n.text;
      view.bubble.appendChild(p);
    }
  }

  function setStatus(view, text) {
    if (!text) {
      view.statusEl.hidden = true;
      view.statusEl.classList.add('idle');
      return;
    }
    view.statusEl.hidden = false;
    view.statusEl.classList.remove('idle');
    view.statusEl.textContent = text;
  }

  function renderAll() {
    for (const el of messagesEl.querySelectorAll('.msg')) el.remove();
    emptyState.hidden = state.display.length > 0;
    for (const entry of state.display) addMessage(entry);
    scrollToEnd(true);
  }

  function scrollToEnd(force) {
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 160;
    if (force || nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  // ---------- profile ----------
  function fillProfile() {
    for (const el of profileForm.elements) {
      if (el.name) el.value = state.profile[el.name] || '';
    }
  }
  let savedTimer;
  profileForm.addEventListener('input', () => {
    const data = {};
    for (const el of profileForm.elements) if (el.name) data[el.name] = el.value;
    state.profile = data;
    save();
    $('profileSaved').textContent = 'Saved';
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { $('profileSaved').textContent = ''; }, 1200);
  });
  profileForm.addEventListener('submit', (e) => e.preventDefault());
  profileToggle.addEventListener('click', () => {
    const open = profilePanel.classList.toggle('open');
    profileToggle.setAttribute('aria-expanded', String(open));
    profileToggle.textContent = open ? 'Close' : 'Project';
  });

  // ---------- chat ----------
  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(pointer: fine)').matches) {
      e.preventDefault();
      composer.requestSubmit();
    }
  });
  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    send(input.value);
  });
  $('starters').addEventListener('click', (e) => {
    if (e.target.closest('button')) send(e.target.closest('button').textContent);
  });
  $('newChat').addEventListener('click', () => {
    if (busy) return;
    if (state.display.length && !confirm('Start a new chat? The current conversation will be cleared.')) return;
    state.api = [];
    state.display = [];
    save();
    renderAll();
    input.focus();
  });

  function accessCode() {
    if (!requiresAccessCode) return '';
    let code = '';
    try { code = localStorage.getItem(CODE_KEY) || ''; } catch { /* ignore */ }
    if (!code) {
      code = (prompt('Enter the access code for this assistant:') || '').trim();
      try { localStorage.setItem(CODE_KEY, code); } catch { /* ignore */ }
    }
    return code;
  }

  async function send(text) {
    text = (text || '').trim();
    if (!text || busy) return;
    busy = true;
    sendBtn.disabled = true;
    input.value = '';
    autosize();
    profilePanel.classList.remove('open');
    profileToggle.textContent = 'Project';

    const userEntry = { role: 'user', text };
    const reply = { role: 'assistant', text: '', sources: [], notices: [] };
    addMessage(userEntry);
    const view = addMessage(reply);
    setStatus(view, 'Thinking…');
    scrollToEnd(true);

    let appended = null;
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-access-code': accessCode() },
        body: JSON.stringify({ history: state.api, message: text, profile: state.profile }),
      });
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 401) { try { localStorage.removeItem(CODE_KEY); } catch { /* ignore */ } }
        throw new Error(err.error || `Request failed (${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let renderQueued = false;
      const queueRender = () => {
        if (renderQueued) return;
        renderQueued = true;
        requestAnimationFrame(() => {
          renderQueued = false;
          updateAssistant(view, reply);
          scrollToEnd(false);
        });
      };

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const raw = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const event = /^event: (.*)$/m.exec(raw)?.[1];
          const dataLine = /^data: (.*)$/m.exec(raw)?.[1];
          if (!event || !dataLine) continue;
          const data = JSON.parse(dataLine);
          if (event === 'text') {
            if (reply.text && !reply.text.endsWith('\n') && /^\S/.test(data.text) && view.lastWasTool) reply.text += '\n\n';
            view.lastWasTool = false;
            reply.text += data.text;
            setStatus(view, '');
            queueRender();
          } else if (event === 'status') {
            view.lastWasTool = true;
            setStatus(view, data.text);
          } else if (event === 'source') {
            reply.sources.push(data);
            queueRender();
          } else if (event === 'notice') {
            reply.notices.push({ text: data.text });
            queueRender();
          } else if (event === 'error') {
            throw new Error(data.error);
          } else if (event === 'done') {
            appended = data.appended;
          }
        }
      }
      if (!appended) throw new Error('The connection closed before the answer finished. Please try again.');

      state.api.push(...appended);
      state.display.push(userEntry, reply);
      save();
    } catch (err) {
      reply.notices.push({ text: `${err.message} Your message was not saved to this conversation — try again.`, error: true });
    } finally {
      setStatus(view, '');
      updateAssistant(view, reply);
      busy = false;
      sendBtn.disabled = false;
      scrollToEnd(false);
      input.focus();
    }
  }

  // ---------- boot ----------
  fillProfile();
  renderAll();
  fetch('/api/config')
    .then((r) => r.json())
    .then((cfg) => { requiresAccessCode = Boolean(cfg.requiresAccessCode); })
    .catch(() => {});
})();
