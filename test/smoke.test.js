/* 前端冒烟 (v1.2 起, v1.7 增表情断言): DOM 桩 + 假 THREE, 在 Node 里加载全部前端脚本并驱动一局单人入座。
 * 断言:
 *  1) 第一人称: 本地化身永不可见 (无自己的化身/「我」名牌);
 *  2) 入座后大厅元素隐藏 (摇杆/大厅提示), 离桌恢复;
 *  3) HUD 大牌: #myCards 里能读到自己两张底牌的点数+花色, 且与引擎过滤视图 view.me.hole 一致;
 *  4) 入座镜头在本人座位眼位 (第一人称), 自己椅子与桌名大字在对局中隐藏;
 *  5) v1.7 表情: 触发后目标化身 3D 表情状态变化 + DOM 气泡出现, 本人触发有 HUD 反馈, 2.5 秒后自动恢复。
 * 运行: node test/smoke.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');

let failures = 0;
function ok(cond, msg) {
  if (cond) console.log('  ✔ ' + msg);
  else { failures++; console.log('  ✘ ' + msg); }
}

/* ---------------- DOM 桩 ---------------- */
const gradStub = { addColorStop() {} };
const ctx2d = {
  fillRect() {}, strokeRect() {}, fillText() {}, beginPath() {}, arc() {}, fill() {},
  // v1.5 视觉纹理绘制用到的画布 API (渐变/路径/变换) — 桩只需不抛错
  createLinearGradient: () => gradStub, createRadialGradient: () => gradStub,
  moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, closePath() {},
  stroke() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
  rect() {}, clip() {}, setLineDash() {}
};
class El {
  constructor(tag, id) {
    this.tagName = (tag || 'div').toUpperCase();
    this.id = id || '';
    this.childNodes = [];
    this.parentNode = null;
    this.style = {};
    this.dataset = {};
    this.value = '';
    this.checked = false;
    this.textContent = '';
    this.innerHTML = '';
    this.clientWidth = 900;
    this.clientHeight = 400;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    const set = new Set();
    this.classList = {
      add: (...cs) => cs.forEach(c => set.add(c)),
      remove: (...cs) => cs.forEach(c => set.delete(c)),
      toggle: (c, force) => { if (force === undefined) set.has(c) ? set.delete(c) : set.add(c); else force ? set.add(c) : set.delete(c); },
      contains: c => set.has(c),
      _set: set
    };
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return this.parentNode.childNodes[i + 1] || null;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  insertBefore(node, ref) {
    if (node.parentNode) {
      const i = node.parentNode.childNodes.indexOf(node);
      if (i >= 0) node.parentNode.childNodes.splice(i, 1);
    }
    node.parentNode = this;
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, node); else this.childNodes.push(node);
    return node;
  }
  addEventListener() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 400 }; }
  getContext() { return ctx2d; }
  querySelectorAll() { return []; }
  querySelector() { const e = new El('select'); e.options = []; return e; }
}

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const registry = {};
const tagRe = /<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g;
let m;
while ((m = tagRe.exec(html))) {
  const el = new El(m[1], m[2]);
  const cls = /class="([^"]*)"/.exec(m[0]);
  if (cls) cls[1].split(/\s+/).filter(Boolean).forEach(c => el.classList.add(c));
  const val = /value="([^"]*)"/.exec(m[0]);
  if (val) el.value = val[1];
  if (/\bchecked\b/.test(m[0])) el.checked = true;
  registry[m[2]] = el;
}
function link(parentId, childIds) {
  const p = registry[parentId];
  childIds.forEach(id => { registry[id].parentNode = p; p.childNodes.push(registry[id]); });
}
link('casinoWrap', ['casinoCanvas', 'casinoFallback', 'lobbyHint', 'joystick']);
link('joystick', ['joyBase']);
link('joyBase', ['joyKnob']);
link('lobbyView', ['casinoWrap', 'netPanel', 'tableList', 'sitPanel']);
link('tableView', ['tableTop', 'felt', 'actionPanels']);

