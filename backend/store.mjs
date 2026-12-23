import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { ApiError, LOCKER_ID, TOPIC_BASE, mockUser, requireField, validateDeviceMessage } from './contract.mjs';

const ACTIVE = "('QUEUED','DISPATCHED','ACTIVE')";
const FAILED_EVENTS = new Set(['OPEN_TIMEOUT', 'SENSOR_FAULT', 'INVENTORY_MISMATCH', 'RECOVERY_REQUIRED']);

export class LockerService {
  constructor({ path = ':memory:', now = Date.now, heartbeatTimeout = 15000, gatewayTimeout = 5000,
    ackTimeout = 10000, leaseWindow = 12000, operationTimeout = 180000 } = {}) {
    this.db = new DatabaseSync(path);
    this.now = now;
    Object.assign(this, { heartbeatTimeout, gatewayTimeout, ackTimeout, leaseWindow, operationTimeout });
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS state (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS listings (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL,
        owner TEXT NOT NULL, status TEXT NOT NULL, collector TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_published ON listings(status) WHERE status='PUBLISHED';
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, action TEXT NOT NULL, listing_id TEXT NOT NULL,
        user_id TEXT NOT NULL, status TEXT NOT NULL, command_id TEXT, boot INTEGER, session INTEGER,
        started INTEGER DEFAULT 0, opened INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, reason TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_operation ON operations((1)) WHERE status IN ${ACTIVE};
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY, action TEXT NOT NULL, op_id TEXT, token INTEGER NOT NULL,
        boot INTEGER NOT NULL, session INTEGER NOT NULL, payload TEXT NOT NULL,
        status TEXT NOT NULL, created INTEGER NOT NULL, dispatched INTEGER
      );
      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, event TEXT NOT NULL,
        operation_id TEXT, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inbox (
        boot INTEGER, session INTEGER, seq INTEGER, PRIMARY KEY(boot, session, seq)
      );
    `);
    this.run('INSERT OR IGNORE INTO state VALUES (?,?)', LOCKER_ID, JSON.stringify({
      boot: 0, session: 0, seq: 0, snapshot: null, receivedAt: null, heartbeatAt: null,
      gatewayAt: null, mqttConnected: false, synced: false, review: false,
      reviewApproved: false, grantedLease: 0, grantedAt: 0, usedLease: 0,
      lastChallenge: 0, offlineReason: 'BOOT_SYNC_REQUIRED'
    }));
    // After restarting the backend, require a fresh transport and device sync.
    this.tx(s => {
      if (this.active()) this.fail(s, 'BACKEND_RESTART', true);
      s.synced = false;
      s.gatewayAt = null;
      s.mqttConnected = false;
      s.heartbeatAt = null;
      s.grantedLease = 0;
      this.run("UPDATE commands SET status='CANCELLED' WHERE status IN ('QUEUED','DISPATCHED')");
    });
  }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
  get(sql, ...args) { return this.db.prepare(sql).get(...args); }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  state() { return JSON.parse(this.get('SELECT data FROM state WHERE id=?', LOCKER_ID).data); }
  active() { return this.get(`SELECT * FROM operations WHERE status IN ${ACTIVE}`); }
  published() { return this.get("SELECT * FROM listings WHERE status='PUBLISHED'"); }

  // Serialize decisions and their durable database changes in one transaction.
  tx(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const s = this.state();
      const result = work(s);
      this.run('UPDATE state SET data=? WHERE id=?', JSON.stringify(s), LOCKER_ID);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  log(event, operationId = null, data = {}) {
    this.run('INSERT INTO logs(at,event,operation_id,data) VALUES (?,?,?,?)',
      this.now(), event, operationId, JSON.stringify(data));
  }

  expectedOccupied() { return Boolean(this.published()); }
  matches(s) {
    return s.snapshot?.valid && s.snapshot.door === 'CLOSED' &&
      (s.snapshot.presence === 'PRESENT') === this.expectedOccupied();
  }
  gatewayFresh(s) {
    return s.mqttConnected && s.gatewayAt !== null && this.now() - s.gatewayAt < this.gatewayTimeout;
  }
  deviceFresh(s) {
    return s.heartbeatAt !== null && this.now() - s.heartbeatAt < this.heartbeatTimeout;
  }
  ready(s) {
    return this.gatewayFresh(s) && this.deviceFresh(s) && s.synced && !s.review &&
      !this.active() && !this.get("SELECT id FROM commands WHERE action IN ('SYNC','LEASE') AND status='DISPATCHED'") && this.matches(s) && s.snapshot.operation === 'IDLE' &&
      s.snapshot.health === 'HEALTHY' && s.snapshot.lock_commanded === 'LOCKED' &&
      s.grantedLease !== 0 && s.grantedLease !== s.usedLease &&
      this.now() - s.grantedAt < this.leaseWindow;
  }

  // Stop command issuance and preserve an uncertain operation for human review.
  fail(s, reason, forceReview = false) {
    const op = this.active();
    const previous = s.offlineReason;
    s.synced = false;
    s.grantedLease = 0;
    s.offlineReason = reason;
    if (op || forceReview) {
      s.review = true;
      s.reviewApproved = false;
    }
    if (op) {
      this.run("UPDATE operations SET status='REVIEW',reason=?,updated=? WHERE id=?", reason, this.now(), op.id);
    }
    this.run("UPDATE commands SET status='CANCELLED' WHERE status IN ('QUEUED','DISPATCHED')");
    if (previous !== reason || op) this.log(reason, op?.id, { review: s.review });
  }

  tick(s) {
    if (!this.gatewayFresh(s)) {
      if (s.synced || this.active()) this.fail(s, 'GATEWAY_OFFLINE');
    } else if (!this.deviceFresh(s)) {
      if (s.synced || this.active()) this.fail(s, 'HEARTBEAT_TIMEOUT');
    }
    const op = this.active();
    const expired = this.get("SELECT id,action FROM commands WHERE status='DISPATCHED' AND dispatched<=? AND action IN ('DEPOSIT','PICKUP')", this.now() - this.ackTimeout);
    if (expired) this.fail(s, 'ACK_TIMEOUT', true);
    if (op && this.now() - op.created >= this.operationTimeout) this.fail(s, 'OPERATION_TIMEOUT', true);
    this.run("UPDATE commands SET status='EXPIRED' WHERE status='QUEUED' AND created<=? AND action IN ('SYNC','LEASE')",
      this.now() - this.leaseWindow);
    this.run("UPDATE commands SET status='EXPIRED' WHERE status='DISPATCHED' AND dispatched<=? AND action IN ('SYNC','LEASE')",
      this.now() - this.ackTimeout);
  }

  queue(s, action, token, opId = '', extra = {}) {
    const id = randomUUID();
    const payload = { locker_id: LOCKER_ID, boot_id: s.boot, session_id: s.session,
      lease_id: token, command_id: id, operation_id: opId, action, ...extra };
    this.run("INSERT INTO commands VALUES (?,?,?,?,?,?,?,'QUEUED',?,NULL)",
      id, action, opId, token, s.boot, s.session, JSON.stringify(payload), this.now());
    return id;
  }

  // Only fresh heartbeat challenges can create a sync or renewal command.
  onHeartbeat(s, p) {
    s.heartbeatAt = this.now();
    if (p.lease_id === s.lastChallenge) return;
    s.lastChallenge = p.lease_id;
    if (!this.gatewayFresh(s) || s.review) return;
    this.run("UPDATE commands SET status='EXPIRED' WHERE status='QUEUED' AND action IN ('SYNC','LEASE')");
    if (s.synced && p.health === 'RECOVERY') {
      this.fail(s, 'DEVICE_RECOVERY', Boolean(this.active()));
      return;
    }
    if (s.synced) {
      this.queue(s, 'LEASE', p.lease_id);
    } else if (!this.active() && this.matches(s) && p.operation === 'IDLE') {
      this.queue(s, 'SYNC', p.lease_id, '', { expected_occupied: this.expectedOccupied(),
        review_approved: s.reviewApproved });
    } else if (!this.active() && p.valid && p.door === 'CLOSED' && !this.matches(s)) {
      this.fail(s, 'INVENTORY_MISMATCH', true);
    }
  }

  onAck(s, p) {
    const command = this.get('SELECT * FROM commands WHERE id=?', p.command_id);
    if (!command || command.boot !== s.boot || command.session !== s.session ||
        command.status !== 'DISPATCHED') return;
    if ((p.operation_id || '') !== (command.op_id || '')) {
      this.fail(s, 'ACK_OPERATION_MISMATCH', true);
      return;
    }
    this.run('UPDATE commands SET status=? WHERE id=?', p.result === 'ACCEPTED' ? 'ACCEPTED' : 'REJECTED', command.id);
    this.log('ACK_' + p.result, command.op_id || null, { commandId: command.id, action: command.action });
    if (p.result !== 'ACCEPTED') {
      if (command.op_id) this.fail(s, 'COMMAND_REJECTED_' + p.result, true);
      if (command.action === 'SYNC' && p.result === 'REVIEW_REQUIRED') this.fail(s, 'DEVICE_REVIEW_REQUIRED', true);
      return;
    }
    if (command.action === 'LEASE' || command.action === 'SYNC') {
      s.grantedLease = command.token;
      s.grantedAt = this.now();
    } else {
      this.run("UPDATE operations SET status='ACTIVE',updated=? WHERE id=? AND status='DISPATCHED'",
        this.now(), command.op_id);
    }
  }

  // Listing commits require a matching accepted operation, observed door sequence and final reading.
  onEvent(s, p) {
    const op = this.active();
    if (FAILED_EVENTS.has(p.event)) {
      this.fail(s, p.event, p.event !== 'RECOVERY_REQUIRED' || Boolean(op));
      return;
    }
    if (!op) {
      const previous = p.operation_id && this.get('SELECT status FROM operations WHERE id=?', p.operation_id);
      if (previous && ['COMPLETED','NO_CHANGE','REVIEW_CONFIRMED','REVIEW_NO_CHANGE'].includes(previous.status)) return;
      if (['DEPOSIT_CONFIRMED','PICKUP_CONFIRMED','DEPOSIT_STARTED','PICKUP_STARTED'].includes(p.event))
        this.fail(s, 'UNEXPECTED_OPERATION_EVENT', true);
      return;
    }
    if (p.operation_id !== op.id) {
      if (['DOOR_OPENED','DOOR_CLOSED','DEPOSIT_CONFIRMED','PICKUP_CONFIRMED','NO_CHANGE','DEPOSIT_STARTED','PICKUP_STARTED'].includes(p.event))
        this.fail(s, 'OPERATION_ID_MISMATCH', true);
      return;
    }
    const startedEvent = op.action === 'DEPOSIT' ? 'DEPOSIT_STARTED' : 'PICKUP_STARTED';
    if (p.event === startedEvent && op.status === 'ACTIVE') {
      this.run('UPDATE operations SET started=1,updated=? WHERE id=?', this.now(), op.id);
    } else if (p.event === 'DOOR_OPENED' && op.started && p.door === 'OPEN') {
      this.run('UPDATE operations SET opened=1,closed=0,updated=? WHERE id=?', this.now(), op.id);
    } else if (p.event === 'DOOR_CLOSED' && op.opened && p.door === 'CLOSED') {
      this.run('UPDATE operations SET closed=1,updated=? WHERE id=?', this.now(), op.id);
    } else if (['DEPOSIT_CONFIRMED','PICKUP_CONFIRMED','NO_CHANGE'].includes(p.event)) {
      const noChange = p.event === 'NO_CHANGE';
      const expectedEvent = op.action === 'DEPOSIT' ? 'DEPOSIT_CONFIRMED' : 'PICKUP_CONFIRMED';
      const wantedPresent = noChange ? op.action === 'PICKUP' : op.action === 'DEPOSIT';
      if (op.status !== 'ACTIVE' || !op.started || !op.opened || !op.closed || !s.synced || s.review ||
          p.door !== 'CLOSED' || !p.valid || p.operation !== 'IDLE' || p.health !== 'HEALTHY' ||
          (!noChange && p.event !== expectedEvent) || (p.presence === 'PRESENT') !== wantedPresent) {
        this.fail(s, 'UNVERIFIED_COMPLETION', true);
        return;
      }
      this.complete(op, noChange, false);
    }
  }

  complete(op, noChange, reviewed) {
    if (!noChange && op.action === 'DEPOSIT') {
      requireField(this.run("UPDATE listings SET status='PUBLISHED' WHERE id=? AND status='DRAFT'", op.listing_id).changes === 1,
        'DRAFT_STATE_CHANGED', 409);
    } else if (!noChange && op.action === 'PICKUP') {
      requireField(this.run("UPDATE listings SET status='COLLECTED',collector=? WHERE id=? AND status='PUBLISHED'",
        op.user_id, op.listing_id).changes === 1, 'LISTING_STATE_CHANGED', 409);
    }
    const status = reviewed ? (noChange ? 'REVIEW_NO_CHANGE' : 'REVIEW_CONFIRMED') : noChange ? 'NO_CHANGE' : 'COMPLETED';
    this.run('UPDATE operations SET status=?,updated=? WHERE id=?', status, this.now(), op.id);
    this.log(status, op.id, { action: op.action, listingId: op.listing_id });
  }

  observe(s) {
    const p = s.snapshot;
    return {
      locker_id: LOCKER_ID, boot_id: s.boot, session_id: s.session, seq: s.seq, received_at: s.receivedAt || this.now(),
      online: this.gatewayFresh(s) && this.deviceFresh(s), health: s.review ? 'REVIEW' :
        !this.gatewayFresh(s) || !this.deviceFresh(s) ? 'OFFLINE' : s.synced ? (p?.health || 'SYNCING') : 'SYNCING',
      available: this.ready(s), presence: p?.presence || 'UNKNOWN', door: p?.door || 'UNKNOWN',
      valid: p?.valid || false, distance_cm: p?.distance_cm ?? null, alert: p?.alert || false,
      operation: this.active()?.action || this.get("SELECT action FROM operations WHERE status='REVIEW' LIMIT 1")?.action || 'IDLE',
      lock_commanded: p?.lock_commanded || 'UNKNOWN', reason: s.offlineReason
    };
  }

  ingest(kind, p) {
    validateDeviceMessage(kind, p);
    return this.tx(s => {
      this.tick(s);
      if (kind === 'status') {
        this.log('LWT_OFFLINE_HINT');
        return { accepted: true, observation: this.observe(s) };
      }
      const sessionKey = p.boot_id + ':' + p.session_id;
      if (s.boot !== p.boot_id || s.session !== p.session_id) {
        if (this.get('SELECT id FROM sessions WHERE id=?', sessionKey)) return { accepted: false, reason: 'STALE_SESSION' };
        if (kind !== 'heartbeat' && !(kind === 'sync' && p.event === 'SYNC_REQUIRED'))
          return { accepted: false, reason: 'UNRECOGNIZED_SESSION' };
        if (s.boot) this.fail(s, 'SESSION_CHANGED');
        this.run('INSERT INTO sessions VALUES (?)', sessionKey);
        Object.assign(s, { boot:p.boot_id, session:p.session_id, seq:0, snapshot:null,
          heartbeatAt:null, synced:false, grantedLease:0, usedLease:0, lastChallenge:0 });
        this.log('NEW_DEVICE_SESSION', null, { boot:s.boot, session:s.session });
      }
      if (p.seq <= s.seq) return { accepted: false, reason: 'DUPLICATE_OR_OLD_SEQUENCE' };
      if (s.seq && p.seq !== s.seq + 1) this.fail(s, 'SEQUENCE_GAP', Boolean(this.active()));
      this.run('INSERT INTO inbox VALUES (?,?,?)', p.boot_id, p.session_id, p.seq);
      s.seq = p.seq;
      if (kind !== 'ack') {
        s.snapshot = p;
        s.receivedAt = this.now();
      }
      if (kind === 'ack') this.onAck(s, p);
      if (kind === 'heartbeat') this.onHeartbeat(s, p);
      if (kind === 'sync' && p.event === 'RECOVERY_COMPLETE') {
        const acceptedSync = this.get("SELECT id FROM commands WHERE action='SYNC' AND session=? AND boot=? AND token=? AND status='ACCEPTED'",
          s.session, s.boot, s.grantedLease);
        if (acceptedSync && !s.review && this.matches(s) && p.health === 'HEALTHY') {
          s.synced = true;
          s.reviewApproved = false;
          s.offlineReason = null;
          this.log('SYNCHRONIZED');
        }
      }
      if (kind === 'event') {
        this.log(p.event, p.operation_id || null, { seq:p.seq, presence:p.presence, door:p.door });
        this.onEvent(s,p);
      }
      if (s.synced && !this.active() && p.valid && p.door === 'CLOSED' &&
          p.operation === 'IDLE' && !this.matches(s)) this.fail(s, 'INVENTORY_MISMATCH', true);
      return { accepted:true, observation:this.observe(s) };
    });
  }

  dispatch(mqttConnected) {
    return this.tx(s => {
      s.gatewayAt = this.now();
      s.mqttConnected = mqttConnected === true;
      this.tick(s);
      if (!s.mqttConnected || !this.deviceFresh(s)) return { command:null, observation:this.observe(s) };
      const c = this.get("SELECT * FROM commands WHERE status='QUEUED' ORDER BY CASE action WHEN 'DEPOSIT' THEN 0 WHEN 'PICKUP' THEN 0 ELSE 1 END,created LIMIT 1");
      if (!c) return { command:null, observation:this.observe(s) };
      if (c.boot !== s.boot || c.session !== s.session || s.review ||
          (c.op_id && (c.token !== s.grantedLease || this.now() - s.grantedAt >= this.leaseWindow))) {
        this.run("UPDATE commands SET status='CANCELLED' WHERE id=?", c.id);
        if (c.op_id) this.fail(s, 'COMMAND_EXPIRED_BEFORE_DISPATCH', true);
        return { command:null, observation:this.observe(s) };
      }
      this.run("UPDATE commands SET status='DISPATCHED',dispatched=? WHERE id=?", this.now(), c.id);
      if (c.op_id) this.run("UPDATE operations SET status='DISPATCHED',updated=? WHERE id=?", this.now(), c.op_id);
      this.log('COMMAND_DISPATCHED', c.op_id || null, { action:c.action, commandId:c.id });
      return { command:{topic:TOPIC_BASE+'command',payload:JSON.parse(c.payload)}, observation:this.observe(s) };
    });
  }

  draft({ userId, title, category = 'Book', description = '' }) {
    mockUser(userId);
    requireField(typeof title === 'string' && title.trim().length > 0 && title.length <= 120, 'INVALID_TITLE');
    requireField(typeof category === 'string' && category.length <= 50 && typeof description === 'string' && description.length <= 1000, 'INVALID_DRAFT');
    const id = randomUUID();
    this.run("INSERT INTO listings VALUES (?,?,?,?,?,'DRAFT',NULL)", id, title.trim(), category, description, userId);
    return this.get('SELECT * FROM listings WHERE id=?', id);
  }

  request({ requestId, userId, action, listingId }) {
    mockUser(userId);
    requireField(typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 100, 'INVALID_REQUEST_ID');
    requireField(['DEPOSIT','PICKUP'].includes(action), 'INVALID_ACTION');
    requireField(typeof listingId === 'string', 'LISTING_REQUIRED');
    return this.tx(s => {
      const previous = this.get('SELECT * FROM operations WHERE request_id=?', requestId);
      if (previous) {
        requireField(previous.user_id === userId && previous.action === action && previous.listing_id === listingId, 'REQUEST_ID_CONFLICT',409);
        return previous;
      }
      // Persist any failure transition even when the access request must be denied.
      const listing = this.get('SELECT * FROM listings WHERE id=?', listingId);
      requireField(listing && (action === 'DEPOSIT' ? listing.status === 'DRAFT' && listing.owner === userId :
        listing.status === 'PUBLISHED'), 'LISTING_UNAVAILABLE',409);
      if (!this.ready(s) || (action === 'PICKUP') !== this.expectedOccupied()) return null;
      const id = randomUUID();
      this.run("INSERT INTO operations(id,request_id,action,listing_id,user_id,status,boot,session,created,updated) VALUES (?,?,?,?,?,'QUEUED',?,?,?,?)",
        id,requestId,action,listingId,userId,s.boot,s.session,this.now(),this.now());
      const command = this.queue(s,action,s.grantedLease,id);
      this.run('UPDATE operations SET command_id=? WHERE id=?',command,id);
      s.usedLease = s.grantedLease;
      this.log('OPERATION_REQUESTED',id,{action});
      return this.get('SELECT * FROM operations WHERE id=?',id);
    });
  }

  review({ userId, confirmedPresence, note }) {
    mockUser(userId);
    requireField(['EMPTY','PRESENT'].includes(confirmedPresence) && typeof note === 'string' && note.trim().length >= 5 && note.length <= 400, 'REVIEW_DETAILS_REQUIRED');
    return this.tx(s => {
      requireField(s.review && !this.active() && this.gatewayFresh(s) && this.deviceFresh(s) &&
        s.snapshot?.valid && s.snapshot.door === 'CLOSED' && s.snapshot.presence === confirmedPresence &&
        s.snapshot.operation === 'IDLE', 'REVIEW_REQUIRES_FRESH_CLOSED_SNAPSHOT',409);
      const op = this.get("SELECT * FROM operations WHERE status='REVIEW' ORDER BY updated DESC LIMIT 1");
      if (op) this.complete(op, (confirmedPresence === 'PRESENT') === (op.action === 'PICKUP'), true);
      requireField(this.matches(s), 'RECONCILE_PHYSICAL_CONTENT_FIRST',409);
      s.review = false;
      s.reviewApproved = true;
      s.synced = false;
      s.grantedLease = 0;
      this.log('MANUAL_REVIEW',op?.id,{userId,note,confirmedPresence});
      return this.observe(s);
    });
  }

  status() { return this.tx(s => { this.tick(s); return this.observe(s); }); }
  listings() {
    const locker = this.status();
    return this.all("SELECT * FROM listings WHERE status='PUBLISHED'").map(x => ({ ...x, locker_id:LOCKER_ID,
      available: locker.available }));
  }
  operation(id) { return this.get('SELECT * FROM operations WHERE id=?',id); }
  logs() { return this.all('SELECT * FROM logs ORDER BY id DESC LIMIT 200').map(x=>({...x,data:JSON.parse(x.data)})); }
  close() { this.db.close(); }
}
