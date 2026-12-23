#pragma once
#include <stdint.h>

enum class Operation { Idle, Depositing, Collecting };
enum class Event { None, DepositStarted, PickupStarted, Denied, Deposited, Collected, NoChange, OpenTimeout, SensorFault, InventoryMismatch, RecoveryRequired, RecoveryComplete };

struct Sensors {
  bool valid;
  bool occupied;
  bool doorOpen;
};

inline const char* operationName(Operation op) {
  if (op == Operation::Depositing) return "DEPOSITING";
  if (op == Operation::Collecting) return "COLLECTING";
  return "IDLE";
}

inline const char* eventName(Event event) {
  switch (event) {
    case Event::DepositStarted: return "DEPOSIT_STARTED";
    case Event::PickupStarted: return "PICKUP_STARTED";
    case Event::Denied: return "ACCESS_DENIED";
    case Event::Deposited: return "DEPOSIT_CONFIRMED";
    case Event::Collected: return "PICKUP_CONFIRMED";
    case Event::NoChange: return "NO_CHANGE";
    case Event::OpenTimeout: return "OPEN_TIMEOUT";
    case Event::SensorFault: return "SENSOR_FAULT";
    case Event::InventoryMismatch: return "INVENTORY_MISMATCH";
    case Event::RecoveryRequired: return "RECOVERY_REQUIRED";
    case Event::RecoveryComplete: return "RECOVERY_COMPLETE";
    default: return "NONE";
  }
}

class LockerLogic {
 public:
  static constexpr uint32_t DoorAlertMs = 30000;
  static constexpr uint32_t UnlockTimeoutMs = 12000;
  static constexpr uint32_t SensorAlertMs = 750;
  static constexpr uint32_t CloseSettleMs = 600;
  static constexpr uint32_t SensorWaitMs = 3000;

  Operation operation() const { return operation_; }
  bool busy() const { return operation_ != Operation::Idle; }
  bool recovery() const { return recovery_; }
  bool lockedCommand() const { return locked_; }

  bool available(const Sensors& s) const {
    return !recovery_ && !busy() && s.valid && !s.doorOpen &&
           s.occupied == expectedOccupied_ && locked_;
  }

  // A fresh, matching snapshot is required before accepting new work.
  Event reconcile(const Sensors& s, bool expectedOccupied, bool reviewApproved) {
    if (busy() || !s.valid || s.doorOpen || s.occupied != expectedOccupied ||
        (reviewRequired_ && !reviewApproved)) return Event::Denied;
    expectedOccupied_ = expectedOccupied;
    recovery_ = reviewRequired_ = false;
    locked_ = true;
    return Event::RecoveryComplete;
  }

  // Losing the control path never proves a successful deposit or pickup.
  Event connectionLost() {
    if (busy()) {
      recovery_ = reviewRequired_ = true;
      interrupted_ = true;
      return Event::RecoveryRequired;
    }
    if (recovery_) return Event::None;
    recovery_ = true;
    return Event::RecoveryRequired;
  }

  Event requestAccess(const Sensors& s, bool pickup, uint32_t now) {
    if (!available(s) || pickup != s.occupied) return Event::Denied;
    operation_ = pickup ? Operation::Collecting : Operation::Depositing;
    locked_ = false;
    opened_ = closing_ = interrupted_ = false;
    startedAt_ = now;
    return pickup ? Event::PickupStarted : Event::DepositStarted;
  }

  bool alert(const Sensors& s, uint32_t now) const {
    return (s.doorOpen && (!busy() || (doorTiming_ && now - doorOpenedAt_ >= DoorAlertMs))) ||
           (invalidTiming_ && now - invalidSince_ >= SensorAlertMs) ||
           reviewRequired_;
  }

  Event update(const Sensors& s, uint32_t now) {
    if (s.doorOpen && !doorTiming_) {
      doorTiming_ = true;
      doorOpenedAt_ = now;
    }
    if (!s.doorOpen) doorTiming_ = false;
    if (!s.valid && !invalidTiming_) {
      invalidTiming_ = true;
      invalidSince_ = now;
    }
    if (s.valid) invalidTiming_ = false;

    // Unexpected inventory changes are not treated as transactions.
    if (!busy()) {
      if (!recovery_ && s.valid && !s.doorOpen && s.occupied != expectedOccupied_)
        return requireReview(Event::InventoryMismatch);
      if (!recovery_ && invalidTiming_ && now - invalidSince_ >= SensorAlertMs)
        return requireReview(Event::SensorFault);
      return Event::None;
    }

    if (s.doorOpen) {
      opened_ = true;
      closing_ = false;
      return Event::None;
    }

    if (!opened_) {
      if (now - startedAt_ >= UnlockTimeoutMs) return requireReview(Event::OpenTimeout);
      return Event::None;
    }

    // Commit only after the door closes and the presence reading settles.
    if (!closing_) {
      closing_ = true;
      closedAt_ = now;
    }
    if (now - closedAt_ < CloseSettleMs) return Event::None;
    if (interrupted_) return requireReview(Event::RecoveryRequired);
    if (!s.valid) {
      if (now - closedAt_ >= SensorWaitMs) return requireReview(Event::SensorFault);
      return Event::None;
    }
    if (s.occupied == expectedOccupied_) return finish(Event::NoChange);
    expectedOccupied_ = s.occupied;
    return finish(s.occupied ? Event::Deposited : Event::Collected);
  }

 private:
  Event finish(Event event) {
    operation_ = Operation::Idle;
    locked_ = true;
    opened_ = closing_ = interrupted_ = false;
    return event;
  }

  Event requireReview(Event event) {
    recovery_ = reviewRequired_ = true;
    return finish(event);
  }

  Operation operation_ = Operation::Idle;
  bool recovery_ = true;
  bool reviewRequired_ = false;
  bool expectedOccupied_ = false;
  bool locked_ = true;
  bool opened_ = false;
  bool closing_ = false;
  bool interrupted_ = false;
  bool doorTiming_ = false;
  bool invalidTiming_ = false;
  uint32_t startedAt_ = 0;
  uint32_t closedAt_ = 0;
  uint32_t doorOpenedAt_ = 0;
  uint32_t invalidSince_ = 0;
};