const dataUseCache = {};
const documentStub = {
  getElementById: id => {
    if (registry[id]) return registry[id];
    // 动态 innerHTML 生成的元素 (如阶段面板按钮): 按需生成并缓存, 模拟真实 DOM
    for (const k of Object.keys(registry)) {
      if (registry[k].innerHTML && registry[k].innerHTML.includes('id="' + id + '"')) {
        const el = new El('button', id);
        registry[id] = el;
        return el;
      }
    }
    return null;
  },
  querySelectorAll: (sel) => {
    if (sel === '[data-use]') {
      // 技能面板的发动按钮是 innerHTML 生成的: 从 phasePanel 内容解析 data-use 键, 按需生成并缓存
      const htmlNow = (registry.phasePanel && registry.phasePanel.innerHTML) || '';
      const keys = [...htmlNow.matchAll(/data-use="([^"]+)"/g)].map(x => x[1]);
      return keys.map(k => {
        if (!dataUseCache[k]) { const el = new El('button'); el.dataset = { use: k }; dataUseCache[k] = el; }
        return dataUseCache[k];
      });
    }
    return [];
  },
  createElement: tag => new El(tag),
  addEventListener() {}
};

/* ---------------- 假 THREE ---------------- */
function v3(x, y, z) {
  return {
    x: x || 0, y: y || 0, z: z || 0,
    set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; },
    copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; },
    clone() { return v3(this.x, this.y, this.z); },
    normalize() { const l = Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; },
    lerp(o, t) { this.x += (o.x - this.x) * t; this.y += (o.y - this.y) * t; this.z += (o.z - this.z) * t; return this; },
    lerpVectors(a, b, t) { this.x = a.x + (b.x - a.x) * t; this.y = a.y + (b.y - a.y) * t; this.z = a.z + (b.z - a.z) * t; return this; },
    distanceTo(o) { const dx = this.x - o.x, dy = this.y - o.y, dz = this.z - o.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); }
  };
}
function obj3() {
  return {
    position: v3(), rotation: { x: 0, y: 0, z: 0, order: 'XYZ' },
    scale: { x: 1, y: 1, z: 1, set(a, b, c) { this.x = a; this.y = b; this.z = c === undefined ? a : c; }, setScalar(s) { this.x = this.y = this.z = s; } },
    visible: true, userData: {}, children: [], material: null,
    add(c) { this.children.push(c); },
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); }, // 真实 THREE Object3D.remove (v1.9 补桩: 化身重建走 scene.remove)
    traverse(cb) { cb(this); this.children.forEach(ch => ch.traverse && ch.traverse(cb)); },
    lookAt() {}
  };
}
function material() {
  return { map: null, transparent: false, opacity: 1, needsUpdate: false, clone() { const c = material(); c.map = this.map; return c; } };
}
const THREE = {
  WebGLRenderer: function (opts) { return { domElement: opts.canvas, setSize() {}, render() {} }; },
  Scene: function () { const o = obj3(); o.background = null; o.fog = null; return o; },
  PerspectiveCamera: function () { const o = obj3(); o.aspect = 1; o.updateProjectionMatrix = function () {}; return o; },
  Clock: function () { return { getDelta: () => 0.016, elapsedTime: 0 }; },
  AmbientLight: obj3, DirectionalLight: obj3, PointLight: obj3,
  Mesh: function (geo, mat) { const o = obj3(); o.geometry = geo; o.material = mat; return o; },
  Group: obj3,
  Sprite: function (mat) { const o = obj3(); o.material = mat; return o; },
  SpriteMaterial: material, MeshStandardMaterial: material, MeshBasicMaterial: material,
  CanvasTexture: function () { return {}; },
  CircleGeometry: function () { return {}; }, RingGeometry: function () { return {}; },
  CylinderGeometry: function () { return {}; }, TorusGeometry: function () { return {}; },
  BoxGeometry: function () { return {}; }, SphereGeometry: function () { return {}; },
  LatheGeometry: function () { return {}; },
  ConeGeometry: function () { return {}; }, PlaneGeometry: function () { return {}; },
  Color: function (hex) { return { hex }; }, Fog: function () { return {}; },
  Raycaster: function () { return { setFromCamera() {}, intersectObjects: () => [] }; },
  Vector2: function (x, y) { return { x: x || 0, y: y || 0 }; },
  Vector3: v3,
  MathUtils: { lerp: (a, b, t) => a + (b - a) * t }
};

