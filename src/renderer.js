/**
 * Canvas 2D world, track, vehicle, particle, and minimap renderer.
 */
export class Renderer {
  constructor(canvas, minimapCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.minimapCanvas = minimapCanvas;
    this.mctx = minimapCanvas.getContext('2d');
    this.camX = 0;
    this.camY = 0;
    this.camZoom = 1;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
  }

  snapCamera(car) {
    this.camX = car.x;
    this.camY = car.y;
    this.camZoom = 0.95;
  }

  renderWorld(track, cars, particles, skidmarks, player, dt, isBraking) {
    const ctx = this.ctx;
    const w = this.canvas.width / this.dpr;
    const h = this.canvas.height / this.dpr;

    // Smooth camera follow with velocity look-ahead & dynamic zoom
    const speedRatio = Math.min(1, player.speed / 850);
    const lookAhead = 95 * speedRatio;
    const targetX = player.x + Math.cos(player.angle) * lookAhead;
    const targetY = player.y + Math.sin(player.angle) * lookAhead;
    const targetZoom = 1.0 - speedRatio * 0.18;

    const camLerp = 1 - Math.exp(-8 * dt);
    this.camX += (targetX - this.camX) * camLerp;
    this.camY += (targetY - this.camY) * camLerp;
    this.camZoom += (targetZoom - this.camZoom) * (1 - Math.exp(-4 * dt));

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Grass / terrain background
    ctx.fillStyle = track.theme.grass;
    ctx.fillRect(0, 0, w, h);

    // Camera transform
    ctx.translate(w / 2, h / 2);
    ctx.scale(this.camZoom, this.camZoom);
    ctx.translate(-this.camX, -this.camY);

    // Subtle terrain grid pattern for speed perception
    this.drawTerrainGrid(ctx, track, w, h);

    // Track layers
    this.drawTrack(ctx, track);

    // Persistent drift skidmarks
    for (const mark of skidmarks) {
      ctx.save();
      ctx.translate(mark.x, mark.y);
      ctx.rotate(mark.angle);
      ctx.fillStyle = `rgba(10, 12, 16, ${mark.alpha})`;
      ctx.fillRect(-4, -2, 8, 4);
      ctx.restore();
    }

    // Trackside scenery
    this.drawProps(ctx, track);

    // Particles under/behind cars
    for (const p of particles) {
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (1.2 - alpha * 0.3), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Draw cars (AI first, player on top)
    for (const car of cars) {
      if (!car.isPlayer) this.drawCar(ctx, car, false);
    }
    this.drawCar(ctx, player, isBraking);

    ctx.restore();

    // Speed-line vignette when boosting
    if (player.isBoosting) {
      this.drawBoostOverlay(ctx, w, h);
    }

    this.renderMinimap(track, cars);
  }

  drawTerrainGrid(ctx, track, w, h) {
    const viewW = w / this.camZoom + 200;
    const viewH = h / this.camZoom + 200;
    const step = 120;
    const startX = Math.floor((this.camX - viewW / 2) / step) * step;
    const startY = Math.floor((this.camY - viewH / 2) / step) * step;
    const endX = this.camX + viewW / 2;
    const endY = this.camY + viewH / 2;

    ctx.fillStyle = track.theme.grassAlt;
    for (let gx = startX; gx < endX; gx += step) {
      for (let gy = startY; gy < endY; gy += step) {
        if (((Math.round(gx / step) + Math.round(gy / step)) & 1) === 0) {
          ctx.fillRect(gx, gy, step, step);
        }
      }
    }
  }

  traceCenterline(ctx, samples) {
    ctx.beginPath();
    ctx.moveTo(samples[0].x, samples[0].y);
    for (let i = 1; i < samples.length; i++) {
      ctx.lineTo(samples[i].x, samples[i].y);
    }
    ctx.closePath();
  }

  drawTrack(ctx, track) {
    const samples = track.samples;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer safety barrier border
    this.traceCenterline(ctx, samples);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = track.barrierOffset * 2 + 8;
    ctx.stroke();

    // Runoff grass/gravel inside barrier
    this.traceCenterline(ctx, samples);
    ctx.strokeStyle = track.theme.grass;
    ctx.lineWidth = track.barrierOffset * 2 - 4;
    ctx.stroke();

    // Kerbs (red/white or cyan/white alternating dashed border)
    this.traceCenterline(ctx, samples);
    ctx.strokeStyle = track.theme.kerbB;
    ctx.lineWidth = track.roadWidth + track.kerbWidth * 2;
    ctx.stroke();

    ctx.save();
    ctx.lineCap = 'butt';
    this.traceCenterline(ctx, samples);
    ctx.strokeStyle = track.theme.kerbA;
    ctx.lineWidth = track.roadWidth + track.kerbWidth * 2;
    ctx.setLineDash([28, 28]);
    ctx.stroke();
    ctx.restore();

    // Main Asphalt
    this.traceCenterline(ctx, samples);
    ctx.strokeStyle = track.theme.asphalt;
    ctx.lineWidth = track.roadWidth;
    ctx.stroke();

    // Center dashed racing line
    ctx.save();
    this.traceCenterline(ctx, samples);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 3;
    ctx.setLineDash([24, 30]);
    ctx.stroke();
    ctx.restore();

    // Checkered Start / Finish line at sample[0]
    const s0 = samples[0];
    ctx.save();
    ctx.translate(s0.x, s0.y);
    ctx.rotate(Math.atan2(s0.ty, s0.tx));
    const cols = 2;
    const rows = 10;
    const cellW = 10;
    const cellH = track.roadWidth / rows;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        ctx.fillStyle = (c + r) % 2 === 0 ? '#ffffff' : '#111622';
        ctx.fillRect((c - cols / 2) * cellW, -track.halfWidth + r * cellH, cellW, cellH);
      }
    }
    ctx.restore();
  }

  drawProps(ctx, track) {
    for (const prop of track.props) {
      if (prop.type === 'tree') {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
        ctx.beginPath();
        ctx.arc(prop.x + 6, prop.y + 6, prop.radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = track.theme.propColor;
        ctx.beginPath();
        ctx.arc(prop.x, prop.y, prop.radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.beginPath();
        ctx.arc(prop.x - prop.radius * 0.25, prop.y - prop.radius * 0.25, prop.radius * 0.55, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(255, 220, 130, 0.14)';
        ctx.beginPath();
        ctx.arc(prop.x, prop.y, prop.radius * 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath();
        ctx.arc(prop.x, prop.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  drawCar(ctx, car, isBraking) {
    ctx.save();
    ctx.translate(car.x, car.y);
    ctx.rotate(car.angle);

    // Drop shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.roundRect(-21, -11, 44, 24, 6);
    ctx.fill();

    // Wheels (front wheels visually turn with steering!)
    const wheelOffsets = [
      { x: -13, y: -12, steer: 0 },
      { x: -13, y: 12, steer: 0 },
      { x: 12, y: -12, steer: car.steerVisual * 0.42 },
      { x: 12, y: 12, steer: car.steerVisual * 0.42 },
    ];
    ctx.fillStyle = '#0f131a';
    for (const w of wheelOffsets) {
      ctx.save();
      ctx.translate(w.x, w.y);
      ctx.rotate(w.steer);
      ctx.fillRect(-5, -2.6, 10, 5.2);
      ctx.restore();
    }

    // Main Chassis
    ctx.fillStyle = car.color;
    ctx.beginPath();
    ctx.roundRect(-20, -10.5, 40, 21, 5);
    ctx.fill();

    // Racing stripe
    ctx.fillStyle = car.stripe;
    ctx.fillRect(-19, -2.4, 38, 4.8);

    // Cabin / Windshield
    ctx.fillStyle = '#0e1524';
    ctx.beginPath();
    ctx.roundRect(-7, -7.5, 18, 15, 3);
    ctx.fill();

    // Rear spoiler
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(-21, -10.5, 4, 21);

    // Headlight glow
    ctx.fillStyle = 'rgba(255, 250, 220, 0.85)';
    ctx.fillRect(18, -8, 2.5, 4);
    ctx.fillRect(18, 4, 2.5, 4);

    // Brake lights
    if (isBraking || car.isDrifting) {
      ctx.fillStyle = '#ff1f44';
      ctx.fillRect(-20.5, -8.5, 2.5, 5);
      ctx.fillRect(-20.5, 3.5, 2.5, 5);
    }

    ctx.restore();

    // Subtle player / rival tag above AI cars
    if (!car.isPlayer) {
      ctx.save();
      ctx.font = '700 10px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fillText(car.name, car.x, car.y - 22);
      ctx.restore();
    }
  }

  drawBoostOverlay(ctx, w, h) {
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.7);
    grad.addColorStop(0, 'rgba(0, 229, 255, 0)');
    grad.addColorStop(1, 'rgba(0, 229, 255, 0.16)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  renderMinimap(track, cars) {
    const mctx = this.mctx;
    const mw = this.minimapCanvas.width;
    const mh = this.minimapCanvas.height;
    mctx.clearRect(0, 0, mw, mh);

    const b = track.bounds;
    const bw = b.maxX - b.minX;
    const bh = b.maxY - b.minY;
    const pad = 10;
    const scale = Math.min((mw - pad * 2) / bw, (mh - pad * 2) / bh);
    const ox = (mw - bw * scale) / 2 - b.minX * scale;
    const oy = (mh - bh * scale) / 2 - b.minY * scale;

    mctx.beginPath();
    track.samples.forEach((s, idx) => {
      const x = s.x * scale + ox;
      const y = s.y * scale + oy;
      if (idx === 0) mctx.moveTo(x, y);
      else mctx.lineTo(x, y);
    });
    mctx.closePath();
    mctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    mctx.lineWidth = 5;
    mctx.stroke();

    // Car dots
    for (const car of cars) {
      const cx = car.x * scale + ox;
      const cy = car.y * scale + oy;
      mctx.fillStyle = car.color;
      mctx.beginPath();
      mctx.arc(cx, cy, car.isPlayer ? 4.5 : 3.2, 0, Math.PI * 2);
      mctx.fill();
      if (car.isPlayer) {
        mctx.strokeStyle = '#ffffff';
        mctx.lineWidth = 1.5;
        mctx.stroke();
      }
    }
  }
}
