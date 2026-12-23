#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <atomic>

constexpr char BrokerHost[] = "broker.hivemq.com";
constexpr uint16_t BrokerPort = 1883;
constexpr char TopicBase[] = "bookcycle/demo-484236865525378049/locker/L01/";

struct Packet {
  uint32_t session;
  char kind[16];
  char json[768];
};

class MqttLink {
 public:
  void begin() {
    outgoing_ = xQueueCreate(24, sizeof(Packet));
    incoming_ = xQueueCreate(8, sizeof(Packet));
    if (!outgoing_ || !incoming_) {
      Serial.println("MQTT queue allocation failed");
      return;
    }
    xTaskCreate(runTask, "mqtt", 8192, this, 1, nullptr);
  }

  bool online() const { return online_.load(); }
  uint32_t session() const { return session_.load(); }
  bool take(Packet& packet) {
    return incoming_ && xQueueReceive(incoming_, &packet, 0) == pdTRUE;
  }
  bool send(const char* kind, const char* json) {
    if (!online() || strlen(json) >= sizeof(Packet::json)) return false;
    Packet packet{};
    packet.session = session();
    snprintf(packet.kind, sizeof(packet.kind), "%s", kind);
    snprintf(packet.json, sizeof(packet.json), "%s", json);
    if (xQueueSend(outgoing_, &packet, 0) == pdTRUE) return true;
    overflow_.store(true);
    return false;
  }

 private:
  static void runTask(void* self) { static_cast<MqttLink*>(self)->run(); }

  // Network retries run off the sensor/actuator loop.
  void run() {
    WiFi.mode(WIFI_STA);
    WiFi.begin("Wokwi-GUEST", "", 6);
    WiFiClient wifi;
    PubSubClient mqtt(wifi);
    mqtt.setServer(BrokerHost, BrokerPort);
    mqtt.setSocketTimeout(1);
    mqtt.setKeepAlive(10);
    mqtt.setBufferSize(1024);
    const String commandTopic = String(TopicBase) + "command";
    const String clientId = "bc-sim-" + String(esp_random(), HEX);
    mqtt.setCallback([this](char*, byte* data, unsigned int size) {
      if (size >= sizeof(Packet::json)) return;
      Packet packet{};
      packet.session = session();
      memcpy(packet.json, data, size);
      packet.json[size] = '\0';
      if (xQueueSend(incoming_, &packet, 0) != pdTRUE) overflow_.store(true);
    });
    uint32_t lastAttempt = 0;
    for (;;) {
      if (WiFi.status() != WL_CONNECTED || !mqtt.connected() || overflow_.exchange(false)) {
        if (online_.exchange(false)) {
          mqtt.disconnect();
          wifi.stop();
          xQueueReset(outgoing_);
          xQueueReset(incoming_);
          Serial.println("MQTT_DISCONNECTED");
        }
        if (WiFi.status() == WL_CONNECTED && millis() - lastAttempt >= 3000) {
          lastAttempt = millis();
          const String willTopic = String(TopicBase) + "status";
          if (mqtt.connect(clientId.c_str(), willTopic.c_str(), 1, false, "OFFLINE") &&
              mqtt.subscribe(commandTopic.c_str(), 1)) {
            session_.store(esp_random() | 1U);
            online_.store(true);
            Serial.println("MQTT_CONNECTED");
          } else {
            mqtt.disconnect();
            Serial.printf("MQTT_RETRY state=%d\n", mqtt.state());
          }
        }
      } else {
        mqtt.loop();
        Packet packet{};
        for (int i = 0; i < 4 && xQueueReceive(outgoing_, &packet, 0) == pdTRUE; ++i) {
          if (packet.session != session()) continue;
          const String topic = String(TopicBase) + packet.kind;
          if (!mqtt.publish(topic.c_str(), packet.json, false)) {
            mqtt.disconnect();
            break;
          }
        }
      }
      vTaskDelay(pdMS_TO_TICKS(20));
    }
  }

  QueueHandle_t outgoing_ = nullptr;
  QueueHandle_t incoming_ = nullptr;
  std::atomic<bool> online_{false};
  std::atomic<bool> overflow_{false};
  std::atomic<uint32_t> session_{0};
};