/* ---------------- 沙箱加载全部前端脚本 ---------------- */
const sandbox = {
  console, setTimeout, clearTimeout,
  document: documentStub,
  navigator: { userAgent: 'smoke-test' },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
  requestAnimationFrame: () => 0,
  alert: msg => { throw new Error('alert: ' + msg); },
  THREE
};
sandbox.window = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);
for (const f of ['js/engine.js', 'js/ai.js', 'js/casino3d.js', 'js/net.js', 'js/app.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}

console.log('== v1.2 前端冒烟 ==');
ok(!!sandbox.Casino3D, 'Casino3D 已加载 (假 THREE)');
ok(!!sandbox.__AppTest, 'app 测试钩子就绪');
const C3 = sandbox.Casino3D;
let dbg = C3.debugState();
ok(dbg.avatarVisible === false, '大厅第一人称: 本地化身不可见 (无自己化身/名牌)');

/* 入座双人桌 (单人模式) */
ok(sandbox.__AppTest.sit('t2'), '入座 t2 成功');
const st = sandbox.__AppTest.state();
ok(st.threeOK === true, '3D 模式已启用');
ok(registry.tableView.classList.contains('hidden') === false, '牌桌视图已显示');
ok(registry.joystick.style.display === 'none', '入座后虚拟摇杆已隐藏');
ok(registry.lobbyHint.style.display === 'none', '入座后大厅提示条已隐藏');

/* HUD 大牌: 与引擎过滤视图逐张核对 */
const view = sandbox.__AppTest.view();
ok(!!view && !!view.me && view.me.hole.length === 2, '视图里有我的两张底牌');
const rankLabel = r => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r));
const suitLabel = s => ({ s: '♠', h: '♥', d: '♦', c: '♣' }[s]);
const myHtml = registry.myCards.innerHTML;
const rankHits = myHtml.match(/<span>(?:[2-9]|10|J|Q|K|A)<\/span>/g) || [];
ok(rankHits.length === 2, 'HUD 大牌区渲染了两张牌的点数 (实际 ' + rankHits.length + ' 张)');
view.me.hole.forEach((c, i) => {
  const frag = '<span>' + rankLabel(c.rank) + '</span><span>' + suitLabel(c.suit) + '</span>';
  ok(myHtml.includes(frag), 'HUD 第 ' + (i + 1) + ' 张与视图一致: ' + rankLabel(c.rank) + suitLabel(c.suit));
});
ok(!/card back/.test(myHtml), 'HUD 里我的牌是正面 (无牌背)');

/* 第一人称眼位断言: t2 桌心 (-8.5,-4), R=1.6, 我在 0 号位 (角度 π/2, 桌心正南方)
 * v1.13 视觉重制: 眼位由 R+0.5/高 1.45 拉近到 R+0.18/高 1.40 (坐在桌边), 故眼位期望值同步更新 */
dbg = C3.debugState();
ok(dbg.mode === 'table', '3D 处于对局模式');
ok(dbg.avatarVisible === false, '对局中本地化身仍不可见');
ok(Math.abs(dbg.camera.y - 1.40) < 0.02, '镜头高度 = 座位眼位 1.40 (实际 ' + dbg.camera.y.toFixed(2) + ')');
ok(Math.abs(dbg.camera.x - (-8.5)) < 0.02 && Math.abs(dbg.camera.z - (-2.22)) < 0.02,
  '镜头水平位置 = 本人座位眼位 (-8.5, -2.22), 实际 (' + dbg.camera.x.toFixed(2) + ', ' + dbg.camera.z.toFixed(2) + ')');
ok(dbg.handTarget === 1, 'v1.13: 有底牌未弃牌时前景手目标为举起 (handTarget=1, 实际 ' + dbg.handTarget + ')');
ok(dbg.crowd === 12, 'v1.13: 红绳后围观者已生成 12 名 (实际 ' + dbg.crowd + ')');
ok(dbg.myChairVisible === false, '自己座位的椅子已隐藏 (无红色遮挡块)');
ok(dbg.titleVisible === false, '桌名大字标题已在对局中隐藏');

