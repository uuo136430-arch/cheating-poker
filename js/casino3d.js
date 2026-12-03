/* 3D 赌场 (Three.js r128):
 * - 视角: 玩家本人全程第一人称 — 本地不渲染自己的化身与名牌;
 *   大厅里摇杆/WASD 按朝向移动、拖动屏幕(或鼠标)环视, 点牌桌自动走过去入座;
 *   入座后镜头即座位眼位, 看向荷官与桌面。对手与荷官仍是第三人称可见的 3D 形象。
 * - 大厅: 3 张牌桌 / 每桌一位美女荷官(几何体拼搭)。
 * - 对局: 入座后全程 3D 牌桌 — 荷官发牌飞行动画、对手化身(按角色配色)、
 *   公共牌/底牌 3D 牌面(自己的正面放大立起朝向镜头、他人背面、摊牌亮牌)、底池筹码堆、技能特效。
 *   认牌以 HUD 大牌为准, 3D 牌面是氛围表现。3D 层只消费 app 传入的「已按接收者过滤的视图」, 不自己推断隐藏信息。
 * 若 THREE 未加载或 WebGL 不可用, init 抛错由 app.js 降级到 2.5D 视图。
 */
(function () {
  'use strict';
  if (typeof THREE === 'undefined') { window.Casino3D = null; return; }

  var renderer, scene, camera, clock;
  var tables = {};      // id -> {group, dealer, center, seats, R, rt}
  var avatar, keys = {};
  var floorMesh = null;
  var joyVec = { x: 0, y: 0 };
  var mode = 'lobby';   // lobby | table
  var focusTable = null, focusSeat = 0;
  var yaw = 0, pitch = -0.04;   // 第一人称大厅朝向 (yaw=0 看向 -Z)
  var fpEye = null, fpLook = null; // 对局第一人称眼位/视点 (供冒烟断言)
  var flyAnims = [];    // {mesh, from, to, t, dur, temp}
  var onTablePick = null;
  var SKIN = 0xf2c49b;
  var ROLE_COLORS = { gaojin: 0xd4af37, axing: 0x8e44ad, xiaodao: 0x16a085 };
  var CHIP_COLORS = [0xd4af37, 0xc0272d, 0x2456a6, 0xe8e6df];

  /* ---------------- 通用小部件 ---------------- */
  function makeLabel(text, color, w, h) {
    var c = document.createElement('canvas'); c.width = 256; c.height = 64;
    var g = c.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, 256, 64);
    g.font = 'bold 30px sans-serif'; g.fillStyle = color || '#f5d76e';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 34);
    var tex = new THREE.CanvasTexture(c);
    var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sp.scale.set(w || 2.0, h || 0.5, 1);
    return sp;
  }

  var texCache = {};
  function cardTexture(card) {
    var key = card ? card.id : 'back';
    if (texCache[key]) return texCache[key];
    var c = document.createElement('canvas'); c.width = 256; c.height = 384;
    var g = c.getContext('2d');
    if (!card) {
      g.fillStyle = '#7a1f2b'; g.fillRect(0, 0, 256, 384);
      g.strokeStyle = '#e8b4ba'; g.lineWidth = 8; g.strokeRect(16, 16, 224, 352);
      g.fillStyle = '#e8b4ba'; g.font = 'bold 88px serif'; g.textAlign = 'center'; g.fillText('♠', 128, 224);
    } else {
      g.fillStyle = '#fdfdf8'; g.fillRect(0, 0, 256, 384);
      g.strokeStyle = '#bbb'; g.lineWidth = 6; g.strokeRect(6, 6, 244, 372);
      var red = card.suit === 'h' || card.suit === 'd';
      var suit = { s: '♠', h: '♥', d: '♦', c: '♣' }[card.suit];
      var rank = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[card.rank] || String(card.rank);
      g.fillStyle = red ? '#c0272d' : '#222222';
      g.font = 'bold 84px sans-serif'; g.textAlign = 'left'; g.fillText(rank, 20, 92);
      g.font = '72px sans-serif'; g.fillText(suit, 24, 172);
      g.font = '150px sans-serif'; g.textAlign = 'center'; g.fillText(suit, 128, 316);
    }
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }
  function makeCardMesh(card) {
    var grp = new THREE.Group();
    grp.rotation.order = 'YXZ'; // 先偏航再俯仰: 自己的底牌可立起朝向镜头
    var box = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.016, 0.5),
      new THREE.MeshStandardMaterial({ color: 0xf2f0e6, roughness: 0.5 }));
    grp.add(box);
    var face = new THREE.Mesh(new THREE.PlaneGeometry(0.345, 0.485),
      new THREE.MeshBasicMaterial({ map: cardTexture(card), side: THREE.FrontSide }));
    face.rotation.x = -Math.PI / 2; face.position.y = 0.01;
    grp.add(face);
    grp.userData.face = face;
    return grp;
  }
  function setCardFace(mesh, card) {
    mesh.userData.face.material.map = cardTexture(card);
    mesh.userData.face.material.needsUpdate = true;
  }

  function makeDealer(cfg) {
    var grp = new THREE.Group();
    var dress = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.34, 0.85, 12),
      new THREE.MeshStandardMaterial({ color: cfg.dress, roughness: 0.6 }));
    dress.position.y = 0.43; grp.add(dress);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12),
      new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.7 }));
    head.position.y = 1.06; grp.add(head);
    var hairMat = new THREE.MeshStandardMaterial({ color: cfg.hair, roughness: 0.9 });
    if (cfg.hairStyle === 0) {
      var back = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.62, 0.1), hairMat);
      back.position.set(0, 0.88, -0.13); grp.add(back);
      var top = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 12), hairMat);
      top.position.set(0, 1.12, -0.02); top.scale.set(1, 0.8, 1); grp.add(top);
    } else if (cfg.hairStyle === 1) {
      var bun = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), hairMat);
      bun.position.set(0, 1.26, -0.05); grp.add(bun);
      var cap = new THREE.Mesh(new THREE.SphereGeometry(0.175, 16, 12), hairMat);
      cap.position.set(0, 1.1, -0.02); cap.scale.set(1, 0.75, 1); grp.add(cap);
    } else {
      var short = new THREE.Mesh(new THREE.SphereGeometry(0.185, 16, 12), hairMat);
      short.position.set(0, 1.11, -0.015); short.scale.set(1, 0.85, 1); grp.add(short);
    }
    function arm(side) {
      var pivot = new THREE.Group();
      pivot.position.set(0.22 * side, 0.82, 0);
      var a = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.55, 8),
        new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.7 }));
      a.position.y = -0.26; pivot.add(a);
      pivot.rotation.x = -0.7; pivot.rotation.z = 0.25 * side;
      grp.add(pivot);
      return pivot;
    }
    var label = makeLabel('荷官 ' + cfg.name, null, 1.7, 0.43);
    label.position.y = 1.95; grp.add(label); // 抬高并缩小, 与对面玩家名牌错开不重叠
    return { group: grp, armL: arm(-1), armR: arm(1), boost: 0 };
  }

  function makeFigure(color) {
    var grp = new THREE.Group();
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.7, 10),
      new THREE.MeshStandardMaterial({ color: color, roughness: 0.7 }));
    body.position.y = 0.35; grp.add(body);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10),
      new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.7 }));
    head.position.y = 0.88; grp.add(head);
    return grp;
  }

  /* ---------------- 牌桌搭建 ---------------- */
  function seatAngle(n, i) { return (i / n) * Math.PI * 2 + Math.PI / 2; }

  function buildTable(t, pos) {
    var grp = new THREE.Group(); grp.position.copy(pos);
    var R = t.seats >= 6 ? 2.6 : (t.seats === 3 ? 1.9 : 1.6);
    var felt = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.18, 28),
      new THREE.MeshStandardMaterial({ color: 0x2e7d4f, roughness: 0.9 }));
    felt.position.y = 0.95; grp.add(felt);
    var rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.12, 10, 28),
      new THREE.MeshStandardMaterial({ color: 0x5d4028, roughness: 0.8 }));
    rim.rotation.x = Math.PI / 2; rim.position.y = 1.02; grp.add(rim);
    var base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.45, 0.9, 10),
      new THREE.MeshStandardMaterial({ color: 0x333333 }));
    base.position.y = 0.45; grp.add(base);
    var seats = [], chairs = [];
    for (var i = 0; i < t.seats; i++) {
      var ang = seatAngle(t.seats, i);
      var sx = Math.cos(ang) * (R + 0.75), sz = Math.sin(ang) * (R + 0.75);
      var chair = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.7, 0.55),
        new THREE.MeshStandardMaterial({ color: 0x7a2436, roughness: 0.8 }));
      chair.position.set(sx, 0.35, sz); grp.add(chair);
      chairs.push(chair);
      seats.push(new THREE.Vector3(pos.x + sx, 0, pos.z + sz));
    }
    var dealer = makeDealer(t.dealer);
    dealer.group.position.set(0, 0, -(R + 0.55));
    grp.add(dealer.group);
    // 牌堆(荷官手边)
    var deckMesh = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.09, 0.52),
      new THREE.MeshStandardMaterial({ color: 0x7a1f2b, roughness: 0.6 }));
    deckMesh.position.set(0.55, 1.09, -(R - 0.55));
    grp.add(deckMesh);
    var title = makeLabel(t.name + ' · 盲注 ' + t.sb + '/' + t.bb, '#ffffff', 2.6, 0.65);
    title.position.set(0, 2.75, 0); grp.add(title);
    grp.traverse(function (o) { o.userData.tableId = t.id; });
    scene.add(grp);
    tables[t.id] = {
      group: grp, dealer: dealer, center: pos.clone(), seats: seats, chairs: chairs, title: title, R: R,
      deckMesh: deckMesh, cfg: t,
      rt: {
        figGroup: null, figKey: '', cardMeshes: {}, chipGroup: null,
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
  function flyTo(mesh, from, to, delay, dur, temp) {
    mesh.position.copy(from);
    mesh.visible = true;
    flyAnims.push({ mesh: mesh, from: from.clone(), to: to.clone(), t: -(delay || 0), dur: dur || 0.5, temp: !!temp });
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

    /* --- 对手/自己化身 --- */
    var figKey = view.players.map(function (p) { return p.id + p.role + (p.folded ? 'F' : ''); }).join('|');
    if (figKey !== rt.figKey) {
      rt.figKey = figKey;
      if (rt.figGroup) { scene.remove(rt.figGroup); }
      rt.figGroup = new THREE.Group();
      view.players.forEach(function (p, slot) {
        if (p.id === myId) return; // 自己用主化身(镜头后方), 不在桌上再放一个
        var fig = makeFigure(ROLE_COLORS[p.role] || 0x888888);
        var sp = tb.seats[slot % n];
        fig.position.copy(sp);
        fig.lookAt(tb.center.x, 0, tb.center.z);
        if (p.folded) fig.traverse(function (o) {
          if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.4; }
        });
        var lb = makeLabel(p.name + ' · ' + p.roleName, '#ffffff', 1.9, 0.48);
        lb.position.y = 1.3; fig.add(lb);
        rt.figGroup.add(fig);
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
      var ai = view.players.findIndex(function (p) { return p.id === view.actorId; });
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

    /* --- 底池筹码堆 --- */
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
            var chip = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.026, 16),
              new THREE.MeshStandardMaterial({ color: CHIP_COLORS[(s + j) % CHIP_COLORS.length], roughness: 0.4 }));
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

  /* ---------------- 大厅 ---------------- */
  function init(canvas, tableCfgs, opts) {
    onTablePick = (opts && opts.onTablePick) || function () {};
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x141a20);
    scene.fog = new THREE.Fog(0x141a20, 18, 42);
    camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    clock = new THREE.Clock();
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    var dir = new THREE.DirectionalLight(0xffe6b0, 0.8); dir.position.set(6, 12, 4); scene.add(dir);
    var floor = new THREE.Mesh(new THREE.CircleGeometry(30, 40),
      new THREE.MeshStandardMaterial({ color: 0x5e1f28, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2; scene.add(floor);
    floorMesh = floor;
    var ring = new THREE.Mesh(new THREE.RingGeometry(9, 9.4, 40),
      new THREE.MeshBasicMaterial({ color: 0xc9a227, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.01; scene.add(ring);
    [[-8, -4], [8, -4], [0, 7]].forEach(function (p) {
      var pl = new THREE.PointLight(0xffd9a0, 0.7, 16); pl.position.set(p[0], 4.5, p[1]); scene.add(pl);
      var lamp = new THREE.Mesh(new THREE.ConeGeometry(0.5, 0.5, 12),
        new THREE.MeshStandardMaterial({ color: 0xc9a227, emissive: 0x664d00 }));
      lamp.position.set(p[0], 4.4, p[1]); scene.add(lamp);
    });
    buildTable(tableCfgs[0], new THREE.Vector3(-8.5, 0, -4));
    buildTable(tableCfgs[1], new THREE.Vector3(8.5, 0, -4));
    buildTable(tableCfgs[2], new THREE.Vector3(0, 0, 7.5));
    avatar = makeFigure(0x2b6cb0);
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
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id], d = tb.dealer, rt = tb.rt;
      d.boost = Math.max(0, d.boost - dt * 1.4);
      var swing = Math.sin(t * (2 + d.boost * 7)) * (0.18 + d.boost * 0.5);
      d.armR.rotation.x = -0.7 + swing;
      d.armL.rotation.x = -0.7 - swing * 0.7;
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
    });
    // 飞行牌动画 (发牌/技能)
    for (var i = flyAnims.length - 1; i >= 0; i--) {
      var a = flyAnims[i];
      a.t += dt / (a.dur || 0.55);
      if (a.t < 0) { a.mesh.position.copy(a.from); continue; }
      var pr = Math.min(1, a.t);
      a.mesh.position.lerpVectors(a.from, a.to, pr);
      a.mesh.position.y = THREE.MathUtils.lerp(a.from.y, a.to.y, pr) + Math.sin(pr * Math.PI) * 0.3;
      if (a.temp) a.mesh.rotation.y += dt * 6;
      if (a.t >= 1) {
        if (a.temp) scene.remove(a.mesh);
        flyAnims.splice(i, 1);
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
      rt.handIndex = -1; rt.boardCount = 0; rt.potShown = -1; rt.mySlot = -1; rt.figKey = '';
    });
  }
  function ready() { return !!renderer; }
  function debugState() {
    var tb = focusTable ? tables[focusTable] : null;
    return {
      mode: mode, focusTable: focusTable,
      camera: camera ? { x: camera.position.x, y: camera.position.y, z: camera.position.z } : null,
      avatarVisible: avatar ? avatar.visible : null,
      mySlot: tb ? tb.rt.mySlot : -1,
      eye: fpEye ? { x: fpEye.x, y: fpEye.y, z: fpEye.z } : null,
      titleVisible: tb ? tb.title.visible : null,
      myChairVisible: tb && tb.rt.mySlot >= 0 ? tb.chairs[tb.rt.mySlot % tb.cfg.seats].visible : null
    };
  }

  window.Casino3D = {
    init: init, dealAnim: dealAnim, setTableView: setTableView, setLobbyView: setLobbyView,
    walkTo: walkTo, setJoystick: setJoystick, resize: resize, ready: ready,
    syncTable: syncTable, fxSwap: fxSwap, fxRedraw: fxRedraw, fxShuffle: fxShuffle, fxHighlight: fxHighlight,
    debugState: debugState
  };
})();

