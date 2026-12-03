/* ============================================================
 * 角色千术德州扑克 — 对局引擎 (纯 JS, 无依赖)
 * 依据: v0.4 完整方案 (v0.2 方案A + v0.3 决策补遗, 冲突以 v0.4/v0.3 为准)
 * UMD: Node 下 module.exports, 浏览器下 window.PokerEngine
 * ============================================================ */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.PokerEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------------- 工具: 可复现随机数 ---------------- */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const SUITS = ['s', 'h', 'd', 'c'];
  const SUIT_CN = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const RANK_CN = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  function rankStr(r) { return RANK_CN[r] || String(r); }
  function cardStr(c) { return c ? rankStr(c.rank) + SUIT_CN[c.suit] : '??'; }
  function cardIdOf(rank, suit) { return rank + suit; }

  let UID = 1;
  function makeCard(rank, suit) {
    return { uid: UID++, rank: rank, suit: suit, id: cardIdOf(rank, suit), forgedBy: null, origId: null };
  }
  function makeDeck() {
    const d = [];
    for (const s of SUITS) for (let r = 2; r <= 14; r++) d.push(makeCard(r, s));
    return d;
  }
  function shuffleArr(arr, rand) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  /* ---------------- 牌型评估 (7 张取最佳 5 张) ---------------- */
  function evaluate7(cards) {
    // 返回可比较数组 [类别, ...踢脚], 类别 8=同花顺..0=高牌
    let best = null;
    const idx = [0, 1, 2, 3, 4];
    const n = cards.length;
    // 枚举 5 张组合 (n<=7, 最多21组)
    function rec(start, chosen) {
      if (chosen.length === 5) {
        const v = evaluate5(chosen.map(i => cards[i]));
        if (!best || cmpArr(v, best) > 0) best = v;
        return;
      }
      for (let i = start; i < n; i++) { chosen.push(i); rec(i + 1, chosen); chosen.pop(); }
    }
    rec(0, []);
    return best;
  }
  function cmpArr(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d !== 0) return d;
    }
    return 0;
  }
  function evaluate5(cs) {
    const ranks = cs.map(c => c.rank).sort((a, b) => b - a);
    const flush = cs.every(c => c.suit === cs[0].suit);
    const uniq = [...new Set(ranks)];
    let straightHigh = 0;
    if (uniq.length === 5) {
      if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
      else if (uniq[0] === 14 && uniq[1] === 5) straightHigh = 5; // A2345
    }
    const counts = {};
    ranks.forEach(r => counts[r] = (counts[r] || 0) + 1);
    const groups = Object.keys(counts).map(Number)
      .sort((a, b) => (counts[b] - counts[a]) || (b - a)); // [主组点数...]
    const cntSorted = groups.map(r => counts[r]);
    if (flush && straightHigh) return [8, straightHigh];
    if (cntSorted[0] === 4) return [7, groups[0], groups[1]];
    if (cntSorted[0] === 3 && cntSorted[1] === 2) return [6, groups[0], groups[1]];
    if (flush) return [5, ...ranks];
    if (straightHigh) return [4, straightHigh];
    if (cntSorted[0] === 3) { const kick = groups.slice(1).sort((a, b) => b - a); return [3, groups[0], ...kick]; }
    if (cntSorted[0] === 2 && cntSorted[1] === 2) {
      const pairs = groups.slice(0, 2).sort((a, b) => b - a);
      return [2, ...pairs, groups[2]];
    }
    if (cntSorted[0] === 2) { const kick = groups.slice(1).sort((a, b) => b - a); return [1, groups[0], ...kick]; }
    return [0, ...ranks];
  }
  const HAND_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];
  function handName(score) { return HAND_NAMES[score[0]]; }

  /* ---------------- 角色与技能定义 ---------------- */
  const ROLES = {
    gaojin: { name: '高进', title: '赌神·读人型', skills: ['listen', 'swap', 'warning'] },
    axing: { name: '阿星', title: '赌圣·异能型', skills: ['peek', 'forge', 'mindshield'] },
    xiaodao: { name: '陈小刀', title: '赌侠·手法型', skills: ['redraw', 'shuffle', 'counter'] }
  };
  const SKILLS = {
    listen: { name: '听声辨点', role: 'gaojin', kind: 'active', layer: 2, power: 3, desc: '获知指定对手一张底牌的点数(不知花色),对方会收到含技能名的提示' },
    swap: { name: '瞬间换牌', role: 'gaojin', kind: 'active', layer: 4, power: 4, desc: '自己一张底牌与指定对手一张底牌精准交换,双方立刻看到新牌;涉及牌位本阶段锁定' },
    warning: { name: '千术预警', role: 'gaojin', kind: 'defense', power: 2, desc: '防御·每手1次(预置即算使用):本阶段指向自己的技能发动时获知发动者+技能名,效果照常生效' },
    peek: { name: '透视眼', role: 'axing', kind: 'active', layer: 2, power: 3, desc: '查看下一张公共牌的完整牌面,仅自己可见' },
    forge: { name: '搓牌变牌', role: 'axing', kind: 'active', layer: 3, power: 4, desc: '把自己一张底牌改为任意点数(花色不变),带责任标记;摊牌与已亮牌重复则判负' },
    mindshield: { name: '意念对抗', role: 'axing', kind: 'defense', power: 2, desc: '防御·每手1次(预置即算使用):抵消本阶段第一个指向自己的操控技能,发动者立刻收到失败通知;不挡侦查' },
    redraw: { name: '飞牌换底', role: 'xiaodao', kind: 'active', layer: 1, power: 3, desc: '自己一张底牌回牌堆洗入,抽牌堆顶1张为新底牌(随机)' },
    shuffle: { name: '控牌洗牌', role: 'xiaodao', kind: 'active', layer: 1, power: 3, desc: '牌堆顶3张随机重排,自己也不知新顺序' },
    counter: { name: '暗中反制', role: 'xiaodao', kind: 'defense', power: 3, desc: '防御·每手1次(预置即算使用):秘密抵消第一个指向自己的操控技能并给发动者假成功反馈,本下注轮结束时揭晓' }
  };
  const STREET_NAMES = ['翻前', '翻牌', '转牌', '河牌'];

  /* ---------------- BB 计价格式化 (v1.6) ----------------
   * 引擎内部始终以筹码 (chips) 记账; 只有呈现层 (日志/结算文案) 按 BB 输出。
   * formatBB: 筹码 -> "X BB" 文案 (整数不带小数, 非整数最多 1 位小数)。
   * toBB: 筹码 -> BB 数值 (供输入框回填, 保留 2 位小数去浮点噪声)。 */
  function formatBB(chips, bbUnit) {
    const unit = bbUnit > 0 ? bbUnit : 20;
    let v = Math.round((chips / unit) * 10) / 10;
    if (v === 0) v = 0; // 抹掉 -0
    return (Number.isInteger(v) ? String(v) : v.toFixed(1)) + ' BB';
  }
  function toBB(chips, bbUnit) {
    const unit = bbUnit > 0 ? bbUnit : 20;
    return Math.round((chips / unit) * 100) / 100;
  }

  /* ---------------- 引擎主体 ---------------- */
  class Engine {
    constructor(opts) {
      opts = opts || {};
      this.rand = mulberry32(opts.seed != null ? opts.seed : (Date.now() % 2147483647));
      this.smallBlind = opts.smallBlind || 10;
      this.bigBlind = opts.bigBlind || 20;
      this.bbUnit = opts.bbUnit || this.bigBlind; // v1.6: 日志/结算金额的 BB 换算单位 (建桌注入, 默认=大盲)
      this.players = [];           // 按座位顺序
      this.buttonIdx = -1;
      this.priorityIdx = -1;       // 技能优先位: 与庄家按钮独立的标记, 每手顺移一格 (v1.4 修复: 原先由 button+handIndex 推导, 1v1 时两者抵消导致优先位永不对调)
      this.handIndex = 0;
      this.phase = 'idle';         // idle|defense|skill|betting|complete
      this.street = 0;             // 0翻前 1翻牌 2转牌 3河牌
      this.deck = [];
      this.board = [];
      this.logs = [];              // {text, to:null|id|[ids], street}
      this.result = null;
      this.awaiting = new Set();   // 当前步骤等待提交的玩家id (defense/skill阶段)
      this.defenseSub = {};        // 本阶段防御提交
      this.skillSub = {};          // 本阶段技能提交
      this.streetLocks = new Set();// 本阶段被交换锁定的牌位 "pid:slot"
      this.currentActorId = null;  // 下注阶段当前行动者
      this.currentBet = 0;
      this.lastRaiseSize = this.bigBlind;
      this.pendingFakes = [];      // 待揭晓的暗中反制假反馈
    }

    /* ---------- 玩家管理 ---------- */
    addPlayer(p) {
      if (!ROLES[p.role]) throw new Error('未知角色: ' + p.role);
      if (this.players.some(x => x.id === p.id)) throw new Error('重复玩家id');
      this.players.push({
        id: p.id, name: p.name, role: p.role, chips: p.chips != null ? p.chips : 1000,
        hole: [], streetBet: 0, totalInvested: 0, folded: true, allin: false, acted: false,
        skillsUsed: {}, defensePreset: null, defenseUsed: null, defenseFired: false, intel: [], knownExtra: [],
        accuseUsed: false, evidence: null, fakeHole: null, isAI: !!p.isAI
      });
      return this;
    }
    player(id) { return this.players.find(p => p.id === id); }
    activePlayers() { return this.players.filter(p => !p.folded); }
    fmt(chips) { return formatBB(chips, this.bbUnit); } // 引擎日志/结算金额统一出口: 筹码 -> BB 文案
    log(text, to) { this.logs.push({ text: text, to: to || null, street: this.street }); }
    publicLog(text) { this.log(text, null); }

    /* ---------- 发牌与开局 ---------- */
    startHand() {
      // v1.4 修复: 对局进行中禁止重开一手 — 原先无守卫, 中途调用会重置 totalInvested, 已投入底池的筹码凭空消失
      if (this.phase === 'defense' || this.phase === 'skill' || this.phase === 'betting')
        throw new Error('上一手尚未结束,不能开始新一手');
      const seated = this.players.filter(p => p.chips > 0);
      if (seated.length < 2) throw new Error('至少需要2名有筹码的玩家');
      this.handIndex++;
      this.priorityIdx = (this.priorityIdx + 1) % this.players.length;
      this.deck = shuffleArr(makeDeck(), this.rand);
      this.board = [];
      this.result = null;
      this.logs = [];
      this.street = 0;
      this.pendingFakes = [];
      this.buttonIdx = (this.buttonIdx + 1) % this.players.length;
      while (this.players[this.buttonIdx].chips <= 0) this.buttonIdx = (this.buttonIdx + 1) % this.players.length;
      for (const p of this.players) {
        p.hole = []; p.streetBet = 0; p.totalInvested = 0;
        p.folded = p.chips <= 0; p.allin = false; p.acted = false;
        p.skillsUsed = {}; p.defensePreset = null; p.defenseUsed = null; p.defenseFired = false; p.intel = [];
        p.knownExtra = []; p.accuseUsed = false; p.evidence = null; p.fakeHole = null;
      }
      // 发底牌2轮
      for (let round = 0; round < 2; round++)
        for (const p of this.seatedOrder()) if (!p.folded) p.hole.push(this.deck.pop());
      // 盲注
      const order = this.seatedOrder(); // 从button开始的座位顺序
      let sbP, bbP, firstActor;
      if (order.length === 2) {
        sbP = order[0]; bbP = order[1]; firstActor = order[0]; // 单挑: 庄家=小盲, 翻前先动
      } else {
        sbP = order[1]; bbP = order[2]; firstActor = order[3 % order.length];
      }
      this._postBlind(sbP, this.smallBlind);
      this._postBlind(bbP, this.bigBlind);
      this.currentBet = Math.max(...this.players.map(p => p.streetBet));
      this.lastRaiseSize = this.bigBlind;
      this._firstActorPreflop = firstActor.id;
      this.publicLog('—— 第 ' + this.handIndex + ' 手开始,庄家: ' + this.player(this.players[this.buttonIdx].id).name + ' ——');
      this._beginSkillPhaseOrBetting();
      return this;
    }
    seatedOrder() { // 从button开始顺时针的在座玩家
      const out = []; const n = this.players.length;
      for (let i = 0; i < n; i++) { const p = this.players[(this.buttonIdx + i) % n]; if (p.chips > 0 || p.hole.length) out.push(p); }
      return out.filter(p => !p.folded || p.hole.length > 0);
    }
    seatOrderFrom(idx) {
      const out = []; const n = this.players.length;
      for (let i = 0; i < n; i++) out.push(this.players[(idx + i) % n]);
      return out;
    }
    _postBlind(p, amt) {
      const pay = Math.min(amt, p.chips);
      p.chips -= pay; p.streetBet += pay; p.totalInvested += pay;
      if (p.chips === 0) p.allin = true;
    }

    /* ---------- 阶段流转 ---------- */
    _beginSkillPhaseOrBetting() {
      if (this.street <= 2) {
        this.phase = 'defense';
        this.defenseSub = {};
        this.awaiting = new Set(this.activePlayers().filter(p => !p.allin).map(p => p.id));
        if (this.awaiting.size === 0) { this.phase = 'skill'; this._beginSkillSubmit(); }
      } else {
        this._beginBetting();
      }
      this._pump();
    }
    _beginSkillSubmit() {
      this.phase = 'skill';
      this.skillSub = {};
      this.streetLocks = new Set();
      this.awaiting = new Set(this.activePlayers().filter(p => !p.allin).map(p => p.id));
      if (this.awaiting.size === 0) { this._resolveSkills(); this._beginBetting(); }
    }
    submitDefense(id, use) {
      if (this.phase !== 'defense' || !this.awaiting.has(id)) return false;
      const p = this.player(id);
      const defKey = ROLES[p.role].skills.find(s => SKILLS[s].kind === 'defense');
      let preset = null;
      if (use && defKey) {
        if (p.defenseUsed) {
          // 防御与其它技能一样每手只能用一次: 预置过即拒绝再次预置, 并私下提示本人
          this.log('⛔ 防御技能「' + SKILLS[defKey].name + '」每手只能预置一次,你本手已经预置过,不能再次预置', id);
        } else {
          // 预置即视为本手已使用该防御技能(无论本阶段是否被触发), 后续街道不能再预置
          preset = defKey;
          p.defenseUsed = defKey;
          p.skillsUsed[defKey] = true;
        }
      }
      this.defenseSub[id] = preset;
      this.awaiting.delete(id);
      if (this.awaiting.size === 0) { this._applyDefenses(); this._beginSkillSubmit(); }
      this._pump();
      return true;
    }
    _applyDefenses() {
      for (const p of this.players) { p.defensePreset = this.defenseSub[p.id] || null; p.defenseFired = false; }
    }
    submitSkill(id, skill) {
      if (this.phase !== 'skill' || !this.awaiting.has(id)) return false;
      const p = this.player(id);
      let s = null;
      if (skill && skill.type) {
        const def = SKILLS[skill.type];
        if (def && def.kind === 'active' && def.role === p.role && !p.skillsUsed[skill.type]) s = skill;
      }
      this.skillSub[id] = s;
      this.awaiting.delete(id);
      if (this.awaiting.size === 0) { this._resolveSkills(); this._beginBetting(); }
      this._pump();
      return true;
    }
    // 技能优先顺序: 优先位与庄家按钮独立, 每手顺移一格, 每阶段再顺移一位
    priorityOrder() {
      const n = this.players.length;
      if (!n) return [];
      if (this.buttonIdx < 0 || this.handIndex < 1 || this.priorityIdx < 0) return this.players.map(p => p.id); // 尚未发牌 (入座未开局时 getView 也要安全)
      const start = (((this.priorityIdx + this.street) % n) + n) % n;
      return this.seatOrderFrom(start).map(p => p.id);
    }

    /* ---------- 分层结算 ---------- */
    _resolveSkills() {
      const subs = [];
      for (const pid of Object.keys(this.skillSub)) {
        const s = this.skillSub[pid];
        if (s) subs.push({ pid: pid, skill: s });
      }
      if (!subs.length) return;
      const prio = this.priorityOrder();
      const rank = pid => { const i = prio.indexOf(pid); return i < 0 ? 99 : i; };
      const byLayer = layer => subs.filter(x => SKILLS[x.skill.type].layer === layer)
        .sort((a, b) => rank(a.pid) - rank(b.pid));
      // L1 牌堆层: 洗牌先于换底
      for (const x of byLayer(1).filter(x => x.skill.type === 'shuffle')) this._doShuffle(x.pid);
      for (const x of byLayer(1).filter(x => x.skill.type === 'redraw')) this._doRedraw(x.pid, x.skill);
      // L2 信息层
      for (const x of byLayer(2)) {
        if (x.skill.type === 'listen') this._doListen(x.pid, x.skill);
        else if (x.skill.type === 'peek') this._doPeek(x.pid);
      }
      // L3 自身层
      for (const x of byLayer(3)) if (x.skill.type === 'forge') this._doForge(x.pid, x.skill);
      // L4 交互层
      for (const x of byLayer(4)) if (x.skill.type === 'swap') this._doSwap(x.pid, x.skill);
      // L5: 证据刷新
      this._refreshAllEvidence();
    }
    _markStale(pid, slot) {
      for (const p of this.players) for (const it of p.intel)
        if (it.kind === 'listen' && it.targetId === pid && it.slot === slot) it.stale = true;
    }
    _triggerWarning(target, attackerId, skillKey) {
      // 千术预警: 只查目标本人预置 (防御自保铁律); 预置当街内每次被指向都会报警
      if (target.defensePreset === 'warning') {
        target.intel.push({ kind: 'warning', fromId: attackerId, skill: skillKey, street: this.street, stale: false });
        this.log('⚠ 千术预警: ' + this.player(attackerId).name + ' 对你使用了「' + SKILLS[skillKey].name + '」(效果照常生效)', target.id);
      }
    }
    _doShuffle(pid) {
      const p = this.player(pid);
      const top = this.deck.splice(this.deck.length - 3, 3);
      shuffleArr(top, this.rand);
      this.deck.push(...top);
      p.skillsUsed['shuffle'] = true;
      // 只通知使用者本人: 洗牌是秘密技能, 第三方不得从日志/动画得知有人洗过牌
      this.log('你使用了「控牌洗牌」: 牌堆顶3张已重排', pid);
    }
    _doRedraw(pid, skill) {
      const p = this.player(pid);
      const slot = skill.slot | 0;
      if (!p.hole[slot]) return;
      const old = p.hole[slot];
      p.knownExtra.push({ uid: old.uid, cardId: old.id });
      const pos = 1 + Math.floor(this.rand() * this.deck.length); // 不放回最顶,避免立刻抽回
      this.deck.splice(this.deck.length - pos, 0, old);
      p.hole[slot] = this.deck.pop();
      p.skillsUsed['redraw'] = true;
      this._markStale(pid, slot);
      this.log('你使用了「飞牌换底」: 换掉一张底牌,新牌是 ' + cardStr(p.hole[slot]), pid);
    }
    _doListen(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      const slot = skill.slot | 0;
      if (!t || t.folded || !t.hole[slot] || t.id === pid) return; // 目标失效: 不消耗
      p.skillsUsed['listen'] = true;
      const c = t.hole[slot];
      p.intel.push({ kind: 'listen', targetId: t.id, slot: slot, rank: c.rank, street: this.street, stale: false });
      this.log('你用「听声辨点」得知: ' + t.name + ' 的一张底牌点数是 ' + rankStr(c.rank) + '(花色未知)', pid);
      this.log(p.name + ' 对你使用了「听声辨点」!', t.id);
      this._triggerWarning(t, pid, 'listen');
    }
    _doPeek(pid) {
      const p = this.player(pid);
      const top = this.deck[this.deck.length - 1];
      if (!top) return;
      p.skillsUsed['peek'] = true;
      p.knownExtra.push({ uid: top.uid, cardId: top.id });
      p.intel.push({ kind: 'peek', cardId: top.id, card: cardStr(top), street: this.street, stale: false });
      this.log('你用「透视眼」看到下一张公共牌是 ' + cardStr(top), pid);
    }
    _doForge(pid, skill) {
      const p = this.player(pid);
      const slot = skill.slot | 0;
      const newRank = skill.newRank | 0;
      if (!p.hole[slot] || newRank < 2 || newRank > 14 || newRank === p.hole[slot].rank) return;
      const c = p.hole[slot];
      if (!c.origId) c.origId = c.id;
      c.rank = newRank; c.id = cardIdOf(newRank, c.suit); c.forgedBy = pid;
      p.skillsUsed['forge'] = true;
      this._markStale(pid, slot);
      this.log('你用「搓牌变牌」把一张底牌改成了 ' + cardStr(c) + '(责任标记已生成,摊牌重复将被判负)', pid);
    }
    _doSwap(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      const mySlot = skill.mySlot | 0, tSlot = skill.targetSlot | 0;
      if (!t || t.folded || t.id === pid || !p.hole[mySlot] || !t.hole[tSlot]) {
        this.log('「瞬间换牌」失败: 目标失效(不消耗技能)', pid); return;
      }
      const myKey = pid + ':' + mySlot, tKey = t.id + ':' + tSlot;
      if (this.streetLocks.has(myKey) || this.streetLocks.has(tKey)) {
        this.log('「瞬间换牌」失败: 牌位已被锁定(不消耗技能,下阶段可再用)', pid); return;
      }
      // L4: 只查目标本人的防御预置 (自保铁律)
      const def = t.defensePreset;
      if (def === 'mindshield' && !t.defenseFired) {
        t.defenseFired = true; p.skillsUsed['swap'] = true;
        this.log('你的「瞬间换牌」被 ' + t.name + ' 的「意念对抗」抵消了!', pid);
        this.log('你用「意念对抗」抵消了 ' + p.name + ' 的「瞬间换牌」', t.id);
        return;
      }
      if (def === 'counter' && !t.defenseFired) {
        t.defenseFired = true; p.skillsUsed['swap'] = true;
        // 假反馈: 攻击者感知牌面按"成功"显示, 真实牌面不动
        const fake = p.hole.map(c => ({ uid: c.uid, rank: c.rank, suit: c.suit, id: c.id }));
        fake[mySlot] = { uid: t.hole[tSlot].uid, rank: t.hole[tSlot].rank, suit: t.hole[tSlot].suit, id: t.hole[tSlot].id };
        p.fakeHole = fake;
        this.pendingFakes.push({ attackerId: pid, defenderId: t.id, street: this.street });
        this.streetLocks.add(myKey); this.streetLocks.add(tKey);
        // 假反馈文案必须与真实换牌成功的日志逐字同构, 被骗者在揭晓前不得察觉任何差别
        this.log('你用「瞬间换牌」与 ' + t.name + ' 交换底牌,你换到的牌是 ' + cardStr(fake[mySlot]), pid);
        this.log('你用「暗中反制」秘密抵消了 ' + p.name + ' 的「瞬间换牌」,对方已收到假成功反馈', t.id);
        this._triggerWarning(t, pid, 'swap');
        return;
      }
      // 正常交换
      const tmp = p.hole[mySlot]; p.hole[mySlot] = t.hole[tSlot]; t.hole[tSlot] = tmp;
      // v1.4 修复: 若交换双方中有人正持有暗中反制的假感知牌面, 把这次真实交换涉及的牌位同步进其假视图,
      // 否则假视图会停留在旧牌 (被骗者看到的另一张牌与真实牌面不符)。假的那张牌位已被锁定, 不会被本次交换触及。
      if (p.fakeHole) p.fakeHole[mySlot] = { uid: p.hole[mySlot].uid, rank: p.hole[mySlot].rank, suit: p.hole[mySlot].suit, id: p.hole[mySlot].id };
      if (t.fakeHole) t.fakeHole[tSlot] = { uid: t.hole[tSlot].uid, rank: t.hole[tSlot].rank, suit: t.hole[tSlot].suit, id: t.hole[tSlot].id };
      p.knownExtra.push({ uid: tmp.uid, cardId: tmp.id });
      t.knownExtra.push({ uid: p.hole[mySlot].uid, cardId: p.hole[mySlot].id });
      p.skillsUsed['swap'] = true;
      this.streetLocks.add(myKey); this.streetLocks.add(tKey);
      this._markStale(pid, mySlot); this._markStale(t.id, tSlot);
      this.log('你用「瞬间换牌」与 ' + t.name + ' 交换底牌,你换到的牌是 ' + cardStr(p.hole[mySlot]), pid);
      this.log(p.name + ' 用「瞬间换牌」与你交换了一张底牌,你换到的牌是 ' + cardStr(t.hole[tSlot]), t.id);
      this._triggerWarning(t, pid, 'swap');
    }

    /* ---------- 证据系统 (系统记账) ---------- */
    _knownInstances(p) {
      const map = new Map(); // uid -> {cardId, forgedBy}
      const add = (uid, cardId, forgedBy) => { if (!map.has(uid)) map.set(uid, { cardId: cardId, forgedBy: forgedBy || null }); };
      for (const c of p.hole) add(c.uid, c.id, c.forgedBy);
      for (const c of this.board) add(c.uid, c.id, c.forgedBy);
      // knownExtra 需要回查 forgedBy: 从当前所有牌对象里找
      const allCards = new Map();
      for (const pl of this.players) for (const c of pl.hole) allCards.set(c.uid, c);
      for (const c of this.board) allCards.set(c.uid, c);
      for (const c of this.deck) allCards.set(c.uid, c);
      for (const k of p.knownExtra) {
        const real = allCards.get(k.uid);
        add(k.uid, real ? real.id : k.cardId, real ? real.forgedBy : null);
      }
      return [...map.values()];
    }
    _checkEvidence(p) {
      if (p.folded || p.accuseUsed) return null;
      const byId = {};
      for (const inst of this._knownInstances(p)) {
        (byId[inst.cardId] = byId[inst.cardId] || []).push(inst);
      }
      for (const cid of Object.keys(byId)) {
        const list = byId[cid];
        if (list.length >= 2) {
          const bad = list.find(x => x.forgedBy && x.forgedBy !== p.id);
          if (bad) return { offenderId: bad.forgedBy, cardId: cid };
        }
      }
      return null;
    }
    _refreshAllEvidence() {
      for (const p of this.players) {
        const ev = this._checkEvidence(p);
        if (ev && !p.evidence) this.log('🔎 你已掌握出千证据: 场上存在重复的 ' + ev.cardId + ',指控按钮已点亮!', p.id);
        p.evidence = ev;
      }
    }
    accuse(id) {
      if (this.phase !== 'betting' || this.currentActorId !== id) return false;
      const p = this.player(id);
      if (!p || !p.evidence || p.accuseUsed) return false;
      const offender = this.player(p.evidence.offenderId);
      p.accuseUsed = true;
      const evCard = p.evidence.cardId;
      p.evidence = null;
      if (!offender || offender.folded) { this.log('指控落空: 对方已不在局中', id); return true; }
      // 退回未被跟注的当前街超额下注
      const maxOther = Math.max(0, ...this.players.filter(x => x.id !== offender.id && !x.folded).map(x => x.streetBet));
      const excess = Math.max(0, offender.streetBet - maxOther);
      if (excess > 0) { offender.chips += excess; offender.streetBet -= excess; offender.totalInvested -= excess; }
      offender.folded = true; offender.acted = true;
      this.publicLog('🚨 ' + p.name + ' 指控成立! ' + offender.name + ' 的搓牌造牌(重复的 ' + evCard + ')被识破,强制弃牌,损失已投入筹码');
      this._refreshAllEvidence();
      this._pump();
      return true;
    }

    /* ---------- 下注 ---------- */
    _beginBetting() {
      this.phase = 'betting';
      for (const p of this.players) { p.acted = false; }
      // 确定扫描起点: 翻前从翻前首动者开始; 翻后从庄家下家开始
      let startIdx;
      if (this.street === 0) startIdx = this.players.findIndex(p => p.id === this._firstActorPreflop);
      else startIdx = (this.buttonIdx + 1) % this.players.length;
      this.currentActorId = null;
      for (let i = 0; i < this.players.length; i++) {
        const p = this.players[(startIdx + i) % this.players.length];
        if (this._needsAction(p)) { this.currentActorId = p.id; break; }
      }
      this._pump();
    }
    _needsAction(p) {
      return p && !p.folded && !p.allin && (!p.acted || p.streetBet < this.currentBet);
    }
    _nextActor(fromId) {
      const n = this.players.length;
      const fromIdx = this.players.findIndex(p => p.id === fromId);
      for (let i = 1; i <= n; i++) {
        const p = this.players[(fromIdx + i) % n];
        if (this._needsAction(p)) return p.id;
      }
      return null;
    }
    potTotal() { return this.players.reduce((s, p) => s + p.totalInvested, 0); }
    callAmount(id) { const p = this.player(id); return Math.max(0, this.currentBet - p.streetBet); }
    minRaiseTo() { return this.currentBet + this.lastRaiseSize; }
    submitAction(id, action) {
      if (this.phase !== 'betting' || this.currentActorId !== id) return false;
      const p = this.player(id);
      if (!p || p.folded) return false;
      const type = action && action.type;
      if (type === 'accuse') return this.accuse(id);
      if (type === 'fold') {
        p.folded = true; p.acted = true; p.evidence = null;
        this.publicLog(p.name + ' 弃牌');
      } else if (type === 'check') {
        if (this.callAmount(id) > 0) return false;
        p.acted = true;
        this.publicLog(p.name + ' 让牌');
      } else if (type === 'call') {
        const amt = Math.min(this.callAmount(id), p.chips);
        if (amt <= 0) return false;
        this._pay(p, amt); p.acted = true;
        this.publicLog(p.name + ' 跟注 ' + this.fmt(amt) + (p.allin ? '(全下)' : ''));
      } else if (type === 'raise') {
        let to = Math.floor(Number(action.amount));
        // v1.4 修复: 金额为 NaN/undefined/Infinity 时必须拒绝 — 原先 NaN 比较全为 false 会一路放行, 把筹码与 currentBet 污染成 NaN
        if (!Number.isFinite(to)) return false;
        const maxTo = p.streetBet + p.chips;
        if (to > maxTo) to = maxTo;
        const minTo = this.minRaiseTo();
        if (to < minTo && to < maxTo) return false; // 不足最小加注且非全下
        if (to <= this.currentBet) return false;
        const raiseSize = to - this.currentBet;
        this._pay(p, to - p.streetBet);
        if (raiseSize >= this.lastRaiseSize) this.lastRaiseSize = raiseSize;
        this.currentBet = to;
        for (const o of this.players) if (o.id !== id && !o.folded && !o.allin) o.acted = false;
        p.acted = true;
        this.publicLog(p.name + ' 加注到 ' + this.fmt(to) + (p.allin ? '(全下)' : ''));
      } else if (type === 'allin') {
        const to = p.streetBet + p.chips;
        if (to <= p.streetBet) return false;
        const raiseSize = to - this.currentBet;
        this._pay(p, p.chips);
        if (to > this.currentBet) {
          if (raiseSize >= this.lastRaiseSize) { this.lastRaiseSize = raiseSize; for (const o of this.players) if (o.id !== id && !o.folded && !o.allin) o.acted = false; }
          this.currentBet = to;
        }
        p.acted = true;
        this.publicLog(p.name + ' 全下到 ' + this.fmt(to));
      } else return false;
      // 推进
      if (this.activePlayers().length <= 1) { this._endHandByFold(); return true; }
      this.currentActorId = this._nextActor(id);
      this._pump();
      return true;
    }
    _pay(p, amt) {
      const pay = Math.min(amt, p.chips);
      if (!Number.isFinite(pay)) return; // 纵深防御: 非有限金额绝不入账
      p.chips -= pay; p.streetBet += pay; p.totalInvested += pay;
      if (p.chips === 0) p.allin = true;
    }
    _pump() {
      if (this.phase === 'betting') {
        if (this.activePlayers().length <= 1) { this._endHandByFold(); return; }
        if (this.currentActorId == null || !this._needsAction(this.player(this.currentActorId))) {
          const nxt = this.currentActorId ? this._nextActor(this.currentActorId) : null;
          if (nxt) { this.currentActorId = nxt; return; }
          this._closeBettingRound();
        }
      }
    }
    _closeBettingRound() {
      // D3: 暗中反制揭晓 (本下注轮结束, 下一张公共牌发出前)
      for (const f of this.pendingFakes.filter(x => x.street === this.street)) {
        const atk = this.player(f.attackerId), def = this.player(f.defenderId);
        if (atk) { atk.fakeHole = null; this.log('🎭 揭晓: 你刚才看到的换牌结果是假的——' + def.name + ' 用「暗中反制」抵消了你的「瞬间换牌」,你的底牌并未改变', atk.id); }
        if (def) this.log('你的「暗中反制」已向 ' + atk.name + ' 揭晓', def.id);
      }
      this.pendingFakes = this.pendingFakes.filter(x => x.street !== this.street);
      for (const p of this.players) { p.streetBet = 0; p.defensePreset = null; }
      this.currentBet = 0; this.lastRaiseSize = this.bigBlind;
      const actives = this.activePlayers();
      if (actives.length <= 1) { this._endHandByFold(); return; }
      const allAllin = actives.every(p => p.allin);
      if (this.street === 3) { this._showdown(); return; }
      // 发下一街公共牌 (不烧牌)
      if (this.street === 0) { this.board.push(this.deck.pop(), this.deck.pop(), this.deck.pop()); this.publicLog('翻牌: ' + this.board.map(cardStr).join(' ')); }
      else if (this.street === 1) { this.board.push(this.deck.pop()); this.publicLog('转牌: ' + cardStr(this.board[this.board.length - 1])); }
      else if (this.street === 2) { this.board.push(this.deck.pop()); this.publicLog('河牌: ' + cardStr(this.board[this.board.length - 1])); }
      this.street++;
      this._refreshAllEvidence();
      if (allAllin || actives.filter(p => !p.allin).length <= 0) {
        // 全部全下: 直接补完公共牌进摊牌 (技能阶段跳过)
        while (this.board.length < 5) this.board.push(this.deck.pop());
        this._showdown(); return;
      }
      if (actives.filter(p => !p.allin).length === 1 && this.street <= 3) {
        // 只剩一人未全下且无人可跟注行动: 若其余皆全下, 仍需走下注轮(可让牌) — 由 _beginBetting 自动处理
      }
      this._beginSkillPhaseOrBetting();
    }
    _endHandByFold() {
      if (this.phase === 'complete') return;
      // 揭晓未揭的假反馈(写入日志, 对局回放可见)
      for (const f of this.pendingFakes) {
        const atk = this.player(f.attackerId), def = this.player(f.defenderId);
        if (atk) { atk.fakeHole = null; this.log('🎭 回放揭晓: ' + def.name + ' 曾用「暗中反制」抵消了你的「瞬间换牌」,你看到的换牌是假的', atk.id); }
      }
      this.pendingFakes = [];
      const winner = this.activePlayers()[0];
      // 退回未被跟注的超额投入
      if (winner) {
        const maxOther = Math.max(0, ...this.players.filter(x => x.id !== winner.id).map(x => x.totalInvested));
        const excess = Math.max(0, winner.totalInvested - maxOther);
        if (excess > 0) { winner.chips += excess; winner.totalInvested -= excess; this.log(winner.name + ' 收回未被跟注的 ' + this.fmt(excess), null); }
        const pot = this.potTotal();
        winner.chips += pot;
        this.result = { winners: [{ id: winner.id, amount: pot, hand: '对手弃牌' }], voidHand: false, message: winner.name + ' 赢得底池 ' + this.fmt(pot) + '(其余玩家弃牌/被识破)' };
        this.publicLog('🏆 ' + this.result.message);
      }
      this.phase = 'complete';
    }

    /* ---------- 摊牌 ---------- */
    _showdownOffenders() {
      // 返回在摊牌中因造牌重复被判负的"仍在局内"的造牌者id集合
      const shown = [];
      for (const p of this.activePlayers()) for (const c of p.hole) shown.push(c);
      for (const c of this.board) shown.push(c);
      const offenders = new Set();
      for (const p of this.activePlayers()) {
        for (const c of p.hole) {
          if (c.forgedBy && shown.some(o => o.uid !== c.uid && o.id === c.id)) {
            const creator = this.player(c.forgedBy);
            if (creator && !creator.folded) offenders.add(c.forgedBy);
          }
        }
      }
      return offenders;
    }
    _showdown() {
      if (this.phase === 'complete') return;
      this.phase = 'complete';
      const actives = this.activePlayers();
      const offenders = this._showdownOffenders();
      for (const oid of offenders) {
        const o = this.player(oid);
        this.publicLog('🚨 摊牌核查: ' + o.name + ' 的搓牌造牌被发现(与已亮出的牌重复),判负!');
      }
      const innocents = actives.filter(p => !offenders.has(p.id));
      // 镜像特例: 仍在局内者全部同罪 -> 本手作废, 各自收回投入
      if (innocents.length === 0 && offenders.size >= 2) {
        for (const p of this.players) { p.chips += p.totalInvested; p.totalInvested = 0; }
        this.result = { winners: [], voidHand: true, message: '双方造牌同罪,本手作废,各自收回投入' };
        this.publicLog('⚖ ' + this.result.message);
        return;
      }
      if (innocents.length === 0) { // 单人同罪且无无辜者(极端): 底池归已弃牌者之外无人, 退回
        for (const p of this.players) { p.chips += p.totalInvested; p.totalInvested = 0; }
        this.result = { winners: [], voidHand: true, message: '无合法赢家,本手作废退款' };
        return;
      }
      // 评估牌力 (无辜者)
      const scores = {};
      for (const p of innocents) scores[p.id] = evaluate7([...p.hole, ...this.board]);
      // 边池分配
      const payouts = {};
      const levels = [...new Set(this.players.map(p => p.totalInvested).filter(v => v > 0))].sort((a, b) => a - b);
      let prev = 0;
      const winInfo = [];
      for (const lv of levels) {
        const slice = this.players.reduce((s, p) => s + (Math.min(p.totalInvested, lv) - Math.min(p.totalInvested, prev)), 0);
        prev = lv;
        if (slice <= 0) continue;
        const eligible = innocents.filter(p => p.totalInvested >= lv);
        if (!eligible.length) { // 无合法赢家: 该切片按贡献退回各贡献者
          const prevLv = levels[levels.indexOf(lv) - 1] || 0;
          for (const p of this.players) {
            const contrib = Math.min(p.totalInvested, lv) - Math.min(p.totalInvested, prevLv);
            if (contrib > 0) p.chips += contrib;
          }
          continue;
        }
        let best = null;
        for (const p of eligible) if (!best || cmpArr(scores[p.id], best) > 0) best = scores[p.id];
        const winners = eligible.filter(p => cmpArr(scores[p.id], best) === 0);
        const share = Math.floor(slice / winners.length);
        let remainder = slice - share * winners.length;
        for (const w of winners) {
          let amt = share + (remainder > 0 ? 1 : 0); if (remainder > 0) remainder--;
          payouts[w.id] = (payouts[w.id] || 0) + amt;
          winInfo.push({ id: w.id, amount: amt, hand: handName(scores[w.id]) });
        }
      }
      for (const pid of Object.keys(payouts)) this.player(pid).chips += payouts[pid];
      const msg = winInfo.map(w => { const p = this.player(w.id); return p.name + ' 以「' + w.hand + '」赢得 ' + this.fmt(w.amount); }).join('; ');
      this.result = { winners: winInfo, voidHand: false, message: msg, offenders: [...offenders] };
      this.publicLog('🏆 摊牌: ' + msg);
      for (const p of actives) this.publicLog(p.name + ' 底牌: ' + p.hole.map(cardStr).join(' ') + (offenders.has(p.id) ? '(造牌判负)' : ''));
    }

    /* ---------- 私有视图 (隐藏信息按接收者过滤) ---------- */
    getView(forId) {
      const me = this.player(forId);
      const showdown = this.phase === 'complete';
      const pub = c => ({ rank: c.rank, suit: c.suit, id: c.id, str: cardStr(c) });
      const view = {
        phase: this.phase, street: this.street, streetName: STREET_NAMES[this.street],
        board: this.board.map(pub), pot: this.potTotal(),
        currentBet: this.currentBet, actorId: this.currentActorId,
        handIndex: this.handIndex,
        awaiting: [...this.awaiting],
        priority: this.priorityOrder(),
        result: this.result,
        // 公开信息白名单: 其他玩家对象绝不携带 skillsUsed / defensePreset / defenseUsed /
        // defenseFired 等任何技能与防御状态 —— 技能秘密提交, 只有本人的 me 里才有自己的技能状态
        players: this.players.map(p => ({
          id: p.id, name: p.name, role: p.role, roleName: ROLES[p.role].name,
          chips: p.chips, streetBet: p.streetBet, totalInvested: p.totalInvested,
          folded: p.folded, allin: p.allin, isButton: this.players[this.buttonIdx] === p,
          holeCount: p.hole.length,
          hole: (showdown && !p.folded) ? p.hole.map(pub) : null
        })),
        logs: this.logs.filter(l => !l.to || l.to === forId || (Array.isArray(l.to) && l.to.includes(forId))).map(l => l.text)
      };
      if (me) {
        const myHole = me.fakeHole || me.hole;
        view.me = {
          id: me.id, chips: me.chips,
          hole: myHole.map(pub),
          callAmount: this.callAmount(forId),
          minRaiseTo: this.minRaiseTo(),
          canAct: this.phase === 'betting' && this.currentActorId === forId,
          canAccuse: !!(me.evidence && !me.accuseUsed && !me.folded),
          evidence: me.evidence,
          intel: me.intel.map(it => ({ ...it })),
          skills: ROLES[me.role].skills.map(k => ({
            key: k, name: SKILLS[k].name, kind: SKILLS[k].kind, desc: SKILLS[k].desc,
            used: !!me.skillsUsed[k]
          })),
          defensePreset: me.defensePreset,
          defenseUsed: me.defenseUsed
        };
      }
      return view;
    }
  }

  return { Engine, ROLES, SKILLS, STREET_NAMES, evaluate7, handName, cardStr, rankStr, mulberry32, formatBB, toBB };
});
