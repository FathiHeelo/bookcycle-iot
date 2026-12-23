#include <Arduino.h>
#include <ESP32Servo.h>
#include <ArduinoJson.h>
#include "LockerLogic.h"
#include "MqttLink.h"

constexpr int TrigPin = 19;
constexpr int EchoPin = 23;
constexpr int DoorPin = 25;
constexpr int AccessPin = 26;
constexpr int ServoPin = 18;
constexpr int GreenPin = 21;
constexpr int RedPin = 22;
constexpr int BuzzerPin = 27;

constexpr int LockedAngle = 0;
constexpr int UnlockedAngle = 90;
constexpr float OccupiedCm = 12.0f;
constexpr float EmptyCm = 18.0f;
constexpr uint32_t SampleMs = 150;
constexpr uint32_t DebounceMs = 45;

// Filters brief switch transitions.
class DebouncedInput {
 public:
  explicit DebouncedInput(int pin) : pin_(pin) {}
  void begin() {
    pinMode(pin_, INPUT_PULLUP);
    stable_ = raw_ = digitalRead(pin_) == LOW;
    rawSince_ = millis();
  }
  bool update(uint32_t now) {
    const bool next = digitalRead(pin_) == LOW;
    if (next != raw_) {
      raw_ = next;
      rawSince_ = now;
    }
    if (stable_ != raw_ && now - rawSince_ >= DebounceMs) {
      stable_ = raw_;
      return true;
    }
    return false;
  }
  bool active() const { return stable_; }
 private:
  int pin_;
  bool stable_ = false;
  bool raw_ = false;
  uint32_t rawSince_ = 0;
};

// Requires two consistent distance samples with hysteresis.
class PresenceSensor {
 public:
  void begin() {
    pinMode(TrigPin, OUTPUT);
    pinMode(EchoPin, INPUT);
    digitalWrite(TrigPin, LOW);
  }
  void update(uint32_t now) {
    if (now - lastSample_ < SampleMs) return;
    lastSample_ = now;
    digitalWrite(TrigPin, LOW);
    delayMicroseconds(2);
    digitalWrite(TrigPin, HIGH);
    delayMicroseconds(10);
    digitalWrite(TrigPin, LOW);
    const unsigned long pulse = pulseIn(EchoPin, HIGH, 26000);
    if (pulse == 0) {
      valid_ = false;
      count_ = 0;
      return;
    }
    distance_ = pulse / 58.0f;
    if (distance_ < 2.0f || distance_ > 400.0f) {
      valid_ = false;
      count_ = 0;
      return;
    }
    bool next = occupied_;
    if (distance_ <= OccupiedCm) next = true;
    else if (distance_ >= EmptyCm) next = false;
    else if (!initialized_) {
      valid_ = false;
      count_ = 0;
      return;
    }

    if (count_ == 0 || next != candidate_) {
      candidate_ = next;
      count_ = 1;
    } else if (count_ < 2) {
      ++count_;
    }
    if (count_ >= 2) {
      occupied_ = candidate_;
      initialized_ = true;
      valid_ = true;
    } else {
      valid_ = initialized_ && candidate_ == occupied_;
    }
  }
  bool valid() const { return valid_; }
  bool occupied() const { return occupied_; }
  float distance() const { return distance_; }
 private:
  uint32_t lastSample_ = 0;
  float distance_ = 0;
  bool valid_ = false;
  bool initialized_ = false;
  bool occupied_ = false;
  bool candidate_ = false;
  int count_ = 0;
};

LockerLogic locker;
MqttLink mqttLink;
PresenceSensor presence;
DebouncedInput door(DoorPin), accessButton(AccessPin);
Servo latch;
bool servoInitialized = false, lastLockCommand = true, buzzerOn = false;
bool previousAlert = false;
bool demoReviewRequested = false;
bool demoMode = false, synced = false, linkWasOnline = false;
uint32_t bootId, sessionId = 0, seq = 0, lastHeartbeat = 0, lastTelemetry = 0;
uint32_t challenge = 0, challengeAt = 0, grantedLease = 0, leaseAt = 0;
uint32_t lastAnsweredChallenge = 0, usedLease = 0;
char operationId[49] = "";
char lastCommandId[49] = "";

constexpr uint32_t HeartbeatMs = 5000;
constexpr uint32_t LeaseTimeoutMs = 15000;

Sensors currentSensors() {
  return {presence.valid(), presence.occupied(), !door.active()};
}

bool controlReady(uint32_t now) {
  return mqttLink.online() && synced && grantedLease != 0 &&
         now - leaseAt < LeaseTimeoutMs;
}

// Every outgoing JSON includes the device session and monotonic sequence.
void baseMessage(JsonDocument& message) {
  message["locker_id"] = "L01";
  message["boot_id"] = bootId;
  message["session_id"] = sessionId;
  message["seq"] = ++seq;
  message["uptime_ms"] = millis();
}

bool publish(const char* kind, JsonDocument& message) {
  char payload[768];
  if (measureJson(message) >= sizeof(payload)) return false;
  serializeJson(message, payload, sizeof(payload));
  Serial.printf("%s %s\n", kind, payload);
  return mqttLink.send(kind, payload);
}

