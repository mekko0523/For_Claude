"use strict";

// ===== 定数(ここを変えれば挙動を調整できる) =====
const SONIOX_WS_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
const SONIOX_SAMPLE_RATE = 16_000;
const CONNECT_TIMEOUT_MS = 20_000;
const SILENCE_STOP_MS = 5 * 60_000;     // 何も聞こえないままこの時間たったら自動停止(料金の節約)
const MAX_RECONNECTS = 5;               // 接続が切れたときに自動でつなぎ直す回数
const MAX_TURNS = 300;                  // 1つの会話に残す発言数
const MAX_CONVS = 60;                   // 端末に残す会話の数(古いものから消える)
// 使用量の表示(概算)。Soniox は送った音声の長さで課金される。Claude の料金は Worker が計算して返す
const SONIOX_USD_PER_HOUR = 0.12;
const PCM_BYTES_PER_SEC = SONIOX_SAMPLE_RATE * 2; // 16kHz・16bit・モノラル
const MEMORY_MIN_NEW_TURNS = 4;         // 新しい発言がこれ以上あれば、停止時に「覚えていること」を更新する
// 場面(画面上部のボタンで切り替え)。mode があるものは Worker で専用の指示を足す
const SCENES = [
  { key: "", label: "指定なし", en: "" },
  { key: "lesson", label: "英会話教室", en: "English lesson with a teacher at an English conversation school", mode: "lesson" },
  { key: "meeting", label: "社内会議", en: "Internal company meeting with colleagues, held in English", mode: "meeting" },
  { key: "business", label: "商談・展示会", en: "Business meeting or trade show with a client" },
  { key: "travel", label: "旅行", en: "Travel abroad (hotel, airport, sightseeing)" },
  { key: "shop", label: "買い物・食事", en: "Shopping or ordering at a restaurant or cafe" },
  { key: "chat", label: "雑談", en: "Casual small talk with a new acquaintance" },
  { key: "help", label: "道案内・困りごと", en: "Asking for help or directions" },
];
// 以前の版で保存した場面の英文 → 新しい場面
const OLD_SCENES = { "English lesson: 1-on-1 online or in-person lesson with an English teacher": "lesson" };
const HISTORY_FOR_CLAUDE = 30;          // 候補作りに使う直近の発言数
// 💬 を押したときは、直前の約30秒に聞こえた内容をもとに返答案を作る(それより前は背景として少しだけ渡す)
const RECENT_WINDOW_MS = 30_000;
const RECENT_MIN_CHARS = 150;           // 30秒の中身がこれより少なければ、直前の発言をさかのぼって足す
const BACKGROUND_CHARS = 800;
const PREFETCH_MAX_AGE_MS = 20_000;     // 先読みがこれより古ければ使わない(30秒の範囲がずれるため)
// ===== 文の区切り =====
// 聞こえた英語を「ちょうどいい長さの文のかたまり」に区切って、英語と日本語訳を並べて表示する(話し手は区別しない)
const SONIOX_ENDPOINT_MS = 1000;        // Soniox が話の切れ目(<end>)を出すまでの最大の待ち
const SPLIT_MIN_CHARS = 60;             // 話が続いていても、この長さを超えて文が終わったら区切る
const SPLIT_MAX_CHARS = 280;            // 文が終わらなくても、この長さを超えたら単語の切れ目で区切る
const SHORT_BLOCK_CHARS = 12;           // 切れ目が来てもこれより短い(相づちなど)なら区切らず、次の文につなげる
const IDLE_CLOSE_MS = 3000;             // 話が止まってこの時間たったら、短くても区切る
// 和訳は原文より少し遅れて届くので、区切ったあとの和訳を正しいかたまりに付ける
const JA_IDLE_DONE_MS = 1200;           // 和訳が届き始めてから、この間なにも届かなければそのかたまりの和訳は終わり
const JA_GIVE_UP_MS = 8000;             // 区切ってからこの時間たったら、和訳を待つのをやめる
// 相づち・つなぎの言葉だけかどうか(返答案作りのときは除く)
const FILLER_WORDS = new Set("yeah yes yep yup ya yah mm mmm hmm hm mhm mmhm uh huh uhhuh um uhm umm er ah oh ooh okay ok alright right sure so well no nope really nice good great cool wow exactly understood i see indeed true totally".split(" "));
// 先読み: 相手の話が少し途切れたら、裏でそこまでの返答案を作っておく(💬 を押したらすぐ出せるように)。
// 作りすぎて Claude の1分あたりの上限に当たらないよう、間隔をあけ、上限に当たったらしばらく休む
const PREFETCH_PAUSE_MS = 1200;
const PREFETCH_MIN_INTERVAL_MS = 8000;
const PREFETCH_BACKOFF_MS = 60_000;
const LISTENING_TEXT = "聞き取っています。返事をしたいときに 💬 を押してください";
const MAX_DIAG = 3000;                  // 1つの会話に残す診断ログの数
const DIAG_KEEP_CONVS = 5;              // 診断ログを残す会話の数(新しいものから)
const LS = {
  pass: "ta.passphrase", profile: "ta.profile", scene: "ta.scene", oldScene: "ta.scenePreset",
  showJa: "ta.showJa", turns: "ta.turns", model: "ta.model",
  convs: "ta.convs", current: "ta.currentConv", memory: "ta.memory", levels: "ta.voiceLevels",
};

// ===== DOM =====
const $ = (id) => document.getElementById(id);
const logEl = $("log");
const liveEl = $("live");
const emptyEl = $("empty");
const cardsEl = $("cards");
const sgTitle = $("sgTitle");
const regenBtn = $("regenBtn");
const toggleBtn = $("toggleBtn");
const dotEl = $("dot");
const statusText = $("statusText");
const noticeEl = $("notice");
const settings = $("settings");
const passInput = $("passphrase");
const profileInput = $("profile");
const sceneBar = $("sceneBar");
const showJa = $("showJa");
const modelSel = $("modelSel");
const intentForm = $("intentForm");
const intentInput = $("intent");
const memoryInput = $("memory");
const memoryBtn = $("memoryBtn");
const notesDlg = $("notes");
const notesStatus = $("notesStatus");
const historyDlg = $("history");
const histList = $("histList");
const histView = $("histView");
const histText = $("histText");
const histUsage = $("histUsage");
const usageEl = $("usage");
const histTitle = $("histTitle");
const jumpBtn = $("jumpBtn");

