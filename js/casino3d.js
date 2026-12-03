/* 3D 赌场 (Three.js r128) — v1.5 视觉升级:
 * - 视角: 玩家本人全程第一人称 — 本地不渲染自己的化身与名牌;
 *   大厅里摇杆/WASD 按朝向移动、拖动屏幕(或鼠标)环视, 点牌桌自动走过去入座;
 *   入座后镜头即座位眼位, 看向荷官与桌面。对手与荷官仍是第三人称可见的 3D 形象。
 * - 场景: 深色高级赌场 — 程序化大理石地面(纹理+高光, 无真反射管线)、金色吊灯(发光水晶+光晕贴图)、
 *   墙面装饰板与壁灯、牌桌区地毯、远景吧台/老虎机轮廓、环境雾; 阴影用假阴影(径向渐变暗 disc),
 *   不开 shadowMap, 保 iPad 帧率。光源: 环境+主方向+吊灯点光×3+吧台点光×1 = 点光源 4 盏 (≤6)。
 * - 人物: 荷官/玩家从方块人升级为有比例人形 — LatheGeometry 礼服裙身、五官几何点缀、三种发型、
 *   角色服装区分(高进白西装/阿星休闲装/陈小刀皮衣), 待机呼吸浮动、行动者前倾。
 * - 对局: 全程 3D 牌桌 — 荷官发牌飞行动画(缓动+光晕拖尾)、对手化身、公共牌/底牌 3D 牌面
 *   (自己的正面放大立起朝向镜头、他人背面、摊牌亮牌)、带边纹的筹码堆、技能特效。
 *   认牌以 HUD 大牌为准, 3D 牌面是氛围表现。3D 层只消费 app 传入的「已按接收者过滤的视图」, 不自己推断隐藏信息。
 * 若 THREE 未加载或 WebGL 不可用, init 抛错由 app.js 降级到 2.5D 视图。
 */