void snapshot(JsonDocument& message, const Sensors& s, uint32_t now) {
  message["door"] = s.doorOpen ? "OPEN" : "CLOSED";
  message["presence"] = !s.valid ? "UNKNOWN" : s.occupied ? "PRESENT" : "EMPTY";
  message["valid"] = s.valid;
  if (s.valid) message["distance_cm"] = presence.distance();
  else message["distance_cm"] = nullptr;
  message["operation"] = operationName(locker.operation());
  message["health"] = locker.recovery() ? "RECOVERY" : controlReady(now) ? "HEALTHY" : "SYNCING";
  message["lock_commanded"] = locker.lockedCommand() ? "LOCKED" : "UNLOCKED";
  message["alert"] = locker.alert(s, now);
  message["operation_id"] = operationId;
}

void report(const char* kind, const char* event, const Sensors& s, uint32_t now) {
  JsonDocument message;
  baseMessage(message);
  snapshot(message, s, now);
  message["event"] = event;
  publish(kind, message);
}

void ack(const char* id, const char* op, const char* result) {
  JsonDocument message;
  baseMessage(message);
  message["command_id"] = id;
  message["operation_id"] = op;
  message["result"] = result;
  publish("ack", message);
}

// Lose permission rather than infer success from an interrupted operation.
void loseControl(const Sensors& s, uint32_t now) {
  synced = false;
  grantedLease = 0;
  Event event = locker.connectionLost();
  if (event != Event::None) report("event", eventName(event), s, now);
}

void handleCommand(const Packet& packet, const Sensors& s, uint32_t now) {
  if (!mqttLink.online() || packet.session != sessionId) return;
  JsonDocument command;
  if (deserializeJson(command, packet.json)) return;
  const char* id = command["command_id"] | "";
  const char* op = command["operation_id"] | "";
  const char* action = command["action"] | "";
  const uint32_t token = command["lease_id"] | 0U;
  if (!*id || strlen(id) > 48 || strlen(op) > 48) return;
  if (command["boot_id"].as<uint32_t>() != bootId ||
      command["session_id"].as<uint32_t>() != sessionId) {
    ack(id, op, "STALE_SESSION");
    return;
  }

  // Each heartbeat challenge may be answered once, inside its expiry window.
  if (!strcmp(action, "SYNC") || !strcmp(action, "LEASE")) {
    if (!token || token != challenge || token == lastAnsweredChallenge ||
        now - challengeAt >= LeaseTimeoutMs) {
      ack(id, op, "STALE_CHALLENGE");
      return;
    }
    if (!strcmp(action, "SYNC")) {
      if (!command["expected_occupied"].is<bool>() ||
          locker.reconcile(s, command["expected_occupied"].as<bool>(),
                           command["review_approved"] | false) == Event::Denied) {
        ack(id, op, "REVIEW_REQUIRED");
        return;
      }
      operationId[0] = '\0';
    } else if (!synced) {
      ack(id, op, "SYNC_REQUIRED");
      return;
    }
    lastAnsweredChallenge = grantedLease = token;
    leaseAt = now;
    synced = true;
    ack(id, op, "ACCEPTED");
    if (!strcmp(action, "SYNC")) report("sync", "RECOVERY_COMPLETE", s, now);
    return;
  }

  if (strcmp(action, "DEPOSIT") && strcmp(action, "PICKUP")) {
    ack(id, op, "INVALID_ACTION");
    return;
  }
  if (!controlReady(now) || token != grantedLease) {
    ack(id, op, "STALE_LEASE");
    return;
  }
  if (token == usedLease || !strcmp(id, lastCommandId)) {
    ack(id, op, "DUPLICATE_OR_USED_LEASE");
    return;
  }
  if (!*op || locker.requestAccess(s, !strcmp(action,"PICKUP"), now) == Event::Denied) {
    ack(id, op, "BUSY_OR_UNAVAILABLE");
    return;
  }
  usedLease = token;
  snprintf(lastCommandId, sizeof(lastCommandId), "%s", id);
  snprintf(operationId, sizeof(operationId), "%s", op);
  ack(id, op, "ACCEPTED");
  report("event", s.occupied ? "PICKUP_STARTED" : "DEPOSIT_STARTED", s, now);
}

// Demo controller publishes through the broker; it never calls the locker directly.
void demoCommand(const char* action, const Sensors& s, uint32_t token, bool review = false) {
  JsonDocument command;
  command["locker_id"] = "L01";
  command["boot_id"] = bootId;
  command["session_id"] = sessionId;
  command["lease_id"] = token;
  command["command_id"] = String("demo-") + String(esp_random(), HEX);
  command["operation_id"] = String("op-") + String(esp_random(), HEX);
  command["action"] = action;
  command["expected_occupied"] = s.occupied;
  command["review_approved"] = review;
  publish("command", command);
}

