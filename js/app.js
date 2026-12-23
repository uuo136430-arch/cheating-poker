/* 主应用: 大厅/选桌选座/单人AI/联机房主/联机客人 — 统一用引擎 getView 渲染 */
(function () {
  'use strict';
  var E = window.PokerEngine;
  var $ = function (id) { return document.getElementById(id); };

  var TABLES = [
    { id: 't2', name: '双人桌', seats: 2, sb: 10, bb: 20, dealer: { name: '小雅', dress: 0x7e1f33, dressCss: '#7e1f33', hair: 0x2b1a12, hairStyle: 0 } },
    { id: 't3', name: '3 人桌', seats: 3, sb: 20, bb: 40, dealer: { name: '安娜', dress: 0x1e4f9c, dressCss: '#1e4f9c', hair: 0xd9a441, hairStyle: 1 } },
    { id: 't6', name: '6 人桌', seats: 6, sb: 50, bb: 100, dealer: { name: '菲菲', dress: 0x23202b, dressCss: '#2a2438', hair: 0x14100c, hairStyle: 2 } }
  ];
  var ROLE_KEYS = Object.keys(E.ROLES); // v1.21: 名单以引擎为准 (17 人), 选角面板与 AI 抽角共用此表
  /* v1.14: AI 对手就是九名角色本人, 不再有绰号人物, AI 座位的显示名恒等于其角色名
   * (E.ROLES[key].name), 引擎座位/3D 化身/名牌/日志自始至终只有角色这一套身份。
   * v1.15: 本游戏本来就允许同桌出现相同角色 —— 每个 AI 座位独立从全部角色中有放回
   * 随机抽取, 不排除真人所选角色、座位之间也不去重 (可与真人撞角, AI 之间也可重复)。 */
  function drawAiRoles(count) {
    var out = [];
    for (var i = 0; i < count; i++) out.push(ROLE_KEYS[Math.floor(Math.random() * ROLE_KEYS.length)]);
    return out;
  }
  var testAiRoles = null; // 冒烟测试钩子: 指定 AI 角色序列 (正常游玩恒为 null)

  var mode = 'solo';               // solo | host | guest
  var pendingTable = null, selSeat = 0, selRole = 'gaojin';
  var mySeat = -1, myTable = null; // 已入座
  var S = null;                    // 本地会话 {engine, ai:Set, table}
  var host = null, guest = null;   // Net 对象
  var hostOccupants = {};          // 房主桌: seat -> {name, role, connKey|null(房主), guest:bool}
  var guestLobby = null;           // 客人收到的房主桌信息 {tableId, seats:[...]}
  var guestPlayerId = null;
  var lastView = null;
  var driveTimer = null;
  var threeOK = false;             // THREE 初始化成功(对局 3D 可用)
  var fxState = { hand: -1, logCount: 0 }; // 技能特效: 已消费的过滤日志位置
  var wrapHome = null;             // #casinoWrap 在大厅里的原始位置(离桌时还原)

  /* ================= 表情互动 (v1.7) =================
   * 表情是公开互动, 不携带任何对局信息, 不进引擎、不影响结算; 真人只能手动点,
   * AI 由表现层情绪规则触发 (见 scanAiEmotions)。id 必须与 casino3d 的 EMOTES 一致。 */
  var EMOTES_META = [
    { id: 'guixiao', name: '鬼笑' }, { id: 'jianxiao', name: '奸笑' },
    { id: 'shuangxiao', name: '爽笑' }, { id: 'daxiao', name: '大笑' },
    { id: 'jingkong', name: '惊恐' }, { id: 'fennu', name: '愤怒' },
    { id: 'liuhan', name: '流汗' }, { id: 'sikao', name: '思考' },
    { id: 'ku', name: '哭' }, { id: 'tiaoxin', name: '挑衅' }
  ];
  var EMOTE_IDS = {};
  EMOTES_META.forEach(function (e) { EMOTE_IDS[e.id] = e.name; });
  var EMOTE_MS = 2500;
  var emoteState = {};   // playerId -> {emote, at, until} 当前正在显示的表情
  var emoteTimers = {};  // playerId -> 清除计时器
  var myLastEmoteAt = 0; // 本人发送冷却 (1 秒防刷屏)
  var aiEmoteScan = { hand: -1, logCount: 0, counts: {}, lastAt: {}, resultDone: false }; // AI 情绪扫描状态

  function currentMyId() { return mode === 'guest' ? guestPlayerId : (S ? S.humanId : null); }
  function paintEmoteIcons(root) {
    if (!window.Casino3D || !Casino3D.drawFaceIcon || !root || !root.querySelectorAll) return;
    root.querySelectorAll('[data-emote-icon]').forEach(function (cv) {
      try { Casino3D.drawFaceIcon(cv, cv.dataset ? cv.dataset.emoteIcon : cv.getAttribute('data-emote-icon')); } catch (err) {}
    });
  }
  /* 统一渲染入口: 真人手动、联机同步、AI 情绪都走这里 (同一渲染路径)。
     3D 里渲染到该玩家化身 (换脸+头顶气泡); 本人第一人称无化身, 只走 HUD 反馈。 */
  function clearTablePresentation() {
    // 表情、日志与上局可见牌均属于当前入座会话，不跨桌保留。
    Object.keys(emoteTimers).forEach(function (id) { clearTimeout(emoteTimers[id]); });
    emoteTimers = {}; emoteState = {}; myLastEmoteAt = 0;
    aiEmoteScan = { hand: -1, logCount: 0, counts: {}, lastAt: {}, resultDone: false };
    if (driveTimer) { clearTimeout(driveTimer); driveTimer = null; }
    lastView = null;
    fxState = { hand: -1, logCount: 0 };
    ['boardCards', 'opponents', 'myCards', 'myInfo', 'logList', 'waitInfo'].forEach(function (id) { $(id).innerHTML = ''; });
    $('streetInfo').textContent = '等待开始';
    $('potInfo').textContent = '';
    $('intelList').textContent = '暂无情报';
    $('phasePanel').innerHTML = '<h4>等待开始</h4>';
    $('resultBanner').textContent = '';
    $('resultBanner').classList.add('hidden');
    var fx = $('myEmoteFx');
    if (fx) { fx.innerHTML = ''; fx.classList.add('hidden'); }
  }
  function showEmoteFx(playerId, emoteId) {
    if (!playerId || !EMOTE_IDS[emoteId] || !myTable || !lastView ||
        $('tableView').classList.contains('hidden') ||
        !lastView.players.some(function (p) { return p.id === playerId; })) return;
    var now = Date.now();
    var prev = emoteState[playerId];
    if (prev && now - prev.at < 1000) return; // 同一玩家 1 秒内重复触发直接丢弃 (防刷屏)
    emoteState[playerId] = { emote: emoteId, at: now, until: now + EMOTE_MS };
    if (emoteTimers[playerId]) clearTimeout(emoteTimers[playerId]);
    var timer = setTimeout(function () {
      if (emoteTimers[playerId] !== timer) return; // 离桌或被新表情替代的回调不再生效
      delete emoteTimers[playerId];
      delete emoteState[playerId];
      if (lastView && myTable && !$('tableView').classList.contains('hidden')) renderGame(lastView);
    }, EMOTE_MS + 60);
    emoteTimers[playerId] = timer;
    if (threeOK && window.Casino3D && Casino3D.showEmote && myTable && lastView) {
      var slot = lastView.players.findIndex(function (p) { return p.id === playerId; });
      if (slot >= 0) { try { Casino3D.showEmote(myTable.id, slot, emoteId); } catch (err) {} }
    }
    if (lastView) renderGame(lastView); // DOM 气泡 + 本人 HUD 反馈
  }
  function myEmote(emoteId) {
    var now = Date.now();
    if (now - myLastEmoteAt < 1000) return; // 发送端冷却
    var myId = currentMyId();
    if (!myId) return;
    myLastEmoteAt = now;
    if (mode === 'guest') {
      if (guest) guest.send({ type: 'emote', emote: emoteId }); // 房主会回播给全桌 (含本人)
      showEmoteFx(myId, emoteId); // 本地先行反馈, 不等回播
      return;
    }
    showEmoteFx(myId, emoteId);
    if (mode === 'host') broadcastEmote(myId, emoteId);
  }
  function broadcastEmote(playerId, emoteId) {
    if (host) host.broadcast({ type: 'emote', playerId: playerId, emote: emoteId });
  }
  function buildEmoteBar() {
    var bar = $('emoteBar');
    if (!bar) return;
    bar.innerHTML = '<span class="emoteTitle">表情互动</span>' + EMOTES_META.map(function (e) {
      return '<button type="button" class="emoteBtn" data-emote="' + e.id + '" title="' + e.name + '">' +
        '<canvas width="34" height="34" data-emote-icon="' + e.id + '"></canvas><span>' + e.name + '</span></button>';
    }).join('');
    bar.querySelectorAll('[data-emote]').forEach(function (b) {
      b.onclick = function () {
        b.classList.add('pressed');
        setTimeout(function () { b.classList.remove('pressed'); }, 220);
        myEmote(b.dataset ? b.dataset.emote : b.getAttribute('data-emote'));
      };
    });
    paintEmoteIcons(bar);
  }

  /* ---------- AI 自动表情 (表现层情绪规则, 不进引擎) ----------
   * 数据来源: solo/host 模式下 app 可见的引擎全量日志 + result。
   * 节制: 每名 AI 每手最多 2 次、两次间隔 ≥3 秒、带概率, 避免刷屏。 */
  function aiEmote(pid, emoteId, prob) {
    if (!S || !S.ai.has(pid)) return;
    if (Math.random() > (prob == null ? 1 : prob)) return;
    var now = Date.now();
    if (aiEmoteScan.lastAt[pid] && now - aiEmoteScan.lastAt[pid] < 3000) return;
    if ((aiEmoteScan.counts[pid] || 0) >= 2) return;
    aiEmoteScan.counts[pid] = (aiEmoteScan.counts[pid] || 0) + 1;
    aiEmoteScan.lastAt[pid] = now;
    showEmoteFx(pid, emoteId);
    if (mode === 'host') broadcastEmote(pid, emoteId);
  }
  function aiEmoteByName(name, emoteId, prob) {
    if (!S) return;
    var p = S.engine.players.find(function (x) { return x.name === name; });
    if (p) aiEmote(p.id, emoteId, prob);
  }
  function scanAiEmotions() {
    if (!S || mode === 'guest') return;
    var e = S.engine;
    if (e.handIndex !== aiEmoteScan.hand) {
      aiEmoteScan = { hand: e.handIndex, logCount: 0, counts: {}, lastAt: aiEmoteScan.lastAt || {}, resultDone: false };
    }
    var logs = e.logs || [];
    for (var i = aiEmoteScan.logCount; i < logs.length; i++) {
      var L = logs[i]; if (!L || !L.text) continue;
      var m;
      if ((m = L.text.match(/荷官判罚: (.+?) 的造牌/))) aiEmoteByName(m[1], 'jingkong', 0.95); // 自己造牌被荷官判罚 -> 惊恐
      else if ((m = L.text.match(/摊牌核查: (.+?) 的搓牌造牌被发现/))) aiEmoteByName(m[1], 'jingkong', 0.95);
      else if (L.to && S.ai.has(L.to) && L.text.indexOf('你的「') === 0 && L.text.indexOf('抵消了') > 0) {
        aiEmote(L.to, Math.random() < 0.6 ? 'fennu' : 'liuhan', 0.9); // 自己的技能被抵消 -> 愤怒/流汗
      } else if (L.to && S.ai.has(L.to) && L.text.indexOf('你用「') === 0 && L.text.indexOf('抵消了') > 0) {
        aiEmote(L.to, 'guixiao', 0.35); // 成功抵消别人的技能 -> 鬼笑 (低概率)
      }
    }
    aiEmoteScan.logCount = logs.length;
    if (e.phase === 'complete' && e.result && !aiEmoteScan.resultDone) {
      aiEmoteScan.resultDone = true;
      var bb = e.bigBlind || 20;
      var winners = e.result.winners || [];
      winners.forEach(function (w) {
        if (!S.ai.has(w.id)) return;
        if (w.hand && ['同花顺', '四条', '葫芦'].indexOf(w.hand) >= 0) aiEmote(w.id, 'guixiao', 0.8); // 摊牌大牌赢池 -> 鬼笑
        else if (w.amount >= 25 * bb) aiEmote(w.id, Math.random() < 0.5 ? 'shuangxiao' : 'daxiao', 0.9); // 赢大池 -> 爽笑/大笑
      });
      e.players.forEach(function (p) {
        if (!S.ai.has(p.id)) return;
        var won = winners.some(function (w) { return w.id === p.id; });
        if (!won && p.totalInvested >= 25 * bb) aiEmote(p.id, 'ku', 0.6); // 输掉大池 -> 哭
      });
    }
  }

  /* v1.16: 入座起始筹码 = 本桌大盲 × 100 (各桌统一 100 BB 深度)。
     旧版写死 1000 筹码: 双人桌(大盲 20)=50 BB、3 人桌(大盲 40)=25 BB、6 人桌(大盲 100)=10 BB, 深度参差。
     startChips(table) 是前端唯一的买入口径: 入座买入 / 大厅桌卡买入显示 / 破产补给 全部走它。 */
  function startChips(table) { return (table ? table.bb : 20) * 100; }
  /* v1.6: 金额呈现统一走引擎的 formatBB/toBB, 禁止各处自己拼数字。
     fmtBB(chips[, unit]) -> "X BB" 文案; bbNum -> BB 数值 (输入框回填用)。
     unit 缺省取当前桌大盲 (myTable.bb), 大厅桌卡按各桌自己的大盲传参。 */
  function fmtBB(chips, unit) { return E.formatBB(chips, unit || (myTable ? myTable.bb : 20)); }
  function bbNum(chips, unit) { return E.toBB(chips, unit || (myTable ? myTable.bb : 20)); }
  function curBB() { return myTable ? myTable.bb : 20; }

  function myName() { return ($('nickname').value || '玩家').trim() || '玩家'; }
  function tableById(id) { return TABLES.find(function (t) { return t.id === id; }); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* ================= 大厅渲染 ================= */
  function renderLobby() {
    var html = '';
    TABLES.forEach(function (t) {
      var taken = takenSeats(t.id);
      var dots = '';
      for (var i = 0; i < t.seats; i++) dots += '<div class="seatDot' + (taken[i] ? ' taken' : '') + '">' + (i + 1) + '</div>';
      html += '<div class="tableCard"><h3>' + t.name + ' <span class="small">盲注 ' + fmtBB(t.sb, t.bb) + ' / ' + fmtBB(t.bb, t.bb) + ' · 买入 ' + fmtBB(startChips(t), t.bb) + '</span></h3>' +
        '<div class="dealerChip"><span class="dealerFace" style="background:' + t.dealer.dressCss + '"></span><span>荷官: <b>' + t.dealer.name + '</b> 在线发牌</span></div>' +
        '<div class="seatDots">' + dots + '</div>' +
        '<div class="row">' +
        (mode === 'guest'
          ? (guestLobby && guestLobby.tableId === t.id ? '<button data-sit="' + t.id + '">入座联机桌</button>' : '<span class="small">等待加入房主的牌桌</span>')
          : '<button data-sit="' + t.id + '">单人练习入座</button> <button data-host="' + t.id + '">联机开桌(房主)</button>') +
        '</div></div>';
    });
    $('tableList').innerHTML = html;
    document.querySelectorAll('[data-sit]').forEach(function (b) { b.onclick = function () { openSit(tableById(b.dataset.sit), mode === 'guest' ? 'guest' : 'solo'); }; });
    document.querySelectorAll('[data-host]').forEach(function (b) { b.onclick = function () { createRoom(tableById(b.dataset.host)); }; });
  }
  function takenSeats(tableId) {
    var taken = {};
    if (mode === 'host' && myTable && myTable.id === tableId) Object.keys(hostOccupants).forEach(function (s) { taken[s] = hostOccupants[s]; });
    if (mode === 'guest' && guestLobby && guestLobby.tableId === tableId) guestLobby.seats.forEach(function (s) { if (s) taken[s.seat] = s; });
    return taken;
  }

  /* ================= 入座面板 ================= */
  function openSit(table, m) {
    pendingTable = table; selSeat = 0; selRole = 'gaojin';
    var taken = takenSeats(table.id);
    while (taken[selSeat] && selSeat < table.seats) selSeat++;
    $('sitTitle').textContent = '入座 · ' + table.name + '(荷官 ' + table.dealer.name + ')';
    renderSeatPicker(); renderRolePicker();
    $('sitPanel').classList.remove('hidden');
    $('sitPanel').scrollIntoView({ behavior: 'smooth' });
    if (window.Casino3D) Casino3D.walkTo(table.id);
  }
  function renderSeatPicker() {
    var taken = takenSeats(pendingTable.id), html = '';
    for (var i = 0; i < pendingTable.seats; i++)
      html += '<button data-seat="' + i + '" ' + (taken[i] ? 'disabled' : '') + ' class="' + (selSeat === i ? 'sel' : '') + '">' + (i + 1) + ' 号位' + (taken[i] ? '(有人)' : '') + '</button>';
    $('seatPicker').innerHTML = html;
    document.querySelectorAll('[data-seat]').forEach(function (b) { b.onclick = function () { selSeat = +b.dataset.seat; renderSeatPicker(); }; });
  }
  function renderRolePicker() {
    $('rolePicker').innerHTML = ROLE_KEYS.map(function (k) {
      var r = E.ROLES[k];
      var sks = r.skills.map(function (s) { return '· ' + E.SKILLS[s].name + '(' + (E.SKILLS[s].kind === 'defense' ? '防御' : (E.SKILLS[s].kind === 'passive' ? '被动' : '主动')) + '): ' + E.SKILLS[s].desc; }).join('<br>');
      return '<div class="roleCard' + (selRole === k ? ' sel' : '') + '" data-role="' + k + '"><b>' + r.name + '</b> <span class="small">' + r.title + '</span><div class="sk">' + sks + '</div></div>';
    }).join('');
    document.querySelectorAll('[data-role]').forEach(function (el) { el.onclick = function () { selRole = el.dataset.role; renderRolePicker(); }; });
  }
  $('btnCancelSit').onclick = function () { $('sitPanel').classList.add('hidden'); };
  $('btnConfirmSit').onclick = function () {
    $('sitPanel').classList.add('hidden');
    if (mode === 'guest') { guestSit(); return; }
    if (mode === 'host' && host) { hostSit(); return; }
    soloSit();
  };

  /* ================= 单人模式 ================= */
  function soloSit() {
    myTable = pendingTable; mySeat = selSeat;
    var occ = {};
    occ[mySeat] = { name: myName(), role: selRole };
    var aiRoles = testAiRoles ? testAiRoles.slice(0, myTable.seats - 1) : drawAiRoles(myTable.seats - 1);
    testAiRoles = null;
    var aiIdx = 0;
    for (var i = 0; i < myTable.seats; i++) if (i !== mySeat) {
      var rk = aiRoles[aiIdx++];
      occ[i] = { name: E.ROLES[rk].name, role: rk, ai: true };
    }
    buildSession(occ, 'seat' + mySeat);
    enterTableView();
    startNewHand();
  }

  /* ================= 会话/引擎 ================= */
  function buildSession(occ, humanId) {
    var eng = new E.Engine({ seed: (Date.now() % 100000) + Math.floor(Math.random() * 1000), smallBlind: myTable.sb, bigBlind: myTable.bb });
    var ai = new Set();
    for (var i = 0; i < myTable.seats; i++) {
      var o = occ[i];
      if (!o) continue;
      eng.addPlayer({ id: 'seat' + i, name: o.name, role: o.role, chips: startChips(myTable) });
      if (o.ai) ai.add('seat' + i);
    }
    S = { engine: eng, ai: ai, humanId: humanId };
  }
  function startNewHand() {
    if (!S) return;
    var e = S.engine;
    if (e.phase !== 'complete' && e.phase !== 'idle') return; // 对局进行中忽略「开始对局」的重复点击 (引擎层也会抛错拦截)
    var withChips = e.players.filter(function (p) { return p.chips > 0; });
    if (withChips.length < 2) e.players.forEach(function (p) { if (p.chips <= 0) p.chips = startChips(myTable); }); // 娱乐补给: 只补破产玩家 (补本桌 100 BB 买入额), 不重置有筹码玩家的筹码 (v1.4 修复; 金额 v1.16 改按桌)
    e.startHand();
    afterEngineChange();
  }
  function afterEngineChange() {
    renderGame();
    if (mode === 'host') broadcastViews();
    scanAiEmotions(); // AI 情绪反应 (表现层, 不进引擎)
    scheduleDrive();
  }
  function needsAI() {
    if (!S) return false;
    var e = S.engine;
    if (e.phase === 'skill') return [...e.awaiting].some(function (id) { return S.ai.has(id); });
    if (e.phase === 'betting') return e.currentActorId && S.ai.has(e.currentActorId);
    return false;
  }
  function scheduleDrive() {
    if (driveTimer || !needsAI()) return;
    driveTimer = setTimeout(function () { driveTimer = null; stepAI(); }, 600);
  }
  function stepAI() {
    if (!S) return;
    var e = S.engine, acted = false;
    if (e.phase === 'skill') {
      for (const id of [...e.awaiting]) if (S.ai.has(id)) { e.submitSkill(id, aiSkill(e, id)); acted = true; break; }
    } else if (e.phase === 'betting' && e.currentActorId && S.ai.has(e.currentActorId)) {
      var actorP = e.player(e.currentActorId);
      if (actorP && actorP.pendingReveal) e.submitReveal(actorP.id, aiReveal(e, actorP.id)); // v1.21: AI 先自选亮牌 (枪口逼牌), 再下注
      if (actorP && actorP.pendingChoice) e.submitChoice(actorP.id, aiChoice(e, actorP.id)); // v1.8: AI 先做将计就计待决, 再下注
      e.submitAction(e.currentActorId, aiBet(e, e.currentActorId)); acted = true;
    }
    if (acted) afterEngineChange(); else { renderGame(); if (mode === 'host') broadcastViews(); }
  }

  /* ================= AI 策略 (实现在 js/ai.js, 按角色×街道, 有模拟统计验证) ================= */
  var AI = window.PokerAI;
  function aiSkill(e, id) { return AI ? AI.aiSkill(E, e, id, Math.random) : null; }
  function aiBet(e, id) { return AI ? AI.aiBet(E, e, id, Math.random) : { type: 'check' }; }
  function aiChoice(e, id) { return AI && AI.aiChoice ? AI.aiChoice(E, e, id, Math.random) : true; }
  function aiReveal(e, id) { return AI && AI.aiReveal ? AI.aiReveal(E, e, id, Math.random) : 0; }

  /* ================= 联机: 房主 ================= */
  function createRoom(table) {
    if (!window.Net || !Net.available()) { alert('PeerJS 未加载,联机不可用(可先玩单人模式)'); return; }
    var code = Net.makeCode();
    mode = 'host'; myTable = table;
    hostOccupants = {};
    host = new Net.Host(code, {
      onReady: function (c) {
        $('roomCode').textContent = c;
        $('roomCodeBox').classList.remove('hidden');
        $('connStatus').textContent = '联机房主 · 房间 ' + c;
        openSit(table, 'host');
      },
      onError: function (m) { alert(m); },
      onHello: function (key, msg) {
        host.conns[key] && host.conns[key].open && host.conns[key].send({ type: 'welcome', tableId: myTable.id, seats: lobbySeats() });
      },
      onSit: function (key, msg) {
        if (hostOccupants[msg.seat] || msg.seat >= myTable.seats) return;
        hostOccupants[msg.seat] = { name: msg.name, role: msg.role, connKey: key, guest: true };
        host.bindPlayer(key, 'seat' + msg.seat);
        host.conns[key].send({ type: 'sitOk', playerId: 'seat' + msg.seat });
        pushLobbyToGuests();
        renderLobby();
        if (S) { /* 已在对局中: 下一手生效 */ }
        updateWaitInfo();
      },
      onAction: function (key, msg) {
        var pid = host.playerOf(key);
        if (!pid || !S) return;
        applyAction(pid, msg.kind, msg.payload);
      },
      onEmote: function (key, msg) { // 客人表情: 房主本地渲染 + 转发全桌 (含发送者, 其本地已先行反馈, 重复触发会被渲染冷却合并)
        var pid = host.playerOf(key);
        if (!pid || !msg || !EMOTE_IDS[msg.emote]) return;
        showEmoteFx(pid, msg.emote);
        broadcastEmote(pid, msg.emote);
      },
      onLeave: function (key) {
        var pid = host.playerOf(key);
        if (pid && S) { S.ai.add(pid); scheduleDrive(); } // 掉线由 AI 接管
        Object.keys(hostOccupants).forEach(function (s) { if (hostOccupants[s].connKey === key) delete hostOccupants[s]; });
        pushLobbyToGuests(); updateWaitInfo();
      }
    });
  }
  function lobbySeats() {
    var arr = [];
    Object.keys(hostOccupants).forEach(function (s) { arr.push({ seat: +s, name: hostOccupants[s].name, role: hostOccupants[s].role }); });
    return arr;
  }
  function pushLobbyToGuests() {
    if (!host) return;
    Object.keys(host.conns).forEach(function (k) { var c = host.conns[k]; if (c.open) c.send({ type: 'lobby', tableId: myTable.id, seats: lobbySeats() }); });
  }
  function hostSit() {
    mySeat = selSeat;
    hostOccupants[mySeat] = { name: myName(), role: selRole, connKey: null, guest: false };
    pushLobbyToGuests();
    enterTableView();
    updateWaitInfo();
  }
  function updateWaitInfo() {
    if (mode !== 'host') return;
    var names = lobbySeats().map(function (s) { return (s.seat + 1) + '号 ' + s.name + (s.name !== E.ROLES[s.role].name ? '(' + E.ROLES[s.role].name + ')' : ''); }).join('、');
    $('waitInfo').textContent = '已入座: ' + (names || '暂无') + ' · 凑齐≥2人后点「开始对局」(勾选AI补位可补满空位)';
  }
  function broadcastViews() {
    if (!host || !S) return;
    Object.keys(hostOccupants).forEach(function (s) {
      var o = hostOccupants[s];
      if (o.guest) host.sendTo('seat' + s, { type: 'view', view: S.engine.getView('seat' + s) });
    });
  }
  function hostStart() {
    var occ = {};
    Object.keys(hostOccupants).forEach(function (s) { occ[s] = { name: hostOccupants[s].name, role: hostOccupants[s].role, ai: false }; });
    if (Object.keys(occ).length < 2 && !$('chkAIFill').checked) { alert('至少需要 2 名玩家(或勾选 AI 补位)'); return; }
    if ($('chkAIFill').checked) {
      var fillRoles = drawAiRoles(myTable.seats - Object.keys(occ).length);
      var fi = 0;
      for (var i = 0; i < myTable.seats; i++) if (!occ[i]) { var frk = fillRoles[fi++]; occ[i] = { name: E.ROLES[frk].name, role: frk, ai: true }; }
    }
    if (!S) buildSession(occ, 'seat' + mySeat);
    else { // 后续手: 保持原引擎与筹码; 新加入的客人下一手起以 AI 位/观战处理(原型简化)
    }
    startNewHand();
  }

  /* ================= 联机: 客人 ================= */
  $('btnJoinRoom').onclick = function () {
    var code = ($('joinCode').value || '').trim().toUpperCase();
    if (!code) { alert('请输入房间码'); return; }
    if (!window.Net || !Net.available()) { alert('PeerJS 未加载,联机不可用'); return; }
    $('joinStatus').textContent = '连接中…';
    guest = new Net.Guest({
      onOpen: function () { guest.send({ type: 'hello', name: myName() }); },
      onError: function (m) { $('joinStatus').textContent = m; },
      onClose: function () { $('joinStatus').textContent = '与房主的连接已断开'; },
      onMessage: function (msg) {
        if (msg.type === 'welcome' || msg.type === 'lobby') {
          guestLobby = { tableId: msg.tableId, seats: msg.seats };
          mode = 'guest';
          $('joinStatus').textContent = '已连上房主!请选择下方牌桌入座';
          $('connStatus').textContent = '联机客人 · 已加入房间';
          renderLobby();
        } else if (msg.type === 'sitOk') {
          guestPlayerId = msg.playerId;
          enterTableView();
          $('waitInfo').textContent = '已入座,等待房主开始对局…';
        } else if (msg.type === 'emote') { // 房主转发的全桌表情 (含本人回播, 与本地先行反馈由渲染冷却合并)
          if (msg.playerId) showEmoteFx(msg.playerId, msg.emote);
        } else if (msg.type === 'view') {
          lastView = msg.view;
          if ($('tableView').classList.contains('hidden')) enterTableView();
          renderGame(msg.view);
        }
      }
    });
    guest.connect(code);
  };
  function guestSit() {
    myTable = pendingTable; mySeat = selSeat;
    guest.send({ type: 'sit', seat: selSeat, role: selRole, name: myName() });
    $('waitInfo').textContent = '已发送入座请求…';
  }

  /* ================= 动作路由 ================= */
  function applyAction(pid, kind, payload) {
    if (!S) return;
    var e = S.engine, ok = false;
    if (kind === 'skill') ok = e.submitSkill(pid, payload || null);
    else if (kind === 'choice') ok = e.submitChoice(pid, !!(payload && payload.keep)); // v1.8 将计就计待决 (联机走现有动作通道)
    else if (kind === 'reveal') ok = e.submitReveal(pid, payload && payload.slot); // v1.21 枪口逼牌自选亮牌 (同一动作通道)
    else if (kind === 'bet') ok = e.submitAction(pid, payload);
    if (ok !== false) afterEngineChange();
    else { renderGame(); if (mode === 'host') broadcastViews(); }
    return ok;
  }
  function myAction(kind, payload) {
    if (kind === 'bet') betPanelSignature = null; // 已提交，不把输入沿用到后续行动
    if (mode === 'guest') { guest && guest.send({ type: 'action', kind: kind, payload: payload }); return; }
    applyAction(S ? S.humanId : null, kind, payload);
  }

  /* ================= 牌桌视图 ================= */
  function enterTableView() {
    clearTablePresentation();
    betPanelSignature = null;
    skillPanelSignature = null; // 新座席/会话不得沿用上局未提交选项
    $('lobbyView').classList.add('hidden');
    $('tableView').classList.remove('hidden');
    // 大厅元素(摇杆/大厅操作提示)只属于大厅: 入座后隐藏, 离桌恢复 (画布会被搬进牌桌区, 必须显式处理)
    $('joystick').style.display = 'none';
    $('lobbyHint').style.display = 'none';
    // 把 3D 画布搬进牌桌区: 对局全程 3D 牌桌, DOM 只做 HUD
    if (threeOK) {
      var wrap = $('casinoWrap');
      if (!wrapHome) wrapHome = { parent: wrap.parentNode, next: wrap.nextSibling };
      $('tableView').insertBefore(wrap, $('felt'));
      wrap.classList.add('inTable');
      $('tableView').classList.add('mode3d');
      fxState = { hand: -1, logCount: 0 };
      if (window.Casino3D && Casino3D.resize) setTimeout(function () { Casino3D.resize(); }, 30);
    }
    $('tableInfo').textContent = myTable.name + ' · 盲注 ' + fmtBB(myTable.sb) + '/' + fmtBB(myTable.bb) + ' · 荷官 ' + myTable.dealer.name;
    $('dealerBar').innerHTML = '<span class="dealerFace" style="background:' + myTable.dealer.dressCss + '"></span><b>荷官 ' + myTable.dealer.name + '</b> <span class="small">发牌中 · 中立裁判</span>';
    $('hostControls').classList.toggle('hidden', mode === 'guest');
    $('btnStartHand').textContent = mode === 'solo' ? '开始对局 / 下一手' : '开始对局 / 下一手(房主)';
    if (window.Casino3D) Casino3D.setTableView(myTable.id, mySeat);
    if (mode !== 'guest') renderGame();
  }
  $('btnLeave').onclick = function () {
    betPanelSignature = null;
    skillPanelSignature = null;
    if (S && S.engine && S.engine.phase !== 'complete' && S.engine.phase !== 'idle') {
      // 中途离桌 = 当前手弃牌
      var me = S.engine.player(S.humanId);
      if (me && !me.folded && S.engine.phase === 'betting' && S.engine.currentActorId === S.humanId) S.engine.submitAction(S.humanId, { type: 'fold' });
      if (me) S.ai.add(S.humanId);
    }
    if (host) { host.destroy(); host = null; }
    if (guest) { guest.destroy(); guest = null; }
    S = null; mode = 'solo'; myTable = null; hostOccupants = {}; guestLobby = null;
    clearTablePresentation();
    $('connStatus').textContent = '单人模式';
    $('roomCodeBox').classList.add('hidden');
    // 3D 画布搬回大厅
    if (wrapHome) {
      var wrap = $('casinoWrap');
      wrap.classList.remove('inTable');
      wrapHome.parent.insertBefore(wrap, wrapHome.next);
      $('tableView').classList.remove('mode3d');
      if (window.Casino3D && Casino3D.resize) setTimeout(function () { Casino3D.resize(); }, 30);
    }
    $('tableView').classList.add('hidden');
    $('lobbyView').classList.remove('hidden');
    $('joystick').style.display = '';
    $('lobbyHint').style.display = '';
    if (window.Casino3D) Casino3D.setLobbyView();
    renderLobby();
  };
  $('btnStartHand').onclick = function () {
    if (mode === 'host') hostStart();
    else if (mode === 'solo') { if (S) startNewHand(); }
  };

  function cardHtml(c, back) {
    if (back || (c && c.masked)) return '<div class="card back">X</div>'; // v1.9: 被发功蒙眼遮蔽的底牌显示为牌背
    if (!c) return '<div class="card empty">.</div>';
    var red = c.suit === 'h' || c.suit === 'd';
    var suit = { s: '♠', h: '♥', d: '♦', c: '♣' }[c.suit];
    var rank = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[c.rank] || c.rank;
    return '<div class="card' + (red ? ' red' : '') + '"><span>' + rank + '</span><span>' + suit + '</span></div>';
  }
  function renderGame(view) {
    if (!myTable || $('tableView').classList.contains('hidden')) return;
    if (!view) {
      if (mode === 'guest') { view = lastView; if (!view) return; }
      else if (S) view = S.engine.getView(S.humanId);
      else return;
    }
    lastView = view;
    var myId = mode === 'guest' ? guestPlayerId : (S ? S.humanId : null);
    // 3D 牌桌同步 + 技能特效(特效只由「我能看到的过滤日志」驱动, 不泄露隐藏信息)
    if (threeOK && window.Casino3D && Casino3D.syncTable) {
      try { Casino3D.syncTable(view, myId); } catch (err) {}
      driveFxFromLogs(view, myId);
    }
    $('streetInfo').textContent = '第 ' + view.handIndex + ' 手 · ' + view.streetName + ' · 阶段: ' + ({ skill: '技能提交', betting: '下注', complete: '本手结束', idle: '等待开始' }[view.phase] || view.phase);
    $('potInfo').textContent = '底池 ' + fmtBB(view.pot);
    var board = view.board.map(function (c) { return cardHtml(c); }).join('');
    for (var i = view.board.length; i < 5; i++) board += cardHtml(null);
    $('boardCards').innerHTML = board;
    // 对手
    $('opponents').innerHTML = view.players.filter(function (p) { return p.id !== myId; }).map(function (p) {
      var cards = p.hole ? p.hole.map(function (c) { return cardHtml(c); }).join('') : Array(p.holeCount).fill(cardHtml(null, true)).join('');
      var es = emoteState[p.id]; // v1.7: 对手名牌上方的表情气泡 (DOM 版, 与 3D 气泡同步)
      var bubbleHtml = es ? '<div class="emoteBubble"><canvas width="46" height="46" data-emote-icon="' + es.emote + '"></canvas><span>' + esc(EMOTE_IDS[es.emote] || '') + '</span></div>' : '';
      return '<div class="opp' + (view.actorId === p.id ? ' turn' : '') + (p.folded ? ' folded' : '') + '">' + bubbleHtml +
        '<div class="nm">' + esc(p.name) + (p.name !== p.roleName ? ' <span class="mini">' + p.roleName + (p.isButton ? ' · 庄' : '') + '</span>' : (p.isButton ? ' <span class="mini">庄</span>' : '')) + '</div>' +
        '<div class="cards">' + cards + '</div>' +
        // 对手名牌只显示公开信息(昵称/角色/筹码/注额/状态): 技能使用情况是隐藏信息, 绝不在名牌出现;
        // 自己的已用技能只在下方自己的技能面板里看
        '<div class="mini">筹码 ' + fmtBB(p.chips) + (p.streetBet ? ' · 本轮注 ' + fmtBB(p.streetBet) : '') + (p.folded ? ' · 已弃牌' : '') + (p.allin ? ' · 全下' : '') + '</div>' + '</div>';
    }).join('');
    // 自己
    if (view.me) {
      $('myCards').innerHTML = view.me.hole.map(function (c) { return cardHtml(c); }).join('');
      var meP = view.players.find(function (p) { return p.id === myId; });
      $('myInfo').innerHTML = '<b>' + esc(meP ? meP.name : '') + '</b>' + (meP && meP.name !== meP.roleName ? '(' + meP.roleName + ')' : '') + ' · 筹码 ' + fmtBB(view.me.chips) +
        (meP && meP.streetBet ? ' · 本轮注 ' + fmtBB(meP.streetBet) : '');
      renderIntel(view);
    }
    // 结果
    if (view.phase === 'complete' && view.result) {
      $('resultBanner').classList.remove('hidden');
      $('resultBanner').textContent = '🏆 ' + view.result.message + (mode !== 'guest' ? ' — 点上方「开始对局 / 下一手」继续' : ' — 等待房主开始下一手');
    } else $('resultBanner').classList.add('hidden');
    // 日志
    $('logList').innerHTML = view.logs.slice(-80).map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('');
    $('logList').scrollTop = $('logList').scrollHeight;
    renderPhasePanel(view, myId);
    // v1.7: 本人第一人称看不到自己的脸 — 触发表情时在 HUD 飘一个同款气泡做即时反馈
    var myEs = myId ? emoteState[myId] : null;
    var fx = $('myEmoteFx');
    if (fx) {
      if (myEs) {
        fx.innerHTML = '<div class="emoteBubble mine"><canvas width="46" height="46" data-emote-icon="' + myEs.emote + '"></canvas><span>' + esc(EMOTE_IDS[myEs.emote] || '') + ' · 已发送</span></div>';
        fx.classList.remove('hidden');
      } else {
        fx.innerHTML = '';
        fx.classList.add('hidden');
      }
    }
    paintEmoteIcons($('opponents'));
    if (fx) paintEmoteIcons(fx);
  }
  /* v1.13 技能流光的技能名集合 (与 casino3d 的类别映射同名同口径, 共 48 个) */
  var AURA_SKILLS = {};
  ['控牌洗牌', '飞牌换底', '魔术换景', '废牌回收', '听声辨点', '透视眼', '预言标记', '记号眼', '观察入微', '耳听八方',
   '梦境干扰', '飞针封穴', '死亡凝视', '催眠术', '发功蒙眼', '搓牌变牌', '瞬间换牌', '借刀换牌',
   '千术预警', '意念对抗', '暗中反制', '障眼遁术', '将计就计', '替身娃娃', '以身挡牌', '功力护罩', '狗屎运',
   '狙击标记', '枪口逼牌', '杀手直觉', '直觉感应', '以柔克刚', '以静制动', '窃取牌序', '移花接木', '反间之计',
   '一眼穿心', '赶尽杀绝', '睚眦必报', '请君入瓮', '反客为主', '暗度陈仓',
   '烂牌翻身', '小偷小摸', '死皮赖脸', '雾里看花', '真假如梦', '心有灵犀']
    .forEach(function (s) { AURA_SKILLS[s] = 1; });

  /* 技能 3D 特效: 只读本玩家过滤后的日志(view.logs 已按接收者过滤),
     暗反制的假换牌日志只出现在被骗者自己的日志里, 因此假动画也只在他屏幕上播。 */
  function driveFxFromLogs(view, myId) {
    if (!myTable || !window.Casino3D) return;
    if (view.handIndex !== fxState.hand) fxState = { hand: view.handIndex, logCount: 0 };
    var slotOf = {};
    view.players.forEach(function (p, i) { slotOf[p.name] = i; });
    var mySlot = view.players.findIndex(function (p) { return p.id === myId; });
    var tid = myTable.id, m;
    var fresh = view.logs.slice(fxState.logCount);
    fxState.logCount = view.logs.length;
    fresh.forEach(function (line) {
      /* v1.13 技能流光: 同一份过滤日志上, 按「技能名 + 可判定发动者」给发动者加类别色光环。
       * 发动者只认两种句式: 行首「你…」= 本人; 行首「玩家名+动词/的」= 该玩家。
       * 判定不出就跳过绝不猜 — 第三方在过滤日志里根本看不到的技能, 这里同样不会触发任何特效。
       * 「瞬间换牌」「飞牌换底」由 fxSwap/fxRedraw 内部自带光环, 此处不重复触发。 */
      try {
        var sm = line.match(/「(.+?)」/);
        if (sm && AURA_SKILLS[sm[1]] && sm[1] !== '瞬间换牌' && sm[1] !== '飞牌换底' && Casino3D.fxAura) {
          var caster = -1;
          if (line.indexOf('你') === 0) caster = mySlot;
          else {
            var cm = line.match(/^(.+?)(?:用「|使用「|发动「|表演「|的「)/);
            if (cm && slotOf[cm[1]] !== undefined) caster = slotOf[cm[1]];
          }
          if (caster >= 0) Casino3D.fxAura(tid, caster, sm[1]);
        }
      } catch (err2) {}
      try {
        if (line.includes('控牌洗牌')) Casino3D.fxShuffle(tid);
        else if ((m = line.match(/你用「瞬间换牌」与 (.+?) 交换/))) Casino3D.fxSwap(tid, mySlot, slotOf[m[1]]);
        else if ((m = line.match(/(.+?) 用「瞬间换牌」与你交换/))) Casino3D.fxSwap(tid, mySlot, slotOf[m[1]]);
        else if ((m = line.match(/你用「听声辨点」得知: (.+?) 的一张底牌/))) Casino3D.fxHighlight(tid, 'hole', slotOf[m[1]], 0);
        // 2026-12-05: 原「对你使用了「听声辨点」→ 给被侦查者自己底牌打高亮」的分支已删除 —
        // 情报技能暗中进行, 引擎不再向目标发该通知日志, 目标客户端不得出现任何被侦查特效。
        else if (line.includes('你用「透视眼」看到下一张公共牌')) Casino3D.fxHighlight(tid, view.board.length < 5 ? 'board' : 'deck', 0, view.board.length);
        else if (line.includes('表演「魔术换景」')) Casino3D.fxHighlight(tid, 'board', 0, Math.max(0, view.board.length - 1));
        else if (line.includes('你用「搓牌变牌」')) Casino3D.fxHighlight(tid, 'hole', mySlot, 0);
        else if ((m = line.match(/你用「发功蒙眼」遮蔽了 (.+?) 的一张底牌/))) Casino3D.fxHighlight(tid, 'hole', slotOf[m[1]], 0);
        else if ((m = line.match(/你用「催眠术」扰乱了 (.+?) 的心智/))) Casino3D.fxHighlight(tid, 'hole', slotOf[m[1]], 0);
        else if (line.includes('你使用了「飞牌换底」')) Casino3D.fxRedraw(tid, mySlot);
      } catch (err) {}
    });
  }

  function renderIntel(view) {
    var names = {};
    view.players.forEach(function (p) { names[p.id] = p.name; });
    if (!view.me.intel.length) { $('intelList').textContent = '暂无情报'; return; }
    $('intelList').innerHTML = view.me.intel.map(function (it) {
      var st = '(' + ['翻前', '翻牌', '转牌'][it.street] + (it.stale ? ',已过期' : '') + (it.delayed ? ',延迟送达' : '') + ')';
      if (it.kind === 'listen') return '👂 听声: ' + (names[it.targetId] || '') + ' 一张底牌点数=' + ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[it.rank] || it.rank) + st;
      if (it.kind === 'markeye') return '🏷 记号: ' + (names[it.targetId] || '') + ' 一张底牌花色=' + ({ s: '♠', h: '♥', d: '♦', c: '♣' }[it.suit] || it.suit) + st;
      if (it.kind === 'peek') return '👁 透视: 下一张公共牌是 ' + it.card + st;
      if (it.kind === 'shuffle') return '🃏 洗牌: 洗后顶牌是 ' + it.card + st;
      if (it.kind === 'ferrypath') return '🌉 沉底: 你沉底的牌是 ' + it.card + st;
      if (it.kind === 'prophecy') return '🔮 预言: 你标记的' + (it.pos === 'river' ? '河牌' : '转牌') + '位置的牌是 ' + it.card + '(标记的是这张牌本身)' + st;
      if (it.kind === 'observe') return '👀 观察: ' + (names[it.targetId] || '') + ' 本手已用技能: ' + (it.skills && it.skills.length ? it.skills.map(function (k) { return E.SKILLS[k] ? E.SKILLS[k].name : k; }).join('、') : '暂无') + st;
      if (it.kind === 'eavesdrop') return '👂 耳听八方: 本街弃牌中最大的一张是 ' + it.card + st;
      if (it.kind === 'stealseq') return '🔭 牌序: 牌堆顶三张依次是 ' + (it.cardStrs || []).join('、') + st;
      if (it.kind === 'intuition') return '🔮 直觉: ' + (names[it.targetId] || '') + ' 底牌结构=' + (it.pair ? '成对' : '不成对') + '、' + (it.suited ? '同花' : '不同花') + '、' + (it.ace ? '含A' : '不含A') + st;
      if (it.kind === 'snipe') return '🎯 狙击: ' + it.cardId + ' 现在位于' + it.loc + (it.note ? '(' + it.note + ')' : '') + st;
      if (it.kind === 'killerinstinct') return '🔪 直觉: 本街有人造牌(不知是谁)' + st;
      if (it.kind === 'pierce') return '👁 穿心: ' + (names[it.targetId] || '') + ' 的大牌是 ' + it.card + st;
      if (it.kind === 'peeksneak') return '🤏 小偷小摸: 牌堆顶两张依次是 ' + (it.cards || []).map(function (c) { return c.card; }).join('、') + (it.swapped ? '(已对调顺序)' : '') + st;
      if (it.kind === 'resonance') return '💞 灵犀: 牌堆里还剩 ' + it.count + ' 张' + ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[it.rank] || it.rank) + '(前段' + it.seg[0] + '/中段' + it.seg[1] + '/后段' + it.seg[2] + ')' + (it.nearest != null ? '(最近一张' + (it.nearest === 0 ? '就是堆顶' : '距堆顶' + it.nearest + '张') + ')' : '') + st;
      if (it.kind === 'warning') return '⚠ 预警: ' + (names[it.fromId] || '') + ' 对我使用了「' + E.SKILLS[it.skill].name + '」';
      return '';
    }).join('<br>');
  }

  /* ================= 阶段面板(技能/下注) ================= */
  var skillPanelSignature = null;
  var betPanelSignature = null;
  function renderPhasePanel(view, myId) {
    var panel = $('phasePanel');
    var me = view.me;
    if (!me) { betPanelSignature = null; skillPanelSignature = null; panel.innerHTML = ''; return; }
    var myTurnWaiting = view.awaiting.includes(myId);
    if (view.phase !== 'skill' || !myTurnWaiting) skillPanelSignature = null;
    if (view.phase !== 'betting' || !me.canAct || me.pendingReveal || me.pendingChoice || me.noRaise) betPanelSignature = null;
    if (view.phase === 'skill') {
      if (!myTurnWaiting) { panel.innerHTML = '<h4>技能提交</h4><p class="small">已提交,等待统一结算…</p>'; return; }
      // v1.18 规则简化: 防御技能与主动技能并列在同一技能面板里二选一 (无独立防御阶段);
      // 每条街只能用一个技能 (防御在内), 每个技能每手限用 1 次
      var actives = me.skills.filter(function (s) { return s.kind === 'active' || s.kind === 'defense'; });
      var passives = me.skills.filter(function (s) { return s.kind === 'passive'; });
      var opps = view.players.filter(function (p) { return p.id !== myId && !p.folded; });
      var inHand = view.players.filter(function (p) { return !p.folded; }).length;
      var html = '<h4>① 技能提交(秘密,同时提交后分层结算)</h4><p class="small">每条街只能用一个技能(防御在内),每个技能每手限用 1 次。</p><div class="skillBtns">';
      passives.forEach(function (s) {
        html += '<div class="skillRow"><b>' + s.name + '</b> <span class="desc">(被动,自动生效,无需提交' + (s.sealed ? ';且被动技能不可被封印' : '') + ')</span><div class="desc">' + s.desc + '</div></div>';
      });
      actives.forEach(function (s) {
        if (s.used) { html += '<div class="skillRow"><b>' + s.name + '</b> <span class="desc">本手已使用(每手 1 次)</span></div>'; return; }
        if (s.sealed) { html += '<div class="skillRow"><b>' + s.name + '</b> <span class="desc">已被「飞针封穴」封印,本手内不可用</span></div>'; return; }
        if (s.key === 'borrowknife' && inHand < 3) { html += '<div class="skillRow"><b>' + s.name + '</b> <span class="desc">需 3 人及以上对局才能使用(当前在局 ' + inHand + ' 人)</span></div>'; return; }
        if (s.key === 'recycle' && !(me.discardPool && me.discardPool.length)) { html += '<div class="skillRow"><b>' + s.name + '</b> <span class="desc">弃牌堆为空,本街不可用(有人弃牌或公共牌被换下后才有货)</span></div>'; return; }
        if (s.kind === 'active' && me.noActiveSkills) { html += '<div class="skillRow"><b>' + s.name + '</b> <span class="desc">「死皮赖脸」代价已生效: 本手内不能再使用主动技能</span></div>'; return; }
        var params = s.kind === 'defense' ? '<span class="small">无目标,提交后本街生效</span>' : skillParamsHtml(s.key, opps, view);
        html += '<div class="skillRow"><b>' + s.name + '</b>' + (s.kind === 'defense' ? ' <span class="desc">(防御)</span>' : '') + '<div class="desc">' + s.desc + '(每手限用 1 次)</div><div class="skillParams" id="sp-' + s.key + '">' + params + '<button class="primary" data-use="' + s.key + '">发动</button></div></div>';
      });
      html += '<button id="btnSkillPass">本阶段不使用技能</button></div>';
      // 其他座位秘密提交只改变 awaiting，不应重建自己的未提交表单。
      // 只在同一会话/手/街、可用控件及公开目标角色完全一致时复用原节点。
      var signature = JSON.stringify([mode, myTable && myTable.id, myId, view.handIndex, view.street,
        opps.map(function (p) { return [p.id, p.role]; }), html]);
      if (skillPanelSignature === signature && panel.querySelector('#btnSkillPass')) return;
      skillPanelSignature = signature;
      panel.innerHTML = html;
      panel.scrollTop = 0;
      document.querySelectorAll('[data-use]').forEach(function (b) { b.onclick = function () { submitSkillFromPanel(b.dataset.use); }; });
      // 公共角色决定封印技能列表；只联动封印行，不读取对手的私有已用状态。
      var sealParams = $('sp-seal');
      if (sealParams) {
        var sealTarget = sealParams.querySelector('[id="p-target"]');
        var sealSkill = sealParams.querySelector('[id="p-sealskill"]');
        var sealButton = sealParams.querySelector('[data-use="seal"]');
        var syncSealTarget = function () {
          var target = opps.find(function (p) { return p.id === sealTarget.value; });
          var previous = sealSkill.value;
          sealSkill.innerHTML = sealSkillOptions(target);
          var opts = Array.prototype.slice.call(sealSkill.options);
          var chosen = opts.find(function (o) { return o.value === previous && !o.disabled; })
            || opts.find(function (o) { return !o.disabled; });
          if (chosen) sealSkill.value = chosen.value;
          sealSkill.disabled = !chosen;
          sealButton.disabled = !chosen;
        };
        sealTarget.onchange = syncSealTarget;
        syncSealTarget();
      }
      $('btnSkillPass').onclick = function () { myAction('skill', null); };
      return;
    }
    if (view.phase === 'betting') {
      if (!me.canAct) { panel.innerHTML = '<h4>下注阶段</h4><p class="small">等待 ' + ((view.players.find(function (p) { return p.id === view.actorId; }) || {}).name || '其他玩家') + ' 行动…</p>'; return; }
      // v1.21 枪口逼牌待决: 先自选亮出一张底牌 (全桌可见, 本手有效), 亮完才能下注 (弃牌则不亮)
      if (me.pendingReveal) {
        var myCards = (me.hole || []).map(function (c, i) { return c.masked ? '🂠(被遮蔽)' : (c.str || ''); });
        panel.innerHTML = '<h4>② 枪口逼牌 · 必须亮牌</h4><p>你被「枪口逼牌」指着: 先当众亮出一张底牌(由你自选),亮出的牌<b>本手内全桌可见</b>。亮完才能继续下注;直接弃牌则不用亮。</p>' +
          '<div class="betBtns"><button class="primary" id="btnReveal0">亮出底牌1(' + esc(myCards[0] || '') + ')</button><button class="primary" id="btnReveal1">亮出底牌2(' + esc(myCards[1] || '') + ')</button>' + (me.noFold ? '<span class="small">🚫 本街被「赶尽杀绝」点名: 不能弃牌,必须亮牌</span>' : '<button id="btnFold3">弃牌(不亮)</button>') + '</div>';
        $('btnReveal0').onclick = function () { myAction('reveal', { slot: 0 }); };
        $('btnReveal1').onclick = function () { myAction('reveal', { slot: 1 }); };
        var bf3 = $('btnFold3'); if (bf3) bf3.onclick = function () { myAction('bet', { type: 'fold' }); };
        return;
      }
      // v1.8 将计就计待决: 先二选一, 选完才能下注 (弃牌=默认保留)
      if (me.pendingChoice) {
        panel.innerHTML = '<h4>② 将计就计 · 待决选择</h4><p>你的「将计就计」已触发: 换牌已经发生。在你下注之前,选择保留换来的牌,还是换回自己的原牌——<b>只有你自己知道这个选择</b>,对方不会收到任何提示。不选直接弃牌则默认保留。</p>' +
          '<div class="betBtns"><button class="primary" id="btnKeepCard">保留换来的牌</button><button id="btnSwapBack">换回原牌</button><button id="btnFold2">弃牌(默认保留)</button></div>';
        $('btnKeepCard').onclick = function () { myAction('choice', { keep: true }); };
        $('btnSwapBack').onclick = function () { myAction('choice', { keep: false }); };
        $('btnFold2').onclick = function () { myAction('bet', { type: 'fold' }); };
        return;
      }
      var call = me.callAmount;
      var meP2 = view.players.find(function (p) { return p.id === myId; });
      var allinTo = (meP2 ? meP2.streetBet : 0) + me.chips; // 全下到的总注额 (筹码), 文案按 BB 显示
      // v1.21 以柔克刚: 本街被压制时不渲染加注控件 (引擎同口径拒绝 raise/超额全下), 只留过牌/跟注/弃牌
      var raiseCtl = me.noRaise
        ? '<span class="small">🚫 本街不能加注（只能过牌、跟注或弃牌）</span>'
        : '<input type="number" id="raiseAmt" value="' + bbNum(me.minRaiseTo) + '" min="' + bbNum(me.minRaiseTo) + '" step="0.5" style="width:100px"> BB' +
          '<button id="btnRaise">加注到</button><button id="btnAllin">全下(' + fmtBB(allinTo) + ')</button>';
      // v1.21 赶尽杀绝: 本街被公开禁止弃牌时不渲染弃牌按钮 (引擎同口径拒绝 fold), 只留跟注/让牌/加注
      var foldBtn = me.noFold ? '<span class="small">🚫 本街被「赶尽杀绝」点名: 不能弃牌</span>' : '<button id="btnFold">弃牌</button>';
      var html2 = '<h4>② 你的行动</h4><div class="betBtns">' +
        foldBtn +
        (call === 0 ? '<button class="primary" id="btnCheck">让牌</button>' : '<button class="primary" id="btnCall">跟注 ' + fmtBB(call) + '</button>') +
        raiseCtl + '</div>' +
        '<p class="small">跟注额 ' + fmtBB(call) + ',最小加注到 ' + fmtBB(me.minRaiseTo) + ';加注输入框单位为 BB(步进 0.5 BB)</p>';
      // 表情出现/消失或重复视图不应覆盖尚未提交的下注金额。
      // 可行动、手/街/行动人及公开下注边界相同才复用，其他情况重建。
      var betSignature = !me.noRaise ? JSON.stringify([mode, myTable && myTable.id, myId,
        view.handIndex, view.street, view.actorId, curBB(), view.currentBet, call, me.minRaiseTo,
        allinTo, me.chips, meP2 && meP2.streetBet, html2]) : null;
      if (betSignature && betPanelSignature === betSignature && panel.querySelector('#raiseAmt')) return;
      betPanelSignature = betSignature;
      panel.innerHTML = html2;
      var fb = $('btnFold'); if (fb) fb.onclick = function () { myAction('bet', { type: 'fold' }); };
      var ck = $('btnCheck'); if (ck) ck.onclick = function () { myAction('bet', { type: 'check' }); };
      var ca = $('btnCall'); if (ca) ca.onclick = function () { myAction('bet', { type: 'call' }); };
      if (!me.noRaise) {
        // 输入是 BB, 提交时换算回筹码给引擎 (引擎内部始终以筹码记账)
        $('btnRaise').onclick = function () { myAction('bet', { type: 'raise', amount: Math.round((+$('raiseAmt').value) * curBB()) }); };
        $('btnAllin').onclick = function () { myAction('bet', { type: 'allin' }); };
      }
      return;
    }
    if (view.phase === 'complete') { panel.innerHTML = '<h4>本手结束</h4><p class="small">' + esc(view.result ? view.result.message : '') + '</p>'; return; }
    panel.innerHTML = '<h4>等待开始</h4><p class="small">点上方「开始对局」发牌</p>';
  }
  function sealSkillOptions(target) {
    if (!target || !E.ROLES[target.role]) return '';
    return E.ROLES[target.role].skills.map(function (k) {
      var skill = E.SKILLS[k];
      return '<option value="' + k + '"' + (skill.kind === 'passive' ? ' disabled' : '') + '>' + skill.name +
        (skill.kind === 'defense' ? '(防御)' : (skill.kind === 'passive' ? '(被动·不可封)' : '')) + '</option>';
    }).join('');
  }
  function skillParamsHtml(key, opps, view) {
    var slotSel = function (id) { return '<select id="' + id + '"><option value="0">底牌1</option><option value="1">底牌2</option></select>'; };
    var tgtSel = function (id) { return '<select id="' + id + '">' + opps.map(function (p) { return '<option value="' + p.id + '">' + esc(p.name) + '</option>'; }).join('') + '</select>'; };
    if (key === 'listen') return '目标 ' + tgtSel('p-target') + ' ' + slotSel('p-slot');
    if (key === 'markeye') return '目标 ' + tgtSel('p-target') + ' ' + slotSel('p-slot') + ' <span class="small">(只看花色,对方无提示)</span>';
    if (key === 'observe') return '目标 ' + tgtSel('p-target') + ' <span class="small">(看他本手已用过的技能清单)</span>';
    if (key === 'swap') return '我的 ' + slotSel('p-myslot') + ' 与 ' + tgtSel('p-target') + ' 的 ' + slotSel('p-tslot') + ' 交换';
    if (key === 'borrowknife') return '让 ' + tgtSel('p-target') + ' 的 ' + slotSel('p-slot') + ' 与 ' + tgtSel('p-target2') + ' 的 ' + slotSel('p-slot2') + ' 互换';
    if (key === 'dreamfog') return '目标 ' + tgtSel('p-target') + ' <span class="small">(延迟他本街的情报)</span>';
    if (key === 'hypnosis') return '目标 ' + tgtSel('p-target') + ' <span class="small">(让他本街技能的目标随机偏移,可能偏到你自己)</span>';
    if (key === 'blindfold') return '目标 ' + tgtSel('p-target') + ' 的 ' + slotSel('p-slot') + ' <span class="small">(本街他看不见这张牌)</span>';
    if (key === 'recycle') {
      var pool = (view && view.me && view.me.discardPool) || [];
      if (!pool.length) return '<span class="small">弃牌堆为空,不可用</span>';
      return '从弃牌堆选一张放到牌堆顶 <select id="p-recycle">' + pool.map(function (c) { return '<option value="' + c.uid + '">' + esc(c.str) + '</option>'; }).join('') + '</select> <span class="small">(弃牌堆仅你可见)</span>';
    }
    if (key === 'deathstare') return '目标 ' + tgtSel('p-target') + ' <span class="small">(公开宣布)</span>';
    if (key === 'seal') {
      return '目标 ' + tgtSel('p-target') + ' 封印其技能 <select id="p-sealskill">' + sealSkillOptions(opps[0]) + '</select> <span class="small">(公开; 更换目标自动更新角色技能，实际是否可封由结算判定)</span>';
    }
    if (key === 'boardswap') {
      var b = (view && view.board) || [];
      if (!b.length) return '<span class="small">翻前尚无公共牌,本街不可用</span>';
      return '把公共牌 <select id="p-board">' + b.map(function (c, i) { return '<option value="' + i + '">第' + (i + 1) + '张 ' + esc(c.str) + '</option>'; }).join('') + '</select> 与牌堆顶交换';
    }
    if (key === 'prophecy') return '标记 <select id="p-pos"><option value="turn">转牌</option><option value="river" selected>河牌</option></select> 位置的牌 <span class="small">(标记的是牌本身)</span>';
    if (key === 'forge') {
      var ranks = '';
      for (var r = 2; r <= 14; r++) ranks += '<option value="' + r + '">' + ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || r) + '</option>';
      return slotSel('p-slot') + ' 改点数为 <select id="p-rank">' + ranks + '</select>';
    }
    if (key === 'redraw') return '换掉 ' + slotSel('p-slot');
    if (key === 'snipe') {
      var marks = [];
      (view.board || []).forEach(function (c) { marks.push({ uid: c.uid, label: '公共牌 ' + c.str }); });
      ((view.me && view.me.hole) || []).forEach(function (c, i) { if (c && !c.masked) marks.push({ uid: c.uid, label: '我的底牌' + (i + 1) + ' ' + c.str }); });
      if (!marks.length) return '<span class="small">暂无可标记的牌</span>';
      return '标记 <select id="p-snipe">' + marks.map(function (m) { return '<option value="' + m.uid + '">' + esc(m.label) + '</option>'; }).join('') + '</select> <span class="small">(暗中追踪它本手的流向)</span>';
    }
    if (key === 'intuition') return '目标 ' + tgtSel('p-target') + ' <span class="small">(只感应结构: 成对/同花/含A, 不看具体牌面)</span>';
    if (key === 'forceplay') return '目标 ' + tgtSel('p-target') + ' <span class="small">(公开: 逼他本街亮出一张底牌)</span>';
    if (key === 'softpower') return '目标 ' + tgtSel('p-targetS') + ' <span class="small">(他本街不能加注, 且不知是谁所为)</span>';
    if (key === 'stealseq') return '<span class="small">看牌堆顶三张的牌面与顺序(仅自己可见)</span>';
    if (key === 'transplant') {
      var bb = (view && view.board) || [];
      if (!bb.length) return '<span class="small">翻前尚无公共牌,本街不可用</span>';
      return '我的 ' + slotSel('p-myslot') + ' 与 公共牌 <select id="p-board">' + bb.map(function (c, i) { return '<option value="' + i + '">第' + (i + 1) + '张 ' + esc(c.str) + '</option>'; }).join('') + '</select> 暗中交换';
    }
    if (key === 'pierce') return '目标 ' + tgtSel('p-target') + ' <span class="small">(看穿他两张底牌中点数较高的一张完整牌面, 暗中进行)</span>';
    if (key === 'ruthless') return '目标 ' + tgtSel('p-target') + ' <span class="small">(公开放话: 他本街不能弃牌)</span>';
    if (key === 'trap') return '目标 ' + tgtSel('p-target') + ' <span class="small">(暗中设局: 他下一街若发动主动技能, 一张底牌将被当众亮出)</span>';
    if (key === 'ferrypath') return '<span class="small">把牌堆顶一张牌沉到底部(连你自己也不看)</span>';
    if (key === 'scrapflip') return '换掉 ' + slotSel('p-slot') + ' <span class="small">(与弃牌堆随机一张交换, 换来哪张全凭运气; 弃牌堆为空时不可用 — 你看不见弃牌堆)</span>';
    if (key === 'peeksneak') return '<span class="small">看牌堆顶两张</span> <select id="p-sneakswap"><option value="0">不换顺序</option><option value="1">对调上下</option></select>';
    if (key === 'fogview') {
      var fb = (view && view.board) || [];
      if (!fb.length) return '<span class="small">翻前尚无公共牌,本街不可用</span>';
      var fr = '';
      for (var r2 = 2; r2 <= 14; r2++) fr += '<option value="' + r2 + '">' + ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r2] || r2) + '</option>';
      return '目标 ' + tgtSel('p-target') + ' 让他眼中的公共牌 <select id="p-board">' + fb.map(function (c, i) { return '<option value="' + i + '">第' + (i + 1) + '张 ' + esc(c.str) + '</option>'; }).join('') + '</select> 看起来像 <select id="p-fakerank">' + fr + '</select><select id="p-fakesuit"><option value="s">♠</option><option value="h">♥</option><option value="d">♦</option><option value="c">♣</option></select> <span class="small">(只骗他一个人, 本街有效)</span>';
    }
    if (key === 'resonance') {
      var rb = (view && view.board) || [];
      if (!rb.length) return '<span class="small">翻前尚无公共牌,本街不可用</span>';
      return '感应公共牌 <select id="p-board">' + rb.map(function (c, i) { return '<option value="' + i + '">第' + (i + 1) + '张 ' + esc(c.str) + '</option>'; }).join('') + '</select> 的同点数牌在牌堆中的存量与分布';
    }
    return '<span class="small">无参数</span>';
  }
  function submitSkillFromPanel(key) {
    var params = $('sp-' + key);
    var v = function (id) { var el = params && params.querySelector('[id="' + id + '"]'); return el ? el.value : null; };
    var skill = { type: key };
    if (key === 'listen' || key === 'markeye') { skill.targetId = v('p-target'); skill.slot = +v('p-slot'); }
    if (key === 'observe' || key === 'dreamfog' || key === 'deathstare' || key === 'hypnosis') { skill.targetId = v('p-target'); }
    if (key === 'blindfold') { skill.targetId = v('p-target'); skill.slot = +v('p-slot'); }
    if (key === 'recycle') { skill.cardUid = +v('p-recycle'); }
    if (key === 'seal') { skill.targetId = v('p-target'); skill.skillKey = v('p-sealskill'); }
    if (key === 'borrowknife') { skill.targetId = v('p-target'); skill.slot = +v('p-slot'); skill.target2Id = v('p-target2'); skill.slot2 = +v('p-slot2'); }
    if (key === 'boardswap') { skill.boardIdx = +v('p-board'); }
    if (key === 'prophecy') { skill.pos = v('p-pos'); }
    if (key === 'swap') { skill.mySlot = +v('p-myslot'); skill.targetId = v('p-target'); skill.targetSlot = +v('p-tslot'); }
    if (key === 'forge') { skill.slot = +v('p-slot'); skill.newRank = +v('p-rank'); }
    if (key === 'redraw') { skill.slot = +v('p-slot'); }
    if (key === 'snipe') { skill.cardUid = +v('p-snipe'); }
    if (key === 'intuition' || key === 'forceplay') { skill.targetId = v('p-target'); }
    if (key === 'softpower') { skill.targetId = v('p-targetS'); }
    if (key === 'transplant') { skill.slot = +v('p-myslot'); skill.boardIdx = +v('p-board'); }
    if (key === 'pierce' || key === 'ruthless' || key === 'trap') { skill.targetId = v('p-target'); }
    if (key === 'scrapflip') { skill.slot = +v('p-slot'); }
    if (key === 'peeksneak') { skill.swap = v('p-sneakswap') === '1'; }
    if (key === 'fogview') { skill.targetId = v('p-target'); skill.boardIdx = +v('p-board'); skill.fakeRank = +v('p-fakerank'); skill.fakeSuit = v('p-fakesuit'); }
    if (key === 'resonance') { skill.boardIdx = +v('p-board'); }
    myAction('skill', skill);
  }

  /* ================= 虚拟摇杆(iPad/触屏移动) ================= */
  function initJoystick() {
    var joy = $('joystick'), base = $('joyBase'), knob = $('joyKnob');
    if (!joy || !base || !knob) return;
    // 触屏设备上显示(桌面端保持隐藏,不影响鼠标/键盘)
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) joy.classList.add('touch');
    var activeId = null, R = 38;
    function setKnob(dx, dy) { knob.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))'; }
    function send(dx, dy) { if (window.Casino3D && Casino3D.setJoystick) Casino3D.setJoystick(dx / R, dy / R); }
    function handle(e) {
      var r = base.getBoundingClientRect();
      var dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len > R) { dx = dx / len * R; dy = dy / len * R; }
      setKnob(dx, dy); send(dx, dy);
    }
    function reset() { activeId = null; setKnob(0, 0); send(0, 0); }
    joy.addEventListener('pointerdown', function (e) {
      activeId = e.pointerId;
      try { joy.setPointerCapture(e.pointerId); } catch (err) {}
      handle(e); e.preventDefault();
    });
    joy.addEventListener('pointermove', function (e) { if (activeId === e.pointerId) { handle(e); e.preventDefault(); } });
    joy.addEventListener('pointerup', function (e) { if (activeId === e.pointerId) reset(); });
    joy.addEventListener('pointercancel', reset);
  }

  /* ================= 初始化 ================= */
  function showDebugBadge(msg) { // 3D 失败时把具体原因显示到页面角标, 便于用户截图定位 (不再静默)
    var b = $('debugBadge'); if (!b) return;
    b.textContent = msg; b.classList.remove('hidden');
  }
  function fallback3D(reason) {
    $('casinoFallback').classList.remove('hidden');
    var p = $('fallbackReason');
    if (p && reason) p.textContent = '3D 未加载,已切换 2.5D 牌桌视图(不影响对局)。原因: ' + reason;
    if (reason) showDebugBadge('⚠ 3D 初始化失败: ' + reason);
  }
  function init3D() {
    if (!window.Casino3D) { // casino3d.js 未执行或其 THREE 前置检查未通过
      fallback3D(typeof THREE === 'undefined' ? 'three.js 脚本未能加载' : 'casino3d.js 未能加载');
    } else {
      try {
        Casino3D.init($('casinoCanvas'), TABLES, { onTablePick: function (tid) { var t = tableById(tid); if (t && mode !== 'guest') openSit(t, 'solo'); } });
        threeOK = !!(window.Casino3D.ready && Casino3D.ready());
        if (!threeOK) fallback3D('WebGL 渲染器未就绪(设备可能不支持 WebGL)');
      } catch (err) {
        threeOK = false;
        fallback3D('初始化异常: ' + (err && err.message ? err.message : String(err)));
      }
    }
    document.querySelectorAll('.fbTable').forEach(function (el) { el.onclick = function () { openSit(tableById(el.dataset.table), 'solo'); }; });
  }
  renderLobby();
  initJoystick();
  buildEmoteBar();
  init3D();

  /* 冒烟测试钩子 (不影响正常游玩): 供 test/smoke.test.js 驱动入座/离桌并读回视图 */
  window.__AppTest = {
    sit: function (tid, role, aiRoles) { var t = tableById(tid); if (!t) return false; openSit(t, 'solo'); if (role) selRole = role; if (aiRoles) testAiRoles = aiRoles; $('btnConfirmSit').onclick(); return true; },
    leave: function () { $('btnLeave').onclick(); },
    view: function () { return lastView; },
    state: function () { return { mode: mode, table: myTable ? myTable.id : null, seat: mySeat, threeOK: threeOK }; },
    emote: function (emoteId) { myEmote(emoteId); }, // v1.7: 模拟本人点表情按钮
    showEmoteFor: function (playerId, emoteId) { showEmoteFx(playerId, emoteId); }, // v1.7: 模拟某个玩家(联机同步/AI)发来表情
    emoteState: function () { return emoteState; }, // v1.7: 当前正在显示的表情状态
    engine: function () { return S ? S.engine : null; }, // v1.11 冒烟: 读回引擎本体, 以便确定性驱动街道流转
    refresh: function () { if (S) renderGame(S.engine.getView(S.humanId)); } // v1.11 冒烟: 按引擎当前状态重渲染一帧
  };
})();