(function () {
  'use strict';
  if (typeof THREE === 'undefined') { window.Casino3D = null; return; }

  var renderer, scene, camera, clock;
  var onTablePick = function () {}; // init 时由 app 注入; 必须显式声明: 'use strict' 下给未声明变量赋值会抛 ReferenceError, 曾导致真实浏览器 init 必挂而 Node 桩环境不报错
  var tables = {};      // id -> {group, dealer, center, seats, R, rt}
  var tableOrder = [];  // 与 chandLights 对齐的桌 id 顺序
  var avatar, keys = {};
  var floorMesh = null;
  var joyVec = { x: 0, y: 0 };
  var mode = 'lobby';   // lobby | table
  var focusTable = null, focusSeat = 0;
  var yaw = 0, pitch = -0.04;   // 第一人称大厅朝向 (yaw=0 看向 -Z)
  var fpEye = null, fpLook = null; // 对局第一人称眼位/视点 (供冒烟断言)
  var flyAnims = [];    // {mesh, from, to, t, dur, temp, ease, glow}
  var glowPool = [];    // 飞行拖尾光晕精灵池 (复用, 不每帧新建)
  var chandLights = []; // 每桌吊灯点光源
  var pixRatio = 1.75, frameAcc = 0, frameCnt = 0; // 自适应画质统计
  var SKIN = 0xf2c49b;
  var ROLE_COLORS = { gaojin: 0xd4af37, axing: 0x8e44ad, xiaodao: 0x16a085, shiyijian: 0x5b3a8e, chenjincheng: 0x8c2f39, qimeng: 0xc0272d, longwu: 0x2b2b30, sanshu: 0xe07b39, dajun: 0x3a4a5a };
  var CHIP_COLORS = [0xd4af37, 0xc0272d, 0x2456a6, 0xe8e6df];
  var GOLD = 0xc9a227;

  /* ---------------- 材质/纹理缓存 (避免重复生成) ---------------- */
  var matCache = {};
  function stdMat(key, params) {
    if (!matCache[key]) matCache[key] = new THREE.MeshStandardMaterial(params);
    return matCache[key];
  }
  function hexCss(n) { return '#' + ('000000' + (n >>> 0).toString(16)).slice(-6); }
  function mkCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

  var _glowTex = null;
  function glowTexture() { // 径向渐变光晕/假阴影共用 (靠材质 color 染色)
    if (_glowTex) return _glowTex;
    var c = mkCanvas(128, 128), g = c.getContext('2d');
    var gr = g.createRadialGradient(64, 64, 2, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    _glowTex = new THREE.CanvasTexture(c);
    return _glowTex;
  }
  function glowSprite(color, scale, opacity) {
    var sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: color, transparent: true, opacity: opacity,
      blending: THREE.AdditiveBlending, depthWrite: false
    }));
    sp.scale.set(scale, scale, 1);
    return sp;
  }
  function shadowDisc(r, opacity) { // 假阴影: 黑色径向渐变 disc
    var m = new THREE.Mesh(new THREE.CircleGeometry(r, 20),
      new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0x000000, transparent: true, opacity: opacity, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    return m;
  }

  var _marbleTex = null;
  function marbleTexture() { // 深色大理石: 深炭底 + 灰白/金色石纹 + 瓷砖分缝
    if (_marbleTex) return _marbleTex;
    var c = mkCanvas(1024, 1024), g = c.getContext('2d');
    g.fillStyle = '#17181d'; g.fillRect(0, 0, 1024, 1024);
    var rg = g.createRadialGradient(512, 512, 60, 512, 512, 720);
    rg.addColorStop(0, 'rgba(70,72,84,0.35)'); rg.addColorStop(1, 'rgba(0,0,0,0.25)');
    g.fillStyle = rg; g.fillRect(0, 0, 1024, 1024);
    var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 46; i++) { // 石纹: 随机游走折线
      var x = rnd() * 1024, y = rnd() * 1024, gold = rnd() < 0.22;
      g.strokeStyle = gold ? 'rgba(201,162,39,' + (0.05 + rnd() * 0.09) + ')' : 'rgba(205,208,220,' + (0.04 + rnd() * 0.09) + ')';
      g.lineWidth = 0.8 + rnd() * 2.2;
      g.beginPath(); g.moveTo(x, y);
      var steps = 5 + (rnd() * 6 | 0);
      for (var s = 0; s < steps; s++) { x += (rnd() - 0.5) * 190; y += (rnd() - 0.5) * 190; g.lineTo(x, y); }
      g.stroke();
    }
    for (var j = 0; j < 2600; j++) { // 细噪点
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.05)';
      g.fillRect(rnd() * 1024, rnd() * 1024, 1.6, 1.6);
    }
    g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 3; // 瓷砖分缝
    for (var k = 0; k <= 4; k++) {
      g.beginPath(); g.moveTo(k * 256, 0); g.lineTo(k * 256, 1024); g.stroke();
      g.beginPath(); g.moveTo(0, k * 256); g.lineTo(1024, k * 256); g.stroke();
    }
    g.strokeStyle = 'rgba(201,162,39,0.20)'; g.lineWidth = 1;
    for (var k2 = 0; k2 <= 4; k2++) {
      g.beginPath(); g.moveTo(k2 * 256 + 3, 0); g.lineTo(k2 * 256 + 3, 1024); g.stroke();
    }
    _marbleTex = new THREE.CanvasTexture(c);
    return _marbleTex;
  }

  var _carpetTex = null;
  function carpetTexture() { // 酒红地毯: 边框金线 + 菱形纹
    if (_carpetTex) return _carpetTex;
    var c = mkCanvas(512, 512), g = c.getContext('2d');
    g.fillStyle = '#571e29'; g.fillRect(0, 0, 512, 512);
    var rg = g.createRadialGradient(256, 256, 40, 256, 256, 256);
    rg.addColorStop(0, 'rgba(255,120,120,0.10)'); rg.addColorStop(1, 'rgba(0,0,0,0.30)');
    g.fillStyle = rg; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = 'rgba(201,162,39,0.85)'; g.lineWidth = 5;
    g.beginPath(); g.arc(256, 256, 238, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2;
    g.beginPath(); g.arc(256, 256, 222, 0, Math.PI * 2); g.stroke();
    g.save(); g.translate(256, 256); g.rotate(Math.PI / 4);
    g.strokeStyle = 'rgba(201,162,39,0.16)'; g.lineWidth = 2;
    for (var i = -6; i <= 6; i++) {
      g.beginPath(); g.moveTo(i * 36, -180); g.lineTo(i * 36, 180); g.stroke();
      g.beginPath(); g.moveTo(-180, i * 36); g.lineTo(180, i * 36); g.stroke();
    }
    g.restore();
    var seed = 3; function rnd2() { seed = (seed * 48271) % 2147483647; return seed / 2147483647; }
    for (var j = 0; j < 1500; j++) {
      g.fillStyle = rnd2() < 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.06)';
      g.fillRect(rnd2() * 512, rnd2() * 512, 1.5, 1.5);
    }
    _carpetTex = new THREE.CanvasTexture(c);
    return _carpetTex;
  }

  var _wallTex = null;
  function wallTexture() { // 深色墙板: 竖向分板 + 金色收边线 + 下墙裙
    if (_wallTex) return _wallTex;
    var c = mkCanvas(2048, 512), g = c.getContext('2d');
    g.fillStyle = '#14161d'; g.fillRect(0, 0, 2048, 512);
    var lg = g.createLinearGradient(0, 0, 0, 512);
    lg.addColorStop(0, 'rgba(255,215,130,0.06)'); lg.addColorStop(0.55, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,0.35)');
    g.fillStyle = lg; g.fillRect(0, 0, 2048, 512);
    for (var x = 0; x <= 2048; x += 256) { // 分板金线与内框
      g.fillStyle = 'rgba(201,162,39,0.55)'; g.fillRect(x - 2, 26, 4, 356);
      g.strokeStyle = 'rgba(201,162,39,0.28)'; g.lineWidth = 2;
      g.strokeRect(x + 26, 58, 204, 292);
      g.strokeStyle = 'rgba(255,255,255,0.05)';
      g.strokeRect(x + 40, 72, 176, 264);
    }
    g.fillStyle = '#0d0e12'; g.fillRect(0, 396, 2048, 116); // 墙裙
    g.fillStyle = 'rgba(201,162,39,0.7)'; g.fillRect(0, 392, 2048, 4);
    g.fillStyle = 'rgba(201,162,39,0.35)'; g.fillRect(0, 26, 2048, 3);
    _wallTex = new THREE.CanvasTexture(c);
    return _wallTex;
  }

  var _feltTex = null;
  function feltTexture() { // 桌布绒布: 径向绿 + 细噪点 + 描金花纹圈 + 中央淡印 logo
    if (_feltTex) return _feltTex;
    var c = mkCanvas(1024, 1024), g = c.getContext('2d');
    var rg = g.createRadialGradient(512, 512, 60, 512, 512, 512);
    rg.addColorStop(0, '#2f8a55'); rg.addColorStop(0.62, '#256f45'); rg.addColorStop(1, '#17452b');
    g.fillStyle = rg; g.fillRect(0, 0, 1024, 1024);
    var seed = 11; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 5200; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.028)' : 'rgba(0,0,0,0.05)';
      g.fillRect(rnd() * 1024, rnd() * 1024, 1.6, 1.6);
    }
    g.strokeStyle = 'rgba(201,162,39,0.85)'; g.lineWidth = 7;
    g.beginPath(); g.arc(512, 512, 478, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2.5;
    g.beginPath(); g.arc(512, 512, 452, 0, Math.PI * 2); g.stroke();
    g.save(); g.translate(512, 512); // 菱形花纹圈
    g.fillStyle = 'rgba(245,215,110,0.5)';
    for (var d = 0; d < 36; d++) {
      g.save(); g.rotate(d * Math.PI / 18); g.translate(0, -414);
      g.rotate(Math.PI / 4); g.fillRect(-7, -7, 14, 14); g.restore();
    }
    g.restore();
    g.fillStyle = 'rgba(245,215,110,0.16)'; // 中央淡印 ♠ (多被公共牌遮住, 只作氛围)
    g.font = '300px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('♠', 512, 528);
    _feltTex = new THREE.CanvasTexture(c);
    return _feltTex;
  }

  var _woodTex = null;
  function woodTexture() { // 桌沿木纹: 深胡桃木 + 横向木纹线
    if (_woodTex) return _woodTex;
    var c = mkCanvas(512, 128), g = c.getContext('2d');
    g.fillStyle = '#4a3220'; g.fillRect(0, 0, 512, 128);
    var seed = 5; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 42; i++) {
      var y = rnd() * 128;
      g.strokeStyle = rnd() < 0.6 ? 'rgba(20,10,4,' + (0.12 + rnd() * 0.22) + ')' : 'rgba(214,164,96,' + (0.06 + rnd() * 0.12) + ')';
      g.lineWidth = 0.8 + rnd() * 2.4;
      g.beginPath(); g.moveTo(0, y);
      g.bezierCurveTo(150, y + (rnd() - 0.5) * 9, 340, y + (rnd() - 0.5) * 9, 512, y);
      g.stroke();
    }
    g.fillStyle = 'rgba(201,162,39,0.55)'; g.fillRect(0, 4, 512, 3);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 118, 512, 10);
    _woodTex = new THREE.CanvasTexture(c);
    return _woodTex;
  }

  var texCache = {};
  function cardBackTexture() { // 牌背: 深红底 + 金色菱格 + 中央金 ♠ 徽
    if (texCache.back) return texCache.back;
    var c = mkCanvas(256, 384), g = c.getContext('2d');
    var lg = g.createLinearGradient(0, 0, 256, 384);
    lg.addColorStop(0, '#8c2434'); lg.addColorStop(0.5, '#6e1423'); lg.addColorStop(1, '#57101d');
    g.fillStyle = lg; g.fillRect(0, 0, 256, 384);
    g.save(); g.beginPath(); g.rect(22, 22, 212, 340); g.clip();
    g.strokeStyle = 'rgba(201,162,39,0.34)'; g.lineWidth = 2;
    for (var i = -8; i < 16; i++) {
      g.beginPath(); g.moveTo(i * 32, 0); g.lineTo(i * 32 + 192, 384); g.stroke();
      g.beginPath(); g.moveTo(i * 32 + 192, 0); g.lineTo(i * 32, 384); g.stroke();
    }
    g.restore();
    g.strokeStyle = '#c9a227'; g.lineWidth = 5; g.strokeRect(14, 14, 228, 356);
    g.lineWidth = 1.6; g.strokeRect(24, 24, 208, 336);
    g.beginPath(); g.arc(128, 192, 56, 0, Math.PI * 2);
    g.fillStyle = 'rgba(20,8,10,0.45)'; g.fill();
    g.strokeStyle = '#f5d76e'; g.lineWidth = 3; g.stroke();
    g.fillStyle = '#f5d76e'; g.font = '74px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('♠', 128, 200);
    var tex = new THREE.CanvasTexture(c);
    texCache.back = tex;
    return tex;
  }
  function cardTexture(card) {
    var key = card ? card.id : 'back';
    if (texCache[key]) return texCache[key];
    if (!card) return cardBackTexture();
    var c = mkCanvas(256, 384), g = c.getContext('2d');
    var lg = g.createLinearGradient(0, 0, 0, 384);
    lg.addColorStop(0, '#ffffff'); lg.addColorStop(1, '#f1eee1');
    g.fillStyle = lg; g.fillRect(0, 0, 256, 384);
    g.strokeStyle = '#b9b4a4'; g.lineWidth = 6; g.strokeRect(6, 6, 244, 372);
    g.strokeStyle = 'rgba(201,162,39,0.5)'; g.lineWidth = 2; g.strokeRect(14, 14, 228, 356);
    var red = card.suit === 'h' || card.suit === 'd';
    var suit = { s: '♠', h: '♥', d: '♦', c: '♣' }[card.suit];
    var rank = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[card.rank] || String(card.rank);
    g.fillStyle = red ? '#c0272d' : '#222222';
    g.textBaseline = 'alphabetic';
    g.font = 'bold 84px sans-serif'; g.textAlign = 'left'; g.fillText(rank, 20, 92);
    g.font = '72px sans-serif'; g.fillText(suit, 24, 172);
    g.globalAlpha = 0.92;
    g.font = '150px sans-serif'; g.textAlign = 'center'; g.fillText(suit, 128, 316);
    g.globalAlpha = 1;
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }

  function chipTopTexture(color) { // 筹码顶面: 色环 + 白色边齿 + 中央 ♠
    var key = 'chipTop' + color;
    if (texCache[key]) return texCache[key];
    var c = mkCanvas(128, 128), g = c.getContext('2d');
    g.fillStyle = hexCss(color); g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#f4f1e6';
    for (var i = 0; i < 6; i++) {
      g.save(); g.translate(64, 64); g.rotate(i * Math.PI / 3);
      g.fillRect(-9, -62, 18, 20); g.restore();
    }
    g.beginPath(); g.arc(64, 64, 40, 0, Math.PI * 2);
    g.fillStyle = hexCss(color); g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.stroke();
    g.beginPath(); g.arc(64, 64, 31, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255,255,255,0.16)'; g.fill();
    g.fillStyle = '#ffffff'; g.font = 'bold 36px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('♠', 64, 66);
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }
  function chipSideTexture() { // 筹码侧面: 白色边纹条
    if (texCache.chipSide) return texCache.chipSide;
    var c = mkCanvas(128, 32), g = c.getContext('2d');
    g.fillStyle = '#888888'; g.fillRect(0, 0, 128, 32);
    g.fillStyle = '#f4f1e6';
    for (var i = 0; i < 4; i++) g.fillRect(i * 32 + 6, 0, 13, 32);
    var tex = new THREE.CanvasTexture(c);
    texCache.chipSide = tex;
    return tex;
  }
  function chipMats(color) { // [侧面, 顶面, 底面] — CylinderGeometry 材质组顺序
    var key = 'chipMats' + color;
    if (matCache[key]) return matCache[key];
    var side = new THREE.MeshStandardMaterial({ map: chipSideTexture(), color: color, roughness: 0.42 });
    var top = new THREE.MeshStandardMaterial({ map: chipTopTexture(color), roughness: 0.38 });
    var mats = [side, top, top];
    matCache[key] = mats;
    return mats;
  }

  var _slotTex = null;
  function slotTexture() { // 老虎机屏幕: 深底 + 三格转轮符号 + 金框
    if (_slotTex) return _slotTex;
    var c = mkCanvas(256, 192), g = c.getContext('2d');
    g.fillStyle = '#101018'; g.fillRect(0, 0, 256, 192);
    g.strokeStyle = '#c9a227'; g.lineWidth = 6; g.strokeRect(8, 8, 240, 176);
    var syms = ['♠', '7', '♦'], cols = ['#f5d76e', '#e05252', '#7ec3ff'];
    for (var i = 0; i < 3; i++) {
      g.fillStyle = '#1d1d28'; g.fillRect(22 + i * 74, 48, 62, 84);
      g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 2; g.strokeRect(22 + i * 74, 48, 62, 84);
      g.fillStyle = cols[i]; g.font = 'bold 52px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(syms[i], 53 + i * 74, 92);
    }
    g.fillStyle = '#f5d76e'; g.font = 'bold 24px sans-serif';
    g.fillText('JACKPOT', 128, 26);
    g.fillText('★ ★ ★', 128, 162);
    _slotTex = new THREE.CanvasTexture(c);
    return _slotTex;
  }

  /* ---------------- 名牌 / 牌 ---------------- */
  function roundRectPath(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
    g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
    g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
    g.closePath();
  }
  function makeLabel(text, color, w, h) { // 规格保持 v1.2: 尺寸/位置由调用方控制, 这里只升级质感
    var c = mkCanvas(256, 64);
    var g = c.getContext('2d');
    roundRectPath(g, 3, 3, 250, 58, 14);
    g.fillStyle = 'rgba(8,9,13,0.66)'; g.fill();
    g.strokeStyle = 'rgba(201,162,39,0.85)'; g.lineWidth = 2.5; g.stroke();
    g.font = 'bold 29px sans-serif'; g.fillStyle = color || '#f5d76e';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 34);
    var tex = new THREE.CanvasTexture(c);
    var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    sp.scale.set(w || 2.0, h || 0.5, 1);
    return sp;
  }

  /* ---------------- 表情系统 (v1.7): 自绘简笔表情脸, 不用系统 emoji 字体 ----------------
   * 每种表情 = 一张 Canvas 脸部贴图 (贴到人物头部的球面面罩上) + 头顶气泡里的同款小脸。
   * drawFace 是唯一的脸绘制实现, 面罩贴图/气泡/按钮图标共用, 保证三处长相一致。 */
  var EMOTES = [
    { id: 'guixiao', name: '鬼笑' }, { id: 'jianxiao', name: '奸笑' },
    { id: 'shuangxiao', name: '爽笑' }, { id: 'daxiao', name: '大笑' },
    { id: 'jingkong', name: '惊恐' }, { id: 'fennu', name: '愤怒' },
    { id: 'liuhan', name: '流汗' }, { id: 'sikao', name: '思考' },
    { id: 'ku', name: '哭' }, { id: 'tiaoxin', name: '挑衅' }
  ];
  var EMOTE_MS = 2500; // 表情持续时长, 到时自动恢复默认脸

  function ellipsePath(g, x, y, rx, ry) { // 用 arc+scale 画椭圆 (兼容无 ellipse 的环境, 如测试桩/老 Safari)
    g.save(); g.translate(x, y); g.scale(rx, ry);
    g.beginPath(); g.arc(0, 0, 1, 0, Math.PI * 2); g.restore();
  }
  function drawFace(g, cx, cy, R, id) {
    var u = R / 100;
    function X(dx) { return cx + dx * u; }
    function Y(dy) { return cy + dy * u; }
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2);
    g.fillStyle = id === 'fennu' ? '#efa58c' : '#f2c49b'; g.fill();
    g.lineWidth = Math.max(1.5, 2.5 * u); g.strokeStyle = 'rgba(120,72,30,0.55)'; g.stroke();
    g.lineCap = 'round'; g.lineJoin = 'round';
    var ink = '#2a1a12';
    function brow(x, y, len, ang) {
      g.strokeStyle = ink; g.lineWidth = 7 * u;
      g.beginPath();
      g.moveTo(X(x - Math.cos(ang) * len / 2), Y(y - Math.sin(ang) * len / 2));
      g.lineTo(X(x + Math.cos(ang) * len / 2), Y(y + Math.sin(ang) * len / 2));
      g.stroke();
    }
    function eyeOpen(x, y, rx, ry, pupilR, lookX, lookY) {
      ellipsePath(g, X(x), Y(y), rx * u, ry * u);
      g.fillStyle = '#ffffff'; g.fill();
      g.lineWidth = 3 * u; g.strokeStyle = ink; g.stroke();
      g.beginPath(); g.arc(X(x + (lookX || 0)), Y(y + (lookY || 0)), pupilR * u, 0, Math.PI * 2);
      g.fillStyle = ink; g.fill();
    }
    function eyeArc(x, y, r, flip) { // 闭眼弧: flip=false 为 ∩ (开心), true 为 ∪ (难过)
      g.strokeStyle = ink; g.lineWidth = 6.5 * u;
      g.beginPath();
      if (!flip) g.arc(X(x), Y(y), r * u, Math.PI * 1.08, Math.PI * 1.92);
      else g.arc(X(x), Y(y), r * u, Math.PI * 0.08, Math.PI * 0.92);
      g.stroke();
    }
    function line(x1, y1, x2, y2, w) {
      g.strokeStyle = ink; g.lineWidth = (w || 6) * u;
      g.beginPath(); g.moveTo(X(x1), Y(y1)); g.lineTo(X(x2), Y(y2)); g.stroke();
    }
    function mouthOpen(x, y, w, h, tongue) {
      ellipsePath(g, X(x), Y(y), w * u, h * u);
      g.fillStyle = '#7a2e22'; g.fill();
      if (tongue) {
        ellipsePath(g, X(x), Y(y + h * 0.45), w * 0.55 * u, h * 0.45 * u);
        g.fillStyle = '#e88ca0'; g.fill();
      }
    }
    function mouthSmileOpen(x, y, w, h) { // 张口笑: 下半椭圆 (变换法, 不依赖 g.ellipse) + 舌头
      g.save(); g.translate(X(x), Y(y)); g.scale(w * u, h * u);
      g.beginPath(); g.arc(0, 0, 1, 0, Math.PI); g.closePath(); g.restore();
      g.fillStyle = '#7a2e22'; g.fill();
      ellipsePath(g, X(x), Y(y + h * 0.55), w * 0.5 * u, h * 0.4 * u);
      g.fillStyle = '#e88ca0'; g.fill();
    }
    function mouthArc(x, y, r, flip) {
      g.strokeStyle = ink; g.lineWidth = 6.5 * u;
      g.beginPath();
      if (!flip) g.arc(X(x), Y(y), r * u, Math.PI * 0.15, Math.PI * 0.85);
      else g.arc(X(x), Y(y), r * u, Math.PI * 1.15, Math.PI * 1.85);
      g.stroke();
    }
    function teeth(x, y, w, h) {
      roundRectPath(g, X(x - w / 2), Y(y - h / 2), w * u, h * u, 4 * u);
      g.fillStyle = '#ffffff'; g.fill();
      g.lineWidth = 2.5 * u; g.strokeStyle = ink; g.stroke();
      g.beginPath();
      g.moveTo(X(x - w / 2), Y(y)); g.lineTo(X(x + w / 2), Y(y));
      for (var i = -1; i <= 1; i++) { g.moveTo(X(x + i * w / 4), Y(y - h / 2)); g.lineTo(X(x + i * w / 4), Y(y + h / 2)); }
      g.stroke();
    }
    function sweat(x, y, k) {
      g.beginPath();
      g.moveTo(X(x), Y(y - 15 * k));
      g.bezierCurveTo(X(x + 10 * k), Y(y), X(x + 8 * k), Y(y + 9 * k), X(x), Y(y + 12 * k));
      g.bezierCurveTo(X(x - 8 * k), Y(y + 9 * k), X(x - 10 * k), Y(y), X(x), Y(y - 15 * k));
      g.fillStyle = '#7ec3ff'; g.fill();
      g.lineWidth = 2 * u; g.strokeStyle = 'rgba(40,90,160,0.7)'; g.stroke();
    }
    function tear(x, y, len) {
      g.strokeStyle = '#7ec3ff'; g.lineWidth = 7 * u;
      g.beginPath(); g.moveTo(X(x), Y(y)); g.lineTo(X(x), Y(y + len)); g.stroke();
    }
    switch (id) {
      case 'guixiao': // 鬼笑: 一眉高挑、半眯眼斜视、嘴角单边上扬
        brow(-36, -45, 32, 0.18); brow(36, -33, 32, -0.12);
        eyeOpen(-36, -8, 15, 9, 5, 4, 1); eyeOpen(36, -8, 15, 9, 5, 4, 1);
        line(-51, -16, -21, -16, 5); line(21, -16, 51, -16, 5);
        g.strokeStyle = ink; g.lineWidth = 6.5 * u;
        g.beginPath(); g.moveTo(X(-18), Y(36)); g.quadraticCurveTo(X(4), Y(50), X(32), Y(28)); g.stroke();
        break;
      case 'jianxiao': // 奸笑: 眉毛内压、眯眼、露齿宽 grin
        brow(-34, -32, 34, 0.5); brow(34, -32, 34, -0.5);
        line(-51, -8, -21, -5, 6); line(21, -5, 51, -8, 6);
        g.beginPath(); g.arc(X(-36), Y(1), 3.2 * u, 0, Math.PI * 2); g.fillStyle = ink; g.fill();
        g.beginPath(); g.arc(X(36), Y(1), 3.2 * u, 0, Math.PI * 2); g.fill();
        teeth(0, 38, 64, 24);
        break;
      case 'shuangxiao': // 爽笑: 闭眼弯弧、张口笑
        brow(-36, -40, 30, 0); brow(36, -40, 30, 0);
        eyeArc(-36, -8, 15, false); eyeArc(36, -8, 15, false);
        mouthSmileOpen(0, 30, 30, 24);
        break;
      case 'daxiao': // 大笑: 闭眼、嘴张到最大、笑出眼泪
        brow(-36, -42, 30, 0); brow(36, -42, 30, 0);
        eyeArc(-36, -10, 15, false); eyeArc(36, -10, 15, false);
        mouthOpen(0, 40, 30, 27, true);
        sweat(-62, -4, 0.75); sweat(62, -4, 0.75);
        break;
      case 'jingkong': // 惊恐: 眉毛高拱、瞪眼小瞳孔、O 型嘴、冒汗
        eyeArc(-36, -46, 14, false); eyeArc(36, -46, 14, false);
        eyeOpen(-36, -8, 16, 19, 5, 0, -2); eyeOpen(36, -8, 16, 19, 5, 0, -2);
        mouthOpen(0, 44, 13, 17, false);
        sweat(63, -28, 0.9); sweat(-64, 8, 0.65);
        break;
      case 'fennu': // 愤怒: 红脸、竖眉、瞪眼、咬牙、青筋
        brow(-34, -30, 36, 0.62); brow(34, -30, 36, -0.62);
        eyeOpen(-36, -6, 15, 8, 5, 0, 2); eyeOpen(36, -6, 15, 8, 5, 0, 2);
        line(-51, -14, -21, -14, 5); line(21, -14, 51, -14, 5);
        teeth(0, 42, 52, 18);
        g.strokeStyle = '#c0272d'; g.lineWidth = 5 * u;
        g.beginPath(); g.moveTo(X(48), Y(-58)); g.lineTo(X(68), Y(-44)); g.stroke();
        g.beginPath(); g.moveTo(X(68), Y(-58)); g.lineTo(X(48), Y(-44)); g.stroke();
        break;
      case 'liuhan': // 流汗(心虚): 八字眉、眼神乱瞟、波浪嘴、大汗滴
        brow(-35, -36, 32, -0.4); brow(35, -36, 32, 0.4);
        eyeOpen(-36, -8, 14, 11, 5, -6, 0); eyeOpen(36, -8, 14, 11, 5, -6, 0);
        g.strokeStyle = ink; g.lineWidth = 6 * u;
        g.beginPath(); g.moveTo(X(-26), Y(40));
        g.quadraticCurveTo(X(-17), Y(31), X(-8), Y(40));
        g.quadraticCurveTo(X(1), Y(49), X(10), Y(40));
        g.quadraticCurveTo(X(18), Y(32), X(26), Y(40));
        g.stroke();
        sweat(57, -36, 1.15); sweat(-59, 12, 0.8);
        break;
      case 'sikao': // 思考: 一眉挑起、眼神上瞟、抿嘴、思考小点
        brow(-36, -45, 32, 0.1); brow(36, -32, 32, 0);
        eyeOpen(-36, -8, 14, 12, 5, 5, -4); eyeOpen(36, -8, 14, 12, 5, 5, -4);
        line(-6, 42, 22, 42, 6);
        g.beginPath(); g.arc(X(55), Y(-52), 4 * u, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,0.85)'; g.fill();
        g.beginPath(); g.arc(X(66), Y(-65), 5.5 * u, 0, Math.PI * 2); g.fill();
        break;
      case 'ku': // 哭: 八字眉、闭眼、两道泪痕、撇嘴
        brow(-35, -38, 32, -0.5); brow(35, -38, 32, 0.5);
        eyeArc(-36, -2, 14, true); eyeArc(36, -2, 14, true);
        tear(-36, 4, 32); tear(36, 4, 32);
        mouthArc(0, 56, 20, true);
        break;
      case 'tiaoxin': // 挑衅: 单眼眨眼、挑眉、坏笑吐舌头
        brow(-36, -36, 32, 0.05); brow(36, -43, 32, -0.15);
        line(-50, -8, -22, -8, 6.5);
        eyeOpen(36, -8, 15, 13, 6, 0, 0);
        g.strokeStyle = ink; g.lineWidth = 6.5 * u;
        g.beginPath(); g.moveTo(X(-20), Y(32)); g.quadraticCurveTo(X(2), Y(46), X(26), Y(30)); g.stroke();
        roundRectPath(g, X(-2), Y(38), 22 * u, 24 * u, 8 * u);
        g.fillStyle = '#e88ca0'; g.fill();
        g.lineWidth = 2.5 * u; g.strokeStyle = 'rgba(122,46,34,0.6)'; g.stroke();
        break;
      default: // 默认脸 (与几何五官相近的平和表情)
        brow(-36, -38, 30, 0); brow(36, -38, 30, 0);
        eyeOpen(-36, -8, 13, 14, 6, 0, 0); eyeOpen(36, -8, 13, 14, 6, 0, 0);
        mouthArc(0, 26, 20, false);
    }
  }
  function faceTexture(id) {
    var key = 'face_' + id;
    if (texCache[key]) return texCache[key];
    var c = mkCanvas(256, 256), g = c.getContext('2d');
    drawFace(g, 128, 128, 112, id);
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }
  function bubbleTexture(id) { // 头顶气泡: 深色描金圆角气泡 + 尾巴 + 同款小脸
    var key = 'bubble_' + id;
    if (texCache[key]) return texCache[key];
    var c = mkCanvas(256, 256), g = c.getContext('2d');
    g.beginPath();
    g.moveTo(112, 192); g.lineTo(144, 192); g.lineTo(128, 230); g.closePath();
    g.fillStyle = 'rgba(12,13,20,0.95)'; g.fill();
    roundRectPath(g, 30, 24, 196, 172, 28);
    g.fillStyle = 'rgba(12,13,20,0.95)'; g.fill();
    g.lineWidth = 5; g.strokeStyle = '#c9a227'; g.stroke();
    drawFace(g, 128, 110, 64, id);
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }
  function drawFaceIcon(canvas, id) { // 供 app 的表情按钮/DOM 气泡画同款小脸
    if (!canvas || !canvas.getContext) return;
    var g = canvas.getContext('2d');
    g.clearRect(0, 0, canvas.width, canvas.height);
    drawFace(g, canvas.width / 2, canvas.height / 2, Math.min(canvas.width, canvas.height) / 2 - 2, id);
  }

  function makeCardMesh(card) {
    var grp = new THREE.Group();
    grp.rotation.order = 'YXZ'; // 先偏航再俯仰: 自己的底牌可立起朝向镜头
    var box = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.016, 0.5),
      stdMat('cardBody', { color: 0xf2f0e6, roughness: 0.42 }));
    grp.add(box);
    var face = new THREE.Mesh(new THREE.PlaneGeometry(0.345, 0.485),
      new THREE.MeshStandardMaterial({ map: cardTexture(card), side: THREE.FrontSide, roughness: 0.35 }));
    face.rotation.x = -Math.PI / 2; face.position.y = 0.01;
    grp.add(face);
    grp.userData.face = face;
    return grp;
  }
  function setCardFace(mesh, card) {
    mesh.userData.face.material.map = cardTexture(card);
    mesh.userData.face.material.needsUpdate = true;
  }

  /* ---------------- 人物建模 ---------------- */
  function addFace(head, opts) { // 五官几何点缀: 眼睛/眉毛/嘴唇/腮红, 全部在头部 +Z 正面
    opts = opts || {};
    head.userData.features = []; // v1.7: 表情面罩启用时隐藏几何五官, 恢复时再显示
    var eyeMat = stdMat('eye', { color: 0x241a16, roughness: 0.35 });
    [-1, 1].forEach(function (s) {
      var eye = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 6), eyeMat);
      eye.position.set(0.056 * s, 0.018, 0.148); head.add(eye); head.userData.features.push(eye);
      var brow = opts.thickBrows
        ? new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.021, 0.01), eyeMat)   // v1.9 大军: 浓眉 (更宽更厚, 压眼怒相)
        : new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.008, 0.008), eyeMat);
      brow.position.set(0.056 * s, opts.thickBrows ? 0.048 : 0.052, 0.15); brow.rotation.z = -0.15 * s; head.add(brow); head.userData.features.push(brow);
      if (opts.blush) {
        var bl = new THREE.Mesh(new THREE.CircleGeometry(0.026, 10),
          new THREE.MeshBasicMaterial({ color: 0xe88ca0, transparent: true, opacity: 0.5 }));
        bl.position.set(0.098 * s, -0.045, 0.122); bl.rotation.y = 0.5 * s; head.add(bl); head.userData.features.push(bl);
      }
    });
    var lips = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8),
      stdMat(opts.lipKey || 'lips', { color: opts.lipColor || 0xb03a4b, roughness: 0.5 }));
    lips.scale.set(1.5, 0.55, 0.6); lips.position.set(0, -0.062, 0.148); head.add(lips); head.userData.features.push(lips);
  }
  function makeHead(r, opts) {
    var head = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14),
      stdMat('skin', { color: SKIN, roughness: 0.62 }));
    addFace(head, opts);
    return head;
  }

  function makeDealer(cfg) {
    var grp = new THREE.Group();
    var dressMat = new THREE.MeshStandardMaterial({ color: cfg.dress, roughness: 0.42, metalness: 0.08 });
    var skinMat = stdMat('skin', { color: SKIN, roughness: 0.62 });
    var goldMat = stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 });
    // 礼服裙身: Lathe 曲线 (裙摆→腰→胸→肩)
    var pts = [];
    [[0.335, 0.07], [0.315, 0.22], [0.235, 0.48], [0.155, 0.72], [0.138, 0.82],
     [0.158, 0.97], [0.168, 1.06], [0.105, 1.15], [0.05, 1.19]].forEach(function (p) {
      pts.push(new THREE.Vector2(p[0], p[1]));
    });
    var dress = new THREE.Mesh(new THREE.LatheGeometry(pts, 16), dressMat);
    grp.add(dress);
    var trim = new THREE.Mesh(new THREE.TorusGeometry(0.30, 0.014, 8, 24), goldMat); // 裙摆描金
    trim.rotation.x = Math.PI / 2; trim.position.y = 0.1; grp.add(trim);
    var waist = new THREE.Mesh(new THREE.TorusGeometry(0.142, 0.012, 8, 20), goldMat); // 金腰带
    waist.rotation.x = Math.PI / 2; waist.position.y = 0.84; grp.add(waist);
    // 高跟鞋示意 (裙摆下露鞋尖)
    var shoeMat = stdMat('shoe', { color: 0x14100e, roughness: 0.35 });
    [-1, 1].forEach(function (s) {
      var shoe = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.045, 0.17), shoeMat);
      shoe.position.set(0.095 * s, 0.028, 0.1); grp.add(shoe);
    });
    // 脖子 + 头 + 项链
    var neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.12, 10), skinMat);
    neck.position.y = 1.22; grp.add(neck);
    var head = makeHead(0.16, { blush: true });
    head.position.y = 1.42; grp.add(head);
    var necklace = new THREE.Mesh(new THREE.TorusGeometry(0.078, 0.011, 8, 18), goldMat);
    necklace.position.set(0, 1.17, 0.045); necklace.rotation.x = 1.15; grp.add(necklace);
    // 发型 (三种, 发色按桌配置)
    var hairMat = new THREE.MeshStandardMaterial({ color: cfg.hair, roughness: 0.85 });
    var cap = new THREE.Mesh(new THREE.SphereGeometry(0.172, 16, 12), hairMat);
    cap.position.set(0, 1.465, -0.018); cap.scale.set(1, 0.82, 1); grp.add(cap);
    if (cfg.hairStyle === 0) { // 长发: 后披 + 两侧垂发
      var back = new THREE.Mesh(new THREE.SphereGeometry(0.165, 14, 12), hairMat);
      back.position.set(0, 1.08, -0.105); back.scale.set(0.95, 1.65, 0.5); grp.add(back);
      [-1, 1].forEach(function (s) {
        var strand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), hairMat);
        strand.position.set(0.155 * s, 1.18, 0.03); strand.scale.set(0.7, 2.2, 0.7); grp.add(strand);
      });
    } else if (cfg.hairStyle === 1) { // 盘发: 发髻 + 金簪
      var bun = new THREE.Mesh(new THREE.SphereGeometry(0.088, 12, 10), hairMat);
      bun.position.set(0, 1.60, -0.075); grp.add(bun);
      var pin = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.2, 6), goldMat);
      pin.position.set(0.03, 1.615, -0.075); pin.rotation.z = 1.25; grp.add(pin);
    } else { // 短发: 贴合弧面 + 侧分刘海块
      var fringe = new THREE.Mesh(new THREE.SphereGeometry(0.168, 14, 10), hairMat);
      fringe.position.set(0.02, 1.50, 0.045); fringe.scale.set(0.95, 0.55, 0.8); grp.add(fringe);
    }
    // 手臂: 肩部礼服袖口 + 肤色臂 + 手 (pivot 供发牌摆动动画)
    function arm(side) {
      var pivot = new THREE.Group();
      pivot.position.set(0.185 * side, 1.1, 0.01);
      var sleeve = new THREE.Mesh(new THREE.SphereGeometry(0.062, 10, 8), dressMat);
      pivot.add(sleeve);
      var a = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.033, 0.52, 8), skinMat);
      a.position.y = -0.27; pivot.add(a);
      var hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), skinMat);
      hand.position.y = -0.55; pivot.add(hand);
      pivot.rotation.x = -0.7; pivot.rotation.z = 0.22 * side;
      grp.add(pivot);
      return pivot;
    }
    var sh = shadowDisc(0.5, 0.5); sh.position.y = 0.012; grp.add(sh);
    var label = makeLabel('荷官 ' + cfg.name, null, 1.7, 0.43);
    label.position.y = 1.98; grp.add(label); // 保持 v1.2 规格: 抬高缩小, 与玩家名牌错开
    return { group: grp, armL: arm(-1), armR: arm(1), boost: 0, swayPhase: Math.random() * 6 };
  }

  var ROLE_OUTFIT = {
    gaojin: { cloth: 0xf0ead8, rough: 0.55, metal: 0.0, hair: 0x191919, hairStyle: 0, accent: 'bowtie' },
    axing: { cloth: 0x6c3483, rough: 0.9, metal: 0.0, hair: 0x4a2c14, hairStyle: 1, accent: 'hood' },
    xiaodao: { cloth: 0x1f4e4a, rough: 0.45, metal: 0.35, hair: 0x101010, hairStyle: 2, accent: 'zipper' },
    // v1.8 新角色着装
    shiyijian: { cloth: 0x3d2b56, rough: 0.5, metal: 0.1, hair: 0x1a1a1a, hairStyle: 0, accent: 'gloves' },   // 石一坚: 深紫魔术礼服 + 白手套
    chenjincheng: { cloth: 0x232326, rough: 0.5, metal: 0.05, hair: 0x3a3a3a, hairStyle: 2, accent: 'redtie' }, // 陈金城: 炭黑三件套 + 暗红领带
    qimeng: { cloth: 0xb01e28, rough: 0.42, metal: 0.08, hair: 0x191410, hairStyle: 3, accent: '', female: true }, // 绮梦: 红色长裙女性建模 (与荷官礼服色/发型区分)
    longwu: { cloth: 0x0e0e10, rough: 0.55, metal: 0.05, hair: 0x0c0c0c, hairStyle: 2, accent: 'sunglasses' },  // 龙五: 全黑西装 + 墨镜
    // v1.9 新角色着装
    sanshu: { cloth: 0xd96f32, rough: 0.85, metal: 0.0, hair: 0x241a12, hairStyle: 1, accent: '', round: true, legColor: 0x3f6fb5 }, // 三叔: 橙色花衬衫 + 蓝大裤衩 + 圆润体型 (喜剧感)
    dajun: { cloth: 0x2f353d, rough: 0.6, metal: 0.05, hair: 0x101010, hairStyle: 2, accent: 'maocollar', thickBrows: true, powerPose: true } // 大军: 深色中山装立领 + 发功手势 (一臂抬起) + 浓眉
  };
  function makeFigure(role) { // 坐姿人形 (对局座位); 本地玩家化身也用它但永不可见
    var o = ROLE_OUTFIT[role] || { cloth: 0x666666, rough: 0.8, metal: 0, hair: 0x222222, hairStyle: 2, accent: '' };
    var grp = new THREE.Group();
    var clothMat = new THREE.MeshStandardMaterial({ color: o.cloth, roughness: o.rough, metalness: o.metal });
    var skinMat = stdMat('skin', { color: SKIN, roughness: 0.62 });
    // 躯干: Lathe 肩腰曲线 (坐姿, 略前倾由 group 子层 pivot 实现); 女性角色换礼服裙身曲线 (复用荷官 Lathe 管线, 坐姿裙摆版)
    var torso = new THREE.Group(); torso.position.y = 0.52; grp.add(torso);
    var pts = [];
    var profile = o.female
      ? [[0.30, 0.0], [0.27, 0.10], [0.16, 0.26], [0.135, 0.36], [0.155, 0.46], [0.10, 0.53]]  // 绮梦: 裙摆→收腰→胸→肩
      : o.round
      ? [[0.27, 0.0], [0.29, 0.14], [0.25, 0.30], [0.245, 0.42], [0.15, 0.52]]               // 三叔: 圆润肚腩体型
      : [[0.20, 0.0], [0.215, 0.14], [0.175, 0.30], [0.185, 0.42], [0.115, 0.52]];
    profile.forEach(function (p) { pts.push(new THREE.Vector2(p[0], p[1])); });
    var chest = new THREE.Mesh(new THREE.LatheGeometry(pts, 14), clothMat);
    torso.add(chest);
    if (o.female) { // 绮梦: 裙摆描金边 (与荷官同管线, 红裙区分)
      var trim = new THREE.Mesh(new THREE.TorusGeometry(0.285, 0.012, 8, 22),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      trim.rotation.x = Math.PI / 2; trim.position.y = 0.03; torso.add(trim);
    }
    if (o.accent === 'bowtie') { // 高进: 黑领结 + 白衬衫前襟
      var shirt = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.3, 0.02),
        stdMat('shirt', { color: 0xffffff, roughness: 0.6 }));
      shirt.position.set(0, 0.3, 0.175); shirt.rotation.x = 0.1; torso.add(shirt);
      var bow = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.045, 0.03),
        stdMat('bowtie', { color: 0x14100e, roughness: 0.5 }));
      bow.position.set(0, 0.485, 0.13); torso.add(bow);
    } else if (o.accent === 'hood') { // 阿星: 卫衣兜帽 (颈后半环)
      var hood = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.045, 8, 14), clothMat);
      hood.position.set(0, 0.47, -0.055); hood.rotation.x = 0.5; torso.add(hood);
    } else if (o.accent === 'zipper') { // 陈小刀: 皮衣拉链亮线
      var zip = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.42, 0.012),
        stdMat('zipper', { color: 0xb9c4c9, roughness: 0.3, metalness: 0.8 }));
      zip.position.set(0, 0.27, 0.183); zip.rotation.x = 0.08; torso.add(zip);
    } else if (o.accent === 'redtie') { // 陈金城: 深灰衬衫前襟 + 暗红领带
      var shirt2 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.32, 0.02),
        stdMat('darkshirt', { color: 0x3c3f45, roughness: 0.6 }));
      shirt2.position.set(0, 0.3, 0.172); shirt2.rotation.x = 0.1; torso.add(shirt2);
      var tie = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.3, 0.014),
        stdMat('redtie', { color: 0x7e1f2b, roughness: 0.45 }));
      tie.position.set(0, 0.29, 0.186); tie.rotation.x = 0.1; torso.add(tie);
    } else if (o.accent === 'maocollar') { // 大军: 中山装立领 + 同色盘扣前襟
      var collar = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.095, 0.07, 12, 1, true), clothMat);
      collar.position.set(0, 0.52, 0.01); torso.add(collar);
      var placket = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.4, 0.012),
        stdMat('maobutton', { color: 0x1c2126, roughness: 0.5 }));
      placket.position.set(0, 0.28, 0.178); placket.rotation.x = 0.08; torso.add(placket);
    }
    // 手臂: 肩→桌面前伸 (坐姿搭桌); 石一坚戴白手套 (魔术师标志)
    var handMat = o.accent === 'gloves' ? stdMat('glove', { color: 0xf5f2ea, roughness: 0.7 }) : skinMat;
    var armPivots = [];
    [-1, 1].forEach(function (s) {
      var pivot = new THREE.Group();
      pivot.position.set(0.20 * s, 0.44, 0.01); torso.add(pivot);
      var a = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.036, 0.46, 8), clothMat);
      a.position.y = -0.22; pivot.add(a);
      var hand = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), handMat);
      hand.position.y = -0.47; pivot.add(hand);
      pivot.rotation.x = -1.05; pivot.rotation.z = 0.18 * s;
      armPivots.push(pivot);
    });
    if (o.powerPose) { // 大军发功手势感: 右臂抬起前推 (掌心朝桌), 左臂沉肘压桌
      armPivots[1].rotation.x = -1.95; armPivots[1].rotation.z = 0.05;
      armPivots[0].rotation.x = -0.6;
    }
    var neck = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.046, 0.1, 10), skinMat);
    neck.position.y = 1.06; grp.add(neck);
    var head = makeHead(0.148, o.female ? { blush: true, lipColor: 0xc22e42 } : { lipColor: 0x9a5a4a, thickBrows: !!o.thickBrows });
    head.position.y = 1.22; grp.add(head);
    if (o.accent === 'sunglasses') { // 龙五: 墨镜 (挂在头部正面, 表情面罩启用时随五官一起隐藏)
      var shades = new THREE.Mesh(new THREE.BoxGeometry(0.235, 0.055, 0.03),
        stdMat('shades', { color: 0x0a0a0c, roughness: 0.25, metalness: 0.4 }));
      shades.position.set(0, 0.022, 0.148); head.add(shades); head.userData.features.push(shades);
      [-1, 1].forEach(function (s) {
        var temple = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.13),
          stdMat('shades', { color: 0x0a0a0c, roughness: 0.25, metalness: 0.4 }));
        temple.position.set(0.125 * s, 0.026, 0.075); head.add(temple); head.userData.features.push(temple);
      });
    }
    // v1.7 表情面罩: 球面贴片盖在头部正面 (phi 以 +Z 为中心, theta 以赤道为中心), 默认隐藏;
    // 触发表情时换上对应自绘脸贴图并隐藏几何五官, 2.5 秒后恢复 (见 setFigEmote)
    var faceCap = new THREE.Mesh(
      new THREE.SphereGeometry(0.157, 18, 12, Math.PI / 2 - 0.95, 1.9, Math.PI / 2 - 0.92, 1.84),
      new THREE.MeshBasicMaterial({ map: faceTexture('shuangxiao'), transparent: true, depthWrite: false }));
    faceCap.position.y = 1.22; faceCap.visible = false;
    grp.add(faceCap);
    grp.userData.faceCap = faceCap;
    grp.userData.headFeatures = head.userData.features || [];
    // v1.7 头顶表情气泡 (名牌在 y=1.52, 气泡在其上方)
    var bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture('shuangxiao'), transparent: true, depthWrite: false }));
    bubble.scale.set(1.05, 1.05, 1); bubble.position.y = 2.2; bubble.visible = false;
    grp.add(bubble);
    grp.userData.bubble = bubble;
    var hairMat = new THREE.MeshStandardMaterial({ color: o.hair, roughness: 0.9 });
    var cap = new THREE.Mesh(new THREE.SphereGeometry(0.158, 14, 10), hairMat);
    cap.position.set(0, 1.265, -0.015); cap.scale.set(1, 0.8, 1); grp.add(cap);
    if (o.hairStyle === 1) { // 阿星: 蓬松顶
      var top = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), hairMat);
      top.position.set(0.02, 1.36, 0.01); top.scale.set(1.15, 0.6, 1.05); grp.add(top);
    } else if (o.hairStyle === 0) { // 高进: 背头侧块
      var side = new THREE.Mesh(new THREE.SphereGeometry(0.155, 12, 10), hairMat);
      side.position.set(0, 1.245, -0.045); side.scale.set(1.02, 0.78, 1); grp.add(side);
    } else if (o.hairStyle === 3) { // 绮梦: 长发披肩 (后披 + 两侧垂发, 与荷官发型同管线但配红裙区分)
      var backHair = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), hairMat);
      backHair.position.set(0, 1.02, -0.09); backHair.scale.set(0.95, 1.7, 0.5); grp.add(backHair);
      [-1, 1].forEach(function (s) {
        var strand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), hairMat);
        strand.position.set(0.145 * s, 1.06, 0.02); strand.scale.set(0.7, 2.1, 0.7); grp.add(strand);
      });
    }
    // 坐姿腿部示意: 大腿前伸 (多被桌体遮挡, 只露膝部轮廓)
    var legMat = stdMat('leg' + role, { color: o.legColor || (role === 'gaojin' ? 0x2b2b30 : 0x23272e), roughness: 0.8 }); // 三叔: 蓝大裤衩色
    [-1, 1].forEach(function (s) {
      var thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.05, 0.42, 8), legMat);
      thigh.position.set(0.11 * s, 0.5, 0.22); thigh.rotation.x = Math.PI / 2 - 0.12; grp.add(thigh);
    });
    var sh = shadowDisc(0.48, 0.45); sh.position.y = 0.015; grp.add(sh);
    grp.userData.torso = torso;
    return grp;
  }

  function makeChair() { // 升级椅: 坐垫 + 靠背 + 描金边 (group 原点在地面, +Z 朝桌心)
    var grp = new THREE.Group();
    var fab = stdMat('chairFab', { color: 0x7a2436, roughness: 0.65 });
    var seat = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.13, 0.56), fab);
    seat.position.y = 0.47; grp.add(seat);
    var back = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.66, 0.11), fab);
    back.position.set(0, 0.82, -0.30); back.rotation.x = -0.07; grp.add(back);
    var trimT = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.035, 0.13),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    trimT.position.set(0, 1.16, -0.315); trimT.rotation.x = -0.07; grp.add(trimT);
    var post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.42, 8),
      stdMat('chairPost', { color: 0x2a2a2e, roughness: 0.5, metalness: 0.4 }));
    post.position.y = 0.21; grp.add(post);
    var foot = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.05, 14),
      stdMat('chairPost', { color: 0x2a2a2e, roughness: 0.5, metalness: 0.4 }));
    foot.position.y = 0.025; grp.add(foot);
    return grp;
  }

  /* ---------------- 陈设 ---------------- */
  function makeChandelier(x, z) { // 金色吊灯: 吊杆 + 双环 + 水晶球 + 光晕 + 点光源
    var grp = new THREE.Group(); grp.position.set(x, 0, z);
    var goldMat = stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 });
    var stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 8), goldMat);
    stem.position.y = 6.25; grp.add(stem);
    var ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.035, 8, 28), goldMat);
    ring1.rotation.x = Math.PI / 2; ring1.position.y = 5.5; grp.add(ring1);
    var ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.028, 8, 22), goldMat);
    ring2.rotation.x = Math.PI / 2; ring2.position.y = 5.14; grp.add(ring2);
    var crysMat = stdMat('crystal', { color: 0xffe2b0, emissive: 0xffbe78, emissiveIntensity: 0.9, roughness: 0.2 });
    for (var i = 0; i < 8; i++) {
      var a = i / 8 * Math.PI * 2;
      var cr = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), crysMat);
      cr.position.set(Math.cos(a) * 0.72, 5.38, Math.sin(a) * 0.72); grp.add(cr);
      var cr2 = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), crysMat);
      cr2.position.set(Math.cos(a + 0.4) * 0.44, 5.02, Math.sin(a + 0.4) * 0.44); grp.add(cr2);
    }
    var core = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), crysMat);
    core.position.y = 5.32; grp.add(core);
    var glow = glowSprite(0xffc978, 3.4, 0.5);
    glow.position.y = 5.35; grp.add(glow);
    var light = new THREE.PointLight(0xffd9a0, 0.85, 19);
    light.position.y = 4.9; grp.add(light);
    scene.add(grp);
    return light;
  }

  function buildDecor() {
    // 吧台 (后墙): 柜台 + 酒架 + 酒瓶 +吧凳
    var bar = new THREE.Group(); bar.position.set(0, 0, -19.5);
    var woodMat = new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.6 });
    var counter = new THREE.Mesh(new THREE.BoxGeometry(11, 1.12, 1.3), woodMat);
    counter.position.y = 0.56; bar.add(counter);
    var counterTop = new THREE.Mesh(new THREE.BoxGeometry(11.4, 0.07, 1.55),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    counterTop.position.y = 1.16; bar.add(counterTop);
    var shelfUnit = new THREE.Mesh(new THREE.BoxGeometry(11, 3.6, 0.45),
      stdMat('shelf', { color: 0x191b21, roughness: 0.85 }));
    shelfUnit.position.set(0, 1.8, -2.1); bar.add(shelfUnit);
    var bottleCols = [0x7ec3ff, 0xe05252, 0xf5d76e, 0x7dd87d, 0xd6336c, 0xff9d5c];
    for (var s = 0; s < 3; s++) {
      var shelf = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.06, 0.5),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      shelf.position.set(0, 0.85 + s * 1.05, -1.82); bar.add(shelf);
      for (var b = 0; b < 9; b++) {
        var bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.095, 0.52, 8),
          stdMat('bottle' + (b % bottleCols.length), {
            color: bottleCols[b % bottleCols.length], roughness: 0.15, metalness: 0.1,
            emissive: bottleCols[b % bottleCols.length], emissiveIntensity: 0.18
          }));
        bottle.position.set(-4.6 + b * 1.15 + (s % 2) * 0.3, 1.14 + s * 1.05, -1.82);
        bar.add(bottle);
      }
    }
    for (var st = 0; st < 5; st++) {
      var stoolSeat = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.09, 14),
        stdMat('chairFab', { color: 0x7a2436, roughness: 0.65 }));
      stoolSeat.position.set(-4.4 + st * 2.2, 0.78, 1.6); bar.add(stoolSeat);
      var stoolPole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.74, 8),
        stdMat('chairPost', { color: 0x2a2a2e, roughness: 0.5, metalness: 0.4 }));
      stoolPole.position.set(-4.4 + st * 2.2, 0.38, 1.6); bar.add(stoolPole);
    }
    var barGlow = glowSprite(0xff9d5c, 5.5, 0.30);
    barGlow.position.set(0, 2.6, -1); bar.add(barGlow);
    scene.add(bar);
    var barLight = new THREE.PointLight(0xffb37a, 0.55, 15);
    barLight.position.set(0, 3.4, -17.5); scene.add(barLight);
    // 老虎机 (右侧墙一排, 轮廓点缀)
    for (var mIdx = 0; mIdx < 5; mIdx++) {
      var sm = new THREE.Group();
      sm.position.set(19.5, 0, -7.5 + mIdx * 3.4);
      sm.rotation.y = -Math.PI / 2;
      var bodyM = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.78, 0.62),
        stdMat('slotBody', { color: 0x23232e, roughness: 0.5, metalness: 0.3 }));
      bodyM.position.y = 0.89; sm.add(bodyM);
      var screen = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.55),
        new THREE.MeshBasicMaterial({ map: slotTexture() }));
      screen.position.set(0, 1.22, 0.315); sm.add(screen);
      var lampM = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.09, 0.05),
        stdMat('slotLamp', { color: 0xffd76e, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.4 }));
      lampM.position.set(0, 1.86, 0.2); sm.add(lampM);
      scene.add(sm);
    }
    // 壁灯 (墙面一圈 8 盏: 金座 + 光晕, 无光源成本)
    for (var wI = 0; wI < 8; wI++) {
      var wa = wI / 8 * Math.PI * 2 + Math.PI / 8;
      var wx = Math.cos(wa) * 25.6, wz = Math.sin(wa) * 25.6;
      var base = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.42, 0.1),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      base.position.set(wx, 3.35, wz);
      base.lookAt(0, 3.35, 0);
      scene.add(base);
      var wGlow = glowSprite(0xffc978, 1.7, 0.65);
      wGlow.position.set(wx * 0.985, 3.35, wz * 0.985);
      scene.add(wGlow);
    }
  }

  /* ---------------- 牌桌搭建 ---------------- */
  function seatAngle(n, i) { return (i / n) * Math.PI * 2 + Math.PI / 2; }

  function buildTable(t, pos) {
    var grp = new THREE.Group(); grp.position.copy(pos);
    var R = t.seats >= 6 ? 2.6 : (t.seats === 3 ? 1.9 : 1.6);
    // 地毯 + 假阴影 + 暖光池 (都在桌组外层地面, y 逐层错开防闪烁)
    var carpet = new THREE.Mesh(new THREE.CircleGeometry(R + 1.7, 30),
      new THREE.MeshStandardMaterial({ map: carpetTexture(), roughness: 0.95 }));
    carpet.rotation.x = -Math.PI / 2; carpet.position.y = 0.01;
    scene.add(carpet); carpet.position.x = pos.x; carpet.position.z = pos.z;
    var pool = new THREE.Mesh(new THREE.CircleGeometry(R + 1.1, 26),
      new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xffca7a, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false }));
    pool.rotation.x = -Math.PI / 2; pool.position.set(pos.x, 0.016, pos.z);
    scene.add(pool);
    var felt = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.18, 36),
      new THREE.MeshStandardMaterial({ map: feltTexture(), roughness: 0.92 }));
    felt.position.y = 0.95; grp.add(felt);
    var rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.12, 12, 40),
      new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.55 }));
    rim.rotation.x = Math.PI / 2; rim.position.y = 1.02; grp.add(rim);
    var trim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.115, 0.016, 8, 40),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    trim.rotation.x = Math.PI / 2; trim.position.y = 1.06; grp.add(trim);
    var base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.48, 0.9, 12),
      stdMat('tableBase', { color: 0x24242a, roughness: 0.45, metalness: 0.35 }));
    base.position.y = 0.45; grp.add(base);
    var baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.02, 8, 20),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    baseRing.rotation.x = Math.PI / 2; baseRing.position.y = 0.06; grp.add(baseRing);
    var tShadow = shadowDisc(R + 0.55, 0.5); tShadow.position.y = 0.006; grp.add(tShadow);
    var seats = [], chairs = [];
    for (var i = 0; i < t.seats; i++) {
      var ang = seatAngle(t.seats, i);
      var sx = Math.cos(ang) * (R + 0.75), sz = Math.sin(ang) * (R + 0.75);
      var chair = makeChair();
      chair.position.set(sx, 0, sz);
      chair.rotation.y = Math.atan2(-Math.cos(ang), -Math.sin(ang)); // 椅面朝桌心
      grp.add(chair);
      chairs.push(chair);
      seats.push(new THREE.Vector3(pos.x + sx, 0, pos.z + sz));
    }
    var dealer = makeDealer(t.dealer);
    dealer.group.position.set(0, 0, -(R + 0.55));
    grp.add(dealer.group);
    // 牌堆(荷官手边): 顶面牌背纹理
    var deckSide = stdMat('deckSide', { color: 0x3a0f16, roughness: 0.55 });
    var deckTop = new THREE.MeshStandardMaterial({ map: cardBackTexture(), roughness: 0.5 });
    var deckMesh = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.09, 0.52),
      [deckSide, deckSide, deckTop, deckSide, deckSide, deckSide]);
    deckMesh.position.set(0.55, 1.09, -(R - 0.55));
    grp.add(deckMesh);
    // v1.6: 桌名牌盲注也按 BB 显示, 与全站统一走引擎的 formatBB (casino3d 不另拼格式)
    var bbTxt = (window.PokerEngine && window.PokerEngine.formatBB)
      ? window.PokerEngine.formatBB(t.sb, t.bb) + '/' + window.PokerEngine.formatBB(t.bb, t.bb) : (t.sb + '/' + t.bb);
    var title = makeLabel(t.name + ' · 盲注 ' + bbTxt, '#ffffff', 2.6, 0.65);
    title.position.set(0, 2.75, 0); grp.add(title);
    grp.traverse(function (o) { o.userData.tableId = t.id; });
    scene.add(grp);
    tableOrder.push(t.id);
    tables[t.id] = {
      group: grp, dealer: dealer, center: pos.clone(), seats: seats, chairs: chairs, title: title, R: R,
      deckMesh: deckMesh, cfg: t,
      rt: {
        figGroup: null, figKey: '', figs: [], actorSlot: -1, cardMeshes: {}, chipGroup: null,
        handIndex: -1, boardCount: 0, potShown: -1, mySlot: -1,
        shakeT: 0, highlights: [], pulses: [], turnRing: null
      }
    };
  }

  /* ---------------- 对局布局坐标 (世界坐标) ---------------- */
  function deckPos(tb) { return new THREE.Vector3(tb.center.x + 0.55, 1.16, tb.center.z - (tb.R - 0.55)); }
  function holePos(tb, slot, idx) {
    var n = tb.cfg.seats, ang = seatAngle(n, slot);
    var r = tb.R - 0.52;
    var tx = -Math.sin(ang), tz = Math.cos(ang); // 切向
    var off = (idx - 0.5) * 0.42;
    return new THREE.Vector3(tb.center.x + Math.cos(ang) * r + tx * off, 1.06, tb.center.z + Math.sin(ang) * r + tz * off);
  }
  function holeRotY(n, slot) { return -seatAngle(n, slot) - Math.PI / 2; }
  function boardPos(tb, k) { return new THREE.Vector3(tb.center.x + (k - 2) * 0.44, 1.06, tb.center.z + 0.12); }
  function potPos(tb) { return new THREE.Vector3(tb.center.x, 1.05, tb.center.z + 0.66); }

  function isFlying(mesh) {
    for (var i = 0; i < flyAnims.length; i++) if (flyAnims[i].mesh === mesh) return true;
    return false;
  }
  function claimGlow() {
    for (var i = 0; i < glowPool.length; i++) if (!glowPool[i].visible) return glowPool[i];
    return null;
  }
  function flyTo(mesh, from, to, delay, dur, temp) {
    mesh.position.copy(from);
    mesh.visible = true;
    var glow = claimGlow();
    if (glow) { glow.visible = true; glow.position.copy(from); }
    flyAnims.push({
      mesh: mesh, from: from.clone(), to: to.clone(), t: -(delay || 0), dur: dur || 0.5,
      temp: !!temp, ease: temp ? 'inout' : 'out', glow: glow
    });
  }

  /* 第一人称眼位: 坐在座位上, 眼睛略向桌心内收, 看向桌心桌面 */
  function applySeatCamera(tb, slot) {
    var n = tb.cfg.seats;
    var seat = tb.seats[slot % n];
    var dir = new THREE.Vector3(seat.x - tb.center.x, 0, seat.z - tb.center.z).normalize();
    fpEye = new THREE.Vector3(tb.center.x + dir.x * (tb.R + 0.5), 1.45, tb.center.z + dir.z * (tb.R + 0.5));
    fpLook = new THREE.Vector3(tb.center.x, 0.98, tb.center.z);
    camera.position.copy(fpEye);
    camera.lookAt(fpLook);
    if (avatar) avatar.position.copy(seat); // 化身本体不可见, 仅保留逻辑位置
    // 自己坐的椅子就在镜头下方/身后, 对局中隐藏, 避免椅背成为遮挡块
    tb.chairs.forEach(function (ch, i) { ch.visible = i !== (slot % n); });
    tb.title.visible = false; // 桌名大字只在大厅显示
  }

  /* ---------------- 对局同步: 消费过滤后的视图 ---------------- */
  function syncTable(view, myId) {
    if (!renderer || mode !== 'table' || !focusTable || !view) return;
    var tb = tables[focusTable]; if (!tb) return;
    var rt = tb.rt, n = tb.cfg.seats;

    rt.actorSlot = view.players.findIndex(function (p) { return p.id === view.actorId; });

    /* --- 对手/自己化身 --- */
    var figKey = view.players.map(function (p) { return p.id + p.role + (p.folded ? 'F' : ''); }).join('|');
    if (figKey !== rt.figKey) {
      rt.figKey = figKey;
      if (rt.figGroup) { scene.remove(rt.figGroup); }
      rt.figGroup = new THREE.Group();
      rt.figs = [];
      view.players.forEach(function (p, slot) {
        if (p.id === myId) return; // 自己第一人称, 不在桌上放自己的化身
        var fig = makeFigure(p.role);
        var sp = tb.seats[slot % n];
        fig.position.copy(sp);
        fig.lookAt(tb.center.x, 0, tb.center.z);
        fig.userData.basePos = sp.clone();
        fig.userData.phase = slot * 1.37;
        fig.userData.curLean = 0;
        fig.userData.slot = slot;
        fig.userData.role = p.role; // v1.8: 供冒烟断言新角色渲染
        var dx = tb.center.x - sp.x, dz = tb.center.z - sp.z;
        var dl = Math.sqrt(dx * dx + dz * dz) || 1;
        fig.userData.leanDir = { x: dx / dl, z: dz / dl };
        if (p.folded) fig.traverse(function (o) {
          if (o.material && o.material.clone) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.4; }
        });
        var lb = makeLabel(p.name + ' · ' + p.roleName, '#ffffff', 1.9, 0.48);
        lb.position.y = 1.52; fig.add(lb); // 人形变高后名牌随之抬高, 仍低于荷官名牌 (1.98) 保持错高
        rt.figGroup.add(fig);
        rt.figs.push(fig);
      });
      // 行动者光环
      var ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.55, 24),
        new THREE.MeshBasicMaterial({ color: 0xf5d76e, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; ring.visible = false;
      rt.figGroup.add(ring); rt.turnRing = ring;
      scene.add(rt.figGroup);
    }
    if (rt.figGroup) rt.figGroup.visible = true;
    if (rt.turnRing) {
      var ai = rt.actorSlot;
      if (ai >= 0 && view.players[ai].id !== myId) {
        rt.turnRing.visible = true;
        var asp = tb.seats[ai % n];
        rt.turnRing.position.set(asp.x, 0.03, asp.z);
      } else rt.turnRing.visible = false;
    }

    /* --- 我的座位镜头 (第一人称眼位) --- */
    var mySlot = view.players.findIndex(function (p) { return p.id === myId; });
    if (mySlot >= 0 && mySlot !== rt.mySlot) {
      rt.mySlot = mySlot;
      applySeatCamera(tb, mySlot);
    }

    /* --- 牌面 --- */
    var newHand = view.handIndex !== rt.handIndex;
    if (newHand) { rt.handIndex = view.handIndex; rt.boardCount = 0; }
    function getMesh(key) {
      if (!rt.cardMeshes[key]) { var m = makeCardMesh(null); scene.add(m); rt.cardMeshes[key] = m; }
      return rt.cardMeshes[key];
    }
    // 底牌
    view.players.forEach(function (p, slot) {
      for (var idx = 0; idx < 2; idx++) {
        var key = 'hole' + slot + '_' + idx;
        var mesh = getMesh(key);
        var revealed = p.hole && p.hole[idx];
        var mine = p.id === myId;
        var myCard = mine && view.me && view.me.hole ? view.me.hole[idx] : null;
        if (myCard && myCard.masked) myCard = null; // v1.9 发功蒙眼: 本人被遮蔽的底牌在 3D 里同步显示牌背
        var show = p.holeCount > idx && (!p.folded || revealed || mine);
        mesh.visible = !!show;
        if (!show) continue;
        setCardFace(mesh, revealed ? p.hole[idx] : (mine ? myCard : null));
        mesh.rotation.y = holeRotY(n, slot);
        var target = holePos(tb, slot, idx);
        if (mine) {
          // 自己的底牌: 拉到视野正前方近处, 放大并立起朝向镜头 (认牌仍以 HUD 大牌为准)
          var seatW = tb.seats[slot % n];
          target.lerp(new THREE.Vector3(seatW.x, target.y, seatW.z), 0.38);
          target.y = 1.13;
          mesh.rotation.x = -0.52;
          mesh.scale.setScalar(1.55);
        } else {
          mesh.rotation.x = 0;
          mesh.scale.setScalar(1);
        }
        if (newHand && !isFlying(mesh)) {
          flyTo(mesh, deckPos(tb), target, (idx * view.players.length + slot) * 0.13, 0.5);
          tb.dealer.boost = 1;
        } else if (!isFlying(mesh)) mesh.position.copy(target);
      }
    });
    // 公共牌
    for (var k = 0; k < 5; k++) {
      var bm = getMesh('board' + k);
      var has = k < view.board.length;
      bm.visible = !!has;
      if (!has) continue;
      setCardFace(bm, view.board[k]);
      bm.rotation.y = 0;
      var bt = boardPos(tb, k);
      if (k >= rt.boardCount && !isFlying(bm)) {
        flyTo(bm, deckPos(tb), bt, (k - rt.boardCount) * 0.15, 0.5);
        tb.dealer.boost = 1;
      } else if (!isFlying(bm)) bm.position.copy(bt);
    }
    if (view.board.length > rt.boardCount) rt.boardCount = view.board.length;

    /* --- 底池筹码堆 (带边纹筹码, 堆叠高度随金额) --- */
    if (view.pot !== rt.potShown) {
      rt.potShown = view.pot;
      if (rt.chipGroup) { scene.remove(rt.chipGroup); rt.chipGroup = null; }
      if (view.pot > 0) {
        rt.chipGroup = new THREE.Group();
        var total = Math.min(24, Math.max(1, Math.round(view.pot / 50)));
        var stacks = Math.min(5, Math.ceil(total / 5));
        for (var s = 0; s < stacks; s++) {
          var h = Math.ceil(total / stacks) + (s < total % stacks ? 0 : -1);
          for (var j = 0; j < h && j < 8; j++) {
            var chip = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.026, 18), chipMats(CHIP_COLORS[(s + j) % CHIP_COLORS.length]));
            var pp = potPos(tb);
            chip.position.set(pp.x + (s - (stacks - 1) / 2) * 0.24 + ((j % 2) * 0.008), pp.y + 0.02 + j * 0.027, pp.z + (s % 2) * 0.1);
            rt.chipGroup.add(chip);
          }
        }
        scene.add(rt.chipGroup);
      }
    }
    if (rt.chipGroup) rt.chipGroup.visible = true;
  }

  /* ---------------- 技能特效 (由 app 按「我的过滤日志」驱动) ---------------- */
  function fxSwap(tableId, slotA, slotB) {
    var tb = tables[tableId]; if (!tb || slotA < 0 || slotB < 0) return;
    var a = holePos(tb, slotA, 0), b = holePos(tb, slotB, 0);
    var m1 = makeCardMesh(null); scene.add(m1); flyTo(m1, a, b, 0, 0.6, true);
    var m2 = makeCardMesh(null); scene.add(m2); flyTo(m2, b, a, 0, 0.6, true);
  }
  function fxRedraw(tableId, slot) {
    var tb = tables[tableId]; if (!tb || slot < 0) return;
    var hp = holePos(tb, slot, 0);
    var m1 = makeCardMesh(null); scene.add(m1); flyTo(m1, hp, deckPos(tb), 0, 0.45, true);
    var m2 = makeCardMesh(null); scene.add(m2); flyTo(m2, deckPos(tb), hp, 0.45, 0.45, true);
    tb.dealer.boost = 1;
  }
  function fxShuffle(tableId) {
    var tb = tables[tableId]; if (!tb) return;
    tb.rt.shakeT = 0.6;
  }
  function fxHighlight(tableId, kind, slot, idx) {
    var tb = tables[tableId]; if (!tb) return;
    var pos;
    if (kind === 'hole') pos = holePos(tb, slot, idx || 0);
    else if (kind === 'board') pos = boardPos(tb, idx || 0);
    else pos = deckPos(tb);
    var ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.42, 24),
      new THREE.MeshBasicMaterial({ color: 0xffe066, side: THREE.DoubleSide, transparent: true, opacity: 0.95 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(pos.x, 1.12, pos.z);
    scene.add(ring);
    tb.rt.highlights.push({ mesh: ring, ttl: 1.5 });
    if (kind === 'hole') {
      var key = 'hole' + slot + '_' + (idx || 0);
      var m = tb.rt.cardMeshes[key];
      if (m) tb.rt.pulses.push({ mesh: m, t: 0, base: m.scale.x });
    }
  }

  /* ---------------- 表情触发 (v1.7): 换脸 + 头顶气泡, EMOTE_MS 后自动恢复 ---------------- */
  function setFigEmote(fig, emoteId) {
    var ud = fig.userData;
    if (ud.emoteTimer) { clearTimeout(ud.emoteTimer); ud.emoteTimer = null; }
    if (!emoteId) {
      ud.emote = null;
      if (ud.faceCap) ud.faceCap.visible = false;
      if (ud.bubble) ud.bubble.visible = false;
      if (ud.headFeatures) ud.headFeatures.forEach(function (f) { f.visible = true; });
      return;
    }
    ud.emote = emoteId;
    if (ud.faceCap) {
      ud.faceCap.material.map = faceTexture(emoteId);
      ud.faceCap.material.needsUpdate = true;
      ud.faceCap.visible = true;
    }
    if (ud.bubble) {
      ud.bubble.material.map = bubbleTexture(emoteId);
      ud.bubble.material.needsUpdate = true;
      ud.bubble.visible = true;
    }
    if (ud.headFeatures) ud.headFeatures.forEach(function (f) { f.visible = false; });
    ud.emoteTimer = setTimeout(function () { setFigEmote(fig, null); }, EMOTE_MS);
  }
  function showEmote(tableId, slot, emoteId) {
    var tb = tables[tableId]; if (!tb) return false;
    var fig = null;
    (tb.rt.figs || []).forEach(function (f) { if (f.userData.slot === slot) fig = f; });
    if (!fig) return false; // 本地玩家第一人称无化身, 其表情只走 HUD 反馈 (app 层处理)
    setFigEmote(fig, emoteId);
    return true;
  }

  /* ---------------- 大厅 ---------------- */
  function init(canvas, tableCfgs, opts) {
    onTablePick = (opts && opts.onTablePick) || function () {};
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
    if (renderer.setPixelRatio) {
      pixRatio = Math.min((window.devicePixelRatio || 1), 1.75); // iPad 性能红线: 上限 1.75
      renderer.setPixelRatio(pixRatio);
    }
    if ('outputEncoding' in renderer && THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0e13);
    scene.fog = new THREE.Fog(0x0b0e13, 15, 40);
    camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    clock = new THREE.Clock();
    scene.add(new THREE.AmbientLight(0xfff2dd, 0.62));
    var dir = new THREE.DirectionalLight(0xffe6b0, 0.75); dir.position.set(6, 12, 4); scene.add(dir);
    // 大理石地面 (程序化纹理 + 低粗糙度高光, 假反射感来自暖光池与吊灯光晕, 不开真反射)
    var floor = new THREE.Mesh(new THREE.CircleGeometry(30, 44),
      new THREE.MeshStandardMaterial({ map: marbleTexture(), roughness: 0.32, metalness: 0.12 }));
    floor.rotation.x = -Math.PI / 2; scene.add(floor);
    floorMesh = floor;
    var ring = new THREE.Mesh(new THREE.RingGeometry(9, 9.35, 44),
      new THREE.MeshBasicMaterial({ color: 0xc9a227, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012; scene.add(ring);
    // 墙体 (圆柱内壁, 深色墙板纹理) + 顶部描金腰线 + 天花
    var wall = new THREE.Mesh(new THREE.CylinderGeometry(27, 27, 11, 40, 1, true),
      new THREE.MeshStandardMaterial({ map: wallTexture(), roughness: 0.9, side: THREE.BackSide }));
    wall.position.y = 5.5; scene.add(wall);
    var crown = new THREE.Mesh(new THREE.TorusGeometry(26.6, 0.07, 8, 56),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    crown.rotation.x = Math.PI / 2; crown.position.y = 6.9; scene.add(crown);
    var ceil = new THREE.Mesh(new THREE.CircleGeometry(27, 36),
      stdMat('ceil', { color: 0x0a0c10, roughness: 1 }));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = 7; scene.add(ceil);
    buildDecor();
    var tablePos = [new THREE.Vector3(-8.5, 0, -4), new THREE.Vector3(8.5, 0, -4), new THREE.Vector3(0, 0, 7.5)];
    tableCfgs.forEach(function (t, i) { buildTable(t, tablePos[i]); });
    tablePos.forEach(function (p) { chandLights.push(makeChandelier(p.x, p.z)); });
    // 飞行拖尾光晕池
    for (var gi = 0; gi < 8; gi++) {
      var gs = glowSprite(0xffd9a0, 0.85, 0);
      gs.visible = false; scene.add(gs); glowPool.push(gs);
    }
    avatar = makeFigure('gaojin');
    avatar.position.set(0, 0, 1);
    avatar.visible = false; // 第一人称: 本地永不渲染自己的化身, 也没有「我」名牌
    scene.add(avatar);
    window.addEventListener('keydown', function (e) { keys[e.key.toLowerCase()] = true; });
    window.addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });
    var ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
    function doPick(e) {
      var r = canvas.getBoundingClientRect();
      mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
      ray.setFromCamera(mouse, camera);
      var hits = ray.intersectObjects(scene.children, true);
      for (var i = 0; i < hits.length; i++) {
        var tid = hits[i].object.userData.tableId;
        if (tid) { walkTo(tid); onTablePick(tid); return; }
      }
      for (var j = 0; j < hits.length; j++) {
        if (hits[j].object === floorMesh) {
          var p = hits[j].point;
          avatar.userData.target = new THREE.Vector3(
            Math.max(-14, Math.min(14, p.x)), 0, Math.max(-10, Math.min(13, p.z)));
          return;
        }
      }
    }
    // 大厅第一人称环视: 拖动改朝向, 小位移抬手才算点击选桌/点地面
    var lookDrag = null;
    canvas.addEventListener('pointerdown', function (e) {
      if (mode !== 'lobby') return; // 对局中不响应大厅点选/环视
      lookDrag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!lookDrag || mode !== 'lobby') return;
      var dx = e.clientX - lookDrag.x, dy = e.clientY - lookDrag.y;
      if (Math.abs(e.clientX - lookDrag.sx) + Math.abs(e.clientY - lookDrag.sy) > 6) lookDrag.moved = true;
      if (lookDrag.moved) {
        yaw -= dx * 0.005;
        pitch = Math.max(-0.5, Math.min(0.55, pitch - dy * 0.005));
        lookDrag.x = e.clientX; lookDrag.y = e.clientY;
      }
    });
    canvas.addEventListener('pointerup', function (e) {
      if (!lookDrag) return;
      var wasDrag = lookDrag.moved;
      lookDrag = null;
      if (mode !== 'lobby' || wasDrag) return;
      doPick(e);
    });
    canvas.addEventListener('pointercancel', function () { lookDrag = null; });
    resize();
    window.addEventListener('resize', resize);
    animate();
  }
  function resize() {
    if (!renderer) return;
    var c = renderer.domElement, w = c.clientWidth || c.parentElement.clientWidth, h = c.clientHeight || 300;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  function walkTo(tableId) {
    var t = tables[tableId]; if (!t) return;
    avatar.userData.target = new THREE.Vector3(t.center.x, 0, t.center.z + t.R + 2.2);
  }
  function animate() {
    requestAnimationFrame(animate);
    var dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
    /* 自适应画质: 每 90 帧统计一次平均帧时, 持续 >21ms 则逐档降 pixelRatio (下限 1), 升档不自动恢复防抖动 */
    if (renderer.setPixelRatio && dt > 0) {
      frameAcc += dt; frameCnt++;
      if (frameCnt >= 90) {
        var avg = frameAcc / frameCnt;
        frameAcc = 0; frameCnt = 0;
        if (avg > 0.021 && pixRatio > 1.01) {
          pixRatio = Math.max(1, pixRatio - 0.25);
          renderer.setPixelRatio(pixRatio);
          resize();
        }
      }
    }
    if (mode === 'lobby') {
      var sp = 5 * dt;
      // 第一人称移动: 前后/平移都以当前朝向 yaw 为基准 (W/摇杆上推 = 向视线方向前进)
      var fwdIn = ((keys['w'] || keys['arrowup']) ? 1 : 0) - ((keys['s'] || keys['arrowdown']) ? 1 : 0) - joyVec.y;
      var strIn = ((keys['d'] || keys['arrowright']) ? 1 : 0) - ((keys['a'] || keys['arrowleft']) ? 1 : 0) + joyVec.x;
      if (fwdIn !== 0 || strIn !== 0) {
        var fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        var rx = Math.cos(yaw), rz = -Math.sin(yaw);
        var mx = fx * fwdIn + rx * strIn, mz = fz * fwdIn + rz * strIn;
        var ml = Math.sqrt(mx * mx + mz * mz);
        if (ml > 1) { mx /= ml; mz /= ml; }
        avatar.position.x += mx * sp;
        avatar.position.z += mz * sp;
        avatar.userData.target = null;
      }
      var tg = avatar.userData.target;
      if (tg) {
        // 自动寻路时朝向平滑转向行进方向
        var dxw = tg.x - avatar.position.x, dzw = tg.z - avatar.position.z;
        if (Math.sqrt(dxw * dxw + dzw * dzw) > 0.25) {
          var wantYaw = Math.atan2(-dxw, -dzw);
          var dyaw = wantYaw - yaw;
          while (dyaw > Math.PI) dyaw -= Math.PI * 2;
          while (dyaw < -Math.PI) dyaw += Math.PI * 2;
          yaw += dyaw * 0.08;
        }
        avatar.position.lerp(new THREE.Vector3(tg.x, 0, tg.z), 0.06);
        if (avatar.position.distanceTo(tg) < 0.2) avatar.userData.target = null;
      }
      avatar.position.x = Math.max(-14, Math.min(14, avatar.position.x));
      avatar.position.z = Math.max(-10, Math.min(13, avatar.position.z));
      // 第一人称镜头: 眼睛在化身逻辑位置上方 1.6, 按 yaw/pitch 环视
      var cp = Math.cos(pitch);
      camera.position.set(avatar.position.x, 1.6, avatar.position.z);
      camera.lookAt(
        avatar.position.x - Math.sin(yaw) * cp,
        1.6 + Math.sin(pitch),
        avatar.position.z - Math.cos(yaw) * cp);
    }
    // 吊灯聚焦: 对局桌的吊灯更亮, 其余调暗 (强度平滑过渡)
    for (var ci = 0; ci < chandLights.length; ci++) {
      var want = mode === 'table' ? (tableOrder[ci] === focusTable ? 1.15 : 0.32) : 0.85;
      chandLights[ci].intensity += (want - chandLights[ci].intensity) * 0.06;
    }
    Object.keys(tables).forEach(function (id, ti) {
      var tb = tables[id], d = tb.dealer, rt = tb.rt;
      d.boost = Math.max(0, d.boost - dt * 1.4);
      var swing = Math.sin(t * (2 + d.boost * 7)) * (0.18 + d.boost * 0.5);
      d.armR.rotation.x = -0.7 + swing;
      d.armL.rotation.x = -0.7 - swing * 0.7;
      d.group.rotation.y = Math.sin(t * 0.6 + ti * 2.1) * 0.05; // 荷官待机轻摆
      d.group.position.y = Math.sin(t * 1.4 + ti * 1.3) * 0.008; // 呼吸浮动
      // 牌堆抖动(洗牌特效)
      if (rt.shakeT > 0) {
        rt.shakeT -= dt;
        tb.deckMesh.position.x = 0.55 + (Math.random() - 0.5) * 0.06;
        tb.deckMesh.rotation.y = (Math.random() - 0.5) * 0.3;
        if (rt.shakeT <= 0) { tb.deckMesh.position.x = 0.55; tb.deckMesh.rotation.y = 0; }
      }
      // 高亮环消退
      for (var i = rt.highlights.length - 1; i >= 0; i--) {
        var h = rt.highlights[i];
        h.ttl -= dt;
        h.mesh.material.opacity = Math.max(0, Math.min(0.95, h.ttl));
        h.mesh.rotation.z += dt * 2;
        if (h.ttl <= 0) { scene.remove(h.mesh); rt.highlights.splice(i, 1); }
      }
      // 牌面脉冲(搓牌等)
      for (var j = rt.pulses.length - 1; j >= 0; j--) {
        var pu = rt.pulses[j];
        pu.t += dt / 0.7;
        if (pu.t >= 1) { pu.mesh.scale.setScalar(pu.base); rt.pulses.splice(j, 1); continue; }
        pu.mesh.scale.setScalar(pu.base * (1 + 0.35 * Math.sin(pu.t * Math.PI)));
      }
      // 对手化身: 呼吸浮动 + 行动者前倾
      if (rt.figs) {
        for (var fi = 0; fi < rt.figs.length; fi++) {
          var fig = rt.figs[fi], ud = fig.userData;
          if (!ud.basePos) continue;
          fig.position.y = Math.sin(t * 1.7 + ud.phase) * 0.02;
          var leanWant = (mode === 'table' && ud.slot === rt.actorSlot) ? 0.1 : 0;
          ud.curLean += (leanWant - ud.curLean) * Math.min(1, dt * 7);
          fig.position.x = ud.basePos.x + ud.leanDir.x * ud.curLean;
          fig.position.z = ud.basePos.z + ud.leanDir.z * ud.curLean;
          if (ud.torso) ud.torso.rotation.x = 0.05 + ud.curLean * 1.1;
        }
      }
    });
    // 飞行牌动画 (发牌/技能): 缓动 + 弧线 + 光晕拖尾
    for (var i2 = flyAnims.length - 1; i2 >= 0; i2--) {
      var a = flyAnims[i2];
      a.t += dt / (a.dur || 0.55);
      if (a.t < 0) { a.mesh.position.copy(a.from); continue; }
      var pr = Math.min(1, a.t);
      var e = a.ease === 'inout'
        ? (pr < 0.5 ? 2 * pr * pr : 1 - Math.pow(-2 * pr + 2, 2) / 2)
        : 1 - Math.pow(1 - pr, 3);
      a.mesh.position.lerpVectors(a.from, a.to, e);
      a.mesh.position.y = THREE.MathUtils.lerp(a.from.y, a.to.y, e) + Math.sin(pr * Math.PI) * 0.3;
      if (a.temp) a.mesh.rotation.y += dt * 6;
      if (a.glow) {
        a.glow.position.copy(a.mesh.position);
        a.glow.material.opacity = Math.sin(pr * Math.PI) * 0.45;
      }
      if (a.t >= 1) {
        if (a.glow) { a.glow.visible = false; a.glow.material.opacity = 0; }
        if (a.temp) scene.remove(a.mesh);
        flyAnims.splice(i2, 1);
      }
    }
    renderer.render(scene, camera);
  }
  function dealAnim(tableId) {
    var tb = tables[tableId]; if (!tb) return;
    tb.dealer.boost = 1;
    var seat = tb.seats[Math.floor(Math.random() * tb.seats.length)];
    var card = makeCardMesh(null);
    var from = deckPos(tb);
    var to = seat.clone(); to.y = 1.05;
    scene.add(card);
    flyTo(card, from, to, 0, 0.55, true);
  }
  function setJoystick(x, y) {
    joyVec.x = Math.max(-1, Math.min(1, x || 0));
    joyVec.y = Math.max(-1, Math.min(1, y || 0));
  }
  function setTableView(tableId, seatIdx) {
    var tb = tables[tableId]; if (!tb) return;
    mode = 'table'; focusTable = tableId; focusSeat = seatIdx || 0;
    tb.rt.mySlot = -1; // 让 syncTable 按视图里的实际座位重新对镜头
    joyVec.x = 0; joyVec.y = 0;
    applySeatCamera(tb, focusSeat);
  }
  function setLobbyView() {
    mode = 'lobby'; focusTable = null; fpEye = null; fpLook = null;
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id], rt = tb.rt;
      tb.title.visible = true;
      tb.chairs.forEach(function (ch) { ch.visible = true; });
      Object.keys(rt.cardMeshes).forEach(function (k) { rt.cardMeshes[k].visible = false; });
      if (rt.figGroup) rt.figGroup.visible = false;
      if (rt.chipGroup) rt.chipGroup.visible = false;
      rt.handIndex = -1; rt.boardCount = 0; rt.potShown = -1; rt.mySlot = -1; rt.figKey = ''; rt.actorSlot = -1;
    });
  }
  function ready() { return !!renderer; }
  function debugState() {
    var tb = focusTable ? tables[focusTable] : null;
    var emotes = {}; // v1.7: 当前桌各座位正在显示的表情 (slot -> emoteId), 供冒烟断言
    if (tb && tb.rt.figs) tb.rt.figs.forEach(function (f) { if (f.userData.emote) emotes[f.userData.slot] = f.userData.emote; });
    return {
      mode: mode, focusTable: focusTable,
      camera: camera ? { x: camera.position.x, y: camera.position.y, z: camera.position.z } : null,
      avatarVisible: avatar ? avatar.visible : null,
      mySlot: tb ? tb.rt.mySlot : -1,
      eye: fpEye ? { x: fpEye.x, y: fpEye.y, z: fpEye.z } : null,
      titleVisible: tb ? tb.title.visible : null,
      myChairVisible: tb && tb.rt.mySlot >= 0 ? tb.chairs[tb.rt.mySlot % tb.cfg.seats].visible : null,
      emotes: emotes,
      figRoles: tb && tb.rt.figs ? tb.rt.figs.map(function (f) { return f.userData.role; }) : [] // v1.8: 当前桌化身角色列表 (冒烟断言用)
    };
  }

  window.Casino3D = {
    init: init, dealAnim: dealAnim, setTableView: setTableView, setLobbyView: setLobbyView,
    walkTo: walkTo, setJoystick: setJoystick, resize: resize, ready: ready,
    syncTable: syncTable, fxSwap: fxSwap, fxRedraw: fxRedraw, fxShuffle: fxShuffle, fxHighlight: fxHighlight,
    debugState: debugState,
    EMOTES: EMOTES, EMOTE_MS: EMOTE_MS, showEmote: showEmote, drawFaceIcon: drawFaceIcon
  };
})();