// ===== 状態 =====
let state = "idle";              // idle | connecting | live
let generation = 0;              // 停止後に古い非同期処理が戻ってきても無視するための世代番号
let ws = null;
let audio = null;                // { ctx, node, stream }
let wakeLock = null;
let reconnects = 0;
let lastHeardAt = 0;
let tickTimer = null;
let cur = null;                  // 話している途中のかたまり { en, ja, lastAt }(確定した英語と、それまでに届いた和訳)
let pendingJa = [];              // 区切ったあと、まだ和訳が届き切っていないかたまり(古い順)
let liveText = "";               // 話している途中の英語(確定前も含む。💬 を押したときは、これも返答案作りに使う)
let followLog = true;            // 会話ログを最新に合わせて動かすか(上にスクロールして読んでいる間は動かさない)
let composing = false;           // 日本語入力の変換中(変換を確定する Enter を「送る」と間違えないため)
const prefetch = { job: null, key: "", timer: null, lastAt: 0, blockedUntil: 0 };
// 会話は端末に複数残す: [{ id, startedAt, updatedAt, scene, memUpTo, turns: [{ id, at, who: "heard", en, ja }] }]
// (以前の版の会話には who: "them" | "me" の発言も残っている)
let convs = loadConvs();
let conv = convs.find((c) => c.id === lsGet(LS.current)) || newConv();
let turns = conv.turns;
let nextId = turns.reduce((m, t) => Math.max(m, t.id), 0) + 1;
let memoryBusy = false;
let notesDirty = false;          // 自己紹介メモ・覚えていることを書き換えて、まだサーバーに保存していない
let notesTimer = null;
let viewingConv = null;          // 記録画面で開いている会話
let suggestions = [];            // 表示中の候補 [{ kind, en, ja }]
let suggestCtl = null;           // 候補作りの通信(新しい発言が来たら取り消す)

// ===== 初期化 =====
passInput.value = lsGet(LS.pass) || "";
// 自己紹介メモと覚えていることはサーバーに保存する。端末の値は表示を速くするための控え
profileInput.value = lsGet(LS.profile) || "";
let sceneKey = lsGet(LS.scene) ?? migrateScene(lsGet(LS.oldScene));
renderSceneBar();
showJa.checked = lsGet(LS.showJa) !== "0";
modelSel.value = ["opus", "sonnet"].includes(lsGet(LS.model)) ? lsGet(LS.model) : "haiku";
memoryInput.value = lsGet(LS.memory) || "";
applyShowJa();
renderLog();

toggleBtn.addEventListener("click", () => (state === "idle" ? start() : stop()));
$("settingsBtn").addEventListener("click", () => settings.showModal());
$("newBtn").addEventListener("click", newConversation);
$("historyBtn").addEventListener("click", openHistory);
$("histClose").addEventListener("click", () => historyDlg.close());
$("histBack").addEventListener("click", showHistoryList);
$("histCopy").addEventListener("click", () => viewingConv && copyText(formatConv(viewingConv)));
$("histContinue").addEventListener("click", () => viewingConv && continueConv(viewingConv));
$("histDelete").addEventListener("click", () => viewingConv && deleteConv(viewingConv));
$("histDiag").addEventListener("click", () => viewingConv && sendDiag(viewingConv));
memoryBtn.addEventListener("click", () => updateMemory(conv, { force: true }));
$("notesBtn").addEventListener("click", () => { loadNotes(); notesDlg.showModal(); });
$("notesClose").addEventListener("click", () => notesDlg.close());
notesDlg.addEventListener("close", () => saveNotes());
for (const box of [profileInput, memoryInput]) {
  box.addEventListener("input", () => { notesDirty = true; clearTimeout(notesTimer); notesTimer = setTimeout(saveNotes, 1_500); });
  box.addEventListener("blur", () => saveNotes());
}
// 💬: ここまでの話(相手が話している途中ならその分も)を踏まえた返答案を作る
regenBtn.addEventListener("click", () => requestSuggestions({ reason: "button" }));
intentInput.addEventListener("compositionstart", () => { composing = true; });
intentInput.addEventListener("compositionend", () => { composing = false; });
intentInput.addEventListener("keydown", (e) => {
  // 変換を確定する Enter では送らない(確定したあとの Enter / ➤ で送る)
  if (e.key === "Enter" && (e.isComposing || composing || e.keyCode === 229)) e.preventDefault();
});
intentForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const intent = intentInput.value.trim();
  diag("intentSubmit", { intent, composing });
  if (!intent) return;
  intentInput.blur();
  requestSuggestions({ intent, reason: "intent" });
});
logEl.addEventListener("scroll", () => {
  followLog = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  jumpBtn.hidden = followLog;
}, { passive: true });
jumpBtn.addEventListener("click", () => scrollToBottom(true));
$("histDiagNow").addEventListener("click", () => sendDiag(conv));
settings.addEventListener("close", saveSettings);
showJa.addEventListener("change", applyShowJa);
document.addEventListener("visibilitychange", onVisibility);

if (!passInput.value) settings.showModal();
else loadNotes();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

// ===== 開始・停止 =====
async function start() {
  if (state !== "idle") return;
  const pass = passInput.value.trim();
  if (!pass) { settings.showModal(); return; }
  const gen = ++generation;
  setState("connecting");
  showNotice("");
  reconnects = 0;
  try {
    // iOS では音声処理をボタンを押した直後に作らないと動かないことがあるため、最初に作る
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    ctx.resume?.().catch(() => {});
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("このブラウザはマイクに対応していません（Safari で開いてください）");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (gen !== generation) { stream.getTracks().forEach((t) => t.stop()); ctx.close(); return; }
    audio = { ctx, stream, node: null };
    await setupAudio(ctx, stream);
    stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (state !== "idle") stop("マイクが止まりました。もう一度「開始」を押してください", true);
    });
    await connect(gen);
    if (gen !== generation) return;
    diag("start", { model: modelSel.value, scene: sceneKey, ua: navigator.userAgent });
    acquireWakeLock();
    lastHeardAt = Date.now();
    tickTimer = setInterval(tick, 1_000);
    setState("live");
  } catch (err) {
    if (gen !== generation) return;
    stop(err?.message || String(err), true);
  }
}

function stop(message = "", isError = false) {
  generation++;
  closeBlock("stop");
  dropPrefetch();
  if (state !== "idle") diag("stop", { message });
  closeSocket();
  if (audio) {
    try { audio.node?.disconnect(); } catch {}
    audio.stream.getTracks().forEach((t) => t.stop());
    audio.ctx.close().catch(() => {});
    audio = null;
  }
  clearInterval(tickTimer);
  tickTimer = null;
  releaseWakeLock();
  setLive("");
  setState("idle");
  if (message) showNotice(message, isError);
  if (hasUsage(conv)) saveTurns(); // 聞き取った時間を保存
  renderUsage();
  updateMemory(conv);
}

function tick() {
  renderUsage();
  // 話が止まったまま短いかたまりが残っていたら区切る
  if (cur && cur.en && Date.now() - cur.lastAt > IDLE_CLOSE_MS) closeBlock("idle");
  if (state === "live" && Date.now() - lastHeardAt > SILENCE_STOP_MS) {
    stop("しばらく何も聞こえなかったので停止しました");
  }
}