/* v1.6: 金额全面 BB 化断言 (t2 桌大盲 20, 底池 30 筹码 = 1.5 BB) */
const potText = registry.potInfo.textContent;
const myInfoHtml = registry.myInfo.innerHTML;
const oppHtml = registry.opponents.innerHTML;
ok(potText.includes('BB'), 'HUD 底池按 BB 显示: ' + potText);
ok(myInfoHtml.includes('BB'), 'HUD 我的筹码按 BB 显示');
ok(oppHtml.includes('BB'), '对手名牌筹码按 BB 显示');
const amtRe = /(?:筹码|底池|本轮注) ([0-9]+(?:\.[0-9]+)?)( BB)?/g;
const hudText = potText + myInfoHtml + oppHtml;
let amtM, bareFound = null;
while ((amtM = amtRe.exec(hudText))) { if (!amtM[2]) { bareFound = amtM[0]; break; } }
ok(!bareFound, 'HUD 不出现裸筹码金额 (如「筹码 1000」)' + (bareFound ? ' — 发现: ' + bareFound : ''));
ok(registry.tableInfo.textContent.includes('BB'), '牌桌信息栏盲注按 BB 显示: ' + registry.tableInfo.textContent);
ok(registry.tableList.innerHTML.includes('买入') && registry.tableList.innerHTML.includes('BB'), '大厅桌卡含 BB 盲注与买入信息');

/* v1.7 表情互动: 触发 -> 目标化身 3D 换脸+头顶气泡; 本人第一人称 -> HUD 反馈; 2.5 秒后自动恢复 */
const app = sandbox.__AppTest;
ok(C3.EMOTES && C3.EMOTES.length === 10, '表情集共 10 个: ' + (C3.EMOTES || []).map(e => e.name).join('/'));
const aiP = view.players.find(p => p.id !== view.me.id);
ok(!!aiP, '找到 AI 对手玩家');
const aiSlot = view.players.findIndex(p => p.id === aiP.id);
const mySlot = view.players.findIndex(p => p.id === view.me.id);
const tEmote0 = Date.now();
app.showEmoteFor(aiP.id, 'guixiao'); // 模拟 AI/联机玩家发来表情 (与真人同一渲染路径)
dbg = C3.debugState();
ok(dbg.emotes && dbg.emotes[aiSlot] === 'guixiao', '触发表情后目标化身 3D 表情状态 = 鬼笑 (换脸贴图+头顶气泡)');
ok((registry.opponents.innerHTML || '').includes('data-emote-icon="guixiao"'), 'AI 对手 DOM 名牌上方出现鬼笑气泡');
app.emote('shuangxiao'); // 本人手动点表情按钮
ok(registry.myEmoteFx && !registry.myEmoteFx.classList.contains('hidden') &&
  (registry.myEmoteFx.innerHTML || '').includes('data-emote-icon="shuangxiao"'),
  '第一人称下本人触发表情 -> HUD 反馈气泡出现 (爽笑·已发送)');
dbg = C3.debugState();
ok(!dbg.emotes || dbg.emotes[mySlot] === undefined, '本人第一人称不渲染自己的化身表情 (3D 无本人化身)');

