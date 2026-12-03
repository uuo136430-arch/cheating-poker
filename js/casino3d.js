/* 3D 赌场大厅 (Three.js r128): 大厅/牌桌/美女荷官(几何体拼搭)/发牌动画/玩家化身
 * 若 THREE 未加载或 WebGL 不可用, 抛出异常由 app.js 降级到 2.5D 视图。
 */
(function () {
  'use strict';
  if (typeof THREE === 'undefined') { window.Casino3D = null; return; }

  var renderer, scene, camera, clock;
  var tables = {};      // id -> {group, dealer:{...}, center:Vector3, seats:[Vector3]}
  var avatar, keys = {};
  var floorMesh = null;
  var joyVec = { x: 0, y: 0 };  // 虚拟摇杆输入 (-1..1), 由 app.js 触控层写入
  var mode = 'lobby';   // lobby | table
  var focusTable = null, focusSeat = 0;
  var dealAnims = [];
  var onTablePick = null;
  var SKIN = 0xf2c49b;

  function makeLabel(text, color) {
    var c = document.createElement('canvas'); c.width = 256; c.height = 64;
    var g = c.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, 256, 64);
    g.font = 'bold 30px sans-serif'; g.fillStyle = color || '#f5d76e';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 34);
    var tex = new THREE.CanvasTexture(c);
    var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sp.scale.set(2.4, 0.6, 1);
    return sp;
  }

  function makeDealer(cfg) {
    var grp = new THREE.Group();
    var dress = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.34, 0.85, 12),
      new THREE.MeshStandardMaterial({ color: cfg.dress, roughness: 0.6 }));
    dress.position.y = 0.43; grp.add(dress);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12),
      new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.7 }));
    head.position.y = 1.06; grp.add(head);
    // 发型: 0 长发 / 1 盘发 / 2 短发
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
    // 手臂(肩部枢轴, 可摆动做发牌动作)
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
    var label = makeLabel('荷官 ' + cfg.name);
    label.position.y = 1.55; grp.add(label);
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
    // 座位
    var seats = [];
    for (var i = 0; i < t.seats; i++) {
      var ang = (i / t.seats) * Math.PI * 2 + Math.PI / 2;
      var sx = Math.cos(ang) * (R + 0.75), sz = Math.sin(ang) * (R + 0.75);
      var chair = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.7, 0.55),
        new THREE.MeshStandardMaterial({ color: 0x7a2436, roughness: 0.8 }));
      chair.position.set(sx, 0.35, sz); grp.add(chair);
      seats.push(new THREE.Vector3(pos.x + sx, 0, pos.z + sz));
    }
    // 荷官站在桌子北侧
    var dealer = makeDealer(t.dealer);
    dealer.group.position.set(0, 0, -(R + 0.55));
    grp.add(dealer.group);
    var title = makeLabel(t.name + ' · 盲注 ' + t.sb + '/' + t.bb, '#ffffff');
    title.position.set(0, 2.6, 0); title.scale.set(3.4, 0.85, 1); grp.add(title);
    grp.traverse(function (o) { o.userData.tableId = t.id; });
    scene.add(grp);
    tables[t.id] = { group: grp, dealer: dealer, center: pos.clone(), seats: seats, R: R };
  }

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
    // 吊灯点光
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
    var avLabel = makeLabel('我', '#9fd4ff'); avLabel.position.y = 1.35; avatar.add(avLabel);
    scene.add(avatar);
    // 输入
    window.addEventListener('keydown', function (e) { keys[e.key.toLowerCase()] = true; });
    window.addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });
    var ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
    canvas.addEventListener('pointerdown', function (e) {
      var r = canvas.getBoundingClientRect();
      mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
      ray.setFromCamera(mouse, camera);
      var hits = ray.intersectObjects(scene.children, true);
      for (var i = 0; i < hits.length; i++) {
        var tid = hits[i].object.userData.tableId;
        if (tid) { walkTo(tid); onTablePick(tid); return; }
      }
      // 点地面: 化身走过去(触屏点触移动)
      for (var j = 0; j < hits.length; j++) {
        if (hits[j].object === floorMesh) {
          var p = hits[j].point;
          avatar.userData.target = new THREE.Vector3(
            Math.max(-14, Math.min(14, p.x)), 0, Math.max(-10, Math.min(13, p.z)));
          return;
        }
      }
    });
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
    // 化身移动 (大厅模式)
    if (mode === 'lobby') {
      var sp = 5 * dt;
      if (keys['w'] || keys['arrowup']) avatar.position.z -= sp;
      if (keys['s'] || keys['arrowdown']) avatar.position.z += sp;
      if (keys['a'] || keys['arrowleft']) avatar.position.x -= sp;
      if (keys['d'] || keys['arrowright']) avatar.position.x += sp;
      // 虚拟摇杆(触屏): 推杆期间持续移动,并取消点触目标
      if (joyVec.x !== 0 || joyVec.y !== 0) {
        avatar.position.x += joyVec.x * sp;
        avatar.position.z += joyVec.y * sp;
        avatar.userData.target = null;
      }
      var tg = avatar.userData.target;
      if (tg) {
        avatar.position.lerp(new THREE.Vector3(tg.x, 0, tg.z), 0.06);
        if (avatar.position.distanceTo(tg) < 0.2) avatar.userData.target = null;
      }
      avatar.position.x = Math.max(-14, Math.min(14, avatar.position.x));
      avatar.position.z = Math.max(-10, Math.min(13, avatar.position.z));
      var camT = new THREE.Vector3(avatar.position.x, 8.5, avatar.position.z + 10.5);
      camera.position.lerp(camT, 0.08);
      camera.lookAt(avatar.position.x, 0.8, avatar.position.z);
    }
    // 荷官手臂动画 (发牌动作近似)
    Object.keys(tables).forEach(function (id) {
      var d = tables[id].dealer;
      d.boost = Math.max(0, d.boost - dt * 1.4);
      var swing = Math.sin(t * (2 + d.boost * 7)) * (0.18 + d.boost * 0.5);
      d.armR.rotation.x = -0.7 + swing;
      d.armL.rotation.x = -0.7 - swing * 0.7;
    });
    // 发牌动画: 牌从荷官飞向座位
    for (var i = dealAnims.length - 1; i >= 0; i--) {
      var a = dealAnims[i];
      a.t += dt / 0.55;
      if (a.t >= 1) { scene.remove(a.mesh); dealAnims.splice(i, 1); continue; }
      a.mesh.position.lerpVectors(a.from, a.to, a.t);
      a.mesh.position.y = 1.15 + Math.sin(a.t * Math.PI) * 0.25;
      a.mesh.rotation.y = a.t * 4;
    }
    renderer.render(scene, camera);
  }
  function dealAnim(tableId) {
    var tb = tables[tableId]; if (!tb) return;
    tb.dealer.boost = 1;
    var seat = tb.seats[Math.floor(Math.random() * tb.seats.length)];
    var card = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.42),
      new THREE.MeshBasicMaterial({ color: 0xfdfdf8, side: THREE.DoubleSide }));
    var from = new THREE.Vector3(tb.center.x, 1.15, tb.center.z - tb.R - 0.4);
    var to = seat.clone(); to.y = 1.05;
    card.position.copy(from);
    scene.add(card);
    dealAnims.push({ mesh: card, from: from, to: to, t: 0 });
  }
  function setJoystick(x, y) {
    joyVec.x = Math.max(-1, Math.min(1, x || 0));
    joyVec.y = Math.max(-1, Math.min(1, y || 0));
  }
  function setTableView(tableId, seatIdx) {
    var tb = tables[tableId]; if (!tb) return;
    mode = 'table'; focusTable = tableId; focusSeat = seatIdx || 0;
    joyVec.x = 0; joyVec.y = 0;
    var seat = tb.seats[focusSeat % tb.seats.length];
    camera.position.set(seat.x, 2.1, seat.z + (seat.z >= tb.center.z ? 1.4 : -1.4));
    camera.lookAt(tb.center.x, 0.9, tb.center.z - 0.5);
    avatar.position.copy(seat);
  }
  function setLobbyView() { mode = 'lobby'; focusTable = null; }

  window.Casino3D = { init: init, dealAnim: dealAnim, setTableView: setTableView, setLobbyView: setLobbyView, walkTo: walkTo, setJoystick: setJoystick };
})();
