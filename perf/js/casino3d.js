/* 3D 赌场 (Three.js r128) — v1.13 视觉重制 (在 v1.5 架构上):
 * - 美术基调: 暖色电影感 — 深红+暗金+墨绿台呢, 戏剧暖光 (暖色主光+橙红轮廓光+暖雾);
 *   场景叙事化: 楼梯与金栏杆、红绳隔离带后成排礼服围观者 (轻微呼吸/转头)、棕榈、后墙拱形扇窗 (暖光)。
 * - 视角: 玩家本人全程第一人称 — 本地不渲染自己的化身与名牌 (唯一例外: 前景只露一只托牌的手);
 *   入座镜头拉近到桌边, 对面上半身更大更近; 前景手托着扇形展开的本人底牌 (氛围层, 认牌仍以 HUD 为准),
 *   弃牌/手结束自动收起, 举/放有平滑过渡。
 * - 人物: 9 角色发型/剪影进一步拉开 (尖刺头/谢顶+胡须/板寸/长发/银发背头/贴头皮短发等), 肩线与衣领点缀加强;
 *   v1.7 表情换脸机制不变。
 * - 牌桌: 墨绿台呢加白色分区线, 桌边回纹 (希腊钥匙纹) 木纹带, 底池/注额筹码改为整齐高塔码放。
 * - 技能特效: 发动时发动者手部/牌面有按技能类别着色的能量流光环 (fxAura); 特效仍只由 app 传入的
 *   「已按接收者过滤的视图/日志」驱动 (v1.3 信息纪律不变), 3D 层不自己推断隐藏信息。
 * - 性能: 程序化几何+Canvas 贴图, 无外部模型; 假阴影不开 shadowMap; 画质阶梯自适应 (先砍辉光/阴影,
 *   像素比最后才动且硬底 1.5, Retina 起步即原生 DPR 2.0, 带热身豁免与回升迟滞); 大面积纹理开各向异性过滤防斜视角发糊。
 * - 模型 v3 批次 (虚荣级工艺升级): ACES 电影级色调映射 + 程序环境图 (PMREM) 给金饰/西装/筹码
 *   真实反射感; 主光源单盏柔和阴影; 辉光后期 (官方 UnrealBloomPass 本地化, 只对高亮区生效);
 *   画质三档 (高/中/低) 按设备能力初判 + 帧率实测自动降档, 分别控制像素比/阴影/辉光;
 *   完整牌面 (点数布局 + JQK 风格化人头 + 圆角), 翻牌动画, 荷官发牌手势, 玩家身体语言
 *   (弃牌后仰/赢池庆祝/输池低头), 待机眨眼与呼吸, 前景手分指+指甲+戒指。
 * 若 THREE 未加载或 WebGL 不可用, init 抛错由 app.js 降级到 2.5D 视图。
 */
(function () {
  'use strict';
  if (typeof THREE === 'undefined') { window.Casino3D = null; return; }

  var renderer, scene, camera, clock;
  var onTablePick = function () {}; // init 时由 app 注入; 必须显式声明: 'use strict' 下给未声明变量赋值会抛 ReferenceError, 曾导致真实浏览器 init 必挂而 Node 桩环境不报错
  var tables = {};      // id -> {group, dealer, center, seats, R, rt}
  var tableOrder = [];  // 与 chandLights 对齐的桌 id 顺序
  /* 线三第四轮: 远桌 LOD —— 实测 (视锥逐网格求交): 入座机位里对面两张桌连同其吊灯 100% 入镜,
   * 单桌静态件 (桌沿环带/筹码塔/椅/立牌等) 约 4.6-5.1k tris、单盏吊灯 3,632 tris, 是入座 98k 的
   * 可回收大头。高段数件在构建时登记 hi/lo 几何对, animate 里按相机水平距离带滞回切换:
   * >10.5m 切 lo、<8.5m 切回 hi (滞回防边界横跳); 入座时对面桌距 14-17m 恒 lo、本桌约 2.8m 恒 hi,
   * 走近一张桌在 8.5m 外就已切回 hi, 切换只发生在走动中, lo 件在该距离下轮廓差 < 数厘米 (目检无差)。
   * 线三第五轮: lo 阈值 10.5m -> 9.5m (出生点距 t2/t3 约 9.9m, 原在滞回带内保 hi;
   * A/B 对照 env-r5-lobby-hi-vs-lo95: 出生点两桌 lo 态与 hi 态整图及 3 倍桌沿裁图均无可辨差异,
   * 大厅读数 41,766 -> 37,410 (-4,356), 故收紧阈值; 回 hi 阈值仍 8.5m, 滞回带 8.5-9.5m)。 */
  var lodRegistry = []; // {x, z, hi, parts:[{m, hi, lo}]}
  var lodClock = 0;
  function lodPart(parts, mesh, loGeo) { parts.push({ m: mesh, hi: mesh.geometry, lo: loGeo }); }
  function lodRegister(x, z, parts) { if (parts.length) lodRegistry.push({ x: x, z: z, hi: true, parts: parts }); }
  function updateLOD() {
    if (!camera || !camera.position) return;
    for (var i = 0; i < lodRegistry.length; i++) {
      var e = lodRegistry[i];
      var dx = camera.position.x - e.x, dz = camera.position.z - e.z;
      var d2 = dx * dx + dz * dz, j;
      if (e.hi && d2 > 90.25) { // 9.5^2 (线三第五轮: 10.5 -> 9.5, 出生点 9.9m 变 lo, A/B 目检无差)
        e.hi = false;
        for (j = 0; j < e.parts.length; j++) e.parts[j].m.geometry = e.parts[j].lo;
      } else if (!e.hi && d2 < 72.25) { // 8.5^2
        e.hi = true;
        for (j = 0; j < e.parts.length; j++) e.parts[j].m.geometry = e.parts[j].hi;
      }
    }
  }
  var avatar, keys = {};
  var floorMesh = null;
  var joyVec = { x: 0, y: 0 };
  var mode = 'lobby';   // lobby | table
  var focusTable = null, focusSeat = 0;
  var yaw = 0, pitch = -0.04;   // 第一人称大厅朝向 (yaw=0 看向 -Z)
  var fpEye = null, fpLook = null; // 对局第一人称眼位/视点 (供冒烟断言)
  var flyAnims = [];    // {mesh, from, to, t, dur, temp, ease, glow}
  var glowPool = [];    // 飞行拖尾光晕精灵池 (复用, 不每帧新建)
  var crowdFigs = [];   // v1.13: 红绳后的围观者 (氛围, 待机微动)
  var auras = [];       // v1.13: 技能能量流光 {group, ttl, max, rings, sprites, spin}
  var colliders = [];   // 大厅碰撞圆 {x, z, r}: 牌桌 (含椅子/荷官位) 与棕榈, 阻止第一人称穿桌
  var modelTemplates = {}; // Blender GLB 模板: key (角色 id / dealer_<发型>) -> THREE.Object3D
  var modelsState = 'idle'; // idle | loading | ready | failed (失败自动回退程序化人物)
  var origDealerTpl = null; // 【dealer1 实验补丁】原工程荷官 (一号桌 t6 专用): {scene, clip} — 单实例不克隆 (蒙皮安全)
  var origDealerState = 'idle'; // idle | loading | ready | failed
  var fpHand = null;    // v1.13: 第一人称前景手 (挂在 camera 上, 只露手不露化身)
  var fpHandState = { lift: 0, target: 0, fanCards: [] }; // lift 0=收起 1=举牌, fanCards 为扇面两张牌的 mesh
  var chandLights = []; // 每桌吊灯点光源
  var pixRatio = 2, frameAcc = 0, frameCnt = 0, goodWindows = 0, lastStepChange = -99; // 自适应画质统计
  /* 画质阶梯 (v3.4, 取代 v3 的 high/mid/low 整档切换) —— v1.18 在 iPad 实测「糊」的根因修复:
   * 旧整档机制有三个叠加缺陷: (a) 起始档按 CPU 核数判, iPad 常见的 4 核上报被判中档, 像素比上限开局就只有 1.35;
   * (b) 帧时统计没有热身豁免, 首屏加载 11MB 模型的解析/贴图上传长帧直接毒化窗口均值, 没开始玩先自降;
   * (c) 阈值 21ms 过敏 + 整档捆绑砍 (像素比跟辉光/阴影一起降) + 只降不升永久生效——最终常驻低档 1.0,
   * 在 Retina 屏上等于半分辨率采样, 就是肉眼可见的糊。
   * 新阶梯按「先砍便宜的」排序: 关辉光 → 阴影减半 → 关阴影 → 像素比 1.75 → 像素比 1.5 (硬底, 绝不再降)。
   * 前四级像素比始终 = 设备原生 DPR (Retina 2.0); 采样/热身/回升规则见 animate 内注释。 */
  var dirLight = null, composer = null, bloomPass = null;
  /* PERF (C07-R1): 原阶梯保留为 A/B/D/E 的基线表 (与 pilot 同义)。 */
  var QSTEPS_ORIG = [
    { pixCap: 2.0, shadow: 1024, bloom: true },   // 0 全开 (Retina 起步档)
    { pixCap: 2.0, shadow: 1024, bloom: false },  // 1 先关辉光: 后期是整屏成本, 与清晰度无关, 最该先砍
    { pixCap: 2.0, shadow: 512, bloom: false },    // 2 阴影图减半
    { pixCap: 2.0, shadow: 0, bloom: false },      // 3 关阴影
    { pixCap: 1.75, shadow: 0, bloom: false },     // 4 像素比第一次让步
    { pixCap: 1.5, shadow: 0, bloom: false }       // 5 像素比硬底 1.5, 阶梯到此为止
  ];
  /* PERF (C07-R1 五): 新阶梯 (C/F 用)。全表 (非环境模式): 阴影档保留;
   * 环境模式表 QSTEPS_NEW_ENV: 跳过阴影两级——环境模式无投阴影光源 (旧主方向光
   * 接管时隐藏, 新灯全不投阴影), 降阴影是空降级, 从「关辉光」直接到「降像素比」。
   * 硬底像素比 1.0。全部阈值均为「待真机校准的初值」, 不是最终参数。 */
  var QSTEPS_NEW_FULL = [
    { pixCap: 2.0, shadow: 1024, bloom: true },   // 0 全开
    { pixCap: 2.0, shadow: 1024, bloom: false },  // 1 关辉光
    { pixCap: 2.0, shadow: 512, bloom: false },   // 2 阴影图减半 (仅非环境模式)
    { pixCap: 2.0, shadow: 0, bloom: false },     // 3 关阴影 (仅非环境模式)
    { pixCap: 1.75, shadow: 0, bloom: false },    // 4 像素比 1.75
    { pixCap: 1.5, shadow: 0, bloom: false },     // 5 像素比 1.5
    { pixCap: 1.25, shadow: 0, bloom: false },    // 6 像素比 1.25
    { pixCap: 1.0, shadow: 0, bloom: false }      // 7 像素比硬底 1.0
  ];
  var QSTEPS_NEW_ENV = [
    { pixCap: 2.0, shadow: 1024, bloom: true },   // 0 全开
    { pixCap: 2.0, shadow: 1024, bloom: false },  // 1 关辉光
    { pixCap: 1.75, shadow: 0, bloom: false },    // 2 像素比 1.75 (跳过阴影档)
    { pixCap: 1.5, shadow: 0, bloom: false },     // 3 像素比 1.5
    { pixCap: 1.25, shadow: 0, bloom: false },    // 4 像素比 1.25
    { pixCap: 1.0, shadow: 0, bloom: false }      // 5 像素比硬底 1.0
  ];
  var QSTEPS = QSTEPS_ORIG; // PERF: 当前生效表 (A/B/D/E=ORIG; C/F=NEW, 环境模式再切 NEW_ENV)
  var Q = { step: 0, tier: 'high', bloom: false };
  /* ============ PERF (C07-R1 性能测试包 v1.24-perf) ============
   * 测试基础设施, 与正式玩法逻辑无关。改动范围: 本文件内 PERF 标记段 +
   * init/animate/render 收尾处的挂钩; 不改 engine.js/app.js 及任何共享文件。
   * 实验配置由 URL 参数 + 面板切换: ?exp=A|B|C|D|E|F & ?dpr= & ?fps=1 & ?cs=
   * (?cs=: composer samples 覆盖 0/2/4, 仅供第 4 节 AA 验证; 默认按实验取值)。
   * A=基线 (与 pilot 逐项一致的渲染行为); B=AA 方案 (composer samples 4->2);
   * C=新阶梯; D=仅 DPR (?dpr= 或面板选); E=仅关辉光; F=B+C+D(1.5)+E 组合。
   * 不含灯光合并。阶梯阈值全部标注「待真机校准的初值」, 不得宣称为最终参数。
   * ============================================================ */
  function perfQueryParam(name) {
    try {
      var m = (window.location.search || '').match(new RegExp('[?&]' + name + '=([^&]*)'));
      return m ? decodeURIComponent(m[1]) : null;
    } catch (e) { return null; }
  }
  var PERF_EXP_DEFS = {
    A: { label: 'A 基线', ladder: 'orig', samples: 4, bloomOff: false, dpr: null },
    B: { label: 'B AA修复', ladder: 'orig', samples: 2, bloomOff: false, dpr: null },
    C: { label: 'C 新阶梯', ladder: 'new', samples: 4, bloomOff: false, dpr: null },
    D: { label: 'D 仅DPR', ladder: 'orig', samples: 4, bloomOff: false, dpr: null },
    E: { label: 'E 关辉光', ladder: 'orig', samples: 4, bloomOff: true, dpr: null },
    F: { label: 'F 组合', ladder: 'new', samples: 2, bloomOff: true, dpr: 1.5 }
  };
  var PERF = (function () {
    var expRaw = (perfQueryParam('exp') || 'A').toUpperCase();
    if (!PERF_EXP_DEFS[expRaw]) expRaw = 'A';
    var dprRaw = perfQueryParam('dpr'), dprV = null;
    if (dprRaw !== null) { var f = parseFloat(dprRaw); if (!isNaN(f) && f >= 0.5 && f <= 3) dprV = Math.round(f * 100) / 100; }
    var csRaw = perfQueryParam('cs'), csV = null;
    if (csRaw === '0' || csRaw === '2' || csRaw === '4') csV = parseInt(csRaw, 10);
    return {
      enabled: perfQueryParam('fps') === '1', // ?fps=1 启用监测面板, 默认关闭
      fixed: perfQueryParam('fixed') === '1', // PERF-R1b: ?fixed=1 固定配置模式 (阶梯完全停用, 参数锁定; B/D/E 单变量用)
      exp: expRaw, expFromUrl: expRaw,
      dprFromUrl: dprV, dprManual: dprV, dprOverride: null,
      csOverride: csV, composerSamples: 4,
      bloomForcedOff: false, ladderVer: 'orig'
    };
  })();
  /* ---------------- PERF 帧时统计 (真实未钳制时间) ----------------
   * 统计用 performance.now() 逐帧差值 (环形缓冲最近 300 帧), 与游戏逻辑里
   * 钳为 0.05s 的 dt 完全分离; 切后台/断点造成的 >1000ms 断层不计入。 */
  var perfFrameBuf = new Array(300);
  var perfFrameIdx = 0, perfFrameCount = 0, perfLastNow = 0, perfLastRawMs = 0;
  var perfSpikes = { over333: 0, over50: 0, over100: 0 };
  var perfRawAcc = 0, perfRawCnt = 0; // 新阶梯窗口累积 (秒; PERF-R1b: >100ms 帧按 100ms 封顶计入, 见 perfLadderTick)
  var perfSevereStreak = 0; // PERF-R1b: 连续 >100ms 帧计数 (持续严重卡顿快降判定, 参数待真机校准)
  var perfLastInfo = { calls: null, triangles: null, renderPath: 'direct' };
  var perfLadderLog = []; // {t, kind, text}, 上限 50 条
  function perfLog(kind, text) {
    var t = (performance.now() / 1000).toFixed(1) + 's';
    perfLadderLog.push({ t: t, kind: kind, text: text });
    if (perfLadderLog.length > 50) perfLadderLog.shift();
    if (perfPanelLogEl) {
      perfPanelLogEl.textContent = perfLadderLog.slice(-8).map(function (e) { return e.t + ' ' + e.text; }).join('\n');
    }
  }
  function perfResetFrameStats() {
    perfFrameIdx = 0; perfFrameCount = 0; perfLastNow = 0; perfLastRawMs = 0;
    perfSpikes = { over333: 0, over50: 0, over100: 0 };
    perfRawAcc = 0; perfRawCnt = 0; perfSevereStreak = 0;
  }
  function perfSampleFrame() { // 每帧 animate 开头调用
    var now = performance.now();
    if (perfLastNow <= 0 && perfSuppressNextFrame) { // 配置重置后尚无采样帧时回前台: 本帧即跨后台帧, 剔除计数并清标志 (防误吃下一帧)
      perfSuppressNextFrame = false;
      if (perfSession.state === 'recording') perfSession.invalidFrameCount++;
      perfLastNow = now; return;
    }
    if (perfLastNow > 0) {
      var ms = now - perfLastNow;
      /* PERF-R1b 非有效区间: 切后台 (visibilitychange) 后首帧跨越后台时长, 及 >5s 断层帧
       * (断点/长后台无事件兜底): 不进滚动/时段/阶梯统计, 但记入 invalidIntervals +
       * invalidFrameCount 单列导出, 不静默删除。1-5s 且前台的慢帧是真实性能数据, 保留。 */
      if (perfSuppressNextFrame || ms > 5000) {
        if (!perfSuppressNextFrame) perfAddInvalidInterval(now - ms, now, 'frame-gap>5000ms');
        perfSuppressNextFrame = false;
        perfLastRawMs = 0; // 阶梯不采样这一帧
        if (perfSession.state === 'recording') perfSession.invalidFrameCount++;
        perfLastNow = now; return;
      }
      perfLastRawMs = ms;
      if (now < perfWarmupUntil) { // PERF-R1b 配置切换热身期: 帧单独计数, 不进滚动/时段统计 (阶梯亦暂停, 见 perfLadderTick)
        if (perfSession.state === 'recording') perfSession.warmupFrames++;
        perfWarmupFramesTotal++;
        perfLastNow = now; return;
      }
      perfFrameBuf[perfFrameIdx] = ms; perfFrameIdx = (perfFrameIdx + 1) % 300;
      if (perfFrameCount < 300) perfFrameCount++;
      if (ms > 33.3) perfSpikes.over333++;
      if (ms > 50) perfSpikes.over50++;
      if (ms > 100) perfSpikes.over100++;
      perfRecordSessionFrame(ms, now); // PERF-R1b 时段统计: 只做数组 push, 统计在结束/导出时算
    }
    perfLastNow = now;
  }
  function perfComputeStats() {
    var n = perfFrameCount;
    if (!n) return null;
    var arr = [], i;
    for (i = 0; i < n; i++) arr.push(perfFrameBuf[(perfFrameIdx - n + i + 300) % 300]);
    var srt = arr.slice().sort(function (a, b) { return a - b; });
    function pct(p) { var k = Math.floor(p / 100 * n); if (k >= n) k = n - 1; return srt[k]; }
    function mean(a) { var t = 0, j; for (j = 0; j < a.length; j++) t += a[j]; return a.length ? t / a.length : 0; }
    var avgMs = mean(arr);
    var recentMs = mean(arr.slice(Math.max(0, n - 60)));
    var k1 = Math.max(1, Math.floor(n * 0.01));
    var low1Ms = mean(srt.slice(n - k1)); // 最慢 1% 帧的平均帧时
    return {
      frames: n,
      fpsNow: recentMs > 0 ? 1000 / recentMs : null,  // 当前 FPS: 最近 60 帧均值换算
      fpsAvg: avgMs > 0 ? 1000 / avgMs : null,        // 平均 FPS: 最近 300 帧均值换算
      fpsLow1: low1Ms > 0 ? 1000 / low1Ms : null,     // 1% Low FPS: 最慢 1% 帧平均帧时换算
      p50: pct(50), p95: pct(95), p99: pct(99), avgMs: avgMs,
      spikes: { over333: perfSpikes.over333, over50: perfSpikes.over50, over100: perfSpikes.over100 }
    };
  }
  /* ============ PERF-R1b (真机测试前补强) ============
   * ① 手动时段统计 (开始/结束/重置) + 阶段标签 + 长帧原始证据 + 非有效区间;
   * ② 固定配置模式 (?fixed=1 / 面板开关): 阶梯完全停用, 参数锁定 (B/D/E 单变量);
   * ③ 配置切换统一处理: 快照入 configHistory + 重置滚动/时段统计 + 3 秒热身;
   * ④ 持续 >100ms 卡顿降级修复 (见 perfLadderTick)。
   * 全部新阈值/参数均为「待真机校准的初值」。监测开销: 逐帧仅数组 push + 阶段推导
   * (几个状态变量比较; 发牌判定遍历 tables 的 dealT, 桌数个位数), 面板 DOM 维持 1Hz。 */
  var PERF_WARMUP_MS = 3000;          // 配置切换热身时长 (初值, 待真机校准)
  var PERF_SESSION_MAX_FRAMES = 36000; // 时段帧数组上限 (~60fps 下 10 分钟), 超限停止记录并注明 truncated
  var PERF_LONG_FRAME_MS = 50;         // 长帧原始证据阈值: >50ms 逐条记录
  var PERF_LONG_FRAME_MAX = 500;       // 长帧证据上限, 超限计数注明
  var PERF_SEVERE_STREAK = 15;         // 连续 >100ms 帧数达此值触发快降 (初值, 待真机校准)
  var PERF_SEVERE_CAP_MS = 100;        // 新阶梯窗口累积时单帧帧时封顶 (初值, 待真机校准)
  var perfWarmupUntil = 0, perfWarmupFramesTotal = 0;
  var perfConfigHistory = [];          // 配置快照 (上限 50)
  var perfInvalidIntervalsAll = [];    // 非有效区间 (上限 50): {startPerfMs,endPerfMs,durationMs,reason}
  var perfInvalidOpen = null;          // visibilitychange 打开的未闭合区间 {startPerfMs, reason}
  var perfSuppressNextFrame = false;   // 回前台首帧跨越后台时长, 剔除但计数
  var perfLastSceneChangeAt = 0;       // setTableView/setLobbyView/env 接管时刻 (阶段推导)
  var perfSession = { state: 'idle' }; // idle | recording | stopped; 其余字段见 perfSessionReset
  function perfSessionReset() {
    perfSession = { state: 'idle', frames: [], phases: [], times: [], tierChanges: [],
      invalidIntervals: [], invalidFrameCount: 0, warmupFrames: 0, truncated: false,
      startPerfMs: null, endPerfMs: null, startedAt: null, stoppedAt: null,
      configAtStart: null, cachedStats: null };
  }
  perfSessionReset();
  function perfMarkSceneChange() { perfLastSceneChangeAt = performance.now(); }
  /* 阶段推导口径 (导出 phaseDefinitions 同步注明):
   * loading   = modelsState/envState/kmState/origDealerState 任一为 loading (现有状态变量);
   * dealing   = 任一桌 dealer.dealT>0 或 flyAnims 非空 (牌/筹码飞行; 代理信号, 含非发牌飞行);
   * switching = 距 setTableView/setLobbyView/env 接管 <1.5s, 或大厅自动行走目标存在 (avatar.userData.target);
   * stable    = 其余。优先级 loading>dealing>switching>stable。阶段在帧开始时刻采样,
   * 近似代表刚结束的帧间隔。无更细的「当前区域」变量, 场景细节另见导出 scene 字段。 */
  function perfCurrentPhase() {
    try {
      if (modelsState === 'loading' || origDealerState === 'loading' ||
          (typeof envState !== 'undefined' && envState === 'loading') ||
          (typeof kmState !== 'undefined' && kmState === 'loading')) return 'loading';
      if (flyAnims && flyAnims.length > 0) return 'dealing';
      for (var id in tables) { var tb = tables[id]; if (tb && tb.dealer && tb.dealer.dealT > 0) return 'dealing'; }
      if (performance.now() - perfLastSceneChangeAt < 1500) return 'switching';
      if (mode === 'lobby' && avatar && avatar.userData && avatar.userData.target) return 'switching';
    } catch (e) {}
    return 'stable';
  }
  function perfRecordSessionFrame(ms, now) {
    if (perfSession.state !== 'recording') return;
    if (perfSession.frames.length >= PERF_SESSION_MAX_FRAMES) { perfSession.truncated = true; return; }
    perfSession.frames.push(ms);
    perfSession.phases.push(perfCurrentPhase());
    perfSession.times.push(now - perfSession.startPerfMs);
  }
  function perfAddInvalidInterval(startMs, endMs, reason) {
    var iv = { startPerfMs: Math.round(startMs), endPerfMs: Math.round(endMs),
      durationMs: Math.round(endMs - startMs), reason: reason };
    perfInvalidIntervalsAll.push(iv);
    if (perfInvalidIntervalsAll.length > 50) perfInvalidIntervalsAll.shift();
    if (perfSession.state === 'recording') perfSession.invalidIntervals.push(iv);
    return iv;
  }
  function perfVisibilityChange(hidden, now) { // 可单测的处理函数 (无头模拟亦走此路)
    now = (now === undefined) ? performance.now() : now;
    if (hidden) {
      if (!perfInvalidOpen) perfInvalidOpen = { startPerfMs: now, reason: 'visibility-hidden' };
    } else if (perfInvalidOpen) {
      perfAddInvalidInterval(perfInvalidOpen.startPerfMs, now, perfInvalidOpen.reason);
      perfInvalidOpen = null;
      perfSuppressNextFrame = true; // 下一帧帧时含后台时长, 剔除并计 invalidFrameCount
    }
  }
  try {
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () {
        perfVisibilityChange(!!document.hidden);
      });
    }
  } catch (e) {}
  /* 时段统计纯计算 (可单测): frames/phases/times 等长数组 + meta。
   * 算法口径: 平均 FPS = 帧数 ÷ 有效耗时 (有效耗时 = 帧时之和, 已剔除无效区间/热身帧);
   * 1% Low: 帧时降序取最慢 ceil(1%×帧数) 帧, 1%Low = 1000 ÷ 其平均帧时(ms);
   * P50/P95/P99: 帧时升序, 取下标 min(n-1, ceil(p/100×n)-1) 的值 (nearest-rank)。 */
  function perfComputeSessionStats(frames, phases, times, meta) {
    meta = meta || {};
    var n = frames.length, i;
    var out = { frames: n, wallDurationMs: (meta.wallDurationMs === undefined ? null : meta.wallDurationMs),
      validDurationMs: 0, avgFps: null, avgMs: null, fpsLow1: null, low1FrameCount: 0,
      p50: null, p95: null, p99: null, longestMs: null,
      over333: { count: 0, ratio: null }, over50: { count: 0, ratio: null }, over100: { count: 0, ratio: null },
      phases: {}, longFrames: [], longFrameThresholdMs: PERF_LONG_FRAME_MS,
      longFrameTotal: 0, longFrameOverflow: 0,
      tierChanges: meta.tierChanges || [], invalidIntervals: meta.invalidIntervals || [],
      invalidFrameCount: meta.invalidFrameCount || 0,
      warmup: { durationMs: PERF_WARMUP_MS, framesExcluded: meta.warmupFrames || 0 },
      truncated: !!meta.truncated, maxFrames: PERF_SESSION_MAX_FRAMES,
      algorithm: 'avgFps=frames/(sum(frameMs)/1000); 1%Low=1000/mean(slowest ceil(1%*n) frameMs); ' +
        'P_k=sortedAsc[min(n-1,ceil(k/100*n)-1)]; overX ratio=count/n; longFrames: frameMs>' +
        PERF_LONG_FRAME_MS + 'ms, cap ' + PERF_LONG_FRAME_MAX };
    if (!n) return out;
    var sum = 0, longest = 0;
    for (i = 0; i < n; i++) {
      var ms = frames[i]; sum += ms; if (ms > longest) longest = ms;
      if (ms > 33.3) out.over333.count++;
      if (ms > 50) out.over50.count++;
      if (ms > 100) out.over100.count++;
      var ph = phases[i] || 'stable';
      if (!out.phases[ph]) out.phases[ph] = { frames: 0, totalMs: 0, avgMs: null, over50: 0, longestMs: 0 };
      var P = out.phases[ph]; P.frames++; P.totalMs += ms;
      if (ms > 50) P.over50++; if (ms > P.longestMs) P.longestMs = ms;
      if (ms > PERF_LONG_FRAME_MS) {
        out.longFrameTotal++;
        if (out.longFrames.length < PERF_LONG_FRAME_MAX) {
          out.longFrames.push({ relMs: Math.round(times[i] || 0), frameMs: Math.round(ms * 10) / 10, phase: ph });
        } else out.longFrameOverflow++;
      }
    }
    for (var k in out.phases) out.phases[k].avgMs = out.phases[k].totalMs / out.phases[k].frames;
    out.validDurationMs = Math.round(sum * 10) / 10;
    out.avgMs = sum / n;
    out.avgFps = sum > 0 ? n / (sum / 1000) : null;
    out.longestMs = longest;
    out.over333.ratio = out.over333.count / n;
    out.over50.ratio = out.over50.count / n;
    out.over100.ratio = out.over100.count / n;
    var srt = frames.slice().sort(function (a, b) { return a - b; });
    function pct(p) { var idx = Math.ceil(p / 100 * n) - 1; if (idx < 0) idx = 0; if (idx > n - 1) idx = n - 1; return srt[idx]; }
    out.p50 = pct(50); out.p95 = pct(95); out.p99 = pct(99);
    var k1 = Math.max(1, Math.ceil(n * 0.01)), s1 = 0;
    for (i = n - k1; i < n; i++) s1 += srt[i];
    out.low1FrameCount = k1;
    out.fpsLow1 = 1000 / (s1 / k1);
    return out;
  }
  function perfSessionStats() { // 当前时段统计 (recording 时按已录帧现算; stopped 用缓存)
    if (perfSession.state === 'idle') return null;
    if (perfSession.state === 'stopped' && perfSession.cachedStats) return perfSession.cachedStats;
    var endMs = perfSession.endPerfMs || performance.now();
    return perfComputeSessionStats(perfSession.frames, perfSession.phases, perfSession.times, {
      wallDurationMs: Math.round(endMs - perfSession.startPerfMs),
      tierChanges: perfSession.tierChanges, invalidIntervals: perfSession.invalidIntervals,
      invalidFrameCount: perfSession.invalidFrameCount, warmupFrames: perfSession.warmupFrames,
      truncated: perfSession.truncated });
  }
  function perfSessionStart() {
    perfSessionReset();
    perfSession.state = 'recording';
    perfSession.startPerfMs = performance.now();
    perfSession.startedAt = new Date().toISOString();
    perfSession.configAtStart = perfConfigSnapshot('session-start', false);
    perfLog('session', '时段统计开始 (' + PERF.exp + (PERF.fixed ? ' 固定' : ' 自适应') + ')');
    perfUpdatePanelDom();
    return perfSession.state;
  }
  function perfSessionStop() {
    if (perfSession.state !== 'recording') return perfSession.state;
    perfSession.endPerfMs = performance.now();
    perfSession.stoppedAt = new Date().toISOString();
    perfSession.state = 'stopped';
    perfSession.cachedStats = perfSessionStats();
    var st = perfSession.cachedStats;
    perfLog('session', '时段统计结束: ' + st.frames + ' 帧, 平均 ' +
      (st.avgFps === null ? 'n/a' : st.avgFps.toFixed(1)) + ' fps, 1%Low ' +
      (st.fpsLow1 === null ? 'n/a' : st.fpsLow1.toFixed(1)) + ' fps');
    perfUpdatePanelDom();
    return perfSession.state;
  }
  function perfSessionClear() { perfSessionReset(); perfLog('session', '时段统计重置'); perfUpdatePanelDom(); return perfSession.state; }
  /* 实际生效配置快照: renderPath/AA 按「当前参数推导的实际路径」报 (composer 存在且
   * 辉光开才走 composer; direct 时 samplesEffective=null 不适用, 不把 composer samples
   * 设置算作实际生效收益), 另附 lastFrameRenderPath 为上一帧实测路径。 */
  function perfEffectivePath() { return (composer && Q.bloom) ? 'composer' : 'direct'; }
  function perfConfigSnapshot(reason, record) {
    var path = perfEffectivePath();
    var snap = {
      at: new Date().toISOString(), perfNowMs: Math.round(performance.now()), reason: reason || '',
      exp: PERF.exp, expLabel: PERF_EXP_DEFS[PERF.exp] ? PERF_EXP_DEFS[PERF.exp].label : PERF.exp,
      mode: PERF.fixed ? 'fixed' : 'adaptive', fixed: !!PERF.fixed,
      ladder: PERF.ladderVer, ladderTable: (PERF.ladderVer === 'new')
        ? ((typeof envMode !== 'undefined' && envMode) ? 'QSTEPS_NEW_ENV(6)' : 'QSTEPS_NEW_FULL(8)') : 'QSTEPS_ORIG(6)',
      qstep: Q.step, qsteps: QSTEPS.length, tier: Q.tier,
      pixRatioActual: pixRatio, dprOverride: PERF.dprOverride, dprManual: PERF.dprManual,
      deviceDPR: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
      samplesSetting: PERF.composerSamples,
      samplesEffective: (path === 'composer') ? PERF.composerSamples : null,
      samplesNote: (path === 'composer') ? 'composer 离屏目标 MSAA 生效' : 'direct 路径, composer samples 不适用 (n/a)',
      bloom: !!(composer && Q.bloom), bloomForcedOff: PERF.bloomForcedOff, composerReady: !!composer,
      renderPath: path, lastFrameRenderPath: perfLastInfo.renderPath,
      aaEffective: (path === 'composer') ? ('composer-samples-' + PERF.composerSamples) : 'canvas-antialias',
      canvasAA: true, lights: perfCountLights(),
      envMode: (typeof envMode !== 'undefined') ? !!envMode : false,
      scene: { mode: mode, focusTable: focusTable, phase: perfCurrentPhase() }
    };
    if (record !== false) {
      perfConfigHistory.push(snap);
      if (perfConfigHistory.length > 50) perfConfigHistory.shift();
    }
    return snap;
  }
  function perfRecordConfig(reason) { return perfConfigSnapshot(reason, true); }
  /* 配置切换统一后处理: 重置滚动+时段统计 (时段回 idle, 须重新开始, 防跨配置混算),
   * 进入 3 秒热身 (热身帧不计入统计、阶梯暂停), 记录实际生效配置快照。 */
  function perfAfterConfigChange(reason) {
    perfResetFrameStats(); resetQualityStats();
    perfSessionReset();
    perfWarmupUntil = performance.now() + PERF_WARMUP_MS;
    perfRecordConfig(reason);
    perfUpdatePanelDom();
  }
  function perfSetFixed(v) {
    PERF.fixed = !!v;
    perfLog('exp', '固定配置模式 ' + (PERF.fixed ? '开 (阶梯停用, 当前档 step ' + Q.step + ' 锁定)' : '关 (恢复自适应阶梯)'));
    perfAfterConfigChange(PERF.fixed ? 'fixed-on' : 'fixed-off');
    return PERF.fixed;
  }
  function perfDeviceInfo() {
    var d = { userAgent: null, platform: null, language: null, screenW: null, screenH: null,
      innerW: null, innerH: null, devicePixelRatio: null, hardwareConcurrency: null,
      deviceMemory: null, maxTouchPoints: null, visibilityState: null,
      gpuRenderer: null, gpuRendererReason: null };
    try {
      var nav = (typeof navigator !== 'undefined') ? navigator : {};
      d.userAgent = nav.userAgent || null; d.platform = nav.platform || null;
      d.language = nav.language || null;
      d.hardwareConcurrency = (nav.hardwareConcurrency === undefined) ? null : nav.hardwareConcurrency;
      d.deviceMemory = (nav.deviceMemory === undefined) ? null : nav.deviceMemory;
      d.maxTouchPoints = (nav.maxTouchPoints === undefined) ? null : nav.maxTouchPoints;
      if (typeof window !== 'undefined') {
        d.innerW = window.innerWidth || null; d.innerH = window.innerHeight || null;
        d.devicePixelRatio = window.devicePixelRatio || null;
        if (window.screen) { d.screenW = window.screen.width; d.screenH = window.screen.height; }
      }
      if (typeof document !== 'undefined') d.visibilityState = document.visibilityState || null;
      if (renderer) {
        var gl = renderer.getContext();
        var dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) d.gpuRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        else d.gpuRendererReason = 'WEBGL_debug_renderer_info 不可用';
      } else d.gpuRendererReason = 'renderer 未就绪';
    } catch (e) { d.gpuRendererReason = '设备信息采集异常: ' + e.message; }
    return d;
  }
  /* PERF-R1b 阶梯驱动 (animate 每帧调用; 原 animate 内联逻辑整体迁入, orig 分支逐字同义):
   * - 固定模式: 完全停用 (档位/参数锁定), 直接返回。
   * - 配置切换热身期 (3s): 暂停采样并清累积 (与时段热身同口径)。
   * - 原阶梯 (A/B/D/E 自适应): 90 帧窗口、逻辑 dt、>27 降/<18 连满 6 窗升、6s 冷却、硬底 1.5, 不变。
   * - 新阶梯 (C/F 自适应): 60 帧窗口、未钳制帧时、>24 降/<20 连满 6 窗升、6s 冷却、硬底 1.0,
   *   环境模式跳过阴影档 (表不变)。持续长帧修复: 旧逻辑把 >100ms 帧排除出窗口累积,
   *   持续 >100ms 时窗口永不满 60 帧 -> 永远无法降级 (已模拟复现)。新逻辑双通道:
   *   (a) >100ms 帧按 100ms 封顶计入窗口: 孤立单帧在 60 帧窗口中至多抬高均值
   *       (100-16.7)/60≈1.4ms, 不足以单独触发 >24ms 降级 (瞬时异常保护保留);
   *       持续慢帧则窗口必满且均值必 >24ms, 必然降级。
   *   (b) 连续 15 帧 >100ms (约 ≥1.5s 严重卡顿) 快降一级 (仍受 6s 冷却与最低档钳制),
   *       不必等满 60 帧窗口 (持续 150ms/帧时满窗需 9s)。参数待真机校准。 */
  function perfLadderTick(t, dt) {
    if (PERF.fixed) return;
    if (performance.now() < perfWarmupUntil) {
      frameAcc = 0; frameCnt = 0; goodWindows = 0; perfRawAcc = 0; perfRawCnt = 0; perfSevereStreak = 0;
      return;
    }
    if (t < 20 || modelsState === 'loading') {
      frameAcc = 0; frameCnt = 0; goodWindows = 0; perfRawAcc = 0; perfRawCnt = 0; perfSevereStreak = 0;
    } else if (PERF.ladderVer === 'new') {
      if (perfLastRawMs > 0) {
        perfSevereStreak = (perfLastRawMs > 100) ? perfSevereStreak + 1 : 0;
        perfRawAcc += Math.min(perfLastRawMs, PERF_SEVERE_CAP_MS) / 1000; perfRawCnt++;
        if (perfSevereStreak >= PERF_SEVERE_STREAK) {
          perfSevereStreak = 0; perfRawAcc = 0; perfRawCnt = 0; goodWindows = 0;
          if ((t - lastStepChange) > 6 && Q.step < QSTEPS.length - 1) {
            perfSetStep(Q.step + 1, '连续' + PERF_SEVERE_STREAK + '帧>100ms严重卡顿快降 (初值)', t);
          }
          return;
        }
      }
      if (perfRawCnt >= 60) {
        var avgNew = perfRawAcc / perfRawCnt;
        perfRawAcc = 0; perfRawCnt = 0;
        var cooledNew = (t - lastStepChange) > 6;
        if (avgNew > 0.024) { // 待真机校准的初值: 降级阈值 24ms
          goodWindows = 0;
          if (cooledNew) perfSetStep(Q.step + 1, 'avg ' + (avgNew * 1000).toFixed(1) + 'ms>24ms (初值)', t);
        } else if (avgNew < 0.020) { // 待真机校准的初值: 回升阈值 20ms
          if (cooledNew) {
            goodWindows++;
            if (goodWindows >= 6) { perfSetStep(Q.step - 1, 'avg ' + (avgNew * 1000).toFixed(1) + 'ms<20ms x6窗 (初值)', t); goodWindows = 0; }
          }
        } else goodWindows = 0;
      }
    } else {
      frameAcc += dt; frameCnt++;
      if (frameCnt >= 90) {
        var avg = frameAcc / frameCnt;
        frameAcc = 0; frameCnt = 0;
        var cooled = (t - lastStepChange) > 6;
        if (avg > 0.027) {
          goodWindows = 0;
          if (cooled) perfSetStep(Q.step + 1, 'avg ' + (avg * 1000).toFixed(1) + 'ms>27ms (orig)', t);
        } else if (avg < 0.018) {
          if (cooled) {
            goodWindows++;
            if (goodWindows >= 6) { perfSetStep(Q.step - 1, 'avg ' + (avg * 1000).toFixed(1) + 'ms<18ms x6窗 (orig)', t); goodWindows = 0; }
          }
        } else goodWindows = 0;
      }
    }
  }
  /* ---------------- PERF 阶梯与实验 ---------------- */
  function perfSetStep(ns, reason, tVal) { // 阶梯档位唯一出口: 钳制 + 日志 + 落地
    var minStep = PERF.bloomForcedOff ? 1 : 0;
    if (ns < minStep) ns = minStep;
    if (ns > QSTEPS.length - 1) ns = QSTEPS.length - 1;
    if (ns === Q.step) return false;
    var old = Q.step;
    Q.step = ns;
    if (tVal === -99) lastStepChange = -99; else lastStepChange = tVal;
    perfLog('ladder', '档位 ' + old + ' -> ' + ns + ' (' + reason + ')');
    if (perfSession.state === 'recording') perfSession.tierChanges.push({
      relMs: Math.round(performance.now() - perfSession.startPerfMs), from: old, to: ns, reason: reason });
    applyQuality(); resize();
    return true;
  }
  function perfRebuildLadder(reason) { // 换表时按 (bloom, pixCap) 把当前档映射到新表
    var cur = QSTEPS[Q.step] || QSTEPS_ORIG[0];
    var oldStep = Q.step, ns = -1, i;
    if (PERF.ladderVer === 'new') QSTEPS = envMode ? QSTEPS_NEW_ENV : QSTEPS_NEW_FULL;
    else QSTEPS = QSTEPS_ORIG;
    for (i = 0; i < QSTEPS.length; i++) {
      if (QSTEPS[i].bloom === cur.bloom && QSTEPS[i].pixCap === cur.pixCap) { ns = i; break; }
    }
    if (ns < 0) {
      var best = 0, bestScore = 1e9;
      for (i = 0; i < QSTEPS.length; i++) {
        var sc = Math.abs(QSTEPS[i].pixCap - cur.pixCap) * 10 + (QSTEPS[i].bloom === cur.bloom ? 0 : 1);
        if (sc < bestScore) { bestScore = sc; best = i; }
      }
      ns = best;
    }
    if (PERF.bloomForcedOff && ns < 1) ns = 1;
    Q.step = ns;
    if (ns !== oldStep) {
      perfLog('ladder', '换表 ' + oldStep + ' -> ' + ns + ' (' + reason + ')');
      if (perfSession.state === 'recording') perfSession.tierChanges.push({
        relMs: Math.round(performance.now() - perfSession.startPerfMs), from: oldStep, to: ns, reason: '换表: ' + reason });
    }
  }
  function perfOnEnvMode() { // kmEnvTakeover 挂钩: 环境模式下新阶梯跳过阴影档
    perfMarkSceneChange();
    if (PERF.ladderVer === 'new') { // A/B/D/E 用原阶梯: 保留阴影档 (基线行为)
      perfRebuildLadder('envMode 接管: 跳过阴影档');
      if (renderer) applyQuality();
    }
    perfRecordConfig('env-takeover'); // PERF-R1b: 场景/阶梯表变化入配置历史 (不重置时段, 非用户配置切换)
  }
  function perfApplyComposerSamples(n) { // composer 目标 samples (运行时可改, 需 dispose 重建)
    PERF.composerSamples = n;
    if (!composer) return;
    try {
      [composer.renderTarget1, composer.renderTarget2].forEach(function (t) {
        if (t) { t.samples = n; if (t.dispose) t.dispose(); }
      });
    } catch (e) {}
  }
  function perfApplyExperiment(name, isInitial) {
    if (!PERF_EXP_DEFS[name]) name = 'A';
    var def = PERF_EXP_DEFS[name];
    PERF.exp = name;
    PERF.ladderVer = def.ladder;
    PERF.composerSamples = (PERF.csOverride !== null) ? PERF.csOverride : def.samples;
    PERF.bloomForcedOff = !!def.bloomOff;
    PERF.dprOverride = (PERF.dprManual !== null) ? PERF.dprManual : def.dpr; // ?dpr=/手动 DPR 优先于实验默认值
    perfRebuildLadder(isInitial ? '初始实验 ' + name : '切换实验 ' + name);
    if (PERF.bloomForcedOff && Q.step < 1) Q.step = 1; // E/F 起点即关辉光级, 避免第一次降级是空降级
    /* PERF-R1b 固定模式切实验: 回该实验起点档 (0, 或 E/F 的 1) 再锁定,
     * 保证 B/D/E 单变量对照不带入此前自适应降过的档位。自适应模式保持原映射行为。 */
    if (!isInitial && PERF.fixed) Q.step = PERF.bloomForcedOff ? 1 : 0;
    if (renderer) { perfApplyComposerSamples(PERF.composerSamples); applyQuality(); resize(); }
    if (!isInitial) perfAfterConfigChange('exp-' + name);
  }
  function perfSetExperiment(name) { // 面板 / 外部切换: 回到该实验的默认 DPR (URL ?dpr= 仍优先), 重置帧时统计
    if (!PERF_EXP_DEFS[name]) name = 'A';
    var prev = PERF.exp;
    PERF.dprManual = PERF.dprFromUrl;
    perfApplyExperiment(name, false);
    perfLog('exp', '切换实验 ' + prev + ' -> ' + name + ' (' + PERF_EXP_DEFS[name].label + ')');
    perfUpdatePanelDom();
  }
  function perfSetDpr(v) { // v: null=跟随实验默认 或 2.0/1.75/1.5/1.25/1.0
    PERF.dprManual = (v === null || v === undefined) ? null : v;
    var def = PERF_EXP_DEFS[PERF.exp];
    PERF.dprOverride = (PERF.dprManual !== null) ? PERF.dprManual : def.dpr;
    perfLog('exp', 'DPR 手动设为 ' + (PERF.dprOverride === null ? '跟随设备' : PERF.dprOverride));
    if (renderer) { applyQuality(); resize(); }
    perfAfterConfigChange('dpr-' + (PERF.dprOverride === null ? 'auto' : PERF.dprOverride));
  }
  /* ---------------- PERF 光源 / 可见网格 (1Hz 缓存, 不逐帧算) ---------------- */
  var perfLightsCache = null, perfLightsCacheAt = 0;
  function perfCountLights() { // 场景内实际启用的灯 (visible 链全真才计; 隐藏的程序化旧灯不计)
    var now = performance.now();
    if (perfLightsCache && now - perfLightsCacheAt < 1000) return perfLightsCache;
    var c = { point: 0, spot: 0, dir: 0, ambient: 0, hemi: 0, total: 0 };
    try {
      if (scene) scene.traverse(function (o) {
        if (!o.isLight) return;
        var p = o, vis = true;
        while (p) { if (!p.visible) { vis = false; break; } p = p.parent; }
        if (!vis) return;
        if (o.isPointLight) c.point++;
        else if (o.isSpotLight) c.spot++;
        else if (o.isDirectionalLight) c.dir++;
        else if (o.isAmbientLight) c.ambient++;
        else if (o.isHemisphereLight) c.hemi++;
        c.total++;
      });
    } catch (e) {}
    perfLightsCache = c; perfLightsCacheAt = now;
    return c;
  }
  var perfMeshCache = null, perfMeshCacheAt = 0, perfFrustum = null, perfFrustumMat = null;
  function perfVisibleMeshes() { // 视锥内可见网格数 (three 只有视锥剔除, 无遮挡剔除)
    var now = performance.now();
    if (perfMeshCache !== null && now - perfMeshCacheAt < 1000) return perfMeshCache;
    var n = null;
    try {
      if (scene && camera) {
        if (!perfFrustum) { perfFrustum = new THREE.Frustum(); perfFrustumMat = new THREE.Matrix4(); }
        perfFrustumMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        perfFrustum.setFromProjectionMatrix(perfFrustumMat);
        var cnt = 0;
        scene.traverse(function (o) {
          if (!o.isMesh && !o.isSkinnedMesh) return;
          var p = o, vis = true;
          while (p) { if (!p.visible) { vis = false; break; } p = p.parent; }
          if (!vis) return;
          if (perfFrustum.intersectsObject(o)) cnt++;
        });
        n = cnt;
      }
    } catch (e) { n = null; }
    perfMeshCache = n; perfMeshCacheAt = now;
    return n;
  }
  /* ---------------- PERF GPU 计时 (EXT_disjoint_timer_query_webgl2) ----------------
   * 仅面板启用时探测; 扩展缺失 / disjoint / 异常一律记 n/a 并注明原因, 不阻塞渲染。 */
  var perfGpuExt = null, perfGpuState = 'unknown', perfGpuReason = '未探测';
  var perfGpuQuery = null, perfGpuPending = false, perfGpuLastMs = null;
  function perfProbeGpuTimer() {
    if (!PERF.enabled) { perfGpuState = 'n/a'; perfGpuReason = '面板未启用 (?fps=1 才探测)'; return; }
    try {
      if (!renderer) return;
      var gl = renderer.getContext();
      var ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      if (!ext) { perfGpuState = 'unavailable'; perfGpuReason = 'EXT_disjoint_timer_query_webgl2 不可用'; return; }
      if (typeof ext.createQueryEXT !== 'function' || typeof ext.beginQueryEXT !== 'function') { perfGpuState = 'unavailable'; perfGpuReason = '计时扩展已返回但查询方法缺失 (createQueryEXT 不可用, 本环境不支持 GPU 计时)'; return; }
      perfGpuExt = ext; perfGpuState = 'ok'; perfGpuReason = '';
    } catch (e) { perfGpuState = 'unavailable'; perfGpuReason = '计时扩展探测异常: ' + e.message; }
  }
  function perfGpuBegin() {
    if (!PERF.enabled || !perfGpuExt || perfGpuPending) return;
    try {
      if (!perfGpuQuery) perfGpuQuery = perfGpuExt.createQueryEXT();
      perfGpuExt.beginQueryEXT(perfGpuExt.TIME_ELAPSED_EXT, perfGpuQuery);
      perfGpuPending = true;
    } catch (e) { perfGpuExt = null; perfGpuPending = false; perfGpuState = 'unavailable'; perfGpuReason = '计时查询异常, 已停用: ' + e.message; }
  }
  function perfGpuEnd() {
    if (!perfGpuExt || !perfGpuPending) return;
    try { perfGpuExt.endQueryEXT(perfGpuExt.TIME_ELAPSED_EXT); } catch (e) { perfGpuPending = false; }
  }
  function perfGpuPoll() { // 每帧 animate 开头轮询上一帧的查询结果
    if (!perfGpuExt || !perfGpuPending || !perfGpuQuery) return;
    try {
      if (perfGpuExt.getParameterEXT(perfGpuExt.GPU_DISJOINT_EXT)) {
        perfGpuState = 'unreliable'; perfGpuReason = 'GPU disjoint 发生, 计时不可靠'; perfGpuPending = false; return;
      }
      if (perfGpuExt.getQueryParameterEXT(perfGpuQuery, perfGpuExt.QUERY_RESULT_AVAILABLE_EXT)) {
        perfGpuLastMs = perfGpuExt.getQueryParameterEXT(perfGpuQuery, perfGpuExt.QUERY_RESULT_EXT) / 1e6;
        perfGpuPending = false; perfGpuState = 'ok';
      }
    } catch (e) { perfGpuPending = false; }
  }
  /* ---------------- PERF 监测面板 (?fps=1) ----------------
   * DOM 覆盖层, 样式内联, 每秒更新一次文本 (不逐帧写 DOM, 开销可忽略)。 */
  var perfPanelEl = null, perfPanelBody = null, perfPanelRefs = {}, perfPanelTimer = null;
  var perfPanelLogEl = null, perfPanelCfgEl = null;
  function perfMkBtn(label, title, fn) {
    var b = document.createElement('button');
    b.textContent = label; b.title = title || '';
    b.style.cssText = 'margin:2px 2px 2px 0;padding:2px 6px;font:11px monospace;cursor:pointer;background:#2a2f38;color:#eee;border:1px solid #555;border-radius:3px;';
    b.addEventListener('click', function (ev) { ev.stopPropagation(); try { fn(); } catch (e) { console.warn('[PERF] button error', e); } });
    return b;
  }
  function perfMaybeInitPanel() {
    if (!PERF.enabled || perfPanelEl || typeof document === 'undefined') return;
    try {
      var wrap = document.createElement('div');
      wrap.id = 'perfPanel';
      wrap.style.cssText = 'position:fixed;top:8px;right:8px;z-index:9999;width:330px;max-width:92vw;background:rgba(10,12,16,0.85);color:#eee;font:11px/1.5 monospace;border:1px solid #666;border-radius:6px;padding:6px 8px;pointer-events:auto;';
      var head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-weight:bold;';
      var title = document.createElement('span');
      title.textContent = 'PERF v1.24-perf';
      var col = document.createElement('button');
      col.textContent = '收起';
      col.style.cssText = 'padding:0 6px;font:11px monospace;cursor:pointer;background:#2a2f38;color:#eee;border:1px solid #555;border-radius:3px;';
      head.appendChild(title); head.appendChild(col);
      wrap.appendChild(head);
      var body = document.createElement('div');
      body.id = 'perfPanelBody';
      col.addEventListener('click', function () {
        var hid = body.style.display === 'none';
        body.style.display = hid ? 'block' : 'none';
        col.textContent = hid ? '收起' : '展开';
      });
      var cfg = document.createElement('div');
      cfg.id = 'perfCfg';
      cfg.style.cssText = 'color:#ffd76e;margin:4px 0;word-break:break-word;';
      body.appendChild(cfg);
      perfPanelCfgEl = cfg;
      var rows = [
        ['mode', '模式'], ['session', '时段统计'],
        ['fpsNow', '当前 FPS'], ['fpsAvg', '平均 FPS'], ['fpsLow1', '1% Low FPS'],
        ['p50', 'P50 帧时'], ['p95', 'P95 帧时'], ['p99', 'P99 帧时'],
        ['spikes', '超帧 >33.3/>50/>100ms'], ['calls', 'Draw Calls'], ['tris', '三角面'],
        ['dpr', 'DPR (生效)'], ['qstep', '画质档'], ['path', '渲染路径 / AA'],
        ['lights', '有效光源'], ['meshes', '可见网格'], ['gpu', 'GPU 帧时']
      ];
      rows.forEach(function (r) {
        var d = document.createElement('div');
        var k = document.createElement('span'); k.textContent = r[1] + ': ';
        k.style.cssText = 'color:#9fb4c8;';
        var v = document.createElement('span'); v.textContent = '—';
        d.appendChild(k); d.appendChild(v);
        body.appendChild(d);
        perfPanelRefs[r[0]] = v;
      });
      var r1 = document.createElement('div'); r1.style.cssText = 'margin-top:5px;'; body.appendChild(r1);
      ['A', 'B', 'C', 'D', 'E', 'F'].forEach(function (e) {
        r1.appendChild(perfMkBtn(e, PERF_EXP_DEFS[e].label + ' (点击切换, 重置帧时统计)', function () { perfSetExperiment(e); }));
      });
      r1.appendChild(perfMkBtn('恢复初始', '恢复 URL 初始配置 (' + PERF.expFromUrl + (PERF.dprFromUrl ? ', dpr=' + PERF.dprFromUrl : '') + ')', function () { perfSetExperiment(PERF.expFromUrl); }));
      var r2 = document.createElement('div'); r2.style.cssText = 'margin-top:2px;'; body.appendChild(r2);
      r2.appendChild(perfMkBtn('DPR 跟随', '清除手动 DPR, 回到实验默认值', function () { perfSetDpr(null); }));
      [2.0, 1.75, 1.5, 1.25, 1.0].forEach(function (d) {
        r2.appendChild(perfMkBtn('DPR ' + d, '仅调整 DPR 为 ' + d + ' (D 实验)', function () { perfSetDpr(d); }));
      });
      var r3 = document.createElement('div'); r3.style.cssText = 'margin-top:2px;'; body.appendChild(r3);
      r3.appendChild(perfMkBtn('导出 JSON', '下载全部指标 + 实验配置 + 时间戳', function () { perfDownloadJson(); }));
      r3.appendChild(perfMkBtn('复制摘要', '复制一行摘要到剪贴板', function () { perfCopySummary(); }));
      var r4 = document.createElement('div'); r4.style.cssText = 'margin-top:2px;'; body.appendChild(r4);
      r4.appendChild(perfMkBtn('开始时段', '开始手动时段统计 (帧时+阶段逐帧记录)', function () { perfSessionStart(); }));
      r4.appendChild(perfMkBtn('结束时段', '结束时段并计算统计', function () { perfSessionStop(); }));
      r4.appendChild(perfMkBtn('重置时段', '清空时段统计', function () { perfSessionClear(); }));
      r4.appendChild(perfMkBtn('固定模式', '开关固定配置模式: 阶梯停用、参数锁定 (B/D/E 单变量); 切换后重置统计+3秒热身', function () { perfSetFixed(!PERF.fixed); }));
      var log = document.createElement('div');
      log.id = 'perfLog';
      log.style.cssText = 'margin-top:5px;max-height:96px;overflow:auto;border-top:1px solid #444;padding-top:4px;color:#c8d8e8;white-space:pre-wrap;word-break:break-word;';
      log.textContent = '日志: (阶梯变化 / 实验切换记于此)';
      body.appendChild(log);
      perfPanelLogEl = log;
      wrap.appendChild(body);
      document.body.appendChild(wrap);
      perfPanelEl = wrap; perfPanelBody = body;
      perfPanelTimer = setInterval(function () { try { perfUpdatePanelDom(); } catch (e) {} }, 1000);
      perfUpdatePanelDom();
    } catch (e) { console.warn('[PERF] panel init failed', e); }
  }
  function perfFmt(x, d) { if (x === null || x === undefined || isNaN(x)) return 'n/a'; return (+x).toFixed(d === undefined ? 1 : d); }
  function perfUpdatePanelDom() {
    if (!perfPanelEl) return;
    var st = perfComputeStats();
    var ps = perfState();
    function set(k, txt) { if (perfPanelRefs[k]) perfPanelRefs[k].textContent = txt; }
    if (st) {
      set('fpsNow', perfFmt(st.fpsNow) + ' fps');
      set('fpsAvg', perfFmt(st.fpsAvg) + ' fps (' + st.frames + '帧)');
      set('fpsLow1', perfFmt(st.fpsLow1) + ' fps');
      set('p50', perfFmt(st.p50) + ' ms'); set('p95', perfFmt(st.p95) + ' ms'); set('p99', perfFmt(st.p99) + ' ms');
      set('spikes', st.spikes.over333 + ' / ' + st.spikes.over50 + ' / ' + st.spikes.over100);
    } else {
      set('fpsNow', '采样中…'); set('fpsAvg', '采样中…'); set('fpsLow1', '采样中…');
      set('p50', '—'); set('p95', '—'); set('p99', '—');
      set('spikes', perfSpikes.over333 + ' / ' + perfSpikes.over50 + ' / ' + perfSpikes.over100);
    }
    set('mode', PERF.fixed ? '【固定模式】阶梯停用, 参数锁定 (step ' + ps.qstep + ')' : '【自适应模式】阶梯 ' + ps.ladder + ' 运行中');
    if (perfPanelRefs.mode) perfPanelRefs.mode.style.color = PERF.fixed ? '#7ee787' : '#ffd76e';
    if (perfSession.state === 'recording') {
      set('session', '记录中 ' + perfSession.frames.length + ' 帧 / ' +
        ((performance.now() - perfSession.startPerfMs) / 1000).toFixed(1) + 's' +
        (performance.now() < perfWarmupUntil ? ' (热身中, 帧不计入)' : '') +
        (perfSession.truncated ? ' [已达上限截断]' : ''));
    } else if (perfSession.state === 'stopped' && perfSession.cachedStats) {
      var ss = perfSession.cachedStats;
      set('session', '已结束 ' + ss.frames + ' 帧, 平均 ' + perfFmt(ss.avgFps) + ' fps, 1%Low ' +
        perfFmt(ss.fpsLow1) + ' fps, P95 ' + perfFmt(ss.p95) + 'ms');
    } else set('session', '未开始 (点「开始时段」)');
    set('calls', ps.drawCalls === null ? 'n/a' : String(ps.drawCalls));
    set('tris', ps.triangles === null ? 'n/a' : String(ps.triangles));
    set('dpr', perfFmt(ps.pixRatio, 2) + (PERF.dprOverride ? ' (上限 ' + PERF.dprOverride + ')' : ' (设备 ' + perfFmt((window.devicePixelRatio || 1), 2) + ')'));
    set('qstep', 'step ' + ps.qstep + ' (' + ps.tier + ') · 阶梯 ' + ps.ladder + (PERF.bloomForcedOff ? ' · 辉光强制关' : ''));
    set('path', (ps.effectivePath === 'composer')
      ? 'composer · AA=composer samples=' + ps.samplesEffective + ' (画布AA 仅直接路径生效)'
      : 'direct · AA=画布 antialias (composer samples 不适用 n/a)');
    var L = ps.lights;
    set('lights', L.total + ' (点 ' + L.point + ' / 聚 ' + L.spot + ' / 方向 ' + L.dir + ' / 环境 ' + L.ambient + ' / 半球 ' + L.hemi + ')');
    set('meshes', ps.visibleMeshes === null ? 'n/a' : String(ps.visibleMeshes) + ' (视锥内)');
    set('gpu', ps.gpuMs === null ? ('n/a (' + (ps.gpuReason || ps.gpuState) + ')') : (perfFmt(ps.gpuMs, 2) + ' ms'));
    if (perfPanelCfgEl) {
      perfPanelCfgEl.textContent = '配置: ' + ps.exp + ' ' + ps.expLabel + ' · ' + (PERF.fixed ? '固定' : '自适应') +
        ' · 阶梯 ' + ps.ladder +
        ' · DPR ' + (PERF.dprOverride ? PERF.dprOverride : '跟随设备') +
        ' · 路径 ' + ps.effectivePath + ' · AA ' + ps.aaEffective +
        ' · samples(设置/生效) ' + ps.composerSamples + '/' + (ps.samplesEffective === null ? 'n/a' : ps.samplesEffective) +
        ' · 辉光 ' + (ps.bloom ? '开' : '关') +
        (PERF.csOverride !== null ? ' · ?cs=' + PERF.csOverride + ' (验证覆盖)' : '') +
        ' · envMode ' + (envMode ? '开' : '关');
    }
    if (perfPanelLogEl) {
      var lines = perfLadderLog.slice(-8).map(function (e) { return e.t + ' ' + e.text; });
      perfPanelLogEl.textContent = lines.length ? lines.join('\n') : '日志: (阶梯变化 / 实验切换记于此)';
    }
    var btns = perfPanelEl.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.textContent.length === 1 && 'ABCDEF'.indexOf(b.textContent) >= 0) {
        b.style.fontWeight = (b.textContent === PERF.exp) ? 'bold' : 'normal';
        b.style.borderColor = (b.textContent === PERF.exp) ? '#ffd76e' : '#555';
      }
    }
  }
  /* ---------------- PERF 对外快照 / 导出 ---------------- */
  function perfState() {
    var st = perfComputeStats();
    return {
      exp: PERF.exp, expLabel: PERF_EXP_DEFS[PERF.exp] ? PERF_EXP_DEFS[PERF.exp].label : PERF.exp,
      fixed: !!PERF.fixed, mode: PERF.fixed ? 'fixed' : 'adaptive', // PERF-R1b
      ladder: PERF.ladderVer, dprOverride: PERF.dprOverride, dprManual: PERF.dprManual,
      composerSamples: PERF.composerSamples, canvasAA: true,
      effectivePath: perfEffectivePath(),
      samplesEffective: (perfEffectivePath() === 'composer') ? PERF.composerSamples : null,
      aaEffective: (perfEffectivePath() === 'composer') ? ('composer-samples-' + PERF.composerSamples) : 'canvas-antialias',
      phase: perfCurrentPhase(),
      sessionState: perfSession.state,
      sessionFrames: perfSession.frames ? perfSession.frames.length : 0,
      bloomForcedOff: PERF.bloomForcedOff,
      pixRatio: pixRatio, qstep: Q.step, tier: Q.tier, qsteps: QSTEPS.length,
      bloom: !!(composer && Q.bloom), renderPath: perfLastInfo.renderPath,
      drawCalls: perfLastInfo.calls, triangles: perfLastInfo.triangles,
      lights: perfCountLights(), visibleMeshes: perfVisibleMeshes(),
      stats: st,
      spikes: { over333: perfSpikes.over333, over50: perfSpikes.over50, over100: perfSpikes.over100 },
      gpuMs: perfGpuLastMs, gpuState: perfGpuState, gpuReason: perfGpuReason,
      ladderLog: perfLadderLog.slice(-12)
    };
  }
  function perfExportData() {
    var d = perfState();
    d.tool = 'tanpai-perf-r1'; d.version = 'v1.24-perf-zone2'; // 分区紧包围盒修复版 (标题同步)
    d.zones = kmZoneState(); // 顶层直达, 免得只埋在 debugState 里被漏读
    d.scene = { mode: mode, focusTable: focusTable }; // 导出时刻场景 (configHistory 只是配置变更时快照)
    d.ts = new Date().toISOString();
    d.url = (typeof location !== 'undefined') ? location.href : '';
    d.note = '无头 SwiftShader 帧时不代表真机帧率; 帧率数字仅作功能验证, 不得作为真机结果引用。';
    /* PERF-R1b 导出增补: 设备环境 / 实际生效配置历史 / 时段统计 / 非有效区间 / 口径说明。
     * GPU 计时不可用时 gpuMs=null 并附 gpuReason, 不估算冒充实测。 */
    d.device = perfDeviceInfo();
    d.configHistory = perfConfigHistory.slice();
    d.currentConfig = perfConfigSnapshot('export', false);
    d.session = (perfSession.state === 'idle') ? null : {
      state: perfSession.state, startedAt: perfSession.startedAt, stoppedAt: perfSession.stoppedAt,
      configAtStart: perfSession.configAtStart, stats: perfSessionStats() };
    d.invalidIntervals = (perfSession.state === 'idle')
      ? perfInvalidIntervalsAll.slice() : perfSession.invalidIntervals.slice();
    d.warmup = { durationMs: PERF_WARMUP_MS, framesExcludedTotal: perfWarmupFramesTotal,
      active: performance.now() < perfWarmupUntil };
    d.phaseDefinitions = {
      loading: 'modelsState/envState/kmState/origDealerState 任一 loading',
      dealing: '任一桌 dealer.dealT>0 或 flyAnims 非空 (牌/筹码飞行代理信号, 含非发牌飞行)',
      switching: '距 setTableView/setLobbyView/env 接管 <1.5s, 或大厅自动行走目标存在',
      stable: '其余; 阶段在帧开始时刻采样, 近似代表刚结束的帧间隔' };
    d.ladderParams = { fixed: !!PERF.fixed, warmupMs: PERF_WARMUP_MS,
      severeStreakFrames: PERF_SEVERE_STREAK, severeCapMs: PERF_SEVERE_CAP_MS,
      note: '新阶梯阈值 (24/20ms、窗口60、封顶100ms、连续15帧>100ms快降) 均为待真机校准的初值' };
    try { d.debugState = debugState(); } catch (e) { d.debugState = null; }
    return d;
  }
  function perfDownloadJson() {
    var data = perfExportData();
    var txt = JSON.stringify(data, null, 2);
    try {
      var blob = new Blob([txt], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'perf-' + PERF.exp + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
      document.body.appendChild(a); a.click();
      setTimeout(function () { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) {} }, 1000);
    } catch (e) { console.warn('[PERF] export download failed', e); }
    return txt;
  }
  function perfSummary() {
    var ps = perfState(), st = ps.stats;
    var f = function (x, d) { return (x === null || x === undefined) ? 'n/a' : (+x).toFixed(d === undefined ? 1 : d); };
    return '摊牌 v1.24-perf · exp ' + ps.exp + ' (' + ps.expLabel + ', ' + (ps.fixed ? '固定模式' : '自适应') + ') · ' + new Date().toISOString() +
      ' | FPS 当前 ' + f(st ? st.fpsNow : null) + ' / 平均 ' + f(st ? st.fpsAvg : null) + ' / 1%Low ' + f(st ? st.fpsLow1 : null) +
      ' | P50 ' + (st && st.p50 !== null && st.p50 !== undefined ? f(st.p50) + 'ms' : 'n/a') +
      ' / P95 ' + (st && st.p95 !== null && st.p95 !== undefined ? f(st.p95) + 'ms' : 'n/a') +
      ' / P99 ' + (st && st.p99 !== null && st.p99 !== undefined ? f(st.p99) + 'ms' : 'n/a') +
      ' | 超帧 >33.3/' + ps.spikes.over333 + ' >50/' + ps.spikes.over50 + ' >100/' + ps.spikes.over100 +
      ' | Draw ' + (ps.drawCalls === null ? 'n/a' : ps.drawCalls) + ' · Tris ' + (ps.triangles === null ? 'n/a' : ps.triangles) +
      ' | DPR ' + f(ps.pixRatio, 2) + ' · 档 step ' + ps.qstep + '(' + ps.tier + ', 阶梯 ' + ps.ladder + ')' +
      ' · 路径 ' + ps.effectivePath + ' · AA ' + ps.aaEffective + ' · 辉光 ' + (ps.bloom ? '开' : '关') +
      ' · 灯 ' + ps.lights.total + ' · 可见网格 ' + (ps.visibleMeshes === null ? 'n/a' : ps.visibleMeshes) +
      ' · GPU ' + (ps.gpuMs === null ? 'n/a' : f(ps.gpuMs, 2) + 'ms');
  }
  function perfCopySummary() {
    var txt = perfSummary();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).catch(function () { perfCopyFallback(txt); });
      } else perfCopyFallback(txt);
    } catch (e) { perfCopyFallback(txt); }
    return txt;
  }
  function perfCopyFallback(txt) {
    try {
      var ta = document.createElement('textarea');
      ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0;';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    } catch (e) {}
  }
  perfApplyExperiment(PERF.expFromUrl, true); // PERF: URL 初始实验 (模块加载时, renderer 尚无, 只定表与参数)


  function tierName(step) { return step <= 0 ? 'high' : (step <= 3 ? 'mid' : 'low'); } // debugState 等旧口径兼容名
  function detectStep() {
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    if (dpr >= 2) return 0;  // Retina (iPad 全系) 直接全开起步, 不再按核数猜性能; 撑不住由阶梯先砍辉光/阴影
    if (dpr >= 1.25) return 2;
    return 3;                // DPR 1 设备像素比不绑定 (min(dpr,cap)=1), 只在阴影上留余量
  }
  function resetQualityStats() { frameAcc = 0; frameCnt = 0; goodWindows = 0; }
  function applyQuality() {
    var p = QSTEPS[Q.step]; if (!p || !renderer) return;
    Q.tier = tierName(Q.step);
    var dprDev = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    pixRatio = Math.min(PERF.dprOverride ? PERF.dprOverride : dprDev, p.pixCap); // PERF: ?dpr=/D实验/F默认1.5 覆盖设备 DPR
    if (renderer.setPixelRatio) renderer.setPixelRatio(pixRatio);
    try {
      if (dirLight && dirLight.shadow) {
        dirLight.castShadow = p.shadow > 0;
        if (p.shadow > 0 && dirLight.shadow.mapSize && dirLight.shadow.mapSize.set) {
          dirLight.shadow.mapSize.set(p.shadow, p.shadow);
          if (dirLight.shadow.map) { dirLight.shadow.map.dispose(); dirLight.shadow.map = null; }
        }
      }
    } catch (e) { /* 桩环境无阴影对象: 忽略 */ }
    Q.bloom = !!(p.bloom && composer && !PERF.bloomForcedOff); // PERF: E/F 强制关辉光
    if (composer) { // v3.3: 合成器像素比必须跟渲染器同步, 否则辉光路径按旧比例采样再缩放 = 全屏发软
      if (composer.setPixelRatio) { try { composer.setPixelRatio(pixRatio); } catch (e) {} }
      if (composer.setSize) { try { composer.setSize(renderer.domElement.clientWidth || 800, renderer.domElement.clientHeight || 600); } catch (e) {} }
    }
  }
  var SKIN = 0xf2c49b;
  var ROLE_COLORS = { gaojin: 0xd4af37, axing: 0x8e44ad, xiaodao: 0x16a085, shiyijian: 0x5b3a8e, chenjincheng: 0x8c2f39, qimeng: 0xc0272d, longwu: 0x2b2b30, sanshu: 0xe07b39, dajun: 0x3a4a5a, haitang: 0xe23b4e, azhen: 0x3f9e6b, fangzi: 0xd8d3c3, chouxiaochi: 0xf2f0eb, housaiyin: 0xe8e4da, huagulong: 0x5b7a4a, rumeng: 0x27435f };
  var CHIP_COLORS = [0xd4af37, 0xc0272d, 0x2456a6, 0xe8e6df];
  var GOLD = 0xc9a227;

  /* ---------------- 材质/纹理缓存 (避免重复生成) ---------------- */
  var matCache = {};
  function stdMat(key, params) {
    if (!matCache[key]) {
      if (params && params.envMapIntensity === undefined) params.envMapIntensity = (key === 'gold') ? 0.55 : 0.22; // v3: 环境反射强度统一口径 (截图校准: 0.4 时全场发白); 线三精修: 金饰单独提亮——0.22 下金属 0.85 的金读作哑光黄铜, 是全场「塑料感」来源之一, 0.55 后靠环境图出真金属高光
      matCache[key] = new THREE.MeshStandardMaterial(params);
    }
    return matCache[key];
  }
  function hexCss(n) { return '#' + ('000000' + (n >>> 0).toString(16)).slice(-6); }

  /* ---------------- 大厅碰撞 (防穿模): 圆形碰撞体推出 ---------------- */
  function addCollider(x, z, r) { colliders.push({ x: x, z: z, r: r }); }
  function pushOutOfColliders(p) {
    for (var i = 0; i < colliders.length; i++) {
      var c = colliders[i], dx = p.x - c.x, dz = p.z - c.z;
      var d2 = dx * dx + dz * dz;
      if (d2 < c.r * c.r) {
        var d = Math.sqrt(d2);
        if (d < 1e-5) { p.x = c.x + c.r; p.z = c.z; }
        else { p.x = c.x + dx / d * c.r; p.z = c.z + dz / d * c.r; }
      }
    }
  }
  function findNode(root, name) {
    var found = null;
    root.traverse(function (o) { if (!found && o.name === name) found = o; });
    return found;
  }
  function mkCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

  /* v3.3 清晰度: 各向异性过滤——台呢/地板/墙面这类大面积纹理在斜视角下被严重压缩,
   * 默认 anisotropy=1 时 mipmap 取样直接糊成一片, 这是与像素比并列的第二大软源。
   * 上限取设备真实能力 (桌面/iPad GPU 普遍 16), 桩环境无 capabilities 时回退 8 且不缓存。 */
  var _maxAniso = 0;
  function maxAniso() {
    if (_maxAniso) return _maxAniso;
    var m = 0;
    try { if (renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) m = renderer.capabilities.getMaxAnisotropy() || 0; } catch (e) {}
    if (!m) return 8;
    _maxAniso = Math.max(1, Math.min(m, 16));
    return _maxAniso;
  }
  function sharpTex(tex, cap) { if (tex) tex.anisotropy = Math.min(maxAniso(), cap || 16); return tex; }

  /* v3.5 全场锐度 (第三轮): 高频微颗粒层——在纹理原生分辨率上撒 1px 双向噪点。
   * 前两轮已解决渲染分辨率与牌面贴图, 但大面积场景纹理只有低频图案: 台呢的「细噪点」是在
   * 1024 逻辑坐标上画的 1.6px 点 (实际 3.2 设备 px 的中频色斑), 墙面是纯平涂, 地板 1024 摊 60m。
   * 画面里没有任何让眼睛对焦的高频信息, 技术上不糊、观感仍软。本层给每张大纹理补上
   * 「可见但不出戏」的织物/漆面/石材颗粒。调用前须把变换复位到原生像素 (setTransform(1,0,0,1,0,0))。 */
  function microGrain(g, w, h, seed, n, aW, aB) {
    var s = seed; function rnd() { s = (s * 16807) % 2147483647; return s / 2147483647; }
    for (var i = 0; i < n; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,' + (aW * (0.5 + rnd() * 0.5)).toFixed(3) + ')' : 'rgba(0,0,0,' + (aB * (0.5 + rnd() * 0.5)).toFixed(3) + ')';
      g.fillRect((rnd() * w) | 0, (rnd() * h) | 0, 1, 1);
    }
  }
  function weaveLayer(g, w, h, pitch, alpha) { // 十字编织纹: pattern 平铺细格, 只给台呢这类织物用
    if (!g.createPattern) return; // 桩环境无此 API 时跳过, 不许抛错中断场景构建
    var pc = mkCanvas(pitch, pitch), pg = pc.getContext('2d');
    pg.fillStyle = 'rgba(255,255,255,0.6)'; pg.fillRect(0, 0, pitch, 1); pg.fillRect(0, 0, 1, pitch);
    pg.fillStyle = 'rgba(0,0,0,0.45)'; pg.fillRect(0, pitch - 1, pitch, 1); pg.fillRect(pitch - 1, 0, 1, pitch);
    var pat = g.createPattern(pc, 'repeat');
    if (!pat) return;
    g.save(); g.globalAlpha = alpha; g.fillStyle = pat; g.fillRect(0, 0, w, h); g.restore();
  }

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
  function shadowDisc(r, opacity, seg) { // 假阴影: 黑色径向渐变 disc (线三第七轮: seg 可选, 默认 20)
    var m = new THREE.Mesh(new THREE.CircleGeometry(r, seg || 20),
      new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0x000000, transparent: true, opacity: opacity, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    return m;
  }

  var _marbleTex = null;
  function marbleTexture() { // 线三第二轮重做: 大块面 + 稀疏纹脉 + 色调压沉——旧版 96 条纹脉在 4x4 小砖平铺下满地碎纹, 底色又偏亮粉褐, 远看抢戏近看像印刷纸
    if (_marbleTex) return _marbleTex;
    var c = mkCanvas(2048, 2048), g = c.getContext('2d'); // 画布 2048 (下方按 1024 逻辑坐标绘制, scale 放大)
    g.scale(2, 2);
    g.fillStyle = '#130d0b'; g.fillRect(0, 0, 1024, 1024); // 色调压沉: 去掉旧底的红褐分量 (#1c100c -> #130d0b, 近中性深炭褐), 粉褐感的源头先断掉
    var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    /* 大块面 tonal: 10 团大半径低对比云斑 (深黑/暖褐/极淡灰) 先铺出石材的「块面呼吸」,
     * 让 512 大板内部不是死平色——这是近看有石材感、远看不碎的关键层。 */
    for (var b = 0; b < 10; b++) {
      var bx = rnd() * 1024, by = rnd() * 1024, br = 180 + rnd() * 320;
      var bg2 = g.createRadialGradient(bx, by, 10, bx, by, br);
      var btone = rnd();
      var bcol = btone < 0.45 ? '0,0,0' : (btone < 0.8 ? '62,42,30' : '96,84,72');
      bg2.addColorStop(0, 'rgba(' + bcol + ',' + (0.10 + rnd() * 0.10) + ')');
      bg2.addColorStop(1, 'rgba(' + bcol + ',0)');
      g.fillStyle = bg2;
      g.fillRect(bx - br, by - br, br * 2, br * 2);
    }
    /* 稀疏纹脉: 主脉仅 16 条 (旧 96), 长游走 + 低 alpha + 细线; 每条在 ±1024 偏移处复绘保证平铺接缝不断脉。
     * 支脉 10 条更淡更短, 只作主脉附近的伴生。金脉比例降到 0.18 且 alpha 再压, 免得满地金线抢戏。 */
    function vein(x, y, gold, main) {
      var steps = main ? (7 + (rnd() * 5 | 0)) : (3 + (rnd() * 3 | 0));
      var a0 = main ? (0.05 + rnd() * 0.07) : (0.03 + rnd() * 0.04);
      g.strokeStyle = gold ? 'rgba(198,152,58,' + a0 + ')' : 'rgba(214,196,172,' + a0 + ')';
      g.lineWidth = main ? (0.6 + rnd() * 1.0) : (0.5 + rnd() * 0.6);
      var pts = [[x, y]];
      for (var s = 0; s < steps; s++) { x += (rnd() - 0.5) * (main ? 260 : 150); y += (rnd() - 0.5) * (main ? 260 : 150); pts.push([x, y]); }
      for (var ox = -1024; ox <= 1024; ox += 1024) for (var oy = -1024; oy <= 1024; oy += 1024) {
        g.beginPath(); g.moveTo(pts[0][0] + ox, pts[0][1] + oy);
        for (var p = 1; p < pts.length; p++) g.lineTo(pts[p][0] + ox, pts[p][1] + oy);
        g.stroke();
      }
    }
    for (var i = 0; i < 16; i++) vein(rnd() * 1024, rnd() * 1024, rnd() < 0.18, true);
    for (var i2 = 0; i2 < 10; i2++) vein(rnd() * 1024, rnd() * 1024, false, false);
    for (var j = 0; j < 1400; j++) { // 细噪点减量 (旧 2600): 亮点是粉褐闪烁的帮凶
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.05)';
      g.fillRect(rnd() * 1024, rnd() * 1024, 1.6, 1.6);
    }
    /* 大板分缝: 512 一块 (旧 256)——配合 repeat 4, 单板约 7.5m, 是赌场大堂的整板石材尺度;
     * 缝更深更细, 金嵌线只在主缝一侧且 alpha 压到 0.12, 作暗线而非装饰线。 */
    g.strokeStyle = 'rgba(0,0,0,0.62)'; g.lineWidth = 2.5;
    for (var k = 0; k <= 2; k++) {
      g.beginPath(); g.moveTo(k * 512, 0); g.lineTo(k * 512, 1024); g.stroke();
      g.beginPath(); g.moveTo(0, k * 512); g.lineTo(1024, k * 512); g.stroke();
    }
    g.strokeStyle = 'rgba(201,162,39,0.12)'; g.lineWidth = 1;
    for (var k2 = 0; k2 <= 2; k2++) {
      g.beginPath(); g.moveTo(k2 * 512 + 3, 0); g.lineTo(k2 * 512 + 3, 1024); g.stroke();
    }
    g.save(); if (g.setTransform) g.setTransform(1, 0, 0, 1, 0, 0); // 原生分辨率石材颗粒 (近地面斜视角的对焦层); 白粒 alpha 0.04->0.028 压闪
    microGrain(g, 2048, 2048, 53, 26000, 0.028, 0.06);
    g.restore();
    _marbleTex = sharpTex(new THREE.CanvasTexture(c)); // 地板半径 30m 极斜视角: 各向异性是主药
    if (THREE.RepeatWrapping !== undefined) { _marbleTex.wrapS = THREE.RepeatWrapping; _marbleTex.wrapT = THREE.RepeatWrapping; if (_marbleTex.repeat) _marbleTex.repeat.set(4, 4); }
    return _marbleTex;
  }

  var _medallionTex = null;
  function medallionTexture() { // v3: 大厅地面中央徽章: 深红盘 + 双金环 + 回纹刻度 + 「摊牌」金字
    if (_medallionTex) return _medallionTex;
    var c = mkCanvas(512, 512), g = c.getContext('2d');
    g.fillStyle = '#2a0f13'; g.fillRect(0, 0, 512, 512);
    var rg = g.createRadialGradient(256, 256, 30, 256, 256, 256);
    rg.addColorStop(0, 'rgba(150,60,40,0.5)'); rg.addColorStop(1, 'rgba(0,0,0,0.4)');
    g.fillStyle = rg; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = '#c9a227'; g.lineWidth = 7;
    g.beginPath(); g.arc(256, 256, 238, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2.5; g.beginPath(); g.arc(256, 256, 218, 0, Math.PI * 2); g.stroke();
    g.save(); g.translate(256, 256);
    g.fillStyle = 'rgba(216,164,65,0.75)';
    for (var i = 0; i < 36; i++) {
      g.save(); g.rotate(i * Math.PI / 18); g.fillRect(-3, -206, 6, 20); g.restore();
    }
    g.restore();
    g.fillStyle = '#e8c766'; g.font = 'bold 128px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('摊牌', 256, 252);
    g.fillStyle = 'rgba(232,199,102,0.8)'; g.font = 'bold 25px sans-serif';
    g.fillText('T A N P A I', 256, 348);
    g.fillStyle = '#f5d76e'; g.font = '34px serif';
    g.fillText('♠', 256, 150);
    _medallionTex = sharpTex(new THREE.CanvasTexture(c), 8);
    return _medallionTex;
  }

  var _carpetTex = null;
  function carpetTexture() { // 酒红地毯: 边框金线 + 菱形纹
    if (_carpetTex) return _carpetTex;
    var c = mkCanvas(1024, 1024), g = c.getContext('2d'); // v3.3: 画布 512->1024 (下方按 512 坐标系绘制, scale 放大), 旧 512 铺满半径 4.3m 圆毯密度太低
    g.scale(2, 2);
    g.fillStyle = '#4c1822'; g.fillRect(0, 0, 512, 512); // 线三精修: 毯面压深 (旧值在桌光池下读作粉色圆垫), 边缘暗角同步加深拉层次
    var rg = g.createRadialGradient(256, 256, 40, 256, 256, 256);
    rg.addColorStop(0, 'rgba(255,120,120,0.10)'); rg.addColorStop(1, 'rgba(0,0,0,0.38)');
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
    g.save(); g.translate(256, 256); // v3: 菱形花砖点阵 (地毯织纹)
    g.fillStyle = 'rgba(216,164,65,0.13)';
    for (var gy = -3; gy <= 3; gy++) for (var gx = -3; gx <= 3; gx++) {
      if (Math.sqrt(gx * gx + gy * gy) > 3.4) continue;
      g.save(); g.translate(gx * 62, gy * 62); g.rotate(Math.PI / 4); g.fillRect(-7, -7, 14, 14); g.restore();
    }
    g.restore();
    var seed = 3; function rnd2() { seed = (seed * 48271) % 2147483647; return seed / 2147483647; }
    for (var j = 0; j < 1500; j++) {
      g.fillStyle = rnd2() < 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.06)';
      g.fillRect(rnd2() * 512, rnd2() * 512, 1.5, 1.5);
    }
    g.save(); if (g.setTransform) g.setTransform(1, 0, 0, 1, 0, 0); // v3.5: 原生分辨率毯面绒粒 (与台呢/地板同族处理)
    microGrain(g, 1024, 1024, 43, 40000, 0.04, 0.06);
    g.restore();
    _carpetTex = sharpTex(new THREE.CanvasTexture(c));
    return _carpetTex;
  }

  var _wallTex = null;
  function wallTexture() { // v1.13 深红墙板: 酒红竖向分板 + 暗金收边线 + 深色墙裙 (暖色电影感)
    if (_wallTex) return _wallTex;
    var c = mkCanvas(2048, 512), g = c.getContext('2d');
    var bg = g.createLinearGradient(0, 0, 0, 512);
    bg.addColorStop(0, '#3a181f'); bg.addColorStop(0.6, '#2a1116'); bg.addColorStop(1, '#1c0b0f');
    g.fillStyle = bg; g.fillRect(0, 0, 2048, 512);
    var lg = g.createLinearGradient(0, 0, 0, 512);
    lg.addColorStop(0, 'rgba(255,190,110,0.10)'); lg.addColorStop(0.55, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,0.35)');
    g.fillStyle = lg; g.fillRect(0, 0, 2048, 512);
    for (var x = 0; x <= 2048; x += 256) { // 分板金线与内框 (v3: 双层线框护墙板)
      g.fillStyle = 'rgba(216,164,65,0.55)'; g.fillRect(x - 2, 26, 4, 356);
      g.strokeStyle = 'rgba(216,164,65,0.30)'; g.lineWidth = 2;
      g.strokeRect(x + 26, 58, 204, 292);
      g.strokeStyle = 'rgba(255,220,170,0.10)';
      g.strokeRect(x + 38, 70, 180, 268);
      g.strokeStyle = 'rgba(255,220,170,0.05)';
      g.strokeRect(x + 52, 84, 152, 240);
    }
    g.fillStyle = 'rgba(216,164,65,0.38)'; g.fillRect(0, 118, 2048, 3); // v3: 上部横贯金线 (腰线之上第二道)
    g.fillStyle = 'rgba(216,164,65,0.18)'; g.fillRect(0, 127, 2048, 2);
    g.fillStyle = '#120709'; g.fillRect(0, 396, 2048, 116); // 墙裙
    g.fillStyle = 'rgba(216,164,65,0.7)'; g.fillRect(0, 392, 2048, 4);
    g.fillStyle = 'rgba(216,164,65,0.35)'; g.fillRect(0, 26, 2048, 3);
    /* v3.5: 漆面颗粒 + 竖向细纹 + 金线描边。此前墙板是纯平涂渐变, 中距离没有任何细节落点;
     * 竖纹模拟刷漆/壁布的纵向肌理 (低对比, 只在近处可辨), 描边给金线一明一暗两条 1px 邻线,
     * 让平面线条读作有厚度的镶嵌条。 */
    var wseed = 37; function wrnd() { wseed = (wseed * 16807) % 2147483647; return wseed / 2147483647; }
    for (var wst = 0; wst < 300; wst++) { // 竖向细纹: 短促、断续, 避开墙裙
      var wx = wrnd() * 2048, wy = wrnd() * 350, wl = 24 + wrnd() * 130;
      g.fillStyle = wrnd() < 0.5 ? 'rgba(255,205,160,' + (0.02 + wrnd() * 0.03) + ')' : 'rgba(0,0,0,' + (0.03 + wrnd() * 0.04) + ')';
      g.fillRect(wx, wy, 1, wl);
    }
    for (var bx = 0; bx <= 2048; bx += 256) { // 分板金线的明暗邻线 (左亮右暗, 假倒角)
      g.fillStyle = 'rgba(255,238,200,0.16)'; g.fillRect(bx - 3, 26, 1, 356);
      g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(bx + 2, 26, 1, 356);
    }
    g.fillStyle = 'rgba(255,238,200,0.14)'; g.fillRect(0, 390, 2048, 1); // 墙裙金线同理
    g.fillStyle = 'rgba(0,0,0,0.42)'; g.fillRect(0, 397, 2048, 1);
    microGrain(g, 2048, 512, 41, 18000, 0.028, 0.042);
    _wallTex = sharpTex(new THREE.CanvasTexture(c));
    /* v3.3: 墙面圆柱周长约 170m, 单张 2048 贴图整圈只摊到约 12px/m 是墙面发糊的根源;
     * 水平重复 8 次 (分板图案在 256px 边界无缝衔接) 后约 96px/m, 单块墙板约 2.7m 宽, 比例也更真实 */
    if (THREE.RepeatWrapping !== undefined) { _wallTex.wrapS = THREE.RepeatWrapping; if (_wallTex.repeat) _wallTex.repeat.set(8, 1); }
    return _wallTex;
  }

  var _columnTex = null;
  function columnTexture() { // 线三精修: 柱身凹槽纹 (竖向明暗槽线 + 石材颗粒)——旧柱身是纯色平涂, 大厅中距离只剩一根根色块; 槽纹靠贴图+bump 出纵深, 零几何成本
    if (_columnTex) return _columnTex;
    var c = mkCanvas(256, 256), g = c.getContext('2d');
    g.fillStyle = '#4a2b1e'; g.fillRect(0, 0, 256, 256);
    for (var x = 0; x < 256; x += 32) { // 每槽: 左暗线 + 中高光 + 右暗线, 读作半圆凹槽
      var gr = g.createLinearGradient(x, 0, x + 32, 0);
      gr.addColorStop(0, 'rgba(0,0,0,0.42)'); gr.addColorStop(0.38, 'rgba(255,205,150,0.13)');
      gr.addColorStop(0.62, 'rgba(255,205,150,0.05)'); gr.addColorStop(1, 'rgba(0,0,0,0.42)');
      g.fillStyle = gr; g.fillRect(x, 0, 32, 256);
    }
    microGrain(g, 256, 256, 67, 2600, 0.03, 0.05);
    _columnTex = sharpTex(new THREE.CanvasTexture(c), 8);
    if (THREE.RepeatWrapping !== undefined) { _columnTex.wrapS = THREE.RepeatWrapping; _columnTex.wrapT = THREE.RepeatWrapping; if (_columnTex.repeat) _columnTex.repeat.set(3, 2); }
    return _columnTex;
  }

  var _feltTex = null;
  function feltTexture() { // v1.13 墨绿台呢: 深绿径向 + 细噪点 + 白色分区线 (下注圈/公共牌区框/座位刻度) + 淡金菱纹圈
    if (_feltTex) return _feltTex;
    var c = mkCanvas(2048, 2048), g = c.getContext('2d'); // v3.3: 画布 1024->2048 (下方按 1024 坐标系绘制, scale 放大), 台呢是画面主体, 密度翻倍
    g.scale(2, 2);
    var rg = g.createRadialGradient(512, 512, 60, 512, 512, 512);
    rg.addColorStop(0, '#1a4f34'); rg.addColorStop(0.62, '#123f27'); rg.addColorStop(1, '#082416'); // 线三第二轮再压一档 (第一轮 #21603f 系仍被入座曝光洗浅): 三个色标各降约 20% 明度, 中心仍留可读的墨绿而非黑绿, 白分区线/金环对比进一步立住
    g.fillStyle = rg; g.fillRect(0, 0, 1024, 1024);
    var seed = 11; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 5200; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.028)' : 'rgba(0,0,0,0.05)';
      g.fillRect(rnd() * 1024, rnd() * 1024, 1.6, 1.6);
    }
    g.strokeStyle = 'rgba(216,164,65,0.8)'; g.lineWidth = 7;
    g.beginPath(); g.arc(512, 512, 478, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2.5;
    g.beginPath(); g.arc(512, 512, 452, 0, Math.PI * 2); g.stroke();
    /* 白色分区线 (原创适配圆桌的印线布局): 下注圈 + 中央公共牌区框 + 座位区刻度 */
    g.strokeStyle = 'rgba(245,242,230,0.62)'; g.lineWidth = 6;
    g.beginPath(); g.arc(512, 512, 392, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 3; g.strokeStyle = 'rgba(245,242,230,0.4)';
    g.beginPath(); g.arc(512, 512, 372, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(245,242,230,0.55)'; g.lineWidth = 5;
    roundRectPath(g, 512 - 300, 512 - 108, 600, 216, 26); g.stroke();
    g.lineWidth = 2.5; g.strokeStyle = 'rgba(245,242,230,0.30)';
    roundRectPath(g, 512 - 282, 512 - 92, 564, 184, 20); g.stroke();
    g.strokeStyle = 'rgba(245,242,230,0.4)'; g.lineWidth = 6; // 座位区径向刻度 (每 60° 一道)
    for (var tk = 0; tk < 6; tk++) {
      var ta = tk * Math.PI / 3 + Math.PI / 6;
      g.beginPath();
      g.moveTo(512 + Math.cos(ta) * 404, 512 + Math.sin(ta) * 404);
      g.lineTo(512 + Math.cos(ta) * 442, 512 + Math.sin(ta) * 442);
      g.stroke();
    }
    g.save(); g.translate(512, 512); // 菱形花纹圈 (移到下注圈外侧, 降低存在感)
    g.fillStyle = 'rgba(245,215,110,0.34)';
    for (var d = 0; d < 36; d++) {
      g.save(); g.rotate(d * Math.PI / 18); g.translate(0, -424);
      g.rotate(Math.PI / 4); g.fillRect(-6, -6, 12, 12); g.restore();
    }
    g.restore();
    /* v3 台呢细化: 细绒短划 + 菱格暗纹水印 + 中央金字印花 */
    g.strokeStyle = 'rgba(255,255,255,0.035)'; g.lineWidth = 1.4;
    for (var fg = 0; fg < 700; fg++) {
      var fx = rnd() * 1024, fy = rnd() * 1024;
      g.beginPath(); g.moveTo(fx, fy); g.lineTo(fx + 5 + rnd() * 7, fy + (rnd() - 0.5) * 3); g.stroke();
    }
    g.save(); g.translate(512, 512); g.rotate(Math.PI / 4);
    g.strokeStyle = 'rgba(245,215,110,0.05)'; g.lineWidth = 2;
    for (var lat = -512; lat <= 512; lat += 46) {
      g.beginPath(); g.moveTo(lat, -560); g.lineTo(lat, 560); g.stroke();
      g.beginPath(); g.moveTo(-560, lat); g.lineTo(560, lat); g.stroke();
    }
    g.restore();
    g.beginPath(); g.arc(512, 512, 128, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(245,215,110,0.16)'; g.lineWidth = 3; g.stroke();
    g.fillStyle = 'rgba(245,215,110,0.13)'; // 中央淡金印花 (多被公共牌遮住, 只作氛围)
    g.font = 'bold 92px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('摊牌', 512, 518);
    /* 线三第三轮: 台呢功能印字——旧版只有线没有字, 近景看不出分区语义。补公共牌框上沿
     * 「公 共 牌 区」与下注圈下弧「下 注 区 · BETTING LINE」两处低对比印字 (织纹层会盖在字上, 如真实台呢印花)。 */
    g.fillStyle = 'rgba(245,242,230,0.34)';
    g.font = 'bold 25px sans-serif';
    g.fillText('公 共 牌 区', 512, 512 - 132);
    g.font = 'bold 21px sans-serif'; g.fillStyle = 'rgba(245,242,230,0.28)';
    g.fillText('下 注 区 · B E T T I N G   L I N E', 512, 512 + 344);
    /* v3.5: 原生分辨率织物层——3px 十字编织格 + 7 万颗 1px 绒粒。此前的噪点画在逻辑坐标上,
     * 颗粒是 3.2 设备 px 的色斑, 中距离只剩低频起伏; 这一层才是眼睛能对焦的台呢质地。 */
    g.save(); if (g.setTransform) g.setTransform(1, 0, 0, 1, 0, 0);
    weaveLayer(g, 2048, 2048, 3, 0.075); // 线三精修: 编织格 alpha 0.05->0.075, 近看桌面时织纹要能被眼睛抓到 (bumpMap 同步放大起伏)
    microGrain(g, 2048, 2048, 23, 70000, 0.055, 0.07);
    g.restore();
    _feltTex = sharpTex(new THREE.CanvasTexture(c)); // 桌面全程斜视角: 各向异性开满, 分区线/菱纹不再被 mipmap 抹糊
    return _feltTex;
  }

  var _woodTex = null;
  function greekKeyBand(g, x0, y0, unit, n, color, lw) { // 回纹 (希腊钥匙纹) 一行: 单元螺旋方纹横向衔接
    g.strokeStyle = color; g.lineWidth = lw; g.lineCap = 'square';
    var u = unit, h = unit * 1.25;
    g.beginPath(); g.moveTo(x0, y0 + h); g.lineTo(x0 + n * u, y0 + h); g.stroke(); // 底部衔接线
    for (var i = 0; i < n; i++) {
      var x = x0 + i * u;
      g.beginPath();
      g.moveTo(x, y0 + h);
      g.lineTo(x, y0 + u * 0.18);
      g.lineTo(x + u * 0.82, y0 + u * 0.18);
      g.lineTo(x + u * 0.82, y0 + u * 0.78);
      g.lineTo(x + u * 0.3, y0 + u * 0.78);
      g.lineTo(x + u * 0.3, y0 + u * 0.44);
      g.lineTo(x + u * 0.58, y0 + u * 0.44);
      g.stroke();
    }
  }
  function woodTexture() { // v3 桌沿: 深胡桃木 (1024 宽, 木纹加密) + 中段回纹金带 (单元加密)
    if (_woodTex) return _woodTex;
    var c = mkCanvas(2048, 512), g = c.getContext('2d'); // v3.5: 画布 1024x256->2048x512 超采样 (下方按 1024x256 逻辑坐标绘制)
    g.scale(2, 2);
    g.fillStyle = '#43301d'; g.fillRect(0, 0, 1024, 256);
    var seed = 5; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 170; i++) { // v3.5: 木纹线 78->170 条、线宽 0.8-3.2 收细到 0.5-1.8 (纹路尺度收细一档)
      var y = rnd() * 256;
      g.strokeStyle = rnd() < 0.6 ? 'rgba(20,10,4,' + (0.12 + rnd() * 0.22) + ')' : 'rgba(214,164,96,' + (0.06 + rnd() * 0.12) + ')';
      g.lineWidth = 0.5 + rnd() * 1.3;
      g.beginPath(); g.moveTo(0, y);
      g.bezierCurveTo(300, y + (rnd() - 0.5) * 14, 680, y + (rnd() - 0.5) * 14, 1024, y);
      g.stroke();
    }
    for (var pr = 0; pr < 2400; pr++) { // v3.5: 木材毛孔——沿纹理方向的 1px 短划, 深浅两色, 是近看桌沿时的对焦细节
      var px = rnd() * 1024, py = rnd() * 256, pl = 2 + rnd() * 5;
      g.fillStyle = rnd() < 0.7 ? 'rgba(15,7,3,' + (0.05 + rnd() * 0.07) + ')' : 'rgba(230,180,110,' + (0.03 + rnd() * 0.04) + ')';
      g.fillRect(px, py, pl, 0.8);
    }
    /* 回纹带: 深色衬底 + 金色回纹 (单元 26px 加密) + 上下金线 (带高 96px, 居中) */
    g.fillStyle = 'rgba(16,8,4,0.55)'; g.fillRect(0, 82, 1024, 96);
    greekKeyBand(g, 0, 90, 26, 40, 'rgba(226,178,80,0.95)', 5);
    g.fillStyle = 'rgba(226,178,80,0.8)'; g.fillRect(0, 76, 1024, 5);
    g.fillRect(0, 180, 1024, 5);
    g.fillStyle = 'rgba(201,162,39,0.55)'; g.fillRect(0, 8, 1024, 5);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 236, 1024, 20);
    var tex = sharpTex(new THREE.CanvasTexture(c));
    if (tex.wrapS !== undefined && THREE.RepeatWrapping !== undefined) { tex.wrapS = THREE.RepeatWrapping; if (tex.repeat && tex.repeat.set) tex.repeat.set(2, 1); }
    _woodTex = tex;
    return _woodTex;
  }

  var texCache = {};
  function cardAlphaTexture() { // v3: 圆角 alpha (白=不透明), 牌面/牌背共用, alphaTest 切角出圆角
    if (texCache.cardAlpha) return texCache.cardAlpha;
    var c = mkCanvas(512, 768), g = c.getContext('2d'); // v3.4: 512x768 超采样 (逻辑坐标仍 256x384), 圆角边缘不再发毛
    g.scale(2, 2);
    g.fillStyle = '#000'; g.fillRect(0, 0, 256, 384);
    g.fillStyle = '#fff';
    roundRectPath(g, 3, 3, 250, 378, 24); g.fill();
    var tex = new THREE.CanvasTexture(c);
    texCache.cardAlpha = tex;
    return tex;
  }
  function cardBackTexture() { // v3 牌背: 深红渐变 + 金色菱格 + 回纹边 + 中央「摊牌」金徽 (与品牌一致)
    if (texCache.back) return texCache.back;
    var c = mkCanvas(512, 768), g = c.getContext('2d'); // v3.4: 512x768 超采样 (逻辑坐标仍 256x384)
    g.scale(2, 2);
    g.save(); roundRectPath(g, 2, 2, 252, 380, 24); g.clip();
    var lg = g.createLinearGradient(0, 0, 256, 384);
    lg.addColorStop(0, '#932636'); lg.addColorStop(0.5, '#701424'); lg.addColorStop(1, '#520d1b');
    g.fillStyle = lg; g.fillRect(0, 0, 256, 384);
    g.save(); g.beginPath(); g.rect(30, 30, 196, 324); g.clip();
    g.strokeStyle = 'rgba(201,162,39,0.30)'; g.lineWidth = 2;
    for (var i = -8; i < 16; i++) {
      g.beginPath(); g.moveTo(i * 32, 0); g.lineTo(i * 32 + 192, 384); g.stroke();
      g.beginPath(); g.moveTo(i * 32 + 192, 0); g.lineTo(i * 32, 384); g.stroke();
    }
    g.restore();
    g.strokeStyle = '#c9a227'; g.lineWidth = 5; roundRectPath(g, 13, 13, 230, 358, 18); g.stroke();
    g.lineWidth = 1.6; roundRectPath(g, 23, 23, 210, 338, 13); g.stroke();
    greekKeyBand(g, 34, 40, 11, 17, 'rgba(245,215,110,0.65)', 1.6);
    greekKeyBand(g, 34, 332, 11, 17, 'rgba(245,215,110,0.65)', 1.6);
    g.beginPath(); g.arc(128, 192, 62, 0, Math.PI * 2);
    g.fillStyle = 'rgba(16,5,8,0.55)'; g.fill();
    g.strokeStyle = '#f5d76e'; g.lineWidth = 3; g.stroke();
    g.lineWidth = 1.2; g.beginPath(); g.arc(128, 192, 53, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#f5d76e'; g.font = '30px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('♠', 128, 148);
    g.font = 'bold 44px sans-serif';
    g.fillText('摊牌', 128, 198);
    g.fillStyle = 'rgba(245,215,110,0.85)'; g.font = 'bold 15px sans-serif';
    g.fillText('T A N P A I', 128, 240);
    g.restore();
    var tex = new THREE.CanvasTexture(c);
    tex.anisotropy = Math.min(maxAniso(), 8); // v3.4: 牌背此前无各向异性, 桌面斜视角发糊, 与牌面对齐
    texCache.back = tex;
    return tex;
  }
  var PIP_LAYOUTS = { // 标准点数布局 (相对坐标, 第 3 元 'i' = 倒置)
    2: [[.5, .19], [.5, .81, 1]],
    3: [[.5, .19], [.5, .5], [.5, .81, 1]],
    4: [[.31, .19], [.69, .19], [.31, .81, 1], [.69, .81, 1]],
    5: [[.31, .19], [.69, .19], [.5, .5], [.31, .81, 1], [.69, .81, 1]],
    6: [[.31, .19], [.69, .19], [.31, .5], [.69, .5], [.31, .81, 1], [.69, .81, 1]],
    7: [[.31, .19], [.69, .19], [.5, .345], [.31, .5], [.69, .5], [.31, .81, 1], [.69, .81, 1]],
    8: [[.31, .19], [.69, .19], [.5, .345], [.31, .5], [.69, .5], [.5, .655, 1], [.31, .81, 1], [.69, .81, 1]],
    9: [[.31, .19], [.69, .19], [.31, .415], [.69, .415], [.5, .5], [.31, .585, 1], [.69, .585, 1], [.31, .81, 1], [.69, .81, 1]],
    10: [[.31, .19], [.69, .19], [.5, .30], [.31, .415], [.69, .415], [.31, .585, 1], [.69, .585, 1], [.5, .70, 1], [.31, .81, 1], [.69, .81, 1]]
  };
  function drawSuitPip(g, suit, x, y, size, color, inverted) {
    g.save();
    g.translate(x, y);
    if (inverted) g.rotate(Math.PI);
    g.fillStyle = color; g.font = size + 'px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(suit, 0, size * 0.04);
    g.restore();
  }
  function drawCourt(g, rank, suit, color) { // v3: J/Q/K 风格化人头 (扁平矢量: 王冠/头/礼袍/花色徽, 程序绘制无外部图)
    var cx = 128;
    var robeA = rank === 13 ? '#8c2434' : (rank === 12 ? '#4b3070' : '#175d63');
    var robeB = rank === 13 ? '#c9a227' : (rank === 12 ? '#c9a227' : '#d8d3c3');
    g.save(); roundRectPath(g, 52, 84, 152, 216, 10); g.clip();
    g.fillStyle = 'rgba(24,20,28,0.08)'; g.fillRect(52, 84, 152, 216);
    // 礼袍 (左右双色对襟)
    g.beginPath();
    g.moveTo(cx - 52, 300); g.lineTo(cx - 40, 196); g.quadraticCurveTo(cx, 178, cx + 40, 196); g.lineTo(cx + 52, 300); g.closePath();
    g.fillStyle = robeA; g.fill();
    g.beginPath();
    g.moveTo(cx, 182); g.lineTo(cx + 40, 196); g.lineTo(cx + 52, 300); g.lineTo(cx, 300); g.closePath();
    g.fillStyle = robeB; g.globalAlpha = 0.85; g.fill(); g.globalAlpha = 1;
    // 领口 (奶油色 V 领)
    g.beginPath(); g.moveTo(cx - 17, 188); g.lineTo(cx, 214); g.lineTo(cx + 17, 188); g.lineTo(cx + 9, 184); g.lineTo(cx, 200); g.lineTo(cx - 9, 184); g.closePath();
    g.fillStyle = '#f3ead2'; g.fill();
    // 头
    g.beginPath(); g.arc(cx, 148, 27, 0, Math.PI * 2); g.fillStyle = '#f2c49b'; g.fill();
    g.strokeStyle = 'rgba(60,30,20,0.35)'; g.lineWidth = 2; g.stroke();
    if (rank === 12) { // Q: 两侧垂发
      g.fillStyle = '#5a3a22';
      g.beginPath(); g.arc(cx - 27, 168, 9, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(cx + 27, 168, 9, 0, Math.PI * 2); g.fill();
    }
    if (rank === 13) { // K: 胡须
      g.beginPath(); g.arc(cx, 166, 15, 0, Math.PI); g.fillStyle = '#cfc8ba'; g.fill();
    }
    // 眼睛/嘴 (简笔)
    g.fillStyle = '#33231c';
    g.beginPath(); g.arc(cx - 9, 146, 2.6, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(cx + 9, 146, 2.6, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#8a4b38'; g.lineWidth = 2;
    g.beginPath(); g.arc(cx, 156, 6, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    // 头饰: K 高冠 / Q 珠冠 / J 软帽
    if (rank === 11) {
      g.beginPath(); g.arc(cx, 128, 28, Math.PI, Math.PI * 2); g.fillStyle = '#175d63'; g.fill();
      g.fillRect(cx - 28, 124, 56, 7); g.fillStyle = '#0f4046'; g.fillRect(cx - 28, 124, 56, 7);
      g.strokeStyle = '#c9a227'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(cx + 18, 112); g.quadraticCurveTo(cx + 34, 92, cx + 26, 82); g.stroke();
      g.beginPath(); g.arc(cx + 26, 80, 4, 0, Math.PI * 2); g.fillStyle = '#c9a227'; g.fill();
    } else {
      var crownCol = '#d4af37', baseY = rank === 13 ? 118 : 122, topY = rank === 13 ? 88 : 98;
      g.beginPath();
      g.moveTo(cx - 26, baseY); g.lineTo(cx - 26, topY + 12); g.lineTo(cx - 13, topY + 2); g.lineTo(cx, topY + 12);
      g.lineTo(cx + 13, topY + 2); g.lineTo(cx + 26, topY + 12); g.lineTo(cx + 26, baseY); g.closePath();
      g.fillStyle = crownCol; g.fill();
      g.strokeStyle = 'rgba(90,60,10,0.5)'; g.lineWidth = 1.6; g.stroke();
      g.fillStyle = '#fff2c8';
      [-19, 0, 19].forEach(function (dx) { g.beginPath(); g.arc(cx + dx, topY + 3, 3.4, 0, Math.PI * 2); g.fill(); });
      g.fillStyle = color; g.beginPath(); g.arc(cx, baseY - 7, 4.6, 0, Math.PI * 2); g.fill();
    }
    // 胸前花色徽 + (K/J) 权杖线
    drawSuitPip(g, suit, cx, 252, 46, rank === 12 ? '#f5d76e' : color, false);
    if (rank !== 12) {
      g.strokeStyle = '#c9a227'; g.lineWidth = 5;
      g.beginPath(); g.moveTo(cx + 44, 288); g.lineTo(cx + 58, 208); g.stroke();
      g.beginPath(); g.arc(cx + 59, 202, 6, 0, Math.PI * 2); g.fillStyle = '#c9a227'; g.fill();
    }
    g.restore();
    g.strokeStyle = 'rgba(120,100,60,0.55)'; g.lineWidth = 2.5; roundRectPath(g, 52, 84, 152, 216, 10); g.stroke();
  }
  function cardTexture(card, hi) {
    var key = card ? (hi ? 'H' : 'S') + card.id : 'back';
    if (texCache[key]) return texCache[key];
    if (!card) return cardBackTexture();
    /* v3.4: 贴图超采样 — 旧 256x384 在 iPad 上前景牌显示约 310~500 设备像素宽, 贴图被放大 1.2~2 倍必然发软。
     * 逻辑画布仍按 256x384 坐标绘制, 靠 ctx.scale 放大实际像素: 桌面牌 2x = 512x768, 前景扇牌 3x = 768x1152。 */
    var TS = hi ? 3 : 2;
    var c = mkCanvas(256 * TS, 384 * TS), g = c.getContext('2d');
    g.scale(TS, TS);
    g.save(); roundRectPath(g, 2, 2, 252, 380, 24); g.clip();
    var lg = g.createLinearGradient(0, 0, 0, 384);
    lg.addColorStop(0, '#ffffff'); lg.addColorStop(1, '#efe9d8');
    g.fillStyle = lg; g.fillRect(0, 0, 256, 384);
    var red = card.suit === 'h' || card.suit === 'd';
    var suit = { s: '♠', h: '♥', d: '♦', c: '♣' }[card.suit];
    var rank = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[card.rank] || String(card.rank);
    var color = red ? '#c0272d' : '#232026';
    function corner() { // 角标: 点数 + 小花色 (左上原位, 右下旋转 180° 复用)
      g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      g.font = 'bold 37px sans-serif'; g.fillText(rank, 25, 40);
      g.font = '30px sans-serif'; g.fillText(suit, 25, 72);
    }
    corner();
    g.save(); g.translate(256, 384); g.rotate(Math.PI); corner(); g.restore();
    if (card.rank >= 11 && card.rank <= 13) drawCourt(g, card.rank, suit, color);
    else if (card.rank === 14) {
      g.strokeStyle = 'rgba(201,162,39,0.65)'; g.lineWidth = 2.5;
      g.beginPath(); g.arc(128, 196, 74, 0, Math.PI * 2); g.stroke();
      g.lineWidth = 1.2; g.beginPath(); g.arc(128, 196, 64, 0, Math.PI * 2); g.stroke();
      drawSuitPip(g, suit, 128, 192, 150, color, false);
    } else {
      var layout = PIP_LAYOUTS[card.rank] || [];
      for (var pi = 0; pi < layout.length; pi++) {
        drawSuitPip(g, suit, layout[pi][0] * 256, layout[pi][1] * 384, 47, color, !!layout[pi][2]);
      }
    }
    g.restore();
    g.strokeStyle = 'rgba(140,130,110,0.8)'; g.lineWidth = 3; roundRectPath(g, 3, 3, 250, 378, 23); g.stroke();
    g.strokeStyle = 'rgba(201,162,39,0.45)'; g.lineWidth = 1.4; roundRectPath(g, 9, 9, 238, 366, 19); g.stroke();
    var tex = new THREE.CanvasTexture(c);
    tex.anisotropy = Math.min(maxAniso(), 8); // v3.3: 桌面上的牌是斜视角, 4->设备上限(封顶 8)
    texCache[key] = tex;
    return tex;
  }

  var CHIP_DENOMS = { 0xd4af37: '100', 0xc0272d: '25', 0x2456a6: '10', 0xe8e6df: '5' }; // v3: 筹码面额 (按 BB 档位色)
  function chipTopTexture(color) { // v3 筹码顶面: 色环 + 白齿 + 环纹点阵 + 中央面额数字
    var key = 'chipTop' + color;
    if (texCache[key]) return texCache[key];
    var c = mkCanvas(256, 256), g = c.getContext('2d');
    g.fillStyle = hexCss(color); g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#f4f1e6';
    for (var i = 0; i < 6; i++) {
      g.save(); g.translate(128, 128); g.rotate(i * Math.PI / 3);
      g.fillRect(-17, -124, 34, 38); g.restore();
    }
    g.beginPath(); g.arc(128, 128, 86, 0, Math.PI * 2);
    g.fillStyle = hexCss(color); g.fill();
    g.lineWidth = 5; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.stroke();
    g.lineWidth = 2; g.beginPath(); g.arc(128, 128, 74, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.55)';
    for (var d = 0; d < 12; d++) { // 面额环纹: 内圈小点阵
      var da = d / 12 * Math.PI * 2;
      g.beginPath(); g.arc(128 + Math.cos(da) * 63, 128 + Math.sin(da) * 63, 4.5, 0, Math.PI * 2); g.fill();
    }
    g.beginPath(); g.arc(128, 128, 50, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255,255,255,0.14)'; g.fill();
    var denom = CHIP_DENOMS[color] || '25';
    var darkText = color === 0xe8e6df || color === 0xd4af37;
    g.fillStyle = darkText ? '#3a2c10' : '#ffffff';
    g.font = 'bold ' + (denom.length > 2 ? 52 : 62) + 'px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(denom, 128, 122);
    g.font = 'bold 21px sans-serif'; g.globalAlpha = 0.85;
    g.fillText('BB', 128, 158);
    g.globalAlpha = 1;
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }
  function chipSideTexture(color) { // 线三第三轮: 筹码侧面按色烘焙——旧版全色共用一张灰底齿纹, 近景侧面读不出档位;
    // 新版: 本色底 + 白边齿 + 齿间面额数字 (一圈 6 处, 与顶面 6 齿对位), 近景侧着看也能读出面额
    var key = 'chipSide' + color;
    if (texCache[key]) return texCache[key];
    var c = mkCanvas(512, 64), g = c.getContext('2d');
    g.fillStyle = hexCss(color); g.fillRect(0, 0, 512, 64);
    g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(0, 26, 512, 12); // 中腰暗带: 数字压在带上更醒目
    g.fillStyle = '#f4f1e6';
    for (var i = 0; i < 3; i++) g.fillRect(i * 170 + 58, 0, 54, 64); // 每 tile 3 齿, repeat 2 -> 一圈 6 齿
    g.fillStyle = 'rgba(201,162,39,0.85)'; g.fillRect(0, 3, 512, 3); g.fillRect(0, 58, 512, 3);
    var denom = CHIP_DENOMS[color] || '25';
    var darkText = color === 0xe8e6df || color === 0xd4af37;
    g.fillStyle = darkText ? '#3a2c10' : '#ffffff';
    g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (var d = 0; d < 3; d++) g.fillText(denom, d * 170 + 28, 33);
    var tex = new THREE.CanvasTexture(c);
    if (THREE.RepeatWrapping !== undefined) tex.wrapS = THREE.RepeatWrapping;
    if (tex.repeat && tex.repeat.set) tex.repeat.set(2, 1);
    texCache[key] = tex;
    return tex;
  }
  function chipMats(color) { // [侧面, 顶面, 底面] — CylinderGeometry 材质组顺序
    var key = 'chipMats' + color;
    if (matCache[key]) return matCache[key];
    var side = new THREE.MeshStandardMaterial({ map: chipSideTexture(color), roughness: 0.42, envMapIntensity: 0.5 }); // 线三第三轮: 侧面贴图已烘焙本色, 材质不再叠色
    var top = new THREE.MeshStandardMaterial({ map: chipTopTexture(color), roughness: 0.34, envMapIntensity: 0.6 });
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
    var c = mkCanvas(512, 128); // v3.4: 512x128 超采样 (逻辑坐标仍 256x64), 名牌文字常驻近景, 旧 256 宽约 1:1 显示偏软
    var g = c.getContext('2d');
    g.scale(2, 2);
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
    // v3: 纸芯略小于牌面, 正/背两张全幅牌面以圆角 alpha 切角 — 牌有厚度也有圆角
    var box = new THREE.Mesh(new THREE.BoxGeometry(0.338, 0.016, 0.478),
      stdMat('cardBody', { color: 0xf2f0e6, roughness: 0.42 }));
    box.castShadow = true;
    grp.add(box);
    var face = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.5),
      new THREE.MeshStandardMaterial({ map: cardTexture(card), alphaMap: cardAlphaTexture(), alphaTest: 0.5, side: THREE.FrontSide, roughness: 0.32, envMapIntensity: 0.45 }));
    face.rotation.x = -Math.PI / 2; face.position.y = 0.0095;
    grp.add(face);
    var back = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.5),
      new THREE.MeshStandardMaterial({ map: cardBackTexture(), alphaMap: cardAlphaTexture(), alphaTest: 0.5, side: THREE.FrontSide, roughness: 0.38, envMapIntensity: 0.45 }));
    back.rotation.x = Math.PI / 2; back.position.y = -0.0095;
    grp.add(back);
    grp.userData.face = face;
    return grp;
  }
  function setCardFace(mesh, card, hi) {
    mesh.userData.face.material.map = cardTexture(card, hi);
    mesh.userData.face.material.needsUpdate = true;
  }

  /* ---------------- 人物建模 ---------------- */
  function addFace(head, opts) { // 五官几何点缀: 眼睛/眉毛/嘴唇/腮红, 全部在头部 +Z 正面
    opts = opts || {};
    head.userData.features = []; // v1.7: 表情面罩启用时隐藏几何五官, 恢复时再显示
    head.userData.eyes = []; // v3: 眨眼驱动单独记录眼球
    var eyeMat = stdMat('eye', { color: 0x241a16, roughness: 0.35 });
    [-1, 1].forEach(function (s) {
      var eye = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 6), eyeMat);
      eye.position.set(0.056 * s, 0.018, 0.148); head.add(eye); head.userData.features.push(eye); head.userData.eyes.push(eye);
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
    if (opts.mustache) { // v1.13 胡须: 唇上两撇 (三叔标志), 随表情面罩一起隐藏/恢复
      var moMat = stdMat('mustache', { color: opts.mustacheColor || 0x2a2019, roughness: 0.9 });
      [-1, 1].forEach(function (s) {
        var mo = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.014, 0.012), moMat);
        mo.position.set(0.027 * s, -0.038, 0.15); mo.rotation.z = -0.28 * s; head.add(mo); head.userData.features.push(mo);
      });
    }
  }
  function makeHead(r, opts) {
    var head = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14),
      stdMat('skin', { color: SKIN, roughness: 0.62 }));
    addFace(head, opts);
    return head;
  }

  function makeDealer(cfg) {
    var grp = new THREE.Group();
    var dressMat = new THREE.MeshStandardMaterial({ color: cfg.dress, roughness: 0.38, metalness: 0.08, envMapIntensity: 0.4 }); // 线三精修: 礼服提一点缎面光 (回退造型与 GLB 荷官的缎面口径对齐)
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
    var brooch = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), goldMat); // 线三精修: 三位荷官统一的金胸针 (造型一致性锚点, 与各自发色/裙色区分并存)
    brooch.position.set(0, 1.13, 0.155); grp.add(brooch);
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
    // armBase/armSwing: 程序化手臂几何是下垂建模, 靠 pivot 预旋转 -0.7 前伸; GLB 荷官手臂已按姿态建模, 基准为 0 且摆幅打折 (防摆臂扫进桌圈)
    grp.traverse(function (o) { if (o.isMesh && o.material && o.material.isMeshStandardMaterial) o.castShadow = true; });
    return {
      group: grp, armL: arm(-1), armR: arm(1), boost: 0, dealT: 0, swayPhase: Math.random() * 6, armBase: -0.7, armSwing: 1,
      eyes: (head.userData.eyes || []).map(function (m) { return { m: m, cy: 0, py: m.position.y }; })
    };
  }

  var ROLE_OUTFIT = {
    gaojin: { cloth: 0xf0ead8, rough: 0.55, metal: 0.0, hair: 0x191919, hairStyle: 0, accent: 'bowtie' },
    axing: { cloth: 0x6c3483, rough: 0.9, metal: 0.0, hair: 0x4a2c14, hairStyle: 4, accent: 'hood' }, // v1.13: 尖刺乱发
    xiaodao: { cloth: 0x1f4e4a, rough: 0.45, metal: 0.35, hair: 0x101010, hairStyle: 7, accent: 'zipper' }, // v1.13: 中长后披发
    // v1.8 新角色着装
    shiyijian: { cloth: 0x3d2b56, rough: 0.5, metal: 0.1, hair: 0x1a1a1a, hairStyle: 2, accent: 'gloves' },   // 石一坚: 深紫魔术礼服 + 白手套 + 利落短发
    chenjincheng: { cloth: 0x232326, rough: 0.5, metal: 0.05, hair: 0x9a958c, hairStyle: 8, accent: 'redtie' }, // 陈金城: 炭黑三件套 + 暗红领带 + 银灰背头 (v1.13)
    qimeng: { cloth: 0xb01e28, rough: 0.42, metal: 0.08, hair: 0x191410, hairStyle: 3, accent: '', female: true }, // 绮梦: 红色长裙女性建模 (与荷官礼服色/发型区分)
    longwu: { cloth: 0x0e0e10, rough: 0.55, metal: 0.05, hair: 0x0c0c0c, hairStyle: 9, accent: 'sunglasses' },  // 龙五: 全黑西装 + 墨镜 + 贴头皮短发 (v1.13)
    // v1.9 新角色着装
    sanshu: { cloth: 0xd96f32, rough: 0.85, metal: 0.0, hair: 0x241a12, hairStyle: 5, accent: '', round: true, legColor: 0x3f6fb5, mustache: true }, // 三叔: 橙色花衬衫 + 蓝大裤衩 + 圆润体型 + 谢顶与胡须 (v1.13, 喜剧感)
    dajun: { cloth: 0x2f353d, rough: 0.6, metal: 0.05, hair: 0x101010, hairStyle: 6, accent: 'maocollar', thickBrows: true, powerPose: true }, // 大军: 深色中山装立领 + 发功手势 (一臂抬起) + 浓眉 + 板寸平顶 (v1.13)
    // v1.21 新角色着装 (程序化回退人形; 主路径走 Blender 模型)
    haitang: { cloth: 0xc22030, rough: 0.42, metal: 0.08, hair: 0x191410, hairStyle: 3, accent: '', female: true }, // 海棠: 红衣长发
    azhen: { cloth: 0x2e7d5b, rough: 0.5, metal: 0.02, hair: 0x171310, hairStyle: 7, accent: '', female: true }, // 阿珍: 墨绿长裙 + 中长后披发
    fangzi: { cloth: 0xd9d2c0, rough: 0.55, metal: 0.02, hair: 0x14100c, hairStyle: 9, accent: '', female: true }, // 川岛芳子: 米白高领 + 贴头短发
    // v1.21 第二批新角色着装 (程序化回退人形; 主路径走 Blender 卡通模型)
    chouxiaochi: { cloth: 0xf2f0eb, rough: 0.5, metal: 0.05, hair: 0x14100c, hairStyle: 7, accent: '' }, // 仇笑痴: 白西装 + 长发披肩 (阴冷)
    housaiyin: { cloth: 0xe8e4da, rough: 0.5, metal: 0.15, hair: 0x101010, hairStyle: 2, accent: '' }, // 侯赛因: 白军装 + 利落短发
    huagulong: { cloth: 0x5b7a4a, rough: 0.9, metal: 0.0, hair: 0x1c130c, hairStyle: 5, accent: '' }, // 化骨龙: 市井旧装 + 乱发
    rumeng: { cloth: 0x27435f, rough: 0.45, metal: 0.05, hair: 0x120e0c, hairStyle: 3, accent: '', female: true } // 如梦: 深蓝旗袍 + 上海滩波浪发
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
    // v1.13: 肩线点缀 — 两侧肩头球让西装剪影更挺括 (挂在 torso 上随前倾一起动)
    [-1, 1].forEach(function (s) {
      var sh = new THREE.Mesh(new THREE.SphereGeometry(0.078, 10, 8), clothMat);
      sh.position.set(0.165 * s, 0.465, 0); sh.scale.set(1, 0.78, 1); torso.add(sh);
    });
    if (!o.female && !o.round && o.accent !== 'bowtie' && o.accent !== 'redtie') {
      // 衣领口袋巾点缀: 角色主题色小方巾, 拉开配色辨识度
      var pocket = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.075, 0.014),
        stdMat('pocket' + role, { color: ROLE_COLORS[role] || 0xc9a227, roughness: 0.5, metalness: 0.2 }));
      pocket.position.set(0.085, 0.345, 0.168); pocket.rotation.x = 0.1; pocket.rotation.z = 0.12; torso.add(pocket);
    }
    var neck = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.046, 0.1, 10), skinMat);
    neck.position.y = 1.06; grp.add(neck);
    var head = makeHead(0.156, o.female ? { blush: true, lipColor: 0xc22e42 } : { lipColor: 0x9a5a4a, thickBrows: !!o.thickBrows, mustache: !!o.mustache });
    head.position.y = 1.225; head.scale.set(1, 1.05, 0.97); grp.add(head);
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
      new THREE.SphereGeometry(0.166, 18, 12, Math.PI / 2 - 0.95, 1.9, Math.PI / 2 - 0.92, 1.84),
      new THREE.MeshBasicMaterial({ map: faceTexture('shuangxiao'), transparent: true, depthWrite: false }));
    faceCap.position.y = 1.225; faceCap.visible = false;
    grp.add(faceCap);
    grp.userData.faceCap = faceCap;
    grp.userData.headFeatures = head.userData.features || [];
    // v1.7 头顶表情气泡 (名牌在 y=1.52, 气泡在其上方)
    var bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture('shuangxiao'), transparent: true, depthWrite: false }));
    bubble.scale.set(1.05, 1.05, 1); bubble.position.y = 2.2; bubble.visible = false;
    grp.add(bubble);
    grp.userData.bubble = bubble;
    var hairMat = new THREE.MeshStandardMaterial({ color: o.hair, roughness: 0.9 });
    /* v1.13 发型库 (几何块拉开辨识度): 0 背头 / 2 利落短发 / 3 长发披肩 / 4 尖刺乱发 /
       5 谢顶 (两侧+脑后, 头顶裸) / 6 板寸平顶 / 7 中长后披 / 8 银灰侧分背头 / 9 贴头皮短发 */
    if (o.hairStyle === 5) { // 三叔谢顶: 头顶不放发盖, 只留两侧与脑后发茬
      [-1, 1].forEach(function (s) {
        var patch = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), hairMat);
        patch.position.set(0.128 * s, 1.245, -0.02); patch.scale.set(0.38, 0.72, 0.92); grp.add(patch);
      });
      var backPatch = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), hairMat);
      backPatch.position.set(0, 1.235, -0.085); backPatch.scale.set(0.92, 0.7, 0.45); grp.add(backPatch);
    } else if (o.hairStyle === 4) { // 阿星尖刺乱发: 薄底盖 + 五根斜立发锥
      var baseCap = new THREE.Mesh(new THREE.SphereGeometry(0.162, 12, 10), hairMat);
      baseCap.position.set(0, 1.275, -0.012); baseCap.scale.set(1, 0.62, 1); grp.add(baseCap);
      [[-0.07, 0.02, 0.35], [-0.025, 0.055, -0.2], [0.035, 0.05, 0.25], [0.075, 0.0, -0.4], [0, -0.045, 0.1]].forEach(function (sp) {
        var spike = new THREE.Mesh(new THREE.ConeGeometry(0.034, 0.115, 6), hairMat);
        spike.position.set(sp[0], 1.415, sp[1]); spike.rotation.z = sp[2]; spike.rotation.x = -0.15; grp.add(spike);
      });
    } else if (o.hairStyle === 6) { // 大军板寸: 平顶发块 + 贴侧薄盖
      var flatCap = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), hairMat);
      flatCap.position.set(0, 1.26, -0.012); flatCap.scale.set(1, 0.5, 1); grp.add(flatCap);
      var flatTop = new THREE.Mesh(new THREE.BoxGeometry(0.235, 0.045, 0.235), hairMat);
      flatTop.position.set(0, 1.375, -0.01); grp.add(flatTop);
    } else if (o.hairStyle === 9) { // 龙五贴头皮短发: 极薄发盖
      var buzz = new THREE.Mesh(new THREE.SphereGeometry(0.161, 12, 10), hairMat);
      buzz.position.set(0, 1.285, -0.012); buzz.scale.set(1, 0.48, 1); grp.add(buzz);
    } else {
      var cap = new THREE.Mesh(new THREE.SphereGeometry(0.166, 14, 10), hairMat);
      cap.position.set(0, 1.272, -0.015); cap.scale.set(1, 0.8, 1); grp.add(cap);
      if (o.hairStyle === 1) { // 蓬松顶 (旧样式保留)
        var top = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), hairMat);
        top.position.set(0.02, 1.375, 0.01); top.scale.set(1.15, 0.6, 1.05); grp.add(top);
      } else if (o.hairStyle === 0) { // 高进: 背头侧块
        var side = new THREE.Mesh(new THREE.SphereGeometry(0.163, 12, 10), hairMat);
        side.position.set(0, 1.252, -0.045); side.scale.set(1.02, 0.78, 1); grp.add(side);
      } else if (o.hairStyle === 8) { // 陈金城: 银灰侧分 — 发盖偏分 + 前额斜扫发片
        cap.position.x = -0.014;
        var sweep = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), hairMat);
        sweep.position.set(0.045, 1.335, 0.055); sweep.scale.set(0.9, 0.34, 0.75); sweep.rotation.z = -0.18; grp.add(sweep);
      } else if (o.hairStyle === 7) { // 陈小刀: 中长后披 — 发盖 + 脑后垂至肩的发片
        var backLong = new THREE.Mesh(new THREE.SphereGeometry(0.155, 12, 10), hairMat);
        backLong.position.set(0, 1.09, -0.095); backLong.scale.set(0.98, 1.45, 0.5); grp.add(backLong);
      } else if (o.hairStyle === 3) { // 绮梦: 长发披肩 (后披 + 两侧垂发, 与荷官发型同管线但配红裙区分)
        var backHair = new THREE.Mesh(new THREE.SphereGeometry(0.158, 12, 10), hairMat);
        backHair.position.set(0, 1.03, -0.09); backHair.scale.set(0.95, 1.7, 0.5); grp.add(backHair);
        [-1, 1].forEach(function (s) {
          var strand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), hairMat);
          strand.position.set(0.15 * s, 1.07, 0.02); strand.scale.set(0.7, 2.1, 0.7); grp.add(strand);
        });
      }
    }
    // 坐姿腿部示意: 大腿前伸 (多被桌体遮挡, 只露膝部轮廓)
    var legMat = stdMat('leg' + role, { color: o.legColor || (role === 'gaojin' ? 0x2b2b30 : 0x23272e), roughness: 0.8 }); // 三叔: 蓝大裤衩色
    [-1, 1].forEach(function (s) {
      var thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.05, 0.42, 8), legMat);
      thigh.position.set(0.11 * s, 0.5, 0.22); thigh.rotation.x = Math.PI / 2 - 0.12; grp.add(thigh);
    });
    var sh = shadowDisc(0.48, 0.45); sh.position.y = 0.015; grp.add(sh);
    grp.userData.torso = torso;
    // v3: 手势/眨眼节点引用 (程序化人物与 GLB 同口径)
    grp.userData.head = head;
    grp.userData.armPivots = armPivots;
    grp.userData.armBaseL = armPivots[0].rotation.x;
    grp.userData.armBaseR = armPivots[1].rotation.x;
    grp.userData.eyes = (head.userData.eyes || []).map(function (m) { return { m: m, cy: 0, py: m.position.y }; });
    grp.traverse(function (o) { if (o.isMesh && o.material && o.material.isMeshStandardMaterial) o.castShadow = true; });
    return grp;
  }

  /* ---------------- Blender 模型管线: GLB 以 base64 文本打包 (js/models-data.js) 部署,
   * 运行时动态注入 GLTFLoader (three r128 官方 examples 版, js/gltf-loader.js) 解码加载。
   * 加载完成前/失败时一律用程序化人物, 模型就绪后荷官即时换装、对局化身在下次重建时切换。 */
  function loadScriptTag(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('load ' + src)); };
      (document.head || document.documentElement).appendChild(s);
    });
  }
  function loadB64Parts(firstSrc, partsGlobal) { // base64 分包顺序加载 (单包推送体积限制): 首包定义 window[partsGlobal]=包数, 后续包以 -b/-c.. 后缀追加字符串
    return loadScriptTag(firstSrc).then(function () {
      var n = (typeof window !== 'undefined' && window[partsGlobal]) || 1;
      var chain = Promise.resolve();
      for (var k = 2; k <= n; k++) {
        (function (src) { chain = chain.then(function () { return loadScriptTag(src); }); })(
          firstSrc.replace(/\.js(\?.*)?$/, '-' + (k <= 26 ? String.fromCharCode(96 + k) : 'a' + String.fromCharCode(96 + k - 26)) + '.js$1')); // SAMPLE3-KTX2: XL 分包续编 (-aa..), 与 tools/pack_glb_b64_xl.js 同方案
      }
      return chain;
    });
  }
  function b64ToArrayBuffer(b64) {
    var bin = atob(b64), len = bin.length, bytes = new Uint8Array(len);
    for (var i = 0; i < len; i += 8192) { // 分块写入避免大字符串逐字开销 (逻辑等价, 仅节奏)
      var end = Math.min(len, i + 8192);
      for (var j = i; j < end; j++) bytes[j] = bin.charCodeAt(j);
    }
    return bytes.buffer;
  }
  function initModels() {
    if (modelsState !== 'idle') return;
    if (typeof document === 'undefined' || !document.head || !document.createElement) return; // 桩环境跳过
    modelsState = 'loading';
    initOrigDealer(); // 【dealer1 实验补丁】原工程荷官并行加载 (一号桌专用)
    loadScriptTag('../js/gltf-loader.js').then(function () {
      return loadScriptTag('../js/models-data.js');
    }).then(function () {
      // 【部署线专用补丁, 源码无此段 — 后续同步识别点】v1.18 起部署侧模型数据因单包推送体积限制拆包
      // (v1.21 起 20 模型共 10 包: models-data.js + -b..-j, 每包 ≤2MB), 此处顺序加载合并进同一 MODELS_DATA;
      // 源码为单文件版, 以源码新版合并时必须保留本段并按分包脚本输出校准 parts 列表。
      var parts = ['../js/models-data-b.js', '../js/models-data-c.js', '../js/models-data-d.js', '../js/models-data-e.js', '../js/models-data-f.js', '../js/models-data-g.js', '../js/models-data-h.js', '../js/models-data-i.js', '../js/models-data-j.js'];
      return parts.reduce(function (p, src) { return p.then(function () { return loadScriptTag(src); }); }, Promise.resolve());
    }).then(function () {
      if (!window.MODELS_DATA || !THREE.GLTFLoader) throw new Error('models data missing');
      var loader = new THREE.GLTFLoader();
      // v1.23: 萧方方已整人删除 — 其 GLB 仍在 models-data 分包字节里 (分包与上一版逐字节
      // 相同, 不为摘除重打包), 在此从注册表过滤, 永不实例化、永不加载为模板。
      var keys = Object.keys(window.MODELS_DATA).filter(function (k) { return k !== 'xiaolaba'; });
      var done = 0;
      keys.forEach(function (key) {
        try {
          loader.parse(b64ToArrayBuffer(window.MODELS_DATA[key]), '', function (gltf) {
            /* v3.3: GLB 贴图默认 anisotropy=1, 衣服裙摆等斜面会糊; 首次渲染前统一开到 min(设备上限, 8)。
             * 人物多为近正面观看, 8 已够; 远处对手发糊的主因是像素比而非这张 1024 diffuse (见画质档口径)。 */
            try {
              gltf.scene.traverse(function (o) {
                if (!o.material) return;
                (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
                  ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'].forEach(function (k) {
                    if (mm[k]) mm[k].anisotropy = Math.min(maxAniso(), 8);
                  });
                });
              });
            } catch (e) {}
            modelTemplates[key] = gltf.scene;
            if (++done === keys.length) onModelsReady();
          }, function () { if (++done === keys.length) onModelsReady(); });
        } catch (e) { if (++done === keys.length) onModelsReady(); }
      });
      if (!keys.length) onModelsReady();
    }).catch(function () { modelsState = 'failed'; });
  }
  function onModelsReady() {
    modelsState = Object.keys(modelTemplates).length ? 'ready' : 'failed';
    resetQualityStats(); // 加载期长帧不许带进游玩期统计 (阶梯热身豁免的另一半)
    if (modelsState !== 'ready') return;
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id];
      upgradeDealer(tb);
      tb.rt.figKey = ''; // 令 syncTable 下次同步时以 GLB 版重建化身
    });
  }
  function upgradeDealer(tb) {
    var nd = (tb.cfg && tb.cfg.id === 't6' && origDealerTpl) ? makeDealerOrig(tb.cfg.dealer) : makeDealerAuto(tb.cfg.dealer);
    if (!nd || nd === tb.dealer) return;
    nd.group.position.copy(tb.dealer.group.position);
    tb.group.remove(tb.dealer.group);
    tb.group.add(nd.group);
    tb.dealer = nd;
  }
  /* GLB 化身接线: 与程序化人物完全相同的 userData 协议 (faceCap/headFeatures/torso/bubble),
   * 表情系统 (setFigEmote) 因此零改动可用; faceCap 必须换上每化身独立的新材质 (clone 共享材质会串话) */
  function prepGLBFigure(fig) {
    fig.userData.gltf = true; // 供 debugState 区分 GLB/程序化化身
    var cap = findNode(fig, 'FaceCap');
    if (cap) {
      cap.material = new THREE.MeshBasicMaterial({ map: faceTexture('shuangxiao'), transparent: true, depthWrite: false });
      cap.visible = false;
      fig.userData.faceCap = cap;
    }
    var features = findNode(fig, 'FaceFeatures');
    fig.userData.headFeatures = features ? features.children.slice() : [];
    var torso = findNode(fig, 'Torso');
    if (torso) fig.userData.torso = torso;
    // v3: 手势/眨眼所需的节点引用 (头/双臂/眼球) 与 PBR 环境强度、阴影开关
    fig.userData.head = findNode(fig, 'Head');
    var apL = findNode(fig, 'ArmPivot.L'), apR = findNode(fig, 'ArmPivot.R');
    fig.userData.armPivots = [apL, apR];
    fig.userData.armBaseL = apL ? apL.rotation.x : 0;
    fig.userData.armBaseR = apR ? apR.rotation.x : 0;
    var eyes = [];
    fig.traverse(function (o) {
      if (o.material && o.material.isMeshStandardMaterial) o.material.envMapIntensity = 0.4;
      if (o.isMesh && o.material && o.material.isMeshStandardMaterial) o.castShadow = true; // 只让实体材质投阴影 (排除面罩/假阴影/名牌)
      if (/^Eye/.test(o.name) && o.geometry) {
        if (!o.geometry.boundingBox && o.geometry.computeBoundingBox) o.geometry.computeBoundingBox();
        var bb = o.geometry.boundingBox;
        eyes.push({ m: o, cy: bb ? (bb.min.y + bb.max.y) / 2 : 0, py: o.position.y });
      }
    });
    fig.userData.eyes = eyes;
    fig.userData.leanScale = 0.4; // GLB 手臂更前伸, 前倾幅度打折以保手/桌圈间隙 (干涉核算值)
    var bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture('shuangxiao'), transparent: true, depthWrite: false }));
    bubble.scale.set(1.05, 1.05, 1); bubble.position.y = 2.2; bubble.visible = false;
    fig.add(bubble);
    fig.userData.bubble = bubble;
    return fig;
  }
  function makeFigureAuto(role) {
    var tpl = modelTemplates[role];
    if (tpl) return prepGLBFigure(tpl.clone(true));
    return makeFigure(role);
  }
  function makeDealerAuto(cfg) {
    var tpl = modelTemplates['dealer_' + (cfg.hairStyle || 0)];
    if (!tpl) return null;
    var grp = tpl.clone(true);
    var label = makeLabel('荷官 ' + cfg.name, null, 1.7, 0.43);
    label.position.y = 1.98; grp.add(label);
    var sh = shadowDisc(0.5, 0.5); sh.position.y = 0.012; grp.add(sh);
    var eyes = [];
    grp.traverse(function (o) {
      if (o.material && o.material.isMeshStandardMaterial) o.material.envMapIntensity = 0.4;
      if (o.isMesh && o.material && o.material.isMeshStandardMaterial) o.castShadow = true;
      if (/^Eye/.test(o.name) && o.geometry) {
        if (!o.geometry.boundingBox && o.geometry.computeBoundingBox) o.geometry.computeBoundingBox();
        var bb = o.geometry.boundingBox;
        eyes.push({ m: o, cy: bb ? (bb.min.y + bb.max.y) / 2 : 0, py: o.position.y });
      }
    });
    return {
      group: grp, armL: findNode(grp, 'ArmPivot.L'), armR: findNode(grp, 'ArmPivot.R'),
      boost: 0, dealT: 0, swayPhase: Math.random() * 6, armBase: 0, armSwing: 0.55, eyes: eyes
    };
  }

  /* 【dealer1 实验补丁】原工程荷官 (用户 .blend「18 | 摊牌荷官 / Dealer」整套导出: 原模型/材质/163 骨骨架,
   * 姿态以单帧 Action TP_StaticPose 保持)。仅一号桌 t6 使用; 原工程无发牌动作、游戏侧亦未接骨骼动画,
   * 故 armL/armR=null (主动画代码对 null 有守卫): 荷官为静态站姿, 发牌由系统飞牌完成。 */
  var ORIG_DEALER_YAW = -Math.PI / 2; // 原工程内面朝 Blender +X, 转到游戏荷官约定 (面朝 +Z)
  function makeDealerOrig(cfg) {
    if (!origDealerTpl) return null;
    var grp = new THREE.Group();
    var facing = new THREE.Group();
    facing.rotation.y = ORIG_DEALER_YAW;
    var inner = origDealerTpl.scene;
    inner.traverse(function (o) { if (o.name === 'Dealer_Rig') o.position.set(0, 0, 0); }); // rig 根节点自带原场景世界偏移 (-2.16,0.037,4.96), 归零到荷官位原点 (骨骼世界矩阵等距平移, 蒙皮一致)
    facing.add(inner); grp.add(facing);
    // 【dealer1 发牌样板】按用户指令去掉原版荷官的常驻名牌 (只限一号桌原版荷官; 其他桌占位荷官名牌不动)
    var sh = shadowDisc(0.5, 0.5); sh.position.y = 0.012; grp.add(sh);
    grp.traverse(function (o) {
      if (o.material && o.material.isMeshStandardMaterial) o.material.envMapIntensity = 0.4;
      if (o.isMesh && o.material && o.material.isMeshStandardMaterial) o.castShadow = true;
      if (o.isMesh) o.frustumCulled = false; // 蒙皮网格: r128 按绑定姿态包围球剔除, 与摆好姿态的轮廓对不上会从某些机位整人消失 — 原荷官禁用剔除
    });
    if (origDealerTpl.clip) { // 单帧姿态 clip: 播放并推进一帧即定格 (骨骼保持该姿态, 无持续混合器开销)
      var mx = new THREE.AnimationMixer(inner);
      mx.clipAction(origDealerTpl.clip).play();
      mx.update(0.05);
    }
    window.__origDealerFacing = facing; // 验证专用: 朝向微调钩子
    grp.userData.origDealer = true;
    return {
      group: grp, armL: null, armR: null,
      boost: 0, dealT: 0, swayPhase: Math.random() * 6, armBase: 0, armSwing: 0, eyes: []
    };
  }
  function swapOrigDealer() { // 原荷官迟到时 (模型包先就绪) 的换装: 尊重旧荷官当前父级与位姿 (全景接管前后都成立)
    var tb = tables['t6'];
    if (!tb || !tb.dealer || !origDealerTpl) return;
    if (tb.dealer.group.userData && tb.dealer.group.userData.origDealer) return;
    var nd = makeDealerOrig(tb.cfg.dealer);
    if (!nd) return;
    var old = tb.dealer;
    nd.group.position.copy(old.group.position);
    nd.group.rotation.copy(old.group.rotation);
    nd.baseYaw = old.baseYaw;
    nd.group.userData.origDealer = true;
    if (old.group.parent) old.group.parent.add(nd.group);
    if (old.group.parent) old.group.parent.remove(old.group);
    tb.dealer = nd;
  }

  function initOrigDealer() {
    if (origDealerState !== 'idle') return;
    if (typeof document === 'undefined' || !document.head || !document.createElement) return;
    origDealerState = 'loading';
    loadScriptTag('../js/gltf-loader.js').then(function () {
      return loadB64Parts('js/dealer-orig-data.js', 'DEALER_ORIG_PARTS');
    }).then(function () {
      if (!window.DEALER_ORIG_B64 || !THREE.GLTFLoader) throw new Error('orig dealer data missing');
      new THREE.GLTFLoader().parse(b64ToArrayBuffer(window.DEALER_ORIG_B64), '', function (gltf) {
        try {
          gltf.scene.traverse(function (o) {
            if (!o.material) return;
            (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
              ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'].forEach(function (k) {
                if (mm[k]) mm[k].anisotropy = Math.min(maxAniso(), 8);
              });
            });
          });
        } catch (e) {}
        origDealerTpl = { scene: gltf.scene, clip: (gltf.animations && gltf.animations[0]) || null };
        origDealerState = 'ready';
        swapOrigDealer(); // 若 t6 已建桌则立即换装; 未建桌时 upgradeDealer 会优先取原荷官
      }, function () { origDealerState = 'failed'; });
    }).catch(function () { origDealerState = 'failed'; });
  }

  function makeChair() { // 升级椅: 坐垫 + 靠背 + 描金边 (group 原点在地面, +Z 朝桌心)
    var grp = new THREE.Group();
    var fab = stdMat('chairFab', { color: 0x3d1219, roughness: 0.9, envMapIntensity: 0.07 }); // 线三第二轮: 顶光面偏粉的根子是暖主光在低粗糙红面上的镜面分量——只动椅面自身: 色再压深且降饱和 (0x501622->0x3d1219)、粗糙 0.72->0.9 把高光摊散、env 0.22(默认)->0.07 砍掉环境反射的粉色泛光; 不动全局光与人物验收口径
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
    var lodParts = []; // 线三第四轮: 单盏 3,632 tris 里水晶球/坠/双环占 3.2k, 远盏整盏降段 (灯位即桌位, 与桌同距切换)
    var goldMat = stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 });
    var stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 8), goldMat);
    stem.position.y = 6.25; grp.add(stem);
    lodPart(lodParts, stem, new THREE.CylinderGeometry(0.03, 0.03, 1.5, 6));
    var ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.035, 8, 28), goldMat);
    ring1.rotation.x = Math.PI / 2; ring1.position.y = 5.5; grp.add(ring1);
    lodPart(lodParts, ring1, new THREE.TorusGeometry(0.72, 0.035, 6, 18));
    var ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.028, 8, 22), goldMat);
    ring2.rotation.x = Math.PI / 2; ring2.position.y = 5.14; grp.add(ring2);
    lodPart(lodParts, ring2, new THREE.TorusGeometry(0.44, 0.028, 6, 14));
    var crysMat = stdMat('crystal', { color: 0xffe2b0, emissive: 0xffbe78, emissiveIntensity: 0.9, roughness: 0.2 });
    var crLo = new THREE.SphereGeometry(0.05, 5, 4), cr2Lo = new THREE.SphereGeometry(0.04, 5, 4);
    for (var i = 0; i < 8; i++) {
      var a = i / 8 * Math.PI * 2;
      var cr = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), crysMat);
      cr.position.set(Math.cos(a) * 0.72, 5.38, Math.sin(a) * 0.72); grp.add(cr);
      lodPart(lodParts, cr, crLo);
      var cr2 = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), crysMat);
      cr2.position.set(Math.cos(a + 0.4) * 0.44, 5.02, Math.sin(a + 0.4) * 0.44); grp.add(cr2);
      lodPart(lodParts, cr2, cr2Lo);
    }
    var dropLo = new THREE.SphereGeometry(0.03, 4, 5);
    for (var di = 0; di < 8; di++) { // v3: 外环水晶坠 (拉长水滴, 发光材质与辉光呼应)
      var da = di / 8 * Math.PI * 2 + 0.39;
      var drop = new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 8), crysMat);
      drop.scale.set(1, 2.1, 1);
      drop.position.set(Math.cos(da) * 0.72, 5.20, Math.sin(da) * 0.72); grp.add(drop);
      lodPart(lodParts, drop, dropLo);
    }
    var core = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), crysMat);
    core.position.y = 5.32; grp.add(core);
    lodPart(lodParts, core, new THREE.SphereGeometry(0.13, 8, 6));
    /* 线三精修: 吊灯本体细化——旧灯只有双环+光球, 近看是「铁环挂珠子」。
     * 补: 外环 8 支象牙蜡烛 + 火苗锥 (灯具的语义来源)、中心下垂金坠、顶部小环收口。 */
    var candleMat = stdMat('candle', { color: 0xf3e6cf, roughness: 0.55 });
    var flameMat = stdMat('flame', { color: 0xffc46b, emissive: 0xff9d3c, emissiveIntensity: 1.6, roughness: 0.4 });
    for (var ci = 0; ci < 8; ci++) {
      var ca = ci / 8 * Math.PI * 2;
      var candle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.11, 6), candleMat);
      candle.position.set(Math.cos(ca) * 0.72, 5.56, Math.sin(ca) * 0.72); grp.add(candle);
      var flame = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.055, 6), flameMat);
      flame.position.set(Math.cos(ca) * 0.72, 5.645, Math.sin(ca) * 0.72); grp.add(flame);
    }
    var finial = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.12, 8), goldMat);
    finial.position.y = 5.13; finial.rotation.x = Math.PI; grp.add(finial);
    var finDrop = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6), crysMat);
    finDrop.position.y = 5.03; finDrop.scale.set(1, 1.5, 1); grp.add(finDrop);
    lodPart(lodParts, finDrop, new THREE.SphereGeometry(0.032, 5, 4));
    var topRing = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.02, 6, 16), goldMat);
    topRing.rotation.x = Math.PI / 2; topRing.position.y = 5.86; grp.add(topRing);
    lodPart(lodParts, topRing, new THREE.TorusGeometry(0.16, 0.02, 5, 12));
    var glow = glowSprite(0xffc978, 1.6, 0.34); // v3.4: 旧 3.4m/0.5 的光晕精灵比灯环 (直径 1.44m) 大一倍多, 截图里吊灯顶着大团雾 — 收到贴住灯具本体
    glow.position.y = 5.35; grp.add(glow);
    var light = new THREE.PointLight(0xffd9a0, 0.55, 19);
    light.position.y = 4.9; grp.add(light);
    scene.add(grp);
    lodRegister(x, z, lodParts);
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
    var mirror = new THREE.Mesh(new THREE.BoxGeometry(10.8, 3.3, 0.04), // v3: 酒架背镜 (高金属低粗糙, 靠环境图出反射感)
      stdMat('mirror', { color: 0x8fa5b5, roughness: 0.12, metalness: 0.9, envMapIntensity: 1.3 }));
    mirror.position.set(0, 1.85, -2.38); bar.add(mirror);
    var bottleCols = [0x7ec3ff, 0xe05252, 0xf5d76e, 0x7dd87d, 0xd6336c, 0xff9d5c];
    for (var s = 0; s < 3; s++) {
      var shelf = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.06, 0.5),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      shelf.position.set(0, 0.85 + s * 1.05, -1.82); bar.add(shelf);
      var strip = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.03, 0.03), // v3: 层板下灯带
        stdMat('shelfLight', { color: 0xffd9a0, emissive: 0xffbe78, emissiveIntensity: 1.5, roughness: 0.4 }));
      strip.position.set(0, 0.80 + s * 1.05, -1.58); bar.add(strip);
      for (var b = 0; b < 9; b++) {
        /* 线三精修: 瓶身按索引确定性地错高/错径 (0.86~1.18 倍), 并给每第三瓶加奶油色标贴环——
         * 旧版 27 瓶同高同径, 远看是一排试管; 错落 + 标贴后才读作酒柜陈设。 */
        var bVar = 0.86 + ((b * 7 + s * 3) % 5) * 0.08;
        var bMat = stdMat('bottle' + (b % bottleCols.length), {
          color: bottleCols[b % bottleCols.length], roughness: 0.15, metalness: 0.1,
          emissive: bottleCols[b % bottleCols.length], emissiveIntensity: 0.18
        });
        var bx = -4.6 + b * 1.15 + (s % 2) * 0.3, bBase = 0.88 + s * 1.05; // 层板顶面 y
        var bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.082 * bVar, 0.095, 0.52 * bVar, 8), bMat);
        bottle.position.set(bx, bBase + 0.26 * bVar, -1.82);
        bar.add(bottle);
        if (b % 3 === 1) {
          var label = new THREE.Mesh(new THREE.CylinderGeometry(0.097, 0.099, 0.16, 8),
            stdMat('bottleLabel', { color: 0xe9dfc8, roughness: 0.7 }));
          label.position.set(bx, bBase + 0.24 * bVar, -1.82); bar.add(label);
        }
        var neck = new THREE.Mesh(new THREE.CylinderGeometry(0.030, 0.042, 0.20, 6), bMat); // v3: 瓶颈 + 金箔口
        neck.position.set(bx, bBase + 0.52 * bVar + 0.08, -1.82);
        bar.add(neck);
        var foil = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.07, 6),
          stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
        foil.position.set(bx, bBase + 0.52 * bVar + 0.20, -1.82);
        bar.add(foil);
      }
    }
    for (var st = 0; st < 5; st++) {
      var stoolSeat = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.09, 14),
        stdMat('chairFab', { color: 0x3d1219, roughness: 0.9, envMapIntensity: 0.07 })); // 与 makeChair 同 key 同参 (缓存先到先得, 两处必须一致)
      stoolSeat.position.set(-4.4 + st * 2.2, 0.78, 1.6); bar.add(stoolSeat);
      var stoolPole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.74, 8),
        stdMat('chairPost', { color: 0x2a2a2e, roughness: 0.5, metalness: 0.4 }));
      stoolPole.position.set(-4.4 + st * 2.2, 0.38, 1.6); bar.add(stoolPole);
    }
    /* 线三精修: 柜台立面补陈设——5 块金框嵌板 (与墙板语言呼应) + 黄铜脚踏杆 + 台面 4 只酒杯/1 瓶待斟酒,
     * 旧柜台正面是一整块光板木箱, 走近没有任何落点。 */
    for (var pf = 0; pf < 5; pf++) {
      var pFrame = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.68, 0.025),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      pFrame.position.set(-4.4 + pf * 2.2, 0.58, 0.66); bar.add(pFrame);
      var pIn = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.54, 0.03),
        stdMat('barPanel', { color: 0x241207, roughness: 0.55 }));
      pIn.position.set(-4.4 + pf * 2.2, 0.58, 0.665); bar.add(pIn);
    }
    var footRail = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 10.6, 8),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    footRail.rotation.z = Math.PI / 2; footRail.position.set(0, 0.22, 0.92); bar.add(footRail);
    var glassMat = stdMat('glassCup', { color: 0xdfe9ea, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.38, envMapIntensity: 0.9 });
    [-3.4, -1.1, 2.3, 4.1].forEach(function (gx2) {
      var cup = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.036, 0.11, 10, 1, true), glassMat);
      cup.position.set(gx2, 1.25, 0.28); bar.add(cup);
    });
    var barGlow = glowSprite(0xff9d5c, 5.5, 0.30);
    barGlow.position.set(0, 2.6, -1); bar.add(barGlow);
    scene.add(bar);
    var barLight = new THREE.PointLight(0xffb37a, 0.38, 15);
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
      // v3: 拉杆 (杆+红球) / 出币托盘 / 屏幕上沿光带
      var leverArm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.42, 6),
        stdMat('chairPost', { color: 0x2a2a2e, roughness: 0.5, metalness: 0.4 }));
      leverArm.position.set(0.56, 1.42, 0.05); leverArm.rotation.z = 0.5; sm.add(leverArm);
      var leverBall = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6),
        stdMat('leverBall', { color: 0xc0272d, roughness: 0.3, envMapIntensity: 0.8 }));
      leverBall.position.set(0.66, 1.60, 0.05); sm.add(leverBall);
      var trayM = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.1, 0.2),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      trayM.position.set(0, 0.32, 0.36); sm.add(trayM);
      var stripM = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.045, 0.02),
        stdMat('slotLamp', { color: 0xffd76e, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.4 }));
      stripM.position.set(0, 1.58, 0.325); sm.add(stripM);
      scene.add(sm);
    }
    // v3: 大理石柱 (6 根环厅, 金顶金座) — 柱身用圆柱环, 细节靠材质与环境反射
    /* 线三第五轮降段回收: 柱身/柱头/柱座 14->8 段、金箍 (7,12)->(4,8);
     * 柱在 23.5m 半径上、最近机位 10m+ 开外, 轮廓偏差 <2px, 静态 -1,056 tris。 */
    for (var ci2 = 0; ci2 < 6; ci2++) {
      var ca2 = Math.PI / 6 + ci2 * Math.PI / 3;
      var colG = new THREE.Group();
      colG.position.set(Math.cos(ca2) * 23.5, 0, Math.sin(ca2) * 23.5);
      var colMat = stdMat('column', { map: columnTexture(), bumpMap: columnTexture(), bumpScale: 0.025, roughness: 0.38, metalness: 0.12, envMapIntensity: 0.75 }); // 线三精修: 凹槽纹贴图+bump 替纯色平涂
      var shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.62, 7, 8), colMat);
      shaft.position.y = 3.5; colG.add(shaft);
      var collar = new THREE.Mesh(new THREE.TorusGeometry(0.565, 0.028, 4, 8),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      collar.rotation.x = Math.PI / 2; collar.position.y = 3.4; colG.add(collar); // 线三精修: 柱身中段金箍, 与柱头柱座三段式呼应
      var capC = new THREE.Mesh(new THREE.CylinderGeometry(0.70, 0.58, 0.34, 8),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      capC.position.y = 6.85; colG.add(capC);
      var baseC = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.78, 0.5, 8), colMat);
      baseC.position.y = 0.25; colG.add(baseC);
      scene.add(colG);
    }
    // v3: 墙面挂画 (3 幅, 金框 + 程序画芯)
    [0.85, 2.5, 4.35].forEach(function (pa, pi2) {
      var frame = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.25, 0.07),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      frame.position.set(Math.cos(pa) * 26.2, 3.6, Math.sin(pa) * 26.2);
      frame.lookAt(0, 3.6, 0); scene.add(frame);
      var art = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.06),
        new THREE.MeshStandardMaterial({ map: paintingTexture(pi2), roughness: 0.85 }));
      art.position.set(Math.cos(pa) * 26.12, 3.6, Math.sin(pa) * 26.12);
      art.lookAt(0, 3.6, 0); scene.add(art);
      var backB = new THREE.Mesh(new THREE.BoxGeometry(2.02, 1.37, 0.04), // 线三精修: 画框背板 (深胡桃), 让画框从单层金板变成双层框体, 侧向看有厚度
        stdMat('paintBack', { color: 0x1d110a, roughness: 0.6 }));
      backB.position.set(Math.cos(pa) * 26.24, 3.6, Math.sin(pa) * 26.24);
      backB.lookAt(0, 3.6, 0); scene.add(backB);
    });
    // v3: 吧台上方「摊牌」金字招牌 (发光字面 + 暖光晕)
    var sign = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 1.65),
      new THREE.MeshBasicMaterial({ map: signTexture(), transparent: true }));
    sign.position.set(0, 4.75, -21.9); scene.add(sign);
    var signGlow = glowSprite(0xffb050, 9, 0.32);
    signGlow.position.set(0, 4.75, -22.4); scene.add(signGlow);
    // 壁灯 (墙面一圈 8 盏: 金座 + 光晕, 无光源成本)
    for (var wI = 0; wI < 8; wI++) {
      var wa = wI / 8 * Math.PI * 2 + Math.PI / 8;
      var wx = Math.cos(wa) * 25.6, wz = Math.sin(wa) * 25.6;
      var base = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.42, 0.1),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      base.position.set(wx, 3.35, wz);
      base.lookAt(0, 3.35, 0);
      scene.add(base);
      /* 线三精修: 壁灯补本体——旧版只有一块金板+光晕, 截图里是墙上飘着的白光球。
       * 补半球金罩 (开口朝上, 上射光语义) + 罩内发光灯球, 光晕自此有了出处。 */
      /* 线三第七轮: 壁灯降段——最近标准机位 19m+ 开外 (入座) / 25m (大厅), 罩 0.115m 约 8px、
       * 灯球 0.045m 约 3px, 5/3 段与 8/6 段在该距离下无可辨差异。静态 -856 (8 盏: 罩 72->25, 球 80->20)。 */
      var shade = new THREE.Mesh(new THREE.SphereGeometry(0.115, 5, 3, 0, Math.PI * 2, 0, Math.PI / 2),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      shade.position.set(wx * 0.992, 3.30, wz * 0.992);
      shade.lookAt(0, 3.30, 0); scene.add(shade);
      var bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 5, 3),
        stdMat('sconceBulb', { color: 0xffe2b0, emissive: 0xffbe78, emissiveIntensity: 1.4, roughness: 0.3 }));
      bulb.position.set(wx * 0.988, 3.37, wz * 0.988); scene.add(bulb);
      var wGlow = glowSprite(0xffc978, 1.15, 0.42); // v3.4: 旧 1.7m/0.65 在截图里是悬空的白色光球, 收紧降透
      wGlow.position.set(wx * 0.985, 3.35, wz * 0.985);
      scene.add(wGlow);
    }
  }

  var _paintTex = {};
  function paintingTexture(idx) { // 线三第三轮重绘: 旧版三幅是山水/黑桃徽/河桥抽象纹理, 与赌场主题无关;
    // 新版三幅全是「有内容」的赌场主题画: 牌局特写 / 城市夜景 / 金筹码与骰子, 色调仍压在深色+金, 与大厅统一
    if (_paintTex[idx]) return _paintTex[idx];
    var c = mkCanvas(512, 320), g = c.getContext('2d');
    var seed = 31 + idx * 7; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    function miniCard(x, y, w, h, rank, suit, red, rot) { // 画内小牌面 (角标点数+花色+中央大花色)
      g.save(); g.translate(x, y); g.rotate(rot);
      g.fillStyle = '#f5efdd'; roundRectPath(g, -w / 2, -h / 2, w, h, w * 0.12); g.fill();
      g.strokeStyle = 'rgba(160,140,100,0.7)'; g.lineWidth = 1.5; roundRectPath(g, -w / 2, -h / 2, w, h, w * 0.12); g.stroke();
      g.fillStyle = red ? '#c0272d' : '#232026'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = 'bold ' + (w * 0.34) + 'px sans-serif'; g.fillText(rank, -w * 0.30, -h * 0.30);
      g.font = (w * 0.62) + 'px sans-serif'; g.fillText(suit, 0, h * 0.10);
      g.restore();
    }
    function ellipsePath(x, y, rx, ry) { // 椭圆路径: 用 scale+arc 实现 (不用 g.ellipse——冒烟桩 ctx 无此 API, 与全仓的桩兼容口径一致)
      g.save(); g.translate(x, y); g.scale(1, ry / rx);
      g.beginPath(); g.arc(0, 0, rx, 0, Math.PI * 2); g.restore();
    }
    function chipStack(x, yBase, colr, n, r) { // 画内筹码摞: 侧面分层椭圆
      for (var i = 0; i < n; i++) {
        g.fillStyle = colr; ellipsePath(x, yBase - i * 7, r, r * 0.36); g.fill();
        g.fillStyle = 'rgba(244,241,230,0.85)';
        for (var tI = 0; tI < 4; tI++) { var ta = tI * Math.PI / 2 + 0.4; g.fillRect(x + Math.cos(ta) * r * 0.78 - 2.5, yBase - i * 7 - 2, 5, 4); }
        g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1; ellipsePath(x, yBase - i * 7, r, r * 0.36); g.stroke();
      }
    }
    if (idx === 0) { // 「牌局」: 暖光下绿呢桌一角 + 摊开的牌与筹码塔
      var bg0 = g.createRadialGradient(256, 130, 40, 256, 180, 380);
      bg0.addColorStop(0, '#3a2c1c'); bg0.addColorStop(1, '#120c07');
      g.fillStyle = bg0; g.fillRect(0, 0, 512, 320);
      var spot = g.createRadialGradient(256, 40, 10, 256, 40, 300); // 顶部吊灯光锥
      spot.addColorStop(0, 'rgba(255,214,140,0.35)'); spot.addColorStop(1, 'rgba(255,214,140,0)');
      g.fillStyle = spot; g.beginPath(); g.moveTo(196, 0); g.lineTo(316, 0); g.lineTo(470, 320); g.lineTo(42, 320); g.closePath(); g.fill();
      g.fillStyle = '#175233'; ellipsePath(256, 268, 300, 118); g.fill(); // 呢面
      g.strokeStyle = 'rgba(216,164,65,0.85)'; g.lineWidth = 7; ellipsePath(256, 268, 300, 118); g.stroke();
      g.strokeStyle = 'rgba(245,242,230,0.4)'; g.lineWidth = 3; ellipsePath(256, 268, 218, 82); g.stroke();
      miniCard(196, 216, 74, 108, 'A', '♠', false, -0.16);
      miniCard(268, 224, 74, 108, 'K', '♥', true, 0.10);
      miniCard(340, 214, 74, 108, 'Q', '♠', false, 0.28);
      chipStack(108, 268, '#c0272d', 6, 30);
      chipStack(150, 276, '#2456a6', 4, 30);
      chipStack(408, 270, '#d4af37', 7, 30);
      chipStack(448, 278, '#e8e6df', 3, 30);
      g.fillStyle = 'rgba(0,0,0,0.30)'; g.fillRect(0, 292, 512, 28); // 底部压暗收尾
    } else if (idx === 1) { // 「夜城」: 赌场都市夜景 (楼群灯火 + 霓虹招牌 + 湿街反光)
      var bg1 = g.createLinearGradient(0, 0, 0, 320);
      bg1.addColorStop(0, '#131a3d'); bg1.addColorStop(0.62, '#1d1430'); bg1.addColorStop(1, '#0a0812');
      g.fillStyle = bg1; g.fillRect(0, 0, 512, 320);
      for (var st = 0; st < 70; st++) { g.fillStyle = 'rgba(255,246,220,' + (0.2 + rnd() * 0.6) + ')'; g.fillRect(rnd() * 512, rnd() * 120, 1.6, 1.6); }
      g.beginPath(); g.arc(428, 52, 21, 0, Math.PI * 2); g.fillStyle = '#f4ead0'; g.fill();
      g.beginPath(); g.arc(428, 52, 33, 0, Math.PI * 2); g.strokeStyle = 'rgba(244,234,208,0.22)'; g.lineWidth = 6; g.stroke();
      var bx = -6;
      while (bx < 512) { // 楼群剪影 + 窗光
        var bw = 30 + rnd() * 44, bh = 120 + rnd() * 130;
        g.fillStyle = '#070a18'; g.fillRect(bx, 268 - bh, bw, bh);
        for (var wy = 268 - bh + 9; wy < 256; wy += 13) for (var wx = bx + 5; wx < bx + bw - 5; wx += 10)
          if (rnd() < 0.42) { g.fillStyle = rnd() < 0.8 ? 'rgba(255,196,110,0.85)' : 'rgba(150,210,255,0.8)'; g.fillRect(wx, wy, 4, 5); }
        bx += bw + 4;
      }
      g.save(); // 霓虹招牌 (主楼正面): 粉金双色发光字
      g.shadowColor = '#ff5e8a'; g.shadowBlur = 16; g.fillStyle = '#ff8fab';
      g.font = 'bold 44px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('赌 场', 150, 148);
      g.shadowColor = '#f5d76e'; g.shadowBlur = 12; g.fillStyle = '#f5d76e';
      g.font = 'bold 19px sans-serif'; g.fillText('CASINO', 150, 182);
      g.restore();
      g.fillStyle = '#05060c'; g.fillRect(0, 268, 512, 52); // 湿街: 楼光竖向拉影
      for (var rf = 0; rf < 46; rf++) {
        g.fillStyle = rnd() < 0.75 ? 'rgba(255,196,110,' + (0.05 + rnd() * 0.13) + ')' : 'rgba(255,120,160,' + (0.05 + rnd() * 0.10) + ')';
        var rx = rnd() * 512; g.fillRect(rx, 270 + rnd() * 8, 2.4, 12 + rnd() * 30);
      }
    } else { // 「金筹」: 巨型金筹码 + 骰子 + 扇牌 (静物构图)
      var bg2 = g.createRadialGradient(230, 150, 30, 256, 170, 360);
      bg2.addColorStop(0, '#33241a'); bg2.addColorStop(1, '#0f0a06');
      g.fillStyle = bg2; g.fillRect(0, 0, 512, 320);
      miniCard(330, 128, 84, 124, 'A', '♥', true, 0.42);
      miniCard(278, 118, 84, 124, 'A', '♣', false, 0.14);
      miniCard(382, 140, 84, 124, 'A', '♦', true, 0.68);
      g.beginPath(); g.arc(168, 168, 104, 0, Math.PI * 2); // 金筹码主体
      var cg = g.createRadialGradient(140, 130, 20, 168, 168, 110);
      cg.addColorStop(0, '#f0d47a'); cg.addColorStop(0.75, '#c9a227'); cg.addColorStop(1, '#8a6420');
      g.fillStyle = cg; g.fill();
      g.fillStyle = '#f4f1e6';
      for (var ci3 = 0; ci3 < 6; ci3++) { g.save(); g.translate(168, 168); g.rotate(ci3 * Math.PI / 3); g.fillRect(-13, -102, 26, 30); g.restore(); }
      g.lineWidth = 5; g.strokeStyle = 'rgba(255,255,255,0.85)';
      g.beginPath(); g.arc(168, 168, 66, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#5c430e'; g.font = 'bold 52px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('100', 168, 160);
      g.font = 'bold 20px sans-serif'; g.fillText('BB', 168, 196);
      function die(x, y, s, dots) { // 骰子: 圆角白方 + 红/黑点
        g.save(); g.translate(x, y); g.rotate(0.2);
        g.fillStyle = '#f2eee2'; roundRectPath(g, -s / 2, -s / 2, s, s, s * 0.18); g.fill();
        g.strokeStyle = 'rgba(120,105,80,0.6)'; g.lineWidth = 1.5; roundRectPath(g, -s / 2, -s / 2, s, s, s * 0.18); g.stroke();
        g.fillStyle = '#c0272d';
        dots.forEach(function (dp) { g.beginPath(); g.arc(dp[0] * s, dp[1] * s, s * 0.09, 0, Math.PI * 2); g.fill(); });
        g.restore();
      }
      die(392, 238, 56, [[-0.22, -0.22], [0.22, -0.22], [0, 0], [-0.22, 0.22], [0.22, 0.22]]);
      die(452, 262, 44, [[-0.2, -0.2], [0.2, 0.2]]);
      g.fillStyle = 'rgba(0,0,0,0.30)'; g.fillRect(0, 292, 512, 28);
    }
    g.strokeStyle = 'rgba(216,164,65,0.5)'; g.lineWidth = 3; g.strokeRect(10, 10, 492, 300);
    var tex = new THREE.CanvasTexture(c);
    _paintTex[idx] = tex;
    return tex;
  }
  var _signTex = null;
  function signTexture() { // v3: 「摊牌」金字招牌 (透明底, 双金线 + 大字 + 英文小字)
    if (_signTex) return _signTex;
    var c = mkCanvas(1024, 256), g = c.getContext('2d');
    g.fillStyle = 'rgba(216,164,65,0.9)'; g.fillRect(60, 18, 904, 4); g.fillRect(60, 234, 904, 4);
    g.fillStyle = 'rgba(216,164,65,0.5)'; g.fillRect(60, 30, 904, 2); g.fillRect(60, 224, 904, 2);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#8a6420'; g.font = 'bold 138px sans-serif';
    g.fillText('摊 牌', 516, 124);
    g.fillStyle = '#f5d76e';
    g.fillText('摊 牌', 512, 118);
    g.fillStyle = 'rgba(245,215,110,0.85)'; g.font = 'bold 26px sans-serif';
    g.fillText('T A N P A I   ·   C A S I N O', 512, 205);
    _signTex = new THREE.CanvasTexture(c);
    return _signTex;
  }

  /* ---------------- 线三第三轮: 小道具贴图 (桌号牌 / 牌靴正面 / 音响格栅 / 出口牌) ---------------- */
  function tableSignTexture(t, num) { // 立式桌号牌面: 深底金框 + 桌号大字 + 桌名 + 盲注档位 (与悬浮桌名牌同口径 formatBB)
    var key = 'tsign' + t.id;
    if (texCache[key]) return texCache[key];
    var c = mkCanvas(512, 384), g = c.getContext('2d');
    var bg = g.createLinearGradient(0, 0, 0, 384);
    bg.addColorStop(0, '#221812'); bg.addColorStop(1, '#120c07');
    g.fillStyle = bg; g.fillRect(0, 0, 512, 384);
    g.strokeStyle = '#c9a227'; g.lineWidth = 8; g.strokeRect(14, 14, 484, 356);
    g.lineWidth = 2; g.strokeStyle = 'rgba(216,164,65,0.55)'; g.strokeRect(30, 30, 452, 324);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#f5d76e'; g.font = 'bold 168px sans-serif';
    g.fillText(String(num), 158, 168);
    g.font = 'bold 64px sans-serif'; g.fillText('号桌', 330, 168);
    g.fillStyle = 'rgba(245,215,110,0.75)'; g.fillRect(70, 262, 372, 3);
    var bbTxt = (window.PokerEngine && window.PokerEngine.formatBB)
      ? window.PokerEngine.formatBB(t.sb, t.bb) + '/' + window.PokerEngine.formatBB(t.bb, t.bb) : (t.sb + '/' + t.bb);
    g.fillStyle = '#f0e6cf'; g.font = 'bold 47px sans-serif';
    g.fillText(t.name + ' · 盲注 ' + bbTxt + ' BB', 256, 306);
    g.fillStyle = 'rgba(245,215,110,0.6)'; g.font = 'bold 21px sans-serif';
    g.fillText('T A N P A I   C A S I N O', 256, 62);
    var tex = new THREE.CanvasTexture(c);
    texCache[key] = tex;
    return tex;
  }
  function shoeFaceTexture() { // 牌靴正面: 旧版纯色酒红板; 新版深红缎面 + 金边 + 出牌槽 + 「摊牌」字标, 近看是器物不是色块
    if (texCache.shoeFace) return texCache.shoeFace;
    var c = mkCanvas(256, 128), g = c.getContext('2d');
    var bg = g.createLinearGradient(0, 0, 0, 128);
    bg.addColorStop(0, '#571e29'); bg.addColorStop(1, '#2a0a10');
    g.fillStyle = bg; g.fillRect(0, 0, 256, 128);
    g.strokeStyle = 'rgba(216,164,65,0.9)'; g.lineWidth = 4; g.strokeRect(6, 6, 244, 116);
    g.fillStyle = '#0d0508'; g.fillRect(28, 22, 200, 17); // 出牌槽 (深缝)
    g.fillStyle = 'rgba(255,255,255,0.20)'; g.fillRect(28, 39, 200, 3);
    g.fillStyle = '#f5d76e'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('摊 牌', 128, 76);
    g.fillStyle = 'rgba(245,215,110,0.65)'; g.font = 'bold 15px sans-serif';
    g.fillText('D E A L I N G   S H O E', 128, 106);
    var tex = new THREE.CanvasTexture(c);
    texCache.shoeFace = tex;
    return tex;
  }
  function speakerTexture() { // 高位音响正面: 深底 + 圆形低音单元 + 高音孔 + 网点格栅
    if (texCache.speaker) return texCache.speaker;
    var c = mkCanvas(128, 192), g = c.getContext('2d');
    g.fillStyle = '#101014'; g.fillRect(0, 0, 128, 192);
    g.strokeStyle = 'rgba(200,170,90,0.5)'; g.lineWidth = 3; g.strokeRect(5, 5, 118, 182);
    g.beginPath(); g.arc(64, 118, 42, 0, Math.PI * 2); g.fillStyle = '#1d1d24'; g.fill();
    g.lineWidth = 5; g.strokeStyle = '#33333e'; g.stroke();
    g.beginPath(); g.arc(64, 118, 24, 0, Math.PI * 2); g.fillStyle = '#26262e'; g.fill();
    g.beginPath(); g.arc(64, 118, 9, 0, Math.PI * 2); g.fillStyle = '#3c3c48'; g.fill();
    g.beginPath(); g.arc(64, 42, 13, 0, Math.PI * 2); g.fillStyle = '#26262e'; g.fill();
    g.lineWidth = 3; g.strokeStyle = '#3c3c48'; g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.10)';
    for (var gy = 8; gy < 192; gy += 7) for (var gx = 8; gx < 128; gx += 7) g.fillRect(gx, gy, 1.6, 1.6);
    var tex = new THREE.CanvasTexture(c);
    texCache.speaker = tex;
    return tex;
  }
  function exitTexture() { // 安全出口应急牌: 绿底白字 (自发光材质贴面, 远看也认得出)
    if (texCache.exitSign) return texCache.exitSign;
    var c = mkCanvas(256, 96), g = c.getContext('2d');
    g.fillStyle = '#0d7a3d'; g.fillRect(0, 0, 256, 96);
    g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 4; g.strokeRect(5, 5, 246, 86);
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 42px sans-serif'; g.fillText('安全出口', 128, 40);
    g.font = 'bold 19px sans-serif'; g.fillText('E X I T', 128, 74);
    var tex = new THREE.CanvasTexture(c);
    texCache.exitSign = tex;
    return tex;
  }

  /* ---------------- v1.13 场景叙事层: 楼梯 / 红绳围观者 / 棕榈 / 拱形扇窗 ----------------
   * 全部原创布局与造型, 只做氛围: 围观者用最简几何 (每人 ≤5 件), 静态结构 + 待机微动, 不参与对局。 */
  var _archTex = null;
  function archWindowTexture() { // 拱形扇窗: 暖琥珀玻璃 + 放射状窗棂 + 深金拱框 (透明底, 贴平面)
    if (_archTex) return _archTex;
    var c = mkCanvas(256, 384), g = c.getContext('2d'); // 新画布默认透明底, 无需 clearRect
    function archPath(inset) {
      g.beginPath();
      g.moveTo(28 + inset, 372);
      g.lineTo(28 + inset, 128);
      g.arc(128, 128, 100 - inset, Math.PI, 0);
      g.lineTo(228 - inset, 372);
      g.closePath();
    }
    var rg = g.createLinearGradient(0, 0, 0, 384); // v3: 窗外夜景 — 深蓝紫夜空渐变 + 星 + 月 + 远楼剪影
    rg.addColorStop(0, '#232c52'); rg.addColorStop(0.55, '#141a38'); rg.addColorStop(1, '#0a0d20');
    archPath(0); g.fillStyle = rg; g.fill();
    g.save(); archPath(0); g.clip();
    var seedW = 17; function rndW() { seedW = (seedW * 16807) % 2147483647; return seedW / 2147483647; }
    for (var st = 0; st < 90; st++) { // 星点
      g.fillStyle = 'rgba(255,246,220,' + (0.25 + rndW() * 0.65) + ')';
      var sr = rndW() < 0.12 ? 2.2 : 1.2;
      g.fillRect(20 + rndW() * 216, 16 + rndW() * 210, sr, sr);
    }
    g.beginPath(); g.arc(172, 108, 19, 0, Math.PI * 2); g.fillStyle = '#f4ead0'; g.fill(); // 月
    g.beginPath(); g.arc(172, 108, 30, 0, Math.PI * 2); g.strokeStyle = 'rgba(244,234,208,0.25)'; g.lineWidth = 7; g.stroke();
    g.fillStyle = '#070a18'; // 远楼剪影 (底部参差楼体 + 点点窗光)
    var bx = 18;
    while (bx < 226) {
      var bw = 16 + rndW() * 26, bh = 44 + rndW() * 78;
      g.fillRect(bx, 372 - bh, bw, bh);
      g.fillStyle = 'rgba(255,196,110,0.75)';
      for (var wy = 372 - bh + 8; wy < 360; wy += 11) for (var wx = bx + 4; wx < bx + bw - 4; wx += 8)
        if (rndW() < 0.4) g.fillRect(wx, wy, 3, 4);
      g.fillStyle = '#070a18';
      bx += bw + 3;
    }
    g.strokeStyle = 'rgba(24,12,6,0.9)'; g.lineWidth = 7; // 扇形窗棂: 自拱顶圆心放射
    for (var i = 0; i <= 6; i++) {
      var a = Math.PI + i * Math.PI / 6;
      g.beginPath(); g.moveTo(128, 128);
      g.lineTo(128 + Math.cos(a) * 108, 128 + Math.sin(a) * 108); g.stroke();
    }
    g.beginPath(); g.arc(128, 128, 52, Math.PI, 0); g.stroke();
    g.lineWidth = 6; // 横档
    [190, 258, 326].forEach(function (y) { g.beginPath(); g.moveTo(24, y); g.lineTo(232, y); g.stroke(); });
    g.restore();
    archPath(0); g.strokeStyle = '#8a6420'; g.lineWidth = 13; g.stroke();
    archPath(9); g.strokeStyle = 'rgba(30,14,4,0.9)'; g.lineWidth = 4; g.stroke();
    _archTex = new THREE.CanvasTexture(c);
    return _archTex;
  }
  function makeGuest(i) { // 围观者: 男=西装筒身, 女=礼服 Lathe; 头+发盖 (+线三精修配饰后个别 6-7 件)
    /* 线三第五轮降段回收: 围观者最近机位也在 8m 开外 (大厅出生点约 13m、入座约 21m),
     * 头/发盖 (10,8)->(6,5)、礼服 Lathe 10->8、躯干 10->8、腿 8->6、礼帽 12->8、发髻 (8,6)->(6,5),
     * 静态 -2,544 tris; 近景裁图对照无可辨差异 (见 PROGRESS 第五轮)。 */
    var grp = new THREE.Group();
    var female = i % 3 === 1;
    var suitCols = [0x26232c, 0x33302e, 0x1f2a38, 0x3a2430, 0x2c3436];
    var dressCols = [0x711c2a, 0x27435f, 0x54304e, 0x6e5636];
    /* 线三精修: 围观者去复制人——旧版 12 人同肤色同发色池 (4 色) 同身高, 排成一排像兵马俑。
     * 本轮: 肤色 3 档、发色 6 色 (含花白/栗色)、发盖加厚加大 (旧发盖太薄, 远看人人像光头)、
     * 男士隔人配领带/个别人戴礼帽、女士隔人加发髻, 身高错落在摆放处缩放。 */
    var skinMat = stdMat('guestSkin' + (i % 3), { color: [0xf2c49b, 0xd9a066, 0x9c6b43][i % 3], roughness: 0.62 });
    if (female) {
      var pts = [];
      [[0.21, 0.02], [0.19, 0.3], [0.115, 0.62], [0.10, 0.78], [0.115, 0.95], [0.075, 1.04]].forEach(function (p) {
        pts.push(new THREE.Vector2(p[0], p[1]));
      });
      var dress = new THREE.Mesh(new THREE.LatheGeometry(pts, 8),
        new THREE.MeshStandardMaterial({ color: dressCols[i % dressCols.length], roughness: 0.6 }));
      dress.position.y = 0.42; grp.add(dress);
      var legsG = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 0.44, 6),
        stdMat('guestLeg', { color: 0x1c1a1e, roughness: 0.8 }));
      legsG.position.y = 0.22; grp.add(legsG);
    } else {
      var legs = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.135, 0.82, 6),
        stdMat('guestLeg', { color: 0x1c1a1e, roughness: 0.8 }));
      legs.position.y = 0.41; grp.add(legs);
      var torsoG = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.125, 0.62, 8),
        new THREE.MeshStandardMaterial({ color: suitCols[i % suitCols.length], roughness: 0.75 }));
      torsoG.position.y = 1.12; grp.add(torsoG);
      var shirtBit = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.3, 0.02),
        stdMat('guestShirt', { color: 0xe8e2d2, roughness: 0.7 }));
      shirtBit.position.set(0, 1.16, 0.135); grp.add(shirtBit);
      if (i % 2 === 0) { // 领带 (隔人一条, 三色轮换)
        var tie = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.3, 0.012),
          stdMat('guestTie' + (i % 3), { color: [0x8c1f2f, 0x27435f, 0xc9a227][i % 3], roughness: 0.6 }));
        tie.position.set(0, 1.15, 0.148); grp.add(tie);
      }
      if (i % 5 === 2) { // 礼帽 (个别男士): 帽檐 + 帽筒
        var brim = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.165, 0.016, 8),
          stdMat('guestHat', { color: 0x1c1a20, roughness: 0.85 }));
        brim.position.y = 1.665; grp.add(brim);
        var topHat = new THREE.Mesh(new THREE.CylinderGeometry(0.104, 0.112, 0.11, 8),
          stdMat('guestHat', { color: 0x1c1a20, roughness: 0.85 }));
        topHat.position.y = 1.72; grp.add(topHat);
      }
    }
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 6, 5), skinMat);
    head.position.y = 1.58; grp.add(head);
    var hair = new THREE.Mesh(new THREE.SphereGeometry(0.11, 6, 5),
      stdMat('guestHair' + (i % 6), { color: [0x191410, 0x3a2a18, 0x55504a, 0x0e0c0a, 0x8a8578, 0x6e3520][i % 6], roughness: 0.95 }));
    hair.position.set(0, 1.62, -0.02); hair.scale.set(1.03, 0.88, 1.03); grp.add(hair);
    if (female) {
      hair.scale.set(1.03, 1.5, 1.03); hair.position.y = 1.52;
      if (i % 2 === 0) { // 发髻 (隔位女士): 脑后小球, 与披发款分开
        var bun = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 5),
          stdMat('guestHair' + (i % 6), { color: [0x191410, 0x3a2a18, 0x55504a, 0x0e0c0a, 0x8a8578, 0x6e3520][i % 6], roughness: 0.95 }));
        bun.position.set(0, 1.66, -0.095); grp.add(bun);
      }
    }
    grp.userData.phase = i * 1.73;
    grp.userData.baseY = 0;
    return grp;
  }
  function buildBackdrop() {
    var goldMat = stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 });
    /* --- 楼梯 (左后方): 深木台阶 + 金栏杆, 通向二层回廊的想象空间 --- */
    var stair = new THREE.Group();
    stair.position.set(-16.5, 0, -8.5); stair.rotation.y = 0.95;
    var stepMat = new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.6 });
    var nSteps = 9;
    for (var si = 0; si < nSteps; si++) {
      var step = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.24, 0.62), stepMat);
      step.position.set(0, 0.12 + si * 0.26, -si * 0.6); stair.add(step);
      /* 线三精修: 红毯踏面 + 踏步前缘金条——旧台阶是整块木纹箱叠罗汉, 补这两样才读作「楼梯」而不是「木架子」。 */
      var runner = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.02, 0.56),
        stdMat('stairRunner', { color: 0x711c2a, roughness: 0.9 }));
      runner.position.set(0, 0.25 + si * 0.26, -si * 0.6); stair.add(runner);
      var nosing = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.03, 0.035),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      nosing.position.set(0, 0.225 + si * 0.26, -si * 0.6 + 0.30); stair.add(nosing);
    }
    var landing = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.24, 1.6), stepMat);
    landing.position.set(0, 0.12 + nSteps * 0.26, -nSteps * 0.6 - 0.5); stair.add(landing);
    var railLen = Math.sqrt(Math.pow(nSteps * 0.6, 2) + Math.pow(nSteps * 0.26, 2));
    var rail = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, railLen, 8), goldMat);
    rail.position.set(1.18, 1.02 + (nSteps * 0.26) / 2, -(nSteps * 0.6) / 2);
    rail.rotation.x = Math.atan2(-(nSteps * 0.6), nSteps * 0.26); // 圆柱 Y 轴对齐到坡向 (上升且向 -Z)
    stair.add(rail);
    for (var bi = 0; bi < 6; bi++) {
      var bal = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.8, 6), goldMat);
      var bs = bi * 1.5;
      bal.position.set(1.18, 0.55 + bs * 0.26, -bs * 0.6); stair.add(bal);
    }
    var newel = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), goldMat);
    newel.position.set(1.18, 1.0, 0.15); stair.add(newel);
    scene.add(stair);
    /* --- 红绳隔离带 + 围观者 (后场横排, 面向牌桌) --- */
    var ropeGrp = new THREE.Group(); scene.add(ropeGrp);
    var ropeMat = stdMat('rope', { color: 0x8c1f2f, roughness: 0.85 });
    var postXs = [];
    for (var px = -11.5; px <= 11.51; px += 2.875) postXs.push(px);
    postXs.forEach(function (x) {
      var post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.92, 8), goldMat);
      post.position.set(x, 0.46, -12.4); ropeGrp.add(post);
      var knob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), goldMat);
      knob.position.set(x, 0.96, -12.4); ropeGrp.add(knob);
      var foot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.04, 12), goldMat);
      foot.position.set(x, 0.02, -12.4); ropeGrp.add(foot);
    });
    for (var sp = 0; sp < postXs.length - 1; sp++) { // 线三精修: 绳索改贝塞尔悬链管 (控制点下压出垂弧), 旧两段圆柱在跨中是硬折角 V 形; 桩环境无 TubeGeometry 时回退两段圆柱
      var x0 = postXs[sp], x1 = postXs[sp + 1], xm = (x0 + x1) / 2;
      var ropeMesh = null;
      if (THREE.TubeGeometry && THREE.QuadraticBezierCurve3) {
        try {
          var curve = new THREE.QuadraticBezierCurve3(
            new THREE.Vector3(x0, 0.9, -12.4), new THREE.Vector3(xm, 0.62, -12.4), new THREE.Vector3(x1, 0.9, -12.4));
          ropeMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 10, 0.032, 5), ropeMat);
        } catch (e) { ropeMesh = null; }
      }
      if (ropeMesh) { ropeGrp.add(ropeMesh); continue; }
      [[x0, 0.9, xm, 0.7], [xm, 0.7, x1, 0.9]].forEach(function (seg) {
        var dx = seg[2] - seg[0], dy = seg[3] - seg[1];
        var len = Math.sqrt(dx * dx + dy * dy);
        var rope = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, len, 7), ropeMat);
        rope.position.set((seg[0] + seg[2]) / 2, (seg[1] + seg[3]) / 2, -12.4);
        rope.rotation.z = Math.atan2(-dx, dy); // 圆柱 Y 轴对齐到段方向 (dx,dy)
        ropeGrp.add(rope);
      });
    }
    for (var gi = 0; gi < 12; gi++) {
      var guest = makeGuest(gi);
      guest.scale.setScalar(0.94 + ((gi * 29) % 10) * 0.016); // 线三精修: 身高 0.94~1.08 错落, 破「同一模子量产」感
      var gx = -11 + gi * 2.0 + ((gi * 37) % 10) / 14;
      guest.position.set(gx, 0, -13.35 - ((gi * 53) % 10) / 22);
      guest.lookAt(gx * 0.6, 0, 0);
      guest.userData.baseRotY = guest.rotation.y; // 待机转头在朝向基准上小幅摆动
      scene.add(guest);
      crowdFigs.push(guest);
    }
    /* --- 棕榈 (四角点缀): 陶土盆 + 弯干 + 羽状叶冠 (线三第七轮降段: 单棵 680->360, 四棵静态 -1,280; 盆 10->8、盆口环 6/12->4/8、土面 10->8、干 7->5、叶锥 5 段闭口->4 段开口、椰子 7/5->5/3、影盘 20->12; 最近标准机位 14.6m 外目检无差, 见本轮小节) --- */
    [[-14.5, 5.5], [14.5, 5.5], [-13.8, -14.8], [15.5, -13.5]].forEach(function (pp, pi) {
      addCollider(pp[0], pp[1], 0.62); // 棕榈陶盆碰撞
      var palm = new THREE.Group(); palm.position.set(pp[0], 0, pp[1]);
      var pot = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.26, 0.55, 8),
        stdMat('palmPot', { color: 0x6e4526, roughness: 0.8 }));
      pot.position.y = 0.28; palm.add(pot);
      var potRim = new THREE.Mesh(new THREE.TorusGeometry(0.335, 0.028, 4, 8),
        stdMat('palmPot', { color: 0x6e4526, roughness: 0.8 }));
      potRim.rotation.x = Math.PI / 2; potRim.position.y = 0.56; palm.add(potRim); // 线三精修: 盆口卷边 + 土面, 盆不再是光筒
      var soil = new THREE.Mesh(new THREE.CircleGeometry(0.31, 8),
        stdMat('palmSoil', { color: 0x2a1a0e, roughness: 1 }));
      soil.rotation.x = -Math.PI / 2; soil.position.y = 0.545; palm.add(soil);
      var trunkMat = stdMat('palmTrunk', { color: 0x5a4630, roughness: 0.95 });
      for (var ts = 0; ts < 3; ts++) {
        var segT = new THREE.Mesh(new THREE.CylinderGeometry(0.075 - ts * 0.012, 0.09 - ts * 0.012, 0.62, 5), trunkMat);
        segT.position.set(ts * 0.07 * (pi % 2 ? 1 : -1), 0.8 + ts * 0.55, 0); segT.rotation.z = (pi % 2 ? -1 : 1) * 0.1; palm.add(segT);
      }
      var leafMat = stdMat('palmLeaf', { color: 0x2c5d33, roughness: 0.9, side: THREE.DoubleSide });
      var leafMat2 = stdMat('palmLeaf2', { color: 0x38703d, roughness: 0.9, side: THREE.DoubleSide }); // 线三精修: 双色叶 (新叶亮/老叶沉) 破复制感
      for (var lf = 0; lf < 9; lf++) {
        /* 线三精修: 叶改两段式——基段上扬 + 末段下垂, 旧单锥直插读作「扫帚」; 叶数 7->9 且长短交错, 冠形才蓬松。 */
        var pivot = new THREE.Group();
        pivot.position.set(0.14 * (pi % 2 ? 1 : -1), 2.42, 0);
        pivot.rotation.y = lf / 9 * Math.PI * 2 + pi + (lf % 2) * 0.16;
        var lm = (lf % 3 === 0) ? leafMat2 : leafMat;
        /* 线三第七轮: 叶锥降段——最近标准机位 14.6m 开外, 叶长约 1m、叶宽约 10px;
         * 4 段 + 去底盖 (底盖藏在叶冠内、朝下不可见; 锥侧退化四边形仍计 2 三角, 故单锥 15->8)。
         * 叶数 9 不变, 冠形不改。 */
        var frond = new THREE.Mesh(new THREE.ConeGeometry(0.13, 1.05 + (lf % 3) * 0.16, 4, 1, true), lm);
        frond.scale.set(1, 1, 0.16);
        frond.position.y = 0.48; pivot.add(frond);
        var tip = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.62, 4, 1, true), lm);
        tip.scale.set(1, 1, 0.16);
        tip.position.set(0, 0.98, 0.13); tip.rotation.x = 0.62; pivot.add(tip);
        pivot.rotation.x = 1.06 + (lf % 3) * 0.12; // 向外下垂
        palm.add(pivot);
      }
      [-0.09, 0.1].forEach(function (cnx) { // 椰子簇 (冠下两颗; 线三第七轮: 7/5->5/3, 0.062m 在 14.6m 外约 6px)
        var coco = new THREE.Mesh(new THREE.SphereGeometry(0.062, 5, 3),
          stdMat('palmCoco', { color: 0x4a3418, roughness: 0.9 }));
        coco.position.set(cnx, 2.3, 0.05); palm.add(coco);
      });
      var pShadow = shadowDisc(0.55, 0.4, 12); pShadow.position.y = 0.012; palm.add(pShadow);
      scene.add(palm);
    });
    /* --- 拱形扇窗 (后墙三扇, 暖光背板) --- */
    [72, 90, 108].forEach(function (deg) {
      var a = deg * Math.PI / 180;
      var wx = Math.sin(a) * 26.2, wz = -Math.cos(a) * 26.2;
      var winFrame = new THREE.Mesh(new THREE.BoxGeometry(2.9, 4.2, 0.09), // 线三精修: 窗框体 (深铜)——旧窗是单张贴图平面贴墙, 斜看零厚度; 框体 + 窗台让窗成为墙上的构件
        stdMat('winFrame', { color: 0x2a1a0c, roughness: 0.45, metalness: 0.35 }));
      winFrame.position.set(wx * 1.004, 4.7, wz * 1.004);
      winFrame.lookAt(0, 4.7, 0);
      scene.add(winFrame);
      var win = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 3.9),
        new THREE.MeshBasicMaterial({ map: archWindowTexture(), transparent: true }));
      win.position.set(wx, 4.7, wz);
      win.lookAt(0, 4.4, 0);
      scene.add(win);
      var sill = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.11, 0.2),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      sill.position.set(wx * 0.995, 2.62, wz * 0.995);
      sill.lookAt(0, 2.62, 0);
      scene.add(sill);
      var wGlow = glowSprite(0xffb45c, 3.8, 0.15); // v3.4: 窗前暖光晕收紧降透, 减少背景泛光洗色
      wGlow.position.set(wx * 0.97, 4.6, wz * 0.97);
      scene.add(wGlow);
    });
  }

  /* ---------------- 牌桌搭建 ---------------- */
  function seatAngle(n, i) { return (i / n) * Math.PI * 2 + Math.PI / 2; }

  function buildTable(t, pos) {
    var grp = new THREE.Group(); grp.position.copy(pos);
    var lodParts = []; // 线三第四轮: 本桌可降段件登记, 函数末尾 lodRegister
    var R = t.seats >= 6 ? 2.6 : (t.seats === 3 ? 1.9 : 1.6);
    // 地毯 + 假阴影 + 暖光池 (都在桌组外层地面, y 逐层错开防闪烁)
    var carpet = new THREE.Mesh(new THREE.CircleGeometry(R + 1.7, 30),
      new THREE.MeshStandardMaterial({ map: carpetTexture(), roughness: 0.95 }));
    carpet.rotation.x = -Math.PI / 2; carpet.position.y = 0.01;
    scene.add(carpet); carpet.position.x = pos.x; carpet.position.z = pos.z;
    lodPart(lodParts, carpet, new THREE.CircleGeometry(R + 1.7, 16));
    var pool = new THREE.Mesh(new THREE.CircleGeometry(R + 1.1, 26),
      new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xffca7a, transparent: true, opacity: 0.10, blending: THREE.AdditiveBlending, depthWrite: false })); // v3.4: 0.16->0.10, 桌面光池此前给台呢盖了一层雾
    pool.rotation.x = -Math.PI / 2; pool.position.set(pos.x, 0.016, pos.z);
    scene.add(pool);
    lodPart(lodParts, pool, new THREE.CircleGeometry(R + 1.1, 14));
    var felt = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.18, 36),
      new THREE.MeshStandardMaterial({ map: feltTexture(), bumpMap: feltTexture(), bumpScale: 0.055, roughness: 0.96, envMapIntensity: 0.12 })); // v3.5: bumpMap 复用台呢图, 织物颗粒在主光下有微起伏; 线三第二轮: 只动台呢自身——env 0.25->0.12 砍环境泛光、粗糙 0.92->0.96, 配合贴图再压一档 (见 feltTexture), 不动桌面光池与主光强度
    felt.position.y = 0.95; felt.receiveShadow = true; grp.add(felt);
    lodPart(lodParts, felt, new THREE.CylinderGeometry(R, R, 0.18, 20));
    var rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.12, 12, 40),
      new THREE.MeshStandardMaterial({ map: woodTexture(), bumpMap: woodTexture(), bumpScale: 0.018, roughness: 0.55, envMapIntensity: 0.3 }));
    rim.rotation.x = Math.PI / 2; rim.position.y = 1.02; grp.add(rim);
    lodPart(lodParts, rim, new THREE.TorusGeometry(R, 0.12, 8, 20)); // 960->320 tris: 环带是单桌最大静态件, 远距下 20 段轮廓差约 3cm
    var trim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.115, 0.016, 8, 40),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    trim.rotation.x = Math.PI / 2; trim.position.y = 1.06; grp.add(trim);
    lodPart(lodParts, trim, new THREE.TorusGeometry(R + 0.115, 0.016, 5, 16));
    /* 线三精修: 桌沿分层——旧桌沿只有一根光管圆环, 侧面看是一条弧线。
     * 补上沿木线脚 (圆环上方收边) + 下沿金线 + 桌身木裙 (台呢圆柱之下收分 taper, 裙面正好落在木纹回纹带上),
     * 桌子从「飞碟」变成有剖面层次的家具。 */
    var bead = new THREE.Mesh(new THREE.TorusGeometry(R + 0.015, 0.026, 7, 32),
      new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.5 }));
    bead.rotation.x = Math.PI / 2; bead.position.y = 1.115; grp.add(bead);
    lodPart(lodParts, bead, new THREE.TorusGeometry(R + 0.015, 0.026, 5, 16));
    var beadGold = new THREE.Mesh(new THREE.TorusGeometry(R + 0.10, 0.013, 6, 32),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    beadGold.rotation.x = Math.PI / 2; beadGold.position.y = 0.945; grp.add(beadGold);
    lodPart(lodParts, beadGold, new THREE.TorusGeometry(R + 0.10, 0.013, 5, 16));
    var skirt = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.02, R - 0.22, 0.42, 36, 1, true),
      new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.6, side: THREE.DoubleSide }));
    skirt.position.y = 0.68; grp.add(skirt);
    lodPart(lodParts, skirt, new THREE.CylinderGeometry(R + 0.02, R - 0.22, 0.42, 20, 1, true));
    var base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.48, 0.9, 12),
      stdMat('tableBase', { color: 0x24242a, roughness: 0.45, metalness: 0.35 }));
    base.position.y = 0.45; grp.add(base);
    var baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.02, 8, 20),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    baseRing.rotation.x = Math.PI / 2; baseRing.position.y = 0.06; grp.add(baseRing);
    lodPart(lodParts, baseRing, new THREE.TorusGeometry(0.47, 0.02, 6, 12));
    var tShadow = shadowDisc(R + 0.55, 0.5); tShadow.position.y = 0.006; grp.add(tShadow);
    lodPart(lodParts, tShadow, new THREE.CircleGeometry(R + 0.55, 12));
    var seats = [], chairs = [];
    var chairPostLo = new THREE.CylinderGeometry(0.05, 0.07, 0.42, 6); // 椅柱/椅脚 lo 几何 (本桌椅共用一份)
    var chairFootLo = new THREE.CylinderGeometry(0.26, 0.3, 0.05, 10);
    for (var i = 0; i < t.seats; i++) {
      var ang = seatAngle(t.seats, i);
      var sx = Math.cos(ang) * (R + 0.75), sz = Math.sin(ang) * (R + 0.75);
      var chair = makeChair();
      lodPart(lodParts, chair.children[3], chairPostLo); // makeChair 子序: 坐垫/靠背/金边/椅柱/椅脚
      lodPart(lodParts, chair.children[4], chairFootLo);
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
    // v3: 荷官区道具 — 发牌盒 (shoe, 斜面开口 + 金边) 与弃牌盒 (暗红内衬 + 边栏)
    var shoeGrp = new THREE.Group(); shoeGrp.position.set(-0.68, 1.04, -(R - 0.55)); shoeGrp.rotation.y = 0.38;
    var shoeBody = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.17, 0.46),
      stdMat('shoeBody', { color: 0x1c1a20, roughness: 0.35, metalness: 0.3 }));
    shoeBody.position.y = 0.085; shoeGrp.add(shoeBody);
    var shoeFace = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.13, 0.03),
      new THREE.MeshStandardMaterial({ map: shoeFaceTexture(), roughness: 0.4 })); // 线三第三轮: 正面换器物贴图 (金边/出牌槽/字标)
    shoeFace.position.set(0, 0.10, 0.235); shoeFace.rotation.x = -0.42; shoeGrp.add(shoeFace);
    var shoeTrim = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.018, 0.47),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    shoeTrim.position.y = 0.175; shoeGrp.add(shoeTrim);
    var shoeCard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.006, 0.30), // 线三精修: 牌靴口探出的半张牌 (牌背朝上), 牌靴从「黑盒子」变成有功能的器物
      [deckSide, deckSide, deckTop, deckSide, deckSide, deckSide]);
    shoeCard.position.set(0, 0.085, 0.30); shoeCard.rotation.x = -0.18; shoeGrp.add(shoeCard);
    grp.add(shoeGrp);
    var trayGrp = new THREE.Group(); trayGrp.position.set(1.02, 1.045, -(R - 0.72)); trayGrp.rotation.y = -0.3;
    var trayBase = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.025, 0.48),
      stdMat('shoeBody', { color: 0x1c1a20, roughness: 0.35, metalness: 0.3 }));
    trayGrp.add(trayBase);
    var trayIn = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.012, 0.43),
      stdMat('trayIn', { color: 0x571e29, roughness: 0.8 }));
    trayIn.position.y = 0.016; trayGrp.add(trayIn);
    [-1, 1].forEach(function (rs) {
      var rail = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.05, 0.48),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      rail.position.set(0.17 * rs, 0.03, 0); trayGrp.add(rail);
    });
    for (var dc = 0; dc < 3; dc++) { // 线三精修: 弃牌盒里垫三张弃牌 (微旋叠放, 牌背朝上), 空盒子自此有「用过」的痕迹
      var dcard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.004, 0.34),
        [deckSide, deckSide, deckTop, deckSide, deckSide, deckSide]);
      dcard.position.set((dc - 1) * 0.012, 0.026 + dc * 0.005, (dc % 2) * 0.01 - 0.005);
      dcard.rotation.y = (dc - 1) * 0.14; trayGrp.add(dcard);
    }
    grp.add(trayGrp);
    /* 线三第三轮: 荷官器具补全——切牌卡 + 荷官筹码托 + 立式桌号牌 (均为极小几何, 账在 PROGRESS) */
    var cutCard = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.005, 0.35), // 切牌卡: 亮黄塑料卡平放在牌靴前, 是桌面上最跳的一块色, 真实牌局标配
      new THREE.MeshStandardMaterial({ color: 0xf2c230, roughness: 0.45, envMapIntensity: 0.5 }));
    cutCard.position.set(-0.38, 1.047, -(R - 0.98)); cutCard.rotation.y = -0.34; grp.add(cutCard);
    var dTray = new THREE.Group(); dTray.position.set(0.02, 1.045, -(R - 0.60)); // 荷官筹码托: 牌堆与牌靴之间, 荷官正手位
    var dTrayBase = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.022, 0.18),
      stdMat('shoeBody', { color: 0x1c1a20, roughness: 0.35, metalness: 0.3 }));
    dTray.add(dTrayBase);
    var dChipGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.018, 8);
    var dChipGeoLo = new THREE.CylinderGeometry(0.05, 0.05, 0.018, 6);
    var dStackH = [2, 3, 2, 2];
    for (var dti = 0; dti < 4; dti++) {
      var dMats = chipMats(CHIP_COLORS[dti % CHIP_COLORS.length]);
      for (var dth = 0; dth < dStackH[dti]; dth++) {
        var dchip = new THREE.Mesh(dChipGeo, dMats);
        lodPart(lodParts, dchip, dChipGeoLo);
        dchip.position.set(-0.195 + dti * 0.13, 0.020 + dth * 0.0185, 0);
        dTray.add(dchip);
      }
    }
    grp.add(dTray);
    var tNum = tableOrder.length + 1; // buildTable 按桌序调用, push 在函数后段, 此刻 length 即已建桌数
    var signGrp = new THREE.Group();
    var sAng = -Math.PI / 2 - 0.85; // 落点: 地面立牌 (桌外地毯边, 荷官左前方)——台面荷官区已有牌堆/牌靴/双托, 再塞立牌必与小桌的牌靴/座位筹码架打架, 地面立牌是扑克室常见的迎宾式桌号牌且零对局干扰
    signGrp.position.set(Math.cos(sAng) * (R + 1.25), 0, Math.sin(sAng) * (R + 1.25));
    signGrp.rotation.y = Math.PI / 2 - sAng; // 牌面朝外 (迎走近的玩家), 背面同图, 桌侧回看也能读
    var signBase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.035, 0.30),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    signBase.position.y = 0.018; signGrp.add(signBase);
    [-0.19, 0.19].forEach(function (px) {
      var post = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.56, 0.045),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      post.position.set(px, 0.31, 0); signGrp.add(post);
    });
    var signTexMat = new THREE.MeshStandardMaterial({ map: tableSignTexture(t, tNum), roughness: 0.5 });
    var signBackTex = tableSignTexture(t, tNum).clone(); // 背面须水平翻转: 同一张图贴 -z 面会镜像, 字会反
    if (THREE.RepeatWrapping !== undefined) signBackTex.wrapS = THREE.RepeatWrapping;
    if (signBackTex.repeat && signBackTex.repeat.set) signBackTex.repeat.set(-1, 1);
    signBackTex.needsUpdate = true;
    var signBackMat = new THREE.MeshStandardMaterial({ map: signBackTex, roughness: 0.5 });
    var signEdgeMat = stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 });
    var signPanel = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.50, 0.03),
      [signEdgeMat, signEdgeMat, signEdgeMat, signEdgeMat, signTexMat, signBackMat]); // 正反两面同图且都正读
    signPanel.position.y = 0.86; signGrp.add(signPanel);
    grp.add(signGrp);
    addCollider(pos.x + signGrp.position.x, pos.z + signGrp.position.z, 0.34); // 立牌不可穿
    // v3: 每座位前的筹码架; 线三精修: 三枚平铺示意筹码 -> 三摞筹码塔 (高 2/4/3 错落, 与对局中的下注筹码塔同语言) + 托盘加两道分隔棱
    var rackGrps = []; // Komorebi 接入后需隐藏的本桌程序化道具收集 (牌堆/牌靴/弃牌盒/荷官托/座位筹码架)
    var stackChipGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.02, 10); // 10 段够圆 (筹码直径 11cm, 近景也不显棱), 省约 1/5 塔面数
    var stackChipGeoLo = new THREE.CylinderGeometry(0.055, 0.055, 0.02, 6); // 线三第四轮: 远桌筹码塔降到 6 段 (塔是远桌第二大静态项)
    for (var rk = 0; rk < t.seats; rk++) {
      var rang = seatAngle(t.seats, rk);
      var rack = new THREE.Group();
      rack.position.set(Math.cos(rang) * (R - 0.02), 1.10, Math.sin(rang) * (R - 0.02));
      rack.rotation.y = -rang + Math.PI / 2;
      var tray = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.022, 0.17),
        stdMat('rackTray', { color: 0x241a12, roughness: 0.5 }));
      rack.add(tray);
      [-0.055, 0.055].forEach(function (dvx) {
        var divider = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.15),
          stdMat('rackTray', { color: 0x241a12, roughness: 0.5 }));
        divider.position.set(dvx, 0.016, 0); rack.add(divider);
      });
      var stackH = [2, 4, 3];
      for (var rc = 0; rc < 3; rc++) {
        var stackMats = chipMats(CHIP_COLORS[(rk + rc) % CHIP_COLORS.length]);
        for (var rh = 0; rh < stackH[rc]; rh++) {
          var schip = new THREE.Mesh(stackChipGeo, stackMats);
          lodPart(lodParts, schip, stackChipGeoLo);
          schip.position.set(-0.11 + rc * 0.11, 0.021 + rh * 0.0205, 0);
          schip.castShadow = true;
          rack.add(schip);
        }
      }
      rackGrps.push(rack);
      grp.add(rack);
    }
    // v1.6: 桌名牌盲注也按 BB 显示, 与全站统一走引擎的 formatBB (casino3d 不另拼格式)
    var bbTxt = (window.PokerEngine && window.PokerEngine.formatBB)
      ? window.PokerEngine.formatBB(t.sb, t.bb) + '/' + window.PokerEngine.formatBB(t.bb, t.bb) : (t.sb + '/' + t.bb);
    var title = makeLabel(t.name + ' · 盲注 ' + bbTxt, '#ffffff', 2.6, 0.65);
    title.position.set(0, 2.75, 0); grp.add(title);
    grp.traverse(function (o) { o.userData.tableId = t.id; });
    scene.add(grp);
    lodRegister(pos.x, pos.z, lodParts);
    tableOrder.push(t.id);
    tables[t.id] = {
      group: grp, dealer: dealer, center: pos.clone(), seats: seats, chairs: chairs, title: title, R: R,
      deckMesh: deckMesh, cfg: t,
      builtProps: [deckMesh, shoeGrp, trayGrp, dTray].concat(rackGrps), // Komorebi 接入成功后隐藏 (接入失败保持原样)
      rt: {
        figGroup: null, figKey: '', figs: [], actorSlot: -1, cardMeshes: {}, chipGroup: null,
        handIndex: -1, boardCount: 0, potShown: -1, mySlot: -1,
        shakeT: 0, highlights: [], pulses: [], turnRing: null
      }
    };
    // 碰撞: 半径覆盖台面+椅子 (R+0.75 椅位 + 椅深) 与荷官裙摆, 第一人称不得穿入
    addCollider(pos.x, pos.z, R + 1.02);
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
  function flyTo(mesh, from, to, delay, dur, temp, flip) {
    mesh.position.copy(from);
    mesh.visible = true;
    if (flip) mesh.rotation.x = -Math.PI; // 翻牌起手: 背面朝上
    var glow = claimGlow();
    if (glow) { glow.visible = true; glow.position.copy(from); }
    flyAnims.push({
      mesh: mesh, from: from.clone(), to: to.clone(), t: -(delay || 0), dur: dur || 0.5,
      temp: !!temp, ease: temp ? 'inout' : 'out', glow: glow, flip: !!flip
    });
  }

  /* 第一人称眼位: v1.13 拉近到「坐在桌边」— 眼位只在桌沿外 0.18, 对面上半身更大更近 */
  function applySeatCamera(tb, slot) {
    var n = tb.cfg.seats;
    var seat = tb.seats[slot % n];
    var dir = new THREE.Vector3(seat.x - tb.center.x, 0, seat.z - tb.center.z).normalize();
    fpEye = new THREE.Vector3(seat.x - dir.x * 0.57, 1.40, seat.z - dir.z * 0.57); // 眼位 = 座位向桌心回退 0.57 (与旧圆桌口径等价: 座距 R+0.75 时即中心 + dir*(R+0.18); 椭圆桌按实际座位算)
    fpLook = new THREE.Vector3(tb.center.x - dir.x * 0.1, 1.02, tb.center.z - dir.z * 0.1);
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

    /* --- v3 身体语言触发 (只读过滤视图的公开状态变化: 弃牌/摊牌结果/行动者轮换) ---
     * 手势在 fig 重建后按 slot 暂存, 下方 figs 就绪时注入 userData.gesture, animate 里包络驱动。 */
    var prevP = rt.prevPlayers || {};
    var gestures = {};
    view.players.forEach(function (p, slot) {
      var pv = prevP[p.id];
      if (pv && !pv.folded && p.folded) gestures[slot] = { type: 'fold', t: 0, dur: 1.1 };
      if (pv && pv.actorId !== view.actorId && view.actorId === p.id && !p.folded) gestures[slot] = { type: 'act', t: 0, dur: 0.8 };
    });
    if (view.phase === 'complete' && view.result && view.result.winners && rt.prevPhase !== 'complete') {
      var winIds = {};
      view.result.winners.forEach(function (w) { winIds[w.id] = true; });
      view.players.forEach(function (p, slot) {
        if (p.id === myId) return;
        if (winIds[p.id]) gestures[slot] = { type: 'win', t: 0, dur: 1.6 };
        else if (!p.folded) gestures[slot] = { type: 'lose', t: 0, dur: 1.2 };
      });
    }
    rt.prevPhase = view.phase;
    var snap = {};
    view.players.forEach(function (p) { snap[p.id] = { folded: !!p.folded, actorId: view.actorId }; });
    rt.prevPlayers = snap;

    /* --- 对手/自己化身 --- */
    var figKey = view.players.map(function (p) { return p.id + p.role + (p.folded ? 'F' : ''); }).join('|');
    if (figKey !== rt.figKey) {
      rt.figKey = figKey;
      if (rt.figGroup) { scene.remove(rt.figGroup); }
      rt.figGroup = new THREE.Group();
      rt.figs = [];
      view.players.forEach(function (p, slot) {
        if (p.id === myId) return; // 自己第一人称, 不在桌上放自己的化身
        var fig = makeFigureAuto(p.role); // GLB 模板就绪用 Blender 模型, 否则程序化人物
        var sp = tb.seats[slot % n];
        fig.position.copy(sp);
        fig.scale.setScalar(1.07); // v1.13: 人物整体放大, 对面坐着更有压迫感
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
        var lb = makeLabel(p.name === p.roleName ? p.name : (p.name + ' · ' + p.roleName), '#ffffff', 1.9, 0.48); // v3.1: AI 补位昵称即角色名, 相同时只显示一个 (原版出现「陈小刀 · 陈小刀」)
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
    // v3: 把本帧检测到的手势注入对应化身 (含表情联动: 赢池爽笑/输池哭 — 摊牌结果是公开信息)
    if (rt.figs && Object.keys(gestures).length) {
      rt.figs.forEach(function (f) {
        var g = gestures[f.userData.slot];
        if (g && !f.userData.gesture) {
          f.userData.gesture = g;
          if (g.type === 'win') setFigEmote(f, 'shuangxiao');
          else if (g.type === 'lose') setFigEmote(f, 'ku');
        }
      });
    }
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

    /* --- v1.13 前景手状态: 有底牌、未弃牌、本手未结束才举牌; 扇面牌面与过滤视图严格一致 (含蒙眼遮蔽) --- */
    var handUp = !!(view.me && view.me.hole && view.me.hole.length >= 2 && mySlot >= 0 &&
      view.players[mySlot] && !view.players[mySlot].folded && view.phase !== 'complete' && view.phase !== 'idle');
    fpHandState.target = handUp ? 1 : 0;
    if (handUp && fpHandState.fanCards.length === 2) {
      var fanHiIds = [];
      for (var fci = 0; fci < 2; fci++) {
        var hc = view.me.hole[fci];
        if (hc && !hc.masked) fanHiIds.push(hc.id);
        setCardFace(fpHandState.fanCards[fci], (hc && !hc.masked) ? hc : null, true); // v3.4: 扇面用 768x1152 高清贴图
      }
      /* v3.4: 高清贴图只保留当前底牌两张 — 换手后释放上一手的 H 贴图, 防整场累积爆显存;
       * 桌面牌走 'S' 缓存不受影响。 */
      (fpHandState.hiIds || []).forEach(function (oid) {
        if (fanHiIds.indexOf(oid) < 0 && texCache['H' + oid]) { texCache['H' + oid].dispose(); delete texCache['H' + oid]; }
      });
      fpHandState.hiIds = fanHiIds;
    }

    /* --- 牌面 --- */
    var newHand = view.handIndex !== rt.handIndex;
    if (newHand) { rt.handIndex = view.handIndex; rt.boardCount = 0; }
    function getMesh(key) {
      if (!rt.cardMeshes[key]) { var m = makeCardMesh(null); scene.add(m); rt.cardMeshes[key] = m; }
      return rt.cardMeshes[key];
    }
    // 底牌
    if (rt.km && rt.km.ready) kmSyncCards(tb, view, myId, newHand, handUp);
    else view.players.forEach(function (p, slot) {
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
        if (mine && handUp) { mesh.visible = false; continue; } // v1.13: 举牌时桌面上的本人底牌让位给前景扇面 (避免同屏重复)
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
          tb.dealer.dealT = 0.55;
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
        flyTo(bm, deckPos(tb), bt, (k - rt.boardCount) * 0.15, 0.5, false, true); // v3: 公共牌翻着发 (背面起手->翻正)
        tb.dealer.dealT = 0.55;
      } else if (!isFlying(bm)) bm.position.copy(bt);
    }
    if (view.board.length > rt.boardCount) rt.boardCount = view.board.length;
    // (Komorebi 牌路: 上方 if/else 已分流, kmSyncCards 自维护 rt.boardCount)

    /* --- 底池筹码 (v1.13: 整齐高塔码放 — 单色成塔, 塔阵绕底池位环列, 高度随金额) --- */
    if (rt.km && rt.km.ready) kmSyncChips(tb, view);
    else {
    if (view.pot !== rt.potShown) {
      rt.potShown = view.pot;
      if (rt.chipGroup) { scene.remove(rt.chipGroup); rt.chipGroup = null; }
      if (view.pot > 0) {
        rt.chipGroup = new THREE.Group();
        var total = Math.min(60, Math.max(2, Math.round(view.pot / 22)));
        var towers = Math.min(6, Math.ceil(total / 13));
        var pp0 = potPos(tb);
        for (var s = 0; s < towers; s++) {
          var h = Math.floor(total / towers) + (s < total % towers ? 1 : 0);
          var ta = towers === 1 ? 0 : (s / towers) * Math.PI * 2 + 0.5;
          var tx = towers === 1 ? pp0.x : pp0.x + Math.cos(ta) * 0.19;
          var tz = towers === 1 ? pp0.z : pp0.z + Math.sin(ta) * 0.15;
          for (var j = 0; j < h && j < 15; j++) {
            var chip = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.026, 24), chipMats(CHIP_COLORS[s % CHIP_COLORS.length]));
            chip.position.set(tx, pp0.y + 0.02 + j * 0.027, tz);
            chip.castShadow = true; chip.receiveShadow = true;
            rt.chipGroup.add(chip);
          }
        }
        scene.add(rt.chipGroup);
      }
    }
    if (rt.chipGroup) rt.chipGroup.visible = true;

    /* --- v1.13 每人本轮注额筹码塔 (座位前桌沿内侧, 随 streetBet 变化重建) --- */
    if (!rt.betGroups) { rt.betGroups = {}; rt.betShown = {}; }
    view.players.forEach(function (p, slot) {
      var bet = (!p.folded && p.streetBet) ? p.streetBet : 0;
      if (rt.betShown[slot] === bet) return;
      rt.betShown[slot] = bet;
      if (rt.betGroups[slot]) { scene.remove(rt.betGroups[slot]); rt.betGroups[slot] = null; }
      if (bet <= 0) return;
      var g = new THREE.Group();
      var cnt = Math.min(18, Math.max(1, Math.round(bet / 25)));
      var tw = cnt > 9 ? 2 : 1;
      for (var bt = 0; bt < tw; bt++) {
        var bh = Math.floor(cnt / tw) + (bt < cnt % tw ? 1 : 0);
        for (var bj = 0; bj < bh; bj++) {
          var bchip = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.026, 20), chipMats(CHIP_COLORS[(slot + bt) % CHIP_COLORS.length]));
          bchip.position.set((bt - (tw - 1) / 2) * 0.2, 0.02 + bj * 0.027, 0);
          bchip.castShadow = true;
          g.add(bchip);
        }
      }
      var bang = seatAngle(n, slot);
      g.position.set(tb.center.x + Math.cos(bang) * (tb.R - 0.34), 1.05, tb.center.z + Math.sin(bang) * (tb.R - 0.34));
      rt.betGroups[slot] = g;
      scene.add(g);
    });
    } // Komorebi 筹码路分支结束
  }

  /* ---------------- v1.13 技能能量流光 (fxAura) ----------------
   * 发动者在手部/牌面升起一圈按技能类别着色的流光环 +  orbiting 光点, 约 1.15 秒消退。
   * 调用点只有两处, 且都来自「接收者过滤后」的信息: ① app 的 driveFxFromLogs 钩子 (只读本人过滤日志);
   * ② fxSwap/fxRedraw 内部 (它们本身也只由过滤日志触发)。被骗者看到假技能的流光、第三方什么都看不到,
   * 与 v1.3 信息纪律严格一致 — 3D 层绝不从未过滤状态推断谁放了什么技能。 */
  var SKILL_FX = {};
  [['deck', '控牌洗牌', '飞牌换底', '魔术换景', '废牌回收', '暗度陈仓', '小偷小摸'],
   ['info', '听声辨点', '透视眼', '预言标记', '记号眼', '观察入微', '耳听八方', '狙击标记', '直觉感应', '窃取牌序', '一眼穿心', '心有灵犀'],
   ['disrupt', '梦境干扰', '飞针封穴', '死亡凝视', '催眠术', '发功蒙眼', '枪口逼牌', '以柔克刚', '赶尽杀绝', '请君入瓮', '雾里看花'],
   ['self', '搓牌变牌'],
   ['manip', '瞬间换牌', '借刀换牌', '移花接木', '烂牌翻身'],
   ['defense', '千术预警', '意念对抗', '暗中反制', '障眼遁术', '将计就计', '替身娃娃', '以身挡牌', '功力护罩', '以静制动', '反间之计', '睚眦必报', '反客为主', '死皮赖脸', '真假如梦'],
   ['passive', '狗屎运', '杀手直觉']].forEach(function (row) { for (var i = 1; i < row.length; i++) SKILL_FX[row[i]] = row[0]; });
  var AURA_COLORS = { deck: 0x2fe8b0, info: 0x59b7ff, disrupt: 0xb78cff, self: 0xffcf4d, manip: 0xff5f7a, defense: 0x9fd8ff, passive: 0xffa14d };
  var _auraRingGeoA = null, _auraRingGeoB = null;
  function fxAura(tableId, slot, skillName) {
    var tb = tables[tableId]; if (!tb || slot < 0) return;
    var cat = SKILL_FX[skillName] || 'self';
    var color = AURA_COLORS[cat] || 0xffcf4d;
    var anchor;
    if (tb.rt.mySlot === slot) { // 本人: 在自己桌沿底牌上方 (与前景扇面呼应)
      var hp = holePos(tb, slot, 0);
      anchor = new THREE.Vector3(hp.x, 1.34, hp.z);
    } else {
      var fig = null;
      (tb.rt.figs || []).forEach(function (f) { if (f.userData.slot === slot) fig = f; });
      if (fig && fig.userData.leanDir) anchor = new THREE.Vector3(fig.position.x + fig.userData.leanDir.x * 0.36, 1.14, fig.position.z + fig.userData.leanDir.z * 0.36);
      else { var hp2 = holePos(tb, slot, 0); anchor = new THREE.Vector3(hp2.x, 1.3, hp2.z); }
    }
    if (!_auraRingGeoA) { _auraRingGeoA = new THREE.TorusGeometry(0.30, 0.017, 8, 40); _auraRingGeoB = new THREE.TorusGeometry(0.45, 0.014, 8, 44); }
    var grp = new THREE.Group(); grp.position.copy(anchor);
    if (tb.rt.mySlot === slot) grp.scale.setScalar(0.55); // 本人锚点离镜头近, 整体缩小避免光环糊满画面
    var rings = [];
    [[_auraRingGeoA, Math.PI / 2, 0], [_auraRingGeoB, Math.PI / 2.6, 1.2], [_auraRingGeoA, 0.45, 2.4]].forEach(function (rc) {
      var m = new THREE.Mesh(rc[0], new THREE.MeshBasicMaterial({
        color: color, transparent: true, opacity: 0.65,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
      }));
      m.rotation.x = rc[1]; m.rotation.y = rc[2];
      grp.add(m); rings.push(m);
    });
    var core = glowSprite(color, 0.75, 0.3); grp.add(core);
    var sprites = [];
    for (var si = 0; si < 6; si++) { var sp = glowSprite(color, 0.17, 0.55); grp.add(sp); sprites.push(sp); }
    scene.add(grp);
    auras.push({ group: grp, ttl: 1.15, max: 1.15, rings: rings, sprites: sprites, core: core, spin: (slot % 2 ? -1 : 1), phase: Math.random() * 6 });
  }

  /* ---------------- 技能特效 (由 app 按「我的过滤日志」驱动) ---------------- */
  function fxSwap(tableId, slotA, slotB) {
    var tb = tables[tableId]; if (!tb || slotA < 0 || slotB < 0) return;
    var a = holePos(tb, slotA, 0), b = holePos(tb, slotB, 0);
    var m1 = makeCardMesh(null); scene.add(m1); flyTo(m1, a, b, 0, 0.6, true);
    var m2 = makeCardMesh(null); scene.add(m2); flyTo(m2, b, a, 0, 0.6, true);
    fxAura(tableId, slotA, '瞬间换牌'); fxAura(tableId, slotB, '瞬间换牌');
  }
  function fxRedraw(tableId, slot) {
    var tb = tables[tableId]; if (!tb || slot < 0) return;
    var hp = holePos(tb, slot, 0);
    var m1 = makeCardMesh(null); scene.add(m1); flyTo(m1, hp, deckPos(tb), 0, 0.45, true);
    var m2 = makeCardMesh(null); scene.add(m2); flyTo(m2, deckPos(tb), hp, 0.45, 0.45, true);
    tb.dealer.dealT = 0.55;
    fxAura(tableId, slot, '飞牌换底');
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
  /* v3 眨眼: 统一时钟驱动, 每人独立节律 (2.3–4.9 秒一次, 闭眼约 0.16 秒)。
   * eyes 条目 {m, cy, py}: cy 为几何包围盒中心 y (GLB 眼球几何烘在头部空间, 须按中心补偿位置防缩放漂移),
   * 程序化眼球几何居中 cy=0。表情面罩启用时几何五官被隐藏, 缩放无可见影响。 */
  function updateBlink(holder, dt, seed) {
    var eyes = holder.eyes;
    if (!eyes || !eyes.length) return;
    holder._blinkClock = (holder._blinkClock || 0) + dt;
    if (holder._nextBlink === undefined) holder._nextBlink = 1.2 + (seed % 2.1);
    var bp = holder._blinkClock - holder._nextBlink, bs = 1;
    if (bp > 0) {
      if (bp < 0.07) bs = 0.12;
      else if (bp < 0.16) bs = 0.12 + (bp - 0.07) / 0.09 * 0.88;
      else { holder._nextBlink = holder._blinkClock + 2.3 + ((seed * 1.61) % 2.6); bs = 1; }
    }
    if (bs === holder._lastBlinkScale) return;
    holder._lastBlinkScale = bs;
    for (var i = 0; i < eyes.length; i++) {
      var e = eyes[i];
      e.m.scale.y = bs;
      if (e.cy) e.m.position.y = e.py + e.cy * (1 - bs);
    }
  }
  function showEmote(tableId, slot, emoteId) {
    var tb = tables[tableId]; if (!tb) return false;
    var fig = null;
    (tb.rt.figs || []).forEach(function (f) { if (f.userData.slot === slot) fig = f; });
    if (!fig) return false; // 本地玩家第一人称无化身, 其表情只走 HUD 反馈 (app 层处理)
    setFigEmote(fig, emoteId);
    return true;
  }

  /* ---------------- v1.13 第一人称前景手: 只露一只手托着扇形底牌 (氛围层) ----------------
   * 挂在 camera 子级: 手掌+手指的简化风格化几何 + 两张沿用现有牌面贴图的底牌扇形展开。
   * 显隐由 syncTable 按过滤视图决定 (有底牌且未弃牌且本手未结束 -> 举起), lift 在 animate 里平滑过渡。
   * 这是第一人称「不渲染本人化身」口径的唯一例外: 只露手, 不露身体/脸/名牌。 */
  function buildFpHand() {
    fpHand = new THREE.Group();
    // v3.2 构图 (用户实测反馈「牌太大, 看不见其他人」+ 参考视频构图): 整组等比缩放 0.82 + 挂点移至左下角 +
    // 整组基线倾角 rotation.z=-0.20 — 手自左下角握住牌扇左下, 牌面向右上方扇开, 画面中央与右侧留给对面玩家与桌面;
    // 扇牌高由约 51% 画布高降至约 1/3 (截图实测标定: 0.66 时仅 27%, 故提到 0.82),
    // 对面三名对手头部/名牌与荷官完整露出, 桌面中部公共牌区不被遮;
    // 挂点高度另有桌沿遮挡标定: 左下区域桌沿离镜头近, 挂太低时牌底与手指会沉到桌沿之后被挡 (截图实证),
    // 故举稳位须让抓握区 (牌底+指尖) 越过桌沿线 — 当前 (-0.52, -0.29) 即按此标定, 再低就会被桌沿吃掉;
    // 两牌扇角/手指/抓握的组内相对关系一律不动 (v3.1 成果), 只动整组位姿; 角标靠原 256×384 贴图分辨率保证缩小后仍可读。
    fpHand.scale.setScalar(0.82);
    fpHand.position.set(-0.52, -0.29, -0.74); // 举稳位 (与 animate 稳态常量同步); 手掌自画布左下升起, 袖口可部分出画
    fpHand.rotation.x = 0.12;
    fpHand.rotation.z = -0.20; // 扇开方向基线: 牌面整体向右上方倾 (animate 每帧在此基线上叠手持晃动)
    fpHand.visible = false;
    // 手部在镜头前处于主光背侧, 纯标准材质会糊进暗部: 加自发光暖色让手型读得出 (风格化补光)
    // v3.1 手重做 (用户反馈「看不出来是手」): 原版四根短粗圆柱+球头在牌底边读作一排苍白疙瘩;
    // 改三节指段逐节前扣 + 指缝拉开 + 指身收细拉长 + 指甲高光面, 肤色比角色 SKIN 略深一档 (小尺寸下才读得出是皮肤)。
    // 验收口径: 一眼认出「一只手捏着两张扇形牌」; 指尖/拇指只落在牌面下缘条带, 不遮任何角标 (见下方坐标注)。
    var skinMat = new THREE.MeshStandardMaterial({ color: 0xda8f5c, roughness: 0.5, emissive: 0x4a2c14, emissiveIntensity: 0.22, envMapIntensity: 0.2 }); // envMapIntensity 必设: 原生材质默认 1.0 会被环境图冲成白色 (截图实证); v3.1 第三轮: 再压自发光/环境反射并加深底色 — 前两轮指尖在近距离强光下冲成近白色 (裁图实证)
    var nailMat = new THREE.MeshStandardMaterial({ color: 0xf0dcbc, roughness: 0.28, emissive: 0x2a1c10, emissiveIntensity: 0.2, envMapIntensity: 0.4 });
    // 袖口: 深色西装袖 + 金色袖扣带
    var sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.15, 0.27),
      stdMat('fpSleeve', { color: 0x232028, roughness: 0.7 }));
    sleeve.position.set(-0.01, -0.215, 0.035); sleeve.rotation.x = 0.5; fpHand.add(sleeve);
    var cuff = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.045, 0.06),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    cuff.position.set(-0.01, -0.158, 0.012); cuff.rotation.x = 0.5; fpHand.add(cuff);
    // 手掌: 压扁的球体托在牌扇下缘之后, 拇指根鱼际另加一团 (掌形读得出起伏)
    // v3.1 第三轮: 手部整体在组内上移 0.05 — 前两轮手掌整团落在画布下沿外, 画面里只剩指尖 (裁图实证)
    var palm = new THREE.Mesh(new THREE.SphereGeometry(0.10, 14, 10), skinMat);
    palm.scale.set(1.55, 0.82, 1.12); palm.position.set(-0.005, -0.080, -0.005); fpHand.add(palm);
    var thenar = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 8), skinMat);
    thenar.scale.set(0.75, 1.05, 0.75); thenar.position.set(0.105, -0.055, 0.02); fpHand.add(thenar);
    // 三节手指: 指根自手掌上缘升起 (在牌面之后), 前两节前扣越过下缘 (0.35→1.20), 末节反扣回平 (-0.15) 贴上牌面下部:
    // 指腹在牌面上露出约 0.04 长一段 (第一版指尖只露 0.02, 截图里读不出是手 — 本版加长贴面段并上抬手掌加量感)。
    // 角标禁区 (手空间): 左牌右下角标墨迹 x∈[0.035,0.085]、y∈[0,0.06]; 右牌右下角标 x≥0.20; 左上/右上主角标在牌顶。
    // 四指指尖 x 落点 -0.143/-0.075/-0.005/0.108 与拇指指尖 x≈0.103 全部避开禁区 (v3.1 第二轮截图实证)
    function fingerSeg(rB, rT, len) {
      var m = new THREE.Mesh(new THREE.CylinderGeometry(rT, rB, len, 10), skinMat);
      m.position.y = len / 2; return m;
    }
    function buildFinger(lenScale, rBase, withRing) {
      var base = new THREE.Group();
      var L1 = 0.072 * lenScale, L2 = 0.050 * lenScale, L3 = 0.046 * lenScale;
      base.rotation.x = 0.35;
      base.add(fingerSeg(rBase, rBase * 0.88, L1));
      var kb = new THREE.Mesh(new THREE.SphereGeometry(rBase * 0.94, 10, 8), skinMat); base.add(kb); // 指根关节
      var j1 = new THREE.Group(); j1.position.y = L1; j1.rotation.x = 0.85; base.add(j1);
      var k1 = new THREE.Mesh(new THREE.SphereGeometry(rBase * 0.9, 10, 8), skinMat); j1.add(k1); // 中关节 (分节读感来源)
      j1.add(fingerSeg(rBase * 0.86, rBase * 0.74, L2));
      var j2 = new THREE.Group(); j2.position.y = L2; j2.rotation.x = -1.35; j1.add(j2);
      j2.add(fingerSeg(rBase * 0.72, rBase * 0.6, L3));
      var tip = new THREE.Mesh(new THREE.SphereGeometry(rBase * 0.68, 10, 8), skinMat);
      tip.position.y = L3; tip.scale.y = 1.25; j2.add(tip);
      var nail = new THREE.Mesh(new THREE.SphereGeometry(rBase * 0.62, 8, 6), nailMat);
      nail.scale.set(0.85, 1.25, 0.38); nail.position.set(0, L3 * 0.68, rBase * 0.60); j2.add(nail); // 指甲盖: 指尖前方扁椭球高光面 (v3.1 第四轮: 方盒读成白色贴片, 改椭球+暖色)
      if (withRing) { // 无名指金戒指 (套在第一节指段上, 与高进腕表呼应)
        var ringM = new THREE.Mesh(new THREE.TorusGeometry(rBase + 0.0025, 0.0055, 8, 18),
          stdMat('gold', { color: GOLD, roughness: 0.25, metalness: 0.9, envMapIntensity: 1.1 }));
        ringM.position.y = L1 * 0.42; ringM.rotation.x = Math.PI / 2;
        base.add(ringM);
      }
      return base;
    }
    // 左手 (拇指在 +x 侧): 自左至右 小指/无名指/中指/食指, 指根沿牌扇下缘展开、间距拉开见指缝
    var FINGERS = [
      { x: -0.155, s: 0.86, r: 0.0170, rz: -0.10 },
      { x: -0.075, s: 1.00, r: 0.0185, rz: -0.03, ring: true },
      { x: -0.005, s: 1.08, r: 0.0190, rz: 0.03 },
      { x: 0.115, s: 0.94, r: 0.0180, rz: 0.05 }
    ];
    FINGERS.forEach(function (fc) {
      var f = buildFinger(fc.s, fc.r, !!fc.ring);
      f.position.set(fc.x, -0.050, 0.004);
      f.rotation.z = fc.rz;
      fpHand.add(f);
    });
    // 拇指: 三节粗指链, 自右下鱼际斜向左上 (绕 z 倾 0.60) 压上右牌左下区, 指尖落点约 (0.103, 0.012):
    // 在左牌右下角标墨迹 (x≤0.085) 与右牌右下角标 (x≥0.20) 之间的空白带, 不遮任何角标
    var thumb = new THREE.Group();
    thumb.position.set(0.205, -0.085, 0.058);
    thumb.rotation.set(-0.10, 0, 0.60);
    thumb.add(fingerSeg(0.019, 0.017, 0.078));
    var tk = new THREE.Mesh(new THREE.SphereGeometry(0.0175, 10, 8), skinMat); thumb.add(tk);
    var tj1 = new THREE.Group(); tj1.position.y = 0.078; tj1.rotation.x = 0.25; thumb.add(tj1);
    tj1.add(fingerSeg(0.0165, 0.0145, 0.056));
    var tj2 = new THREE.Group(); tj2.position.y = 0.056; tj2.rotation.x = 0.10; tj1.add(tj2);
    tj2.add(fingerSeg(0.014, 0.0115, 0.046));
    var ttip = new THREE.Mesh(new THREE.SphereGeometry(0.0135, 10, 8), skinMat);
    ttip.position.y = 0.046; ttip.scale.y = 1.3; tj2.add(ttip);
    var tnail = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 8, 6), nailMat);
    tnail.scale.set(0.85, 1.3, 0.38); tnail.position.set(0, 0.030, 0.0120); tj2.add(tnail);
    fpHand.add(thumb);
    // 扇形双牌: fanGroup (绕视线轴扇开) -> tiltGroup (牌面朝镜头) -> 现有牌面 mesh
    // v3.1 扇角 0.17→0.30、横移 ±0.045→±0.075 (用户实测缺陷): 旧扇面里右牌左上角标整块藏在左牌之后读不到;
    // 新扇面下右牌左上角标区 (手空间 x≈0.01..0.12、y≈0.30..0.41) 完整探出左牌右缘之外, 两牌仍在中下部交叠成扇, 不是平铺
    fpHandState.fanCards = [];
    [[-1, 0.30, -0.075, -0.018], [1, -0.30, 0.075, -0.034]].forEach(function (cfg) {
      var fan = new THREE.Group();
      fan.position.set(cfg[2], -0.03, cfg[3]);
      fan.rotation.z = cfg[1];
      var tilt = new THREE.Group();
      tilt.rotation.x = 1.13; tilt.position.y = 0.20;
      var card = makeCardMesh(null);
      card.scale.setScalar(0.92);
      tilt.add(card);
      fan.add(tilt);
      fpHand.add(fan);
      fpHandState.fanCards.push(card);
    });
    camera.add(fpHand);
  }

  /* ---------------- 大厅 ---------------- */
  /* ================= Komorebi 荷官道具接入通道 =================
   * 数据通道 (v1.23 起): 推送通道只能传文本, GLB 以 base64 文本打包在 js/komorebi-data.js
   * (window.KOMOREBI_GLB_B64, 与人物模型 models-data.js 同先例), 运行时解码 parse, 不再 fetch .glb 文件。
   * 换版约定 (后续替换新版场景时: 覆盖 assets/komorebi/Komorebi_Dealer_Props.glb 后重跑
   * `node tools/pack_komorebi.js` 重新打包, 命名/分组不变即可):
   * - Komorebi_Dealer_Props.glb: 根节点 T01_ROOT/T02_ROOT/T03_ROOT (按座位数从大到小依次分给游戏桌);
   *   子节点命名 T<nn>_CARD_<CODE> (CODE=点数+花色, 如 AS/KH/TD/2C, 10 记 T)、T<nn>_CHIP_<序号>、
   *   T<nn>_ANCHOR_<名> (TABLE_CENTER/DECK/BOARD_01..05/BET_<座>/SEAT_<座>_CARD_<1|2>/POT/...)、
   *   T<nn>_DEALER_BUTTON / T<nn>_ALL_IN_BUTTON / T<nn>_CUT_CARD; 坐标单位米, 保持每件独立节点不合并。
   * - 牌的本地 +Y 面为正面、-Y 为背面 (图集 UV 约定, 已实测); 筹码面额由其材质名
   *   'KMR / pressed composite <面额>' 标识; 锚点以 GLB 内节点为准 (Layout.json 仅作对照文档)。
   * 接入策略: 以 TABLE_CENTER 对齐游戏桌心、荷官侧 (-X) 旋向游戏桌荷官侧 (-Z)、按布局半径缩放贴合圆台面;
   * 游戏桌自带的牌堆/牌靴/弃牌盒/荷官托/座位筹码架在接入成功后隐藏, 接入失败则保持程序化原样。
   * 对局寻址: 底牌/公共牌/注码全部走锚点 (SEAT_x_CARD_y / BOARD_x / BET_x / POT / DECK),
   * 牌面身份只来自引擎过滤视图 (暗牌随机借一张闲置牌只示牌背, 亮牌时按 CODE 精确取牌)。
   * 性能: 静态摆台筹码 (全场 659 枚) 以 InstancedMesh 呈现 (外观/贴图不变), 只有进入对局的筹码
   * 才切换为独立节点供 flyTo 寻址; 牌保留独立节点 (156 张, 发牌动画需要)。 */
  var kmState = 'idle'; // idle | loading | ready | failed
  var kmTemplates = []; // 解析后的 Komorebi 桌模板 (未摆放)
  // GLB 数据源: js/komorebi-data.js 的 window.KOMOREBI_GLB_B64 (见上方数据通道说明)

  function kmPad2(n) { return (n < 10 ? '0' : '') + n; }
  function kmCardCode(card) { // 引擎牌 {rank:2..14, suit:'s|h|d|c'} -> Komorebi CODE (如 AS/TD)
    if (!card) return null;
    var r = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: 'T' }[card.rank] || String(card.rank);
    return r + String(card.suit || '').toUpperCase();
  }
  function kmHomeOf(o) { return { parent: o.parent, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }; }
  function kmRestoreHome(rec) {
    if (rec.home.parent) rec.home.parent.add(rec.node);
    rec.node.position.copy(rec.home.p); rec.node.quaternion.copy(rec.home.q); rec.node.scale.copy(rec.home.s);
  }
  function kmDenomOf(node) { // 筹码面额: 遍历其网格材质名 'pressed composite <n>'
    var denom = 0;
    node.traverse(function (o) {
      if (denom || !o.material) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
        var m = /composite\s+(\d+)/.exec(mm.name || '');
        if (m) denom = parseInt(m[1], 10);
      });
    });
    return denom;
  }
  function kmClassify(root) { // 解析一张 Komorebi 桌 (根节点 T0x_ROOT): 牌/筹码/锚点登记, 全部为根的直接子节点
    var tpl = { kmId: root.name.replace(/_ROOT$/, ''), inner: root, cards: {}, cardList: [], chips: [], anchors: {}, seats: 0 };
    var seatSet = {};
    root.children.slice().forEach(function (o) {
      var nm = o.name || '', m;
      if (nm.indexOf('_ANCHOR_') < 0 && (m = nm.match(/_CARD_([A-Z0-9]{2})$/))) { // SEAT_x_CARD_y 是锚点不是牌 (新版场景锚点同为根直属子节点, 须先排除)
        var crec = { node: o, code: m[1], home: kmHomeOf(o), state: 'home' };
        tpl.cards[m[1]] = crec; tpl.cardList.push(crec);
        o.traverse(function (x) { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; } });
      } else if (/_CHIP_\d+$/.test(nm)) {
        tpl.chips.push({ node: o, denom: kmDenomOf(o), home: kmHomeOf(o), state: 'home', instRefs: [] });
        o.traverse(function (x) { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; } });
      } else if ((m = nm.match(/_ANCHOR_(.+)$/))) {
        tpl.anchors[m[1]] = o;
        var sm = m[1].match(/^SEAT_(\d+)$/);
        if (sm) seatSet[sm[1]] = true;
      }
    });
    tpl.seats = Object.keys(seatSet).length;
    return tpl;
  }
  function kmMeshSlots(node) { // 筹码节点的渲染槽: [{geometry, material, mesh}] (多 primitive 时 loader 给出 Group 子网格)
    var slots = [];
    if (node.isMesh) {
      if (Array.isArray(node.material)) slots.push({ unsupported: true });
      else slots.push({ geometry: node.geometry, material: node.material, mesh: node });
    } else {
      node.children.forEach(function (ch) {
        if (ch.isMesh && !Array.isArray(ch.material)) slots.push({ geometry: ch.geometry, material: ch.material, mesh: ch });
        else if (ch.isMesh) slots.push({ unsupported: true });
      });
    }
    return slots;
  }
  var KM_ZERO_M = null;
  function kmBuildChipInstances(inst) { // 静态筹码实例化: 按 (面额,几何,材质) 分组, 实例矩阵为相对桌根的节点矩阵
    var root = inst.inner;
    root.updateWorldMatrix(true, true);
    var inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    var groups = {};
    inst.chips.forEach(function (chip) {
      kmMeshSlots(chip.node).forEach(function (sl) {
        if (sl.unsupported) { inst.instUnsupported = true; return; }
        var rel = new THREE.Matrix4().multiplyMatrices(inv, sl.mesh.matrixWorld);
        var key = chip.denom + '|' + sl.geometry.uuid + '|' + (sl.material ? sl.material.uuid : '');
        var g = groups[key] || (groups[key] = { geo: sl.geometry, mat: sl.material, list: [] });
        g.list.push({ chip: chip, matrix: rel });
      });
    });
    if (inst.instUnsupported) return; // 材质数组形态无法实例化: 保留独立节点 (外观优先, 仅大厅 draw call 偏高)
    if (!KM_ZERO_M) KM_ZERO_M = new THREE.Matrix4().makeScale(0, 0, 0);
    Object.keys(groups).forEach(function (key) {
      var g = groups[key];
      var im = new THREE.InstancedMesh(g.geo, g.mat, g.list.length);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      g.list.forEach(function (it, ix) { im.setMatrixAt(ix, it.matrix); it.chip.instRefs.push({ imesh: im, index: ix, matrix: it.matrix }); });
      im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false;
      root.add(im); inst.instMeshes.push(im);
    });
    inst.chips.forEach(function (chip) { chip.node.visible = false; chip.state = 'inst'; });
  }
  function kmChipTake(inst) { // 从摆台池取一枚筹码进对局 (实例置零 + 节点转场景寻址)
    var n = inst.chips.length;
    for (var i = 0; i < n; i++) {
      var chip = inst.chips[(inst.chipCursor + i) % n];
      if (chip.state !== 'inst' && chip.state !== 'home') continue;
      inst.chipCursor = (inst.chipCursor + i + 1) % n;
      if (chip.state === 'inst') chip.instRefs.forEach(function (r) { r.imesh.setMatrixAt(r.index, KM_ZERO_M); r.imesh.instanceMatrix.needsUpdate = true; });
      chip.state = 'play';
      scene.attach(chip.node);
      chip.node.visible = true;
      return chip;
    }
    return null;
  }
  function kmChipFree(inst, chip) {
    if (!chip || chip.state !== 'play') return;
    kmRestoreHome(chip);
    if (chip.instRefs.length) {
      chip.instRefs.forEach(function (r) { r.imesh.setMatrixAt(r.index, r.matrix); r.imesh.instanceMatrix.needsUpdate = true; });
      chip.node.visible = false; chip.state = 'inst';
    } else chip.state = 'home';
  }
  function kmCardTake(inst, code) { // 取牌: 指定 CODE 精确取, 否则任取一张闲置牌 (只作暗牌/牌背用)
    var rec = null;
    if (code) { var want = inst.cards[code]; if (want && want.state === 'home') rec = want; }
    if (!rec) for (var i = 0; i < inst.cardList.length; i++) if (inst.cardList[i].state === 'home') { rec = inst.cardList[i]; break; }
    if (!rec) return null;
    rec.state = 'play';
    scene.attach(rec.node);
    rec.node.visible = true;
    return rec;
  }
  function kmCardFree(inst, rec) {
    if (!rec || rec.state !== 'play') return;
    kmRestoreHome(rec);
    rec.node.visible = true;
    rec.state = 'home';
  }
  function kmEnsureCard(inst, assign, key, code) { // 保证 key 占有一张合适的牌: 身份已知时必须是本尊 (被暗牌借走则夺回)
    var cur = assign[key];
    if (cur && (code === null || cur.code === code)) return cur;
    if (cur) { kmCardFree(inst, cur); delete assign[key]; }
    var rec = null;
    if (code) {
      var want = inst.cards[code];
      if (want && want.state === 'play') {
        Object.keys(assign).forEach(function (k) { if (assign[k] === want) { kmCardFree(inst, want); delete assign[k]; } });
      }
      rec = kmCardTake(inst, code);
    }
    if (!rec) rec = kmCardTake(inst, null);
    if (rec) assign[key] = rec;
    return rec;
  }
  var _kmV = null, _kmQ = null;
  function kmAnchorPos(inst, name) {
    var a = inst.anchors[name]; if (!a) return null;
    if (!_kmV) _kmV = new THREE.Vector3();
    return a.getWorldPosition(new THREE.Vector3());
  }
  function kmAnchorYaw(inst, name) { // 锚点世界朝向的偏航角 (锚点只有 yaw)
    var a = inst.anchors[name]; if (!a) return 0;
    if (!_kmQ) _kmQ = new THREE.Quaternion();
    a.getWorldQuaternion(_kmQ);
    var dir = new THREE.Vector3(0, 0, 1).applyQuaternion(_kmQ);
    return Math.atan2(dir.x, dir.z);
  }
  function kmPlaceCard(inst, rec, anchorName, faceUp, flyDelay, tb) {
    var pos = kmAnchorPos(inst, anchorName);
    if (!pos) { rec.node.visible = false; return; }
    var yaw = kmAnchorYaw(inst, anchorName);
    if (flyDelay !== null && flyDelay !== undefined && !isFlying(rec.node)) {
      var from = kmAnchorPos(inst, 'DECK') || pos;
      flyTo(rec.node, from, pos, flyDelay, 0.5);
      if (tb) tb.dealer.dealT = 0.55;
    } else if (!isFlying(rec.node)) rec.node.position.copy(pos);
    rec.node.quaternion.setFromEuler(new THREE.Euler(faceUp ? 0 : Math.PI, yaw, 0, 'YXZ'));
    rec.node.visible = true;
  }
  function kmSyncCards(tb, view, myId, newHand, handUp) {
    var rt = tb.rt, inst = rt.km;
    if (!rt.kmAssign) rt.kmAssign = {};
    var assign = rt.kmAssign;
    if (newHand) { Object.keys(assign).forEach(function (k) { kmCardFree(inst, assign[k]); }); rt.kmAssign = assign = {}; }
    view.players.forEach(function (p, slot) {
      for (var idx = 0; idx < 2; idx++) {
        var key = 'hole' + slot + '_' + idx;
        var revealed = p.hole && p.hole[idx];
        var mine = p.id === myId;
        var myCard = mine && view.me && view.me.hole ? view.me.hole[idx] : null;
        if (myCard && myCard.masked) myCard = null; // 发功蒙眼: 本人被遮蔽的底牌在 3D 同步只示牌背
        var show = p.holeCount > idx && (!p.folded || revealed || mine);
        if (!show) { if (assign[key]) { kmCardFree(inst, assign[key]); delete assign[key]; } continue; }
        if (mine && handUp) { if (assign[key]) assign[key].node.visible = false; continue; } // 前景手举牌时桌面本人底牌让位
        var known = revealed || myCard;
        var rec = kmEnsureCard(inst, assign, key, known ? kmCardCode(known) : null);
        if (!rec) continue;
        var aSeat = (inst.seatMap && inst.seatMap[slot]) || (slot + 1);
        var anchor = 'SEAT_' + kmPad2(aSeat) + '_CARD_' + kmPad2(idx + 1);
        if (aSeat > inst.seats || !inst.anchors[anchor]) { // 锚点不够: 回退游戏圆桌坐标 (牌仍用 Komorebi 实体)
          var tp = holePos(tb, slot, idx);
          if (newHand && !isFlying(rec.node)) { flyTo(rec.node, kmAnchorPos(inst, 'DECK') || tp, tp, (idx * view.players.length + slot) * 0.13, 0.5); tb.dealer.dealT = 0.55; }
          else if (!isFlying(rec.node)) rec.node.position.copy(tp);
          rec.node.quaternion.setFromEuler(new THREE.Euler(known ? 0 : Math.PI, holeRotY(tb.cfg.seats, slot), 0, 'YXZ'));
          rec.node.visible = true;
        } else {
          kmPlaceCard(inst, rec, anchor, !!known, newHand ? (idx * view.players.length + slot) * 0.13 : null, tb);
        }
      }
    });
    for (var k = 0; k < 5; k++) {
      var bkey = 'board' + k;
      if (k >= view.board.length) { if (assign[bkey]) { kmCardFree(inst, assign[bkey]); delete assign[bkey]; } continue; }
      var brec = kmEnsureCard(inst, assign, bkey, kmCardCode(view.board[k]));
      if (!brec) continue;
      kmPlaceCard(inst, brec, 'BOARD_' + kmPad2(k + 1), true, (k >= rt.boardCount && !isFlying(brec.node)) ? (k - rt.boardCount) * 0.15 : null, tb);
    }
    if (view.board.length > rt.boardCount) rt.boardCount = view.board.length;
  }
  function kmChipTowers(inst, base, total) { // 与程序化版同口径码塔 (单色成塔改按池取牌, 塔阵绕基点环列)
    var out = [];
    var towers = Math.min(6, Math.ceil(total / 13));
    var step = 0.0036 * inst.scale;
    for (var s = 0; s < towers; s++) {
      var h = Math.floor(total / towers) + (s < total % towers ? 1 : 0);
      var ta = towers === 1 ? 0 : (s / towers) * Math.PI * 2 + 0.5;
      var tx = towers === 1 ? base.x : base.x + Math.cos(ta) * 0.055 * inst.scale;
      var tz = towers === 1 ? base.z : base.z + Math.sin(ta) * 0.045 * inst.scale;
      for (var j = 0; j < h && j < 15; j++) {
        var chip = kmChipTake(inst);
        if (!chip) return out;
        chip.node.position.set(tx, base.y + 0.002 + j * step, tz);
        chip.node.quaternion.identity();
        out.push(chip);
      }
    }
    return out;
  }
  function kmSyncChips(tb, view) {
    var rt = tb.rt, inst = rt.km;
    if (view.pot !== inst.potShown) {
      inst.potShown = view.pot;
      inst.potChips.forEach(function (c) { kmChipFree(inst, c); });
      inst.potChips = [];
      if (view.pot > 0) {
        var total = Math.min(60, Math.max(2, Math.round(view.pot / 22)));
        inst.potChips = kmChipTowers(inst, kmAnchorPos(inst, 'POT') || potPos(tb), total);
      }
    }
    view.players.forEach(function (p, slot) {
      var bet = (!p.folded && p.streetBet) ? p.streetBet : 0;
      if (inst.betShown[slot] === bet) return;
      inst.betShown[slot] = bet;
      (inst.betChips[slot] || []).forEach(function (c) { kmChipFree(inst, c); });
      inst.betChips[slot] = [];
      if (bet <= 0) return;
      var cnt = Math.min(18, Math.max(1, Math.round(bet / 25)));
      var aSeatB = (inst.seatMap && inst.seatMap[slot]) || (slot + 1);
      var base = kmAnchorPos(inst, 'BET_' + kmPad2(aSeatB));
      if (!base) {
        var ba = seatAngle(tb.cfg.seats, slot);
        base = new THREE.Vector3(tb.center.x + Math.cos(ba) * (tb.R - 0.34), 1.05, tb.center.z + Math.sin(ba) * (tb.R - 0.34));
      }
      inst.betChips[slot] = kmChipTowers(inst, base, cnt);
    });
  }
  function kmResetTable(tb) { // 离桌/重置: 对局中的牌与筹码全部归位摆台
    var rt = tb.rt, inst = rt.km;
    if (!inst) return;
    if (rt.kmAssign) { Object.keys(rt.kmAssign).forEach(function (k) { kmCardFree(inst, rt.kmAssign[k]); }); rt.kmAssign = {}; }
    inst.potChips.forEach(function (c) { kmChipFree(inst, c); }); inst.potChips = [];
    Object.keys(inst.betChips).forEach(function (k) { (inst.betChips[k] || []).forEach(function (c) { kmChipFree(inst, c); }); });
    inst.betChips = {}; inst.potShown = -1; inst.betShown = {};
  }
  function kmInstantiate(tb, tpl) {
    var inst = {
      kmId: tpl.kmId, seats: tpl.seats, scale: 1, ready: false,
      cards: tpl.cards, cardList: tpl.cardList, chips: tpl.chips, anchors: tpl.anchors,
      instMeshes: [], instUnsupported: false, chipCursor: 0,
      potShown: -1, betShown: {}, potChips: [], betChips: {}
    };
    var cNode = tpl.anchors['TABLE_CENTER'];
    var cPos = cNode ? cNode.position : new THREE.Vector3();
    var rKm = 1.2; // 布局半径: placement 锚点 (不含座位站位/荷官位) 到桌心的最大水平距离
    Object.keys(tpl.anchors).forEach(function (nm) {
      if (nm === 'DEALER_STAND' || nm === 'DEALER_REACH') return;
      if (/^SEAT_\d+$/.test(nm)) return;
      var p = tpl.anchors[nm].position;
      var d = Math.sqrt((p.x - cPos.x) * (p.x - cPos.x) + (p.z - cPos.z) * (p.z - cPos.z));
      if (d > rKm) rKm = d;
    });
    // 座位映射: 游戏槽位 -> Komorebi 座位锚点号 (全景模式锚点多于槽位时沿弧线均匀取座; 其余恒等)
    var seatMap = [], mSeats = tpl.seats, nSeats = tb.cfg.seats;
    for (var si = 0; si < nSeats; si++) {
      if (!envMode || mSeats <= nSeats) seatMap.push(si + 1);
      else if (nSeats === 2) seatMap.push(si === 0 ? 2 : mSeats - 1);
      else seatMap.push(Math.round(si * (mSeats - 1) / (nSeats - 1)) + 1);
    }
    inst.seatMap = seatMap;
    var s = envMode ? 1 : (tb.R * 0.97) / rKm;
    inst.scale = s;
    var wrap = new THREE.Group();
    if (envMode) {
      // 全景模式: 道具与环境同源同坐标, wrap 恒等 — 不重心化/不旋转/不缩放, 按作者房间坐标原位摆放
    } else {
      wrap.position.set(tb.center.x, 1.045, tb.center.z); // Komorebi 桌面高 (锚点 y≈0.9746) 对齐游戏台面 (y≈1.04)
      wrap.rotation.y = -Math.PI / 2; // Komorebi 荷官侧 (-X) -> 游戏荷官侧 (-Z)
      wrap.scale.setScalar(s);
      tpl.inner.position.copy(cPos).negate(); // GLB 子节点为作者房间坐标 (根节点无变换): 先把布局平移到以桌心为原点, 再由 wrap 缩放/旋转/落位
    }
    wrap.add(tpl.inner);
    wrap.traverse(function (o) { o.userData.tableId = tb.cfg.id; });
    scene.add(wrap);
    inst.wrapper = wrap; inst.inner = tpl.inner;
    scene.updateMatrixWorld(true);
    kmBuildChipInstances(inst);
    inst.ready = true;
    return inst;
  }
  function kmAttachAll() {
    var gts = Object.keys(tables).map(function (id) { return tables[id]; })
      .sort(function (a, b) { return b.cfg.seats - a.cfg.seats; });
    var kms = kmTemplates.slice().sort(function (a, b) { return b.seats - a.seats; });
    gts.forEach(function (tb, i) {
      var tpl = kms[i]; if (!tpl || tb.rt.km) return;
      tb.rt.km = kmInstantiate(tb, tpl);
      if (tb.builtProps) tb.builtProps.forEach(function (p) { p.visible = false; });
      // 清掉程序化路径可能已生成的对局牌/筹码, 下一次 syncTable 全量走 KM 路径重建
      Object.keys(tb.rt.cardMeshes).forEach(function (k) { tb.rt.cardMeshes[k].visible = false; });
      if (tb.rt.chipGroup) { scene.remove(tb.rt.chipGroup); tb.rt.chipGroup = null; }
      if (tb.rt.betGroups) Object.keys(tb.rt.betGroups).forEach(function (k) {
        if (tb.rt.betGroups[k]) { scene.remove(tb.rt.betGroups[k]); tb.rt.betGroups[k] = null; }
      });
      tb.rt.handIndex = -1; tb.rt.boardCount = 0; tb.rt.potShown = -1; tb.rt.betShown = {};
      kmResetTable(tb); // Komorebi: 对局牌/筹码归位摆台 (未接入时为空操作)
    });
  }
  function initKomorebi() {
    if (kmState !== 'idle') return;
    if (typeof window === 'undefined' || typeof document === 'undefined') { kmState = 'failed'; return; } // 无 DOM 的桩环境不加载; 数据缺失会自然失败并回退程序化道具
    kmState = 'loading';
    loadScriptTag('../js/gltf-loader.js').then(function () {
      return loadB64Parts('js/komorebi-data.js', 'KOMOREBI_GLB_PARTS');
    }).then(function () {
      if (!window.KOMOREBI_GLB_B64 || !THREE.GLTFLoader) throw new Error('komorebi data missing');
      return new Promise(function (res, rej) { new THREE.GLTFLoader().parse(b64ToArrayBuffer(window.KOMOREBI_GLB_B64), '', res, rej); });
    }).then(function (gltf) {
      try { // 贴图各向异性与人物模型同口径
        gltf.scene.traverse(function (o) {
          if (!o.material) return;
          (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
            ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'].forEach(function (k) {
              if (mm[k]) mm[k].anisotropy = Math.min(maxAniso(), 8);
            });
          });
        });
      } catch (e) {}
      gltf.scene.children.slice().forEach(function (root) {
        if (/_ROOT$/.test(root.name || '')) kmTemplates.push(kmClassify(root));
      });
      if (!kmTemplates.length) throw new Error('no Komorebi tables');
      kmPropsReady = true;
      kmState = 'ready';
      kmMaybeAttach(); // 等全景环境也 settle 后再决定接管/旧式接入 (见 Komorebi 全景段)
    }).catch(function (e) { kmState = 'failed'; if (window.console) console.warn('[Komorebi] 接入失败, 保持程序化道具:', e && (e.stack || e.message) || e); });
  }

  /* ================= Komorebi 全景环境接入 (v1.24) =================
   * 数据通道: js/komorebi-env-data.js (+ -b/-c.. 分包, window.KOMOREBI_ENV_B64 / KOMOREBI_ENV_PARTS),
   * 与道具 GLB 同出用户的完整场景 .blend (房间+桌椅+装饰按材质合并导出), 运行时解码 parse。
   * 接管条件: 道具与环境都就绪 — 随后隐藏 init 时捕获的程序化世界快照, 游戏三桌迁到场景桌位:
   * 桌心/座位/荷官站位全取道具锚点 (TABLE_CENTER/SEAT_x/DEALER_STAND), 道具 wrap 恒等原位摆放。
   * 任一失败: 不接管, 保持程序化赌场 (道具就绪时仍走旧式贴合圆桌接入), 不白屏。 */
  var envState = 'idle'; // idle | loading | ready | failed
  var envMode = false;
  var envGroup = null, envParsed = null, envTriCount = 0;
  /* P3 分区渲染 (2026-12-23 候选): env GLB 离线拆成 区x材质 碎片 (节点名 __Z-X 后缀),
   * 运行时按区建 Group 整区开关; 判据=相机在区内(包围盒+0.6m) 或 区包围盒与视锥相交,
   * 开区零延迟、关区迟滞 0.75s; Z-G (巨型三角面) 常驻; 焦点桌所在区对局模式强制常开。
   * 旧 GLB (无后缀) 时 kmZones 为空、行为与现状完全一致。 */
  var kmZones = null; // {name:{group,box,offSince}} | null
  var kmZoneFrustum = null, kmZoneMat = null;
  /* 紧包围盒: 分区碎片共享源网格整套 POSITION accessor (只重分索引), Three r128 的
   * computeBoundingBox/Sphere 按全部顶点算、不看 index, 直接用会让每个碎片的包围球
   * 等于源网格全幅 — 逐网格视锥剔除与整区开关双双失效 (2026-12-23 真机实证:
   * 坐下 zones 全开、三角面 103 万未降)。故按 index 实际用到的顶点重算紧盒/紧球。 */
  function kmTightBox(o) {
    var g = o.geometry, pos = g && g.attributes && g.attributes.position, idx = g && g.index;
    if (!pos) return null;
    var box = new THREE.Box3(), v = new THREE.Vector3(), seen = {};
    var n = idx ? idx.count : pos.count;
    for (var i = 0; i < n; i++) {
      var vi = idx ? idx.getX(i) : i;
      if (seen[vi]) continue;
      seen[vi] = 1;
      v.fromBufferAttribute(pos, vi);
      box.expandByPoint(v);
    }
    return box.isEmpty() ? null : box;
  }
  function kmBuildZones() {
    var kids = envGroup.children.slice(), groups = {}, any = false, tight = {};
    kids.forEach(function (o) {
      var m = /__(Z-[A-Z][0-9]?)$/.exec(o.name || '');
      var zn = m ? m[1] : 'Z-G';
      if (m) any = true;
      if (!groups[zn]) { groups[zn] = new THREE.Group(); groups[zn].name = 'kmZone_' + zn; envGroup.add(groups[zn]); }
      groups[zn].add(o); // 网格无变换, 重挂载不改变世界坐标
      if (o.isMesh && o.geometry) {
        var tb = kmTightBox(o);
        if (tb) {
          o.geometry = o.geometry.clone(); // 属性仍共享, 只为独占 boundingBox/Sphere 字段
          o.geometry.boundingBox = tb.clone();
          o.geometry.boundingSphere = tb.getBoundingSphere(new THREE.Sphere());
          if (!tight[zn]) tight[zn] = tb.clone(); else tight[zn].union(tb);
        }
      }
    });
    if (!any) { kmZones = null; return; }
    kmZones = {};
    Object.keys(groups).forEach(function (zn) {
      var box = tight[zn] ? tight[zn].clone() : new THREE.Box3().setFromObject(groups[zn]);
      box.expandByScalar(0.6); // 重叠缓冲 (设计 §5.3)
      kmZones[zn] = { group: groups[zn], box: box, offSince: -1 };
    });
    kmZoneFrustum = new THREE.Frustum(); kmZoneMat = new THREE.Matrix4();
    if (window.console) console.log('[P3Zone] 分区就绪: ' + Object.keys(kmZones).join(','));
  }
  function kmZoneOfPoint(x, z) {
    if (x <= 0.42) return z >= 2.0 ? 'Z-S' : (z >= -3.2 ? 'Z-M' : 'Z-N');
    if (z < -7.0) return 'Z-K';
    return z >= 2.0 ? 'Z-C1' : (z >= -3.2 ? 'Z-C2' : 'Z-C3');
  }
  function kmZoneUpdate(now) {
    if (!kmZones || !camera) return;
    camera.updateMatrixWorld();
    kmZoneMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    kmZoneFrustum.setFromProjectionMatrix(kmZoneMat);
    var focusZone = null;
    if (mode === 'table' && focusTable && tables[focusTable]) {
      var c = tables[focusTable].center; focusZone = kmZoneOfPoint(c.x, c.z);
    }
    Object.keys(kmZones).forEach(function (zn) {
      var Z = kmZones[zn];
      if (zn === 'Z-G' || zn === focusZone) { Z.group.visible = true; Z.offSince = -1; return; }
      var want = Z.box.containsPoint(camera.position) || kmZoneFrustum.intersectsBox(Z.box);
      if (want) { Z.group.visible = true; Z.offSince = -1; }
      else if (Z.group.visible) {
        if (Z.offSince < 0) Z.offSince = now;
        else if (now - Z.offSince > 0.75) { Z.group.visible = false; Z.offSince = -1; }
      }
    });
  }
  function kmZoneState() {
    if (!kmZones) return null;
    var s = {};
    Object.keys(kmZones).forEach(function (zn) { s[zn] = kmZones[zn].group.visible; });
    return s;
  }
  var kmPropsReady = false, kmAttachDone = false;
  var procSnapshot = null; // init 末尾捕获的程序化世界 (scene.children 快照)
  var lobbyBounds = { x0: -14, x1: 14, z0: -10, z1: 13 }; // 大厅漫游钳制 (全景接管后换成新房间内界)

  function makeEnvGLTFLoader() { // SAMPLE3-KTX2 试点: env 通道挂 KTX2Loader (transcoder 走内嵌 base64 全局, 缺失才回退 js/ 路径)
    var loader = new THREE.GLTFLoader();
    if (THREE.KTX2Loader && renderer) {
      try {
        var kx = new THREE.KTX2Loader();
        kx.setTranscoderPath('js/');
        kx.detectSupport(renderer);
        loader.setKTX2Loader(kx);
      } catch (e) { if (window.console) console.warn('[KTX2] loader init failed:', e); }
    }
    return loader;
  }
  function initKomorebiEnv() {
    if (envState !== 'idle') return;
    if (typeof window === 'undefined' || typeof document === 'undefined') { envState = 'failed'; return; }
    envState = 'loading';
    loadScriptTag('../js/gltf-loader.js').then(function () {
      return loadB64Parts('js/komorebi-env-data.js?v=zone1', 'KOMOREBI_ENV_PARTS'); // P3分区测试包: 防缓存混包
    }).then(function () {
      if (!window.KOMOREBI_ENV_B64 || !THREE.GLTFLoader) throw new Error('komorebi env data missing');
      return new Promise(function (res, rej) { makeEnvGLTFLoader().parse(b64ToArrayBuffer(window.KOMOREBI_ENV_B64), '', res, rej); });
    }).then(function (gltf) {
      envParsed = gltf.scene;
      envState = 'ready';
      kmMaybeAttach();
    }).catch(function (e) {
      envState = 'failed';
      if (window.console) console.warn('[KomorebiEnv] 全景接入失败, 保持程序化赌场:', e && (e.stack || e.message) || e);
      kmMaybeAttach();
    });
  }
  function kmMaybeAttach() {
    if (kmAttachDone || !kmPropsReady) return;
    if (envState === 'loading' || envState === 'idle') return;
    kmAttachDone = true;
    if (envState === 'ready' && envParsed && kmTemplates.length >= Object.keys(tables).length) kmEnvTakeover();
    else kmAttachAll();
  }
  function kmEnvTakeover() {
    envMode = true;
    perfOnEnvMode(); // PERF (五): 环境模式下新阶梯跳过阴影档
    envGroup = envParsed; envParsed = null;
    scene.add(envGroup);
    envGroup.traverse(function (o) { // 静态环境: 只收阴影不投阴影 (iPad 帧率), 贴图各向异性与全场同口径
      if (o.isMesh) { o.receiveShadow = true; o.castShadow = false; }
      if (!o.material) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
        ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'].forEach(function (k) {
          if (mm[k]) mm[k].anisotropy = Math.min(maxAniso(), 8);
        });
        if ('envMapIntensity' in mm) mm.envMapIntensity = 0.35; // 程序环境图是旧赌场的亮暖反射穹顶, 全强度等于给新房间再叠一层泛光, 压到 0.35 只留质感反射
        // SAMPLE1 样板段材质修正 (运行时, 不改 GLB):
        if (/charred edge/.test(mm.name || '')) mm.color.setRGB(0.13, 0.12, 0.11); // 焦边胡桃木: 导出贴图是未分级原图 (实测均色 sRGB 186,154,126), 原节点链有 ColorRamp 分级压到约 1/10 亮度而导出未带 -> 运行时补乘分级色, stile 等焦边件回归深色, 分缝靠阴影成线
        if (/mineral-grit paper/.test(mm.name || '')) mm.emissiveIntensity = 0.5; // 顶灯罩侧面 (深琥珀磨砂纸): 发光压低一半, 让底面 warm silk diffuser 主导发光
        // SAMPLE2: 本轮烘焙材质名为 'KMB / KBxxxx' (见 sample2/manifest.json), 按标签分档:
        if (mm.name === 'KMB / KB0010') { mm.emissiveIntensity = 0.5; mm.emissive.setRGB(0.66, 0.42, 0.15); } // SAMPLE3 修1: 罩侧面压深金棕 — 发光图 (烘焙原图, 含砂粒明暗) 一字不动, 只把发光色乘暖深色调 (0.66,0.42,0.15); 底面 diffuser 独立材质不受影响, 仍为全场最亮暖白
        if (mm.name === 'KMB / KB0024') mm.envMapIntensity = 0.15; // 皮椅组 (Tobacco saddle leather): 砍环境反射防塑料亮斑; 粗糙度已在 GLB 内重映射 0.55+0.45v
        if (mm.name === 'KMB / KB0005') mm.envMapIntensity = 0.30; // 一号桌皮轨: 略留皮革柔光; 粗糙度已重映射 0.42+0.58v
      });
    });
    var tri = 0;
    envGroup.traverse(function (o) { if (o.isMesh && o.geometry) { var g = o.geometry; tri += (g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0)) / 3; } });
    envTriCount = Math.round(tri);
    scene.updateMatrixWorld(true);
    var oldLayout = {}; // 旧布局留底 (碰撞摘除按旧桌心/旧半径匹配)
    Object.keys(tables).forEach(function (id) { var tb = tables[id]; oldLayout[id] = { x: tb.center.x, z: tb.center.z, R: tb.R }; });
    kmAttachAll(); // 全景模式实例化: wrap 恒等, 锚点即世界坐标
    // 三桌迁位: 桌心/座位/名义半径取锚点
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id], inst = tb.rt.km; if (!inst) return;
      var c = kmAnchorPos(inst, 'TABLE_CENTER');
      if (c) tb.center.set(c.x, 0, c.z);
      tb.seats = inst.seatMap.map(function (no) {
        var p = kmAnchorPos(inst, 'SEAT_' + kmPad2(no));
        return p ? new THREE.Vector3(p.x, 0, p.z) : tb.center.clone();
      });
      tb.R = 1.95; // 椭圆桌长半轴+座位带的名义半径 (walkTo/回退坐标等残余用途)
    });
    // 荷官离组落位 (须在隐藏程序化世界之前, 且用新桌心算朝向)
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id], inst = tb.rt.km; if (!inst) return;
      var ds = kmAnchorPos(inst, 'DEALER_STAND'); if (!ds) return;
      scene.attach(tb.dealer.group);
      tb.dealer.group.position.set(ds.x, 0, ds.z);
      tb.dealer.baseYaw = Math.atan2(tb.center.x - ds.x, tb.center.z - ds.z);
      tb.dealer.group.rotation.set(0, tb.dealer.baseYaw, 0);
    });
    // 碰撞: 摘程序化桌/立牌碰撞, 换新桌碰撞 (沿长轴三圆 + 荷官位)
    for (var ci = colliders.length - 1; ci >= 0; ci--) {
      var cc = colliders[ci], hit = false;
      Object.keys(oldLayout).forEach(function (id) {
        var o = oldLayout[id];
        if (Math.abs(cc.x - o.x) < 0.01 && Math.abs(cc.z - o.z) < 0.01 && Math.abs(cc.r - (o.R + 1.02)) < 0.01) hit = true;
        var sx = o.x + Math.cos(-Math.PI / 2 - 0.85) * (o.R + 1.25), sz = o.z + Math.sin(-Math.PI / 2 - 0.85) * (o.R + 1.25);
        if (Math.abs(cc.x - sx) < 0.01 && Math.abs(cc.z - sz) < 0.01 && Math.abs(cc.r - 0.34) < 0.01) hit = true;
      });
      if (hit) colliders.splice(ci, 1);
    }
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id], inst = tb.rt.km; if (!inst) return;
      [-1.05, 0, 1.05].forEach(function (dz) { addCollider(tb.center.x, tb.center.z + dz, 1.12); });
      var ds2 = kmAnchorPos(inst, 'DEALER_STAND'); if (ds2) addCollider(ds2.x, ds2.z, 0.45);
    });
    // 拾取标记: 环境地面 (点选行走) + 桌周网格 (点桌入座); 程序化残留的 tableId 先清除防误触
    var centers = [];
    Object.keys(tables).forEach(function (id) { var tb = tables[id]; if (tb.rt.km) centers.push({ id: id, x: tb.center.x, z: tb.center.z }); });
    envGroup.traverse(function (o) {
      if (!o.isMesh) return;
      var bb = new THREE.Box3().setFromObject(o);
      var cx = (bb.min.x + bb.max.x) / 2, cz = (bb.min.z + bb.max.z) / 2;
      if (bb.max.y < 0.14 && (bb.max.x - bb.min.x) * (bb.max.z - bb.min.z) > 2) o.userData.envGround = true;
      var best = null, bd = 2.4;
      centers.forEach(function (cen) { var d = Math.sqrt((cx - cen.x) * (cx - cen.x) + (cz - cen.z) * (cz - cen.z)); if (d < bd) { bd = d; best = cen.id; } });
      if (best && bb.max.y < 2.3) o.userData.tableId = best;
    });
    if (procSnapshot) procSnapshot.forEach(function (o) {
      o.traverse(function (x) { if (x.userData && x.userData.tableId) delete x.userData.tableId; });
    });
    // 旧程序化灯光全数退出 (首测惨白主因之二, 已取证): 快照隐藏刻意跳过了 isLight,
    // 于是旧赌场的环境光/主方向光/轮廓光/每桌吊灯点光/吧台光全部继续打光, 与新房间叠加过曝。
    // 他的场景自带完整的暖暗灯光设计 (80+ 盏 AREA/SPOT, 全为琥珀色), 改按其灯位在下方重建。
    var preLights = [];
    scene.traverse(function (o) { if (o.isLight) preLights.push(o); });
    preLights.forEach(function (l) { l.visible = false; });
    // 隐藏程序化世界 (相机/灯光/光晕池/本人化身除外)
    if (procSnapshot) procSnapshot.forEach(function (o) {
      if (o === camera || o === avatar || o.isLight || o.isSprite) return;
      o.visible = false;
    });
    // 新房间灯光: 按 .blend 原灯位重建 (Blender 坐标 (x,y,z) -> three (x, z, -y))
    renderer.toneMappingExposure = 0.90; // env 模式曝光按原作 Cycles 预览的暖暗档校准 (程序模式保持 0.97; 接管为单向切换, 无需还原)
    var envLights = new THREE.Group(); envLights.name = 'kmEnvLights';
    function envPt(color, inten, x, y, z, dist, decay) {
      var L = new THREE.PointLight(color, inten, dist, decay);
      L.position.set(x, y, z); envLights.add(L); return L;
    }
    function envSpot(color, inten, x, y, z, tx, ty, tz, dist, angle) {
      var L = new THREE.SpotLight(color, inten, dist, angle, 1, 1);
      L.position.set(x, y, z); L.target.position.set(tx, ty, tz);
      envLights.add(L); envLights.add(L.target); return L;
    }
    envLights.add(new THREE.AmbientLight(0xffa860, 0.10)); // SAMPLE1: 0.12->0.10 // 低暖底光 (原场景无全域亮光, 靠灯池成像)
    envLights.add(new THREE.HemisphereLight(0xffd2a0, 0x201409, 0.20)); // SAMPLE1: 0.22->0.20 // 暖顶/暗地, 给皮椅墙面留形体
    // 三桌吊灯光池 (源: 'Paper lantern tabletop light' x3, AREA 105/56/56W 琥珀) -> 桌面聚光
    envSpot(0xffbe78, 1.6, -1.46, 2.14, 4.98, -1.468, 1.0, 4.94, 9, 0.72); // T01 SAMPLE1: 收角 1.05->0.72, dist 13->9, 光只落桌区
    envSpot(0xffbe78, 1.35, -2.13, 2.36, -0.62, -2.181, 1.0, -0.62, 13, 1.05); // T02
    envSpot(0xffbe78, 1.35, -2.08, 2.38, -5.86, -2.126, 1.0, -5.86, 13, 1.05); // T03
    // 长廊分段光池 (SAMPLE1): 取代原 4 盏均匀点光 (整条走廊一起打亮的成因)
    // 地面光池: 源 'Down corridor soft ellipse' x3 向下 SPOT 实位, 各自成池、灯间留暗
    [[1.75, 2.79, 4.48], [1.81, 2.85, 0.44], [1.7, 2.88, -2.87]].forEach(function (pp) {
      envSpot(0xffa860, 1.35, pp[0], pp[1], pp[2], pp[0], 0, pp[2], 7.5, 0.58); // SAMPLE3 修3: 收角 0.62->0.58, 池界更清、灯间暗段保留
    });
    // 墙面光池: 壁灯 escutcheon 实测位 (离墙 0.36m), 西隔墙 x=0.42 / 东墙 x=3.39
    [2.13, -1.83, -4.96, -7.68].forEach(function (zz) { envPt(0xffa860, 0.62, 0.78, 1.5, zz, 4.6, 2); }); // SAMPLE3 修3: 壁灯光心下移 2.0->1.5、程 5.2->4.6: 暖光落墙根与地毯边, 灯间留暗
    [6.8, 0.83, -2.31, -4.42].forEach(function (zz) { envPt(0xffa860, 0.70, 3.03, 1.5, zz, 4.6, 2); }); // SAMPLE3 修3: 同上 (东墙/吧台侧, 二调 0.62->0.70 助墙根落光)
    envPt(0xffa860, 0.16, 1.81, 2.9, 3.84, 7, 2); // 段间天花弱填充: 只防死黑, 不成池
    envPt(0xffa860, 0.16, 1.81, 2.9, -3.29, 7, 2);
    // 一号桌背墙 (西墙 x=-5.26) 壁灯洗墙: 壁灯位 z=3.05/6.82 (与 stile 同列), 墙板受光成面、压暗后的焦边 stile 成暗缝
    envPt(0xffa860, 0.7, -4.95, 2.0, 3.05, 5.2, 2);
    envPt(0xffa860, 0.7, -4.95, 2.0, 6.82, 5.2, 2);
    envPt(0xffa860, 0.4, -3.63, 2.47, 4.91, 6, 2); // 背墙中央暖洗 (源: 'TP / Tight amber from back wall' AREA 实位): 墙板成面, stile 保持暗缝
    envSpot(0xffb066, 0.85, -2.5, 1.6, 4.95, -5.26, 1.3, 4.95, 9, 0.8); // SAMPLE3 修2: 背墙柔和暖反光 — 光源设在桌区上方朝西墙, 径向衰减在墙面形成亮->暗过渡; 只照背墙一面, 不动全屋曝光/环境光/半球光
    // SAMPLE2 酒柜龛内光 (取代原吧台暖洗点光): 龛口面 x=2.54 / 龛底背板 x=2.99 (实测进深 0.45m), 龛口 three z[1.41,3.31]、高[1.02,2.93];
    // 两盏点光都收在龛腔内 (x=2.80), dist<=2.4 只亮层板与台面, 暖光不溢出龛口泼到走廊
    envPt(0xff9e4a, 0.55, 2.80, 2.30, 2.36, 2.4, 2); // 龛内上层洗 (上层板高约 1.94-2.02)
    envPt(0xff9e4a, 0.50, 2.80, 1.50, 2.36, 2.2, 2); // 龛内下层/台面洗 (下层板高约 1.46-1.54)
    envSpot(0xffa860, 1.3, 1.80, 2.45, 2.36, 2.54, 0.55, 2.36, 6, 0.45); // SAMPLE3 修3(定版): 酒柜下沿落光 — 纯绿诊断 (8.0 强光) 证实落点在吧台正面下沿+前方地毯; 靶心 0.25->0.55 让光多落在正面上, 暖色 1.3 为柔和落光
    envPt(0xffa860, 0.45, 2.87, 2.6, -4.18, 6, 2); // 远端茶台 (源: 'warm low tea counter')
    envPt(0xffc387, 0.5, 1.91, 2.8, -8.13, 6, 2); // 枯山水顶光 (源: 'Karesansui top graze')
    scene.add(envLights);
    if (scene.fog) { scene.fog.near = 16; scene.fog.far = 48; }
    lobbyBounds = { x0: -4.6, x1: 3.3, z0: -8.7, z1: 7.9 };
    if (mode === 'lobby' && avatar) { avatar.position.set(1.6, 0, 7.4); avatar.userData.target = null; yaw = 0.9; }
    kmBuildZones(); // P3 分区: 拾取标记/灯光就绪后按区重挂载 (traverse 类逻辑此前已完成)
    if (window.console) console.log('[KomorebiEnv] 全景接管完成: 环境三角面 ~' + envTriCount);
  }

  function buildEnvScene() { // v3: 程序环境图场景 (暖顶光面 + 橙侧光 + 红地反光), 经 PMREM 供全场 PBR 反射
    var es = new THREE.Scene();
    es.background = new THREE.Color(0x0b0605);
    function panel(color, intensity, w, h, x, y, z, rx, ry) {
      var m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color[0] * intensity, color[1] * intensity, color[2] * intensity), side: THREE.DoubleSide }));
      m.position.set(x, y, z); m.rotation.set(rx || 0, ry || 0, 0); es.add(m);
    }
    panel([1, 0.82, 0.55], 2.4, 16, 10, 0, 9, 0, Math.PI / 2, 0);      // 顶部暖光 (吊灯群的反射印象; 强度经截图校准, 过高会全场过曝)
    panel([1, 0.45, 0.18], 1.3, 12, 6, -13, 4, 0, 0, Math.PI / 2.4);    // 左侧橙红轮廓
    panel([0.45, 0.62, 1], 0.55, 10, 5, 13, 5, -4, 0, -Math.PI / 2.4);  // 右侧冷蓝夜窗 (微弱, 拉开色温层次)
    panel([0.55, 0.16, 0.12], 0.8, 18, 8, 0, -6, 0, -Math.PI / 2, 0);  // 地面酒红反光
    return es;
  }
  function initPostFx() { // v3: 辉光后期 (官方 UnrealBloomPass, 本地化于 js/postfx.js, 按需动态加载)
    loadScriptTag('../js/postfx.js').then(function () {
      if (!THREE.EffectComposer || !THREE.RenderPass || !THREE.UnrealBloomPass || !renderer) return;
      composer = new THREE.EffectComposer(renderer);
      /* v3.3: 经 composer 渲染走的是离屏目标, 默认无 MSAA——等于高/中档反而丢了 WebGLRenderer 的
       * antialias, 边缘发毛会被看成「糊」。给两个合成目标开 4x MSAA (WebGL2; 不支持时只是多一个未用属性, 无害)。 */
      /* PERF (C07-R1 四): composer 目标 MSAA 取 PERF.composerSamples (A:4 / B·F:2 / ?cs= 覆盖)。
       * 实测结论见 REPORT.md: composer samples=0 + 画布 AA 时场景边缘仍无抗锯齿 (画布 AA 只对
       * 直接渲染到画布的路径生效, composer 离屏目标必须自带 samples); 故 composer 路径保留
       * samples, direct 路径保留画布 AA——每条路径各只有一条生效的 AA, 不重复付费场景 MSAA。
       * 渲染器创建后画布 AA 无法切换, 故 antialias:true 保持 (直接路径必需)。 */
      try { perfApplyComposerSamples(PERF.composerSamples); } catch (e) {}
      composer.addPass(new THREE.RenderPass(scene, camera));
      bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(640, 480), 0.5, 0.4, 1.0); // 阈值 1.0: 只让真 HDR 高光 (灯具 emissive/金字/流光) 辉光, 不许漫反射面发白; 半径 0.55->0.4 收紧光晕扩散, 不糊边缘
      composer.addPass(bloomPass);
      applyQuality();
      perfRecordConfig('postfx-ready'); // PERF-R1b: composer 就绪后实际路径可能由 direct 变 composer, 入配置历史 (不重置统计)
    }).catch(function () { composer = null; });
  }
  function init(canvas, tableCfgs, opts) {
    onTablePick = (opts && opts.onTablePick) || function () {};
    Q.step = detectStep(); Q.tier = tierName(Q.step);
    if (PERF.bloomForcedOff && Q.step < 1) Q.step = 1; // PERF: E/F 强制关辉光, 起点即第 1 级 (避免第一次降级是空降级)
    if (PERF.fixed) Q.step = PERF.bloomForcedOff ? 1 : 0; // PERF-R1b: ?fixed=1 初始即实验起点档锁定 (与固定模式切实验同口径, 单变量干净)
    Q.tier = tierName(Q.step);
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
    /* PERF (三): info.autoReset=false, 逐帧手动 reset 后读数 (见 animate 末尾) */
    try { if (renderer.info) renderer.info.autoReset = false; } catch (e) {}
    perfProbeGpuTimer(); // PERF: GPU 计时扩展探测 (仅面板用, 不可用则显示 n/a)
    if ('toneMapping' in renderer && THREE.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping; // v3: 电影级色调映射
      renderer.toneMappingExposure = 0.97; // v3.4: 1.0->0.97 小幅收曝光, 画面更「实」, 暖色方向不变
    }
    if ('shadowMap' in renderer && renderer.shadowMap) {
      renderer.shadowMap.enabled = true;
      if (THREE.PCFSoftShadowMap !== undefined) renderer.shadowMap.type = THREE.PCFSoftShadowMap; // 单盏主光柔和阴影
    }
    if ('outputEncoding' in renderer && THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x170b08); // v1.13: 暖色电影感底色 (深酒褐)
    scene.fog = new THREE.Fog(0x170b08, 13, 40);
    camera = new THREE.PerspectiveCamera(54.4, 1, 0.1, 100); // SAMPLE1-CAM01: 纵向 FOV 按 CAM 01 (19.7mm/36mm 传感器, 16:9) 换算 54.40°
    clock = new THREE.Clock();
    scene.add(camera); // v1.13: 前景手挂在 camera 上, 需把 camera 加入场景才渲染其子级
    // v3: 环境反射 (PMREM 程序环境图) — 金饰/西装光泽/筹码的真实反射来源, 一次生成零逐帧成本
    if (typeof THREE.PMREMGenerator === 'function') {
      try {
        var pmrem = new THREE.PMREMGenerator(renderer);
        scene.environment = pmrem.fromScene(buildEnvScene(), 0.05).texture;
      } catch (e) { /* 环境图失败不阻塞: 退回纯光照 */ }
    }
    scene.add(new THREE.AmbientLight(0xffe3c0, 0.27)); // v3.4: 0.32->0.27, 环境光此前把暗部抬得发灰
    var dir = new THREE.DirectionalLight(0xffd9a8, 0.85); dir.position.set(6, 12, 4); scene.add(dir);
    dirLight = dir;
    try { // 主光阴影相机覆盖全场 (图尺寸按画质档, 见 applyQuality)
      dir.shadow.camera.left = -17; dir.shadow.camera.right = 17;
      dir.shadow.camera.top = 17; dir.shadow.camera.bottom = -17;
      dir.shadow.camera.far = 40; dir.shadow.bias = -0.0006; dir.shadow.normalBias = 0.02;
    } catch (e) {}
    var rim = new THREE.DirectionalLight(0xff8f5e, 0.35); rim.position.set(-8, 7, -9); scene.add(rim); // 橙红轮廓光 (无阴影, 成本低)
    // 大理石地面 (程序化纹理; v3: 略提金属度/降粗糙, 环境图给出镜面反射感, 不上实时反射探针)
    var floor = new THREE.Mesh(new THREE.CircleGeometry(30, 44),
      new THREE.MeshStandardMaterial({ map: marbleTexture(), bumpMap: marbleTexture(), bumpScale: 0.02, roughness: 0.52, metalness: 0.08, envMapIntensity: 0.26 })); // 线三第二轮: 配合新地板构图——粗糙 0.44->0.52、env 0.35->0.26、金属 0.12->0.08, 压掉暖色环境反射的粉褐泛光; bump 0.03->0.02 (新纹脉稀疏, 起伏让给大板分缝)
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    floorMesh = floor;
    var medallion = new THREE.Mesh(new THREE.CircleGeometry(2.7, 36),
      new THREE.MeshStandardMaterial({ map: medallionTexture(), roughness: 0.35, metalness: 0.25, envMapIntensity: 0.45 }));
    medallion.rotation.x = -Math.PI / 2; medallion.position.y = 0.008; scene.add(medallion);
    var ring = new THREE.Mesh(new THREE.RingGeometry(9, 9.35, 44),
      new THREE.MeshBasicMaterial({ color: 0xc9a227, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012; scene.add(ring);
    // 墙体 (圆柱内壁, 深色墙板纹理) + 顶部描金腰线 + 天花
    var wall = new THREE.Mesh(new THREE.CylinderGeometry(27, 27, 11, 40, 1, true),
      new THREE.MeshStandardMaterial({ map: wallTexture(), bumpMap: wallTexture(), bumpScale: 0.03, roughness: 0.9, side: THREE.BackSide, envMapIntensity: 0.12 })); // 线三精修: bump 让分板金线在斜光下有镶嵌厚度, 不再是印平的线
    wall.position.y = 5.5; scene.add(wall);
    var crown = new THREE.Mesh(new THREE.TorusGeometry(26.6, 0.07, 8, 56),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    crown.rotation.x = Math.PI / 2; crown.position.y = 6.9; scene.add(crown);
    var ceil = new THREE.Mesh(new THREE.CircleGeometry(27, 36),
      stdMat('ceil', { color: 0x0a0c10, roughness: 1 }));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = 7; scene.add(ceil);
    /* 线三精修: 天花结构——旧天花是纯黑圆盘, 吊灯吊杆插进虚空, 抬头/广角镜头上半幅全是黑洞。
     * 补: 中央徽章盘 (与地面徽章同纹, 上下呼应) + 金环 + 8 根放射深木梁 + 中圈金环, 全是平价几何。 */
    var ceilMed = new THREE.Mesh(new THREE.CircleGeometry(3.2, 36),
      new THREE.MeshStandardMaterial({ map: medallionTexture(), roughness: 0.5, metalness: 0.2, envMapIntensity: 0.3 }));
    ceilMed.rotation.x = Math.PI / 2; ceilMed.position.y = 6.97; scene.add(ceilMed);
    var ceilRing = new THREE.Mesh(new THREE.TorusGeometry(3.35, 0.05, 8, 44),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    ceilRing.rotation.x = Math.PI / 2; ceilRing.position.y = 6.95; scene.add(ceilRing);
    var beamMat = stdMat('ceilBeam', { color: 0x2a170d, roughness: 0.7 });
    for (var bm = 0; bm < 8; bm++) {
      var beam = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 22.6), beamMat);
      var ba = bm / 8 * Math.PI * 2 + Math.PI / 8;
      beam.position.set(Math.cos(ba) * 14.6, 6.93, Math.sin(ba) * 14.6);
      beam.rotation.y = -ba + Math.PI / 2; scene.add(beam);
    }
    var ceilRing2 = new THREE.Mesh(new THREE.TorusGeometry(12, 0.04, 8, 44),
      stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
    ceilRing2.rotation.x = Math.PI / 2; ceilRing2.position.y = 6.94; scene.add(ceilRing2);
    /* 线三精修: 墙板壁柱——圆柱墙面虽有贴图分板, 但整圈是一张皮, 中距离没有结构落点;
     * 每 45° 一根深胡桃壁柱 + 正面金线, 把墙切成 8 个开间, 与贴图分板错开半格不打架。 */
    var pilMat = stdMat('pilaster', { color: 0x2e1a12, roughness: 0.6 });
    for (var pl = 0; pl < 8; pl++) {
      var pa2 = pl / 8 * Math.PI * 2;
      var pil = new THREE.Mesh(new THREE.BoxGeometry(0.55, 7, 0.16), pilMat);
      pil.position.set(Math.cos(pa2) * 26.78, 3.5, Math.sin(pa2) * 26.78);
      pil.lookAt(0, 3.5, 0); scene.add(pil);
      var pilTrim = new THREE.Mesh(new THREE.BoxGeometry(0.07, 7, 0.03),
        stdMat('gold', { color: GOLD, roughness: 0.3, metalness: 0.85 }));
      pilTrim.position.set(Math.cos(pa2) * 26.68, 3.5, Math.sin(pa2) * 26.68);
      pilTrim.lookAt(0, 3.5, 0); scene.add(pilTrim);
    }
    /* 线三第三轮: 真实赌场必备小物 (全是低成本小几何+贴图, 账在 PROGRESS)——监控球机/高位音响/安全出口牌。
     * 大厅此前只有氛围陈设, 没有「运营中场所」的设施痕迹; 这三类小物专补凑近/抬头时的可信度。 */
    var domeMat = stdMat('cctvDome', { color: 0x14161c, roughness: 0.22, metalness: 0.35, envMapIntensity: 0.9 });
    var mountMat = stdMat('cctvMount', { color: 0x2a2a30, roughness: 0.5, metalness: 0.4 });
    /* 线三第五轮: 球机下移内收——第三轮自查: 旧落点 (r=19.5, y≈6.5) 在常规机位只露边缘。
     * 新落点 r=17、球 y≈6.2: 吊杆加长至触顶 (6.32-7.00, 天花 y=7.0; 梁在 22.5°+45°k, 与球机 45°+90°k 错开, 无穿模),
     * 零几何净增 (只改落点与杆长)。 */
    for (var cam = 0; cam < 4; cam++) {
      var camA = Math.PI / 4 + cam * Math.PI / 2;
      var camG = new THREE.Group();
      camG.position.set(Math.cos(camA) * 17, 0, Math.sin(camA) * 17);
      var mount = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.68, 8), mountMat);
      mount.position.y = 6.66; camG.add(mount);
      var domeBase = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 10), mountMat);
      domeBase.position.y = 6.30; camG.add(domeBase);
      var dome = new THREE.Mesh(new THREE.SphereGeometry(0.115, 10, 5, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), domeMat);
      dome.position.y = 6.30; camG.add(dome);
      var led = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.012, 0.012),
        stdMat('cctvLed', { color: 0xff2a2a, emissive: 0xff2020, emissiveIntensity: 1.6, roughness: 0.4 }));
      led.position.set(0, 6.285, 0.125); camG.add(led);
      camG.lookAt(0, 0, 0); // LED 朝厅心 (lookAt 只转水平向, 吊杆/球体对称不受影响)
      scene.add(camG);
    }
    var spkMat = stdMat('speakerBox', { color: 0x17171c, roughness: 0.6 });
    for (var spk = 0; spk < 4; spk++) {
      var spkA = Math.PI / 8 + spk * Math.PI / 2 + 0.39;
      var spkG = new THREE.Group();
      spkG.position.set(Math.cos(spkA) * 26.35, 5.55, Math.sin(spkA) * 26.35);
      var spkBox = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.74, 0.34), spkMat);
      spkG.add(spkBox);
      var spkFace = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.68),
        new THREE.MeshStandardMaterial({ map: speakerTexture(), roughness: 0.8 }));
      spkFace.position.z = 0.175; spkG.add(spkFace);
      spkG.lookAt(0, 4.6, 0); // 略朝下朝厅心, 如真实壁挂音响的下倾安装
      scene.add(spkG);
    }
    for (var ex = 0; ex < 2; ex++) {
      var exA = ex === 0 ? 2.62 : 5.76; // 吧台侧与楼梯侧各一, 避开挂画 (0.85/2.5/4.35) 与拱窗位
      var exG = new THREE.Group();
      exG.position.set(Math.cos(exA) * 26.55, 3.05, Math.sin(exA) * 26.55);
      var exBox = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.24, 0.07),
        stdMat('exitBox', { color: 0xd8d5cc, roughness: 0.5 }));
      exG.add(exBox);
      var exFace = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.215),
        new THREE.MeshBasicMaterial({ map: exitTexture() }));
      exFace.position.z = 0.037; exG.add(exFace);
      exG.lookAt(0, 3.05, 0);
      scene.add(exG);
    }
    buildDecor();
    buildBackdrop();
    buildFpHand();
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
        if (hits[j].object === floorMesh || (envMode && hits[j].object.userData.envGround)) {
          var p = hits[j].point;
          avatar.userData.target = new THREE.Vector3(
            Math.max(lobbyBounds.x0, Math.min(lobbyBounds.x1, p.x)), 0, Math.max(lobbyBounds.z0, Math.min(lobbyBounds.z1, p.z)));
          pushOutOfColliders(avatar.userData.target); // 点选目标先推出碰撞体, 自动行走才能正常抵达停下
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
    applyQuality(); // v3: 画质档落地 (像素比/阴影)
    perfRecordConfig('init'); // PERF-R1b: 初始实际生效配置快照 (composer 异步就绪后另有 postfx-ready 快照)
    perfMaybeInitPanel(); // PERF: ?fps=1 监测面板 (默认关闭)
    procSnapshot = scene.children.slice(); // 程序化世界快照: Komorebi 全景就绪时整体隐藏 (见 kmEnvTakeover)
    animate();
    initModels(); // Blender 模型异步加载 (就绪后自动换装, 失败保持程序化人物)
    initKomorebi(); // Komorebi 荷官道具异步加载 (就绪后换装三桌牌/筹码, 失败保持程序化道具)
    initKomorebiEnv(); // Komorebi 全景环境异步加载 (与道具都就绪才接管整场, 失败保持程序化赌场)
    initPostFx(); // v3: 辉光后期异步加载 (就绪且档位允许时在 animate 里接管渲染)
  }
  function resize() {
    if (!renderer) return;
    var c = renderer.domElement, w = c.clientWidth || c.parentElement.clientWidth, h = c.clientHeight || 300;
    renderer.setSize(w, h, false);
    if (composer && composer.setSize) { try { composer.setSize(w, h); } catch (e) {} }
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  function walkTo(tableId) {
    var t = tables[tableId]; if (!t) return;
    if (envMode) avatar.userData.target = new THREE.Vector3(t.center.x + t.R + 1.4, 0, t.center.z); // 全景: 走到座位侧 (+X) 廊道
    else avatar.userData.target = new THREE.Vector3(t.center.x, 0, t.center.z + t.R + 2.2);
  }
  function animate() {
    requestAnimationFrame(animate);
    perfSampleFrame(); // PERF (二): 真实帧时采样 (未钳制 performance.now() 差值, 与逻辑 dt 分离)
    perfGpuPoll(); // PERF: 轮询上一帧 GPU 计时查询结果
    var dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
    lodClock += dt; // 线三第四轮: 远桌 LOD 每 0.25s 评估一次 (6 个登记组、约 200 件, 成本可忽略)
    if (lodClock > 0.25) { lodClock = 0; updateLOD(); }
    kmZoneUpdate(t); // P3 分区整区开关 (每帧 7 次包围盒求交)
    /* 自适应画质阶梯: 逻辑见 perfLadderTick (PERF-R1b 迁入)。
     * A/B/D/E 自适应走原阶梯 (90 帧/>27 降/<18 连满 6 窗升/6s 冷却/硬底 1.5, 与 pilot 同义);
     * C/F 自适应走新阶梯 (60 帧/未钳制帧时/>24 降/<20 升/硬底 1.0/环境跳阴影档,
     * >100ms 帧封顶计入 + 连续 15 帧 >100ms 快降, 修持续卡顿永不降级; 阈值待真机校准);
     * 固定模式 (?fixed=1) 阶梯完全停用; 配置切换后 3 秒热身暂停采样。 */
    if (renderer.setPixelRatio && dt > 0) perfLadderTick(t, dt);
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
      pushOutOfColliders(avatar.position); // 家具碰撞: 不得穿入牌桌/棕榈 (穿模修复)
      avatar.position.x = Math.max(lobbyBounds.x0, Math.min(lobbyBounds.x1, avatar.position.x));
      avatar.position.z = Math.max(lobbyBounds.z0, Math.min(lobbyBounds.z1, avatar.position.z));
      // 第一人称镜头: 眼睛在化身逻辑位置上方 1.6, 按 yaw/pitch 环视
      var cp = Math.cos(pitch);
      camera.position.set(avatar.position.x, 1.48, avatar.position.z); // SAMPLE1-CAM01: 眼高 = CAM 01 离地 1.48m
      camera.lookAt(
        avatar.position.x - Math.sin(yaw) * cp,
        1.48 + Math.sin(pitch), // SAMPLE1-CAM01
        avatar.position.z - Math.cos(yaw) * cp);
    }
    // 吊灯聚焦: 对局桌的吊灯更亮, 其余调暗 (强度平滑过渡)
    for (var ci = 0; ci < chandLights.length; ci++) {
      var want = mode === 'table' ? (tableOrder[ci] === focusTable ? 1.15 : 0.32) : 0.85;
      chandLights[ci].intensity += (want - chandLights[ci].intensity) * 0.06;
    }
    Object.keys(tables).forEach(function (id, ti) {
      var tb = tables[id], d = tb.dealer, rt = tb.rt;
      /* v3 荷官发牌手势: dealT 为 0.55 秒手势的剩余时间 (由 syncTable/dealAnim 触发, 与发牌飞行同步);
       * 右臂做一次「探出—甩牌—收回」的正弦包络摆动, 左臂小幅反向, 待机时只留极轻呼吸摆 */
      if (d.dealT > 0) d.dealT = Math.max(0, d.dealT - dt);
      var dProg = d.dealT > 0 ? (0.55 - d.dealT) / 0.55 : 0;
      var sweep = d.dealT > 0 ? Math.sin(dProg * Math.PI) : 0;
      var armSwingF = d.armSwing !== undefined ? d.armSwing : 1;
      var idleSwing = Math.sin(t * 2 + ti * 1.7) * 0.045;
      var armBase = d.armBase !== undefined ? d.armBase : -0.7;
      if (d.armR) d.armR.rotation.x = armBase + idleSwing - sweep * 0.8 * armSwingF;
      if (d.armL) d.armL.rotation.x = armBase - idleSwing * 0.6 + sweep * 0.3 * armSwingF;
      d.group.rotation.y = (d.baseYaw || 0) + Math.sin(t * 0.6 + ti * 2.1) * 0.05 + sweep * 0.06; // 发牌时上身微微跟转 (baseYaw: 全景模式荷官站位朝向)
      d.group.position.y = Math.sin(t * 1.4 + ti * 1.3) * 0.008; // 呼吸浮动
      updateBlink(d, dt, ti * 1.93); // 荷官眨眼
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
      // 对手化身: 呼吸浮动 + 行动者前倾 + v3 身体语言手势与眨眼
      if (rt.figs) {
        for (var fi = 0; fi < rt.figs.length; fi++) {
          var fig = rt.figs[fi], ud = fig.userData;
          if (!ud.basePos) continue;
          fig.position.y = Math.sin(t * 1.7 + ud.phase) * 0.02;
          var leanWant = (mode === 'table' && ud.slot === rt.actorSlot) ? 0.1 * (ud.leanScale || 1) : 0;
          ud.curLean += (leanWant - ud.curLean) * Math.min(1, dt * 7);
          var gx = ud.leanDir.x * ud.curLean, gz = ud.leanDir.z * ud.curLean;
          var torsoX = 0.05 + ud.curLean * 1.1, headX = 0, armRaise = 0; // curLean 已含 leanScale 缩放
          if (ud.gesture) { // 一次性动作: 正弦包络, 幅度克制 (fold 后仰/推椅, win 弹跳+举臂, lose 低头, act 点头)
            ud.gesture.t += dt;
            var gk = ud.gesture.t / ud.gesture.dur;
            if (gk >= 1) ud.gesture = null;
            else {
              var gp = Math.sin(gk * Math.PI);
              if (ud.gesture.type === 'fold') { gx -= ud.leanDir.x * 0.11 * gp; gz -= ud.leanDir.z * 0.11 * gp; torsoX -= 0.17 * gp; }
              else if (ud.gesture.type === 'win') { fig.position.y += 0.05 * Math.abs(Math.sin(gk * Math.PI * 2)) * (1 - gk * 0.35); torsoX -= 0.10 * gp; armRaise = gp; }
              else if (ud.gesture.type === 'lose') { headX = 0.42 * gp; torsoX += 0.10 * gp; }
              else if (ud.gesture.type === 'act') { headX = 0.15 * gp; torsoX += 0.05 * gp; }
            }
          }
          fig.position.x = ud.basePos.x + gx;
          fig.position.z = ud.basePos.z + gz;
          if (ud.torso) ud.torso.rotation.x = torsoX;
          if (ud.head) ud.head.rotation.x = headX;
          if (ud.armPivots) {
            if (ud.armPivots[1]) ud.armPivots[1].rotation.x = (ud.armBaseR || 0) - armRaise * 0.95;
            if (ud.armPivots[0]) ud.armPivots[0].rotation.x = (ud.armBaseL || 0) - armRaise * 0.45;
          }
          updateBlink(ud, dt, fi * 1.37 + ud.slot * 0.71);
        }
      }
    });
    // v1.13 技能流光: 旋转/公转光点/上升/淡出, 到期回收
    for (var aui = auras.length - 1; aui >= 0; aui--) {
      var au = auras[aui];
      au.ttl -= dt;
      if (au.ttl <= 0) {
        scene.remove(au.group);
        au.rings.forEach(function (r) { if (r.material && r.material.dispose) r.material.dispose(); });
        auras.splice(aui, 1);
        continue;
      }
      var kk = au.ttl / au.max, age = au.max - au.ttl;
      au.group.rotation.y += dt * 3.2 * au.spin;
      au.group.position.y += dt * 0.12;
      au.rings.forEach(function (r, ri) {
        r.rotation.z += dt * (2 + ri) * au.spin;
        if (r.material) r.material.opacity = 0.65 * kk;
        var sc = 1 + (1 - kk) * 0.45; r.scale.set(sc, sc, sc);
      });
      au.sprites.forEach(function (s, sIdx) {
        var aa = au.phase + sIdx * (Math.PI * 2 / 6) + age * 4.2 * au.spin;
        s.position.set(Math.cos(aa) * 0.36, Math.sin(age * 5 + sIdx) * 0.07 + age * 0.16, Math.sin(aa) * 0.36);
        if (s.material) s.material.opacity = 0.55 * kk;
      });
      if (au.core && au.core.material) au.core.material.opacity = 0.3 * kk;
    }
    // v1.13 围观者待机: 轻微呼吸起伏 + 缓慢转头 + v3 偶尔点头 (只动 y/朝向/俯仰, 成本可忽略)
    for (var cwi = 0; cwi < crowdFigs.length; cwi++) {
      var cf = crowdFigs[cwi];
      cf.position.y = Math.sin(t * 1.25 + cf.userData.phase) * 0.012;
      cf.rotation.y = (cf.userData.baseRotY || 0) + Math.sin(t * 0.35 + cf.userData.phase * 2.1) * 0.07;
      cf.rotation.x = Math.sin(t * 0.45 + cf.userData.phase * 3.7) * 0.028;
    }
    // v1.13 前景手: lift 向 target 平滑趋近 (举起/收起), 举稳后带极轻微的手持晃动
    if (fpHand) {
      fpHandState.lift += (fpHandState.target - fpHandState.lift) * Math.min(1, dt * 4.5);
      if (Math.abs(fpHandState.target - fpHandState.lift) < 0.003) fpHandState.lift = fpHandState.target;
      fpHand.visible = fpHandState.lift > 0.02;
      if (fpHand.visible) {
        var L = fpHandState.lift;
        fpHand.position.y = -0.29 - (1 - L) * 0.5; // v3.2: 与 buildFpHand 举稳位同步 (左下构图, 含桌沿遮挡标定)
        fpHand.position.x = -0.52 + Math.sin(t * 0.6) * 0.004 * L;
        fpHand.rotation.x = 0.12 + (1 - L) * 0.55;
        fpHand.rotation.z = -0.20 + Math.sin(t * 0.9) * 0.012 * L; // v3.2: -0.20 为向右上扇开的基线倾角, 晃动叠加其上
      }
    }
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
      if (a.flip) a.mesh.rotation.x = -Math.PI * (1 - e); // v3 翻牌: 背面朝上起手, 落地时翻正露出牌面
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
    /* PERF (三): renderer.info 手动复位——辉光开时 info 只反映最后一道全屏四边形。
     * autoReset=false (见 init) + 每帧渲染前 reset, 渲染后读累积值, composer 多 pass 全计入;
     * direct/composer 两路径同一口径, debugState 与面板都读 perfLastInfo。 */
    try { if (renderer.info) renderer.info.reset(); } catch (e) {}
    var perfUseComposer = !!(composer && Q.bloom);
    perfGpuBegin();
    if (perfUseComposer) composer.render(); // v3 辉光接管 (高/中档且后期库就绪时)
    else renderer.render(scene, camera);
    perfGpuEnd();
    try {
      if (renderer.info && renderer.info.render) {
        perfLastInfo.calls = renderer.info.render.calls;
        perfLastInfo.triangles = renderer.info.render.triangles;
        perfLastInfo.renderPath = perfUseComposer ? 'composer' : 'direct';
      }
    } catch (e) {}
  }
  function dealAnim(tableId) {
    var tb = tables[tableId]; if (!tb) return;
    tb.dealer.dealT = 0.55;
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
    perfMarkSceneChange(); // PERF-R1b 阶段推导: 切换场景
    resetQualityStats(); // 场景切换后帧时分布完全不同, 阶梯统计重新采样, 不拿大厅的账算牌桌
    mode = 'table'; focusTable = tableId; focusSeat = seatIdx || 0;
    tb.rt.mySlot = -1; // 让 syncTable 按视图里的实际座位重新对镜头
    joyVec.x = 0; joyVec.y = 0;
    if (camera.fov !== undefined) { camera.fov = 63; camera.updateProjectionMatrix(); } // v1.13: 对局广角纳入前景手+对面人物
    applySeatCamera(tb, focusSeat);
  }
  function setLobbyView() {
    perfMarkSceneChange(); // PERF-R1b 阶段推导: 切换场景
    mode = 'lobby'; focusTable = null; fpEye = null; fpLook = null;
    if (avatar) pushOutOfColliders(avatar.position); // 离桌位置在碰撞圈内 (座位), 回大厅先推出避免镜头跳变
    if (camera.fov !== undefined) { camera.fov = 54.4; camera.updateProjectionMatrix(); } // SAMPLE1-CAM01
    fpHandState.target = 0; // 离桌收起前景手
    Object.keys(tables).forEach(function (id) {
      var tb = tables[id], rt = tb.rt;
      tb.title.visible = true;
      tb.chairs.forEach(function (ch) { ch.visible = true; });
      Object.keys(rt.cardMeshes).forEach(function (k) { rt.cardMeshes[k].visible = false; });
      if (rt.figGroup) rt.figGroup.visible = false;
      if (rt.chipGroup) rt.chipGroup.visible = false;
      if (rt.betGroups) { // v1.13: 注额筹码塔离桌隐藏并清账, 再入座按视图重建
        Object.keys(rt.betGroups).forEach(function (k) { if (rt.betGroups[k]) rt.betGroups[k].visible = false; });
        rt.betShown = {};
      }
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
      figRoles: tb && tb.rt.figs ? tb.rt.figs.map(function (f) { return f.userData.role; }) : [], // v1.8: 当前桌化身角色列表 (冒烟断言用)
      // v1.13 新增观测项: 三角面数 (桩环境无 renderer.info 时为 null) / 前景手举起量 / 围观者与流光计数
      // PERF (三): 读手动复位后的累积值 (辉光开时旧读法只剩最后一道全屏四边形 = 1/1 假象)
      triangles: perfLastInfo.triangles,
      drawCalls: perfLastInfo.calls,
      kmState: kmState,
      envState: envState, envMode: envMode, envTris: envTriCount, zones: kmZoneState(),
      kmTables: Object.keys(tables).filter(function (id) { return tables[id].rt.km; }).map(function (id) {
        var inst = tables[id].rt.km;
        return { id: id, km: inst.kmId, seats: inst.seats, scale: +inst.scale.toFixed(2), seatMap: inst.seatMap || null, instMeshes: inst.instMeshes.length, instUnsupported: !!inst.instUnsupported };
      }),
      handLift: +fpHandState.lift.toFixed(3), handTarget: fpHandState.target,
      crowd: crowdFigs.length, auras: auras.length,
      // 建模管线观测项: 碰撞体数量 / 化身逻辑位置 (碰撞验证) / 模型加载状态与模板数
      colliders: colliders.length,
      avatarPos: avatar ? { x: +avatar.position.x.toFixed(2), z: +avatar.position.z.toFixed(2) } : null,
      modelsState: modelsState, modelTemplates: Object.keys(modelTemplates).length,
      figKinds: tb && tb.rt.figs ? tb.rt.figs.map(function (f) { return f.userData.gltf ? 'glb' : 'proc'; }) : [],
      // v3 画质观测项: 当前档位 / 辉光是否接管 / 环境图与阴影是否启用 (截图与分档验证用)
      quality: Q.tier, qstep: Q.step, pixRatio: pixRatio, bloom: !!(composer && Q.bloom),
      envMap: !!(scene && scene.environment),
      shadows: !!(dirLight && dirLight.castShadow),
      perf: perfState() // PERF: 实验配置 + 帧时统计 + 修正后绘制数 (面板/真机对照用)
    };
  }
  function debugSetView(x, z, yawVal, pitchVal) { // 验证专用: 大厅第一人称机位直设 (与原作同机位对照截图用, 不影响玩法状态)
    if (!avatar) return;
    avatar.position.set(x, 0, z);
    avatar.userData.target = null;
    yaw = yawVal; pitch = pitchVal;
  }
  function setQuality(tier) { // 手动设档 (设置页/验证用); 阶梯口径映射: high->0 / mid->2 / low->5, 非法档位忽略
    if (PERF.fixed) { perfLog('exp', '固定模式: setQuality(' + tier + ') 已忽略 (参数锁定)'); return; } // PERF-R1b
    var map = { high: 0, mid: 2, low: 5 };
    if (!(tier in map)) return;
    var ns = Math.min(map[tier], QSTEPS.length - 1);
    if (PERF.bloomForcedOff && ns < 1) ns = 1; // PERF: E/F 强制关辉光时不回 0 档
    perfSetStep(ns, 'manual:' + tier, -99); // 手动设档不受自动阶梯的冷却约束
    resetQualityStats();
    applyQuality();
    resize();
  }

  window.Casino3D = {
    init: init, dealAnim: dealAnim, setTableView: setTableView, setLobbyView: setLobbyView,
    walkTo: walkTo, setJoystick: setJoystick, resize: resize, ready: ready,
    syncTable: syncTable, fxSwap: fxSwap, fxRedraw: fxRedraw, fxShuffle: fxShuffle, fxHighlight: fxHighlight, fxAura: fxAura,
    debugState: debugState, setQuality: setQuality, debugSetView: debugSetView,
    perfState: perfState, perfSetExperiment: perfSetExperiment, perfSetDpr: perfSetDpr, perfExportData: perfExportData, perfSummary: perfSummary,
    perfSetComposerSamples: function (n) { perfApplyComposerSamples(n); perfAfterConfigChange('composer-samples-' + n); }, // PERF (仅供 AA 验证用; PERF-R1b 起亦走统一后处理)
    perfSetFixed: perfSetFixed, perfSessionStart: perfSessionStart, perfSessionStop: perfSessionStop, // PERF-R1b
    perfSessionClear: perfSessionClear, perfSessionStats: perfSessionStats,
    perfComputeSessionStats: perfComputeSessionStats, perfConfigSnapshot: perfConfigSnapshot,
    /* PERF-R1b 验证钩子 (仅测试包): 无头模拟帧序列驱动阶梯/时段/可见性处理函数,
     * 不改任何玩法状态; 真机测试流程不使用。 */
    perfTestHooks: {
      feedLadder: function (ms, t) { // 喂一帧给阶梯 (t=时钟秒, 须递增且 >20 才采样)
        perfLastRawMs = ms;
        perfLadderTick(t, Math.min(ms, 50) / 1000);
        return { step: Q.step, severeStreak: perfSevereStreak, rawCnt: perfRawCnt, goodWindows: goodWindows };
      },
      setLadderState: function (o) { // 直接设定阶梯内部状态供模拟 (exp/fixed/step/env/冷却/热身)
        if (o.exp) { PERF.exp = o.exp; PERF.ladderVer = PERF_EXP_DEFS[o.exp].ladder; PERF.bloomForcedOff = !!PERF_EXP_DEFS[o.exp].bloomOff; }
        if (o.fixed !== undefined) PERF.fixed = !!o.fixed;
        if (o.envMode !== undefined) envMode = !!o.envMode;
        if (o.modelsState !== undefined) modelsState = o.modelsState;
        perfRebuildLadder('test-hook');
        if (o.step !== undefined) Q.step = o.step;
        if (o.lastStepChange !== undefined) lastStepChange = o.lastStepChange;
        perfResetFrameStats(); resetQualityStats();
        perfWarmupUntil = o.warmup ? performance.now() + PERF_WARMUP_MS : 0;
        if (renderer) applyQuality();
        return { step: Q.step, qsteps: QSTEPS.length, ladder: PERF.ladderVer, fixed: PERF.fixed };
      },
      feedSessionFrame: function (ms, phase, relMs) { // 直接录一帧进时段 (绕过真实帧时)
        if (perfSession.state !== 'recording') return false;
        perfSession.frames.push(ms); perfSession.phases.push(phase || 'stable');
        perfSession.times.push(relMs === undefined ? perfSession.frames.length * 16.7 : relMs);
        return true;
      },
      visibility: function (hidden, now) { perfVisibilityChange(hidden, now); return perfInvalidIntervalsAll.slice(); },
      sampleFrameAt: function () { perfSampleFrame(); return { lastRawMs: perfLastRawMs, sessionFrames: perfSession.frames.length, invalidFrameCount: perfSession.invalidFrameCount }; },
      sessionRaw: function () { return { state: perfSession.state, frames: perfSession.frames.length,
        invalidIntervals: perfSession.invalidIntervals, invalidFrameCount: perfSession.invalidFrameCount,
        warmupFrames: perfSession.warmupFrames, tierChanges: perfSession.tierChanges, truncated: perfSession.truncated }; },
      configHistory: function () { return perfConfigHistory.slice(); }
    },
    EMOTES: EMOTES, EMOTE_MS: EMOTE_MS, showEmote: showEmote, drawFaceIcon: drawFaceIcon
  };
})();
