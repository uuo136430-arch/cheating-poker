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
  /* v1.8: 目标合法性 — 被龙五「以身挡牌」反锁后不能再指向他 (引擎提交层也会拒绝, AI 先避开省得浪费街道) */
  function canTarget(e, p, t) {
    return !!t && !t.folded && t.id !== p.id && !(t.lockedAttackers && t.lockedAttackers[p.id]);
  }
  function randTarget(e, p, rnd) {
    const opps = e.activePlayers().filter(x => canTarget(e, p, x));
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
    let prob = e.street === 0 ? 0.55 : (e.street === 1 ? 0.7 : 0.95);
    if (p.role === 'gaojin') prob -= 0.12;
    if (p.role === 'xiaodao') prob += 0.08;
    if (p.role === 'chenjincheng') prob += 0.05; // 将计就计: 越早预置越容易吃到换牌选择权
    if (p.role === 'longwu') prob += 0.05;       // 以身挡牌: 抵消+反锁, 积极预置
    if (p.role === 'dajun') {
      // 功力护罩只防干扰类: 桌上有绮梦/大军 (干扰来源) 时优先预置, 否则价值低、少预置
      const threat = e.activePlayers().some(x => x.id !== p.id && (x.role === 'qimeng' || x.role === 'dajun'));
      prob = threat ? Math.max(prob, 0.88) : prob * 0.45;
    }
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

  /* ---------- v1.9 三叔废牌回收选牌 ----------
   * 弃牌堆口径与引擎一致: discard + 已弃牌玩家的底牌。回收的牌放到牌堆顶, 将作为下一张发出的牌
   * (下一街公共牌, 或被换底/透视先看到), 所以按"它作为公共牌加入后对自己牌型的提升"选牌;
   * 翻前无公共牌时退化为: 优先能与自己底牌凑对的点数, 其次点数最大的牌。 */
  function discardPoolOf(e) {
    const pool = e.discard.slice();
    for (const q of e.players) if (q.folded) for (const c of q.hole) pool.push(c);
    return pool;
  }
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
      // 有提升就回收最好的; 没提升时只在转牌街 (最后机会) 随手回收点数最大的一张搏河牌
      if (best && cmpScore(best.score, cur) > 0) return best.cardUid;
      if (e.street === 2) {
        let top = pool[0];
        for (const c of pool) if (c.rank > top.rank) top = c;
        return top.uid;
      }
      return null;
    }
    // 无公共牌/翻前: 凑对优先, 其次大牌
    let best = null;
    for (const c of pool) {
      const pair = (c.rank === p.hole[0].rank || c.rank === p.hole[1].rank) ? 100 : 0;
      const v = pair + c.rank;
      if (!best || v > best.v) best = { cardUid: c.uid, v: v };
    }
    return best ? best.cardUid : null;
  }
  /* v1.9 大军催眠目标: 技能威胁最大的对手 = 其未用主动技能中强度点最高者 (平局取未用技能多者) */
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
      if (!used('listen') && (street === 0 ? rnd() < 0.92 : rnd() < 0.72)) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'listen', targetId: t.id, slot: ri(rnd, 2) };
      }
      if (!used('swap') && (str < 0.55 || street === 2) && rnd() < (street === 2 ? 0.92 : 0.75)) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'swap', mySlot: worstSlot(p), targetId: t.id, targetSlot: ri(rnd, 2) };
      }
      if (!used('listen') && street === 2 && rnd() < 0.9) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'listen', targetId: t.id, slot: ri(rnd, 2) };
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
    } else if (p.role === 'shiyijian') {
      // 石一坚: 翻前先预言标记攒情报(多标河牌); 有公共牌后, 桌面有对自己不利的小牌时魔术换景换掉它
      if (!used('prophecy') && rnd() < (street === 0 ? 0.85 : 0.6)) {
        return { type: 'prophecy', pos: rnd() < 0.65 ? 'river' : 'turn' };
      }
      if (!used('boardswap') && e.board.length >= 3 && rnd() < 0.7) {
        // 换掉公共牌里点数最低的一张 (对自己牌型帮助最小的那张)
        let bi = 0;
        for (let i = 1; i < e.board.length; i++) if (e.board[i].rank < e.board[bi].rank) bi = i;
        if (e.board[bi].rank <= 9 || str < 0.45) return { type: 'boardswap', boardIdx: bi };
      }
      if (!used('prophecy') && street === 2 && rnd() < 0.85) return { type: 'prophecy', pos: 'river' };
    } else if (p.role === 'chenjincheng') {
      // 陈金城: 翻前记号眼悄悄拿花色情报; 3 人以上时借刀换牌搅局 (专挑筹码多的两家下手)
      if (!used('markeye') && rnd() < (street === 0 ? 0.85 : 0.6)) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'markeye', targetId: t.id, slot: ri(rnd, 2) };
      }
      if (!used('borrowknife') && street >= 1 && rnd() < 0.7) {
        const ts = e.activePlayers().filter(x => canTarget(e, p, x));
        if (ts.length >= 2) {
          const a = ts[ri(rnd, ts.length)];
          const rest = ts.filter(x => x.id !== a.id);
          const b = rest[ri(rnd, rest.length)];
          return { type: 'borrowknife', targetId: a.id, slot: ri(rnd, 2), target2Id: b.id, slot2: ri(rnd, 2) };
        }
      }
      if (!used('markeye') && street === 2 && rnd() < 0.85) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'markeye', targetId: t.id, slot: ri(rnd, 2) };
      }
    } else if (p.role === 'qimeng') {
      // 绮梦: 优先封掉对手最强的未用主动技能 (公开威慑); 梦境干扰拖住情报型对手的节奏
      if (!used('seal') && rnd() < (street === 0 ? 0.75 : 0.6)) {
        let best = null;
        for (const o of e.activePlayers()) {
          if (!canTarget(e, p, o)) continue;
          for (const k of E.ROLES[o.role].skills) {
            const def = E.SKILLS[k];
            if (def.kind !== 'active' || o.skillsUsed[k] || (o.sealed && o.sealed[k])) continue;
            if (!best || def.power > best.power) best = { targetId: o.id, skillKey: k, power: def.power };
          }
        }
        if (best) return { type: 'seal', targetId: best.targetId, skillKey: best.skillKey };
      }
      if (!used('dreamfog') && rnd() < 0.7) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'dreamfog', targetId: t.id };
      }
      if (!used('seal') && street === 2 && rnd() < 0.8) {
        const t = randTarget(e, p, rnd);
        if (t) {
          const cand = E.ROLES[t.role].skills.find(k => E.SKILLS[k].kind === 'active' && !t.skillsUsed[k] && !(t.sealed && t.sealed[k]));
          if (cand) return { type: 'seal', targetId: t.id, skillKey: cand };
        }
      }
    } else if (p.role === 'longwu') {
      // 龙五: 观察入微越晚越值钱 (对手用掉的技能越多清单越长); 死亡凝视留给筹码最多/最有威胁的对手
      if (!used('observe') && street >= 1 && rnd() < 0.8) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'observe', targetId: t.id };
      }
      if (!used('deathstare') && rnd() < (street === 0 ? 0.55 : 0.7)) {
        const ts = e.activePlayers().filter(x => canTarget(e, p, x));
        if (ts.length) {
          ts.sort((a, b) => b.chips - a.chips);
          return { type: 'deathstare', targetId: ts[0].id };
        }
      }
      if (!used('observe') && rnd() < 0.6) {
        const t = randTarget(e, p, rnd); if (t) return { type: 'observe', targetId: t.id };
      }
    } else if (p.role === 'sanshu') {
      // 三叔: 唯一主动是废牌回收 (耳听八方/狗屎运都是被动, 无需策略)。
      // 弃牌堆要等有人弃牌/换景后才有货, 所以翻前基本用不出, 翻牌起积极回收对自己有利的弃牌。
      if (!used('recycle') && street >= 1 && rnd() < 0.85) {
        const uid = bestRecycle(e, p);
        if (uid != null) return { type: 'recycle', cardUid: uid };
      }
      if (!used('recycle') && street === 2 && rnd() < 0.9) {
        const uid2 = bestRecycle(e, p);
        if (uid2 != null) return { type: 'recycle', cardUid: uid2 };
      }
    } else if (p.role === 'dajun') {
      // 大军: 催眠指向技能威胁最大的对手 (废掉他本街的技能瞄准); 蒙眼指向筹码领先者, 让他盲打一街
      if (!used('hypnosis') && rnd() < (street === 0 ? 0.8 : 0.7)) {
        const t = mostThreatening(e, p); if (t) return { type: 'hypnosis', targetId: t.id };
      }
      if (!used('blindfold') && street >= 1 && rnd() < 0.75) {
        const ts = e.activePlayers().filter(x => canTarget(e, p, x));
        if (ts.length) {
          ts.sort((a, b) => b.chips - a.chips);
          return { type: 'blindfold', targetId: ts[0].id, slot: ri(rnd, 2) };
        }
      }
      if (!used('hypnosis') && street === 2 && rnd() < 0.85) {
        const t = mostThreatening(e, p); if (t) return { type: 'hypnosis', targetId: t.id };
      }
    }

    /* 兜底: 到了转牌街(最后一个技能街)本手还没用过任何技能, 强制打出一张能用的主动技能,
       保证 AI 一手至少有技能存在感(仍完全遵守每手一次/每街一个的规则)。 */
    if (street === 2 && usedCount(p) === 0) {
      const t = randTarget(e, p, rnd);
      if (p.role === 'gaojin' && t) return { type: 'listen', targetId: t.id, slot: ri(rnd, 2) };
      if (p.role === 'axing') return { type: 'peek' };
      if (p.role === 'xiaodao') return { type: 'shuffle' };
      if (p.role === 'shiyijian') return { type: 'prophecy', pos: 'river' };
      if (p.role === 'chenjincheng' && t) return { type: 'markeye', targetId: t.id, slot: ri(rnd, 2) };
      if (p.role === 'qimeng' && t) return { type: 'dreamfog', targetId: t.id };
      if (p.role === 'longwu' && t) return { type: 'observe', targetId: t.id };
      if (p.role === 'sanshu') { const uid = bestRecycle(e, p); if (uid != null) return { type: 'recycle', cardUid: uid }; }
      if (p.role === 'dajun' && t) return { type: 'hypnosis', targetId: t.id };
    }
    return null;
  }

  /* ---------- 将计就计待决 (v1.8): 返回 true=保留换来的牌, false=换回原牌 ----------
   * 陈金城本人知道两张牌 (原牌现在对方手里), 按牌力比较: 有公共牌时比 7 张评估, 翻前比点数和 (对子加权)。 */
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

  return { aiDefense: aiDefense, aiSkill: aiSkill, aiBet: aiBet, aiChoice: aiChoice, estimateStrength: estimateStrength, bestForge: bestForge, bestRecycle: bestRecycle, discardPoolOf: discardPoolOf };
});
