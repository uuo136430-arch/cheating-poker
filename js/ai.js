/* ============================================================
 * AI 对手策略 (纯 JS, 无依赖): 按角色 + 街道的技能使用策略与下注策略
 * UMD: Node 下 module.exports, 浏览器下 window.PokerAI
 * 所有决策函数签名 (E, engine, playerId, rnd): rnd 为 [0,1) 随机源, 便于模拟复现
 * 约束: 严格遵守引擎规则 — 每技能每手一次、每街至多 1 个主动技能、防御预置即本手已用
 * ============================================================ */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./engine.js'));
  else root.PokerAI = factory(root.PokerEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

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

  /* ---------- 牌力估计 0..1 ---------- */
  function estimateStrength(e, p) {
    if (!p.hole || p.hole.length < 2) return 0;
    if (!e.board.length) {
      const r1 = p.hole[0].rank, r2 = p.hole[1].rank;
      let s = (Math.max(r1, r2) / 14) * 0.35 + (Math.min(r1, r2) / 14) * 0.15;
      if (r1 === r2) s += 0.35;
      if (p.hole[0].suit === p.hole[1].suit) s += 0.05;
      return Math.min(1, s);
    }
    const sc = E.evaluate7([...p.hole, ...e.board]);
    return [0.28, 0.45, 0.56, 0.66, 0.73, 0.8, 0.88, 0.94, 0.99][sc[0]];
  }

  /* ---------- 防御预置策略 ----------
   * 防御和其它技能一样每手只能用一次(预置即算使用), 所以要挑街道:
   * 越到后面的街道, 还没用掉的防御越倾向于预置出去(转牌街高概率兜底)。 */
  function aiDefense(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    const p = e.player(id);
    if (!p || p.folded) return false;
    const def = E.ROLES[p.role].skills.find(s => E.SKILLS[s].kind === 'defense');
    if (!def || p.defenseUsed || p.skillsUsed[def]) return false;
    // 高进的预警价值偏情报, 预置更保守; 阿星/小刀的抵消类防御更积极
    let prob = e.street === 0 ? 0.45 : (e.street === 1 ? 0.6 : 0.9);
    if (p.role === 'gaojin') prob -= 0.12;
    if (p.role === 'xiaodao') prob += 0.08;
    return rnd() < Math.min(0.95, prob);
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
    // 翻前/无公共牌: 小牌与大牌不同点时, 搓成同点凑对(已有对子则不动)
    const w = worstSlot(p), b = bestSlot(p);
    if (p.hole[w].rank !== p.hole[b].rank) return { slot: w, newRank: p.hole[b].rank };
    return null;
  }

  /* ---------- 主动技能策略 (按角色 × 街道) ---------- */
  function aiSkill(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    const p = e.player(id);
    if (!p || p.folded || p.hole.length < 2) return null;
    const street = e.street;
    const str = estimateStrength(e, p);
    const used = k => !!p.skillsUsed[k];
    const opp = () => randOpp(e, id, rnd);

    if (p.role === 'gaojin') {
      // 高进: 翻前优先听声辨点拿情报; 牌差时瞬间换牌; 转牌街把没用掉的技能打出去
      if (!used('listen') && (street === 0 ? rnd() < 0.85 : rnd() < 0.6)) {
        const t = opp(); if (t) return { type: 'listen', targetId: t.id, slot: ri(rnd, 2) };
      }
      if (!used('swap') && (str < 0.5 || street === 2) && rnd() < (street === 2 ? 0.85 : 0.65)) {
        const t = opp(); if (t) return { type: 'swap', mySlot: worstSlot(p), targetId: t.id, targetSlot: ri(rnd, 2) };
      }
      if (!used('listen') && street === 2 && rnd() < 0.85) {
        const t = opp(); if (t) return { type: 'listen', targetId: t.id, slot: ri(rnd, 2) };
      }
    } else if (p.role === 'axing') {
      // 阿星: 先透视看下一张; 听牌/成牌边缘时搓牌(有公共牌按最优提升, 翻前凑对); 转牌积极出手
      if (!used('peek') && (street === 0 ? rnd() < 0.8 : rnd() < 0.6)) return { type: 'peek' };
      if (!used('forge')) {
        const f = bestForge(e, p);
        if (f && rnd() < (e.board.length >= 3 ? 0.85 : 0.55)) return { type: 'forge', slot: f.slot, newRank: f.newRank };
      }
      if (!used('peek') && street === 2 && rnd() < 0.85) return { type: 'peek' };
      if (!used('forge') && street === 2) {
        const f2 = bestForge(e, p);
        if (f2 && rnd() < 0.75) return { type: 'forge', slot: f2.slot, newRank: f2.newRank };
      }
    } else if (p.role === 'xiaodao') {
      // 陈小刀: 手牌差时飞牌换底搏一搏; 翻前偶尔控牌洗牌搅局; 转牌街兜底用掉
      if (!used('redraw') && p.hole[worstSlot(p)].rank <= 8 && rnd() < 0.75) return { type: 'redraw', slot: worstSlot(p) };
      if (!used('shuffle') && rnd() < (street === 0 ? 0.35 : 0.45)) return { type: 'shuffle' };
      if (!used('redraw') && str < 0.55 && rnd() < 0.75) return { type: 'redraw', slot: worstSlot(p) };
      if (!used('shuffle') && street === 2 && rnd() < 0.7) return { type: 'shuffle' };
    }

    /* 兜底: 到了转牌街(最后一个技能街)本手还没用过任何技能, 强制打出一张能用的主动技能,
       保证 AI 一手至少有技能存在感(仍完全遵守每手一次/每街一个的规则)。 */
    if (street === 2 && usedCount(p) === 0) {
      const t = opp();
      if (p.role === 'gaojin' && t) return { type: 'listen', targetId: t.id, slot: ri(rnd, 2) };
      if (p.role === 'axing') return { type: 'peek' };
      if (p.role === 'xiaodao') return { type: 'shuffle' };
    }
    return null;
  }

  /* ---------- 下注策略 ---------- */
  function aiBet(Eng, e, id, rnd) {
    rnd = rnd || Math.random;
    const p = e.player(id);
    if (p.evidence && !p.accuseUsed && rnd() < 0.7) return { type: 'accuse' };
    const call = e.callAmount(id), str = estimateStrength(e, p);
    const maxTo = p.streetBet + p.chips;
    if (call === 0) {
      if (str > 0.72 && rnd() < 0.4 && maxTo > e.minRaiseTo()) return { type: 'raise', amount: Math.min(e.minRaiseTo() + e.bigBlind * ri(rnd, 3), maxTo) };
      return { type: 'check' };
    }
    const potOdds = call / (e.potTotal() + call);
    if (str < potOdds * 0.8 && call > p.chips * 0.25) return { type: 'fold' };
    if (str > 0.85 && rnd() < 0.3 && maxTo > e.minRaiseTo()) return { type: 'raise', amount: Math.min(e.minRaiseTo() + e.bigBlind * ri(rnd, 2), maxTo) };
    return { type: 'call' };
  }

  return { aiDefense: aiDefense, aiSkill: aiSkill, aiBet: aiBet, estimateStrength: estimateStrength, bestForge: bestForge };
});
