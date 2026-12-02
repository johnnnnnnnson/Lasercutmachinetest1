/* 白板雷切引擎：單元三實驗室、單元四任務共用
   板子內部解析度 900×600（= 300×200 mm，1 mm = 3 px），畫面用 CSS 縮放 */
(function(){
  var W = 900, H = 600, CELL = 6, PX_PER_MM = 3;

  /* 參數範圍：依嘉生 12/2 實機實測（一次只改一個變因）校正。
     木板 3mm 刻印：太淺 40/200、剛好 25/150、太深 75/50
     木板 3mm 切割：未切透 45/150、剛好 45/5、太焦 85/5
     壓克力 5mm 刻印：太淺 25/200、剛好 25/150、太深 50/150
     壓克力 5mm 切割：未切透 55/100、剛好 55/5、太焦 85/5
     判斷值 e = 功率 ÷ 速度^ALPHA（網站不教公式，只用來判斷）；刻印對速度較敏感，ALPHA 取 2。
     切割的範圍以 3mm 為基準，依厚度等比放大（木板 5mm、壓克力 3mm 為推估）。 */
  var ALPHA = { engrave:2, cut:1 };
  var OK = {
    wood:    { engrave:[0.00105, 0.0025], cut:[6, 13] },
    acrylic: { engrave:[0.0008, 0.0019],  cut:[4.5, 8.4] }
  };
  function classify(mat, mode, power, speed, focus, th){
    var e = power / Math.pow(speed, ALPHA[mode]) * (focus == null ? 1 : focus), r0 = OK[mat][mode];
    var k = (mode === 'cut' && th) ? th / 3 : 1, r = [r0[0] * k, r0[1] * k];
    return { e:e, cls: e < r[0] ? 'low' : (e > r[1] ? 'high' : 'ok') };
  }
  /* 某個速度下「剛好」的功率範圍 */
  function powerAt(r, speed, mode){ var m = Math.pow(speed, ALPHA[mode]); return [r[0] * m, r[1] * m]; }
  var LABEL = {
    engrave:{ low:'太淺', ok:'適中', high:'太深・焦黑' },
    cut:    { low:'沒切透', ok:'剛好', high:'太焦' }
  };
  var LABEL_ACR = { cut:{ low:'切不穿', ok:'剛好・邊緣平滑', high:'太熱・融化捲邊' }, engrave:{ low:'太淺', ok:'適中', high:'太深' } };
  function label(mat, mode, cls){ return (mat === 'acrylic' ? LABEL_ACR : LABEL)[mode][cls]; }

  function seeded(s){ return function(){ s = (s * 16807) % 2147483647; return s / 2147483647; }; }

  function honey(){
    var p = document.createElement('canvas'); p.width = 24; p.height = 21;
    var x = p.getContext('2d'); x.fillStyle = '#1d1c1a'; x.fillRect(0, 0, 24, 21);
    x.strokeStyle = '#6b6862'; x.lineWidth = 1.4;
    function hex(cx, cy){ x.beginPath(); for(var i = 0; i < 6; i++){ var a = Math.PI / 3 * i + Math.PI / 6; x[i ? 'lineTo' : 'moveTo'](cx + 7 * Math.cos(a), cy + 7 * Math.sin(a)); } x.closePath(); x.stroke(); }
    hex(6, 5); hex(18, 5); hex(0, 15.5); hex(12, 15.5); hex(24, 15.5);
    return p;
  }

  function Board(stage){
    var self = this;
    stage.classList.add('bd');
    stage.innerHTML = '<canvas class="c-mat"></canvas><canvas class="c-sk"></canvas><canvas class="c-burn"></canvas><canvas class="c-ov"></canvas>';
    var cs = stage.querySelectorAll('canvas');
    this.cM = cs[0]; this.cS = cs[1]; this.cB = cs[2]; this.cO = cs[3];
    [this.cM, this.cS, this.cB, this.cO].forEach(function(c){ c.width = W; c.height = H; });
    this.xM = this.cM.getContext('2d'); this.xS = this.cS.getContext('2d'); this.xB = this.cB.getContext('2d'); this.xO = this.cO.getContext('2d');
    this.material = 'wood'; this.strokes = []; this.pen = { kind:'vec', layer:'A', tool:'free' };
    this.enabled = true; this.running = false; this.head = null;
    this.layerStyle = { A:{ c:'rgba(36,70,140,.75)', dash:null }, B:{ c:'rgba(210,40,40,.85)', dash:[8, 6] } };
    this.honey = this.xM.createPattern(honey(), 'repeat');
    this.onStroke = null;
    var cur = null, start = null;
    function pos(e){ var r = self.cO.getBoundingClientRect(); return { x:(e.clientX - r.left) / r.width * W, y:(e.clientY - r.top) / r.height * H }; }
    /* 放好的圖形：一指拖曳移動，兩指捏合縮放（editShapes 開啟時） */
    var ptr = {}, ed = null;
    function ptrs(){ return Object.keys(ptr).map(function(k){ return ptr[k]; }); }
    function nearEdge(p, pts, d){
      for(var i = 1; i < pts.length; i++){ var a = pts[i - 1], c = pts[i], vx = c.x - a.x, vy = c.y - a.y, L = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L));
        if(Math.hypot(a.x + vx * t - p.x, a.y + vy * t - p.y) < d) return true; }
      return false;
    }
    // 小圖形點裡面就能拖；大外框只有點在邊上才拖（裡面留給放新圖形）；重疊時選最小的
    function hit(p){
      var best = null, ba = 1e12, pad = Math.max(14, 10 * self.lw());
      for(var i = self.strokes.length - 1; i >= 0; i--){
        var s = self.strokes[i]; if(s.done || !s.shape) continue;
        var b = bbox(s.pts), area = Math.max(1, b.w * b.h), ok = false;
        if(s.closed && b.w > 150 && b.h > 110) ok = nearEdge(p, s.pts, pad * 1.4);
        else if(s.closed && b.w > 30 && b.h > 30) ok = inPoly(p, s.pts) || nearEdge(p, s.pts, pad);
        else ok = p.x > b.x0 - pad && p.x < b.x1 + pad && p.y > b.y0 - pad && p.y < b.y1 + pad;
        if(ok && area < ba){ best = s; ba = area; }
      }
      return best;
    }
    /* 選到的圖形：右上角紅色 ✕（刪除）、右下角方塊（拖拉縮放） */
    function handles(s){ var b = bbox(s.pts), pd = 8 * self.lw(), r = 11 * self.lw(); return { del:{ x:b.x1 + pd, y:b.y0 - pd, r:r }, rs:{ x:b.x1 + pd, y:b.y1 + pd, r:r }, b:b }; }
    this.handles = handles;
    function edStart(s, mode){
      var b = bbox(s.pts), P = ptrs();
      ed = { s:s, mode:mode, base:s.pts.map(function(q){ return { x:q.x, y:q.y }; }), c:{ x:(b.x0 + b.x1) / 2, y:(b.y0 + b.y1) / 2 }, p0:P[0], d0:P.length > 1 ? Math.hypot(P[0].x - P[1].x, P[0].y - P[1].y) : 0, moved:false };
      self.sel = s; self.redrawSketch();
    }
    this.cO.addEventListener('pointerdown', function(e){
      if(!self.enabled || self.running) return;
      self.cO.setPointerCapture(e.pointerId);
      var p = pos(e); ptr[e.pointerId] = p;
      if(self.editShapes){
        var n = ptrs().length;
        if(n === 2){   // 第二指：取消正在畫的，改成縮放
          if(cur && cur.tool === 'free'){ var ix = self.strokes.indexOf(cur); if(ix >= 0) self.strokes.splice(ix, 1); }
          cur = null;
          var tg = (ed && ed.s) || self.sel || hit(ptrs()[0]);
          if(tg) edStart(tg, 'scale'); else self.redrawSketch();
          return;
        }
        if(n > 2) return;
        if(self.sel && self.strokes.indexOf(self.sel) >= 0 && !self.sel.done){
          var HD = handles(self.sel);
          if(Math.hypot(p.x - HD.del.x, p.y - HD.del.y) < HD.del.r * 1.6){
            var gone = self.sel, ix0 = self.strokes.indexOf(gone); self.strokes.splice(ix0, 1); self.sel = null; self.redrawSketch();
            if(self.onDelete) self.onDelete(gone); return;
          }
          if(Math.hypot(p.x - HD.rs.x, p.y - HD.rs.y) < HD.rs.r * 1.6){ edStart(self.sel, 'resize'); ed.a = { x:HD.b.x0, y:HD.b.y0 }; ed.bw = Math.max(1, HD.b.w); ed.bh = Math.max(1, HD.b.h); return; }
        }
        var h0 = hit(p);
        if(h0){ edStart(h0, 'move'); return; }
        if(self.sel){ self.sel = null; }
      }
      start = p;
      cur = { layer:self.pen.layer, kind:self.pen.kind, tool:self.pen.tool, pts:[p], done:false };
      if(cur.tool === 'free') self.strokes.push(cur);
      self.redrawSketch();
    });
    this.cO.addEventListener('pointermove', function(e){
      var p = pos(e);
      if(ptr[e.pointerId]) ptr[e.pointerId] = p;
      if(ed){
        var P = ptrs();
        if(ed.mode === 'scale' && P.length > 1){
          var k = Math.max(0.25, Math.min(4, Math.hypot(P[0].x - P[1].x, P[0].y - P[1].y) / (ed.d0 || 1)));
          ed.s.pts = ed.base.map(function(q){ return { x:ed.c.x + (q.x - ed.c.x) * k, y:ed.c.y + (q.y - ed.c.y) * k }; });
          ed.moved = true; self.redrawSketch();
        } else if(ed.mode === 'resize' && P.length === 1){
          var kx = Math.max(0.15, (P[0].x - ed.a.x) / ed.bw), ky = Math.max(0.15, (P[0].y - ed.a.y) / ed.bh);
          if(ed.s.shape === 'circle' || ed.s.shape === 'star'){ kx = ky = Math.max(kx, ky); }
          ed.s.pts = ed.base.map(function(q){ return { x:ed.a.x + (q.x - ed.a.x) * kx, y:ed.a.y + (q.y - ed.a.y) * ky }; });
          ed.moved = true; self.redrawSketch();
        } else if(ed.mode === 'move' && P.length === 1){
          var dx = P[0].x - ed.p0.x, dy = P[0].y - ed.p0.y;
          if(!ed.moved && Math.hypot(dx, dy) < 4) return;
          ed.s.pts = ed.base.map(function(q){ return { x:q.x + dx, y:q.y + dy }; });
          ed.moved = true; self.redrawSketch();
        }
        return;
      }
      if(!cur) return;
      if(cur.tool === 'circle' && !self.boxShapes){
        var r = Math.hypot(p.x - start.x, p.y - start.y); cur.pts = circlePts(start.x, start.y, r);
        self.redrawSketch(cur);
      } else if(cur.tool !== 'free'){
        cur.pts = shapePts(cur.tool, start, p); self.redrawSketch(cur);
      } else {
        var l = cur.pts[cur.pts.length - 1]; if(Math.hypot(p.x - l.x, p.y - l.y) < 2) return;
        cur.pts.push(p); self.redrawSketch();
      }
    });
    function up(e){
      if(e) delete ptr[e.pointerId];
      if(ed){
        if(ptrs().length === 0 || ed.mode === 'scale' && ptrs().length < 2){
          var dn = ed; ed = null;
          if(ptrs().length === 1 && dn.mode === 'scale'){ /* 剩一指：等放開，不接著拖 */ }
          if(dn.moved && self.onEdit) self.onEdit(dn.s, dn.mode);
          self.redrawSketch();
        }
        return;
      }
      if(!cur) return;
      if(cur.tool !== 'free'){ var bb = bbox(cur.pts); if(cur.pts.length > 3 && bb.w > 10 && bb.h > 10){ cur.closed = true; cur.shape = cur.tool; self.strokes.push(cur); } else cur = null; }
      if(!cur){ self.redrawSketch(); return; }
      var s = cur; cur = null; self.redrawSketch();
      if(self.onStroke) self.onStroke(s);
    }
    this.cO.addEventListener('pointerup', up); this.cO.addEventListener('pointercancel', up);
    this.drawMaterial();
    var loop = function(){ self.drawOver(); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  }
  function bbox(pts){ var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; pts.forEach(function(p){ if(p.x < x0) x0 = p.x; if(p.y < y0) y0 = p.y; if(p.x > x1) x1 = p.x; if(p.y > y1) y1 = p.y; }); return { x0:x0, y0:y0, x1:x1, y1:y1, w:x1 - x0, h:y1 - y0 }; }
  function shapePts(kind, a, b){
    var x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = x1 - x0, h = y1 - y0, pts = [], i, t;
    function edge(p, q){ var n = Math.max(2, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 8)); for(var k = 0; k < n; k++) pts.push({ x:p.x + (q.x - p.x) * k / n, y:p.y + (q.y - p.y) * k / n }); }
    function poly(vs){ for(var k = 0; k < vs.length; k++) edge(vs[k], vs[(k + 1) % vs.length]); pts.push({ x:vs[0].x, y:vs[0].y }); }
    if(kind === 'rect') poly([{ x:x0, y:y0 }, { x:x1, y:y0 }, { x:x1, y:y1 }, { x:x0, y:y1 }]);
    else if(kind === 'tri') poly([{ x:cx, y:y0 }, { x:x1, y:y1 }, { x:x0, y:y1 }]);
    else if(kind === 'star'){ var vs = [], R = Math.min(w, h) / 2; for(i = 0; i < 10; i++){ t = -Math.PI / 2 + i * Math.PI / 5; var rr = i % 2 ? R * 0.42 : R; vs.push({ x:cx + Math.cos(t) * rr, y:cy + Math.sin(t) * rr }); } poly(vs); }
    else if(kind === 'line'){ edge(a, b); pts.push({ x:b.x, y:b.y }); }
    else { var r = Math.min(w, h) / 2; for(i = 0; i <= 72; i++){ t = i / 72 * Math.PI * 2; pts.push({ x:cx + Math.cos(t) * r, y:cy + Math.sin(t) * r }); } }
    return pts;
  }
  function circlePts(cx, cy, r){ var a = []; for(var i = 0; i <= 72; i++){ var t = i / 72 * Math.PI * 2; a.push({ x:cx + Math.cos(t) * r, y:cy + Math.sin(t) * r }); } return a; }
  Board.circlePts = circlePts; Board.shapePts = shapePts; Board.bbox = bbox;
  Board.prototype.addShape = function(kind, cx, cy, w, h, layer){
    var s = { layer:layer || this.pen.layer, kind:'vec', tool:kind, shape:kind, closed:kind !== 'line', pts:shapePts(kind, { x:cx - w / 2, y:cy - h / 2 }, { x:cx + w / 2, y:cy + h / 2 }), done:false };
    this.strokes.push(s); this.redrawSketch(); if(this.onStroke) this.onStroke(s); return s;
  };
  Board.prototype.toBoard = function(clientX, clientY){ var r = this.cO.getBoundingClientRect(); if(clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null; return { x:(clientX - r.left) / r.width * W, y:(clientY - r.top) / r.height * H }; };

  Board.prototype.setMaterial = function(m){ this.material = m; this.drawMaterial(); };
  Board.prototype.drawMaterial = function(){
    var x = this.xM;
    x.clearRect(0, 0, W, H);
    if(this.material.indexOf('wood') === 0){
      var g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#DDB984'); g.addColorStop(1, '#CFA66C');
      x.fillStyle = g; x.fillRect(0, 0, W, H);
      var rnd = seeded(11);
      for(var i = 0; i < 80; i++){
        var y = rnd() * H, a = 0.05 + rnd() * 0.08; x.strokeStyle = 'rgba(120,78,35,' + a + ')'; x.lineWidth = 0.6 + rnd() * 1.8;
        x.beginPath(); for(var xx = -10; xx <= W + 10; xx += 14){ var yy = y + Math.sin(xx / (70 + rnd() * 40) + i) * 3.2; if(xx < 0) x.moveTo(xx, yy); else x.lineTo(xx, yy); } x.stroke();
      }
    } else {
      // 壓克力：淺色底＋淡藍色透明板，蜂巢只淡淡透出來（原本底太暗，看起來一片黑）
      x.fillStyle = '#E9EEEE'; x.fillRect(0, 0, W, H);
      x.save(); x.globalAlpha = 0.22; x.fillStyle = this.honey; x.fillRect(0, 0, W, H); x.restore();
      x.fillStyle = 'rgba(150,208,228,.55)'; x.fillRect(0, 0, W, H);
      var g2 = x.createLinearGradient(0, 0, W, H); g2.addColorStop(0, 'rgba(255,255,255,.35)'); g2.addColorStop(.45, 'rgba(255,255,255,0)'); g2.addColorStop(.7, 'rgba(255,255,255,.12)'); g2.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g2; x.fillRect(0, 0, W, H);
    }
  };
  // 畫面上的板子比 900px 小（手機、平板）時，線條跟著加粗，手指畫的軌跡才看得到
  Board.prototype.lw = function(){ var r = this.cO.getBoundingClientRect(); return r.width ? Math.max(1, Math.min(3, W / r.width * 0.9)) : 1; };
  Board.prototype.clear = function(){
    this.strokes = []; this.sel = null; this.xS.clearRect(0, 0, W, H); this.xB.clearRect(0, 0, W, H); this.head = null;
  };
  Board.prototype.redrawSketch = function(extra){
    var x = this.xS, self = this; x.clearRect(0, 0, W, H);
    this.strokes.concat(extra ? [extra] : []).forEach(function(s){
      if(s.done || s.pts.length < 1) return;
      var st = self.layerStyle[s.layer] || self.layerStyle.A;
      x.lineCap = 'round'; x.lineJoin = 'round';
      if(s.kind === 'ras'){ x.strokeStyle = 'rgba(70,70,80,.42)'; x.lineWidth = CELL * 2.6; x.setLineDash([]); }
      else { x.strokeStyle = st.c; x.lineWidth = 2.6 * self.lw(); x.setLineDash(st.dash || []); }
      x.beginPath(); x.moveTo(s.pts[0].x, s.pts[0].y); s.pts.forEach(function(p){ x.lineTo(p.x, p.y); });
      if(s.pts.length === 1) x.lineTo(s.pts[0].x + 0.1, s.pts[0].y);
      x.stroke();
    });
    x.setLineDash([]);
    if(this.sel && !this.sel.done && this.strokes.indexOf(this.sel) >= 0 && !this.running){   // 選到的圖形：虛線框
      var b = bbox(this.sel.pts), pd = 8 * this.lw();
      x.save(); x.strokeStyle = 'rgba(31,29,26,.7)'; x.lineWidth = 1.5 * this.lw(); x.setLineDash([6 * this.lw(), 5 * this.lw()]);
      x.strokeRect(b.x0 - pd, b.y0 - pd, b.w + pd * 2, b.h + pd * 2); x.restore();
      if(this.handles && this.sel.shape){
        var HH = this.handles(this.sel), lw = this.lw();
        x.save(); x.setLineDash([]);
        x.fillStyle = '#D2392B'; x.strokeStyle = '#fff'; x.lineWidth = 2.2 * lw; x.beginPath(); x.arc(HH.del.x, HH.del.y, HH.del.r, 0, Math.PI * 2); x.fill(); x.stroke();
        var d = HH.del.r * 0.42; x.strokeStyle = '#fff'; x.lineWidth = 2.6 * lw; x.lineCap = 'round'; x.beginPath(); x.moveTo(HH.del.x - d, HH.del.y - d); x.lineTo(HH.del.x + d, HH.del.y + d); x.moveTo(HH.del.x + d, HH.del.y - d); x.lineTo(HH.del.x - d, HH.del.y + d); x.stroke();
        var q = HH.rs.r * 0.8; x.fillStyle = '#FFFDF6'; x.strokeStyle = '#1F1D1A'; x.lineWidth = 2.4 * lw; x.fillRect(HH.rs.x - q, HH.rs.y - q, q * 2, q * 2); x.strokeRect(HH.rs.x - q, HH.rs.y - q, q * 2, q * 2);
        x.beginPath(); x.moveTo(HH.rs.x - q * .5, HH.rs.y + q * .5); x.lineTo(HH.rs.x + q * .5, HH.rs.y - q * .5); x.moveTo(HH.rs.x, HH.rs.y + q * .5); x.lineTo(HH.rs.x + q * .5, HH.rs.y); x.stroke();
        x.restore();
      }
    }
  };
  Board.prototype.pending = function(layer){ return this.strokes.filter(function(s){ return !s.done && (layer == null || s.layer === layer) && s.pts.length > 1; }); };
  Board.prototype.isClosed = function(s){ if(s.closed) return true; if(s.kind !== 'vec' || s.pts.length < 10) return false; var a = s.pts[0], b = s.pts[s.pts.length - 1]; return Math.hypot(a.x - b.x, a.y - b.y) < 30; };

  /* 燒出痕跡 */
  Board.prototype.seg = function(mode, cls, a, b, off){
    var x = this.xB, wood = this.material.indexOf('wood') === 0; off = off || { x:0, y:0 };
    var ax = a.x + off.x, ay = a.y + off.y, bx = b.x + off.x, by = b.y + off.y;
    x.lineCap = 'round'; x.lineJoin = 'round';
    function line(c, w){ x.strokeStyle = c; x.lineWidth = w; x.beginPath(); x.moveTo(ax, ay); x.lineTo(bx, by); x.stroke(); }
    if(mode === 'engrave'){
      if(cls === 'low'){ if(Math.random() < 0.55) line(wood ? 'rgba(92,56,22,.45)' : 'rgba(255,255,255,.35)', 1.8); }
      else if(cls === 'ok'){ line(wood ? 'rgba(80,44,16,.35)' : 'rgba(255,255,255,.35)', 5); line(wood ? '#4A2810' : 'rgba(255,255,255,.92)', 3); }
      else { line(wood ? 'rgba(25,12,4,.35)' : 'rgba(255,255,255,.4)', 11); line(wood ? '#140A03' : '#FFFFFF', 5.5); }
    } else {
      if(cls === 'low'){ line(wood ? 'rgba(110,70,30,.35)' : 'rgba(255,255,255,.3)', 1.4); }
      else if(cls === 'ok'){ line(wood ? 'rgba(70,40,14,.3)' : 'rgba(255,255,255,.4)', 4); line(wood ? '#2A1606' : 'rgba(40,90,110,.9)', 1.8); }
      else if(wood){ line('rgba(40,20,6,.4)', 13); line('#0D0703', 5); }
      else {
        var n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 3));
        for(var i = 0; i < n; i++){ var t = i / n, px = ax + (bx - ax) * t + (Math.random() - .5) * 5, py = ay + (by - ay) * t + (Math.random() - .5) * 5;
          x.fillStyle = 'rgba(255,255,255,.75)'; x.beginPath(); x.arc(px, py, 2 + Math.random() * 3, 0, 7); x.fill();
          x.fillStyle = 'rgba(120,150,160,.5)'; x.beginPath(); x.arc(px + 1, py + 1, 1.2, 0, 7); x.fill(); }
        line('rgba(70,110,120,.8)', 1.6);
      }
    }
  };
  Board.prototype.cell = function(c, r, cls, off){
    var x = this.xB, wood = this.material.indexOf('wood') === 0, px = c * CELL + (off ? off.x : 0), py = r * CELL + (off ? off.y : 0);
    if(cls === 'low'){ if(Math.random() < 0.5) return; x.fillStyle = wood ? 'rgba(92,56,22,.35)' : 'rgba(255,255,255,.3)'; }
    else if(cls === 'ok') x.fillStyle = wood ? 'rgba(66,34,12,.9)' : 'rgba(255,255,255,.85)';
    else { x.fillStyle = wood ? 'rgba(18,9,3,.6)' : 'rgba(255,255,255,.5)'; x.fillRect(px - 2, py - 1, CELL + 4, CELL + 2); x.fillStyle = wood ? '#0E0602' : '#fff'; }
    x.fillRect(px, py + 0.6, CELL, CELL - 1.2);
  };

  /* 執行：jobs 依序跑 [{ layer, mode, cls, speed(mm/s), off }]；speed 決定動畫速度 */
  Board.prototype.run = function(jobs, onProgress, onDone){
    var self = this; this.running = true;
    var plan = [];
    jobs.forEach(function(j){
      var ss = self.pending(j.layer);
      var vec = ss.filter(function(s){ return s.kind === 'vec'; }), ras = ss.filter(function(s){ return s.kind === 'ras'; });
      if(vec.length) plan.push({ job:j, type:'vec', strokes:vec });
      if(ras.length) plan.push({ job:j, type:'ras', strokes:ras });
    });
    var total = plan.length, k = -1, st = null, lastT = 0;
    function next(){
      k++;
      if(k >= plan.length){ self.running = false; self.head = null; if(onDone) onDone(); return; }
      var p = plan[k];
      if(p.type === 'vec'){
        st = { p:p, si:0, pi:0, t:0 };
      } else {
        var cols = Math.ceil(W / CELL), rows = Math.ceil(H / CELL), pend = new Uint8Array(cols * rows), t = rows, b = -1, l = cols, r = -1, rad = CELL * 1.3;
        p.strokes.forEach(function(s){
          for(var i = 0; i < s.pts.length; i++){
            var a = s.pts[i], c0 = s.pts[Math.min(i + 1, s.pts.length - 1)], d = Math.hypot(c0.x - a.x, c0.y - a.y), n = Math.max(1, Math.ceil(d / 2));
            for(var q = 0; q <= n; q++){ var x = a.x + (c0.x - a.x) * q / n, y = a.y + (c0.y - a.y) * q / n;
              for(var cc = Math.floor((x - rad) / CELL); cc <= Math.floor((x + rad) / CELL); cc++) for(var rr = Math.floor((y - rad) / CELL); rr <= Math.floor((y + rad) / CELL); rr++){
                if(cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue; pend[rr * cols + cc] = 1; if(rr < t) t = rr; if(rr > b) b = rr; if(cc < l) l = cc; if(cc > r) r = cc; } }
          }
        });
        st = { p:p, cols:cols, pend:pend, row:t, bot:b, left:l * CELL, right:(r + 1) * CELL, x:l * CELL };
      }
    }
    function frame(ts){
      if(!self.running) return;
      var dt = Math.min(0.05, (ts - lastT) / 1000 || 0); lastT = ts;
      var p = st.p, j = p.job;
      if(p.type === 'vec'){
        var v = 160 + j.speed * (j.mode === 'cut' ? 26 : 2.2), move = v * dt;   // 畫面上的速度：反映設定的快慢
        while(move > 0 && st){
          var s = p.strokes[st.si], a = s.pts[st.pi], b = s.pts[st.pi + 1];
          if(!b){ s.done = true; st.si++; st.pi = 0; if(st.si >= p.strokes.length){ self.redrawSketch(); next(); st = st && k < plan.length ? st : st; break; } continue; }
          var d = Math.hypot(b.x - a.x, b.y - a.y) || 0.001, rem = d * (1 - st.t), stp = Math.min(move, rem);
          var t0 = st.t; st.t += stp / d; move -= stp;
          var pa = { x:a.x + (b.x - a.x) * t0, y:a.y + (b.y - a.y) * t0 }, pb = { x:a.x + (b.x - a.x) * st.t, y:a.y + (b.y - a.y) * st.t };
          self.seg(j.mode, j.cls, pa, pb, j.off);
          self.head = { x:pb.x + (j.off ? j.off.x : 0), y:pb.y + (j.off ? j.off.y : 0) };
          if(st.t >= 0.999){ st.pi++; st.t = 0; }
        }
      } else {
        var vv = 500 + j.speed * 6, mv = vv * dt;
        while(mv > 0 && st && st.p === p){
          var stp2 = Math.min(mv, st.right - st.x), x0 = st.x; st.x += stp2; mv -= stp2;
          for(var c = Math.floor(x0 / CELL); c < Math.ceil(st.x / CELL); c++){ var kk = st.row * st.cols + c; if(st.pend[kk]){ st.pend[kk] = 0; self.cell(c, st.row, j.cls, j.off); } }
          self.head = { x:st.x + (j.off ? j.off.x : 0), y:st.row * CELL + CELL / 2 + (j.off ? j.off.y : 0), row:st.row };
          if(st.x >= st.right){ st.row++; st.x = st.left; if(st.row > st.bot){ p.strokes.forEach(function(s){ s.done = true; }); self.redrawSketch(); next(); break; } }
        }
      }
      if(onProgress && st && self.running){ var f = (k + (p.type === 'vec' ? (st.si || 0) / p.strokes.length : (st.row - 0) / Math.max(1, st.bot + 1))) / Math.max(1, total); onProgress(Math.min(0.99, f)); }
      if(self.running) requestAnimationFrame(frame);
    }
    next();
    if(!total){ this.running = false; if(onDone) onDone(); return; }
    requestAnimationFrame(frame);
  };

  Board.prototype.drawOver = function(){
    var x = this.xO; x.clearRect(0, 0, W, H);
    if(this.noHead) return;
    var run = this.running && this.head, h = run ? this.head : (this.park || { x:46, y:16 });
    this.park = run ? { x:h.x, y:h.y } : this.park;
    if(run && h.row != null){ x.fillStyle = 'rgba(255,59,47,.08)'; x.fillRect(0, h.y - 3, W, 6); }
    // 橫樑（龍門）：整條橫過工作區
    var gy = h.y;
    x.fillStyle = 'rgba(20,20,22,.88)'; x.fillRect(0, gy - 13, W, 26);
    x.fillStyle = 'rgba(210,214,220,.9)'; x.fillRect(0, gy - 13, W, 3);
    x.fillStyle = 'rgba(0,0,0,.35)'; x.fillRect(0, gy + 13, W, 4);
    // 雷射頭
    var hx = h.x;
    x.fillStyle = 'rgba(0,0,0,.3)'; x.fillRect(hx - 19, gy - 15, 42, 38);
    x.fillStyle = '#F2C230'; x.strokeStyle = '#1F1D1A'; x.lineWidth = 2.5;
    x.beginPath(); x.rect(hx - 21, gy - 19, 42, 36); x.fill(); x.stroke();
    x.fillStyle = '#C99A10'; x.fillRect(hx - 21, gy + 9, 42, 8);
    x.fillStyle = '#2A2A2A'; x.beginPath(); x.arc(hx, gy, 7, 0, 7); x.fill();
    if(run){
      var g = x.createRadialGradient(hx, gy, 0, hx, gy, 20); g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(.3, 'rgba(255,59,47,.95)'); g.addColorStop(1, 'rgba(255,59,47,0)');
      x.fillStyle = g; x.beginPath(); x.arc(hx, gy, 20, 0, 7); x.fill();
    }
  };

  function inPoly(p, poly){ var c = false; for(var i = 0, j = poly.length - 1; i < poly.length; j = i++){ var a = poly[i], b = poly[j]; if(((a.y > p.y) !== (b.y > p.y)) && (p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x)) c = !c; } return c; }
  Board.inPoly = inPoly;

  /* 拿起切下的部分：封閉的切割線，切得透的才拿得起來 */
  Board.prototype.lift = function(strokes, cls, off){
    var x = this.xB, self = this, n = 0;
    if(cls === 'low') return 0;
    strokes.forEach(function(s){
      if(!self.isClosed(s)) return;
      n++;
      x.save(); x.beginPath(); s.pts.forEach(function(p, i){ x[i ? 'lineTo' : 'moveTo'](p.x + (off ? off.x : 0), p.y + (off ? off.y : 0)); }); x.closePath();
      x.globalCompositeOperation = 'destination-out'; x.fill(); x.globalCompositeOperation = 'source-over';
      x.clip(); x.fillStyle = self.honey; x.fillRect(0, 0, W, H); x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(0, 0, W, H);
      x.restore();
      x.save(); x.strokeStyle = cls === 'high' ? (self.material.indexOf('wood') === 0 ? '#0D0703' : 'rgba(255,255,255,.85)') : 'rgba(30,20,10,.85)'; x.lineWidth = cls === 'high' ? 5 : 2;
      x.beginPath(); s.pts.forEach(function(p, i){ x[i ? 'lineTo' : 'moveTo'](p.x + (off ? off.x : 0), p.y + (off ? off.y : 0)); }); x.closePath(); x.stroke(); x.restore();
    });
    return n;
  };

  window.Kerf = { Board:Board, classify:classify, label:label, OK:OK, ALPHA:ALPHA, powerAt:powerAt, W:W, H:H, PX_PER_MM:PX_PER_MM };
})();