// ===== 音声(マイク → 16kHz の 16bit PCM → Soniox) =====
const PCM_WORKLET_SRC = `
class PcmSender extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.ratio = o.processorOptions.ratio; this.pos = 0; this.sum = 0; this.n = 0;
    this.out = new Int16Array(1600); this.len = 0; this.sq = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.n++; this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.sum / this.n));
        this.sum = 0; this.n = 0;
        this.out[this.len++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        this.sq += s * s;
        if (this.len === this.out.length) {
          const buf = this.out.slice(0).buffer;
          this.port.postMessage({ pcm: buf, rms: Math.sqrt(this.sq / this.len) }, [buf]);
          this.len = 0; this.sq = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("pcm-sender", PcmSender);
`;

async function setupAudio(ctx, stream) {
  const url = URL.createObjectURL(new Blob([PCM_WORKLET_SRC], { type: "application/javascript" }));
  try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "pcm-sender", { processorOptions: { ratio: ctx.sampleRate / SONIOX_SAMPLE_RATE } });
  const mute = ctx.createGain();
  mute.gain.value = 0; // 処理を動かすためにつなぐだけ(音は出さない)
  src.connect(node).connect(mute).connect(ctx.destination);
  node.port.onmessage = ({ data }) => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(data.pcm);
      usageOf(conv).sonioxBytes += data.pcm.byteLength;
    }
  };
  await ctx.resume?.().catch(() => {});
  audio.node = node;
}

// ===== Soniox =====
async function connect(gen) {
  const res = await api("/api/soniox-key", {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.value) throw new Error(apiErrorMessage(res.status, data, "音声認識の準備"));
  if (gen !== generation) return;

  const sock = new WebSocket(SONIOX_WS_URL, ["soniox-api-key", data.value]);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("音声認識への接続がタイムアウトしました")), CONNECT_TIMEOUT_MS);
    sock.onopen = () => {
      clearTimeout(timer);
      sock.send(JSON.stringify({
        model: data.model || "stt-rt-v5",
        audio_format: "pcm_s16le",
        sample_rate: SONIOX_SAMPLE_RATE,
        num_channels: 1,
        language_hints: ["en"],
        // 和訳は Soniox が話しながら出す
        translation: { type: "one_way", target_language: "ja" },
        // 話の切れ目(<end>)を教えてもらい、文のかたまりの区切りに使う
        enable_endpoint_detection: true,
        max_endpoint_delay_ms: SONIOX_ENDPOINT_MS,
        context: {
          general: [
            { key: "setting", value: "Live conversation in English, in person or online" },
            ...(sceneText() ? [{ key: "scene", value: sceneText().slice(0, 300) }] : []),
          ],
        },
      }));
      resolve();
    };
    sock.onerror = () => { clearTimeout(timer); reject(new Error("音声認識に接続できませんでした")); };
  });
  if (gen !== generation) { try { sock.close(); } catch {} return; }
  sock.onerror = null;
  sock.onmessage = (e) => { if (sock === ws) handleSoniox(e.data); };
  sock.onclose = (e) => {
    if (sock !== ws || gen !== generation || state === "idle") return;
    ws = null;
    if (reconnects >= MAX_RECONNECTS) {
      stop(`音声認識との接続が切れました（${e.code}）。もう一度「開始」を押してください`, true);
      return;
    }
    reconnects++;
    setState("connecting");
    setTimeout(() => {
      if (gen !== generation) return;
      diag("reconnect", { code: e.code });
      connect(gen).then(() => {
        if (gen !== generation) return;
        setState("live");
        showNotice("");
      })
        .catch((err) => { if (gen === generation) stop(err?.message || String(err), true); });
    }, 800);
  };
  ws = sock;
}

function closeSocket() {
  const sock = ws;
  ws = null;
  if (!sock) return;
  try { if (sock.readyState === WebSocket.OPEN) sock.send(""); } catch {} // 空のフレーム = 音声の終わり
  setTimeout(() => { try { sock.close(); } catch {} }, 500);
}

