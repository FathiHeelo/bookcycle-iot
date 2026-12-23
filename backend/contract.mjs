export const LOCKER_ID = 'L01';
export const TOPIC_BASE = 'bookcycle/demo-484236865525378049/locker/L01/';
export const MOCK_USERS = new Set(['student-01', 'student-02', 'student-03']);
export const DEVICE_KINDS = new Set(['telemetry', 'heartbeat', 'event', 'ack', 'sync', 'status']);

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireField(condition, message, status = 400) {
  if (!condition) throw new ApiError(status, message);
}

export function validateDeviceMessage(kind, payload) {
  requireField(DEVICE_KINDS.has(kind), 'INVALID_KIND');
  if (kind === 'status') {
    requireField(payload === 'OFFLINE', 'INVALID_STATUS');
    return;
  }
  requireField(payload && typeof payload === 'object' && !Array.isArray(payload), 'INVALID_JSON');
  requireField(payload.locker_id === LOCKER_ID, 'WRONG_LOCKER');
  for (const key of ['boot_id', 'session_id', 'seq']) {
    requireField(Number.isSafeInteger(payload[key]) && payload[key] > 0 &&
      payload[key] <= 0xffffffff, 'INVALID_' + key.toUpperCase());
  }
  if (kind === 'ack') {
    requireField(typeof payload.command_id === 'string' && typeof payload.result === 'string', 'INVALID_ACK');
    return;
  }
  requireField(['OPEN', 'CLOSED'].includes(payload.door), 'INVALID_DOOR');
  requireField(['EMPTY', 'PRESENT', 'UNKNOWN'].includes(payload.presence), 'INVALID_PRESENCE');
  requireField(typeof payload.valid === 'boolean' && typeof payload.alert === 'boolean', 'INVALID_FLAGS');
  requireField(payload.valid === (payload.presence !== 'UNKNOWN'), 'INCONSISTENT_SENSOR');
  requireField(payload.valid ?
    Number.isFinite(payload.distance_cm) && payload.distance_cm >= 2 && payload.distance_cm <= 400 :
    payload.distance_cm === null, 'INVALID_DISTANCE');
  requireField(['IDLE', 'DEPOSITING', 'COLLECTING'].includes(payload.operation), 'INVALID_OPERATION');
  requireField(['RECOVERY', 'SYNCING', 'HEALTHY'].includes(payload.health), 'INVALID_HEALTH');
  requireField(['LOCKED', 'UNLOCKED'].includes(payload.lock_commanded), 'INVALID_LOCK_TARGET');
  requireField(typeof payload.operation_id === 'string', 'INVALID_OPERATION_ID');
  if (kind === 'heartbeat') requireField(Number.isSafeInteger(payload.lease_id) && payload.lease_id > 0 &&
      payload.lease_id <= 0xffffffff, 'INVALID_LEASE');
  else requireField(typeof payload.event === 'string', 'INVALID_EVENT');
}

export function mockUser(userId) {
  requireField(MOCK_USERS.has(userId), 'SELECT_MOCK_USER');
  return userId;
}