void updateNetwork(const Sensors& s, uint32_t now) {
  if (!mqttLink.online()) {
    if (linkWasOnline) loseControl(s, now);
    linkWasOnline = false;
    return;
  }
  if (!linkWasOnline || sessionId != mqttLink.session()) {
    if (linkWasOnline) loseControl(s, now);
    sessionId = mqttLink.session();
    linkWasOnline = true;
    seq = challenge = lastAnsweredChallenge = grantedLease = usedLease = 0;
    synced = false;
    lastHeartbeat = now - HeartbeatMs;
    report("sync", "SYNC_REQUIRED", s, now);
  }
  if (synced && now - leaseAt >= LeaseTimeoutMs) loseControl(s, now);

  if (now - lastHeartbeat >= HeartbeatMs) {
    lastHeartbeat = now;
    challenge = esp_random() | 1U;
    challengeAt = now;
    JsonDocument message;
    baseMessage(message);
    snapshot(message, s, now);
    message["lease_id"] = challenge;
    publish("heartbeat", message);
    if (demoMode && demoReviewRequested && s.valid && !s.doorOpen && !locker.busy()) {
      demoCommand("SYNC", s, challenge, true);
      demoReviewRequested = false;
    } else if (demoMode && s.valid && !s.doorOpen && !locker.busy() && !synced)
      demoCommand("SYNC", s, challenge);
    else if (demoMode && synced)
      demoCommand("LEASE", s, challenge);
  }
  Packet packet{};
  for (int i = 0; i < 4 && mqttLink.take(packet); ++i) handleCommand(packet, s, now);
}

// LED and buzzer reflect local conditions even during network failure.
void updateActuators(const Sensors& s, uint32_t now) {
  const bool lock = locker.lockedCommand();
  if ((!lock || !s.doorOpen) &&
      (!servoInitialized || lock != lastLockCommand)) {
    if (!servoInitialized) {
      latch.setPeriodHertz(50);
      latch.attach(ServoPin, 500, 2400);
    }
    latch.write(lock ? LockedAngle : UnlockedAngle);
    servoInitialized = true;
    lastLockCommand = lock;
  }
  const bool alert = locker.alert(s, now);
  const bool flash = (now / 250) % 2 == 0;
  bool green = false, red = false;
  if (alert || locker.recovery() || !controlReady(now)) red = flash;
  else if (locker.busy()) green = red = flash;
  else if (locker.available(s)) {
    red = s.occupied;
    green = !s.occupied;
  }
  digitalWrite(GreenPin, green);
  digitalWrite(RedPin, red);
  bool sound = alert && flash;
  if (sound != buzzerOn) {
    if (sound) tone(BuzzerPin,1400);
    else noTone(BuzzerPin);
    buzzerOn = sound;
  }
}

// Serial commands are test fixtures for the virtual locker only.
void readDemoInput(const Sensors& s, uint32_t now) {
  static String line;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch != '\n') {
      if (line.length() < 40) line += ch;
      continue;
    }
    line.trim();
    if (line == "demo on") {
      demoMode = true;
      Serial.println("DEMO controller enabled");
    } else if (line == "demo off") {
      demoMode = false;
      Serial.println("DEMO controller disabled");
    } else if (line == "demo review" && s.valid && !s.doorOpen && !locker.busy()) {
      demoReviewRequested = true;
    } else if (line == "demo access" && demoMode && controlReady(now)) {
      demoCommand(s.occupied ? "PICKUP" : "DEPOSIT", s, grantedLease);
    }
    line = "";
  }
}

void setup() {
  Serial.begin(115200);
  bootId = esp_random() | 1U;
  door.begin();
  accessButton.begin();
  presence.begin();
  pinMode(GreenPin, OUTPUT);
  pinMode(RedPin, OUTPUT);
  pinMode(BuzzerPin, OUTPUT);
  mqttLink.begin();
  Serial.println("BOOKCYCLE IOT / MQTT SIMULATION ONLY");
  Serial.printf("Topic: %s\n", TopicBase);
  Serial.println("Send 'demo on' in Serial Monitor to enable mock controller.");
}

void loop() {
  uint32_t now = millis();
  bool doorChanged = door.update(now);
  bool accessChanged = accessButton.update(now);
  presence.update(now);
  const Sensors s = currentSensors();
  updateNetwork(s, now);
  Event event = locker.update(s, now);
  if (event != Event::None) {
    report("event", eventName(event), s, now);
    if (!locker.busy() && !locker.recovery()) operationId[0] = '\0';
  }
  if (doorChanged) report("event", s.doorOpen ? "DOOR_OPENED" : "DOOR_CLOSED", s, now);
  if (accessChanged && accessButton.active() && demoMode && controlReady(now))
    demoCommand(s.occupied ? "PICKUP" : "DEPOSIT", s, grantedLease);
  bool alert = locker.alert(s, now);
  if (alert != previousAlert) {
    report("event", alert ? "ALERT_ACTIVE" : "ALERT_CLEARED", s, now);
    previousAlert = alert;
  }
  updateActuators(s, now);
  readDemoInput(s, now);
  if (now - lastTelemetry >= 3000) {
    lastTelemetry = now;
    report("telemetry", "TELEMETRY", s, now);
  }
  delay(5);
}