// tokens の is_final が確定、それ以外は暫定(あとで変わる)。<end> は話の切れ目の合図。
// 話し手は区別せず、聞こえた英語を文のかたまりに区切って、英語と日本語訳を並べて出す
function handleSoniox(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.error_code || msg.error_message) {
    stop(`音声認識のエラー: ${msg.error_message || msg.error_code}`, true);
    return;
  }
  let prov = "";
  let provJa = "";
  for (const t of msg.tokens || []) {
    if (t.text === "<end>" || t.text === "<fin>") {
      if (t.is_final) closeBlock("end");
      continue;
    }
    if (t.translation_status === "translation") {
      if (t.is_final) addJa(t.text);
      else provJa += t.text;
      continue;
    }
    lastHeardAt = Date.now();
    clearTimeout(prefetch.timer); // 話している間は先読みしない
    if (!t.is_final) { prov += t.text; continue; }
    // 長すぎるかたまりは、単語の切れ目で区切る(文の終わりを待たない)
    if (cur && cur.en.length >= SPLIT_MAX_CHARS && /^\s/.test(t.text)) closeBlock("long");
    if (!cur) cur = { en: "", ja: "", lastAt: 0 };
    cur.en += t.text;
    cur.lastAt = Date.now();
    // 十分な長さになって文が終わったら、話が続いていても区切る
    if (cur.en.trim().length >= SPLIT_MIN_CHARS && /[.?!]["')\]]?\s*$/.test(cur.en)) closeBlock("sentence");
  }
  liveText = `${cur?.en || ""}${prov}`.replace(/\s+/g, " ").trim();
  // 話している途中の和訳: 区切ったかたまりの和訳待ちがなければ、いまのかたまりの分
  setLive(liveText, pendingJa.length ? "" : `${cur?.ja || ""}${provJa}`);
}

// かたまりを区切って会話ログに残す。短すぎる(相づちだけなど)ときは区切らずに次の文につなげる
function closeBlock(reason) {
  if (!cur) return;
  const en = cur.en.replace(/\s+/g, " ").trim();
  if (!/[a-z0-9]/i.test(en)) { cur = null; return; }
  const force = reason === "stop" || reason === "idle" || reason === "long";
  if (!force && en.length < SHORT_BLOCK_CHARS) return;
  const t = addTurn({ who: "heard", en, ja: cur.ja.trim() });
  t.closedAt = Date.now();
  t.jaAt = cur.ja ? Date.now() : 0;
  pendingJa.push(t);
  cur = null;
  liveText = "";
  setLive("");
  diag("block", { reason, en, ja: t.ja || undefined });
  if (reason !== "stop") schedulePrefetch();
}

// 確定した和訳の文字を、まだ和訳が届き切っていない一番古いかたまりに付ける(なければ話している途中のかたまり)
function addJa(text) {
  const now = Date.now();
  while (pendingJa.length && jaDone(pendingJa[0], now)) pendingJa.shift();
  const t = pendingJa[0];
  if (!t) {
    if (!cur) cur = { en: "", ja: "", lastAt: now };
    cur.ja += text;
    return;
  }
  t.ja = `${t.ja}${text}`.replace(/^\s+/, "");
  t.jaAt = now;
  logEl.querySelector(`[data-id="${t.id}"]`)?.replaceWith(renderTurn(t));
  if (jaDone(t, now)) {
    pendingJa.shift();
    saveTurns();
  }
}

// かたまりの和訳が届き切ったか: 英語の文の数だけ和訳の文が終わった / 届き始めてしばらく途切れた / 待ちすぎた
// (相づちだけの文は和訳で前後とまとめられることが多いので、英語の文の数に入れない)
function jaDone(t, now) {
  const sentences = Math.max(1, t.en.split(/(?<=[.?!])\s+/).filter((x) => x.trim() && !isFiller(x)).length);
  if ((t.ja.match(/[。？！?!]/g) || []).length >= sentences) return true;
  if (t.ja && now - t.jaAt > JA_IDLE_DONE_MS) return true;
  return now - t.closedAt > JA_GIVE_UP_MS;
}

// 相づち・つなぎの言葉だけか(返答案作りに渡す前に落とす)
function isFiller(text) {
  const words = text.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z' ]+/g, " ").split(/\s+/).filter(Boolean);
  if (/\?/.test(text) && words.length >= 3) return false;
  return words.every((w) => FILLER_WORDS.has(w.replace(/'/g, "")));
}

// ===== 診断ログ(会話ごとに端末に保存し、📜 から送れる) =====
function diag(ev, data = {}) {
  const c = conv;
  if (!c) return;
  (c.diag ||= []).push({ t: round1((Date.now() - c.startedAt) / 1000), ev, ...data });
  if (c.diag.length > MAX_DIAG) c.diag.splice(0, c.diag.length - MAX_DIAG);
}
function round1(x) { return Math.round(x * 10) / 10; }

function formatDiag(c) {
  return [
    `# ハヤサポEnglish 診断ログ`,
    `会話の開始: ${fmtDate(c.startedAt)} / 場面: ${sceneLabel(c.scene)} / 発言数: ${c.turns.length}`,
    `設定: model=${modelSel.value} sonioxEndpointMs=${SONIOX_ENDPOINT_MS} splitMin=${SPLIT_MIN_CHARS} showJa=${showJa.checked}`,
    `端末: ${navigator.userAgent}`,
    "",
    "## 会話",
    formatConv(c),
    "",
    "## できごと（t = 会話の開始からの秒数）",
    ...(c.diag || []).map((x) => JSON.stringify(x)),
  ].join("\n");
}

// Worker に預けて短い URL をもらい、クリップボードにコピーする(Claude Code に貼り付けて読んでもらう)。
// iPhone の Safari はボタンを押した直後にしかコピーできないので、押した時点でコピーを始め、URL が届いたら中身を渡す
function sendDiag(c) {
  const text = formatDiag(c);
  const upload = api("/api/diag", { text })
    .then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(apiErrorMessage(res.status, data, "診断ログの送信"));
      return `ハヤサポEnglish の診断ログです: ${data.url}`;
    });
  let copying;
  try {
    copying = navigator.clipboard.write([new ClipboardItem({ "text/plain": upload.then((m) => new Blob([m], { type: "text/plain" })) })]);
  } catch {
    copying = upload.then((m) => navigator.clipboard.writeText(m));
  }
  copying
    .then(() => alert("診断ログを送りました。URL をコピーしたので、Claude Code に貼り付けてください"))
    .catch(async () => {
      try {
        const m = await upload;
        prompt("コピーできませんでした。下の URL を長押ししてコピーしてください", m.replace(/^.*: /, ""));
      } catch (err) {
        alert(`${err?.message || err}\n代わりに全文をコピーします`);
        copyText(text);
      }
    });
}

// 以前の版で端末に保存した声の大きさの記録は使わないので消す
try { localStorage.removeItem(LS.levels); } catch {}

// ===== 返答候補(Claude) =====
// 言いたいことの欄に何か入っていれば、それも使う。相手が話している途中なら、途中までの英語も含める
// hidden: 先読み(裏で作るだけで表示しない。表示中の返答案もそのまま)
function requestSuggestions({ intent = intentInput.value.trim(), reason = "manual", hidden = false, retry = false } = {}) {
  if (!turns.length && !intent && !liveText) {
    if (!hidden) setCardsPlaceholder("まだ会話がありません。相手が話してから 💬 を押してください");
    return null;
  }
  if (!passInput.value.trim()) { if (!hidden) settings.showModal(); return null; }
  // 先読みしてあり、そのあと相手が新しく話していなければ、それをすぐ出す
  if (!hidden) {
    diag("press", { reason, intent: intent || undefined, live: liveText ? liveText.slice(-80) : undefined });
  }
  if (!hidden && !intent && usablePrefetch()) {
    const job = prefetch.job;
    prefetch.job = null;
    suggestCtl?.abort();
    job.reason = `${reason}+prefetch`;
    job.startedAt = performance.now();
    diag("prefetchHit", { readyMs: job.done ? Math.round(job.doneAt - job.createdAt) : null });
    revealJob(job);
    return job;
  }
  if (!hidden) {
    dropPrefetch();
    suggestCtl?.abort(); // 作っている途中の返答案は取り消す
  }
  const ctl = new AbortController();
  const job = {
    ctl, intent, reason, retry, revealed: false, aborted: false, lines: [], shown: 0, raw: "", live: liveText,
    startedAt: performance.now(), createdAt: performance.now(), title: intent ? `「${intent}」の言い方` : "返答案",
    abort() { this.aborted = true; ctl.abort(); diag("suggest", { reason, aborted: true, revealed: this.revealed }); },
  };
  if (!hidden) revealJob(job);
  runJob(job);
  return job;
}

// 直前の約30秒に区切ったかたまり(少なすぎればさかのぼって数個)と、それより前の背景(短く)。
// かたまりは区切ったときの時刻(at)で選ぶ
function recentWindow() {
  const now = Date.now();
  const list = turns.slice(-HISTORY_FOR_CLAUDE).map(({ who, en, at }) => ({ who, en, at: at || 0 }));
  const meaningful = (h) => (isFiller(h.en) ? 0 : h.en.length);
  let start = list.findIndex((h) => now - h.at <= RECENT_WINDOW_MS);
  if (start < 0) start = list.length;
  let chars = list.slice(start).reduce((a, h) => a + meaningful(h), 0);
  while (start > 0 && chars < RECENT_MIN_CHARS) chars += meaningful(list[--start]);
  const recent = tidyLines(list.slice(start));
  const background = [];
  let budget = BACKGROUND_CHARS;
  for (const h of tidyLines(list.slice(0, start)).reverse()) {
    if (budget <= 0) break;
    const en = h.en.length > budget ? `… ${h.en.slice(-budget)}` : h.en;
    background.unshift({ who: h.who, en });
    budget -= en.length;
  }
  return { recent, background };
}

// AI に渡す前に整える: 相づちだけの発言(Mm-hmm, Yeah など)は落とし、続いているかたまりは1つにつなげる
function tidyLines(list) {
  const out = [];
  for (const h of list) {
    if (isFiller(h.en)) continue;
    const en = h.en.replace(/^[—–-]+\s*/, "").replace(/\s*[—–]+$/, "").trim();
    if (!en) continue;
    const last = out[out.length - 1];
    if (last && last.who === h.who) last.en = `${last.en} ${en}`;
    else out.push({ who: h.who, en });
  }
  return out;
}

// ===== 先読み =====
// 相手の話の区切り: 少し間があいたら(だれかが話し始めたら handleSoniox で止まる)、そこまでの返答案を裏で作る
function schedulePrefetch() {
  clearTimeout(prefetch.timer);
  const now = Date.now();
  if (now < prefetch.blockedUntil || document.visibilityState !== "visible") return;
  const wait = Math.max(PREFETCH_PAUSE_MS, prefetch.lastAt + PREFETCH_MIN_INTERVAL_MS - now);
  prefetch.timer = setTimeout(runPrefetch, wait);
}

function runPrefetch() {
  if (state !== "live" || liveText || Date.now() < prefetch.blockedUntil) return;
  const key = historyKey();
  if (prefetch.job && prefetch.key === key && !prefetch.job.aborted && !prefetch.job.error) return; // 作り直す必要なし
  dropPrefetch();
  const job = requestSuggestions({ reason: "prefetch", hidden: true, intent: "" });
  if (!job) return;
  prefetch.job = job;
  prefetch.key = key;
  prefetch.lastAt = Date.now();
}

// 先読みした時点から会話が進んでいない(相手が話している途中でもない)ときだけ使える
function usablePrefetch() {
  const j = prefetch.job;
  return j && !j.aborted && !j.error && !j.revealed && prefetch.key === historyKey() && (!liveText || isFiller(liveText))
    && performance.now() - j.createdAt < PREFETCH_MAX_AGE_MS;
}

function dropPrefetch() {
  clearTimeout(prefetch.timer);
  if (prefetch.job && !prefetch.job.revealed) {
    prefetch.job.aborted = true;
    prefetch.job.ctl.abort();
  }
  prefetch.job = null;
}

// 返答案作りに使う会話の中身が変わったかどうかの目印
function historyKey() {
  const t = turns[turns.length - 1];
  return t ? `${t.id}:${t.en.length}` : "";
}

async function runJob(job) {
  const { recent, background } = recentWindow();
  if (job.live) recent.push({ who: "heard", en: `${job.live} …`, partial: true }); // 話している途中
  try {
    const res = await api("/api/suggest", {
      recent, background, intent: job.intent, scene: sceneText(), mode: currentScene().mode || "",
      profile: profileInput.value.trim(), memory: memoryInput.value.trim(), model: modelSel.value,
    }, job.ctl.signal);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(apiErrorMessage(res.status, data, "候補作り"));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (value) buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0 || (done && buf.trim())) {
        const line = (nl >= 0 ? buf.slice(0, nl) : buf).trim();
        buf = nl >= 0 ? buf.slice(nl + 1) : "";
        if (job.aborted) return;
        if (job.revealed) showJobLine(job, line);
        else if (line.includes('"kind":"usage"')) handleSuggestionLine(line, job); // 料金は表示前でも数える
        else if (line.includes('"error"')) hiddenJobError(job, line);
        else job.lines.push(line);
      }
      if (done) break;
    }
    job.done = true;
    job.doneAt = performance.now();
    diag("suggest", { reason: job.reason, model: modelSel.value, genMs: Math.round(performance.now() - job.startedAt), revealed: job.revealed });
  } catch (err) {
    if (job.aborted || job.ctl.signal.aborted) {
      if (job.revealed) diag("cancelled", { reason: job.reason, afterMs: Math.round(performance.now() - job.startedAt), shown: job.shown });
      return;
    }
    job.error = err?.message || String(err);
    diag("error", { where: "suggest", message: job.error });
    if (job.revealed) showNotice(job.error, true);
  } finally {
    if (job.revealed && !job.aborted) finishJob(job);
  }
}

