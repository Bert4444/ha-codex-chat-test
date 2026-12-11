/* HA Codex spellchecking composer: presentation only, uses same ttyd socket. */
(() => {
  'use strict';

  const init = () => {
    if (document.getElementById('ha-codex-composer')) return;
    const bridge = window.haCodexComposerBridge;
    if (!bridge) return;

    const panel = document.createElement('section');
    panel.id = 'ha-codex-composer';
    panel.setAttribute('aria-label', 'Write a message to Codex');
    panel.innerHTML = `
      <div class="ha-codex-composer-top">
        <span class="ha-codex-composer-heading">Ask Codex</span>
        <span class="ha-codex-composer-toolbar">
          <span id="ha-codex-composer-status" class="ha-codex-composer-status" role="status">Connecting…</span>
          <button type="button" id="ha-codex-composer-toggle" aria-expanded="true">Hide</button>
        </span>
      </div>
      <div class="ha-codex-compose-area">
        <textarea id="ha-codex-message" rows="1" lang="en-GB"
          placeholder="Ask Codex anything…" aria-label="Codex message"
          spellcheck="true" autocorrect="on" autocapitalize="sentences"
          autocomplete="off" data-1p-ignore="true"></textarea>
        <button type="button" id="ha-codex-send" class="ha-codex-send" title="Send message" aria-label="Send message" disabled>↑</button>
      </div>
      <div id="ha-codex-composer-feedback" class="ha-codex-composer-error" hidden></div>
      <div class="ha-codex-composer-hint">Enter sends · Shift+Enter starts a new line · On mobile, use Send</div>`;
    document.body.appendChild(panel);

    const input = panel.querySelector('#ha-codex-message');
    const sendButton = panel.querySelector('#ha-codex-send');
    const status = panel.querySelector('#ha-codex-composer-status');
    const feedback = panel.querySelector('#ha-codex-composer-feedback');
    const toggle = panel.querySelector('#ha-codex-composer-toggle');

    // The terminal remains the approval, sign-in and working interface.
    const reader = document.createElement('section');
    reader.id = 'ha-codex-reader';
    reader.hidden = true;
    reader.setAttribute('aria-label', 'Completed Codex answers');
    const transcript = document.createElement('div');
    transcript.className = 'ha-codex-transcript';
    reader.appendChild(transcript);
    document.body.appendChild(reader);
    const viewButton = document.createElement('button');
    viewButton.type = 'button';
    viewButton.textContent = 'Answers';
    viewButton.disabled = true;
    viewButton.setAttribute('aria-pressed', 'false');
    toggle.before(viewButton);
    let autoReader = true, answerState = null, rendered = '', pendingKey = null;
    const showReader = (show, latest = false) => {
      reader.hidden = !show;
      viewButton.textContent = show ? 'Terminal' : 'Answers';
      viewButton.setAttribute('aria-pressed', String(show));
      if (show && latest) {
        const last = transcript.lastElementChild;
        if (last) reader.scrollTop += last.getBoundingClientRect().top - reader.getBoundingClientRect().top - 18;
      }
    };
    viewButton.addEventListener('click', () => {
      if (!reader.hidden) {
        autoReader = false;
        showReader(false);
      } else if (answerState && answerState.available && !answerState.busy) {
        autoReader = true;
        showReader(true, true);
      }
    });
    const onReaderSend = () => {
      pendingKey = answerState ? answerState.key : '';
      autoReader = true;
      showReader(false);
      viewButton.disabled = true;
    };
    // Format only via text nodes, never interpret model output as HTML.
    const inline = (parent, value) => {
      const pattern = /(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g;
      let offset = 0;
      for (const match of value.matchAll(pattern)) {
        parent.append(document.createTextNode(value.slice(offset, match.index)));
        const strong = match[0].startsWith('**');
        const el = document.createElement(strong ? 'strong' : 'code');
        el.textContent = match[0].slice(strong ? 2 : 1, strong ? -2 : -1);
        parent.appendChild(el);
        offset = match.index + match[0].length;
      }
      parent.append(document.createTextNode(value.slice(offset)));
    };
    const format = (parent, value) => {
      let code = null, list = null, para = null;
      for (const line of value.split('\n')) {
        if (/^\s*\x60{3}/.test(line)) {
          if (code) code = null;
          else {
            const pre = document.createElement('pre');
            code = document.createElement('code');
            pre.appendChild(code);
            parent.appendChild(pre);
          }
          list = para = null;
          continue;
        }
        if (code) { code.append(document.createTextNode(line + '\n')); continue; }
        if (!line.trim()) { list = para = null; continue; }
        const heading = line.match(/^(#{1,6})\s+(.+)$/);
        const bullet = line.match(/^\s*([-*+]|\d+[.)])\s+(.+)$/);
        if (heading) {
          const el = document.createElement(heading[1].length <= 2 ? 'h2' : 'h3');
          inline(el, heading[2]);
          parent.appendChild(el);
          list = para = null;
        } else if (bullet) {
          const tag = /^\d/.test(bullet[1]) ? 'OL' : 'UL';
          if (!list || list.tagName !== tag) {
            list = document.createElement(tag.toLowerCase());
            if (tag === 'OL') list.start = parseInt(bullet[1], 10);
            parent.appendChild(list);
          }
          const li = document.createElement('li');
          inline(li, bullet[2]);
          list.appendChild(li);
          para = null;
        } else {
          list = null;
          if (!para) {
            para = document.createElement('p');
            parent.appendChild(para);
          } else para.append(document.createTextNode('\n'));
          inline(para, line);
        }
      }
    };
    const renderAnswers = (messages) => {
      const oldTop = reader.scrollTop;
      const frag = document.createDocumentFragment();
      for (const msg of messages) {
        if (!msg || typeof msg.text !== 'string' || !['user','assistant'].includes(msg.role)) continue;
        const el = document.createElement('article');
        el.className = 'ha-codex-answer ' + msg.role;
        if (msg.role === 'user') el.textContent = msg.text;
        else format(el, msg.text);
        frag.appendChild(el);
      }
      transcript.replaceChildren(frag);
      reader.scrollTop = oldTop;
    };
    let readerPolling = false;
    const pollAnswers = async () => {
      if (readerPolling || document.hidden) return;
      readerPolling = true;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 7000);
      try {
        const response = await fetch(new URL('ha-codex-answers', location.href), {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal
        });
        if (!response.ok) throw new Error('Reader unavailable');
        const data = await response.json();
        if (!Array.isArray(data.messages)) throw new Error('Invalid reader response');
        const prior = answerState;
        answerState = data;
        const waiting = pendingKey !== null && data.key === pendingKey;
        if (pendingKey !== null && !waiting && data.key && !data.busy) pendingKey = null;
        if (prior && prior.busy && !data.busy && !data.success) pendingKey = null;
        viewButton.disabled = !data.available || data.busy;
        if (!data.available || data.busy || waiting || (!data.success && prior && prior.busy)) showReader(false);
        const next = JSON.stringify(data.messages);
        if (next !== rendered) {
          renderAnswers(data.messages);
          rendered = next;
        }
        if (autoReader && data.available && !data.busy && data.success && !waiting &&
            (!prior || prior.key !== data.key || prior.busy || !prior.available)) {
          showReader(true, true);
        }
      } catch (_) {
        answerState = null;
        viewButton.disabled = true;
        showReader(false);
      } finally {
        window.clearTimeout(timeout);
        readerPolling = false;
      }
    };
    const answerTimer = window.setInterval(pollAnswers, 2000);
    window.addEventListener('pagehide', () => window.clearInterval(answerTimer), { once: true });
    document.addEventListener('visibilitychange', pollAnswers);
    pollAnswers();

    const mobileKeyboard = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

    // The existing xterm page resizes when the panel height changes. This
    // keeps terminal output visible above the composer, including on mobile.
    let previousHeight = 0;
    const fit = () => {
      const height = Math.ceil(panel.getBoundingClientRect().height);
      if (height !== previousHeight) {
        previousHeight = height;
        document.documentElement.style.setProperty('--ha-codex-composer-h', height + 'px');
        window.dispatchEvent(new Event('resize'));
      }
    };
    // On touchscreen devices, swipe the terminal itself rather than dragging
    // the separate history rail. ttyd/xterm still owns scrolling and TUI input:
    // synthetic wheel events follow the same route as the existing rail.
    const enableTerminalSwipe = () => {
      if (!window.matchMedia || !window.matchMedia('(pointer: coarse)').matches) return;
      const terminal = document.getElementById('terminal-container');
      if (!terminal || terminal.dataset.haCodexTouchScroll === 'true') return;
      terminal.dataset.haCodexTouchScroll = 'true';
      let tracking = false;
      let scrolling = false;
      let startX = 0;
      let startY = 0;
      let lastY = 0;

      terminal.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1) {
          tracking = false;
          return;
        }
        const touch = event.touches[0];
        tracking = true;
        scrolling = false;
        startX = touch.clientX;
        startY = touch.clientY;
        lastY = startY;
      }, { passive: true, capture: true });

      terminal.addEventListener('touchmove', (event) => {
        if (!tracking || event.touches.length !== 1) return;
        const touch = event.touches[0];
        const totalY = touch.clientY - startY;
        const totalX = touch.clientX - startX;
        if (!scrolling) {
          if (Math.abs(totalY) < 7 || Math.abs(totalY) <= Math.abs(totalX)) return;
          scrolling = true;
        }
        const term = window.term;
        if (!term || !term.element) return;
        const delta = lastY - touch.clientY;
        lastY = touch.clientY;
        event.preventDefault();
        event.stopPropagation();
        if (Math.abs(delta) < 0.5) return;
        term.element.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaMode: 0,
          deltaY: delta * 4,
          clientX: touch.clientX,
          clientY: touch.clientY,
        }));
      }, { passive: false, capture: true });

      const endSwipe = () => {
        tracking = false;
        scrolling = false;
      };
      terminal.addEventListener('touchend', endSwipe, { passive: true, capture: true });
      terminal.addEventListener('touchcancel', endSwipe, { passive: true, capture: true });
    };
    enableTerminalSwipe();
    document.body.classList.add('ha-codex-composer-enabled');
    if (window.ResizeObserver) new ResizeObserver(fit).observe(panel);
    window.addEventListener('resize', fit);

    const refresh = () => {
      const ready = bridge.ready();
      status.textContent = ready ? 'Connected' : 'Disconnected';
      sendButton.disabled = !ready || !input.value.trim();
    };
    bridge.subscribe(refresh);
    const pulse = window.setInterval(refresh, 1500);
    window.addEventListener('pagehide', () => window.clearInterval(pulse), { once: true });
    const sizeInput = () => {
      input.style.height = 'auto';
      const height = Math.min(180, Math.max(48, input.scrollHeight));
      input.style.height = height + 'px';
      input.style.overflowY = input.scrollHeight > 180 ? 'auto' : 'hidden';
    };
    input.addEventListener('input', () => {
      feedback.hidden = true;
      sizeInput();
      refresh();
    });

    const send = () => {
      const message = input.value;
      if (!message.trim()) return;
      try {
        if (!bridge.send(message)) return;
        onReaderSend();
        input.value = '';
        sizeInput();
        feedback.hidden = true;
        refresh();
        fit();
        // Do not steal focus from a phone's keyboard after pressing Send.
      } catch (error) {
        feedback.textContent = error.message || 'Could not send. Your message is still here.';
        feedback.hidden = false;
        refresh();
      }
    };
    sendButton.addEventListener('click', send);
    input.addEventListener('keydown', (event) => {
      // IME composition and mobile keyboard Enter should not submit a prompt.
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && !mobileKeyboard && !event.shiftKey) {
        event.preventDefault();
        send();
      }
    });
    toggle.addEventListener('click', () => {
      const collapsed = document.body.classList.toggle('ha-codex-composer-collapsed');
      toggle.textContent = collapsed ? 'Show' : 'Hide';
      toggle.setAttribute('aria-expanded', String(!collapsed));
      fit();
    });
    // The stored add-on setting may still be 14px after an update.
    // Only increase small fonts on phones; preserve larger font choices.
    let attempts = 0;
    const updateMobileFont = () => {
      const term = window.term;
      if (!term || !term.options) return false;
      if (window.matchMedia && window.matchMedia('(max-width: 600px)').matches
          && Number(term.options.fontSize) < 16) {
        term.options.fontSize = 16;
        window.dispatchEvent(new Event('resize'));
      }
      return true;
    };
    const fontRetry = window.setInterval(() => {
      attempts += 1;
      if (updateMobileFont() || attempts >= 80) window.clearInterval(fontRetry);
    }, 125);
    window.addEventListener('pagehide', () => window.clearInterval(fontRetry), { once: true });
    updateMobileFont();
    sizeInput();
    refresh();
    fit();
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
