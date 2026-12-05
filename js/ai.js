/* ============================================================
 * AI 对手策略 v4 (纯 JS, 无依赖): Monte Carlo 权益驱动的扑克决策 + 完全
 * 对称的通用技能决策框架
 * UMD: Node 下 module.exports, 浏览器下 window.PokerAI
 * 所有决策函数签名 (E, engine, playerId, rnd): rnd 为 [0,1) 随机源, 便于模拟复现
 *
 * 扑克技术 (v2 起, 九人同脑, 本轮未动):
 * - 权益: 翻前用 Monte Carlo 预生成的 169 类起手牌 × 对手数权益表;
 *   翻后/有情报时用 Monte Carlo 模拟 (快速 7 张评估器, 排序与引擎 evaluate7
 *   对拍一致), 并把技能情报并入模拟。对手建模 (跨手公开信息画像) 与范围
 *   化权益 (equityPro) 全员共享同一实现与同一参数。
 * - 决策: 综合权益 vs 底池赔率、位置、有效筹码、对手人数、听牌半诈唬、
 *   对手画像调制、SPR 规划与跟注纪律; 造牌被抓风险折损按「本人名下有造
 *   牌在局内」这一状态对任何玩家通用生效 (状态驱动, 非角色驱动)。
 * 约束: 严格遵守引擎规则 — 每技能每手一次、每街至多 1 个主动技能、防御预置即本手已用
 *
 * 技能决策 (v4 对称化): 一套通用框架管全部技能。任何座位的技能决策只由
 * 三类输入决定: (1) 该座位技能清单里还可用的技能 (从引擎 ROLES 数据读);
 * (2) SKILL_KB 的技能属性 (类别/目标形态/揭示内容/克制关系); (3) 对局状态
 * (权益/全桌威胁/本人情报/底池/街道)。决策代码中没有按角色分支、没有按
 * 角色写死的参数表; v3 的逐角色专项 (情报链/换景采样/封穴折扣等) 已改写
 * 为由技能属性驱动的通用规则, 逐角色扑克放宽与专属模式开关已删除。
 * ============================================================ */