// 先読みのエラーは画面に出さずに記録だけする。上限に当たったら先読みをしばらく休む
function hiddenJobError(job, line) {
  let obj = {};
  try { obj = JSON.parse(line.replace(/,\s*$/, "")); } catch {}
  job.error = obj.error || "unknown";
  if (obj.error === "rate_limited") prefetch.blockedUntil = Date.now() + PREFETCH_BACKOFF_MS;
  diag("error", { where: job.reason, error: job.error, message: String(obj.message || "").slice(0, 300) });
}

// 作っておいた候補を表示する(まだ作っている途中なら、届いた分から順に出す)
function revealJob(job) {
  if (!job || job.revealed || job.aborted) return;
  job.revealed = true;
  job.revealedAt = performance.now();
  suggestCtl = job.ctl;
  suggestions = [];
  cardsEl.replaceChildren(...[0, 1, 2].map(() => el("div", "loading")));
  sgTitle.textContent = job.title;
  for (const line of job.lines.splice(0)) showJobLine(job, line);
  if (job.error) showNotice(job.error, true);
  if (job.done || job.error) finishJob(job);
}

function showJobLine(job, line) {
  if (job.raw.length < 600) job.raw += `${line}\n`;
  if (handleSuggestionLine(line, job) && ++job.shown === 1) {
    if (noticeEl.classList.contains("error")) showNotice(""); // 前の失敗のお知らせは消す
    // 相手の発言が終わってから(手動のときは押してから)最初の候補が出るまでの時間
    const ms = performance.now() - job.startedAt;
    const sec = (ms / 1000).toFixed(1);
    diag("firstCard", { reason: job.reason, ms: Math.round(ms) });
    const modelName = { opus: "Opus", sonnet: "Sonnet" }[modelSel.value] || "Haiku";
    sgTitle.textContent = `${job.gist ? `🗣 ${job.gist}` : job.title} ・ ${sec}秒（${modelName}）`;
  }
}

function finishJob(job) {
  if (suggestCtl !== job.ctl) return;
  suggestCtl = null;
  cardsEl.querySelectorAll(".loading").forEach((n) => n.remove());
  if (!job.shown && !job.error && !job.retry) {
    // 返答案が1つも届かなかった(形の崩れなど)ときは、1回だけ自動で作り直す
    diag("noCards", { reason: job.reason, raw: job.raw.slice(0, 600), retrying: true });
    suggestCtl = null;
    requestSuggestions({ intent: job.intent, reason: `${job.reason}+retry`, retry: true });
    return;
  }
  if (!job.shown) {
    setCardsPlaceholder("返答案を作れませんでした。もう一度 💬 を押してください");
    diag("noCards", { reason: job.reason, error: job.error || null, raw: job.raw.slice(0, 600) });
  }
  regenBtn.disabled = false;
  diag("reveal", { reason: job.reason, cards: job.shown, genMs: Math.round(performance.now() - job.startedAt) });
}