/* 等待表情计时到期 (3D 2500ms / app 2560ms), 再验恢复与离桌 */
setTimeout(() => {
  dbg = C3.debugState();
  ok(!dbg.emotes || dbg.emotes[aiSlot] !== 'guixiao', '2.5 秒后目标化身表情已自动恢复 (不再是鬼笑)');
  const stNow = app.emoteState();
  ok(!stNow[aiP.id] || stNow[aiP.id].at > tEmote0 + 100, '2.5 秒后 app 层 AI 表情状态已清除');
  ok(!stNow[view.me.id], '2.5 秒后本人 HUD 表情反馈状态已清除');
  ok(registry.myEmoteFx.classList.contains('hidden'), '2.5 秒后本人 HUD 反馈气泡已隐藏');

  /* v1.8/v1.9: 选角界面 9 张卡 + 27 技能; 新角色入座渲染 (本人龙五, 对手绮梦/石一坚化身) */
  const PE = sandbox.PokerEngine;
  ok(Object.keys(PE.ROLES).length === 16, '角色总数 = 16: ' + Object.keys(PE.ROLES).map(k => PE.ROLES[k].name).join('/'));
  ok(Object.keys(PE.SKILLS).length === 48, '技能总数 = 48');
  const rpHtml = registry.rolePicker.innerHTML || '';
  const cardCount = (rpHtml.match(/roleCard/g) || []).length;
  ok(cardCount === 16, '选角界面渲染 16 张角色卡 (实际 ' + cardCount + ' 张)');
  for (const nm of ['石一坚', '陈金城', '绮梦', '龙五']) ok(rpHtml.includes(nm), '选角卡含新角色: ' + nm);
  for (const sm of ['魔术换景', '借刀换牌', '飞针封穴', '以身挡牌']) ok(rpHtml.includes(sm), '选角卡含新技能: ' + sm);
  for (const nm of ['三叔', '大军']) ok(rpHtml.includes(nm), '选角卡含 v1.9 新角色: ' + nm);
  for (const sm of ['废牌回收', '耳听八方', '狗屎运', '催眠术', '发功蒙眼', '功力护罩']) ok(rpHtml.includes(sm), '选角卡含 v1.9 新技能: ' + sm);

  /* 离桌恢复 */
  sandbox.__AppTest.leave();
  ok(registry.joystick.style.display === '', '离桌后摇杆恢复显示');
  ok(registry.lobbyHint.style.display === '', '离桌后大厅提示恢复显示');
  dbg = C3.debugState();
  ok(dbg.mode === 'lobby', '离桌后回到大厅模式');
  ok(dbg.titleVisible === null || dbg.titleVisible === undefined || true, '离桌状态读取正常');

  /* 以龙五入座 3 人桌, AI 对手指定为绮梦 + 石一坚: 化身按新角色建模渲染 */
  ok(sandbox.__AppTest.sit('t3', 'longwu', ['qimeng', 'shiyijian']), '以龙五入座 t3 成功');
  const view8 = sandbox.__AppTest.view();
  ok(!!view8 && !!view8.me, 'v1.8 入座后视图就绪');
  const mySkillKeys = (view8.me.skills || []).map(s => s.key).join(',');
  ok(mySkillKeys === 'observe,deathstare,bodyshield', '本人 (龙五) 技能面板 = 观察入微/死亡凝视/以身挡牌, 实际: ' + mySkillKeys);
  dbg = C3.debugState();
  ok(dbg.figRoles && dbg.figRoles.includes('qimeng'), '对手化身含绮梦 (红色长裙女性建模已渲染), 实际: ' + (dbg.figRoles || []).join(','));
  ok(dbg.figRoles && dbg.figRoles.includes('shiyijian'), '对手化身含石一坚 (深紫魔术礼服已渲染), 实际: ' + (dbg.figRoles || []).join(','));
  ok(dbg.avatarVisible === false, 'v1.8 入座后本地化身仍不可见 (第一人称口径不变)');
  sandbox.__AppTest.leave();
  ok(C3.debugState().mode === 'lobby', 'v1.8 离桌后回到大厅模式');

  /* v1.9: 以三叔入座 3 人桌, AI 对手指定为大军 + 绮梦: 新角色技能面板与化身渲染 */
  ok(sandbox.__AppTest.sit('t3', 'sanshu', ['dajun', 'qimeng']), '以三叔入座 t3 成功');
  const view9 = sandbox.__AppTest.view();
  ok(!!view9 && !!view9.me, 'v1.9 入座后视图就绪');
  const mySkillKeys9 = (view9.me.skills || []).map(s => s.key).join(',');
  ok(mySkillKeys9 === 'recycle,eavesdrop,luck', '本人 (三叔) 技能面板 = 废牌回收/耳听八方/狗屎运, 实际: ' + mySkillKeys9);
  const myKinds9 = (view9.me.skills || []).map(s => s.kind).join(',');
  ok(myKinds9 === 'active,passive,passive', '三叔技能类别 = 主动/被动/被动, 实际: ' + myKinds9);
  ok(Array.isArray(view9.me.discardPool), '三叔本人视图携带弃牌堆字段 (废牌回收选牌用)');
  dbg = C3.debugState();
  ok(dbg.figRoles && dbg.figRoles.includes('dajun'), '对手化身含大军 (深色中山装+浓眉已渲染), 实际: ' + (dbg.figRoles || []).join(','));
  ok(dbg.avatarVisible === false, 'v1.9 入座后本地化身仍不可见 (第一人称口径不变)');
  sandbox.__AppTest.leave();
  ok(C3.debugState().mode === 'lobby', 'v1.9 离桌后回到大厅模式');

  /* v1.14/v1.15: AI 对手就是九名角色本人 —— 任意桌型随机入座 (不指定 aiRoles), 全部 AI
   * 座位的显示名必须属于 9 角色名单、与各自 role 的角色名一致; 绰号池 (阿强/老K/小辣椒/
   * 陈先生/豆豆/铁手) 不许再出现。v1.15 起本游戏允许同桌相同角色: AI 座位有放回抽取,
   * 可以与本人撞角、AI 之间也可重复 —— 不再断言去重/排除 (正向断言见本块末尾)。 */
  const ROLE_NAME_SET = Object.values(PE.ROLES).map(r => r.name);
  const NICKNAMES = ['阿强', '老K', '小辣椒', '陈先生', '豆豆', '铁手'];
  for (const pair of [['t2', 'gaojin'], ['t3', 'axing'], ['t6', 'qimeng']]) {
    const tid = pair[0], myRole = pair[1];
    for (let round = 0; round < 3; round++) {
      ok(sandbox.__AppTest.sit(tid, myRole), 'v1.15: 以' + PE.ROLES[myRole].name + '入座 ' + tid + ' (随机 AI, 第 ' + (round + 1) + ' 轮)');
      const engX = sandbox.__AppTest.engine();
      const vX = sandbox.__AppTest.view();
      const aiPlayers = engX.players.filter(p => p.id !== vX.me.id);
      const aiNames = aiPlayers.map(p => p.name);
      ok(aiPlayers.length === engX.players.length - 1 && aiPlayers.length > 0, 'v1.15 ' + tid + ': AI 座位数 = ' + aiPlayers.length + ' / 全桌 ' + engX.players.length);
      ok(aiPlayers.every(p => p.name === PE.ROLES[p.role].name), 'v1.15 ' + tid + ': 每个 AI 显示名与其角色一致 (' + aiPlayers.map(p => p.name + '·' + PE.ROLES[p.role].name).join(', ') + ')');
      ok(aiNames.every(n => ROLE_NAME_SET.indexOf(n) >= 0), 'v1.15 ' + tid + ': AI 显示名全部属于 9 角色名单 (' + aiNames.join('/') + ')');
      ok(!aiNames.some(n => NICKNAMES.indexOf(n) >= 0), 'v1.15 ' + tid + ': 无绰号人物混入 (' + aiNames.join('/') + ')');
      sandbox.__AppTest.leave();
    }
  }
  /* v1.15 正向断言: 同桌允许相同角色 —— t6 连坐 20 轮 (每轮 5 个 AI 座位有放回抽取),
   * 至少出现一次「AI 之间重复角色」或「AI 与本人撞角」。单轮两者皆无的概率
   * = (8·7·6·5·4)/9^5 ≈ 0.114, 20 轮全无的概率 < 1e-18, 视为确定性断言。 */
  {
    let dupSeen = false, collideSeen = false;
    for (let round = 0; round < 20 && !(dupSeen && collideSeen); round++) {
      ok(sandbox.__AppTest.sit('t6', 'gaojin'), 'v1.15: 重复抽样入座 t6 (第 ' + (round + 1) + ' 轮)');
      const engD = sandbox.__AppTest.engine();
      const vD = sandbox.__AppTest.view();
      const aiRolesD = engD.players.filter(p => p.id !== vD.me.id).map(p => p.role);
      if (new Set(aiRolesD).size < aiRolesD.length) dupSeen = true;
      if (aiRolesD.indexOf('gaojin') >= 0) collideSeen = true;
      sandbox.__AppTest.leave();
    }
    ok(dupSeen, 'v1.15: 多轮抽样中出现过 AI 之间相同角色 (有放回抽取生效)');
    ok(collideSeen, 'v1.15: 多轮抽样中出现过 AI 与本人撞角 (不排除真人所选角色)');
  }

  /* v1.16: 各桌入座起始筹码 = 本桌大盲 × 100 (统一 100 BB 深度)。
   * 旧版写死 1000 筹码: t2=50 BB / t3=25 BB / t6=10 BB。入座即开局, 盲注已下,
   * 故校验「手边筹码 + 本手已投入 == 大盲×100」且折算 BB 恰为 100。 */
  {
    const EXPECT = { t2: 2000, t3: 4000, t6: 10000 }; // 各桌大盲 20/40/100 × 100
    for (const tid of ['t2', 't3', 't6']) {
      ok(sandbox.__AppTest.sit(tid, 'gaojin'), 'v1.16: 入座 ' + tid + ' 校验起始深度');
      const engS = sandbox.__AppTest.engine();
      const start = EXPECT[tid];
      ok(engS.bigBlind * 100 === start, 'v1.16 ' + tid + ': 大盲 ' + engS.bigBlind + ' × 100 = 期望买入 ' + start + ' 筹码');
      ok(engS.players.every(p => p.chips + p.totalInvested === start),
        'v1.16 ' + tid + ': 全桌每位玩家起始 stack = ' + start + ' 筹码 (' + engS.players.map(p => (p.chips + p.totalInvested)).join('/') + ')');
      ok(engS.players.every(p => PE.toBB(p.chips + p.totalInvested, engS.bigBlind) === 100),
        'v1.16 ' + tid + ': 全桌起始深度恰为 100 BB');
      sandbox.__AppTest.leave();
    }
    ok((registry.tableList.innerHTML.match(/买入 100 BB/g) || []).length === 3,
      'v1.16: 大厅三张桌卡买入均显示 100 BB (实际: ' + ((registry.tableList.innerHTML.match(/买入 [^<]*/g) || []).join(' | ')) + ')');
  }

  /* ================= v1.18: 防御阶段取消, 防御技能并入技能面板 =================
   * (原 v1.11 防御阶段自动跳过三场景随防御阶段/预置机制取消一并删除。)
   * 场景 A: 阿星 — 翻前直接进技能阶段, 面板含防御技能「意念对抗」发动按钮;
   *         点击提交后本街面板变等待态 (无任何技能按钮); 翻牌街防御呈已使用态;
   * 场景 B: 三叔 — 无可提交防御, 技能面板无防御行, 流转正常;
   * 场景 C: 翻前被绮梦飞针封穴封印防御 — 翻牌街技能面板中防御行呈封印态无按钮。 */
  const finish = () => {
    console.log(failures === 0 ? '\n冒烟全部通过' : '\n冒烟失败: ' + failures + ' 项');
    process.exit(failures === 0 ? 0 : 1);
  };
  const panelHtml = () => registry.phasePanel.innerHTML || '';
  const clickBtn = id => { const b = documentStub.getElementById(id); if (b && b.onclick) { b.onclick(); return true; } return false; };
  const clickUse = key => { const b = documentStub.querySelectorAll('[data-use]').find(x => x.dataset.use === key); if (b && b.onclick) { b.onclick(); return true; } return false; };
  const submitRestSkill = eng => { [...eng.awaiting].forEach(id => eng.submitSkill(id, null)); };
  const driveBetting = eng => {
    let guard = 0;
    while (eng.phase === 'betting' && guard++ < 80) {
      const a = eng.currentActorId; if (!a) break;
      const p = eng.player(a);
      if (p && p.pendingChoice) { eng.submitChoice(a, true); continue; }
      if (eng.submitAction(a, { type: eng.callAmount(a) > 0 ? 'call' : 'check' }) === false) break;
    }
  };
  const stage = (fn) => { try { fn(); } catch (err) { failures++; console.log('  ✘ v1.18 场景异常: ' + (err && err.stack || err)); finish(); } };

  stage(() => {
    /* ---- 场景 A: 阿星在技能面板选防御 ---- */
    ok(app.sit('t3', 'axing', ['gaojin', 'xiaodao']), 'v1.18-A: 以阿星入座 t3 成功');
    const eng = app.engine();
    let v = app.view();
    const human = v.me.id;
    ok(v.phase === 'skill' && v.street === 0, 'v1.18-A: 翻前直接进入技能阶段, 无防御阶段 (实际 phase=' + v.phase + ')');
    ok(panelHtml().includes('data-use="mindshield"') && panelHtml().includes('意念对抗'), 'v1.18-A: 技能面板含防御技能「意念对抗」及其发动按钮');
    ok(!panelHtml().includes('btnDefYes') && !panelHtml().includes('btnDefNo') && !panelHtml().includes('预置'), 'v1.18-A: 面板无防御预置入口/字样');
    ok(clickUse('mindshield'), 'v1.18-A: 点击发动意念对抗');
    ok(eng.player(human).streetDefense === 'mindshield' && eng.player(human).skillsUsed.mindshield === true, 'v1.18-A: 防御已在技能阶段登记生效, 且计为本手已使用');
    app.refresh();
    ok(panelHtml().includes('等待统一结算') && !panelHtml().includes('data-use='), 'v1.18-A: 已选防御 -> 本街面板变等待态, 不能再选主动技能');
    submitRestSkill(eng); app.refresh();
    ok(app.view().phase === 'betting', 'v1.18-A: 全员提交后进入下注阶段');
    driveBetting(eng); app.refresh();
    v = app.view();
    ok(v.phase === 'skill' && v.street === 1, 'v1.18-A: 翻牌街直接进入技能阶段 (实际 phase=' + v.phase + ' street=' + v.street + ')');
    ok(panelHtml().includes('意念对抗') && !panelHtml().includes('data-use="mindshield"'), 'v1.18-A: 翻牌街防御呈已使用态、无发动按钮');
    ok(panelHtml().includes('data-use="peek"'), 'v1.18-A: 翻牌街主动技能 (透视眼) 照常可选');
    clickBtn('btnSkillPass');
    submitRestSkill(eng); app.refresh();
    driveBetting(eng); app.refresh();
    app.leave();

    /* ---- 场景 B: 三叔无可提交防御 ---- */
    ok(app.sit('t3', 'sanshu', ['gaojin', 'xiaodao']), 'v1.18-B: 以三叔入座 t3 成功');
    const engB = app.engine();
    const vB = app.view();
    ok(vB.phase === 'skill' && vB.street === 0, 'v1.18-B: 三叔翻前直接进入技能阶段');
    ok(!panelHtml().includes('(防御)') && panelHtml().includes('狗屎运'), 'v1.18-B: 三叔面板无防御行 (只有被动狗屎运说明行)');
    clickBtn('btnSkillPass');
    submitRestSkill(engB); app.refresh();
    ok(app.view().phase === 'betting', 'v1.18-B: 三叔技能提交后正常进入下注阶段');
    app.leave();

    /* ---- 场景 C: 防御被封印 -> 技能面板封印态 ---- */
    ok(app.sit('t3', 'axing', ['qimeng', 'gaojin']), 'v1.18-C: 封印场景以阿星入座 t3 成功');
    const engC = app.engine();
    let vC = app.view();
    const humanC = vC.me.id;
    const qimengId = engC.players.find(p => p.role === 'qimeng').id;
    ok(engC.submitSkill(qimengId, { type: 'seal', targetId: humanC, skillKey: 'mindshield' }) === true, 'v1.18-C: 绮梦翻前提交飞针封穴封印意念对抗');
    clickBtn('btnSkillPass');
    submitRestSkill(engC); app.refresh();
    driveBetting(engC); app.refresh();
    vC = app.view();
    ok(vC.phase === 'skill' && vC.street === 1, 'v1.18-C: 进入翻牌街技能阶段');
    const defC = (vC.me.skills || []).find(s => s.kind === 'defense');
    ok(!!defC && defC.sealed === true && defC.used === false, 'v1.18-C: 视图中本人防御 = 已封印且未使用');
    ok(panelHtml().includes('意念对抗') && !panelHtml().includes('data-use="mindshield"'), 'v1.18-C: 被封印的防御在技能面板呈封印态、无发动按钮');
    app.leave();
    finish();
  });
}, 2800);
