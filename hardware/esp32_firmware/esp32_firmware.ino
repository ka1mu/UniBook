#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include "esp_camera.h"

// ==========================================
// 1. Wi-Fi & Supabase 接続設定
// ==========================================
const char* ssid = "AK";           // ★書き換えてください
const char* password = "kazuna1031";   // ★書き換えてください

const String SUPABASE_URL = "https://sffxizkioqmamfhmlckl.supabase.co"; // ★URL
const String SUPABASE_KEY = "sb_publishable_3_mSEyJFofqLBzHs9yg1cA_7mYpnWz4"; // ★ANON KEY

// ==========================================
// 2. ピン設定 (大岡山1号機モデル)
// ==========================================
const int SOLENOID_PIN = 12; // MOSFETモジュールのSIGピン
const int DOOR_SWITCH_PIN = 13; // マイクロ/リードスイッチのピン

// ==========================================
// 3. カメラ(AI-Thinker)設定
// ==========================================
#define PWDN_GPIO_NUM     32
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM      0
#define SIOD_GPIO_NUM     26
#define SIOC_GPIO_NUM     27
#define Y9_GPIO_NUM       35
#define Y8_GPIO_NUM       34
#define Y7_GPIO_NUM       39
#define Y6_GPIO_NUM       36
#define Y5_GPIO_NUM       21
#define Y4_GPIO_NUM       19
#define Y3_GPIO_NUM       18
#define Y2_GPIO_NUM        5
#define VSYNC_GPIO_NUM    25
#define HREF_GPIO_NUM     23
#define PCLK_GPIO_NUM     22

String currentTransactionId = "";

void setup() {
  Serial.begin(115200);
  
  // ピン初期化
  pinMode(SOLENOID_PIN, OUTPUT);
  digitalWrite(SOLENOID_PIN, LOW); // 最初はOFF
  pinMode(DOOR_SWITCH_PIN, INPUT_PULLUP); // スイッチは内部プルアップ

  // カメラ初期化
  camera_config_t config;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sscb_sda = SIOD_GPIO_NUM;
  config.pin_sscb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size = FRAMESIZE_VGA; // 解像度(640x480)
  config.jpeg_quality = 12;
  config.fb_count = 1;

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("Camera init failed with error 0x%x. Continuing without camera...\n", err);
    // return; を削除
  } else {
    Serial.println("Camera OK!");
  }

  // Wi-Fi接続
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected!");
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    // 1. Supabaseから状態を取得
    String status = getHardwareStatus();
    
    if (status == "unlock_requested") {
      Serial.println(">>> Unlock Requested!");
      
      // Before写真撮影＆アップロード
      String imageUrl = captureAndUpload("before");
      if(imageUrl != "") updateTransactionImage("before_image_url", imageUrl);
      
      // ソレノイド解錠 (テストのため5秒間ON)
      digitalWrite(SOLENOID_PIN, HIGH);
      delay(5000); 
      digitalWrite(SOLENOID_PIN, LOW);
      
      // 状態を 'unlocked' に更新
      updateHardwareStatus("unlocked");
      Serial.println(">>> Unlocked! Waiting for door to open and close...");
      
    } 
    else if (status == "completion_requested") {
      // 扉の開閉チェック (スイッチが押されているか)
      // ※配線によって HIGH / LOW が逆になる場合はここを調整してください
      bool isDoorClosed = (digitalRead(DOOR_SWITCH_PIN) == LOW); 
      
      if (isDoorClosed) {
        Serial.println(">>> Door Closed Detected upon Completion Request!");
        // 念のためチャタリング防止
        delay(1000);
        if(digitalRead(DOOR_SWITCH_PIN) == LOW) {
          // After写真撮影＆アップロード
          String imageUrl = captureAndUpload("after");
          if(imageUrl != "") updateTransactionImage("after_image_url", imageUrl);
          
          // 状態を 'locked' に更新
          updateHardwareStatus("locked");
          Serial.println(">>> Locked & Completed!");
        }
      } else {
        Serial.println(">>> Waiting for door to be physically closed...");
      }
    }
  }
  delay(2000); // 2秒ごとにポーリング
}

// --- Supabase 通信関数 ---

String getHardwareStatus() {
  HTTPClient http;
  http.begin(SUPABASE_URL + "/rest/v1/hardware_state?id=eq.1&select=*");
  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Authorization", "Bearer " + SUPABASE_KEY);
  
  int httpCode = http.GET();
  String status = "";
  if (httpCode > 0) {
    String payload = http.getString();
    StaticJsonDocument<512> doc;
    deserializeJson(doc, payload);
    
    if (doc.size() > 0) {
      status = doc[0]["status"].as<String>();
      currentTransactionId = doc[0]["current_transaction_id"].as<String>();
    }
  }
  http.end();
  return status;
}

void updateHardwareStatus(String newStatus) {
  HTTPClient http;
  http.begin(SUPABASE_URL + "/rest/v1/hardware_state?id=eq.1");
  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Authorization", "Bearer " + SUPABASE_KEY);
  http.addHeader("Content-Type", "application/json");
  
  String json = "{\"status\":\"" + newStatus + "\"}";
  http.PATCH(json);
  http.end();
}

void updateTransactionImage(String column, String url) {
  if(currentTransactionId == "") return;
  
  HTTPClient http;
  http.begin(SUPABASE_URL + "/rest/v1/transactions?id=eq." + currentTransactionId);
  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Authorization", "Bearer " + SUPABASE_KEY);
  http.addHeader("Content-Type", "application/json");
  
  String json = "{\"" + column + "\":\"" + url + "\"}";
  http.PATCH(json);
  http.end();
}

String captureAndUpload(String suffix) {
  if(currentTransactionId == "") return "";
  
  camera_fb_t * fb = esp_camera_fb_get();
  if (!fb) {
    Serial.println("Camera capture failed");
    return "";
  }

  String filename = currentTransactionId + "_" + suffix + ".jpg";
  String uploadUrl = SUPABASE_URL + "/storage/v1/object/bookshelf-images/" + filename;
  
  HTTPClient http;
  http.begin(uploadUrl);
  http.addHeader("apikey", SUPABASE_KEY);
  http.addHeader("Authorization", "Bearer " + SUPABASE_KEY);
  http.addHeader("Content-Type", "image/jpeg");
  
  int httpResponseCode = http.POST(fb->buf, fb->len);
  esp_camera_fb_return(fb);
  
  if (httpResponseCode == 200) {
    Serial.println("Image uploaded: " + filename);
    return SUPABASE_URL + "/storage/v1/object/public/bookshelf-images/" + filename;
  } else {
    Serial.println("Image upload failed, code: " + String(httpResponseCode));
    return "";
  }
}