// 1行 = 1つの JSON。和訳なら発言に付け、候補ならカードを足す。カードを足したら true。
// 形の崩れ(末尾のカンマ、配列でまとめて返す)にもできるだけ対応する
function handleSuggestionLine(line, job) {
  line = line.replace(/,\s*$/, "");
  if (line.startsWith("[")) {
    let arr;
    try { arr = JSON.parse(line); } catch { return false; }
    return Array.isArray(arr) && arr.map((o) => handleSuggestionLine(JSON.stringify(o), job)).some(Boolean);
  }
  if (!line.startsWith("{")) return false;
  let obj;
  try { obj = JSON.parse(line); } catch { return false; }
  if (obj.error) {
    const msg = obj.error === "refusal" ? "この内容では返答案を作れませんでした"
      : obj.error === "rate_limited" ? "Claude の利用上限（1分あたりの回数・量）に達しました。少し待ってからもう一度 💬 を押してください"
      : obj.error === "anthropic_auth" ? "Claude の API キーが無効です（GitHub Secret の ANTHROPIC_API_KEY を確認してください）"
      : `返答案作りでエラー: ${obj.message || obj.error}`;
    if (job) job.error = msg;
    if (obj.error === "rate_limited") prefetch.blockedUntil = Date.now() + PREFETCH_BACKOFF_MS;
    diag("error", { where: "suggestStream", error: obj.error, message: String(obj.message || "").slice(0, 300) });
    showNotice(msg, true);
    return false;
  }
  if (obj.kind === "usage") {
    addClaudeUsage(conv, obj);
    diag("usage", { reason: job?.reason, in: obj.input, cacheRead: obj.cacheRead, out: obj.output, ttftMs: obj.ttftMs, totalMs: obj.totalMs });
    return false;
  }
  if (obj.kind === "translation") return false; // 和訳は Soniox が出すので、AI が書いてしまった和訳は使わない
  if (obj.kind === "gist") {
    // 相手が直前に話していたことの要約(日本語1行)。返答案の上に出す
    if (job && typeof obj.ja === "string" && obj.ja.trim()) {
      job.gist = obj.ja.trim();
      sgTitle.textContent = `🗣 ${job.gist}`;
    }
    return false;
  }
  if (typeof obj.en !== "string" || !obj.en.trim()) return false;
  const s = { kind: obj.kind, en: obj.en.trim(), ja: typeof obj.ja === "string" ? obj.ja : "" };
  suggestions.push(s);
  const card = el("button", `card ${["question", "other"].includes(s.kind) ? s.kind : "answer"}`);
  card.type = "button";
  // 種類は左の色と和訳の頭の小さな文字で示す(縦の幅を節約して4つを1画面に収める)
  const ja = el("div", "ja");
  ja.append(el("span", "kind", { answer: "返事", question: "質問", other: "ほか" }[s.kind] || "返事"), document.createTextNode(s.ja));
  card.append(el("div", "en", s.en), ja);
  card.addEventListener("click", () => pickSuggestion(s, card));
  const firstLoading = cardsEl.querySelector(".loading");
  cardsEl.insertBefore(card, firstLoading);
  return true;
}

// 候補をタップ = これを言う、の目印(読み上げた声はそのまま会話ログに残る)。言いたいことの欄は次の言葉のために空ける
function pickSuggestion(s, card) {
  cardsEl.querySelectorAll(".card.picked").forEach((n) => n.classList.remove("picked"));
  card.classList.add("picked");
  diag("pick", { en: s.en });
  intentInput.value = "";
}

function clearSuggestions(text) {
  suggestCtl?.abort();
  suggestCtl = null;
  suggestions = [];
  sgTitle.textContent = "返答案";
  setCardsPlaceholder(text);
  regenBtn.disabled = false;
}

function setCardsPlaceholder(text) {
  cardsEl.replaceChildren(...(text ? [el("div", "placeholder", text)] : []));
}

// ===== 会話ログ =====
function addTurn({ who, en, ja = "" }) {
  const t = { id: nextId++, at: Date.now(), who, en, ja };
  turns.push(t);
  if (turns.length > MAX_TURNS) {
    const old = turns.shift();
    removeKeepingView(logEl.querySelector(`[data-id="${old.id}"]`));
  }
  if (turns.length === 1) conv.scene = sceneText();
  saveTurns();
  logEl.insertBefore(renderTurn(t), liveEl);
  updateEmpty();
  scrollToBottom();
  return t;
}

// 聞こえたかたまり(heard)は話し手を出さない。以前の版の会話は「相手」「自分」を出す
function renderTurn(t) {
  const node = el("div", `turn ${t.who}`);
  node.dataset.id = t.id;
  if (t.who === "me" || t.who === "them") node.append(el("div", "who", t.who === "me" ? "自分" : "相手"));
  node.append(el("div", "en", t.en));
  if (t.ja) node.append(el("div", "ja", t.ja));
  node.addEventListener("click", () => deleteTurn(t));
  return node;
}

// かたまりをタップ: 会話から消す(聞き間違いや不要な部分を消す用)
function deleteTurn(t) {
  if (!confirm("このかたまりを会話から消しますか？")) return;
  const i = turns.indexOf(t);
  if (i >= 0) turns.splice(i, 1);
  pendingJa = pendingJa.filter((x) => x !== t);
  saveTurns();
  logEl.querySelector(`[data-id="${t.id}"]`)?.remove();
  updateEmpty();
}

function setLive(text, ja = "") {
  const show = text.trim();
  liveEl.hidden = !show;
  liveEl.firstElementChild.textContent = show;
  liveEl.lastElementChild.textContent = show ? ja.trim() : "";
  if (show) { updateEmpty(); scrollToBottom(); }
}

// 新しい会話: 今の会話は記録に残し、「覚えていること」に反映してから空の会話にする
function newConversation() {
  if (!turns.length) return;
  if (!confirm("新しい会話を始めますか？（今の会話は 📜 記録 に残ります）")) return;
  if (state !== "idle") stop();
  updateMemory(conv, { force: true });
  switchConv(newConv());
  showNotice("");
}

function switchConv(c) {
  conv = c;
  turns = c.turns;
  nextId = turns.reduce((m, t) => Math.max(m, t.id), 0) + 1;
  pendingJa = [];
  lsSet(LS.current, c.id);
  renderLog();
}

