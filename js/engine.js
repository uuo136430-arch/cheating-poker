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
    xiaodao: { name: '陈小刀', title: '赌侠·手法型', skills: ['redraw', 'shuffle', 'counter'] },
    shiyijian: { name: '石一坚', title: '澳门风云·魔术型', skills: ['boardswap', 'prophecy', 'misdirect'] },
    chenjincheng: { name: '陈金城', title: '赌枭·枭雄型', skills: ['markeye', 'borrowknife', 'counterplay'] },
    qimeng: { name: '绮梦', title: '赌圣·魅惑型', skills: ['dreamfog', 'seal', 'decoy'] },
    longwu: { name: '龙五', title: '赌神·守护型', skills: ['observe', 'deathstare', 'bodyshield'] },
    sanshu: { name: '三叔', title: '赌圣·废牌运气型', skills: ['recycle', 'eavesdrop', 'luck'] },
    dajun: { name: '大军', title: '赌侠·特异功能干扰型', skills: ['hypnosis', 'blindfold', 'aegis'] }
  };
  /* 结算层级 (v1.8/v1.9): L1 牌堆层 → L2 信息层 → L3 干扰层 → L4 自身层 → L5 交互层 → L6 证据刷新。
   * 梦境干扰的延迟标记、催眠术的恍惚标记都在信息层结算前由预处理挂上 (见 _resolveSkills);
   * 催眠的目标偏移在各层分发时处理; 狗屎运改指在目标防御判定之前处理 (见 _luckChain)。 */
  const SKILLS = {
    listen: { name: '听声辨点', role: 'gaojin', kind: 'active', layer: 2, power: 3, desc: '获知指定对手一张底牌的点数(不知花色),对方会收到含技能名的提示' },
    swap: { name: '瞬间换牌', role: 'gaojin', kind: 'active', layer: 5, power: 4, desc: '自己一张底牌与指定对手一张底牌精准交换,双方立刻看到新牌;涉及牌位本阶段锁定' },
    warning: { name: '千术预警', role: 'gaojin', kind: 'defense', power: 2, desc: '防御·每手1次:本阶段指向自己的技能发动时获知发动者+技能名,效果照常生效' },
    peek: { name: '透视眼', role: 'axing', kind: 'active', layer: 2, power: 3, desc: '查看下一张公共牌的完整牌面,仅自己可见' },
    forge: { name: '搓牌变牌', role: 'axing', kind: 'active', layer: 4, power: 4, desc: '把自己一张底牌改为任意点数(花色不变),带责任标记;摊牌与已亮牌重复则判负' },
    mindshield: { name: '意念对抗', role: 'axing', kind: 'defense', power: 2, desc: '防御·每手1次:抵消本阶段第一个指向自己的操控技能,发动者立刻收到失败通知;不挡侦查' },
    redraw: { name: '飞牌换底', role: 'xiaodao', kind: 'active', layer: 1, power: 3, desc: '自己一张底牌回牌堆洗入,抽牌堆顶1张为新底牌(随机)' },
    shuffle: { name: '控牌洗牌', role: 'xiaodao', kind: 'active', layer: 1, power: 3, desc: '牌堆顶3张随机重排,自己也不知新顺序' },
    counter: { name: '暗中反制', role: 'xiaodao', kind: 'defense', power: 3, desc: '防御·每手1次:秘密抵消第一个指向自己的操控技能并给发动者假成功反馈,本下注轮结束时揭晓' },
    boardswap: { name: '魔术换景', role: 'shiyijian', kind: 'active', layer: 1, power: 4, desc: '公开表演:把一张指定的已发公共牌与牌堆顶交换,被换下的公共牌进弃牌堆;换上来的牌是正常牌(无造牌标记)。翻前无公共牌时不可用' },
    prophecy: { name: '预言标记', role: 'shiyijian', kind: 'active', layer: 2, power: 3, desc: '选「转牌」或「河牌」,立即获知该位置将发出的牌的完整牌面。注意:标记的是那张牌本身,不是位置——之后牌堆顺序被改变时,情报仍指那张牌(它最终可能不在所选位置发出)' },
    misdirect: { name: '障眼遁术', role: 'shiyijian', kind: 'defense', power: 2, desc: '防御·每手1次:本阶段第一个指向自己的操控技能不被抵消,而是被转移到牌堆(对方实际与牌堆顶完成交换,反馈与真成功完全相同,无从察觉);街末私下告知你已触发(不告知对方技能名)' },
    markeye: { name: '记号眼', role: 'chenjincheng', kind: 'active', layer: 2, power: 2, desc: '看指定对手一张底牌的花色(只有花色),对方完全无提示;情报过期规则同听声辨点(牌被换走即作废)' },
    borrowknife: { name: '借刀换牌', role: 'chenjincheng', kind: 'active', layer: 5, power: 4, desc: '限3人及以上对局:指定另外两名玩家各出一张底牌互换,自己不参与。任一侧防御成功阻挡则整次交换失败(只告知你失败,不说是哪侧挡的)' },
    counterplay: { name: '将计就计', role: 'chenjincheng', kind: 'defense', power: 3, desc: '防御·每手1次:本街被换牌类技能命中时不抵消,换牌照常发生;轮到你下注行动前,你可二选一:保留换来的牌/换回原牌(只有你自己知道);未选择或先弃牌则默认保留' },
    dreamfog: { name: '梦境干扰', role: 'qimeng', kind: 'active', layer: 3, power: 4, desc: '干扰类:指定一名对手,他本街通过自己信息类技能(听声/透视/预言/记号/观察)获得的结果延迟到他完成本街下注行动后才送达;他只会察觉「一阵恍惚、情报被延迟」,不知是谁所为' },
    seal: { name: '飞针封穴', role: 'qimeng', kind: 'active', layer: 3, power: 3, desc: '干扰类·公开动作:选一名对手及其一个尚未使用的技能,封印至本手结束(全桌可见)。只能封未使用的技能,本街已提交的防御=已使用,不可封' },
    decoy: { name: '替身娃娃', role: 'qimeng', kind: 'defense', power: 2, desc: '防御·每手1次:本街第一个指向自己的信息类技能(听声/记号/观察)返回伪造结果,侦查者无从察觉;街末私下告知你已触发(不告知对方技能名)。对操控类无效' },
    observe: { name: '观察入微', role: 'longwu', kind: 'active', layer: 2, power: 3, desc: '获知指定对手本手至今已使用过的技能清单(名称列表),仅自己可见。这是唯一能合法获知他人技能使用情况的通道' },
    deathstare: { name: '死亡凝视', role: 'longwu', kind: 'active', layer: 3, power: 3, desc: '干扰类·公开:选一名对手并公开宣布,本街内该对手指向你的操控类技能在结算时自动落空(技能视为已消耗,对方结算后私下收到通知)。不影响他打别人,不影响信息/干扰类' },
    bodyshield: { name: '以身挡牌', role: 'longwu', kind: 'defense', power: 3, desc: '防御·每手1次:抵消本街第一个指向自己的操控技能(发动者收到被抵消通知),且发动者在本手剩余时间里不能再指向你使用任何技能(提交时被引擎拒绝并私下提示他)' },
    recycle: { name: '废牌回收', role: 'sanshu', kind: 'active', layer: 1, power: 3, desc: '牌堆类:查看当前弃牌堆(仅你可见,含被换下的公共牌与已弃牌玩家的底牌),从中选一张放到牌堆顶;弃牌堆为空时不可用(提交不生效)。造牌责任标记随牌,回收的牌之后被发出仍可溯源' },
    eavesdrop: { name: '耳听八方', role: 'sanshu', kind: 'passive', power: 2, desc: '被动情报(无需提交):每条街下注轮结束时,自动私下告知你该街所有弃牌中点数最大的一张(花色+点数),每街最多触发1次;该街无弃牌则不发。不受梦境干扰延迟。被动技能不可被飞针封穴封印' },
    luck: { name: '狗屎运', role: 'sanshu', kind: 'passive', power: 4, desc: '被动防御(全场唯一,无需提交、不占技能名额):本手内第一次成为信息类或操控类技能的目标时,该技能自动随机改指到另一名仍在局中的玩家(不能改指回你或原施术者;无其他合法目标则不触发),改指后按新目标正常结算(含其防御判定);施术者不会收到改指提示,你只知道技能被弹走了、不知弹给了谁。被动技能不可被飞针封穴封印' },
    hypnosis: { name: '催眠术', role: 'dajun', kind: 'active', layer: 3, power: 4, desc: '干扰类:指定一名对手,他本街提交的主动技能在结算时目标随机偏移到另一名合法目标(合法目标含你本人,可能歪打到你;技能无目标或唯一合法目标就是原目标时不偏移);对方提交后只察觉「一阵恍惚」,不知是谁所为。对被动技能(耳听八方/狗屎运)无效;对方本街没用主动技能则落空不返还' },
    blindfold: { name: '发功蒙眼', role: 'dajun', kind: 'active', layer: 3, power: 3, desc: '干扰类:指定一名对手及其一张底牌牌位,本街内他在自己的视图(HUD大牌与3D自牌)里看不见那张牌(显示为牌背),下街自动恢复;遮蔽跟牌位不跟牌——该牌位被换入的新牌同样看不见。不影响该牌的实际结算与摊牌' },
    aegis: { name: '功力护罩', role: 'dajun', kind: 'defense', power: 2, desc: '防御·每手1次:本街内指向自己的干扰类技能(梦境干扰/催眠术/发功蒙眼/飞针封穴)全部无效,施术者私下收到「被功力护罩挡下」;对信息类、操控类技能无效' }
  };
  const STREET_NAMES = ['翻前', '翻牌', '转牌', '河牌'];
  /* v1.9 技能类别 (狗屎运改指的判定口径): info 信息类 / manip 操控类 — 只有这两类指向三叔时会被狗屎运弹开;
   * disrupt 干扰类不触发狗屎运 (但会被功力护罩拦截, 拦截名单在各技能结算处逐项判定)。 */
  const SKILL_CLASS = {
    listen: 'info', peek: 'info', prophecy: 'info', markeye: 'info', observe: 'info',
    swap: 'manip', borrowknife: 'manip',
    dreamfog: 'disrupt', seal: 'disrupt', deathstare: 'disrupt', hypnosis: 'disrupt', blindfold: 'disrupt',
    shuffle: 'deck', boardswap: 'deck', redraw: 'self', forge: 'self', recycle: 'deck'
  };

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
      this.phase = 'idle';         // idle|skill|betting|complete
      this.street = 0;             // 0翻前 1翻牌 2转牌 3河牌
      this.deck = [];
      this.discard = [];           // v1.8: 弃牌堆 (魔术换景换下的公共牌进这里; 全桌牌数恒为 deck+board+discard+hole=52)
      this.streetFoldDiscards = []; // v1.9: 本街下注中弃掉的底牌 (仍留在弃牌者 hole 里, 仅作弃牌堆口径与耳听八方统计)
      this.discardMark = 0;         // v1.9: 本街开始时 this.discard 的长度 (划分"本街弃牌"的边界)
      this.board = [];
      this.logs = [];              // {text, to:null|id|[ids], street}
      this.result = null;
      this.awaiting = new Set();   // 当前步骤等待提交的玩家id (技能阶段)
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
        id: p.id, name: p.name, role: p.role, chips: p.chips != null ? p.chips : 100 * this.bigBlind, // v1.16: 未传筹码时的默认买入 = 100 BB (旧值写死 1000, 与各桌大盲脱节); 前端与模拟均显式传 chips, 此兜底不改变其口径
        hole: [], streetBet: 0, totalInvested: 0, folded: true, allin: false, acted: false,
        skillsUsed: {}, streetDefense: null, defenseFired: false, intel: [], knownExtra: [],
        // v1.18 规则变更 (Louis 拍板): 防御与主动技能平级且无预置 —— 防御技能与主动技能一样
        // 在技能阶段提交; streetSkillUsed = 本街已提交的技能 key, streetDefense = 本街提交的
        // 防御技能 key (结算先登记防御再结算攻击), 两者每街开局清零; 被动技能不占名额
        streetSkillUsed: null,
        accuseUsed: false, evidence: null, fakeHole: null, isAI: !!p.isAI,
        // v1.8 新状态: sealed=被飞针封穴的技能(本手); lockedAttackers=被以身挡牌反锁的攻击者(本手, 记在龙五本人身上);
        // staredBy=本街对自己施放死亡凝视的玩家(记在被凝视者身上); foggedBy/foggedStreet=本街梦境干扰来源;
        // delayedIntel=被梦境干扰暂存的情报; pendingChoice=将计就计待决选择
        sealed: {}, lockedAttackers: {}, staredBy: {}, foggedBy: null, foggedStreet: -1,
        delayedIntel: [], pendingChoice: null,
        // v1.9 新状态: maskedSlots=本街被发功蒙眼遮蔽的底牌牌位 (记在被蒙眼者身上, 跟牌位不跟牌);
        // hypnotizedBy/hypnotizedStreet=本街催眠来源 (记在被催眠者身上); luckFired=狗屎运本手是否已触发
        // (内部计数, 不进任何视图); eavesdropStreet=耳听八方最近一次送达的街道 (每街最多1次)
        maskedSlots: {}, hypnotizedBy: null, hypnotizedStreet: -1, luckFired: false, eavesdropStreet: -1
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
      if (this.phase === 'skill' || this.phase === 'betting')
        throw new Error('上一手尚未结束,不能开始新一手');
      const seated = this.players.filter(p => p.chips > 0);
      if (seated.length < 2) throw new Error('至少需要2名有筹码的玩家');
      this.handIndex++;
      this.priorityIdx = (this.priorityIdx + 1) % this.players.length;
      this.deck = shuffleArr(makeDeck(), this.rand);
      this.discard = [];
      this.streetFoldDiscards = [];
      this.discardMark = 0;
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
        p.skillsUsed = {}; p.streetDefense = null; p.defenseFired = false; p.streetSkillUsed = null; p.intel = [];
        p.knownExtra = []; p.accuseUsed = false; p.evidence = null; p.fakeHole = null;
        p.sealed = {}; p.lockedAttackers = {}; p.staredBy = {}; p.foggedBy = null; p.foggedStreet = -1;
        p.delayedIntel = []; p.pendingChoice = null;
        p.maskedSlots = {}; p.hypnotizedBy = null; p.hypnotizedStreet = -1; p.luckFired = false; p.eavesdropStreet = -1;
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
      // v1.18 规则简化 (Louis 拍板): 防御不再预置, 取消独立防御阶段 —— 防御技能与主动技能
      // 完全一样, 在每街的技能阶段里一起秘密提交。每街开局清零本街技能名额与本街防御登记。
      for (const p of this.players) { p.streetSkillUsed = null; p.streetDefense = null; p.defenseFired = false; }
      if (this.street <= 2) {
        this._beginSkillSubmit();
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
    submitSkill(id, skill) {
      if (this.phase !== 'skill' || !this.awaiting.has(id)) return false;
      const p = this.player(id);
      let s = null;
      if (skill && skill.type) {
        const def = SKILLS[skill.type];
        if (def && def.role === p.role && (def.kind === 'active' || def.kind === 'defense')) {
          if (p.skillsUsed[skill.type]) {
            // 每手一次: 已用过的技能 (含防御) 再次提交不生效, 私下提示本人
            // (提交本身照常被接受为「本街不再行动」, 不卡阶段)
            this.log('⛔ 「' + def.name + '」每手只能使用一次,你本手已经使用过,本次提交不生效', id);
          } else if (p.sealed && p.sealed[skill.type]) {
            // v1.8 飞针封穴: 被封印的技能本手不可提交 (提交不生效, 技能不消耗), 私下提示本人
            this.log('⛔ 你的「' + def.name + '」已被「飞针封穴」封印,本手内不可用(本次提交不生效)', id);
          } else if (def.kind === 'defense') {
            // v1.18 规则简化: 防御技能在技能阶段提交即登记本街防御状态 (streetDefense),
            // 提交即算使用 (每手一次), 并占用本街唯一的技能名额 (与主动技能二选一)。
            // 时序语义: 同街提交同时且秘密 —— _resolveSkills 的预处理与各技能结算都先读
            // 本街防御登记再处理攻击, 故同街提交的防御照常挡同街攻击。
            p.streetDefense = skill.type;
            p.streetSkillUsed = skill.type;
            p.skillsUsed[skill.type] = true;
            p.defenseFired = false;
          } else {
            // v1.8 以身挡牌反锁: 指向已锁定自己的龙五 -> 提交校验层拒绝并私下提示 (技能不消耗)
            let locked = false;
            const tgts = [skill.targetId, skill.target2Id].filter(Boolean);
            for (const tid of tgts) {
              const tp = this.player(tid);
              if (tp && tp.lockedAttackers && tp.lockedAttackers[id]) {
                this.log('⛔ 此人已被龙五锁定,你本手内不能再对 ' + tp.name + ' 使用技能(本次提交不生效)', id);
                locked = true;
                break;
              }
            }
            if (!locked) s = skill;
          }
        }
      }
      if (s) p.streetSkillUsed = s.type; // 主动技能被接受即占用本街名额 (与防御提交共用同一标记)
      this.skillSub[id] = s;
      this.awaiting.delete(id);
      if (this.awaiting.size === 0) { this._resolveSkills(); this._beginBetting(); }
      this._pump();
      return true;
    }
    /* v1.8 将计就计待决选择: keep=true 保留换来的牌; keep=false 换回原牌。
     * 只能在本人下注回合、做出下注动作之前提交; 结果只有本人知道 (攻击者无任何新提示)。 */
    submitChoice(id, keep) {
      const p = this.player(id);
      if (!p || !p.pendingChoice) return false;
      if (this.phase !== 'betting' || this.currentActorId !== id) return false;
      const pc = p.pendingChoice;
      p.pendingChoice = null;
      if (!keep && pc.type === 'swapback') {
        const o = this.player(pc.otherId);
        if (o && p.hole[pc.mySlot] && o.hole[pc.otherSlot] && o.hole[pc.otherSlot].uid === pc.cardUid) {
          const tmp = p.hole[pc.mySlot]; p.hole[pc.mySlot] = o.hole[pc.otherSlot]; o.hole[pc.otherSlot] = tmp;
          // 与暗中反制假视图的同步口径一致: 对方若持有假感知牌面, 把这次真实换回同步进其假视图 (被反制的锁定牌位不会被触及)
          if (o.fakeHole) o.fakeHole[pc.otherSlot] = { uid: o.hole[pc.otherSlot].uid, rank: o.hole[pc.otherSlot].rank, suit: o.hole[pc.otherSlot].suit, id: o.hole[pc.otherSlot].id };
          if (p.fakeHole) p.fakeHole[pc.mySlot] = { uid: p.hole[pc.mySlot].uid, rank: p.hole[pc.mySlot].rank, suit: p.hole[pc.mySlot].suit, id: p.hole[pc.mySlot].id };
          this._markStale(p.id, pc.mySlot); this._markStale(o.id, pc.otherSlot);
          this.log('你用「将计就计」换回了自己的原牌(对方不会收到任何提示)', id);
        } else {
          this.log('你想用「将计就计」换回原牌,但那张牌已不在原处,只能保留现在的牌', id);
        }
      } else {
        this.log('你用「将计就计」选择保留换来的牌', id);
      }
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

    /* ---------- 分层结算 ----------
     * L1 牌堆层 (洗牌 → 魔术换景 → 飞牌换底) → L2 信息层 (听声/透视/预言/记号/观察)
     * → L3 干扰层 (梦境干扰/飞针封穴/死亡凝视) → L4 自身层 (搓牌) → L5 交互层 (瞬间换牌/借刀换牌)
     * → L6 证据刷新。梦境干扰的延迟标记在 L2 结算前由预处理挂上: 干扰在提交时已经确定,
     * 它要延迟的正是本街 L2 产出的情报; 正式结算 (消耗/日志) 仍在 L3。
     * 飞针封穴在 L3 落印后, L4/L5 尚未结算的被封技能在分发时跳过 (见 _sealedNow)。 */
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
      // 预处理: 催眠术挂恍惚标记 (目标偏移在各层分发时处理, 见 _maybeOffset)。同街对封压制 (封穴在标记层先胜)
      // 与功力护罩拦截 (干扰类对本街已提交护罩者无效) 与梦境干扰同口径。被催眠者只收到恍惚提示, 不知是谁所为。
      this._hypApplied = {}; this._hypBlocked = {};
      // v1.18 审计修复 BUG-C: 「封穴在标记层先胜」的压制只统计真正能落印的封穴。两种封穴落不了印,
      // 不得据此压制目标技能: (1) 技能拥有者本街已提交了功力护罩 — 封穴在 L3 会被护罩挡下、根本不落印
      // (修复前: 大军护罩挡下封穴后, 其催眠仍被预处理压制失效); (2) 封穴者本人已被催眠且存在其他
      // 合法目标 — 其封穴在 L3 分发时必被偏移到别人身上, 落不到原目标头上。
      const sealSuppresses = (y, ownerId) => {
        const owner = this.player(ownerId);
        if (owner && owner.streetDefense === 'aegis') return false;
        const sealer = this.player(y.pid);
        if (sealer && sealer.hypnotizedBy && sealer.hypnotizedStreet === this.street) {
          if (this.activePlayers().some(q => q.id !== y.pid && q.id !== ownerId)) return false;
        }
        return true;
      };
      const hypSubs = subs.filter(x => x.skill.type === 'hypnosis');
      // 第一遍: 先挂恍惚标记 (压制裁定放到第二遍统一做, 使「封穴者是否被催眠」不依赖提交先后顺序)
      for (const x of hypSubs) {
        const t = this.player(x.skill.targetId);
        if (!t || t.folded || t.id === x.pid) continue;
        if (t.streetDefense === 'aegis') { this._hypBlocked[x.pid] = t.id; continue; }
        t.hypnotizedBy = x.pid; t.hypnotizedStreet = this.street;
        this._hypApplied[x.pid] = true;
      }
      // 第二遍: 被有效封穴压制的催眠回滚其恍惚标记 (与从未发动一致); 未被压制的才向目标发恍惚提示
      for (const x of hypSubs) {
        if (!this._hypApplied[x.pid]) continue;
        const sealedOff = subs.some(y => y.skill.type === 'seal' && y.skill.targetId === x.pid && y.skill.skillKey === 'hypnosis' && sealSuppresses(y, x.pid));
        const t = this.player(x.skill.targetId);
        if (sealedOff) {
          if (t && t.hypnotizedBy === x.pid) { t.hypnotizedBy = null; t.hypnotizedStreet = -1; }
          delete this._hypApplied[x.pid];
        } else if (t) {
          this.log('你感到一阵恍惚,手上的动作似乎有点不听使唤…', t.id);
        }
      }
      // 预处理: 梦境干扰挂标记 (对本街 L2 情报生效)。若本街有人提交了封印该绮梦「梦境干扰」的飞针, 雾不生效 (封穴在标记层先胜);
      // 目标本街已提交功力护罩时雾被挡下 (见 _doDreamfog 的 blocked 分支)。
      this._fogApplied = {}; this._fogBlocked = {};
      for (const x of subs.filter(x => x.skill.type === 'dreamfog')) {
        const sealedOff = subs.some(y => y.skill.type === 'seal' && y.skill.targetId === x.pid && y.skill.skillKey === 'dreamfog' && sealSuppresses(y, x.pid));
        if (sealedOff) continue;
        const t = this.player(x.skill.targetId);
        if (t && !t.folded && t.id !== x.pid && t.streetDefense === 'aegis') { this._fogBlocked[x.pid] = t.id; continue; }
        if (this._applyFogMark(x.pid, x.skill)) this._fogApplied[x.pid] = true;
      }
      // L1 牌堆层: 洗牌 → 换景 → 换底 → 废牌回收 (回收最后结算, 保证"放到牌堆顶"在本层结束时字面成立)
      for (const x of byLayer(1).filter(x => x.skill.type === 'shuffle')) this._doShuffle(x.pid);
      for (const x of byLayer(1).filter(x => x.skill.type === 'boardswap')) this._doBoardswap(x.pid, x.skill);
      for (const x of byLayer(1).filter(x => x.skill.type === 'redraw')) this._doRedraw(x.pid, x.skill);
      for (const x of byLayer(1).filter(x => x.skill.type === 'recycle')) this._doRecycle(x.pid, x.skill);
      // L2 信息层
      for (const x of byLayer(2)) {
        this._maybeOffset(x);
        if (x.skill.type === 'listen') this._doListen(x.pid, x.skill);
        else if (x.skill.type === 'peek') this._doPeek(x.pid);
        else if (x.skill.type === 'prophecy') this._doProphecy(x.pid, x.skill);
        else if (x.skill.type === 'markeye') this._doMarkeye(x.pid, x.skill);
        else if (x.skill.type === 'observe') this._doObserve(x.pid, x.skill);
      }
      // L3 干扰层 (v1.18 审计修复 BUG-A: 分发前同样过 _sealedNow 守卫 — 原先只有 L4/L5 有守卫,
      // 同街同层内封穴按优先位先落印时, 死亡凝视/发功蒙眼/封穴本身仍会照常结算, 与「被封技能不可用」矛盾)
      for (const x of byLayer(3)) {
        this._maybeOffset(x);
        if (this._sealedNow(x)) continue;
        if (x.skill.type === 'dreamfog') this._doDreamfog(x.pid, x.skill);
        else if (x.skill.type === 'seal') this._doSeal(x.pid, x.skill);
        else if (x.skill.type === 'deathstare') this._doDeathstare(x.pid, x.skill);
        else if (x.skill.type === 'hypnosis') this._doHypnosis(x.pid, x.skill);
        else if (x.skill.type === 'blindfold') this._doBlindfold(x.pid, x.skill);
      }
      // L4 自身层 (被封印的技能在分发时跳过)
      for (const x of byLayer(4)) if (x.skill.type === 'forge' && !this._sealedNow(x)) this._doForge(x.pid, x.skill);
      // L5 交互层
      for (const x of byLayer(5)) {
        this._maybeOffset(x);
        if (this._sealedNow(x)) continue;
        if (x.skill.type === 'swap') this._doSwap(x.pid, x.skill);
        else if (x.skill.type === 'borrowknife') this._doBorrowknife(x.pid, x.skill);
      }
      // L6: 证据刷新
      this._refreshAllEvidence();
    }
    // 结算分发守卫: 技能在本街结算途中被飞针封穴封印 -> 不发动、不消耗, 私下告知本人
    _sealedNow(x) {
      const p = this.player(x.pid);
      if (p && p.sealed && p.sealed[x.skill.type] && !p.skillsUsed[x.skill.type]) {
        this.log('你的「' + SKILLS[x.skill.type].name + '」已被「飞针封穴」封印,未能发动', x.pid);
        return true;
      }
      return false;
    }
    /* 情报投递统一出口: 玩家本街被梦境干扰笼罩时, 自己信息类技能的结果先暂存,
     * 到他完成本街下注行动后才送达 (见 _deliverDelayed); 否则立即入账。
     * knownExtra 是证据记账, 与情报一起延迟 (没拿到情报就不算「知道那张牌」)。 */
    _isFogged(p) { return p && p.foggedBy && p.foggedStreet === this.street; }
    _giveIntel(p, item, knownExtra, logText) {
      if (this._isFogged(p)) {
        const first = p.delayedIntel.length === 0;
        p.delayedIntel.push({ item: item, knownExtra: knownExtra || null });
        if (first) this.log('💭 你感到一阵恍惚,情报似乎被延迟了(将在你完成本街下注行动后送达)', p.id);
        return 'delayed';
      }
      if (knownExtra) p.knownExtra.push(knownExtra);
      p.intel.push(item);
      if (logText) this.log(logText, p.id);
      return 'ok';
    }
    _deliverDelayed(p) {
      if (!p || !p.delayedIntel.length) return;
      for (const d of p.delayedIntel) {
        if (d.knownExtra) p.knownExtra.push(d.knownExtra);
        d.item.delayed = true;
        p.intel.push(d.item);
      }
      p.delayedIntel = [];
      this.log('💭 延迟的情报送达了(见情报面板)', p.id);
      this._refreshAllEvidence();
    }
    // 街末私密通知: 替身娃娃/障眼遁术被触发后, 在下注轮结束时私下告知防御者 (不告知对方技能名)
    _flushDefenseNotices() {
      for (const p of this.players) {
        if (!p.defenseFired) continue;
        if (p.streetDefense === 'decoy') this.log('你的「替身娃娃」本街已触发: 有一次侦查被引向了假情报(对方无从察觉)', p.id);
        else if (p.streetDefense === 'misdirect') this.log('你的「障眼遁术」本街已触发: 有一次指向你的操控被转移到了牌堆(对方无从察觉)', p.id);
      }
    }
    _applyFogMark(pid, skill) {
      const t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) return false;
      t.foggedBy = pid; t.foggedStreet = this.street;
      return true;
    }
    /* ---------- v1.9 催眠偏移 ----------
     * 被催眠者本街提交的主动技能在分发结算前调用: 若技能指向玩家, 把目标在合法目标集合中随机改指
     * (合法目标 = 仍在局中的其他玩家, 含催眠者本人; 排除原目标 — 改指必须换人; 无其他合法目标则不偏移)。
     * 指向公共牌的技能 (魔术换景) 与无目标技能 (透视/搓牌/换底/洗牌/预言/回收) 不受催眠影响。 */
    _maybeOffset(x) {
      const p = this.player(x.pid);
      if (!p || p.hypnotizedStreet !== this.street || !p.hypnotizedBy) return;
      const s = x.skill;
      const legal = this.activePlayers().filter(q => q.id !== x.pid).map(q => q.id);
      const pick = orig => {
        const rest = legal.filter(id => id !== orig);
        return rest.length ? rest[Math.floor(this.rand() * rest.length)] : null;
      };
      if (s.type === 'borrowknife') {
        const na = pick(s.targetId);
        if (na) s.targetId = na;
        const restB = legal.filter(id => id !== s.target2Id && id !== s.targetId);
        if (restB.length) s.target2Id = restB[Math.floor(this.rand() * restB.length)];
        return;
      }
      if (['listen', 'markeye', 'observe', 'swap', 'dreamfog', 'deathstare', 'seal', 'hypnosis', 'blindfold'].includes(s.type) && s.targetId) {
        const nt = pick(s.targetId);
        if (nt) s.targetId = nt;
      }
    }
    /* ---------- v1.9 狗屎运 (被动改指链) ----------
     * 资格: 目标是三叔且本手未触发过, 且技能属信息类或操控类。触发时把目标随机改指到另一名在局玩家
     * (不能是施术者、不能是刚被弹开的三叔本人); 新目标若也是未触发的三叔则可链式再弹, 每名三叔本手至多
     * 弹一次, 天然防无限循环。无合法候选时不触发 (luckFired 不置位), 技能照常命中三叔。
     * filterFn 可选: 对候选附加过滤 (如换牌的牌位锁)。返回最终目标 (可能与原目标相同)。 */
    _luckEligible(t, skillKey) {
      if (!t || t.role !== 'sanshu' || t.luckFired) return false;
      const cls = SKILL_CLASS[skillKey];
      return cls === 'info' || cls === 'manip';
    }
    _luckChain(attackerId, target, skillKey, filterFn) {
      let t = target;
      while (this._luckEligible(t, skillKey)) {
        const cands = this.activePlayers().filter(q => q.id !== attackerId && q.id !== t.id && (!filterFn || filterFn(q)));
        if (!cands.length) break;
        const nt = cands[Math.floor(this.rand() * cands.length)];
        t.luckFired = true;
        this.log('🍀 你的「狗屎运」触发了: 一个指向你的技能被弹走了(你不知道弹给了谁)', t.id);
        t = nt;
      }
      return t;
    }
    /* ---------- v1.9 弃牌堆口径 ----------
     * 弃牌堆 = 引擎 discard (被换下的公共牌) + 所有已弃牌玩家的底牌 (仍留在其 hole 数组里, 只是口径上归入弃牌堆)。
     * 52 张守恒与证据回查 (_knownInstances 的 allCards) 本就覆盖这两处。 */
    _discardPool() {
      const pool = this.discard.slice();
      for (const p of this.players) if (p.folded) for (const c of p.hole) pool.push(c);
      return pool;
    }
    _doRecycle(pid, skill) {
      const p = this.player(pid);
      const uid = skill.cardUid;
      let card = null, fromPlayer = null, fromDiscard = false;
      if (uid != null) {
        const di = this.discard.findIndex(c => c.uid === uid);
        if (di >= 0) { card = this.discard[di]; this.discard.splice(di, 1); fromDiscard = true; }
        else {
          for (const q of this.players) {
            if (!q.folded) continue;
            const hi = q.hole.findIndex(c => c.uid === uid);
            if (hi >= 0) { card = q.hole[hi]; q.hole.splice(hi, 1); fromPlayer = q; break; }
          }
        }
      }
      if (!card) {
        this.log('「废牌回收」失败: ' + (this._discardPool().length ? '所选的牌已不在弃牌堆' : '弃牌堆为空') + '(不消耗技能)', pid);
        return;
      }
      p.skillsUsed['recycle'] = true;
      this.deck.push(card); // 牌堆顶 = 数组末尾 (发牌用 pop)
      // 仅自己可见: 弃掉的底牌是隐藏信息, 回收了哪张只有三叔本人知道
      this.log('你用「废牌回收」把弃牌堆里的 ' + cardStr(card) + ' 放到了牌堆顶', pid);
    }
    _doHypnosis(pid, skill) {
      const p = this.player(pid);
      if (this._hypBlocked && this._hypBlocked[pid]) {
        const t = this.player(this._hypBlocked[pid]);
        p.skillsUsed['hypnosis'] = true;
        if (t) t.defenseFired = true;
        this.log('你的「催眠术」被 ' + (t ? t.name : '对方') + ' 的「功力护罩」挡下了', pid);
        return;
      }
      // v1.18 审计修复 BUG-D: 恍惚标记在预处理时挂在原目标身上; 若发动者本人被催眠, 其 skill.targetId
      // 已被 _maybeOffset 改指 — 结算与日志必须按实际被标记者 (原目标), 否则日志会报出错误的目标名。
      const t = this.players.find(q => q.hypnotizedBy === pid && q.hypnotizedStreet === this.street) || this.player(skill.targetId);
      if (!t || t.folded || t.id === pid || !this._hypApplied || !this._hypApplied[pid]) {
        const tOff = this.player(skill.targetId);
        if ((t && !t.folded && t.id !== pid) || (tOff && !tOff.folded && tOff.id !== pid)) this.log('「催眠术」未能生效(不消耗技能)', pid);
        return;
      }
      p.skillsUsed['hypnosis'] = true;
      this.log('你用「催眠术」扰乱了 ' + t.name + ' 的心智: 他本街技能的目标将被随机偏移(他只察觉一阵恍惚)', pid);
    }
    _doBlindfold(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      const slot = skill.slot | 0;
      if (!t || t.folded || t.id === pid || !t.hole[slot]) {
        this.log('「发功蒙眼」失败: 目标失效(不消耗技能)', pid); return;
      }
      if (t.streetDefense === 'aegis') {
        // 功力护罩: 干扰类无效, 施术者私下收到被挡下通知 (技能算消耗, 与意念对抗挡换牌同口径)
        t.defenseFired = true; p.skillsUsed['blindfold'] = true;
        this.log('你的「发功蒙眼」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      p.skillsUsed['blindfold'] = true;
      t.maskedSlots[slot] = true; // 遮蔽跟牌位: 该位之后换入的新牌同样被遮 (见 getView)
      this.log('你用「发功蒙眼」遮蔽了 ' + t.name + ' 的一张底牌: 他本街看不见那张牌', pid);
      this._triggerWarning(t, pid, 'blindfold');
    }
    /* ---------- v1.9 耳听八方 (被动投递) ----------
     * 每条街下注轮结束时调用: 本街弃牌 = 本街新进 discard 的牌 (换景) + 本街弃掉的底牌。
     * 直接入账不走 _giveIntel — 裁定: 不受梦境干扰延迟。每名在局三叔每街最多收到 1 次。 */
    _deliverEavesdrop() {
      const pool = this.discard.slice(this.discardMark).concat(this.streetFoldDiscards);
      this.streetFoldDiscards = [];
      this.discardMark = this.discard.length;
      if (!pool.length) return;
      let best = pool[0];
      for (const c of pool) if (c.rank > best.rank) best = c;
      for (const p of this.players) {
        if (p.role !== 'sanshu' || p.folded || p.eavesdropStreet === this.street) continue;
        p.eavesdropStreet = this.street;
        p.intel.push({ kind: 'eavesdrop', cardId: best.id, card: cardStr(best), street: this.street, stale: false });
        p.knownExtra.push({ uid: best.uid, cardId: best.id });
        this.log('👂 你用「耳听八方」得知: 本街弃牌中点数最大的一张是 ' + cardStr(best), p.id);
      }
    }
    _markStale(pid, slot) {
      for (const p of this.players) for (const it of p.intel)
        if ((it.kind === 'listen' || it.kind === 'markeye') && it.targetId === pid && it.slot === slot) it.stale = true;
    }
    _triggerWarning(target, attackerId, skillKey) {
      // 千术预警: 只查目标本人本街的防御登记 (防御自保铁律); 登记当街内每次被指向都会报警
      if (target.streetDefense === 'warning') {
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
      // v1.18 审计修复 BUG-B: 换底在 L1 结算, 同街的发功蒙眼在 L3 才落遮蔽 — 若本街有人对该牌位
      // 提交了蒙眼, 换入的新牌在本街视图里是遮蔽的, 换底日志绝不能写出牌面 (否则等于把牌告诉被蒙者)。
      // 判定口径: 本街提交记录中存在指向 (本人, 该牌位) 的 blindfold, 或该牌位已被遮蔽。
      const bfMasked = !!(p.maskedSlots && p.maskedSlots[slot]) || Object.keys(this.skillSub || {}).some(k => {
        const s = this.skillSub[k];
        return s && s.type === 'blindfold' && s.targetId === pid && (s.slot | 0) === slot;
      });
      this.log('你使用了「飞牌换底」: 换掉一张底牌,新牌是 ' + (bfMasked ? '一张被遮蔽的牌(该牌位被蒙眼,你暂时看不见它)' : cardStr(p.hole[slot])), pid);
    }
    // 替身娃娃判定: 目标本街提交了 decoy 且本街未触发 -> 信息类技能拿到伪造结果, 侦查者无从察觉
    _decoyIntercept(t) {
      if (t.streetDefense === 'decoy' && !t.defenseFired) { t.defenseFired = true; return true; }
      return false;
    }
    _doListen(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      const slot = skill.slot | 0;
      if (!t || t.folded || !t.hole[slot] || t.id === pid) return; // 目标失效: 不消耗
      t = this._luckChain(pid, t, 'listen'); // v1.9 狗屎运: 先改指, 再按新目标结算 (含其替身/预警判定)
      p.skillsUsed['listen'] = true;
      const c = t.hole[slot];
      if (this._decoyIntercept(t)) {
        // 假情报: 随机错误点数; 日志与真结果逐字同构, 被侦查者此时不收到任何提示 (街末才私下知道娃娃触发)
        let fakeRank = c.rank;
        while (fakeRank === c.rank) fakeRank = 2 + Math.floor(this.rand() * 13);
        this._giveIntel(p, { kind: 'listen', targetId: t.id, slot: slot, rank: fakeRank, street: this.street, stale: false }, null,
          '你用「听声辨点」得知: ' + t.name + ' 的一张底牌点数是 ' + rankStr(fakeRank) + '(花色未知)');
        return;
      }
      this._giveIntel(p, { kind: 'listen', targetId: t.id, slot: slot, rank: c.rank, street: this.street, stale: false }, null,
        '你用「听声辨点」得知: ' + t.name + ' 的一张底牌点数是 ' + rankStr(c.rank) + '(花色未知)');
      this.log(p.name + ' 对你使用了「听声辨点」!', t.id);
      this._triggerWarning(t, pid, 'listen');
    }
    _doPeek(pid) {
      const p = this.player(pid);
      const top = this.deck[this.deck.length - 1];
      if (!top) return;
      p.skillsUsed['peek'] = true;
      this._giveIntel(p, { kind: 'peek', cardId: top.id, card: cardStr(top), street: this.street, stale: false },
        { uid: top.uid, cardId: top.id }, '你用「透视眼」看到下一张公共牌是 ' + cardStr(top));
    }
    _doBoardswap(pid, skill) {
      const p = this.player(pid);
      const idx = skill.boardIdx | 0;
      if (!this.board.length || !this.board[idx] || !this.deck.length) {
        this.log('「魔术换景」失败: 尚无可换的公共牌(不消耗技能)', pid); return;
      }
      p.skillsUsed['boardswap'] = true;
      const old = this.board[idx];
      const nw = this.deck.pop();
      this.discard.push(old);
      this.board[idx] = nw;
      // 公开表演: 日志只涉及公共牌本身, 不涉及任何人底牌
      this.publicLog(p.name + ' 表演「魔术换景」: 公共牌 ' + cardStr(old) + ' 被换下,新公共牌是 ' + cardStr(nw));
    }
    _doProphecy(pid, skill) {
      const p = this.player(pid);
      const posName = skill.pos === 'river' ? 'river' : 'turn';
      const posIdx = posName === 'river' ? 4 : 3; // 该位置在公共牌中的下标
      const fromTop = posIdx - this.board.length; // 距牌堆顶的张数 (0=下一张)
      if (fromTop < 0) { this.log('「预言标记」失败: ' + (posName === 'river' ? '河牌' : '转牌') + '已经发出(不消耗技能)', pid); return; }
      const card = this.deck[this.deck.length - 1 - fromTop];
      if (!card) { this.log('「预言标记」失败: 牌堆不足(不消耗技能)', pid); return; }
      p.skillsUsed['prophecy'] = true;
      // 标记的是这张牌本身 (按 uid): 之后牌堆顺序被改变, 情报仍指这张牌
      this._giveIntel(p, { kind: 'prophecy', pos: posName, cardUid: card.uid, cardId: card.id, card: cardStr(card), street: this.street, stale: false },
        { uid: card.uid, cardId: card.id },
        '你用「预言标记」标记了' + (posName === 'river' ? '河牌' : '转牌') + '位置的牌: 它是 ' + cardStr(card) + '(标记的是这张牌本身,牌堆顺序变化不影响情报真实性)');
    }
    _doMarkeye(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      const slot = skill.slot | 0;
      if (!t || t.folded || !t.hole[slot] || t.id === pid) return; // 目标失效: 不消耗
      t = this._luckChain(pid, t, 'markeye'); // v1.9 狗屎运改指 (施术者无从察觉, 反馈口径不变)
      p.skillsUsed['markeye'] = true;
      const c = t.hole[slot];
      if (this._decoyIntercept(t)) {
        let fakeSuit = c.suit;
        while (fakeSuit === c.suit) fakeSuit = SUITS[Math.floor(this.rand() * 4)];
        this._giveIntel(p, { kind: 'markeye', targetId: t.id, slot: slot, suit: fakeSuit, street: this.street, stale: false }, null,
          '你用「记号眼」得知: ' + t.name + ' 的一张底牌花色是 ' + SUIT_CN[fakeSuit] + '(点数未知)');
        return;
      }
      // 记号眼无声无息: 被看者不收到任何提示 (与听声辨点的明示形成差异); 千术预警仍会按其自身规则报警
      this._giveIntel(p, { kind: 'markeye', targetId: t.id, slot: slot, suit: c.suit, street: this.street, stale: false }, null,
        '你用「记号眼」得知: ' + t.name + ' 的一张底牌花色是 ' + SUIT_CN[c.suit] + '(点数未知)');
      this._triggerWarning(t, pid, 'markeye');
    }
    _doObserve(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) return; // 目标失效: 不消耗
      t = this._luckChain(pid, t, 'observe'); // v1.9 狗屎运改指: 观察到的将是新目标的技能清单
      p.skillsUsed['observe'] = true;
      if (this._decoyIntercept(t)) {
        this._giveIntel(p, { kind: 'observe', targetId: t.id, skills: [], street: this.street, stale: false }, null,
          '你用「观察入微」得知: ' + t.name + ' 本手至今尚未使用任何技能');
        return;
      }
      const list = Object.keys(t.skillsUsed);
      this._giveIntel(p, { kind: 'observe', targetId: t.id, skills: list.slice(), street: this.street, stale: false }, null,
        '你用「观察入微」得知: ' + t.name + ' 本手已用技能: ' + (list.length ? list.map(k => SKILLS[k].name).join('、') : '暂无'));
      this._triggerWarning(t, pid, 'observe');
    }
    _doDreamfog(pid, skill) {
      const p = this.player(pid);
      // v1.18 审计修复 BUG-D: 同催眠 — 雾标记在预处理时挂在原目标身上, 结算与日志按实际被标记者,
      // 不用可能已被 _maybeOffset 改指的 skill.targetId (否则日志会报出错误的目标名)。
      const t = this.players.find(q => q.foggedBy === pid && q.foggedStreet === this.street) || this.player(skill.targetId);
      if (this._fogBlocked && this._fogBlocked[pid]) {
        // v1.9 功力护罩: 干扰类无效, 施术者私下收到被挡下通知 (技能算消耗)
        const bt = this.player(this._fogBlocked[pid]);
        p.skillsUsed['dreamfog'] = true;
        if (bt) bt.defenseFired = true;
        this.log('你的「梦境干扰」被 ' + (bt ? bt.name : '对方') + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (!t || t.folded || t.id === pid || !this._fogApplied || !this._fogApplied[pid]) {
        if (t && !t.folded && t.id !== pid) this.log('「梦境干扰」未能生效(不消耗技能)', pid);
        return;
      }
      p.skillsUsed['dreamfog'] = true;
      this.log('你用「梦境干扰」笼罩了 ' + t.name + ': 他本街的信息类技能结果将被延迟送达', pid);
    }
    _doSeal(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      const key = skill.skillKey;
      // v1.9: 被动技能 (耳听八方/狗屎运) 不可封印 — 引擎拒绝, 不消耗
      if (key && SKILLS[key] && SKILLS[key].kind === 'passive') {
        this.log('「飞针封穴」失败: 「' + SKILLS[key].name + '」是被动技能,不可封印(不消耗技能)', pid); return;
      }
      if (!t || t.folded || t.id === pid || !key || !ROLES[t.role].skills.includes(key) || t.skillsUsed[key] || (t.sealed && t.sealed[key])) {
        this.log('「飞针封穴」失败: 只能封印对手尚未使用的技能(不消耗技能)', pid); return;
      }
      if (t.streetDefense === 'aegis') {
        // v1.9 功力护罩: 干扰类无效, 施术者私下收到被挡下通知 (技能算消耗, 封印不公开)
        t.defenseFired = true; p.skillsUsed['seal'] = true;
        this.log('你的「飞针封穴」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      p.skillsUsed['seal'] = true;
      t.sealed[key] = true;
      // 公开威慑: 全桌可见谁封了谁的哪个技能
      this.publicLog(p.name + ' 用「飞针封穴」封印了 ' + t.name + ' 的「' + SKILLS[key].name + '」(本手内不可用)');
    }
    _doDeathstare(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) { this.log('「死亡凝视」失败: 目标失效(不消耗技能)', pid); return; }
      p.skillsUsed['deathstare'] = true;
      t.staredBy[pid] = true;
      this.publicLog(p.name + ' 对 ' + t.name + ' 使出「死亡凝视」: 本街内 ' + t.name + ' 指向 ' + p.name + ' 的操控技能将自动落空');
    }
    // 死亡凝视判定: 标记记在被凝视者 (攻击者) 身上, 键为凝视者 (目标) — 攻击者本街被目标凝视过 -> 其指向目标的操控落空 (已消耗)
    _staredBlock(attackerId, target, skillKey) {
      const atk = this.player(attackerId);
      if (atk && target && atk.staredBy && atk.staredBy[target.id]) {
        atk.skillsUsed[skillKey] = true;
        this.log('你的「' + SKILLS[skillKey].name + '」被 ' + target.name + ' 的「死亡凝视」震慑,落空了!', attackerId);
        this.log('你的「死亡凝视」使 ' + atk.name + ' 本街对你的操控落空', target.id);
        return true;
      }
      return false;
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
    // v1.9 换牌结果文案: 收牌方该牌位正被发功蒙眼遮蔽时, 文案不得出现牌面 (否则等于把牌告诉他);
    // 真实成功与暗中反制假反馈在同一遮蔽情形下仍走同一出口, 逐字同构。
    _swapGainText(receiver, slot, card) {
      if (receiver && receiver.maskedSlots && receiver.maskedSlots[slot]) return '一张被遮蔽的牌(该牌位被蒙眼,你暂时看不见它)';
      return cardStr(card);
    }
    _doSwap(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      const mySlot = skill.mySlot | 0, tSlot = skill.targetSlot | 0;
      if (!t || t.folded || t.id === pid || !p.hole[mySlot] || !t.hole[tSlot]) {
        this.log('「瞬间换牌」失败: 目标失效(不消耗技能)', pid); return;
      }
      const myKey = pid + ':' + mySlot;
      let tKey = t.id + ':' + tSlot;
      if (this.streetLocks.has(myKey) || this.streetLocks.has(tKey)) {
        this.log('「瞬间换牌」失败: 牌位已被锁定(不消耗技能,下阶段可再用)', pid); return;
      }
      // v1.9 狗屎运: 目标是三叔时先改指 (候选的新目标牌位不得已被锁定), 再判新目标的凝视/防御
      t = this._luckChain(pid, t, 'swap', q => !this.streetLocks.has(q.id + ':' + tSlot));
      tKey = t.id + ':' + tSlot;
      // v1.8 死亡凝视: 目标本街凝视过攻击者 -> 操控落空 (已消耗)
      if (this._staredBlock(pid, t, 'swap')) return;
      // L5: 只查目标本人本街的防御登记 (自保铁律)
      const def = t.streetDefense;
      if (def === 'mindshield' && !t.defenseFired) {
        t.defenseFired = true; p.skillsUsed['swap'] = true;
        this.log('你的「瞬间换牌」被 ' + t.name + ' 的「意念对抗」抵消了!', pid);
        this.log('你用「意念对抗」抵消了 ' + p.name + ' 的「瞬间换牌」', t.id);
        return;
      }
      if (def === 'bodyshield' && !t.defenseFired) {
        // 以身挡牌: 抵消 + 反锁 — 攻击者本手内不能再指向龙五使用任何技能 (提交校验层拒绝, 见 submitSkill)
        t.defenseFired = true; p.skillsUsed['swap'] = true;
        t.lockedAttackers[pid] = true;
        this.log('你的「瞬间换牌」被 ' + t.name + ' 的「以身挡牌」抵消了!且你已被龙五锁定,本手内不能再对他使用技能', pid);
        this.log('你用「以身挡牌」抵消了 ' + p.name + ' 的「瞬间换牌」,并已锁定对方(本手内他不能再指向你)', t.id);
        return;
      }
      if (def === 'misdirect' && !t.defenseFired) {
        // 障眼遁术: 不抵消, 把交换转移到牌堆 — 攻击者实际与牌堆顶换牌, 反馈与真实成功逐字相同, 无从察觉
        t.defenseFired = true; p.skillsUsed['swap'] = true;
        const myCard = p.hole[mySlot];
        const topCard = this.deck.pop();
        const pos = 1 + Math.floor(this.rand() * this.deck.length); // 自己的牌进牌堆 (不放回最顶, 避免立刻被发回)
        this.deck.splice(this.deck.length - pos, 0, myCard);
        p.hole[mySlot] = topCard;
        if (p.fakeHole) p.fakeHole[mySlot] = { uid: topCard.uid, rank: topCard.rank, suit: topCard.suit, id: topCard.id };
        p.knownExtra.push({ uid: myCard.uid, cardId: myCard.id });
        this.streetLocks.add(myKey); this.streetLocks.add(tKey);
        this._markStale(pid, mySlot);
        this.log('你用「瞬间换牌」与 ' + t.name + ' 交换底牌,你换到的牌是 ' + this._swapGainText(p, mySlot, topCard), pid);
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
        this.log('你用「瞬间换牌」与 ' + t.name + ' 交换底牌,你换到的牌是 ' + this._swapGainText(p, mySlot, fake[mySlot]), pid);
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
      this.log('你用「瞬间换牌」与 ' + t.name + ' 交换底牌,你换到的牌是 ' + this._swapGainText(p, mySlot, p.hole[mySlot]), pid);
      this.log(p.name + ' 用「瞬间换牌」与你交换了一张底牌,你换到的牌是 ' + this._swapGainText(t, tSlot, t.hole[tSlot]), t.id);
      this._triggerWarning(t, pid, 'swap');
      // v1.8 将计就计: 换牌照常发生, 但给目标挂上待决选择 (轮到他下注行动前二选一, 攻击者无任何新提示)
      if (def === 'counterplay' && !t.defenseFired) {
        t.defenseFired = true;
        t.pendingChoice = { type: 'swapback', mySlot: tSlot, otherId: pid, otherSlot: mySlot, cardUid: p.hole[mySlot].uid, street: this.street };
        this.log('你的「将计就计」已触发: 换牌已发生,轮到你下注行动前可选择「保留换来的牌 / 换回原牌」', t.id);
      }
    }
    /* v1.8 借刀换牌: 指定另外两名玩家 A/B 各出一张底牌互换, 自己不参与 (限 3 人及以上对局)。
     * 原子性: 任一侧的硬防御 (意念对抗/以身挡牌) 成功阻挡 -> 整次交换失败, 只有第一个触发的防御被消耗,
     * 攻击者只收到「失败」 (意念/挡牌按其自身口径会告知被谁挡; 暗中反制则给假成功反馈)。
     * 障眼遁术在一侧时不失败, 改走三方轮转: 该侧改为与牌堆交换, 另一侧照常拿到该侧的原牌, 牌堆收走另一侧的牌。 */
    _doBorrowknife(pid, skill) {
      const p = this.player(pid);
      let A = this.player(skill.targetId), B = this.player(skill.target2Id);
      const slotA = skill.slot | 0, slotB = skill.slot2 | 0;
      const fail = msg => { this.log('「借刀换牌」失败: ' + msg + '(不消耗技能)', pid); };
      if (this.activePlayers().length < 3) { fail('需要3人及以上对局'); return; }
      if (!A || !B || A.folded || B.folded || A.id === B.id || A.id === pid || B.id === pid || !A.hole[slotA] || !B.hole[slotB]) { fail('目标失效'); return; }
      let keyA = A.id + ':' + slotA, keyB = B.id + ':' + slotB;
      if (this.streetLocks.has(keyA) || this.streetLocks.has(keyB)) { fail('牌位已被锁定'); return; }
      // v1.9 狗屎运: 任一侧是三叔时先独立改指 (候选不得是另一侧、不得撞牌位锁), 再判两侧凝视/防御
      A = this._luckChain(pid, A, 'borrowknife', q => q.id !== B.id && !this.streetLocks.has(q.id + ':' + slotA));
      B = this._luckChain(pid, B, 'borrowknife', q => q.id !== A.id && !this.streetLocks.has(q.id + ':' + slotB));
      keyA = A.id + ':' + slotA; keyB = B.id + ':' + slotB;
      // 死亡凝视: 任一侧是凝视过攻击者的龙五 -> 落空 (已消耗)
      if (this._staredBlock(pid, A, 'borrowknife') || this._staredBlock(pid, B, 'borrowknife')) return;
      const sides = [{ t: A, slot: slotA }, { t: B, slot: slotB }];
      // 硬防御检查 (按 A→B 顺序, 只触发第一个): 整次失败
      for (const s of sides) {
        const def = s.t.streetDefense;
        if ((def === 'mindshield' || def === 'bodyshield') && !s.t.defenseFired) {
          s.t.defenseFired = true; p.skillsUsed['borrowknife'] = true;
          if (def === 'mindshield') {
            this.log('你的「借刀换牌」失败了(被其中一方的防御抵消,对方不告诉你是哪一侧)', pid);
            this.log('你用「意念对抗」抵消了 ' + p.name + ' 的「借刀换牌」', s.t.id);
          } else {
            s.t.lockedAttackers[pid] = true;
            this.log('你的「借刀换牌」被 ' + s.t.name + ' 的「以身挡牌」抵消了!且你已被龙五锁定,本手内不能再对他使用技能', pid);
            this.log('你用「以身挡牌」抵消了 ' + p.name + ' 的「借刀换牌」,并已锁定对方(本手内他不能再指向你)', s.t.id);
          }
          this._triggerWarning(s.t, pid, 'borrowknife');
          return;
        }
      }
      // 暗中反制 (任一侧): 整次秘密失败 + 假成功反馈, 本下注轮结束揭晓
      const counterSide = sides.find(s => s.t.streetDefense === 'counter' && !s.t.defenseFired);
      if (counterSide) {
        counterSide.t.defenseFired = true; p.skillsUsed['borrowknife'] = true;
        this.pendingFakes.push({ attackerId: pid, defenderId: counterSide.t.id, street: this.street, skillName: '借刀换牌' });
        this.streetLocks.add(keyA); this.streetLocks.add(keyB);
        // 假反馈文案与真实成功逐字同构
        this.log('你用「借刀换牌」让 ' + A.name + ' 与 ' + B.name + ' 各出一张底牌互换', pid);
        this.log('你用「暗中反制」秘密抵消了 ' + p.name + ' 的「借刀换牌」,对方已收到假成功反馈', counterSide.t.id);
        this._triggerWarning(counterSide.t, pid, 'borrowknife');
        return;
      }
      // 执行交换: 无障眼 = A⇄B; 一侧障眼 = 三方轮转 (障眼侧收牌堆顶, 另一侧收障眼侧原牌, 牌堆收另一侧的牌); 两侧障眼 = 各自与牌堆换
      p.skillsUsed['borrowknife'] = true;
      const cardA = A.hole[slotA], cardB = B.hole[slotB];
      const misA = A.streetDefense === 'misdirect' && !A.defenseFired;
      const misB = B.streetDefense === 'misdirect' && !B.defenseFired;
      const deckSwap = (pl, slot) => { // 与牌堆顶交换一张 (进牌堆位置随机, 不放回最顶)
        const mine = pl.hole[slot];
        const top = this.deck.pop();
        const pos = 1 + Math.floor(this.rand() * this.deck.length);
        this.deck.splice(this.deck.length - pos, 0, mine);
        pl.hole[slot] = top;
        return { given: mine, got: top };
      };
      if (misA && misB) {
        A.defenseFired = true; B.defenseFired = true;
        deckSwap(A, slotA); deckSwap(B, slotB);
      } else if (misA || misB) {
        const M = misA ? A : B, O = misA ? B : A, mSlot = misA ? slotA : slotB, oSlot = misA ? slotB : slotA;
        M.defenseFired = true;
        const mCard = M.hole[mSlot], oCard = O.hole[oSlot];
        const top = this.deck.pop();
        const pos = 1 + Math.floor(this.rand() * this.deck.length);
        this.deck.splice(this.deck.length - pos, 0, oCard); // 另一侧的牌进牌堆
        O.hole[oSlot] = mCard;   // 另一侧照常拿到障眼侧的原牌
        M.hole[mSlot] = top;     // 障眼侧改为收牌堆顶
        if (O.fakeHole) O.fakeHole[oSlot] = { uid: mCard.uid, rank: mCard.rank, suit: mCard.suit, id: mCard.id };
        O.knownExtra.push({ uid: oCard.uid, cardId: oCard.id });
      } else {
        A.hole[slotA] = cardB; B.hole[slotB] = cardA;
        if (A.fakeHole) A.fakeHole[slotA] = { uid: cardB.uid, rank: cardB.rank, suit: cardB.suit, id: cardB.id };
        if (B.fakeHole) B.fakeHole[slotB] = { uid: cardA.uid, rank: cardA.rank, suit: cardA.suit, id: cardA.id };
        A.knownExtra.push({ uid: cardA.uid, cardId: cardA.id });
        B.knownExtra.push({ uid: cardB.uid, cardId: cardB.id });
      }
      this.streetLocks.add(keyA); this.streetLocks.add(keyB);
      this._markStale(A.id, slotA); this._markStale(B.id, slotB);
      this.log('你用「借刀换牌」让 ' + A.name + ' 与 ' + B.name + ' 各出一张底牌互换', pid);
      this.log(p.name + ' 用「借刀换牌」把你的一张底牌与 ' + B.name + ' 交换了,你换到的牌是 ' + this._swapGainText(A, slotA, A.hole[slotA]), A.id);
      this.log(p.name + ' 用「借刀换牌」把你的一张底牌与 ' + A.name + ' 交换了,你换到的牌是 ' + this._swapGainText(B, slotB, B.hole[slotB]), B.id);
      this._triggerWarning(A, pid, 'borrowknife');
      this._triggerWarning(B, pid, 'borrowknife');
      // 将计就计: 任一侧本街提交了将计就计且未触发 -> 换牌已发生, 给该侧挂待决选择 (其原牌现在对方手里)
      for (const s of sides) {
        if (s.t.streetDefense === 'counterplay' && !s.t.defenseFired) {
          const other = s.t === A ? B : A, oSlot = s.t === A ? slotB : slotA;
          // 障眼轮转下该侧原牌进了牌堆/对方手里不确定落点: 只有原牌确实在对方牌位时才给选择
          if (other.hole[oSlot] && (s.t === A ? cardA : cardB).uid === other.hole[oSlot].uid) {
            s.t.defenseFired = true;
            s.t.pendingChoice = { type: 'swapback', mySlot: s.slot, otherId: other.id, otherSlot: oSlot, cardUid: other.hole[oSlot].uid, street: this.street };
            this.log('你的「将计就计」已触发: 换牌已发生,轮到你下注行动前可选择「保留换来的牌 / 换回原牌」', s.t.id);
          }
        }
      }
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
      for (const c of this.discard) allCards.set(c.uid, c);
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
      for (const c of offender.hole) this.streetFoldDiscards.push(c); // v1.9: 强制弃牌同样计入本街弃牌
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
      // v1.8 将计就计待决: 有待决选择时必须先选 (或先弃牌 — 弃牌即默认保留换来的牌)
      if (p.pendingChoice) {
        if (type === 'fold') p.pendingChoice = null;
        else return false;
      }
      if (type === 'fold') {
        p.folded = true; p.acted = true; p.evidence = null;
        for (const c of p.hole) this.streetFoldDiscards.push(c); // v1.9: 本街弃牌记账 (耳听八方/弃牌堆口径)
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
      // v1.8 梦境干扰: 玩家完成本街下注行动后, 被延迟的情报立即送达
      this._deliverDelayed(p);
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
        if (atk) { atk.fakeHole = null; this.log('🎭 揭晓: 你刚才看到的「' + (f.skillName || '瞬间换牌') + '」结果是假的——' + def.name + ' 用「暗中反制」抵消了它,交换并未发生', atk.id); }
        if (def) this.log('你的「暗中反制」已向 ' + atk.name + ' 揭晓', def.id);
      }
      this.pendingFakes = this.pendingFakes.filter(x => x.street !== this.street);
      // v1.8 街末处理: 替身娃娃/障眼遁术触发私下通知; 未能亲自行动者 (如全下) 的被延迟情报在此统一送达;
      // 本街状态清零: 死亡凝视/梦境干扰标记失效, 将计就计未选择者默认保留
      // v1.9 街末处理: 耳听八方被动投递; 发功蒙眼遮蔽与催眠恍惚标记随街失效
      this._flushDefenseNotices();
      this._deliverEavesdrop();
      for (const p of this.players) {
        this._deliverDelayed(p);
        p.staredBy = {}; p.foggedBy = null; p.foggedStreet = -1; p.pendingChoice = null;
        p.maskedSlots = {}; p.hypnotizedBy = null; p.hypnotizedStreet = -1;
      }
      for (const p of this.players) { p.streetBet = 0; p.streetDefense = null; }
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
      // v1.8: 手提前结束时同样补发街末通知与被延迟情报 (记录完整性)
      // v1.9: 同样补发耳听八方并解除蒙眼遮蔽 (本手已结束)
      this._flushDefenseNotices();
      this._deliverEavesdrop();
      for (const p of this.players) { this._deliverDelayed(p); p.pendingChoice = null; p.maskedSlots = {}; p.hypnotizedBy = null; p.hypnotizedStreet = -1; }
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
      for (const p of this.players) p.maskedSlots = {}; // v1.9: 摊牌解除一切蒙眼遮蔽, 底牌正常亮出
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
      const pub = c => ({ rank: c.rank, suit: c.suit, id: c.id, str: cardStr(c), uid: c.uid });
      const view = {
        phase: this.phase, street: this.street, streetName: STREET_NAMES[this.street],
        board: this.board.map(pub), pot: this.potTotal(),
        currentBet: this.currentBet, actorId: this.currentActorId,
        handIndex: this.handIndex,
        awaiting: [...this.awaiting],
        priority: this.priorityOrder(),
        result: this.result,
        // 公开信息白名单: 其他玩家对象绝不携带 skillsUsed / streetDefense /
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
          // v1.9 发功蒙眼: 被遮蔽的牌位只返回遮蔽标记, 真实牌面 (rank/suit/id) 不得出现在本人视图的任何字段里;
          // 遮蔽跟牌位不跟牌 — 该位当前是什么牌都一样遮。摊牌时 maskedSlots 已清零, 不受影响。
          hole: myHole.map((c, i) => (me.maskedSlots && me.maskedSlots[i]) ? { masked: true } : pub(c)),
          // v1.9 弃牌堆: 仅三叔本人的视图携带 (废牌回收选牌用); 弃掉的底牌是隐藏信息, 其他任何人的视图都没有这个字段
          discardPool: me.role === 'sanshu' ? this._discardPool().map(pub) : undefined,
          callAmount: this.callAmount(forId),
          minRaiseTo: this.minRaiseTo(),
          canAct: this.phase === 'betting' && this.currentActorId === forId,
          canAccuse: !!(me.evidence && !me.accuseUsed && !me.folded),
          evidence: me.evidence,
          intel: me.intel.map(it => ({ ...it })),
          // v1.8: pendingChoice 供 HUD 渲染将计就计二选一; skills 带 sealed 标记供技能窗置灰
          pendingChoice: me.pendingChoice ? { type: me.pendingChoice.type } : null,
          skills: ROLES[me.role].skills.map(k => ({
            key: k, name: SKILLS[k].name, kind: SKILLS[k].kind, desc: SKILLS[k].desc,
            used: !!me.skillsUsed[k], sealed: !!(me.sealed && me.sealed[k])
          })),
          streetDefense: me.streetDefense,
          // v1.18: 本街已用技能 (防御与主动平级共用名额); 仅本人视图携带, 供技能面板显示本街状态
          streetSkillUsed: me.streetSkillUsed
        };
      }
      return view;
    }
  }

  return { Engine, ROLES, SKILLS, SKILL_CLASS, STREET_NAMES, evaluate7, handName, cardStr, rankStr, mulberry32, formatBB, toBB };
});
