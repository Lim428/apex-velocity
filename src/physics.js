import { findNearestTrackPoint } from './tracks.js';

export const CAR_PRESETS = [
  { name: 'YOU', color: '#ff3b5c', stripe: '#ffffff', isPlayer: true, skill: 1.0 },
  { name: 'VORTEX', color: '#00e5ff', stripe: '#0b1320', isPlayer: false, skill: 0.96 },
  { name: 'SOLARIS', color: '#ffc857', stripe: '#1a1a1a', isPlayer: false, skill: 0.91 },
  { name: 'PHANTOM', color: '#a855f7', stripe: '#f8fafc', isPlayer: false, skill: 0.87 },
];

export class Car {
  constructor(preset, index, track) {
    this.name = preset.name;
    this.color = preset.color;
    this.stripe = preset.stripe;
    this.isPlayer = Boolean(preset.isPlayer);
    this.isRemote = Boolean(preset.isRemote);
    this.remoteId = preset.remoteId || null;
    this.skill = preset.skill ?? 1.0;
    this.id = index;

    // Grid formation behind start line
    const sampleCount = track.samples.length;
    const row = Math.floor(index / 2);
    const col = index % 2 === 0 ? -1 : 1;
    const startIdx = (sampleCount - 10 - row * 12 + sampleCount) % sampleCount;
    const s = track.samples[startIdx];

    this.x = s.x + s.nx * col * 36;
    this.y = s.y + s.ny * col * 36;
    this.angle = Math.atan2(s.ty, s.tx);
    this.vx = 0;
    this.vy = 0;
    this.speed = 0;
    this.steerVisual = 0;

    this.nitro = 100;
    this.isBoosting = false;
    this.isDrifting = false;
    this.offTrack = false;

    // Network interpolation target for remote cars / AI on guests
    this.netTarget = null;

    // Race progress
    this.lap = 1;
    this.highestSector = 0;
    this.lastSector = 3; // Grid starts slightly behind finish line
    this.progress = s.progress;
    this.raceScore = this.progress - 1; // Behind line until crossing start
    this.finished = false;
    this.finishTime = 0;

    // AI lane offset so rivals spread cleanly
    this.aiLaneOffset = (index - 1.5) * 26;
    this.aiReactionTimer = 0;
  }
}

export function createCars(track, customPresets = null) {
  const presets = customPresets || CAR_PRESETS;
  return presets.map((preset, i) => new Car(preset, i, track));
}

export function interpolateRemoteCar(car, dt, particles, skidmarks) {
  if (!car.netTarget) return;
  const t = car.netTarget;
  const lerp = 1 - Math.exp(-16 * dt);
  car.x += (t.x - car.x) * lerp;
  car.y += (t.y - car.y) * lerp;

  const angleDiff = normalizeAngle(t.angle - car.angle);
  car.angle += angleDiff * lerp;

  car.vx = t.vx;
  car.vy = t.vy;
  car.speed = t.speed;
  car.steerVisual += (t.steerVisual - car.steerVisual) * lerp;
  car.isDrifting = t.isDrifting;
  car.isBoosting = t.isBoosting;
  car.lap = t.lap;
  car.raceScore = t.raceScore;
  car.finished = t.finished;
  car.finishTime = t.finishTime;

  const fwdX = Math.cos(car.angle);
  const fwdY = Math.sin(car.angle);
  const rightX = -fwdY;
  const rightY = fwdX;
  const rearX = car.x - fwdX * 18;
  const rearY = car.y - fwdY * 18;

  if (car.isBoosting) {
    particles.push({
      x: rearX + (Math.random() - 0.5) * 6,
      y: rearY + (Math.random() - 0.5) * 6,
      vx: -fwdX * 130,
      vy: -fwdY * 130,
      life: 0.2,
      maxLife: 0.2,
      size: 6,
      color: Math.random() > 0.4 ? '#00e5ff' : '#ffffff',
    });
  }
  if (car.isDrifting && Math.random() > 0.35) {
    skidmarks.push(
      { x: rearX + rightX * 9, y: rearY + rightY * 9, angle: car.angle, alpha: 0.3 },
      { x: rearX - rightX * 9, y: rearY - rightY * 9, angle: car.angle, alpha: 0.3 }
    );
    if (skidmarks.length > 900) skidmarks.splice(0, 2);
  }
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function computeAIInputs(car, allCars, track, dt) {
  const nearest = findNearestTrackPoint(track, car.x, car.y);
  const sampleCount = track.samples.length;

  // Look ahead further when moving faster
  const speedNorm = Math.min(1, Math.hypot(car.vx, car.vy) / 600);
  const lookAheadSteps = Math.round(14 + speedNorm * 18);
  const targetSample = track.samples[(nearest.index + lookAheadSteps) % sampleCount];
  const farSample = track.samples[(nearest.index + lookAheadSteps + 14) % sampleCount];

  // Dynamic overtake offset if another car is close ahead
  car.aiReactionTimer -= dt;
  if (car.aiReactionTimer <= 0) {
    car.aiReactionTimer = 0.25 + Math.random() * 0.25;
    for (const other of allCars) {
      if (other === car) continue;
      const dx = other.x - car.x;
      const dy = other.y - car.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 140) {
        const fwdDot = dx * Math.cos(car.angle) + dy * Math.sin(car.angle);
        if (fwdDot > 20) {
          const sideDot = -dx * Math.sin(car.angle) + dy * Math.cos(car.angle);
          car.aiLaneOffset = sideDot > 0 ? -42 : 42;
        }
      }
    }
  }

  const tx = targetSample.x + targetSample.nx * car.aiLaneOffset;
  const ty = targetSample.y + targetSample.ny * car.aiLaneOffset;

  const desiredAngle = Math.atan2(ty - car.y, tx - car.x);
  const angleDiff = normalizeAngle(desiredAngle - car.angle);

  const steer = Math.max(-1, Math.min(1, angleDiff * 2.4));
  const cornerSharpness = Math.max(targetSample.curvature, farSample.curvature);

  let throttle = 1;
  let brake = 0;
  let drift = false;

  if (cornerSharpness > 0.045 && speedNorm > 0.65) {
    throttle = 0.35;
    brake = 0.25;
  } else if (Math.abs(angleDiff) > 0.65 && speedNorm > 0.6) {
    drift = true;
  }

  const boost = cornerSharpness < 0.015 && Math.abs(angleDiff) < 0.14 && car.nitro > 45;

  return {
    up: throttle > 0.1,
    down: brake > 0.2,
    left: steer < -0.08,
    right: steer > 0.08,
    steerAmount: steer,
    drift,
    boost,
  };
}

