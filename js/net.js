/* 联机层 (PeerJS 公共云 0.peerjs.com, 房主制)
 * 房主端运行引擎并按接收者过滤私有视图后下发; 客人端只发送动作意图。
 * 若 PeerJS CDN/云不可用, 本文件降级: NetHost/NetGuest 构造即回调错误, 单人模式不受影响。
 */
(function () {
  'use strict';
  var PREFIX = 'qsdz-poker-';
  function available() { return typeof Peer !== 'undefined'; }

  function makeCode() {
    var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', s = '';
    for (var i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  function NetHost(code, handlers) {
    this.code = code;
    this.handlers = handlers || {};
    this.conns = {};        // connKey -> conn
    this.playerConn = {};   // playerId -> connKey
    this.peer = null;
    if (!available()) { this._err('PeerJS 未加载(网络/CDN 不可用),联机不可用'); return; }
    var self = this;
    try {
      this.peer = new Peer(PREFIX + code, { debug: 0 });
    } catch (e) { this._err('Peer 初始化失败: ' + e.message); return; }
    this.peer.on('open', function () { if (self.handlers.onReady) self.handlers.onReady(code); });
    this.peer.on('error', function (err) {
      var msg = err.type === 'unavailable-id' ? '房间码已被占用,请重新创建' : ('联机错误: ' + err.type);
      self._err(msg);
    });
    this.peer.on('connection', function (conn) {
      var key = conn.peer;
      self.conns[key] = conn;
      conn.on('data', function (msg) {
        if (!msg || !msg.type) return;
        if (msg.type === 'sit') { if (self.handlers.onSit) self.handlers.onSit(key, msg); }
        else if (msg.type === 'action') { if (self.handlers.onAction) self.handlers.onAction(key, msg); }
        else if (msg.type === 'hello') { if (self.handlers.onHello) self.handlers.onHello(key, msg); }
        else if (msg.type === 'emote') { if (self.handlers.onEmote) self.handlers.onEmote(key, msg); } // v1.7 表情: 轻量互动消息, 不进引擎
      });
      conn.on('close', function () { delete self.conns[key]; if (self.handlers.onLeave) self.handlers.onLeave(key); });
    });
  }
  NetHost.prototype._err = function (m) { if (this.handlers.onError) this.handlers.onError(m); };
  NetHost.prototype.bindPlayer = function (connKey, playerId) { this.playerConn[playerId] = connKey; };
  NetHost.prototype.playerOf = function (connKey) {
    for (var pid in this.playerConn) if (this.playerConn[pid] === connKey) return pid;
    return null;
  };
  NetHost.prototype.sendTo = function (playerId, msg) {
    var key = this.playerConn[playerId], conn = key && this.conns[key];
    if (conn && conn.open) { try { conn.send(msg); } catch (e) {} }
  };
  NetHost.prototype.broadcast = function (msg) { // v1.7: 全桌广播 (表情等轻量互动), 发给所有已连接客人
    for (var k in this.conns) { var c = this.conns[k]; if (c && c.open) { try { c.send(msg); } catch (e) {} } }
  };
  NetHost.prototype.destroy = function () { if (this.peer) { try { this.peer.destroy(); } catch (e) {} } };

  function NetGuest(handlers) {
    this.handlers = handlers || {};
    this.peer = null; this.conn = null;
    if (!available()) { this._err('PeerJS 未加载(网络/CDN 不可用),联机不可用'); }
  }
  NetGuest.prototype._err = function (m) { if (this.handlers.onError) this.handlers.onError(m); };
  NetGuest.prototype.connect = function (code) {
    if (!available()) return;
    var self = this;
    try { this.peer = new Peer({ debug: 0 }); } catch (e) { this._err('Peer 初始化失败'); return; }
    this.peer.on('error', function (err) {
      var msg = err.type === 'peer-unavailable' ? '找不到该房间(房主不在线或房间码错误)' : ('联机错误: ' + err.type);
      self._err(msg);
    });
    this.peer.on('open', function () {
      var conn = self.peer.connect(PREFIX + code, { reliable: true });
      self.conn = conn;
      conn.on('open', function () { if (self.handlers.onOpen) self.handlers.onOpen(); });
      conn.on('data', function (msg) { if (self.handlers.onMessage) self.handlers.onMessage(msg); });
      conn.on('close', function () { if (self.handlers.onClose) self.handlers.onClose(); });
    });
  };
  NetGuest.prototype.send = function (msg) {
    if (this.conn && this.conn.open) { try { this.conn.send(msg); } catch (e) {} }
  };
  NetGuest.prototype.destroy = function () { if (this.peer) { try { this.peer.destroy(); } catch (e) {} } };

  window.Net = { Host: NetHost, Guest: NetGuest, makeCode: makeCode, available: available };
})();
