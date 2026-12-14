/* AI 비서실 대시보드 — 로그인 게이트 + 2탭(비서실 지시 / 에이전트 채팅방) */
(function () {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  const GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  const SESSION_KEY = "ai_office_session";
  const MODE_KEY = "ai_office_mode";
  const TURNS_KEY = "ai_office_turns";

  const POLL_OFFICE_MS = 25000;
  const POLL_ROOM_MS = 28000;
  const ALLOWED_TURNS = [4, 6, 8];

  const state = {
    session: null,
    tab: "office",
    mode: "single",
    turns: 4,
    feed: [],
    hidden: new Set(),
    ackSent: new Set(),
    timer: null,
    loading: false,
    booted: false,
  };

  const $ = (id) => document.getElementById(id);

  function isConfigured() {
    if (!RELAY_URL || !GOOGLE_CLIENT_ID) return false;
    const blob = `${RELAY_URL} ${GOOGLE_CLIENT_ID}`;
    return !/YOUR|PLACEHOLDER|example\.com|xxx/i.test(blob);
  }

  /* ---------------- 세션 (sessionStorage 에만) ---------------- */

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.token || !data.exp || data.exp < Date.now()) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  function saveSession(data) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(data));
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    state.session = null;
  }

  /* ---------------- 공통 ---------------- */

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function formatTime(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch (e) {
      const hh = String(date.getHours()).padStart(2, "0");
      const mm = String(date.getMinutes()).padStart(2, "0");
      return `${hh}:${mm}`;
    }
  }

  function agentOf(item) {
    return item && item.source === "pickle"
      ? { key: "pickle", name: "피클 AI", emoji: "🥒" }
      : { key: "muse", name: "메타 뮤즈", emoji: "🎼" };
  }

  const HEADER_RE = /^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제:\s*([\s\S]*)$/;

  function stripHeader(text) {
    const match = HEADER_RE.exec(String(text || ""));
    if (!match) return null;
    return { turn: Number(match[1]), max: Number(match[2]), topic: match[3].trim() };
  }

  function visibleText(item) {
    const parsed = stripHeader(item.message);
    return parsed ? parsed.topic : String(item.message || "");
  }

  /* ---------------- API ---------------- */

  async function api(path, opts) {
    const options = opts || {};
    const method = options.method || "GET";
    const auth = options.auth !== false;
    if (!RELAY_URL) throw new Error("RELAY_URL 이 설정되지 않았어요.");

    const headers = { Accept: "application/json" };
    if (options.body !== undefined && options.body !== null) headers["Content-Type"] = "application/json";
    if (auth && state.session && state.session.token) headers.Authorization = `Bearer ${state.session.token}`;

    let res;
    try {
      res = await fetch(RELAY_URL + path, {
        method,
        headers,
        body: options.body === undefined || options.body === null ? undefined : JSON.stringify(options.body),
      });
    } catch (e) {
      throw new Error("릴레이에 닿지 않아요. 네트워크나 RELAY_URL 을 확인해 주세요.");
    }

    if (res.status === 401 && auth) {
      handleUnauthorized();
      throw new Error("세션이 만료됐어요. 다시 로그인해 주세요.");
    }

    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }

    if (!res.ok) {
      let detail = `요청 실패(${res.status})`;
      if (data && data.detail) detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      const err = new Error(detail);
      err.status = res.status;
      err.retryAfter = res.headers.get("Retry-After");
      throw err;
    }
    return data;
  }

  function handleUnauthorized() {
    clearSession();
    stopPolling();
    state.feed = [];
    state.hidden.clear();
    state.ackSent.clear();
    showLogin("세션이 만료됐어요. 다시 로그인해 주세요.");
  }

  /* ---------------- 화면 전환 ---------------- */

  function showLogin(message) {
    $("appView").classList.add("hidden");
    $("userbox").classList.add("hidden");
    $("loginView").classList.remove("hidden");
    $("loginMsg").textContent = message || "";
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("userbox").classList.remove("hidden");
    $("userEmail").textContent = state.session ? state.session.email : "";
    applyComposerState();
    setTab(state.tab);
    startPolling();
    refresh(true);
  }

  /* ---------------- 로그인 ---------------- */

  function loadGis() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Google 로그인 스크립트를 불러오지 못했어요."));
      document.head.appendChild(script);
    });
  }

  function renderGoogleButton() {
    if (!isConfigured() || !window.google || !window.google.accounts) return;
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    google.accounts.id.renderButton($("gsiButton"), {
      type: "standard",
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "ko",
      width: 280,
    });
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    $("loginMsg").textContent = "확인 중…";
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: { id_token: response.credential },
        auth: false,
      });
      saveSession({
        token: data.session_token,
        email: data.email,
        exp: Date.now() + (data.expires_in || 86400) * 1000,
      });
      state.session = loadSession();
      $("loginMsg").textContent = "";
      showApp();
    } catch (e) {
      $("loginMsg").textContent = e.message;
    }
  }

  function logout() {
    clearSession();
    stopPolling();
    state.feed = [];
    state.hidden.clear();
    state.ackSent.clear();
    try {
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    } catch (e) {
      /* noop */
    }
    showLogin("로그아웃했어요.");
  }

  async function pingRelay() {
    const dot = $("relayDot");
    const label = $("relayStatus");
    if (!RELAY_URL) {
      dot.className = "dot bad";
      label.textContent = "config.js 의 RELAY_URL 이 비어 있어요";
      return;
    }
    if (!isConfigured()) {
      dot.className = "dot bad";
      label.textContent = "config.js 값이 아직 플레이스홀더예요";
      return;
    }
    try {
      const res = await fetch(`${RELAY_URL}/health`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("bad");
      const data = await res.json();
      dot.className = "dot ok";
      label.textContent = `릴레이 연결됨 · 대기 ${data.pending || 0}건`;
    } catch (e) {
      dot.className = "dot bad";
      label.textContent = "릴레이에 닿지 않아요 (RELAY_URL 확인)";
    }
  }

  /* ---------------- 탭 / 폴링 ---------------- */

  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "office";
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === state.tab);
    });
    $("tab-office").classList.toggle("hidden", state.tab !== "office");
    $("tab-room").classList.toggle("hidden", state.tab !== "room");
    render();
    if (state.session) {
      refresh(true);
      startPolling();
    }
  }

  function pollInterval() {
    return state.tab === "office" ? POLL_OFFICE_MS : POLL_ROOM_MS;
  }

  function startPolling() {
    stopPolling();
    state.timer = setTimeout(tick, pollInterval());
  }

  function stopPolling() {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
  }

  async function tick() {
    state.timer = null;
    if (!state.session) return;
    await refresh(true);
    if (state.session) state.timer = setTimeout(tick, pollInterval());
  }

  async function refresh(silent) {
    if (!state.session || state.loading) return;
    state.loading = true;
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      state.feed = Array.isArray(data.items) ? data.items : [];
      render();
      flushAcks();
    } catch (e) {
      if (!silent && e.status !== 401) {
        $("composerHint").textContent = `⚠️ ${e.message}`;
      }
    } finally {
      state.loading = false;
    }
  }

  /* ---------------- 확인(ack) 처리 ---------------- */

  function flushAcks() {
    const rendered = [];
    for (const item of state.feed) {
      if (item.status !== "done" || item.acked || !item.reply) continue;
      if (state.ackSent.has(item.id)) continue;
      if (!document.getElementById(`item-${item.id}`)) continue;
      rendered.push(item.id);
    }
    if (!rendered.length) return;
    rendered.forEach((id) => state.ackSent.add(id));
    api("/api/muse-chat/ack", { method: "POST", body: { ids: rendered } }).catch(() => {
      rendered.forEach((id) => state.ackSent.delete(id));
    });
  }

  /* ---------------- 렌더 ---------------- */

  function render() {
    renderOffice();
    renderRoom();
  }

  function stateChip(item) {
    if (item.status === "pending") return el("span", "chip pending", "대기 중");
    return el("span", "chip done", "답변 도착");
  }

  function meetingChip(item) {
    if (!item.meeting_id) return null;
    return el("span", "chip meeting", `회의 ${item.turn_index}/${item.max_turns}`);
  }

  function renderOffice() {
    const list = $("officeList");
    const singles = state.feed.filter((item) => !item.meeting_id);
    list.textContent = "";

    singles.slice(-40).forEach((item) => {
      const card = el("div", "card");
      card.id = `item-${item.id}`;

      const top = el("div", "card-top");
      const who = el("span", "card-who", `🎯 ${agentOf(item).name}에게`);
      const chips = el("div", "bubble-meta");
      chips.appendChild(stateChip(item));
      if (item.created_at) chips.appendChild(el("span", null, formatTime(item.created_at)));
      top.appendChild(who);
      top.appendChild(chips);

      card.appendChild(top);
      card.appendChild(el("div", "card-q", visibleText(item)));

      if (item.reply) {
        card.appendChild(el("div", `card-reply ${agentOf(item).key}`, item.reply));
        const meta = el("div", "bubble-meta");
        meta.appendChild(el("span", null, `${agentOf(item).emoji} ${agentOf(item).name}`));
        if (item.replied_at) meta.appendChild(el("span", null, formatTime(item.replied_at)));
        card.appendChild(meta);
      } else {
        card.appendChild(el("div", "card-wait", "⏳ 다음 답변을 기다려요 · 25초마다 확인"));
      }
      list.appendChild(card);
    });

    $("officeEmpty").classList.toggle("hidden", singles.length > 0);

    const banner = $("meetingBanner");
    banner.textContent = "";
    const running = new Map();
    state.feed.forEach((item) => {
      if (!item.meeting_id || item.status !== "pending") return;
      running.set(item.meeting_id, item);
    });
    if (running.size) {
      banner.classList.remove("hidden");
      const first = Array.from(running.values())[0];
      banner.appendChild(
        el(
          "span",
          null,
          `🤝 진행 중인 자동 회의 ${running.size}건 · ${visibleText(first).slice(0, 18)} ${first.turn_index}/${first.max_turns}`
        )
      );
      const go = el("button", "ghost small", "채팅방 보기");
      go.type = "button";
      go.addEventListener("click", () => setTab("room"));
      banner.appendChild(go);
    } else {
      banner.classList.add("hidden");
    }
  }

  function bubbleRow(item, text, who) {
    const row = el("div", who === "me" ? "msg-row me" : "msg-row");
    row.appendChild(el("div", `avatar ${who}`, who === "me" ? "🙂" : agentOf(item).emoji));

    const wrap = el("div", "bubble-wrap");
    if (who !== "me") wrap.appendChild(el("div", "bubble-name", agentOf(item).name));
    const bubble = el("div", `bubble ${who}`, text);
    wrap.appendChild(bubble);

    const meta = el("div", "bubble-meta");
    const chip = meetingChip(item);
    if (chip) meta.appendChild(chip);
    const time = formatTime(who === "me" ? item.created_at : item.replied_at);
    if (time) meta.appendChild(el("span", null, time));
    if (who === "me" && !item.reply) meta.appendChild(el("span", null, "전달됨"));
    wrap.appendChild(meta);

    row.appendChild(wrap);
    return row;
  }

  function relayBadge(item) {
    const waiting = item.status === "pending";
    const target = agentOf(item);
    const label = waiting
      ? `🤝 회의 ${item.turn_index}/${item.max_turns} · ${target.name.replace(" ", "")}에게 전달 중`
      : `🤝 회의 ${item.turn_index}/${item.max_turns} · ${target.name} 답변 도착`;
    return el("div", waiting ? "relay-badge wait" : "relay-badge", label);
  }

  function renderRoom() {
    const stream = $("stream");
    stream.textContent = "";
    const items = state.feed.filter((item) => !state.hidden.has(item.id));

    if (!items.length) {
      $("roomEmpty").classList.remove("hidden");
    } else {
      $("roomEmpty").classList.add("hidden");
    }

    items.forEach((item) => {
      const turn = Number(item.turn_index || 0);

      if (item.meeting_id && turn >= 2) {
        // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로만.
        stream.appendChild(relayBadge(item));
      } else {
        stream.appendChild(bubbleRow(item, visibleText(item), "me"));
      }

      if (item.reply) {
        stream.appendChild(bubbleRow(item, item.reply, agentOf(item).key));
      } else if (item.meeting_id && turn >= 2) {
        // 대기 중이면 배지가 상태를 이미 알려준다.
      } else {
        stream.appendChild(el("div", "status-line", "⏳ 다음 답변을 기다려요"));
      }
    });

    $("undoBar").classList.toggle("hidden", state.hidden.size === 0);
  }

  /* ---------------- 입력창 상태 ---------------- */

  function applyComposerState() {
    let storedMode = null;
    let storedTurns = null;
    try {
      storedMode = sessionStorage.getItem(MODE_KEY);
      storedTurns = Number(sessionStorage.getItem(TURNS_KEY));
    } catch (e) {
      /* noop */
    }
    state.mode = storedMode === "meeting" ? "meeting" : "single";
    state.turns = ALLOWED_TURNS.indexOf(storedTurns) >= 0 ? storedTurns : 4;

    $("modeSingle").classList.toggle("active", state.mode === "single");
    $("modeMeeting").classList.toggle("active", state.mode === "meeting");
    $("turnPills").classList.toggle("hidden", state.mode !== "meeting");
    document.querySelectorAll(".pill").forEach((pill) => {
      pill.classList.toggle("active", Number(pill.dataset.turns) === state.turns);
    });
    updateComposerCopy();
  }

  function updateComposerCopy() {
    const input = $("messageInput");
    const hint = $("composerHint");
    const targetName = $("targetSelect").value === "pickle" ? "피클 AI" : "메타 뮤즈";
    if (state.mode === "meeting") {
      input.placeholder = `${state.turns}턴 회의 주제를 입력하세요 (예: 12월 가족여행 준비)`;
      hint.textContent = `🤝 ${state.turns}턴 자동 회의 · ${targetName}부터 시작해 두 AI가 번갈아 답해요. 마지막 턴 답변이 오면 끝.`;
    } else {
      input.placeholder = "하고 싶은 일을 한 문장으로 적어 주세요";
      hint.textContent = `💬 1회 질문 · ${targetName}에게 한 번만 물어봐요.`;
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    try {
      sessionStorage.setItem(MODE_KEY, state.mode);
      sessionStorage.setItem(TURNS_KEY, String(state.turns));
    } catch (e) {
      /* noop */
    }
    applyComposerState();
  }

  function setTurns(turns) {
    state.turns = ALLOWED_TURNS.indexOf(turns) >= 0 ? turns : 4;
    try {
      sessionStorage.setItem(TURNS_KEY, String(state.turns));
    } catch (e) {
      /* noop */
    }
    applyComposerState();
  }

  async function sendMessage() {
    if (!state.session) return;
    const input = $("messageInput");
    const message = input.value.trim();
    if (!message) {
      input.focus();
      return;
    }
    const turns = state.mode === "meeting" ? state.turns : 1;
    $("sendBtn").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: {
          message,
          target: $("targetSelect").value,
          meeting_turns: turns,
        },
      });
      input.value = "";
      if (turns > 1) setTab("room");
      await refresh(true);
      updateComposerCopy();
    } catch (e) {
      $("composerHint").textContent = `⚠️ ${e.message}${e.retryAfter ? ` (${e.retryAfter}초 뒤 다시)` : ""}`;
    } finally {
      $("sendBtn").disabled = false;
    }
  }

  /* ---------------- 이벤트 ---------------- */

  function wireEvents() {
    $("logoutBtn").addEventListener("click", logout);

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => setTab(btn.dataset.tab));
    });

    $("modeSingle").addEventListener("click", () => setMode("single"));
    $("modeMeeting").addEventListener("click", () => setMode("meeting"));
    document.querySelectorAll(".pill").forEach((pill) => {
      pill.addEventListener("click", () => setTurns(Number(pill.dataset.turns)));
    });
    $("targetSelect").addEventListener("change", updateComposerCopy);
    $("sendBtn").addEventListener("click", sendMessage);

    $("messageInput").addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey) return;
      if (window.matchMedia("(pointer: coarse)").matches) return; // 모바일은 줄바꿈
      event.preventDefault();
      sendMessage();
    });

    $("clearBtn").addEventListener("click", () => {
      state.hidden = new Set(state.feed.map((item) => item.id));
      render();
    });
    $("undoBtn").addEventListener("click", () => {
      state.hidden.clear();
      render();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.session) {
        refresh(true);
        startPolling();
      }
    });
  }

  /* ---------------- 시작 ---------------- */

  async function boot() {
    if (state.booted) return;
    state.booted = true;
    wireEvents();

    if (!isConfigured()) {
      $("setupPanel").classList.remove("hidden");
    } else {
      $("setupPanel").classList.add("hidden");
      try {
        await loadGis();
        renderGoogleButton();
      } catch (e) {
        $("loginMsg").textContent = e.message;
      }
    }
    pingRelay();

    state.session = loadSession();
    if (state.session) showApp();
    else showLogin("");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
