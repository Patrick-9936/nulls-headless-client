// Minimal automated battle controller: follows a waypoint (or nearest enemy),
// aims at the nearest live enemy and issues movement/attack/super plus optional
// gadget/emote/hypercharge inputs through BattleSession helpers.

class BattleController {
  constructor(session, options = {}) {
    this.session = session;
    this.options = {
      waypoint: null,
      attack: true,
      attackIntervalMs: 250,
      controlIntervalMs: 100,
      moveRefreshMs: 400,
      autoSuper: true,
      superIntervalMs: 600,
      gadget: false,
      emote: null,
      hypercharge: false,
      spray: null,
      attackRange: 0,
      blind: false,
      forceSuper: false,
      ...options,
    };
    this.stats = {
      worlds: 0,
      moves: 0,
      attacks: 0,
      supers: 0,
      gadgets: 0,
      emotes: 0,
      hypercharges: 0,
      sprays: 0,
      blindMoves: 0,
    };
    this.lastWorld = null;
    this.lastControlAt = 0;
    this.lastMoveAt = 0;
    this.lastMoveSig = '';
    this.lastAttackAt = 0;
    this.lastSuperAt = 0;
    this.lastGadgetAt = 0;
    this.lastEmoteAt = 0;
    this.lastHyperAt = 0;
    this.lastSprayAt = 0;
    this.blindTimer = null;
    this.blindInterval = null;
    this.gotOwn = false;
    this.stopped = false;
    this.startAt = Date.now();
    this._onWorld = (world) => this.onWorld(world);
    this._onVision = () => {};
    this._onEnd = () => this.stop();
  }
  start() {
    this.stopped = false;
    this.session.on('world', this._onWorld);
    this.session.on('vision', this._onVision);
    this.session.on?.('end', this._onEnd);
    // BattleSession.fail() emits 'warning' + 'close' without 'end': a blind timer
    // must stop when the session dies, otherwise it keeps calling move() on a closed
    // socket every 450 ms and pins the event loop after the battle is gone.
    this.session.on?.('close', this._onEnd);
    if (this.options.blind)
      this.blindTimer = setTimeout(() => {
        if (!this.gotOwn) this.startBlind();
      }, 1200);
    return this;
  }
  stop() {
    this.stopped = true;
    this.session.off?.('world', this._onWorld);
    this.session.off?.('vision', this._onVision);
    this.session.off?.('end', this._onEnd);
    this.session.off?.('close', this._onEnd);
    clearTimeout(this.blindTimer);
    clearInterval(this.blindInterval);
    this.blindTimer = null;
    this.blindInterval = null;
  }
  startBlind() {
    if (this.blindInterval || this.gotOwn || !this.options.blind || this.stopped || this.session.closed) return;
    // No decodable world (e.g. spectator-like stream or unknown schema): keep the
    // session alive with a deterministic sweep of movement inputs for the server
    // acceptance test. Coordinates are in map units around the centre of a 17x33 map.
    const now = () => Date.now();
    let phase = 0;
    const tick = () => {
      if (this.gotOwn || this.stopped || this.session.closed) {
        clearInterval(this.blindInterval);
        this.blindInterval = null;
        return;
      }
      phase = (phase + 1) % 8;
      const cx = 2400 + Math.round(Math.cos((phase * Math.PI) / 4) * 700);
      const cy = 4500 + Math.round(Math.sin((phase * Math.PI) / 4) * 700);
      this.session.move(cx, cy);
      this.stats.blindMoves++;
      if (this.options.attack) {
        const vx = Math.round(Math.cos((phase * Math.PI) / 4) * 1000);
        const vy = Math.round(Math.sin((phase * Math.PI) / 4) * 1000);
        this.session.attack(vx, vy);
        this.stats.attacks++;
        if (this.options.autoSuper && (this.options.forceSuper || phase % 4 === 0)) {
          this.session.super(vx, vy);
          this.stats.supers++;
        }
      }
      if (this.options.emote !== null && phase === 1) {
        this.session.emote(Number(this.options.emote) || 0);
        this.stats.emotes++;
      }
      if (this.options.gadget && phase === 2) {
        this.session.gadget(0, 0);
        this.stats.gadgets++;
      }
      if (this.options.hypercharge && phase === 3) {
        this.session.hypercharge();
        this.stats.hypercharges++;
      }
      if (this.options.spray !== null && phase === 4) {
        this.session.spray(Number(this.options.spray) || 0, 0);
        this.stats.sprays++;
      }
    };
    this.blindInterval = setInterval(tick, 450);
    tick();
    void now;
  }
  enemiesFrom(world) {
    const own = world.own;
    const all = (world.entities || []).filter(
      (e) =>
        e &&
        e.kind === 'character' &&
        e.alive !== false &&
        Number.isFinite(e.x) &&
        Number.isFinite(e.y),
    );
    if (!own) return all;
    return all.filter((e) => {
      // Guard undefined === undefined: synthetic worlds without ownerIndex must not
      // treat every character as owned by self (previously enemiesFrom returned []).
      const sameOwner = own.ownerIndex !== undefined && e.ownerIndex === own.ownerIndex;
      if (e === own || (own.id !== undefined && e.id === own.id) || sameOwner) return false;
      if (Number.isInteger(e.team) && Number.isInteger(own.team)) return e.team !== own.team;
      if (own.ownerIndex === undefined || e.ownerIndex === undefined) return true;
      return e.ownerIndex !== own.ownerIndex;
    });
  }
  nearest(world, candidates) {
    const own = world.own;
    if (!own || !Number.isFinite(own.x) || !Number.isFinite(own.y) || !candidates.length) return null;
    let best = null,
      bestD = Infinity;
    for (const c of candidates) {
      const dx = c.x - own.x,
        dy = c.y - own.y;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best ? { entity: best, distance: Math.sqrt(bestD) } : null;
  }
  onWorld(world) {
    this.stats.worlds++;
    this.lastWorld = world;
    const own = world.own;
    if (!own || !Number.isFinite(own.x) || !Number.isFinite(own.y)) {
      if (this.options.blind) this.startBlind();
      return;
    }
    this.gotOwn = true;
    clearTimeout(this.blindTimer);
    clearInterval(this.blindInterval);
    this.blindTimer = null;
    this.blindInterval = null;
    const now = Date.now();
    if (now - this.lastControlAt < this.options.controlIntervalMs) return;
    this.lastControlAt = now;
    const target = this.nearest(world, this.enemiesFrom(world));

    // Movement: waypoint if given, otherwise the nearest enemy (or map centre).
    if (own.alive !== false) {
      const dest = this.options.waypoint || (target ? { x: target.entity.x, y: target.entity.y } : { x: 2400, y: 4500 });
      const sig = `${Math.round(dest.x / 40)}:${Math.round(dest.y / 40)}`;
      if (sig !== this.lastMoveSig || now - this.lastMoveAt >= this.options.moveRefreshMs) {
        const idx = this.session.move(dest.x, dest.y);
        if (idx !== null) {
          this.stats.moves++;
          this.lastMoveSig = sig;
          this.lastMoveAt = now;
        }
      }
    }

    // Aim at nearest enemy and attack.
    if (target && this.options.attack && own.alive !== false && now - this.lastAttackAt >= this.options.attackIntervalMs) {
      const dx = target.entity.x - own.x,
        dy = target.entity.y - own.y;
      const d = Math.hypot(dx, dy) || 1;
      const vx = Math.round((dx / d) * 1000),
        vy = Math.round((dy / d) * 1000);
      if (this.session.attack(vx, vy) !== null) {
        this.stats.attacks++;
        this.lastAttackAt = now;
      }
      const p =
        (world.players || []).find((player) => player && player.own) ||
        (world.players || [])[own.playerIndex] ||
        (world.players || [])[0];
      const maxCharge = Number.isInteger(p?.maxSuperCharge) && p.maxSuperCharge > 0 ? p.maxSuperCharge : 4000;
      const superReady =
        !!this.options.forceSuper ||
        !!(p && (p.superReady || (Number.isFinite(p.superCharge) && p.superCharge >= maxCharge))) ||
        (Number.isFinite(own.superCharge) && own.superCharge >= maxCharge);
      if (this.options.autoSuper && superReady && now - this.lastSuperAt >= this.options.superIntervalMs) {
        if (this.session.super(vx, vy) !== null) {
          this.stats.supers++;
          this.lastSuperAt = now;
        }
      }
    }

    if (this.options.gadget && now - this.lastGadgetAt >= 1500) {
      if (this.session.gadget(0, 0) !== null) {
        this.stats.gadgets++;
        this.lastGadgetAt = now;
      }
    }
    if (this.options.emote !== null && now - this.lastEmoteAt >= 4000) {
      if (this.session.emote(Number(this.options.emote) || 0) !== null) {
        this.stats.emotes++;
        this.lastEmoteAt = now;
      }
    }
    if (this.options.hypercharge && now - this.lastHyperAt >= 4000) {
      if (this.session.hypercharge() !== null) {
        this.stats.hypercharges++;
        this.lastHyperAt = now;
      }
    }
    if (this.options.spray !== null && now - this.lastSprayAt >= 5000) {
      if (this.session.spray(Number(this.options.spray) || 0, 0) !== null) {
        this.stats.sprays++;
        this.lastSprayAt = now;
      }
    }
  }
}
module.exports = BattleController;
