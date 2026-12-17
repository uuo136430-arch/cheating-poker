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
    dajun: { name: '大军', title: '赌侠·特异功能干扰型', skills: ['hypnosis', 'blindfold', 'aegis'] },
    haitang: { name: '海棠', title: '赌神2·枪手型', skills: ['snipe', 'forceplay', 'killerinstinct'] },
    azhen: { name: '阿珍', title: '赌神·读人型', skills: ['intuition', 'softpower', 'stillness'] },
    fangzi: { name: '川岛芳子', title: '赌侠2·间谍型', skills: ['stealseq', 'transplant', 'counterintel'] },
    chouxiaochi: { name: '仇笑痴', title: '赌神2·枭雄型', skills: ['pierce', 'ruthless', 'vindictive'] },
    housaiyin: { name: '侯赛因', title: '赌侠·设局型', skills: ['trap', 'turnhost', 'ferrypath'] },
    huagulong: { name: '化骨龙', title: '赌侠1999·市井型', skills: ['scrapflip', 'peeksneak', 'scoundrel'] },
    rumeng: { name: '如梦', title: '赌侠2·双生型', skills: ['fogview', 'swapdream', 'resonance'] }
  };
  /* 结算层级 (v1.8/v1.9): L1 牌堆层 → L2 信息层 → L3 干扰层 → L4 自身层 → L5 交互层 → L6 证据刷新。
   * 梦境干扰的延迟标记、催眠术的恍惚标记都在信息层结算前由预处理挂上 (见 _resolveSkills);
   * 催眠的目标偏移在各层分发时处理; 狗屎运改指在目标防御判定之前处理 (见 _luckChain)。 */
  const SKILLS = {
    listen: { name: '听声辨点', role: 'gaojin', kind: 'active', layer: 2, power: 3, desc: '获知指定对手一张底牌的点数(不知花色),暗中进行,对方无从察觉(其感知型防御如千术预警仍按自身规则察觉)' },
    swap: { name: '瞬间换牌', role: 'gaojin', kind: 'active', layer: 5, power: 4, desc: '自己一张底牌与指定对手一张底牌精准交换,双方立刻看到新牌;涉及牌位本阶段锁定' },
    warning: { name: '千术预警', role: 'gaojin', kind: 'defense', power: 2, desc: '防御·每手1次:本阶段指向自己的技能发动时获知发动者+技能名,效果照常生效' },
    peek: { name: '透视眼', role: 'axing', kind: 'active', layer: 2, power: 3, desc: '查看下一张公共牌的完整牌面,仅自己可见' },
    forge: { name: '搓牌变牌', role: 'axing', kind: 'active', layer: 4, power: 4, desc: '把自己一张底牌改为任意点数(花色不变),带责任标记;重复牌一旦被他人掌握,荷官当场判罚强制弃牌并损失已投入筹码,摊牌重复亦判负' },
    mindshield: { name: '意念对抗', role: 'axing', kind: 'defense', power: 2, desc: '防御·每手1次:抵消本阶段第一个指向自己的操控技能,发动者立刻收到失败通知;不挡侦查' },
    redraw: { name: '飞牌换底', role: 'xiaodao', kind: 'active', layer: 1, power: 3, desc: '自己一张底牌回牌堆洗入,抽牌堆顶1张为新底牌(随机)' },
    shuffle: { name: '控牌洗牌', role: 'xiaodao', kind: 'active', layer: 1, power: 3, desc: '牌堆顶3张随机重排(他人此前窃得的牌序情报随之过期);洗完后只有你知道新的顶牌是哪一张' },
    counter: { name: '暗中反制', role: 'xiaodao', kind: 'defense', power: 3, desc: '防御·每手1次:秘密抵消第一个指向自己的操控技能并给发动者假成功反馈,本下注轮结束时揭晓' },
    boardswap: { name: '魔术换景', role: 'shiyijian', kind: 'active', layer: 1, power: 4, desc: '公开表演:把一张指定的已发公共牌与牌堆顶交换,被换下的公共牌进弃牌堆;换上来的牌是正常牌(无造牌标记)。翻前无公共牌时不可用' },
    prophecy: { name: '预言标记', role: 'shiyijian', kind: 'active', layer: 2, power: 3, desc: '选「转牌」或「河牌」,立即获知该位置将发出的牌的完整牌面。注意:标记的是那张牌本身,不是位置——之后牌堆顺序被改变时,情报仍指那张牌(它最终可能不在所选位置发出)' },
    misdirect: { name: '障眼遁术', role: 'shiyijian', kind: 'defense', power: 2, desc: '防御·每手1次:本阶段第一个指向自己的操控技能不被抵消,而是被转移到牌堆(对方实际与牌堆顶完成交换,反馈与真成功完全相同,无从察觉);街末私下告知你已触发(不告知对方技能名)' },
    markeye: { name: '记号眼', role: 'chenjincheng', kind: 'active', layer: 2, power: 2, desc: '看指定对手一张底牌的花色(只有花色),对方无从察觉(感知型防御除外);情报过期规则同听声辨点(牌被换走即作废)' },
    borrowknife: { name: '借刀换牌', role: 'chenjincheng', kind: 'active', layer: 5, power: 4, desc: '限3人及以上对局:指定另外两名玩家各出一张底牌互换,自己不参与。任一侧防御成功阻挡则整次交换失败(只告知你失败,不说是哪侧挡的)' },
    counterplay: { name: '将计就计', role: 'chenjincheng', kind: 'defense', power: 3, desc: '防御·每手1次:本街被换牌类技能命中时不抵消,换牌照常发生;轮到你下注行动前,你可二选一:保留换来的牌/换回原牌(只有你自己知道);未选择或先弃牌则默认保留' },
    dreamfog: { name: '梦境干扰', role: 'qimeng', kind: 'active', layer: 3, power: 4, desc: '干扰类:指定一名对手,他本街通过自己信息类技能(听声/透视/预言/记号/观察/直觉/牌序等)获得的结果延迟到他完成本街下注行动后才送达;他只会察觉「一阵恍惚、情报被延迟」,不知是谁所为' },
    seal: { name: '飞针封穴', role: 'qimeng', kind: 'active', layer: 3, power: 3, desc: '干扰类·公开动作:选一名对手及其一个尚未使用的技能,封印至本手结束(全桌可见)。只能封未使用的技能,本街已提交的防御=已使用,不可封' },
    decoy: { name: '替身娃娃', role: 'qimeng', kind: 'defense', power: 2, desc: '防御·每手1次:本街第一个指向自己的信息类技能(听声辨点/记号眼/观察入微/直觉感应/一眼穿心)返回伪造结果,侦查者无从察觉;街末私下告知你已触发(不告知对方技能名)。对操控类无效' },
    observe: { name: '观察入微', role: 'longwu', kind: 'active', layer: 2, power: 3, desc: '获知指定对手本手至今已使用过的技能清单(名称列表),仅自己可见;本街尚未结算的技能不在清单内(清单截至本街信息层结算时点)。这是唯一能合法获知他人技能使用情况的通道' },
    deathstare: { name: '死亡凝视', role: 'longwu', kind: 'active', layer: 3, power: 3, desc: '干扰类·公开:选一名对手并公开宣布,本街内该对手指向你的操控类技能在结算时自动落空(技能视为已消耗,对方结算后私下收到通知)。不影响他打别人,不影响信息/干扰类' },
    bodyshield: { name: '以身挡牌', role: 'longwu', kind: 'defense', power: 3, desc: '防御·每手1次:抵消本街第一个指向自己的操控技能(发动者收到被抵消通知),且发动者在本手剩余时间里不能再指向你使用任何技能(提交时被引擎拒绝并私下提示他)' },
    recycle: { name: '废牌回收', role: 'sanshu', kind: 'active', layer: 1, power: 3, desc: '牌堆类:查看当前弃牌堆(仅你可见,含被换下的公共牌与已弃牌玩家的底牌),从中选一张放到牌堆顶;弃牌堆为空时不可用(提交不生效)。造牌责任标记随牌,回收的牌之后被发出仍可溯源' },
    eavesdrop: { name: '耳听八方', role: 'sanshu', kind: 'passive', power: 2, desc: '被动情报(无需提交):每条街下注轮结束时,自动私下告知你该街所有弃牌中点数最大的一张(花色+点数),每街最多触发1次;该街无弃牌则不发。不受梦境干扰延迟。被动技能不可被飞针封穴封印' },
    luck: { name: '狗屎运', role: 'sanshu', kind: 'passive', power: 4, desc: '被动防御(全场唯一,无需提交、不占技能名额):本手内第一次成为信息类或操控类技能的目标时,该技能自动随机改指到另一名仍在局中的玩家(不能改指回你或原施术者;无其他合法目标则不触发),改指后按新目标正常结算(含其防御判定);施术者不会收到改指提示,你只知道技能被弹走了、不知弹给了谁。被动技能不可被飞针封穴封印' },
    hypnosis: { name: '催眠术', role: 'dajun', kind: 'active', layer: 3, power: 4, desc: '干扰类:指定一名对手,他本街提交的主动技能在结算时目标随机偏移到另一名合法目标(合法目标含你本人,可能歪打到你;技能无目标或唯一合法目标就是原目标时不偏移);对方提交后只察觉「一阵恍惚」,不知是谁所为。对被动技能(耳听八方/狗屎运)无效;对方本街没用主动技能则落空不返还' },
    blindfold: { name: '发功蒙眼', role: 'dajun', kind: 'active', layer: 3, power: 3, desc: '干扰类:指定一名对手及其一张底牌牌位,本街内他在自己的视图(HUD大牌与3D自牌)里看不见那张牌(显示为牌背),下街自动恢复;遮蔽跟牌位不跟牌——该牌位本街被换入的新牌同样看不见,而新牌他从未见过、无法凭记忆补全(对早已看过的旧牌,老手可靠记忆回想)。不影响该牌的实际结算与摊牌' },
    aegis: { name: '功力护罩', role: 'dajun', kind: 'defense', power: 2, desc: '防御·每手1次:本街内指向自己的干扰类技能全部无效(包括梦境干扰/催眠术/发功蒙眼/飞针封穴/死亡凝视/枪口逼牌/以柔克刚/赶尽杀绝/请君入瓮/雾里看花),施术者私下收到「被功力护罩挡下」;对信息类、操控类技能无效' },
    snipe: { name: '狙击标记', role: 'haitang', kind: 'active', layer: 2, power: 3, desc: '选一张你看得见的牌(任意一张已发公共牌,或你自己的一张底牌)暗中标记:本手内这张牌被技能移动后(被换走、被换下台面、被回收放回牌堆、被发出等),你都会私下获知它的新去向(每街技能结算时、发新公共牌后与下注阶段换牌后核查;同一核查点内多次移动只报最终去向);若它被造牌改写,或场上出现伪造的同名牌,你也会第一时间获知。暗中进行,被标记者无从察觉' },
    forceplay: { name: '枪口逼牌', role: 'haitang', kind: 'active', layer: 3, power: 4, desc: '干扰类·公开:指定一名对手,迫使其在本街轮到自己行动时当众亮出一张底牌(由对方自选),亮出的牌本手内全桌可见。亮牌本身不触发判罚;但若亮出的牌与他人已知的牌重复,证据照常成立、荷官照常判罚' },
    killerinstinct: { name: '杀手直觉', role: 'haitang', kind: 'passive', power: 2, desc: '被动情报(无需提交):本手内每当有玩家发动造牌类技能(搓牌变牌),你都会在该街私下收到一句「有人造牌」的警示,但不知是谁、造了什么牌。每街最多提醒一次,不受梦境干扰延迟。被动技能不可被飞针封穴封印' },
    intuition: { name: '直觉感应', role: 'azhen', kind: 'active', layer: 2, power: 3, desc: '获知指定对手底牌的结构信息:两张牌是否成对、是否同花、是否含A,三项逐项告知,不透露任何具体牌面。暗中进行,对方无从察觉(其感知型防御如千术预警仍按自身规则察觉)' },
    softpower: { name: '以柔克刚', role: 'azhen', kind: 'active', layer: 3, power: 4, desc: '干扰类:指定一名对手,本街内他不能加注(只能过牌、跟注或弃牌;全下也只能到跟注额)。他会私下获知自己本街不可加注,但不知是谁所为;全桌只会看到他这一街没有加注' },
    stillness: { name: '以静制动', role: 'azhen', kind: 'defense', power: 2, desc: '防御·每手1次:本街第一个指向自己的干扰类技能被无声抵消(发动者只知落空,不知原因);街末私下告知你发动者的身份(不告知其技能名)' },
    stealseq: { name: '窃取牌序', role: 'fangzi', kind: 'active', layer: 2, power: 3, desc: '查看牌堆顶部三张牌的完整牌面与先后顺序,仅自己可见。只是看,不改变牌序;之后牌堆若被洗动(洗牌/换底/回收/换景等改变牌堆构成与顺序的技能),情报随之过期' },
    transplant: { name: '移花接木', role: 'fangzi', kind: 'active', layer: 5, power: 4, desc: '操控类:暗中将自己一张底牌与一张已发公共牌交换——换来的公共牌成为你的底牌,你的旧底牌成为新的公共牌,全桌按新公共牌结算,无人察觉。翻前无公共牌时不可用。交换的都是真牌、不产生造牌标记;但换上台面的牌即刻公开,若它与他人已知的造牌重复,证据照常成立、荷官照常判罚' },
    counterintel: { name: '反间之计', role: 'fangzi', kind: 'defense', power: 2, desc: '防御·每手1次:本街第一个指向自己的信息类技能被无声截断——侦查者只会得到一份形态与真实结果无异的假情报,无从分辨是否被反制;街末私下告知你侦查者的身份(不告知其技能名)' },
    pierce: { name: '一眼穿心', role: 'chouxiaochi', kind: 'active', layer: 2, power: 4, desc: '获知指定对手两张底牌中点数较高一张的完整牌面(点数与花色),仅自己可见。看哪张由牌定、不可自选。暗中进行,对方无从察觉(其感知型防御仍按自身规则察觉)' },
    ruthless: { name: '赶尽杀绝', role: 'chouxiaochi', kind: 'active', layer: 3, power: 3, desc: '干扰类·公开:公开点名一名对手,本街下注阶段他不能弃牌(只能过牌、跟注、加注或全下)。全桌都看得见这句放话' },
    vindictive: { name: '睚眦必报', role: 'chouxiaochi', kind: 'defense', power: 2, desc: '防御·每手1次:本街第一个指向自己的操控类技能被抵消(发动者收到被抵消通知);街末私下告知你发动者的身份(不告知其技能名)' },
    trap: { name: '请君入瓮', role: 'housaiyin', kind: 'active', layer: 3, power: 4, desc: '干扰类·暗中设局:暗中指定一名对手设下陷阱。若该对手在下一街提交主动技能(以提交为准,被封印或结算失败也算),其技能结算后,他的一张底牌(随机)被当众亮出至本手结束;若他下一街没有提交主动技能,此局落空。设局时无人察觉,中计时全桌可见' },
    turnhost: { name: '反客为主', role: 'housaiyin', kind: 'defense', power: 3, desc: '防御·每手1次:本街第一个指向自己的操控或干扰技能不抵消、照常生效;但你私下获知发动者的身份(不告知其技能名),且本手内你对该发动者发动的技能无视其一切防御(被动狗屎运除外)' },
    ferrypath: { name: '暗度陈仓', role: 'housaiyin', kind: 'active', layer: 1, power: 2, desc: '牌堆类:将牌堆顶的一张牌移到牌堆底部,暗中进行;沉底时只有你瞥见了它——你知道被沉底的是哪张牌,他人的牌序情报随之过期' },
    scrapflip: { name: '烂牌翻身', role: 'huagulong', kind: 'active', layer: 5, power: 4, desc: '操控类:将自己一张底牌与弃牌堆中随机一张交换,换出的底牌进入弃牌堆;弃牌堆为空时不可用。换来哪张全凭运气;若换来的牌带造牌责任标记,标记随牌,日后重复被他人掌握,照常触发荷官判罚' },
    peeksneak: { name: '小偷小摸', role: 'huagulong', kind: 'active', layer: 1, power: 3, desc: '牌堆类:查看牌堆顶两张牌的完整牌面,然后可以将这两张上下交换(也可以不换),仅自己知道。此后牌堆若被洗动,情报随之过期' },
    scoundrel: { name: '死皮赖脸', role: 'huagulong', kind: 'defense', power: 2, desc: '防御·每手1次:本街第一个指向自己的干扰类技能被无声抵消(发动者只知落空,不知原因);且自此本手内指向你的干扰类技能全部无效。但作为代价,自抵消触发起,你本手内不能再使用任何主动技能' },
    fogview: { name: '雾里看花', role: 'rumeng', kind: 'active', layer: 3, power: 4, desc: '干扰类:指定一名对手与一张已发公共牌,本街内该对手在自己视图中看到的这张公共牌,会显示为你指定的任意点数与花色(仅显示层造假,实际牌面与结算不变);他无从察觉,下街自动恢复。翻前无公共牌时不可用' },
    swapdream: { name: '真假如梦', role: 'rumeng', kind: 'defense', power: 3, desc: '防御·每手1次:本街指向自己的按牌位查牌类信息技能(听声辨点、记号眼等),查到的将是一张足以乱真的假牌,而不是你的任何一张真牌:同一牌位整手内查到的假牌始终是同一张,侦查者无从察觉,彼此对照也拆穿不了;街末私下告知你已触发(不告知对方身份与技能名)。不按牌位取数的信息技能(一眼穿心、直觉感应)不受影响' },
    resonance: { name: '心有灵犀', role: 'rumeng', kind: 'active', layer: 2, power: 2, desc: '选一张已发公共牌,获知与它同点数的其余牌在牌堆中的存量与大致分布——还剩几张、位于牌堆前段/中段/后段、最近的一张距堆顶几张,仅自己可见。暗中进行,对方无从察觉' }
  };
  const STREET_NAMES = ['翻前', '翻牌', '转牌', '河牌'];
  /* v1.9 技能类别 (狗屎运改指的判定口径): info 信息类 / manip 操控类 — 只有这两类指向三叔时会被狗屎运弹开;
   * disrupt 干扰类不触发狗屎运 (但会被功力护罩拦截, 拦截名单在各技能结算处逐项判定)。 */
  const SKILL_CLASS = {
    listen: 'info', peek: 'info', prophecy: 'info', markeye: 'info', observe: 'info',
    snipe: 'info', intuition: 'info', stealseq: 'info', pierce: 'info', resonance: 'info',
    swap: 'manip', borrowknife: 'manip', transplant: 'manip', scrapflip: 'manip',
    dreamfog: 'disrupt', seal: 'disrupt', deathstare: 'disrupt', hypnosis: 'disrupt', blindfold: 'disrupt',
    forceplay: 'disrupt', softpower: 'disrupt', ruthless: 'disrupt', trap: 'disrupt', fogview: 'disrupt',
    shuffle: 'deck', boardswap: 'deck', redraw: 'self', forge: 'self', recycle: 'deck',
    ferrypath: 'deck', peeksneak: 'deck'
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
        fakeHole: null, isAI: !!p.isAI,
        // v1.8 新状态: sealed=被飞针封穴的技能(本手); lockedAttackers=被以身挡牌反锁的攻击者(本手, 记在龙五本人身上);
        // staredBy=本街对自己施放死亡凝视的玩家(记在被凝视者身上); foggedBy/foggedStreet=本街梦境干扰来源;
        // delayedIntel=被梦境干扰暂存的情报; pendingChoice=将计就计待决选择
        sealed: {}, lockedAttackers: {}, staredBy: {}, foggedBy: null, foggedStreet: -1,
        delayedIntel: [], pendingChoice: null,
        // v1.9 新状态: maskedSlots=本街被发功蒙眼遮蔽的底牌牌位 (记在被蒙眼者身上, 跟牌位不跟牌);
        // hypnotizedBy/hypnotizedStreet=本街催眠来源 (记在被催眠者身上); luckFired=狗屎运本手是否已触发
        // (内部计数, 不进任何视图); eavesdropStreet=耳听八方最近一次送达的街道 (每街最多1次)
        maskedSlots: {}, hypnotizedBy: null, hypnotizedStreet: -1, luckFired: false, eavesdropStreet: -1,
        // v1.21 新角色状态: snipeMark=狙击标记的牌 (uid/cardId/上次已知去向/伪造警示已发);
        // killerStreet=杀手直觉最近一次提醒的街道 (每街至多一次); revealedUids=被枪口逼牌
        // 亮出的底牌牌位 (本手内全桌可见); pendingReveal=待本人行动时自选要亮的牌;
        // noRaiseStreet=被以柔克刚压制不可加注的街道; defenseAttackerId=以静制动/反间之计
        // 触发时暗中记下的发动者 (街末只告知防御者本人)
        snipeMark: null, killerStreet: -1, revealedUids: {}, pendingReveal: null, noRaiseStreet: -1, defenseAttackerId: null,
        // v1.21 第二批新角色状态: noFoldStreet=被赶尽杀绝禁止弃牌的街道;
        // trapBy/trapStreet=请君入瓮陷阱 (记在被设局者身上); turnhostPierceId=反客为主摸清的
        // 发动者 (本手内对他破防); scoundrelArmed=死皮赖脸已触发 (本手干扰免疫);
        // noActiveHand=死皮赖脸代价 (本手禁主动); viewFog=雾里看花 (记在被雾者身上: 本街其
        // 视图里被雾公共牌的假面表, 按公共牌 uid 分键; 无雾为 null)
        noFoldStreet: -1,
        trapBy: null, trapStreet: -1, turnhostPierceId: null, scoundrelArmed: false, noActiveHand: false, viewFog: null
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
        p.knownExtra = []; p.fakeHole = null;
        p.sealed = {}; p.lockedAttackers = {}; p.staredBy = {}; p.foggedBy = null; p.foggedStreet = -1;
        p.delayedIntel = []; p.pendingChoice = null;
        p.maskedSlots = {}; p.hypnotizedBy = null; p.hypnotizedStreet = -1; p.luckFired = false; p.eavesdropStreet = -1;
        p.snipeMark = null; p.killerStreet = -1; p.revealedUids = {}; p.pendingReveal = null; p.noRaiseStreet = -1; p.defenseAttackerId = null;
        p.noFoldStreet = -1;
        p.trapBy = null; p.trapStreet = -1; p.turnhostPierceId = null; p.scoundrelArmed = false; p.noActiveHand = false; p.viewFog = null;
        p.dreamFakes = null; // v1.23 真假如梦: 本手造假缓存 (按牌位), 每手清空重造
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
      for (const p of this.players) { p.streetSkillUsed = null; p.streetDefense = null; p.defenseFired = false; p.defenseAttackerId = null; }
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
          } else if (def.kind === 'active' && p.noActiveHand) {
            // v1.21 死皮赖脸代价: 触发后本手内不能再使用任何主动技能 (提交不生效, 不消耗)
            this.log('⛔ 你的「死皮赖脸」代价已生效: 本手内你不能再使用主动技能(本次提交不生效)', id);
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
          // v1.24 审计修复 (#13 狙击标记): 下注阶段内的换牌 (将计就计换回) 此前要等
          // 下一次核查点 (街末发牌后) 才补报, 手若在本轮结束则永远收不到 — 换回成功即补一次核查
          this._checkSnipeMarks();
        } else {
          this.log('你想用「将计就计」换回原牌,但那张牌已不在原处,只能保留现在的牌', id);
        }
      } else {
        this.log('你用「将计就计」选择保留换来的牌', id);
      }
      return true;
    }
    /* v1.21 枪口逼牌待决: 被逼牌者轮到自己下注行动时, 先自选一张底牌亮出
     * (submitAction 在选定前只放行弃牌)。亮出的牌本手内全桌可见, 并立即记入
     * 所有其他玩家的已知牌 (证据系统据此核查重复造牌, 与公共牌同口径)。 */
    submitReveal(id, slot) {
      const p = this.player(id);
      if (!p || !p.pendingReveal) return false;
      if (this.phase !== 'betting' || this.currentActorId !== id) return false;
      slot = slot | 0;
      if (!p.hole[slot]) return false;
      this._applyReveal(p, slot);
      // 亮牌可能触发荷官判罚把亮牌者本人罚下 (他亮出的正是自己造的重复牌):
      // 他已无法行动, 按弃牌同口径推进回合, 否则下注轮会卡在已弃牌的行动者身上
      if (p.folded && this.phase === 'betting' && this.currentActorId === id) {
        if (this.activePlayers().length <= 1) { this._endHandByFold(); return true; }
        this.currentActorId = this._nextActor(id);
        this._pump();
      }
      return true;
    }
    _applyReveal(p, slot) {
      p.pendingReveal = null;
      const c = p.hole[slot];
      p.revealedUids[c.uid] = true; // 按 uid 记账: 亮牌者日后弃牌、底牌被回收移位也不会错位泄露未亮的牌
      for (const q of this.players) if (q.id !== p.id) q.knownExtra.push({ uid: c.uid, cardId: c.id });
      this.publicLog('🔫 ' + p.name + ' 在「枪口逼牌」下亮出了一张底牌: ' + cardStr(c) + '(本手内全桌可见)');
      this._refreshAllEvidence(); // 亮出的牌若与他人已知的造牌重复, 荷官当场判罚
    }
    // 整街未轮到行动 (如已全下) 时在街末自动亮出: 按「泄露最少」自选 — 优先亮与公共牌不搭界的低牌
    _autoReveal(p) {
      if (!p.pendingReveal || p.folded) { p.pendingReveal = null; return; }
      let slot = 0;
      if (p.hole.length >= 2) {
        const leak = c => c.rank + (this.board.some(b => b.rank === c.rank) ? 8 : 0) + (c.rank >= 11 ? 2 : 0);
        slot = leak(p.hole[0]) <= leak(p.hole[1]) ? 0 : 1;
      }
      this._applyReveal(p, slot);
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
      // 猎杀修复 (通宵第三轮 H1e): 提前返回前必须先过陷阱核查 — 上一街设下的请君入瓮
      // 在本街无人提交主动技能时 (全员空提交、或仅提交防御) 同样要判定落空并清除;
      // 否则陷阱永久滞留 (trapBy 不清), 下下街误判或永不清零。
      if (!subs.length) { this._checkTraps(); return; }
      const prio = this.priorityOrder();
      const rank = pid => { const i = prio.indexOf(pid); return i < 0 ? 99 : i; };
      const byLayer = layer => subs.filter(x => SKILLS[x.skill.type].layer === layer)
        .sort((a, b) => rank(a.pid) - rank(b.pid));
      // 预处理: 催眠术挂恍惚标记 (目标偏移在各层分发时处理, 见 _maybeOffset)。同街对封压制 (封穴在标记层先胜)
      // 与功力护罩拦截 (干扰类对本街已提交护罩者无效) 与梦境干扰同口径。被催眠者只收到恍惚提示, 不知是谁所为。
      this._hypApplied = {}; this._hypBlocked = {}; this._hypStilled = {};
      this._hypScoundrel = {}; this._fogScoundrel = {};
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
        // v1.21 以静制动: 无声抵消第一个指向自己的干扰 (催眠在标记层就被截断, 恍惚标记不挂)
        if (t.streetDefense === 'stillness' && !t.defenseFired) { t.defenseFired = true; t.defenseAttackerId = x.pid; this._hypStilled[x.pid] = t.id; continue; }
        // v1.21 第二批: 死皮赖脸 (无声抵消+武装本手免疫) 同样在标记层截断催眠
        if (this._scoundrelBlock(t, x.pid)) { this._hypScoundrel[x.pid] = t.id; continue; }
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
      this._fogApplied = {}; this._fogBlocked = {}; this._fogStilled = {};
      for (const x of subs.filter(x => x.skill.type === 'dreamfog')) {
        const sealedOff = subs.some(y => y.skill.type === 'seal' && y.skill.targetId === x.pid && y.skill.skillKey === 'dreamfog' && sealSuppresses(y, x.pid));
        if (sealedOff) continue;
        const t = this.player(x.skill.targetId);
        if (t && !t.folded && t.id !== x.pid && t.streetDefense === 'aegis') { this._fogBlocked[x.pid] = t.id; continue; }
        // v1.21 以静制动: 雾在标记层被无声抵消 (与护罩分支并列, 发动者 L3 只知落空)
        if (t && !t.folded && t.id !== x.pid && t.streetDefense === 'stillness' && !t.defenseFired) { t.defenseFired = true; t.defenseAttackerId = x.pid; this._fogStilled[x.pid] = t.id; continue; }
        // v1.21 第二批: 死皮赖脸同样在标记层截断梦境干扰
        if (t && !t.folded && t.id !== x.pid && this._scoundrelBlock(t, x.pid)) { this._fogScoundrel[x.pid] = t.id; continue; }
        if (this._applyFogMark(x.pid, x.skill)) this._fogApplied[x.pid] = true;
      }
      // L1 牌堆层: 暗度陈仓 → 洗牌 → 换景 → 换底 → 小偷小摸 → 废牌回收 (回收最后结算, 保证"放到牌堆顶"在本层结束时字面成立)
      for (const x of byLayer(1).filter(x => x.skill.type === 'ferrypath')) this._doFerrypath(x.pid);
      for (const x of byLayer(1).filter(x => x.skill.type === 'shuffle')) this._doShuffle(x.pid);
      for (const x of byLayer(1).filter(x => x.skill.type === 'boardswap')) this._doBoardswap(x.pid, x.skill);
      for (const x of byLayer(1).filter(x => x.skill.type === 'redraw')) this._doRedraw(x.pid, x.skill);
      for (const x of byLayer(1).filter(x => x.skill.type === 'peeksneak')) this._doPeeksneak(x.pid, x.skill);
      for (const x of byLayer(1).filter(x => x.skill.type === 'recycle')) this._doRecycle(x.pid, x.skill);
      // L2 信息层
      for (const x of byLayer(2)) {
        this._maybeOffset(x);
        const restore = this._pierceWrap(x);
        if (x.skill.type === 'listen') this._doListen(x.pid, x.skill);
        else if (x.skill.type === 'peek') this._doPeek(x.pid);
        else if (x.skill.type === 'prophecy') this._doProphecy(x.pid, x.skill);
        else if (x.skill.type === 'markeye') this._doMarkeye(x.pid, x.skill);
        else if (x.skill.type === 'observe') this._doObserve(x.pid, x.skill);
        else if (x.skill.type === 'snipe') this._doSnipe(x.pid, x.skill);
        else if (x.skill.type === 'intuition') this._doIntuition(x.pid, x.skill);
        else if (x.skill.type === 'stealseq') this._doStealseq(x.pid);
        else if (x.skill.type === 'pierce') this._doPierce(x.pid, x.skill);
        else if (x.skill.type === 'resonance') this._doResonance(x.pid, x.skill);
        if (restore) restore();
      }
      // L3 干扰层 (v1.18 审计修复 BUG-A: 分发前同样过 _sealedNow 守卫 — 原先只有 L4/L5 有守卫,
      // 同街同层内封穴按优先位先落印时, 死亡凝视/发功蒙眼/封穴本身仍会照常结算, 与「被封技能不可用」矛盾)
      for (const x of byLayer(3)) {
        this._maybeOffset(x);
        if (this._sealedNow(x)) continue;
        this._turnhostHook(x);
        const restore = this._pierceWrap(x);
        if (x.skill.type === 'dreamfog') this._doDreamfog(x.pid, x.skill);
        else if (x.skill.type === 'seal') this._doSeal(x.pid, x.skill);
        else if (x.skill.type === 'deathstare') this._doDeathstare(x.pid, x.skill);
        else if (x.skill.type === 'hypnosis') this._doHypnosis(x.pid, x.skill);
        else if (x.skill.type === 'blindfold') this._doBlindfold(x.pid, x.skill);
        else if (x.skill.type === 'forceplay') this._doForceplay(x.pid, x.skill);
        else if (x.skill.type === 'softpower') this._doSoftpower(x.pid, x.skill);
        else if (x.skill.type === 'ruthless') this._doRuthless(x.pid, x.skill);
        else if (x.skill.type === 'trap') this._doTrap(x.pid, x.skill);
        else if (x.skill.type === 'fogview') this._doFogview(x.pid, x.skill);
        if (restore) restore();
      }
      // L4 自身层 (被封印的技能在分发时跳过)
      // 猎杀修复 (通宵第二轮 E37): L4 循环原先漏了 _maybeOffset (L2/L3/L5 都有偏移, 唯独 L4 没有);
      // 搓牌变牌无目标, 偏移对它无操作。
      for (const x of byLayer(4)) {
        this._maybeOffset(x);
        if (this._sealedNow(x)) continue;
        if (x.skill.type === 'forge') this._doForge(x.pid, x.skill);
      }
      // L5 交互层
      for (const x of byLayer(5)) {
        this._maybeOffset(x);
        if (this._sealedNow(x)) continue;
        this._turnhostHook(x);
        const restore = this._pierceWrap(x);
        if (x.skill.type === 'swap') this._doSwap(x.pid, x.skill);
        else if (x.skill.type === 'borrowknife') this._doBorrowknife(x.pid, x.skill);
        else if (x.skill.type === 'transplant') this._doTransplant(x.pid, x.skill);
        else if (x.skill.type === 'scrapflip') this._doScrapflip(x.pid, x.skill);
        if (restore) restore();
      }
      // 狙击标记流向核查: 本阶段全部技能结算完毕后统一比对标记牌的去向 (净变化)
      this._checkSnipeMarks();
      // v1.21 请君入瓮核查: 上一街设下的陷阱在本街技能结算后判定 (亮牌走公开通道, 证据在 L6 刷新)
      this._checkTraps();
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
      // knownExtra 可为单个对象或数组 (窃取牌序一次入账三张), 延迟投递时原样保留
      const extras = knownExtra ? (Array.isArray(knownExtra) ? knownExtra : [knownExtra]) : null;
      if (this._isFogged(p)) {
        const first = p.delayedIntel.length === 0;
        p.delayedIntel.push({ item: item, knownExtra: extras });
        if (first) this.log('💭 你感到一阵恍惚,情报似乎被延迟了(将在你完成本街下注行动后送达)', p.id);
        return 'delayed';
      }
      if (extras) for (const kx of extras) p.knownExtra.push(kx);
      p.intel.push(item);
      if (logText) this.log(logText, p.id);
      return 'ok';
    }
    _deliverDelayed(p) {
      if (!p || !p.delayedIntel.length) return;
      for (const d of p.delayedIntel) {
        if (d.knownExtra) { const arr = Array.isArray(d.knownExtra) ? d.knownExtra : [d.knownExtra]; for (const kx of arr) p.knownExtra.push(kx); }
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
        // v1.21: 以静制动/反间之计在街末私下告知防御者发动者身份 (不告知其技能名)
        else if (p.streetDefense === 'stillness') this.log('你的「以静制动」本街已触发: 对你出手的是 ' + ((this.player(p.defenseAttackerId) || {}).name || '某人') + '(对方只知落空;你未获知其技能名)', p.id);
        else if (p.streetDefense === 'counterintel') this.log('你的「反间之计」本街已触发: 暗中侦查你的是 ' + ((this.player(p.defenseAttackerId) || {}).name || '某人') + '(对方只得到一份假情报;你未获知其技能名)', p.id);
        // v1.21 第二批: 睚眦必报/反客为主街末告知发动者身份; 真假如梦只告知已触发 (不给对方任何信息)
        else if (p.streetDefense === 'vindictive') this.log('你的「睚眦必报」本街已触发: 对你出手的是 ' + ((this.player(p.defenseAttackerId) || {}).name || '某人') + '(对方已收到被抵消通知;你未获知其技能名)', p.id);
        else if (p.streetDefense === 'turnhost') this.log('你的「反客为主」本街已触发: 对你出手的是 ' + ((this.player(p.defenseAttackerId) || {}).name || '某人') + '——你已摸清他的底细:本手内你对他发动的技能将无视其一切防御(你未获知其技能名)', p.id);
        else if (p.streetDefense === 'swapdream') this.log('你的「真假如梦」本街已触发: 有侦查者查到的是假牌(对方无从察觉)', p.id);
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
      // 猎杀修复 (通宵第二轮 E64): 偏移候选须排除以身挡牌锁定了被催眠者的龙五 — 与 _luckChain
      // 同口径, 否则催眠偏移会把技能偏到锁定的龙五身上, 变相破锁。
      const legal = this.activePlayers().filter(q => q.id !== x.pid && !(q.lockedAttackers && q.lockedAttackers[x.pid])).map(q => q.id);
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
      if (['listen', 'markeye', 'observe', 'swap', 'dreamfog', 'deathstare', 'seal', 'hypnosis', 'blindfold', 'intuition', 'forceplay', 'softpower', 'pierce', 'ruthless', 'fogview', 'trap'].includes(s.type) && s.targetId) {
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
      // 猎杀修复 (通宵第二轮 E19/E20): 链式弹射须记已访问的三叔 — 原先第二弹的候选只排除
      // 施术者与当前三叔, 双三叔局里第二弹会把技能弹回原目标 (60 局听声扫描弹回 13 次;
      // 借刀换牌双三叔局确定性弹回), 等于第一次弹射白弹。已弹过的三叔不再是合法候选。
      // 猎杀修复 (通宵第二轮 E63): 候选须排除以身挡牌锁定了施术者的龙五 — 锁的本意是
      // 「该发动者本手内不能再指向龙五用技能」, 改指绕过提交校验等于变相破锁。
      const visited = new Set();
      while (this._luckEligible(t, skillKey)) {
        const cands = this.activePlayers().filter(q => q.id !== attackerId && q.id !== t.id && !visited.has(q.id) && !(q.lockedAttackers && q.lockedAttackers[attackerId]) && (!filterFn || filterFn(q)));
        if (!cands.length) break;
        const nt = cands[Math.floor(this.rand() * cands.length)];
        t.luckFired = true;
        visited.add(t.id);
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
        if (di >= 0) {
          card = this.discard[di]; this.discard.splice(di, 1); fromDiscard = true;
          // 猎杀修复 (通宵第八轮 R8j): 从 discard 数组中部取走旧牌会让下标整体前移 — 若取走的
          // 位置在 discardMark (本街弃牌边界) 之前, 边界须同步减一, 否则耳听八方 slice 会
          // 漏掉本街新弃牌 (三叔收不到本街耳听八方)。
          if (di < this.discardMark) this.discardMark--;
        }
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
      this._staleDeckIntel(); // v1.21 牌堆顶新增一张牌, 窃得的牌序情报过期
      this.deck.push(card); // 牌堆顶 = 数组末尾 (发牌用 pop)
      // 猎杀修复 (通宵第六轮 R6bk3): 回收者保留自己放到牌堆顶的牌的已知记账 (与透视/牌序/预言记账同口径, AI 亦据此识牌)。
      p.knownExtra.push({ uid: card.uid, cardId: card.id });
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
      if (this._hypStilled && this._hypStilled[pid]) { // v1.21 以静制动: 标记层已无声截断, 发动者只知落空
        p.skillsUsed['hypnosis'] = true;
        this.log('你的「催眠术」落空了(未能生效)', pid);
        return;
      }
      if (this._hypScoundrel && this._hypScoundrel[pid]) { // v1.21 死皮赖脸: 无声抵消, 发动者只知落空
        p.skillsUsed['hypnosis'] = true;
        this.log('你的「催眠术」落空了(未能生效)', pid);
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
      // 猎杀修复 (通宵第一轮 C 矩阵): 催眠成功路径原先漏了千术预警触发 —
      // 预警描述为通用感知 (指向自己的技能发动即获知发动者+技能名, 效果照常),
      // 同类干扰 (发功蒙眼/以柔克刚等) 均有触发, 此处补齐。
      this._triggerWarning(t, pid, 'hypnosis');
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
      if (this._stillBlock(t, pid)) { // v1.21 以静制动: 无声抵消, 发动者只知落空 (不给原因)
        p.skillsUsed['blindfold'] = true;
        this.log('你的「发功蒙眼」落空了(未能生效)', pid);
        return;
      }
      if (this._scoundrelBlock(t, pid)) { // v1.21 死皮赖脸: 无声抵消, 发动者只知落空
        p.skillsUsed['blindfold'] = true;
        this.log('你的「发功蒙眼」落空了(未能生效)', pid);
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
      // 猎杀修复 (通宵第八轮 R8h1/R8h2): 一眼穿心同样按 (目标, 牌位) 取数 — 该牌位被换走后,
      // 穿心快照指的牌已不在目标手里, 与听声/记号同口径标过期。直觉/观察是结构/清单快照,
      // 不按牌位取数, 不在此列 (见 R8h3/R6al)。
      for (const p of this.players) {
        for (const it of p.intel)
          if ((it.kind === 'listen' || it.kind === 'markeye' || it.kind === 'pierce') && (it.realId || it.targetId) === pid && it.slot === slot) it.stale = true;
        // 猎杀修复 (通宵第五轮 R5o/R5p/R5u): 与 _staleDeckIntel 同理 — 梦境干扰延迟中的听声/
        // 记号眼情报暂存在 p.delayedIntel 里, 原先漏标, 送达时仍显示新鲜 (被听/被看的牌位已被换走)。
        for (const d of (p.delayedIntel || [])) {
          const it = d.item;
          if (it && (it.kind === 'listen' || it.kind === 'markeye' || it.kind === 'pierce') && (it.realId || it.targetId) === pid && it.slot === slot) it.stale = true;
        }
      }
    }
    _triggerWarning(target, attackerId, skillKey) {
      // 千术预警: 只查目标本人本街的防御登记 (防御自保铁律); 登记当街内每次被指向都会报警
      if (target.streetDefense === 'warning') {
        const atk = this.player(attackerId);
        target.intel.push({ kind: 'warning', fromId: attackerId, skill: skillKey, street: this.street, stale: false });
        this.log('⚠ 千术预警: ' + (atk ? atk.name : '某人') + ' 对你使用了「' + SKILLS[skillKey].name + '」(效果照常生效)', target.id);
      }
    }
    _doShuffle(pid) {
      const p = this.player(pid);
      const top = this.deck.splice(this.deck.length - 3, 3);
      shuffleArr(top, this.rand);
      this.deck.push(...top);
      p.skillsUsed['shuffle'] = true;
      this._staleDeckIntel(); // v1.21 牌堆顶顺序已变, 窃得的牌序情报过期
      // v1.24 审计修复 (#7 控牌洗牌): 洗一副谁也不知顺序的牌本身不改变任何期望 —
      // 附带「洗后自知顶牌」: 使用者私下获知重排后的新顶牌 (情报在此次洗牌之后
      // 投递, 不被上面的过期标记误伤; 此后牌堆再被动过则按牌序情报口径过期)。
      // 只通知使用者本人: 洗牌是秘密技能, 第三方不得从日志/动画得知有人洗过牌
      const newTop = this.deck[this.deck.length - 1];
      if (newTop) {
        this._giveIntel(p, { kind: 'shuffle', cardId: newTop.id, card: cardStr(newTop), street: this.street, stale: false },
          { uid: newTop.uid, cardId: newTop.id },
          '你使用了「控牌洗牌」: 牌堆顶3张已重排,新的顶牌是 ' + cardStr(newTop) + '(只有你知道)');
      } else {
        this.log('你使用了「控牌洗牌」: 牌堆顶3张已重排', pid);
      }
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
      this._staleDeckIntel(); // v1.21 旧牌插回牌堆中段, 窃得的牌序情报过期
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
    /* v1.21 以静制动判定: 目标本街提交了 stillness 且未触发 -> 第一个指向其的干扰类
     * 技能被无声抵消; 发动者身份被暗中记下 (街末只告知防御者本人, 见 _flushDefenseNotices),
     * 发动者侧只得到一句不给原因的「落空了」。 */
    _stillBlock(t, attackerId) {
      if (t.streetDefense === 'stillness' && !t.defenseFired) {
        t.defenseFired = true; t.defenseAttackerId = attackerId; return true;
      }
      return false;
    }
    /* v1.21 反间之计判定: 目标本街提交了 counterintel 且未触发 -> 第一个指向其的信息类
     * 技能被无声截断 (v1.24 起侦查者得到的是形态合格的假情报, 见各 _do* 的反间分支);
     * 侦查者身份被暗中记下, 街末只告知芳子本人。 */
    _counterintelIntercept(t, attackerId) {
      if (t.streetDefense === 'counterintel' && !t.defenseFired) {
        t.defenseFired = true; t.defenseAttackerId = attackerId; return true;
      }
      return false;
    }
    /* v1.21 牌序情报过期: 牌堆构成/顺序被改动后, 此前窃得的牌序情报全部作废
     * (预言标记追踪的是牌本身, 不受此影响; 透视的"下一张是 X"同样是位置性断言,
     * 牌堆顶被动过即失效, 见猎杀修复 (通宵第九轮 R9e1))。 */
    _staleDeckIntel() {
      // 猎杀修复 (通宵第九轮 R9e1): 透视眼同样是牌堆位置情报 — "下一张公共牌是 X"只在
      // 该牌仍在牌堆顶时成立; 牌堆被洗动/轮转/沉底/回收改动后, 透视快照与牌序/小偷/
      // 共鸣同口径标过期 (两路: intel 与 delayedIntel)。旧注释称透视"看的是当下下一张"
      // 故不受影响, 与窃取牌序 (同样是当下顶三张快照、却标过期) 口径矛盾, 属漏标。
      // knownExtra 不动: 透视者确实见过那张牌, 证据记账保留; 只有"下一张"的断言过期。
      for (const p of this.players) {
        for (const it of p.intel) if (it.kind === 'stealseq' || it.kind === 'peeksneak' || it.kind === 'resonance' || it.kind === 'peek' || it.kind === 'shuffle' || it.kind === 'ferrypath') it.stale = true;
        // 猎杀修复 (通宵第五轮 R5m/R5n): 梦境干扰延迟中的牌序情报同样要标过期 — 它暂存在
        // p.delayedIntel 里、不在 p.intel 里, 原先漏标, 送达时仍显示新鲜 (与非延迟情报口径不一致,
        // 且 ai.js 按 stale 过滤情报, 假新鲜会误导 AI 决策)。送达时 _deliverDelayed 原样推送同一对象, 标记会带过去。
        // v1.24: 洗牌自知顶牌/暗度陈仓沉底牌同为牌堆位置断言, 一并纳入过期名单。
        for (const d of (p.delayedIntel || [])) if (d.item && (d.item.kind === 'stealseq' || d.item.kind === 'peeksneak' || d.item.kind === 'resonance' || d.item.kind === 'peek' || d.item.kind === 'shuffle' || d.item.kind === 'ferrypath')) d.item.stale = true;
      }
    }
    /* v1.21 第二批防御判定 (与 _stillBlock 并列, 口径按技能描述):
     * 死皮赖脸: 无声抵消 (发动者只知落空); 首次触发即武装本手干扰免疫并落代价 (本手禁主动)。
     * scoundrelArmed 已武装者: 任何干扰直接无声无效, 不再需要本街提交死皮赖脸。 */
    _scoundrelBlock(t, attackerId) {
      if (t.scoundrelArmed) return true; // 本手已武装: 干扰一律无声无效
      if (t.streetDefense === 'scoundrel' && !t.defenseFired) {
        t.defenseFired = true;
        t.scoundrelArmed = true; // 自此本手内指向他的干扰全部无效
        t.noActiveHand = true; // 代价: 自触发起本手内不能再使用任何主动技能
        this.log('你的「死皮赖脸」已触发: 本手内指向你的干扰技能全部无效;代价:本手内你不能再使用任何主动技能', t.id);
        return true;
      }
      return false;
    }
    /* v1.23 真假如梦 (重设计, 取代 v1.21 的左右互换): 互换只重贴标签、信息量不减,
     * 且摊牌可交叉验证, 会思考的侦查者能零成本反推 — 改为「造假牌」: 目标本街提交了
     * swapdream 时, 按牌位读取其底牌的情报技能读到的是一张引擎造的假牌 (纯数据,
     * 不是场上任何真实牌对象)。假牌按 (目标, 牌位) 在本手内缓存 (t.dreamFakes):
     * 同一牌位整手只造一次, 任何侦查者、任何街道读到的都是同一张, 互相对照拆穿不了。
     * 目标未提交 swapdream (或被反客为主破防摘除) 时返回真牌对象, 口径不变。
     * 结构情报 (直觉感应) 与按大小取数 (一眼穿心) 不经此函数, 不受影响。 */
    _dreamRead(t, slot, reader) {
      if (t.streetDefense !== 'swapdream' || !t.hole[slot]) return t.hole[slot];
      t.defenseFired = true; // 街末告知本人已触发 (不告知对方身份/技能名)
      if (!t.dreamFakes) t.dreamFakes = {};
      if (!t.dreamFakes[slot]) t.dreamFakes[slot] = this._makeDreamFake(t, slot, reader);
      return t.dreamFakes[slot];
    }
    /* 造假取材 (v1.24 审计修复后全场统一口径, 真假如梦/替身娃娃/反间之计共用):
     * 假数据必须落在侦查者无从验证的范围内 — 排除全桌所有底牌 (含目标两张真牌与
     * 侦查者自己的牌)、公共牌、弃牌堆, 再排除侦查者本手已知的一切牌 (其证据账
     * knownExtra 按 uid 回查现行牌面, 及其已入账/延迟中的牌面情报)。余下只有牌堆里
     * 侦查者未知的牌。假数据只是牌面数据, 没有 uid、不是真实牌对象, 只随情报条目
     * 进入侦查者的情报视图 (情报 knownExtra 恒为 null), 绝不进证据链, 不可能凑出
     * 重复牌面触发荷官判罚。 */
    _unverifiablePool(reader, extraBanned) {
      const banned = new Set();
      for (const q of this.players) for (const c of q.hole) banned.add(c.id);
      for (const c of this.board) banned.add(c.id);
      for (const c of this.discard) banned.add(c.id);
      if (reader) {
        const allByUid = new Map();
        for (const pl of this.players) for (const c of pl.hole) allByUid.set(c.uid, c);
        for (const c of this.board) allByUid.set(c.uid, c);
        for (const c of this.deck) allByUid.set(c.uid, c);
        for (const c of this.discard) allByUid.set(c.uid, c);
        for (const kx of reader.knownExtra || []) {
          if (kx.cardId) banned.add(kx.cardId);
          const real = allByUid.get(kx.uid);
          if (real) banned.add(real.id);
        }
        const banIntel = it => {
          if (!it) return;
          if (it.cardId) banned.add(it.cardId);
          if (Array.isArray(it.cards)) for (const x of it.cards) { const cid = typeof x === 'string' ? x : (x && x.cardId); if (cid) banned.add(cid); }
        };
        for (const it of reader.intel || []) banIntel(it);
        for (const d of reader.delayedIntel || []) banIntel(d && d.item);
      }
      if (extraBanned) for (const id of extraBanned) banned.add(id);
      return this.deck.filter(c => !banned.has(c.id));
    }
    /* 假点数: 从侦查者无从验证的牌里取一个与真点数不同的点数 (保证该点数确有
     * 未知牌可承载, 不会因「该点数四张去向全明」被当场证伪)。 */
    _fakeRankFor(reader, realRank) {
      const ranks = [...new Set(this._unverifiablePool(reader).filter(c => c.rank !== realRank).map(c => c.rank))];
      if (ranks.length) return ranks[Math.floor(this.rand() * ranks.length)];
      let r = realRank; while (r === realRank) r = 2 + Math.floor(this.rand() * 13); return r; // 极端兜底
    }
    /* 假花色: 同上, 取一个与真花色不同的、确有未知牌承载的花色。 */
    _fakeSuitFor(reader, realSuit) {
      const suits = [...new Set(this._unverifiablePool(reader).filter(c => c.suit !== realSuit).map(c => c.suit))];
      if (suits.length) return suits[Math.floor(this.rand() * suits.length)];
      let s = realSuit; while (s === realSuit) s = SUITS[Math.floor(this.rand() * 4)]; return s; // 极端兜底
    }
    /* 假完整牌面: 从侦查者无从验证的牌里抽一张的牌面 (与真牌不同) — 替身娃娃/
     * 反间之计伪造一眼穿心结果用; 旧实现是全随机生成, 约一成概率正好是侦查者
     * 已知的牌 (自己的底牌/公共牌), 撞车即当场证伪 (审计缺陷 #5/#6)。 */
    _fakeFaceFor(reader, realCard) {
      const pool = this._unverifiablePool(reader).filter(c => !(realCard && c.rank === realCard.rank && c.suit === realCard.suit));
      if (pool.length) { const c = pool[Math.floor(this.rand() * pool.length)]; return { rank: c.rank, suit: c.suit }; }
      let f = null; // 极端兜底 (实际不可达)
      while (!f || (realCard && f.rank === realCard.rank && f.suit === realCard.suit))
        f = { rank: 2 + Math.floor(this.rand() * 13), suit: SUITS[Math.floor(this.rand() * 4)] };
      return f;
    }
    _makeDreamFake(t, slot, reader) {
      const otherFakes = t.dreamFakes ? Object.keys(t.dreamFakes).map(k => t.dreamFakes[k].id) : [];
      let pool = this._unverifiablePool(reader, otherFakes);
      if (!pool.length) pool = this.deck.filter(c => !t.hole.some(h => h.id === c.id) && !otherFakes.includes(c.id));
      if (!pool.length) return t.hole[slot]; // 极端兜底 (牌堆近空且全被侦查者已知, 实际不可达)
      const src = pool[Math.floor(this.rand() * pool.length)];
      return { rank: src.rank, suit: src.suit, id: src.id };
    }
    /* v1.24 审计修复: 观察类假清单的取材口径 — 伪造「已用技能清单」时只能抹掉
     * 秘密技能, 公开用过的技能 (公开公告类) 是全桌共知的事实, 假清单与之矛盾即
     * 当场自相矛盾。返回目标真实清单中「公开可知」的子集。 */
    _publicUsedList(t) {
      const PUB = ['boardswap', 'seal', 'deathstare', 'forceplay', 'ruthless'];
      return Object.keys(t.skillsUsed).filter(k => PUB.includes(k));
    }
    /* 观察入微查到的清单: 目标的真实用技清单 (替身娃娃拦截时改走假清单, 见 _doObserve)。 */
    _observedList(t) {
      return Object.keys(t.skillsUsed);
    }
    /* v1.21 反客为主钩子: 在技能分发前调用 — 第一个指向侯赛因 (本街提交了 turnhost) 的
     * 操控/干扰技能不被抵消, 但发动者身份被暗中记下, 且侯赛因本手内对他破防。
     * 记账与街末告知侯赛因均用真实身份。 */
    _turnhostHook(x) {
      const s = x.skill;
      if (!s) return;
      const cls = SKILL_CLASS[s.type];
      if (cls !== 'manip' && cls !== 'disrupt') return;
      // 猎杀修复 (通宵第一轮 D1): 原先只查 targetId — 借刀换牌以 target2Id 指向侯赛因时
      // 反客为主不记账 (而 _pierceWrap 对两个目标都处理, 口径不一致)。双目标逐个判定。
      for (const tid of [s.targetId, s.target2Id]) {
        if (!tid) continue;
        const t = this.player(tid);
        if (!t || t.folded || t.id === x.pid || t.streetDefense !== 'turnhost' || t.defenseFired) continue;
        t.defenseFired = true;
        t.defenseAttackerId = x.pid;
        t.turnhostPierceId = x.pid;
      }
    }
    /* v1.21 反客为主破防包裹: 发动者本手内对已摸清的发动者出招时, 目标的本街防御登记
     * 暂时摘除 (结算后恢复), 使其一切提交型防御 (护罩/娃娃/反间/意念/遁术/以静/
     * 死皮赖脸/真假如梦等) 对这一招无效; 被动狗屎运不在防御登记内, 按设计稿裁定不受破防影响。
     * 预处理阶段已被护罩/以静等挡下的梦境/催眠标记一并回滚并补挂 (那两个技能在 L3 只读标记)。 */
    _pierceWrap(x) {
      const p = this.player(x.pid);
      if (!p || !p.turnhostPierceId) return null;
      const s = x.skill;
      const tids = [s.targetId, s.target2Id].filter(Boolean);
      if (!tids.includes(p.turnhostPierceId)) return null;
      const t = this.player(p.turnhostPierceId);
      if (!t) return null;
      const saved = t.streetDefense;
      t.streetDefense = null;
      // 预处理标记回滚: 催眠/梦雾曾被目标防御挡下 (_hypBlocked/_fogBlocked/_hypStilled/_fogStilled) -> 改判生效
      if (this._hypBlocked && this._hypBlocked[x.pid] === t.id) { delete this._hypBlocked[x.pid]; t.hypnotizedBy = x.pid; t.hypnotizedStreet = this.street; this._hypApplied[x.pid] = true; }
      if (this._hypStilled && this._hypStilled[x.pid] === t.id) { delete this._hypStilled[x.pid]; t.hypnotizedBy = x.pid; t.hypnotizedStreet = this.street; this._hypApplied[x.pid] = true; }
      if (this._fogBlocked && this._fogBlocked[x.pid] === t.id) { delete this._fogBlocked[x.pid]; this._applyFogMark(x.pid, s); this._fogApplied[x.pid] = true; }
      if (this._fogStilled && this._fogStilled[x.pid] === t.id) { delete this._fogStilled[x.pid]; this._applyFogMark(x.pid, s); this._fogApplied[x.pid] = true; }
      let restored = false;
      return () => { if (!restored) { restored = true; t.streetDefense = saved; } };
    }
    _doListen(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      const slot = skill.slot | 0;
      if (!t || t.folded || !t.hole[slot] || t.id === pid) return; // 目标失效: 不消耗
      const origT = t;
      t = this._luckChain(pid, t, 'listen'); // v1.9 狗屎运: 先改指, 再按新目标结算 (含其替身/预警判定)
      // v1.24 审计修复 (#4 狗屎运): 改指后给施术者的反馈一律按原目标 (三叔) 呈报 —
      // 情报内容是新目标的真实数据, 但目标栏与文案都写原目标名, 施术者无从得知弹给了谁
      const shownT = (t && t.id !== origT.id) ? origT : t;
      p.skillsUsed['listen'] = true;
      const c = this._dreamRead(t, slot, p); // v1.23 真假如梦: 目标提交了真假如梦时读到的是造好的假牌 (整手一致)
      if (this._counterintelIntercept(t, pid)) {
        // v1.24 审计修复 (#6 反间之计): 不再回「一无所获」 (那是侦查技能不存在的自然
        // 结果, 等于自曝被反制), 改发一份形态与真结果无异的假情报 (取材与替身娃娃同口径)
        const fakeRank = this._fakeRankFor(p, c.rank);
        this._giveIntel(p, { kind: 'listen', targetId: shownT.id, realId: t.id, slot: slot, rank: fakeRank, street: this.street, stale: false }, null,
          '你用「听声辨点」得知: ' + shownT.name + ' 的一张底牌点数是 ' + rankStr(fakeRank) + '(花色未知)');
        return;
      }
      if (this._decoyIntercept(t)) {
        // 假情报: 与真点数不同的假点数 (取材排除侦查者已知牌); 日志与真结果逐字同构
        const fakeRank = this._fakeRankFor(p, c.rank);
        this._giveIntel(p, { kind: 'listen', targetId: shownT.id, realId: t.id, slot: slot, rank: fakeRank, street: this.street, stale: false }, null,
          '你用「听声辨点」得知: ' + shownT.name + ' 的一张底牌点数是 ' + rankStr(fakeRank) + '(花色未知)');
        return;
      }
      this._giveIntel(p, { kind: 'listen', targetId: shownT.id, realId: t.id, slot: slot, rank: c.rank, street: this.street, stale: false }, null,
        '你用「听声辨点」得知: ' + shownT.name + ' 的一张底牌点数是 ' + rankStr(c.rank) + '(花色未知)');
      // 2026-12-05 用户口径 (取代 v0.2/v0.3/v0.4 的「被侦查立刻收到含技能名提示」旧设计):
      // 情报类技能暗中进行, 目标默认不收到任何通知/日志/特效; 只有目标本街提交了
      // 感知型防御时才按该防御自身描述感知 — 听声此处只保留千术预警通道 (_triggerWarning,
      // 其 desc 明说获知发动者+技能名)。原无条件通知日志已删除。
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
      this._staleDeckIntel(); // v1.21 牌堆顶被抽走, 窃得的牌序情报过期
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
      const origT = t;
      t = this._luckChain(pid, t, 'markeye'); // v1.9 狗屎运改指 (施术者无从察觉, 反馈口径不变)
      const shownT = (t && t.id !== origT.id) ? origT : t; // v1.24 #4: 反馈按原目标呈报
      p.skillsUsed['markeye'] = true;
      const c = this._dreamRead(t, slot, p); // v1.23 真假如梦: 造假牌读取 (与听声共用整手缓存, 两路对照一致)
      if (this._counterintelIntercept(t, pid)) {
        // v1.24 #6 反间之计: 改发形态合格的假情报 (与替身娃娃同口径), 不再回「一无所获」
        const fakeSuit = this._fakeSuitFor(p, c.suit);
        this._giveIntel(p, { kind: 'markeye', targetId: shownT.id, realId: t.id, slot: slot, suit: fakeSuit, street: this.street, stale: false }, null,
          '你用「记号眼」得知: ' + shownT.name + ' 的一张底牌花色是 ' + SUIT_CN[fakeSuit] + '(点数未知)');
        return;
      }
      if (this._decoyIntercept(t)) {
        const fakeSuit = this._fakeSuitFor(p, c.suit);
        this._giveIntel(p, { kind: 'markeye', targetId: shownT.id, realId: t.id, slot: slot, suit: fakeSuit, street: this.street, stale: false }, null,
          '你用「记号眼」得知: ' + shownT.name + ' 的一张底牌花色是 ' + SUIT_CN[fakeSuit] + '(点数未知)');
        return;
      }
      // 记号眼无声无息: 被看者不收到任何提示 (2026-12-05 起全部情报类技能统一此口径); 千术预警仍会按其自身规则报警
      this._giveIntel(p, { kind: 'markeye', targetId: shownT.id, realId: t.id, slot: slot, suit: c.suit, street: this.street, stale: false }, null,
        '你用「记号眼」得知: ' + shownT.name + ' 的一张底牌花色是 ' + SUIT_CN[c.suit] + '(点数未知)');
      this._triggerWarning(t, pid, 'markeye');
    }
    _doObserve(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) return; // 目标失效: 不消耗
      const origT = t;
      t = this._luckChain(pid, t, 'observe'); // v1.9 狗屎运改指: 观察到的将是新目标的技能清单
      const shownT = (t && t.id !== origT.id) ? origT : t; // v1.24 #4: 反馈按原目标呈报
      p.skillsUsed['observe'] = true;
      // 真/假清单共用同一文案格式 (旧假清单文案「尚未使用任何技能」与真空清单的
      // 「暂无」不一致, 本身就是可分辨的签名, v1.24 一并同构化)
      const fmtList = list => '你用「观察入微」得知: ' + shownT.name + ' 本手已用技能: ' + (list.length ? list.map(k => SKILLS[k].name).join('、') : '暂无');
      if (this._counterintelIntercept(t, pid)) {
        // v1.24 #6 反间之计: 改发假清单 — 只抹秘密技能, 公开用过的照实列出 (与公开记录自洽)
        const fake = this._publicUsedList(t);
        this._giveIntel(p, { kind: 'observe', targetId: shownT.id, skills: fake, street: this.street, stale: false }, null, fmtList(fake));
        return;
      }
      if (this._decoyIntercept(t)) {
        // v1.24 #5 替身娃娃: 假清单同口径 — 目标公开用过的技能 (如已公开的飞针封穴)
        // 必须出现在假清单里, 否则与全桌共知的事实自相矛盾、当场穿帮
        const fake = this._publicUsedList(t);
        this._giveIntel(p, { kind: 'observe', targetId: shownT.id, skills: fake, street: this.street, stale: false }, null, fmtList(fake));
        return;
      }
      const list = this._observedList(t);
      this._giveIntel(p, { kind: 'observe', targetId: shownT.id, skills: list.slice(), street: this.street, stale: false }, null, fmtList(list));
      this._triggerWarning(t, pid, 'observe');
    }
    /* ---------- v1.21 新角色技能 ---------- */
    // 狙击标记: 定位一张牌当前在哪里 (公共牌/某人底牌/弃牌堆/牌堆顶或牌堆中), 返回描述与牌对象
    _locateCard(uid) {
      const bi = this.board.findIndex(c => c.uid === uid);
      if (bi >= 0) return { desc: '公共牌', card: this.board[bi] };
      for (const q of this.players) {
        const hi = q.hole.findIndex(c => c.uid === uid);
        if (hi >= 0) return { desc: q.name + ' 的底牌', card: q.hole[hi] };
      }
      const di = this.discard.findIndex(c => c.uid === uid);
      if (di >= 0) return { desc: '弃牌堆', card: this.discard[di] };
      const ki = this.deck.findIndex(c => c.uid === uid);
      if (ki >= 0) return { desc: ki === this.deck.length - 1 ? '牌堆顶' : '牌堆中', card: this.deck[ki] };
      return { desc: '未知', card: null };
    }
    _doSnipe(pid, skill) {
      const p = this.player(pid);
      let card = null;
      if (skill.cardUid != null) {
        card = this.board.find(c => c.uid === skill.cardUid) || p.hole.find(c => c.uid === skill.cardUid) || null;
      } else if (skill.boardIdx != null && this.board[skill.boardIdx | 0]) card = this.board[skill.boardIdx | 0];
      else if (skill.slot != null && p.hole[skill.slot | 0]) card = p.hole[skill.slot | 0];
      if (!card) { this.log('「狙击标记」失败: 只能标记已发公共牌或自己的底牌(不消耗技能)', pid); return; }
      p.skillsUsed['snipe'] = true;
      p.snipeMark = { uid: card.uid, cardId: card.id, loc: this._locateCard(card.uid).desc, forgedWarned: false };
      // 暗中进行: 只有海棠本人有日志; 任何其他玩家的视图/日志/特效零痕迹
      this.log('你用「狙击标记」暗中标记了 ' + cardStr(card) + ': 本手内它的流向都会私下通知你', pid);
    }
    /* 狙击流向核查: 在技能结算完毕与新公共牌发出后调用 — 只报告净变化 (去向变了/
     * 被造牌改写/场上出现伪造同名牌), 逐次移动不刷屏。直投不入延迟队列: 它是事件
     * 通知而非当街信息技能的结果 (与耳听八方直投同类), 不受梦境干扰延迟。 */
    _checkSnipeMarks() {
      for (const h of this.players) {
        if (h.role !== 'haitang' || !h.snipeMark || h.folded) continue;
        const m = h.snipeMark;
        const loc = this._locateCard(m.uid);
        if (!loc.card) continue;
        if (loc.card.id !== m.cardId) { // 标记的牌本身被搓牌改写
          this.log('🎯 狙击标记: 你标记的 ' + m.cardId + ' 已被造牌改写为 ' + cardStr(loc.card) + '(现位于' + loc.desc + ')', h.id);
          h.intel.push({ kind: 'snipe', cardId: loc.card.id, loc: loc.desc, note: '被造牌改写', street: this.street, stale: false });
          m.cardId = loc.card.id; m.loc = loc.desc;
          continue;
        }
        if (loc.desc !== m.loc) {
          this.log('🎯 狙击标记: 你标记的 ' + cardStr(loc.card) + ' 现在位于' + loc.desc, h.id);
          h.intel.push({ kind: 'snipe', cardId: loc.card.id, loc: loc.desc, street: this.street, stale: false });
          m.loc = loc.desc;
        }
        if (!m.forgedWarned) { // 场上出现伪造的同名牌 (另一 uid、同 id、带造牌标记)
          const scan = [...this.board, ...this.discard, ...this.deck];
          for (const q of this.players) scan.push(...q.hole);
          if (scan.some(c => c.uid !== m.uid && c.id === m.cardId && c.forgedBy)) {
            m.forgedWarned = true;
            this.log('🎯 狙击标记: 场上出现了一张伪造的 ' + m.cardId + '(有人造牌复制了它)', h.id);
            h.intel.push({ kind: 'snipe', cardId: m.cardId, loc: '场上出现伪造同名牌', street: this.street, stale: false });
          }
        }
      }
    }
    _doIntuition(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid || t.hole.length < 2) return; // 目标失效: 不消耗
      const origT = t;
      t = this._luckChain(pid, t, 'intuition'); // 狗屎运改指: 感应到的将是新目标的结构
      const shownT = (t && t.id !== origT.id) ? origT : t; // v1.24 #4: 反馈按原目标呈报
      p.skillsUsed['intuition'] = true;
      const structOf = tt => ({ pair: tt.hole[0].rank === tt.hole[1].rank, suited: tt.hole[0].suit === tt.hole[1].suit, ace: tt.hole.some(c => c.rank === 14) });
      const fmt = s => (s.pair ? '成对' : '不成对') + '、' + (s.suited ? '同花' : '不同花') + '、' + (s.ace ? '含 A' : '不含 A');
      if (this._counterintelIntercept(t, pid)) {
        // 反间之计: 返回一组全否结构 — 与「真的是散牌杂花无 A」无从分辨 (经 _giveIntel 正常入账, 雾延迟口径一致)
        const blank = { pair: false, suited: false, ace: false };
        this._giveIntel(p, { kind: 'intuition', targetId: shownT.id, pair: false, suited: false, ace: false, street: this.street, stale: false }, null,
          '你用「直觉感应」感应 ' + shownT.name + ' 的底牌结构: ' + fmt(blank));
        return;
      }
      if (this._decoyIntercept(t)) {
        // 替身娃娃假结构: 随机三元组, 与真实结构至少一项不同; 文案与真结果逐字同构
        const real = structOf(t);
        let fake = real;
        while (fake.pair === real.pair && fake.suited === real.suited && fake.ace === real.ace)
          fake = { pair: this.rand() < 0.25, suited: this.rand() < 0.35, ace: this.rand() < 0.3 };
        this._giveIntel(p, { kind: 'intuition', targetId: shownT.id, pair: fake.pair, suited: fake.suited, ace: fake.ace, street: this.street, stale: false }, null,
          '你用「直觉感应」感应 ' + shownT.name + ' 的底牌结构: ' + fmt(fake));
        return;
      }
      const s = structOf(t);
      // 信息纪律: 只有结构三布尔进情报与日志, 被感应者的任何具体牌面绝不出现在任何视图/日志里
      this._giveIntel(p, { kind: 'intuition', targetId: shownT.id, pair: s.pair, suited: s.suited, ace: s.ace, street: this.street, stale: false }, null,
        '你用「直觉感应」感应 ' + shownT.name + ' 的底牌结构: ' + fmt(s));
      this._triggerWarning(t, pid, 'intuition');
    }
    _doStealseq(pid) {
      const p = this.player(pid);
      const cards = [];
      for (let i = 1; i <= 3; i++) { const c = this.deck[this.deck.length - i]; if (c) cards.push(c); }
      if (!cards.length) return; // 牌堆已空: 不消耗
      p.skillsUsed['stealseq'] = true;
      // 牌面与顺序仅自己可见; 三张牌同时入已知牌账 (证据回查口径与透视/预言一致)
      this._giveIntel(p, { kind: 'stealseq', cards: cards.map(c => c.id), cardStrs: cards.map(cardStr), boardLen: this.board.length, street: this.street, stale: false },
        cards.map(c => ({ uid: c.uid, cardId: c.id })),
        '你用「窃取牌序」看清了牌堆顶部三张(自顶向下): ' + cards.map(cardStr).join('、'));
    }
    _doForceplay(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) { this.log('「枪口逼牌」失败: 目标失效(不消耗技能)', pid); return; }
      if (t.streetDefense === 'aegis') { // 护罩挡干扰: 消费, 目标无恙
        t.defenseFired = true; p.skillsUsed['forceplay'] = true;
        this.log('你的「枪口逼牌」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (this._stillBlock(t, pid)) { // 以静制动: 无声抵消
        p.skillsUsed['forceplay'] = true;
        this.log('你的「枪口逼牌」落空了(未能生效)', pid);
        return;
      }
      if (this._scoundrelBlock(t, pid)) { // 死皮赖脸: 无声抵消
        p.skillsUsed['forceplay'] = true;
        this.log('你的「枪口逼牌」落空了(未能生效)', pid);
        return;
      }
      p.skillsUsed['forceplay'] = true;
      t.pendingReveal = { byId: pid, street: this.street };
      // 枪口逼牌是公开施压: 全桌可见谁逼谁亮牌 (亮哪一张由目标自选, 见 submitReveal)
      this.publicLog(p.name + ' 用「枪口逼牌」指向 ' + t.name + ': ' + t.name + ' 须在本街行动时当众亮出一张底牌');
      this._triggerWarning(t, pid, 'forceplay');
    }
    _doSoftpower(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) { this.log('「以柔克刚」失败: 目标失效(不消耗技能)', pid); return; }
      if (t.streetDefense === 'aegis') {
        t.defenseFired = true; p.skillsUsed['softpower'] = true;
        this.log('你的「以柔克刚」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (this._stillBlock(t, pid)) {
        p.skillsUsed['softpower'] = true;
        this.log('你的「以柔克刚」落空了(未能生效)', pid);
        return;
      }
      if (this._scoundrelBlock(t, pid)) {
        p.skillsUsed['softpower'] = true;
        this.log('你的「以柔克刚」落空了(未能生效)', pid);
        return;
      }
      p.skillsUsed['softpower'] = true;
      t.noRaiseStreet = this.street; // 作用于下注行为本身: submitAction 的 raise/超额 allin 在本街被拒
      this.log('你用「以柔克刚」压住了 ' + t.name + ': 他本街不能加注', pid);
      // 目标只知自己不可加注, 不知是谁所为; 第三方无任何提示
      this.log('你感到一股柔劲压住了攻势: 本街你不能加注(只能过牌、跟注或弃牌),但不知是谁所为', t.id);
      this._triggerWarning(t, pid, 'softpower');
    }
    _doTransplant(pid, skill) {
      const p = this.player(pid);
      const slot = skill.slot | 0, bi = skill.boardIdx | 0;
      if (!this.board.length || !this.board[bi] || !p.hole[slot]) {
        this.log('「移花接木」失败: 尚无可换的公共牌(不消耗技能)', pid); return;
      }
      const myKey = pid + ':' + slot;
      if (this.streetLocks.has(myKey)) {
        this.log('「移花接木」失败: 牌位已被锁定(不消耗技能)', pid); return;
      }
      /* 交换的双方是「自己的底牌」与「公共牌」— 目标不是任何玩家, 故按防御自保铁律,
       * 没有任何个人防御 (意念对抗/以身挡牌/障眼遁术/将计就计/死亡凝视) 对它生效;
       * 牌对象整体互换, forgedBy 等标记随牌走, 证据系统在 L6 按新台面照常核查。 */
      p.skillsUsed['transplant'] = true;
      const mine = p.hole[slot], pub = this.board[bi];
      p.hole[slot] = pub; this.board[bi] = mine;
      if (p.fakeHole) p.fakeHole[slot] = { uid: pub.uid, rank: pub.rank, suit: pub.suit, id: pub.id };
      this.streetLocks.add(myKey);
      this._markStale(pid, slot);
      // 只有芳子本人有日志 (且走蒙眼遮蔽文案); 全桌看到的只是公共牌「本来如此」, 无任何公开痕迹
      this.log('你用「移花接木」暗中将一张底牌与公共牌交换: 你现在的底牌是 ' + this._swapGainText(p, slot, p.hole[slot]), pid);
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
      if (this._fogStilled && this._fogStilled[pid]) { // v1.21 以静制动: 标记层已无声截断, 发动者只知落空
        p.skillsUsed['dreamfog'] = true;
        this.log('你的「梦境干扰」落空了(未能生效)', pid);
        return;
      }
      if (this._fogScoundrel && this._fogScoundrel[pid]) { // v1.21 死皮赖脸: 无声抵消, 发动者只知落空
        p.skillsUsed['dreamfog'] = true;
        this.log('你的「梦境干扰」落空了(未能生效)', pid);
        return;
      }
      if (!t || t.folded || t.id === pid || !this._fogApplied || !this._fogApplied[pid]) {
        if (t && !t.folded && t.id !== pid) this.log('「梦境干扰」未能生效(不消耗技能)', pid);
        return;
      }
      p.skillsUsed['dreamfog'] = true;
      this.log('你用「梦境干扰」笼罩了 ' + t.name + ': 他本街的信息类技能结果将被延迟送达', pid);
      // 猎杀修复 (通宵第一轮 C 矩阵): 同催眠 — 梦境干扰成功路径补千术预警触发 (通用感知口径)
      this._triggerWarning(t, pid, 'dreamfog');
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
      if (this._stillBlock(t, pid)) { // v1.21 以静制动: 无声抵消 (被挡时不公开, 发动者只知落空)
        p.skillsUsed['seal'] = true;
        this.log('你的「飞针封穴」落空了(未能生效)', pid);
        return;
      }
      if (this._scoundrelBlock(t, pid)) { // v1.21 死皮赖脸: 无声抵消 (被挡时不公开)
        p.skillsUsed['seal'] = true;
        this.log('你的「飞针封穴」落空了(未能生效)', pid);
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
      // 猎杀修复 (通宵第一轮 B 矩阵): 死亡凝视原先漏了功力护罩/以静制动两道判定 —
      // 其余定向干扰技能 (封穴/蒙眼/逼牌/以柔/赶尽/陷阱/雾里看花) 均有完整四道防御链,
      // 护罩设计口径为「整街全挡干扰」、以静制动为「第一个指向自己的干扰」, 凝视同属干扰类不得例外。
      // 被挡时不发公开日志 (与封穴被挡口径一致)。
      if (t.streetDefense === 'aegis') {
        t.defenseFired = true; p.skillsUsed['deathstare'] = true;
        this.log('你的「死亡凝视」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (this._stillBlock(t, pid)) { // v1.21 以静制动: 无声抵消 (被挡时不公开)
        p.skillsUsed['deathstare'] = true;
        this.log('你的「死亡凝视」落空了(未能生效)', pid);
        return;
      }
      if (this._scoundrelBlock(t, pid)) { // v1.21 死皮赖脸: 无声抵消 (被挡时不公开)
        p.skillsUsed['deathstare'] = true;
        this.log('你的「死亡凝视」落空了(未能生效)', pid);
        return;
      }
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
    /* ---------- v1.21 第二批新角色技能 ---------- */
    // 一眼穿心: 对手两张底牌中点数较高一张的完整牌面 (由牌定, 不可自选; 同点取先手位)
    _doPierce(pid, skill) {
      const p = this.player(pid);
      let t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid || t.hole.length < 2) return; // 目标失效: 不消耗
      const origT = t;
      t = this._luckChain(pid, t, 'pierce'); // 狗屎运改指: 穿到的将是新目标的大牌
      const shownT = (t && t.id !== origT.id) ? origT : t; // v1.24 #4: 反馈按原目标呈报
      p.skillsUsed['pierce'] = true;
      const slot = t.hole[1].rank > t.hole[0].rank ? 1 : 0;
      const c = t.hole[slot];
      if (this._counterintelIntercept(t, pid)) {
        // v1.24 #6 反间之计: 改发形态合格的假牌面 (取材排除侦查者已知牌), 不再回「一无所获」
        const fake = this._fakeFaceFor(p, c);
        this._giveIntel(p, { kind: 'pierce', targetId: shownT.id, realId: t.id, slot: slot, rank: fake.rank, suit: fake.suit, card: rankStr(fake.rank) + SUIT_CN[fake.suit], street: this.street, stale: false }, null,
          '你用「一眼穿心」看穿 ' + shownT.name + ' 的大牌: ' + rankStr(fake.rank) + SUIT_CN[fake.suit]);
        return;
      }
      if (this._decoyIntercept(t)) {
        // v1.24 #5 替身娃娃假情报: 假牌面从侦查者无从验证的牌里取 (旧实现全随机生成,
        // 约一成概率正好是侦查者已知的牌、撞车即当场证伪); 文案与真结果逐字同构
        const fake = this._fakeFaceFor(p, c);
        this._giveIntel(p, { kind: 'pierce', targetId: shownT.id, realId: t.id, slot: slot, rank: fake.rank, suit: fake.suit, card: rankStr(fake.rank) + SUIT_CN[fake.suit], street: this.street, stale: false }, null,
          '你用「一眼穿心」看穿 ' + shownT.name + ' 的大牌: ' + rankStr(fake.rank) + SUIT_CN[fake.suit]);
        return;
      }
      // 真假如梦对穿心天然无效: 穿心按大小取牌、不按牌位取数, 不在造假范围内 (全是真数据, 技能描述口径)
      this._giveIntel(p, { kind: 'pierce', targetId: shownT.id, realId: t.id, slot: slot, rank: c.rank, suit: c.suit, card: cardStr(c), street: this.street, stale: false },
        { uid: c.uid, cardId: c.id },
        '你用「一眼穿心」看穿 ' + shownT.name + ' 的大牌: ' + cardStr(c));
      this._triggerWarning(t, pid, 'pierce');
    }
    // 赶尽杀绝: 公开禁止弃牌 (干扰链: 护罩/以静/死皮赖脸)
    _doRuthless(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) { this.log('「赶尽杀绝」失败: 目标失效(不消耗技能)', pid); return; }
      if (t.streetDefense === 'aegis') {
        t.defenseFired = true; p.skillsUsed['ruthless'] = true;
        this.log('你的「赶尽杀绝」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (this._stillBlock(t, pid)) { p.skillsUsed['ruthless'] = true; this.log('你的「赶尽杀绝」落空了(未能生效)', pid); return; }
      if (this._scoundrelBlock(t, pid)) { p.skillsUsed['ruthless'] = true; this.log('你的「赶尽杀绝」落空了(未能生效)', pid); return; }
      p.skillsUsed['ruthless'] = true;
      t.noFoldStreet = this.street; // 作用于下注行为: submitAction 的 fold 在本街被拒
      // 公开放话: 全桌可见是谁在逼他
      this.publicLog(p.name + ' 放话「赶尽杀绝」: ' + t.name + ' 本街不许弃牌,只能跟到底或把筹码留下!');
      this._triggerWarning(t, pid, 'ruthless');
    }
    // 请君入瓮: 暗中设局 (干扰链在设局街判定); 触发判定在下一街结算后 (_checkTraps)
    _doTrap(pid, skill) {
      const p = this.player(pid);
      // 猎杀修复 (通宵第二轮 E57): 转牌街已是最后一个技能街, 下一街河牌没有技能阶段,
      // 此时设局永无触发机会 (AI 侧早已只在 street<=1 设局)。提交即拒、不消耗,
      // 与翻前魔术换景/移花接木/雾里看花等「本街不可用」的失败口径一致。
      if (this.street >= 2) {
        this.log('「请君入瓮」失败: 转牌街已是最后一个技能街,下一街河牌没有技能阶段,陷阱无法触发(不消耗技能)', pid);
        return;
      }
      const t = this.player(skill.targetId);
      if (!t || t.folded || t.id === pid) { this.log('「请君入瓮」失败: 目标失效(不消耗技能)', pid); return; }
      if (t.streetDefense === 'aegis') {
        t.defenseFired = true; p.skillsUsed['trap'] = true;
        this.log('你的「请君入瓮」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (this._stillBlock(t, pid)) { p.skillsUsed['trap'] = true; this.log('你的「请君入瓮」落空了(未能生效)', pid); return; }
      if (this._scoundrelBlock(t, pid)) { p.skillsUsed['trap'] = true; this.log('你的「请君入瓮」落空了(未能生效)', pid); return; }
      p.skillsUsed['trap'] = true;
      t.trapBy = pid; t.trapStreet = this.street;
      this.log('你用「请君入瓮」暗中给 ' + t.name + ' 设下了陷阱: 若他下一街提交主动技能,其一张底牌将被当众亮出', pid);
      this._triggerWarning(t, pid, 'trap');
    }
    // 请君入瓮触发核查: 在陷阱街的下一街技能结算完毕后调用 (见 _resolveSkills 尾部)
    _checkTraps() {
      for (const q of this.players) {
        if (q.trapBy == null || q.trapStreet !== this.street - 1) continue;
        const by = q.trapBy;
        q.trapBy = null; q.trapStreet = -1;
        if (q.folded || !q.hole.length) continue;
        const usedKey = q.streetSkillUsed;
        if (!usedKey || !SKILLS[usedKey] || SKILLS[usedKey].kind !== 'active') continue; // 没发动主动技能: 陷阱落空, 无声消散
        const slot = Math.floor(this.rand() * q.hole.length);
        const c = q.hole[slot];
        q.revealedUids[c.uid] = true;
        // 系统公开: 全桌可见 (亮牌走与枪口逼牌同一公开通道, 证据在 L6 统一刷新)
        this.publicLog('🪤 「请君入瓮」触发: ' + q.name + ' 本街提交了主动技能,踩中了暗局——他的一张底牌被当众亮出: ' + cardStr(c));
        const setter = this.player(by);
        if (setter) this.log('你设下的「请君入瓮」陷阱触发了: ' + q.name + ' 的一张底牌已被亮出', by);
      }
    }
    // 暗度陈仓: 牌堆顶一张沉底; v1.24 审计修复 (#11): 与控牌洗牌同方向 — 附带微量
    // 自知信息: 沉底时只有使用者瞥见了那张牌 (私下情报+日志, 第三方零痕迹)
    _doFerrypath(pid) {
      const p = this.player(pid);
      if (!this.deck.length) return;
      p.skillsUsed['ferrypath'] = true;
      const c = this.deck.pop();
      this.deck.unshift(c);
      this._staleDeckIntel(); // 牌序已变, 此前窃得的牌序情报过期
      this._giveIntel(p, { kind: 'ferrypath', cardId: c.id, card: cardStr(c), street: this.street, stale: false },
        { uid: c.uid, cardId: c.id },
        '你用「暗度陈仓」把牌堆顶的一张牌沉到了堆底: 沉底的是 ' + cardStr(c) + '(只有你瞥见了它)');
    }
    // 小偷小摸: 看顶两张, 可对调 (先动手再投递情报 — 投递的是动手之后的真实牌序)
    _doPeeksneak(pid, skill) {
      const p = this.player(pid);
      if (!this.deck.length) { this.log('「小偷小摸」失败: 牌堆已空(不消耗技能)', pid); return; }
      p.skillsUsed['peeksneak'] = true;
      const n = this.deck.length;
      let swapped = false;
      if (skill.swap && n >= 2) {
        const tmp = this.deck[n - 1]; this.deck[n - 1] = this.deck[n - 2]; this.deck[n - 2] = tmp;
        swapped = true;
        this._staleDeckIntel(); // 牌序被动过: 他人此前窃得的牌序过期 (自己的情报在动手之后投递, 不受影响)
      }
      const top2 = this.deck.slice(-2).reverse(); // [下一张, 再下一张]
      this._giveIntel(p, { kind: 'peeksneak', cards: top2.map(c => ({ cardId: c.id, card: cardStr(c) })), swapped: swapped, boardLen: this.board.length, street: this.street, stale: false },
        top2.map(c => ({ uid: c.uid, cardId: c.id })),
        '你用「小偷小摸」看了牌堆顶两张: ' + top2.map(cardStr).join('、') + (swapped ? '(你已悄悄对调了它们的顺序)' : ''));
    }
    // 烂牌翻身: 自己一张底牌与弃牌堆随机一张对换 (物理定位容器后真交换; 造牌标记随牌走)
    _doScrapflip(pid, skill) {
      const p = this.player(pid);
      const slot = skill.slot | 0;
      if (!p.hole[slot]) return;
      // 猎杀修复 (通宵第六轮 R6lk): 牌位锁双向 — 烂牌翻身须查锁 (被换牌/借刀/移花锁定过的牌位不可再动,
      // 不消耗), 成功后设锁 (同街后行的换牌类技能须被拒)。与 _doSwap/_doBorrowknife 同口径。
      if (this.streetLocks.has(pid + ':' + slot)) {
        this.log('「烂牌翻身」失败: 牌位已被锁定(不消耗技能,下阶段可再用)', pid); return;
      }
      const pool = this._discardPool();
      if (!pool.length) { this.log('「烂牌翻身」失败: 弃牌堆为空(不消耗技能)', pid); return; }
      const drawn = pool[Math.floor(this.rand() * pool.length)];
      const given = p.hole[slot]; // 猎杀修复 (通宵第六轮 R6bk4): 扔回弃牌堆的牌, 施与方保留已知记账
      // 物理定位 drawn 的容器: discard 数组, 或某位已弃牌玩家的底牌位
      let holder = null, holderSlot = -1;
      const di = this.discard.findIndex(c => c.uid === drawn.uid);
      if (di >= 0) { this.discard[di] = p.hole[slot]; }
      else {
        for (const q of this.players) {
          if (!q.folded) continue;
          const hi = q.hole.findIndex(c => c.uid === drawn.uid);
          if (hi >= 0) { holder = q; holderSlot = hi; break; }
        }
        if (!holder) { this.log('「烂牌翻身」失败: 弃牌堆状态异常(不消耗技能)', pid); return; }
        // 猎杀修复 (通宵第七轮 R6b-m): 捞回的牌若来自某位已弃牌玩家的底牌位, 给出的牌不得
        // 塞进该玩家的底牌位 — 否则该玩家视图里会出现一张自己从未持有过的牌 (信息泄露),
        // 且该牌既不在 discard 数组里 (耳听八方听不到) 也不在弃牌堆口径内。与废牌回收同
        // 口径: 把捞回的牌从持有者底牌里取出, 给出的牌进 discard 数组。
        holder.hole.splice(holderSlot, 1);
        this.discard.push(p.hole[slot]);
      }
      p.hole[slot] = drawn;
      p.skillsUsed['scrapflip'] = true;
      p.knownExtra.push({ uid: given.uid, cardId: given.id }); // R6bk4: 与飞牌换底记账同口径
      this.streetLocks.add(pid + ':' + slot); // R6lk: 成功后锁定本牌位
      this._markStale(pid, slot);
      // 猎杀修复 (通宵第八轮 R8z7): 该牌位正被发功蒙眼遮蔽时, 捞回牌的牌面不得出现在日志里
      // (与飞牌换底 BUG-B 同口径); 造牌标记提示同样是该牌的属性, 被遮时一并隐去。
      const scMasked = !!(p.maskedSlots && p.maskedSlots[slot]);
      this.log('你用「烂牌翻身」把一张底牌扔回弃牌堆,闭眼捞回了 ' + (scMasked ? '一张被遮蔽的牌(该牌位被蒙眼,你暂时看不见它)' : cardStr(drawn) + (drawn.forgedBy ? '(这张牌带着造牌责任标记,标记随牌——日后重复被他人掌握,造牌者照常被判罚)' : '')), pid);
    }
    // 雾里看花: 只在目标的视图层换一张公共牌的脸 (真实牌面与结算一分不动)
    _doFogview(pid, skill) {
      const p = this.player(pid);
      const t = this.player(skill.targetId);
      const bi = skill.boardIdx | 0;
      const fakeRank = skill.fakeRank | 0, fakeSuit = skill.fakeSuit;
      if (!t || t.folded || t.id === pid || !this.board.length || !this.board[bi] || fakeRank < 2 || fakeRank > 14 || !SUITS.includes(fakeSuit)) {
        this.log('「雾里看花」失败: 目标或牌面无效(不消耗技能)', pid); return;
      }
      if (t.streetDefense === 'aegis') {
        t.defenseFired = true; p.skillsUsed['fogview'] = true;
        this.log('你的「雾里看花」被 ' + t.name + ' 的「功力护罩」挡下了', pid);
        return;
      }
      if (this._stillBlock(t, pid)) { p.skillsUsed['fogview'] = true; this.log('你的「雾里看花」落空了(未能生效)', pid); return; }
      if (this._scoundrelBlock(t, pid)) { p.skillsUsed['fogview'] = true; this.log('你的「雾里看花」落空了(未能生效)', pid); return; }
      p.skillsUsed['fogview'] = true;
      // 猎杀修复 (通宵第九轮 R9d4): viewFog 原为单对象, 同街两名如梦对同一目标的不同
      // 公共牌各施一次雾时, 后一次整体覆盖前一次, 先落的假面无声失效 (技能已消耗)。
      // 改为按公共牌 uid 分键存放, 两处假面并存; 同一张牌两次雾仍以后一次为准
      // (冲突时后胜, 与旧口径一致)。无雾时仍为 null (旧测试的 !viewFog / == null 断言不变)。
      if (!t.viewFog) t.viewFog = {};
      t.viewFog[this.board[bi].uid] = { street: this.street, rank: fakeRank, suit: fakeSuit };
      this.log('你用「雾里看花」: 本街内 ' + t.name + ' 眼中的公共牌 ' + cardStr(this.board[bi]) + ' 会看起来像 ' + rankStr(fakeRank) + SUIT_CN[fakeSuit] + '(只有他一个人被蒙在鼓里)', pid);
      this._triggerWarning(t, pid, 'fogview');
    }
    // 心有灵犀: 某点数在牌堆中的存量与前/中/后段分布 (不涉及任何具体牌面)
    _doResonance(pid, skill) {
      const p = this.player(pid);
      const bi = skill.boardIdx | 0;
      if (!this.board.length || !this.board[bi]) { this.log('「心有灵犀」失败: 尚无公共牌(不消耗技能)', pid); return; }
      p.skillsUsed['resonance'] = true;
      let rank = this.board[bi].rank;
      // v1.24 审计修复 (#1 雾里看花配套): 施放者本人正被雾笼罩这张公共牌时, 他眼里
      // 这张牌是假面 — 共鸣按他所见的假面点数感应并回话, 否则结果点数与他视图里
      // 的牌面对不上, 等于当场对穿 (与发牌日志回溯改写同一条一致性原则)
      if (p.viewFog && p.viewFog[this.board[bi].uid] && p.viewFog[this.board[bi].uid].street === this.street) rank = p.viewFog[this.board[bi].uid].rank;
      const n = this.deck.length;
      const seg = [0, 0, 0];
      let count = 0;
      let nearest = -1; // v1.24 #14 心有灵犀粒度升级: 最近一张同点牌距堆顶的张数 (0=就是顶牌)
      for (let i = 0; i < n; i++) {
        if (this.deck[i].rank !== rank) continue;
        count++;
        const fromTop = n - 1 - i; // 0 = 牌堆顶 (下一张)
        if (nearest < 0 || fromTop < nearest) nearest = fromTop;
        seg[Math.min(2, Math.floor(fromTop / Math.max(1, Math.ceil(n / 3))))]++;
      }
      this._giveIntel(p, { kind: 'resonance', rank: rank, count: count, seg: seg, nearest: count ? nearest : null, street: this.street, stale: false }, null,
        '你用「心有灵犀」感应: 牌堆里还剩 ' + count + ' 张' + rankStr(rank) + '(前段 ' + seg[0] + ' 张、中段 ' + seg[1] + ' 张、后段 ' + seg[2] + ' 张)' + (count ? ';最近的一张' + (nearest === 0 ? '就是牌堆顶' : '距堆顶 ' + nearest + ' 张') : ''));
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
      // 猎杀修复 (通宵第八轮 R8z9): 该牌位正被发功蒙眼遮蔽时, 改后牌的牌面不得出现在日志里 —
      // 花色是被蒙者本不知的信息 (与飞牌换底 BUG-B 同口径); 点数是本人选定的, 不另行提示。
      const fgMasked = !!(p.maskedSlots && p.maskedSlots[slot]);
      this.log('你用「搓牌变牌」把一张底牌改成了 ' + (fgMasked ? '一张被遮蔽的牌(该牌位被蒙眼,你暂时看不见它)' : cardStr(c)) + '(责任标记已生成,摊牌重复将被判负)', pid);
      // v1.21 杀手直觉 (海棠被动): 在局的每名海棠每街至多收到一次匿名警示 —
      // 只知「有人造牌」, 不知是谁/造了什么; 直投不入延迟队列 (不受梦境干扰延迟, 见技能描述)
      for (const q of this.players) {
        if (q.role === 'haitang' && !q.folded && q.id !== pid && q.killerStreet !== this.street) {
          q.killerStreet = this.street;
          q.intel.push({ kind: 'killerinstinct', street: this.street, stale: false });
          this.log('🔪 你的「杀手直觉」察觉到: 本街有人造牌(不知是谁、造了什么牌)', q.id);
        }
      }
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
      const origT = t;
      t = this._luckChain(pid, t, 'swap', q => !this.streetLocks.has(q.id + ':' + tSlot));
      // v1.24 #4 狗屎运: 给施术者的成功回执按原目标呈报 (换到的牌是真的, 只是不点名实际换牌对象)
      const shownT = (t && t.id !== origT.id) ? origT : t;
      tKey = t.id + ':' + tSlot;
      // 猎杀修复 (通宵第二轮 E61): 改指后的实际目标须重过反客为主钩子 — L5 分发前钩子只见原目标,
      // 技能弹到提交了反客为主的侯赛因身上时原先不记账 (与借刀双目标已修的 D1 同类问题)。
      this._turnhostHook({ pid: pid, skill: { type: 'swap', targetId: t.id } });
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
      if (def === 'vindictive' && !t.defenseFired) {
        // v1.21 睚眦必报: 抵消操控 + 暗中记下发动者 (街末才告知防御者身份, 此刻不点名)
        t.defenseFired = true; t.defenseAttackerId = pid; p.skillsUsed['swap'] = true;
        this.log('你的「瞬间换牌」被 ' + t.name + ' 的「睚眦必报」抵消了!', pid);
        this.log('你用「睚眦必报」抵消了一次指向你的操控(发动者身份将在街末私下告知你)', t.id);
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
        this._staleDeckIntel(); // v1.21 牌堆被动过, 窃得的牌序情报过期
        if (p.fakeHole) p.fakeHole[mySlot] = { uid: topCard.uid, rank: topCard.rank, suit: topCard.suit, id: topCard.id };
        p.knownExtra.push({ uid: myCard.uid, cardId: myCard.id });
        this.streetLocks.add(myKey); this.streetLocks.add(tKey);
        this._markStale(pid, mySlot);
        this.log('你用「瞬间换牌」与 ' + shownT.name + ' 交换底牌,你换到的牌是 ' + this._swapGainText(p, mySlot, topCard), pid);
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
        this.log('你用「瞬间换牌」与 ' + shownT.name + ' 交换底牌,你换到的牌是 ' + this._swapGainText(p, mySlot, fake[mySlot]), pid);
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
      this.log('你用「瞬间换牌」与 ' + shownT.name + ' 交换底牌,你换到的牌是 ' + this._swapGainText(p, mySlot, p.hole[mySlot]), pid);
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
      const origA = A, origB = B;
      A = this._luckChain(pid, A, 'borrowknife', q => q.id !== B.id && !this.streetLocks.has(q.id + ':' + slotA));
      B = this._luckChain(pid, B, 'borrowknife', q => q.id !== A.id && !this.streetLocks.has(q.id + ':' + slotB));
      // v1.24 #4 狗屎运: 给施术者的回执按原目标呈报 (两侧实际换牌对象不点名)
      const shownA = (A && A.id !== origA.id) ? origA : A;
      const shownB = (B && B.id !== origB.id) ? origB : B;
      keyA = A.id + ':' + slotA; keyB = B.id + ':' + slotB;
      // 猎杀修复 (通宵第二轮 E62): 与 _doSwap 同理 — 改指后的实际两侧须重过反客为主钩子,
      // 否则一侧弹到提交了反客为主的侯赛因身上时不记账。
      this._turnhostHook({ pid: pid, skill: { type: 'borrowknife', targetId: A.id, target2Id: B.id } });
      // 死亡凝视: 任一侧是凝视过攻击者的龙五 -> 落空 (已消耗)
      if (this._staredBlock(pid, A, 'borrowknife') || this._staredBlock(pid, B, 'borrowknife')) return;
      const sides = [{ t: A, slot: slotA }, { t: B, slot: slotB }];
      // 硬防御检查 (按 A→B 顺序, 只触发第一个): 整次失败
      for (const s of sides) {
        const def = s.t.streetDefense;
        if (def === 'vindictive' && !s.t.defenseFired) {
          // v1.21 睚眦必报: 整次抵消 + 暗中记下发动者 (街末告知身份)
          s.t.defenseFired = true; s.t.defenseAttackerId = pid; p.skillsUsed['borrowknife'] = true;
          this.log('你的「借刀换牌」失败了(被其中一方的防御抵消,对方不告诉你是哪一侧)', pid);
          this.log('你用「睚眦必报」抵消了一次指向你的操控(发动者身份将在街末私下告知你)', s.t.id);
          this._triggerWarning(s.t, pid, 'borrowknife');
          return;
        }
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
        this.log('你用「借刀换牌」让 ' + shownA.name + ' 与 ' + shownB.name + ' 各出一张底牌互换', pid);
        this.log('你用「暗中反制」秘密抵消了 ' + p.name + ' 的「借刀换牌」,对方已收到假成功反馈', counterSide.t.id);
        this._triggerWarning(counterSide.t, pid, 'borrowknife');
        return;
      }
      // 执行交换: 无障眼 = A⇄B; 一侧障眼 = 三方轮转 (障眼侧收牌堆顶, 另一侧收障眼侧原牌, 牌堆收另一侧的牌); 两侧障眼 = 各自与牌堆换
      p.skillsUsed['borrowknife'] = true;
      const cardA = A.hole[slotA], cardB = B.hole[slotB];
      const misA = A.streetDefense === 'misdirect' && !A.defenseFired;
      const misB = B.streetDefense === 'misdirect' && !B.defenseFired;
      if (misA || misB) this._staleDeckIntel(); // v1.21 障眼轮转/各自换牌堆都动了牌堆, 窃得的牌序情报过期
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
        // 猎杀修复 (通宵第六轮 R6bk2): 两侧与牌堆换牌, 各自给出的牌同样记账 (与换牌双侧记账同口径)
        const ra = deckSwap(A, slotA), rb = deckSwap(B, slotB);
        A.knownExtra.push({ uid: ra.given.uid, cardId: ra.given.id });
        B.knownExtra.push({ uid: rb.given.uid, cardId: rb.given.id });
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
        // 猎杀修复 (通宵第六轮 R6bk1): 障眼侧给出的牌同样记账 (与换牌双侧记账同口径: 给出者保留已知)
        M.knownExtra.push({ uid: mCard.uid, cardId: mCard.id });
      } else {
        A.hole[slotA] = cardB; B.hole[slotB] = cardA;
        if (A.fakeHole) A.fakeHole[slotA] = { uid: cardB.uid, rank: cardB.rank, suit: cardB.suit, id: cardB.id };
        if (B.fakeHole) B.fakeHole[slotB] = { uid: cardA.uid, rank: cardA.rank, suit: cardA.suit, id: cardA.id };
        A.knownExtra.push({ uid: cardA.uid, cardId: cardA.id });
        B.knownExtra.push({ uid: cardB.uid, cardId: cardB.id });
      }
      this.streetLocks.add(keyA); this.streetLocks.add(keyB);
      this._markStale(A.id, slotA); this._markStale(B.id, slotB);
      this.log('你用「借刀换牌」让 ' + shownA.name + ' 与 ' + shownB.name + ' 各出一张底牌互换', pid);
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

    /* ---------- 证据系统 (系统记账, 荷官自动判罚) ---------- */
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
    /* 系统核查: 扫描每位未弃牌玩家的已知牌 (本人底牌+公共牌+情报已知牌),
     * 找出全部「证据成立」的造牌者: 同一张牌在其已知集合里出现两份,
     * 且其中一份的责任标记 (forgedBy) 指向他人。记账全程是系统内部行为,
     * 不向任何玩家发送提示。返回 [{offenderId, cardId}] (同一造牌者只报一次)。 */
    _findForgeOffenses() {
      const found = new Map(); // offenderId -> cardId
      for (const p of this.players) {
        if (p.folded) continue;
        const byId = {};
        for (const inst of this._knownInstances(p)) {
          (byId[inst.cardId] = byId[inst.cardId] || []).push(inst);
        }
        for (const cid of Object.keys(byId)) {
          const list = byId[cid];
          if (list.length < 2) continue;
          for (const x of list) {
            if (x.forgedBy && x.forgedBy !== p.id && !found.has(x.forgedBy)) found.set(x.forgedBy, cid);
          }
        }
      }
      return [...found.entries()].map(([offenderId, cardId]) => ({ offenderId, cardId }));
    }
    /* 荷官自动判罚 (v1.21 规则变更, Louis 拍板): 取消玩家主动指控 —— 每个证据
     * 刷新时点统一核查, 证据成立即由荷官当场宣判: 造牌者强制弃牌、本手已投入
     * 筹码全部损失 (本街未被跟注的超额下注退回, 与原指控成立口径一致)。
     * 判罚不依赖任何玩家的操作与时机; 造牌者已弃牌则不重复判罚。 */
    _refreshAllEvidence() {
      for (const off of this._findForgeOffenses()) {
        const offender = this.player(off.offenderId);
        if (!offender || offender.folded) continue;
        // 退回未被跟注的当前街超额下注
        const maxOther = Math.max(0, ...this.players.filter(x => x.id !== offender.id && !x.folded).map(x => x.streetBet));
        const excess = Math.max(0, offender.streetBet - maxOther);
        if (excess > 0) { offender.chips += excess; offender.streetBet -= excess; offender.totalInvested -= excess; }
        offender.folded = true; offender.acted = true;
        for (const c of offender.hole) this.streetFoldDiscards.push(c); // v1.9: 强制弃牌同样计入本街弃牌
        this.publicLog('🚨 荷官判罚: ' + offender.name + ' 的造牌(重复的 ' + off.cardId + ')被识破,强制弃牌,损失已投入筹码');
      }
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
      // v1.21 赶尽杀绝: 本街被公开禁止弃牌 — fold 直接拒绝 (在亮牌待决之前判定, 避免误清待决)
      if (type === 'fold' && p.noFoldStreet === this.street) return false;
      // v1.21 枪口逼牌待决: 必须先亮牌 (或先弃牌 — 弃牌则不再亮)
      if (p.pendingReveal) {
        if (type === 'fold') p.pendingReveal = null;
        else return false;
      }
      // v1.8 将计就计待决: 有待决选择时必须先选 (或先弃牌 — 弃牌即默认保留换来的牌)
      if (p.pendingChoice) {
        if (type === 'fold') p.pendingChoice = null;
        else return false;
      }
      if (type === 'fold') {
        p.folded = true; p.acted = true;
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
        if (p.noRaiseStreet === this.street) return false; // v1.21 以柔克刚: 本街不可加注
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
        if (p.noRaiseStreet === this.street && to > this.currentBet) return false; // v1.21 以柔克刚: 全下只能到跟注额, 超出即加注, 拒绝
        const raiseSize = to - this.currentBet;
        const isRaiseAllin = to > this.currentBet;
        const paidAmt = p.chips;
        this._pay(p, p.chips);
        if (isRaiseAllin) {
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
      // v1.21 枪口逼牌: 整街未能轮到行动者 (如已全下) 在街末自动亮出泄露最少的一张
      for (const p of this.players) if (p.pendingReveal) this._autoReveal(p);
      this._flushDefenseNotices();
      this._deliverEavesdrop();
      for (const p of this.players) {
        this._deliverDelayed(p);
        p.staredBy = {}; p.foggedBy = null; p.foggedStreet = -1; p.pendingChoice = null; p.pendingReveal = null;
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
      this._checkSnipeMarks(); // v1.21: 被发出的公共牌可能正是狙击标记的牌
      if (allAllin || actives.filter(p => !p.allin).length <= 0) {
        // 全部全下: 直接补完公共牌进摊牌 (技能阶段跳过)
        while (this.board.length < 5) this.board.push(this.deck.pop());
        this._checkSnipeMarks();
        this._showdown(); return;
      }
      if (actives.filter(p => !p.allin).length === 1 && this.street <= 3) {
        // 只剩一人未全下且无人可跟注行动: 若其余皆全下, 仍需走下注轮(可让牌) — 由 _beginBetting 自动处理
      }
      this._beginSkillPhaseOrBetting();
    }
    _endHandByFold() {
      if (this.phase === 'complete') return;
      // 猎杀修复 (通宵第一轮 A1b): 零存活者守卫 — 若全员同时失去资格 (理论极端态:
      // 多名造牌者在同一证据检查点被荷官判罚且无第三方存活), 原先 winner 为空时
      // 底池 totalInvested 无人认领、result 不设, 筹码凭空消失。改为作废退款 (与摊牌同罪作废同口径)。
      if (this.activePlayers().length === 0) {
        for (const f of this.pendingFakes) {
          const atk = this.player(f.attackerId), def = this.player(f.defenderId);
          if (atk) { atk.fakeHole = null; this.log('🎭 回放揭晓: ' + def.name + ' 曾用「暗中反制」抵消了你的「瞬间换牌」,你看到的换牌是假的', atk.id); }
        }
        this.pendingFakes = [];
        for (const p of this.players) { if (p.totalInvested > 0) { p.chips += p.totalInvested; p.totalInvested = 0; } p.pendingChoice = null; p.pendingReveal = null; }
        this.result = { winners: [], voidHand: true, message: '全员失去资格,本手作废,各自收回投入' };
        this.publicLog('⚖ ' + this.result.message);
        this.phase = 'complete';
        return;
      }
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
      for (const p of this.players) { this._deliverDelayed(p); p.pendingChoice = null; p.pendingReveal = null; p.maskedSlots = {}; p.hypnotizedBy = null; p.hypnotizedStreet = -1; }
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
        // v1.21 雾里看花: 只有被雾者本人的视图里, 被雾的公共牌显示为假面 (其他人视图与结算口径不变)
        // 猎杀修复 (通宵第九轮 R9d4): viewFog 为按公共牌 uid 分键的假面表 (同街多雾并存)
        board: this.board.map(c => (me && me.viewFog && me.viewFog[c.uid] && me.viewFog[c.uid].street === this.street)
          ? { rank: me.viewFog[c.uid].rank, suit: me.viewFog[c.uid].suit, id: cardStr(me.viewFog[c.uid]), str: cardStr(me.viewFog[c.uid]), uid: c.uid }
          : pub(c)),
        pot: this.potTotal(),
        currentBet: this.currentBet,
        actorId: this.currentActorId,
        handIndex: this.handIndex,
        awaiting: [...this.awaiting],
        priority: this.priorityOrder(),
        result: this.result,
        // 公开信息白名单: 其他玩家对象绝不携带 skillsUsed / streetDefense /
        // defenseFired 等任何技能与防御状态 —— 技能秘密提交, 只有本人的 me 里才有自己的技能状态
        players: this.players.map(p => ({
          id: p.id, name: p.name, role: p.role, roleName: ROLES[p.role].name,
          chips: p.chips,
          streetBet: p.streetBet,
          totalInvested: p.totalInvested,
          folded: p.folded, allin: p.allin, isButton: this.players[this.buttonIdx] === p,
          holeCount: p.hole.length,
          // v1.21 枪口逼牌亮牌: 未摊牌时, 已亮出的底牌位返回牌面、未亮的仍为 null (全桌可见, 公开信息);
          // 摊牌沿用原口径整手亮出
          hole: (showdown && !p.folded) ? p.hole.map(pub)
            : (p.revealedUids && !p.folded && Object.keys(p.revealedUids).length
              ? p.hole.map(c => p.revealedUids[c.uid] ? pub(c) : null) : null)
        })),
        logs: this.logs.filter(l => !l.to || l.to === forId || (Array.isArray(l.to) && l.to.includes(forId))).map(l => (l.altFor === forId && l.altText) ? l.altText : l.text)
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
          intel: me.intel.map(it => { const c = { ...it }; delete c.realId; return c; }),
          // v1.8: pendingChoice 供 HUD 渲染将计就计二选一; skills 带 sealed 标记供技能窗置灰
          pendingChoice: me.pendingChoice ? { type: me.pendingChoice.type } : null,
          // v1.21: pendingReveal 供 HUD 渲染枪口逼牌自选亮牌; noRaise 供 HUD 禁用加注控件
          pendingReveal: me.pendingReveal ? { type: 'reveal' } : null,
          noRaise: me.noRaiseStreet === this.street,
          // v1.21 第二批: noFold 供 HUD/AI 禁用弃牌 (赶尽杀绝); noActiveSkills 供技能面板置灰主动技能 (死皮赖脸代价)
          noFold: me.noFoldStreet === this.street,
          noActiveSkills: !!me.noActiveHand,
          skills: ROLES[me.role].skills.map(k => ({
            key: k, name: SKILLS[k].name, kind: SKILLS[k].kind, desc: SKILLS[k].desc,
            used: !!me.skillsUsed[k], sealed: !!(me.sealed && me.sealed[k])
          })),
          streetDefense: me.streetDefense,
          // v1.18: 本街已用技能 (防御与主动平级共用名额); 仅本人视图携带, 供技能面板显示本街状态
          streetSkillUsed: me.streetSkillUsed
        };
      }
      /* v1.24 审计修复 (#1 雾里看花): 只改视图牌面会被被雾者自己的发牌日志当街
       * 对穿 — 发牌永远发生在同街技能阶段之前, 真面目早已写进他本人的公开日志
       * (「翻牌: X Y Z」), 界面牌面与日志一对即现形。被雾者视图内的全部呈现必须
       * 自洽: 本街内, 其日志文本与情报面板里涉及被雾公共牌的牌面一律按假面呈报
       * (仅被雾者本人; 雾散/下街后全部恢复真面目, 与牌面恢复同一时点)。 */
      if (me && me.viewFog) {
        const byGlyph = {}, byId = {};
        for (const uid of Object.keys(me.viewFog)) {
          const f = me.viewFog[uid];
          if (!f || f.street !== this.street) continue;
          const real = this.board.find(c => String(c.uid) === String(uid));
          if (!real) continue;
          byGlyph[cardStr(real)] = rankStr(f.rank) + SUIT_CN[f.suit];
          byId[real.id] = rankStr(f.rank) + SUIT_CN[f.suit];
        }
        const glyphs = Object.keys(byGlyph);
        if (glyphs.length) {
          // 两段替换防串扰: 假面可能与场上另一张真牌同名, 先占位再回填
          view.logs = view.logs.map(txt => {
            let s = txt;
            glyphs.forEach((g, i) => { s = s.split(g).join('\u0001' + i + '\u0002'); });
            glyphs.forEach((g, i) => { s = s.split('\u0001' + i + '\u0002').join(byGlyph[g]); });
            return s;
          });
          if (view.me) {
            view.me.intel = view.me.intel.map(it => {
              if (it.kind === 'peek' || it.kind === 'prophecy') {
                return byId[it.cardId] ? { ...it, card: byId[it.cardId] } : it;
              }
              if (it.kind === 'stealseq') {
                if (!(it.cards || []).some(cid => byId[cid])) return it;
                return { ...it, cardStrs: (it.cards || []).map((cid, i) => byId[cid] || (it.cardStrs || [])[i]) };
              }
              if (it.kind === 'peeksneak') {
                if (!(it.cards || []).some(c => c && byId[c.cardId])) return it;
                return { ...it, cards: (it.cards || []).map(c => (c && byId[c.cardId]) ? { ...c, card: byId[c.cardId] } : c) };
              }
              if (it.kind === 'snipe') {
                return byId[it.cardId] ? { ...it, cardId: byId[it.cardId] } : it;
              }
              return it;
            });
          }
        }
      }
      return view;
    }
  }

  return { Engine, ROLES, SKILLS, SKILL_CLASS, STREET_NAMES, evaluate7, handName, cardStr, rankStr, mulberry32, formatBB, toBB };
});