// ===== 使用量(会話ごと) =====
function emptyUsage() {
  return { claudeCalls: 0, claudeIn: 0, claudeOut: 0, claudeUsd: 0, sonioxBytes: 0 };
}
function usageOf(c) {
  if (!c.usage) c.usage = emptyUsage();
  return c.usage;
}
function hasUsage(c) {
  const u = usageOf(c);
  return u.claudeCalls > 0 || u.sonioxBytes > 0;
}
function addClaudeUsage(c, u) {
  if (!u || typeof u.usd !== "number") return;
  const x = usageOf(c);
  x.claudeCalls++;
  x.claudeIn += u.input || 0;
  x.claudeOut += u.output || 0;
  x.claudeUsd += u.usd;
  saveTurns();
  renderUsage();
}
function sonioxSec(c) { return usageOf(c).sonioxBytes / PCM_BYTES_PER_SEC; }
function sonioxUsd(c) { return (sonioxSec(c) / 3600) * SONIOX_USD_PER_HOUR; }
function totalUsd(c) { return usageOf(c).claudeUsd + sonioxUsd(c); }
// 金額はドルで表示する(Haiku の1回分のような小さな額も見えるよう、1セント未満は小数4桁)
function fmtMoney(usd) {
  return `$${usd.toFixed(usd < 0.01 ? 4 : usd < 1 ? 3 : 2)}`;
}
function fmtDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m ? `${m}分${s}秒` : `${s}秒`;
}
function renderUsage() {
  // Claude と Soniox の合計(内訳は 📜 で会話を開くと見られる)
  usageEl.textContent = hasUsage(conv) ? fmtMoney(totalUsd(conv)) : "";
}
function renderUsageDetail(c) {
  const u = usageOf(c);
  histUsage.replaceChildren();
  const line = (label, text) => {
    const d = el("div");
    d.append(el("b", null, label), document.createTextNode(` ${text}`));
    histUsage.append(d);
  };
  line("Claude", `${u.claudeCalls}回 ・ 入力 ${u.claudeIn.toLocaleString()} / 出力 ${u.claudeOut.toLocaleString()} トークン ・ ${fmtMoney(u.claudeUsd)}`);
  line("Soniox", `${fmtDuration(sonioxSec(c))} ・ ${fmtMoney(sonioxUsd(c))}`);
  line("合計（Claude＋Soniox）", `${fmtMoney(totalUsd(c))}（概算）`);
}

function renderLog() {
  logEl.querySelectorAll(".turn:not(.live)").forEach((n) => n.remove());
  for (const t of turns) logEl.insertBefore(renderTurn(t), liveEl);
  updateEmpty();
  scrollToBottom(true);
  renderUsage();
  clearSuggestions(turns.length ? LISTENING_TEXT : "相手が話したら 💬 を押すと、ここまでの話への返答案が出ます");
}

// ===== 会話の記録 =====
function newConv() {
  const now = Date.now();
  return { id: `c${now.toString(36)}`, startedAt: now, updatedAt: now, scene: "", memUpTo: 0, turns: [], usage: emptyUsage() };
}

function openHistory() {
  showHistoryList();
  historyDlg.showModal();
}

function showHistoryList() {
  viewingConv = null;
  histView.hidden = true;
  histList.hidden = false;
  histTitle.textContent = "会話の記録";
  const list = [conv, ...convs.filter((c) => c !== conv)].filter((c) => c.turns.length || hasUsage(c));
  if (!list.length) {
    histList.replaceChildren(el("p", "hint", "まだ記録はありません"));
    return;
  }
  histList.replaceChildren(...list.map((c) => {
    const item = el("button", `hist-item${c === conv ? " current" : ""}`);
    item.type = "button";
    item.append(
      el("div", "meta", `${fmtDate(c.startedAt)}${c === conv ? "（今の会話）" : ""} ・ ${sceneLabel(c.scene)} ・ ${c.turns.length}発言 ・ ${fmtMoney(totalUsd(c))}`),
      el("div", "first", c.turns[0]?.en || "（発言なし）"),
    );
    item.addEventListener("click", () => showHistoryConv(c));
    return item;
  }));
}

function showHistoryConv(c) {
  viewingConv = c;
  histList.hidden = true;
  histView.hidden = false;
  histTitle.textContent = fmtDate(c.startedAt);
  histText.textContent = formatConv(c);
  renderUsageDetail(c);
  $("histContinue").hidden = c === conv;
}

function continueConv(c) {
  if (state !== "idle") stop();
  else updateMemory(conv);
  switchConv(c);
  historyDlg.close();
}

function deleteConv(c) {
  if (!confirm("この会話の記録を消しますか？（「覚えていること」はそのまま残ります）")) return;
  convs = convs.filter((x) => x !== c);
  if (c === conv) {
    if (state !== "idle") stop();
    switchConv(newConv());
  }
  saveTurns();
  showHistoryList();
}

function formatConv(c) {
  const lines = [`ハヤサポEnglish ${fmtDate(c.startedAt)}${c.scene ? `（${sceneLabel(c.scene)}）` : ""}`, ""];
  for (const t of c.turns) {
    lines.push(t.who === "heard" ? t.en : `${t.who === "me" ? "自分" : "相手"}: ${t.en}`);
    if (t.ja) lines.push(`　（${t.ja}）`);
  }
  return lines.join("\n");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // クリップボードが使えないときは選択状態にして、手でコピーしてもらう
    const range = document.createRange();
    range.selectNodeContents(histText);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    alert("自動でコピーできませんでした。選択された文字を長押ししてコピーしてください");
    return;
  }
  alert("コピーしました");
}

function sceneLabel(scene) {
  if (!scene) return "場面指定なし";
  const sc = SCENES.find((x) => x.en && scene.startsWith(x.en)) || SCENES.find((x) => x.key === OLD_SCENES[scene]);
  return sc ? sc.label : scene.slice(0, 30);
}