/* ============================================================
 * 开源借鉴与许可 (详见 sim-results/balance-100k-v2.md 调研节):
 * - 权益估计架构 (翻前胜率表 + Monte Carlo 胜率估计) 借鉴 ishikota/PyPokerEngine
 *   (MIT License) 的 Estimator 设计; 本文件为独立 JS 实现, 未复制其代码。
 * - 范围化推理 (按行动线收窄对手范围再算权益) 借鉴 OpenSpiel (Apache-2.0,
 *   DeepMind) 与 DeepStack 论文的 CFR/范围思想; 均为算法思想借鉴, 无代码并入
 *   (DeepStack 为 Lua/Torch 双人求解器, 无法在浏览器 JS 运行)。
 * - 7 张评估器 evalFast7 属 Cactus Kev / Paul Senzee 一类位掩码评估算法的
 *   独立实现, 与 goldfire/pokersolver (MIT License) 做了 10 万手随机对拍
 *   (pokersolver 源码 vendor 于 sim-results/vendor/pokersolver/, 含其
 *   LICENSE.md, 仅用于验证链, 不进浏览器运行时)。
 * ============================================================ */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./engine.js'));
  else root.PokerAI = factory(root.PokerEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  /* ============================================================
   * v6 理解层候选组件 (逐件独立开关、逐件单独验收; 开关由环境变量
   * V6FLAGS 注入, 逗号分隔: def,hor,tgt,frg,ctr。全部关闭时与
   * v4 正式版逐字节同构的行为):
   *   def 防御预置 EV 化: 预置期望拦截收益 vs 留到下街的期望, 替代公式阈值
   *     (预置制口径; 21:46 预置取消后由 def2 取代, 本开关仅留档对照);
   *   def2 防御并入技能阶段统一选择: 防御作为候选技能与本街主动计划
   *     走同一 EV 比较 (最终口径: 无防御阶段, 每街至多一技能);
   *   acc 指控时机 EV 化: 已随 v1.21 规则变更退役 (取消玩家主动指控,
   *     改为荷官在证据成立时自动判罚, AI 不再有指控决策);
   *   hor 技能街预算规划: 剩余技能数 > 剩余技能街数时概率门技能必须出手;
   *   tgt 目标选择期望化: pickTarget 计分加入对手画像的期望变现因子;
   *   frg 造牌被抓概率精修: 按街道/摊牌倾向/承诺度估计每名对手的亮牌概率;
   *   ctr 反制链二阶: 防御折价按防御种类区分后果 + 催眠按本街出手概率加权。
   * 铁律 (吸取 v5 教训): 信息单调性——所有组件只用 v4 已有的精确已知
   * 信息 (引擎状态/本人情报/公开画像) 做更对的决策, 绝不用估计替代
   * 任何精确已知量。扑克大脑与引擎均未动; 全部组件按技能属性推导,
   * 零角色分支。
   * ============================================================ */
  /* v6 出货配置 (2026-12-04 总验收达标采纳, 报告 sim-results/understanding-v6.md):
   * def2/frg/ctr 常开; def (预置制, 已被规则变更淘汰)/hor/tgt
   * (逐件验收未达标) 代码保留但常关, 与验收候选逐决策等价。
   * (acc 已于 v1.21 随指控规则变更整体移除, 不再是开关项。) */
  const V6FLAGS = ['def2', 'frg', 'ctr'];
  const F_DEF = V6FLAGS.indexOf('def') >= 0;
  const F_DEF2 = V6FLAGS.indexOf('def2') >= 0;
  const F_HOR = V6FLAGS.indexOf('hor') >= 0;
  const F_TGT = V6FLAGS.indexOf('tgt') >= 0;
  const F_FRG = V6FLAGS.indexOf('frg') >= 0;
  const F_CTR = V6FLAGS.indexOf('ctr') >= 0;

  function ri(rnd, n) { return Math.floor(rnd() * n); }
  function cmpScore(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d !== 0) return d;
    }
    return 0;
  }
  function worstSlot(p) { return p.hole[0].rank <= p.hole[1].rank ? 0 : 1; }
  function bestSlot(p) { return 1 - worstSlot(p); }
  function usedCount(p) { return Object.keys(p.skillsUsed).length; }
  function randOpp(e, id, rnd) {
    const opps = e.activePlayers().filter(x => x.id !== id);
    return opps.length ? opps[ri(rnd, opps.length)] : null;
  }
  /* 目标合法性: 被「以身挡牌」反锁后不能再指向他 (引擎提交层也会拒绝, AI 先避开省得浪费街道) */
  function canTarget(e, p, t) {
    return !!t && !t.folded && t.id !== p.id && !(t.lockedAttackers && t.lockedAttackers[p.id]);
  }
  function randTarget(e, p, rnd) {
    const opps = e.activePlayers().filter(x => canTarget(e, p, x));
    return opps.length ? opps[ri(rnd, opps.length)] : null;
  }

  /* ============================================================
   * v4 技能理解层: 27 技能知识库 + 威胁评估 + 对抗式目标选择 (全员对称)
   * 知识库字段 (与引擎 SKILLS/SKILL_CLASS 对照建立, 全部按技能登记、与
   * 持有者无关):
   *   aim:    目标形态 'opp' 一名对手 / 'pair' 两名对手 / 'field' 牌面
   *           牌堆 / 'self' 只作用于自己;
   *   trace:  使用痕迹 'public' 全桌可见 / 'notice' 目标收到明确提示 /
   *           'vague' 目标只察觉恍惚 / 'silent' 无迹;
   *   vsMe:   它打到我头上的类别 'info' 侦查我 / 'manip' 操控我的牌 /
   *           'disrupt' 干扰我的行动与情报投递 / null 打不到我;
   *   reveal: 情报类技能揭示的内容 'rank' 点数 / 'suit' 花色 / 'skills'
   *           技能清单 / 'next' 下一张公共牌 / 'future' 未来公共牌;
   *   coverAll:   防御·预警型: 对全部类别的来袭都报警 (威胁评估按总量计);
   *   seals:      能封印他人技能 (防御预置的「防封印」动机由此推导);
   *   delaysInfo: 能延迟他人情报投递;
   *   offsets:    能使他人本街指向型技能目标偏移;
   *   offsetRobust: 效果落到任意合法目标都成立, 不怕偏移;
   *   deckPeek:   依赖牌堆顺序的情报 (洗牌类技能的克制对象由此推导);
   *   needsBoard: 需要已发公共牌才能用 (封印估值在翻前打折);
   *   scalesDiscard: 价值随弃牌池规模增长 (封印估值由此加权);
   *   createsCard:  造牌类 (被抓风险定价挂在此属性上, 对任何持有者生效);
   *   deflects:   被动改指: 指向持有者的 info/manip 会被弹走 (目标计分
   *               的规避折扣由此推导, 以「本手尚未触发」为条件)。
   * 防御覆盖 (认知模型, 判定以引擎为准) 见 DEF_COVER: 挡操控 = 意念对抗/
   * 暗中反制/障眼遁术/将计就计/以身挡牌; 挡侦查 = 替身娃娃; 挡干扰 =
   * 功力护罩; 预警型只报警不抵消。
   * 通用对抗常识 (全部由上表推导, 决策代码不出现角色名):
   *   - 改指被动只弹 info/manip: 用 disrupt 打其持有者安全;
   *   - 死亡凝视使指向凝视者的操控技能落空且照常消耗: 目标计分硬规避;
   *   - 对手未用防御能挡的类别, 打过去要按风险折价 (defenseCover);
   *   - 防御预置即算已使用, 封印封不掉已预置的防御: 封印威胁在场时
   *     翻前预置等于给防御上保险;
   *   - 情报延迟威胁在场时, 情报技能要趁早街拿;
   *   - 目标偏移威胁在场时, 指向型大招价值打折, 不怕偏移的技能相对升值。
   * ============================================================ */
  const SKILL_KB = {
    listen: { aim: 'opp', trace: 'silent', vsMe: 'info', reveal: 'rank' }, // 2026-12-05 用户口径: 听声暗中进行, 目标无提示 (原 trace:'notice' 是 v0.3 旧设计)
    swap: { aim: 'opp', trace: 'notice', vsMe: 'manip' },
    warning: { aim: 'self', trace: 'silent', vsMe: null, coverAll: true },
    peek: { aim: 'self', trace: 'silent', vsMe: null, reveal: 'next', deckPeek: true },
    forge: { aim: 'self', trace: 'silent', vsMe: null, createsCard: true },
    mindshield: { aim: 'self', trace: 'notice', vsMe: null },
    redraw: { aim: 'self', trace: 'silent', vsMe: null },
    shuffle: { aim: 'field', trace: 'silent', vsMe: null },
    counter: { aim: 'self', trace: 'silent', vsMe: null },
    boardswap: { aim: 'field', trace: 'public', vsMe: null, needsBoard: true },
    prophecy: { aim: 'self', trace: 'silent', vsMe: null, reveal: 'future', deckPeek: true },
    misdirect: { aim: 'self', trace: 'silent', vsMe: null },
    markeye: { aim: 'opp', trace: 'silent', vsMe: 'info', reveal: 'suit' },
    borrowknife: { aim: 'pair', trace: 'notice', vsMe: 'manip' },
    counterplay: { aim: 'self', trace: 'silent', vsMe: null },
    dreamfog: { aim: 'opp', trace: 'vague', vsMe: 'disrupt', delaysInfo: true, offsetRobust: true },
    seal: { aim: 'opp', trace: 'public', vsMe: 'disrupt', seals: true },
    decoy: { aim: 'self', trace: 'silent', vsMe: null },
    observe: { aim: 'opp', trace: 'silent', vsMe: 'info', reveal: 'skills' },
    deathstare: { aim: 'opp', trace: 'public', vsMe: 'disrupt' },
    bodyshield: { aim: 'self', trace: 'notice', vsMe: null },
    recycle: { aim: 'field', trace: 'silent', vsMe: null, scalesDiscard: true },
    eavesdrop: { aim: 'self', trace: 'silent', vsMe: null },
    luck: { aim: 'self', trace: 'silent', vsMe: null, deflects: true },
    hypnosis: { aim: 'opp', trace: 'vague', vsMe: 'disrupt', offsets: true },
    blindfold: { aim: 'opp', trace: 'notice', vsMe: 'disrupt' },
    aegis: { aim: 'self', trace: 'notice', vsMe: null },
    // v1.21 新角色: 属性口径与既有技能同框架 (类别/目标形态/揭示内容), 不开专属通道
    snipe: { aim: 'self', trace: 'silent', vsMe: null }, // 标记的是牌不是人: 对任何玩家都构不成来袭
    forceplay: { aim: 'opp', trace: 'public', vsMe: 'disrupt' },
    killerinstinct: { aim: 'self', trace: 'silent', vsMe: null },
    intuition: { aim: 'opp', trace: 'silent', vsMe: 'info', reveal: 'structure' },
    softpower: { aim: 'opp', trace: 'vague', vsMe: 'disrupt' },
    stillness: { aim: 'self', trace: 'silent', vsMe: null },
    stealseq: { aim: 'self', trace: 'silent', vsMe: null, reveal: 'sequence', deckPeek: true },
    transplant: { aim: 'field', trace: 'silent', vsMe: null, needsBoard: true }, // 换的是自己的牌与公共牌, 不指向任何玩家
    counterintel: { aim: 'self', trace: 'silent', vsMe: null },
    // v1.21 第二批: 同框架登记 (类别/目标形态/揭示内容), 不开专属通道
    pierce: { aim: 'opp', trace: 'silent', vsMe: 'info', reveal: 'full' }, // 完整牌面情报: 权益模拟按精确牌约束
    ruthless: { aim: 'opp', trace: 'public', vsMe: 'disrupt' },
    vindictive: { aim: 'self', trace: 'notice', vsMe: null },
    impersonate: { aim: 'opp', trace: 'silent', vsMe: null }, // 目标是替身, 效果落在自己身上: 不构成来袭
    bluffbet: { aim: 'self', trace: 'silent', vsMe: null }, // 只改自己下注的呈现, 不指向任何人
    flee: { aim: 'self', trace: 'notice', vsMe: null },
    trap: { aim: 'opp', trace: 'silent', vsMe: 'disrupt' }, // 设局暗中进行, 触发才公开
    turnhost: { aim: 'self', trace: 'silent', vsMe: null },
    ferrypath: { aim: 'field', trace: 'silent', vsMe: null },
    scrapflip: { aim: 'self', trace: 'silent', vsMe: null }, // 换的是自己的牌与弃牌堆, 不指向任何玩家
    peeksneak: { aim: 'self', trace: 'silent', vsMe: null, reveal: 'sequence', deckPeek: true },
    scoundrel: { aim: 'self', trace: 'silent', vsMe: null },
    fogview: { aim: 'opp', trace: 'silent', vsMe: 'disrupt' }, // 被雾者无从察觉
    swapdream: { aim: 'self', trace: 'silent', vsMe: null },
    resonance: { aim: 'self', trace: 'silent', vsMe: null, reveal: 'census' }
  };
  const DEF_COVER = {
    warning: [], mindshield: ['manip'], counter: ['manip'], misdirect: ['manip'],
    counterplay: ['manip'], bodyshield: ['manip'], decoy: ['info'], aegis: ['disrupt'],
    stillness: ['disrupt'], counterintel: ['info'], // v1.21: 以静制动挡干扰 / 反间之计挡情报 (各挡本街第一个)
    vindictive: ['manip'], flee: ['disrupt'], scoundrel: ['disrupt'], swapdream: ['info'],
    turnhost: ['manip', 'disrupt'] // v1.21 第二批: 反客为主不抵消任何技能 — 列入覆盖仅为让防御 EV 估算计入其「情报+破防」收益, 折价系数在 DEF_FACTOR2 里对攻击方取 1.0 (不挡, 攻击不打折)
  };
  function skillReady(o, k) { return !o.skillsUsed[k] && !(o.sealed && o.sealed[k]); }
  /* 通用谓词: 任一对手是否持有满足 pred 的可用主动技能 (按技能属性查,
   * 不按角色查——同一技能在任何持有者身上含义相同) */
  function anyOppSkill(e, p, pred) {
    for (const o of e.activePlayers()) {
      if (o.id === p.id) continue;
      for (const k of E.ROLES[o.role].skills) {
        if (E.SKILLS[k].kind !== 'active' || !skillReady(o, k)) continue;
        if (pred(k)) return true;
      }
    }
    return false;
  }
  /* 对手是否带「改指被动」且本手尚未触发 (指向他的 info/manip 可能被弹走) */
  function hasDeflect(o) {
    return !o.luckFired && E.ROLES[o.role].skills.some(k => SKILL_KB[k] && SKILL_KB[k].deflects);
  }

  /* ---------- v6 共用: 某技能在某街被其持有者打出的基准概率 ----------
   * 只用于期望计算 (防御 EV / 催眠二阶加权), 由技能类别与街道推导,
   * 全员同一张表; 需公共牌的技能在翻前恒为 0 (引擎无牌可用)。
   * 数值口径来自 v4 各 plan 函数的 roll 概率量级 (情报早街高频、操控
   * 与干扰晚街冲刺、牌堆类随公共牌增多升值)。 */
  const USE_PROB = {
    info: [0.78, 0.55, 0.62], manip: [0.45, 0.70, 0.85],
    disrupt: [0.55, 0.70, 0.85], deck: [0.35, 0.60, 0.80], self: [0.40, 0.55, 0.70]
  };
  function useProb(k, street) {
    const kb = SKILL_KB[k] || {};
    if (kb.needsBoard && street < 1) return 0;
    const row = USE_PROB[E.SKILL_CLASS[k]] || [0.5, 0.6, 0.7];
    return row[Math.max(0, Math.min(2, street))];
  }

  /* ---------- 全桌威胁评估: 每名对手还剩什么能打我, 按类别汇总 ---------- */
  function tableThreat(e, p) {
    const per = new Map();
    let M = 0, I = 0, D = 0, F = 0;
    for (const o of e.activePlayers()) {
      if (o.id === p.id) continue;
      const t = { manip: 0, info: 0, disrupt: 0, field: 0, total: 0, ready: [] };
      for (const k of E.ROLES[o.role].skills) {
        const def = E.SKILLS[k];
        if (def.kind !== 'active' || !skillReady(o, k)) continue;
        t.ready.push(k);
        const kb = SKILL_KB[k];
        if (!kb) continue;
        if (kb.vsMe === 'manip') t.manip += def.power;
        else if (kb.vsMe === 'info') t.info += def.power;
        else if (kb.vsMe === 'disrupt') t.disrupt += def.power;
        else if (kb.aim === 'field') { t.field += def.power; F += def.power * 0.4; }
      }
      t.total = t.manip + t.info + t.disrupt;
      per.set(o.id, t);
      M += t.manip; I += t.info; D += t.disrupt;
    }
    return { manip: M, info: I, disrupt: D, field: F, per: per };
  }

  /* ---------- 对手未用防御能挡哪类来袭 (预置与否不可见, 按风险折价) ---------- */
  function defenseCover(o) {
    const def = E.ROLES[o.role].skills.find(s => E.SKILLS[s].kind === 'defense');
    if (!def || o.skillsUsed[def]) return [];
    return DEF_COVER[def] || [];
  }
  function defenseKindOf(o) {
    return E.ROLES[o.role].skills.find(s => E.SKILLS[s].kind === 'defense') || null;
  }
  /* v6·ctr: 来袭类别 cls 打向 o 时的目标计分折价系数。关闭时与 v4 完全
   * 一致 (覆盖到该类一律 ×0.35); 开启时按防御种类的实际后果二阶区分
   * (系数已含「对方是否已预置不可见」的预置概率折算):
   *   硬挡类 (意念对抗/暗中反制/以身挡牌): 预置了就是整单归零 → 0.28~0.30;
   *   障眼遁术: 操控被转去牌堆, 我拿到随机牌而非目标牌, 仍有部分收益 → 0.55;
   *   将计就计: 换牌照常发生, 对方在「留/退」中逆向选择, 我的期望收益
   *     被逆向选择吃掉一半多 → 0.45;
   *   替身娃娃 (挡侦查): 拿到的是假情报, 照假情报行动比没情报更糟 → 0.22;
   *   功力护罩 (挡干扰): 整街全挡 → 0.30。 */
  const DEF_FACTOR2 = {
    manip: { mindshield: 0.30, counter: 0.30, bodyshield: 0.28, misdirect: 0.55, counterplay: 0.45, vindictive: 0.30, turnhost: 1.0 },
    info: { decoy: 0.22, counterintel: 0.30, swapdream: 0.45 }, // v1.21 反间之计: 情报被截成空白 (无假情报误导, 比娃娃略轻); 真假如梦: 数据全真只是左右互换, 误导性介于娃娃与反间之间
    disrupt: { aegis: 0.30, stillness: 0.30, flee: 0.30, scoundrel: 0.30, turnhost: 1.0 } // v1.21 以静制动: 只挡本街第一个干扰, 与护罩同量级折价; 反客为主不抵消 — 攻击方不打折 (系数 1.0)
  };
  function defenseFactorFor(o, cls) {
    const dk = defenseKindOf(o);
    if (!dk || o.skillsUsed[dk]) return 1;
    if ((DEF_COVER[dk] || []).indexOf(cls) < 0) return 1;
    if (!F_CTR) return 0.35;
    const m = DEF_FACTOR2[cls] || {};
    return m[dk] != null ? m[dk] : 0.35;
  }

  /* ---------- 对抗式目标选择 ----------
   * cls: 本次技能的来袭类别 (info/manip/disrupt), 用于规避对口防御与改指;
   * base: 价值基准 'chips' 筹码 / 'invested' 本手投入 / 'threat' 对方剩余威胁。
   * 硬规避: 操控技能绝不指向本街凝视我的人 (必落空); 软折价全部由技能
   * 属性推导: 对口防御未用 (defenseCover 含本类别)、改指被动未触发。 */
  function pickTarget(e, p, rnd, opts) {
    opts = opts || {};
    const th = opts.base === 'threat' ? tableThreat(e, p) : null;
    const omS = F_TGT ? omStore(e, p.id) : null;
    let best = null;
    for (const o of e.activePlayers()) {
      if (!canTarget(e, p, o)) continue;
      if (opts.cls === 'manip' && p.staredBy && p.staredBy[o.id]) continue;
      let score;
      if (opts.base === 'invested') score = o.totalInvested * 2 + o.chips * 0.3;
      else if (opts.base === 'threat') score = (th.per.get(o.id) ? th.per.get(o.id).total : 0) * 100 + o.chips * 0.2;
      else score = o.chips;
      if (F_TGT && opts.base !== 'threat') {
        /* v6·tgt: 期望变现因子——同样的情报/操控, 落在「后续会把更多钱
         * 投进来、更常打到摊牌」的对手身上价值更高 (画像是公开信息建模,
         * 不是状态直读; 因子以人群先验 0.30 为锚, 画像为先验时因子=1)。 */
        const pr = omProfile(omS, o.id);
        if (opts.base === 'invested') score *= 0.55 + 0.65 * (pr.wtsd / 0.30);
        else score *= 0.50 + 0.60 * (pr.vpip / 0.30);
      }
      if (opts.cls) score *= defenseFactorFor(o, opts.cls);
      if ((opts.cls === 'info' || opts.cls === 'manip') && hasDeflect(o)) score *= 0.55;
      score *= 0.85 + rnd() * 0.3;
      if (!best || score > best.score) best = { t: o, score: score };
    }
    return best ? best.t : null;
  }

  /* ================= 快速 7 张评估器 =================
   * 牌编码 code = (rank-2)*4 + suitIdx (suitIdx: s=0,h=1,d=2,c=3)。
   * 返回打包分数 (类别*15^5 + 踢脚 base15), 与引擎 evaluate7 的数组排序严格等价
   * (开发期 60000 组随机对拍零不一致)。 */
  const SUIT_IDX = { s: 0, h: 1, d: 2, c: 3 };
  function codeOf(c) { return (c.rank - 2) * 4 + SUIT_IDX[c.suit]; }
  function parseCardId(id) {
    if (!id) return null;
    const rank = parseInt(id, 10);
    const suit = SUIT_IDX[id.charAt(id.length - 1)];
    if (!rank || suit == null) return null;
    return (rank - 2) * 4 + suit;
  }
  const _rc = new Int8Array(13), _sc = new Int8Array(4), _sm = new Int32Array(4);
  function packScore(cat, t) {
    let s = cat;
    for (let i = 0; i < 5; i++) s = s * 15 + (t[i] || 0);
    return s;
  }
  function straightHigh(m) {
    for (let top = 14; top >= 6; top--) {
      const w = 0x1F << (top - 4);
      if ((m & w) === w) return top;
    }
    if ((m & (1 << 14)) && (m & (1 << 5)) && (m & (1 << 4)) && (m & (1 << 3)) && (m & (1 << 2))) return 5;
    return 0;
  }
  function evalFast7(c) {
    _rc.fill(0); _sc.fill(0); _sm.fill(0);
    let mask = 0;
    for (let i = 0; i < 7; i++) {
      const code = c[i], r = code >> 2, s = code & 3;
      _rc[r]++; _sc[s]++;
      const bit = 1 << (r + 2);
      _sm[s] |= bit; mask |= bit;
    }
    let fs = -1;
    for (let s = 0; s < 4; s++) if (_sc[s] >= 5) { fs = s; break; }
    if (fs >= 0) {
      const sh = straightHigh(_sm[fs]);
      if (sh) return packScore(8, [sh]);
    }
    let quad = -1;
    const trips = [], pairs = [];
    for (let r = 12; r >= 0; r--) {
      if (_rc[r] === 4) quad = r + 2;
      else if (_rc[r] === 3) trips.push(r + 2);
      else if (_rc[r] === 2) pairs.push(r + 2);
    }
    function topRanks(excl, n) {
      const out = [];
      for (let r = 12; r >= 0 && out.length < n; r--) {
        const v = r + 2;
        if (excl.indexOf(v) >= 0) continue;
        for (let k = 0; k < _rc[r] && out.length < n; k++) out.push(v);
      }
      return out;
    }
    if (quad >= 0) { const k = topRanks([quad], 1); return packScore(7, [quad, k[0]]); }
    if (trips.length && (trips.length > 1 || pairs.length)) {
      return packScore(6, [trips[0], trips.length > 1 ? trips[1] : pairs[0]]);
    }
    if (fs >= 0) {
      const ranks = [];
      for (let r = 12; r >= 0; r--) if (_sm[fs] & (1 << (r + 2))) ranks.push(r + 2);
      return packScore(5, ranks.slice(0, 5));
    }
    const sh2 = straightHigh(mask);
    if (sh2) return packScore(4, [sh2]);
    if (trips.length) { const ks = topRanks([trips[0]], 2); return packScore(3, [trips[0], ks[0], ks[1]]); }
    if (pairs.length >= 2) { const k = topRanks([pairs[0], pairs[1]], 1); return packScore(2, [pairs[0], pairs[1], k[0]]); }
    if (pairs.length === 1) { const ks = topRanks([pairs[0]], 3); return packScore(1, [pairs[0], ks[0], ks[1], ks[2]]); }
    return packScore(0, topRanks([], 5));
  }

  /* ================= 翻前权益表 =================
   * Monte Carlo 预生成: 169 类起手牌 × 对手数 1..8 (每格 5000 次模拟)。
   * 索引: ((hi*13 + lo)*2 + suited)*8 + (oppCount-1); hi/lo = 点数 2..14, hi>=lo。 */
  var PREFLOP_EQ = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.502,0.309,0.22,0.177,0.154,0.142,0.136,0.125,0.502,0.309,0.22,0.177,0.154,0.142,0.136,0.125,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.323,0.19,0.141,0.114,0.089,0.072,0.06,0.063,0.37,0.239,0.188,0.151,0.124,0.122,0.107,0.102,0.535,0.339,0.244,0.191,0.173,0.149,0.14,0.125,0.535,0.339,0.244,0.191,0.173,0.149,0.14,0.125,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.335,0.2,0.149,0.113,0.101,0.08,0.072,0.069,0.361,0.254,0.178,0.16,0.139,0.118,0.11,0.098,0.358,0.227,0.166,0.128,0.108,0.091,0.076,0.083,0.383,0.264,0.213,0.16,0.156,0.136,0.135,0.113,0.567,0.365,0.265,0.203,0.176,0.142,0.138,0.126,0.567,0.365,0.265,0.203,0.176,0.142,0.138,0.126,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.338,0.211,0.161,0.122,0.103,0.084,0.078,0.064,0.379,0.244,0.194,0.156,0.132,0.123,0.104,0.112,0.364,0.232,0.172,0.133,0.112,0.092,0.091,0.08,0.396,0.269,0.213,0.18,0.164,0.142,0.128,0.124,0.39,0.261,0.185,0.153,0.133,0.112,0.095,0.088,0.414,0.283,0.222,0.182,0.156,0.155,0.134,0.117,0.606,0.399,0.29,0.215,0.184,0.157,0.153,0.138,0.606,0.399,0.29,0.215,0.184,0.157,0.153,0.138,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.34,0.204,0.145,0.107,0.095,0.081,0.07,0.061,0.376,0.247,0.189,0.157,0.14,0.119,0.099,0.092,0.365,0.23,0.17,0.136,0.111,0.1,0.085,0.075,0.391,0.267,0.204,0.177,0.145,0.131,0.109,0.108,0.375,0.251,0.179,0.144,0.113,0.1,0.091,0.085,0.408,0.276,0.23,0.198,0.166,0.151,0.122,0.121,0.398,0.257,0.201,0.161,0.129,0.117,0.099,0.094,0.426,0.305,0.24,0.202,0.167,0.156,0.14,0.128,0.632,0.428,0.321,0.248,0.206,0.181,0.15,0.145,0.632,0.428,0.321,0.248,0.206,0.181,0.15,0.145,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.347,0.208,0.143,0.107,0.087,0.072,0.063,0.053,0.374,0.252,0.189,0.143,0.13,0.103,0.103,0.098,0.362,0.221,0.168,0.124,0.1,0.085,0.074,0.063,0.403,0.254,0.189,0.161,0.144,0.12,0.108,0.103,0.39,0.24,0.175,0.138,0.116,0.091,0.082,0.077,0.422,0.288,0.218,0.188,0.168,0.141,0.12,0.112,0.399,0.261,0.202,0.157,0.126,0.111,0.09,0.082,0.439,0.297,0.225,0.198,0.17,0.156,0.134,0.114,0.429,0.299,0.212,0.175,0.141,0.118,0.104,0.096,0.445,0.314,0.255,0.205,0.189,0.168,0.142,0.138,0.664,0.468,0.348,0.257,0.217,0.191,0.167,0.153,0.664,0.468,0.348,0.257,0.217,0.191,0.167,0.153,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.372,0.218,0.15,0.115,0.093,0.075,0.062,0.055,0.411,0.257,0.191,0.151,0.142,0.125,0.1,0.096,0.372,0.216,0.163,0.123,0.092,0.075,0.064,0.055,0.406,0.258,0.196,0.159,0.132,0.119,0.1,0.096,0.385,0.242,0.178,0.128,0.102,0.091,0.071,0.071,0.427,0.278,0.207,0.171,0.142,0.122,0.118,0.103,0.405,0.261,0.189,0.152,0.117,0.107,0.095,0.075,0.46,0.293,0.236,0.194,0.162,0.144,0.126,0.12,0.425,0.291,0.217,0.166,0.135,0.113,0.1,0.091,0.474,0.32,0.25,0.202,0.178,0.154,0.146,0.137,0.455,0.298,0.231,0.19,0.152,0.135,0.123,0.095,0.49,0.339,0.27,0.213,0.203,0.165,0.154,0.138,0.698,0.483,0.375,0.306,0.24,0.199,0.17,0.168,0.698,0.483,0.375,0.306,0.24,0.199,0.17,0.168,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.396,0.23,0.158,0.127,0.094,0.087,0.068,0.053,0.421,0.27,0.205,0.167,0.144,0.125,0.111,0.106,0.399,0.231,0.171,0.133,0.102,0.08,0.066,0.06,0.439,0.28,0.215,0.17,0.139,0.13,0.118,0.101,0.407,0.25,0.172,0.131,0.111,0.082,0.075,0.065,0.434,0.269,0.205,0.169,0.151,0.138,0.117,0.103,0.433,0.262,0.191,0.147,0.117,0.097,0.085,0.074,0.443,0.301,0.232,0.188,0.155,0.137,0.125,0.112,0.443,0.281,0.21,0.173,0.136,0.115,0.098,0.089,0.483,0.319,0.246,0.196,0.178,0.147,0.134,0.125,0.468,0.308,0.23,0.176,0.148,0.135,0.108,0.1,0.497,0.335,0.262,0.222,0.186,0.178,0.149,0.131,0.488,0.335,0.251,0.184,0.161,0.146,0.124,0.106,0.521,0.367,0.287,0.228,0.2,0.173,0.156,0.15,0.722,0.543,0.406,0.33,0.27,0.221,0.192,0.183,0.722,0.543,0.406,0.33,0.27,0.221,0.192,0.183,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.419,0.25,0.171,0.128,0.1,0.086,0.067,0.065,0.444,0.278,0.218,0.176,0.153,0.126,0.118,0.104,0.428,0.252,0.18,0.146,0.102,0.096,0.077,0.067,0.471,0.287,0.223,0.179,0.151,0.135,0.124,0.114,0.436,0.27,0.193,0.134,0.11,0.091,0.084,0.067,0.465,0.313,0.221,0.189,0.159,0.134,0.112,0.114,0.432,0.275,0.195,0.145,0.123,0.101,0.09,0.076,0.467,0.309,0.229,0.192,0.161,0.136,0.128,0.108,0.468,0.295,0.201,0.164,0.136,0.113,0.095,0.086,0.482,0.336,0.25,0.194,0.176,0.154,0.134,0.123,0.485,0.31,0.226,0.18,0.152,0.128,0.109,0.092,0.503,0.344,0.268,0.215,0.19,0.17,0.143,0.139,0.501,0.333,0.246,0.211,0.169,0.144,0.122,0.111,0.518,0.361,0.29,0.247,0.216,0.173,0.153,0.144,0.519,0.373,0.276,0.221,0.186,0.163,0.145,0.122,0.531,0.385,0.308,0.256,0.218,0.207,0.177,0.163,0.745,0.583,0.45,0.358,0.301,0.248,0.214,0.186,0.745,0.583,0.45,0.358,0.301,0.248,0.214,0.186,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.456,0.264,0.184,0.14,0.119,0.094,0.081,0.065,0.467,0.307,0.225,0.184,0.161,0.134,0.125,0.104,0.453,0.279,0.194,0.143,0.12,0.099,0.083,0.073,0.492,0.318,0.232,0.185,0.162,0.145,0.127,0.108,0.469,0.279,0.209,0.152,0.131,0.105,0.086,0.079,0.503,0.328,0.233,0.194,0.163,0.152,0.133,0.114,0.467,0.299,0.206,0.156,0.128,0.109,0.088,0.082,0.498,0.335,0.244,0.205,0.165,0.154,0.13,0.12,0.479,0.283,0.219,0.157,0.137,0.11,0.098,0.082,0.496,0.333,0.242,0.205,0.174,0.148,0.138,0.114,0.512,0.318,0.236,0.188,0.153,0.126,0.104,0.086,0.528,0.36,0.278,0.223,0.183,0.166,0.145,0.138,0.518,0.339,0.254,0.199,0.167,0.141,0.128,0.098,0.529,0.375,0.299,0.235,0.208,0.19,0.16,0.146,0.536,0.36,0.278,0.219,0.192,0.159,0.137,0.115,0.556,0.403,0.319,0.278,0.22,0.188,0.18,0.162,0.557,0.386,0.32,0.251,0.204,0.188,0.172,0.142,0.574,0.422,0.342,0.272,0.239,0.213,0.197,0.183,0.783,0.616,0.493,0.408,0.346,0.288,0.247,0.228,0.783,0.616,0.493,0.408,0.346,0.288,0.247,0.228,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.48,0.281,0.2,0.147,0.117,0.104,0.088,0.072,0.497,0.317,0.231,0.211,0.168,0.145,0.133,0.112,0.479,0.296,0.213,0.164,0.13,0.109,0.091,0.08,0.505,0.329,0.262,0.206,0.167,0.145,0.134,0.124,0.493,0.311,0.214,0.157,0.13,0.116,0.094,0.086,0.507,0.34,0.251,0.2,0.178,0.15,0.13,0.126,0.5,0.316,0.227,0.17,0.142,0.112,0.098,0.083,0.529,0.34,0.268,0.216,0.174,0.156,0.138,0.123,0.506,0.319,0.236,0.179,0.149,0.116,0.094,0.083,0.543,0.368,0.274,0.217,0.185,0.149,0.139,0.135,0.523,0.32,0.242,0.188,0.146,0.13,0.103,0.093,0.542,0.373,0.279,0.225,0.186,0.166,0.142,0.144,0.533,0.34,0.258,0.206,0.184,0.141,0.126,0.1,0.567,0.403,0.283,0.24,0.21,0.19,0.17,0.142,0.552,0.377,0.271,0.22,0.189,0.162,0.15,0.117,0.579,0.413,0.322,0.261,0.23,0.193,0.181,0.158,0.572,0.402,0.305,0.254,0.211,0.18,0.164,0.142,0.596,0.428,0.341,0.296,0.252,0.226,0.19,0.181,0.594,0.401,0.326,0.277,0.227,0.197,0.172,0.158,0.605,0.436,0.363,0.302,0.264,0.223,0.212,0.201,0.8,0.649,0.536,0.444,0.376,0.323,0.289,0.239,0.8,0.649,0.536,0.444,0.376,0.323,0.289,0.239,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.509,0.307,0.206,0.173,0.148,0.125,0.1,0.081,0.525,0.355,0.261,0.217,0.183,0.154,0.131,0.127,0.512,0.329,0.227,0.18,0.137,0.114,0.104,0.092,0.54,0.359,0.247,0.222,0.175,0.171,0.146,0.13,0.515,0.334,0.236,0.189,0.156,0.118,0.102,0.099,0.544,0.363,0.275,0.216,0.196,0.165,0.155,0.13,0.53,0.337,0.248,0.188,0.147,0.121,0.114,0.096,0.569,0.379,0.287,0.226,0.195,0.17,0.143,0.136,0.553,0.33,0.262,0.195,0.157,0.139,0.113,0.096,0.565,0.373,0.282,0.232,0.2,0.169,0.154,0.138,0.556,0.366,0.266,0.197,0.173,0.137,0.125,0.101,0.578,0.377,0.296,0.243,0.207,0.183,0.157,0.135,0.559,0.372,0.28,0.214,0.165,0.156,0.121,0.104,0.58,0.392,0.304,0.248,0.219,0.189,0.163,0.155,0.568,0.402,0.289,0.222,0.207,0.164,0.144,0.113,0.607,0.422,0.334,0.27,0.233,0.199,0.181,0.162,0.607,0.422,0.323,0.259,0.22,0.186,0.159,0.142,0.618,0.443,0.37,0.304,0.259,0.227,0.212,0.18,0.599,0.425,0.338,0.277,0.229,0.208,0.185,0.156,0.612,0.458,0.375,0.313,0.271,0.23,0.208,0.199,0.612,0.451,0.356,0.274,0.264,0.22,0.197,0.175,0.631,0.475,0.381,0.311,0.274,0.256,0.222,0.202,0.825,0.692,0.578,0.493,0.429,0.381,0.322,0.291,0.825,0.692,0.578,0.493,0.429,0.381,0.322,0.291,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0.543,0.35,0.258,0.196,0.168,0.142,0.113,0.099,0.57,0.38,0.3,0.25,0.211,0.182,0.154,0.146,0.56,0.356,0.262,0.202,0.172,0.148,0.12,0.111,0.577,0.404,0.302,0.253,0.208,0.184,0.17,0.155,0.566,0.38,0.272,0.215,0.182,0.15,0.126,0.113,0.596,0.403,0.303,0.265,0.216,0.188,0.17,0.15,0.568,0.378,0.273,0.215,0.179,0.154,0.125,0.113,0.581,0.409,0.318,0.266,0.228,0.189,0.177,0.159,0.59,0.378,0.275,0.218,0.173,0.149,0.126,0.11,0.61,0.406,0.312,0.245,0.225,0.191,0.171,0.151,0.587,0.397,0.287,0.227,0.186,0.15,0.131,0.114,0.598,0.44,0.32,0.266,0.222,0.195,0.181,0.16,0.602,0.406,0.296,0.234,0.185,0.164,0.141,0.122,0.612,0.437,0.347,0.275,0.229,0.204,0.172,0.153,0.627,0.412,0.3,0.241,0.209,0.175,0.146,0.132,0.634,0.448,0.346,0.266,0.236,0.207,0.191,0.169,0.637,0.441,0.336,0.279,0.234,0.199,0.164,0.155,0.642,0.47,0.366,0.316,0.261,0.23,0.207,0.189,0.647,0.462,0.331,0.285,0.236,0.217,0.186,0.15,0.652,0.486,0.386,0.319,0.271,0.241,0.222,0.204,0.648,0.461,0.382,0.299,0.253,0.231,0.199,0.178,0.643,0.488,0.395,0.327,0.289,0.255,0.23,0.217,0.658,0.478,0.389,0.32,0.285,0.238,0.22,0.193,0.661,0.507,0.413,0.36,0.315,0.284,0.251,0.222,0.863,0.737,0.633,0.559,0.49,0.443,0.398,0.347,0.863,0.737,0.633,0.559,0.49,0.443,0.398,0.347];

  /* ================= 情报收集 (技能信息并入权益计算) ================= */
  /* v1.21 雾里看花: 决策者眼中的公共牌 — 被雾者本人按假面读牌 (与真人玩家
   * 看 getView 的口径一致); 其他人读真实牌面。这是雾里看花对 AI 生效的唯一通道,
   * 权益模拟 (equityMC/equityPro) 统一经此函数取公共牌编码。 */
  function seenBoardCodes(e, p) {
    // 猎杀修复 (通宵第九轮 R9d4): viewFog 改为按公共牌 uid 分键的假面表 (同街多雾并存), 此处按牌取假面
    return e.board.map(c => (p.viewFog && p.viewFog[c.uid] && p.viewFog[c.uid].street === e.street)
      ? codeOf({ rank: p.viewFog[c.uid].rank, suit: p.viewFog[c.uid].suit }) : codeOf(c));
  }
  function collectKnown(e, p) {
    const fixed = {};   // boardIdx -> code: 已知的未来公共牌 (透视=下一张, 预言=转牌/河牌位)
    const oppFix = {};  // playerId -> {rank} | {suit}: 听声/记号得到的对手底牌约束
    const dead = new Set(); // 已知不在牌堆里的牌 (耳听八方听到的弃牌、knownExtra 已知牌)
    for (const it of (p.intel || [])) {
      if (it.stale) continue;
      if (it.kind === 'peek') {
        const cd = parseCardId(it.cardId);
        if (cd != null) fixed[e.board.length] = cd;
      } else if (it.kind === 'prophecy') {
        const cd = parseCardId(it.cardId);
        const idx = it.pos === 'river' ? 4 : 3;
        if (cd != null && idx >= e.board.length && fixed[idx] == null) fixed[idx] = cd;
      } else if (it.kind === 'stealseq') {
        // v1.21 窃取牌序: 牌堆顶三张按「记录时公共牌数 + 偏移」落位 (与透视/预言同口径)
        (it.cards || []).forEach((cid, i) => {
          const cd = parseCardId(cid);
          const idx = (it.boardLen || 0) + i;
          if (cd != null && idx >= e.board.length && idx <= 4 && fixed[idx] == null) fixed[idx] = cd;
        });
      } else if (it.kind === 'peeksneak') {
        // v1.21 小偷小摸: 顶两张落位口径同窃取牌序 (cards 为 {cardId} 对象数组)
        (it.cards || []).forEach((cobj, i) => {
          const cd = parseCardId(cobj && cobj.cardId);
          const idx = (it.boardLen || 0) + i;
          if (cd != null && idx >= e.board.length && idx <= 4 && fixed[idx] == null) fixed[idx] = cd;
        });
      } else if (it.kind === 'pierce') {
        // v1.21 一眼穿心: 对手一张底牌的完整牌面 — 精确牌约束 (该牌同时计入 dead, 不在牌堆里)
        const cd = parseCardId(it.card);
        if (cd != null) { oppFix[it.targetId] = { exact: cd }; dead.add(cd); }
      } else if (it.kind === 'listen') {
        oppFix[it.targetId] = { rank: it.rank };
      } else if (it.kind === 'markeye') {
        oppFix[it.targetId] = { suit: it.suit };
      } else if (it.kind === 'intuition') {
        // v1.21 直觉感应: 对手底牌的结构约束 (成对/同花/含A), 权益模拟按约束抽样
        oppFix[it.targetId] = { structure: { pair: !!it.pair, suited: !!it.suited, ace: !!it.ace } };
      } else if (it.kind === 'eavesdrop') {
        const cd = parseCardId(it.cardId);
        if (cd != null) dead.add(cd);
      }
    }
    for (const kx of (p.knownExtra || [])) {
      const cd = parseCardId(kx.cardId);
      if (cd != null) dead.add(cd);
    }
    return { fixed: fixed, oppFix: oppFix, dead: dead };
  }

  /* ================= Monte Carlo 权益 =================
   * 对当前所有未弃牌对手的随机底牌算期望胜率 (平局按人数分池)。
   * 翻前且无任何情报时走查表; 其余情况模拟。被发功蒙眼的自家底牌按未知牌抽样。 */
  function equityMC(e, p, rnd, iters) {
    const opps = e.activePlayers().filter(x => x.id !== p.id);
    if (!opps.length) return 1;
    const known = collectKnown(e, p);
    const hasIntel = Object.keys(known.fixed).length > 0 || Object.keys(known.oppFix).length > 0;
    if (!e.board.length && !hasIntel) {
      const r1 = p.hole[0].rank, r2 = p.hole[1].rank;
      const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
      const suited = p.hole[0].suit === p.hole[1].suit ? 1 : 0;
      const n = Math.min(8, Math.max(1, opps.length));
      return PREFLOP_EQ[((hi * 13 + lo) * 2 + suited) * 8 + (n - 1)];
    }
    iters = iters || (e.street >= 3 ? 220 : 150);
    const masked = p.maskedSlots || {};
    const myCodes = p.hole.map(codeOf);
    const boardCodes = seenBoardCodes(e, p); // v1.21: 被雾里看花蒙蔽时按假面读公共牌
    const excluded = new Set();
    myCodes.forEach((c, i) => { if (!masked[i]) excluded.add(c); });
    boardCodes.forEach(c => excluded.add(c));
    Object.keys(known.fixed).forEach(k => excluded.add(known.fixed[k]));
    known.dead.forEach(c => excluded.add(c));
    const deck = [];
    for (let c = 0; c < 52; c++) if (!excluded.has(c)) deck.push(c);
    let sum = 0;
    const my7 = new Array(7), op7 = new Array(7);
    for (let it = 0; it < iters; it++) {
      const pool = deck.slice();
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
      }
      let ptr = 0;
      const draw = () => pool[ptr++];
      const drawWhere = pred => {
        for (let i = ptr; i < pool.length; i++) {
          if (pred(pool[i])) { const v = pool[i]; pool[i] = pool[ptr]; pool[ptr] = v; ptr++; return v; }
        }
        return draw();
      };
      const h1 = masked[0] ? draw() : myCodes[0];
      const h2 = masked[1] ? draw() : myCodes[1];
      const bf = boardCodes.slice();
      for (let idx = boardCodes.length; idx < 5; idx++) {
        bf.push(known.fixed[idx] != null ? known.fixed[idx] : draw());
      }
      my7[0] = h1; my7[1] = h2;
      for (let b = 0; b < 5; b++) my7[2 + b] = bf[b];
      const myScore = evalFast7(my7);
      let beaten = false, tied = 0;
      for (const o of opps) {
        let c1, c2;
        const fx = known.oppFix[o.id];
        if (fx && fx.structure) {
          // v1.21 结构约束: 有界拒绝采样 (抽到的两张须同时满足成对/同花/含A 三项), 超限则用最后一组
          const st = fx.structure;
          const match = (a, b) => ((a >> 2) === (b >> 2)) === st.pair && ((a & 3) === (b & 3)) === st.suited &&
            (((a >> 2) + 2 === 14) || ((b >> 2) + 2 === 14)) === st.ace;
          let tries = 0;
          do { c1 = draw(); c2 = draw(); tries++; } while (tries < 8 && !match(c1, c2));
        }
        else if (fx && fx.exact != null) { c1 = fx.exact; c2 = draw(); } // 一眼穿心: 一张底牌已确知, 另一张照常抽 (精确牌已在 excluded/dead 中, 不会重复)
        else if (fx && fx.rank != null) { c1 = drawWhere(c => (c >> 2) + 2 === fx.rank); c2 = draw(); }
        else if (fx && fx.suit) { const si = SUIT_IDX[fx.suit]; c1 = drawWhere(c => (c & 3) === si); c2 = draw(); }
        else { c1 = draw(); c2 = draw(); }
        op7[0] = c1; op7[1] = c2;
        for (let b = 0; b < 5; b++) op7[2 + b] = bf[b];
        const s = evalFast7(op7);
        if (s > myScore) { beaten = true; break; }
        if (s === myScore) tied++;
      }
      if (!beaten) sum += 1 / (1 + tied);
    }
    return sum / iters;
  }

  /* 同一手同一状态的权益缓存: 避免同街多次行动重复模拟导致决策抖动 */
  let _eqCache = { e: null, hand: -1, map: null };
  function equity(e, p, rnd, iters) {
    if (_eqCache.e !== e || _eqCache.hand !== e.handIndex) {
      _eqCache = { e: e, hand: e.handIndex, map: new Map() };
    }
    const key = p.id + '|' + e.street + '|' +
      p.hole.map(c => c.uid + ':' + c.rank + c.suit).join(',') + '|' +
      e.board.map(c => c.uid).join(',') + '|' +
      e.activePlayers().map(x => x.id).join(',') + '|' +
      (p.intel || []).filter(i => !i.stale).map(i => i.kind + (i.cardId || '') + (i.targetId || '') + (i.rank || '') + (i.suit || '') +
        (i.cards ? i.cards.map(c => (c && c.cardId) || c).join('') : '') + (i.pair != null ? 'P' + (i.pair ? 1 : 0) + (i.suited ? 1 : 0) + (i.ace ? 1 : 0) : '')).join(',') + '|' +
      Object.keys(p.maskedSlots || {}).join(',');
    if (_eqCache.map.has(key)) return _eqCache.map.get(key);
    const v = equityMC(e, p, rnd, iters);
    _eqCache.map.set(key, v);
    return v;
  }

  /* ---------- 牌力估计 0..1 (兼容旧接口: 返回当前权益) ---------- */
  function estimateStrength(e, p) {
    if (!p || !p.hole || p.hole.length < 2) return 0;
    return equity(e, p, Math.random, 80);
  }

  /* ---------- 听牌检测 (半诈唬用) ---------- */
  function drawInfo(e, p) {
    const none = { flushDraw: false, straightDraw: false };
    if (e.board.length < 3 || e.board.length >= 5) return none;
    const cards = [...p.hole, ...e.board];
    const suitCount = {}, suitHole = {};
    for (const c of cards) suitCount[c.suit] = (suitCount[c.suit] || 0) + 1;
    p.hole.forEach(c => { suitHole[c.suit] = true; });
    let fd = false;
    for (const s in suitCount) if (suitCount[s] === 4 && suitHole[s]) fd = true;
    const mask = cards.reduce((m, c) => m | (1 << c.rank), 0);
    let sd = false;
    if (!straightHigh(mask)) {
      for (let r = 2; r <= 14; r++) {
        if (mask & (1 << r)) continue;
        if (straightHigh(mask | (1 << r))) { sd = true; break; }
      }
    }
    return { flushDraw: fd, straightDraw: sd };
  }

  /* ---------- 位置: 行动顺序靠后程度 0..1 (小盲≈0, 庄家=1) ---------- */
  function lateness(e, p) {
    const order = e.seatedOrder().filter(x => x.hole && x.hole.length === 2);
    const n = order.length;
    if (n <= 1) return 1;
    const idx = order.findIndex(x => x.id === p.id);
    if (idx < 0) return 0.5;
    const seq = (idx - 1 + n) % n;
    return seq / (n - 1);
  }

  /* ---------- 防御预置策略 (v4: 威胁驱动, 全员同一公式) ----------
   * 防御每手只能用一次 (预置即算使用), 旧版是与场面无关的固定概率。本版:
   * 先用知识库算「与我的防御对口的威胁还剩多少」(挡操控的看 manip 余量、
   * 挡侦查的看 info 余量、挡干扰的看 disrupt 余量、预警看全部), 再叠加
   * 街道 (越晚越不能浪费)、底池规模与防封印动机 (早预置=封不掉) 决定。 */
  /* ---------- v6·def: 防御预置 EV 化 ----------
   * 防御每手只能预置一次、只覆盖预置的那一街, 故决策 = 在哪一街预置的
   * 期望拦截收益最大。EV(街) = Σ_对手 Σ_对口技能 [本街打出概率 × 指向
   * 我的概率 × 命中损失], 全部由精确已知状态 (对手技能余量/筹码/投入)
   * 与共用基准表 (useProb) 算出; 下一街的 EV 额外乘「该技能活过本街
   * 不被用掉」的存活率。本街 EV >= 下街 EV 才预置 (最后一街下街 EV=0,
   * 自然倾向烧掉)。预警型 (coverAll) 不拦截, 其价值是情报本身, 命中
   * 损失按情报价计 (系数 0.35); 拦截型对同街第二名以后攻击者的边际
   * 价值递减 (防御只挡第一次)。v1.18 平级规则 (防御与主动每街共用
   * 一个名额) 落地后, 比较两侧各扣「名额机会成本」(见 slotCost):
   * 预置不再是免费占位, 必须赢过被它挤掉的主动技能。封印风险: 本方 AI 群体的封印选目标
   * (sealTarget) 从不指向防御技能, 故等待期间被封的概率按 0 计入
   * (引擎层面防御可被封, 此为对当前对手群体的如实建模)。 */
  /* 防御在「当前街 + offset」的期望拦截收益 (def / def2 共用):
   * Σ_对手 Σ_对口技能 [打出概率 × 指向我的概率 × 命中损失]; offset=1
   * 时每件技能额外乘「活过本街不被用掉」的存活率。全部输入为精确已知
   * 状态 + 共用基准表 useProb, 不含任何角色分支。 */
  function defenseEVAt(e, p, defKey, offset) {
    const cover = DEF_COVER[defKey] || [];
    const coverAll = !!((SKILL_KB[defKey] || {}).coverAll);
    const potF = 0.6 + e.potTotal() / (e.potTotal() + 30 * e.bigBlind);
    const LOSS = { manip: 2.4, info: 0.8, disrupt: 1.4 };
    function targetProb(o, cat) {
      let mine = 0, tot = 0;
      for (const x of e.activePlayers()) {
        if (x.folded) continue;
        const a = cat === 'info' ? x.chips : (x.totalInvested * 2 + x.chips * 0.3);
        if (x.id === p.id) mine = a;
        if (x.id !== o.id) tot += a;
      }
      return tot > 0 ? mine / tot : 0;
    }
    const st = e.street + offset;
    if (st > 2) return 0;
    const contribs = [];
    for (const o of e.activePlayers()) {
      if (o.id === p.id || o.folded) continue;
      for (const k of E.ROLES[o.role].skills) {
        const def = E.SKILLS[k];
        if (def.kind !== 'active' || !skillReady(o, k)) continue;
        const kb = SKILL_KB[k];
        if (!kb || !kb.vsMe) continue;
        const cat = kb.vsMe;
        if (!coverAll && cover.indexOf(cat) < 0) continue;
        let pu = useProb(k, st);
        if (offset === 1) pu *= 1 - useProb(k, e.street);
        if (pu <= 0) continue;
        const loss = def.power * e.bigBlind * (coverAll ? 0.35 : (LOSS[cat] || 1)) * potF;
        contribs.push(pu * targetProb(o, cat) * loss);
      }
    }
    contribs.sort((a, b) => b - a);
    let ev = 0;
    contribs.forEach((c, i) => { ev += c * (coverAll || i === 0 ? 1 : 0.4); });
    return ev;
  }
  function aiDefenseEV(Eng, e, id, rnd) {
    const p = e.player(id);
    if (!p || p.folded) return false;
    const defKey = E.ROLES[p.role].skills.find(s => E.SKILLS[s].kind === 'defense');
    if (!defKey || p.skillsUsed[defKey]) return false;
    const evAt = off => defenseEVAt(e, p, defKey, off);
    /* 名额机会成本 (v1.18 平级规则: 防御与主动每街共用一个名额): 预置
     * 防御 = 本街不能再用主动技能。成本分两段: 顺延损耗 (主动晚一街
     * 价值相近, 恒定小量) + 烂手风险 (未用主动数已超过本街之后剩余街
     * 数时, 占名额会让最弱的一件主动烂在手里, 按其价值计); 最后一街
     * 没有顺延余地, 成本 = 本街最佳主动的期望价值。比较时两侧都扣
     * 各自街道的名额成本, 取净值高者。 */
    function slotCost(streetIdx) {
      const ready = E.ROLES[p.role].skills.filter(k => E.SKILLS[k].kind === 'active' && skillReady(p, k));
      if (!ready.length) return 0;
      let maxPow = 0, minPow = 99;
      for (const k of ready) { const pw = E.SKILLS[k].power || 0; if (pw > maxPow) maxPow = pw; if (pw < minPow) minPow = pw; }
      if (streetIdx >= 2) return maxPow * e.bigBlind * 0.35;
      let cost = 0.3 * e.bigBlind;
      if (ready.length > 2 - streetIdx) cost += minPow * e.bigBlind * 0.35;
      return cost;
    }
    const netNow = evAt(0) - slotCost(e.street);
    if (netNow <= 0.12 * e.bigBlind) return false;
    const netLater = e.street < 2 ? evAt(1) - slotCost(e.street + 1) : 0;
    return netNow >= netLater;
  }
  function aiDefense(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    if (F_DEF) return aiDefenseEV(Eng, e, id, rnd);
    const p = e.player(id);
    if (!p || p.folded) return false;
    const defKey = E.ROLES[p.role].skills.find(s => E.SKILLS[s].kind === 'defense');
    if (!defKey || p.skillsUsed[defKey]) return false;
    const cover = DEF_COVER[defKey] || [];
    const th = tableThreat(e, p);
    const street = e.street;
    let threat;
    if ((SKILL_KB[defKey] || {}).coverAll) threat = th.manip + th.info + th.disrupt;
    else if (cover.indexOf('manip') >= 0) threat = th.manip;
    else if (cover.indexOf('info') >= 0) threat = th.info;
    else threat = th.disrupt;
    if (threat <= 0) {
      /* 无对口威胁: 防御留着等威胁出现; 只在最后一个技能街偶尔兜底烧掉 */
      return street === 2 && rnd() < 0.35;
    }
    let prob = 0.62 + Math.min(0.35, threat * 0.05);
    if (street === 1) prob += 0.08;                 // 翻牌是操控/干扰高发街
    if (street === 2) prob += 0.16;                 // 最后一个技能街, 再不用就作废
    if (e.potTotal() >= e.bigBlind * 25) prob += 0.06; // 池大, 被动手的损失大
    /* 防封印: 任一对手的封印类技能未用时, 翻前预置等于给防御上保险 (已预置=已使用) */
    if (street === 0 && anyOppSkill(e, p, k => SKILL_KB[k] && SKILL_KB[k].seals)) prob += 0.10;
    return rnd() < Math.max(0.08, Math.min(0.97, prob));
  }

  /* ---------- v6·def2: 防御并入技能阶段的统一选择 ----------
   * 最终口径 (2026-12-04 21:46 拍板): 预置机制取消, 防御与主动同在
   * 技能阶段秘密提交、每街至多一个, 防御效果与同街时序语义不变。
   * 「这一街选防御还是主动还是不用」就是一道统一的 EV 比较题:
   * 本街防御期望拦截收益 (defenseEVAt, 与 def 组件同一精确口径) 对
   * 本街主动计划的期望价值。主动计划分两类: EV 门技能 (换牌/造牌/
   * 换景——计划生成时已通过各自的内部估值门槛) 不被防御覆盖; 概率门
   * 技能按 强度点 × 0.35BB 估值, 防御 EV 更高才改投防御。无主动计划
   * 时, 防御 EV 过 0.5BB 门槛即投。防御每手仍只用一次。 */
  function maybeDefenseSkill(e, p, act) {
    if (e.street > 2) return null;
    const defKey = E.ROLES[p.role].skills.find(s => E.SKILLS[s].kind === 'defense');
    if (!defKey || p.skillsUsed[defKey]) return null;
    if (p.sealed && p.sealed[defKey]) return null;
    const defEV = defenseEVAt(e, p, defKey, 0);
    if (defEV <= 0.5 * e.bigBlind) return null;
    if (!act) return { type: defKey };
    const k = act.type;
    if (k === 'swap' || k === 'forge' || k === 'boardswap') return null;
    const actVal = (E.SKILLS[k].power || 0) * e.bigBlind * 0.35;
    return defEV > actVal ? { type: defKey } : null;
  }

  /* ---------- 搓牌选点: 返回 {slot, newRank} 或 null ----------
   * 有公共牌时暴力枚举(2 张底牌 × 13 点数)取牌型提升最大的一手;
   * 翻前没有公共牌时退化为「把小牌搓成与大牌同点凑对」。 */
  function bestForge(e, p) {
    if (e.board.length >= 3) {
      const cur = E.evaluate7([...p.hole, ...e.board]);
      let best = null;
      for (let slot = 0; slot < 2; slot++) {
        for (let r = 2; r <= 14; r++) {
          if (r === p.hole[slot].rank) continue;
          const hypo = p.hole.map((c, i) => i === slot ? { rank: r, suit: c.suit } : c);
          const sc = E.evaluate7([...hypo, ...e.board]);
          if (cmpScore(sc, cur) > 0 && (!best || cmpScore(sc, best.score) > 0)) best = { slot: slot, newRank: r, score: sc };
        }
      }
      return best ? { slot: best.slot, newRank: best.newRank } : null;
    }
    const w = worstSlot(p), b = bestSlot(p);
    if (p.hole[w].rank !== p.hole[b].rank) return { slot: w, newRank: p.hole[b].rank };
    return null;
  }

  /* ============================================================
   * 对手建模 (全员共享): 跨手记录每名对手的入池/激进/弃牌/摊牌倾向。
   * 状态按引擎实例 + 观察者隔离 (WeakMap): 每名 AI 各自用公开信息建模,
   * 同一实现、同一先验、同一收缩参数, 不存在角色差异。
   * ============================================================ */
  /* ---------- 对手建模: 跨手记录每名对手的入池/激进/弃牌/摊牌倾向 ----------
   * 状态按引擎实例隔离 (WeakMap)。在每次决策时以公开状态做差分观察:
   * 投入增加且把注额抬到新高=加注, 投入增加但只是跟平=跟注, 新增弃牌=弃牌
   * (面对未跟平的注额弃牌另记 facedFolds)。每手结束 (下手首次观察时) 用最后
   * 快照结算该手的 VPIP / 看翻牌 / 到摊牌计数。观察者弃牌后本手不再观察,
   * 统计口径为"观察者在场期间的可见样本", 对启发式分型足够。 */
  const _omMap = new WeakMap(); // engine -> Map(观察者id -> store): 每名 AI 各自建模
  function omStore(e, pid) {
    let m = _omMap.get(e);
    if (!m) { m = new Map(); _omMap.set(e, m); }
    let s = m.get(pid);
    if (!s) { s = { agg: new Map(), cur: null, handsSeen: 0 }; m.set(pid, s); }
    return s;
  }
  function omAggOf(s, id) {
    let a = s.agg.get(id);
    if (!a) { a = { hands: 0, vpip: 0, flops: 0, raises: 0, calls: 0, folds: 0, facedFolds: 0, wtsd: 0, ff1: 0, cf1: 0 }; s.agg.set(id, a); }
    return a;
  }
  function omFinalize(s, cur) {
    for (const [id, rec] of cur.players) {
      if (id === cur.meId) continue;
      const a = omAggOf(s, id);
      a.hands++;
      const foldedPre = rec.folded && rec.foldStreet === 0;
      if (!foldedPre && (rec.preRaised || rec.preInvested >= cur.bb)) a.vpip++;
      if (cur.lastStreet >= 1 && !foldedPre) a.flops++;
      if (cur.lastStreet >= 3 && !rec.folded) a.wtsd++;
      /* 翻牌面对下注的去留 (持续下注定价用): 翻牌有过注额且该玩家当时在局,
       * 翻牌弃掉记 ff1, 打过翻牌 (跟/加/活到转牌) 记 cf1 */
      if (rec.faced1) {
        if (rec.folded && rec.foldStreet === 1) a.ff1++;
        else a.cf1++;
      }
    }
    s.handsSeen++;
  }
  function omObserve(e, me) {
    const s = omStore(e, me.id);
    if (!s.cur || s.cur.hand !== e.handIndex) {
      if (s.cur) omFinalize(s, s.cur);
      const players = new Map();
      for (const x of e.players) {
        players.set(x.id, {
          invested: x.totalInvested, streetBet: x.streetBet, folded: x.folded,
          foldStreet: x.folded ? e.street : -1,
          preInvested: e.street === 0 ? x.totalInvested : 0, preRaised: false,
          raises: 0, calls: 0, streetRaises: 0, faced1: e.street === 1 && x.folded && e.currentBet > 0
        });
      }
      s.cur = { hand: e.handIndex, street: e.street, lastStreet: e.street, lastBet: e.currentBet, bb: e.bigBlind, meId: me.id, players: players, myRaisedPreflop: false };
      return s;
    }
    const cur = s.cur;
    cur.lastStreet = e.street;
    /* 本批待处理的行动发生在 cur.street (上次观察所属街道): 若街道已推进,
     * 归因仍按行动发生的街道记——否则"我加注后直接看翻牌"时 myRaisedPreflop
     * 与对手 preRaised 永远设不上 (批量观察的固有延迟) */
    const actStreet = cur.street;
    if (e.street !== cur.street) {
      if (cur.street === 0) {
        for (const x of e.players) { const rec = cur.players.get(x.id); if (rec) rec.preInvested = x.totalInvested; }
      }
      cur.street = e.street;
      cur.lastBet = 0;
      /* 新街道每人 streetBet 从 0 起算: 不能同步成当前值, 否则本街先于我行动的
       * 对手"面对下注跟注/弃牌"会被误判 (其 streetBet 已等于 currentBet)。
       * 同时结算"上一街纯过牌"标记: 整街没下注没跟注 (streetBet 归零且未加注)
       * = 过牌封顶, 下一街权益计算继续按弱范围倾斜 */
      for (const x of e.players) { const rec = cur.players.get(x.id); if (rec) { rec.capPrev = (rec.streetRaises === 0 && rec.streetBet === 0 && !x.folded); rec.streetBet = 0; rec.streetRaises = 0; } }
    }
    for (const x of e.players) {
      const rec = cur.players.get(x.id);
      if (!rec) continue;
      if (x.folded && !rec.folded) {
        rec.folded = true;
        rec.foldStreet = actStreet;
        if (x.id !== me.id) {
          const a = omAggOf(s, x.id);
          a.folds++;
          if (e.currentBet > rec.streetBet) a.facedFolds++;
        }
      }
      const delta = x.totalInvested - rec.invested;
      if (delta > 0) {
        if (actStreet < e.street) rec.capPrev = false; // 尾批投入属于上一街: 此人没过牌, 清除误标的封顶
        const isRaise = x.streetBet >= e.currentBet && e.currentBet > cur.lastBet;
        if (x.id !== me.id) {
          const a = omAggOf(s, x.id);
          if (isRaise) { a.raises++; rec.raises++; rec.streetRaises++; if (actStreet === 0) rec.preRaised = true; }
          else { a.calls++; rec.calls++; }
        } else if (isRaise && actStreet === 0) {
          cur.myRaisedPreflop = true;
        }
        rec.invested = x.totalInvested;
      }
      rec.streetBet = x.streetBet;
      /* 翻牌面对过注额: 仍在局者 + 已在本街弃牌者 (弃牌发生在我两次观察之间时,
       * 只看"仍在局"会系统性漏记弃牌样本, 令 foldR1 失真) */
      if (actStreet === 1 && e.currentBet > 0 && (!x.folded || rec.foldStreet === 1)) rec.faced1 = true;
    }
    cur.lastBet = e.currentBet;
    return s;
  }
  /* 倾向画像: 小样本向人群先验收缩 (n/(n+12)) */
  function omProfile(s, id) {
    const a = s.agg.get(id) || { hands: 0, vpip: 0, flops: 0, raises: 0, calls: 0, folds: 0, facedFolds: 0, wtsd: 0, ff1: 0, cf1: 0 };
    const n = a.hands, w = n / (n + 12);
    const mix = (v, d) => w * v + (1 - w) * d;
    const act = a.raises + a.calls;
    const cont = a.facedFolds + a.calls;
    const cont1 = (a.ff1 || 0) + (a.cf1 || 0);
    return {
      vpip: mix(n ? a.vpip / n : 0.30, 0.30),
      aggR: mix(act ? a.raises / act : 0.35, 0.35),
      foldR: mix(cont ? a.facedFolds / cont : 0.45, 0.45),
      foldR1: mix(cont1 ? a.ff1 / cont1 : 0.45, 0.45),
      wtsd: mix(a.flops ? a.wtsd / a.flops : 0.30, 0.30),
      n: n
    };
  }
  function omField(s, opps) {
    if (!opps.length) return { vpip: 0.30, aggR: 0.35, foldR: 0.45, foldR1: 0.45, wtsd: 0.30 };
    const acc = { vpip: 0, aggR: 0, foldR: 0, foldR1: 0, wtsd: 0 };
    for (const o of opps) { const pr = omProfile(s, o.id); acc.vpip += pr.vpip; acc.aggR += pr.aggR; acc.foldR += pr.foldR; acc.foldR1 += pr.foldR1; acc.wtsd += pr.wtsd; }
    for (const k in acc) acc[k] /= opps.length;
    return acc;
  }
  /* 本手打到摊牌 (且我在局内) 的概率估计: 街道越深越高, 对手越粘越高 */
  function showdownProb(e, p) {
    const s = omStore(e, p.id);
    const opps = e.activePlayers().filter(x => x.id !== p.id);
    const f = omField(s, opps);
    const base = [0.42, 0.50, 0.62, 0.85][e.street] || 0.5;
    return Math.min(0.95, Math.max(0.15, base * (0.75 + 0.5 * (f.wtsd / 0.30))));
  }

  /* ---------- 搓牌被抓概率 ----------
   * 造出的牌 (forgedCode) 与摊牌时亮出的某张牌同 id 即被抓。分三层:
   * ① 必然被抓: 孪生牌已在公共牌上 / 是我的另一张底牌 / 是已知的未来公共牌
   *    (透视/预言已锁定要发出的牌) —— 返回 1;
   * ② 必然安全: 孪生牌已知是死牌 (已知不在任何人手里/牌堆的牌) —— 返回 0;
   * ③ 其余按"摊牌将亮出的未知牌张数 / 未知牌池"估算: 未来公共牌 +
   *    每名未弃牌对手按其摊牌倾向折算的底牌张数。 */
  /* v6·frg: 对手 o 在「本手打到摊牌」条件下其底牌被亮出的概率估计。
   * 精修点 (相对 v4 的单一 wtsd 公式): 街道基线 (越深的街, 还在局里的人
   * 越可能留到摊牌) × 本人摊牌倾向 (画像) × 承诺度修正 (已全下者摊牌
   * 必亮牌、深投入者更难弃牌)。关闭 frg 时不调用本函数。 */
  function oppShowProb(e, p, o) {
    const pr = omProfile(omStore(e, p.id), o.id);
    const base = [0.34, 0.48, 0.66, 1.0][e.street] || 0.5;
    let q = base * (0.55 + 0.75 * (pr.wtsd / 0.30));
    if (o.allin) q += 0.30;
    if (o.totalInvested >= 25 * e.bigBlind) q += 0.08;
    return Math.min(0.97, Math.max(0.02, q));
  }
  function forgeRisk(e, p, forgedCode) {
    /* 规划版: 候选牌尚未生成, 本人底牌同码的情形由 planForge 预先剔除 */
    const known = collectKnown(e, p);
    for (const c of e.board) if (codeOf(c) === forgedCode) return 1;
    for (const k in known.fixed) if (known.fixed[k] === forgedCode) return 1;
    if (known.dead.has(forgedCode)) return 0;
    const seen = new Set();
    p.hole.forEach(c => seen.add(codeOf(c)));
    e.board.forEach(c => seen.add(codeOf(c)));
    known.dead.forEach(c => seen.add(c));
    for (const k in known.fixed) seen.add(known.fixed[k]);
    const unseen = 52 - seen.size;
    if (unseen <= 0) return 0;
    const s = omStore(e, p.id);
    let shownUnknown = 5 - e.board.length;
    for (const o of e.activePlayers()) {
      if (o.id === p.id || o.folded) continue;
      if (F_FRG) shownUnknown += 2 * oppShowProb(e, p, o);
      else {
        const pr = omProfile(s, o.id);
        shownUnknown += 2 * Math.min(0.85, 0.25 + 0.6 * pr.wtsd);
      }
    }
    return Math.min(0.95, shownUnknown / unseen);
  }
  /* 实战版: 造牌已经在场 (可能在我手里, 也可能被换到别人手里), 按 uid 排除
   * 造牌本身后, 检查孪生牌是否已在任何将亮出的位置 (公共牌/任何在局者底牌/
   * 已知的未来公共牌), 其余同规划版按未知亮出张数估算。 */
  function forgeRiskLive(e, p, forgedCard) {
    const fc = codeOf(forgedCard);
    const known = collectKnown(e, p);
    for (const c of e.board) if (codeOf(c) === fc) return 1;
    for (const x of e.activePlayers()) {
      for (const c of x.hole) if (c.uid !== forgedCard.uid && codeOf(c) === fc) return 1;
    }
    for (const k in known.fixed) if (known.fixed[k] === fc) return 1;
    if (known.dead.has(fc)) return 0;
    const seen = new Set();
    p.hole.forEach(c => seen.add(codeOf(c)));
    e.board.forEach(c => seen.add(codeOf(c)));
    known.dead.forEach(c => seen.add(c));
    for (const k in known.fixed) seen.add(known.fixed[k]);
    for (const x of e.activePlayers()) for (const c of x.hole) if (c.forgedBy) seen.add(codeOf(c));
    const unseen = 52 - seen.size;
    if (unseen <= 0) return 0;
    const s = omStore(e, p.id);
    let shownUnknown = 5 - e.board.length;
    for (const o of e.activePlayers()) {
      if (o.id === p.id || o.folded) continue;
      if (F_FRG) shownUnknown += 2 * oppShowProb(e, p, o);
      else {
        const pr = omProfile(s, o.id);
        shownUnknown += 2 * Math.min(0.85, 0.25 + 0.6 * pr.wtsd);
      }
    }
    return Math.min(0.95, shownUnknown / unseen);
  }

  /* ---------- 全员共享权益: Monte Carlo + (可选) 范围加权抽样 ----------
   * range=true 时按对手本手行动线收窄范围: 翻前加注者按翻前权益强分布抽样
   * (权重 s^k), 翻后本街加注/跟注者再按其牌与公共牌的契合度倾斜。
   * opts.holeCodes: 以指定底牌替代本人底牌评估 (搓牌候选评估用)。 */
  function boardStrength2(c1, c2, boardCodes) {
    const ranks = boardCodes.map(c => (c >> 2) + 2);
    const suits = boardCodes.map(c => c & 3);
    const r1 = (c1 >> 2) + 2, r2 = (c2 >> 2) + 2;
    let score = 0;
    if (r1 === r2) score += 0.35;
    if (ranks.indexOf(r1) >= 0) score += 0.30;
    if (ranks.indexOf(r2) >= 0) score += 0.30;
    if (r1 !== r2 && ranks.indexOf(r1) >= 0 && ranks.indexOf(r2) >= 0) score += 0.25;
    const s1 = c1 & 3, s2 = c2 & 3;
    const suitCount = suits.filter(x => x === s1).length + (s1 === s2 ? 1 : 0);
    if (suitCount >= 4) score += 0.20;
    return Math.min(1, score);
  }
  function equityPro(e, p, rnd, iters, opts) {
    opts = opts || {};
    const opps = e.activePlayers().filter(x => x.id !== p.id);
    if (!opps.length) return 1;
    const known = collectKnown(e, p);
    const range = !!opts.range;
    const myCodes = opts.holeCodes ? opts.holeCodes.slice() : p.hole.map(codeOf);
    const s = range ? omStore(e, p.id) : null;
    const curOk = !!(s && s.cur && s.cur.hand === e.handIndex);
    const anyRaised = curOk && opps.some(o => { const r = s.cur.players.get(o.id); return r && r.preRaised; });
    if (!e.board.length && !opts.holeCodes && !anyRaised && !Object.keys(known.fixed).length) {
      const r1 = (myCodes[0] >> 2) + 2, r2 = (myCodes[1] >> 2) + 2;
      const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
      const suited = (myCodes[0] & 3) === (myCodes[1] & 3) ? 1 : 0;
      const n = Math.min(8, Math.max(1, opps.length));
      return PREFLOP_EQ[((hi * 13 + lo) * 2 + suited) * 8 + (n - 1)];
    }
    iters = iters || (e.street >= 3 ? 400 : 260);
    const masked = opts.holeCodes ? {} : (p.maskedSlots || {});
    const boardCodes = seenBoardCodes(e, p); // v1.21: 被雾里看花蒙蔽时按假面读公共牌
    const excluded = new Set();
    myCodes.forEach((c, i) => { if (!masked[i]) excluded.add(c); });
    boardCodes.forEach(c => excluded.add(c));
    Object.keys(known.fixed).forEach(k => excluded.add(known.fixed[k]));
    known.dead.forEach(c => excluded.add(c));
    const deck = [];
    for (let c = 0; c < 52; c++) if (!excluded.has(c)) deck.push(c);
    /* 过牌封顶集合: 本街尚无人下注 (currentBet==0) 时, 在本街行动顺序中位于
     * 我之前的未弃牌对手必然已经过牌——其范围里基本没有会下注的价值牌 */
    let capSet = null;
    if (range && e.street >= 1 && e.currentBet === 0 && e.board.length >= 3 && typeof e.seatedOrder === 'function') {
      const so = e.seatedOrder().filter(x => !x.folded);
      if (so.length > 1) {
        const rot = so.slice(1).concat(so[0]); // 翻后行动顺序: 按钮后第一人先动, 按钮最后
        const myPos = rot.findIndex(x => x.id === p.id);
        if (myPos > 0) {
          capSet = new Set();
          for (let i = 0; i < myPos; i++) capSet.add(rot[i].id);
        }
      }
    }
    /* 每名对手的范围参数: k=翻前强度指数, tilt=翻后牌面契合倾斜, cap=过牌封顶 */
    const params = opps.map(o => {
      let k = 0, tilt = 0;
      if (curOk) {
        const rec = s.cur.players.get(o.id);
        if (rec) {
          if (rec.preRaised) k = 2.4;
          else if (rec.raises > 0) k = 1.6;
          else if (rec.calls > 0 || rec.preInvested >= e.bigBlind) k = 0.7;
          if (e.board.length >= 3) {
            if (rec.streetRaises > 0) tilt = 0.75;
            else if (rec.calls > 0) tilt = 0.40;
          }
        }
      }
      const rec2 = curOk ? s.cur.players.get(o.id) : null;
      return { k: k, tilt: tilt, cap: !!((capSet && capSet.has(o.id)) || (rec2 && rec2.capPrev && e.currentBet === 0)) };
    });
    let sum = 0;
    const my7 = new Array(7), op7 = new Array(7);
    for (let it = 0; it < iters; it++) {
      const pool = deck.slice();
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
      }
      let ptr = 0;
      const draw = () => pool[ptr++];
      const h1 = masked[0] ? draw() : myCodes[0];
      const h2 = masked[1] ? draw() : myCodes[1];
      const bf = boardCodes.slice();
      for (let idx = boardCodes.length; idx < 5; idx++) {
        bf.push(known.fixed[idx] != null ? known.fixed[idx] : draw());
      }
      my7[0] = h1; my7[1] = h2;
      for (let b = 0; b < 5; b++) my7[2 + b] = bf[b];
      const myScore = evalFast7(my7);
      let beaten = false, tied = 0;
      for (let oi = 0; oi < opps.length; oi++) {
        let c1 = draw(), c2 = draw();
        if (range && (params[oi].k > 0 || params[oi].tilt > 0 || params[oi].cap)) {
          for (let att = 0; att < 4; att++) {
            const r1 = (c1 >> 2) + 2, r2 = (c2 >> 2) + 2;
            const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
            const suited = (c1 & 3) === (c2 & 3) ? 1 : 0;
            const s1 = PREFLOP_EQ[((hi * 13 + lo) * 2 + suited) * 8 + 0];
            let w = Math.pow(Math.max(0.02, s1), params[oi].k);
            if (params[oi].cap) w *= 1.25 - boardStrength2(c1, c2, bf); // 过牌封顶: 强牌样本多半被拒, 弱牌保留
            else if (params[oi].tilt > 0) w *= (1 - params[oi].tilt) + params[oi].tilt * boardStrength2(c1, c2, bf);
            if (rnd() < Math.min(1, w)) break;
            if (ptr + 1 < pool.length) { c1 = draw(); c2 = draw(); }
          }
        }
        op7[0] = c1; op7[1] = c2;
        for (let b = 0; b < 5; b++) op7[2 + b] = bf[b];
        const sc = evalFast7(op7);
        if (sc > myScore) { beaten = true; break; }
        if (sc === myScore) tied++;
      }
      if (!beaten) sum += 1 / (1 + tied);
    }
    return sum / iters;
  }

  /* ---------- 造牌规划 (createsCard 属性的通用规则): 逐候选算账, 期望为正才造 ----------
   * EV = (1-被抓率)×搓后权益 − 当前权益 − 被抓率×打到摊牌概率×预计投入占比。
   * 必然被抓的候选 (孪生牌已亮/已知要亮/就是另一张底牌) 直接剔除——旧版
   * bestForge 最爱往公共牌同花色点数上凑, 那正是必然被抓的一类。
   * 候选先按成牌分数粗筛前 6, 再逐个做 MC 权益评估, 控制算力。 */
  function planForge(e, p, rnd) {
    if (p.maskedSlots && (p.maskedSlots[0] || p.maskedSlots[1])) return null;
    const known = collectKnown(e, p);
    const boardCodes = e.board.map(codeOf);
    const myCodes = p.hole.map(codeOf);
    const eqNow = equityPro(e, p, rnd, 90, { range: true });
    const psd = showdownProb(e, p);
    const pot = e.potTotal();
    const futureInv = Math.min(p.chips, pot * 0.9 + e.bigBlind * 8);
    const invFrac = futureInv / Math.max(1, pot + futureInv + p.totalInvested);
    const curScore = e.board.length >= 3 ? E.evaluate7([...p.hole, ...e.board]) : null;
    const cands = [];
    for (let slot = 0; slot < 2; slot++) {
      const suitIdx = SUIT_IDX[p.hole[slot].suit];
      for (let r = 2; r <= 14; r++) {
        if (r === p.hole[slot].rank) continue;
        const fc = (r - 2) * 4 + suitIdx;
        if (boardCodes.indexOf(fc) >= 0) continue;
        if (myCodes[1 - slot] === fc) continue;
        let fixedHit = false;
        for (const k in known.fixed) if (known.fixed[k] === fc) { fixedHit = true; break; }
        if (fixedHit) continue;
        let rough = 0;
        if (e.board.length >= 3) {
          const hypo = p.hole.map((c, i) => i === slot ? { rank: r, suit: c.suit } : c);
          rough = cmpScore(E.evaluate7([...hypo, ...e.board]), curScore);
        } else {
          const h1 = slot === 0 ? fc : myCodes[0], h2 = slot === 1 ? fc : myCodes[1];
          const rr1 = (h1 >> 2) + 2, rr2 = (h2 >> 2) + 2;
          const hi = Math.max(rr1, rr2), lo = Math.min(rr1, rr2);
          const suited = (h1 & 3) === (h2 & 3) ? 1 : 0;
          rough = PREFLOP_EQ[((hi * 13 + lo) * 2 + suited) * 8 + 0];
        }
        cands.push({ slot: slot, newRank: r, fc: fc, rough: rough });
      }
    }
    cands.sort((a, b) => b.rough - a.rough);
    let best = null;
    const top = cands.slice(0, 6);
    for (const cd of top) {
      const catchP = known.dead.has(cd.fc) ? 0 : forgeRisk(e, p, cd.fc);
      let eqF;
      if (!e.board.length) {
        const h1 = cd.slot === 0 ? cd.fc : myCodes[0], h2 = cd.slot === 1 ? cd.fc : myCodes[1];
        const rr1 = (h1 >> 2) + 2, rr2 = (h2 >> 2) + 2;
        const hi = Math.max(rr1, rr2), lo = Math.min(rr1, rr2);
        const suited = (h1 & 3) === (h2 & 3) ? 1 : 0;
        const n = Math.min(8, Math.max(1, e.activePlayers().length - 1));
        eqF = PREFLOP_EQ[((hi * 13 + lo) * 2 + suited) * 8 + (n - 1)];
      } else {
        const holeCodes = myCodes.slice();
        holeCodes[cd.slot] = cd.fc;
        eqF = equityPro(e, p, rnd, 70, { range: true, holeCodes: holeCodes });
      }
      const ev = (1 - catchP) * eqF - eqNow - catchP * psd * invFrac * 0.9;
      if (!best || ev > best.ev) best = { slot: cd.slot, newRank: cd.newRank, ev: ev, catchP: catchP };
    }
    const thresh = (e.activePlayers().length - 1) <= 2 ? 0.004 : 0.010;
    return best && best.ev > thresh ? best : null;
  }

  function discardPoolOf(e) {
    const pool = e.discard.slice();
    for (const q of e.players) if (q.folded) for (const c of q.hole) pool.push(c);
    return pool;
  }
  /* ---------- 回收选牌 (deck 类技能的参数生成) ----------
   * 弃牌堆口径与引擎一致: discard + 已弃牌玩家的底牌。回收牌放牌堆顶 (下一张
   * 发出), 按"它作为公共牌加入后对自己牌型的提升"选牌; 翻前退化为凑对优先、
   * 其次大牌。 */
  function bestRecycle(e, p) {
    const pool = discardPoolOf(e);
    if (!pool.length) return null;
    if (e.board.length >= 3) {
      const cur = E.evaluate7([...p.hole, ...e.board]);
      let best = null;
      for (const c of pool) {
        const sc = E.evaluate7([...p.hole, ...e.board, c]);
        if (!best || cmpScore(sc, best.score) > 0) best = { cardUid: c.uid, score: sc };
      }
      if (best && cmpScore(best.score, cur) > 0) return best.cardUid;
      if (e.street === 2) {
        let top = pool[0];
        for (const c of pool) if (c.rank > top.rank) top = c;
        return top.uid;
      }
      return null;
    }
    let best = null;
    for (const c of pool) {
      const pair = (c.rank === p.hole[0].rank || c.rank === p.hole[1].rank) ? 100 : 0;
      const v = pair + c.rank;
      if (!best || v > best.v) best = { cardUid: c.uid, v: v };
    }
    return best ? best.cardUid : null;
  }

  /* ---------- 技能威胁最大的对手: 未用主动技能中强度点最高者 ---------- */
  function mostThreatening(e, p) {
    let best = null;
    for (const o of e.activePlayers()) {
      if (!canTarget(e, p, o)) continue;
      let threat = 0, unused = 0;
      for (const k of E.ROLES[o.role].skills) {
        const def = E.SKILLS[k];
        if (def.kind !== 'active' || o.skillsUsed[k] || (o.sealed && o.sealed[k])) continue;
        unused++;
        if (def.power > threat) threat = def.power;
      }
      const score = threat * 10 + unused;
      if (!best || score > best.score) best = { t: o, score: score };
    }
    return best ? best.t : null;
  }
  /* 筹码领先的一名可指向对手 */
  function chipLeaderTarget(e, p, rnd) {
    const ts = e.activePlayers().filter(x => canTarget(e, p, x));
    if (!ts.length) return null;
    ts.sort((a, b) => b.chips - a.chips);
    return ts[0];
  }

  /* ---------- 换景选牌 (deck 类技能的参数生成): 逐张评估「换掉这张公共牌」的期望牌力 ----------
   * 换入的牌是牌堆顶 (未知随机牌), 故对每张公共牌采样替换牌算期望分数,
   * 与当前分数比增益; 填充位 (未发满 5 张时) 全候选共用同一组, 保证可比。
   * 副作用 (通用): 回收类技能顶上来的坏牌若已发到我面前且拉低我的牌力,
   * 会被优先换掉——这是期望门控的自然结果, 不针对任何角色。 */
  function bestBoardSwap(e, p, rnd) {
    const boardCodes = e.board.map(codeOf);
    const myCodes = p.hole.map(codeOf);
    const known = collectKnown(e, p);
    const excluded = new Set([...myCodes, ...boardCodes]);
    known.dead.forEach(c => excluded.add(c));
    Object.keys(known.fixed).forEach(k => excluded.add(known.fixed[k]));
    const pool = [];
    for (let c = 0; c < 52; c++) if (!excluded.has(c)) pool.push(c);
    if (!pool.length || !boardCodes.length) return { idx: -1, gain: 0, worstIdx: -1 };
    const fillers = [];
    const poolCopy = pool.slice();
    for (let i = boardCodes.length; i < 5; i++) {
      const j = ri(rnd, poolCopy.length);
      fillers.push(poolCopy.splice(j, 1)[0]);
    }
    const base = [...myCodes, ...boardCodes, ...fillers];
    const curScore = evalFast7(base.slice(0, 7));
    let bestIdx = -1, bestGain = 0, worstIdx = -1, worstGain = Infinity;
    const DRAWS = 20;
    for (let i = 0; i < boardCodes.length; i++) {
      let sum = 0;
      for (let d = 0; d < DRAWS; d++) {
        const hypo = base.slice(0, 7);
        hypo[2 + i] = poolCopy.length ? poolCopy[ri(rnd, poolCopy.length)] : pool[ri(rnd, pool.length)];
        sum += evalFast7(hypo);
      }
      const gain = sum / DRAWS - curScore;
      if (gain > bestGain) { bestGain = gain; bestIdx = i; }
      if (gain < worstGain) { worstGain = gain; worstIdx = i; }
    }
    return { idx: bestIdx, gain: bestGain, worstIdx: worstIdx };
  }

  /* ---------- 封印选目标 (disrupt 类技能的参数生成): 按「真实价值」而非名义强度点 ----------
   * 价值由技能属性推导 (对任何封印持有者同一公式): 基础 = 引擎强度点 +
   * 类别调整 (操控/干扰/牌堆/自身类是改命与造池核心, 情报类不直接伤人
   * 最低); 回收类 (scalesDiscard) 随弃牌池长大而升值; 需公共牌的技能
   * (needsBoard) 在翻前打折; 若我本人是显眼目标 (筹码前三或已重仓),
   * 能打到我的技能 (vsMe 非空) 再加权。结算层折扣 (引擎分层结算的通用
   * 知识): 封印在 L3 落印, L1/L2 的技能若对方本街已提交会赶在落印前先
   * 用掉 (封了也白封), L3 同层有竞速风险小折, L4/L5 在落印后结算, 是
   * 可靠目标。 */
  function sealTarget(e, p, rnd) {
    const poolSize = e.discard.length + e.players.filter(x => x.folded).reduce((s, x) => s + x.hole.length, 0);
    const pot = e.potTotal();
    /* 「我是显眼目标」要底池成规模或我已实质投入才算数: 翻前小底池时人人
     * 投入占比都高, 拿它给封印目标加权只会乱集中火力 */
    const attractive = (e.activePlayers().filter(x => x.id !== p.id && x.chips > p.chips).length <= 2 && pot >= 30 * e.bigBlind) || p.totalInvested >= 8 * e.bigBlind;
    const CLS_ADJ = { info: -1.2, manip: 0.2, disrupt: 0.5, deck: 0.3, self: 0.3 };
    let best = null;
    for (const o of e.activePlayers()) {
      if (!canTarget(e, p, o)) continue;
      for (const k of E.ROLES[o.role].skills) {
        const def = E.SKILLS[k];
        if (def.kind !== 'active' || !skillReady(o, k)) continue;
        const kb = SKILL_KB[k] || {};
        let v = def.power + (CLS_ADJ[E.SKILL_CLASS[k]] || 0);
        if (kb.scalesDiscard) v += Math.min(3, poolSize * 0.22);
        if (kb.needsBoard && e.board.length < 3) v -= 0.8;
        if (kb.vsMe && attractive) v *= 1.15;
        const lay = def.layer || 3;
        if (lay < 3) v *= 0.5; else if (lay === 3) v *= 0.85;
        v *= 0.9 + rnd() * 0.2;
        if (!best || v > best.v) best = { targetId: o.id, skillKey: k, v: v };
      }
    }
    return best;
  }

  /* ---------- 主动技能策略 (v4: 完全对称的通用技能决策框架) ----------
   * 一套框架管全部 25 个主动技能。每个座位的技能决策只由三类输入决定:
   * (1) 自己技能清单里还可用的技能 (从引擎 ROLES 数据读); (2) SKILL_KB
   * 的技能属性; (3) 对局状态 (权益/全桌威胁/本人情报/底池/街道)。没有
   * 按角色分支, 没有按角色写死的参数: 同一组门槛与计分对任何持有同类
   * 技能的座位自动生效。
   * 执行顺序由技能属性推导: 抢先手干扰 (能偏移/落空他人本街技能者, 必须
   * 赶在对手出手的街道) → 早情报 (越早拿越能影响本手决策) → 价值干扰
   * (封印/情报延迟/蒙眼按通用计分仲裁) → 核心操控/牌堆/自身技能 → 晚
   * 情报 (揭示技能清单类: 越晚信息越全)。每个技能的动作参数由其参数
   * 生成器给出 (与技能一一对应, 属"按技能清单分发"的合法用途, 不含
   * 任何角色判断)。 */
  function aiSkillPlan(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    const p = e.player(id);
    if (!p || p.folded || p.hole.length < 2) return null;
    /* v1.18 规则变更 (防御与主动平级, 每街只能用一个技能): 本街已预置防御
     * (streetSkillUsed 被防御占位) 时不再规划主动技能 —— 与引擎强制口径一致,
     * 避免提交注定被拒的组合。全员同一守卫, 无角色分支。 */
    if (p.streetSkillUsed) return null;
    const street = e.street;
    const eq = equity(e, p, rnd, 80);
    /* 被封印的技能与已用技能同等对待: 提交必被引擎拒绝且白占本街技能位,
     * 决策时直接跳过 (封印状态在本人视图内合法可见) */
    const used = k => !!p.skillsUsed[k] || !!(p.sealed && p.sealed[k]);
    const th = tableThreat(e, p);
    /* 目标偏移威胁 (由 offsets 属性推导): 在场时指向型大招价值打折 */
    const offsetLive = anyOppSkill(e, p, k => SKILL_KB[k] && SKILL_KB[k].offsets);
    omObserve(e, p);
    const mine = E.ROLES[p.role].skills.filter(k => E.SKILLS[k].kind === 'active' && !used(k));
    const has = k => mine.indexOf(k) >= 0;
    const roll = (p0, p1, p2) => rnd() < (street === 0 ? p0 : street === 1 ? p1 : p2);

    /* ---- 情报类 (指向对手): 目标基准由揭示内容推导 ----
     * 点数情报 → 挑筹码最厚者 (换牌/压榨的潜在收益最大); 花色情报 → 挑
     * 已投入最深者; 技能清单情报 → 挑剩余威胁最大者。 */
    function planInfoOpp(k) {
      const rv = (SKILL_KB[k] || {}).reveal;
      const base = rv === 'skills' ? 'threat' : rv === 'suit' ? 'invested' : 'chips';
      const t = pickTarget(e, p, rnd, { cls: 'info', base: base });
      if (!t) return null;
      return rv === 'skills' ? { type: k, targetId: t.id } : { type: k, targetId: t.id, slot: ri(rnd, 2) };
    }
    function planListen() { return roll(0.94, 0.90, 0.90) ? planInfoOpp('listen') : null; }
    function planMarkeye() { return roll(0.90, 0.72, 0.85) ? planInfoOpp('markeye') : null; }
    function planObserve() { return roll(0.50, 0.92, 0.92) ? planInfoOpp('observe') : null; }
    function planPeek() { return roll(0.97, 0.85, 0.90) ? { type: 'peek' } : null; }
    function planProphecy() {
      if (!roll(0.90, 0.85, 0.85)) return null;
      return { type: 'prophecy', pos: street === 2 ? 'river' : (rnd() < 0.65 ? 'river' : 'turn') };
    }
    /* v1.21 新情报: 结构感应走通用情报目标选择 (reveal=structure → 筹码基准);
     * 窃取牌序与透视同族 (越早拿越值钱); 狙击标记越早标追踪窗口越长 —
     * 优先标记台面最大的一张公共牌 (最可能成为换牌/换景/回收的焦点),
     * 翻前改为标记自己较大的一张底牌 (防自己的牌被换走后失联)。 */
    function planIntuition() { return roll(0.88, 0.80, 0.85) ? planInfoOpp('intuition') : null; }
    function planStealseq() { return roll(0.95, 0.85, 0.80) ? { type: 'stealseq' } : null; }
    function planSnipe() {
      if (!roll(0.85, 0.60, 0.40)) return null;
      if (e.board.length) {
        let bi = 0;
        for (let i = 1; i < e.board.length; i++) if (e.board[i].rank > e.board[bi].rank) bi = i;
        return { type: 'snipe', cardUid: e.board[bi].uid };
      }
      const bs = p.hole[0].rank >= p.hole[1].rank ? 0 : 1;
      return { type: 'snipe', cardUid: p.hole[bs].uid };
    }
    /* v1.21 移花接木: 换牌不改变「自己可用的牌集合」(底牌∪公共牌恒等), 牌力
     * 评估器永远看不出收益 — 它的真实价值在剥夺: 把对全桌 (尤其对手) 最有
     * 用的公共牌收进自己手里 (对手从此用不到它), 同时把自己最没用的一张
     * 底牌放上台面。启发式: 送出最差的一张底牌 (不拆对、不送与留牌同花的),
     * 目标公共牌按「点数高 + 与其他公共牌成对 (拆三条/葫芦潜力) + 与留牌
     * 同花」计分, 达标才出手。 */
    function planTransplant() {
      if (e.board.length < 3 || rnd() >= 0.85) return null;
      const w = worstSlot(p);
      const give = p.hole[w], keep = p.hole[1 - w];
      if (give.rank === keep.rank) return null; // 不拆自己的对子
      let best = null;
      for (let bi = 0; bi < e.board.length; bi++) {
        const b = e.board[bi];
        const pairsBoard = e.board.some((c, i) => i !== bi && c.rank === b.rank);
        const gain = b.rank - give.rank + (pairsBoard ? 5 : 0) + (b.suit === keep.suit ? 1 : 0);
        if (!best || gain > best.gain) best = { boardIdx: bi, gain: gain, pairsBoard: pairsBoard };
      }
      if (best && (best.pairsBoard || best.gain >= 4) && rnd() < 0.6) return { type: 'transplant', slot: w, boardIdx: best.boardIdx };
      return null;
    }

    /* ---- v1.21 第二批计划 ----
     * 一眼穿心: 完整牌面情报, 目标基准与点数情报同族 (筹码最厚者的大牌最值钱);
     * 心有灵犀: 有公共牌才可用, 挑点数最高的一张问存量 (高张的余量最影响跟注决策);
     * 小偷小摸: 与窃取牌序同族的牌堆情报 — 对调与否按「下一张对我方牌面的帮助」
     * 粗评 (点数 + 与公共牌/底牌的成对/同花潜力), 第二张明显更好才换;
     * 暗度陈仓: 主要价值是搅乱对手的牌序情报 — 桌上有未用 deckPeek 技能时出手,
     * 否则低频随机搅局; 狐假虎威: 越早借名越能覆盖本手后续技能的点名, 翻前出手,
     * 替身挑筹码最厚者 (名头最唬人); 虚张声势: 筹码深、本街有加注空间时出手
     * (下注大脑是否真加注由其自身判断, 技能只负责把声势做大);
     * 烂牌翻身: 弃牌堆非空且自己最差一张够烂时闭眼捞 (期望为正的随机重抽)。 */
    function planPierce() { return roll(0.85, 0.80, 0.85) ? planInfoOpp('pierce') : null; }
    function planResonance() {
      if (!e.board.length || !roll(0, 0.75, 0.70)) return null;
      let bi = 0;
      for (let i = 1; i < e.board.length; i++) if (e.board[i].rank > e.board[bi].rank) bi = i;
      return { type: 'resonance', boardIdx: bi };
    }
    function planPeeksneak() {
      if (!roll(0.90, 0.80, 0.70)) return null;
      const n = e.deck.length;
      if (n < 2) return { type: 'peeksneak', swap: false };
      const c1 = e.deck[n - 1], c2 = e.deck[n - 2];
      const help = c => c.rank + (e.board.some(b => b.rank === c.rank) ? 6 : 0) +
        (p.hole.some(h => h.rank === c.rank) ? 5 : 0) + (p.hole.some(h => h.suit === c.suit) ? 1 : 0);
      return { type: 'peeksneak', swap: help(c2) > help(c1) + 2 };
    }
    function planFerrypath() {
      let pr = 0.18;
      if (anyOppSkill(e, p, k => SKILL_KB[k] && SKILL_KB[k].deckPeek)) pr = 0.65; // 有人靠牌序情报吃饭时, 沉底最值钱
      return rnd() < pr ? { type: 'ferrypath' } : null;
    }
    function planImpersonate() {
      if (street !== 0 || rnd() >= 0.55) return null;
      const t = pickTarget(e, p, rnd, { cls: 'info', base: 'chips' });
      return t ? { type: 'impersonate', targetId: t.id } : null;
    }
    function planBluffbet() {
      if (street > 1 || p.chips < 30 * e.bigBlind) return null;
      return rnd() < 0.5 ? { type: 'bluffbet' } : null;
    }
    function planScrapflip() {
      if (!discardPoolOf(e).length) return null;
      const w = worstSlot(p);
      if ((p.hole[w].rank <= 7 || eq < 0.40) && rnd() < 0.75) return { type: 'scrapflip', slot: w };
      return null;
    }

    /* ---- 抢先手干扰: 催眠挑本街最可能出手者 (剩余威胁总量最大);
     * 凝视只给真有操控威胁的人 (对方操控已用完时凝视纯属浪费) ---- */
    function planHypnosis() {
      let best = null;
      for (const o of e.activePlayers()) {
        if (!canTarget(e, p, o)) continue;
        const tt = th.per.get(o.id);
        if (!tt || tt.total <= 0) continue;
        let s;
        if (F_CTR) {
          /* v6·ctr 二阶: 催眠的价值不在「对方还剩多少威胁总量」, 而在
           * 「对方本街真会把技能打出来」的概率——按每件就绪技能的本街
           * 基准打出率 (useProb) 加权其强度点, 快过期/街 gated 的技能
           * 权重自然不同。 */
          let w = 0;
          for (const k of tt.ready) w += (E.SKILLS[k].power || 0) * useProb(k, street);
          s = w * 100 + o.chips * 0.2;
        } else {
          s = tt.total * 100 + o.chips * 0.2;
        }
        if (!best || s > best.s) best = { t: o, s: s };
      }
      if (best && roll(0.97, 0.93, 0.93)) return { type: 'hypnosis', targetId: best.t.id };
      if (!best && street === 2 && rnd() < 0.88) {
        const t = mostThreatening(e, p);
        if (t) return { type: 'hypnosis', targetId: t.id };
      }
      return null;
    }
    function planDeathstare() {
      let best = null;
      for (const o of e.activePlayers()) {
        if (!canTarget(e, p, o)) continue;
        const tt = th.per.get(o.id);
        if (!tt || tt.manip <= 0) continue;
        const s = tt.manip * 100 + o.totalInvested * 2 + o.chips * 0.2;
        if (!best || s > best.s) best = { t: o, s: s };
      }
      if (best && roll(0.86, 0.85, 0.85)) return { type: 'deathstare', targetId: best.t.id };
      if (!best && street === 2 && rnd() < 0.3) {
        const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'threat' });
        if (t) return { type: 'deathstare', targetId: t.id };
      }
      return null;
    }

    /* ---- 价值干扰仲裁 (封印/情报延迟/蒙眼): 同组内按通用计分选一 ----
     * 封印分数 = sealTarget 的属性推导价值; 情报延迟 = 4.1 (只要还有人
     * 的情报可雾就恒定高价值); 蒙眼 = 3.4。封印的特殊情形 (属性推导):
     * 若要封的技能在全桌只有一名持有者、且目标偏移威胁在场, 封印一旦
     * 被偏移必落空 (偏到的座位没有这个技能), 而情报延迟落到任何有情报
     * 的座位都成立 (offsetRobust) —— 翻前七成概率先放延迟, 封印留到
     * 偏移威胁用掉后的街道反而更稳。 */
    function fogTarget() {
      let best = null;
      for (const o of e.activePlayers()) {
        if (!canTarget(e, p, o)) continue;
        let pw = 0;
        for (const k of E.ROLES[o.role].skills) {
          if (E.SKILL_CLASS[k] === 'info' && skillReady(o, k)) pw = Math.max(pw, E.SKILLS[k].power);
        }
        if (pw <= 0) continue;
        const s = pw * 100 + o.chips * 0.2;
        if (!best || s > best.s) best = { t: o, s: s };
      }
      return best ? best.t : null;
    }
    function planDisruptValue() {
      const cands = [];
      if (has('seal')) { const sv = sealTarget(e, p, rnd); if (sv) cands.push({ kind: 'seal', score: sv.v, sv: sv }); }
      if (has('dreamfog')) { const ft = fogTarget(); if (ft) cands.push({ kind: 'dreamfog', score: 4.1, t: ft }); }
      if (has('blindfold')) { const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'invested' }); if (t) cands.push({ kind: 'blindfold', score: 3.4, t: t }); }
      /* v1.21 枪口逼牌: 逼投入最深者亮牌 (信息+压迫双收益) 3.9; 以柔克刚:
       * 压剩余威胁最大者的加注权 (拆其进攻节奏) 3.6 — 与既有干扰同池仲裁 */
      if (has('forceplay')) { const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'invested' }); if (t) cands.push({ kind: 'forceplay', score: 3.9, t: t }); }
      if (has('softpower')) { const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'threat' }); if (t) cands.push({ kind: 'softpower', score: 3.6, t: t }); }
      /* v1.21 第二批干扰同池仲裁: 赶尽杀绝 3.8 (封退路, 挑投入最深者 — 他越陷越深越不舍得弃);
       * 请君入瓮 3.7 (只在翻前/翻牌设局 — 转牌设的局在河牌没有技能街, 永远触发不了; 挑剩余威胁最大者);
       * 雾里看花 3.5 (需公共牌; 挑投入最深者, 把对他最关键的一张公共牌换成一张废牌假面) */
      if (has('ruthless')) { const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'invested' }); if (t) cands.push({ kind: 'ruthless', score: 3.8, t: t }); }
      if (has('trap') && street <= 1) { const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'threat' }); if (t) cands.push({ kind: 'trap', score: 3.7, t: t }); }
      if (has('fogview') && e.board.length) {
        const t = pickTarget(e, p, rnd, { cls: 'disrupt', base: 'invested' });
        if (t) {
          let bi = 0;
          for (let i = 1; i < e.board.length; i++) if (e.board[i].rank > e.board[bi].rank) bi = i;
          const suitsOnBoard = {};
          for (const b of e.board) suitsOnBoard[b.suit] = true;
          const fakeSuit = ['s', 'h', 'd', 'c'].find(s => !suitsOnBoard[s]) || e.board[bi].suit;
          cands.push({ kind: 'fogview', score: 3.5, t: t, fog: { boardIdx: bi, fakeRank: 2, fakeSuit: fakeSuit } });
        }
      }
      if (!cands.length) return null;
      cands.sort((a, b) => b.score - a.score);
      const top = cands[0];
      if (top.kind === 'seal' && street === 0 && offsetLive) {
        const holders = e.activePlayers().filter(x => E.ROLES[x.role].skills.indexOf(top.sv.skillKey) >= 0).length;
        const fog = cands.find(c => c.kind === 'dreamfog');
        if (holders <= 1 && fog && rnd() < 0.7) return { type: 'dreamfog', targetId: fog.t.id };
      }
      /* 按分数顺序逐个尝试: 高分技能的概率门没过, 同街改试下一候选
       * (本街技能位只有一个, 浪费掉比用次优技能更亏) —— 全组统一规则 */
      for (const c of cands) {
        if (c.kind === 'seal') {
          if (roll(0.85, 0.92, 0.95)) return { type: 'seal', targetId: c.sv.targetId, skillKey: c.sv.skillKey };
        } else if (c.kind === 'dreamfog') {
          if (rnd() < 0.93) return { type: 'dreamfog', targetId: c.t.id };
        } else if (c.kind === 'forceplay') {
          if (roll(0.60, 0.90, 0.90)) return { type: 'forceplay', targetId: c.t.id };
        } else if (c.kind === 'softpower') {
          if (roll(0.55, 0.85, 0.90)) return { type: 'softpower', targetId: c.t.id };
        } else if (c.kind === 'ruthless') {
          if (roll(0.55, 0.85, 0.90)) return { type: 'ruthless', targetId: c.t.id };
        } else if (c.kind === 'trap') {
          if (roll(0.60, 0.85, 0)) return { type: 'trap', targetId: c.t.id };
        } else if (c.kind === 'fogview') {
          if (roll(0, 0.80, 0.85)) return { type: 'fogview', targetId: c.t.id, boardIdx: c.fog.boardIdx, fakeRank: c.fog.fakeRank, fakeSuit: c.fog.fakeSuit };
        } else if (roll(0.50, 0.92, 0.92)) {
          return { type: 'blindfold', targetId: c.t.id, slot: ri(rnd, 2) };
        }
      }
      return null;
    }

    /* ---- 核心技能 ---- */
    function planSwap() {
      if (!(eq < 0.72 || street === 2)) return null;
      let pr = street === 2 ? 0.92 : 0.93;
      if (offsetLive && street < 2) pr *= 0.85; // 偏移未用: 换牌可能被偏走, 价值打折 (最后一街不再让)
      if (rnd() >= pr) return null;
      /* 优先打本人情报确认过大牌的目标 (情报条目带 rank 即点数情报);
       * 目标若正凝视着我, 换牌必落空, 改挑别人, 不白白消耗 */
      const intelHit = (p.intel || []).find(i => !i.stale && i.rank != null && i.rank >= 11 &&
        canTarget(e, p, e.player(i.targetId)));
      if (intelHit && !(p.staredBy && p.staredBy[intelHit.targetId])) {
        return { type: 'swap', mySlot: worstSlot(p), targetId: intelHit.targetId, targetSlot: intelHit.slot };
      }
      const t = pickTarget(e, p, rnd, { cls: 'manip', base: 'invested' });
      return t ? { type: 'swap', mySlot: worstSlot(p), targetId: t.id, targetSlot: ri(rnd, 2) } : null;
    }
    function planForgeAct() {
      const plan = planForge(e, p, rnd);
      return plan ? { type: 'forge', slot: plan.slot, newRank: plan.newRank } : null;
    }
    function planRedraw() {
      if ((eq < 0.42 || p.hole[worstSlot(p)].rank <= 7) && rnd() < 0.85) return { type: 'redraw', slot: worstSlot(p) };
      if (eq < 0.5 && rnd() < 0.75) return { type: 'redraw', slot: worstSlot(p) };
      return null;
    }
    function planShuffle() {
      let pr = street === 2 ? 0.7 : street === 0 ? 0.45 : 0.55;
      /* 桌上有未用的「依赖牌堆顺序」情报技能 (deckPeek) 时, 洗牌能洗乱
       * 其标记落点, 价值上调 —— 由属性推导, 对任何洗牌持有者生效 */
      if (anyOppSkill(e, p, k => SKILL_KB[k] && SKILL_KB[k].deckPeek)) pr += 0.15;
      return rnd() < pr ? { type: 'shuffle' } : null;
    }
    function planBoardswap() {
      if (e.board.length < 3 || rnd() >= 0.88) return null;
      const bs = bestBoardSwap(e, p, rnd);
      if (bs.idx >= 0 && (eq < 0.75 || street === 2)) return { type: 'boardswap', boardIdx: bs.idx };
      /* 最后一街且牌面实在差: 换掉最拖后腿的一张碰运气 */
      if (bs.worstIdx >= 0 && street === 2 && eq < 0.5 && rnd() < 0.5) return { type: 'boardswap', boardIdx: bs.worstIdx };
      return null;
    }
    function planRecycle() {
      if (street < 1) return null;
      const uid = bestRecycle(e, p);
      if (uid != null && rnd() < 0.95) return { type: 'recycle', cardUid: uid };
      if (uid == null && rnd() < 0.8) {
        const pool = discardPoolOf(e);
        if (pool.length) {
          let top = pool[0];
          for (const c of pool) if (c.rank > top.rank) top = c;
          return { type: 'recycle', cardUid: top.uid };
        }
      }
      return null;
    }
    function borrowLegs() {
      const legs = [];
      for (const o of e.activePlayers()) {
        if (!canTarget(e, p, o)) continue;
        if (p.staredBy && p.staredBy[o.id]) continue; // 被凝视的腿必落空
        let s = o.totalInvested * 2 + o.chips * 0.3;
        s *= defenseFactorFor(o, 'manip'); // v4 口径为对口防御一律 ×0.35; v6·ctr 按防御种类分后果
        if (hasDeflect(o)) s *= 0.5;                            // 改指被动可能把一腿弹飞
        s *= 0.85 + rnd() * 0.3;
        legs.push({ o: o, s: s });
      }
      legs.sort((a, b) => b.s - a.s);
      return legs;
    }
    function planBorrowknife() {
      if (!roll(0.45, 0.90, 0.90)) return null;
      const legs = borrowLegs();
      if (legs.length < 2) return null;
      return { type: 'borrowknife', targetId: legs[0].o.id, slot: ri(rnd, 2), target2Id: legs[1].o.id, slot2: ri(rnd, 2) };
    }

    /* ---- 兜底参数生成 (转牌街整手还没用过任何技能时强制打出一张) ---- */
    function forcedAction(k) {
      const tC = pickTarget(e, p, rnd, { cls: 'info', base: 'chips' }) || randTarget(e, p, rnd);
      switch (k) {
        case 'listen': case 'markeye':
          return tC ? { type: k, targetId: tC.id, slot: ri(rnd, 2) } : null;
        case 'observe':
          return tC ? { type: 'observe', targetId: tC.id } : null;
        case 'peek': return { type: 'peek' };
        case 'prophecy': return { type: 'prophecy', pos: 'river' };
        case 'stealseq': return { type: 'stealseq' };
        case 'intuition': return tC ? { type: 'intuition', targetId: tC.id } : null;
        case 'snipe': {
          if (e.board.length) {
            let bi = 0;
            for (let i = 1; i < e.board.length; i++) if (e.board[i].rank > e.board[bi].rank) bi = i;
            return { type: 'snipe', cardUid: e.board[bi].uid };
          }
          return { type: 'snipe', cardUid: p.hole[p.hole[0].rank >= p.hole[1].rank ? 0 : 1].uid };
        }
        case 'forceplay': return tC ? { type: 'forceplay', targetId: tC.id } : null;
        case 'softpower': return tC ? { type: 'softpower', targetId: tC.id } : null;
        case 'pierce': return tC ? { type: 'pierce', targetId: tC.id } : null;
        case 'ruthless': return tC ? { type: 'ruthless', targetId: tC.id } : null;
        case 'trap': return street <= 1 && tC ? { type: 'trap', targetId: tC.id } : null;
        case 'fogview': {
          if (!e.board.length || !tC) return null;
          let bi = 0;
          for (let i = 1; i < e.board.length; i++) if (e.board[i].rank > e.board[bi].rank) bi = i;
          return { type: 'fogview', targetId: tC.id, boardIdx: bi, fakeRank: 2, fakeSuit: e.board[bi].suit };
        }
        case 'resonance': return e.board.length ? { type: 'resonance', boardIdx: 0 } : null;
        case 'peeksneak': { const pp = planPeeksneak(); return pp || { type: 'peeksneak', swap: false }; }
        case 'ferrypath': return { type: 'ferrypath' };
        case 'impersonate': return tC ? { type: 'impersonate', targetId: tC.id } : null;
        case 'bluffbet': return { type: 'bluffbet' };
        case 'scrapflip': return discardPoolOf(e).length ? { type: 'scrapflip', slot: worstSlot(p) } : null;
        case 'transplant': {
          const tp = planTransplant();
          if (tp) return tp;
          return e.board.length ? { type: 'transplant', slot: worstSlot(p), boardIdx: 0 } : null;
        }
        case 'dreamfog': return tC ? { type: 'dreamfog', targetId: tC.id } : null;
        case 'seal': { const sv = sealTarget(e, p, rnd); return sv ? { type: 'seal', targetId: sv.targetId, skillKey: sv.skillKey } : null; }
        case 'blindfold': return tC ? { type: 'blindfold', targetId: tC.id, slot: ri(rnd, 2) } : null;
        case 'hypnosis': { const t = mostThreatening(e, p); return t ? { type: 'hypnosis', targetId: t.id } : null; }
        case 'deathstare': { const t = mostThreatening(e, p); return t ? { type: 'deathstare', targetId: t.id } : null; }
        case 'swap': {
          const t = pickTarget(e, p, rnd, { cls: 'manip', base: 'chips' }) || randTarget(e, p, rnd);
          return t ? { type: 'swap', mySlot: worstSlot(p), targetId: t.id, targetSlot: ri(rnd, 2) } : null;
        }
        case 'forge': { const f = bestForge(e, p); return f ? { type: 'forge', slot: f.slot, newRank: f.newRank } : null; }
        case 'redraw': return { type: 'redraw', slot: worstSlot(p) };
        case 'shuffle': return { type: 'shuffle' };
        case 'boardswap': {
          const bs = bestBoardSwap(e, p, rnd);
          if (bs.idx >= 0) return { type: 'boardswap', boardIdx: bs.idx };
          return bs.worstIdx >= 0 ? { type: 'boardswap', boardIdx: bs.worstIdx } : null;
        }
        case 'recycle': { const uid = bestRecycle(e, p); return uid != null ? { type: 'recycle', cardUid: uid } : null; }
        case 'borrowknife': {
          const legs = borrowLegs();
          return legs.length >= 2 ? { type: 'borrowknife', targetId: legs[0].o.id, slot: ri(rnd, 2), target2Id: legs[1].o.id, slot2: ri(rnd, 2) } : null;
        }
      }
      return null;
    }

    /* ---- 主流程: 按属性推导的组序依次尝试 ---- */
    if (has('impersonate')) { const a = planImpersonate(); if (a) return a; }
    if (has('hypnosis')) { const a = planHypnosis(); if (a) return a; }
    if (has('deathstare')) { const a = planDeathstare(); if (a) return a; }
    if (has('listen')) { const a = planListen(); if (a) return a; }
    if (has('markeye')) { const a = planMarkeye(); if (a) return a; }
    if (has('intuition')) { const a = planIntuition(); if (a) return a; }
    if (has('pierce')) { const a = planPierce(); if (a) return a; }
    if (has('stealseq')) { const a = planStealseq(); if (a) return a; }
    if (has('peeksneak')) { const a = planPeeksneak(); if (a) return a; }
    if (has('snipe')) { const a = planSnipe(); if (a) return a; }
    if (has('peek')) { const a = planPeek(); if (a) return a; }
    if (has('prophecy')) { const a = planProphecy(); if (a) return a; }
    if (has('resonance')) { const a = planResonance(); if (a) return a; }
    if (has('bluffbet')) { const a = planBluffbet(); if (a) return a; }
    { const a = planDisruptValue(); if (a) return a; }
    if (has('recycle')) { const a = planRecycle(); if (a) return a; }
    if (has('swap')) { const a = planSwap(); if (a) return a; }
    if (has('forge')) { const a = planForgeAct(); if (a) return a; }
    if (has('redraw')) { const a = planRedraw(); if (a) return a; }
    if (has('boardswap')) { const a = planBoardswap(); if (a) return a; }
    if (has('transplant')) { const a = planTransplant(); if (a) return a; }
    if (has('scrapflip')) { const a = planScrapflip(); if (a) return a; }
    if (has('borrowknife')) { const a = planBorrowknife(); if (a) return a; }
    if (has('ferrypath')) { const a = planFerrypath(); if (a) return a; }
    if (has('shuffle')) { const a = planShuffle(); if (a) return a; }
    if (has('observe')) { const a = planObserve(); if (a) return a; }

    /* v6·hor: 技能街预算规划——剩余未用主动技能数 > 本街之后剩余的技能
     * 街数时, 本街必须打出一张, 否则必有技能烂在手里 (未用技能的期望
     * 恒为 0)。只强迫「概率门」技能 (情报/干扰/换底/洗牌/回收/借刀),
     * EV 门技能 (换牌/造牌/换景) 的不出手是估值结论, 不被预算推翻。 */
    if (F_HOR && mine.length > (2 - street)) {
      const border = ['hypnosis', 'deathstare', 'listen', 'markeye', 'intuition', 'stealseq', 'snipe', 'peek', 'prophecy',
        'seal', 'dreamfog', 'blindfold', 'forceplay', 'softpower', 'recycle', 'redraw', 'borrowknife', 'shuffle', 'observe',
        'pierce', 'resonance', 'peeksneak', 'ferrypath', 'impersonate', 'bluffbet', 'ruthless', 'trap', 'fogview', 'scrapflip'];
      for (const k of border) {
        if (!has(k)) continue;
        const a = forcedAction(k);
        if (a) return a;
      }
    }

    /* 兜底: 转牌街 (最后一个技能街) 本手还没用过任何技能时强制打出一张 */
    if (street === 2 && usedCount(p) === 0) {
      const order = ['hypnosis', 'deathstare', 'listen', 'markeye', 'intuition', 'stealseq', 'snipe', 'peek', 'prophecy',
        'seal', 'dreamfog', 'blindfold', 'forceplay', 'softpower', 'recycle', 'swap', 'forge', 'redraw',
        'boardswap', 'transplant', 'borrowknife', 'shuffle', 'observe',
        'pierce', 'resonance', 'peeksneak', 'ferrypath', 'impersonate', 'bluffbet', 'ruthless', 'trap', 'fogview', 'scrapflip'];
      for (const k of order) {
        if (!has(k)) continue;
        const a = forcedAction(k);
        if (a) return a;
      }
    }
    return null;
  }

  /* aiSkill 入口: 先按通用框架规划主动技能; v6·def2 开启时再把防御
   * 作为同街候选并入统一 EV 比较 (见 maybeDefenseSkill), 胜出则改投
   * 防御。def2 关闭时与 v4 入口行为完全一致。 */
  function aiSkill(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    const act = aiSkillPlan(Eng, e, id, rnd);
    if (!F_DEF2) return act;
    const p = e.player(id);
    if (!p || p.folded) return act;
    return maybeDefenseSkill(e, p, act) || act;
  }

  /* ---------- 将计就计待决: true=保留换来的牌, false=换回原牌 (按牌力/权益比较) ---------- */
  function aiChoice(Eng, e, id, rnd) {
    const p = e.player(id);
    if (!p || !p.pendingChoice) return true;
    const pc = p.pendingChoice;
    const o = e.player(pc.otherId);
    if (!o || !o.hole[pc.otherSlot]) return true;
    const back = p.hole.map((c, i) => i === pc.mySlot ? o.hole[pc.otherSlot] : c);
    if (e.board.length >= 3) {
      const sCur = E.evaluate7([...p.hole, ...e.board]);
      const sBack = E.evaluate7([...back, ...e.board]);
      return cmpScore(sBack, sCur) > 0 ? false : true;
    }
    const sum = h => h[0].rank + h[1].rank + (h[0].rank === h[1].rank ? 20 : 0) + (h[0].suit === h[1].suit ? 2 : 0);
    return sum(back) > sum(p.hole) ? false : true;
  }

  /* ---------- v1.21 枪口逼牌待决: 自选亮哪一张 — 按「泄露最少」挑牌:
   * 点数低、不与公共牌成对、不与另一张同花 (少给同花信息)、非高张优先 ---------- */
  function aiReveal(Eng, e, id, rnd) {
    const p = e.player(id);
    if (!p || !p.pendingReveal || p.hole.length < 2) return 0;
    const leak = (c, other) => c.rank
      + (e.board.some(b => b.rank === c.rank) ? 8 : 0)
      + (c.suit === other.suit ? 2 : 0)
      + (c.rank >= 11 ? 2 : 0);
    return leak(p.hole[0], p.hole[1]) <= leak(p.hole[1], p.hole[0]) ? 0 : 1;
  }

  /* ---------- 全员共享下注大脑 (v4: 九人同脑, 零角色分支) ----------
   * 范围化权益 (equityPro) + 对手建模画像调制 (粘人少诈唬多价值/易弃多偷池/
   * 激进收紧跟注) + 位置感知持续下注 + 下注尺度分档 + SPR 规划 + 跟注纪律。
   * 九名 AI 共用同一函数与同一参数; 差异只来自各自的对手模型样本与牌局状态。
   * 造牌被抓折损段对"本人名下有造牌在局内"的任何玩家通用生效 (状态驱动:
   * 以引擎的 forgedBy 责任标记为准, 与持有者是谁无关)。 */
  function aiBetPro(e, p, rnd) {
    omObserve(e, p);
    const call = e.callAmount(p.id);
    const pot = e.potTotal();
    const stack = p.chips;
    const maxTo = p.streetBet + stack;
    const minTo = e.minRaiseTo();
    const street = e.street;
    const opps = e.activePlayers().filter(x => x.id !== p.id);
    const oppsN = opps.length;
    const s = omStore(e, p.id);
    const field = omField(s, opps);
    const eq = equityPro(e, p, rnd, 0, { range: true });
    /* 造牌风险折损: 本人造的牌只要还在局内 (自己或别人手里), 摊牌被抓
     * 判负的风险就由本人承担; 河牌跟注=必到摊牌, 折损全额计入。 */
    let catchP = 0;
    for (const x of e.activePlayers()) for (const c of x.hole) {
      if (c.forgedBy === p.id) catchP = Math.max(catchP, forgeRiskLive(e, p, c));
    }
    const psd = street >= 3 ? 1 : showdownProb(e, p);
    const eqEff = eq * (1 - catchP * psd);
    const late = lateness(e, p);
    const draws = drawInfo(e, p);
    const hasDraw = draws.flushDraw || draws.straightDraw;
    const investedFrac = p.totalInvested / Math.max(1, p.totalInvested + stack);
    const spr = stack / Math.max(1, pot);
    const bluffScale = Math.max(0, Math.min(1.8, (field.foldR - 0.30) * 3)) * (field.wtsd > 0.45 ? 0.35 : 1);

    function rawRaise(targetTo) {
      if (p.noRaiseStreet === e.street) return null; // v1.21 以柔克刚: 本街被压制不可加注 (引擎同口径拒绝, 决策层先行规避)
      if (maxTo < minTo) return null;
      const amt = Math.max(minTo, Math.min(maxTo, Math.round(targetTo)));
      return { type: 'raise', amount: amt };
    }
    function tryRaise(targetTo) {
      const r = rawRaise(targetTo);
      if (!r) return null;
      const amt = r.amount;
      if (amt >= maxTo && eqEff < 0.92 && maxTo > pot * 4) return null;
      if (amt > maxTo * 0.45 && eqEff < 0.88) return null;
      if (investedFrac > 0.35 && eqEff < 0.93) return null;
      if (investedFrac > 0.15 && amt > maxTo * 0.3 && eqEff < 0.88) return null;
      if (catchP >= 0.3 && investedFrac > 0.3 && eqEff < 0.9) return null; // 造牌在身: 不主动把池子做大
      return r;
    }

    /* 必然被抓: 摊牌必判负, 只剩把所有人打跑或止损 */
    if (catchP >= 0.99) {
      if (call === 0) {
        if (oppsN <= 3 && field.foldR > 0.42 && rnd() < 0.75) {
          const r = rawRaise(e.currentBet + Math.max(e.bigBlind, pot * 0.6));
          if (r) return r;
        }
        return { type: 'check' };
      }
      if (oppsN <= 2 && field.foldR > 0.55 && rnd() < 0.4) {
        const r = rawRaise(e.currentBet + Math.max(call * 2, pot * 0.8));
        if (r) return r;
      }
      return { type: 'fold' };
    }

    if (call === 0) {
      if (street === 0) {
        const fair = 1 / (oppsN + 1);
        if (eq >= fair + (late > 0.6 ? 0.09 : 0.16)) {
          const r = tryRaise(e.bigBlind * 3);
          if (r) return r;
        }
        return { type: 'check' };
      }
      /* 持续下注: 翻前是我加注的, 翻牌圈主动续攻 (干面高频/湿面挑牌) */
      if (street === 1 && s.cur && s.cur.myRaisedPreflop && oppsN <= 3 && eqEff < 0.62) {
        const suitCount = {};
        for (const c of e.board) suitCount[c.suit] = (suitCount[c.suit] || 0) + 1;
        const wetSuit = Math.max(...Object.values(suitCount)) >= 3;
        const rs = e.board.map(c => c.rank).sort((a, b) => a - b);
        const connected = (rs[1] - rs[0] <= 2) || (rs[2] - rs[1] <= 2);
        const dry = !wetSuit && !connected;
        const cbScale = Math.max(0, Math.min(1.6, (field.foldR1 - 0.25) * 2.2)); // 按翻牌专属弃牌率缩放持续下注
        if ((dry && rnd() < 0.7 * (0.3 + 0.7 * Math.min(1, cbScale))) || (hasDraw && rnd() < 0.5 * (0.35 + 0.65 * Math.min(1, cbScale)))) {
          const r = tryRaise(e.currentBet + Math.max(e.bigBlind, pot * 0.55));
          if (r) return r;
        }
      }
      /* 造牌在身且被抓风险不低: 倾向于现在就用下注结束战斗 (无摊牌无判定) */
      if (catchP >= 0.3 && field.foldR > 0.5 && oppsN <= 3 && rnd() < 0.5) {
        const r = tryRaise(e.currentBet + Math.max(e.bigBlind, pot * 0.6));
        if (r) return r;
      }
      const vt = 0.50 + 0.025 * oppsN + (street === 3 ? 0.03 : 0) - (field.wtsd > 0.42 ? 0.04 : 0) + (street === 2 && field.wtsd > 0.35 ? 0.05 : 0);
      const sizeMul = field.wtsd > 0.45 ? 1.3 : 1; // 对跟注站: 价值下注打得更肥
      if (eqEff >= vt + 0.15) { const r = tryRaise(e.currentBet + Math.max(e.bigBlind, pot * (eqEff >= 0.86 ? 1.6 : 0.9) * sizeMul)); if (r) return r; }
      if (eqEff >= vt) { const r = tryRaise(e.currentBet + Math.max(e.bigBlind, pot * (street === 3 ? 0.55 : 0.6) * sizeMul)); if (r && rnd() < 0.85) return r; }
      if (hasDraw && street < 3 && eqEff >= 0.30 && rnd() < 0.28 * (0.5 + 0.5 * bluffScale)) {
        const r = tryRaise(e.currentBet + Math.max(e.bigBlind, pot * 0.65)); if (r) return r;
      }
      if (eqEff < 0.32 && (late > 0.6 || oppsN <= 2) && rnd() < 0.10 * bluffScale) {
        const r = tryRaise(e.currentBet + Math.max(e.bigBlind, pot * 0.55)); if (r) return r;
      }
      return { type: 'check' };
    }

    /* ---- 面对下注 ---- */
    if (street === 0 && e.currentBet <= e.bigBlind) {
      const fair = 1 / (oppsN + 1);
      const openThresh = fair + (late > 0.6 ? 0.06 : 0.125) - (field.foldR > 0.52 ? 0.035 : 0);
      if (eq >= openThresh + 0.14) { const r = tryRaise(e.bigBlind * 4); if (r) return r; }
      if (eq >= openThresh) { const r = tryRaise(e.bigBlind * 3); if (r) return r; }
      if (call <= e.bigBlind && eq >= fair + 0.075 && (late > 0.4 || p.streetBet > 0)) return { type: 'call' };
      if (p.streetBet > 0 && call <= e.bigBlind && eq >= fair - 0.03) return { type: 'call' };
      return { type: 'fold' };
    }
    /* 翻前面对加注: 教科书纪律——继续范围必须明显强于赔率, 3bet 只用强权益,
     * 面对 3bet 只用接近坚果的权益 4bet/跟注, 不为已经投入的盲注恋战。
     * 下注者位置修正: 前位加注范围更紧 (继续更严), 后位加注范围更宽 (可剥削) */
    if (street === 0 && e.currentBet > e.bigBlind) {
      const potOdds0 = call / (pot + call);
      const lvl = e.currentBet / e.bigBlind;
      let bettorLate = 0.5;
      for (const o of opps) if (o.streetBet === e.currentBet && !o.folded) { bettorLate = lateness(e, o); break; }
      const posAdj = bettorLate < 0.35 ? 0.06 : (bettorLate > 0.65 ? -0.04 : 0);
      if (lvl >= 6.5) {
        if (eq >= 0.68 + posAdj) { const r = tryRaise(e.currentBet * 2.4); if (r) return r; }
        if (eq >= 0.55 + potOdds0 * 0.3 + posAdj) return { type: 'call' };
        return { type: 'fold' };
      }
      let tt = (lvl <= 3.5 && late > 0.55 ? (field.foldR > 0.55 ? 0.54 : 0.565) : 0.60) + posAdj;
      if (bettorLate > 0.65 && p.streetBet > 0 && lvl <= 3.5) tt = Math.min(tt, 0.47); // 盲位再偷: 后位开局者面对 3bet 的弃牌率极高
      if (eq >= tt) { const r = tryRaise(e.currentBet * 3); if (r) return r; }
      const need = potOdds0 + 0.09 + (late < 0.4 ? 0.03 : 0) + (late < 0.35 && p.streetBet === 0 ? 0.05 : 0) - (p.streetBet > 0 ? 0.03 : 0) + posAdj;
      if (eq >= need) return { type: 'call' };
      return { type: 'fold' };
    }
    const potOdds = call / (pot + call);
    const eqBet = eqEff - Math.min(street === 3 ? 0.26 : 0.20, 0.05 + (e.currentBet > pot ? 0.07 : 0) + (call > stack * 0.15 ? 0.04 : 0) + (call > pot * 0.5 ? 0.04 : 0) + (street === 3 ? 0.04 : 0));
    const raiseWar = e.currentBet > pot;
    /* 价值加注 (对激进场偶尔用跟注设套, 不把对方吓跑) */
    if (eqBet >= (raiseWar ? 0.86 : 0.74) && rnd() < 0.85) {
      if (!(eqBet >= 0.9 && field.aggR > 0.5 && rnd() < 0.3)) {
        const r = tryRaise(e.currentBet + Math.max(call, pot * 0.75));
        if (r) return r;
      } else {
        return { type: 'call' };
      }
    }
    if (eqBet >= 0.88) { const r = tryRaise(e.currentBet + Math.max(call, pot * 1.2)); if (r) return r; }
    if (!raiseWar && hasDraw && street > 0 && street < 3 && eqBet >= 0.33 && eqBet < 0.62 && rnd() < 0.20 * (0.5 + 0.5 * bluffScale)) {
      const r = tryRaise(e.currentBet + Math.max(call, pot * 0.6));
      if (r) return r;
    }
    /* 跟注纪律: 赔率 + SPR + 对手激进度 + 造牌风险, 不为面子跟注 */
    let margin = street === 3 ? 0.07 : (street === 2 ? 0.05 : 0.02);
    margin += late < 0.35 ? 0.02 : (late > 0.65 ? -0.01 : 0); // 位置实现率: OOP 跟注更严, IP 略松
    if (street === 2 && !hasDraw && call > pot * 0.4) margin += 0.04; // 无听牌跟大注打转牌, 多半还要在河牌弃掉: 提前收紧
    if (street === 2 && call > 0 && eqBet < 0.55) margin += 0.08;      // 河牌预报税
    else if (street === 2 && call > 0 && eqBet < 0.65) margin += 0.04;
    if (street === 1 && !hasDraw) margin += eqBet < 0.55 ? 0.06 : 0.02; // 两街承诺检验
    if (street === 3 && raiseWar) margin += 0.10;                      // 河牌被加注: 对手范围极强, 非强牌不跟
    if (street === 3 && field.wtsd < 0.2) margin += 0.04;              // 极少打到摊牌的场, 河牌下注更诚实: 抓诈唬再降频
    if (call > stack * 0.2) margin += 0.06;
    if (call > stack * 0.5) margin += 0.06;
    if (investedFrac > 0.15) margin += 0.05;
    if (hasDraw && street < 3) margin -= 0.03;
    if (spr <= 3) margin -= 0.04;                          // 短 SPR: 承诺门槛放低
    if (spr >= 8 && eqBet < 0.7) margin += 0.05;           // 深 SPR: 一对级别不打大池
    if (raiseWar) margin += 0.03 + (field.aggR > 0.5 ? 0.03 : 0); // 加注战且对手激进: 更挑
    if (catchP >= 0.3) margin += 0.08;                     // 造牌风险: 跟注要贵得多才值
    if (eqBet >= potOdds + margin) return { type: 'call' };
    if (call <= stack * 0.05 && call <= e.bigBlind && eqBet >= potOdds * 0.75 && catchP < 0.3) return { type: 'call' };
    return { type: 'fold' };
  }

  /* ---------- 下注分发: 九人统一走共享大脑 aiBetPro ---------- */
  function aiBet(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    const p = e.player(id);
    if (!p) return { type: 'fold' };
    const act = aiBetPro(e, p, rnd);
    // v1.21 赶尽杀绝: 本街被禁止弃牌 — 与真人 UI 同口径, 弃牌决策一律改走跟注/让牌 (单一收口点)
    if (act && act.type === 'fold' && p.noFoldStreet === e.street) {
      return e.callAmount(id) > 0 ? { type: 'call' } : { type: 'check' };
    }
    return act;
  }

  return { aiDefense: aiDefense, aiSkill: aiSkill, aiBet: aiBet, aiChoice: aiChoice, aiReveal: aiReveal, estimateStrength: estimateStrength, bestForge: bestForge, bestRecycle: bestRecycle, discardPoolOf: discardPoolOf, equity: equity, equityAx: equityPro, equityPro: equityPro, planForge: planForge, __evalFast7: evalFast7 };
});