export function stepCarPhysics(car, rawInput, allCars, track, dt, particles, skidmarks, sound, raceElapsed) {
  const input = car.isPlayer
    ? rawInput
    : computeAIInputs(car, allCars, track, dt);

  const nearest = findNearestTrackPoint(track, car.x, car.y);
  const absLateral = Math.abs(nearest.lateral);

  // Surface state
  car.offTrack = absLateral > track.halfWidth + track.kerbWidth;

  // Steering input
  let steerInput = 0;
  if (car.isPlayer) {
    if (input.left) steerInput -= 1;
    if (input.right) steerInput += 1;
  } else {
    steerInput = input.steerAmount;
  }
  car.steerVisual += (steerInput - car.steerVisual) * Math.min(1, dt * 14);

  const forwardX = Math.cos(car.angle);
  const forwardY = Math.sin(car.angle);
  const rightX = -forwardY;
  const rightY = forwardX;

  let forwardSpeed = car.vx * forwardX + car.vy * forwardY;
  let lateralSpeed = car.vx * rightX + car.vy * rightY;

  // Acceleration & top speed parameters
  const skillScale = car.isPlayer ? 1.0 : car.skill;
  const maxForwardSpeed = (car.offTrack ? 410 : 740) * skillScale;
  const accelRate = (car.offTrack ? 380 : 590) * skillScale;
  const reverseMax = -220;

  car.isBoosting = Boolean(input.boost && input.up && car.nitro > 2 && !car.offTrack);
  if (car.isBoosting) {
    car.nitro = Math.max(0, car.nitro - 28 * dt);
  } else {
    car.nitro = Math.min(100, car.nitro + 6 * dt);
  }

  if (input.up) {
    const boostMult = car.isBoosting ? 1.48 : 1.0;
    const cap = maxForwardSpeed * (car.isBoosting ? 1.24 : 1.0);
    if (forwardSpeed < cap) {
      forwardSpeed += accelRate * boostMult * dt;
    }
  } else if (input.down) {
    if (forwardSpeed > 25) {
      forwardSpeed -= 780 * dt; // Strong brakes
    } else {
      forwardSpeed = Math.max(reverseMax, forwardSpeed - 340 * dt);
    }
  } else {
    // Natural engine drag
    forwardSpeed *= Math.pow(car.offTrack ? 0.28 : 0.62, dt);
  }

  // Off-track speed cap & drag
  if (car.offTrack && forwardSpeed > maxForwardSpeed) {
    forwardSpeed -= 480 * dt;
  }

  // Steering & Drift
  const speedFactor = Math.min(1, Math.abs(forwardSpeed) / 140);
  const reverseSign = forwardSpeed >= -10 ? 1 : -1;
  car.isDrifting = Boolean(input.drift && Math.abs(forwardSpeed) > 190);

  const turnRate = car.isDrifting ? 3.55 : 2.65;
  car.angle += steerInput * turnRate * speedFactor * reverseSign * dt;

  // Lateral grip: drifting slides more and charges nitro
  const grip = car.isDrifting ? 2.4 : car.offTrack ? 4.5 : 8.5;
  lateralSpeed *= Math.exp(-grip * dt);

  if (car.isDrifting && Math.abs(lateralSpeed) > 35) {
    car.nitro = Math.min(100, car.nitro + 14 * dt);
  }

  // Reconstruct world velocity
  const newFwdX = Math.cos(car.angle);
  const newFwdY = Math.sin(car.angle);
  const newRightX = -newFwdY;
  const newRightY = newFwdX;

  car.vx = newFwdX * forwardSpeed + newRightX * lateralSpeed;
  car.vy = newFwdY * forwardSpeed + newRightY * lateralSpeed;

  car.x += car.vx * dt;
  car.y += car.vy * dt;
  car.speed = Math.hypot(car.vx, car.vy);

  // Outer barrier collision check (keep every car safely inside track corridor)
  const after = findNearestTrackPoint(track, car.x, car.y);
  if (Math.abs(after.lateral) > track.barrierOffset) {
    const sign = Math.sign(after.lateral);
    car.x = after.sample.x + after.sample.nx * sign * track.barrierOffset;
    car.y = after.sample.y + after.sample.ny * sign * track.barrierOffset;

    // Reflect outward velocity component
    const vn = car.vx * after.sample.nx + car.vy * after.sample.ny;
    if (vn * sign > 0) {
      car.vx -= 1.35 * vn * after.sample.nx;
      car.vy -= 1.35 * vn * after.sample.ny;
      car.vx *= 0.78;
      car.vy *= 0.78;
      if (car.isPlayer && Math.abs(vn) > 60) {
        sound.playBump();
      }
      for (let p = 0; p < 5; p++) {
        particles.push({
          x: car.x,
          y: car.y,
          vx: (Math.random() - 0.5) * 180,
          vy: (Math.random() - 0.5) * 180,
          life: 0.3,
          maxLife: 0.3,
          size: 3,
          color: '#ffd166',
        });
      }
    }
  }

  // Particles & tire skid marks
  const rearX = car.x - newFwdX * 18;
  const rearY = car.y - newFwdY * 18;

  if (car.isBoosting) {
    for (let k = 0; k < 2; k++) {
      particles.push({
        x: rearX + (Math.random() - 0.5) * 8,
        y: rearY + (Math.random() - 0.5) * 8,
        vx: -newFwdX * 140 + (Math.random() - 0.5) * 45,
        vy: -newFwdY * 140 + (Math.random() - 0.5) * 45,
        life: 0.24,
        maxLife: 0.24,
        size: 6 + Math.random() * 4,
        color: Math.random() > 0.4 ? '#00e5ff' : '#ffffff',
      });
    }
  }

  if (car.isDrifting || (car.offTrack && car.speed > 140)) {
    const tireColor = car.offTrack ? 'rgba(180, 145, 95, 0.55)' : 'rgba(215, 225, 240, 0.45)';
    particles.push({
      x: rearX + newRightX * (Math.random() > 0.5 ? 9 : -9),
      y: rearY + newRightY * (Math.random() > 0.5 ? 9 : -9),
      vx: (Math.random() - 0.5) * 35,
      vy: (Math.random() - 0.5) * 35,
      life: 0.45,
      maxLife: 0.45,
      size: 5 + Math.random() * 5,
      color: tireColor,
    });

    if (!car.offTrack) {
      skidmarks.push(
        { x: rearX + newRightX * 9, y: rearY + newRightY * 9, angle: car.angle, alpha: 0.35 },
        { x: rearX - newRightX * 9, y: rearY - newRightY * 9, angle: car.angle, alpha: 0.35 }
      );
      if (skidmarks.length > 900) {
        skidmarks.splice(0, 2);
      }
    }
  }

  // Checkpoint / Lap progression
  const p = after.sample.progress;
  const sector = Math.min(3, Math.floor(p * 4));
  car.progress = p;

  if (sector === car.highestSector + 1) {
    car.highestSector = sector;
  } else if (car.lastSector === 3 && sector === 0) {
    if (car.highestSector >= 2) {
      car.lap += 1;
      car.highestSector = 0;
      if (car.lap > track.laps && !car.finished) {
        car.finished = true;
        car.finishTime = raceElapsed;
      }
      return { crossedLine: true, newLap: car.lap };
    }
  }
  car.lastSector = sector;

  // Score used for live leaderboard sorting
  const adjustedProgress = car.lap === 1 && car.highestSector === 0 && p > 0.75 ? p - 1 : p;
  car.raceScore = car.finished ? 1000 - car.finishTime * 0.01 : car.lap + adjustedProgress;
  return { crossedLine: false };
}

export function resolveCarCollisions(cars, sound) {
  const minDist = 30;
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i];
      const b = cars[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.001 && dist < minDist) {
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = (minDist - dist) * 0.5;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;

        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const relVel = rvx * nx + rvy * ny;
        if (relVel < 0) {
          const impulse = -0.85 * relVel;
          a.vx -= impulse * nx;
          a.vy -= impulse * ny;
          b.vx += impulse * nx;
          b.vy += impulse * ny;
          if ((a.isPlayer || b.isPlayer) && Math.abs(relVel) > 55) {
            sound.playBump();
          }
        }
      }
    }
  }
}