function fmtDate(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ===== 覚えていること(過去の会話のメモ) =====
// 会話のうち、まだメモに反映していない発言だけを Claude に渡して、メモを更新する
async function updateMemory(c, { force = false } = {}) {
  const fresh = c.turns.filter((t) => t.id > (c.memUpTo || 0));
  if (memoryBusy || !fresh.length || (!force && fresh.length < MEMORY_MIN_NEW_TURNS)) {
    if (force && !fresh.length) notesStatus.textContent = "新しい発言はありません";
    return;
  }
  if (!passInput.value.trim()) return;
  memoryBusy = true;
  memoryBtn.disabled = true;
  notesStatus.textContent = "覚えていることを更新中…";
  const upTo = fresh[fresh.length - 1].id;
  try {
    await saveNotes(); // 手で書き直した内容を先にサーバーへ(サーバーはそれを元に更新する)
    const res = await api("/api/memory", {
      memory: memoryInput.value.trim(),
      turns: fresh.map((t) => ({ who: t.who, en: t.en })),
      profile: profileInput.value.trim(),
      scene: c.scene || sceneText(),
      date: fmtDate(c.startedAt),
      model: modelSel.value,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.memory) throw new Error(apiErrorMessage(res.status, data, "「覚えていること」の更新"));
    addClaudeUsage(c, data.usage);
    memoryInput.value = data.memory;
    lsSet(LS.memory, data.memory);
    c.memUpTo = upTo;
    saveTurns();
    notesStatus.textContent = `覚えていることを ${fmtDate(Date.now())} に更新しました`;
  } catch (err) {
    notesStatus.textContent = err?.message || String(err);
  } finally {
    memoryBusy = false;
    memoryBtn.disabled = false;
  }
}

function updateEmpty() {
  emptyEl.hidden = turns.length > 0 || !liveEl.hidden;
}

// 最新が見える位置にいるときだけ下まで動かす(上にスクロールして読んでいるときは動かさない)
function scrollToBottom(force = false) {
  if (force) followLog = true;
  if (!followLog) return;
  requestAnimationFrame(() => { logEl.scrollTop = logEl.scrollHeight; });
}

// 会話が上限の数を超えて一番古い発言を消すとき、読んでいる場所がずれないよう、消した分だけ戻す
function removeKeepingView(node) {
  if (!node) return;
  const next = node.nextElementSibling;
  const before = next?.getBoundingClientRect().top;
  node.remove();
  if (!followLog && next) logEl.scrollTop += next.getBoundingClientRect().top - before;
}

// ===== 画面の状態 =====
function setState(s) {
  state = s;
  dotEl.className = `dot ${s === "idle" ? "" : s}`;
  statusText.textContent = { idle: "停止中", connecting: "接続中…", live: "聞き取り中" }[s];
  toggleBtn.textContent = s === "idle" ? "▶ 開始" : "■ 停止";
  toggleBtn.classList.toggle("stop", s !== "idle");
}

function showNotice(text, isError = false) {
  noticeEl.hidden = !text;
  noticeEl.textContent = text;
  noticeEl.classList.toggle("error", isError);
}

function applyShowJa() {
  document.body.classList.toggle("hide-ja", !showJa.checked);
}

function saveSettings() {
  lsSet(LS.pass, passInput.value.trim());
  lsSet(LS.showJa, showJa.checked ? "1" : "0");
  lsSet(LS.model, modelSel.value);
  loadNotes();
}

function sceneText() {
  return currentScene().en;
}

function currentScene() {
  return SCENES.find((x) => x.key === sceneKey) || SCENES[0];
}

function migrateScene(old) {
  if (!old) return "";
  return OLD_SCENES[old] || SCENES.find((x) => x.en && x.en === old)?.key || "";
}

function renderSceneBar() {
  sceneBar.replaceChildren(...SCENES.map((sc) => {
    const b = el("button", "scene-chip", sc.label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(sc.key === sceneKey));
    b.addEventListener("click", () => {
      sceneKey = sc.key;
      lsSet(LS.scene, sceneKey);
      renderSceneBar();
      // 会話の途中で場面を変えたら、今の会話の場面も変える
      if (turns.length) { conv.scene = sceneText(); saveTurns(); }
    });
    return b;
  }));
  sceneBar.querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
}

// ===== 自己紹介メモ・覚えていること(サーバーに保存) =====
async function loadNotes() {
  if (!passInput.value.trim() || notesDirty) return;
  try {
    const res = await api("/api/notes", {});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(apiErrorMessage(res.status, data, "メモの読み込み"));
    if (notesDirty) return;
    // サーバーが空で端末にだけ残っているもの(以前の版の入力)は、サーバーへ移す
    const migrate = {};
    if (!data.profile && profileInput.value.trim()) migrate.profile = profileInput.value;
    if (!data.memory && memoryInput.value.trim()) migrate.memory = memoryInput.value;
    if (data.profile) profileInput.value = data.profile;
    if (data.memory) memoryInput.value = data.memory;
    lsSet(LS.profile, profileInput.value);
    lsSet(LS.memory, memoryInput.value);
    if (Object.keys(migrate).length) await api("/api/notes", { save: migrate });
  } catch (err) {
    notesStatus.textContent = err?.message || String(err);
  }
}

async function saveNotes() {
  clearTimeout(notesTimer);
  lsSet(LS.profile, profileInput.value);
  lsSet(LS.memory, memoryInput.value);
  if (!notesDirty || !passInput.value.trim()) return;
  notesDirty = false;
  try {
    const res = await api("/api/notes", { save: { profile: profileInput.value, memory: memoryInput.value } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(apiErrorMessage(res.status, data, "メモの保存"));
    notesStatus.textContent = "保存しました";
  } catch (err) {
    notesDirty = true;
    notesStatus.textContent = err?.message || String(err);
  }
}

// iOS は画面を離れるとマイクが止まることがある。戻ってきたら確認する
function onVisibility() {
  if (document.visibilityState !== "visible" || state === "idle") return;
  acquireWakeLock();
  audio?.ctx.resume?.().catch(() => {});
  const track = audio?.stream.getAudioTracks()[0];
  if (!track || track.readyState === "ended") stop("画面を離れたためマイクが止まりました。もう一度「開始」を押してください", true);
}

async function acquireWakeLock() {
  if (!("wakeLock" in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
    if (state === "idle") releaseWakeLock();
  } catch { wakeLock = null; }
}
function releaseWakeLock() {
  const wl = wakeLock;
  wakeLock = null;
  wl?.release().catch(() => {});
}

// ===== 通信・保存の小物 =====
function api(path, body, signal) {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Passphrase": passInput.value.trim() },
    body: JSON.stringify(body),
    signal,
  });
}

function apiErrorMessage(status, data, what) {
  if (data?.error === "invalid_passphrase") {
    settings.showModal();
    return "合言葉が違います（設定で入力し直してください）";
  }
  if (data?.error === "soniox_not_configured") return "Soniox のキーが未設定です（GitHub Secret に SONIOX_API_KEY を登録してデプロイしてください）";
  if (data?.error === "anthropic_not_configured") return "Claude のキーが未設定です（GitHub Secret に ANTHROPIC_API_KEY を登録してデプロイしてください）";
  return `${what}に失敗しました（${status} ${data?.error || ""} ${data?.message || ""}）`.replace(/\s+）/, "）");
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function validTurns(arr) {
  return Array.isArray(arr) ? arr.filter((t) => t && (t.who === "them" || t.who === "me") && typeof t.en === "string") : [];
}

function loadConvs() {
  let list = [];
  try {
    const arr = JSON.parse(lsGet(LS.convs) || "[]");
    if (Array.isArray(arr)) list = arr.filter((c) => c && typeof c.id === "string").map((c) => ({ ...c, turns: validTurns(c.turns), usage: { ...emptyUsage(), ...(c.usage || {}) } }));
  } catch {}
  // 以前の版(会話が1つだけ)の記録を引き継ぐ
  const old = (() => { try { return validTurns(JSON.parse(lsGet(LS.turns) || "[]")); } catch { return []; } })();
  if (old.length && !list.length) {
    const c = newConv();
    c.turns = old;
    list.push(c);
    lsSet(LS.current, c.id);
  }
  try { localStorage.removeItem(LS.turns); } catch {}
  return list;
}

// 今の会話を含めて保存する(空の会話は残さない。入りきらなければ古い会話から消す)
function saveTurns() {
  conv.updatedAt = Date.now();
  if (turns.length && !convs.includes(conv)) convs.push(conv);
  if (!turns.length && hasUsage(conv) && !convs.includes(conv)) convs.push(conv);
  convs = convs.filter((c) => c.turns.length || hasUsage(c)).sort((a, b) => a.startedAt - b.startedAt).slice(-MAX_CONVS);
  convs.slice(0, -DIAG_KEEP_CONVS).forEach((c) => { if (c !== conv) delete c.diag; }); // 診断ログは新しい会話の分だけ残す
  lsSet(LS.current, conv.id);
  for (;;) {
    try {
      localStorage.setItem(LS.convs, JSON.stringify(convs));
      return;
    } catch {
      if (convs.length <= 1) return;
      convs.shift();
    }
  }
}
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
